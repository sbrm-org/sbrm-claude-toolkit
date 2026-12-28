'use strict';
// App settings (kind "setting", 1.11.12, Dylan 10/18/26: "Lets build that into the toolkit"): change the
// current value of an environment variable, on a fake Dataverse (test/fake_setting.js). The case that asked
// for it: HGS sbrm_SharePointDocumentsEnable, set to "no" by a 12/4/2024 solution import, which silently
// stopped the guest "Create Documents folder" button for ~22 months. The module is called directly.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// Never touch the real store (CLAUDE.md trap), even though this file only plans and applies in-process.
const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sbrmdv-setting-'));
process.env.SBRM_DV_HOME = path.join(HOME, 'store');

const S = require('../lib/setting');
const { fakeSettingDv, IDS, ENVS, ACCESS } = require('./fake_setting');

const userOf = { admin: 'admin@example.org', dev: 'dev@example.org', writer: 'writer@example.org', reader: 'nobody@example.org' };
const dvAs = (who = 'admin', over = {}) => fakeSettingDv({ email: userOf[who], ...over });
const ctx = (over = {}) => ({ envs: ENVS, access: ACCESS, warnRows: 50, ...over });

function job(over = {}) {
  const setting = over.setting || 'sbrm_SharePointDocumentsEnable';
  const value = over.value === undefined ? 'yes' : over.value;
  return {
    contract: 'sbrm-dv-job/1', kind: 'setting', env: 'hgs', setting, value, source: 'claude-session',
    reason: 'Turn the HGS documents switch back on.', intent: { verb: 'set', setting, value }, ...over,
  };
}

function valid(raw) {
  const r = S.validateSettingJob(raw, { envs: ENVS });
  assert.deepEqual(r.errors, [], r.errors.join('\n'));
  return r.job;
}

async function refused(promise, re, code) {
  await assert.rejects(promise, (e) => {
    assert.equal(e.name, 'PlanRefused', e.stack);
    assert.match(e.message, re);
    if (code) assert.equal(e.code, code);
    return true;
  });
}

async function applyRefused(promise, re, code) {
  await assert.rejects(promise, (e) => {
    assert.equal(e.name, 'ApplyRefused', e.stack);
    assert.match(e.message, re);
    if (code) assert.equal(e.code, code);
    return true;
  });
}

const nonGets = (dv) => dv.calls.filter((c) => c.method !== 'GET');
const valueOf = (dv, id) => dv.data.environmentvariablevalues.find((r) => r.environmentvariablevalueid === id).value;

let fileN = 0;
async function applied(plan, dv, over = {}) {
  fileN += 1;
  const file = path.join(HOME, `plan-${fileN}.json`);
  fs.writeFileSync(file, '{}');
  const shown = [];
  const res = await S.applySetting({ ...plan, created: new Date().toISOString() }, {
    access: ACCESS, connect: () => dv, confirm: (x) => { shown.push(x); return { approved: true }; }, ...over,
  }, { id: `20261018-1200${String(fileN).padStart(2, '0')}-abcdef01`, file, fs });
  return { res, shown, fileGone: !fs.existsSync(file) };
}

// ---------- the job file ----------

test('validate: a good job passes; typos, missing pieces and intent mismatch are refused', () => {
  const j = valid(job());
  assert.equal(j.kind, 'setting');
  assert.equal(j.setting, 'sbrm_SharePointDocumentsEnable');
  assert.equal(j.value, 'yes');
  const cases = [
    [{ colour: 'red' }, /unknown top-level key "colour"/],
    [{ contract: 'x' }, /"contract" must be exactly/],
    [{ kind: 'component' }, /"kind" must be "setting"/],
    [{ env: 'nowhere' }, /"env" must be one of/],
    [{ setting: "x' or 1 eq 1", intent: { verb: 'set', setting: "x' or 1 eq 1", value: 'yes' } }, /"setting" must be the setting's schema name/],
    [{ setting: '' }, /"setting" must be the setting's schema name/],
    [{ value: 1, intent: { verb: 'set', setting: 'sbrm_SharePointDocumentsEnable', value: 1 } }, /"value" must be text/],
    [{ value: null, intent: { verb: 'set', setting: 'sbrm_SharePointDocumentsEnable', value: null } }, /"value" must be text/],
    [{ value: 'x'.repeat(2001), intent: { verb: 'set', setting: 'sbrm_SharePointDocumentsEnable', value: 'x'.repeat(2001) } }, /at most 2000 characters/],
    [{ source: '' }, /"source" is required/],
    [{ reason: 'two\nlines' }, /"reason" must be one line/],
    [{ intent: undefined }, /"intent" is required/],
    [{ intent: { verb: 'set', setting: 'sbrm_SharePointDocumentsEnable', value: 'no' } }, /intent does not match the job.*value differs from the one the file sets \(neither is shown here\)/],
    [{ intent: { verb: 'set', setting: 'sbrm_Other', value: 'yes' } }, /intent does not match the job.*setting says "sbrm_Other"/],
    [{ intent: { verb: 'clear', setting: 'sbrm_SharePointDocumentsEnable', value: 'yes' } }, /intent does not match the job.*verb says "clear"/],
    [{ intent: { verb: 'set', setting: 'sbrm_SharePointDocumentsEnable', value: 'yes', extra: 1 } }, /unknown key "extra"/],
  ];
  for (const [over, re] of cases) {
    const r = S.validateSettingJob({ ...job(), ...over }, { envs: ENVS });
    assert.ok(r.errors.some((e) => re.test(e)), `${JSON.stringify(over).slice(0, 80)}: ${r.errors.join(' | ')}`);
  }
});

// ---------- plan ----------

test('plan: reads only; shows before -> after, the flows that read the setting, and the solutions carrying its value', async () => {
  const dv = dvAs('admin');
  const plan = await S.planSetting(dv, valid(job()), ctx());
  assert.deepEqual(nonGets(dv), []);
  assert.equal(plan.kind, 'setting');
  assert.equal(plan.need, 'admin');
  assert.equal(plan.setting.value_id, IDS.docsVal);
  assert.equal(plan.setting.definition_id, IDS.docsDef);
  assert.equal(plan.setting.type_name, 'Yes/No');
  assert.equal(plan.before.value, 'no');
  assert.equal(plan.after.value, 'yes');
  assert.deepEqual(plan.flows.map((f) => [f.name, f.on]), [['Guest > Integrate Documents', true]]);
  assert.deepEqual(plan.solutions.map((s) => s.uniquename).sort(), ['CMUpdates202411', 'airSlateForms']);
  const text = S.settingSummary(plan);
  assert.match(text, /Set 'SharePoint Documents - Enable' \(sbrm_SharePointDocumentsEnable\) in the HGS App: no -> yes/);
  assert.match(text, /Flows that read it: Guest > Integrate Documents \(on\)/);
  assert.match(text, /airSlateForms, CMUpdates202411/);
  assert.match(text, /importing one of them again can set it back/);
  // A live flow reads it, so the change is not fully undoable: the flow acts on the new value at once.
  assert.ok(plan.severity.irreversible.some((x) => /Guest > Integrate Documents/.test(x)), JSON.stringify(plan.severity));
  assert.match(S.settingDetail(plan, { id: 'x' }), /Value row: 338b0829-f5e1-ec11-bb3d-000d3a31a448/);
});

test('plan: a setting no flow reads carries no warning, and says canvas apps and plug-ins were not checked', async () => {
  const dv = dvAs('admin');
  const plan = await S.planSetting(dv, valid(job({ setting: 'sbrm_SiteUrl', value: 'https://example.invalid/sites/b' })), ctx());
  assert.deepEqual(plan.flows, []);
  assert.deepEqual(plan.severity.lines, []);
  assert.match(S.settingSummary(plan), /No cloud flow names it \(canvas apps and plug-ins are not checked\)/);
});

test('plan: a flow that is off and reads it is named, but warns nothing (it acts on nothing until turned on)', async () => {
  const dv = dvAs('admin');
  const plan = await S.planSetting(dv, valid(job({ setting: 'sbrm_NotificationsEnable', value: 'no' })), ctx());
  assert.deepEqual(plan.flows.map((f) => [f.name, f.on]), [['Old Notifications', false]]);
  assert.deepEqual(plan.severity.irreversible, []);
});

test('plan: admin only; develop, write and read are refused', async () => {
  for (const who of ['dev', 'writer', 'reader']) {
    await refused(S.planSetting(dvAs(who), valid(job()), ctx()), /changing an app setting takes admin access in the HGS App/, who === 'reader' ? 'access_read' : 'not_permitted');
  }
});

test('plan: an unknown setting, a secret, a data source, a missing value row, a managed value row or two value rows are refused', async () => {
  const cases = [
    [{ setting: 'sbrm_Nope', value: 'x' }, /there is no setting "sbrm_Nope" in the HGS App/, 'invalid_job'],
    [{ setting: 'sbrm_ApiKey', value: 'x' }, /'API Key' is a Secret setting.*maker portal/, 'not_permitted'],
    [{ setting: 'sbrm_DocsLibrary', value: 'x' }, /'Documents Library' is a Data source setting.*maker portal/, 'not_permitted'],
    [{ setting: 'sbrm_EmailEnable', value: 'yes' }, /'Email - Enable' has no current value \(it uses its default, "no"\).*maker portal/, 'invalid_job'],
    [{ setting: 'msdyn_SLAWebClientDeprecationAcknowledge', value: '1' }, /current value of 'SLA Acknowledge' is managed/, 'not_permitted'],
    [{ setting: 'sbrm_Twice', value: 'c' }, /'Twice' has 2 current values/, 'invalid_job'],
  ];
  for (const [over, re, code] of cases) {
    const j = job({ ...over, intent: { verb: 'set', setting: over.setting, value: over.value } });
    await refused(S.planSetting(dvAs('admin'), valid(j), ctx()), re, code);
  }
});

test('plan: the value must fit the setting\'s type', async () => {
  const bad = [
    ['sbrm_SharePointDocumentsEnable', 'true', /a Yes\/No setting takes "yes" or "no"/],
    ['sbrm_SharePointDocumentsEnable', 'Yes', /a Yes\/No setting takes "yes" or "no"/],
    ['sbrm_BatchSize', 'ten', /a Number setting takes a number/],
    ['sbrm_BatchSize', '', /a Number setting takes a number/],
    ['sbrm_RoutingRules', '{a:1}', /a JSON setting takes valid JSON/],
  ];
  for (const [setting, value, re] of bad) {
    await refused(S.planSetting(dvAs('admin'), valid(job({ setting, value, intent: { verb: 'set', setting, value } })), ctx()), re, 'invalid_job');
  }
  for (const [setting, value] of [['sbrm_BatchSize', '40'], ['sbrm_BatchSize', '-2.5'], ['sbrm_RoutingRules', '{"a":2}'], ['sbrm_SiteUrl', '']]) {
    const plan = await S.planSetting(dvAs('admin'), valid(job({ setting, value, intent: { verb: 'set', setting, value } })), ctx());
    assert.equal(plan.after.value, value);
  }
});

test('plan: the value it already has is refused (nothing to change)', async () => {
  await refused(S.planSetting(dvAs('admin'), valid(job({ value: 'no', intent: { verb: 'set', setting: 'sbrm_SharePointDocumentsEnable', value: 'no' } })), ctx()), /already "no"/, 'every_row_refused');
});

// ---------- apply ----------

test('apply: one version-tagged PATCH of the value, read back, logged with before and after', async () => {
  const dv = dvAs('admin');
  const plan = await S.planSetting(dv, valid(job()), ctx());
  const { res, shown, fileGone } = await applied(plan, dv);
  assert.equal(res.outcome, 'applied', JSON.stringify(res.rows));
  assert.equal(valueOf(dv, IDS.docsVal), 'yes');
  const writes = nonGets(dv);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].method, 'PATCH');
  assert.equal(writes[0].path, `environmentvariablevalues(${IDS.docsVal})`);
  assert.deepEqual(writes[0].body, { value: 'yes' });
  assert.match(writes[0].etag, /^W\/"/);
  assert.equal(shown.length, 1);
  assert.match(shown[0].summaryText, /no -> yes/);
  assert.match(shown[0].title, /approve this setting change in the HGS App/);
  assert.ok(fileGone);
  const e = res.entry;
  assert.equal(e.mode, 'setting');
  assert.equal(e.action, 'set');
  assert.equal(e.table, 'environmentvariablevalues');
  assert.equal(e.outcome, 'applied');
  assert.equal(e.rows[0].id, IDS.docsVal);
  assert.equal(e.rows[0].name, 'sbrm_SharePointDocumentsEnable');
  assert.deepEqual(e.rows[0].before, { value: 'no' });
  assert.deepEqual(e.rows[0].after, { value: 'yes' });
  assert.deepEqual(e.rows[0].changes, [{ label: 'value', old_text: 'no', new_text: 'yes' }]);
});

test('apply: cancelled writes nothing and keeps the plan', async () => {
  const dv = dvAs('admin');
  const plan = await S.planSetting(dv, valid(job()), ctx());
  const { res, fileGone } = await applied(plan, dv, { confirm: () => ({ approved: false }) });
  assert.equal(res.outcome, 'cancelled');
  assert.deepEqual(nonGets(dv), []);
  assert.equal(valueOf(dv, IDS.docsVal), 'no');
  assert.ok(!fileGone);
});

test('apply: a value changed since the plan is refused, nothing written', async () => {
  const dv = dvAs('admin');
  const plan = await S.planSetting(dv, valid(job()), ctx());
  dv.touch('environmentvariablevalues', IDS.docsVal, { value: 'yes' });
  await applyRefused(applied(plan, dv), /has changed since the plan \(now "yes", the plan read "no"\)/, 'snapshot_moved');
  assert.deepEqual(nonGets(dv), []);
});

test('apply: the setting\'s type changed since the plan is refused', async () => {
  const dv = dvAs('admin');
  const plan = await S.planSetting(dv, valid(job()), ctx());
  dv.touch('environmentvariabledefinitions', IDS.docsDef, { type: 100000000 });
  await applyRefused(applied(plan, dv), /changed since the plan/, 'snapshot_moved');
  assert.deepEqual(nonGets(dv), []);
});

test('apply: another person, or access lowered since the plan, is refused', async () => {
  const dv = dvAs('admin');
  const plan = await S.planSetting(dv, valid(job()), ctx());
  await applyRefused(applied(plan, dvAs('dev', { d: dv.data, userId: '12121212-1212-1212-1212-121212121212', fullname: 'Dana Martin' })), /this plan was made by Test Admin/, 'different_person');
  await applyRefused(applied(plan, dv, { access: { people: { 'admin@example.org': { envs: { hgs: 'develop' } } } } }), /takes admin access/, 'access_revoked');
  assert.deepEqual(nonGets(dv), []);
});

test('apply: a flow that reads it turned on since the plan makes the change more serious, so it is refused', async () => {
  const dv = dvAs('admin');
  const plan = await S.planSetting(dv, valid(job({ setting: 'sbrm_NotificationsEnable', value: 'no' })), ctx());
  assert.deepEqual(plan.severity.irreversible, []);
  dv.touch('workflows', IDS.offFlow, { statecode: 1 });
  await applyRefused(applied(plan, dv), /more serious than when it was planned/, 'severity_grew');
  assert.deepEqual(nonGets(dv), []);
});

test('apply: a plan file edited to write something else is refused', async () => {
  const dv = dvAs('admin');
  const plan = await S.planSetting(dv, valid(job()), ctx());
  const tampered = [
    { setting: { ...plan.setting, value_id: 'not-a-guid' } },
    { after: { value: 'x'.repeat(2001) } },
    { after: { value: 42 } },
    { mode: 'delete' },
  ];
  for (const over of tampered) {
    await applyRefused(applied({ ...plan, ...over }, dv), /changed after it was made/, 'plan_tampered');
  }
  // The value is checked against the LIVE type again, so a hand-edited value of the wrong type cannot pass.
  await applyRefused(applied({ ...plan, after: { value: 'maybe' } }, dv), /a Yes\/No setting takes "yes" or "no"/, 'invalid_job');
  assert.deepEqual(nonGets(dv), []);
});

test('apply: a value the platform did not keep is "applied with problems"', async () => {
  const dv = dvAs('admin');
  dv.readBackDrops = true;
  const plan = await S.planSetting(dv, valid(job()), ctx());
  const { res } = await applied(plan, dv);
  assert.equal(res.outcome, 'applied with problems');
  assert.match(res.rows[0].outcome, /read-back mismatch: the value read back is not the one written \(neither is shown here\)/);
  assert.equal(res.rows[0].after.value, '(not shown: the value read back is not the one written)');
});

test('apply: a plan more than 24 hours old is refused', async () => {
  const dv = dvAs('admin');
  const plan = await S.planSetting(dv, valid(job()), ctx());
  await assert.rejects(S.applySetting({ ...plan, created: new Date(Date.now() - 25 * 3600 * 1000).toISOString() }, {
    access: ACCESS, connect: () => dv, confirm: () => ({ approved: true }),
  }, { id: 'x', file: path.join(HOME, 'nofile.json'), fs }), /more than 24 hours old/);
});

// ---------- revert ----------

async function appliedEntry(dv, plan) {
  const { res } = await applied(plan, dv);
  assert.equal(res.outcome, 'applied', JSON.stringify(res.rows));
  return JSON.parse(JSON.stringify({ ...res.entry, plan_id: '20261018-120000-abcdef01' })); // as read back from the Write Log
}

test('revert: sets the logged value back, only while the setting still holds what was written', async () => {
  const dv = dvAs('admin');
  const entry = await appliedEntry(dv, await S.planSetting(dv, valid(job()), ctx()));
  const rp = await S.planSettingRevert(dv, entry, ctx());
  assert.equal(rp.before.value, 'yes');
  assert.equal(rp.after.value, 'no');
  assert.equal(rp.reverts_plan_id, '20261018-120000-abcdef01');
  assert.match(S.settingSummary(rp), /yes -> no/);
  const { res } = await applied(rp, dv);
  assert.equal(res.outcome, 'applied');
  assert.equal(valueOf(dv, IDS.docsVal), 'no');
  assert.equal(res.entry.reverts_plan_id, '20261018-120000-abcdef01');

  const moved = dvAs('admin');
  const e2 = await appliedEntry(moved, await S.planSetting(moved, valid(job()), ctx()));
  moved.touch('environmentvariablevalues', IDS.docsVal, { value: 'no' });
  await refused(S.planSettingRevert(moved, e2, ctx()), /changed since plan .* a revert would overwrite someone's later change/, 'snapshot_moved');
});

test('revert: refuses an entry of another kind, a cancelled one, a damaged one, or one from another environment', async () => {
  const dv = dvAs('admin');
  const entry = await appliedEntry(dv, await S.planSetting(dv, valid(job()), ctx()));
  await refused(S.planSettingRevert(dv, { ...entry, mode: 'component' }, ctx()), /not an app setting change/, 'nothing_to_undo');
  await refused(S.planSettingRevert(dv, { ...entry, outcome: 'cancelled' }, ctx()), /nothing to undo/, 'nothing_to_undo');
  await refused(S.planSettingRevert(dv, { ...entry, rows: [{ ...entry.rows[0], outcome: 'failed: x' }] }, ctx()), /did not land/, 'nothing_to_undo');
  await refused(S.planSettingRevert(dv, { ...entry, rows: [{ ...entry.rows[0], name: "x' or 1 eq 1" }] }, ctx()), /no valid setting name/, 'invalid_job');
  await refused(S.planSettingRevert(dv, { ...entry, env: 'nowhere' }, ctx()), /names an environment the toolkit does not know/, 'invalid_job');
  await refused(S.planSettingRevert(dv, { ...entry, env: 'recovery' }, ctx()), /was made in the Recovery App/, 'invalid_job');
});

// Pool #6j7qf52xrXPQ95mJ (12/12/26): the fiscal-year lock's rule is tested inside lib/closedyear.js, but nothing failed
// if the setting kind stopped CALLING it. FY26 was locked live 12/3/26, so these wiring tests hold the setting kind to
// the rule at plan AND at apply: only a fresh exact-instant lock or a clean one-year reopen is written.
const LOCK_DEF = 'a0000000-0000-0000-0000-0000000000f1';
const LOCK_VAL = 'b0000000-0000-0000-0000-0000000000f1';
const OPEN26 = '{"closed_through": "2025-09-30", "locked_on": {}}';
function withLock(value = OPEN26) {
  const dv = dvAs();
  dv.data.environmentvariabledefinitions.push({ environmentvariabledefinitionid: LOCK_DEF, schemaname: 'sbrm_ClosedFiscalYears', displayname: 'Closed Fiscal Years', type: 100000003, defaultvalue: null, ismanaged: false, statecode: 0 });
  dv.data.environmentvariablevalues.push({ environmentvariablevalueid: LOCK_VAL, _environmentvariabledefinitionid_value: LOCK_DEF, value, ismanaged: false, statecode: 0 });
  return dv;
}
const lockJob = (value) => valid(job({ setting: 'sbrm_ClosedFiscalYears', value, reason: 'Declare FY26 closed.' }));
const instantNow = () => `${new Date().toISOString().slice(0, 19)}Z`;
const lockFY26 = (at) => `{"closed_through": "2026-09-30", "locked_on": {"FY26": "${at}"}}`;

test('the fiscal-year lock: plan writes only a fresh exact-instant lock or a clean reopen', async () => {
  await refused(S.planSetting(withLock(), lockJob(lockFY26('2026-12-14')), ctx()), /records the exact moment it is declared/, 'invalid_job');
  await refused(S.planSetting(withLock(), lockJob(lockFY26('2026-12-01T10:00:00Z')), ctx()), /is not now/, 'invalid_job');
  const locked = lockFY26('2026-12-03T19:12:00Z');
  await refused(S.planSetting(withLock(locked), lockJob(lockFY26('2026-12-03T19:13:00Z')), ctx()), /lock history \(locked_on\) is never edited/, 'invalid_job');
  const dv = withLock();
  const plan = await S.planSetting(dv, lockJob(lockFY26(instantNow())), ctx());
  assert.deepEqual(nonGets(dv), [], 'a plan reads only');
  const reopen = await S.planSetting(withLock(locked), lockJob(OPEN26), ctx());
  assert.equal(reopen.after.value, OPEN26);
  assert.ok(plan.after.value.includes('"FY26"'));
});

test('the fiscal-year lock: apply checks the rule again (a lock gone stale, or a plan carrying a typed date, writes nothing)', async () => {
  let dv = withLock();
  let plan = await S.planSetting(dv, lockJob(lockFY26(instantNow())), ctx());
  await applyRefused(applied(plan, dv, { now: new Date(Date.now() + 2 * 60 * 60 * 1000) }), /is not now.*Nothing was written/, 'invalid_job');
  assert.deepEqual(nonGets(dv), []);
  assert.equal(valueOf(dv, LOCK_VAL), OPEN26);
  dv = withLock();
  plan = await S.planSetting(dv, lockJob(lockFY26(instantNow())), ctx());
  await applyRefused(applied({ ...plan, after: { ...plan.after, value: lockFY26('2026-12-14') } }, dv), /records the exact moment it is declared.*Nothing was written/, 'invalid_job');
  assert.deepEqual(nonGets(dv), []);
  // The fresh lock and the clean reopen are written.
  dv = withLock();
  const at = instantNow();
  plan = await S.planSetting(dv, lockJob(lockFY26(at)), ctx());
  const { res } = await applied(plan, dv);
  assert.equal(res.outcome, 'applied');
  assert.equal(valueOf(dv, LOCK_VAL), lockFY26(at));
  const reopenDv = withLock(lockFY26(at));
  const { res: back } = await applied(await S.planSetting(reopenDv, lockJob(OPEN26), ctx()), reopenDv);
  assert.equal(back.outcome, 'applied');
  assert.equal(valueOf(reopenDv, LOCK_VAL), OPEN26);
});

// ---- 1.11.55 (the 12/15/26 pool) ----

// Pool #Ljg7PvQG57wp5cCF (2): a setting whose write was answered but whose read-back threw was logged "failed", and its undo
// said it "did not land".
test('a setting change that went through but could not be read back is never called failed, or "did not land" by its undo', async () => {
  const { readsFailAfter, READ_BACK_FAILED } = require('./reads_fail_after');
  const dv = dvAs();
  const plan = await S.planSetting(dv, valid(job()), ctx());
  readsFailAfter(dv, 'update');
  const { res } = await applied(plan, dv);
  assert.equal(res.outcome, 'applied with problems');
  assert.match(res.entry.rows[0].outcome, READ_BACK_FAILED);
  const entry = JSON.parse(JSON.stringify({ ...res.entry, plan_id: '20261018-120000-abcdef01' }));
  await assert.rejects(S.planSettingRevert(dvAs(), entry, ctx()), (e) => e.code === 'nothing_to_undo' && /went through but could not be read back/.test(e.message) && !/did not land/.test(e.message));
});

test('a setting change that was refused is still logged failed', async () => {
  const dv = dvAs();
  const plan = await S.planSetting(dv, valid(job()), ctx());
  dv.update = () => { throw new Error('denied'); };
  const { res } = await applied(plan, dv);
  assert.match(res.entry.rows[0].outcome, /^failed: denied/);
});

// ---- 1.11.58 (the Key Vault card #6hhgrG96Mm4PpFRJ; design vault_move_toolkit\DESIGN_v2_fable.md s1.2) ----

// A plain Text setting that holds a secret (one held a live client secret in its default, 12/21/26) was READ by every plan and its default printed in the "no current value" refusal, which is recorded as
// an event. Now its name alone refuses it, before its default or value is ever selected.
const { CANARY } = require('./fake_setting');
const canaryIn = (x) => Object.values(CANARY).some((c) => JSON.stringify(x === undefined ? null : x).includes(c));

test('a secret-named plain setting is refused by its name, before its default or value is read', async () => {
  for (const [setting, display] of [['sbrm_SecretId', 'SecretId'], ['sbrm_VendorThing', 'Vendor API Key']]) {
    const dv = dvAs();
    const j = job({ setting, value: 'x', intent: { verb: 'set', setting, value: 'x' } });
    await assert.rejects(S.planSetting(dv, valid(j), ctx()), (e) => {
      assert.equal(e.name, 'PlanRefused', e.stack);
      assert.equal(e.code, 'not_permitted');
      assert.match(e.message, new RegExp(`'${display}' looks like it holds a secret in a plain Text setting, so its value is never shown or logged here`));
      assert.ok(!canaryIn(e.message), 'the refusal carries the secret');
      return true;
    });
    assert.ok(!canaryIn(dv.calls), 'a request carries the secret');
    assert.deepEqual(nonGets(dv), []);
  }
});

test('an ordinary setting still shows its default (the name rule does not reach it)', async () => {
  const dv = dvAs();
  await refused(S.planSetting(dv, valid(job({ setting: 'sbrm_EmailEnable', value: 'yes', intent: { verb: 'set', setting: 'sbrm_EmailEnable', value: 'yes' } })), ctx()), /it uses its default, "no"/, 'invalid_job');
});

test('apply: a setting renamed to look like a secret since the plan is refused, its default never read, nothing written', async () => {
  const dv = dvAs();
  const j = job({ setting: 'sbrm_SiteUrl', value: 'https://example.invalid/sites/b', intent: { verb: 'set', setting: 'sbrm_SiteUrl', value: 'https://example.invalid/sites/b' } });
  const plan = await S.planSetting(dv, valid(j), ctx());
  dv.touch('environmentvariabledefinitions', IDS.textDef, { displayname: 'Site Access Token' });
  const calls0 = dv.calls.length;
  await applyRefused(applied(plan, dv).then((x) => x.res), /'Site URL' looks like it holds a secret in a plain Text setting.*Nothing was written/, 'not_permitted');
  assert.deepEqual(nonGets(dv), []);
  assert.ok(dv.calls.slice(calls0).every((c) => !/defaultvalue/.test(c.path)), 'apply selected a default');
});

// ---- Codex review round 1 (12/21 evening) ----
test('R1-4: apply checks a value row belongs to the cleared setting BEFORE it reads the value (an edited plan)', async () => {
  const dv = dvAs();
  const j = job({ setting: 'sbrm_SiteUrl', value: 'https://example.invalid/sites/b', intent: { verb: 'set', setting: 'sbrm_SiteUrl', value: 'https://example.invalid/sites/b' } });
  const plan = await S.planSetting(dv, valid(j), ctx());
  const edited = { ...plan, setting: { ...plan.setting, value_id: IDS.plainKeyVal } };
  await applyRefused(applied(edited, dv).then((x) => x.res), /gone or moved since the plan/, 'snapshot_moved');
  assert.deepEqual(nonGets(dv), []);
});

test('R1-5: an intent that disagrees on a secret-named setting never echoes either value', () => {
  const r = S.validateSettingJob(job({ setting: 'sbrm_SecretId', value: CANARY.def, intent: { verb: 'set', setting: 'sbrm_SecretId', value: 'different' } }), { envs: ENVS });
  assert.equal(r.errors.length, 1);
  assert.ok(!canaryIn(r.errors), r.errors[0]);
  assert.match(r.errors[0], /value differs/);
});

// ---- Codex review round 2 (12/21 evening) ----
test('R2-1: an intent mismatch never echoes either value (a display-name-only secret is not known at validation)', () => {
  const r = S.validateSettingJob(job({ setting: 'sbrm_VendorThing', value: CANARY.def, intent: { verb: 'set', setting: 'sbrm_VendorThing', value: 'other' } }), { envs: ENVS });
  assert.equal(r.errors.length, 1);
  assert.ok(!canaryIn(r.errors) && !r.errors[0].includes('other'), r.errors[0]);
});

test('R2-2: a setting renamed like a secret after the approval: the recovery read records no value', async () => {
  const { data: mk } = require('./fake_setting');
  const d = mk();
  const dv = fakeSettingDv({ email: userOf.admin, d });
  const j = job({ setting: 'sbrm_SiteUrl', value: 'https://example.invalid/sites/b', intent: { verb: 'set', setting: 'sbrm_SiteUrl', value: 'https://example.invalid/sites/b' } });
  const plan = await S.planSetting(dv, valid(j), ctx());
  const def = d.environmentvariabledefinitions.find((r) => r.schemaname === 'sbrm_SiteUrl');
  const val = d.environmentvariablevalues.find((r) => r._environmentvariabledefinitionid_value === def.environmentvariabledefinitionid);
  const { DataverseError } = require('../lib/cli');
  const { res } = await applied(plan, dv, { confirm: () => {
    def.displayname = 'Vendor API Key'; val.value = CANARY.val;
    dv.update = () => { throw new DataverseError('version mismatch', { code: '0x80060882' }); };
    return { approved: true };
  } });
  assert.notEqual(res.entry.rows[0].outcome, 'written');
  assert.ok(!canaryIn(res.entry), JSON.stringify(res.entry.rows[0]));
});

test('R2-2b: renamed like a secret after the approval and the write lands: the log holds the value WRITTEN, never one read live', async () => {
  const { data: mk } = require('./fake_setting');
  const d = mk();
  const dv = fakeSettingDv({ email: userOf.admin, d });
  const j = job({ setting: 'sbrm_SiteUrl', value: 'https://example.invalid/sites/b', intent: { verb: 'set', setting: 'sbrm_SiteUrl', value: 'https://example.invalid/sites/b' } });
  const plan = await S.planSetting(dv, valid(j), ctx());
  const def = d.environmentvariabledefinitions.find((r) => r.schemaname === 'sbrm_SiteUrl');
  const { res } = await applied(plan, dv, { confirm: () => { def.displayname = 'Vendor API Key'; return { approved: true }; } });
  assert.equal(res.entry.rows[0].outcome, 'written');
  assert.equal(res.entry.rows[0].after.value, 'https://example.invalid/sites/b');
});

// ---- Codex review round 3 (12/21 evening) ----
test('R3-1: a value row moved to a secret setting during the approval is not read back', async () => {
  const { data: mk } = require('./fake_setting');
  const d = mk();
  const dv = fakeSettingDv({ email: userOf.admin, d });
  const j = job({ setting: 'sbrm_SiteUrl', value: 'https://example.invalid/sites/b', intent: { verb: 'set', setting: 'sbrm_SiteUrl', value: 'https://example.invalid/sites/b' } });
  const plan = await S.planSetting(dv, valid(j), ctx());
  const def = d.environmentvariabledefinitions.find((r) => r.schemaname === 'sbrm_SiteUrl');
  const val = d.environmentvariablevalues.find((r) => r._environmentvariabledefinitionid_value === def.environmentvariabledefinitionid);
  const { DataverseError } = require('../lib/cli');
  const realUpdate = dv.update;
  for (const fail of [true, false]) {
    const before = val.value;
    val._environmentvariabledefinitionid_value = def.environmentvariabledefinitionid;
    const { res } = await applied(plan, dv, { confirm: () => {
      val._environmentvariabledefinitionid_value = IDS.plainSecretDef; val.value = CANARY.val;
      if (fail) dv.update = () => { throw new DataverseError('version mismatch', { code: '0x80060882' }); };
      return { approved: true };
    } });
    assert.ok(!canaryIn(res.entry), JSON.stringify(res.entry.rows[0]));
    if (fail) assert.equal(res.entry.rows[0].after, null);
    else {
      assert.match(res.entry.rows[0].outcome, /^read-back mismatch: the value read back is not the one written/);
      assert.equal(res.entry.rows[0].after.value, '(not shown: the value read back is not the one written)');
    }
    val.value = before; val._environmentvariabledefinitionid_value = def.environmentvariabledefinitionid; dv.update = realUpdate;
  }
});

test('R4 kill: a row that moves between the owner read and the value read is not logged as written', async () => {
  const { data: mk } = require('./fake_setting');
  const d = mk();
  const dv = fakeSettingDv({ email: userOf.admin, d });
  const j = job({ setting: 'sbrm_SiteUrl', value: 'https://example.invalid/sites/b', intent: { verb: 'set', setting: 'sbrm_SiteUrl', value: 'https://example.invalid/sites/b' } });
  const plan = await S.planSetting(dv, valid(j), ctx());
  const def = d.environmentvariabledefinitions.find((r) => r.schemaname === 'sbrm_SiteUrl');
  const val = d.environmentvariablevalues.find((r) => r._environmentvariabledefinitionid_value === def.environmentvariabledefinitionid);
  const realGet = dv.get.bind(dv);
  let armed = false;
  dv.get = (p, o) => {
    const out = realGet(p, o);
    if (armed && /environmentvariablevalues\(.*\$select=_environmentvariabledefinitionid_value$/.test(p)) { val._environmentvariabledefinitionid_value = '99999999-0000-0000-0000-000000000000'; armed = false; }
    return out;
  };
  const { res } = await applied(plan, dv, { confirm: () => { armed = true; return { approved: true }; } });
  assert.match(res.entry.rows[0].outcome, /^read-back mismatch/);
});

// ---- final review round (confined Claude reviewer, 12/21) ----
test('F1: a change whose read-back differed is not auto-undone, and the refusal says why', async () => {
  const dv = dvAs('admin');
  dv.readBackDrops = true;
  const plan = await S.planSetting(dv, valid(job()), ctx());
  const { res } = await applied(plan, dv);
  await assert.rejects(S.planSettingRevert(dv, res.entry, ctx()), /read back differently from what was written, so nothing is undone from it/);
});

test('F2: a timed-out write is re-read: landed = "written" with the value written, else failed; no live value logged', async () => {
  const { DataverseError } = require('../lib/cli');
  for (const lands of [true, false]) {
    const dv = dvAs('admin');
    const plan = await S.planSetting(dv, valid(job()), ctx());
    const realUpdate = dv.update.bind(dv);
    dv.update = (...a) => { if (lands) realUpdate(...a); throw new DataverseError('non-JSON response to PATCH: errorType=TaskCanceledException'); };
    const { res } = await applied(plan, dv);
    const row = res.entry.rows[0];
    if (lands) { assert.match(row.outcome, /^written/); assert.equal(row.after.value, plan.after.value); }
    else { assert.match(row.outcome, /^failed: .*timed out.*does not hold the value written\. It may still land/); assert.equal(row.after, null); }
  }
});

test('a setting change whose answer is lost to a dropped connection is read again; not there yet = may still land', async () => {
  const { DataverseError } = require('../lib/cli');
  const lost = async (lands) => {
    const dv = dvAs();
    const plan = await S.planSetting(dv, valid(job()), ctx());
    const real = dv.update;
    dv.update = (...a) => { if (lands) real(...a); throw new DataverseError('PATCH failed (exit 1): connection reset', { lost: true }); };
    return (await applied(plan, dv)).res;
  };
  assert.equal((await lost(true)).outcome, 'applied');
  assert.match((await lost(false)).entry.rows[0].outcome, /^failed: no answer came back for the request and the setting does not hold the value written\. It may still land/);
});

// ---- 1.11.61 review round 5 ----
test('a lost setting change that cannot be read again is NOT KNOWN, and its undo says so', async () => {
  const { DataverseError } = require('../lib/cli');
  const dv = dvAs();
  const plan = await S.planSetting(dv, valid(job()), ctx());
  const get = dv.get;
  const real = dv.update;
  dv.update = (...a) => { real(...a); dv.get = () => { throw new Error('offline'); }; throw new DataverseError('PATCH failed (exit 1): connection reset', { lost: true }); };
  const { res } = await applied(plan, dv);
  dv.get = get;
  assert.match(res.entry.rows[0].outcome, /^failed: no answer came back for the request and the setting could not be read again, so it is NOT KNOWN whether the change landed/);
  await refused(S.planSettingRevert(dv, res.entry, ctx()), /not known whether that change landed/, 'nothing_to_undo');
});
