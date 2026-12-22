'use strict';
// 1.11.58 (the Key Vault card #6hhgrG96Mm4PpFRJ): `get` and `query` never save or print a plain-text secret. The
// 12/21/26 case: an ordinary read of a Donor App flow and of an environment variable printed the live Force Rollup
// client secret. Every answer below carries CANARY values; none may survive into what is returned, saved or printed.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sbrmdv-readredact-'));
process.env.SBRM_DV_HOME = path.join(HOME, 'store');
process.env.SBRM_DV_READS = path.join(HOME, 'reads');

const { redactBody } = require('../lib/readredact');
const G = require('../lib/get');
const Q = require('../lib/query');

const C1 = 'CANARYclientSecretValue0123456789abcdef';
const C2 = 'CANARYdefaultValueSecret987654321zz';
const C3 = 'CANARYvalueRowSecret55555555555yy';
const seen = (x) => [C1, C2, C3].filter((c) => JSON.stringify(x).includes(c));

const DEF_SECRET = '01f88340-283d-ef11-8409-6045bd07db96';
const DEF_PLAIN = '11111111-283d-ef11-8409-6045bd07db96';
const DEF_VAULT = '22222222-283d-ef11-8409-6045bd07db96';

const rollupFlow = () => JSON.stringify({ properties: { connectionReferences: {}, definition: {
  parameters: { 'SecretId (sbrm_SecretId)': { type: 'String', defaultValue: C1, metadata: { schemaName: 'sbrm_SecretId' } } },
  triggers: { manual: { type: 'Request', kind: 'Button', inputs: {} } },
  actions: { HTTP: { type: 'Http', inputs: { method: 'GET', uri: 'https://x.invalid/api', authentication: { type: 'ActiveDirectoryOAuth', secret: C1, clientId: 'abc', tenant: 't', audience: 'a' } } } },
} } });
const cleanFlow = () => JSON.stringify({ properties: { connectionReferences: {}, definition: {
  triggers: { manual: { type: 'Request', kind: 'Button', inputs: {} } },
  actions: { Compose: { type: 'Compose', inputs: 'hello' } },
} } });

const DEFS = {
  [DEF_SECRET]: { environmentvariabledefinitionid: DEF_SECRET, schemaname: 'sbrm_SecretId', displayname: 'SecretId', type: 100000000 },
  [DEF_PLAIN]: { environmentvariabledefinitionid: DEF_PLAIN, schemaname: 'sbrm_BatchSize', displayname: 'Batch Size', type: 100000001 },
  [DEF_VAULT]: { environmentvariabledefinitionid: DEF_VAULT, schemaname: 'sbrm_ForceRollupClientSecret', displayname: 'Force Rollup client secret', type: 100000005 },
};

// A read connection: answers by path prefix, and the names-only definition lookup. It refuses any lookup that
// selects a default or a value (the lookup must never read one).
function reader(answer) {
  const calls = [];
  return {
    calls,
    get(p) {
      calls.push(p);
      if (p.startsWith('environmentvariabledefinitions?$select=environmentvariabledefinitionid,schemaname,displayname,type&$filter=')) {
        const f = decodeURIComponent(p.split('$filter=')[1]);
        const ids = [...f.matchAll(/eq ([0-9a-f-]{36})/g)].map((m) => m[1]);
        return { value: ids.filter((i) => DEFS[i]).map((i) => ({ ...DEFS[i] })) };
      }
      if (/defaultvalue|(^|[,=])value\b/.test(p.split('?')[1] || '') && p.startsWith('environmentvariabledefinitions?$select=environmentvariabledefinitionid,schemaname')) throw new Error('lookup read a value');
      return JSON.parse(JSON.stringify(typeof answer === 'function' ? answer(p) : answer));
    },
  };
}

test('a flow holding a plain-text secret is not shown; the note names where, never what', () => {
  const body = { value: [{ workflowid: 'b7645a25-3a36-ef11-8409-000d3a58b9dc', name: 'Child Flow - Force Rollup', clientdata: rollupFlow() }] };
  const { hidden } = redactBody(reader({}), body);
  assert.deepEqual(seen(body), []);
  assert.match(body.value[0].clientdata, /^\(not shown: this flow holds a plain-text secret at parameter "SecretId \(sbrm_SecretId\)", step "HTTP" \(its authentication secret\)\)$/);
  assert.deepEqual(hidden, ['the definition of Child Flow - Force Rollup (it holds a plain-text secret)']);
});

test('a clean flow is left exactly as read', () => {
  const cd = cleanFlow();
  const body = { workflowid: 'c0000000-0000-0000-0000-000000000001', name: 'Clean', clientdata: cd };
  const { hidden } = redactBody(reader({}), body);
  assert.equal(body.clientdata, cd);
  assert.deepEqual(hidden, []);
});

test('a definition that is not JSON is not shown (it could not be checked)', () => {
  const body = { workflowid: 'c0000000-0000-0000-0000-000000000002', name: 'Odd', clientdata: `{"cut off ${C1}` };
  redactBody(reader({}), body);
  assert.deepEqual(seen(body), []);
  assert.match(body.clientdata, /could not be checked for secrets/);
});

test('a secret-named plain setting: its default is not shown, with or without its names in the answer', () => {
  const withNames = { value: [{ environmentvariabledefinitionid: DEF_SECRET, schemaname: 'sbrm_SecretId', displayname: 'SecretId', type: 100000000, defaultvalue: C2 },
    { environmentvariabledefinitionid: DEF_PLAIN, schemaname: 'sbrm_BatchSize', displayname: 'Batch Size', type: 100000001, defaultvalue: '25' }] };
  redactBody(reader({}), withNames);
  assert.deepEqual(seen(withNames), []);
  assert.equal(withNames.value[1].defaultvalue, '25', 'an ordinary default stays');
  // Only the default selected: the names are looked up (never the value), then judged.
  const bare = { value: [{ environmentvariabledefinitionid: DEF_SECRET, defaultvalue: C2, 'defaultvalue@OData.Community.Display.V1.FormattedValue': C2 },
    { environmentvariabledefinitionid: DEF_PLAIN, defaultvalue: '25' }] };
  const dv = reader({});
  redactBody(dv, bare);
  assert.deepEqual(seen(bare), []);
  assert.equal(bare.value[1].defaultvalue, '25');
  assert.equal(dv.calls.length, 1);
  assert.ok(!/defaultvalue/.test(dv.calls[0]), 'the lookup selected a default');
});

test('a value row: hidden for a plain secret setting, or when its setting cannot be told; kept for a Secret (a vault reference) and an ordinary one', () => {
  const body = { value: [
    { environmentvariablevalueid: 'b0000000-0000-0000-0000-000000000001', _environmentvariabledefinitionid_value: DEF_SECRET, value: C3 },
    { environmentvariablevalueid: 'b0000000-0000-0000-0000-000000000002', _environmentvariabledefinitionid_value: DEF_PLAIN, value: '30' },
    { environmentvariablevalueid: 'b0000000-0000-0000-0000-000000000003', _environmentvariabledefinitionid_value: DEF_VAULT, value: '/subscriptions/s/resourceGroups/rg/providers/Microsoft.KeyVault/vaults/v/secrets/n' },
    { environmentvariablevalueid: 'b0000000-0000-0000-0000-000000000004', value: C3 },
  ] };
  redactBody(reader({}), body);
  assert.deepEqual(seen(body), []);
  assert.equal(body.value[1].value, '30');
  assert.match(body.value[2].value, /^\/subscriptions\//);
  assert.match(body.value[3].value, /select _environmentvariabledefinitionid_value/);
});

test('a value row expanded under its definition is judged by that definition', () => {
  const body = { environmentvariabledefinitionid: DEF_SECRET, schemaname: 'sbrm_SecretId', displayname: 'SecretId', type: 100000000, defaultvalue: C2,
    environmentvariabledefinition_environmentvariablevalue: [{ environmentvariablevalueid: 'b0000000-0000-0000-0000-000000000005', value: C3 }] };
  const dv = reader({});
  redactBody(dv, body);
  assert.deepEqual(seen(body), []);
  assert.equal(dv.calls.length, 0, 'nothing needed looking up');
});

test('get: the saved file and the returned body hold no secret; the function that returns a secret is refused', () => {
  const dv = reader({ value: [{ workflowid: 'b7645a25-3a36-ef11-8409-000d3a58b9dc', name: 'Child Flow - Force Rollup', clientdata: rollupFlow() }] });
  const r = G.read(dv, 'workflows?$select=name,clientdata');
  const file = G.save(process.env.SBRM_DV_READS, { env: 'donorapp', p: 'workflows?$select=name,clientdata', opt: {}, result: r });
  assert.deepEqual(seen(r.body), []);
  assert.deepEqual(seen(fs.readFileSync(file, 'utf8')), []);
  assert.equal(r.hidden.length, 1);
  for (const p of ["RetrieveEnvironmentVariableSecretValue(EnvironmentVariableName='sbrm_X')", 'retrieveenvironmentvariablesecretvalue', "Retrieve%45nvironmentVariableSecretValue(EnvironmentVariableName='x')"]) {
    assert.match(G.cleanPath(p).problem || '', /return a setting's value itself/, p);
  }
});

test('query: the rows saved hold no secret', () => {
  const dv = reader({ value: [{ environmentvariabledefinitionid: DEF_SECRET, schemaname: 'sbrm_SecretId', displayname: 'SecretId', type: 100000000, defaultvalue: C2 }] });
  const r = Q.read(dv, 'environmentvariabledefinitions', { select: 'schemaname,displayname,type,defaultvalue' });
  const file = Q.save(process.env.SBRM_DV_READS, { env: 'donorapp', set: 'environmentvariabledefinitions', opt: {}, result: r });
  assert.deepEqual(seen(r.rows), []);
  assert.deepEqual(seen(fs.readFileSync(file, 'utf8')), []);
  assert.equal(r.hidden.length, 1);
});

test('a cut-off JSON answer is never echoed into an error (its text is recorded as an event); the CLI\'s own log lines still are', () => {
  const { nonJsonText, isTimeout } = require('../lib/cli');
  const cut = `{"value":[{"clientdata":"{\\"secret\\":\\"${C1}`;
  const t = nonJsonText('GET', 'api/data/v9.2/workflows', cut);
  assert.deepEqual(seen(t), []);
  assert.match(t, /\(\d+ characters in all; only the CLI's own log lines are shown/);
  const log = nonJsonText('PATCH', 'api/data/v9.2/contacts(x)', 'fail: DataverseCli errorType=TaskCanceledException');
  assert.match(log, /TaskCanceledException/);
  assert.ok(isTimeout(new Error(log)));
});

test('a default whose setting cannot be found is not shown (unknown is never taken as clean)', () => {
  const body = { value: [{ environmentvariabledefinitionid: '99999999-283d-ef11-8409-6045bd07db96', defaultvalue: C2 }] };
  redactBody(reader({}), body);
  assert.deepEqual(seen(body), []);
});

test('a value expanded under an ordinary setting stays, judged by that parent with no lookup', () => {
  const body = { environmentvariabledefinitionid: DEF_PLAIN, schemaname: 'sbrm_BatchSize', displayname: 'Batch Size', type: 100000001, defaultvalue: '25',
    environmentvariabledefinition_environmentvariablevalue: [{ environmentvariablevalueid: 'b0000000-0000-0000-0000-000000000006', value: '30' }] };
  const dv = reader({});
  redactBody(dv, body);
  assert.equal(body.environmentvariabledefinition_environmentvariablevalue[0].value, '30');
  assert.equal(body.defaultvalue, '25');
  assert.equal(dv.calls.length, 0);
});

// Advisor review 12/21 evening: reads that return a secret under ANOTHER key than the one the redaction judges.
test('get refuses the reads that would bring a secret back under another name', () => {
  const refusedPaths = [
    'workflows(b7645a25-3a36-ef11-8409-000d3a58b9dc)/clientdata',
    'environmentvariabledefinitions(01f88340-283d-ef11-8409-6045bd07db96)/defaultvalue',
    'environmentvariablevalues(b0000000-0000-0000-0000-000000000001)/value',
    'environmentvariablevalues(b0000000-0000-0000-0000-000000000001)/value?$format=json',
    "RetrieveEnvironmentVariableValue(DefinitionSchemaName='sbrm_SecretId')",
    `workflows?fetchXml=${encodeURIComponent('<fetch><entity name="workflow"><attribute name="clientdata" alias="x"/></entity></fetch>')}`,
    `environmentvariablevalues?fetchXml=${encodeURIComponent('<fetch><entity name="environmentvariablevalue"><attribute name="value" alias="v"/></entity></fetch>')}`,
    `solutioncomponents?fetchXml=${encodeURIComponent('<fetch><entity name="solutioncomponent"><link-entity name="environmentvariabledefinition" from="x" to="y"><attribute name="defaultvalue" alias="d"/></link-entity></entity></fetch>')}`,
    'environmentvariabledefinitions?$apply=groupby((defaultvalue))',
  ];
  for (const p of refusedPaths) assert.ok(G.cleanPath(p).problem, `not refused: ${p}`);
  // Ordinary reads stay open.
  for (const p of ['workflows(b7645a25-3a36-ef11-8409-000d3a58b9dc)?$select=name,clientdata', 'contacts(c0000000-0000-0000-0000-000000000001)/fullname',
    `contacts?fetchXml=${encodeURIComponent('<fetch><entity name="contact"><attribute name="fullname"/></entity></fetch>')}`, 'msnfp_transactions?$apply=aggregate($count as n)']) {
    assert.equal(G.cleanPath(p).problem, undefined, p);
  }
});

test('a log line followed by a cut-off answer: the answer part is not echoed, the log words are', () => {
  const { nonJsonText, isTimeout } = require('../lib/cli');
  const t = nonJsonText('GET', 'api/data/v9.2/workflows', `warn: something TaskCanceledException\n{"value":[{"clientdata":"${C1}`);
  assert.deepEqual(seen(t), []);
  assert.match(t, /TaskCanceledException/);
  assert.ok(isTimeout(new Error(t)));
});

test('clientdata that is not a flow: XML (a business rule) is left as read; JSON with no definition is scanned and kept', () => {
  const xml = '<workflow><rule name="r"/></workflow>';
  const a = { workflowid: 'c0000000-0000-0000-0000-000000000009', name: 'Rule', clientdata: xml };
  redactBody(reader({}), a);
  assert.equal(a.clientdata, xml);
  const j = { workflowid: 'c0000000-0000-0000-0000-00000000000a', name: 'Odd JSON', clientdata: '{"foo":1}' };
  redactBody(reader({}), j);
  assert.equal(j.clientdata, '{"foo":1}');
});

// ---- Codex review round 1 (12/21 evening) ----
test('R1-1: a definition judged complete only with its display name too (a display-name-only secret)', () => {
  const VT = '33333333-283d-ef11-8409-6045bd07db96';
  DEFS[VT] = { environmentvariabledefinitionid: VT, schemaname: 'sbrm_VendorThing', displayname: 'Vendor API Key', type: 100000000 };
  const body = { value: [{ environmentvariabledefinitionid: VT, schemaname: 'sbrm_VendorThing', type: 100000000, defaultvalue: C2,
    environmentvariabledefinition_environmentvariablevalue: [{ environmentvariablevalueid: 'b0000000-0000-0000-0000-00000000000e', value: C3 }] }] };
  redactBody(reader({}), body);
  assert.deepEqual(seen(body), []);
});

test('R1-2/3: a column reached through a navigation property, and fetchXml with character references, are refused', () => {
  for (const p of [
    'environmentvariablevalues(b0000000-0000-0000-0000-00000000000d)/EnvironmentVariableDefinitionId/defaultvalue',
    'workflows(b7645a25-3a36-ef11-8409-000d3a58b9dc)/clientdata',
    `workflows?fetchXml=${encodeURIComponent('<fetch><entity name="workflow"><attribute name="client&#100;ata" alias="x"/></entity></fetch>')}`,
    `workflows?fetchXml=${encodeURIComponent('<fetch><entity name="workflow"><attribute name="client&#x64;ata" alias="x"/></entity></fetch>')}`,
  ]) assert.ok(G.cleanPath(p).problem, `not refused: ${p}`);
});

test('R1-7: a cut-off answer starting with a plain value is not echoed; a log line with [0] in it still is', () => {
  const { nonJsonText, isTimeout } = require('../lib/cli');
  for (const cut of [`[0,"${C1}`, `"${C1}`, `\n[0,"${C1}`]) assert.deepEqual(seen(nonJsonText('GET', 'x', cut)), [], cut);
  const log = 'fail: DataverseCli.Api.ApiCatalog[0] Api HTTP failed. errorType=TaskCanceledException';
  const t = nonJsonText('PATCH', 'x', log);
  assert.match(t, /TaskCanceledException/);
  assert.ok(isTimeout(new Error(t)));
});

// ---- Codex review round 2 (12/21 evening) ----
test('R2-3: fetchXml/$apply/$compute touching flows or settings, or all-attributes, are refused; ordinary ones are not', () => {
  const fx = (x) => `systemusers?fetchXml=${encodeURIComponent(x)}`;
  for (const p of [
    fx('<fetch><entity name="systemuser"><attribute name="fullname"/><link-entity name="workflow" from="createdby" to="systemuserid" alias="w"><all-attributes/></link-entity></entity></fetch>'),
    fx('<fetch><entity name="systemuser"><all-attributes/></entity></fetch>'),
    `workflows?fetchXml=${encodeURIComponent('<fetch><entity name="workflow"><attribute name="name"/></entity></fetch>')}`,
    'environmentvariabledefinitions?$apply=groupby((schemaname))',
    'workflows?$compute=name as n',
    fx('<fetch><entity name="systemuser"><link-entity name="environment&#118;ariabledefinition" from="a" to="b"/></entity></fetch>'),
  ]) assert.ok(G.cleanPath(p).problem, `not refused: ${p}`);
  assert.equal(G.cleanPath("contacts?$filter=contains(description,'How%20to%20use%20%26fetchXml=clientdata')").problem, undefined);
  assert.equal(G.cleanPath('msnfp_transactions?$apply=aggregate($count as n)').problem, undefined);
});

test('R2-3b: a flow definition under any key (an alias) is still judged by its content', () => {
  const flow = JSON.stringify({ properties: { definition: { actions: { HTTP: { type: 'Http', inputs: { method: 'POST', uri: 'https://x.invalid', authentication: { type: 'Basic', username: 'u', password: C1 } } } } } } });
  const b = { value: [{ fullname: 'A', 'w.clientdata': flow, note: '{not json' }] };
  const r = redactBody(reader({}), b);
  assert.deepEqual(seen(b), []);
  assert.equal(b.value[0].note, '{not json');
  assert.ok(r.hidden.length);
});

test('R2-4/5: an answer after log words on the same line or after a CR is not echoed; a [ERR] log prefix keeps its words', () => {
  const { nonJsonText, isTimeout } = require('../lib/cli');
  for (const cut of [`warn: timeout {"value":"${C1}`, `fail: timeout\r{"value":"${C1}`, `x\n[["${C1}`]) assert.deepEqual(seen(nonJsonText('GET', 'x', cut)), [], cut);
  const t = nonJsonText('GET', 'x', `[ERR] TaskCanceledException\n{"value":"${C1}`);
  assert.deepEqual(seen(t), []);
  assert.ok(isTimeout(new Error(t)), t);
  assert.ok(isTimeout(new Error(nonJsonText('PATCH', 'x', 'fail: DataverseCli.Api.ApiCatalog[0] Api HTTP failed. errorType=TaskCanceledException'))));
});

test('R2 kills: a hex reference to a linked flow table, and a scalar answer after a CR', () => {
  assert.ok(G.cleanPath(`systemusers?fetchXml=${encodeURIComponent('<fetch><entity name="systemuser"><link-entity name="&#x77;orkflow" from="a" to="b"/></entity></fetch>')}`).problem);
  const { nonJsonText } = require('../lib/cli');
  assert.deepEqual(seen(nonJsonText('GET', 'x', `fail: timeout\r"${C1}`)), []);
});

// ---- Codex review round 3 (12/21 evening) ----
const FLOW3 = () => JSON.stringify({ properties: { definition: { actions: { HTTP: { type: 'Http', inputs: { method: 'POST', uri: 'https://x.invalid', authentication: { type: 'Basic', username: 'u', password: C1 } } } } } } });
test('R3-2/3: a flow definition with an escaped key, or as a bare string in an array, is still judged', () => {
  const esc = FLOW3().replace('"definition"', '"definit\\u0069on"');
  const a = { value: [{ fullname: 'A', w: esc }] };
  redactBody(reader({}), a);
  assert.deepEqual(seen(a), []);
  const b = { value: [FLOW3(), 'plain text', '{"a":1}'] };
  redactBody(reader({}), b);
  assert.deepEqual(seen(b), []);
  assert.deepEqual(b.value.slice(1), ['plain text', '{"a":1}']);
});

test('R3-5: a value row under an ordinary definition but owned by another (secret) setting is judged by its owner', () => {
  const VT = '44444444-283d-ef11-8409-6045bd07db96';
  const SEC = '55555555-283d-ef11-8409-6045bd07db96';
  DEFS[SEC] = { environmentvariabledefinitionid: SEC, schemaname: 'sbrm_OtherApiKey', displayname: 'Other API Key', type: 100000000 };
  const body = { environmentvariabledefinitionid: VT, schemaname: 'sbrm_Plain', displayname: 'Plain', type: 100000000,
    nested: { rows: [{ environmentvariablevalueid: 'b0000000-0000-0000-0000-00000000000f', _environmentvariabledefinitionid_value: SEC, value: C3 }] } };
  redactBody(reader({}), body);
  assert.deepEqual(seen(body), []);
});

test('R3-4: an answer after log words starting with a quote, or a [null/[true array, is not echoed; a timeout is still recognised', () => {
  const { nonJsonText, isTimeout } = require('../lib/cli');
  for (const cut of [`fail: timeout "${C1}`, `[null,"${C1}`, `[true,"${C1}`, `x [false,"${C1}`]) assert.deepEqual(seen(nonJsonText('GET', 'x', cut)), [], cut);
  assert.ok(isTimeout(new Error(nonJsonText('GET', 'x', `errorType="TaskCanceledException" {"v":"${C1}`))));
});

test('R3 kill: a cut-off array of numbers is not echoed', () => {
  const { nonJsonText } = require('../lib/cli');
  assert.ok(!nonJsonText('GET', 'x', 'warn: [987654321,123456789').includes('987654321'));
});

// ---- Codex review round 4 (12/21 evening): fail closed ----
test('R4-1: a value row reached through another object is not judged by an outer definition', () => {
  const VT = '66666666-283d-ef11-8409-6045bd07db96';
  const body = { environmentvariabledefinitionid: VT, schemaname: 'sbrm_Batch', displayname: 'Batch', type: 100000000,
    nested: { rows: [{ environmentvariablevalueid: 'b0000000-0000-0000-0000-000000000010', value: C3 }] } };
  redactBody(reader({}), body);
  assert.deepEqual(seen(body), []);
});

test('R4-4: a label is a short plain name or an id, never what a "name" key holds', () => {
  const b = { value: [{ workflowid: 'c0000000-0000-0000-0000-000000000011', name: FLOW3() }] };
  const r = redactBody(reader({}), b);
  assert.deepEqual(seen(b), []);
  assert.deepEqual(seen(r.hidden), []);
  assert.ok(r.hidden.some((h) => h.includes('c0000000-0000-0000-0000-000000000011')), r.hidden.join(' | '));
});

test('R4-5/6: an answer nested past the walk is not saved; an answer that is one flow string is judged', () => {
  let deep = { clientdata: FLOW3() };
  for (let i = 0; i < 45; i += 1) deep = [deep];
  const r = redactBody(reader({}), deep);
  assert.equal(r.unchecked, true);
  assert.deepEqual(seen(r), []);
  const r2 = redactBody(reader({}), FLOW3());
  assert.deepEqual(seen(r2), []);
  assert.match(r2.body, /not shown: this flow holds a plain-text secret/);
});

test('R4-7/8: a trailing slash after a column, and an undecodable shaping option, are refused', () => {
  assert.ok(G.cleanPath('environmentvariablevalues(b0000000-0000-0000-0000-00000000000d)/value/').problem);
  assert.ok(G.cleanPath(`systemusers?fetchXml=<fetch><entity name="systemuser"><filter><condition attribute="fullname" operator="like" value="%Smith%"/></filter></entity></fetch>`).problem);
  assert.equal(G.cleanPath("contacts?$filter=contains(fullname,'Smith')").problem, undefined);
});

test('R4 kill: a row directly in a definition\'s expansion that names another (secret) owner is judged by that owner', () => {
  const VT = '77777777-283d-ef11-8409-6045bd07db96';
  const SEC = '55555555-283d-ef11-8409-6045bd07db96';
  DEFS[SEC] = { environmentvariabledefinitionid: SEC, schemaname: 'sbrm_OtherApiKey', displayname: 'Other API Key', type: 100000000 };
  const body = { environmentvariabledefinitionid: VT, schemaname: 'sbrm_Plain2', displayname: 'Plain 2', type: 100000000,
    environmentvariabledefinition_environmentvariablevalue: [{ environmentvariablevalueid: 'b0000000-0000-0000-0000-000000000012', _environmentvariabledefinitionid_value: SEC, value: C3 }] };
  redactBody(reader({}), body);
  assert.deepEqual(seen(body), []);
});

test('R4 kills: get returns the redacted body; query refuses a page it cannot check; plain answer text is never echoed', () => {
  const r = G.read({ get: () => FLOW3() }, 'workflows(c0000000-0000-0000-0000-000000000013)?$select=clientdata');
  assert.deepEqual(seen(r), []);
  const Q = require('../lib/query');
  let deep = { clientdata: FLOW3() };
  for (let i = 0; i < 45; i += 1) deep = { x: deep };
  assert.throws(() => Q.read({ get: () => ({ value: [deep] }) }, 'workflows', {}), /nested too deeply/);
  const { nonJsonText } = require('../lib/cli');
  assert.deepEqual(seen(nonJsonText('GET', 'x', `Some record text ${C1}`)), []);
});

// ---- final review round (confined Claude reviewer, 12/21; Codex out of credits) ----
test('F3: a flow the secret scan cannot read (it throws) is hidden as not checked, never a failed read', () => {
  const C = require('../lib/component');
  const real = C.flowSecrets;
  C.flowSecrets = () => { throw new URIError('URI malformed'); };
  try {
    const b = { value: [{ workflowid: 'c0000000-0000-0000-0000-000000000014', name: 'Odd', clientdata: FLOW3() }, { other: FLOW3() }] };
    const r = redactBody(reader({}), b);
    assert.deepEqual(seen(b), []);
    assert.ok(r.hidden.some((h) => /could not be checked/.test(h)), r.hidden.join(' | '));
  } finally { C.flowSecrets = real; }
});

test('F4: a metadata DefaultValue read by path is not refused; a lowercase column read by path still is', () => {
  assert.equal(G.cleanPath("EntityDefinitions(LogicalName='contact')/Attributes(LogicalName='donotemail')/Microsoft.Dynamics.CRM.BooleanAttributeMetadata/DefaultValue").problem, undefined);
  assert.ok(G.cleanPath('environmentvariabledefinitions(01f88340-283d-ef11-8409-6045bd07db96)/defaultvalue').problem);
});
