'use strict';
// A plan file that cannot be removed after a successful write must never hide the write from the Write Log
// (1.11.51 C1 review F1, pool card #6j7vQgw2p7j4VHJr). Every apply path removed its plan file with
// fs.rmSync(file, { force: true }) outside the write's try/catch; force silences ENOENT only, so an EACCES/EPERM
// there threw AFTER the write: the caller never got the entry, no Write Log row was written and the CLI printed
// "Nothing was written". Now one helper, store.spendPlanFile, swallows and NOTES the failure, and the result
// carries the note as plan_left.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sbrmdv-planrm-'));
process.env.SBRM_DV_HOME = path.join(HOME, 'store');

const { spendPlanFile, savePlan } = require('../lib/store');
const { validateJob } = require('../lib/contract');
const { planJob } = require('../lib/resolve');
const { applyPlan } = require('../lib/apply');
const { readEntries } = require('../lib/log');
const { fakeDv, IDS, ENVS, ACCESS } = require('./fake');
const S = require('../lib/setting');
const FS = require('./fake_setting');

// A filesystem whose removal fails the way a locked or read-only plans folder does; everything else is real.
function lockedFs(code = 'EACCES') {
  const calls = [];
  const f = Object.create(fs);
  f.rmSync = (p) => { calls.push(p); throw Object.assign(new Error(`${code}: operation not permitted, unlink '${p}'`), { code }); };
  f.calls = calls;
  return f;
}

test('spendPlanFile: removes the file and returns null', () => {
  const file = path.join(HOME, 'ok.json');
  fs.writeFileSync(file, '{}');
  assert.equal(spendPlanFile(file, fs), null);
  assert.equal(fs.existsSync(file), false);
  assert.equal(spendPlanFile(file, fs), null, 'an already-gone file is not a failure (force)');
});

test('spendPlanFile: a removal that throws (EACCES, EPERM) never throws; it returns a note naming the file', () => {
  for (const code of ['EACCES', 'EPERM', 'EBUSY']) {
    const f = lockedFs(code);
    let note;
    assert.doesNotThrow(() => { note = spendPlanFile('/x/plans/20261212-120000-abcdef01.json', f); });
    assert.equal(f.calls.length, 1);
    assert.match(note, new RegExp(code));
    assert.match(note, /20261212-120000-abcdef01\.json/);
    // 1.11.53 C1 review F1-2: the note is built before the log is written and whatever the outcome, so it must not
    // claim the change was written or logged; the result above it says what happened.
    assert.doesNotMatch(note, /written|logged/);
    assert.match(note, /this apply has already run/i);
    assert.match(note, /do not apply it again/i);
  }
});

test('rows apply: removal fails AFTER the write -> the entry is still returned AND logged (locally and in Dataverse)', () => {
  const dv = fakeDv();
  const res0 = validateJob({
    contract: 'sbrm-dv-job/1', kind: 'rows', env: 'donorapp', table: 'contacts', source: 'test', reason: 'Test.', mode: 'update',
    intent: { verb: 'update', count: 1, table: 'contacts', fields: ['address1_city'] },
    rows: [{ name: 'Bob Sample', id: IDS.bob, body: { address1_city: 'Santa Barbara' } }],
  }, { envs: ENVS });
  assert.deepEqual(res0.errors, []);
  const { id, file } = savePlan(planJob(dv, res0.job, { envs: ENVS, access: ACCESS }));
  const locked = lockedFs();
  let res;
  assert.doesNotThrow(() => { res = applyPlan(id, { access: ACCESS, connect: () => dv, confirm: () => ({ approved: true }), fs: locked }); });
  assert.equal(res.outcome, 'applied');
  assert.equal(res.written, 1);
  assert.equal(dv.data.contacts[IDS.bob].address1_city, 'Santa Barbara');
  assert.deepEqual(locked.calls, [file], 'the removal was attempted on this plan\'s file');
  assert.equal(res.logged.rowOk, true, 'the Dataverse Write Log row was written');
  const local = readEntries(res.logged.local).filter((e) => e.plan_id === id);
  assert.equal(local.length, 1, 'the local log has the entry');
  assert.equal(local[0].outcome, 'applied');
  assert.match(res.plan_left, /EACCES/);
  assert.ok(fs.existsSync(file), 'the file really is still there (the note is true)');
});

test('app kind (setting): removal fails after the write -> the entry is returned with the note, never a throw', async () => {
  const dv = FS.fakeSettingDv({ email: 'admin@example.org' });
  const job = S.validateSettingJob({
    contract: 'sbrm-dv-job/1', kind: 'setting', env: 'hgs', setting: 'sbrm_SharePointDocumentsEnable', value: 'yes',
    source: 'claude-session', reason: 'Turn it on.', intent: { verb: 'set', setting: 'sbrm_SharePointDocumentsEnable', value: 'yes' },
  }, { envs: FS.ENVS }).job;
  const plan = await S.planSetting(dv, job, { envs: FS.ENVS, access: FS.ACCESS, warnRows: 50 });
  const file = path.join(HOME, 'setting-plan.json');
  fs.writeFileSync(file, '{}');
  const locked = lockedFs('EPERM');
  const res = await S.applySetting({ ...plan, created: new Date().toISOString() }, {
    access: FS.ACCESS, connect: () => dv, confirm: () => ({ approved: true }),
  }, { id: '20261212-120000-abcdef02', file, fs: locked });
  assert.equal(res.outcome, 'applied');
  assert.equal(res.entry.outcome, 'applied');
  assert.equal(res.entry.rows[0].outcome, 'written');
  assert.match(res.plan_left, /EPERM/);
});

// Every apply module: no bare plan-file removal is left, and each post-write removal hands its note back.
const MODULES = ['apply', 'appuser', 'command', 'component', 'duperule', 'merge', 'role', 'schema', 'securityrole', 'setting'];
test('source: no apply module removes a plan file with a bare rmSync; every post-write removal returns plan_left', () => {
  let spent = 0;
  for (const m of MODULES) {
    const src = fs.readFileSync(path.join(__dirname, '..', 'lib', `${m}.js`), 'utf8');
    assert.doesNotMatch(src, /rmSync\(file,/, `${m}.js still removes a plan file with a bare rmSync`);
    const left = (src.match(/const planLeft = spendPlanFile\(file, fs(Mod)?\);/g) || []).length;
    const handed = (src.match(/plan_left: planLeft/g) || []).length;
    assert.ok(left >= 1, `${m}.js has no post-write spendPlanFile`);
    assert.equal(handed, left, `${m}.js: ${left} post-write removal(s) but ${handed} result(s) carry plan_left`);
    spent += left;
  }
  assert.equal(spent, 16, 'the 16 post-write sites of 12/12/26 (a new apply path adds one here)');
});

test('source: all three CLI report paths print the note', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'dataverse-write.js'), 'utf8');
  assert.equal((src.match(/planLeftLine\(res\)/g) || []).length, 3);
});

test('CLI: the warning line carries the note, and is empty when the file went', () => {
  const { planLeftLine } = require('../dataverse-write');
  assert.equal(planLeftLine({ outcome: 'applied' }), '');
  assert.equal(planLeftLine(null), '');
  assert.equal(planLeftLine({ plan_left: 'the plan file could not be removed (EACCES): x.json.' }),
    'WARNING: the plan file could not be removed (EACCES): x.json.');
});

// 1.11.53 C1 release review round 2 F2 (pool #6j9VrPHr55mpfJrJ): the leftover file was only warned about. A rows CREATE's
// recheck reads only the closed year and the optional dup_filter, so the same create applied again (approved) wrote its
// records twice and a second Write Log row with the same plan id, after which neither could be undone from the log.
// Now spending a plan leaves a marker outside the plans folder, and loading a plan with a marker refuses.
test('a create whose plan file could not be removed is refused on a second apply, before any write', () => {
  const { findEntry } = require('../lib/revert');
  const dv = fakeDv();
  const res0 = validateJob({
    contract: 'sbrm-dv-job/1', kind: 'rows', env: 'donorapp', table: 'contacts', source: 'test', reason: 'Test.', mode: 'create',
    intent: { verb: 'create', count: 1, table: 'contacts', fields: ['lastname'] },
    rows: [{ name: 'Twice Only', body: { lastname: 'Twice' } }],
  }, { envs: ENVS });
  assert.deepEqual(res0.errors, []);
  const { id, file } = savePlan(planJob(dv, res0.job, { envs: ENVS, access: ACCESS }));
  const count = () => Object.values(dv.data.contacts).filter((c) => c.lastname === 'Twice').length;
  const first = applyPlan(id, { access: ACCESS, connect: () => dv, confirm: () => ({ approved: true }), fs: lockedFs() });
  assert.equal(first.outcome, 'applied');
  assert.equal(count(), 1);
  assert.ok(fs.existsSync(file), 'the plan file is still there');
  const writesBefore = dv.calls.filter((c) => c.method !== 'GET').length;
  assert.throws(() => applyPlan(id, { access: ACCESS, connect: () => dv, confirm: () => ({ approved: true }) }), /already applied/);
  assert.equal(count(), 1, 'no second record');
  assert.equal(dv.calls.filter((c) => c.method !== 'GET').length, writesBefore, 'nothing sent');
  assert.equal(findEntry(dv, id).plan_id, id, 'the first entry is still the one the log returns');
});

test('a plan file removed normally leaves no marker problem: a fresh plan still applies', () => {
  const dv = fakeDv();
  const res0 = validateJob({
    contract: 'sbrm-dv-job/1', kind: 'rows', env: 'donorapp', table: 'contacts', source: 'test', reason: 'Test.', mode: 'update',
    intent: { verb: 'update', count: 1, table: 'contacts', fields: ['address1_city'] },
    rows: [{ name: 'Bob Sample', id: IDS.bob, body: { address1_city: 'Carpinteria' } }],
  }, { envs: ENVS });
  const { id } = savePlan(planJob(dv, res0.job, { envs: ENVS, access: ACCESS }));
  assert.equal(applyPlan(id, { access: ACCESS, connect: () => dv, confirm: () => ({ approved: true }) }).outcome, 'applied');
  assert.throws(() => applyPlan(id, { access: ACCESS, connect: () => dv, confirm: () => ({ approved: true }) }), /already applied|no plan/);
});

// ---- 1.11.55 (the 12/15/26 pool) ----

// Pool #LJFGChxhxWxWgg98: a marker that could not be looked up counted as no marker, so the plan could run twice.
test('a plan whose spent marker cannot be looked up is refused, saying why; a marker confirmed missing lets it run', () => {
  const { loadPlan } = require('../lib/store');
  const { id } = savePlan({ kind: 'rows', rows: [] });
  const real = { statSync: fs.statSync, existsSync: fs.existsSync };
  const marker = path.join('spent', id);
  const stub = (code) => {
    fs.statSync = (p, ...a) => { if (String(p).endsWith(marker)) throw Object.assign(new Error(`${code}: stat '${p}'`), { code }); return real.statSync(p, ...a); };
    fs.existsSync = (p) => (String(p).endsWith(marker) ? false : real.existsSync(p)); // what it answers for an unreadable path
  };
  try {
    for (const code of ['EACCES', 'EPERM', 'EIO']) {
      stub(code);
      assert.throws(() => loadPlan(id), (e) => new RegExp(`could not check whether plan ${id} was already applied \\(${code}`).test(e.message) && e.code !== 'no_plan', code);
    }
    stub('ENOENT');
    assert.equal(loadPlan(id).intact, true);
  } finally { Object.assign(fs, real); }
});
