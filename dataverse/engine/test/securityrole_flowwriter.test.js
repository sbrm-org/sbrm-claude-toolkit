'use strict';
// The one-role exception (1.11.48; Dylan 12/1/26: "I rule a one role exception so the toolkit can create the role").
// Only a role named exactly '#_ toolkit Flow Writer' may hold write, append and appendto on flows (workflow) at user or
// businessunit depth, and the two privileges that belong to no table, prvFlow and prvWorkflowExecution (organization
// only, named in the job). Every other rule holds, for that role and for every other name, at validate, plan and apply.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sbrmdv-secrole-fw-'));
process.env.SBRM_DV_HOME = path.join(HOME, 'store');

const S = require('../lib/securityrole');
const { fakeIdentityDv, ENVS, ACCESS, pid } = require('./fake_identity');

const FW = '#_ toolkit Flow Writer';
const dvAs = (email = 'admin@example.org', over = {}) => fakeIdentityDv({ email, ...over });
const ctx = (over = {}) => ({ envs: ENVS, access: ACCESS, warnRows: 50, ...over });

const PRIVS = [
  { table: 'workflow', access: ['read', 'write', 'append', 'appendto'], depth: 'businessunit' },
  { table: 'solution', access: ['read'], depth: 'organization' },
  { table: 'connectionreference', access: ['read'], depth: 'organization' },
  { privilege: 'prvFlow', depth: 'organization' },
  { privilege: 'prvWorkflowExecution', depth: 'organization' },
];
const countOf = (ps) => ps.reduce((n, p) => n + (p.privilege ? 1 : (Array.isArray(p.access) ? p.access.length : 0)), 0);
function job(over = {}) {
  const privileges = over.privileges || PRIVS;
  const name = over.name || FW;
  return {
    contract: 'sbrm-dv-job/1', kind: 'securityrole', env: 'hgs', name, privileges, writes: true, source: 'claude-session',
    reason: 'The Flow Writer app turns on and edits flows on App Admin connections.',
    intent: { verb: 'securityrole', name, privileges: countOf(privileges), writes: true }, ...over,
  };
}
const errorsOf = (raw) => S.validateSecurityRoleJob(raw, { envs: ENVS }).errors;
function valid(raw) {
  const r = S.validateSecurityRoleJob(raw, { envs: ENVS });
  assert.deepEqual(r.errors, [], r.errors.join('\n'));
  return r.job;
}
const has = (errs, re) => errs.some((e) => re.test(e));
const nonGets = (dv) => dv.calls.filter((c) => c.method !== 'GET');

let fileN = 0;
async function applied(plan, dv) {
  fileN += 1;
  const file = path.join(HOME, `plan-${fileN}.json`);
  fs.writeFileSync(file, '{}');
  const shown = [];
  const res = await S.applySecurityRole({ ...plan, created: new Date().toISOString() }, {
    access: ACCESS, connect: () => dv, confirm: (x) => { shown.push(x); return { approved: true }; },
  }, { id: `20261201-0900${String(fileN).padStart(2, '0')}-abcdef01`, file, fs });
  return { res, shown };
}
async function applyRefused(promise, re, code) {
  await assert.rejects(promise, (e) => {
    assert.equal(e.name, 'ApplyRefused', e.stack);
    assert.match(e.message, re);
    if (code) assert.equal(e.code, code);
    return true;
  });
}
const clone = (x) => JSON.parse(JSON.stringify(x));

// ---------- validate ----------

test('validate: the Flow Writer role may hold write, append, appendto on flows and its two named privileges', () => {
  const j = valid(job());
  assert.equal(j.writes, true);
  assert.deepEqual(j.privileges.filter((p) => p.privilege), [{ privilege: 'prvFlow', depth: 'organization' }, { privilege: 'prvWorkflowExecution', depth: 'organization' }]);
  // At user depth too, and the name of a named privilege is matched without case.
  valid(job({ privileges: [{ table: 'workflow', access: ['write'], depth: 'user' }, { privilege: 'PRVFLOW', depth: 'organization' }] }));
  // A named privilege is not a read: a job holding only reads and one named privilege writes.
  const j2 = valid(job({ privileges: [{ table: 'workflow', access: ['read'], depth: 'user' }, { privilege: 'prvWorkflowExecution', depth: 'organization' }] }));
  assert.equal(j2.writes, true);
});

test('validate: any other name gets none of it (the name is matched exactly, case included)', () => {
  for (const name of ['#_ toolkit flow writer', '#_ TOOLKIT FLOW WRITER', '#_ Other Job', '#_ toolkit Flow Writer2', '#_ toolkit  Flow Writer']) {
    const errs = errorsOf(job({ name }));
    assert.ok(has(errs, /privilege 1: workflow decides who can do what or runs code, so a role made here may only read it/), `${name}: ${errs.join(' | ')}`);
    assert.ok(has(errs, /privilege 4: a privilege by name is given only to the role '#_ toolkit Flow Writer'/), `${name}: ${errs.join(' | ')}`);
    assert.ok(has(errs, /privilege 5: a privilege by name is given only/), `${name}: ${errs.join(' | ')}`);
  }
});

test('validate: the Flow Writer role is still held to every other rule', () => {
  const one = (p) => errorsOf(job({ privileges: [p] }));
  // Flows: never wider than businessunit, never create, delete, assign or share.
  for (const depth of ['parentchild', 'organization']) {
    assert.ok(has(one({ table: 'workflow', access: ['write'], depth }), /the one-role exception gives workflow only read, write, append and appendto, at user or businessunit depth/), depth);
    assert.ok(has(one({ table: 'workflow', access: ['append'], depth }), /the one-role exception gives workflow only/), `append ${depth}`);
  }
  assert.ok(has(one({ table: 'workflow', access: ['write'], depth: 'organization' }), /write at organization depth is never given here/));
  for (const a of ['create', 'delete', 'assign', 'share']) {
    assert.ok(has(one({ table: 'workflow', access: ['read', a], depth: 'businessunit' }), /the one-role exception gives workflow only/), a);
  }
  // The other security and code tables stay read only for it.
  for (const t of ['connectionreference', 'solution', 'role', 'systemuser', 'sbrm_dataversewritelog', 'environmentvariablevalue', 'callbackregistration', 'processtrigger', 'workflowbinary', 'processstage']) {
    assert.ok(has(one({ table: t, access: ['write'], depth: 'user' }), new RegExp(`${t} decides who can do what or runs code`)), t);
  }
  // Named privileges: only the two, only at organization depth, once each, never with table or access, never unflagged.
  assert.ok(has(one({ privilege: 'prvActOnBehalfOfAnotherUser', depth: 'organization' }), /the only privileges given by name are prvFlow and prvWorkflowExecution/));
  assert.ok(has(one({ privilege: 42, depth: 'organization' }), /the only privileges given by name are/));
  assert.ok(has(one({ privilege: 'prvFlow', depth: 'businessunit' }), /prvFlow exists only at organization depth/));
  assert.ok(has(one({ privilege: 'prvFlow', table: 'workflow', depth: 'organization' }), /a privilege by name is \{privilege, depth\}, without "table" or "access"/));
  assert.ok(has(one({ privilege: 'prvFlow', access: ['read'], depth: 'organization' }), /without "table" or "access"/));
  assert.ok(has(errorsOf(job({ privileges: [{ privilege: 'prvFlow', depth: 'organization' }, { privilege: 'prvflow', depth: 'organization' }] })), /privilege 2: prvFlow appears more than once/));
  const unflagged = job({ privileges: [{ privilege: 'prvFlow', depth: 'organization' }] });
  delete unflagged.writes;
  assert.ok(has(errorsOf(unflagged), /prvFlow needs "writes": true on the job/));
  // The intent counts a named privilege as one.
  assert.ok(has(errorsOf({ ...job(), intent: { verb: 'securityrole', name: FW, privileges: 9, writes: true } }), /intent says 9 privileges, the file asks for 8/));
});

test('validate: "remove" cannot take flow privileges off the Flow Writer role (revert and make it again)', () => {
  const errs = errorsOf({ contract: 'sbrm-dv-job/1', kind: 'securityrole', env: 'hgs', role: FW, remove: [{ table: 'workflow', access: ['write'] }], source: 's', reason: 'r', intent: { verb: 'securityrole', role: FW, remove: 1 } });
  assert.ok(has(errs, /workflow decides who can do what or runs code; its privileges are changed by hand/), errs.join(' | '));
});

// ---------- plan ----------

test('plan: reads only; resolves the named privileges by name at organization depth; the prompt names the exception', async () => {
  const dv = dvAs();
  const plan = await S.planSecurityRole(dv, valid(job()), ctx());
  assert.deepEqual(nonGets(dv), []);
  const named = plan.privileges.filter((r) => r.named);
  assert.deepEqual(named, [
    { table: null, access: 'privilege', named: true, depth_word: 'organization', depth: 'Global', privilege_id: pid('prvFlow'), privilege_name: 'prvFlow' },
    { table: null, access: 'privilege', named: true, depth_word: 'organization', depth: 'Global', privilege_id: pid('prvWorkflowExecution'), privilege_name: 'prvWorkflowExecution' }]);
  assert.deepEqual(plan.privileges.filter((r) => r.table === 'workflow').map((r) => [r.access, r.depth]), [['read', 'Local'], ['write', 'Local'], ['append', 'Local'], ['appendto', 'Local']]);
  assert.equal(plan.privileges.length, 8);
  const s = S.securityRoleSummary(plan);
  assert.match(s, /\(8 privileges, WRITES\)/);
  assert.match(s, /by name, no table: prvFlow \(organization\), prvWorkflowExecution \(organization\)/);
  assert.match(s, /ONE-ROLE EXCEPTION \(Dylan 12\/1\/26\): write on workflow \(businessunit\), append on workflow \(businessunit\), appendto on workflow \(businessunit\), prvFlow, prvWorkflowExecution\./);
  assert.match(S.securityRoleDetail(plan, { id: 'P' }), /prvFlow at Global/);
  // A role without the exception's privileges says nothing about it.
  const plain = await S.planSecurityRole(dvAs(), valid(job({ privileges: [{ table: 'workflow', access: ['read'], depth: 'businessunit' }], writes: undefined, intent: { verb: 'securityrole', name: FW, privileges: 1, writes: false } })), ctx());
  assert.doesNotMatch(S.securityRoleSummary(plain), /ONE-ROLE EXCEPTION/);
});

test('plan: a named privilege Dataverse does not have, or cannot give at organization depth, is refused', async () => {
  const gone = dvAs();
  delete gone.data.named.prvWorkflowExecution;
  await assert.rejects(S.planSecurityRole(gone, valid(job()), ctx()), (e) => e.name === 'PlanRefused' && /there is no privilege named prvWorkflowExecution/.test(e.message));
  const narrow = dvAs();
  narrow.data.named.prvFlow = false;
  await assert.rejects(S.planSecurityRole(narrow, valid(job()), ctx()), (e) => e.name === 'PlanRefused' && /prvFlow cannot be given at organization depth/.test(e.message));
  const two = dvAs();
  two.data.named.PRVFLOW = true; // two privileges answer to the name
  await assert.rejects(S.planSecurityRole(two, valid(job()), ctx()), (e) => e.name === 'PlanRefused' && /there is more than one privilege named prvFlow/.test(e.message));
});

// ---------- apply ----------

test('apply: adds every privilege, the named ones at Global, and the read-back is clean', async () => {
  const dv = dvAs();
  const plan = await S.planSecurityRole(dv, valid(job()), ctx());
  dv.calls.length = 0;
  const { res, shown } = await applied(plan, dv);
  assert.equal(res.outcome, 'applied', JSON.stringify(res.rows));
  assert.equal(res.rows[0].outcome, 'written');
  const add = dv.calls.find((c) => c.verb === 'addRolePrivileges');
  assert.equal(add.privileges.length, 8);
  assert.ok(add.privileges.some((p) => p.PrivilegeId === pid('prvFlow') && p.Depth === 'Global'));
  assert.ok(add.privileges.some((p) => p.PrivilegeId === pid('prvWriteworkflow') && p.Depth === 'Local'));
  assert.match(shown[0].summaryText, /ONE-ROLE EXCEPTION/);
});

test('apply: a plan file changed to stretch the exception is refused before anything is written', async () => {
  const base = await S.planSecurityRole(dvAs(), valid(job()), ctx());
  const cases = [
    ['another name', (p) => { p.name = '#_ Other Job'; }, /plan_tampered|which no security role plan writes/],
    ['a third named privilege', (p) => { const r = p.privileges.find((x) => x.named); r.privilege_name = 'prvActOnBehalfOfAnotherUser'; }, /which no security role plan writes/],
    ['a named privilege at Local', (p) => { const r = p.privileges.find((x) => x.named); r.depth = 'Local'; r.depth_word = 'businessunit'; }, /which no security role plan writes/],
    ['a named row given a table', (p) => { p.privileges.find((x) => x.named).table = 'workflow'; }, /which no security role plan writes/],
    ['named rows on a read-only plan', (p) => { p.writes = false; }, /which no security role plan writes/],
    ['write on flows at organization depth', (p) => { const r = p.privileges.find((x) => x.table === 'workflow' && x.access === 'write'); r.depth = 'Global'; r.depth_word = 'organization'; }, /which no security role plan writes/],
    ['write on flows at parentchild depth', (p) => { const r = p.privileges.find((x) => x.table === 'workflow' && x.access === 'write'); r.depth = 'Deep'; r.depth_word = 'parentchild'; }, /which no security role plan writes/],
    ['delete on flows', (p) => { const r = p.privileges.find((x) => x.table === 'workflow' && x.access === 'write'); r.access = 'delete'; }, /which no security role plan writes/],
    ['write on connection references', (p) => { const r = p.privileges.find((x) => x.table === 'connectionreference'); r.access = 'write'; }, /which no security role plan writes/],
  ];
  for (const [label, change, re] of cases) {
    const dv = dvAs();
    const plan = clone(base);
    change(plan);
    dv.calls.length = 0;
    await applyRefused(applied(plan, dv), re, 'plan_tampered').catch((e) => { throw new Error(`${label}: ${e.message}`); });
    assert.deepEqual(nonGets(dv), [], label);
  }
  // Each rule alone (mutation pass 12/1): a plan with ONLY named privileges, and one with ONLY a lifted flow write.
  const namedOnly = await S.planSecurityRole(dvAs(), valid(job({ privileges: [{ table: 'workflow', access: ['read'], depth: 'businessunit' }, { privilege: 'prvFlow', depth: 'organization' }] })), ctx());
  const flowOnly = await S.planSecurityRole(dvAs(), valid(job({ privileges: [{ table: 'workflow', access: ['read', 'write'], depth: 'businessunit' }] })), ctx());
  const alone = [
    ['named only, another name', namedOnly, (p) => { p.name = '#_ Other Job'; }],
    ['named only, read-only plan', namedOnly, (p) => { p.writes = false; }],
    ['flow write only, another name', flowOnly, (p) => { p.name = '#_ Other Job'; }],
  ];
  for (const [label, from, change] of alone) {
    const dv = dvAs();
    const plan = clone(from);
    change(plan);
    await applyRefused(applied(plan, dv), /which no security role plan writes/, 'plan_tampered').catch((e) => { throw new Error(`${label}: ${e.message}`); });
    assert.deepEqual(nonGets(dv), [], label);
  }
  // A named row carrying another privilege's id is caught by the re-read from Dataverse.
  const dv = dvAs();
  const swapped = clone(base);
  swapped.privileges.find((x) => x.named).privilege_id = pid('prvWritesystemuser');
  await applyRefused(applied(swapped, dv), /prvFlow is not what the table's metadata says since the plan/, 'snapshot_moved');
  assert.deepEqual(nonGets(dv), []);
});

// ---------- review 12/1 (C2) ----------

test('review F1/F4/F10: any row that looks named must be exactly a named row of the Flow Writer plan', async () => {
  const fw = await S.planSecurityRole(dvAs(), valid(job()), ctx());
  const other = await S.planSecurityRole(dvAs(), valid(job({ name: '#_ Other Job', privileges: [{ table: 'contact', access: ['read'], depth: 'organization' }], writes: undefined, intent: { verb: 'securityrole', name: '#_ Other Job', privileges: 1, writes: false } })), ctx());
  const sneak = (over) => ({ table: 'contact', access: 'read', depth_word: 'organization', depth: 'Global', privilege_id: pid('prvActOnBehalfOfAnotherUser'), privilege_name: 'prvActOnBehalfOfAnotherUser', ...over });
  const cases = [
    ['named: 1 on another role', other, sneak({ named: 1 })],
    ['named: "true" on another role', other, sneak({ named: 'true' })],
    ['named: 1 on the Flow Writer', fw, sneak({ named: 1 })],
    ['named: false', fw, sneak({ named: false })],
    ['the Flow Writer\'s own prvFlow row with named: 1', fw, { ...fw.privileges.find((x) => x.named === true), named: 1 }],
    ['access "privilege" without named', fw, sneak({ access: 'privilege', table: null })],
    ['table null without named', fw, sneak({ table: null })],
  ];
  for (const [label, base, row] of cases) {
    const plan = clone(base);
    plan.privileges.push(row);
    const dv = dvAs();
    await applyRefused(applied(plan, dv), /which no security role plan writes/, 'plan_tampered').catch((e) => { throw new Error(`${label}: ${e.message}`); });
    assert.deepEqual(nonGets(dv), [], label);
  }
});

test('review F5/F15: each row is checked against its OWN re-read row (id, name, table, access), not any row', async () => {
  const base = await S.planSecurityRole(dvAs(), valid(job()), ctx());
  const cref = base.privileges.find((x) => x.table === 'connectionreference');
  const cases = [
    // prvFlow's row carrying the connection-reference read id (both Global, both in the plan).
    ['named row with another row\'s id', (p) => { p.privileges.find((x) => x.named === true && x.privilege_name === 'prvFlow').privilege_id = cref.privilege_id; }],
    // The workflow write row renamed to read: the prompt and the log would say read while write is sent.
    ['table row with another privilege\'s name', (p) => { p.privileges.find((x) => x.table === 'workflow' && x.access === 'write').privilege_name = 'prvReadworkflow'; }],
    // The write row carrying the read row's id.
    ['table row with another row\'s id', (p) => { const rd = p.privileges.find((x) => x.table === 'workflow' && x.access === 'read'); p.privileges.find((x) => x.table === 'workflow' && x.access === 'write').privilege_id = rd.privilege_id; }],
  ];
  for (const [label, change] of cases) {
    const plan = clone(base);
    change(plan);
    const dv = dvAs();
    await applyRefused(applied(plan, dv), /is not what the table's metadata says since the plan/, 'snapshot_moved').catch((e) => { throw new Error(`${label}: ${e.message}`); });
    assert.deepEqual(nonGets(dv), [], label);
  }
});

test('review F8/F13: a table in the plan file that is not a lowercase logical name is refused before anything is read', async () => {
  const base = await S.planSecurityRole(dvAs(), valid(job({ name: '#_ Other Job', privileges: [{ table: 'contact', access: ['read', 'write'], depth: 'businessunit' }], intent: { verb: 'securityrole', name: '#_ Other Job', privileges: 2, writes: true } })), ctx());
  for (const table of ['Workflow', 'WORKFLOW', 'workflow ', 'contact#x', '']) {
    const plan = clone(base);
    plan.privileges.find((x) => x.access === 'write').table = table;
    const dv = dvAs();
    await applyRefused(applied(plan, dv), /a privilege row that is not one a plan makes/, 'plan_tampered').catch((e) => { throw new Error(`${JSON.stringify(table)}: ${e.message}`); });
    assert.deepEqual(dv.calls, [], table);
  }
});

test('round 2 F10: the Flow Writer role reads anything but writes only on flows (validate and the plan-file check)', async () => {
  assert.ok(has(errorsOf(job({ privileges: [...PRIVS, { table: 'contact', access: ['read', 'write'], depth: 'businessunit' }] })),
    /privilege 6: the role '#_ toolkit Flow Writer' holds anything but read only on flows \(the one-role exception\); contact may only be read/));
  valid(job({ privileges: [...PRIVS, { table: 'contact', access: ['read'], depth: 'organization' }] }));
  // The same write on another role is ordinary.
  valid(job({ name: '#_ Other Job', privileges: [{ table: 'contact', access: ['read', 'write'], depth: 'businessunit' }], intent: { verb: 'securityrole', name: '#_ Other Job', privileges: 2, writes: true } }));
  // A plan file given a write on contact under the Flow Writer name is refused before any read.
  const plan = clone(await S.planSecurityRole(dvAs(), valid(job()), ctx()));
  const rd = plan.privileges.find((x) => x.table === 'connectionreference');
  plan.privileges.push({ ...rd, table: 'contact', access: 'write', depth: 'Local', depth_word: 'businessunit', privilege_name: 'prvWritecontact', privilege_id: pid('prvWritecontact') });
  const dv = dvAs();
  await applyRefused(applied(plan, dv), /write on contact for the Flow Writer role/, 'plan_tampered');
  assert.deepEqual(dv.calls, []);
});

test('round 2 F5/F7/F8: at plan, a privilege that belongs to a protected table, or a table on the app-definition list, is read only', async () => {
  // A table whose metadata hands back the flows' write privilege (privileges can be shared across tables).
  const shared = dvAs();
  shared.data.tables.sbrm_odd = { LogicalName: 'sbrm_odd', EntitySetName: 'sbrm_odds', OwnershipType: 'UserOwned', Privileges: [
    { Name: 'prvReadsbrm_odd', PrivilegeId: pid('prvReadsbrm_odd'), PrivilegeType: 'Read', CanBeBasic: true, CanBeLocal: true, CanBeDeep: true, CanBeGlobal: true },
    { Name: 'prvWriteWorkflow', PrivilegeId: pid('prvWriteWorkflow'), PrivilegeType: 'Write', CanBeBasic: true, CanBeLocal: true, CanBeDeep: true, CanBeGlobal: true }] };
  const odd = job({ name: '#_ Other Job', privileges: [{ table: 'sbrm_odd', access: ['read', 'write'], depth: 'businessunit' }], intent: { verb: 'securityrole', name: '#_ Other Job', privileges: 2, writes: true } });
  await assert.rejects(S.planSecurityRole(shared, valid(odd), ctx()), (e) => e.name === 'PlanRefused' && /write on sbrm_odd is the privilege prvWriteWorkflow, which belongs to workflow; a role made here may only read that/.test(e.message));
  // A table on the toolkit's app-definition list (views: savedqueries), not in PROTECTED: read yes, write no.
  const views = dvAs();
  views.data.tables.savedquery = { LogicalName: 'savedquery', EntitySetName: 'savedqueries', OwnershipType: 'OrganizationOwned', Privileges: ['Read', 'Write'].map((ty) => ({ Name: `prv${ty}Query`, PrivilegeId: pid(`prv${ty}Query`), PrivilegeType: ty, CanBeBasic: false, CanBeLocal: false, CanBeDeep: false, CanBeGlobal: true })) };
  const v = (access) => job({ name: '#_ Other Job', privileges: [{ table: 'savedquery', access, depth: 'organization' }], ...(access.length > 1 ? {} : { writes: undefined }), intent: { verb: 'securityrole', name: '#_ Other Job', privileges: access.length, writes: access.length > 1 } });
  await S.planSecurityRole(views, valid(v(['read'])), ctx());
  // write at organization is already refused by validate; append (not write-class) reaches the plan and is refused there.
  const append = job({ name: '#_ Other Job', privileges: [{ table: 'savedquery', access: ['read', 'append'], depth: 'organization' }], intent: { verb: 'securityrole', name: '#_ Other Job', privileges: 2, writes: true } });
  views.data.tables.savedquery.Privileges.push({ Name: 'prvAppendQuery', PrivilegeId: pid('prvAppendQuery'), PrivilegeType: 'Append', CanBeBasic: false, CanBeLocal: false, CanBeDeep: false, CanBeGlobal: true });
  await assert.rejects(S.planSecurityRole(views, valid(append), ctx()), (e) => e.name === 'PlanRefused' && /savedquery is part of how the app itself is built/.test(e.message));
  // The Flow Writer's own write on flows (set "workflows", on that list) is the exception and passes.
  await S.planSecurityRole(dvAs(), valid(job()), ctx());
  // The plan step holds on its own (a job that skipped validation): append on flows for another role is refused there.
  const raw = { ...valid(job({ name: '#_ Other Job', privileges: [{ table: 'contact', access: ['read', 'append'], depth: 'businessunit' }], intent: { verb: 'securityrole', name: '#_ Other Job', privileges: 2, writes: true } })) };
  raw.privileges = [{ table: 'workflow', access: ['append'], depth: 'businessunit' }];
  await assert.rejects(S.planSecurityRole(dvAs(), raw, ctx()), (e) => e.name === 'PlanRefused' && /workflow is part of how the app itself is built/.test(e.message));
});

test('review F7/F12: callback registrations, process triggers, flow binaries and process stages are read only for every role', () => {
  for (const name of ['#_ Other Job', FW]) {
    for (const t of ['callbackregistration', 'processtrigger', 'workflowbinary', 'processstage']) {
      const errs = errorsOf(job({ name, privileges: [{ table: t, access: ['create', 'write'], depth: 'user' }], intent: { verb: 'securityrole', name, privileges: 2, writes: true } }));
      assert.ok(has(errs, new RegExp(`${t} decides who can do what or runs code`)), `${name} ${t}: ${errs.join(' | ')}`);
    }
  }
});
