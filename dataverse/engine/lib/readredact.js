'use strict';
// What `get` and `query` never save or print (1.11.58, the Key Vault card #6hhgrG96Mm4PpFRJ; design
// vault_move_toolkit\DESIGN_v2_fable.md s1.3). On 12/21/26 a session read a Donor App flow and an environment
// variable with an ordinary read and the live Force Rollup client secret was printed. A read here passes every
// answer through redactBody() before it is saved or printed:
//
//   - a flow definition (any object's `clientdata`) in which the flow secret scan finds a plain-text secret is
//     replaced WHOLE by a note naming where the secrets sit (never a value). A clean flow is left as read.
//     clientdata that is not JSON cannot be scanned, so it is not shown either.
//   - an environment variable's `defaultvalue`, and a value row's `value`, are not shown when the setting's
//     schema or display name marks a credential (lib/secretnames.js) and it is not of type Secret (a Secret
//     setting holds a Key Vault REFERENCE, which is not a secret). A row whose setting cannot be told is not
//     shown either: the names are read (never the value) for any definition the answer does not carry itself.
//
// Accepted residual: the answer is in memory before this runs (the Dataverse CLI fetched it); only what is
// saved and printed is protected. RetrieveEnvironmentVariableSecretValue is refused outright in lib/get.js.

const { SECRET_NAME } = require('./secretnames');

const SECRET_TYPE = 100000005;
const DEF_ID = 'environmentvariabledefinitionid';
const VAL_ID = 'environmentvariablevalueid';
const VAL_DEF = '_environmentvariabledefinitionid_value';
const LOOKUP_CHUNK = 25;

const obj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const lower = (v) => String(v || '').toLowerCase();

// Hide one column and every annotation that repeats it ("<col>@OData...FormattedValue", "<col>@label").
function hide(o, col, note) {
  o[col] = note;
  for (const k of Object.keys(o)) if (k.startsWith(`${col}@`)) delete o[k];
}

// A definition can be judged only with its type and BOTH names: a secret can be named by its display name alone
// (Codex review 12/21, R1-1).
const known = (d) => Boolean(d) && d.type !== undefined && d.schemaname !== undefined && d.displayname !== undefined;

// An enclosing definition judges a value row only when the row sits in its own expansion (not deeper, through another
// object) and does not name another owner (Codex review 12/21, R3-5, R4-1).
const ownedBy = (parent, v) => known(parent) && (!v[VAL_DEF] || lower(v[VAL_DEF]) === lower(parent[DEF_ID]));

// Every definition id the answer needs judged but does not carry the names of.
function wanted(v, out, parent = null, depth = 0) {
  if (depth > 40 || v === null || typeof v !== 'object') return;
  if (Array.isArray(v)) { v.forEach((x) => wanted(x, out, parent, depth + 1)); return; }
  const isDef = Object.prototype.hasOwnProperty.call(v, DEF_ID);
  if (isDef && Object.prototype.hasOwnProperty.call(v, 'defaultvalue') && !known(v)) out.add(lower(v[DEF_ID]));
  if (Object.prototype.hasOwnProperty.call(v, VAL_ID) && Object.prototype.hasOwnProperty.call(v, 'value') && !ownedBy(parent, v) && v[VAL_DEF]) out.add(lower(v[VAL_DEF]));
  for (const x of Object.values(v)) wanted(x, out, isDef ? v : null, depth + 1);
}

// Names and type only, never the default or a value.
function lookupDefs(dv, ids) {
  const found = new Map();
  const list = [...ids].filter((x) => /^[0-9a-f-]{36}$/.test(x));
  for (let i = 0; i < list.length; i += LOOKUP_CHUNK) {
    const part = list.slice(i, i + LOOKUP_CHUNK);
    const filter = part.map((x) => `${DEF_ID} eq ${x}`).join(' or ');
    const body = dv.get(`environmentvariabledefinitions?$select=${DEF_ID},schemaname,displayname,type&$filter=${encodeURIComponent(filter)}`);
    for (const r of (body && body.value) || []) found.set(lower(r[DEF_ID]), r);
  }
  return found;
}

const plainSecret = (d) => Boolean(d) && d.type !== SECRET_TYPE && (SECRET_NAME.test(String(d.schemaname || '')) || SECRET_NAME.test(String(d.displayname || '')));

// redactBody(dv, body) -> { body, hidden: [what was not shown, in words], unchecked }. `body` is changed in place;
// USE the returned body (it is replaced whole when the answer is one string or cannot be checked).
function redactBody(dv, body) {
  const { flowSecrets } = require('./component'); // late: component.js is large and get/query load early
  const need = new Set();
  wanted(body, need);
  const defs = need.size ? lookupDefs(dv, need) : new Map();
  const hidden = [];

  // The scan can throw on a clean flow (a stray % in a step's text): that is "could not be checked", hidden, never a
  // failed read (final review round, 12/21). false = could not be checked.
  const scan = (cd) => { try { return flowSecrets(cd); } catch { return false; } };
  // The secret sites of a string that parses as a flow definition ([] = clean, false = could not be checked), else null.
  const flowStringSites = (x) => {
    if (typeof x !== 'string' || !/^\s*\{/.test(x)) return null;
    let cd2;
    try { cd2 = JSON.parse(x); } catch { return null; }
    if (!obj(cd2) || !obj(cd2.properties) || !obj(cd2.properties.definition)) return null;
    return scan(cd2);
  };
  const UNCHECKED = '(not shown: this flow definition could not be checked for plain-text secrets)';
  const note = (sites) => (sites === false ? UNCHECKED : `(not shown: this flow holds a plain-text secret at ${sites.join(', ')})`);
  const flagged = (sites) => sites === false || (Array.isArray(sites) && sites.length > 0);

  let tooDeep = false;
  const walk = (v, parent, depth) => {
    if (v === null || typeof v !== 'object') return;
    if (depth > 40) { tooDeep = true; return; }
    if (Array.isArray(v)) {
      // A bare string in an array is judged too (R3-3).
      v.forEach((x, i) => {
        const sites2 = flowStringSites(x);
        if (flagged(sites2)) {
          v[i] = note(sites2);
          hidden.push(sites2 === false ? 'a flow definition in a list (could not be checked)' : 'a flow definition in a list (it holds a plain-text secret)');
        } else walk(x, parent, depth + 1);
      });
      return;
    }
    const isDef = Object.prototype.hasOwnProperty.call(v, DEF_ID);
    // A label is printed, so it is only ever a short plain name or an id (a key named "name" can hold anything; R4-4).
    const plain = (x) => (typeof x === 'string' && x.length <= 100 && !/[{}"\[\]\r\n]/.test(x) ? x : null);
    const label = plain(v.name) || plain(v.schemaname) || plain(v.workflowid) || plain(v[DEF_ID]) || plain(v[VAL_ID]) || 'a row';

    if (v.clientdata !== undefined && v.clientdata !== null) {
      let cd = v.clientdata;
      let sites = null;
      // A cloud flow's definition is JSON. Text that does not START like JSON (a business rule's XML) is not one and
      // is left as read; text that starts like JSON but does not parse (cut off) could be one, so it is not shown.
      const looksJson = typeof cd !== 'string' || /^\s*[[{]/.test(cd);
      if (typeof cd === 'string') { try { cd = JSON.parse(cd); } catch { cd = undefined; } }
      if (cd !== undefined && obj(cd)) sites = scan(cd);
      if (sites === false) sites = null;
      else if (!looksJson) sites = [];
      if (sites === null) {
        hide(v, 'clientdata', '(not shown: this definition could not be checked for secrets)');
        hidden.push(`the definition of ${label} (could not be checked)`);
      } else if (sites.length) {
        hide(v, 'clientdata', `(not shown: this flow holds a plain-text secret at ${sites.join(', ')})`);
        hidden.push(`the definition of ${label} (it holds a plain-text secret)`);
      }
    }

    // A flow definition under ANY other key (an alias, a linked table's column) is judged by what it is, not by its
    // name (Codex review 12/21, R2-3; parsed, never matched as text, so an escaped key is caught too, R3-2).
    for (const [k, x] of Object.entries(v)) {
      if (k === 'clientdata') continue;
      const sites2 = flowStringSites(x);
      if (flagged(sites2)) {
        hide(v, k, note(sites2));
        hidden.push(`the definition in ${k} of ${label} (${sites2 === false ? 'could not be checked' : 'it holds a plain-text secret'})`);
      }
    }

    if (isDef && Object.prototype.hasOwnProperty.call(v, 'defaultvalue') && v.defaultvalue !== null) {
      const d = known(v) ? v : defs.get(lower(v[DEF_ID]));
      if (!known(d) || plainSecret(d)) {
        hide(v, 'defaultvalue', '(not shown: this setting holds a secret as plain text)');
        hidden.push(`the default of ${d && d.schemaname ? d.schemaname : label}`);
      }
    }

    if (Object.prototype.hasOwnProperty.call(v, VAL_ID) && Object.prototype.hasOwnProperty.call(v, 'value') && v.value !== null) {
      const d = ownedBy(parent, v) ? parent : defs.get(lower(v[VAL_DEF]));
      if (!known(d) || plainSecret(d)) {
        hide(v, 'value', known(d) ? '(not shown: this setting holds a secret as plain text)' : `(not shown: select ${VAL_DEF} so the setting can be checked)`);
        hidden.push(`the value of ${d && d.schemaname ? d.schemaname : label}`);
      }
    }

    for (const x of Object.values(v)) walk(x, isDef ? v : null, depth + 1);
  };
  // Fail closed (Codex review 12/21, R4-5/6): an answer nested past the walk's reach is not saved at all, and an answer
  // that is itself one string is judged like any other.
  const rootSites = flowStringSites(body);
  if (flagged(rootSites)) return { body: note(rootSites), hidden: ['the flow definition'], unchecked: false };
  walk(body, null, 0);
  if (tooDeep) return { body: '(not shown: the answer is nested too deeply to be checked for plain-text secrets)', hidden: ['the whole answer (nested too deeply to check)'], unchecked: true };
  return { body, hidden, unchecked: false };
}

module.exports = { redactBody, SECRET_TYPE };
