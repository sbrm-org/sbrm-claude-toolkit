'use strict';
// The closed-year rule, case for case with Donor App Reference\audited_fy.py's tests (test_audited_fy.py), so the
// Node engine and the Python jobs can never disagree about which gifts are closed. Since 12/1/26 (Dylan: "we're not
// locked until we say we are and send in all the materials for audit") the lock is DECLARED in the environment
// variable sbrm_ClosedFiscalYears, never computed from the date.
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parse, load, closedThrough, bookDay, isOpen, why, guardFor, lateEntry, lateEntryNote, linksFor, linkFix, linkFixNote,
  ClosedYearUnavailable, SCHEMA,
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

test('load reads the value row first, then the default', () => {
  const dv = fakeDv();
  assert.deepEqual(load(dv), OPEN26);
  dv.fyLock = '{"closed_through": "2026-09-30", "locked_on": {"FY26": "2026-12-14"}}';
  assert.deepEqual(load(dv), LOCK26);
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
  assert.equal(lateEntry('2026-09-10T07:00:00Z', '2026-12-14T08:00:00Z', move27, col, LOCK26), true, 'at the declared moment');
  assert.equal(lateEntry('2026-09-10T07:00:00Z', '2026-12-14T07:59:59Z', move27, col, LOCK26), false, 'a second before it');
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
