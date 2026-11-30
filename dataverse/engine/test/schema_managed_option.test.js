'use strict';
// The one managed-choice exception (Dylan 11/30/26, Daian's Fundraise Up gift type): F&E's global Gift type choice
// msnfp_paymenttypecode may take a NEW option, matched by name AND metadata id; relabel, reorder and delete stay
// refused, every other managed choice stays refused, and apply re-checks the same rule.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sbrmdv-mopt-'));
process.env.SBRM_DV_HOME = path.join(HOME, 'store');

const S = require('../lib/schema');
const { PlanRefused } = require('../lib/resolve');
const { ApplyRefused } = require('../lib/apply');
const { fakeSchemaDv, world, ENVS, ACCESS, L } = require('./fake_schema');

const GIFT_TYPE_ID = 'd27aee23-fc12-4b46-859f-5863bafe4ff8';
const OPT = (Value, s) => ({ Value, Label: L(s) });

function giftTypeWorld(metadataId = GIFT_TYPE_ID) {
  const w = world();
  w.globals.msnfp_paymenttypecode = {
    Name: 'msnfp_paymenttypecode', MetadataId: metadataId, IsManaged: true, IsGlobal: true, DisplayName: L('Gift Type'),
    Options: [OPT(844060002, 'Credit / Debit Card'), OPT(100000008, 'QGiv'), OPT(100000009, 'Give Butter')],
  };
  return w;
}

function job(options) {
  return {
    contract: 'sbrm-dv-job/1', kind: 'schema', env: 'fedev', solution: { uniquename: 'SBRMAdHoc' }, source: 'test', reason: 'Test change.',
    intent: { verb: 'develop', solution: 'SBRMAdHoc', objects: { options: options.length } }, objects: { options },
  };
}

async function plan(dv, raw) {
  const v = S.validateSchemaJob(raw, { envs: ENVS });
  assert.deepEqual(v.errors, [], 'the job validates');
  const p = await S.planSchema(dv, v.job, { envs: ENVS, access: ACCESS, warnRows: 50 });
  p.created = new Date().toISOString();
  return p;
}

async function refused(promise, Kind = PlanRefused) {
  try { await promise; } catch (e) {
    assert.ok(e instanceof Kind, `expected ${Kind.name}, got ${e && e.stack}`);
    return e;
  }
  return assert.fail('expected a refusal');
}

const ADD = { target: { global: 'msnfp_paymenttypecode' }, label: 'Fundraise Up', value: 100000010 };

test('the Gift type choice takes a new option: one InsertOptionValue, the managed layer named in the lasting line', async () => {
  const dv = fakeSchemaDv({ data: giftTypeWorld() });
  const p = await plan(dv, job([ADD]));
  assert.deepEqual(p.steps.map((s) => s.path), ['InsertOptionValue']);
  const s = p.steps[0];
  assert.equal(s.body.OptionSetName, 'msnfp_paymenttypecode');
  assert.equal(s.body.Value, 100000010);
  assert.equal(s.body.SolutionUniqueName, 'SBRMAdHoc');
  assert.match(s.lasting, /a choice F&E shipped \(managed\): the option is an SBRM customization on top of it/);
  assert.ok(dv.calls.every((c) => c.method === 'GET'), 'plan only reads');
  // and the apply-time rule check agrees with the plan
  assert.deepEqual(S.stepRuleProblems(dv, p.steps, 'SBRMAdHoc'), []);
});

test('apply writes the one option, re-checked and read back', async () => {
  const dv = fakeSchemaDv({ data: giftTypeWorld() });
  const p = await plan(dv, job([ADD]));
  const file = path.join(HOME, 'plan-apply.json');
  fs.writeFileSync(file, '{}');
  const r = await S.applySchema(p, { access: ACCESS, connect: () => dv, confirm: () => ({ approved: true }), sleep: async () => {} }, { id: '20261130-120000-aaaaaaaa', file, fs });
  assert.equal(r.outcome, 'applied', JSON.stringify(r.rows || r, null, 1));
  const posts = dv.calls.filter((c) => c.method !== 'GET').map((c) => c.path);
  assert.ok(posts.includes('InsertOptionValue'), posts.join(', '));
  assert.ok(dv.data.globals.msnfp_paymenttypecode.Options.some((o) => o.Value === 100000010));
});

test('the approver sees the managed choice and the true removal route; apply refuses a swap made while the prompt was open', async () => {
  const dv = fakeSchemaDv({ data: giftTypeWorld() });
  const p = await plan(dv, job([ADD]));
  assert.match(S.schemaSummary(p), /a choice F&E shipped \(managed\)/);
  assert.match(S.schemaSummary(p), /the toolkit never removes an option from that choice; it is removed by hand in the maker portal/);
  assert.doesNotMatch(S.schemaSummary(p), /only an admin delete can/);
  let shown = null;
  const file = path.join(HOME, 'plan-swap.json');
  fs.writeFileSync(file, '{}');
  const swap = () => { dv.data.globals.msnfp_paymenttypecode.MetadataId = '0b8e7f2a-0000-4000-8000-000000000004'; return { approved: true }; };
  await assert.rejects(S.applySchema(p, { access: ACCESS, connect: () => dv, confirm: (x) => { shown = x; return swap(); }, sleep: async () => {} }, { id: '20261130-120100-bbbbbbbb', file, fs }), (e) => {
    assert.ok(e instanceof ApplyRefused, e.stack);
    assert.equal(e.code, 'snapshot_moved');
    assert.match(e.message, /a choice changed, or could not be re-read, after the approval/);
    return true;
  });
  assert.match(shown.summaryText, /a choice F&E shipped \(managed\)/);
  assert.ok(!dv.calls.some((c) => c.method !== 'GET'), 'nothing sent after the swap');
});

test('an option someone else adds while the prompt is open: apply refuses, nothing sent', async () => {
  const dv = fakeSchemaDv({ data: giftTypeWorld() });
  const p = await plan(dv, job([ADD]));
  const file = path.join(HOME, 'plan-race.json');
  fs.writeFileSync(file, '{}');
  const race = () => { dv.data.globals.msnfp_paymenttypecode.Options.push(OPT(100000010, 'Fundraise Up (by hand)')); return { approved: true }; };
  await assert.rejects(S.applySchema(p, { access: ACCESS, connect: () => dv, confirm: race, sleep: async () => {} }, { id: '20261130-120300-dddddddd', file, fs }), (e) => {
    assert.equal(e.code, 'snapshot_moved', e.stack);
    assert.match(e.message, /changed while the approval was open/);
    return true;
  });
  assert.ok(!dv.calls.some((c) => c.method !== 'GET'), 'nothing sent');
});

test('undo of the applied add says it stays and how it is really removed (never "an admin delete")', async () => {
  const dv = fakeSchemaDv({ data: giftTypeWorld() });
  const p = await plan(dv, job([ADD]));
  const file = path.join(HOME, 'plan-undo.json');
  fs.writeFileSync(file, '{}');
  const r = await S.applySchema(p, { access: ACCESS, connect: () => dv, confirm: () => ({ approved: true }), sleep: async () => {} }, { id: '20261130-120200-cccccccc', file, fs });
  assert.equal(r.outcome, 'applied');
  const e = await refused(S.planSchemaRevert(dv, r.entry, { envs: ENVS, access: ACCESS, warnRows: 50, env: 'fedev' }));
  assert.equal(e.code, 'nothing_to_undo');
  assert.match(e.message, /stays; the toolkit never removes an option from that choice; it is removed by hand in the maker portal/);
  assert.doesNotMatch(e.message, /only an admin delete/);
});

test('one target per option request: a body naming the Gift type global AND a column is refused at apply', () => {
  const dv = fakeSchemaDv({ data: giftTypeWorld() });
  const step = { name: 'x', method: 'POST', path: 'InsertOptionValue', headers: [], body: { SolutionUniqueName: 'SBRMAdHoc', OptionSetName: 'msnfp_paymenttypecode', EntityLogicalName: 'msnfp_transaction', AttributeLogicalName: 'msnfp_type', Value: 100000010, Label: L('Fundraise Up') } };
  assert.match(S.stepRuleProblems(dv, [step], 'SBRMAdHoc')[0], /names both a global choice and a column/);
});

test('the Gift type choice named through a column it sits on is refused (it is changed only as the global choice)', async () => {
  const w = giftTypeWorld();
  w.attrs.msnfp_transaction.msnfp_paymenttypecode = { ...w.attrs.msnfp_transaction.msnfp_type, LogicalName: 'msnfp_paymenttypecode', SchemaName: 'msnfp_PaymentTypeCode' };
  w.attrGlobal['msnfp_transaction.msnfp_paymenttypecode'] = 'msnfp_paymenttypecode';
  const e = await refused(plan(fakeSchemaDv({ data: w }), job([{ target: { table: 'msnfp_transaction', column: 'msnfp_paymenttypecode' }, label: 'Fundraise Up', value: 100000010 }])));
  assert.equal(e.code, 'not_permitted');
  const step = { name: 'x', method: 'POST', path: 'InsertOptionValue', headers: [], body: { SolutionUniqueName: 'SBRMAdHoc', EntityLogicalName: 'msnfp_transaction', AttributeLogicalName: 'msnfp_paymenttypecode', Value: 100000010, Label: L('Fundraise Up') } };
  assert.match(S.stepRuleProblems(fakeSchemaDv({ data: w }), [step], 'SBRMAdHoc').join(' | '), /the choice is managed/);
});

// ---- review round 3 (11/30) ----

test('r3: a same-named UNMANAGED replacement during provisioning is refused right before the send', async () => {
  const dv = fakeSchemaDv({ data: giftTypeWorld() });
  const raw = job([ADD]);
  raw.objects.tables = [{ schema_name: 'sbrm_FuTest2', display: 'FU Test 2', plural: 'FU Tests 2', description: 'Throwaway.', primary: { schema_name: 'sbrm_Name', display: 'Name' } }];
  raw.intent.objects.tables = 1;
  const p = await plan(dv, raw);
  dv.provisionReads = 2;
  const file = path.join(HOME, 'plan-mixed-unmanaged.json');
  fs.writeFileSync(file, '{}');
  let swapped = false;
  const sleep = async () => {
    if (!swapped) { Object.assign(dv.data.globals.msnfp_paymenttypecode, { MetadataId: '0b8e7f2a-0000-4000-8000-000000000007', IsManaged: false }); swapped = true; }
  };
  const r = await S.applySchema(p, { access: ACCESS, connect: () => dv, confirm: () => ({ approved: true }), sleep }, { id: '20261130-120800-efefefef', file, fs });
  assert.ok(swapped);
  assert.ok(!dv.calls.some((c) => c.method !== 'GET' && /InsertOptionValue/.test(c.path)), 'the option was never sent');
  assert.match(r.entry.rows.find((x) => x.object === 'option').outcome, /no longer the one planned/);
});

test('r3: the same add on a same-named UNMANAGED choice keeps the admin-delete wording (no false "never removes")', async () => {
  const w = giftTypeWorld();
  w.globals.msnfp_paymenttypecode.IsManaged = false;
  const dv = fakeSchemaDv({ data: w });
  const p = await plan(dv, job([ADD]));
  const lasting = p.severity.lines.filter((l) => l.startsWith('Lasting:'));
  assert.match(lasting[0], /only an admin delete can\.$/);
  assert.doesNotMatch(lasting[0], /never removes/);
});

// ---- review round 2 (11/30) ----

test('r2: a job that creates a table first re-rules the option right before its send: a swap during provisioning sends nothing to the choice', async () => {
  const dv = fakeSchemaDv({ data: giftTypeWorld() });
  const raw = job([ADD]);
  raw.objects.tables = [{ schema_name: 'sbrm_FuTest', display: 'FU Test', plural: 'FU Tests', description: 'Throwaway.', primary: { schema_name: 'sbrm_Name', display: 'Name' } }];
  raw.intent.objects.tables = 1;
  const p = await plan(dv, raw);
  assert.deepEqual(p.steps.map((s) => s.path).filter((x) => /Option/.test(x)), ['InsertOptionValue']);
  dv.provisionReads = 2;
  const file = path.join(HOME, 'plan-mixed.json');
  fs.writeFileSync(file, '{}');
  let swapped = false;
  const sleep = async () => { if (!swapped) { dv.data.globals.msnfp_paymenttypecode.MetadataId = '0b8e7f2a-0000-4000-8000-000000000005'; swapped = true; } };
  const r = await S.applySchema(p, { access: ACCESS, connect: () => dv, confirm: () => ({ approved: true }), sleep }, { id: '20261130-120400-eeeeeeee', file, fs });
  assert.ok(swapped, 'provisioning waited, so the swap happened after the approval');
  assert.ok(!dv.calls.some((c) => c.method !== 'GET' && /InsertOptionValue/.test(c.path)), 'the option was never sent');
  const row = r.entry.rows.find((x) => x.object === 'option');
  assert.match(row.outcome, /^failed: .*the choice is managed.*Nothing was written to it/);
});

test('r2: a label carrying the managed phrase on an unmanaged choice keeps the admin-delete wording', async () => {
  const dv = fakeSchemaDv({ data: giftTypeWorld() });
  const p = await plan(dv, job([{ target: { global: 'sbrm_regions' }, label: 'Other, a choice F&E shipped (managed)' }]));
  const lasting = p.severity.lines.filter((l) => l.startsWith('Lasting:'));
  assert.equal(lasting.length, 1);
  assert.match(lasting[0], /Undo cannot remove it; only an admin delete can\.$/);
});

test('r2: undo wording comes from the logged choice name, with no live read (a changed id or a failing read keeps it true)', async () => {
  const dv = fakeSchemaDv({ data: giftTypeWorld() });
  const p = await plan(dv, job([ADD]));
  const file = path.join(HOME, 'plan-undo2.json');
  fs.writeFileSync(file, '{}');
  const r = await S.applySchema(p, { access: ACCESS, connect: () => dv, confirm: () => ({ approved: true }), sleep: async () => {} }, { id: '20261130-120500-ffffffff', file, fs });
  assert.equal(r.outcome, 'applied');
  dv.data.globals.msnfp_paymenttypecode.MetadataId = '0b8e7f2a-0000-4000-8000-000000000006';
  dv.readErrorsOn = (p2) => (/GlobalOptionSetDefinitions/.test(p2) ? 'throttled' : null);
  const e = await refused(S.planSchemaRevert(dv, r.entry, { envs: ENVS, access: ACCESS, warnRows: 50, env: 'fedev' }));
  assert.equal(e.code, 'nothing_to_undo');
  assert.match(e.message, /stays; the toolkit never removes an option from that choice/);
  assert.doesNotMatch(e.message, /only an admin delete/);
});

test('r2: a read that fails after the approval says so (not "changed"), as a refusal, nothing sent', async () => {
  const dv = fakeSchemaDv({ data: giftTypeWorld() });
  const p = await plan(dv, job([ADD]));
  const file = path.join(HOME, 'plan-readfail.json');
  fs.writeFileSync(file, '{}');
  const confirm = () => { dv.readErrorsOn = (p2) => (/GlobalOptionSetDefinitions/.test(p2) ? 'throttled (429)' : null); return { approved: true }; };
  await assert.rejects(S.applySchema(p, { access: ACCESS, connect: () => dv, confirm, sleep: async () => {} }, { id: '20261130-120600-abababab', file, fs }), (e) => {
    assert.ok(e instanceof ApplyRefused, e.stack);
    assert.match(e.message, /could not be re-read after the approval/);
    assert.doesNotMatch(e.message, /changed while the approval was open/);
    return true;
  });
  assert.ok(!dv.calls.some((c) => c.method !== 'GET'), 'nothing sent');
});

test('r2: the post-approval and pre-send re-reads ask for strong consistency', async () => {
  const dv = fakeSchemaDv({ data: giftTypeWorld() });
  const p = await plan(dv, job([ADD]));
  const file = path.join(HOME, 'plan-strong.json');
  fs.writeFileSync(file, '{}');
  let mark = 0;
  const confirm = () => { mark = dv.calls.length; return { approved: true }; };
  await S.applySchema(p, { access: ACCESS, connect: () => dv, confirm, sleep: async () => {} }, { id: '20261130-120700-cdcdcdcd', file, fs });
  const after = dv.calls.slice(mark);
  const firstWrite = after.findIndex((c) => c.method !== 'GET');
  const reads = after.slice(0, firstWrite).filter((c) => c.method === 'GET' && /GlobalOptionSetDefinitions/.test(c.path));
  assert.ok(reads.length >= 2, `post-approval and pre-send reads (${reads.length})`);
  assert.ok(reads.every((c) => c.strong), 'every one is strong');
});

test('the metadata id is part of the match: a same-named managed choice with another id is still refused', async () => {
  const dv = fakeSchemaDv({ data: giftTypeWorld('0b8e7f2a-0000-4000-8000-000000000001') });
  const e = await refused(plan(dv, job([ADD])));
  assert.equal(e.code, 'not_permitted');
  assert.match(e.message, /the choice global:msnfp_paymenttypecode is managed \(shipped by someone else\); its options are not changed here/);
});

test('the name is part of the match: another managed global choice carrying the listed id is still refused', async () => {
  const w = giftTypeWorld('0b8e7f2a-0000-4000-8000-000000000003');
  w.globals.msnfp_paymenttypes.MetadataId = GIFT_TYPE_ID;
  const e = await refused(plan(fakeSchemaDv({ data: w }), job([{ target: { global: 'msnfp_paymenttypes' }, label: 'Card' }])));
  assert.equal(e.code, 'not_permitted');
  assert.match(e.message, /the choice global:msnfp_paymenttypes is managed/);
  const step = { name: 'x', method: 'POST', path: 'InsertOptionValue', headers: [], body: { SolutionUniqueName: 'SBRMAdHoc', OptionSetName: 'msnfp_paymenttypes', Value: 1, Label: L('Card') } };
  assert.match(S.stepRuleProblems(fakeSchemaDv({ data: w }), [step], 'SBRMAdHoc')[0], /the choice is managed/);
});

test('relabel, reorder and delete on the Gift type choice stay refused', async () => {
  const cases = [
    [{ action: 'update', target: { global: 'msnfp_paymenttypecode' }, value: 100000008, label: 'Qgiv Online' }, /not relabelled here/],
    [{ action: 'reorder', target: { global: 'msnfp_paymenttypecode' }, order: [100000008, 844060002, 100000009] }, /not reordered here/],
    [{ action: 'delete', target: { global: 'msnfp_paymenttypecode' }, value: 100000009 }, /not deleted here/],
  ];
  for (const [opt, why] of cases) {
    const e = await refused(plan(fakeSchemaDv({ data: giftTypeWorld() }), job([opt])));
    assert.equal(e.code, 'not_permitted', JSON.stringify(opt));
    assert.match(e.message, why);
  }
});

test('an add next to a refused edit in the same job: the whole job is refused', async () => {
  const e = await refused(plan(fakeSchemaDv({ data: giftTypeWorld() }), job([
    ADD, { action: 'update', target: { global: 'msnfp_paymenttypecode' }, value: 100000008, label: 'Q' },
  ])));
  assert.equal(e.code, 'not_permitted');
});

test('every other managed choice is still refused, global or local', async () => {
  for (const opt of [
    { target: { global: 'msnfp_paymenttypes' }, label: 'Card' },
    { target: { table: 'msnfp_transaction', column: 'msnfp_type' }, label: 'Pledge' },
  ]) {
    const e = await refused(plan(fakeSchemaDv({ data: giftTypeWorld() }), job([opt])));
    assert.equal(e.code, 'not_permitted');
    assert.match(e.message, /is managed/);
  }
});

test('apply-time rule check: only an add on the listed choice passes; an edit step or another choice does not', () => {
  const dv = fakeSchemaDv({ data: giftTypeWorld() });
  const step = (pathName, body) => ({ name: 'x', method: 'POST', path: pathName, headers: [], body: { SolutionUniqueName: 'SBRMAdHoc', ...body } });
  assert.deepEqual(S.stepRuleProblems(dv, [step('InsertOptionValue', { OptionSetName: 'msnfp_paymenttypecode', Value: 100000010, Label: L('Fundraise Up') })], 'SBRMAdHoc'), []);
  for (const [p, b] of [
    ['UpdateOptionValue', { OptionSetName: 'msnfp_paymenttypecode', Value: 100000008, Label: L('Q'), MergeLabels: true }],
    ['OrderOption', { OptionSetName: 'msnfp_paymenttypecode', Values: [100000008, 844060002, 100000009] }],
    ['DeleteOptionValue', { OptionSetName: 'msnfp_paymenttypecode', Value: 100000009 }],
    ['InsertOptionValue', { OptionSetName: 'msnfp_paymenttypes', Value: 100000010, Label: L('Card') }],
  ]) {
    const out = S.stepRuleProblems(dv, [step(p, b)], 'SBRMAdHoc');
    assert.equal(out.length, 1, `${p} ${b.OptionSetName}`);
    assert.match(out[0], /the choice is managed/);
  }
  // the same add, once the choice's id no longer matches (swapped since the plan), is refused at apply
  const swapped = fakeSchemaDv({ data: giftTypeWorld('0b8e7f2a-0000-4000-8000-000000000002') });
  assert.match(S.stepRuleProblems(swapped, [step('InsertOptionValue', { OptionSetName: 'msnfp_paymenttypecode', Value: 100000010, Label: L('Fundraise Up') })], 'SBRMAdHoc')[0], /the choice is managed/);
});

test('the exception list is frozen and holds exactly the Gift type choice', () => {
  assert.equal(S.MANAGED_OPTION_ADDS.length, 1);
  assert.deepEqual({ ...S.MANAGED_OPTION_ADDS[0] }, { global: 'msnfp_paymenttypecode', metadata_id: GIFT_TYPE_ID });
  assert.ok(Object.isFrozen(S.MANAGED_OPTION_ADDS) && Object.isFrozen(S.MANAGED_OPTION_ADDS[0]));
  assert.equal(S.managedAddAllowed({ global: 'msnfp_paymenttypecode' }, { managed: true, global: true, metadata_id: GIFT_TYPE_ID.toUpperCase() }), true);
  assert.equal(S.managedAddAllowed({ table: 'msnfp_transaction', column: 'msnfp_paymenttypecode' }, { managed: true, global: true, metadata_id: GIFT_TYPE_ID }), false);
  assert.equal(S.managedAddAllowed({ global: 'msnfp_paymenttypecode' }, { managed: false, global: true, metadata_id: GIFT_TYPE_ID }), false);
  assert.equal(S.managedAddAllowed({ global: 'msnfp_paymenttypecode' }, { managed: true, global: false, metadata_id: GIFT_TYPE_ID }), false);
});

void ApplyRefused;
