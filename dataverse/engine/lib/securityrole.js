'use strict';
// SBRM security roles (kind "securityrole", 1.11.31; Dylan 10/21/26: "Why cant we just do this through the
// toolkit?"). Every job on the SBRM server gets its own NARROW role (ruled per-consumer 10/19 + 10/21, Mail Sorting
// Guide AUTOMATION.md): Read on exactly the tables it reads, nothing else. On 10/21 the first ones had to be made by
// hand in the Power Platform admin center, outside the Write Log. This kind creates one SBRM role from an explicit
// privilege list, and its undo deletes it.
//
//   plan   checks the name is free, finds the root business unit (a role made there is copied to every business unit
//          by Dataverse), and resolves every table's privileges from its metadata, depth checked. Reads only.
//   apply  re-reads all of it, shows the pop-up, creates the role, reads the privileges Dataverse gives every new
//          role (its baseline), adds the asked-for privileges, and reads them all back.
//   log    the role id, the privileges asked for, the baseline and what was read back; revert deletes the role, only
//          while nobody holds it and its privileges are what the apply left.
//
// Rules (Dylan 11/9/26, with the build): Read unless the job says "writes": true. Never here: Create, Write, Delete,
// Assign or Share at organization depth; anything but Read on the security and code tables (roles, users, teams,
// business units, field security, solutions, flows, plug-ins, web resources, the Write Log); a name outside SBRM's
// "#_ " form. Giving the role to someone is kind "role" (an application user by `app_user`).
//
// The ONE exception (1.11.48; Dylan 12/1/26: "I rule a one role exception so the toolkit can create the role"): the
// role the SBRM Toolkit Flow Writer app holds to turn on and edit flows (Shared Dataverse Write\flow_writer\PLAN.md).
// Only a role named exactly FLOW_WRITER_ROLE may hold, besides what any role may: write, append and appendto on flows
// (table workflow) at user or businessunit depth, never wider (every person who makes flows and SBRM App Admin sit in
// the root business unit in all five apps, read 12/1/26, so the flows it acts on are in reach), and the two privileges
// that belong to no table, prvFlow and prvWorkflowExecution, which Dataverse gives only at organization depth (a job
// names them as {privilege, depth}). Nothing else is lifted: no create, delete, assign or share on flows, nothing on the
// other security and code tables, nothing for any other name. Action "remove" cannot take these off (flows stay a
// protected table there); to change the role, revert it (deletes it while nobody holds it) and make it again.
//
// Action "remove" (1.11.43; Dylan 11/20/26, "Build both into the toolkit", after an operator clicked New on the
// shelter waitlist and hit a duplicate): take privileges OFF an EXISTING SBRM role, e.g. Create on one table so its
// New button disappears for everyone who holds the role. Job: `role` (the existing "#_ " role's name) + `remove`
// ([{table, access}]). The plan names who holds the role and every OTHER role that gives the same privilege (a holder
// of one of those keeps it: privileges add up across roles). Apply removes exactly those, and the read-back must show
// them gone and every other privilege where it was. Undo ("restore") gives back exactly what that apply removed, at
// the depth it was held, while the role is still as the apply left it: the ONE place this kind adds write-class
// access at organization depth, and only as a restore of a logged removal, named privilege by privilege in the prompt.
// Never: a Microsoft (managed) role, System Administrator / Customizer, or the security and code tables.
//
// Action "add" (1.11.52; Dylan 12/8/26, "Can't we add this to be able to do this through the toolkit?" then "yes",
// after a case manager's guest merge was refused for want of HMIS and note access): give privileges TO an existing SBRM
// role, the mirror of "remove". Job: `role` + `add` ([{table, access, depth}]). Only privileges the role does not hold
// (changing a depth is not built). The depth rule for an existing role (Dylan 12/8/26): create, write and append at
// organization depth ONLY on an organization-owned table that takes no narrower depth (there is no narrower choice);
// on every other table they go at businessunit or narrower; delete, assign and share at businessunit or narrower,
// never wider. Read and appendto at any depth the table takes. Never the security and code tables, a Microsoft role, or
// the Flow Writer role (made again, not edited). The plan names who gains it, a team's members included, and gives each
// organization-wide create/write/append its own prompt line. Undo takes off exactly what the add gave, while the role
// is as the add left it (it plans as a "remove"; that undo's undo is the existing "restore"). The new-role rule (no
// write-class access at organization depth) is unchanged.

const { whoAmI, accessFor, PlanRefused } = require('./resolve');
const { resolveAccess } = require('./access');
const { ApplyRefused } = require('./apply');
const { planTooOld, STALE_TEXT, spendPlanFile } = require('./store');
const { DataverseError, isTimeout } = require('./cli');
const { nextPath } = require('./query');
const { GUID } = require('./contract');
const { atLeast } = require('./levels');
const severity = require('./severity');

const CONTRACT = 'sbrm-dv-job/1';
const MAX_AGE_MS = 24 * 3600 * 1000;
// A throw after the write was answered is the read-back's, never "failed" (pool #6j9WcPGC4QJ4w96r, 12/14/26).
const READ_BACK_FAILED = (e) => `read-back failed: the write went through but could not be read back: ${e.message}. Read it before doing anything else`;
const MAX_TABLES = 50;
const TOP_KEYS = new Set(['contract', 'kind', 'env', 'name', 'description', 'privileges', 'writes', 'role', 'remove', 'add', 'source', 'reason', 'intent']);
const PRIV_KEYS = new Set(['table', 'access', 'depth', 'privilege']);
const REMOVE_KEYS = new Set(['table', 'access']);
const ADD_KEYS = new Set(['table', 'access', 'depth']);
// "add" (Dylan 12/8/26): organization-wide only on an organization-owned table; delete, assign and share never wider
// than businessunit.
const ORG_ONLY_ON_ORG_TABLES = new Set(['create', 'write', 'append']);
const NEVER_WIDE = new Set(['delete', 'assign', 'share']);
// The one named exception (Dylan 12/8/26, "Org-wide, named exception"): Document Locations is user-owned but Dataverse
// offers its write and append only at user or organization depth, and a guest merge must re-point every guest's rows.
// A row is a pointer to a SharePoint folder; changing one touches neither the files nor their SharePoint permissions.
// Write and append only, organization only, and only while the table still offers nothing between (checked live).
const ORG_WIDE_BY_NAME = { sharepointdocumentlocation: new Set(['write', 'append']) };
const WIDE = new Set(['parentchild', 'organization']);
const NEW_ROLE_KEYS = ['name', 'description', 'privileges', 'writes'];
// access word -> Dataverse PrivilegeType
const ACCESS = { read: 'Read', create: 'Create', write: 'Write', delete: 'Delete', append: 'Append', appendto: 'AppendTo', assign: 'Assign', share: 'Share' };
// depth word -> Dataverse PrivilegeDepth, and the metadata flag that allows it
const DEPTH = { user: 'Basic', businessunit: 'Local', parentchild: 'Deep', organization: 'Global' };
const CAN = { Basic: 'CanBeBasic', Local: 'CanBeLocal', Deep: 'CanBeDeep', Global: 'CanBeGlobal' };
const WORD_FOR = Object.fromEntries(Object.entries(DEPTH).map(([w, d]) => [d, w]));
// Changes what records exist or who owns or sees them: never at organization depth here.
const WRITE_CLASS = new Set(['create', 'write', 'delete', 'assign', 'share']);
// Tables a role made here may only READ: who can do what, and code that runs as someone.
const PROTECTED = new Set(['role', 'roleprivileges', 'privilege', 'systemuser', 'systemuserroles', 'applicationuser', 'team',
  'teamroles', 'teammembership', 'teamprofiles', 'businessunit', 'organization', 'fieldsecurityprofile', 'fieldpermission',
  'systemuserprofiles', 'solution', 'solutioncomponent', 'publisher', 'workflow', 'pluginassembly', 'plugintype', 'pluginpackage',
  'sdkmessageprocessingstep', 'sdkmessageprocessingstepimage', 'serviceendpoint', 'customapi', 'webresource',
  'environmentvariabledefinition', 'environmentvariablevalue', 'connectionreference', 'sbrm_dataversewritelog',
  // 1.11.48 (review 12/1 F7/F12): what makes code run on a row event or holds a flow's or process's definition, which
  // the 11/9 rule ("the security and code tables") covers and access.js already classes as app definition.
  'callbackregistration', 'processtrigger', 'workflowbinary', 'processstage']);
const NEVER_NAMED = new Set(['system administrator', 'system customizer']);
// The one exception (Dylan 12/1/26; header). The name is matched exactly, case included.
const { FLOW_WRITER_ROLE, APP_DEFINITION_SETS } = require('./access'); // '#_ toolkit Flow Writer'; kind role gives it only to the flow writer
const FLOW_WRITER_TABLES = { workflow: { access: new Set(['read', 'write', 'append', 'appendto']), depths: new Set(['user', 'businessunit']) } };
const FLOW_WRITER_NAMED = new Map([['prvflow', 'prvFlow'], ['prvworkflowexecution', 'prvWorkflowExecution']]);
const isFlowWriterRole = (name) => name === FLOW_WRITER_ROLE;
// True when the exception covers this access on this protected table for this role name.
const flowWriterLifts = (name, table, access, depthWord) => {
  const t = isFlowWriterRole(name) && has(FLOW_WRITER_TABLES, table) ? FLOW_WRITER_TABLES[table] : null;
  return Boolean(t) && access.every((a) => t.access.has(a)) && t.depths.has(depthWord);
};
// What Dataverse gives every new role, as read live 11/9/26 (the 10/21 reference role, HGS), all at Global. A
// privilege on a fresh role outside this list is NOT treated as baseline (review F10 11/9): if Microsoft changes the
// baseline, the read-back says "unexpected" and the role stays revertable, rather than accepting it silently.
const KNOWN_BASELINE = new Set(['prvreadpluginassembly', 'prvreadplugintype', 'prvreadsdkmessage', 'prvreadsdkmessageprocessingstep',
  'prvreadsdkmessageprocessingstepimage', 'prvreadsharepointdata', 'prvreadsharepointdocument', 'prvcreatesharepointdata',
  'prvwritesharepointdata']);
const TABLE = /^[a-z][a-z0-9_]{0,63}$/;

const obj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const q = (s) => String(s).replace(/'/g, "''");
const enc = (s) => encodeURIComponent(s);
const low = (s) => String(s || '').toLowerCase();
const same = (a, b) => low(a) === low(b);
const oneLine = (s, max) => typeof s === 'string' && s.trim().length > 0 && s.length <= max && !/[\x00-\x1f\x7f]/.test(s);
const key = (name, depth) => `${low(name)}|${depth}`;

// ---------- the job file ----------

function validateSecurityRoleJob(raw, { envs }) {
  const errors = [];
  const err = (m) => errors.push(m);
  if (!obj(raw)) return { errors: ['the job file must be a JSON object'] };
  for (const k of Object.keys(raw)) if (!TOP_KEYS.has(k)) err(`unknown top-level key "${k}"`);
  if (raw.contract !== CONTRACT) err(`"contract" must be exactly "${CONTRACT}"`);
  if (raw.kind !== 'securityrole') err('"kind" must be "securityrole"');
  if (typeof raw.env !== 'string' || !has(envs, raw.env)) err(`"env" must be one of: ${Object.keys(envs).join(', ')}`);
  if (typeof raw.source !== 'string' || !raw.source.trim()) err('"source" is required (script path, or "claude-session")');
  if (typeof raw.reason !== 'string' || !raw.reason.trim()) err('"reason" is required: one plain sentence on why');
  else if (raw.reason.length > 500 || /[\r\n]/.test(raw.reason)) err('"reason" must be one line, at most 500 characters');
  if (raw.add !== undefined) return validateAddJob(raw, errors);
  if (has(raw, 'role') || has(raw, 'remove')) return validateRemoveJob(raw, errors);
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!oneLine(name, 100)) err('"name" must be the new role\'s name, one line, at most 100 characters');
  else if (!name.startsWith('#_ ')) err('"name" must start with "#_ " (SBRM\'s own roles are named "#_ ...", so they sort apart from Microsoft\'s)');
  else if (NEVER_NAMED.has(low(name))) err(`"name" may not be ${name}`);
  if (raw.description !== undefined && !oneLine(raw.description, 2000)) err('"description" must be one line, at most 2000 characters');
  if (raw.writes !== undefined && raw.writes !== true) err('"writes" is either true or left out');

  const privileges = [];
  let anyWrite = false;
  if (!Array.isArray(raw.privileges) || raw.privileges.length < 1 || raw.privileges.length > MAX_TABLES) {
    err(`"privileges" must list 1 to ${MAX_TABLES} tables, each {table, access, depth}`);
  } else {
    const seen = new Set();
    raw.privileges.forEach((p, i) => {
      const at = `privilege ${i + 1}`;
      if (!obj(p)) { err(`${at}: must be an object {table, access, depth}`); return; }
      for (const k of Object.keys(p)) if (!PRIV_KEYS.has(k)) err(`${at}: unknown key "${k}"`);
      if (has(p, 'privilege')) {
        // A privilege that belongs to no table, by name: only the Flow Writer role's two (the one exception).
        if (has(p, 'table') || has(p, 'access')) err(`${at}: a privilege by name is {privilege, depth}, without "table" or "access"`);
        const pn = typeof p.privilege === 'string' ? FLOW_WRITER_NAMED.get(p.privilege.trim().toLowerCase()) : undefined;
        if (!isFlowWriterRole(name)) err(`${at}: a privilege by name is given only to the role '${FLOW_WRITER_ROLE}' (Dylan's one-role exception, 12/1/26)`);
        else if (!pn) err(`${at}: the only privileges given by name are ${[...FLOW_WRITER_NAMED.values()].join(' and ')}`);
        if (p.depth !== 'organization') err(`${at}: ${pn || 'a privilege by name'} exists only at organization depth`);
        if (pn && seen.has(`privilege:${low(pn)}`)) err(`${at}: ${pn} appears more than once`);
        if (pn) seen.add(`privilege:${low(pn)}`);
        anyWrite = true;
        if (raw.writes !== true) err(`${at}: ${pn || 'a privilege by name'} needs "writes": true on the job`);
        if (pn) privileges.push({ privilege: pn, depth: 'organization' });
        return;
      }
      const table = typeof p.table === 'string' ? p.table.trim().toLowerCase() : '';
      if (!TABLE.test(table)) err(`${at}: "table" must be the table's logical name (e.g. sbrm_guest)`);
      else if (seen.has(table)) err(`${at}: ${table} appears more than once (list every access for a table in one entry)`);
      seen.add(table);
      const access = Array.isArray(p.access) ? p.access.map((a) => String(a).toLowerCase()) : [];
      if (!access.length || access.some((a) => !has(ACCESS, a)) || new Set(access).size !== access.length) {
        err(`${at}: "access" must list one or more of ${Object.keys(ACCESS).join(', ')}, none twice`);
      }
      if (!has(DEPTH, p.depth)) err(`${at}: "depth" must be one of ${Object.keys(DEPTH).join(', ')}`);
      const writes = access.filter((a) => a !== 'read');
      if (writes.length) anyWrite = true;
      if (writes.length && raw.writes !== true) err(`${at}: ${writes.join(', ')} on ${table || 'this table'} needs "writes": true on the job (a role made here reads only unless the job says otherwise)`);
      const wc = access.filter((a) => WRITE_CLASS.has(a));
      if (wc.length && p.depth === 'organization') err(`${at}: ${wc.join(', ')} at organization depth is never given here (a role made here changes only what its own user owns, its business unit's at most); Ask Dylan`);
      if (writes.length && PROTECTED.has(table) && !flowWriterLifts(name, table, access, p.depth)) {
        err(isFlowWriterRole(name) && has(FLOW_WRITER_TABLES, table)
          ? `${at}: the one-role exception gives ${table} only read, write, append and appendto, at user or businessunit depth`
          : `${at}: ${table} decides who can do what or runs code, so a role made here may only read it`);
      }
      // Round 2 (12/1) F10: the Flow Writer role is for flow work only; on any other table it reads.
      if (isFlowWriterRole(name) && writes.length && !has(FLOW_WRITER_TABLES, table)) err(`${at}: the role '${FLOW_WRITER_ROLE}' holds anything but read only on flows (the one-role exception); ${table || 'this table'} may only be read`);
      privileges.push({ table, access, depth: p.depth });
    });
  }
  if (raw.writes === true && !anyWrite && Array.isArray(raw.privileges) && raw.privileges.length) err('"writes": true but every privilege is read: leave "writes" out');

  const intent = raw.intent;
  const count = privileges.reduce((n, p) => n + (p.privilege ? 1 : p.access.length), 0);
  if (!obj(intent)) err('"intent" is required: {verb: "securityrole", name, privileges (how many), writes}');
  else if (!errors.length) {
    const mism = [];
    for (const k of Object.keys(intent)) if (!['verb', 'name', 'privileges', 'writes'].includes(k)) mism.push(`unknown key "${k}"`);
    if (intent.verb !== 'securityrole') mism.push(`verb says "${intent.verb}"; a new security role is "securityrole"`);
    if (typeof intent.name !== 'string' || intent.name.trim() !== name) mism.push(`intent names the role "${intent.name}", the file "${name}"`);
    if (intent.privileges !== count) mism.push(`intent says ${intent.privileges} privileges, the file asks for ${count}`);
    if (intent.writes !== anyWrite) mism.push(`intent says writes ${intent.writes}, the file ${anyWrite ? 'writes' : 'only reads'}`);
    if (mism.length) err(`intent does not match the job (the plan is refused, nothing is shown for approval): ${mism.join('; ')}`);
  }
  if (errors.length) return { errors };
  const job = { contract: CONTRACT, kind: 'securityrole', env: raw.env, name, privileges, writes: anyWrite, source: raw.source.trim(), reason: raw.reason.trim(), intent };
  if (raw.description !== undefined) job.description = raw.description.trim();
  return { errors: [], job };
}

// Taking privileges off an existing role: `role` + `remove` only (the new-role keys are refused, so a job cannot mean
// both). `errors` already holds the common checks' findings.
function validateRemoveJob(raw, errors) {
  const err = (m) => errors.push(m);
  for (const k of NEW_ROLE_KEYS) if (has(raw, k)) err(`"${k}" belongs to a NEW role; taking privileges off an existing role uses "role" and "remove" only`);
  const role = typeof raw.role === 'string' ? raw.role.trim() : '';
  if (!oneLine(role, 100)) err('"role" must be the existing role\'s name, one line, at most 100 characters');
  else if (NEVER_NAMED.has(low(role))) err(`"role" may not be ${role}`);
  else if (!role.startsWith('#_ ')) err('"role" must be one of SBRM\'s own roles (named "#_ ..."); Microsoft\'s roles are changed by hand in the admin center');
  const remove = [];
  if (!Array.isArray(raw.remove) || raw.remove.length < 1 || raw.remove.length > MAX_TABLES) {
    err(`"remove" must list 1 to ${MAX_TABLES} tables, each {table, access}`);
  } else {
    const seen = new Set();
    raw.remove.forEach((p, i) => {
      const at = `remove ${i + 1}`;
      if (!obj(p)) { err(`${at}: must be an object {table, access}`); return; }
      for (const k of Object.keys(p)) if (!REMOVE_KEYS.has(k)) err(`${at}: unknown key "${k}"${k === 'depth' ? ' (a privilege is removed at whatever depth the role holds it)' : ''}`);
      const table = typeof p.table === 'string' ? p.table.trim().toLowerCase() : '';
      if (!TABLE.test(table)) err(`${at}: "table" must be the table's logical name (e.g. sbrm_guest)`);
      else if (seen.has(table)) err(`${at}: ${table} appears more than once (list every access for a table in one entry)`);
      seen.add(table);
      const access = Array.isArray(p.access) ? p.access.map((a) => String(a).toLowerCase()) : [];
      if (!access.length || access.some((a) => !has(ACCESS, a)) || new Set(access).size !== access.length) {
        err(`${at}: "access" must list one or more of ${Object.keys(ACCESS).join(', ')}, none twice`);
      }
      if (PROTECTED.has(table)) err(`${at}: ${table} decides who can do what or runs code; its privileges are changed by hand in the admin center`);
      remove.push({ table, access });
    });
  }
  const intent = raw.intent;
  const count = remove.reduce((n, p) => n + p.access.length, 0);
  if (!obj(intent)) err('"intent" is required: {verb: "securityrole", role, action: "remove", privileges (how many)}');
  else if (!errors.length) {
    const mism = [];
    for (const k of Object.keys(intent)) if (!['verb', 'role', 'action', 'privileges'].includes(k)) mism.push(`unknown key "${k}"`);
    if (intent.verb !== 'securityrole') mism.push(`verb says "${intent.verb}"; a security role change is "securityrole"`);
    if (intent.action !== 'remove') mism.push(`action says "${intent.action}"; taking privileges off a role is "remove"`);
    if (typeof intent.role !== 'string' || intent.role.trim() !== role) mism.push(`intent names the role "${intent.role}", the file "${role}"`);
    if (intent.privileges !== count) mism.push(`intent says ${intent.privileges} privileges, the file removes ${count}`);
    if (mism.length) err(`intent does not match the job (the plan is refused, nothing is shown for approval): ${mism.join('; ')}`);
  }
  if (errors.length) return { errors };
  return { errors: [], job: { contract: CONTRACT, kind: 'securityrole', env: raw.env, action: 'remove', role, remove, source: raw.source.trim(), reason: raw.reason.trim(), intent } };
}

// The existing role an "add" or "remove" names: SBRM's own, never System Administrator / Customizer.
function roleNameErrors(raw, err) {
  const role = typeof raw.role === 'string' ? raw.role.trim() : '';
  if (!oneLine(role, 100)) err('"role" must be the existing role\'s name, one line, at most 100 characters');
  else if (NEVER_NAMED.has(low(role))) err(`"role" may not be ${role}`);
  else if (!role.startsWith('#_ ')) err('"role" must be one of SBRM\'s own roles (named "#_ ..."); Microsoft\'s roles are changed by hand in the admin center');
  return role;
}

// Giving privileges to an existing role (1.11.52): `role` + `add` only. `errors` already holds the common checks.
function validateAddJob(raw, errors) {
  const err = (m) => errors.push(m);
  for (const k of NEW_ROLE_KEYS) if (has(raw, k)) err(`"${k}" belongs to a NEW role; giving privileges to an existing role uses "role" and "add" only`);
  if (raw.remove !== undefined) err('one job either adds or removes privileges, not both: make two jobs');
  const role = roleNameErrors(raw, err);
  if (isFlowWriterRole(role)) err(`"role": the Flow Writer role is changed only by making it again (revert it, then a new job), never by adding to it`);
  const add = [];
  let orgWrites = 0;
  if (!Array.isArray(raw.add) || raw.add.length < 1 || raw.add.length > MAX_TABLES) {
    err(`"add" must list 1 to ${MAX_TABLES} tables, each {table, access, depth}`);
  } else {
    const seen = new Set();
    raw.add.forEach((p, i) => {
      const at = `add ${i + 1}`;
      if (!obj(p)) { err(`${at}: must be an object {table, access, depth}`); return; }
      for (const k of Object.keys(p)) if (!ADD_KEYS.has(k)) err(`${at}: unknown key "${k}"`);
      const table = typeof p.table === 'string' ? p.table.trim().toLowerCase() : '';
      if (!TABLE.test(table)) err(`${at}: "table" must be the table's logical name (e.g. sbrm_guest)`);
      else if (seen.has(table)) err(`${at}: ${table} appears more than once (list every access for a table in one entry)`);
      seen.add(table);
      const access = Array.isArray(p.access) ? p.access.map((a) => String(a).toLowerCase()) : [];
      if (!access.length || access.some((a) => !has(ACCESS, a)) || new Set(access).size !== access.length) {
        err(`${at}: "access" must list one or more of ${Object.keys(ACCESS).join(', ')}, none twice`);
      }
      if (!has(DEPTH, p.depth)) err(`${at}: "depth" must be one of ${Object.keys(DEPTH).join(', ')}`);
      // The depth rule (Dylan 12/8/26) as far as the file alone can tell; the table's ownership is checked at plan.
      const never = access.filter((a) => NEVER_WIDE.has(a) || (ORG_ONLY_ON_ORG_TABLES.has(a) && p.depth === 'parentchild'));
      if (WIDE.has(p.depth) && never.length) err(`${at}: ${never.join(', ')} at ${p.depth} depth is never given to an existing role; businessunit or narrower (Dylan 12/8/26)`);
      if (PROTECTED.has(table)) err(`${at}: ${table} decides who can do what or runs code; its privileges are changed by hand in the admin center`);
      if (p.depth === 'organization') orgWrites += access.filter((a) => ORG_ONLY_ON_ORG_TABLES.has(a)).length;
      add.push({ table, access, depth: p.depth });
    });
  }
  const intent = raw.intent;
  const count = add.reduce((n, p) => n + p.access.length, 0);
  if (!obj(intent)) err('"intent" is required: {verb: "securityrole", role, action: "add", privileges (how many), organization_writes (how many create, write or append at organization depth)}');
  else if (!errors.length) {
    const mism = [];
    for (const k of Object.keys(intent)) if (!['verb', 'role', 'action', 'privileges', 'organization_writes'].includes(k)) mism.push(`unknown key "${k}"`);
    if (intent.verb !== 'securityrole') mism.push(`verb says "${intent.verb}"; a security role change is "securityrole"`);
    if (intent.action !== 'add') mism.push(`action says "${intent.action}"; giving privileges to a role is "add"`);
    if (typeof intent.role !== 'string' || intent.role.trim() !== role) mism.push(`intent names the role "${intent.role}", the file "${role}"`);
    if (intent.privileges !== count) mism.push(`intent says ${intent.privileges} privileges, the file adds ${count}`);
    if (intent.organization_writes !== orgWrites) mism.push(`intent says ${intent.organization_writes} organization-wide create, write or append, the file asks for ${orgWrites}`);
    if (mism.length) err(`intent does not match the job (the plan is refused, nothing is shown for approval): ${mism.join('; ')}`);
  }
  if (errors.length) return { errors };
  return { errors: [], job: { contract: CONTRACT, kind: 'securityrole', env: raw.env, action: 'add', role, add, source: raw.source.trim(), reason: raw.reason.trim(), intent } };
}

// ---------- live reads ----------

function rolesNamed(dv, name) {
  return allRows(dv, `roles?$select=roleid,name,_parentrootroleid_value,_businessunitid_value,ismanaged&$filter=${enc(`name eq '${q(name)}'`)}`);
}

// null = Dataverse says the role does not exist. An empty answer says nothing either way, so it throws (1.11.56, pool
// #LXP7ffX3mfc69gvv: after a delete it was reported as "still there").
function readRole(dv, id) {
  let r;
  try {
    r = dv.get(`roles(${id})?$select=roleid,name,_parentrootroleid_value,_businessunitid_value,ismanaged`);
  } catch (e) {
    if (e instanceof DataverseError && /0x80040217|does not exist/i.test(`${e.code} ${e.message}`)) return null;
    throw e;
  }
  if (!r || !r.roleid) throw new Error(`Dataverse answered the read of role ${id} with nothing in it`);
  return r;
}

function rootUnit(dv) {
  return dv.get(`businessunits?$select=businessunitid,name&$filter=${enc('_parentbusinessunitid_value eq null')}`).value || [];
}

function readUnit(dv, id) {
  try {
    return dv.get(`businessunits(${id})?$select=businessunitid,name`);
  } catch (e) {
    if (e instanceof DataverseError && /0x80040217|does not exist/i.test(`${e.code} ${e.message}`)) return null;
    throw e;
  }
}

// A table's privileges from its metadata, or null when there is no such table.
function tablePrivileges(dv, table) {
  try {
    const m = dv.get(`EntityDefinitions(LogicalName='${table}')?$select=LogicalName,EntitySetName,OwnershipType,Privileges`);
    return { ownership: m.OwnershipType || null, set: m.EntitySetName ? String(m.EntitySetName).toLowerCase() : null, privileges: Array.isArray(m.Privileges) ? m.Privileges : [] };
  } catch (e) {
    if (e instanceof DataverseError && /0x80060888|0x8004431a|0x80040217|not found|does not exist|could not find/i.test(`${e.code} ${e.message}`)) return null;
    throw e;
  }
}

// Every privilege a role holds, with its depth ("Basic" ... "Global").
function rolePrivileges(dv, roleId) {
  const r = dv.get(`RetrieveRolePrivilegesRole(RoleId=${roleId})`, { strong: true });
  return (r.RolePrivileges || []).map((p) => ({ name: String(p.PrivilegeName || p.PrivilegeId), id: low(p.PrivilegeId), depth: String(p.Depth) }));
}

// Every row of a collection read, following @odata.nextLink (1.11.53 C1 review round 4 F1, pool #6j9W5mRGM2wrHfxr): the
// role-copy, holder and team-member reads took only page 1, so the post-Yes re-check of a removal or restore could miss a
// change past it. Dataverse's default page is 5,000 rows (none of SBRM's lists comes near); 200 pages is a runaway guard.
const MAX_PAGES = 200;
function allRows(dv, p) {
  const rows = [];
  let page = dv.get(p);
  for (let n = 1; ; n += 1) {
    rows.push(...((page && page.value) || []));
    const next = nextPath(page && page['@odata.nextLink']);
    if (!next) return rows;
    if (n >= MAX_PAGES) throw new Error(`${String(p).split('?')[0]} runs past ${MAX_PAGES} pages; it is read whole or not at all`);
    page = dv.get(next);
  }
}

// A role's root and every business unit's copy of it. The root itself is always included (review F30): a root whose
// parent-root reads null (isRoot accepts that) would otherwise not be found by the filter.
function roleCopies(dv, rootId) {
  const ids = [low(rootId)];
  for (const c of allRows(dv, `roles?$select=roleid&$filter=${enc(`_parentrootroleid_value eq ${rootId}`)}`)) {
    if (!ids.includes(low(c.roleid))) ids.push(low(c.roleid));
  }
  return ids;
}

// The people and teams that hold a role, through any business unit's copy of it.
function holders(dv, rootId) {
  const people = [];
  const teams = [];
  for (const rid of roleCopies(dv, rootId)) {
    for (const u of allRows(dv, `roles(${rid})/systemuserroles_association?$select=systemuserid,fullname`)) people.push(String(u.fullname || u.systemuserid));
    for (const t of allRows(dv, `roles(${rid})/teamroles_association?$select=teamid,name`)) teams.push(String(t.name || t.teamid));
  }
  return { people: [...new Set(people)].sort(), teams: [...new Set(teams)].sort() };
}

// The same, told apart for a removal's prompt (measured live in HGS 11/23/26: of 25 "people" holding '#_ SBRM Normal',
// 12 were disabled accounts and 1 an application user, so "25 people lose it" overstated who is affected): enabled
// people, enabled application users (an integration that loses a privilege stops working), teams, and how many
// disabled accounts also hold it. Only an account READ as disabled counts as disabled.
function holdersDetail(dv, rootId, copies = null) {
  const people = [];
  const apps = [];
  const teams = [];
  const seen = new Set();
  let disabled = 0;
  const ids = [];
  for (const rid of copies || roleCopies(dv, rootId)) {
    for (const u of allRows(dv, `roles(${rid})/systemuserroles_association?$select=systemuserid,fullname,isdisabled,applicationid`)) {
      const k = low(u.systemuserid);
      if (seen.has(k)) continue;
      seen.add(k);
      // A disabled account marked (1.11.52 review r2 F3): two same-name holders swapping which one is enabled is a change.
      ids.push(`${k}${u.isdisabled === true ? ':disabled' : ''}`);
      const name = String(u.fullname || u.systemuserid);
      if (u.isdisabled === true) disabled += 1;
      else if (u.applicationid) apps.push(name);
      else people.push(name);
    }
    for (const t of allRows(dv, `roles(${rid})/teamroles_association?$select=teamid,name`)) { teams.push(String(t.name || t.teamid)); ids.push(`team:${low(t.teamid)}`); }
  }
  // `ids` (round-2 review F2): who holds it by id, so a holder swapped for another account of the same name is a change.
  return { people: people.sort(), apps: apps.sort(), teams: [...new Set(teams)].sort(), disabled, ids: [...new Set(ids)].sort() };
}

// A role's ROOT row (each business unit holds a copy; only the root carries the truth, and the copies read unmanaged
// even when the root is managed). Returns the root rows with that name.
const isRoot = (r) => !r._parentrootroleid_value || same(r._parentrootroleid_value, r.roleid);
function rootRolesNamed(dv, name) {
  return rolesNamed(dv, name).filter(isRoot);
}

// Every OTHER role (by its root) that gives this privilege, at what depth, with how many people and teams hold it:
// anyone holding one of them keeps the privilege after it is taken off this role, at THAT role's depth (review F22: a
// role giving it at user depth keeps it for their own records only). privilegedepthmask read live 11/23/26 in HGS.
const MASK = { 1: 'Basic', 2: 'Local', 4: 'Deep', 8: 'Global' };
// One memo per plan, shared by every privilege's read (pool #6j86r2GV4MwFjMHJ, 12/12/26): each role row and each root's
// holders are read once. Without it a removal read them once per role COPY per privilege, and a 12-privilege plan with
// notes among them ran past 10 minutes live in HGS (12/8/26). Reads only; never kept past the plan.
function alsoGivenMemo() {
  return { role: new Map(), holders: new Map() };
}
function memoRole(dv, memo, id) {
  const k = low(id);
  if (!memo.role.has(k)) memo.role.set(k, readRole(dv, id));
  return memo.role.get(k);
}
function memoHolders(dv, memo, root) {
  const k = low(root);
  if (!memo.holders.has(k)) memo.holders.set(k, holdersDetail(dv, root, memo.copies && memo.copies.get(k)));
  return memo.holders.get(k);
}

// Batched reads (same pool card; measured live 12/12/26: with the memo alone, the undo of the 14-privilege Case
// Management add still made 106 GETs at about a second each, 111 s, because each GET is one CLI call). Before the
// per-privilege loop: every privilege's rows, then every role row they name, then every root's copies, each in one
// read per OR_CHUNK ids (`a or b`, read live in HGS 12/12/26: one read of two privileges returned 21 rows = 6 + 15). A
// chunk whose answer says there is more (@odata.nextLink) is left out, and alsoGiven reads it one at a time as before.
// Same answer either way (test: chunk 1 against the batch). Reads only.
const OR_CHUNK = 20;
const ROLE_COLS = 'roleid,name,_parentrootroleid_value,_businessunitid_value,ismanaged';
function chunked(list, n) {
  const out = [];
  for (let i = 0; i < list.length; i += n) out.push(list.slice(i, i + n));
  return out;
}
const anyOf = (col, ids) => enc(ids.map((id) => `${col} eq ${id}`).join(' or '));
function prefetchAlsoGiven(dv, privilegeIds, memo, { chunk = OR_CHUNK } = {}) {
  memo.rpc = memo.rpc || new Map();
  memo.copies = memo.copies || new Map();
  for (const part of chunked([...new Set(privilegeIds.map(low))].filter((id) => !memo.rpc.has(id)), chunk)) {
    const r = dv.get(`roleprivilegescollection?$select=roleid,privilegeid,privilegedepthmask&$filter=${anyOf('privilegeid', part)}`);
    if (r['@odata.nextLink']) continue;
    const by = new Map(part.map((id) => [id, []]));
    for (const row of r.value || []) { const k = low(row.privilegeid); if (by.has(k)) by.get(k).push(row); }
    for (const [k, rows] of by) memo.rpc.set(k, rows);
  }
  const readRoles = (ids) => {
    for (const part of chunked(ids, chunk)) {
      const r = dv.get(`roles?$select=${ROLE_COLS}&$filter=${anyOf('roleid', part)}`);
      if (r['@odata.nextLink']) continue;
      const got = new Map((r.value || []).map((x) => [low(x.roleid), x]));
      for (const id of part) memo.role.set(id, got.get(id) || null); // not there = gone, as readRole's null
    }
  };
  readRoles([...new Set([...memo.rpc.values()].flat().map((x) => low(x.roleid)))].filter((id) => !memo.role.has(id)));
  const roots = [...new Set([...memo.role.values()].filter(Boolean).map((r) => low(r._parentrootroleid_value || r.roleid)))];
  readRoles(roots.filter((id) => !memo.role.has(id)));
  // Each root's copies, root first (roleCopies' shape, review F30).
  for (const part of chunked(roots.filter((id) => !memo.copies.has(id)), chunk)) {
    const r = dv.get(`roles?$select=roleid,_parentrootroleid_value&$filter=${anyOf('_parentrootroleid_value', part)}`);
    if (r['@odata.nextLink']) continue;
    const by = new Map(part.map((id) => [id, [id]]));
    for (const x of r.value || []) {
      const ids = by.get(low(x._parentrootroleid_value));
      if (ids && !ids.includes(low(x.roleid))) ids.push(low(x.roleid));
    }
    for (const [k, ids] of by) memo.copies.set(k, ids);
  }
}

function alsoGiven(dv, privilegeId, exceptRootId, memo = alsoGivenMemo()) {
  const roots = new Map();
  const pk = low(privilegeId);
  const rpRows = memo.rpc && memo.rpc.has(pk) ? memo.rpc.get(pk)
    : allRows(dv, `roleprivilegescollection?$select=roleid,privilegedepthmask&$filter=${enc(`privilegeid eq ${privilegeId}`)}`);
  for (const rp of rpRows) {
    const r = memoRole(dv, memo, rp.roleid);
    if (!r) continue;
    const root = low(r._parentrootroleid_value || r.roleid);
    if (same(root, exceptRootId) || roots.has(root)) continue;
    roots.set(root, MASK[rp.privilegedepthmask] || null);
  }
  const out = [];
  for (const [root, depth] of roots) {
    const r = memoRole(dv, memo, root);
    const h = memoHolders(dv, memo, root);
    out.push({ name: r ? String(r.name) : root, managed: Boolean(r && r.ismanaged), depth, people: h.people.length, apps: h.apps.length, teams: h.teams });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

// A privilege's name by its id, or null when there is none (undo checks the logged pair still matches).
function privilegeName(dv, id) {
  try {
    const p = dv.get(`privileges(${id})?$select=privilegeid,name`);
    return p && p.name ? String(p.name) : null;
  } catch (e) {
    if (e instanceof DataverseError && /0x80040217|does not exist/i.test(`${e.code} ${e.message}`)) return null;
    throw e;
  }
}

// The table a privilege name is about ("prvCreatesbrm_WaitlistCount" -> "sbrm_waitlistcount"), or null.
// The users table's privileges are named for "User", not "systemuser" (read live 11/23/26 in HGS: prvWriteUser; review
// F15), so the name is mapped before the security and code tables are checked.
// Notes are the table annotation, whose privileges are named prv*Note (read live 12/8/26 in HGS for a case manager:
// prvcreatenote; 1.11.52).
const PRIVILEGE_TABLE_ALIAS = { user: 'systemuser', note: 'annotation' };
function privilegeTable(name) {
  const m = /^prv(?:Create|Read|Write|Delete|Assign|Share|AppendTo|Append)(.+)$/.exec(String(name));
  if (!m) return null;
  const t = m[1].toLowerCase();
  return PRIVILEGE_TABLE_ALIAS[t] || t;
}

const pkey = (p) => `${low(p.id)}|${p.depth}`;
const sameSet = (a, b) => {
  const x = a.map(pkey).sort();
  const y = b.map(pkey).sort();
  return x.length === y.length && x.every((v, i) => v === y[i]);
};

// Resolve the job's table entries to privilege rows; returns { rows, problems }. `name` is the role's (the one-role
// exception is keyed on it). Round 2 (12/1) F5/F7/F8: anything but read is refused when the privilege the table's
// metadata hands back BELONGS to a protected table (privileges can be shared across tables), and when the table is
// on the toolkit's own app-definition list (access.js APP_DEFINITION_SETS, by its entity set name), not only PROTECTED.
function resolvePrivileges(dv, entries, name) {
  const rows = [];
  const problems = [];
  for (const e of entries) {
    if (e.privilege) {
      // The Flow Writer role's two privileges that belong to no table (the one exception), by their name.
      const found = dv.get(`privileges?$select=privilegeid,name,canbeglobal&$filter=${enc(`name eq '${q(e.privilege)}'`)}`).value || [];
      if (found.length !== 1) { problems.push(`there is ${found.length ? 'more than one' : 'no'} privilege named ${e.privilege}`); continue; }
      if (!found[0].canbeglobal) { problems.push(`${e.privilege} cannot be given at organization depth`); continue; }
      rows.push({ table: null, access: 'privilege', named: true, depth_word: 'organization', depth: 'Global', privilege_id: low(found[0].privilegeid), privilege_name: String(found[0].name) });
      continue;
    }
    const meta = tablePrivileges(dv, e.table);
    if (!meta) { problems.push(`there is no table named ${e.table}`); continue; }
    const depth = DEPTH[e.depth];
    for (const a of e.access) {
      const p = meta.privileges.find((x) => x.PrivilegeType === ACCESS[a]);
      if (!p) { problems.push(`${e.table} has no ${a} privilege`); continue; }
      if (!p[CAN[depth]]) {
        const ok = Object.entries(CAN).filter(([, flag]) => p[flag]).map(([d]) => WORD_FOR[d]);
        problems.push(`${a} on ${e.table} cannot be given at ${e.depth} depth${meta.ownership === 'OrganizationOwned' ? ' (an organization-owned table)' : ''}; it allows ${ok.join(', ') || 'none'}`);
        continue;
      }
      if (a !== 'read') {
        const owner = privilegeTable(p.Name);
        if (owner && owner !== e.table && PROTECTED.has(owner)) { problems.push(`${a} on ${e.table} is the privilege ${p.Name}, which belongs to ${owner}; a role made here may only read that`); continue; }
        if (meta.set && APP_DEFINITION_SETS.has(meta.set) && !flowWriterLifts(name, e.table, [a], e.depth)) {
          problems.push(`${e.table} is part of how the app itself is built (the toolkit's app-definition list), so a role made here may only read it`);
          continue;
        }
      }
      rows.push({ table: e.table, access: a, depth_word: e.depth, depth, privilege_id: low(p.PrivilegeId), privilege_name: String(p.Name) });
    }
  }
  // Two entries that resolve to ONE privilege (1.11.51, pool card; 12/1/26 Dev: solutioncomponent's read IS solution's
  // prvReadSolution, and Dataverse refused the add "Privilege ... is duplicated" only AFTER the role was made). Keyed on
  // the privilege alone, whatever the depths.
  const seen = new Map();
  const label = (r) => (r.named ? `the privilege ${r.privilege_name}` : `${r.access} on ${r.table}`);
  for (const r of rows) {
    const first = seen.get(r.privilege_id);
    if (first) problems.push(`${label(first)} and ${label(r)} are the same privilege (${first.privilege_name}); Dataverse refuses a role that names one privilege twice, so ask for it once`);
    else seen.set(r.privilege_id, r);
  }
  return { rows, problems };
}

// A note for each asked privilege Dataverse already gives every new role (its baseline, KNOWN_BASELINE; 1.11.51, pool
// card): the role holds it anyway, so it can be left out of the job.
const baselineNotes = (rows) => rows.filter((r) => KNOWN_BASELINE.has(low(r.privilege_name)))
  .map((r) => `${r.named ? `the privilege ${r.privilege_name}` : `${r.access} on ${r.table} is ${r.privilege_name}`}, which Dataverse already gives every new role (its baseline); the role holds it anyway, so it can be left out of the job`);

const plural = (n, one, many) => `${n} ${n === 1 ? one : (many || `${one}s`)}`;
// "12 people, 1 application user and 1 team": enabled holders only (disabled accounts are said separately).
const andList = (xs) => (xs.length > 1 ? `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}` : xs.join(''));
const holderText = (h) => andList([
  h.people.length ? plural(h.people.length, 'person', 'people') : null,
  (h.apps || []).length ? plural(h.apps.length, 'application user') : null,
  h.teams.length ? plural(h.teams.length, 'team') : null,
].filter(Boolean)) || 'nobody';

// The severity lines are what Claude Code's prompt shows besides the headline (round-2 review F14, F6), so each one
// carries its own facts: who is affected, the application users by name, and every other role giving the privilege.
// Pool #6j4f9FMR4fFQG6fJ (12/12/26): one merged list read as if a role giving only ONE of the privileges gave them all
// (live HGS 11/23). When every privilege has the same other roles, one list as before; otherwise one clause per set of
// roles ("create on a and read on b: also given by X; write on c: no other role gives it"). The line goes into Claude
// Code's prompt, which the guard cuts at 900 characters (guard.js askPerson), so this part keeps to OTHERS_MAX: three
// roles a clause, then one, then as many clauses as fit and the count of privileges left to the plan's details. On a
// removal of many privileges the cut falls before this part anyway (the headline and the "lose" list name each one;
// measured 12/12/26 on a 14-privilege undo: this part would start near character 1,180), so the prompt shows only
// what is lost and the other roles are in the plan's details.
const OTHERS_MAX = 420;
function privLabel(name) {
  const m = /^prv(Create|Read|Write|Delete|Assign|Share|AppendTo|Append)(.+)$/.exec(String(name));
  return m ? `${m[1].toLowerCase()} on ${privilegeTable(name)}` : String(name);
}
function othersText(plan) {
  const one = (r) => `${r.name}${r.depth ? ` (${WORD_FOR[r.depth] || r.depth})` : ''}`;
  const groups = new Map();
  for (const g of plan.also_given || []) {
    const k = JSON.stringify(g.roles.map(one).sort());
    if (!groups.has(k)) groups.set(k, { labels: [], roles: g.roles });
    groups.get(k).labels.push(privLabel(g.privilege_name));
  }
  if (groups.size <= 1) {
    const seen = new Map();
    for (const g of plan.also_given || []) for (const r of g.roles) if (!seen.has(r.name)) seen.set(r.name, r);
    const all = [...seen.values()];
    if (!all.length) return 'no other role gives it';
    // Same OTHERS_MAX as the clauses below (1.11.53 C1 review F1): five names, then three, then one, the rest counted.
    const listOf = (n) => `also given by ${andList(all.slice(0, n).map(one))}${all.length > n ? ` and ${all.length - n} more roles` : ''}`;
    for (const n of [5, 3]) {
      const text = listOf(n);
      if (text.length <= OTHERS_MAX) return text;
    }
    return listOf(1);
  }
  const list = (roles, n) => (roles.length ? `also given by ${andList(roles.slice(0, n).map(one))}${roles.length > n ? ` and ${roles.length - n} more roles` : ''}` : 'no other role gives it');
  const clauses = (n) => [...groups.values()].map((g) => ({ text: `${andList(g.labels)}: ${list(g.roles, n)}`, count: g.labels.length }));
  for (const n of [3, 1]) {
    const text = clauses(n).map((c) => c.text).join('; ');
    if (text.length <= OTHERS_MAX) return text;
  }
  const all = clauses(1);
  const tail = (left) => `the other roles for ${plural(left, 'more privilege')}: see the plan's details`;
  const shown = [];
  let left = all.reduce((s, c) => s + c.count, 0);
  for (const c of all) {
    const next = [...shown, c.text].join('; ');
    if (`${next}; ${tail(left - c.count)}`.length > OTHERS_MAX) break;
    shown.push(c.text);
    left -= c.count;
  }
  return [...shown, tail(left)].join('; ');
}
const appsText = (h) => ((h.apps || []).length ? ` (application users: ${h.apps.join(', ')})` : '');
// "add" (1.11.52): who gains, people counted once whether they hold the role directly or through a team; "" for nobody.
function gainersText(plan) {
  const h = plan.holders || { people: [], apps: [], teams: [] };
  const members = plan.members || [];
  // Counted by account (1.11.52 review r3 F3): two enabled people with one name are two people. A team member who
  // also holds the role directly is counted once.
  const direct = new Set(h.ids || []);
  const viaTeams = new Set(members.flatMap((m) => (m.ids || []).filter((k) => !k.endsWith(':disabled') && !direct.has(k))));
  const people = { size: h.people.length + viaTeams.size };
  const parts = [];
  if (h.people.length) parts.push(`directly: ${h.people.join(', ')}`);
  for (const m of members) parts.push(`through the team ${m.team}: ${m.people.join(', ') || 'no enabled member'}`);
  if ((h.apps || []).length) parts.push(`application users: ${h.apps.join(', ')}`);
  const counts = andList([people.size ? plural(people.size, 'person', 'people') : null, (h.apps || []).length ? plural(h.apps.length, 'application user') : null].filter(Boolean));
  if (!counts) return '';
  return `${counts} (${parts.join('; ')})`;
}
// The organization-wide create/write/append of an "add", by table, in the plan's order.
function orgWide(plan) {
  const by = new Map();
  for (const r of plan.privileges) {
    if (r.depth !== 'Global' || !ORG_ONLY_ON_ORG_TABLES.has(r.access)) continue;
    if (!by.has(r.table)) by.set(r.table, []);
    by.get(r.table).push(r.access);
  }
  return [...by];
}
const anyHolder = (h) => Boolean(h && (h.people.length || (h.apps || []).length || h.teams.length));
function severityFor(plan, warnRows) {
  if (plan.action === 'delete') return severity.assess({ count: 1, noun: 'security roles', irreversible: [`deletes the role '${plan.name}'; re-creating it makes a new role with a new id`] }, { warnRows });
  if (plan.action === 'remove') {
    const h = plan.holders;
    const ends = anyHolder(h)
      ? [`${holderText(h)}${appsText(h)} holding '${plan.name}' lose ${plan.privileges.map((r) => `${r.access} on ${r.table}`).join(', ')} unless they hold another role giving it; ${othersText(plan)}`]
      : [];
    return severity.assess({ count: plan.privileges.length, noun: 'privileges', ends }, { warnRows });
  }
  if (plan.action === 'add') {
    const gives = [];
    const who = gainersText(plan);
    if (who) gives.push(`${who} holding '${plan.name}' gain ${plan.privileges.map((r) => `${r.access} on ${r.table} (${r.depth_word})`).join(', ')}`);
    for (const [t, accs] of orgWide(plan)) gives.push(`organization-wide ${accs.join(', ')} on ${t}, ${plan.privileges.some((r) => r.table === t && r.org_table) ? 'an organization-owned table' : 'the named exception for Document Locations'} (Dylan's 12/8/26 rule): everyone holding the role can change every row of it`);
    return severity.assess({ count: plan.privileges.length, noun: 'privileges', gives }, { warnRows });
  }
  if (plan.action === 'restore') {
    const h = plan.holders;
    const gives = anyHolder(h) ? [`${holderText(h)}${appsText(h)} holding '${plan.name}' gain ${plan.privileges.map(plainPrivilege).join(', ')}; ${othersText(plan)}`] : [];
    return severity.assess({ count: plan.privileges.length, noun: 'privileges', gives }, { warnRows });
  }
  return severity.assess({ count: plan.privileges.length, noun: 'privileges', notes: baselineNotes(plan.privileges) }, { warnRows });
}

// "prvCreatesbrm_WaitlistCount" at Global -> "create on sbrm_waitlistcount (organization)" (round-2 review F25).
function plainPrivilege(p) {
  const m = /^prv(Create|Read|Write|Delete|Assign|Share|AppendTo|Append)(.+)$/.exec(String(p.name));
  const at = WORD_FOR[p.depth] || p.depth;
  return m ? `${m[1].toLowerCase()} on ${privilegeTable(p.name)} (${at})` : `${p.name} (${at})`;
}

// ---------- plan ----------

function title(plan) {
  if (plan.action === 'delete') return `Delete the security role '${plan.name}' in the ${plan.app}`;
  if (plan.action === 'remove') return `Take ${plural(plan.privileges.length, 'privilege')} off the security role '${plan.name}' in the ${plan.app}`;
  if (plan.action === 'add') return `Give ${plural(plan.privileges.length, 'privilege')} to the security role '${plan.name}' in the ${plan.app}`;
  if (plan.action === 'restore') return `Give back ${plural(plan.privileges.length, 'privilege')} to the security role '${plan.name}' in the ${plan.app}`;
  return `Create the security role '${plan.name}' in the ${plan.app} (${plan.privileges.length} privilege${plan.privileges.length === 1 ? '' : 's'}${plan.writes ? ', WRITES' : ', read only'})`;
}

// The role's root row, checked: one root by that name, SBRM's own (unmanaged), never System Administrator /
// Customizer. Returns { root } or { problem }.
function editableRole(dv, name) {
  const roots = rootRolesNamed(dv, name);
  if (!roots.length) return { problem: `there is no security role named '${name}'` };
  if (roots.length > 1) return { problem: `${roots.length} security roles are named '${name}'; rename one first` };
  const root = roots[0];
  if (root.ismanaged) return { problem: `'${root.name}' is a Microsoft (managed) role; it is never changed here` };
  if (NEVER_NAMED.has(low(root.name)) || !String(root.name).startsWith('#_ ')) return { problem: `'${root.name}' is not one of SBRM's own "#_ " roles` };
  return { root };
}

async function planRemove(dv, job, envInfo, identity, warnRows) {
  const app = envInfo.name;
  const found = editableRole(dv, job.role);
  if (found.problem) throw new PlanRefused([found.problem], 'invalid_job');
  const root = found.root;
  const roleId = low(root.roleid);
  const held = rolePrivileges(dv, roleId);
  const problems = [];
  const rows = [];
  for (const e of job.remove) {
    const meta = tablePrivileges(dv, e.table);
    if (!meta) { problems.push(`there is no table named ${e.table}`); continue; }
    for (const a of e.access) {
      const p = meta.privileges.find((x) => x.PrivilegeType === ACCESS[a]);
      if (!p) { problems.push(`${e.table} has no ${a} privilege`); continue; }
      // A privilege named for another table is SHARED (activities share prvCreateActivity; round-2 review F15): taking it
      // off would take it off for every table that shares it, so it is refused.
      if (privilegeTable(p.Name) !== e.table) { problems.push(`${a} on ${e.table} is the privilege ${p.Name}, which is not ${e.table}'s own (it covers other tables too); change it in the admin center`); continue; }
      const h = held.find((x) => x.id === low(p.PrivilegeId));
      if (!h) { problems.push(`'${root.name}' does not give ${a} on ${e.table}, so there is nothing to take off`); continue; }
      rows.push({ table: e.table, access: a, privilege_id: low(p.PrivilegeId), privilege_name: String(p.Name), depth: h.depth, depth_word: WORD_FOR[h.depth] || h.depth });
    }
  }
  if (problems.length) throw new PlanRefused(problems, 'invalid_job');
  const plan = {
    contract: CONTRACT, kind: 'securityrole', env: job.env, host: envInfo.host, app, mode: 'securityrole', action: 'remove',
    name: String(root.name), role_id: roleId, unit: { id: low(root._businessunitid_value) }, privileges: rows,
    before: held.map(({ name, id, depth }) => ({ name, id, depth })),
    holders: holdersDetail(dv, roleId), also_given: ((memo) => {
      prefetchAlsoGiven(dv, rows.map((r) => r.privilege_id), memo);
      return rows.map((r) => ({ privilege_name: r.privilege_name, roles: alsoGiven(dv, r.privilege_id, roleId, memo) }));
    })(alsoGivenMemo()),
    source: job.source, reason: job.reason, intent: job.intent, identity: identity.me, access: identity.level,
    cli_version: dv.cliVersion || null, need: 'admin', refused: [], reverts_plan_id: null,
  };
  plan.members = teamMembers(dv, plan.holders); // pool #6j9Rc7wgQhx4qFqr: compared plan to apply
  plan.severity = severityFor(plan, warnRows);
  return plan;
}

// The depth rule for giving to an existing role (Dylan 12/8/26), against the table's live metadata `meta` and the
// privilege row `p`. Returns a problem or null. Organization-wide create, write and append only on an organization-
// owned table that takes no narrower depth; delete, assign and share never wider than businessunit (validate refuses
// those from the file alone; checked again here because a plan file is data).
function addDepthProblem(meta, p, table, access, depthWord) {
  if (NEVER_WIDE.has(access) && WIDE.has(depthWord)) return `${access} on ${table} at ${depthWord} depth is never given to an existing role; businessunit or narrower (Dylan 12/8/26)`;
  if (!ORG_ONLY_ON_ORG_TABLES.has(access) || !WIDE.has(depthWord)) return null;
  const orgOnly = meta.ownership === 'OrganizationOwned' && !p.CanBeBasic && !p.CanBeLocal && !p.CanBeDeep;
  if (depthWord === 'organization' && orgOnly) return null;
  const named = has(ORG_WIDE_BY_NAME, table) && ORG_WIDE_BY_NAME[table].has(access) && !p.CanBeLocal && !p.CanBeDeep;
  if (depthWord === 'organization' && named) return null;
  return `${access} on ${table} at ${depthWord} depth: organization-wide create, write and append go only on organization-owned tables, and write and append on Document Locations by name (Dylan 12/8/26); ${table} takes businessunit or narrower`;
}

// Each entry of an "add" resolved against the table's metadata and the role as `held`: the table's OWN privilege (a
// shared one, like every activity's prv*Activity, would reach other tables), a depth the table takes, the depth rule,
// never one the role already holds. Returns { rows, problems }.
function resolveAdd(dv, entries, role, held) {
  const rows = [];
  const problems = [];
  for (const e of entries) {
    const meta = tablePrivileges(dv, e.table);
    if (!meta) { problems.push(`there is no table named ${e.table}`); continue; }
    if (meta.set && APP_DEFINITION_SETS.has(meta.set)) { problems.push(`${e.table} is part of how the app itself is built (the toolkit's app-definition list); its privileges are changed by hand in the admin center`); continue; }
    const depth = DEPTH[e.depth];
    for (const a of e.access) {
      const p = meta.privileges.find((x) => x.PrivilegeType === ACCESS[a]);
      if (!p) { problems.push(`${e.table} has no ${a} privilege`); continue; }
      if (privilegeTable(p.Name) !== e.table) { problems.push(`${a} on ${e.table} is the privilege ${p.Name}, which is not ${e.table}'s own (it covers other tables too); change it in the admin center`); continue; }
      if (!p[CAN[depth]]) {
        const ok = Object.entries(CAN).filter(([, flag]) => p[flag]).map(([d]) => WORD_FOR[d]);
        problems.push(`${a} on ${e.table} cannot be given at ${e.depth} depth${meta.ownership === 'OrganizationOwned' ? ' (an organization-owned table)' : ''}; it allows ${ok.join(', ') || 'none'}`);
        continue;
      }
      const rule = addDepthProblem(meta, p, e.table, a, e.depth);
      if (rule) { problems.push(rule); continue; }
      const h = held.find((x) => x.id === low(p.PrivilegeId));
      if (h) { problems.push(`'${role}' already gives ${a} on ${e.table} (${WORD_FOR[h.depth] || h.depth}); this adds only privileges the role does not hold (changing a depth is not built)`); continue; }
      rows.push({ table: e.table, access: a, depth_word: e.depth, depth, privilege_id: low(p.PrivilegeId), privilege_name: String(p.Name), org_table: meta.ownership === 'OrganizationOwned' });
    }
  }
  return { rows, problems };
}

// The members of each team that holds the role (a team-held role reaches every member; measured 12/8/26: the Case
// Management role is held ONLY through the Entra team Homeless Case Management): enabled people by name, disabled
// accounts counted. `holders.ids` carries each team as "team:<id>".
function teamMembers(dv, holdersRow) {
  const out = [];
  for (const k of holdersRow.ids || []) {
    if (!k.startsWith('team:')) continue;
    const teamId = k.slice(5);
    const t = dv.get(`teams(${teamId})?$select=teamid,name`);
    const people = [];
    let disabled = 0;
    const ids = [];
    for (const u of allRows(dv, `teams(${teamId})/teammembership_association?$select=systemuserid,fullname,isdisabled`)) {
      // `ids` (review 12/8 F3): every member by account id, so a member swapped for another account of the same name,
      // or one disabled account for another, is a change.
      ids.push(`${low(u.systemuserid)}${u.isdisabled === true ? ':disabled' : ''}`);
      if (u.isdisabled === true) disabled += 1;
      else people.push(String(u.fullname || u.systemuserid));
    }
    out.push({ team: String((t && t.name) || teamId), people: people.sort(), disabled, ids: ids.sort() });
  }
  return out.sort((a, b) => a.team.localeCompare(b.team));
}

async function planAdd(dv, job, envInfo, identity, warnRows) {
  const app = envInfo.name;
  const found = editableRole(dv, job.role);
  if (found.problem) throw new PlanRefused([found.problem], 'invalid_job');
  const root = found.root;
  if (isFlowWriterRole(String(root.name))) throw new PlanRefused(['the Flow Writer role is changed only by making it again, never by adding to it'], 'invalid_job');
  const roleId = low(root.roleid);
  const held = rolePrivileges(dv, roleId);
  const { rows, problems } = resolveAdd(dv, job.add, String(root.name), held);
  if (problems.length) throw new PlanRefused(problems, 'invalid_job');
  const plan = {
    contract: CONTRACT, kind: 'securityrole', env: job.env, host: envInfo.host, app, mode: 'securityrole', action: 'add',
    name: String(root.name), role_id: roleId, unit: { id: low(root._businessunitid_value) }, privileges: rows,
    before: held.map(({ name, id, depth }) => ({ name, id, depth })),
    source: job.source, reason: job.reason, intent: job.intent, identity: identity.me, access: identity.level,
    cli_version: dv.cliVersion || null, need: 'admin', refused: [], reverts_plan_id: null,
  };
  Object.assign(plan, disclosure(dv, plan));
  plan.severity = severityFor(plan, warnRows);
  return plan;
}

async function planSecurityRole(dv, job, { envs, access, warnRows = severity.DEFAULT_WARN_ROWS }) {
  const envInfo = envs[job.env];
  if (job.action === 'remove') return planRemove(dv, job, envInfo, admin(dv, job.env, envInfo.name, access), warnRows);
  if (job.action === 'add') return planAdd(dv, job, envInfo, admin(dv, job.env, envInfo.name, access), warnRows);
  const app = envInfo.name;
  const identity = admin(dv, job.env, app, access);
  const problems = [];
  const clash = rolesNamed(dv, job.name);
  if (clash.length) problems.push(`a role named '${clash[0].name}' already exists in the ${app}; choose another name`);
  const units = rootUnit(dv);
  if (units.length !== 1) problems.push(`could not read the ${app}'s root business unit (${units.length} found)`);
  const { rows, problems: p2 } = resolvePrivileges(dv, job.privileges, job.name);
  problems.push(...p2);
  if (problems.length) throw new PlanRefused(problems, 'invalid_job');
  const plan = {
    contract: CONTRACT, kind: 'securityrole', env: job.env, host: envInfo.host, app, mode: 'securityrole', action: 'create',
    name: job.name, description: job.description || null, writes: job.writes, unit: { id: low(units[0].businessunitid), name: String(units[0].name) },
    privileges: rows, source: job.source, reason: job.reason, intent: job.intent, identity: identity.me, access: identity.level,
    cli_version: dv.cliVersion || null, need: 'admin', refused: [], reverts_plan_id: null,
  };
  plan.severity = severityFor(plan, warnRows);
  return plan;
}

function admin(dv, env, app, access) {
  const me = whoAmI(dv);
  if (!me.email) throw new PlanRefused(['could not read your email from Dataverse; access cannot be checked'], 'no_identity');
  const acc = accessFor(resolveAccess(access, dv, env), me.email, env);
  if (!atLeast(acc.level, 'admin')) {
    throw new PlanRefused([`a security role decides what someone can see and change in the ${app}, so it takes admin access; ${me.fullname} has ${acc.level}. Ask Dylan.`],
      atLeast(acc.level, 'write') ? 'not_permitted' : 'access_read');
  }
  return { me, level: acc.level };
}

// ---------- the pop-up ----------

function privLines(plan) {
  const byTable = new Map();
  const named = [];
  for (const r of plan.privileges) {
    if (r.named === true) { named.push(`${r.privilege_name} (${r.depth_word})`); continue; }
    if (!byTable.has(r.table)) byTable.set(r.table, []);
    byTable.get(r.table).push(`${r.access} (${r.depth_word})`);
  }
  return [...[...byTable].map(([t, xs]) => `    ${t}: ${xs.join(', ')}`), ...(named.length ? [`    by name, no table: ${named.join(', ')}`] : [])];
}

// The one exception, said in the prompt whenever a plan uses it (Dylan 12/1/26).
function exceptionLines(plan) {
  const used = plan.privileges.filter((r) => r.named === true || (r.access !== 'read' && PROTECTED.has(r.table)));
  if (!used.length) return [];
  return [`  ONE-ROLE EXCEPTION (Dylan 12/1/26): ${used.map((r) => (r.named === true ? r.privilege_name : `${r.access} on ${r.table} (${r.depth_word})`)).join(', ')}.`,
    `  No other role made here may hold these; '${FLOW_WRITER_ROLE}' is the role the SBRM Toolkit Flow Writer app holds to turn on and edit flows.`];
}

function editLines(plan) {
  return plan.privileges.map((r) => `    ${r.table}: ${r.access} (${WORD_FOR[r.depth] || r.depth})`);
}

// Every other role giving the privilege, held or not (review F9), each with the depth it gives it at (F22).
function alsoLines(plan) {
  const out = [];
  for (const g of plan.also_given || []) {
    const who = (r) => [r.people ? plural(r.people, 'person', 'people') : null, r.apps ? plural(r.apps, 'application user') : null, r.teams.length ? `teams: ${r.teams.join(', ')}` : null].filter(Boolean).join('; ') || 'held by nobody';
    const at = (r) => (r.depth ? `at ${WORD_FOR[r.depth] || r.depth} depth; ` : '');
    const text = g.roles.length ? g.roles.map((r) => `${r.name} (${at(r)}${who(r)})`).join(', ') : 'no other role';
    out.push(`    ${g.privilege_name}: ${text}`);
  }
  return out;
}

function securityRoleSummary(plan) {
  const out = [...severity.block(plan.severity), title(plan), ''];
  if (plan.action === 'remove') {
    const h = plan.holders;
    out.push('  Taking off:', ...editLines(plan),
      `  Held by: ${holderText(h)}${h.teams.length ? ` (teams: ${h.teams.join(', ')})` : ''}`,
      ...((h.apps || []).length ? [`  Application users holding it (an integration that loses this stops working): ${h.apps.join(', ')}`] : []),
      ...(h.disabled ? [`  ${plural(h.disabled, 'disabled account')} also hold${h.disabled === 1 ? 's' : ''} it; nothing changes for them.`] : []),
      '  Still given by other roles (anyone holding one keeps it at that role\'s depth, since privileges add up):', ...alsoLines(plan),
      '  People already signed in may keep it until they sign out and back in.', '',
      '  Can be undone with revert (it gives these privileges back at the same depth, while the role is as this leaves it).');
  } else if (plan.action === 'add') {
    const h = plan.holders || { people: [], apps: [], teams: [], disabled: 0 };
    const wide = orgWide(plan);
    out.push('  Giving:', ...editLines(plan),
      ...(wide.length ? [`  ORGANIZATION-WIDE (Dylan 12/8/26: organization-owned tables, and Document Locations by name): ${wide.map(([t, accs]) => `${accs.join(', ')} on ${t}`).join('; ')}.`,
        '  Everyone holding the role can change every row of those tables.'] : []),
      `  Held by: ${holderText(h)}${h.teams.length ? ` (teams: ${h.teams.join(', ')})` : ''}`,
      ...((plan.members || []).length ? ['  Team members who gain it:', ...plan.members.map((m) => `    ${m.team}: ${m.people.join(', ') || 'no enabled member'}${m.disabled ? ` (and ${plural(m.disabled, 'disabled account')})` : ''}`)] : []),
      ...((h.apps || []).length ? [`  Application users holding it: ${h.apps.join(', ')}`] : []),
      ...(h.disabled ? [`  ${plural(h.disabled, 'disabled account')} also hold${h.disabled === 1 ? 's' : ''} it directly.`] : []),
      '  People already signed in may need to sign out and back in before it takes effect.', '',
      '  Can be undone with revert (it takes off exactly these privileges, while the role is as this leaves it).');
  } else if (plan.action === 'restore') {
    // The same disclosure as a removal (review F13, requirement 6): giving back ADDS access for everyone holding the role.
    const h = plan.holders || { people: [], apps: [], teams: [], disabled: 0 };
    out.push(`  Giving back, as the Write Log row for plan ${plan.reverts_plan_id} says it took them off:`, ...plan.privileges.map((p) => `    ${p.name} (${WORD_FOR[p.depth] || p.depth})`),
      `  Held by: ${holderText(h)}${h.teams.length ? ` (teams: ${h.teams.join(', ')})` : ''}; each of them gains these again.`,
      ...((h.apps || []).length ? [`  Application users holding it: ${h.apps.join(', ')}`] : []),
      ...(h.disabled ? [`  ${plural(h.disabled, 'disabled account')} also hold${h.disabled === 1 ? 's' : ''} it.`] : []),
      '  Also given by other roles:', ...alsoLines(plan), '',
      '  Not undone by revert: take them off again with a new job.');
  } else if (plan.action === 'delete') {
    out.push(`  Nobody holds it. Its ${plan.expect_privileges.length} privileges are what the plan that made it left.`, '', '  Not undone by revert: re-create it with a new job.');
  } else {
    out.push('  Privileges:', ...privLines(plan), ...exceptionLines(plan), `  Business unit: ${plan.unit.name} (Dataverse copies the role to every business unit)`,
      '  Dataverse also gives every new role its baseline at organization depth: Read on plug-ins and SDK messages, and Read,',
      '  Create and Write on SharePoint data (the 10/21 hand-made role carries the same). The read-back lists it.', '',
      '  Can be undone with revert (it deletes the role, while nobody holds it).');
  }
  out.push('', `Reason given: ${plan.reason}`);
  return out.join('\n');
}

function securityRoleDetail(plan, { id } = {}) {
  const out = [...severity.block(plan.severity), title(plan), '', `Requested by: ${plan.identity.fullname} (${plan.identity.email})`, `Reason given: ${plan.reason}`, `Made by: ${plan.source}`];
  if (id) out.push(`Plan: ${id}`);
  if (plan.reverts_plan_id) out.push(`Undoes plan: ${plan.reverts_plan_id}`);
  out.push(`Access needed: admin (a security role decides what someone can see and change); ${plan.identity.fullname} has ${plan.access}`, '');
  if (plan.action === 'add') {
    out.push(`Role: ${plan.role_id} (business unit ${plan.unit.id})`);
    for (const r of plan.privileges) out.push(`  add ${r.privilege_name} at ${r.depth} (${r.privilege_id})`);
    const h = plan.holders || { people: [], apps: [], teams: [] };
    out.push(`Held by: ${h.people.join(', ') || 'no person directly'}${(h.apps || []).length ? `; application users: ${h.apps.join(', ')}` : ''}${h.teams.length ? `; teams: ${h.teams.join(', ')}` : ''}${h.disabled ? `; disabled accounts: ${h.disabled}` : ''}`);
    if ((plan.members || []).length) out.push(`Team members: ${plan.members.map((m) => `${m.team}: ${m.people.join(', ') || 'none enabled'}; disabled: ${m.disabled}`).join(' | ')}`);
  } else if (plan.action === 'remove' || plan.action === 'restore') {
    out.push(`Role: ${plan.role_id}`);
    if (plan.action === 'remove') {
      for (const r of plan.privileges) out.push(`  remove ${r.privilege_name} (held at ${r.depth}; ${r.privilege_id})`);
      out.push(`Held by: ${plan.holders.people.join(', ') || 'no person'}${(plan.holders.apps || []).length ? `; application users: ${plan.holders.apps.join(', ')}` : ''}${plan.holders.teams.length ? `; teams: ${plan.holders.teams.join(', ')}` : ''}${plan.holders.disabled ? `; disabled accounts: ${plan.holders.disabled}` : ''}`);
      out.push('Other roles giving the same privilege:', ...alsoLines(plan));
    } else {
      for (const p of plan.privileges) out.push(`  add back ${p.name} at ${p.depth} (${p.id})`);
      const h = plan.holders || { people: [], apps: [], teams: [] };
      out.push(`Held by: ${h.people.join(', ') || 'no person'}${(h.apps || []).length ? `; application users: ${h.apps.join(', ')}` : ''}${h.teams.length ? `; teams: ${h.teams.join(', ')}` : ''}${h.disabled ? `; disabled accounts: ${h.disabled}` : ''}`);
      out.push('Other roles giving the same privilege:', ...alsoLines(plan));
    }
  } else if (plan.action === 'delete') {
    out.push(`Role: ${plan.role_id}`, ...plan.expect_privileges.map((p) => `  ${p.name} (${p.depth})`));
  } else {
    if (plan.description) out.push(`Description: ${plan.description}`);
    out.push(`Business unit: ${plan.unit.name} (${plan.unit.id})`);
    for (const r of plan.privileges) out.push(`  ${r.privilege_name} at ${r.depth} (${r.privilege_id})`);
  }
  return out.join('\n');
}

// ---------- apply ----------

function planShapeProblems(plan) {
  const bad = [];
  if (!plan || plan.mode !== 'securityrole') bad.push(`the mode "${plan && plan.mode}"`);
  if (!plan || !oneLine(plan.name, 100) || !String(plan.name).startsWith('#_ ')) bad.push('a role name outside the "#_ " form');
  if (plan && plan.action === 'create') {
    if (!obj(plan.unit) || !GUID.test(String(plan.unit.id))) bad.push('a business unit that is not a GUID');
    if (!Array.isArray(plan.privileges) || !plan.privileges.length) bad.push('no privileges');
    else {
      for (const r of plan.privileges) {
        if (obj(r) && (has(r, 'named') || r.access === 'privilege' || r.table === null)) {
          // The one exception's no-table privileges: only on the Flow Writer role, only its two, only as a plan makes
          // them. ANY row that looks named comes here and must be exactly so (review 12/1 F1: `named: 1` passed as a
          // table row here while apply treated it as named).
          const ok = r.named === true && isFlowWriterRole(plan.name) && FLOW_WRITER_NAMED.has(low(r.privilege_name)) && GUID.test(String(r.privilege_id))
            && r.table === null && r.access === 'privilege' && r.depth === 'Global' && r.depth_word === 'organization' && plan.writes === true;
          if (!ok) { bad.push(`the privilege ${r.privilege_name} by name`); break; }
          continue;
        }
        // The table as validate leaves it: a lowercase logical name (review 12/1 F8: 'Workflow' skipped the protected check).
        if (!obj(r) || typeof r.table !== 'string' || !TABLE.test(r.table) || !GUID.test(String(r.privilege_id)) || !has(ACCESS, r.access) || DEPTH[r.depth_word] !== r.depth) { bad.push('a privilege row that is not one a plan makes'); break; }
        if (!plan.writes && r.access !== 'read') { bad.push(`${r.access} on a read-only role`); break; }
        if (WRITE_CLASS.has(r.access) && r.depth === 'Global') { bad.push(`${r.access} at organization depth`); break; }
        if (r.access !== 'read' && PROTECTED.has(r.table) && !flowWriterLifts(plan.name, r.table, [r.access], r.depth_word)) { bad.push(`${r.access} on ${r.table}`); break; }
        if (r.access !== 'read' && isFlowWriterRole(plan.name) && !has(FLOW_WRITER_TABLES, r.table)) { bad.push(`${r.access} on ${r.table} for the Flow Writer role`); break; }
      }
    }
  } else if (plan && plan.action === 'delete') {
    if (!GUID.test(String(plan.role_id)) || !Array.isArray(plan.expect_privileges)) bad.push('no role or before state');
  } else if (plan && plan.action === 'remove') {
    // 1.11.53 review F6: a unit is required, as for add and restore, so the unit check below is never passed by omission.
    if (!GUID.test(String(plan.role_id)) || !obj(plan.unit) || !GUID.test(String(plan.unit.id)) || !Array.isArray(plan.before) || !obj(plan.holders)) bad.push('no role or before state');
    if (!Array.isArray(plan.privileges) || !plan.privileges.length) bad.push('no privileges');
    else {
      for (const r of plan.privileges) {
        if (!obj(r) || !GUID.test(String(r.privilege_id)) || !has(ACCESS, r.access) || !CAN[r.depth]) { bad.push('a privilege row that is not one a plan makes'); break; }
        // The prompt shows depth_word (1.11.52 review r3 F1): it must name the depth the row takes off.
        if (r.depth_word !== (WORD_FOR[r.depth] || r.depth)) { bad.push(`${r.access} on ${r.table} is shown at ${r.depth_word} but takes off ${WORD_FOR[r.depth] || r.depth}`); break; }
        if (PROTECTED.has(r.table)) { bad.push(`${r.access} on ${r.table}`); break; }
      }
    }
  } else if (plan && plan.action === 'add') {
    // 1.11.52. Organization-wide create/write/append rows are re-proven against live metadata at apply (addRowsProblem);
    // here a row is only ever one resolveAdd makes, and delete/assign/share never wider than businessunit.
    if (!GUID.test(String(plan.role_id)) || !obj(plan.unit) || !GUID.test(String(plan.unit.id)) || !Array.isArray(plan.before) || !obj(plan.holders) || !Array.isArray(plan.members)) bad.push('no role or before state');
    if (isFlowWriterRole(plan.name)) bad.push('the Flow Writer role');
    if (!Array.isArray(plan.privileges) || !plan.privileges.length) bad.push('no privileges');
    else {
      for (const r of plan.privileges) {
        if (!obj(r) || typeof r.table !== 'string' || !TABLE.test(r.table) || !GUID.test(String(r.privilege_id)) || !has(ACCESS, r.access) || DEPTH[r.depth_word] !== r.depth) { bad.push('a privilege row that is not one a plan makes'); break; }
        if (PROTECTED.has(r.table)) { bad.push(`${r.access} on ${r.table}`); break; }
        if (NEVER_WIDE.has(r.access) && WIDE.has(r.depth_word)) { bad.push(`${r.access} at ${r.depth_word} depth`); break; }
      }
    }
  } else if (plan && plan.action === 'restore') {
    // The one place write-class access at organization depth is ADDED here: only as a restore of a logged removal,
    // and only off the security and code tables.
    if (!GUID.test(String(plan.role_id)) || !obj(plan.unit) || !GUID.test(String(plan.unit.id)) || !Array.isArray(plan.expect_privileges)) bad.push('no role or before state');
    if (!plan.reverts_plan_id) bad.push('a restore that is not the undo of a logged removal');
    if (!Array.isArray(plan.privileges) || !plan.privileges.length) bad.push('no privileges');
    else {
      for (const p of plan.privileges) {
        if (!obj(p) || !GUID.test(String(p.id)) || !CAN[p.depth] || typeof p.name !== 'string') { bad.push('a privilege row that is not one a plan makes'); break; }
        const t = privilegeTable(p.name);
        if (!t || PROTECTED.has(t)) { bad.push(`${p.name}`); break; }
        // The guard's prompt shows `plain` (1.11.52 review r4 F1): it must be what this row gives.
        if (p.plain !== undefined && p.plain !== plainPrivilege(p)) { bad.push(`${p.name} shown as "${p.plain}"`); break; }
      }
    }
  } else bad.push(`the action "${plan && plan.action}"`);
  return bad;
}

const refuse = (msg, code) => { throw new ApplyRefused(`${msg} Nothing was written; make a new plan.`, code); };

async function applySecurityRole(plan, deps, { id, file, fs }) {
  const { access, connect, confirm, now = new Date() } = deps;
  if (planTooOld(plan, now, MAX_AGE_MS)) throw new ApplyRefused(STALE_TEXT, 'stale_plan');
  const shapeBad = planShapeProblems(plan);
  if (shapeBad.length) throw new ApplyRefused(`this plan file asks to write ${shapeBad.join(', ')}, which no security role plan writes. It was changed after it was made; make a new plan. Nothing was written.`, 'plan_tampered');
  const dv = connect(plan.host);
  const me = whoAmI(dv);
  if (me.systemuserid !== plan.identity.systemuserid) throw new ApplyRefused(`this plan was made by ${plan.identity.fullname}; you are signed in as ${me.fullname}. Nothing was written.`, 'different_person');
  const acc = accessFor(resolveAccess(access, dv, plan.env), me.email, plan.env);
  if (!atLeast(acc.level, 'admin')) throw new ApplyRefused(`a security role takes admin access; you have ${acc.level}. Nothing was written.`, 'access_revoked');
  const c = { id, file, fs, confirm, now };
  if (plan.action === 'delete') return applyDelete(plan, dv, me, acc, c);
  if (plan.action === 'remove') return applyRemove(plan, dv, me, acc, c);
  if (plan.action === 'add') return applyAdd(plan, dv, me, acc, c);
  if (plan.action === 'restore') return applyRestore(plan, dv, me, acc, c);
  return applyCreate(plan, dv, me, acc, c);
}

// The role as the plan saw it: same root, same name, still SBRM's own, and holding exactly `expect` (a list of
// {id, depth}). Returns the privileges read now, or { problem, code }.
function editChecks(dv, plan, expect, { revertOf = null } = {}) {
  const r = readRole(dv, plan.role_id);
  if (!r) return { problem: `the role '${plan.name}' is gone`, code: 'snapshot_moved' };
  // Exactly, case included (1.11.52 review r3 F2): a case-only rename could otherwise turn a role into the Flow Writer
  // role, whose exception is matched case and all, after the plan was checked against the old name.
  if (String(r.name) !== plan.name) return { problem: `the role ${plan.role_id} is now named '${r.name}', not '${plan.name}'`, code: 'snapshot_moved' };
  if (!isRoot(r)) return { problem: `'${r.name}' ${plan.role_id} is a business unit's copy, not the role itself`, code: 'not_permitted' };
  if (r.ismanaged || NEVER_NAMED.has(low(r.name)) || !String(r.name).startsWith('#_ ')) return { problem: `'${r.name}' is not one of SBRM's own "#_ " roles`, code: 'not_permitted' };
  const now = rolePrivileges(dv, plan.role_id).map(({ name, id, depth }) => ({ name, id, depth }));
  if (!sameSet(now, expect)) return { problem: `'${r.name}''s privileges changed since ${revertOf ? `plan ${revertOf}` : 'the plan'}, so this would work from a stale picture`, code: 'snapshot_moved' };
  return { now, role: r };
}

// The prompt's holders and other roles, read again now (review F12): the plan may be up to a day old, and the person
// approved on Claude Code's prompt, which the guard builds from the PLAN before this runs. So any change to who holds the
// role, or to the other roles giving each privilege, is refused: what was approved is what the plan showed.
const canon = (x) => JSON.stringify(x);
function viewNow(dv, plan, acc, warnRows) {
  const view = { ...plan, ...disclosure(dv, plan), access: acc.level };
  view.severity = severityFor(view, warnRows);
  if (canon(view.holders) !== canon(plan.holders) || canon(view.also_given) !== canon(plan.also_given) || canon(view.members) !== canon(plan.members)
    || severity.grew(plan.severity, view.severity)) {
    refuse(`who holds the role '${plan.name}', or which other roles give these privileges, changed since the plan (now held by ${holderText(view.holders)}), so the approval was for another picture.`, 'snapshot_moved');
  }
  return view;
}

// Each privilege the removal takes off, worked out again from the table's metadata and the role as read now
// (advisor 11/23, the house rule that nothing a plan says about itself decides what is written): the same id and name
// for that table and access, held now at the depth that will be logged for the undo. Returns a problem or null.
function removeRowsProblem(dv, plan, held) {
  for (const r of plan.privileges) {
    const meta = tablePrivileges(dv, r.table);
    const p = meta && meta.privileges.find((x) => x.PrivilegeType === ACCESS[r.access]);
    if (!p || low(p.PrivilegeId) !== low(r.privilege_id) || String(p.Name) !== r.privilege_name || privilegeTable(p.Name) !== r.table) return `${r.access} on ${r.table} is not the privilege the plan names`;
    const h = held.find((x) => same(x.id, r.privilege_id));
    if (!h || h.depth !== r.depth) return `'${plan.name}' does not hold ${r.privilege_name} at ${r.depth} now`;
  }
  return null;
}

const heldBy = (v) => ({ people: v.holders.people, apps: v.holders.apps || [], teams: v.holders.teams, disabled: v.holders.disabled || 0 });

// A removal or restore is in the role's business unit the plan read (pool #6j86qx78rRx5P9QJ). Strict since 1.11.53
// (review F6): both shapes require a unit GUID, so a plan without one counts as moved rather than skipping the check.
const unitMoved = (role, plan) => !(plan.unit && plan.unit.id) || !same(role._businessunitid_value, plan.unit.id);

// After the Yes (pool #6j86qx78rRx5P9QJ, 12/12/26; the add's review 12/8 F1 fix carried to remove and restore): who
// holds the role and the members of each team holding it, by account, read again and compared with viewNow's read, the
// one already compared with the plan (1.11.54 C1 review F1: a second, uncompared members read before the prompt let a
// member added between the two through). Not the other roles giving each privilege: that read is the slow one (59 s live on a
// 14-privilege undo) and what it shows does not change what is written.
// A remove or restore plan made before 1.11.54 records no team members, so the plan-to-apply comparison cannot be made:
// it is refused, never passed (pool #6j9Rc7wgQhx4qFqr).
function needMembers(plan) {
  if (!Array.isArray(plan.members)) refuse('this plan was made by an older toolkit and does not record the members of the teams holding the role.', 'stale_plan');
}

function stillSameHolders(dv, plan, view) {
  const holders = holdersDetail(dv, plan.role_id);
  if (canon(holders) !== canon(view.holders) || canon(teamMembers(dv, holders)) !== canon(view.members)) {
    refuse(`Something changed while the approval was waiting: who holds the role '${plan.name}', or the members of a team holding it, changed (now held by ${holderText(holders)}).`, 'snapshot_moved');
  }
}

function applyRemove(plan, dv, me, acc, { id, file, fs, confirm, now }) {
  needMembers(plan);
  const c = editChecks(dv, plan, plan.before);
  if (c.problem) refuse(`${c.problem}.`, c.code);
  if (unitMoved(c.role, plan)) refuse(`'${plan.name}' is in another business unit than the plan read.`, 'snapshot_moved');
  const rowsBad = removeRowsProblem(dv, plan, c.now);
  if (rowsBad) refuse(`${rowsBad}.`, 'plan_tampered');
  const view = viewNow(dv, plan, acc, plan.severity && plan.severity.warn_rows);
  const answer = confirm({ summaryText: securityRoleSummary(view), detailText: securityRoleDetail(view, { id }), title: `SBRM: approve taking privileges off this security role in the ${plan.app}?` });
  const base = baseEntry(plan, me, id, now, view);
  if (!answer.approved) return { entry: { ...base, outcome: 'cancelled', note: answer.note || null, rows: [] }, outcome: 'cancelled', person: me, dv, written: 0, rows: [], left_out: [] };
  // The prompt can wait minutes: after the Yes, the role, its business unit, every privilege against live metadata,
  // who holds it and the team members are checked again.
  const again = editChecks(dv, plan, plan.before);
  if (again.problem) refuse(`Something changed while the approval was waiting: ${again.problem}.`, again.code);
  if (unitMoved(again.role, plan)) refuse(`Something changed while the approval was waiting: '${plan.name}' is in another business unit than the plan read.`, 'snapshot_moved');
  const rowsAgain = removeRowsProblem(dv, plan, again.now);
  if (rowsAgain) refuse(`Something changed while the approval was waiting: ${rowsAgain}.`, 'snapshot_moved');
  stillSameHolders(dv, plan, view);

  const removed = plan.privileges.map((r) => ({ name: r.privilege_name, id: r.privilege_id, depth: r.depth }));
  // `held_by` (round-2 review F20): who held the role at the approval, kept in the log (the plan file is deleted).
  const row = { name: `'${plan.name}'`, action: 'remove', id: plan.role_id, role: { name: plan.name }, unit: plan.unit, before: { privileges: removed }, after: null, held_by: heldBy(view) };
  const judge = (got) => {
    const gone = new Set(removed.map((p) => low(p.id)));
    const still = removed.filter((p) => got.some((g) => low(g.id) === low(p.id)));
    const expect = plan.before.filter((p) => !gone.has(low(p.id)));
    const gotK = new Set(got.map(pkey));
    const expK = new Set(expect.map(pkey));
    const lost = expect.filter((p) => !gotK.has(pkey(p)));
    const extra = got.filter((p) => !expK.has(pkey(p)) && !gone.has(low(p.id)));
    return !still.length && !lost.length && !extra.length ? 'written'
      : `read-back mismatch:${still.length ? ` still held ${still.map((p) => p.name).join(', ')}` : ''}${lost.length ? ` lost ${lost.map((p) => `${p.name} (${p.depth})`).join(', ')}` : ''}${extra.length ? ` unexpected ${extra.map((p) => `${p.name} (${p.depth})`).join(', ')}` : ''}`;
  };
  let sent = 0;
  try {
    for (const r of plan.privileges) { dv.removeRolePrivilege(plan.role_id, r.privilege_id); sent += 1; }
    const got = rolePrivileges(dv, plan.role_id).map(({ name, id: pid, depth }) => ({ name, id: pid, depth }));
    row.after = { privileges: got };
    row.outcome = judge(got);
  } catch (e) {
    // Every call answered = the throw is the read-back's (pool #6j9WcPGC4QJ4w96r).
    row.outcome = sent === removed.length ? READ_BACK_FAILED(e)
      : `failed: ${e.message}${sent ? ` (${sent} of ${removed.length} taken off before it stopped)` : ''}`;
    try { row.after = { privileges: rolePrivileges(dv, plan.role_id).map(({ name, id: pid, depth }) => ({ name, id: pid, depth })) }; } catch { row.after = null; }
    // A call that landed but lost its answer (a timeout; round-2 review F11): the read-back decides, never the error.
    if (row.after && judge(row.after.privileges) === 'written') {
      row.outcome = 'written';
      row.notes = [`a call's answer was lost (${String(e.message).slice(0, 160)}), but the role reads back exactly as asked`];
    }
  }
  row.changes = [{ label: 'Security role', old_text: `${plan.name}: ${removed.map((p) => p.name).join(', ')}`, new_text: row.outcome === 'written' ? 'taken off' : row.outcome }];
  const planLeft = spendPlanFile(file, fs);
  const ok = row.outcome === 'written' ? 1 : 0;
  const outcome = ok ? 'applied' : 'applied with problems';
  return { plan_left: planLeft, entry: { ...base, outcome, rows: [row] }, outcome, person: me, dv, written: ok, rows: [row], left_out: [] };
}

// Each privilege the add gives, worked out again from the table's metadata and the role as read now (nothing a plan
// says about itself decides what is written): the same id and name for that table and access, the depth still allowed
// and still within the 12/8/26 rule, not held now. Returns a problem and its code, or null.
function addRowsProblem(dv, plan, held) {
  const entries = [];
  for (const r of plan.privileges) {
    let e = entries.find((x) => x.table === r.table);
    if (!e) { e = { table: r.table, access: [], depth: r.depth_word }; entries.push(e); }
    if (e.depth !== r.depth_word) return { problem: `the plan gives ${r.table} two depths`, code: 'plan_tampered' };
    if (e.access.includes(r.access)) return { problem: `the plan names ${r.access} on ${r.table} twice`, code: 'plan_tampered' };
    e.access.push(r.access);
  }
  const again = resolveAdd(dv, entries, plan.name, held);
  if (again.problems.length) return { problem: `since the plan: ${again.problems.join('; ')}`, code: 'snapshot_moved' };
  for (const r of plan.privileges) {
    const own = again.rows.find((x) => x.table === r.table && x.access === r.access);
    if (!own || own.privilege_id !== low(r.privilege_id) || own.privilege_name !== r.privilege_name || own.depth !== r.depth) return { problem: `${r.access} on ${r.table} is not the privilege the plan names`, code: 'plan_tampered' };
  }
  return null;
}

function applyAdd(plan, dv, me, acc, { id, file, fs, confirm, now }) {
  const c = editChecks(dv, plan, plan.before);
  if (c.problem) refuse(`${c.problem}.`, c.code);
  if (!same(c.role._businessunitid_value, plan.unit.id)) refuse(`'${plan.name}' is in another business unit than the plan read.`, 'snapshot_moved');
  const rowsBad = addRowsProblem(dv, plan, c.now);
  if (rowsBad) refuse(`${rowsBad.problem}.`, rowsBad.code);
  const view = viewNow(dv, plan, acc, plan.severity && plan.severity.warn_rows);
  const answer = confirm({ summaryText: securityRoleSummary(view), detailText: securityRoleDetail(view, { id }), title: `SBRM: approve giving privileges to this security role in the ${plan.app}?` });
  const base = baseEntry(plan, me, id, now, view);
  if (!answer.approved) return { entry: { ...base, outcome: 'cancelled', note: answer.note || null, rows: [] }, outcome: 'cancelled', person: me, dv, written: 0, rows: [], left_out: [] };
  // The prompt can wait minutes: after the Yes, everything checked before it is checked again (review 12/8 F1): the
  // role and its business unit, every privilege against live metadata and the depth rule, who holds it and the team
  // members by account.
  const again = editChecks(dv, plan, plan.before);
  if (again.problem) refuse(`Something changed while the approval was waiting: ${again.problem}.`, again.code);
  if (!same(again.role._businessunitid_value, plan.unit.id)) refuse(`Something changed while the approval was waiting: '${plan.name}' is in another business unit than the plan read.`, 'snapshot_moved');
  const rowsAgain = addRowsProblem(dv, plan, again.now);
  if (rowsAgain) refuse(`Something changed while the approval was waiting: ${rowsAgain.problem}.`, rowsAgain.code);
  const still = disclosure(dv, plan);
  if (canon(still.holders) !== canon(view.holders) || canon(still.members) !== canon(view.members)) {
    refuse(`Something changed while the approval was waiting: who holds the role '${plan.name}', or the members of a team holding it, changed (now held by ${holderText(still.holders)}).`, 'snapshot_moved');
  }

  const added = plan.privileges.map((r) => ({ name: r.privilege_name, id: low(r.privilege_id), depth: r.depth }));
  // The log keeps action, role, before and after for the undo (log.js KEEP_FOR_UNDO): what was added is after - before.
  const row = { name: `'${plan.name}'`, action: 'add', id: plan.role_id, role: { name: plan.name }, unit: plan.unit, before: { privileges: plan.before }, after: null, added, held_by: heldBy(view), members: view.members };
  const want = [...plan.before, ...added];
  const judge = (got) => {
    if (sameSet(got, want)) return 'written';
    const gotK = new Set(got.map(pkey));
    const wantK = new Set(want.map(pkey));
    const missing = want.filter((p) => !gotK.has(pkey(p)));
    const extra = got.filter((p) => !wantK.has(pkey(p)));
    return `read-back mismatch:${missing.length ? ` ${missing.map((p) => `${p.name} (${p.depth}) missing`).join(', ')}` : ''}${extra.length ? ` unexpected ${extra.map((p) => `${p.name} (${p.depth})`).join(', ')}` : ''}`;
  };
  let sent = false;
  try {
    dv.addRolePrivileges(plan.role_id, added.map((p) => ({ PrivilegeId: p.id, Depth: p.depth, BusinessUnitId: plan.unit.id })));
    sent = true;
    const got = rolePrivileges(dv, plan.role_id).map(({ name, id: pid, depth }) => ({ name, id: pid, depth }));
    row.after = { privileges: got };
    row.outcome = judge(got);
  } catch (e) {
    row.outcome = sent ? READ_BACK_FAILED(e) : `failed: ${e.message}`;
    try { row.after = { privileges: rolePrivileges(dv, plan.role_id).map(({ name, id: pid, depth }) => ({ name, id: pid, depth })) }; } catch { row.after = null; }
    // The one call landed but lost its answer: the read-back decides, never the error.
    if (row.after && judge(row.after.privileges) === 'written') {
      row.outcome = 'written';
      row.notes = [`the call's answer was lost (${String(e.message).slice(0, 160)}), but the role reads back exactly as asked`];
    }
  }
  row.changes = [{ label: 'Security role', old_text: `${plan.name}: without ${added.map((p) => p.name).join(', ')}`, new_text: row.outcome === 'written' ? 'given' : row.outcome }];
  const planLeft = spendPlanFile(file, fs);
  const ok = row.outcome === 'written' ? 1 : 0;
  const outcome = ok ? 'applied' : 'applied with problems';
  return { plan_left: planLeft, entry: { ...base, outcome, rows: [row] }, outcome, person: me, dv, written: ok, rows: [row], left_out: [] };
}

function applyRestore(plan, dv, me, acc, { id, file, fs, confirm, now }) {
  needMembers(plan);
  const c = editChecks(dv, plan, plan.expect_privileges, { revertOf: plan.reverts_plan_id });
  if (c.problem) refuse(`${c.problem}.`, c.code);
  for (const p of plan.privileges) if (privilegeName(dv, p.id) !== p.name) refuse(`the privilege ${p.id} is not ${p.name}.`, 'plan_tampered');
  if (unitMoved(c.role, plan)) refuse(`'${plan.name}' is in another business unit than the plan read.`, 'snapshot_moved');
  const view = viewNow(dv, plan, acc, plan.severity && plan.severity.warn_rows);
  const answer = confirm({ summaryText: securityRoleSummary(view), detailText: securityRoleDetail(view, { id }), title: `SBRM: approve giving privileges back to this security role in the ${plan.app}?` });
  const base = baseEntry(plan, me, id, now, view);
  if (!answer.approved) return { entry: { ...base, outcome: 'cancelled', note: answer.note || null, rows: [] }, outcome: 'cancelled', person: me, dv, written: 0, rows: [], left_out: [] };
  const again = editChecks(dv, plan, plan.expect_privileges, { revertOf: plan.reverts_plan_id });
  if (again.problem) refuse(`Something changed while the approval was waiting: ${again.problem}.`, again.code);
  if (unitMoved(again.role, plan)) refuse(`Something changed while the approval was waiting: '${plan.name}' is in another business unit than the plan read.`, 'snapshot_moved');
  stillSameHolders(dv, plan, view);

  const added = plan.privileges.map((p) => ({ name: p.name, id: low(p.id), depth: p.depth }));
  const row = { name: `'${plan.name}'`, action: 'restore', id: plan.role_id, role: { name: plan.name }, before: { privileges: plan.expect_privileges }, after: null, added, held_by: heldBy(view) };
  const want = [...plan.expect_privileges, ...added];
  const judge = (got) => (sameSet(got, want) ? 'written'
    : `read-back mismatch: the role holds ${got.length} privileges, ${want.length} expected (${added.filter((p) => !got.some((g) => pkey(g) === pkey(p))).map((p) => `${p.name} (${p.depth}) missing`).join(', ') || 'others changed'})`);
  let sent = false;
  try {
    dv.addRolePrivileges(plan.role_id, added.map((p) => ({ PrivilegeId: p.id, Depth: p.depth, BusinessUnitId: plan.unit.id })));
    sent = true;
    const got = rolePrivileges(dv, plan.role_id).map(({ name, id: pid, depth }) => ({ name, id: pid, depth }));
    row.after = { privileges: got };
    row.outcome = judge(got);
  } catch (e) {
    row.outcome = sent ? READ_BACK_FAILED(e) : `failed: ${e.message}`;
    try { row.after = { privileges: rolePrivileges(dv, plan.role_id).map(({ name, id: pid, depth }) => ({ name, id: pid, depth })) }; } catch { row.after = null; }
    // The one call landed but lost its answer (round-2 review F11): the read-back decides.
    if (row.after && judge(row.after.privileges) === 'written') {
      row.outcome = 'written';
      row.notes = [`the call's answer was lost (${String(e.message).slice(0, 160)}), but the role reads back exactly as asked`];
    }
  }
  row.changes = [{ label: 'Security role', old_text: `${plan.name}: without ${added.map((p) => p.name).join(', ')}`, new_text: row.outcome === 'written' ? 'given back' : row.outcome }];
  const planLeft = spendPlanFile(file, fs);
  const ok = row.outcome === 'written' ? 1 : 0;
  const outcome = ok ? 'applied' : 'applied with problems';
  return { plan_left: planLeft, entry: { ...base, outcome, rows: [row] }, outcome, person: me, dv, written: ok, rows: [row], left_out: [] };
}

function baseEntry(plan, me, id, now, view) {
  return {
    time: now.toISOString(), plan_id: id, person: me, env: plan.env, app: plan.app, table: 'roles', mode: 'securityrole', action: plan.action,
    source: plan.source, reason: plan.reason, approval: 'prompt', left_out: [], headline: title(view), reverts_plan_id: plan.reverts_plan_id || null,
  };
}

function applyCreate(plan, dv, me, acc, { id, file, fs, confirm, now }) {
  if (rolesNamed(dv, plan.name).length) refuse(`a role named '${plan.name}' exists since the plan.`, 'snapshot_moved');
  if (!readUnit(dv, plan.unit.id)) refuse(`the business unit ${plan.unit.name} is gone since the plan.`, 'snapshot_moved');
  // The privileges again from metadata: the same ids, the depth still allowed.
  const entries = [];
  for (const r of plan.privileges) {
    if (r.named === true) { entries.push({ privilege: r.privilege_name, depth: 'organization' }); continue; }
    let e = entries.find((x) => x.table === r.table);
    if (!e) { e = { table: r.table, access: [], depth: r.depth_word }; entries.push(e); }
    if (e.depth !== r.depth_word) refuse(`the plan gives ${r.table} two depths.`, 'plan_tampered');
    e.access.push(r.access);
  }
  const again = resolvePrivileges(dv, entries, plan.name);
  if (again.problems.length) refuse(`the tables changed since the plan: ${again.problems.join('; ')}.`, 'snapshot_moved');
  for (const r of plan.privileges) {
    // Each row against ITS OWN re-read row: the same table, access, name, id and depth (review 12/1 F5, F15: a row
    // carrying another row's id, or another privilege's name, matched some row before and was sent as that one).
    const own = (x) => x.table === r.table && x.access === r.access && same(x.privilege_name, r.privilege_name);
    if (!again.rows.some((x) => own(x) && x.privilege_id === r.privilege_id && x.depth === r.depth)) refuse(`${r.privilege_name} is not what the table's metadata says since the plan.`, 'snapshot_moved');
  }
  const view = { ...plan, access: acc.level };
  const answer = confirm({ summaryText: securityRoleSummary(view), detailText: securityRoleDetail(view, { id }), title: `SBRM: approve this new security role in the ${plan.app}?` });
  const base = baseEntry(plan, me, id, now, view);
  if (!answer.approved) return { entry: { ...base, outcome: 'cancelled', note: answer.note || null, rows: [] }, outcome: 'cancelled', person: me, dv, written: 0, rows: [], left_out: [] };
  if (rolesNamed(dv, plan.name).length) refuse(`a role named '${plan.name}' was made while the approval was waiting.`, 'snapshot_moved');

  const asked = plan.privileges.map((r) => ({ name: r.privilege_name, depth: r.depth }));
  const row = { name: `'${plan.name}'`, action: 'create', id: null, role: { name: plan.name, unit: plan.unit }, asked, writes: plan.writes, before: { exists: false }, after: null, baseline: null };
  let roleId = null;
  let sent = false; // the role was made and its privileges given: a throw after that is the read-back's
  let answered = false; // the create was answered, so a role exists even when its id is not known (1.11.55 C1 review F5)
  try {
    const made = dv.createRole(plan.name, plan.unit.id, plan.description || undefined) || {};
    answered = true;
    roleId = GUID.test(String(made.roleid)) ? low(made.roleid) : null;
    if (!roleId) {
      const found = rolesNamed(dv, plan.name).filter((r) => same(r._businessunitid_value, plan.unit.id));
      if (found.length === 1) roleId = low(found[0].roleid);
    }
    if (!roleId) throw new Error('the role was sent but could not be found by its name afterwards');
    row.id = roleId;
    row.baseline = rolePrivileges(dv, roleId).map(({ name, depth }) => ({ name, depth }));
    dv.addRolePrivileges(roleId, plan.privileges.map((r) => ({ PrivilegeId: r.privilege_id, Depth: r.depth, BusinessUnitId: plan.unit.id })));
    sent = true;
    const got = rolePrivileges(dv, roleId).map(({ name, depth }) => ({ name, depth }));
    row.after = { role_id: roleId, privileges: got };
    const gotKeys = new Set(got.map((p) => key(p.name, p.depth)));
    const missing = asked.filter((p) => !gotKeys.has(key(p.name, p.depth)));
    const allowed = new Set([...asked, ...row.baseline.filter((p) => KNOWN_BASELINE.has(low(p.name)) && p.depth === 'Global')].map((p) => key(p.name, p.depth)));
    const extra = got.filter((p) => !allowed.has(key(p.name, p.depth)));
    row.outcome = !missing.length && !extra.length ? 'written'
      : `read-back mismatch:${missing.length ? ` missing ${missing.map((p) => `${p.name} (${p.depth})`).join(', ')}` : ''}${extra.length ? ` unexpected ${extra.map((p) => `${p.name} (${p.depth})`).join(', ')}` : ''}`;
  } catch (e) {
    row.outcome = sent ? READ_BACK_FAILED(e) : `failed: ${e.message}`;
    // A create can commit and still lose its answer (a timeout): look for the role by its name in its unit, so the
    // log carries its id and revert can delete it (review F12 11/9).
    // An error Dataverse itself answered (it has an 0x code) made nothing: a role of that name now is someone else's, and
    // taking it for ours would let the undo delete it (1.11.55 C1 review round 4 F3).
    const refusedByDataverse = !answered && e instanceof DataverseError && /^0x/i.test(String(e.code || '')) && !isTimeout(e);
    if (!roleId && !refusedByDataverse) {
      try {
        const found = rolesNamed(dv, plan.name).filter((r) => same(r._businessunitid_value, plan.unit.id));
        if (found.length === 1) { roleId = low(found[0].roleid); row.id = roleId; }
      } catch { /* leave it unknown */ }
    }
    if (roleId) {
      try { row.after = { role_id: roleId, privileges: rolePrivileges(dv, roleId).map(({ name, depth }) => ({ name, depth })) }; } catch { row.after = { role_id: roleId, privileges: null }; }
      // The role exists, so the log never calls the create plain "failed" (1.11.55, pool #Ljg7PvQG57wp5cCF).
      if (!sent) row.outcome = `part-way: the role was made, but giving it its privileges did not finish: ${e.message}. Read the role before doing anything else${row.after.privileges ? '; undo this plan to delete it' : ''}`;
    } else if (answered) {
      row.outcome = `read-back failed: the role was made, but its new id did not come back and it was not found by its name, so it was not given its privileges: ${e.message}. Find the role before running it again`;
    }
  }
  row.changes = [{ label: 'Security role', old_text: 'none', new_text: roleId ? `${plan.name} (${asked.length} asked, ${row.after && row.after.privileges ? row.after.privileges.length : '?'} held)` : answered ? 'not known: it could not be read back' : 'not made' }];
  const planLeft = spendPlanFile(file, fs);
  const ok = row.outcome === 'written' ? 1 : 0;
  const outcome = ok ? 'applied' : 'applied with problems';
  return { plan_left: planLeft, entry: { ...base, outcome, rows: [row] }, outcome, person: me, dv, written: ok, rows: [row], left_out: [] };
}

function deleteChecks(dv, plan, { revertOf }) {
  const r = readRole(dv, plan.role_id);
  if (!r) return { problem: `the role '${plan.name}' is already gone`, code: 'nothing_to_undo' };
  if (String(r.name) !== plan.name) return { problem: `the role ${plan.role_id} is now named '${r.name}', not '${plan.name}'${revertOf ? `, so it changed since plan ${revertOf}` : ''}`, code: 'snapshot_moved' };
  if (r.ismanaged) return { problem: `'${r.name}' is a Microsoft (managed) role; it is never deleted here`, code: 'not_permitted' };
  if (r._parentrootroleid_value && !same(r._parentrootroleid_value, r.roleid)) return { problem: `'${r.name}' ${plan.role_id} is a business unit's copy, not the role itself`, code: 'not_permitted' };
  const h = holders(dv, plan.role_id);
  if (h.people.length || h.teams.length) {
    return { problem: `'${r.name}' is held by ${[...h.people, ...h.teams.map((t) => `the team ${t}`)].join(', ')}; take it from them first (kind "role")`, code: 'not_permitted' };
  }
  const now = rolePrivileges(dv, plan.role_id).map((p) => key(p.name, p.depth)).sort();
  const want = plan.expect_privileges.map((p) => key(p.name, p.depth)).sort();
  if (now.join('\n') !== want.join('\n')) return { problem: `'${r.name}''s privileges changed since ${revertOf ? `plan ${revertOf}` : 'the plan'}, so deleting it would throw away someone's later change`, code: 'snapshot_moved' };
  return { role: r };
}

function applyDelete(plan, dv, me, acc, { id, file, fs, confirm, now }) {
  const c = deleteChecks(dv, plan, { revertOf: null });
  if (c.problem) refuse(`${c.problem}.`, c.code === 'nothing_to_undo' ? 'snapshot_moved' : c.code);
  const etag = c.role['@odata.etag'];
  if (!etag) refuse(`could not read the role's version tag.`, 'snapshot_moved');
  const view = { ...plan, access: acc.level };
  const answer = confirm({ summaryText: securityRoleSummary(view), detailText: securityRoleDetail(view, { id }), title: `SBRM: approve deleting this security role in the ${plan.app}?` });
  const base = baseEntry(plan, me, id, now, view);
  if (!answer.approved) return { entry: { ...base, outcome: 'cancelled', note: answer.note || null, rows: [] }, outcome: 'cancelled', person: me, dv, written: 0, rows: [], left_out: [] };
  // The prompt can wait minutes: who holds the role, and its privileges, are read again after the Yes (review F7 11/9).
  const again = deleteChecks(dv, plan, { revertOf: null });
  if (again.problem) refuse(`Something changed while the approval was waiting: ${again.problem}.`, 'snapshot_moved');
  const row = { name: `'${plan.name}'`, action: 'delete', id: plan.role_id, role: { name: plan.name }, before: { exists: true, privileges: plan.expect_privileges }, after: null };
  let sent = false;
  try {
    dv.deleteRole(plan.role_id, etag);
    sent = true;
    const gone = !readRole(dv, plan.role_id);
    row.after = { exists: !gone };
    row.outcome = gone ? 'written' : `read-back mismatch: '${plan.name}' is still there`;
  } catch (e) {
    row.outcome = sent ? READ_BACK_FAILED(e) : `failed: ${e.message}`;
    try { row.after = { exists: Boolean(readRole(dv, plan.role_id)) }; } catch { row.after = null; }
  }
  row.changes = [{ label: 'Security role', old_text: plan.name, new_text: !row.after ? 'not known: it could not be read back' : row.after.exists === false ? 'deleted' : 'still there' }];
  const planLeft = spendPlanFile(file, fs);
  const ok = row.outcome === 'written' ? 1 : 0;
  const outcome = ok ? 'applied' : 'applied with problems';
  return { plan_left: planLeft, entry: { ...base, outcome, rows: [row] }, outcome, person: me, dv, written: ok, rows: [row], left_out: [] };
}

// ---------- revert ----------
//
// A create is undone by deleting the role, only while nobody holds it and its privileges are what the apply left.
// A delete is not undone here (re-create it with a new job). A log entry is data: a forged or damaged one is refused.

async function planSecurityRoleRevert(dv, entry, ctx) {
  if (!entry || entry.mode !== 'securityrole') throw new PlanRefused(['that plan is not a security role change'], 'nothing_to_undo');
  if (!['applied', 'applied with problems'].includes(entry.outcome)) throw new PlanRefused([`that change's outcome is "${entry.outcome}"; there is nothing to undo`], 'nothing_to_undo');
  const envs = (ctx && ctx.envs) || {};
  if (typeof entry.env !== 'string' || !has(envs, entry.env)) throw new PlanRefused([`that log entry names an environment the toolkit does not know ("${entry.env}")`], 'invalid_job');
  if (dv.host && low(dv.host) !== low(envs[entry.env].host)) {
    throw new PlanRefused([`that change was made in the ${envs[entry.env].name}; this revert was planned against another environment. Revert it in the ${envs[entry.env].name}.`], 'invalid_job');
  }
  const r = (entry.rows || [])[0];
  if (obj(r) && r.action === 'remove') return planRestore(dv, entry, r, ctx);
  if (obj(r) && r.action === 'add') return planUnadd(dv, entry, r, ctx);
  if (obj(r) && r.action === 'restore') throw new PlanRefused(['giving privileges back is not undone here: take them off again with a new job'], 'nothing_to_undo');
  if (!obj(r) || r.action === 'delete') throw new PlanRefused(['a deleted role is not brought back here: re-create it with a new job'], 'nothing_to_undo');
  if (r.action !== 'create' || !obj(r.role) || !oneLine(r.role.name, 100) || !String(r.role.name).startsWith('#_ ')) throw new PlanRefused(['that log entry has no valid role or action'], 'invalid_job');
  if (!obj(r.after) && /^read-back failed/.test(String(r.outcome))) throw new PlanRefused([`that change went through but could not be read back, so the log does not say which role it made and nothing is undone from it (${r.outcome}).`], 'nothing_to_undo');
  if (!obj(r.after) || !GUID.test(String(r.after.role_id))) throw new PlanRefused([`that change did not make a role (${r.outcome}); there is nothing to undo`], 'nothing_to_undo');
  if (!Array.isArray(r.after.privileges) || r.after.privileges.some((p) => !obj(p) || typeof p.name !== 'string' || typeof p.depth !== 'string')) {
    throw new PlanRefused(["that log entry has no read-back of the role's privileges, so it cannot show nothing changed since; an admin deletes it by hand"], 'invalid_job');
  }
  const { envs: e2, access, warnRows = severity.DEFAULT_WARN_ROWS } = ctx;
  const envInfo = e2[entry.env];
  const app = envInfo.name;
  const identity = admin(dv, entry.env, app, access);
  const plan = {
    contract: CONTRACT, kind: 'securityrole', env: entry.env, host: envInfo.host, app, mode: 'securityrole', action: 'delete',
    name: r.role.name.trim(), role_id: low(r.after.role_id), expect_privileges: r.after.privileges.map((p) => ({ name: p.name, depth: p.depth })),
    source: `revert ${entry.plan_id}`,
    reason: `Undo plan ${entry.plan_id} ("${entry.headline}", by ${entry.person ? entry.person.fullname : 'unknown'}).`.replace(/[\r\n]+/g, ' ').slice(0, 500),
    intent: { verb: 'securityrole', name: r.role.name.trim(), action: 'delete' }, identity: identity.me, access: identity.level,
    cli_version: dv.cliVersion || null, need: 'admin', refused: [], reverts_plan_id: entry.plan_id,
  };
  const c = deleteChecks(dv, plan, { revertOf: entry.plan_id });
  if (c.problem) throw new PlanRefused([c.problem], c.code);
  plan.severity = severityFor(plan, warnRows);
  return plan;
}

// Undo of a removal: give back exactly the privileges that apply took off (read back gone), at the depth the role
// held them, while the role holds exactly what that apply's read-back showed. A log entry is data: every privilege it
// names must still be that privilege, off the security and code tables, at a real depth.
const goodPriv = (p) => obj(p) && GUID.test(String(p.id)) && typeof p.name === 'string' && typeof p.depth === 'string';
function planRestore(dv, entry, r, ctx) {
  if (!GUID.test(String(r.id)) || !obj(r.role) || !oneLine(r.role.name, 100) || !String(r.role.name).startsWith('#_ ') || NEVER_NAMED.has(low(r.role.name))) {
    throw new PlanRefused(['that log entry has no valid role'], 'invalid_job');
  }
  if (!obj(r.before) || !Array.isArray(r.before.privileges) || !r.before.privileges.length || !r.before.privileges.every(goodPriv)) throw new PlanRefused(['that log entry has no valid list of what it took off'], 'invalid_job');
  if (!obj(r.after) || !Array.isArray(r.after.privileges) || !r.after.privileges.every(goodPriv)) {
    throw new PlanRefused(["that log entry has no read-back of the role's privileges, so it cannot show nothing changed since; an admin restores them by hand"], 'invalid_job');
  }
  const back = r.before.privileges.filter((p) => !r.after.privileges.some((g) => same(g.id, p.id)));
  if (!back.length) throw new PlanRefused(['that change took nothing off (every privilege it named was still held afterwards); there is nothing to undo'], 'nothing_to_undo');
  for (const p of back) {
    const t = privilegeTable(p.name);
    if (!CAN[p.depth]) throw new PlanRefused([`that log entry gives ${p.name} the depth "${p.depth}"`], 'invalid_job');
    if (!t || PROTECTED.has(t)) throw new PlanRefused([`${p.name} is on a security or code table; it is never given back here`], 'invalid_job');
  }
  const { envs, access, warnRows = severity.DEFAULT_WARN_ROWS } = ctx;
  const envInfo = envs[entry.env];
  const app = envInfo.name;
  const identity = admin(dv, entry.env, app, access);
  const live = readRole(dv, r.id);
  const plan = {
    contract: CONTRACT, kind: 'securityrole', env: entry.env, host: envInfo.host, app, mode: 'securityrole', action: 'restore',
    name: r.role.name.trim(), role_id: low(r.id), unit: { id: live && live._businessunitid_value ? low(live._businessunitid_value) : null },
    privileges: back.map((p) => ({ name: p.name, id: low(p.id), depth: p.depth, plain: plainPrivilege(p) })), expect_privileges: r.after.privileges.map((p) => ({ name: p.name, id: low(p.id), depth: p.depth })),
    source: `revert ${entry.plan_id}`,
    reason: `Undo plan ${entry.plan_id} ("${entry.headline}", by ${entry.person ? entry.person.fullname : 'unknown'}).`.replace(/[\r\n]+/g, ' ').slice(0, 500),
    intent: { verb: 'securityrole', role: r.role.name.trim(), action: 'restore' }, identity: identity.me, access: identity.level,
    cli_version: dv.cliVersion || null, need: 'admin', refused: [], reverts_plan_id: entry.plan_id,
  };
  const c = editChecks(dv, plan, plan.expect_privileges, { revertOf: entry.plan_id });
  if (c.problem) throw new PlanRefused([c.problem], c.code === 'snapshot_moved' && !live ? 'nothing_to_undo' : c.code);
  if (!GUID.test(String(plan.unit.id))) throw new PlanRefused([`could not read the business unit of '${plan.name}'`], 'snapshot_moved');
  for (const p of plan.privileges) {
    if (privilegeName(dv, p.id) !== p.name) throw new PlanRefused([`the privilege ${p.id} is not ${p.name} in the ${app}`], 'invalid_job');
  }
  Object.assign(plan, disclosure(dv, plan));
  plan.severity = severityFor(plan, warnRows);
  return plan;
}

// Undo of an "add" (1.11.52): take off exactly what that apply gave (its read-back minus its before), while the role
// holds exactly what that read-back showed. It plans as a "remove" (same apply, same prompt), so undoing THIS undo is
// the existing restore. A log entry is data: what it says was given must be privileges off the security and code
// tables, each still that privilege, none whose depth the add changed.
const ACCESS_OF = { Create: 'create', Read: 'read', Write: 'write', Delete: 'delete', Assign: 'assign', Share: 'share', AppendTo: 'appendto', Append: 'append' };
function planUnadd(dv, entry, r, ctx) {
  if (!GUID.test(String(r.id)) || !obj(r.role) || !oneLine(r.role.name, 100) || !String(r.role.name).startsWith('#_ ') || NEVER_NAMED.has(low(r.role.name))) {
    throw new PlanRefused(['that log entry has no valid role'], 'invalid_job');
  }
  if (!obj(r.before) || !Array.isArray(r.before.privileges) || !r.before.privileges.every(goodPriv)) throw new PlanRefused(['that log entry has no valid list of what the role held before'], 'invalid_job');
  if (!obj(r.after) || !Array.isArray(r.after.privileges) || !r.after.privileges.every(goodPriv)) {
    throw new PlanRefused(["that log entry has no read-back of the role's privileges, so it cannot show nothing changed since; an admin takes them off by hand"], 'invalid_job');
  }
  for (const p of r.after.privileges) {
    const b = r.before.privileges.find((x) => same(x.id, p.id));
    if (b && b.depth !== p.depth) throw new PlanRefused([`${p.name} changed depth in that change (${b.depth} to ${p.depth}); an add never changes a depth, so an admin settles it by hand`], 'invalid_job');
  }
  const given = r.after.privileges.filter((p) => !r.before.privileges.some((b) => same(b.id, p.id)));
  if (!given.length) throw new PlanRefused(['that change gave nothing (the role reads back as it was); there is nothing to undo'], 'nothing_to_undo');
  // Review 12/8 F2: `before` and `after` are both data, so a before list missing a privilege the role already held would
  // make it look given. Each privilege taken off must also be one the apply SENT (the row's `added`, at that depth); a
  // partial add (some sent privileges did not land) still undoes what did land (review r2 F2). An entry edited in
  // every field alike is not caught here: the undo's own prompt names each privilege it takes off (review r2 F1).
  if (!Array.isArray(r.added) || !r.added.every(goodPriv)) throw new PlanRefused(['that log entry has no valid list of what the add gave; an admin takes the privileges off by hand'], 'invalid_job');
  const gk = (p) => `${low(p.id)}|${p.depth}`;
  const sent = new Set(r.added.map(gk));
  const unsent = given.filter((p) => !sent.has(gk(p)));
  if (unsent.length) {
    throw new PlanRefused([`that log entry's read-back minus its before names ${unsent.map((p) => p.name).join(', ')}, which the add did not send; an admin settles it by hand`], 'invalid_job');
  }
  const rows = [];
  for (const p of given) {
    const t = privilegeTable(p.name);
    const m = /^prv(Create|Read|Write|Delete|Assign|Share|AppendTo|Append)/.exec(String(p.name));
    if (!CAN[p.depth]) throw new PlanRefused([`that log entry gives ${p.name} the depth "${p.depth}"`], 'invalid_job');
    if (!t || !m || PROTECTED.has(t)) throw new PlanRefused([`${p.name} is on a security or code table; it is never taken off here by an undo`], 'invalid_job');
    rows.push({ table: t, access: ACCESS_OF[m[1]], privilege_id: low(p.id), privilege_name: p.name, depth: p.depth, depth_word: WORD_FOR[p.depth] || p.depth });
  }
  const { envs, access, warnRows = severity.DEFAULT_WARN_ROWS } = ctx;
  const envInfo = envs[entry.env];
  const app = envInfo.name;
  const identity = admin(dv, entry.env, app, access);
  const plan = {
    contract: CONTRACT, kind: 'securityrole', env: entry.env, host: envInfo.host, app, mode: 'securityrole', action: 'remove',
    name: r.role.name.trim(), role_id: low(r.id), unit: { id: null }, privileges: rows,
    before: r.after.privileges.map((p) => ({ name: p.name, id: low(p.id), depth: p.depth })),
    source: `revert ${entry.plan_id}`,
    reason: `Undo plan ${entry.plan_id} ("${entry.headline}", by ${entry.person ? entry.person.fullname : 'unknown'}).`.replace(/[\r\n]+/g, ' ').slice(0, 500),
    intent: { verb: 'securityrole', role: r.role.name.trim(), action: 'remove', privileges: rows.length }, identity: identity.me, access: identity.level,
    cli_version: dv.cliVersion || null, need: 'admin', refused: [], reverts_plan_id: entry.plan_id,
  };
  const c = editChecks(dv, plan, plan.before, { revertOf: entry.plan_id });
  if (c.problem) throw new PlanRefused([c.problem], c.code);
  plan.unit.id = low(c.role._businessunitid_value);
  const rowsBad = removeRowsProblem(dv, plan, c.now);
  if (rowsBad) throw new PlanRefused([rowsBad], 'invalid_job');
  Object.assign(plan, disclosure(dv, plan));
  plan.severity = severityFor(plan, warnRows);
  return plan;
}

// Who holds the role and which other roles give each privilege, read live (plan, and again at apply before the prompt:
// review F12, requirement 4). For a removal and for its undo alike.
function disclosure(dv, plan) {
  const privs = plan.action === 'restore' ? plan.privileges.map((p) => ({ privilege_name: p.name, privilege_id: p.id })) : plan.privileges;
  const out = { holders: holdersDetail(dv, plan.role_id) };
  // "add" (1.11.52): a team-held role reaches every member, so the prompt names them (a remove's or restore's plan
  // shape is unchanged). An add never reads which OTHER roles give each privilege: who gains it is what the person
  // approves, and that read is one call per role copy (measured 12/8/26 in HGS: 12 privileges, notes among them, ran
  // past 10 minutes and was cut off).
  // Every action carries each holding team's members by account (pool #6j9Rc7wgQhx4qFqr, 1.11.54): a removal's or
  // restore's plan named the teams but not their members, so a person added to a holding team between plan and apply was
  // never compared. Only an add's prompt prints them; a removal's prompt and severity are unchanged.
  out.members = teamMembers(dv, out.holders);
  if (plan.action !== 'add') {
    const memo = alsoGivenMemo(); // one memo across the privileges (pool #6j86r2GV4MwFjMHJ)
    prefetchAlsoGiven(dv, privs.map((r) => r.privilege_id), memo);
    out.also_given = privs.map((r) => ({ privilege_name: r.privilege_name, roles: alsoGiven(dv, r.privilege_id, plan.role_id, memo) }));
  }
  return out;
}

module.exports = {
  validateSecurityRoleJob, planSecurityRole, securityRoleSummary, securityRoleDetail, applySecurityRole, planSecurityRoleRevert,
  planShapeProblems, allRows, PROTECTED, WRITE_CLASS, alsoGiven, alsoGivenMemo, prefetchAlsoGiven, othersText,
};
