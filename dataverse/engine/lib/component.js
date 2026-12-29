'use strict';
// App components (DESIGN.md §10b, §10e; rulings §10j, §10k, 10/7/26): a view (savedqueries), a form
// (systemforms), a sitemap (sitemaps), a Power Automate cloud flow (workflows, category 5) or, from 11/6/26, the
// content of an existing text web resource (webresourceset: a form script; update only, admin for content). Ported from
// `the earlier Python component tool` (definition_job, new_flow_job), which proved each write live
// 9/24-9/29. The engine keeps its one rule: COMPUTE the effect from live reads, show it, re-check it at
// apply, verify it, log it.
//
//   plan   reads the live component; refuses a managed one; refuses unless it still hashes to the
//          `snapshot_hash` the job was built from (a restore point is only true if nothing moved since,
//          the earlier Python component tool); computes a readable diff by section; for a form checks every field
//          exists on its table; for a flow prints who it RUNS AS, from the connection references it names.
//          Reads only.
//   apply  re-checks the live hash, the level and the severity, shows the pop-up, then ONE write: a PATCH
//          with If-Match (update, on, off, own), a POST into the named solution (create) or a DELETE
//          (admin). Views, forms and sitemaps are then published (only that table or sitemap,
//          never PublishAllXml). The definition is read back and parse-compared; a flow's trigger
//          subscription is checked when the flow is on.
//   log    the entry carries the full definition before AND after (DESIGN.md §10e: the log IS the restore
//          point), refused at plan if it would not fit one Write Log row.
//
// Who a flow runs as (DESIGN.md §10b, the security point): a cloud flow acts through the connections its
// connection references name, and the platform lets anyone who can write the row EDIT a flow running on
// SBRM App Admin's connections (verified 9/29, a live finding). So every flow pop-up prints "Runs as",
// and a definition that ADDS or SWAPS a connection reference, or changes the trigger of a flow that is on,
// takes admin (ruled 10/7). Turning a flow on is gated by the platform itself: only the connection owner
// may (403 ConnectionAuthorizationFailed), and the engine says so in plain words.

const crypto = require('crypto');
const { whoAmI, accessFor, PlanRefused } = require('./resolve');
const { resolveAccess, serviceAccounts, flowWriters, isDevCopy, teamRolesOf, flowWriterRoles, flowWriterRoleProblem, roleLabel, TOOLKIT_SETS } = require('./access');
const { ApplyRefused } = require('./apply');
const { canonical, planTooOld, STALE_TEXT, spendPlanFile } = require('./store');
const { entryText } = require('./log');
const { DataverseError, isTimeout, unanswered, lostText, notKnown, notKnownText, writtenUnseen } = require('./cli');
const { repeatedKeys, repeatedText } = require('./jsonkeys');
const { GUID } = require('./contract');
const { atLeast } = require('./levels');
const severity = require('./severity');
const { unprovenPhrase } = require('./proven');
const { readLabelDrafts } = require('./schema');

const CONTRACT = 'sbrm-dv-job/1';
const MAX_ENTRY = 1000000; // characters of the logged entry; sbrm_entry holds 1,048,576 (DESIGN.md §10e)
// Room the plan's size probe keeps for what only apply adds to the entry: row notes, the outcome's words, a read-back
// failure's text (C2 review 11/30 round 4 F2: a probe at 999,950 became a 1,000,652 entry and was trimmed).
const ENTRY_HEADROOM = 8000;
// Caps for apply's own words, used ONLY when the entry does not fit one Write Log row (round 5 F1; build-out review
// F8/F14). They are a first step, not a proof: the outcome is printed twice in an entry and JSON quoting can double
// it, so the entry is MEASURED after every step (applyComponent, "the entry fits"). A text is cut from the MIDDLE
// (build-out review F5/F8): an outcome's last words say what to do next ("it is NOT KNOWN whether the live trigger
// changed", whose name the flow carries), so the head and the tail are both kept.
const NOTE_CAP = 600;
const NOTES_MAX = 6;
const OUTCOME_CAP = 2000;
const capText = (s, n) => {
  if (typeof s !== 'string' || s.length <= n) return s;
  const mark = ' ... (cut to fit the log row) ... ';
  const keep = Math.max(0, n - mark.length);
  const head = Math.ceil(keep * 0.55);
  return `${s.slice(0, head)}${mark}${s.slice(s.length - (keep - head))}`;
};
function capNotes(notes) {
  const list = (Array.isArray(notes) ? notes : []).map((x) => capText(String(x), NOTE_CAP));
  return list.length > NOTES_MAX ? [...list.slice(0, NOTES_MAX - 1), `${list.length - NOTES_MAX + 1} more notes cut to fit the log row`] : list;
}
const MAX_AGE_MS = 24 * 3600 * 1000;
const HASH = /^[0-9a-f]{64}$/;
const SOLUTION_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/; // same rule as lib/write.js
const IDENT = /^[a-z_][a-z0-9_]*$/;

// One entry per component set. `fields` are what a snapshot covers and what the log keeps in full.
// `nameMax` (1.11.30): the set can be RENAMED by a component update (`definition.name`), up to the name column's
// length (read live 11/9/26: workflow 100, savedquery 200, systemform 100, all IsValidForUpdate). The name stays OUT
// of `fields`, so the restore-point hash, and every snapshot and log entry made before 1.11.30, are unchanged.
const SETS = {
  workflows: {
    noun: 'flow', id: 'workflowid', name: 'name', fields: ['clientdata', 'description'], xml: {}, json: 'clientdata', nameMax: 100,
    select: 'workflowid,name,ismanaged,category,statecode,statuscode,_ownerid_value,description,clientdata',
    sections: ['name', 'trigger', 'concurrency', 'actions', 'notes', 'connections', 'description', 'other'],
  },
  savedqueries: {
    noun: 'view', id: 'savedqueryid', name: 'name', fields: ['fetchxml', 'layoutxml', 'description'], xml: { fetchxml: 'fetch', layoutxml: 'grid' }, nameMax: 200,
    table: 'returnedtypecode', select: 'savedqueryid,name,ismanaged,statecode,returnedtypecode,querytype,description,fetchxml,layoutxml',
    sections: ['name', 'columns', 'filters', 'sort', 'description', 'other'],
  },
  systemforms: {
    noun: 'form', id: 'formid', name: 'name', fields: ['formxml', 'description'], xml: { formxml: 'form' }, nameMax: 100,
    table: 'objecttypecode', select: 'formid,name,ismanaged,objecttypecode,type,description,formxml',
    sections: ['name', 'tabs', 'sections', 'fields', 'events', 'description', 'other'],
  },
  sitemaps: {
    noun: 'sitemap', id: 'sitemapid', name: 'sitemapname', fields: ['sitemapxml'], xml: { sitemapxml: 'SiteMap' },
    select: 'sitemapid,sitemapname,sitemapnameunique,ismanaged,sitemapxml',
    sections: ['areas', 'groups', 'subareas', 'other'],
  },
  // A web resource (task #6hwP6PqfgwVp7gWr, Dylan 11/5/26: "add script support to the toolkit"): the CONTENT of an
  // existing text web resource (a form's JavaScript, HTML, CSS, XML), held by Dataverse as base64. Read live 11/6/26 in
  // the Sober Living app (sbrm_/Transaction/Form.js): canonical base64 of the file's bytes, CRLF kept, and
  // RetrieveUnpublishedMultiple answers for this set. `create` since 1.11.40 (Dylan 11/18/26: "let's put the feature in
  // the toolkit now"): a NEW text web resource in a named unmanaged SBRM solution, admin, its type and display name as
  // create fields (CREATE_EXTRAS below). A web resource is still never deleted here: that is the maker portal's.
  webresourceset: {
    noun: 'web resource', id: 'webresourceid', name: 'name', fields: ['content', 'description'], xml: {}, b64: 'content',
    // Publishing a web resource publishes its whole unpublished layer, so a draft of the display name counts too (read
    // live 11/6: RetrieveUnpublishedMultiple returns displayname, IsValidForUpdate true; 1.11.28 review F2).
    draft_also: ['displayname'],
    select: 'webresourceid,name,displayname,ismanaged,webresourcetype,description,content',
    sections: ['content', 'description'],
  },
};
const MODES = ['update', 'create', 'on', 'off', 'own', 'delete'];
const FLOW_ONLY = new Set(['on', 'off', 'own']);
// THE FLOW WRITER (11/23/26, flow_writer/PLAN.md T3; CONTRACT.md §3, §8): `"act_as": "flow_writer"` on a flow job
// sends its ONE write with the "SBRM Toolkit Flow Writer" app's own token (lib/flowwriter.js), because Power Automate
// lets only the owner of a flow's connections save or turn on such a flow (R-1324, 11/16), and those connections
// (SBRM App Admin's) are shared with the app. Admin only; cloud flows only (category 5); this slice: update, on and off
// of an existing flow (create and own are later). The connection owner must be ONE listed service account (a Write
// Access row with level "service"; actAsTarget, kept from the 11/19 slice), and the app must be the environment's ONE
// listed flow writer (a row with level "flowwriter" naming its client id). Who both are comes from live reads at plan,
// at apply and again after the approval, never from the job. Plan, re-checks, read-back and the Write Log row stay on
// the person's own sign-in. The 11/19 value "connection_owner" (Dataverse's on-behalf-of header) is retired: Power
// Automate judged the signed-in token, not the header's user (F-1572), so a job still carrying it is refused.
const ACT_AS = 'flow_writer';
const ACT_AS_RETIRED = 'connection_owner';
const ACT_AS_MODES = new Set(['update', 'on', 'off']);
const ACT_AS_LATER = new Set(['create', 'own']);
const VIA = { via: 'flowwriter' };
// webresourcetype values whose content is text the engine can show and compare (1 HTML, 2 CSS, 3 JavaScript, 4 XML).
// Images, Silverlight, XSL, ICO, SVG and RESX are changed in the maker portal.
const TEXT_WEB_RESOURCE = { 1: 'HTML', 2: 'CSS', 3: 'JavaScript', 4: 'XML' };
// A NEW web resource (1.11.40). Its name is its address in the app (WebResources/<name>), so it carries SBRM's publisher
// prefix and only the characters Dataverse allows in one (letters, numbers, periods, underscores, single forward
// slashes), and it ends in the extension of its type, so a page is never stored as a script or the reverse.
const WR_NEW_NAME = /^sbrm_[A-Za-z0-9_.]*(?:\/[A-Za-z0-9_.]+)*$/;
const wrNameOk = (name) => typeof name === 'string' && WR_NEW_NAME.test(name) && !name.includes('..') && name.length <= 200;
const wrExtOk = (name, type) => {
  const ext = (/\.([A-Za-z0-9_]+)$/.exec(typeof name === 'string' ? name : '') || [])[1];
  return Boolean(ext && WR_EXTENSIONS[type] && WR_EXTENSIONS[type].includes(ext.toLowerCase()));
};
const WR_EXTENSIONS = { 1: ['html', 'htm'], 2: ['css'], 3: ['js'], 4: ['xml'] };
const WR_DISPLAY_MAX = 200;
// The fields a create may carry beyond the definition, by set. validateComponentJob lets a job name them; apply
// refuses a plan file that names any other (planShapeProblems).
const CREATE_EXTRAS = { savedqueries: ['returnedtypecode', 'querytype'], systemforms: ['objecttypecode', 'type'], webresourceset: ['webresourcetype', 'displayname'] };
// Trigger messages (the earlier Python component tool MESSAGES).
const MESSAGES = { 1: 'create', 2: 'delete', 3: 'update', 4: 'create or update', 5: 'create or delete', 6: 'update or delete', 7: 'any change' };
// Step types that must carry a note when added (the app developer, 9/25/26; the earlier Python component tool check_notes).
const NOTE_TYPES = new Set(['If', 'OpenApiConnection', 'Scope', 'Terminate', 'Query']);

const TOP_KEYS = new Set(['contract', 'kind', 'env', 'component', 'mode', 'definition', 'owner', 'snapshot_hash',
  'solution', 'proven_in', 'publish', 'source', 'reason', 'intent', 'act_as']);

const obj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const blank = (v) => v === null || v === undefined || v === '';

// ---------- XML (no dependencies) ----------
//
// Enough of XML for Dataverse's fetchxml, layoutxml, formxml and sitemapxml: elements, attributes in either
// quote, the five named entities and numeric ones, comments, CDATA, processing instructions. A definition
// that does not parse is refused, never repaired.

function decode(s) {
  return s.replace(/&(#x[0-9a-f]+|#[0-9]+|lt|gt|amp|quot|apos);/gi, (m, e) => {
    const k = e.toLowerCase();
    if (k === 'lt') return '<';
    if (k === 'gt') return '>';
    if (k === 'amp') return '&';
    if (k === 'quot') return '"';
    if (k === 'apos') return "'";
    return String.fromCodePoint(k[1] === 'x' ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10));
  });
}

function parseXml(src) {
  const s = String(src);
  const doc = { n: '#doc', a: {}, c: [] };
  const stack = [doc];
  const top = () => stack[stack.length - 1];
  const fail = (m, at) => { throw new Error(`not valid XML: ${m} (at character ${at})`); };
  let i = 0;
  while (i < s.length) {
    if (s[i] !== '<') {
      const e = s.indexOf('<', i);
      const end = e < 0 ? s.length : e;
      const t = decode(s.slice(i, end)).trim();
      if (t) {
        if (stack.length === 1) fail('text outside the root element', i);
        top().c.push(t);
      }
      i = end;
      continue;
    }
    if (s.startsWith('<!--', i)) { const e = s.indexOf('-->', i + 4); if (e < 0) fail('unclosed comment', i); i = e + 3; continue; }
    if (s.startsWith('<![CDATA[', i)) {
      const e = s.indexOf(']]>', i);
      if (e < 0) fail('unclosed CDATA', i);
      const t = s.slice(i + 9, e).trim();
      if (t) top().c.push(t);
      i = e + 3;
      continue;
    }
    if (s.startsWith('<?', i)) { const e = s.indexOf('?>', i); if (e < 0) fail('unclosed declaration', i); i = e + 2; continue; }
    if (s.startsWith('<!', i)) { const e = s.indexOf('>', i); if (e < 0) fail('unclosed declaration', i); i = e + 1; continue; }
    if (s.startsWith('</', i)) {
      const e = s.indexOf('>', i);
      if (e < 0) fail('unclosed end tag', i);
      const name = s.slice(i + 2, e).trim();
      const el = stack.pop();
      if (!el || el.n !== name || stack.length === 0) fail(`</${name}> does not close <${el ? el.n : '?'}>`, i);
      i = e + 1;
      continue;
    }
    let j = i + 1;
    while (j < s.length && !/[\s/>]/.test(s[j])) j += 1;
    const el = { n: s.slice(i + 1, j), a: {}, c: [] };
    if (!el.n) fail('an element with no name', i);
    let closed = false;
    for (;;) {
      while (j < s.length && /\s/.test(s[j])) j += 1;
      if (j >= s.length) fail(`unclosed <${el.n}>`, i);
      if (s[j] === '/' && s[j + 1] === '>') { closed = true; j += 2; break; }
      if (s[j] === '>') { j += 1; break; }
      let k = j;
      while (k < s.length && !/[\s=/>]/.test(s[k])) k += 1;
      const an = s.slice(j, k);
      while (k < s.length && /\s/.test(s[k])) k += 1;
      if (!an || s[k] !== '=') fail(`attribute "${an}" on <${el.n}> has no value`, j);
      k += 1;
      while (k < s.length && /\s/.test(s[k])) k += 1;
      const q = s[k];
      if (q !== '"' && q !== "'") fail(`attribute "${an}" on <${el.n}> is not quoted`, k);
      const e = s.indexOf(q, k + 1);
      if (e < 0) fail(`attribute "${an}" on <${el.n}> is not closed`, k);
      if (has(el.a, an)) fail(`attribute "${an}" twice on <${el.n}>`, j);
      el.a[an] = decode(s.slice(k + 1, e));
      j = e + 1;
    }
    if (stack.length === 1 && doc.c.length) fail('a second root element', i);
    top().c.push(el);
    if (!closed) stack.push(el);
    i = j;
  }
  if (stack.length !== 1) fail(`<${top().n}> is never closed`, s.length);
  if (doc.c.length !== 1 || typeof doc.c[0] === 'string') fail('no root element', 0);
  return doc.c[0];
}

// Every element named `name` under `node` (itself included), document order.
function els(node, name, out = []) {
  if (!node || typeof node === 'string') return out;
  if (node.n === name) out.push(node);
  for (const c of node.c) els(c, name, out);
  return out;
}

function kids(node, name) {
  return (node && node.c ? node.c : []).filter((c) => typeof c !== 'string' && c.n === name);
}

function labelOf(node) {
  const l = els(kids(node, 'labels')[0], 'label')[0] || els(kids(node, 'Titles')[0], 'Title')[0];
  return l ? (l.a.description || l.a.Title || null) : null;
}

// The tree with the listed parts masked out, for the "anything else changed" residual of a section diff.
// drop: element names removed wherever they are; dropAttrs: { element: [attrs] }; dropKids: { parent: [names] };
// dropIf(el): an element a named section already explains (a removed field's cell, an added page), removed with
// its subtree; dropEmpty: element names removed when that left them with no children (a row whose only cell
// went). So the residual reports only what no section explains: a field MOVED still shows, a field removed
// does not show twice.
function mask(node, { drop = [], dropAttrs = {}, dropKids = {}, dropIf = () => false, dropEmpty = [] }) {
  const walk = (n) => {
    if (typeof n === 'string') return n;
    const a = { ...n.a };
    for (const x of dropAttrs[n.n] || []) delete a[x];
    const gone = new Set(dropKids[n.n] || []);
    const c = n.c.filter((k) => typeof k === 'string' || (!drop.includes(k.n) && !gone.has(k.n) && !dropIf(k))).map(walk).filter((k) => k !== null);
    if (dropEmpty.includes(n.n) && n.c.length && !c.length) return null;
    return { n: n.n, a, c };
  };
  return walk(node) || { n: node.n, a: {}, c: [] };
}

// Does this element (or anything under it) bind one of these fields?
function bindsAny(el, fields) {
  if (!fields.size || typeof el === 'string') return false;
  if (el.a.datafieldname && fields.has(el.a.datafieldname)) return true;
  return el.c.some((k) => bindsAny(k, fields));
}

// ---------- definitions, snapshot, hash ----------

// A definition field as compared and hashed: clientdata as parsed JSON, XML as its parsed tree (attribute
// order, quote style, entity spelling and whitespace between tags do not count), text as text, blank as null.
// In clientdata a null-valued key counts as absent: Dataverse drops it on save (live 10/8, `templateName:
// null` read back absent), so both are the same stored flow. A null inside an array is a value and stays.
function dropNullKeys(x) {
  if (Array.isArray(x)) return x.map(dropNullKeys);
  if (!x || typeof x !== 'object') return x;
  return Object.fromEntries(Object.entries(x).filter(([, v]) => v !== null).map(([k, v]) => [k, dropNullKeys(v)]));
}

// Web resource content: base64 of the file's bytes. The text (a string) when the bytes are valid UTF-8, else
// { base64: canonical } (an object, so no text can ever equal it: 1.11.28 review F5); either way two encodings of the
// same bytes compare equal and any byte (a line ending, a BOM) differs.
function b64Text(v) {
  const bytes = Buffer.from(String(v), 'base64');
  try {
    return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes), bytes };
  } catch {
    return { text: null, bytes };
  }
}

function normField(set, field, v) {
  if (blank(v)) return null;
  if (field === SETS[set].b64) {
    const t = b64Text(v);
    return t.text === null ? { base64: t.bytes.toString('base64') } : t.text;
  }
  if (field === SETS[set].json) return dropNullKeys(typeof v === 'string' ? JSON.parse(v) : v);
  if (has(SETS[set].xml, field)) return parseXml(v);
  return String(v);
}

function normDef(set, def) {
  return Object.fromEntries(SETS[set].fields.map((f) => [f, normField(set, f, def[f])]));
}

function hashDef(set, id, def) {
  return crypto.createHash('sha256').update(canonical({ set, id: String(id || '').toLowerCase(), definition: normDef(set, def) })).digest('hex');
}

// The restore-point hash Claude builds a change from (DESIGN.md §10e). From one live read of the component
// (`<set>(<id>)?$select=<every field in SETS[set].fields>,<id column>`):
//   sha256( canonical({ set, id: lowercase id, definition: { field: normalized value } }) )
// over SETS[set].fields only (flows: clientdata + description; views: fetchxml + layoutxml + description;
// forms: formxml + description; sitemaps: sitemapxml; web resources: content (decoded) + description);
// canonical = lib/store.js sorted-key JSON;
// normalized = normField. So two reads of an unchanged component always hash the same, and any change to a
// field, an attribute value or an element does not.
function snapshot(set, row) {
  if (!has(SETS, set)) throw new Error(`"${set}" is not a component set: ${Object.keys(SETS).join(', ')}`);
  const spec = SETS[set];
  const id = String(row[spec.id] || row.id || '').toLowerCase();
  const definition = Object.fromEntries(spec.fields.map((f) => [f, blank(row[f]) ? null : row[f]]));
  return { hash: hashDef(set, id, definition), id, name: row[spec.name] === undefined ? null : row[spec.name], definition };
}

// The same, read live (READS ONLY).
function readSnapshot(dv, set, id) {
  const spec = SETS[set];
  return snapshot(set, dv.get(`${set}(${id})?$select=${spec.id},${spec.name},${spec.fields.join(',')}`));
}

function sameDef(set, a, b, fields = SETS[set].fields) {
  return fields.every((f) => canonical(normField(set, f, a[f])) === canonical(normField(set, f, b[f])));
}

// ---------- flow pieces ----------

function flowDef(cd) {
  const p = (cd && cd.properties) || {};
  return { def: p.definition || {}, refs: p.connectionReferences || {} };
}

// Every action however deeply nested, with where it sits (the earlier Python component tool _walk, plus the parent path,
// so an action MOVED into a scope counts as changed: a move changes when it runs).
function eachAction(actions, parent, fn) {
  if (!obj(actions)) return;
  for (const [name, a] of Object.entries(actions)) {
    if (!obj(a)) continue;
    fn(name, parent, a);
    eachAction(a.actions, `${parent}${name}/`, fn);
    if (obj(a.else)) eachAction(a.else.actions, `${parent}${name}/else/`, fn);
    if (obj(a.cases)) for (const [cn, c] of Object.entries(a.cases)) if (obj(c)) eachAction(c.actions, `${parent}${name}/${cn}/`, fn);
    if (obj(a.default)) eachAction(a.default.actions, `${parent}${name}/default/`, fn);
  }
}
function walkActions(actions, parent = '', out = new Map()) {
  eachAction(actions, parent, (name, at, a) => out.set(name, { parent: at, a }));
  return out;
}

// Pool #LphwwVvwHMxgxvc8: a step name used twice (one in each branch of a Condition) would show as ONE step in the plan,
// since walkActions keys steps by name. Power Automate needs each step name once in a flow, so it is refused at plan,
// naming every place it sits.
function duplicateSteps(actions) {
  const at = new Map();
  eachAction(actions, '', (name, parent) => at.set(name, [...(at.get(name) || []), parent]));
  return [...at].filter(([, places]) => places.length > 1).map(([name, places]) =>
    `step name "${name}" is used ${places.length} times (${places.map((p) => (p ? `inside ${p.slice(0, -1)}` : 'at the top level')).join('; ')}); each step needs its own name in a flow, so rename all but one`);
}

// What an action DOES, without its children, its order (runAfter, compared apart) or its note.
function actionCore(a) {
  const core = {};
  for (const [k, v] of Object.entries(a)) {
    if (['actions', 'runAfter', 'description'].includes(k)) continue;
    if (k === 'else' && obj(v)) { const { actions: _x, ...rest } = v; core.else = rest; continue; } // eslint-disable-line no-unused-vars
    if (k === 'default' && obj(v)) { const { actions: _x, ...rest } = v; core.default = rest; continue; } // eslint-disable-line no-unused-vars
    if (k === 'cases' && obj(v)) {
      core.cases = Object.fromEntries(Object.entries(v).map(([cn, c]) => [cn, obj(c) ? Object.fromEntries(Object.entries(c).filter(([ck]) => ck !== 'actions')) : c]));
      continue;
    }
    core[k] = v;
  }
  return core;
}

function triggerCore(t) {
  return Object.fromEntries(Object.entries(t || {}).filter(([k]) => !['description', 'runtimeConfiguration'].includes(k)));
}

function triggerInfo(name, t) {
  const p = ((t && t.inputs) || {}).parameters || {};
  const conditions = ((t && t.conditions) || []).map((c) => c.expression);
  if (has(p, 'subscriptionRequest/entityname')) {
    const m = p['subscriptionRequest/message'];
    return {
      name, dataverse: true, table: p['subscriptionRequest/entityname'], message: MESSAGES[m] || String(m),
      filter: p['subscriptionRequest/filteringattributes'] || null, conditions,
    };
  }
  return { name, dataverse: false, type: [t && t.type, t && t.kind].filter(Boolean).join('/') || 'unknown', conditions };
}

function triggerText(info) {
  if (!info) return 'none';
  const conds = info.conditions.length ? `, ${info.conditions.length} condition${info.conditions.length === 1 ? '' : 's'}` : '';
  if (!info.dataverse) return `${info.type}${conds}`;
  return `on ${info.message} of ${info.table}, filter ${info.filter || 'none (any column)'}${conds}`;
}

function concurrencyOf(t) {
  return ((t && t.runtimeConfiguration) || {}).concurrency || null;
}

function concText(c) {
  return c ? Object.entries(c).map(([k, v]) => `${k} ${v}`).join(', ') : 'none';
}

// The connection references a definition names: key -> { logical, api, source, entry }.
function flowConnections(cd) {
  const out = {};
  for (const [k, r] of Object.entries(flowDef(cd).refs)) {
    out[k] = {
      logical: obj(r) && obj(r.connection) ? r.connection.connectionReferenceLogicalName || null : null,
      api: obj(r) && obj(r.api) ? r.api.name || null : null,
      source: obj(r) ? r.runtimeSource || null : null,
      entry: canonical(r),
    };
  }
  return out;
}

// a live finding (9/25/26): trigger concurrency cannot be removed once saved; the platform refuses any
// definition that drops it. So a PATCH (a change or a revert) carries the live concurrency forward into a
// trigger of the same name (or the only trigger, when both have one) that lacks it. Returns the carried value.
function carryConcurrency(oldCd, newCd) {
  const ot = flowDef(oldCd).def.triggers || {};
  const nt = flowDef(newCd).def.triggers || {};
  const on = Object.keys(ot);
  const nn = Object.keys(nt);
  let carried = null;
  for (const name of nn) {
    const from = has(ot, name) ? ot[name] : (on.length === 1 && nn.length === 1 ? ot[on[0]] : null);
    const c = concurrencyOf(from);
    if (c && !concurrencyOf(nt[name])) {
      nt[name].runtimeConfiguration = { ...(nt[name].runtimeConfiguration || {}), concurrency: c };
      carried = c;
    }
  }
  return carried;
}

// ---------- what a change can DO (blind review round 3, 10/7) ----------

// Plain-text secrets in a flow definition. A live Donor App Dev flow keeps an app secret as the default value
// of a String parameter (an environment variable that is not of type Secret), read 10/7 by name and shape
// only. A job on such a flow would copy it into the plan file, the pop-up's detail and the Write Log, which
// every writer can read, so the engine refuses it before anything is stored. Returns WHERE (never a value).
// The credential names live in lib/secretnames.js since 1.11.58 (shared with the setting rule), unchanged.
const { SECRET_NAME, AUTH_SECRET_KEY, SECRET_HEADER, SECRET_QUERY } = require('./secretnames');

// A value typed into the definition, as opposed to one the flow computes: an expression (@...) or a string
// interpolating one (@{...}) is not a literal.
function isLiteral(v) {
  if (typeof v === 'string') {
    const s = v.trim();
    return s !== '' && !s.startsWith('@') && !s.includes('@{');
  }
  return v !== null && v !== undefined && typeof v !== 'object';
}

// Credential-carrying names in a query string ("a=1&sig=xyz"), literal values only.
function queryKeys(s) {
  const q2 = String(s).includes('?') ? String(s).slice(String(s).indexOf('?') + 1) : String(s);
  return q2.split(/[&;]/).map((kv) => kv.split('=')).filter(([k, v]) => k && v !== undefined && SECRET_QUERY.test(decodeURIComponent(k.trim())) && isLiteral(decodeURIComponent(v)))
    .map(([k]) => k.trim());
}

// A body, any shape: an object's secret-named keys with literal values, a JSON string parsed, a form body scanned.
function bodySecrets(v, path, out, depth = 0) {
  if (depth > 12 || v === null || v === undefined) return;
  if (typeof v === 'string') {
    const s = v.trim();
    if (/^[[{]/.test(s)) { try { bodySecrets(JSON.parse(s), path, out, depth + 1); return; } catch { /* not JSON */ } }
    if (/[^=\s]+=[^&]/.test(s)) for (const k of queryKeys(s)) out.push(`${path} ${k}`);
    return;
  }
  if (Array.isArray(v)) { v.forEach((x) => bodySecrets(x, path, out, depth + 1)); return; }
  if (typeof v !== 'object') return;
  for (const [k, x] of Object.entries(v)) {
    if (SECRET_NAME.test(k) && isLiteral(x)) out.push(`${path} ${k}`);
    else bodySecrets(x, path, out, depth + 1);
  }
}

// Every place in one step's or trigger's inputs where a typed-in credential can sit.
function inputSecrets(label, inputs, out) {
  if (!obj(inputs)) return;
  const at = (what) => out.push(`${label} (its ${what})`);
  if (obj(inputs.authentication)) for (const [k, v] of Object.entries(inputs.authentication)) if (AUTH_SECRET_KEY.test(k) && isLiteral(v)) at(`authentication ${k}`);
  if (obj(inputs.headers)) for (const [k, v] of Object.entries(inputs.headers)) if (SECRET_HEADER.test(k) && isLiteral(v)) at(`${k} header`);
  if (typeof inputs.uri === 'string' && inputs.uri.includes('?')) for (const k of queryKeys(inputs.uri)) at(`URI query ${k}`);
  if (obj(inputs.queries)) for (const [k, v] of Object.entries(inputs.queries)) if ((SECRET_QUERY.test(k) || SECRET_NAME.test(k)) && isLiteral(v)) at(`query ${k}`);
  if (inputs.body !== undefined) { const b = []; bodySecrets(inputs.body, 'body', b); for (const x of b) at(x); }
  // Connector parameters (OpenApiConnection): a parameter whose own name (after any "item/" path) looks secret.
  if (obj(inputs.parameters)) {
    for (const [k, v] of Object.entries(inputs.parameters)) {
      const leaf = k.split('/').pop();
      if (SECRET_NAME.test(leaf) && isLiteral(v)) at(`parameter ${k}`);
      else if (obj(v) || Array.isArray(v)) { const b = []; bodySecrets(v, `parameter ${k}`, b); for (const x of b) at(x); }
    }
  }
}

function hasValue(v) {
  if (v === null || v === undefined) return false;
  if (typeof v === 'string') return v.trim() !== '';
  if (Array.isArray(v)) return v.length > 0;
  if (typeof v === 'object') return Object.keys(v).length > 0;
  return true;
}

function flowSecrets(cd) {
  const out = [];
  if (!obj(cd)) return out;
  const { def } = flowDef(cd);
  for (const [k, p] of Object.entries(obj(def.parameters) ? def.parameters : {})) {
    const secureType = obj(p) && /^secure/i.test(String(p.type || ''));
    if ((SECRET_NAME.test(k) || secureType) && obj(p) && hasValue(p.defaultValue)) out.push(`parameter "${k}"`);
  }
  // Round 4: EVERY step and every trigger, not only Http steps (a connector step or a webhook trigger can carry
  // a key in a header, a query string, a body or a parameter too). This is the one gate for disk as well: the
  // snapshot CLI refuses a flow this finds anything in.
  for (const [n, x] of walkActions(def.actions)) inputSecrets(`step "${n}"`, x.a.inputs, out);
  for (const [n, t] of Object.entries(obj(def.triggers) ? def.triggers : {})) if (obj(t)) inputSecrets(`trigger "${n}"`, t.inputs, out);
  return [...new Set(out)];
}

// Where plain-text secrets sit in either of two flow definitions ({clientdata}), names only.
function secretsIn(...defs) {
  const out = [];
  for (const d of defs) {
    if (!d || blank(d.clientdata)) continue;
    let cd;
    try { cd = typeof d.clientdata === 'string' ? JSON.parse(d.clientdata) : d.clientdata; } catch { continue; }
    out.push(...flowSecrets(cd));
  }
  return [...new Set(out)];
}

function secretRefusal(where) {
  return `the flow holds a secret in plain text (${where.join(', ')}); move it to a Secret environment variable first. Nothing was logged.`;
}

// The inputs of a step that decide what it can reach (shown in the pop-up; compared for proven_in). Never a
// secret value: authentication shows its TYPE only, and secrets are refused before this is ever printed.
function actionFacts(a) {
  const i = obj(a.inputs) ? a.inputs : {};
  const host = obj(i.host) ? i.host : {};
  const p = obj(i.parameters) ? i.parameters : {};
  let uriHost = null;
  if (typeof i.uri === 'string') {
    const u = i.uri.trim();
    if (u.startsWith('@') || u.includes('@{')) uriHost = '(an expression)';
    else { try { uriHost = new URL(u).host; } catch { uriHost = '(not a URL)'; } }
  }
  // The connection: a connection reference key (OpenApiConnection: host.connectionName) or, in older
  // ApiConnection steps, host.connection.name = "@parameters('$connections')['<key>']['connectionId']" (round 4).
  // A connection named any other way cannot be matched to who owns it.
  let connection = host.connectionName || null;
  let unresolved = false;
  if (!connection && obj(host.connection)) {
    const m = /parameters\('\$connections'\)\['([^']+)'\]/.exec(String(host.connection.name || ''));
    if (m) connection = m[1];
    else unresolved = true;
  }
  return {
    type: a.type || '?',
    kind: a.kind || null,
    method: typeof i.method === 'string' ? i.method.toUpperCase() : null,
    host: uriHost,
    entity: p.entityName === undefined ? null : String(p.entityName),
    operation: host.operationId || null,
    child: host.workflowReferenceName || null,
    auth: obj(i.authentication) ? String(i.authentication.type || 'set') : null,
    connection,
    connection_unresolved: unresolved,
  };
}

function actionText(name, f) {
  const parts = [];
  if (f.method || f.host) parts.push([f.method, f.host].filter(Boolean).join(' '));
  if (f.entity) parts.push(`table ${f.entity}`);
  if (f.operation) parts.push(`operation ${f.operation}`);
  if (f.child) parts.push(`child flow ${f.child}`);
  if (f.auth) parts.push(`auth ${f.auth}`);
  if (f.connection) parts.push(`via ${f.connection}`);
  return `${name} [${f.type}]${parts.length ? `: ${parts.join(', ')}` : ''}`;
}

// Why a step takes admin even with no connection reference change (blind review round 3): it runs another
// flow, calls out over HTTP, picks its table or operation at run time, or acts through a connection that
// belongs to someone other than the person approving. runsAs: runsAs(...) of the definition; me: systemuserid.
// Connector operations that send a raw HTTP request through the connection's own sign-in (SharePoint "Send an
// HTTP request to SharePoint", Office 365 "Send an HTTP request", "HTTP with Microsoft Entra ID"): as strong as
// an Http step, with someone's credentials attached (round 4).
const HTTP_OPERATION = /HttpRequest|InvokeHttp|SendHttp/i;

// Whose connection a step or trigger acts through: someone else's, or one that cannot be matched to a
// connection reference at all, is an admin's.
function connectionPower(label, f, runsAsList, me) {
  if (f.connection_unresolved) return [`${label} uses a connection the engine cannot match to a connection reference`];
  if (!f.connection) return [];
  const ref = (runsAsList || []).find((r) => r.key === f.connection);
  if (!ref) return [`${label} uses a connection (${f.connection}) the definition's connection references do not name`];
  if (!ref.invoker && !ref.missing && me && ref.owner_id !== String(me).toLowerCase()) return [`${label} acts through ${ref.display || ref.key}, as ${ref.owner}`];
  return [];
}

function stepPower(name, f, runsAsList, me) {
  const why = [];
  if (f.type === 'Workflow') why.push(`step ${name} runs another flow (child flow ${f.child || 'unknown'})`);
  if (/^http/i.test(f.type)) why.push(`step ${name} calls ${[f.method, f.host].filter(Boolean).join(' ') || 'out'} directly over HTTP`);
  if (f.operation && HTTP_OPERATION.test(f.operation)) why.push(`step ${name} sends a raw HTTP request through its connection (operation ${f.operation})`);
  if ((f.entity && /@|concat/i.test(f.entity)) || (f.operation && /@/.test(f.operation))) why.push(`step ${name} picks its table or operation at run time`);
  why.push(...connectionPower(`step ${name}`, f, runsAsList, me));
  return why;
}

// Triggers (round 4): one that takes HTTP requests from outside ("When an HTTP request is received": a Request
// trigger of any kind but the in-platform ones, Button for manual and child flows, PowerApp(V2), Skills), one
// that registers a webhook with an outside service, and one listening through someone else's connection.
const INTERNAL_REQUEST_KINDS = new Set(['button', 'powerapp', 'powerappv2', 'skills']);
function triggerPower(name, f, runsAsList, me) {
  const why = [];
  if (f.type === 'Request' && !INTERNAL_REQUEST_KINDS.has(String(f.kind || '').toLowerCase())) why.push(`trigger ${name} takes HTTP requests from outside (anyone holding its URL can start the flow)`);
  if (f.type === 'HttpWebhook') why.push(`trigger ${name} registers a webhook with an outside service`);
  why.push(...connectionPower(`trigger ${name}`, f, runsAsList, me));
  return why;
}

function allEls(node, out = []) {
  if (!node || typeof node === 'string') return out;
  out.push(node);
  for (const c of node.c) allEls(c, out);
  return out;
}

function textOf(node, name) {
  const el = els(node, name)[0];
  return el ? el.c.filter((c) => typeof c === 'string').join('').trim() || null : null;
}

// Script hooks in a view's layout: a web resource or JavaScript function on a column (imageproviderwebresource,
// imageproviderfunctionname). The designer writes an EMPTY "$webresource:" on plain columns (read live 10/7),
// which is not a hook.
function viewHooks(layoutxml) {
  if (blank(layoutxml)) return [];
  const out = [];
  for (const el of allEls(parseXml(layoutxml))) {
    for (const [k, v] of Object.entries(el.a)) {
      if (!/webresource|functionname/i.test(k)) continue;
      const s = String(v || '').trim();
      if (s && !/^\$webresource:\s*$/i.test(s)) out.push(`column ${el.a.name || el.n}: ${k} ${s}`);
    }
  }
  return out.sort();
}

// Form controls that run or show something from outside the form: a web resource, an iframe, a custom (PCF)
// control that is not Microsoft's own (MscrmControls.*), or any control carrying a URL, even when it also
// binds a field; plus the form's script libraries and event handlers. [{ label, sig }]: sig changes whenever
// the control does, so an edited one counts as changed.
const WEB_RESOURCE_CONTROL = '{9fdf5f91-88b1-47f4-ad53-c11efc01a01d}';
const IFRAME_CONTROL = '{fd2a7985-3187-444e-908d-6624b21f69c0}';
function formHooks(formxml) {
  if (blank(formxml)) return [];
  const x = parseXml(formxml);
  const custom = new Map();
  for (const d of els(x, 'controlDescription')) {
    for (const cc of els(d, 'customControl')) {
      if (cc.a.name && !/^MscrmControls\./i.test(cc.a.name)) custom.set(d.a.forControl, [...(custom.get(d.a.forControl) || []), cc.a.name]);
    }
  }
  const out = [];
  for (const c of els(x, 'control')) {
    const cls = String(c.a.classid || '').toLowerCase();
    const url = textOf(c, 'Url') || allEls(c).flatMap((e) => e.c.filter((t) => typeof t === 'string' && /^https?:\/\//i.test(t.trim()))).map((t) => t.trim())[0] || null;
    const kinds = [];
    if (cls === WEB_RESOURCE_CONTROL) kinds.push('web resource');
    if (cls === IFRAME_CONTROL) kinds.push('iframe');
    if (!kinds.length && url) kinds.push('URL');
    const cc = custom.get(c.a.id) || [];
    if (cc.length) kinds.push('custom control');
    if (!kinds.length) continue;
    const what = [url, textOf(c, 'WebResourceId'), ...cc].filter(Boolean).join(', ');
    const label = `control ${c.a.id} (${kinds.join(', ')}${what ? `: ${what}` : ''})`;
    out.push({ label, sig: `${label}|${canonical(c)}|${canonical(cc)}` });
  }
  for (const lib of els(x, 'Library')) out.push({ label: `script library ${lib.a.name}`, sig: `lib|${canonical(lib)}` });
  for (const ev of els(x, 'event')) {
    for (const h of els(ev, 'Handler')) {
      const label = `on ${ev.a.name}${ev.a.attribute ? ` of ${ev.a.attribute}` : ''}: ${h.a.libraryName}.${h.a.functionName}`;
      out.push({ label, sig: `handler|${label}|${canonical(h)}` });
    }
  }
  return out;
}

// A sitemap page that opens a URL or a web resource instead of a table.
function sitemapHooks(xml) {
  if (blank(xml)) return [];
  return els(parseXml(xml), 'SubArea').filter((s) => s.a.Url).map((s) => ({ label: `page ${s.a.Id} opens ${s.a.Url}`, sig: canonical(s.a) }));
}

// What in a view, form or sitemap change needs admin: script hooks, web resources, iframes, custom controls and
// URLs that are ADDED or CHANGED (a removed one runs nothing). { why: [...], lines: [...] }.
function markupPower(set, before, after) {
  const why = [];
  const lines = [];
  if (set === 'savedqueries') {
    const added = listDiff(viewHooks((before || {}).layoutxml), viewHooks((after || {}).layoutxml)).added;
    for (const h of added) { why.push(`a view ${h} runs a script`); lines.push(`Script hook added or changed: ${h}`); }
  } else if (set === 'systemforms' || set === 'sitemaps') {
    const fn = set === 'systemforms' ? formHooks : sitemapHooks;
    const field = set === 'systemforms' ? 'formxml' : 'sitemapxml';
    const old = new Set(fn((before || {})[field]).map((h) => h.sig));
    for (const h of fn((after || {})[field]).filter((x) => !old.has(x.sig))) {
      why.push(`it adds or changes ${h.label}`);
      lines.push(`Added or changed: ${h.label}`);
    }
  }
  return { why, lines };
}

// What a view or form change takes away or moves that needs no more access than any other edit, but that nobody should miss: a
// script, web resource or page taken off, who sees a form, its buttons. For the Donor App Dev window only (lib/window.js asks).
function markupSensitive(set, before, after) {
  const [a, b] = [before || {}, after || {}];
  if (set === 'savedqueries') return listDiff(viewHooks(a.layoutxml), viewHooks(b.layoutxml)).removed.map((h) => `takes a script off (${h})`);
  if (set !== 'systemforms') return [];
  const kept = new Set(formHooks(b.formxml).map((h) => h.sig));
  const out = formHooks(a.formxml).filter((h) => !kept.has(h.sig)).map((h) => `takes off or changes a script or page (${h.label})`);
  const parts = (xml, re) => (blank(xml) ? '[]' : canonical(allEls(parseXml(xml)).filter((e) => re.test(e.n))));
  if (parts(a.formxml, /^displayconditions$/i) !== parts(b.formxml, /^displayconditions$/i)) out.push('changes who sees the form');
  if (parts(a.formxml, /^ribbon/i) !== parts(b.formxml, /^ribbon/i)) out.push('changes the form\'s buttons');
  return out;
}

// ---------- section diffs (pure) ----------
//
// Each returns { sections: [names, in SETS[set].sections order], lines: [plain summary lines], detail: [...] }.
// The list is complete by construction: whatever no named section covers lands in "other", so nothing that
// changes is ever reported as unchanged.

function listDiff(a, b) {
  const sa = new Set(a);
  const sb = new Set(b);
  return { added: b.filter((x) => !sa.has(x)), removed: a.filter((x) => !sb.has(x)) };
}

function names(list, n = 8) {
  return list.length > n ? `${list.slice(0, n).join(', ')} and ${list.length - n} more` : list.join(', ');
}

function clipLine(s, n = 160) {
  s = String(s).replace(/\s+/g, ' ');
  return s.length > n ? `${s.slice(0, n)}...` : s;
}

// A readable middle of two texts: common lines trimmed from both ends, the rest shown -/+ (clipped).
function textDiff(a, b, max = 40) {
  const la = String(a || '').split('\n');
  const lb = String(b || '').split('\n');
  let s = 0;
  while (s < la.length && s < lb.length && la[s] === lb[s]) s += 1;
  let e = 0;
  while (e < la.length - s && e < lb.length - s && la[la.length - 1 - e] === lb[lb.length - 1 - e]) e += 1;
  const out = [];
  const minus = la.slice(s, la.length - e);
  const plus = lb.slice(s, lb.length - e);
  for (const l of minus.slice(0, max)) out.push(`- ${clipLine(l, 200)}`);
  if (minus.length > max) out.push(`- ... ${minus.length - max} more line(s)`);
  for (const l of plus.slice(0, max)) out.push(`+ ${clipLine(l, 200)}`);
  if (plus.length > max) out.push(`+ ... ${plus.length - max} more line(s)`);
  return out;
}

function prettyXml(v) {
  return blank(v) ? '' : String(v).replace(/>\s*</g, '>\n<');
}

function order(set, found) {
  return SETS[set].sections.filter((s) => found.has(s));
}

function diffFlow(oldCd, newCd, { oldDescription = null, newDescription = null } = {}) {
  const found = new Set();
  const lines = [];
  const detail = [];
  const o = flowDef(oldCd);
  const n = flowDef(newCd);
  const ot = o.def.triggers || {};
  const nt = n.def.triggers || {};
  const tnames = [...new Set([...Object.keys(ot), ...Object.keys(nt)])].sort();
  const before = tnames.filter((t) => has(ot, t)).map((t) => triggerText(triggerInfo(t, ot[t]))).join('; ');
  const after = tnames.filter((t) => has(nt, t)).map((t) => triggerText(triggerInfo(t, nt[t]))).join('; ');
  const trigChanged = tnames.some((t) => !has(ot, t) || !has(nt, t) || canonical(triggerCore(ot[t])) !== canonical(triggerCore(nt[t])));
  if (trigChanged) {
    found.add('trigger');
    lines.push(`Trigger CHANGED: ${before || 'none'} -> ${after || 'none'}`);
    for (const t of tnames) detail.push(...textDiff(JSON.stringify(triggerCore(ot[t]), null, 1), JSON.stringify(triggerCore(nt[t]), null, 1)).map((l) => `  trigger ${t} ${l}`));
  } else {
    lines.push(`Trigger unchanged: ${after || 'none'}`);
  }
  const concBefore = tnames.map((t) => concurrencyOf(ot[t])).find(Boolean) || null;
  const concAfter = tnames.map((t) => concurrencyOf(nt[t])).find(Boolean) || null;
  if (tnames.some((t) => canonical((ot[t] || {}).runtimeConfiguration || null) !== canonical((nt[t] || {}).runtimeConfiguration || null))) {
    found.add('concurrency');
    lines.push(`Trigger settings CHANGED: concurrency ${concText(concBefore)} -> ${concText(concAfter)}`);
  }
  const concurrencyAdded = tnames.some((t) => !concurrencyOf(ot[t]) && concurrencyOf(nt[t]));

  const oa = walkActions(o.def.actions);
  const na = walkActions(n.def.actions);
  const { added, removed } = listDiff([...oa.keys()], [...na.keys()]);
  const changed = [];
  const moved = [];
  for (const k of [...na.keys()].filter((x) => oa.has(x))) {
    const x = oa.get(k);
    const y = na.get(k);
    if (canonical(actionCore(x.a)) !== canonical(actionCore(y.a))) changed.push(k);
    else if (x.parent !== y.parent || canonical(x.a.runAfter || null) !== canonical(y.a.runAfter || null)) moved.push(k);
  }
  const touched = changed.length + moved.length + added.length + removed.length;
  if (touched) {
    found.add('actions');
    const parts = [];
    if (changed.length) parts.push(`${changed.length} changed (${names(changed)})`);
    if (moved.length) parts.push(`${moved.length} moved or re-ordered (${names(moved)})`);
    if (added.length) parts.push(`${added.length} added (${names(added)})`);
    if (removed.length) parts.push(`${removed.length} removed (${names(removed)})`);
    lines.push(`Actions: ${oa.size} -> ${na.size}; ${parts.join(', ')}`);
    // What each added or changed step reaches (blind review round 3): method, host, table, operation, child
    // flow, authentication type, connection. Never a secret value.
    const steps = [...added.map((k) => ['+', k]), ...changed.map((k) => ['~', k])];
    for (const [mark, k] of steps.slice(0, 12)) lines.push(`  ${mark} ${actionText(k, actionFacts(na.get(k).a))}`);
    if (steps.length > 12) lines.push(`  ... and ${steps.length - 12} more step(s) (see the detail)`);
    for (const k of changed) {
      detail.push(`  CHANGED ${k}`);
      detail.push(...textDiff(JSON.stringify(actionCore(oa.get(k).a), null, 1), JSON.stringify(actionCore(na.get(k).a), null, 1), 20).map((l) => `      ${l}`));
    }
    for (const k of moved) detail.push(`  MOVED   ${k}: ${oa.get(k).parent || '(top)'} -> ${na.get(k).parent || '(top)'}`);
    for (const k of added) {
      const a = na.get(k).a;
      const op = obj(a.inputs) && obj(a.inputs.host) ? a.inputs.host.operationId : null;
      detail.push(`  ADDED   ${k} [${a.type || '?'}${op ? `/${op}` : ''}] ${clipLine(a.description || '', 90)}`);
    }
    for (const k of removed) detail.push(`  REMOVED ${k}`);
  } else {
    lines.push(`Actions unchanged (${na.size})`);
  }

  const notes = [];
  for (const t of tnames) if (has(ot, t) && has(nt, t) && (ot[t].description || null) !== (nt[t].description || null)) notes.push(`trigger ${t}`);
  for (const k of [...na.keys()].filter((x) => oa.has(x))) if ((oa.get(k).a.description || null) !== (na.get(k).a.description || null)) notes.push(k);
  if (notes.length) {
    found.add('notes');
    lines.push(`Notes changed on: ${names(notes)}`);
  }

  const oc = flowConnections(oldCd);
  const nc = flowConnections(newCd);
  const conn = { added: [], swapped: [], removed: [] };
  for (const [k, r] of Object.entries(nc)) {
    if (!has(oc, k)) conn.added.push(`${k} (${r.logical || r.source || '?'})`);
    else if (oc[k].entry !== r.entry) conn.swapped.push(`${k} (${oc[k].logical || oc[k].source || '?'} -> ${r.logical || r.source || '?'})`);
  }
  for (const k of Object.keys(oc)) if (!has(nc, k)) conn.removed.push(`${k} (${oc[k].logical || '?'})`);
  if (conn.added.length || conn.swapped.length || conn.removed.length) {
    found.add('connections');
    const parts = [];
    if (conn.added.length) parts.push(`added ${names(conn.added)}`);
    if (conn.swapped.length) parts.push(`swapped ${names(conn.swapped)}`);
    if (conn.removed.length) parts.push(`removed ${names(conn.removed)}`);
    lines.push(`Connection references CHANGED: ${parts.join('; ')}`);
  } else {
    lines.push('Connection references unchanged');
  }

  if ((oldDescription || null) !== (newDescription || null)) {
    found.add('description');
    lines.push(`Description: ${clipLine(oldDescription || '(blank)', 70)} -> ${clipLine(newDescription || '(blank)', 70)}`);
  }

  // The residual: everything in clientdata outside triggers, actions and connection references.
  const rest = (cd) => {
    const c = JSON.parse(JSON.stringify(cd || {}));
    if (obj(c.properties)) {
      delete c.properties.connectionReferences;
      if (obj(c.properties.definition)) { delete c.properties.definition.triggers; delete c.properties.definition.actions; }
    }
    return canonical(c);
  };
  if (rest(oldCd) !== rest(newCd)) {
    found.add('other');
    lines.push('Other parts of the definition changed (parameters, outputs or settings; see the detail)');
    // Shown, not summarised (blind review round 3): these parts are not reviewed step by step. Secrets were
    // refused before any diff is made, so nothing printed here is one.
    const restObj = (cd) => JSON.parse(rest(cd));
    detail.push(...textDiff(JSON.stringify(restObj(oldCd), null, 1), JSON.stringify(restObj(newCd), null, 1), 30).map((l) => `  other ${l}`));
  }
  // What each section's change IS, for "was this the same change in the dev copy?" (proven_in, blind review
  // 10/7). Never the raw clientdata: connection reference logical names and ids differ by environment, so a
  // connection change is compared by its keys, and actions by name and type.
  // A step's name, type and the inputs that decide what it reaches (round 3: not name and type alone).
  const typeOf = (m, k) => `${k}:${m.get(k).a.type || '?'}:${canonical(actionFacts(m.get(k).a))}`;
  const filt = (s) => String(s || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean).sort().join(',');
  const shape = {
    trigger: canonical(tnames.filter((t) => has(nt, t)).map((t) => ({ ...triggerInfo(t, nt[t]), filter: filt(triggerInfo(t, nt[t]).filter) }))),
    concurrency: canonical(tnames.map((t) => (nt[t] || {}).runtimeConfiguration || null)),
    actions: canonical({ added: added.map((k) => typeOf(na, k)).sort(), removed: [...removed].sort(), changed: changed.map((k) => typeOf(na, k)).sort(), moved: [...moved].sort() }),
    notes: canonical([...notes].sort()),
    connections: canonical({ added: Object.keys(nc).filter((k) => !has(oc, k)).sort(), swapped: Object.keys(nc).filter((k) => has(oc, k) && oc[k].entry !== nc[k].entry).sort(), removed: Object.keys(oc).filter((k) => !has(nc, k)).sort() }),
    description: newDescription || null,
    other: rest(newCd),
  };
  return {
    sections: order('workflows', found), lines, detail, connections: conn, trigger_changed: trigChanged, concurrency_added: concurrencyAdded, shape,
    steps: [...added, ...changed].map((k) => ({ name: k, facts: actionFacts(na.get(k).a) })),
    // Triggers added or changed (round 4: judged by what they can reach, like steps).
    trigger_steps: tnames.filter((t) => has(nt, t) && (!has(ot, t) || canonical(triggerCore(ot[t])) !== canonical(triggerCore(nt[t]))))
      .map((t) => ({ name: t, facts: actionFacts(nt[t]) })),
  };
}

function viewParts(fetchxml, layoutxml) {
  const f = blank(fetchxml) ? null : parseXml(fetchxml);
  const l = blank(layoutxml) ? null : parseXml(layoutxml);
  const attrs = [];
  if (f) {
    const walk = (node, prefix) => {
      for (const c of node.c) {
        if (typeof c === 'string') continue;
        if (c.n === 'attribute') attrs.push(`${prefix}${c.a.name}`);
        else if (c.n === 'link-entity') walk(c, `${c.a.alias || c.a.name}.`);
        else if (c.n === 'entity') walk(c, '');
      }
    };
    walk(f, '');
  }
  // The WHOLE cell, every attribute (round 3: a script hook such as imageproviderfunctionname sits on the cell,
  // so name and width alone let one be added unseen).
  const cells = l ? els(l, 'cell').map((c) => ({ name: c.a.name, attrs: c.a, kids: c.c })) : [];
  const conds = f ? els(f, 'condition').map((c) => `${c.a.entityname ? `${c.a.entityname}.` : ''}${c.a.attribute} ${c.a.operator}${has(c.a, 'value') ? ` ${c.a.value}` : ''}`) : [];
  // Filters = every filter element plus the shape of every join (a join narrows the rows as much as a filter).
  const filters = f ? canonical([...els(f, 'filter'), ...els(f, 'link-entity').map((x) => ({ n: 'link-entity', a: x.a, c: kids(x, 'filter') }))]) : null;
  const sort = f ? els(f, 'order').map((o) => `${o.a.alias ? `${o.a.alias}.` : ''}${o.a.attribute}${o.a.descending === 'true' ? ' descending' : ''}`) : [];
  const residual = canonical([
    f ? mask(f, { drop: ['attribute', 'filter', 'order'], dropAttrs: { 'link-entity': ['name', 'from', 'to', 'alias', 'link-type', 'visible'] } }) : null,
    l ? mask(l, { drop: ['cell'] }) : null,
  ]);
  return { attrs, cells, conds, filters, sort, residual };
}

function diffView(oldDef, newDef) {
  const found = new Set();
  const lines = [];
  const detail = [];
  const a = viewParts(oldDef.fetchxml, oldDef.layoutxml);
  const b = viewParts(newDef.fetchxml, newDef.layoutxml);
  const ca = a.cells.map((c) => c.name);
  const cb = b.cells.map((c) => c.name);
  const cd = listDiff(ca, cb);
  const fd = listDiff(a.attrs, b.attrs);
  if (canonical(a.cells) !== canonical(b.cells) || canonical(a.attrs) !== canonical(b.attrs)) {
    found.add('columns');
    const parts = [];
    if (cd.added.length) parts.push(`added ${names(cd.added)}`);
    if (cd.removed.length) parts.push(`${cd.removed.length} column${cd.removed.length === 1 ? ' leaves' : 's leave'} the view (${names(cd.removed)})`);
    if (!cd.added.length && !cd.removed.length) parts.push(canonical(ca) !== canonical(cb) ? 'order changed' : 'column settings (width, icon or script) or fetched columns changed');
    lines.push(`Columns: ${parts.join('; ')}`);
    if (fd.added.length || fd.removed.length) detail.push(`  fetched columns: +${fd.added.join(', ') || 'none'} / -${fd.removed.join(', ') || 'none'}`);
    detail.push(`  shown before: ${ca.join(', ') || 'none'}`, `  shown after:  ${cb.join(', ') || 'none'}`);
  } else {
    lines.push(`Columns unchanged (${cb.length})`);
  }
  if (a.filters !== b.filters) {
    found.add('filters');
    const d = listDiff(a.conds, b.conds);
    lines.push(`Filters CHANGED: ${d.added.length ? `adds ${names(d.added, 4)}` : ''}${d.added.length && d.removed.length ? '; ' : ''}${d.removed.length ? `drops ${names(d.removed, 4)}` : ''}${!d.added.length && !d.removed.length ? 'grouping or joins changed' : ''}`);
    detail.push(`  filters before: ${a.conds.join('; ') || 'none'}`, `  filters after:  ${b.conds.join('; ') || 'none'}`);
  } else {
    lines.push('Filters unchanged');
  }
  if (canonical(a.sort) !== canonical(b.sort)) {
    found.add('sort');
    lines.push(`Sort: ${a.sort.join(', ') || 'none'} -> ${b.sort.join(', ') || 'none'}`);
  }
  if ((oldDef.description || null) !== (newDef.description || null)) {
    found.add('description');
    lines.push(`Description: ${clipLine(oldDef.description || '(blank)', 70)} -> ${clipLine(newDef.description || '(blank)', 70)}`);
  }
  if (a.residual !== b.residual) {
    found.add('other');
    lines.push('Other view settings changed (see the detail)');
    detail.push(...textDiff(prettyXml(oldDef.fetchxml), prettyXml(newDef.fetchxml), 20).map((l) => `  fetchxml ${l}`));
    detail.push(...textDiff(prettyXml(oldDef.layoutxml), prettyXml(newDef.layoutxml), 20).map((l) => `  layoutxml ${l}`));
  }
  return { sections: order('savedqueries', found), lines, detail };
}

// Every field a form names (controls, hidden data fields, header and footer): what the publish needs to exist.
function formFields(formxml) {
  const x = parseXml(formxml);
  const out = [];
  const walk = (n) => {
    if (typeof n === 'string') return;
    if (has(n.a, 'datafieldname') && n.a.datafieldname) out.push(n.a.datafieldname);
    n.c.forEach(walk);
  };
  walk(x);
  return [...new Set(out)];
}

// ignore = what the named sections already explain on THIS side: { fields, tabs, sections } (Sets).
function formParts(formxml, ignore = { fields: new Set(), tabs: new Set(), sections: new Set() }) {
  const x = parseXml(formxml);
  const tabs = els(x, 'tab').map((t) => ({ name: t.a.name || t.a.id, label: labelOf(t) }));
  const sections = els(x, 'section').map((s) => ({ name: s.a.name || s.a.id, label: labelOf(s) }));
  const events = canonical([...els(x, 'events'), ...els(x, 'formLibraries')]);
  const residual = canonical(mask(x, {
    drop: ['events', 'formLibraries'],
    dropAttrs: { tab: ['name', 'id'], section: ['name', 'id'], control: ['datafieldname'], data: ['datafieldname'] },
    dropKids: { tab: ['labels'], section: ['labels'] },
    dropIf: (el) => (el.n === 'tab' && ignore.tabs.has(el.a.name || el.a.id)) || (el.n === 'section' && ignore.sections.has(el.a.name || el.a.id))
      || ((el.n === 'cell' || el.n === 'data') && bindsAny(el, ignore.fields)),
    dropEmpty: ['row', 'rows', 'hiddencontrols'],
  }));
  return { tabs, sections, fields: formFields(formxml), events, residual };
}

function namedDiff(kind, a, b, found, section, lines) {
  const an = a.map((t) => t.name);
  const bn = b.map((t) => t.name);
  const d = listDiff(an, bn);
  const relabel = b.filter((t) => a.some((o) => o.name === t.name && o.label !== t.label)).map((t) => `${t.name} (${a.find((o) => o.name === t.name).label || 'no label'} -> ${t.label || 'no label'})`);
  if (d.added.length || d.removed.length || relabel.length || canonical(an) !== canonical(bn)) {
    found.add(section);
    const parts = [];
    if (d.added.length) parts.push(`added ${names(d.added)}`);
    if (d.removed.length) parts.push(`removed ${names(d.removed)}`);
    if (relabel.length) parts.push(`relabelled ${names(relabel, 4)}`);
    if (!parts.length) parts.push('order changed');
    lines.push(`${kind}: ${parts.join('; ')}`);
  }
}

function diffForm(oldDef, newDef) {
  const found = new Set();
  const lines = [];
  const detail = [];
  const a = formParts(oldDef.formxml);
  const b = formParts(newDef.formxml);
  namedDiff('Tabs', a.tabs, b.tabs, found, 'tabs', lines);
  namedDiff('Sections', a.sections, b.sections, found, 'sections', lines);
  const fd = listDiff(a.fields, b.fields);
  if (fd.added.length || fd.removed.length) {
    found.add('fields');
    if (fd.added.length) lines.push(`Fields added to the form: ${names(fd.added)}`);
    // DESIGN.md §10c: removing fields is develop, but the pop-up says what stops ("3 fields leave the form").
    if (fd.removed.length) lines.push(`${fd.removed.length} field${fd.removed.length === 1 ? ' leaves' : 's leave'} the form: ${names(fd.removed)}`);
  } else {
    lines.push(`Fields unchanged (${b.fields.length})`);
  }
  if (a.events !== b.events) {
    found.add('events');
    lines.push('Form scripts or event handlers CHANGED');
  }
  if ((oldDef.description || null) !== (newDef.description || null)) {
    found.add('description');
    lines.push(`Description: ${clipLine(oldDef.description || '(blank)', 70)} -> ${clipLine(newDef.description || '(blank)', 70)}`);
  }
  const tabsD = listDiff(a.tabs.map((t) => t.name), b.tabs.map((t) => t.name));
  const secD = listDiff(a.sections.map((t) => t.name), b.sections.map((t) => t.name));
  const ra = formParts(oldDef.formxml, { fields: new Set(fd.removed), tabs: new Set(tabsD.removed), sections: new Set(secD.removed) }).residual;
  const rb = formParts(newDef.formxml, { fields: new Set(fd.added), tabs: new Set(tabsD.added), sections: new Set(secD.added) }).residual;
  if (ra !== rb) {
    found.add('other');
    lines.push('Layout or other form settings changed (see the detail)');
  }
  if (found.size) detail.push(...textDiff(prettyXml(oldDef.formxml), prettyXml(newDef.formxml), 30).map((l) => `  formxml ${l}`));
  return { sections: order('systemforms', found), lines, detail };
}

// ignore = Ids of areas, groups and pages the named sections already explain on THIS side.
function sitemapParts(xml, ignore = new Set()) {
  const x = parseXml(xml);
  const sig = (n, extra) => ({ name: n.a.Id, label: [labelOf(n), extra ? extra(n) : null].filter(Boolean).join(' / ') || null });
  return {
    areas: els(x, 'Area').map((n) => sig(n)),
    groups: els(x, 'Group').map((n) => sig(n)),
    subareas: els(x, 'SubArea').map((n) => sig(n, (s) => s.a.Entity || s.a.Url || null)),
    residual: canonical(mask(x, {
      dropAttrs: { Area: ['Id'], Group: ['Id'], SubArea: ['Id', 'Entity', 'Url'] },
      dropKids: { Area: ['Titles'], Group: ['Titles'], SubArea: ['Titles'] },
      dropIf: (el) => ['Area', 'Group', 'SubArea'].includes(el.n) && ignore.has(el.a.Id),
    })),
  };
}

function diffSitemap(oldDef, newDef) {
  const found = new Set();
  const lines = [];
  const a = sitemapParts(oldDef.sitemapxml);
  const b = sitemapParts(newDef.sitemapxml);
  namedDiff('Areas', a.areas, b.areas, found, 'areas', lines);
  namedDiff('Groups', a.groups, b.groups, found, 'groups', lines);
  namedDiff('Pages (subareas)', a.subareas, b.subareas, found, 'subareas', lines);
  const ids = (p) => [...p.areas, ...p.groups, ...p.subareas].map((x) => x.name);
  const d = listDiff(ids(a), ids(b));
  if (sitemapParts(oldDef.sitemapxml, new Set(d.removed)).residual !== sitemapParts(newDef.sitemapxml, new Set(d.added)).residual) {
    found.add('other');
    lines.push('Other navigation settings changed (icons, order or options; see the detail)');
  }
  const detail = found.size ? textDiff(prettyXml(oldDef.sitemapxml), prettyXml(newDef.sitemapxml), 30).map((l) => `  sitemapxml ${l}`) : [];
  return { sections: order('sitemaps', found), lines, detail };
}

// A line diff that keeps indentation (code reads by it; textDiff collapses whitespace): the longest common
// subsequence of lines, so separate edits in one file show as separate hunks. Past ~4M cells (two files of
// ~2,000 lines) it falls back to trimming the common head and tail. [{ t: '-'|'+', line, at }], `at` = the line
// number in the NEW text where the hunk sits.
const LCS_CELLS = 4000000;
function lineDiff(a, b) {
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s += 1;
  let e = 0;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e += 1;
  const A = a.slice(s, a.length - e);
  const B = b.slice(s, b.length - e);
  const out = [];
  if ((A.length + 1) * (B.length + 1) > LCS_CELLS) {
    for (const line of A) out.push({ t: '-', line, at: s + 1 });
    for (const line of B) out.push({ t: '+', line, at: s + 1 });
    return out;
  }
  const W = B.length + 1;
  const L = new Uint32Array((A.length + 1) * W);
  for (let i = A.length - 1; i >= 0; i -= 1) {
    for (let j = B.length - 1; j >= 0; j -= 1) {
      L[i * W + j] = A[i] === B[j] ? L[(i + 1) * W + j + 1] + 1 : Math.max(L[(i + 1) * W + j], L[i * W + j + 1]);
    }
  }
  let i = 0;
  let j = 0;
  while (i < A.length || j < B.length) {
    if (i < A.length && j < B.length && A[i] === B[j]) { i += 1; j += 1; }
    else if (i < A.length && (j >= B.length || L[(i + 1) * W + j] >= L[i * W + j + 1])) { out.push({ t: '-', line: A[i], at: s + j + 1 }); i += 1; }
    else { out.push({ t: '+', line: B[j], at: s + j + 1 }); j += 1; }
  }
  return out;
}

// The lines of a text, line endings apart (the eol style is reported once, on its own).
function textLines(t) {
  const lines = t.split(/\r?\n/);
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

function eolOf(t) {
  const crlf = (t.match(/\r\n/g) || []).length;
  const lf = (t.match(/\n/g) || []).length - crlf;
  if (!crlf && !lf) return 'none';
  if (crlf && lf) return 'mixed';
  return crlf ? 'CRLF' : 'LF';
}

const WR_DETAIL_MAX = 200;
function diffWebResource(oldDef, newDef) {
  const found = new Set();
  const lines = [];
  const detail = [];
  const o = blank(oldDef.content) ? { text: '', bytes: Buffer.alloc(0) } : b64Text(oldDef.content);
  const n = blank(newDef.content) ? { text: '', bytes: Buffer.alloc(0) } : b64Text(newDef.content);
  if (!o.bytes.equals(n.bytes)) {
    found.add('content');
    if (o.text === null || n.text === null) {
      lines.push(`Content: ${o.bytes.length} bytes -> ${n.bytes.length} bytes (not text; no line diff)`);
    } else {
      const la = textLines(o.text);
      const lb = textLines(n.text);
      const d = lineDiff(la, lb);
      const removed = d.filter((x) => x.t === '-').length;
      const added = d.filter((x) => x.t === '+').length;
      if (d.length) lines.push(`Content: ${la.length} lines -> ${lb.length} lines (${removed} removed, ${added} added)`);
      const eo = eolOf(o.text);
      const en = eolOf(n.text);
      if (eo !== en && eo !== 'none' && en !== 'none') lines.push(`Line endings: ${eo} -> ${en}`);
      const bom = (t) => t.charCodeAt(0) === 0xfeff;
      if (bom(o.text) !== bom(n.text)) lines.push(`Byte-order mark: ${bom(o.text) ? 'removed' : 'added'}`);
      if (!lines.length) lines.push('Content: only the line break at the end of the file changed');
      // One header per hunk: a removed line leaves the new-text position where it is, an added line moves it on by
      // one, so the next change continues the hunk only at that position.
      let next = null;
      for (const x of d.slice(0, WR_DETAIL_MAX)) {
        if (x.at !== next) detail.push(`  content @ line ${x.at}`);
        // Whole lines, never clipped (1.11.28 review F1): this is the code being approved, and two lines that differ
        // only past a clip would read the same.
        detail.push(`  content ${x.t} ${x.line}`);
        next = x.t === '+' ? x.at + 1 : x.at;
      }
      if (d.length > WR_DETAIL_MAX) detail.push(`  content ... ${d.length - WR_DETAIL_MAX} more changed line(s)`);
    }
  }
  if ((oldDef.description || null) !== (newDef.description || null)) {
    found.add('description');
    lines.push(`Description: ${clipLine(oldDef.description || '(blank)', 70)} -> ${clipLine(newDef.description || '(blank)', 70)}`);
  }
  return { sections: order('webresourceset', found), lines, detail };
}

// The body of a create: the definition plus the fields the engine or the job adds (blind review round 2,
// 10/7: every one of them is shown in the pop-up, so createLines is built from this same body).
function createBody(set, name, def, extra = {}) {
  const base = { name };
  for (const f of SETS[set].fields) if (!blank(def[f])) base[f] = def[f];
  if (set === 'workflows') return { ...base, category: 5, type: 1, primaryentity: 'none' }; // new_flow_job's body, created Off (9/29)
  if (set === 'savedqueries') return { querytype: 0, ...extra, ...base };
  // A new web resource (1.11.40): its type and display name, nothing the engine adds.
  if (set === 'webresourceset') return { ...extra, ...base };
  return { type: 2, ...extra, ...base };
}

const EXTRA_LABELS = {
  savedqueries: { querytype: { 0: 'public view', 1: 'advanced find', 2: 'associated view', 4: 'quick find', 64: 'lookup view' } },
  systemforms: { type: { 2: 'main form', 5: 'mobile form', 6: 'quick view form', 7: 'quick create form', 11: 'card form' } },
  workflows: { category: { 5: 'cloud flow' }, type: { 1: 'definition' } },
  webresourceset: { webresourcetype: TEXT_WEB_RESOURCE },
};

// What a NEW web resource holds (1.11.40): how big it is and the SHA-256 of its bytes, so the person can tie what
// they approve to the file on disk; the detail carries the lines themselves (this is the code being approved),
// whole, the first WR_DETAIL_MAX of them.
function newWebResource(def) {
  const t = b64Text(def.content);
  const sha = crypto.createHash('sha256').update(t.bytes).digest('hex');
  if (t.text === null) return { line: `Content: ${t.bytes.length} bytes, sha256 ${sha} (not text)`, detail: [] };
  const tl = textLines(t.text);
  const detail = tl.slice(0, WR_DETAIL_MAX).map((l) => `  content + ${l}`);
  if (tl.length > WR_DETAIL_MAX) detail.push(`  content ... ${tl.length - WR_DETAIL_MAX} more line(s)`);
  return { line: `Content: ${tl.length} lines, ${t.bytes.length} bytes, sha256 ${sha}`, detail };
}

function extraLine(set, body) {
  const shown = new Set(['name', ...SETS[set].fields]);
  const parts = Object.entries(body).filter(([k]) => !shown.has(k)).map(([k, v]) => {
    const label = ((EXTRA_LABELS[set] || {})[k] || {})[v];
    return `${k} ${v}${label ? ` (${label})` : ''}`;
  });
  return parts.length ? `Also sets: ${parts.join(', ')}` : null;
}

// What a NEW component holds, for the pop-up of a create. `body` = createBody(...), so nothing the POST sets
// is left off the pop-up.
function createLines(set, def, body = null) {
  const out = [];
  if (set === 'workflows') {
    const cd = normField(set, 'clientdata', def.clientdata);
    const { def: d } = flowDef(cd);
    const acts = [...walkActions(d.actions).keys()];
    out.push(`Trigger: ${Object.entries(d.triggers || {}).map(([n, t]) => triggerText(triggerInfo(n, t))).join('; ') || 'none'}`);
    out.push(`Actions: ${acts.length}${acts.length ? ` (${names(acts)})` : ''}`);
    const refs = Object.values(flowConnections(cd)).map((r) => r.logical || r.source || '?');
    out.push(`Connection references: ${refs.length ? names([...new Set(refs)]) : 'none'}`);
  } else if (set === 'savedqueries') {
    const p = viewParts(def.fetchxml, def.layoutxml);
    out.push(`Columns: ${p.cells.map((c) => c.name).join(', ') || 'none'}`);
    out.push(`Filters: ${p.conds.join('; ') || 'none'}`);
    if (p.sort.length) out.push(`Sort: ${p.sort.join(', ')}`);
  } else if (set === 'systemforms') {
    const p = formParts(def.formxml);
    out.push(`Tabs: ${p.tabs.length}${p.tabs.length ? ` (${names(p.tabs.map((t) => t.label || t.name))})` : ''}`);
    out.push(`Sections: ${p.sections.length}`);
    out.push(`Fields: ${p.fields.length}${p.fields.length ? ` (${names(p.fields)})` : ''}`);
  } else if (set === 'webresourceset') {
    out.push(newWebResource(def).line);
  }
  if (def.description) out.push(`Description: ${clipLine(def.description, 100)}`);
  const extra = body ? extraLine(set, body) : null;
  if (extra) out.push(extra);
  return out;
}

// Link-entity aliases the view designer generates ("a_" + 32 hex) differ between Donor App Dev and the Donor
// App for the SAME view (read live 10/7: "Active Contacts Donated Today", the same savedqueryid in both, is
// a_a4256f4f... in Dev and a_cf562183... in the Donor App, in fetchxml and layoutxml alike). For comparing a
// dev change with a live one they are renamed by order of appearance. Nothing else is tolerated: the one
// unmanaged contact form identical in both environments carries identical ids, so forms compare as they are.
function normAliases(def) {
  const out = { ...def };
  const aliases = [...new Set((String(def.fetchxml || '').match(/\ba_[0-9a-f]{32}\b/gi) || []).map((x) => x.toLowerCase()))];
  aliases.forEach((a, i) => {
    for (const f of ['fetchxml', 'layoutxml']) if (out[f]) out[f] = out[f].replace(new RegExp(a, 'gi'), `a_link${i + 1}`);
  });
  return out;
}

// One section's content in a definition (views, forms, sitemaps), for "is the dev change the same change?".
function sectionContent(set, def, section) {
  if (section === 'description') return def.description || null;
  if (set === 'webresourceset') return normField(set, 'content', def.content);
  if (set === 'savedqueries') {
    const d = normAliases(def);
    const p = viewParts(d.fetchxml, d.layoutxml);
    return canonical({ columns: [p.cells, p.attrs], filters: p.filters, sort: p.sort, other: p.residual }[section]);
  }
  if (set === 'systemforms') {
    const p = formParts(def.formxml);
    return canonical({ tabs: p.tabs, sections: p.sections, fields: [...p.fields].sort(), events: p.events, other: p.residual }[section]);
  }
  const p = sitemapParts(def.sitemapxml);
  return canonical({ areas: p.areas, groups: p.groups, subareas: p.subareas, other: p.residual }[section]);
}

// Was the dev copy's applied plan (its parsed Write Log entry) THE SAME change as this one? (blind review 10/7,
// rounds 1 and 2). The same kind of component, name, mode and sections, AND the same content in every changed
// section: for a view, form or sitemap the dev AFTER definition equals this change's for those sections; for
// a flow, the dev change's own per-section diff equals this change's (trigger, action names and types,
// connection reference keys), never the raw clientdata, whose connection references differ by environment.
// true, or a short reason.
function sameChange({ set, name, mode, sections, diff, after, rename = null }, e) {
  if (!e || e.mode !== 'component') return 'it was not an app component change';
  const c = e.component || {};
  if (c.set !== set) return `it changed a ${(SETS[c.set] || {}).noun || c.set}, not a ${SETS[set].noun}`;
  if (String(c.name || '').trim() !== name) return `it changed '${c.name}', not '${name}'`;
  if (e.action !== mode) return `it was a ${e.action}, not a ${mode}`;
  const a = [...(e.sections || [])].sort();
  const b = [...sections].sort();
  if (canonical(a) !== canonical(b)) return `it changed ${a.join(', ') || 'nothing'}; this changes ${b.join(', ') || 'nothing'}`;
  if (mode !== 'update') return true;
  const row = (e.rows || [])[0] || {};
  const devBefore = row.before && row.before.definition;
  const devAfter = row.after && row.after.definition;
  if (!devAfter || (set === 'workflows' && !devBefore)) return 'its log entry does not carry the definitions to compare';
  let differ;
  // A rename (1.11.30) is the same change only when it gave the same new name.
  const content = b.filter((s) => s !== 'name');
  try {
    if (set === 'workflows') {
      const dd = diffFlow(normField(set, 'clientdata', devBefore.clientdata), normField(set, 'clientdata', devAfter.clientdata),
        { oldDescription: devBefore.description || null, newDescription: devAfter.description || null });
      differ = content.filter((s) => dd.shape[s] !== diff.shape[s]);
    } else {
      differ = content.filter((s) => sectionContent(set, devAfter, s) !== sectionContent(set, after, s));
    }
  } catch (err) {
    return `its definitions could not be compared (${String(err.message).slice(0, 80)})`;
  }
  if (b.includes('name') && String((row.after && row.after.name) || '').trim() !== String(rename || '').trim()) differ = ['name', ...differ];
  return differ.length ? `its ${differ.join(', ')} ${differ.length === 1 ? 'differs' : 'differ'} from this change's` : true;
}

function diffComponent(set, before, after) {
  if (set === 'workflows') {
    return diffFlow(normField(set, 'clientdata', before.clientdata), normField(set, 'clientdata', after.clientdata), { oldDescription: before.description || null, newDescription: after.description || null });
  }
  if (set === 'savedqueries') return diffView(before, after);
  if (set === 'systemforms') return diffForm(before, after);
  if (set === 'webresourceset') return diffWebResource(before, after);
  return diffSitemap(before, after);
}

// ---------- the job file (file level, pure) ----------

// Expressions over Power Automate's limit (documented: 8,192 characters per expression; a save refused 12/14/26 read "maximum
// '8192' and actual '9070'"; pool #LQ95fJj8vxJm37Wv). Counted per expression: a whole "@..." value, or each "@{...}" in a text.
// A long text of several short expressions is NOT refused: whether the platform adds them up is not known (the refused
// definition was never logged, and no live flow of the five apps has a text over 2,573 characters, measured 12/16/26).
const EXPRESSION_MAX = 8192;
function expressionLengths(v) {
  if (v[0] === '@' && v[1] !== '@' && v[1] !== '{') return [v.length];
  const out = [];
  for (let i = 0; i < v.length; i += 1) {
    if (v[i] !== '@') continue;
    if (v[i + 1] === '@') { i += 1; continue; } // "@@" is a typed @
    if (v[i + 1] !== '{') continue;
    let k = i + 2;
    let quoted = false;
    for (let depth = 1; k < v.length; k += 1) {
      if (v[k] === "'") quoted = !quoted; // a doubled quote flips twice
      else if (!quoted && v[k] === '{') depth += 1;
      else if (!quoted && v[k] === '}') { depth -= 1; if (!depth) break; }
    }
    out.push(Math.min(k + 1, v.length) - i);
    i = k;
  }
  return out;
}
function longExpressions(d) {
  const out = [];
  const walk = (v, where, at) => {
    if (typeof v === 'string') {
      for (const n of expressionLengths(v)) if (n > EXPRESSION_MAX) out.push(`${where}: the expression in ${at} is ${n} characters; the platform limit is ${EXPRESSION_MAX}. Split it over more than one step`);
    } else if (Array.isArray(v)) v.forEach((x, i) => walk(x, where, `${at}[${i}]`));
    else if (obj(v)) for (const [k, x] of Object.entries(v)) walk(x, where, at ? `${at}.${k}` : k);
  };
  for (const [n, t] of Object.entries(d.triggers || {})) walk(t, `trigger ${n}`, '');
  for (const [n, o] of Object.entries(d.outputs || {})) walk(o, `output ${n}`, '');
  // Each step once, under its own name: actionCore leaves the steps inside it out.
  for (const [n, { a }] of walkActions(d.actions)) walk(actionCore(a), `step ${n}`, '');
  return out;
}

function checkFlowDefinition(cd, err) {
  if (!obj(cd) || !obj(cd.properties) || !obj(cd.properties.definition)) return err('"definition.clientdata" must be a flow definition: {properties: {definition, connectionReferences}}');
  const d = cd.properties.definition;
  if (!obj(d.triggers) || !Object.keys(d.triggers).length) err('"definition.clientdata": the flow has no trigger');
  if (d.actions !== undefined && !obj(d.actions)) err('"definition.clientdata": actions must be an object');
  if (cd.properties.connectionReferences !== undefined && !obj(cd.properties.connectionReferences)) err('"definition.clientdata": connectionReferences must be an object');
  // Platform limits that failed two live saves on 9/25/26 (a live finding): checked here, before any write.
  for (const [n, t] of Object.entries(d.triggers || {})) if (obj(t) && String(t.description || '').length > 256) err(`trigger ${n}: its note is ${t.description.length} characters; the platform limit is 256`);
  const long = [...walkActions(d.actions).entries()].filter(([, x]) => String(x.a.description || '').length > 256).map(([k]) => k);
  if (long.length) err(`step note(s) over 256 characters (the platform limit): ${names(long, 6)}`);
  for (const x of duplicateSteps(d.actions)) err(`"definition.clientdata": ${x}`);
  for (const x of longExpressions(d)) err(x);
  const secrets = flowSecrets(cd);
  if (secrets.length) err(secretRefusal(secrets));
  return null;
}

function validateComponentJob(raw, { envs }) {
  const errors = [];
  const err = (m) => errors.push(m);
  if (!obj(raw)) return { errors: ['the job file must be a JSON object'] };
  for (const k of Object.keys(raw)) if (!TOP_KEYS.has(k)) err(`unknown top-level key "${k}"`);
  if (raw.contract !== CONTRACT) err(`"contract" must be exactly "${CONTRACT}"`);
  if (raw.kind !== 'component') err('"kind" must be "component"');
  if (typeof raw.env !== 'string' || !has(envs, raw.env)) err(`"env" must be one of: ${Object.keys(envs).join(', ')}`);
  if (typeof raw.source !== 'string' || !raw.source.trim()) err('"source" is required (script path, or "claude-session")');
  if (typeof raw.reason !== 'string' || !raw.reason.trim()) err('"reason" is required: one plain sentence on why');
  else if (raw.reason.length > 500 || /[\r\n]/.test(raw.reason)) err('"reason" must be one line, at most 500 characters');
  const mode = raw.mode;
  if (!MODES.includes(mode)) err(`"mode" must be one of: ${MODES.join(', ')}`);
  const c = raw.component;
  let set = null;
  if (!obj(c)) err('"component" is required: {set, id, name}');
  else {
    for (const k of Object.keys(c)) if (!['set', 'id', 'name'].includes(k)) err(`unknown key "component.${k}"`);
    if (!has(SETS, c.set)) err(`"component.set" must be one of: ${Object.keys(SETS).join(', ')}`);
    else set = c.set;
    if (typeof c.name !== 'string' || !c.name.trim() || /[\r\n]/.test(c.name) || c.name.length > 200) err('"component.name" is required: the component\'s name as the app shows it, one line');
    if (mode === 'create') {
      if (c.id !== undefined && c.id !== null) err('"component.id" is for changing an existing component; a create gets its id from Dataverse');
    } else if (typeof c.id !== 'string' || !GUID.test(c.id)) err('"component.id" must be the component\'s GUID');
  }
  if (set === 'webresourceset' && MODES.includes(mode) && mode !== 'update' && mode !== 'create') {
    err(`a web resource is created or changed here (modes "create" and "update"); one is removed in the maker portal, not mode "${mode}"`);
  } else if (set && FLOW_ONLY.has(mode) && set !== 'workflows') err(`mode "${mode}" is for flows only`);
  if (set === 'webresourceset' && mode === 'create' && typeof c.name === 'string' && !wrNameOk(c.name.trim())) {
    err('"component.name" of a new web resource must start with "sbrm_" and use only letters, numbers, periods, underscores and single forward slashes (for example sbrm_/BedBoard/BedBoard.html)');
  }
  if (set === 'sitemaps' && mode === 'create') err('a new sitemap belongs to a new app, which is made in the maker portal');

  const needsHash = MODES.includes(mode) && mode !== 'create';
  if (needsHash) {
    if (typeof raw.snapshot_hash !== 'string' || !HASH.test(raw.snapshot_hash)) err('"snapshot_hash" is required: the 64-character hash of the live definition you built from (lib/component.js snapshot)');
  } else if (raw.snapshot_hash !== undefined) err('"snapshot_hash" is for changes to an existing component');
  // A create names its solution: a bare unique name (an existing SBRM solution), or, from 1.11.41, {uniquename,
  // friendlyname?}: an existing one is used as before, a missing one WITH a friendly name is made by this change.
  let solUnique = null;
  let solFriendly = null;
  if (mode === 'create') {
    const s = raw.solution;
    if (typeof s === 'string') {
      if (!SOLUTION_NAME.test(s)) err('"solution" is required for a create: the unique name of an unmanaged SBRM solution');
      else solUnique = s;
    } else if (obj(s)) {
      for (const k of Object.keys(s)) if (!['uniquename', 'friendlyname'].includes(k)) err(`unknown key "solution.${k}"`);
      if (typeof s.uniquename !== 'string' || !SOLUTION_NAME.test(s.uniquename)) err('"solution.uniquename" must be letters, digits and _ (no spaces), starting with a letter or _');
      else solUnique = s.uniquename;
      if (s.friendlyname !== undefined && s.friendlyname !== null) {
        if (typeof s.friendlyname !== 'string' || !s.friendlyname.trim() || /[\r\n]/.test(s.friendlyname) || s.friendlyname.trim().length > 256) err('"solution.friendlyname" must be one line of text, at most 256 characters');
        else solFriendly = s.friendlyname.trim();
      }
    } else err('"solution" is required for a create: the unique name of an unmanaged SBRM solution, or {uniquename, friendlyname} to make a new one');
  } else if (raw.solution !== undefined) err('"solution" is for a create (an existing component stays in its solutions)');
  if (mode === 'own') {
    if (typeof raw.owner !== 'string' || !GUID.test(raw.owner)) err('"owner" must be the new owner\'s systemuser GUID');
  } else if (raw.owner !== undefined) err('"owner" is for mode "own"');
  if (raw.proven_in !== undefined && raw.proven_in !== null) {
    if (mode === 'create') err('"proven_in" is for changes to something live (a create changes nothing that exists)');
    else if (typeof raw.proven_in !== 'string' || !raw.proven_in.trim()) err('"proven_in" must be the dev copy\'s plan id');
  }
  if (raw.publish !== undefined && raw.publish !== true) err('"publish" may only be true: a view, form or sitemap change is always published (an unpublished change reaches nobody)');
  // Sent as the flow writer (11/23/26). The job names no account: the engine reads who owns the flow's connections and
  // which app is the environment's flow writer, and refuses anything not listed.
  let actAs = null;
  if (raw.act_as !== undefined && raw.act_as !== null) {
    if (raw.act_as === ACT_AS_RETIRED) err(`"act_as": "${ACT_AS_RETIRED}" was retired on 11/23/26 (Power Automate judges the signed-in token, so a write sent on behalf of the connection owner is still refused); use "act_as": "${ACT_AS}", which sends the write as the SBRM Toolkit Flow Writer app`);
    else if (raw.act_as !== ACT_AS) err(`"act_as" may only be "${ACT_AS}": the flow write is sent as the SBRM Toolkit Flow Writer app, on the connections of the account that owns them (admin; the engine reads who both are)`);
    else if (set && set !== 'workflows') err('"act_as" is for flows only');
    else if (ACT_AS_LATER.has(mode)) err(`"act_as": "${ACT_AS}" on a flow ${mode} is not built yet (this release sends a flow update, on or off as the flow writer; a ${mode} comes later). Leave "act_as" out, or ask Dylan`);
    else if (MODES.includes(mode) && !ACT_AS_MODES.has(mode)) err(`"act_as" is for a flow update, on or off, not "${mode}"`);
    else actAs = ACT_AS;
  }

  // The definition.
  let def = null;
  let rename = null;
  const d = raw.definition;
  if (mode === 'create' || mode === 'update') {
    if (!obj(d) || !Object.keys(d).length) err('"definition" is required for a create or an update');
    else if (set) {
      const spec = SETS[set];
      const extra = mode === 'create' ? CREATE_EXTRAS[set] || [] : spec.nameMax ? ['name'] : [];
      const allowed = [...spec.fields, ...extra];
      for (const k of Object.keys(d)) if (!allowed.includes(k)) err(`unknown key "definition.${k}" for a ${spec.noun} ${mode} (allowed: ${allowed.join(', ')})`);
      def = {};
      const core = spec.fields.filter((f) => f !== 'description');
      if (mode === 'create') for (const f of core) if (blank(d[f])) err(`"definition.${f}" is required for a new ${spec.noun}`);
      if (mode === 'update' && !Object.keys(d).length) err('"definition" names nothing to change');
      for (const f of Object.keys(d).filter((k) => allowed.includes(k))) {
        const v = d[f];
        if (f === 'name') {
          // A rename (1.11.30): kept apart from the hashed definition; `component.name` stays the CURRENT name.
          if (typeof v !== 'string' || !v.trim() || /[\r\n]/.test(v)) err(`"definition.name" must be the ${spec.noun}'s new name, one line of text`);
          else if (v.trim().length > spec.nameMax) err(`"definition.name" is ${v.trim().length} characters; a ${spec.noun}'s name is at most ${spec.nameMax} characters`);
          else rename = v.trim();
        } else if (f === spec.json) {
          let cd = v;
          if (typeof v === 'string') {
            try { cd = JSON.parse(v); } catch { err('"definition.clientdata" is not valid JSON'); continue; }
            // JSON.parse keeps the last of two equal keys and drops the first (pool #LgcJqM9G9wwvf4qr)
            const twice = repeatedKeys(v);
            if (twice.length) { err(repeatedText('"definition.clientdata"', twice)); continue; }
          }
          checkFlowDefinition(cd, err);
          def[f] = JSON.stringify(cd);
        } else if (f === spec.b64) {
          // Exactly the form Dataverse stores and `snapshot` saves: canonical base64 (no line breaks or spaces) of
          // UTF-8 text, so what is shown, hashed, written and read back are the same bytes.
          if (typeof v !== 'string' || !v || Buffer.from(v, 'base64').toString('base64') !== v) {
            err(`"definition.${f}" must be the file's bytes as canonical base64 (one line, no spaces), as \`snapshot\` saves it`);
            continue;
          }
          if (b64Text(v).text === null) { err(`"definition.${f}" must be UTF-8 text (a script, HTML, CSS or XML); binary web resources are changed in the maker portal`); continue; }
          def[f] = v;
        } else if (has(spec.xml, f)) {
          if (typeof v !== 'string' || !v.trim()) { err(`"definition.${f}" must be the XML text`); continue; }
          try {
            const root = parseXml(v);
            if (root.n !== spec.xml[f]) err(`"definition.${f}" must have <${spec.xml[f]}> as its root, not <${root.n}>`);
          } catch (e) { err(`"definition.${f}" is ${e.message}`); continue; }
          def[f] = v;
        } else if (f === 'description') {
          if (v !== null && typeof v !== 'string') err('"definition.description" must be text or null');
          else if (set === 'workflows' && String(v || '').length > 1024) err(`"definition.description" is ${v.length} characters; a flow's Description is limited to 1024 (a live finding)`);
          else def[f] = v === '' ? null : v;
        } else if (f === 'returnedtypecode' || f === 'objecttypecode') {
          if (typeof v !== 'string' || !IDENT.test(v)) err(`"definition.${f}" must be the table's logical name`);
          else def[f] = v;
        } else if (f === 'webresourcetype') {
          // A new web resource (1.11.40): a text type only, and the name ends in that type's extension.
          if (!Number.isInteger(v) || !has(TEXT_WEB_RESOURCE, v)) {
            err(`"definition.webresourcetype" must be one of ${Object.entries(TEXT_WEB_RESOURCE).map(([k, n]) => `${k} (${n})`).join(', ')}; an image or any other kind is made in the maker portal`);
          } else {
            def[f] = v;
            if (!wrExtOk(obj(c) && typeof c.name === 'string' ? c.name.trim() : '', v)) {
              err(`the name of a new ${TEXT_WEB_RESOURCE[v]} web resource must end in ${WR_EXTENSIONS[v].map((x) => `.${x}`).join(' or ')}`);
            }
          }
        } else if (f === 'displayname') {
          if (typeof v !== 'string' || !v.trim() || /[\r\n]/.test(v) || v.trim().length > WR_DISPLAY_MAX) err(`"definition.displayname" must be one line of text, at most ${WR_DISPLAY_MAX} characters`);
          else def[f] = v.trim();
        } else if (!Number.isInteger(v) || v < 0) err(`"definition.${f}" must be a whole number`);
        else def[f] = v;
      }
      if (mode === 'create' && set === 'webresourceset' && !has(d, 'webresourcetype')) err('"definition.webresourcetype" is required for a new web resource: 1 (HTML), 2 (CSS), 3 (JavaScript) or 4 (XML)');
      if (mode === 'create' && set === 'savedqueries' && !has(d, 'returnedtypecode')) err('"definition.returnedtypecode" is required for a new view: the table it lists');
      if (mode === 'create' && set === 'systemforms' && !has(d, 'objecttypecode')) err('"definition.objecttypecode" is required for a new form: the table it shows');
    }
  } else if (d !== undefined) err(`"definition" is for a create or an update, not "${mode}"`);

  // Intent: what Claude says the job does, checked against the file here and against the engine's own diff at plan.
  const intent = raw.intent;
  if (!obj(intent)) err('"intent" is required: {verb, component, name, changed}');
  else if (!errors.length) {
    const mism = [];
    const noun = SETS[set].noun;
    for (const k of Object.keys(intent)) if (!['verb', 'component', 'name', 'changed'].includes(k)) mism.push(`unknown key "${k}"`);
    if (intent.verb !== mode) mism.push(`verb says "${intent.verb}", the file's mode is "${mode}"`);
    if (intent.component !== noun) mism.push(`component says "${intent.component}", the file changes a ${noun}`);
    if (typeof intent.name !== 'string' || intent.name.trim() !== c.name.trim()) mism.push(`name says "${intent.name}", the file names "${c.name.trim()}"`);
    if (mode === 'update') {
      if (!Array.isArray(intent.changed) || !intent.changed.length) mism.push(`changed must list what changes, from: ${SETS[set].sections.join(', ')}`);
      else {
        const bad = intent.changed.filter((x) => !SETS[set].sections.includes(x));
        if (bad.length) mism.push(`changed names ${bad.join(', ')}; a ${noun} has: ${SETS[set].sections.join(', ')}`);
        if (new Set(intent.changed).size !== intent.changed.length) mism.push('changed lists a section twice');
      }
    } else if (intent.changed !== undefined && !(Array.isArray(intent.changed) && !intent.changed.length)) {
      mism.push(`changed is for an update; a "${mode}" changes no definition sections`);
    }
    if (mism.length) err(`intent does not match the job (the plan is refused, nothing is shown for approval): ${mism.join('; ')}`);
  }
  if (errors.length) return { errors };
  return {
    errors: [],
    job: {
      contract: CONTRACT, kind: 'component', env: raw.env, mode,
      component: { set, id: mode === 'create' ? null : c.id.toLowerCase(), name: c.name.trim() },
      definition: def, rename, owner: raw.owner ? raw.owner.toLowerCase() : null, snapshot_hash: raw.snapshot_hash || null,
      solution: solUnique, solution_friendlyname: solFriendly, proven_in: raw.proven_in ? raw.proven_in.trim() : null,
      source: raw.source.trim(), reason: raw.reason.trim(), intent, act_as: actAs,
    },
  };
}

// ---------- live reads ----------

function q(s) {
  return String(s).replace(/'/g, "''");
}

function filterPath(set, select, filter) {
  return `${set}?$select=${select}&$filter=${encodeURIComponent(filter)}`;
}

// Only Dataverse's own "does not exist" means a component is gone (blind review 10/7: any read error used to
// count, so a delete whose read-back hit a throttle or an outage was logged as written).
function isNotFound(e) {
  return e instanceof DataverseError && (e.code === '0x80040217' || e.status === 404);
}

// The component as it stands: { definition, name, statecode, statuscode, owner, table, managed, category, etag },
// or null when Dataverse says it does not exist. Any other read error is thrown, never read as "gone".
function readComponent(dv, set, id, { strong = false } = {}) {
  const spec = SETS[set];
  let row;
  try {
    row = dv.get(`${set}(${id})?$select=${spec.select}`, { formatted: true, ...(strong ? { strong: true } : {}) });
  } catch (e) {
    if (isNotFound(e)) return null;
    throw e;
  }
  return {
    id: String(row[spec.id] || id).toLowerCase(),
    name: row[spec.name] === undefined ? null : row[spec.name],
    definition: Object.fromEntries(spec.fields.map((f) => [f, blank(row[f]) ? null : row[f]])),
    managed: row.ismanaged === true,
    category: row.category === undefined ? null : row.category,
    statecode: row.statecode === undefined ? null : row.statecode,
    statuscode: row.statuscode === undefined ? null : row.statuscode,
    owner: row._ownerid_value ? { id: String(row._ownerid_value).toLowerCase(), name: row['_ownerid_value@OData.Community.Display.V1.FormattedValue'] || row._ownerid_value } : null,
    table: spec.table ? row[spec.table] || null : null,
    type: row.type === undefined ? null : row.type,
    restype: row.webresourcetype === undefined ? null : row.webresourcetype,
    display: row.displayname === undefined ? null : row.displayname,
    etag: row['@odata.etag'] || null,
  };
}

// The forms that load a web resource as a script library or show it in a control (their formxml names it), for the
// plan's "Loaded by" line: who a script change reaches. Read live 11/6/26: contains(formxml,'sbrm_/Transaction/Form.js')
// found the Information form. null = could not be read (said so, never "none").
function formsLoading(dv, name) {
  try {
    return (dv.get(filterPath('systemforms', 'formid,name,objecttypecode', `contains(formxml,'${q(name)}')`)).value || [])
      .map((f) => `the form '${f.name}' (${f.objecttypecode})`).sort();
  } catch (e) {
    if (e instanceof DataverseError) return null;
    throw e;
  }
}

// Unpublished drafts (blind review 10/7). A view, form or sitemap edited in the maker portal and saved but not
// published keeps the edit in an unpublished layer: a plain GET, and so the snapshot hash and the logged
// before, see only the PUBLISHED definition, while a PATCH replaces the draft (lost for good) and PublishXml on
// a table publishes every pending edit on it, other people's included. RetrieveUnpublishedMultiple returns every
// component's latest layer (read live in Donor App Dev 10/7: forms, views AND sitemaps answer it; 42 contact
// forms and 74 contact views, none differing from published), so a draft is a component whose unpublished
// definition differs from its published one, or that exists only unpublished.
// [{ id, name }] for one component (`id`) or every component on a table (`table`).
function draftsFor(dv, set, { table = null, id = null }) {
  const spec = SETS[set];
  const also = spec.draft_also || [];
  const sel = `${spec.id},${spec.name},${[...spec.fields, ...also].join(',')}`;
  const f = id ? `${spec.id} eq ${id}` : `${spec.table} eq '${q(table)}'`;
  const un = dv.get(`${set}/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=${sel}&$filter=${encodeURIComponent(f)}`).value || [];
  if (!un.length) return [];
  const pub = new Map((dv.get(filterPath(set, sel, f)).value || []).map((r) => [String(r[spec.id]).toLowerCase(), r]));
  const out = [];
  for (const u of un) {
    const uid = String(u[spec.id]).toLowerCase();
    const p = pub.get(uid);
    let differs = true;
    // A pending RENAME is a draft too (1.11.30 review F1): the name is outside the hash, so it is compared on its own
    // for every set that can be renamed.
    const named = spec.nameMax ? [spec.name] : [];
    try {
      differs = !p || snapshot(set, u).hash !== snapshot(set, p).hash || [...also, ...named].some((c) => (u[c] === undefined ? null : u[c]) !== (p[c] === undefined ? null : p[c]));
    } catch { differs = true; } // unparseable = not provably the same
    if (differs) out.push({ id: uid, name: u[spec.name] || uid });
  }
  return out;
}

// The drafts a change must respect: the TARGET's own (refused: a write would destroy it) and, when the apply
// publishes a whole table, the OTHER components on that table (their edits go live with ours: a warning).
// PublishXml on a table publishes everything pending on it, its FORMS and its VIEWS alike (blind review round
// 2, 10/7: publishing for a view used to look only at the table's other views), so both are read.
// Its table and column LABELS too (1.11.61, review round 6), in schema.js's own words; `labels: false` leaves out those two larger
// reads where the same command read them a moment ago.
const LABELS_UNREAD = 'its table or column labels (they could not be checked)';
function draftState(dv, set, mode, id, table, { labels = true } = {}) {
  if (set === 'workflows') return { target: [], others: [] };
  const target = id && ['update', 'delete'].includes(mode) ? draftsFor(dv, set, { id }) : [];
  const others = SETS[set].table && table && !tableless(set, table) && ['update', 'create'].includes(mode)
    ? ['systemforms', 'savedqueries'].flatMap((s) => draftsFor(dv, s, { table }).filter((d) => d.id !== id).map((d) => ({ ...d, name: `the ${SETS[s].noun} '${d.name}'` })))
    : [];
  if (labels && set !== 'workflows' && SETS[set].table && table && !tableless(set, table) && ['update', 'create'].includes(mode)) {
    others.push(...(readLabelDrafts(dv, table) || [LABELS_UNREAD]).map((name) => ({ id: null, name })));
  }
  return { target, others };
}

// The toolkit's own tables (who may write, the Write Log, the events), by logical name: their rows change
// only with admin access (lib/resolve.js), and so do the views, forms, sitemaps and flows built on them
// (blind review round 2, 10/7). Derived from lib/access.js's entity set names so the two lists cannot drift.
const TOOLKIT_TABLES = [...TOOLKIT_SETS].map((s) => s.replace(/(ss)es$|s$/, '$1'));
const TOOLKIT_MENTION = new RegExp(`\\b(${TOOLKIT_TABLES.join('|')})`, 'gi');

// Which toolkit tables a change touches: a view's or form's own table; any a sitemap or flow definition names
// (a sitemap page on it, a flow triggered by it or writing to it).
function toolkitTables(set, table, def) {
  if (SETS[set].table) return table && TOOLKIT_TABLES.includes(table) ? [table] : [];
  const text = Object.values(def || {}).filter((v) => typeof v === 'string').join('\n');
  return [...new Set((text.match(TOOLKIT_MENTION) || []).map((x) => x.toLowerCase()))].sort();
}

function draftRefusal(name) {
  return `'${name}' has unpublished edits; publish or discard them in the maker portal first (this change would overwrite them, and the log could not keep them)`;
}

// state = what the log keeps of a component (before and after): the definition in full plus its switches.
function stateOf(c) {
  return c ? { name: c.name, definition: c.definition, statecode: c.statecode, statuscode: c.statuscode, owner: c.owner, table: c.table } : null;
}

// ONE comparator for a cloud flow sent as the flow writer (C2 review 11/30 round 4, consolidating rounds 1-3 F1/F2/F8):
// is `r` still the flow the person approved? Used at both after-approval reads AND the on / off read-back, so no field
// is checked at one point and missed at another. `wantState` is the statecode it must have (the approved one before the
// write, the new one after it). Returns { moved: [what else changed], edited: the definition differs }.
function flowDrift(r, { owner, hash, wantState, set }) {
  if (!r) return { moved: ['it could not be read'], edited: false };
  const moved = [];
  if (r.category !== 5 || r.managed) moved.push('it is no longer an unmanaged cloud flow');
  if (r.statecode !== wantState) moved.push(`it is ${r.statecode === 1 ? 'on' : r.statecode === 0 ? 'off' : `in state ${r.statecode}`}`);
  if ((r.owner && r.owner.id) !== (owner && owner.id)) moved.push(`its owner is ${r.owner ? r.owner.name : 'nobody'}, not ${owner ? owner.name : 'nobody'}`);
  let h = null;
  try { h = hashDef(set, r.id, r.definition); } catch { h = null; }
  return { moved, edited: h !== hash };
}

// Who a flow runs as: the owners of the connection references its definition names (the earlier Python component tool
// 547-552). [{ key, logical, display, owner, owner_id, connected, active, missing, invoker }].
function runsAs(dv, cd) {
  const refs = flowConnections(cd);
  const logicals = [...new Set(Object.values(refs).map((r) => r.logical).filter(Boolean))];
  const rows = new Map();
  for (let i = 0; i < logicals.length; i += 20) {
    const f = logicals.slice(i, i + 20).map((l) => `connectionreferencelogicalname eq '${q(l)}'`).join(' or ');
    for (const r of dv.get(filterPath('connectionreferences', 'connectionreferencelogicalname,connectionreferencedisplayname,connectionid,statecode,_ownerid_value', f), { formatted: true }).value || []) {
      rows.set(String(r.connectionreferencelogicalname).toLowerCase(), r);
    }
  }
  return Object.entries(refs).map(([key, r]) => {
    if (r.source === 'invoker') return { key, logical: r.logical, invoker: true, owner: 'the person who runs it' };
    const row = r.logical ? rows.get(r.logical.toLowerCase()) : null;
    if (!row) return { key, logical: r.logical, missing: true, owner: null };
    return {
      key, logical: r.logical, display: row.connectionreferencedisplayname || r.logical,
      owner: row['_ownerid_value@OData.Community.Display.V1.FormattedValue'] || row._ownerid_value || 'unknown',
      owner_id: row._ownerid_value ? String(row._ownerid_value).toLowerCase() : null,
      connected: Boolean(row.connectionid), active: row.statecode === 0,
    };
  });
}

function runsAsText(list) {
  if (!list || !list.length) return 'no connections (built-in steps only)';
  const owners = [...new Set(list.map((r) => (r.missing ? `a missing connection reference (${r.logical})` : r.owner)))];
  return owners.join(' and ');
}

// The account whose connections a flow sent as the flow writer runs on (kept from the 11/19/26 slice): the ONE owner of every connection
// REFERENCE the flow uses (what "Runs as" has read since 10/7; a connection's own owner is not read here, review F9),
// and only when that account is on the environment's service-account list (`service`, a Set of emails from
// lib/access.js) and is not also listed there as a person (`people`, review F15). Worked out from live reads at plan,
// at apply, and again after the approval; a job never names it. READS ONLY.
// Returns { act: { id, name, email, object_id } } or { why }.
function actAsTarget(dv, flow, service, me, appName, people = null) {
  const refs = (flow && flow.runs_as) || [];
  if (!refs.length) return { why: 'this flow uses no connection references, so there is no owner to write it as; leave "act_as" out' };
  if (refs.some((r) => r.invoker || r.missing || !r.owner_id)) {
    return { why: 'this flow has a connection with no single owner (one the person who runs it supplies, or a missing connection reference), so it cannot be written as the owner of its connection references' };
  }
  const owners = [...new Set(refs.map((r) => r.owner_id))];
  if (owners.length !== 1) return { why: `this flow's connection references belong to more than one account (${runsAsText(refs)}); it can only be written as one` };
  if (owners[0] === String(me.systemuserid || '').toLowerCase()) return { why: 'you own this flow\'s connection references yourself; leave "act_as" out' };
  let u;
  try {
    u = dv.get(`systemusers(${owners[0]})?$select=fullname,internalemailaddress,isdisabled,azureactivedirectoryobjectid`);
  } catch (e) {
    if (!(e instanceof DataverseError)) throw e;
    return { why: `the owner of this flow's connection references (${owners[0]}) could not be read in the ${appName}` };
  }
  const name = u.fullname || owners[0];
  // Enabled must be READ as enabled: a missing or null answer is refused, not taken as fine (review F2).
  if (u.isdisabled !== false) return { why: `${name} owns this flow's connection references but ${u.isdisabled === true ? 'is a disabled user' : 'could not be read as an enabled user'}; nothing can be written as them` };
  const email = String(u.internalemailaddress || '').trim().toLowerCase();
  if (!email || !service.has(email)) {
    return { why: `${name} owns this flow's connection references but is not on the ${appName}'s list of service accounts the toolkit may write as (a Dataverse Write Access row with level "service"). A flow is written as another account only when that account is a listed service account. Ask Dylan.` };
  }
  // One email is a person or a service account, never both (review F15): a person row beside the service row would
  // let a flow change land under a staff member's name.
  if (people && has(people, email)) {
    return { why: `${name} is on the ${appName}'s Write Access list as a person as well as a service account; an account is one or the other, so nothing is written as them. Ask Dylan.` };
  }
  const oid = String(u.azureactivedirectoryobjectid || '').toLowerCase();
  if (!GUID.test(oid)) return { why: `${name} has no Entra sign-in id in the ${appName}, so nothing can be written as them` };
  return { act: { id: owners[0], name, email, object_id: oid } };
}

// The FLOW WRITER (11/23/26): the environment's ONE Write Access row with level "flowwriter" names the app's client id;
// the application user with that client id, read live, must be one enabled user who is not the person. `clientId` is
// the client id THIS computer's flow writer settings name (null: none), which must be the same app. READS ONLY.
// Its ROLES are read too (C2 review 11/30 round 3 F8, the code check): never System Administrator, System Customizer
// only in a dev copy (`dev`), never no role at all; `teamRoles` = teamRolesOf (lib/access.js flowWriterRoleProblem).
// Returns { writer: { id, name, client_id }, roles } or { why }.
function flowWriterTarget(dv, accessList, env, me, appName, clientId, dev = false, teamRoles = null) {
  const ids = flowWriters(accessList, env);
  if (!ids.length) return { why: `the ${appName} has no flow writer listed (a Dataverse Write Access row with level "flowwriter" naming the SBRM Toolkit Flow Writer app's client id), so nothing can be sent as it. Ask Dylan.` };
  if (ids.length > 1) return { why: `the ${appName}'s Write Access list names more than one flow writer (${ids.join(', ')}); it names one or none. Ask Dylan.` };
  const cid = ids[0];
  if (accessList && accessList.people && has(accessList.people, cid)) return { why: `the flow writer's client id is also on the ${appName}'s Write Access list as a person; it is one or the other. Ask Dylan.` };
  if (!clientId) return { why: 'this computer has no flow writer set up, or its settings could not be read (its tenant, client id and certificate thumbprint), so nothing can be sent as it. Dylan runs `flowwriter setup` (again) in his own terminal.' };
  if (String(clientId).toLowerCase() !== cid) return { why: `this computer's flow writer settings name the app ${String(clientId).toLowerCase()}, but the ${appName}'s flow writer is ${cid}; nothing is sent as a different app. Ask Dylan.` };
  let rows;
  try {
    rows = dv.get(filterPath('systemusers', 'systemuserid,fullname,applicationid,isdisabled', `applicationid eq ${cid}`)).value || [];
  } catch (e) {
    if (!(e instanceof DataverseError)) throw e;
    return { why: `the flow writer's application user (client id ${cid}) could not be read in the ${appName}` };
  }
  if (rows.length !== 1) return { why: rows.length ? `more than one user in the ${appName} has the flow writer's client id ${cid}` : `the ${appName} has no application user for the flow writer (client id ${cid}); an admin adds one with an "appuser" job. Ask Dylan.` };
  const u = rows[0];
  const id = String(u.systemuserid || '').toLowerCase();
  if (!GUID.test(id) || String(u.applicationid || '').toLowerCase() !== cid) return { why: `the flow writer's application user in the ${appName} did not read back properly` };
  if (id === String(me.systemuserid || '').toLowerCase()) return { why: 'the flow writer\'s application user is you; it must be the app\'s own user' };
  const name = u.fullname || `the flow writer (${cid})`;
  if (u.isdisabled !== false) return { why: `${name}, the flow writer's application user in the ${appName}, ${u.isdisabled === true ? 'is disabled' : 'could not be read as enabled'}; nothing can be sent as it` };
  let roles;
  try { roles = flowWriterRoles(dv, id); } catch (e) {
    return { why: `the security roles of ${name}, the flow writer's application user in the ${appName}, could not be read (${String(e && e.message).slice(0, 120)}), so nothing is sent as it` };
  }
  const roleWhy = flowWriterRoleProblem(roles, { dev, appName, teamRoles });
  if (roleWhy) return { why: roleWhy };
  return { writer: { id, name, client_id: cid }, roles: roles.map(roleLabel) };
}

// Both identities a flow_writer write needs, worked out from live reads (plan, apply, and again after the approval).
// Returns { act: { via, writer, runs_as } } or { why }.
function flowWriterRoute(dv, flow, accessList, env, me, appName, clientId, dev = false, teamRoles = null) {
  const o = actAsTarget(dv, flow, serviceAccounts(accessList, env), me, appName, accessList && accessList.people);
  if (o.why) return o;
  const w = flowWriterTarget(dv, accessList, env, me, appName, clientId, dev, teamRoles);
  if (w.why) return w;
  return { act: { via: ACT_AS, writer: w.writer, runs_as: o.act } };
}

// A plan's act_as for the TEXT functions (headline, summary, detail, undo line). A plan file saved by the retired 11/19
// slice holds an account ({id, name, email, object_id}), not the two identities: it is shown, plainly marked, and never
// crashes `show` or the prompt; apply refuses it (planShapeProblems).
function actAsView(aa) {
  if (!aa || (obj(aa.writer) && obj(aa.runs_as))) return aa;
  const name = obj(aa) && typeof aa.name === 'string' ? aa.name : 'another account';
  return { via: 'retired', writer: { id: '', client_id: '', name: `${name} (a plan of the retired on-behalf-of slice; apply refuses it)` }, runs_as: { id: '', name, email: obj(aa) && typeof aa.email === 'string' ? aa.email : '' } };
}

// The words the prompt, the headline and the log use for who a write goes as.
const asText = (aa) => {
  const v = actAsView(aa);
  return `${v.writer.name} (runs as ${v.runs_as.name})`;
};

// Active flows whose definitions name this flow's id: they call it, so turning it off makes them fail.
function callersOf(dv, id) {
  try {
    return (dv.get(filterPath('workflows', 'workflowid,name', `category eq 5 and statecode eq 1 and contains(clientdata,'${q(id)}')`)).value || [])
      .filter((w) => String(w.workflowid).toLowerCase() !== id).map((w) => w.name).sort();
  } catch (e) {
    if (e instanceof DataverseError) return null;
    throw e;
  }
}

// A form with no table (1.11.30): a dashboard reads objecttypecode "none" (read live 11/9/26, Donor App 'Board
// Dashboard', type 103). It has no table fields to check, publishes by its own id, and shares no table with anything.
function tableless(set, table) {
  return set === 'systemforms' && (blank(table) || String(table).toLowerCase() === 'none');
}

// A rename's clash (1.11.30): OTHER components of the set already carrying the new name (case-blind, as Dataverse
// compares it) on the same table; a form also of the same type, a flow also a cloud flow. [{ name }], or null when
// it could not be read (then the change is refused, never assumed clear).
function nameTaken(dv, set, name, live) {
  const spec = SETS[set];
  const cols = [spec.id, spec.name, spec.table, set === 'systemforms' ? 'type' : null, set === 'workflows' ? 'category' : null].filter(Boolean).join(',');
  let rows;
  try {
    rows = dv.get(filterPath(set, cols, `${spec.name} eq '${q(name)}'`)).value || [];
  } catch (e) {
    if (e instanceof DataverseError) return null;
    throw e;
  }
  return rows.filter((r) => String(r[spec.id]).toLowerCase() !== live.id
    && (!spec.table || String(r[spec.table] || '').toLowerCase() === String(live.table || '').toLowerCase())
    && (set !== 'systemforms' || r.type === live.type)
    && (set !== 'workflows' || r.category === 5)).map((r) => ({ name: r[spec.name] }));
}

function nameClash(set, name, live, taken) {
  const spec = SETS[set];
  if (taken === null) return `could not check whether another ${spec.noun} is already named '${name}'; nothing was changed. Try again.`;
  if (!taken.length) return null;
  const on = spec.table && !tableless(set, live.table) ? ` on ${live.table}` : '';
  return `there is already a ${spec.noun} named '${taken[0].name}'${on}; two with one name cannot be told apart in the app. Pick another name.`;
}

function existingByName(dv, set, name, table) {
  const spec = SETS[set];
  if (set === 'webresourceset') {
    // A web resource's name is its address, one per environment, on no table (1.11.40). One saved in the maker portal
    // and never published exists only in the unpublished layer, which a plain read does not show, so both are read.
    const f = `name eq '${q(name)}'`;
    const published = dv.get(filterPath(set, `${spec.id},name`, f)).value || [];
    if (published.length) return published;
    return dv.get(`${set}/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=${spec.id},name&$filter=${encodeURIComponent(f)}`).value || [];
  }
  const f = set === 'workflows' ? `name eq '${q(name)}' and category eq 5`
    : `name eq '${q(name)}' and ${spec.table} eq '${q(table)}'`;
  return dv.get(filterPath(set, `${spec.id},name`, f)).value || [];
}

function tableFields(dv, logical) {
  try {
    return new Set((dv.get(`EntityDefinitions(LogicalName='${logical}')/Attributes?$select=LogicalName`).value || []).map((a) => a.LogicalName));
  } catch (e) {
    if (e instanceof DataverseError) return null;
    throw e;
  }
}

function readSolution(dv, envInfo, uniquename, friendlyname = null) {
  const rows = dv.get(filterPath('solutions', 'solutionid,uniquename,friendlyname,ismanaged,_publisherid_value', `uniquename eq '${q(uniquename)}'`)).value || [];
  // A missing solution named with a friendly name is made by this change (1.11.41), under this environment's SBRM
  // publisher, as a schema job makes one.
  if (!rows.length && friendlyname) {
    if (!envInfo.publisher) return { why: `envs.json names no SBRM publisher for the ${envInfo.name}`, code: 'engine_bug' };
    return { solution: { id: null, uniquename, name: friendlyname, create: true, publisher: String(envInfo.publisher).toLowerCase() } };
  }
  if (rows.length !== 1) return { why: `there is no solution "${uniquename}" in the ${envInfo.name}`, code: 'invalid_job' };
  const s = rows[0];
  if (s.ismanaged) return { why: `the solution "${uniquename}" is managed; nothing is ever added to a managed solution (the change rules)`, code: 'not_permitted' };
  if (!envInfo.publisher) return { why: `envs.json names no SBRM publisher for the ${envInfo.name}`, code: 'engine_bug' };
  if (String(s._publisherid_value || '').toLowerCase() !== String(envInfo.publisher).toLowerCase()) {
    return { why: `the solution "${uniquename}" is not under the SBRM publisher; SBRM's own changes go only in SBRM-publisher solutions`, code: 'not_permitted' };
  }
  return { solution: { id: String(s.solutionid).toLowerCase(), uniquename: s.uniquename, name: s.friendlyname || s.uniquename, create: false } };
}

// The body that makes a NEW solution (1.11.41): schema.js's, word for word, so both paths make the same thing.
function newSolutionBody(sol, reason) {
  return {
    uniquename: sol.uniquename, friendlyname: sol.name, version: '1.0.0.0',
    description: `Made through the SBRM toolkit's app development path (Shared Dataverse Write). First change: ${reason}`.slice(0, 2000),
    'publisherid@odata.bind': `/publishers(${sol.publisher})`,
  };
}
const solutionText = (sol) => `'${sol.name}' (${sol.uniquename}) under the SBRM publisher`;

// ---------- levels and severity (pure, from the plan's facts) ----------

// The level a change needs (ruled 10/7, DESIGN.md §10k): develop, except delete, a flow definition that adds
// or swaps a connection reference, and a changed trigger on a flow that is on, which are admin.
function needFor(f) {
  const why = [];
  if (f.mode === 'delete') why.push(`it deletes the ${f.noun}`);
  // A flow only acts on a toolkit table once it exists, changes, or is turned on; turning it off or handing it
  // over adds nothing it can do.
  if ((f.toolkit || []).length && (f.set !== 'workflows' || ['create', 'update', 'on'].includes(f.mode))) {
    why.push(`it touches the toolkit's own ${f.toolkit.join(', ')} (who may write, the Write Log, the events), which only an admin changes`);
  }
  if (f.set === 'workflows' && f.mode === 'update') {
    if (f.connections_added) why.push('it adds or swaps a connection reference (the flow would act through different connections)');
    if (f.trigger_changed && f.live_on) why.push('it changes the trigger of a flow that is on');
    // Round 3: parameters, outputs and anything else outside the trigger, steps and connections are not
    // reviewed step by step, so a change there is an admin's.
    if ((f.sections || []).includes('other')) why.push('it changes parts of the flow outside its trigger, steps and connections');
  }
  // Round 3: a flow acts as its owner (its trigger subscription runs as the owner), so handing one over changes
  // who it acts as.
  if (f.set === 'workflows' && f.mode === 'own') why.push('it changes who owns the flow, and a flow acts as its owner');
  // A web resource's content is code that runs in the app (JOBS.md: "a script or web content in a view or form" is
  // admin). Its description alone is not.
  if (f.set === 'webresourceset' && (f.sections || []).includes('content')) why.push('it changes code that runs in the app (a web resource\'s content)');
  // A NEW web resource is new code in the app, whatever names it later (1.11.40).
  if (f.set === 'webresourceset' && f.mode === 'create') why.push('it adds code that runs in the app (a new web resource)');
  // Round 3: what a step, script, control or page can REACH (lib: stepPower, markupPower).
  for (const p of f.power || []) why.push(p);
  // A write sent as the flow writer (11/23/26) is an admin's, whatever else it is.
  if (f.act_as) why.push(`it is written as ${f.act_as}, not as you`);
  return { level: why.length ? 'admin' : 'develop', why };
}

function severityFor(f, warnRows) {
  const irreversible = [];
  const lasting = [];
  const what = `the ${f.noun} '${f.name}'`;
  // A web resource and a solution are removed in the maker portal, never by the toolkit (pool card #6j3QMf4JmpwGWCgJ).
  const PORTAL = 'it is removed in the maker portal';
  if (f.mode === 'create') {
    const made = `creates ${what}${f.set === 'workflows' ? ' (Off)' : ''}`;
    lasting.push(f.set === 'webresourceset' ? { text: made, removed: PORTAL } : made);
  }
  if (f.mode === 'create' && f.new_solution) lasting.push({ text: `creates the solution ${solutionText(f.new_solution)}`, removed: PORTAL });
  if (f.mode === 'delete') irreversible.push(`deletes ${what}${f.set === 'workflows' ? ' and its run history' : ''} (its full definition stays in the Write Log)`);
  if (f.set === 'workflows' && f.mode === 'update') {
    const live = ['trigger', 'concurrency', 'actions', 'connections'].filter((s) => f.sections.includes(s));
    if (f.live_on && live.length) irreversible.push(`changes the ${live.join(', ')} of ${what} while it is on; whatever it does before a revert stays done`);
    if (f.concurrency_added) irreversible.push(`adds trigger concurrency to ${what}, which the platform never lets anyone remove`);
    if ((f.sections || []).includes('other')) irreversible.push(`changes parts of ${what} outside its trigger, steps and connections (parameters, outputs or settings), shown in the detail`);
  }
  if (f.mode === 'on') irreversible.push(`turning on ${what} starts it running and acting as ${f.runs_as_text}`);
  if (f.set === 'webresourceset' && (f.sections || []).includes('content')) {
    irreversible.push(`publishes new code in ${what}, which runs at once for everyone who opens ${f.loaded_by && f.loaded_by.length ? names(f.loaded_by) : 'anything that loads it'}; whatever it does before a revert stays done`);
  }
  // A NEW web resource runs nowhere until a form or a page names it. One a form ALREADY names (a script that was
  // missing) runs the moment it is published (1.11.40).
  if (f.set === 'webresourceset' && f.mode === 'create' && f.loaded_by && f.loaded_by.length) {
    irreversible.push(`publishes new code in ${what}, which runs at once for everyone who opens ${names(f.loaded_by)}; whatever it does stays done`);
  }
  const drafts = (f.other_drafts || []).filter((n) => n !== LABELS_UNREAD);
  if (drafts.length) irreversible.push(`publishing ${f.table} also publishes unpublished edits to: ${names(drafts)}`);
  if ((f.other_drafts || []).includes(LABELS_UNREAD)) irreversible.push(`publishing ${f.table} may also publish unpublished edits to ${LABELS_UNREAD}`);
  // Sent as the flow writer (11/23/26): undo travels the same route (planComponentRevert carries act_as), so there is
  // no "undo writes as you" line any more; the flow is stamped by the app, which the summary says.
  return severity.assess({ count: 1, noun: 'components', lasting, irreversible, unproven: f.unproven || null }, { warnRows });
}

// What a change is, worked out from a live read and the definition to be written; plan and apply both use
// it, so apply never trusts the plan's own account of the change (blind review 10/7: a plan file edited by
// hand could otherwise lower the level it needs or the warnings it shows).
//   live      readComponent(...) or null (create)
//   written   the definition the write leaves (update: live + the body; create: the new definition) or null
// Returns { facts, diff, flow, typed }. READS ONLY.
function describe(dv, { mode, set, name, table, id, live, written, unproven, carried = null, extra = {}, me = null, rename = null }) {
  const spec = SETS[set];
  let diff = { sections: [], lines: [], detail: [] };
  if (mode === 'update') diff = diffComponent(set, live.definition, written);
  else if (mode === 'create') diff = { sections: [], lines: createLines(set, written, createBody(set, name, written, extra || {})), detail: set === 'webresourceset' ? newWebResource(written).detail : [] };
  diff.lines = [...diff.lines];
  // A rename (1.11.30) is its own section, first, so the person reads it before anything else.
  if (mode === 'update' && rename) diff = { ...diff, sections: ['name', ...diff.sections], lines: [`Name: '${rename.from}' -> '${rename.to}'`, ...diff.lines] };
  const power = [];
  if (set !== 'workflows' && (mode === 'update' || mode === 'create')) {
    const m = markupPower(set, live ? live.definition : null, written);
    power.push(...m.why);
    diff.lines.push(...m.lines);
  }
  let flow = null;
  if (set === 'workflows') {
    const cd = JSON.parse((written || live.definition).clientdata || '{}');
    const ra = runsAs(dv, cd);
    if (mode === 'update' || mode === 'create') {
      // Every step a create adds, and every step an update adds or changes, judged by what it can reach.
      const steps = mode === 'create'
        ? [...walkActions(flowDef(cd).def.actions).entries()].map(([k, x]) => ({ name: k, facts: actionFacts(x.a) }))
        : (diff.steps || []);
      if (mode === 'create') for (const s of steps.slice(0, 12)) diff.lines.push(`  + ${actionText(s.name, s.facts)}`);
      for (const s of steps) power.push(...stepPower(s.name, s.facts, ra, me));
      const triggers = mode === 'create'
        ? Object.entries(flowDef(cd).def.triggers || {}).filter(([, t]) => obj(t)).map(([n, t]) => ({ name: n, facts: actionFacts(t) }))
        : (diff.trigger_steps || []);
      for (const t of triggers) power.push(...triggerPower(t.name, t.facts, ra, me));
    }
    let triggerRunas = null;
    if (mode === 'own' && id) {
      // What the trigger subscription runs as, shown with an owner change (round 3).
      triggerRunas = (dv.get(filterPath('callbackregistrations', 'name,runas', `name eq '${q(id)}'`)).value || []).map((c) => c.runas);
    }
    flow = {
      trigger_runas: triggerRunas,
      live_on: live ? live.statecode === 1 : false,
      runs_as: ra, runs_as_text: runsAsText(ra),
      trigger: Object.entries(flowDef(cd).def.triggers || {}).map(([n, t]) => triggerInfo(n, t)),
      trigger_changed: Boolean(diff.trigger_changed), concurrency_added: Boolean(diff.concurrency_added),
      connections: diff.connections || { added: [], swapped: [], removed: [] },
      concurrency_carried: carried,
      callers: mode === 'off' ? callersOf(dv, id) : null,
      owner: live ? live.owner : null,
    };
  }
  let loadedBy;
  if (set === 'webresourceset') {
    loadedBy = formsLoading(dv, name);
    diff.lines.push(loadedBy === null ? 'Loaded by: could not check which forms load it' : `Loaded by: ${loadedBy.length ? names(loadedBy) : 'no form names it'}`);
  }
  const drafts = draftState(dv, set, mode, id, table);
  const facts = {
    loaded_by: loadedBy || null,
    mode, set, noun: spec.noun, name, table, sections: diff.sections,
    live_on: flow ? flow.live_on : false, trigger_changed: flow ? flow.trigger_changed : false,
    connections_added: flow ? Boolean(flow.connections.added.length || flow.connections.swapped.length) : false,
    concurrency_added: flow ? flow.concurrency_added : false, runs_as_text: flow ? flow.runs_as_text : null,
    target_drafts: drafts.target.map((d) => d.name), other_drafts: drafts.others.map((d) => d.name),
    toolkit: toolkitTables(set, table, written || (live ? live.definition : {})),
    power: [...new Set(power)],
    state: live ? live.statecode : null, sensitive: mode === 'update' || mode === 'create' ? markupSensitive(set, live ? live.definition : null, written) : [],
    unproven: unproven || null,
  };
  return { facts, diff, flow };
}

// ---------- plan ----------

// A trigger change on a flow that is ON half-lands (live 10/31/26, recovery flow 5be9e73d, plans 20261031-193122-4b1a7df4
// and 20261031-193233-508efde1): Dataverse re-registers the trigger subscription as part of the save, which moves the
// flow's version, so the If-Match definition write is then refused (0x80060882) while the NEW trigger filter is already
// live and the saved definition still holds the OLD one. An actions-only change of an ON flow writes fine (same evening).
// So a trigger change is made on an OFF flow: three jobs, off, update, on. Plan and apply both refuse it (apply because
// the flow may have been turned on since the plan). Returns the reason, or null.
function liveTriggerRefusal(facts, name) {
  if (facts.set !== 'workflows' || facts.mode !== 'update' || !facts.live_on || !(facts.sections || []).includes('trigger')) return null;
  return `'${name}' is on, and changing the trigger of a flow that is on half-lands (the platform switches the live trigger, then refuses the saved definition). Turn it off first: three jobs, mode "off", this update, then mode "on". Nothing was written.`;
}

// The backstop for the same case at apply (10/31): a refused flow write whose trigger subscription changed between a
// read just before the write and a read after the refusal did change something live. Compared as read, never against
// this machine's clock (1.11.27 review F8). null = the subscription could not be read (F7: then it is NOT KNOWN).
function subscriptionStamp(dv, id) {
  try {
    const cb = dv.get(filterPath('callbackregistrations', 'callbackregistrationid,name,modifiedon,entityname,filteringattributes,filterexpression,message,scope,runas', `name eq '${q(id)}'`), { strong: true }).value;
    if (!Array.isArray(cb)) return null; // an answer with no list is not "no registrations"
    return canonical(cb.map((c) => [c.callbackregistrationid, c.modifiedon, c.entityname, c.filteringattributes, c.filterexpression, c.message, c.scope, c.runas].map((x) => (x === undefined ? null : x))).sort());
  } catch {
    return null;
  }
}

// What a subscription stamp says the trigger IS (table, column and row filter, event, scope, run-as), without which registration carries it or
// when it was made: two stamps with the same terms are the same trigger, registered again.
function subscriptionTerms(stamp) {
  return canonical(JSON.parse(stamp).map((c) => c.slice(2)).sort());
}

// After a flow write's exact tag was refused: may the same write go once more without it? null = no. Otherwise, what
// moved (REFUSED_BECAUSE words it):
//   'nothing'       R-1309 (11/16/26): the same tag, definition hash, state and owner, and the same trigger subscription.
//   'registration'  pool #L3Rj9WQwwHVW3G5v (10 of 25 updates on 12/21/26; ruled by Dylan 12/28/26): Power Automate
//                   registered the flow's own trigger again during our save, which moved the version before its own
//                   check. The name, definition, state and owner are as read and the trigger is the same one; only its
//                   registration, and so the tag, is new.
// A designer save moves the definition, a turn-off the state, a hand-over the owner, a rename the name (which the
// definition hash leaves out). Any of those, another trigger, or a read that fails is "no".
// Someone else's save looks the same while it is IN PROGRESS: the platform registers the trigger first and saves the
// definition after (1.11.61 review). So for 'registration' the flow is read, left alone for RESEND_SETTLE_MS and read
// again: the tag must be there, be a new one (the refused tag back = a stale read), and nothing may move in between. What
// is left is the moment between the last read and the write, and a save that takes longer than the wait.
const RESEND_SETTLE_MS = 10000;
function resendable(dv, set, id, live, etag, beforeHash, subBefore, sleep) {
  try {
    if (!live || !etag || subBefore === null) return null;
    const look = () => {
      const sub = subscriptionStamp(dv, id);
      if (sub === null) return null;
      const again = sub !== subBefore;
      if (again && subscriptionTerms(sub) !== subscriptionTerms(subBefore)) return null;
      const now = readComponent(dv, set, id, { strong: true });
      if (!now || !now.etag || (now.etag === etag) === again) return null;
      if (now.name !== live.name || now.statecode !== live.statecode) return null;
      if ((now.owner && now.owner.id) !== (live.owner && live.owner.id)) return null;
      if (hashDef(set, now.id, now.definition) !== beforeHash) return null;
      // JSON.parse reads two whole numbers past 2^53 as one, so with one that long the text itself must be the same
      if (/\d{16}/.test(now.definition.clientdata) && now.definition.clientdata !== live.definition.clientdata) return null;
      return { again, sub, etag: now.etag };
    };
    const first = look();
    if (!first) return null;
    if (!first.again) return 'nothing';
    sleep(RESEND_SETTLE_MS);
    const second = look();
    return second && second.sub === first.sub && second.etag === first.etag ? 'registration' : null;
  } catch {
    return null;
  }
}

// After a refused flow write: what the live trigger and the flow look like now, in words that claim only what a fresh
// read shows (1.11.61 review: "the saved definition did not change" was said without reading it).
//   known   both subscription reads worked; moved = the registration is another one; terms = the trigger itself differs
//   now     the flow as read (what the log keeps as the after-state), null = it could not be read
//   same    its name and definition are the ones read before the write (null = not read); false also covers a write that
//           landed after all
//   saved   the sentence for `same`; also = what else is seen to have moved (on or off, the owner), or ''
function afterRefusal(dv, set, id, live, beforeHash, subBefore) {
  const sub = subscriptionStamp(dv, id);
  let now = null;
  let same = null;
  try {
    now = readComponent(dv, set, id, { strong: true });
    // an answer without the state, the name, the definition or the owner it had is half an answer: not read
    if (now && (now.statecode === null || now.name === null || !now.definition.clientdata || (live.owner && !now.owner))) now = null;
    if (now) same = now.name === live.name && hashDef(set, now.id, now.definition) === beforeHash;
  } catch { now = null; same = null; }
  const known = subBefore !== null && sub !== null;
  const also = !now ? '' : `${now.statecode === live.statecode ? '' : ` It is now ${now.statecode === 1 ? 'on' : 'off'}.`}${(now.owner && now.owner.id) === (live.owner && live.owner.id) ? '' : ` Its owner is now ${now.owner ? now.owner.name : 'nobody'}.`}`;
  return {
    known, moved: known && sub !== subBefore, terms: known && subscriptionTerms(sub) !== subscriptionTerms(subBefore), now, same, also,
    // turned on or off meanwhile: that alone moves the registration, so nothing is said to be partly written
    turned: now && now.statecode !== live.statecode ? (now.statecode === 1 ? 'on' : 'off') : null,
    saved: same === true ? 'the saved definition did not change'
      : same === false ? 'the saved name or definition is not the one read before the write (someone else saved it, or this write landed after all)'
        : 'the flow could not be read, so it is NOT KNOWN whether the saved name or definition changed',
  };
}
const REFUSED_BECAUSE = {
  nothing: 'Dataverse refused the version check although nothing had moved',
  registration: "Dataverse refused the version check because Power Automate re-registered the flow's own trigger during the save",
};

// What PublishXml names after a write: that sitemap, that web resource, or the view's or form's table; a flow is not
// published. Plan and apply both build it from here (apply from the id it wrote).
function publishFor(set, id, table) {
  if (set === 'workflows') return null;
  if (set === 'sitemaps') return { sitemaps: [`{${id}}`] };
  // A plan for a NEW web resource has no id yet; apply builds this again from the id it wrote (1.11.40).
  if (set === 'webresourceset') return { webresources: id ? [`{${id}}`] : [] };
  if (tableless(set, table)) return { dashboards: [`{${id}}`] };
  return { entities: [table] };
}

function title(plan) {
  const c = plan.component;
  const on = c.table ? ` (${c.table})` : '';
  const what = `the ${c.noun} '${c.name}'${on}`;
  // The headline is what Claude Code's prompt shows, so it says whose name the write carries (11/23/26: "written as
  // # SBRM Toolkit Flow Writer (runs as SBRM App Admin)").
  const as = plan.act_as ? `, written as ${asText(plan.act_as)}` : '';
  if (plan.mode === 'create') return `Create ${what} in the ${plan.app}${c.noun === 'flow' ? ', Off,' : ''} in solution ${plan.solution.name}${plan.solution.create ? ' (a new solution, made by this change)' : ''}${as}`;
  if (plan.mode === 'update') return `Change ${what} in the ${plan.app}${as}`;
  if (plan.mode === 'on') return `Turn on ${what} in the ${plan.app}${as}`;
  if (plan.mode === 'off') return `Turn off ${what} in the ${plan.app}${as}`;
  if (plan.mode === 'own') return `Hand ${what} in the ${plan.app} over to ${plan.owner_to.name}`;
  return `Delete ${what} from the ${plan.app}`;
}

// The would-be log entry, for the size check (the entry must fit one Write Log row, DESIGN.md §10e).
function entryFor(plan, { time, planId, person, outcome, rows }) {
  return {
    time, plan_id: planId, person, env: plan.env, app: plan.app,
    table: `${plan.component.set}${plan.component.table ? ` (${plan.component.table})` : ''}`.slice(0, 100),
    // sections: what the change changed, so a later `proven_in` can be checked as the SAME change (lib/proven.js).
    mode: 'component', action: plan.mode, component: plan.component, sections: plan.diff.sections, source: plan.source, reason: plan.reason, approval: 'prompt',
    left_out: [], headline: title(plan), outcome, rows, reverts_plan_id: plan.reverts_plan_id || null,
    // Whose name the write was ASKED to carry (review F11, 11/19): the request, so it also stands on a cancelled or
    // refused entry; what the flow read back as is on the row (`written_as`), and only when something was written.
    // `person` above is always who approved it. `via: "flow_writer"` (11/23/26) marks the route revert travels again;
    // an entry from the 11/19 on-behalf-of slice has no `via` and is undone as the person.
    ...(plan.act_as ? { requested_as: { via: ACT_AS, writer: { ...plan.act_as.writer }, runs_as: { id: plan.act_as.runs_as.id, name: plan.act_as.runs_as.name, email: plan.act_as.runs_as.email } } } : {}),
  };
}

function changesFor(plan) {
  return plan.diff.lines.map((l) => ({ label: plan.component.noun, new_text: l }));
}

async function planComponent(dv, job, ctx) {
  return planCore(dv, job, ctx, {});
}

async function planCore(dv, job, { envs, access, warnRows = severity.DEFAULT_WARN_ROWS, readEnv, flowWriterClientId = null }, { revertOf = null } = {}) {
  const envInfo = envs[job.env];
  const spec = SETS[job.component.set];
  const set = job.component.set;
  const identity = whoAmI(dv);
  if (!identity.email) throw new PlanRefused(['could not read your email from Dataverse; access cannot be checked'], 'no_identity');
  const accessList = resolveAccess(access, dv, job.env);
  const acc = accessFor(accessList, identity.email, job.env);
  if (!atLeast(acc.level, 'develop')) {
    throw new PlanRefused([`changing the app (views, forms, sitemaps, flows) takes develop access in the ${envInfo.name}; ${identity.fullname} has ${acc.level}. Ask Dylan if this should change.`],
      atLeast(acc.level, 'write') ? 'not_permitted' : 'access_read');
  }

  let live = null;
  let solution = null;
  let table = null;
  let after = null;
  let carried = null;
  let rename = null;
  if (job.mode === 'create') {
    const s = readSolution(dv, envInfo, job.solution, job.solution_friendlyname || null);
    if (s.why) throw new PlanRefused([s.why], s.code);
    solution = s.solution;
    table = spec.table ? job.definition[spec.table] : null;
    if (table && !tableFields(dv, table)) throw new PlanRefused([`there is no table "${table}" in the ${envInfo.name}`], 'table_missing');
    if (existingByName(dv, set, job.component.name, table).length) {
      throw new PlanRefused([`a ${spec.noun} named '${job.component.name}'${table ? ` on ${table}` : ''} already exists in the ${envInfo.name}; this never makes a second (change that one instead)`], 'invalid_job');
    }
    after = Object.fromEntries(spec.fields.map((f) => [f, blank(job.definition[f]) ? null : job.definition[f]]));
  } else {
    live = readComponent(dv, set, job.component.id);
    if (!live) throw new PlanRefused([`there is no ${spec.noun} ${job.component.id} in the ${envInfo.name}`], 'invalid_job');
    if (live.managed) throw new PlanRefused([`'${live.name}' is a MANAGED ${spec.noun} (Microsoft's or a vendor's layer); managed components are never changed (the change rules). Make our own copy instead.`], 'not_permitted');
    if (set === 'workflows' && live.category !== 5) throw new PlanRefused([`'${live.name}' is not a cloud flow (category ${live.category}); business rules and classic workflows are changed in the maker portal`], 'invalid_job');
    if (set === 'webresourceset' && !has(TEXT_WEB_RESOURCE, live.restype)) {
      throw new PlanRefused([`'${live.name}' is a web resource of type ${live.restype} (not text); only text web resources (${Object.values(TEXT_WEB_RESOURCE).join(', ')}) are changed here. Change it in the maker portal.`], 'not_permitted');
    }
    if (String(live.name || '').trim() !== job.component.name) {
      throw new PlanRefused([`the job calls this ${spec.noun} '${job.component.name}', but ${job.component.id} is named '${live.name}'. Check the id.`], 'invalid_job');
    }
    let now;
    try {
      now = hashDef(set, live.id, live.definition);
    } catch (e) {
      throw new PlanRefused([`the live definition of '${live.name}' could not be read: ${e.message}`], 'engine_bug');
    }
    if (now !== job.snapshot_hash) {
      throw new PlanRefused([revertOf
        ? `'${live.name}' has changed since plan ${revertOf} wrote it, so a revert would overwrite someone's later change. Read it again and decide what it should be.`
        : `the live definition of '${live.name}' has changed since the snapshot this job was built from (snapshot ${job.snapshot_hash.slice(0, 12)}, live now ${now.slice(0, 12)}). Read it again and rebuild the change.`], 'snapshot_moved');
    }
    table = live.table;
    if (job.mode === 'update') {
      after = { ...live.definition, ...job.definition };
      if (set === 'workflows' && live.definition.clientdata) {
        const cd = JSON.parse(after.clientdata);
        carried = carryConcurrency(JSON.parse(live.definition.clientdata), cd);
        if (carried) after.clientdata = JSON.stringify(cd);
      }
      // A rename to the name it already has (exactly) is no rename; a change of case alone is one.
      if (job.rename && job.rename !== String(live.name || '').trim()) rename = { from: live.name, to: job.rename };
      if (sameDef(set, live.definition, after) && !rename) {
        throw new PlanRefused([carried
          ? `the only difference is trigger concurrency, which the platform never lets anyone remove once set (a live finding), so '${live.name}' cannot go back further than it is now`
          : job.rename ? `'${live.name}' already has this definition and this name (nothing to change)` : `'${live.name}' already has this definition (nothing to change)`], 'every_row_refused');
      }
      if (rename) {
        const clash = nameClash(set, rename.to, live, nameTaken(dv, set, rename.to, live));
        if (clash) throw new PlanRefused([clash], 'invalid_job');
      }
    }
  }

  // A plain-text secret in the flow, before or after, is never copied into a plan, a pop-up or the Write Log
  // (round 3). Checked first, so no later step stores or prints the definition.
  if (set === 'workflows') {
    const where = secretsIn(live ? live.definition : null, after);
    if (where.length) throw new PlanRefused([secretRefusal(where)], 'invalid_job');
  }

  // Mode-specific checks.
  let ownerTo = null;
  if (job.mode === 'on' && live.statecode === 1) throw new PlanRefused([`'${live.name}' is already on`], 'every_row_refused');
  if (job.mode === 'off' && live.statecode !== 1) throw new PlanRefused([`'${live.name}' is already off`], 'every_row_refused');
  if (job.mode === 'delete' && set === 'workflows' && live.statecode === 1) throw new PlanRefused([`'${live.name}' is on; turn it off first (a separate approval), then delete it`], 'invalid_job');
  if (job.mode === 'own') {
    if (live.owner && live.owner.id === job.owner) throw new PlanRefused([`'${live.name}' is already owned by ${live.owner.name}`], 'every_row_refused');
    let u;
    try { u = dv.get(`systemusers(${job.owner})?$select=fullname,isdisabled`); } catch (e) {
      if (!(e instanceof DataverseError)) throw e;
      throw new PlanRefused([`there is no user ${job.owner} in the ${envInfo.name}`], 'invalid_job');
    }
    if (u.isdisabled) throw new PlanRefused([`${u.fullname} is a disabled user; a flow owned by them stops working`], 'invalid_job');
    ownerTo = { id: job.owner, name: u.fullname };
  }

  // A form's fields must exist on its table, so the publish cannot fail on a missing column (DESIGN.md §10b). A
  // dashboard has no table (1.11.30).
  if (set === 'systemforms' && after && !tableless(set, table)) {
    const have = tableFields(dv, table);
    if (!have) throw new PlanRefused([`there is no table "${table}" in the ${envInfo.name}`], 'table_missing');
    const missing = formFields(after.formxml).filter((f) => !have.has(f));
    if (missing.length) throw new PlanRefused([`the form names field(s) that ${table} does not have: ${missing.join(', ')}`], 'invalid_job');
  }

  // Flow notes (the app developer, 9/25/26, carried from the earlier Python component tool check_notes): a changed
  // trigger carries a changed note, and an added step of a kind that can fail carries a note. Not on a revert.
  if (set === 'workflows' && after && !revertOf) {
    const nd = flowDef(JSON.parse(after.clientdata)).def;
    const od = live ? flowDef(JSON.parse(live.definition.clientdata || '{}')).def : { triggers: {}, actions: {} };
    const bad = [];
    for (const [n, t] of Object.entries(nd.triggers || {})) {
      const o = (od.triggers || {})[n];
      if (job.mode === 'create' && !t.description) bad.push(`trigger ${n} needs a note (its description, at most 256 characters)`);
      if (o && canonical(triggerCore(o)) !== canonical(triggerCore(t)) && (o.description || '') === (t.description || '')) bad.push(`trigger ${n} changed but its note did not: say what changed, why, and where the docs are`);
    }
    const old = walkActions(od.actions);
    const bare = [...walkActions(nd.actions).entries()].filter(([k, x]) => !old.has(k) && !x.a.description && (job.mode === 'create' || NOTE_TYPES.has(x.a.type))).map(([k]) => k);
    if (bare.length) bad.push(`added step(s) with no note: ${names(bare, 6)}`);
    if (bad.length) throw new PlanRefused(bad, 'invalid_job');
  }

  // The change as the engine sees it: the diff, who a flow runs as, the drafts it would touch.
  const createExtra = job.mode === 'create' ? Object.fromEntries(Object.entries(job.definition).filter(([k]) => !spec.fields.includes(k))) : null;
  const { facts, diff, flow } = describe(dv, {
    mode: job.mode, set, name: live ? live.name : job.component.name, table, id: live ? live.id : null, live, written: after, carried, extra: createExtra,
    me: identity.systemuserid, rename,
  });
  facts.new_solution = solution && solution.create ? solution : null; // 1.11.41
  if (facts.target_drafts.length) throw new PlanRefused([draftRefusal(live.name)], 'invalid_job');

  if (flow) {
    const missing = flow.runs_as.filter((r) => r.missing).map((r) => r.logical || r.key);
    if (missing.length && (job.mode === 'create' || job.mode === 'update' || job.mode === 'on')) {
      throw new PlanRefused([`the definition names connection reference(s) that do not exist in the ${envInfo.name}: ${missing.join(', ')}`], 'invalid_job');
    }
    if (job.mode === 'create' || job.mode === 'on') {
      const dead = flow.runs_as.filter((r) => !r.invoker && !r.missing && (!r.connected || !r.active)).map((r) => r.logical);
      if (dead.length) throw new PlanRefused([`connection reference(s) ${dead.join(', ')} are inactive or have no connection; the flow could not run`], 'invalid_job');
    }
  }

  // Sent as the flow writer (11/23/26): admin, an existing cloud flow (update, on, off), on the connections of ONE
  // listed service account, by the environment's ONE listed flow writer, which this computer is set up to sign for.
  // Checked before the level so a non-admin is told plainly it is an admin's.
  let actAs = null;
  if (job.act_as) {
    if (!atLeast(acc.level, 'admin')) {
      throw new PlanRefused([`sending a flow change as the flow writer takes admin access in the ${envInfo.name}; ${identity.fullname} has ${acc.level}. Ask Dylan.`], 'not_permitted');
    }
    if (set !== 'workflows' || !ACT_AS_MODES.has(job.mode) || !live || live.category !== 5) {
      throw new PlanRefused([`only an existing cloud flow's update, on or off is sent as the flow writer${live && set === 'workflows' ? ` ('${live.name}' is category ${live.category})` : ''}`], 'invalid_job');
    }
    const cid = typeof flowWriterClientId === 'function' ? flowWriterClientId() : flowWriterClientId;
    const t = flowWriterRoute(dv, flow, accessList, job.env, identity, envInfo.name, cid, isDevCopy(envs, job.env), teamRolesOf(envs, job.env));
    if (t.why) throw new PlanRefused([t.why], 'not_permitted');
    actAs = t.act;
    facts.act_as = asText(actAs);
  }

  // Intent: the sections Claude said change, against the engine's own diff (the §6b.1 rule).
  if (job.mode === 'update' && !revertOf) {
    const said = [...job.intent.changed].sort();
    const got = [...diff.sections].sort();
    if (canonical(said) !== canonical(got)) {
      throw new PlanRefused([`intent does not match the change: intent says ${said.join(', ')}; the definition changes ${got.join(', ') || 'nothing'}`], 'intent_mismatch');
    }
  }

  // Tried in the dev copy first? Only if the cited plan was THIS change (blind review 10/7: any applied plan
  // id used to silence the line): same kind of component, same name, same mode, the same sections changed.
  const matches = (e) => sameChange({ set, name: job.component.name, mode: job.mode, sections: diff.sections, diff, after, rename: rename ? rename.to : null }, e);
  facts.unproven = job.mode === 'create' ? null : unprovenPhrase({ env: job.env, envs, provenIn: job.proven_in, readEnv, matches });
  const need = needFor(facts);
  if (!atLeast(acc.level, need.level)) {
    throw new PlanRefused([`this change takes admin access in the ${envInfo.name} because ${need.why.join(', and ')}; ${identity.fullname} has ${acc.level}. Ask Dylan.`], 'not_permitted');
  }
  const onTrigger = liveTriggerRefusal(facts, live ? live.name : job.component.name);
  if (onTrigger) throw new PlanRefused([onTrigger], 'invalid_job');

  const plan = {
    contract: CONTRACT, kind: 'component', env: job.env, host: envInfo.host, app: envInfo.name, mode: job.mode,
    source: job.source, reason: job.reason, intent: job.intent, identity, access: acc.level, cli_version: dv.cliVersion || null,
    severity: severityFor(facts, warnRows), refused: [],
    component: { set, id: live ? live.id : null, name: job.component.name, noun: spec.noun, table },
    facts, need: need.level, need_why: need.why,
    before: stateOf(live), before_hash: live ? job.snapshot_hash : null,
    after_definition: after, sent_fields: job.mode === 'update' ? Object.keys(job.definition).concat(carried && !job.definition.clientdata ? ['clientdata'] : []) : null,
    rename,
    create_extra: createExtra,
    solution, owner_to: ownerTo, diff, flow,
    publish: ['update', 'create'].includes(job.mode) ? publishFor(set, live ? live.id : null, table) : null,
    proven_in: job.proven_in || null,
    reverts_plan_id: revertOf || null,
    act_as: actAs,
  };
  // The log keeps the whole definition before and after; if that would not fit one Write Log row, refuse
  // rather than log less (ruled 10/7, §8f).
  const probe = entryFor(plan, {
    time: new Date().toISOString(), planId: '00000000-000000-00000000', person: identity, outcome: 'applied with problems',
    // Round 4 review F2: the probe carries what apply adds to the row (sent_fields, written_as), and HEADROOM covers the
    // notes and outcome words apply may add, so a change the probe admits is never trimmed in the real row.
    rows: [{ name: plan.component.name, id: plan.component.id || '00000000-0000-0000-0000-000000000000', outcome: 'written', changes: changesFor(plan), before: plan.before, after: { ...(plan.before || {}), definition: after || (plan.before || {}).definition },
      ...(Array.isArray(plan.sent_fields) ? { sent_fields: [...plan.sent_fields] } : {}),
      ...(actAs ? { written_as: { via: ACT_AS, writer: { ...actAsView(actAs).writer }, runs_as: { ...actAsView(actAs).runs_as }, approved_by: '00000000-0000-0000-0000-000000000000', read_back: { by: '00000000-0000-0000-0000-000000000000', on_behalf_by: '00000000-0000-0000-0000-000000000000' } } } : {}) }],
  });
  const size = entryText(probe).length;
  if (size + ENTRY_HEADROOM > MAX_ENTRY) {
    throw new PlanRefused([`this change's log entry (the full definition before and after) would be ${size} characters, over the ${MAX_ENTRY - ENTRY_HEADROOM} one Write Log row holds with room for the apply's notes. The log never keeps less (ruled 10/7); this change is made in the maker portal.`], 'too_big');
  }
  return plan;
}

// ---------- the pop-up ----------

function undoLine(plan) {
  const n = plan.component.noun;
  // Sent as the flow writer (11/23/26): undo is planned with the same route, so it is sent as the flow writer too.
  if (plan.act_as) {
    // Review 11/30 F7/F11: the undo is sent as the flow writer again, never as the person, so it needs a computer whose
    // flow writer is set up (and its certificate valid); say so at the Yes.
    const by = ` (sent as ${actAsView(plan.act_as).writer.name} again, from a computer with the flow writer set up and its certificate still valid; never as you)`;
    if (plan.mode === 'update') return `Can be undone with revert${by}: the definition before this change is kept in full in the Write Log. Anything the flow does before then stays done.`;
    if (plan.mode === 'on') return `Can be undone with revert${by}: it turns it back off. Anything it does while on stays done.`;
    return `Can be undone with revert${by}: it turns it back on.`;
  }
  if (plan.mode === 'update') return `Can be undone with revert: the definition before this change is kept in full in the Write Log.${plan.component.set === 'workflows' ? ' Anything the flow does before then stays done.' : ''}`;
  if (plan.mode === 'create' && plan.component.set === 'webresourceset') return `Undo cannot remove the new ${n}; it is removed in the maker portal.`;
  if (plan.mode === 'create') return plan.component.set === 'workflows' ? 'Undo turns the flow off; it is not deleted (only an admin delete removes it).' : `Undo cannot remove the new ${n}; only an admin delete can.`;
  if (plan.mode === 'on') return 'Can be undone with revert (turns it back off). Anything it does while on stays done.';
  if (plan.mode === 'off') return 'Can be undone with revert (turns it back on).';
  if (plan.mode === 'own') return `Can be undone with revert (hands it back to ${plan.before.owner ? plan.before.owner.name : 'the previous owner'}).`;
  return `Cannot be undone with revert. The ${n}'s full definition is kept in the Write Log; bringing it back is a rebuild.`;
}

function componentHeadline(plan) {
  return title(plan);
}

function componentSummary(plan) {
  const out = [...severity.block(plan.severity), title(plan), ''];
  if (plan.mode === 'update' || plan.mode === 'create') for (const l of plan.diff.lines) out.push(`  ${l}`);
  if (plan.flow) {
    out.push(`  Runs as: ${plan.flow.runs_as_text}`);
    const aa = actAsView(plan.act_as);
    if (aa) {
      // Not checked at plan time whether each connection IS shared with the app (round 3 F4; PLAN.md "Not built"): the
      // prompt says what is needed, and Power Automate refuses a flow whose connections are not shared.
      out.push(`  Written as: ${asText(aa)}. The change is sent with the flow writer app's own sign-in, on ${aa.runs_as.name}'s connections;`);
      out.push(`  Dataverse will show the flow modified by ${aa.writer.name}, not by you. The Write Log names you as the one who approved it.`);
    }
    if (plan.flow.concurrency_carried) out.push(`  Trigger concurrency (${concText(plan.flow.concurrency_carried)}) is kept: the platform never lets it be removed.`);
    if (plan.mode === 'update') out.push(plan.flow.live_on ? '  The flow is ON: the change applies from its next run.' : '  The flow is off.');
    if (plan.mode === 'off') {
      out.push('  It stops running: nothing it watches for is acted on until it is turned back on.');
      if (plan.flow.callers === null) out.push('  Could not check which flows call it.');
      else if (plan.flow.callers.length) out.push(`  Flows that call it will fail while it is off: ${names(plan.flow.callers)}`);
    }
    if (plan.mode === 'on') {
      out.push(aa
        // Round 4 F6: no claim about what Power Automate requires of a share (T4/T5 settle it); only what is true.
        ? `  It is turned on by ${aa.writer.name}, on ${aa.runs_as.name}'s connections.`
        : `  Only the owner of its connections (${plan.flow.runs_as_text}) can turn it on; if Power Automate refuses, they turn it on themselves.`);
    }
  }
  if (plan.mode === 'own') {
    out.push(`  Owner: ${plan.before.owner ? plan.before.owner.name : 'unknown'} -> ${plan.owner_to.name}`);
    const ra = plan.flow && plan.flow.trigger_runas;
    out.push(`  A flow acts as its owner: from now on it acts as ${plan.owner_to.name}${ra && ra.length ? ` (its trigger subscription: runas ${[...new Set(ra)].join(', ')})` : ' (it has no trigger subscription now)'}.`);
  }
  if (plan.publish) out.push(`  Published after the change (${plan.publish.entities ? `the ${plan.component.table} table only` : plan.publish.webresources ? 'this web resource only' : plan.publish.dashboards ? 'this dashboard only' : 'this sitemap only'}).`);
  out.push('', `  ${undoLine(plan)}`, '', `Reason given: ${plan.reason}`);
  return out.join('\n');
}

function componentDetail(plan, { id } = {}) {
  const c = plan.component;
  const out = [...severity.block(plan.severity), title(plan), '', `Requested by: ${plan.identity.fullname} (${plan.identity.email})`, `Reason given: ${plan.reason}`, `Made by: ${plan.source}`];
  if (id) out.push(`Plan: ${id}`);
  if (plan.reverts_plan_id) out.push(`Undoes plan: ${plan.reverts_plan_id}`);
  out.push(`Component: ${c.set} ${c.id || '(new)'}${c.table ? `, table ${c.table}` : ''}`);
  if (plan.solution) out.push(`Solution: ${plan.solution.name} (${plan.solution.uniquename})${plan.solution.create ? ', created by this change' : ''}`);
  out.push(`Access needed: ${plan.need}${plan.need_why.length ? ` (${plan.need_why.join('; ')})` : ''}; ${plan.identity.fullname} has ${plan.access}`);
  if (plan.diff.sections.length) out.push(`Changes: ${plan.diff.sections.join(', ')}`);
  for (const p of (plan.facts && plan.facts.power) || []) out.push(`  admin because ${p}`);
  out.push('');
  for (const l of plan.diff.lines) out.push(`  ${l}`);
  for (const l of plan.diff.detail) out.push(l);
  if (plan.flow) {
    out.push('', `Runs as: ${plan.flow.runs_as_text}`);
    const aa = actAsView(plan.act_as);
    if (aa) out.push(`Written as: ${aa.writer.name} (application user ${aa.writer.id}, client id ${aa.writer.client_id}), runs as ${aa.runs_as.name} (${aa.runs_as.email}); approved by ${plan.identity.fullname}`);
    for (const r of plan.flow.runs_as) out.push(`  ${r.key}: ${r.invoker ? 'the person who runs it' : r.missing ? `MISSING (${r.logical})` : `${r.display} (${r.logical}), owner ${r.owner}${r.connected ? '' : ', NO CONNECTION'}${r.active ? '' : ', INACTIVE'}`}`);
    for (const t of plan.flow.trigger) out.push(`Trigger ${t.name}: ${triggerText(t)}`);
    if (plan.flow.owner) out.push(`Flow owner: ${plan.flow.owner.name}`);
  }
  if (plan.before_hash) out.push('', `Snapshot: ${plan.before_hash}`);
  return out.join('\n');
}

// ---------- apply ----------

function defaultSleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// What a plan may ask apply to write (round 3): an update sends only definition fields; a create sends the
// definition, the name, the fixed flow fields and the create extras validation allows. Anything else in a plan
// file was put there by hand, and apply refuses it (plan_tampered). CREATE_EXTRAS is declared with the sets, above.
const FLOW_CREATE_FIXED = ['category', 'type', 'primaryentity'];

function planShapeProblems(plan) {
  const c = plan && plan.component;
  if (!c || !has(SETS, c.set)) return ['an unknown kind of component'];
  if (!MODES.includes(plan.mode)) return [`the mode "${plan.mode}"`];
  const set = c.set;
  const fields = SETS[set].fields;
  const bad = [];
  // A rename (1.11.30): only on an update of a set that can be renamed, a one-line name within the column.
  const rn = plan.rename;
  if (rn !== null && rn !== undefined) {
    const max = SETS[set].nameMax;
    if (plan.mode !== 'update' || !max) bad.push('a new name');
    else if (!obj(rn) || typeof rn.to !== 'string' || !rn.to.trim() || rn.to !== rn.to.trim() || /[\r\n]/.test(rn.to) || rn.to.length > max || typeof rn.from !== 'string') bad.push('a new name that is not one line of text');
  }
  if (plan.mode === 'update') {
    if (!Array.isArray(plan.sent_fields) || (!plan.sent_fields.length && !rn)) bad.push('no field at all');
    else for (const f of plan.sent_fields) if (!fields.includes(f)) bad.push(`the field "${f}"`);
  }
  for (const k of Object.keys(plan.after_definition || {})) if (!fields.includes(k)) bad.push(`the definition key "${k}"`);
  if (plan.mode === 'create') for (const k of Object.keys(plan.create_extra || {})) if (!(CREATE_EXTRAS[set] || []).includes(k)) bad.push(`the create field "${k}"`);
  // A solution the plan says to MAKE (1.11.41): only on a create, a valid unique name, a one-line friendly name, a
  // publisher GUID (the environment's SBRM one, read at plan time and signed with the plan).
  const sol = plan.solution;
  if (sol && sol.create) {
    if (plan.mode !== 'create') bad.push('a new solution on something that is not a create');
    if (typeof sol.uniquename !== 'string' || !SOLUTION_NAME.test(sol.uniquename)) bad.push('a new solution with a bad unique name');
    if (typeof sol.name !== 'string' || !sol.name.trim() || /[\r\n]/.test(sol.name) || sol.name.length > 256) bad.push('a new solution with a bad friendly name');
    if (typeof sol.publisher !== 'string' || !GUID.test(sol.publisher)) bad.push('a new solution with no publisher GUID');
  }
  // Sent as the flow writer (11/23/26): a flow update, on or off only, the flow writer and the connection owner each
  // named by GUIDs and a name. Who they really are is read live again at apply.
  const aa = plan.act_as;
  if (aa !== null && aa !== undefined) {
    const named = (x, keys) => obj(x) && keys.every((k) => typeof x[k] === 'string' && GUID.test(x[k])) && typeof x.name === 'string' && x.name.trim().length > 0;
    if (set !== 'workflows' || !ACT_AS_MODES.has(plan.mode)) bad.push('a write sent as the flow writer on something that is not a flow update, on or off');
    else if (!obj(aa) || aa.via !== ACT_AS || !named(aa.writer, ['id', 'client_id']) || !named(aa.runs_as, ['id', 'object_id']) || typeof aa.runs_as.email !== 'string') {
      bad.push('a write sent as the flow writer whose identities are not named properly');
    }
  }
  // A new web resource (1.11.40): the same rules the job file was held to, on what the plan file now says.
  if (plan.mode === 'create' && set === 'webresourceset') {
    const x = plan.create_extra || {};
    if (!wrNameOk(c.name)) bad.push('a web resource name outside the naming rule');
    if (!Number.isInteger(x.webresourcetype) || !has(TEXT_WEB_RESOURCE, x.webresourcetype)) bad.push('a web resource type that is not text');
    else if (!wrExtOk(c.name, x.webresourcetype)) bad.push('a name that does not end in its type\'s extension');
    if (has(x, 'displayname') && (typeof x.displayname !== 'string' || !x.displayname.trim() || /[\r\n]/.test(x.displayname) || x.displayname.length > WR_DISPLAY_MAX)) bad.push('a display name that is not one line of text');
    const content = (plan.after_definition || {}).content;
    if (typeof content !== 'string' || !content || Buffer.from(content, 'base64').toString('base64') !== content || b64Text(content).text === null) bad.push('content that is not canonical base64 of text');
  }
  if (!bad.length && (plan.mode === 'update' || plan.mode === 'create')) {
    const allowed = new Set([...fields, ...(plan.mode === 'create' ? ['name', ...(CREATE_EXTRAS[set] || []), ...(set === 'workflows' ? FLOW_CREATE_FIXED : [])] : rn ? ['name'] : [])]);
    for (const k of Object.keys(bodyFor(plan))) if (!allowed.has(k)) bad.push(`the body key "${k}"`);
  }
  return [...new Set(bad)];
}

// The body of the one write.
function bodyFor(plan) {
  const set = plan.component.set;
  if (plan.mode === 'update') {
    const body = Object.fromEntries(plan.sent_fields.map((f) => [f, plan.after_definition[f]]));
    if (plan.rename) body.name = plan.rename.to;
    return body;
  }
  if (plan.mode === 'create') return createBody(set, plan.component.name, plan.after_definition, plan.create_extra || {});
  if (plan.mode === 'on') return { statecode: 1, statuscode: 2 };
  if (plan.mode === 'off') return { statecode: 0, statuscode: 1 };
  if (plan.mode === 'own') return { 'ownerid@odata.bind': `/systemusers(${plan.owner_to.id})` };
  return null;
}

// 403 ConnectionAuthorizationFailed (a live finding, verified 9/29/26): the platform lets only the owner of
// a flow's connections turn it on or hand it over. Said plainly, with who has to do it.
function isConnectionRefusal(e) {
  return /ConnectionAuthorizationFailed/i.test(`${e && e.code} ${e && e.message}`);
}

// Power Automate's message as it came, on one line, trimmed (it carries ids, never a secret).
const paWords = (e) => String((e && e.message) || '').replace(/\s+/g, ' ').trim().slice(0, 600) || '(no message)';

function connectionRefusalText(plan) {
  // Sent as the flow writer (11/23/26; round-2 review F4 of the 11/19 slice): the refusal is NOT "do it as them by
  // hand"; the likely cause is a connection of the owner's not shared with the app (flow_writer/SHARES.md).
  if (plan.act_as && plan.act_as.writer) {
    const act = plan.mode === 'off' ? 'turn this flow off' : plan.mode === 'on' ? 'turn this flow on' : 'save this flow';
    return `Power Automate refused the write sent as ${plan.act_as.writer.name} (the flow runs as ${plan.act_as.runs_as.name}): it did not let the flow writer ${act}. Nothing changed. The usual cause is a connection of ${plan.act_as.runs_as.name}'s that is not shared with the flow writer ("Can use"). Read the flow before planning again, and tell Dylan.`;
  }
  const who = plan.flow ? plan.flow.runs_as_text : 'the owner of its connections';
  // The act the plan tried (pool card #6j3hfFph8GwX2Qjr, 1.11.45: a refused edit of an Off flow said "turn this flow on").
  const ACTS = { own: 'hand this flow over', update: 'save a change to this flow', off: 'turn this flow off', create: 'save this flow', delete: 'delete this flow', on: 'turn this flow on' };
  const act = Object.prototype.hasOwnProperty.call(ACTS, plan.mode) ? ACTS[plan.mode] : 'change this flow';
  return `Power Automate refused: only the owner of this flow's connections (${who}) can ${act}. Nothing changed. `
    + `${who} signs in to Power Automate and does it there (then read it back). Sharing their connection with you is never the fix: it would let you act as them in any flow.`;
}

// Is the flow's trigger subscription live with the filter the definition declares? (the earlier Python component tool
// _trigger_live, Gate A #4 9/24/26: a saved definition is not a live trigger.) null = nothing to check.
// Round 3: the message, scope and runas are compared too, not only the filter and table. A trigger with no
// runas parameter registers runas 1 (read live in Donor App Dev 10/7: the QGiv intake flow's trigger has
// message 1 and scope 4 and no runas; its subscription reads message 1, scope 4, runas 1).
function checkSubscription(dv, plan, cd, sleep) {
  const hit = Object.entries(flowDef(cd).def.triggers || {}).find(([n, x]) => triggerInfo(n, x).dataverse);
  if (!hit) return null;
  const t = triggerInfo(hit[0], hit[1]);
  const p = hit[1].inputs.parameters;
  const norm = (s) => String(s || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean).sort().join(',');
  const want = {
    message: p['subscriptionRequest/message'], scope: p['subscriptionRequest/scope'],
    runas: p['subscriptionRequest/runas'] === undefined ? 1 : p['subscriptionRequest/runas'],
  };
  const off = (c) => {
    const why = [];
    if (norm(c.filteringattributes) !== norm(t.filter)) why.push(`filter ${c.filteringattributes || 'none'}`);
    if (c.entityname && c.entityname !== t.table) why.push(`table ${c.entityname}`);
    for (const k of ['message', 'scope', 'runas']) if (want[k] !== undefined && c[k] !== undefined && c[k] !== null && Number(c[k]) !== Number(want[k])) why.push(`${k} ${c[k]} (the definition says ${want[k]})`);
    return why;
  };
  let cb = [];
  for (let i = 0; i < 10; i += 1) { // re-registers within seconds; ~30 s ceiling, as the Python
    cb = dv.get(filterPath('callbackregistrations', 'name,entityname,message,scope,runas,filteringattributes,modifiedon,_ownerid_value', `name eq '${q(plan.component.id)}'`)).value || [];
    if (cb.length && cb.every((c) => !off(c).length)) break;
    if (i < 9) sleep(3000);
  }
  if (!cb.length) return { ok: false, why: `the trigger is not registered (no subscription for ${t.table}); turn the flow off and on in the designer, never Save` };
  const bad = cb.map(off).filter((w) => w.length);
  if (bad.length) return { ok: false, why: `the trigger is not live as the definition says (${t.table}, filter ${t.filter || 'none'}; registered: ${bad.map((w) => w.join(', ')).join('; ')}); turn the flow off and on in the designer, never Save` };
  return { ok: true, note: `trigger live on ${t.table}, filter ${t.filter || 'none'}, message ${want.message}, scope ${want.scope}, runas ${want.runas}` };
}

// A field as the read-back compares it. Saving a NEW view, Dataverse adds savedqueryid="<that view's id>" to the root
// <fetch> (live 10/23/26, plan 20261023-165142-37da2ab6; "read-back mismatch (fetchxml)" on a correct view). That one
// attribute, naming THIS view, is dropped on both sides; any other id still differs. Read-back only: the restore-point
// hash (normField) is unchanged, so plans made before this release still match.
function readBackField(set, field, v, rid) {
  const n = normField(set, field, v);
  if (set !== 'savedqueries' || field !== 'fetchxml' || !n || n.n !== 'fetch') return n;
  const own = String(n.a.savedqueryid || '').replace(/[{}]/g, '').toLowerCase();
  if (!own || own !== String(rid || '').replace(/[{}]/g, '').toLowerCase()) return n;
  const a = { ...n.a };
  delete a.savedqueryid;
  return { ...n, a };
}

// H-1016 (live 10/18/26, plan 20261018-092942-6cd38bd9): the guest form saved and published with its new field, but the
// new cell's label read back as the field's display name ("Monthly Income", sent "Income (Monthly)"), so a write that
// landed was logged "not written". A formxml whose ONLY differences are label texts is written when the save landed
// (the read-back is not the form as it was before), and each label that came back different is named in a note. A
// plan that changed only labels and read back unchanged is still a mismatch; so is any other difference.
const labelsOf = (n, out = []) => {
  if (n && typeof n === 'object') {
    if (n.n === 'label' && n.a && 'description' in n.a) out.push(String(n.a.description));
    for (const c of n.c || []) labelsOf(c, out);
  }
  return out;
};
const withoutLabelText = (n) => (n && typeof n === 'object'
  ? { ...n, a: n.n === 'label' && n.a && 'description' in n.a ? { ...n.a, description: '' } : n.a, c: (n.c || []).map(withoutLabelText) }
  : n);
function labelOnlyDifference(plan, now, rid) {
  const got = readBackField('systemforms', 'formxml', now.definition.formxml, rid);
  const sent = readBackField('systemforms', 'formxml', plan.after_definition.formxml, rid);
  const before = plan.live_before && plan.live_before.definition ? readBackField('systemforms', 'formxml', plan.live_before.definition.formxml, rid) : null;
  if (!got || !sent || canonical(withoutLabelText(got)) !== canonical(withoutLabelText(sent))) return null;
  if (before && canonical(got) === canonical(before)) return null;
  const a = labelsOf(sent);
  const b = labelsOf(got);
  return a.map((x, i) => [x, b[i]]).filter(([x, y]) => x !== y);
}

const PUBLISH_SETTLE_TRIES = 6;
const PUBLISH_SETTLE_MS = 3000;

function readBack(dv, plan, rid, sleep) {
  const set = plan.component.set;
  const bad = [];
  const notes = [];
  if (plan.mode === 'delete') {
    // Gone only if Dataverse says it does not exist; any other read error is "could not confirm", never written.
    let still;
    try { still = readComponent(dv, set, rid); } catch (e) {
      bad.push(`could not confirm it is gone (${String(e.message).slice(0, 160)})`);
      return { after: null, bad, notes };
    }
    if (still) bad.push('it is still there');
    return { after: null, bad, notes };
  }
  let now = readComponent(dv, set, rid);
  if (!now) return { after: null, bad: ['it could not be read back'], notes };
  // An on / off sent as the flow writer (If-Match *): a definition that reads back different from the one approved moved
  // in the last moment around the write (review 11/30 round 2 F1/F8). A READ-BACK MISMATCH, never "written" (round 3
  // F2/F6: as a note it went only into the Write Log row and the apply printed OK): the flow may now run a definition
  // nobody approved, so the apply prints it and exits non-zero. Whether the platform rewrites a definition on
  // activation is unmeasured; live test T5 reads it (flow_writer\PLAN.md). Round 4: the same comparator as the
  // after-approval reads (flowDrift), so the OWNER is checked here too; the state is checked below.
  // Round 4 review (F3/F5/F11): an UPDATE sent as the app runs the comparator too (its R-1309 retry goes with If-Match *),
  // for the owner and the kind of flow; its definition is checked against what was sent, below, and its state too.
  if (plan.act_as && ['on', 'off', 'update'].includes(plan.mode) && plan.before_hash) {
    const wantState = plan.mode === 'on' ? 1 : plan.mode === 'off' ? 0 : now.statecode;
    const d = flowDrift({ ...now, id: rid }, { owner: plan.before && plan.before.owner, hash: plan.before_hash, wantState, set });
    if (plan.mode !== 'update' && d.edited) bad.push(`its definition read back different from the one approved (someone saved it around the write, or the platform rewrote it when it was turned ${plan.mode}); open it in the designer and check what it now runs`);
    const others = d.moved.filter((m) => !/^it is (on|off|in state)/.test(m)); // the state has its own line below
    if (others.length) bad.push(`${others.join('; ')} (changed around the write, sent as the flow writer); check who holds it now`);
  }
  if (plan.mode === 'update' || plan.mode === 'create') {
    const fields = plan.mode === 'update' ? plan.sent_fields : SETS[set].fields.filter((f) => !blank(plan.after_definition[f]));
    const offIn = (c) => fields.filter((f) => canonical(readBackField(set, f, c.definition[f], rid)) !== canonical(readBackField(set, f, plan.after_definition[f], rid)))
      .concat(plan.mode === 'update' && plan.rename && String(c.name || '') !== plan.rename.to ? ['name'] : []);
    let off = offIn(now);
    // F-1171 / F-1173 (live 11/5/26): a published view, form or sitemap reads back as it was BEFORE the save for a few
    // seconds after PublishXml (metadata reads lag a publish), so a change that landed was logged "not written" and its
    // stale after-state then blocked its own revert. A published component is re-read until it matches, up to ~18 s;
    // the settled read is the after-state. One that never matches is still a mismatch.
    for (let i = 0; off.length && plan.publish && i < PUBLISH_SETTLE_TRIES; i += 1) {
      sleep(PUBLISH_SETTLE_MS);
      const again = readComponent(dv, set, rid);
      if (!again) break;
      now = again;
      off = offIn(now);
    }
    if (set === 'systemforms' && off.includes('formxml')) {
      const labels = labelOnlyDifference(plan, now, rid);
      if (labels) {
        off = off.filter((f) => f !== 'formxml');
        notes.push(`a label read back different from the one sent: ${labels.map(([x, y]) => `"${x}" came back "${y}"`).join(', ')}; the rest of the form read back as sent, so the change landed. Check the label in the app`);
      }
    }
    if (off.length) bad.push(`the definition read back differs from what was sent (${off.join(', ')})`);
    if (plan.mode === 'create' && set === 'workflows' && now.statecode !== 0) bad.push(`the new flow is not off (statecode ${now.statecode})`);
    // A new web resource (1.11.40): its type and display name are sent beside the definition, so they are read back too.
    if (plan.mode === 'create' && set === 'webresourceset') {
      const x = plan.create_extra || {};
      // its name is its address in the app (1.11.40 review F5)
      if (String(now.name || '') !== plan.component.name) bad.push(`its name reads back '${now.name || ''}', not '${plan.component.name}'`);
      if (now.restype !== x.webresourcetype) bad.push(`its type reads back ${now.restype === null ? 'blank' : now.restype}, not ${x.webresourcetype}`);
      if (has(x, 'displayname') && String(now.display === null ? '' : now.display) !== x.displayname) bad.push(`its display name reads back '${now.display === null ? '' : now.display}', not '${x.displayname}'`);
    }
  }
  // Round 3: a flow the platform switched off (or on) while saving the definition is not "written": a save that
  // fails the platform's own validation can leave the flow off.
  if (plan.mode === 'update' && set === 'workflows' && plan.live_before
    && (now.statecode !== plan.live_before.statecode || now.statuscode !== plan.live_before.statuscode)) {
    bad.push(`the flow's state changed on save (statecode ${plan.live_before.statecode} -> ${now.statecode}, statuscode ${plan.live_before.statuscode} -> ${now.statuscode}); open it and run the Flow checker`);
  }
  if (plan.mode === 'on' && now.statecode !== 1) bad.push(`it is not on (statecode ${now.statecode})`);
  if (plan.mode === 'off' && now.statecode !== 0) bad.push(`it is not off (statecode ${now.statecode})`);
  if (plan.mode === 'own' && (!now.owner || now.owner.id !== plan.owner_to.id)) bad.push(`the owner is ${now.owner ? now.owner.name : 'unknown'}, not ${plan.owner_to.name}`);
  if (set === 'workflows' && now.statecode === 1 && (plan.mode === 'on' || plan.mode === 'update')) {
    const sub = checkSubscription(dv, { ...plan, component: { ...plan.component, id: rid } }, JSON.parse(now.definition.clientdata || '{}'), sleep);
    if (sub && !sub.ok) bad.push(sub.why);
    else if (sub) notes.push(sub.note);
  }
  return { after: stateOf(now), bad, notes };
}

// A write this computer gave up on (1.11.30, task #6hwXVXHPvrvGcp7r, 1.11.28 review F3): the CLI's client timeout
// (D-1240) can fire while Dataverse saves the change. As the records path does (CONTRACT.md section 5, lib/apply.js
// landedAfterTimeout), the component is re-read every 10 s for up to 2 minutes and the write is NEVER sent again.
// A view, form, sitemap or web resource is read in its UNPUBLISHED layer (a PATCH lands there; a plain GET shows the
// published one until the publish). A create is looked for by its name (the apply checked none existed). Returns
// { rid, note } when the change is there, else { outcome }: not there (may still land) or not readable (not known).
const TIMEOUT_POLL_MS = 10000;
const TIMEOUT_RECHECK_MS = 120000;
// A saved view, form, sitemap or web resource sits in its UNPUBLISHED layer: that one where there is one, else the live one.
function latestLayer(dv, set, rid, now) {
  if (set === 'workflows') return now;
  const spec = SETS[set];
  const sel = `${spec.id},${spec.name},${spec.fields.join(',')}`;
  const un = (dv.get(`${set}/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=${sel}&$filter=${encodeURIComponent(`${spec.id} eq ${rid}`)}`).value || [])[0];
  if (!un) return now;
  return { ...now, name: un[spec.name] === undefined ? now.name : un[spec.name], definition: Object.fromEntries(spec.fields.map((f) => [f, blank(un[f]) ? null : un[f]])) };
}
function landedNow(dv, plan, rid, table) {
  const set = plan.component.set;
  const spec = SETS[set];
  if (plan.mode === 'create') {
    const found = existingByName(dv, set, plan.component.name, table);
    if (!found.length) return null;
    const fid = String(found[0][spec.id]).toLowerCase();
    // A new web resource is code that apply then publishes (1.11.40 review F3): one found by its name is ours only if
    // its latest layer holds exactly the content and type this apply sent; anyone else's is never taken or published.
    if (set === 'webresourceset') {
      const sel = `${spec.id},name,webresourcetype,content`;
      const un = (dv.get(`${set}/Microsoft.Dynamics.CRM.RetrieveUnpublishedMultiple()?$select=${sel}&$filter=${encodeURIComponent(`${spec.id} eq ${fid}`)}`).value || [])[0];
      const row = un || dv.get(`${set}(${fid})?$select=${sel}`);
      const x = plan.create_extra || {};
      const same = row && row.webresourcetype === x.webresourcetype
        && canonical(readBackField(set, 'content', row.content, fid)) === canonical(readBackField(set, 'content', plan.after_definition.content, fid));
      if (!same) throw new Error(`a web resource named '${plan.component.name}' exists, but it does not hold what this apply sent (someone else's); it was not taken for this change or published`);
      return fid;
    }
    // Every other kind the same way (1.11.61 review round 5): a part someone else made under this name meanwhile is never taken.
    const live = readComponent(dv, set, fid);
    const got = live && latestLayer(dv, set, fid, live);
    const ours = got && spec.fields.filter((f) => !blank(plan.after_definition[f]))
      .every((f) => canonical(readBackField(set, f, got.definition[f], fid)) === canonical(readBackField(set, f, plan.after_definition[f], fid)));
    if (!ours) throw new Error(`a ${plan.component.noun} named '${plan.component.name}' exists, but it does not hold what this apply sent, so it was not taken for this change or published`);
    return fid;
  }
  if (plan.mode === 'delete') return readComponent(dv, set, rid) ? null : rid;
  let now = readComponent(dv, set, rid);
  if (!now) throw new Error('it no longer exists');
  if (plan.mode === 'on') return now.statecode === 1 ? rid : null;
  if (plan.mode === 'off') return now.statecode === 0 ? rid : null;
  if (plan.mode === 'own') return now.owner && now.owner.id === plan.owner_to.id ? rid : null;
  now = latestLayer(dv, set, rid, now);
  const same = plan.sent_fields.every((f) => canonical(readBackField(set, f, now.definition[f], rid)) === canonical(readBackField(set, f, plan.after_definition[f], rid)));
  const named = !plan.rename || String(now.name || '') === plan.rename.to;
  return same && named ? rid : null;
}

function landedAfterTimeout(dv, plan, rid, table, e, sleep, clock) {
  const why = String(e.message).slice(0, 300);
  const how = lostText(e);
  const noun = plan.component.noun;
  let last = null; // { rid } | { err }
  const start = clock();
  let final = false;
  for (let waited = 0; ; waited += TIMEOUT_POLL_MS) {
    try { last = { rid: landedNow(dv, plan, rid, table) }; } catch (x) { last = { err: x }; }
    if (last.rid) return { rid: last.rid, note: `${how}, but the change landed (re-read after it)` };
    if (final || waited >= TIMEOUT_RECHECK_MS) break;
    sleep(TIMEOUT_POLL_MS);
    if (clock() - start >= TIMEOUT_RECHECK_MS) final = true;
  }
  if (last.err) {
    return { outcome: `failed: ${how} and '${plan.component.name}' could not be re-read (${String(last.err.message).slice(0, 160)}), so whether the change landed is not known: read it before planning again (${why})` };
  }
  if (plan.mode === 'create') {
    return { outcome: `failed: ${how} and no ${noun} named '${plan.component.name}' had appeared after 2 minutes. It may still land: look for it before planning again (${why})` };
  }
  return { outcome: `failed: ${how} and the change was not on '${plan.component.name}' after 2 minutes. It may still land: read it before planning again (${why})` };
}

// Whose name a flow sent as the flow writer actually carries (11/23/26), read back on the PERSON's own connection
// after the write: the flow must read modified BY the flow writer's application user (and on behalf of nobody).
// Anything else is a read-back mismatch, never "written" (review F6 of the 11/19 slice), and a read that fails proves
// nothing, so it is a mismatch too (F1). Fills row.written_as and row.notes; returns the problems.
function landedAs(dv, mode, rid, actAs, me, row) {
  const lc = (v) => (v ? String(v).toLowerCase() : null);
  const w0 = actAs.writer;
  const base = { via: ACT_AS, writer: { ...w0 }, runs_as: { id: actAs.runs_as.id, name: actAs.runs_as.name }, approved_by: lc(me.systemuserid) };
  let w;
  try {
    w = dv.get(`workflows(${rid})?$select=_modifiedby_value,_modifiedonbehalfby_value`, { strong: true });
  } catch (e) {
    row.written_as = { ...base, read_back: null };
    row.notes.push(`sent as ${w0.name}; whose name the flow carries could not be read back (${e.message})`);
    return [`whose name the flow carries could not be read back, so it is not shown to be written as ${w0.name}`];
  }
  const by = lc(w._modifiedby_value);
  const onBehalf = lc(w._modifiedonbehalfby_value);
  row.written_as = { ...base, read_back: { by, on_behalf_by: onBehalf } };
  const asAsked = by === w0.id && !onBehalf;
  const who = (id) => (id === w0.id ? w0.name : id === lc(me.systemuserid) ? `${me.fullname} (you)` : id || 'nobody');
  row.notes.push(asAsked
    ? `written as ${w0.name}, on ${actAs.runs_as.name}'s connections (read back: modified by ${w0.name})`
    : `sent as ${w0.name}; the flow reads modified by ${who(by)}${onBehalf ? `, on behalf of ${who(onBehalf)}` : ''}`);
  return asAsked ? [] : [`the flow reads modified by ${who(by)}${onBehalf ? ` on behalf of ${who(onBehalf)}` : ''}, not by ${w0.name}`];
}

// Who a write is sent as, worked out from live reads: admin still, the flow's connection references still owned by ONE
// listed service account, the environment's flow writer still the app this computer signs for, and both the ones the
// plan named. Used at apply and AGAIN after the approval (review F8 of the 11/19 slice: the prompt can wait minutes, and
// removing the service or flowwriter row is the off switch). `flow` carries runs_as as just read. Throws ApplyRefused.
// `envs` (the toolkit's environment list) says whether this is a dev copy; without it the environment is NOT one
// (fail closed: System Customizer on the app user is then refused).
function actAsNow(dv, plan, flow, me, access, waited, envs = null) {
  const accessList = resolveAccess(access, dv, plan.env);
  const acc = accessFor(accessList, me.email, plan.env);
  const when = waited ? ' (changed while the approval was waiting)' : '';
  if (!atLeast(acc.level, 'admin')) throw new ApplyRefused(`sending a flow change as the flow writer takes admin access; you have ${acc.level}${when}. Nothing was written.`, 'access_revoked');
  const cid = typeof dv.flowWriterClientId === 'function' ? dv.flowWriterClientId() : null;
  const t = flowWriterRoute(dv, flow, accessList, plan.env, me, plan.app, cid, isDevCopy(envs, plan.env), teamRolesOf(envs, plan.env));
  if (t.why) throw new ApplyRefused(`${t.why.replace(/\.$/, '')}${when}. Nothing was written.`, 'not_permitted');
  const p = plan.act_as;
  if (t.act.runs_as.id !== String(p.runs_as.id).toLowerCase() || t.act.runs_as.object_id !== String(p.runs_as.object_id).toLowerCase()) {
    throw new ApplyRefused(`the account '${plan.component.name}' runs as changed since the plan (now: ${t.act.runs_as.name})${when}. Nothing was written; make a new plan.`, 'snapshot_moved');
  }
  if (t.act.writer.id !== String(p.writer.id).toLowerCase() || t.act.writer.client_id !== String(p.writer.client_id).toLowerCase()) {
    throw new ApplyRefused(`the flow writer changed since the plan (now: ${t.act.writer.name}, client id ${t.act.writer.client_id})${when}. Nothing was written; make a new plan.`, 'snapshot_moved');
  }
  return t.act;
}

async function applyComponent(plan, deps, { id, file, fs }) {
  const { access, envs = null, connect, confirm, now = new Date(), sleep = defaultSleep, clock = Date.now } = deps;
  if (planTooOld(plan, now, MAX_AGE_MS)) throw new ApplyRefused(STALE_TEXT, 'stale_plan');
  const dv = connect(plan.host);
  const me = whoAmI(dv);
  if (me.systemuserid !== plan.identity.systemuserid) throw new ApplyRefused(`this plan was made by ${plan.identity.fullname}; you are signed in as ${me.fullname}. Nothing was written.`, 'different_person');
  const accessList = resolveAccess(access, dv, plan.env);
  const acc = accessFor(accessList, me.email, plan.env);
  const shapeBad = planShapeProblems(plan);
  if (shapeBad.length) throw new ApplyRefused(`this plan file asks to write ${shapeBad.join(', ')}, which no plan of this kind writes. It was changed after it was made; make a new plan. Nothing was written.`, 'plan_tampered');
  const set = plan.component.set;

  // Re-check that what the plan read is still true.
  let live = null;
  let etag = null;
  if (plan.mode === 'create') {
    const sol = dv.get(filterPath('solutions', 'solutionid,ismanaged,_publisherid_value', `uniquename eq '${q(plan.solution.uniquename)}'`)).value || [];
    if (plan.solution.create) {
      // A new solution (1.11.41): it must still not exist; one made since the plan is someone else's.
      if (sol.length) throw new ApplyRefused(`the solution ${plan.solution.uniquename} now exists (made since the plan). Nothing was written; make a new plan.`, 'snapshot_moved');
    } else if (sol.length !== 1 || sol[0].ismanaged || String(sol[0].solutionid).toLowerCase() !== plan.solution.id) throw new ApplyRefused(`the solution ${plan.solution.uniquename} changed since the plan (gone, or now managed). Make a new plan.`, 'snapshot_moved');
    if (existingByName(dv, set, plan.component.name, plan.component.table).length) throw new ApplyRefused(`a ${plan.component.noun} named '${plan.component.name}' now exists in the ${plan.app}. Nothing was written.`, 'snapshot_moved');
  } else {
    live = readComponent(dv, set, plan.component.id);
    if (!live) throw new ApplyRefused(`'${plan.component.name}' no longer exists. Nothing was written.`, 'snapshot_moved');
    if (live.managed) throw new ApplyRefused(`'${plan.component.name}' is now managed; managed components are never changed.`, 'not_permitted');
    // Sent as the flow writer: it must STILL be a cloud flow, read now (review F3: only the plan checked).
    if (plan.act_as && (set !== 'workflows' || live.category !== 5)) throw new ApplyRefused(`'${plan.component.name}' is not a cloud flow (category ${live.category}), so nothing is sent as the flow writer. Nothing was written.`, 'not_permitted');
    let h = null;
    try { h = hashDef(set, live.id, live.definition); } catch { h = null; }
    if (h !== plan.before_hash) throw new ApplyRefused(`'${plan.component.name}' has changed since the plan (its definition no longer matches the snapshot). Nothing was written; make a new plan.`, 'snapshot_moved');
    if (plan.before && (live.statecode !== plan.before.statecode || (live.owner && plan.before.owner && live.owner.id !== plan.before.owner.id))) {
      // Only a flow's definition change survives its flow being switched since the plan, and then its
      // severity and level are worked out below on the new state (a flow turned on since now runs the change live).
      // Written as another account, even that is refused (review F4): the person approved a named account writing
      // a flow in the state and hands the plan showed.
      if (plan.mode !== 'update' || set !== 'workflows' || plan.act_as) {
        throw new ApplyRefused(`'${plan.component.name}' was turned on or off, or changed owner, since the plan. Nothing was written; make a new plan.`, 'snapshot_moved');
      }
    }
    etag = live.etag;
    if (!etag) throw new ApplyRefused('no version tag came back, so the write could not be protected. Nothing was written.', 'snapshot_moved');
    // A rename (1.11.30): the name is outside the hashed definition, so it is re-checked on its own, and the new
    // name must still be free.
    if (plan.rename) {
      if (String(live.name || '').trim() !== String(plan.rename.from || '').trim()) {
        throw new ApplyRefused(`'${plan.component.name}' was renamed since the plan (it is now '${live.name}'). Nothing was written; make a new plan.`, 'snapshot_moved');
      }
      const clash = nameClash(set, plan.rename.to, live, nameTaken(dv, set, plan.rename.to, live));
      if (clash) throw new ApplyRefused(`${clash} Nothing was written.`, 'snapshot_moved');
    }
  }

  // Everything the person approves is worked out AGAIN here, from the live re-read and the definition this
  // apply will write, never from the plan's own account of itself (blind review 10/7): the diff, who a flow
  // runs as, the drafts it touches, the level it needs, and the warnings. Only the
  // dev-copy line is carried from the plan (apply has no connection to the dev copy).
  const body = bodyFor(plan);
  const defBody = Object.fromEntries(Object.entries(body || {}).filter(([k]) => !(plan.rename && k === 'name')));
  const written = plan.mode === 'update' ? { ...live.definition, ...defBody } : plan.mode === 'create' ? plan.after_definition : null;
  const renameNow = plan.rename ? { from: live.name, to: plan.rename.to } : null;
  if (set === 'workflows') {
    const where = secretsIn(live ? live.definition : null, written);
    if (where.length) throw new ApplyRefused(secretRefusal(where), 'invalid_job');
  }
  const d = describe(dv, {
    mode: plan.mode, set, name: live ? live.name : plan.component.name, table: live ? live.table : plan.component.table,
    id: live ? live.id : null, live, written, unproven: plan.facts && plan.facts.unproven, carried: plan.flow ? plan.flow.concurrency_carried : null, extra: plan.create_extra || {},
    me: me.systemuserid, rename: renameNow,
  });
  d.facts.new_solution = plan.mode === 'create' && plan.solution && plan.solution.create ? plan.solution : null; // 1.11.41
  if (d.facts.target_drafts.length) throw new ApplyRefused(`${draftRefusal(live.name)}. Nothing was written.`, 'snapshot_moved');
  if (set === 'systemforms' && written && !tableless(set, d.facts.table)) {
    const have = tableFields(dv, d.facts.table);
    const missing = have ? formFields(written.formxml).filter((f) => !have.has(f)) : ['(the table could not be read)'];
    if (missing.length) throw new ApplyRefused(`the form names field(s) that ${d.facts.table} does not have: ${missing.join(', ')}. Nothing was written.`, 'snapshot_moved');
  }
  if (d.flow && plan.flow) {
    const owners = (list) => canonical((list || []).map((r) => [r.key, r.owner_id || null, Boolean(r.missing)]));
    if (owners(d.flow.runs_as) !== owners(plan.flow.runs_as)) throw new ApplyRefused(`the connections '${plan.component.name}' runs on changed since the plan (now: ${d.flow.runs_as_text}). Nothing was written; make a new plan.`, 'snapshot_moved');
  }
  // Sent as the flow writer (11/23/26): who owns the flow's connections, which app is the flow writer, whether this
  // computer signs for it and whether the person is still an admin are all worked out AGAIN here from live reads; the
  // plan's own `act_as` only has to agree with it.
  let actAs = null;
  if (plan.act_as) {
    actAs = actAsNow(dv, plan, d.flow, me, access, false, envs);
    d.facts.act_as = asText(actAs);
  }
  const need = needFor(d.facts);
  if (!atLeast(acc.level, need.level)) {
    throw new ApplyRefused(need.level === 'admin' && atLeast(acc.level, 'develop')
      ? `this change takes admin access because ${need.why.join(', and ')}; you have ${acc.level}. Nothing was written.`
      : `your access to the ${plan.app} is now ${acc.level}, not ${need.level}. Nothing was written.`, 'access_revoked');
  }
  // The flow may have been turned on since the plan: a trigger change on an ON flow is refused here too.
  const onTrigger = liveTriggerRefusal(d.facts, live ? live.name : plan.component.name);
  if (onTrigger) throw new ApplyRefused(onTrigger, 'snapshot_moved');
  const sevNow = severityFor(d.facts, plan.severity.warn_rows);
  if (severity.grew(plan.severity, sevNow)) {
    throw new ApplyRefused(['this change is more serious than when it was planned, so it is not shown for approval:', ...sevNow.lines.map((l) => `  ! ${l}`), 'Make a new plan.'].join('\n'), 'severity_grew');
  }

  const view = {
    ...plan, component: { ...plan.component, name: d.facts.name }, severity: sevNow, facts: d.facts, diff: d.diff, flow: d.flow,
    need: need.level, need_why: need.why, access: acc.level, act_as: actAs,
  };
  const answer = confirm({ summaryText: componentSummary(view), detailText: componentDetail(view, { id }), title: `SBRM: approve this app change in the ${plan.app}?`, view });
  const base = entryFor(view, { time: now.toISOString(), planId: id, person: me, outcome: 'cancelled', rows: [] });
  if (!answer.approved) return { entry: { ...base, outcome: 'cancelled', note: answer.note || null, rows: [] }, outcome: 'cancelled', person: me, dv, written: 0, rows: [], left_out: [] };

  // Drafts again, AFTER the approval and just before the write (round 3): the pop-up can stay open for
  // minutes, and an edit saved in the maker portal meanwhile would be overwritten (the target's) or published
  // along with this change (the table's) without the person having seen it.
  const again = draftState(dv, set, plan.mode, live ? live.id : null, d.facts.table, { labels: false });
  if (again.target.length) throw new ApplyRefused(`${draftRefusal(live.name)} (saved while the approval was waiting). Nothing was written.`, 'snapshot_moved');
  const newDrafts = again.others.map((x) => x.name).filter((n) => !d.facts.other_drafts.includes(n));
  if (newDrafts.length) {
    throw new ApplyRefused(`unpublished edits were saved while the approval was waiting, and publishing ${d.facts.table} now would publish them too: ${names(newDrafts)}. Nothing was written; make a new plan.`, 'severity_grew');
  }
  // A create's name, again (1.11.40 review F2): another writer may have made one with this name while the prompt was
  // open, and a create never makes a second.
  if (plan.mode === 'create' && existingByName(dv, set, plan.component.name, plan.component.table).length) {
    throw new ApplyRefused(`a ${plan.component.noun} named '${plan.component.name}' was made while the approval was waiting. Nothing was written.`, 'snapshot_moved');
  }
  if (plan.mode === 'create') {
    const solNow = dv.get(filterPath('solutions', 'solutionid,ismanaged', `uniquename eq '${q(plan.solution.uniquename)}'`)).value || [];
    if (plan.solution.create && solNow.length) {
      throw new ApplyRefused(`the solution ${plan.solution.uniquename} was made while the approval was waiting. Nothing was written; make a new plan.`, 'snapshot_moved');
    }
    // An existing solution is still the one the plan read (1.11.41 review F2; pre-existing for every create): the same
    // id, still unmanaged. One swapped for another of the same name while the prompt was open is refused.
    if (!plan.solution.create && (solNow.length !== 1 || solNow[0].ismanaged || String(solNow[0].solutionid).toLowerCase() !== plan.solution.id)) {
      throw new ApplyRefused(`the solution ${plan.solution.uniquename} changed while the approval was waiting (gone, replaced or now managed). Nothing was written; make a new plan.`, 'snapshot_moved');
    }
  }
  // A rename's clash, again (1.11.30 review F2): another component may have taken the name while the prompt was open.
  if (plan.rename) {
    const clash = nameClash(set, plan.rename.to, live, nameTaken(dv, set, plan.rename.to, live));
    if (clash) throw new ApplyRefused(`${clash} (taken while the approval was waiting). Nothing was written.`, 'snapshot_moved');
  }
  // Sent as the flow writer: admin, the service and flowwriter rows and who owns the flow's connection references are
  // read AGAIN after the approval (review F8), and that it is still the flow, in the state and hands, the prompt showed.
  if (plan.act_as) {
    // The token FIRST (review 11/30 F1/F9): signing in can take minutes (two Windows signings, the Entra call), so the
    // flow is re-read and its definition hash checked AFTER the sign-in, right before the one write, never before it.
    let who;
    try { who = await dv.flowWriterWhoAmI(); } catch (e) {
      // Either step can fail (round 3 F10): the sign-in itself, or the WhoAmI read after a good sign-in; the cause says which.
      throw new ApplyRefused(`the flow writer's sign-in check failed for this change (signing in, then the one WhoAmI read): ${e.message}. Nothing was written.`, 'flowwriter_unavailable');
    }
    // Still the flow, in the state, hands AND definition the prompt showed: the one comparator (flowDrift), run on BOTH
    // reads below (round 3 F1: the last read had checked only the definition; round 4: one check, every field, both reads).
    const sameFlow = (r) => {
      const d = flowDrift(r, { owner: live.owner, hash: plan.before_hash, wantState: live.statecode, set });
      if (d.moved.length) {
        throw new ApplyRefused(`'${plan.component.name}' was turned on or off, changed owner, or is no longer a cloud flow (changed while the approval was waiting: ${d.moved.join('; ')}). Nothing was written; make a new plan.`, 'snapshot_moved');
      }
      if (d.edited) {
        throw new ApplyRefused(`'${plan.component.name}' was edited while the approval was waiting (its definition no longer matches the snapshot). Nothing was written; make a new plan.`, 'snapshot_moved');
      }
      return r;
    };
    let nowLive = null;
    if (live) nowLive = sameFlow(readComponent(dv, set, plan.component.id));
    // Who owns the connection references is read from the definition this write leaves in place: the one it sends
    // (create, update) or the flow as just re-read (on, off).
    const cdNow = JSON.parse((written || nowLive.definition).clientdata || '{}');
    actAs = actAsNow(dv, plan, { runs_as: runsAs(dv, cdNow) }, me, access, true, envs);
    // The token minted above (the one fixed WhoAmI read, sent as the app, after the approval) must read as the flow
    // writer's application user just re-read; a token for anyone else writes nothing.
    if (String((who && who.UserId) || '').toLowerCase() !== actAs.writer.id) {
      // The answer's UserId is printed only when it is GUID-shaped (round 4 F1): whatever else came back stays out of the
      // refusal, its event and stdout.
      const said = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String((who && who.UserId) || '')) ? who.UserId : 'not a user id';
      throw new ApplyRefused(`the flow writer's sign-in reads as Dataverse user ${said}, not ${actAs.writer.name} (${actAs.writer.id}). Nothing was written.`, 'flowwriter_unavailable');
    }
    // Its definition LAST, re-read right before the write (round-2 review F1; 11/30 rounds 1-2 F1/F8/F9): an on / off
    // goes with If-Match *, so a definition saved while the prompt was open, during the sign-in or during the reads
    // above would otherwise be turned on by the flow writer without the person having seen it. What is left is the
    // moment between this read and the PATCH; the read-back below runs the same comparator around it.
    if (live) sameFlow(readComponent(dv, set, plan.component.id));
  }
  const via = actAs ? VIA : {};

  // The one write, then publish (views, forms, sitemaps), then the read-back.
  // `sent_fields` (1.11.31, the 1.11.30 review's F4 in general): the fields this update actually sent, so a later revert
  // restores those alone. `after` is the WHOLE re-read definition and may carry another writer's edit of an unsent
  // field read back in the same moment; restoring every field from `before` would undo theirs.
  const row = { name: view.component.name, id: plan.component.id, set, action: plan.mode, changes: changesFor(view), before: stateOf(live), after: null, notes: [], ...(plan.mode === 'update' && Array.isArray(plan.sent_fields) ? { sent_fields: [...plan.sent_fields] } : {}) };
  let rid = plan.component.id;
  let wrote = false;
  const flowUpdate = set === 'workflows' && plan.mode === 'update';
  const subBefore = flowUpdate ? subscriptionStamp(dv, rid) : null;
  let seen = null; // after a refused flow update: what a fresh read shows (afterRefusal)
  let timedOut = null; // the outcome of a timed-out write that never showed up (1.11.30)
  let solutionSent = false; // a new solution's POST went out (1.11.41 review F3)
  let reconciled = false; // a timed-out write that was found by re-reading (1.11.30)
  try {
    try {
      if (plan.mode === 'create') {
        if (plan.solution.create) {
          // The new solution first (1.11.41), then read back: it must be there, unmanaged, under the SBRM publisher
          // the plan named, before anything is put in it.
          // A POST that timed out on this computer is judged by the read below, never sent twice.
          const solBody = newSolutionBody(plan.solution, plan.reason);
          solutionSent = true;
          try { dv.metadata('POST', 'solutions', solBody, []); } catch (es) { if (!unanswered(es)) throw es; }
          const made = dv.get(filterPath('solutions', 'solutionid,ismanaged,_publisherid_value,friendlyname,description', `uniquename eq '${q(plan.solution.uniquename)}'`), { strong: true }).value || [];
          if (made.length !== 1 || made[0].ismanaged || String(made[0]._publisherid_value || '').toLowerCase() !== plan.solution.publisher) {
            throw new Error(`the solution ${plan.solution.uniquename} did not read back as an unmanaged SBRM solution after it was made; the ${plan.component.noun} was not created. Look at the solution in the maker portal before planning again`);
          }
          // Ours, not one someone else made while a timed-out POST was being judged (1.11.41 review F1): the friendly
          // name and description this POST sent.
          if (made[0].friendlyname !== solBody.friendlyname || (made[0].description || '') !== solBody.description) {
            throw new Error(`the solution ${plan.solution.uniquename} did not read back as the one this change made (another name or description: someone else's); the ${plan.component.noun} was not created`);
          }
          row.new_solution = plan.solution.uniquename;
          row.notes.push(`created the solution ${solutionText(plan.solution)}`);
        }
        let res;
        try { res = dv.create(set, body, { solution: plan.solution.uniquename }); } catch (e) {
          const unseen = writtenUnseen(e, body); // made, and this person may not read it (lib/cli.js)
          if (unseen) { wrote = true; row.id = unseen; }
          throw e;
        }
        rid = String(res[SETS[set].id] || '').toLowerCase();
        // Answered, so the part exists: what is left is the read-back's, never "failed" (1.11.55 C1 review F3).
        if (!rid) { wrote = true; throw new Error('its new id did not come back, so find it by its name'); }
        row.id = rid;
      } else if (plan.mode === 'delete') {
        dv.remove(set, rid, etag);
      } else {
        // R-1253 (11/11/26): the platform's own turn-off re-registers the trigger subscription and moves the flow's
        // version before the If-Match check, so every off of an ON flow was refused and the flow stayed on. A state
        // change (on / off) is idempotent and its definition, state and owner were checked before the prompt (and,
        // for a write sent as the flow writer, again after it), so it goes
        // with If-Match: * (the row must still exist, any version). Every other write keeps the exact tag.
        // Sent as the flow writer, the write is an HTTPS request (a Promise), so it is awaited; awaiting a CLI write
        // (a plain value) changes nothing.
        try {
          await dv.update(set, rid, body, plan.mode === 'on' || plan.mode === 'off' ? '*' : etag, via);
        } catch (e1) {
          // R-1309 (11/16/26): Dataverse refused the exact tag on a flow update though nothing had moved (version,
          // definition and modifiedon all unchanged; F-1032 on 10/22 the same). Only when a fresh read proves nothing
          // moved, or nothing but the registration of the flow's own trigger (#L3Rj9WQwwHVW3G5v), is the same body
          // written ONCE more with If-Match *. A real save meanwhile moves the definition and stays a refusal.
          const moved = flowUpdate && e1 && e1.code === '0x80060882' ? resendable(dv, set, rid, live, etag, plan.before_hash, subBefore, sleep) : null;
          if (!moved) throw e1;
          // The note goes on only once the retry's outcome is known (review F2, 11/16): never "written" ahead of a
          // retry that is then refused or times out.
          try {
            await dv.update(set, rid, body, '*', via);
          } catch (e2) {
            if (e2 && typeof e2 === 'object' && !unanswered(e2)) e2.retryRefused = moved;
            else row.notes.push(`${REFUSED_BECAUSE[moved]}, so the same change was sent once more without it; that second request ${isTimeout(e2) ? 'timed out on this computer' : 'got no answer'} (the outcome says whether it landed; if it lands later, it lands over any save made since).`);
            throw e2;
          }
          row.notes.push(`${REFUSED_BECAUSE[moved]} (${moved === 'nothing' ? 'same version, same definition' : 'same definition, same trigger'}, same state and owner, re-read just now), so the same change was written once more without it.`);
        }
      }
    } catch (e) {
      if (!unanswered(e)) throw e;
      const l = landedAfterTimeout(dv, plan, rid, d.facts.table, e, sleep, clock);
      if (l.rid) {
        rid = l.rid;
        reconciled = true;
        if (plan.mode === 'create') row.id = rid;
        row.notes.push(l.note);
      } else timedOut = l.outcome;
    }
    if (timedOut) {
      row.outcome = timedOut;
      row.after = null; // not known: never the before-state, which would read as "nothing changed" (F3)
    } else {
      wrote = true;
      finishWrite();
    }
  } catch (e) {
    // Power Automate's own words are kept after ours (act-as live test 11/23/26, F-1569): its message names the caller
    // object id it judged, the one fact that says whose token reached its check (the flow writer's, or the person's).
    if (!wrote && isConnectionRefusal(e)) {
      row.outcome = `refused: ${connectionRefusalText(view)} Power Automate said: ${paWords(e)}`;
      // A flow UPDATE: the trigger subscription is compared as on the version-conflict path below (round 4 F10): the
      // platform may re-register a trigger and then refuse. Whether it does before a connection refusal is unmeasured.
      if (flowUpdate) {
        seen = afterRefusal(dv, set, rid, live, plan.before_hash, subBefore);
        if (e.retryRefused) row.notes.push(`${REFUSED_BECAUSE[e.retryRefused]}, so the same change was sent once more without it; that was refused too.`);
        // "Nothing changed" stays only when a fresh read shows it; otherwise what was read is said instead (round 3).
        if (!seen.known || seen.moved || seen.same !== true || seen.also) {
          if (seen.moved && !seen.turned) row.outcome = `failed: PARTLY WRITTEN: Power Automate refused the write, but the live trigger ${e.retryRefused && !seen.terms ? 'was registered again' : 'changed'}${seen.terms ? '' : ' (the platform re-registered it first)'}. ${seen.same === true ? 'Turn the flow off, re-plan the update on the off flow, then turn it on' : 'Read the flow in the designer before re-planning'}. Power Automate said: ${paWords(e)}`;
          else row.outcome = row.outcome.replace('Nothing changed. ', '');
          if (!seen.known) row.outcome += ' The trigger subscription could not be read, so it is NOT KNOWN whether the live trigger changed: check it in the designer.';
          row.outcome += ` After the refusal, ${seen.saved}.${seen.also}`;
        }
      }
    }
    else if (!wrote && e && e.retryRefused) {
      // R-1309: the retry without the version check was refused too. Never "the component changed" (it had not).
      // An error with no code is no answer from Dataverse (a dropped connection), so it is not called a refusal.
      seen = afterRefusal(dv, set, rid, live, plan.before_hash, subBefore);
      const twice = `${REFUSED_BECAUSE[e.retryRefused]}, then ${e.code ? 'refused the write again' : 'the write failed again'} without it (${e.message})`;
      const readIt = 'Read the flow in the designer before re-planning';
      if (!seen.known) {
        row.outcome = `failed: ${twice}, and the flow's trigger subscription could not be read, so it is NOT KNOWN whether the live trigger changed; ${seen.saved}. ${readIt}.${seen.also}`;
      } else if (seen.moved) {
        row.outcome = `failed: ${seen.turned && (seen.same === true || e.code) ? '' : e.code || seen.same === true ? 'PARTLY WRITTEN: ' : 'NOT KNOWN whether this change landed: '}${twice}; the live trigger ${seen.terms ? 'changed' : 'was registered again'}, ${seen.saved}. ${seen.same === true && !seen.turned ? 'Turn the flow off, re-plan the update on the off flow, then turn it on' : readIt}.${seen.also}`;
      } else if (seen.same !== true) {
        row.outcome = `failed: ${twice}; the live trigger did not change, and ${seen.saved}. ${readIt}.${seen.also}`;
      } else row.outcome = `failed: ${twice}; ${e.code ? 'nothing was written to it' : 'a fresh read shows its name and definition as they were'}.${seen.also}`;
    } else if (!wrote && e && e.code === '0x80060882' && flowUpdate) {
      seen = afterRefusal(dv, set, rid, live, plan.before_hash, subBefore);
      if (!seen.known) {
        row.outcome = `failed: the flow write was refused (version conflict), and its trigger subscription could not be read, so it is NOT KNOWN whether the live trigger changed; ${seen.saved}. Check the trigger in the designer before re-planning.${seen.also}`;
      } else if (seen.turned) {
        row.outcome = `failed: the flow was turned ${seen.turned} between the check and the write; ${seen.saved}. Plan the update again on the flow as it is now.${seen.also}`;
      } else if (seen.moved && seen.same === true) {
        row.outcome = `failed: PARTLY WRITTEN: the live trigger changed, the saved definition did not (${seen.terms ? 'this write or someone else changed it' : 'the platform re-registered the trigger, then refused the definition write'}). Turn the flow off, re-plan the update on the off flow, then turn it on.${seen.also}`;
      } else if (seen.moved) {
        row.outcome = `failed: PARTLY WRITTEN: the live trigger changed, and ${seen.saved}. Read the flow in the designer before re-planning.${seen.also}`;
      } else if (seen.same === null) {
        row.outcome = `failed: the flow write was refused (version conflict) and nothing was written to it; the live trigger did not change, and ${seen.saved}`;
      } else if (seen.same === true && !seen.also && (seen.now.etag === etag || !seen.now.etag)) {
        row.outcome = 'failed: Dataverse refused the version check, though a fresh read shows nothing changed; nothing was written to it. Plan the update again';
      } else row.outcome = `failed: the component changed between the check and the write; nothing was written to it.${seen.also}`;
    } else if (!wrote && e && e.code === '0x80060882') row.outcome = 'failed: the component changed between the check and the write; nothing was written to it';
    // The write went through and only what came after it failed (1.11.30 review F5): never "failed", as for records.
    else if (wrote) {
      // Sent as the flow writer: whose name the flow carries is still read (round-2 review F2), so the outcome says
      // whether the write landed as the app even when the rest of the read-back failed.
      let asLine = '';
      if (actAs && !row.written_as) {
        try {
          const p = landedAs(dv, plan.mode, rid, actAs, me, row);
          asLine = p.length ? `; and ${p.join('; ')}` : `; it did read back written as ${actAs.writer.name}`;
        } catch { asLine = ''; }
      }
      row.outcome = `read-back failed: the write went through but '${view.component.name}' could not be read back: ${e.message}${asLine}. Read it before doing anything else`;
    }
    else row.outcome = `failed: ${e.message}`;
    if (!wrote && row.new_solution) row.notes.push(`the solution '${plan.solution.name}' (${plan.solution.uniquename}) was created and stays (empty); plan again into it, or remove it in the maker portal`);
    else if (!wrote && solutionSent) row.notes.push(`the solution '${plan.solution.name}' (${plan.solution.uniquename}) was sent and may exist; look for it in the maker portal before planning again`);
    // After a refused flow write: the flow as just read; not read = not known, never "as before".
    try { row.after = wrote ? stateOf(readComponent(dv, set, rid)) : stateOf(seen ? seen.now : live); } catch { row.after = null; }
  }
  const planLeft = spendPlanFile(file, fs);
  // Words apply adds are bounded (C2 review 11/30 round 5 F1: a 12,000-character error kept whole in a note pushed an
  // admitted entry over one Write Log row, which then dropped its before-state). With these caps the plan's
  // ENTRY_HEADROOM always covers them: never more than NOTE_CAP characters a note, NOTES_MAX notes, OUTCOME_CAP an outcome.
  const ok = row.outcome === 'written';
  const outcome = ok ? 'applied' : 'applied with problems';
  // THE ENTRY FITS ONE WRITE LOG ROW, MEASURED at every step (round 5 review; build-out review F2/F6/F8/F15). An entry
  // that fits is logged whole, words and all. One that does not gives up, in this order, only what undo does not need:
  //   1. apply's own words, cut from the middle (notes, then the outcome);
  //   2. the AFTER definition, replaced by its hash (`definition_hash`): undo needs the BEFORE definition to restore and
  //      only the after-state's HASH to know the component still holds what this change left (planComponentRevert).
  // The before-state, the restore point, is never what is dropped: the plan's probe admitted `before` with room to
  // spare, and a read-back that came back larger than planned (another writer's save, a platform re-write) costs the
  // after BODY, which is still in Dataverse itself.
  const entryFits = () => entryText({ ...base, outcome, rows: [row] }).length <= MAX_ENTRY;
  if (!entryFits()) { row.notes = capNotes(row.notes); row.outcome = capText(row.outcome, OUTCOME_CAP); }
  if (!entryFits()) { row.notes = row.notes.map((n) => capText(n, 200)); row.outcome = capText(row.outcome, 600); }
  if (!entryFits() && row.after && row.after.definition && row.before && row.before.definition) {
    let h = null;
    try { h = hashDef(set, row.id, row.after.definition); } catch { h = null; }
    const { definition: _cut, ...afterRest } = row.after;
    row.after = { ...afterRest, definition_hash: h, definition_cut: 'the after definition did not fit one Write Log row beside the before definition; its hash is kept, and the definition itself is in Dataverse' };
    row.notes = [...row.notes, 'the after definition was left out of this log entry (its hash is kept) so the before definition, the restore point, fits'];
  }
  return { plan_left: planLeft, entry: { ...base, outcome, rows: [row] }, outcome, person: me, dv, written: ok ? 1 : 0, rows: [row], left_out: [] };

  // Publish (views, forms, sitemaps, web resources, dashboards), then the read-back. Hoisted; runs inside the try above.
  // WHAT is published is worked out here from the set and the live table, never taken from the plan file (1.11.30 review
  // F6: a plan edited to drop `publish` left a saved change unpublished).
  function finishWrite() {
    const pub = ['update', 'create'].includes(plan.mode) ? publishFor(set, rid, d.facts.table) : null;
    // After a timeout's re-reads (up to 2 minutes), edits saved on the table meanwhile were never shown for approval
    // (1.11.30 review F3): then the change is left saved but unpublished, and said so.
    let held = null;
    if (pub && pub.entities && reconciled) {
      // `rid` keeps the target out of `others`: its own landed change sits in its unpublished layer until the publish
      const now = draftState(dv, set, plan.mode, rid, d.facts.table).others.map((x) => x.name).filter((x) => !d.facts.other_drafts.includes(x));
      if (now.length) held = now;
    }
    if (held) {
      row.notes.push(`saved but NOT published: unpublished edits were saved on ${d.facts.table} while this change was being re-read after the timeout, and publishing it would publish them too: ${names(held)}. Publish it in the maker portal once those are checked.`);
      row.publish_failed = true;
    } else if (pub) {
      try { dv.publish(pub); } catch (e) {
        row.notes.push(unanswered(e)
          ? `saved; no answer came back for the publish, so it is NOT KNOWN whether it is published (${e.message}). Look at it in the app; if the change is not there, publish it in the maker portal.`
          : `saved but NOT published: ${e.message}. Nobody sees the change until it is published.`);
        row.publish_failed = unanswered(e) ? 'publish not confirmed' : 'not published';
      }
    }
    const rb = readBack(dv, { ...plan, publish: pub, after_definition: written || plan.after_definition, live_before: stateOf(live) }, rid, sleep);
    row.after = rb.after;
    row.notes.push(...rb.notes);
    const asBad = actAs ? landedAs(dv, plan.mode, rid, actAs, me, row) : [];
    const problems = [...rb.bad, ...asBad, ...(row.publish_failed ? [row.publish_failed === true ? 'not published' : row.publish_failed] : [])];
    row.outcome = problems.length ? `read-back mismatch: ${problems.join('; ')}` : 'written';
  }
}

// ---------- revert ----------
//
// update -> the logged definition before, only if the component still holds what was written; on <-> off;
// own -> the previous owner; a created flow -> off (never deleted); a created view or form stays (only an
// admin delete removes it); a delete cannot be undone here (the definition is in the log entry).

async function planComponentRevert(dv, entry, ctx) {
  if (!entry || entry.mode !== 'component') throw new PlanRefused(['that plan is not an app component change'], 'nothing_to_undo');
  if (!['applied', 'applied with problems'].includes(entry.outcome)) throw new PlanRefused([`that change's outcome is "${entry.outcome}"; there is nothing to undo`], 'nothing_to_undo');
  const row = (entry.rows || [])[0];
  // Sent and answered, but never read back: refused, and never called "did not land" (1.11.55, as kind appuser).
  if (row && /^read-back failed/.test(String(row.outcome))) throw new PlanRefused([`that change went through but could not be read back when it was made, so nothing is undone from it (${row.outcome}). Read the app part, then change it back with a new job.`], 'nothing_to_undo');
  if (row && notKnown(row.outcome)) throw new PlanRefused([notKnownText(row.outcome, 'the app part')], 'nothing_to_undo');
  if (!row || !row.after && entry.action !== 'delete' ||!/^(written|read-back mismatch)/.test(String(row.outcome))) {
    throw new PlanRefused([`that change did not land (${row ? row.outcome : 'no row'}); there is nothing to undo`], 'nothing_to_undo');
  }
  // A log entry is data, and a forged or damaged one must be refused cleanly, never crash (round 4): the set,
  // the id and the name are checked, and the entry must belong to the environment this revert reads.
  const envs = (ctx && ctx.envs) || {};
  if (typeof entry.env !== 'string' || !has(envs, entry.env)) throw new PlanRefused([`that log entry names an environment the toolkit does not know ("${entry.env}")`], 'invalid_job');
  if (dv.host && String(dv.host).toLowerCase() !== String(envs[entry.env].host).toLowerCase()) {
    throw new PlanRefused([`that change was made in the ${envs[entry.env].name}; this revert was planned against another environment. Revert it in the ${envs[entry.env].name}.`], 'invalid_job');
  }
  const set = row.set || (obj(entry.component) ? entry.component.set : null);
  if (typeof set !== 'string' || !has(SETS, set) || (row.set && obj(entry.component) && entry.component.set && row.set !== entry.component.set)) {
    throw new PlanRefused([`that log entry does not name a component set this engine changes (${Object.keys(SETS).join(', ')})`], 'invalid_job');
  }
  if (typeof row.id !== 'string' || !GUID.test(row.id)) throw new PlanRefused(['that log entry has no valid component id'], 'invalid_job');
  const rawName = (row.after && row.after.name) || row.name;
  if (typeof rawName !== 'string' || !rawName.trim()) throw new PlanRefused(['that log entry has no component name'], 'invalid_job');
  const spec = SETS[set];
  const noun = spec.noun;
  const name = rawName;
  const what = `the ${noun} '${name}'`;
  if (entry.action === 'delete') {
    throw new PlanRefused([`a deleted ${noun} cannot be brought back by revert. Its full definition is in the Write Log entry for plan ${entry.plan_id} (rows[0].before.definition); rebuilding it is a new create.`], 'nothing_to_undo');
  }
  const live = readComponent(dv, set, row.id);
  if (!live) throw new PlanRefused([`${what} no longer exists`], 'nothing_to_undo');
  const job = {
    contract: CONTRACT, kind: 'component', env: entry.env, component: { set, id: row.id, name: live.name },
    definition: null, owner: null, snapshot_hash: hashDef(set, live.id, live.definition), solution: null, proven_in: null,
    source: `revert ${entry.plan_id}`,
    reason: `Undo plan ${entry.plan_id} ("${entry.headline}", by ${entry.person ? entry.person.fullname : 'unknown'}).`.slice(0, 500),
    intent: null,
  };
  if (entry.action === 'update') {
    // Only if the component still holds exactly what that plan wrote; else it moved and a revert would
    // overwrite someone's later change.
    job.mode = 'update';
    // An entry trimmed to fit one Write Log row keeps no before-state (round 4 F2): refused in words, never a crash.
    // An entry whose AFTER definition gave way to its hash (applyComponent, "the entry fits") is undone from that hash.
    const afterHash = row.after && row.after.definition ? hashDef(set, row.id, row.after.definition)
      : (row.after && typeof row.after.definition_hash === 'string' && /^[0-9a-f]{64}$/.test(row.after.definition_hash) ? row.after.definition_hash : null);
    if (!row.before || !row.before.definition || !afterHash) {
      throw new PlanRefused([`that log entry kept no ${!row.before || !row.before.definition ? 'before' : 'after'}-state (it was trimmed to fit one Write Log row), so there is nothing to restore from; nothing is undone`], 'nothing_to_undo');
    }
    job.snapshot_hash = afterHash;
    // Only the fields that plan SENT go back (1.11.31, the 1.11.30 review's F4 in general): `after` is the whole re-read
    // definition and may hold another writer's edit of an unsent field, read back in the same moment, which the
    // whole-definition hash above still matches. An entry logged before 1.11.31 has no `sent_fields` and restores every
    // field, as before. A field the set does not have (a forged or damaged entry) is never sent. A `sent_fields` that is
    // there but not a list is a damaged entry, refused (1.11.31 review F2): never read as the legacy full restore.
    const hasSent = Object.prototype.hasOwnProperty.call(row, 'sent_fields');
    if (hasSent && !Array.isArray(row.sent_fields)) throw new PlanRefused(['that log entry\'s sent_fields is not a list of fields, so what the change sent cannot be told; nothing is undone'], 'invalid_job');
    const sent = hasSent ? spec.fields.filter((f) => row.sent_fields.includes(f)) : spec.fields;
    job.definition = Object.fromEntries(sent.map((f) => [f, row.before.definition[f] === undefined ? null : row.before.definition[f]]));
    // A rename (1.11.30) goes back too, only if that plan RENAMED (its sections name it, as every rename's diff does) and
    // the name is still the one it gave. Names that differ in the log without a rename are another writer's, read back in
    // the same moment, and are left alone (1.11.31 review F1). An entry from before 1.11.30 has no 'name' section.
    const renamed = Array.isArray(entry.sections) && entry.sections.includes('name');
    const was = row.before && typeof row.before.name === 'string' ? row.before.name.trim() : null;
    const became = row.after && typeof row.after.name === 'string' ? row.after.name.trim() : null;
    if (spec.nameMax && renamed && was && became && was !== became) {
      if (String(live.name || '').trim() !== became) throw new PlanRefused([`${what} was renamed again since (it is now '${live.name}'); nothing to undo`], 'nothing_to_undo');
      job.rename = was;
      // An entry with no sent_fields (1.11.30) that was ONLY a rename is undone by the name alone (1.11.30 review F4).
      // With sent_fields the filter above already sends exactly what the plan sent, so logged sections never shrink it
      // (1.11.31 review F3: a log edited to read "name" only cannot drop a recorded field).
      if (!hasSent && entry.sections.length === 1 && entry.sections[0] === 'name') job.definition = {};
    }
  } else if (entry.action === 'create') {
    if (set === 'webresourceset') throw new PlanRefused([`${what} stays: revert does not delete what it created; a web resource is removed in the maker portal`], 'nothing_to_undo');
    if (set !== 'workflows') throw new PlanRefused([`${what} stays: revert does not delete what it created; only an admin delete removes it`], 'nothing_to_undo');
    if (live.statecode !== 1) throw new PlanRefused([`${what} is already off; it stays (only an admin delete removes it)`], 'nothing_to_undo');
    job.mode = 'off';
  } else if (entry.action === 'on' || entry.action === 'off') {
    const want = entry.action === 'on' ? 1 : 0;
    if (live.statecode !== want) throw new PlanRefused([`${what} is no longer ${entry.action}; nothing to undo`], 'nothing_to_undo');
    // Turning a flow back off is the safety lever, so it is not held to the definition being unchanged
    // (the snapshot is the live one); turning it back on shows the On warning like any other On.
    job.mode = entry.action === 'on' ? 'off' : 'on';
  } else if (entry.action === 'own') {
    const prev = row.before && row.before.owner;
    if (!prev) throw new PlanRefused([`the log does not say who owned ${what} before`], 'nothing_to_undo');
    if (!live.owner || live.owner.id !== (row.after && row.after.owner ? row.after.owner.id : null)) throw new PlanRefused([`${what} has changed owner again since; nothing to undo`], 'nothing_to_undo');
    job.mode = 'own';
    job.owner = prev.id;
  } else {
    throw new PlanRefused([`unknown component action "${entry.action}"`], 'engine_bug');
  }
  job.intent = { verb: job.mode, component: noun, name: live.name };
  // Undo travels the route the change went (11/23/26): a flow change sent as the flow writer is undone as the flow
  // writer, with every check of a new plan (admin, the service and flowwriter rows, this computer's settings). Only an
  // entry that says so (`requested_as.via`) does; one from the 11/19 on-behalf-of slice has no `via` and is undone as
  // the person, as that slice's prompt said.
  const ra = entry.requested_as;
  if (set === 'workflows' && obj(ra) && ra.via === ACT_AS && ACT_AS_MODES.has(job.mode)) job.act_as = ACT_AS;
  return planCore(dv, job, ctx, { revertOf: entry.plan_id });
}

module.exports = {
  validateComponentJob, planComponent, componentSummary, componentDetail, componentHeadline, applyComponent, planComponentRevert, snapshot,
  readSnapshot, parseXml, formFields, longExpressions, diffFlow, diffView, diffForm, diffSitemap, diffComponent, carryConcurrency, flowConnections,
  needFor, severityFor, SETS, MAX_ENTRY, sameChange, sectionContent, createBody, TOOLKIT_TABLES,
  flowSecrets, actionFacts, stepPower, triggerPower, viewHooks, formHooks, markupPower, planShapeProblems, bodyFor, connectionRefusalText,
  actAsTarget, flowWriterTarget, flowWriterRoute, landedAs, ACT_AS,
};
