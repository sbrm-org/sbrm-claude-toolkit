'use strict';
// node --test test/teams-tabs.test.js  (from teams-tabs/). No network: the pure helpers, and ask.sh fed real hook input.
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { spawnSync } = require('child_process');
const { pick, wikiTab, flags } = require('../teams-tabs.js');

const items = [
  { id: 'a', displayName: 'General' },
  { id: 'b', displayName: 'Testing' },
  { id: 'c', displayName: 'Dup' },
  { id: 'd', displayName: 'dup ' },
];

test('pick: by id, by name ignoring case and spaces', () => {
  assert.strictEqual(pick(items, 'b', 'channel').id, 'b');
  assert.strictEqual(pick(items, 'general', 'channel').id, 'a');
});

test('pick: two matches and no match are refused', () => {
  assert.throws(() => pick(items, 'DUP', 'channel'), /2 channels are named/);
  assert.throws(() => pick(items, 'Nope', 'team'), /No team named "Nope"/);
});

test('wikiTab: shelf, book and home match what the wiki picker stores', () => {
  const s = wikiTab('shelf:12', 'Finance Wiki');
  assert.strictEqual(s.name, 'Finance Wiki');
  assert.strictEqual(s.appId, '0044e0e2-a22a-4971-af0e-20154dee691c');
  assert.deepStrictEqual(s.configuration, {
    entityId: 'sbrm-wiki-tab-shelf-12',
    contentUrl: 'https://wiki.sbrmapps.com/sbrm/teams-tab/shelf/12',
    websiteUrl: 'https://wiki.sbrmapps.com/sbrm/teams-tab/shelf/12',
    removeUrl: null,
  });
  assert.strictEqual(wikiTab('book:7').configuration.entityId, 'sbrm-wiki-tab-book-7');
  assert.strictEqual(wikiTab('home').configuration.contentUrl, 'https://wiki.sbrmapps.com/');
  assert.strictEqual(wikiTab('home').name, 'Wiki');
});

test('wikiTab: anything else is refused', () => {
  for (const bad of ['shelf:', 'shelf:x', 'page:3', 'shelf:3/../1', '']) assert.throws(() => wikiTab(bad), /--wiki takes/);
});

test('flags: values after --name, positionals kept in order', () => {
  assert.deepStrictEqual(flags(['T', 'C', '--wiki', 'home', '--name', 'A B']), { pos: ['T', 'C'], opt: { wiki: 'home', name: 'A B' } });
  assert.throws(() => flags(['T', '--name']), /needs a value/);
});

// ---------- ask.sh ----------

const ASK = path.join(__dirname, '..', 'ask.sh');

function hook(tool, command) {
  const input = JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: tool, tool_input: { command } });
  const r = spawnSync('bash', [ASK], { input, encoding: 'utf8' });
  assert.strictEqual(r.status, 0, r.stderr);
  return r.stdout;
}

const asks = (out) => out.includes('"permissionDecision":"ask"');

test('ask.sh: every write verb asks, quoted path or not, Bash or PowerShell', () => {
  const p = 'C:/Users/x/.claude/plugins/cache/sbrm/teams-tabs/teams-tabs.js';
  for (const verb of ['install-app', 'update-app', 'add-tab', 'rename-tab', 'remove-tab', 'ADD-TAB']) {
    assert.ok(asks(hook('Bash', `node "${p}" ${verb} Team Chan --wiki home`)), verb);
    assert.ok(asks(hook('PowerShell', `node '${p}' ${verb} Team Chan x`)), verb);
    assert.ok(asks(hook('Bash', `node ${p} ${verb} Team`)), verb);
  }
  assert.ok(hook('Bash', `node "${p}" remove-tab A B c`).includes('this remove-tab changes'));
});

test('ask.sh: reads and unrelated commands pass silently', () => {
  const p = '/plugin/teams-tabs/teams-tabs.js';
  for (const cmd of [`node "${p}" tabs Team Chan`, `node "${p}" teams`, `node "${p}" login start`, 'git status', 'echo add-tab', `node "${p}" tabs add-tabs-team x`]) {
    assert.strictEqual(hook('Bash', cmd), '', cmd);
  }
});

test('ask.sh: a quoted verb, a tab or a continued line still asks (12/31/26: all of these slipped past)', () => {
  const p = '/plugin/teams-tabs/teams-tabs.js';
  for (const verb of ['install-app', 'update-app', 'add-tab', 'rename-tab', 'remove-tab']) {
    for (const cmd of [`node "${p}" "${verb}" A B`, `node '${p}' '${verb}' A B`, `node "${p}"\t${verb} A B`,
      `node "${p}" \\\n  ${verb} A B`, `node "${p}" \\\r\n  ${verb} A B`]) assert.ok(asks(hook('Bash', cmd)), JSON.stringify(cmd));
    assert.ok(asks(hook('PowerShell', `node "${p}" \`\n  ${verb} A B`)), `backtick ${verb}`);
  }
});

test('ask.sh: runs on a Mac, whose bash is 3.2 (no case-changing expansion, no bash 4 builtins)', () => {
  const code = require('fs').readFileSync(ASK, 'utf8').split('\n').filter((l) => !/^\s*#/.test(l)).join('\n');
  assert.doesNotMatch(code, /\$\{[^}]*(,,|\^\^|@[A-Za-z])\}|\b(mapfile|readarray|declare -A|coproc)\b|&>>|\|&/);
});
