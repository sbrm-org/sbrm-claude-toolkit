'use strict';
// The Default environment as the toolkit's sixth app (1.11.62, 12/29/26). Every app has ONE letter in front of its event
// numbers, and three places must know it: the engine (which app a number belongs to), the ticket (what may be
// approved) and the guard (what is asked). A letter missing from one of them makes that app's events impossible to close.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sbrmdv-sixth-'));
process.env.SBRM_DV_HOME = path.join(HOME, 'store');
process.env.SBRM_DV_CONFIG = path.join(HOME, 'config');
fs.mkdirSync(process.env.SBRM_DV_CONFIG, { recursive: true });
const REAL = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', 'envs.json'), 'utf8'));
fs.writeFileSync(path.join(process.env.SBRM_DV_CONFIG, 'envs.json'), JSON.stringify(REAL));

const { fakeDv } = require('./fake');
const cli = require('../dataverse-write');
const ticket = require('../lib/ticket');
const { approvalVerdict } = require('../../guard/guard');

const LETTERS = { donorapp: 'D', hgs: 'H', recovery: 'R', soberliving: 'S', fedev: 'F', default: 'E' };
const KEYS = Object.keys(REAL).filter((k) => !k.startsWith('_'));
const ENGINE = path.join(__dirname, '..', 'dataverse-write.js');
const EVENTS = 'sbrm_dataverseevents';

function resolve(argv, hosts = []) {
  const dv = fakeDv();
  const conn = (host) => { hosts.push(host); return dv; };
  const real = console.log;
  console.log = () => {};
  try {
    const code = cli.runCli(['resolve', ...argv], { readConnection: conn, writeConnection: conn, confirm: () => ({ approved: true }),
      eventConnection: () => ({ createEvent: (b) => dv.create(EVENTS, b) }) });
    return { code, run: cli.lastRun };
  } finally { console.log = real; }
}
const ask = (n) => approvalVerdict({ tool_name: 'Bash', permission_mode: 'default', tool_input: { command: `node "${ENGINE.replace(/\\/g, '/')}" resolve ${n} fixed "done"` } }, { engine: ENGINE });

test('every app in envs.json has its own letter', () => {
  assert.deepEqual([...KEYS].sort(), Object.keys(LETTERS).sort());
  assert.equal(new Set(Object.values(LETTERS)).size, KEYS.length);
});

for (const [key, letter] of Object.entries(LETTERS)) {
  test(`${letter}- numbers are ${key}'s in the engine, the ticket and the guard`, () => {
    const hosts = [];
    const { run } = resolve([`${letter}-1003`, 'fixed', 'n'], hosts);
    assert.equal(run.env, key);
    assert.deepEqual([...new Set(hosts)], [REAL[key].host], 'only that app was reached');
    assert.equal(run.events[0].reason_code, 'not_found', 'looked for, not refused as a bad number');
    assert.equal(resolve([`${letter}-1003`, `duplicate of ${letter}-1001`, 'n']).run.events[0].reason_code, 'not_found');
    ticket.mint(`resolve-${letter}-1003`);
    assert.equal(ticket.take(`resolve-${letter}-1003`).ok, true);
    assert.deepEqual(ask(`${letter}-1003`), { ask: { verb: 'resolve', keys: [`resolve-${letter}-1003`] } });
  });
}

test('a letter no app has is still refused everywhere', () => {
  assert.equal(resolve(['X-1003', 'fixed', 'n']).run.events[0].reason_code, 'usage');
  assert.throws(() => ticket.mint('resolve-X-1003'), /not an approval key/);
  assert.ok(ask('X-1003').block);
});

test('Default is a live app: never a dev copy, no dev copy of its own, its own host, no HIPAA records', () => {
  const { isDevCopy } = require('../lib/access');
  const d = REAL.default;
  assert.equal(isDevCopy(REAL, 'default'), false);
  assert.equal(d.dev, undefined);
  assert.equal(d.hipaa, false);
  assert.match(d.host, /^https:\/\/org10784acd\.crm\.dynamics\.com$/);
  assert.match(d.publisher, /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/);
  assert.equal(new Set(KEYS.map((k) => REAL[k].host)).size, KEYS.length, 'no two apps share a host');
});

test('Default opens no read connection at start: a sixth sign-in on every staff machine is not wanted', () => {
  const mcp = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '..', '..', '.mcp.json'), 'utf8'));
  assert.equal(Object.keys(mcp.mcpServers || mcp).some((k) => /default/.test(k)), false);
});
