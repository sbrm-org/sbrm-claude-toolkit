'use strict';
// A fake Dataverse for application users and new SBRM security roles (lib/appuser.js, lib/securityrole.js). Shapes as
// read live 11/9/26 in HGS (Shared Dataverse Write\probe_appuser_role.py), reference = the 10/21 Mail Sorting Guide:
//   - an application user is a systemusers row: firstname '#', fullname '# <Entra app name>', applicationid = the
//     client id, accessmode 4, a business unit; Dataverse names it after the Entra app.
//   - root business unit = the one whose _parentbusinessunitid_value is null. Recovery-like data adds a child unit.
//   - a NEW role gets Dataverse's 9-privilege baseline at Global (BASELINE below); RetrieveRolePrivilegesRole(RoleId=)
//     answers {RolePrivileges: [{PrivilegeName, PrivilegeId, Depth, BusinessUnitId}]}, Depth as a string.
//   - table privileges come from EntityDefinitions(LogicalName='x')?$select=...,Privileges, each with Name,
//     PrivilegeId, PrivilegeType and CanBeBasic/Local/Deep/Global; an organization-owned table allows Global only.
// Every call is recorded, so a test can assert a plan issued GETs only.

const crypto = require('crypto');
const { DataverseError } = require('../lib/cli');

const IDS = {
  rootBu: '6df44b00-bdf1-eb11-94ee-000d3a339361',
  childBu: '4f8ff316-0000-0000-0000-000000000001',
  me: '99999999-9999-9999-9999-999999999999',
  tim: 'a1000000-0000-0000-0000-000000000001',
  ourApp: 'b2000000-0000-0000-0000-000000000001',      // an existing SBRM application user (Mail Sorting Guide)
  ourAppClient: 'c3000000-0000-0000-0000-000000000001', // made up (review F23: no real Entra id in the public repo)
  offApp: 'b2000000-0000-0000-0000-000000000002',      // an application user that is switched off
  offAppClient: 'c3000000-0000-0000-0000-000000000002',
  msApp: 'b2000000-0000-0000-0000-000000000003',       // a Microsoft integration: holds a managed role
  msAppClient: 'c3000000-0000-0000-0000-000000000003',
  newClient: 'd4000000-0000-0000-0000-000000000001',   // an Entra app with no application user yet
  person: 'a1000000-0000-0000-0000-000000000009',      // a person whose applicationid is set (never real; a guard)
  personClient: 'c3000000-0000-0000-0000-000000000009',
  mailRole: '80665a20-7ecd-f111-a05c-70a8a5b1aef5',    // #_ sbrmapps Mail Guide (read), root
  mailRoleChild: '80665a20-0000-0000-0000-000000000002',
  normal: '95d443f4-0000-0000-0000-000000000001',
  sa: '71f44b00-bdf1-eb11-94ee-000d3a339361',
  team: 'c1000000-0000-0000-0000-000000000001',
  cm: '72a7d1ea-0000-0000-0000-000000000001',          // 1.11.52 "add": '#_ SBRM Case Management', held through a team
  cmTeam: 'c1000000-0000-0000-0000-000000000002',
  blake: 'a1000000-0000-0000-0000-000000000010',
  gone: 'a1000000-0000-0000-0000-000000000011',        // a disabled team member
};

const guid = () => crypto.randomUUID();
const PRIV = {}; // privilege name -> id (stable per process)
const pid = (name) => (PRIV[name] || (PRIV[name] = guid()));

const BASELINE = ['prvReadPluginAssembly', 'prvReadPluginType', 'prvReadSdkMessage', 'prvReadSdkMessageProcessingStep',
  'prvReadSdkMessageProcessingStepImage', 'prvReadSharePointData', 'prvReadSharePointDocument', 'prvCreateSharePointData',
  'prvWriteSharePointData'];
const TYPES = ['Create', 'Read', 'Write', 'Delete', 'Assign', 'Share', 'Append', 'AppendTo'];

// Entity set names as Dataverse gives them (1.11.48: the app-definition check reads them); the rest add an s.
const SET_NAME = { callbackregistration: 'callbackregistrations', connectionreference: 'connectionreferences', workflow: 'workflows' };
function tableMeta(logical, ownership = 'UserOwned') {
  const org = ownership === 'OrganizationOwned';
  const types = org ? ['Create', 'Read', 'Write', 'Delete', 'Append', 'AppendTo'] : TYPES;
  return {
    LogicalName: logical, EntitySetName: SET_NAME[logical] || `${logical}s`, OwnershipType: ownership,
    Privileges: types.map((t) => ({ Name: `prv${t}${logical}`, PrivilegeId: pid(`prv${t}${logical}`), PrivilegeType: t,
      CanBeBasic: !org, CanBeLocal: !org, CanBeDeep: !org, CanBeGlobal: true })),
  };
}

function user(id, fullname, { applicationid = null, accessmode = 4, isdisabled = false, bu = IDS.rootBu } = {}) {
  return { systemuserid: id, fullname, applicationid, accessmode, isdisabled, _businessunitid_value: bu, internalemailaddress: null, domainname: null };
}

function data() {
  return {
    businessunits: [
      { businessunitid: IDS.rootBu, name: 'SBRM Homeless', _parentbusinessunitid_value: null },
      { businessunitid: IDS.childBu, name: "Men's", _parentbusinessunitid_value: IDS.rootBu },
    ],
    systemusers: [
      { ...user(IDS.me, 'Test Admin', { accessmode: 0 }), internalemailaddress: 'admin@example.org', domainname: 'admin@example.org' },
      { ...user(IDS.tim, 'Tim Molloy', { accessmode: 0 }), internalemailaddress: 'tim@example.org', domainname: 'tim@example.org' },
      user(IDS.ourApp, '# sbrmapps - Mail Sorting Guide (Dataverse read)', { applicationid: IDS.ourAppClient }),
      user(IDS.offApp, '# old job', { applicationid: IDS.offAppClient, isdisabled: true }),
      user(IDS.msApp, '# Power Platform thing', { applicationid: IDS.msAppClient }),
      { ...user(IDS.person, 'Odd Person', { applicationid: IDS.personClient, accessmode: 0 }), internalemailaddress: 'odd@example.org', domainname: 'odd@example.org' },
    ],
    roles: [
      { roleid: IDS.mailRole, name: '#_ sbrmapps Mail Guide (read)', _parentrootroleid_value: IDS.mailRole, _businessunitid_value: IDS.rootBu, ismanaged: false },
      { roleid: IDS.mailRoleChild, name: '#_ sbrmapps Mail Guide (read)', _parentrootroleid_value: IDS.mailRole, _businessunitid_value: IDS.childBu, ismanaged: false },
      { roleid: IDS.normal, name: '#_ SBRM Normal', _parentrootroleid_value: IDS.normal, _businessunitid_value: IDS.rootBu, ismanaged: false },
      { roleid: IDS.sa, name: 'System Administrator', _parentrootroleid_value: IDS.sa, _businessunitid_value: IDS.rootBu, ismanaged: true },
    ],
    // role id -> [{name, depth}]
    roleprivs: {
      [IDS.mailRole]: [...BASELINE.map((n) => ({ name: n, depth: 'Global' })), { name: 'prvReadsbrm_guest', depth: 'Global' }],
    },
    userroles: [{ user: IDS.ourApp, role: IDS.mailRole }, { user: IDS.msApp, role: IDS.sa }, { user: IDS.me, role: IDS.sa }],
    teams: [{ teamid: IDS.team, name: 'Homeless Program', teamtype: 2 }],
    teamroles: [],
    members: [], // { user, team }
    tables: {
      sbrm_guest: tableMeta('sbrm_guest'),
      sbrm_bednight: tableMeta('sbrm_bednight'),
      contact: tableMeta('contact'),
      sbrm_setting: tableMeta('sbrm_setting', 'OrganizationOwned'),
      role: tableMeta('role', 'OrganizationOwned'),
      workflow: tableMeta('workflow'),
      sbrm_dataversewritelog: tableMeta('sbrm_dataversewritelog'),
      callbackregistration: tableMeta('callbackregistration'),
      solution: tableMeta('solution', 'OrganizationOwned'),
      connectionreference: tableMeta('connectionreference'),
    },
    named: { prvFlow: true, prvWorkflowExecution: true, prvActOnBehalfOfAnotherUser: true }, // privileges with no table -> canbeglobal
  };
}

// For "remove" (1.11.43): '#_ SBRM Normal' as live in HGS 11/20/26, at Global, held by a person and by the team
// Homeless Program; System Administrator also gives Create on sbrm_guest (privileges add up across roles). Added to a
// data() copy only by the tests that need it, so the older tests see the data they were written for.
function withNormal(d = data()) {
  d.roleprivs[IDS.normal] = ['prvCreatesbrm_guest', 'prvReadsbrm_guest', 'prvWritesbrm_guest', 'prvAppendsbrm_guest', 'prvReadsbrm_bednight', 'prvReadrole']
    .map((n) => ({ name: n, depth: 'Global' }));
  d.roleprivs[IDS.sa] = [{ name: 'prvCreatesbrm_guest', depth: 'Global' }, { name: 'prvReadsbrm_guest', depth: 'Global' }];
  d.userroles.push({ user: IDS.tim, role: IDS.normal });
  d.teamroles.push({ team: IDS.team, role: IDS.normal });
  return d;
}

// For "add" (1.11.52): '#_ SBRM Case Management' as live in HGS 12/8/26, held ONLY through the Entra team Homeless Case
// Management (8 members there; two enabled and one disabled here). Tables as Dataverse names their privileges:
// annotation's are prv*Note (read live 12/8 for a case manager: prvcreatenote), sbrm_hmisenrollment is organization-owned
// (Global only), sharepointdocumentlocation is user-owned, and task is an activity whose privileges are the SHARED
// prv*Activity (one privilege for every activity table).
function namedMeta(logical, privName, ownership = 'UserOwned', { activity = false } = {}) {
  const t = tableMeta(logical, ownership);
  t.Privileges = t.Privileges.map((p) => {
    const name = `prv${p.PrivilegeType}${privName}`;
    return { ...p, Name: name, PrivilegeId: pid(name) };
  });
  if (activity) t.IsActivity = true;
  return t;
}
function withCaseManagement(d = withNormal()) {
  d.roles.push({ roleid: IDS.cm, name: '#_ SBRM Case Management', _parentrootroleid_value: IDS.cm, _businessunitid_value: IDS.rootBu, ismanaged: false });
  d.roleprivs[IDS.cm] = ['prvReadsbrm_guest', 'prvWritesbrm_guest', 'prvReadsbrm_bednight'].map((n) => ({ name: n, depth: 'Global' }));
  d.teams.push({ teamid: IDS.cmTeam, name: 'Homeless Case Management', teamtype: 2 });
  d.teamroles.push({ team: IDS.cmTeam, role: IDS.cm });
  d.systemusers.push(user(IDS.blake, 'Blake Wood', { accessmode: 0 }), user(IDS.gone, 'Former Staff', { accessmode: 0, isdisabled: true }));
  d.members.push({ user: IDS.blake, team: IDS.cmTeam }, { user: IDS.tim, team: IDS.cmTeam }, { user: IDS.gone, team: IDS.cmTeam });
  d.tables.sbrm_hmisenrollment = tableMeta('sbrm_hmisenrollment', 'OrganizationOwned');
  d.tables.annotation = namedMeta('annotation', 'Note');
  // Read live in HGS 12/8/26 (the plan refused businessunit): write and append take user or organization depth only.
  d.tables.sharepointdocumentlocation = namedMeta('sharepointdocumentlocation', 'SharePointDocumentLocation');
  d.tables.sharepointdocumentlocation.Privileges = d.tables.sharepointdocumentlocation.Privileges
    .map((p) => (['Write', 'Append'].includes(p.PrivilegeType) ? { ...p, CanBeLocal: false, CanBeDeep: false } : p));
  d.tables.task = namedMeta('task', 'Activity', 'UserOwned', { activity: true });
  return d;
}

const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
const pick = (rec, cols) => Object.fromEntries(cols.map((c) => [c, rec[c] === undefined ? null : rec[c]]));

// $filter: ORs of ANDs of `col eq 'text'`, `col eq <guid>`, `col eq null` (the ORs: pool #6j86r2GV4MwFjMHJ, 12/12/26,
// one read for many roles; Dataverse takes `a or b` there, read live in HGS that day).
function matcher(filter) {
  const ors = filter.split(' or ').map(andMatcher);
  return (r) => ors.some((f) => f(r));
}
function andMatcher(filter) {
  const ands = filter.split(' and ').map((c) => {
    let m;
    if ((m = /^(\w+) eq '((?:[^']|'')*)'$/.exec(c.trim()))) { const [, col, v] = m; return (r) => same(r[col], v.replace(/''/g, "'")); }
    if ((m = /^(\w+) eq ([0-9a-f]{8}-[0-9a-f-]{27})$/i.exec(c.trim()))) { const [, col, v] = m; return (r) => r[col] !== null && same(r[col], v); }
    if ((m = /^(\w+) eq null$/.exec(c.trim()))) { const [, col] = m; return (r) => r[col] === null || r[col] === undefined; }
    throw new Error(`fake_identity: unsupported filter clause "${c}"`);
  });
  return (r) => ands.every((f) => f(r));
}

function fakeIdentityDv({ email = 'admin@example.org', userId = IDS.me, d = data(), host = 'https://hgs.invalid' } = {}) {
  const calls = [];
  const find = (set, idCol, id) => (d[set] || []).find((r) => same(r[idCol], id));
  const meRec = find('systemusers', 'systemuserid', userId);
  if (meRec) Object.assign(meRec, { domainname: email, internalemailaddress: email });
  const notFound = () => new DataverseError('Does Not Exist', { code: '0x80040217' });
  const take = () => { if (dv.failNext) { const e = dv.failNext; dv.failNext = null; throw e; } };
  const dv = {
    cliVersion: 'fake',
    host,
    calls,
    data: d,
    failNext: null,       // a DataverseError the next write throws
    failOn: null,         // 'addRolePrivileges' etc.: that verb throws once
    readBackDrops: false, // the platform answers OK but nothing changed
    privsDrop: null,      // a privilege name the platform quietly leaves out
    privsExtra: null,     // a privilege the platform quietly adds beyond the baseline
    createReturnsNoId: false,
    get(p, opts) {
      calls.push({ method: 'GET', path: p, strong: Boolean(opts && opts.strong) });
      let m;
      if (p === 'WhoAmI') return { UserId: userId };
      if ((m = /^systemusers\(([0-9a-f-]{36})\)\?\$select=(.*)$/.exec(p))) {
        const u = find('systemusers', 'systemuserid', m[1]);
        if (!u) throw notFound();
        return { '@odata.etag': `W/"${u._v || 1}"`, ...pick(u, m[2].split(',')) };
      }
      if ((m = /^systemusers\(([0-9a-f-]{36})\)\/systemuserroles_association\?\$select=(.*)$/.exec(p))) {
        const held = d.userroles.filter((g) => same(g.user, m[1])).map((g) => find('roles', 'roleid', g.role));
        return { value: held.map((r) => pick(r, m[2].split(','))) };
      }
      if ((m = /^systemusers\(([0-9a-f-]{36})\)\/teammembership_association\?\$select=(.*)$/.exec(p))) {
        const ts = (d.members || []).filter((x) => same(x.user, m[1])).map((x) => find('teams', 'teamid', x.team));
        return { value: ts.map((t) => pick(t, m[2].split(','))) };
      }
      if ((m = /^teams\(([0-9a-f-]{36})\)\/teamroles_association\?\$select=(.*)$/.exec(p))) {
        const rs = d.teamroles.filter((x) => same(x.team, m[1])).map((x) => find('roles', 'roleid', x.role));
        return { value: rs.map((r) => pick(r, m[2].split(','))) };
      }
      // 1.11.52: a team's members (who gains what a team-held role is given).
      if ((m = /^teams\(([0-9a-f-]{36})\)\/teammembership_association\?\$select=(.*)$/.exec(p))) {
        const us = (d.members || []).filter((x) => same(x.team, m[1])).map((x) => find('systemusers', 'systemuserid', x.user));
        return { value: us.map((u) => pick(u, m[2].split(','))) };
      }
      if ((m = /^roles\(([0-9a-f-]{36})\)\/systemuserroles_association\?\$select=(.*)$/.exec(p))) {
        const us = d.userroles.filter((g) => same(g.role, m[1])).map((g) => find('systemusers', 'systemuserid', g.user));
        return { value: us.map((u) => pick(u, m[2].split(','))) };
      }
      if ((m = /^roles\(([0-9a-f-]{36})\)\/teamroles_association\?\$select=(.*)$/.exec(p))) {
        const ts = d.teamroles.filter((g) => same(g.role, m[1])).map((g) => find('teams', 'teamid', g.team));
        return { value: ts.map((t) => pick(t, m[2].split(','))) };
      }
      if ((m = /^(roles|businessunits|teams)\(([0-9a-f-]{36})\)\?\$select=(.*)$/.exec(p))) {
        const idCol = { roles: 'roleid', businessunits: 'businessunitid', teams: 'teamid' }[m[1]];
        const r = find(m[1], idCol, m[2]);
        if (!r) throw notFound();
        return { '@odata.etag': `W/"${r._v || 1}"`, ...pick(r, m[3].split(',')) };
      }
      if ((m = /^(systemusers|roles|businessunits)\?\$select=([^&]+)&\$filter=(.*)$/.exec(p))) {
        const keep = matcher(decodeURIComponent(m[3]));
        return { value: d[m[1]].filter(keep).map((r) => pick(r, m[2].split(','))) };
      }
      if ((m = /^EntityDefinitions\(LogicalName='([a-z0-9_]+)'\)\?\$select=LogicalName,(?:EntitySetName,)?OwnershipType,Privileges$/.exec(p))) {
        const t = d.tables[m[1]];
        if (!t) throw new DataverseError(`Could not find an entity with name ${m[1]}`, { code: '0x80060888' });
        return JSON.parse(JSON.stringify(t));
      }
      // 1.11.43: every role holding a privilege (Dataverse lists each business unit's copy; this fake, the roots), and a
      // privilege's name by its id.
      // privilegedepthmask as read live 11/23/26 in HGS: 1 Basic, 2 Local, 4 Deep, 8 Global.
      // Pool #6j86r2GV4MwFjMHJ (12/12/26): several privileges in one read (`privilegeid eq A or privilegeid eq B`, with
      // privilegeid selected so the rows can be told apart), as read live in HGS that day.
      if ((m = /^roleprivilegescollection\?\$select=roleid,(privilegeid,)?privilegedepthmask&\$filter=(.*)$/.exec(p))) {
        const ids = decodeURIComponent(m[2]).split(' or ').map((c) => /^privilegeid eq ([0-9a-f-]{36})$/i.exec(c.trim()));
        if (ids.some((f) => !f) || (ids.length > 1 && !m[1])) throw new Error(`fake_identity: unsupported roleprivileges filter ${m[2]}`);
        const MASK = { Basic: 1, Local: 2, Deep: 4, Global: 8 };
        const out = [];
        for (const f of ids) {
          const name = Object.entries(PRIV).find(([, i]) => same(i, f[1]));
          const holding = name ? Object.entries(d.roleprivs).map(([rid, ps]) => [rid, ps.find((x) => x.name === name[0])]).filter(([, x]) => x) : [];
          for (const [rid, x] of holding) out.push(m[1] ? { roleid: rid, privilegeid: f[1], privilegedepthmask: MASK[x.depth] } : { roleid: rid, privilegedepthmask: MASK[x.depth] });
        }
        return { value: out };
      }
      if ((m = /^privileges\(([0-9a-f-]{36})\)\?\$select=privilegeid,name$/.exec(p))) {
        const name = Object.entries(PRIV).find(([, i]) => same(i, m[1]));
        if (!name) throw notFound();
        return { privilegeid: m[1], name: name[0] };
      }
      // 1.11.48: a privilege that belongs to no table, by name (the Flow Writer exception), as read live 12/1/26 in
      // Donor App Dev: prvFlow and prvWorkflowExecution, canbeglobal true and nothing narrower.
      if ((m = /^privileges\?\$select=privilegeid,name,canbeglobal&\$filter=(.*)$/.exec(p))) {
        const f = /^name eq '(.*)'$/.exec(decodeURIComponent(m[1]));
        if (!f) throw new Error(`fake_identity: unsupported privileges filter ${m[1]}`);
        const want = f[1].replace(/''/g, "'");
        return { value: Object.entries(d.named).filter(([n]) => same(n, want)).map(([n, g]) => ({ privilegeid: pid(n), name: n, canbeglobal: g })) };
      }
      if ((m = /^RetrieveRolePrivilegesRole\(RoleId=([0-9a-f-]{36})\)$/.exec(p))) {
        const ps = d.roleprivs[m[1].toLowerCase()];
        if (!ps) throw notFound();
        return { RolePrivileges: ps.map((x) => ({ PrivilegeName: x.name, PrivilegeId: pid(x.name), Depth: x.depth, BusinessUnitId: IDS.rootBu })) };
      }
      throw new Error(`fake_identity: unrouted GET ${p}`);
    },
    createAppUser(clientId, unitId) {
      calls.push({ method: 'POST', verb: 'createAppUser', clientId, unitId });
      take();
      if (!find('businessunits', 'businessunitid', unitId)) throw notFound();
      if (d.systemusers.some((u) => same(u.applicationid, clientId))) throw new DataverseError('A record with matching key values already exists', { code: '0x80040237' });
      const id = guid();
      if (!dv.readBackDrops) d.systemusers.push(user(id, '# New Entra App', { applicationid: clientId.toLowerCase(), bu: unitId }));
      return { systemuserid: id };
    },
    setUserDisabled(userId, disabled, etag) {
      calls.push({ method: 'PATCH', verb: 'setUserDisabled', userId, disabled, etag });
      take();
      const u = find('systemusers', 'systemuserid', userId);
      if (!u) throw notFound();
      if (etag !== `W/"${u._v || 1}"`) throw new DataverseError('The version of the existing record does not match', { code: '0x80060882' });
      if (!dv.readBackDrops) { u.isdisabled = disabled; u._v = (u._v || 1) + 1; }
      return {};
    },
    createRole(name, unitId, description) {
      calls.push({ method: 'POST', verb: 'createRole', name, unitId, description });
      take();
      const id = guid();
      d.roles.push({ roleid: id, name, description: description || null, _parentrootroleid_value: id, _businessunitid_value: unitId, ismanaged: false });
      // Dataverse copies a root-unit role into every child unit.
      for (const bu of d.businessunits.filter((b) => b._parentbusinessunitid_value)) {
        d.roles.push({ roleid: guid(), name, _parentrootroleid_value: id, _businessunitid_value: bu.businessunitid, ismanaged: false });
      }
      d.roleprivs[id] = BASELINE.map((n) => ({ name: n, depth: 'Global' }));
      return dv.createReturnsNoId ? {} : { roleid: id, name };
    },
    addRolePrivileges(roleId, privileges) {
      calls.push({ method: 'POST', verb: 'addRolePrivileges', roleId, privileges });
      take();
      if (dv.failOn === 'addRolePrivileges') { dv.failOn = null; throw new DataverseError('Privilege add failed', { code: '0x80040220' }); }
      const held = d.roleprivs[roleId.toLowerCase()];
      if (!held) throw notFound();
      const byId = Object.fromEntries(Object.entries(PRIV).map(([n, i]) => [i, n]));
      for (const p of privileges) {
        const name = byId[p.PrivilegeId];
        if (!name) throw new DataverseError(`privilege ${p.PrivilegeId} does not exist`, { code: '0x80040217' });
        if (name === dv.privsDrop) continue;
        const ex = held.find((x) => x.name === name);
        if (ex) ex.depth = p.Depth; else held.push({ name, depth: p.Depth });
      }
      if (dv.privsExtra) held.push({ name: dv.privsExtra, depth: 'Global' });
      return {};
    },
    deleteRole(roleId, etag) {
      calls.push({ method: 'DELETE', verb: 'deleteRole', roleId, etag });
      take();
      const r = find('roles', 'roleid', roleId);
      if (!r) throw notFound();
      if (etag !== `W/"${r._v || 1}"`) throw new DataverseError('The version of the existing record does not match', { code: '0x80060882' });
      if (!dv.readBackDrops) {
        d.roles = d.roles.filter((x) => !same(x._parentrootroleid_value, roleId) && !same(x.roleid, roleId));
        delete d.roleprivs[roleId.toLowerCase()];
      }
      return {};
    },
    removeRolePrivilege(roleId, privilegeId) {
      calls.push({ method: 'POST', verb: 'removeRolePrivilege', roleId, privilegeId });
      take();
      if (dv.failOn === 'removeRolePrivilege') { dv.failOn = null; throw new DataverseError('Privilege remove failed', { code: '0x80040220' }); }
      const held = d.roleprivs[roleId.toLowerCase()];
      if (!held) throw notFound();
      const name = Object.entries(PRIV).find(([, i]) => same(i, privilegeId));
      if (!name) throw new DataverseError(`privilege ${privilegeId} does not exist`, { code: '0x80040217' });
      if (dv.readBackDrops || name[0] === dv.privsDrop) return {};
      d.roleprivs[roleId.toLowerCase()] = held.filter((x) => x.name !== name[0]);
      if (dv.privsExtra) d.roleprivs[roleId.toLowerCase()].push({ name: dv.privsExtra, depth: 'Global' });
      return {};
    },
    grantRole() { throw new Error('fake_identity: kind appuser / securityrole never gives a role'); },
    revokeRole() { throw new Error('fake_identity: kind appuser / securityrole never takes a role'); },
    update() { throw new Error('fake_identity: never a records PATCH'); },
    create() { throw new Error('fake_identity: never a records POST'); },
    remove() { throw new Error('fake_identity: never a records DELETE'); },
  };
  return dv;
}

const ENVS = {
  hgs: { host: 'https://hgs.invalid', name: 'HGS apps' },
  recovery: { host: 'https://rec.invalid', name: 'Recovery app' },
};
const ACCESS = {
  people: {
    'admin@example.org': { envs: { hgs: 'admin', recovery: 'admin' } },
    'dev@example.org': { envs: { hgs: 'develop' } },
  },
};

module.exports = { fakeIdentityDv, data, withNormal, withCaseManagement, IDS, ENVS, ACCESS, BASELINE, pid };
