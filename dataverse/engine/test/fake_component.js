'use strict';
// A fake Dataverse for app components (lib/component.js): views (savedqueries), forms (systemforms),
// sitemaps and cloud flows (workflows), with the connection references, solutions, users, trigger
// subscriptions and Write Log rows a component plan and apply read. Shapes are as read live from Donor App
// Dev on 10/7/26. Every call is recorded, so a test can assert a plan issued GETs only.
//
// Platform behaviour it imitates, each from a live finding (a live finding):
//   - a PATCH or DELETE carries If-Match; a stale tag is refused (0x80060882);
//   - a flow definition that drops trigger concurrency is refused ("cannot be removed once specified");
//   - turning a flow on, or handing it over, when the caller does not own its connections is refused with
//     403 ConnectionAuthorizationFailed (`connectionOwnerOnly`);
//   - a flow that is on with a Dataverse trigger has a callbackregistration carrying the trigger's filter,
//     re-registered on every save (`staleSubscription` keeps the old one).

const { DataverseError } = require('../lib/cli');

const IDS = {
  me: '99999999-9999-9999-9999-999999999999',
  appadmin: 'f00ef932-d3dd-ee11-904d-000d3a3740b2',
  dev2: '88888888-8888-8888-8888-888888888888',
  gone: '77777777-7777-7777-7777-777777777777',
  flow: '11111111-1111-1111-1111-000000000001',
  caller: '11111111-1111-1111-1111-000000000002',
  offflow: '11111111-1111-1111-1111-000000000003',
  mflow: '11111111-1111-1111-1111-000000000004',
  rule: '11111111-1111-1111-1111-000000000005',
  secretflow: '11111111-1111-1111-1111-000000000006',
  view: '22222222-2222-2222-2222-000000000001',
  mview: '22222222-2222-2222-2222-000000000002',
  form: '33333333-3333-3333-3333-000000000001',
  sitemap: '44444444-4444-4444-4444-000000000001',
  wr: '55555555-5555-5555-5555-000000000001',
  wrimg: '55555555-5555-5555-5555-000000000002',
  mwr: '55555555-5555-5555-5555-000000000003',
  pub: 'b39485ad-5b1d-ef11-840a-6045bd07878a',
  otherpub: '00000001-0000-0000-0000-00000000005a',
};

// Entra object ids (systemuser.azureactivedirectoryobjectid) of the connection owners (11/19/26).
const OIDS = {
  appadmin: 'aaaaaaaa-0000-4000-8000-00000000ad01',
  dev2: 'aaaaaaaa-0000-4000-8000-00000000de02',
};

// The flow writer (11/23/26): the "SBRM Toolkit Flow Writer" app's client id and its application user here.
const FLOWWRITER = {
  client: 'f1000000-0000-4000-8000-0000000c11e7',
  user: 'f1000000-0000-4000-8000-0000000005e1',
  name: '# SBRM Toolkit Flow Writer',
};

const REF = (logical, api = 'shared_commondataserviceforapps') => ({ runtimeSource: 'embedded', connection: { connectionReferenceLogicalName: logical }, api: { name: api } });

// A Dataverse-triggered flow, as Power Automate saves it.
function flowCd({ filter = 'msnfp_amount', table = 'msnfp_transaction', message = 3, concurrency = null, note = 'Fires when the amount changes (10/7).', actions = null, refs = null, conditions = [] } = {}) {
  const trigger = {
    metadata: { operationMetadataId: 'aaaaaaaa-0000-0000-0000-000000000001' },
    type: 'OpenApiConnectionWebhook',
    inputs: {
      host: { connectionName: 'shared_commondataserviceforapps', operationId: 'SubscribeWebhookTrigger', apiId: '/providers/Microsoft.PowerApps/apis/shared_commondataserviceforapps' },
      parameters: { 'subscriptionRequest/message': message, 'subscriptionRequest/entityname': table, 'subscriptionRequest/scope': 4, ...(filter ? { 'subscriptionRequest/filteringattributes': filter } : {}) },
      authentication: "@parameters('$authentication')",
    },
    conditions: conditions.map((expression) => ({ expression })),
    description: note,
  };
  if (concurrency) trigger.runtimeConfiguration = { concurrency };
  return {
    properties: {
      connectionReferences: refs || { shared_commondataserviceforapps: REF('sbrm_dataverse_appadmin') },
      definition: {
        $schema: 'https://schema.management.azure.com/providers/Microsoft.Logic/schemas/2016-06-01/workflowdefinition.json#',
        contentVersion: '1.0.0.0',
        parameters: { $connections: { defaultValue: {}, type: 'Object' }, $authentication: { defaultValue: {}, type: 'SecureObject' } },
        triggers: { When_a_row_is_modified: trigger },
        actions: actions || {
          Get_donor: {
            runAfter: {}, metadata: { operationMetadataId: 'aaaaaaaa-0000-0000-0000-000000000002' }, type: 'OpenApiConnection', description: 'Reads the donor.',
            inputs: { host: { connectionName: 'shared_commondataserviceforapps', operationId: 'GetItem', apiId: '/providers/Microsoft.PowerApps/apis/shared_commondataserviceforapps' }, parameters: { entityName: 'contacts', recordId: "@triggerOutputs()?['body/_msnfp_customerid_value']" } },
          },
          Compose_total: { runAfter: { Get_donor: ['Succeeded'] }, type: 'Compose', inputs: "@body('Get_donor')?['msnfp_lifetimegiving_rollup']" },
        },
      },
    },
    schemaVersion: '1.0.0.0',
  };
}

// A flow that keeps an app secret in plain text, as one live Donor App Dev flow does (10/7). PLACEHOLDER value.
const PLACEHOLDER_SECRET = 'PLACEHOLDER-not-a-real-secret-0000';
function secretFlowCd({ secret = PLACEHOLDER_SECRET } = {}) {
  const cd = flowCd({ refs: { shared_commondataserviceforapps: REF('sbrm_dataverse_owner2') } });
  cd.properties.definition.parameters['ClientId (sbrm_ClientId)'] = { defaultValue: '00000000-0000-0000-0000-00000000c1d0', type: 'String', metadata: { schemaName: 'sbrm_ClientId' } };
  cd.properties.definition.parameters['SecretId (sbrm_SecretId)'] = { defaultValue: secret, type: 'String', metadata: { schemaName: 'sbrm_SecretId' } };
  cd.properties.definition.actions.HTTP = {
    runAfter: {}, type: 'Http', description: 'Forces the rollup.',
    inputs: { method: 'POST', uri: 'https://example.invalid/api/rollup', authentication: { type: 'ActiveDirectoryOAuth', tenant: 't', audience: 'a', clientId: "@parameters('ClientId (sbrm_ClientId)')", secret: "@parameters('SecretId (sbrm_SecretId)')" } },
  };
  return cd;
}

const FETCH = '<fetch version="1.0" output-format="xml-platform" mapping="logical" distinct="false"><entity name="contact"><attribute name="fullname" /><attribute name="emailaddress1" /><attribute name="contactid" /><order attribute="fullname" descending="false" /><filter type="and"><condition attribute="statecode" operator="eq" value="0" /></filter></entity></fetch>';
const LAYOUT = '<grid name="resultset" jump="fullname" select="1" icon="1" preview="1" object="2"><row name="result" id="contactid"><cell name="fullname" width="300" /><cell name="emailaddress1" width="150" /></row></grid>';
const FORM = '<form showImage="true"><hiddencontrols><data id="fullname" datafieldname="fullname" classid="{5546E6CD-394C-4bee-94A8-4425E17EF6C6}" /></hiddencontrols>'
  + '<tabs><tab name="SUMMARY_TAB" id="{15bb2d4b-71da-74ea-3c5b-e497d78a55a2}" showlabel="true" expanded="true"><labels><label description="Summary" languagecode="1033" /></labels><columns><column width="100%"><sections>'
  + '<section name="ContactName" showlabel="true" id="{171eb131-b951-e349-d535-1799c43167e5}"><labels><label description="CONTACT NAME" languagecode="1033" /></labels><rows>'
  + '<row><cell id="{8409686a-8e44-2acb-5036-a320ddb10447}" showlabel="true"><labels><label description="First Name" languagecode="1033" /></labels><control id="firstname" classid="{4273EDBD-AC1D-40d3-9FB2-095C621B552D}" datafieldname="firstname" disabled="false" /></cell></row>'
  + '<row><cell id="{8783146d-90b8-49b9-cabc-4a673c802073}" showlabel="true"><labels><label description="Last Name" languagecode="1033" /></labels><control id="lastname" classid="{4273EDBD-AC1D-40d3-9FB2-095C621B552D}" datafieldname="lastname" disabled="false" /></cell></row>'
  + '<row><cell id="{9783146d-90b8-49b9-cabc-4a673c802073}" showlabel="true"><labels><label description="Email" languagecode="1033" /></labels><control id="emailaddress1" classid="{4273EDBD-AC1D-40d3-9FB2-095C621B552D}" datafieldname="emailaddress1" disabled="false" /></cell></row>'
  + '</rows></section></sections></column></columns></tab></tabs>'
  + '<events><event name="onload" application="false" active="true"><Handlers><Handler functionName="Form.onLoad" libraryName="sbrm_contact.js" enabled="true" /></Handlers></event></events></form>';
const SITEMAP = '<SiteMap IntroducedVersion="7.0.0.0"><Area Id="area_donors" ShowGroups="true"><Titles><Title LCID="1033" Title="Donors" /></Titles>'
  + '<Group Id="group_people"><Titles><Title LCID="1033" Title="People" /></Titles>'
  + '<SubArea Id="subarea_contacts" Entity="contact" Icon="/WebResources/x" /><SubArea Id="subarea_accounts" Entity="account" /></Group></Area></SiteMap>';

// A form script as the live Sober Living one is stored (11/6/26: CRLF line endings, no BOM, canonical base64).
const SCRIPT = [
  'var Form = Form || {};',
  'Form.onLoad = function (ctx) {',
  '  var f = ctx.getFormContext();',
  '  f.getControl("telephone1").setVisible(true);',
  '};',
  '',
].join('\r\n');
const b64 = (s) => Buffer.from(s, 'utf8').toString('base64');

function data() {
  return {
    // Web resources (11/6/26): the form's script library (FORM's onload handler loads sbrm_contact.js), an image,
    // and a managed one. webresourcetype 3 = JavaScript, 5 = PNG.
    webresourceset: {
      [IDS.wr]: { webresourceid: IDS.wr, name: 'sbrm_contact.js', displayname: 'Contact form script', ismanaged: false, webresourcetype: 3, description: null, content: b64(SCRIPT) },
      [IDS.wrimg]: { webresourceid: IDS.wrimg, name: 'sbrm_/img/logo.png', displayname: 'Logo', ismanaged: false, webresourcetype: 5, description: null, content: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0xfe]).toString('base64') },
      [IDS.mwr]: { webresourceid: IDS.mwr, name: 'msdyn_/Common.js', displayname: 'Common', ismanaged: true, webresourcetype: 3, description: null, content: b64('var x = 1;') },
    },
    workflows: {
      [IDS.flow]: { workflowid: IDS.flow, name: 'Add Soft Credit', ismanaged: false, category: 5, statecode: 1, statuscode: 2, _ownerid_value: IDS.appadmin, description: 'Stamp 9/25.', clientdata: JSON.stringify(flowCd()) },
      [IDS.caller]: { workflowid: IDS.caller, name: 'Gift Batch Posted', ismanaged: false, category: 5, statecode: 1, statuscode: 2, _ownerid_value: IDS.appadmin, description: null, clientdata: JSON.stringify(flowCd({ actions: { Run_child: { runAfter: {}, type: 'Workflow', inputs: { host: { workflowReferenceName: IDS.offflow } } } } })) },
      [IDS.offflow]: { workflowid: IDS.offflow, name: 'Sync Letters', ismanaged: false, category: 5, statecode: 0, statuscode: 1, _ownerid_value: IDS.me, description: null, clientdata: JSON.stringify(flowCd({ refs: { shared_commondataserviceforapps: REF('sbrm_dataverse_owner2') } })) },
      [IDS.mflow]: { workflowid: IDS.mflow, name: 'Microsoft Flow', ismanaged: true, category: 5, statecode: 1, statuscode: 2, _ownerid_value: IDS.appadmin, description: null, clientdata: JSON.stringify(flowCd()) },
      [IDS.secretflow]: { workflowid: IDS.secretflow, name: 'Example Secret Flow', ismanaged: false, category: 5, statecode: 0, statuscode: 1, _ownerid_value: IDS.me, description: null, clientdata: JSON.stringify(secretFlowCd()) },
      [IDS.rule]: { workflowid: IDS.rule, name: 'Require Phone', ismanaged: false, category: 2, statecode: 1, statuscode: 2, _ownerid_value: IDS.appadmin, description: null, clientdata: null },
    },
    savedqueries: {
      [IDS.view]: { savedqueryid: IDS.view, name: 'Active Donors', ismanaged: false, statecode: 0, returnedtypecode: 'contact', querytype: 0, description: null, fetchxml: FETCH, layoutxml: LAYOUT },
      [IDS.mview]: { savedqueryid: IDS.mview, name: 'Active Contacts', ismanaged: true, statecode: 0, returnedtypecode: 'contact', querytype: 0, description: null, fetchxml: FETCH, layoutxml: LAYOUT },
    },
    systemforms: {
      [IDS.form]: { formid: IDS.form, name: 'SBRM Donor: Contact', ismanaged: false, objecttypecode: 'contact', type: 2, description: 'copy of fundraising contact form', formxml: FORM },
    },
    sitemaps: {
      [IDS.sitemap]: { sitemapid: IDS.sitemap, sitemapname: 'Donor App', sitemapnameunique: 'sbrm_DonorApp', ismanaged: false, sitemapxml: SITEMAP },
    },
    connectionreferences: [
      { connectionreferenceid: 'c0000000-0000-0000-0000-000000000001', connectionreferencelogicalname: 'sbrm_dataverse_appadmin', connectionreferencedisplayname: 'Microsoft Dataverse', connectionid: 'shared-commondataser-1', statecode: 0, _ownerid_value: IDS.appadmin },
      { connectionreferenceid: 'c0000000-0000-0000-0000-000000000002', connectionreferencelogicalname: 'sbrm_outlook_appadmin', connectionreferencedisplayname: 'Office 365 Outlook', connectionid: 'shared-office365-1', statecode: 0, _ownerid_value: IDS.appadmin },
      { connectionreferenceid: 'c0000000-0000-0000-0000-000000000003', connectionreferencelogicalname: 'sbrm_dataverse_owner2', connectionreferencedisplayname: 'Microsoft Dataverse (second owner)', connectionid: 'shared-commondataser-2', statecode: 0, _ownerid_value: IDS.me },
      { connectionreferenceid: 'c0000000-0000-0000-0000-000000000004', connectionreferencelogicalname: 'sbrm_dataverse_unbound', connectionreferencedisplayname: 'Microsoft Dataverse', connectionid: null, statecode: 0, _ownerid_value: IDS.appadmin },
    ],
    solutions: [
      { solutionid: '50000000-0000-0000-0000-000000000001', uniquename: 'SBRMAdHocChanges', friendlyname: 'SBRM Ad-Hoc Changes', ismanaged: false, _publisherid_value: IDS.pub },
      { solutionid: '50000000-0000-0000-0000-000000000002', uniquename: 'msdynce_Fundraising', friendlyname: 'Fundraising', ismanaged: true, _publisherid_value: IDS.otherpub },
      { solutionid: '50000000-0000-0000-0000-000000000003', uniquename: 'Crfb496', friendlyname: 'Common Data Services Default Solution', ismanaged: false, _publisherid_value: IDS.otherpub },
    ],
    systemusers: {
      [IDS.appadmin]: { fullname: 'SBRM App Admin', isdisabled: false, internalemailaddress: 'appadmin@example.org', azureactivedirectoryobjectid: OIDS.appadmin },
      [IDS.dev2]: { fullname: 'Dana Martin', isdisabled: false, internalemailaddress: 'dana@example.org', azureactivedirectoryobjectid: OIDS.dev2 },
      [IDS.gone]: { fullname: 'Former Staff', isdisabled: true },
      [FLOWWRITER.user]: { fullname: FLOWWRITER.name, isdisabled: false, applicationid: FLOWWRITER.client, internalemailaddress: null, azureactivedirectoryobjectid: 'aaaaaaaa-0000-4000-8000-0000000f1e01' },
    },
    callbackregistrations: [
      { callbackregistrationid: 'cb000000-0000-0000-0000-000000000001', name: IDS.flow, entityname: 'msnfp_transaction', message: 3, scope: 4, runas: 1, filteringattributes: 'msnfp_amount', modifiedon: '2026-09-25T10:00:00Z', _ownerid_value: IDS.appadmin },
    ],
    sbrm_dataversewritelogs: [],
    // Unpublished layers (maker-portal edits saved, not published): set -> id -> the fields that differ, or a
    // whole row for a component that exists only unpublished.
    drafts: { savedqueries: {}, systemforms: {}, sitemaps: {}, webresourceset: {} },
    attrs: {
      contact: ['contactid', 'fullname', 'firstname', 'lastname', 'emailaddress1', 'telephone1', 'statecode'],
      msnfp_transaction: ['msnfp_transactionid', 'msnfp_amount'],
    },
  };
}

const ID_COL = { workflows: 'workflowid', savedqueries: 'savedqueryid', systemforms: 'formid', sitemaps: 'sitemapid', webresourceset: 'webresourceid' };
const FORMATTED = '@OData.Community.Display.V1.FormattedValue';

// Tiny $filter evaluator: ORs of ANDs of `col eq 'text'`, `col eq 5`, `col eq true`, `contains(col,'text')`.
function matcher(filter) {
  const ors = filter.split(' or ').map((part) => part.split(' and ').map((c) => {
    let m;
    if ((m = /^contains\((\w+),'((?:[^']|'')*)'\)$/.exec(c.trim()))) {
      const [, col, v] = m;
      return (r) => String(r[col] || '').includes(v.replace(/''/g, "'"));
    }
    if ((m = /^(\w+) eq '((?:[^']|'')*)'$/.exec(c.trim()))) {
      const [, col, v] = m;
      return (r) => String(r[col]).toLowerCase() === v.replace(/''/g, "'").toLowerCase();
    }
    if ((m = /^(\w+) eq ([0-9a-f]{8}-[0-9a-f-]{27})$/i.exec(c.trim()))) {
      const [, col, v] = m;
      return (r) => String(r[col]).toLowerCase() === v.toLowerCase();
    }
    if ((m = /^(\w+) eq (true|false|-?\d+)$/.exec(c.trim()))) {
      const [, col, v] = m;
      const want = v === 'true' ? true : v === 'false' ? false : Number(v);
      return (r) => r[col] === want;
    }
    throw new Error(`fake_component: unsupported filter clause "${c}"`);
  }));
  return (r) => ors.some((ands) => ands.every((f) => f(r)));
}

function daTrigger(clientdata) {
  try {
    const t = Object.values(JSON.parse(clientdata).properties.definition.triggers)[0];
    const p = t.inputs.parameters;
    // As read live 10/7: message and scope as the trigger says; runas 1 when the trigger names none.
    return p['subscriptionRequest/entityname'] ? { table: p['subscriptionRequest/entityname'], filter: p['subscriptionRequest/filteringattributes'] || null, message: p['subscriptionRequest/message'], scope: p['subscriptionRequest/scope'], runas: p['subscriptionRequest/runas'] === undefined ? 1 : p['subscriptionRequest/runas'] } : null;
  } catch {
    return null;
  }
}

function hasConcurrency(clientdata) {
  try {
    return Object.values(JSON.parse(clientdata).properties.definition.triggers).some((t) => t.runtimeConfiguration && t.runtimeConfiguration.concurrency);
  } catch {
    return false;
  }
}

// host: the environment this connection reaches (a revert checks its log entry belongs to it).
function fakeComponentDv({ email = 'dev@example.org', userId = IDS.me, fullname = 'Test Person', d = data(), host = 'https://donor.invalid' } = {}) {
  const calls = [];
  const notFound = () => new DataverseError('Does Not Exist', { code: '0x80040217' });
  const etags = new Map();
  const tag = (set, id) => `W/"${etags.get(`${set}/${id}`) || 1}"`;
  const bump = (set, id) => etags.set(`${set}/${id}`, (etags.get(`${set}/${id}`) || 1) + 1);
  const userName = (id) => (id === userId ? fullname : (d.systemusers[id] || {}).fullname || id);
  // The flow writer (11/23/26): a write sent `via: 'flowwriter'` is carried out by the flow writer app's application
  // user (its own token). `viaLandsAsPerson` models a transport that wrongly sent it on the person's sign-in.
  const callerFor = (dv, via) => {
    if (via === undefined || via === null || dv.viaLandsAsPerson) return userId;
    if (via !== 'flowwriter') throw new Error(`fake_component: unknown via ${via}`);
    return dv.flowWriterUser;
  };
  // Who owns every connection a flow definition names (null when it names none or they differ).
  const connectionOwner = (clientdata) => {
    try {
      const refs = Object.values(JSON.parse(clientdata).properties.connectionReferences || {});
      const owners = new Set(refs.map((r) => (d.connectionreferences.find((c) => c.connectionreferencelogicalname === r.connection.connectionReferenceLogicalName) || {})._ownerid_value));
      return owners.size === 1 ? [...owners][0] : null;
    } catch { return null; }
  };
  const register = (dv, id) => {
    const w = d.workflows[id];
    const t = w && w.statecode === 1 ? daTrigger(w.clientdata) : null;
    if (dv.staleSubscription) return;
    d.callbackregistrations = d.callbackregistrations.filter((c) => c.name !== id);
    if (t) d.callbackregistrations.push({ callbackregistrationid: `cb-${id}`, name: id, entityname: t.table, message: t.message, scope: dv.subscriptionScope || t.scope, runas: t.runas, filteringattributes: t.filter, modifiedon: new Date().toISOString(), _ownerid_value: w._ownerid_value });
  };

  const dv = {
    cliVersion: 'fake',
    host,
    calls,
    data: d,
    connectionOwnerOnly: false,
    staleSubscription: false,
    subscriptionScope: null, // a scope the platform registers instead of the trigger's (subscription drift)
    switchOffOnSave: false, // the platform turns the flow off when a saved definition fails its own validation
    publishFails: false,
    readBackDrops: null, // a field the platform silently does not store (read-back mismatch)
    formLabelOnSave: null, // [sent, stored]: a form label the platform stores differently (H-1016)
    formTextOnSave: null, // [sent, stored]: any other form text the platform stores differently
    failReads: null, // an id whose reads fail with something other than "does not exist", once anything was written
    // F-1171 (live 11/5/26, Donor App Dev): after a form save + publish, the next reads by id still return the definition
    // as it was BEFORE the save, for a few seconds. `publishLag: n` serves the pre-save row to the next n reads by id.
    publishLag: 0,
    lagged: new Map(),
    // D-1240 (live 10/21/26): the CLI gives up on a request at its 100-120 s client timeout while Dataverse carries on.
    // `timeoutOnWrite: 'after'` saves the write, then throws the timeout; 'before' throws it with nothing saved. A
    // number n delays the save: the write lands only after n more reads of any kind (it lands late).
    timeoutOnWrite: null,
    pendingWrite: null,
    // As the platform does (draftsFor's note, blind review 10/7): a PATCH of a view, form, sitemap or web resource
    // lands in the UNPUBLISHED layer, and a plain read by id shows the published one until PublishXml. Off by default
    // (the older tests model publish as instant); `unpublishedUntilPublish: true` turns it on.
    unpublishedUntilPublish: false,
    // The flow writer as this computer and the platform see it (11/23/26): the client id its settings name (null: not
    // set up), its application user's id, whether the owner's connections are shared with it ("Can use"), and what its
    // WhoAmI answers (`flowWriterWhoAmIUser`; `flowWriterSignInFails` models a sign-in that fails).
    flowWriterClient: FLOWWRITER.client,
    flowWriterUser: FLOWWRITER.user,
    sharedToFlowWriter: true,
    flowWriterWhoAmIUser: null,
    flowWriterSignInFails: null,
    // The security roles the flow writer's application user holds (build-out 11/30/26, the F8 code check): SBRM's
    // narrow role by default. `null` models a role read that fails.
    flowWriterRoleRows: [{ roleid: 'f1000000-0000-4000-8000-00000000f001', name: '#_ toolkit Flow Writer', ismanaged: false, _roletemplateid_value: null }],
    // The teams the application user is in, each with the roles the team carries (build-out review F13/F19): one
    // default team with no roles, as read live in Donor App Dev on 11/30/26. `null` models a team read that fails.
    flowWriterTeams: [{ teamid: 'f2000000-0000-4000-8000-00000000f001', name: 'Default team', roles: [] }],
    flowWriterClientId() { return dv.flowWriterClient; },
    duringSignIn: null, // review 11/30 F1/F9: something another writer does while the (slow) sign-in runs
    async flowWriterWhoAmI() {
      calls.push({ method: 'GET', path: 'WhoAmI', via: 'flowwriter' });
      if (dv.duringSignIn) dv.duringSignIn(dv);
      if (dv.flowWriterSignInFails) throw new Error(dv.flowWriterSignInFails);
      return { UserId: dv.flowWriterWhoAmIUser || dv.flowWriterUser };
    },
    touch(set, id, patch) { Object.assign(d[set][id], patch); bump(set, id); },
    get(p, opts = {}) {
      calls.push({ method: 'GET', path: p, formatted: !!opts.formatted });
      if (dv.pendingWrite) { dv.pendingWrite.left -= 1; if (dv.pendingWrite.left < 0) { const w = dv.pendingWrite; dv.pendingWrite = null; w.run(); } }
      let m;
      if (p === 'WhoAmI') return { UserId: userId };
      // Application users by client id (the flow writer's, 11/23/26).
      if ((m = /^systemusers\?\$select=([^&]+)&\$filter=(.*)$/.exec(p))) {
        const keep = matcher(decodeURIComponent(m[2]));
        const cols = m[1].split(',');
        return { value: Object.entries(d.systemusers).map(([id, u]) => ({ systemuserid: id, ...u })).filter(keep).map((r) => Object.fromEntries(cols.map((c) => [c, r[c] === undefined ? null : r[c]]))) };
      }
      // A user's direct security roles (the flow writer's application user; other users hold none here).
      if ((m = /^systemusers\(([0-9a-f-]{36})\)\/systemuserroles_association\?\$select=(.*)$/.exec(p))) {
        if (m[1] !== dv.flowWriterUser) return { value: [] };
        if (dv.flowWriterRoleRows === null) throw new DataverseError('the roles could not be read');
        return { value: dv.flowWriterRoleRows.map((r) => ({ ...r })) };
      }
      if ((m = /^systemusers\(([0-9a-f-]{36})\)\/teammembership_association\?\$select=(.*)$/.exec(p))) {
        if (m[1] !== dv.flowWriterUser) return { value: [] };
        if (dv.flowWriterTeams === null) throw new DataverseError('the teams could not be read');
        return { value: dv.flowWriterTeams.map((x) => ({ teamid: x.teamid, name: x.name })) };
      }
      if ((m = /^teams\(([0-9a-f-]{36})\)\/teamroles_association\?\$select=(.*)$/.exec(p))) {
        const team = (dv.flowWriterTeams || []).find((x) => x.teamid === m[1]);
        if (!team) throw notFound();
        return { value: team.roles.map((r) => ({ ...r })) };
      }
      if ((m = /^systemusers\(([0-9a-f-]{36})\)\?\$select=(.*)$/.exec(p))) {
        if (m[1] === userId) return { fullname, internalemailaddress: email, domainname: email, isdisabled: false };
        if (!d.systemusers[m[1]]) throw notFound();
        return { ...d.systemusers[m[1]] };
      }
      if ((m = /^EntityDefinitions\(LogicalName='([^']+)'\)\/Attributes\?\$select=LogicalName$/.exec(p))) {
        if (!d.attrs[m[1]]) throw new DataverseError(`Could not find an entity with name ${m[1]}`);
        return { value: d.attrs[m[1]].map((LogicalName) => ({ LogicalName })) };
      }
      // A table's labels as published (false) or as after a publish (true): `labelDrafts`, by "table" or "table.column" (1.11.61).
      if ((m = /^RetrieveEntity\(EntityFilters=[^,]+,LogicalName='([^']+)',MetadataId=[0-]+,RetrieveAsIfPublished=(true|false)\)$/.exec(p))) {
        if (dv.labelsUnreadable) throw new DataverseError('RetrieveEntity failed');
        const lbl = (key, base) => ({ UserLocalizedLabel: { Label: (m[2] === 'true' && (d.labelDrafts || {})[key]) || base } });
        return { EntityMetadata: { LogicalName: m[1], DisplayName: lbl(m[1], m[1]), Attributes: (d.attrs[m[1]] || []).map((c) => ({ LogicalName: c, DisplayName: lbl(`${m[1]}.${c}`, c) })) } };
      }
      // RetrieveUnpublishedMultiple: every component's latest layer (the draft where there is one), as live.
      if ((m = /^(savedqueries|systemforms|sitemaps|webresourceset)\/Microsoft\.Dynamics\.CRM\.RetrieveUnpublishedMultiple\(\)\?\$select=([^&]+)&\$filter=(.*)$/.exec(p))) {
        const set = m[1];
        const keep = matcher(decodeURIComponent(m[3]));
        const ids = new Set([...Object.keys(d[set]), ...Object.keys(d.drafts[set])]);
        const rows = [...ids].map((id) => ({ ...(d[set][id] || {}), ...(d.drafts[set][id] || {}) }));
        return { value: rows.filter(keep).map((r) => Object.fromEntries(m[2].split(',').map((c) => [c, r[c] === undefined ? null : r[c]]))) };
      }
      if ((m = /^(workflows|savedqueries|systemforms|sitemaps|webresourceset)\(([0-9a-f-]{36})\)\?\$select=(.*)$/.exec(p))) {
        if (dv.failReads === m[2] && calls.some((c) => c.method !== 'GET')) throw new DataverseError('The service is temporarily unavailable', { code: '0x80072322', status: 503 });
        const lag = dv.lagged.get(`${m[1]}/${m[2]}`);
        let rec = d[m[1]][m[2]];
        if (lag && lag.left > 0) { lag.left -= 1; rec = lag.row; }
        if (!rec) throw notFound();
        const out = { '@odata.etag': tag(m[1], m[2]) };
        for (const k of m[3].split(',')) {
          out[k] = rec[k] === undefined ? null : rec[k];
          if (opts.formatted && k === '_ownerid_value' && rec[k]) out[`${k}${FORMATTED}`] = userName(rec[k]);
        }
        return out;
      }
      if ((m = /^([a-z_]+)\?\$select=([^&]+)&\$filter=(.*)$/.exec(p))) {
        const set = m[1];
        // `subscriptionReadsFail`: trigger subscriptions cannot be read once anything was written (1.11.27 review F7)
        if (set === 'callbackregistrations' && dv.subscriptionReadsFail && calls.some((c) => c.method !== 'GET')) throw new DataverseError('The service is temporarily unavailable', { code: '0x80072322', status: 503 });
        const rows = ID_COL[set] ? Object.values(d[set]) : d[set];
        if (!rows) throw new DataverseError(`Resource not found for the segment '${set}'.`);
        const keep = matcher(decodeURIComponent(m[3]));
        const cols = m[2].split(',');
        return {
          value: rows.filter(keep).map((r) => {
            const out = {};
            for (const c of cols) {
              out[c] = r[c] === undefined ? null : r[c];
              if (opts.formatted && c === '_ownerid_value' && r[c]) out[`${c}${FORMATTED}`] = userName(r[c]);
            }
            return out;
          }),
        };
      }
      throw new Error(`fake_component: unrouted GET ${p}`);
    },
    update(set, id, body, etag, opts = {}) {
      calls.push({ method: 'PATCH', path: `${set}(${id})`, body, etag, ...(opts.via ? { via: opts.via } : {}) });
      const rec = d[set] && d[set][id];
      if (!rec) throw notFound();
      const caller = callerFor(dv, opts.via);
      // Live 11/19/26 (Donor App Dev, plan 20261119-154350-19b2345a; Recovery R-1324, 11/16): Power Automate refuses a
      // SAVE of a flow's definition, and turning it on, by anyone who does not own its connections, even while the
      // flow is off. `connectionOwnerSaves` models it, judged on who the write is carried out as; the flow writer app
      // passes when the owner's connections are shared with it (`sharedToFlowWriter`, PLAN.md T4/T5: to be confirmed).
      const mayUse = (owner) => owner === caller || (caller === dv.flowWriterUser && dv.sharedToFlowWriter);
      if (set === 'workflows' && dv.connectionOwnerSaves && (body.clientdata || body.statecode === 1) && !mayUse(connectionOwner(body.clientdata || rec.clientdata))) {
        throw new DataverseError('Flow client error returned with status code "Forbidden" and details "{"error":{"code":"ConnectionAuthorizationFailed","message":"The caller object id is \'x\'. Connection \'shared-commondataser-1\' to \'shared_commondataserviceforapps\' cannot be used to activate this flow."}}"', { status: 403, code: '0x80060467' });
      }
      // Live 11/9/26 (R-1253, recovery flow 5be9e73d): turning an ON flow off re-registers its trigger subscription,
      // which moves the flow's version before the version check, so an If-Match carrying the tag read at apply is
      // refused and the flow stays on. `offBumpsVersion` models it; `If-Match: *` (exists, any version) is not refused.
      if (set === 'workflows' && dv.offBumpsVersion && body.statecode === 0) bump(set, id);
      // Live 11/16/26 (R-1309, recovery flow f3fff7dc, plans 20261116-104408-21ba32fd and 20261116-105853-28a8a380; and
      // F-1032 10/22, Dev flow 0ff3b2e0): Dataverse refused an exact If-Match on a flow whose version, definition and
      // modifiedon never moved. `refuseExactTag` models it: any tag but * is refused and NOTHING moves.
      if (dv.refuseExactTag && etag !== '*') throw new DataverseError('version mismatch', { code: '0x80060882' });
      if (etag !== '*' && etag !== tag(set, id)) throw new DataverseError('version mismatch', { code: '0x80060882' });
      if (dv.unpublishedUntilPublish && d.drafts[set]) {
        d.drafts[set][id] = { ...(d.drafts[set][id] || {}), ...body };
        bump(set, id);
        return {};
      }
      if (dv.publishLag) dv.lagged.set(`${set}/${id}`, { row: { ...rec }, left: dv.publishLag });
      // Live 10/31/26 (recovery flow 5be9e73d): the platform re-registered the trigger from the NEW definition, which
      // moved the version, then refused the definition write. `reRegisterThenConflict` models it; the refusal is the
      // version check's, so a write that carries no version (If-Match *) goes through (as the off of R-1253 did).
      if (set === 'workflows' && dv.reRegisterThenConflict && body.clientdata && etag !== '*') {
        const keep = rec.clientdata;
        rec.clientdata = body.clientdata;
        register(dv, id);
        rec.clientdata = keep;
        bump(set, id);
        throw new DataverseError('version mismatch', { code: '0x80060882' });
      }
      if (set === 'workflows') {
        const activates = body.statecode === 1 || 'ownerid@odata.bind' in body;
        if (activates && dv.connectionOwnerOnly) {
          throw new DataverseError('Flow client error returned with status code "Forbidden" and details "{"error":{"code":"ConnectionAuthorizationFailed","message":"The caller object id is \'x\'. Connection \'shared-commondataser-1\' to \'shared_commondataserviceforapps\' cannot be used to activate this flow, either because this is not a valid connection or because it is not a connection you have access permission for. Either replace the connection with a valid connection you can access or have the connection owner activate the flow, so the connection is shared with you in the context of this flow."}}"', { status: 403, code: '0x80060467' });
        }
        if (body.clientdata && hasConcurrency(rec.clientdata) && !hasConcurrency(body.clientdata)) {
          throw new DataverseError("The 'runtimeConfiguration.concurrency' property cannot be removed once specified.", { code: '0x80060467' });
        }
      }
      for (const [k, v] of Object.entries(body)) {
        if (k === 'ownerid@odata.bind') rec._ownerid_value = /\(([^)]+)\)/.exec(v)[1];
        else if (k !== dv.readBackDrops) rec[k] = v;
      }
      // Live (10/18/26, H-1016, plan 20261018-092942-6cd38bd9): a saved form read back one cell's label as the field's
      // own display name, not the label sent. `formLabelOnSave: [sent, stored]` models it.
      if (set === 'systemforms' && typeof body.formxml === 'string' && dv.formLabelOnSave && dv.readBackDrops !== 'formxml') {
        rec.formxml = body.formxml.split(`description="${dv.formLabelOnSave[0]}"`).join(`description="${dv.formLabelOnSave[1]}"`);
      }
      // `formTextOnSave: [sent, stored]`: any other text the platform stores differently (a control for H-1016)
      if (set === 'systemforms' && typeof rec.formxml === 'string' && dv.formTextOnSave) rec.formxml = rec.formxml.split(dv.formTextOnSave[0]).join(dv.formTextOnSave[1]);
      rec._modifiedby_value = caller;
      rec._modifiedonbehalfby_value = dv.stampOnBehalf || null; // an app's own token is on behalf of nobody
      bump(set, id);
      if (d.drafts[set]) delete d.drafts[set][id]; // a PATCH replaces the unpublished layer: the draft is gone
      if (set === 'workflows' && body.clientdata && dv.switchOffOnSave) Object.assign(rec, { statecode: 0, statuscode: 1 });
      if (set === 'workflows') register(dv, id);
      return {};
    },
    // A new solution (1.11.41): the one metadata write a component create makes. `solutionPublisherOnCreate` stores a
    // different publisher than the one bound (a control for the read-back).
    metadata(method, apiPath, body) {
      calls.push({ method, path: apiPath, body });
      if (method !== 'POST' || apiPath !== 'solutions') throw new Error(`fake_component: unrouted metadata ${method} ${apiPath}`);
      const pub = dv.solutionPublisherOnCreate || /\(([^)]+)\)/.exec(body['publisherid@odata.bind'])[1];
      const id = `50000000-0000-0000-0000-${String(d.solutions.length + 100).padStart(12, '0')}`;
      d.solutions.push({ solutionid: id, uniquename: body.uniquename, friendlyname: body.friendlyname, description: body.description, ismanaged: false, _publisherid_value: pub });
      return {};
    },
    create(set, body, opts = {}) {
      calls.push({ method: 'POST', path: set, body, solution: opts.solution || null });
      if (dv.failCreateOf === set) throw new DataverseError('A validation error occurred.', { code: '0x80040216' });
      const caller = userId;
      const n = Object.keys(d[set]).length + 1;
      const id = `cccccccc-cccc-cccc-cccc-${String(n).padStart(12, '0')}`;
      // `readBackDrops` (above) applies to a create too (1.11.40): a field the platform silently does not store.
      d[set][id] = { [ID_COL[set]]: id, ismanaged: false, statecode: 0, statuscode: 1, _ownerid_value: caller, _createdby_value: caller, _createdonbehalfby_value: null, solution: opts.solution || null, ...Object.fromEntries(Object.entries(body).filter(([k]) => k !== dv.readBackDrops)) };
      // Live (10/23/26, plan 20261023-165142-37da2ab6): saving a NEW view, Dataverse adds savedqueryid="<its new
      // id>" to the root <fetch>. `fetchIdStamp: 'other'` stamps a different id (a control), false stamps nothing.
      if (set === 'savedqueries' && typeof body.fetchxml === 'string' && dv.fetchIdStamp !== false) {
        const stamp = dv.fetchIdStamp === 'other' ? 'dddddddd-dddd-dddd-dddd-000000000001' : id;
        d[set][id].fetchxml = body.fetchxml.replace(/<fetch\b/, `<fetch savedqueryid="${stamp}"`);
      }
      return { [ID_COL[set]]: id };
    },
    remove(set, id, etag) {
      calls.push({ method: 'DELETE', path: `${set}(${id})`, etag });
      if (!d[set][id]) throw notFound();
      if (etag !== tag(set, id)) throw new DataverseError('version mismatch', { code: '0x80060882' });
      delete d[set][id];
      return {};
    },
    publish(components) {
      calls.push({ method: 'POST', path: 'PublishXml', body: components });
      if (dv.publishFails) throw new DataverseError('PublishXml failed: a dependency is missing');
      if (dv.unpublishedUntilPublish) {
        // the drafts of what was named go live: a table's forms and views, a dashboard, sitemap or web resource by id
        const ids = new Set([...(components.dashboards || []), ...(components.sitemaps || []), ...(components.webresources || [])].map((x) => String(x).replace(/[{}]/g, '').toLowerCase()));
        const tables = new Set(components.entities || []);
        for (const set of Object.keys(d.drafts)) {
          for (const [id, patch] of Object.entries(d.drafts[set])) {
            const rec = d[set][id];
            const t = rec && (rec.objecttypecode || rec.returnedtypecode);
            if (rec && (ids.has(id) || (t && tables.has(t)))) { Object.assign(rec, patch); delete d.drafts[set][id]; }
          }
        }
      }
      return {};
    },
  };
  // `timeoutOnWrite` (above): wraps the three writes. The text is the CLI's own (D-1240), which lib/cli.js isTimeout reads.
  const timedOut = () => new DataverseError('The request was canceled due to the configured HttpClient.Timeout of 100 seconds elapsing. (TaskCanceledException)');
  for (const verb of ['update', 'create', 'remove', 'metadata']) { // metadata: the new-solution POST (1.11.41)
    const real = dv[verb];
    dv[verb] = (...args) => {
      const t = dv.timeoutOnWrite;
      if (!t) return real(...args);
      dv.timeoutOnWrite = null;
      if (t === 'after') real(...args);
      else if (typeof t === 'number') dv.pendingWrite = { left: t, run: () => real(...args) };
      throw timedOut();
    };
  }
  return dv;
}

// The dev copy's Write Log, for `proven_in` (lib/proven.js): { planId: entry } of APPLIED entries, each row
// carrying its entry text the way lib/log.js writes it (a fenced json block).
const FENCE = '```';
function devDv(applied = {}) {
  return {
    get(p) {
      const m = /^sbrm_dataversewritelogs\?\$select=[^&]+&\$filter=(.*)$/.exec(p);
      if (!m) throw new Error(`fake devDv: unrouted GET ${p}`);
      const want = /sbrm_planid eq '([^']+)'/.exec(decodeURIComponent(m[1]))[1];
      const e = applied[want];
      return { value: e ? [{ sbrm_planid: want, sbrm_outcome: 'applied', sbrm_entry: `## heading\n\n${FENCE}json\n${JSON.stringify(e, null, 1)}\n${FENCE}\n` }] : [] };
    },
  };
}

// A dev-copy Write Log entry for a component change, shaped as lib/component.js entryFor writes it.
// before / after: the definitions the dev change left in the log (rows[0].before/after.definition).
function devEntry({ set = 'savedqueries', name = 'Active Donors', action = 'update', sections = ['columns'], mode = 'component', before = null, after = null } = {}) {
  return {
    mode, action, component: { set, name }, sections, outcome: 'applied',
    rows: [{ name, outcome: 'written', before: before ? { definition: before } : null, after: after ? { definition: after } : null }],
  };
}

const ENVS = {
  donorapp: { host: 'https://donor.invalid', name: 'Donor App', publisher: IDS.pub, dev: 'fedev' },
  fedev: { host: 'https://dev.invalid', name: 'Donor App Dev', publisher: IDS.pub },
};
const ACCESS = {
  people: {
    'dev@example.org': { envs: { donorapp: 'develop', fedev: 'develop' } },
    'admin@example.org': { envs: { donorapp: 'admin', fedev: 'admin' } },
    'oldadmin@example.org': { envs: { donorapp: 'schema' } },
    'writer@example.org': { envs: { donorapp: 'write' } },
  },
};

module.exports = { fakeComponentDv, devDv, devEntry, secretFlowCd, PLACEHOLDER_SECRET, data, flowCd, REF, IDS, OIDS, FLOWWRITER, ENVS, ACCESS, FETCH, LAYOUT, FORM, SITEMAP, SCRIPT, b64 };
