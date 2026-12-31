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

// ---------- archived teams and channels (1.11.65): the commands, against a fake Graph ----------

const fs = require('fs');
const os = require('os');

// Runs one command as its own process, with fetch replaced and a throwaway sign-in. Returns what it printed and every call it made.
function runFake(args) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'teams-tabs-test-'));
  try {
    fs.writeFileSync(path.join(home, 'token.json'), JSON.stringify({ access_token: 'x', refresh_token: 'x', expires_at: Date.now() + 3600e3 }));
    const calls = path.join(home, 'calls.txt');
    fs.writeFileSync(path.join(home, 'fake.js'), `
      const fs = require('fs');
      const teams = [{ id: 'T1', displayName: 'Admin', isArchived: false }, { id: 'T2', displayName: 'Old Team', isArchived: true }];
      const channels = [{ id: 'C1', displayName: 'Live', isArchived: false }, { id: 'C2', displayName: 'Dusty', isArchived: true }];
      const tab = { id: 'tab1', displayName: 'Wiki', teamsApp: { id: 'A', displayName: 'App' }, configuration: {} };
      global.fetch = async (url, o) => {
        fs.appendFileSync(${JSON.stringify(calls)}, o.method + ' ' + url + '\\n');
        const u = new URL(url); const p = u.pathname.replace('/v1.0', ''); let body = { value: [] };
        // like Graph: isArchived comes back only when it is asked for
        const cut = (rows) => rows.map((r) => (/isArchived/.test(u.search) ? r : { id: r.id, displayName: r.displayName }));
        if (p === '/me/joinedTeams') body = { value: cut(teams) };
        else if (/channels$/.test(p)) body = { value: cut(channels) };
        else if (/tabs$/.test(p)) body = { value: [tab] };
        else if (/tabs\\/tab1$/.test(p)) body = tab;
        else if (/installedApps$/.test(p)) body = { value: [{ id: 'I', teamsApp: { id: 'A', displayName: 'App' } }] };
        return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) };
      };`);
    const r = spawnSync(process.execPath, ['-r', path.join(home, 'fake.js'), path.join(__dirname, '..', 'teams-tabs.js'), ...args],
      { encoding: 'utf8', env: { ...process.env, SBRM_TEAMS_HOME: home } });
    const made = fs.existsSync(calls) ? fs.readFileSync(calls, 'utf8').trim().split('\n') : [];
    return { code: r.status, out: r.stdout, err: r.stderr, writes: made.filter((c) => !c.startsWith('GET ')) };
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
}

test('archived: teams, channels and tabs say so, and only for the archived ones', () => {
  assert.match(runFake(['teams']).out, /^Admin\tT1\nOld Team\tT2\tARCHIVED/);
  const inLive = runFake(['channels', 'Admin']).out;
  assert.match(inLive, /^Live\tC1$/m);
  assert.match(inLive, /^Dusty\tC2\tARCHIVED/m);
  assert.match(runFake(['tabs', 'Admin', 'Dusty']).out, /ARCHIVED/);
  assert.doesNotMatch(runFake(['tabs', 'Admin', 'Live']).out, /ARCHIVED/);
  assert.match(runFake(['tabs', 'Old Team', 'Live']).out, /ARCHIVED/);
});

test('archived: every change is refused before anything is sent', () => {
  for (const args of [
    ['add-tab', 'Admin', 'Dusty', '--wiki', 'home'],
    ['rename-tab', 'Admin', 'Dusty', 'tab1', 'New'],
    ['remove-tab', 'Admin', 'Dusty', 'tab1'],
    ['add-tab', 'Old Team', 'Live', '--wiki', 'home'],
    ['rename-tab', 'Old Team', 'Live', 'tab1', 'New'],
    ['remove-tab', 'Old Team', 'Live', 'tab1'],
    ['install-app', 'Old Team', 'B'],
    ['update-app', 'Old Team', 'A'],
  ]) {
    const r = runFake(args);
    assert.strictEqual(r.code, 1, args.join(' '));
    assert.match(r.err, /is archived.*Leave it as it is/s, args.join(' '));
    assert.deepStrictEqual(r.writes, [], args.join(' '));
  }
});

test('not archived: a change still goes through', () => {
  assert.ok(runFake(['remove-tab', 'Admin', 'Live', 'tab1']).writes.some((c) => c.startsWith('DELETE ')));
  assert.ok(runFake(['rename-tab', 'Admin', 'Live', 'tab1', 'New']).writes.some((c) => c.startsWith('PATCH ')));
});
