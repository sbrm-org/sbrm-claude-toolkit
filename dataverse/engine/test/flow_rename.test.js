'use strict';
// Pool #6j79CCwWWVFV53Fr (12/12/26): in the Donor App, a flow (running as SBRM App Admin) renames a CONTACT's
// solicit-code row to "<Full Name> - No Mail " (trailing space) 1 to 11 seconds after it is created (donor-app-context
// docs/schema_notes.md). The engine's read-back reported that as a mismatch (plans 20261204-135812-0723ed4b and
// 20261204-133648-2d4631df), so a right row was logged as a problem. The rename is accepted, narrowly, with a note.
const test = require('node:test');
const assert = require('node:assert/strict');
const { readBack } = require('../lib/apply');

const CONTACT = '22222222-2222-2222-2222-222222222222';
const plan = (over = {}) => ({
  table: 'sbrm_donorsolicitcodes', mode: 'create', labels: { primary_id: 'sbrm_donorsolicitcodeid' },
  verify: [{ read_key: 'sbrm_donorsolicitcodename' }, { read_key: '_sbrm_donorid_contact_value' }],
  columns: {
    sbrm_donorsolicitcodename: { read_key: 'sbrm_donorsolicitcodename', label: 'Donor Solicit Code Name', kind: 'plain', type: 'String' },
    'sbrm_DonorId_contact@odata.bind': { read_key: '_sbrm_donorid_contact_value', label: 'Donor (contact)', kind: 'lookup' },
    'sbrm_DonorId_account@odata.bind': { read_key: '_sbrm_donorid_account_value', label: 'Donor (account)', kind: 'lookup' },
  },
  ...over,
});
const row = (body) => ({ name: 'Jane Example', body });
const contactRow = () => row({ sbrm_donorsolicitcodename: 'Jane Example - No Mail', 'sbrm_DonorId_contact@odata.bind': `/contacts(${CONTACT})` });
const dvReading = (back) => ({ get: () => ({ '@odata.etag': 'W/"1"', ...back }) });

test('a created contact No Mail row renamed by the flow reads back as written, with a note', () => {
  const r = readBack(dvReading({ sbrm_donorsolicitcodename: 'Jane Q. Example - No Mail ', _sbrm_donorid_contact_value: CONTACT }), plan(), contactRow(), 'x');
  assert.deepEqual(r.bad, []);
  assert.deepEqual(r.renamed, ['Donor Solicit Code Name']);
  // Read before the flow ran: as written, no note.
  const early = readBack(dvReading({ sbrm_donorsolicitcodename: 'Jane Example - No Mail', _sbrm_donorid_contact_value: CONTACT }), plan(), contactRow(), 'x');
  assert.deepEqual(early.bad, []);
  assert.deepEqual(early.renamed, []);
});

test('anything else is still a mismatch: another form, an account row, an update, another table or column, another donor', () => {
  const contactBack = { _sbrm_donorid_contact_value: CONTACT };
  assert.deepEqual(readBack(dvReading({ ...contactBack, sbrm_donorsolicitcodename: 'Jane Example - No Mail' + 'x' }), plan(), contactRow(), 'x').bad, ['Donor Solicit Code Name'], 'not the flow\'s form');
  assert.deepEqual(readBack(dvReading({ ...contactBack, sbrm_donorsolicitcodename: ' - No Mail ' }), plan(), contactRow(), 'x').bad, ['Donor Solicit Code Name'], 'no name before the suffix');
  assert.deepEqual(readBack(dvReading({ ...contactBack, sbrm_donorsolicitcodename: 'Jane Example - Do Not Call ' }), plan(), contactRow(), 'x').bad, ['Donor Solicit Code Name'], 'another code\'s suffix');
  const account = row({ sbrm_donorsolicitcodename: 'Acme - No Mail', 'sbrm_DonorId_account@odata.bind': `/accounts(${CONTACT})` });
  assert.deepEqual(readBack(dvReading({ _sbrm_donorid_account_value: CONTACT, sbrm_donorsolicitcodename: 'Acme Foundation - No Mail ' }), plan(), account, 'x').bad, ['Donor Solicit Code Name'], 'account rows are not renamed');
  assert.deepEqual(readBack(dvReading({ ...contactBack, sbrm_donorsolicitcodename: 'Jane Q. Example - No Mail ' }), plan({ mode: 'update' }), contactRow(), 'x').bad, ['Donor Solicit Code Name'], 'an update');
  const other = plan({ table: 'sbrm_other' });
  assert.deepEqual(readBack(dvReading({ ...contactBack, sbrm_donorsolicitcodename: 'Jane Q. Example - No Mail ' }), other, contactRow(), 'x').bad, ['Donor Solicit Code Name'], 'another table');
  assert.deepEqual(readBack(dvReading({ _sbrm_donorid_contact_value: '33333333-3333-3333-3333-333333333333', sbrm_donorsolicitcodename: 'Jane Q. Example - No Mail ' }), plan(), contactRow(), 'x').bad.sort(), ['Donor (contact)', 'Donor Solicit Code Name'].sort(), 'the donor link itself wrong');
});

// 1.11.53 C1 review F3: the rename is accepted only when what was WRITTEN was a No Mail code. A code written as
// another kind ("Do Not Call") that reads back as "- No Mail " is a mismatch.
test('only a No Mail code written: another kind of code read back in the No Mail form is still a mismatch', () => {
  const contactBack = { _sbrm_donorid_contact_value: CONTACT };
  const dnc = row({ sbrm_donorsolicitcodename: 'Jane Example - Do Not Call', 'sbrm_DonorId_contact@odata.bind': `/contacts(${CONTACT})` });
  assert.deepEqual(readBack(dvReading({ ...contactBack, sbrm_donorsolicitcodename: 'Jane Example - No Mail ' }), plan(), dnc, 'x').bad, ['Donor Solicit Code Name']);
  // Written with the trailing space already: still a No Mail code, accepted.
  const spaced = row({ sbrm_donorsolicitcodename: 'Jane Example - No Mail ', 'sbrm_DonorId_contact@odata.bind': `/contacts(${CONTACT})` });
  assert.deepEqual(readBack(dvReading({ ...contactBack, sbrm_donorsolicitcodename: 'Jane Q. Example - No Mail ' }), plan(), spaced, 'x').bad, []);
});

test('only the name column: another text column reading back in the same form is still a mismatch', () => {
  const p = plan();
  p.verify.push({ read_key: 'sbrm_donoridtext' });
  p.columns.sbrm_donoridtext = { read_key: 'sbrm_donoridtext', label: 'Donor Id Text', kind: 'plain', type: 'String' };
  const r = row({ sbrm_donoridtext: 'Jane Example', 'sbrm_DonorId_contact@odata.bind': `/contacts(${CONTACT})` });
  assert.deepEqual(readBack(dvReading({ _sbrm_donorid_contact_value: CONTACT, sbrm_donoridtext: 'Jane Q. Example - No Mail ' }), p, r, 'x').bad, ['Donor Id Text']);
});
