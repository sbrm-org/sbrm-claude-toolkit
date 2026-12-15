'use strict';
// Merges through the REAL CLI with a fake Dataverse (DESIGN.md §8, rulings §8f).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sbrmdv-merge-'));
process.env.SBRM_DV_HOME = path.join(HOME, 'store');
process.env.SBRM_DV_CONFIG = path.join(HOME, 'config');
fs.mkdirSync(process.env.SBRM_DV_CONFIG, { recursive: true });

const { fakeDv, IDS } = require('./fake');
fs.writeFileSync(path.join(process.env.SBRM_DV_CONFIG, 'envs.json'), JSON.stringify({
  donorapp: { host: 'https://example.invalid', name: 'Donor App', hipaa: false, closed_year: { msnfp_transactions: 'msnfp_bookdate' } },
}));

const cli = require('../dataverse-write');
const LOG = 'sbrm_dataversewritelogs';

function deps(dv, over = {}) {
  return {
    readConnection: () => dv, writeConnection: () => dv, confirm: () => ({ approved: true }),
    eventConnection: () => ({ createEvent: (b) => dv.create('sbrm_dataverseevents', b) }),
    cli: () => ({ version: '1.0.34' }), io: () => ({ home: HOME, cwd: HOME, read: () => null }),
    ...over,
  };
}

async function go(argv, d) {
  const real = console.log;
  console.log = () => {};
  try {
    const code = await cli.runCli(argv, d);
    return { code, run: cli.lastRun, out: cli.lastRun.output.join('\n') };
  } finally {
    console.log = real;
  }
}

let n = 0;
function jobFile(pairs, over = {}) {
  n += 1;
  const f = path.join(HOME, `merge-${n}.json`);
  fs.writeFileSync(f, JSON.stringify({
    contract: 'sbrm-dv-job/1', kind: 'merge', env: 'donorapp', table: 'accounts', source: 'test',
    reason: 'Givebutter intake made a copy of Acme.', intent: { verb: 'merge', pairs: pairs.length, table: 'accounts' }, pairs, ...over,
  }));
  return f;
}
const ACME = { keep: { id: IDS.acme, name: 'Acme Foundation' }, duplicate: { id: IDS.acme2, name: 'Acme Foundation, Inc.' }, fill_blank: ['telephone1'] };

async function planned(dv, pairs = [ACME], d = deps(dv)) {
  const r = await go(['plan', jobFile(pairs)], d);
  assert.equal(r.code, 0, r.out);
  return r;
}

// ---- the job file ----

test('the merge job file: typos, same record, chains, wrong table and intent mismatch are refused', async () => {
  const dv = fakeDv();
  const cases = [
    [[{ ...ACME, colour: 'red' }], {}, /unknown key "colour"/],
    [[{ keep: ACME.keep, duplicate: ACME.keep }], {}, /the same record/],
    [[ACME, { keep: { id: IDS.acme2, name: 'x' }, duplicate: { id: IDS.zeta, name: 'Zeta Corp' } }], {}, /both kept and merged away/],
    [[ACME], { table: 'msnfp_transactions', intent: { verb: 'merge', pairs: 1, table: 'msnfp_transactions' } }, /"table" must be one of: accounts, contacts/],
    [[ACME], { intent: { verb: 'merge', pairs: 2, table: 'accounts' } }, /intent does not match the pairs/],
  ];
  for (const [pairs, over, re] of cases) {
    const { code, out } = await go(['plan', jobFile(pairs, over)], deps(dv));
    assert.equal(code, 1);
    assert.match(out, re);
  }
  assert.ok(!dv.calls.some((c) => c.method !== 'GET' && c.path !== 'sbrm_dataverseevents'), 'no data written');
});

// ---- plan ----

test('plan: the pop-up is computed from live reads: children per table, fill-ins, closed-year gifts, how far an undo goes',async () => {
  const dv = fakeDv();
  const { out, run } = await planned(dv);
  assert.match(out, /^Merge 1 duplicate account into 1 in the Donor App/m);
  assert.match(out, /Acme Foundation \(2022\) {2}<- {2}1 duplicate\n {4}moves 2 transactions\n {4}fills blank on the kept record: Main Phone/);
  assert.match(out, /1 of the moved gifts are in closed fiscal years: their donor changes; amount, date and GL do not\./);
  assert.match(out, /Can be undone with revert: the duplicate comes back and the records listed here move back\./);
  const plan = JSON.parse(fs.readFileSync(path.join(process.env.SBRM_DV_HOME, 'plans', `${run.planId}.json`), 'utf8'));
  const p = plan.pairs[0];
  assert.deepEqual(Object.values(p.inventory).map((c) => [c.label, c.ids]), [['Transactions', [IDS.t1, IDS.t2]]], 'only the duplicate\'s children');
  assert.deepEqual(plan.relationships_skipped, ['Account_AsyncOperations'], 'system tables are named, not inventoried');
  assert.equal(p.keep_before.description, 'Long-time foundation donor.', 'the kept record in full');
  assert.equal(p.duplicate_before.telephone1, '805-555-0100', 'the duplicate in full');
  assert.equal(p.content.telephone1, '805-555-0100');
  assert.match(p.content.description, /^Long-time foundation donor\.\nMerged duplicate 'Acme Foundation, Inc\.' \(created 2026-08-26\) into this record on .* with Claude AI \(Test Person\)\.$/);
  assert.ok(!dv.calls.some((c) => c.method !== 'GET' && c.path !== 'sbrm_dataverseevents'), 'planning writes no data (only waiting events are sent)');
});

test('one moved record reads singular ("1 transaction", not "1 transactions")', async () => {
  const dv = fakeDv();
  delete dv.data.msnfp_transactions[IDS.t1];
  const { out } = await planned(dv);
  assert.match(out, /moves 1 transaction\n/);
});

test('names that do not match need a person\'s confirmation', async () => {
  const dv = fakeDv();
  const zeta = { keep: { id: IDS.acme, name: 'Acme Foundation' }, duplicate: { id: IDS.zeta, name: 'Zeta Corp' } };
  const refused = await go(['plan', jobFile([zeta])], deps(dv));
  assert.equal(refused.code, 1);
  assert.match(refused.out, /the names do not look like the same account: 'Acme Foundation' and 'Zeta Corp'/);
  const ok = await planned(dv, [{ ...zeta, name_override: 'Zeta is Acme\'s old trade name, per the donor team' }]);
  assert.match(ok.out, /names differ, confirmed: 'Zeta Corp' \(Zeta is Acme's old trade name, per the donor team\)/);
});

test('merging needs its own grant (ruled 10/7): write or develop alone is not enough; admin implies it', async () => {
  for (const email of ['writer@example.org', 'dev@example.org']) {
    const r = await go(['plan', jobFile([ACME])], deps(fakeDv({ email })));
    assert.equal(r.code, 1, email);
    assert.equal(r.run.events[0].reason_code, 'not_permitted');
    assert.match(r.out, /has no merge grant in the Donor App/);
  }
  await planned(fakeDv({ email: 'merger@example.org' }));
  await planned(fakeDv({ email: 'dgross@example.org' }));
});

test('the 500-children ceiling per approval', async () => {
  const dv = fakeDv();
  for (let i = 0; i < 501; i += 1) {
    const id = `cccccccc-0000-0000-0000-${String(i).padStart(12, '0')}`;
    dv.data.msnfp_transactions[id] = { msnfp_transactionid: id, msnfp_bookdate: '2099-01-01T08:00:00Z', _msnfp_customerid_value: IDS.acme2 };
  }
  const r = await go(['plan', jobFile([ACME])], deps(dv));
  assert.equal(r.code, 1);
  assert.match(r.out, /these merges move 503 records, over the ceiling of 500 per approval/);
});

// ---- apply ----

test('apply: one Merge, read back, and the log keeps BOTH records in full and every moved record', async () => {
  const dv = fakeDv();
  const { run } = await planned(dv);
  let shown = null;
  const r = await go(['apply', run.planId], deps(dv, { confirm: (x) => { shown = x; return { approved: true }; } }));
  assert.equal(r.code, 0, r.out);
  // A merge always heads with its severity (DESIGN.md §10j): it cannot be fully undone.
  assert.match(shown.summaryText, /^Before you approve:\n  ! Can't be fully undone: this merge moves linked records onto the kept record/);
  assert.match(shown.summaryText, /^Merge 1 duplicate account into 1/m);
  const dup = dv.data.accounts[IDS.acme2];
  assert.deepEqual([dup.merged, dup._masterid_value, dup.statecode], [true, IDS.acme, 1]);
  assert.equal(dv.data.msnfp_transactions[IDS.t1]._msnfp_customerid_value, IDS.acme, 'the closed-year gift moved too (ruled 10/7)');
  assert.equal(dv.data.accounts[IDS.acme].telephone1, '805-555-0100');
  assert.equal(dv.calls.filter((c) => c.path === 'Merge').length, 1);
  const row = Object.values(dv.data[LOG]).find((x) => x.sbrm_planid === run.planId);
  assert.equal(row.sbrm_mode, 'merge');
  assert.deepEqual(row.sbrm_recordids.split('\n').sort(), [IDS.acme, IDS.acme2, IDS.t1, IDS.t2].sort());
  const entry = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(row.sbrm_entry)[1]);
  const e = entry.rows[0];
  assert.equal(e.outcome, 'written');
  assert.equal(e.keep_before.description, 'Long-time foundation donor.');
  assert.equal(e.duplicate_before.name, 'Acme Foundation, Inc.');
  assert.deepEqual(Object.values(e.inventory)[0].ids, [IDS.t1, IDS.t2]);
  assert.match(row.sbrm_entry, /kept record `aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa`; moved: Transactions 2/);
});

test('apply re-takes the inventory: a child added since the plan leaves the pair out, nothing merged', async () => {
  const dv = fakeDv();
  const { run } = await planned(dv);
  const late = 'dddddddd-0000-0000-0000-000000000001';
  dv.data.msnfp_transactions[late] = { msnfp_transactionid: late, msnfp_bookdate: '2099-03-01T08:00:00Z', _msnfp_customerid_value: IDS.acme2 };
  const r = await go(['apply', run.planId], deps(dv, { confirm: () => { throw new Error('no pop-up'); } }));
  assert.equal(r.code, 1);
  assert.match(r.out, /linked records changed since the plan \(2 then, 3 now\)/);
  assert.equal(dv.data.accounts[IDS.acme2].merged, false);
  assert.ok(!dv.calls.some((c) => c.path === 'Merge'));
});

test('apply: a kept record edited since the plan leaves the pair out (its fill-ins would be stale)', async () => {
  const dv = fakeDv();
  const { run } = await planned(dv);
  dv.touch('accounts', IDS.acme, { telephone1: '805-555-9999' });
  const r = await go(['apply', run.planId], deps(dv, { confirm: () => { throw new Error('no pop-up'); } }));
  assert.equal(r.code, 1);
  assert.match(r.out, /the kept record changed since the plan \(telephone1\)/);
});

test('two duplicates into one kept record: the second is worked out against what the first leaves', async () => {
  const dv = fakeDv();
  const zeta = { keep: { id: IDS.acme, name: 'Acme Foundation' }, duplicate: { id: IDS.zeta, name: 'Zeta Corp' }, name_override: 'old trade name' };
  const { run } = await planned(dv, [ACME, zeta]);
  await go(['apply', run.planId], deps(dv));
  const desc = dv.data.accounts[IDS.acme].description;
  assert.match(desc, /Merged duplicate 'Acme Foundation, Inc\.'[\s\S]*Merged duplicate 'Zeta Corp'/, 'both stamps survive');
  assert.equal(dv.data.accounts[IDS.zeta].merged, true);
});

test('a child the platform did not move is caught by the read-back, never reported as merged', async () => {
  const dv = fakeDv();
  dv.mergeLeaves = ['msnfp_transactions'];
  const { run } = await planned(dv);
  const r = await go(['apply', run.planId], deps(dv));
  assert.equal(r.code, 1);
  assert.match(r.out, /read-back mismatch: Transactions: 2 not moved/);
});

// Pool #6j9Rj4C4HjCPM3GJ (a): the Merge call and its read-back shared one try, so a read-back that threw (Daian 12/11,
// a DNS failure after the merge landed) was logged "failed" and printed 0 merged. A read-back failure after the Merge
// was answered is "read-back failed: the merge went through ..." (counted as went-through-unverified), never "failed".
test('a merge that went through but whose read-back failed says so, and is never logged as failed', async () => {
  const dv = fakeDv();
  const { run } = await planned(dv);
  const merge = dv.merge.bind(dv);
  const get = dv.get.bind(dv);
  let merged = false;
  dv.merge = (...a) => { const r = merge(...a); merged = true; return r; };
  dv.get = (p, o) => { if (merged && p.startsWith(`accounts(${IDS.acme2})`)) throw new Error('getaddrinfo ENOTFOUND sbrmdonorapp.crm.dynamics.com'); return get(p, o); };
  const r = await go(['apply', run.planId], deps(dv));
  assert.equal(r.code, 1);
  assert.equal(dv.data.accounts[IDS.acme2].merged, true, 'the merge did land');
  const row = Object.values(dv.data[LOG]).find((x) => x.sbrm_planid === run.planId);
  const entry = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(row.sbrm_entry)[1]);
  assert.match(entry.rows[0].outcome, /^read-back failed: the merge went through but could not be read back: .*ENOTFOUND/);
  assert.match(row.sbrm_entry, /went through but could not be verified/);
  // a Merge call that itself fails is still "failed"
  const dv2 = fakeDv();
  const p2 = await planned(dv2);
  dv2.merge = () => { throw new Error('the platform refused'); };
  await go(['apply', p2.run.planId], deps(dv2));
  const row2 = Object.values(dv2.data[LOG]).find((x) => x.sbrm_planid === p2.run.planId);
  assert.match(JSON.parse(/```json\n([\s\S]*?)\n```/.exec(row2.sbrm_entry)[1]).rows[0].outcome, /^failed: the platform refused/);
});

// 1.11.54 C1 review F3: the undo planner took only rows logged "written", so a merge that landed but could not be read back
// was left out without a word (two merges) or refused with an empty list (one). It is undone when the duplicate reads
// merged into that kept record now; otherwise it is named with the reason. F2: the result line says it went through.
async function landedUnread(dv) {
  const { run } = await planned(dv);
  const real = { merge: dv.merge, get: dv.get };
  const merge = dv.merge.bind(dv);
  const get = dv.get.bind(dv);
  let merged = false;
  dv.merge = (...a) => { const r = merge(...a); merged = true; return r; };
  dv.get = (p, o) => { if (merged && p.startsWith(`accounts(${IDS.acme2})`)) throw new Error('getaddrinfo ENOTFOUND'); return get(p, o); };
  const r = await go(['apply', run.planId], deps(dv));
  dv.merge = real.merge; dv.get = real.get;
  return { id: run.planId, out: r.out };
}

test('undo: a merge that landed but could not be read back is undone, not left out in silence', async () => {
  const dv = fakeDv();
  const { id, out } = await landedUnread(dv);
  assert.match(out, /0 merged, 1 not merged \(1 of them went through but could not be verified\), 0 left out/);
  const u = await go(['revert', id, 'donorapp'], deps(dv));
  assert.equal(u.code, 0, u.out);
  assert.match(u.out, /Undo 1 merge in the Donor App/);
  assert.match(u.out, /moves back 2 transactions/);
  const r = await go(['apply', u.run.planId], deps(dv));
  assert.equal(r.code, 0, r.out);
  assert.equal(dv.data.accounts[IDS.acme2].statecode, 0, 'reactivated');
  assert.equal(dv.data.msnfp_transactions[IDS.t1]._msnfp_customerid_value, IDS.acme2);
});

test('undo: a merge not read back whose duplicate is not merged into the kept record now is named, never undone', async () => {
  for (const over of [{ merged: false, statecode: 0, _masterid_value: null }, { _masterid_value: IDS.zeta }]) {
    const dv = fakeDv();
    const { id } = await landedUnread(dv);
    dv.touch('accounts', IDS.acme2, over);
    const u = await go(['revert', id, 'donorapp'], deps(dv));
    assert.notEqual(u.code, 0);
    assert.match(u.out, /nothing to undo:[\s\S]*Acme Foundation, Inc\. into Acme Foundation: .*does not read as merged into the kept record now/, u.out);
  }
});

test('undo: a merge that failed is named with its outcome, never an empty list', async () => {
  const dv = fakeDv();
  const { run } = await planned(dv);
  dv.merge = () => { throw new Error('the platform refused'); };
  await go(['apply', run.planId], deps(dv));
  const u = await go(['revert', run.planId, 'donorapp'], deps(dv));
  assert.notEqual(u.code, 0);
  assert.match(u.out, /nothing to undo:[\s\S]*Acme Foundation, Inc\. into Acme Foundation: .*failed: the platform refused/, u.out);
});

test('cancel merges nothing and is logged', async () => {
  const dv = fakeDv();
  const { run } = await planned(dv);
  const c = await go(['apply', run.planId], deps(dv, { confirm: () => ({ approved: false }) }));
  assert.equal(c.code, 1);
  assert.ok(!dv.calls.some((x) => x.path === 'Merge'));
  assert.ok(Object.values(dv.data[LOG]).some((x) => x.sbrm_outcome === 'cancelled'));
});

// ---- undo (the rebuild) ----

async function merged(dv) {
  const { run } = await planned(dv);
  const r = await go(['apply', run.planId], deps(dv));
  assert.equal(r.code, 0, r.out);
  return run.planId;
}

test('undo: reactivates the duplicate, moves its children back, restores the filled fields, logged as undoing the merge', async () => {
  const dv = fakeDv();
  const mergeId = await merged(dv);
  const plan = await go(['revert', mergeId, 'donorapp'], deps(dv));
  assert.equal(plan.code, 0, plan.out);
  // The values each field goes back to are shown, not only the names (third pass, 1.10.1).
  assert.match(plan.out, /Undo 1 merge in the Donor App\n\n {2}Acme Foundation, Inc\. {2}<- {2}back out of Acme Foundation\n {4}reactivates it\n {4}moves back 2 transactions\n {4}on Acme Foundation: Main Phone -> \(blank\)\n {4}on Acme Foundation: Description -> Long-time foundation donor\./);
  assert.match(plan.out, /Reactivating the duplicate also clears its merged mark \(Dataverse does that itself\)\./);
  let shown = null;
  const r = await go(['apply', plan.run.planId], deps(dv, { confirm: (x) => { shown = x; return { approved: true }; } }));
  assert.equal(r.code, 0, r.out);
  assert.ok(shown);
  const dup = dv.data.accounts[IDS.acme2];
  assert.equal(dup.statecode, 0, 'reactivated');
  assert.equal(dup.merged, false, 'reactivating clears the merged mark (the platform does it; seen live 10/7)');
  assert.equal(dup._masterid_value, null);
  assert.equal(dv.data.msnfp_transactions[IDS.t1]._msnfp_customerid_value, IDS.acme2, 'the closed-year gift moved back too');
  assert.equal(dv.data.msnfp_transactions[IDS.t2]._msnfp_customerid_value, IDS.acme2);
  assert.equal(dv.data.msnfp_transactions[IDS.t3]._msnfp_customerid_value, IDS.acme, 'the kept record\'s own gift stays');
  assert.equal(dv.data.accounts[IDS.acme].telephone1, null, 'the filled phone is blank again');
  assert.equal(dv.data.accounts[IDS.acme].description, 'Long-time foundation donor.', 'the stamp line is gone');
  const row = Object.values(dv.data[LOG]).find((x) => x.sbrm_planid === plan.run.planId);
  assert.equal(row.sbrm_revertsplanid, mergeId);
  assert.equal(row.sbrm_mode, 'unmerge');
});

test('undo: a step whose update went through but whose read-back failed is never logged as failed (pool #6j9Rj4C4HjCPM3GJ)', async () => {
  const dv = fakeDv();
  const mergeId = await merged(dv);
  const u = await go(['revert', mergeId], deps(dv));
  assert.equal(u.code, 0, u.out);
  const update = dv.update.bind(dv);
  const get = dv.get.bind(dv);
  let sent = false;
  dv.update = (...a) => { const r = update(...a); if (a[1] === IDS.acme2) sent = true; return r; };
  dv.get = (p, o) => { if (sent && p.startsWith(`accounts(${IDS.acme2})?$select=statecode`)) throw new Error('getaddrinfo ENOTFOUND'); return get(p, o); };
  await go(['apply', u.run.planId], deps(dv));
  const row = Object.values(dv.data[LOG]).find((x) => x.sbrm_planid === u.run.planId);
  const entry = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(row.sbrm_entry)[1]);
  const step = entry.rows.find((r) => r.step === 'reactivate');
  assert.match(step.outcome, /^read-back failed: the write went through but could not be read back: getaddrinfo ENOTFOUND/);
});

test('undo leaves alone what changed since the merge: a moved child and an edited field', async () => {
  const dv = fakeDv();
  const mergeId = await merged(dv);
  dv.touch('msnfp_transactions', IDS.t2, { _msnfp_customerid_value: IDS.zeta }); // someone re-pointed it on purpose
  dv.touch('accounts', IDS.acme, { telephone1: '805-555-7777' });               // someone edited the phone
  const plan = await go(['revert', mergeId, 'donorapp'], deps(dv));
  assert.match(plan.out, /moves back 1 transaction\n/);
  assert.match(plan.out, /leaves 1 record\(s\) where they are \(moved since the merge\)/);
  assert.match(plan.out, /leaves Main Phone as is \(edited since the merge\)/);
  await go(['apply', plan.run.planId], deps(dv));
  assert.equal(dv.data.msnfp_transactions[IDS.t2]._msnfp_customerid_value, IDS.zeta);
  assert.equal(dv.data.accounts[IDS.acme].telephone1, '805-555-7777');
  assert.equal(dv.data.msnfp_transactions[IDS.t1]._msnfp_customerid_value, IDS.acme2);
});

// 1.11.54 C1 review r2 F1: reactivating a duplicate clears its merged mark, so an undo of D into A must leave D alone once D
// is merged into another record, at plan and again at apply.
test('undo: a duplicate since merged into ANOTHER record is never reactivated, at plan or at apply', async () => {
  const other = { statecode: 1, merged: true, _masterid_value: IDS.zeta };
  const dv = fakeDv();
  const mergeId = await merged(dv);
  const u = await go(['revert', mergeId, 'donorapp'], deps(dv));
  assert.equal(u.code, 0, u.out);
  dv.touch('accounts', IDS.acme2, other); // after the undo was planned
  const r = await go(['apply', u.run.planId], deps(dv));
  assert.notEqual(r.code, 0);
  assert.match(r.out, /Acme Foundation, Inc\.: .*merged into another record since/, r.out);
  assert.deepEqual([dv.data.accounts[IDS.acme2].statecode, dv.data.accounts[IDS.acme2]._masterid_value], [1, IDS.zeta]);
  assert.equal(dv.data.msnfp_transactions[IDS.t1]._msnfp_customerid_value, IDS.acme, 'its gifts are not moved to it either');
  const again = await go(['revert', mergeId, 'donorapp'], deps(dv)); // and before the undo is planned
  assert.notEqual(again.code, 0);
  assert.match(again.out, /nothing to undo:[\s\S]*merged into another record since/, again.out);
});

// 1.11.54 C1 review r3 F1 (Dylan 12/15/26: "Fix those two first"): each step of an undo ran on its own, so when the duplicate
// could not be put back its gifts were still moved onto it, inactive and merged.
test('undo: when the duplicate is not read back active, its gifts stay put and the kept record is not changed', async () => {
  const cases = {
    'the reactivation is refused': (dv, real) => (...a) => { if (a[1] === IDS.acme2) throw new Error('412 precondition failed'); return real(...a); },
    'the reactivation is answered but did not take': (dv, real) => (...a) => (a[1] === IDS.acme2 ? {} : real(...a)),
  };
  for (const [label, make] of Object.entries(cases)) {
    const dv = fakeDv();
    const mergeId = await merged(dv);
    const u = await go(['revert', mergeId], deps(dv));
    dv.update = make(dv, dv.update.bind(dv));
    const r = await go(['apply', u.run.planId], deps(dv));
    assert.equal(r.code, 1, label);
    assert.equal(dv.data.msnfp_transactions[IDS.t1]._msnfp_customerid_value, IDS.acme, label);
    assert.equal(dv.data.msnfp_transactions[IDS.t2]._msnfp_customerid_value, IDS.acme, label);
    assert.equal(dv.data.accounts[IDS.acme].telephone1, '805-555-0100', `${label}: the kept record's filled phone stays`);
    const row = Object.values(dv.data[LOG]).find((x) => x.sbrm_planid === u.run.planId);
    const rows = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(row.sbrm_entry)[1]).rows;
    assert.deepEqual(rows.map((x) => x.step), ['reactivate', 'child', 'child', 'restore'], label);
    for (const x of rows.slice(1)) assert.match(x.outcome, /^not attempted: Acme Foundation, Inc\. was not read back active/, label);
  }
});

test('undo: a duplicate already active at plan but inactive at apply gets nothing moved onto it (review r4 F2)', async () => {
  const dv = fakeDv();
  const mergeId = await merged(dv);
  dv.touch('accounts', IDS.acme2, { statecode: 0, merged: false, _masterid_value: null }); // put back by hand; its gifts were not
  const u = await go(['revert', mergeId], deps(dv));
  assert.equal(u.code, 0, u.out);
  assert.doesNotMatch(u.out, /\n {4}reactivates it/);
  dv.touch('accounts', IDS.acme2, { statecode: 1 }); // made inactive again before the undo runs
  const r = await go(['apply', u.run.planId], deps(dv));
  assert.notEqual(r.code, 0);
  assert.match(r.out, /Acme Foundation, Inc\.: it was made inactive since the plan/, r.out);
  assert.equal(dv.data.msnfp_transactions[IDS.t1]._msnfp_customerid_value, IDS.acme);
  assert.equal(dv.data.accounts[IDS.acme].telephone1, '805-555-0100');
});

test('undo: one pair whose duplicate could not be put back does not stop another pair', async () => {
  const dv = fakeDv();
  dv.data.accounts['0a0a0a0a-0000-0000-0000-00000000c0d1'] = { ...dv.data.accounts[IDS.zeta], accountid: '0a0a0a0a-0000-0000-0000-00000000c0d1', name: 'Zeta Corp.', telephone1: '805-555-0199' };
  const { run } = await planned(dv, [ACME, { keep: { id: IDS.zeta, name: 'Zeta Corp' }, duplicate: { id: '0a0a0a0a-0000-0000-0000-00000000c0d1', name: 'Zeta Corp.' }, fill_blank: ['telephone1'] }]);
  assert.equal((await go(['apply', run.planId], deps(dv))).code, 0);
  const u = await go(['revert', run.planId], deps(dv));
  const real = dv.update.bind(dv);
  dv.update = (...a) => { if (a[1] === IDS.acme2) throw new Error('412 precondition failed'); return real(...a); };
  await go(['apply', u.run.planId], deps(dv));
  assert.equal(dv.data.accounts['0a0a0a0a-0000-0000-0000-00000000c0d1'].statecode, 0, 'the other pair is undone');
  assert.equal(dv.data.accounts[IDS.zeta].telephone1, null);
  assert.equal(dv.data.msnfp_transactions[IDS.t1]._msnfp_customerid_value, IDS.acme);
});

test('undo re-checks at apply: a child moved after the undo was planned is left out', async () => {
  const dv = fakeDv();
  const mergeId = await merged(dv);
  const plan = await go(['revert', mergeId, 'donorapp'], deps(dv));
  dv.touch('msnfp_transactions', IDS.t1, { _msnfp_customerid_value: IDS.zeta });
  await go(['apply', plan.run.planId], deps(dv));
  assert.equal(dv.data.msnfp_transactions[IDS.t1]._msnfp_customerid_value, IDS.zeta, 'left where it was moved');
  assert.equal(dv.data.msnfp_transactions[IDS.t2]._msnfp_customerid_value, IDS.acme2);
});

test('undo needs the merge grant, and an undone merge has nothing left to undo', async () => {
  const dv = fakeDv();
  const mergeId = await merged(dv);
  const writer = fakeDv({ email: 'writer@example.org', data: dv.data });
  const w = await go(['revert', mergeId, 'donorapp'], deps(writer));
  assert.equal(w.code, 1);
  assert.match(w.out, /has no merge grant in the Donor App; undoing a merge needs the same grant/);
  const plan = await go(['revert', mergeId, 'donorapp'], deps(dv));
  await go(['apply', plan.run.planId], deps(dv));
  const again = await go(['revert', mergeId, 'donorapp'], deps(dv));
  assert.equal(again.code, 1);
  assert.match(again.out, /nothing left to put back/);
});

test('show and check understand a merge plan', async () => {
  const dv = fakeDv();
  const f = jobFile([ACME]);
  const chk = await go(['check', f], deps(dv));
  assert.match(chk.out, /The job file is valid: merge 1 pair\(s\) of accounts/);
  const { run } = await planned(dv);
  const shown = await go(['show', run.planId], deps(dv));
  assert.match(shown.out, /1\. Acme Foundation, Inc\. \(aaaaaaaa-aaaa-aaaa-aaaa-000000000002\) into Acme Foundation[\s\S]*Transactions: 2[\s\S]*fills telephone1: 805-555-0100/);
});

// A Write Log row can be created by any writer outside the toolkit, so an undo built from one is checked
// against live metadata, never trusted (10/7 third adversarial pass).
function forgeEntry(dv, mergeId, edit) {
  const row = Object.values(dv.data[LOG]).find((x) => x.sbrm_planid === mergeId);
  const m = /```json\n([\s\S]*?)\n```/.exec(row.sbrm_entry);
  const entry = JSON.parse(m[1]);
  edit(entry);
  row.sbrm_entry = row.sbrm_entry.replace(m[1], JSON.stringify(entry, null, 1));
}

test('undo from a forged log entry: another table, a non-merge child or a system field is refused', async () => {
  for (const [label, edit, re] of [
    ['another table', (e) => { e.table = 'sbrm_dataversewriteaccesses'; }, /not a table merges run on/],
    // A real child still on the kept record, but re-bound through a different lookup than the merge moved.
    ['a child through a made-up relationship', (e) => { const inv = Object.values(e.rows[0].inventory)[0]; inv.nav = 'ownerid_account'; }, /is not a merge child/],
    ['a system field to restore', (e) => { e.rows[0].content.ownerid = e.rows[0].keep_before.ownerid || null; }, /ownerid is not a field an undo restores/],
  ]) {
    const dv = fakeDv();
    const mergeId = await merged(dv);
    forgeEntry(dv, mergeId, edit);
    const r = await go(['revert', mergeId, 'donorapp'], deps(dv));
    assert.equal(r.code, 1, label);
    assert.match(r.out, re, label);
  }
});

test('an undo whose log entry names another environment than it was read from is refused (final re-verify)', async () => {
  const dv = fakeDv();
  const mergeId = await merged(dv);
  forgeEntry(dv, mergeId, (e) => { e.env = 'hgs'; });
  const r = await go(['revert', mergeId, 'donorapp'], deps(dv));
  assert.equal(r.code, 1);
  assert.match(r.out, /says it ran in "hgs" but was found in "donorapp"/);
});
