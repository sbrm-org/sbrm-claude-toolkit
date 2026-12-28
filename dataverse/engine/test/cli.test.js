'use strict';
// The CLI wrapper and the event record (DESIGN.md §7). Drives the REAL command paths through
// runCli() with a fake Dataverse injected, so what is tested is what a person runs.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sbrmdv-cli-'));
process.env.SBRM_DV_HOME = path.join(HOME, 'store');
process.env.SBRM_DV_CONFIG = path.join(HOME, 'config');
fs.mkdirSync(process.env.SBRM_DV_CONFIG, { recursive: true });

const { fakeDv, IDS } = require('./fake');
fs.writeFileSync(path.join(process.env.SBRM_DV_CONFIG, 'envs.json'),
  JSON.stringify({ donorapp: { host: 'https://example.invalid', name: 'Donor App', hipaa: false } }));

const { runCli } = require('../dataverse-write');
const cli = require('../dataverse-write');
const events = require('../lib/events');

const EVENTS = 'sbrm_dataverseevents';
const approve = () => ({ approved: true });
const eventRows = (dv) => Object.values(dv.data[EVENTS] || {});
const pendingPath = () => require('../lib/store').dir(path.join('events', 'pending'));
const pending = () => fs.readdirSync(pendingPath());
const clearPending = () => { for (const f of pending()) fs.rmSync(path.join(pendingPath(), f)); };

function deps(dv, over = {}) {
  return {
    readConnection: () => dv,
    writeConnection: () => dv,
    confirm: approve,
    eventConnection: () => ({ createEvent: (b) => dv.create(EVENTS, b) }),
    ...over,
  };
}

// Run quietly; return { code, run }.
function go(argv, d) {
  const real = console.log;
  console.log = () => {};
  try {
    const code = runCli(argv, d);
    return { code, run: cli.lastRun };
  } finally {
    console.log = real;
  }
}

let jobN = 0;
function jobFile(over = {}) {
  const job = {
    contract: 'sbrm-dv-job/1', kind: 'rows', env: 'donorapp', table: 'contacts', mode: 'update', source: 'test', reason: 'Test.',
    intent: { verb: 'update', count: 1, table: 'contacts', fields: ['address1_city'] },
    rows: [{ name: 'Jane Example', id: IDS.jane, body: { address1_city: `Town ${jobN}` } }],
    ...over,
  };
  jobN += 1;
  const f = path.join(HOME, `job-${jobN}.json`);
  fs.writeFileSync(f, JSON.stringify(job));
  return f;
}

function planId(dv) {
  const { code, run } = go(['plan', jobFile()], deps(dv));
  assert.equal(code, 0);
  return run.planId;
}

test('a SIGNAL refusal (read access) is printed, recorded, and lands in the event table as an open issue', () => {
  clearPending();
  const dv = fakeDv({ email: 'reader@example.org' });
  const { code, run } = go(['plan', jobFile()], deps(dv));
  assert.equal(code, 1);
  assert.equal(run.events.length, 1);
  const e = run.events[0];
  assert.deepEqual([e.kind, e.reason_code, e.signal, e.env], ['refused', 'access_read', true, 'donorapp']);
  const [row] = eventRows(dv);
  assert.equal(row.sbrm_eventid, e.event_id);
  assert.equal(row.sbrm_runid, run.id);
  assert.equal(row.sbrm_status, 'open', 'signal events open as issues');
  assert.equal(row.sbrm_signal, true);
  assert.equal(row.createdby, IDS.me, 'written through the person\'s own connection');
  assert.match(row.sbrm_name, /has read access to the Donor App, not write/);
  assert.match(row.sbrm_detail, /REFUSED: the plan\. Nothing was planned\./, 'the detail is what the person saw');
  assert.deepEqual(pending(), [], 'sent, so nothing waits on the machine');
});

test('a ROUTINE refusal (intent mismatch, invalid job) is recorded with no status', () => {
  clearPending();
  const dv = fakeDv();
  const bad = go(['plan', jobFile({ intent: { verb: 'update', count: 2, table: 'contacts', fields: ['address1_city'] } })], deps(dv));
  assert.equal(bad.code, 1);
  assert.deepEqual([bad.run.events[0].reason_code, bad.run.events[0].signal], ['intent_mismatch', false]);
  const typo = go(['plan', jobFile({ colour: 'red' })], deps(dv));
  assert.equal(typo.run.events[0].reason_code, 'invalid_job');
  // Neither connected (refused before any Dataverse call), so they wait locally until a run connects.
  assert.equal(pending().length, 2);
  go(['whoami', 'donorapp'], deps(dv));
  assert.deepEqual(pending(), []);
  const rows = eventRows(dv).filter((r) => [bad.run.id, typo.run.id].includes(r.sbrm_runid));
  assert.equal(rows.length, 2);
  assert.ok(rows.every((r) => r.sbrm_status === null && r.sbrm_signal === false));
});

test('a MACHINE event (no plan, before any connection) waits locally, then goes to the next environment that connects', () => {
  clearPending();
  const dv = fakeDv();
  const { code, run } = go(['apply', '20261007-000000-0000abcd'], deps(dv));
  assert.equal(code, 1);
  assert.deepEqual([run.events[0].reason_code, run.events[0].env], ['no_plan', 'machine']);
  assert.equal(eventRows(dv).filter((r) => r.sbrm_runid === run.id).length, 0, 'nothing connected, nothing sent');
  assert.equal(pending().length, 1);
  go(['whoami', 'donorapp'], deps(dv));
  const [row] = eventRows(dv).filter((r) => r.sbrm_runid === run.id);
  assert.equal(row.sbrm_envkey, 'machine');
});

test('the CLI missing: a setup problem, kept on the machine, and the person is told it was not sent', () => {
  clearPending();
  const missing = () => { throw Object.assign(new Error('The Dataverse CLI was not found on this machine. Run /dataverse-setup.'), { code: 'cli_missing' }); };
  const dv = fakeDv();
  const { code, run } = go(['whoami', 'donorapp'], deps(dv, { readConnection: missing }));
  assert.equal(code, 1);
  assert.deepEqual([run.events[0].kind, run.events[0].reason_code, run.events[0].signal], ['setup problem', 'cli_missing', true]);
  assert.match(run.output.join('\n'), /saved on this machine, and sent the next time it can reach Dataverse\. If it's urgent, message Dylan/);
  assert.equal(pending().length, 1);
  go(['whoami', 'donorapp'], deps(dv));
  assert.equal(eventRows(dv).filter((r) => r.sbrm_runid === run.id).length, 1, 'arrives once the machine works again');
});

test('a CLI the security software blocks (EPERM) is named plainly, with the fix, as a setup problem', () => {
  clearPending();
  const { launchError } = require('../lib/cli');
  const e = launchError('C:/x/dataverse.exe', Object.assign(new Error('spawnSync C:/x/dataverse.exe EPERM'), { code: 'EPERM' }));
  assert.equal(e.code, 'cli_blocked');
  assert.match(e.message, /security software blocked the Dataverse CLI \(C:\/x\/dataverse\.exe\)[\s\S]*ThreatLocker[\s\S]*Rapid Check-in/);
  assert.equal(launchError('x', Object.assign(new Error('nope'), { code: 'ENOENT' })).code, null, 'other launch errors stay generic');
  const blocked = () => { throw e; };
  const { code, run } = go(['whoami', 'donorapp'], deps(fakeDv(), { readConnection: blocked }));
  assert.equal(code, 1);
  assert.deepEqual([run.events[0].kind, run.events[0].reason_code, run.events[0].signal], ['setup problem', 'cli_blocked', true]);
  assert.match(run.output.join('\n'), /ERROR: this computer's security software blocked the Dataverse CLI/);
});

test('a crash is recorded with its stack, and the person is told', () => {
  clearPending();
  const dv = fakeDv();
  const broken = { ...dv, get() { throw new TypeError('cannot read properties of undefined'); } };
  const { code, run } = go(['whoami', 'donorapp'], deps(dv, { readConnection: () => broken }));
  assert.equal(code, 1);
  const e = run.events[0];
  assert.deepEqual([e.kind, e.reason_code, e.signal], ['crash', 'crash', true]);
  assert.match(e.detail, /TypeError: cannot read properties of undefined\n\s+at /);
  assert.match(run.output.join('\n'), /Recorded for Dylan's review/);
});

test('a send that fails never changes the outcome; the event is sent later, exactly once', () => {
  clearPending();
  const dv = fakeDv({ email: 'reader@example.org' });
  dv.eventFails = true;
  const first = go(['plan', jobFile()], deps(dv));
  assert.equal(first.code, 1);
  assert.equal(pending().length, 1);
  dv.eventFails = false;
  const id = first.run.events[0].event_id;
  // simulate a send that landed but whose answer was lost: the same event sent again
  dv.create(EVENTS, events.rowFor(first.run.events[0]));
  go(['whoami', 'donorapp'], deps(dv));
  assert.deepEqual(pending(), []);
  assert.equal(eventRows(dv).filter((r) => r.sbrm_eventid === id).length, 1, 'the event id key makes a re-send harmless');
});

test('a parked Write Log row is recorded as a signal event', () => {
  clearPending();
  const dv = fakeDv();
  const id = planId(dv);
  dv.logFails = true;
  const { code, run } = go(['apply', id], deps(dv));
  assert.equal(code, 0, 'the data write stands');
  assert.deepEqual([run.events[0].kind, run.events[0].reason_code, run.events[0].plan_id], ['parked', 'parked', id]);
  assert.ok(eventRows(dv).some((r) => r.sbrm_eventid === run.events[0].event_id && r.sbrm_status === 'open'));
});

test('a successful run records nothing and sends nothing', () => {
  clearPending();
  const dv = fakeDv();
  const before = eventRows(dv).length;
  const id = planId(dv);
  const { code, run } = go(['apply', id], deps(dv));
  assert.equal(code, 0);
  assert.deepEqual(run.events, []);
  assert.equal(eventRows(dv).length, before);
  assert.ok(!run.output.join('\n').includes('Recorded for'));
});

test('show on a tampered plan records plan_tampered', () => {
  clearPending();
  const dv = fakeDv();
  const id = planId(dv);
  const f = path.join(process.env.SBRM_DV_HOME, 'plans', `${id}.json`);
  const rec = JSON.parse(fs.readFileSync(f, 'utf8'));
  rec.rows[0].id = IDS.bob;
  fs.writeFileSync(f, JSON.stringify(rec));
  const { code, run } = go(['show', id], deps(dv));
  assert.equal(code, 1);
  assert.equal(run.events[0].reason_code, 'plan_tampered');
});

test('INVARIANT: every run that does not succeed leaves a record (an event, or its Write Log entry)', () => {
  clearPending();
  const dv = fakeDv();
  const reader = fakeDv({ email: 'reader@example.org' });
  const missing = () => { throw Object.assign(new Error('no CLI'), { code: 'cli_missing' }); };
  const stale = (() => {
    const id = planId(dv);
    const f = path.join(process.env.SBRM_DV_HOME, 'plans', `${id}.json`);
    const rec = JSON.parse(fs.readFileSync(f, 'utf8'));
    return { id, f, rec };
  })();
  const scenarios = [
    ['no arguments', [], deps(dv)],
    ['unknown command', ['frobnicate', 'x'], deps(dv)],
    ['unreadable job file', ['plan', path.join(HOME, 'missing.json')], deps(dv)],
    // (`check` refusals are Claude's own lint and deliberately leave no event: see the test below.)
    ['plan, read access', ['plan', jobFile()], deps(reader)],
    ['plan, every row refused', ['plan', jobFile({ rows: [{ name: 'Ina Active', id: IDS.inactive, body: { address1_city: 'Z' } }] })], deps(dv)],
    ['apply, no such plan', ['apply', '20261007-000000-0000ffff'], deps(dv)],
    ['apply, not a plan id', ['apply', 'nonsense'], deps(dv)],
    ['apply, cancelled', ['apply', planId(dv)], deps(dv, { confirm: () => ({ approved: false }) })],
    ['apply, signed in as someone else', ['apply', planId(dv)], deps(fakeDv({ userId: IDS.bob }))],
    ['revert, unknown plan', ['revert', '20261007-000000-0000eeee'], deps(dv)],
    ['revert, bad id', ['revert', 'nope'], deps(dv)],
    ['whoami, unknown env', ['whoami', 'nowhere'], deps(dv)],
    ['whoami, CLI missing', ['whoami', 'donorapp'], deps(dv, { readConnection: missing })],
    ['whoami, crash', ['whoami', 'donorapp'], deps(dv, { readConnection: () => { throw new Error('boom'); } })],
  ];
  // and a stale plan
  stale.rec.created = new Date(Date.now() - 25 * 3600 * 1000).toISOString();
  fs.writeFileSync(stale.f, JSON.stringify(stale.rec));
  scenarios.push(['apply, stale or edited plan', ['apply', stale.id], deps(dv)]);

  for (const [name, argv, d] of scenarios) {
    const { code, run } = go(argv, d);
    assert.notEqual(code, 0, `${name}: expected a failure`);
    assert.ok(run.events.length > 0 || run.wroteLog, `${name}: failed with no record`);
    for (const e of run.events) assert.ok(e.reason_code && e.reason_code !== 'unclassified', `${name}: event has no reason code`);
  }
});

test('a usage error says nothing was DONE (not "planned")', () => {
  const { run } = go(['whoami', 'nowhere'], deps(fakeDv()));
  assert.match(run.output.join('\n'), /REFUSED: whoami\. Nothing was done\./);
});

test('a reason code missing from the table counts as SIGNAL (nothing is hidden by accident)', () => {
  assert.equal(events.isSignal('some_new_code'), true);
  assert.equal(events.isSignal('no_change'), true, 'not in the table, so signal');
  assert.equal(events.isSignal('invalid_job'), false);
});

test('the send connection can only create rows in the event table', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'events.js'), 'utf8');
  const calls = src.match(/request\([^)]*\)/g) || [];
  assert.deepEqual(calls, ["request(cli, host, EVENT_SET, { method: 'POST', headers: [], bodyFile: tmp, timeoutMs })"]);
  assert.equal(events.EVENT_SET, 'sbrm_dataverseevents');
  assert.ok(!/require\(['"]\.\/write['"]\)/.test(src));
});

test('a refused `check` is Claude\'s own lint: it prints why and records no event (10/7 review)', () => {
  clearPending();
  const dv = fakeDv();
  const r = go(['check', jobFile({ mode: 'merge' })], deps(dv));
  assert.equal(r.code, 1);
  assert.equal(r.run.events.length, 0, 'no event for a check refusal');
  const crash = go(['check', jobFile()], deps(dv, {}));
  assert.equal(crash.code, 0, 'a valid check still passes');
});

test('an apply cut off part-way leaves a marker; the next run files it as a signal event (1.10.1)', () => {
  clearPending();
  const pending = path.join(process.env.SBRM_DV_HOME, 'pending');
  fs.mkdirSync(pending, { recursive: true });
  const marker = path.join(pending, 'inflight--20261007-120000-abcdef12.marker');
  fs.writeFileSync(marker, JSON.stringify({ plan_id: '20261007-120000-abcdef12', env: 'donorapp', app: 'Donor App', kind: 'rows', table: 'contacts' }));
  const old = new Date(Date.now() - 7 * 3600 * 1000);
  fs.utimesSync(marker, old, old);
  const r = go(['whoami', 'donorapp'], deps(fakeDv()));
  const ev = r.run.events.find((e) => e.reason_code === 'interrupted');
  assert.ok(ev, 'an interrupted event is recorded');
  assert.equal(ev.signal, true);
  assert.match(ev.headline, /plan 20261007-120000-abcdef12 .* was cut off part-way/);
  assert.equal(fs.existsSync(marker), false, 'the marker is consumed');
  // A fresh marker (an apply still running in another window) is left alone.
  fs.writeFileSync(marker, '{}');
  go(['whoami', 'donorapp'], deps(fakeDv()));
  assert.equal(fs.existsSync(marker), true);
  fs.rmSync(marker);
});

// 1.11.54 C1 review r2 F7 (Dylan 12/15/26: "Fix those two first"): the spent marker is written after the writes, so a second
// approved apply started while the first was still running passed every check and a create wrote its records twice. The
// in-flight marker is now an exclusive claim, taken before the plan is loaded to apply.
const createJob = (lastname) => jobFile({ mode: 'create', intent: { verb: 'create', count: 1, table: 'contacts', fields: ['lastname'] }, rows: [{ name: `${lastname} Only`, body: { lastname } }] });
const inflightNames = () => fs.readdirSync(path.join(process.env.SBRM_DV_HOME, 'pending')).filter((f) => f.startsWith('inflight--'));
const made = (dv, lastname) => Object.values(dv.data.contacts).filter((c) => c.lastname === lastname).length;

test('a second apply of a plan while the first is still running is refused, and the first finishes: one create', () => {
  const dv = fakeDv();
  const id = go(['plan', createJob('Overlap')], deps(dv)).run.planId;
  let second = null;
  let asked = 0;
  const first = go(['apply', id], deps(dv, { confirm: () => {
    second = go(['apply', id], deps(dv, { confirm: () => { asked += 1; return { approved: true }; } }));
    assert.equal(inflightNames().length, 1, 'the refused run leaves the first run\'s claim alone');
    return { approved: true };
  } }));
  assert.equal(second.code, 1);
  assert.equal(second.run.events[0].reason_code, 'already_running');
  assert.equal(second.run.events[0].signal, false);
  assert.match(second.run.output.join('\n'), /already being applied on this machine[\s\S]*read what it changed/);
  assert.equal(asked, 0, 'refused before it could ask');
  assert.equal(first.code, 0);
  assert.equal(made(dv, 'Overlap'), 1);
  assert.deepEqual(inflightNames(), [], 'the claim is released');
});

test('an apply that cannot take its claim writes nothing', () => {
  const dv = fakeDv();
  const id = go(['plan', createJob('NoClaim')], deps(dv)).run.planId;
  const real = fs.writeFileSync;
  fs.writeFileSync = (f, ...rest) => { if (String(f).includes('inflight--')) throw Object.assign(new Error('EACCES: permission denied'), { code: 'EACCES' }); return real(f, ...rest); };
  let r;
  try { r = go(['apply', id], deps(dv)); } finally { fs.writeFileSync = real; }
  assert.equal(r.code, 1);
  assert.match(r.run.output.join('\n'), /EACCES/);
  assert.equal(made(dv, 'NoClaim'), 0);
});

test('a cancelled apply gives its claim back: the same plan can be applied afterwards', () => {
  const dv = fakeDv();
  const id = go(['plan', createJob('Later')], deps(dv)).run.planId;
  assert.equal(go(['apply', id], deps(dv, { confirm: () => ({ approved: false }) })).code, 1);
  assert.equal(go(['apply', id], deps(dv)).code, 0);
  assert.equal(made(dv, 'Later'), 1);
});

test('a plan whose apply was cut off is never applied again, before or after its marker is swept', () => {
  const dv = fakeDv();
  const id = go(['plan', createJob('CutOff')], deps(dv)).run.planId;
  const marker = path.join(process.env.SBRM_DV_HOME, 'pending', `inflight--${id}.marker`);
  fs.writeFileSync(marker, JSON.stringify({ plan_id: id, env: 'donorapp', app: 'Donor App', kind: 'rows', table: 'contacts', started: new Date().toISOString() }));
  assert.equal(go(['apply', id], deps(dv)).run.events[0].reason_code, 'already_running');
  const old = new Date(Date.now() - 7 * 3600 * 1000);
  fs.utimesSync(marker, old, old);
  const r = go(['apply', id], deps(dv)); // this run sweeps the marker first
  assert.ok(r.run.events.some((e) => e.reason_code === 'interrupted'));
  assert.equal(r.code, 1);
  assert.match(r.run.output.join('\n'), /cut off part-way/);
  assert.equal(fs.existsSync(marker), false);
  assert.equal(made(dv, 'CutOff'), 0);
});

test('a cut-off plan that cannot be marked spent keeps its marker, so it is still never applied again (review r4 F1)', () => {
  const dv = fakeDv();
  const id = go(['plan', createJob('NoSpent')], deps(dv)).run.planId;
  const marker = path.join(process.env.SBRM_DV_HOME, 'pending', `inflight--${id}.marker`);
  fs.writeFileSync(marker, JSON.stringify({ plan_id: id, env: 'donorapp', app: 'Donor App', kind: 'rows', table: 'contacts', started: new Date().toISOString() }));
  const old = new Date(Date.now() - 7 * 3600 * 1000);
  fs.utimesSync(marker, old, old);
  const real = fs.writeFileSync;
  fs.writeFileSync = (f, ...rest) => { if (path.basename(path.dirname(String(f))) === 'spent') throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); return real(f, ...rest); };
  let r;
  try { r = go(['apply', id], deps(dv)); } finally { fs.writeFileSync = real; }
  assert.equal(r.code, 1);
  assert.equal(made(dv, 'NoSpent'), 0);
  assert.equal(fs.existsSync(marker), true, 'left for the next run');
  const next = go(['whoami', 'donorapp'], deps(dv)); // the folder works again
  assert.ok(next.run.events.some((e) => e.reason_code === 'interrupted'));
  assert.equal(fs.existsSync(marker), false);
  assert.equal(go(['apply', id], deps(dv)).code, 1);
  assert.equal(made(dv, 'NoSpent'), 0);
});

test('every apply clears its own marker, applied or refused', () => {
  const pending = path.join(process.env.SBRM_DV_HOME, 'pending');
  const dv = fakeDv();
  go(['apply', planId(dv)], deps(dv));
  go(['apply', planId(dv)], deps(dv, { confirm: () => ({ approved: false }) }));
  go(['apply', planId(dv)], deps(fakeDv({ userId: IDS.bob })));
  assert.deepEqual(fs.readdirSync(pending).filter((f) => f.startsWith('inflight--')), []);
});

// 1.11.53 C1 review round 3 F1: the env search swallowed every findEntry refusal, so an undo with no env named and no
// local entry said "no applied entry for plan X", hiding a duplicate or forged Write Log row behind a false statement.
test('an undo with no env named reports why a Write Log row was refused, not that there is no entry', () => {
  const dv = fakeDv();
  const { code } = go(['apply', planId(dv)], deps(dv));
  assert.equal(code, 0);
  const LOG = 'sbrm_dataversewritelogs';
  const row = Object.values(dv.data[LOG]).find((r) => /^\d{8}-\d{6}-[0-9a-f]{8}$/.test(r.sbrm_planid));
  const other = '20261007-000000-0000abcd'; // a valid id with no local log entry on this machine
  dv.data[LOG]['dddddddd-0000-0000-0000-0000000000a3'] = { ...row, sbrm_planid: other }; // its entry still names the original
  const { code: undo, run } = go(['revert', other], deps(dv));
  assert.notEqual(undo, 0);
  const out = run.output.join('\n');
  assert.match(out, /names another plan/, out);
  assert.doesNotMatch(out, /no applied entry/);
});

// 1.11.53 C1 review round 4 F5 (pool #6j9W5qMqqcG9QQ9r): a Write Log row whose entry has no JSON block, malformed JSON,
// or a split payload that does not join into JSON threw a plain Error that locate() swallowed, so the undo said
// "no applied entry" for a row that is there but damaged.
test('an undo with no env named reports a damaged Write Log entry, not that there is no entry', () => {
  const LOG = 'sbrm_dataversewritelogs';
  const other = '20261007-000000-0000abce';
  const fenced = (o) => '```json\n' + JSON.stringify(o) + '\n```';
  const cases = {
    'no JSON block': { [other]: 'a row someone typed with no entry block' },
    'malformed JSON': { [other]: '```json\n{"plan_id": "' + other + '", \n```' },
    'JSON that is not an entry': { [other]: '```json\n"only a string"\n```' },
    'a JSON array': { [other]: '```json\n[]\n```' }, // 1.11.54 C1 review F7, with the three below
    'a split payload that joins into an array': { [other]: fenced({ plan_id: other, log_trimmed: 'split', parts: 1, part: 1, chunk: '[]' }) },
    'a split payload that joins into null': { [other]: fenced({ plan_id: other, log_trimmed: 'split', parts: 1, part: 1, chunk: 'null' }) },
    'a later part that is an array': {
      [other]: fenced({ plan_id: other, log_trimmed: 'split', parts: 2, part: 1, chunk: '{' }),
      [`${other}-p2`]: '```json\n[]\n```',
    },
    'a first part whose slice is not text': { [other]: fenced({ plan_id: other, log_trimmed: 'split', parts: 2, part: 1, chunk: 5 }) }, // r2 F8
    'a second part with another number': {
      [other]: fenced({ plan_id: other, log_trimmed: 'split', parts: 2, part: 1, chunk: '{' }),
      [`${other}-p2`]: fenced({ plan_id: other, log_trimmed: 'split', parts: 2, part: 3, chunk: '}' }),
    },
    'damaged split payload': {
      [other]: fenced({ plan_id: other, log_trimmed: 'split', parts: 2, part: 1, chunk: '{"plan_id":' }),
      [`${other}-p2`]: fenced({ plan_id: other, log_trimmed: 'split', parts: 2, part: 2, chunk: ' not json at all' }),
    },
  };
  for (const [label, rows] of Object.entries(cases)) {
    const dv = fakeDv();
    let n = 0;
    for (const [key, entry] of Object.entries(rows)) {
      n += 1;
      dv.data[LOG] = dv.data[LOG] || {};
      dv.data[LOG][`eeeeeeee-0000-0000-0000-00000000000${n}`] = { sbrm_planid: key, sbrm_entry: entry, createdon: new Date().toISOString() };
    }
    const { code, run } = go(['revert', other], deps(dv));
    assert.notEqual(code, 0, label);
    const out = run.output.join('\n');
    assert.match(out, new RegExp(`Write Log entry for plan ${other} (is damaged|says it is split, but|does not match it)`), `${label}: ${out}`);
    assert.match(out, /local log on the computer that applied it/, label);
    assert.doesNotMatch(out, /no applied entry/, label);
  }
});

test('the real CLI refuses apply and resolve with a substitute Dataverse CLI named (final re-verify)', () => {
  const { spawnSync } = require('child_process');
  const engine = path.join(__dirname, '..', 'dataverse-write.js');
  for (const verb of ['apply', 'resolve']) {
    const r = spawnSync(process.execPath, [engine, verb, 'x'], { encoding: 'utf8', env: { ...process.env, SBRM_DV_HOME: '', SBRM_DV_CONFIG: '', SBRM_DATAVERSE_CLI: 'C:/tmp/fake' } });
    assert.equal(r.status, 1, verb);
    assert.match(r.stdout, /runs only with the engine's own store, settings and Dataverse CLI/);
  }
});

// ---- 1.11.55 (the 12/15/26 pool) ----

// Pool #LfP397x6xXm9g2q9: an app that could not be read was swallowed, so the undo said no applied entry exists in ANY app.
test('an undo with no env named says which app could not be read; an entry in another app still wins', () => {
  const file = path.join(process.env.SBRM_DV_CONFIG, 'envs.json');
  const was = fs.readFileSync(file, 'utf8');
  const LOG = 'sbrm_dataversewritelogs';
  const dv = fakeDv();
  const orig = planId(dv);
  assert.equal(go(['apply', orig], deps(dv)).code, 0);
  const row = Object.values(dv.data[LOG]).find((r) => r.sbrm_planid === orig);
  // the unreadable app comes FIRST, so a fix that stops at it would miss the entry in the next one
  fs.writeFileSync(file, JSON.stringify({ hgs: { host: 'https://hgs.invalid', name: 'HGS apps', hipaa: false }, donorapp: { host: 'https://example.invalid', name: 'Donor App', hipaa: false } }));
  try {
    const down = { get: () => { throw new Error('getaddrinfo ENOTFOUND hgs.invalid'); } };
    const d = () => deps(dv, { readConnection: (host) => (/hgs/.test(host) ? down : dv) });
    const none = go(['revert', '20261007-000000-0000abcf'], d());
    const out = none.run.output.join('\n');
    assert.equal(none.code, 1);
    assert.match(out, /could not be read: the HGS apps \(getaddrinfo ENOTFOUND hgs\.invalid\)/, out);
    assert.match(out, /name the app: revert 20261007-000000-0000abcf hgs/, out);
    assert.doesNotMatch(out, /in any environment's log|the Donor App \(/, out);
    assert.equal(events.isSignal('undo_app_unread'), false, 'ordinary for someone with no access to that app');
    const other = '20261007-000000-0000abd0'; // no local log entry on this machine
    dv.data[LOG]['dddddddd-0000-0000-0000-0000000000b1'] = { ...row, sbrm_planid: other, sbrm_entry: row.sbrm_entry.split(orig).join(other) };
    const found = go(['revert', other], d());
    assert.equal(found.code, 0, found.run.output.join('\n'));
    // 1.11.55 C1 review F8: a refused log row in one app no longer hides that another app could not be read
    const twice = '20261007-000000-0000abd1';
    for (const n of ['2', '3']) dv.data[LOG][`dddddddd-0000-0000-0000-0000000000b${n}`] = { ...row, sbrm_planid: twice, sbrm_entry: row.sbrm_entry.split(orig).join(twice) };
    const both = go(['revert', twice], d());
    const said = both.run.output.join('\n');
    assert.equal(both.code, 1, said);
    assert.match(said, /2 |two |more than one/i, said);
    assert.match(said, /could not be read: the HGS apps \(getaddrinfo ENOTFOUND hgs\.invalid\)/, said);
    assert.match(said, /name the app: revert 20261007-000000-0000abd1 hgs/, said);
    // every app read and none has it: the old sentence stands
    const plain = go(['revert', '20261007-000000-0000abcf'], deps(dv));
    assert.match(plain.run.output.join('\n'), /no applied entry for plan 20261007-000000-0000abcf in any environment's log/);
  } finally { fs.writeFileSync(file, was); }
});

test('an app change that landed with a note prints the note (a duplicate rule still publishing)', () => {
  assert.equal(cli.appRowLine({ name: 'A rule', outcome: 'written', note: 'still publishing (the platform finishes it)' }), '  OK  A rule  (still publishing (the platform finishes it))');
  assert.equal(cli.appRowLine({ name: 'A rule', outcome: 'written' }), '  OK  A rule');
  assert.equal(cli.appRowLine({ name: 'A rule', outcome: 'failed: x' }), '  !!  A rule  failed: x');
});

test('one key written twice in the same place is found in the text, before JSON.parse drops the first (#LgcJqM9G9wwvf4qr)', () => {
  const { repeatedKeys, readJobText } = require('../lib/jsonkeys');
  // the same word in two places, inside a text value, or as a value is not a repeat
  assert.deepEqual(repeatedKeys('{"a":{"x":1},"b":{"x":1},"c":"x","d":["x","x","{\\"x\\":1,\\"x\\":2}"],"e":{}}'), []);
  assert.deepEqual(repeatedKeys('{"a":{"x":1,"\\u0078":2}}'), ['a / x']);
  assert.deepEqual(repeatedKeys('[{"k":1},{"k":1,"k":2}]'), ['k']);
  assert.deepEqual(repeatedKeys('{"a":[{"b":{}}],"c":{"d":[1,2],"d":3}}'), ['c / d']);
  assert.throws(() => readJobText('{"definition":{"actions":{"A":1,"A":2}}}'), /definition \/ actions \/ A" is written twice/);
  assert.deepEqual(readJobText('\ufeff{"kind":"rows"}'), { kind: 'rows' });
});

test('a job file with one key written twice is refused at plan', async () => {
  const f = path.join(HOME, 'twice.json');
  fs.writeFileSync(f, '{"contract":"sbrm-dv-job/1","kind":"rows","kind":"rows"}');
  const r = await go(['plan', f], deps(fakeDv()));
  assert.notEqual(r.code, 0);
  assert.match(r.run.output.join("\n"), /"kind" is written twice/);
});

test('a request that ends with no answer is marked lost; a program that could not start is not', () => {
  const { request, unanswered, DataverseError: E } = require('../lib/cli');
  const failing = (binary) => { try { request({ binary }, 'https://example.org', 'contacts'); } catch (e) { return e; } return null; };
  assert.equal(unanswered(failing(process.execPath)), true, 'node cannot run "api": exit 1, nothing on stdout');
  assert.equal(unanswered(failing(path.join(HOME, 'no-such-program'))), false);
  assert.equal(unanswered(new E('refused', { code: '0x80040220' })), false);
  assert.equal(unanswered(new E('non-JSON response: TaskCanceled')), true);
});

test('an answer that is not JSON is marked lost, and a value equal to its key is no repeat', () => {
  const { request, unanswered } = require('../lib/cli');
  const { repeatedKeys } = require('../lib/jsonkeys');
  // `node api request ...` runs this file: a program that answers in words and exits 0
  const dir = fs.mkdtempSync(path.join(HOME, 'words-'));
  fs.writeFileSync(path.join(dir, 'api'), "console.log('the service said something else');\n");
  const was = process.cwd();
  process.chdir(dir);
  try {
    assert.throws(() => request({ binary: process.execPath }, 'https://example.org', 'contacts'), (e) => unanswered(e) && /non-JSON/.test(e.message));
  } finally { process.chdir(was); }
  assert.deepEqual(repeatedKeys('{"a":"a","b":"a"}'), []);
});

test('a job file with a byte-order mark, as Windows editors save it, still parses', () => {
  const { readJobText } = require('../lib/jsonkeys');
  assert.deepEqual(readJobText(`${String.fromCharCode(0xfeff)}{"kind":"rows"}`), { kind: 'rows' });
});
