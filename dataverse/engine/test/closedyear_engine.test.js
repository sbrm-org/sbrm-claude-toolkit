'use strict';
// The closed-year guard inside plan and apply (DESIGN.md §8d). The fake's contacts stand in for gifts:
// envs.json-style config guards `contacts` on `sbrm_bookdate` (date only, user local, as the real book date).
// Since 12/1/26 the lock is DECLARED (the fake's sbrm_ClosedFiscalYears: FY25 closed, FY26 open by default), so the
// dates are fixed; a test that sets dv.fyLock between plan and apply is "Dylan declared the lock in between".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sbrmdv-closed-'));
process.env.SBRM_DV_HOME = path.join(HOME, 'store');

const { validateJob } = require('../lib/contract');
const { planJob, PlanRefused } = require('../lib/resolve');
const { savePlan } = require('../lib/store');
const { applyPlan } = require('../lib/apply');
const { fakeDv, IDS, ACCESS } = require('./fake');

const ENVS = { donorapp: { host: 'https://example.invalid', name: 'Donor App', closed_year: { contacts: 'sbrm_bookdate' } } };

// A date in the last CLOSED fiscal year (FY25), and one in the OPEN year (FY26), both as stored (07:00Z).
const closedThru = '2025-09-30';
const CLOSED = `${closedThru}T07:00:00Z`;
const openYear = 2025;
const OPEN = `${openYear}-10-02T07:00:00Z`;             // the day after open-from
const OPEN2 = `${openYear}-10-03T07:00:00Z`;
// A declared FY26 lock (day-only form, still accepted when read; a NEW lock is written as an exact instant).
const DECLARE_FY26 = '{"closed_through": "2026-09-30", "locked_on": {"FY26": "2026-12-14"}}';

function job(raw) {
  const fields = [...new Set(raw.rows.flatMap((r) => Object.keys(r.body)))].sort();
  const res = validateJob({
    contract: 'sbrm-dv-job/1', kind: 'rows', env: 'donorapp', table: 'contacts', source: 'test', reason: 'Test.',
    intent: { verb: raw.mode, count: raw.rows.length, table: 'contacts', fields }, ...raw,
  }, { envs: ENVS });
  assert.deepEqual(res.errors, []);
  return res.job;
}
const plan = (dv, raw) => planJob(dv, job(raw), { envs: ENVS, access: ACCESS });

test('an update to a closed-year record is left out; an open one goes ahead', () => {
  const dv = fakeDv();
  dv.touch('contacts', IDS.jane, { sbrm_bookdate: CLOSED });
  dv.touch('contacts', IDS.bob, { sbrm_bookdate: OPEN });
  const p = plan(dv, { mode: 'update', rows: [
    { name: 'Jane Example', id: IDS.jane, body: { address1_city: 'X' } },
    { name: 'Bob Sample', id: IDS.bob, body: { address1_city: 'X' } },
  ] });
  assert.deepEqual(p.rows.map((r) => r.id), [IDS.bob]);
  assert.match(p.refused[0].why, /^this record is in a closed fiscal year \(book date .*\)\. Closed-year gifts are never modified$/);
  assert.equal(p.closed_year_column, 'sbrm_bookdate');
});

test('an open record cannot be MOVED into a closed year, and a record with no date is refused', () => {
  const dv = fakeDv();
  dv.touch('contacts', IDS.bob, { sbrm_bookdate: OPEN });
  assert.throws(() => plan(dv, { mode: 'update', rows: [{ name: 'Bob Sample', id: IDS.bob, body: { sbrm_bookdate: CLOSED } }] }),
    (e) => e instanceof PlanRefused && /the new book date is in a closed fiscal year/.test(e.message));
  dv.touch('contacts', IDS.jane, { sbrm_bookdate: null });
  assert.throws(() => plan(dv, { mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { address1_city: 'X' } }] }),
    /has no book date, so the closed-year rule cannot be checked/);
});

test('deactivating a closed-year record is refused like any other edit', () => {
  const dv = fakeDv();
  dv.touch('contacts', IDS.jane, { sbrm_bookdate: CLOSED });
  assert.throws(() => plan(dv, { mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { statecode: 1, statuscode: 2 } }] }),
    /closed fiscal year/);
});

test('a create dated in a closed year, or with no date, is refused; an open one is planned', () => {
  const dv = fakeDv();
  assert.throws(() => plan(dv, { mode: 'create', rows: [{ name: 'Old Gift', body: { lastname: 'Old', sbrm_bookdate: CLOSED } }] }), /the book date is in a closed fiscal year/);
  assert.throws(() => plan(dv, { mode: 'create', rows: [{ name: 'No Date', body: { lastname: 'NoDate' } }] }), /has no book date/);
  assert.equal(plan(dv, { mode: 'create', rows: [{ name: 'New Gift', body: { lastname: 'New', sbrm_bookdate: OPEN } }] }).rows.length, 1);
});

test('a table that is not guarded is untouched by the rule', () => {
  const dv = fakeDv();
  dv.touch('contacts', IDS.jane, { sbrm_bookdate: CLOSED });
  const res = validateJob({ contract: 'sbrm-dv-job/1', kind: 'rows', env: 'donorapp', table: 'contacts', mode: 'update', source: 't', reason: 'T.',
    intent: { verb: 'update', count: 1, table: 'contacts', fields: ['address1_city'] },
    rows: [{ name: 'Jane Example', id: IDS.jane, body: { address1_city: 'X' } }] }, { envs: { donorapp: { host: 'h', name: 'Donor App' } } });
  const p = planJob(dv, res.job, { envs: { donorapp: { host: 'h', name: 'Donor App' } }, access: ACCESS });
  assert.equal(p.rows.length, 1);
  assert.equal(p.closed_year_column, null);
});

test('the date alone never closes a year: a plan applied after Dec 1 still goes ahead (Dylan 12/1/26)', () => {
  const dv = fakeDv();
  dv.touch('contacts', IDS.bob, { sbrm_bookdate: OPEN });
  const p = plan(dv, { mode: 'update', rows: [{ name: 'Bob Sample', id: IDS.bob, body: { sbrm_bookdate: OPEN2 } }] });
  const { id } = savePlan(p, { now: new Date(2026, 11, 2, 9, 0) });
  const res = applyPlan(id, { access: ACCESS, connect: () => dv, confirm: () => ({ approved: true }), now: new Date(2026, 11, 2, 9, 5) });
  assert.equal(res.outcome, 'applied');
  assert.equal(dv.data.contacts[IDS.bob].sbrm_bookdate, OPEN2);
});

test('APPLY re-checks: a lock Dylan declares between plan and apply is caught', () => {
  const dv = fakeDv();
  dv.touch('contacts', IDS.bob, { sbrm_bookdate: OPEN });
  const p = plan(dv, { mode: 'update', rows: [{ name: 'Bob Sample', id: IDS.bob, body: { sbrm_bookdate: OPEN2 } }] });
  const { id } = savePlan(p);
  dv.fyLock = DECLARE_FY26;
  const asked = () => { throw new Error('no pop-up: every row left out'); };
  assert.throws(() => applyPlan(id, { access: ACCESS, connect: () => dv, confirm: asked }), /every row changed since the plan[\s\S]*closed fiscal year/);
  assert.equal(dv.data.contacts[IDS.bob].sbrm_bookdate, OPEN, 'nothing written');
});

test('APPLY re-checks the NEW date too: a move into the year just declared locked is caught', () => {
  const dv = fakeDv();
  const nextYearDate = `${openYear + 1}-10-02T07:00:00Z`; // in the fiscal year AFTER the one that locks
  dv.touch('contacts', IDS.bob, { sbrm_bookdate: nextYearDate });
  const p = plan(dv, { mode: 'update', rows: [{ name: 'Bob Sample', id: IDS.bob, body: { sbrm_bookdate: OPEN2 } }] });
  const { id } = savePlan(p);
  dv.fyLock = DECLARE_FY26;
  const asked = () => { throw new Error('no pop-up: every row left out'); };
  assert.throws(() => applyPlan(id, { access: ACCESS, connect: () => dv, confirm: asked }), /the new book date is in a closed fiscal year/);
  assert.equal(dv.data.contacts[IDS.bob].sbrm_bookdate, nextYearDate, 'nothing written');
});

test('a lock declared WHILE the approval prompt is open stops the apply before any write (review F8)', () => {
  const dv = fakeDv();
  dv.touch('contacts', IDS.bob, { sbrm_bookdate: OPEN, address1_city: 'Before' });
  const p = plan(dv, { mode: 'update', rows: [{ name: 'Bob Sample', id: IDS.bob, body: { address1_city: 'X' } }] });
  const { id } = savePlan(p);
  const declaresDuringPrompt = () => { dv.fyLock = DECLARE_FY26; return { approved: true }; };
  assert.throws(() => applyPlan(id, { access: ACCESS, connect: () => dv, confirm: declaresDuringPrompt }),
    (e) => e.code === 'closed_year_changed' && /changed while this was waiting for approval/.test(e.message));
  assert.equal(dv.data.contacts[IDS.bob].address1_city, 'Before', 'nothing written');
});

// 1.11.53 C1 review round 4 F2 (pool #6j9W5p6r3HXQj2RJ): the lock was read once after the Yes and the loop then wrote every
// row, so a lock declared mid-loop let the later rows land in the newly closed year. It is read again before each later
// row; on a change (or an unreadable lock) the rest are not sent, and the entry says so truthfully.
test('a lock declared DURING a multi-row apply stops the later rows; the entry records them as not attempted', () => {
  for (const unreadable of [false, true]) {
    const dv = fakeDv();
    dv.touch('contacts', IDS.jane, { sbrm_bookdate: OPEN, address1_city: 'Before' });
    dv.touch('contacts', IDS.bob, { sbrm_bookdate: OPEN, address1_city: 'Before' });
    const p = plan(dv, { mode: 'update', rows: [
      { name: 'Jane Example', id: IDS.jane, body: { address1_city: 'X' } },
      { name: 'Bob Sample', id: IDS.bob, body: { address1_city: 'X' } },
    ] });
    const { id } = savePlan(p);
    const realUpdate = dv.update.bind(dv);
    let n = 0;
    dv.update = (...a) => {
      const r = realUpdate(...a);
      n += 1;
      if (n === 1) { if (unreadable) dv.fyLockMissing = true; else dv.fyLock = DECLARE_FY26; }
      return r;
    };
    const res = applyPlan(id, { access: ACCESS, connect: () => dv, confirm: () => ({ approved: true }) });
    const label = unreadable ? 'unreadable' : 'declared';
    assert.equal(res.outcome, 'applied with problems', label);
    assert.equal(res.rows[0].outcome, 'written', label);
    assert.match(res.rows[1].outcome, /^not attempted: the fiscal-year lock/, label);
    const first = res.rows[0].id === IDS.jane ? IDS.jane : IDS.bob;
    const second = first === IDS.jane ? IDS.bob : IDS.jane;
    assert.equal(dv.data.contacts[first].address1_city, 'X', `${label}: the first row was written`);
    assert.equal(dv.data.contacts[second].address1_city, 'Before', `${label}: the second row was never sent`);
    assert.equal(n, 1, `${label}: one write only`);
  }
});

test('FAIL CLOSED: no readable lock refuses the plan, and the apply', () => {
  const dv = fakeDv();
  dv.touch('contacts', IDS.bob, { sbrm_bookdate: OPEN, address1_city: 'Before' });
  dv.fyLockMissing = true;
  assert.throws(() => plan(dv, { mode: 'update', rows: [{ name: 'Bob Sample', id: IDS.bob, body: { address1_city: 'X' } }] }),
    (e) => e instanceof PlanRefused && e.code === 'closed_year_unavailable' && /sbrm_ClosedFiscalYears/.test(e.message));
  dv.fyLockMissing = false;
  const p = plan(dv, { mode: 'update', rows: [{ name: 'Bob Sample', id: IDS.bob, body: { address1_city: 'X' } }] });
  const { id } = savePlan(p);
  dv.fyLock = 'not json';
  assert.throws(() => applyPlan(id, { access: ACCESS, connect: () => dv, confirm: () => { throw new Error('no prompt'); } }),
    (e) => e.code === 'closed_year_unavailable');
  assert.equal(dv.data.contacts[IDS.bob].address1_city, 'Before', 'nothing written');
});

test('an unguarded table never reads the lock', () => {
  const dv = fakeDv();
  dv.fyLockUnreadable = true;
  const env = { donorapp: { host: 'h', name: 'Donor App' } };
  const res = validateJob({ contract: 'sbrm-dv-job/1', kind: 'rows', env: 'donorapp', table: 'contacts', mode: 'update', source: 't', reason: 'T.',
    intent: { verb: 'update', count: 1, table: 'contacts', fields: ['address1_city'] },
    rows: [{ name: 'Jane Example', id: IDS.jane, body: { address1_city: 'X' } }] }, { envs: env });
  assert.equal(planJob(dv, res.job, { envs: env, access: ACCESS }).rows.length, 1);
});

// The late-entry exception (Dylan 10/8/26): a gift CREATED after its book date's fiscal year locked was never
// in that year's closed books, so its book date ALONE may be moved into an open year. Case: GIK batch 2026_858,
// entered 10/8/26, booked 17 gifts into 2006-2025 by misreading "26".
const closedFY = Number(closedThru.slice(0, 4));            // CLOSED's fiscal year (it ends 9/30 of this year)
const LOCKED_AT = `${closedFY}-12-01T08:00:00Z`;           // Dec 1, 00:00 Pacific (PST), when that FY locked
const BEFORE_LOCK = `${closedFY}-12-01T07:59:59Z`;         // Nov 30, 11:59:59 PM Pacific

test('late entry: a record created after its year locked may have its book date moved into an open year', () => {
  const dv = fakeDv();
  dv.touch('contacts', IDS.jane, { sbrm_bookdate: CLOSED, createdon: LOCKED_AT });
  const p = plan(dv, { mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { sbrm_bookdate: OPEN } }] });
  assert.equal(p.rows.length, 1);
  assert.match(p.rows[0].warnings.join('\n'), /moves out of closed FY\d\d: entered .*after that year locked/);
  const { id } = savePlan(p);
  const res = applyPlan(id, { access: ACCESS, connect: () => dv, confirm: () => ({ approved: true }) });
  assert.equal(res.outcome, 'applied');
  assert.equal(dv.data.contacts[IDS.jane].sbrm_bookdate, OPEN);
});

test('late entry is NARROW: created before the lock, another column, a closed new date, or no created date are refused', () => {
  const dv = fakeDv();
  dv.touch('contacts', IDS.jane, { sbrm_bookdate: CLOSED, createdon: BEFORE_LOCK });
  assert.throws(() => plan(dv, { mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { sbrm_bookdate: OPEN } }] }), /closed fiscal year/);
  dv.touch('contacts', IDS.jane, { sbrm_bookdate: CLOSED, createdon: LOCKED_AT });
  assert.throws(() => plan(dv, { mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { sbrm_bookdate: OPEN, address1_city: 'X' } }] }), /closed fiscal year/);
  assert.throws(() => plan(dv, { mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { address1_city: 'X' } }] }), /closed fiscal year/);
  assert.throws(() => plan(dv, { mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { sbrm_bookdate: `${closedFY - 1}-06-01T07:00:00Z` } }] }), /closed fiscal year/);
  assert.throws(() => plan(dv, { mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { statecode: 1, statuscode: 2 } }] }), /closed fiscal year/);
  dv.touch('contacts', IDS.jane, { sbrm_bookdate: CLOSED, createdon: null });
  assert.throws(() => plan(dv, { mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { sbrm_bookdate: OPEN } }] }), /closed fiscal year/);
});

test('late entry at APPLY: the recheck honours it, and still refuses a new date in a year declared locked since', () => {
  const dv = fakeDv();
  dv.touch('contacts', IDS.jane, { sbrm_bookdate: CLOSED, createdon: LOCKED_AT });
  const p = plan(dv, { mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { sbrm_bookdate: OPEN } }] });
  // OPEN's own year (FY26) is declared locked between plan and apply: the move lands in a closed year, caught.
  const { id } = savePlan(p);
  dv.fyLock = DECLARE_FY26;
  assert.throws(() => applyPlan(id, { access: ACCESS, connect: () => dv, confirm: () => { throw new Error('no prompt'); } }),
    /closed fiscal year/);
  assert.equal(dv.data.contacts[IDS.jane].sbrm_bookdate, CLOSED, 'nothing written');
});

// The pledge-link exception (Dylan 10/16/26): pledges are not booked in QBO, so fixing which record carries a
// pledge link changes no books. A closed-year gift may have that ONE lookup set or cleared, nothing else.
// Case: PLDG-00002067 (Barry Goss), whose FY25 payment TRN-00291885 is linked on the gift, not its soft credit.
// The fake's contact lookup to an account stands in for the gift's pledge lookup.
const ENVS_LINKS = { donorapp: { ...ENVS.donorapp, closed_year_links: { contacts: ['parentcustomerid_account'] } } };
function planLinks(dv, raw) {
  const fields = [...new Set(raw.rows.flatMap((r) => Object.keys(r.body)))].sort();
  const res = validateJob({
    contract: 'sbrm-dv-job/1', kind: 'rows', env: 'donorapp', table: 'contacts', source: 'test', reason: 'Test.',
    intent: { verb: raw.mode, count: raw.rows.length, table: 'contacts', fields }, ...raw,
  }, { envs: ENVS_LINKS });
  assert.deepEqual(res.errors, []);
  return planJob(dv, res.job, { envs: ENVS_LINKS, access: ACCESS });
}
const LINK = 'parentcustomerid_account@odata.bind';

test('pledge link: a closed-year record may have only the listed link set or cleared, at plan AND apply', () => {
  const dv = fakeDv();
  dv.touch('contacts', IDS.jane, { sbrm_bookdate: CLOSED });
  const p = planLinks(dv, { mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { [LINK]: `/accounts(${IDS.acme})` } }] });
  assert.equal(p.rows.length, 1);
  assert.match(p.rows[0].warnings.join('\n'), /^closed FY\d\d gift: only its pledge link changes/m);
  assert.deepEqual(p.closed_year_links, ['parentcustomerid_account']);
  const { id } = savePlan(p);
  const res = applyPlan(id, { access: ACCESS, connect: () => dv, confirm: () => ({ approved: true }) });
  assert.equal(res.outcome, 'applied');
  assert.equal(dv.data.contacts[IDS.jane]._parentcustomerid_value, IDS.acme);
  const q = planLinks(dv, { mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { [LINK]: null } }] });
  assert.equal(q.rows.length, 1, 'clearing it is allowed too');
});

test('pledge link is NARROW: another column, an unlisted env, or a moved book date are still refused', () => {
  const dv = fakeDv();
  dv.touch('contacts', IDS.jane, { sbrm_bookdate: CLOSED });
  assert.throws(() => planLinks(dv, { mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { [LINK]: `/accounts(${IDS.acme})`, address1_city: 'X' } }] }), /closed fiscal year/);
  assert.throws(() => planLinks(dv, { mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { [LINK]: `/accounts(${IDS.acme})`, sbrm_bookdate: OPEN } }] }), /closed fiscal year/);
  assert.throws(() => plan(dv, { mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { [LINK]: `/accounts(${IDS.acme})` } }] }), /closed fiscal year/, 'ENVS lists no links');
});

test('pledge link at APPLY: a plan with no link list (made before 1.11.12) gets no exception', () => {
  const dv = fakeDv();
  dv.touch('contacts', IDS.jane, { sbrm_bookdate: CLOSED });
  const p = planLinks(dv, { mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { [LINK]: `/accounts(${IDS.acme})` } }] });
  delete p.closed_year_links;
  const { id } = savePlan(p);
  assert.throws(() => applyPlan(id, { access: ACCESS, connect: () => dv, confirm: () => { throw new Error('no prompt'); } }), /closed fiscal year/);
  assert.equal(dv.data.contacts[IDS.jane]._parentcustomerid_value, null, 'nothing written');
});

// The donor exception (Dylan 12/16/26): who a closed-year gift is credited to moves no money. The fake's contact
// lookup to an account stands in for the gift's donor lookup.
const ENVS_DONOR = { donorapp: { ...ENVS.donorapp, closed_year_donor: { contacts: ['parentcustomerid_account'] } } };
function planDonor(dv, body) {
  const res = validateJob({
    contract: 'sbrm-dv-job/1', kind: 'rows', env: 'donorapp', table: 'contacts', source: 'test', reason: 'Test.', mode: 'update',
    intent: { verb: 'update', count: 1, table: 'contacts', fields: Object.keys(body).sort() },
    rows: [{ name: 'Jane Example', id: IDS.jane, body }],
  }, { envs: ENVS_DONOR });
  assert.deepEqual(res.errors, []);
  return planJob(dv, res.job, { envs: ENVS_DONOR, access: ACCESS });
}

test('donor: a closed-year record may have only its donor changed, at plan AND apply', () => {
  const dv = fakeDv();
  dv.touch('contacts', IDS.jane, { sbrm_bookdate: CLOSED });
  const p = planDonor(dv, { [LINK]: `/accounts(${IDS.acme})` });
  assert.match(p.rows[0].warnings.join('\n'), /^closed FY\d\d gift: only its donor changes/m);
  assert.deepEqual(p.closed_year_donor, ['parentcustomerid_account']);
  assert.deepEqual(p.closed_year_links, [], 'the pledge list is its own');
  const { id } = savePlan(p);
  const res = applyPlan(id, { access: ACCESS, connect: () => dv, confirm: () => ({ approved: true }) });
  assert.equal(res.outcome, 'applied');
  assert.equal(dv.data.contacts[IDS.jane]._parentcustomerid_value, IDS.acme);
  assert.equal(dv.data.contacts[IDS.jane].sbrm_bookdate, CLOSED, 'the book date stays');
});

test('donor is NARROW: blanking it, another column or a moved book date is still refused', () => {
  const dv = fakeDv();
  dv.touch('contacts', IDS.jane, { sbrm_bookdate: CLOSED });
  const to = `/accounts(${IDS.acme})`;
  assert.throws(() => planDonor(dv, { [LINK]: null }), /closed fiscal year/);
  assert.throws(() => planDonor(dv, { [LINK]: to, address1_city: 'X' }), /closed fiscal year/);
  assert.throws(() => planDonor(dv, { [LINK]: to, sbrm_bookdate: OPEN }), /closed fiscal year/);
});

test('donor at APPLY: a plan with no donor list (made before 1.11.55) gets no exception', () => {
  const dv = fakeDv();
  dv.touch('contacts', IDS.jane, { sbrm_bookdate: CLOSED });
  const p = planDonor(dv, { [LINK]: `/accounts(${IDS.acme})` });
  delete p.closed_year_donor;
  const { id } = savePlan(p);
  assert.throws(() => applyPlan(id, { access: ACCESS, connect: () => dv, confirm: () => { throw new Error('no prompt'); } }), /closed fiscal year/);
  assert.equal(dv.data.contacts[IDS.jane]._parentcustomerid_value, null, 'nothing written');
});

test('donor at APPLY: a year declared closed after the plan needs a new plan, which carries the 990 reminder (review round 4 F1)', () => {
  const dv = fakeDv();
  dv.touch('contacts', IDS.jane, { sbrm_bookdate: OPEN });
  const p = planDonor(dv, { [LINK]: `/accounts(${IDS.acme})` });
  assert.deepEqual(p.rows[0].warnings, [], 'open when planned: no reminder was shown');
  const { id } = savePlan(p);
  dv.fyLock = DECLARE_FY26;
  assert.throws(() => applyPlan(id, { access: ACCESS, connect: () => dv, confirm: () => { throw new Error('no prompt'); } }), /closed fiscal year/);
  assert.equal(dv.data.contacts[IDS.jane]._parentcustomerid_value, null, 'nothing written');
  assert.match(planDonor(dv, { [LINK]: `/accounts(${IDS.acme})` }).rows[0].warnings.join(' '), /990/);
});

test('a record with no book date is refused, never a crash, for the donor and the pledge link (review round 4 F4)', () => {
  for (const bad of [null, 'not a date']) {
    const dv = fakeDv();
    dv.touch('contacts', IDS.jane, { sbrm_bookdate: bad });
    const body = { [LINK]: `/accounts(${IDS.acme})` };
    assert.throws(() => planDonor(dv, body), (e) => e instanceof PlanRefused && /has no book date/.test(e.message));
    assert.throws(() => planLinks(dv, { mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body }] }), (e) => e instanceof PlanRefused && /has no book date/.test(e.message));
  }
});

test('at APPLY, a record read back without its book date is refused, for the donor and the pledge link (review round 5 F1)', () => {
  const body = { [LINK]: `/accounts(${IDS.acme})` };
  for (const make of [(dv) => planDonor(dv, body), (dv) => planLinks(dv, { mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body }] })]) {
    const dv = fakeDv();
    dv.touch('contacts', IDS.jane, { sbrm_bookdate: CLOSED });
    const { id } = savePlan(make(dv));
    const get = dv.get;
    dv.get = (q, o) => { const r = get(q, o); if (String(q).startsWith('contacts(')) delete r.sbrm_bookdate; return r; };
    assert.throws(() => applyPlan(id, { access: ACCESS, connect: () => dv, confirm: () => { throw new Error('no prompt'); } }), /has no book date/);
    assert.equal(dv.data.contacts[IDS.jane]._parentcustomerid_value, null, 'nothing written');
  }
});

test('a revert cannot touch a closed-year record either (it is planned through the same guard)', () => {
  const dv = fakeDv();
  dv.touch('contacts', IDS.jane, { sbrm_bookdate: CLOSED });
  // The revert module builds an ordinary update job; the guard sees it like any other.
  assert.throws(() => plan(dv, { mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { address1_line1: 'back' } }] }), /closed fiscal year/);
});

// 1.11.56, pool #L3xCvHWGjfRJfFh3: the donor exception covers the undo too, when the donor moved between an account and a person.
test('donor: undoing a closed-year donor move to the other side is allowed, when that side is on the donor list', () => {
  const { planRevert, findEntry } = require('../lib/revert');
  const both = { donorapp: { ...ENVS.donorapp, closed_year_donor: { contacts: ['parentcustomerid_account', 'parentcustomerid_contact'] } } };
  const yes = () => ({ approved: true });
  const dv = fakeDv();
  dv.touch('contacts', IDS.jane, { sbrm_bookdate: CLOSED, _parentcustomerid_value: IDS.bob });
  const { id } = savePlan(planDonor(dv, { [LINK]: `/accounts(${IDS.acme})` }));
  assert.equal(applyPlan(id, { access: ACCESS, connect: () => dv, confirm: yes }).outcome, 'applied');
  assert.throws(() => planRevert(dv, findEntry(dv, id), { envs: ENVS_DONOR, access: ACCESS }), /closed fiscal year/);
  const { plan: undo } = planRevert(dv, findEntry(dv, id), { envs: both, access: ACCESS });
  assert.deepEqual(undo.rows[0].body, { 'parentcustomerid_contact@odata.bind': `/contacts(${IDS.bob})` });
  assert.match(undo.rows[0].warnings.join('\n'), /only its donor changes/);
  assert.equal(applyPlan(savePlan(undo).id, { access: ACCESS, connect: () => dv, confirm: yes }).outcome, 'applied');
  assert.equal(dv.data.contacts[IDS.jane]._parentcustomerid_value, IDS.bob);
});

// ---- 1.11.55 (the 12/15/26 pool) ----

// Pool #LX64QCfjVW4RpMXp: the retry after a moved version stamp read the year lock on its own, so a changed or unreadable
// lock seen THERE neither held the gift to the approved lock nor stopped the gifts after it. The lock is wrong only for
// the retry's own read (it reads as approved again before the next row), so the loop's own check cannot be what stops it.
test('a changed or unreadable lock seen on a retry is not written past, and stops the rows after it', () => {
  const REOPENED = '{"closed_through": "2025-09-30", "locked_on": {}}'; // FY26 reopened: the gift (FY27) is open under both
  const FY27 = '2026-10-02T07:00:00Z';
  for (const [label, at, why] of [['changed', { fyLock: REOPENED }, /changed during the apply/], ['unreadable', { fyLockMissing: true }, /could not be read again/]]) {
    const { DataverseError } = require('../lib/cli');
    const dv = fakeDv();
    dv.fyLock = DECLARE_FY26;
    for (const x of [IDS.jane, IDS.bob]) dv.touch('contacts', x, { sbrm_bookdate: FY27, address1_city: 'Before' });
    const p = plan(dv, { mode: 'update', rows: [
      { name: 'Jane Example', id: IDS.jane, body: { address1_city: 'X' } },
      { name: 'Bob Sample', id: IDS.bob, body: { address1_city: 'X' } },
    ] });
    const { id } = savePlan(p);
    const update = dv.update.bind(dv);
    const get = dv.get.bind(dv);
    let calls = 0;
    let oneRead = false;
    dv.update = (...a) => {
      calls += 1;
      if (calls > 1) return update(...a);
      Object.assign(dv, at);
      oneRead = true;
      throw new DataverseError('The version of the existing record does not match', { code: '0x80060882' });
    };
    dv.get = (q, o) => {
      try { return get(q, o); } finally { if (oneRead && q.startsWith('environmentvariabledefinitions')) { oneRead = false; dv.fyLock = DECLARE_FY26; dv.fyLockMissing = false; } }
    };
    const res = applyPlan(id, { access: ACCESS, connect: () => dv, confirm: () => ({ approved: true }) });
    assert.equal(calls, 1, `${label}: nothing was sent after the lock was seen`);
    assert.match(res.rows[0].outcome, /^failed: the record changed between the check and the write \(the fiscal-year lock .*nothing was written to it/, label);
    assert.match(res.rows[0].outcome, why, label);
    assert.match(res.rows[1].outcome, /^not attempted: the fiscal-year lock/, label);
    for (const x of [IDS.jane, IDS.bob]) assert.equal(dv.data.contacts[x].address1_city, 'Before', label);
  }
});

test('a retry under the same lock still writes, and the rows after it go on', () => {
  const dv = fakeDv({ beforeWrite: (d, set, x) => { if (set === 'contacts' && !d.hit) { d.hit = true; d.touch(set, x, { firstname: 'Moved' }); } } });
  for (const x of [IDS.jane, IDS.bob]) dv.touch('contacts', x, { sbrm_bookdate: OPEN, address1_city: 'Before' });
  const p = plan(dv, { mode: 'update', rows: [
    { name: 'Jane Example', id: IDS.jane, body: { address1_city: 'X' } },
    { name: 'Bob Sample', id: IDS.bob, body: { address1_city: 'X' } },
  ] });
  const { id } = savePlan(p);
  const res = applyPlan(id, { access: ACCESS, connect: () => dv, confirm: () => ({ approved: true }) });
  assert.equal(res.outcome, 'applied');
  assert.match(res.rows[0].note, /second try/);
});
