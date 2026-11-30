'use strict';
// Pool card #6j3hfFph8GwX2Qjr (1.11.45): Power Automate's connection-owner refusal named the wrong act. A refused EDIT of
// an Off flow (Donor App Dev plan 20261119-154350-19b2345a, mode update) said the owner "can turn this flow on". The
// refusal now names what the plan tried: save a change, turn on, turn off, hand over, save a new flow.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.SBRM_DV_HOME = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sbrmdv-connref-')), 'store');
const { connectionRefusalText } = require('../lib/component');

const flow = { runs_as_text: 'SBRM App Admin' };
const say = (mode) => connectionRefusalText({ mode, flow });

test('the refusal names the act the plan tried', () => {
  assert.match(say('update'), /only the owner of this flow's connections \(SBRM App Admin\) can save a change to this flow\. Nothing changed\./);
  assert.match(say('on'), /can turn this flow on\. Nothing changed\./);
  assert.match(say('off'), /can turn this flow off\. Nothing changed\./);
  assert.match(say('own'), /can hand this flow over\. Nothing changed\./);
  assert.match(say('create'), /can save this flow\. Nothing changed\./);
  assert.doesNotMatch(say('update'), /turn this flow on/);
  assert.match(say('delete'), /can delete this flow\. Nothing changed\./);
});

test('a mode outside the list, even an Object.prototype key, gets the neutral act (review 11/30 r2)', () => {
  for (const m of ['constructor', 'toString', 'revert', undefined]) {
    assert.match(say(m), /can change this flow\. Nothing changed\./, String(m));
    assert.doesNotMatch(say(m), /function|turn this flow on/);
  }
});

test('an unknown owner still reads as the owner of its connections', () => {
  assert.match(connectionRefusalText({ mode: 'update' }), /\(the owner of its connections\) can save a change to this flow/);
});
