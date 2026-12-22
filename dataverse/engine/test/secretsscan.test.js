'use strict';
// `secrets-scan <app>` (1.11.58, the Key Vault card #6hhgrG96Mm4PpFRJ): names only, never a value. Drives the real
// command through runCli() with a fake read connection; the write connection throws.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sbrmdv-secretsscan-'));
process.env.SBRM_DV_HOME = path.join(HOME, 'store');
process.env.SBRM_DV_CONFIG = path.join(HOME, 'config');
process.env.SBRM_DV_READS = path.join(HOME, 'reads');
fs.mkdirSync(process.env.SBRM_DV_CONFIG, { recursive: true });
fs.writeFileSync(path.join(process.env.SBRM_DV_CONFIG, 'envs.json'), JSON.stringify({
  donorapp: { host: 'https://example.invalid', name: 'Donor App', hipaa: false },
  recovery: { host: 'https://rec.invalid', name: 'Recovery app', hipaa: true },
}));

const { runCli } = require('../dataverse-write');
const cli = require('../dataverse-write');
const events = require('../lib/events');
const G = require('../lib/get');
const { DataverseError } = require('../lib/cli');

// A read connection that answers paths in order from `answers` (path -> body | Error) and records every call.
function reader(answers) {
  const calls = [];
  return {
    calls,
    host: 'https://example.invalid',
    get(p, opts = {}) {
      calls.push({ p, opts });
      if (!Object.prototype.hasOwnProperty.call(answers, p)) throw new Error(`unexpected GET ${p}`);
      const a = answers[p];
      if (a instanceof Error) throw a;
      return JSON.parse(JSON.stringify(a));
    },
    getMany() { throw new Error('not used'); },
  };
}
function deps(dv) {
  return {
    readConnection: () => dv,
    writeConnection: () => { throw new Error('get must never open a write connection'); },
    eventConnection: () => ({ createEvent: () => ({}) }),
  };
}
function go(argv, d) {
  const real = console.log;
  const out = [];
  console.log = (...a) => out.push(a.join(' '));
  try {
    const code = runCli(argv, d);
    return { code, run: cli.lastRun, out: out.join('\n') };
  } finally {
    console.log = real;
  }
}
const pendingCount = () => events.pendingFor('donorapp').length;
const C1 = 'CANARYscanClientSecret0123456789abcdefg';
const flow = (id, name, statecode, cd) => ({ workflowid: id, name, statecode, ismanaged: false, clientdata: typeof cd === 'string' ? cd : JSON.stringify(cd) });
const withSecret = { properties: { connectionReferences: {}, definition: {
  parameters: { 'SecretId (sbrm_SecretId)': { type: 'String', defaultValue: C1, metadata: { schemaName: 'sbrm_SecretId' } } },
  triggers: { manual: { type: 'Request', inputs: {} } },
  actions: { HTTP: { type: 'Http', inputs: { method: 'GET', uri: 'https://x.invalid', authentication: { type: 'ActiveDirectoryOAuth', secret: C1 } } } } } } };
// The parameter is bound to the plain setting but blank in the flow: list 1 cannot see it, list 3 must.
const readsPlain = { properties: { connectionReferences: {}, definition: {
  parameters: { 'OCR key (sbrm_AIPaymentsOCRAPIKey)': { type: 'String', defaultValue: '', metadata: { schemaName: 'sbrm_AIPaymentsOCRAPIKey' } } },
  triggers: { manual: { type: 'Request', inputs: {} } }, actions: {} } } };
const clean = { properties: { connectionReferences: {}, definition: { triggers: { manual: { type: 'Request', inputs: {} } }, actions: { Compose: { type: 'Compose', inputs: 'hi' } } } } };
const DEFS = 'environmentvariabledefinitions?$select=environmentvariabledefinitionid,schemaname,displayname,type,ismanaged,statecode';
const FLOWS = 'workflows?$select=workflowid,name,statecode,ismanaged,clientdata&$filter=category%20eq%205';

function answers({ defs, flows }) {
  return { [DEFS]: { value: defs }, [FLOWS]: { value: flows } };
}

test('secrets-scan names every flow holding a secret, every plain secret setting and every flow reading one; never a value; exit 1', () => {
  const dv = reader(answers({
    defs: [
      { environmentvariabledefinitionid: 'a1', schemaname: 'sbrm_SecretId', displayname: 'SecretId', type: 100000000, ismanaged: false },
      { environmentvariabledefinitionid: 'a2', schemaname: 'sbrm_AIPaymentsOCRAPIKey', displayname: 'AI Payments OCR API Key', type: 100000000, ismanaged: false },
      { environmentvariabledefinitionid: 'a3', schemaname: 'sbrm_ForceRollupClientSecret', displayname: 'Force Rollup client secret', type: 100000005, ismanaged: false },
      { environmentvariabledefinitionid: 'a4', schemaname: 'sbrm_BatchSize', displayname: 'Batch Size', type: 100000001, ismanaged: false },
      { environmentvariabledefinitionid: 'a5', schemaname: 'sbrm_VendorThing', displayname: 'Vendor API Key', type: 100000000, ismanaged: false },
    ],
    flows: [
      flow('b7645a25-3a36-ef11-8409-000d3a58b9dc', 'Child Flow - Force Rollup', 1, withSecret),
      flow('c0000000-0000-0000-0000-000000000002', 'AI OCR', 0, readsPlain),
      flow('c0000000-0000-0000-0000-000000000003', 'Clean', 1, clean),
      flow('c0000000-0000-0000-0000-000000000004', 'Cut', 0, `{"oops ${C1}`),
    ],
  }));
  const before = pendingCount();
  const { code, out } = go(['secrets-scan', 'donorapp'], deps(dv));
  assert.equal(code, 1, out);
  assert.ok(!out.includes(C1), 'a value was printed');
  assert.match(out, /Flows holding a plain-text secret: 1\n  Child Flow - Force Rollup \(on\) b7645a25-3a36-ef11-8409-000d3a58b9dc\n    at parameter "SecretId \(sbrm_SecretId\)", step "HTTP" \(its authentication secret\)/);
  assert.match(out, /named like a credential\): 3\n  sbrm_AIPaymentsOCRAPIKey \('AI Payments OCR API Key'\)\n  sbrm_SecretId \('SecretId'\)\n  sbrm_VendorThing \('Vendor API Key'\)\n/);
  assert.doesNotMatch(out, /sbrm_ForceRollupClientSecret|sbrm_BatchSize/, 'a Secret setting holds a vault reference; an ordinary one is not a secret');
  assert.match(out, /read one of those settings at run time: 2\n/);
  assert.match(out, /AI OCR \(off\) c0000000-0000-0000-0000-000000000002: sbrm_AIPaymentsOCRAPIKey/);
  assert.match(out, /Child Flow - Force Rollup \(on\) b7645a25-3a36-ef11-8409-000d3a58b9dc: sbrm_SecretId/);
  assert.match(out, /could not be checked: 1\n  Cut \(off\)/);
  assert.match(out, /Not clean\./);
  assert.doesNotMatch(out, /\bClean \(/, 'a clean flow is not listed');
  assert.ok(dv.calls.every((c) => !/defaultvalue|environmentvariablevalues/.test(c.p)), 'a default or value was read');
  assert.equal(pendingCount(), before, 'a scan that finds something is an answer, not a review item');
});

test('secrets-scan: an app with nothing to find says clean, exit 0', () => {
  const dv = reader(answers({ defs: [{ environmentvariabledefinitionid: 'a4', schemaname: 'sbrm_BatchSize', displayname: 'Batch Size', type: 100000001, ismanaged: false }], flows: [flow('c0000000-0000-0000-0000-000000000003', 'Clean', 1, clean)] }));
  const { code, out } = go(['secrets-scan', 'donorapp'], deps(dv));
  assert.equal(code, 0, out);
  assert.match(out, /Clean: nothing found\./);
});

test('secrets-scan: an unknown app or an extra word is a usage refusal', () => {
  for (const argv of [['secrets-scan'], ['secrets-scan', 'nope'], ['secrets-scan', 'donorapp', 'more']]) {
    const { code } = go(argv, deps(reader({})));
    assert.equal(code, 2, argv.join(' '));
  }
});

test('secrets-scan: a cloud flow with no definition at all could not be checked, so the app is not clean', () => {
  for (const cd of ['', null]) {
    const dv = reader(answers({ defs: [], flows: [{ workflowid: 'c0000000-0000-0000-0000-00000000000e', name: 'Empty', statecode: 0, ismanaged: false, clientdata: cd }] }));
    const { code, out } = go(['secrets-scan', 'donorapp'], deps(dv));
    assert.equal(code, 1, out);
    assert.match(out, /could not be checked: 1\n  Empty \(off\)/);
  }
});

test('secrets-scan: a flow the scan throws on is listed as could not be checked, and the rest of the app is still scanned', () => {
  const C = require('../lib/component');
  const real = C.flowSecrets;
  C.flowSecrets = () => { throw new URIError('URI malformed'); };
  try {
    const dv = reader(answers({ defs: [], flows: [{ workflowid: 'c0000000-0000-0000-0000-000000000015', name: 'Stray', statecode: 1, ismanaged: false, clientdata: '{"properties":{"definition":{}}}' }] }));
    const { code, out } = go(['secrets-scan', 'donorapp'], deps(dv));
    assert.equal(code, 1, out);
    assert.match(out, /could not be checked: 1\n  Stray \(on\)/);
  } finally { C.flowSecrets = real; }
});
