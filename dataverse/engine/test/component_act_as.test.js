'use strict';
// A flow change sent AS THE FLOW WRITER (11/23/26, flow_writer/PLAN.md T3; replaces the 11/19 on-behalf-of test slice,
// whose route Power Automate refused: it judged the signed-in token, F-1572). `"act_as": "flow_writer"` on a flow
// update, on or off sends the ONE write with the "SBRM Toolkit Flow Writer" app's own token, on the connections SBRM
// App Admin shared with it. Admin only; cloud flows only; the connection owner must be ONE listed service account (a
// Write Access row with level "service") and the app the environment's ONE listed flow writer (level "flowwriter",
// naming its client id), which this computer's settings name too. Who both are comes from live reads at plan, at apply
// and again after the approval. Plan, re-checks, read-back and the Write Log row stay on the person's own sign-in.
// The transport itself (token, signing, allow-list, secrets) is tested in flowwriter.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sbrmdv-actas-'));
process.env.SBRM_DV_HOME = path.join(HOME, 'store');

const C = require('../lib/component');
const A = require('../lib/access');
const W = require('../lib/write');
const { fakeComponentDv, IDS, OIDS, FLOWWRITER, ENVS, flowCd, REF } = require('./fake_component');

const SERVICE = { fedev: ['appadmin@example.org'] };
const WRITERS = { fedev: [FLOWWRITER.client] };
const PEOPLE = { 'admin@example.org': { envs: { fedev: 'admin' } }, 'dev@example.org': { envs: { fedev: 'develop' } } };
const ACCESS = { people: PEOPLE, service: SERVICE, flowwriter: WRITERS };
const ctx = (over = {}) => ({ envs: ENVS, access: ACCESS, warnRows: 50, flowWriterClientId: FLOWWRITER.client, readEnv: () => { throw new Error('no dev read expected'); }, ...over });
// The flow under test: 'Add Soft Credit', on SBRM App Admin's Dataverse connection, switched OFF first.
function dvAs(who = 'admin', { off = true, ...over } = {}) {
  const dv = fakeComponentDv({ email: `${who}@example.org`, host: 'https://dev.invalid', ...over });
  if (off) Object.assign(dv.data.workflows[IDS.flow], { statecode: 0, statuscode: 1 });
  dv.data.callbackregistrations = off ? [] : dv.data.callbackregistrations;
  return dv;
}
const NAME = 'Add Soft Credit';
const base = (rest) => ({ contract: 'sbrm-dv-job/1', kind: 'component', env: 'fedev', source: 'claude-session', reason: 'Test the flow writer.', ...rest });
function editedCd() {
  const cd = flowCd();
  cd.properties.definition.actions.Compose_total.inputs = 'changed by the test';
  return cd;
}
function updateJob(dv, { act_as = 'flow_writer', cd = editedCd(), ...rest } = {}) {
  const hash = C.snapshot('workflows', dv.data.workflows[IDS.flow]).hash;
  return base({ component: { set: 'workflows', id: IDS.flow, name: NAME }, mode: 'update', definition: { clientdata: cd }, snapshot_hash: hash,
    intent: { verb: 'update', component: 'flow', name: NAME, changed: ['actions'] }, ...(act_as ? { act_as } : {}), ...rest });
}
function stateJob(dv, mode, { act_as = 'flow_writer', id = IDS.flow, name = NAME } = {}) {
  const hash = C.snapshot('workflows', dv.data.workflows[id]).hash;
  return base({ component: { set: 'workflows', id, name }, mode, snapshot_hash: hash, intent: { verb: mode, component: 'flow', name }, ...(act_as ? { act_as } : {}) });
}
function createJob({ act_as = 'flow_writer', name = 'New Flow As Writer', solution = 'SBRMAdHocChanges' } = {}) {
  const cd = flowCd();
  cd.properties.definition.actions.Compose_total.description = 'Holds the total.';
  return base({ component: { set: 'workflows', name }, mode: 'create', solution, definition: { clientdata: cd, description: 'Made by the test.' },
    intent: { verb: 'create', component: 'flow', name }, ...(act_as ? { act_as } : {}) });
}
const errs = (raw) => C.validateComponentJob(raw, { envs: ENVS }).errors.join('\n');
function valid(raw) {
  const r = C.validateComponentJob(raw, { envs: ENVS });
  assert.deepEqual(r.errors, [], r.errors.join('\n'));
  return r.job;
}
async function refused(promise, re, name = 'PlanRefused') {
  await assert.rejects(promise, (e) => {
    assert.equal(e.name, name, e.stack);
    assert.match(e.message, re);
    return true;
  });
}
const nonGets = (dv) => dv.calls.filter((c) => c.method !== 'GET');
let fileN = 0;
async function applied(plan, dv, over = {}) {
  fileN += 1;
  const file = path.join(HOME, `plan-${fileN}.json`);
  fs.writeFileSync(file, '{}');
  const shown = [];
  const res = await C.applyComponent({ ...plan, created: new Date().toISOString() }, {
    access: ACCESS, connect: () => dv, confirm: (x) => { shown.push(x); return { approved: true }; }, sleep: () => {}, ...over,
  }, { id: `20261123-1700${String(fileN).padStart(2, '0')}-abcdef01`, file, fs });
  return { res, shown };
}
const RUNS_AS = { id: IDS.appadmin, name: 'SBRM App Admin', email: 'appadmin@example.org', object_id: OIDS.appadmin };
const WRITER = { id: FLOWWRITER.user, name: FLOWWRITER.name, client_id: FLOWWRITER.client };
const TARGET = { via: 'flow_writer', writer: WRITER, runs_as: RUNS_AS };
const HEADLINE_AS = 'written as # SBRM Toolkit Flow Writer (runs as SBRM App Admin)';

test('the job: act_as may only be "flow_writer", on a flow update, on or off; "connection_owner" is refused naming flow_writer', () => {
  const dv = dvAs();
  assert.equal(valid(updateJob(dv)).act_as, 'flow_writer');
  assert.equal(valid(updateJob(dv, { act_as: null })).act_as, null);
  assert.equal(valid(stateJob(dv, 'on')).act_as, 'flow_writer');
  assert.equal(valid(stateJob(dv, 'off')).act_as, 'flow_writer');
  // the retired 11/19 value: refused, and the refusal names the new one
  const old = errs(updateJob(dv, { act_as: 'connection_owner' }));
  assert.match(old, /"act_as": "connection_owner" was retired on 11\/23\/26/);
  assert.match(old, /use "act_as": "flow_writer"/);
  assert.match(errs(stateJob(dv, 'on', { act_as: 'connection_owner' })), /retired[\s\S]*"flow_writer"/);
  for (const v of ['SBRM App Admin', OIDS.appadmin, FLOWWRITER.client, true, 'flowwriter']) assert.match(errs(updateJob(dv, { act_as: v })), /"act_as" may only be "flow_writer"/);
  // create and own come later: refused, saying so
  assert.match(errs(createJob()), /"act_as": "flow_writer" on a flow create is not built yet/);
  assert.match(errs({ ...stateJob(dv, 'own'), owner: IDS.dev2 }), /"act_as": "flow_writer" on a flow own is not built yet/);
  assert.match(errs(stateJob(dv, 'delete')), /"act_as" is for a flow update, on or off, not "delete"/);
  const view = dv.data.savedqueries[IDS.view];
  assert.match(errs(base({ component: { set: 'savedqueries', id: IDS.view, name: view.name }, mode: 'update', definition: { layoutxml: view.layoutxml },
    snapshot_hash: C.snapshot('savedqueries', view).hash, intent: { verb: 'update', component: 'view', name: view.name, changed: ['columns'] }, act_as: 'flow_writer' })), /"act_as" is for flows only/);
});

test('the access list: a "flowwriter" row names the app by client id and is never a person; "service" rows stay as they are', () => {
  const rows = [
    { sbrm_name: 'Admin', sbrm_email: 'Admin@Example.org', sbrm_level: 'admin', sbrm_merge: true },
    { sbrm_name: 'SBRM App Admin', sbrm_email: ' AppAdmin@Example.org ', sbrm_level: ' Service ', sbrm_merge: true },
    { sbrm_name: '# SBRM Toolkit Flow Writer', sbrm_email: ` ${FLOWWRITER.client.toUpperCase()} `, sbrm_level: ' FlowWriter ', sbrm_merge: true },
    { sbrm_name: 'Not a client id', sbrm_email: 'someone@example.org', sbrm_level: 'flowwriter', sbrm_merge: true },
    { sbrm_name: 'Typo', sbrm_email: 'typo@example.org', sbrm_level: 'flow writer', sbrm_merge: false },
  ];
  const got = A.readAccess({ get: () => ({ value: rows }) }, 'fedev');
  assert.deepEqual(Object.keys(got.people).sort(), ['admin@example.org', 'typo@example.org']);
  assert.equal(got.people['typo@example.org'].envs.fedev, 'read'); // an unknown word reads as read, as always
  assert.equal(got.people['someone@example.org'], undefined, 'a flowwriter row is never a person, even with an email in it');
  assert.equal(got.people[FLOWWRITER.client], undefined);
  assert.deepEqual(got.service, { fedev: ['appadmin@example.org'] });
  assert.deepEqual(got.flowwriter, { fedev: [FLOWWRITER.client] });
  assert.deepEqual(A.flowWriters(got, 'fedev'), [FLOWWRITER.client]);
  assert.deepEqual(A.flowWriters(got, 'donorapp'), []);
  assert.deepEqual(A.flowWriters(null, 'fedev'), []);
  assert.deepEqual([...A.serviceAccounts(got, 'fedev')], ['appadmin@example.org']);
  const merged = A.mergeAccessLists([got, { people: {}, service: { donorapp: ['x@example.org'] }, flowwriter: { donorapp: [FLOWWRITER.client] } }]);
  assert.deepEqual(merged.service, { fedev: ['appadmin@example.org'], donorapp: ['x@example.org'] });
  assert.deepEqual(merged.flowwriter, { fedev: [FLOWWRITER.client], donorapp: [FLOWWRITER.client] });
  assert.equal(A.FLOWWRITER_COLUMN, 'sbrm_email');
});

test('the write module: no on-behalf-of header any more; `via` is refused for anything but the flow writer', () => {
  assert.equal(W.behalfHeader, undefined);
  const T = require('../lib/ticket');
  T.mint('20261123-170000-abcdef12');
  const { approval } = T.take('20261123-170000-abcdef12');
  const dv = W.writeConnection('https://example.invalid', { binary: 'never-run', version: 'stub' }, { approval });
  assert.throws(() => dv.update('workflows', IDS.flow, { statecode: 1, statuscode: 2 }, '*', { via: 'someone-else' }), /refusing to send via "someone-else"/);
  // no flow writer handed in: refused before anything is spawned
  assert.throws(() => dv.update('workflows', IDS.flow, { statecode: 1, statuscode: 2 }, '*', { via: 'flowwriter' }), /no flow writer set up/);
  assert.equal(dv.flowWriterClientId(), null);
});

test('plan: an admin, a flow on a listed service account\'s connections, the listed flow writer; the prompt names both; reads only', async () => {
  const dv = dvAs('admin');
  const plan = await C.planComponent(dv, valid(updateJob(dv)), ctx());
  assert.deepEqual(nonGets(dv), []);
  assert.deepEqual(plan.act_as, TARGET);
  assert.equal(plan.need, 'admin');
  assert.ok(plan.need_why.includes(`it is ${HEADLINE_AS}, not as you`), plan.need_why.join('; '));
  assert.equal(C.componentHeadline(plan), `Change the flow 'Add Soft Credit' in the Donor App Dev, ${HEADLINE_AS}`);
  const summary = C.componentSummary(plan);
  assert.match(summary, /Written as: # SBRM Toolkit Flow Writer \(runs as SBRM App Admin\)\./);
  assert.match(summary, /Dataverse will show the flow modified by # SBRM Toolkit Flow Writer, not by you\. The Write Log names you/);
  assert.match(summary, /Can be undone with revert \(sent as # SBRM Toolkit Flow Writer again, from a computer with the flow writer set up and its certificate still valid; never as you\): the definition before this change is kept in full in the Write Log/);
  assert.doesNotMatch(summary, /on your behalf|undo here writes as you/);
  assert.match(C.componentDetail(plan), new RegExp(`Written as: # SBRM Toolkit Flow Writer \\(application user ${FLOWWRITER.user}, client id ${FLOWWRITER.client}\\), runs as SBRM App Admin \\(appadmin@example\\.org\\); approved by Test Person`));
  assert.deepEqual(C.planShapeProblems(plan), []);
  // the same job without act_as plans as before: no flow writer, no line
  const plain = await C.planComponent(dv, valid(updateJob(dv, { act_as: null })), ctx());
  assert.equal(plain.act_as, null);
  assert.doesNotMatch(C.componentSummary(plain), /Written as|written as/);
  // on and off name it too
  const on = await C.planComponent(dv, valid(stateJob(dv, 'on')), ctx());
  assert.equal(C.componentHeadline(on), `Turn on the flow 'Add Soft Credit' in the Donor App Dev, ${HEADLINE_AS}`);
  assert.match(C.componentSummary(on), /It is turned on by # SBRM Toolkit Flow Writer, on SBRM App Admin's connections\./);
  assert.doesNotMatch(C.componentSummary(on), /Power Automate refuses/, 'no claim about what a share does until T4/T5 (round 4 F6)');
  assert.doesNotMatch(C.componentSummary(on), /shared connections|shared with it/, 'no claim that a share was checked (round 3 F4)');
  assert.doesNotMatch(C.componentSummary(on), /they turn it on themselves/);
});

test('plan: refused for anyone but an admin, without a listed service account, or without the one listed flow writer', async () => {
  const dev = dvAs('dev');
  await refused(C.planComponent(dev, valid(updateJob(dev)), ctx()), /sending a flow change as the flow writer takes admin access in the Donor App Dev; Test Person has develop/);
  const dv = dvAs('admin');
  // the connection owner is not a listed service account
  await refused(C.planComponent(dv, valid(updateJob(dv)), ctx({ access: { people: PEOPLE, flowwriter: WRITERS } })), /SBRM App Admin owns this flow's connection references but is not on the Donor App Dev's list of service accounts/);
  // no flowwriter row, two of them, or one for another environment
  await refused(C.planComponent(dv, valid(updateJob(dv)), ctx({ access: { people: PEOPLE, service: SERVICE } })), /has no flow writer listed \(a Dataverse Write Access row with level "flowwriter"/);
  await refused(C.planComponent(dv, valid(updateJob(dv)), ctx({ access: { ...ACCESS, flowwriter: { fedev: [FLOWWRITER.client, IDS.dev2] } } })), /names more than one flow writer/);
  await refused(C.planComponent(dv, valid(updateJob(dv)), ctx({ access: { ...ACCESS, flowwriter: { donorapp: [FLOWWRITER.client] } } })), /has no flow writer listed/);
  // this computer is not set up, or names another app
  await refused(C.planComponent(dv, valid(updateJob(dv)), ctx({ flowWriterClientId: null })), /this computer has no flow writer set up/);
  await refused(C.planComponent(dv, valid(updateJob(dv)), ctx({ flowWriterClientId: () => IDS.dev2 })), new RegExp(`this computer's flow writer settings name the app ${IDS.dev2}, but the Donor App Dev's flow writer is ${FLOWWRITER.client}`));
  // the app has no application user here, or it is disabled
  const d2 = dvAs('admin');
  delete d2.data.systemusers[FLOWWRITER.user];
  await refused(C.planComponent(d2, valid(updateJob(d2)), ctx()), /has no application user for the flow writer/);
  const d3 = dvAs('admin');
  d3.data.systemusers[FLOWWRITER.user].isdisabled = true;
  await refused(C.planComponent(d3, valid(updateJob(d3)), ctx()), /the flow writer's application user in the Donor App Dev, is disabled/);
  // a PERSON who owns the connections is never written for
  const d4 = dvAs('admin');
  d4.data.connectionreferences[0]._ownerid_value = IDS.dev2;
  await refused(C.planComponent(d4, valid(updateJob(d4)), ctx()), /Dana Martin owns this flow's connection references but is not on the Donor App Dev's list/);
  // the person's own connections
  await refused(C.planComponent(dv, valid(stateJob(dv, 'on', { id: IDS.offflow, name: 'Sync Letters' })), ctx()), /you own this flow's connection references yourself; leave "act_as" out/);
});

test('plan: only a cloud flow (category 5); a classic workflow, business rule or action is refused', async () => {
  for (const category of [0, 2, 3]) {
    const dv = dvAs('admin');
    const job = valid(updateJob(dv));
    dv.data.workflows[IDS.flow].category = category; // the definition (what the hash covers) is unchanged
    await refused(C.planComponent(dv, job, ctx()), new RegExp(`is not a cloud flow \\(category ${category}\\)`));
    assert.deepEqual(nonGets(dv), []);
  }
});

test('apply: the save Power Automate refuses to the person lands when sent as the flow writer; WhoAmI is checked first', async () => {
  // control: as the person, the platform refuses the save (the 11/19 live finding)
  const c = dvAs('admin');
  c.connectionOwnerSaves = true;
  const plain = await applied(await C.planComponent(c, valid(updateJob(c, { act_as: null })), ctx()), c);
  assert.equal(plain.res.outcome, 'applied with problems');
  assert.match(plain.res.rows[0].outcome, /^refused: Power Automate refused: only the owner of this flow's connections \(SBRM App Admin\)/);
  assert.equal(nonGets(c)[0].via, undefined);
  assert.equal(c.calls.some((x) => x.via), false, 'a job without act_as never touches the flow writer');

  const dv = dvAs('admin');
  dv.connectionOwnerSaves = true;
  const plan = await C.planComponent(dv, valid(updateJob(dv)), ctx());
  const { res, shown } = await applied(plan, dv);
  assert.equal(res.outcome, 'applied', JSON.stringify(res.rows));
  const writes = nonGets(dv);
  assert.equal(writes.length, 1);
  assert.deepEqual([writes[0].method, writes[0].via], ['PATCH', 'flowwriter']);
  // the token was checked (WhoAmI as the app) after the approval and before the write
  const whoAt = dv.calls.findIndex((x) => x.path === 'WhoAmI' && x.via === 'flowwriter');
  assert.ok(whoAt >= 0 && whoAt < dv.calls.indexOf(writes[0]));
  assert.match(shown[0].summaryText, /Written as: # SBRM Toolkit Flow Writer \(runs as SBRM App Admin\)/);
  assert.match(shown[0].summaryText, /Dataverse will show the flow modified by # SBRM Toolkit Flow Writer/);
  const row = res.rows[0];
  assert.equal(row.outcome, 'written');
  assert.deepEqual(row.written_as, { via: 'flow_writer', writer: WRITER, runs_as: { id: IDS.appadmin, name: 'SBRM App Admin' }, approved_by: IDS.me, read_back: { by: FLOWWRITER.user, on_behalf_by: null } });
  assert.ok(row.notes.includes('written as # SBRM Toolkit Flow Writer, on SBRM App Admin\'s connections (read back: modified by # SBRM Toolkit Flow Writer)'), row.notes.join(' | '));
  assert.deepEqual(res.entry.requested_as, { via: 'flow_writer', writer: WRITER, runs_as: { id: IDS.appadmin, name: 'SBRM App Admin', email: 'appadmin@example.org' } });
  assert.equal(res.entry.written_as, undefined, 'the entry carries the request; the read-back is on the row');
  assert.equal(res.entry.person.email, 'admin@example.org'); // who approved it is still the person
  assert.ok(res.entry.headline.endsWith(HEADLINE_AS));
  assert.match(JSON.parse(dv.data.workflows[IDS.flow].clientdata).properties.definition.actions.Compose_total.inputs, /changed by the test/);
  // the read-back ran on the person's own connection (plain GETs, no via)
  assert.ok(dv.calls.some((x) => x.method === 'GET' && /_modifiedby_value/.test(x.path) && !x.via));
});

test('apply: turning the flow on and off as the flow writer', async () => {
  const dv = dvAs('admin');
  dv.connectionOwnerSaves = true;
  const on = await applied(await C.planComponent(dv, valid(stateJob(dv, 'on')), ctx()), dv);
  assert.equal(on.res.outcome, 'applied', JSON.stringify(on.res.rows));
  assert.equal(dv.data.workflows[IDS.flow].statecode, 1);
  assert.deepEqual(nonGets(dv).map((c) => [c.method, c.via, c.etag]), [['PATCH', 'flowwriter', '*']]);
  assert.match(on.shown[0].summaryText, new RegExp(`Turn on the flow 'Add Soft Credit' in the Donor App Dev, ${HEADLINE_AS.replace(/[()]/g, '\\$&')}`));
  const off = await applied(await C.planComponent(dv, valid(stateJob(dv, 'off')), ctx()), dv);
  assert.equal(off.res.outcome, 'applied', JSON.stringify(off.res.rows));
  assert.equal(dv.data.workflows[IDS.flow].statecode, 0);
  assert.equal(nonGets(dv)[1].via, 'flowwriter');
  // control: as the person, turning it on is refused
  const c = dvAs('admin');
  c.connectionOwnerSaves = true;
  const plain = await applied(await C.planComponent(c, valid(stateJob(c, 'on', { act_as: null })), ctx()), c);
  assert.match(plain.res.rows[0].outcome, /^refused: Power Automate refused/);
});

test('apply: the one retry Dataverse sometimes needs (R-1309) is sent as the flow writer too', async () => {
  const dv = dvAs('admin');
  dv.refuseExactTag = true;
  const { res } = await applied(await C.planComponent(dv, valid(updateJob(dv)), ctx()), dv);
  assert.equal(res.outcome, 'applied', JSON.stringify(res.rows));
  assert.deepEqual(nonGets(dv).map((c) => [c.method, c.etag === '*', c.via]), [['PATCH', false, 'flowwriter'], ['PATCH', true, 'flowwriter']]);
});

test('apply: a refusal keeps Power Automate\'s own words, and names the share as the usual cause', async () => {
  const dv = dvAs('admin');
  dv.connectionOwnerSaves = true;
  dv.sharedToFlowWriter = false; // App Admin's connection is not shared with the app (T4)
  const { res } = await applied(await C.planComponent(dv, valid(stateJob(dv, 'on')), ctx()), dv);
  assert.equal(res.outcome, 'applied with problems');
  const o = res.rows[0].outcome;
  assert.match(o, /^refused: Power Automate refused the write sent as # SBRM Toolkit Flow Writer \(the flow runs as SBRM App Admin\): it did not let the flow writer turn this flow on\. Nothing changed\./);
  assert.match(o, /a connection of SBRM App Admin's that is not shared with the flow writer \("Can use"\)/);
  assert.match(o, /Power Automate said: Flow client error returned with status code "Forbidden"[\s\S]*ConnectionAuthorizationFailed[\s\S]*The caller object id is/);
  assert.doesNotMatch(o, /does it there|Sharing their connection/);
  assert.equal(dv.data.workflows[IDS.flow].statecode, 0);
});

test('apply: a write that lands as the person (not the app) is a read-back mismatch, never "written"', async () => {
  for (const make of [(dv) => updateJob(dv), (dv) => stateJob(dv, 'on')]) {
    const dv = dvAs('admin');
    dv.viaLandsAsPerson = true;
    const { res } = await applied(await C.planComponent(dv, valid(make(dv)), ctx()), dv);
    assert.equal(res.outcome, 'applied with problems', JSON.stringify(res.rows));
    assert.match(res.rows[0].outcome, /^read-back mismatch: the flow reads modified by Test Person \(you\), not by # SBRM Toolkit Flow Writer/);
    assert.equal(res.rows[0].written_as.read_back.by, IDS.me);
  }
  // on behalf of someone: not the app's own token either
  const dv = dvAs('admin');
  dv.stampOnBehalf = IDS.me;
  const { res } = await applied(await C.planComponent(dv, valid(updateJob(dv)), ctx()), dv);
  assert.match(res.rows[0].outcome, /^read-back mismatch: the flow reads modified by # SBRM Toolkit Flow Writer on behalf of Test Person \(you\), not by # SBRM Toolkit Flow Writer/);
});

test('apply: a flow writer that cannot sign in, or whose token reads as anyone else, writes nothing', async () => {
  let dv = dvAs('admin');
  let plan = await C.planComponent(dv, valid(updateJob(dv)), ctx());
  dv.flowWriterSignInFails = 'Entra refused the flow writer\'s sign-in (invalid_client: AADSTS700027)';
  await refused(applied(plan, dv), /the flow writer's sign-in check failed for this change \(signing in, then the one WhoAmI read\): Entra refused[\s\S]*Nothing was written\.$/, 'ApplyRefused');
  assert.deepEqual(nonGets(dv), []);
  dv = dvAs('admin');
  plan = await C.planComponent(dv, valid(updateJob(dv)), ctx());
  dv.flowWriterWhoAmIUser = IDS.me;
  await refused(applied(plan, dv), new RegExp(`the flow writer's sign-in reads as Dataverse user ${IDS.me}, not # SBRM Toolkit Flow Writer`), 'ApplyRefused');
  assert.deepEqual(nonGets(dv), []);
  // this computer's settings were removed, or changed to another app, since the plan
  dv = dvAs('admin');
  plan = await C.planComponent(dv, valid(updateJob(dv)), ctx());
  dv.flowWriterClient = null;
  await refused(applied(plan, dv), /this computer has no flow writer set up[\s\S]*Nothing was written/, 'ApplyRefused');
  dv.flowWriterClient = IDS.dev2;
  await refused(applied(plan, dv), /settings name the app 88888888/, 'ApplyRefused');
  assert.deepEqual(nonGets(dv), []);
  assert.equal(dv.calls.some((x) => x.path === 'WhoAmI' && x.via), false, 'nothing was asked of the flow writer');
});

test('apply: everything is checked again from live reads; a change since the plan writes nothing', async () => {
  const fresh = async () => { const dv = dvAs('admin'); return { dv, plan: await C.planComponent(dv, valid(updateJob(dv)), ctx()) }; };
  let { dv, plan } = await fresh();
  await refused(applied(plan, dv, { access: { people: PEOPLE, flowwriter: WRITERS } }), /is not on the Donor App Dev's list of service accounts[\s\S]*Nothing was written\.$/, 'ApplyRefused');
  await refused(applied(plan, dv, { access: { people: PEOPLE, service: SERVICE } }), /has no flow writer listed[\s\S]*Nothing was written\.$/, 'ApplyRefused');
  await refused(applied(plan, dv, { access: { ...ACCESS, people: { 'admin@example.org': { envs: { fedev: 'develop' } } } } }), /takes admin access; you have develop\. Nothing was written/, 'ApplyRefused');
  assert.deepEqual(nonGets(dv), []);
  // the plan file names another connection owner or another flow writer than the live ones
  ({ dv, plan } = await fresh());
  await refused(applied({ ...plan, act_as: { ...plan.act_as, runs_as: { ...plan.act_as.runs_as, object_id: OIDS.dev2 } } }, dv), /the account 'Add Soft Credit' runs as changed since the plan/, 'ApplyRefused');
  await refused(applied({ ...plan, act_as: { ...plan.act_as, writer: { ...plan.act_as.writer, id: IDS.dev2 } } }, dv), /the flow writer changed since the plan/, 'ApplyRefused');
  assert.deepEqual(nonGets(dv), []);
  // the flow writer's user was disabled since the plan
  ({ dv, plan } = await fresh());
  dv.data.systemusers[FLOWWRITER.user].isdisabled = true;
  await refused(applied(plan, dv), /is disabled; nothing can be sent as it\. Nothing was written/, 'ApplyRefused');
  assert.deepEqual(nonGets(dv), []);
});

test('apply: a plan file edited to carry act_as where none belongs, or in the old shape, is refused as tampered', async () => {
  const dv = dvAs('admin');
  const plan = await C.planComponent(dv, valid(updateJob(dv)), ctx());
  const bad = 'a write sent as the flow writer whose identities are not named properly';
  assert.deepEqual(C.planShapeProblems({ ...plan, act_as: { ...TARGET, writer: { ...WRITER, client_id: 'x' } } }), [bad]);
  assert.deepEqual(C.planShapeProblems({ ...plan, act_as: { ...TARGET, via: 'connection_owner' } }), [bad]);
  assert.deepEqual(C.planShapeProblems({ ...plan, act_as: 'flow_writer' }), [bad]);
  // the 11/19 shape (an account, no via): refused at apply, and `show` / the prompt text do not crash on it
  assert.deepEqual(C.planShapeProblems({ ...plan, act_as: RUNS_AS }), [bad]);
  for (const mode of ['update', 'on', 'off']) {
    const old = { ...plan, mode, act_as: RUNS_AS };
    assert.match(C.componentHeadline(old), /written as SBRM App Admin \(a plan of the retired on-behalf-of slice; apply refuses it\) \(runs as SBRM App Admin\)$/);
    assert.match(C.componentSummary(old), /retired on-behalf-of slice/);
    assert.match(C.componentDetail(old), /Written as: SBRM App Admin \(a plan of the retired on-behalf-of slice; apply refuses it\)/);
  }
  assert.deepEqual(C.planShapeProblems({ ...plan, mode: 'own', owner_to: { id: IDS.dev2, name: 'Dana Martin' } }), ['a write sent as the flow writer on something that is not a flow update, on or off']);
  await refused(applied({ ...plan, act_as: RUNS_AS }, dv), /It was changed after it was made/, 'ApplyRefused');
  // a view plan made to carry it
  const view = dv.data.savedqueries[IDS.view];
  const vjob = base({ component: { set: 'savedqueries', id: IDS.view, name: view.name }, mode: 'update', definition: { description: 'New note.' },
    snapshot_hash: C.snapshot('savedqueries', view).hash, intent: { verb: 'update', component: 'view', name: view.name, changed: ['description'] } });
  const vplan = await C.planComponent(dv, valid(vjob), ctx());
  await refused(applied({ ...vplan, act_as: TARGET }, dv), /a write sent as the flow writer on something that is not a flow update, on or off/, 'ApplyRefused');
  assert.deepEqual(nonGets(dv), []);
  // an unedited plan that never asked: the write goes as the person, even where a flow writer is listed
  const plain = await C.planComponent(dv, valid(updateJob(dv, { act_as: null })), ctx());
  const { res } = await applied(plain, dv);
  assert.equal(res.outcome, 'applied', JSON.stringify(res.rows));
  assert.equal(nonGets(dv)[0].via, undefined);
  assert.equal(res.rows[0].written_as, undefined);
  assert.equal(res.entry.requested_as, undefined);
});

test('a classic workflow switched in since the plan is refused at apply (category read again)', async () => {
  const dv = dvAs('admin');
  const plan = await C.planComponent(dv, valid(updateJob(dv)), ctx());
  dv.data.workflows[IDS.flow].category = 0;
  await refused(applied(plan, dv), /is not a cloud flow \(category 0\), so nothing is sent as the flow writer/, 'ApplyRefused');
  assert.deepEqual(nonGets(dv), []);
});

test('undo travels the same route: a flow writer change is reverted as the flow writer; an 11/19 entry as the person', async () => {
  const dv = dvAs('admin');
  dv.connectionOwnerSaves = true;
  const { res } = await applied(await C.planComponent(dv, valid(updateJob(dv)), ctx()), dv);
  assert.equal(res.outcome, 'applied', JSON.stringify(res.rows));
  const back = await C.planComponentRevert(dv, res.entry, ctx());
  assert.deepEqual(back.act_as, TARGET);
  assert.equal(back.mode, 'update');
  assert.ok(C.componentHeadline(back).endsWith(HEADLINE_AS));
  const undone = await applied(back, dv);
  assert.equal(undone.res.outcome, 'applied', JSON.stringify(undone.res.rows));
  assert.deepEqual(nonGets(dv).map((c) => c.via), ['flowwriter', 'flowwriter']);
  assert.doesNotMatch(dv.data.workflows[IDS.flow].clientdata, /changed by the test/);
  // an on is undone with an off, as the flow writer
  const d2 = dvAs('admin');
  const on = await applied(await C.planComponent(d2, valid(stateJob(d2, 'on')), ctx()), d2);
  const off = await C.planComponentRevert(d2, on.res.entry, ctx());
  assert.equal(off.mode, 'off');
  assert.deepEqual(off.act_as, TARGET);
  // the undo needs the flow writer like any plan: not set up on this computer, it is refused (never sent as the person)
  await refused(C.planComponentRevert(d2, on.res.entry, ctx({ flowWriterClientId: null })), /this computer has no flow writer set up/);
  // an entry from the 11/19 on-behalf-of slice (requested_as with no via) is undone as the person
  const d3 = dvAs('admin');
  const p3 = await applied(await C.planComponent(d3, valid(updateJob(d3, { act_as: null })), ctx()), d3);
  const old = { ...p3.res.entry, requested_as: { id: IDS.appadmin, name: 'SBRM App Admin', email: 'appadmin@example.org' } };
  const asPerson = await C.planComponentRevert(d3, old, ctx());
  assert.equal(asPerson.act_as, null);
});

test('review F11: a cancelled entry carries the request (requested_as) and no claim that anything was written as anyone', async () => {
  const dv = dvAs('admin');
  const { res } = await applied(await C.planComponent(dv, valid(updateJob(dv)), ctx()), dv, { confirm: () => ({ approved: false }) });
  assert.equal(res.outcome, 'cancelled');
  assert.deepEqual(nonGets(dv), []);
  assert.equal(dv.calls.some((x) => x.via), false, 'a No never asks the flow writer for anything');
  assert.deepEqual(res.entry.requested_as, { via: 'flow_writer', writer: WRITER, runs_as: { id: IDS.appadmin, name: 'SBRM App Admin', email: 'appadmin@example.org' } });
  assert.equal(res.entry.written_as, undefined);
  assert.deepEqual(res.entry.rows, []);
});

test('review F15: an email listed as a person AND as a service account is never used; the flow writer id as a person neither', async () => {
  const both = { ...ACCESS, people: { ...PEOPLE, 'appadmin@example.org': { envs: { fedev: 'write' } } } };
  const dv = dvAs('admin');
  await refused(C.planComponent(dv, valid(updateJob(dv)), ctx({ access: both })), /SBRM App Admin is on the Donor App Dev's Write Access list as a person as well as a service account/);
  const fwPerson = { ...ACCESS, people: { ...PEOPLE, [FLOWWRITER.client]: { envs: { fedev: 'admin' } } } };
  await refused(C.planComponent(dv, valid(updateJob(dv)), ctx({ access: fwPerson })), /the flow writer's client id is also on the Donor App Dev's Write Access list as a person/);
});

test('review F8: admin, the service and flowwriter rows, the owner and the flow are read again after the approval; a change then writes nothing', async () => {
  const waiting = /changed while the approval was waiting/;
  const run = async (job, during, over = {}) => {
    const dv = dvAs('admin');
    const plan = await C.planComponent(dv, valid(job(dv)), ctx());
    let after = false;
    const access = () => (after && over.access ? over.access : ACCESS);
    await refused(applied(plan, dv, { access, confirm: () => { after = true; if (during) during(dv); return { approved: true }; } }), over.re || waiting, 'ApplyRefused');
    assert.deepEqual(nonGets(dv), [], 'nothing was written');
    // Review 11/30 F1/F9: the sign-in (WhoAmI) now comes FIRST after the approval, before the re-reads, so it may have
    // run; nothing else was ever sent as the flow writer.
    assert.ok(dv.calls.filter((x) => x.via).every((x) => x.method === 'GET' && x.path === 'WhoAmI'), 'only the WhoAmI sign-in went out as the flow writer');
  };
  const update = (dv) => updateJob(dv);
  await run(update, null, { access: { people: PEOPLE, flowwriter: WRITERS }, re: /is not on the Donor App Dev's list of service accounts[\s\S]*changed while the approval was waiting/ });
  await run(update, null, { access: { people: PEOPLE, service: SERVICE }, re: /has no flow writer listed[\s\S]*changed while the approval was waiting/ });
  await run(update, null, { access: { ...ACCESS, people: { 'admin@example.org': { envs: { fedev: 'develop' } } } }, re: /takes admin access; you have develop \(changed while the approval was waiting\)/ });
  await run(update, (dv) => { dv.data.connectionreferences[0]._ownerid_value = IDS.dev2; }, { re: /Dana Martin owns this flow's connection references but is not on[\s\S]*changed while the approval was waiting/ });
  await run(update, (dv) => { dv.data.systemusers[FLOWWRITER.user].isdisabled = true; }, { re: /is disabled[\s\S]*changed while the approval was waiting/ });
  await run(update, (dv) => { Object.assign(dv.data.workflows[IDS.flow], { statecode: 1, statuscode: 2 }); }, { re: /was turned on or off, changed owner, or is no longer a cloud flow \(changed while the approval was waiting: it is on\)/ });
  await run((dv) => stateJob(dv, 'on'), (dv) => { dv.data.workflows[IDS.flow]._ownerid_value = IDS.dev2; });
});

test('review 11/30 F1/F9: a definition saved DURING the sign-in (after the approval) is never turned on, off or saved', async () => {
  const edit = (dv) => {
    const cd = flowCd();
    cd.properties.definition.actions.Compose_total.inputs = 'saved in the designer while the flow writer was signing in';
    dv.data.workflows[IDS.flow].clientdata = JSON.stringify(cd);
  };
  for (const [make, off] of [[(dv) => stateJob(dv, 'on'), true], [(dv) => stateJob(dv, 'off'), false], [(dv) => updateJob(dv), true]]) {
    const dv = dvAs('admin', { off });
    const plan = await C.planComponent(dv, valid(make(dv)), ctx());
    dv.duringSignIn = (d) => { d.duringSignIn = null; edit(d); };
    await refused(applied(plan, dv), /was edited while the approval was waiting \(its definition no longer matches the snapshot\)\. Nothing was written; make a new plan\./, 'ApplyRefused');
    assert.deepEqual(nonGets(dv), [], `nothing was written (${plan.mode})`);
    const order = dv.calls.map((c) => `${c.method} ${c.path}`);
    const signIn = order.findIndex((x) => x === 'GET WhoAmI');
    assert.ok(signIn >= 0, 'the sign-in ran');
    assert.ok(order.slice(signIn + 1).some((x) => /^GET workflows/.test(x)), 'the flow was re-read AFTER the sign-in');
  }
});

test('review 11/30 round 2 F1/F8: a definition saved during the after-approval READS is refused; one saved around the write is noted', async () => {
  const edit = (dv, words) => {
    const cd = flowCd();
    cd.properties.definition.actions.Compose_total.inputs = words;
    dv.data.workflows[IDS.flow].clientdata = JSON.stringify(cd);
  };
  // (a) during actAsNow's reads (after the sign-in and the first re-read): refused, nothing written
  for (const [make, off] of [[(dv) => stateJob(dv, 'on'), true], [(dv) => stateJob(dv, 'off'), false]]) {
    const dv = dvAs('admin', { off });
    const plan = await C.planComponent(dv, valid(make(dv)), ctx());
    let signedIn = false;
    dv.duringSignIn = () => { signedIn = true; };
    const get = dv.get;
    let done = false;
    dv.get = (p, o) => { if (signedIn && !done && /connectionreferences/.test(String(p))) { done = true; edit(dv, 'saved during the reads'); } return get(p, o); };
    await refused(applied(plan, dv), /was edited while the approval was waiting/, 'ApplyRefused');
    assert.ok(done, 'the edit happened during the after-approval reads');
    assert.deepEqual(nonGets(dv), [], `nothing was written (${plan.mode})`);
  }
  // (b) a definition that moved around the write itself: the turn-on lands, and the row is a READ-BACK MISMATCH the
  // apply prints, never "written" (round 3 F2/F6)
  const dv = dvAs('admin', { off: true });
  const plan = await C.planComponent(dv, valid(stateJob(dv, 'on')), ctx());
  const update = dv.update.bind(dv);
  dv.update = async (...a) => { const r = await update(...a); edit(dv, 'saved right after the write'); return r; };
  const { res } = await applied(plan, dv);
  assert.match(res.rows[0].outcome, /^read-back mismatch: .*its definition read back different from the one approved/);
  assert.notEqual(res.outcome, 'applied');
  assert.equal(res.written, 0);
});

test('review 11/30 round 3 F1: an owner change during the after-approval reads is caught by the LAST read too', async () => {
  for (const [make, off] of [[(dv) => stateJob(dv, 'on'), true], [(dv) => stateJob(dv, 'off'), false]]) {
    const dv = dvAs('admin', { off });
    const plan = await C.planComponent(dv, valid(make(dv)), ctx());
    let signedIn = false;
    dv.duringSignIn = () => { signedIn = true; };
    const get = dv.get;
    let done = false;
    // after the first re-read has passed: the owner moves, the definition does not
    dv.get = (p, o) => { if (signedIn && !done && /connectionreferences/.test(String(p))) { done = true; dv.data.workflows[IDS.flow]._ownerid_value = IDS.dev2; } return get(p, o); };
    await refused(applied(plan, dv), /changed owner/, 'ApplyRefused');
    assert.ok(done, 'the owner moved during the after-approval reads');
    assert.deepEqual(nonGets(dv), [], `nothing was written (${plan.mode})`);
  }
});

test('review 11/30 round 4: one comparator; an owner change AROUND the write is a read-back mismatch, never "written"', async () => {
  for (const [mode, off] of [['on', true], ['off', false]]) {
    const dv = dvAs('admin', { off });
    const plan = await C.planComponent(dv, valid(stateJob(dv, mode)), ctx());
    const update = dv.update.bind(dv);
    dv.update = async (...a) => { const r = await update(...a); dv.data.workflows[IDS.flow]._ownerid_value = IDS.dev2; return r; };
    const { res } = await applied(plan, dv);
    assert.match(res.rows[0].outcome, /^read-back mismatch: .*its owner is .*, not .*changed around the write, sent as the flow writer/, `${mode}: ${res.rows[0].outcome}`);
    assert.doesNotMatch(res.rows[0].outcome, /definition read back different/, 'the definition did not move');
    assert.notEqual(res.outcome, 'applied');
  }
  // the FIRST re-read runs the comparator too: an owner change during the sign-in, put back during the reads, is still
  // refused (the reads in between ran on a flow in other hands)
  for (const [mode, off] of [['on', true], ['off', false]]) {
    const d2 = dvAs('admin', { off });
    const p2 = await C.planComponent(d2, valid(stateJob(d2, mode)), ctx());
    d2.duringSignIn = () => { d2.data.workflows[IDS.flow]._ownerid_value = IDS.dev2; };
    const get = d2.get;
    let back = false;
    d2.get = (p, o) => { if (!back && /connectionreferences/.test(String(p)) && d2.data.workflows[IDS.flow]._ownerid_value === IDS.dev2) { back = true; d2.data.workflows[IDS.flow]._ownerid_value = IDS.appadmin; } return get(p, o); };
    await refused(applied(p2, d2), /changed owner, or is no longer a cloud flow \(changed while the approval was waiting: its owner is/, 'ApplyRefused');
    assert.deepEqual(nonGets(d2), [], `nothing was written (${mode})`);
  }
  // a flow that became managed (a solution import) while the approval was waiting is refused
  const d3 = dvAs('admin', { off: true });
  const p3 = await C.planComponent(d3, valid(stateJob(d3, 'on')), ctx());
  d3.duringSignIn = () => { d3.data.workflows[IDS.flow].ismanaged = true; };
  await refused(applied(p3, d3), /it is no longer an unmanaged cloud flow/, 'ApplyRefused');
  assert.deepEqual(nonGets(d3), [], 'nothing was written (managed)');
  // round 4 review F3/F5/F11: an UPDATE sent as the app whose owner changed around the write is a mismatch too
  {
    const d4 = dvAs('admin', { off: true });
    const p4 = await C.planComponent(d4, valid(updateJob(d4)), ctx());
    const update = d4.update.bind(d4);
    d4.update = async (...a) => { const r = await update(...a); d4.data.workflows[IDS.flow]._ownerid_value = IDS.dev2; return r; };
    const { res } = await applied(p4, d4);
    assert.match(res.rows[0].outcome, /^read-back mismatch: .*its owner is .*changed around the write, sent as the flow writer/, res.rows[0].outcome);
  }
  // round 4 review F1: a WhoAmI answer whose UserId is not a GUID is never echoed into the refusal
  {
    const d5 = dvAs('admin', { off: true });
    const p5 = await C.planComponent(d5, valid(stateJob(d5, 'on')), ctx());
    d5.flowWriterWhoAmIUser = 'eyJhbGciOiJSUzI1NiJ9.SECRETLIKE.sig';
    await refused(applied(p5, d5), /reads as Dataverse user not a user id, not/, 'ApplyRefused');
    await assert.rejects(applied(await C.planComponent(d5, valid(stateJob(d5, 'on')), ctx()), d5), (e) => { assert.equal(e.message.includes('SECRETLIKE'), false); return true; });
    // a GUID that is not the flow writer's is still named
    d5.flowWriterWhoAmIUser = IDS.dev2;
    await refused(applied(await C.planComponent(d5, valid(stateJob(d5, 'on')), ctx()), d5), new RegExp(`reads as Dataverse user ${IDS.dev2}, not`), 'ApplyRefused');
  }
  // round 4 review F10: an UPDATE refused by Power Automate (connection) compares the trigger subscription too
  for (const moves of [false, true]) {
    const d6 = dvAs('admin', { off: false });
    const p6 = await C.planComponent(d6, valid(updateJob(d6)), ctx());
    Object.assign(d6, { connectionOwnerSaves: true, sharedToFlowWriter: false });
    const update = d6.update.bind(d6);
    d6.update = async (...a) => {
      try { return await update(...a); } catch (e) {
        const cb = d6.data.callbackregistrations.find((c) => c.name === IDS.flow);
        if (moves && cb) cb.modifiedon = '2026-12-01T00:00:00Z';
        throw e;
      }
    };
    const { res } = await applied(p6, d6);
    if (moves) assert.match(res.rows[0].outcome, /^failed: PARTLY WRITTEN: Power Automate refused the write, but the live trigger changed/, res.rows[0].outcome);
    else assert.match(res.rows[0].outcome, /^refused: Power Automate refused the write sent as # SBRM Toolkit Flow Writer[\s\S]*Nothing changed\./, res.rows[0].outcome);
  }
  // THE ENTRY FITS ONE WRITE LOG ROW (round 5; build-out review F2/F5/F6/F8/F15). A small entry keeps every word.
  {
    const d7 = dvAs('admin', { off: true });
    const p7 = await C.planComponent(d7, valid(updateJob(d7)), ctx());
    const get = d7.get;
    d7.get = (p, o) => { if (/_modifiedby_value,_modifiedonbehalfby_value/.test(String(p))) throw new Error('x'.repeat(12000)); return get(p, o); };
    const { res } = await applied(p7, d7);
    assert.ok(res.rows[0].notes.some((n) => n.length > 12000), 'an entry that fits is logged whole: the long note is not cut');
    assert.doesNotMatch(JSON.stringify(res.rows[0]), /cut to fit the log row/);
    assert.ok(res.rows[0].before && res.rows[0].before.definition && res.rows[0].after.definition);
  }
  // A flow whose definition is about half a row, so before + after is just under the plan's line.
  {
    const { entryText } = require('../lib/log');
    const bigCd = (n) => { const cd = flowCd(); cd.properties.definition.actions.Compose_total.inputs = `"q"${'z'.repeat(n)}`; return JSON.stringify(cd); };
    const descJob = (dv) => base({ component: { set: 'workflows', id: IDS.flow, name: NAME }, mode: 'update', definition: { description: 'new words' },
      snapshot_hash: C.snapshot('workflows', dv.data.workflows[IDS.flow]).hash, intent: { verb: 'update', component: 'flow', name: NAME, changed: ['description'] }, act_as: 'flow_writer' });
    const N = 480000;
    const start = () => { const dv = dvAs('admin', { off: true }); dv.data.workflows[IDS.flow].clientdata = bigCd(N); return dv; };
    // (1) apply's own words give way first, cut from the MIDDLE so the last words survive
    {
      // a long note: the name read-back fails with a long, quote-heavy error after a write that landed
      const dv = start();
      const plan = await C.planComponent(dv, valid(descJob(dv)), ctx());
      const read = dv.get;
      dv.get = (p, o) => { if (/_modifiedby_value,_modifiedonbehalfby_value/.test(String(p))) throw new Error(`${'"x":"y",'.repeat(9000)} LAST-WORDS`); return read(p, o); };
      const { res } = await applied(plan, dv, { envs: ENVS });
      const row = res.rows[0];
      assert.ok(entryText(res.entry).length <= C.MAX_ENTRY, `fits (${entryText(res.entry).length})`);
      assert.ok(row.before && row.before.definition && row.after && row.after.definition, 'both definitions are still on the row: only words were cut');
      const cut = row.notes.find((n) => /\.\.\. \(cut to fit the log row\) \.\.\./.test(n));
      assert.ok(cut && cut.length <= 600, 'the long note was cut');
      assert.match(cut, /LAST-WORDS\)$/, 'from the middle: its last words are kept');
    }
    {
      // a long outcome: the write itself is refused with a long error (the after-state is then the before-state again)
      const dv = start();
      const plan = await C.planComponent(dv, valid(descJob(dv)), ctx());
      dv.update = async () => { throw new Error(`${'"x":"y",'.repeat(9000)} LAST-WORDS`); };
      const { res } = await applied(plan, dv, { envs: ENVS });
      const out = res.rows[0].outcome;
      assert.ok(entryText(res.entry).length <= C.MAX_ENTRY, `fits (${entryText(res.entry).length})`);
      assert.match(out, /^failed: "x":"y",/);
      assert.match(out, /\.\.\. \(cut to fit the log row\) \.\.\./);
      assert.match(out, /LAST-WORDS$/, 'the tail of the outcome is kept');
      assert.ok(out.length <= 2000);
      assert.ok(res.rows[0].before && res.rows[0].before.definition, 'the before-state is on the row');
    }
    // (2) a read-back far larger than planned (another writer's save of an unsent field): the AFTER definition gives
    //     way to its hash, the BEFORE definition stays, and undo still works from the hash
    {
      const dv = start();
      const plan = await C.planComponent(dv, valid(descJob(dv)), ctx());
      const update = dv.update.bind(dv);
      dv.update = async (...a) => { const r = await update(...a); dv.data.workflows[IDS.flow].clientdata = bigCd(N + 150000); return r; };
      const { res } = await applied(plan, dv, { envs: ENVS });
      const row = res.rows[0];
      assert.equal(row.outcome, 'written');
      assert.ok(entryText(res.entry).length <= C.MAX_ENTRY, `fits (${entryText(res.entry).length})`);
      assert.ok(row.before && row.before.definition && row.before.definition.clientdata.length > N, 'the BEFORE definition, the restore point, is whole');
      assert.equal(row.after.definition, undefined);
      assert.match(row.after.definition_hash, /^[0-9a-f]{64}$/);
      assert.equal(row.after.definition_hash, C.snapshot('workflows', dv.data.workflows[IDS.flow]).hash, 'the hash is of what the flow now holds');
      assert.ok(row.notes.some((n) => /after definition was left out of this log entry/.test(n)));
      // The toolkit's own undo of a flow this large is refused at plan (its entry would not fit; the log never keeps
      // less, ruled 10/7): the kept before-state is the restore point for a restore in the maker portal.
      await refused(C.planComponentRevert(dv, res.entry, ctx()), /log entry .* would be \d+ characters, over the 992000/, 'PlanRefused');
    }
    // (3) undo from the hash, on an ordinary-sized entry whose after definition is held as its hash
    {
      const dv = dvAs('admin', { off: true });
      const plan = await C.planComponent(dv, valid(descJob(dv)), ctx());
      const { res } = await applied(plan, dv, { envs: ENVS });
      const row = res.rows[0];
      const { definition, ...afterRest } = row.after;
      const hashed = { ...res.entry, rows: [{ ...row, after: { ...afterRest, definition_hash: C.snapshot('workflows', dv.data.workflows[IDS.flow]).hash } }] };
      const back = await C.planComponentRevert(dv, hashed, ctx());
      assert.equal(back.mode, 'update');
      assert.equal(back.after_definition.description, row.before.definition.description, 'undo restores from the kept before-state');
      // a hash that is not one, or none at all, is not trusted
      await refused(C.planComponentRevert(dv, { ...hashed, rows: [{ ...hashed.rows[0], after: { ...afterRest, definition_hash: 'nope' } }] }, ctx()), /kept no after-state/, 'PlanRefused');
      await refused(C.planComponentRevert(dv, { ...hashed, rows: [{ ...hashed.rows[0], after: { ...afterRest } }] }, ctx()), /kept no after-state/, 'PlanRefused');
      // and a flow that moved since (its hash no longer matches) is refused as every revert is
      dv.data.workflows[IDS.flow].description = 'someone else changed it';
      await assert.rejects(C.planComponentRevert(dv, hashed, ctx()));
    }
  }
  // round 4 review F12: the undo line says the certificate must still be valid
  assert.match(C.componentSummary(await C.planComponent(dvAs('admin', { off: true }), valid(stateJob(dvAs('admin', { off: true }), 'on')), ctx())), /its certificate still valid; never as you/);
  // a clean on: written, no mismatch from the comparator (state, owner and definition all as approved)
  const dv = dvAs('admin', { off: true });
  const plan = await C.planComponent(dv, valid(stateJob(dv, 'on')), ctx());
  const { res } = await applied(plan, dv);
  assert.equal(res.rows[0].outcome, 'written');
});

test('round-2 F1: a definition saved while the prompt is open is never turned on, off or saved by the flow writer', async () => {
  const edit = (dv) => {
    const cd = flowCd();
    cd.properties.definition.actions.Compose_total.inputs = 'saved in the designer while the prompt was open';
    dv.data.workflows[IDS.flow].clientdata = JSON.stringify(cd);
  };
  for (const [make, off] of [[(dv) => stateJob(dv, 'on'), true], [(dv) => stateJob(dv, 'off'), false], [(dv) => updateJob(dv), true]]) {
    const dv = dvAs('admin', { off });
    const plan = await C.planComponent(dv, valid(make(dv)), ctx());
    await refused(applied(plan, dv, { confirm: () => { edit(dv); return { approved: true }; } }),
      /was edited while the approval was waiting \(its definition no longer matches the snapshot\)\. Nothing was written; make a new plan\./, 'ApplyRefused');
    assert.deepEqual(nonGets(dv), [], `nothing was written (${plan.mode})`);
  }
});

test('round-2 F2: a read-back that fails after the write still reads whose name the flow carries', async () => {
  const { DataverseError } = require('../lib/cli');
  const breakAfterWrite = (dv) => {
    let wrote = false;
    const update = dv.update;
    dv.update = (...a) => { const r = update(...a); wrote = true; return r; };
    const get = dv.get;
    dv.get = (p, o) => { if (wrote && !/_modifiedonbehalfby_value/.test(String(p))) throw new DataverseError('Service unavailable', { status: 503 }); return get(p, o); };
  };
  const dv = dvAs('admin');
  const plan = await C.planComponent(dv, valid(updateJob(dv)), ctx());
  breakAfterWrite(dv);
  const { res } = await applied(plan, dv);
  assert.equal(res.outcome, 'applied with problems');
  assert.match(res.rows[0].outcome, /^read-back failed: the write went through but 'Add Soft Credit' could not be read back: Service unavailable; it did read back written as # SBRM Toolkit Flow Writer\. Read it before doing anything else$/);
  assert.deepEqual(res.rows[0].written_as.read_back, { by: FLOWWRITER.user, on_behalf_by: null });
  const d2 = dvAs('admin');
  d2.viaLandsAsPerson = true;
  const p2 = await C.planComponent(d2, valid(updateJob(d2)), ctx());
  breakAfterWrite(d2);
  const r2 = await applied(p2, d2);
  assert.match(r2.res.rows[0].outcome, /^read-back failed: [\s\S]*; and the flow reads modified by Test Person \(you\), not by # SBRM Toolkit Flow Writer\. Read it/);
});

test('review F1: a write whose name read-back fails is a read-back mismatch, never "written"', async () => {
  const { DataverseError } = require('../lib/cli');
  const dv = dvAs('admin');
  const plan = await C.planComponent(dv, valid(updateJob(dv)), ctx());
  const get = dv.get;
  dv.get = (p, o) => { if (/_modifiedonbehalfby_value/.test(String(p))) throw new DataverseError('The request timed out', { code: 'timeout' }); return get(p, o); };
  const { res } = await applied(plan, dv);
  assert.equal(res.outcome, 'applied with problems');
  assert.match(res.rows[0].outcome, /^read-back mismatch: whose name the flow carries could not be read back, so it is not shown to be written as # SBRM Toolkit Flow Writer/);
  assert.equal(res.rows[0].written_as.read_back, null);
});

test('plan: a flow with a connection the person who runs it supplies has no single owner to send it for', async () => {
  const dv = dvAs('admin');
  const cd = editedCd();
  cd.properties.connectionReferences.shared_runner = { ...REF('sbrm_dataverse_appadmin'), runtimeSource: 'invoker' };
  const j = updateJob(dv, { cd });
  j.intent.changed = ['actions', 'connections'];
  await refused(C.planComponent(dv, valid(j), ctx()), /has a connection with no single owner \(one the person who runs it supplies/);
});

// ---- build-out 11/30/26: the flow writer's own roles are read at plan and at apply (C2 round 3 F8, the code check) ----

test('build-out: the flow writer\'s roles: never System Administrator; System Customizer only in a dev copy; never none; unreadable refuses', async () => {
  const SC = { roleid: 'f1000000-0000-4000-8000-00000000f002', name: 'System Customizer', ismanaged: true, _roletemplateid_value: '119f245c-3cc8-4b62-b31c-d1a046ced15d' };
  const SA = { roleid: 'f1000000-0000-4000-8000-00000000f003', name: 'System Administrator', ismanaged: true, _roletemplateid_value: '627090ff-40a3-4053-8790-584edc5be201' };
  const NARROW = { roleid: 'f1000000-0000-4000-8000-00000000f001', name: '#_ toolkit Flow Writer', ismanaged: false, _roletemplateid_value: null };
  const NOT_DEV = { ...ENVS, donorapp: { ...ENVS.donorapp, dev: undefined } }; // nobody names fedev as its dev copy
  const planWith = async (rows, over = {}, teams = undefined) => { const dv = dvAs('admin'); dv.flowWriterRoleRows = rows; if (teams !== undefined) dv.flowWriterTeams = teams; return { dv, plan: await C.planComponent(dv, valid(stateJob(dv, 'on')), ctx(over)) }; };
  const TEAM = (roles) => [{ teamid: 'f2000000-0000-4000-8000-00000000f009', name: 'Makers', roles }];
  // the unit rule
  assert.equal(A.flowWriterRoleProblem([{ name: '#_ toolkit Flow Writer', template: null, managed: false, via: null }], { dev: false }), null);
  assert.equal(A.isDevCopy(ENVS, 'fedev'), true);
  assert.equal(A.isDevCopy(ENVS, 'donorapp'), false);
  assert.equal(A.isDevCopy(null, 'fedev'), false);
  assert.equal(A.isDevCopy({ donorapp: { dev: 'donorapp' } }, 'donorapp'), false, 'an environment naming ITSELF is not a dev copy (review F4)');
  // System Administrator: refused everywhere, by name or by template id
  for (const row of [SA, { ...SA, name: 'Renamed Admin' }, { ...SA, _roletemplateid_value: null, name: ' system administrator ' }]) {
    await refused(planWith([NARROW, row]).then((x) => x.plan), /holds System Administrator in the Donor App Dev; the flow writer never holds it/);
  }
  // ... and when it is held through a TEAM (review F13/F19)
  await refused(planWith([NARROW], {}, TEAM([SA])).then((x) => x.plan), /holds System Administrator \(through the team Makers\) in the Donor App Dev; the flow writer never holds it/);
  // System Customizer: fine in a dev copy, refused outside one (directly or through a team)
  assert.equal((await planWith([SC])).plan.mode, 'on');
  await refused(planWith([SC], { envs: NOT_DEV }).then((x) => x.plan), /holds System Customizer in the Donor App Dev; outside a dev copy it holds only SBRM's own roles/);
  await refused(planWith([NARROW], { envs: NOT_DEV }, TEAM([SC])).then((x) => x.plan), /holds System Customizer \(through the team Makers\) in the Donor App Dev; outside a dev copy/);
  // outside a dev copy EVERY role is SBRM's own: a copy under another name, a managed role, a role not named "#_ ..."
  const COPY = { roleid: 'f1000000-0000-4000-8000-00000000f004', name: 'SBRM Admin (copy)', ismanaged: false, _roletemplateid_value: null };
  const MANAGED = { roleid: 'f1000000-0000-4000-8000-00000000f005', name: '#_ looks ours', ismanaged: true, _roletemplateid_value: null };
  await refused(planWith([NARROW, COPY], { envs: NOT_DEV }).then((x) => x.plan), /holds 'SBRM Admin \(copy\)' in the Donor App Dev; outside a dev copy it holds only SBRM's own roles \(unmanaged, named "#_ \.\.\."\)/);
  await refused(planWith([MANAGED], { envs: NOT_DEV }).then((x) => x.plan), /holds '#_ looks ours' in the Donor App Dev; outside a dev copy/);
  assert.equal((await planWith([NARROW, COPY])).plan.mode, 'on', 'a dev copy refuses only System Administrator');
  // a role list that runs past one page is refused whole (never judged on the part that came back)
  {
    const dv = dvAs('admin');
    const get = dv.get;
    dv.get = (p, o) => { const r = get(p, o); return /systemuserroles_association/.test(String(p)) ? { ...r, '@odata.nextLink': 'https://dev.invalid/next' } : r; };
    await refused(C.planComponent(dv, valid(stateJob(dv, 'on')), ctx()), /security roles of .*could not be read \(the role list runs past one page/);
  }
  // a row that did not read back properly is an unreadable answer, never "a role that is not broad" (review F3/F12)
  for (const row of [{}, { roleid: NARROW.roleid }, { ...NARROW, ismanaged: undefined }, { ...NARROW, name: '  ' }]) {
    await refused(planWith([row]).then((x) => x.plan), /security roles of .*could not be read \(a role came back without its id, its name or whether it is managed/);
  }
  // no role, a role read that fails, a team read that fails
  await refused(planWith([]).then((x) => x.plan), /holds no security role in the Donor App Dev/);
  await refused(planWith(null).then((x) => x.plan), /security roles of .*could not be read .*nothing is sent as it/);
  await refused(planWith([NARROW], {}, null).then((x) => x.plan), /security roles of .*could not be read .*nothing is sent as it/);
  // APPLY re-reads them: System Customizer with no environment list handed to apply is NOT a dev copy (fail closed) ...
  {
    const { dv, plan } = await planWith([SC]);
    await refused(applied(plan, dv), /holds System Customizer in the Donor App Dev; outside a dev copy/, 'ApplyRefused');
    assert.deepEqual(nonGets(dv), [], 'nothing was written without the environment list');
    // ... and with it (what the CLI passes), the dev copy applies
    const { res } = await applied(plan, dv, { envs: ENVS });
    assert.equal(res.rows[0].outcome, 'written');
  }
  // a role GIVEN while the approval waits is caught by the after-approval re-read
  {
    const { dv, plan } = await planWith([NARROW]);
    await refused(applied(plan, dv, { envs: ENVS, confirm: () => { dv.flowWriterRoleRows = [NARROW, SA]; return { approved: true }; } }), /holds System Administrator[\s\S]*changed while the approval was waiting/, 'ApplyRefused');
    assert.deepEqual(nonGets(dv), [], 'nothing was written');
  }
  // the narrow role alone: plan and apply, anywhere
  {
    const { dv, plan } = await planWith([NARROW], { envs: NOT_DEV });
    const { res } = await applied(plan, dv);
    assert.equal(res.rows[0].outcome, 'written');
  }
});

// ---- 1.11.63 (Dylan 12/29/26): in the Default environment every user is in a built-in team that holds three Microsoft roles ----

test('team roles: only the listed Microsoft roles, only through the listed team, only in the environment that lists them', async () => {
  const NARROW = { roleid: 'f1000000-0000-4000-8000-00000000f001', name: '#_ toolkit Flow Writer', ismanaged: false, _roletemplateid_value: null };
  const PC = { roleid: 'f1000000-0000-4000-8000-00000000f011', name: 'Project Common', ismanaged: true, _roletemplateid_value: null };
  const PU = { roleid: 'f1000000-0000-4000-8000-00000000f012', name: 'Project User', ismanaged: true, _roletemplateid_value: null };
  const SA = { roleid: 'f1000000-0000-4000-8000-00000000f003', name: 'System Administrator', ismanaged: true, _roletemplateid_value: '627090ff-40a3-4053-8790-584edc5be201' };
  const SC = { roleid: 'f1000000-0000-4000-8000-00000000f002', name: 'System Customizer', ismanaged: true, _roletemplateid_value: '119f245c-3cc8-4b62-b31c-d1a046ced15d' };
  const TEAM = 'f2000000-0000-4000-8000-00000000f009';
  const via = (roles, teamid = TEAM) => [{ teamid, name: 'org-team', roles }];
  const listed = (roles, team = TEAM) => ({ ...ENVS, donorapp: { ...ENVS.donorapp, dev: undefined }, fedev: { ...ENVS.fedev, flow_writer_team_roles: { team, roles } } });
  const OK = listed([PC.roleid, PU.roleid]);
  const planWith = async (rows, teams, envs = OK) => { const dv = dvAs('admin'); dv.flowWriterRoleRows = rows; dv.flowWriterTeams = teams; return { dv, plan: await C.planComponent(dv, valid(stateJob(dv, 'on')), ctx({ envs })) }; };
  const no = (rows, teams, re, envs) => refused(planWith(rows, teams, envs).then((x) => x.plan), re);
  // accepted: plan and apply
  {
    const { dv, plan } = await planWith([NARROW], via([PC, PU]));
    const { res } = await applied(plan, dv, { envs: OK });
    assert.equal(res.rows[0].outcome, 'written');
  }
  // an id written in capitals in the list is the same id
  assert.equal((await planWith([NARROW], via([PC]), listed([PC.roleid.toUpperCase()], TEAM.toUpperCase()))).plan.mode, 'on');
  // another environment's list does not count here
  await no([NARROW], via([PC]), /holds 'Project Common' \(through the team org-team\)/, { ...OK, fedev: { ...ENVS.fedev }, donorapp: OK.fedev });
  // held DIRECTLY, or through another team: refused
  await no([NARROW, PC], via([PC]), /holds 'Project Common' in the Donor App Dev; outside a dev copy/);
  await no([NARROW], via([PC], 'f2000000-0000-4000-8000-00000000f010'), /holds 'Project Common' \(through the team org-team\)/);
  // another role through the same team, whatever its name: refused
  await no([NARROW], via([PC, { ...PC, roleid: 'f1000000-0000-4000-8000-00000000f099' }]), /holds 'Project Common' \(through the team org-team\)/);
  // a listed id that is not a Microsoft (managed) role is not the role that was judged: refused
  await no([NARROW], via([{ ...PC, ismanaged: false }]), /holds 'Project Common' \(through the team org-team\)/);
  // the two broad roles are never accepted, listed or not
  await no([NARROW], via([SA]), /holds System Administrator \(through the team org-team\)/, listed([SA.roleid]));
  await no([NARROW], via([SC]), /holds System Customizer \(through the team org-team\)/, listed([SC.roleid]));
  // the team's roles alone are not a flow writer's role
  await no([], via([PC, PU]), /holds none of SBRM's own roles in the Donor App Dev/);
  // a malformed list accepts nothing
  for (const bad of [[], 'x', { team: TEAM }, { roles: [PC.roleid] }, { team: TEAM, roles: PC.roleid }, { team: null, roles: [PC.roleid] },
    { team: TEAM, roles: [PC.roleid, null] }, { team: TEAM, roles: [[PC.roleid]] }, { team: TEAM, roles: [PC.roleid, 'Project User'] }]) {
    await no([NARROW], via([PC]), /holds 'Project Common'/, { ...OK, fedev: { ...ENVS.fedev, flow_writer_team_roles: bad } });
  }
  // apply reads the list again: with no environment list handed over, nothing is accepted
  {
    const { dv, plan } = await planWith([NARROW], via([PC]));
    await refused(applied(plan, dv), /holds 'Project Common' \(through the team org-team\)/, 'ApplyRefused');
    assert.deepEqual(nonGets(dv), [], 'nothing was written');
  }
  // a role the team gains while the approval waits is caught
  {
    const { dv, plan } = await planWith([NARROW], via([PC]));
    await refused(applied(plan, dv, { envs: OK, confirm: () => { dv.flowWriterTeams = via([PC, SC]); return { approved: true }; } }), /holds System Customizer \(through the team org-team\)[\s\S]*changed while the approval was waiting/, 'ApplyRefused');
    assert.deepEqual(nonGets(dv), [], 'nothing was written');
  }
});

test('team roles: the shipped list is the Default environment alone, its one team and the three roles judged 12/29/26', () => {
  const real = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'envs.json'), 'utf8'));
  assert.deepEqual(Object.keys(real).filter((k) => real[k] && real[k].flow_writer_team_roles), ['default']);
  assert.deepEqual(real.default.flow_writer_team_roles, { team: 'f250dd40-2fb5-eb11-8236-000d3a58b327',
    roles: ['44a6710f-2435-eb11-a813-000d3a33232a', 'ef0ed153-f56c-e911-a818-000d3a1cac04', '5df27bcd-39f7-4d0e-9bf0-b17c3fb23a77'] });
});

test('team roles: whoami and the health check hand the list over, so they say what plan and apply would', () => {
  const src = (f) => require('fs').readFileSync(require('path').join(__dirname, '..', f), 'utf8');
  for (const [f, call, arg] of [['dataverse-write.js', 'flowWriterTarget(', 'envs, env'], ['lib/health.js', 'deps.flowWriter.target(', 'deps.allEnvs || deps.envs, env'],
    ['lib/component.js', 'flowWriterRoute(dv, flow, accessList, job.env', 'envs, job.env'], ['lib/component.js', 'flowWriterRoute(dv, flow, accessList, plan.env', 'envs, plan.env']]) {
    const line = src(f).split('\n').find((l) => l.includes(call) && l.includes('isDevCopy('));
    assert.ok(String(line).includes(`isDevCopy(${arg}), teamRolesOf(${arg}))`), `${f}: ${call}`);
  }
});
