'use strict';
// opt_in (envs.json, 1.11.62): the Default environment brings nothing new to a computer that does not use it. Both blind
// reviews of 12/29/26 found loops over "every app" that would have signed in there, and events nobody would ever send.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sbrmdv-optin-'));
process.env.SBRM_DV_HOME = path.join(HOME, 'store');
process.env.SBRM_DV_CONFIG = path.join(HOME, 'config');
fs.mkdirSync(process.env.SBRM_DV_CONFIG, { recursive: true });
const REAL = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'envs.json'), 'utf8'));
fs.writeFileSync(path.join(process.env.SBRM_DV_CONFIG, 'envs.json'), JSON.stringify(REAL));

const { fakeDv } = require('./fake');
const cli = require('../dataverse-write');
const apps = require('../lib/apps');
const blocks = require('../lib/blocks');
const store = require('../lib/store');

const KEYS = Object.keys(REAL).filter((k) => !k.startsWith('_'));
const EVENTS = 'sbrm_dataverseevents';
const DEF = REAL.default.host;
const UNKNOWN = '20261229-120000-abcdef01';
const PENDING = path.join('events', 'pending');
const waiting = () => fs.readdirSync(store.dir(PENDING));
const clean = () => {
  apps.clear();
  fs.rmSync(path.join(store.dir('config'), 'opt_in.json'), { force: true });
  for (const f of waiting()) fs.rmSync(path.join(store.dir(PENDING), f));
};

function run(argv, { hosts = [], down = [], sent = [], authList = () => [], dv = fakeDv() } = {}) {
  const conn = (host) => {
    hosts.push(host);
    if (down.includes(host)) throw new Error('you are not a member of this organization');
    return dv;
  };
  const real = console.log;
  console.log = () => {};
  try {
    const code = cli.runCli(argv, {
      readConnection: conn, writeConnection: conn, confirm: () => ({ approved: true }), authList,
      eventConnection: (host) => ({ createEvent: (b) => { sent.push(host); return dv.create(EVENTS, b); } }),
      cli: () => ({ version: '1.0.81' }), io: () => ({ home: HOME, cwd: HOME, read: () => null }),
      guard: () => ({ present: true, blocksBypass: true, detail: 'x' }),
    });
    return { code, out: cli.lastRun.output.join('\n'), run: cli.lastRun };
  } finally { console.log = real; }
}

for (const [name, list] of [['every app', null], ['a chosen list', ['donorapp', 'hgs']]]) {
  test(`not used here (${name}): an undo, a health check and the review never reach Default`, () => {
    clean();
    if (list) apps.choose(list);
    for (const argv of [['revert', UNKNOWN], ['doctor'], ['review', '--brief']]) {
      const hosts = [];
      const { out } = run(argv, { hosts, down: [DEF] });
      assert.ok(hosts.length > 0, argv[0]);
      assert.equal(hosts.includes(DEF), false, argv[0]);
      assert.doesNotMatch(out, /could not be read/, argv[0]);
    }
    const r = run(['revert', UNKNOWN], { down: [DEF] });
    assert.equal(r.run.events[0].reason_code, 'nothing_to_undo');
    assert.match(r.out, /Not searched, because this computer does not use it: the Default environment/);
    assert.match(run(['review', '--brief']).out, /not read, not used on this computer: the Default environment/);
    assert.match(run(['review']).out, /Not read, because this computer does not use it: the Default environment\./);
    clean();
  });
}

test('used here (listed, or written to): the same three do reach it', () => {
  const ways = {
    listed: () => apps.choose([...KEYS]),
    'an apply logged for it': () => apps.markUsed('default'),
    'an apply logged, with a list that never named it': () => { apps.write(['donorapp']); apps.markUsed('default'); },
    'listed, then `apps all`': () => { apps.choose([...KEYS]); run(['apps', 'all']); },
  };
  for (const [way, set] of Object.entries(ways)) {
    clean();
    set();
    for (const argv of [['revert', UNKNOWN], ['doctor'], ['review', '--brief']]) {
      const hosts = [];
      const { out } = run(argv, { hosts });
      assert.ok(hosts.includes(DEF), `${way}: ${argv[0]}`);
      assert.doesNotMatch(out, /does not use it|not used on this computer/, `${way}: ${argv[0]}`);
    }
  }
  clean();
});

test('the mark: only an opt-in app is ever marked, and the other five always count as used', () => {
  clean();
  apps.markUsed('donorapp');
  assert.deepEqual(apps.used(), []);
  assert.equal(apps.inUse('default'), false);
  for (const k of KEYS.filter((x) => x !== 'default')) assert.equal(apps.inUse(k), true, k);
  apps.markUsed('default');
  apps.markUsed('default');
  assert.deepEqual(apps.used(), ['default']);
  clean();
});

function localEntry(env) {
  require('../lib/log').writeEntry({ plan_id: '20261229-110000-abcdef02', env, env_name: REAL[env].name, table: 'workflows', mode: 'update', outcome: 'applied', time: new Date().toISOString(),
    headline: 'x', person: { fullname: 'A B', email: 'a@example.org', systemuserid: 'u' }, rows: [], left_out: [], app: REAL[env].name, approval: 'prompt', source: 'test', reason: 'Test.' }, fakeDv());
}

test('a real log entry for Default marks it used; one for another app does not', () => {
  const log = require('../lib/log');
  const entry = (env) => ({ plan_id: '20261229-110000-abcdef02', env, env_name: REAL[env].name, table: 'workflows', mode: 'update', outcome: 'applied', time: '2026-12-29T19:00:00Z',
    headline: 'x', person: { fullname: 'A B', email: 'a@example.org', systemuserid: 'u' }, rows: [], left_out: [], app: REAL[env].name, approval: 'prompt', source: 'test', reason: 'Test.' });
  clean();
  log.writeEntry(entry('donorapp'), fakeDv());
  assert.equal(apps.inUse('default'), false);
  log.writeEntry(entry('default'), fakeDv());
  assert.equal(apps.inUse('default'), true);
  clean();
});

test('naming it always works, used or not', () => {
  clean();
  for (const argv of [['revert', UNKNOWN, 'default'], ['doctor', '--apps', 'default'], ['whoami', 'default']]) {
    const hosts = [];
    run(argv, { hosts });
    assert.ok(hosts.includes(DEF), argv.join(' '));
  }
  clean();
});

test('a blocked call naming Default is filed where this computer can send it, and does go', () => {
  clean();
  const input = { tool_name: 'Bash', permission_mode: 'default', tool_input: { command: `echo ${DEF}` } };
  blocks.record(input, 'a test block', { envs: REAL });
  assert.ok(waiting().length >= 1);
  assert.deepEqual(waiting().filter((f) => f.startsWith('default--')), []);
  const sent = [];
  run(['whoami', 'donorapp'], { sent });
  assert.ok(sent.includes(REAL.donorapp.host));
  assert.deepEqual(waiting(), [], 'nothing left to fail the next health check');
  apps.choose([...KEYS]);
  blocks.record(input, 'another test block', { envs: REAL });
  assert.equal(waiting().filter((f) => f.startsWith('default--')).length, 1, "used here: Default's own table");
  clean();
});

test('reporting that block does not reach Default either, and it lands in an app this computer uses', () => {
  clean();
  const b = blocks.record({ tool_name: 'Bash', permission_mode: 'default', tool_input: { command: `echo ${DEF} two` } }, 'a test block', { envs: REAL });
  assert.equal(b.env, 'default', 'the record still says which app it was about');
  const hosts = [];
  const sent = [];
  run(['report', '--blocked', b.block_id, 'a read'], { hosts, sent, down: [DEF] });
  assert.equal(hosts.includes(DEF) || sent.includes(DEF), false);
  assert.ok(sent.length >= 1);
  assert.deepEqual(waiting(), []);
  clean();
});

test('the event keeps the app it is about, whichever app it is sent to', () => {
  clean();
  blocks.record({ tool_name: 'Bash', permission_mode: 'default', tool_input: { command: `echo ${DEF} three` } }, 'a test block', { envs: REAL });
  const f = waiting().find((x) => x.startsWith('machine--B-'));
  assert.equal(JSON.parse(fs.readFileSync(path.join(store.dir(PENDING), f), 'utf8')).env, 'default');
  clean();
});

for (const [what, folder] of [['an event', PENDING], ['a set-aside event', path.join('events', 'parked')], ['a Write Log row', 'pending']]) {
  test(`taking Default off the list while ${what} waits for it: it stays in use, and says so`, () => {
    clean();
    apps.choose([...KEYS]);
    const f = path.join(store.dir(folder), 'default--20261229-110000-abcdef09.json');
    fs.writeFileSync(f, '{}');
    const { out } = run(['apps', 'donorapp']);
    assert.equal(apps.inUse('default'), true);
    assert.match(out, /The Default environment stays in use here: 1 record still waits to be sent there\. Run `doctor`, then this again\./);
    fs.rmSync(f);
    assert.match(run(['apps', 'donorapp']).out, /The Default environment is no longer in use on this computer/);
    assert.equal(apps.inUse('default'), false);
    clean();
  });
}

test('a set-aside event with no try left does not keep Default in use, and is kept', () => {
  clean();
  apps.choose([...KEYS]);
  const f = path.join(store.dir(path.join('events', 'parked')), 'default--20261229-110000-abcdef08.json');
  fs.writeFileSync(f, '{}');
  fs.writeFileSync(`${f}.meta`, JSON.stringify({ at: '2026-12-20T00:00:00Z', retried: true, clean: true, error: 'x' }));
  run(['apps', 'donorapp']);
  assert.equal(apps.inUse('default'), false);
  assert.equal(fs.existsSync(f), true);
  fs.rmSync(f);
  fs.rmSync(`${f}.meta`);
  clean();
});

test('a computer that lists only Default sends a report there, not to an app it does not list', () => {
  clean();
  fs.rmSync(store.dir('log'), { recursive: true, force: true });
  apps.choose(['default']);
  const sent = [];
  run(['report', 'a problem'], { sent });
  assert.deepEqual([...new Set(sent)], [DEF]);
  clean();
});

test('a report that names no app never goes to an app this computer does not use', () => {
  clean();
  localEntry('default');
  apps.choose(['donorapp']);
  for (const list of [['donorapp'], ['hgs']]) {
    apps.write(list);
    const hosts = [];
    const sent = [];
    run(['report', 'a problem'], { hosts, sent, down: [DEF] });
    assert.equal(hosts.includes(DEF) || sent.includes(DEF), false, list[0]);
  }
  clean();
});

test('a report on a computer with no history goes to an app it lists, not the first in the file', () => {
  clean();
  fs.rmSync(store.dir('log'), { recursive: true, force: true });
  apps.write(['hgs']);
  const sent = [];
  run(['report', 'a problem'], { sent });
  assert.deepEqual([...new Set(sent)], [REAL.hgs.host]);
  clean();
});

test('Default in use but not answering is a failure in the health check, also after `apps all`', () => {
  clean();
  apps.choose([...KEYS]);
  run(['apps', 'all']);
  assert.match(run(['doctor'], { down: [DEF] }).out, /you use the Default environment but Dataverse did not answer/);
  clean();
});

test('an undo says Default was not searched, also when another app could not be read or holds a refused row', () => {
  clean();
  const r = run(['revert', UNKNOWN], { down: [REAL.hgs.host] });
  assert.equal(r.run.events[0].reason_code, 'undo_app_unread');
  assert.match(r.out, /HGS apps/);
  const said = new RegExp(`Not searched, because this computer does not use it: the Default environment\\. If the change was made there: revert ${UNKNOWN} default`);
  assert.match(r.out, said);
  for (const down of [[], [REAL.hgs.host]]) {
    const dv = fakeDv();
    dv.data.sbrm_dataversewritelogs = { 'dddddddd-0000-0000-0000-0000000000a3': { sbrm_planid: UNKNOWN, sbrm_entry: 'no entry block' } };
    const bad = run(['revert', UNKNOWN], { dv, down }).out;
    assert.match(bad, /is damaged/);
    assert.match(bad, said);
  }
  clean();
});

test('a refusal in Default on a computer that does not use it waits for the next app, and is not sent there', () => {
  clean();
  const sent = [];
  run(['revert', UNKNOWN, 'default'], { sent });
  assert.equal(sent.includes(DEF), false);
  assert.ok(waiting().length >= 1);
  assert.ok(waiting().every((f) => f.startsWith('machine--')), waiting().join(', '));
  clean();
});

test('`apps` with default: no connection is promised, and no saved sign-in is asked for', () => {
  clean();
  assert.match(run(['apps', 'donorapp,default']).out, /will connect to: Donor App\. The Default environment is in use here too: it has no read connection/);
  assert.match(run(['apps']).out, /Read connections on this machine: Donor App\. The Default environment is in use here too: it has no read connection/);
  assert.match(run(['apps', 'all']).out, /every app\. The Default environment is in use here too/);
  run(['apps', 'donorapp,default']);
  const { out } = run(['doctor'], { authList: () => [REAL.donorapp.host] });
  assert.match(out, /Saved sign-in: Donor App/);
  assert.doesNotMatch(out, /Saved sign-in: Default environment/);
  clean();
});

test('every app either has a read connection in .mcp.json or is marked opt_in', () => {
  const mcp = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', '..', '.mcp.json'), 'utf8'));
  const has = Object.values(mcp.mcpServers || mcp).map((s) => s.args[s.args.length - 1]);
  for (const k of KEYS) assert.equal(has.includes(k), !REAL[k].opt_in, k);
});
