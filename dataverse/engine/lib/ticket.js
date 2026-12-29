'use strict';
// One-time approval tickets (DESIGN.md §10n, ruled 10/8; toolkit 1.11.0). They replace the OS pop-up.
//
// The person approves a write in Claude Code's own permission prompt: the guard (guard/guard.js) answers an
// `apply` with Claude Code's "ask" decision, which the model cannot answer. At that moment the guard MINTS a
// ticket for each plan id on the line; the engine TAKES (checks and uses up) the ticket for its plan before
// it writes. A command disguised past the guard gets no prompt AND no ticket, so the engine refuses it.
//
//   ~/.sbrm-dataverse/config/tickets/<plan id | resolve-D-1003>.json  { key, created, nonce, sig }
//   sig = HMAC-SHA256(plan key, "ticket|<key>|<created>|<nonce>")   (the plan key: lib/store.js planKey)
//
// A ticket the guard minted WITHOUT asking, inside an open Donor App Dev window (lib/window.js, 1.11.61), also names the
// window: `w`. It is signed under its own prefix ("window-ticket|...|<w>"), so the mark cannot be taken off, and the engine
// judges such a line itself before it writes. `window-fedev` is the key of the Yes that opens one; it approves no write.
//
// The config folder and the key are guard-protected from every session tool, so a session can neither read
// the key nor plant a ticket. A ticket lives TTL_MS (long enough for a person to read the prompt); one the
// person declined is never used by its own command and expires. Residual (said to Dylan): a disguised run
// that lands while a real ticket for the same plan is still fresh.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./store');

// Ten minutes (RULED 10/9, Dylan: "Go back to 10 minutes"). A blind review cut it to three on 10/8; in the first
// two days eight approvals came after three minutes (six on 10/9, both people, prompts waiting in another tab),
// each one a re-run and a second Yes. A declined prompt's ticket stays usable the extra minutes only to a run the
// guard lets through, which is the same residual as before. An approval that comes later is refused, and the
// apply is simply run again.
const TTL_MS = 10 * 60 * 1000;
const KEY = /^(?:\d{8}-\d{6}-[0-9a-f]{8}|resolve-[DHRSFE]-\d{4,}|window-fedev)$/;
const WINDOW_KEY = 'window-fedev';
const WINDOW_ID = /^W-\d{8}-\d{6}-[0-9a-f]{8}$/;
const mayName = (key, w) => store.PLAN_ID.test(String(key)) && WINDOW_ID.test(String(w)); // only a plan's ticket names a window

function folder(env) {
  return store.dir(path.join('config', 'tickets'), env);
}

function fileFor(key, env) {
  if (!KEY.test(String(key))) throw new Error(`not an approval key: ${key}`);
  return path.join(folder(env), `${key}.json`);
}

function sign(key, created, nonce, env, w) {
  const text = w === undefined ? `ticket|${key}|${created}|${nonce}` : `window-ticket|${key}|${created}|${nonce}|${w}`;
  return crypto.createHmac('sha256', store.planKey(env)).update(text).digest('hex');
}

// The app a plan belongs to, for filing (null: a resolve, or the plan is gone).
function planEnv(key, env) {
  if (key === WINDOW_KEY) return 'fedev';
  try { return JSON.parse(fs.readFileSync(path.join(store.dir('plans', env), `${key}.json`), 'utf8')).env || null; } catch { return null; }
}

// Drop tickets past their time. A ticket still here was never used: Claude Code asked and the person said No,
// or never answered (an approval given late is used up as `approval_expired` by take()). Each one is counted
// for the review as `approval_unused` (1.11.6, DESIGN.md §11, candidate 5): many would mean the prompts
// confuse people. The rename is the claim, so two sweeps cannot both count one ticket.
function sweep({ env, now = Date.now() } = {}) {
  let names = [];
  try { names = fs.readdirSync(folder(env)); } catch { return; }
  for (const n of names) {
    const f = path.join(folder(env), n);
    try {
      if (now - fs.statSync(f).mtimeMs <= TTL_MS + 60 * 1000) continue;
      if (!n.endsWith('.json')) { fs.rmSync(f, { force: true }); continue; } // a temp or claimed leftover
      const claimed = `${f}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.swept`;
      fs.renameSync(f, claimed);
      let w;
      try { w = JSON.parse(fs.readFileSync(claimed, 'utf8')).w; } catch { /* unread: worded as an ordinary one */ }
      fs.rmSync(claimed, { force: true });
      const key = n.slice(0, -'.json'.length);
      try {
        const note = require('./note');
        const at = new Date(now);
        note.note({
          id: note.newId('A', at), time: at, kind: 'approval not used', code: 'approval_unused', signal: false,
          env: planEnv(key, env) || 'machine', by: 'guard',
          headline: w ? `Plan ${key} was let through inside the Donor App Dev window ${w} and never ran`
            : `Claude Code asked to approve ${key === WINDOW_KEY ? 'opening a Donor App Dev window' : key.startsWith('resolve-') ? `closing ${key.slice('resolve-'.length)}` : `plan ${key}`} and it never ran (declined or not answered)`,
          detail: `Approval key: ${key}`,
        });
      } catch { /* counting is extra; the ticket is gone either way */ }
    } catch { /* gone already, or another sweep claimed it */ }
  }
}

// The guard's half: one ticket per approval key, written whole (temp file + rename).
function mint(key, { env, now = Date.now(), w } = {}) {
  if (w !== undefined && !mayName(key, w)) throw new Error(`not a plan ticket for a window: ${key}`);
  const file = fileFor(key, env);
  const created = new Date(now).toISOString();
  const nonce = crypto.randomBytes(8).toString('hex');
  const t = { key, created, nonce, ...(w === undefined ? {} : { w }), sig: sign(key, created, nonce, env, w) };
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(t), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
  sweep({ env, now });
  return t;
}

// Is there a good, fresh ticket for this key? Reads only. { ok, why }.
function check(key, { env, now = Date.now() } = {}) {
  let file;
  try { file = fileFor(key, env); } catch { return { ok: false, why: 'not a plan id' }; }
  let t;
  try { t = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return { ok: false, why: 'missing' }; }
  const j = judge(key, t, { env, now });
  return j.ok ? { ok: true, file, ...(t.w === undefined ? {} : { w: t.w }) } : j;
}

// One judge for a ticket's text, whether it is being looked at (check) or was just claimed (take).
function judge(key, t, { env, now }) {
  if (!t || t.key !== key || typeof t.sig !== 'string' || typeof t.created !== 'string' || typeof t.nonce !== 'string') return { ok: false, why: 'damaged' };
  if (t.w !== undefined && !mayName(key, t.w)) return { ok: false, why: 'damaged' };
  const want = sign(key, t.created, t.nonce, env, t.w);
  if (t.sig.length !== want.length || !crypto.timingSafeEqual(Buffer.from(t.sig), Buffer.from(want))) return { ok: false, why: 'not signed by this machine' };
  const age = now - Date.parse(t.created);
  // The ticket's own times go back with an expiry (#6hqFhJfV8GRW459J): take() deletes it, so they are the only evidence.
  if (!(age >= -60 * 1000 && age <= TTL_MS)) return { ok: false, why: 'expired', created: t.created, checked: new Date(now).toISOString() };
  return { ok: true };
}

// The engine's half: check, then use it up. The rename is the claim, so two runs cannot both use one ticket.
function take(key, opts = {}) {
  const c = check(key, opts);
  if (!c.ok) {
    // An approval given too late: used up here, so the sweep does not also count it as never used (1.11.6).
    if (c.why === 'expired') { try { fs.rmSync(fileFor(key, opts.env), { force: true }); } catch { /* gone */ } }
    return c;
  }
  const claimed = `${c.file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.used`;
  let t;
  try {
    fs.renameSync(c.file, claimed);
    t = JSON.parse(fs.readFileSync(claimed, 'utf8'));
  } catch { return { ok: false, why: 'already used' }; } finally { fs.rmSync(claimed, { force: true }); }
  // The file claimed is the one judged: another ticket may have replaced the one looked at above (critic, 12/28/26).
  const j = judge(key, t, { env: opts.env, now: opts.now === undefined ? Date.now() : opts.now });
  if (!j.ok) return j;
  // The approval the write connection checks on every write it sends (1.11.10, guard_review/DESIGN.md §2a):
  // the used ticket's own signed fields, so only a ticket the guard minted (or the plan key) can produce one.
  return { ok: true, approval: Object.freeze({ key: t.key, created: t.created, nonce: t.nonce, ...(t.w === undefined ? {} : { w: t.w }), sig: t.sig }) };
}

// Is this an approval take() handed back on this machine? Signature only: freshness was checked when the ticket
// was taken, and a long apply (a merge, a schema run) must not run out part-way.
function verify(approval, { env } = {}) {
  try {
    const a = approval || {};
    if (!KEY.test(String(a.key)) || a.key === WINDOW_KEY || (a.w !== undefined && !mayName(a.key, a.w)) || typeof a.sig !== 'string' || typeof a.created !== 'string' || typeof a.nonce !== 'string') return false;
    const want = sign(a.key, a.created, a.nonce, env, a.w);
    return a.sig.length === want.length && crypto.timingSafeEqual(Buffer.from(a.sig), Buffer.from(want));
  } catch {
    return false;
  }
}

// An approval is waiting on this machine (a fresh ticket exists): the guard keeps screen-driving tools off
// Claude Code's prompt while one is open.
// Judged by each ticket's own signed check (blind review 10/8: the file time could drift from `created`).
function pending({ env, now = Date.now() } = {}) {
  try {
    return fs.readdirSync(folder(env)).filter((n) => n.endsWith('.json'))
      .some((n) => { const c = check(n.slice(0, -'.json'.length), { env, now }); return c.ok && c.w === undefined; }); // a window's ticket has no prompt
  } catch {
    return false;
  }
}

// What the person and the log are told when an apply has no approval.
function refusalText(why, info = {}) {
  if (why === 'expired') {
    const when = info.created && info.checked
      ? ` (ticket made ${info.created}, checked ${info.checked}, ${Math.round((Date.parse(info.checked) - Date.parse(info.created)) / 1000)} s apart)` : '';
    return `the approval expired before the change started (it lasts ten minutes)${when}. Run the command again and approve it when Claude Code asks.`;
  }
  if (why === 'already used') return 'the approval for this change was already used. Run the command again and approve it when Claude Code asks.';
  return `this change was not approved in Claude Code's permission prompt (${why}). Run it as its own command so Claude Code asks, and approve it there.`;
}

module.exports = { mint, check, take, verify, sweep, pending, refusalText, TTL_MS, KEY };
