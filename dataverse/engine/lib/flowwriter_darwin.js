'use strict';
// flowwriter_darwin.js   (Node built-ins only; no network; writes nothing to disk)
// The Mac half of the flow writer's signing, for README_FIRST.md Part 5b (flow-writer-mac-signer-handoff), 12/4/26.
//
// The raw platform-specific half: fetchCertificate and rawSign (Daian's Part 5b), plus helperVersion (the health check,
// Dylan's answer to question 5, 12/4/26) and exportCheck (setup refuses an exportable key, Dylan 12/7/26, review F1).
// The shared half lives in flowwriter.js readCertificate / signAssertion (parse the DER, check its SHA-1 against the
// thumbprint, x5t / x5t#S256, refuse a non-JWT signingInput, verify the signature against the certificate before use).
// None of that is done here.
//
// The helper is a Swift SCRIPT run by Apple's own interpreter, /usr/bin/swift (not a compiled program: ThreatLocker
// kills unapproved binaries on SBRM Macs; Dylan 12/3/26). Settings this module needs, beyond tenant/client/thumbprint:
//   settings.helper = { path: "<absolute path of flowwriter-keychain.swift>", sha256: "<64 hex of that file>", protocol: 1 }
// The file is hashed before EVERY run and nothing is started on a mismatch (an honest-mistake guard: a helper edited
// or replaced without `flowwriter setup` being run again).
//
// Errors are plain Errors whose message a person can act on, built from the exit status and a short trimmed piece of
// the helper's standard ERROR only. Standard output (which carries SIG=), the signature and the text that was signed
// never go into an error, and nothing raw is attached to the error object.

const crypto = require('node:crypto');
const fs = require('node:fs');

const SWIFT = '/usr/bin/swift';
const PROTOCOL = 1;
const SPAWN_MS = 60000;
const THUMBPRINT = /^[0-9a-f]{40}$/i;
const SHA256_HEX = /^[0-9a-f]{64}$/i;

function helperPath(io, settings) {
  const h = settings && settings.helper;
  if (!h || typeof h.path !== 'string' || !h.path.startsWith('/') || !SHA256_HEX.test(String(h.sha256 || '')) || h.protocol !== PROTOCOL) {
    throw new Error('the flow writer\'s Mac settings have no valid helper entry (path, sha256, protocol 1): run flowwriter setup again');
  }
  if (!THUMBPRINT.test(String(settings.thumbprint || ''))) throw new Error('refusing a certificate thumbprint that is not 40 hex characters');
  const read = io.readFile || fs.readFileSync;
  let bytes;
  try { bytes = read(h.path); } catch (e) {
    // Both end with the fix (1.11.51, review r2 F9): setup copies the helper again.
    if (e && e.code === 'ENOENT') throw new Error(`the flow writer's helper was not found at ${h.path}: run flowwriter setup again`);
    throw new Error(`the flow writer's helper at ${h.path} could not be read (${(e && e.code) || 'error'}): run flowwriter setup again`);
  }
  if (crypto.createHash('sha256').update(bytes).digest('hex') !== String(h.sha256).toLowerCase()) {
    throw new Error(`the flow writer's helper at ${h.path} is not the one its settings name (it was changed or replaced): run flowwriter setup again`);
  }
  return h.path;
}

// The helper's own one-line reason, without the interpreter's compile warnings, at most 300 characters.
function reason(stderr) {
  return String(stderr || '').split(/\r?\n/)
    .filter((l) => l.trim() && !/warning:|DeprecatedDeclaration|^\s*\d*\s*\|/.test(l))
    .join(' ').replace(/\s+/g, ' ').trim().slice(0, 300);
}

function runHelper(io, settings, args, input) {
  const helper = helperPath(io, settings);
  const r = io.run(SWIFT, ['-swift-version', '5', helper, ...args], { input: input === undefined ? '' : input, encoding: 'utf8', timeout: SPAWN_MS });
  if (r.error) {
    const code = r.error.code;
    if (code === 'ENOENT') throw new Error(`Apple's swift tool was not found at ${SWIFT}, so the flow writer cannot sign in on this Mac: install Apple's command-line developer tools (xcode-select --install)`);
    if (code === 'ETIMEDOUT') throw new Error(`the flow writer's helper did not answer within ${SPAWN_MS / 1000} seconds; macOS may have been waiting on a keychain dialog. Nothing was signed`);
    if (code === 'EPERM' || code === 'EACCES') throw new Error(`this Mac's security software would not start Apple's swift tool for the flow writer (${code})`);
    throw new Error(`the flow writer's helper could not be started (${code || 'error'})`);
  }
  if (r.status === null) throw new Error(`the flow writer's helper was stopped by the system (${r.signal || 'a signal'}) before it answered; security software such as ThreatLocker may have blocked it`);
  if (r.status !== 0) throw new Error(`the flow writer's helper refused: ${reason(r.stderr) || `exit ${r.status}`}`);
  const out = {};
  for (const line of String(r.stdout || '').split(/\r?\n/)) {
    const m = /^([A-Z_]+)=(.*)$/.exec(line);
    if (m) out[m[1]] = m[2].trim();
  }
  return out;
}

// The PUBLIC certificate of the key this computer's settings name. Never the private key.
//   -> { der: Buffer, notAfter: string }        notAfter as an ISO date
function fetchCertificate(io, settings) {
  const out = runHelper(io, settings, ['cert', '--thumbprint', String(settings.thumbprint).toUpperCase()]);
  if (out.PROTOCOL !== String(PROTOCOL)) throw new Error(`the flow writer's helper answered protocol ${out.PROTOCOL || 'none'}, not ${PROTOCOL}`);
  const der = Buffer.from(out.CERT || '', 'base64');
  if (!der.length) throw new Error('the flow writer\'s helper returned no certificate');
  const t = Date.parse(out.NOTAFTER || '');
  if (Number.isNaN(t)) throw new Error('the flow writer\'s helper returned no end date for the certificate');
  return { der, notAfter: new Date(t).toISOString() };
}

// The RS256 signature over the ASCII bytes of signingInput ("<header>.<payload>"), passed on standard input.
//   -> Buffer
function rawSign(io, settings, signingInput) {
  const out = runHelper(io, settings, ['sign', '--thumbprint', String(settings.thumbprint).toUpperCase(), '--alg', 'RS256'], String(signingInput));
  const sig = Buffer.from(out.SIG || '', 'base64');
  if (!sig.length) throw new Error('the flow writer\'s helper returned no signature');
  return sig;
}

// The protocol the helper answers to `version`, after the same hash check as every run (doctor, 1.11.50; Dylan's answer
// to MAC_RESULTS question 5, 12/4/26). Nothing is signed and no key is touched.
//   -> number
function helperVersion(io, settings) {
  const out = runHelper(io, settings, ['version']);
  if (out.PROTOCOL !== String(PROTOCOL)) throw new Error(`the flow writer's helper answered protocol ${out.PROTOCOL || 'none'}, not ${PROTOCOL}`);
  return PROTOCOL;
}

// What the keychain says about exporting the key this computer's settings name (the helper's `export-check` verb). The
// helper tries a clear and a wrapped export and drops whatever comes back; only the three verdicts are returned. Used by
// `flowwriter setup` on a Mac to refuse an exportable key (Dylan 12/7/26, review F1).
//   -> { extractable: string, clear: string, wrapped: string }      the helper's own words, '' when a line is missing
function exportCheck(io, settings) {
  const out = runHelper(io, settings, ['export-check', '--thumbprint', String(settings.thumbprint).toUpperCase()]);
  return { extractable: out.EXTRACTABLE || '', clear: out.CLEAR_EXPORT || '', wrapped: out.WRAPPED_EXPORT || '' };
}

module.exports = { fetchCertificate, rawSign, helperVersion, exportCheck };
