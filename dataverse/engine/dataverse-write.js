#!/usr/bin/env node
'use strict';
// The shared Dataverse write engine (job contract `sbrm-dv-job/1`).
//
//   check  <job.json>   file-level validation only, no Dataverse calls
//   plan   <job.json>   validate + resolve live (reads only) + save a plan record, print it
//   show   <plan-id>    every change in a saved plan, row by row
//   whoami <env> [--as flowwriter]   who Dataverse says you are, and your access in the shared path; --as flowwriter:
//                       who it says the flow writer app is (its one fixed read, no ticket; 11/23/26)
//   flowwriter setup|show   store / print this computer's flow writer settings (tenant, client id, thumbprint; not secrets)
//   snapshot <env> <set> <id>   read a view / form / sitemap / flow and its hash, for a component job (§10e)
//   apply  <plan-id>... re-check, the approval (Claude Code prompt + ticket), write, read back, log (CONTRACT.md §5, §9)
//   window [open|close] the Donor App Dev window: its state; open one (admin, Claude Code asks, 2 hours); end it (lib/window.js)
//   revert <plan-id> [env]  plan the undo of an applied plan (CONTRACT.md §10); apply it as usual
//   doctor [--apps a,b] the health check for this machine (DESIGN.md §7 D4, D4a); --apps names the apps the person USES
//                       (a no-answer there fails), it does not narrow the check (`apps a,b` narrows the machine)
//   report "<what went wrong>" [--plan <id>] [--env <env>]   Claude reports a toolkit problem itself (§7 D3)
//   review [--days N] [--brief]                    Dylan's view of the whole toolkit (§7 D5)
//   resolve <number> [<number> ...] <resolution> "<note>" [--fixed-in <version>]   Dylan closes open items (§7 D7; several at once on one prompt since 1.11.10)
//
// The job file is a REQUEST; nothing in it is trusted. Everything shown for approval is
// computed here from the job plus live reads.
//
// EVERY command runs inside runCli() (DESIGN.md §7): one run id, what the run printed, and ONE place
// where a refusal or crash is printed AND recorded as an event. Commands never print their own
// refusals; they throw them, so no refusal can leave without a record (test/cli.test.js proves it).

const fs = require('fs');
const os = require('os');
const path = require('path');
const { validateJob } = require('./lib/contract');
const { readConnection, resolveCli, launchError, DataverseError } = require('./lib/cli');
const health = require('./lib/health');
const review = require('./lib/review');
const checkin = require('./lib/checkin');
const log = require('./lib/log');
const merge = require('./lib/merge');
const { readAccess, resolveAccess, mergeAccessLists } = require('./lib/access');
const { planJob, whoAmI, accessFor, PlanRefused } = require('./lib/resolve');
const { savePlan, loadPlan, home, dir, PLAN_ID, markSpentId } = require('./lib/store');
const { gitExposure } = require('./lib/safety');
const { summary, detail } = require('./lib/render');
const { applyPlan, ApplyRefused } = require('./lib/apply');
const { writeConnection } = require('./lib/write');
const ticket = require('./lib/ticket');
const devWindow = require('./lib/window');
const { readJobText } = require('./lib/jsonkeys');
const { planRevert, findEntry } = require('./lib/revert');
const { readEntries } = require('./lib/log');
const appsLib = require('./lib/apps');
const events = require('./lib/events');
const blocks = require('./lib/blocks');
const levels = require('./lib/levels');

// App development kinds (DESIGN.md §10): each one module with the same contract as lib/merge.js.
// Loaded on first use, so a rows or merge run never pays for them.
const APP_KINDS = {
  schema: () => {
    const m = require('./lib/schema');
    return { label: 'app change (tables, columns, choices)', validate: m.validateSchemaJob, plan: m.planSchema, summary: m.schemaSummary, detail: m.schemaDetail, apply: m.applySchema, revert: m.planSchemaRevert };
  },
  component: () => {
    const m = require('./lib/component');
    return { label: 'app change (view, form, sitemap, flow)', validate: m.validateComponentJob, plan: m.planComponent, summary: m.componentSummary, detail: m.componentDetail, apply: m.applyComponent, revert: m.planComponentRevert };
  },
  // An environment variable's current value (1.11.12, Dylan 10/18/26), admin only.
  setting: () => {
    const m = require('./lib/setting');
    return { label: 'app setting (environment variable value)', validate: m.validateSettingJob, plan: m.planSetting, summary: m.settingSummary, detail: m.settingDetail, apply: m.applySetting, revert: m.planSettingRevert };
  },
  // Who holds a security role (1.11.13, Dylan 10/17/26), admin only.
  role: () => {
    const m = require('./lib/role');
    return { label: 'security role change', validate: m.validateRoleJob, plan: m.planRole, summary: m.roleSummary, detail: m.roleDetail, apply: m.applyRole, revert: m.planRoleRevert };
  },
  // An application user for a server job's Entra app (1.11.31, Dylan 10/21/26), admin only.
  appuser: () => {
    const m = require('./lib/appuser');
    return { label: 'application user change', validate: m.validateAppUserJob, plan: m.planAppUser, summary: m.appUserSummary, detail: m.appUserDetail, apply: m.applyAppUser, revert: m.planAppUserRevert };
  },
  // Duplicate-detection rules (Dylan 11/16/26, the Fundraise Up name rule), admin only.
  duperule: () => {
    const m = require('./lib/duperule');
    return { label: 'duplicate detection rule', validate: m.validateDupeRuleJob, plan: m.planDupeRule, summary: m.dupeRuleSummary, detail: m.dupeRuleDetail, apply: m.applyDupeRule, revert: m.planDupeRuleRevert };
  },
  // A new SBRM security role from an explicit privilege list (1.11.31, Dylan 10/21/26), or privileges taken off an
  // existing one (1.11.43, Dylan 11/20/26), admin only.
  securityrole: () => {
    const m = require('./lib/securityrole');
    return { label: 'SBRM security role change', validate: m.validateSecurityRoleJob, plan: m.planSecurityRole, summary: m.securityRoleSummary, detail: m.securityRoleDetail, apply: m.applySecurityRole, revert: m.planSecurityRoleRevert };
  },
  // A built-in command-bar button hidden for one SBRM table in one app (1.11.43, Dylan 11/20/26), admin only.
  command: () => {
    const m = require('./lib/command');
    return { label: 'command bar change (hide a built-in button)', validate: m.validateCommandJob, plan: m.planCommand, summary: m.commandSummary, detail: m.commandDetail, apply: m.applyCommand, revert: m.planCommandRevert };
  },
};
const appKind = (kind) => (Object.prototype.hasOwnProperty.call(APP_KINDS, kind) ? APP_KINDS[kind]() : null);

// The machine as doctor sees it (D4a drift reads Claude Code's own config files).
function realIo() {
  return {
    home: os.homedir(),
    cwd: process.cwd(),
    read(file) {
      try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, '')); } catch { return null; }
    },
  };
}

// The guard beside this engine, fed a test apply exactly as Claude Code feeds it (stdin JSON, exit 2 =
// blocked), plus a look for disableAllHooks in the person's settings. Nothing is written.
function realGuard() {
  const { spawnSync } = require('child_process');
  const file = path.join(__dirname, '..', 'guard', 'guard.js');
  if (!fs.existsSync(file)) return { present: false };
  // A session reaching the write side without the CLI (which would skip the pop-up) must be blocked.
  const lib = path.join(__dirname, 'lib', 'write').replace(/\\/g, '/');
  const probe = JSON.stringify({ tool_name: 'Bash', tool_input: { command: `node -e "const { ${['write', 'Connection'].join('')} } = require('${lib}')"` } });
  // SBRM_GUARD_PROBE: these test calls are doctor's own, not blocks of the person's work, so the guard keeps
  // no record of them (1.11.6). Set on the guard's process here; a session command cannot set it for the hook.
  const probeEnv = { ...process.env, SBRM_GUARD_PROBE: '1' };
  let r = spawnSync(process.execPath, [file], { input: probe, encoding: 'utf8', windowsHide: true, env: probeEnv });
  // Then the way the HOOK runs it: `bash run.sh`, with whatever `bash` this machine finds first (1.10.1: on
  // Windows a WSL bash ahead of Git Bash could not start the launcher, and a hook that cannot start fails
  // open). Both must block.
  const launcher = path.join(__dirname, '..', 'guard', 'run.sh');
  let via = 'node';
  if (r.status === 2 && fs.existsSync(launcher)) {
    const h = spawnSync('bash', [launcher], { input: probe, encoding: 'utf8', windowsHide: true, env: { ...probeEnv, CLAUDE_PLUGIN_ROOT: path.join(__dirname, '..', '..') } });
    if (h.status !== 2) { r = h; via = 'bash run.sh (as the hook runs it)'; }
  }
  // 1.11.0: an apply in a mode where Claude Code does not ask must be refused (nothing is minted for it).
  if (r.status === 2) {
    const apply = JSON.stringify({ tool_name: 'Bash', permission_mode: 'bypassPermissions', tool_input: { command: `node "${path.join(__dirname, 'dataverse-write.js').replace(/\\/g, '/')}" apply 20000101-000000-00000000` } });
    const m = spawnSync(process.execPath, [file], { input: apply, encoding: 'utf8', windowsHide: true, env: probeEnv });
    if (m.status !== 2) { r = m; via = 'node (an apply in bypassPermissions mode)'; }
  }
  let hooksOff = null;
  for (const f of [path.join(os.homedir(), '.claude', 'settings.json'), path.join(os.homedir(), '.claude', 'settings.local.json')]) {
    try { if (JSON.parse(fs.readFileSync(f, 'utf8')).disableAllHooks === true) hooksOff = f; } catch { /* absent or unreadable */ }
  }
  return { present: true, blocksBypass: r.status === 2, detail: `${via}: exit ${r.status}${r.error ? ` (${r.error.code || r.error.message})` : ''}`, hooksOff };
}

// doctor's CLI check STARTS the binary (finding it is not enough: ThreatLocker can block a found file).
function realCli() {
  const { spawnSync } = require('child_process');
  const c = resolveCli();
  const r = spawnSync(c.binary, ['--version'], { encoding: 'utf8', windowsHide: true });
  if (r.error) throw launchError(c.binary, r.error);
  return c;
}

// The environment URLs this machine holds a SAVED sign-in for (`dataverse auth list`), or null if the CLI
// cannot say. Reads only.
function realAuthList() {
  try {
    const { spawnSync } = require('child_process');
    const r = spawnSync(resolveCli().binary, ['auth', 'list'], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
    return `${r.stdout || ''}\n${r.stderr || ''}`.match(/https:\/\/[^\s/]+\/?/gi) || [];
  } catch {
    return null;
  }
}

// No `confirm` here (1.11.0, DESIGN.md §10n): the person approves in Claude Code's permission prompt and
// the engine checks the guard's one-time ticket (lib/ticket.js) instead. Tests inject `confirm` to stand in
// for an approval; the ticket path runs only when none is injected.
const DEFAULT_DEPS = {
  readConnection, writeConnection, eventConnection: events.eventConnection,
  // The flow writer (11/23/26, flow_writer/PLAN.md): one environment's client, made on first use. Nothing is signed or
  // sent until a write asks for it (lib/write.js `via`), after the approval check. Tests hand in a fake.
  flowWriter: (host, opts) => require('./lib/flowwriter').client(host, opts),
  flowWriterConfig: () => require('./lib/flowwriter').loadConfig(),
  cli: realCli, io: realIo, guard: realGuard,
  fetchMain: (url) => checkin.fetchMainSync(url), // the review's own look at main (1.11.9); tests leave it out
  toolkitStatus: () => checkin.status(), // the health check's Toolkit line (1.11.9)
};

// The approval for one key (a plan id, or resolve-D-1003): the guard's ticket is USED UP as the command
// starts (blind review 10/8: checking first and taking at the write let a long merge or schema run, or the
// earlier plans of a batch, outlive the ticket, and logged that as the person's "cancel"). The ticket's
// clock therefore covers only the time the person took to answer. A batch takes all its tickets at once
// (runBatch) and hands them in as `deps.approved`. No good ticket: refused before anything is read.
// Since 1.11.10 the approval take() hands back is also kept on the run, and the write connection checks it on
// every write it sends (lib/write.js; guard_review/DESIGN.md §2a).
function approvalFor(deps, key, run = null) {
  if (deps.confirm) return deps.confirm;
  // Taken here (one plan, or a resolve), it is judged here too; runBatch judged a line of several as one.
  const r = deps.approved && deps.approved.has(key) ? deps.approved.get(key) : windowGate(deps, [key], new Map([[key, (deps.ticket || ticket).take(key)]])).get(key);
  if (r.window) throw new ApplyRefused(`this change was let through inside a Donor App Dev window, and ${r.window}. Run the apply again; Claude Code will ask.`, 'window_refused');
  if (!r.ok) throw new ApplyRefused(ticket.refusalText(r.why, r), r.why === 'expired' ? 'approval_expired' : 'no_approval');
  if (run) run.approval = r.approval;
  if (r.approval.w === undefined) return () => ({ approved: true });
  // Inside a window nobody looks at the change, so the window judges it AGAIN here, on what the apply just worked out from fresh
  // reads (`view`): a flow turned on since the plan, say. A kind that hands over no view is refused (review round 6).
  return ({ view } = {}) => {
    const why = r.covers(view);
    if (why) throw new ApplyRefused(`this change was let through inside a Donor App Dev window, and the window does not cover it as it is now (${why}). The window is closed. Nothing was written. Run the apply again; Claude Code will ask.`, 'window_refused');
    return { approved: true };
  };
}

// A line the guard let through inside a Donor App Dev window (its tickets name the window, `w`) is judged ONCE, before its first
// write: every ticket good and naming the same window, that window open, every plan as signed and covered, the person still the
// one who opened it and still an admin of Donor App Dev, read live. After that a window ending stops nothing part-way. Any
// miss refuses the whole line; when it is about the plans or the person, the window named is closed too.
function windowGate(deps, ids, got) {
  const named = ids.map((id) => got.get(id)).filter((r) => r && r.ok && r.approval && r.approval.w !== undefined);
  if (!named.length) return got;
  const w = named[0].approval.w;
  const refuse = (why, end = false) => {
    if (end) { try { devWindow.close(w); } catch { /* it still ends on its own */ } }
    return new Map(ids.map((id) => [id, { ok: false, window: `${why}${end ? '. The window is closed' : ''}` }]));
  };
  if (named.length !== ids.length || named.some((r) => r.approval.w !== w)) return refuse('not every change on this line was approved under the same window');
  const { envs, access } = config();
  const now = devWindow.read({ envs });
  if (!now.ok) return refuse(`the window cannot be used now (${now.why})`);
  if (now.win.id !== w) return refuse('that window was replaced by another');
  let plans;
  try {
    plans = ids.map((id) => { const p = loadPlan(id); if (!p.intact) throw new Error('this plan file was changed after it was made'); return p.record; });
  } catch (e) { return refuse(e.message); }
  const why = devWindow.whyLineAsks(plans, { win: now.win, envs });
  if (why) return refuse(`the window does not cover it (${why})`, true);
  let me;
  let level;
  try {
    const dv = deps.readConnection(envs[devWindow.ENV].host);
    me = whoAmI(dv);
    level = accessFor(resolveAccess(access, dv, devWindow.ENV), me.email, devWindow.ENV).level;
  } catch (e) { return refuse(`your access could not be read just before the change (${String((e && e.message) || e).slice(0, 200)})`); }
  if (me.systemuserid !== now.win.person.systemuserid) return refuse(`${now.win.person.fullname} opened it and you are signed in as ${me.fullname}`, true);
  if (!levels.atLeast(level, 'admin')) return refuse(`it takes toolkit admin access in ${envs[devWindow.ENV].name} and yours is now ${level}`, true);
  const covers = (view) => {
    const now2 = devWindow.whyNot(view, { win: now.win, envs });
    if (now2) { try { devWindow.close(w); } catch { /* it still ends on its own */ } }
    return now2;
  };
  return new Map(ids.map((id) => [id, { ...got.get(id), covers }]));
}

// window, window open, window close (1.11.61).
function cmdWindow(run, deps, args) {
  const { envs, access } = config();
  const env = devWindow.ENV;
  const name = envs[env] ? envs[env].name : 'Donor App Dev';
  const [verb] = args;
  if (args.length > 1 || (verb !== undefined && !['open', 'close'].includes(verb))) throw new Refusal('usage', 'window', ['window, window open or window close, with nothing after it: it is always two hours, and always Donor App Dev'], { exitCode: 2 });
  if (verb === undefined) {
    const s = devWindow.read({ envs });
    console.log(s.ok ? `\nA ${name} window is open until ${devWindow.at(s.win.expires)} (opened by ${s.win.person.fullname}, ${s.win.id}). Still asked one at a time: ${devWindow.STILL_ASKED}.\n`
      : `\nNo ${name} window: ${s.why}. Every change asks.\n`);
    return 0;
  }
  if (verb === 'close') {
    console.log(devWindow.close() ? `\nClosed. Every change to ${name} asks again.\n` : `\nNo ${name} window was open. Every change asks.\n`);
    return 0;
  }
  const no = (code, why) => { throw new Refusal(code, `opening a ${name} window`, [why], { nothing: 'opened' }); };
  run.env = env;
  const r = (deps.ticket || ticket).take(devWindow.KEY);
  if (!r.ok) no(r.why === 'expired' ? 'approval_expired' : 'no_approval', `it was not approved in Claude Code's permission prompt (${r.why}). Run "window open" as its own command and approve it there.`);
  if (!envs[env]) no('engine_bug', 'the toolkit\'s app list has no Donor App Dev');
  const dv = connect(run, deps, 'read', envs[env].host);
  const me = whoAmI(dv);
  run.person = me;
  const { level } = accessFor(resolveAccess(access, dv, env), me.email, env);
  if (!levels.atLeast(level, 'admin')) no('not_permitted', `it is only for a toolkit admin of ${name}; your access there is ${level}`);
  const win = devWindow.open({ person: me, host: envs[env].host, opened: r.approval.created });
  events.record(run, { kind: 'window opened', code: 'window_opened', headline: `${me.fullname} opened a ${name} window until ${devWindow.at(win.expires)}`, detail: `${win.id}: ${win.opened} to ${win.expires}` });
  run.reported = true; // counted, not a problem: finish() says nothing about it
  console.log(`\nOPEN until ${devWindow.at(win.expires)}: ordinary changes to ${name} run without asking. Still asked one at a time: ${devWindow.STILL_ASKED}. "window close" ends it early.\n`);
  return 0;
}

function configDir() {
  return process.env.SBRM_DV_CONFIG || path.join(__dirname, '..');
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^﻿/, ''));
}

// `access` is a READER, not data: who may write lives in each environment's Dataverse Write Access table
// (10/7, lib/access.js), read through the person's own connection once it exists. There is no access.json.
// warnRows: no cap on a change's size (ruled 10/7); over this many rows, pairs or objects it is flagged
// "Large change" at plan and in the pop-up (lib/severity.js).
function config() {
  const noNotes = (o) => Object.fromEntries(Object.entries(o).filter(([k]) => !k.startsWith('_')));
  const w = Number(toolkitConfig().warn_rows);
  return {
    envs: noNotes(readJson(path.join(configDir(), 'envs.json'))),
    access: (dv, env) => readAccess(dv, env),
    warnRows: Number.isInteger(w) && w > 0 ? w : 50,
  };
}

// A refusal raised by the CLI itself. `nothing` says what did not happen ("planned" / "written").
class Refusal extends Error {
  // `written`, when given, replaces "Nothing was <nothing>." for a stop after some writes (resolve part-way, 1.11.54).
  constructor(code, title, reasons, { nothing = code === 'usage' ? 'done' : 'planned', exitCode = 1, written = null } = {}) {
    super(`${title}: ${reasons.join(' ')}`);
    this.name = 'Refusal';
    this.code = code;
    this.title = title;
    this.reasons = reasons;
    this.nothing = nothing;
    this.written = written;
    this.exitCode = exitCode;
  }
}

function loadJob(file, envs) {
  let raw;
  try {
    raw = readJobText(fs.readFileSync(file, 'utf8')); // refuses a key written twice, which JSON.parse drops in silence
  } catch (e) {
    return { errors: [`cannot read ${file} as JSON: ${e.message}`] };
  }
  // Ten kinds: rows (CONTRACT.md §2a), merge (DESIGN.md §8c), schema and component (§10e), setting (1.11.12), role (1.11.13),
  // appuser and securityrole (1.11.31), duperule (1.11.36), command (1.11.43).
  if (raw && raw.kind === 'merge') return merge.validateMergeJob(raw, { envs });
  const app = raw && appKind(raw.kind);
  return app ? app.validate(raw, { envs }) : validateJob(raw, { envs });
}

function jobRefusal(errors) {
  const code = errors.some((e) => /^intent does not match/.test(e)) ? 'intent_mismatch' : 'invalid_job';
  return new Refusal(code, 'the job file is not valid', errors);
}

// Client information stays in the Microsoft tenant (lib/safety.js). Returns a refusal reason or null.
function storeExposure() {
  const s = gitExposure(home());
  return s.exposed
    ? `the engine's store (${home()}) is inside a git-tracked folder (${s.repo}); plans and logs hold client records. Point SBRM_DV_HOME outside it.`
    : null;
}

function jobExposure(file, envInfo) {
  if (!envInfo.hipaa) return null;
  const s = gitExposure(file);
  return s.exposed
    ? `this job file is for the ${envInfo.name}, which holds HIPAA client records, and it sits in a git-tracked folder (${s.repo}). Client information never goes where git can carry it. Save the job file in ${path.join(home(), 'jobs')} instead, and delete this copy.`
    : null;
}

function refuseIfExposed(reasons, nothing) {
  const r = reasons.filter(Boolean);
  if (r.length) throw new Refusal('client_info_exposed', 'client information would be exposed', r, { nothing });
}

function connect(run, deps, kind, host) {
  const dv = kind === 'write' ? deps.writeConnection(host, undefined, { approval: () => run.approval, flowWriter: deps.flowWriter || null }) : deps.readConnection(host);
  run.connected = true;
  return dv;
}

// The client id this computer's flow writer settings name, for a plan (null when there are none or they cannot be read:
// the plan then refuses an act_as job, saying so). Non-secret.
function flowWriterClientIdFor(deps) {
  return () => {
    try { const c = deps.flowWriterConfig ? deps.flowWriterConfig() : null; return c ? c.client : null; } catch { return null; }
  };
}

function cmdCheck(run, deps, file) {
  const { envs } = config();
  const { errors, job } = loadJob(file, envs);
  if (errors.length) throw jobRefusal(errors);
  run.env = job.env;
  refuseIfExposed([jobExposure(file, envs[job.env])]);
  const app = appKind(job.kind);
  console.log(job.kind === 'merge'
    ? `\nThe job file is valid: merge ${job.pairs.length} pair(s) of ${job.table} (${envs[job.env].name}).`
    : app ? `\nThe job file is valid: an ${app.label} in the ${envs[job.env].name}.`
      : `\nThe job file is valid: ${job.mode} ${job.rows.length} row(s) in ${job.table} (${envs[job.env].name}).`);
  console.log('Live checks (access, columns, targets, duplicates) run at `plan`.\n');
  return 0;
}

// A read connection to ANOTHER environment, for the "tried in Donor App Dev first?" check (lib/proven.js).
function readEnvFor(run, deps, envs) {
  const conns = {};
  return (env) => conns[env] || (conns[env] = deps.readConnection(envs[env].host));
}

function cmdPlan(run, deps, file) {
  const { envs, access, warnRows } = config();
  const { errors, job } = loadJob(file, envs);
  if (errors.length) throw jobRefusal(errors);
  run.env = job.env;
  refuseIfExposed([storeExposure(), jobExposure(file, envs[job.env])]);
  const dv = connect(run, deps, 'read', envs[job.env].host);
  if (job.kind === 'merge') return planMergeCmd(run, dv, job, { envs, access, warnRows });
  const app = appKind(job.kind);
  if (app) return planAppCmd(run, dv, job, app, { envs, access, warnRows, readEnv: readEnvFor(run, deps, envs), flowWriterClientId: flowWriterClientIdFor(deps) });
  const planned = planJob(dv, job, { envs, access, warnRows });
  // A delete plan is async (the linked-record inventory reads in parallel).
  return planned && typeof planned.then === 'function' ? planned.then((p) => reportPlan(run, p)) : reportPlan(run, planned);
}

function reportPlan(run, plan) {
  run.person = plan.identity;
  const { id, file: planFile } = savePlan(plan);
  run.planId = id;
  console.log('\n' + summary(plan));
  console.log(`\nPlan ${id} saved (${planFile}).`);
  console.log(`Every change, row by row: node "${path.resolve(__filename)}" show ${id}`);
  console.log(`To write it: node "${path.resolve(__filename)}" apply ${id}`);
  console.log('Nothing has been written. Apply asks for approval in Claude Code; only a Yes there writes.\n');
  return 0;
}

// An app development plan (DESIGN.md §10): kind schema or component.
async function planAppCmd(run, dv, job, app, ctx) {
  const plan = await app.plan(dv, job, ctx);
  run.person = plan.identity;
  const { id, file: planFile } = savePlan(plan);
  run.planId = id;
  console.log('\n' + app.summary(plan));
  console.log(`\nPlan ${id} saved (${planFile}).`);
  console.log(`Every change in full: node "${path.resolve(__filename)}" show ${id}`);
  console.log(`To write it: node "${path.resolve(__filename)}" apply ${id}`);
  console.log('Nothing has been changed. Apply asks for approval in Claude Code; only a Yes there writes.\n');
  return 0;
}

// A merge plan (async: the inventory reads run in parallel).
async function planMergeCmd(run, dv, job, { envs, access, warnRows }) {
  const plan = await merge.planMerge(dv, job, { envs, access, warnRows });
  run.person = plan.identity;
  const { id, file: planFile } = savePlan(plan);
  run.planId = id;
  console.log('\n' + merge.mergeSummary(plan));
  console.log(`\nPlan ${id} saved (${planFile}).`);
  console.log(`Every pair, record by record: node "${path.resolve(__filename)}" show ${id}`);
  console.log(`To merge: node "${path.resolve(__filename)}" apply ${id}`);
  console.log('Nothing has been merged. Apply asks for approval in Claude Code; only a Yes there merges.\n');
  return 0;
}

// Undo of a merge (DESIGN.md §8f): the rebuild, planned from the merge's Write Log entry.
async function planUnmergeCmd(run, dv, entry, mergeId, note, { envs, access }) {
  const plan = await merge.planUnmerge(dv, entry, { envs, access });
  run.person = plan.identity;
  const { id, file: planFile } = savePlan(plan);
  run.planId = id;
  console.log(`\nUndo of merge plan ${mergeId}${note}:\n`);
  console.log(merge.unmergeSummary(plan));
  console.log(`\nPlan ${id} saved (${planFile}).`);
  console.log(`To write it: node "${path.resolve(__filename)}" apply ${id}`);
  console.log('Nothing has been written. Apply asks for approval in Claude Code; only a Yes there writes.\n');
  return 0;
}

async function applyMergeCmd(run, deps, id, record, file) {
  const { access } = config();
  const fn = record.kind === 'unmerge' ? merge.applyUnmerge : merge.applyMerge;
  const res = await fn(record, { access, connect: (host) => connect(run, deps, 'write', host), confirm: deps.confirm, sleep: deps.sleep }, { id, file, fs });
  run.person = res.person;
  const logged = log.writeEntry(res.entry, res.dv);
  run.wroteLog = true;
  if (res.outcome === 'cancelled') {
    console.log(`\nCancelled. Nothing was ${record.kind === 'unmerge' ? 'written' : 'merged'}. The plan is kept: apply it again, or make a new one.`);
  } else {
    const verb = record.kind === 'unmerge' ? ['written', 'not written'] : ['merged', 'not merged'];
    console.log(`\n${res.outcome.toUpperCase()}: ${res.written} ${verb[0]}, ${res.rows.length - res.written} ${verb[1]}${log.unverified(res)}, ${res.left_out.length} left out.\n`);
    for (const r of res.rows) console.log(`  ${r.outcome === 'written' ? 'OK ' : '!! '} ${r.name}${r.outcome === 'written' ? '' : `  ${r.outcome}`}${r.note ? `  (${r.note})` : ''}`);
  }
  console.log(logged.rowOk
    ? `\nLogged in Dataverse: Dataverse Write Log row "${logged.key}"${record.kind === 'merge' ? ' (both records in full as they were, and every moved record)' : ` (undoes plan ${record.reverts_plan_id})`}.`
    : `\nNOT logged in Dataverse yet (${logged.error || 'unknown error'}). The row is parked on this machine and retried at the next apply here.`);
  console.log(`Local copy: ${logged.local}\n`);
  { const pl = planLeftLine(res); if (pl) console.log(`${pl}\n`); }
  if (!logged.rowOk) events.record(run, { kind: 'parked', code: 'parked', headline: `Write Log row for merge plan ${id} could not be written: ${logged.error || 'unknown error'}` });
  return res.outcome === 'applied' ? 0 : 1;
}

// One row of an app change's result. A row that landed with a note (a duplicate rule still publishing) shows it.
function appRowLine(r) {
  if (r.outcome !== 'written') return `  !!  ${r.name}  ${r.outcome}`;
  return `  OK  ${r.name}${r.note ? `  (${r.note})` : ''}`;
}

// Apply an app development plan (DESIGN.md §10). Same shape as a merge apply: the module re-checks, shows
// the pop-up and writes; this writes the log entry it hands back.
async function applyAppCmd(run, deps, id, record, file, app) {
  // `envs` rides along (11/30/26): the flow writer's role check needs to know which environments are dev copies.
  const { access, envs } = config();
  const res = await app.apply(record, { access, envs, connect: (host) => connect(run, deps, 'write', host), confirm: deps.confirm }, { id, file, fs });
  run.person = res.person;
  const logged = log.writeEntry(res.entry, res.dv);
  run.wroteLog = true;
  if (res.outcome === 'cancelled') {
    console.log(`\nCancelled. Nothing was changed.${res.entry.note ? ` (${res.entry.note})` : ''} The plan is kept: apply it again, or make a new one.`);
  } else {
    console.log(`\n${res.outcome.toUpperCase()}: ${res.written} done, ${res.rows.length - res.written} not done${log.unverified(res)}, ${res.left_out.length} left out.\n`);
    for (const r of res.rows) console.log(appRowLine(r));
  }
  console.log(logged.rowOk
    ? `\nLogged in Dataverse: Dataverse Write Log row "${logged.key}"${record.reverts_plan_id ? ` (undoes plan ${record.reverts_plan_id})` : ''}.`
    : `\nNOT logged in Dataverse yet (${logged.error || 'unknown error'}). The row is parked on this machine and retried at the next apply here.`);
  console.log(`Local copy: ${logged.local}\n`);
  { const pl = planLeftLine(res); if (pl) console.log(`${pl}\n`); }
  if (!logged.rowOk) events.record(run, { kind: 'parked', code: 'parked', headline: `Write Log row for plan ${id} could not be written: ${logged.error || 'unknown error'}` });
  return res.outcome === 'applied' ? 0 : 1;
}

function readLocal(id) {
  const logDir = dir('log');
  for (const f of fs.readdirSync(logDir).filter((x) => x.endsWith('.md'))) {
    try {
      const hit = readEntries(path.join(logDir, f)).find((e) => e.plan_id === id && e.outcome !== 'cancelled');
      if (hit) return hit;
    } catch { /* unreadable file: skip */ }
  }
  return null;
}

// Opt-in apps this computer does not use, so nobody looked there (1.11.62).
const notUsed = (envs) => Object.keys(envs).filter((k) => !appsLib.inUse(k));
const notSearched = (envs, id) => notUsed(envs).map((k) => `Not searched, because this computer does not use it: the ${envs[k].name}. If the change was made there: revert ${id} ${k}.`);

// The env a plan wrote to: the local log on this machine first, then each env's log table.
function locate(run, deps, id, envs) {
  const local = readLocal(id);
  if (local && envs[local.env]) return { env: local.env, local };
  // A refused row (duplicate key, entry naming another plan, wrong creator) is kept and reported when no env has a good
  // entry (1.11.53 review round 3 F1): swallowing it told the person no applied entry existed, hiding the row.
  // An app that could not be read is kept too (1.11.55, pool #LfP397x6xXm9g2q9): "no applied entry in any environment's log"
  // is only true when every app was read.
  let refused = null;
  const unread = [];
  const not = notSearched(envs, id);
  for (const env of Object.keys(envs)) {
    if (!appsLib.inUse(env)) continue; // opt-in, not used here (1.11.62): said below, whatever the answer
    let entry = null;
    try { entry = findEntry(connect(run, deps, 'read', envs[env].host), id); } catch (e) {
      if (e instanceof PlanRefused) refused = refused || e;
      else unread.push({ env, why: String((e && e.message) || e).slice(0, 200) });
      entry = null;
    }
    if (entry) return { env, entry };
  }
  if (!unread.length) {
    if (refused) throw not.length ? new PlanRefused([...refused.reasons, ...not], refused.code) : refused;
    return null;
  }
  const apps = `these apps could not be read: ${unread.map((u) => `the ${envs[u.env].name} (${u.why})`).join('; ')}.`;
  const named = `If the change was made in one of them, name the app: ${unread.map((u) => `revert ${id} ${u.env}`).join(', or ')}.`;
  // A refused row does not hide the apps nobody could look in: both are said (1.11.55 C1 review F8).
  if (refused) throw new PlanRefused([...refused.reasons, `Also, ${apps}`, named, ...not], refused.code);
  throw new Refusal('undo_app_unread', 'the undo', [`no applied entry for plan ${id} was found, but ${apps}`, named, ...not]);
}

// Undo of an app change: the module plans it from the log entry (DESIGN.md §10e).
async function planAppRevertCmd(run, dv, entry, id, note, app, ctx) {
  const plan = await app.revert(dv, entry, ctx);
  run.person = plan.identity;
  const { id: planId, file: planFile } = savePlan(plan);
  run.planId = planId;
  console.log(`\nUndo of plan ${id}${note}:\n`);
  console.log(app.summary(plan));
  console.log(`\nPlan ${planId} saved (${planFile}).`);
  console.log(`To write it: node "${path.resolve(__filename)}" apply ${planId}`);
  console.log('Nothing has been changed. Apply asks for approval in Claude Code; only a Yes there writes.\n');
  return 0;
}

function cmdRevert(run, deps, id, envArg) {
  const { envs, access, warnRows } = config();
  if (!PLAN_ID.test(id)) throw new Refusal('usage', 'the undo', [`not a plan id: ${id}`], { exitCode: 2 });
  if (envArg && !envs[envArg]) throw new Refusal('usage', 'the undo', [`unknown env "${envArg}"; one of: ${Object.keys(envs).join(', ')}`], { exitCode: 2 });
  refuseIfExposed([storeExposure()]);
  const found = envArg ? { env: envArg } : locate(run, deps, id, envs);
  if (!found) throw new Refusal('nothing_to_undo', 'the undo', [`no applied entry for plan ${id} in any environment's log or this machine's local log`, ...notSearched(envs, id)]);
  run.env = found.env;
  const dv = connect(run, deps, 'read', envs[found.env].host);
  // The Dataverse row is the record of what happened; this machine's local copy covers a row
  // that is still parked here waiting to land.
  let entry = found.entry || findEntry(dv, id);
  let note = '';
  if (!entry) {
    entry = found.local || readLocal(id);
    if (entry) note = " (read from this machine's local log: its Dataverse row has not landed yet)";
  }
  // The entry must belong to the environment it was read from: an undo plans, checks access and writes in
  // ONE environment (10/7 final re-verify: a mismatched entry read access from the wrong app's list).
  if (entry && entry.env !== found.env) {
    throw new Refusal('not_permitted', 'the undo', [`the log entry for plan ${id} says it ran in "${entry.env}" but was found in "${found.env}"; nothing was planned. Ask Dylan.`]);
  }
  if (entry && entry.mode === 'merge') return planUnmergeCmd(run, dv, entry, id, note, { envs, access });
  const app = entry && appKind(entry.mode);
  if (app) return planAppRevertCmd(run, dv, entry, id, note, app, { envs, access, warnRows, readEnv: readEnvFor(run, deps, envs), flowWriterClientId: flowWriterClientIdFor(deps) });
  const res = planRevert(dv, entry, { envs, access, warnRows });
  run.person = res.plan.identity;
  const jobFile = path.join(dir('jobs'), `revert-${id}.json`);
  fs.writeFileSync(jobFile, JSON.stringify(res.raw, null, 2), 'utf8');
  const { id: planId, file: planFile } = savePlan(res.plan);
  run.planId = planId;
  console.log(`\nUndo of plan ${id}${note}:\n`);
  console.log(summary(res.plan));
  console.log(`\nPlan ${planId} saved (${planFile}). Undo job: ${jobFile}`);
  console.log(`Every change, row by row: node "${path.resolve(__filename)}" show ${planId}`);
  console.log(`To write it: node "${path.resolve(__filename)}" apply ${planId}`);
  console.log('Nothing has been written. Apply asks for approval in Claude Code; only a Yes there writes.\n');
  return 0;
}

function cmdShow(run, deps, id) {
  run.planId = id;
  const { record, intact } = loadPlan(id);
  run.env = record.env;
  run.person = record.identity;
  if (!intact) console.log('\n!! This plan file was changed after it was made. It will be refused at apply.\n');
  const app = appKind(record.kind);
  console.log('\n' + (record.kind === 'merge' ? merge.mergeDetail(record, { id }) : record.kind === 'unmerge' ? merge.unmergeSummary(record) : app ? app.detail(record, { id }) : detail(record, { id })) + '\n');
  if (!intact) {
    events.record(run, { kind: 'refused', code: 'plan_tampered', headline: `Plan ${id} was changed after it was made (seen by show)` });
    return 1;
  }
  return 0;
}

function cmdApply(run, deps, id) {
  const { record } = loadPlan(id); // a missing plan refuses here, before anything else
  run.planId = id;
  run.env = record.env;
  deps = { ...deps, confirm: approvalFor(deps, id, run) };
  const finished = inflight(id, record);
  log.setApproval(run.approval && run.approval.w ? `window ${run.approval.w}` : null);
  const done = () => { log.setApproval(null); finished(); };
  let out;
  try { out = applyAny(run, deps, id); } catch (e) { done(); throw e; }
  return out && typeof out.then === 'function' ? out.then((v) => { done(); return v; }, (e) => { done(); throw e; }) : (done(), out);
}

function applyAny(run, deps, id) {
  const { access } = config();
  run.planId = id;
  // ONE read: the record applied is the record whose signature is checked (1.11.39 review F1; it read the file again
  // for `intact`, so a change between the reads was applied unsigned).
  const { record, intact, file } = loadPlan(id);
  run.env = record.env;
  run.person = record.identity; // provisional: apply refuses a different signed-in person
  refuseIfExposed([storeExposure()], 'written');
  // The server written to is the one the toolkit names for the plan's app, never only the plan's word for
  // it (10/7 third pass: a plan could say "Donor App" and point at another environment's host).
  const { envs: knownEnvs } = config();
  if (!knownEnvs[record.env] || knownEnvs[record.env].host !== record.host || knownEnvs[record.env].name !== record.app) {
    throw new ApplyRefused(`this plan's app (${record.app || '?'}) and server (${record.host || '?'}) do not match the toolkit's list for "${record.env}". Make a new plan.`, 'plan_tampered');
  }
  if (record.kind === 'merge' || record.kind === 'unmerge') {
    if (!intact) throw new ApplyRefused('this plan file was changed after it was made. Make a new plan.', 'plan_tampered');
    return applyMergeCmd(run, deps, id, record, file);
  }
  const app = appKind(record.kind);
  if (app) {
    if (!intact) throw new ApplyRefused('this plan file was changed after it was made. Make a new plan.', 'plan_tampered');
    return applyAppCmd(run, deps, id, record, file, app);
  }
  // The record applied is the one read above, whose app and server were just checked (pool #6j3P6hpjQpwcCRCr, the
  // 1.11.39 F1 sibling): applyPlan reading the file again could apply a copy whose server was never checked.
  const res = applyPlan(id, { access, connect: (host) => connect(run, deps, 'write', host), confirm: deps.confirm, loaded: { record, intact, file } });
  // A delete apply is async (its linked-record re-check reads in parallel); everything else is not.
  return res && typeof res.then === 'function' ? res.then((r) => reportApply(run, id, r)) : reportApply(run, id, res);
}

// An apply in flight leaves a marker in the store's pending folder until it returns. A marker an hour old
// means the run was cut off part-way (a command time limit, a closed laptop): the next run of the engine on
// this machine files it as a signal event, so Dylan sees which plan to check (10/7 third pass: a killed
// apply left no Write Log entry at all).
// It is also the plan's CLAIM (1.11.54 C1 review r2 F7, ruled in by Dylan 12/15/26): made exclusively, before the plan is
// loaded to apply, so a second apply of the same plan while this one runs is refused; one that cannot be made stops the
// apply. The plan is loaded AFTER the claim, so a run that waited its turn meets the spent marker.
function inflight(id, record) {
  const file = path.join(dir('pending'), `inflight--${id}.marker`);
  try { fs.writeFileSync(file, JSON.stringify({ plan_id: id, env: record.env, app: record.app, kind: record.kind, table: record.table, started: new Date().toISOString() }), { encoding: 'utf8', flag: 'wx' }); } catch (e) {
    if (e && e.code === 'EEXIST') {
      let since = '';
      try { since = ` (started ${new Date(JSON.parse(fs.readFileSync(file, 'utf8')).started).toLocaleString('en-US')})`; } catch { /* said without the time */ }
      throw new ApplyRefused(`plan ${id} is already being applied on this machine${since}, so this second run did nothing. If that run is still going, wait for it. If it was cut off, read what it changed and make a new plan for what is missing; this plan is never run twice.`, 'already_running');
    }
    throw new ApplyRefused(`this machine could not note that plan ${id} is being applied (${(e && (e.code || e.message)) || 'unknown error'}: ${file}), so nothing was written: without that note a second run could write it twice.`, 'crash');
  }
  return () => { try { fs.rmSync(file, { force: true }); } catch { /* best effort */ } };
}

function reportInterrupted(run) {
  let files = [];
  try { files = fs.readdirSync(dir('pending')).filter((f) => f.startsWith('inflight--')); } catch { return; }
  for (const f of files) {
    const p = path.join(dir('pending'), f);
    try {
      if (Date.now() - fs.statSync(p).mtimeMs < 6 * 3600 * 1000) continue; // six hours: longer than any apply (schema runs stop at 25 min)
      const m = JSON.parse(fs.readFileSync(p, 'utf8'));
      // Cut off is spent: the plan is never applied again once this marker goes. If that cannot be noted, the marker stays
      // (it still refuses the plan) and the next run tries again (1.11.54 C1 review r4 F1).
      if (!markSpentId(m.plan_id)) continue;
      events.record(run, { kind: 'interrupted', code: 'interrupted', env: m.env, headline: `An apply of plan ${m.plan_id} (${m.kind} on ${m.table} in the ${m.app}) was cut off part-way on this machine; check what landed (it may have no Write Log entry)` });
      fs.rmSync(p, { force: true });
    } catch { /* leave it for the next run */ }
  }
}

// The guard could not run on this machine (1.11.6, DESIGN.md §11, candidate 3): guard/run.sh's fallback leaves
// one plain line per call in events/guard_down.log (it may have no node to do more). Each engine run turns
// what is there into ONE open item and removes the file; the rename is the claim, so two runs cannot both.
function reportGuardDown(run) {
  const file = path.join(dir('events'), 'guard_down.log');
  if (!fs.existsSync(file)) return;
  const claimed = `${file}.${process.pid}.claimed`;
  try { fs.renameSync(file, claimed); } catch { return; }
  try {
    const rows = fs.readFileSync(claimed, 'utf8').split('\n').filter(Boolean).map((l) => l.split('\t'));
    if (!rows.length) return;
    const reasons = [...new Set(rows.map((r) => r[1] || 'unknown'))];
    const tools = [...new Set(rows.map((r) => r[2]).filter(Boolean))];
    events.record(run, {
      kind: 'guard could not run', code: 'guard_down', env: 'machine',
      headline: `The guard could not run on this machine ${rows.length} time(s) (${reasons.join('; ')}): it fell back to blocking anything that names Dataverse`,
      detail: [
        `First: ${rows[0][0]}   Last: ${rows[rows.length - 1][0]}   Calls: ${rows.length}`,
        `Why: ${reasons.join('; ')}`, `Tools: ${tools.join(', ') || 'not known'}`, '',
        'Fix: /dataverse-setup (or start Claude Code from a terminal where node works); then doctor.', '',
        'Last 50 lines (time, why, tool):', ...rows.slice(-50).map((r) => `  ${r.join('  ')}`),
      ].join('\n'),
    });
  } catch { /* the file is gone either way; the next fallback call starts a new one */ } finally {
    fs.rmSync(claimed, { force: true });
  }
}

// A plan file left behind after a write (store.spendPlanFile): the write and its log stand; say so plainly.
function planLeftLine(r) {
  return r && r.plan_left ? `WARNING: ${r.plan_left}` : '';
}

function reportApply(run, id, res) {
  run.person = res.person || run.person;
  run.wroteLog = true; // the Write Log entry is this outcome's record (applied, with problems, or cancelled)
  if (res.outcome === 'cancelled') {
    console.log(`\nCancelled. Nothing was written.${res.note ? ` (${res.note})` : ''} The plan is kept: apply it again, or make a new one.`);
  } else {
    console.log(`\n${res.outcome.toUpperCase()}: ${res.written} written, ${res.failed} not written${log.unverified(res)}, ${res.left_out.length} left out.\n`);
    for (const r of res.rows) console.log(`  ${r.outcome === 'written' ? 'OK ' : '!! '} ${r.name}  ${r.id}${r.outcome === 'written' ? '' : `  ${r.outcome}`}`);
  }
  console.log(res.logged.rowOk
    ? `\nLogged in Dataverse: Dataverse Write Log row "${res.logged.key}".`
    : `\nNOT logged in Dataverse yet (${res.logged.error || 'unknown error'}). The row is parked on this machine and retried at the next apply here.`);
  if (res.logged.flushed) console.log(`Also landed ${res.logged.flushed} earlier parked log row(s).`);
  console.log(`Local copy: ${res.logged.local}\n`);
  { const pl = planLeftLine(res); if (pl) console.log(`${pl}\n`); }
  if (!res.logged.rowOk) {
    events.record(run, { kind: 'parked', code: 'parked', headline: `Write Log row for plan ${id} could not be written: ${res.logged.error || 'unknown error'}` });
  }
  return res.outcome === 'applied' ? 0 : 1;
}

function cmdWhoami(run, deps, env, rest = []) {
  const { envs, access } = config();
  if (!envs[env]) throw new Refusal('usage', 'whoami', [`unknown env "${env}"; one of: ${Object.keys(envs).join(', ')}`], { exitCode: 2 });
  const { pos, opt } = options(rest, ['as']);
  if (pos.length || (opt.as !== undefined && opt.as !== 'flowwriter')) throw new Refusal('usage', 'whoami', ['whoami <env> [--as flowwriter]'], { exitCode: 2 });
  run.env = env;
  if (opt.as === 'flowwriter') return whoamiFlowWriter(run, deps, env, envs, access);
  const dvW = connect(run, deps, 'read', envs[env].host);
  const me = whoAmI(dvW);
  run.person = me;
  const full = resolveAccess(access, dvW, env);
  const acc = accessFor(full, me.email, env);
  const mayMerge = levels.atLeast(acc.level, 'admin') || (levels.atLeast(acc.level, 'write') && (((full.people || {})[me.email] || {}).merge || {})[env] === true);
  console.log(`\n${me.fullname} <${me.email}> in the ${envs[env].name}`);
  console.log(`  shared-path access: ${acc.level} (${levels.PLAIN[acc.level]})${mayMerge ? '; may merge' : ''}\n`);
  return 0;
}

// whoami <env> --as flowwriter (11/23/26, flow_writer/PLAN.md T9's first step): the flow writer signs in (Windows signs
// its client assertion; Entra hands back a token, whose claims are checked) and sends the ONE fixed read, GET WhoAmI. It
// runs without an approval ticket only because that read is fixed and changes nothing: it goes straight through
// lib/flowwriter.js, whose routes refuse anything else without a ticket. The person's own connection then reads which
// application user the environment's flowwriter row names, so the answer says whether the two agree. Prints ids and
// names only, never the token.
async function whoamiFlowWriter(run, deps, env, envs, access) {
  if (typeof deps.flowWriter !== 'function') throw new Refusal('not_permitted', 'whoami --as flowwriter', ['this toolkit has no flow writer on this computer'], { nothing: 'sent' });
  let fw;
  try { fw = deps.flowWriter(envs[env].host, {}); } catch (e) { throw new Refusal('not_permitted', 'whoami --as flowwriter', [e.message], { nothing: 'sent' }); }
  run.connected = true;
  let who;
  try { who = await fw.whoAmI(); } catch (e) { throw new Refusal('flowwriter_unavailable', 'whoami --as flowwriter', [e.message], { nothing: 'sent' }); }
  const userId = String((who && who.UserId) || '').toLowerCase();
  const c = fw.claims ? fw.claims() : null;
  console.log(`\nThe flow writer (client id ${fw.clientId}) in the ${envs[env].name}`);
  console.log(`  Dataverse user: ${userId || 'not returned'}`);
  if (c) console.log(`  token: tenant ${c.tid}, client ${c.client}, audience ${c.aud}${c.oid ? `, object id ${c.oid}` : ''}`);
  // The certificate's days left (PLAN.md "Pieces to build"; review 11/30 F5/F12): a warning from 30 days.
  const cert = fw.certificate ? fw.certificate() : null;
  if (cert && cert.notAfter) {
    const days = Math.floor((Date.parse(cert.notAfter) - Date.now()) / 86400000);
    console.log(`  certificate: expires ${String(cert.notAfter).slice(0, 10)} (${Number.isFinite(days) ? `${days} days left` : 'date unreadable'})${Number.isFinite(days) && days <= 30 ? '  !! renew it: make a new certificate and upload it to the app before this date, or every write sent as the flow writer stops' : ''}`);
  }
  // What the environment's own list says (the person's sign-in, reads only).
  try {
    const dv = connect(run, deps, 'read', envs[env].host);
    const { flowWriters } = require('./lib/access');
    const ids = flowWriters(resolveAccess(access, dv, env), env);
    if (!ids.length) console.log('  Write Access list: no "flowwriter" row in this app yet');
    else if (ids.length > 1) console.log(`  Write Access list: more than one "flowwriter" row (${ids.join(', ')}); there must be one`);
    else if (ids[0] !== String(fw.clientId).toLowerCase()) console.log(`  Write Access list: names client id ${ids[0]}, NOT this computer's ${fw.clientId}`);
    else {
      const u = (dv.get(`systemusers?$select=systemuserid,fullname,isdisabled&$filter=${encodeURIComponent(`applicationid eq ${ids[0]}`)}`).value || [])[0];
      const uid = u ? String(u.systemuserid || '').toLowerCase() : '';
      console.log(u ? `  Write Access list: names this app; its application user is ${u.fullname} (${uid})${uid === userId ? ', the same user the token reads as' : `, NOT the user the token reads as (${userId})`}${u.isdisabled ? ', DISABLED' : ''}` : '  Write Access list: names this app, but the app has no application user here');
      // The SAME lookup plan and apply use (build-out 11/30/26; C2 review round 3 F8; build-out review F20): one
      // application user, enabled, not the person, and its roles held directly and through teams.
      if (u && uid) {
        const { isDevCopy, teamRolesOf } = require('./lib/access');
        try {
          const t = require('./lib/component').flowWriterTarget(dv, resolveAccess(access, dv, env), env, whoAmI(dv), envs[env].name, String(fw.clientId).toLowerCase(), isDevCopy(envs, env), teamRolesOf(envs, env));
          console.log(t.why ? `  !! Plan and apply would refuse: ${t.why}` : `  Security roles (direct and through teams): ${t.roles.join(', ')}; plan and apply accept them`);
        } catch (e) {
          console.log(`  Security roles: could not be checked (${String(e && e.message).slice(0, 160)}); plan and apply refuse until they can be`);
        }
      }
    }
  } catch (e) {
    console.log(`  Write Access list: could not be read (${String(e.message).slice(0, 160)})`);
  }
  console.log('');
  return 0;
}

// flowwriter setup --tenant <guid> --client <guid> --thumbprint <40 hex> (11/23/26): stores the three NON-SECRET values
// that say who the flow writer is and which certificate in Cert:\CurrentUser\My signs for it, in this computer's store
// (config/flowwriter.json). The person runs it once, in their own terminal; nothing is sent anywhere. On Windows no
// certificate is touched; on a Mac (1.11.50) the keychain is asked whether the key can be exported, and nothing is
// signed. `flowwriter show` prints what is stored.
function cmdFlowWriter(run, deps, args) {
  const fwlib = require('./lib/flowwriter');
  const [verb, ...rest] = args;
  const usage = 'flowwriter setup --tenant <tenant id> --client <client id> --thumbprint <40 hex> | flowwriter show';
  if (verb === 'show') {
    if (rest.length) throw new Refusal('usage', 'flowwriter', [usage], { exitCode: 2 });
    let c;
    try { c = fwlib.loadConfig(); } catch (e) { throw new Refusal('invalid_job', 'flowwriter show', [e.message], { nothing: 'done' }); }
    console.log(c ? `\nFlow writer on this computer: tenant ${c.tenant}, client id ${c.client}, certificate thumbprint ${c.thumbprint}${c.saved ? ` (saved ${c.saved})` : ''}${c.helper ? `\n  Mac helper: ${c.helper.path} (SHA-256 ${c.helper.sha256.slice(0, 12)}..., protocol ${c.helper.protocol})` : ''}\n` : '\nNo flow writer is set up on this computer.\n');
    return 0;
  }
  if (verb !== 'setup') throw new Refusal('usage', 'flowwriter', [usage], { exitCode: 2 });
  const { pos, opt } = options(rest, ['tenant', 'client', 'thumbprint']);
  if (pos.length || [opt.tenant, opt.client, opt.thumbprint].some((v) => typeof v !== 'string')) throw new Refusal('usage', 'flowwriter', [usage], { exitCode: 2 });
  // On a Mac (1.11.50; lib/flowwriter.js setupMac, review F1 + F4, 12/7/26): the three values are checked before anything
  // is written, the key must refuse every export (Dylan 12/7/26), and only then is this release's keychain helper copied
  // into the store's bin folder and recorded with the three values (MAC_RESULTS question 3, 12/4/26). Nothing is signed.
  // Windows runs exactly the 1.11.49 lines below (review round 2: Windows behaviour and messages unchanged).
  const onMac = fwlib.IO.platform === 'darwin';
  let saved;
  if (onMac) {
    try { saved = fwlib.setupMac({ tenant: opt.tenant, client: opt.client, thumbprint: opt.thumbprint }); } catch (e) {
      if (e && e.usage) throw new Refusal('usage', 'flowwriter setup', [e.message, usage], { exitCode: 2, nothing: 'saved' });
      throw new Refusal('invalid_job', 'flowwriter setup', [e.message], { nothing: e && e.copied ? 'saved to the settings' : 'saved' });
    }
  } else {
    try { saved = fwlib.saveConfig({ tenant: opt.tenant, client: opt.client, thumbprint: opt.thumbprint }); } catch (e) {
      throw new Refusal('usage', 'flowwriter setup', [e.message, usage], { exitCode: 2, nothing: 'saved' });
    }
  }
  const helper = saved.helper;
  // The key check a Mac setup passed, in the helper's own words (1.11.51, Daian's 12/7/26 pre-merge note: a pass printed
  // nothing). Windows prints nothing new.
  if (onMac) {
    const k = saved.keyCheck;
    console.log(`\nKey checked in this Mac's login keychain: not exportable (extractable ${k.extractable}, clear export ${k.clear}, wrapped export ${k.wrapped}).`);
  }
  console.log(`\nSaved the flow writer for this computer (${saved.file}):`);
  console.log(`  tenant ${saved.config.tenant}, client id ${saved.config.client}, certificate thumbprint ${saved.config.thumbprint}`);
  if (onMac) {
    console.log(`  Mac helper copied to ${helper.path} (SHA-256 ${helper.sha256.slice(0, 12)}..., protocol ${helper.protocol}).`);
    console.log('  These name the app, the key and the helper; they are not secrets. The private key stays in the login keychain.');
  } else {
    console.log('  These name the app and the certificate; they are not secrets. The private key stays in Windows.');
  }
  console.log('  Check it: whoami <env> --as flowwriter\n');
  return 0;
}

// snapshot <env> <set> <id>: READ a view, form, sitemap, flow or web resource as it stands now and save its definition
// for editing (DESIGN.md §10e). The hash goes into the component job's `snapshot_hash`, so a plan made from
// this read is refused if anyone changes the component in between. Nothing is written to Dataverse.
function cmdSnapshot(run, deps, args) {
  const [env, set, id] = args;
  const { envs } = config();
  const component = require('./lib/component');
  if (!envs[env] || !Object.prototype.hasOwnProperty.call(component.SETS, set) || !/^[0-9a-f-]{36}$/i.test(String(id || ''))) {
    throw new Refusal('usage', 'snapshot', [`snapshot <env> <set> <id>; env one of ${Object.keys(envs).join(', ')}; set one of ${Object.keys(component.SETS).join(', ')}; id the component's GUID`], { exitCode: 2 });
  }
  run.env = env;
  refuseIfExposed([storeExposure()]);
  const dv = connect(run, deps, 'read', envs[env].host);
  const snap = component.readSnapshot(dv, set, id.toLowerCase());
  // A flow holding a secret in plain text is never copied to disk (10/7 third pass): the same refusal as
  // its plan, naming where the secret sits, never its value.
  if (set === 'workflows' && snap.definition.clientdata) {
    let cd = null;
    try { cd = typeof snap.definition.clientdata === 'string' ? JSON.parse(snap.definition.clientdata) : snap.definition.clientdata; } catch { cd = null; }
    const where = cd ? component.flowSecrets(cd) : [];
    if (where.length) throw new Refusal('not_permitted', 'snapshot', [`the flow holds a secret in plain text (${where.join(', ')}); move it to a Secret environment variable first. Nothing was saved.`]);
  }
  const file = path.join(dir('jobs'), `snapshot-${env}-${set}-${snap.id}.json`);
  fs.writeFileSync(file, JSON.stringify({ env, set, ...snap }, null, 2), 'utf8');
  console.log(`\n${snap.name || snap.id} (${set}) in the ${envs[env].name}`);
  console.log(`  snapshot_hash: ${snap.hash}`);
  console.log(`  definition saved for editing: ${file}`);
  // A web resource's content is base64 in the definition; its decoded bytes are saved beside it as the file to edit
  // (the extension from its name), exactly as stored, line endings included. The job's `definition.content` is that
  // file's bytes as base64 again.
  if (set === 'webresourceset' && snap.definition.content) {
    const m = /\.(js|html?|css|xml)$/i.exec(String(snap.name || ''));
    const textFile = path.join(dir('jobs'), `snapshot-${env}-${set}-${snap.id}.content${m ? `.${m[1].toLowerCase()}` : '.txt'}`);
    fs.writeFileSync(textFile, Buffer.from(snap.definition.content, 'base64'));
    console.log(`  content saved for editing: ${textFile}`);
    console.log('  The job\'s definition.content is the edited file\'s bytes as base64 (one line, no spaces).');
  }
  console.log('Nothing was changed. Put the hash in the component job; a change made since this read refuses the plan.\n');
  return 0;
}

// query <app> <table> [--select a,b] [--filter "..."] [--orderby "..."] [--expand "..."] [--max N] [--csv] [--name x]:
// a READ-ONLY bulk read into a file for the person's Claude to process with a script (lib/query.js; 1.11.8, Dylan
// 10/9/26: "especially daian will need to do reads over hundreds of rows"). Only the count, columns and path are
// printed, never the rows. Same sign-in and permissions as every other read. Nothing is written to Dataverse.
const QUERY_USAGE = 'query <app> <table set> [--select col,col] [--filter "<OData filter>"] [--orderby "<col> desc"] [--expand "<nav>($select=...)"] [--max N] [--csv] [--name label]';

function cmdQuery(run, deps, args) {
  const query = require('./lib/query');
  const { pos, opt } = options(args, ['select', 'filter', 'orderby', 'expand', 'max', 'csv', 'name']);
  const [env, set, extra] = pos;
  const { envs } = config();
  const bad = query.validate({ env, set, opt, envs });
  if (extra !== undefined) bad.push(`unexpected "${extra}": put the query in --select / --filter / --orderby / --expand`);
  if (bad.length) throw new Refusal('usage', 'query', [...bad, QUERY_USAGE], { exitCode: 2, nothing: 'read' });
  run.env = env;
  const dir = query.readsDir();
  const exposed = query.exposure(dir);
  if (exposed) throw new Refusal('client_info_exposed', 'query', [exposed, 'Point SBRM_DV_READS at a folder outside git and OneDrive.'], { nothing: 'read' });
  // Every read command purges every kind of read file (1.11.42 review F5: a scan kept past 7 days otherwise).
  const purged = query.purge(dir) + require('./lib/image').purge(dir, query.KEEP_DAYS);
  const dv = connect(run, deps, 'read', envs[env].host);
  let result;
  try {
    result = query.read(dv, set, opt);
  } catch (e) {
    if (e instanceof DataverseError) throw new Refusal('bad_query', 'query', [e.message, 'Check the table set, column and filter names (the describe tool lists them).'], { nothing: 'read' });
    throw e;
  }
  const file = query.save(dir, { env, set, opt, result });
  const cols = query.columns(result.rows);
  console.log(`\nRead ${result.rows.length} rows of ${set} from the ${envs[env].name} into:\n  ${file}`);
  if (result.truncated) console.log(`  Stopped at --max ${result.max}: more rows exist. Narrow the filter or raise --max.`);
  if (result.hidden && result.hidden.length) console.log(`  Not shown or saved (a plain-text secret): ${[...new Set(result.hidden)].slice(0, 12).join('; ')}`);
  console.log(`  Columns (${cols.length}): ${cols.slice(0, 40).join(', ')}${cols.length > 40 ? ', ...' : ''}`);
  console.log(`Nothing was changed. Read the file with a script, not into the chat. Files in ${dir} are deleted after ${query.KEEP_DAYS} days${purged ? ` (${purged} older file(s) deleted now)` : ''}.\n`);
  return 0;
}

const IMAGE_USAGE = 'image <app> <table set> <image column> <record id> [<record id> ...] [--thumb]';

// A record's full-size image column into a file (1.11.42): READ-ONLY, through the plain Web API, so it needs no
// Copilot credits (the MCP read connection's file_download does). First use: a mail batch's check scans.
function cmdImage(run, deps, args) {
  const image = require('./lib/image');
  const query = require('./lib/query');
  const { pos, opt } = options(args, ['thumb']);
  const [env, set, column, ...ids] = pos;
  const { envs } = config();
  const bad = image.validate({ env, set, column, ids, envs });
  if (opt.thumb !== undefined && opt.thumb !== true) bad.push('--thumb takes no value');
  if (bad.length) throw new Refusal('usage', 'image', [...bad, IMAGE_USAGE], { exitCode: 2, nothing: 'read' });
  run.env = env;
  const dir = query.readsDir();
  const exposed = query.exposure(dir);
  if (exposed) throw new Refusal('client_info_exposed', 'image', [exposed, 'Point SBRM_DV_READS at a folder outside git and OneDrive.'], { nothing: 'read' });
  const purged = query.purge(dir) + image.purge(dir, query.KEEP_DAYS);
  const dv = connect(run, deps, 'read', envs[env].host);
  const results = image.readAll(dv, { env, set, column, ids, thumb: opt.thumb === true, dir });
  const saved = results.filter((r) => r.file);
  const none = results.filter((r) => r.none);
  const failed = results.filter((r) => r.problem);
  console.log(`\nRead ${saved.length} of ${ids.length} ${opt.thumb ? 'thumbnail' : 'full-size'} image(s) of ${set}.${column} from the ${envs[env].name}${saved.length ? ' into:' : '.'}`);
  for (const r of saved) console.log(`  ${r.file}  (${r.bytes} bytes, ${r.kind})`);
  if (none.length) console.log(`  No image on ${none.length} record(s): ${none.map((r) => r.id).join(', ')}`);
  for (const r of failed) console.log(`  NOT read ${r.id}: ${r.problem}`);
  console.log(`Nothing was changed. Open a file with the Read tool to look at it. Files in ${dir} are deleted after ${query.KEEP_DAYS} days${purged ? ` (${purged} older file(s) deleted now)` : ''}.\n`);
  return failed.length ? 1 : 0;
}

const GET_USAGE = 'get <app> "<Web API path>" [--all [--max N]] [--print] [--name label]   e.g. get donorapp "contacts?$select=fullname&$filter=statecode eq 0&$top=5"';

// Any GET of the app's Web API into a file (1.11.42): READ-ONLY, no Copilot credits (the MCP read tools spend them).
function cmdGet(run, deps, args) {
  const get = require('./lib/get');
  const query = require('./lib/query');
  const { pos, opt } = options(args, ['all', 'max', 'print', 'name']);
  const [env, raw, extra] = pos;
  const { envs } = config();
  const bad = get.validate({ env, raw, opt, envs });
  if (extra !== undefined) bad.push(`unexpected "${String(extra).slice(0, 60)}": put the whole path in ONE quoted argument`);
  if (bad.length) throw new Refusal('usage', 'get', [...bad, GET_USAGE], { exitCode: 2, nothing: 'read' });
  run.env = env;
  const dir = query.readsDir();
  const exposed = query.exposure(dir);
  if (exposed) throw new Refusal('client_info_exposed', 'get', [exposed, 'Point SBRM_DV_READS at a folder outside git and OneDrive.'], { nothing: 'read' });
  const purged = query.purge(dir) + require('./lib/image').purge(dir, query.KEEP_DAYS);
  const { path: p } = get.cleanPath(raw);
  const dv = connect(run, deps, 'read', envs[env].host);
  let result;
  try {
    result = get.read(dv, p, { all: opt.all === true, max: opt.max ? Number(opt.max) : get.DEFAULT_MAX });
  } catch (e) {
    if (e instanceof DataverseError) throw new Refusal('bad_query', 'get', [e.message, 'Check the path: the table set (plural), the column logical names and the filter.'], { nothing: 'read' });
    if (e && e.code === 'bad_next_link') throw new Refusal('bad_next_link', 'get', [e.message, 'Nothing was saved. Read fewer rows without --all, or narrow the filter.'], { nothing: 'read' });
    throw e;
  }
  const file = get.save(dir, { env, p, opt, result });
  console.log(`\nRead ${p.slice(0, 160)} from the ${envs[env].name}: ${get.describe(result)}.\n  Saved to: ${file}`);
  if (result.hidden && result.hidden.length) console.log(`  Not shown or saved (a plain-text secret): ${[...new Set(result.hidden)].slice(0, 12).join('; ')}`);
  if (opt.print) {
    const text = JSON.stringify(result.body, null, 1);
    if (text.length <= get.PRINT_MAX) console.log(text);
    else console.log(`  (--print skipped: the answer is ${text.length} characters, over ${get.PRINT_MAX}; read the file with a script.)`);
  }
  console.log(`Nothing was changed. Files in ${dir} are deleted after ${query.KEEP_DAYS} days${purged ? ` (${purged} older file(s) deleted now)` : ''}.\n`);
  return 0;
}

// Where an app still keeps a credential as plain text (1.11.58, the Key Vault card): READ ONLY, names only, nothing saved.
function cmdSecretsScan(run, deps, args) {
  const ss = require('./lib/secretsscan');
  const { pos } = options(args, []);
  const [env, extra] = pos;
  const { envs } = config();
  if (!env || !envs[env] || extra !== undefined) throw new Refusal('usage', 'secrets-scan', [`secrets-scan <app>: one of ${Object.keys(envs).join(', ')}`], { exitCode: 2, nothing: 'read' });
  run.env = env;
  const dv = connect(run, deps, 'read', envs[env].host);
  let r;
  try {
    r = ss.scan(dv);
  } catch (e) {
    if (e instanceof DataverseError) throw new Refusal('bad_query', 'secrets-scan', [e.message], { nothing: 'read' });
    throw e;
  }
  console.log(`\n${ss.report(r, envs[env].name)}\nNothing was changed.\n`);
  return r.clean ? 0 : 1;
}

// "--name value" options after the positional arguments.
function options(args, names) {
  const pos = [];
  const opt = {};
  for (let i = 0; i < args.length; i += 1) {
    const m = /^--([a-z-]+)$/.exec(args[i]);
    if (m && names.includes(m[1])) { opt[m[1]] = args[i + 1] === undefined || /^--/.test(args[i + 1]) ? true : args[(i += 1)]; }
    else if (m) throw new Refusal('usage', 'usage', [`unknown option --${m[1]}`], { exitCode: 2 });
    else pos.push(args[i]);
  }
  return { pos, opt };
}

function pendingLogCount() {
  return fs.readdirSync(dir('pending')).filter((f) => f.endsWith('.json')).length;
}

function toolkitConfig() {
  try { return readJson(path.join(configDir(), 'toolkit.json')); } catch { return {}; }
}

function cmdDoctor(run, deps, args = []) {
  const { envs, access } = config();
  const { opt } = options(args, ['apps']);
  let apps = null;
  if (opt.apps) {
    apps = String(opt.apps === true ? '' : opt.apps).split(',').map((s) => s.trim()).filter(Boolean);
    const unknown = apps.filter((a) => !envs[a]);
    if (!apps.length || unknown.length) throw new Refusal('usage', 'doctor', [`--apps takes app keys separated by commas, the apps you use: one that does not answer is a failure there, not a note; it does not narrow the check (\`apps <keys>\` does). One or more of: ${Object.keys(envs).join(', ')}${unknown.length ? ` (unknown: ${unknown.join(', ')})` : ''}`], { exitCode: 2 });
  }
  const dvs = {};
  const conn = (env) => dvs[env] || (dvs[env] = connect(run, deps, 'read', envs[env].host));
  // Apps this machine has written to (its local log): a no-answer there is a failure, not "fine".
  const used = [...new Set([...recentLocal(1000).map((e) => e.env), ...appsLib.used()].filter((x) => envs[x]))];
  // A machine that chose its apps (lib/apps.js, 1.11.1) is checked in those apps only, plus any it has
  // written to or that --apps names: each app checked is a sign-in, and on a Mac every one can pop up.
  const chosen = appsLib.read();
  if (chosen && !apps) apps = chosen.filter((a) => envs[a]);
  const checkEnvs = Object.fromEntries(Object.entries(envs).filter(([k]) => (apps || []).includes(k)
    || (appsLib.optIn(k) ? appsLib.inUse(k) : !chosen || chosen.includes(k) || used.includes(k))));
  const result = health.doctor({
    envs: checkEnvs, access, apps, cli: deps.cli, connect: conn, io: deps.io(), pin: toolkitConfig().cli_version || null, guard: deps.guard,
    toolkit: deps.toolkitStatus || null,
    // The flow writer's readiness (build-out 11/30/26): this computer's settings and certificate, and the lookup
    // plan and apply use. `allEnvs` says which environments are dev copies even when only some are checked.
    flowWriter: deps.flowWriterHealth || { status: () => require('./lib/flowwriter').status(), target: require('./lib/component').flowWriterTarget },
    allEnvs: envs,
    used,
    chosen: chosen ? chosen.filter((a) => envs[a]) : null,
    profiles: chosen ? (deps.authList || realAuthList)() : null,
    pending: () => ({ events: events.pendingCount(), logs: pendingLogCount(), parked: events.parkedCount(), parkedList: events.parkedList() }),
    sendPending: (reached) => {
      for (const env of reached) {
        events.flush(deps.eventConnection(envs[env].host), env);
        if (fs.readdirSync(dir('pending')).some((f) => f.startsWith(`${env}--`))) log.flushPending(deps.writeConnection(envs[env].host), env);
      }
    },
  });
  run.person = result.person;
  run.env = result.reached[0] || null;
  console.log(health.render(result));
  // "4 x Extra Dataverse connection; 2 x Extra Dataverse hook", not the same label four times.
  const counts = new Map();
  for (const c of result.failed) {
    const key = c.label.replace(/:.*$/, '');
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  const headline = result.failed.length
    ? `Health check: ${result.failed.length} problem(s): ${[...counts].map(([k, v]) => (v > 1 ? `${v} x ${k}` : k)).join('; ')}`
    : 'Health check: pass';
  // A health check is about the MACHINE: filed as env 'machine' (it still goes to the app that answered).
  events.record(run, { kind: 'health check', code: result.code, headline, env: 'machine' });
  return result.failed.length ? 1 : 0;
}

// The env a report belongs to: --env, the plan's, this machine's latest Write Log entry, else the first.
function reportEnv(envs, opt) {
  if (opt.env) {
    if (!envs[opt.env]) throw new Refusal('usage', 'report', [`unknown env "${opt.env}"; one of: ${Object.keys(envs).join(', ')}`], { exitCode: 2 });
    return opt.env;
  }
  if (opt.plan) {
    try { return loadPlan(opt.plan).record.env; } catch { /* applied or not on this machine */ }
    const e = readLocal(opt.plan);
    if (e && envs[e.env]) return e.env;
  }
  const latest = recentLocal(50).find((e) => envs[e.env] && appsLib.inUse(e.env));
  if (latest) return latest.env;
  const keys = Object.keys(envs).filter((k) => appsLib.inUse(k));
  return keys.find((k) => appsLib.opens(k)) || keys[0];
}

function recentLocal(n) {
  const logDir = dir('log');
  const all = [];
  for (const f of fs.readdirSync(logDir).filter((x) => x.endsWith('.md'))) {
    try { all.push(...readEntries(path.join(logDir, f))); } catch { /* skip */ }
  }
  return all.sort((a, b) => new Date(b.time) - new Date(a.time)).slice(0, n);
}

function recentEvents(n) {
  try {
    return fs.readFileSync(path.join(dir('events'), 'events.jsonl'), 'utf8').split('\n').filter(Boolean)
      .map((l) => JSON.parse(l)).slice(-n).reverse();
  } catch { return []; }
}

// Send what is waiting for this env and read back the number the table gave the event (null = still on
// this machine).
function sendAndNumber(run, deps, envs, env, ev) {
  try {
    const dv = connect(run, deps, 'read', envs[env].host);
    const sent = events.flush(deps.eventConnection(envs[env].host), env);
    if (sent.error) return null;
    const hit = (dv.get(`${events.EVENT_SET}?$select=sbrm_number&$filter=${encodeURIComponent(`sbrm_eventid eq '${ev.event_id}'`)}`).value || [])[0];
    return hit ? hit.sbrm_number : null;
  } catch { return null; /* stays on this machine; said by the caller */ }
}

function recentContext() {
  const recentBlocks = blocks.recent(5);
  return [
    'Recent events on this machine (newest first):',
    ...(recentEvents(5).map((e) => `  ${e.time}  ${e.kind}  ${e.reason_code || ''}  ${e.headline}`)),
    '', 'Recent writes on this machine (newest first):',
    ...(recentLocal(3).map((e) => `  ${e.time}  ${e.headline}  ${e.outcome}  plan ${e.plan_id}`)),
    '', 'Guard blocks on this machine, last 24 hours (newest first):',
    ...(recentBlocks.length ? recentBlocks.map(blocks.line) : ['  none']),
  ];
}

// `report --blocked <id> "<what Claude was doing>"` (1.11.6, DESIGN.md §11): filed by the person's Claude, on
// its own, when the guard blocked a call it judges legitimate. The block's own record (the call as the guard
// saw it, the rule, the folder, the version) is attached from this machine; the sentence is Claude's and is
// labelled so, never presented as the person's words. One report per block.
function reportBlock(run, deps, id, words, opt) {
  const b = blocks.find(id);
  if (!b) throw new Refusal('usage', 'report', [`no guard block ${id} is recorded on this machine (the id is in the block message: B-<date>-<time>-<6 letters>)`], { exitCode: 2 });
  const earlier = blocks.reported(id);
  if (earlier) {
    run.reported = true;
    console.log(`\nBlock ${id} was already reported (${earlier.time}). Nothing new was filed.\n`);
    return 0;
  }
  const { envs } = config();
  const env = b.env && envs[b.env] && appsLib.inUse(b.env) ? b.env : reportEnv(envs, opt);
  run.env = env;
  const said = words || '(Claude gave no description)';
  const context = [
    'Filed by the person\'s Claude after a guard block it judged legitimate. The description is Claude\'s, not the person\'s words.',
    `Claude's description: ${said}`, '',
    blocks.describe(b), '',
    ...recentContext(),
  ].join('\n');
  const ev = events.record(run, {
    kind: 'blocked by guard', code: 'false_block', words: `Claude: ${said}`,
    headline: `Guard block looks wrong [${b.rule}]: ${b.tool}, toolkit ${b.toolkit}`, detail: context, extra: { block_id: id, block_rule: b.rule },
  });
  run.reported = true;
  const number = sendAndNumber(run, deps, envs, env, ev);
  if (number) console.log(`\nReported as ${number}: the blocked call, the rule and the toolkit version are attached for Dylan.\n`);
  else console.log('\nReport saved on this machine; it is sent (and gets its number) the next time this machine reaches Dataverse.\n');
  return 0;
}

function cmdReport(run, deps, args) {
  const { pos, opt } = options(args, ['plan', 'env', 'blocked']);
  const words = pos.join(' ').trim();
  if (opt.blocked !== undefined) {
    if (opt.blocked === true) throw new Refusal('usage', 'report', ['name the block: report --blocked <block id> "<what you were doing>"'], { exitCode: 2 });
    return reportBlock(run, deps, String(opt.blocked), words, opt);
  }
  const { envs } = config();
  const env = reportEnv(envs, opt);
  run.env = env;
  if (opt.plan) run.planId = String(opt.plan);
  // Ruled 12/28/26 (Dylan): nobody is asked for words. The sentence is Claude's and is labelled so, as for a guard block.
  const said = words || '(Claude gave no description)';
  const context = ['Filed by the person\'s Claude, on its own. The description is Claude\'s, not the person\'s words.', `Claude's description: ${said}`, '', ...recentContext()].join('\n');
  const ev = events.record(run, { kind: 'report', code: 'report', words: `Claude: ${said}`, headline: `Report: "${said.slice(0, 150)}"`, detail: context });
  run.reported = true; // finish() stays quiet: this command says where the report went itself
  const number = sendAndNumber(run, deps, envs, env, ev);
  if (number) {
    console.log(`\nReported as ${number}. It carries your description, the recent runs on this machine and the versions. Dylan sees it in his review.\n`);
  } else {
    console.log('\nReport saved on this machine; it is sent (and gets its number) the next time this machine reaches Dataverse.\n');
  }
  return 0;
}

const LETTER_ENV = { D: 'donorapp', H: 'hgs', R: 'recovery', S: 'soberliving', F: 'fedev', E: 'default' };

// One environment's Write Log and events, in review's shape (createdby resolved to email + name).
function readEnvRows(dv, env, since) {
  const users = new Map();
  const who = (id) => {
    if (!id) return { email: null, name: 'unknown' };
    if (!users.has(id)) {
      try {
        const u = dv.get(`systemusers(${id})?$select=fullname,internalemailaddress`);
        users.set(id, { email: String(u.internalemailaddress || '').toLowerCase(), name: u.fullname });
      } catch { users.set(id, { email: null, name: id }); }
    }
    return users.get(id);
  };
  const win = encodeURIComponent(`createdon ge ${since}`);
  const logs = (dv.get(`sbrm_dataversewritelogs?$select=sbrm_planid,sbrm_name,sbrm_outcome,sbrm_written,sbrm_notwritten,sbrm_leftout,_createdby_value,createdon&$filter=${win}`).value || [])
    .map((r) => ({ env, ...who(r._createdby_value), time: r.createdon, planid: r.sbrm_planid, headline: r.sbrm_name, outcome: r.sbrm_outcome, written: r.sbrm_written, notwritten: r.sbrm_notwritten, leftout: r.sbrm_leftout }));
  const evFilter = encodeURIComponent(`createdon ge ${since} or sbrm_status eq 'open'`);
  const evs = (dv.get(`sbrm_dataverseevents?$select=sbrm_number,sbrm_name,sbrm_kind,sbrm_reasoncode,sbrm_signal,sbrm_status,sbrm_words,sbrm_planid,sbrm_versions,sbrm_machine,_createdby_value,createdon&$filter=${evFilter}`).value || [])
    .map((r) => ({ env, ...who(r._createdby_value), time: r.createdon, number: r.sbrm_number, kind: r.sbrm_kind, code: r.sbrm_reasoncode, signal: !!r.sbrm_signal, status: r.sbrm_status, headline: r.sbrm_name, words: r.sbrm_words, planid: r.sbrm_planid, versions: r.sbrm_versions, machine: r.sbrm_machine }));
  // Version check-ins (1.11.9, DESIGN.md §12d): the detail carries the versions; time is the server's.
  const ckFilter = encodeURIComponent(`sbrm_kind eq 'version check-in' and createdon ge ${since}`);
  const checkins = (dv.get(`sbrm_dataverseevents?$select=sbrm_detail,sbrm_machine,_createdby_value,createdon&$filter=${ckFilter}`).value || [])
    .map((r) => ({ env, ...who(r._createdby_value), time: r.createdon, machine: r.sbrm_machine, ...review.parseCheckin(r.sbrm_detail) }));
  return { logs, events: evs, checkins };
}

function cmdReview(run, deps, args) {
  const { opt } = options(args, ['days', 'brief']);
  const days = opt.days ? Number(opt.days) : 7;
  if (!Number.isInteger(days) || days < 1) throw new Refusal('usage', 'review', ['--days must be a whole number of days'], { exitCode: 2 });
  const { envs, access } = config();
  const now = new Date();
  // Read far enough back for the silence rule, whatever the window.
  const since = new Date(now - Math.max(days, 60) * 24 * 3600 * 1000).toISOString();
  const logs = [];
  const lists = [];
  const evs = [];
  const checkins = [];
  const notes = [];
  const skipped = notUsed(envs);
  const left = skipped.map((k) => `the ${envs[k].name}`).join(', ');
  for (const [env, info] of Object.entries(envs)) {
    if (skipped.includes(env)) continue;
    try {
      const dv = connect(run, deps, 'read', info.host);
      if (!run.env) run.env = env;
      const got = readEnvRows(dv, env, since);
      try { lists.push(resolveAccess(access, dv, env)); } catch (e) { notes.push(`Could not read the ${info.name} Write Access list: ${e.message.slice(0, 120)}`); }
      logs.push(...got.logs);
      evs.push(...got.events);
      checkins.push(...(got.checkins || []));
    } catch (e) {
      notes.push(`Could not read the ${info.name}: ${e.message.slice(0, 160)}`);
    }
  }
  const people = {};
  for (const r of [...logs, ...evs, ...checkins]) if (r.email) people[r.email] = r.name;
  // Main as the reviewer knows it: fetched now (5 s), else the review falls back to the newest version seen.
  const ck = checkin.settings();
  let main = null;
  try { main = deps.fetchMain ? deps.fetchMain(ck.release_url) : null; } catch (e) { main = { error: e.message }; }
  const s = review.summarize({ now, days, access: mergeAccessLists(lists), logs, events: evs, people, toolkit: blocks.toolkitVersion(),
    checkins, main, machineDays: ck.checkin_machine_days, pendingDays: ck.checkin_pending_days });
  if (opt.brief) console.log(review.brief(s) + (notes.length ? ` (${notes.length} app(s) could not be read)` : '') + (left ? ` (not read, not used on this computer: ${left})` : ''));
  else {
    console.log('\n' + review.render(s, { generatedBy: run.person ? run.person.fullname : null }));
    for (const n of notes) console.log(`\n!! ${n}`);
    if (left) console.log(`\nNot read, because this computer does not use it: ${left}.`);
    console.log('');
  }
  return notes.length === Object.keys(envs).length - skipped.length ? 1 : 0;
}

// `apps` shows, `apps donorapp,fedev` sets, `apps all` clears which apps this machine opens a read
// connection to (lib/apps.js, 1.11.1). Narrows reads only; grants nothing. Takes effect at the next start.
function cmdApps(run, deps, args) {
  const { envs } = config();
  const arg = (args[0] || '').trim();
  const optIn = (a) => appsLib.optIn(a);
  const added = () => appsLib.used().filter((a) => envs[a]).map((a) => ` The ${envs[a].name} is in use here too: it has no read connection, is part of the health check, an undo and the review, and is read with \`get ${a} ...\`.`).join('');
  if (!arg) {
    const now = appsLib.read();
    console.log(`\nRead connections on this machine: ${now ? now.filter((a) => !optIn(a)).map((a) => envs[a] ? envs[a].name : a).join(', ') || 'none' : 'every app'}.${added()}\n`);
    return 0;
  }
  if (arg === 'all') {
    appsLib.clear();
    console.log(`\nThis machine will connect to every app.${added()} Quit Claude Code completely and reopen it for this to take effect.\n`);
    return 0;
  }
  const list = [...new Set(arg.split(',').map((s) => s.trim()).filter(Boolean))];
  const unknown = list.filter((a) => !envs[a]);
  if (!list.length || unknown.length) throw new Refusal('usage', 'apps', [`apps <keys separated by commas> | all; one or more of: ${Object.keys(envs).join(', ')}${unknown.length ? ` (unknown: ${unknown.join(', ')})` : ''}`], { exitCode: 2, nothing: 'changed' });
  const { off, kept } = appsLib.choose(list);
  const said = [...off.map((a) => ` The ${envs[a].name} is no longer in use on this computer: the health check, an undo and the review leave it out.`),
    ...kept.map(([a, n]) => ` The ${envs[a].name} stays in use here: ${n} record${n === 1 ? ' still waits' : 's still wait'} to be sent there. Run \`doctor\`, then this again.`)].join('');
  console.log(`\nThis machine will connect to: ${list.filter((a) => !optIn(a)).map((a) => envs[a].name).join(', ') || 'no app'}.${said || added()} The other apps' connections stay switched off (nothing signs in to them).`
    + '\nQuit Claude Code completely and reopen it for this to take effect.\n');
  return 0;
}

const RESOLUTIONS = ['fixed', 'not a bug', 'access granted', "won't fix"];

// Several numbers close as one set (1.11.10; Dylan 10/14: "can we group some of these?"): one prompt, a
// ticket per number, all taken as the command starts (as runBatch does for plans). Same limits the guard
// asks under: at most 20, none twice, one app. One number behaves exactly as before.
const RESOLVE_MAX = 20;
const NUMBER_RE = /^[DHRSFE]-\d{4,}$/;

function cmdResolve(run, deps, args) {
  const { pos, opt } = options(args, ['fixed-in']);
  const numbers = [];
  while (numbers.length < pos.length && NUMBER_RE.test(String(pos[numbers.length]).toUpperCase())) numbers.push(String(pos[numbers.length]).toUpperCase());
  const [resolution, ...rest] = pos.slice(numbers.length);
  const note = rest.join(' ').trim();
  const okResolution = RESOLUTIONS.includes(resolution) || /^duplicate of [DHRSFE]-\d{4,}$/i.test(String(resolution || ''));
  const oneApp = new Set(numbers.map((x) => x[0])).size === 1;
  if (!numbers.length || numbers.length > RESOLVE_MAX || new Set(numbers).size !== numbers.length || !oneApp || !okResolution || !note) {
    throw new Refusal('usage', 'resolve', [`resolve <number> [<number> ...] <resolution> "<note>" [--fixed-in <version>]; number like D-1003 (at most ${RESOLVE_MAX}, none twice, all from one app); resolution one of: ${RESOLUTIONS.join(', ')}, "duplicate of D-1001"`], { exitCode: 2 });
  }
  const batch = numbers.length > 1;
  if (batch && !deps.confirm) deps = { ...deps, approved: new Map(numbers.map((x) => [`resolve-${x}`, (deps.ticket || ticket).take(`resolve-${x}`)])) };
  const { envs, access } = config();
  const env = LETTER_ENV[numbers[0][0]];
  if (!envs[env]) throw new Refusal('usage', 'resolve', [`${numbers[0]}: no ${env} in the toolkit's environment list`], { exitCode: 2 });
  run.env = env;
  // A batch with a number whose ticket is missing is refused before anything is read (as a batch apply is).
  if (batch && !deps.confirm) for (const x of numbers) approvalFor(deps, `resolve-${x}`, run);
  const dv = connect(run, deps, 'write', envs[env].host);
  const me = whoAmI(dv);
  run.person = me;
  if (!levels.atLeast(accessFor(resolveAccess(access, dv, env), me.email, env).level, 'admin')) {
    throw new Refusal('not_permitted', 'resolve', [`only a toolkit admin resolves (ruled 10/7); ${me.fullname} is not an admin in the ${envs[env].name}`], { nothing: 'changed' });
  }
  // Every number is looked up before anything is written: one that does not exist refuses the set.
  const items = [];
  for (const want of numbers) {
    const hits = dv.get(`${events.EVENT_SET}?$select=sbrm_dataverseeventid,sbrm_name,sbrm_status&$filter=${encodeURIComponent(`sbrm_number eq '${want}'`)}`).value || [];
    if (hits.length !== 1) throw new Refusal('not_found', 'resolve', [`${want}: ${hits.length ? 'more than one row has that number' : 'no such item'} in the ${envs[env].name}${batch ? ' (nothing in this set was closed)' : ''}`], { nothing: 'changed' });
    const id = hits[0].sbrm_dataverseeventid;
    const now = dv.get(`${events.EVENT_SET}(${id})?$select=sbrm_status,sbrm_name,sbrm_kind,sbrm_machine,_createdby_value,createdon`);
    if (now.sbrm_status !== 'open' && !batch) throw new Refusal('not_open', 'resolve', [`${want} is not open (status: ${now.sbrm_status || 'none'})`], { nothing: 'changed' });
    // A health check describes the machine NOW: resolving one also closes the same person's earlier open
    // checks on the same machine (the review folds them under it; the pop-up lists every number).
    const repeats = now.sbrm_kind !== 'health check' ? [] : (dv.get(`${events.EVENT_SET}?$select=sbrm_dataverseeventid,sbrm_number,sbrm_kind,sbrm_machine,_createdby_value,createdon&$filter=${encodeURIComponent("sbrm_status eq 'open'")}`).value || [])
      .filter((r) => r.sbrm_dataverseeventid !== id && r.sbrm_kind === 'health check' && r._createdby_value === now._createdby_value
        && (r.sbrm_machine || '') === (now.sbrm_machine || '') && new Date(r.createdon) < new Date(now.createdon))
      .sort((a, b) => new Date(a.createdon) - new Date(b.createdon));
    items.push({ want, id, now, repeats });
  }
  const body = { sbrm_status: 'resolved', sbrm_resolution: resolution.toLowerCase(), sbrm_resolutionnote: note };
  if (opt['fixed-in'] && opt['fixed-in'] !== true) body.sbrm_fixedinversion = String(opt['fixed-in']);
  const allRepeats = items.flatMap((it) => it.repeats.map((r) => r.sbrm_number)).filter((x) => !numbers.includes(x));
  const head = batch
    ? [`Resolve ${numbers.length} items in the ${envs[env].name}`, '', ...items.map((it) => `  ${it.want}  ${it.now.sbrm_name}${it.now.sbrm_status !== 'open' ? ' (already closed, will be skipped)' : ''}`)]
    : [`Resolve ${numbers[0]} in the ${envs[env].name}`, '', `  ${items[0].now.sbrm_name}`];
  const text = [...head, '', `Resolution: ${body.sbrm_resolution}`, `Note: ${note}`,
    ...(body.sbrm_fixedinversion ? [`Fixed in: ${body.sbrm_fixedinversion}`] : []),
    ...(allRepeats.length ? ['', `Also closes the same machine's earlier health checks: ${[...new Set(allRepeats)].join(', ')}`] : [])].join('\n');
  console.log(`\n${text}`);
  const title = batch ? `SBRM: resolve ${numbers.length} items?` : `SBRM: resolve ${numbers[0]}?`;
  const answer = approvalFor(deps, `resolve-${numbers[0]}`, run)({ summaryText: text, detailText: text, title });
  if (!answer.approved) { console.log(`\nCancelled. ${batch ? 'Every item is' : `${numbers[0]} is`} still open.\n`); return 1; }
  const closed = [];
  const skipped = [];
  const also = [];
  // 1.11.53 C1 review round 4 F4 (pool #6j9W5pqQ2h2VmF2r): an error once updates have started must say what closed,
  // not reach failure()'s "Nothing was written". `attempting` = the number in hand (an item, or one of a
  // health check's earlier runs: 1.11.54 C1 review F5); `sent` = its update was sent but not yet read back resolved (so
  // it may have closed); `gone` = an earlier run found already closed. Every number the approval named is in one group.
  let attempting = null;
  let sent = null;
  const gone = [];
  try {
    for (const { want, id, repeats } of items) {
      attempting = want;
      // Re-read just before writing: an earlier item's health-check fold, or someone else, may have closed it.
      const cur = dv.get(`${events.EVENT_SET}(${id})?$select=sbrm_status`);
      if (cur.sbrm_status !== 'open') { skipped.push(want); continue; }
      sent = want;
      dv.update(events.EVENT_SET, id, body, cur['@odata.etag']);
      const back = dv.get(`${events.EVENT_SET}(${id})?$select=sbrm_status,sbrm_resolution`);
      if (back.sbrm_status !== 'resolved') throw new Error(`it did not read back as resolved (status ${back.sbrm_status})`);
      sent = null;
      closed.push(want);
      for (const r of repeats) {
        attempting = r.sbrm_number;
        const rc = dv.get(`${events.EVENT_SET}(${r.sbrm_dataverseeventid})?$select=sbrm_status`);
        if (rc.sbrm_status !== 'open') { gone.push(r.sbrm_number); continue; }
        sent = r.sbrm_number;
        dv.update(events.EVENT_SET, r.sbrm_dataverseeventid, { ...body, sbrm_resolutionnote: `${note} (closed with ${want}: same machine, earlier run)` }, rc['@odata.etag']);
        const rb = dv.get(`${events.EVENT_SET}(${r.sbrm_dataverseeventid})?$select=sbrm_status`);
        if (rb.sbrm_status !== 'resolved') throw new Error(`it did not read back as resolved (status ${rb.sbrm_status})`);
        sent = null;
        also.push(r.sbrm_number);
      }
    }
  } catch (e) {
    const why = (e && e.message) || String(e);
    const lines = [closed.length ? `Closed before the failure: ${closed.join(', ')}.` : 'Nothing in this set was closed before the failure.'];
    if (also.length) lines.push(`Also closed: ${also.join(', ')}.`);
    if (sent) lines.push(`${sent} may have closed: its update was sent, but ${why}. Check it in the review before resolving it again.`);
    else if (attempting && [...closed, ...also].includes(attempting)) lines.push(`Stopped reading ${attempting} again: ${why}`);
    else if (attempting) lines.push(`${attempting} was not changed: ${why}`);
    const every = items.flatMap((it) => [it.want, ...it.repeats.map((r) => r.sbrm_number)]);
    const left = [...new Set(every)].filter((x) => x !== attempting && ![...closed, ...also, ...skipped, ...gone].includes(x));
    if (left.length) lines.push(`Not attempted: ${left.join(', ')}.`);
    const already = [...new Set([...skipped, ...gone])].filter((x) => x !== attempting && ![...closed, ...also].includes(x));
    if (already.length) lines.push(`Skipped (already closed): ${already.join(', ')}.`);
    throw new Refusal(e instanceof DataverseError ? 'dataverse_error' : 'crash', 'resolve stopped part-way', lines,
      { written: closed.length || also.length || sent ? 'Part of it was written: see below.' : 'Nothing was written.' });
  }
  const alsoText = also.length ? ` Also closed: ${also.join(', ')}.` : '';
  if (!batch) {
    console.log(`\n${numbers[0]} resolved: ${body.sbrm_resolution}. Recorded on the item (resolved by ${me.fullname}).${alsoText}\n`);
  } else {
    console.log(`\nResolved ${closed.length} of ${numbers.length}: ${closed.join(', ') || 'none'} (${body.sbrm_resolution}, by ${me.fullname}).${alsoText}`
      + `${skipped.map((x) => `\nSkipped ${x}: already closed.`).join('')}\n`);
  }
  return 0;
}

const USAGE = 'usage: dataverse-write.js check|plan <job.json> | show <plan-id> | apply <plan-id> [<plan-id> ...] | revert <plan-id> [env] | whoami <env> [--as flowwriter] | flowwriter setup --tenant <id> --client <id> --thumbprint <40 hex> | flowwriter show | snapshot <env> <set> <id> | doctor [--apps a,b] | report "<words>" | review [--days N] [--brief] | resolve <number> [<number> ...] <resolution> "<note>" | apps [a,b | all] | query <app> <table> [--select ...] [--filter ...] [--max N] [--csv] | image <app> <table> <column> <record id> [...] [--thumb] | get <app> "<Web API path>" [--all] [--print] | secrets-scan <app>';

function dispatch(run, deps, argv) {
  const [cmd, arg, arg2] = argv;
  const need = (x) => { if (!x) throw new Refusal('usage', 'usage', [USAGE], { exitCode: 2 }); return x; };
  switch (cmd) {
    case 'check': return cmdCheck(run, deps, need(arg));
    case 'plan': return cmdPlan(run, deps, need(arg));
    case 'show': return cmdShow(run, deps, need(arg));
    case 'whoami': return cmdWhoami(run, deps, need(arg), argv.slice(2));
    case 'flowwriter': return cmdFlowWriter(run, deps, argv.slice(1));
    case 'snapshot': return cmdSnapshot(run, deps, argv.slice(1));
    case 'apply': return cmdApply(run, deps, need(arg));
    case 'window': return cmdWindow(run, deps, argv.slice(1));
    case 'revert': return cmdRevert(run, deps, need(arg), arg2);
    case 'doctor': return cmdDoctor(run, deps, argv.slice(1));
    case 'report': return cmdReport(run, deps, argv.slice(1));
    case 'review': return cmdReview(run, deps, argv.slice(1));
    case 'resolve': return cmdResolve(run, deps, argv.slice(1));
    case 'apps': return cmdApps(run, deps, argv.slice(1));
    case 'query': return cmdQuery(run, deps, argv.slice(1));
    case 'image': return cmdImage(run, deps, argv.slice(1));
    case 'get': return cmdGet(run, deps, argv.slice(1));
    case 'secrets-scan': return cmdSecretsScan(run, deps, argv.slice(1));
    default: throw new Refusal('usage', 'usage', [USAGE], { exitCode: 2 });
  }
}

// ---- the one place a refusal or crash is printed and recorded ----

function failure(run, e) {
  let kind = 'refused';
  let code = e && e.code;
  let headline;
  let exitCode = 1;
  if (e instanceof Refusal) {
    console.log(e.written ? `\nSTOPPED: ${e.title}. ${e.written}\n` : `\nREFUSED: ${e.title}. Nothing was ${e.nothing}.\n`);
    for (const r of e.reasons) console.log(`  ${r}`);
    console.log('');
    headline = `Refused (${e.title}): ${e.reasons[0] || ''}`;
    exitCode = e.exitCode;
  } else if (e instanceof PlanRefused) {
    console.log('\nREFUSED: the plan. Nothing was planned.\n');
    for (const r of e.reasons) console.log(`  ${r}`);
    console.log('');
    headline = `Refused: ${e.reasons[0] || ''}`;
  } else if (e instanceof ApplyRefused) {
    console.log(`\nREFUSED: ${e.message}\nNothing was written.\n`);
    headline = `Refused at apply: ${e.message.split('\n')[0]}`;
  } else if (code === 'access_unreadable') {
    console.log(`\nREFUSED: ${e.message}\nNothing was written.\n`);
    headline = `Refused: ${e.message.split('(')[0].trim()}`;
  } else if (code === 'no_plan') {
    console.log(`\nREFUSED: ${e.message}\nNothing was written.\n`);
    headline = `Refused: ${e.message}`;
  } else if (code === 'cli_missing' || code === 'cli_blocked') {
    kind = 'setup problem';
    console.log(`\nERROR: ${e.message}\nNothing was written.\n`);
    headline = e.message;
  } else if (e instanceof DataverseError) {
    kind = 'crash';
    code = 'dataverse_error';
    console.log(`\nERROR from Dataverse: ${e.message}\nNothing was written.\n`);
    headline = `Dataverse error: ${e.message}`;
  } else {
    kind = 'crash';
    code = 'crash';
    console.log(`\nERROR: ${e && e.message}\nNothing was written.\n`);
    headline = `Unexpected error: ${e && e.message}`;
  }
  const detailText = run.output.join('\n') + (kind === 'crash' && e && e.stack ? `\n\n${e.stack}` : '');
  // `check` is Claude's own file-level lint before a plan: its refusals are not events (10/7 review: four
  // throwaway checks queued four events for the review). A crash in check is still recorded. `query` (1.11.8)
  // likewise: a misspelt column or filter is Claude iterating on a read, not something for Dylan's review. `image`
  // and `get` (1.11.42) are reads too. Only a REFUSAL is left out: a crash, and a setup problem such as a missing
  // Dataverse CLI, are recorded for every command, as the skill tells the person (1.11.42 review round 2 R5).
  if (!(/^(?:check|query|image|get)(?:\s|$)/.test(run.command || '') && kind === 'refused')) events.record(run, { kind, code: code || 'unclassified', headline, detail: detailText });
  return exitCode;
}

// Send what is waiting, through the connection this run already proved works. Never changes the
// outcome: a send failure leaves the events on this machine for the next run.
function finish(run, deps) {
  let sent = null;
  if (run.connected && run.env && events.pendingFor(run.env).length) {
    try {
      const { envs } = config();
      if (envs[run.env] && appsLib.inUse(run.env)) sent = events.flush(deps.eventConnection(envs[run.env].host), run.env);
    } catch (e) {
      sent = { sent: 0, left: 1, error: e.message };
    }
  }
  if (run.events.length && !run.reported) {
    // A skipped file (it failed on its own while later ones sent) may be this run's own event: not landed.
    const own = new Set(run.events.map(events.pendingName));
    const landed = sent && !sent.error && !(sent.skipped || []).some((f) => own.has(f)) && !(sent.parked || []).some((f) => own.has(f));
    console.log(landed
      ? "(Recorded for Dylan's review.)"
      : "(Recorded for Dylan's review: saved on this machine, and sent the next time it can reach Dataverse. If it's urgent, message Dylan.)");
  }
  return sent;
}

// Returns the exit code, or a Promise of it when the command is async (merges). Sync commands behave
// exactly as before; either way every refusal and crash goes through failure() and finish().
function runCli(argv, deps = DEFAULT_DEPS) {
  const run = events.newRun(argv);
  reportInterrupted(run); // an earlier apply on this machine that was cut off part-way
  reportGuardDown(run); // the guard could not run here since the last engine run
  const original = console.log;
  console.log = (...a) => { run.output.push(a.join(' ')); original(...a); };
  const done = (code) => {
    try {
      finish(run, deps);
    } finally {
      console.log = original;
    }
    module.exports.lastRun = run;
    return code;
  };
  let result;
  try {
    result = dispatch(run, deps, argv);
  } catch (e) {
    try { result = failure(run, e); } catch (e2) { console.log = original; throw e2; }
  }
  if (result && typeof result.then === 'function') {
    return result.then((code) => code, (e) => failure(run, e)).then(done, (e) => { console.log = original; throw e; });
  }
  return done(result);
}

// `apply <id> <id> ...` (1.11.0, ruled 10/8: one approval may cover several plans): Claude Code asks once
// for the whole line and the guard mints a ticket per plan; each plan then runs as its own apply, in the
// order given, with its own run, refusals and Write Log entry. Exit code: the worst of them.
async function runBatch(argv, deps = DEFAULT_DEPS) {
  if (argv[0] !== 'apply' || argv.length <= 2) return runCli(argv, deps);
  let worst = 0;
  const ids = argv.slice(1);
  // Every plan's ticket is taken NOW, so a long first plan cannot make the last one's expire.
  if (!deps.confirm) deps = { ...deps, approved: windowGate(deps, ids, new Map(ids.map((id) => [id, (deps.ticket || ticket).take(id)]))) };
  for (const [i, id] of ids.entries()) {
    console.log(`\n=== Plan ${i + 1} of ${ids.length}: ${id}`);
    worst = Math.max(worst, await runCli(['apply', id], deps));
  }
  return worst;
}

if (require.main === module) {
  // A WRITE from the real command line uses the real store and settings, never a moved one: a plan file
  // in a folder the guard does not protect could have been edited (10/7 review). Tests drive runCli()
  // in-process with their own temp store; that path is not this one.
  const verb = process.argv[2];
  // The same for the CLI it writes through (10/7 final re-verify: a substitute "CLI" named by the override
  // sees every request after the pop-up and could change the server or the body).
  if ((['apply', 'resolve'].includes(verb) || (verb === 'window' && process.argv[3] === 'open')) && (process.env.SBRM_DV_HOME || process.env.SBRM_DV_CONFIG || process.env.SBRM_DATAVERSE_CLI)) {
    console.log(`\nREFUSED: ${verb} runs only with the engine's own store, settings and Dataverse CLI (SBRM_DV_HOME / SBRM_DV_CONFIG / SBRM_DATAVERSE_CLI are set). Nothing was written.\n`);
    process.exit(1);
  }
  Promise.resolve()
    .then(() => runBatch(process.argv.slice(2)))
    .then((code) => { process.exitCode = code; })
    .catch((e) => {
      // Only reachable if recording itself failed (the store cannot be written).
      console.error(`\nERROR: ${e.message}\nNothing more was written. (This could not be recorded either.)\n`);
      process.exitCode = 1;
    });
}

module.exports = { main: runCli, runCli, runBatch, Refusal, planLeftLine, appRowLine, lastRun: null };
