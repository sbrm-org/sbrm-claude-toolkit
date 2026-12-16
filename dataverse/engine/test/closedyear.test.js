'use strict';
// The closed-year rule, case for case with Donor App Reference\audited_fy.py's tests (test_audited_fy.py), so the
// Node engine and the Python jobs can never disagree about which gifts are closed. Since 12/1/26 (Dylan: "we're not
// locked until we say we are and send in all the materials for audit") the lock is DECLARED in the environment
// variable sbrm_ClosedFiscalYears, never computed from the date.
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parse, load, closedThrough, bookDay, isOpen, why, guardFor, lateEntry, lateEntryNote, linksFor, linkFix, linkFixNote,
  donorFor, donorFix, donorFixNote, ClosedYearUnavailable, SCHEMA,
} = require('../lib/closedyear');
const { fakeDv } = require('./fake');

const OPEN26 = parse('{"closed_through": "2025-09-30", "locked_on": {}}');
const LOCK26 = parse('{"closed_through": "2026-09-30", "locked_on": {"FY26": "2026-12-14"}}');

test('the declared value decides, not the date (the retired Dec 1 rule closed FY26 on 12/1/26)', () => {
  assert.equal(closedThrough(OPEN26), '2025-09-30');
  assert.equal(isOpen('2026-09-15T07:00:00Z', OPEN26), true, 'FY26 open while closed_through is 9/30/2025');
  assert.equal(isOpen('2026-09-15T07:00:00Z', LOCK26), false, 'declared FY26 lock closes it');
  assert.equal(isOpen('2026-10-02T07:00:00Z', LOCK26), true, 'FY27 open after the FY26 lock');
  assert.equal(closedThrough(LOCK26), '2026-09-30');
});

test('book dates: stored at local midnight in UTC, read as their local day (audited_fy cases)', () => {
  const cases = {
    '2025-09-30T07:00:00Z': false, '2025-10-01T07:00:00Z': true, '2025-10-01T00:00:00Z': false,
    '2024-11-22': false, '2026-01-02T08:00:00Z': true, '2025-11-24T08:00:00': true, '2025-09-30T07:00:00': false,
  };
  for (const [v, want] of Object.entries(cases)) assert.equal(isOpen(v, OPEN26), want, v);
  assert.equal(isOpen(null, OPEN26), false, 'an unknown date is never open');
  assert.equal(isOpen('', OPEN26), false);
  assert.equal(bookDay('2025-10-01T07:00:00Z'), '2025-10-01');
});

test('FAIL CLOSED: an unreadable or malformed value refuses; nothing falls back to a date rule', () => {
  const bad = [null, '', 'not json', '[]',
    '{"closed_through": "2025-09-29", "locked_on": {}}',
    '{"closed_through": "2024-09-30", "locked_on": {}}',
    '{"closed_through": "2026-09-30", "locked_on": {}}',
    '{"closed_through": "2026-09-30", "locked_on": {"FY26": "Dec 14"}}',
    '{"closed_through": "2025-09-30"}',
    '{"closed_through": "2025-09-30", "locked_on": {}, "extra": 1}'];
  for (const raw of bad) assert.throws(() => parse(raw), ClosedYearUnavailable, String(raw));
  assert.throws(() => isOpen('2026-01-02T08:00:00Z', undefined), ClosedYearUnavailable, 'no lock passed = engine bug, refused');
  const dv = fakeDv();
  dv.fyLockMissing = true;
  assert.throws(() => load(dv), /sbrm_ClosedFiscalYears was not found/);
  const dv2 = fakeDv();
  dv2.fyLockUnreadable = true;
  assert.throws(() => load(dv2), (e) => e instanceof ClosedYearUnavailable && /Tell Dylan/.test(e.message));
  assert.equal(SCHEMA, 'sbrm_ClosedFiscalYears');
});

test('load reads the current value row; the definition default is never used (review F10)', () => {
  const dv = fakeDv();
  assert.deepEqual(load(dv), OPEN26);
  dv.fyLock = '{"closed_through": "2026-09-30", "locked_on": {"FY26": "2026-12-14"}}';
  assert.deepEqual(load(dv), LOCK26);
  const onlyDefault = { get: () => ({ value: [{ defaultvalue: '{"closed_through":"2025-09-30","locked_on":{}}', environmentvariabledefinition_environmentvariablevalue: [] }] }) };
  assert.throws(() => load(onlyDefault), (e) => e instanceof ClosedYearUnavailable && /default is never used/.test(e.message));
});

test('review round 1 (12/1/26): values every guard must refuse', () => {
  const bad = {
    'F6: lock date before the FY ended (year typo)': '{"closed_through":"2026-09-30","locked_on":{"FY26":"2025-12-14"}}',
    'F6: lock date on the FY last day': '{"closed_through":"2026-09-30","locked_on":{"FY26":"2026-09-30"}}',
    'F9/F21: locked_on for a year closed_through leaves open': '{"closed_through":"2025-09-30","locked_on":{"FY26":"2026-12-14"}}',
    'F4: impossible month': '{"closed_through":"2026-09-30","locked_on":{"FY26":"2026-13-01"}}',
    'F4: impossible day': '{"closed_through":"2026-09-30","locked_on":{"FY26":"2026-02-30"}}',
    'F17: trailing newline': '{"closed_through":"2026-09-30","locked_on":{"FY26":"2026-12-14\\n"}}',
    'instant without Z': '{"closed_through":"2026-09-30","locked_on":{"FY26":"2026-12-14T23:05:00"}}',
  };
  for (const [why, raw] of Object.entries(bad)) assert.throws(() => parse(raw), ClosedYearUnavailable, why);
});

test('the lock MOMENT: an exact instant, or a plain day read as the END of that day (Dylan 12/1/26, review F13)', () => {
  const col = 'msnfp_bookdate';
  const move27 = { [col]: '2026-10-05T07:00:00Z' };
  const exact = parse('{"closed_through":"2026-09-30","locked_on":{"FY26":"2026-12-14T23:05:00Z"}}');
  assert.equal(lateEntry('2026-09-10T07:00:00Z', '2026-12-14T23:06:00Z', move27, col, exact), true, 'a minute after');
  assert.equal(lateEntry('2026-09-10T07:00:00Z', '2026-12-14T18:00:00Z', move27, col, exact), false, 'that morning');
  assert.equal(lateEntry('2026-09-10T07:00:00Z', '2026-12-14T18:00:00Z', move27, col, LOCK26), false, 'day-only: same day never counts');
  assert.equal(lateEntry('2026-09-10T07:00:00Z', '2026-12-15T08:00:00Z', move27, col, LOCK26), true, 'day-only: next day 08:00Z');
  assert.equal(lateEntry('2026-09-10T07:00:00Z', '2026-12-15T07:59:59Z', move27, col, LOCK26), false, 'a second before');
});

test('changeProblem: only a fresh exact-instant lock or a clean reopen may be written (review round 2 F12/F13)', () => {
  const { changeProblem } = require('../lib/closedyear');
  const now = Date.parse('2026-12-14T23:10:00Z');
  const open = '{"closed_through":"2025-09-30","locked_on":{}}';
  const locked = '{"closed_through":"2026-09-30","locked_on":{"FY26":"2026-12-14T23:05:00Z"}}';
  assert.equal(changeProblem(open, locked, now), null, 'a lock declared five minutes ago');
  assert.equal(changeProblem(locked, open, now), null, 'a clean reopen (Dylan 12/1/26)');
  assert.match(changeProblem(open, '{"closed_through":"2026-09-30","locked_on":{"FY26":"2026-10-14T23:05:00Z"}}', now), /not now/, 'month typo');
  assert.match(changeProblem(open, '{"closed_through":"2026-09-30","locked_on":{"FY26":"2026-12-14"}}', now), /exact moment/, 'a typed day');
  assert.match(changeProblem(open, '{"closed_through":"2025-09-30","locked_on":{"FY26":"2026-12-14T23:05:00Z"}}', now), /leaves FY26 open/, 'half a lock');
  assert.match(changeProblem(locked, '{"closed_through":"2025-09-30","locked_on":{"FY26":"2026-12-14T23:05:00Z"}}', now), /leaves FY26 open/, 'half a reopen');
  assert.match(changeProblem(locked, '{"closed_through":"2026-09-30","locked_on":{"FY26":"2026-12-15T00:00:00Z"}}', now), /never edited/, 'history edit');
  assert.match(changeProblem(open, '{"closed_through":"2027-09-30","locked_on":{"FY26":"2026-12-14T23:05:00Z","FY27":"2027-12-14T23:05:00Z"}}', now), /one year at a time/, 'skips a year');
  assert.match(changeProblem(open, 'not json', now), /not JSON/, 'an invalid new value');
});

test('review round 3 (12/1/26): no repair route, a lock moment within the last hour', () => {
  const { changeProblem } = require('../lib/closedyear');
  const open = '{"closed_through":"2025-09-30","locked_on":{}}';
  const now = Date.parse('2026-12-14T23:10:00Z');
  assert.match(changeProblem('not json', open, now), /current value .* not valid/, 'F9: an unreadable value is not repaired through the toolkit');
  assert.match(changeProblem(null, open, now), /current value .* not valid/, 'F9: a blank value either');
  assert.match(changeProblem(open, '{"closed_through":"2026-09-30","locked_on":{"FY26":"2026-12-14T21:00:00Z"}}', now), /not now/, 'F4: two hours old is refused');
  assert.equal(changeProblem(open, '{"closed_through":"2026-09-30","locked_on":{"FY26":"2026-12-14T22:15:00Z"}}', now), null, 'F4: 55 minutes old is accepted');
  assert.throws(() => parse('{"closed_through":"2026-09-30","locked_on":{"FY26":"2026-12-14T25:00:00Z"}}'), ClosedYearUnavailable, 'F15: impossible time refuses cleanly');
});

test('the late-entry note shows the Pacific date (review round 3 F16)', () => {
  assert.match(lateEntryNote('2026-09-10T07:00:00Z', '2026-10-08T07:30:00Z'), /entered 10\/8\/2026/);
  assert.match(lateEntryNote('2026-09-10T07:00:00Z', '2026-12-08T07:30:00Z'), /entered 12\/7\/2026/);
});

test('an instant in the first PDT hour of Oct 1 is after the FY ended (review round 2 F8)', () => {
  assert.equal(parse('{"closed_through":"2026-09-30","locked_on":{"FY26":"2026-10-01T07:30:00Z"}}').locks[2026], '2026-10-01T07:30:00Z');
  assert.throws(() => parse('{"closed_through":"2026-09-30","locked_on":{"FY26":"2026-10-01T06:59:59Z"}}'), ClosedYearUnavailable);
});

test('book dates with a UTC offset read the same as in Python (review F3)', () => {
  assert.equal(bookDay('2025-10-01T00:00:00-07:00'), '2025-10-01');
  assert.equal(bookDay('2025-10-01T07:00:00+02:00'), '2025-09-30');
});

test('the refusal says why in plain words', () => {
  assert.equal(why('2025-09-14T07:00:00Z', OPEN26),
    'is in a closed fiscal year (book date 9/14/2025, FY25; closed through 9/30/2025). Closed-year gifts are never modified');
  assert.match(why(null, OPEN26), /has no book date/);
});

test('late entry: case for case with audited_fy.late_entry_fix (Dylan 10/8/26), lock moment from the value', () => {
  const col = 'msnfp_bookdate';
  const move = { [col]: '2026-09-18T07:00:00Z' };
  assert.equal(lateEntry('2020-09-18T07:00:00Z', '2026-10-08T17:48:24Z', move, col, OPEN26), true, 'the 858 case');
  assert.equal(lateEntry('2025-09-26T07:00:00Z', '2025-12-01T08:00:00Z', move, col, OPEN26), true, 'FY25: created at its Dec 1 lock');
  assert.equal(lateEntry('2025-09-26T07:00:00Z', '2025-12-01T07:59:59Z', move, col, OPEN26), false, 'created Nov 30 Pacific');
  assert.equal(lateEntry('2020-09-18T07:00:00Z', '2026-10-08T17:48:24Z', { ...move, msnfp_amount: 1 }, col, OPEN26), false, 'another column');
  assert.equal(lateEntry('2020-09-18T07:00:00Z', '2026-10-08T17:48:24Z', { [col]: '2024-09-18T07:00:00Z' }, col, OPEN26), false, 'new date closed');
  assert.equal(lateEntry('2020-09-18T07:00:00Z', null, move, col, OPEN26), false, 'no created date');
  assert.match(lateEntryNote('2020-09-18T07:00:00Z', '2026-10-08T17:48:24Z'), /^book date moves out of closed FY20: entered 10\/8\/2026, after that year locked/);
  const move27 = { [col]: '2026-10-05T07:00:00Z' };
  assert.equal(lateEntry('2026-09-10T07:00:00Z', '2026-12-20T18:00:00Z', move27, col, LOCK26), true, 'FY26 created after the declared lock');
  assert.equal(lateEntry('2026-09-10T07:00:00Z', '2026-12-02T18:00:00Z', move27, col, LOCK26), false, 'created 12/2: after the retired Dec 1, before the declared lock');
  assert.equal(lateEntry('2026-09-10T07:00:00Z', '2026-12-15T08:00:00Z', move27, col, LOCK26), true, 'at the declared moment (end of the declared day)');
  assert.equal(lateEntry('2026-09-10T07:00:00Z', '2026-12-15T07:59:59Z', move27, col, LOCK26), false, 'a second before it');
});

test('pledge link: a closed-year gift may have ONLY its pledge link set or cleared (Dylan 10/16/26)', () => {
  const navs = ['msnfp_DonorCommitmentId'];
  const bind = 'msnfp_DonorCommitmentId@odata.bind';
  assert.equal(linkFix({ [bind]: '/msnfp_donorcommitments(12b50cdc-2c46-ef11-8409-000d3a37c99f)' }, navs), true, 'set the link');
  assert.equal(linkFix({ [bind]: null }, navs), true, 'clear the link');
  assert.equal(linkFix({ [bind]: null, msnfp_amount: 1 }, navs), false, 'another column rides along');
  assert.equal(linkFix({ 'msnfp_AppealId@odata.bind': '/msnfp_appeals(x)' }, navs), false, 'a lookup not on the list');
  assert.equal(linkFix({ msnfp_DonorCommitmentId: null }, navs), false, 'not a bind key');
  assert.equal(linkFix({}, navs), false, 'an empty body');
  assert.equal(linkFix({ [bind]: null }, []), false, 'no list, no exception');
  assert.equal(linkFix({ [bind]: null }, undefined), false, 'a plan made before 1.11.12 carries no list');
  assert.match(linkFixNote('2025-07-31T07:00:00Z'), /^closed FY25 gift: only its pledge link changes/);
});

test('donor: a closed-year gift may have ONLY its donor changed, never blanked (Dylan 12/16/26)', () => {
  const navs = ['msnfp_CustomerId_account', 'msnfp_CustomerId_contact'];
  const c = 'msnfp_CustomerId_contact@odata.bind';
  const a = 'msnfp_CustomerId_account@odata.bind';
  const to = '/contacts(71368f88-2946-ef11-8409-000d3a3add4a)';
  assert.equal(donorFix({ [c]: to }, navs), true, 'to a person');
  assert.equal(donorFix({ [a]: '/accounts(de8337ad-759d-f011-b41c-6045bd069dde)' }, navs), true, 'to an account');
  assert.equal(donorFix({ [c]: null }, navs), false, 'a gift is never left without a donor');
  assert.equal(donorFix({ [c]: ' ' }, navs), false, 'nor blanked');
  assert.equal(donorFix({ [c]: to, msnfp_amount: 1 }, navs), false, 'the amount rides along');
  assert.equal(donorFix({ [c]: to, [a]: null }, navs), false, 'one donor key only');
  assert.equal(donorFix({ [c]: to, 'msnfp_DonorCommitmentId@odata.bind': null }, navs), false, 'the pledge link rides along');
  assert.equal(donorFix({ 'msnfp_AppealId@odata.bind': '/msnfp_appeals(x)' }, navs), false, 'a lookup not on the list');
  assert.equal(donorFix({ msnfp_CustomerId_contact: to }, navs), false, 'not a bind key');
  assert.equal(donorFix({}, navs), false, 'an empty body');
  assert.equal(donorFix({ [c]: to }, []), false, 'no list, no exception');
  assert.equal(donorFix({ [c]: to }, undefined), false, 'a plan made before 1.11.55 carries no list');
  assert.match(donorFixNote('2025-09-27T07:00:00Z'), /^closed FY25 gift: only its donor changes.*main donor.*990/);
});

test('envs.json: both donor-app environments list exactly the two donor lookups', () => {
  const envs = require('../../envs.json');
  for (const k of ['donorapp', 'fedev']) assert.deepEqual(donorFor(envs[k], 'msnfp_transactions'), ['msnfp_CustomerId_account', 'msnfp_CustomerId_contact'], k);
  for (const k of ['hgs', 'recovery', 'soberliving']) assert.equal(envs[k].closed_year_donor, undefined, k);
  assert.deepEqual(donorFor(envs.donorapp, 'contacts'), []);
  assert.deepEqual(donorFor({}, 'msnfp_transactions'), []);
});

test('only tables listed in envs.json are guarded', () => {
  const env = { closed_year: { msnfp_transactions: 'msnfp_bookdate' } };
  assert.equal(guardFor(env, 'msnfp_transactions'), 'msnfp_bookdate');
  assert.equal(guardFor(env, 'contacts'), null);
  assert.equal(guardFor({}, 'msnfp_transactions'), null);
  const links = { closed_year_links: { msnfp_transactions: ['msnfp_DonorCommitmentId'] } };
  assert.deepEqual(linksFor(links, 'msnfp_transactions'), ['msnfp_DonorCommitmentId']);
  assert.deepEqual(linksFor(links, 'contacts'), []);
  assert.deepEqual(linksFor({}, 'msnfp_transactions'), []);
});

test('envs.json: both donor-app environments list exactly the pledge link', () => {
  const envs = require('../../envs.json');
  for (const k of ['donorapp', 'fedev']) assert.deepEqual(linksFor(envs[k], 'msnfp_transactions'), ['msnfp_DonorCommitmentId'], k);
  for (const k of ['hgs', 'recovery', 'soberliving']) assert.equal(envs[k].closed_year_links, undefined, k);
});

// Pool #6j7qf52xrXPQ95mJ (12/12/26): the mutation pass 1.11.49 skipped found six rules no test held. Each below.
test('changeProblem: a lock is not dated ahead, adds ONE entry, and a lock or reopen leaves the other entries as they were', () => {
  const { changeProblem } = require('../lib/closedyear');
  const open = '{"closed_through":"2025-09-30","locked_on":{}}';
  const now = Date.parse('2026-12-14T23:10:00Z');
  assert.match(changeProblem(open, '{"closed_through":"2026-09-30","locked_on":{"FY26":"2026-12-15T00:10:00Z"}}', now), /not now/, 'an hour ahead');
  assert.equal(changeProblem(open, '{"closed_through":"2026-09-30","locked_on":{"FY26":"2026-12-14T23:14:00Z"}}', now), null, 'four minutes ahead (clock skew) is accepted');
  assert.match(changeProblem(open, '{"closed_through":"2026-09-30","locked_on":{"FY25":"2025-12-01","FY26":"2026-12-14T23:05:00Z"}}', now), /adds ONE locked_on entry/, 'a lock that also adds an older entry');
  const fy26 = '"FY26":"2026-12-03T19:12:00Z"';
  const lock27 = Date.parse('2027-12-01T10:05:00Z');
  assert.equal(changeProblem(`{"closed_through":"2026-09-30","locked_on":{${fy26}}}`, `{"closed_through":"2027-09-30","locked_on":{${fy26},"FY27":"2027-12-01T10:00:00Z"}}`, lock27), null, 'FY27 locked, FY26 kept');
  assert.match(changeProblem(`{"closed_through":"2026-09-30","locked_on":{${fy26}}}`, '{"closed_through":"2027-09-30","locked_on":{"FY26":"2026-12-04T19:12:00Z","FY27":"2027-12-01T10:00:00Z"}}', lock27), /leaves the earlier ones exactly as they were/, 'a lock that moves FY26');
  const both = `{"closed_through":"2027-09-30","locked_on":{${fy26},"FY27":"2027-12-01T10:00:00Z"}}`;
  assert.equal(changeProblem(both, `{"closed_through":"2026-09-30","locked_on":{${fy26}}}`, lock27), null, 'a clean FY27 reopen');
  assert.match(changeProblem(both, '{"closed_through":"2026-09-30","locked_on":{"FY26":"2026-12-04T19:12:00Z"}}', lock27), /removes its locked_on entry and leaves the others exactly as they were/, 'a reopen that moves FY26');
});

test('parse: closed_through is a Sep 30', () => {
  assert.throws(() => parse('{"closed_through":"2026-06-30","locked_on":{"FY26":"2026-12-03T19:12:00Z"}}'), (e) => e instanceof ClosedYearUnavailable && /must be a Sep 30/.test(e.message));
});
