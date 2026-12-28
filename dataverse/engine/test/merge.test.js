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
    ['a system field to restore', (e) => { e.rows[0].content.ownerid = e.rows[0].keep_before.ownerid = e.rows[0].keep_before.ownerid || null; }, /ownerid is not a field an undo restores/],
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

// ---- 1.11.55 (the 12/15/26 pool) ----

const entryIn = (dv, planId) => JSON.parse(/```json\n([\s\S]*?)\n```/.exec(Object.values(dv.data[LOG]).find((x) => x.sbrm_planid === planId).sbrm_entry)[1]);

// Pool #Ljg7PvQG57wp5cCF (1): a merge entry over the 1 MB row lost the filled fields and their old values, and planning its
// undo crashed on them.
test('undo: a merge whose log entry was trimmed to fit its row keeps what the undo needs, and is undone in full', async () => {
  const dv = fakeDv();
  // under the plan's own 900,000 limit, over the row's once each backtick is escaped: the duplicate's full copy is what is too big
  dv.touch('accounts', IDS.acme2, { address1_composite: 'x'.repeat(700000) + '`'.repeat(60000) });
  const mergeId = await merged(dv);
  assert.equal(entryIn(dv, mergeId).log_trimmed, 'bodies');
  const u = await go(['revert', mergeId, 'donorapp'], deps(dv));
  assert.equal(u.code, 0, u.out);
  const r = await go(['apply', u.run.planId], deps(dv));
  assert.equal(r.code, 0, r.out);
  assert.equal(dv.data.accounts[IDS.acme].telephone1, null);
  assert.equal(dv.data.accounts[IDS.acme].description, 'Long-time foundation donor.');
  assert.equal(dv.data.msnfp_transactions[IDS.t1]._msnfp_customerid_value, IDS.acme2);
});

test('undo: a merge entry that kept less than the undo needs is refused in plain words, never a crash', async () => {
  const cases = {
    'no filled fields (trimmed before 1.11.55)': (e) => { delete e.rows[0].content; delete e.rows[0].keep_before; e.log_trimmed = 'bodies'; },
    'no old values': (e) => { delete e.rows[0].keep_before; },
    'no moved records': (e) => { delete e.rows[0].inventory; },
    'no list of moved ids': (e) => { for (const c of Object.values(e.rows[0].inventory)) delete c.ids; },
    'a moved-records group whose ids are gone': (e) => { delete e.rows[0].children; Object.values(e.rows[0].inventory)[0].ids = []; },
    'a whole group of moved records gone': (e) => { e.rows[0].inventory = {}; },
    'one moved id gone': (e) => { e.rows[0].children += 1; },
    'moved records as a list': (e) => { delete e.rows[0].children; e.rows[0].inventory = []; },
    'a moved-records group that is empty': (e) => { e.rows[0].inventory = { gifts: {} }; },
    'a moved-records group that is null': (e) => { e.rows[0].inventory = { gifts: null }; },
    'a moved id that is not text': (e) => { delete e.rows[0].children; Object.values(e.rows[0].inventory)[0].ids = [null]; },
    'a moved-records group without its table': (e) => { delete Object.values(e.rows[0].inventory)[0].set; },
    'a moved-records group without its column': (e) => { delete Object.values(e.rows[0].inventory)[0].attr; },
    'old values as a list': (e) => { e.rows[0].content = {}; e.rows[0].keep_before = []; },
    'no id of the kept record': (e) => { delete e.rows[0].keep_id; },
    'filled fields as a list': (e) => { e.rows[0].content = ['x']; },
    'no filled fields, though every merge stamps the description': (e) => { e.rows[0].content = {}; },
    'a stamp that is blank': (e) => { e.rows[0].content.description = ' '; },
    'one old value missing': (e) => { delete e.rows[0].keep_before.description; },
    'every old value missing': (e) => { e.rows[0].keep_before = {}; },
    'no id of the duplicate': (e) => { delete e.rows[0].id; },
    'an empty row': (e) => { e.rows = [null]; },
    'ids and outcomes only': (e) => { e.log_trimmed = 'rows'; e.rows = e.rows.map(({ name, id, outcome }) => ({ name, id, outcome })); },
    'counts only': (e) => { e.log_trimmed = 'all'; e.rows = []; },
    'no rows at all': (e) => { delete e.rows; },
  };
  for (const [label, edit] of Object.entries(cases)) {
    const dv = fakeDv();
    const mergeId = await merged(dv);
    forgeEntry(dv, mergeId, edit);
    const u = await go(['revert', mergeId, 'donorapp'], deps(dv));
    assert.equal(u.code, 1, label);
    assert.match(u.out, /REFUSED: the plan/, `${label}: ${u.out}`);
    assert.match(u.out, /local log on the computer that applied it/, `${label}: ${u.out}`);
  }
});

// Pool #LRF2H7gr6CF7pPqF (2): the prompt was built from the PLAN's pairs, so what had changed since showed as undone AND left out.
test('undo: the prompt lists only the steps that will run', async () => {
  const dv = fakeDv();
  const Z2 = '0a0a0a0a-0000-0000-0000-00000000c0d1';
  dv.data.accounts[Z2] = { ...dv.data.accounts[IDS.zeta], accountid: Z2, name: 'Zeta Corp.', telephone1: '805-555-0199' };
  const { run } = await planned(dv, [ACME, { keep: { id: IDS.zeta, name: 'Zeta Corp' }, duplicate: { id: Z2, name: 'Zeta Corp.' }, fill_blank: ['telephone1'] }]);
  assert.equal((await go(['apply', run.planId], deps(dv))).code, 0);
  const u = await go(['revert', run.planId], deps(dv));
  assert.match(u.out, /Undo 2 merges/);
  dv.touch('msnfp_transactions', IDS.t2, { _msnfp_customerid_value: IDS.zeta }); // one gift moved on purpose
  dv.touch('accounts', IDS.acme, { telephone1: '805-555-7777' });               // the kept record edited
  dv.touch('accounts', Z2, { _masterid_value: IDS.jane });                      // the whole second pair is left alone
  let text = null;
  await go(['apply', u.run.planId], deps(dv, { confirm: (x) => { text = x.summaryText; return { approved: false }; } }));
  assert.match(text, /^Undo 1 merge in the Donor App/);
  assert.match(text, /moves back 1 transaction\n/);
  assert.doesNotMatch(text, /on Acme Foundation: |back out of Zeta/, text);
  for (const re of [/Transaction: moved since the plan/, /Acme Foundation: edited since the plan/, /Zeta Corp\.: it was merged into another record/]) assert.match(text.split('Left out:')[1], re, text);
});

test('undo: a duplicate put back by hand since the plan is not said to be reactivated', async () => {
  const dv = fakeDv();
  const mergeId = await merged(dv);
  const u = await go(['revert', mergeId], deps(dv));
  dv.touch('accounts', IDS.acme2, { statecode: 0, merged: false, _masterid_value: null });
  let text = null;
  const r = await go(['apply', u.run.planId], deps(dv, { confirm: (x) => { text = x.summaryText; return { approved: true }; } }));
  assert.equal(r.code, 0, r.out);
  assert.doesNotMatch(text, /\n {4}reactivates it/);
  assert.match(text, /moves back 2 transactions/);
  assert.equal(dv.data.msnfp_transactions[IDS.t1]._msnfp_customerid_value, IDS.acme2);
});

// Pool #Lq8M29X4vvvgM79c: the duplicate is read again just before the first gift of its pair is moved.
test('undo: a duplicate made inactive (or merged, or unreadable) after the check gets nothing moved onto it', async () => {
  const INACTIVE = { statecode: 1 };
  const cases = [
    ['made inactive after it was put back', 'put back', INACTIVE, /is not active now/],
    ['merged into another record after it was put back', 'put back', { merged: true, _masterid_value: IDS.zeta }, /is not active now/],
    ['unreadable after it was put back', 'put back', null, /could not be read again/],
    ['already active at plan, made inactive while the prompt was open', 'prompt', INACTIVE, /is not active now/],
  ];
  for (const [label, when, change, why] of cases) {
    const dv = fakeDv();
    const mergeId = await merged(dv);
    if (when === 'prompt') dv.touch('accounts', IDS.acme2, { statecode: 0, merged: false, _masterid_value: null });
    const u = await go(['revert', mergeId], deps(dv));
    assert.equal(u.code, 0, u.out);
    const update = dv.update.bind(dv);
    const get = dv.get.bind(dv);
    let put = false; // the duplicate was put back
    let down = false;
    dv.update = (...a) => { const x = update(...a); if (a[1] === IDS.acme2) put = true; return x; };
    dv.get = (p, o) => {
      const mine = p.startsWith(`accounts(${IDS.acme2})`);
      if (down && mine) throw new Error('getaddrinfo ENOTFOUND');
      const x = get(p, o);
      if (put && mine) { put = false; if (change) dv.touch('accounts', IDS.acme2, change); else down = true; } // right after its read-back
      return x;
    };
    const r = await go(['apply', u.run.planId], deps(dv, { confirm: () => { if (when === 'prompt') dv.touch('accounts', IDS.acme2, change); return { approved: true }; } }));
    assert.equal(r.code, 1, label);
    assert.equal(dv.data.msnfp_transactions[IDS.t1]._msnfp_customerid_value, IDS.acme, `${label}: the gift stays`);
    assert.equal(dv.data.accounts[IDS.acme].telephone1, '805-555-0100', `${label}: the kept record is not changed`);
    const rows = entryIn(dv, u.run.planId).rows.filter((x) => x.step !== 'reactivate');
    assert.deepEqual(rows.map((x) => x.step), ['child', 'child', 'restore'], label);
    for (const x of rows) { assert.match(x.outcome, /^not attempted: Acme Foundation, Inc\. /, label); assert.match(x.outcome, why, label); }
  }
});

// ---- 1.11.56 (the 12/16/26 pool) ----

// Pool #L7vQmRwq7j8qppx8: two duplicates merged into ONE record; each merge was planned against the live record alone and both
// restores used one version stamp, so both stamps stayed in the description.
const ZETA = { keep: { id: IDS.acme, name: 'Acme Foundation' }, duplicate: { id: IDS.zeta, name: 'Zeta Corp' }, name_override: 'old trade name' };
async function mergedTwo(dv, pairs = [ACME, ZETA]) {
  const { run } = await planned(dv, pairs);
  const r = await go(['apply', run.planId], deps(dv));
  assert.equal(r.code, 0, r.out);
  return run.planId;
}

test('undo of two duplicates merged into one record: newest first, both stamps go, the filled field goes back', async () => {
  const dv = fakeDv();
  const id = await mergedTwo(dv);
  const u = await go(['revert', id], deps(dv));
  assert.equal(u.code, 0, u.out);
  assert.doesNotMatch(u.out, /edited since the merge/);
  const plan = JSON.parse(fs.readFileSync(path.join(process.env.SBRM_DV_HOME, 'plans', `${u.run.planId}.json`), 'utf8'));
  assert.deepEqual(plan.pairs.map((p) => p.duplicate_id), [IDS.zeta, IDS.acme2], 'the last merge is undone first');
  const r = await go(['apply', u.run.planId], deps(dv));
  assert.equal(r.code, 0, r.out);
  const keep = dv.data.accounts[IDS.acme];
  assert.equal(keep.description, 'Long-time foundation donor.');
  assert.equal(keep.telephone1, null);
  for (const d of [IDS.acme2, IDS.zeta]) assert.equal(dv.data.accounts[d].statecode, 0);
});

test('undo of two merges into one record: a later edit of the description leaves both stamps, and says so for each', async () => {
  const dv = fakeDv();
  const id = await mergedTwo(dv);
  const edited = `${dv.data.accounts[IDS.acme].description}\nCalled 12/1.`;
  dv.touch('accounts', IDS.acme, { description: edited });
  const u = await go(['revert', id], deps(dv));
  assert.equal((u.out.match(/leaves Description as is \(edited since the merge\)/g) || []).length, 2, u.out);
  const r = await go(['apply', u.run.planId], deps(dv));
  assert.equal(r.code, 0, r.out);
  assert.equal(dv.data.accounts[IDS.acme].description, edited);
  assert.equal(dv.data.accounts[IDS.acme].telephone1, null, 'the field nobody edited still goes back');
});

test('undo of two merges into one record: an edit after the undo was planned leaves both restores out', async () => {
  const dv = fakeDv();
  const id = await mergedTwo(dv);
  const u = await go(['revert', id], deps(dv));
  dv.touch('accounts', IDS.acme, { description: 'rewritten' });
  let text = null;
  const r = await go(['apply', u.run.planId], deps(dv, { confirm: (x) => { text = x.summaryText; return { approved: true }; } }));
  assert.equal(r.code, 0, r.out);
  assert.equal((text.match(/edited since the plan/g) || []).length, 2, text);
  assert.equal(dv.data.accounts[IDS.acme].description, 'rewritten');
});

test('undo of two merges into one record: an edit between the two restores stops the second, never overwritten', async () => {
  let restores = 0;
  const dv = fakeDv({ afterWrite: (d, set, id) => {
    if (id !== IDS.acme) return;
    restores += 1;
    if (restores === 1) d.late = true;
  } });
  const id = await mergedTwo(dv);
  const u = await go(['revert', id], deps(dv));
  const get = dv.get.bind(dv);
  // the first restore's own read-back, then someone edits, then the second restore looks again
  let reads = 0;
  dv.get = (p, o) => {
    if (dv.late && p.startsWith(`accounts(${IDS.acme})`)) { reads += 1; if (reads === 2) dv.touch('accounts', IDS.acme, { description: 'edited in between' }); }
    return get(p, o);
  };
  const r = await go(['apply', u.run.planId], deps(dv));
  assert.equal(r.code, 1);
  assert.equal(restores, 1, 'the second restore was never sent');
  assert.equal(dv.data.accounts[IDS.acme].description, 'edited in between');
  const row = Object.values(dv.data[LOG]).find((x) => x.sbrm_planid === u.run.planId);
  assert.match(row.sbrm_entry, /not attempted: .*edited/);
});

test('undo of two merges into one record: when the kept record cannot be read between the restores, the second is not sent', async () => {
  const dv = fakeDv();
  const id = await mergedTwo(dv);
  const u = await go(['revert', id], deps(dv));
  const get = dv.get.bind(dv);
  const update = dv.update.bind(dv);
  let sent = 0;
  let reads = 0;
  dv.update = (set, rid, ...a) => { const x = update(set, rid, ...a); if (rid === IDS.acme) sent += 1; return x; };
  dv.get = (p, o) => { if (sent === 1 && p.startsWith(`accounts(${IDS.acme})`)) { reads += 1; if (reads === 2) throw new Error('getaddrinfo ENOTFOUND'); } return get(p, o); };
  const r = await go(['apply', u.run.planId], deps(dv));
  assert.equal(r.code, 1);
  assert.equal(sent, 1);
  const row = Object.values(dv.data[LOG]).find((x) => x.sbrm_planid === u.run.planId);
  assert.match(row.sbrm_entry, /not attempted: .*could not be read again.*ENOTFOUND/);
});

// Review round 1 F1: the earlier merge's own text, put back by a person, is an edit like any other.
const stampOf = (dv, id, dup) => JSON.parse(/```json\n([\s\S]*?)\n```/.exec(Object.values(dv.data[LOG]).find((x) => x.sbrm_planid === id).sbrm_entry)[1]).rows.find((r) => r.id === dup).content.description;
test('undo of two merges into one record: the text the first merge left, put back by hand, is never overwritten', async () => {
  for (const when of ['before the plan', 'after the plan', 'on the prompt']) {
    const dv = fakeDv();
    const id = await mergedTwo(dv);
    const byHand = stampOf(dv, id, IDS.acme2);
    const edit = () => dv.touch('accounts', IDS.acme, { description: byHand });
    if (when === 'before the plan') edit();
    const u = await go(['revert', id], deps(dv));
    if (when === 'before the plan') assert.equal((u.out.match(/leaves Description as is \(edited since the merge\)/g) || []).length, 2, u.out);
    if (when === 'after the plan') edit();
    await go(['apply', u.run.planId], deps(dv, { confirm: () => { if (when === 'on the prompt') edit(); return { approved: true }; } }));
    assert.equal(dv.data.accounts[IDS.acme].description, byHand, when);
  }
});

test('undo of two merges into one record: the newest already undone by us leaves the earlier one undoable', async () => {
  const dv = fakeDv();
  const id = await mergedTwo(dv);
  const left = stampOf(dv, id, IDS.acme2);
  // the newest undo put the fields back and the duplicate is active, but one of its moved records is still to go back
  const row = Object.values(dv.data[LOG]).find((x) => x.sbrm_planid === id);
  assert.ok(row);
  dv.touch('accounts', IDS.zeta, { statecode: 0, merged: false, _masterid_value: null });
  dv.touch('accounts', IDS.acme, { description: left });
  const u = await go(['revert', id], deps(dv));
  assert.equal(u.code, 0, u.out);
  const r = await go(['apply', u.run.planId], deps(dv));
  assert.equal(r.code, 0, r.out);
  assert.equal(dv.data.accounts[IDS.acme].description, 'Long-time foundation donor.');
});

test('undo of two merges into one record: when the newest duplicate is left out at apply, the earlier restore is too', async () => {
  const dv = fakeDv();
  const id = await mergedTwo(dv);
  const byHand = stampOf(dv, id, IDS.acme2);
  const u = await go(['revert', id], deps(dv));
  dv.touch('accounts', IDS.zeta, { _masterid_value: IDS.jane });
  dv.touch('accounts', IDS.acme, { description: byHand });
  await go(['apply', u.run.planId], deps(dv));
  assert.equal(dv.data.accounts[IDS.acme].description, byHand);
});

test('undo of two merges into one record: the newest duplicate merged elsewhere at plan leaves the text alone', async () => {
  for (const logged of ['written', 'read-back failed: the merge went through but could not be read back']) {
  const dv = fakeDv();
  const id = await mergedTwo(dv);
  const byHand = stampOf(dv, id, IDS.acme2);
  damageEntry(dv, id, (r) => { r.outcome = logged; }, IDS.zeta);
  dv.touch('accounts', IDS.zeta, { _masterid_value: IDS.jane });
  dv.touch('accounts', IDS.acme, { description: byHand });
  const u = await go(['revert', id], deps(dv));
  assert.equal(u.code, 0, u.out);
  await go(['apply', u.run.planId], deps(dv));
  assert.equal(dv.data.accounts[IDS.acme].description, byHand, logged);
  }
});

// Review round 3 F2 (12/21/26): a later merge refused as damaged may still have written; what it wrote stays protected.
test('undo of two merges into one record: the newest refused as damaged still leaves the text put back by hand alone', async () => {
  const damage = {
    'one record named twice': (r) => { delete r.children; r.inventory = { gifts: { set: 'msnfp_transactions', attr: 'msnfp_customerid', label: 'Transactions', ids: [IDS.t1, IDS.t1] } }; },
    'its old values lost': (r) => { delete r.keep_before; },
    'its filled fields lost': (r) => { delete r.content; },
  };
  for (const [label, change] of Object.entries(damage)) {
    const dv = fakeDv();
    const id = await mergedTwo(dv);
    const byHand = stampOf(dv, id, IDS.acme2);
    damageEntry(dv, id, change, IDS.zeta);
    dv.touch('accounts', IDS.acme, { description: byHand });
    const u = await go(['revert', id], deps(dv));
    assert.equal(u.code, 0, `${label}: ${u.out}`);
    assert.match(u.out, /its log entry does not keep the filled fields/, label);
    assert.match(u.out, /leaves (Main Phone, )?Description as is \(edited since the merge\)/, label);
    // With its filled fields lost it may have written any of them, so every field is left; else only the ones it names.
    assert.equal(/leaves Main Phone, Description as is/.test(u.out), label === 'its filled fields lost', label);
    await go(['apply', u.run.planId], deps(dv));
    assert.equal(dv.data.accounts[IDS.acme].description, byHand, label);
  }
});

test('undo of two merges into one record: the first restore refused in flight stops the second, whatever the record holds', async () => {
  const dv = fakeDv();
  const id = await mergedTwo(dv);
  const byHand = stampOf(dv, id, IDS.acme2);
  const u = await go(['revert', id], deps(dv));
  const update = dv.update.bind(dv);
  let tries = 0;
  dv.update = (set, rid, ...a) => { if (rid === IDS.acme) { tries += 1; if (tries === 1) dv.touch('accounts', IDS.acme, { description: byHand }); } return update(set, rid, ...a); };
  const r = await go(['apply', u.run.planId], deps(dv));
  assert.equal(r.code, 1);
  assert.equal(tries, 1);
  assert.equal(dv.data.accounts[IDS.acme].description, byHand);
});

// Review round 1 F2.
test('undo of two merges into one record: no version stamp on the second look = the second restore is not sent', async () => {
  const dv = fakeDv();
  const id = await mergedTwo(dv);
  const u = await go(['revert', id], deps(dv));
  const get = dv.get.bind(dv);
  const update = dv.update.bind(dv);
  let sent = 0;
  let reads = 0;
  dv.update = (set, rid, ...a) => { if (rid === IDS.acme) sent += 1; return update(set, rid, ...a); };
  dv.get = (p, o) => { const x = get(p, o); if (sent === 1 && p.startsWith(`accounts(${IDS.acme})`)) { reads += 1; if (reads === 2) delete x['@odata.etag']; } return x; };
  const r = await go(['apply', u.run.planId], deps(dv));
  assert.equal(r.code, 1);
  assert.equal(sent, 1);
  assert.match(Object.values(dv.data[LOG]).find((x) => x.sbrm_planid === u.run.planId).sbrm_entry, /not attempted: .*no version tag/);
});

// Pool #LXP7ffX3mfc69gvv (1) and (2): a damaged log entry.
function damageEntry(dv, id, change, dup) {
  const row = Object.values(dv.data[LOG]).find((x) => x.sbrm_planid === id);
  row.sbrm_entry = row.sbrm_entry.replace(/```json\n([\s\S]*?)\n```/, (_, j) => { const e = JSON.parse(j); change(dup ? e.rows.find((r) => r.id === dup) : e.rows[0]); return `\`\`\`json\n${JSON.stringify(e)}\n\`\`\``; });
}

test('undo: an entry that names one moved record twice is refused as damaged', async () => {
  const dv = fakeDv();
  const id = await merged(dv);
  damageEntry(dv, id, (r) => { const g = Object.values(r.inventory)[0]; g.ids = [g.ids[0], g.ids[0].toUpperCase()]; });
  const u = await go(['revert', id], deps(dv));
  assert.equal(u.code, 1);
  assert.match(u.out, /its log entry does not keep the filled fields/);
});

test('undo: an entry that names one moved record twice in two groups is refused; one record moved through two columns is not', async () => {
  for (const [attr, code] of [[null, 1], ['another_column', 0]]) {
    const dv = fakeDv();
    const id = await merged(dv);
    damageEntry(dv, id, (r) => {
      const [k, g] = Object.entries(r.inventory)[0];
      r.inventory = { [k]: { ...g, ids: [g.ids[0]] }, again: { ...g, ids: [g.ids[0]], ...(attr ? { attr } : {}) } };
    });
    const u = await go(['revert', id], deps(dv));
    assert.equal(/its log entry does not keep the filled fields/.test(u.out), code === 1, u.out);
  }
});

// Pool #LxWG4QHcpGW9cVXc (1.11.56 review r3 F3): one gift pointed at the duplicate through TWO lookup columns (its donor and
// a soft credit). The undo moves it back once per column; the second move must not go out on the version the first changed.
function twoColumnDv(over = {}) {
  const { ONE_TO_MANY, REL } = require('./fake');
  const rels = { ...ONE_TO_MANY, account: [...ONE_TO_MANY.account, REL('sbrm_account_msnfp_transaction_softcredit', 'msnfp_transaction', 'sbrm_softcreditid', 'sbrm_softcreditid_account')] };
  const dv = fakeDv({ rels, ...over });
  dv.data.msnfp_transactions[IDS.t1]._sbrm_softcreditid_value = IDS.acme2;
  return dv;
}

test('undo: one gift moved through two columns goes back on both, each move on the version the one before left (pool #LxWG4QHcpGW9cVXc)', async () => {
  const dv = twoColumnDv();
  const mergeId = await merged(dv);
  assert.equal(dv.data.msnfp_transactions[IDS.t1]._msnfp_customerid_value, IDS.acme);
  assert.equal(dv.data.msnfp_transactions[IDS.t1]._sbrm_softcreditid_value, IDS.acme);
  const u = await go(['revert', mergeId], deps(dv));
  assert.equal(u.code, 0, u.out);
  const r = await go(['apply', u.run.planId], deps(dv));
  assert.equal(r.code, 0, r.out);
  assert.equal(dv.data.msnfp_transactions[IDS.t1]._msnfp_customerid_value, IDS.acme2, 'the donor lookup is back');
  assert.equal(dv.data.msnfp_transactions[IDS.t1]._sbrm_softcreditid_value, IDS.acme2, 'the soft credit lookup is back');
  const row = Object.values(dv.data[LOG]).find((x) => x.sbrm_planid === u.run.planId);
  assert.equal(row.sbrm_outcome, 'applied', row.sbrm_entry);
  const entry = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(row.sbrm_entry)[1]);
  const t1 = entry.rows.filter((x) => x.step === 'child' && x.id === IDS.t1);
  assert.equal(t1.length, 2, 'one row per column');
  assert.deepEqual(t1.map((x) => x.outcome), ['written', 'written']);
  // the second move went out on the version the first left (a fresh read), never the one taken before any write
  const patches = dv.calls.filter((c) => c.method === 'PATCH' && c.path === `msnfp_transactions(${IDS.t1})`);
  assert.equal(patches.length, 2);
  assert.notEqual(patches[0].etag, patches[1].etag);
});

test('undo: a gift moved through two columns whose first column was re-pointed in between keeps the second move honest', async () => {
  // someone re-points the soft credit after the donor move landed: the second move is not sent onto a record that changed
  let moved = 0;
  const dv = twoColumnDv({ afterWrite: (d, set, id) => {
    if (set === 'msnfp_transactions' && id === IDS.t1 && (moved += 1) === 1) d.touch('msnfp_transactions', IDS.t1, { _sbrm_softcreditid_value: IDS.zeta });
  } });
  const mergeId = await merged(dv);
  moved = 0;
  const u = await go(['revert', mergeId], deps(dv));
  assert.equal(u.code, 0, u.out);
  await go(['apply', u.run.planId], deps(dv));
  assert.equal(dv.data.msnfp_transactions[IDS.t1]._sbrm_softcreditid_value, IDS.zeta, 'the re-pointed column is left where the person put it');
  const row = Object.values(dv.data[LOG]).find((x) => x.sbrm_planid === u.run.planId);
  const entry = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(row.sbrm_entry)[1]);
  const second = entry.rows.filter((x) => x.step === 'child' && x.id === IDS.t1)[1];
  assert.match(second.outcome, /^not attempted: .*moved since/, second.outcome);
});

test('undo: a gift edited while the approval was open is not half moved: both of its columns stay (1.11.61 review)', async () => {
  const dv = twoColumnDv();
  const mergeId = await merged(dv);
  const u = await go(['revert', mergeId], deps(dv));
  assert.equal(u.code, 0, u.out);
  const update = dv.update.bind(dv);
  let edited = false;
  dv.update = (...a) => {
    if (a[1] === IDS.t1 && !edited) { edited = true; dv.touch('msnfp_transactions', IDS.t1, { msnfp_name: 'edited by a colleague' }); }
    return update(...a);
  };
  await go(['apply', u.run.planId], deps(dv));
  const t = dv.data.msnfp_transactions[IDS.t1];
  assert.equal(t._msnfp_customerid_value, IDS.acme, 'the first move was refused');
  assert.equal(t._sbrm_softcreditid_value, IDS.acme, 'so the second is refused too');
  const row = Object.values(dv.data[LOG]).find((x) => x.sbrm_planid === u.run.planId);
  const entry = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(row.sbrm_entry)[1]);
  for (const x of entry.rows.filter((r) => r.step === 'child' && r.id === IDS.t1)) assert.doesNotMatch(x.outcome, /^written/, x.outcome);
});

test('undo: when the first of two moves on a gift is refused, the second is never sent, even on a version still good (1.11.61 review 2)', async () => {
  const dv = twoColumnDv();
  const mergeId = await merged(dv);
  const u = await go(['revert', mergeId], deps(dv));
  assert.equal(u.code, 0, u.out);
  const update = dv.update.bind(dv);
  let tries = 0;
  // refused for a reason that leaves the version as it is
  dv.update = (...a) => { if (a[1] === IDS.t1 && (tries += 1) === 1) throw new Error('a business rule refused it'); return update(...a); };
  await go(['apply', u.run.planId], deps(dv));
  assert.equal(tries, 1);
  const t = dv.data.msnfp_transactions[IDS.t1];
  assert.deepEqual([t._msnfp_customerid_value, t._sbrm_softcreditid_value], [IDS.acme, IDS.acme], 'neither column moved');
  const row = Object.values(dv.data[LOG]).find((x) => x.sbrm_planid === u.run.planId);
  const entry = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(row.sbrm_entry)[1]);
  assert.match(entry.rows.filter((x) => x.step === 'child' && x.id === IDS.t1)[1].outcome, /^not attempted: the move before this one on it did not go through/);
});

test('undo: a first move that reads back somewhere else stops the second (1.11.61 review 3)', async () => {
  let writes = 0;
  // a business rule puts the donor straight back
  const dv = twoColumnDv({ afterWrite: (d, set, id) => { if (set === 'msnfp_transactions' && id === IDS.t1 && (writes += 1) === 1) d.touch('msnfp_transactions', IDS.t1, { _msnfp_customerid_value: IDS.acme }); } });
  const mergeId = await merged(dv);
  writes = 0;
  const u = await go(['revert', mergeId], deps(dv));
  assert.equal(u.code, 0, u.out);
  await go(['apply', u.run.planId], deps(dv));
  assert.equal(writes, 1, 'one write to the gift');
  assert.equal(dv.data.msnfp_transactions[IDS.t1]._sbrm_softcreditid_value, IDS.acme, 'the second column stays with the first');
});

test('undo: a gift moved through two columns that cannot be read again, or comes back with no version, gets no second move', async () => {
  for (const [why, change, expect] of [
    ['unreadable', () => { throw new Error('getaddrinfo ENOTFOUND'); }, /^not attempted: it could not be read again after the move before this one \(getaddrinfo ENOTFOUND\)/],
    ['no version tag', (r) => { const { '@odata.etag': _e, ...rest } = r; return rest; }, /^not attempted: no version tag came back for it/], // eslint-disable-line no-unused-vars
  ]) {
    const dv = twoColumnDv();
    const mergeId = await merged(dv);
    const u = await go(['revert', mergeId], deps(dv));
    assert.equal(u.code, 0, u.out);
    const get = dv.get.bind(dv);
    let patched = 0;
    const update = dv.update.bind(dv);
    dv.update = (...a) => { const r = update(...a); if (a[1] === IDS.t1) patched += 1; return r; };
    dv.get = (p, o) => (patched === 1 && o && o.strong && p.startsWith(`msnfp_transactions(${IDS.t1})`) ? change(get(p, o)) : get(p, o));
    await go(['apply', u.run.planId], deps(dv));
    assert.equal(patched, 1, `${why}: the second move was never sent`);
    assert.equal(dv.data.msnfp_transactions[IDS.t1]._sbrm_softcreditid_value, IDS.acme, `${why}: the second column stays where it was`);
    const row = Object.values(dv.data[LOG]).find((x) => x.sbrm_planid === u.run.planId);
    const entry = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(row.sbrm_entry)[1]);
    assert.match(entry.rows.filter((x) => x.step === 'child' && x.id === IDS.t1)[1].outcome, expect, why);
  }
});

test('undo: a group labelled with a JavaScript built-in name is shown, not a crash', async () => {
  for (const label of ['constructor', '__proto__', 'toString']) {
    const dv = fakeDv();
    const id = await merged(dv);
    damageEntry(dv, id, (r) => { Object.values(r.inventory)[0].label = label; });
    const u = await go(['revert', id], deps(dv));
    assert.equal(u.code, 0, u.out);
    assert.match(u.out, new RegExp(`moves back 2 ${label.toLowerCase()}`, 'i'), label);
  }
});

// Pool #LmH2RmgChJ5mcR34 (12/28/26): a request with no answer may still have landed, so the record is read again.
const { DataverseError: NoAnswer } = require('../lib/cli');
const TIMED_OUT = () => new NoAnswer('non-JSON response to PATCH: TaskCanceled');
test('undo: a first move that times out but landed counts, and the second column follows', async () => {
  const dv = twoColumnDv();
  const mergeId = await merged(dv);
  const u = await go(['revert', mergeId], deps(dv));
  const real = dv.update;
  let sends = 0;
  dv.update = (set, id, body, etag) => {
    const r = real.call(dv, set, id, body, etag);
    if (set === 'msnfp_transactions' && id === IDS.t1 && (sends += 1) === 1) throw TIMED_OUT();
    return r;
  };
  const a = await go(['apply', u.run.planId], { ...deps(dv), sleep: () => {} });
  assert.equal(sends, 2, a.out);
  assert.equal(dv.data.msnfp_transactions[IDS.t1]._msnfp_customerid_value, IDS.acme2);
  assert.equal(dv.data.msnfp_transactions[IDS.t1]._sbrm_softcreditid_value, IDS.acme2);
  assert.match(a.out, /timed out on this computer, but the change landed/);
});

test('undo: a first move that times out and never lands says it may still land; one send, and the second is not made', async () => {
  const dv = twoColumnDv();
  const mergeId = await merged(dv);
  const u = await go(['revert', mergeId], deps(dv));
  const real = dv.update;
  let sends = 0;
  const waits = [];
  dv.update = (set, id, body, etag) => {
    if (set === 'msnfp_transactions' && id === IDS.t1) { sends += 1; throw TIMED_OUT(); }
    return real.call(dv, set, id, body, etag);
  };
  const a = await go(['apply', u.run.planId], { ...deps(dv), sleep: (ms) => waits.push(ms) });
  assert.equal(sends, 1, 'one write, never sent again');
  assert.equal(waits.reduce((x, y) => x + y, 0), 120000);
  assert.match(a.out, /timed out on this computer and the change was not there after 2 minutes\. It may still land/);
  assert.equal(dv.data.msnfp_transactions[IDS.t1]._sbrm_softcreditid_value, IDS.acme);
});

test('a merge whose answer never came is read again: landed = written and undoable; not there = may still land; unreadable = not known', async () => {
  const run = async (lands, blind) => {
    const dv = fakeDv();
    const p = await planned(dv);
    const real = dv.merge;
    const get = dv.get;
    let sends = 0;
    dv.merge = (b) => {
      sends += 1;
      if (lands) real.call(dv, b);
      if (blind) dv.get = (path_, o) => { if (/^accounts\(/.test(path_)) throw new Error('offline'); return get.call(dv, path_, o); };
      throw new NoAnswer('POST Merge failed (exit 1): connection reset', { lost: true });
    };
    const a = await go(['apply', p.run.planId], { ...deps(dv), sleep: () => {} });
    assert.equal(sends, 1);
    dv.get = get;
    return { dv, a, id: p.run.planId };
  };
  const landed = await run(true, false);
  assert.match(landed.a.out, /APPLIED: 1 merged/);
  assert.match(landed.a.out, /no answer came back for the request, but the merge landed/);
  assert.equal((await go(['revert', landed.id], deps(landed.dv))).code, 0);
  assert.match((await run(false, false)).a.out, /failed: no answer came back for the request and the duplicate does not read as merged after 2 minutes\. It may still land/);
  const blind = await run(true, true);
  assert.match(blind.a.out, /failed: no answer came back[\s\S]*NOT KNOWN whether the merge landed/);
  // it did land, so once it can be read its undo is offered
  const u = await go(['revert', blind.id], deps(blind.dv));
  assert.equal(u.code, 0, u.out);
});

test('a merge with no answer: merged into another record is not ours; landed but wrong is said; the last look decides what is known', async () => {
  const run = async (after, { sleep = () => {} } = {}) => {
    const dv = fakeDv();
    const p = await planned(dv);
    const real = dv.merge;
    dv.merge = (b) => { after(dv, () => real.call(dv, b)); throw new NoAnswer('POST Merge failed (exit 1): connection reset', { lost: true }); };
    return (await go(['apply', p.run.planId], { ...deps(dv), sleep })).out;
  };
  const other = await run((dv) => Object.assign(dv.data.accounts[IDS.acme2], { merged: true, _masterid_value: IDS.zeta }));
  assert.match(other, /does not read as merged after 2 minutes/);
  const wrong = await run((dv, land) => { land(); dv.data.accounts[IDS.acme2].statecode = 0; });
  assert.match(wrong, /read-back mismatch: duplicate not marked merged/);
  // readable at first and not at the end: not known, never "does not read as merged"
  let looks = 0;
  const blind = await run((dv) => {
    const get = dv.get;
    dv.get = (p, o) => { if (/^accounts\(.*masterid/.test(p) && (looks += 1) > 3) throw new Error('offline'); return get.call(dv, p, o); };
  });
  assert.match(blind, /NOT KNOWN whether the merge landed/);
  // slow looks count: two minutes of the clock end the wait, whatever the sleeps add up to
  const real = Date.now;
  let skew = 0;
  let sleeps = 0;
  Date.now = () => real() + skew;
  try { await run(() => {}, { sleep: () => { sleeps += 1; skew += 90000; } }); } finally { Date.now = real; }
  assert.equal(sleeps, 2);
});

test('a merge Dataverse refused is not looked for again', async () => {
  const dv = fakeDv();
  const p = await planned(dv);
  dv.merge = () => { throw new NoAnswer('refused', { code: '0x80040220' }); };
  let sleeps = 0;
  await go(['apply', p.run.planId], { ...deps(dv), sleep: () => { sleeps += 1; } });
  assert.equal(sleeps, 0);
});

// ---- 1.11.61 review round 5 ----
const TWO = () => [ACME, { keep: { id: IDS.acme, name: 'Acme Foundation' }, duplicate: { id: IDS.zeta, name: 'Zeta Corp' }, name_override: 'old trade name' }];
test('two merges into one record: the first left out at the re-check leaves out the second, whose text was built on it', async () => {
  const dv = fakeDv();
  const { run } = await planned(dv, TWO());
  dv.touch('accounts', IDS.acme, { telephone1: '805-555-9999' });
  const r = await go(['apply', run.planId], deps(dv));
  assert.equal(r.code, 1);
  assert.equal(dv.data.accounts[IDS.acme].telephone1, '805-555-9999', 'the edit is not overwritten');
  assert.notEqual(dv.data.accounts[IDS.zeta].merged, true, r.out);
  assert.match(r.out, /a merge before it into Acme Foundation was left out, and this one was worked out from what that one leaves/);
});

test('after three merges with no answer the rest are not sent', async () => {
  const dv = fakeDv();
  const ids = Array.from({ length: 10 }, (_, i) => `aaaaaaaa-aaaa-aaaa-aaaa-0000000001${String(i).padStart(2, '0')}`);
  ids.forEach((id, i) => { dv.data.accounts[id] = { ...dv.data.accounts[IDS.acme2], accountid: id, name: `Firm ${i}` }; });
  const pairs = [0, 2, 4, 6, 8].map((i) => ({ keep: { id: ids[i], name: `Firm ${i}` }, duplicate: { id: ids[i + 1], name: `Firm ${i + 1}` }, name_override: 'the same firm' }));
  const { run } = await planned(dv, pairs);
  let sends = 0;
  dv.merge = () => { sends += 1; throw new NoAnswer('POST Merge failed (exit 1): connection reset', { lost: true }); };
  const r = await go(['apply', run.planId], { ...deps(dv), sleep: () => {} });
  assert.equal(sends, 3, r.out);
  assert.equal((r.out.match(/not attempted: 3 requests in this change got no answer/g) || []).length, 2, r.out);
});

test('two merges into one record: the first refused, or with no answer, stops the second', async () => {
  for (const e of [new NoAnswer('refused', { code: '0x80040220' }), new NoAnswer('POST Merge failed (exit 1): connection reset', { lost: true })]) {
    const dv = fakeDv();
    const { run } = await planned(dv, TWO());
    const real = dv.merge;
    let sends = 0;
    dv.merge = (b) => { sends += 1; if (sends === 1) throw e; return real.call(dv, b); };
    const r = await go(['apply', run.planId], { ...deps(dv), sleep: () => {} });
    assert.equal(sends, 1, r.out);
    assert.match(r.out, /Zeta Corp into Acme Foundation +not attempted: the kept record does not hold what this merge was worked out from \(.*description/);
  }
});

test('a kept record edited while the approval waited is not merged into', async () => {
  const dv = fakeDv();
  const { run } = await planned(dv);
  const r = await go(['apply', run.planId], deps(dv, { confirm: () => { dv.touch('accounts', IDS.acme, { description: 'New words.' }); return { approved: true }; } }));
  assert.equal(r.code, 1);
  assert.match(r.out, /not attempted: the kept record does not hold/);
  assert.equal(dv.data.accounts[IDS.acme].description, 'New words.');
  // and one that cannot be read then is not merged into either
  const dv2 = fakeDv();
  const p2 = await planned(dv2);
  const get = dv2.get;
  const r2 = await go(['apply', p2.run.planId], deps(dv2, { confirm: () => { dv2.get = (p, o) => { if (p.startsWith(`accounts(${IDS.acme})`)) throw new Error('offline'); return get.call(dv2, p, o); }; return { approved: true }; } }));
  assert.match(r2.out, /not attempted: the kept record could not be read again/);
  assert.notEqual(dv2.data.accounts[IDS.acme2].merged, true);
});

test('undo: after three requests with no answer the rest are not sent', async () => {
  const dv = fakeDv();
  const mergeId = await mergedTwo(dv);
  const u = await go(['revert', mergeId], deps(dv));
  let sends = 0;
  let waited = 0;
  const real = dv.update;
  dv.update = (set, ...a) => { if (set === 'accounts' && a[1] && 'statecode' in a[1]) return real.call(dv, set, ...a); sends += 1; throw TIMED_OUT(); };
  const a = await go(['apply', u.run.planId], { ...deps(dv), sleep: (ms) => { waited += ms; } });
  assert.equal(sends, 3, a.out);
  assert.ok(waited <= 360000, `${waited} ms`);
  assert.match(a.out, /not attempted: 3 requests in this change got no answer/);
});
