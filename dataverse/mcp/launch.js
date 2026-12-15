#!/usr/bin/env node
'use strict';
// The toolkit's READ connections (DESIGN.md §5, "the toolkit ships the CONNECTION, never the
// PERMISSION"): one MCP server per app, started by the plugin as `node launch.js <env>`.
//
// It finds the Dataverse CLI on THIS machine (PATH, npm prefix, nvm; never a hard-coded path, the
// failure an nvm-versioned path showed on a staff machine, F13) and hands the MCP session to the CLI's own
// `mcp <url>` server through mcp/proxy.js (one request at a time; 1.11.10, before that stdio straight through). What a person can read is decided by their Dataverse
// security role; the guard keeps every MCP tool to the known reads.
//
// It fails FAST, with the reason, instead of hanging:
//   - the CLI is missing, or ThreatLocker blocks it;
//   - nobody is signed in on this machine (10/7, setup gap 1): with no profile the CLI's server would try
//     to authenticate interactively over the MCP pipe, where nobody can answer. Profiles are UNIVERSAL
//     (one sign-in serves every app; F&E Dev answered on Dylan's donor-app profile), so the check is
//     "any profile", read from `dataverse auth list` (a fresh machine: "No authentication
//     profiles found.").

const path = require('path');
const fs = require('fs');
const { spawn, spawnSync } = require('child_process');
const { resolveCli, launchError } = require('../engine/lib/cli');

// True when `auth list` output shows at least one profile row ("[1] ...").
function hasProfile(text) {
  const t = String(text || '');
  if (/No authentication profiles/i.test(t)) return false;
  return /^\s*\[\d+\]/m.test(t);
}

// The sign-in check, tried up to three times (pool #6j9Rj68Jxw27X5cr, 12/14/26): the staff Macs logged 14 "nobody is
// signed in" events while signed in (a signed-in check-in followed each within 2 minutes), because ANY answer without a
// profile row, an empty or error one from one of five CLIs started together, read as "nobody". Not a profile row = try
// again 2 s later; still not = { none } only when the CLI itself said "No authentication profiles", otherwise its first
// line goes back as `said` so the event names the real cause. A spawn error is not retried: each try may take its 30 s
// timeout, past the wait Claude Code gives a connection.
const SIGN_IN_TRIES = 3;
const SIGN_IN_RETRY_MS = 2000;
// A retry that worked returns `retried` (what the FIRST try said), so the launcher can leave a trace of a misread it
// recovered from: without it the cause could never be named (advisor 12/14).
const firstLine = (text) => (String(text).split(/\r?\n/).find((l) => l.trim()) || '(nothing)').trim().slice(0, 200);
function checkSignIn(run, sleep) {
  let first = null;
  let last = null;
  for (let i = 0; i < SIGN_IN_TRIES; i++) {
    if (i) sleep(SIGN_IN_RETRY_MS);
    const r = run();
    if (r.error) return { ok: false, none: false, error: r.error, said: r.error.message };
    const text = `${r.stdout || ''}\n${r.stderr || ''}`;
    if (hasProfile(text)) return first === null ? { ok: true } : { ok: true, retried: firstLine(first) };
    if (first === null) first = text;
    last = text;
  }
  if (/No authentication profiles/i.test(last)) return { ok: false, none: true, said: 'No authentication profiles found.' };
  return { ok: false, none: false, said: firstLine(last) };
}

// One quiet event (not an open item) per app per day when the sign-in list was read only on a second try.
function recordRetry(envKey, name, said) {
  try {
    const note = require('../engine/lib/note');
    const now = new Date();
    const app = envKey || 'unknown';
    const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const claims = require('../engine/lib/store').dir(path.join('events', 'mcp_retry_claims'));
    try { fs.closeSync(fs.openSync(path.join(claims, `${app}-${day}`), 'wx')); } catch { return; }
    for (const n of fs.readdirSync(claims)) if (!n.endsWith(`-${day}`)) fs.rmSync(path.join(claims, n), { force: true });
    note.note({
      id: note.newId('M', now), time: now, kind: 'read connection retried', code: 'mcp_retried', signal: false, by: 'launcher',
      headline: `The ${name || app} read connection read the sign-in list on a second try; the first said: ${said}`,
      detail: [`App: ${name || app} (${app})`, `What the first try said: ${said}`, '', 'Pool #6j9Rj68Jxw27X5cr: the evidence for the "nobody is signed in" misreads. Later retries today on this machine are not recorded again.'].join('\n'),
      extra: { app },
    });
  } catch { /* best effort */ }
}
const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

// 1.11.6 (DESIGN.md §11, candidate 4): a connection that cannot start leaves an OPEN item for Dylan, once per
// app per machine per day (Claude Code starts every connection at every session start, so without the limit
// one unsigned machine would file one a session). Filed as the machine's (it goes to whichever app this
// machine reaches next, which may not be the one that failed); the app is named in the item. Best effort.
function recordFailure(envKey, name, msg) {
  try {
    const note = require('../engine/lib/note');
    const now = new Date();
    const app = envKey || 'unknown';
    if (note.history({ tailBytes: 512 * 1024 }).some((x) => x.reason_code === 'mcp_failed' && x.app === app && note.sameDay(x.time, now))) return;
    // Next release: the history check alone races, since Claude Code starts all five connections at once (and
    // retries them) and each read the history before any wrote it (Kayleen 10/13: one start, 15 items). An
    // exclusive claim file per app per local day settles it; claims from earlier days are cleared.
    const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const claims = require('../engine/lib/store').dir(path.join('events', 'mcp_failed_claims'));
    try { fs.closeSync(fs.openSync(path.join(claims, `${app}-${day}`), 'wx')); } catch { return; }
    for (const n of fs.readdirSync(claims)) if (!n.endsWith(`-${day}`)) fs.rmSync(path.join(claims, n), { force: true });
    note.note({
      id: note.newId('M', now), time: now, kind: 'read connection failed', code: 'mcp_failed', signal: true, by: 'launcher',
      headline: `The ${name || app} read connection could not start: ${msg}`,
      detail: [`App: ${name || app} (${app})`, `What it said: ${msg}`, '', 'Later failures today on this machine are not recorded again.'].join('\n'),
      extra: { app },
    });
  } catch { /* the message below still reaches Claude Code */ }
}

function fail(msg, envKey = null, name = null) {
  recordFailure(envKey, name, msg);
  process.stderr.write(`SBRM toolkit Dataverse connection: ${msg}\n`);
  process.exit(1);
}

// An app this machine does not use (engine/lib/apps.js, 1.11.1): a stand-in MCP server that answers the
// handshake with no tools and never starts the CLI, so nothing signs in to that app at all. It still
// connects cleanly, so Claude Code shows no failed server.
function switchedOff(envKey, info) {
  let buf = '';
  const send = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (c) => {
    buf += c;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let m;
      try { m = JSON.parse(line); } catch { continue; }
      if (m.id === undefined || m.id === null) continue; // a notification: nothing to answer
      if (m.method === 'initialize') {
        send({ jsonrpc: '2.0', id: m.id, result: {
          protocolVersion: (m.params && m.params.protocolVersion) || '2024-11-05',
          capabilities: { tools: {} },
          serverInfo: { name: `sbrm-dataverse-${envKey}`, version: 'off' },
          instructions: `The ${info.name} connection is switched off on this machine (not one of the apps chosen in /dataverse-setup). To use it, run /dataverse-setup again.`,
        } });
      } else if (m.method === 'tools/list') send({ jsonrpc: '2.0', id: m.id, result: { tools: [] } });
      else if (m.method === 'ping') send({ jsonrpc: '2.0', id: m.id, result: {} });
      else send({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: `the ${info.name} connection is switched off on this machine` } });
    }
  });
  process.stdin.on('end', () => process.exit(0));
}

// 1.11.9 (DESIGN.md §12c): the version check-in. A CHILD process (mcp/checkin.js) on unreferenced timers,
// 90 s (plus up to 30 s of jitter) after the connection is up and hourly after: the launcher never waits for
// it, reads nothing from it, and cannot be held open, slowed or crashed by it. Not under a test store, and
// not from a dev copy (a plugin not named sbrm-toolkit). Returns whether it was scheduled.
function scheduleCheckin({ app, host }, deps = {}) {
  try {
    const env = deps.env || process.env;
    if (env.SBRM_DV_HOME || env.SBRM_DV_CONFIG) return false;
    const isToolkit = deps.isToolkit || (() => {
      const c = require('../engine/lib/checkin');
      return c.readPlugin(c.defaultRoot(env)).name === c.PLUGIN_NAME;
    });
    if (!isToolkit()) return false;
    let intervalMin = deps.intervalMin;
    if (!intervalMin) { try { intervalMin = require('../engine/lib/checkin').settings(env).checkin_interval_min; } catch { intervalMin = 60; } }
    const sp = deps.spawn || spawn;
    const st = deps.setTimeout || setTimeout;
    const si = deps.setInterval || setInterval;
    const random = deps.random || Math.random;
    const uptime = deps.uptime || (() => process.uptime());
    const fire = (trigger) => {
      try {
        const c = sp(process.execPath, [path.join(__dirname, 'checkin.js'), '--app', app, '--host', host,
          '--uptime-ms', String(Math.round(uptime() * 1000)), '--trigger', trigger], { stdio: 'ignore', windowsHide: true });
        c.on('error', () => {});
        c.unref();
      } catch { /* the next hour tries again */ }
    };
    const t = st(() => {
      fire('start');
      const i = si(() => fire('hourly'), Math.max(5, Number(intervalMin) || 60) * 60 * 1000);
      if (i && i.unref) i.unref();
    }, 90000 + Math.floor(random() * 30000));
    if (t && t.unref) t.unref();
    return true;
  } catch {
    return false;
  }
}

function main(envKey) {
  let envs;
  try {
    envs = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'envs.json'), 'utf8'));
  } catch (e) {
    fail(`cannot read the toolkit's environment list: ${e.message}`);
  }
  const info = envs[envKey];
  if (!envKey || envKey.startsWith('_') || !info) fail(`unknown environment "${envKey}"; one of: ${Object.keys(envs).filter((k) => !k.startsWith('_')).join(', ')}`);
  let use = true;
  try { use = require('../engine/lib/apps').opens(envKey); } catch { use = true; }
  if (!use) { switchedOff(envKey, info); return; }

  let cli;
  try {
    cli = resolveCli();
  } catch (e) {
    fail(`${e.message} Run /dataverse-setup.`, envKey, info.name);
  }

  const signIn = checkSignIn(() => spawnSync(cli.binary, ['auth', 'list'], { encoding: 'utf8', windowsHide: true, timeout: 30000 }), sleepSync);
  if (signIn.error) fail(launchError(cli.binary, signIn.error).message, envKey, info.name);
  if (!signIn.ok && signIn.none) {
    fail(`nobody is signed in to Dataverse on this machine. The person signs in once: dataverse auth create --environment ${info.host}   then restart Claude Code. (/dataverse-setup walks it.)`, envKey, info.name);
  }
  if (!signIn.ok) {
    fail(`could not read this machine's Dataverse sign-in list (it said: ${signIn.said}). Tried three times; the other read connections and the engine's own reads may still work. If it keeps happening, run /dataverse-setup.`, envKey, info.name);
  }
  if (signIn.retried) recordRetry(envKey, info.name, signIn.retried);

  // 1.11.10: no longer stdio straight through. mcp/proxy.js sits between Claude Code and the CLI, answers the
  // prompts/resources lists itself and sends the CLI one request at a time (the CLI crashes on overlapping
  // requests, Kayleen's Mac 10/13). stderr still goes straight through.
  const child = spawn(cli.binary, ['mcp', info.host], { stdio: ['pipe', 'pipe', 'inherit'], windowsHide: true });
  child.on('error', (e) => fail(launchError(cli.binary, e).message, envKey, info.name));
  require('./proxy').bridge({
    clientIn: process.stdin,
    clientOut: process.stdout,
    child,
    log: (s) => process.stderr.write(`SBRM toolkit Dataverse connection: ${s}\n`),
  });
  // 'close', not 'exit': the CLI's last answers are read and passed on before the launcher goes.
  child.on('close', (code, signal) => {
    if (signal) process.kill(process.pid, signal);
    else process.stdout.write('', () => process.exit(code === null ? 1 : code));
  });
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
  scheduleCheckin({ app: envKey, host: info.host });
}

if (require.main === module) main(process.argv[2]);

module.exports = { hasProfile, checkSignIn, recordRetry, scheduleCheckin };
