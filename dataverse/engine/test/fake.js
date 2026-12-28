'use strict';
// A fake read connection: just enough Dataverse metadata + records for the plan step.
// Every call is recorded so a test can assert the plan step never asked for a write.

const { DataverseError } = require('../lib/cli');
const { DEVELOP_PRIVILEGES, ADMIN_PRIVILEGES } = require('../lib/health');

const L = (s) => ({ UserLocalizedLabel: { Label: s } });

const ENTITIES = {
  contact: { LogicalName: 'contact', EntitySetName: 'contacts', PrimaryIdAttribute: 'contactid', PrimaryNameAttribute: 'fullname', DisplayName: L('Contact'), DisplayCollectionName: L('Contacts') },
  account: { LogicalName: 'account', EntitySetName: 'accounts', PrimaryIdAttribute: 'accountid', PrimaryNameAttribute: 'name', DisplayName: L('Account'), DisplayCollectionName: L('Accounts') },
  msnfp_transaction: { LogicalName: 'msnfp_transaction', EntitySetName: 'msnfp_transactions', PrimaryIdAttribute: 'msnfp_transactionid', PrimaryNameAttribute: 'msnfp_name', DisplayName: L('Transaction'), DisplayCollectionName: L('Transactions') },
  task: { LogicalName: 'task', EntitySetName: 'tasks', PrimaryIdAttribute: 'activityid', PrimaryNameAttribute: 'subject', DisplayName: L('Task'), DisplayCollectionName: L('Tasks') },
  sbrm_contact_tag: { LogicalName: 'sbrm_contact_tag', EntitySetName: 'sbrm_contact_tags', PrimaryIdAttribute: 'sbrm_contact_tagid' },
  // The Owner column's targets (R-1035, 10/21): ownerid is ONE navigation property onto the abstract owner table,
  // which cannot be read by id; a pointer names a user or a team (read live, Recovery sbrm_client, 10/20).
  owner: { LogicalName: 'owner', EntitySetName: 'owners', PrimaryIdAttribute: 'ownerid', PrimaryNameAttribute: 'name', DisplayName: L('Owner'), DisplayCollectionName: L('Owners') },
  systemuser: { LogicalName: 'systemuser', EntitySetName: 'systemusers', PrimaryIdAttribute: 'systemuserid', PrimaryNameAttribute: 'fullname', DisplayName: L('User'), DisplayCollectionName: L('Users') },
  team: { LogicalName: 'team', EntitySetName: 'teams', PrimaryIdAttribute: 'teamid', PrimaryNameAttribute: 'name', DisplayName: L('Team'), DisplayCollectionName: L('Teams') },
};

// One-to-many relationships for the merge inventory: two cascade-on-merge donor tables, one system table
// (cascades, but is not inventoried) and one that does not cascade.
// `del`: what deleting the parent does (lib/cascade.js): Cascade, RemoveLink, Restrict, or NoCascade.
const REL = (SchemaName, ReferencingEntity, ReferencingAttribute, nav, merge = 'Cascade', del = 'NoCascade') => ({
  SchemaName, ReferencingEntity, ReferencingAttribute, ReferencingEntityNavigationPropertyName: nav, CascadeConfiguration: { Merge: merge, Delete: del },
});
const ONE_TO_MANY = {
  account: [
    REL('msnfp_account_msnfp_transaction_customerid', 'msnfp_transaction', 'msnfp_customerid', 'msnfp_customerid_account'),
    REL('contact_customer_accounts', 'contact', 'parentcustomerid', 'parentcustomerid_account'),
    REL('Account_AsyncOperations', 'asyncoperation', 'regardingobjectid', 'regardingobjectid_account'),
    REL('sbrm_account_nocascade', 'sbrm_thing', 'sbrm_accountid', 'sbrm_accountid', 'NoCascade'),
  ],
  contact: [
    REL('msnfp_contact_msnfp_transaction_customerid', 'msnfp_transaction', 'msnfp_customerid', 'msnfp_customerid_contact', 'Cascade', 'RemoveLink'),
    // Not merge children (NoCascade on merge), so the merge tests are unchanged; they are what a delete reaches.
    REL('Contact_Tasks', 'task', 'regardingobjectid', 'regardingobjectid_contact_task', 'NoCascade', 'Cascade'),
    REL('sbrm_contact_task_blocker', 'task', 'sbrm_blockerid', 'sbrm_blockerid_contact', 'NoCascade', 'Restrict'),
  ],
};

// A contact can be tagged (many-to-many): deleting the contact drops its tag links (lib/cascade.js).
const MANY_TO_MANY = {
  contact: [{ SchemaName: 'sbrm_contact_tag', Entity1LogicalName: 'contact', Entity2LogicalName: 'sbrm_tag', IntersectEntityName: 'sbrm_contact_tag', Entity1IntersectAttribute: 'contactid', Entity2IntersectAttribute: 'sbrm_tagid' }],
};

const A = (LogicalName, AttributeType, label, extra = {}) => ({
  LogicalName, AttributeType, AttributeTypeName: { Value: `${AttributeType}Type` }, DisplayName: L(label),
  IsValidForCreate: true, IsValidForUpdate: true, IsValidForRead: true, AttributeOf: null, ...extra,
});

// Date column behaviour, as DateTimeAttributeMetadata reports it.
const DT_LOCALDATE = { Format: 'DateOnly', DateTimeBehavior: { Value: 'UserLocal' } };
const DT_DATEONLY = { Format: 'DateOnly', DateTimeBehavior: { Value: 'DateOnly' } };
const DT_STAMP = { Format: 'DateAndTime', DateTimeBehavior: { Value: 'UserLocal' } };

const ATTRS = {
  contact: [
    A('contactid', 'Uniqueidentifier', 'Contact', { IsValidForUpdate: false }),
    A('fullname', 'String', 'Full Name', { IsValidForCreate: false, IsValidForUpdate: false }),
    A('firstname', 'String', 'First Name'),
    A('lastname', 'String', 'Last Name'),
    A('address1_line1', 'String', 'Address 1: Street 1'),
    A('address1_city', 'String', 'Address 1: City'),
    A('statecode', 'State', 'Status'),
    A('statuscode', 'Status', 'Status Reason'),
    A('parentcustomerid', 'Customer', 'Company Name'),
    A('ownerid', 'Owner', 'Owner'),
    A('creditlimit', 'Money', 'Credit Limit'),
    A('donotemail', 'Boolean', 'Do not allow Emails'),
    A('yomifullname', 'String', 'Yomi Full Name', { AttributeOf: 'fullname' }),
    A('createdon', 'DateTime', 'Created On', { IsValidForCreate: false, IsValidForUpdate: false, ...DT_STAMP }),
    // a true date-only column (no time zone), as in Dataverse: takes a bare date (D-1874)
    A('birthdate', 'DateTime', 'Birthday', DT_DATEONLY),
    // stands in for a gift's book date in the closed-year tests: date only, user local, like msnfp_bookdate. Until
    // 11/5/26 those tests used birthdate, whose true date-only form cannot hold the local-midnight instants they send.
    A('sbrm_bookdate', 'DateTime', 'Book Date', DT_LOCALDATE),
  ],
  account: [
    A('accountid', 'Uniqueidentifier', 'Account', { IsValidForUpdate: false }),
    A('name', 'String', 'Account Name'),
    A('statecode', 'State', 'Status'),
    A('merged', 'Boolean', 'Merged', { IsValidForCreate: false, IsValidForUpdate: false }),
    A('masterid', 'Lookup', 'Master ID', { IsValidForCreate: false, IsValidForUpdate: false }),
    A('telephone1', 'String', 'Main Phone'),
    A('description', 'Memo', 'Description'),
    A('createdon', 'DateTime', 'Created On', { IsValidForCreate: false, IsValidForUpdate: false, ...DT_STAMP }),
  ],
  msnfp_transaction: [
    A('msnfp_transactionid', 'Uniqueidentifier', 'Transaction', { IsValidForUpdate: false }),
    A('msnfp_name', 'String', 'Name'),
    A('msnfp_bookdate', 'DateTime', 'Book Date', DT_LOCALDATE), // as live: date only, user local (schema_notes 8/11/26)
    A('msnfp_customerid', 'Customer', 'Donor'),
  ],
};

const NAVS = {
  contact: [
    { ReferencingAttribute: 'parentcustomerid', ReferencedEntity: 'account', ReferencingEntityNavigationPropertyName: 'parentcustomerid_account' },
    { ReferencingAttribute: 'parentcustomerid', ReferencedEntity: 'contact', ReferencingEntityNavigationPropertyName: 'parentcustomerid_contact' },
    { ReferencingAttribute: 'ownerid', ReferencedEntity: 'owner', ReferencingEntityNavigationPropertyName: 'ownerid' },
  ],
  account: [],
  // The gift's Donor is a Customer lookup: an account arm and a contact arm, as live (D-1054, b860 gift fixes).
  msnfp_transaction: [
    { ReferencingAttribute: 'msnfp_customerid', ReferencedEntity: 'account', ReferencingEntityNavigationPropertyName: 'msnfp_customerid_account' },
    { ReferencingAttribute: 'msnfp_customerid', ReferencedEntity: 'contact', ReferencingEntityNavigationPropertyName: 'msnfp_customerid_contact' },
  ],
};

const OPT = (Value, s) => ({ Value, Label: L(s) });
const CHOICES = {
  'contact.statecode': { OptionSet: { Options: [OPT(0, 'Active'), OPT(1, 'Inactive')] } },
  'contact.statuscode': { OptionSet: { Options: [{ ...OPT(1, 'Active'), State: 0 }, { ...OPT(2, 'Inactive'), State: 1 }] } },
  'contact.donotemail': { OptionSet: { TrueOption: OPT(1, 'Do Not Allow'), FalseOption: OPT(0, 'Allow') } },
  'account.statuscode': { OptionSet: { Options: [{ ...OPT(1, 'Active'), State: 0 }, { ...OPT(2, 'Inactive'), State: 1 }] } },
};

const IDS = {
  jane: '11111111-1111-1111-1111-111111111111',
  bob: '22222222-2222-2222-2222-222222222222',
  gone: '33333333-3333-3333-3333-333333333333',
  inactive: '44444444-4444-4444-4444-444444444444',
  acme: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
  acme2: 'aaaaaaaa-aaaa-aaaa-aaaa-000000000002',
  zeta: 'aaaaaaaa-aaaa-aaaa-aaaa-000000000003',
  t1: 'bbbbbbbb-bbbb-bbbb-bbbb-000000000001',
  t2: 'bbbbbbbb-bbbb-bbbb-bbbb-000000000002',
  t3: 'bbbbbbbb-bbbb-bbbb-bbbb-000000000003',
  me: '99999999-9999-9999-9999-999999999999',
  cm: '55555555-0000-0000-0000-000000000001',
  cmOff: '55555555-0000-0000-0000-000000000002',
  team: '66666666-0000-0000-0000-000000000001',
};

function records() {
  return {
    contacts: {
      [IDS.jane]: { contactid: IDS.jane, fullname: 'Jane Example', address1_line1: '12 Old Rd', address1_city: null, statecode: 0, statuscode: 1, _parentcustomerid_value: null, creditlimit: 10, donotemail: false },
      [IDS.bob]: { contactid: IDS.bob, fullname: 'Bob Sample', address1_line1: '9 Elm St', address1_city: 'Goleta', statecode: 0, statuscode: 1, _parentcustomerid_value: null, creditlimit: null, donotemail: false },
      [IDS.inactive]: { contactid: IDS.inactive, fullname: 'Ina Active', address1_line1: 'x', address1_city: 'y', statecode: 1, statuscode: 2 },
    },
    accounts: {
      [IDS.acme]: { accountid: IDS.acme, name: 'Acme Foundation', statecode: 0, merged: false, _masterid_value: null, telephone1: null, description: 'Long-time foundation donor.', createdon: '2022-03-01T17:00:00Z' },
      [IDS.acme2]: { accountid: IDS.acme2, name: 'Acme Foundation, Inc.', statecode: 0, merged: false, _masterid_value: null, telephone1: '805-555-0100', description: null, createdon: '2026-08-26T17:00:00Z' },
      [IDS.zeta]: { accountid: IDS.zeta, name: 'Zeta Corp', statecode: 0, merged: false, _masterid_value: null, telephone1: null, description: null, createdon: '2024-01-01T17:00:00Z' },
    },
    // What a delete reaches: k1 cascades with Jane (deleted with her); k2 blocks deleting Bob (Restrict).
    tasks: {
      'dddddddd-0000-0000-0000-000000000001': { activityid: 'dddddddd-0000-0000-0000-000000000001', subject: 'Call Jane', _regardingobjectid_value: IDS.jane, _sbrm_blockerid_value: null },
      'dddddddd-0000-0000-0000-000000000002': { activityid: 'dddddddd-0000-0000-0000-000000000002', subject: 'Bob hold', _regardingobjectid_value: null, _sbrm_blockerid_value: IDS.bob },
    },
    // Jane carries two tag links (many-to-many).
    sbrm_contact_tags: {
      'eeee0000-0000-0000-0000-000000000001': { sbrm_contact_tagid: 'eeee0000-0000-0000-0000-000000000001', contactid: IDS.jane, sbrm_tagid: 'ffff0000-0000-0000-0000-000000000001' },
      'eeee0000-0000-0000-0000-000000000002': { sbrm_contact_tagid: 'eeee0000-0000-0000-0000-000000000002', contactid: IDS.jane, sbrm_tagid: 'ffff0000-0000-0000-0000-000000000002' },
    },
    // Owner targets: an enabled and a disabled user, one team (the session's own user is answered separately below).
    systemusers: {
      [IDS.cm]: { systemuserid: IDS.cm, fullname: 'Casey Manager', isdisabled: false },
      [IDS.cmOff]: { systemuserid: IDS.cmOff, fullname: 'Former Manager', isdisabled: true },
    },
    teams: {
      [IDS.team]: { teamid: IDS.team, name: 'Recovery Program Team' },
    },
    // t1 is in a long-closed fiscal year, t2 far in the future (open), t3 already on the kept record.
    msnfp_transactions: {
      [IDS.t1]: { msnfp_transactionid: IDS.t1, msnfp_name: 'TRN-1', msnfp_bookdate: '2024-05-01T07:00:00Z', _msnfp_customerid_value: IDS.acme2 },
      [IDS.t2]: { msnfp_transactionid: IDS.t2, msnfp_name: 'TRN-2', msnfp_bookdate: '2099-01-05T08:00:00Z', _msnfp_customerid_value: IDS.acme2 },
      [IDS.t3]: { msnfp_transactionid: IDS.t3, msnfp_name: 'TRN-3', msnfp_bookdate: '2099-02-05T08:00:00Z', _msnfp_customerid_value: IDS.acme },
    },
  };
}

// The Write Access table's rows, built from an access fixture ({ people: { email: { envs, merge } } }),
// for one environment (the fake is one environment, the donor app).
function accessRows(access, env = 'donorapp') {
  const out = {};
  let n = 0;
  for (const [email, p] of Object.entries(access.people || {})) {
    if (!(p.envs || {})[env]) continue;
    n += 1;
    const id = `ffffffff-ffff-ffff-ffff-${String(n).padStart(12, '0')}`;
    out[id] = { sbrm_dataversewriteaccessid: id, sbrm_email: email, sbrm_level: p.envs[env], sbrm_merge: !!(p.merge || {})[env], statecode: 0 };
  }
  return out;
}

// beforeWrite / afterWrite (dv, set, id): run as a PATCH arrives / once it has landed; either may change the record
// or throw (afterWrite throwing = a write that landed but whose answer never came back, D-1240).
// `rels`: the one-to-many relationships the fake answers (default ONE_TO_MANY); a test adds a second lookup column with it
// (pool #LxWG4QHcpGW9cVXc: one gift pointing at the duplicate through two columns).
function fakeDv({ email = 'dgross@example.org', dupHits = [], userId = IDS.me, ignoreOnWrite = [], beforeWrite = null, afterWrite = null, data = records(), access = ACCESS, rels = ONE_TO_MANY } = {}) {
  if (!data.sbrm_dataversewriteaccesses) data.sbrm_dataversewriteaccesses = accessRows(access);
  const calls = [];
  const notFound = () => new DataverseError('Does Not Exist', { code: '0x80040217' });
  const etags = new Map();
  const tag = (set, id) => `W/"${etags.get(`${set}/${id}`) || 1}"`;
  const bump = (set, id) => etags.set(`${set}/${id}`, (etags.get(`${set}/${id}`) || 1) + 1);
  const applyBody = (rec, body) => {
    for (const [k, v] of Object.entries(body)) {
      const m = /^(.+)@odata\.bind$/.exec(k);
      if (m) {
        // Any table's lookup: the contact navs plus every one-to-many relationship's nav (merge children).
        const all = [...NAVS.contact, ...Object.values(rels).flat()];
        const nav = all.find((n) => n.ReferencingEntityNavigationPropertyName === m[1]);
        if (!ignoreOnWrite.includes(nav.ReferencingAttribute)) rec[`_${nav.ReferencingAttribute}_value`] = v === null ? null : /\(([^)]+)\)/.exec(v)[1];
      } else if (!ignoreOnWrite.includes(k)) rec[k] = v;
    }
  };
  const dv = {
    cliVersion: 'fake',
    calls,
    data,
    touch(set, id, patch) { Object.assign(data[set][id], patch); bump(set, id); },
    logFails: false,
    // `noRead` (a set of table sets): the person may create there but not read. As Dataverse does (R-1576, R-1646, 12/2026):
    // the row LANDS, and the answer that would show it is a refusal naming the row's own id. `quiet` asks for no answer.
    noRead: new Set(),
    create(set, body, { quiet = false } = {}) {
      const made = dv.make(set, body);
      if (quiet) return {};
      if (!dv.noRead.has(set)) return made;
      const id = Object.keys(data[set]).at(-1);
      throw new DataverseError(`user with id ${userId} does not have ReadAccess right(s) for record with id ${id} of entity Example. Consider assigning a role.`, { code: '0x80040220' });
    },
    make(set, body) {
      calls.push({ method: 'POST', path: set, body });
      if (set === 'sbrm_dataversewritelogs') {
        if (dv.logFails) throw new DataverseError('Principal user is missing prvCreatesbrm_dataversewritelog privilege');
        // As Dataverse does (D-1174, 10/17): the entry column holds at most 1,048,576 characters.
        if (String(body.sbrm_entry || '').length > 1048576) {
          throw new DataverseError("A validation error occurred. The length of the 'sbrm_entry' attribute of the 'sbrm_dataversewritelog' entity exceeded the maximum allowed length of '1048576'.");
        }
        data[set] = data[set] || {};
        if (Object.values(data[set]).some((r) => r.sbrm_planid === body.sbrm_planid)) {
          throw new DataverseError('A record with matching key values already exists.', { code: '0x80040237' });
        }
        const id = `dddddddd-dddd-dddd-dddd-${String(Object.keys(data[set]).length).padStart(12, '0')}`;
        data[set][id] = { sbrm_dataversewritelogid: id, createdby: userId, _createdby_value: userId, createdon: new Date().toISOString(), ...body };
        return { sbrm_dataversewritelogid: id };
      }
      if (set === 'sbrm_dataverseevents') {
        if (dv.eventFails) throw new DataverseError('Principal user is missing prvCreatesbrm_dataverseevent privilege');
        data[set] = data[set] || {};
        if (Object.values(data[set]).some((r) => r.sbrm_eventid === body.sbrm_eventid)) {
          throw new DataverseError('A record with matching key values already exists.', { code: '0x80040237' });
        }
        const n = Object.keys(data[set]).length + 1;
        const id = `eeeeeeee-eeee-eeee-eeee-${String(n).padStart(12, '0')}`;
        data[set][id] = { sbrm_dataverseeventid: id, sbrm_number: `D-${String(n).padStart(4, '0')}`, createdby: userId, _createdby_value: userId, createdon: new Date().toISOString(), ...body };
        return {};
      }
      const id = `cccccccc-cccc-cccc-cccc-${String(Object.keys(data[set]).length).padStart(12, '0')}`;
      const rec = { contactid: id, statecode: 0, statuscode: 1 };
      applyBody(rec, body);
      data[set][id] = rec;
      return { ...rec };
    },
    update(set, id, body, etag) {
      calls.push({ method: 'PATCH', path: `${set}(${id})`, body, etag });
      if (beforeWrite) beforeWrite(dv, set, id);
      if (!data[set][id]) throw notFound();
      if (etag !== tag(set, id)) throw new DataverseError('version mismatch', { code: '0x80060882' });
      const wasMerged = data[set][id].merged === true;
      applyBody(data[set][id], body);
      // As the platform does (seen live 10/7, F&E Dev): reactivating a merged record clears merged + masterid.
      if (wasMerged && body.statecode === 0) Object.assign(data[set][id], { merged: false, _masterid_value: null });
      bump(set, id);
      if (afterWrite) afterWrite(dv, set, id);
      return {};
    },
    // The admin delete (ruled 10/7), version-tagged like an update.
    remove(set, id, etag) {
      calls.push({ method: 'DELETE', path: `${set}(${id})`, etag });
      if (beforeWrite) beforeWrite(dv, set, id);
      if (!data[set] || !data[set][id]) throw notFound();
      if (etag !== tag(set, id)) throw new DataverseError('version mismatch', { code: '0x80060882' });
      if (!dv.removeIgnored) delete data[set][id];
      return {};
    },
    get(p, opts = {}) {
      calls.push({ method: 'GET', path: p, formatted: !!opts.formatted });
      let m;
      if (p === 'WhoAmI') return { UserId: userId };
      // The person's role privileges (doctor's app-development line, DESIGN.md §10g). Default: a customizer.
      if (/^systemusers\([^)]+\)\/Microsoft\.Dynamics\.CRM\.RetrieveUserPrivileges\(\)$/.test(p)) {
        const names = dv.privileges || [...DEVELOP_PRIVILEGES, ...ADMIN_PRIVILEGES];
        return { RolePrivileges: names.map((PrivilegeName) => ({ PrivilegeName, Depth: 'Global' })) };
      }
      // The session's own user (identity); any other user is read from data.systemusers when the fake has one.
      if ((m = /^systemusers\(([^)]+)\)/.exec(p)) && (m[1] === userId || !data.systemusers)) return { fullname: 'Test Person', internalemailaddress: email, domainname: email };
      if ((m = /^EntityDefinitions\?\$filter=EntitySetName eq '([^']+)'/.exec(p))) {
        return { value: Object.values(ENTITIES).filter((e) => e.EntitySetName === m[1]) };
      }
      if ((m = /^EntityDefinitions\?\$select=[^&]+&\$filter=(.*)$/.exec(p))) {
        const names = [...decodeURIComponent(m[1]).matchAll(/LogicalName eq '([^']+)'/g)].map((x) => x[1]);
        return { value: names.filter((x) => ENTITIES[x]).map((x) => ENTITIES[x]) };
      }
      if ((m = /^EntityDefinitions\(LogicalName='([^']+)'\)\/Attributes\(LogicalName='([^']+)'\)/.exec(p))) {
        const c = CHOICES[`${m[1]}.${m[2]}`];
        if (!c) throw new DataverseError('not a choice');
        return c;
      }
      if ((m = /^EntityDefinitions\(LogicalName='([^']+)'\)\/Attributes/.exec(p))) return { value: ATTRS[m[1]] };
      if ((m = /^EntityDefinitions\(LogicalName='([^']+)'\)\/ManyToOneRelationships/.exec(p))) return { value: NAVS[m[1]] || [] };
      if ((m = /^EntityDefinitions\(LogicalName='([^']+)'\)\/OneToManyRelationships/.exec(p))) return { value: rels[m[1]] || [] };
      if ((m = /^EntityDefinitions\(LogicalName='([^']+)'\)\/ManyToManyRelationships/.exec(p))) return { value: MANY_TO_MANY[m[1]] || [] };
      if ((m = /^EntityDefinitions\(LogicalName='([^']+)'\)/.exec(p))) return ENTITIES[m[1]];
      // The declared closed-year lock (lib/closedyear.js, Dylan 12/1/26): dv.fyLock is the raw value (default: FY25
      // closed, FY26 open); dv.fyLockMissing = no definition; dv.fyLockUnreadable = the read fails.
      if (/^environmentvariabledefinitions\?\$select=defaultvalue&\$filter=/.test(p)) {
        // Only the lock's own schemaname is answered (review F30: the fake answered any filter).
        if (!decodeURIComponent(p).includes("schemaname eq 'sbrm_ClosedFiscalYears'")) return { value: [] };
        if (dv.fyLockUnreadable) throw new DataverseError('Principal user is missing prvReadEnvironmentVariableDefinition privilege');
        if (dv.fyLockMissing) return { value: [] };
        const raw = dv.fyLock === undefined ? '{"closed_through": "2025-09-30", "locked_on": {}}' : dv.fyLock;
        return { value: [{ defaultvalue: null, environmentvariabledefinition_environmentvariablevalue: [{ value: raw }] }] };
      }
      // The Write Access table (lib/access.js): every active row, or unreadable on request.
      if ((m = /^sbrm_dataversewriteaccesses\?\$select=[^&]+&\$filter=(.*)$/.exec(p))) {
        if (dv.accessUnreadable) throw new DataverseError("Principal user is missing prvReadsbrm_dataversewriteaccess privilege");
        return { value: Object.values(data.sbrm_dataversewriteaccesses || {}).filter((r) => (r.statecode || 0) === 0) };
      }
      // The two toolkit tables: "<column> eq '<value>'" filters exactly; a createdon window returns every row.
      if ((m = /^(sbrm_dataversewritelogs|sbrm_dataverseevents)\?\$select=[^&]+&\$filter=(.*)$/.exec(p))) {
        if (dv.tablesMissing) throw new DataverseError(`Resource not found for the segment '${m[1]}'.`);
        const f = decodeURIComponent(m[2]).split('&')[0];
        const rows = Object.values(data[m[1]] || {});
        const eq = /^(\w+) eq '([^']+)'$/.exec(f);
        if (eq) return { value: rows.filter((r) => r[eq[1]] === eq[2]) };
        if (/^createdon ge /.test(f)) return { value: rows };
        const eqWin = /^(\w+) eq '([^']+)' and createdon ge /.exec(f); // the review's check-in read (1.11.9)
        if (eqWin) return { value: rows.filter((r) => r[eqWin[1]] === eqWin[2]) };
        throw new Error(`fake dv: unsupported filter ${f}`);
      }
      if ((m = /^(sbrm_dataversewritelogs|sbrm_dataverseevents)\?\$top=1&\$select=[^&]+$/.exec(p))) {
        if (dv.tablesMissing) throw new DataverseError(`Resource not found for the segment '${m[1]}'.`);
        return { value: Object.values(data[m[1]] || {}).slice(0, 1) };
      }
      if ((m = /^([a-z_]+)\?\$top=1&\$select=[^&]+&\$filter=(.*)$/.exec(p))) {
        const f = decodeURIComponent(m[2]);
        if (f.includes('BAD')) throw new DataverseError('Could not find a property named BAD');
        return { value: dupHits.includes(f) ? [{}] : [] };
      }
      if ((m = /^([a-z_]+)\(([0-9a-f-]{36})\)\?\$select=(.*)$/.exec(p))) {
        const rec = (data[m[1]] || {})[m[2]];
        if (!rec) throw notFound();
        const out = { '@odata.etag': tag(m[1], m[2]) };
        const cols = m[3].split(',');
        for (const k of cols) {
          out[k] = rec[k] === undefined ? null : rec[k];
          if (opts.formatted && k === 'statuscode') out['statuscode@OData.Community.Display.V1.FormattedValue'] = rec[k] === 1 ? 'Active' : 'Inactive';
        }
        // As Dataverse does (seen live 10/8): selecting any address part returns address1_composite UNASKED,
        // built only from the parts selected; selecting the composite itself builds it from every part.
        if (cols.some((k) => k.startsWith('address1_'))) {
          const all = cols.includes('address1_composite');
          const part = (k) => ((all || cols.includes(k)) && rec[k]) || '';
          out.address1_composite = [part('address1_line1'), part('address1_city')].filter(Boolean).join('\n');
        }
        return out;
      }
      // A whole record (no $select): every column, as Dataverse returns it.
      if ((m = /^([a-z_]+)\(([0-9a-f-]{36})\)$/.exec(p))) {
        const rec = (data[m[1]] || {})[m[2]];
        if (!rec) throw notFound();
        return { '@odata.etag': tag(m[1], m[2]), ...rec };
      }
      // Any other table: "_x_value eq <guid>" (children of a record) or "pk eq a or pk eq b" (by id).
      if ((m = /^([a-z_]+)\?\$select=([^&]+)&\$filter=(.*)$/.exec(p))) {
        if (!data[m[1]]) throw new DataverseError(`Resource not found for the segment '${m[1]}'.`);
        const f = decodeURIComponent(m[3]);
        const cols = m[2].split(',');
        const rows = Object.values(data[m[1]]);
        const pick = (r) => Object.fromEntries(cols.map((c) => [c, r[c] === undefined ? null : r[c]]));
        const ref = /^(_\w+_value) eq ([0-9a-f-]{36})$/.exec(f);
        if (ref) return { value: rows.filter((r) => r[ref[1]] === ref[2]).map(pick) };
        const ors = f.split(' or ').map((x) => /^(\w+) eq ([0-9a-f-]{36})$/.exec(x));
        if (ors.every(Boolean)) return { value: rows.filter((r) => ors.some((o) => r[o[1]] === o[2])).map(pick) };
        throw new Error(`fake dv: unsupported filter ${f}`);
      }
      throw new Error(`fake dv: unrouted GET ${p}`);
    },
    // Parallel reads, as cli.getMany returns them.
    getMany(paths) {
      return Promise.resolve(paths.map((p) => {
        try { return { ok: true, value: dv.get(p) }; } catch (error) { return { ok: false, error }; }
      }));
    },
    // Dataverse's Merge, as far as the engine depends on it: children re-pointed, duplicate flagged merged
    // into the kept record and deactivated, UpdateContent written onto the kept record.
    mergeFails: false,
    merge(body) {
      calls.push({ method: 'POST', path: 'Merge', body });
      if (dv.mergeFails) throw new DataverseError('Merge failed: the record is locked');
      const set = body.Target['@odata.type'] === 'Microsoft.Dynamics.CRM.account' ? 'accounts' : 'contacts';
      const pk = set === 'accounts' ? 'accountid' : 'contactid';
      const keep = body.Target[pk];
      const sub = body.Subordinate[pk];
      if (!data[set][keep] || !data[set][sub]) throw notFound();
      for (const [s, recs] of Object.entries(data)) {
        for (const r of Object.values(recs)) {
          if (r === data[set][sub]) continue;
          for (const k of Object.keys(r)) if (/^_.+_value$/.test(k) && k !== '_masterid_value' && r[k] === sub && !(dv.mergeLeaves || []).includes(s)) r[k] = keep;
        }
      }
      Object.assign(data[set][sub], { merged: true, _masterid_value: keep, statecode: 1 });
      const { '@odata.type': _t, ...content } = body.UpdateContent; // eslint-disable-line no-unused-vars
      Object.assign(data[set][keep], content);
      bump(set, keep);
      bump(set, sub);
      return {};
    },
  };
  return dv;
}

const ENVS = { donorapp: { host: 'https://example.invalid', name: 'Donor App' } };
// Levels (DESIGN.md §10a): admin, develop, write; merging is its own flag. No row limits (ruled 10/7).
const ACCESS = {
  people: {
    'dgross@example.org': { envs: { donorapp: 'admin' } },
    'dev@example.org': { envs: { donorapp: 'develop' } },
    'writer@example.org': { envs: { donorapp: 'write' } },
    'merger@example.org': { envs: { donorapp: 'write' }, merge: { donorapp: true } },
  },
};

module.exports = { fakeDv, records, IDS, ENVS, ACCESS, ONE_TO_MANY, REL };
