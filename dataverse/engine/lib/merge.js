'use strict';
// Merges (DESIGN.md §8, ruled by Dylan 10/7/26). A merge is a TYPED verb, not a row write: Dataverse's
// native Merge action re-points every child the platform cascades and marks the duplicate merged into the
// kept record. The engine keeps its one rule: COMPUTE the effect from live reads, show it, re-check it at
// apply, verify it, log it.
//
//   plan   checks each pair, reads BOTH records in full, takes the child inventory (from the cascade-on-
//          merge relationship metadata, never a hand list), works out the fill-ins, counts closed-year
//          gifts that will change donor. Reads only.
//   apply  re-checks every pair and RE-TAKES the inventory (a pair whose children moved since the plan is
//          left out), shows the pop-up, then one Merge per pair, read back: duplicate merged into the kept
//          record and inactive, every inventoried child now on the kept record, the fill-ins landed.
//   log    the entry carries both records in full as they stood before (Dylan 10/7: "log how both
//          records were structured before the merge, just so we have a full path of it"), the inventory
//          and the fill-ins: what a worst-case rebuild needs. A merge cannot be fully undone (Dylan
//          accepted 10/7): `merged`/`masterid` are read-only in Dataverse.
//
// Rulings carried: children always shown, 500 children per approval as a ceiling (what one apply can
// carry, not an access rule; the per-person row cap is GONE, ruled 10/7 evening, and a merge always
// carries the "Can't be fully undone" severity line, §10j); merging needs a separate `merge` grant per
// person per environment (admin implies it); a merge may re-point closed-fiscal-year gifts (Dylan 10/7:
// attribution, not finances) and nothing else.

const { whoAmI, accessFor, same, PlanRefused } = require('./resolve');
const { resolveAccess, APP_DEFINITION_SETS, TOOLKIT_SETS } = require('./access');
const { atLeast } = require('./levels');
const severity = require('./severity');
const { loadTable, label } = require('./meta');
const { GUID } = require('./contract');
const { ApplyRefused } = require('./apply');
const { unanswered, lostText, LOST_STOP, LOST_STOP_TEXT } = require('./cli');
const { planTooOld, STALE_TEXT, spendPlanFile } = require('./store');
const closedYear = require('./closedyear');
const { tooLargeToUndo, fullEntryAt } = require('./log');

const CONTRACT = 'sbrm-dv-job/1';
const CHILD_CEILING = 500;
const MAX_ENTRY = 900000; // characters; sbrm_entry holds 1,048,576. Over it, the plan refuses rather than log less.

// The two tables the donor app merges (392 merges to 10/7/26: 354 contacts, 38 accounts).
const MERGE_TABLES = {
  accounts: { logical: 'account', id: 'accountid', name: 'name', type: 'Microsoft.Dynamics.CRM.account' },
  contacts: { logical: 'contact', id: 'contactid', name: 'fullname', type: 'Microsoft.Dynamics.CRM.contact' },
};

// Children worth inventorying: the donor app's own tables plus the platform tables a donor record actually
// carries (from merge_accounts.py, proven on the 10/7 account merges). System bookkeeping tables (sharing,
// posts, async jobs, duplicate detection) are counted, named in the log, and not inventoried.
const CHILD_PREFIXES = ['msnfp_', 'sbrm_', 'cr695_'];
const CHILD_EXTRA = new Set(['contact', 'annotation', 'task', 'phonecall', 'email', 'appointment', 'letter', 'connection', 'account']);

const TOP_KEYS = new Set(['contract', 'kind', 'env', 'table', 'source', 'reason', 'intent', 'pairs']);
const PAIR_KEYS = new Set(['keep', 'duplicate', 'fill_blank', 'name_override']);
const IDENT = /^[a-z_][a-z0-9_]*$/;

// ---------- the job file (file level, pure) ----------

function validateMergeJob(raw, { envs }) {
  const errors = [];
  const err = (m) => errors.push(m);
  const obj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  if (!obj(raw)) return { errors: ['the job file must be a JSON object'] };
  for (const k of Object.keys(raw)) if (!TOP_KEYS.has(k)) err(`unknown top-level key "${k}"`);
  if (raw.contract !== CONTRACT) err(`"contract" must be exactly "${CONTRACT}"`);
  if (raw.kind !== 'merge') err('"kind" must be "merge"');
  if (typeof raw.env !== 'string' || !Object.prototype.hasOwnProperty.call(envs, raw.env)) err(`"env" must be one of: ${Object.keys(envs).join(', ')}`);
  if (!Object.prototype.hasOwnProperty.call(MERGE_TABLES, raw.table)) err(`"table" must be one of: ${Object.keys(MERGE_TABLES).join(', ')} (the tables the donor app merges)`);
  if (typeof raw.source !== 'string' || !raw.source.trim()) err('"source" is required');
  if (typeof raw.reason !== 'string' || !raw.reason.trim()) err('"reason" is required: one plain sentence on why');
  else if (raw.reason.length > 500 || /[\r\n]/.test(raw.reason)) err('"reason" must be one line, at most 500 characters');
  const pairs = Array.isArray(raw.pairs) ? raw.pairs : null;
  if (!pairs || !pairs.length) err('"pairs" must be a non-empty list');
  const keeps = new Set();
  const dups = new Map();
  (pairs || []).forEach((p, i) => {
    const at = `pair ${i + 1}`;
    if (!obj(p)) return err(`${at} is not an object`);
    for (const k of Object.keys(p)) if (!PAIR_KEYS.has(k)) err(`${at}: unknown key "${k}"`);
    for (const side of ['keep', 'duplicate']) {
      const r = p[side];
      if (!obj(r) || typeof r.id !== 'string' || !GUID.test(r.id)) err(`${at}: "${side}.id" must be a record GUID`);
      if (!obj(r) || typeof r.name !== 'string' || !r.name.trim()) err(`${at}: "${side}.name" is required (the record's human name)`);
      if (obj(r)) for (const k of Object.keys(r)) if (!['id', 'name'].includes(k)) err(`${at}: unknown key "${side}.${k}"`);
    }
    if (obj(p.keep) && obj(p.duplicate) && typeof p.keep.id === 'string' && typeof p.duplicate.id === 'string') {
      const k = p.keep.id.toLowerCase();
      const d = p.duplicate.id.toLowerCase();
      if (k === d) err(`${at}: the kept record and the duplicate are the same record`);
      if (dups.has(d)) err(`${at}: duplicate ${d} is already merged by pair ${dups.get(d)}`);
      dups.set(d, i + 1);
      keeps.add(k);
    }
    if (p.fill_blank !== undefined && p.fill_blank !== null && (!Array.isArray(p.fill_blank) || p.fill_blank.some((c) => typeof c !== 'string' || !IDENT.test(c)))) {
      err(`${at}: "fill_blank" must be a list of column names`);
    }
    if (p.name_override !== undefined && p.name_override !== null && (typeof p.name_override !== 'string' || !p.name_override.trim())) {
      err(`${at}: "name_override" must say who confirmed it and why, or be null`);
    }
  });
  for (const k of keeps) if (dups.has(k)) err(`record ${k} is both kept and merged away in this job (no chains in one job)`);
  const intent = raw.intent;
  if (!obj(intent)) err('"intent" is required: {verb: "merge", pairs, table}');
  else if (pairs && !errors.length) {
    const mism = [];
    if (intent.verb !== 'merge') mism.push(`verb says "${intent.verb}"`);
    if (intent.pairs !== pairs.length) mism.push(`pairs says ${intent.pairs}, the file has ${pairs.length}`);
    if (intent.table !== raw.table) mism.push(`table says "${intent.table}", the file merges "${raw.table}"`);
    for (const k of Object.keys(intent)) if (!['verb', 'pairs', 'table'].includes(k)) mism.push(`unknown key "${k}"`);
    if (mism.length) err(`intent does not match the pairs (the plan is refused, nothing is shown for approval): ${mism.join('; ')}`);
  }
  if (errors.length) return { errors };
  return {
    errors: [],
    job: {
      contract: CONTRACT, kind: 'merge', env: raw.env, table: raw.table, source: raw.source.trim(), reason: raw.reason.trim(), intent,
      pairs: pairs.map((p) => ({
        keep: { id: p.keep.id.toLowerCase(), name: p.keep.name.trim() },
        duplicate: { id: p.duplicate.id.toLowerCase(), name: p.duplicate.name.trim() },
        fill_blank: p.fill_blank || [],
        name_override: p.name_override ? p.name_override.trim() : null,
      })),
    },
  };
}

// ---------- names ----------

const SUFFIX = /\b(inc|incorporated|llc|llp|lp|ltd|co|corp|corporation|company|the|pc|pllc|dba)\b/g;

// Same rule as merge_accounts._key / same_company for accounts; contacts compare the plain name.
function nameKey(name, table) {
  let s = String(name || '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9 ]/g, ' ');
  if (table === 'accounts') s = s.replace(SUFFIX, ' ');
  return s.replace(/[^a-z0-9]/g, '');
}

function sameName(a, b, table) {
  const ka = nameKey(a, table);
  const kb = nameKey(b, table);
  return Boolean(ka && kb) && (ka === kb || ka.startsWith(kb) || kb.startsWith(ka));
}

// ---------- reads ----------

function raw(rec) {
  return Object.fromEntries(Object.entries(rec || {}).filter(([k]) => !k.includes('@')));
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
// What an undo reads from one logged merge. A merge always logs all of it, so a part missing = a trimmed or damaged entry
// (1.11.55, pool #Ljg7PvQG57wp5cCF and C1 review F1, F2): the filled fields, the OLD value of each of them (a missing one is
// never taken as blank: the undo would clear the field), and each group of moved records with its table, column and ids.
// One record named twice for one column = another one lost (1.11.56); the same record moved through two columns is ordinary.
const movesOnce = (inventory) => {
  const keys = Object.values(inventory).flatMap((c) => c.ids.map((id) => `${c.set}|${c.attr}|${id}`.toLowerCase()));
  return new Set(keys).size === keys.length;
};
const undoDetails = (r) => typeof r.keep_id === 'string' && typeof r.id === 'string' && [r.content, r.keep_before, r.inventory].every(isObj)
  && typeof r.content.description === 'string' && r.content.description.trim() !== '' // every merge stamps it
  && Object.keys(r.content).every((c) => r.keep_before[c] !== undefined)
  && Object.values(r.inventory).every((c) => isObj(c) && typeof c.set === 'string' && typeof c.attr === 'string' && Array.isArray(c.ids) && c.ids.length > 0 && c.ids.every((id) => typeof id === 'string'))
  && movesOnce(r.inventory)
  && (typeof r.children !== 'number' || r.children === childCount(r.inventory)); // as many as it moved (review round 4 F2)

function blank(v) {
  return v === null || v === undefined || (typeof v === 'string' && !v.trim());
}

// The cascade-on-merge relationships worth inventorying, each with its child table's set, key, nav and label.
function childRelationships(dv, logical) {
  const rels = dv.get(`EntityDefinitions(LogicalName='${logical}')/OneToManyRelationships`
    + '?$select=SchemaName,ReferencingEntity,ReferencingAttribute,ReferencingEntityNavigationPropertyName,CascadeConfiguration').value || [];
  const cascade = rels.filter((r) => r.CascadeConfiguration && r.CascadeConfiguration.Merge === 'Cascade');
  const wanted = cascade.filter((r) => CHILD_PREFIXES.some((p) => r.ReferencingEntity.startsWith(p)) || CHILD_EXTRA.has(r.ReferencingEntity));
  // Each child table's set, key and label, 25 tables per query (one query per table took ~90 s live on
  // a contact's ~60 child tables, 10/7).
  const meta = new Map();
  const ents = [...new Set(wanted.map((r) => r.ReferencingEntity))];
  for (let i = 0; i < ents.length; i += 25) {
    const f = encodeURIComponent(ents.slice(i, i + 25).map((e) => `LogicalName eq '${e}'`).join(' or '));
    for (const e of dv.get(`EntityDefinitions?$select=LogicalName,EntitySetName,PrimaryIdAttribute,DisplayName,DisplayCollectionName&$filter=${f}`).value || []) {
      meta.set(e.LogicalName, { set: e.EntitySetName, primaryId: e.PrimaryIdAttribute, plural: label(e.DisplayCollectionName, e.EntitySetName), singular: label(e.DisplayName, e.LogicalName) });
    }
  }
  const missing = ents.filter((e) => !meta.has(e));
  if (missing.length) throw new PlanRefused([`could not read the metadata of child table(s) ${missing.join(', ')}`], 'dataverse_error');
  return {
    rels: wanted.map((r) => {
      const m = meta.get(r.ReferencingEntity);
      return { schema: r.SchemaName, entity: r.ReferencingEntity, attr: r.ReferencingAttribute, nav: r.ReferencingEntityNavigationPropertyName,
        set: m.set, pk: m.primaryId, label: m.plural, singular: m.singular };
    }),
    skipped: cascade.filter((r) => !wanted.includes(r)).map((r) => r.SchemaName).sort(),
  };
}

function nextPath(link) {
  return link ? '/' + link.split('/').slice(3).join('/') : null;
}

// { schema: { entity, set, pk, attr, nav, label, ids } } of every child pointing at `id`; unreadable kept apart.
async function takeInventory(dv, rels, id) {
  const first = await dv.getMany(rels.map((r) => `${r.set}?$select=${r.pk}&$filter=_${r.attr}_value eq ${id}`));
  const found = {};
  const unreadable = {};
  for (let i = 0; i < rels.length; i += 1) {
    const r = rels[i];
    const res = first[i];
    if (!res.ok) { unreadable[r.schema] = String(res.error.message).slice(0, 160); continue; }
    let ids = (res.value.value || []).map((row) => String(row[r.pk]).toLowerCase());
    let link = nextPath(res.value['@odata.nextLink']);
    while (link) {
      const [page] = await dv.getMany([link]);
      if (!page.ok) { unreadable[r.schema] = String(page.error.message).slice(0, 160); break; }
      ids = ids.concat((page.value.value || []).map((row) => String(row[r.pk]).toLowerCase()));
      link = nextPath(page.value['@odata.nextLink']);
    }
    if (ids.length) found[r.schema] = { entity: r.entity, set: r.set, pk: r.pk, attr: r.attr, nav: r.nav, label: r.label, singular: r.singular, ids: ids.sort() };
  }
  return { found, unreadable };
}

function inventoryKey(inv) {
  return JSON.stringify(Object.keys(inv).sort().map((k) => [k, inv[k].ids]));
}

function childCount(inv) {
  return Object.values(inv).reduce((n, c) => n + c.ids.length, 0);
}

// Closed-year gifts among the children (they change donor; amount, date and GL do not).
function closedYearChildren(dv, envInfo, inv) {
  let n = 0;
  let today = null; // the declared lock (lib/closedyear.js), read once, only when a guarded child set is present
  for (const c of Object.values(inv)) {
    const col = closedYear.guardFor(envInfo, c.set);
    if (!col) continue;
    if (!today) {
      // Refused like any plan (review F15): the merge carve-out moves closed-year gifts, but the count shown in the
      // approval needs the lock. Apply does not re-read it: the move is allowed whatever the lock says (review F5).
      try { today = closedYear.load(dv); } catch (e) {
        if (e instanceof closedYear.ClosedYearUnavailable) throw new PlanRefused([e.message], e.reason);
        throw e;
      }
    }
    for (let i = 0; i < c.ids.length; i += 50) {
      const chunk = c.ids.slice(i, i + 50);
      const f = encodeURIComponent(chunk.map((x) => `${c.pk} eq ${x}`).join(' or '));
      for (const row of dv.get(`${c.set}?$select=${col}&$filter=${f}`).value || []) if (!closedYear.isOpen(row[col], today)) n += 1;
    }
  }
  return n;
}

function localDate(d = new Date()) {
  return `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}`;
}

// The values Merge writes onto the kept record: blanks filled from the duplicate, plus the stamp line.
function fillIns(T, keep, dup, fillBlank, who, when) {
  const content = {};
  for (const c of fillBlank) if (blank(keep[c]) && !blank(dup[c])) content[c] = dup[c];
  const stamp = `Merged duplicate '${dup[T.name]}' (created ${String(dup.createdon || '').slice(0, 10)}) into this record on ${when} with Claude AI (${who}).`;
  content.description = `${String(keep.description || '').trimEnd()}\n${stamp}`.trim();
  return content;
}

// ---------- plan ----------

// Merging is its own grant (May Merge, ruled 10/7, §8f): an admin always may; a writer or developer only
// with the flag on their row in that environment (develop does NOT imply it: building the app is not a
// data decision about donors, DESIGN.md §10a).
function mergeAccess(access, email, env, dv = null) {
  access = resolveAccess(access, dv, env);
  const acc = accessFor(access, email, env);
  const person = (access.people || {})[email] || {};
  const granted = atLeast(acc.level, 'admin') || (atLeast(acc.level, 'write') && ((person.merge || {})[env] === true));
  return { ...acc, merge: granted };
}

// A merge always carries the "Can't be fully undone" line (§8e, §10j): undo brings the duplicate back and
// moves the listed records back, but records in system tables stay on the kept record.
function mergeSeverity(n, warnRows) {
  return severity.assess({
    count: n, noun: 'merges',
    irreversible: [`${n === 1 ? 'this merge moves' : 'these merges move'} linked records onto the kept record; undo moves the listed ones back, but records in system tables stay`],
  }, { warnRows });
}

async function planMerge(dv, job, { envs, access, warnRows, now = new Date() }) {
  const envInfo = envs[job.env];
  const T = MERGE_TABLES[job.table];
  const identity = whoAmI(dv);
  const acc = mergeAccess(access, identity.email, job.env, dv);
  if (!acc.merge) throw new PlanRefused([`${identity.fullname} has no merge grant in the ${envInfo.name}. Merging is granted separately from write access (ruled 10/7); ask Dylan.`], 'not_permitted');
  // No cap on pairs (ruled 10/7); severity below. CHILD_CEILING and the log-size ceiling stay: they are
  // what one apply can carry and log in full, not access rules.

  const table = loadTable(dv, job.table);
  const bad = [];
  for (const p of job.pairs) for (const c of p.fill_blank) {
    const a = table.attrs.get(c);
    if (!a) bad.push(`fill_blank: ${table.entity.plural} has no column "${c}"`);
    else if (!a.update || !a.read) bad.push(`fill_blank: "${a.label}" (${c}) cannot be read and written`);
  }
  if (bad.length) throw new PlanRefused([...new Set(bad)], 'invalid_job');
  const { rels, skipped } = childRelationships(dv, T.logical);

  const keepState = new Map(); // a kept record AS EARLIER MERGES IN THIS JOB WILL LEAVE IT
  const pairs = [];
  const refused = [];
  for (const p of job.pairs) {
    const label = `${p.duplicate.name} into ${p.keep.name}`;
    let keepRec;
    let dupRec;
    try {
      keepRec = keepState.get(p.keep.id) || raw(dv.get(`${job.table}(${p.keep.id})`));
      dupRec = raw(dv.get(`${job.table}(${p.duplicate.id})`));
    } catch (e) {
      refused.push({ name: label, id: p.duplicate.id, why: `a record could not be read: ${e.message.slice(0, 160)}` });
      continue;
    }
    let why = null;
    if (keepRec.statecode !== 0 || keepRec.merged) why = `the kept record '${keepRec[T.name]}' is not active, or is itself merged`;
    else if (dupRec.statecode !== 0 || dupRec.merged) why = `the duplicate '${dupRec[T.name]}' is not active, or is already merged`;
    else if (!sameName(keepRec[T.name], dupRec[T.name], job.table) && !p.name_override) {
      why = `the names do not look like the same ${T.logical}: '${keepRec[T.name]}' and '${dupRec[T.name]}' (add name_override saying who confirmed it)`;
    }
    if (why) { refused.push({ name: label, id: p.duplicate.id, why }); continue; }
    const inv = await takeInventory(dv, rels, p.duplicate.id);
    const content = fillIns(T, keepRec, dupRec, p.fill_blank, identity.fullname, localDate(now));
    const keepBefore = { ...keepRec };
    keepState.set(p.keep.id, { ...keepRec, ...content });
    pairs.push({
      keep_id: p.keep.id, duplicate_id: p.duplicate.id,
      keep_name: keepRec[T.name], duplicate_name: dupRec[T.name],
      keep_created: keepRec.createdon || null, duplicate_created: dupRec.createdon || null,
      name_override: p.name_override, fill_blank: p.fill_blank,
      keep_before: keepBefore, duplicate_before: dupRec,
      inventory: inv.found, unreadable: inv.unreadable,
      children: childCount(inv.found),
      closed_year_children: closedYearChildren(dv, envInfo, inv.found),
      content,
      fill_labels: Object.keys(content).filter((c) => c !== 'description').map((c) => table.attrs.get(c).label),
    });
  }
  if (!pairs.length) throw new PlanRefused(['every pair was refused:', ...refused.map((x) => `  ${x.name}: ${x.why}`)], 'every_row_refused');
  const total = pairs.reduce((n, p) => n + p.children, 0);
  if (total > CHILD_CEILING) throw new PlanRefused([`these merges move ${total} records, over the ceiling of ${CHILD_CEILING} per approval. Split the job.`], 'too_big');

  const plan = {
    contract: job.contract, kind: 'merge', env: job.env, host: envInfo.host, app: envInfo.name, table: job.table,
    mode: 'merge', source: job.source, reason: job.reason, intent: job.intent, identity, access: acc.level,
    cli_version: dv.cliVersion || null,
    labels: { singular: table.entity.singular, plural: table.entity.plural, primary_id: T.id, primary_name: T.name, odata_type: T.type },
    relationships_inventoried: rels.length, relationships_skipped: skipped,
    severity: mergeSeverity(pairs.length, warnRows),
    pairs, refused,
  };
  if (JSON.stringify(plan).length > MAX_ENTRY) {
    throw new PlanRefused([`this merge's full record of both records and their children is too big to log in one entry. Split the job (the log never keeps less, ruled 10/7).`], 'too_big');
  }
  return plan;
}

// ---------- the pop-up ----------

function noun(label, n) {
  const w = String(label || '');
  return n === 1 ? w.toLowerCase() : w.toLowerCase();
}

function mergeHeadline(plan) {
  const keeps = new Set(plan.pairs.map((p) => p.keep_id)).size;
  const n = plan.pairs.length;
  return `Merge ${n} duplicate ${noun(n === 1 ? plan.labels.singular : plan.labels.plural, n)} into ${keeps} in the ${plan.app}`;
}

// "1 contact, 2 transactions": singular when one (the 10/7 live test read "1 contacts").
function movesLine(pairs) {
  const by = new Map();
  for (const p of pairs) {
    for (const c of Object.values(p.inventory)) {
      const e = by.get(c.label) || { n: 0, singular: c.singular || c.label };
      e.n += c.ids.length;
      by.set(c.label, e);
    }
  }
  return by.size ? [...by].map(([l, e]) => `${e.n} ${String(e.n === 1 ? e.singular : l).toLowerCase()}`).join(', ') : 'no linked records';
}

function mergeSummary(plan) {
  const out = [...severity.block(plan.severity), mergeHeadline(plan), ''];
  const groups = new Map();
  for (const p of plan.pairs) {
    if (!groups.has(p.keep_id)) groups.set(p.keep_id, []);
    groups.get(p.keep_id).push(p);
  }
  for (const ps of groups.values()) {
    const k = ps[0];
    out.push(`  ${k.keep_name}${k.keep_created ? ` (${String(k.keep_created).slice(0, 4)})` : ''}  <-  ${ps.length} duplicate${ps.length === 1 ? '' : 's'}`);
    out.push(`    moves ${movesLine(ps)}`);
    const fills = [...new Set(ps.flatMap((p) => p.fill_labels))];
    if (fills.length) out.push(`    fills blank on the kept record: ${fills.join(', ')}`);
    const overrides = ps.filter((p) => p.name_override).map((p) => `'${p.duplicate_name}' (${p.name_override})`);
    if (overrides.length) out.push(`    names differ, confirmed: ${overrides.join('; ')}`);
  }
  const closed = plan.pairs.reduce((n, p) => n + p.closed_year_children, 0);
  if (closed) out.push('', `  ${closed} of the moved gifts are in closed fiscal years: their donor changes; amount, date and GL do not.`);
  const unread = [...new Set(plan.pairs.flatMap((p) => Object.keys(p.unreadable)))];
  if (unread.length) out.push('', `  Could not be read, so not listed (the merge still moves them): ${unread.join(', ')}`);
  out.push('', '  Can be undone with revert: the duplicate comes back and the records listed here move back.', '  Records in system tables are not listed and would stay on the kept record.');
  if (plan.refused.length) {
    out.push('', `Left out, will NOT be merged (${plan.refused.length}):`);
    for (const x of plan.refused.slice(0, 5)) out.push(`  ${x.name}: ${x.why}`);
  }
  out.push('', `Reason given: ${plan.reason}`);
  return out.join('\n');
}

function mergeDetail(plan, { id } = {}) {
  const out = [mergeHeadline(plan), '', `Requested by: ${plan.identity.fullname} (${plan.identity.email})`, `Reason given: ${plan.reason}`, `Made by: ${plan.source}`];
  if (id) out.push(`Plan: ${id}`);
  out.push('');
  plan.pairs.forEach((p, i) => {
    out.push(`${i + 1}. ${p.duplicate_name} (${p.duplicate_id}) into ${p.keep_name} (${p.keep_id})`);
    for (const c of Object.values(p.inventory)) out.push(`     ${c.label}: ${c.ids.length}`);
    for (const [c, v] of Object.entries(p.content)) if (c !== 'description') out.push(`     fills ${c}: ${v}`);
    out.push(`     adds to Description: ${p.content.description.split('\n').pop()}`);
    if (p.name_override) out.push(`     ! names differ, confirmed: ${p.name_override}`);
  });
  out.push('', `Relationships checked: ${plan.relationships_inventoried} (system tables not listed: ${plan.relationships_skipped.length})`);
  if (plan.refused.length) { out.push('', 'Left out, will NOT be merged:'); for (const x of plan.refused) out.push(`  - ${x.name}: ${x.why}`); }
  return out.join('\n');
}

// ---------- apply ----------

const MAX_AGE_MS = 24 * 3600 * 1000;

// Re-check one pair against live data before anything is written. null = still stands, else why.
async function recheckPair(dv, plan, p, rels, firstForKeep) {
  let keep;
  let dup;
  try {
    keep = raw(dv.get(`${plan.table}(${p.keep_id})`));
    dup = raw(dv.get(`${plan.table}(${p.duplicate_id})`));
  } catch (e) {
    return `a record could not be read: ${e.message.slice(0, 160)}`;
  }
  if (keep.statecode !== 0 || keep.merged) return 'the kept record is no longer active, or has been merged';
  if (dup.statecode !== 0 || dup.merged) return 'the duplicate is no longer active, or has already been merged';
  // The fill-ins were worked out against the kept record as it was; if those fields moved, they are stale.
  if (firstForKeep) {
    const moved = [...p.fill_blank, 'description'].filter((c) => !same(p.keep_before[c], keep[c]));
    if (moved.length) return `the kept record changed since the plan (${moved.join(', ')})`;
  }
  const inv = await takeInventory(dv, rels, p.duplicate_id);
  if (inventoryKey(inv.found) !== inventoryKey(p.inventory)) {
    return `the duplicate's linked records changed since the plan (${childCount(p.inventory)} then, ${childCount(inv.found)} now), so the plan would not show what moves`;
  }
  return null;
}

// The fill-ins and the description were worked out from the kept record as `keep_before` holds it (for a second merge into one
// record, as the first leaves it). Read again right before each send: an edit made while the approval waited, or a merge
// before it that did not land, stops this one (1.11.61 review round 5). null = as planned, else why.
function keptMoved(dv, plan, p) {
  const cols = [...new Set([...p.fill_blank, 'description'])];
  let keep;
  try { keep = raw(dv.get(`${plan.table}(${p.keep_id})?$select=${cols.join(',')}`, { strong: true })); } catch (e) {
    return `the kept record could not be read again just before the merge (${String((e && e.message) || e).slice(0, 160)})`;
  }
  const moved = cols.filter((c) => !same(p.keep_before[c], keep[c]));
  return moved.length ? `the kept record does not hold what this merge was worked out from (${moved.join(', ')}): it was edited since, or the merge before it into this record did not land. Plan it again` : null;
}

async function readBack(dv, plan, p) {
  const bad = [];
  const dup = raw(dv.get(`${plan.table}(${p.duplicate_id})?$select=merged,_masterid_value,statecode`));
  if (dup.merged !== true || String(dup._masterid_value || '').toLowerCase() !== p.keep_id || dup.statecode !== 1) {
    bad.push(`duplicate not marked merged into the kept record (merged=${dup.merged}, masterid=${dup._masterid_value}, statecode=${dup.statecode})`);
  }
  const rels = Object.values(p.inventory);
  const pages = await dv.getMany(rels.map((c) => `${c.set}?$select=${c.pk}&$filter=_${c.attr}_value eq ${p.keep_id}`));
  rels.forEach((c, i) => {
    if (!pages[i].ok) { bad.push(`${c.label}: could not read back (${pages[i].error.message.slice(0, 80)})`); return; }
    const now = new Set((pages[i].value.value || []).map((r) => String(r[c.pk]).toLowerCase()));
    const stuck = c.ids.filter((x) => !now.has(x));
    // A child count over one page is read back by its own query below rather than trusted.
    for (const x of stuck.slice(0, 50)) {
      try {
        const row = dv.get(`${c.set}(${x})?$select=_${c.attr}_value`);
        if (String(row[`_${c.attr}_value`] || '').toLowerCase() === p.keep_id) stuck.splice(stuck.indexOf(x), 1);
      } catch { /* stays stuck */ }
    }
    if (stuck.length) bad.push(`${c.label}: ${stuck.length} not moved`);
  });
  const keepNow = raw(dv.get(`${plan.table}(${p.keep_id})?$select=${Object.keys(p.content).join(',')}`));
  const missed = Object.keys(p.content).filter((c) => !same(keepNow[c], p.content[c]));
  if (missed.length) bad.push(`fill-ins did not land: ${missed.join(', ')}`);
  return bad;
}

async function applyMerge(plan, deps, { id, file, fs }) {
  const { access, connect, confirm, now = new Date(), sleep = pause, clock = Date.now } = deps;
  if (planTooOld(plan, now, MAX_AGE_MS)) throw new ApplyRefused(STALE_TEXT, 'stale_plan');
  const dv = connect(plan.host);
  const me = whoAmI(dv);
  if (me.systemuserid !== plan.identity.systemuserid) throw new ApplyRefused(`this plan was made by ${plan.identity.fullname}; you are signed in as ${me.fullname}. Nothing was written.`, 'different_person');
  const acc = mergeAccess(access, me.email, plan.env, dv);
  if (!acc.merge) throw new ApplyRefused(`your merge grant in the ${plan.app} has been removed.`, 'access_revoked');

  const { rels } = childRelationships(dv, MERGE_TABLES[plan.table].logical);
  const standing = [];
  const moved = [];
  const seenKeep = new Set();
  const cut = new Set(); // kept records with a merge left out: a later one was worked out from what that one leaves
  for (const p of plan.pairs) {
    const why = cut.has(p.keep_id) ? `a merge before it into ${p.keep_name} was left out, and this one was worked out from what that one leaves. Plan it again`
      : await recheckPair(dv, plan, p, rels, !seenKeep.has(p.keep_id));
    seenKeep.add(p.keep_id);
    if (why) cut.add(p.keep_id);
    if (why) moved.push({ name: `${p.duplicate_name} into ${p.keep_name}`, id: p.duplicate_id, why });
    else standing.push(p);
  }
  const view = { ...plan, pairs: standing, refused: [...plan.refused, ...moved] };
  if (!standing.length) {
    spendPlanFile(file, fs); // nothing was written: a left file only refuses again
    throw new ApplyRefused(['every pair changed since the plan, nothing to merge:', ...moved.map((m) => `  ${m.name}: ${m.why}`)].join('\n'), 'every_row_moved');
  }
  if (plan.severity) {
    view.severity = mergeSeverity(standing.length, plan.severity.warn_rows);
    if (severity.grew(plan.severity, view.severity)) throw new ApplyRefused('these merges are bigger now than when they were planned. Make a new plan.', 'severity_grew');
  }
  const answer = confirm({ summaryText: mergeSummary(view), detailText: mergeDetail(view, { id }), title: `SBRM: approve these merges in the ${plan.app}?` });
  const base = {
    time: now.toISOString(), plan_id: id, person: me, env: plan.env, app: plan.app, table: plan.table, mode: 'merge',
    source: plan.source, reason: plan.reason, approval: 'prompt', left_out: view.refused, headline: mergeHeadline(view),
  };
  if (!answer.approved) return { entry: { ...base, outcome: 'cancelled', note: answer.note || null, rows: [] }, outcome: 'cancelled', person: me, dv };

  const rows = [];
  let unanswers = 0;
  for (const p of standing) {
    const T = plan.labels;
    const out = {
      name: `${p.duplicate_name} into ${p.keep_name}`, id: p.duplicate_id, keep_id: p.keep_id,
      keep_before: p.keep_before, duplicate_before: p.duplicate_before, inventory: p.inventory, unreadable: p.unreadable,
      content: p.content, children: p.children, closed_year_children: p.closed_year_children, name_override: p.name_override, changes: [],
    };
    const stop = unanswers >= LOST_STOP ? `${LOST_STOP_TEXT}, so this one was not sent. Read the records above, then plan it again` : keptMoved(dv, plan, p);
    if (stop) { rows.push({ ...out, outcome: `not attempted: ${stop}` }); continue; }
    let sent = false;
    try {
      dv.merge({
        Target: { '@odata.type': T.odata_type, [T.primary_id]: p.keep_id },
        Subordinate: { '@odata.type': T.odata_type, [T.primary_id]: p.duplicate_id },
        UpdateContent: { '@odata.type': T.odata_type, ...p.content },
        PerformParentingChecks: false,
      });
      sent = true;
      const bad = await readBack(dv, plan, p);
      out.outcome = bad.length ? `read-back mismatch: ${bad.join('; ')}` : 'written';
    } catch (e) {
      // No answer to the Merge: the duplicate says whether it landed (one that landed and was logged "failed" could not be
      // undone from the log).
      const isMerged = () => {
        const d = dv.get(`${plan.table}(${p.duplicate_id})?$select=merged,_masterid_value`, { strong: true });
        return d.merged === true && String(d._masterid_value || '').toLowerCase() === p.keep_id;
      };
      const lost = !sent && unanswered(e) ? await landedLater(isMerged, sleep, clock) : null;
      if (lost === 'landed') {
        out.note = `${lostText(e)}, but the merge landed (re-read after it)`;
        try {
          const bad = await readBack(dv, plan, p);
          out.outcome = bad.length ? `read-back mismatch: ${bad.join('; ')}` : 'written';
        } catch (x) { out.outcome = `read-back failed: the merge went through but could not be read back: ${x.message}. Read both records before doing anything else`; }
      } else if (lost) {
        unanswers += 1;
        out.outcome = `failed: ${lostText(e)} and ${lost === 'unread' ? 'the duplicate could not be read again, so it is NOT KNOWN whether the merge landed' : 'the duplicate does not read as merged after 2 minutes. It may still land'}: read both records before running it again (${e.message})`;
      } else
      // Pool #6j9Rj4C4HjCPM3GJ (a): once the Merge was answered, a failure is the read-back's, never "failed" (Daian 12/11:
      // a DNS failure after the merge landed was logged as not merged).
      out.outcome = sent
        ? `read-back failed: the merge went through but could not be read back: ${e.message}. Read both records before doing anything else`
        : `failed: ${e.message}`;
    }
    rows.push(out);
  }
  const planLeft = spendPlanFile(file, fs);
  const written = rows.filter((r) => r.outcome === 'written').length;
  return { plan_left: planLeft, entry: { ...base, outcome: written === rows.length ? 'applied' : 'applied with problems', rows }, outcome: written === rows.length ? 'applied' : 'applied with problems', person: me, dv, written, rows, left_out: view.refused };
}

// ---------- undo (the rebuild, DESIGN.md §8c + §8f) ----------
//
// CORRECTED 10/7 by the first live undo (F&E Dev, accounts): `merged` and `masterid` are read-only to
// the API, but REACTIVATING a merged record makes Dataverse clear both itself, so the duplicate comes back
// un-merged. (The 10/7 morning claim "cannot be fully undone" came from metadata, not a test.) What the
// undo puts back, from the merge's Write Log entry:
//   1. the duplicate is reactivated (statecode 0 + the table's first active status);
//   2. every inventoried child STILL on the kept record is moved back to the duplicate; a child moved
//      since the merge is left out (someone moved it on purpose);
//   3. the fields the merge filled on the kept record go back to their before values, if they still hold
//      what the merge wrote (else left out: someone edited them since).
// Closed-year gifts may be moved back, the same exception as the merge (attribution, not finances;
// extended to the undo by inference 10/7, RULED by Dylan 11/18/26: an undo carries the same exception, as it only
// reverses the attribution the merge changed; 1.11.39 review F2). Same grant as merging.

function statusFor(dv, logical, state) {
  const r = dv.get(`EntityDefinitions(LogicalName='${logical}')/Attributes(LogicalName='statuscode')`
    + '/Microsoft.Dynamics.CRM.StatusAttributeMetadata?$select=LogicalName&$expand=OptionSet($select=Options)');
  const hit = ((r.OptionSet && r.OptionSet.Options) || []).find((o) => o.State === state);
  return hit ? hit.Value : null;
}

async function planUnmerge(dv, entry, { envs, access }) {
  if (!entry || entry.mode !== 'merge') throw new PlanRefused(['that plan is not a merge'], 'nothing_to_undo');
  if (!['applied', 'applied with problems'].includes(entry.outcome)) throw new PlanRefused([`that merge's outcome is "${entry.outcome}"; there is nothing to undo`], 'nothing_to_undo');
  // An entry that kept less than the undo reads is refused in plain words (1.11.55, pool #Ljg7PvQG57wp5cCF); it crashed.
  const tooLarge = tooLargeToUndo(entry) || (Array.isArray(entry.rows) ? null : `the log entry for plan ${entry.plan_id} lists no merges. ${fullEntryAt(entry)}`);
  if (tooLarge) throw new PlanRefused([tooLarge], 'nothing_to_undo');
  const envInfo = envs[entry.env];
  const T = MERGE_TABLES[entry.table];
  if (!T || !envInfo) throw new PlanRefused([`"${entry.table}" is not a table merges run on (${Object.keys(MERGE_TABLES).join(', ')}); this undo is refused.`], 'not_permitted');
  const identity = whoAmI(dv);
  const acc = mergeAccess(access, identity.email, entry.env, dv);
  if (!acc.merge) throw new PlanRefused([`${identity.fullname} has no merge grant in the ${envInfo.name}; undoing a merge needs the same grant (ask Dylan).`], 'not_permitted');
  const active = statusFor(dv, T.logical, 0);
  if (active === null) throw new PlanRefused([`${entry.table} has no active status to restore`], 'engine_bug');
  const table = loadTable(dv, entry.table);
  const labelOf = (c) => ((table && table.attrs.get(c)) || {}).label || c;

  const pairs = [];
  const refused = [];
  // 1.11.54 C1 review F3: a merge not logged "written" was skipped without a word. One that went through but was not read
  // back as planned is undone when the duplicate reads merged into that kept record now; any other is named with why.
  // Newest merge first (1.11.56, pool #L7vQmRwq7j8qppx8): two duplicates merged into ONE record each wrote on what the one before
  // left, so each undo is worked out against what the undo before it will leave (`after`), not against the live record.
  const after = new Map(); // kept record id -> the fields the undos planned so far put back
  // Kept record id -> fields a later merge's undo leaves as edited: the earlier ones leave them too, even when what a person
  // typed is exactly what the earlier merge wrote (review round 1 F1).
  const edited = new Map();
  // A merge not undone here: what it wrote stays. One whose entry lost its filled fields may have written any of them (ALL).
  const ALL = Symbol('every field');
  const leaveAlone = (r) => edited.set(r.keep_id, new Set([...(edited.get(r.keep_id) || []), ...(isObj(r.content) ? Object.keys(r.content) : [ALL])]));
  const leftAlone = (keepId, c) => edited.has(keepId) && (edited.get(keepId).has(c) || edited.get(keepId).has(ALL));
  for (const r of [...entry.rows].reverse()) {
    if (!isObj(r)) {
      refused.push({ name: '(a merge with no details)', id: null, why: `its log entry is damaged, so it cannot be undone from here. ${fullEntryAt(entry)}` });
      continue;
    }
    const outcome = String(r.outcome);
    // One with no answer may have landed since: whether it did is read from the duplicate just below.
    if (!/^(written$|read-back failed|read-back mismatch|failed: (the request timed out|no answer came back))/.test(outcome)) {
      refused.push({ name: r.name, id: r.id, why: `that merge was logged "${outcome}", so it is not undone from the log; if it may have landed, read both records` });
      continue;
    }
    if (!undoDetails(r)) {
      refused.push({ name: r.name, id: r.id, why: `its log entry does not keep the filled fields, their old values and the moved records, so it cannot be undone from here. ${fullEntryAt(entry)}` });
      // It may have written (review round 3 F2, 12/21/26): an earlier merge into the same record leaves those fields alone.
      if (typeof r.keep_id === 'string') leaveAlone(r);
      continue;
    }
    const dup = raw(dv.get(`${entry.table}(${r.id})?$select=statecode,merged,_masterid_value,${T.name}`));
    if (outcome !== 'written' && !(dup.merged === true && String(dup._masterid_value || '').toLowerCase() === String(r.keep_id).toLowerCase())) {
      refused.push({ name: r.name, id: r.id, why: `it was logged "${outcome.split(':')[0]}" and does not read as merged into the kept record now (undone since, or it never landed); read both records` });
      if (mergedElsewhere(dup, r.keep_id)) leaveAlone(r);
      continue;
    }
    if (mergedElsewhere(dup, r.keep_id)) {
      refused.push({ name: r.name, id: r.id, why: ELSEWHERE });
      leaveAlone(r);
      continue;
    }
    const keep = raw(dv.get(`${entry.table}(${r.keep_id})?$select=${[...Object.keys(r.content), T.name, 'statecode'].join(',')}`));
    Object.assign(keep, after.get(r.keep_id));
    // Children: still on the kept record -> moved back; anywhere else -> left out.
    const kids = Object.values(r.inventory || {}).flatMap((c) => c.ids.map((id) => ({ ...c, id })));
    const now = await dv.getMany(kids.map((k) => `${k.set}(${k.id})?$select=_${k.attr}_value`));
    const back = [];
    const leftKids = [];
    kids.forEach((k, i) => {
      const at = now[i].ok ? String(now[i].value[`_${k.attr}_value`] || '').toLowerCase() : null;
      const one = { set: k.set, attr: k.attr, nav: k.nav, label: k.label, singular: k.singular || k.label, id: k.id };
      if (at === r.keep_id) back.push(one);
      else leftKids.push({ ...one, why: now[i].ok ? 'moved since the merge, so it is left where it is' : 'could not be read' });
    });
    // The kept record's filled fields: restore only those still holding what the merge wrote.
    const restore = {};
    const kept = [];
    for (const [c, v] of Object.entries(r.content)) {
      if (same(keep[c], v) && !leftAlone(r.keep_id, c)) restore[c] = r.keep_before[c];
      else kept.push(c);
    }
    // Our own undo puts the duplicate back first, so a duplicate already active whose field holds the old value was undone
    // already, not edited.
    edited.set(r.keep_id, new Set([...(edited.get(r.keep_id) || []), ...kept.filter((c) => !(dup.statecode === 0 && same(keep[c], r.keep_before[c])))]));
    if (!back.length && !Object.keys(restore).length && dup.statecode === 0) {
      refused.push({ name: r.name, id: r.id, why: 'nothing left to put back (already undone, or changed since)' });
      continue;
    }
    after.set(r.keep_id, { ...after.get(r.keep_id), ...restore });
    pairs.push({
      keep_id: r.keep_id, duplicate_id: r.id, keep_name: keep[T.name], duplicate_name: dup[T.name],
      reactivate: dup.statecode === 0 ? null : { statecode: 0, statuscode: active },
      children: back, children_left: leftKids, restore, restore_now: Object.fromEntries(Object.keys(restore).map((c) => [c, keep[c] === undefined ? null : keep[c]])),
      fields_left: kept,
      labels: Object.fromEntries([...Object.keys(restore), ...kept].map((c) => [c, labelOf(c)])),
    });
  }
  if (!pairs.length) throw new PlanRefused(['nothing to undo:', ...refused.map((x) => `  ${x.name}: ${x.why}`)], 'nothing_to_undo');
  unmergeRules(dv, entry.table, pairs);
  const total = pairs.reduce((n, p) => n + p.children.length, 0);
  if (total > CHILD_CEILING) throw new PlanRefused([`this undo moves ${total} records back, over the ceiling of ${CHILD_CEILING} per approval`], 'too_big');
  return {
    contract: CONTRACT, kind: 'unmerge', env: entry.env, host: envInfo.host, app: envInfo.name, table: entry.table, mode: 'unmerge',
    source: `revert ${entry.plan_id}`, reason: `Undo merge plan ${entry.plan_id} ("${entry.headline}", by ${entry.person ? entry.person.fullname : 'unknown'}).`.slice(0, 500),
    identity, access: acc.level, reverts_plan_id: entry.plan_id,
    labels: { singular: T.logical, primary_id: T.id, primary_name: T.name },
    pairs, refused,
  };
}

// What an undo of a merge may touch, checked at plan AND apply (10/7 third pass: the undo was built from a
// Write Log entry, which anyone with Create on the log table could forge, and applied with no table rules):
// only the two donor tables merges run on; children only through a REAL merge-cascade relationship of that
// table (read from metadata now, never from the entry); restored fields only ordinary updatable columns.
const NEVER_RESTORE = new Set(['statecode', 'statuscode', 'merged', 'masterid', 'ownerid', 'owninguser', 'owningteam', 'owningbusinessunit', 'createdby', 'createdon', 'modifiedby', 'modifiedon']);
function unmergeRules(dv, tableSet, pairs) {
  const T = MERGE_TABLES[tableSet];
  if (!T) throw new PlanRefused([`"${tableSet}" is not a table merges run on (${Object.keys(MERGE_TABLES).join(', ')}); this undo is refused.`], 'not_permitted');
  const { rels } = childRelationships(dv, T.logical);
  const okChild = new Set(rels.map((r) => `${r.set}|${r.attr}|${r.nav}`));
  const table = loadTable(dv, tableSet);
  const bad = [];
  for (const p of pairs) {
    for (const k of p.children || []) {
      if (!okChild.has(`${k.set}|${k.attr}|${k.nav}`) || APP_DEFINITION_SETS.has(k.set) || TOOLKIT_SETS.has(k.set)) bad.push(`${k.set}.${k.attr} is not a merge child of ${tableSet}`);
    }
    for (const c of Object.keys(p.restore || {})) {
      const a = table && table.attrs.get(c);
      if (!a || !a.update || NEVER_RESTORE.has(c) || a.attributeOf) bad.push(`${c} is not a field an undo restores`);
    }
  }
  if (bad.length) throw new PlanRefused(['this undo names things a merge never touches, so it is refused:', ...[...new Set(bad)].slice(0, 8).map((b) => `  ${b}`)], 'not_permitted');
  return T;
}

function unmergeSummary(plan) {
  const n = plan.pairs.length;
  const out = [`Undo ${n} merge${n === 1 ? '' : 's'} in the ${plan.app}`, ''];
  for (const p of plan.pairs) {
    out.push(`  ${p.duplicate_name}  <-  back out of ${p.keep_name}`);
    if (p.reactivate) out.push('    reactivates it');
    if (p.children.length) out.push(`    moves back ${movesLine([{ inventory: groupKids(p.children) }])}`);
    const lab = (c) => (p.labels && p.labels[c]) || c;
    const fields = Object.keys(p.restore);
    // The VALUES each field goes back to are shown, not only the field names (10/7 third pass).
    const shown = (v) => (v === null || v === undefined || v === '' ? '(blank)' : String(v).length > 60 ? `${String(v).slice(0, 60)}...` : String(v));
    for (const c of fields) out.push(`    on ${p.keep_name}: ${lab(c)} -> ${shown(p.restore[c])}`);
    if (p.children_left.length) out.push(`    leaves ${p.children_left.length} record(s) where they are (moved since the merge)`);
    if (p.fields_left.length) out.push(`    leaves ${p.fields_left.map(lab).join(', ')} as is (edited since the merge)`);
  }
  out.push('', '  Reactivating the duplicate also clears its merged mark (Dataverse does that itself).', '  Records in system tables that the merge moved are not moved back.', '', `Reason given: ${plan.reason}`);
  if (plan.refused.length) { out.push('', 'Left out:'); for (const x of plan.refused) out.push(`  ${x.name}: ${x.why}`); }
  return out.join('\n');
}

function groupKids(kids) {
  const g = Object.create(null); // a label from a damaged entry may be a built-in name ("constructor")
  for (const k of kids) {
    g[k.label] = g[k.label] || { label: k.label, singular: k.singular, ids: [] };
    g[k.label].ids.push(k.id);
  }
  return g;
}

// 1.11.54 C1 review r2 F1: reactivating a duplicate clears its merged mark, so one merged into ANOTHER record since is left
// alone (its children and the kept record's fields too), at plan and again at apply.
const ELSEWHERE = 'it was merged into another record since, so this undo leaves it alone; undo that merge first';
function mergedElsewhere(dup, keepId) {
  return dup.merged === true && String(dup._masterid_value || '').toLowerCase() !== String(keepId).toLowerCase();
}

// What the approval shows: the plan's pairs cut down to the steps that still stand (1.11.55, pool #LRF2H7gr6CF7pPqF). New
// objects: the steps themselves keep pointing at the plan's own pairs.
function standingPairs(pairs, steps) {
  return pairs.map((p) => {
    const mine = steps.filter((s) => s.p === p);
    const has = (kind) => mine.some((s) => s.kind === kind);
    return mine.length ? { ...p, reactivate: has('reactivate') ? p.reactivate : null, children: mine.filter((s) => s.kind === 'child').map((s) => s.k), restore: has('restore') ? p.restore : {} } : null;
  }).filter(Boolean);
}

// A write with no answer may still have landed (pool #LmH2RmgChJ5mcR34): `look` is asked every 10 s for up to 2 minutes, as
// lib/apply.js does, and the write is never sent again. 'landed', 'not there' (it may still land), or 'unread' when the
// last look could not read.
const LOST_POLL_MS = 10 * 1000;
const LOST_RECHECK_MS = 2 * 60 * 1000;
function pause(ms) { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms); }
async function landedLater(look, sleep, clock) {
  const start = clock();
  let last = 'unread';
  let final = false;
  for (let waited = 0; ; waited += LOST_POLL_MS) {
    try { last = (await look()) ? 'landed' : 'not there'; } catch { last = 'unread'; }
    if (last === 'landed' || final || waited >= LOST_RECHECK_MS) return last;
    await sleep(LOST_POLL_MS);
    if (clock() - start >= LOST_RECHECK_MS) final = true;
  }
}

async function applyUnmerge(plan, deps, { id, file, fs }) {
  const { access, connect, confirm, now = new Date(), sleep = pause, clock = Date.now } = deps;
  if (planTooOld(plan, now, MAX_AGE_MS)) throw new ApplyRefused(STALE_TEXT, 'stale_plan');
  const dv = connect(plan.host);
  const me = whoAmI(dv);
  if (me.systemuserid !== plan.identity.systemuserid) throw new ApplyRefused(`this plan was made by ${plan.identity.fullname}; you are signed in as ${me.fullname}. Nothing was written.`, 'different_person');
  if (!mergeAccess(access, me.email, plan.env, dv).merge) throw new ApplyRefused(`your merge grant in the ${plan.app} has been removed.`, 'access_revoked');
  // The same rules as at plan, from live metadata, and the reactivation is always exactly "active".
  try { unmergeRules(dv, plan.table, plan.pairs); } catch (e) { throw new ApplyRefused(e.message, 'not_permitted'); }
  const active = statusFor(dv, MERGE_TABLES[plan.table].logical, 0);
  for (const p of plan.pairs) if (p.reactivate) p.reactivate = { statecode: 0, statuscode: active };

  // Re-check every step against live data and take each version tag for If-Match.
  const steps = [];
  const leftOut = [];
  const after = new Map(); // kept record id -> what the restores before this one leave (two merges into one record)
  const held = new Map(); // kept record id -> fields of a restore left out here: an earlier merge's restore of them is left out too
  const hold = (p) => held.set(p.keep_id, [...(held.get(p.keep_id) || []), ...Object.keys(p.restore)]);
  for (const p of plan.pairs) {
    const d = dv.get(`${plan.table}(${p.duplicate_id})?$select=statecode,merged,_masterid_value`);
    if (mergedElsewhere(d, p.keep_id)) { leftOut.push({ name: p.duplicate_name, id: p.duplicate_id, why: ELSEWHERE }); hold(p); continue; }
    // Already active at plan, so the plan has no step to put it back: inactive now means nothing is moved onto it (r4 F2).
    if (!p.reactivate && d.statecode !== 0) { leftOut.push({ name: p.duplicate_name, id: p.duplicate_id, why: 'it was made inactive since the plan, so nothing is moved back onto it; plan the undo again' }); hold(p); continue; }
    if (p.reactivate) {
      if (d.statecode === 0) leftOut.push({ name: p.duplicate_name, id: p.duplicate_id, why: 'already active' });
      else steps.push({ kind: 'reactivate', p, set: plan.table, id: p.duplicate_id, body: p.reactivate, etag: d['@odata.etag'] });
    }
    for (const k of p.children) {
      let c;
      try { c = dv.get(`${k.set}(${k.id})?$select=_${k.attr}_value`); } catch { leftOut.push({ name: k.label, id: k.id, why: 'no longer exists' }); continue; }
      if (String(c[`_${k.attr}_value`] || '').toLowerCase() !== p.keep_id) leftOut.push({ name: k.singular, id: k.id, why: 'moved since the plan' });
      else steps.push({ kind: 'child', p, k, set: k.set, id: k.id, body: { [`${k.nav}@odata.bind`]: `/${plan.table}(${p.duplicate_id})` }, etag: c['@odata.etag'] });
    }
    if (Object.keys(p.restore).length) {
      const keep = dv.get(`${plan.table}(${p.keep_id})?$select=${Object.keys(p.restore).join(',')}`);
      const etag = keep['@odata.etag'];
      Object.assign(keep, after.get(p.keep_id));
      const moved = Object.keys(p.restore).filter((c) => (held.get(p.keep_id) || []).includes(c) || !same(keep[c], p.restore_now[c]));
      if (moved.length) {
        leftOut.push({ name: p.keep_name, id: p.keep_id, why: `edited since the plan (${moved.join(', ')})` });
        hold(p);
      } else {
        // The second restore of one record looks at it again just before it writes: the first moved its version.
        steps.push({ kind: 'restore', p, set: plan.table, id: p.keep_id, body: p.restore, etag, again: after.has(p.keep_id) });
        after.set(p.keep_id, { ...after.get(p.keep_id), ...p.restore });
      }
    }
  }
  if (!steps.length) {
    spendPlanFile(file, fs); // nothing was written: a left file only refuses again
    throw new ApplyRefused(['everything changed since the plan, nothing to undo:', ...leftOut.map((m) => `  ${m.name}: ${m.why}`)].join('\n'), 'every_row_moved');
  }
  const view = { ...plan, pairs: standingPairs(plan.pairs, steps), refused: [...plan.refused, ...leftOut] };
  const answer = confirm({ summaryText: unmergeSummary(view), detailText: unmergeSummary(view), title: `SBRM: undo these merges in the ${plan.app}?` });
  const base = {
    time: now.toISOString(), plan_id: id, person: me, env: plan.env, app: plan.app, table: plan.table, mode: 'unmerge',
    source: plan.source, reason: plan.reason, approval: 'prompt', left_out: view.refused, headline: unmergeSummary(view).split('\n')[0],
    reverts_plan_id: plan.reverts_plan_id,
  };
  if (!answer.approved) return { entry: { ...base, outcome: 'cancelled', rows: [] }, outcome: 'cancelled', person: me, dv, written: 0, rows: [], left_out: view.refused };

  // Order: the duplicate first (so children point at an active record), then the children, then the kept record.
  const order = { reactivate: 0, child: 1, restore: 2 };
  // 1.11.54 C1 review r3 F1 (ruled in by Dylan 12/15/26): nothing else of a pair is written unless its duplicate read back
  // active; its gifts would land on a record still inactive and merged. Undoing the merge again picks up what is left.
  const notBack = new Map(); // pair -> why nothing else of it is written
  // 1.11.55 (pool #Lq8M29X4vvvgM79c): the duplicate is read again just before the first gift of its pair is moved (or, with
  // none to move, before the kept record's fields go back), for every pair: one made inactive or merged into another record
  // in between, or that cannot be read, gets nothing. What remains is the seconds between that read and the writes.
  const lookedAgain = new Set();
  const lookAgain = (p) => {
    lookedAgain.add(p);
    try {
      const d = dv.get(`${plan.table}(${p.duplicate_id})?$select=statecode,merged,_masterid_value`, { strong: true });
      if (d.statecode !== 0 || mergedElsewhere(d, p.keep_id)) notBack.set(p, 'is not active now (it was made inactive or merged into another record after the check)');
    } catch (e) {
      notBack.set(p, `could not be read again just before this step (${(e && e.message) || e})`);
    }
  };
  const rows = [];
  const landed = new Map(); // kept record id -> whether its last restore was written and read back
  // Pool #LxWG4QHcpGW9cVXc: one moved record pointing at the duplicate through two columns has a step per column, all
  // checked before any write. A move after the first on that record looks at it again: the earlier one changed its version.
  // Only after one that was accepted: when it failed, for whatever reason, the next is not sent, so a refused first move
  // never leaves the record half moved (1.11.61 review, both rounds).
  // Does the record hold what this step wrote?
  const holds = (conn, s, opts) => {
    const cols = s.kind === 'child' ? [`_${s.k.attr}_value`] : Object.keys(s.body);
    const back = conn.get(`${s.set}(${s.id})?$select=${cols.join(',')}`, opts);
    return s.kind === 'child'
      ? String(back[`_${s.k.attr}_value`] || '').toLowerCase() === s.p.duplicate_id
      : Object.entries(s.body).every(([c, v]) => same(back[c], v));
  };
  const childMoved = new Map(); // "set|id" of a moved record a move was already sent for -> whether it was accepted
  let unanswers = 0;
  for (const s of steps.sort((a, b) => order[a.kind] - order[b.kind])) {
    const name = s.kind === 'child' ? `${s.k.singular} back to ${s.p.duplicate_name}` : s.kind === 'reactivate' ? `reactivate ${s.p.duplicate_name}` : `restore fields on ${s.p.keep_name}`;
    const out = { name, id: s.id, step: s.kind, set: s.set, body: s.body };
    if (unanswers >= LOST_STOP) {
      if (s.kind === 'restore') landed.set(s.id, false);
      rows.push({ ...out, outcome: `not attempted: ${LOST_STOP_TEXT}, so this was not sent. Undo the merge again to pick up what is left` });
      continue;
    }
    if (s.kind !== 'reactivate' && !notBack.has(s.p) && !lookedAgain.has(s.p)) lookAgain(s.p);
    if (notBack.has(s.p)) {
      if (s.kind === 'restore') landed.set(s.id, false);
      rows.push({ ...out, outcome: `not attempted: ${s.p.duplicate_name} ${notBack.get(s.p)}, so nothing else of this pair was changed` });
      continue;
    }
    let { etag } = s;
    if (s.again) {
      let stop = landed.get(s.id) ? null : `the restore before this one on ${s.p.keep_name} did not land`;
      if (!stop) try {
        const k = dv.get(`${s.set}(${s.id})?$select=${Object.keys(s.body).join(',')}`, { strong: true });
        const moved = Object.keys(s.body).filter((c) => !same(k[c], s.p.restore_now[c]));
        if (moved.length) stop = `${s.p.keep_name} does not hold what the restore before this one leaves (${moved.join(', ')}; that one did not land, or it was edited since)`;
        etag = k['@odata.etag'];
        if (!stop && !etag) stop = `no version tag came back for ${s.p.keep_name}, so the write could not be protected`;
      } catch (e) {
        stop = `${s.p.keep_name} could not be read again after the restore before this one (${(e && e.message) || e})`;
      }
      if (stop) { landed.set(s.id, false); rows.push({ ...out, outcome: `not attempted: ${stop}` }); continue; }
    }
    if (s.kind === 'child' && childMoved.has(`${s.set}|${s.id}`)) {
      let stop = childMoved.get(`${s.set}|${s.id}`) ? null : 'the move before this one on it did not go through (see its own line)';
      if (!stop) try {
        const c = dv.get(`${s.set}(${s.id})?$select=_${s.k.attr}_value`, { strong: true });
        if (String(c[`_${s.k.attr}_value`] || '').toLowerCase() !== s.p.keep_id) stop = `its ${s.k.attr} was moved since the check, so it is left where it is`;
        etag = c['@odata.etag'];
        if (!stop && !etag) stop = `no version tag came back for it, so the write could not be protected`;
      } catch (e) {
        stop = `it could not be read again after the move before this one (${(e && e.message) || e})`;
      }
      if (stop) { rows.push({ ...out, outcome: `not attempted: ${stop}` }); continue; }
    }
    let sent = false;
    try {
      if (s.kind === 'child') childMoved.set(`${s.set}|${s.id}`, false);
      dv.update(s.set, s.id, s.body, etag);
      sent = true;
      if (s.kind === 'child') childMoved.set(`${s.set}|${s.id}`, true);
      const ok = holds(dv, s);
      out.outcome = ok ? 'written' : 'read-back mismatch';
      if (s.kind === 'child' && !ok) childMoved.set(`${s.set}|${s.id}`, false); // it did not stay where it was moved
    } catch (e) {
      const lost = !sent && unanswered(e) ? await landedLater(() => holds(dv, s, { strong: true }), sleep, clock) : null;
      if (lost && lost !== 'landed') unanswers += 1;
      if (s.kind === 'child' && lost === 'landed') childMoved.set(`${s.set}|${s.id}`, true);
      if (lost === 'landed') Object.assign(out, { outcome: 'written', note: `${lostText(e)}, but the change landed (re-read after it)` });
      else if (lost) out.outcome = `failed: ${lostText(e)} and ${lost === 'unread' ? 'the record could not be read again, so it is NOT KNOWN whether the change landed' : 'the change was not there after 2 minutes. It may still land'}: read the record before undoing again (${e.message})`;
      // As for the merge itself (pool #6j9Rj4C4HjCPM3GJ): once the update was answered, a failure is the read-back's.
      else out.outcome = sent ? `read-back failed: the write went through but could not be read back: ${e.message}` : `failed: ${e.message}`;
    }
    if (s.kind === 'restore') landed.set(s.id, out.outcome === 'written');
    if (s.kind === 'reactivate' && out.outcome !== 'written') notBack.set(s.p, 'was not read back active (see its own line)');
    rows.push(out);
  }
  const planLeft = spendPlanFile(file, fs);
  const written = rows.filter((r) => r.outcome === 'written').length;
  const outcome = written === rows.length ? 'applied' : 'applied with problems';
  return { plan_left: planLeft, entry: { ...base, outcome, rows }, outcome, person: me, dv, written, rows, left_out: view.refused };
}

module.exports = {
  validateMergeJob, planMerge, applyMerge, mergeSummary, mergeDetail, mergeHeadline, sameName, nameKey,
  takeInventory, childRelationships, fillIns, mergeAccess, MERGE_TABLES, CHILD_CEILING,
  planUnmerge, applyUnmerge, unmergeSummary,
};

