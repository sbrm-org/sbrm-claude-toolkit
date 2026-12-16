'use strict';
// Privileges taken OFF an existing SBRM security role (kind "securityrole", action "remove", 1.11.43; Dylan 11/20/26,
// "Build both into the toolkit", after an operator clicked New on the shelter waitlist), on a fake Dataverse
// (test/fake_identity.js, withNormal). Admin only; SBRM's own "#_ " roles only; never the security and code tables.
// The plan names who holds the role and every other role giving the same privilege. The read-back must show exactly
// the named privileges gone and every other one where it was. The undo gives back exactly what the apply took off, at
// the depth it was held, while the role is still as the apply left it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sbrmdv-secrole-rm-'));
process.env.SBRM_DV_HOME = path.join(HOME, 'store');

const S = require('../lib/securityrole');
const { fakeIdentityDv, withNormal, withCaseManagement, IDS, ENVS, ACCESS, pid } = require('./fake_identity');

const ROLE = '#_ SBRM Normal';
const dvAs = (email = 'admin@example.org', over = {}) => fakeIdentityDv({ email, d: withNormal(), ...over });
const ctx = (over = {}) => ({ envs: ENVS, access: ACCESS, warnRows: 50, ...over });

function job(over = {}) {
  const remove = over.remove || [{ table: 'sbrm_guest', access: ['create'] }];
  const count = remove.reduce((n, p) => n + (Array.isArray(p.access) ? p.access.length : 0), 0);
  const role = over.role || ROLE;
  return {
    contract: 'sbrm-dv-job/1', kind: 'securityrole', env: 'hgs', role, remove, source: 'claude-session',
    reason: 'Operators should not make guest rows by hand.', intent: { verb: 'securityrole', role, action: 'remove', privileges: count },
    ...over,
  };
}
function valid(raw) {
  const r = S.validateSecurityRoleJob(raw, { envs: ENVS });
  assert.deepEqual(r.errors, [], r.errors.join('\n'));
  return r.job;
}
const errorsOf = (raw) => S.validateSecurityRoleJob(raw, { envs: ENVS }).errors;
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
const heldNames = (dv) => dv.data.roleprivs[IDS.normal].map((p) => p.name).sort();
const entryFrom = (res) => JSON.parse(JSON.stringify(res.entry));

let fileN = 0;
async function applied(plan, dv, over = {}) {
  fileN += 1;
  const file = path.join(HOME, `plan-${fileN}.json`);
  fs.writeFileSync(file, '{}');
  const shown = [];
  const res = await S.applySecurityRole({ ...plan, created: new Date().toISOString() }, {
    access: ACCESS, connect: () => dv, confirm: (x) => { shown.push(x); return { approved: true }; }, ...over,
  }, { id: `20261123-1400${String(fileN).padStart(2, '0')}-abcdef01`, file, fs });
  return { res, shown, fileGone: !fs.existsSync(file) };
}

// ---------- the job file ----------

test('validate: role + remove pass; new-role keys, other roles, depth, duplicates, protected tables and intent are checked', () => {
  const j = valid(job());
  assert.equal(j.action, 'remove');
  assert.equal(j.role, ROLE);
  assert.deepEqual(j.remove, [{ table: 'sbrm_guest', access: ['create'] }]);
  const cases = [
    [{ name: '#_ x' }, /"name" belongs to a NEW role/],
    [{ privileges: [{ table: 'contact', access: ['read'], depth: 'user' }] }, /"privileges" belongs to a NEW role/],
    [{ writes: true }, /"writes" belongs to a NEW role/],
    [{ role: 'System Administrator', intent: { verb: 'securityrole', role: 'System Administrator', action: 'remove', privileges: 1 } }, /"role" may not be System Administrator/],
    [{ role: 'Basic User', intent: { verb: 'securityrole', role: 'Basic User', action: 'remove', privileges: 1 } }, /"role" must be one of SBRM's own roles/],
    [{ role: '#_ a\nb' }, /"role" must be the existing role's name/],
    [{ remove: [] }, /"remove" must list 1 to 50 tables/],
    [{ remove: undefined }, /"remove" must list 1 to 50 tables/],
    [{ remove: ['sbrm_guest'] }, /remove 1: must be an object/],
    [{ remove: [{ table: 'sbrm_guest', access: ['create'], depth: 'organization' }] }, /remove 1: unknown key "depth" \(a privilege is removed at whatever depth the role holds it\)/],
    [{ remove: [{ table: 'Bad Table', access: ['create'] }] }, /remove 1: "table" must be the table's logical name/],
    [{ remove: [{ table: 'sbrm_guest', access: [] }] }, /remove 1: "access" must list one or more of/],
    [{ remove: [{ table: 'sbrm_guest', access: ['create', 'create'] }] }, /none twice/],
    [{ remove: [{ table: 'sbrm_guest', access: ['peek'] }] }, /"access" must list one or more of/],
    [{ remove: [{ table: 'sbrm_guest', access: ['create'] }, { table: 'SBRM_Guest', access: ['write'] }] }, /remove 2: sbrm_guest appears more than once/],
    [{ remove: [{ table: 'role', access: ['read'] }] }, /remove 1: role decides who can do what or runs code/],
    [{ remove: [{ table: 'sbrm_dataversewritelog', access: ['create'] }] }, /sbrm_dataversewritelog decides who can do what or runs code/],
    [{ intent: undefined }, /"intent" is required/],
    [{ intent: { verb: 'role', role: ROLE, action: 'remove', privileges: 1 } }, /intent does not match.*verb says "role"/],
    [{ intent: { verb: 'securityrole', role: ROLE, action: 'delete', privileges: 1 } }, /intent does not match.*action says "delete"/],
    [{ intent: { verb: 'securityrole', role: '#_ other', action: 'remove', privileges: 1 } }, /intent does not match.*intent names the role "#_ other"/],
    [{ intent: { verb: 'securityrole', role: ROLE, action: 'remove', privileges: 2 } }, /intent does not match.*intent says 2 privileges, the file removes 1/],
    [{ intent: { verb: 'securityrole', role: ROLE, action: 'remove', privileges: 1, extra: 1 } }, /intent does not match.*unknown key "extra"/],
  ];
  for (const [over, re] of cases) {
    const errs = errorsOf({ ...job(), ...over });
    assert.ok(errs.some((e) => re.test(e)), `${JSON.stringify(over).slice(0, 90)}: ${errs.join(' | ')}`);
  }
  // A job that names neither key is still a new-role job (the older path), not a removal.
  assert.ok(errorsOf({ ...job(), role: undefined, remove: undefined }).length > 0);
});

// ---------- plan ----------

test('plan: reads only; each privilege at the depth the role holds it; holders and the other roles that give it are named', async () => {
  const dv = dvAs();
  // As measured live in HGS 11/23/26: disabled accounts and application users hold the role beside real people.
  dv.data.userroles.push({ user: IDS.offApp, role: IDS.normal }, { user: IDS.ourApp, role: IDS.normal });
  const plan = await S.planSecurityRole(dv, valid(job({ remove: [{ table: 'sbrm_guest', access: ['create', 'append'] }] })), ctx());
  assert.deepEqual(nonGets(dv), [], 'a plan only reads');
  assert.equal(plan.action, 'remove');
  assert.equal(plan.name, ROLE);
  assert.equal(plan.role_id, IDS.normal);
  assert.equal(plan.need, 'admin');
  assert.deepEqual(plan.privileges.map((r) => [r.table, r.access, r.privilege_name, r.privilege_id, r.depth, r.depth_word]), [
    ['sbrm_guest', 'create', 'prvCreatesbrm_guest', pid('prvCreatesbrm_guest'), 'Global', 'organization'],
    ['sbrm_guest', 'append', 'prvAppendsbrm_guest', pid('prvAppendsbrm_guest'), 'Global', 'organization'],
  ]);
  assert.equal(plan.before.length, 6, 'the whole role as read, for the apply-time check');
  // Enabled people, enabled application users and teams are who is affected; a disabled account is only counted.
  // `ids`: every holder by id (a disabled account too), so a same-name swap is a change at apply (round-2 review F2).
  assert.deepEqual(plan.holders, { people: ['Tim Molloy'], apps: ['# sbrmapps - Mail Sorting Guide (Dataverse read)'], teams: ['Homeless Program'], disabled: 1,
    ids: [IDS.tim, IDS.ourApp, `${IDS.offApp}:disabled`, `team:${IDS.team}`].sort() });
  // System Administrator also gives Create (a person and an application user hold it in the fake); nothing else gives Append.
  const also = Object.fromEntries(plan.also_given.map((g) => [g.privilege_name, g.roles]));
  assert.deepEqual(also.prvCreatesbrm_guest, [{ name: 'System Administrator', managed: true, depth: 'Global', people: 1, apps: 1, teams: [] }]);
  assert.deepEqual(also.prvAppendsbrm_guest, []);
  // The prompt shows only the headline and these lines (round-2 review F14): the application users by name and every
  // other role giving the privileges are IN the line, never "listed below".
  assert.deepEqual(plan.severity.ends, ["1 person, 1 application user and 1 team (application users: # sbrmapps - Mail Sorting Guide (Dataverse read)) holding '#_ SBRM Normal' lose create on sbrm_guest, append on sbrm_guest unless they hold another role giving it; create on sbrm_guest: also given by System Administrator (organization); append on sbrm_guest: no other role gives it"]);
  const s = S.securityRoleSummary(plan);
  assert.match(s, /Take 2 privileges off the security role '#_ SBRM Normal' in the HGS apps/);
  assert.match(s, /sbrm_guest: create \(organization\)/);
  assert.match(s, /Held by: 1 person, 1 application user and 1 team \(teams: Homeless Program\)/);
  assert.match(s, /Application users holding it \(an integration that loses this stops working\): # sbrmapps - Mail Sorting Guide \(Dataverse read\)/);
  assert.match(s, /1 disabled account also holds it; nothing changes for them\./);
  assert.match(s, /prvCreatesbrm_guest: System Administrator \(at organization depth; 1 person; 1 application user\)/);
  assert.match(s, /prvAppendsbrm_guest: no other role\n/);
  assert.match(s, /Can be undone with revert/);
  const d = S.securityRoleDetail(plan, { id: 'p1' });
  assert.match(d, /remove prvCreatesbrm_guest \(held at Global;/);
  assert.match(d, /Held by: Tim Molloy; application users: # sbrmapps - Mail Sorting Guide \(Dataverse read\); teams: Homeless Program; disabled accounts: 1/);
  // Only disabled accounts hold it: nobody is affected, so there is no "Ends access" line.
  const idle = dvAs();
  idle.data.userroles = idle.data.userroles.filter((g) => g.role !== IDS.normal);
  idle.data.teamroles = [];
  idle.data.userroles.push({ user: IDS.offApp, role: IDS.normal });
  const quiet = await S.planSecurityRole(idle, valid(job()), ctx());
  assert.deepEqual(quiet.holders, { people: [], apps: [], teams: [], disabled: 1, ids: [`${IDS.offApp}:disabled`] });
  assert.deepEqual(quiet.severity.ends || [], []);
  assert.match(S.securityRoleSummary(quiet), /Held by: nobody/);
});

test('plan: refused for a missing, duplicated or Microsoft role, a privilege the role does not give, an unknown table, and below admin', async () => {
  await refused(S.planSecurityRole(dvAs(), valid(job({ role: '#_ Nobody' })), ctx()), /there is no security role named '#_ Nobody'/, 'invalid_job');
  let dv = dvAs();
  dv.data.roles.push({ roleid: 'e5000000-0000-0000-0000-000000000001', name: ROLE, _parentrootroleid_value: 'e5000000-0000-0000-0000-000000000001', _businessunitid_value: IDS.rootBu, ismanaged: false });
  await refused(S.planSecurityRole(dv, valid(job()), ctx()), /2 security roles are named '#_ SBRM Normal'/, 'invalid_job');
  dv = dvAs();
  dv.data.roles.find((r) => r.roleid === IDS.normal).ismanaged = true;
  await refused(S.planSecurityRole(dv, valid(job()), ctx()), /is a Microsoft \(managed\) role; it is never changed here/, 'invalid_job');
  // Every problem is named at once.
  dv = dvAs();
  await refused(S.planSecurityRole(dv, valid(job({ remove: [{ table: 'sbrm_guest', access: ['delete'] }, { table: 'sbrm_nope', access: ['create'] }, { table: 'sbrm_bednight', access: ['create'] }] })), ctx()),
    /does not give delete on sbrm_guest, so there is nothing to take off[\s\S]*there is no table named sbrm_nope[\s\S]*does not give create on sbrm_bednight/, 'invalid_job');
  assert.deepEqual(nonGets(dv), []);
  await refused(S.planSecurityRole(dvAs('dev@example.org', { userId: IDS.tim }), valid(job()), ctx()), /takes admin access; .* has develop/, 'not_permitted');
});

// ---------- apply ----------

test('apply: takes off exactly the named privileges, one call each, and reads the role back with every other privilege in place', async () => {
  const dv = dvAs();
  const plan = await S.planSecurityRole(dv, valid(job({ remove: [{ table: 'sbrm_guest', access: ['create', 'append'] }] })), ctx());
  const before = heldNames(dv);
  dv.calls.length = 0;
  const { res, shown, fileGone } = await applied(plan, dv);
  assert.equal(res.outcome, 'applied');
  assert.equal(res.written, 1);
  assert.ok(fileGone, 'the plan file is used up');
  assert.deepEqual(nonGets(dv).map((c) => [c.verb, c.roleId, c.privilegeId]), [
    ['removeRolePrivilege', IDS.normal, pid('prvCreatesbrm_guest')],
    ['removeRolePrivilege', IDS.normal, pid('prvAppendsbrm_guest')],
  ]);
  assert.deepEqual(heldNames(dv), before.filter((n) => n !== 'prvCreatesbrm_guest' && n !== 'prvAppendsbrm_guest'));
  const row = res.entry.rows[0];
  assert.equal(row.action, 'remove');
  assert.equal(row.id, IDS.normal);
  assert.equal(row.outcome, 'written');
  assert.deepEqual(row.before.privileges.map((p) => [p.name, p.depth]), [['prvCreatesbrm_guest', 'Global'], ['prvAppendsbrm_guest', 'Global']]);
  assert.equal(row.after.privileges.length, 4);
  assert.equal(shown.length, 1);
  assert.match(shown[0].title, /approve taking privileges off this security role in the HGS apps/);
  assert.match(shown[0].summaryText, /Take 2 privileges off/);
});

test('apply: the read-back catches a privilege still held, another one lost, or one that appeared; a failed call says how far it got', async () => {
  let dv = dvAs();
  let plan = await S.planSecurityRole(dv, valid(job()), ctx());
  dv.readBackDrops = true;
  let { res } = await applied(plan, dv);
  assert.equal(res.outcome, 'applied with problems');
  assert.equal(res.written, 0);
  assert.match(res.entry.rows[0].outcome, /read-back mismatch: still held prvCreatesbrm_guest/);

  dv = dvAs();
  plan = await S.planSecurityRole(dv, valid(job()), ctx());
  dv.privsExtra = 'prvDeletesbrm_guest';
  ({ res } = await applied(plan, dv));
  assert.match(res.entry.rows[0].outcome, /read-back mismatch: unexpected prvDeletesbrm_guest \(Global\)/);

  // The platform takes off the named privilege AND another one.
  dv = dvAs();
  plan = await S.planSecurityRole(dv, valid(job()), ctx());
  const real = dv.removeRolePrivilege;
  dv.removeRolePrivilege = (roleId, privilegeId) => {
    const out = real(roleId, privilegeId);
    dv.data.roleprivs[IDS.normal] = dv.data.roleprivs[IDS.normal].filter((p) => p.name !== 'prvWritesbrm_guest');
    return out;
  };
  ({ res } = await applied(plan, dv));
  assert.match(res.entry.rows[0].outcome, /read-back mismatch: lost prvWritesbrm_guest \(Global\)/);

  // The second of two calls fails: the row says one was taken off and carries what the role holds now.
  dv = dvAs();
  plan = await S.planSecurityRole(dv, valid(job({ remove: [{ table: 'sbrm_guest', access: ['create', 'append'] }] })), ctx());
  let n = 0;
  const real2 = dv.removeRolePrivilege;
  dv.removeRolePrivilege = (roleId, privilegeId) => { n += 1; if (n === 2) dv.failOn = 'removeRolePrivilege'; return real2(roleId, privilegeId); };
  ({ res } = await applied(plan, dv));
  assert.equal(res.outcome, 'applied with problems');
  assert.match(res.entry.rows[0].outcome, /^failed: Privilege remove failed \(1 of 2 taken off before it stopped\)/);
  assert.equal(res.entry.rows[0].after.privileges.length, 5);
});

test('apply: refused when the role moved since the plan or while the approval waited; on tamper; cancelled writes nothing', async () => {
  let dv = dvAs();
  let plan = await S.planSecurityRole(dv, valid(job()), ctx());
  dv.data.roleprivs[IDS.normal].push({ name: 'prvReadcontact', depth: 'Basic' });
  await applyRefused(applied(plan, dv), /privileges changed since the plan/, 'snapshot_moved');
  assert.deepEqual(nonGets(dv), []);

  dv = dvAs();
  plan = await S.planSecurityRole(dv, valid(job()), ctx());
  dv.data.roles.find((r) => r.roleid === IDS.normal).name = '#_ SBRM Renamed';
  await applyRefused(applied(plan, dv), /is now named '#_ SBRM Renamed'/, 'snapshot_moved');

  dv = dvAs();
  plan = await S.planSecurityRole(dv, valid(job()), ctx());
  dv.data.roles.find((r) => r.roleid === IDS.normal).ismanaged = true;
  await applyRefused(applied(plan, dv), /is not one of SBRM's own "#_ " roles/, 'not_permitted');

  // The prompt can wait minutes: a change made meanwhile stops the write.
  dv = dvAs();
  plan = await S.planSecurityRole(dv, valid(job()), ctx());
  const moved = dv;
  await applyRefused(applied(plan, dv, { confirm: () => { moved.data.roleprivs[IDS.normal].push({ name: 'prvReadcontact', depth: 'Basic' }); return { approved: true }; } }),
    /Something changed while the approval was waiting: .*privileges changed since the plan/, 'snapshot_moved');
  assert.deepEqual(nonGets(dv), []);

  dv = dvAs();
  plan = await S.planSecurityRole(dv, valid(job()), ctx());
  const file = path.join(HOME, 'y.json');
  fs.writeFileSync(file, '{}');
  const deps = { access: ACCESS, connect: () => dv, confirm: () => ({ approved: true }) };
  const fresh = { ...plan, created: new Date().toISOString() };
  const tamper = [
    { role_id: 'x' }, { before: undefined }, { holders: undefined }, { privileges: [] },
    { unit: undefined }, { unit: { id: '' } }, { unit: { id: 'x' } },              // 1.11.53 review F6: a unit is required, as for add
    { privileges: [{ ...plan.privileges[0], privilege_id: 'x' }] },
    { privileges: [{ ...plan.privileges[0], access: 'peek' }] },
    { privileges: [{ ...plan.privileges[0], depth: 'Everything' }] },
    { privileges: [{ ...plan.privileges[0], table: 'role' }] },
  ];
  for (const bad of tamper) {
    await applyRefused(S.applySecurityRole({ ...fresh, ...bad }, deps, { id: 'p', file, fs }), /no security role plan writes/, 'plan_tampered');
  }
  await applyRefused(S.applySecurityRole({ ...fresh, created: new Date(Date.now() - 25 * 3600 * 1000).toISOString() }, deps, { id: 'p', file, fs }), /more than 24 hours old/, 'stale_plan');
  assert.deepEqual(nonGets(dv), []);
  const { res } = await applied(plan, dv, { confirm: () => ({ approved: false }) });
  assert.equal(res.outcome, 'cancelled');
  assert.deepEqual(nonGets(dv), []);
});

// ---------- revert ----------

test('revert: gives back exactly what the apply took off, at the depth it was held, and reads the role back whole', async () => {
  const dv = dvAs();
  const whole = heldNames(dv);
  const { res } = await applied(await S.planSecurityRole(dv, valid(job({ remove: [{ table: 'sbrm_guest', access: ['create', 'append'] }] })), ctx()), dv);
  dv.calls.length = 0;
  const undo = await S.planSecurityRoleRevert(dv, entryFrom(res), ctx());
  assert.deepEqual(nonGets(dv), [], 'planning the undo only reads');
  assert.equal(undo.action, 'restore');
  assert.equal(undo.role_id, IDS.normal);
  assert.equal(undo.reverts_plan_id, res.entry.plan_id);
  assert.equal(undo.unit.id, IDS.rootBu);
  assert.deepEqual(undo.privileges.map((p) => [p.name, p.id, p.depth]), [
    ['prvCreatesbrm_guest', pid('prvCreatesbrm_guest'), 'Global'], ['prvAppendsbrm_guest', pid('prvAppendsbrm_guest'), 'Global'],
  ]);
  const s = S.securityRoleSummary(undo);
  assert.match(s, /Give back 2 privileges to the security role '#_ SBRM Normal'/);
  // 1.11.52 review r4 F1: the guard's prompt shows each row's `plain`; one that is not what the row gives is an edited
  // plan, refused before the person is asked.
  const shownWrong = undo.privileges.map((p, i) => (i ? p : { ...p, plain: 'read on sbrm_guest (user)' }));
  await applyRefused(applied({ ...undo, privileges: shownWrong }, dv, { confirm: () => { throw new Error('asked'); } }),
    /prvCreatesbrm_guest shown as "read on sbrm_guest \(user\)"/, 'plan_tampered');
  assert.deepEqual(nonGets(dv), []);
  assert.match(s, /prvCreatesbrm_guest \(organization\)/);
  assert.match(s, /Not undone by revert/);
  const back = await applied(undo, dv);
  assert.equal(back.res.outcome, 'applied');
  const add = nonGets(dv);
  assert.equal(add.length, 1);
  assert.equal(add[0].verb, 'addRolePrivileges');
  assert.equal(add[0].roleId, IDS.normal);
  assert.deepEqual(add[0].privileges, [
    { PrivilegeId: pid('prvCreatesbrm_guest'), Depth: 'Global', BusinessUnitId: IDS.rootBu },
    { PrivilegeId: pid('prvAppendsbrm_guest'), Depth: 'Global', BusinessUnitId: IDS.rootBu },
  ]);
  assert.deepEqual(heldNames(dv), whole);
  assert.match(back.shown[0].title, /approve giving privileges back to this security role/);
  // Giving back is not undone here.
  await refused(S.planSecurityRoleRevert(dv, entryFrom(back.res), ctx()), /giving privileges back is not undone here/, 'nothing_to_undo');
});

test('revert: only what the read-back showed gone comes back; a removal that took nothing off has nothing to undo', async () => {
  const dv = dvAs();
  const plan = await S.planSecurityRole(dv, valid(job({ remove: [{ table: 'sbrm_guest', access: ['create', 'append'] }] })), ctx());
  dv.privsDrop = 'prvAppendsbrm_guest'; // the platform quietly leaves Append on
  const { res } = await applied(plan, dv);
  assert.match(res.entry.rows[0].outcome, /still held prvAppendsbrm_guest/);
  dv.privsDrop = null;
  const undo = await S.planSecurityRoleRevert(dv, entryFrom(res), ctx());
  assert.deepEqual(undo.privileges.map((p) => p.name), ['prvCreatesbrm_guest']);

  const dv2 = dvAs();
  const plan2 = await S.planSecurityRole(dv2, valid(job()), ctx());
  dv2.readBackDrops = true;
  const none = await applied(plan2, dv2);
  dv2.readBackDrops = false;
  await refused(S.planSecurityRoleRevert(dv2, entryFrom(none.res), ctx()), /took nothing off/, 'nothing_to_undo');
});

test('revert: the read-back catches a privilege the platform did not give back, and a failed call is logged as failed', async () => {
  let dv = dvAs();
  let { res } = await applied(await S.planSecurityRole(dv, valid(job()), ctx()), dv);
  let undo = await S.planSecurityRoleRevert(dv, entryFrom(res), ctx());
  dv.privsDrop = 'prvCreatesbrm_guest';
  let back = await applied(undo, dv);
  assert.equal(back.res.outcome, 'applied with problems');
  assert.equal(back.res.written, 0);
  assert.match(back.res.entry.rows[0].outcome, /read-back mismatch: the role holds 5 privileges, 6 expected \(prvCreatesbrm_guest \(Global\) missing\)/);

  dv = dvAs();
  ({ res } = await applied(await S.planSecurityRole(dv, valid(job()), ctx()), dv));
  undo = await S.planSecurityRoleRevert(dv, entryFrom(res), ctx());
  dv.failOn = 'addRolePrivileges';
  back = await applied(undo, dv);
  assert.equal(back.res.outcome, 'applied with problems');
  assert.match(back.res.entry.rows[0].outcome, /^failed: Privilege add failed/);
  assert.equal(back.res.entry.rows[0].after.privileges.length, 5);
});

test('revert: refused when the role moved since, or while the approval waited; and a restore plan is checked like any other', async () => {
  let dv = dvAs();
  let { res } = await applied(await S.planSecurityRole(dv, valid(job()), ctx()), dv);
  dv.data.roleprivs[IDS.normal].push({ name: 'prvReadcontact', depth: 'Basic' });
  await refused(S.planSecurityRoleRevert(dv, entryFrom(res), ctx()), /privileges changed since plan/, 'snapshot_moved');

  dv = dvAs();
  ({ res } = await applied(await S.planSecurityRole(dv, valid(job()), ctx()), dv));
  const undo = await S.planSecurityRoleRevert(dv, entryFrom(res), ctx());
  dv.calls.length = 0;
  const moved = dv;
  await applyRefused(applied(undo, dv, { confirm: () => { moved.data.roleprivs[IDS.normal].push({ name: 'prvReadcontact', depth: 'Basic' }); return { approved: true }; } }),
    /Something changed while the approval was waiting/, 'snapshot_moved');
  assert.deepEqual(nonGets(dv), []);

  dv = dvAs();
  ({ res } = await applied(await S.planSecurityRole(dv, valid(job()), ctx()), dv));
  const good = await S.planSecurityRoleRevert(dv, entryFrom(res), ctx());
  const file = path.join(HOME, 'z.json');
  fs.writeFileSync(file, '{}');
  const deps = { access: ACCESS, connect: () => dv, confirm: () => ({ approved: true }) };
  const fresh = { ...good, created: new Date().toISOString() };
  dv.calls.length = 0;
  const tamper = [
    { reverts_plan_id: null },                                                    // a restore that undoes nothing logged
    { unit: { id: 'x' } }, { expect_privileges: undefined }, { privileges: [] },
    { privileges: [{ ...good.privileges[0], depth: 'Everything' }] },
    { privileges: [{ ...good.privileges[0], name: 'prvCreaterole' }] },            // a security table
    { privileges: [{ ...good.privileges[0], name: 'not a privilege' }] },
    { privileges: [{ ...good.privileges[0], id: 'x' }] },
  ];
  for (const bad of tamper) {
    await applyRefused(S.applySecurityRole({ ...fresh, ...bad }, deps, { id: 'p', file, fs }), /no security role plan writes/, 'plan_tampered');
  }
  // A plan naming another privilege's id under this privilege's name is refused before the prompt.
  await applyRefused(S.applySecurityRole({ ...fresh, privileges: [{ ...good.privileges[0], id: pid('prvDeletesbrm_guest') }] }, deps, { id: 'p', file, fs }),
    /is not prvCreatesbrm_guest/, 'plan_tampered');
  assert.deepEqual(nonGets(dv), []);
});

test('revert: a forged or damaged log entry is refused (wrong role, a security table, a bad depth, a renamed privilege, no read-back)', async () => {
  const dv = dvAs();
  const { res } = await applied(await S.planSecurityRole(dv, valid(job()), ctx()), dv);
  const base = entryFrom(res);
  const withRow = (change) => { const e = JSON.parse(JSON.stringify(base)); change(e.rows[0]); return e; };
  const cases = [
    [(r) => { r.id = 'x'; }, /no valid role/, 'invalid_job'],
    [(r) => { r.role.name = 'System Administrator'; }, /no valid role/, 'invalid_job'],
    [(r) => { r.role.name = 'Basic User'; }, /no valid role/, 'invalid_job'],
    [(r) => { r.before.privileges = []; }, /no valid list of what it took off/, 'invalid_job'],
    [(r) => { r.before.privileges[0].id = 'x'; }, /no valid list of what it took off/, 'invalid_job'],
    [(r) => { r.after = null; }, /no read-back of the role's privileges/, 'invalid_job'],
    [(r) => { r.before.privileges[0].depth = 'Everything'; }, /gives prvCreatesbrm_guest the depth "Everything"/, 'invalid_job'],
    [(r) => { r.before.privileges[0] = { name: 'prvCreaterole', id: pid('prvCreaterole'), depth: 'Global' }; }, /prvCreaterole is on a security or code table/, 'invalid_job'],
    [(r) => { r.before.privileges[0].id = pid('prvDeletesbrm_guest'); }, /is not prvCreatesbrm_guest in the HGS apps/, 'invalid_job'],
  ];
  for (const [change, re, code] of cases) await refused(S.planSecurityRoleRevert(dv, withRow(change), ctx()), re, code);
  await refused(S.planSecurityRoleRevert(dv, { ...base, env: 'recovery' }, ctx()), /./);
  await refused(S.planSecurityRoleRevert(dvAs('dev@example.org', { userId: IDS.tim }), base, ctx()), /takes admin access/, 'not_permitted');
  assert.deepEqual(nonGets(dv).filter((c) => c.verb !== 'removeRolePrivilege'), []);
});

// ---------- the write call ----------

test('identityCall: taking a privilege off has one fixed path and body; both ids are checked', () => {
  const { identityCall } = require('../lib/write');
  const p = pid('prvCreatesbrm_guest');
  assert.deepEqual(identityCall('removeRolePrivilege', { roleId: IDS.normal, privilegeId: p }), {
    method: 'POST', path: `roles(${IDS.normal})/Microsoft.Dynamics.CRM.RemovePrivilegeRole`,
    body: { Privilege: { '@odata.type': 'Microsoft.Dynamics.CRM.privilege', privilegeid: p } }, headers: [],
  });
  assert.throws(() => identityCall('removeRolePrivilege', { roleId: 'roles', privilegeId: p }), /not a GUID/);
  assert.throws(() => identityCall('removeRolePrivilege', { roleId: IDS.normal, privilegeId: 'x' }), /not a GUID/);
  assert.throws(() => identityCall('removeRolePrivilege', { roleId: IDS.normal }), /not a GUID/);
});

test('the log keeps what the undo reads when an entry is too big for one row: the trimmed entry still plans the undo', async () => {
  const { fitForRow, ENTRY_MAX } = require('../lib/log');
  const dv = dvAs();
  const { res } = await applied(await S.planSecurityRole(dv, valid(job()), ctx()), dv);
  const entry = entryFrom(res);
  // Something the undo never reads grows past the limit, so the row is cut down to what undo keeps.
  entry.rows[0].changes[0].new_text = 'x'.repeat(ENTRY_MAX + 1000);
  const text = fitForRow(entry);
  assert.ok(text.length <= ENTRY_MAX, `fits (${text.length})`);
  const json = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(text)[1]);
  assert.equal(json.log_trimmed, 'bodies');
  assert.deepEqual(Object.keys(json.rows[0]).sort(), ['action', 'after', 'before', 'id', 'name', 'outcome', 'role']);
  const undo = await S.planSecurityRoleRevert(dv, json, ctx());
  assert.equal(undo.action, 'restore');
  assert.deepEqual(undo.privileges.map((p) => p.name), ['prvCreatesbrm_guest']);
});

// Pool #6j86r2GV4MwFjMHJ (12/12/26): the "also given by other roles" read was one role read + one holder read per role
// COPY per privilege, so a removal touching privileges almost every role gives (notes) ran past 10 minutes live in HGS
// (12/8/26). Now each role is read once and each root's holders once, across every privilege of the plan; the answer
// is the same.
test('plan: the also-given read reads each other role once and each root\'s holders once, across privileges', async () => {
  const d = withCaseManagement();
  d.roleprivs[IDS.mailRoleChild] = [{ name: 'prvReadsbrm_guest', depth: 'Basic' }]; // a business unit COPY gives it
  const dv = fakeIdentityDv({ email: 'admin@example.org', d });
  const plan = await S.planSecurityRole(dv, valid(job({ remove: [{ table: 'sbrm_guest', access: ['create', 'read', 'write'] }] })), ctx());
  const also = Object.fromEntries(plan.also_given.map((g) => [g.privilege_name, g.roles.map((r) => r.name)]));
  assert.deepEqual(also.prvCreatesbrm_guest, ['System Administrator']);
  assert.deepEqual([...also.prvReadsbrm_guest].sort(), ['#_ SBRM Case Management', '#_ sbrmapps Mail Guide (read)', 'System Administrator'].sort());
  assert.deepEqual(also.prvWritesbrm_guest, ['#_ SBRM Case Management']);
  const sa = plan.also_given.find((g) => g.privilege_name === 'prvReadsbrm_guest').roles.find((r) => r.name === 'System Administrator');
  assert.deepEqual(sa, { name: 'System Administrator', managed: true, depth: 'Global', people: 1, apps: 1, teams: [] }, 'same answer as before');
  const gets = dv.calls.filter((c) => c.method === 'GET').map((c) => c.path);
  for (const [who, id] of [['System Administrator', IDS.sa], ['Case Management', IDS.cm], ['Mail Guide root', IDS.mailRole], ['Mail Guide copy', IDS.mailRoleChild]]) {
    const reads = gets.filter((p) => p.startsWith(`roles(${id})?$select=`)).length;
    assert.ok(reads <= 1, `${who}: the role row was read ${reads} times`);
    const held = gets.filter((p) => p.startsWith(`roles(${id})/systemuserroles_association`)).length;
    assert.ok(held <= 1, `${who}: its holders were read ${held} times`);
  }
  for (const [who, root] of [['System Administrator', IDS.sa], ['Case Management', IDS.cm], ['Mail Guide', IDS.mailRole]]) {
    const copies = gets.filter((p) => p.startsWith('roles?$select=roleid&$filter=') && decodeURIComponent(p).includes(root)).length;
    assert.equal(copies, 0, `${who}: its copies were listed one root at a time (${copies})`);
  }
  // Batched (live 12/12/26: 106 GETs at about a second each, 111 s): the privilege rows in ONE read, the role rows and
  // every root's copies each in one read; no single-role read of another role at all.
  assert.equal(gets.filter((p) => p.startsWith('roleprivilegescollection')).length, 1, 'one read for the rows of every privilege');
  for (const id of [IDS.sa, IDS.cm, IDS.mailRole, IDS.mailRoleChild]) {
    assert.equal(gets.filter((p) => p.startsWith(`roles(${id})?$select=`)).length, 0, `${id}: read one role at a time`);
  }
  const batched = gets.filter((p) => p.startsWith('roles?$select=') && / or /.test(decodeURIComponent(p)));
  assert.ok(batched.length >= 1 && batched.length <= 3, `role rows and copies in a few batched reads, got ${batched.length}`);
});

test('plan: a small batch size gives the same also-given answer, in more reads (the chunking)', async () => {
  const build = () => { const d = withCaseManagement(); d.roleprivs[IDS.mailRoleChild] = [{ name: 'prvReadsbrm_guest', depth: 'Basic' }]; return fakeIdentityDv({ email: 'admin@example.org', d }); };
  const j = valid(job({ remove: [{ table: 'sbrm_guest', access: ['create', 'read', 'write'] }] }));
  const one = build();
  const plan = await S.planSecurityRole(one, j, ctx());
  const small = build();
  const ids = plan.privileges.map((r) => r.privilege_id);
  const memo = S.alsoGivenMemo();
  S.prefetchAlsoGiven(small, ids, memo, { chunk: 1 });
  assert.equal(memo.rpc.size, 3, 'every privilege prefetched, none skipped between chunks');
  const again = plan.privileges.map((r) => ({ privilege_name: r.privilege_name, roles: S.alsoGiven(small, r.privilege_id, plan.role_id, memo) }));
  assert.deepEqual(again, plan.also_given);
  assert.equal(small.calls.filter((c) => c.path.startsWith('roleprivilegescollection')).length, 3, 'one read per privilege at chunk 1');
});

test('apply: the also-given re-read at apply is memoized too (each other role read at most once per check)', async () => {
  const d = withCaseManagement();
  d.roleprivs[IDS.mailRoleChild] = [{ name: 'prvReadsbrm_guest', depth: 'Basic' }];
  const dv = fakeIdentityDv({ email: 'admin@example.org', d });
  const plan = await S.planSecurityRole(dv, valid(job({ remove: [{ table: 'sbrm_guest', access: ['create', 'read', 'write'] }] })), ctx());
  const from = dv.calls.length;
  const { res } = await applied(plan, dv);
  assert.equal(res.outcome, 'applied', JSON.stringify(res.entry && res.entry.rows));
  const gets = dv.calls.slice(from).filter((c) => c.method === 'GET').map((c) => c.path);
  // apply re-reads the disclosure once (measured 12/12: 3 privilege reads, 1 System Administrator read): one read of any role
  assert.equal(gets.filter((p) => p.startsWith('roleprivilegescollection')).length, 1, 'apply re-reads the rows of every privilege in one read');
  for (const [who, id] of [['System Administrator', IDS.sa], ['Case Management', IDS.cm]]) {
    const reads = gets.filter((p) => p.startsWith(`roles(${id})?$select=`)).length;
    assert.ok(reads <= 1, `${who}: read ${reads} times during apply`);
    const held = gets.filter((p) => p.startsWith(`roles(${id})/systemuserroles_association`)).length;
    assert.ok(held <= 1, `${who}: holders read ${held} times during apply`);
  }
});

test('plan: a batched answer that pages (@odata.nextLink) is not trusted; those privileges are read one at a time', async () => {
  const d = withCaseManagement();
  const dv = fakeIdentityDv({ email: 'admin@example.org', d });
  const plain = await S.planSecurityRole(fakeIdentityDv({ email: 'admin@example.org', d: withCaseManagement() }),
    valid(job({ remove: [{ table: 'sbrm_guest', access: ['create', 'read', 'write'] }] })), ctx());
  const get = dv.get.bind(dv);
  dv.get = (p, o) => {
    const r = get(p, o);
    return p.startsWith('roleprivilegescollection') && decodeURIComponent(p).includes(' or ') ? { ...r, '@odata.nextLink': 'https://x/next' } : r;
  };
  const plan = await S.planSecurityRole(dv, valid(job({ remove: [{ table: 'sbrm_guest', access: ['create', 'read', 'write'] }] })), ctx());
  assert.deepEqual(plan.also_given, plain.also_given, 'same answer');
  const rpc = dv.calls.filter((c) => c.path.startsWith('roleprivilegescollection'));
  assert.equal(rpc.length, 4, 'the paged batch, then one read per privilege');
});

test('plan: a root whose parent-root reads null still counts its own holders in the batched copies (review F30)', async () => {
  const d = withCaseManagement();
  d.roles.find((r) => r.roleid === IDS.sa)._parentrootroleid_value = null;
  const dv = fakeIdentityDv({ email: 'admin@example.org', d });
  const plan = await S.planSecurityRole(dv, valid(job({ remove: [{ table: 'sbrm_guest', access: ['create'] }] })), ctx());
  const sa = plan.also_given[0].roles.find((r) => r.name === 'System Administrator');
  assert.deepEqual(sa, { name: 'System Administrator', managed: true, depth: 'Global', people: 1, apps: 1, teams: [] });
});

// Pool #6j86qx78rRx5P9QJ (12/12/26), the add's 12/8 F1 fix carried to remove and restore: the prompt can wait minutes,
// so after the Yes everything checked before it is checked again: who holds the role, the members of a team holding
// it (by account), the role's business unit, and (remove) each privilege against the table's live metadata.
const WAITS = [
  ['a team holding the role gained a member', (d) => { d.data.members.push({ user: IDS.me, team: IDS.team }); },
    /Something changed while the approval was waiting: who holds the role '#_ SBRM Normal', or the members of a team holding it, changed/],
  ['a person was given the role', (d) => { d.data.userroles.push({ user: IDS.me, role: IDS.normal }); },
    /Something changed while the approval was waiting: who holds the role '#_ SBRM Normal', or the members of a team holding it, changed/],
  ['the role moved business unit', (d) => { d.data.roles.find((r) => r.roleid === IDS.normal)._businessunitid_value = IDS.childBu; },
    /Something changed while the approval was waiting: '#_ SBRM Normal' is in another business unit than the plan read/],
];

test('apply (remove): a change while the approval waited to holders, team members, business unit or the table metadata stops the write', async () => {
  const removeWaits = [...WAITS, ['the table metadata names another privilege', (d) => {
    const p = d.data.tables.sbrm_guest.Privileges.find((x) => x.Name === 'prvCreatesbrm_guest');
    p.PrivilegeId = 'dddddddd-0000-0000-0000-000000000001';
  }, /Something changed while the approval was waiting: create on sbrm_guest is not the privilege the plan names/]];
  for (const [what, change, re] of removeWaits) {
    const dv = dvAs();
    const plan = await S.planSecurityRole(dv, valid(job()), ctx());
    await applyRefused(applied(plan, dv, { confirm: () => { change(dv); return { approved: true }; } }), re, 'snapshot_moved').catch((e) => { throw new Error(`${what}: ${e.message}`); });
    assert.deepEqual(nonGets(dv), [], what);
  }
  // The same changes made BEFORE the prompt are refused before anyone is asked. (A team's members are covered by the
  // pool #6j9Rc7wgQhx4qFqr test below: since 1.11.54 the plan carries them too.)
  const BEFORE = [/^who holds the role '#_ SBRM Normal'.* changed since the plan/, /^'#_ SBRM Normal' is in another business unit than the plan read/];
  for (const [i, [what, change]] of WAITS.slice(1).entries()) {
    const dv = dvAs();
    const plan = await S.planSecurityRole(dv, valid(job()), ctx());
    change(dv);
    const before = BEFORE[i];
    await applyRefused(applied(plan, dv, { confirm: () => { throw new Error('asked first'); } }), before, 'snapshot_moved').catch((e) => { throw new Error(`${what}: ${e.message}`); });
  }
});

test('apply (restore): a change while the approval waited to holders, team members or business unit stops the write', async () => {
  for (const [what, change, re] of WAITS) {
    const dv = dvAs();
    const { res } = await applied(await S.planSecurityRole(dv, valid(job()), ctx()), dv);
    const undo = await S.planSecurityRoleRevert(dv, entryFrom(res), ctx());
    dv.calls.length = 0;
    await applyRefused(applied(undo, dv, { confirm: () => { change(dv); return { approved: true }; } }), re, 'snapshot_moved').catch((e) => { throw new Error(`${what}: ${e.message}`); });
    assert.deepEqual(nonGets(dv), [], what);
  }
});

// Pool #6j9Rc7wgQhx4qFqr: a removal's (and a restore's) plan carries each holding team's members by account, so a person
// added to a holding team between plan and apply is compared, as an add's plan already was (1.11.52). An older plan
// without members is refused, never passed.
test('remove and restore plans carry team members; a member added between plan and apply is refused before the prompt', async () => {
  const addMember = (d) => { d.data.members.push({ user: IDS.me, team: IDS.team }); };
  {
    const dv = dvAs();
    const plan = await S.planSecurityRole(dv, valid(job()), ctx());
    assert.ok(Array.isArray(plan.members), 'a removal plan carries members');
    addMember(dv);
    await applyRefused(applied(plan, dv, { confirm: () => { throw new Error('asked first'); } }), /changed since the plan/, 'snapshot_moved');
    assert.deepEqual(nonGets(dv), []);
  }
  {
    const dv = dvAs();
    const { res } = await applied(await S.planSecurityRole(dv, valid(job()), ctx()), dv);
    const undo = await S.planSecurityRoleRevert(dv, entryFrom(res), ctx());
    assert.ok(Array.isArray(undo.members), 'a restore plan carries members');
    addMember(dv);
    dv.calls.length = 0;
    await applyRefused(applied(undo, dv, { confirm: () => { throw new Error('asked first'); } }), /changed since the plan/, 'snapshot_moved');
    assert.deepEqual(nonGets(dv), []);
  }
  {
    const dv = dvAs();
    const plan = await S.planSecurityRole(dv, valid(job()), ctx());
    delete plan.members; // a plan made by 1.11.53 or earlier
    await applyRefused(applied(plan, dv, { confirm: () => { throw new Error('asked first'); } }), /older toolkit/, 'stale_plan');
    assert.deepEqual(nonGets(dv), []);
  }
});

// 1.11.54 C1 review F1: the members were read once for the plan comparison and again, uncompared, as the picture "at the
// prompt", so a member added between those two reads passed both checks. The member added right after the plan
// comparison's read, before the prompt, must be refused, with nothing written.
test('remove and restore: a member added just after the plan comparison, before the prompt, is refused', async () => {
  const addAfterRead = (dv) => {
    const orig = dv.get.bind(dv);
    let done = false;
    dv.get = (p, o) => {
      const r = orig(p, o);
      if (!done && /^teams\([^)]*\)\/teammembership_association\?/.test(p)) { done = true; dv.data.members.push({ user: IDS.me, team: IDS.team }); }
      return r;
    };
  };
  {
    const dv = dvAs();
    const plan = await S.planSecurityRole(dv, valid(job()), ctx());
    addAfterRead(dv);
    await applyRefused(applied(plan, dv), /changed/, 'snapshot_moved');
    assert.deepEqual(nonGets(dv), []);
  }
  {
    const dv = dvAs();
    const { res } = await applied(await S.planSecurityRole(dv, valid(job()), ctx()), dv);
    const undo = await S.planSecurityRoleRevert(dv, entryFrom(res), ctx());
    dv.calls.length = 0;
    addAfterRead(dv);
    await applyRefused(applied(undo, dv), /changed/, 'snapshot_moved');
    assert.deepEqual(nonGets(dv), []);
  }
});

// 1.11.53 C1 review round 4 F1 (pool #6j9W5mRGM2wrHfxr): the role-copy, holder and team-member reads took only the first
// page. A fake that answers each of those reads in two pages (the first row, then the rest via @odata.nextLink) keeps
// page 1 identical while the change lands on page 2: the re-check after the Yes must still see it.
function paged(dv) {
  const PAGED = /(systemuserroles_association|teamroles_association|teammembership_association)\?|^roles\?\$select=roleid&\$filter=/;
  const orig = dv.get.bind(dv);
  dv.get = (p, o) => {
    const m = /^\/api\/data\/v9\.2\/__page2__\?of=(.*)$/.exec(p);
    if (m) return { value: (orig(decodeURIComponent(m[1]), o).value || []).slice(1) };
    const r = orig(p, o);
    if (PAGED.test(p) && r && Array.isArray(r.value)) return { ...r, value: r.value.slice(0, 1), '@odata.nextLink': `https://example.invalid/api/data/v9.2/__page2__?of=${encodeURIComponent(p)}` };
    return r;
  };
  return dv;
}

test('apply (remove and restore): the re-check after the Yes reads every page of holders and team members', async () => {
  const pageTwo = [
    ['a team holding the role gained a member (page 2)', (d) => { d.data.members.push({ user: IDS.me, team: IDS.team }); }],
    ['a person was given the role (page 2)', (d) => { d.data.userroles.push({ user: IDS.me, role: IDS.normal }); }],
  ];
  for (const [what, change] of pageTwo) {
    const dv = paged(dvAs());
    const plan = await S.planSecurityRole(dv, valid(job()), ctx());
    await applyRefused(applied(plan, dv, { confirm: () => { change(dv); return { approved: true }; } }), /Something changed while the approval was waiting/, 'snapshot_moved').catch((e) => { throw new Error(`remove, ${what}: ${e.message}`); });
    assert.deepEqual(nonGets(dv), [], what);
  }
  for (const [what, change] of pageTwo) {
    const dv = paged(dvAs());
    const { res } = await applied(await S.planSecurityRole(dv, valid(job()), ctx()), dv);
    const undo = await S.planSecurityRoleRevert(dv, entryFrom(res), ctx());
    dv.calls.length = 0;
    await applyRefused(applied(undo, dv, { confirm: () => { change(dv); return { approved: true }; } }), /Something changed while the approval was waiting/, 'snapshot_moved').catch((e) => { throw new Error(`restore, ${what}: ${e.message}`); });
    assert.deepEqual(nonGets(dv), [], what);
  }
});

test('apply (restore): a role that moved business unit after the undo was planned is refused before the prompt', async () => {
  const dv = dvAs();
  const { res } = await applied(await S.planSecurityRole(dv, valid(job()), ctx()), dv);
  const undo = await S.planSecurityRoleRevert(dv, entryFrom(res), ctx());
  assert.ok(undo.unit && undo.unit.id, 'the undo plan names the unit');
  dv.data.roles.find((r) => r.roleid === IDS.normal)._businessunitid_value = IDS.childBu;
  dv.calls.length = 0;
  await applyRefused(applied(undo, dv, { confirm: () => { throw new Error('asked first'); } }), /^'#_ SBRM Normal' is in another business unit than the plan read/, 'snapshot_moved');
  assert.deepEqual(nonGets(dv), []);
});

// Pool #6j4f9FMR4fFQG6fJ (12/12/26): the prompt's "also given by" was ONE merged list, so a removal of two privileges
// where a role gives only one read as if that role's holders kept both (live HGS 11/23: Meal Volunteer and a Hotfix
// role gave create on sbrm_mealcount but not on sbrm_waitlistcount). One clause per set of roles when they differ.
test('plan: the prompt names the other roles per privilege when they differ, and one merged list when they do not', async () => {
  const d = withNormal();
  d.roleprivs[IDS.mailRoleChild] = [{ name: 'prvReadsbrm_guest', depth: 'Basic' }];
  const dv = fakeIdentityDv({ email: 'admin@example.org', d });
  const plan = await S.planSecurityRole(dv, valid(job({ remove: [{ table: 'sbrm_guest', access: ['create', 'read'] }] })), ctx());
  assert.deepEqual(plan.severity.lines, ["Ends access: 1 person and 1 team holding '#_ SBRM Normal' lose create on sbrm_guest, read on sbrm_guest unless they hold another role giving it; create on sbrm_guest: also given by System Administrator (organization); read on sbrm_guest: also given by #_ sbrmapps Mail Guide (read) (organization) and System Administrator (organization)."]);
  // Two privileges with the same other roles (here none): one list, as before.
  const same = await S.planSecurityRole(dvAs(), valid(job({ remove: [{ table: 'sbrm_guest', access: ['write', 'append'] }] })), ctx());
  assert.match(same.severity.lines[0], /lose write on sbrm_guest, append on sbrm_guest unless they hold another role giving it; no other role gives it\.$/);
});

test('othersText: privileges with the same roles share a clause, none named says so, and a long list stays inside the prompt cut', () => {
  const SA = { name: 'System Administrator', depth: 'Global' };
  const mk = (pairs) => ({ also_given: pairs.map(([n, roles]) => ({ privilege_name: n, roles })) });
  assert.equal(S.othersText(mk([['prvCreatesbrm_guest', [SA]], ['prvAppendsbrm_guest', [SA]], ['prvReadsbrm_guest', []]])),
    'create on sbrm_guest and append on sbrm_guest: also given by System Administrator (organization); read on sbrm_guest: no other role gives it');
  // Two roles in a different order are the same set.
  const B = { name: '#_ B', depth: 'Local' };
  assert.equal(S.othersText(mk([['prvCreatesbrm_guest', [SA, B]], ['prvReadsbrm_guest', [B, SA]]])), 'also given by System Administrator (organization) and #_ B (businessunit)');
  // 14 privileges, each with its own six long-named roles: the line is cut to fit, and says where the rest is.
  const long = (i) => Array.from({ length: 6 }, (_, j) => ({ name: `#_ SBRM A Rather Long Role Name Number ${i}-${j}`, depth: 'Basic' }));
  const text = S.othersText(mk(Array.from({ length: 14 }, (_, i) => [`prvCreatesbrm_table${i}`, long(i)])));
  assert.ok(text.length <= 420, `${text.length} characters`);
  assert.match(text, /^create on sbrm_table0: also given by #_ SBRM A Rather Long Role Name Number 0-0 \(user\) and 5 more roles; /);
  assert.match(text, /; the other roles for \d+ more privileges: see the plan's details$/);
  const shown = (text.match(/: also given by /g) || []).length;
  assert.ok(text.endsWith(`the other roles for ${14 - shown} more privileges: see the plan's details`), text);
});

test('othersText: too long at three roles a clause but not at one, every privilege keeps its clause at one role each', () => {
  const mk = (pairs) => ({ also_given: pairs.map(([n, roles]) => ({ privilege_name: n, roles })) });
  const long = (i) => Array.from({ length: 6 }, (_, j) => ({ name: `#_ SBRM A Rather Long Role Name Number ${i}-${j}`, depth: 'Basic' }));
  const text = S.othersText(mk(Array.from({ length: 3 }, (_, i) => [`prvCreatesbrm_table${i}`, long(i)])));
  assert.equal(text, [0, 1, 2].map((i) => `create on sbrm_table${i}: also given by #_ SBRM A Rather Long Role Name Number ${i}-0 (user) and 5 more roles`).join('; '));
});

// 1.11.53 C1 review F1: the one-list case (every privilege has the same other roles) kept up to five names with no cap,
// so five 90-character role names ran past OTHERS_MAX. It now keeps to 420 too: five names, then three, then one.
test('othersText: one shared list keeps to 420 characters as well, naming fewer roles and counting the rest', () => {
  const mk = (pairs) => ({ also_given: pairs.map(([n, roles]) => ({ privilege_name: n, roles })) });
  const wide = Array.from({ length: 6 }, (_, j) => ({ name: `#_ SBRM ${'Very Long Role Name '.repeat(4)}${j}`.slice(0, 90), depth: 'Global' }));
  const one = S.othersText(mk([['prvCreatesbrm_guest', wide]]));
  assert.ok(one.length <= 420, `${one.length} characters`);
  assert.match(one, /^also given by .+ and \d+ more roles$/);
  const shown = one.slice('also given by '.length).split(/, | and (?!\d+ more)/).filter((s) => !/^\d+ more roles$/.test(s)).length;
  const counted = Number(/ and (\d+) more roles$/.exec(one)[1]);
  assert.equal(shown + counted, 6, one);
  // Short names: unchanged, all five shown.
  const SA = { name: 'System Administrator', depth: 'Global' };
  assert.equal(S.othersText(mk([['prvReadsbrm_guest', [SA]]])), 'also given by System Administrator (organization)');
});

// Pool #6j9WcPGC4QJ4w96r: a read-back that throws after every call landed is "read-back failed", never "failed"; a
// call that itself fails part-way still says how far it got.
test('a removal or a give-back that went through but could not be read back is never logged as failed', async () => {
  const { readsFailAfter, READ_BACK_FAILED } = require('./reads_fail_after');
  const J = () => valid(job({ remove: [{ table: 'sbrm_guest', access: ['create', 'append'] }] }));
  let dv = dvAs();
  const plan = await S.planSecurityRole(dv, J(), ctx());
  readsFailAfter(dv, 'removeRolePrivilege');
  let { res } = await applied(plan, dv);
  assert.equal(res.outcome, 'applied with problems');
  assert.match(res.entry.rows[0].outcome, READ_BACK_FAILED, 'remove');

  dv = dvAs();
  const done = await applied(await S.planSecurityRole(dv, J(), ctx()), dv);
  const undo = await S.planSecurityRoleRevert(dv, entryFrom(done.res), ctx());
  readsFailAfter(dv, 'addRolePrivileges');
  ({ res } = await applied(undo, dv));
  assert.match(res.entry.rows[0].outcome, READ_BACK_FAILED, 'restore');

  dv = dvAs();
  const p3 = await S.planSecurityRole(dv, J(), ctx());
  const rm = dv.removeRolePrivilege.bind(dv);
  let n = 0;
  dv.removeRolePrivilege = (...a) => { n += 1; if (n === 2) throw new Error('the platform refused'); return rm(...a); };
  ({ res } = await applied(p3, dv));
  assert.match(res.entry.rows[0].outcome, /^failed: the platform refused \(1 of 2 taken off before it stopped\)/);
});

// 1.11.55 C1 review round 2 F6: a role looked up by its name is looked for on every page.
test('a role whose root is on page 2 of the name lookup, behind a business unit copy, is found', async () => {
  const dv = dvAs();
  const root = dv.data.roles.find((r) => r.roleid === IDS.normal);
  dv.data.roles.unshift({ ...root, roleid: 'b2000000-0000-0000-0000-0000000000aa', _parentrootroleid_value: IDS.normal, _businessunitid_value: IDS.childBu });
  const orig = dv.get.bind(dv);
  let paged = 0;
  dv.get = (p, o) => {
    const m = /^\/api\/data\/v9\.2\/__page2__\?of=(.*)$/.exec(p);
    if (m) return { value: orig(decodeURIComponent(m[1]), o).value.slice(1) };
    const r = orig(p, o);
    if (!/^roles\?\$select=roleid,name/.test(p)) return r;
    paged += 1;
    return { ...r, value: r.value.slice(0, 1), '@odata.nextLink': `https://example.invalid/api/data/v9.2/__page2__?of=${encodeURIComponent(p)}` };
  };
  const plan = await S.planSecurityRole(dv, valid(job()), ctx());
  assert.ok(paged > 0);
  assert.ok(JSON.stringify(plan).includes(IDS.normal));
});

// 1.11.55 C1 review round 3 F6: who else gives a privilege is read to the last page, so the approval never leaves a role out.
test('plan: the roles that also give a privilege are read on every page', async () => {
  const remove = [{ table: 'sbrm_guest', access: ['create', 'read', 'write'] }];
  const plain = await S.planSecurityRole(fakeIdentityDv({ email: 'admin@example.org', d: withCaseManagement() }), valid(job({ remove })), ctx());
  const dv = fakeIdentityDv({ email: 'admin@example.org', d: withCaseManagement() });
  const orig = dv.get.bind(dv);
  dv.get = (p, o) => {
    const m = /^\/api\/data\/v9\.2\/__page2__\?of=(.*)$/.exec(p);
    if (m) return { value: orig(decodeURIComponent(m[1]), o).value.slice(1) };
    const r = orig(p, o);
    return p.startsWith('roleprivilegescollection?$select=roleid,') ? { ...r, value: r.value.slice(0, 1), '@odata.nextLink': `https://example.invalid/api/data/v9.2/__page2__?of=${encodeURIComponent(p)}` } : r;
  };
  const plan = await S.planSecurityRole(dv, valid(job({ remove })), ctx());
  assert.ok(plain.also_given.some((x) => x.roles.length > 1));
  assert.deepEqual(plan.also_given, plain.also_given);
});
