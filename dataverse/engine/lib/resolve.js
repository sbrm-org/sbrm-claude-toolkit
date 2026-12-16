'use strict';
// Live resolution of a validated job into a plan (CONTRACT.md §4). READS ONLY.
//
// Every fact the person will approve is computed here from the job plus live reads:
// who is asking, whether they may write, which columns exist and what they are called,
// each target's CURRENT values, duplicates, and the linked records' real names.

const { loadTable, choiceLabels, refTable, dateBehaviours, textLimits, isChoice, NUMERIC, OWNER, OWNER_SETS } = require('./meta');
const closedYear = require('./closedyear');
const { toLocalMidnight, dateOnlyErrors } = require('./localdate');
const { resolveAccess, TOOLKIT_SETS, LOG_TABLES, APP_DEFINITION_SETS } = require('./access');
const { BIND_KEY, BIND_VALUE } = require('./contract');
const { DataverseError } = require('./cli');

const { normalize, atLeast } = require('./levels');
const severity = require('./severity');

const LOOKUP_TYPES = new Set(['Lookup', 'Customer', 'Owner']);

// `code` is the fixed reason the event record and the review count on (DESIGN.md §7 D2, lib/events.js).
class PlanRefused extends Error {
  constructor(reasons, code = null) {
    super(reasons.join('\n'));
    this.name = 'PlanRefused';
    this.reasons = reasons;
    this.code = code;
  }
}

// ---------- identity + access ----------

function whoAmI(dv) {
  const me = dv.get('WhoAmI');
  const u = dv.get(`systemusers(${me.UserId})?$select=fullname,internalemailaddress,domainname`);
  const email = String(u.internalemailaddress || u.domainname || '').toLowerCase();
  return { systemuserid: me.UserId, fullname: u.fullname, email };
}

// { level } for one person in one environment: read | write | develop | admin (lib/levels.js).
function accessFor(access, email, env) {
  const person = ((access && access.people) || {})[email] || {};
  return { level: normalize((person.envs || {})[env] || 'read') };
}

// ---------- value comparison + display ----------

function asDateMidnight(v) {
  if (typeof v !== 'string' || v.length < 10 || (v.slice(0, 10).match(/-/g) || []).length !== 2) return null;
  const rest = v.slice(10);
  return ['', 'T00:00:00', 'T00:00:00Z', 'T00:00:00.000', 'T00:00:00.000Z', 'T00:00:00.0000000'].includes(rest) ? v.slice(0, 10) : null;
}

// Same rules as dataverse_write.py `_same`, plus GUID case and number-vs-numeric-string.
// Narrow on purpose: a different date, or the same date at a non-midnight time, differs.
function same(a, b) {
  // Dataverse stores and returns an empty text value as null, so "" and blank are the same value
  // (otherwise writing "" reads back as a mismatch, and "" -> blank looks like a change). 10/7/26.
  if (a === undefined || a === '') a = null;
  if (b === undefined || b === '') b = null;
  if (a === null || b === null) return a === b;
  if (typeof a === 'number' || typeof b === 'number') {
    const x = Number(a);
    const y = Number(b);
    return Number.isFinite(x) && Number.isFinite(y) && Math.abs(x - y) < 0.005;
  }
  if (typeof a === 'string' && typeof b === 'string') {
    if (a === b) return true;
    if (/^[0-9a-f-]{36}$/i.test(a) && a.toLowerCase() === b.toLowerCase()) return true;
    const da = asDateMidnight(a);
    return da !== null && da === asDateMidnight(b);
  }
  return a === b;
}

function money(n) {
  const v = Number(n);
  const s = Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (v < 0 ? '-$' : '$') + s;
}

function clip(s, n = 120) {
  s = String(s);
  return s.length > n ? `${s.slice(0, n)}... (${s.length} characters)` : s;
}

// ---------- columns ----------

function caseHint(navs, nav) {
  const hit = [...navs.keys()].find((k) => k.toLowerCase() === nav.toLowerCase());
  return hit ? ` (did you mean "${hit}@odata.bind"? navigation properties are case-sensitive)` : '';
}

function resolveColumns(table, job) {
  const errs = [];
  const columns = {};
  const byAttr = new Map();
  const write = job.mode === 'create' ? 'create' : 'update';
  for (const key of job.bodyKeys) {
    const m = BIND_KEY.exec(key);
    let col;
    if (m) {
      const nav = table.navs.get(m[1]);
      if (!nav) { errs.push(`"${key}": ${table.entity.plural} has no lookup "${m[1]}"${caseHint(table.navs, m[1])}`); continue; }
      const attr = table.attrs.get(nav.attr);
      col = { key, kind: 'lookup', attr: nav.attr, readKey: `_${nav.attr}_value`, referenced: nav.referenced, type: attr ? attr.type : 'Lookup', label: attr ? attr.label : nav.attr };
      if (attr && !attr[write]) errs.push(`"${col.label}" (${key}) cannot be set on ${write}`);
    } else {
      const attr = table.attrs.get(key);
      if (!attr) { errs.push(`"${key}": ${table.entity.plural} has no column by that name`); continue; }
      if (LOOKUP_TYPES.has(attr.type)) { errs.push(`"${key}" is a lookup; set it with "<NavigationProperty>@odata.bind"`); continue; }
      if (attr.attributeOf) { errs.push(`"${key}" is computed from ${attr.attributeOf} and cannot be written`); continue; }
      if (!attr[write]) { errs.push(`"${attr.label}" (${key}) cannot be set on ${write}`); continue; }
      col = { key, kind: 'plain', attr: key, readKey: key, type: attr.type, typeName: attr.typeName, label: attr.label };
    }
    // A polymorphic lookup (Customer, Owner) has one key per target table, all writing one column with one read key.
    // A job may bind a different arm on each row (a donor batch with contact and account donors, D-1052 / D-1054);
    // only ONE row setting two arms is refused, below (CONTRACT.md: both arms in one body).
    if (byAttr.has(col.attr) && !(col.kind === 'lookup' && columns[byAttr.get(col.attr)].kind === 'lookup')) {
      errs.push(`"${key}" and "${byAttr.get(col.attr)}" both set ${col.label}`); continue;
    }
    if (!byAttr.has(col.attr)) byAttr.set(col.attr, key);
    columns[key] = col;
  }
  for (const r of job.rows) {
    const seen = new Map();
    for (const key of Object.keys(r.body)) {
      const col = columns[key];
      if (!col) continue;
      if (seen.has(col.attr)) errs.push(`${r.name}: "${seen.get(col.attr)}" and "${key}" both set ${col.label}`);
      else seen.set(col.attr, key);
    }
  }

  // verify: must include every column the job writes (an unverified column has no read-back
  // and no logged `before`, so it could not be reverted, R3). It may add more to watch.
  const verifyAttrs = job.verify ? [...job.verify] : [...byAttr.keys()];
  if (job.verify) {
    const missing = [...byAttr.keys()].filter((a) => !job.verify.includes(a));
    if (missing.length) errs.push(`"verify" leaves out written column(s) ${missing.join(', ')}; every written column is read back`);
  }
  const verify = [];
  for (const a of verifyAttrs) {
    const attr = table.attrs.get(a);
    if (!attr) { errs.push(`verify: ${table.entity.plural} has no column "${a}"`); continue; }
    if (!attr.read) { errs.push(`verify: "${a}" cannot be read back`); continue; }
    verify.push({ attr: a, readKey: LOOKUP_TYPES.has(attr.type) ? `_${a}_value` : a, label: attr.label });
  }

  if (job.amount_field) {
    const c = columns[job.amount_field];
    if (c && !NUMERIC.has(c.type)) errs.push(`"amount_field" ${job.amount_field} is not a number or currency column`);
  }
  return { columns, verify, errs };
}

// Choice values must be real options; the label map is kept for display.
function checkChoices(dv, table, job, columns) {
  const errs = [];
  for (const col of Object.values(columns)) {
    const attr = table.attrs.get(col.attr);
    if (!isChoice(attr)) continue;
    const labels = choiceLabels(dv, table, col.attr);
    col.choices = [...labels.entries()];
    job.rows.forEach((r) => {
      if (!(col.key in r.body)) return;
      const v = r.body[col.key];
      if (v === null) return;
      if (attr.type === 'Boolean') {
        if (typeof v !== 'boolean') errs.push(`${r.name}: ${col.label} must be true or false`);
        return;
      }
      const parts = attr.type === 'Virtual' ? String(v).split(',').map((s) => Number(s.trim())) : [v];
      for (const p of parts) if (!Number.isInteger(p) || !labels.has(p)) errs.push(`${r.name}: ${col.label} has no option ${p}`);
    });
  }
  return errs;
}

function choiceText(col, v) {
  if (v === null || v === undefined) return null;
  const map = new Map(col.choices || []);
  if (col.type === 'Virtual') return String(v).split(',').map((s) => map.get(Number(s.trim())) || s.trim()).join(', ');
  return map.has(v) ? map.get(v) : String(v);
}

function display(col, v, formatted) {
  if (v === null || v === undefined || v === '') return '(blank)';
  if (formatted !== undefined && formatted !== null) return clip(formatted);
  if (col.choices) return choiceText(col, v);
  if (col.type === 'Money') return money(v);
  return clip(v);
}

// ---------- the plan ----------

function planJob(dv, job, { envs, access, warnRows }) {
  const envInfo = envs[job.env];
  const identity = whoAmI(dv);
  if (!identity.email) throw new PlanRefused(['could not read your email from Dataverse; access cannot be checked'], 'no_identity');
  const acc = accessFor(resolveAccess(access, dv, job.env), identity.email, job.env);
  if (!atLeast(acc.level, 'write')) {
    throw new PlanRefused([`${identity.fullname} (${identity.email}) has read access to the ${envInfo.name}, not write. Ask Dylan if this should change.`], 'access_read');
  }
  // The app's own definitions (flows, forms, views, connections, solutions, roles, users) are never a
  // records job, at any level (10/7 review): kind component / schema, which check what they must.
  if (APP_DEFINITION_SETS.has(job.table)) {
    // An environment variable's value has its own kind (1.11.12): say so, rather than send the person to the portal.
    const settingHint = /^environmentvariable(?:value|definition)s$/.test(job.table)
      ? ' A setting\'s current value (an environment variable) is changed with kind "setting", which takes admin access.'
      : '';
    // So does a person's security roles (1.11.13).
    const roleHint = /^(?:systemusers|roles|teams)$/.test(job.table)
      ? ' A person\'s security roles are given or taken with kind "role", which takes admin access. An application user is made or switched off with kind "appuser", and a new SBRM role with kind "securityrole" (both admin).'
      : '';
    // And a duplicate-detection rule (11/16/26).
    const dupeHint = /^duplicaterule(?:condition)?s$/.test(job.table)
      ? ' A duplicate-detection rule (its conditions, on or off, or a new one) is changed with kind "duperule", which takes admin access.'
      : '';
    // And a command-bar button (1.11.43).
    const commandHint = /^appaction(?:rule)?s$/.test(job.table)
      ? ' A built-in button (Deactivate, Activate, New) is hidden for one SBRM table in one app with kind "command", which takes admin access.'
      : '';
    throw new PlanRefused([`${job.table} holds the app's own definitions, not records. Change a view, form, sitemap or flow with an app change (kind "component"; tables and columns are kind "schema"), which takes develop access.${settingHint}${roleHint}${dupeHint}${commandHint} Other access settings, and users themselves, are changed in the admin portal.`], 'not_permitted');
  }
  // No cap on how many rows (ruled 10/7: "I dont think placing caps on writes makes sense"); a big change
  // is flagged by its severity instead, below.
  // The toolkit's own tables (who may write, the Write Log, the events) change only with admin access
  // (10/7): nobody's Claude grants itself access or edits the record of what it did.
  if (TOOLKIT_SETS.has(job.table) && !atLeast(acc.level, 'admin')) {
    throw new PlanRefused([`the toolkit's own tables (who may write, the Write Log, the events) are changed only by an admin of the toolkit in the ${envInfo.name}. Ask Dylan.`], 'not_permitted');
  }
  // The record of what happened is append-only for everyone, admins included: a log row is never edited
  // or deleted through the toolkit (access is revoked by deleting or editing a Write Access row instead).
  if (LOG_TABLES.has(job.table) && job.mode !== 'create') {
    throw new PlanRefused(['the Write Log and the event table are append-only: their rows are never changed or deleted through the toolkit (an event is closed with `resolve`).'], 'not_permitted');
  }

  const table = loadTable(dv, job.table);
  if (!table) throw new PlanRefused([`there is no table "${job.table}" in the ${envInfo.name}`], 'table_missing');
  const { columns, verify, errs } = resolveColumns(table, job);
  if (errs.length) throw new PlanRefused(errs, 'invalid_job');
  const choiceErrs = checkChoices(dv, table, job, columns);
  if (choiceErrs.length) throw new PlanRefused(choiceErrs, 'invalid_job');
  // A date-only, user-local column (a gift's book date) is written as local midnight on the day it names, before
  // the closed-year check reads it and before the plan is signed (lib/localdate.js; batch 2026_863, 10/14/26).
  // A true date-only column takes a bare date (D-1874): refused here, not by Dataverse after the approval.
  if (Object.values(columns).some((c) => c.kind === 'plain' && c.type === 'DateTime')) {
    const behaviours = dateBehaviours(dv, table);
    toLocalMidnight(job, columns, behaviours);
    const dateErrs = dateOnlyErrors(job, columns, behaviours);
    if (dateErrs.length) throw new PlanRefused(dateErrs, 'invalid_job');
  }

  // Text longer than a column holds is refused here, per row, not by Dataverse part-way through an apply (pool
  // #6j9Rj59j4qjcjgwr: D-3039 wrote 1 of 2, S-1202 wrote 6 of 7). Read only when the job writes a text column.
  const textTypes = [...new Set(Object.values(columns).filter((c) => c.kind === 'plain' && (c.type === 'String' || c.type === 'Memo')).map((c) => c.type))];
  const maxLen = textTypes.length ? textLimits(dv, table, textTypes) : new Map();
  const tooLong = (body) => {
    for (const [key, v] of Object.entries(body)) {
      const col = columns[key];
      if (!col || typeof v !== 'string' || !maxLen.has(col.attr)) continue;
      const max = maxLen.get(col.attr);
      if (v.length > max) return `${col.label} is ${v.length} characters long; the column holds at most ${max}. Shorten it and plan again`;
    }
    return null;
  };

  const hasState = table.attrs.has('statecode');
  // The closed-year guard (DESIGN.md §8d): the book-date column of a guarded table, from envs.json.
  const guard = closedYear.guardFor(envInfo, job.table);
  if (guard && !table.attrs.has(guard)) throw new PlanRefused([`the closed-year guard names ${guard}, which ${table.entity.plural} does not have (envs.json)`], 'engine_bug');
  // The declared lock (Dylan 12/1/26), read once for this plan; unreadable refuses the whole plan (fail closed).
  let fyLock = null;
  if (guard) {
    try { fyLock = closedYear.load(dv); } catch (e) {
      if (e instanceof closedYear.ClosedYearUnavailable) throw new PlanRefused([e.message], e.reason);
      throw e;
    }
  }
  // The lookups a closed-year record may still have set or cleared (the pledge link, closedyear.linkFix).
  const links = guard ? closedYear.linksFor(envInfo, job.table) : [];
  const donorNavs = guard ? closedYear.donorFor(envInfo, job.table) : []; // its donor, changed alone (closedyear.donorFix)
  // createdon rides along on a guarded table: the late-entry exception needs it (closedyear.lateEntry).
  const created = guard && table.attrs.has('createdon') ? 'createdon' : null;
  const readKeys = [...new Set([...verify.map((v) => v.readKey), ...(hasState ? ['statecode'] : []), table.entity.primaryName, guard, created].filter(Boolean))];
  const rows = [];
  const refused = [];
  const targetNames = new Map(); // "<column key> /set(guid)" -> display name | null when missing

  // Cached per COLUMN and bind (1.11.27 review F1): two arms of one lookup may name the same "/set(guid)", and each arm
  // must check its own target table.
  const lookupTarget = (col, bind) => {
    const cacheKey = `${col.key} ${bind}`;
    if (targetNames.has(cacheKey)) return targetNames.get(cacheKey);
    const [, set, guid] = BIND_VALUE.exec(bind);
    // An Owner lookup points at a user or a team, never at the abstract owner table (meta.js OWNER_SETS, R-1035).
    const owner = col.referenced === OWNER;
    const ref = owner ? (OWNER_SETS[set] ? refTable(dv, table, OWNER_SETS[set]) : null) : refTable(dv, table, col.referenced);
    let out;
    if (!ref) {
      out = { error: `${col.label} must point at a user (systemusers) or a team (teams), not ${set}` };
    } else if (ref.set !== set) {
      out = { error: `${col.label} must point at ${ref.plural.toLowerCase()} (${ref.set}), not ${set}` };
    } else {
      try {
        const user = owner && set === 'systemusers';
        const rec = dv.get(`${set}(${guid})?$select=${ref.primaryName}${user ? ',isdisabled' : ''}`);
        const name = rec[ref.primaryName] || guid;
        // Dataverse refuses to assign a record to a disabled user; say so at plan time, not as a failed apply.
        out = user && rec.isdisabled === true
          ? { error: `${col.label}: the user ${name} is disabled (a record cannot be assigned to a disabled user)` }
          : { id: guid.toLowerCase(), name };
      } catch (e) {
        if (!(e instanceof DataverseError)) throw e;
        out = { error: `${col.label}: the linked ${ref.singular.toLowerCase()} ${guid} does not exist` };
      }
    }
    targetNames.set(cacheKey, out);
    return out;
  };

  for (const r of job.rows) {
    const changes = [];
    let why = null;
    const warnings = r.warning ? [r.warning] : [];
    why = tooLong(r.body);

    // Expected values in read-back form (lookups compare by GUID).
    const expected = {};
    for (const [key, v] of Object.entries(r.body)) {
      const col = columns[key];
      if (col.kind === 'lookup') {
        if (v === null) expected[key] = { value: null, text: '(blank)' };
        else {
          const t = lookupTarget(col, v);
          if (t.error) { why = t.error; break; }
          expected[key] = { value: t.id, text: t.name };
        }
      } else {
        expected[key] = { value: v, text: display(col, v) };
      }
    }

    let before = null;
    let recordName = null;
    if (!why && job.mode === 'update') {
      try {
        before = dv.get(`${table.entity.set}(${r.id})?$select=${readKeys.join(',')}`, { formatted: true });
      } catch (e) {
        if (!(e instanceof DataverseError)) throw e;
        why = `record ${r.id} was not found in ${table.entity.plural.toLowerCase()}`;
      }
      // An inactive record is changed only to make it active again (blind review 10/8: records are made
      // inactive instead of deleted, so the undo of a deactivation, or a hand-made reactivation, must plan).
      // Nothing else rides along: reactivate first, then change it.
      const reactivates = r.body.statecode === 0 && Object.keys(r.body).every((k) => k === 'statecode' || k === 'statuscode');
      if (before && hasState && before.statecode !== 0 && !reactivates) why = 'the record is inactive (to make it active again, a job sets only statecode 0 and an active statuscode)';
      // A closed-year gift is never modified, and an open one is never moved INTO a closed year. The only
      // edits allowed on a closed-year gift, each on its own: late entry moves its book date into an open year, its
      // pledge link is set or cleared, its donor is changed.
      if (!why && before && guard && !closedYear.isOpen(before[guard], fyLock)) {
        if (closedYear.lateEntry(before[guard], before.createdon, r.body, guard, fyLock)) warnings.push(closedYear.lateEntryNote(before[guard], before.createdon));
        else if (closedYear.bookDay(before[guard]) === null) why = `this record ${closedYear.why(before[guard], fyLock)}`; // no date, no exception (review round 4 F4)
        else if (closedYear.linkFix(r.body, links)) warnings.push(closedYear.linkFixNote(before[guard]));
        else if (closedYear.donorFix(r.body, donorNavs)) warnings.push(closedYear.donorFixNote(before[guard]));
        else why = `this record ${closedYear.why(before[guard], fyLock)}`;
      }
      if (!why && before && guard && guard in r.body && !closedYear.isOpen(r.body[guard], fyLock)) why = `the new book date ${closedYear.why(r.body[guard], fyLock)}`;
      if (before) {
        recordName = before[table.entity.primaryName] || null;
        if (recordName && recordName.trim().toLowerCase() !== r.name.toLowerCase()) {
          warnings.push(`the job calls this row "${r.name}", but the record is named "${recordName}"`);
        }
      }
    }
    if (!why && job.mode === 'create' && guard && !closedYear.isOpen(r.body[guard], fyLock)) why = `the book date ${closedYear.why(r.body[guard], fyLock)}`;
    if (!why && job.mode === 'create' && r.dup_filter) {
      try {
        const hits = dv.get(`${table.entity.set}?$top=1&$select=${table.entity.primaryId}&$filter=${encodeURIComponent(r.dup_filter)}`);
        if ((hits.value || []).length) why = 'already recorded (the duplicate check found a match)';
      } catch (e) {
        if (!(e instanceof DataverseError)) throw e;
        why = `the duplicate check could not run: ${e.message}`;
      }
    }

    if (!why) {
      for (const [key, exp] of Object.entries(expected)) {
        const col = columns[key];
        if (job.mode === 'update') {
          const old = before[col.readKey];
          if (same(old, exp.value)) continue;
          const fmt = before[`${col.readKey}@OData.Community.Display.V1.FormattedValue`];
          changes.push({ column: key, label: col.label, old, new: exp.value, old_text: display(col, old, fmt), new_text: exp.text });
        } else if (exp.value !== null) {
          changes.push({ column: key, label: col.label, new: exp.value, new_text: exp.text });
        }
      }
      if (job.mode === 'update' && changes.length === 0) why = 'already has these values (nothing to change)';
    }

    if (why) refused.push({ name: r.name, id: r.id, why });
    else {
      // Raw values only (annotations dropped), and only the columns asked for: this is what apply re-checks
      // and revert restores. Dataverse also returns columns nobody selected (address1_composite comes back
      // whenever an address part is selected, built from the selected parts only), and keeping one made the
      // apply re-read see a "change" that never happened (live 10/8, every contact address update refused).
      const asked = new Set(readKeys);
      const beforeKeep = before ? Object.fromEntries(Object.entries(before).filter(([k]) => !k.includes('@') && asked.has(k))) : null;
      // dup_filter is kept so apply can run it again (someone may have keyed the record by hand since).
      rows.push({ name: r.name, record_name: recordName, id: r.id, body: r.body, before: beforeKeep, dup_filter: r.dup_filter, changes, warnings });
    }
  }

  if (!rows.length) throw new PlanRefused(['every row was refused:', ...refused.map((x) => `  ${x.name}: ${x.why}`)], 'every_row_refused');

  const amountTotal = job.amount_field
    ? rows.reduce((s, r) => s + Number(r.body[job.amount_field] || 0), 0)
    : null;

  return {
    contract: job.contract,
    kind: job.kind,
    env: job.env,
    host: envInfo.host,
    app: envInfo.name,
    table: job.table,
    mode: job.mode,
    source: job.source,
    reason: job.reason,
    intent: job.intent,
    identity,
    access: acc.level,
    cli_version: dv.cliVersion || null,
    labels: { singular: table.entity.singular, plural: table.entity.plural, primary_id: table.entity.primaryId },
    columns: Object.fromEntries(Object.entries(columns).map(([k, c]) => [k, { attr: c.attr, kind: c.kind, read_key: c.readKey, type: c.type, label: c.label }])),
    verify: verify.map((v) => ({ attr: v.attr, read_key: v.readKey, label: v.label })),
    amount_field: job.amount_field,
    amount_total: amountTotal === null ? null : Math.round(amountTotal * 100) / 100,
    closed_year_column: guard, // apply re-checks it against the lock read fresh: a lock Dylan declares between plan and apply is caught
    closed_year_links: links, // apply honours the pledge-link exception only from the signed plan
    closed_year_donor: donorNavs, // and the donor exception the same way
    severity: rowsSeverity(job.mode, rows.length, table.entity, warnRows),
    rows,
    refused,
  };
}

function lowerNoun(label) {
  return String(label || '').split(' ').map((w) => (w.length > 1 && w.slice(1) === w.slice(1).toLowerCase() ? w[0].toLowerCase() + w.slice(1) : w)).join(' ');
}

// Records (DESIGN.md §10j): a create or update can be reverted, so only its size can make it serious.
// (Records are never deleted, ruled 10/8.)
function rowsSeverity(mode, n, entity, warnRows) {
  return severity.assess({ count: n, noun: lowerNoun(entity.plural), irreversible: [] }, { warnRows });
}

module.exports = { planJob, whoAmI, accessFor, same, display, money, PlanRefused };
