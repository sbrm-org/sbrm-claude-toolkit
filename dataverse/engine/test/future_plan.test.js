'use strict';
// Every apply path refuses a plan dated in the future beyond 60 seconds (pool card #6j3P64WVG8X5pXMr, the sibling of
// the 1.11.39 undated fix): a negative age was finite and under 24 hours, so it read as fresh. Same tolerance as
// lib/ticket.js (a ticket more than 60 s ahead is refused). Reachable only with a forged signature or a clock that
// moved backward: defence in depth.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sbrmdv-future-'));
process.env.SBRM_DV_HOME = path.join(HOME, 'store');

const { planTooOld, STALE_TEXT, planHash, dir } = require('../lib/store');
const { applyPlan } = require('../lib/apply');

const DAY = 24 * 3600 * 1000;
const at = (msFromNow, now) => ({ created: new Date(now + msFromNow).toISOString() });

test('planTooOld: 59 s ahead is fresh, 61 s ahead is refused; the 24-hour bound is unchanged', () => {
  const now = Date.parse('2026-11-30T12:00:00Z');
  assert.equal(planTooOld(at(59 * 1000, now), now, DAY), false);
  assert.equal(planTooOld(at(61 * 1000, now), now, DAY), true);
  assert.equal(planTooOld(at(30 * DAY, now), now, DAY), true);
  assert.equal(planTooOld(at(-(DAY - 1000), now), now, DAY), false);
  assert.equal(planTooOld(at(-(DAY + 1000), now), now, DAY), true);
  assert.match(STALE_TEXT, /dated in the future/);
});

const noConnect = () => { throw new Error('connect reached: the age check let the plan through'); };
const deps = { access: { people: {} }, connect: noConnect, confirm: () => { throw new Error('prompt reached'); } };
const KINDS = [
  ['appuser', 'applyAppUser'], ['component', 'applyComponent'], ['merge', 'applyMerge'], ['merge', 'applyUnmerge'],
  ['role', 'applyRole'], ['schema', 'applySchema'], ['securityrole', 'applySecurityRole'], ['setting', 'applySetting'],
  ['duperule', 'applyDupeRule'], ['command', 'applyCommand'],
];
for (const [mod, fn] of KINDS) {
  test(`${fn}: a plan dated an hour ahead is refused as stale, before any connection`, async () => {
    const apply = require(`../lib/${mod}`)[fn];
    assert.equal(typeof apply, 'function', `${mod}.${fn} exported`);
    const plan = { host: 'example.crm.dynamics.com', env: 'hgs', kind: mod, created: new Date(Date.now() + 3600 * 1000).toISOString() };
    await assert.rejects(apply(plan, deps, { id: 'p', file: path.join(HOME, 'nofile.json'), fs }), (e) => {
      assert.equal(e.code, 'stale_plan', e.stack);
      assert.match(e.message, /dated in the future/);
      return true;
    });
  });
}

test('applyPlan (rows): a SIGNED plan dated an hour ahead is refused as stale', () => {
  const p = (n) => String(n).padStart(2, '0');
  const d = new Date();
  const stamp = `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
  const body = { kind: 'rows', mode: 'update', env: 'donorapp', host: 'example.crm.dynamics.com', rows: [], nonce: 'f0f0f0f0f0f0f0f0', created: new Date(Date.now() + 3600 * 1000).toISOString() };
  const hash = planHash(body);
  const id = `${stamp}-${hash.slice(0, 8)}`;
  fs.writeFileSync(path.join(dir('plans'), `${id}.json`), JSON.stringify({ ...body, id, hash }, null, 2));
  assert.throws(() => applyPlan(id, deps), (e) => { assert.equal(e.code, 'stale_plan'); return true; });
});
