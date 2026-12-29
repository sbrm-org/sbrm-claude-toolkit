'use strict';
// Which apps this machine opens a read connection to (1.11.1, 10/8). The plugin declares all five
// connections; each one that starts runs the Dataverse CLI's own server, which signs in to its app. On the
// first staff Mac that was four sign-in pop-ups at every start, for apps the person does not work in.
//
//   ~/.sbrm-dataverse/config/apps.json   { "apps": ["donorapp", "fedev"], "set": "<when>" }
//
// No file = every app (how Dylan's machine has always run). Set by `dataverse-write.js apps <a,b>` during
// /dataverse-setup. It only narrows READ connections: it grants nothing, and the write path still checks
// each app's Write Access list. The guard keeps the config folder out of a session's direct reach.

const fs = require('fs');
const path = require('path');
const store = require('./store');

function file(env) {
  return path.join(store.dir('config', env), 'apps.json');
}

// The chosen list, or null for "every app".
function read(env) {
  try {
    const j = JSON.parse(fs.readFileSync(file(env), 'utf8'));
    return Array.isArray(j.apps) && j.apps.every((a) => typeof a === 'string') ? j.apps : null;
  } catch {
    return null;
  }
}

function write(apps, env) {
  const f = file(env);
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ apps, set: new Date().toISOString() }, null, 2), 'utf8');
  fs.renameSync(tmp, f);
}

function clear(env) {
  fs.rmSync(file(env), { force: true });
}

function opens(key, env) {
  const a = read(env);
  return !a || a.includes(key);
}

// An OPT-IN app (envs.json `opt_in`, 1.11.62: the Default environment) is one most people have no role in. "Every app"
// never means it: a health check, an undo that names no app, the review and the event queue leave it alone on a
// computer that does not use it, so nobody gets a sign-in, a failure or a stuck event for it. Naming it in a command
// always works. A computer uses it from the first time `apps` lists it or an apply here is logged for it, kept as a mark:
//
//   ~/.sbrm-dataverse/config/opt_in.json   { "apps": ["default"] }
//
// `apps all` keeps the mark. Only a new `apps` list without it takes the mark off, once nothing waits to be sent there.
// A mark, not a scan of the local log: the guard's hook asks this too.
function useFile(env) {
  return path.join(store.dir('config', env), 'opt_in.json');
}

function used(env) {
  try {
    const j = JSON.parse(fs.readFileSync(useFile(env), 'utf8'));
    return Array.isArray(j.apps) ? j.apps.filter((a) => typeof a === 'string') : [];
  } catch {
    return [];
  }
}

function setUsed(apps, env) {
  const f = useFile(env);
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ apps, set: new Date().toISOString() }, null, 2), 'utf8');
  fs.renameSync(tmp, f);
}

function info(key, env = process.env) {
  try {
    const f = path.join(env.SBRM_DV_CONFIG || path.join(__dirname, '..', '..'), 'envs.json');
    return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\ufeff/, ''))[key] || null;
  } catch {
    return null;
  }
}

const optIn = (key, env) => !!(info(key, env) || {}).opt_in;
const inUse = (key, env) => !optIn(key, env) || used(env).includes(key);

// An apply was logged for this app here. Never fails the apply it follows.
function markUsed(key, env) {
  try { if (!inUse(key, env)) setUsed([...used(env), key], env); } catch { /* it can still be listed by hand */ }
}

// What still waits to be sent to this app: events, events set aside for one more try, Write Log rows.
function waiting(key, env) {
  const names = [path.join('events', 'pending'), 'pending'].flatMap((d) => fs.readdirSync(store.dir(d, env)));
  return names.filter((f) => f.startsWith(`${key}--`) && f.endsWith('.json')).length + require('./events').parkedWaiting(key);
}

// A new `apps` list decides the opt-in apps too. One left off it stays in use while anything still waits for it: only
// that app can take its Write Log rows. Returns what to tell the person: { off: [key], kept: [[key, how many wait]] }.
function choose(apps, env) {
  const now = apps.filter((a) => optIn(a, env));
  const left = used(env).filter((a) => !now.includes(a)).map((a) => [a, waiting(a, env)]);
  const kept = left.filter(([, n]) => n);
  setUsed([...now, ...kept.map(([a]) => a)], env);
  write(apps, env);
  return { off: left.filter(([, n]) => !n).map(([a]) => a), kept };
}

// Which app's connection sends an event about `key` (the pending file's name; the event itself keeps the app it is
// about): an opt-in app this computer does not use has nobody to send it, so it goes to whichever app connects next.
const queueFor = (key, env) => (inUse(key, env) ? key : 'machine');

module.exports = { read, write, clear, opens, file, optIn, inUse, used, markUsed, choose, queueFor };
