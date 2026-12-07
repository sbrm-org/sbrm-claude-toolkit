'use strict';
// The flow writer on a Mac (1.11.50, 12/4/26): lib/flowwriter.js with platform 'darwin' routes the raw step (the
// public certificate, the RS256 signature) to lib/flowwriter_darwin.js, which runs the shipped Swift helper through
// /usr/bin/swift. Everything runs on FAKES: a fake helper (it signs with a key pair made here), a fake certificate
// parser and a fake Entra / Dataverse. The real effects are replaced with throwers FIRST, so no test can reach swift,
// pwsh.exe, a keychain or the network. What these tests cannot prove: that it works on a real Mac (Daian's
// mac-check.js did, for the helper) or that Entra accepts the certificate (Part 7).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sbrmdv-flowwriter-mac-'));
process.env.SBRM_DV_HOME = path.join(HOME, 'store');

const FW = require('../lib/flowwriter');
FW.IO.run = () => { throw new Error('a test reached a real spawn'); };
FW.IO.https = () => { throw new Error('a test reached the real network'); };
FW.IO.x509 = () => { throw new Error('a test parsed a real certificate'); };

const TENANT = 'a0000000-0000-4000-8000-0000000000e1';
const CLIENT = 'eaa26ed7-a83f-4676-92ad-620a9c6081dc';
const HOST = 'https://dev.invalid';
const TOKEN_URL = `https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/token`;
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const OTHER = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const DER = Buffer.from('FAKE-MAC-CERTIFICATE-DER-for-the-flow-writer-tests');
const THUMB = crypto.createHash('sha1').update(DER).digest('hex').toUpperCase();
const HELPER_BYTES = fs.readFileSync(FW.MAC_HELPER_SOURCE);
const HELPER_PATH = '/Users/daian/.sbrm-dataverse/bin/flowwriter-keychain.swift';
const SHIPPED = '/Users/daian/.claude/plugins/sbrm-toolkit/dataverse/engine/mac/flowwriter-keychain.swift'; // the release's copy
const LOCKED = 'EXTRACTABLE=false\nCLEAR_EXPORT=refused\nWRAPPED_EXPORT=refused (-25316)\n';
const HELPER = { path: HELPER_PATH, sha256: FW.MAC_HELPER_SHA256, protocol: 1 };
const CFG = { tenant: TENANT, client: CLIENT, thumbprint: THUMB, helper: HELPER };
const SENTINEL = 'SENTINELtokenSignature0123456789abcdef';
const b64url = (s) => Buffer.from(s).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const fromB64url = (s) => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');

// One fake Mac: what the helper (run by swift), Entra and Dataverse do, and a record of every spawn and request.
function mac(over = {}) {
  const w = { spawns: [], requests: [], now: Date.now(), der: over.der || DER, signWith: over.signWith || privateKey, protocol: over.protocol || '1', file: over.file || HELPER_BYTES, helperStderr: over.helperStderr || null, exportOut: over.exportOut === undefined ? LOCKED : over.exportOut };
  w.io = {
    platform: 'darwin',
    now: () => w.now,
    x509: (der) => ({ raw: Buffer.from(der), publicKey }),
    readFile: (p) => { if (p !== HELPER_PATH && p !== SHIPPED) throw Object.assign(new Error('nope'), { code: 'ENOENT' }); return w.file; },
    run(cmd, args, opts) {
      w.spawns.push({ cmd, args: [...args], input: opts.input });
      if (cmd !== '/usr/bin/swift') return { status: 1, stdout: '', stderr: `unexpected program ${cmd}` };
      const [, , script, verb, ...rest] = args;
      if (script !== HELPER_PATH && script !== SHIPPED) return { status: 1, stdout: '', stderr: 'unexpected helper path' };
      if (w.helperStderr) return { status: 1, stdout: `SIG=${'A'.repeat(40)}\n`, stderr: w.helperStderr };
      if (verb === 'version') return { status: 0, stdout: `PROTOCOL=${w.protocol}\n`, stderr: '' };
      if (rest[1] !== THUMB) return { status: 1, stdout: '', stderr: 'flowwriter-keychain: no identity with that thumbprint' };
      if (verb === 'cert') return { status: 0, stdout: `CERT=${w.der.toString('base64')}\nNOTAFTER=2027-12-04T20:00:00Z\nPROTOCOL=${w.protocol}\n`, stderr: '' };
      if (verb === 'export-check') return { status: 0, stdout: w.exportOut, stderr: '' };
      if (verb === 'sign') {
        const sig = crypto.sign('sha256', Buffer.from(String(opts.input), 'ascii'), w.signWith);
        w.lastSig = sig.toString('base64');
        return { status: 0, stdout: `SIG=${w.lastSig}\n`, stderr: '' };
      }
      return { status: 1, stdout: '', stderr: 'unexpected verb' };
    },
    async https(req) {
      w.requests.push({ ...req });
      if (req.url === TOKEN_URL) {
        const form = Object.fromEntries(new URLSearchParams(req.body));
        const [h, p, s] = String(form.client_assertion).split('.');
        w.assertion = { header: JSON.parse(fromB64url(h).toString('utf8')), verifies: crypto.verify('sha256', Buffer.from(`${h}.${p}`, 'ascii'), publicKey, fromB64url(s)) };
        const claims = { tid: TENANT, appid: CLIENT, aud: `${HOST}/`, idtyp: 'app', oid: 'aaaaaaaa-0000-4000-8000-0000000f1e01', exp: Math.floor(w.now / 1000) + 3600 };
        const token = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64url(JSON.stringify(claims))}.${SENTINEL}`;
        return { status: 200, text: JSON.stringify({ token_type: 'Bearer', expires_in: 3599, access_token: token }) };
      }
      if (req.url === `${HOST}/api/data/v9.2/WhoAmI`) return { status: 200, text: JSON.stringify({ UserId: 'u' }) };
      throw new Error(`fake Mac: unexpected url ${req.url}`);
    },
  };
  return w;
}
const fw = (w, cfg = CFG) => FW.client(HOST, { config: cfg, io: w.io });

test('the shipped helper is the exact file Daian\'s real-Mac check passed with, and git will not convert it', () => {
  assert.equal(crypto.createHash('sha256').update(HELPER_BYTES).digest('hex'), FW.MAC_HELPER_SHA256);
  assert.equal(FW.MAC_HELPER_SHA256, 'ae0b2a1657023e49802c15c708b8efc8a6387a89462191a2795ccf994023ecfa');
  const ga = fs.readFileSync(path.join(__dirname, '..', '..', '..', '.gitattributes'), 'utf8');
  assert.match(ga, /^dataverse\/engine\/mac\/flowwriter-keychain\.swift -text$/m);
});

test('a Mac signs in through the helper: swift runs it, the assertion verifies, nothing reaches PowerShell', async () => {
  const w = mac();
  const who = await fw(w).whoAmI();
  assert.deepEqual(who, { UserId: 'u' });
  assert.ok(w.spawns.length >= 2 && w.spawns.every((s) => s.cmd === '/usr/bin/swift'));
  assert.deepEqual(w.spawns.map((s) => s.args[3]), ['cert', 'sign']);
  assert.deepEqual(w.spawns[1].args.slice(4), ['--thumbprint', THUMB, '--alg', 'RS256']);
  assert.equal(w.assertion.verifies, true);
  assert.ok(w.assertion.header['x5t#S256'] && w.assertion.header.x5t);
  // the text to sign went on standard input, never in an argument
  assert.ok(!w.spawns[1].args.some((a) => a.includes('.')) || w.spawns[1].args.every((a) => !/^eyJ/.test(a)));
  assert.match(String(w.spawns[1].input), /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
});

test('a stored helper that is not this release\'s pin is refused before anything starts', async () => {
  const w = mac();
  const stale = { ...CFG, helper: { ...HELPER, sha256: 'b'.repeat(64) } };
  await assert.rejects(fw(w, stale).whoAmI(), /not the one this toolkit release ships.*run flowwriter setup again/);
  assert.equal(w.spawns.length, 0);
  assert.equal(w.requests.length, 0);
});

test('a helper changed on disk since setup is refused before swift starts', async () => {
  const w = mac({ file: Buffer.from('// edited by hand\n') });
  await assert.rejects(fw(w).whoAmI(), /changed or replaced/);
  assert.equal(w.spawns.length, 0);
  assert.equal(w.requests.length, 0);
});

test('a signature from another key is refused before Entra is asked', async () => {
  const w = mac({ signWith: OTHER.privateKey });
  await assert.rejects(fw(w).whoAmI(), /signature the Mac keychain returned does not verify/);
  assert.equal(w.requests.length, 0);
});

test('a certificate that is not the configured thumbprint is refused', async () => {
  const w = mac();
  const other = Buffer.from('ANOTHER-CERT');
  const cfg = { ...CFG, thumbprint: crypto.createHash('sha1').update(other).digest('hex').toUpperCase() };
  w.der = DER; // the helper answers for THUMB only, so ask it for THUMB but expect another
  const io = { ...w.io, run: (cmd, args, opts) => w.io.run(cmd, args.map((a) => (a === cfg.thumbprint ? THUMB : a)), opts) };
  await assert.rejects(FW.client(HOST, { config: cfg, io }).whoAmI(), /the certificate the Mac keychain returned is not the one/);
});

test('a helper refusal is reported in its own words and never carries a signature it printed', async () => {
  const w = mac({ helperStderr: 'flowwriter-keychain: refusing to sign (errSecInteractionNotAllowed)' });
  let msg = '';
  try { await fw(w).whoAmI(); } catch (e) { msg = e.message; }
  assert.match(msg, /refusing to sign/);
  assert.ok(!msg.includes('A'.repeat(40)));
});

test('settings: a Mac needs the helper entry; Windows ignores one', () => {
  const base = { tenant: TENANT, client: CLIENT, thumbprint: THUMB };
  assert.deepEqual(FW.validConfig(base), []);
  assert.deepEqual(FW.validConfig({ ...base, helper: { junk: 1 } }), []);
  assert.match(FW.validConfig(base, { onMac: true }).join(), /Mac helper entry/);
  assert.deepEqual(FW.validConfig({ ...base, helper: HELPER }, { onMac: true }), []);
  assert.match(FW.validConfig({ ...base, helper: { ...HELPER, path: 'relative/x.swift' } }, { onMac: true }).join(), /Mac helper entry/);
  assert.match(FW.validConfig({ ...base, helper: { ...HELPER, protocol: 2 } }, { onMac: true }).join(), /Mac helper entry/);
});

test('settings round trip on a Mac keeps the helper; on Windows none is stored', () => {
  const macIo = { platform: 'darwin' };
  FW.saveConfig({ tenant: TENANT, client: CLIENT, thumbprint: THUMB, helper: HELPER }, { io: macIo });
  const back = FW.loadConfig({ io: macIo });
  assert.deepEqual(back.helper, HELPER);
  assert.match(JSON.parse(fs.readFileSync(FW.configFile(), 'utf8'))._note, /login-keychain/);
  assert.throws(() => FW.saveConfig({ tenant: TENANT, client: CLIENT, thumbprint: THUMB }, { io: macIo }), /Mac helper entry/);
  FW.saveConfig({ tenant: TENANT, client: CLIENT, thumbprint: THUMB, helper: HELPER }, { io: { platform: 'win32' } });
  const win = JSON.parse(fs.readFileSync(FW.configFile(), 'utf8'));
  assert.equal(win.helper, undefined);
  assert.equal(FW.loadConfig({ io: { platform: 'win32' } }).helper, undefined);
  // a Mac reading Windows-style settings (no helper) says to run setup again
  assert.throws(() => FW.loadConfig({ io: macIo }), /damaged.*Mac helper entry.*Run flowwriter setup again/);
});

test('installMacHelper copies the pinned helper into the store\'s bin folder and reads it back', () => {
  const h = FW.installMacHelper({});
  assert.equal(h.sha256, FW.MAC_HELPER_SHA256);
  assert.equal(h.protocol, 1);
  assert.equal(path.dirname(h.path), path.join(process.env.SBRM_DV_HOME, 'bin'));
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(h.path)).digest('hex'), FW.MAC_HELPER_SHA256);
  assert.ok(!fs.readdirSync(path.dirname(h.path)).some((f) => f.endsWith('.tmp')));
});

test('installMacHelper refuses a shipped helper that is not the pinned one, and writes nothing', () => {
  const before = fs.existsSync(path.join(process.env.SBRM_DV_HOME, 'bin')) ? fs.readdirSync(path.join(process.env.SBRM_DV_HOME, 'bin')).length : 0;
  assert.throws(() => FW.installMacHelper({ io: { readFile: () => Buffer.from('// not it\n') } }), /not the one this release was tested with/);
  const after = fs.existsSync(path.join(process.env.SBRM_DV_HOME, 'bin')) ? fs.readdirSync(path.join(process.env.SBRM_DV_HOME, 'bin')).length : 0;
  assert.equal(after, before);
});

test('status (doctor) on a Mac runs the helper\'s version, reads the certificate, then signs the fixed probe and drops it', () => {
  const w = mac();
  const st = FW.status({ config: CFG, io: w.io, nowMs: Date.parse('2026-12-04T00:00:00Z') });
  assert.equal(st.set_up, true);
  assert.equal(st.error, undefined);
  assert.equal(st.notAfter, '2027-12-04T20:00:00.000Z');
  assert.ok(st.days > 360);
  assert.deepEqual(w.spawns.map((s) => s.args[3]), ['version', 'cert', 'sign']);
  // review F8 (Dylan 12/7/26): the probe is the fixed text, not an assertion, and its signature goes nowhere
  assert.equal(w.spawns[2].input, 'sbrm-doctor-probe.not-an-assertion');
  for (const part of String(w.spawns[2].input).split('.')) assert.throws(() => JSON.parse(fromB64url(part).toString('utf8')));
  assert.ok(w.lastSig && !JSON.stringify(st).includes(w.lastSig));
  assert.equal(w.requests.length, 0);
});

test('status on a Mac reports a keychain that signs with the wrong key, or refuses to sign, without the signature', () => {
  const w = mac({ signWith: OTHER.privateKey });
  const st = FW.status({ config: CFG, io: w.io });
  assert.match(st.error, /did not sign a test text: the signature the Mac keychain returned does not verify/);
  assert.ok(!st.error.includes(w.lastSig));
  assert.equal(st.notAfter, undefined);
  // the helper itself refusing at sign (e.g. a keychain that will not let swift use the key): version and cert answer
  const w2 = mac();
  const run = w2.io.run;
  w2.io.run = (cmd, args, opts) => (args[3] === 'sign' ? { status: 1, stdout: `SIG=${'A'.repeat(40)}\n`, stderr: 'flowwriter-keychain: macOS did not sign with the flow writer\'s key: errSecInteractionNotAllowed' } : run(cmd, args, opts));
  const st2 = FW.status({ config: CFG, io: w2.io });
  assert.match(st2.error, /did not sign a test text: .*errSecInteractionNotAllowed/);
  assert.ok(!st2.error.includes('A'.repeat(40)));
});

test('status keeps "Run flowwriter setup again" for a damaged settings file at a real path (review F9)', () => {
  fs.mkdirSync(path.dirname(FW.configFile()), { recursive: true });
  fs.writeFileSync(FW.configFile(), JSON.stringify({ tenant: TENANT, client: CLIENT, thumbprint: THUMB }), 'utf8');
  assert.ok(FW.configFile().length > 40);
  const st = FW.status({ io: mac().io });
  assert.match(st.error, /Mac helper entry .*Run flowwriter setup again\.\)$/);
});

// flowwriter setup (review F1 + F4, Dylan 12/7/26): the values first, then the key through the SHIPPED helper, then the copy.
const binDir = () => path.join(process.env.SBRM_DV_HOME, 'bin');
const clean = () => { fs.rmSync(binDir(), { recursive: true, force: true }); fs.rmSync(FW.configFile(), { force: true }); };
const written = () => ({ bin: fs.existsSync(binDir()) ? fs.readdirSync(binDir()) : [], config: fs.existsSync(FW.configFile()) });

test('setup on a Mac refuses bad values before anything runs or is written', () => {
  clean();
  const w = mac();
  let err;
  try { FW.setupMac({ tenant: 'x', client: CLIENT, thumbprint: THUMB }, { io: w.io, source: SHIPPED }); } catch (e) { err = e; }
  assert.equal(err && err.usage, true);
  assert.match(err.message, /tenant id is not a GUID/);
  assert.equal(w.spawns.length, 0);
  assert.deepEqual(written(), { bin: [], config: false });
});

test('setup on a Mac refuses an exportable key, an unknown answer or a missing key, and writes nothing', () => {
  for (const [exportOut, why] of [
    ['EXTRACTABLE=true\nCLEAR_EXPORT=ALLOWED\nWRAPPED_EXPORT=ALLOWED\n', /extractable true, clear export ALLOWED/],
    ['EXTRACTABLE=false\nCLEAR_EXPORT=refused\nWRAPPED_EXPORT=ALLOWED\n', /wrapped export ALLOWED/],
    ['EXTRACTABLE=false\nCLEAR_EXPORT=ALLOWED\nWRAPPED_EXPORT=refused (-25316)\n', /clear export ALLOWED/],
    ['EXTRACTABLE=unknown\nCLEAR_EXPORT=refused\nWRAPPED_EXPORT=refused (-25316)\n', /extractable unknown/],
    ['', /extractable unknown, clear export unknown, wrapped export unknown/],
  ]) {
    clean();
    const w = mac({ exportOut });
    let err;
    try { FW.setupMac({ tenant: TENANT, client: CLIENT, thumbprint: THUMB }, { io: w.io, source: SHIPPED }); } catch (e) { err = e; }
    assert.ok(err && !err.usage, `refused: ${exportOut}`);
    assert.match(err.message, /is not locked in this Mac's keychain/);
    assert.match(err.message, why);
    assert.deepEqual(w.spawns.map((s) => [s.args[2], s.args[3]]), [[SHIPPED, 'export-check']]);
    assert.deepEqual(written(), { bin: [], config: false });
  }
  clean();
  const other = crypto.createHash('sha1').update(Buffer.from('NO-SUCH-KEY')).digest('hex').toUpperCase();
  assert.throws(() => FW.setupMac({ tenant: TENANT, client: CLIENT, thumbprint: other }, { io: mac().io, source: SHIPPED }), /could not be checked in the login keychain: .*no identity with that thumbprint/);
  assert.deepEqual(written(), { bin: [], config: false });
});

test('setup on a Mac with a locked key checks it through the shipped helper, then copies the helper and saves', () => {
  clean();
  const w = mac();
  const saved = FW.setupMac({ tenant: TENANT.toUpperCase(), client: CLIENT, thumbprint: THUMB.toLowerCase() }, { io: w.io, source: SHIPPED });
  assert.deepEqual(w.spawns.map((s) => [s.args[2], s.args[3], s.args[5]]), [[SHIPPED, 'export-check', THUMB]]);
  assert.equal(saved.helper.path, path.join(binDir(), 'flowwriter-keychain.swift'));
  assert.equal(crypto.createHash('sha256').update(fs.readFileSync(saved.helper.path)).digest('hex'), FW.MAC_HELPER_SHA256);
  const back = FW.loadConfig({ io: w.io });
  assert.deepEqual(back.helper, saved.helper);
  assert.equal(back.tenant, TENANT);
  assert.equal(back.thumbprint, THUMB);
});

test('setupMac is for a Mac only: on Windows it refuses before anything runs or is written', () => {
  clean();
  const io = { platform: 'win32', run: () => { throw new Error('setupMac on Windows spawned something'); } };
  assert.throws(() => FW.setupMac({ tenant: TENANT, client: CLIENT, thumbprint: THUMB }, { io }), /for a Mac only/);
  assert.deepEqual(written(), { bin: [], config: false });
});

test('setup on a Mac that copied the helper and then could not save says so (.copied), so the refusal is not "nothing written"', () => {
  clean();
  fs.mkdirSync(FW.configFile(), { recursive: true }); // a folder where the settings file goes: the save's rename fails
  let err;
  try { FW.setupMac({ tenant: TENANT, client: CLIENT, thumbprint: THUMB }, { io: mac().io, source: SHIPPED }); } catch (e) { err = e; }
  fs.rmSync(FW.configFile(), { recursive: true, force: true });
  assert.ok(err && err.copied === true && !err.usage);
  assert.match(err.message, /the helper was copied to .*flowwriter-keychain\.swift, but the settings were not saved/);
  assert.deepEqual(written().bin, ['flowwriter-keychain.swift']);
  // a refusal before the copy carries no .copied
  clean();
  let before;
  try { FW.setupMac({ tenant: TENANT, client: CLIENT, thumbprint: THUMB }, { io: mac({ exportOut: '' }).io, source: SHIPPED }); } catch (e) { before = e; }
  assert.ok(before && !before.copied);
});

test('status on Windows keeps its 1.11.49 cut at 160 characters (its messages unchanged); a Mac gets 300', () => {
  fs.mkdirSync(path.dirname(FW.configFile()), { recursive: true });
  fs.writeFileSync(FW.configFile(), '{ not json', 'utf8');
  const win = FW.status({ io: { platform: 'win32' } });
  const inner = /^its settings could not be read \((.*)\)$/s.exec(win.error)[1];
  assert.equal(inner.length, 160);
  const onMac = FW.status({ io: mac().io });
  assert.ok(/^its settings could not be read \((.*)\)$/s.exec(onMac.error)[1].length > 160);
  fs.rmSync(FW.configFile(), { force: true });
});

test('status on a Mac reports a helper that answers another protocol, or is stale, as an error', () => {
  const st = FW.status({ config: CFG, io: mac({ protocol: '2' }).io });
  assert.match(st.error, /answered protocol 2, not 1/);
  const stale = FW.status({ config: { ...CFG, helper: { ...HELPER, sha256: 'c'.repeat(64) } }, io: mac().io });
  assert.match(stale.error, /run flowwriter setup again/);
});
