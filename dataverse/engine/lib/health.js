'use strict';
// doctor: the health check for one machine (DESIGN.md §7 D4, D4a). Answers "is the Dataverse setup on
// this computer working right now?" without writing any data. Every check returns
//   { label, status: 'ok' | 'fail' | 'info', detail }
// and the run is recorded as one event: health_passed, health_failed, or drift (signal) when a foreign
// Dataverse connection or hook is found. A pass is the heartbeat the review reads.
//
// Inputs are injected (connections, the CLI, the files) so every check is tested without a real
// machine; dataverse-write.js wires the real ones.

const path = require('path');
const { whoAmI, accessFor } = require('./resolve');
const { resolveAccess, flowWriters, isDevCopy, teamRolesOf } = require('./access');
const { atLeast, PLAIN } = require('./levels');

// What a person's OWN Dataverse role must hold for `develop` to work (DESIGN.md §10g): the toolkit level
// never grants a Dataverse privilege, it only opens a door the role must already walk through. Names read
// live from RetrieveUserPrivileges in Donor App Dev, 10/7/26. Deleting needs the prvDelete* set too.
const DEVELOP_PRIVILEGES = [
  'prvCreateEntity', 'prvWriteEntity', 'prvCreateAttribute', 'prvWriteAttribute', 'prvCreateRelationship',
  'prvCreateOptionSet', 'prvWriteOptionSet', 'prvCreateCustomization', 'prvWriteCustomization',
  'prvCreateSystemForm', 'prvWriteSystemForm', 'prvCreateWorkflow', 'prvWriteWorkflow',
  'prvPublishCustomization', 'prvWriteSolution', 'prvCreateSolution',
];
const ADMIN_PRIVILEGES = ['prvDeleteEntity', 'prvDeleteAttribute', 'prvDeleteRelationship', 'prvDeleteOptionSet', 'prvDeleteSystemForm', 'prvDeleteWorkflow', 'prvCreateEntityKey'];

// The privileges `level` needs that this person's roles lack in this app, or null when it could not be read.
function missingPrivileges(dv, userId, level) {
  if (!atLeast(level, 'develop')) return [];
  let held;
  try {
    const r = dv.get(`systemusers(${userId})/Microsoft.Dynamics.CRM.RetrieveUserPrivileges()`);
    held = new Set((r.RolePrivileges || []).map((p) => p.PrivilegeName));
  } catch {
    return null;
  }
  const need = atLeast(level, 'admin') ? [...DEVELOP_PRIVILEGES, ...ADMIN_PRIVILEGES] : DEVELOP_PRIVILEGES;
  return need.filter((p) => !held.has(p));
}

const DATAVERSE = /dataverse|crm\.dynamics\.com/i;
// Anything the toolkit plugin itself ships carries one of these; everything else is foreign (D4a).
const TOOLKIT_MARKERS = [/sbrm-claude-toolkit/i, /CLAUDE_PLUGIN_ROOT/];

function isToolkit(text) {
  return TOOLKIT_MARKERS.some((re) => re.test(text));
}

// ---- D4a drift: one definition of "foreign", shared with /dataverse-setup step 6 ----

// io = { home, cwd, read(file) -> parsed JSON or null }
function scanDrift(io) {
  const found = [];
  // `scope` and `project` say how to remove it: `claude mcp remove <name> --scope <scope>`, run from
  // `project` for local and project scope (the scope belongs to that folder).
  const servers = (obj, where, scope, project = null) => {
    for (const [name, cfg] of Object.entries((obj && obj.mcpServers) || {})) {
      const text = `${name} ${JSON.stringify(cfg)}`;
      if (DATAVERSE.test(text) && !isToolkit(text)) found.push({ kind: 'connection', name, where, scope, project });
    }
  };
  const claudeJson = io.read(path.join(io.home, '.claude.json'));
  if (claudeJson) {
    servers(claudeJson, 'user scope (~/.claude.json)', 'user');
    for (const [proj, cfg] of Object.entries(claudeJson.projects || {})) {
      servers(cfg, `local scope, ${proj === io.home ? 'home folder' : proj}`, 'local', proj);
    }
  }
  for (const dirName of [...new Set([io.home, io.cwd])]) {
    servers(io.read(path.join(dirName, '.mcp.json')), `project scope, ${path.join(dirName, '.mcp.json')}`, 'project', dirName);
  }
  const settingsFiles = [
    path.join(io.home, '.claude', 'settings.json'), path.join(io.home, '.claude', 'settings.local.json'),
    path.join(io.cwd, '.claude', 'settings.json'), path.join(io.cwd, '.claude', 'settings.local.json'),
  ];
  for (const f of [...new Set(settingsFiles)]) {
    const s = io.read(f);
    for (const [event, groups] of Object.entries((s && s.hooks) || {})) {
      for (const g of groups || []) {
        for (const h of g.hooks || []) {
          const text = String(h.command || '');
          if (DATAVERSE.test(text) && !isToolkit(text)) found.push({ kind: 'hook', name: text.slice(0, 160), where: `${event} hook in ${f}`, file: f, event });
        }
      }
    }
  }
  return found;
}

// ---- the checks ----

// deps = { envs, access, cli() -> {version}, connect(env) -> read dv, io, pin (expected CLI version or null),
//          pending() -> { events, logs } }
// Every failing check names its fix (10/7): setup is "run doctor, do the fixes it names, run it again".
// A fix is a command to run, a step the person takes, or "ask Dylan" where only he can fix it.
const INSTALL = (pin) => `npm install -g @microsoft/dataverse@${pin || 'latest'}`;
const SIGN_IN = (host) => `dataverse auth create --environment ${host}   (the person signs in in their browser; add --deviceCode if no browser opens)`;
const THREATLOCKER = 'ThreatLocker tray icon > Rapid Check-in; if still blocked, request access for that file (Windows; approval is per file, so each new CLI version needs it)';

function doctor(deps) {
  const checks = [];
  const add = (label, status, detail = '', fix = null) => checks.push({ label, status, detail, fix });
  let person = null;
  const reached = [];
  // The flow writer on this computer, read once (settings + the public certificate; on a Mac also a fixed probe text
  // signed and verified, then dropped, 1.11.50 review F8; nothing sent).
  const fwListed = [];
  let fwSt = null;
  const fwStatus = () => {
    if (fwSt) return fwSt;
    try { fwSt = deps.flowWriter.status(); } catch (e) { fwSt = { set_up: true, client: null, error: String(e && e.message).slice(0, 200) }; }
    return fwSt;
  };

  // 1. the CLI (STARTED, not just found: ThreatLocker can block a found file)
  let cliOk = false;
  try {
    const c = deps.cli();
    cliOk = true;
    if (deps.pin && c.version !== deps.pin) add('Dataverse CLI', 'fail', `version ${c.version}, the toolkit expects ${deps.pin}`, `${INSTALL(deps.pin)}, then run the health check again${process.platform === 'win32' ? `; if it is then blocked: ${THREATLOCKER}` : ''}`);
    else add('Dataverse CLI', 'ok', `version ${c.version || 'unknown'}`);
  } catch (e) {
    add('Dataverse CLI', 'fail', e.message, e.code === 'cli_blocked' ? THREATLOCKER : `${INSTALL(deps.pin)} (Node must be installed first; /dataverse-setup walks it)`);
  }

  // 2. signed in, per environment; 3. access; 4. the log tables
  if (cliOk) {
    for (const [env, info] of Object.entries(deps.envs)) {
      let dv;
      let me;
      try {
        dv = deps.connect(env);
        me = whoAmI(dv);
      } catch (e) {
        // This app did not answer, so its Write Access list cannot be read either. No role in an app is
        // normal for most staff; it FAILS where the person said they use it (`doctor --apps`) or where this
        // machine has written before (its local log: `deps.used`). 10/7 review: an earlier branch keyed on
        // the person's level could never run, so a writer's forgotten sign-in read as "fine".
        const uses = (deps.apps && deps.apps.includes(env)) || (deps.used && deps.used.includes(env));
        if (uses) add(`Signed in: ${info.name}`, 'fail', `you use the ${info.name} but Dataverse did not answer: ${e.message.slice(0, 160)}`, `${SIGN_IN(info.host)}; if it still does not answer, ask Dylan to check your security role in the ${info.name}`);
        else add(`Signed in: ${info.name}`, 'info', `no answer (fine if you don't use the ${info.name}): ${e.message.slice(0, 120)}`);
        continue;
      }
      person = person || me;
      reached.push(env);
      let acc;
      try {
        acc = accessFor(resolveAccess(deps.access, dv, env), me.email, env);
      } catch (e) {
        // The Write Access list cannot be read here: writes in this app are refused (fail closed).
        add(`Access list: ${info.name}`, deps.apps && deps.apps.includes(env) ? 'fail' : 'info', e.message, `ask Dylan: your role cannot read the Write Access list in the ${info.name}`);
        acc = { level: 'read' };
      }
      add(`Signed in: ${info.name}`, 'ok', `${me.fullname}; shared-path access ${acc.level} (${PLAIN[acc.level]})`);
      // A develop or admin grant the person's own role cannot use (§10g): caught here, before a first
      // refused step halfway through a build.
      const missing = missingPrivileges(dv, me.systemuserid, acc.level);
      if (missing === null) add(`App development: ${info.name}`, 'info', 'could not read your role\'s privileges, so whether you can customize this app was not checked');
      else if (missing.length) add(`App development: ${info.name}`, 'fail', `${acc.level} is granted in the toolkit, but your Dataverse role cannot customize this app (missing ${missing.slice(0, 6).join(', ')}${missing.length > 6 ? `, and ${missing.length - 6} more` : ''})`, `ask Dylan: your security role in the ${info.name} needs System Customizer (or the toolkit grant lowered)`);
      else if (atLeast(acc.level, 'develop')) add(`App development: ${info.name}`, 'ok', 'your role can customize this app');
      // The flow writer in this app (build-out 11/30/26; C2 review round 3 F8): for an ADMIN, where the app lists
      // one. Its row, its application user and that user's ROLES are read as plan and apply read them.
      if (deps.flowWriter && atLeast(acc.level, 'admin')) {
        let list = null;
        try { list = resolveAccess(deps.access, dv, env); } catch (e) {
          list = null;
          add(`Flow writer: ${info.name}`, 'info', `not checked: the Write Access list could not be read again (${String(e && e.message).slice(0, 120)})`);
        }
        const listed = list ? flowWriters(list, env) : [];
        if (listed.length) {
          fwListed.push(info.name);
          const st = fwStatus();
          if (!st.set_up) add(`Flow writer: ${info.name}`, 'info', 'this app lists a flow writer; this computer is not set up to send as it (fine unless you make flow changes as the app here)');
          else if (!st.client) add(`Flow writer: ${info.name}`, 'fail', `this computer's flow writer: ${st.error}`, 'Dylan runs `flowwriter setup` again in his own terminal');
          else {
            // Guarded like every other live read here (build-out review F17): a read that throws is one failed line,
            // never the end of the health check.
            let t;
            try { t = deps.flowWriter.target(dv, list, env, me, info.name, st.client, isDevCopy(deps.allEnvs || deps.envs, env), teamRolesOf(deps.allEnvs || deps.envs, env)); } catch (e) {
              t = { why: `the flow writer could not be checked in the ${info.name} (${String(e && e.message).slice(0, 160)})` };
            }
            if (t.why) add(`Flow writer: ${info.name}`, 'fail', t.why, 'tell Dylan; nothing is sent as the flow writer in this app until it is fixed');
            else add(`Flow writer: ${info.name}`, 'ok', `${t.writer.name}; roles (direct and through teams): ${t.roles.join(', ')}`);
          }
        }
      }
      for (const [set, label] of [['sbrm_dataversewritelogs', 'Write Log'], ['sbrm_dataverseevents', 'event table']]) {
        try {
          dv.get(`${set}?$top=1&$select=createdon`);
          if (acc.level !== 'read') add(`${label}: ${info.name}`, 'ok', 'reachable');
        } catch (e) {
          add(`${label}: ${info.name}`, acc.level === 'read' ? 'info' : 'fail', e.message.slice(0, 160), acc.level === 'read' ? null : `ask Dylan: the ${label} table or your role's access to it in the ${info.name}`);
        }
      }
    }
    // The flow writer's certificate on this computer, once, where an app above lists a flow writer for this admin.
    if (fwListed.length) {
      const st = fwStatus();
      const renew = 'Dylan makes a new certificate, uploads it to the app in Entra and runs `flowwriter setup` with its thumbprint';
      if (st.set_up && st.client && st.error) add('Flow writer certificate', 'fail', st.error, 'Dylan checks the certificate in his own terminal and runs `flowwriter setup` again if it was replaced');
      else if (st.set_up && st.client && st.days < 0) add('Flow writer certificate', 'fail', `it ended ${String(st.notAfter).slice(0, 10)}: every write sent as the flow writer is refused`, renew);
      // A WARNING from 30 days (build-out review F10/F16): a note the run still passes with, so a month of red does not
      // teach anyone to stop reading failures. It FAILS in the last week, and once it has ended.
      else if (st.set_up && st.client && st.days <= 7) add('Flow writer certificate', 'fail', `it ends ${String(st.notAfter).slice(0, 10)} (${st.days} days left)`, `${renew}, before that date`);
      else if (st.set_up && st.client && st.days <= 30) add('Flow writer certificate', 'info', `RENEW SOON: it ends ${String(st.notAfter).slice(0, 10)} (${st.days} days left). ${renew}, before that date`);
      else if (st.set_up && st.client) add('Flow writer certificate', 'ok', `ends ${String(st.notAfter).slice(0, 10)} (${st.days} days left)`);
    }
    if (!reached.length) {
      const first = Object.values(deps.envs)[0];
      add('Any app', 'fail', 'Dataverse did not answer in any app; you are probably not signed in', first ? SIGN_IN(first.host) : 'run /dataverse-setup');
    }
    // 4b. a SAVED sign-in for every chosen app (1.11.1; only on a machine that chose its apps). Found 10/8 on
    // the first staff Mac: with one saved sign-in (the Donor App), every other app's connection opened a
    // browser sign-in at each start, yet still answered here, so the check above passed. Dylan's machine
    // holds one saved sign-in per app and never asks.
    if (deps.chosen && deps.profiles) {
      const saved = deps.profiles.map((u) => String(u).toLowerCase().replace(/\/+$/, ''));
      for (const env of deps.chosen) {
        const info = deps.envs[env];
        if (!info || info.opt_in) continue; // an opt-in app has no connection that signs in at start
        if (saved.includes(info.host.toLowerCase().replace(/\/+$/, ''))) add(`Saved sign-in: ${info.name}`, 'ok', 'kept on this machine');
        else add(`Saved sign-in: ${info.name}`, 'fail', `no saved sign-in for the ${info.name} on this machine, so its connection signs in again at every start`, SIGN_IN(info.host));
      }
    }
  }

  // 5. nothing stuck on this machine: first send what is waiting to every app that answered, then count
  if (deps.sendPending && reached.length) {
    try { deps.sendPending(reached); } catch { /* whatever did not go is counted below */ }
  }
  const p = deps.pending();
  if (p.events || p.logs) add('Waiting on this machine', 'fail', `${p.logs} Write Log row(s) and ${p.events} event(s) not yet sent`, 'they go up the next time this machine reaches that app; if they are still here after a passing sign-in, tell Dylan');
  else add('Waiting on this machine', 'ok', 'nothing');
  // An event that failed on its own three times while the ones behind it sent (events.flush) is set aside, so it no
  // longer holds the queue; it stays on this machine for Dylan to look at.
  // Pool #6j9Rj7hJVr5JgFrr: named (kind, date, retry state, last error) so the review can judge it from the event, and
  // the fix says what happens, not "tell Dylan" (nobody could act on that).
  if (p.parked) {
    const day = (t) => { const d = new Date(t); return Number.isNaN(d.getTime()) ? 'date unknown' : `${d.getUTCMonth() + 1}/${d.getUTCDate()}/${String(d.getUTCFullYear()).slice(2)}`; };
    const list = Array.isArray(p.parkedList) ? p.parkedList : [];
    const named = list.slice(0, 10).map((x) => `${x.kind} (${day(x.time)}; ${x.retried ? 'retried once, set aside again' : 'not yet retried'})`);
    const errors = [...new Set(list.map((x) => x.error).filter(Boolean))].slice(0, 3);
    const detail = `${p.parked} event(s) failed to send three times while later ones went up${named.length ? `: ${named.join(', ')}${list.length > named.length ? `, and ${list.length - named.length} more` : ''}` : ''}${errors.length ? `. Last error: ${errors.join(' | ')}` : ''}`;
    add('Set aside on this machine', 'fail', detail, 'nothing to do on this machine: each one is tried once more a day after it was set aside, and this line reaches Dylan with the health check');
  }

  // 6. drift (D4a)
  const drift = scanDrift(deps.io);
  if (drift.length) {
    for (const d of drift) {
      const fix = d.kind === 'connection'
        ? `with the person's OK: claude mcp remove ${d.name} --scope ${d.scope}${d.project ? `   (run from ${d.project})` : ''}`
        : `with the person's OK: remove that ${d.event} hook entry from ${d.file} (keep everything else in the file)`;
      add(`Extra Dataverse ${d.kind}`, 'fail', `${d.name} (${d.where}); the toolkit's should be the only one`, fix);
    }
  } else add('Dataverse connections', 'ok', "only the toolkit's");

  // 7. the guard (DESIGN.md F15): it ships beside the engine, it really blocks a session reaching the write side (skipping the pop-up) when fed
  // one the way Claude Code feeds it, and no settings file switches hooks off. Whether Claude Code has
  // the plugin enabled is not visible from here; the drift check and setup cover that side.
  if (deps.guard) {
    const g = deps.guard();
    if (!g.present) add('Guard', 'fail', 'the toolkit guard is missing from this install', 'ask Dylan: the SBRM toolkit plugin needs reinstalling or updating');
    else if (!g.blocksBypass) add('Guard', 'fail', `the toolkit guard did not block a test bypass of the approval (${g.detail || 'no detail'})`, 'ask Dylan: the guard is broken in this install; do not write to Dataverse until it is fixed');
    else if (g.hooksOff) add('Guard', 'fail', `hooks are switched off in ${g.hooksOff}, so the guard never runs`, `with the person's OK: set "disableAllHooks" to false (or remove it) in ${g.hooksOff}`);
    else add('Guard', 'ok', 'blocks a test bypass of the approval; hooks are on');
  } else add('Guard', 'info', 'not checked');

  // 8. the toolkit's own version (1.11.9, DESIGN.md §12c): running vs installed vs main. Only a stuck automatic
  // update FAILS (it opens an item for Dylan); a restart or an update not yet pulled is the person's to act on.
  if (deps.toolkit) {
    let t = null;
    try { t = deps.toolkit(); } catch { t = null; }
    if (!t) add('Toolkit', 'info', 'version not checked');
    else if (t.state === 'current') add('Toolkit', 'ok', `${t.running} (current)`);
    else if (t.state === 'restart-needed') add('Toolkit', 'info', `running ${t.running}, ${t.installed} installed: quit Claude Code completely and reopen it`);
    else if (t.state === 'stale') add('Toolkit', 'fail', `${t.installed} installed, ${t.main} on main: the automatic update is not pulling it`, 'with the person\'s OK, run: claude plugin marketplace update sbrm-claude-toolkit   then: claude plugin update sbrm-toolkit@sbrm-claude-toolkit   then quit Claude Code completely and reopen it');
    else if (t.state === 'pending') add('Toolkit', 'info', `${t.installed} installed, ${t.main} on main: the automatic update should bring it at the next Claude Code start`);
    else add('Toolkit', 'info', `running ${t.running}; the install record could not be read (a dev copy, or installed_plugins.json moved)`);
  }

  const failed = checks.filter((c) => c.status === 'fail');
  const code = drift.length ? 'drift' : failed.length ? 'health_failed' : 'health_passed';
  return { checks, failed, code, person, reached };
}

function render(result) {
  const mark = { ok: 'ok  ', fail: 'FAIL', info: '--  ' };
  const lines = result.checks.flatMap((c) => [
    `  ${mark[c.status]}  ${c.label}${c.detail ? `: ${c.detail}` : ''}`,
    ...(c.status === 'fail' && c.fix ? [`        fix: ${c.fix}`] : []),
  ]);
  const verdict = result.failed.length
    ? `${result.failed.length} problem(s). ${result.code === 'drift' ? 'An extra Dataverse connection or hook is on this machine. ' : ''}This has been recorded for Dylan.`
    : 'Everything checked is working.';
  return ['', 'Dataverse health check', '', ...lines, '', verdict, ''].join('\n');
}

module.exports = { doctor, render, scanDrift, isToolkit, missingPrivileges, DEVELOP_PRIVILEGES, ADMIN_PRIVILEGES };
