'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sbrmdv-revert-'));
process.env.SBRM_DV_HOME = path.join(HOME, 'store');

const { validateJob } = require('../lib/contract');
const { planJob, PlanRefused } = require('../lib/resolve');
const { savePlan } = require('../lib/store');
const { applyPlan } = require('../lib/apply');
const { planRevert, findEntry } = require('../lib/revert');
const { summary, detail } = require('../lib/render');
const { fakeDv, IDS, ENVS, ACCESS } = require('./fake');
const { fileFor, entryText, flushPending } = require('../lib/log');
const { DataverseError } = require('../lib/cli');

const LOG = 'sbrm_dataversewritelogs';
const approve = () => ({ approved: true });
const writes = (dv) => dv.calls.filter((c) => c.method !== 'GET' && c.path !== LOG);

function makePlan(raw, dv) {
  const fields = [...new Set(raw.rows.flatMap((r) => Object.keys(r.body)))].sort();
  const res = validateJob({
    contract: 'sbrm-dv-job/1', kind: 'rows', env: 'donorapp', table: 'contacts', source: 'test', reason: 'Test.',
    intent: { verb: raw.mode, count: raw.rows.length, table: 'contacts', fields }, ...raw,
  }, { envs: ENVS });
  assert.deepEqual(res.errors, []);
  return savePlan(planJob(dv, res.job, { envs: ENVS, access: ACCESS })).id;
}

// Plan + apply a write, then return its plan id (its entry is now in the fake log table).
function applied(raw, dv) {
  const id = makePlan(raw, dv);
  const res = applyPlan(id, { access: ACCESS, connect: () => dv, confirm: approve });
  assert.equal(res.logged.rowOk, true);
  return { id, res };
}

// Plan the undo and save it the way the CLI does; returns { id, plan }.
function revertOf(origId, dv) {
  const { plan } = planRevert(dv, findEntry(dv, origId), { envs: ENVS, access: ACCESS });
  return { id: savePlan(plan).id, plan };
}

const run = (id, dv, confirm = approve) => applyPlan(id, { access: ACCESS, connect: () => dv, confirm });

test('update revert: every changed column goes back, through its own pop-up, logged as undoing the original', () => {
  const dv = fakeDv();
  const { id: orig } = applied({ mode: 'update', rows: [
    { name: 'Jane Example', id: IDS.jane, body: { address1_city: 'Santa Barbara', 'parentcustomerid_account@odata.bind': `/accounts(${IDS.acme})` } },
    { name: 'Bob Sample', id: IDS.bob, body: { address1_city: 'Santa Barbara' } },
  ] }, dv);
  const before = writes(dv).length;

  const { id, plan } = revertOf(orig, dv);
  assert.equal(writes(dv).length, before, 'planning a revert writes nothing');
  assert.equal(plan.reverts_plan_id, orig);
  assert.equal(plan.source, `revert ${orig}`);
  assert.match(plan.reason, new RegExp(`^Undo plan ${orig} \\("Update 2 contacts in the Donor App", applied .* by Test Person\\)\\.$`));
  assert.deepEqual(plan.rows.find((r) => r.id === IDS.jane).body, { address1_city: null, 'parentcustomerid_account@odata.bind': null });
  assert.deepEqual(plan.rows.find((r) => r.id === IDS.bob).body, { address1_city: 'Goleta' });
  assert.match(detail(plan, { id }), new RegExp(`Undoes plan: ${orig}`));

  let shown = null;
  const res = run(id, dv, (x) => { shown = x; return { approved: true }; });
  assert.ok(shown, 'a revert is approved in the pop-up like any write');
  assert.match(shown.summaryText, /^Update 2 contacts in the Donor App/);
  assert.equal(res.outcome, 'applied');
  assert.equal(dv.data.contacts[IDS.jane].address1_city, null);
  assert.equal(dv.data.contacts[IDS.jane]._parentcustomerid_value, null);
  assert.equal(dv.data.contacts[IDS.bob].address1_city, 'Goleta');
  const row = Object.values(dv.data[LOG]).find((r) => r.sbrm_planid === id);
  assert.equal(row.sbrm_revertsplanid, orig, 'the log row names the plan it undoes');
  assert.match(row.sbrm_entry, new RegExp(`- Undoes plan: ${orig}`));
});

test('a lookup cleared by the original write is restored to its old record (set from the relationship)', () => {
  const dv = fakeDv();
  dv.touch('contacts', IDS.bob, { _parentcustomerid_value: IDS.acme });
  const { id: orig } = applied({ mode: 'update', rows: [{ name: 'Bob Sample', id: IDS.bob, body: { 'parentcustomerid_account@odata.bind': null } }] }, dv);
  assert.equal(dv.data.contacts[IDS.bob]._parentcustomerid_value, null);
  const { id, plan } = revertOf(orig, dv);
  assert.deepEqual(plan.rows[0].body, { 'parentcustomerid_account@odata.bind': `/accounts(${IDS.acme})` });
  run(id, dv);
  assert.equal(dv.data.contacts[IDS.bob]._parentcustomerid_value, IDS.acme);
});

// The undo of a mixed-arm job is itself a mixed-arm job (each row clears the arm it set), so it must plan too.
test('a job that set different lookup arms on different rows is undone row by row', () => {
  const dv = fakeDv();
  const { id: orig } = applied({ mode: 'update', rows: [
    { name: 'Jane Example', id: IDS.jane, body: { 'parentcustomerid_account@odata.bind': `/accounts(${IDS.acme})` } },
    { name: 'Bob Sample', id: IDS.bob, body: { 'parentcustomerid_contact@odata.bind': `/contacts(${IDS.jane})` } },
  ] }, dv);
  const { id, plan } = revertOf(orig, dv);
  assert.deepEqual(plan.rows.find((r) => r.id === IDS.jane).body, { 'parentcustomerid_account@odata.bind': null });
  assert.deepEqual(plan.rows.find((r) => r.id === IDS.bob).body, { 'parentcustomerid_contact@odata.bind': null });
  assert.equal(run(id, dv).outcome, 'applied');
  assert.equal(dv.data.contacts[IDS.jane]._parentcustomerid_value, null);
  assert.equal(dv.data.contacts[IDS.bob]._parentcustomerid_value, null);
});

// R-1035: the old owner comes back as a pointer at ITS table (the before image keeps only the id, and the abstract
// owner table cannot be pointed at), a team as surely as a user.
test('an owner change is undone back to the old owner, a team or a user', () => {
  const dv = fakeDv();
  dv.touch('contacts', IDS.jane, { _ownerid_value: IDS.team });
  dv.touch('contacts', IDS.bob, { _ownerid_value: IDS.cm });
  const { id: orig } = applied({ mode: 'update', rows: [
    { name: 'Jane Example', id: IDS.jane, body: { 'ownerid@odata.bind': `/systemusers(${IDS.cm})` } },
    { name: 'Bob Sample', id: IDS.bob, body: { 'ownerid@odata.bind': `/teams(${IDS.team})` } },
  ] }, dv);
  assert.equal(dv.data.contacts[IDS.jane]._ownerid_value, IDS.cm);
  const { id, plan } = revertOf(orig, dv);
  assert.deepEqual(plan.rows.find((r) => r.id === IDS.jane).body, { 'ownerid@odata.bind': `/teams(${IDS.team})` });
  assert.deepEqual(plan.rows.find((r) => r.id === IDS.bob).body, { 'ownerid@odata.bind': `/systemusers(${IDS.cm})` });
  run(id, dv);
  assert.equal(dv.data.contacts[IDS.jane]._ownerid_value, IDS.team);
  assert.equal(dv.data.contacts[IDS.bob]._ownerid_value, IDS.cm);
});

test('RULED 10/7: a record whose undone column changed since is LEFT OUT; the rest is undone', () => {
  const dv = fakeDv();
  const { id: orig } = applied({ mode: 'update', rows: [
    { name: 'Jane Example', id: IDS.jane, body: { address1_city: 'Santa Barbara' } },
    { name: 'Bob Sample', id: IDS.bob, body: { address1_city: 'Santa Barbara' } },
  ] }, dv);
  dv.touch('contacts', IDS.bob, { address1_city: 'Carpinteria' }); // someone corrected it after us

  const { id, plan } = revertOf(orig, dv);
  assert.deepEqual(plan.rows.map((r) => r.id), [IDS.jane]);
  const out = plan.refused.find((x) => x.id === IDS.bob);
  assert.match(out.why, new RegExp(`changed since plan ${orig}, so it is left as it is \\(Address 1: City: Santa Barbara -> Carpinteria\\)`));
  assert.match(summary(plan), /Left out, will NOT be written \(1\):\n {2}Bob Sample: changed since plan/);
  run(id, dv);
  assert.equal(dv.data.contacts[IDS.bob].address1_city, 'Carpinteria', 'the later edit survives');
  assert.equal(dv.data.contacts[IDS.jane].address1_city, null);
});

test('an UNRELATED later edit does not block (the check is per column being undone)', () => {
  const dv = fakeDv();
  const { id: orig } = applied({ mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { address1_city: 'Santa Barbara' } }] }, dv);
  dv.touch('contacts', IDS.jane, { address1_line1: '77 New St' });
  const { id, plan } = revertOf(orig, dv);
  assert.deepEqual(plan.refused, []);
  run(id, dv);
  assert.equal(dv.data.contacts[IDS.jane].address1_city, null);
  assert.equal(dv.data.contacts[IDS.jane].address1_line1, '77 New St');
});

test('two undone columns, one moved: the WHOLE record is left out, never half-undone', () => {
  const dv = fakeDv();
  const { id: orig } = applied({ mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { address1_city: 'Santa Barbara', address1_line1: '5 Main St' } }] }, dv);
  dv.touch('contacts', IDS.jane, { address1_line1: '6 Main St' });
  assert.throws(() => revertOf(orig, dv), (e) => e instanceof PlanRefused && /every record changed since the original write/.test(e.message)
    && /Address 1: Street 1: 5 Main St -> 6 Main St/.test(e.message));
  assert.equal(dv.data.contacts[IDS.jane].address1_city, 'Santa Barbara');
});

test('a record changed after the revert is PLANNED is still caught at apply (re-check), nothing lands', () => {
  const dv = fakeDv();
  const { id: orig } = applied({ mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { address1_city: 'Santa Barbara' } }] }, dv);
  const { id } = revertOf(orig, dv);
  dv.touch('contacts', IDS.jane, { address1_city: 'Ventura' });
  const asked = () => { throw new Error('no pop-up when every row moved'); };
  assert.throws(() => run(id, dv, asked), /every row changed since the plan/);
  assert.equal(dv.data.contacts[IDS.jane].address1_city, 'Ventura');
});

test('already undone: refused, nothing planned', () => {
  const dv = fakeDv();
  const { id: orig } = applied({ mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { address1_city: 'Santa Barbara' } }] }, dv);
  run(revertOf(orig, dv).id, dv);
  assert.throws(() => revertOf(orig, dv), PlanRefused);
});

test('create revert: the new record is marked inactive (state + the inactive status), never deleted', () => {
  const dv = fakeDv();
  const { id: orig, res } = applied({ mode: 'create', rows: [{ name: 'New One', body: { lastname: 'One' } }] }, dv);
  const newId = res.rows[0].id;
  const { id, plan } = revertOf(orig, dv);
  assert.deepEqual(plan.rows[0].body, { statecode: 1, statuscode: 2 });
  assert.equal(plan.rows[0].id, newId);
  assert.match(summary(plan), /^Mark 1 contact inactive in the Donor App/);
  run(id, dv);
  assert.equal(dv.data.contacts[newId].statecode, 1);
  assert.equal(dv.data.contacts[newId].statuscode, 2);
  assert.ok(writes(dv).every((c) => c.method !== 'DELETE'));
});

test('records are made inactive, never deleted (ruled 10/8), so a deactivation must UNDO: the record is active again', () => {
  const dv = fakeDv();
  const { id: orig } = applied({ mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { statecode: 1, statuscode: 2 } }] }, dv);
  assert.equal(dv.data.contacts[IDS.jane].statecode, 1);
  const { id, plan } = revertOf(orig, dv);
  assert.deepEqual(plan.rows[0].body, { statecode: 0, statuscode: 1 });
  assert.deepEqual(plan.refused, []);
  run(id, dv);
  assert.equal(dv.data.contacts[IDS.jane].statecode, 0);
  assert.equal(dv.data.contacts[IDS.jane].statuscode, 1);
});

test('a created record edited since is left out too', () => {
  const dv = fakeDv();
  const { id: orig, res } = applied({ mode: 'create', rows: [{ name: 'New One', body: { lastname: 'One' } }] }, dv);
  dv.touch('contacts', res.rows[0].id, { lastname: 'Uno' });
  assert.throws(() => revertOf(orig, dv), /Last Name: One -> Uno/);
});

test('rows the original did not write are not undone, and are listed', () => {
  const dv = fakeDv({ ignoreOnWrite: ['address1_line1'] }); // Bob's write reads back wrong
  const { id: orig } = applied({ mode: 'update', rows: [
    { name: 'Jane Example', id: IDS.jane, body: { address1_city: 'Santa Barbara' } },
    { name: 'Bob Sample', id: IDS.bob, body: { address1_line1: '1 Elm St' } },
  ] }, dv);
  const { plan } = revertOf(orig, dv);
  assert.deepEqual(plan.rows.map((r) => r.id), [IDS.jane]);
  assert.match(plan.refused.find((x) => x.id === IDS.bob).why, /not undone: the original write reported "read-back mismatch/);
});

test('nothing to undo: an unknown or cancelled plan', () => {
  const dv = fakeDv();
  assert.equal(findEntry(dv, '20261007-000000-00000000'), null);
  assert.throws(() => planRevert(dv, null, { envs: ENVS, access: ACCESS }), /no applied entry for that plan/);
  const id = makePlan({ mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { address1_city: 'X' } }] }, dv);
  run(id, dv, () => ({ approved: false }));
  assert.equal(findEntry(dv, id), null, 'a cancel is keyed plan id + time, so it is never found as an applied entry');
});

test('a reverter without write access is refused at plan', () => {
  const dv = fakeDv();
  const { id: orig } = applied({ mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { address1_city: 'Santa Barbara' } }] }, dv);
  const reader = fakeDv({ email: 'reader@example.org', data: dv.data });
  assert.throws(() => planRevert(reader, findEntry(reader, orig), { envs: ENVS, access: ACCESS }), /has read access to the Donor App, not write/);
});

// D-1174 (10/17): an entry over Dataverse's 1,048,576-character limit never landed, and was retried unchanged forever.
const ENTRY_LIMIT = 1048576;
const localLog = () => fs.readFileSync(fileFor(path.join(process.env.SBRM_DV_HOME, 'log'), 'dgross@example.org'), 'utf8');

test('a Write Log entry over the 1 MB limit lands trimmed to what undo needs, and undo still works from it', () => {
  const dv = fakeDv();
  const big = 'x'.repeat(300000); // body + changes (new and its text) + read-back: about 1.2 million characters in full
  const { id: orig, res } = applied({ mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { address1_line1: big } }] }, dv);
  assert.equal(res.logged.rowOk, true, 'the row lands');
  const row = Object.values(dv.data[LOG]).find((r) => r.sbrm_planid === orig);
  assert.ok(row.sbrm_entry.length <= ENTRY_LIMIT);
  assert.match(row.sbrm_entry, /Over Dataverse's 1 MB limit/);
  const entry = findEntry(dv, orig);
  assert.equal(entry.log_trimmed, 'bodies');
  assert.equal(entry.rows[0].body, undefined, 'the body copy is left out of the row');
  assert.ok(localLog().includes(`"plan_id": "${orig}"`) && localLog().length > row.sbrm_entry.length, 'the local log keeps the full entry');
  const { plan } = revertOf(orig, dv);
  assert.deepEqual(plan.rows[0].body, { address1_line1: '12 Old Rd' }, 'undo is planned from the trimmed row');
});

test('a NEW value over the limit is kept as its hash: undo writes back the old value and still sees a later change', () => {
  const dv = fakeDv();
  const big = 'y'.repeat(1100000); // the new value alone is over the limit; the old one is short
  const { id: orig } = applied({ mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { address1_line1: big } }] }, dv);
  const entry = findEntry(dv, orig);
  assert.equal(entry.log_trimmed, 'hashed');
  assert.equal(entry.rows[0].changes[0].old, '12 Old Rd', 'the value undo writes back is kept in full');
  assert.equal(entry.rows[0].changes[0].new, undefined);
  const { plan } = revertOf(orig, dv);
  assert.deepEqual(plan.rows[0].body, { address1_line1: '12 Old Rd' });
  dv.touch('contacts', IDS.jane, { address1_line1: `${big}!` }); // changed since: the hash no longer matches
  assert.throws(() => revertOf(orig, dv), /changed since/);
});

// RULED 10/23 (Dylan, "Split into rows"): when even the undo form does not fit one row, it goes across numbered rows.
test('an entry whose OLD values exceed the limit is split across Write Log rows, and undo joins them and works', () => {
  const dv = fakeDv();
  const big = 'y'.repeat(1100000);
  applied({ mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { address1_line1: big } }] }, dv);
  // now move it away: the OLD value, which undo writes back, is the huge one
  const { id: orig } = applied({ mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { address1_line1: '1 New St' } }] }, dv);
  const mine = Object.values(dv.data[LOG]).filter((r) => r.sbrm_planid === orig || r.sbrm_planid.startsWith(`${orig}-p`));
  assert.ok(mine.length >= 2, `split into ${mine.length} rows`);
  assert.ok(mine.every((r) => r.sbrm_entry.length <= ENTRY_LIMIT), 'every part fits');
  const parts = mine.filter((r) => r.sbrm_planid !== orig);
  assert.ok(parts.every((r) => r.sbrm_outcome === 'log part' && r.sbrm_written === 0 && r.sbrm_notwritten === 0), 'a part is not counted as a write');
  const entry = findEntry(dv, orig);
  assert.equal(entry.rows[0].changes[0].old, big, 'the joined entry holds the huge old value whole');
  const { plan } = revertOf(orig, dv);
  assert.deepEqual(plan.rows[0].body, { address1_line1: big });
});

test('a split entry\'s first row lands only after every part: a part that fails holds it back, on write and on retry', () => {
  const dv = fakeDv();
  const big = 'v'.repeat(1100000);
  applied({ mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { address1_line1: big } }] }, dv);
  const id = makePlan({ mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { address1_line1: '3 New St' } }] }, dv);
  const create = dv.create.bind(dv);
  let failPart = 2; // the write of part 2 fails twice: at the apply, then at the first retry
  dv.create = (set, body) => { if (set === LOG && body.sbrm_planid === `${id}-p2` && failPart > 0) { failPart -= 1; throw new DataverseError('timeout'); } return create(set, body); };
  run(id, dv);
  assert.equal(findEntry(dv, id), null, 'the first row is not written while a part is missing');
  flushPending(dv, 'donorapp');
  assert.equal(findEntry(dv, id), null, 'nor at a retry where the part fails again');
  flushPending(dv, 'donorapp');
  assert.equal(findEntry(dv, id).rows[0].changes[0].old, big, 'all land at the next retry, and undo joins them');
});

test('slices respect escaping: a value full of quotes and backslashes still splits into rows that each fit', () => {
  const { fitRows, ENTRY_MAX } = require('../lib/log');
  const person = { fullname: 'Test Person', email: 'dgross@example.org', systemuserid: IDS.me };
  const big = '"\\'.repeat(600000); // escapes to four times its length, twice over
  const entry = { time: new Date().toISOString(), headline: 'Update 1 contact', outcome: 'applied', plan_id: '20261023-120000-abcdef15', person, env: 'donorapp', app: 'Donor App', table: 'contacts', mode: 'update', source: 'test', reason: 'Test.', approval: 'prompt', left_out: [],
    rows: [{ name: 'Jane Example', id: IDS.jane, outcome: 'written', changes: [{ column: 'address1_line1', label: 'Street 1', old: big, new: '1 New St', old_text: big, new_text: '1 New St' }] }] };
  const texts = fitRows(entry);
  assert.ok(texts.length > 2 && texts.every((t) => t.length <= ENTRY_MAX), `${texts.length} parts, each under the limit`);
  const joined = JSON.parse(texts.map((t) => JSON.parse(/```json\n([\s\S]*?)\n```/.exec(t)[1]).chunk).join(''));
  assert.equal(joined.rows[0].changes[0].old, big);
});

test('a backtick-heavy value still splits into rows that each fit, and joins back whole (round 4)', () => {
  const { fitRows, ENTRY_MAX } = require('../lib/log');
  const person = { fullname: 'Test Person', email: 'dgross@example.org', systemuserid: IDS.me };
  const big = '`'.repeat(1100000); // each backtick is written as a six-character escape in the row
  const entry = { time: new Date().toISOString(), headline: 'Update 1 contact', outcome: 'applied', plan_id: '20261023-120000-abcdef16', person, env: 'donorapp', app: 'Donor App', table: 'contacts', mode: 'update', source: 'test', reason: 'Test.', approval: 'prompt', left_out: [],
    rows: [{ name: 'Jane Example', id: IDS.jane, outcome: 'written', changes: [{ column: 'address1_line1', label: 'Street 1', old: big, new: '1 New St', old_text: big, new_text: '1 New St' }] }] };
  const texts = fitRows(entry);
  assert.ok(texts.length > 1 && texts.every((t) => t.length <= ENTRY_MAX), `${texts.length} parts: ${texts.map((t) => t.length).join(', ')}`);
  const joined = JSON.parse(texts.map((t) => JSON.parse(/```json\n([\s\S]*?)\n```/.exec(t)[1]).chunk).join(''));
  assert.equal(joined.rows[0].changes[0].old, big);
});

test('a backtick, U+FFFE and U+FFFF are spelled out in every row of an entry, and the rows are measured that way (1.11.61 review)', () => {
  const { fitRows, ENTRY_MAX } = require('../lib/log');
  const person = { fullname: 'Test Person', email: 'dgross@example.org', systemuserid: IDS.me };
  for (const code of [0x60, 0xfffe, 0xffff]) {
    const ch = String.fromCharCode(code);
    for (const count of [3, 400000]) {
      const old = ch.repeat(count);
      const entry = { time: new Date().toISOString(), headline: 'Update 1 contact', outcome: 'applied', plan_id: '20261023-120000-abcdef17', person, env: 'donorapp', app: 'Donor App', table: 'contacts', mode: 'update', source: 'test', reason: 'Test.', approval: 'prompt', left_out: [],
        rows: [{ name: 'Jane Example', id: IDS.jane, outcome: 'written', changes: [{ column: 'address1_line1', label: 'Street 1', old, new: '1 New St', old_text: 'x', new_text: '1 New St' }] }] };
      const texts = fitRows(entry);
      assert.equal(texts.length > 1, count > 3, `${code.toString(16)} x ${count}: ${texts.length} rows`);
      const blocks = texts.map((t) => /```json\n([\s\S]*?)\n```/.exec(t)[1]);
      assert.ok(blocks.every((b) => !b.includes(ch)), `${code.toString(16)}: none left raw`);
      assert.ok(texts.every((t) => t.length <= ENTRY_MAX), 'each under the limit');
      const back = count > 3 ? JSON.parse(blocks.map((b) => JSON.parse(b).chunk).join('')) : JSON.parse(blocks[0]);
      assert.equal(back.rows[0].changes[0].old, old);
    }
  }
});

test('a row parked by an older release that passes the limit once U+FFFE is spelled out is fitted again (1.11.61 review 2)', () => {
  const { ENTRY_MAX } = require('../lib/log');
  const dv = fakeDv();
  const create = dv.create.bind(dv);
  dv.create = (set, body) => { if (set === LOG && body.sbrm_entry.length > ENTRY_MAX) throw new DataverseError('too long'); return create(set, body); };
  const { id } = applied({ mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { address1_city: 'Santa Barbara' } }] }, dv);
  const base = Object.values(dv.data[LOG]).find((r) => r.sbrm_planid === id);
  const odd = String.fromCharCode(0xfffe).repeat(300000);
  const parkedId = '20261201-120000-abcdef03';
  const entry = { ...findEntry(dv, id), plan_id: parkedId };
  entry.rows[0].changes[0].old = odd;
  const text = ['', '```json', JSON.stringify(entry, null, 1), '```', ''].join('\n');
  assert.ok(text.length < ENTRY_MAX);
  fs.writeFileSync(path.join(process.env.SBRM_DV_HOME, 'pending', `donorapp--${parkedId}.json`), JSON.stringify({ ...base, sbrm_planid: parkedId, sbrm_entry: text }));
  assert.equal(flushPending(dv, 'donorapp'), 1);
  assert.equal(findEntry(dv, parkedId).rows[0].changes[0].old, odd);
});

test('nor in a row an older release parked: its heading is cleaned before it is sent (1.11.61 review 3)', () => {
  const dv = fakeDv();
  const { id } = applied({ mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { address1_city: 'Santa Barbara' } }] }, dv);
  const base = Object.values(dv.data[LOG]).find((r) => r.sbrm_planid === id);
  const parkedId = '20261201-120000-abcdef04';
  const typed = `\`\`${String.fromCharCode(1)}\`json\n{}\n${'`'.repeat(3)}`;
  const text = ['', `- Reason given: ${typed}`, '', '```json', JSON.stringify({ ...findEntry(dv, id), plan_id: parkedId }, null, 1), '```', ''].join('\n');
  fs.writeFileSync(path.join(process.env.SBRM_DV_HOME, 'pending', `donorapp--${parkedId}.json`), JSON.stringify({ ...base, sbrm_planid: parkedId, sbrm_entry: text }));
  assert.equal(flushPending(dv, 'donorapp'), 1);
  assert.equal(findEntry(dv, parkedId).plan_id, parkedId);
});

test('text a person typed can never open a JSON block of its own in the log, taken-out characters included (1.11.61 review 2)', () => {
  const { fitRows } = require('../lib/log');
  const { sendable } = require('../lib/sendable');
  const person = { fullname: 'Test Person', email: 'dgross@example.org', systemuserid: IDS.me };
  const F = '`'.repeat(3);
  const X = String.fromCharCode(1);
  for (const typed of [`${F}json\n{}\n${F}`, `${F}j${X}son\n{}\n${F}`, `\`${X}\`\`json\n{}\n${F}`]) {
    for (const old of ['1 Old St', 'x'.repeat(1100000)]) {
      const entry = { time: new Date().toISOString(), headline: typed, outcome: 'applied', plan_id: '20261023-120000-abcdef18', person, env: 'donorapp', app: 'Donor App', table: 'contacts', mode: 'update', source: 'test', reason: typed, approval: 'prompt', left_out: [],
        rows: [{ name: 'Jane Example', id: IDS.jane, outcome: 'written', changes: [{ column: 'address1_line1', label: 'Street 1', old, new: '1 New St', old_text: 'x', new_text: '1 New St' }] }] };
      for (const text of fitRows(entry)) assert.equal(JSON.parse(/```json\n([\s\S]*?)\n```/.exec(sendable({ text }).text)[1]).plan_id, entry.plan_id);
    }
  }
});

test('an entry whose undo form fits one row only in compact form is still undoable (round 4: a one-part split)', () => {
  const dv = fakeDv();
  const { id: orig } = applied({ mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { address1_city: 'Santa Barbara' } }] }, dv);
  const key = Object.keys(dv.data[LOG]).find((k) => dv.data[LOG][k].sbrm_planid === orig);
  const entry = findEntry(dv, orig);
  entry.left_out = Array.from({ length: 20000 }, () => ({ name: 'x', id: null, why: 'x' })); // pretty-printed, over the limit
  const { fitRows } = require('../lib/log');
  const texts = fitRows(entry);
  assert.equal(texts.length, 1);
  dv.data[LOG][key].sbrm_entry = texts[0];
  assert.equal(JSON.parse(/```json\n([\s\S]*?)\n```/.exec(texts[0])[1]).parts, 1, 'a one-part split');
  const { plan } = revertOf(orig, dv);
  assert.deepEqual(plan.rows[0].body, { address1_city: null }, 'Jane\'s city was blank before');
});

test('a split entry with a part missing or from another plan is refused, naming the part', () => {
  const dv = fakeDv();
  const big = 'y'.repeat(1100000);
  applied({ mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { address1_line1: big } }] }, dv);
  const { id: orig } = applied({ mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { address1_line1: '1 New St' } }] }, dv);
  const part2 = Object.entries(dv.data[LOG]).find(([, r]) => r.sbrm_planid === `${orig}-p2`);
  const saved = part2[1].sbrm_entry;
  part2[1].sbrm_entry = saved.replace(`"plan_id": "${orig}"`, '"plan_id": "20261001-000000-00000000"');
  assert.throws(() => findEntry(dv, orig), /part 2 of \d+ .*another plan|does not match/);
  part2[1].sbrm_entry = saved;
  delete dv.data[LOG][part2[0]];
  assert.throws(() => findEntry(dv, orig), /part 2 of \d+ .*missing/);
});

test('past the most parts allowed, the row keeps ids and outcomes only, and undo says where the full entry is', () => {
  const { fitRows } = require('../lib/log');
  const person = { fullname: 'Test Person', email: 'dgross@example.org', systemuserid: IDS.me };
  const big = 'y'.repeat(1100000);
  const entry = { time: new Date().toISOString(), headline: 'Update 1 contact', outcome: 'applied', plan_id: '20261023-120000-abcdef14', person, env: 'donorapp', app: 'Donor App', table: 'contacts', mode: 'update', source: 'test', reason: 'Test.', approval: 'prompt', left_out: [],
    rows: [{ name: 'Jane Example', id: IDS.jane, outcome: 'written', changes: [{ column: 'address1_line1', label: 'Address 1: Street 1', old: big, new: '1 New St', old_text: big, new_text: '1 New St' }] }] };
  const texts = fitRows(entry, undefined, { maxParts: 1 });
  assert.equal(texts.length, 1);
  const dv = fakeDv();
  dv.data[LOG] = { 'dddddddd-0000-0000-0000-000000000099': { sbrm_planid: entry.plan_id, sbrm_entry: texts[0], _createdby_value: IDS.me, createdon: entry.time } };
  const got = findEntry(dv, entry.plan_id);
  assert.equal(got.log_trimmed, 'rows');
  assert.throws(() => planRevert(dv, got, { envs: ENVS, access: ACCESS }), (e) => e instanceof PlanRefused && /too large .* local log/.test(e.message + e.reasons.join(' ')));
});

test('a parked row over the limit (the 10/17 import) is trimmed when it is retried, and lands', () => {
  const dv = fakeDv();
  const id = makePlan({ mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { address1_line1: 'z'.repeat(300000) } }] }, dv);
  dv.logFails = true; // the row cannot be written now, so it is parked
  run(id, dv);
  dv.logFails = false;
  const pending = path.join(process.env.SBRM_DV_HOME, 'pending');
  const file = path.join(pending, `donorapp--${id}.json`);
  // As 1.11.18 and earlier parked it: the untrimmed text.
  const parked = JSON.parse(fs.readFileSync(file, 'utf8'));
  parked.sbrm_entry = entryText(JSON.parse(/```json\n([\s\S]*?)\n```/.exec(localLog().slice(localLog().lastIndexOf('\n## ')))[1]));
  assert.ok(parked.sbrm_entry.length > ENTRY_LIMIT, 'the test row is over the limit, as the real one was');
  fs.writeFileSync(file, JSON.stringify(parked));
  assert.equal(flushPending(dv, 'donorapp'), 1);
  assert.ok(!fs.existsSync(file), 'nothing left parked');
  assert.equal(findEntry(dv, id).log_trimmed, 'bodies');
});

test('a parked row that needs splitting lands as all its parts when retried, and undo joins them', () => {
  const dv = fakeDv();
  const big = 'w'.repeat(1100000);
  applied({ mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { address1_line1: big } }] }, dv);
  const id = makePlan({ mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { address1_line1: '2 New St' } }] }, dv);
  dv.logFails = true;
  run(id, dv);
  dv.logFails = false;
  const pending = path.join(process.env.SBRM_DV_HOME, 'pending');
  for (const f of fs.readdirSync(pending).filter((x) => x.includes(id))) fs.rmSync(path.join(pending, f));
  // As 1.11.18 and earlier parked it: ONE untrimmed row.
  const last = localLog().slice(localLog().lastIndexOf('\n## '));
  const full = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(last)[1]);
  fs.writeFileSync(path.join(pending, `donorapp--${id}.json`), JSON.stringify({ sbrm_planid: id, sbrm_name: 'x', sbrm_outcome: 'applied', sbrm_entry: entryText(full) }));
  assert.equal(flushPending(dv, 'donorapp'), 1);
  assert.deepEqual(fs.readdirSync(pending).filter((x) => x.includes(id)), [], 'nothing left parked');
  assert.equal(findEntry(dv, id).rows[0].changes[0].old, big);
});

// Pool #6j9Rj7hJVr5JgFrr (12/28/26): Dataverse refuses a control character in any text column, so a Write Log row holding
// one (a program's message in a row's outcome, a pasted value) was parked and refused at every later apply.
test('a Write Log row goes up without the characters Dataverse refuses, one parked by an older release too; undo reads the value whole', () => {
  const ESC = String.fromCharCode(27);
  const dv = fakeDv();
  const create = dv.create.bind(dv);
  dv.create = (set, body) => {
    if (set === LOG) for (const [k, v] of Object.entries(body)) if (typeof v === 'string' && v.includes(ESC)) throw new DataverseError(`Invalid character in field '${k}'`);
    return create(set, body);
  };
  const { id } = applied({ mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { address1_line1: `9 New${ESC} St` } }] }, dv);
  assert.equal(findEntry(dv, id).rows[0].changes[0].new, `9 New${ESC} St`, 'the JSON undo reads spells the character out, so nothing is lost there');
  const file = path.join(process.env.SBRM_DV_HOME, 'pending', 'donorapp--20261201-120000-abcdef01.json');
  fs.writeFileSync(file, JSON.stringify({ sbrm_planid: '20261201-120000-abcdef01', sbrm_name: `old${ESC} row`, sbrm_outcome: 'applied', sbrm_entry: `text${ESC}` }));
  assert.equal(flushPending(dv, 'donorapp'), 1);
  assert.ok(!fs.existsSync(file), 'nothing left parked');
});

test('undo reads U+FFFE and U+FFFF back whole, in one row, in a split entry, and from a row parked by an older release (1.11.61 review)', () => {
  const odd = `A${String.fromCharCode(0xfffe)}B${String.fromCharCode(0xffff)}C`;
  const dv = fakeDv();
  const create = dv.create.bind(dv);
  dv.create = (set, body) => {
    if (set === LOG) for (const [k, v] of Object.entries(body)) if (typeof v === 'string' && /[\ufffe\uffff]/.test(v)) throw new DataverseError(`Invalid character in field '${k}'`);
    return create(set, body);
  };
  const { id } = applied({ mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { address1_line1: odd } }] }, dv);
  assert.equal(findEntry(dv, id).rows[0].changes[0].new, odd);
  const big = odd + 'z'.repeat(1100000) + odd;
  dv.data.contacts[IDS.jane].address1_line1 = big;
  const { id: split } = applied({ mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { address1_line1: '1 New St' } }] }, dv);
  assert.ok(Object.values(dv.data[LOG]).some((r) => r.sbrm_planid === `${split}-p2`), 'it was split');
  assert.equal(findEntry(dv, split).rows[0].changes[0].old, big);
  // an older release left the two characters as they are in the row it parked
  const old = Object.values(dv.data[LOG]).find((r) => r.sbrm_planid === id);
  const raw = old.sbrm_entry.replace(/\\ufffe/g, String.fromCharCode(0xfffe)).replace(/\\uffff/g, String.fromCharCode(0xffff));
  assert.notEqual(raw, old.sbrm_entry);
  const parkedId = '20261201-120000-abcdef02';
  fs.writeFileSync(path.join(process.env.SBRM_DV_HOME, 'pending', `donorapp--${parkedId}.json`), JSON.stringify({ ...old, sbrm_planid: parkedId, sbrm_entry: raw }));
  assert.equal(flushPending(dv, 'donorapp'), 1);
  const landed = Object.values(dv.data[LOG]).find((r) => r.sbrm_planid === parkedId);
  assert.equal(JSON.parse(/```json\n([\s\S]*?)\n```/.exec(landed.sbrm_entry)[1]).rows[0].changes[0].new, odd);
});

test('a huge reason or name never pushes out a small undo payload, and never breaks the limit (review round 2)', () => {
  const { fitForRow, ENTRY_MAX } = require('../lib/log');
  const person = { fullname: 'p'.repeat(1100000), email: 'dgross@example.org', systemuserid: IDS.me };
  const rows = [{ name: 'Jane Example', id: IDS.jane, outcome: 'written', changes: [{ column: 'address1_city', label: 'City', old: 'Goleta', new: 'Santa Barbara', old_text: 'Goleta', new_text: 'Santa Barbara' }] }];
  const entry = { time: new Date().toISOString(), headline: 'Update 1 contact', outcome: 'applied', plan_id: '20261023-120000-abcdef13', person, env: 'donorapp', app: 'Donor App', table: 'contacts', mode: 'update', source: 's'.repeat(1100000), reason: 'r'.repeat(1100000), approval: 'prompt', left_out: [], rows };
  const text = fitForRow(entry);
  assert.ok(text.length <= ENTRY_MAX, `fits (${text.length})`);
  const json = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(text)[1]);
  assert.equal(json.log_trimmed, 'bodies', 'the small undo payload stays');
  assert.equal(json.rows[0].changes[0].old, 'Goleta');
  // a huge row NAME does not push it out either (round 3)
  const named = { ...entry, person: { ...person, fullname: 'Test Person' }, rows: [{ ...rows[0], name: 'n'.repeat(1100000) }] };
  const t2 = fitForRow(named);
  assert.ok(t2.length <= ENTRY_MAX);
  assert.equal(JSON.parse(/```json\n([\s\S]*?)\n```/.exec(t2)[1]).rows[0].changes[0].old, 'Goleta');
});

test('the last fallback always fits and its counts match the row: a huge reason, thousands of rows', () => {
  const { fitForRow, ENTRY_MAX, rowFor } = require('../lib/log');
  const person = { fullname: 'Test Person', email: 'dgross@example.org', systemuserid: IDS.me };
  const rows = Array.from({ length: 6000 }, (_, i) => ({ name: `${'n'.repeat(200)}${i}`, id: `00000000-0000-0000-0000-${String(i).padStart(12, '0')}`, outcome: 'written' }));
  const entry = { time: new Date().toISOString(), headline: 'Update 6000 contacts', outcome: 'applied', plan_id: '20261023-120000-abcdef12', person, env: 'donorapp', app: 'Donor App', table: 'contacts', mode: 'update', source: 'test', reason: 'r'.repeat(1100000), approval: 'prompt', left_out: [], rows };
  const text = fitForRow(entry);
  assert.ok(text.length <= ENTRY_MAX, `fits (${text.length})`);
  const row = rowFor(entry, text);
  assert.equal(row.sbrm_written, 6000);
  assert.match(text, /Rows: 6000 written, 0 not written/, 'the text tells the same count as the row');
  const json = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(text)[1]);
  assert.equal(json.log_trimmed, 'all');
  assert.equal(json.rows_total, 6000);
});

test('the revert module cannot write: it never imports the write connection', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'revert.js'), 'utf8');
  assert.ok(!/require\(['"]\.\/write['"]\)/.test(src));
  assert.ok(!/require\(['"]\.\/apply['"]\)/.test(src));
});

// Pool #6j4f678wvGpHWGpJ (12/12/26; blind review 11/23 round-2 F1): staff hold Create on the Write Log, so an undo
// plans only from a row Dataverse stamped as created by the person the entry names, and not before the entry's time.
test('a Write Log row not created by the person its entry names, or created before its time, is not undone from', () => {
  const OTHER = '77777777-7777-7777-7777-777777777777';
  const fresh = () => {
    const dv = fakeDv();
    const { id } = applied({ mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { address1_city: 'Santa Barbara' } }] }, dv);
    const row = Object.values(dv.data[LOG]).find((r) => r.sbrm_planid === id);
    return { dv, id, row };
  };
  let { dv, id, row } = fresh();
  const paths = [];
  const get = dv.get.bind(dv);
  dv.get = (p, o) => { paths.push(p); return get(p, o); };
  assert.equal(findEntry(dv, id).plan_id, id, 'the engine\'s own row is undone from');
  // The creator and time must be SELECTED: Dataverse returns only the columns asked for (this fake returns them all).
  const sel = (p) => (/^sbrm_dataversewritelogs\?\$select=([^&]*)&/.exec(p) || [])[1] || '';
  assert.ok(paths.some((p) => sel(p).split(',').includes('createdon') && sel(p).split(',').includes('_createdby_value')), `the read selects createdon and _createdby_value: ${paths.join(' | ')}`);
  row._createdby_value = OTHER; // typed in by someone else, naming this person
  assert.throws(() => findEntry(dv, id), (e) => e instanceof PlanRefused && e.code === 'nothing_to_undo' && /not created by the person its entry names/.test(e.message));
  ({ dv, id, row } = fresh());
  delete row._createdby_value;
  assert.throws(() => findEntry(dv, id), /not created by the person its entry names/);
  ({ dv, id, row } = fresh());
  const entry = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(row.sbrm_entry)[1]);
  row.sbrm_entry = row.sbrm_entry.replace(`"systemuserid": "${entry.person.systemuserid}"`, '"systemuserid": ""');
  assert.throws(() => findEntry(dv, id), /not created by the person its entry names/, 'an entry naming no account');
  delete row._createdby_value;
  assert.throws(() => findEntry(dv, id), /not created by the person its entry names/, 'no account on either side is not a match');
  ({ dv, id, row } = fresh());
  row.createdon = new Date(Date.parse(row.createdon) - 60 * 60 * 1000).toISOString();
  assert.throws(() => findEntry(dv, id), /created before the time its entry gives/);
  ({ dv, id, row } = fresh());
  row.createdon = new Date(Date.parse(row.createdon) - 5 * 60 * 1000).toISOString(); // clock skew
  assert.equal(findEntry(dv, id).plan_id, id, 'five minutes of skew is allowed');
  ({ dv, id, row } = fresh());
  row.createdon = new Date(Date.parse(row.createdon) + 6 * 24 * 60 * 60 * 1000).toISOString(); // parked, landed later
  assert.equal(findEntry(dv, id).plan_id, id, 'a parked row that landed days later is still the engine\'s');
  ({ dv, id, row } = fresh());
  row.createdon = null;
  assert.throws(() => findEntry(dv, id), /created before the time its entry gives/, 'no creation time');
});

// 1.11.53 C1 review F4: the row read must be the only one carrying that plan id, and an unsplit row's entry must name
// that plan (measured 12/14/26 over all five apps: no duplicate keys, no unsplit row naming another plan).
test('a plan id carried by two Write Log rows, or a row whose entry names another plan, is not undone from', () => {
  let dv = fakeDv();
  let { id } = applied({ mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { address1_city: 'Santa Barbara' } }] }, dv);
  const paths = [];
  const get = dv.get.bind(dv);
  dv.get = (p, o) => { paths.push(p); return get(p, o); };
  assert.equal(findEntry(dv, id).plan_id, id);
  assert.ok(paths.some((p) => /\$top=2(&|$)/.test(p)), `the read asks for two rows, so a second is seen: ${paths.join(' | ')}`);
  const row = Object.values(dv.data[LOG]).find((r) => r.sbrm_planid === id);
  dv.data[LOG]['dddddddd-0000-0000-0000-0000000000f4'] = { ...row };
  assert.throws(() => findEntry(dv, id), (e) => e instanceof PlanRefused && e.code === 'nothing_to_undo' && /more than one Write Log row/.test(e.message));
  dv = fakeDv();
  ({ id } = applied({ mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { address1_city: 'Goleta' } }] }, dv));
  const other = Object.values(dv.data[LOG]).find((r) => r.sbrm_planid === id);
  other.sbrm_planid = `${id}x`; // the entry inside still names the original plan
  assert.throws(() => findEntry(dv, `${id}x`), (e) => e instanceof PlanRefused && e.code === 'nothing_to_undo' && /names another plan/.test(e.message));
});

// 1.11.53 C1 review round 2 F1: the round-1 F4 check (the entry names the plan asked for) covered only unsplit rows. A split
// entry's rows re-keyed to another plan id, creator unchanged, were undone as the plan they were filed under.
test('a split entry whose rows were re-keyed to another plan id is not undone from', () => {
  const dv = fakeDv();
  const big = 'y'.repeat(1100000);
  applied({ mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { address1_line1: big } }] }, dv);
  const { id: orig } = applied({ mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { address1_line1: '1 New St' } }] }, dv);
  const rows = Object.values(dv.data[LOG]).filter((r) => r.sbrm_planid === orig || r.sbrm_planid.startsWith(`${orig}-p`));
  assert.ok(rows.length > 1, 'the entry is split');
  for (const r of rows) r.sbrm_planid = r.sbrm_planid.replace(orig, `${orig}x`);
  assert.throws(() => findEntry(dv, `${orig}x`), (e) => e instanceof PlanRefused && e.code === 'nothing_to_undo' && /names another plan/.test(e.message));
  // Each part's wrapper rewritten to name the new key too: only the reassembled entry still names the original plan.
  for (const r of rows) {
    r.sbrm_entry = r.sbrm_entry.replace(/```json\n([\s\S]*?)\n```/, (_, j) => `\`\`\`json\n${JSON.stringify({ ...JSON.parse(j), plan_id: `${orig}x` })}\n\`\`\``);
  }
  assert.throws(() => findEntry(dv, `${orig}x`), (e) => e instanceof PlanRefused && e.code === 'nothing_to_undo' && /names another plan/.test(e.message), 'the reassembled entry is checked too');
});

test('every part of a split entry must be created by the person the entry names', () => {
  const dv = fakeDv();
  const big = 'y'.repeat(1100000);
  applied({ mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { address1_line1: big } }] }, dv);
  const { id: orig } = applied({ mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { address1_line1: '1 New St' } }] }, dv);
  assert.equal(findEntry(dv, orig).plan_id, orig);
  const part2 = Object.values(dv.data[LOG]).find((r) => r.sbrm_planid === `${orig}-p2`);
  part2._createdby_value = '77777777-7777-7777-7777-777777777777';
  assert.throws(() => findEntry(dv, orig), /not created by the person its entry names/);
});

// Pool #L3xCvHWGjfRJfFh3: the old record of a moved Customer lookup is in the OTHER table, so the undo points at that side.
test('a lookup moved between an account and a person is undone to the other side, both ways', () => {
  const dv = fakeDv();
  dv.touch('contacts', IDS.jane, { _parentcustomerid_value: IDS.acme });
  dv.touch('contacts', IDS.bob, { _parentcustomerid_value: IDS.jane });
  const { id: orig } = applied({ mode: 'update', rows: [
    { name: 'Jane Example', id: IDS.jane, body: { 'parentcustomerid_contact@odata.bind': `/contacts(${IDS.bob})` } },
    { name: 'Bob Sample', id: IDS.bob, body: { 'parentcustomerid_account@odata.bind': `/accounts(${IDS.acme})` } },
  ] }, dv);
  const { id, plan } = revertOf(orig, dv);
  assert.deepEqual(plan.rows.find((r) => r.id === IDS.jane).body, { 'parentcustomerid_account@odata.bind': `/accounts(${IDS.acme})` });
  assert.deepEqual(plan.rows.find((r) => r.id === IDS.bob).body, { 'parentcustomerid_contact@odata.bind': `/contacts(${IDS.jane})` });
  assert.equal(run(id, dv).outcome, 'applied');
  assert.equal(dv.data.contacts[IDS.jane]._parentcustomerid_value, IDS.acme);
  assert.equal(dv.data.contacts[IDS.bob]._parentcustomerid_value, IDS.jane);
});

test('a moved lookup changed again since is left out, and a record gone from both sides is refused', () => {
  const dv = fakeDv();
  dv.touch('contacts', IDS.jane, { _parentcustomerid_value: IDS.acme });
  const { id: orig } = applied({ mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { 'parentcustomerid_contact@odata.bind': `/contacts(${IDS.bob})` } }] }, dv);
  dv.touch('contacts', IDS.jane, { _parentcustomerid_value: IDS.zeta });
  assert.throws(() => revertOf(orig, dv), (e) => e instanceof PlanRefused && /changed since plan .*Bob Sample/.test(e.message));
  dv.touch('contacts', IDS.jane, { _parentcustomerid_value: IDS.bob });
  delete dv.data.accounts[IDS.acme];
  // an id found through ANOTHER lookup of the table (the Owner column) is not a side of this one
  dv.data.owners = { [IDS.acme]: { ownerid: IDS.acme, name: 'Not a donor' } };
  assert.throws(() => revertOf(orig, dv), (e) => e instanceof PlanRefused && /does not exist/.test(e.message) && !/owner/i.test(e.message));
});

test('an unreadable own side is never taken as "the other side"', () => {
  const dv = fakeDv();
  dv.touch('contacts', IDS.jane, { _parentcustomerid_value: IDS.acme });
  const { id: orig } = applied({ mode: 'update', rows: [{ name: 'Jane Example', id: IDS.jane, body: { 'parentcustomerid_contact@odata.bind': `/contacts(${IDS.bob})` } }] }, dv);
  const get = dv.get.bind(dv);
  for (const why of ['Principal user is missing prvReadContact privilege', 'The requested attribute does not exist']) { // review round 1 F4
    const asked = [];
    dv.get = (p, o) => { asked.push(p); if (p.startsWith(`contacts(${IDS.acme})`)) throw new DataverseError(why, { code: '0x80040220' }); return get(p, o); };
    assert.throws(() => revertOf(orig, dv), PlanRefused);
    assert.ok(!asked.some((p) => p.startsWith(`accounts(${IDS.acme})`)), `${why}: the other side is never asked`);
  }
});
