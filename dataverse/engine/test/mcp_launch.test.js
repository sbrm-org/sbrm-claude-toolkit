'use strict';
// The read-connection launcher (dataverse/mcp/launch.js): bad input fails fast with the reason, and
// with a CLI that is a stand-in script it hands stdio straight through and passes `mcp <host>`.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const LAUNCH = path.join(__dirname, '..', '..', 'mcp', 'launch.js');
// A failed start is RECORDED in the store from 1.11.6: every spawned launcher gets a throwaway one.
const SCRATCH = fs.mkdtempSync(path.join(require('os').tmpdir(), 'sbrmdv-mcp-'));
const run = (args, env = {}, input = '') => spawnSync(process.execPath, [LAUNCH, ...args], { input, encoding: 'utf8', env: { ...process.env, SBRM_DV_HOME: SCRATCH, ...env } });

test('signed in or not, read from real `auth list` output (gap 1: fail fast, never hang)', () => {
  const { hasProfile } = require('../../mcp/launch');
  assert.equal(hasProfile('No authentication profiles found.'), false, 'a fresh machine');
  assert.equal(hasProfile(''), false);
  const dylan = 'Index Active Kind      Name      User              Cloud  Type Environment       Environment Url\n'
    + '[1]          UNIVERSAL           dgross@example.org   Public User SBRM Donor App    https://sbrmdonorapp.crm.dynamics.com/\n';
  assert.equal(hasProfile(dylan), true);
  assert.equal(hasProfile(`[33m╭──╮[0m\n  Update available\n\n${dylan}`), true, 'the 1.0.34 update banner in front does not hide the rows');
});

test('an unknown environment fails fast and names the real ones', () => {
  const r = run(['nowhere']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /unknown environment "nowhere"; one of: donorapp, hgs, recovery, soberliving, fedev, default/);
});

test('a missing CLI fails fast with the setup pointer (never hangs)', () => {
  const r = run(['donorapp'], { SBRM_DATAVERSE_CLI: path.join(os.tmpdir(), 'no-such-dataverse.exe') });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /points at a missing file[\s\S]*Run \/dataverse-setup/);
});

// 1.11.9 (DESIGN.md §12c): the version check-in is a CHILD on unref'd timers, so it can never hold the
// launcher open, delay the connection or crash it.
function fakeTimers() {
  const made = [];
  const mk = (kind) => (fn, ms) => { const t = { kind, fn, ms, unrefd: false, unref() { this.unrefd = true; return this; } }; made.push(t); return t; };
  return { made, setTimeout: mk('timeout'), setInterval: mk('interval') };
}
function fakeSpawn() {
  const calls = [];
  const fn = (bin, args, o) => { const c = { bin, args, o, unrefd: false, handlers: {}, unref() { this.unrefd = true; }, on(ev, h) { this.handlers[ev] = h; return this; } }; calls.push(c); return c; };
  return { calls, fn };
}
const PROD_ENV = { PATH: process.env.PATH }; // no SBRM_DV_HOME: the real-machine case

test('check-in: first firing at 90 s plus jitter, then hourly; timers and child unref\'d; args name app, host, uptime, trigger', () => {
  const { scheduleCheckin } = require('../../mcp/launch');
  const tm = fakeTimers();
  const sp = fakeSpawn();
  const ok = scheduleCheckin({ app: 'donorapp', host: 'https://h' }, { ...tm, spawn: sp.fn, env: PROD_ENV, random: () => 0.5, uptime: () => 95.4, isToolkit: () => true, intervalMin: 60 });
  assert.equal(ok, true);
  assert.equal(tm.made.length, 1);
  assert.equal(tm.made[0].ms, 105000, '90 s + half of 30 s');
  assert.ok(tm.made[0].unrefd);
  tm.made[0].fn();
  assert.equal(sp.calls.length, 1);
  const c = sp.calls[0];
  assert.equal(c.bin, process.execPath);
  assert.match(c.args[0], /mcp[\\/]checkin\.js$/);
  assert.deepEqual(c.args.slice(1), ['--app', 'donorapp', '--host', 'https://h', '--uptime-ms', '95400', '--trigger', 'start']);
  assert.equal(c.o.stdio, 'ignore');
  assert.ok(c.unrefd);
  assert.equal(typeof c.handlers.error, 'function', 'a spawn error is swallowed');
  const iv = tm.made.find((t) => t.kind === 'interval');
  assert.equal(iv.ms, 3600000);
  assert.ok(iv.unrefd);
  iv.fn();
  assert.equal(sp.calls[1].args.at(-1), 'hourly');
});

test('check-in: never scheduled under a test store, from a dev copy, and a throwing spawn stays inside', () => {
  const { scheduleCheckin } = require('../../mcp/launch');
  const tm = fakeTimers();
  const sp = fakeSpawn();
  assert.equal(scheduleCheckin({ app: 'a', host: 'h' }, { ...tm, spawn: sp.fn, env: { SBRM_DV_HOME: '/tmp/x' }, isToolkit: () => true }), false);
  assert.equal(scheduleCheckin({ app: 'a', host: 'h' }, { ...tm, spawn: sp.fn, env: PROD_ENV, isToolkit: () => false }), false);
  assert.equal(tm.made.length, 0);
  const boom = () => { throw new Error('spawn failed'); };
  scheduleCheckin({ app: 'a', host: 'h' }, { ...tm, spawn: boom, env: PROD_ENV, random: () => 0, isToolkit: () => true });
  assert.doesNotThrow(() => tm.made[0].fn());
});

test('check-in: the launcher schedules it only AFTER the connection is spawned', () => {
  const src = fs.readFileSync(LAUNCH, 'utf8');
  const spawnAt = src.indexOf("spawn(cli.binary, ['mcp', info.host]");
  const schedAt = src.indexOf('scheduleCheckin({ app: envKey');
  assert.ok(spawnAt > 0 && schedAt > spawnAt, 'scheduled after the MCP child exists');
});

test('it hands the session to the CLI as `mcp <host>`, through the proxy', (t) => {
  // A stand-in "CLI": answers `auth list` with one profile row (before 1.11.10 it did not, so on a Mac this test
  // failed at the sign-in check), and as `mcp` echoes its arguments and its stdin once stdin closes.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sbrmdv-mcp-'));
  const fake = path.join(dir, process.platform === 'win32' ? 'fake.cmd' : 'fake.sh');
  const script = path.join(dir, 'fake.js');
  fs.writeFileSync(script, "if(process.argv[2]==='auth'){console.log('[1]  UNIVERSAL  x@example.org  Public User SBRM HGS  https://sbrmhgs.crm.dynamics.com/');process.exit(0);}let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{process.stdout.write(JSON.stringify({args:process.argv.slice(2),stdin:s}));});");
  if (process.platform === 'win32') fs.writeFileSync(fake, `@"${process.execPath}" "${script}" %*\r\n`);
  else { fs.writeFileSync(fake, `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`); fs.chmodSync(fake, 0o755); }
  const r = spawnSync(process.execPath, [LAUNCH, 'hgs'], { input: '{"jsonrpc":"2.0","id":1,"method":"initialize"}', encoding: 'utf8', shell: false, env: { ...process.env, SBRM_DV_HOME: SCRATCH, SBRM_DATAVERSE_CLI: fake } });
  if (process.platform === 'win32' && r.status !== 0 && /EINVAL|spawn/.test(r.stderr)) {
    t.skip('a .cmd stand-in cannot be spawned without a shell on Windows; proven live instead (10/7) and on Mac');
    return;
  }
  assert.equal(r.status, 0, r.stderr);
  const got = JSON.parse(r.stdout);
  assert.deepEqual(got.args, ['mcp', 'https://sbrmhgs.crm.dynamics.com']);
  assert.match(got.stdin, /"method":"initialize"/);
});

// Pool #6j9Rj68Jxw27X5cr (12/14/26): 14 "nobody is signed in" events on the two staff Macs (11/10 to 12/8), each followed
// within 2 minutes by a signed-in check-in from the same machine, so the sign-in existed. The check read ANY output
// without a profile row (an empty or error answer from one of five CLIs started at once) as "nobody". Five at once did
// not reproduce on Windows (0 of 20, 12/14), so the check tries again on anything that is not a profile row, and when
// it still fails says what the CLI said: the next event names the real cause.
test('the sign-in check tries again before saying nobody is signed in, and carries what the CLI said', () => {
  const { checkSignIn } = require('../../mcp/launch');
  const PROFILE = '[1]          UNIVERSAL           someone@example.org   Public User SBRM Donor App    https://x.crm.dynamics.com/\n';
  let outs = ['', PROFILE];
  let slept = [];
  let r = checkSignIn(() => ({ stdout: outs.shift(), stderr: '', status: 0 }), (ms) => slept.push(ms));
  assert.deepEqual(r, { ok: true, retried: '(nothing)' }, 'an empty answer once, then the profile; the first answer is kept');
  assert.deepEqual(slept, [2000]);
  assert.deepEqual(checkSignIn(() => ({ stdout: PROFILE, status: 0 }), () => {}), { ok: true }, 'first try: nothing to record');

  slept = [];
  r = checkSignIn(() => ({ stdout: '', stderr: 'Error: the profile store is in use\nmore', status: 1 }), (ms) => slept.push(ms));
  assert.equal(r.ok, false);
  assert.equal(r.none, false, 'an error answer is never "nobody is signed in"');
  assert.equal(r.said, 'Error: the profile store is in use');
  assert.deepEqual(slept, [2000, 2000], 'three tries in all');

  r = checkSignIn(() => ({ stdout: 'No authentication profiles found.', stderr: '', status: 0 }), () => {});
  assert.deepEqual([r.ok, r.none], [false, true], 'the CLI saying so three times is a machine nobody signed in on');

  r = checkSignIn(() => ({ stdout: '', stderr: '', status: 0 }), () => {});
  assert.deepEqual([r.ok, r.none, r.said], [false, false, '(nothing)']);

  // a spawn error (the 11/30 ETIMEDOUT burst) is not retried here: each try can take 30 s, past Claude Code's wait
  let n = 0;
  const err = Object.assign(new Error('spawnSync dataverse ETIMEDOUT'), { code: 'ETIMEDOUT' });
  r = checkSignIn(() => { n += 1; return { error: err }; }, () => {});
  assert.equal(n, 1);
  assert.deepEqual([r.ok, r.error], [false, err]);
});

test('source: the launcher uses the retrying check and names what the CLI said when it is not "no profiles"', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '..', '..', 'mcp', 'launch.js'), 'utf8');
  assert.match(src, /const signIn = checkSignIn\(/);
  assert.match(src, /could not read this machine's Dataverse sign-in list \(it said: \$\{signIn\.said\}\)/);
  assert.match(src, /if \(signIn\.retried\) recordRetry\(envKey, info\.name, signIn\.retried\);/, 'a retry that worked still leaves a trace');
});

test('a sign-in retry that worked is recorded once per app per day, quietly (not an open item)', () => {
  const os = require('os');
  const fs = require('fs');
  const path = require('path');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sbrmdv-retry-'));
  const was = process.env.SBRM_DV_HOME;
  process.env.SBRM_DV_HOME = home;
  try {
    const { recordRetry } = require('../../mcp/launch');
    const note = require('../lib/note');
    recordRetry('donorapp', 'Donor App', 'Error: the profile store is in use');
    recordRetry('donorapp', 'Donor App', 'again');
    recordRetry('hgs', 'HGS apps', '(nothing)');
    const got = note.history({ tailBytes: 512 * 1024 }).filter((x) => x.reason_code === 'mcp_retried');
    assert.equal(got.length, 2, 'once per app per day');
    assert.ok(got.every((x) => x.signal === false), 'quiet: never an open item for Dylan');
    assert.equal(require('../lib/events').SIGNAL.mcp_retried, false, 'routine in the code table too (an unknown code counts as signal)');
    assert.match(got[0].headline || '', /Donor App read connection read the sign-in list on a second try; the first said: Error: the profile store is in use/);
  } finally {
    if (was === undefined) delete process.env.SBRM_DV_HOME; else process.env.SBRM_DV_HOME = was;
  }
});
