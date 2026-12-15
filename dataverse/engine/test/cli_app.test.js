'use strict';
// The app development kinds through the REAL command line (DESIGN.md §10): check, plan, show, apply (the
// pop-up stubbed), the Write Log row, revert. The module tests (schema.test.js, component.test.js) drive the
// modules directly; this proves the CLI wiring: dispatch by kind, the access read from the Write Access
// table, warn_rows from toolkit.json, the readEnv for the "tried in Donor App Dev first?" check, the log.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sbrmdv-cliapp-'));
process.env.SBRM_DV_HOME = path.join(HOME, 'store');
process.env.SBRM_DV_CONFIG = path.join(HOME, 'config');
fs.mkdirSync(process.env.SBRM_DV_CONFIG, { recursive: true });

const S = require('./fake_schema');
const K = require('./fake_component');
const C = require('../lib/component');

function writeConfig(envs, warnRows = 50) {
  fs.writeFileSync(path.join(process.env.SBRM_DV_CONFIG, 'envs.json'), JSON.stringify(envs));
  fs.writeFileSync(path.join(process.env.SBRM_DV_CONFIG, 'toolkit.json'), JSON.stringify({ warn_rows: warnRows }));
}

// A builder's fake, plus the toolkit's own tables as the CLI reads and writes them: the Write Access rows
// (from that fake's ACCESS fixture), Write Log rows (create + look-up by plan id), nothing else changed.
function withToolkitTables(dv, access, env) {
  const logs = [];
  const rows = Object.entries(access.people).filter(([, p]) => p.envs[env])
    .map(([email, p]) => ({ sbrm_email: email, sbrm_level: p.envs[env], sbrm_merge: false, statecode: 0 }));
  const get = dv.get.bind(dv);
  const create = dv.create ? dv.create.bind(dv) : null;
  dv.get = (p, o) => {
    if (/^sbrm_dataversewriteaccesses\?/.test(p)) return { value: rows };
    const m = /^sbrm_dataversewritelogs\?\$select=[^&]+&\$filter=(.*)$/.exec(p);
    if (m) {
      const id = (/sbrm_planid eq '([^']+)'/.exec(decodeURIComponent(m[1])) || [])[1];
      const mine = logs.filter((r) => r.sbrm_planid === id);
      return mine.length ? { value: mine } : get(p, o);
    }
    return get(p, o);
  };
  dv.create = (set, body, opts) => {
    // Stamped as Dataverse does (createdby = the signed-in person; an undo checks it, pool #6j4f678wvGpHWGpJ).
    if (set === 'sbrm_dataversewritelogs') { logs.push({ ...body, _createdby_value: get('WhoAmI').UserId, createdon: new Date().toISOString() }); return {}; }
    return create(set, body, opts);
  };
  dv.logs = logs;
  return dv;
}

const cli = require('../dataverse-write');
const events = [];
function deps(dv, over = {}) {
  return {
    readConnection: () => dv, writeConnection: () => dv, confirm: () => ({ approved: true }),
    eventConnection: () => ({ createEvent: (b) => { events.push(b); return {}; } }),
    cli: () => ({ version: '1.0.81' }), io: () => ({ home: HOME, cwd: HOME, read: () => null }), guard: () => ({ present: true, blocksBypass: true }),
    ...over,
  };
}
async function go(argv, d) {
  const real = console.log;
  console.log = () => {};
  try {
    const code = await cli.runCli(argv, d);
    return { code, run: cli.lastRun, out: cli.lastRun.output.join('\n') };
  } finally { console.log = real; }
}
let n = 0;
function file(obj) {
  n += 1;
  const f = path.join(HOME, `job-${n}.json`);
  fs.writeFileSync(f, JSON.stringify(obj));
  return f;
}

test('kind schema through the CLI: check, plan (warnings first), show, apply with the pop-up, logged, revert', async () => {
  writeConfig(S.ENVS);
  const dv = withToolkitTables(S.fakeSchemaDv(), S.ACCESS, 'fedev');
  const job = file({
    contract: 'sbrm-dv-job/1', kind: 'schema', env: 'fedev', solution: { uniquename: 'SBRMAdHoc' }, source: 'claude-session', reason: 'A new note column.',
    intent: { verb: 'develop', solution: 'SBRMAdHoc', objects: { columns: 2 } },
    objects: { columns: [{ table: 'sbrm_widget', type: 'text', schema_name: 'sbrm_Fresh', display: 'Fresh' }, { action: 'update', table: 'sbrm_widget', column: 'sbrm_code', set: { display: 'Widget Code' } }] },
  });
  assert.equal((await go(['check', job], deps(dv))).code, 0);
  const planned = await go(['plan', job], deps(dv));
  assert.equal(planned.code, 0, planned.out);
  assert.match(planned.out, /Before you approve:/);
  assert.match(planned.out, /! Lasting: /, 'a new column is lasting');
  const id = planned.run.planId;
  const shown = await go(['show', id], deps(dv));
  assert.equal(shown.code, 0);
  let popup = null;
  const applied = await go(['apply', id], deps(dv, { confirm: (x) => { popup = x; return { approved: true }; } }));
  assert.equal(applied.code, 0, applied.out);
  assert.match(popup.summaryText, /^Before you approve:/);
  assert.equal(dv.logs.length, 1);
  assert.equal(dv.logs[0].sbrm_mode, 'schema');
  assert.equal(dv.logs[0].sbrm_planid, id);
  // Undo: the label goes back; the new column stays (only an admin delete removes it).
  const undo = await go(['revert', id, 'fedev'], deps(dv));
  assert.equal(undo.code, 0, undo.out);
  assert.match(undo.out, new RegExp(`Undo of plan ${id}`));
});

test('kind schema through the CLI: a writer is refused and the refusal is recorded', async () => {
  writeConfig(S.ENVS);
  const dv = withToolkitTables(S.fakeSchemaDv({ email: 'writer@example.org' }), S.ACCESS, 'fedev');
  const job = file({
    contract: 'sbrm-dv-job/1', kind: 'schema', env: 'fedev', solution: { uniquename: 'SBRMAdHoc' }, source: 'claude-session', reason: 'x.',
    intent: { verb: 'develop', solution: 'SBRMAdHoc', objects: { columns: 1 } },
    objects: { columns: [{ table: 'sbrm_widget', type: 'text', schema_name: 'sbrm_Fresh', display: 'Fresh' }] },
  });
  const r = await go(['plan', job], deps(dv));
  assert.equal(r.code, 1);
  assert.match(r.out, /takes develop access/);
  assert.equal(r.run.events[0].reason_code, 'not_permitted');
});

test('kind component through the CLI: snapshot, plan (Not tried in Donor App Dev first), apply, logged, revert', async () => {
  writeConfig(K.ENVS);
  const dv = withToolkitTables(K.fakeComponentDv({ email: 'dev@example.org' }), K.ACCESS, 'donorapp');
  // The read Claude builds from: the snapshot command saves the definition and prints the hash.
  const snap = await go(['snapshot', 'donorapp', 'savedqueries', K.IDS.view], deps(dv));
  assert.equal(snap.code, 0, snap.out);
  const hash = /snapshot_hash: ([0-9a-f]{64})/.exec(snap.out)[1];
  assert.equal(hash, C.snapshot('savedqueries', dv.data.savedqueries[K.IDS.view]).hash);
  const layout = K.LAYOUT.replace('<cell name="fullname" width="300" /><cell name="emailaddress1" width="150" />', '<cell name="emailaddress1" width="150" /><cell name="fullname" width="300" />');
  const job = file({
    contract: 'sbrm-dv-job/1', kind: 'component', env: 'donorapp', source: 'claude-session', reason: 'Email first.',
    component: { set: 'savedqueries', id: K.IDS.view, name: 'Active Donors' }, mode: 'update', definition: { layoutxml: layout }, snapshot_hash: hash,
    intent: { verb: 'update', component: 'view', name: 'Active Donors', changed: ['columns'] },
  });
  const planned = await go(['plan', job], deps(dv, { readConnection: () => dv }));
  assert.equal(planned.code, 0, planned.out);
  assert.match(planned.out, /! Not tried in Donor App Dev first/);
  const id = planned.run.planId;
  const applied = await go(['apply', id], deps(dv));
  assert.equal(applied.code, 0, applied.out);
  assert.equal(dv.logs.length, 1);
  assert.equal(dv.logs[0].sbrm_mode, 'component');
  const undo = await go(['revert', id, 'donorapp'], deps(dv));
  assert.equal(undo.code, 0, undo.out);
});

test('kind setting through the CLI: check, plan (the live flow warning first), show, apply, logged, revert (1.11.12)', async () => {
  const T = require('./fake_setting');
  writeConfig(T.ENVS);
  const dv = withToolkitTables(T.fakeSettingDv(), T.ACCESS, 'hgs');
  const job = file({
    contract: 'sbrm-dv-job/1', kind: 'setting', env: 'hgs', setting: 'sbrm_SharePointDocumentsEnable', value: 'yes', source: 'claude-session',
    reason: 'Turn the documents switch back on.', intent: { verb: 'set', setting: 'sbrm_SharePointDocumentsEnable', value: 'yes' },
  });
  const checked = await go(['check', job], deps(dv));
  assert.equal(checked.code, 0, checked.out);
  const planned = await go(['plan', job], deps(dv));
  assert.equal(planned.code, 0, planned.out);
  assert.match(planned.out, /Before you approve:\n {2}! Can't be fully undone: flows that read it \(Guest > Integrate Documents\)/);
  assert.match(planned.out, /no -> yes/);
  const id = planned.run.planId;
  // What Claude Code's prompt says it approves: the setting, the old and new value, and the warning.
  const { approvalText } = require('../../guard/guard');
  assert.match(approvalText({ verb: 'apply', keys: [id] }), /^Set 'SharePoint Documents - Enable' \(sbrm_SharePointDocumentsEnable\) from "no" to "yes" in the HGS App\. Can't be fully undone: flows that read it/);
  const shown = await go(['show', id], deps(dv));
  assert.equal(shown.code, 0, shown.out);
  assert.match(shown.out, /Value row: /);
  const applied = await go(['apply', id], deps(dv));
  assert.equal(applied.code, 0, applied.out);
  assert.equal(dv.data.environmentvariablevalues.find((r) => r.environmentvariablevalueid === T.IDS.docsVal).value, 'yes');
  assert.equal(dv.logs.length, 1);
  assert.equal(dv.logs[0].sbrm_mode, 'setting');
  assert.equal(dv.logs[0].sbrm_planid, id);
  const undo = await go(['revert', id, 'hgs'], deps(dv));
  assert.equal(undo.code, 0, undo.out);
  assert.match(undo.out, /yes -> no/);
});

test('kind setting through the CLI: a develop-level person is refused and the refusal is recorded', async () => {
  const T = require('./fake_setting');
  writeConfig(T.ENVS);
  const dv = withToolkitTables(T.fakeSettingDv({ email: 'dev@example.org' }), T.ACCESS, 'hgs');
  const job = file({
    contract: 'sbrm-dv-job/1', kind: 'setting', env: 'hgs', setting: 'sbrm_SharePointDocumentsEnable', value: 'yes', source: 'claude-session',
    reason: 'x.', intent: { verb: 'set', setting: 'sbrm_SharePointDocumentsEnable', value: 'yes' },
  });
  const r = await go(['plan', job], deps(dv));
  assert.equal(r.code, 1);
  assert.match(r.out, /takes admin access/);
  assert.equal(r.run.events[0].reason_code, 'not_permitted');
});

test('kind role through the CLI: check, plan (ends access first), show, the prompt headline, apply, logged, revert (1.11.13)', async () => {
  const T = require('./fake_role');
  writeConfig(T.ENVS);
  const dv = withToolkitTables(T.fakeRoleDv(), T.ACCESS, 'hgs');
  const job = file({
    contract: 'sbrm-dv-job/1', kind: 'role', env: 'hgs', source: 'claude-session', reason: 'Tim steps back.',
    rows: [{ user: 'tim@example.org', role: '#_ SBRM Normal', action: 'remove' }], intent: { verb: 'roles', add: 0, remove: 1 },
  });
  const checked = await go(['check', job], deps(dv));
  assert.equal(checked.code, 0, checked.out);
  const planned = await go(['plan', job], deps(dv));
  assert.equal(planned.code, 0, planned.out);
  assert.match(planned.out, /Before you approve:\n {2}! Ends access: Tim Molloy loses '#_ SBRM Normal' in the HGS apps/);
  const id = planned.run.planId;
  // What Claude Code's prompt says it approves: who, which role, and the warning.
  const { approvalText } = require('../../guard/guard');
  assert.match(approvalText({ verb: 'apply', keys: [id] }), /^Remove '#_ SBRM Normal' from Tim Molloy \(tim@example\.org\) in the HGS apps\. Ends access: Tim Molloy loses/);
  const shown = await go(['show', id], deps(dv));
  assert.equal(shown.code, 0, shown.out);
  assert.match(shown.out, /Role copy: /);
  const applied = await go(['apply', id], deps(dv));
  assert.equal(applied.code, 0, applied.out);
  assert.ok(!dv.data.userroles.some((g) => g.user === T.IDS.tim && g.role === T.IDS.normal));
  assert.equal(dv.logs.length, 1);
  assert.equal(dv.logs[0].sbrm_mode, 'role');
  assert.equal(dv.logs[0].sbrm_planid, id);
  const undo = await go(['revert', id, 'hgs'], deps(dv));
  assert.equal(undo.code, 0, undo.out);
  assert.match(undo.out, /Add '#_ SBRM Normal' to Tim Molloy/);
});

// 1.11.54 C1 review F2: the result line counted a landed, unverified change as "not done" with no qualifier.
test('an app change that landed but could not be read back says so on the result line', async () => {
  const T = require('./fake_role');
  const { readsFailAfter } = require('./reads_fail_after');
  writeConfig(T.ENVS);
  const dv = withToolkitTables(T.fakeRoleDv(), T.ACCESS, 'hgs');
  const job = file({
    contract: 'sbrm-dv-job/1', kind: 'role', env: 'hgs', source: 'claude-session', reason: 'Tim steps back.',
    rows: [{ user: 'tim@example.org', role: '#_ SBRM Normal', action: 'remove' }], intent: { verb: 'roles', add: 0, remove: 1 },
  });
  const planned = await go(['plan', job], deps(dv));
  readsFailAfter(dv, 'revokeRole');
  const r = await go(['apply', planned.run.planId], deps(dv));
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /0 done, 1 not done \(1 of them went through but could not be verified\), 0 left out/, r.out);
});

test('kind role through the CLI: a develop-level person is refused and the refusal is recorded', async () => {
  const T = require('./fake_role');
  writeConfig(T.ENVS);
  const dv = withToolkitTables(T.fakeRoleDv({ email: 'dev@example.org' }), T.ACCESS, 'hgs');
  const job = file({
    contract: 'sbrm-dv-job/1', kind: 'role', env: 'hgs', source: 'claude-session', reason: 'x.',
    rows: [{ user: 'tim@example.org', role: '#_ SBRM Normal', action: 'remove' }], intent: { verb: 'roles', add: 0, remove: 1 },
  });
  const r = await go(['plan', job], deps(dv));
  assert.equal(r.code, 1);
  assert.match(r.out, /takes admin access/);
  assert.equal(r.run.events[0].reason_code, 'not_permitted');
});

test('a records job on systemusers or roles points at kind role (1.11.13)', async () => {
  const T = require('./fake_role');
  writeConfig(T.ENVS);
  const dv = withToolkitTables(T.fakeRoleDv(), T.ACCESS, 'hgs');
  const job = file({
    contract: 'sbrm-dv-job/1', kind: 'rows', env: 'hgs', table: 'systemusers', mode: 'update', source: 'claude-session', reason: 'x.',
    intent: { verb: 'update', table: 'systemusers', count: 1, fields: ['fullname'] },
    rows: [{ id: T.IDS.tim, name: 'Tim Molloy', body: { fullname: 'X' } }],
  });
  const r = await go(['plan', job], deps(dv));
  assert.equal(r.code, 1);
  assert.match(r.out, /A person's security roles are given or taken with kind "role", which takes admin access/);
});

test('web resource through the CLI: snapshot saves the decoded file to edit, its bytes go back as base64, plan, apply, publish that web resource', async () => {
  writeConfig(K.ENVS);
  const dv = withToolkitTables(K.fakeComponentDv({ email: 'admin@example.org' }), K.ACCESS, 'donorapp');
  const snap = await go(['snapshot', 'donorapp', 'webresourceset', K.IDS.wr], deps(dv));
  assert.equal(snap.code, 0, snap.out);
  const hash = /snapshot_hash: ([0-9a-f]{64})/.exec(snap.out)[1];
  assert.equal(hash, C.snapshot('webresourceset', dv.data.webresourceset[K.IDS.wr]).hash);
  const textFile = /content saved for editing: (.+)$/m.exec(snap.out)[1].trim();
  assert.ok(textFile.endsWith('.js'), textFile);
  assert.equal(fs.readFileSync(textFile, 'utf8'), K.SCRIPT, 'the exact bytes, CRLF kept');
  // edit the file as Claude would, and send its bytes back
  fs.writeFileSync(textFile, K.SCRIPT.replace('setVisible(true)', 'setVisible(false)'), 'utf8');
  const job = file({
    contract: 'sbrm-dv-job/1', kind: 'component', env: 'donorapp', source: 'claude-session', reason: 'Hide the phone.',
    component: { set: 'webresourceset', id: K.IDS.wr, name: 'sbrm_contact.js' }, mode: 'update',
    definition: { content: fs.readFileSync(textFile).toString('base64') }, snapshot_hash: hash,
    intent: { verb: 'update', component: 'web resource', name: 'sbrm_contact.js', changed: ['content'] },
  });
  const planned = await go(['plan', job], deps(dv, { readConnection: () => dv }));
  assert.equal(planned.code, 0, planned.out);
  assert.match(planned.out, /Can't be fully undone: publishes new code in the web resource 'sbrm_contact\.js'/);
  assert.match(planned.out, /Content: 5 lines -> 5 lines \(1 removed, 1 added\)/);
  const applied = await go(['apply', planned.run.planId], deps(dv));
  assert.equal(applied.code, 0, applied.out);
  assert.deepEqual(dv.calls.filter((c) => c.path === 'PublishXml').map((c) => c.body), [{ webresources: [`{${K.IDS.wr}}`] }]);
  assert.equal(Buffer.from(dv.data.webresourceset[K.IDS.wr].content, 'base64').toString('utf8'), K.SCRIPT.replace('setVisible(true)', 'setVisible(false)'));
});

test('snapshot refuses a bad set or id without reading anything', async () => {
  writeConfig(K.ENVS);
  const dv = withToolkitTables(K.fakeComponentDv(), K.ACCESS, 'donorapp');
  const r = await go(['snapshot', 'donorapp', 'contacts', K.IDS.view], deps(dv));
  assert.equal(r.code, 2);
  assert.match(r.out, /snapshot <env> <set> <id>/);
});

test('snapshot never saves a flow that holds a plain-text secret (1.10.1)', async () => {
  writeConfig(K.ENVS);
  const dv = withToolkitTables(K.fakeComponentDv({ email: 'dev@example.org' }), K.ACCESS, 'donorapp');
  const r = await go(['snapshot', 'donorapp', 'workflows', K.IDS.secretflow], deps(dv));
  assert.equal(r.code, 1);
  assert.match(r.out, /holds a secret in plain text .*Nothing was saved/);
  const jobs = path.join(process.env.SBRM_DV_HOME, 'jobs');
  assert.ok(!fs.existsSync(jobs) || !fs.readdirSync(jobs).some((f) => f.includes(K.IDS.secretflow)), 'no file written');
});

test('kinds appuser and securityrole through the CLI: check, plan, show, the prompt, apply, logged, revert (1.11.31)', async () => {
  const T = require('./fake_identity');
  writeConfig(T.ENVS);
  const dv = withToolkitTables(T.fakeIdentityDv(), T.ACCESS, 'hgs');
  // 1. the application user
  const uj = file({
    contract: 'sbrm-dv-job/1', kind: 'appuser', env: 'hgs', action: 'create', client_id: T.IDS.newClient, source: 'claude-session',
    reason: 'The test job signs in as its own Entra app.', intent: { verb: 'appuser', action: 'create', client_id: T.IDS.newClient },
  });
  const checked = await go(['check', uj], deps(dv));
  assert.equal(checked.code, 0, checked.out);
  assert.match(checked.out, /an application user change in the HGS apps/);
  const planned = await go(['plan', uj], deps(dv));
  assert.equal(planned.code, 0, planned.out);
  assert.match(planned.out, /Lasting: a new application user for the Entra app d4000000/);
  const { approvalText } = require('../../guard/guard');
  assert.match(approvalText({ verb: 'apply', keys: [planned.run.planId] }), /^Create an application user for the Entra app d4000000-0000-0000-0000-000000000001 \(business unit SBRM Homeless\) in the HGS apps/);
  const shown = await go(['show', planned.run.planId], deps(dv));
  assert.equal(shown.code, 0, shown.out);
  const applied = await go(['apply', planned.run.planId], deps(dv));
  assert.equal(applied.code, 0, applied.out);
  assert.ok(dv.data.systemusers.some((u) => u.applicationid === T.IDS.newClient));
  assert.equal(dv.logs[0].sbrm_mode, 'appuser');
  const undoUser = await go(['revert', planned.run.planId, 'hgs'], deps(dv));
  assert.equal(undoUser.code, 0, undoUser.out);
  assert.match(undoUser.out, /Switch off the application user # New Entra App/);

  // 2. the role
  const rj = file({
    contract: 'sbrm-dv-job/1', kind: 'securityrole', env: 'hgs', name: '#_ sbrmapps Test Job (read)', source: 'claude-session',
    reason: 'The test job reads guests.', privileges: [{ table: 'sbrm_guest', access: ['read'], depth: 'organization' }],
    intent: { verb: 'securityrole', name: '#_ sbrmapps Test Job (read)', privileges: 1, writes: false },
  });
  const rp = await go(['plan', rj], deps(dv));
  assert.equal(rp.code, 0, rp.out);
  assert.match(approvalText({ verb: 'apply', keys: [rp.run.planId] }), /read sbrm_guest \(organization\)/);
  const ra = await go(['apply', rp.run.planId], deps(dv));
  assert.equal(ra.code, 0, ra.out);
  assert.ok(dv.data.roles.some((r) => r.name === '#_ sbrmapps Test Job (read)'));
  assert.equal(dv.logs[dv.logs.length - 1].sbrm_mode, 'securityrole');
  const undoRole = await go(['revert', rp.run.planId, 'hgs'], deps(dv));
  assert.equal(undoRole.code, 0, undoRole.out);
  assert.match(undoRole.out, /Delete the security role '#_ sbrmapps Test Job \(read\)'/);
});

test('kind securityrole through the CLI: a write without "writes": true is refused at check, nothing planned', async () => {
  const T = require('./fake_identity');
  writeConfig(T.ENVS);
  const dv = withToolkitTables(T.fakeIdentityDv(), T.ACCESS, 'hgs');
  const rj = file({
    contract: 'sbrm-dv-job/1', kind: 'securityrole', env: 'hgs', name: '#_ x', source: 'claude-session', reason: 'x.',
    privileges: [{ table: 'contact', access: ['write'], depth: 'user' }], intent: { verb: 'securityrole', name: '#_ x', privileges: 1, writes: true },
  });
  const r = await go(['plan', rj], deps(dv));
  assert.notEqual(r.code, 0);
  assert.match(r.out, /needs "writes": true/);
  assert.deepEqual(dv.calls.filter((c) => c.method !== 'GET'), []);
});
