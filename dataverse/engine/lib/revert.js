'use strict';
// revert <plan-id> (CONTRACT.md §10). READS ONLY: it turns an applied plan's log entry into a NEW
// job, plans it like any other write, and hands back the plan. The person applies that plan the
// normal way (pop-up, Approve), so a revert can never write without its own approval.
//
//   update -> every column the write changed goes back to its logged `before` value
//   create -> the record is marked inactive (statecode 1 + the table's first inactive status),
//             never deleted (only an admin's own delete job removes a record, ruled 10/7)
//   delete -> cannot be undone (the record is gone; its last values are in the log entry)
//
// RULED 10/7/26 (Dylan): a record is LEFT OUT if any column being undone has changed since the
// original write (someone edited it after us; undoing would wipe their edit without them knowing).
// The check is per COLUMN being undone, not the whole record: an unrelated later edit does not
// block. When one undone column moved, the WHOLE record is left out, never half-undone. Checked
// against the plan's own `before`, so apply's re-check (§5.4) and If-Match carry the guarantee
// through to the write.

const { validateJob, BIND_KEY } = require('./contract');
const { planJob, same, PlanRefused } = require('./resolve');
const { loadTable, refTable, OWNER, ownerSetOf } = require('./meta');
const { DataverseError } = require('./cli');
const { LOG_SET, MAX_PARTS, sha256, tooLargeToUndo } = require('./log');
const severity = require('./severity');

const UNDOABLE = new Set(['applied', 'applied with problems']);

function parseEntry(text) {
  const m = /```json\n([\s\S]*?)\n```/.exec(String(text || ''));
  if (!m) throw new Error('the log entry has no JSON block');
  return JSON.parse(m[1]);
}

// The applied entry for a plan id from this environment's log table, or null. An applied entry is
// keyed by the bare plan id (a cancel carries a -cHHMMSS suffix and wrote nothing).
// Pool #6j4f678wvGpHWGpJ (12/12/26; blind review 11/23 round-2 F1): an undo plans from the row's entry, and staff hold
// Create on the Write Log, so the row must also be the ENGINE's: every row of the entry created (createdby, stamped by
// Dataverse, never by the writer) by the person the entry names, and not before the entry's time (10 minutes of clock
// skew). No upper bound: a row that could not be written is parked and lands at a later apply (measured 12/12/26 over
// 1,504 live rows in the five apps: no creator mismatch outside the imported history, none created early, one landed
// 6 days late). ⚠ Residual: a person who types a row naming THEMSELVES passes; the stronger check (the creator holds the
// level that kind of apply needs) is a design call left to Dylan.
const LOG_SKEW_MS = 10 * 60 * 1000;
function rowsMadeBy(entry, rows, planId) {
  const who = String((entry && entry.person && entry.person.systemuserid) || '').toLowerCase();
  const t = Date.parse(entry && entry.time);
  for (const r of rows) {
    if (!who || String(r._createdby_value || '').toLowerCase() !== who) {
      throw new PlanRefused([`the Write Log row for plan ${planId} was not created by the person its entry names, so it is not the engine's record and nothing is undone from it`], 'nothing_to_undo');
    }
    const c = Date.parse(r.createdon);
    if (!Number.isFinite(t) || !Number.isFinite(c) || c < t - LOG_SKEW_MS) {
      throw new PlanRefused([`the Write Log row for plan ${planId} was created before the time its entry gives, so it is not the engine's record and nothing is undone from it`], 'nothing_to_undo');
    }
  }
}

function findEntry(dv, planId) {
  // 1.11.53 C1 review round 4 F5 (pool #6j9W5qMqqcG9QQ9r): a row whose entry cannot be read (no JSON block, malformed
  // JSON, a split payload that does not join) is refused as damaged, so the env search reports it instead of saying
  // no applied entry exists. Connection errors still pass through untouched.
  const LOCAL = "The full entry is in the writer's local log on the computer that applied it (~/.sbrm-dataverse/log/).";
  const damaged = () => new PlanRefused([`the Write Log entry for plan ${planId} is damaged (it does not hold a readable entry), so nothing is undone from it. ${LOCAL}`], 'nothing_to_undo');
  const isEntry = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
  const readEntry = (text) => {
    let v;
    try { v = parseEntry(text); } catch (e) { throw damaged(); }
    if (!isEntry(v)) throw damaged();
    return v;
  };
  // 1.11.53 C1 review F4: two rows are asked for, so a second row carrying the same key is seen and refused rather
  // than one picked by Dataverse's order (measured 12/14/26 over all five apps: none today).
  const rowOf = (key) => {
    const filter = encodeURIComponent(`sbrm_planid eq '${key}'`);
    const rows = dv.get(`${LOG_SET}?$select=sbrm_planid,sbrm_entry,createdon,_createdby_value&$filter=${filter}&$top=2`).value || [];
    if (rows.length > 1) throw new PlanRefused([`more than one Write Log row carries the key ${key}, so it is not clear which is the engine's record and nothing is undone`], 'nothing_to_undo');
    return rows[0] || null;
  };
  const row = rowOf(planId);
  if (!row) return null;
  const first = readEntry(row.sbrm_entry);
  // Split or not (round 2 F1: the split branch had no such check), the entry must name the plan it was found under.
  const otherPlan = () => new PlanRefused([`the Write Log row for plan ${planId} holds an entry that names another plan, so nothing is undone from it`], 'nothing_to_undo');
  if (first.plan_id !== planId) throw otherPlan();
  if (first.log_trimmed !== 'split') {
    rowsMadeBy(first, [row], planId);
    return first;
  }
  // An entry split across Write Log rows (lib/log.js fitRows, ruled 10/23): every part present, numbered, and from
  // this plan, or nothing is undone.
  const n = first.parts;
  if (!Number.isInteger(n) || n < 1 || n > MAX_PARTS || first.part !== 1 || typeof first.chunk !== 'string') throw new PlanRefused([`the Write Log entry for plan ${planId} says it is split, but its part numbering is damaged, so nothing is undone from it. ${LOCAL}`], 'nothing_to_undo');
  const chunks = [first.chunk];
  const rows = [row];
  for (let k = 2; k <= n; k += 1) {
    const r = rowOf(`${planId}-p${k}`);
    if (r) rows.push(r);
    if (!r) throw new PlanRefused([`part ${k} of ${n} of the Write Log entry for plan ${planId} is missing, so it cannot be undone from the log. ${LOCAL}`], 'nothing_to_undo');
    const p = readEntry(r.sbrm_entry);
    if (p.plan_id !== first.plan_id || p.part !== k || p.parts !== n || typeof p.chunk !== 'string') {
      throw new PlanRefused([`part ${k} of ${n} of the Write Log entry for plan ${planId} does not match it (another plan, or another numbering), so nothing is undone. ${LOCAL}`], 'nothing_to_undo');
    }
    chunks.push(p.chunk);
  }
  let whole;
  try { whole = JSON.parse(chunks.join('')); } catch (e) { throw damaged(); }
  if (!isEntry(whole)) throw damaged();
  if (whole.plan_id !== planId) throw otherPlan();
  rowsMadeBy(whole, rows, planId);
  return whole;
}

function localStamp(iso) {
  const d = new Date(iso);
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

// "/<set>(<guid>)" for a lookup's old value. The set comes from the navigation property's own
// relationship, so it is exact for an ordinary lookup; undoLookup below handles one with several sides.
function bindFor(dv, table, navKey, guid) {
  if (guid === null || guid === undefined) return null;
  const nav = table.navs.get(BIND_KEY.exec(navKey)[1]);
  if (!nav) throw new PlanRefused([`${table.entity.plural} no longer has the lookup ${navKey}`], 'invalid_job');
  // The old owner was a user or a team; the before image keeps only its id (R-1035). Neither found: point at
  // users, and the plan refuses the row as "does not exist".
  if (nav.referenced === OWNER) return `/${ownerSetOf(dv, guid) || 'systemusers'}(${String(guid).toLowerCase()})`;
  return `/${refTable(dv, table, nav.referenced).set}(${String(guid).toLowerCase()})`;
}

// { key, value } putting a lookup's old value back. A lookup with several sides (Customer) has one navigation property per
// target table and the log keeps only the id, so an old record not found on the side that was written is looked for on the
// others (1.11.56, pool #L3xCvHWGjfRJfFh3: the undo of a donor moved between an account and a person was refused). Found on
// none, or its own side not readable: the side that was written, and the plan refuses the row as "does not exist".
function undoLookup(dv, table, navKey, guid) {
  const own = { key: navKey, value: bindFor(dv, table, navKey, guid) };
  const name = BIND_KEY.exec(navKey)[1];
  const nav = table.navs.get(name);
  if (own.value === null) return own;
  const others = [...table.navs].filter(([n, x]) => n !== name && x.attr === nav.attr);
  if (!others.length) return own;
  const id = String(guid).toLowerCase();
  const look = (referenced) => {
    const ref = refTable(dv, table, referenced);
    try {
      dv.get(`${ref.set}(${id})?$select=${ref.primaryName}`);
      return { found: true, set: ref.set };
    } catch (e) {
      if (!(e instanceof DataverseError)) throw e;
      return { absent: e.code === '0x80040217' || e.status === 404 }; // Dataverse's own "no such record", as in component.js
    }
  };
  if (!look(nav.referenced).absent) return own;
  for (const [n, x] of others) {
    const r = look(x.referenced);
    if (r.found) return { key: `${n}@odata.bind`, value: `/${r.set}(${id})` };
  }
  return own;
}

function inactiveStatus(dv, table) {
  const r = dv.get(`EntityDefinitions(LogicalName='${table.entity.logical}')/Attributes(LogicalName='statuscode')`
    + '/Microsoft.Dynamics.CRM.StatusAttributeMetadata?$select=LogicalName&$expand=OptionSet($select=Options)');
  const hit = ((r.OptionSet && r.OptionSet.Options) || []).find((o) => o.State === 1);
  return hit ? hit.Value : null;
}

// read key ("_x_value" or "x") -> attribute logical name
function attrOfReadKey(k) {
  const m = /^_(.+)_value$/.exec(k);
  return m ? m[1] : k;
}

// Build the undo job (a raw job file) from an entry. Returns { raw, skipped, expect } where
// expect maps record id -> [{key, readKey?, attr?, value, text, label}] = what the record must
// still hold for the undo to be safe.
function buildJob(dv, entry) {
  if (!entry) throw new PlanRefused(['no applied entry for that plan (a cancelled plan wrote nothing)'], 'nothing_to_undo');
  if (entry.mode === 'merge') {
    throw new PlanRefused([`undoing a merge is not built yet. The Write Log entry for plan ${entry.plan_id} holds both records in full as they were and every record the merge moved, so a rebuild is possible; ask Dylan.`], 'not_built');
  }
  if (!UNDOABLE.has(entry.outcome)) throw new PlanRefused([`that plan's outcome is "${entry.outcome}"; there is nothing to undo`], 'nothing_to_undo');
  // An entry too large for its Write Log row keeps only ids and outcomes there (lib/log.js fitForRow, D-1174).
  const tooLarge = tooLargeToUndo(entry);
  if (tooLarge) throw new PlanRefused([tooLarge], 'nothing_to_undo');
  if (entry.mode === 'delete') {
    throw new PlanRefused([`a delete cannot be undone by the toolkit. Every column of each deleted record, as it stood, is in the Write Log entry for plan ${entry.plan_id}; a record can be keyed back from there by hand (it gets a new id).`], 'nothing_to_undo');
  }
  if (entry.mode !== 'update' && entry.mode !== 'create') throw new PlanRefused([`cannot undo a ${entry.mode}`], 'nothing_to_undo');
  const table = loadTable(dv, entry.table);
  if (!table) throw new PlanRefused([`there is no table "${entry.table}" any more`], 'table_missing');

  const skipped = [];
  const rows = [];
  const expect = new Map();
  const verify = new Set();
  const status = entry.mode === 'create' ? inactiveStatus(dv, table) : null;
  if (entry.mode === 'create' && status === null) throw new PlanRefused([`${table.entity.plural} has no inactive status, so a created record cannot be marked inactive`], 'nothing_to_undo');

  for (const r of entry.rows) {
    if (r.outcome !== 'written') {
      skipped.push({ name: r.name, id: r.id || null, why: `not undone: the original write reported "${r.outcome}"` });
      continue;
    }
    if (entry.mode === 'update') {
      const changes = r.changes || [];
      if (!changes.length) continue;
      const body = {};
      const keyOf = new Map(); // column written -> the key that undoes it (another side of the same lookup when it moved)
      for (const c of changes) {
        const back = BIND_KEY.test(c.column) ? undoLookup(dv, table, c.column, c.old) : { key: c.column, value: c.old };
        body[back.key] = back.value;
        keyOf.set(c.column, back.key);
        verify.add(BIND_KEY.test(c.column) ? table.navs.get(BIND_KEY.exec(c.column)[1]).attr : c.column);
      }
      rows.push({ name: r.name, id: r.id, body });
      // A long new value may be kept as its hash only (lib/log.js fitForRow 'hashed'): compared by hash below.
      expect.set(r.id, changes.map((c) => ({ key: keyOf.get(c.column), value: c.new, hash: c.new_sha256, text: c.new_sha256 ? `(${c.new_length} characters)` : c.new_text, label: c.label })));
    } else {
      rows.push({ name: r.name, id: r.id, body: { statecode: 1, statuscode: status } });
      verify.add('statecode').add('statuscode');
      const after = Object.entries(r.after || {}).filter(([k]) => k !== table.entity.primaryId);
      const hashed = Object.entries(r.after_sha256 || {}).filter(([k]) => k !== table.entity.primaryId);
      for (const [k] of [...after, ...hashed]) verify.add(attrOfReadKey(k));
      const label = (k) => (table.attrs.get(attrOfReadKey(k)) || {}).label || k;
      expect.set(r.id, [
        ...after.map(([k, v]) => ({ readKey: k, value: v, text: v === null ? '(blank)' : String(v), label: label(k) })),
        ...hashed.map(([k, h]) => ({ readKey: k, hash: h, text: '(a long value)', label: label(k) })),
      ]);
    }
  }
  if (!rows.length) {
    throw new PlanRefused(['nothing to undo:', ...skipped.map((s) => `  ${s.name}: ${s.why}`)], 'nothing_to_undo');
  }
  const fields = [...new Set(rows.flatMap((x) => Object.keys(x.body)))].sort();
  const when = entry.time ? localStamp(entry.time) : 'an unknown time';
  const by = entry.person ? entry.person.fullname : 'unknown';
  const raw = {
    contract: 'sbrm-dv-job/1',
    kind: 'rows',
    env: entry.env,
    table: entry.table,
    mode: 'update',
    source: `revert ${entry.plan_id}`,
    reason: `Undo plan ${entry.plan_id} ("${entry.headline}", applied ${when} by ${by}).`.slice(0, 500),
    intent: { verb: 'update', count: rows.length, table: entry.table, fields },
    verify: [...verify].sort(),
    rows,
  };
  return { raw, skipped, expect };
}

// The whole revert: build the job, plan it, leave out every record whose undone columns moved.
// Returns { plan, raw } (plan not yet saved).
function planRevert(dv, entry, { envs, access, warnRows }) {
  const { raw, skipped, expect } = buildJob(dv, entry);
  const { errors, job } = validateJob(raw, { envs });
  if (errors.length) throw new PlanRefused(['the undo job is not valid (an engine bug; nothing was planned):', ...errors], 'engine_bug');
  let plan;
  try {
    plan = planJob(dv, job, { envs, access, warnRows });
  } catch (e) {
    if (e instanceof PlanRefused && skipped.length) e.reasons.push(...skipped.map((s) => `  ${s.name}: ${s.why}`));
    throw e;
  }

  const keep = [];
  const moved = [];
  for (const row of plan.rows) {
    const diffs = [];
    for (const x of expect.get(row.id) || []) {
      const readKey = x.readKey || plan.columns[x.key].read_key;
      const now = row.before[readKey];
      if (x.hash ? now !== null && now !== undefined && sha256(now) === x.hash : same(now, x.value)) continue;
      const shown = (row.changes.find((c) => c.column === x.key) || {}).old_text;
      diffs.push(`${x.label}: ${x.text} -> ${shown !== undefined ? shown : (now === null ? '(blank)' : now)}`);
    }
    if (diffs.length) moved.push({ name: row.name, id: row.id, why: `changed since plan ${entry.plan_id}, so it is left as it is (${diffs.join('; ')})` });
    else keep.push(row);
  }
  const refused = [...skipped, ...plan.refused, ...moved];
  if (!keep.length) {
    throw new PlanRefused(['every record changed since the original write (or was already undone); nothing to undo:', ...refused.map((x) => `  ${x.name}: ${x.why}`)], 'every_row_moved');
  }
  // The severity of the undo as it will be approved (fewer rows than the original plan if some moved).
  const sev = plan.severity && severity.assess({ count: keep.length, noun: plan.severity.noun }, { warnRows: plan.severity.warn_rows });
  return { plan: { ...plan, rows: keep, refused, severity: sev, reverts_plan_id: entry.plan_id }, raw };
}

module.exports = { planRevert, buildJob, findEntry, parseEntry, inactiveStatus };

