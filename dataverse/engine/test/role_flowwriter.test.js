'use strict';
// Kind "role" and the one-role exception's role (1.11.48; review 12/1 F9/F11): '#_ toolkit Flow Writer' carries write
// on flows, so it is given only to the application user the environment's Write Access list names as its flow writer.
// A person, another application user, or the flow writer before its row exists are refused, at plan and at apply.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sbrmdv-role-fw-'));
process.env.SBRM_DV_HOME = path.join(HOME, 'store');

const R = require('../lib/role');
const { fakeRoleDv, IDS, ENVS, ACCESS } = require('./fake_role');

const FW = '#_ toolkit Flow Writer';
const FW_ID = '95d443f4-0000-0000-0000-0000000000f1';
const LISTED = { ...ACCESS, flowwriter: { hgs: [IDS.jobClient.toUpperCase()] } }; // the list's case is not the row's
function dvWithRole() {
  const dv = fakeRoleDv({ email: 'admin@example.org' });
  dv.data.roles.push({ roleid: FW_ID, name: FW, _parentrootroleid_value: FW_ID, _businessunitid_value: IDS.rootBu, ismanaged: false });
  return dv;
}
const ctx = (access) => ({ envs: ENVS, access, warnRows: 50 });
function job(rows) {
  const add = rows.filter((r) => r.action === 'add').length;
  const r = R.validateRoleJob({ contract: 'sbrm-dv-job/1', kind: 'role', env: 'hgs', rows, source: 'claude-session', reason: 'The flow writer gets its role.', intent: { verb: 'roles', add, remove: rows.length - add } }, { envs: ENVS });
  assert.deepEqual(r.errors, [], r.errors.join('\n'));
  return r.job;
}
const appRow = (client, action = 'add') => ({ app_user: client, role: FW, action });
const personRow = (email, action = 'add') => ({ user: email, role: FW, action });

let fileN = 0;
async function applied(plan, dv, access) {
  fileN += 1;
  const file = path.join(HOME, `plan-${fileN}.json`);
  fs.writeFileSync(file, '{}');
  return R.applyRole({ ...plan, created: new Date().toISOString() }, {
    access, connect: () => dv, confirm: () => ({ approved: true }),
  }, { id: `20261201-1300${String(fileN).padStart(2, '0')}-abcdef01`, file, fs });
}

test('plan: the Flow Writer role goes to the listed flow writer app user, and to nobody else', async () => {
  const ok = await R.planRole(dvWithRole(), job([appRow(IDS.jobClient)]), ctx(LISTED));
  assert.equal(ok.rows.length, 1);
  assert.equal(ok.rows[0].role.name, FW);
  const why = /'#_ toolkit Flow Writer' is given only to the flow writer's application user/;
  // A person, an application user the list does not name, and the flow writer before its row: all refused.
  for (const [rows, access] of [[[personRow('tim@example.org')], LISTED], [[appRow(IDS.appClient)], LISTED], [[appRow(IDS.jobClient)], ACCESS]]) {
    await assert.rejects(R.planRole(dvWithRole(), job(rows), ctx(access)), (e) => e.name === 'PlanRefused' && why.test(e.message), JSON.stringify(rows));
  }
  // Round 2 F4/F9: two flow writer rows (the engine refuses two elsewhere): neither app user gets it.
  const two = { ...ACCESS, flowwriter: { hgs: [IDS.jobClient, IDS.appClient] } };
  await assert.rejects(R.planRole(dvWithRole(), job([appRow(IDS.jobClient)]), ctx(two)), (e) => e.name === 'PlanRefused' && why.test(e.message));
  const plan2 = await R.planRole(dvWithRole(), job([appRow(IDS.jobClient)]), ctx(LISTED));
  await assert.rejects(applied(plan2, dvWithRole(), two), (e) => e.name === 'ApplyRefused' && e.code === 'not_permitted');
  // Taking it off is not refused by this rule.
  const dv = dvWithRole();
  dv.data.userroles.push({ user: IDS.tim, role: FW_ID });
  const off = await R.planRole(dv, job([personRow('tim@example.org', 'remove')]), ctx(ACCESS));
  assert.equal(off.rows[0].action, 'remove');
});

test('apply: refused when the flow writer row is gone since the plan, or the plan file names another app user', async () => {
  const plan = await R.planRole(dvWithRole(), job([appRow(IDS.jobClient)]), ctx(LISTED));
  // The list no longer names it.
  const dv1 = dvWithRole();
  await assert.rejects(applied(plan, dv1, ACCESS), (e) => e.name === 'ApplyRefused' && e.code === 'not_permitted' && /given only to the flow writer's application user/.test(e.message));
  assert.deepEqual(dv1.calls.filter((c) => c.method !== 'GET'), []);
  // With the row still there it lands.
  const dv2 = dvWithRole();
  const res = await applied(plan, dv2, LISTED);
  assert.equal(res.outcome, 'applied', JSON.stringify(res.rows));
});
