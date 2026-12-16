'use strict';
// The engine's own per-user store (CONTRACT.md §5): ~/.sbrm-dataverse/{plans,log}.
// SBRM_DV_HOME overrides the root (tests).
//
// The plan hash covers the WHOLE canonical plan (every field except `created` and `hash`),
// not only the bodies. The Python engine hashed bodies alone, so an edited plan that pointed
// the same change at different record ids kept a valid token.

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

// The ACCOUNT's own folder, from the operating system, not the HOME / USERPROFILE environment variables a
// run can override (10/7 re-verify: `USERPROFILE=/tmp/x node <engine> apply` moved plans and the local log
// out of the folder the guard protects; os.userInfo() ignores the override, checked live on Windows).
function accountHome() {
  try { return os.userInfo().homedir || os.homedir(); } catch { return os.homedir(); }
}

function home(env = process.env) {
  return env.SBRM_DV_HOME || path.join(accountHome(), '.sbrm-dataverse');
}

function dir(name, env) {
  const d = path.join(home(env), name);
  fs.mkdirSync(d, { recursive: true });
  return d;
}

// Sorted-key JSON, recursively. Arrays keep their order (row order is part of the plan).
function canonical(v) {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object') {
    return '{' + Object.keys(v).sort().filter((k) => v[k] !== undefined)
      .map((k) => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
  }
  return JSON.stringify(v === undefined ? null : v);
}

// Plans are SIGNED (1.10.1, after the 10/7 third adversarial pass): an HMAC under a key kept in this
// machine's store (config/plan.key), which the guard keeps every session tool from reading or writing.
// Before, the hash was a plain SHA-256 anyone could recompute, so "apply trusts the plan record" rested on
// the guard keeping sessions out of the plans folder alone; now a forged or edited plan also fails the
// signature unless the key itself leaks. `created` is signed too (it was left out, so the 24-hour limit
// could be reset by editing one field).
// Made ONCE, with an exclusive create, so two engine runs starting together agree on one key (the loser of
// the race reads the winner's). A key file that exists but is not a 64-hex key is NOT silently replaced:
// that would void every outstanding plan without a word (final re-verify); the run stops and says so.
function planKey(env) {
  const file = path.join(dir('config', env), 'plan.key');
  if (!fs.existsSync(file)) {
    // Written whole to a temp file, then LINKED into place: the link is atomic and fails if the key exists,
    // so no run ever reads a half-written key and the first one wins.
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, crypto.randomBytes(32).toString('hex'), { encoding: 'utf8', mode: 0o600 });
    try {
      fs.linkSync(tmp, file);
    } catch (e) {
      if (e.code !== 'EEXIST') { fs.rmSync(tmp, { force: true }); throw e; }
    }
    fs.rmSync(tmp, { force: true });
  }
  const k = fs.readFileSync(file, 'utf8').trim();
  if (!/^[0-9a-f]{64}$/.test(k)) {
    throw Object.assign(new Error(`the plan signing key (${file}) is damaged, so no plan can be checked. Ask Dylan; nothing was written.`), { code: 'engine_bug' });
  }
  return Buffer.from(k, 'hex');
}

function planHash(plan, { env } = {}) {
  const { hash, id, ...rest } = plan; // eslint-disable-line no-unused-vars
  return crypto.createHmac('sha256', planKey(env)).update(canonical(rest)).digest('hex');
}

function stamp(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

// Write atomically (temp file + rename) so a half-written plan never exists.
function savePlan(plan, { now = new Date(), env } = {}) {
  // A random nonce inside the hashed plan makes every plan id unique. Without it, the same job
  // planned twice in one second got the SAME id (found 10/6 by the apply tests), and the log is
  // keyed by plan id, so "revert <plan-id>" would have been ambiguous.
  const withNonce = { ...plan, nonce: crypto.randomBytes(8).toString('hex'), created: now.toISOString() };
  const hash = planHash(withNonce, { env });
  const id = `${stamp(now)}-${hash.slice(0, 8)}`;
  const record = { ...withNonce, id, hash };
  const file = path.join(dir('plans', env), `${id}.json`);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(record, null, 2), 'utf8');
  fs.renameSync(tmp, file);
  return { id, file, record };
}

const PLAN_ID = /^\d{8}-\d{6}-[0-9a-f]{8}$/;

function loadPlan(id, { env } = {}) {
  if (!PLAN_ID.test(id)) throw Object.assign(new Error(`not a plan id: ${id}`), { code: 'no_plan' });
  const file = path.join(dir('plans', env), `${id}.json`);
  if (!fs.existsSync(file)) throw Object.assign(new Error(`no plan ${id} (already applied, or never made on this machine)`), { code: 'no_plan' });
  if (isSpent(id, env)) throw Object.assign(new Error(`plan ${id} was already applied on this machine, or its apply was cut off part-way; it is never applied twice. Read what it changed and plan again if anything is still missing. Its file can be deleted by hand: ${file}`), { code: 'no_plan' });
  const record = JSON.parse(fs.readFileSync(file, 'utf8'));
  // Signed: an edit to any field (created included) fails unless the signer's key is used, and the guard
  // keeps sessions away from the key as well as the plans. Compared in constant time.
  const hash = planHash(record, { env });
  const ok = typeof record.hash === 'string' && record.hash.length === hash.length
    && crypto.timingSafeEqual(Buffer.from(record.hash), Buffer.from(hash));
  return { file, record, intact: ok && record.id === id && id.endsWith(hash.slice(0, 8)) };
}

// The age test every apply path runs first. A missing or unreadable `created` counts as too old, never as
// fresh: `now - new Date(undefined)` is NaN and NaN > max is false (duperule review F8, 11/16; every kind 1.11.39).
// A plan dated more than 60 s AHEAD is refused too (pool card #6j3P64WVG8X5pXMr, 1.11.45): a negative age is finite and
// under 24 hours, so it read as fresh. Same tolerance as lib/ticket.js.
const STALE_TEXT = 'this plan is more than 24 hours old, dated in the future, or says nothing about when it was made. Make a new plan.';
const FUTURE_TOLERANCE_MS = 60 * 1000;
function planTooOld(plan, now, maxAgeMs) {
  const age = now - new Date(plan && plan.created);
  return !Number.isFinite(age) || age < -FUTURE_TOLERANCE_MS || age > maxAgeMs;
}

// Removing a plan file AFTER its write must never throw past the entry (1.11.51 C1 review F1, pool #6j7vQgw2p7j4VHJr):
// force silences ENOENT only, so an EACCES/EPERM here threw after a completed write, the caller never got the entry,
// no Write Log row was written and the CLI said "Nothing was written". Returns null, or a note the CLI prints.
// A spent plan leaves a marker, <store>/spent/<plan id>, written BEFORE the plan file is removed (1.11.53 release review
// round 2 F2, pool #6j9VrPHr55mpfJrJ): if the removal fails, loadPlan still refuses that id, so a create applied a second
// time cannot write its records twice. Only for a file in this store's own plans folder (tests pass other paths).
// Markers older than SPENT_KEEP_MS are pruned (a plan expires in 24 hours, so two days covers every applicable plan).
const SPENT_KEEP_MS = 2 * 24 * 3600 * 1000;
function spentDir(env) { return path.join(home(env), 'spent'); }
function markSpent(file, fsMod) {
  const plansDir = path.resolve(path.dirname(file));
  if (path.basename(plansDir) !== 'plans' || path.resolve(path.dirname(plansDir)) !== path.resolve(home())) return;
  markSpentId(path.basename(file, '.json'), fsMod);
}
// True when the id is marked (or is no plan id, so there is nothing to mark).
function markSpentId(id, fsMod = fs) {
  if (!PLAN_ID.test(String(id))) return true;
  let marked = false;
  try {
    const d = spentDir();
    fsMod.mkdirSync(d, { recursive: true });
    fsMod.writeFileSync(path.join(d, id), new Date().toISOString(), 'utf8');
    marked = true;
    const cutoff = Date.now() - SPENT_KEEP_MS;
    for (const f of fsMod.readdirSync(d)) {
      try { if (fsMod.statSync(path.join(d, f)).mtimeMs < cutoff) fsMod.rmSync(path.join(d, f), { force: true }); } catch { /* best effort */ }
    }
  } catch { /* a marker that cannot be written leaves the old behaviour: the warning below still names the file */ }
  return marked;
}
// Only a marker confirmed missing means "not applied" (1.11.55, pool #LJFGChxhxWxWgg98): existsSync answers false for a
// marker it could not look up too, so a plan whose file was never removed could run a second time.
function isSpent(id, env) {
  try { fs.statSync(path.join(spentDir(env), id)); return true; } catch (e) {
    if (e && e.code === 'ENOENT') return false;
    throw Object.assign(new Error(`could not check whether plan ${id} was already applied (${(e && (e.code || e.message)) || 'unknown error'}), so it is not used. Try again in a minute; if it says this again, ask Dylan. Nothing was written.`), { code: 'engine_bug' });
  }
}

function spendPlanFile(file, fsMod = fs) {
  markSpent(file, fsMod);
  try {
    fsMod.rmSync(file, { force: true });
    return null;
  } catch (e) {
    return `the plan file could not be removed (${(e && (e.code || e.message)) || 'unknown error'}): ${file}. This apply has already run (its result is above); delete that file by hand and do not apply it again (plan again if anything is still missing).`;
  }
}

module.exports = { spendPlanFile, markSpentId, home, dir, accountHome, canonical, planHash, planKey, savePlan, loadPlan, PLAN_ID, planTooOld, STALE_TEXT };
