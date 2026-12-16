'use strict';
// The closed-fiscal-year guard (DESIGN.md §8d), the Node port of `Donor App Reference\audited_fy.py`.
//
// HARD RULE (Dylan 7/30/26 for QBO, restated 9/24/26 for donor-app gifts): once a fiscal year is closed,
// its gifts are CLOSED. No creating, deactivating, recoding or re-pointing a gift or soft credit whose book
// date falls in a closed FY. Three exceptions: a MERGE may re-point closed-year gifts to the kept donor, because
// it changes attribution, not finances (Dylan 10/7/26, lib/merge; its UNDO too, Dylan 11/18/26); LATE ENTRY (Dylan 10/8/26, below); and the
// PLEDGE LINK (Dylan 10/16/26, below).
//
// WHEN A YEAR CLOSES: WHEN DYLAN DECLARES IT (Dylan 12/1/26: "we're not locked until we say we are and send in
// all the materials for audit"). This retires the 9/29/26 rule of time (each FY locked itself on the Dec 1 after it
// ended), which went live 12/1/26 00:00 PT. The lock is the value of ONE environment variable in the environment,
// `sbrm_ClosedFiscalYears` (JSON), read at every plan and every apply:
//
//   {"closed_through": "2025-09-30", "locked_on": {"FY26": "2026-12-14T23:05:00Z", ...}}
//
// closed_through is the last day of the last closed FY (a Sep 30, never below 9/30/2025); locked_on holds the MOMENT
// each FY from FY26 on was declared locked (the late-entry exception needs it): an exact UTC instant (Dylan 12/1/26,
// "Exact time"), or a plain day read as the END of that day (next day 08:00Z, the safe side). It must fall after the
// FY ended, and only for a year closed_through closes. FY25 and earlier locked under the old rule, so their moment
// stays Dec 1 08:00Z of the year they ended. Declaring a lock = ONE change of that value through the `setting` kind
// (logged; changeProblem below decides what may be written). Reopening (Dylan 12/1/26: allowed; "any admin could do
// it") = closed_through back one year AND that year's locked_on entry removed; half of it refuses. A reopen cannot be
// reverted to the old lock moment once that moment is more than an hour old: re-locking records a NEW moment (the safe
// side for late entry). Known limit, ruled (Dylan 12/1/26, "admins are trusted"): a System Administrator can still
// edit the variable in the maker portal, outside every check here.
// FAIL CLOSED: a value that cannot be read or does not validate refuses the whole plan or apply. Nothing falls back
// to a date rule.
//
// Which tables, and their book-date column, come from envs.json (`closed_year`, per environment), so the
// list is patched centrally. A table not listed there is not guarded, and its environment's variable is never read.

const SCHEMA = 'sbrm_ClosedFiscalYears';
const FLOOR_CLOSED = '2025-09-30'; // permanent: everything before FY26 is closed for good
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/; // an exact UTC moment (review F13)
const FY_KEY = /^FY(\d{2})$/;

// A real calendar day (review F4: '2026-13-01' and '2026-02-30' matched the shape and were accepted).
function realDay(d) {
  const t = Date.parse(`${d}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === d;
}

// The UTC moment (ISO) FY<fy> locked, from a locked_on entry; refuses a value that is not a real day or instant, or
// that falls before the FY ended (review F6: a year typo opened late entry for the whole closed year).
function lockMoment(fy, raw) {
  let day;
  let moment;
  if (typeof raw === 'string' && INSTANT.test(raw) && realDay(raw.slice(0, 10)) && !Number.isNaN(Date.parse(raw))
    && new Date(Date.parse(raw)).toISOString().slice(0, 19) === raw.slice(0, 19)) { // NaN check: review round 3 F15
    moment = raw;
    // An instant is compared to the FY's end as an instant: Oct 1 00:00 PDT = 07:00Z (review round 2 F8: a fixed 8 h
    // shift refused a valid lock declared between 00:00 and 01:00 PDT on Oct 1).
    if (Date.parse(raw) < Date.parse(`${fy}-10-01T07:00:00Z`)) throw new ClosedYearUnavailable(`${SCHEMA} locked_on["FY${String(fy).slice(2)}"] is before FY${String(fy).slice(2)} ended (9/30/${fy})`);
    return moment;
  } else if (typeof raw === 'string' && DAY.test(raw) && realDay(raw)) {
    day = raw;
    moment = `${new Date(Date.parse(`${raw}T00:00:00Z`) + 24 * 3600 * 1000).toISOString().slice(0, 10)}T08:00:00Z`;
  } else {
    throw new ClosedYearUnavailable(`${SCHEMA} locked_on["FY${String(fy).slice(2)}"] is not a real date or UTC instant`);
  }
  if (day < `${fy}-10-01`) throw new ClosedYearUnavailable(`${SCHEMA} locked_on["FY${String(fy).slice(2)}"] is before FY${String(fy).slice(2)} ended (9/30/${fy})`);
  return moment;
}

class ClosedYearUnavailable extends Error {
  constructor(message) {
    super(`${message}. The closed-fiscal-year lock (${SCHEMA}) could not be read, so nothing on a guarded table is planned or written. Tell Dylan.`);
    this.name = 'ClosedYearUnavailable';
    this.reason = 'closed_year_unavailable';
  }
}

// The CURRENT VALUE row's value from the environment. The definition's default is never used (review F10): the variable
// was made with no default on purpose, so a lost value row refuses instead of silently reopening a year.
function readRaw(dv) {
  const f = encodeURIComponent(`schemaname eq '${SCHEMA}'`);
  let rows;
  try {
    rows = dv.get(`environmentvariabledefinitions?$select=defaultvalue&$filter=${f}`
      + '&$expand=environmentvariabledefinition_environmentvariablevalue($select=value)').value || [];
  } catch (e) {
    throw new ClosedYearUnavailable(`reading ${SCHEMA} failed (${e && e.message})`);
  }
  if (rows.length !== 1) throw new ClosedYearUnavailable(`${SCHEMA} was not found (${rows.length} definitions)`);
  const vals = (rows[0].environmentvariabledefinition_environmentvariablevalue || []).map((v) => v.value);
  if (vals.length !== 1 || vals[0] === null || vals[0] === undefined || vals[0] === '') {
    throw new ClosedYearUnavailable(`${SCHEMA} has no current value (${vals.length} value rows); its default is never used`);
  }
  return vals[0];
}

// The validated lock: { closedThrough: 'YYYY-09-30', locks: { <FY end year>: <lock moment, UTC ISO> } }.
function parse(raw) {
  if (raw === null || raw === undefined || raw === '') throw new ClosedYearUnavailable(`${SCHEMA} has no value`);
  let v;
  try { v = JSON.parse(raw); } catch (e) { throw new ClosedYearUnavailable(`${SCHEMA} is not JSON`); }
  const keys = v && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v).sort() : [];
  if (keys.join(',') !== 'closed_through,locked_on' || !v.locked_on || typeof v.locked_on !== 'object' || Array.isArray(v.locked_on)) {
    throw new ClosedYearUnavailable(`${SCHEMA} must be {"closed_through": "YYYY-09-30", "locked_on": {...}}`);
  }
  const ct = v.closed_through;
  if (typeof ct !== 'string' || !DAY.test(ct) || !ct.endsWith('-09-30')) throw new ClosedYearUnavailable(`${SCHEMA} closed_through must be a Sep 30 (YYYY-09-30)`);
  if (ct < FLOOR_CLOSED) throw new ClosedYearUnavailable(`${SCHEMA} closed_through ${ct} is below the permanent floor ${FLOOR_CLOSED}`);
  const locks = {};
  for (const [k, d] of Object.entries(v.locked_on)) {
    const m = FY_KEY.exec(k);
    if (!m) throw new ClosedYearUnavailable(`${SCHEMA} locked_on keys are "FYnn"`);
    const fy = 2000 + Number(m[1]);
    // Review F9/F21 (Dylan 12/1/26: reopening is allowed, by any toolkit admin, but the value must stay consistent).
    if (fy > Number(ct.slice(0, 4))) throw new ClosedYearUnavailable(`${SCHEMA} has locked_on["${k}"] but closed_through ${ct} leaves FY${m[1]} open: a reopen removes the entry, a lock raises closed_through`);
    locks[fy] = lockMoment(fy, d);
  }
  for (let y = Number(FLOOR_CLOSED.slice(0, 4)) + 1; y <= Number(ct.slice(0, 4)); y += 1) {
    if (!locks[y]) throw new ClosedYearUnavailable(`${SCHEMA} closes FY${String(y).slice(2)} but has no locked_on date for it`);
  }
  return { closedThrough: ct, locks };
}

// What is wrong with changing the lock from `beforeRaw` to `afterRaw` at `nowMs`, or null when it is a valid change
// (review round 2 F12/F13: nothing checked the value where it is written, so a typo or a half change reached every
// consumer). Run by the `setting` kind at plan and again at apply. The ONLY changes allowed:
//   LOCK    closed_through up exactly one year; earlier locked_on entries untouched; the new year's entry an EXACT UTC
//           instant within the last HOUR (not more than 5 minutes ahead), checked at plan and again at apply, so a
//           typed or mistyped date, or a moment far before the write, is refused (review round 3 F4/F10: a 24-hour
//           window let gifts entered while the year was still open count as late entries).
//   REOPEN  (Dylan 12/1/26: allowed; "any admin could do it") closed_through down exactly one year and that year's
//           entry removed.
// Anything else, including an edit to the lock history, is refused. A current value that does not itself parse is
// NEVER replaced through the toolkit (review round 3 F9: a "repair" skipped every rule): restore it in the maker portal
// to the last value the toolkit wrote (the Write Log row of the last setting change).
const LOCK_FRESH_MS = 60 * 60 * 1000;
const LOCK_SKEW_MS = 5 * 60 * 1000;
function changeProblem(beforeRaw, afterRaw, nowMs = Date.now()) {
  let after;
  try { after = parse(afterRaw); } catch (e) { return e.message; }
  let before;
  try { before = parse(beforeRaw); } catch (e) {
    return `the current value of ${SCHEMA} is not valid (${e.message.split('. The closed-fiscal-year')[0]}); it is never repaired through the toolkit. Restore it in the maker portal to the last value the toolkit wrote (Write Log), then plan again`;
  }
  const by = Number(before.closedThrough.slice(0, 4));
  const ay = Number(after.closedThrough.slice(0, 4));
  const rawAfter = JSON.parse(afterRaw).locked_on;
  const rawBefore = JSON.parse(beforeRaw).locked_on;
  const same = (keys) => keys.every((k) => rawAfter[k] === rawBefore[k]);
  if (ay === by + 1) {
    const key = `FY${String(ay).slice(2)}`;
    const old = Object.keys(rawBefore);
    if (Object.keys(rawAfter).length !== old.length + 1 || !same(old)) return 'a lock adds ONE locked_on entry and leaves the earlier ones exactly as they were';
    const v = rawAfter[key];
    if (typeof v !== 'string' || !INSTANT.test(v)) return `a new lock records the exact moment it is declared (YYYY-MM-DDTHH:MM:SSZ, UTC), not "${v}"`;
    const t = Date.parse(v);
    if (t > nowMs + LOCK_SKEW_MS || t < nowMs - LOCK_FRESH_MS) return `the new lock moment ${v} is not now (it must be within the last hour); declare it with audited_fy.declare_value(${ay})`;
    return null;
  }
  if (ay === by - 1) {
    const key = `FY${String(by).slice(2)}`;
    const keep = Object.keys(rawBefore).filter((k) => k !== key);
    if (Object.keys(rawAfter).length !== keep.length || !same(keep) || key in rawAfter) return `a reopen of FY${String(by).slice(2)} removes its locked_on entry and leaves the others exactly as they were`;
    return null;
  }
  if (ay === by) return 'the lock history (locked_on) is never edited; a lock raises closed_through one year, a reopen lowers it one year';
  return `closed_through moves one year at a time (${before.closedThrough} -> ${after.closedThrough} skips years)`;
}

// Read and validate the lock from the environment. Call ONCE per plan or apply, only when a guarded table is involved.
function load(dv) {
  return parse(readRaw(dv));
}

function need(cfg) {
  if (!cfg || typeof cfg.closedThrough !== 'string') throw new ClosedYearUnavailable('the closed-year check ran without the lock (engine bug)');
  return cfg;
}

// The last day of the last CLOSED fiscal year, as declared, as YYYY-MM-DD.
function closedThrough(cfg) {
  return need(cfg).closedThrough;
}

// The LOCAL calendar day of a stored book date. Dataverse stores it at local midnight, 07:00Z (PDT) or
// 08:00Z (PST); a 6-hour shift lands each on its own day (same rule as audited_fy._day). A date-only
// string is taken as is. Unknown -> null.
function bookDay(v) {
  if (v === null || v === undefined || v === '') return null;
  const s = String(v);
  if (!s.includes('T')) return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
  const t = Date.parse(/[zZ]|[+-]\d{2}:?\d{2}$/.test(s) ? s : `${s}Z`);
  if (Number.isNaN(t)) return null;
  return new Date(t - 6 * 3600 * 1000).toISOString().slice(0, 10);
}

// True only when the book date is AFTER the last declared closed FY. An unknown date is NOT open (refused).
function isOpen(bookdate, cfg) {
  const ct = closedThrough(cfg);
  const d = bookDay(bookdate);
  return d !== null && d > ct;
}

function fyOf(day) {
  const [y, m] = day.split('-').map(Number);
  return m >= 10 ? y + 1 : y;
}

function why(bookdate, cfg) {
  const d = bookDay(bookdate);
  if (d === null) return 'has no book date, so the closed-year rule cannot be checked';
  const [cy, cm, cd] = closedThrough(cfg).split('-');
  return `is in a closed fiscal year (book date ${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}/${d.slice(0, 4)}, FY${String(fyOf(d)).slice(2)}; `
    + `closed through ${Number(cm)}/${Number(cd)}/${cy}). Closed-year gifts are never modified`;
}

// When the book date's FY locked (UTC ISO), or null when it is not closed. FY25 and earlier: Dec 1 08:00Z of the year
// they ended (the old rule, fixed history). FY26 on: the declared moment (lockMoment: an exact instant, or the end of a declared day).
function lockedAt(bookdate, cfg) {
  const c = need(cfg);
  const d = bookDay(bookdate);
  if (d === null) return null;
  const fy = fyOf(d);
  if (fy > Number(c.closedThrough.slice(0, 4))) return null;
  if (fy <= Number(FLOOR_CLOSED.slice(0, 4))) return `${fy}-12-01T08:00:00Z`;
  return c.locks[fy] || null;
}

// THE SECOND EXCEPTION, late entry (Dylan 10/8/26, "yes"): a gift CREATED after its book date's fiscal year
// locked was never in that year's closed books, so its BOOK DATE ALONE may be moved into an open year. Narrow:
// the change sets only the book-date column, the new date is open, and the record was created at or after the
// moment the old date's FY locked (lockedAt). Case: GIK batch 2026_858, entered 10/8/26, put 17 gifts into
// 2006-2025 by misreading "26"; moving them out RESTORES the closed years. Same rule as audited_fy.late_entry_fix.
function lateEntry(oldBookdate, createdon, body, col, cfg) {
  const keys = Object.keys(body || {});
  if (keys.length !== 1 || keys[0] !== col || !isOpen(body[col], cfg)) return false;
  const lock = lockedAt(oldBookdate, cfg);
  const made = createdon ? Date.parse(/[zZ]|[+-]\d{2}:?\d{2}$/.test(String(createdon)) ? createdon : `${createdon}Z`) : NaN;
  return lock !== null && !Number.isNaN(made) && made >= Date.parse(lock);
}

// The plan's note on a row that uses the exception, so the person sees it before the Yes.
function lateEntryNote(oldBookdate, createdon) {
  const d = bookDay(oldBookdate);
  // The Pacific date (review round 3 F16: a fixed 8 h shift showed the previous day during PDT).
  const m = new Date(Date.parse(createdon)).toLocaleDateString('en-US', { timeZone: 'America/Los_Angeles' });
  return `book date moves out of closed FY${String(fyOf(d)).slice(2)}: entered ${m}, `
    + 'after that year locked, so it was never in its closed books (late-entry exception, Dylan 10/8/26)';
}

// THE THIRD EXCEPTION, pledge link (Dylan 10/16/26: "I dont think that would change the books really. because we
// were accounting for it correctly in qbo, the donor app just needs to be fixed"). Pledges are CRM promises, not
// booked income (QBO 1202 Pledge Receivable is $0), so which record carries a pledge link changes no books. A
// closed-year gift may have ONLY a listed lookup (envs.json `closed_year_links`: the pledge) set or cleared;
// amount, date, GL, donor and status stay locked. Case: PLDG-00002067 (Barry Goss), FY25 payment TRN-00291885
// linked on the gift, whose soft credit is the record the pledge counts.
const BIND = /^(.+)@odata\.bind$/;

function linkFix(body, navs) {
  const keys = Object.keys(body || {});
  if (!keys.length || !Array.isArray(navs) || !navs.length) return false;
  return keys.every((k) => { const m = BIND.exec(k); return !!m && navs.includes(m[1]); });
}

function linkFixNote(bookdate) {
  const d = bookDay(bookdate);
  return `closed FY${String(fyOf(d)).slice(2)} gift: only its pledge link changes, nothing booked moves `
    + '(pledge-link exception, Dylan 10/16/26)';
}

// The lookups a closed-year record may still have set or cleared, for this env + table ([] when none).
function linksFor(envInfo, table) {
  const g = (envInfo && envInfo.closed_year_links) || {};
  return Object.prototype.hasOwnProperty.call(g, table) ? [...g[table]] : [];
}

// THE FOURTH EXCEPTION, donor (Dylan 12/16/26: "changing just the donor on a gift, I think is fine"). Who a gift or soft
// credit is credited to moves no money, so a closed-year one may have its donor ALONE changed to fix a mistake
// (envs.json `closed_year_donor`: the account and contact arms of the donor lookup). Exactly one key, never blank;
// amount, date, GL, designation and status stay locked. A main donor (hard credit) can move the 990's donor lists,
// which the engine cannot judge, so the note says to check. Case: TRN-00293188.
function donorFix(body, navs) {
  const keys = Object.keys(body || {});
  if (keys.length !== 1 || !Array.isArray(navs)) return false;
  const m = BIND.exec(keys[0]);
  const to = body[keys[0]];
  return !!m && navs.includes(m[1]) && typeof to === 'string' && to.trim() !== '';
}

function donorFixNote(bookdate) {
  const d = bookDay(bookdate);
  return `closed FY${String(fyOf(d)).slice(2)} gift: only its donor changes, no money moves (donor exception, Dylan 12/16/26). `
    + 'Only to fix a mistake; if this is the main donor, not a soft credit, check the 990 donor lists first';
}

// The donor lookups a closed-year record may have changed, for this env + table ([] when none).
function donorFor(envInfo, table) {
  const g = (envInfo && envInfo.closed_year_donor) || {};
  return Object.prototype.hasOwnProperty.call(g, table) ? [...g[table]] : [];
}

// The guarded book-date column for this env + table, or null.
function guardFor(envInfo, table) {
  const g = (envInfo && envInfo.closed_year) || {};
  return Object.prototype.hasOwnProperty.call(g, table) ? g[table] : null;
}

module.exports = {
  SCHEMA, ClosedYearUnavailable, load, parse, changeProblem, closedThrough, bookDay, isOpen, why, lockedAt,
  guardFor, lateEntry, lateEntryNote, linksFor, linkFix, linkFixNote,
  donorFor, donorFix, donorFixNote,
};
