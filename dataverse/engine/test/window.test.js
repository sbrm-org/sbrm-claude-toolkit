'use strict';
// The Donor App Dev window (1.11.61, lib/window.js): one Yes, two hours, ordinary Donor App Dev changes only. Each test is
// named by the wrong thing it catches. The guard is spawned for real; the engine runs in-process on a fake Dataverse.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sbrmdv-window-'));
process.env.SBRM_DV_HOME = path.join(HOME, 'store'); // never the real store (CLAUDE.md trap)
process.env.SBRM_DV_CONFIG = path.join(HOME, 'config');
fs.mkdirSync(process.env.SBRM_DV_CONFIG, { recursive: true });
// The toolkit's own app list, so the guard (which reads its own copy) and the engine agree on the hosts.
const DV_DIR = path.join(__dirname, '..', '..');
fs.copyFileSync(path.join(DV_DIR, 'envs.json'), path.join(process.env.SBRM_DV_CONFIG, 'envs.json'));
const ENVS = JSON.parse(fs.readFileSync(path.join(DV_DIR, 'envs.json'), 'utf8').replace(/^\ufeff/, ''));

const { fakeDv, IDS } = require('./fake');
const W = require('../lib/window');
const T = require('../lib/ticket');
const store = require('../lib/store');
const severity = require('../lib/severity');
const cli = require('../dataverse-write');

const GUARD = path.join(DV_DIR, 'guard', 'guard.js');
const ENG = path.join(__dirname, '..', 'dataverse-write.js').replace(/\\/g, '/');
const [AP, OP] = [['ap', 'ply'].join(''), ['op', 'en'].join('')];
const ME = { systemuserid: IDS.me, email: 'dgross@example.org', fullname: 'Dana Admin' };
const FILE = () => path.join(store.dir('config'), 'window.json');
const HOUR = 3600 * 1000;

const sev = (over = {}) => severity.assess({ count: 1, noun: 'contacts', ...over }, { warnRows: 50 });
const planOf = (over = {}) => ({
  contract: 'sbrm-dv-job/1', kind: 'rows', env: 'fedev', host: ENVS.fedev.host, app: ENVS.fedev.name, mode: 'update', table: 'contacts',
  identity: { ...ME }, labels: { singular: 'Contact', plural: 'Contacts' }, rows: [{ body: { address1_city: 'x' } }], severity: sev(), ...over,
});
const part = (over = {}, facts = {}) => planOf({ kind: 'component', mode: 'update', need: 'develop', component: { set: 'savedqueries', name: 'V' }, facts: { toolkit: [], connections_added: false, live_on: false, state: 0, sections: ['columns'], sensitive: [], ...facts }, act_as: null, ...over });
const schema = (over = {}) => planOf({ kind: 'schema', mode: 'schema', admin_only: false, steps: [{ object: 'column', action: 'create', body: { RequiredLevel: { Value: 'None' } } }], publish: { entities: ['contact'], optionsets: [] }, severity: sev({ lasting: ['creates the column x'] }), ...over });
const saved = (p) => store.savePlan(p).id;

const openNow = (over = {}) => W.open({ person: ME, host: ENVS.fedev.host, opened: new Date().toISOString(), ...over });
const noWindow = () => { fs.rmSync(FILE(), { force: true }); };
const clearTickets = () => { const d = store.dir(path.join('config', 'tickets')); for (const f of fs.readdirSync(d)) fs.rmSync(path.join(d, f), { force: true }); };
const tickets = () => fs.readdirSync(store.dir(path.join('config', 'tickets'))).sort();

// One hook call to the real guard. -> { status, decision, reason, stderr }
function guard(command, over = {}) {
  const input = { tool_name: 'Bash', tool_input: { command }, permission_mode: 'default', cwd: HOME, session_id: 's1', ...over };
  const env = { ...process.env };
  delete env.SBRM_DV_CONFIG;
  const r = spawnSync(process.execPath, [GUARD], { input: JSON.stringify(input), encoding: 'utf8', env });
  const out = r.stdout ? JSON.parse(r.stdout).hookSpecificOutput : {};
  return { status: r.status, decision: out.permissionDecision, reason: out.permissionDecisionReason, stderr: r.stderr };
}
const applyLine = (...ids) => `node "${ENG}" ${AP} ${ids.join(' ')}`;
const openLine = `node "${ENG}" window ${OP}`;

// ---- lib/window.js: which windows count ----

test('a window that is missing, garbage, edited, signed with another key, too long, expired or future-dated counts as open', () => {
  noWindow();
  assert.deepEqual(W.read({ envs: ENVS }), { ok: false, why: 'none is open' });
  const win = openNow();
  assert.match(win.id, W.ID);
  assert.equal(Date.parse(win.expires) - Date.parse(win.opened), 2 * HOUR);
  assert.equal(W.read({ envs: ENVS }).win.id, win.id);
  const at = Date.parse(win.opened);
  assert.equal(W.read({ envs: ENVS, now: at + 2 * HOUR }).ok, true, 'the last moment');
  assert.match(W.read({ envs: ENVS, now: at + 2 * HOUR + 1 }).why, /^it ended at \d/);
  assert.equal(W.read({ envs: ENVS, now: at - 60 * 1000 }).ok, true, 'a clock a minute behind');
  assert.match(W.read({ envs: ENVS, now: at - 60 * 1000 - 1 }).why, /starts later/);

  const put = (o) => fs.writeFileSync(FILE(), typeof o === 'string' ? o : JSON.stringify(o));
  const resign = (o) => { const { sig, ...rest } = o; return { ...rest, sig: crypto.createHmac('sha256', store.planKey()).update(`window|${store.canonical(rest)}`).digest('hex') }; };
  put({ ...win, expires: new Date(at + 8 * HOUR).toISOString() });
  assert.match(W.read({ envs: ENVS }).why, /changed after it was opened/);
  put(resign({ ...win, expires: new Date(at + 8 * HOUR).toISOString() }));
  assert.match(W.read({ envs: ENVS }).why, /not two hours/, 'even with a good signature');
  put(resign({ ...win, env: 'donorapp', host: ENVS.donorapp.host }));
  assert.match(W.read({ envs: ENVS }).why, /not for Donor App Dev/);
  put(resign({ ...win, host: ENVS.donorapp.host }));
  assert.match(W.read({ envs: ENVS }).why, /not for Donor App Dev/);
  put(resign({ ...win, opened: 'x', expires: 'y' }));
  assert.equal(W.read({ envs: ENVS }).ok, false, 'times that are not times');
  put({ ...win, sig: crypto.createHmac('sha256', 'another key').update('x').digest('hex') });
  assert.equal(W.read({ envs: ENVS }).ok, false);
  put({ ...win, sig: undefined });
  assert.equal(W.read({ envs: ENVS }).ok, false);
  put(resign({ ...win, v: 2 }));
  assert.match(W.read({ envs: ENVS }).why, /damaged/);
  for (const bad of ['', 'not json', 'null', '[]', '5']) { put(bad); assert.equal(W.read({ envs: ENVS }).ok, false, bad); }
  noWindow();
});

test('closing one window removes another; opening twice adds the times', () => {
  const a = openNow();
  const b = openNow();
  assert.notEqual(a.id, b.id);
  assert.equal(W.read({ envs: ENVS }).win.id, b.id);
  assert.ok(Date.parse(b.expires) - Date.now() <= 2 * HOUR);
  assert.equal(W.close(a.id), false, 'the old one named: the new one stays');
  assert.equal(W.read({ envs: ENVS }).ok, true);
  assert.equal(W.close(b.id), true);
  assert.equal(W.close(), false, 'nothing left');
  fs.writeFileSync(FILE(), 'not json');
  assert.equal(W.close(), true, 'a damaged file is removed too');
  assert.deepEqual(fs.readdirSync(store.dir('config')).filter((f) => /window/.test(f)), [], 'no temp file left');
});

// ---- the rule table ----

test('an ordinary Donor App Dev change asks', () => {
  const ctx = { win: openNow(), envs: ENVS };
  for (const [what, p] of [
    ['row update', planOf()], ['row create', planOf({ mode: 'create' })], ['50 rows', planOf({ severity: sev({ count: 50 }) })],
    ['view update', part()], ['view create', part({ mode: 'create', severity: sev({ lasting: ['creates the view V'] }) })],
    ['a flow that is off, edited', part({ component: { set: 'workflows', name: 'F' } })],
    ['a flow turned off', part({ mode: 'off', component: { set: 'workflows', name: 'F' } }, { live_on: true })],
    ['a new column', schema()],
  ]) assert.equal(W.whyNot(p, ctx), null, what);
});

test('something the window must never cover runs without asking', () => {
  const win = openNow();
  const ctx = { win, envs: ENVS };
  const asks = (what, p, re) => assert.match(String(W.whyNot(p, ctx)), re, what);
  asks('a Donor App plan', planOf({ env: 'donorapp', host: ENVS.donorapp.host, app: ENVS.donorapp.name }), /not a Donor App Dev/);
  asks('fedev by name, another server', planOf({ host: ENVS.donorapp.host }), /not a Donor App Dev/);
  asks('another app name', planOf({ app: 'Donor App' }), /not a Donor App Dev/);
  asks('another env key', planOf({ env: 'donorapp' }), /not a Donor App Dev/);
  asks('another person', planOf({ identity: { ...ME, systemuserid: IDS.jane } }), /another person/);
  asks('no person', planOf({ identity: null }), /another person/);
  asks('large', planOf({ severity: sev({ count: 51 }) }), /large/);
  asks('large by its count, the flag missing', planOf({ severity: { ...sev({ count: 51 }), large: false } }), /large/);
  asks('large by its flag', planOf({ severity: { ...sev(), large: true } }), /large/);
  asks('irreversible', planOf({ severity: sev({ irreversible: ['x'] }) }), /cannot be fully undone/);
  asks('ends access', planOf({ severity: sev({ ends: ['x'] }) }), /who has access/);
  asks('gives access', planOf({ severity: sev({ gives: ['x'] }) }), /who has access/);
  asks('a note', planOf({ severity: sev({ notes: ['x'] }) }), /note to read/);
  asks('unproven', planOf({ severity: sev({ unproven: 'Not tried' }) }), /note to read/);
  asks('no severity', planOf({ severity: null }), /cannot be read/);
  asks('a severity with no count', planOf({ severity: { ...sev(), count: undefined } }), /cannot be read/);
  asks('a severity missing a list', planOf({ severity: { ...sev(), ends: undefined } }), /cannot be read/);
  for (const t of ['sbrm_dataversewriteaccesses', 'sbrm_dataversewritelogs', 'sbrm_dataverseevents']) asks(t, planOf({ table: t }), /toolkit's own/);
  asks('no table', planOf({ table: undefined }), /toolkit's own/);
  asks('a row mode it does not know', planOf({ mode: 'delete' }), /record delete/);
  for (const m of ['delete', 'on', 'own', 'anything']) asks(`app part ${m}`, part({ mode: m }), /app part/);
  asks('admin app part', part({ need: 'admin' }), /admin access/);
  asks('app part with no level', part({ need: undefined }), /admin access/);
  asks('app part with no facts', part({ facts: null }), /admin access/);
  asks('the Flow Writer', part({ act_as: { app: 'x' } }), /Flow Writer/);
  asks('a toolkit table in it', part({}, { toolkit: ['sbrm_dataverseevent'] }), /toolkit's own/);
  asks('a swapped connection', part({}, { connections_added: true }), /connection/);
  asks('a flow that is on, edited', part({ component: { set: 'workflows', name: 'F' } }, { live_on: true }), /flow that is on/);
  asks('a flow whose state is not known', part({ component: { set: 'workflows', name: 'F' } }, { live_on: undefined }), /flow that is on/);
  const flow = (facts, over = {}) => part({ component: { set: 'workflows', name: 'F' }, ...over }, facts);
  asks('a flow connection removed', flow({ sections: ['connections'] }), /connection/);
  for (const state of [null, undefined, 1, 2, '0']) asks(`a flow in state ${state}`, flow({ state }), /flow that is on, or whose state/);
  asks('form scripts changed', part({ component: { set: 'systemforms', name: 'F' } }, { sections: ['events'] }), /script/);
  asks('a script hook taken off', part({}, { sensitive: ['removes a script'] }), /removes a script/);
  asks('no list of what changed', part({}, { sections: undefined }), /cannot be read/);
  asks('no list of what is sensitive', part({}, { sensitive: undefined }), /cannot be read/);
  for (const set of ['sitemaps', 'webresourceset', 'newset', undefined]) asks(`app part in ${set}`, part({ component: { set, name: 'X' } }), /not a view, a form or a flow/);
  asks('a row with a warning', planOf({ rows: [{ body: { x: 1 }, warnings: ['the names differ'] }] }), /warning/);
  asks('a new owner', planOf({ rows: [{ body: { x: 1 }, warnings: [] }, { body: { 'ownerid@odata.bind': '/systemusers(1)' }, warnings: [] }] }), /owns a record/);
  asks('rows that cannot be read', planOf({ rows: undefined }), /cannot be read/);
  const st = (s, over = {}) => schema({ steps: [{ object: 'column', action: 'update', body: {}, ...s }], ...over });
  asks('a column made required', st({ fields: { RequiredLevel: 'ApplicationRequired' } }), /required/);
  asks('a new required column', st({ action: 'create', body: { RequiredLevel: { Value: 'ApplicationRequired' } } }), /required/);
  asks('a new required lookup', st({ object: 'relationship', action: 'create', body: { Lookup: { RequiredLevel: { Value: 'ApplicationRequired' } } } }), /required/);
  asks('a longer column', st({ fields: { MaxLength: 4000 } }), /longer/);
  asks('a shared choice', schema({ publish: { entities: [], optionsets: ['sbrm_x'] } }), /shared choice/);
  asks('no steps', schema({ steps: undefined }), /cannot be read/);
  asks('no publish list', schema({ publish: undefined }), /cannot be read/);
  asks('an object it does not know', st({ object: 'plugin' }), /does not know/);
  assert.equal(W.whyNot(st({ fields: { DisplayName: 'New' }, body: { RequiredLevel: { Value: 'ApplicationRequired' }, MaxLength: 200 } }), ctx), null, 'renaming a column that is already required is ordinary');
  asks('admin schema', schema({ admin_only: true }), /admin access/);
  asks('schema with no level', schema({ admin_only: undefined }), /admin access/);
  for (const k of ['merge', 'unmerge', 'setting', 'role', 'appuser', 'securityrole', 'command', 'duperule', 'new kind', undefined]) asks(`kind ${k}`, planOf({ kind: k }), /change$/);
  assert.match(String(W.whyNot(null, ctx)), /not a Donor App Dev/);
});

test('a line of many small changes gets round the large-change rule', () => {
  const ctx = { win: openNow(), envs: ENVS };
  const p = planOf({ severity: sev({ count: 30 }) });
  assert.equal(W.whyLineAsks([p], ctx), null);
  assert.equal(W.whyLineAsks([planOf({ severity: sev({ count: 20 }) }), p], ctx), null, '50 together');
  assert.match(W.whyLineAsks([p, p], ctx), /together/);
  assert.match(W.whyLineAsks([p, planOf({ kind: 'merge' })], ctx), /merge/);
  assert.match(W.whyLineAsks([], ctx), /no plan/);
});

test('the planners\' own plans do not have the shape the window reads', async () => {
  const C = require('../lib/component');
  const S = require('../lib/schema');
  const F = require('./fake_component');
  const M = require('./fake_schema');
  const dv = F.fakeComponentDv({ email: 'admin@example.org' });
  const snap = C.snapshot('savedqueries', dv.data.savedqueries[F.IDS.view]);
  const layoutxml = F.LAYOUT.replace('width="300"', 'width="310"');
  assert.notEqual(layoutxml, F.LAYOUT);
  const raw = { contract: 'sbrm-dv-job/1', kind: 'component', env: 'fedev', source: 'test', reason: 'Wider.', component: { set: 'savedqueries', id: F.IDS.view, name: 'Active Donors' },
    mode: 'update', definition: { layoutxml }, snapshot_hash: snap.hash, intent: { verb: 'update', component: 'view', name: 'Active Donors', changed: ['columns'] } };
  const v = C.validateComponentJob(raw, { envs: F.ENVS });
  assert.deepEqual(v.errors, []);
  const p = await C.planComponent(dv, v.job, { envs: F.ENVS, access: F.ACCESS, warnRows: 50, readEnv: () => F.devDv({}) });
  const win = (envs, who) => ({ envs, win: { host: envs.fedev.host, person: { systemuserid: who } } });
  assert.equal(W.whyNot(p, win(F.ENVS, p.identity.systemuserid)), null, 'a view edit is covered');

  const sdv = M.fakeSchemaDv({ email: 'dgross@example.org' });
  const objects = { columns: [{ table: 'contact', schema_name: 'sbrm_Wtest', display: 'W', type: 'text', max_length: 50 }] };
  const sv = S.validateSchemaJob({ contract: 'sbrm-dv-job/1', kind: 'schema', env: 'fedev', solution: { uniquename: 'SBRMAdHoc' }, source: 'test', reason: 'A column.', intent: { verb: 'develop', solution: 'SBRMAdHoc', objects: { columns: 1 } }, objects }, { envs: M.ENVS });
  assert.deepEqual(sv.errors, []);
  const sp = await S.planSchema(sdv, sv.job, { envs: M.ENVS, access: M.ACCESS, warnRows: 50 });
  assert.equal(W.whyNot(sp, win(M.ENVS, sp.identity.systemuserid)), null, 'a new column is covered');
});

// ---- the ticket's mark ----

test('the window mark can be stripped, swapped, added, or used on anything but a plan', () => {
  clearTickets();
  const id = '20261228-150000-abcdef12';
  const w = 'W-20261228-150000-0a0b0c0d';
  const dirOf = store.dir(path.join('config', 'tickets'));
  const t = T.mint(id, { w });
  assert.deepEqual([t.w, T.check(id).w, T.check(id).ok], [w, w, true]);
  const put = (x) => fs.writeFileSync(path.join(dirOf, `${id}.json`), JSON.stringify(x));
  const { w: gone, ...bare } = t;
  put(bare);
  assert.equal(T.take(id).why, 'not signed by this machine', 'stripped');
  put({ ...t, w: 'W-20261228-150000-ffffffff' });
  assert.equal(T.take(id).why, 'not signed by this machine', 'swapped');
  put({ ...t, w: null });
  assert.equal(T.take(id).why, 'damaged');
  const plain = T.mint(id);
  put({ ...plain, w });
  assert.equal(T.take(id).why, 'not signed by this machine', 'added');
  T.mint(id, { w });
  const got = T.take(id);
  assert.equal(got.approval.w, w);
  assert.equal(T.verify(got.approval), true);
  assert.equal(T.verify({ ...got.approval, w: undefined }), false);
  assert.equal(T.verify({ key: got.approval.key, created: got.approval.created, nonce: got.approval.nonce, sig: got.approval.sig }), false);
  T.mint(id);
  const old = T.take(id);
  assert.equal('w' in old.approval, false);
  assert.equal(T.verify(old.approval), true, 'a ticket without the mark is as it was');
  assert.throws(() => T.mint('resolve-D-1003', { w }), /not a plan ticket/);
  assert.throws(() => T.mint(W.KEY, { w }), /not a plan ticket/);
  assert.throws(() => T.mint(id, { w: 'anything' }), /not a plan ticket/);
  T.mint(W.KEY);
  assert.equal(T.verify(T.take(W.KEY).approval), false, 'the Yes that opens a window approves no write');
});

test('a ticket let through in a window is reported as a prompt nobody answered', () => {
  clearTickets();
  const id = '20261228-150100-abcdef12';
  T.mint(id, { w: 'W-20261228-150000-0a0b0c0d' });
  assert.equal(Boolean(T.pending()), false, 'no prompt is open');
  T.mint('20261228-150200-abcdef12');
  assert.equal(Boolean(T.pending()), true);
  clearTickets();
  const late = Date.now() - T.TTL_MS - 5 * 60 * 1000;
  T.mint(id, { w: 'W-20261228-150000-0a0b0c0d', now: late });
  T.mint(W.KEY, { now: late });
  for (const f of tickets()) fs.utimesSync(path.join(store.dir(path.join('config', 'tickets')), f), late / 1000, late / 1000); // it goes by the file's age
  T.sweep();
  const lines = fs.readFileSync(path.join(store.dir('events'), 'events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((e) => e.reason_code === 'approval_unused').map((e) => e.headline);
  assert.ok(lines.some((h) => /let through inside the Donor App Dev window W-20261228-150000-0a0b0c0d and never ran/.test(h)), lines.join('\n'));
  assert.ok(lines.some((h) => /asked to approve opening a Donor App Dev window and it never ran/.test(h)), lines.join('\n'));
  assert.deepEqual(tickets(), []);
});

// ---- the guard ----

test('the guard asks for a covered change in an open window, or allows one with none open', () => {
  clearTickets();
  noWindow();
  const id = saved(planOf());
  const before = guard(applyLine(id));
  assert.equal(before.decision, 'ask');
  assert.equal(T.check(id).w, undefined);
  const win = openNow();
  for (const permission_mode of ['default', 'acceptEdits', 'auto']) {
    clearTickets();
    const r = guard(applyLine(id), { permission_mode });
    assert.equal(r.decision, 'allow', permission_mode);
    assert.match(r.reason, /inside the Donor App Dev window \(until \d{1,2}:\d{2} [AP]M\)/);
    assert.equal(T.check(id).w, win.id);
  }
  clearTickets();
  const id2 = saved(schema());
  assert.equal(guard(applyLine(id, id2)).decision, 'allow', 'a line of two');
  assert.deepEqual([T.check(id).w, T.check(id2).w], [win.id, win.id]);
});

test('inside a window, a line that must ask or be refused is let through', () => {
  const id = saved(planOf());
  openNow();
  const askedPlain = (what, r, key) => { assert.equal(r.decision, 'ask', what); assert.equal(T.check(key).w, undefined, `${what}: a plain ticket`); clearTickets(); };
  clearTickets();
  askedPlain('plan mode', guard(applyLine(id), { permission_mode: 'plan' }), id);
  const live = saved(planOf({ env: 'donorapp', host: ENVS.donorapp.host, app: ENVS.donorapp.name }));
  askedPlain('a live app', guard(applyLine(live)), live);
  const role = saved(planOf({ kind: 'role' }));
  askedPlain('a role', guard(applyLine(role)), role);
  const both = guard(applyLine(id, role));
  assert.equal(T.check(role).w, undefined);
  askedPlain('one of the two', both, id);
  askedPlain('a resolve', guard(`node "${ENG}" resolve D-1003 fixed "done"`), 'resolve-D-1003');
  const edited = saved(planOf());
  const f = path.join(store.dir('plans'), `${edited}.json`);
  fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), rows: [{ body: { address1_city: 'other' } }] }));
  askedPlain('an edited plan', guard(applyLine(edited)), edited);
  askedPlain('no such plan', guard(applyLine('20261228-000000-00000000')), '20261228-000000-00000000');
  for (const [what, line, over] of [
    ['a subagent', applyLine(id), { agent_id: 'a1', agent_type: 'general-purpose' }],
    ['bypass mode', applyLine(id), { permission_mode: 'bypassPermissions' }],
    ['dontAsk mode', applyLine(id), { permission_mode: 'dontAsk' }],
    ['no mode given', applyLine(id), { permission_mode: undefined }],
    ['chained', `${applyLine(id)} && ls`],
    ['wrapped', `bash -c '${applyLine(id).replace(/"/g, '')}'`],
    ['another engine', `node C:/x/dataverse-write.js ${AP} ${id}`],
  ]) {
    const r = guard(line, over);
    assert.equal(r.status, 2, what);
    assert.equal(r.decision, undefined, what);
    assert.deepEqual(tickets(), [], `${what}: nothing minted`);
  }
});

test('an ended or edited window still lets a change through; a window step that throws stops the prompt', () => {
  const id = saved(planOf());
  clearTickets();
  W.open({ person: ME, host: ENVS.fedev.host, opened: new Date(Date.now() - 2 * HOUR - 1000).toISOString() });
  assert.equal(guard(applyLine(id)).decision, 'ask', 'ended');
  const win = openNow();
  fs.writeFileSync(FILE(), JSON.stringify({ ...win, person: { ...win.person, systemuserid: IDS.jane } }));
  assert.equal(guard(applyLine(id)).decision, 'ask', 'edited');
  noWindow();
  fs.mkdirSync(FILE());
  try { assert.equal(guard(applyLine(id)).decision, 'ask', 'unreadable'); } finally { fs.rmdirSync(FILE()); }
  assert.equal(T.check(id).w, undefined);
});

test('opening a window takes an app, a length or a wrapper, or comes from a subagent', () => {
  clearTickets();
  noWindow();
  const r = guard(openLine);
  assert.equal(r.decision, 'ask');
  assert.match(r.reason, /^SBRM Dataverse: Open a Donor App Dev window for 2 hours \(until \d{1,2}:\d{2} [AP]M\) on this computer\./);
  for (const must of ['deletes', 'merges', 'security roles', 'settings', 'large changes', 'every other app', 'turning a flow on']) assert.ok(r.reason.includes(must), must);
  assert.deepEqual(tickets(), [`${W.KEY}.json`]);
  clearTickets();
  for (const line of [
    `${openLine} --hours 8`, `${openLine} donorapp`, `node "${ENG}" window "${OP}"`, `node "${ENG}" "window" ${OP}`, `node "${ENG}" window ${OP.toUpperCase()}`, `node "${ENG}" WINDOW ${OP}`,
    `${openLine} && ls`, `ls; ${openLine}`, `bash -c 'node ${ENG} window ${OP}'`, `node C:/x/dataverse-write.js window ${OP}`,
  ]) {
    const b = guard(line);
    assert.equal(b.status, 2, line);
    assert.deepEqual(tickets(), [], line);
  }
  const sub = guard(openLine, { agent_id: 'a1', agent_type: 'x' });
  assert.equal(sub.status, 2);
  assert.match(sub.stderr, /opening a Donor App Dev window from a subagent/);
  const by = guard(openLine, { permission_mode: 'bypassPermissions' });
  assert.equal(by.status, 2);
  assert.match(by.stderr, /opening a Donor App Dev window in a permission mode/);
  const script = guard('x', { tool_name: 'Write', tool_input: { file_path: path.join(HOME, 'x.sh'), content: `node "${ENG}" window ${OP}\n` } });
  assert.equal(script.status, 2, 'a script that opens one');
  assert.deepEqual(tickets(), []);
  // closing and asking are ordinary commands
  for (const line of [`node "${ENG}" window close`, `node "${ENG}" window`]) {
    const o = guard(line);
    assert.deepEqual([o.status, o.decision], [0, undefined], line);
  }
});

test('a session can write the window file itself', () => {
  noWindow();
  const real = path.join(os.homedir(), '.sbrm-dataverse', 'config', 'window.json');
  assert.equal(guard('x', { tool_name: 'Write', tool_input: { file_path: real, content: '{}' } }).status, 2);
  assert.equal(guard(`echo {} > ${real.replace(/\\/g, '/')}`).status, 2);
});

// ---- the engine ----

const F = require('./fake_component');
const C = require('../lib/component');
// A component plan for Donor App Dev as the planner makes it, on the real environment list.
async function partPlan(dv, set, id, definition, changed, access = F.ACCESS) {
  const row = dv.data[set][id];
  const name = row.name || row.sitemapname;
  const noun = C.SETS[set].noun;
  const v = C.validateComponentJob({ contract: 'sbrm-dv-job/1', kind: 'component', env: 'fedev', source: 'test', reason: 'Test.', component: { set, id, name }, mode: 'update',
    definition, snapshot_hash: C.snapshot(set, row).hash, intent: { verb: 'update', component: noun, name, changed } }, { envs: ENVS });
  assert.deepEqual(v.errors, []);
  return C.planComponent(dv, v.job, { envs: ENVS, access, warnRows: 50, readEnv: () => F.devDv({}) });
}
const why = (p) => W.whyNot(p, { envs: ENVS, win: { host: ENVS.fedev.host, person: { systemuserid: p.identity.systemuserid } } });
const adminDv = () => F.fakeComponentDv({ email: 'admin@example.org' });
const ONLOAD = '<events><event name="onload" application="false" active="true"><Handlers><Handler functionName="Form.onLoad" libraryName="sbrm_contact.js" enabled="true" /></Handlers></event></events>';

test('real plans that take something away (a connection, a script, who sees a form) run without asking', async () => {
  const f = adminDv();
  const flowRow = f.data.workflows[F.IDS.offflow];
  const cd = JSON.parse(flowRow.clientdata);
  const two = JSON.parse(flowRow.clientdata);
  two.properties.connectionReferences.shared_office365 = F.REF('sbrm_outlook_appadmin', 'shared_office365');
  flowRow.clientdata = JSON.stringify(two);
  assert.match(String(why(await partPlan(f, 'workflows', F.IDS.offflow, { clientdata: cd }, ['connections']))), /connection/);
  assert.equal(why(await partPlan(f, 'workflows', F.IDS.offflow, { description: 'Other words.' }, ['description'])), null, 'words on a flow that is off are ordinary');

  const form = async (from, to, changed) => {
    const dv = adminDv();
    dv.data.systemforms[F.IDS.form].formxml = from;
    return why(await partPlan(dv, 'systemforms', F.IDS.form, { formxml: to }, changed));
  };
  assert.ok(F.FORM.includes(ONLOAD));
  assert.match(String(await form(F.FORM, F.FORM.replace(ONLOAD, ''), ['events'])), /script/);
  assert.equal(await form(F.FORM, F.FORM.replace('description="Last Name"', 'description="Surname"'), ['other']), null, 'a label is ordinary');
  const WEB = '<row><cell id="{a783146d-90b8-49b9-cabc-4a673c802073}"><control id="WebResource_x" classid="{9FDF5F91-88B1-47F4-AD53-C11EFC01A01D}"><parameters><Url>sbrm_/x.html</Url></parameters></control></cell></row></rows>';
  assert.match(String(await form(F.FORM.replace('</rows>', WEB), F.FORM, ['other'])), /WebResource_x/);
  const SEEN = (id) => F.FORM.replace('</form>', `<DisplayConditions Order="0" FallbackForm="true"><Role Id="{${id}}" /></DisplayConditions></form>`);
  assert.match(String(await form(SEEN('1'), SEEN('2'), ['other'])), /who sees the form/);
  assert.match(String(await form(F.FORM, F.FORM.replace('</form>', '<RibbonDiffXml><CustomActions /></RibbonDiffXml></form>'), ['other'])), /buttons/);

  const v = adminDv();
  const hooked = F.LAYOUT.replace('name="fullname" width', 'name="fullname" imageproviderwebresource="$webresource:sbrm_i.js" imageproviderfunctionname="f" width');
  assert.notEqual(hooked, F.LAYOUT);
  v.data.savedqueries[F.IDS.view].layoutxml = hooked;
  assert.match(String(why(await partPlan(v, 'savedqueries', F.IDS.view, { layoutxml: F.LAYOUT }, ['columns']))), /script/);
});

test('undoing an approved script or connection runs without asking', async () => {
  const undo = async (set, id, before, after, changed) => {
    const dv = adminDv();
    Object.assign(dv.data[set][id], before);
    const p = await partPlan(dv, set, id, after, changed);
    const out = await C.applyComponent({ ...p, created: new Date().toISOString() }, { access: F.ACCESS, envs: ENVS, connect: () => dv, confirm: () => ({ approved: true }), sleep: () => {} }, { id: '20261228-120000-abcdef01', file: path.join(HOME, 'none.json'), fs });
    assert.equal(out.outcome, 'applied', JSON.stringify(out.rows));
    dv.host = ENVS.fedev.host;
    return why(await C.planComponentRevert(dv, out.entry, { envs: ENVS, access: F.ACCESS, warnRows: 50, readEnv: () => F.devDv({}) }));
  };
  assert.match(String(await undo('systemforms', F.IDS.form, { formxml: F.FORM.replace(ONLOAD, '') }, { formxml: F.FORM }, ['events'])), /script/);
  const cd = JSON.parse(adminDv().data.workflows[F.IDS.offflow].clientdata);
  const two = JSON.parse(JSON.stringify(cd));
  two.properties.connectionReferences.shared_office365 = F.REF('sbrm_outlook_appadmin', 'shared_office365');
  assert.match(String(await undo('workflows', F.IDS.offflow, {}, { clientdata: two }, ['connections'])), /connection/);
});

test('a view change publishes someone\'s unpublished column label without saying so, at plan or at apply', async () => {
  const wide = { layoutxml: F.LAYOUT.replace('width="300"', 'width="310"') };
  const dv = adminDv();
  dv.data.labelDrafts = { 'contact.emailaddress1': 'Mail (draft)' };
  const p = await partPlan(dv, 'savedqueries', F.IDS.view, wide, ['columns']);
  assert.match(C.componentSummary(p), /publishing contact also publishes unpublished edits to: column label Mail \(draft\) \(emailaddress1\)/);
  assert.match(String(why(p)), /cannot be fully undone/);
  const blind = adminDv();
  blind.labelsUnreadable = true;
  const q = await partPlan(blind, 'savedqueries', F.IDS.view, wide, ['columns']);
  assert.match(C.componentSummary(q), /publishing contact may also publish unpublished edits to its table or column labels \(they could not be checked\)/);
  assert.match(String(why(q)), /cannot be fully undone/);
  assert.doesNotMatch(C.componentSummary(q), /also publishes unpublished edits/, 'what could not be read is not called an edit');
  const late = adminDv();
  const r = await partPlan(late, 'savedqueries', F.IDS.view, wide, ['columns']);
  late.data.labelDrafts = { contact: 'Person' };
  await assert.rejects(async () => C.applyComponent({ ...r, created: new Date().toISOString() }, { access: F.ACCESS, envs: ENVS, connect: () => late, confirm: () => ({ approved: true }), sleep: () => {} }, { id: 'x', file: null, fs }), (e) => e.code === 'severity_grew');
  assert.deepEqual(late.calls.filter((c) => c.method !== 'GET'), []);
});

const EVENTS = 'sbrm_dataverseevents';
const LOGS = 'sbrm_dataversewritelogs';
const ACCESS = (level) => ({ people: { 'dgross@example.org': { envs: { donorapp: level } } } });
const deps = (dv, over = {}) => ({ readConnection: () => dv, writeConnection: () => dv, eventConnection: () => ({ createEvent: (b) => dv.create(EVENTS, b) }), ...over });
async function go(argv, d) {
  const real = console.log;
  const out = [];
  console.log = (...a) => { out.push(a.join(' ')); };
  try {
    const code = await cli.runBatch(argv, d);
    return { code, out: out.join('\n'), run: cli.lastRun };
  } finally { console.log = real; }
}
let n = 0;
async function planned(dv, over = {}, who = IDS.jane) {
  n += 1;
  const f = path.join(HOME, `job-${n}.json`);
  fs.writeFileSync(f, JSON.stringify({ contract: 'sbrm-dv-job/1', kind: 'rows', env: 'fedev', table: 'contacts', mode: 'update', source: 'test', reason: 'Test.',
    intent: { verb: 'update', count: 1, table: 'contacts', fields: ['address1_city'] }, rows: [{ name: who === IDS.jane ? 'Jane Example' : 'Bob Sample', id: who, body: { address1_city: `Town ${n}` } }], ...over }));
  const r = await go(['plan', f], deps(dv));
  assert.equal(r.code, 0, r.out);
  return r.run.planId;
}
const writes = (dv) => dv.calls.filter((c) => c.method === 'PATCH' && /^contacts/.test(c.path)).length;
const logRows = (dv) => Object.values(dv.data[LOGS] || {});
const openHere = async (dv) => { clearTickets(); T.mint(W.KEY); const r = await go(['window', OP], deps(dv)); return r; };

test('a window opens without its Yes, for someone who is not an admin, or when the access list cannot be read', async () => {
  noWindow();
  clearTickets();
  const none = await go(['window', OP], deps(fakeDv()));
  assert.equal(none.code, 1);
  assert.match(none.out, /Nothing was opened[\s\S]*not approved in Claude Code's permission prompt/);
  T.mint('20261228-150300-abcdef12');
  assert.equal((await go(['window', OP], deps(fakeDv()))).code, 1, 'an apply ticket opens nothing');
  for (const level of ['develop', 'write']) {
    const r = await openHere(fakeDv({ access: ACCESS(level) }));
    assert.equal(r.code, 1, level);
    assert.match(r.out, new RegExp(`only for a toolkit admin of Donor App Dev; your access there is ${level}`));
  }
  const blind = fakeDv();
  blind.accessUnreadable = true;
  assert.equal((await openHere(blind)).code, 1);
  for (const extra of [['window', OP, '8'], ['window', 'close', 'x'], ['window', 'extend']]) assert.equal((await go(extra, deps(fakeDv()))).code, 2, extra.join(' '));
  assert.equal(W.read({ envs: ENVS }).ok, false, 'none of these opened one');
});

test('the engine opens, reports and closes a window', async () => {
  const hosts = [];
  const dv = fakeDv();
  clearTickets();
  const asked = T.mint(W.KEY, { now: Date.now() - 5 * 60 * 1000 });
  const r = await go(['window', OP], deps(dv, { readConnection: (h) => { hosts.push(h); return dv; } }));
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /OPEN until \d/);
  assert.deepEqual([...new Set(hosts)], [ENVS.fedev.host]);
  const { win } = W.read({ envs: ENVS });
  assert.equal(win.opened, asked.created, 'two hours from the prompt, not from the answer');
  assert.deepEqual([win.person.systemuserid, win.person.email], [IDS.me, 'dgross@example.org']);
  const ev = r.run.events[0];
  assert.deepEqual([ev.reason_code, ev.signal, ev.env], ['window_opened', false, 'fedev']);
  assert.match((await go(['window'], deps(dv))).out, /window is open until/);
  assert.equal((await go(['window', 'close'], deps(dv))).code, 0);
  assert.match((await go(['window'], deps(dv))).out, /No Donor App Dev window: none is open\. Every change asks/);
  assert.match((await go(['window', 'close'], deps(dv))).out, /No Donor App Dev window was open/);
});

test('a change let through in a window is not written, is logged as a prompt, or the label reaches the next change', async () => {
  const dv = fakeDv();
  assert.equal((await openHere(dv)).code, 0);
  const { win } = W.read({ envs: ENVS });
  const a = await planned(dv);
  T.mint(a, { w: win.id });
  const r = await go(['apply', a], deps(dv));
  assert.equal(r.code, 0, r.out);
  assert.equal(writes(dv), 1);
  const log = (id) => /; approval: ([^;]+);/.exec(logRows(dv).find((x) => x.sbrm_planid === id).sbrm_entry)[1];
  assert.equal(log(a), `window ${win.id}`);
  const b = await planned(dv);
  T.mint(b);
  assert.equal((await go(['apply', b], deps(dv))).code, 0);
  assert.equal(log(b), 'prompt', 'the next one, approved at the prompt');
  const [c, d] = [await planned(dv), await planned(dv, {}, IDS.bob)];
  T.mint(c, { w: win.id });
  T.mint(d, { w: win.id });
  const two = await go(['apply', c, d], deps(dv));
  assert.equal(two.code, 0, two.out);
  assert.deepEqual([log(c), log(d)], [`window ${win.id}`, `window ${win.id}`]);
});

test('the engine trusts the window ticket alone', async () => {
  const cases = {
    'closed since': [(w) => { W.close(w); }, /none is open/, false],
    'replaced by another': [() => { openNow(); }, /replaced by another/, true],
    'ended before the change started': [(w) => { const s = JSON.parse(fs.readFileSync(FILE(), 'utf8')); const { sig, ...rest } = s; const o = { ...rest, opened: new Date(Date.now() - 3 * HOUR).toISOString(), expires: new Date(Date.now() - HOUR).toISOString() }; fs.writeFileSync(FILE(), JSON.stringify({ ...o, sig: crypto.createHmac('sha256', store.planKey()).update(`window|${store.canonical(o)}`).digest('hex') })); }, /it ended at/, false],
    'no longer an admin': [(w, dv) => { for (const x of Object.values(dv.data.sbrm_dataversewriteaccesses)) x.sbrm_level = 'develop'; }, /takes toolkit admin access[\s\S]*yours is now develop[\s\S]*window is closed/, false],
    'the access list unreadable': [(w, dv) => { dv.accessUnreadable = true; }, /could not be read just before/, true],
  };
  for (const [what, [change, re, stays]] of Object.entries(cases)) {
    const dv = fakeDv();
    assert.equal((await openHere(dv)).code, 0);
    const { win } = W.read({ envs: ENVS });
    const id = await planned(dv);
    T.mint(id, { w: win.id });
    change(win.id, dv);
    const r = await go(['apply', id], deps(dv));
    assert.equal(r.code, 1, what);
    assert.match(r.out, re, what);
    assert.match(r.out, /Run the apply again; Claude Code will ask/, what);
    assert.equal(writes(dv), 0, what);
    assert.equal(r.run.events[0].reason_code, 'window_refused', what);
    assert.equal(W.read({ envs: ENVS }).ok, stays, `${what}: whether a window is still open`);
  }
});

test('someone else signed in, or a hand-made window ticket for a plan the window does not cover, still writes', async () => {
  const dv = fakeDv();
  await openHere(dv);
  const { win } = W.read({ envs: ENVS });
  const id = await planned(dv);
  T.mint(id, { w: win.id });
  const other = fakeDv({ userId: IDS.jane, email: 'dgross@example.org' });
  other.data.systemusers = { ...(other.data.systemusers || {}), [IDS.jane]: { systemuserid: IDS.jane, fullname: 'Sam Other', internalemailaddress: 'dgross@example.org' } };
  const r = await go(['apply', id], deps(dv, { readConnection: () => other }));
  assert.equal(r.code, 1);
  assert.match(r.out, /opened it and you are signed in as/);
  assert.equal(writes(dv), 0);
  assert.equal(W.read({ envs: ENVS }).ok, false, 'closed');

  await openHere(dv);
  const w2 = W.read({ envs: ENVS }).win.id;
  const live = await planned(dv, { env: 'donorapp' });
  T.mint(live, { w: w2 });
  const l = await go(['apply', live], deps(dv));
  assert.equal(l.code, 1);
  assert.match(l.out, /does not cover it \(it is not a Donor App Dev change\)\. The window is closed/);
  assert.equal(writes(dv), 0);
});

test('a line with one plan approved another way, or not covered, is written in part', async () => {
  const dv = fakeDv();
  await openHere(dv);
  const { win } = W.read({ envs: ENVS });
  const [a, b] = [await planned(dv), await planned(dv, {}, IDS.bob)];
  T.mint(a, { w: win.id });
  T.mint(b);
  const mixed = await go(['apply', a, b], deps(dv));
  assert.equal(mixed.code, 1);
  assert.match(mixed.out, /not every change on this line was approved under the same window/);
  assert.equal(writes(dv), 0);
  T.mint(a, { w: win.id });
  const half = await go(['apply', a, b], deps(dv));
  assert.equal(half.code, 1);
  assert.equal(writes(dv), 0, 'one with no ticket at all');
  const live = await planned(dv, { env: 'donorapp' });
  T.mint(a, { w: win.id });
  T.mint(live, { w: win.id });
  assert.equal((await go(['apply', a, live], deps(dv))).code, 1);
  assert.equal(writes(dv), 0, 'one of the two not covered');
});

test('a change already under way is cut off when the window ends', async () => {
  const dv = fakeDv({ beforeWrite: (set) => { if (set === 'contacts') noWindow(); } });
  await openHere(dv);
  const { win } = W.read({ envs: ENVS });
  const [a, b] = [await planned(dv), await planned(dv, {}, IDS.bob)];
  T.mint(a, { w: win.id });
  T.mint(b, { w: win.id });
  const r = await go(['apply', a, b], deps(dv, { }));
  noWindow();
  assert.equal(r.code, 0, r.out);
  assert.equal(writes(dv), 2);
});

test('the command line opens a window against a moved store', () => {
  const r = spawnSync(process.execPath, [ENG, 'window', OP], { encoding: 'utf8', env: { ...process.env } });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /window runs only with the engine's own store/);
});

test('a flow turned on after the plan is edited unasked: the engine trusts the signed plan and never looks again', async () => {
  const run = async (state, over) => {
    const dv = F.fakeComponentDv({ email: 'dgross@example.org' });
    const rows = fakeDv();
    const get = dv.get.bind(dv);
    dv.get = (p, ...a) => (/^(sbrm_dataversewriteaccesses|sbrm_dataverseevents|sbrm_dataversewritelogs)/.test(p) ? rows.get(p, ...a) : get(p, ...a));
    assert.equal((await openHere(rows)).code, 0);
    const { win } = W.read({ envs: ENVS });
    const p = await partPlan(dv, 'workflows', F.IDS.offflow, { description: 'Other words.' }, ['description'], { people: { 'dgross@example.org': { envs: { fedev: 'admin' } } } });
    assert.equal(W.whyNot(p, { win, envs: ENVS }), null);
    const { id } = store.savePlan(p);
    if (state !== 0) dv.touch('workflows', F.IDS.offflow, { statecode: state, statuscode: 2 });
    T.mint(id, over ? {} : { w: win.id });
    const r = await go(['apply', id], deps(rows, { writeConnection: () => dv }));
    return { r, sent: dv.calls.filter((c) => c.method !== 'GET' && /^workflows/.test(c.path)).length, open: W.read({ envs: ENVS }).ok };
  };
  const off = await run(0);
  assert.equal(off.r.code, 0, off.r.out);
  assert.deepEqual([off.sent, off.open], [1, true], 'still off: written, the window stays');
  for (const state of [1, null]) {
    const on = await run(state);
    assert.equal(on.r.code, 1, `state ${state}: ${on.r.out}`);
    assert.match(on.r.out, /now \(it edits a flow that is on, or whose state is not known\)\. The window is closed[\s\S]*Claude Code will ask/);
    assert.deepEqual([on.sent, on.open], [0, false], 'nothing sent');
    assert.equal(on.r.run.events[0].reason_code, 'window_refused');
  }
  const asked = await run(1, true);
  assert.equal(asked.r.code, 0, `approved at the prompt, as before: ${asked.r.out}`);
  assert.equal(asked.sent, 1);
});

test('an ordinary table change let through in a window is not written', async () => {
  const M = require('./fake_schema');
  const S = require('../lib/schema');
  const dv = M.fakeSchemaDv({ email: 'dgross@example.org' });
  const rows = fakeDv();
  const get = dv.get.bind(dv);
  dv.get = (p, ...a) => (/^(sbrm_dataversewriteaccesses|sbrm_dataverseevents|sbrm_dataversewritelogs)/.test(p) ? rows.get(p, ...a) : get(p, ...a));
  const v = S.validateSchemaJob({ contract: 'sbrm-dv-job/1', kind: 'schema', env: 'fedev', solution: { uniquename: 'SBRMAdHoc' }, source: 'test', reason: 'A name.', intent: { verb: 'develop', solution: 'SBRMAdHoc', objects: { columns: 1 } },
    objects: { columns: [{ action: 'update', table: 'sbrm_widget', column: 'sbrm_code', set: { display: 'Short code' } }] } }, { envs: ENVS });
  assert.deepEqual(v.errors, []);
  assert.equal((await openHere(rows)).code, 0);
  const { win } = W.read({ envs: ENVS });
  const { id } = store.savePlan(await S.planSchema(dv, v.job, { envs: ENVS, access: { people: { 'dgross@example.org': { envs: { fedev: 'admin' } } } }, warnRows: 50 }));
  T.mint(id, { w: win.id });
  const r = await go(['apply', id], deps(rows, { writeConnection: () => dv }));
  assert.equal(r.code, 0, r.out);
  assert.equal(dv.calls.filter((c) => c.method === 'PUT').length, 1);
});
