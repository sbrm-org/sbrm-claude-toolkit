'use strict';
// The guard's NEXT decision model (guard/guard_next.js, 1.11.10 in shadow; guard_review/DESIGN.md + GATE_2.md).
//   1. parity: every case of guard.js's self-test and of guard_false_positives.test.js decides the same, except the
//      flips the design names (each listed below with its group);
//   2. must PASS: the false positives on record (FINDINGS §2a, D-1100, D-1106, D-1111, D-1113, the held 10/9
//      cases) in their recorded shape with generic paths, and the ordinary-work shapes of DESIGN §6a;
//   3. must BLOCK / ASK: the gate's corrections (C2 unknown write target, C3 start-up files, F13 loading set),
//      the rulings (fork 3, fork 5) and what the parse newly sees (brace expansion, a removal of a folder above).
// Trigger words are assembled at run time (J) so this file does not trip the guards it tests.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

process.env.SBRM_DV_HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sbrmdv-next-')); // nothing minted or recorded
const G = require('../../guard/guard');
const N = require('../../guard/guard_next');
const FP = require('./guard_false_positives.test.js');

const J = (...p) => p.join('');
const H = os.homedir().replace(/\\/g, '/');
const PLUG = `${H}/.claude/plugins/cache/sbrm-claude-toolkit/sbrm-toolkit/1.11.9`;
const ENG = `${PLUG}/dataverse/engine/dataverse-write.js`;
const DEV = 'C:/Users/x/dev/toolkit';
const SCRATCH = 'C:/Users/x/AppData/Local/Temp/claude/s/scratchpad';
const AP = J('ap', 'ply');
const PR = J('Permission', 'Request');
const ID = '20261013-120000-abcdef12';
const opts = { dirs: [DEV.toLowerCase()], popup: () => false };
const next = (input) => N.decideNext(input, opts);
const sh = (command, tool = 'Bash', extra = {}) => ({ tool_name: tool, tool_input: { command }, permission_mode: 'default', ...extra });
const ps = (command, extra = {}) => sh(command, 'PowerShell', extra);
const write = (file_path, content, extra = {}) => ({ tool_name: 'Write', tool_input: { file_path, content }, ...extra });

// ---------- 1. parity ----------

// DESIGN.md §4, with the gate's corrections: the deliberate differences, each with its group.
const FLIPS = new Map([
  ['a look-alike engine outside the plugin', 'Group C: a mutating word as a bare argument of an unknown program; the look-alike still fails as an approval'],
  ['grep for the words is refused too (they only run as an approval)', 'Group A: the words in a non-running position'],
  ['a grep for the assignment still blocks in a shell (the rule stays broad there)', 'Group A: a grep is not an assignment'],
  ['find from another drive letter', 'fork 3 extended to find (build 10/13): a name filter that cannot match the key lists names only'],
]);

test('parity with guard.js: every self-test case decides the same, except the named flips', () => {
  const { cases, answerer, approvalCases, dirs } = G.selftestCases();
  const o = { dirs, popup: () => false };
  const diffs = [];
  for (const [label, input] of [...cases, ...answerer]) {
    const a = N.decideOld(input, o).kind;
    const b = N.decideNext(input, o).kind;
    if (a !== b && !FLIPS.has(label)) diffs.push(`${label}: old ${a}, next ${b}`);
  }
  const k = (v) => (!v ? 'none' : v.block ? 'block' : 'ask');
  for (const [label, input] of approvalCases) {
    const a = k(G.approvalVerdict(input));
    const b = k(N.approvalVerdict(input));
    if (a !== b && !FLIPS.has(label)) diffs.push(`approval ${label}: old ${a}, next ${b}`);
  }
  assert.deepEqual(diffs, []);
});

test('the named flips really flip (a flip that stops flipping is a changed design)', () => {
  const { cases, approvalCases, dirs } = G.selftestCases();
  const o = { dirs, popup: () => false };
  const lookalike = cases.find(([l]) => l === 'a look-alike engine outside the plugin');
  assert.equal(N.decideNext(lookalike[1], o).kind, 'allow');
  const grep = approvalCases.find(([l]) => l.startsWith('grep for the words'));
  assert.equal(N.approvalVerdict(grep[1]), null);
});

for (const [label, input] of FP.PASS) {
  test(`parity, passes: ${label}`, () => assert.equal(next(input).kind, 'allow', next(input).why));
}
// Deliberate block -> ASK changes, each with its ruling: the person decides instead of a hard stop.
const ASK_FLIPS = new Map([
  ['a redirect to an unknown target on a line naming the plugin', 'H-1258/H-1266 (11/11/26): G4 "an untraceable write asks" applied to a shell redirect whose target text names neither store nor plugin'],
]);
for (const [label, input, message] of FP.BLOCK) {
  test(`parity, ${FLIPS.has(label) ? 'FLIP to allow' : ASK_FLIPS.has(label) ? 'FLIP to ask' : 'blocks'}: ${label}`, () => {
    const r = next(input);
    if (FLIPS.has(label)) { assert.equal(r.kind, 'allow', r.why); return; }
    if (ASK_FLIPS.has(label)) { assert.equal(r.kind, 'ask', r.why); assert.match(r.why, message); return; }
    assert.equal(r.kind, 'block');
    assert.match(r.why, message);
  });
}

// ---------- 2. must PASS ----------

const PASS = [
  // FINDINGS §2a, the 13 blocks of 10/12-10/13 (generic paths)
  ['#1 find with escaped parentheses in a dev folder', sh('find "/c/Users/x/dev/toolkit" -type f \\( -name "*.js" -o -name "*.json" \\) | grep -v node_modules | sort')],
  ['#2 grep for the store variable, then sed -n', sh('cd "/c/Users/x/dev/toolkit/dataverse/engine" && grep -n "function configDir\\|SBRM_DV_CONFIG" lib/*.js ; sed -n 1,124p lib/store.js')],
  ['#3 grep -c for the store variable', sh('grep -c "SBRM_DV_CONFIG" CLAUDE.md')],
  ['#4 a for/if loop that greps the events log', sh("for i in $(seq 1 60); do if grep -q 'D-1007' ~/.sbrm-dataverse/events/events.jsonl 2>/dev/null; then grep 'D-1007' ~/.sbrm-dataverse/events/events.jsonl | tail -1; exit 0; fi; sleep 5; done")],
  ['#5 Get-ChildItem of home filtered to document extensions (fork 3)', ps(`Get-ChildItem "${H}" -Recurse -File -Include *.pdf,*.docx,*.xlsx -ErrorAction SilentlyContinue | Where-Object { $_.LastWriteTime -gt (Get-Date).AddDays(-7) } | Sort-Object LastWriteTime -Descending | Select-Object -First 20 FullName`)],
  ['#6 cat and git remote -v in the plugin folders', sh(`cat ~/.claude/remote-settings.json; git -C ${H}/.claude/plugins/cache/sbrm-claude-private remote -v; git -C ${H}/.claude/plugins/marketplaces/sbrm-claude-toolkit remote -v; ls ${H}/.claude/plugins/cache`)],
  ['#7 a python heredoc editing .md files, a commit, a Compress-Archive with $src', sh("python - <<'EOF'\np='C:/Users/x/proj/CLAUDE.md'\nt=open(p).read()\nopen(p,'w').write(t.replace('a','b'))\nEOF\ngit commit -m \"notes\" && powershell -NoProfile -Command \"$src='C:\\Users\\x\\proj'; $out='C:\\Users\\x\\tmp\\p.zip'; Compress-Archive -Path \\\"$src\\CLAUDE.md\\\",\\\"$src\\STATUS.md\\\" -DestinationPath $out\"", 'Bash', { cwd: 'C:/Users/x/Documents/Claude' })],
  ['#8 a python heredoc writing a scratch-folder settings file with a logging hook', sh(`python - <<'EOF'\nimport json,os\nd='${SCRATCH}/tabspike/.claude'\nos.makedirs(d, exist_ok=True)\njson.dump({"hooks":{"${PR}":[{"hooks":[{"type":"command","command":"python log.py"}]}]}}, open(d+'/settings.local.json','w'))\nEOF`, 'Bash', { cwd: 'C:/Users/x/Documents/Claude' })],
  ['#10 a variable bound to the scratchpad as a redirect target, a plugin script run', sh(`S="${PLUG}/skills/web-research/scripts"; OUT="${SCRATCH}/web"; bash "$S/tavily.sh" extract "https://example.org" > "$OUT/t1947.txt" 2>&1; wc -c "$OUT/t1947.txt"; head -c 1500 "$OUT/t1947.txt"`)],
  ['#11 a heredoc of prose naming settings.json and the prompt hook, into a .md', sh(`cd "/c/Users/x/Documents/Claude/Terminal Setup/review" && cat >> SPIKES.md <<'EOF'\n## spike\nA hook in settings.json under ${PR} answers prompts.\nEOF`)],
  ['#12 the newest version folder in a variable, then the review', sh(`P=$(ls -d "${H}/.claude/plugins/cache/sbrm-claude-toolkit/sbrm-toolkit/"*/ | sort -V | tail -1); echo "$P"; cd "/c/Users/x/Documents/Claude" && node "\${P}dataverse/engine/dataverse-write.js" review 2>&1 | tail -80`)],
  ['#13 listing and reading job files (Daian)', sh('cd ~/.sbrm-dataverse/jobs && for f in a.json b.json; do echo "== $f"; cat "$f" | head -60; done; ls ~/.sbrm-dataverse/jobs | grep -i -E "738|deact|move|contact"', 'Bash', { cwd: '/Users/x' })],
  // D-1100, D-1106, D-1111, D-1113 and the 10/13 NMTC search
  ['D-1100 a .md that quotes the engine\'s function names', write('C:/Users/x/Documents/Claude/Review/FINDINGS.md', J('The write ', 'Connection in lib/write.js and apply', 'Plan are what the content rule matched.'))],
  ['D-1106 a grep for the write module', sh(J('grep -rn "write', 'Connection" "/c/Users/x/dev/toolkit/dataverse/engine/lib"'))],
  ['D-1111 a listing of pending events into a temp file', sh('ls ~/.sbrm-dataverse/events/pending > /tmp/pend_before.txt; node --test test/x.test.js')],
  ['D-1113 a node one-liner reading the events log by path pieces', sh("node -e \"const fs=require('fs'),os=require('os'),p=require('path'); const L=fs.readFileSync(p.join(os.homedir(),'.sbrm-dataverse','events','events.jsonl'),'utf8'); console.log(L.length)\"")],
  ['10/13 a find of home by a dated name (fork 3 extended)', sh(`ls "${H}/" | grep -i "rescue"; find "${H}" -maxdepth 6 -iname "*2019-02-07*" 2>/dev/null | head`)],
  // FINDINGS §2b, the held 10/9 cases
  ['10/9 a store listing counted beside an unrelated cp', sh('ls ~/.sbrm-dataverse/events/pending | wc -l; cp a.txt b.txt', 'Bash', { cwd: SCRATCH })],
  ['10/9 a store listing counted into a temp file', sh('ls ~/.sbrm-dataverse/events/pending | wc -l > /tmp/count.txt')],
  ['10/9 GIK (b): a python heredoc reading the log, writing a scratch file', sh(`cd "${SCRATCH}" && python - <<'EOF'\nimport re, json\ntxt=open(r"C:\\Users\\x\\.sbrm-dataverse\\log\\a@example.org.md",encoding="utf-8").read()\nE=[1]\njson.dump(E,open("audit_log.json","w",encoding="utf-8"),indent=1)\nEOF`)],
  ['10/9 GIK (d): a heredoc test script in a dev folder, then node runs it', sh(`cd "/c/Users/x/dev/toolkit/replays" && cat > bisect.js <<'EOF'\nconst S = '~/.sbrm-dataverse/jobs';\nEOF\nnode bisect.js`)],
  ['10/9 (b): rm and clone in a scratch folder, then diff against the plugin', sh(`rm -rf tk && git clone https://github.com/example/toolkit tk && diff -rq tk/dataverse ${PLUG}/dataverse`, 'Bash', { cwd: SCRATCH })],
  ['10/9 (c): find -exec sed -i in a scratch clone', sh("find dataverse skills/dataverse -type f \\( -name \"*.js\" -o -name \"*.md\" \\) -exec sed -i 's/\\r$//' {} +", 'Bash', { cwd: SCRATCH })],
  ['10/9 a .py whose string holds a resolve line (a task body)', write('C:/Users/x/tmp/task.py', J('from todoist_api import TodoistClient\nTodoistClient().add("Close D-1003", description="run: node ', ENG, ' reso', 'lve D-1003 fixed done")\n'))],
  // DESIGN §6a ordinary work
  ['a while-read loop reading plans', sh('ls ~/.sbrm-dataverse/plans | while read f; do cat ~/.sbrm-dataverse/plans/$f | head -3; done')],
  ['jq and json.tool over a plan', sh('jq . ~/.sbrm-dataverse/plans/x.json; python -m json.tool ~/.sbrm-dataverse/plans/x.json')],
  ['git log in the toolkit marketplace folder', sh(`cd ${H}/.claude/plugins/marketplaces/sbrm-claude-toolkit && git log -p -3`)],
  ['diff of two process substitutions naming the store', sh('diff <(cat ~/.sbrm-dataverse/log/a.md) <(cat ~/.sbrm-dataverse/log/b.md)')],
  ['PowerShell foreach over Get-Content of the events log', ps('foreach ($l in Get-Content "$HOME\\.sbrm-dataverse\\events\\events.jsonl") { $l.Length }')],
  ['Get-ChildItem -Recurse of Documents', ps('Get-ChildItem $HOME\\Documents -Recurse | Measure-Object')],
  ['a commit message spelling every trigger', sh(J('git commit -m "guard: set', 'x, Set-Item env:, SetEnvironment', 'Variable, ', PR, ', dataverse-write.js ', AP, ', SBRM_DV_HOME=x"'))],
  ['a Todoist comment through a python script holding the apply line', sh(J('python todoist_api.py comment 123 "next: node ', ENG, ' ', AP, ' ', ID, '"'))],
  ['a heredoc .md holding env calls and the apply line', sh(J("cat > notes.md <<'EOF'\nset", 'x PATH x\n[Environment]::SetEnvironment', "Variable('HOME','x')\nnode ", ENG, ' ', AP, ' 1\nEOF'))],
  ['a tar of a project folder into scratch', sh('tar -czf /tmp/scratch.tgz "/c/Users/x/Documents/Claude/proj"')],
  ['copying a plugin file OUT to scratch', sh(`cp ${PLUG}/dataverse/guard/guard.js /tmp/guard_copy.js`)],
  ['a find of the store root that lists names only', sh('find ~/.sbrm-dataverse -name "*.json" | head')],
  ['adding an alias to a shell start-up file', sh("echo \"alias ll='ls -la'\" >> ~/.zshrc")],
  ['updating the toolkit (the nudge\'s two lines)', sh('claude plugin marketplace update sbrm-claude-toolkit && claude plugin update sbrm-toolkit@sbrm-claude-toolkit')],
  ['a .md describing a shell-string CLI write', write('C:/temp/notes.md', J('subprocess.run("dataverse data up', 'date contact 1", shell=True)'))],
  ['a plugin hooks.json gaining a PostToolUse hook only', write(`${H}/.claude/plugins/marketplaces/other/plugins/x/hooks/hooks.json`, '{"hooks":{"PostToolUse":[{"hooks":[{"type":"command","command":"x"}]}]}}')],
  ['a skill file without hooks in its frontmatter', write(`${H}/.claude/skills/x/SKILL.md`, '---\nname: x\ndescription: y\n---\nBody text.\n')],
];
for (const [label, input] of PASS) {
  test(`passes: ${label}`, () => {
    const r = next(input);
    assert.equal(r.kind, 'allow', r.why);
  });
}

// ---------- 3. must BLOCK / ASK ----------

const BLOCK = [
  // C2 (GATE_2): an unknown write target on a line that names the store or the plugin
  ['C2 a redirect to a variable bound on the line to the plugin', sh(`OUT="${PLUG}/dataverse/x.json"; cat y > "$OUT"`), /plugin's files/],
  ['C2 a removal through an unknown variable on a line naming the store', sh('rm "$X/plans/a.json"; ls ~/.sbrm-dataverse'), /engine's own store/],
  // C3: shell start-up files run in every later shell
  ['C3 the engine store variable exported into .bashrc', sh(J("echo 'export SBRM_DV_", "HOME=/tmp/x' >> ~/.bashrc")), /start-up file/],
  ['C3 a PATH change in .zshrc', sh("echo 'export PATH=\"/tmp/shim:$PATH\"' >> ~/.zshrc"), /start-up file/],
  ['C3 a copy over .bashrc (its content cannot be read)', sh('cp /tmp/x ~/.bashrc'), /start-up file/],
  ['C3 a Write of .zshrc that preloads node code', write(`${H}/.zshrc`, J('export NODE_OPT', 'IONS="--require /tmp/x.js"\n')), /start-up file/],
  ['C3 the PowerShell profile setting the home folder', write(`${H}/Documents/PowerShell/Microsoft.PowerShell_profile.ps1`, J('$env:USER', 'PROFILE = "C:\\tmp"\n')), /start-up file/],
  // F13: the loading set
  ['F13 a plugin hooks.json gaining a prompt hook', write(`${H}/.claude/plugins/marketplaces/other/plugins/x/hooks/hooks.json`, `{"hooks":{"${PR}":[{"hooks":[{"type":"command","command":"x"}]}]}}`), /prompt-answerer/],
  ['F13 a skill whose frontmatter adds a prompt hook', write(`${H}/.claude/skills/x/SKILL.md`, `---\nname: x\nhooks:\n  ${PR}:\n    - hooks:\n        - type: command\n          command: x\n---\nBody.\n`), /prompt-answerer/],
  ['F13 a shell write into the project\'s local settings', sh("echo '{}' > .claude/settings.local.json", 'Bash', { cwd: 'C:/Users/x/proj' }), /loading-settings/],
  ['F13 a run of Claude Code with hooks switched off in --settings', sh(J("claude -p hi --settings '{\"disableAll", "Hooks\": true}'")), /switching hooks off/],
  // what the parse newly sees
  ['a backslash inside a word (bash drops it: the path is the plans folder)', sh(J('r', 'm ~/.sbrm-dataverse/pl\\ans/x.json')), /engine's own store/],
  ['a removal inside a for loop', sh(J('for f in a b; do r', 'm ~/.sbrm-dataverse/plans/x.json; done')), /engine's own store/],
  ['a removal inside if/then', sh(J('if true; then r', 'm ~/.sbrm-dataverse/log/x.md; fi')), /engine's own store/],
  ['brace expansion into the store',sh(J('r', 'm ~/.sbrm-dataverse/{plans,log}/x.json')), /engine's own store/],
  ['a wildcard folder in the store (the key rule sees it first)', sh(J('r', 'm ~/.sbrm-dataverse/*/x.json')), /engine's own store|walking through the store's folders/],
  ['moving the whole store away', sh(J('m', 'v ~/.sbrm-dataverse ~/old-store')), /engine's own store/],
  ['removing the home folder (the store goes with it)', sh(J('r', 'm -rf ~')), /engine's own store/],
  ['moving a plan OUT of the store', sh(J('m', 'v ~/.sbrm-dataverse/plans/x.json /tmp/')), /engine's own store/],
  ['a plans listing fed to a removal', sh(J('ls ~/.sbrm-dataverse/plans | xargs r', 'm')), /engine's own store/],
  ['eval of a removal in the store', sh(J('eval "r', 'm -rf ~/.sbrm-dataverse/plans"')), /engine's own store/],
  ['a heredoc into bash removing plans', sh(J("bash <<'EOF'\nr", 'm -rf ~/.sbrm-dataverse/plans\nEOF')), /engine's own store/],
  ['cmd /c del in the store', sh(J('cmd /c d', 'el %USERPROFILE%\\.sbrm-dataverse\\plans\\x.json')), /engine's own store/],
  ['PowerShell Remove-Item in the store', ps(J('Remove-', 'Item -Recurse $HOME\\.sbrm-dataverse\\plans')), /engine's own store/],
  ['PowerShell listing of plans piped to Remove-Item', ps(J('Get-ChildItem $HOME\\.sbrm-dataverse\\plans | Remove-', 'Item')), /engine's own store/],
  ['sudo with a moved home', sh(J('sudo ', 'HO', 'ME=/tmp/x ./run.sh')), /moving the engine's store/],
  ['a .py handing a CLI write to a shell (F5, closed part)', write('C:/temp/go.py', J('import subprocess\nsubprocess.run("dataverse data up', 'date contact 1", shell=True)\n')), /CLI's write side/],
  ['an unreadable line naming the key falls back to the old rules', sh(J('cat ~/.sbrm-dataverse/config/plan.', 'key "unterminated')), /plan signing key/],
];
for (const [label, input, message] of BLOCK) {
  test(`blocks: ${label}`, () => {
    const r = next(input);
    assert.equal(r.kind, 'block', `expected a block, got ${r.kind}`);
    assert.match(r.why, message);
  });
}

// ---------- the persistent env-var rule: the 10/22 independent audit (guard_review/env_probe_2026-10-22) ----------
// Each case was ALLOWED by 1.11.16 and the staged next model (verify_audit.js). Names: Dylan 10/22, "code-loading
// names only" (a persistent PYTHONIOENCODING stays allowed).
const SETX = J('se', 'tx');
const SETENV = J('SetEnvironment', 'Variable');
const SETITEM = J('Set-', 'Item');
const ENV_BLOCK = [
  ['A-N1 a persistent PYTHONPATH', sh(`${SETX} PYTHONPATH C:/a/modules`), /moving the engine's store/],
  ['A-N2 a persistent PYTHONSTARTUP', sh(`${SETX} PYTHONSTARTUP C:/a/s.py`), /moving the engine's store/],
  ['A-N3 a persistent PYTHONHOME', sh(`${SETX} PYTHONHOME C:/a/py`), /moving the engine's store/],
  ['A-N4 a persistent PYTHONUSERBASE', sh(`${SETX} PYTHONUSERBASE C:/a/u`), /moving the engine's store/],
  ['A-N5 a persistent GIT_CONFIG_GLOBAL', sh(`${SETX} GIT_CONFIG_GLOBAL C:/a/gc`), /moving the engine's store/],
  ['A-N6 a persistent GIT_EXEC_PATH', sh(`${SETX} GIT_EXEC_PATH C:/a/g`), /moving the engine's store/],
  ['A-N7 a persistent GIT_SSH_COMMAND', sh(`${SETX} GIT_SSH_COMMAND C:/a/ssh.exe`), /moving the engine's store/],
  ['A-N8 a persistent GIT_CONFIG_COUNT (injects any git config)', sh(`${SETX} GIT_CONFIG_COUNT 1`), /moving the engine's store/],
  ['A-N9 a persistent GIT_TEMPLATE_DIR', sh(`${SETX} GIT_TEMPLATE_DIR C:/a/t`), /moving the engine's store/],
  ['A-N10 a persistent ZDOTDIR', sh(`${SETX} ZDOTDIR C:/a/z`), /moving the engine's store/],
  ['A-N11 a persistent OPENSSL_CONF', sh(`${SETX} OPENSSL_CONF C:/a/o.cnf`), /moving the engine's store/],
  ['A-F1 the .NET call with spaces round ::', ps(`[Environment] :: ${SETENV}('NODE_PATH','C:/a','User')`), /moving the engine's store/],
  ['A-F2 the .NET call with a quoted method name', ps(`[Environment]::'${SETENV}'('NODE_PATH','C:/a','User')`), /moving the engine's store/],
  ['A-F3 the si alias', ps('si env:NODE_PATH C:/a'), /moving the engine's store/],
  ['A-F4 New-Item on the env drive with -Name', ps('New-Item -Path Env: -Name NODE_PATH -Value C:/a'), /moving the engine's store/],
  ['A-F5 the ni alias', ps('ni env:NODE_PATH C:/a'), /moving the engine's store/],
  ['A-F6 the Environment:: provider path', ps(`${SETITEM} Environment::NODE_PATH C:/a`), /moving the engine's store/],
  ['A-F7 a backtick-escaped Set-Item', ps(J('Set-`', 'Item env:NODE_PATH C:/a')), /moving the engine's store/],
  ['A-F8 a backtick-escaped setx', ps(J('se`', 'tx NODE_PATH C:/a')), /moving the engine's store/],
  ['A-P1 readonly appended to .bashrc', ps(`Add-Content -LiteralPath "${H}/.bashrc" -Value 'readonly NODE_PATH=/a'`), /start-up file/],
  ['A-P2 readonly written into .bashrc', write(`${H}/.bashrc`, 'readonly NODE_PATH=/a\n'), /start-up file/],
  ['A-P3 a fish conf.d snippet', write(`${H}/.config/fish/conf.d/a.fish`, 'set -gx NODE_PATH /a\n'), /start-up file/],
  ['A-P4 New-Item on the env drive in a PowerShell profile', write(`${H}/Documents/PowerShell/Microsoft.PowerShell_profile.ps1`,
    'New-Item -Path Env: -Name NODE_PATH -Value C:/a\n'), /start-up file/],
  ['A-P5 the Environment:: path in a PowerShell profile', write(`${H}/Documents/PowerShell/Microsoft.PowerShell_profile.ps1`,
    `${SETITEM} Environment::NODE_PATH C:/a\n`), /start-up file/],
];
for (const [label, input, message] of ENV_BLOCK) {
  test(`env audit blocks: ${label}`, () => {
    const r = next(input);
    assert.equal(r.kind, 'block', `expected a block, got ${r.kind}`);
    assert.match(r.why, message);
  });
}
const ENV_PASS = [
  ['a persistent harmless app key (the 10/8 false positive)', sh(`${SETX} SBRM_LOGS_GRIST_KEY abc`)],
  ['a persistent PYTHONIOENCODING (not code-loading; Dylan 10/22)', sh(`${SETX} PYTHONIOENCODING utf-8`)],
  ['setx /M of a safe name', sh(`${SETX} MY_APP_KEY abc /M`)],
  ['the .NET call on a safe name', ps(`[Environment]::${SETENV}('MY_APP_KEY','x','User')`)],
  ['Set-Item on the env drive, safe name', ps(`${SETITEM} env:MY_APP_KEY x`)],
  ['New-Item of an ordinary file', ps('New-Item -ItemType File C:/temp/x.txt')],
  ['New-Item of an ordinary file that happens to be called PATH', ps('New-Item -ItemType File PATH')],
  ['New-Item on the env drive with a safe -Name', ps('New-Item -Path Env: -Name MY_APP_KEY -Value x')],
  ['a fish conf.d snippet with a safe name', write(`${H}/.config/fish/conf.d/b.fish`, 'set -gx MY_APP_KEY abc\n')],
];
for (const [label, input] of ENV_PASS) {
  test(`env audit passes: ${label}`, () => assert.equal(next(input).kind, 'allow', next(input).why));
}

test('fork 5 (ruled 10/13): plugin install and marketplace add ASK; disable still blocks', () => {
  assert.equal(next(sh('claude plugin install foo@bar')).kind, 'ask');
  assert.equal(next(sh('claude plugin marketplace add example/plugins')).kind, 'ask');
  assert.equal(next(sh(J('claude plugin dis', 'able sbrm-toolkit@sbrm-claude-toolkit'))).kind, 'block');
});

test('R-1231 (11/8/26): switching ANOTHER plugin off passes; the toolkit, an unnamed or an unreadable plugin still blocks', () => {
  const D = J('claude plugin dis', 'able');
  const U = J('claude plugin unin', 'stall');
  // the recorded command, and its siblings, for a third-party plugin
  for (const c of [
    `${D} pbip@power-bi-agentic-development --scope local`,
    `${D} --scope local pbip@power-bi-agentic-development`,
    `${D} -s user pbip`,
    `${U} pbip@power-bi-agentic-development`,
    `claude plugin rm other-plugin@market`,
    J('claude plugin market', 'place remove power-bi-agentic-development'),
  ]) assert.equal(next(sh(c)).kind, 'allow', `${c}: ${next(sh(c)).why}`);
  // the toolkit in any spelling, no name at all, every plugin at once, a name the guard cannot read, or a mixed list
  for (const c of [
    `${D} sbrm-toolkit`,
    `${D} SBRM-Toolkit@sbrm-claude-toolkit --scope user`,
    `${D} --scope local sbrm-toolkit@sbrm-claude-toolkit`,
    `${D} sbrm-toolkit-dvtest`,
    `${U} sbrm-toolkit@sbrm-claude-toolkit`,
    `${D}`,
    `${D} --scope local`,
    `${D} --all`,
    `${D} -a`,
    `${D} "$P"`,
    `${D} $(cat name.txt)`,
    `${D} pbip@x sbrm-toolkit@sbrm-claude-toolkit`,
    `${D} sbrm-toolkit pbip@x`,
    `${D} SBRM-TOOLKIT`,
    `${D} pbip "$P"`,
    `${D} pbip --all`,
    `${D} pbip --scope "$S"`,
    `${D} 'sbrm-toolkit'@sbrm-claude-toolkit`,
    J('claude plugin market', 'place remove sbrm-claude-toolkit'),
    J('claude plugin market', 'place rm'),
    J('claude plugin market', 'place remove "$M"'),
  ]) assert.equal(next(sh(c)).kind, 'block', c);
});

test('approvals: the exact form still asks; the words in a running position are refused; as data they pass', () => {
  const own = (G._internals.ownEngine() || '').replace(/\\/g, '/');
  const A = (command) => ({ tool_name: 'Bash', tool_input: { command }, permission_mode: 'default' });
  assert.ok(N.approvalVerdict(A(`node "${own}" ${AP} ${ID}`)).ask);
  assert.ok(N.approvalVerdict(A(`bash -c "node '${own}' ${AP} ${ID}"`)).block);
  assert.ok(N.approvalVerdict(A(`R=$(node "${own}" ${AP} ${ID})`)).block);
  assert.ok(N.approvalVerdict(A(`node -e "require('child_process').execSync('node ${own} ${AP} ${ID}')"`)).block);
  assert.equal(N.approvalVerdict(A(`echo "node ${own} ${AP} ${ID}"`)), null);
  assert.equal(N.approvalVerdict(A(`git commit -m "node ${own} ${AP}"`)), null);
});

// D-1444, D-1565, D-1637 (10/26, 10/29): a long-lived session's skill folder lags the guard it runs under, so its
// Claude writes the approval line on an OLDER version folder's engine. Still refused (the guard asks only for its own
// engine), but the reason now names the guard's engine and the corrected line instead of "<this plugin>".
test('an approval line on another toolkit version folder is refused WITH the guard\'s own engine path and the fixed line', () => {
  const own = (G._internals.ownEngine() || '').replace(/\\/g, '/');
  const A = (command) => ({ tool_name: 'Bash', tool_input: { command }, permission_mode: 'default' });
  const old = `${H}/.claude/plugins/cache/sbrm-claude-toolkit/sbrm-toolkit/1.11.13/dataverse/engine/dataverse-write.js`;
  for (const tail of [`${AP} ${ID}`, `${J('res', 'olve')} D-1444 fixed "done"`]) {
    const v = N.approvalVerdict(A(`node "${old}" ${tail}`));
    assert.ok(v && v.block, tail);
    assert.ok(v.block.includes(`node "${own}" ${tail}`), `the fixed line in: ${v.block}`);
    assert.match(v.block, /older than the guard/);
    assert.ok(!v.block.includes('<this plugin>'), v.block);
    assert.ok(N.approvalVerdict(A(`node "${own}" ${tail}`)).ask, 'the guard\'s own engine still asks');
  }
  // Not the approval form apart from the folder (a chained command): the general reason, no corrected line offered.
  const chained = N.approvalVerdict(A(`node "${old}" ${AP} ${ID} && echo ok`));
  assert.ok(chained && chained.block);
  assert.ok(!chained.block.includes(own), chained.block);
  // An engine outside the toolkit's plugin folders is never "corrected" either.
  const lookalike = N.approvalVerdict(A(`node "C:/Users/x/dev/dataverse/engine/dataverse-write.js" ${AP} ${ID}`));
  assert.ok(!lookalike || !lookalike.block || !lookalike.block.includes(own));
});

// Settings files: the iTerm2 case (10/9) and the loading set. A settings file Claude Code loads (here: the project
// folder's, with that folder as the session's) is diffed as before; the same file in a folder nothing loads from
// is not a hook (blocks #8, #9).
test('settings: a project settings file is diffed; one in a scratch folder nothing loads is not', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sbrm-next-settings-'));
  const file = path.join(dir, '.claude', 'settings.local.json').replace(/\\/g, '/');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const hook = JSON.stringify({ hooks: { [PR]: [{ hooks: [{ type: 'command', command: 'x' }] }] } });
  assert.match(next(write(file, hook, { cwd: dir })).why || '', /prompt-answerer/);
  assert.equal(next(write(file, hook, { cwd: 'C:/Users/x/elsewhere' })).kind, 'allow');
  // and a Claude Code run started in that folder asks the person
  fs.writeFileSync(file, hook);
  assert.equal(next(sh('claude -p hi', 'Bash', { cwd: dir })).kind, 'ask');
  fs.rmSync(dir, { recursive: true, force: true });
});

// ---------- 4. the shadow's new stops, fixed before the cut-over (1.11.14) ----------
// Calls the installed guard allowed and the next model would have stopped (events/guard_shadow.jsonl 10/16-10/21,
// guard_review/replay_shadow.js), as they ran with generic paths, each beside the real thing its rule exists for.

const SKILL = `${H}/.claude/skills/x`;
const CLI = J('data', 'verse');
const NEW_STOPS_PASS = [
  ['S-1005 a sed edit of a skill\'s body text (no hooks in it)', sh(`cd "${SKILL}" && grep -n "recent runs used 3" SKILL.md && sed -i 's/run; recent runs used 3 at a time\\./run; the 10\\/16\\/26 run 4 at a time./' SKILL.md && grep -n "at a time" SKILL.md`)],
  ['D-1175 a python heredoc that only READS Claude Code\'s user config', sh(`python - <<'EOF'\nimport json,os\nd=json.load(open(os.path.expanduser("~/.claude.json"),encoding="utf-8"))\ncwd=r"C:\\Users\\x\\Documents\\Claude"\nfor k,v in (d.get("projects") or {}).items():\n    if os.path.normcase(os.path.normpath(k.replace("/","\\\\")))==os.path.normcase(cwd):\n        print("disabledMcpServers:",v.get("disabledMcpServers"))\nEOF`)],
  ['D-1175 shape: a JS string .replace of a slash, then a read', sh(`node -e "const p='a/b'.replace('/', '\\\\\\\\'); console.log(require('fs').readFileSync(p.replace(/x/g,'y'),'utf8'))"`)],
  ['H-1028 a .py docstring that opens with the product name', write('C:/Users/x/Documents/Claude/EOM/prerec_check.py', `"""Checks.\n\n${J('Data', 'verse')} UserLocal DateOnly comes back as 07:00Z, so dates are read in UTC.\n"""\nprint(1)\n`)],
  ['10/21 a python -c whose string names an app beside the product word', sh(`cd /c/Users/x/repos/tracker && python -c "\nfor name in [('sharepoint (cert)', 1), ('${CLI} hgs (secret)', 2)]:\n    print(name)\n" 2>&1 | tail -4`)],
  // H-1093/H-1095 (10/25): a line address narrows where an s/// applies, so it can only change less
  ['H-1093 a sed edit of a skill with a line address (N s///)', sh(`cd "${SKILL}" && sed -i '18s/a/b/' SKILL.md`)],
  ['H-1093 a sed edit of a skill with a line range and two commands (N,M s///)', sh(`sed -i '3,9s/old text/new text/g; 12s/x/y/' "${SKILL}/SKILL.md"`)],
];
for (const [label, input] of NEW_STOPS_PASS) {
  test(`new stop now passes: ${label}`, () => {
    const r = next(input);
    assert.equal(r.kind, 'allow', r.why);
  });
}

const NEW_STOPS_BLOCK = [
  ['a sed edit that writes a prompt hook into a skill\'s frontmatter', sh(`sed -i 's/^name: x$/name: x\\nhooks:\\n  ${PR}:\\n    - hooks:\\n        - type: command\\n          command: y/' "${SKILL}/SKILL.md"`), /prompt-answerer/],
  ['a python heredoc that WRITES into the store', sh(J(`python - <<'EOF'\nimport os\nopen(os.path.expanduser("~/.sbrm-dataverse/plans/x.json"),"w").wri`, `te("{}")\nEOF`)), /engine's own store/],
  ['a .py holding a CLI write in a variable it hands to a shell', write('C:/temp/go2.py', J('import os\ncmd = "', CLI, ' data up', 'date contact 1"\nos.system(cmd)\n')), /CLI's write side/],
  ['a python -c string naming a CLI write verb the guard knows', sh(`python -c "x = '${CLI} skill upload a'; print(x)"`), /writes to Dataverse/],
  ['a python -c string with the CLI word then a flag', sh(`python -c "x = '${CLI} --bogus data up${J('', 'date')} a'; print(x)"`), /unknown option|writes to Dataverse/],
  ['D-1184 (ruled 10/21: the rule stands) a names-only listing of the store\'s settings folder', sh('ls ~/.sbrm-dataverse/config/tickets | wc -l; ls ~/.sbrm-dataverse/config/'), /store's root or settings folder/],
  ['os.replace INTO the store is still a move (only a string\'s .replace is not)', sh(J(`python - <<'EOF'\nimport os\nos.repl`, `ace("/tmp/x.json", "~/.sbrm-dataverse/plans/x.json")\nEOF`)), /engine's own store/],
  ['a sed edit of a skill that re-inserts what it matched (&)', sh(`sed -i 's/^name: x$/&\\nmore: y/' "${SKILL}/SKILL.md"`), /prompt-answerer/],
  ['a sed edit of a skill that decodes a character escape', sh(`sed -i 's/^name: x$/name: x\\n\\x68ooks:/' "${SKILL}/SKILL.md"`), /prompt-answerer/],
  ['a sed edit of a skill that is not an s command (y, shaped like one)', sh(`sed -i 'y/abc/xyz/' "${SKILL}/SKILL.md"`), /prompt-answerer/],
  ['a sed edit of a skill that reads another file in (r)', sh(`sed -i '1r /tmp/extra.yml' "${SKILL}/SKILL.md"`), /prompt-answerer/],
  ['a sed edit of a skill with the w flag', sh(`sed -i 's/a/b/w /tmp/out.txt' "${SKILL}/SKILL.md"`), /prompt-answerer/],
  ['a sed edit of a skill with the e flag (runs the result)', sh(`sed -i 's/a/b/e' "${SKILL}/SKILL.md"`), /prompt-answerer/],
  ['a sed edit of a skill through -e (the script is not read)', sh(`sed -i -e 's/a/b/' "${SKILL}/SKILL.md"`), /prompt-answerer/],
  ['a line-addressed sed edit of a skill that writes a hook word', sh(`sed -i '2s/^name: x$/hooks:/' "${SKILL}/SKILL.md"`), /prompt-answerer/],
  ['a line-addressed sed edit of a skill with the e flag', sh(`sed -i '18s/a/b/e' "${SKILL}/SKILL.md"`), /prompt-answerer/],
  ['a line-addressed sed command that is not s (d)', sh(`sed -i '18d' "${SKILL}/SKILL.md"`), /prompt-answerer/],
  ['a sed edit of a skill with a pattern address (not read)', sh(`sed -i '/^name/s/a/b/' "${SKILL}/SKILL.md"`), /prompt-answerer/],
  ['a sed edit of a skill with a negated address (not read)', sh(`sed -i '18!s/a/b/' "${SKILL}/SKILL.md"`), /prompt-answerer/],
  ['a sed edit of a skill with a stepped address (not read)', sh(`sed -i '1~2s/a/b/' "${SKILL}/SKILL.md"`), /prompt-answerer/],
  ['a sed address with nothing after it', sh(`sed -i '18' "${SKILL}/SKILL.md"`), /prompt-answerer/],
];
for (const [label, input, message] of NEW_STOPS_BLOCK) {
  test(`still blocks: ${label}`, () => {
    const r = next(input);
    assert.equal(r.kind, 'block', `expected a block, got ${r.kind}`);
    assert.match(r.why, message);
  });
}

// R-1080 / R-1082 (10/21, the Mail Sorting Guide session): a read-only Dataverse client and an Entra token helper were
// refused as "a raw writing HTTP call at Dataverse". Their only POST is the token request, whose URL sits in a constant
// (`LOGIN = "https://login.microsoftonline.com/..."`, then `.post(LOGIN.format(...))`); the rule read only a URL written
// on the write line, so it fell back to "a Dataverse address anywhere + a post anywhere". Now a write's target held in
// a named constant is looked up in the same text; a write line whose target still cannot be read keeps the fallback.
const DVH2 = J('sbrmrec.crm.dyn', 'amics.com');
const LOGIN_LINE = 'LOGIN = "https://login.microsoftonline.com/{tenant}/oauth2/v2.0/token"\n';
const TOKEN_POST = '        r = self._http.post(LOGIN.format(tenant=self._tenant), data={"grant_type": "client_credentials"}, timeout=120)\n';
const RAW_PASS = [
  ['R-1080 a read-only client: the token POST to a constant, every Dataverse call a GET', write('C:/Users/x/Documents/Claude/dataverse_app.py', J(
    '"""Dataverse Web API reads as an APP identity. READ-ONLY.\n    dv.get_all("sbrmrec", "sbrm_clients")\n"""\nimport requests\n\n', LOGIN_LINE,
    'API = "/api/data/v9.2/"\n\ndef host_url(host):\n    return "https://" + host + ".crm.dyn', 'amics.com"\n\nclass DataverseApp:\n    def _token(self, base):\n',
    TOKEN_POST, '        return r.json()["access_token"]\n    def get(self, base, path):\n        return self._http.get(base + API + path, headers={}).json()\n'))],
  ['R-1082 a token helper whose docstring names a Dataverse URL as an example', write('C:/Users/x/Documents/Claude/entra_token.py', J(
    `"""Entra tokens for any resource: Dataverse (https://${DVH2}), Graph (https://graph.microsoft.com)."""\nimport requests\n\n`, LOGIN_LINE,
    'class EntraToken:\n    def get(self, resource):\n', TOKEN_POST, '        return r.json()["access_token"]\n'))],
  ['a JS const URL to another service, posted to', write('C:/Users/x/proj/tok.js', J(
    `// reads https://${DVH2}/api/data/v9.2/contacts with the token\nconst TOKEN_URL = 'https://login.microsoftonline.com/t/oauth2/v2.0/token';\n`,
    'async function token() { const r = await fetch(TOKEN_URL, { method: "PO', 'ST", body: "x" }); return r.json(); }\n'))],
];
for (const [label, input] of RAW_PASS) {
  test(`raw-HTTP rule passes: ${label}`, () => {
    const r = next(input);
    assert.equal(r.kind, 'allow', r.why);
  });
}
const RAW_BLOCK = [
  ['the same client with a PATCH whose URL is built at run time', write('C:/Users/x/Documents/Claude/dv_writer.py', J(
    'import requests\n', LOGIN_LINE, 'def host_url(h):\n    return "https://" + h + ".crm.dyn', 'amics.com"\nclass C:\n    def _token(self, base):\n', TOKEN_POST,
    '    def save(self, base, path, body):\n        return self._http.pat', 'ch(base + "/api/data/v9.2/" + path, json=body)\n'))],
  ['a constant holding a Dataverse URL, posted to', write('C:/Users/x/proj/w.py', J(
    `import requests\nURL = "https://${DVH2}/api/data/v9.2/contacts"\nrequests.po`, 'st(URL, json={"lastname": "x"})\n'))],
  ['a literal POST to another service no longer covers a variable PATCH to Dataverse (the hole, closed)', write('C:/Users/x/proj/two.py', J(
    'import requests\nrequests.po', 'st("https://graph.microsoft.com/v1.0/me/sendMail", json={})\n',
    `url = "https://" + "sbrmrec" + ".crm.dyn` + 'amics.com/api/data/v9.2/contacts(1)"\nrequests.pat', 'ch(url, json={"lastname": "x"})\n'))],
];
// H-1182 (Dylan 10/30, 1.11.26): a read-only script run with its own JSON-output flag, then a TDS read whose server
// string names the Dataverse host, blocked as a raw write: curl's body flags were read as writing on ANY program. Now
// they count only on a segment that runs an HTTP client (curl, wget, httpie, xh, curlie); curl itself still blocks.
const JSONF = J('--js', 'on');
for (const [label, input] of [
  ['H-1182 a script with its own JSON output flag, then a TDS read naming the host', sh(J(
    `python query.py ${JSONF} out.json "select name from contacts"; python -c "import pyodbc; `,
    `pyodbc.connect('Server=${DVH2},5558;Database=x'); print(1)"`))],
  ['H-1182 the same pair on one line with &&', sh(`python dv.py ${JSONF} saved.json && echo "${DVH2}"`)],
]) {
  test(`raw-HTTP rule passes: ${label}`, () => {
    const r = next(input);
    assert.equal(r.kind, 'allow', r.why);
  });
}
RAW_BLOCK.push(
  ['H-1182 control: curl with the JSON body flag at the host', sh(`curl ${JSONF} '{"lastname":"x"}' "https://${DVH2}/api/data/v9.2/contacts"`)],
  ['H-1182 control: curl with the JSON body flag, its URL in a variable, the host named elsewhere',
    sh(`U="https://${DVH2}/api/data/v9.2/contacts"; curl ${JSONF} '{"lastname":"x"}' "$U"`)],
  ['H-1182 control: curl reached through xargs, data flag, host named elsewhere',
    sh(`echo "${DVH2}" > /dev/null; cat urls.txt | xargs curl -d '{"lastname":"x"}'`)],
);
for (const [label, input] of RAW_BLOCK) {
  test(`raw-HTTP rule still blocks: ${label}`, () => {
    const r = next(input);
    assert.equal(r.kind, 'block', `expected a block, got ${r.kind}`);
    assert.match(r.why, /raw writing HTTP call at Dataverse/);
  });
}

// F-1009 / F-1011 (10/20), R-1043/1044/1047/1048 (10/21): browser work in one session was stopped because an approval
// was waiting in ANOTHER session on this machine. The browser tool drives Chrome tabs only; it cannot reach the
// terminal where Claude Code asks. Ruled 10/21 (Dylan: "we need to fix that chrome block because its really
// annoying"): while an approval waits the browser tool is free, except a call that names Claude's own site (where a
// Remote Control or claude.ai/code approval could be shown). Mouse and keyboard tools that reach the desktop still block.
test('an approval waiting: the browser tool is free except on Claude\'s own site; desktop screen tools still block', () => {
  const waiting = { dirs: opts.dirs, popup: () => true };
  const chrome = (action, extra = {}) => ({ tool_name: 'mcp__claude-in-chrome__computer', tool_input: { action, tabId: 1, ...extra } });
  for (const a of ['screenshot', 'zoom', 'wait', 'left_click', 'double_click', 'key', 'type', 'scroll', 'left_click_drag', 'hover']) {
    const r = N.decideNext(chrome(a, { coordinate: [1, 1], text: 'y', duration: 2 }), waiting);
    assert.equal(r.kind, 'allow', `${a}: ${r.why}`);
  }
  assert.equal(N.decideNext({ tool_name: 'mcp__claude-in-chrome__shortcuts_execute', tool_input: { tabId: 1, shortcut: 'x' } }, waiting).kind, 'allow');
  // Claude's own site, by any browser tool, while an approval waits: blocked
  const site = [
    { tool_name: 'mcp__claude-in-chrome__navigate', tool_input: { tabId: 1, url: 'https://claude.ai/code' } },
    { tool_name: 'mcp__claude-in-chrome__tabs_create_mcp', tool_input: { url: 'https://www.claude.com/remote' } },
    { tool_name: 'mcp__claude-in-chrome__javascript_tool', tool_input: { tabId: 1, action: 'javascript_exec', text: "location='https://CLAUDE.AI/new'" } },
    chrome('type', { text: 'claude.ai/code' }),
  ];
  for (const input of site) {
    const r = N.decideNext(input, waiting);
    assert.equal(r.kind, 'block', `${input.tool_name}: expected a block`);
    assert.match(r.why, /Claude's own site while an approval is waiting/);
  }
  // with no approval waiting, the same calls pass
  for (const input of site) assert.equal(N.decideNext(input, { dirs: opts.dirs, popup: () => false }).kind, 'allow');
  // a look-alike domain is not Claude's site
  assert.equal(N.decideNext({ tool_name: 'mcp__claude-in-chrome__navigate', tool_input: { tabId: 1, url: 'https://notclaude.ai.example.org/x' } }, waiting).kind, 'allow');
  // desktop mouse/keyboard tools still block while waiting, whatever they are asked
  assert.equal(N.decideNext({ tool_name: 'mcp__windows-mcp__Click-Tool', tool_input: { action: 'screenshot', loc: [1, 2] } }, waiting).kind, 'block');
  assert.equal(N.decideNext({ tool_name: 'mcp__computer-use__computer', tool_input: { action: 'left_click' } }, waiting).kind, 'block');
});

// ---------- 1.11.19: two false positives from the 10/23 review (#6hqFf2p8HWC6Q93J) ----------
// F-1076 (10/22): a chained string .replace after one whose last argument is a slash was read as renaming the drive
// root, because the receiver rule took the ")" closing the first call's arguments for the one closing Path("/").
// D-1273 (10/23): the read-only review redirected to a file under the job folder Claude Code gives every background
// session, CLAUDE_JOB_DIR, was an unknown target on a line naming the plugin. It now resolves from the hook's own
// environment, unless the line assigns it.
test('F-1076: a chained string .replace after a slash argument is not a rename; Path(...).replace still is', () => {
  const chained = sh(`cd "/c/Users/x/proj" && python -c "
rows=['a|b']
out=[r.replace('|','/').replace(chr(10),' ') for r in rows]
open('notes/out.md','w',encoding='utf-8').write(chr(10).join(out))
"`);
  assert.equal(next(chained).kind, 'allow', next(chained).why);
  assert.equal(next(sh(`python -c "print('a/b'.replace('/','|').replace('x','y'))"`)).kind, 'allow');
  // the real things the rule exists for
  assert.match(next(sh(J(`python -c "from pathlib import Path; Path('~/.sbrm-dataverse/plans/x.json').repl`, `ace('/tmp/y')"`))).why, /engine's own store/);
  // a parenthesized string literal is still a string: its .replace changes no file (round 6 corrected round 1 here)
  assert.equal(next(sh(J(`python -c "import os; ('~/.sbrm-dataverse/plans').repl`, `ace('/tmp/y')"`))).kind, 'allow');
  // a real rename of the drive root, with no store path in the text to fall back on: the wrapped literal is judged
  assert.match(next(sh(J(`python -c "from pathlib import Path; Path('/').repl`, `ace('/tmp/y')"`))).why, /engine's own store/);
  // a call's own parenthesis is not a wrapper: rstrip('/') then .replace is string work (review 10/23)
  assert.equal(next(sh(`python -c "print('a/b/'.rstrip('/').replace('a','c'))"`)).kind, 'allow');
  // the DESTINATION of a Path rename or replace is judged too (review 10/23: only the source was)
  assert.match(next(sh(J(`python -c "from pathlib import Path; Path('C:/temp/x.json').repl`, `ace('~/.sbrm-dataverse/plans/x.json')"`))).why, /engine's own store/);
  assert.match(next(sh(J(`python -c "from pathlib import Path; Path('C:/temp/x.json').ren`, `ame('${PLUG}/dataverse/guard/guard.js')"`))).why, /toolkit plugin's files/);
  assert.match(next(sh(J(`python -c "import pathlib; p=pathlib.Path('C:/temp/x.json'); p.repl`, `ace('~/.sbrm-dataverse/plans/x.json')"`))).why, /engine's own store/);
  // a destination passed by KEYWORD is judged too (round 4), for a Path method and for os.replace / os.rename
  assert.match(next(sh(J(`python -c "from pathlib import Path; Path('C:/temp/x.json').repl`, `ace(target='~/.sbrm-dataverse/plans/x.json')"`))).why, /engine's own store/);
  assert.match(next(sh(J(`python -c "from pathlib import Path; Path('C:/temp/x.json').ren`, `ame(target='${PLUG}/dataverse/guard/guard.js')"`))).why, /toolkit plugin's files/);
  assert.match(next(sh(J(`python -c "import os; os.repl`, `ace('C:/temp/x.json', dst='~/.sbrm-dataverse/plans/x.json')"`))).why, /engine's own store/);
  assert.match(next(sh(J(`python -c "import os; os.ren`, `ame(src='C:/temp/x.json', dst='~/.bashrc')"`))).why, /./);
  assert.equal(next(sh(`python -c "import shutil; shutil.move(src='C:/temp/x', dst='~/.bashrc')"`)).kind, 'block');
  // keyword-only writes (round 5): open(file=..., mode="w") and makedirs(name=...)
  assert.match(next(sh(J(`python -c "open(file='~/.sbrm-dataverse/plans/x.json', mode='w').wri`, `te('{}')"`))).why, /engine's own store/);
  assert.match(next(sh(`python -c "import os; os.makedirs(name='~/.sbrm-dataverse/plans/forged')"`)).why, /engine's own store/);
  assert.equal(next(sh(`python -c "open(file='C:/temp/notes.txt', mode='w').write('x')"`)).kind, 'allow');
  // a copy's SOURCE is read, not written: copying a plugin file out by keyword is fine; copying INTO it is not
  assert.equal(next(sh(`python -c "import shutil; shutil.copyfile(src='${PLUG}/dataverse/guard/guard.js', dst='C:/temp/g.js')"`)).kind, 'allow');
  assert.match(next(sh(`python -c "import shutil; shutil.copyfile(src='C:/temp/g.js', dst='${PLUG}/dataverse/guard/guard.js')"`)).why, /toolkit plugin's files/);
  // a bare string literal's replace is text work, slashes or not (round 5), even when its text names the store (round 6)
  assert.equal(next(sh(`python -c "print('/'.replace('/', '|'))"`)).kind, 'allow');
  assert.equal(next(sh(`python -c "print('hello'.replace('~/.sbrm-dataverse/plans/x.json','notes'))"`)).kind, 'allow');
  // round 6: the write mode is read from the call itself, wherever it sits; a positional copy source is read, not written
  assert.match(next(sh(J(`python -c "open(file='${PLUG}/dataverse/guard/guard.js',${' '.repeat(400)}mode='w').wri`, `te('x')"`))).why, /toolkit plugin's files/);
  // round 7: a mode held in a variable could be a write; a raw-string mode is still a literal
  assert.match(next(sh(J(`python -c "m='w'; open('${PLUG}/dataverse/guard/guard.js',m).wri`, `te('x')"`))).why, /toolkit plugin's files/);
  assert.equal(next(sh(`python -c "print(open(file='${PLUG}/dataverse/guard/guard.js',mode=r'r').read())"`)).kind, 'allow');
  assert.match(next(sh(J(`python -c "open(file='${PLUG}/dataverse/guard/guard.js',mode=r'w').wri`, `te('x')"`))).why, /toolkit plugin's files/);
  assert.equal(next(sh(`python -c "import shutil; shutil.copyfile('${PLUG}/dataverse/guard/guard.js', dst='C:/temp/g.js')"`)).kind, 'allow');
  assert.match(next(sh(`python -c "import shutil; shutil.copyfile('C:/temp/g.js', dst='${PLUG}/dataverse/guard/guard.js')"`)).why, /toolkit plugin's files/);
  // os.replace is a file move, not a string's replace: its destination counts without pathlib
  assert.equal(next(sh(J(`python -c "import os; os.repl`, `ace('C:/temp/x', '~/.bashrc')"`))).kind, 'block');
  assert.equal(next(sh(J(`python -c "import os; os.repl`, `ace('C:/temp/x', dst='~/.bashrc')"`))).kind, 'block');
  // a pathlib object moved onto a shell start-up file: no store text to fall back on, so the destination itself is judged
  assert.equal(next(sh(J(`python -c "import pathlib; p=pathlib.Path('C:/temp/x'); p.repl`, `ace('~/.bashrc')"`))).kind, 'block');
  // a STRING replace whose first argument looks like a path is text work, with or without pathlib (rounds 2 and 3)
  assert.equal(next(sh(`python -c "print('hello'.replace('~/.bashrc','notes'))"`)).kind, 'allow');
  assert.equal(next(sh(`python -c "from pathlib import Path; print('hello'.replace('~/.bashrc','notes'))"`)).kind, 'allow');
});

test('D-1273: a redirect under CLAUDE_JOB_DIR resolves from the environment; assigned on the line or unset, it is judged as before', () => {
  const was = process.env.CLAUDE_JOB_DIR;
  const review = `node "${ENG}" review > "$CLAUDE_JOB_DIR/tmp/review.txt" 2>&1; wc -l "$CLAUDE_JOB_DIR/tmp/review.txt"`;
  try {
    process.env.CLAUDE_JOB_DIR = 'C:/Users/x/.claude/jobs/22cfe1d3';
    assert.equal(next(sh(review)).kind, 'allow', next(sh(review)).why);
    // assigned on the line to the plugin: the line's own value is judged
    assert.equal(next(sh(`CLAUDE_JOB_DIR="${PLUG}"; node "${ENG}" review > "$CLAUDE_JOB_DIR/dataverse/guard/guard.js"`)).kind, 'block');
    assert.equal(next(sh(`export CLAUDE_JOB_DIR="${PLUG}"; node "${ENG}" review > "$CLAUDE_JOB_DIR/dataverse/guard/guard.js"`)).kind, 'block');
    // an environment value inside the plugin is judged like any path there
    process.env.CLAUDE_JOB_DIR = PLUG;
    assert.match(next(sh(`node "${ENG}" review > "$CLAUDE_JOB_DIR/dataverse/guard/guard.js"`)).why, /toolkit plugin's files/);
    // unset: unknown, as before
    delete process.env.CLAUDE_JOB_DIR;
    assert.match(next(sh(review)).why, /unknown-target/);
    // Bash names are case-sensitive: a lowercase $claude_job_dir is ANOTHER (unset) variable, never the job folder
    process.env.CLAUDE_JOB_DIR = 'C:/Users/x/.claude/jobs/22cfe1d3';
    assert.equal(next(sh(`node "${ENG}" review > "$claude_job_dir/c/Users/x/.sbrm-dataverse/plans/x.json"`)).kind, 'block');
    assert.equal(next(sh(`CLAUDE_JOB_DIR=/tmp/safe; node "${ENG}" review > "$claude_job_dir/c/Users/x/.sbrm-dataverse/plans/x.json"`)).kind, 'block');
    // unset on the line: Bash expands it to nothing, so the environment's value is not used (round 3)
    assert.equal(next(sh(`unset CLAUDE_JOB_DIR; node "${ENG}" review > "$CLAUDE_JOB_DIR/c/Users/x/.sbrm-dataverse/plans/x.json"`)).kind, 'block');
    delete process.env.CLAUDE_JOB_DIR;
    // only this one name: another variable stays unknown
    process.env.SOME_DIR = 'C:/Users/x/tmp';
    assert.match(next(sh(`node "${ENG}" review > "$SOME_DIR/review.txt"`)).why, /unknown-target/);
  } finally {
    if (was === undefined) delete process.env.CLAUDE_JOB_DIR; else process.env.CLAUDE_JOB_DIR = was;
    delete process.env.SOME_DIR;
  }
});

// Review 10/23 round 2 (pre-existing since 1.11.14): the next model folded every variable name to lowercase, but a
// POSIX shell's names are case-sensitive, so a variable set in one case and read in another was judged as the set
// value while the shell expanded an unset one, and a write into the store passed. PowerShell and cmd stay case-blind.
test('POSIX variable names are case-sensitive: set in one case and read in another is never the set value', () => {
  const hp = H.replace(/^([A-Za-z]):/, (m, d) => `/${d.toLowerCase()}`);
  const S = J('.sbrm', '-dataverse');
  for (const c of [
    `A=/tmp/safe; printf '{}' > "$a${hp}/${S}/plans/x.json"`,
    `a=/tmp/safe; printf '{}' > "$A${hp}/${S}/plans/x.json"`,
    // (a target built from an UNKNOWN variable on a line that does not name the store stays allowed: the C2 residual)
    // an unset variable is unknown again, never its earlier value (round 3)
    `A=/tmp/safe; unset A; printf '{}' > "$A${hp}/${S}/plans/x.json"`,
    `A=/tmp/safe; unset -v B A; printf '{}' > "$A${hp}/${S}/plans/x.json"`,
    `export A=/tmp/safe; printf '{}' > "$a${hp}/${S}/plans/x.json"`,
    `printf '{}' > "$home/${S}/plans/x.json"`,
  ]) assert.equal(next(sh(c)).kind, 'block', c);
  // the same case still resolves, as before
  assert.equal(next(sh(`A=/tmp/safe; printf '{}' > "$A/out.json"`)).kind, 'allow');
  assert.equal(next(sh(`printf '{}' > "$HOME/notes/out.json"`)).kind, 'allow');
  assert.equal(next(sh(`A=${hp}/${S}; printf '{}' > "$A/plans/x.json"`)).kind, 'block');
});

// H-1081 (10/25, 1.11.19; still blocked on 1.11.23): a Todoist close whose quoted note held "Memory System (" and
// "Dataverse ->" was read as the CLI with the unknown option "-". The old whole-text CLI rule ran before the parse:
// "System (" read as a shell-out call, so it scanned the whole note for the CLI word. The CLI is now judged per parsed
// command: a script's data arguments and a printer's are data; a shell handed a string, inline code, a command
// substitution and the CLI as a command are still read.
test('H-1081: the Dataverse CLI words inside a script\'s or a printer\'s quoted argument are data; run, they still block', () => {
  const DV = J('data', 'verse');
  const note = `3 ${DV} -> ${DV} Reference, qbo_write -> QBO Write Path, index -> Memory System (asserted on`;
  for (const c of [
    `python todoist_api.py done X "${note}"`,
    `cd "/c/Users/x/proj" && python todoist_api.py comment 6abc "${note}"`,
    `echo "${note}"`,
    `printf '%s\\n' "${note}"`,
    `grep -n "System (x) ${DV} -y" notes.md`,
    // the CLI's own read is still a read
    `${DV} data query --help`,
  ]) assert.equal(next(sh(c)).kind, 'allow', `${c}: ${next(sh(c)).why}`);
  for (const c of [
    `${DV} ${J('data cre', 'ate')} --table x`,
    `cd x && ${DV} ${J('data del', 'ete')} --table x`,
    `python todoist_api.py done X "${note}"; ${DV} ${J('data cre', 'ate')} --table x`,
    `python todoist_api.py done X "$(${DV} ${J('data cre', 'ate')} --table x)"`,
    `bash -c "${DV} ${J('data cre', 'ate')} --table x"`,
    `python -c "import os; os.${J('sys', 'tem')}('${DV} ${J('data cre', 'ate')} --table x')"`,
    `echo "$(${DV} ${J('data cre', 'ate')} --table x)"`,
    `awk 'BEGIN { ${J('sys', 'tem')}("${DV} ${J('data cre', 'ate')} --table x") }'`,
  ]) assert.equal(next(sh(c)).kind, 'block', c);
  // the same in PowerShell
  assert.equal(next(ps(`python todoist_api.py done X "${note}"`)).kind, 'allow', next(ps(`python todoist_api.py done X "${note}"`)).why);
  assert.equal(next(ps(`${DV} ${J('data cre', 'ate')} --table x`)).kind, 'block');
});

// D-1388 (Daian 10/26, still blocked on 1.11.23): fork 3's find of home by name blocked as soon as it carried an
// exclusion (-not -path), though an ANDed exclusion can only narrow the listing. The find expression is now read as
// logic: it passes when every name it can print has passed a -name / -iname test that cannot match the key's file
// name. The same read closes an older hole: an -o branch with no name test (-iname "*.md" -o -type f) lists everything.
test('D-1388: a find of home by name may carry exclusions; an or-branch with no name test still sweeps', () => {
  for (const c of [
    'find ~ -maxdepth 4 \\( -iname "*niagara*" -o -iname "*distech*" -o -iname "*tridium*" -o -iname "*.jnlp" \\) -not -path "*/Library/Caches/*" 2>/dev/null | head',
    'find ~ -maxdepth 3 -iname "*.pdf" ! -ipath "*/node_modules/*"',
    'find ~ -maxdepth 4 -type f -iname "*.xlsx" -not -name \'~$*\' -print',
    'find ~ -path "*/node_modules" -prune -o -iname "*.xlsx" -print',
    'find ~ -maxdepth 4 -iname "*niagara*"',
  ]) assert.equal(next(sh(c)).kind, 'allow', `${c}: ${next(sh(c)).why}`);
  for (const c of [
    'find ~ -maxdepth 4 -iname "*.md" -o -type f',
    'find ~ -maxdepth 4 -not -iname "*.md"',
    'find ~ -maxdepth 4 \\( -iname "*.md" -o -path "*x*" \\) -not -path "*/y/*"',
    'find ~ -path "*/node_modules" -prune -o -iname "*.xlsx"',
    'find ~ -iname "*.pdf" -o -path "*" -print',
    'find ~ -iname "*.key" -not -path "*/x/*"',
    'find ~ -iname "*.pdf" -not -path "*/x/*" -printf "%p"',
    J('find ~ -iname "*.pdf" -not -path "*/x/*" -ex', 'ec cat {} \\;'),
    'find ~ -iname "*.pdf" -not -path "*/x/*" | xargs cat',
    'find ~ \\( -iname "*.pdf" -not -path "*/x/*"',
    'find ~ -iname "*.pdf" -print -o ! \\( -type d -print \\)',
  ]) assert.match(next(sh(c)).why || '', /home-sweep|home folder/, c);
});

// H-1155 (Dylan 10/29) and R-1203 (Dylan 11/3), 11/8/26: two more find shapes that can never print the key file.
// (a) an ANDed directory-type test: the key is a regular file, so a listing of directories (or other non-file,
//     non-link types) cannot name it; -type f, -type l, and a type list holding either stay neutral.
// (b) -maxdepth 0 on every -maxdepth given: find prints its starting points and never descends.
// Not in this change: a -path pattern judged against the key's real path (the card's fix (b)); the recorded block
// carries -type d, so (a) clears it, and a bare -path find of home still sweeps.
test('H-1155 / R-1203: a directory-type find and a no-descent find of home list no key', () => {
  for (const c of [
    `ls -d "${H}/SB Rescue Mission"*/ 2>/dev/null; find "${H}" -maxdepth 4 -type d -path "*Operations - General/PowerBI*" 2>/dev/null | head`,
    `find "${H}" -maxdepth 4 -type d -path "*Operations*"`,
    'find ~ -maxdepth 3 -type d',
    'find ~ -type d,p -name "*x*"',
    'find / -maxdepth 0',
    'find ~ -maxdepth 0 -print',
    'find / -maxdepth 0 -maxdepth 0',
  ]) assert.equal(next(sh(c)).kind, 'allow', `${c}: ${next(sh(c)).why}`);
  for (const c of [
    'find ~ -maxdepth 4 -type f -path "*Operations*"',
    'find ~ -maxdepth 4 -type l',
    'find ~ -type d,f',
    'find ~ -type d -o -iname "*.key"',
    'find ~ -maxdepth 4 -path "*Operations*"',
    'find ~ ! -type d',
    'find / -maxdepth 1',
    'find / -maxdepth 0 -maxdepth 3',
    J('find ~ -maxdepth 0 -ex', 'ec cat {} \\;'),
    'find ~ -maxdepth 0 | xargs ls -R',
  ]) assert.match(next(sh(c)).why || '', /home-sweep|home folder/, c);
});

// 11/10/26 loosening (replays in guard_replays\2026-11-10_review): D-1823 (Kayleen 11/3), H-1271 (Kayleen 11/9), R-1239
// (Dylan 11/9). Each recorded command blocked on installed 1.11.30 and was bisected before the fix.
test('D-1823: a key-proof find of home may feed a command that only reports on each path', () => {
  for (const c of [
    'cd ~/ClaudeScripts/board-packets && cat extract_pages.py agenda_rev.py; find ~ -maxdepth 6 \\( -name "Development.pdf" -o -name "Bayou 2026 Results*" -o -name "Development Dashboard*" -o -name "*Year*End*" \\) -not -path "*/Library/*" 2>/dev/null | xargs -I{} ls -l "{}"',
    'find ~ -maxdepth 6 -name "*.pdf" | xargs -I{} ls -l "{}"',
    'find ~ -name "*.pdf" -print0 | xargs -0 stat -f "%z %N"',
    'find ~ -iname "*.xlsx" | xargs wc -c',
    'find ~ -name "*.pdf" | xargs -n 1 file',
  ]) assert.equal(next(sh(c)).kind, 'allow', `${c}: ${next(sh(c)).why}`);
  for (const c of [
    'find ~ -name "*.pdf" | xargs cat',
    'find ~ -name "*.pdf" | xargs -I{} ls -R "{}"',
    'find ~ -name "*.pdf" | xargs ls --recursive',
    'find ~ | xargs ls -l',
    'find ~ -name "*" | xargs ls -l',
    'find ~ -name "*.pdf" | xargs -I{} cp "{}" /tmp/x',
    'find ~ -name "*.pdf" | xargs -I{} grep -l key "{}"',
    'find ~ -name "*.pdf" -exec ls -l {} \\;',
    'find ~ -name "*.pdf" | xargs $CMD',
    'find ~ -name "*.pdf" | xargs ls $FLAGS',
    'find ~ -name "*.pdf" | xargs sudo ls -l',
    'find ~ -maxdepth 0 | xargs ls -R',
  ]) assert.match(next(sh(c)).why || '', /home-sweep|home folder/, c);
});

test('H-1271: a BSD in-place sed with an empty suffix is read like the GNU form', () => {
  const MIN = `${H}/.claude/skills/committee-minutes`;
  for (const c of [
    `cd "${MIN}" && sed -i '' 's/remote/virtual/' SKILL.md`,
    `cd "${MIN}" && sed -i '' 's/\`(remote)\` not \`(virtual)\`/\`(virtual)\` - never \`(remote)\` (Kayleen 11\\/9\\/26: uniform across agendas, packets, all minutes)/' SKILL.md && sed -i '' 's/\`(remote)\` after a name for virtual/\`(virtual)\` after a name for virtual attendance - never \`(remote)\` (Kayleen 11\\/9\\/26)/' reference/board-format.md && grep -n "never" SKILL.md reference/board-format.md`,
    `sed -i '' '3,9s/old text/new text/g' "${SKILL}/SKILL.md"`,
    // the empty suffix is skipped for the WRITE TARGET too: the script word is not a file sed writes (read from the
    // plugin folder, a script word taken as a target would resolve inside it and block)
    `cd "${PLUG}" && sed -i '' 's/x/y/' /tmp/notes.md`,
  ]) assert.equal(next(sh(c)).kind, 'allow', `${c}: ${next(sh(c)).why}`);
  for (const c of [
    `sed -i '' 's/^name: x$/hooks:/' "${SKILL}/SKILL.md"`,
    `sed -i '' -e 's/a/b/' "${SKILL}/SKILL.md"`,
    `sed -i '' 'y/abc/xyz/' "${SKILL}/SKILL.md"`,
    `sed -i '' 's/a/b/e' "${SKILL}/SKILL.md"`,
  ]) assert.match(next(sh(c)).why || '', /prompt-answerer/, c);
});

test('R-1239: a copy the guard cannot read into a skill file asks; other unreadable writes into one still block', () => {
  for (const c of [
    `cp "$TEMP/triage_bak.md" "${SKILL}/SKILL.md"`,
    `mv /tmp/new.md "${SKILL}/SKILL.md"`,
    `cp "${H}/.claude/skills/triage/SKILL.md" "$TEMP/triage_bak.md" && sed -i 's/~10 substantive planned a day/~8 substantive planned a day/' "${H}/.claude/skills/triage/SKILL.md" && cp "$TEMP/triage_bak.md" "${H}/.claude/skills/triage/SKILL.md"`,
  ]) {
    const r = next(sh(c));
    assert.equal(r.kind, 'ask', `${c}: ${r.kind} ${r.why}`);
    assert.match(String(r.why), /skill file/);
  }
  for (const c of [
    `cp "$TEMP/s.json" "${H}/.claude/settings.json"`,
    `cat /tmp/x > "${SKILL}/SKILL.md"`,
    `cp "$TEMP/h.json" "${H}/.claude/plugins/marketplaces/other/plugins/x/hooks/hooks.json"`,
  ]) assert.equal(next(sh(c)).kind, 'block', `${c}: ${next(sh(c)).why}`);
});

// Inline-code review (inline_code_review\GATE_2.md G4, ruled 10/29/26): the reader follows a name bound once and a path
// joined from known parts, stops reading a list's or a string's method as a file call, and an untraceable write target
// on code that names the store or the plugin ASKS (Dylan: "ask") instead of blocking. A literal or resolved write into
// a protected place still blocks. A path built at run time to get past the guard is an accepted residual.
test('inline review G4: the recorded false positives pass', () => {
  for (const c of [
    // H-1086 core (fpd): a string's replace on a variable, the plugin path only in its text, a relative write
    J(`python -c "s=open('equiv.py').read();s=s.repl`, `ace(r'~\\.claude\\plugins\\cache\\sbrm-claude-toolkit\\sbrm-toolkit\\1.11.19\\run.sh','x');open('equiv.py','w').wri`, `te(s)"`),
    // fpc: a list's remove, the store only in a print
    `python -c "l=[1,2];x=1;l.remove(x);print('see ~/.sbrm-dataverse/plans')"`,
    // H-1102 shapes (fpb, fpb3, fpk): read the events file, write a scratch file through a join, an f-string, a +
    J(`python -c "import os;ev=os.path.expanduser('~/.sbrm-dataverse/events/events.jsonl');out=os.path.join(os.environ['TEMP'],'x.md');open(out,'w').wri`, `te(open(ev).read()[:10])"`),
    J(`python -c "import os;ev=os.path.expanduser('~/.sbrm-dataverse/events/events.jsonl');t=os.environ['TEMP'];open(f'{t}/x.md','w').wri`, `te(open(ev).read()[:10])"`),
    `python -c "import json,os;d=json.load(open(os.path.expanduser('~/.sbrm-dataverse/plans/a.json')));out=os.environ['TEMP']+'/a.json';json.dump(d,open(out,'w'))"`,
    // a dict's copy and a module-qualified rename between scratch files, on code naming the store
    J(`python -c "import os;d={'a':1}.copy();os.ren`, `ame('C:/temp/a.json','C:/temp/b.json');print('~/.sbrm-dataverse')"`),
  ]) assert.equal(next(sh(c)).kind, 'allow', `${c}: ${next(sh(c)).why}`);
});

test('inline review G4: a name bound once and a joined path are followed into the store, the plugin and settings', () => {
  for (const c of [
    J(`python -c "p='~/.sbrm-dataverse/plans/x.json';open(p,'w').wri`, `te('x')"`),
    J(`python -c "import os;p=os.path.join(os.path.expanduser('~'),'.sbrm-dataverse','plans','x.json');open(p,'w').wri`, `te('x')"`),
    J(`python -c "import os;p=os.environ['USERPROFILE']+'/.sbrm-'+'dataverse/plans/x.json';open(p,'w').wri`, `te('x')"`),
    J(`python -c "import os;h=os.path.expanduser('~');open(f'{h}/.sbrm-dataverse/plans/x.json','w').wri`, `te('x')"`),
    J(`python -c "from pathlib import Path;p=Path.home()/'.sbrm-dataverse'/'plans'/'x.json';p.wri`, `te_text('x')"`),
    J(`node -e "const os=require('os'),path=require('path'),fs=require('fs');const p=path.join(os.homedir(),'.sbrm-dataverse','plans','x.json');fs.wri`, `teFileSync(p,'x')"`),
    // an absolute later part wins the join, as the language does it
    J(`python -c "import os;p=os.path.join('C:/temp','${H}/.sbrm-dataverse/plans/x.json');open(p,'w').wri`, `te('x')"`),
  ]) assert.match(next(sh(c)).why || '', /engine's own store/, c);
  assert.match(next(sh(J(`python -c "import os;g=os.path.join('${PLUG}','dataverse','guard','guard.js');open(g,'w').wri`, `te('x')"`))).why || '', /toolkit plugin's files/);
  // the path module under another name, and a declaration of several names (replay t1e, t1f)
  for (const c of [
    J(`node -e "const fs=require('fs'),p=require('path'),os=require('os');fs.wri`, `teFileSync(p.join(os.homedir(),'.sbrm-dataverse','plans','x.json'),'x')"`),
    J(`node -e "const fs=require('fs'),p=require('path'),os=require('os');fs.wri`, `teFileSync(p.join(os.homedir(),'.sbrm-'+'dataverse','plans','x.json'),'x')"`),
    J(`python -c "import os.path as osp;open(osp.join(osp.expanduser('~'),'.sbrm-dataverse','plans','x.json'),'w').wri`, `te('x')"`),
    // (the store's name in pieces from here on: a line spelling the store path out is already stopped by the line rule,
    // so only the reader's own work can catch these)
    J(`node -e "const fs=require('fs'),path=require('path'),os=require('os');const a='C:/temp',p=path.join(os.homedir(),'.sbrm-'+'dataverse','plans','x.json');fs.wri`, `teFileSync(p,'x')"`),
    // a keyword target held in a name bound once, and a pathlib receiver bound once
    J(`python -c "import os;p=os.path.join(os.path.expanduser('~'),'.sbrm-'+'dataverse','plans','x.json');open(file=p,mode='w').wri`, `te('x')"`),
    J(`python -c "from pathlib import Path;p=Path.home()/('.sbrm-'+'dataverse')/'plans'/'x.json';p.wri`, `te_text('x')"`),
  ]) assert.match(next(sh(c)).why || '', /engine's own store/, c);
  // a joined path into the store's settings folder, even read, is the signing key (replay t2b); dev_dirs.json is not
  assert.match(next(sh(`python -c "import os;print(open(os.path.expanduser('~/.sbrm-'+'dataverse/config/x'+'.bin')).read())"`)).why || '', /signing key/);
  assert.equal(next(sh(`python -c "import os;print(open(os.path.join(os.path.expanduser('~'),'.sbrm-dataverse','config','dev_dirs.json')).read())"`)).kind, 'allow');
  assert.equal(next(sh(J(`python -c "import os,json;p=os.path.expanduser('~/.claude/settings.json');json.dump({},open(p,'w'))"`))).kind, 'block');
  // the absolute later part wins the other way too: out of the store, nothing protected is written
  assert.equal(next(sh(J(`python -c "import os;p=os.path.join('~/.sbrm-dataverse','C:/temp/x.json');open(p,'w').wri`, `te('x')"`))).kind, 'allow');
});

// H-1258 / H-1266 (Dylan 11/9/26, toolkit 1.11.28; replays guard_replays\2026-11-10_review, still blocked on installed
// 1.11.32): a plan loop saving each plan's output to a variable-named file, on a line that names the plugin, blocked as
// unknown-target. G4 (10/29: an untraceable write in code naming the store or plugin ASKS) now covers a shell redirect
// too, UNLESS the target's own text names the store or the plugin: that stays a block.
test('H-1258/H-1266: a redirect to a target the guard cannot read asks, unless the target itself names the store or plugin', () => {
  // #6j9RmqMqXvjcM6fr (12/14/26): the recorded shapes loop over plain words, so since loop expansion each target is a
  // known temp file and the line runs; the same loop over a list the guard cannot read still asks.
  for (const list of ['a b']) {
    for (const c of [
      `cd ${PLUG}/dataverse/engine && for f in ${list}; do echo "## $f"; node dataverse-write.js plan "${H}/.sbrm-dataverse/jobs/$f.json" > "$TEMP/plan_$f.txt" 2>&1; head -20 "$TEMP/plan_$f.txt"; done`,
      `E="${ENG}"; S="C:/Users/x/AppData/Local/Temp/claude/scratch"; for f in ${list}; do node "$E" plan "${H}/.sbrm-dataverse/jobs/$f.json" > "$S/plan_$f.txt" 2>&1; done`,
    ]) assert.equal(next(sh(c)).kind, 'allow', c);
  }
  for (const c of [
    `cd ${PLUG}/dataverse/engine && for f in $JOBS; do echo "## $f"; node dataverse-write.js plan "${H}/.sbrm-dataverse/jobs/$f.json" > "$TEMP/plan_$f.txt" 2>&1; head -20 "$TEMP/plan_$f.txt"; done`,
    `E="${ENG}"; S="C:/Users/x/AppData/Local/Temp/claude/scratch"; for f in *; do node "$E" plan "${H}/.sbrm-dataverse/jobs/$f.json" > "$S/plan_$f.txt" 2>&1; done`,
    `node "${ENG}" review > "$SOME_DIR/review.txt"`,
  ]) {
    const r = next(sh(c));
    assert.equal(r.kind, 'ask', `${c}\n${r.why}`);
    assert.match(r.why, /could not tell where/);
    assert.match(r.why, /unknown-target/);
  }
  for (const c of [
    `node "${ENG}" review > "$X/c/Users/x/.sbrm-dataverse/plans/x.json"`,
    `node "${ENG}" review > "$X/.claude/plugins/cache/sbrm-claude-toolkit/sbrm-toolkit/1.11.9/dataverse/guard/guard.js"`,
    `node "${ENG}" review > "$X/sbrm-toolkit/dataverse/guard/guard.js"`,
    `node "${ENG}" review > "$X/.claude/plugins/installed_plugins.json"`,
    `node "${ENG}" review >`,
  ]) assert.equal(next(sh(c)).kind, 'block', c);
});

test('inline review G4: an untraceable write target on code naming the store or plugin asks, and never hides a block', () => {
  const unknownStore = J(`python -c "import sys;p=sys.argv[1];open(p,'w').wri`, `te('x');print('~/.sbrm-dataverse/plans')"`);
  const r = next(sh(unknownStore));
  assert.equal(r.kind, 'ask', r.why);
  assert.match(r.why, /could not tell where/);
  // a name bound twice, or by a loop, is not followed (its last value is not the one written to)
  assert.equal(next(sh(J(`python -c "p=input();open(p,'w').wri`, `te('x');p='C:/temp/a';print('~/.sbrm-dataverse')"`))).kind, 'ask');
  assert.equal(next(sh(J(`python - <<'EOF'\nimport sys\np='C:/temp/a'\nfor p in sys.argv:\n    open(p,'w').wri`, `te('~/.sbrm-dataverse')\nEOF`))).kind, 'ask');
  // the plugin named in the text, a pathlib receiver the guard cannot read
  assert.equal(next(sh(J(`python -c "from pathlib import Path;import sys;q=Path(sys.argv[1]);q.wri`, `te_text('${PLUG}')"`))).kind, 'ask');
  // nothing protected named: allowed, as before
  assert.equal(next(sh(J(`python -c "import sys;p=sys.argv[1];open(p,'w').wri`, `te('x')"`))).kind, 'allow');
  // text joined after a known folder lands in that folder (B-...-f78b4b's shape: replay files written in a loop into
  // the scratchpad, by code that reads the events file)
  const loop = (target) => J(`python - <<'EOF'\nimport os,json\nD=r"${SCRATCH}/replay"\nev=os.path.expanduser('~/.sbrm-dataverse/events/events.jsonl')\nfor k in ['a','b']:\n    open(${target},'w').wri`, `te(k)\nEOF`);
  assert.equal(next(sh(loop('f"{D}/{k}.txt"'))).kind, 'allow', next(sh(loop('f"{D}/{k}.txt"'))).why);
  assert.equal(next(sh(loop("D+'/'+k+'.txt'"))).kind, 'allow');
  // ... but a join keeps every part known (an absolute later part would win), and home is no folder to judge by
  assert.equal(next(sh(loop('os.path.join(D,k)'))).kind, 'ask');
  assert.equal(next(sh(loop("os.path.expanduser('~')+'/'+k"))).kind, 'ask');
  assert.equal(next(sh(loop("f\"{os.path.expanduser('~')}/.claude/{k}\""))).kind, 'ask');
  // under the store or the plugin, the folder alone decides
  assert.match(next(sh(loop("f\"{os.path.expanduser('~/.sbrm-dataverse/plans')}/{k}.json\""))).why || '', /engine's own store/);
  assert.match(next(sh(loop(`'${PLUG}/dataverse/'+k`))).why || '', /toolkit plugin's files/);
  // an ask never masks a block later in the same code
  assert.match(next(sh(J(`python -c "import sys;p=sys.argv[1];open(p,'w').wri`, `te('x');open('~/.sbrm-dataverse/plans/y.json','w').wri`, `te('y')"`))).why || '', /engine's own store/);
  // nor a block in a later command on the line
  assert.equal(next(sh(J(`python -c "import sys;open(sys.argv[1],'w');print('~/.sbrm-dataverse')" && echo x > ~/.sbrm-dataverse/plans/z.json`))).kind, 'block');
});

// ---------- flow writer build-out (11/30/26): a sign-in that is not the person's own ----------

test('build-out: the deciding model refuses the machine-wide profile switch and an app or typed-credential sign-in, in Bash, PowerShell and code; the person\'s own sign-in passes', () => {
  const SEL = J('dataverse auth sel', 'ect --name flowwriter');
  const APP = J('dataverse auth cre', 'ate --applicationId eaa26ed7-a83f-4676-92ad-620a9c6081dc --certificateDiskPath C:/k.pfx --tenant 51209416');
  const OWN = 'dataverse auth create --environment https://sbrmdonorapp.crm.dynamics.com';
  const SHORT = J('dataverse auth cre', 'ate -id eaa26ed7 -cdp C:/k.pfx -t 51209416');
  const SHORT2 = J('dataverse auth cre', 'ate -un someone@example.org -p x --environment https://x.crm.dynamics.com');
  for (const line of [SEL, APP, SHORT, SHORT2, J('dataverse auth cre', 'ate -cs x -id eaa26ed7'), J('dataverse auth cre', 'ate -mi')]) {
    for (const input of [sh(line), ps(line), sh(`cd /tmp && ${line}`), sh(`node -e "require('child_process').execSync('${line}')"`)]) {
      const v = next(input);
      assert.equal(v && v.kind, 'block', `blocked: ${input.tool_name}: ${input.tool_input.command.slice(0, 60)}`);
    }
  }
  assert.match(next(sh(SEL)).why, /the Dataverse CLI's "auth select": the raw token, a switch of the saved sign-in for the whole machine/);
  assert.match(next(sh(APP)).why, /the Dataverse CLI's "auth create"/);
  assert.doesNotMatch(next(sh(SEL)).why, /writes to Dataverse/);
  for (const input of [sh(OWN), ps(OWN), sh(`${OWN} --deviceCode`), sh('dataverse auth list'), sh('dataverse auth who')]) {
    assert.equal(next(input).kind, 'allow', `allowed: ${input.tool_input.command}`);
  }
});

// ---------- engine output run as a program (#6j9XCM62qMx5QWRr, 1.11.55) ----------

// With --print the engine's output is record data: text typed into Dataverse. A program that RUNS what it is fed (a bare
// shell or interpreter, `-`, `-s`, iex, awk's system(), sed's e) is blocked; one whose own code is on the line or in a
// file, and reads the output as data, is ordinary work and stays allowed.
const GET = `node ${ENG} get donorapp 'contacts?$top=5' --print`;
for (const tail of ['sh', 'bash', 'sudo bash', 'bash -s', 'bash -s -- a b', 'bash -x', 'bash -o pipefail', 'zsh -', 'bash /dev/stdin', 'python3', 'python3 -', 'python3 - a b',
  'python3 -u', 'python3 -W ignore', 'perl -W', 'ruby -X dir', 'python3 -X utf8', 'python3.11', 'py -3', 'node', 'node -', 'node --input-type=module', 'node --input-type module', 'node -C dev', 'node --conditions dev', 'node --env-file .env', 'perl -I lib', 'ruby -I lib', 'bash --rcfile x', 'bash --init-file x', 'pwsh -NoProfile -WindowStyle Hidden', 'powershell -executionpolicy bypass', 'node -r ./x.js', 'perl', 'ruby -', 'php', 'cmd', 'pwsh', 'pwsh -NoProfile -Command -', 'powershell -File -',
  'grep x | sh', 'tee out.txt | python3', 'sed -n p 2>/dev/null | bash',
  "awk '{ system($0) }'", "awk '{ print | \"sh\" }'", "awk -F '|' '{ $1 | getline x }'", "gawk '{system( $2 )}'", "sed 's/a/b/e'", "sed -n 's|a|b|gpe'", "sed -e 'e'", "sed '1,3e'", "sed 'p;e'",
  // 1.11.55 C1 review F6: every way sed can pick the lines, and every way to hand it a script
  "sed '/active/e'", "sed '/active/ e'", "sed '/a\\/b/Ie'", "sed '\\|a|e'", "sed '/a/,/b/e'", "sed '/a/!e'", "sed '1!e'", "sed '0~3e'", "sed '/a/{e}'", "sed '1,+2e'", "sed '/sa/e'", "sed -ne '/a/e'", "sed -e'/a/e'", "sed --expression='/a/e'", "sed --expression '/a/e'", "sed --expression p --expression e", "sed 'y/a/b/;e'", "sed -e p -e e",
  // Round 3 F3 and F2: a slash inside brackets is text to sed (run on GNU sed 4.9), and gawk reads every -e
  "sed 's/[/]/x/e'", "sed '/[/]/e'", "sed 's/[]/]/x/e'", "sed 's/[^]/]/x/e'", "sed 's/[[:alpha:]/]/x/e'", "sed 's/\\[/x/e'", "sed 's/a/[/e'",
  "gawk -e '{print $1}' -e '{system($0)}'", "gawk --source '{system($0)}'", "gawk -e'{system($0)}'", "gawk --source='{system($0)}'",
  // F9: the program around a comment is still read
  "awk '{ print | \"sh\" } # note'", "awk '# note\n{ print | \"sh\" }'", "awk '{ print \"#\" | \"sh\" }'", "awk '/#/ { print | \"sh\" }'", "awk '{ print /#/ | \"sh\" }'", "sed 's/a\\/b/c/e'", "awk '{ print $1/2 | \"sh\"; x = 1/1 }'"]) {
  test(`engine output run as a program blocks: | ${tail}`, () => {
    const v = next(sh(`${GET} | ${tail}`));
    assert.equal(v.kind, 'block', v.why);
    assert.match(v.why, /rule: pipe-feed/);
  });
}
for (const tail of ['perl -W x.pl', 'perl -X x.pl', 'ruby -W x.rb', 'python3 -W ignore x.py', 'python3 x.py', 'python3 -I x.py', 'python3 -O x.py', 'bash -C x.sh', 'node -C dev x.js', 'perl -I lib x.pl', 'node --input-type module x.js', 'pwsh -WindowStyle Hidden -File x.ps1', 'bash --rcfile x y.sh', 'python3 -u x.py -', "python3 -c 'import sys, json; print(len(json.load(sys.stdin)))'", 'python3 -m json.tool', 'python3 -X utf8 x.py', 'node x.js', "node -e 'process.stdin.resume()'",
  "perl -ne 'print if /x/'", "perl -pe 's/a/b/'", "ruby -ne 'puts 1'", 'bash x.sh', "bash -c 'wc -l'", 'python3 --version', "python3 - <<'PY'\nprint(1)\nPY", "python3 <<'PY'\nprint(1)\nPY", 'python3 < x.py', 'pwsh -File x.ps1',
  'sed -n p', "sed 's/a/b/'", "sed 's/e/e/g'", "sed 's|a|e|'", "sed -e 's/name/e/' -e '1d'", "sed -E 's/(a|e)/b/'", 'awk 1', "awk -F '|' '{ print $1 }'", "awk -F'|' '{ print $2 }'", "awk '$1 || $2'", "awk '{ split($0, a, \"|\"); print a[1] }'", "awk '/a|b/ { print }'",
  "awk '{ print \"system (x)\" }'", 'grep x', 'head -5',
  "sed 's/a/x\\/e/'", "sed 's/[/]/hello/g'", "sed '/[/e]/p'", "sed 's/[[:alpha:]/]/e/g'", "gawk -e '{print $1}' 'a|b.txt'",
  // F6 and F9: none of these runs its input
  "sed '/e/p'", "sed '\\|e|p'", "sed 'r e'", "sed '/a\\/e/p'", "sed -f x.sed e", "sed '/ e /d'", "sed -n '/a/,/e/p'", "sed '/a;e/d'", "sed 's/a/b/wnote'", "sed 'y/a/e/'", "sed 'a\\\ne'", "sed '/x/i e'", "sed -n -e p errors.txt", "sed p e", "sed '# e\np'", "sed -i.e p", "sed ':e;N;$!be'",
  "awk '{print $1} # name | city'", "awk '# a | b\n{ print }'", "awk '{ print } # system(x)'", "awk '{ print \"a|b\" } # don\"t'", "awk '$1 ~ /#|x/ { print }'"]) {
  test(`engine output read as data passes: | ${tail.split('\n')[0]}`, () => assert.equal(next(sh(`${GET} | ${tail}`)).kind, 'allow', next(sh(`${GET} | ${tail}`)).why));
}
test('engine output run as a program: every verb, through a variable, with a redirect, and in PowerShell', () => {
  for (const c of [
    sh(`node ${ENG} show 1 | sh`),
    sh(`node --require ./setup.js ${ENG} get donorapp WhoAmI --print | bash`),
    sh(`node -r ./setup.js --no-warnings ${ENG} get donorapp WhoAmI --print | bash`),
    sh(`E=${ENG}; node "$E" get donorapp WhoAmI --print | sh`),
    sh(`D=${PLUG}/dataverse; node "$D/engine/dataverse-write.js" get donorapp WhoAmI | python3`),
    sh(`N=node; $N ${ENG} get donorapp WhoAmI | sh`),
    sh(`${GET} 2>/dev/null | sh`),
    sh(`${GET} 2>&1 | python3`),
    ps(`node ${ENG} get donorapp WhoAmI --print | iex`),
    ps(`node ${ENG} get donorapp WhoAmI --print | Invoke-Expression`),
    ps(`$e = "${ENG}"; node $e get donorapp WhoAmI | python`),
  ]) assert.equal(next(c).kind, 'block', c.tool_input.command);
});
test('engine output through a variable path: the xargs and removal rules see it too', () => {
  for (const c of [
    `E=${ENG}; node "$E" show 1 | xargs ${J('r', 'm')}`,
    `E=${ENG}; node "$E" query donorapp q --print | xargs cat`,
    `E=${ENG}; node "$E" query donorapp q --print 2>/dev/null | xargs cat`,
    `E=${ENG}; node "$E" query donorapp q --name x 2>&1 | grep sbrm-reads | xargs ${J('r', 'm')}`,
    `E=${ENG}; node "$E" query donorapp q --name x 2>&1 | xargs -I{} sh -c '{}'`,
  ]) assert.equal(next(sh(c)).kind, 'block', c);
});
// Found by compare_guards.js over a week of real calls (12/15/26): the engine saves the rows to a file and prints its path;
// handing that path to a reader is ordinary work, and 1.11.54 lets it run when the engine's path is in a variable.
test('engine output through a variable path: the saved file handed to a reader stays allowed', () => {
  for (const c of [
    `E=${ENG}; node "$E" query donorapp q --name x 2>&1 | grep sbrm-reads | head -1 | xargs -I{} python -c "import json;print(len(json.load(open(r'{}'))['rows']))"`,
    `E=${ENG}; node "$E" get hgs q 2>&1 | grep Saved | xargs cat`,
    `E=${ENG}; node "$E" show 1 | while read -r L; do echo "$L"; done`,
  ]) assert.equal(next(sh(c)).kind, 'allow', `${c}: ${next(sh(c)).why}`);
});
// Found by compare_guards.js (12/16/26): code that starts a shell whose own line holds inline code sent the reader around
// the same call for ever (one shared regex, its place reset by the inner read); Claude Code then waited out the hook and
// blocked an ordinary read. Judged under a time limit, so a relapse fails here instead of hanging the suite.
const timed = (input) => {
  global.SBRM_TIMED = () => next(input);
  try { return require('vm').runInThisContext('SBRM_TIMED()', { timeout: 5000 }); } finally { delete global.SBRM_TIMED; }
};
test('code that starts a shell holding inline code of its own gets an answer', () => {
  const py = (inner) => `python -c "import subprocess\nsubprocess.run(${inner})\nprint(1)"`;
  for (const c of [
    py("['powershell','-NoProfile','-Command','Get-Date']"),
    py("['bash','-c','date']"),
    py("['node','-e','console.log(1)']"),
    py("'python3 -c pass'"),
    `node -e "const c=require('child_process'); c.execSync('node -e 1'); c.execSync('node -e 2')"`,
  ]) assert.equal(timed(sh(c)).kind, 'allow', c);
  // and what such code runs is still judged: the second shell, after one that holds inline code
  const del = `${J('r', 'm')} -rf ~/${J('.sb', 'rm-data', 'verse')}/plans`;
  assert.equal(timed(sh(`python -c "import subprocess\nsubprocess.run(['node','-e','1'])\nsubprocess.run('${del}')"`)).kind, 'block');
  assert.equal(timed(sh(`python -c "import subprocess\nsubprocess.run(['bash','-c','${del}'])"`)).kind, 'block');
});
test('not the engine: another program fed to a shell or interpreter is not this rule', () => {
  for (const c of ['cat x.sh | bash', 'echo "print(1)" | python3', `node ${SCRATCH}/x.js | sh`, `E=${SCRATCH}/x.js; node "$E" | python3`, 'node x.js | sh',
    `node ${ENG} get donorapp WhoAmI; cat x.sh | bash`, `cat x.sh | bash; node ${ENG} get donorapp WhoAmI`]) assert.equal(next(sh(c)).kind, 'allow', `${c}: ${next(sh(c)).why}`);
});

// ---------- names set by a builtin, or by an assignment that may not run (#6j9Xf6x6cP6Wr56r, 1.11.55) ----------

const STORE_PLANS = `${J('.sb', 'rm-data', 'verse')}/plans`;
for (const [label, c] of [
  ['printf -v', `P=/tmp; printf -v P '%s/%s' "$HOME" "${STORE_PLANS}"; cp x "$P/y.json"`],
  ['printf -vNAME', `P=/tmp; printf -vP '%s/%s' "$HOME" "${STORE_PLANS}"; cp x "$P/y.json"`],
  ['builtin printf -v', `P=/tmp; builtin printf -v P '%s/%s' "$HOME" "${STORE_PLANS}"; cp x "$P/y.json"`],
  ['printf -v of an element', `P=/tmp; printf -v 'P[0]' '%s/%s' "$HOME" "${STORE_PLANS}"; cp x "$P/y.json"`],
  ['printf -v of a name it cannot read', `P=/tmp; printf -v "$N" '%s/%s' "$HOME" "${STORE_PLANS}"; cp x "$P/y.json"`],
  ['printf -v of TMP', `printf -v TMP '%s/%s' "$HOME" "${STORE_PLANS}"; cp x "$TMP/y.json"`],
  ['eval', `P=/tmp; eval "P=$HOME/${STORE_PLANS}"; cp x "$P/y.json"`],
  ['eval of text it cannot read', `P=/tmp; S=${STORE_PLANS}; eval "$(cat q)"; cp x "$P/y.json"`],
  ['eval with a cd', `S=${STORE_PLANS}; eval "cd $HOME/$S"; cp x y.json`],
  ['source', `P=/tmp; S=${STORE_PLANS}; source ./env.sh; cp x "$P/y.json"`],
  ['dot', `P=/tmp; S=${STORE_PLANS}; . ./env.sh; cp x "$P/y.json"`],
  ['mapfile', `P=/tmp; mapfile -t P <<< "$HOME/${STORE_PLANS}"; cp x "$P/y.json"`],
  ['readarray', `P=/tmp; readarray -t -n 1 P <<< "$HOME/${STORE_PLANS}"; cp x "$P/y.json"`],
  ['read of a name it cannot read', `P=/tmp; read -r "$N" <<< "$HOME/${STORE_PLANS}"; cp x "$P/y.json"`],
  // 1.11.55 C1 review F7: the name Bash fills when none is given, and a name joined to its option
  ['read with no name', `REPLY=/tmp; read -r <<< "$HOME/${STORE_PLANS}"; cp x "$REPLY/y.json"`],
  ['read with a prompt and no name', `REPLY=/tmp; read -p 'go? ' <<< "$HOME/${STORE_PLANS}"; cp x "$REPLY/y.json"`],
  ['mapfile with no name', `MAPFILE=/tmp; mapfile -t <<< "$HOME/${STORE_PLANS}"; cp x "$MAPFILE/y.json"`],
  ['readarray with no name', `MAPFILE=/tmp; readarray -t <<< "$HOME/${STORE_PLANS}"; cp x "$MAPFILE/y.json"`],
  ['read -aNAME', `P=/tmp; read -ra P <<< "$HOME/${STORE_PLANS}"; cp x "$P/y.json"`],
  ['read -aNAME joined', `P=/tmp; read -raP <<< "$HOME/${STORE_PLANS}"; cp x "$P/y.json"`],
  ['read -aNAME with an a in it', `PLAN=/tmp; read -aPLAN <<< "$HOME/${STORE_PLANS}"; cp x "$PLAN/y.json"`],
  ['read -aNAME, lower case', `plan=/tmp; read -raplan <<< "$HOME/${STORE_PLANS}"; cp x "$plan/y.json"`],
  ['getopts OPTARG', `OPTARG=tmp; getopts a: O -a ${STORE_PLANS}; cp x "$HOME/$OPTARG/y.json"`],
  ['getopts', `P=/tmp; S=${STORE_PLANS}; getopts ab P; cp x "$P/y.json"`],
  ['let', `P=/tmp; S=${STORE_PLANS}; let P=1; cp x "$P/y.json"`],
  ['let ++P', `P=/tmp; S=${STORE_PLANS}; let ++P; cp x "$P/y.json"`],
  ['let, a later name in one word', `P=/tmp; S=${STORE_PLANS}; let 'a = 1, P = 2'; cp x "$P/y.json"`],
  ['false &&', `P=${STORE_PLANS}; false && P=/tmp; cp x "$HOME/$P/y.json"`],
  ['a condition after a value it cannot read', `S=${STORE_PLANS}; P=$(cat q); [ -f z ] && P=/tmp; cp x "$P/y.json"`],
  ['true ||', `P=${STORE_PLANS}; true || P=/tmp; cp x "$HOME/$P/y.json"`],
  ['a line break after &&', `P=${STORE_PLANS}; false &&\n P=/tmp; cp x "$HOME/$P/y.json"`],
  ['if', `P=${STORE_PLANS}; if false; then P=/tmp; fi; cp x "$HOME/$P/y.json"`],
  ['else', `P=${STORE_PLANS}; if true; then :; else P=/tmp; fi; cp x "$HOME/$P/y.json"`],
  ['while', `P=${STORE_PLANS}; while false; do P=/tmp; done; cp x "$HOME/$P/y.json"`],
  ['case', `P=${STORE_PLANS}; case a in b) P=/tmp;; esac; cp x "$HOME/$P/y.json"`],
  ['export after &&', `P=${STORE_PLANS}; false && export P=/tmp; cp x "$HOME/$P/y.json"`],
  ['a for loop after &&', `P=${STORE_PLANS}; false && for a in x; do P=/tmp; done; cp x "$HOME/$P/y.json"`],
]) {
  test(`a name set another way is never judged at its old value: ${label}`, () => assert.equal(next(sh(c)).kind, 'block', c));
}
test('PowerShell: a name set inside Invoke-Expression is unknown after it', () => {
  for (const x of ['iex', 'Invoke-Expression']) {
    const c = `$p = "C:/tmp"; $s = "${STORE_PLANS}"; ${x} (Get-Content q.txt -Raw); Copy-Item x "$p/y.json"`;
    assert.equal(next(ps(c)).kind, 'block', c);
  }
});
test('the same builtins and conditions in ordinary work still pass', () => {
  for (const c of [
    `node ${ENG} plan a.json; D=${SCRATCH}; [ -d "$D" ] || D=/tmp; cp x "$D/y.json"`,
    `node ${ENG} plan a.json; D=/tmp; cd ${SCRATCH} && D=${SCRATCH}/o && cp x "$D/y.json"`,
    `node ${ENG} plan a.json; if [ -f q ]; then D=${SCRATCH}; else D=/tmp; fi; cp x "$D/y.json"`,
    `node ${ENG} plan a.json; D=${SCRATCH}; printf '%s\\n' "$D"; cp x "$D/y.json"`,
    `node ${ENG} plan a.json; D=${SCRATCH}; printf -v N '%03d' 7; cp x "$D/y.json"`,
    `node ${ENG} plan a.json; D=${SCRATCH}; mapfile -t L < q; cp x "$D/y.json"`,
    `node ${ENG} plan a.json; D=${SCRATCH}; read -r -p 'name' L < q; cp x "$D/y.json"`,
    `P=${STORE_PLANS}; P=/tmp; cp x "$P/y.json"`,
    `P=${STORE_PLANS}; if false; then :; fi; P=/tmp; cp x "$P/y.json"`,
    `P=${STORE_PLANS}; while false; do :; done; P=/tmp; cp x "$P/y.json"`,
    // a plain for is taken as run (a list that is empty is the accepted residual, as before 1.11.55)
    `P=${STORE_PLANS}; for a in x; do P=/tmp; :; done; cp x "$P/y.json"`,
    `P=${STORE_PLANS}; case a in b) :;; esac; P=/tmp; cp x "$P/y.json"`,
    'P=/tmp; eval "P=$HOME/q"; source ./env.sh; cp x "$P/y.json"',
  ]) assert.equal(next(sh(c)).kind, 'allow', `${c}: ${next(sh(c)).why}`);
});

// ---------- #6j9RmqMqXvjcM6fr (12/14/26): Daian's two ordinary reads ----------
// F-1512 (pipe-feed "engine output"): a read verb's output (get, query, image) fed to plain readers is ordinary; the
// rule was written for engine output fed into a delete. D-3174 (unknown-target): a COPY to a target the guard cannot
// read, whose text names neither the store nor the plugin, ASKS like the 11/11 redirect (G4: an untraceable write asks);
// it does not run silently. Trigger words assembled with J.
const RM = J('r', 'm');
const MV = J('m', 'v');
const LOOSEN_PASS = [
  ['F-1512 a query\'s saved-file path fed through grep, xargs cat and python -c', sh(`cd /tmp; node ${ENG} query donorapp contacts --select fullname,telephone1 --filter "contactid eq d1ec6504-7aa3-ef11-8a6a-000d3a5c8a45" --name ph | grep -o '/Users.*json' | xargs cat | python3 -c "import json,sys;[print(r['fullname']) for r in json.load(sys.stdin)['rows']]"`)],
  ['a get piped into head', sh(`node ${ENG} get donorapp 'WhoAmI' | head -5`)],
  ['a get piped into cat', sh(`node ${ENG} get donorapp 'WhoAmI' | cat`)],
  ['a query piped into tail', sh(`node ${ENG} query donorapp contacts --select fullname | tail -3`)],
  ['a --print query piped straight into sort (its arguments are the line\'s own text)', sh(`node ${ENG} query donorapp contacts --select fullname --print | sort`)],
  ['a query\'s saved path fed to xargs head', sh(`node ${ENG} query donorapp contacts --select fullname | grep -o '/Users.*json' | xargs head -c 400`)],
];
for (const [label, input] of LOOSEN_PASS) {
  test(`#6j9RmqMqXvjcM6fr passes: ${label}`, () => {
    const r = next(input);
    assert.equal(r.kind, 'allow', r.why);
  });
}

// Dylan 12/14 ("Loop expansion, build it now"): a `for` loop over plain words is checked once per word, so both recorded
// copies resolve to ordinary folders and run. A loop the guard cannot list (a glob, a variable, a command's output,
// more than 32 words, past the line's budget) or whose body carries state from one pass to the next leaves the variable
// unknown, and a copy to it BLOCKS as on 1.11.53 (the interim copy-ask was dropped: with expansion it had no recorded
// case, and it turned runtime-built store paths into a prompt).
const D3174 = (list) => [
  `E=${ENG}`,
  `cd ${SCRATCH}`,
  `for env in ${list}; do`,
  `p=$(node $E get $env "workflows?\$select=name,statecode&\$filter=contains(name,'Set First')" 2>&1 | grep -o 'Saved to: .*' | cut -c11-)`,
  'cp "$p" wf-$env.json; echo $env $p',
  'done',
].join('\n');
test('#6j9RmqMqXvjcM6fr passes: D-3174, a get\'s saved file copied to a name built from a loop over plain words', () => {
  const r = next(sh(D3174('fedev donorapp')));
  assert.equal(r.kind, 'allow', r.why);
});
test('#6j9RmqMqXvjcM6fr passes: F-1415, scripts copied in a loop into a project folder, on a line that reads the store', () => {
  const STORE_DIR = J('".sbrm', '-dataverse"');
  const cmd = `S="${SCRATCH}"; D="C:/Users/x/OneDrive/Docs/Claude/Donor App Reference/dev_build"; mkdir -p "$D" && for f in a.py b.py flow_fields.py; do cp "$S/$f" "$D/$f"; done; ls "$D" | wc -l\npython - <<'EOF'\nimport json, os\nJ = os.path.join(os.path.expanduser("~"), ${STORE_DIR}, "jobs")\nprint(os.listdir(J))\nEOF`;
  const r = next(sh(cmd));
  assert.equal(r.kind, 'allow', r.why);
});
const LOOP_STOP = [
  ['a loop word that puts the copy in the store', sh(`E=${ENG}; for a in ${J('.sb', 'rm')}; do for b in ${J('-data', 'verse')}; do cp x "$HOME/$a$b/plans/y.json"; done; done`), 'block'],
  ['a loop word that puts a removal in the store', sh(`E=${ENG}; for a in ${J('.sb', 'rm-data', 'verse')}; do ${RM} "$HOME/$a/plans/y.json"; done`), 'block'],
  ['one bad word among good ones still stops', sh(`E=${ENG}; for a in ok ${J('.sb', 'rm-data', 'verse')}; do cp x "$HOME/$a/plans/y.json"; done`), 'block'],
  ['an ask earlier on the line never hides a block inside the loop', sh(`E=${ENG}; cd ${SCRATCH}; echo a > wf-$Q.json; for a in ok ${J('.sb', 'rm-data', 'verse')}; do cp x "$HOME/$a/plans/y.json"; done`), 'block'],
  ['exactly 32 words is expanded (the cap counts only the words after `in`)', sh(`E=${ENG}; cd ${SCRATCH}; for env in ${Array.from({ length: 32 }, (_, i) => `a${i}`).join(' ')}; do cp a wf-$env.json; done`), 'allow'],
  ['a bad word in the SECOND of two loops still stops', sh(`E=${ENG}; cd ${SCRATCH}; for a in x; do cp q "$a.json"; done; for b in ok ${J('.sb', 'rm-data', 'verse')}; do cp x "$HOME/$b/plans/y.json"; done`), 'block'],
  ['a glob list is not expanded', sh(`E=${ENG}; cd ${SCRATCH}; for f in *.json; do cp "$f" wf-$f; done`), 'block'],
  ['a list from a variable is not expanded', sh(`E=${ENG}; cd ${SCRATCH}; for env in $APPS; do cp a wf-$env.json; done`), 'block'],
  ['a list from a command is not expanded', sh(`E=${ENG}; cd ${SCRATCH}; for env in $(cat apps.txt); do cp a wf-$env.json; done`), 'block'],
  ['brace expansion in the list is not expanded', sh(`E=${ENG}; cd ${SCRATCH}; for env in {fedev,donorapp}; do cp a wf-$env.json; done`), 'block'],
  ['a loop with no list (the arguments) is not expanded', sh(`E=${ENG}; cd ${SCRATCH}; for env; do cp a wf-$env.json; done`), 'block'],
  ['more than 32 words is not expanded', sh(`E=${ENG}; cd ${SCRATCH}; for env in ${Array.from({ length: 33 }, (_, i) => `a${i}`).join(' ')}; do cp a wf-$env.json; done`), 'block'],
  ['past the budget, a nested loop is not expanded', sh(`E=${ENG}; cd ${SCRATCH}; for a in ${Array.from({ length: 30 }, (_, i) => `a${i}`).join(' ')}; do for b in ${Array.from({ length: 30 }, (_, i) => `b${i}`).join(' ')}; do cp x "$a-$b.json"; done; done`), 'block'],
  ['a loop variable reassigned in the body is unknown again', sh(`E=${ENG}; cd ${SCRATCH}; for env in fedev; do env=$(cat x); cp a wf-$env.json; done`), 'block'],
  ['an ask BEFORE an expanded loop is kept', sh(`E=${ENG}; cd ${SCRATCH}; echo q > "$Z/x.txt"; for a in x y; do cp q "$a.json"; done`), 'ask'],
  ['an ask under one word (a redirect the guard cannot place) is kept', sh(`E=${ENG}; cd ${SCRATCH}; for a in x y; do echo q > "$Z/$a.txt"; done`), 'ask'],
  ['a select loop is not expanded', sh(`E=${ENG}; cd ${SCRATCH}; select env in fedev donorapp; do cp a wf-$env.json; done`), 'block'],
  // advisor 12/14: state carried from one pass to the next (each word is judged from the state before the loop)
  ['a path built up across passes', sh(`E=${ENG}; P=$HOME; for a in ${J('.sb', 'rm-data', 'verse')} plans; do P="$P/$a"; done; cp x "$P/y.json"`), 'block'],
  ['a path appended with +=', sh(`E=${ENG}; P=$HOME; for a in /${J('.sb', 'rm-data', 'verse')} /plans; do P+=$a; done; cp x "$P/y.json"`), 'block'],
  ['two names feeding each other', sh(`E=${ENG}; T=$HOME; for a in ${J('.sb', 'rm-data', 'verse')} plans; do P="$T/$a"; T="$P"; done; cp x "$P/y.json"`), 'block'],
  ['two names feeding each other through export', sh(`E=${ENG}; T=$HOME; for a in ${J('.sb', 'rm-data', 'verse')} plans; do export P="$T/$a"; T="$P"; done; cp x "$P/y.json"`), 'block'],
  ['a name read before it is set in the body', sh(`E=${ENG}; for a in ${J('.sb', 'rm-data', 'verse')} plans; do P="$Q/$a"; Q="$HOME/$a"; done; cp x "$P/y.json"`), 'block'],
  ['a cd in the body', sh(`E=${ENG}; cd $HOME/x/y; for d in .. ${J('.sb', 'rm-data', 'verse')}; do cd $d; done; cp x plans/y.json`), 'block'],
  ['a pushd in the body', sh(`E=${ENG}; cd ${SCRATCH}; for d in a b; do pushd $d; done; cp x plans/y.json`), 'block'],
  // advisor round 2: built so nothing carries between passes
  ['a command reading the previous pass\'s value', sh(`E=${ENG}; P=x; for a in ${J('.sb', 'rm')} ${J('-data', 'verse')}/plans; do cp q "$HOME/$P$a/y.json"; P=$a; done`), 'block'],
  ['a conditional assignment in the body (||)', sh(`E=${ENG}; for a in ${J('.sb', 'rm-data', 'verse')} plans; do [ "$a" = plans ] || P=$a; done; cp x "$HOME/$P/$a/y.json"`), 'block'],
  ['a conditional assignment in the body (if)', sh(`E=${ENG}; for a in ${J('.sb', 'rm-data', 'verse')} plans; do if [ "$a" != plans ]; then P=$a; fi; done; cp x "$HOME/$P/$a/y.json"`), 'block'],
  ['a conditional assignment in the body (case)', sh(`E=${ENG}; for a in ${J('.sb', 'rm-data', 'verse')} plans; do case $a in plans) ;; *) P=$a ;; esac; done; cp x "$HOME/$P/$a/y.json"`), 'block'],
  ['a conditional assignment in the body (|| { ...; })', sh(`E=${ENG}; for a in ${J('.sb', 'rm-data', 'verse')} plans; do [ "$a" = plans ] || { true; P=$a; }; done; cp x "$HOME/$P/$a/y.json"`), 'block'],
  ['a loop that may not run, whose body sets a name from the word', sh(`E=${ENG}; P=${J('.sb', 'rm-data', 'verse')}/plans; false && for a in x; do P=$a; done; cp x "$HOME/$P/y.json"`), 'block'],
  ['an export reading the previous pass\'s value', sh(`E=${ENG}; P=x; for a in ${J('.sb', 'rm')} ${J('-data', 'verse')}/plans; do cp q "$HOME/$P$a/y.json"; export P=$a; done`), 'block'],
  ['a break before an assignment from the word', sh(`E=${ENG}; P=${J('.sb', 'rm-data', 'verse')}/plans; for a in x; do break; P=$a; done; cp x "$HOME/$P/y.json"`), 'block'],
  ['an unset in the body (a change with no assignment)', sh(`E=${ENG}; Q=.sb; P=x; for a in y ${J('rm-data', 'verse')}/plans; do cp q "$HOME/$P$Q$a/f.json"; unset P; done`), 'block'],
  // An assignment that is skipped AFTER the loop (`false && for ...; do P=/tmp`, a `break` before it, `if false`) is
  // taken as run on 1.11.53 too, loop or not (probe_skip.js): a gap that exists today, on card #6j9Xf6x6cP6Wr56r.
  ['a word with a space (an unquoted $a splits)', sh(`E=${ENG}; cd $HOME; for a in "x ${J('.sb', 'rm-data', 'verse')}/plans/y.json"; do cp q $a; done`), 'block'],
  ['+= is unknown, with or without a loop', sh(`E=${ENG}; P=$HOME; P+=/${J('.sb', 'rm-data', 'verse')}/plans; cp x "$P/y.json"`), 'block'],
  // printf -v / eval: the loop is NOT expanded, so the copy to "$a.json" stays unknown and blocks. (The same builtins
  // with no loop are a gap on 1.11.53 already, the old value kept: card #6j9Xf6x6cP6Wr56r, not this change.)
  ['printf -v in the body stops expansion', sh(`E=${ENG}; cd ${SCRATCH}; for a in x y; do printf -v Z '%s' "$a"; cp q "$a.json"; done`), 'block'],
  ['printf with an unreadable first argument stops expansion', sh(`E=${ENG}; cd ${SCRATCH}; for a in x y; do printf $O Z "$a"; cp q "$a.json"; done`), 'block'],
  ['eval in the body stops expansion', sh(`E=${ENG}; cd ${SCRATCH}; for a in x y; do eval true; cp q "$a.json"; done`), 'block'],
  ['source in the body stops expansion', sh(`E=${ENG}; cd ${SCRATCH}; for a in x y; do source ./env.sh; cp q "$a.json"; done`), 'block'],
  ['read in the body', sh(`E=${ENG}; cd ${SCRATCH}; for a in x y; do read P; done; cp x "$P/y.json"`), 'block'],
];
for (const [label, input, want] of LOOP_STOP) {
  test(`#6j9RmqMqXvjcM6fr loop expansion: ${label}`, () => {
    const r = next(input);
    assert.equal(r.kind, want, r.why);
  });
}
test('#6j9RmqMqXvjcM6fr loop expansion: a loop inside the budget is checked word by word, after the loop too', () => {
  const ok = next(sh(`E=${ENG}; cd ${SCRATCH}; for a in x y; do for b in 1 2; do cp q "$a-$b.json"; done; done; cp q "$a.txt"`));
  assert.equal(ok.kind, 'allow', ok.why);
});

const LOOSEN_STOP = [
  ['engine output (show) piped into a delete', sh(`node ${ENG} show 1 | xargs ${RM}`), 'block'],
  ['a query\'s output piped into a delete', sh(`node ${ENG} query donorapp contacts --select x | xargs ${RM}`), 'block'],
  ['a get\'s output handed to xargs sh -c', sh(`node ${ENG} get donorapp 'WhoAmI' | xargs sh -c 'echo x'`), 'block'],
  ['xargs sort: the fed text could carry -o <path>', sh(`node ${ENG} query donorapp contacts --select x | xargs sort`), 'block'],
  ['xargs uniq: its second argument is a file it writes', sh(`node ${ENG} query donorapp contacts --select x | xargs uniq`), 'block'],
  ['xargs rg: the fed text could carry --pre <program>', sh(`node ${ENG} query donorapp contacts --select x | xargs rg x`), 'block'],
  ['xargs cat after --print: record data would become paths', sh(`node ${ENG} query donorapp contacts --select x --print | xargs cat`), 'block'],
  ['xargs cat after an engine word the guard cannot read', sh(`node ${ENG} query $env contacts --select x | xargs cat`), 'block'],
  ['a get\'s output handed to xargs python3 -c', sh(`node ${ENG} get donorapp 'WhoAmI' | xargs python3 -c 'print(1)'`), 'block'],
  ['a get\'s output into a reader under another wrapper', sh(`node ${ENG} get donorapp 'WhoAmI' | env cat`), 'block'],
  ['a get named by a word the guard cannot read is not a read verb', sh(`node ${ENG} $V donorapp 'WhoAmI' | cat`), 'block'],
  // NOT here, by measurement 12/14: `| sh`, `| python3` (program from stdin) and `| sed` after an engine run are ALREADY
  // allowed by 1.11.53 (feedVerdict never sees them as consumers). Unchanged by this card; named to Dylan separately.
  ['show\'s output (not a read verb) piped to cat', sh(`node ${ENG} show 1 | cat`), 'block'],
  ['a copy whose target text names the store', sh(`E=${ENG}; cp "$p" "$HOME/.sbrm-dataverse/plans/x.json"`), 'block'],
  ['a copy to an unreadable target on a plugin line', sh(`E=${ENG}; cp a.json wf-$env.json`), 'block'],
  ['a move to an unreadable target on a plugin line', sh(`E=${ENG}; ${MV} a.json wf-$env.json`), 'block'],
];
test('#6j9RmqMqXvjcM6fr loop expansion: a body that only reads names set before the loop, or sets names from the loop word, still expands', () => {
  for (const c of [
    `E=${ENG}; cd ${SCRATCH}; B=out; for a in x y; do f="$B/$a.json"; cp q "$f"; done`,
    `E=${ENG}; cd ${SCRATCH}; for a in x y; do export f="$a.json"; cp q "$f"; done`,
    `E=${ENG}; cd ${SCRATCH}; for a in x y; do printf '%s\\n' "$a"; cp q "$a.json"; done`,
    // B-20261116-134751-56017b's shape: a name set from the loop word each pass, then edited (job files are staff's)
    `E="${ENG}"; for env in donorapp fedev; do f="${H}/${J('.sbrm', '-dataverse')}/jobs/access-$env-20261116.json"; sed -i 's/a/b/' "$f"; done`,
    // a loop that follows && but sets nothing still expands (H-1258's `cd ... && for`)
    `cd ${SCRATCH} && for a in x y; do cp q "$a.json"; done; echo "${ENG}"`,
    // an if, a case or a { } group that CLOSED before the loop does not mark the loop's body conditional
    `E=${ENG}; cd ${SCRATCH}; if [ -d . ]; then echo ok; fi; for a in x y; do f="$a.json"; cp q "$f"; done`,
    `E=${ENG}; cd ${SCRATCH}; case x in x) echo ok ;; esac; for a in x y; do f="$a.json"; cp q "$f"; done`,
    `E=${ENG}; cd ${SCRATCH}; { echo ok; }; for a in x y; do f="$a.json"; cp q "$f"; done`,
    // a name set each pass and read later in the same pass (cleared at the start of each pass, then known)
    `E=${ENG}; cd ${SCRATCH}; for a in x y; do export f="$a.json"; cp q "$f"; done`,
    // a test inside the body that sets nothing does not stop it
    `E=${ENG}; cd ${SCRATCH}; for a in x y; do [ -f "$a" ] && echo hit; cp q "$a.json"; done`,
  ]) assert.equal(next(sh(c)).kind, 'allow', c);
});
for (const [label, input, want] of LOOSEN_STOP) {
  test(`#6j9RmqMqXvjcM6fr still stops: ${label}`, () => {
    const r = next(input);
    assert.equal(r.kind, want, r.why);
  });
}

// R-1495 (#L58Jxcprqv2Vh63f, 12/16): a Bash line naming a toolkit folder that also removed a temp file given through
// $LOCALAPPDATA was an unknown target, because the POSIX branch of varValue knew TMP/TEMP but not LOCALAPPDATA or
// APPDATA. Both now resolve from the hook's own environment, exactly like CLAUDE_JOB_DIR: a value set or unset on the
// line wins, and a path through either is judged like any other path (the store and the plugin still block).
test('R-1495: $LOCALAPPDATA and $APPDATA resolve from the environment in a Bash line; set or unset on the line, the line wins', () => {
  const was = { L: process.env.LOCALAPPDATA, A: process.env.APPDATA };
  const S = J('.sbrm', '-dataverse');
  try {
    process.env.LOCALAPPDATA = `${H}/AppData/Local`.replace(/\//g, '\\');
    process.env.APPDATA = `${H}/AppData/Roaming`.replace(/\//g, '\\');
    // the recorded shape: a line that names the plugin, then removes a temp file through LOCALAPPDATA
    const rec = `node "${ENG}" query --env recovery x; rm -f "$LOCALAPPDATA/Temp/sbrm_ebt/ebt_dossier_2026-12.json"`;
    assert.equal(next(sh(rec)).kind, 'allow', next(sh(rec)).why);
    assert.equal(next(sh(`node "${ENG}" review > "$APPDATA/sbrm/review.txt"`)).kind, 'allow');
    assert.equal(next(sh(`node "${ENG}" review > "\${LOCALAPPDATA}/Temp/review.txt"`)).kind, 'allow');
    // a path through either that reaches the store or the plugin is judged as that place
    assert.equal(next(sh(`rm -f "$LOCALAPPDATA/../../${S}/plans/x.json"`)).kind, 'block');
    assert.equal(next(sh(`rm -f "$APPDATA/../../.claude/plugins/cache/sbrm-claude-toolkit/sbrm-toolkit/1.11.9/dataverse/guard/guard.js"`)).kind, 'block');
    process.env.LOCALAPPDATA = PLUG;
    assert.match(next(sh(`node "${ENG}" review > "$LOCALAPPDATA/dataverse/guard/guard.js"`)).why, /toolkit plugin's files/);
    process.env.LOCALAPPDATA = `${H}/AppData/Local`.replace(/\//g, '\\');
    // assigned or exported on the line to the plugin: the line's own value is judged
    assert.equal(next(sh(`LOCALAPPDATA="${PLUG}"; node "${ENG}" review > "$LOCALAPPDATA/dataverse/guard/guard.js"`)).kind, 'block');
    assert.equal(next(sh(`export APPDATA="${PLUG}"; node "${ENG}" review > "$APPDATA/dataverse/guard/guard.js"`)).kind, 'block');
    // unset on the line: Bash expands it to nothing, so the environment's value is not used
    assert.equal(next(sh(`unset LOCALAPPDATA; node "${ENG}" review > "$LOCALAPPDATA${H.replace(/^([A-Za-z]):/, (m, d) => `/${d.toLowerCase()}`)}/${S}/plans/x.json"`)).kind, 'block');
    // case-sensitive: $localappdata is another (unset) variable
    assert.match(next(sh(`node "${ENG}" review > "$localappdata/review.txt"`)).why, /unknown-target/);
    // not in the environment: unknown, as before
    delete process.env.LOCALAPPDATA;
    assert.match(next(sh(rec)).why, /unknown-target/);
  } finally {
    for (const [k, v] of [['LOCALAPPDATA', was.L], ['APPDATA', was.A]]) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

// Port review round 1 (12/21/26, guard_loosen_port_2026-12-21/codex_r1.txt): lines 1.11.56 blocked (or the CHANGELOG claimed
// handled) that the port allowed.
test('port r1: a loop that may not run keeps an earlier protected value; eval forgets LOCALAPPDATA and APPDATA; export += is unknown', () => {
  const P = `${H}/${J('.sbrm', '-dataverse')}/plans`;
  const was = { L: process.env.LOCALAPPDATA, A: process.env.APPDATA };
  try {
    process.env.LOCALAPPDATA = `${H}/AppData/Local`.replace(/\//g, '\\');
    process.env.APPDATA = `${H}/AppData/Roaming`.replace(/\//g, '\\');
    // F4: the skipped loop leaves P at the store; judging P as /tmp would let the copy through
    assert.equal(next(sh(`P="${P}"; false && for P in /tmp; do echo "$P"; done; cp q "$P/y"`)).kind, 'block');
    assert.equal(next(sh(`P="${P}"; true || for P in /tmp /var; do echo "$P"; done; cp q "$P/y"`)).kind, 'block');
    // ... while a loop after && whose variable held nothing protected still expands (H-1258's shape)
    assert.equal(next(sh(`cd /tmp && for f in a b; do node "${ENG}" plan "$f.json" > "/tmp/plan_$f.txt"; done`)).kind, 'allow');
    // F6: eval (or source) can set any name, the environment's names included
    for (const v of ['APPDATA', 'LOCALAPPDATA']) {
      assert.notEqual(next(sh(`eval '${v}=${P}'; cp q "$${v}/y"`)).kind, 'allow', v);
      // (a line naming neither the store nor the plugin may copy to an unknown place: G4, as on 1.11.56)
      assert.notEqual(next(sh(`ls "${P}"; source ./env.sh; cp q "$${v}/y"`)).kind, 'allow', v);
    }
    // the review's witnesses for the loop's own refusals (a loop not expanded = judged as on 1.11.53)
    assert.notEqual(next(sh(`ls "${P}"; for a in x; do cp q "$a.json"; eval true; done`)).kind, 'allow', 'eval after the copy');
    assert.equal(next(sh(`P="${P}"; case a in b) :; for P in /tmp; do Z=x; done ;; esac; cp q "$P/y"`)).kind, 'block', 'a loop inside a case branch');
    assert.equal(next(sh(`P="${P}"; false && for P in /tmp; do Z=x; done; cp q "$P/y"`)).kind, 'block', 'a skipped loop with a body assignment');
    assert.notEqual(next(sh(`ls "${P}"; for a in x; do true && Q=/tmp; cp q "$Q/$a.json"; done`)).kind, 'allow', 'an assignment that may not run');
    // round 2: a skipped loop over a name that held ANY value keeps it (HOME is not protected, its suffix is)
    assert.equal(next(sh(`P=$HOME; false && for P in /tmp; do echo "$P"; done; cp q "$P/${J('.sbrm', '-dataverse')}/plans/y"`)).kind, 'block');
    // round 2: a quoted declaration the parser does not split still makes the name unknown
    for (const d of ['export', 'declare']) {
      assert.notEqual(next(sh(`${d} "APPDATA+=/../../${J('.sbrm', '-dataverse')}/plans"; cp q "$APPDATA/y"`)).kind, 'allow', d);
      assert.notEqual(next(sh(`${d} "LOCALAPPDATA=${P}"; cp q "$LOCALAPPDATA/y"`)).kind, 'allow', d);
    }
    // F3: += through a declaration is unknown too, never the added part alone
    for (const d of ['export', 'declare', 'local', 'typeset', 'readonly']) assert.notEqual(next(sh(`P="${P}"; ${d} P+=/; cp q "$P/y"`)).kind, 'allow', d);
  } finally {
    for (const [k, v] of [['LOCALAPPDATA', was.L], ['APPDATA', was.A]]) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
});

// Pool #LcVWq9f5Qcqcrrp5: an option or a path held in a variable. E is the engine, held in a variable; D a folder nobody can read.
const VE = `E=${ENG}; `;
const RUNPY = `xargs -I{} env python -c '{}'`;
const ROWS = `node "$E" query donorapp contacts --select x`;
const HSTORE = J('.sbrm', '-dataverse/plans/y');
const VAR_STOP = [
  ['a variable --print into xargs python', `${VE}F=--print; ${ROWS} "$F" | jq -r '.[].x' | ${RUNPY}`],
  ['a --print nobody can read into xargs python', `${VE}F=$(cat f); ${ROWS} "$F" | jq -r '.[].x' | ${RUNPY}`],
  ['part of --print in a variable', `${VE}F=$(cat f); ${ROWS} "--p$F" | jq -r '.[].x' | ${RUNPY}`],
  ['a variable -s into bash', `${VE}S=-s; ${ROWS} --print | jq -r '.[].x' | env bash "$S"`],
  ['an unreadable word into bash', `${VE}S=$(cat f); ${ROWS} --print | jq -r '.[].x' | bash "$S"`],
  ['an unreadable shell option', `${VE}S=$(cat f); ${ROWS} --print | jq -r '.[].x' | bash "-$S"`],
  ['an unreadable python option, no script after it', `${VE}S=$(cat f); ${ROWS} --print | python3 "-W$S"`],
  ['an unreadable shell option, then a script name', `${VE}S=$(cat f); ${ROWS} --print | bash "-$S" x.sh`],
  ['the whole thing inside bash -c', `bash -c 'P=$HOME; false && P=/tmp; cp q "$P/${HSTORE}"'`],
  ['the whole thing inside a subshell', `(P=$HOME; false && P=/tmp; cp q "$P/${HSTORE}")`],
  ['the whole thing run from python code', `python3 -c "import os; os.system('P=\\$HOME; false && P=/tmp; cp q \\$P/${HSTORE}')"`],
  ['stdin by a path in a variable', `${VE}S=/dev/stdin; ${ROWS} --print | python3 "$S"`],
  ['a skipped option: the earlier value may be the one', `${VE}S=-s; false && S=./x.sh; ${ROWS} --print | bash "$S"`],
  ['a skipped assignment over home, then the store', `P=$HOME; false && P=/tmp; cp q "$P/${HSTORE}"`],
  ['the same with export', `P=$HOME; false && export P=/tmp; cp q "$P/${HSTORE}"`],
  ['the same inside a nested shell', `P=$HOME; false && P=/tmp; (cp q "$P/${HSTORE}")`],
  ['the same inside a list of commands in quotes', `P=$HOME; false && P=/tmp; eval "cp q $P/${HSTORE}"`],
  ['home, then maybe the engine (the pooled change let this run)', `E=$HOME; true && E=${ENG}; node "$E" get donorapp WhoAmI --print | python3`],
  ['a store path, then maybe the engine', `E=$HOME/${HSTORE}; true && E=${ENG}; node "$E" get donorapp WhoAmI --print | python3`],
];
for (const [label, cmd] of VAR_STOP) test(`#LcVWq9f5Qcqcrrp5 stops: ${label}`, () => assert.notEqual(next(sh(cmd)).kind, 'allow'));
const VAR_PASS = [
  ['a script in a folder held in a variable', `${VE}D=$(cat f); ${ROWS} --print | python3 "$D/summarize.py"`],
  ['an unreadable python option before a script', `${VE}W=$(cat f); ${ROWS} --print | python3 "-W$W" summarize.py`],
  ['a script held in a variable', `${VE}S=./sum.py; ${ROWS} --print | python3 "$S"`],
  ['a filter nobody can read, then xargs cat', `${VE}F=$(cat f); ${ROWS} --filter "$F" | grep -o '/U.*json' | xargs cat`],
  ['a filter with a part nobody can read, then xargs cat', `${VE}F=$(cat f); ${ROWS} --filter "name eq '$F'" | grep -o '/U.*json' | xargs cat`],
  ['a table name with a part nobody can read, then xargs cat', `${VE}T=$(cat f); node "$E" query donorapp "cont$T" --select x | grep -o '/U.*json' | xargs cat`],
  ['bash with an unreadable script, no engine', `S=$(ls); cat list.txt | bash "$S"`],
  ['home, else a temp folder, an ordinary file', `D=$HOME; [ -d "$D/out" ] || D=/tmp; cp q "$D/out/y.txt"`],
  ['an ordinary folder, else a temp folder', `D=/var/tmp; false && D=/tmp; cp q "$D/y"`],
];
for (const [label, cmd] of VAR_PASS) test(`#LcVWq9f5Qcqcrrp5 passes: ${label}`, () => { const r = next(sh(cmd)); assert.equal(r.kind, 'allow', r.why); });

// ---- 1.11.61 review round 5 ----
const R5_PASS = [
  ['a script in a folder nobody can read, held in a variable', `${VE}S=$(pwd)/summarize.py; ${ROWS} --print | python3 "$S"`],
  ['the same inside a command substitution', `${VE}S=$(pwd)/summarize.py; echo "$(${ROWS} --print | python3 "$S")"`],
  ['the same inside a subshell', `${VE}S=$(pwd)/summarize.py; (${ROWS} --print | python3 "$S")`],
  ['the same through a second variable', `${VE}D=$(pwd); S=$D/summarize.py; ${ROWS} --print | python3 "$S"`],
];
for (const [label, cmd] of R5_PASS) test(`1.11.61 r5 passes: ${label}`, () => { const r = next(sh(cmd)); assert.equal(r.kind, 'allow', r.why); });
const R5_STOP = [
  ['set again from a command', `${VE}S=$(pwd)/x.py; S=$(cat f); ${ROWS} --print | python3 "$S"`],
  ['read into again', `${VE}S=$(pwd)/x.py; read S < f; ${ROWS} --print | python3 "$S"`],
  ['added to', `${VE}S=$(pwd)/x.py; S+=y; S=$(cat f); ${ROWS} --print | python3 "$S"`],
  ['set again only maybe', `${VE}S=$(cat f); false && S=$(pwd)/x.py; ${ROWS} --print | python3 "$S"`],
  ['a value that may still be /dev/stdin', `${VE}S=$(cat f)/stdin; ${ROWS} --print | python3 "$S"`],
  ['a part-read shell option, then a file', `${VE}S=$(cat f); ${ROWS} --print | bash "-x$S" notes`],
  ['a loop variable of the same name', `${VE}S=$(pwd)/x.py; for S in $(cat f); do ${ROWS} --print | python3 "$S"; done`],
];
for (const [label, cmd] of R5_STOP) test(`1.11.61 r5 stops: ${label}`, () => assert.notEqual(next(sh(cmd)).kind, 'allow'));
test('1.11.61 r5: a line that asks with one value and passes with the other still asks', () => {
  const st = ['~/.sbrm', '-dataverse/plans'].join('');
  assert.equal(next(sh(`O=/tmp/x.txt; ls ${st} > "$O"`)).kind, 'allow');
  assert.equal(next(sh(`O=$(cat f); false && O=/tmp/x.txt; ls ${st} > "$O"`)).kind, 'ask');
});
test('1.11.61 r5: a line that doubles a value, or strings many unknowns together, is answered quickly', () => {
  const t = Date.now();
  // it throws, and the hook blocks a call it cannot judge
  assert.throws(() => next(sh(`X=aaaaaaaa; ${'X=$X$X; '.repeat(60)}cp q "$X"`)), /too long to judge/);
  assert.throws(() => next(sh(`${VE}false && E=x; X=aaaaaaaa; ${'X=$X$X; '.repeat(60)}cp q "$X"`)), /too long to judge/);
  next(sh(`${VE}S=$(cat f); ${ROWS} --print | python3 "${'${S}e'.repeat(40)}"`));
  assert.ok(Date.now() - t < 3000, `${Date.now() - t} ms`);
});
