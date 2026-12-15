'use strict';
// events.flush (D-1255 .. D-1482, 10/29/26 review): one event file that fails on its own (too big, malformed) used to stop
// the queue at its place, so every later check-in on that machine waited behind it while the app's other events, sorted
// earlier, still went up. Now a failure is PROBED against the next file: the next one sends = the failure is the file's
// own, so the queue goes on and the file gets a try counted; three such tries park it (kept on the machine, shown by the
// health check). The next one fails too = the app or the connection is down: stop, count nothing (as before).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sbrmdv-flush-'));
process.env.SBRM_DV_HOME = path.join(HOME, 'store');
const events = require('../lib/events');
const store = require('../lib/store');

const pendingDir = () => store.dir(path.join('events', 'pending'));
function reset() {
  for (const d of ['pending', 'parked']) fs.rmSync(path.join(store.dir('events'), d), { recursive: true, force: true });
  fs.rmSync(path.join(store.dir('events'), 'tries.json'), { force: true });
}
// n check-ins, in send order; returns their event ids. One run per test (two runs in the same second sort by a random
// suffix, while real later check-ins come from later runs and sort after).
let RUN = null;
function checkins(n, fresh = false) {
  if (fresh || !RUN) RUN = events.newRun(['test']);
  return Array.from({ length: n }, (_, i) => events.record(RUN, { kind: 'version check-in', headline: `c${i}`, env: 'machine', signal: false }).event_id);
}
// A connection that fails for the named event ids (or for everything).
function conn({ bad = [], all = false } = {}) {
  const got = [];
  return {
    got,
    createEvent(body) {
      if (all || bad.includes(body.sbrm_eventid)) throw new Error(all ? 'connect ECONNREFUSED' : 'The length of the entry exceeds the limit');
      got.push(body.sbrm_eventid);
    },
  };
}
const left = () => fs.readdirSync(pendingDir()).filter((f) => f.endsWith('.json'));

test('a file that fails on its own no longer blocks the check-ins behind it', () => {
  reset();
  const [a, b, c] = checkins(3, true);
  const k = conn({ bad: [a] });
  const r = events.flush(k, 'donorapp');
  assert.deepEqual(k.got, [b, c]);
  assert.equal(r.sent, 2);
  assert.equal(r.error, null);
  assert.deepEqual(r.skipped, [`machine--${a}.json`]);
  assert.deepEqual(left(), [`machine--${a}.json`], 'the failing file stays for a later try');
});

test('three failures of its own park the file: off the queue, kept on the machine, counted for the health check', () => {
  reset();
  const [a] = checkins(2, true);
  for (let i = 0; i < 2; i++) {
    checkins(1);
    events.flush(conn({ bad: [a] }), 'donorapp');
    assert.ok(left().includes(`machine--${a}.json`), `still pending after try ${i + 1}`);
  }
  checkins(1);
  const r = events.flush(conn({ bad: [a] }), 'donorapp');
  assert.deepEqual(r.parked, [`machine--${a}.json`]);
  assert.deepEqual(left(), []);
  assert.equal(events.parkedCount(), 1);
  assert.ok(fs.existsSync(path.join(store.dir('events'), 'parked', `machine--${a}.json`)));
});

test('the app unreachable (every file fails): stops at the first, counts no try, parks nothing', () => {
  reset();
  checkins(3, true);
  for (let i = 0; i < 5; i++) {
    const r = events.flush(conn({ all: true }), 'donorapp');
    assert.equal(r.sent, 0);
    assert.match(r.error, /ECONNREFUSED/);
  }
  assert.equal(left().length, 3);
  assert.equal(events.parkedCount(), 0);
});

test('a lone failing file (nothing behind it to probe with) stops as before and counts no try', () => {
  reset();
  const [a] = checkins(1, true);
  for (let i = 0; i < 4; i++) assert.match(events.flush(conn({ bad: [a] }), 'donorapp').error, /exceeds/);
  assert.deepEqual(left(), [`machine--${a}.json`]);
  assert.equal(events.parkedCount(), 0);
});

// 1.11.27 review F2: two failing files in a row read as the app being down (the probe of the next file failed too), so
// the queue stopped behind them for good. The probe now looks further ahead: any later file that sends shows the
// failures before it are their own; only when every file it tries fails is the app down.
test('two failing files in a row no longer block the queue behind them; each counts a try', () => {
  reset();
  const [a, b, c, d] = checkins(4, true);
  const k = conn({ bad: [a, b] });
  const r = events.flush(k, 'donorapp');
  assert.deepEqual(k.got, [c, d]);
  assert.equal(r.error, null);
  assert.deepEqual(r.skipped, [`machine--${a}.json`, `machine--${b}.json`]);
  assert.deepEqual(left(), [`machine--${a}.json`, `machine--${b}.json`]);
});

test('failing files with nothing sendable behind them stop the queue and count nothing', () => {
  reset();
  const [a, b] = checkins(2, true);
  const r = events.flush(conn({ bad: [a, b] }), 'donorapp');
  assert.match(r.error, /exceeds/);
  assert.equal(r.sent, 0);
  assert.deepEqual(r.skipped, []);
  assert.equal(events.parkedCount(), 0);
});

// Pool #6j9Rj7hJVr5JgFrr: a parked event was never sent again and the health check FAILed "tell Dylan", which nobody
// could act on (Daian: 5 parked by 11/18, 9 from 12/3, one FAIL per health check). Now each parked event is tried ONCE
// more a day after it was set aside, and the health line names what is parked (kind and date).
function parkOne() {
  reset();
  const [a] = checkins(2, true);
  for (let i = 0; i < 3; i++) { checkins(1); events.flush(conn({ bad: [a] }), 'donorapp'); }
  assert.equal(events.parkedCount(), 1);
  return a;
}
const DAY = 24 * 3600 * 1000;

test('a parked event is tried once more a day after it was set aside, and sends when it can', () => {
  const a = parkOne();
  checkins(1);
  const early = events.flush(conn(), 'donorapp', { now: Date.now() + DAY - 60000 });
  assert.equal(events.parkedCount(), 1, 'not before a day');
  assert.deepEqual(early.retried, []);
  checkins(1);
  const c = conn();
  const r = events.flush(c, 'donorapp', { now: Date.now() + DAY + 60000 });
  assert.ok(c.got.includes(a), 'sent on the retry');
  assert.equal(events.parkedCount(), 0);
  assert.deepEqual(events.parkedList(), []);
  assert.deepEqual(r.retried, [`machine--${a}.json`]);
});

test('a retried event that still fails stays parked, marked retried, and is never tried again', () => {
  const a = parkOne();
  const later = Date.now() + DAY + 60000;
  checkins(1);
  events.flush(conn({ bad: [a] }), 'donorapp', { now: later });
  assert.equal(events.parkedCount(), 1);
  assert.equal(events.parkedList()[0].retried, true);
  assert.match(events.parkedList()[0].error, /exceeds the limit/);
  checkins(1);
  const c = conn();
  events.flush(c, 'donorapp', { now: later + 5 * DAY });
  assert.ok(!c.got.includes(a), 'not tried a third time');
  assert.equal(events.parkedCount(), 1);
});

// Advisor review 12/14: moving the parked events back INTO the queue let six or more that still fail read as an outage
// (flush probes PROBE_AHEAD files), so every later check-in waited behind them again (the D-1255 .. D-1482 failure).
// They are retried in place, after the queue, and only in a flush that sent something (the app answered).
test('many parked events that still fail never block the queue behind them', () => {
  reset();
  const run = events.newRun(['test']);
  const bad = Array.from({ length: 8 }, (_, i) => events.record(run, { kind: 'report', headline: `b${i}`, env: 'machine', signal: false }).event_id);
  for (const id of bad) fs.renameSync(path.join(pendingDir(), `machine--${id}.json`), path.join(store.dir(path.join('events', 'parked')), `machine--${id}.json`));
  const [good] = checkins(1, true);
  const c = conn({ bad });
  const r = events.flush(c, 'donorapp', { now: Date.now() + 2 * DAY });
  assert.ok(c.got.includes(good), 'the check-in behind them went up');
  assert.equal(r.error, null);
  assert.deepEqual(left(), []);
  assert.equal(events.parkedCount(), 8);
  assert.ok(events.parkedList().every((p) => p.retried), 'each used its one retry');
});

test('parked events are not retried in a flush that sent nothing (the app may be down)', () => {
  parkOne();
  const r = events.flush(conn({ all: true }), 'donorapp', { now: Date.now() + 2 * DAY });
  assert.deepEqual(r.retried, []);
  assert.equal(events.parkedList()[0].retried, false, 'the retry is not spent on an outage');
});

test('another app\'s parked event is not moved by this app\'s flush', () => {
  reset();
  const run = events.newRun(['test']);
  const e = events.record(run, { kind: 'report', headline: 'x', env: 'hgs', signal: false });
  fs.renameSync(path.join(pendingDir(), `hgs--${e.event_id}.json`), path.join(store.dir(path.join('events', 'parked')), `hgs--${e.event_id}.json`));
  events.record(run, { kind: 'version check-in', headline: 'c', env: 'machine', signal: false }); // this flush sends, so retries run
  const c = conn();
  const r = events.flush(c, 'donorapp', { now: Date.now() + 2 * DAY });
  assert.equal(r.sent, 1);
  assert.ok(!c.got.includes(e.event_id), 'the HGS event is not sent to the Donor App');
  assert.equal(events.parkedCount(), 1);
  assert.equal(events.parkedList()[0].retried, false);
});

test('parkedList names each parked event\'s kind, date and last error', () => {
  parkOne();
  const [p] = events.parkedList();
  assert.equal(p.kind, 'version check-in');
  assert.match(p.time, /^\d{4}-\d{2}-\d{2}T/);
  assert.match(p.error, /exceeds the limit/);
  assert.equal(p.retried, false);
});
