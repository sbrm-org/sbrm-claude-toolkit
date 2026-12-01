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
//   {"closed_through": "2025-09-30", "locked_on": {"FY26": "2026-12-14", ...}}
//
// closed_through is the last day of the last closed FY (a Sep 30, never below 9/30/2025); locked_on holds the day
// each FY from FY26 on was declared locked (the late-entry exception needs the lock MOMENT: that day at 08:00Z, 00:00
// PST). FY25 and earlier locked under the old rule, so their moment stays Dec 1 08:00Z of the year they ended.
// Declaring a lock = ONE change of that value through the `setting` kind (logged, revertable).
// FAIL CLOSED: a value that cannot be read or does not validate refuses the whole plan or apply. Nothing falls back
// to a date rule.
//
// Which tables, and their book-date column, come from envs.json (`closed_year`, per environment), so the
// list is patched centrally. A table not listed there is not guarded, and its environment's variable is never read.

const SCHEMA = 'sbrm_ClosedFiscalYears';
const FLOOR_CLOSED = '2025-09-30'; // permanent: everything before FY26 is closed for good
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const FY_KEY = /^FY(\d{2})$/;

class ClosedYearUnavailable extends Error {
  constructor(message) {
    super(`${message}. The closed-fiscal-year lock (${SCHEMA}) could not be read, so nothing on a guarded table is planned or written. Tell Dylan.`);
    this.name = 'ClosedYearUnavailable';
    this.reason = 'closed_year_unavailable';
  }
}

// The raw value (its value row, else its default) from the environment.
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
  return vals.length && vals[0] !== null && vals[0] !== '' ? vals[0] : rows[0].defaultvalue;
}

// The validated lock: { closedThrough: 'YYYY-09-30', locks: { <FY end year>: 'YYYY-MM-DDT08:00:00Z' } }.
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
    if (!m || typeof d !== 'string' || !DAY.test(d)) throw new ClosedYearUnavailable(`${SCHEMA} locked_on entries are "FYnn": "YYYY-MM-DD"`);
    locks[2000 + Number(m[1])] = `${d}T08:00:00Z`;
  }
  for (let y = Number(FLOOR_CLOSED.slice(0, 4)) + 1; y <= Number(ct.slice(0, 4)); y += 1) {
    if (!locks[y]) throw new ClosedYearUnavailable(`${SCHEMA} closes FY${String(y).slice(2)} but has no locked_on date for it`);
  }
  return { closedThrough: ct, locks };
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
// they ended (the old rule, fixed history). FY26 on: the declared day at 08:00Z.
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
  const m = new Date(Date.parse(createdon) - 8 * 3600 * 1000).toISOString().slice(0, 10);
  return `book date moves out of closed FY${String(fyOf(d)).slice(2)}: entered ${Number(m.slice(5, 7))}/${Number(m.slice(8, 10))}/${m.slice(0, 4)}, `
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

// The guarded book-date column for this env + table, or null.
function guardFor(envInfo, table) {
  const g = (envInfo && envInfo.closed_year) || {};
  return Object.prototype.hasOwnProperty.call(g, table) ? g[table] : null;
}

module.exports = {
  SCHEMA, ClosedYearUnavailable, load, parse, closedThrough, bookDay, isOpen, why, lockedAt,
  guardFor, lateEntry, lateEntryNote, linksFor, linkFix, linkFixNote,
};
