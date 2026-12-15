'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { doctor, render, scanDrift } = require('../lib/health');
const { fakeDv, ACCESS } = require('./fake');

const HOME = path.join('/home', 'alex');
const CWD = path.join(HOME, 'work');
const ENVS = {
  donorapp: { host: 'https://d.invalid', name: 'Donor App' },
  hgs: { host: 'https://h.invalid', name: 'HGS apps' },
};

function io(files = {}) {
  return { home: HOME, cwd: CWD, read: (f) => (Object.prototype.hasOwnProperty.call(files, f) ? files[f] : null) };
}

// A real staff machine's shape (from the 10/6 inventories): a local-scope donor-app MCP and an
// old bash guard, beside unrelated servers and hooks.
const STAFF = {
  [path.join(HOME, '.claude.json')]: {
    mcpServers: { 'claude-docs': { type: 'http', url: 'https://api.anthropic.com/v1/pages/mcp' } },
    projects: {
      [HOME]: { mcpServers: { 'dataverse-donorapp': { command: '/Users/alexrivera/.nvm/versions/node/v24.16.0/bin/dataverse', args: ['mcp', 'https://sbrmdonorapp.crm.dynamics.com'] } } },
    },
  },
  [path.join(HOME, '.claude', 'settings.json')]: {
    hooks: {
      PreToolUse: [
        { matcher: 'mcp__dataverse.*', hooks: [{ type: 'command', command: '~/.claude/hooks/dataverse-readonly-guard.sh' }] },
        { matcher: 'Bash', hooks: [{ type: 'command', command: '~/.claude/hooks/givebutter-check.sh' }] },
      ],
      Stop: [{ hooks: [{ type: 'command', command: 'iterm-status done' }] }],
    },
  },
};

test('drift: finds a hand-added donor-app connection and old guard, ignores unrelated ones', () => {
  const d = scanDrift(io(STAFF));
  assert.deepEqual(d.map((x) => [x.kind, x.name.slice(0, 30)]), [
    ['connection', 'dataverse-donorapp'],
    ['hook', '~/.claude/hooks/dataverse-read'],
  ]);
  assert.equal(d[0].where, 'local scope, home folder');
  assert.match(d[1].where, /PreToolUse hook in .*settings\.json/);
});

test('drift: the toolkit\'s own connection and hook are not foreign; a .mcp.json in the start folder is checked', () => {
  const files = {
    [path.join(HOME, '.claude', 'settings.json')]: { hooks: { PreToolUse: [{ hooks: [{ command: 'node ${CLAUDE_PLUGIN_ROOT}/dataverse/guard.js' }] }] } },
    [path.join(CWD, '.mcp.json')]: { mcpServers: { hgs: { command: 'dataverse', args: ['mcp', 'https://sbrmhgs.crm.dynamics.com'] } } },
  };
  const d = scanDrift(io(files));
  assert.equal(d.length, 1);
  assert.equal(d[0].name, 'hgs');
  assert.match(d[0].where, /project scope/);
  assert.deepEqual(scanDrift(io({})), [], 'a clean machine has no drift');
});

function base(over = {}) {
  const dv = fakeDv();
  return {
    envs: ENVS,
    access: ACCESS,
    cli: () => ({ version: '1.0.34' }),
    connect: () => dv,
    io: io({}),
    pin: null,
    pending: () => ({ events: 0, logs: 0 }),
    ...over,
  };
}

test('a healthy machine passes, and the pass is the heartbeat', () => {
  const r = doctor(base());
  assert.equal(r.code, 'health_passed');
  assert.deepEqual(r.failed, []);
  assert.equal(r.person.email, 'dgross@example.org');
  assert.match(render(r), /Everything checked is working\./);
  assert.ok(r.checks.some((c) => c.label === 'Write Log: Donor App' && c.status === 'ok'));
});

test('the Toolkit line (1.11.9): current is ok; a restart or an update not yet pulled is the person\'s (info); only a stuck auto-update fails', () => {
  const line = (t) => doctor(base({ toolkit: () => t })).checks.find((c) => c.label === 'Toolkit');
  assert.equal(line({ running: '1.11.9', installed: '1.11.9', main: '1.11.9', state: 'current' }).status, 'ok');
  const restart = line({ running: '1.11.8', installed: '1.11.9', main: '1.11.9', state: 'restart-needed' });
  assert.equal(restart.status, 'info');
  assert.match(restart.detail, /quit Claude Code completely and reopen it/);
  assert.equal(line({ running: '1.11.8', installed: '1.11.8', main: '1.11.9', state: 'pending' }).status, 'info');
  const stale = doctor(base({ toolkit: () => ({ running: '1.11.8', installed: '1.11.8', main: '1.11.9', state: 'stale' }) }));
  assert.equal(stale.code, 'health_failed');
  assert.match(render(stale), /FAIL {2}Toolkit: 1\.11\.8 installed, 1\.11\.9 on main: the automatic update is not pulling it\n {8}fix: with the person's OK, run: claude plugin marketplace update sbrm-claude-toolkit/);
  assert.equal(doctor(base({ toolkit: () => { throw new Error('x'); } })).checks.find((c) => c.label === 'Toolkit').status, 'info', 'a broken read never fails the check');
});

test('no CLI: fails, and stops before trying to reach Dataverse', () => {
  let connected = false;
  const r = doctor(base({ cli: () => { throw new Error('The Dataverse CLI was not found on this machine.'); }, connect: () => { connected = true; } }));
  assert.equal(r.code, 'health_failed');
  assert.equal(connected, false);
  assert.match(render(r), /FAIL {2}Dataverse CLI: The Dataverse CLI was not found/);
});

test('CLI version off the pin fails', () => {
  const r = doctor(base({ pin: '1.0.81' }));
  assert.equal(r.code, 'health_failed');
  assert.match(r.failed[0].detail, /version 1\.0\.34, the toolkit expects 1\.0\.81/);
});

test('an app that does not answer is only a failure where the person is meant to write', () => {
  const dv = fakeDv({ email: 'writer@example.org' }); // write in donorapp only (fake ACCESS)
  const connect = (env) => { if (env === 'hgs') throw new Error('The user is not a member of the organization.'); return dv; };
  const r = doctor(base({ connect }));
  assert.equal(r.code, 'health_passed', 'no HGS role is normal for someone who writes only in the donor app');
  assert.equal(r.checks.find((c) => c.label === 'Signed in: HGS apps').status, 'info');
});

test('a log table that cannot be reached fails where the person writes, is only noted where they read', () => {
  const dv = fakeDv({ email: 'writer@example.org' });
  dv.tablesMissing = true;
  const r = doctor(base({ connect: () => dv }));
  assert.equal(r.code, 'health_failed');
  assert.equal(r.checks.find((c) => c.label === 'Write Log: Donor App').status, 'fail');
  assert.equal(r.checks.find((c) => c.label === 'Write Log: HGS apps').status, 'info');
});

test('--apps: an app the person said they use FAILS when it does not answer (gap 3)', () => {
  const dv = fakeDv({ email: 'writer@example.org' }); // write in donorapp only
  const connect = (env) => { if (env === 'hgs') throw new Error('The user is not a member of the organization.'); return dv; };
  assert.equal(doctor(base({ connect })).code, 'health_passed', 'without --apps an unused app is fine');
  const r = doctor(base({ connect, apps: ['donorapp', 'hgs'] }));
  assert.equal(r.code, 'health_failed');
  const c = r.failed.find((x) => x.label === 'Signed in: HGS apps');
  assert.match(c.detail, /you use the HGS apps but Dataverse did not answer/);
  assert.match(c.fix, /dataverse auth create --environment https:\/\/h\.invalid/);
});

test('signed out everywhere fails', () => {
  const r = doctor(base({ connect: () => { throw new Error('AADSTS700082: The refresh token has expired'); } }));
  assert.equal(r.code, 'health_failed');
  assert.ok(r.failed.some((c) => c.label === 'Any app'));
});

test('waiting items: sent first, then only what is still stuck counts', () => {
  let left = { events: 2, logs: 1 };
  const sent = [];
  const r = doctor(base({ pending: () => left, sendPending: (envs) => { sent.push(...envs); left = { events: 0, logs: 0 }; } }));
  assert.deepEqual(sent, ['donorapp', 'hgs']);
  assert.equal(r.code, 'health_passed');
  const stuck = doctor(base({ pending: () => ({ events: 1, logs: 0 }), sendPending: () => {} }));
  assert.equal(stuck.code, 'health_failed');
  assert.match(stuck.failed[0].detail, /0 Write Log row\(s\) and 1 event\(s\) not yet sent/);
});

// Pool #6j9Rj7hJVr5JgFrr: the line said "tell Dylan", which nobody could act on; it now names what is parked and says
// the retry rule, so the review can judge it from the event alone.
test('set-aside events: the line names each one\'s kind and date and whether its one retry was used, never "tell Dylan"', () => {
  const list = [
    { kind: 'version check-in', time: '2026-12-03T16:02:11.000Z', error: 'The length of the entry exceeds the limit', retried: false },
    { kind: 'report', time: '2026-12-08T09:00:00.000Z', error: 'x', retried: true },
  ];
  const r = doctor(base({ pending: () => ({ events: 0, logs: 0, parked: 2, parkedList: list }) }));
  const line = r.failed.find((c) => c.label === 'Set aside on this machine');
  assert.match(line.detail, /version check-in \(12\/3\/26; not yet retried\)/);
  assert.match(line.detail, /report \(12\/8\/26; retried once, set aside again\)/);
  assert.match(line.detail, /The length of the entry exceeds the limit/);
  assert.doesNotMatch(line.fix, /tell Dylan/i);
  assert.match(line.fix, /tried once more a day after/);
});

test('source: the CLI hands the health check the parked list, not only the count', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', 'dataverse-write.js'), 'utf8');
  assert.match(src, /pending: \(\) => \(\{[^\n]*parked: events\.parkedCount\(\), parkedList: events\.parkedList\(\) \}\)/);
});

test('the guard check: missing, not blocking, or hooks switched off all fail; a working guard passes', () => {
  const g = (x) => doctor(base({ guard: () => x }));
  assert.equal(g({ present: true, blocksBypass: true, hooksOff: null }).code, 'health_passed');
  assert.match(g({ present: false }).failed[0].detail, /missing from this install/);
  assert.match(g({ present: true, blocksBypass: false, detail: 'exit 0' }).failed[0].detail, /did not block a test bypass of the approval \(exit 0\)/);
  assert.match(g({ present: true, blocksBypass: true, hooksOff: '/h/.claude/settings.json' }).failed[0].detail, /hooks are switched off in/);
});

test('the real guard beside the engine blocks a bypass of the approval; plan passes; an apply in a mode that does not ask is refused (the checks doctor runs)', () => {
  const { spawnSync } = require('child_process');
  const file = path.join(__dirname, '..', '..', 'guard', 'guard.js');
  const v = ['ap', 'ply'].join('');
  // 1.11.0: an apply is never simply let through: in a mode that does not ask it is refused (and outside the
  // plugin, or not a plan id, it is refused anyway). The "ask" path is tested in guard_launcher.test.js.
  // As doctor runs them (1.11.6): marked as probes, in a throwaway store, and a probe leaves no block record.
  const fs = require('fs');
  const scratch = fs.mkdtempSync(path.join(require('os').tmpdir(), 'sbrmdv-health-'));
  const env = { ...process.env, SBRM_DV_HOME: scratch, SBRM_GUARD_PROBE: '1' };
  const r = spawnSync(process.execPath, [file], { input: JSON.stringify({ tool_name: 'Bash', permission_mode: 'bypassPermissions', tool_input: { command: `node C:/x/dataverse-write.js ${v} 20000101-000000-00000000` } }), encoding: 'utf8', env });
  assert.equal(r.status, 2);
  const w = ['write', 'Connection'].join('');
  const bypass = spawnSync(process.execPath, [file], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: `node -e "const { ${w} } = require('C:/x/lib/write')"` } }), encoding: 'utf8', env });
  assert.equal(bypass.status, 2);
  const ok = spawnSync(process.execPath, [file], { input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: 'node C:/x/dataverse-write.js plan j.json' } }), encoding: 'utf8', env });
  assert.equal(ok.status, 0);
  assert.ok(!fs.existsSync(path.join(scratch, 'events', 'events.jsonl')), "doctor's probes are not recorded as blocks");
});

test('every failing check names its fix (setup = run doctor, do the fixes, run it again)', () => {
  const noCli = doctor(base({ cli: () => { throw new Error('The Dataverse CLI was not found on this machine.'); } }));
  assert.match(render(noCli), /fix: npm install -g @microsoft\/dataverse@latest/);
  const pinned = doctor(base({ pin: '1.0.81' }));
  assert.match(pinned.failed[0].fix, /npm install -g @microsoft\/dataverse@1\.0\.81/);
  const blocked = doctor(base({ cli: () => { throw Object.assign(new Error('blocked'), { code: 'cli_blocked' }); } }));
  assert.match(blocked.failed[0].fix, /ThreatLocker tray icon > Rapid Check-in/);
  const out = doctor(base({ connect: () => { throw new Error('AADSTS700082'); } }));
  assert.match(out.failed.find((c) => c.label === 'Any app').fix, /dataverse auth create --environment https:\/\/d\.invalid/);
  const drift = doctor(base({ io: io(STAFF) }));
  const conn = drift.failed.find((c) => c.label === 'Extra Dataverse connection');
  assert.equal(conn.fix, `with the person's OK: claude mcp remove dataverse-donorapp --scope local   (run from ${HOME})`);
  assert.match(drift.failed.find((c) => c.label === 'Extra Dataverse hook').fix, /remove that PreToolUse hook entry from .*settings\.json \(keep everything else in the file\)/);
  const off = doctor(base({ guard: () => ({ present: true, blocksBypass: true, hooksOff: '/h/.claude/settings.json' }) }));
  assert.match(off.failed[0].fix, /set "disableAllHooks" to false/);
  assert.ok(doctor(base()).checks.every((c) => c.status !== 'fail'), 'a healthy machine has nothing to fix');
});

test('drift makes the run a drift event (signal) and is named in the output', () => {
  const r = doctor(base({ io: io(STAFF) }));
  assert.equal(r.code, 'drift');
  const out = render(r);
  assert.match(out, /FAIL {2}Extra Dataverse connection: dataverse-donorapp \(local scope, home folder\)/);
  assert.match(out, /An extra Dataverse connection or hook is on this machine/);
});

// App development (DESIGN.md §10g): a develop/admin grant the person's own Dataverse role cannot use is
// caught by doctor, before a first refused step halfway through a build.
test('develop or admin with a role that cannot customize: fails, names what is missing and who fixes it', () => {
  const dv = fakeDv({ email: 'dev@example.org' });
  dv.privileges = ['prvReadEntity'];
  const r = doctor(base({ connect: () => dv }));
  const line = r.failed.find((c) => c.label === 'App development: Donor App');
  assert.ok(line, 'the app-development line fails');
  assert.match(line.detail, /develop is granted in the toolkit, but your Dataverse role cannot customize this app \(missing prvCreateEntity/);
  assert.match(line.fix, /System Customizer/);
});

test('a writer gets no app-development line; a developer who can customize gets ok; unreadable privileges are info', () => {
  const w = doctor(base({ connect: () => fakeDv({ email: 'writer@example.org' }) }));
  assert.ok(!w.checks.some((c) => /^App development/.test(c.label)), 'write does not need customizing');
  const d = doctor(base({ connect: () => fakeDv({ email: 'dev@example.org' }) }));
  assert.equal(d.checks.find((c) => c.label === 'App development: Donor App').status, 'ok');
  const broken = fakeDv({ email: 'dev@example.org' });
  const get = broken.get;
  broken.get = (p, o) => { if (/RetrieveUserPrivileges/.test(p)) throw new Error('no'); return get(p, o); };
  assert.equal(doctor(base({ connect: () => broken })).checks.find((c) => c.label === 'App development: Donor App').status, 'info');
});

test('an admin also needs the delete privileges', () => {
  const dv = fakeDv({ email: 'dgross@example.org' });
  const { DEVELOP_PRIVILEGES } = require('../lib/health');
  dv.privileges = [...DEVELOP_PRIVILEGES];
  const line = doctor(base({ connect: () => dv })).failed.find((c) => c.label === 'App development: Donor App');
  assert.match(line.detail, /admin is granted.*missing prvDeleteEntity/);
});

// ---- build-out 11/30/26: the flow writer's readiness (its row, its application user, that user's roles, the certificate) ----

test('flow writer readiness: shown to an admin where the app lists one; roles judged as plan and apply judge them; the certificate once', () => {
  const CID = 'eaa26ed7-a83f-4676-92ad-620a9c6081dc';
  const access = { ...ACCESS, flowwriter: { donorapp: [CID] } };
  const line = (r, label) => r.checks.find((c) => c.label === label);
  const fw = (status, target) => ({ status: () => status, target });
  const okTarget = () => ({ writer: { id: 'u1', name: '# SBRM Toolkit Flow Writer', client_id: CID }, roles: ['#_ toolkit Flow Writer'] });
  const ready = { set_up: true, client: CID, notAfter: '2027-11-30T00:00:00.000Z', days: 364 };
  // ready: one ok line for the app, one for the certificate
  let r = doctor(base({ access, flowWriter: fw(ready, okTarget) }));
  assert.equal(line(r, 'Flow writer: Donor App').status, 'ok');
  assert.match(line(r, 'Flow writer: Donor App').detail, /# SBRM Toolkit Flow Writer; roles \(direct and through teams\): #_ toolkit Flow Writer/);
  assert.equal(line(r, 'Flow writer certificate').status, 'ok');
  assert.match(line(r, 'Flow writer certificate').detail, /ends 2027-11-30 \(364 days left\)/);
  assert.equal(r.code, 'health_passed');
  // the lookup's own reason (here: a broad role) is the failure, with who fixes it
  r = doctor(base({ access, flowWriter: fw(ready, () => ({ why: "the flow writer's application user holds System Customizer in the Donor App; outside a dev copy it holds only SBRM's narrow flow writer role. Nothing is sent as it. Ask Dylan." })) }));
  assert.equal(line(r, 'Flow writer: Donor App').status, 'fail');
  assert.match(line(r, 'Flow writer: Donor App').detail, /holds System Customizer in the Donor App/);
  assert.match(line(r, 'Flow writer: Donor App').fix, /tell Dylan/);
  assert.equal(r.code, 'health_failed');
  // the lookup is told whether the app is a dev copy (from the WHOLE environment list, even when only some are checked)
  const seen = [];
  doctor(base({ access, allEnvs: { ...ENVS, other: { host: 'https://o.invalid', name: 'Other', dev: 'donorapp' } }, flowWriter: fw(ready, (...a) => { seen.push(a[6]); return okTarget(); }) }));
  doctor(base({ access, flowWriter: fw(ready, (...a) => { seen.push(a[6]); return okTarget(); }) }));
  assert.deepEqual(seen, [true, false]);
  // the certificate: a WARNING from 30 days (the run still passes); it FAILS in the last week and once ended
  r = doctor(base({ access, flowWriter: fw({ ...ready, days: 30 }, okTarget) }));
  assert.equal(line(r, 'Flow writer certificate').status, 'info');
  assert.match(line(r, 'Flow writer certificate').detail, /RENEW SOON: it ends 2027-11-30 \(30 days left\)[\s\S]*makes a new certificate/);
  assert.equal(r.code, 'health_passed', 'a warning does not fail the run (review F10/F16)');
  assert.equal(line(doctor(base({ access, flowWriter: fw({ ...ready, days: 8 }, okTarget) })), 'Flow writer certificate').status, 'info');
  r = doctor(base({ access, flowWriter: fw({ ...ready, days: 7 }, okTarget) }));
  assert.equal(line(r, 'Flow writer certificate').status, 'fail');
  assert.match(line(r, 'Flow writer certificate').fix, /makes a new certificate[\s\S]*before that date/);
  // a lookup that THROWS is one failed line, never the end of the health check (review F17)
  r = doctor(base({ access, flowWriter: fw(ready, () => { throw new Error('spawn ETIMEDOUT'); }) }));
  assert.equal(line(r, 'Flow writer: Donor App').status, 'fail');
  assert.match(line(r, 'Flow writer: Donor App').detail, /could not be checked in the Donor App \(spawn ETIMEDOUT\)/);
  assert.ok(line(r, 'Waiting on this machine'), 'the later checks still ran');
  r = doctor(base({ access, flowWriter: fw({ ...ready, days: -1 }, okTarget) }));
  assert.match(line(r, 'Flow writer certificate').detail, /it ended 2027-11-30: every write sent as the flow writer is refused/);
  r = doctor(base({ access, flowWriter: fw({ set_up: true, client: CID, error: 'the certificate could not be read' }, okTarget) }));
  assert.equal(line(r, 'Flow writer certificate').status, 'fail');
  assert.equal(doctor(base({ access, flowWriter: fw({ ...ready, days: 31 }, okTarget) })).code, 'health_passed');
  // a computer that is not set up: a note, not a failure, and no certificate line; damaged settings fail
  r = doctor(base({ access, flowWriter: fw({ set_up: false }, okTarget) }));
  assert.equal(line(r, 'Flow writer: Donor App').status, 'info');
  assert.equal(line(r, 'Flow writer certificate'), undefined);
  assert.equal(r.code, 'health_passed');
  r = doctor(base({ access, flowWriter: fw({ set_up: true, client: null, error: 'its settings are damaged (thumbprint)' }, okTarget) }));
  assert.equal(line(r, 'Flow writer: Donor App').status, 'fail');
  // not an admin, or no flow writer listed in the app: nothing is shown
  const dvDev = fakeDv({ email: 'dev@example.org' });
  r = doctor(base({ access, connect: () => dvDev, flowWriter: fw(ready, okTarget) }));
  assert.equal(line(r, 'Flow writer: Donor App'), undefined);
  r = doctor(base({ flowWriter: fw(ready, okTarget) }));
  assert.equal(line(r, 'Flow writer: Donor App'), undefined);
  assert.equal(line(r, 'Flow writer certificate'), undefined);
});
