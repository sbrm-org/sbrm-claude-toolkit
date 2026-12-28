'use strict';
// The Donor App Dev window (1.11.61, pool #6j25g28HpRPH9Xqr; ruled by Dylan 12/28/26). A toolkit admin says Yes once and,
// for two hours on this computer, ordinary changes to Donor App Dev (env "fedev") run without a prompt each. Never a live app.
//
//   <store>/config/window.json  { v, id, env, host, person, opened, expires, sig }
//   sig = HMAC-SHA256(plan key, "window|" + canonical(every other field))
//
// The folder and the key are guard-protected from every session tool. The file alone approves nothing: for a covered line the
// guard answers "allow" and mints tickets that name the window (lib/ticket.js `w`); the engine then judges the same line again
// (dataverse-write.js windowGate) with the person's access read live. Anything that cannot be judged asks, as without a window.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const store = require('./store');
const { TOOLKIT_SETS } = require('./access');

const ENV = 'fedev'; // the one environment a window can be for; no argument names another
const LENGTH_MS = 2 * 60 * 60 * 1000;
const SKEW_MS = 60 * 1000;
const KEY = 'window-fedev'; // the approval key of the opening itself
const ID = /^W-\d{8}-\d{6}-[0-9a-f]{8}$/;
const STILL_ASKED = 'deletes, merges, security roles and access, a record\'s owner, settings, duplicate rules, buttons, menus, code, shared choices, making a column required or longer, a flow\'s owner or connections, turning a flow on or editing one that is on, large changes, and every other app';

const fileOf = (env) => path.join(store.dir('config', env), 'window.json');
const sign = (rest, env) => crypto.createHmac('sha256', store.planKey(env)).update(`window|${store.canonical(rest)}`).digest('hex');
const sameSig = (a, b) => typeof a === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const at = (iso) => new Date(iso).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }).replace(/\u202f/g, ' ');

function load(env) {
  try { return JSON.parse(fs.readFileSync(fileOf(env), 'utf8')); } catch (e) { return e && e.code === 'ENOENT' ? null : undefined; }
}

// The window open now: { ok: true, win } or { ok: false, why }.
function read({ envs, env, now = Date.now() }) {
  const rec = load(env);
  if (rec === null) return { ok: false, why: 'none is open' };
  const no = (why) => ({ ok: false, why });
  if (!rec || typeof rec !== 'object' || rec.v !== 1 || !ID.test(String(rec.id)) || !rec.person) return no('its file is damaged');
  const { sig, ...rest } = rec;
  if (!sameSig(sig, sign(rest, env))) return no('its file was changed after it was opened');
  if (rec.env !== ENV || !envs || !envs[ENV] || rec.host !== envs[ENV].host) return no('it is not for Donor App Dev as the toolkit knows it');
  const opened = Date.parse(rec.opened);
  const expires = Date.parse(rec.expires);
  if (expires - opened !== LENGTH_MS) return no('its length is not two hours');
  if (!(now >= opened - SKEW_MS)) return no('it starts later than this computer\'s clock');
  if (!(now <= expires)) return no(`it ended at ${at(rec.expires)}`);
  return { ok: true, win: rec };
}

// Written whole (temp file + rename); a new one replaces the old, never adds to it. `opened` is the approval's own time.
function open({ person, host, opened, env }) {
  const start = new Date(opened);
  const stamp = start.toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  const rest = {
    v: 1, id: `W-${stamp}-${crypto.randomBytes(4).toString('hex')}`, env: ENV, host,
    person: { systemuserid: person.systemuserid, email: person.email, fullname: person.fullname },
    opened: start.toISOString(), expires: new Date(start.getTime() + LENGTH_MS).toISOString(),
  };
  const win = { ...rest, sig: sign(rest, env) };
  const file = fileOf(env);
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(win, null, 1), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
  return win;
}

// Close the window named (`id`), or whatever is there when none is named. true = a file was removed.
function close(id, { env } = {}) {
  const rec = load(env);
  if (rec === null || (id && !(rec && rec.id === id))) return false;
  fs.rmSync(fileOf(env), { force: true });
  return true;
}

const some = (x) => (Array.isArray(x) ? x.length > 0 : Boolean(x));

const PART_SETS = new Set(['savedqueries', 'systemforms', 'workflows']);
const SCHEMA_OBJECTS = new Set(['solution', 'table', 'column', 'relationship', 'key', 'option']);

// What in a table change asks although it takes no admin access (review round 6): a required column stops saves that worked,
// a longer one never gets shorter again, and nobody can tell whether a shared choice holds someone's unpublished edits.
function whyNotSchema(p) {
  if (p.admin_only !== false) return 'it takes admin access';
  if (!Array.isArray(p.steps) || !p.publish || !Array.isArray(p.publish.optionsets)) return 'what it changes cannot be read';
  if (p.publish.optionsets.length) return 'it changes a shared choice';
  for (const s of p.steps) {
    if (!s || !SCHEMA_OBJECTS.has(s.object)) return 'it changes something the window does not know';
    const b = s.body || {};
    const sent = s.action === 'create' ? [b, b.Lookup || {}].map((x) => (x.RequiredLevel || {}).Value) : [(s.fields || {}).RequiredLevel];
    if (sent.includes('ApplicationRequired')) return 'it makes a column required';
    if (s.action === 'update' && 'MaxLength' in (s.fields || {})) return 'it makes a column longer, which cannot be taken back';
  }
  return null;
}

// Why this plan still asks inside `win`, or null when the window covers it. Judged twice: from the SIGNED plan before the first
// write (the caller checks the signature), and from what the change is NOW, worked out again by the apply just before it writes.
// An allow-list: a kind, a mode or a shape not named here asks.
function whyNot(plan, { win, envs }) {
  const p = plan || {};
  const e = (envs || {})[ENV] || {};
  if (p.env !== ENV || p.host !== e.host || p.app !== e.name || win.host !== e.host) return 'it is not a Donor App Dev change';
  if (!p.identity || !win.person || p.identity.systemuserid !== win.person.systemuserid) return 'another person made the plan';
  const s = p.severity;
  const lists = ['lasting', 'irreversible', 'ends', 'gives', 'notes'];
  if (!s || !Number.isInteger(s.count) || !Number.isInteger(s.warn_rows) || lists.some((k) => !Array.isArray(s[k]))) return 'how serious it is cannot be read';
  if (s.large || s.count > s.warn_rows) return 'it is a large change';
  if (some(s.irreversible)) return 'it cannot be fully undone';
  if (some(s.ends) || some(s.gives)) return 'it changes who has access';
  if (some(s.notes) || s.unproven) return 'it carries a note to read first';
  if (p.kind === 'rows') {
    if (!['create', 'update'].includes(p.mode)) return `it is a record ${p.mode}`;
    if (typeof p.table !== 'string' || TOOLKIT_SETS.has(p.table)) return 'it touches the toolkit\'s own tables';
    if (!Array.isArray(p.rows)) return 'what it changes cannot be read';
    if (p.rows.some((r) => some(r.warnings))) return 'it carries a warning to read first';
    return p.rows.some((r) => Object.keys(r.body || {}).some((k) => /^_?ownerid/i.test(k))) ? 'it changes who owns a record' : null;
  }
  if (p.kind === 'component') {
    const f = p.facts;
    if (!['create', 'update', 'off'].includes(p.mode)) return `it is an app part "${p.mode}"`;
    if (p.need !== 'develop' || !f || typeof f !== 'object') return 'it takes admin access';
    if (p.act_as) return 'it is sent as the Flow Writer';
    const set = (p.component || {}).set;
    if (!PART_SETS.has(set)) return 'it is not a view, a form or a flow';
    if (!Array.isArray(f.sections) || !Array.isArray(f.sensitive)) return 'what it changes cannot be read';
    if (some(f.toolkit) || some(f.connections_added) || (set === 'workflows' && f.sections.includes('connections'))) return 'it touches the toolkit\'s own tables or a connection';
    if (p.mode === 'update' && set === 'workflows' && (f.live_on !== false || f.state !== 0)) return 'it edits a flow that is on, or whose state is not known';
    if (set === 'systemforms' && f.sections.includes('events')) return 'it changes a form\'s scripts';
    return f.sensitive.length ? `it ${f.sensitive[0]}` : null;
  }
  if (p.kind === 'schema') return whyNotSchema(p);
  return `it is a "${p.kind}" change`;
}

// The same for every plan of one line together: one that is not covered makes the whole line ask, and so does a line whose
// plans add up to a large change.
function whyLineAsks(plans, ctx) {
  if (!plans.length) return 'there is no plan';
  for (const p of plans) { const why = whyNot(p, ctx); if (why) return why; }
  const total = plans.reduce((n, p) => n + p.severity.count, 0);
  return total > Math.min(...plans.map((p) => p.severity.warn_rows)) ? 'together it is a large change' : null;
}

module.exports = { ENV, KEY, ID, LENGTH_MS, STILL_ASKED, at, read, open, close, whyNot, whyLineAsks };
