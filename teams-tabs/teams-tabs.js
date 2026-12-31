#!/usr/bin/env node
'use strict';
// SBRM toolkit: Teams channel tabs through Microsoft Graph, as the signed-in person.
//
//   node teams-tabs.js login start | login finish | logout | whoami
//   node teams-tabs.js teams
//   node teams-tabs.js channels <team>
//   node teams-tabs.js tabs <team> <channel>
//   node teams-tabs.js apps <team>
//   node teams-tabs.js install-app <team> <catalog app id>
//   node teams-tabs.js update-app <team> <catalog app id>      (to the version now in the catalog)
//   node teams-tabs.js add-tab <team> <channel> --wiki shelf:<id>|book:<id>|home [--name "<tab name>"]
//   node teams-tabs.js add-tab <team> <channel> --app <catalog app id> --name "<tab name>" --content-url <url>
//                              [--website-url <url>] [--entity-id <id>]
//   node teams-tabs.js rename-tab <team> <channel> <tab id> "<new name>"
//   node teams-tabs.js remove-tab <team> <channel> <tab id>
//
// <team> and <channel> are an id or the exact display name (case does not matter; two matches are refused).
// Writes (install-app, update-app, add-tab, rename-tab, remove-tab) are asked about on Claude Code's prompt by ask.sh, and
// each one reads back what it changed. A change in an ARCHIVED team or channel is refused before anything is sent: it is
// read-only, and archived channels are not kept up to date (Dylan Gross, 12/31/26). remove-tab prints and saves the tab's settings first, so it can be re-added.
// The sign-in token lives in ~/.sbrm-teams/ (owner-only). Node 18+, nothing to install.

const fs = require('fs');
const os = require('os');
const path = require('path');

const CONFIG = JSON.parse(fs.readFileSync(path.join(__dirname, 'config.json'), 'utf8'));
const GRAPH = 'https://graph.microsoft.com/v1.0';
const HOME = process.env.SBRM_TEAMS_HOME || path.join(os.homedir(), '.sbrm-teams');
const WRITE_VERBS = ['install-app', 'update-app', 'add-tab', 'rename-tab', 'remove-tab'];

class UserError extends Error {}

// ---------- local files ----------

function file(name) { return path.join(HOME, name); }

function readJson(name) {
  try { return JSON.parse(fs.readFileSync(file(name), 'utf8')); } catch { return null; }
}

function writeJson(name, value) {
  fs.mkdirSync(path.dirname(file(name)), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file(name), JSON.stringify(value, null, 2), { mode: 0o600 });
}

// ---------- sign-in ----------

const LOGIN = `https://login.microsoftonline.com/${CONFIG.tenant}/oauth2/v2.0`;

async function form(url, fields) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(fields).toString(),
  });
  return res.json();
}

function signInError(body) {
  const d = String(body.error_description || body.error || 'unknown error').split('\r\n')[0];
  if (/AADSTS50105/.test(d)) {
    return new UserError('Your account is not assigned to the SBRM Teams Tabs app yet. Ask Dylan Gross for access.');
  }
  return new UserError(`Sign-in failed: ${d}`);
}

function saveToken(body) {
  writeJson('token.json', {
    access_token: body.access_token,
    refresh_token: body.refresh_token,
    expires_at: Date.now() + (Number(body.expires_in) || 0) * 1000,
  });
}

async function loginStart() {
  const body = await form(`${LOGIN}/devicecode`, { client_id: CONFIG.client_id, scope: CONFIG.scopes.join(' ') });
  if (!body.device_code) throw signInError(body);
  writeJson('pending.json', {
    device_code: body.device_code,
    interval: body.interval || 5,
    expires_at: Date.now() + body.expires_in * 1000,
  });
  console.log(`Open ${body.verification_uri} and enter the code ${body.user_code}, then sign in with your SBRM work account.`);
  console.log('Then run: login finish');
}

async function loginFinish() {
  const p = readJson('pending.json');
  if (!p) throw new UserError('No sign-in in progress. Run: login start');
  for (;;) {
    if (Date.now() > p.expires_at) {
      fs.rmSync(file('pending.json'), { force: true });
      throw new UserError('The code expired before sign-in finished. Run: login start');
    }
    const body = await form(`${LOGIN}/token`, {
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
      client_id: CONFIG.client_id,
      device_code: p.device_code,
    });
    if (body.access_token) {
      saveToken(body);
      fs.rmSync(file('pending.json'), { force: true });
      const me = await graph('GET', '/me?$select=displayName,userPrincipalName');
      console.log(`Signed in as ${me.displayName} (${me.userPrincipalName}).`);
      return;
    }
    if (body.error === 'slow_down') p.interval += 5;
    else if (body.error !== 'authorization_pending') {
      fs.rmSync(file('pending.json'), { force: true });
      throw signInError(body);
    }
    await new Promise((r) => setTimeout(r, p.interval * 1000));
  }
}

async function accessToken() {
  const t = readJson('token.json');
  if (!t || !t.refresh_token) throw new UserError('Not signed in. Run: login start');
  if (t.access_token && t.expires_at - 60000 > Date.now()) return t.access_token;
  const body = await form(`${LOGIN}/token`, {
    grant_type: 'refresh_token',
    client_id: CONFIG.client_id,
    refresh_token: t.refresh_token,
    scope: CONFIG.scopes.join(' '),
  });
  if (!body.access_token) {
    const e = signInError(body);
    e.message += ' Run: login start';
    throw e;
  }
  saveToken({ ...body, refresh_token: body.refresh_token || t.refresh_token });
  return body.access_token;
}

// ---------- Graph ----------

async function graph(method, url, body) {
  const res = await fetch(url.startsWith('http') ? url : GRAPH + url, {
    method,
    headers: { Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 204) return null;
  const text = await res.text();
  const json = text ? JSON.parse(text) : null;
  if (!res.ok) {
    const err = (json && json.error) || {};
    throw new UserError(`Graph ${method} ${url} failed (${res.status} ${err.code || ''}): ${err.message || text}`);
  }
  return json;
}

async function list(url) {
  const out = [];
  for (let next = url; next; ) {
    const page = await graph('GET', next);
    out.push(...(page.value || []));
    next = page['@odata.nextLink'];
  }
  return out;
}

// ---------- naming ----------

const GUIDISH = /^[0-9a-f-]{36}$|^19:.+@thread\.(tacv2|skype)$/i;

// One item by id or exact display name (case-insensitive). Pure: tested.
function pick(items, wanted, kind) {
  const byId = items.find((i) => i.id === wanted);
  if (byId) return byId;
  const w = String(wanted).trim().toLowerCase();
  const hits = items.filter((i) => String(i.displayName || '').trim().toLowerCase() === w);
  if (hits.length === 1) return hits[0];
  if (hits.length > 1) throw new UserError(`${hits.length} ${kind}s are named "${wanted}"; use the id: ${hits.map((h) => h.id).join(', ')}`);
  throw new UserError(`No ${kind} named "${wanted}" (${items.length} visible to you). List them with the "${kind === 'team' ? 'teams' : 'channels <team>'}" command.`);
}

async function team(wanted) {
  if (GUIDISH.test(wanted)) return graph('GET', `/teams/${wanted}?$select=id,displayName,isArchived`);
  return pick(await list('/me/joinedTeams?$select=id,displayName,isArchived'), wanted, 'team');
}

async function channel(t, wanted) {
  return pick(await list(`/teams/${t.id}/channels?$select=id,displayName,isArchived`), wanted, 'channel');
}

// ---------- archived ----------

const mark = (x) => (x.isArchived ? '\tARCHIVED (read-only, leave it as it is)' : '');

// Called by every change before its first write. Teams answers these with a bare 403 that reads like missing rights.
function refuseArchived(t, c) {
  const what = t.isArchived ? `The team ${t.displayName}` : c && c.isArchived ? `The channel ${t.displayName} / ${c.displayName}` : null;
  if (what) throw new UserError(`${what} is archived, so it is read-only. Nothing was changed. Leave it as it is: archived channels are not kept up to date.`);
}

// ---------- the SBRM Wiki preset ----------

// The values the wiki's own tab picker stores (bookstack-theme docs/teams-tabs.md). Pure: tested.
function wikiTab(target, name) {
  const base = CONFIG.wiki.base_url.replace(/\/+$/, '');
  let entityId;
  let url;
  if (target === 'home') {
    entityId = 'sbrm-wiki-tab-home';
    url = `${base}/`;
  } else {
    const m = /^(shelf|book):(\d+)$/.exec(String(target));
    if (!m) throw new UserError('--wiki takes shelf:<id>, book:<id> or home (the id is the number in the wiki).');
    entityId = `sbrm-wiki-tab-${m[1]}-${m[2]}`;
    url = `${base}/sbrm/teams-tab/${m[1]}/${m[2]}`;
  }
  return {
    appId: CONFIG.wiki.app_id,
    name: name || 'Wiki',
    configuration: { entityId, contentUrl: url, websiteUrl: url, removeUrl: null },
  };
}

// ---------- commands ----------

function flags(args) {
  const pos = [];
  const opt = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith('--')) {
      if (i + 1 >= args.length) throw new UserError(`${args[i]} needs a value`);
      opt[args[i].slice(2)] = args[++i];
    } else pos.push(args[i]);
  }
  return { pos, opt };
}

function need(pos, n, usage) {
  if (pos.length < n) throw new UserError(`Usage: ${usage}`);
}

function showTab(tab) {
  const app = tab.teamsApp ? `${tab.teamsApp.displayName} (${tab.teamsApp.id})` : '?';
  console.log(`  ${tab.displayName}\n    tab id: ${tab.id}\n    app: ${app}`);
  const c = tab.configuration || {};
  if (c.contentUrl) console.log(`    content: ${c.contentUrl}`);
  if (c.entityId) console.log(`    entityId: ${c.entityId}`);
}

async function installedApps(t) {
  return list(`/teams/${t.id}/installedApps?$expand=teamsApp,teamsAppDefinition`);
}

const versionOf = (a) => (a.teamsAppDefinition && a.teamsAppDefinition.version) || '?';

async function ensureApp(t, appId) {
  if ((await installedApps(t)).some((a) => a.teamsApp && a.teamsApp.id === appId)) return false;
  await graph('POST', `/teams/${t.id}/installedApps`, {
    'teamsApp@odata.bind': `${GRAPH}/appCatalogs/teamsApps/${appId}`,
  });
  if (!(await installedApps(t)).some((a) => a.teamsApp && a.teamsApp.id === appId)) {
    throw new UserError(`Installed app ${appId} in ${t.displayName}, but the read-back does not show it.`);
  }
  return true;
}

const COMMANDS = {
  async login([step]) {
    if (step === 'start') return loginStart();
    if (step === 'finish') return loginFinish();
    throw new UserError('Usage: login start | login finish');
  },
  async logout() {
    fs.rmSync(file('token.json'), { force: true });
    console.log('Signed out (token removed from this machine).');
  },
  async whoami() {
    const me = await graph('GET', '/me?$select=displayName,userPrincipalName');
    console.log(`${me.displayName} (${me.userPrincipalName})`);
  },
  async teams() {
    for (const t of await list('/me/joinedTeams?$select=id,displayName,isArchived')) console.log(`${t.displayName}\t${t.id}${mark(t)}`);
  },
  async channels(args) {
    need(args, 1, 'channels <team>');
    const t = await team(args[0]);
    for (const c of await list(`/teams/${t.id}/channels?$select=id,displayName,isArchived`)) console.log(`${c.displayName}\t${c.id}${mark(c)}`);
  },
  async tabs(args) {
    need(args, 2, 'tabs <team> <channel>');
    const t = await team(args[0]);
    const c = await channel(t, args[1]);
    console.log(`${t.displayName} / ${c.displayName}:${mark(t) || mark(c)}`);
    for (const tab of await list(`/teams/${t.id}/channels/${c.id}/tabs?$expand=teamsApp`)) showTab(tab);
  },
  async apps(args) {
    need(args, 1, 'apps <team>');
    const t = await team(args[0]);
    for (const a of await installedApps(t)) console.log(`${a.teamsApp.displayName}\t${a.teamsApp.id}\t${versionOf(a)}`);
  },
  async 'install-app'(args) {
    need(args, 2, 'install-app <team> <catalog app id>');
    const t = await team(args[0]);
    refuseArchived(t);
    const done = await ensureApp(t, args[1]);
    console.log(done ? `Installed ${args[1]} in ${t.displayName} (read back).` : `Already installed in ${t.displayName}; nothing changed.`);
  },
  // A team keeps the version it installed when a new one is published (seen 12/30/26: catalog 1.5.1, team 1.5.0).
  async 'update-app'(args) {
    need(args, 2, 'update-app <team> <catalog app id>');
    const t = await team(args[0]);
    refuseArchived(t);
    const find = async () => (await installedApps(t)).find((a) => a.teamsApp && a.teamsApp.id === args[1]);
    const before = await find();
    if (!before) throw new UserError(`${args[1]} is not installed in ${t.displayName}; use install-app.`);
    await graph('POST', `/teams/${t.id}/installedApps/${before.id}/upgrade`);
    const after = await find();
    if (!after) throw new UserError('Updated, but the read-back no longer lists the app.');
    console.log(`${after.teamsApp.displayName} in ${t.displayName}: was ${versionOf(before)}, now ${versionOf(after)} (read back).`);
  },
  async 'add-tab'(args) {
    const { pos, opt } = flags(args);
    need(pos, 2, 'add-tab <team> <channel> --wiki shelf:<id>|book:<id>|home [--name "<name>"]  or  --app <id> --name "<name>" --content-url <url>');
    let spec;
    if (opt.wiki) spec = wikiTab(opt.wiki, opt.name);
    else {
      if (!opt.app || !opt.name || !opt['content-url']) throw new UserError('add-tab needs --wiki, or --app, --name and --content-url.');
      spec = {
        appId: opt.app,
        name: opt.name,
        configuration: {
          entityId: opt['entity-id'] || null,
          contentUrl: opt['content-url'],
          websiteUrl: opt['website-url'] || opt['content-url'],
          removeUrl: null,
        },
      };
    }
    const t = await team(pos[0]);
    const c = await channel(t, pos[1]);
    refuseArchived(t, c);
    if (await ensureApp(t, spec.appId)) console.log(`Installed app ${spec.appId} in ${t.displayName} first (a tab needs it).`);
    const made = await graph('POST', `/teams/${t.id}/channels/${c.id}/tabs`, {
      displayName: spec.name,
      'teamsApp@odata.bind': `${GRAPH}/appCatalogs/teamsApps/${spec.appId}`,
      configuration: spec.configuration,
    });
    const back = await graph('GET', `/teams/${t.id}/channels/${c.id}/tabs/${made.id}?$expand=teamsApp`);
    console.log(`Added to ${t.displayName} / ${c.displayName} (read back):`);
    showTab(back);
    // Teams can substitute a different tab for the one asked for (10/27: an app whose STATIC tab is team-scoped got
    // its static tab, with its own name and entityId, and our configuration was dropped). Say so; never report success.
    const got = (back.configuration || {}).entityId || null;
    const want = spec.configuration.entityId;
    if (back.displayName !== spec.name || (want && got !== want)) {
      throw new UserError(`The tab Teams made is NOT the one asked for (asked "${spec.name}"${want ? ` / ${want}` : ''}; got "${back.displayName}"${got ? ` / ${got}` : ''}). Remove it with remove-tab ${back.id}.`);
    }
  },
  async 'rename-tab'(args) {
    need(args, 4, 'rename-tab <team> <channel> <tab id> "<new name>"');
    const t = await team(args[0]);
    const c = await channel(t, args[1]);
    refuseArchived(t, c);
    const url = `/teams/${t.id}/channels/${c.id}/tabs/${args[2]}`;
    const before = await graph('GET', url);
    await graph('PATCH', url, { displayName: args[3] });
    const back = await graph('GET', `${url}?$expand=teamsApp`);
    if (back.displayName !== args[3]) throw new UserError(`Renamed, but the read-back says "${back.displayName}".`);
    console.log(`Renamed "${before.displayName}" to "${back.displayName}" in ${t.displayName} / ${c.displayName} (read back).`);
  },
  async 'remove-tab'(args) {
    need(args, 3, 'remove-tab <team> <channel> <tab id>');
    const t = await team(args[0]);
    const c = await channel(t, args[1]);
    refuseArchived(t, c);
    const url = `/teams/${t.id}/channels/${c.id}/tabs/${args[2]}`;
    const tab = await graph('GET', `${url}?$expand=teamsApp`);
    const saved = `removed/${new Date().toISOString().replace(/[:.]/g, '-')}_${tab.id}.json`;
    writeJson(saved, { team: t, channel: c, tab });
    console.log(`Removing from ${t.displayName} / ${c.displayName}; settings saved to ${file(saved)}:`);
    showTab(tab);
    await graph('DELETE', url);
    const left = await list(`/teams/${t.id}/channels/${c.id}/tabs`);
    if (left.some((x) => x.id === tab.id)) throw new UserError('Removed, but the read-back still lists the tab.');
    console.log('Removed (read back). What the tab pointed to is untouched.');
  },
};

async function main(argv) {
  const [verb, ...args] = argv;
  const run = COMMANDS[verb];
  if (!run) {
    console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(2, 22).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
    return verb ? 2 : 0;
  }
  await run(args);
  return 0;
}

if (require.main === module) {
  // exitCode, not process.exit(): exiting while fetch's sockets close trips a libuv assertion on Windows (Node 24).
  main(process.argv.slice(2)).then(
    (code) => { process.exitCode = code; },
    (e) => {
      console.error(e instanceof UserError ? e.message : (e && e.stack) || String(e));
      process.exitCode = 1;
    },
  );
}

module.exports = { pick, wikiTab, flags, WRITE_VERBS, UserError };
