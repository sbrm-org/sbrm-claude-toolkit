'use strict';
// node --test flowwriter_darwin.test.js   (no Keychain, no Swift, no Mac: io.run is a fake that plays the helper)
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const { fetchCertificate, rawSign } = require('../lib/flowwriter_darwin');

const HELPER_BYTES = Buffer.from('// pretend helper source\n');
const HELPER_SHA = crypto.createHash('sha256').update(HELPER_BYTES).digest('hex');
const T = 'ab'.repeat(20);
const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const INPUT = 'eyJhbGciOiJSUzI1NiJ9.eyJpc3MiOiJ4In0';
const SIG = crypto.sign('sha256', Buffer.from(INPUT), privateKey);
const DER = Buffer.from('not really a certificate, the shared half parses it');

const settings = (over = {}) => ({ tenant: 't', client: 'c', thumbprint: T, helper: { path: '/Users/x/.sbrm-dataverse/bin/flowwriter-keychain.swift', sha256: HELPER_SHA, protocol: 1 }, ...over });

function fakeIo(answer, { file = HELPER_BYTES } = {}) {
  const calls = [];
  return {
    calls,
    readFile: (p) => { if (file === null) throw Object.assign(new Error('nope'), { code: 'ENOENT' }); return file; },
    run: (cmd, args, opts) => { calls.push({ cmd, args, opts }); return typeof answer === 'function' ? answer(cmd, args, opts) : answer; },
  };
}
const ok = (stdout) => ({ status: 0, stdout, stderr: '' });

test('fetchCertificate: runs /usr/bin/swift on the helper with cert --thumbprint, returns der and an ISO end date', () => {
  const io = fakeIo(ok(`CERT=${DER.toString('base64')}\nNOTAFTER=2027-12-04T18:00:00Z\nPROTOCOL=1\n`));
  const r = fetchCertificate(io, settings());
  assert.deepStrictEqual(r.der, DER);
  assert.strictEqual(r.notAfter, '2027-12-04T18:00:00.000Z');
  assert.strictEqual(io.calls.length, 1);
  assert.strictEqual(io.calls[0].cmd, '/usr/bin/swift');
  assert.deepStrictEqual(io.calls[0].args, ['-swift-version', '5', settings().helper.path, 'cert', '--thumbprint', T.toUpperCase()]);
  assert.strictEqual(io.calls[0].opts.input, '');
  assert.ok(io.calls[0].opts.timeout > 0);
});

test('rawSign: the text goes on standard input and in no argument; the signature comes back as bytes', () => {
  const io = fakeIo(ok(`SIG=${SIG.toString('base64')}\n`));
  const sig = rawSign(io, settings(), INPUT);
  assert.deepStrictEqual(sig, SIG);
  assert.strictEqual(io.calls[0].opts.input, INPUT);
  assert.ok(!io.calls[0].args.some((a) => a.includes(INPUT)));
  assert.deepStrictEqual(io.calls[0].args.slice(3), ['sign', '--thumbprint', T.toUpperCase(), '--alg', 'RS256']);
});

test('helper file missing: says so and starts nothing', () => {
  const io = fakeIo(ok(''), { file: null });
  assert.throws(() => rawSign(io, settings(), INPUT), /helper was not found at \/Users\/x\/.sbrm-dataverse\/bin\/flowwriter-keychain\.swift: run flowwriter setup again$/);
  assert.strictEqual(io.calls.length, 0);
});

test('helper file unreadable: says so with its code and the fix (1.11.51), starts nothing', () => {
  const io = fakeIo(ok(''));
  io.readFile = () => { throw Object.assign(new Error('nope'), { code: 'EACCES' }); };
  assert.throws(() => fetchCertificate(io, settings()), /helper at \/Users\/x\/.sbrm-dataverse\/bin\/flowwriter-keychain\.swift could not be read \(EACCES\): run flowwriter setup again$/);
  assert.strictEqual(io.calls.length, 0);
});

test('helper file changed: refused, starts nothing', () => {
  const io = fakeIo(ok(''), { file: Buffer.from('// edited\n') });
  assert.throws(() => fetchCertificate(io, settings()), /not the one its settings name/);
  assert.strictEqual(io.calls.length, 0);
});

test('settings without a valid helper entry or thumbprint: refused, starts nothing', () => {
  for (const bad of [settings({ helper: undefined }), settings({ helper: { path: 'relative.swift', sha256: HELPER_SHA, protocol: 1 } }),
    settings({ helper: { path: '/a.swift', sha256: 'abc', protocol: 1 } }), settings({ helper: { path: '/a.swift', sha256: HELPER_SHA, protocol: 2 } }),
    settings({ thumbprint: 'xyz' })]) {
    const io = fakeIo(ok(''));
    assert.throws(() => rawSign(io, bad, INPUT));
    assert.strictEqual(io.calls.length, 0);
  }
});

test('helper answers another protocol: refused', () => {
  const io = fakeIo(ok(`CERT=${DER.toString('base64')}\nNOTAFTER=2027-12-04T18:00:00Z\nPROTOCOL=2\n`));
  assert.throws(() => fetchCertificate(io, settings()), /protocol 2, not 1/);
});

test('no certificate or no end date: refused', () => {
  assert.throws(() => fetchCertificate(fakeIo(ok('NOTAFTER=2027-12-04T18:00:00Z\nPROTOCOL=1\n')), settings()), /no certificate/);
  assert.throws(() => fetchCertificate(fakeIo(ok(`CERT=${DER.toString('base64')}\nPROTOCOL=1\n`)), settings()), /no end date/);
});

test('empty signature: refused', () => {
  assert.throws(() => rawSign(fakeIo(ok('SIG=\n')), settings(), INPUT), /returned no signature/);
  assert.throws(() => rawSign(fakeIo(ok('')), settings(), INPUT), /returned no signature/);
});

test('helper exits non-zero: its own reason, trimmed; never its standard output, the signature or the signed text', () => {
  const sigB64 = SIG.toString('base64');
  const io = fakeIo({ status: 1, stdout: `SIG=${sigB64}\n`, stderr: `probe.swift:9:1: warning: 'x' was deprecated\n  9 |  code\n    |  \`- warning\nflowwriter-keychain: macOS did not sign with the flow writer's key: ${'x'.repeat(400)}\n` });
  let err;
  try { rawSign(io, settings(), INPUT); } catch (e) { err = e; }
  assert.ok(err instanceof Error);
  assert.match(err.message, /^the flow writer's helper refused: flowwriter-keychain: macOS did not sign/);
  assert.ok(!err.message.includes('warning'));
  assert.ok(!err.message.includes(sigB64.slice(0, 20)));
  assert.ok(!err.message.includes(INPUT));
  assert.ok(err.message.length < 360);
  assert.deepStrictEqual(Object.keys(err), []);
});

test('timeout: says a keychain dialog may have been waiting, nothing signed', () => {
  const io = fakeIo({ status: null, signal: 'SIGTERM', stdout: '', stderr: '', error: Object.assign(new Error('spawnSync /usr/bin/swift ETIMEDOUT'), { code: 'ETIMEDOUT' }) });
  assert.throws(() => rawSign(io, settings(), INPUT), /did not answer within 60 seconds; macOS may have been waiting on a keychain dialog/);
});

test('killed by the system (ThreatLocker): says so', () => {
  const io = fakeIo({ status: null, signal: 'SIGKILL', stdout: '', stderr: '' });
  assert.throws(() => fetchCertificate(io, settings()), /stopped by the system \(SIGKILL\).*ThreatLocker/);
});

test('swift missing: says how to install it', () => {
  const io = fakeIo({ error: Object.assign(new Error('spawnSync /usr/bin/swift ENOENT'), { code: 'ENOENT' }) });
  assert.throws(() => fetchCertificate(io, settings()), /swift tool was not found at \/usr\/bin\/swift.*xcode-select --install/);
});

test('exports exactly the four functions (helperVersion for doctor, exportCheck for setup, added at integration, 1.11.50)', () => {
  assert.deepStrictEqual(Object.keys(require('../lib/flowwriter_darwin')).sort(), ['exportCheck', 'fetchCertificate', 'helperVersion', 'rawSign']);
});

test('helperVersion: runs `version` on the hash-checked helper and returns the protocol it answers', () => {
  const { helperVersion } = require('../lib/flowwriter_darwin');
  const io = fakeIo(ok('PROTOCOL=1\n'));
  assert.strictEqual(helperVersion(io, settings()), 1);
  assert.deepStrictEqual(io.calls[0].args, ['-swift-version', '5', settings().helper.path, 'version']);
  assert.throws(() => helperVersion(fakeIo(ok('PROTOCOL=2\n')), settings()), /answered protocol 2, not 1/);
  assert.throws(() => helperVersion(fakeIo(ok('PROTOCOL=1\n'), { file: Buffer.from('changed') }), settings()), /changed or replaced/);
});

test('exportCheck: runs `export-check --thumbprint` on the hash-checked helper and returns its three answers as words', () => {
  const { exportCheck } = require('../lib/flowwriter_darwin');
  const io = fakeIo(ok('EXTRACTABLE=false\nCLEAR_EXPORT=refused\nWRAPPED_EXPORT=refused (-25316)\n'));
  assert.deepStrictEqual(exportCheck(io, settings()), { extractable: 'false', clear: 'refused', wrapped: 'refused (-25316)' });
  assert.deepStrictEqual(io.calls[0].args, ['-swift-version', '5', settings().helper.path, 'export-check', '--thumbprint', T.toUpperCase()]);
  assert.deepStrictEqual(exportCheck(fakeIo(ok('')), settings()), { extractable: '', clear: '', wrapped: '' });
  assert.throws(() => exportCheck(fakeIo(ok(''), { file: Buffer.from('changed') }), settings()), /changed or replaced/);
});
