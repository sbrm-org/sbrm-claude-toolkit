'use strict';
// Privileges GIVEN to an existing SBRM security role (kind "securityrole", action "add", 1.11.52; Dylan 12/8/26 "Can't
// we add this to be able to do this through the toolkit?" then "yes"), the mirror of "remove" (1.11.43), on a fake
// Dataverse (test/fake_identity.js, withCaseManagement). First case: case managers given full guest-merge access.
// Rules (Dylan 12/8/26): organization-wide Create and Write only on ORGANIZATION-OWNED tables (where no narrower depth
// exists); business unit or narrower on every other table; never Delete, Assign or Share at organization; never the
// security and code tables, a Microsoft role or the Flow Writer role. v1 gives only privileges the role does not hold
// (raising a depth is not built). The prompt names who gains it, team members included. The undo takes off exactly
// what the add gave, while the role is as the add left it.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sbrmdv-secrole-add-'));
process.env.SBRM_DV_HOME = path.join(HOME, 'store');

const S = require('../lib/securityrole');
const { fakeIdentityDv, withCaseManagement, IDS, ENVS, ACCESS, pid } = require('./fake_identity');

const ROLE = '#_ SBRM Case Management';
const dvAs = (email = 'admin@example.org', over = {}) => fakeIdentityDv({ email, d: withCaseManagement(), ...over });
const ctx = (over = {}) => ({ envs: ENVS, access: ACCESS, warnRows: 50, ...over });

// The real 12/8 job's shape: organization-owned reads/writes, notes at business unit, document locations organization-wide
// (the named exception, Dylan 12/8/26: that table offers only user or organization).
const CM_ADD = [
  { table: 'sbrm_hmisenrollment', access: ['read', 'write', 'append'], depth: 'organization' },
  { table: 'annotation', access: ['create', 'write', 'append'], depth: 'businessunit' },
  { table: 'sharepointdocumentlocation', access: ['write', 'append'], depth: 'organization' },
];
const orgWrites = (add) => add.reduce((n, p) => n + (p.depth === 'organization' ? (p.access || []).filter((a) => a === 'create' || a === 'write' || a === 'append').length : 0), 0);
function job(over = {}) {
  const add = over.add || CM_ADD;
  const count = add.reduce((n, p) => n + (Array.isArray(p.access) ? p.access.length : 0), 0);
  const role = over.role || ROLE;
  return {
    contract: 'sbrm-dv-job/1', kind: 'securityrole', env: 'hgs', role, add, source: 'claude-session',
    reason: 'Case managers merge duplicate guests themselves (Dylan 12/8/26).',
    intent: { verb: 'securityrole', role, action: 'add', privileges: count, organization_writes: orgWrites(add) },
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
const held = (dv) => dv.data.roleprivs[IDS.cm].map((p) => `${p.name}@${p.depth}`).sort();
const entryFrom = (res) => JSON.parse(JSON.stringify(res.entry));
const CM_NAMES = ['prvReadsbrm_hmisenrollment', 'prvWritesbrm_hmisenrollment', 'prvAppendsbrm_hmisenrollment',
  'prvCreateNote', 'prvWriteNote', 'prvAppendNote', 'prvWriteSharePointDocumentLocation', 'prvAppendSharePointDocumentLocation'];

let fileN = 0;
// A change found BEFORE the prompt is refused before the person is asked (no approval spent on a plan that cannot be
// written); the checks after the Yes are a second line, not the first.
const noAsk = () => { throw new Error('asked for approval on a plan that should have been refused first'); };
async function applied(plan, dv, over = {}) {
  fileN += 1;
  const file = path.join(HOME, `plan-${fileN}.json`);
  fs.writeFileSync(file, '{}');
  const shown = [];
  const res = await S.applySecurityRole({ ...plan, created: new Date().toISOString() }, {
    access: ACCESS, connect: () => dv, confirm: (x) => { shown.push(x); return { approved: true }; }, ...over,
  }, { id: `20261208-1500${String(fileN).padStart(2, '0')}-abcdef02`, file, fs });
  return { res, shown, fileGone: !fs.existsSync(file) };
}

// ---------- the job file ----------

test('validate: role + add pass; new-role keys, a second action, the depth rule, protected tables, other roles and intent are checked', () => {
  const j = valid(job());
  assert.equal(j.action, 'add');
  assert.equal(j.role, ROLE);
  assert.deepEqual(j.add, CM_ADD);
  const fw = '#_ toolkit Flow Writer';
  const cases = [
    [{ name: '#_ x' }, /"name" belongs to a NEW role/],
    [{ privileges: [{ table: 'contact', access: ['read'], depth: 'user' }] }, /"privileges" belongs to a NEW role/],
    [{ writes: true }, /"writes" belongs to a NEW role/],
    [{ remove: [{ table: 'sbrm_guest', access: ['read'] }] }, /one job either adds or removes privileges, not both/],
    [{ role: 'System Administrator', intent: { verb: 'securityrole', role: 'System Administrator', action: 'add', privileges: 8, organization_writes: 4 } }, /"role" may not be System Administrator/],
    [{ role: 'Basic User', intent: { verb: 'securityrole', role: 'Basic User', action: 'add', privileges: 8, organization_writes: 4 } }, /"role" must be one of SBRM's own roles/],
    [{ role: fw, intent: { verb: 'securityrole', role: fw, action: 'add', privileges: 8, organization_writes: 4 } }, /the Flow Writer role is changed only by making it again/],
    [{ add: [] }, /"add" must list 1 to 50 tables/],
    [{ add: undefined, role: ROLE }, /"add" must list 1 to 50 tables|unknown|remove/],
    [{ add: ['sbrm_guest'] }, /add 1: must be an object/],
    [{ add: [{ table: 'sbrm_guest', access: ['read'], depth: 'user', extra: 1 }] }, /add 1: unknown key "extra"/],
    [{ add: [{ table: 'Bad Table', access: ['read'], depth: 'user' }] }, /add 1: "table" must be the table's logical name/],
    [{ add: [{ table: 'sbrm_guest', access: [], depth: 'user' }] }, /add 1: "access" must list one or more of/],
    [{ add: [{ table: 'sbrm_guest', access: ['read', 'read'], depth: 'user' }] }, /none twice/],
    [{ add: [{ table: 'sbrm_guest', access: ['read'], depth: 'everyone' }] }, /add 1: "depth" must be one of user, businessunit, parentchild, organization/],
    [{ add: [{ table: 'sbrm_guest', access: ['read'] }] }, /add 1: "depth" must be one of/],
    [{ add: [{ table: 'sbrm_guest', access: ['read'], depth: 'user' }, { table: 'SBRM_Guest', access: ['write'], depth: 'user' }] }, /add 2: sbrm_guest appears more than once/],
    [{ add: [{ table: 'sbrm_hmisenrollment', access: ['delete'], depth: 'organization' }] }, /add 1: delete at organization depth is never given to an existing role/],
    [{ add: [{ table: 'sbrm_guest', access: ['assign', 'share'], depth: 'organization' }] }, /add 1: assign, share at organization depth is never given to an existing role/],
    [{ add: [{ table: 'sbrm_guest', access: ['delete'], depth: 'parentchild' }] }, /add 1: delete at parentchild depth is never given to an existing role/],
    [{ add: [{ table: 'sbrm_guest', access: ['create', 'append'], depth: 'parentchild' }] }, /add 1: create, append at parentchild depth is never given to an existing role/],
    [{ add: [{ table: 'role', access: ['read'], depth: 'organization' }] }, /add 1: role decides who can do what or runs code/],
    [{ add: [{ table: 'sbrm_dataversewritelog', access: ['read'], depth: 'user' }] }, /sbrm_dataversewritelog decides who can do what or runs code/],
    [{ intent: undefined }, /"intent" is required/],
    [{ intent: { verb: 'role', role: ROLE, action: 'add', privileges: 8, organization_writes: 4 } }, /intent does not match.*verb says "role"/],
    [{ intent: { verb: 'securityrole', role: ROLE, action: 'remove', privileges: 8, organization_writes: 4 } }, /intent does not match.*action says "remove"/],
    [{ intent: { verb: 'securityrole', role: '#_ other', action: 'add', privileges: 8, organization_writes: 4 } }, /intent does not match.*intent names the role "#_ other"/],
    [{ intent: { verb: 'securityrole', role: ROLE, action: 'add', privileges: 7, organization_writes: 4 } }, /intent does not match.*intent says 7 privileges, the file adds 8/],
    [{ intent: { verb: 'securityrole', role: ROLE, action: 'add', privileges: 8, organization_writes: 0 } }, /intent does not match.*intent says 0 organization-wide create, write or append, the file asks for 4/],
    [{ intent: { verb: 'securityrole', role: ROLE, action: 'add', privileges: 8 } }, /intent does not match.*intent says undefined organization-wide/],
    [{ intent: { verb: 'securityrole', role: ROLE, action: 'add', privileges: 8, organization_writes: 4, extra: 1 } }, /intent does not match.*unknown key "extra"/],
  ];
  for (const [over, re] of cases) {
    const errs = errorsOf({ ...job(), ...over });
    assert.ok(errs.some((e) => re.test(e)), `${JSON.stringify(over).slice(0, 100)}: ${errs.join(' | ')}`);
  }
  // Create and write at organization depth pass validation (the table's ownership is checked at plan, from metadata).
  valid(job({ add: [{ table: 'sbrm_hmisenrollment', access: ['create', 'write'], depth: 'organization' }] }));
  // The older paths are untouched: a remove job and a new-role job still validate as before.
  assert.equal(valid({ ...job(), add: undefined, remove: [{ table: 'sbrm_guest', access: ['write'] }], intent: { verb: 'securityrole', role: ROLE, action: 'remove', privileges: 1 } }).action, 'remove');
  const nr = S.validateSecurityRoleJob({ contract: 'sbrm-dv-job/1', kind: 'securityrole', env: 'hgs', name: '#_ x', privileges: [{ table: 'sbrm_guest', access: ['write'], depth: 'organization' }], writes: true, source: 's', reason: 'r', intent: { verb: 'securityrole', name: '#_ x', privileges: 1, writes: true } }, { envs: ENVS });
  assert.ok(nr.errors.some((e) => /write at organization depth is never given here/.test(e)), 'a NEW role still never gets organization-wide write');
});

// ---------- plan ----------

test('plan: reads only; each privilege resolved from metadata (notes are prv*Note); team members are named; the organization-wide writes get their own line', async () => {
  const dv = dvAs();
  const plan = await S.planSecurityRole(dv, valid(job()), ctx());
  assert.deepEqual(nonGets(dv), [], 'a plan only reads');
  assert.equal(plan.action, 'add');
  assert.equal(plan.name, ROLE);
  assert.equal(plan.role_id, IDS.cm);
  assert.equal(plan.unit.id, IDS.rootBu);
  assert.equal(plan.need, 'admin');
  assert.deepEqual(plan.privileges.map((r) => [r.table, r.access, r.privilege_name, r.privilege_id, r.depth, r.depth_word]), [
    ['sbrm_hmisenrollment', 'read', 'prvReadsbrm_hmisenrollment', pid('prvReadsbrm_hmisenrollment'), 'Global', 'organization'],
    ['sbrm_hmisenrollment', 'write', 'prvWritesbrm_hmisenrollment', pid('prvWritesbrm_hmisenrollment'), 'Global', 'organization'],
    ['sbrm_hmisenrollment', 'append', 'prvAppendsbrm_hmisenrollment', pid('prvAppendsbrm_hmisenrollment'), 'Global', 'organization'],
    ['annotation', 'create', 'prvCreateNote', pid('prvCreateNote'), 'Local', 'businessunit'],
    ['annotation', 'write', 'prvWriteNote', pid('prvWriteNote'), 'Local', 'businessunit'],
    ['annotation', 'append', 'prvAppendNote', pid('prvAppendNote'), 'Local', 'businessunit'],
    ['sharepointdocumentlocation', 'write', 'prvWriteSharePointDocumentLocation', pid('prvWriteSharePointDocumentLocation'), 'Global', 'organization'],
    ['sharepointdocumentlocation', 'append', 'prvAppendSharePointDocumentLocation', pid('prvAppendSharePointDocumentLocation'), 'Global', 'organization'],
  ]);
  assert.equal(plan.before.length, 3, 'the whole role as read, for the apply-time check');
  assert.deepEqual(plan.holders.teams, ['Homeless Case Management']);
  assert.deepEqual(plan.holders.people, []);
  // Who the team-held role reaches: enabled members by name, disabled ones counted.
  assert.deepEqual(plan.members, [{ team: 'Homeless Case Management', people: ['Blake Wood', 'Tim Molloy'], disabled: 1,
    ids: [IDS.blake, `${IDS.gone}:disabled`, IDS.tim].sort() }]);
  // An add never reads which other roles give each privilege (12/8/26: that read ran past 10 minutes in HGS).
  assert.equal(plan.also_given, undefined);
  assert.deepEqual(dv.calls.filter((c) => /roleprivilegescollection/.test(c.path || '')), [], 'no other-roles read');
  // The prompt shows the headline and these lines: who gains what, and the organization-wide writes on their own.
  assert.equal(plan.severity.gives.length, 3);
  assert.match(plan.severity.gives[0], /^2 people \(through the team Homeless Case Management: Blake Wood, Tim Molloy\) holding '#_ SBRM Case Management' gain read on sbrm_hmisenrollment \(organization\), write on sbrm_hmisenrollment \(organization\), append on sbrm_hmisenrollment \(organization\), create on annotation \(businessunit\)/);
  assert.match(plan.severity.gives[1], /^organization-wide write, append on sbrm_hmisenrollment, an organization-owned table \(Dylan's 12\/8\/26 rule\): everyone holding the role can change every row of it$/);
  assert.match(plan.severity.gives[2], /^organization-wide write, append on sharepointdocumentlocation, the named exception for Document Locations \(Dylan's 12\/8\/26 rule\): everyone holding the role can change every row of it$/);
  const s = S.securityRoleSummary(plan);
  assert.match(s, /Give 8 privileges to the security role '#_ SBRM Case Management' in the HGS apps/);
  assert.match(s, /sbrm_hmisenrollment: read \(organization\)/);
  assert.match(s, /annotation: create \(businessunit\)/);
  assert.match(s, /Held by: 1 team \(teams: Homeless Case Management\)/);
  assert.match(s, /Homeless Case Management: Blake Wood, Tim Molloy \(and 1 disabled account\)/);
  assert.match(s, /Can be undone with revert \(it takes off exactly these/);
  const d = S.securityRoleDetail(plan, { id: 'p1' });
  assert.match(d, /add prvCreateNote at Local \(/);
  assert.match(d, /Team members: Homeless Case Management: Blake Wood, Tim Molloy; disabled: 1/);
});

test('plan: refused for a privilege already held, organization-wide write on a table that is not organization-owned, a shared privilege, a depth the table does not take, a missing or Microsoft role, and below admin', async () => {
  // Already held (any depth): v1 never changes a depth.
  await refused(S.planSecurityRole(dvAs(), valid(job({ add: [{ table: 'sbrm_guest', access: ['read'], depth: 'user' }] })), ctx()),
    /'#_ SBRM Case Management' already gives read on sbrm_guest \(organization\); this adds only privileges the role does not hold \(changing a depth is not built\)/, 'invalid_job');
  // Organization-wide write on a USER-owned table.
  await refused(S.planSecurityRole(dvAs(), valid(job({ add: [{ table: 'sbrm_bednight', access: ['write'], depth: 'organization' }] })), ctx()),
    /write on sbrm_bednight at organization depth: organization-wide create, write and append go only on organization-owned tables, and write and append on Document Locations by name \(Dylan 12\/8\/26\); sbrm_bednight takes businessunit or narrower/, 'invalid_job');
  // A table that reads organization-owned but still takes a narrower depth is not one the rule covers.
  let dv = dvAs();
  dv.data.tables.sbrm_hmisenrollment.Privileges.forEach((p) => { p.CanBeLocal = true; });
  await refused(S.planSecurityRole(dv, valid(job({ add: [{ table: 'sbrm_hmisenrollment', access: ['create'], depth: 'organization' }] })), ctx()),
    /create on sbrm_hmisenrollment at organization depth: organization-wide create, write and append go only on organization-owned tables/, 'invalid_job');
  // Read and append-to at organization: allowed on any table that takes the depth. Append is ruled with create and write.
  const wide = await S.planSecurityRole(dvAs(), valid(job({ add: [{ table: 'contact', access: ['read', 'appendto'], depth: 'organization' }] })), ctx());
  assert.deepEqual(wide.privileges.map((r) => [r.access, r.depth]), [['read', 'Global'], ['appendto', 'Global']]);
  assert.equal(wide.severity.gives.length, 1, 'no organization-wide write line when nothing write-class is organization-wide');
  await refused(S.planSecurityRole(dvAs(), valid(job({ add: [{ table: 'sbrm_bednight', access: ['append'], depth: 'organization' }] })), ctx()),
    /append on sbrm_bednight at organization depth: organization-wide create, write and append go only on organization-owned tables/, 'invalid_job');
  // The Document Locations exception is write and append only, organization only, and only while the table offers
  // nothing between user and organization.
  // (create made user-or-organization too, so only the exception's own access list can refuse it)
  dv = dvAs();
  dv.data.tables.sharepointdocumentlocation.Privileges.forEach((p) => { p.CanBeLocal = false; p.CanBeDeep = false; });
  await refused(S.planSecurityRole(dv, valid(job({ add: [{ table: 'sharepointdocumentlocation', access: ['create'], depth: 'organization' }] })), ctx()),
    /create on sharepointdocumentlocation at organization depth: organization-wide create, write and append go only on organization-owned tables, and write and append on Document Locations by name/, 'invalid_job');
  dv = dvAs();
  dv.data.tables.sharepointdocumentlocation.Privileges.forEach((p) => { p.CanBeLocal = true; });
  await refused(S.planSecurityRole(dv, valid(job({ add: [{ table: 'sharepointdocumentlocation', access: ['write'], depth: 'organization' }] })), ctx()),
    /write on sharepointdocumentlocation at organization depth: organization-wide create, write and append go only/, 'invalid_job');
  // The exception is by name: another user-owned table offering only user or organization is still refused.
  dv = dvAs();
  dv.data.tables.sbrm_bednight.Privileges.forEach((p) => { p.CanBeLocal = false; p.CanBeDeep = false; });
  await refused(S.planSecurityRole(dv, valid(job({ add: [{ table: 'sbrm_bednight', access: ['write'], depth: 'organization' }] })), ctx()),
    /write on sbrm_bednight at organization depth: organization-wide create, write and append go only/, 'invalid_job');
  // A shared privilege (every activity table shares prv*Activity).
  await refused(S.planSecurityRole(dvAs(), valid(job({ add: [{ table: 'task', access: ['create'], depth: 'user' }] })), ctx()),
    /create on task is the privilege prvCreateActivity, which is not task's own \(it covers other tables too\); change it in the admin center/, 'invalid_job');
  // An organization-owned table at a narrower depth.
  await refused(S.planSecurityRole(dvAs(), valid(job({ add: [{ table: 'sbrm_hmisenrollment', access: ['read'], depth: 'businessunit' }] })), ctx()),
    /read on sbrm_hmisenrollment cannot be given at businessunit depth \(an organization-owned table\); it allows organization/, 'invalid_job');
  // Every problem at once; an unknown table; still only reads.
  dv = dvAs();
  await refused(S.planSecurityRole(dv, valid(job({ add: [{ table: 'sbrm_nope', access: ['read'], depth: 'user' }, { table: 'sbrm_guest', access: ['write'], depth: 'user' }] })), ctx()),
    /there is no table named sbrm_nope[\s\S]*already gives write on sbrm_guest/, 'invalid_job');
  assert.deepEqual(nonGets(dv), []);
  await refused(S.planSecurityRole(dvAs(), valid(job({ role: '#_ Nobody', intent: { verb: 'securityrole', role: '#_ Nobody', action: 'add', privileges: 8, organization_writes: 4 } })), ctx()), /there is no security role named '#_ Nobody'/, 'invalid_job');
  dv = dvAs();
  dv.data.roles.find((r) => r.roleid === IDS.cm).ismanaged = true;
  await refused(S.planSecurityRole(dv, valid(job()), ctx()), /is a Microsoft \(managed\) role; it is never changed here/, 'invalid_job');
  await refused(S.planSecurityRole(dvAs('dev@example.org', { userId: IDS.tim }), valid(job()), ctx()), /takes admin access; .* has develop/, 'not_permitted');
});

// ---------- apply ----------

test('apply: one call gives exactly the planned privileges at the business unit of the role, and the read-back shows the role whole', async () => {
  const dv = dvAs();
  const plan = await S.planSecurityRole(dv, valid(job()), ctx());
  const before = held(dv);
  dv.calls.length = 0;
  const { res, shown, fileGone } = await applied(plan, dv);
  assert.equal(res.outcome, 'applied');
  assert.equal(res.written, 1);
  assert.ok(fileGone, 'the plan file is used up');
  const w = nonGets(dv);
  assert.equal(w.length, 1);
  assert.equal(w[0].verb, 'addRolePrivileges');
  assert.equal(w[0].roleId, IDS.cm);
  assert.deepEqual(w[0].privileges, plan.privileges.map((r) => ({ PrivilegeId: r.privilege_id, Depth: r.depth, BusinessUnitId: IDS.rootBu })));
  assert.deepEqual(held(dv), [...before, ...plan.privileges.map((r) => `${r.privilege_name}@${r.depth}`)].sort());
  const row = res.entry.rows[0];
  assert.equal(row.action, 'add');
  assert.equal(row.id, IDS.cm);
  assert.equal(row.outcome, 'written');
  assert.equal(row.before.privileges.length, 3);
  assert.equal(row.after.privileges.length, 11);
  assert.deepEqual(row.held_by.teams, ['Homeless Case Management']);
  assert.equal(shown.length, 1);
  assert.match(shown[0].title, /approve giving privileges to this security role in the HGS apps/);
  assert.match(shown[0].summaryText, /Give 8 privileges/);
  assert.equal(res.entry.action, 'add');
  assert.match(res.entry.headline, /Give 8 privileges to the security role/);
});

test('apply: the read-back catches a privilege not given or one that appeared; a lost answer is decided by the read-back; a failed call is logged as failed', async () => {
  let dv = dvAs();
  let plan = await S.planSecurityRole(dv, valid(job()), ctx());
  dv.privsDrop = 'prvWriteNote';
  let { res } = await applied(plan, dv);
  assert.equal(res.outcome, 'applied with problems');
  assert.equal(res.written, 0);
  assert.match(res.entry.rows[0].outcome, /read-back mismatch: .*prvWriteNote \(Local\) missing/);

  dv = dvAs();
  plan = await S.planSecurityRole(dv, valid(job()), ctx());
  dv.privsExtra = 'prvDeletesbrm_guest';
  ({ res } = await applied(plan, dv));
  assert.match(res.entry.rows[0].outcome, /read-back mismatch: .*unexpected prvDeletesbrm_guest \(Global\)/);

  // The call lands but its answer is lost: the read-back decides.
  dv = dvAs();
  plan = await S.planSecurityRole(dv, valid(job()), ctx());
  const real = dv.addRolePrivileges;
  dv.addRolePrivileges = (roleId, privileges) => { real(roleId, privileges); throw new Error('timed out'); };
  ({ res } = await applied(plan, dv));
  assert.equal(res.outcome, 'applied');
  assert.match(res.entry.rows[0].notes[0], /answer was lost \(timed out\), but the role reads back exactly as asked/);

  dv = dvAs();
  plan = await S.planSecurityRole(dv, valid(job()), ctx());
  dv.failOn = 'addRolePrivileges';
  ({ res } = await applied(plan, dv));
  assert.equal(res.outcome, 'applied with problems');
  assert.match(res.entry.rows[0].outcome, /^failed: Privilege add failed/);
  assert.equal(res.entry.rows[0].after.privileges.length, 3);
});

test('apply: refused when the role, its members or the tables moved since the plan or while the approval waited; on tamper; cancelled writes nothing', async () => {
  let dv = dvAs();
  let plan = await S.planSecurityRole(dv, valid(job()), ctx());
  dv.data.roleprivs[IDS.cm].push({ name: 'prvReadcontact', depth: 'Basic' });
  await applyRefused(applied(plan, dv), /privileges changed since the plan/, 'snapshot_moved');
  assert.deepEqual(nonGets(dv), []);

  // A new team member since the plan: the approval was for another set of people.
  dv = dvAs();
  plan = await S.planSecurityRole(dv, valid(job()), ctx());
  dv.data.members.push({ user: IDS.me, team: IDS.cmTeam });
  await applyRefused(applied(plan, dv), /who holds the role '#_ SBRM Case Management'.* changed since the plan/, 'snapshot_moved');
  assert.deepEqual(nonGets(dv), []);

  // The table stopped being organization-only since the plan: the organization-wide write is checked again.
  dv = dvAs();
  plan = await S.planSecurityRole(dv, valid(job()), ctx());
  dv.data.tables.sbrm_hmisenrollment.OwnershipType = 'UserOwned';
  await applyRefused(applied(plan, dv, { confirm: noAsk }), /^(?!Something changed)[\s\S]*write on sbrm_hmisenrollment at organization depth: organization-wide create, write and append go only on organization-owned tables/, 'snapshot_moved');
  assert.deepEqual(nonGets(dv), []);

  // The prompt can wait minutes: a change made meanwhile stops the write.
  dv = dvAs();
  plan = await S.planSecurityRole(dv, valid(job()), ctx());
  const moved = dv;
  await applyRefused(applied(plan, dv, { confirm: () => { moved.data.roleprivs[IDS.cm].push({ name: 'prvReadcontact', depth: 'Basic' }); return { approved: true }; } }),
    /Something changed while the approval was waiting: .*privileges changed since the plan/, 'snapshot_moved');
  assert.deepEqual(nonGets(dv), []);
  // Review 12/8 F1: everything checked before the prompt is checked again after the Yes: a new team member, a table
  // that stopped being organization-only, the role's business unit.
  const waits = [
    [(d) => { d.data.members.push({ user: IDS.me, team: IDS.cmTeam }); }, /Something changed while the approval was waiting: who holds the role '#_ SBRM Case Management', or the members of a team holding it, changed/],
    [(d) => { d.data.tables.sbrm_hmisenrollment.OwnershipType = 'UserOwned'; }, /Something changed while the approval was waiting: since the plan: write on sbrm_hmisenrollment at organization depth/],
    [(d) => { d.data.roles.find((r) => r.roleid === IDS.cm)._businessunitid_value = IDS.childBu; }, /Something changed while the approval was waiting: '#_ SBRM Case Management' is in another business unit/],
  ];
  for (const [change, re] of waits) {
    dv = dvAs();
    plan = await S.planSecurityRole(dv, valid(job()), ctx());
    const d = dv;
    await applyRefused(applied(plan, dv, { confirm: () => { change(d); return { approved: true }; } }), re, 'snapshot_moved');
    assert.deepEqual(nonGets(dv), []);
  }
  // Review 12/8 F3: a member swapped for another account of the SAME name, or one disabled account for another, is a
  // change (names and counts alone would match).
  dv = dvAs();
  plan = await S.planSecurityRole(dv, valid(job()), ctx());
  dv.data.systemusers.find((u) => u.systemuserid === IDS.me).fullname = 'Blake Wood';
  dv.data.members.find((m) => m.user === IDS.blake).user = IDS.me;
  await applyRefused(applied(plan, dv), /who holds the role '#_ SBRM Case Management'.* changed since the plan/, 'snapshot_moved');
  dv = dvAs();
  plan = await S.planSecurityRole(dv, valid(job()), ctx());
  const other = '0d000000-0000-0000-0000-0000000000aa';
  dv.data.systemusers.push({ ...dv.data.systemusers.find((u) => u.systemuserid === IDS.gone), systemuserid: other, fullname: 'Another Former' });
  dv.data.members.find((m) => m.user === IDS.gone).user = other;
  await applyRefused(applied(plan, dv), /who holds the role '#_ SBRM Case Management'.* changed since the plan/, 'snapshot_moved');
  assert.deepEqual(nonGets(dv), []);

  dv = dvAs();
  plan = await S.planSecurityRole(dv, valid(job()), ctx());
  const file = path.join(HOME, 'z.json');
  fs.writeFileSync(file, '{}');
  const deps = { access: ACCESS, connect: () => dv, confirm: noAsk };
  const fresh = { ...plan, created: new Date().toISOString() };
  const p0 = plan.privileges[0];
  const tamper = [
    { role_id: 'x' }, { before: undefined }, { holders: undefined }, { members: undefined }, { unit: { id: 'x' } }, { privileges: [] },
    { privileges: [{ ...p0, privilege_id: 'x' }] },
    { privileges: [{ ...p0, access: 'peek' }] },
    { privileges: [{ ...p0, depth: 'Everything' }] },
    { privileges: [{ ...p0, depth_word: 'user' }] },
    { privileges: [{ ...p0, table: 'role' }] },
    { privileges: [{ ...p0, table: 'Bad Table' }] },
    { privileges: [{ ...p0, access: 'delete' }] },
    { privileges: [{ ...p0, access: 'share' }] },
    { privileges: [{ ...p0, access: 'assign' }] },
  ];
  for (const bad of tamper) {
    await applyRefused(S.applySecurityRole({ ...fresh, ...bad }, deps, { id: 'p', file, fs }), /no security role plan writes/, 'plan_tampered');
  }
  // A plan naming another business unit than the role's (the privileges would be given there).
  await applyRefused(S.applySecurityRole({ ...fresh, unit: { id: IDS.childBu } }, deps, { id: 'p', file, fs }), /is in another business unit than the plan read/, 'snapshot_moved');
  // A row that names another privilege than its table's metadata gives.
  await applyRefused(S.applySecurityRole({ ...fresh, privileges: [{ ...p0, privilege_id: pid('prvReadsbrm_bednight') }] }, deps, { id: 'p', file, fs }), /is not the privilege the plan names/, 'plan_tampered');
  await applyRefused(S.applySecurityRole({ ...fresh, created: new Date(Date.now() - 25 * 3600 * 1000).toISOString() }, deps, { id: 'p', file, fs }), /more than 24 hours old/, 'stale_plan');
  assert.deepEqual(nonGets(dv), []);
  const { res } = await applied(plan, dv, { confirm: () => ({ approved: false }) });
  assert.equal(res.outcome, 'cancelled');
  assert.deepEqual(nonGets(dv), []);
});

// ---------- revert ----------

test('revert: takes off exactly what the add gave, while the role is as the add left it; that undo is itself undone by giving them back', async () => {
  const dv = dvAs();
  const whole = held(dv);
  const { res } = await applied(await S.planSecurityRole(dv, valid(job()), ctx()), dv);
  dv.calls.length = 0;
  const undo = await S.planSecurityRoleRevert(dv, entryFrom(res), ctx());
  assert.deepEqual(nonGets(dv), [], 'planning the undo only reads');
  assert.equal(undo.action, 'remove');
  assert.equal(undo.role_id, IDS.cm);
  assert.equal(undo.reverts_plan_id, res.entry.plan_id);
  assert.deepEqual(undo.privileges.map((r) => [r.table, r.access, r.privilege_name]).sort(), CM_NAMES.map((n) => {
    const m = /^prv(Create|Read|Write|Append)(.+)$/.exec(n);
    const t = { Note: 'annotation', SharePointDocumentLocation: 'sharepointdocumentlocation' }[m[2]] || m[2];
    return [t, m[1].toLowerCase(), n];
  }).sort());
  assert.match(S.securityRoleSummary(undo), /Take 8 privileges off the security role '#_ SBRM Case Management'/);
  const back = await applied(undo, dv);
  assert.equal(back.res.outcome, 'applied');
  assert.equal(nonGets(dv).length, 8);
  assert.ok(nonGets(dv).every((c) => c.verb === 'removeRolePrivilege' && c.roleId === IDS.cm));
  assert.deepEqual(held(dv), whole);
  assert.equal(back.res.entry.reverts_plan_id, res.entry.plan_id);
  // Undoing the undo gives them back (the existing restore path).
  const again = await S.planSecurityRoleRevert(dv, entryFrom(back.res), ctx());
  assert.equal(again.action, 'restore');
  assert.equal(again.privileges.length, 8);
});

test('revert: refused when the role changed since the add; a forged entry (a security table, a changed depth, nothing added, no read-back) is refused', async () => {
  let dv = dvAs();
  let { res } = await applied(await S.planSecurityRole(dv, valid(job()), ctx()), dv);
  dv.data.roleprivs[IDS.cm].push({ name: 'prvReadcontact', depth: 'Basic' });
  await refused(S.planSecurityRoleRevert(dv, entryFrom(res), ctx()), /privileges changed since plan/, 'snapshot_moved');

  dv = dvAs();
  ({ res } = await applied(await S.planSecurityRole(dv, valid(job()), ctx()), dv));
  const forge = (fn) => { const e = entryFrom(res); fn(e.rows[0]); return e; };
  await refused(S.planSecurityRoleRevert(dv, forge((r) => { const w = { name: 'prvWriterole', id: pid('prvWriterole'), depth: 'Global' }; r.after.privileges.push(w); r.added.push(w); }), ctx()), /prvWriterole is on a security or code table; it is never taken off here by an undo/, 'invalid_job');
  await refused(S.planSecurityRoleRevert(dv, forge((r) => { r.after.privileges.find((p) => p.name === 'prvReadsbrm_guest').depth = 'Basic'; }), ctx()), /prvReadsbrm_guest changed depth/, 'invalid_job');
  await refused(S.planSecurityRoleRevert(dv, forge((r) => { r.after.privileges = r.before.privileges; }), ctx()), /that change gave nothing \(the role reads back as it was\); there is nothing to undo/, 'nothing_to_undo');
  await refused(S.planSecurityRoleRevert(dv, forge((r) => { r.after = null; }), ctx()), /no read-back of the role's privileges/, 'invalid_job');
  await refused(S.planSecurityRoleRevert(dv, forge((r) => { r.role.name = 'System Administrator'; }), ctx()), /that log entry has no valid role/, 'invalid_job');
  // Review 12/8 F2: a before list missing a privilege the role already held would make it look given.
  await refused(S.planSecurityRoleRevert(dv, forge((r) => { r.before.privileges = r.before.privileges.filter((p) => p.name !== 'prvWritesbrm_guest'); }), ctx()),
    /read-back minus its before names prvWritesbrm_guest, which the add did not send/, 'invalid_job');
  await refused(S.planSecurityRoleRevert(dv, forge((r) => { delete r.added; }), ctx()), /no valid list of what the add gave/, 'invalid_job');
  await refused(S.planSecurityRoleRevert(dv, forge((r) => { r.added = r.added.slice(1); }), ctx()), /read-back minus its before names prvReadsbrm_hmisenrollment, which the add did not send/, 'invalid_job');
  // Review r2 F1 (the residual): an entry edited in every field alike plans, and the undo's own prompt names the
  // privilege it would take off, so the person sees it before anything is written.
  const both = await S.planSecurityRoleRevert(dv, forge((r) => {
    const g = r.before.privileges.find((p) => p.name === 'prvWritesbrm_guest');
    r.before.privileges = r.before.privileges.filter((p) => p !== g);
    r.added.push(g);
  }), ctx());
  assert.match(S.securityRoleSummary(both), /sbrm_guest: write \(organization\)/);
});

test('revert: a partial add undoes exactly what landed; metadata changed since the add does not block the undo (review r2 F2, F4)', async () => {
  let dv = dvAs();
  dv.privsDrop = 'prvWriteNote';
  let { res } = await applied(await S.planSecurityRole(dv, valid(job()), ctx()), dv);
  assert.equal(res.outcome, 'applied with problems');
  const part = await S.planSecurityRoleRevert(dv, entryFrom(res), ctx());
  assert.equal(part.privileges.length, 7);
  assert.ok(!part.privileges.some((r) => r.privilege_name === 'prvWriteNote'));
  dv = dvAs();
  ({ res } = await applied(await S.planSecurityRole(dv, valid(job()), ctx()), dv));
  dv.data.tables.sharepointdocumentlocation.Privileges.forEach((p) => { p.CanBeLocal = true; });
  const later = await S.planSecurityRoleRevert(dv, entryFrom(res), ctx());
  assert.equal(later.privileges.length, 8);
});

test('review r3: an undo row shown at another depth than it takes off is refused; a case-only rename is a change; people counted by account', async () => {
  // F1: the prompt shows depth_word; an undo plan edited to show "user" while taking off organization is refused.
  let dv = dvAs();
  const { res } = await applied(await S.planSecurityRole(dv, valid(job()), ctx()), dv);
  const undo = await S.planSecurityRoleRevert(dv, entryFrom(res), ctx());
  const shown = undo.privileges.map((r) => (r.table === 'sharepointdocumentlocation' && r.access === 'write' ? { ...r, depth_word: 'user' } : r));
  await applyRefused(applied({ ...undo, privileges: shown }, dv, { confirm: noAsk }), /write on sharepointdocumentlocation is shown at user but takes off organization/, 'plan_tampered');
  // F2: a role renamed only in case since the plan is a change (the Flow Writer exception is matched case and all).
  dv = dvAs();
  const plan = await S.planSecurityRole(dv, valid(job()), ctx());
  dv.data.roles.find((r) => r.roleid === IDS.cm).name = '#_ SBRM CASE MANAGEMENT';
  await applyRefused(applied(plan, dv, { confirm: noAsk }), /is now named '#_ SBRM CASE MANAGEMENT', not '#_ SBRM Case Management'/, 'snapshot_moved');
  assert.deepEqual(nonGets(dv), []);
  // F3: two enabled team members with one name are two people.
  dv = dvAs();
  dv.data.systemusers.find((u) => u.systemuserid === IDS.tim).fullname = 'Blake Wood';
  const twins = await S.planSecurityRole(dv, valid(job()), ctx());
  assert.match(twins.severity.gives[0], /^2 people \(through the team Homeless Case Management: Blake Wood, Blake Wood\)/);
});

test('apply: two same-name accounts holding the role directly swapping which one is enabled is a change (review r2 F3)', async () => {
  const dv = dvAs();
  dv.data.teamroles = dv.data.teamroles.filter((t) => t.role !== IDS.cm);
  dv.data.userroles.push({ user: IDS.blake, role: IDS.cm }, { user: IDS.gone, role: IDS.cm });
  for (const id of [IDS.blake, IDS.gone]) dv.data.systemusers.find((u) => u.systemuserid === id).fullname = 'Pat';
  const plan = await S.planSecurityRole(dv, valid(job()), ctx());
  assert.deepEqual(plan.holders.people, ['Pat']);
  dv.data.systemusers.find((u) => u.systemuserid === IDS.blake).isdisabled = true;
  dv.data.systemusers.find((u) => u.systemuserid === IDS.gone).isdisabled = false;
  await applyRefused(applied(plan, dv, { confirm: noAsk }), /who holds the role '#_ SBRM Case Management'.* changed since the plan/, 'snapshot_moved');
  assert.deepEqual(nonGets(dv), []);
});

test('the log keeps what the undo reads when an entry is too big for one row: the trimmed entry still plans the undo', async () => {
  const { fitForRow, ENTRY_MAX } = require('../lib/log');
  const dv = dvAs();
  const { res } = await applied(await S.planSecurityRole(dv, valid(job()), ctx()), dv);
  const entry = entryFrom(res);
  entry.rows[0].changes[0].new_text = 'x'.repeat(ENTRY_MAX + 1000);
  const text = fitForRow(entry);
  assert.ok(text.length <= ENTRY_MAX, `fits (${text.length})`);
  const json = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(text)[1]);
  assert.equal(json.log_trimmed, 'bodies');
  assert.deepEqual(Object.keys(json.rows[0]).sort(), ['action', 'added', 'after', 'before', 'id', 'name', 'outcome', 'role']);
  const undo = await S.planSecurityRoleRevert(dv, json, ctx());
  assert.equal(undo.action, 'remove');
  assert.equal(undo.privileges.length, 8);
});

// ---------- unchanged paths ----------

test('remove on notes now resolves (prv*Note belongs to annotation); a shared activity privilege is still refused', async () => {
  const dv = dvAs();
  dv.data.roleprivs[IDS.cm].push({ name: 'prvReadNote', depth: 'Global' });
  const plan = await S.planSecurityRole(dv, valid({ ...job(), add: undefined, remove: [{ table: 'annotation', access: ['read'] }], intent: { verb: 'securityrole', role: ROLE, action: 'remove', privileges: 1 } }), ctx());
  assert.deepEqual(plan.privileges.map((r) => r.privilege_name), ['prvReadNote']);
  dv.data.roleprivs[IDS.cm].push({ name: 'prvCreateActivity', depth: 'Global' });
  await refused(S.planSecurityRole(dv, valid({ ...job(), add: undefined, remove: [{ table: 'task', access: ['create'] }], intent: { verb: 'securityrole', role: ROLE, action: 'remove', privileges: 1 } }), ctx()), /which is not task's own/, 'invalid_job');
});

// Pool #6j9WcPGC4QJ4w96r: a read-back that throws after the write landed is "read-back failed", never "failed".
test('an add that went through but could not be read back is never logged as failed', async () => {
  const { readsFailAfter, READ_BACK_FAILED } = require('./reads_fail_after');
  const dv = dvAs();
  const plan = await S.planSecurityRole(dv, valid(job()), ctx());
  readsFailAfter(dv, 'addRolePrivileges');
  const { res } = await applied(plan, dv);
  assert.equal(res.outcome, 'applied with problems');
  assert.match(res.entry.rows[0].outcome, READ_BACK_FAILED);
});
