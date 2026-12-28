'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { validateJob } = require('../lib/contract');
const { planJob, same, PlanRefused } = require('../lib/resolve');
const { fakeDv, IDS, ENVS, ACCESS } = require('./fake');

function job(raw) {
  const fields = [...new Set(raw.rows.flatMap((r) => Object.keys(r.body || {})))].sort();
  const full = {
    contract: 'sbrm-dv-job/1', kind: 'rows', env: 'donorapp', table: 'contacts', source: 'test', reason: 'Test.',
    intent: { verb: raw.mode, count: raw.rows.length, table: raw.table || 'contacts', fields },
    ...raw,
  };
  if (raw.amount_field) full.intent.amount_total = raw.rows.reduce((s, r) => s + Number(r.body[raw.amount_field] || 0), 0);
  const res = validateJob(full, { envs: ENVS });
  assert.deepEqual(res.errors, []);
  return res.job;
}

function refused(fn, re) {
  assert.throws(fn, (e) => e instanceof PlanRefused && e.reasons.some((r) => re.test(r)), `expected a refusal matching ${re}`);
}

const run = (j, opts) => {
  const dv = fakeDv(opts);
  const plan = planJob(dv, j, { envs: ENVS, access: ACCESS });
  return { plan, dv };
};

test('the plan step only ever READS', () => {
  const { dv } = run(job({ mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { address1_city: 'Santa Barbara' } }] }));
  assert.ok(dv.calls.length > 0);
  assert.ok(dv.calls.every((c) => c.method === 'GET'));
});

test('read access is refused before anything is resolved', () => {
  const dv = fakeDv({ email: 'someone@example.org' });
  const j = job({ mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { address1_city: 'X' } }] });
  refused(() => planJob(dv, j, { envs: ENVS, access: ACCESS }), /has read access to the Donor App, not write/);
  assert.ok(!dv.calls.some((c) => c.path.startsWith('EntityDefinitions')), 'no metadata read for a refused person');
});

// No caps (ruled 10/7: "I dont think placing caps on writes makes sense"); severity instead (§10j).
test('no row cap: a big change plans, and over warn_rows it is flagged Large, first thing in the summary', () => {
  const { summary } = require('../lib/render');
  const dv = fakeDv({ email: 'writer@example.org' });
  const rows = [IDS.jane, IDS.bob].map((id, i) => ({ name: `R${i}`, id, body: { address1_city: `X${i}` } }));
  const small = planJob(dv, job({ mode: 'update', rows }), { envs: ENVS, access: ACCESS, warnRows: 2 });
  assert.equal(small.severity.large, false, '2 rows at warn_rows 2 is not large');
  assert.deepEqual(small.severity.lines, []);
  assert.ok(!/Before you approve/.test(summary(small)), 'a routine change has no warning block');
  const big = planJob(dv, job({ mode: 'update', rows }), { envs: ENVS, access: ACCESS, warnRows: 1 });
  assert.equal(big.rows.length, 2, 'nothing refused for size');
  assert.deepEqual(big.severity.lines, ['Large change: 2 contacts.']);
  assert.match(summary(big), /^Before you approve:\n  ! Large change: 2 contacts\.\n/);
});

test('records are never deleted, only made inactive (ruled 10/8): a writer deactivates with an ordinary update', () => {
  const { summary } = require('../lib/render');
  const dv = fakeDv({ email: 'writer@example.org' });
  const plan = planJob(dv, job({ mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { statecode: 1, statuscode: 2 } }] }), { envs: ENVS, access: ACCESS, warnRows: 50 });
  assert.equal(plan.mode, 'update');
  assert.deepEqual(plan.severity.lines, [], 'undo makes it active again, so nothing is "Can\'t be fully undone"');
  assert.match(summary(plan), /^Mark 1 contact inactive in the Donor App/);
  assert.ok(dv.calls.every((c) => c.method === 'GET'), 'planning only reads');
});

test('unknown table, unknown column, computed column, read-only column refused', () => {
  refused(() => run(job({ mode: 'update', table: 'widgets', rows: [{ name: 'a', id: IDS.jane, body: { x: 1 } }] })), /no table "widgets"/);
  refused(() => run(job({ mode: 'update', rows: [{ name: 'a', id: IDS.jane, body: { nosuch: 1 } }] })), /no column by that name/);
  refused(() => run(job({ mode: 'update', rows: [{ name: 'a', id: IDS.jane, body: { yomifullname: 'x' } }] })), /computed from fullname/);
  refused(() => run(job({ mode: 'update', rows: [{ name: 'a', id: IDS.jane, body: { fullname: 'x' } }] })), /cannot be set on update/);
});

test('a lookup written as a plain column is refused; a mis-cased nav prop gets a hint', () => {
  refused(() => run(job({ mode: 'update', rows: [{ name: 'a', id: IDS.jane, body: { parentcustomerid: IDS.acme } }] })), /is a lookup; set it with/);
  refused(() => run(job({ mode: 'update', rows: [{ name: 'a', id: IDS.jane, body: { 'ParentCustomerId_account@odata.bind': `/accounts(${IDS.acme})` } }] })),
    /did you mean "parentcustomerid_account@odata.bind"/);
});

test('both arms of a polymorphic lookup in one body are refused', () => {
  refused(() => run(job({ mode: 'update', rows: [{ name: 'a', id: IDS.jane, body: {
    'parentcustomerid_account@odata.bind': `/accounts(${IDS.acme})`,
    'parentcustomerid_contact@odata.bind': `/contacts(${IDS.bob})`,
  } }] })), /both set Company Name/);
});

// D-1052 / D-1054 (10/9): a donor batch names some gifts' donors as contacts and others as accounts. CONTRACT.md
// refuses both arms in ONE body; the job as a whole may bind different arms on different rows.
test('different arms of one polymorphic lookup on different rows plan (contact donor and account donor)', () => {
  const { plan } = run(job({ mode: 'update', table: 'msnfp_transactions', rows: [
    { name: 'TRN-2', id: IDS.t2, body: { 'msnfp_customerid_contact@odata.bind': `/contacts(${IDS.jane})` } },
    { name: 'TRN-3', id: IDS.t3, body: { 'msnfp_customerid_account@odata.bind': `/accounts(${IDS.acme2})` } },
  ] }));
  assert.equal(plan.rows.length, 2);
  assert.deepEqual(plan.refused, []);
  assert.equal(plan.columns['msnfp_customerid_contact@odata.bind'].read_key, '_msnfp_customerid_value');
  assert.equal(plan.columns['msnfp_customerid_account@odata.bind'].read_key, '_msnfp_customerid_value');
  assert.deepEqual(plan.verify.map((v) => v.attr), ['msnfp_customerid'], 'one read-back for the one column');
  assert.equal(plan.rows[0].changes[0].new, IDS.jane);
  assert.equal(plan.rows[1].changes[0].new, IDS.acme2);
});

// 1.11.27 review F1: the lookup check was cached by the bind text alone, so a second row pointing the ACCOUNT arm at
// the same "/contacts(...)" the first row's contact arm used skipped its own target check and failed only at the write.
test('each arm checks its own target table, even when an earlier row bound the same record on another arm', () => {
  const { plan } = run(job({ mode: 'update', table: 'msnfp_transactions', rows: [
    { name: 'TRN-2', id: IDS.t2, body: { 'msnfp_customerid_contact@odata.bind': `/contacts(${IDS.jane})` } },
    { name: 'TRN-3', id: IDS.t3, body: { 'msnfp_customerid_account@odata.bind': `/contacts(${IDS.jane})` } },
  ] }));
  assert.equal(plan.rows.length, 1);
  assert.equal(plan.refused.length, 1);
  assert.match(plan.refused[0].why, /Donor must point at accounts \(accounts\), not contacts/);
});

test('mixed arms across rows still refuse a row that sets both arms itself', () => {
  refused(() => run(job({ mode: 'update', rows: [
    { name: 'Bob Sample', id: IDS.bob, body: { 'parentcustomerid_contact@odata.bind': `/contacts(${IDS.jane})` } },
    { name: 'Jane Example', id: IDS.jane, body: {
      'parentcustomerid_account@odata.bind': `/accounts(${IDS.acme})`,
      'parentcustomerid_contact@odata.bind': `/contacts(${IDS.bob})`,
    } },
  ] })), /Jane Example: "parentcustomerid_\w+@odata\.bind" and "parentcustomerid_\w+@odata\.bind" both set Company Name/);
});

test('verify must cover every written column', () => {
  refused(() => run(job({ mode: 'update', verify: ['address1_line1'], rows: [{ name: 'a', id: IDS.jane, body: { address1_city: 'X' } }] })),
    /leaves out written column\(s\) address1_city/);
});

test('a choice value that is not an option is refused, before any record read', () => {
  refused(() => run(job({ mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { statuscode: 7 } }] })), /Status Reason has no option 7/);
  refused(() => run(job({ mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { donotemail: 1 } }] })), /must be true or false/);
});

test('update: changes carry labels and old -> new; formatted old values are used', () => {
  const { plan } = run(job({ mode: 'update', rows: [
    { name: 'Jane Example', id: IDS.jane, body: { address1_line1: '123 Main St', address1_city: 'Santa Barbara', statuscode: 2 } },
  ] }));
  const r = plan.rows[0];
  assert.deepEqual(r.changes.map((c) => [c.label, c.old_text, c.new_text]), [
    ['Address 1: Street 1', '12 Old Rd', '123 Main St'],
    ['Address 1: City', '(blank)', 'Santa Barbara'],
    ['Status Reason', 'Active', 'Inactive'],
  ]);
  assert.equal(r.before.address1_line1, '12 Old Rd');
  assert.ok(!Object.keys(r.before).some((k) => k.includes('@')), 'no annotations in before');
  assert.equal(plan.identity.email, 'dgross@example.org');
});

test('update: a row with nothing to change is left out, not written', () => {
  const { plan } = run(job({ mode: 'update', rows: [
    { name: 'Jane Example', id: IDS.jane, body: { address1_line1: '12 Old Rd' } },
    { name: 'Bob Sample', id: IDS.bob, body: { address1_line1: '10 Elm St' } },
  ] }));
  assert.equal(plan.rows.length, 1);
  assert.deepEqual(plan.refused.map((x) => [x.name, x.why]), [['Jane Example', 'already has these values (nothing to change)']]);
});

test('update: missing and inactive targets are refused row by row', () => {
  const { plan } = run(job({ mode: 'update', rows: [
    { name: 'Gone', id: IDS.gone, body: { address1_city: 'X' } },
    { name: 'Ina Active', id: IDS.inactive, body: { address1_city: 'X' } },
    { name: 'Bob Sample', id: IDS.bob, body: { address1_city: 'X' } },
  ] }));
  assert.deepEqual(plan.refused.map((x) => x.why), [`record ${IDS.gone} was not found in contacts`, 'the record is inactive (to make it active again, a job sets only statecode 0 and an active statuscode)']);
  assert.equal(plan.rows.length, 1);
});

test('an inactive record may be made active again (state + status only); anything riding along is refused', () => {
  const ok = run(job({ mode: 'update', rows: [{ name: 'Ina Active', id: IDS.inactive, body: { statecode: 0, statuscode: 1 } }] })).plan;
  assert.equal(ok.rows.length, 1);
  assert.deepEqual(ok.refused, []);
  const mixed = run(job({ mode: 'update', rows: [{ name: 'Ina Active', id: IDS.inactive, body: { statecode: 0, statuscode: 1, address1_city: 'X' } }, { name: 'Bob Sample', id: IDS.bob, body: { address1_city: 'X' } }] })).plan;
  assert.match(mixed.refused[0].why, /^the record is inactive/);
});

test('update: the row name is checked against the real record name (wrong-GUID guard)', () => {
  const { plan } = run(job({ mode: 'update', rows: [{ name: 'Janet Exampel', id: IDS.jane, body: { address1_city: 'X' } }] }));
  assert.match(plan.rows[0].warnings[0], /calls this row "Janet Exampel", but the record is named "Jane Example"/);
});

test('every row refused = no plan at all', () => {
  refused(() => run(job({ mode: 'update', rows: [{ name: 'Gone', id: IDS.gone, body: { address1_city: 'X' } }] })), /every row was refused/);
});

test('lookup binds: wrong table refused, missing target refused, good target shown by name', () => {
  const { plan } = run(job({ mode: 'update', rows: [
    { name: 'Jane Example', id: IDS.jane, body: { 'parentcustomerid_account@odata.bind': `/accounts(${IDS.acme})` } },
    { name: 'Bob Sample', id: IDS.bob, body: { 'parentcustomerid_account@odata.bind': `/contacts(${IDS.jane})` } },
  ] }));
  assert.equal(plan.rows[0].changes[0].new_text, 'Acme Foundation');
  assert.equal(plan.rows[0].changes[0].new, IDS.acme);
  assert.match(plan.refused[0].why, /must point at accounts \(accounts\), not contacts/);
  const second = run(job({ mode: 'update', rows: [
    { name: 'Jane Example', id: IDS.jane, body: { 'parentcustomerid_account@odata.bind': `/accounts(${IDS.gone})` } },
    { name: 'Bob Sample', id: IDS.bob, body: { address1_city: 'Z' } },
  ] }));
  assert.match(second.plan.refused[0].why, /the linked account .* does not exist/);
});

// R-1035 (10/20, Recovery): Owner is a lookup onto the abstract owner table, so pointing at users was refused as the
// wrong table and pointing at owners could never be read ("does not exist" for every live case manager).
test('an Owner lookup: a user or a team plans by name; another table, a missing or a disabled user is refused', () => {
  const ok = run(job({ mode: 'update', rows: [
    { name: 'Jane Example', id: IDS.jane, body: { 'ownerid@odata.bind': `/systemusers(${IDS.cm})` } },
    { name: 'Bob Sample', id: IDS.bob, body: { 'ownerid@odata.bind': `/teams(${IDS.team})` } },
  ] })).plan;
  assert.deepEqual(ok.refused, []);
  assert.deepEqual(ok.rows.map((r) => [r.changes[0].label, r.changes[0].new, r.changes[0].new_text]), [
    ['Owner', IDS.cm, 'Casey Manager'],
    ['Owner', IDS.team, 'Recovery Program Team'],
  ]);
  const bad = (bind) => run(job({ mode: 'update', rows: [
    { name: 'Jane Example', id: IDS.jane, body: { 'ownerid@odata.bind': bind } },
    { name: 'Bob Sample', id: IDS.bob, body: { address1_city: 'Z' } },
  ] })).plan.refused[0].why;
  assert.match(bad(`/owners(${IDS.cm})`), /Owner must point at a user \(systemusers\) or a team \(teams\), not owners/);
  assert.match(bad(`/accounts(${IDS.acme})`), /Owner must point at a user \(systemusers\) or a team \(teams\), not accounts/);
  assert.match(bad(`/systemusers(${IDS.gone})`), /Owner: the linked user .* does not exist/);
  assert.match(bad(`/teams(${IDS.gone})`), /Owner: the linked team .* does not exist/);
  assert.match(bad(`/systemusers(${IDS.cmOff})`), /Owner: the user Former Manager is disabled/);
});

test('an Owner lookup on create: the new record is planned with its owner', () => {
  const { plan } = run(job({ mode: 'create', rows: [
    { name: 'New', body: { lastname: 'New', 'ownerid@odata.bind': `/systemusers(${IDS.cm})` }, dup_filter: "lastname eq 'New'" },
  ] }));
  assert.equal(plan.rows[0].changes.find((c) => c.label === 'Owner').new_text, 'Casey Manager');
});

test('create: a duplicate hit is refused; a broken dup_filter refuses the row loudly', () => {
  const { plan } = run(job({ mode: 'create', rows: [
    { name: 'Dup', body: { lastname: 'Dup' }, dup_filter: "lastname eq 'Dup'" },
    { name: 'Bad', body: { lastname: 'Bad' }, dup_filter: "BAD eq 'x'" },
    { name: 'New', body: { lastname: 'New', creditlimit: 25.5 }, dup_filter: "lastname eq 'New'" },
  ], amount_field: 'creditlimit' }), { dupHits: ["lastname eq 'Dup'"] });
  assert.deepEqual(plan.refused.map((x) => x.name), ['Dup', 'Bad']);
  assert.match(plan.refused[1].why, /duplicate check could not run/);
  assert.equal(plan.rows[0].changes.find((c) => c.column === 'creditlimit').new_text, '$25.50');
  assert.equal(plan.amount_total, 25.5);
});

test('same(): an empty string is blank, as Dataverse reads it back (found 10/7 planning the first live merge test)', () => {
  assert.ok(same('', null));
  assert.ok(same(null, ''));
  assert.ok(same('', undefined));
  assert.ok(!same('', 'x'));
  assert.ok(!same(' ', null), 'a space is not blank');
});

test('same(): narrow date rule, GUID case, numbers', () => {
  assert.ok(same('2026-04-30', '2026-04-30T00:00:00Z'));
  assert.ok(!same('2026-04-30', '2026-05-01T00:00:00Z'));
  assert.ok(!same('2026-04-30', '2026-04-30T08:00:00Z'));
  assert.ok(same(IDS.acme.toUpperCase(), IDS.acme));
  assert.ok(same(10, '10.00'));
  assert.ok(same(null, ''), 'reversed 10/7: Dataverse stores "" as null, so they are the same value');
  assert.ok(same(undefined, null));
});

// ---- book dates: a date-only, user-local column stores LOCAL midnight (10/14/26) ----
// Batch 2026_863: a bare "2026-10-12" went in as 2026-10-12T00:00:00Z, which the app shows as 10/11 (5 PM the day
// before in Pacific time). The plan now writes local midnight for such a column; a true date-only column is left alone.

test('localMidnightUtc: Pacific midnight in UTC, daylight saving included', () => {
  const { localMidnightUtc } = require('../lib/localdate');
  assert.equal(localMidnightUtc('2026-10-12'), '2026-10-12T07:00:00Z');
  assert.equal(localMidnightUtc('2026-12-15'), '2026-12-15T08:00:00Z');
  assert.equal(localMidnightUtc('2026-03-08'), '2026-03-08T08:00:00Z', 'DST starts at 2 AM: midnight is still standard time');
  assert.equal(localMidnightUtc('2026-11-01'), '2026-11-01T07:00:00Z', 'DST ends at 2 AM: midnight is still daylight time');
});

const bookJob = (mode, bookdate, extra = {}) => job({
  mode, table: 'msnfp_transactions',
  rows: [{ name: 'TRN-2', ...(mode === 'update' ? { id: IDS.t2 } : {}), body: { msnfp_bookdate: bookdate }, ...extra }],
});

test('book date: a bare date is written as local midnight on that day (update)', () => {
  const { plan } = run(bookJob('update', '2099-10-12'));
  assert.equal(plan.rows[0].body.msnfp_bookdate, '2099-10-12T07:00:00Z');
  assert.equal(plan.rows[0].changes[0].new, '2099-10-12T07:00:00Z');
});

test('book date: midnight UTC is read as the date it names and moved to local midnight', () => {
  const { plan } = run(bookJob('update', '2099-12-15T00:00:00Z'));
  assert.equal(plan.rows[0].body.msnfp_bookdate, '2099-12-15T08:00:00Z');
});

test('book date: a value already at local midnight is kept as it is', () => {
  const { plan } = run(bookJob('update', '2099-10-12T07:00:00Z'));
  assert.equal(plan.rows[0].body.msnfp_bookdate, '2099-10-12T07:00:00Z');
});

test('book date: a create converts the same way', () => {
  const { plan } = run(bookJob('create', '2099-10-12'));
  assert.equal(plan.rows[0].body.msnfp_bookdate, '2099-10-12T07:00:00Z');
});

test('a true date-only column (no time zone) keeps its bare date', () => {
  const { plan } = run(job({ mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { birthdate: '1980-05-01' } }] }));
  assert.equal(plan.rows[0].body.birthdate, '1980-05-01');
});

// D-1874 (Daian, 11/4/26): a gift batch's Batch Date is a TRUE date-only column (Edm.Date). The job sent
// 2026-11-04T08:00:00Z (local midnight, the gift book-date form), the plan passed it, and Dataverse refused the POST
// ("Cannot convert the literal ... to the expected type 'Edm.Date'"): an approval spent on a write that could not land.
const birthJob = (v) => job({ mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { birthdate: v } }] });

test('D-1874: a time of day sent into a true date-only column is refused at plan, naming the column and the form', () => {
  refused(() => run(birthJob('1980-05-01T08:00:00Z')), /Jane Example: Birthday takes a date only, like 1980-05-01/);
});

test('D-1874: the refusal is the whole job, before any approval (invalid_job)', () => {
  assert.throws(() => run(birthJob('1980-05-01T13:45:00Z')), (e) => e instanceof PlanRefused && e.code === 'invalid_job');
});

test('D-1874: midnight UTC on a true date-only column names its day and is sent as the bare date', () => {
  const { plan } = run(birthJob('1980-05-01T00:00:00Z'));
  assert.equal(plan.rows[0].body.birthdate, '1980-05-01');
});

test('D-1874: a user-local date-only column (a gift book date) still takes local midnight', () => {
  const { plan } = run(bookJob('update', '2099-11-04T08:00:00Z'));
  assert.equal(plan.rows[0].body.msnfp_bookdate, '2099-11-04T08:00:00Z');
});

// Pool #6j9Rj59j4qjcjgwr: Dataverse rejects text longer than the column's MaxLength at apply, which left partial applies
// (D-3039: 1 of 2 written; S-1202: 6 of 7). The plan reads each written text column's limit and refuses that row.
function limitedDv(limits) {
  const dv = fakeDv();
  const realGet = dv.get.bind(dv);
  dv.get = (p, o) => {
    const m = /^EntityDefinitions\(LogicalName='([^']+)'\)\/Attributes\/Microsoft\.Dynamics\.CRM\.(String|Memo)AttributeMetadata/.exec(p);
    if (m) {
      dv.calls.push({ method: 'GET', path: p });
      return { value: Object.entries(limits).filter(([, v]) => v.type === m[2]).map(([k, v]) => ({ LogicalName: k, MaxLength: v.max })) };
    }
    return realGet(p, o);
  };
  return dv;
}

test('text over a column\'s max length is refused at plan, naming the column, the limit and the length', () => {
  const dv = limitedDv({ address1_city: { type: 'String', max: 10 } });
  const p = planJob(dv, job({ mode: 'update', rows: [
    { name: 'Jane Example', id: IDS.jane, body: { address1_city: 'Carpinteria' } }, // 11
    { name: 'Bob Sample', id: IDS.bob, body: { address1_city: 'Montecito' } },      // 9
  ] }), { envs: ENVS, access: ACCESS });
  assert.deepEqual(p.rows.map((r) => r.id), [IDS.bob]);
  assert.equal(p.refused.length, 1);
  assert.match(p.refused[0].why, /Address 1: City is 11 characters long; the column holds at most 10/);
  // exactly at the limit passes; a create is checked the same way
  const at = planJob(limitedDv({ address1_city: { type: 'String', max: 9 } }),
    job({ mode: 'update', rows: [{ name: 'Bob Sample', id: IDS.bob, body: { address1_city: 'Summerlnd' } }] }), { envs: ENVS, access: ACCESS });
  assert.equal(at.rows.length, 1);
  refused(() => planJob(limitedDv({ lastname: { type: 'String', max: 4 } }),
    job({ mode: 'create', rows: [{ name: 'Long Name', body: { lastname: 'Longer' } }] }), { envs: ENVS, access: ACCESS }),
  /Last Name is 6 characters long; the column holds at most 4/);
});

test('the max-length read happens only when the job writes a text column', () => {
  const dv = limitedDv({});
  planJob(dv, job({ mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { donotemail: true } }] }), { envs: ENVS, access: ACCESS });
  assert.ok(!dv.calls.some((c) => /AttributeMetadata/.test(c.path) && /String|Memo/.test(c.path)), 'no text-limit read');
});

test('a button\'s visibility rule can be written as a record', () => {
  const { APP_DEFINITION_SETS } = require('../lib/access');
  for (const t of ['appactions', 'appactionrules']) assert.ok(APP_DEFINITION_SETS.has(t), t);
});
