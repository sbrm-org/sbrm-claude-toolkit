'use strict';
// doctor, report, review, resolve through the REAL CLI with a fake Dataverse (DESIGN.md §7).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sbrmdv-cmd-'));
process.env.SBRM_DV_HOME = path.join(HOME, 'store');
process.env.SBRM_DV_CONFIG = path.join(HOME, 'config');
fs.mkdirSync(process.env.SBRM_DV_CONFIG, { recursive: true });

const { fakeDv, IDS } = require('./fake');
fs.writeFileSync(path.join(process.env.SBRM_DV_CONFIG, 'envs.json'),
  JSON.stringify({ donorapp: { host: 'https://example.invalid', name: 'Donor App', hipaa: false } }));

const cli = require('../dataverse-write');
const store = require('../lib/store');

const EVENTS = 'sbrm_dataverseevents';
const eventRows = (dv) => Object.values(dv.data[EVENTS] || {});
const pending = () => fs.readdirSync(store.dir(path.join('events', 'pending')));
const cleanIo = () => ({ home: path.join(HOME, 'h'), cwd: path.join(HOME, 'h'), read: () => null });

function deps(dv, over = {}) {
  return {
    readConnection: () => dv, writeConnection: () => dv, confirm: () => ({ approved: true }),
    eventConnection: () => ({ createEvent: (b) => dv.create(EVENTS, b) }),
    cli: () => ({ version: '1.0.34' }), io: cleanIo,
    ...over,
  };
}

function go(argv, d) {
  const real = console.log;
  console.log = () => {};
  try {
    const code = cli.runCli(argv, d);
    return { code, run: cli.lastRun, out: cli.lastRun.output.join('\n') };
  } finally {
    console.log = real;
  }
}

let n = 0;
function jobFile() {
  n += 1;
  const f = path.join(HOME, `job-${n}.json`);
  fs.writeFileSync(f, JSON.stringify({
    contract: 'sbrm-dv-job/1', kind: 'rows', env: 'donorapp', table: 'contacts', mode: 'update', source: 'test', reason: 'Test.',
    intent: { verb: 'update', count: 1, table: 'contacts', fields: ['address1_city'] },
    rows: [{ name: 'Jane Example', id: IDS.jane, body: { address1_city: `Town ${n}` } }],
  }));
  return f;
}

// ---- doctor ----

test('doctor on a healthy machine: passes, prints plain lines, and records the heartbeat', () => {
  const dv = fakeDv();
  const { code, run, out } = go(['doctor'], deps(dv));
  assert.equal(code, 0);
  assert.match(out, /Dataverse health check[\s\S]*ok {4}Dataverse CLI: version 1\.0\.34[\s\S]*Everything checked is working\./);
  assert.deepEqual([run.events[0].kind, run.events[0].reason_code, run.events[0].signal], ['health check', 'health_passed', false]);
  const row = eventRows(dv).find((r) => r.sbrm_eventid === run.events[0].event_id);
  assert.equal(row.sbrm_status, null, 'a pass is a heartbeat, not an issue');
});

test('doctor sends what was waiting before it counts, so a recovered machine passes', () => {
  const dv = fakeDv();
  go(['apply', '20261007-000000-00001234'], deps(dv)); // refused with no connection: waits locally
  assert.ok(pending().length >= 1);
  const { code } = go(['doctor'], deps(dv));
  assert.equal(code, 0);
  assert.deepEqual(pending(), []);
});

test('doctor --apps refuses an app key that does not exist', () => {
  const r = go(['doctor', '--apps', 'donorapp,nowhere'], deps(fakeDv()));
  assert.equal(r.code, 2);
  assert.match(r.out, /--apps takes app keys separated by commas[\s\S]*unknown: nowhere/);
  assert.equal(go(['doctor', '--apps', 'donorapp'], deps(fakeDv())).code, 0);
});

test('doctor --apps names the apps the person USES; it does not narrow the check, and its words say so (1.11.51)', () => {
  // What --apps is for (health.js: a no-answer FAILS where the person said they use the app): every app is still checked.
  const envsFile = path.join(process.env.SBRM_DV_CONFIG, 'envs.json');
  const one = fs.readFileSync(envsFile, 'utf8');
  fs.writeFileSync(envsFile, JSON.stringify({ ...JSON.parse(one), hgs: { host: 'https://hgs.invalid', name: 'HGS', hipaa: false } }));
  let r;
  try { r = go(['doctor', '--apps', 'donorapp'], deps(fakeDv())); } finally { fs.writeFileSync(envsFile, one); }
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Signed in: Donor App/);
  assert.match(r.out, /Signed in: HGS/, 'the app --apps did not name is checked too');
  // and the words no longer suggest it narrows (Daian's 12/7/26 pre-merge note)
  const bad = go(['doctor', '--apps', 'nowhere'], deps(fakeDv()));
  assert.match(bad.out, /the apps you use: one that does not answer is a failure there, not a note; it does not narrow the check \(`apps <keys>` does\)/);
});

test('doctor finds drift and records it as signal', () => {
  const dv = fakeDv();
  const home = path.join(HOME, 'h');
  const files = { [path.join(home, '.claude.json')]: { projects: { [home]: { mcpServers: { 'dataverse-donorapp': { command: 'dataverse', args: ['mcp', 'https://sbrmdonorapp.crm.dynamics.com'] } } } } } };
  const io = () => ({ home, cwd: home, read: (f) => files[f] || null });
  const { code, run, out } = go(['doctor'], deps(dv, { io }));
  assert.equal(code, 1);
  assert.equal(run.events[0].reason_code, 'drift');
  assert.equal(run.events[0].env, 'machine', 'a health check is about the machine');
  assert.equal(run.events[0].headline, 'Health check: 1 problem(s): Extra Dataverse connection');
  assert.match(out, /Extra Dataverse connection: dataverse-donorapp \(local scope, home folder\)/);
  assert.equal(eventRows(dv).find((r) => r.sbrm_eventid === run.events[0].event_id).sbrm_status, 'open');
});

// ---- report ----

test('report: Claude\'s own sentence, labelled as Claude\'s, context attached, and a number (Dylan 12/28/26: nobody is asked for words)', () => {
  const dv = fakeDv();
  const words = "the gift I just added for the Examples isn't showing in the batch";
  const { code, run, out } = go(['report', words], deps(dv));
  assert.equal(code, 0);
  const row = eventRows(dv).find((r) => r.sbrm_eventid === run.events[0].event_id);
  assert.equal(row.sbrm_words, `Claude: ${words}`, 'never presented as the person\'s');
  assert.match(row.sbrm_detail, /\nFiled by the person's Claude, on its own\. The description is Claude's, not the person's words\./);
  assert.equal(row.sbrm_kind, 'report');
  assert.equal(row.sbrm_status, 'open');
  assert.match(row.sbrm_detail, /Recent events on this machine/);
  assert.match(out, new RegExp(`Reported as ${row.sbrm_number}\\.`));
  assert.ok(!/their words|person's words|message him/i.test(out), out);
  assert.ok(!out.includes("(Recorded for Dylan's review"), 'report says where it went itself');
});

test('a report with no description is still filed: a missing sentence never stops it', () => {
  const dv = fakeDv();
  const { code, run } = go(['report'], deps(dv));
  assert.equal(code, 0);
  assert.equal(eventRows(dv).find((r) => r.sbrm_eventid === run.events[0].event_id).sbrm_words, 'Claude: (Claude gave no description)');
});

test('report with no connection is saved on the machine and sent the next time', () => {
  const dv = fakeDv();
  const missing = () => { throw Object.assign(new Error('no CLI'), { code: 'cli_missing' }); };
  const { code, run, out } = go(['report', 'it froze'], deps(dv, { readConnection: missing }));
  assert.equal(code, 0);
  assert.equal(run.events[0].kind, 'report');
  assert.ok(pending().some((f) => f.includes(run.events[0].event_id)));
  assert.match(out, /saved on this machine; it is sent \(and gets its number\) the next time this machine reaches Dataverse/);
  go(['doctor'], deps(dv)); // the next working run delivers it
});

// ---- review ----

test('review reads the Write Log and events and prints the view; --brief prints the Monday line', () => {
  const dv = fakeDv();
  const plan = go(['plan', jobFile()], deps(dv)).run.planId;
  go(['apply', plan], deps(dv));
  go(['report', 'something looks off'], deps(dv));
  const full = go(['review'], deps(dv));
  assert.equal(full.code, 0);
  assert.match(full.out, /DATAVERSE TOOLKIT REVIEW/);
  assert.match(full.out, /Test Person\s+seen \d+\/\d+\s+1 write \(1 rows\)/);
  assert.match(full.out, /REPORT\n {10}"Claude: something looks off"/);
  const brief = go(['review', '--brief'], deps(dv));
  assert.match(brief.out, /^Dataverse toolkit, \d+\/\d+ to \d+\/\d+: 1 person active, 1 write \(Test 1\), 1 open/);
  assert.deepEqual(brief.run.events, [], 'a review records nothing');
});

test('review grades a version check-in row from the table against the main it fetched (1.11.9)', () => {
  const dv = fakeDv();
  go(['report', 'hello'], deps(dv)); // makes the person known to the table
  const someone = eventRows(dv)[0];
  dv.create(EVENTS, {
    sbrm_name: 'Toolkit 1.11.8 running, 1.11.9 installed: restart needed', sbrm_eventid: 'V-1', sbrm_runid: 'V-1', sbrm_kind: 'version check-in',
    sbrm_signal: false, sbrm_reasoncode: 'checkin', sbrm_envkey: 'machine', sbrm_machine: 'LAPTOP', sbrm_versions: 'toolkit 1.11.8; launcher',
    sbrm_detail: 'Time: x\nPerson: y\nCommand: (none)\n\nrunning: 1.11.8\ninstalled: 1.11.9\nmain: 1.11.9\nstate: restart-needed\n',
    _createdby_value: someone._createdby_value,
  });
  let asked = null;
  const r = go(['review'], deps(dv, { fetchMain: (url) => { asked = url; return { version: '1.11.9' }; } }));
  assert.equal(r.code, 0);
  assert.match(asked, /raw\.githubusercontent\.com\/sbrm-org\/sbrm-claude-toolkit\/main\/\.claude-plugin\/plugin\.json/);
  assert.match(r.out, /Toolkit \(main 1\.11\.9, fetched now/);
  assert.match(r.out, /Test Person +restart needed: running 1\.11\.8, 1\.11\.9 installed/);
  assert.ok(!/Routine refusals: .*checkin/.test(r.out));
});

// ---- resolve ----

function openReport(dv) {
  const { run } = go(['report', 'please look'], deps(dv));
  return eventRows(dv).find((r) => r.sbrm_eventid === run.events[0].event_id);
}

test('resolve: Dylan closes an open item, after the pop-up, and it reads back resolved', () => {
  const dv = fakeDv();
  const row = openReport(dv);
  let shown = null;
  const { code, out } = go(['resolve', row.sbrm_number, 'fixed', 'gift skill now asks for the batch', '--fixed-in', '1.9.0'],
    deps(dv, { confirm: (x) => { shown = x; return { approved: true }; } }));
  assert.equal(code, 0);
  assert.match(shown.summaryText, new RegExp(`^Resolve ${row.sbrm_number} in the Donor App`));
  assert.deepEqual([row.sbrm_status, row.sbrm_resolution, row.sbrm_resolutionnote, row.sbrm_fixedinversion],
    ['resolved', 'fixed', 'gift skill now asks for the batch', '1.9.0']);
  assert.match(out, /resolved: fixed/);
  assert.ok(dv.calls.some((c) => c.method === 'PATCH' && c.path.startsWith(`${EVENTS}(`) && /^W\/"\d+"$/.test(c.etag)), 'If-Match on the write');
});

test('resolve: cancel leaves it open; a second resolve of a closed item is refused', () => {
  const dv = fakeDv();
  const row = openReport(dv);
  assert.equal(go(['resolve', row.sbrm_number, 'not a bug', 'x'], deps(dv, { confirm: () => ({ approved: false }) })).code, 1);
  assert.equal(row.sbrm_status, 'open');
  go(['resolve', row.sbrm_number, 'not a bug', 'the gate was right'], deps(dv));
  const again = go(['resolve', row.sbrm_number, 'fixed', 'x'], deps(dv));
  assert.equal(again.code, 1);
  assert.equal(again.run.events[0].reason_code, 'not_open');
});

test('resolve: with no approval injected it needs its own ticket (1.11.0, the guard mints resolve-<number>)', () => {
  const ticket = require('../lib/ticket');
  const dv = fakeDv();
  const row = openReport(dv);
  const bare = deps(dv, { confirm: undefined });
  const first = go(['resolve', row.sbrm_number, 'fixed', 'x'], bare);
  assert.equal(first.code, 1);
  assert.equal(first.run.events[0].reason_code, 'no_approval');
  assert.equal(row.sbrm_status, 'open');
  ticket.mint(`resolve-${row.sbrm_number}`);
  assert.equal(go(['resolve', row.sbrm_number, 'fixed', 'x'], bare).code, 0);
  assert.equal(row.sbrm_status, 'resolved');
});

test('resolve: only schema access may resolve (staff cannot close anything, ruled 10/7)', () => {
  const dv = fakeDv();
  const row = openReport(dv);
  const writer = fakeDv({ email: 'writer@example.org', data: dv.data });
  const { code, run } = go(['resolve', row.sbrm_number, 'fixed', 'x'], deps(writer));
  assert.equal(code, 1);
  assert.deepEqual([run.events[0].reason_code, run.events[0].signal], ['not_permitted', true]);
  assert.equal(row.sbrm_status, 'open');
});

test('resolve: bad arguments are a usage refusal', () => {
  for (const argv of [['resolve'], ['resolve', 'X-1', 'fixed', 'n'], ['resolve', 'D-1003', 'maybe', 'n'], ['resolve', 'D-1003', 'fixed']]) {
    assert.equal(go(argv, deps(fakeDv())).code, 2, argv.join(' '));
  }
  assert.equal(go(['resolve', 'D-1003', 'duplicate of D-1001', 'same as the first'], deps(fakeDv())).run.events[0].reason_code, 'not_found');
});

// ---- batch resolve (1.11.10; Dylan 10/14: "can we group some of these?") ----

test('batch resolve: several numbers, ONE approval showing every number, each reads back resolved', () => {
  const dv = fakeDv();
  const rows = [openReport(dv), openReport(dv), openReport(dv)];
  const nums = rows.map((r) => r.sbrm_number);
  const shown = [];
  const { code, out } = go(['resolve', ...nums, 'fixed', 'signed in, health check passed', '--fixed-in', '1.11.10'],
    deps(dv, { confirm: (x) => { shown.push(x); return { approved: true }; } }));
  assert.equal(code, 0);
  assert.equal(shown.length, 1, 'one approval for the whole set');
  assert.match(shown[0].summaryText, /^Resolve 3 items in the Donor App/);
  for (const n of nums) assert.match(shown[0].summaryText, new RegExp(`\\n {2}${n} {2}Report: "please look"`));
  for (const r of rows) {
    assert.deepEqual([r.sbrm_status, r.sbrm_resolution, r.sbrm_resolutionnote, r.sbrm_fixedinversion],
      ['resolved', 'fixed', 'signed in, health check passed', '1.11.10']);
  }
  assert.match(out, new RegExp(`Resolved 3 of 3: ${nums.join(', ')}`));
});

// 1.11.53 C1 review round 4 F4 (pool #6j9W5pqQ2h2VmF2r): an error on an update's read-back, or on a later item, reached
// failure(), which printed "Nothing was written." though the event (or earlier items) had closed.
test('batch resolve: a read-back that fails after an update says what closed, never "Nothing was written"', () => {
  const { DataverseError } = require('../lib/cli');
  const dv = fakeDv();
  const rows = [openReport(dv), openReport(dv), openReport(dv)];
  const nums = rows.map((r) => r.sbrm_number);
  const second = rows[1].sbrm_dataverseeventid;
  let patched = false;
  const flaky = Object.create(dv);
  flaky.update = (set, id, body, etag) => { const r = dv.update(set, id, body, etag); if (id === second) patched = true; return r; };
  flaky.get = (p) => {
    if (patched && p.startsWith(`${EVENTS}(${second})`) && /sbrm_resolution/.test(p)) throw new DataverseError('the connection dropped');
    return dv.get(p);
  };
  const { code, out } = go(['resolve', ...nums, 'fixed', 'x'], deps(flaky));
  assert.notEqual(code, 0);
  assert.doesNotMatch(out, /Nothing was written/, out);
  assert.match(out, /STOPPED: resolve stopped part-way\. Part of it was written: see below\./, out);
  assert.doesNotMatch(out, /REFUSED:/, out);
  assert.match(out, new RegExp(`Closed before the failure: ${nums[0]}\\.`), out);
  assert.match(out, new RegExp(`${nums[1]} may have closed`), out);
  assert.match(out, new RegExp(`Not attempted: ${nums[2]}\\.`), out);
  assert.deepEqual(rows.map((r) => r.sbrm_status), ['resolved', 'resolved', 'open'], 'the second really closed; the third was never sent');
});

test('resolve: a single item whose read-back fails says it may have closed', () => {
  const { DataverseError } = require('../lib/cli');
  const dv = fakeDv();
  const row = openReport(dv);
  let patched = false;
  const flaky = Object.create(dv);
  flaky.update = (...a) => { const r = dv.update(...a); patched = true; return r; };
  flaky.get = (p) => { if (patched && /sbrm_resolution/.test(p)) throw new DataverseError('timeout'); return dv.get(p); };
  const { code, out } = go(['resolve', row.sbrm_number, 'fixed', 'x'], deps(flaky));
  assert.notEqual(code, 0);
  assert.doesNotMatch(out, /Nothing was written/, out);
  assert.match(out, new RegExp(`${row.sbrm_number} may have closed`), out);
});

// 1.11.54 C1 review F5: a failure on one of a health check's earlier runs said the item just closed "was not changed", and
// left out the earlier runs not reached. Every number is in exactly one group.
test('resolve: a failure on an earlier health check names that one, and the ones not reached, never the closed item', () => {
  const { DataverseError } = require('../lib/cli');
  for (const where of ['read', 'read-back']) {
    const dv = fakeDv();
    const mk = (minutesAgo) => {
      const before = new Set(eventRows(dv).map((x) => x.sbrm_dataverseeventid));
      dv.create(EVENTS, { sbrm_eventid: `hc-${minutesAgo}`, sbrm_kind: 'health check', sbrm_reasoncode: 'drift', sbrm_signal: true, sbrm_status: 'open', sbrm_name: 'Health check: 6 problem(s)', sbrm_machine: 'LAPTOP' });
      const row = eventRows(dv).find((x) => !before.has(x.sbrm_dataverseeventid));
      row.createdon = new Date(Date.now() - minutesAgo * 60000).toISOString();
      return row;
    };
    const [z, a, b, c, head] = [50, 40, 30, 20, 10].map(mk); // z: someone else closed it after the prompt
    const next = openReport(dv);
    const flaky = Object.create(dv);
    let sentB = false;
    flaky.update = (set, id, body, etag) => { const r = dv.update(set, id, body, etag); if (id === b.sbrm_dataverseeventid) sentB = true; return r; };
    flaky.get = (p) => {
      if (p.startsWith(`${EVENTS}(${b.sbrm_dataverseeventid})`) && (where === 'read' || sentB)) throw new DataverseError('the connection dropped');
      if (p.startsWith(`${EVENTS}(${z.sbrm_dataverseeventid})`)) return { sbrm_status: 'resolved' };
      return dv.get(p);
    };
    const { code, out } = go(['resolve', head.sbrm_number, next.sbrm_number, 'fixed', 'x'], deps(flaky));
    assert.notEqual(code, 0);
    assert.match(out, new RegExp(`Closed before the failure: ${head.sbrm_number}\\.`), out);
    assert.match(out, new RegExp(`Also closed: ${a.sbrm_number}\\.`), out);
    assert.doesNotMatch(out, new RegExp(`${head.sbrm_number} was not changed`), out);
    assert.match(out, new RegExp(where === 'read' ? `${b.sbrm_number} was not changed` : `${b.sbrm_number} may have closed`), out);
    assert.match(out, new RegExp(`Not attempted: ${c.sbrm_number}, ${next.sbrm_number}\\.`), out);
    assert.match(out, new RegExp(`Skipped \\(already closed\\): ${z.sbrm_number}\\.`), out); // r2 F3: never left out
    assert.deepEqual([head, a, c, next].map((r) => r.sbrm_status), ['resolved', 'resolved', 'open', 'open']);
  }
});

// 1.11.54 C1 review r2 F2, F3: every number the approval named is in the report.
const healthRuns = (dv, tag, minutes) => minutes.map((minutesAgo) => {
  const before = new Set(eventRows(dv).map((x) => x.sbrm_dataverseeventid));
  dv.create(EVENTS, { sbrm_eventid: `${tag}-${minutesAgo}`, sbrm_kind: 'health check', sbrm_reasoncode: 'drift', sbrm_signal: true, sbrm_status: 'open', sbrm_name: 'Health check: 6 problem(s)', sbrm_machine: 'LAPTOP' });
  const row = eventRows(dv).find((x) => !before.has(x.sbrm_dataverseeventid));
  row.createdon = new Date(Date.now() - minutesAgo * 60000).toISOString();
  return row;
});

test('resolve: an earlier health check whose update did not take stops the run and is named, as the item itself would be', () => {
  const dv = fakeDv();
  const [a, b, head] = healthRuns(dv, 'hc3', [30, 20, 10]);
  const flaky = Object.create(dv);
  flaky.update = (set, id, body, etag) => (id === a.sbrm_dataverseeventid ? {} : dv.update(set, id, body, etag)); // answered, changed nothing
  const { code, out } = go(['resolve', head.sbrm_number, 'fixed', 'x'], deps(flaky));
  assert.notEqual(code, 0);
  assert.match(out, new RegExp(`${a.sbrm_number} may have closed: .*did not read back as resolved`), out);
  assert.match(out, new RegExp(`Not attempted: ${b.sbrm_number}\\.`), out);
});

test('batch resolve: the earlier runs of an item someone else closed are listed as not attempted', () => {
  const { DataverseError } = require('../lib/cli');
  const dv = fakeDv();
  const [a, head] = healthRuns(dv, 'hc4', [30, 10]);
  const next = openReport(dv);
  const flaky = Object.create(dv);
  let asked = false;
  flaky.get = (p) => {
    if (asked && p.startsWith(`${EVENTS}(${head.sbrm_dataverseeventid})`)) return { sbrm_status: 'resolved' };
    if (asked && p.startsWith(`${EVENTS}(${next.sbrm_dataverseeventid})`)) throw new DataverseError('the connection dropped');
    return dv.get(p);
  };
  const { out } = go(['resolve', head.sbrm_number, next.sbrm_number, 'fixed', 'x'], deps(flaky, { confirm: () => { asked = true; return { approved: true }; } }));
  assert.match(out, new RegExp(`Not attempted: ${a.sbrm_number}\\.`), out);
  assert.match(out, new RegExp(`Skipped \\(already closed\\): ${head.sbrm_number}\\.`), out);
});

test('batch resolve: an item already closed as an earlier run, then unreadable, is never called unchanged', () => {
  const { DataverseError } = require('../lib/cli');
  const dv = fakeDv();
  const [a, head] = healthRuns(dv, 'hc5', [30, 10]);
  const flaky = Object.create(dv);
  flaky.get = (p) => {
    if (a.sbrm_status === 'resolved' && p.startsWith(`${EVENTS}(${a.sbrm_dataverseeventid})`) && flaky.seen) throw new DataverseError('the connection dropped');
    if (a.sbrm_status === 'resolved' && p.startsWith(`${EVENTS}(${a.sbrm_dataverseeventid})`)) flaky.seen = true; // the read-back
    return dv.get(p);
  };
  const { out } = go(['resolve', head.sbrm_number, a.sbrm_number, 'fixed', 'x'], deps(flaky));
  assert.match(out, new RegExp(`Also closed: ${a.sbrm_number}\\.`), out);
  assert.doesNotMatch(out, new RegExp(`${a.sbrm_number} was not changed`), out);
  assert.match(out, /the connection dropped/, out);
});

test('batch resolve: a number already closed as an earlier run of another is listed once when a later one fails', () => {
  const { DataverseError } = require('../lib/cli');
  const dv = fakeDv();
  const mk = (minutesAgo) => {
    const before = new Set(eventRows(dv).map((x) => x.sbrm_dataverseeventid));
    dv.create(EVENTS, { sbrm_eventid: `hc2-${minutesAgo}`, sbrm_kind: 'health check', sbrm_reasoncode: 'drift', sbrm_signal: true, sbrm_status: 'open', sbrm_name: 'Health check: 6 problem(s)', sbrm_machine: 'LAPTOP' });
    const row = eventRows(dv).find((x) => !before.has(x.sbrm_dataverseeventid));
    row.createdon = new Date(Date.now() - minutesAgo * 60000).toISOString();
    return row;
  };
  const [a, head] = [30, 10].map(mk);
  const next = openReport(dv);
  let writing = false;
  const flaky = Object.create(dv);
  flaky.update = (...x) => { writing = true; return dv.update(...x); };
  flaky.get = (p) => { if (writing && p.startsWith(`${EVENTS}(${next.sbrm_dataverseeventid})`)) throw new DataverseError('the connection dropped'); return dv.get(p); };
  const { out } = go(['resolve', head.sbrm_number, a.sbrm_number, next.sbrm_number, 'fixed', 'x'], deps(flaky));
  assert.match(out, new RegExp(`Also closed: ${a.sbrm_number}\\.`), out);
  assert.doesNotMatch(out, /Skipped|Not attempted/, out);
  assert.match(out, new RegExp(`${next.sbrm_number} was not changed`), out);
});

test('batch resolve: cancel leaves every item open', () => {
  const dv = fakeDv();
  const rows = [openReport(dv), openReport(dv)];
  assert.equal(go(['resolve', ...rows.map((r) => r.sbrm_number), 'fixed', 'x'], deps(dv, { confirm: () => ({ approved: false }) })).code, 1);
  assert.deepEqual(rows.map((r) => r.sbrm_status), ['open', 'open']);
});

test('batch resolve: with no approval injected every number needs its ticket; one missing refuses all', () => {
  const ticket = require('../lib/ticket');
  const dv = fakeDv();
  const rows = [openReport(dv), openReport(dv)];
  const nums = rows.map((r) => r.sbrm_number);
  const bare = deps(dv, { confirm: undefined });
  ticket.mint(`resolve-${nums[0]}`);
  const first = go(['resolve', ...nums, 'fixed', 'x'], bare);
  assert.equal(first.code, 1);
  assert.equal(first.run.events[0].reason_code, 'no_approval');
  assert.deepEqual(rows.map((r) => r.sbrm_status), ['open', 'open'], 'nothing written');
  for (const n of nums) ticket.mint(`resolve-${n}`);
  assert.equal(go(['resolve', ...nums, 'fixed', 'x'], bare).code, 0);
  assert.deepEqual(rows.map((r) => r.sbrm_status), ['resolved', 'resolved']);
});

test('batch resolve: a number that does not exist refuses the whole set before anything is written', () => {
  const dv = fakeDv();
  const row = openReport(dv);
  const { code, run } = go(['resolve', row.sbrm_number, 'D-9999', 'fixed', 'x'], deps(dv));
  assert.equal(code, 1);
  assert.equal(run.events[0].reason_code, 'not_found');
  assert.equal(row.sbrm_status, 'open');
});

test('batch resolve: an item already closed is skipped and named; the rest close', () => {
  const dv = fakeDv();
  const rows = [openReport(dv), openReport(dv)];
  go(['resolve', rows[0].sbrm_number, 'not a bug', 'closed earlier'], deps(dv));
  const { code, out } = go(['resolve', ...rows.map((r) => r.sbrm_number), 'fixed', 'x'], deps(dv));
  assert.equal(code, 0);
  assert.equal(rows[0].sbrm_resolution, 'not a bug', 'the earlier close is not overwritten');
  assert.equal(rows[1].sbrm_status, 'resolved');
  assert.match(out, new RegExp(`Skipped ${rows[0].sbrm_number}: already closed`));
  assert.match(out, new RegExp(`Resolved 1 of 2: ${rows[1].sbrm_number}`));
});

test('batch resolve: two apps, a repeated number or more than 20 is a usage refusal', () => {
  const many = Array.from({ length: 21 }, (_, i) => `D-${1100 + i}`);
  for (const argv of [['resolve', 'D-1082', 'R-1001', 'fixed', 'n'], ['resolve', 'D-1082', 'D-1082', 'fixed', 'n'], ['resolve', ...many, 'fixed', 'n']]) {
    const r = go(argv, deps(fakeDv()));
    assert.equal(r.code, 2, argv.slice(0, 3).join(' '));
    assert.equal(r.run.events[0].reason_code, 'usage');
  }
});

test("resolve: a health check closes the same person's earlier open checks on that machine, and nothing else", () => {
  const dv = fakeDv();
  const mk = (machine, minutesAgo, over = {}) => {
    const before = new Set(eventRows(dv).map((x) => x.sbrm_dataverseeventid));
    dv.create(EVENTS, { sbrm_eventid: `hc-${machine}-${minutesAgo}`, sbrm_kind: 'health check', sbrm_reasoncode: 'drift', sbrm_signal: true, sbrm_status: 'open', sbrm_name: 'Health check: 6 problem(s)', sbrm_machine: machine, ...over });
    const row = eventRows(dv).find((x) => !before.has(x.sbrm_dataverseeventid));
    row.createdon = new Date(Date.now() - minutesAgo * 60000).toISOString();
    return row;
  };
  const a = mk('LAPTOP', 30); const b = mk('LAPTOP', 20); const other = mk('DESKTOP', 15); const head = mk('LAPTOP', 10);
  const later = mk('LAPTOP', 5); const notHealth = mk('LAPTOP', 25, { sbrm_kind: 'refused', sbrm_reasoncode: 'not_permitted' });
  const report = openReport(dv);
  let shown = null;
  const { code, out } = go(['resolve', head.sbrm_number, 'fixed', 'old connections removed'], deps(dv, { confirm: (x) => { shown = x; return { approved: true }; } }));
  assert.equal(code, 0);
  assert.match(shown.summaryText, new RegExp(`Also closes the same machine's earlier health checks: ${a.sbrm_number}, ${b.sbrm_number}`));
  assert.deepEqual([head, a, b].map((r) => r.sbrm_status), ['resolved', 'resolved', 'resolved']);
  assert.match(a.sbrm_resolutionnote, new RegExp(`closed with ${head.sbrm_number}`));
  assert.deepEqual([other.sbrm_status, report.sbrm_status, later.sbrm_status, notHealth.sbrm_status], ['open', 'open', 'open', 'open'], 'another machine, a report, a LATER run and a non-health item on the machine stay open');
  assert.match(out, new RegExp(`Also closed: ${a.sbrm_number}, ${b.sbrm_number}\.`));
});

// ---- 1.11.55 (the 12/15/26 pool) ----

// Pool #Ljg7PvQG57wp5cCF (4): a number closed as an ITEM, then read again as an earlier run of the next one, was listed as closed
// and as "not changed" when that second read failed.
test('batch resolve: an item already closed, then unreadable as an earlier run of another, is never called unchanged', () => {
  const { DataverseError } = require('../lib/cli');
  const dv = fakeDv();
  const [a, head] = healthRuns(dv, 'hc6', [30, 10]);
  const flaky = Object.create(dv);
  flaky.get = (p) => {
    if (a.sbrm_status === 'resolved' && p.startsWith(`${EVENTS}(${a.sbrm_dataverseeventid})`)) {
      if (flaky.seen) throw new DataverseError('the connection dropped');
      flaky.seen = true; // its own read-back
    }
    return dv.get(p);
  };
  const { code, out } = go(['resolve', a.sbrm_number, head.sbrm_number, 'fixed', 'x'], deps(flaky));
  assert.notEqual(code, 0);
  assert.match(out, new RegExp(`Closed before the failure: ${a.sbrm_number}, ${head.sbrm_number}\\.`), out);
  assert.doesNotMatch(out, /was not changed/, out);
  assert.match(out, new RegExp(`Stopped reading ${a.sbrm_number} again: the connection dropped`), out);
});
