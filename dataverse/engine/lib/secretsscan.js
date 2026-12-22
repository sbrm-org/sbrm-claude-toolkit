'use strict';
// `secrets-scan <app>` (1.11.58, the Key Vault card #6hhgrG96Mm4PpFRJ; design vault_move_toolkit\DESIGN_v2_fable.md
// D10): READ ONLY, NAMES ONLY. Where an app still keeps a credential as plain text:
//   1. every cloud flow whose definition holds a plain-text secret (the flow secret scan, lib/component.js), with
//      where in it, on or off;
//   2. every setting that is not of type Secret whose schema or display name marks a credential
//      (lib/secretnames.js). Its default and value are NEVER read, and whether it has either is not tested: the
//      secret can sit in the default, a value row or both (12/21/26: all three Donor App Dev ones in value rows only,
//      the Donor App's sbrm_SecretId in both). A listed setting is one to move to Key Vault and retire, whatever it holds;
//   3. every flow that reads a setting from list 2 through a flow parameter (blank in the flow, so list 1 cannot see
//      it; the value arrives at run time).
// Exit 0 when all three are empty, 1 otherwise. Nothing is saved: the output is the answer.
// The flow definitions are read into memory to be scanned (as a plan does); no part of one is printed.

const { SECRET_NAME } = require('./secretnames');

const SECRET_TYPE = 100000005;
const PAGE_SIZE = 500;
const obj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function pages(dv, first) {
  const out = [];
  let p = first;
  while (p) {
    const page = dv.get(p, { pageSize: PAGE_SIZE });
    out.push(...((page && page.value) || []));
    const next = page && page['@odata.nextLink'];
    p = next ? '/' + String(next).split('/').slice(3).join('/') : null;
  }
  return out;
}

const parse = (cd) => {
  if (obj(cd)) return cd;
  try { return JSON.parse(cd); } catch { return null; }
};

// The schema names a flow's parameters are bound to (metadata.schemaName), lower case.
function boundSettings(cd) {
  const def = cd && cd.properties && obj(cd.properties.definition) ? cd.properties.definition : {};
  const params = obj(def.parameters) ? def.parameters : {};
  return Object.values(params).filter(obj).map((p) => (obj(p.metadata) ? String(p.metadata.schemaName || '') : '')).filter(Boolean).map((s) => s.toLowerCase());
}

function scan(dv) {
  const { flowSecrets } = require('./component');
  const settings = pages(dv, 'environmentvariabledefinitions?$select=environmentvariabledefinitionid,schemaname,displayname,type,ismanaged,statecode')
    .filter((d) => d.type !== SECRET_TYPE && (SECRET_NAME.test(String(d.schemaname || '')) || SECRET_NAME.test(String(d.displayname || ''))))
    .map((d) => ({ schemaname: String(d.schemaname), displayname: String(d.displayname || d.schemaname), managed: Boolean(d.ismanaged) }))
    .sort((a, b) => a.schemaname.localeCompare(b.schemaname));
  const plainNames = new Set(settings.map((s) => s.schemaname.toLowerCase()));

  const flows = [];
  const readers = [];
  const unreadable = [];
  for (const w of pages(dv, 'workflows?$select=workflowid,name,statecode,ismanaged,clientdata&$filter=category%20eq%205')) {
    const base = { id: String(w.workflowid).toLowerCase(), name: String(w.name || w.workflowid), on: w.statecode === 1, managed: Boolean(w.ismanaged) };
    // No definition at all is not "clean": it was not checked (Codex review 12/21, R1-6).
    const cd = w.clientdata === null || w.clientdata === undefined || w.clientdata === '' ? null : parse(w.clientdata);
    if (!obj(cd)) { unreadable.push(base); continue; }
    let sites;
    try { sites = flowSecrets(cd); } catch { unreadable.push(base); continue; } // could not be checked (final review)
    if (sites.length) flows.push({ ...base, sites });
    const reads = boundSettings(cd).filter((s) => plainNames.has(s));
    if (reads.length) readers.push({ ...base, settings: settings.filter((s) => reads.includes(s.schemaname.toLowerCase())).map((s) => s.schemaname) });
  }
  const order = (a, b) => (a.managed - b.managed) || a.name.localeCompare(b.name);
  flows.sort(order); readers.sort(order); unreadable.sort(order);
  // A reader always names a listed setting, so `settings` covers it.
  return { flows, settings, readers, unreadable, clean: !flows.length && !settings.length && !unreadable.length };
}

function report(r, appName) {
  const out = [`Plain-text secrets in the ${appName} (names only; no value is read out or stored):`];
  const onOff = (f) => `${f.on ? 'on' : 'off'}${f.managed ? ', managed' : ''}`;
  out.push('', `Flows holding a plain-text secret: ${r.flows.length}`);
  for (const f of r.flows) out.push(`  ${f.name} (${onOff(f)}) ${f.id}`, `    at ${f.sites.join(', ')}`);
  out.push('', `Settings that keep a secret as plain text (not type Secret, named like a credential): ${r.settings.length}`);
  for (const s of r.settings) out.push(`  ${s.schemaname} ('${s.displayname}')${s.managed ? ', managed' : ''}`);
  out.push('', `Flows that read one of those settings at run time: ${r.readers.length}`);
  for (const f of r.readers) out.push(`  ${f.name} (${onOff(f)}) ${f.id}: ${f.settings.join(', ')}`);
  if (r.unreadable.length) {
    out.push('', `Flows whose definition is not JSON, so they could not be checked: ${r.unreadable.length}`);
    for (const f of r.unreadable) out.push(`  ${f.name} (${onOff(f)}) ${f.id}`);
  }
  out.push('', r.clean ? 'Clean: nothing found.' : 'Not clean. Move each to a Secret setting in Key Vault, then retire the plain one.');
  return out.join('\n');
}

module.exports = { scan, report, boundSettings };
