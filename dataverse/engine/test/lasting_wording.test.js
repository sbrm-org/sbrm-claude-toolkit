'use strict';
// Pool card #6j3QMf4JmpwGWCgJ (1.11.45): the Lasting line for a new web resource or a new solution said "only an admin
// delete can" remove it, but the toolkit deletes neither (the Bed Board plan 20261118-150117-1091822d printed it while
// its own undo line said "it is removed in the maker portal"). A lasting item may now carry its own removal words.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.SBRM_DV_HOME = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sbrmdv-lasting-')), 'store');
const severity = require('../lib/severity');
const C = require('../lib/component');

test('severity: a plain lasting phrase keeps the admin-delete wording; an item with its own removal words uses them', () => {
  const s = severity.assess({ count: 1, noun: 'components', lasting: ['creates the view X', { text: 'creates the web resource Y', removed: 'it is removed in the maker portal' }] });
  assert.deepEqual(s.lines, [
    'Lasting: creates the view X. Undo cannot remove it; only an admin delete can.',
    'Lasting: creates the web resource Y. Undo cannot remove it; it is removed in the maker portal.',
  ]);
  assert.equal(s.lasting.length, 2);
  // grew() still counts items, so apply refuses a plan that gained a lasting item of either shape
  assert.equal(severity.grew(severity.assess({ lasting: ['a'] }), severity.assess({ lasting: ['a', { text: 'b', removed: 'r' }] })), true);
});

test('component: a new web resource and a new solution say they are removed in the maker portal; a new flow does not', () => {
  const wr = C.severityFor({ mode: 'create', set: 'webresourceset', noun: 'web resource', name: 'sbrm_/BedBoard/BedBoard.html', new_solution: { uniquename: 'SBRMBedBoard', friendlyname: 'SBRM Bed Board' } }, 50);
  const lines = wr.lines.filter((l) => l.startsWith('Lasting:'));
  assert.equal(lines.length, 2, lines.join('\n'));
  for (const l of lines) {
    assert.match(l, /it is removed in the maker portal\.$/);
    assert.doesNotMatch(l, /only an admin delete can/);
  }
  const flow = C.severityFor({ mode: 'create', set: 'workflows', noun: 'flow', name: 'Nightly' }, 50);
  assert.match(flow.lines.find((l) => l.startsWith('Lasting:')), /creates the flow 'Nightly' \(Off\)\. Undo cannot remove it; only an admin delete can\./);
});
