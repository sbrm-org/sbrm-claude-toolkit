'use strict';
// apply <plan-id> (CONTRACT.md §1, §5, §9). Reads the STORED plan, never the job file.
//
//   1. re-check: plan intact, younger than 24h, same person (WhoAmI), access still write and the
//      row cap still met, every update target unchanged since the plan, every create still not a
//      duplicate. A row that moved is left out and shown as such.
//   2. the approval: the person said yes in Claude Code's prompt, and `confirm` (the CLI's) uses up the
//      guard's one-time ticket for this plan (lib/ticket.js, 1.11.0). No ticket, no write.
//   3. write each row (PATCH with If-Match, so a change after step 1 is refused by Dataverse),
//      read it back, log, consume the plan. A refused stamp whose planned columns did not move is re-checked and
//      written once more; a timed-out request is re-read, never assumed failed (writeOne, 1.11.18).
//
// Records are never deleted (ruled 10/8, Dylan: "we should never delete records, only make them inactive"):
// a record is made inactive with an ordinary update of statecode/statuscode, which undo can reverse.

const fs = require('fs');
const { whoAmI, accessFor, same, display } = require('./resolve');
const { resolveAccess, TOOLKIT_SETS, LOG_TABLES, APP_DEFINITION_SETS } = require('./access');
const { BIND_VALUE } = require('./contract');
const { DataverseError, unanswered, lostText, writtenUnseen, LOST_STOP, LOST_STOP_TEXT } = require('./cli');
const { loadPlan, planTooOld, STALE_TEXT, spendPlanFile } = require('./store');
const { summary, detail, headline } = require('./render');
const { writeEntry } = require('./log');
const closedYear = require('./closedyear');
const { atLeast } = require('./levels');
const severity = require('./severity');

const MAX_AGE_MS = 24 * 3600 * 1000;

class ApplyRefused extends Error {
  constructor(message, code = null) {
    super(message);
    this.name = 'ApplyRefused';
    this.code = code; // fixed reason for the event record (lib/events.js)
  }
}

function expectedValue(col, v) {
  if (col.kind !== 'lookup') return v;
  return v === null ? null : BIND_VALUE.exec(v)[2].toLowerCase();
}

function selectFor(plan, row) {
  const keys = new Set(plan.verify.map((v) => v.read_key));
  for (const k of Object.keys(row.before || {})) if (k !== plan.labels.primary_id) keys.add(k);
  return [...keys].join(',');
}

// Step 1 for one row: null if it still stands, else why it is left out.
// The declared closed-year lock (lib/closedyear.js, Dylan 12/1/26), read fresh at apply: unreadable refuses the apply.
function loadLock(dv) {
  try { return closedYear.load(dv); } catch (e) {
    if (e instanceof closedYear.ClosedYearUnavailable) throw new ApplyRefused(e.message, e.reason);
    throw e;
  }
}

// The donor exception tells the person to check the 990 lists, so it holds only when the plan showed that note: a year
// declared closed since the plan needs a new one (1.11.55 C1 review round 4 F1).
const donorNoteShown = (row, bookdate) => (row.warnings || []).includes(closedYear.donorFixNote(bookdate));

function recheck(dv, plan, row, fyLock = null) {
  const col = plan.closed_year_column;
  const today = col ? (fyLock || loadLock(dv)) : null; // the lock, read once per apply by the caller
  if (plan.mode === 'update') {
    let now;
    try {
      now = dv.get(`${plan.table}(${row.id})?$select=${selectFor(plan, row)}`);
    } catch (e) {
      if (!(e instanceof DataverseError)) throw e;
      return { why: 'the record no longer exists' };
    }
    const moved = Object.keys(row.before)
      .filter((k) => k !== plan.labels.primary_id && k in now && !same(row.before[k], now[k]))
      .map((k) => `${(plan.verify.find((v) => v.read_key === k) || {}).label || k}: ${row.before[k]} -> ${now[k]}`);
    if (moved.length) return { why: `changed since the plan (${moved.join('; ')})` };
    if (!now['@odata.etag']) return { why: 'no version tag came back, so the write could not be protected' };
    if (col && closedYear.bookDay(now[col]) === null) return { why: `this record ${closedYear.why(now[col], today)}` }; // no exception without a date (review round 5 F1)
    if (col && !closedYear.isOpen(now[col], today) && !closedYear.lateEntry(now[col], now.createdon, row.body, col, today)
      && !closedYear.linkFix(row.body, plan.closed_year_links)
      && !(closedYear.donorFix(row.body, plan.closed_year_donor) && donorNoteShown(row, now[col]))) return { why: `this record ${closedYear.why(now[col], today)}` };
    if (col && col in row.body && !closedYear.isOpen(row.body[col], today)) return { why: `the new book date ${closedYear.why(row.body[col], today)}` };
    return { etag: now['@odata.etag'] };
  }
  if (col && !closedYear.isOpen(row.body[col], today)) return { why: `the book date ${closedYear.why(row.body[col], today)}` };
  if (row.dup_filter) {
    try {
      const hits = dv.get(`${plan.table}?$top=1&$select=${plan.labels.primary_id}&$filter=${encodeURIComponent(row.dup_filter)}`);
      if ((hits.value || []).length) return { why: 'already recorded since the plan (the duplicate check now finds a match)' };
    } catch (e) {
      if (!(e instanceof DataverseError)) throw e;
      return { why: `the duplicate check could not run: ${e.message}` };
    }
  }
  return {};
}

// A rename the app's own flow makes seconds after a create (pool #6j79CCwWWVFV53Fr, 12/12/26): in the Donor App a flow
// running as SBRM App Admin renames a CONTACT's solicit-code row to "<Full Name> - No Mail " (trailing space) 1 to 11
// seconds after create (donor-app-context docs/schema_notes.md; plans 20261204-135812-0723ed4b, 20261204-133648-2d4631df
// were logged as problems for it). Accepted only for that table, column and form, on a create bound to a contact whose
// link reads back right; anything else is still a mismatch. Account rows are not renamed by it.
// The rename is accepted only when what was WRITTEN was itself a No Mail code (1.11.53 C1 review F3): a code written as
// another kind that reads back in this form is a mismatch. The full name is not compared (the engine does not read the
// contact, and the flow writes the contact's own full name, middle name included).
const FLOW_RENAME = { table: 'sbrm_donorsolicitcodes', column: 'sbrm_donorsolicitcodename', bind: 'sbrm_DonorId_contact@odata.bind', form: /^\S.* - No Mail $/, written: /^\S.* - No Mail ?$/ };
function flowRenamed(plan, row, key, back) {
  const f = FLOW_RENAME;
  const link = plan.columns[f.bind];
  return plan.mode === 'create' && plan.table === f.table && key === f.column && typeof row.body[f.bind] === 'string' && Boolean(link)
    && typeof row.body[key] === 'string' && f.written.test(row.body[key])
    && same(back[link.read_key], expectedValue(link, row.body[f.bind])) && typeof back[plan.columns[key].read_key] === 'string'
    && f.form.test(back[plan.columns[key].read_key]);
}

function readBack(dv, plan, row, rid, opts) {
  const back = dv.get(`${plan.table}(${rid})?$select=${plan.verify.map((v) => v.read_key).join(',')}`, opts);
  const after = Object.fromEntries(Object.entries(back).filter(([k]) => !k.includes('@')));
  const renamed = [];
  const bad = Object.keys(row.body).filter((key) => {
    const col = plan.columns[key];
    if (same(back[col.read_key], expectedValue(col, row.body[key]))) return false;
    if (flowRenamed(plan, row, key, back)) { renamed.push(col.label); return false; }
    return true;
  }).map((key) => plan.columns[key].label);
  return { rid, after, bad, renamed };
}

function writeRow(dv, plan, row, etag) {
  let rid = row.id;
  if (plan.mode === 'create') {
    let res;
    try { res = dv.create(plan.table, row.body); } catch (e) {
      const unseen = writtenUnseen(e, row.body);
      throw unseen ? Object.assign(e, { rid: unseen, unseen: true }) : e;
    }
    rid = res[plan.labels.primary_id];
    // Answered, so the record exists: never logged as "failed", which invites a second one (1.11.55).
    if (!rid) throw Object.assign(new Error('the new record id did not come back'), { noId: true });
  } else {
    dv.update(plan.table, row.id, row.body, etag);
  }
  try {
    return readBack(dv, plan, row, rid);
  } catch (e) {
    // The record exists by now: a failure past this point must keep its id (a create's is known only from here).
    if (e && typeof e === 'object') e.rid = rid;
    throw e;
  }
}

const VERSION_MOVED = '0x80060882'; // Dataverse's If-Match refusal
const MOVED_TEXT = 'the record changed between the check and the write';
const TIMEOUT_POLL_MS = 10 * 1000;
const TIMEOUT_RECHECK_MS = 2 * 60 * 1000;
function defaultSleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// A request this computer gave up on may still land (D-1240, 10/21: a gift's PATCH timed out at 120 s and the change
// was on the record when read). Re-read the planned columns (strong) every 10 s for up to 2 minutes; never send again.
// `e.rid` set = the write itself was answered and only its read-back failed (writeRow): the record holds whatever the
// first successful re-read shows, a mismatch included (Codex review 10/23, round 2).
function landedAfterTimeout(dv, plan, row, e, sleep, clock) {
  const why = String(e.message).slice(0, 300);
  const how = lostText(e);
  const rid = row.id || e.rid;
  const sent = !!e.rid;
  if (!rid) {
    // A create whose id never came back: nothing to re-read, and a second create would make a duplicate.
    return { outcome: `failed: ${how}, so the record may have been created: check before running it again (${why})` };
  }
  let last = null; // the last re-read: { r } or { err }
  const start = clock();
  let final = false; // the read after the wait that crossed the deadline: the last one
  for (let waited = 0; ; waited += TIMEOUT_POLL_MS) {
    try { last = { r: readBack(dv, plan, row, rid, { strong: true }) }; } catch (x) { last = { err: x }; }
    if (last.r && sent) return { w: last.r, note: `${how.replace('the request', 'the read-back')}; this is the re-read after it` };
    if (last.r && !last.r.bad.length) return { w: last.r, note: `${how}, but the change landed (re-read after it)` };
    // Two minutes of sleeps OR of wall time: a slow read counts too. After the wait that crosses the deadline comes ONE
    // final read (a write landing in that wait is seen), then no more (Codex review 10/23, rounds 3 to 5). A read can
    // overrun the deadline by its own length, which the CLI's client timeout bounds (120 s, D-1240).
    if (final || waited >= TIMEOUT_RECHECK_MS) break;
    sleep(TIMEOUT_POLL_MS);
    if (clock() - start >= TIMEOUT_RECHECK_MS) final = true;
  }
  if (sent) return { rid, outcome: `read-back failed: the write went through but the record could not be read back after 2 minutes: read it before doing anything else (${why})` };
  // Absence is claimed only when the LAST re-read showed the record without the change (Codex review 10/23, F2 and
  // round 2): an earlier read cannot speak for a write that lands after it.
  if (last.err) {
    return { rid, outcome: `failed: ${how} and the record could not be re-read (${String(last.err.message).slice(0, 160)}), so whether the change landed is not known: read the record before running it again (${why})` };
  }
  return { rid, outcome: `failed: ${how} and the change was not on the record after 2 minutes. It may still land: read the record before running it again (${why})` };
}

// One row's write, read back. Two answers are not taken at their word (1.11.18):
//   0x80060882, the version stamp moved: when the planned columns did not move with it (a rollup recalculated after
//   a gift: Daian 10/13 and 10/15), the row is re-checked as step 1 does and written ONCE more with the fresh stamp;
//   when they did move, the refusal stands.
//   a timeout: the outcome comes from re-reading the record (landedAfterTimeout), never from the error.
// A read-back that disagrees is re-read ONCE, strong, after SETTLE_MS (pool #6j9Rj4C4HjCPM3GJ (b)): an app's own flow can
// rework a record for some seconds after a write (Sober Living plan 20261125-162852-4bbf73bb: every planned value on the
// record, modifiedon 11 s after, logged 0 written). Clean on the re-read = written, with a note; still off, or a re-read
// that fails, = the mismatch stands. Never a second write.
// At most SETTLE_MAX_WAITS waits per apply (advisor review 12/14/26): with no cap, a job where something rewrote a column
// on every row waited count x 15 s with nothing logged until the end. Past the cap a mismatch stands as read.
const SETTLE_MS = 15 * 1000;
const SETTLE_MAX_WAITS = 3;
function settled(dv, plan, row, res, sleep, budget) {
  if (!res || !res.w || !res.w.bad.length) return res;
  if (!budget || budget.left <= 0) return res;
  budget.left -= 1;
  sleep(SETTLE_MS);
  let again;
  try { again = readBack(dv, plan, row, res.w.rid, { strong: true }); } catch { return res; }
  const note = again.bad.length
    ? null
    : `read back as planned on a second read ${SETTLE_MS / 1000} s after the write (the first read showed ${res.w.bad.join(', ')} not yet as planned, likely while an app flow was still working on the record)`;
  return { ...res, w: again, note: [res.note, note].filter(Boolean).join('; ') || null };
}

function writeOne(dv, plan, row, etag, now, sleep, clock, budget, fyLock) {
  return settled(dv, plan, row, writeOneRaw(dv, plan, row, etag, now, sleep, clock, fyLock), sleep, budget);
}

// The approved closed-year lock against the live one, read fresh: null when it still stands, else why the apply stops.
function lockMoved(dv, fyLock) {
  try {
    return JSON.stringify(closedYear.load(dv)) !== JSON.stringify(fyLock) ? 'the fiscal-year lock (sbrm_ClosedFiscalYears) changed during the apply' : null;
  } catch (e) {
    return `the fiscal-year lock (sbrm_ClosedFiscalYears) could not be read again during the apply (${(e && e.message) || e})`;
  }
}

function writeOneRaw(dv, plan, row, etag, now, sleep, clock, fyLock) {
  let note = null;
  try {
    try {
      return { w: writeRow(dv, plan, row, etag) };
    } catch (e) {
      if (!(e && e.code === VERSION_MOVED && plan.mode === 'update')) throw e;
      // The second try is held to the APPROVED lock, as every row is (1.11.55, pool #LX64QCfjVW4RpMXp); one that changed or
      // cannot be read stops the rows after this one too (`stop`).
      const stop = plan.closed_year_column ? lockMoved(dv, fyLock) : null;
      if (stop) return { outcome: `failed: ${MOVED_TEXT} (${stop}); nothing was written to it`, stop };
      const r = recheck(dv, plan, row, fyLock);
      if (r.why) return { outcome: `failed: ${MOVED_TEXT} (${r.why}); nothing was written to it` };
      note = 'the version stamp moved after the check but the planned columns had not, so it was re-checked and written on a second try';
      return { w: writeRow(dv, plan, row, r.etag), note };
    }
  } catch (e) {
    if (e && e.code === VERSION_MOVED) return { outcome: `failed: ${MOVED_TEXT}; nothing was written to it` };
    if (e && e.noId) return { outcome: 'read-back failed: the create went through but its new id did not come back, so it could not be read back: find the record before running it again' };
    if (e && e.unseen) return { rid: e.rid, outcome: `read-back failed: Dataverse would not show record ${e.rid}, most likely the new one: your role here may create this record but not read it. Have someone who can read it look before you run it again (${e.message})` };
    if (!unanswered(e)) return { rid: e && e.rid, outcome: e && e.rid ? `read-back failed: the write went through but the record could not be read back: ${e.message}` : `failed: ${e.message}` };
    const l = landedAfterTimeout(dv, plan, row, e, sleep, clock);
    return l.w ? { w: l.w, note: [note, l.note].filter(Boolean).join('; ') } : { ...l, lost: true };
  }
}

function applyPlan(id, deps) {
  const { access, connect, confirm, now = new Date(), env = process.env, sleep = defaultSleep, clock = Date.now, fs: fsMod = fs } = deps;
  // `loaded` (pool #6j3P6hpjQpwcCRCr): the dispatcher's own read, whose app and server it checked; one read, never two.
  const { record: plan, file, intact } = deps.loaded || loadPlan(id, { env });
  if (!intact) throw new ApplyRefused('this plan file was changed after it was made. Make a new plan.', 'plan_tampered');
  if (planTooOld(plan, now, MAX_AGE_MS)) throw new ApplyRefused(STALE_TEXT, 'stale_plan');
  // A delete plan made by an earlier toolkit (1.10.x) within the last day: records are never deleted now.
  if (!['create', 'update'].includes(plan.mode)) throw new ApplyRefused('records are never deleted, only made inactive (ruled 10/8): plan an update of the status instead.', 'not_permitted');

  const dv = connect(plan.host);
  const me = whoAmI(dv);
  if (me.systemuserid !== plan.identity.systemuserid) {
    throw new ApplyRefused(`this plan was made by ${plan.identity.fullname}; you are signed in as ${me.fullname}. Nothing was written.`, 'different_person');
  }
  const acc = accessFor(resolveAccess(access, dv, plan.env), me.email, plan.env);
  // Worked out again from what the plan WRITES (the table and the mode), never from a field the plan
  // carries: the toolkit's own tables are an admin's (10/7 review: they were checked at plan only, so a
  // demotion in between was missed).
  const need = TOOLKIT_SETS.has(plan.table) ? 'admin' : 'write';
  if (!atLeast(acc.level, need)) throw new ApplyRefused(`your access to the ${plan.app} is now ${acc.level}, not ${need}.`, 'access_revoked');
  if (APP_DEFINITION_SETS.has(plan.table)) throw new ApplyRefused(`${plan.table} holds the app's own definitions; it is changed through an app change (kind component or schema), never a records job.`, 'not_permitted');
  if (LOG_TABLES.has(plan.table) && plan.mode !== 'create') throw new ApplyRefused('the Write Log and the event table are append-only.', 'not_permitted');

  // 0. The plan shows each row's `changes`; the write sends its `body`. They must say the same thing, or
  // the person approves one change and gets another (10/7 review: an edited plan file could split them).
  for (const row of plan.rows) {
    const shown = new Map((row.changes || []).map((c) => [c.column, c]));
    for (const [key, v] of Object.entries(row.body || {})) {
      const col = plan.columns[key];
      if (!col) throw new ApplyRefused(`the plan writes ${key}, which it never showed. Make a new plan.`, 'plan_tampered');
      const c = shown.get(key);
      const want = expectedValue(col, v);
      // Apply's re-check compares only the columns the plan's `before` holds: every written column must be
      // there, or a column could be written without being re-checked (10/7 re-verify).
      if (plan.mode === 'update' && (!row.before || !(col.read_key in row.before))) throw new ApplyRefused(`the plan writes ${key} without a before value to re-check. Make a new plan.`, 'plan_tampered');
      // A value equal to the record's current one is not a change, so it is not shown; anything else must be.
      const unchanged = plan.mode === 'update' && row.before && same(row.before[col.read_key], want);
      if (!c && !unchanged && !(plan.mode === 'create' && v === null)) throw new ApplyRefused(`the plan writes ${key} without showing it. Make a new plan.`, 'plan_tampered');
      if (c && !same(c.new, want)) throw new ApplyRefused(`the plan shows ${c.label} as "${c.new_text}" but would write something else. Make a new plan.`, 'plan_tampered');
      // The pop-up shows the TEXT; for a plain column that text is computed from the value (choices and
      // lookups show a label read at plan, which the value check above already ties to the write).
      if (c && col.kind === 'plain' && !['Picklist', 'State', 'Status', 'Boolean', 'Virtual', 'Money'].includes(col.type) && c.new_text !== display(col, want)) {
        throw new ApplyRefused(`the plan's text for ${c.label} does not match the value it would write. Make a new plan.`, 'plan_tampered');
      }
    }
    for (const c of row.changes || []) if (!(c.column in (row.body || {}))) throw new ApplyRefused(`the plan shows a change to ${c.label} it would not write. Make a new plan.`, 'plan_tampered');
  }

  // 1. re-check every row (the closed-year lock is read ONCE here, fresh: a lock declared since the plan counts)
  const fyLock = plan.closed_year_column ? loadLock(dv) : null;
  const standing = [];
  const moved = [];
  for (const row of plan.rows) {
    const r = recheck(dv, plan, row, fyLock);
    if (r.why) moved.push({ name: row.name, id: row.id, why: r.why });
    else standing.push({ row, etag: r.etag });
  }
  const view = { ...plan, rows: standing.map((s) => s.row), refused: [...plan.refused, ...moved] };
  // The severity of what still stands. Rows can only drop out between plan and apply, so this never
  // grows for a rows plan; the check is here so no future path can approve less than it writes (§10j).
  if (plan.severity) {
    view.severity = severity.assess({ count: view.rows.length, noun: plan.severity.noun, lasting: plan.severity.lasting, irreversible: plan.severity.irreversible, unproven: plan.severity.unproven }, { warnRows: plan.severity.warn_rows });
    if (severity.grew(plan.severity, view.severity)) throw new ApplyRefused('this change is bigger or more serious now than when it was planned. Make a new plan.', 'severity_grew');
  }
  return finishApply({ plan, view, standing, moved, me, dv, confirm, now, file, sleep, clock, fyLock, fsMod });
}

// Steps 2 and 3: the approval, then write, read back, log, consume.
function finishApply({ plan, view, standing, moved, me, dv, confirm, now, file, sleep = defaultSleep, clock = Date.now, fyLock = null, fsMod = fs }) {
  const base = {
    time: now.toISOString(), plan_id: plan.id, person: me, env: plan.env, app: plan.app, table: plan.table,
    mode: plan.mode, source: plan.source, reason: plan.reason, approval: 'prompt', left_out: view.refused,
    reverts_plan_id: plan.reverts_plan_id || null, // a revert's log row names the plan it undoes (§10)
  };
  if (!standing.length) {
    spendPlanFile(file, fsMod); // nothing was written: a left file only refuses again
    throw new ApplyRefused(['every row changed since the plan, nothing to write:', ...moved.map((m) => `  ${m.name}: ${m.why}`)].join('\n'), 'every_row_moved');
  }

  // 2. the approval
  const answer = confirm({
    summaryText: summary(view), detailText: detail(view, { id: plan.id }),
    title: `SBRM: approve this change to the ${plan.app}?`, view,
  });
  if (!answer.approved) {
    const entry = { ...base, headline: headline(view), outcome: 'cancelled', note: answer.note || null, rows: [] };
    const logged = writeEntry(entry, dv);
    return { outcome: 'cancelled', note: answer.note || null, written: 0, failed: 0, left_out: view.refused, logged, rows: [], person: me };
  }

  // 2b. the closed-year lock read AGAIN after the approval (review F8, 12/1/26): a lock declared while the prompt was
  // open stops the whole apply before anything is written. The plan stays, so a new apply re-checks every row.
  if (plan.closed_year_column) {
    const after = loadLock(dv);
    if (JSON.stringify(after) !== JSON.stringify(fyLock)) {
      throw new ApplyRefused('the fiscal-year lock (sbrm_ClosedFiscalYears) changed while this was waiting for approval. Nothing was written; apply again so every row is re-checked against it.', 'closed_year_changed');
    }
  }

  // 3. write, read back, log, consume
  const rows = [];
  // 1.11.53 C1 review round 4 F2 (pool #6j9W5p6r3HXQj2RJ): the lock is read again before each LATER row (one GET), so a
  // lock declared mid-loop stops the rest instead of letting them land in the newly closed year (hard rule 5). An
  // unreadable lock stops them too (fail closed). Rows already written stay in the entry as written.
  let stopped = null;
  let lostRows = 0;
  const settleBudget = { left: SETTLE_MAX_WAITS };
  for (const [i, { row, etag }] of standing.entries()) {
    const out = { name: row.name, id: row.id, changes: row.changes, before: row.before, body: row.body };
    if (!stopped && i > 0 && plan.closed_year_column) stopped = lockMoved(dv, fyLock);
    if (stopped) {
      out.outcome = `not attempted: ${stopped}, so this row was not sent. Make a new plan to re-check it`;
      rows.push(out);
      continue;
    }
    const { w, note, outcome, rid, stop, lost } = writeOne(dv, plan, row, etag, now, sleep, clock, settleBudget, fyLock);
    if (stop) stopped = stop;
    if (lost && (lostRows += 1) >= LOST_STOP) stopped = LOST_STOP_TEXT;
    if (w) {
      out.id = w.rid;
      out.after = w.after;
      out.outcome = w.bad.length ? `read-back mismatch: ${w.bad.join(', ')}` : 'written';
    } else {
      out.outcome = outcome;
      if (rid) out.id = rid;
    }
    const renamedNote = w && w.renamed && w.renamed.length ? `${w.renamed.join(', ')} reads back as the app's own flow renames it seconds after a create, not as written` : null;
    if (note || renamedNote) out.note = [note, renamedNote].filter(Boolean).join('; ');
    rows.push(out);
  }
  const planLeft = spendPlanFile(file, fsMod);
  const written = rows.filter((r) => r.outcome === 'written').length;
  const entry = { ...base, headline: headline(view), outcome: written === rows.length ? 'applied' : 'applied with problems', rows };
  const logged = writeEntry(entry, dv);
  return { plan_left: planLeft, outcome: entry.outcome, written, failed: rows.length - written, left_out: view.refused, logged, rows, person: me };
}

module.exports = { applyPlan, ApplyRefused, recheck, expectedValue, readBack };
