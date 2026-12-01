'use strict';
// Who may write (DESIGN.md §9, §10a), read LIVE from the environment's own Dataverse Write Access table
// (`sbrm_dataversewriteaccess`), through the person's own sign-in. Moved out of the toolkit's access.json
// on 10/7/26 (Dylan: the GitHub repo must stay public, so no staff emails in it).
//
//   - one row per person per environment: email (the key), level read | write | develop | admin
//     (lib/levels.js; the old `schema` reads as admin), may merge (yes/no; admin implies it);
//   - or a SERVICE ACCOUNT row, level "service": the account whose connections a flow runs on, which an admin may have
//     a flow written for (it gets no level and no merge, and is not one of the people);
//   - or the FLOW WRITER row, level "flowwriter" (11/23/26, flow_writer/PLAN.md): the "SBRM Toolkit Flow Writer"
//     app's application user, named by the app's CLIENT ID (a GUID) in the email column (FLOWWRITER_COLUMN). Never a
//     person: no level, no merge, no place among the people. At most one per environment (two DIFFERENT client ids are
//     refused at plan; rows naming the same id, in any case or spacing, count as that one);
//     a row whose column is not a GUID names nobody;
//   - absent person = read; a row with an unknown level = read (never more than it says);
//   - NO row limit (ruled 10/7: "I dont think placing caps on writes makes sense"). The table's
//     Rows Per Approval column is no longer read; a big change is flagged instead (lib/severity.js);
//   - staff hold READ ONLY on the table, so nobody's Claude can grant itself anything, and the engine
//     refuses any job aimed at the toolkit's own tables unless the person is an admin;
//   - FAIL CLOSED: if the list cannot be read, every write in that environment is refused.
//
// Shape: { people: { email: { envs: { env: level }, merge: { env: bool }, name } }, service: { env: [email] },
//          flowwriter: { env: [client id] } }.

const { normalize } = require('./levels');

const ACCESS_SET = 'sbrm_dataversewriteaccesses';
const SERVICE_LEVEL = 'service';
const FLOWWRITER_LEVEL = 'flowwriter';
// The one column the flow writer's client id is read from (the table has no column of its own for it). Whether the
// column takes a GUID is still to be tested live (PLAN.md "Still UNTESTED"; it is a plain Text 200 column, read 11/30);
// a value that is not a GUID is dropped below, so the plan then refuses with "no flow writer listed" (round 4 F7).
const FLOWWRITER_COLUMN = 'sbrm_email';
const CLIENT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LOG_TABLES = new Set(['sbrm_dataversewritelogs', 'sbrm_dataverseevents']);
const TOOLKIT_SETS = new Set([...LOG_TABLES, ACCESS_SET]);

// Tables that hold the APP itself, not data (10/7 blind review, CONFIRMED live: a flow's clientdata and
// state, a form's formxml and a connection reference's connection are all writable columns, so a records
// job at write level could rewrite a flow running as the app's service account, skipping the develop gate,
// the snapshot check, the "runs as" line and publish). A records job is refused on every one of them, at
// every level; app changes go through kind "component" / "schema", which check all of that.
const APP_DEFINITION_SETS = new Set([
  'workflows', 'systemforms', 'savedqueries', 'sitemaps', 'appmodules', 'appmodulecomponents', 'appactions',
  'connectionreferences', 'connectors', 'environmentvariabledefinitions', 'environmentvariablevalues',
  'solutions', 'solutioncomponents', 'publishers', 'webresourceset', 'customapis', 'customapirequestparameters',
  'customapiresponseproperties', 'pluginassemblies', 'plugintypes', 'sdkmessageprocessingsteps',
  'sdkmessageprocessingstepimages', 'serviceendpoints', 'roles', 'roleprivilegescollection', 'fieldsecurityprofiles',
  'fieldpermissions', 'systemusers', 'teams', 'businessunits', 'savedqueryvisualizations', 'duplicaterules',
  'duplicateruleconditions', 'processstages', 'workflowbinaries', 'flowmachines', 'flowsessions', 'msdyn_flow_actionapprovals',
  'canvasapps', 'botcomponents', 'bots', 'complexcontrols', 'customcontrols', 'ribboncustomizations', 'organizations',
  // added from the 10/7 re-verify: webhooks that fire on row events, process triggers, plug-in packages,
  // mail plumbing, app settings, connection instances
  'callbackregistrations', 'processtriggers', 'pluginpackages', 'mailboxes', 'emailserverprofiles', 'appsettings',
  'settingdefinitions', 'organizationsettings', 'connectioninstances', 'sdkmessagefilters', 'serviceplanmappings',
  'entityanalyticsconfigs', 'datalakeworkspaces', 'msdyn_dataflows', 'keyvaultreferences', 'credentials',
]);

function readAccess(dv, env) {
  let rows;
  try {
    const page = dv.get(`${ACCESS_SET}?$select=sbrm_name,sbrm_email,sbrm_level,sbrm_merge&$filter=${encodeURIComponent('statecode eq 0')}`);
    // One page only (review 11/30 round 2 F4): a list that runs past it is not read in part, it is refused.
    if (page && page['@odata.nextLink']) throw new Error('the list runs past one page; it is read whole or not at all');
    rows = (page && page.value) || [];
  } catch (e) {
    throw Object.assign(new Error(`could not read the Dataverse Write Access list in this app (${String(e.message).slice(0, 160)}), so writes here are refused until it can be read. Ask Dylan.`), { code: 'access_unreadable' });
  }
  const people = {};
  const service = [];
  const flowwriter = [];
  for (const r of rows) {
    // The FLOW WRITER row is caught first, before anything can read it as a person.
    if (String(r.sbrm_level || '').trim().toLowerCase() === FLOWWRITER_LEVEL) {
      const id = String(r[FLOWWRITER_COLUMN] || '').trim().toLowerCase();
      if (CLIENT_ID.test(id)) flowwriter.push(id);
      continue;
    }
    const email = String(r.sbrm_email || '').trim().toLowerCase();
    if (!email) continue;
    // A SERVICE ACCOUNT row (11/19/26): level "service" (any case, spaces trimmed). It is not a person: it gets no level,
    // no merge and no place among the people, and an engine that does not know the word reads it as read. It names
    // the account whose connections a flow written as the flow writer runs on (lib/component.js actAsTarget).
    if (String(r.sbrm_level || '').trim().toLowerCase() === SERVICE_LEVEL) { service.push(email); continue; }
    const p = { envs: { [env]: normalize(r.sbrm_level) }, merge: { [env]: r.sbrm_merge === true } };
    if (r.sbrm_name) p.name = String(r.sbrm_name);
    people[email] = p;
  }
  return { people, service: { [env]: service }, flowwriter: { [env]: flowwriter } };
}

// The flow writer client ids listed for one environment (lowercase GUIDs; normally none or one).
function flowWriters(access, env) {
  const list = access && access.flowwriter && access.flowwriter[env];
  return Array.isArray(list) ? [...new Set(list.map((e) => String(e).trim().toLowerCase()).filter((e) => CLIENT_ID.test(e)))] : [];
}

// The service accounts an admin may write on behalf of in one environment: a Set of lowercase emails. Empty when
// the list names none, which is every environment until an admin adds a "service" row there.
function serviceAccounts(access, env) {
  const list = access && access.service && access.service[env];
  return new Set(Array.isArray(list) ? list.map((e) => String(e).trim().toLowerCase()).filter(Boolean) : []);
}

// An `access` argument may be the object itself (tests, library callers) or a function the caller hands
// over to read it once the connection exists (apply connects inside).
function resolveAccess(access, dv, env) {
  return typeof access === 'function' ? access(dv, env) : access;
}

// Several environments' lists as one (the review's list of who may write anywhere).
function mergeAccessLists(lists) {
  const out = { people: {}, service: {}, flowwriter: {} };
  for (const l of lists) {
    for (const [env, emails] of Object.entries(l.service || {})) out.service[env] = [...(out.service[env] || []), ...emails];
    for (const [env, ids] of Object.entries(l.flowwriter || {})) out.flowwriter[env] = [...(out.flowwriter[env] || []), ...ids];
    for (const [email, p] of Object.entries(l.people || {})) {
      const o = out.people[email] || (out.people[email] = { envs: {}, merge: {} });
      Object.assign(o.envs, p.envs);
      Object.assign(o.merge, p.merge);
      if (p.name) o.name = p.name;
    }
  }
  return out;
}

module.exports = { readAccess, resolveAccess, mergeAccessLists, serviceAccounts, flowWriters, SERVICE_LEVEL, FLOWWRITER_LEVEL, FLOWWRITER_COLUMN, ACCESS_SET, TOOLKIT_SETS, LOG_TABLES, APP_DEFINITION_SETS };
