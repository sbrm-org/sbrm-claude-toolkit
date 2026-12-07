'use strict';
// The FLOW WRITER (flow_writer/PLAN.md, the T3 slice, 11/23/26; Dylan: "Daian and I can have access to make flow changes
// as app admin"). One Entra app, "SBRM Toolkit Flow Writer", has an application user in the environment, and SBRM App
// Admin's connections are shared with it ("Can use"; whether Power Automate requires the share is PLAN.md T4/T5). A flow write that Power Automate lets only the connection owner
// make is sent with THIS APP'S OWN TOKEN, so the platform's connection check judges the app (the on-behalf-of route is
// dead: Power Automate judged the signed-in token, F-1572). Everything else (plan, both re-checks, the read-back, the
// Write Log row) stays on the person's own CLI sign-in.
//
// The credential: a certificate whose private key is NON-EXPORTABLE in the person's Windows store (Cert:\CurrentUser\My),
// found by its thumbprint. The engine never holds the key: it builds the client assertion (a JWT, RS256, header with
// x5t#S256 of the certificate) and asks Windows to sign it by spawning PowerShell 7 (`pwsh.exe`, no script file,
// -NoProfile -NonInteractive -Command; NOT Windows PowerShell 5.1, which has no Cert: drive when spawned from here,
// PLAN.md T2). Then one client-credentials token request for `https://<env host>/.default`, the token's claims checked
// against the stored config and the host, and ONE request over HTTPS.
//
// Only two requests can ever go out this way (checkRoute, used by lib/write.js too): PATCH workflows(<guid>) with an
// If-Match header, and the fixed GET WhoAmI. The PATCH also needs the approval ticket here, not only in lib/write.js, so
// a caller that skips lib/write.js by mistake still needs one. That proves only that the person approved SOME change on
// this computer: it is not tied to the plan or to the flow id in the path (round 4 F8). Which flow is written is the
// apply's job (it sends `plan.component.id` and re-reads that flow). This is a check against honest mistakes, not against code
// running in the same process (it could replace the modules it loads): that is the accepted residual in PLAN.md
// ("a session running as Dylan could ask Windows to sign with the key"; review 11/30 round 2 F7).
//
// SECRETS: the token, the client assertion and its signature live in this module's memory only. They are never printed,
// logged, written to a file or put in an error or outcome: every error leaving here is scrubbed of them first. The
// tenant id, client id and thumbprint are NOT secrets (they identify, they do not authenticate); they sit in the store's
// config folder (config/flowwriter.json), written by `dataverse-write.js flowwriter setup` in the person's own terminal.
//
// Every effect (the PowerShell spawn, the HTTPS request, the clock) goes through IO below, which the tests replace: no
// test touches a certificate or the network.
//
// ON A MAC (1.11.50, 12/4/26; built by Daian's Claude, flow-writer-mac-signer-handoff Part 5, PASSED on her Mac): the
// key is a non-extractable RSA key in the login keychain, and the raw step (the public certificate, the RS256
// signature) is done by a Swift SCRIPT the toolkit ships (mac/flowwriter-keychain.swift), run by Apple's own
// /usr/bin/swift (ThreatLocker kills unapproved binaries; Dylan 12/3/26), through lib/flowwriter_darwin.js. Only that
// raw step differs: the certificate checks, x5t, the JWT-shape refusal, the signature check and the scrubbing below
// are the same code on both systems (one verify after the platform branch: review F2, 12/7/26). `flowwriter setup` on a
// Mac first checks the three values, then asks the keychain whether the key can be exported and refuses one that can
// (Dylan 12/7/26, review F1), then copies the script into the store's bin folder and records its path and SHA-256
// (Dylan's answer to MAC_RESULTS question 3); the script is hashed before every run, and a stored hash that is not this
// release's pin is refused as "run flowwriter setup again". The health check on a Mac also signs a fixed probe text and
// verifies it, so a keychain that will not sign shows up there and not at a flow change (Dylan 12/7/26, review F8).

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DataverseError } = require('./cli');
const store = require('./store');
const ticket = require('./ticket');

const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const THUMBPRINT = /^[0-9a-f]{40}$/i;
const HOST = /^https:\/\/[a-z0-9.-]+$/i;
const CONFIG_FILE = 'flowwriter.json';
const PWSH = 'pwsh.exe';
const SPAWN_MS = 60000;
const HTTP_MS = 120000;
const TOKEN_MIN_LIFE_MS = 300000; // a token with less left is refused at sign-in (round 4 F4)
const TOKEN_SEND_MS = 30000; // the one token must have this much left when the write goes, else the write is refused (round 5 F2)
const API = 'api/data/v9.2/';
const ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';
const NAME = 'SBRM Toolkit Flow Writer';
// The Mac helper this release ships, and the SHA-256 of exactly the bytes Daian's real-Mac check passed with
// (MAC_RESULTS.md Part 5, 12/4/26). A test holds the shipped file to this pin; .gitattributes keeps git from
// converting its line endings.
const MAC_HELPER_SOURCE = path.join(__dirname, '..', 'mac', 'flowwriter-keychain.swift');
const MAC_HELPER_FILE = 'flowwriter-keychain.swift';
const MAC_HELPER_SHA256 = 'ae0b2a1657023e49802c15c708b8efc8a6387a89462191a2795ccf994023ecfa';
const MAC_HELPER_PROTOCOL = 1;
const SHA256_HEX = /^[0-9a-f]{64}$/i;
const isMac = (io) => Boolean(io && io.platform === 'darwin');
const mac = () => require('./flowwriter_darwin');

// ---------- the routes ----------

// The only requests the flow writer may send (this slice: on, off and update of an existing cloud flow, and the fixed
// WhoAmI read). Anything else is refused before a token is asked for. lib/write.js calls this too.
const WORKFLOW_PATH = /^workflows\(([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\)$/i;
const IF_MATCH = /^If-Match: (?:\*|W\/"[0-9]{1,20}")$/;
function checkRoute(method, apiPath, headers = [], body) {
  const m = String(method || '').toUpperCase();
  const p = String(apiPath || '');
  const hs = Array.isArray(headers) ? headers.map(String) : null;
  if (!hs) throw new Error('refusing to send as the flow writer: the headers are not a list');
  if (m === 'GET' && p === 'WhoAmI') {
    if (hs.length || body !== undefined) throw new Error('refusing to send as the flow writer: WhoAmI is read with no headers and no body');
    return { method: 'GET', path: p, write: false };
  }
  if (m === 'PATCH' && WORKFLOW_PATH.test(p)) {
    if (hs.length !== 1 || !IF_MATCH.test(hs[0])) throw new Error('refusing to send as the flow writer: a flow PATCH carries exactly one If-Match header and nothing else');
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new Error('refusing to send as the flow writer: a flow PATCH needs a body');
    // Only what an edit, an on or an off sends (review 11/30 F4/F10; component.js bodyFor): a definition edit
    // (clientdata / description / name) OR exactly one state pair, never both, never anything else (an owner bind,
    // a category, a type). The cloud-flow (category 5) check needs a read and stays in component.js, before and after
    // the approval.
    const keys = Object.keys(body);
    const EDIT = new Set(['clientdata', 'description', 'name']);
    const isState = keys.length === 2 && ((body.statecode === 1 && body.statuscode === 2) || (body.statecode === 0 && body.statuscode === 1));
    const isEdit = keys.length > 0 && keys.every((k) => EDIT.has(k));
    if (!isState && !isEdit) throw new Error(`refusing to send as the flow writer: a flow PATCH is a definition edit (clientdata, description, name) or one turn on / off, not ${keys.join(', ').slice(0, 120) || 'an empty body'}`);
    return { method: 'PATCH', path: p, write: true };
  }
  throw new Error(`refusing to send ${m} ${p.slice(0, 80)} as the flow writer: it sends only a PATCH of one cloud flow (workflows(<id>)) and the WhoAmI read`);
}

// ---------- the stored config (non-secret) ----------

// `onMac`: a Mac's settings must also name its helper (path, sha256, protocol 1). Windows ignores any helper entry.
function validConfig(c, { onMac = false } = {}) {
  const bad = [];
  if (!c || typeof c !== 'object') return ['no config'];
  if (!GUID.test(String(c.tenant || ''))) bad.push('the tenant id is not a GUID');
  if (!GUID.test(String(c.client || ''))) bad.push('the client id is not a GUID');
  if (!THUMBPRINT.test(String(c.thumbprint || ''))) bad.push('the thumbprint is not 40 hex characters');
  if (onMac) {
    const h = c.helper;
    // path.isAbsolute: on a Mac exactly "starts with /"; it also lets the tests (run on Windows) save a store path.
    if (!h || typeof h !== 'object' || typeof h.path !== 'string' || !path.isAbsolute(h.path) || !SHA256_HEX.test(String(h.sha256 || '')) || h.protocol !== MAC_HELPER_PROTOCOL) {
      bad.push('the Mac helper entry (path, sha256, protocol 1) is missing or damaged');
    }
  }
  return bad;
}
const helperOf = (c) => (c && c.helper && typeof c.helper === 'object'
  ? { path: String(c.helper.path), sha256: String(c.helper.sha256).toLowerCase(), protocol: c.helper.protocol } : undefined);

function configFile(env) {
  return path.join(store.dir('config', env), CONFIG_FILE);
}

// The config, or null when this computer has none. A file that exists but does not hold the three values is an error,
// never silently "not set up".
function loadConfig({ env, io = IO } = {}) {
  const file = configFile(env);
  if (!fs.existsSync(file)) return null;
  let c;
  try { c = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) { throw new Error(`the flow writer's settings (${file}) cannot be read: ${e.message}. Run flowwriter setup again.`); }
  const bad = validConfig(c, { onMac: isMac(io) });
  if (bad.length) throw new Error(`the flow writer's settings (${file}) are damaged (${bad.join('; ')}). Run flowwriter setup again.`);
  // A Mac's stored helper must be THIS release's (1.11.51, pool card from review r3 F7): held here, so a flow plan, `flowwriter
  // show` and the health check refuse it with the fix, not only the sign-in after the person has approved.
  if (isMac(io) && String(c.helper.sha256).toLowerCase() !== MAC_HELPER_SHA256) {
    throw new Error(`the flow writer's settings (${file}) name a Mac helper that is not the one this toolkit release ships (it was set up by another release). Run flowwriter setup again.`);
  }
  const out = { tenant: c.tenant.toLowerCase(), client: c.client.toLowerCase(), thumbprint: c.thumbprint.toUpperCase(), saved: c.saved || null };
  if (isMac(io)) out.helper = helperOf(c);
  return out;
}

function saveConfig({ tenant, client, thumbprint, helper }, { env, now = new Date(), io = IO } = {}) {
  const c = { tenant: String(tenant || '').toLowerCase(), client: String(client || '').toLowerCase(), thumbprint: String(thumbprint || '').toUpperCase() };
  if (isMac(io)) c.helper = helperOf({ helper });
  const bad = validConfig(c, { onMac: isMac(io) });
  if (bad.length) throw new Error(bad.join('; '));
  const file = configFile(env);
  const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  const note = isMac(io)
    ? 'Non-secret: who the flow writer is, which login-keychain key signs for it, and the helper script that asks the keychain. The private key never leaves the keychain.'
    : 'Non-secret: who the flow writer is and which certificate in Cert:\\CurrentUser\\My signs for it. The private key never leaves Windows.';
  writeThenRename(tmp, file, JSON.stringify({ ...c, saved: now.toISOString(), _note: note }, null, 2), 'utf8');
  return { file, config: c };
}

// Write a temporary file and rename it into place; when either step fails the temporary file is removed and the
// ORIGINAL error is thrown unchanged (1.11.51, pool card from review r3 F3/F8: a failed rename left a stray .tmp).
function writeThenRename(tmp, dest, data, encoding) {
  try {
    fs.writeFileSync(tmp, data, encoding);
    fs.renameSync(tmp, dest);
  } catch (e) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* the original error is the one that matters */ }
    throw e;
  }
}

// `flowwriter setup` on a Mac: copy the helper this release ships into the store's bin folder and return the entry
// the settings record (Dylan's answer to MAC_RESULTS question 3, 12/4/26). Refuses a shipped file that is not the
// pinned one; the copy is written to a temporary name, renamed, and hashed again from disk before it is recorded.
function shippedMacHelper({ io = IO, source = MAC_HELPER_SOURCE } = {}) {
  const read = io.readFile || fs.readFileSync;
  let bytes;
  try { bytes = read(source); } catch (e) { throw new Error(`this toolkit's Mac helper could not be read (${source}: ${(e && e.code) || 'error'}); reinstall or update the toolkit`); }
  const sha = crypto.createHash('sha256').update(bytes).digest('hex');
  if (sha !== MAC_HELPER_SHA256) throw new Error(`this toolkit's Mac helper is not the one this release was tested with (SHA-256 ${sha.slice(0, 12)}..., expected ${MAC_HELPER_SHA256.slice(0, 12)}...); reinstall or update the toolkit`);
  return bytes;
}

function installMacHelper({ env, io = IO, source = MAC_HELPER_SOURCE } = {}) {
  const bytes = shippedMacHelper({ io, source });
  const dest = path.join(store.dir('bin', env), MAC_HELPER_FILE);
  const tmp = `${dest}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  writeThenRename(tmp, dest, bytes);
  // From here the copy is in place: a failure says so (.copied), so the refusal does not read "nothing was saved".
  let back;
  try { back = crypto.createHash('sha256').update(fs.readFileSync(dest)).digest('hex'); } catch (e) {
    throw Object.assign(new Error(`the Mac helper was copied to ${dest} but could not be read back (${(e && e.code) || 'error'}); nothing was recorded. Run flowwriter setup again`), { copied: true });
  }
  if (back !== MAC_HELPER_SHA256) throw Object.assign(new Error(`the Mac helper copied to ${dest} did not read back the same; nothing was recorded. Run flowwriter setup again`), { copied: true });
  return { path: dest, sha256: MAC_HELPER_SHA256, protocol: MAC_HELPER_PROTOCOL };
}

// Whether the key the settings name is one the keychain will not export (Dylan 12/7/26, review F1: "Enforce at Mac
// setup"). Fails closed, exactly as the helper's own check does: extractable must read "false" and both exports must
// read "refused"; anything else (an exportable key, a missing or unknown answer, no such key) is a problem.
//   -> { problem: null, passed: { extractable, clear, wrapped } } | { problem: the problem, in words }
// `passed` is the helper's own answer, so setup can say what it checked (1.11.51, Daian's 12/7/26 pre-merge note: a
// pass printed nothing).
function macKeyProblem(io, settings) {
  let x;
  try { x = mac().exportCheck(io, settings); } catch (e) {
    return { problem: `the flow writer's key (thumbprint ${settings.thumbprint}) could not be checked in the login keychain: ${e.message}` };
  }
  if (x.extractable === 'false' && /^refused/.test(x.clear) && /^refused/.test(x.wrapped)) return { problem: null, passed: { extractable: x.extractable, clear: x.clear, wrapped: x.wrapped } };
  return { problem: `the flow writer's key (thumbprint ${settings.thumbprint}) is not locked in this Mac's keychain (extractable ${x.extractable || 'unknown'}, clear export ${x.clear || 'unknown'}, wrapped export ${x.wrapped || 'unknown'}); setup accepts only a key the keychain refuses to export in any form, as a key made by the helper's make verb is` };
}

// `flowwriter setup` on a Mac (review F1 + F4, 12/7/26; Windows keeps saveConfig alone, unchanged). The three values
// are checked FIRST, so a refusal leaves nothing written (an error with .usage = the person's input); then the key is
// checked through the SHIPPED helper (it must exist and refuse every export); only then is the helper copied into the
// store's bin folder and the settings saved. An error after the copy carries .copied, so the refusal does not say
// nothing was written.
//   -> { file, config, helper, keyCheck: { extractable, clear, wrapped } }   keyCheck: what the keychain answered
function setupMac({ tenant, client, thumbprint }, { env, io = IO, now = new Date(), source = MAC_HELPER_SOURCE } = {}) {
  if (!isMac(io)) throw new Error('setupMac is for a Mac only');
  const c = { tenant: String(tenant || '').toLowerCase(), client: String(client || '').toLowerCase(), thumbprint: String(thumbprint || '').toUpperCase() };
  const bad = validConfig(c);
  if (bad.length) { const e = new Error(bad.join('; ')); e.usage = true; throw e; }
  shippedMacHelper({ io, source });
  const key = macKeyProblem(io, { thumbprint: c.thumbprint, helper: { path: source, sha256: MAC_HELPER_SHA256, protocol: MAC_HELPER_PROTOCOL } });
  if (key.problem) throw new Error(key.problem);
  const helper = installMacHelper({ env, io, source });
  try { return { ...saveConfig({ ...c, helper }, { env, now, io }), helper, keyCheck: key.passed }; } catch (e) {
    throw Object.assign(new Error(`the helper was copied to ${helper.path}, but the settings were not saved (${e.message}). Run flowwriter setup again`), { copied: true });
  }
}

// ---------- the real effects (replaced by the tests) ----------

function realRun(cmd, args, opts) {
  const { spawnSync } = require('child_process');
  return spawnSync(cmd, args, opts);
}

// One HTTPS request. Resolves { status, text }; rejects only on a network failure or our timeout.
function realHttps({ url, method, headers, body, timeoutMs }) {
  const https = require('https');
  return new Promise((resolve, reject) => {
    let req;
    try {
      req = https.request(url, { method, headers, timeout: timeoutMs }, (res) => {
        const chunks = [];
        res.on('data', (d) => chunks.push(d));
        res.on('end', () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }));
        res.on('error', reject);
      });
    } catch (e) { reject(e); return; }
    req.on('timeout', () => { req.destroy(Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' })); });
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

// x509: parse the certificate's public DER (a test hands in a key pair instead, so no test needs a certificate).
// platform: which raw signer runs ('darwin' = the Mac keychain helper, anything else = Windows); readFile: the Mac
// helper's hash check. A test that leaves platform out gets the Windows path, as before 1.11.50.
const IO = { run: realRun, https: realHttps, now: () => Date.now(), x509: (der) => new crypto.X509Certificate(der), platform: process.platform, readFile: (p) => fs.readFileSync(p) };

// ---------- helpers ----------

const b64url = (buf) => Buffer.from(buf).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const fromB64url = (s) => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
const JWT_SHAPE = /eyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]*/g;

// Every string that must never leave this module, taken out of a message (and anything JWT-shaped, whatever it is).
function scrubber(secrets) {
  return (s) => {
    let out = String(s === undefined || s === null ? '' : s);
    // longest first: the assertion holds its signature, so it is taken out whole before the signature alone
    for (const x of [...secrets].sort((a, b) => b.length - a.length)) if (x && x.length >= 8) out = out.split(x).join('[hidden]');
    return out.replace(JWT_SHAPE, '[hidden]');
  };
}

function psLaunchError(e) {
  if (e && e.code === 'ENOENT') return new Error('PowerShell 7 (pwsh.exe) was not found on this computer, so the flow writer cannot sign in. Install PowerShell 7 (the flow writer does not use Windows PowerShell 5.1).');
  if (e && (e.code === 'EPERM' || e.code === 'EACCES')) return new Error('this computer\'s security software blocked PowerShell 7 (pwsh.exe), so the flow writer cannot sign in. Use the ThreatLocker tray icon: Rapid Check-in first.');
  return new Error(`PowerShell 7 could not be started for the flow writer's sign-in: ${e && e.message}`);
}

function pwsh(io, script, input) {
  const r = io.run(PWSH, ['-NoProfile', '-NonInteractive', '-Command', script], { input: input === undefined ? '' : input, encoding: 'utf8', windowsHide: true, timeout: SPAWN_MS });
  if (r.error) throw psLaunchError(r.error);
  const lines = String(r.stdout || '').split(/\r?\n/);
  const out = Object.fromEntries(lines.filter((l) => /^[A-Z]+=/.test(l)).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]));
  if (r.status !== 0) {
    // PowerShell's own error words (they name the certificate store, never the key); the input (an unsigned assertion,
    // not yet a secret) is not echoed.
    const why = String(r.stderr || '').replace(/\s+/g, ' ').trim().slice(0, 300);
    throw Object.assign(new Error(why || `exit ${r.status}`), { out });
  }
  return out;
}

const certPath = (thumbprint) => {
  if (!THUMBPRINT.test(String(thumbprint))) throw new Error('refusing a certificate thumbprint that is not 40 hex characters');
  return `Cert:\\CurrentUser\\My\\${String(thumbprint).toUpperCase()}`;
};

// The Mac's settings for lib/flowwriter_darwin.js, with the stored helper held to THIS release's pin first: a helper
// recorded by another release's setup is refused before anything is started.
function macSettings(thumbprint, cfg) {
  const helper = helperOf(cfg);
  if (!helper || helper.sha256 !== MAC_HELPER_SHA256) {
    throw new Error('the flow writer\'s helper on this Mac is not the one this toolkit release ships (it was set up by another release, or its settings name another file): run flowwriter setup again');
  }
  return { thumbprint: String(thumbprint).toUpperCase(), helper };
}

// The certificate's PUBLIC part (DER), for x5t#S256 and to check the signature. The private key is only confirmed present
// (Windows); on a Mac the helper finds the identity (certificate + key) by the same SHA-1 thumbprint.
function readCertificate(io, thumbprint, cfg) {
  const onMac = isMac(io);
  const where = onMac ? 'the Mac keychain' : 'Windows';
  let out;
  if (onMac) {
    try {
      const r = mac().fetchCertificate(io, macSettings(thumbprint, cfg));
      out = { CERT: r.der.toString('base64'), NOTAFTER: r.notAfter };
    } catch (e) {
      throw new Error(`the flow writer's certificate (thumbprint ${String(thumbprint).toUpperCase()}) could not be read from the login keychain: ${e.message}`);
    }
  } else {
    const script = [
      "$ErrorActionPreference = 'Stop'",
      `$c = Get-Item -LiteralPath '${certPath(thumbprint)}'`,
      "if (-not $c.HasPrivateKey) { throw 'the certificate has no private key on this computer' }",
      "Write-Output ('CERT=' + [Convert]::ToBase64String($c.RawData))",
      "Write-Output ('NOTAFTER=' + $c.NotAfter.ToUniversalTime().ToString('o'))",
    ].join('; ');
    try { out = pwsh(io, script); } catch (e) {
      throw new Error(`the flow writer's certificate (thumbprint ${String(thumbprint).toUpperCase()}) could not be read from Cert:\\CurrentUser\\My: ${e.message}`);
    }
  }
  let cert;
  try { cert = io.x509(Buffer.from(out.CERT || '', 'base64')); } catch {
    throw new Error(`the flow writer's certificate did not come back from ${where} as a certificate`);
  }
  if (!cert || !Buffer.isBuffer(cert.raw) || !cert.raw.length || !cert.publicKey) throw new Error(`the flow writer's certificate did not come back from ${where} as a certificate`);
  // The certificate handed back is the one asked for: its SHA-1 thumbprint is the configured one.
  const sha1 = crypto.createHash('sha1').update(cert.raw).digest('hex').toUpperCase();
  if (sha1 !== String(thumbprint).toUpperCase()) throw new Error(`the certificate ${where} returned is not the one the flow writer's settings name`);
  return {
    cert, notAfter: out.NOTAFTER || cert.validTo || null,
    x5tS256: b64url(crypto.createHash('sha256').update(cert.raw).digest()),
    // The SHA-1 form too (11/30/26, before the first live sign-in): Entra documents both, and sending both avoids a second
    // release if it reads only one. Both identify the same public certificate; neither is a secret.
    x5t: b64url(crypto.createHash('sha1').update(cert.raw).digest()),
  };
}

// The non-exportable key signs the assertion (Windows: PowerShell; a Mac: the keychain helper). The input is passed on
// standard input, checked as JWT text first; the signature comes back base64 and is checked against the public
// certificate before it is used, by the same code on both systems.
function signAssertion(io, thumbprint, signingInput, cert, cfg) {
  if (!/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(signingInput)) throw new Error('refusing to sign something that is not a JWT header and payload');
  const onMac = isMac(io);
  const sig = onMac ? macRawSign(io, thumbprint, signingInput, cfg) : windowsRawSign(io, thumbprint, signingInput);
  // ONE check for both systems (review F2, 12/7/26): the signature verifies against the public certificate before use.
  if (!Buffer.isBuffer(sig) || !sig.length || !crypto.verify('sha256', Buffer.from(signingInput, 'ascii'), cert.publicKey, sig)) {
    throw new Error(`the signature ${onMac ? 'the Mac keychain' : 'Windows'} returned does not verify with the flow writer's certificate`);
  }
  return sig;
}

// The raw step on a Mac: the helper signs; nothing is checked here (signAssertion does that for both systems).
function macRawSign(io, thumbprint, signingInput, cfg) {
  try { return mac().rawSign(io, macSettings(thumbprint, cfg), signingInput); } catch (e) {
    throw new Error(`the Mac keychain did not sign the flow writer's sign-in with its key: ${e.message}`);
  }
}

// The raw step on Windows: PowerShell signs with the non-exportable key; nothing is checked here beyond the JWT shape.
function windowsRawSign(io, thumbprint, signingInput) {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    `$c = Get-Item -LiteralPath '${certPath(thumbprint)}'`,
    '$in = [Console]::In.ReadToEnd().Trim()',
    "if ($in -notmatch '^[A-Za-z0-9_-]+\\.[A-Za-z0-9_-]+$') { throw 'the text to sign is not a JWT header and payload' }",
    '$k = [Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPrivateKey($c)',
    '$s = $k.SignData([Text.Encoding]::ASCII.GetBytes($in), [Security.Cryptography.HashAlgorithmName]::SHA256, [Security.Cryptography.RSASignaturePadding]::Pkcs1)',
    "Write-Output ('SIG=' + [Convert]::ToBase64String($s))",
  ].join('; ');
  let out;
  try { out = pwsh(io, script, signingInput); } catch (e) {
    throw new Error(`Windows did not sign the flow writer's sign-in with its certificate: ${e.message}`);
  }
  return Buffer.from(out.SIG || '', 'base64');
}

// The claims of a token, decoded (not verified: Entra handed it over TLS just now; what is checked is that it is FOR
// what we asked, an app token of this tenant and client for this environment).
function tokenClaims(token) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) throw new Error('the token Entra returned is not a JWT');
  try { return JSON.parse(fromB64url(parts[1]).toString('utf8')); } catch { throw new Error('the token Entra returned could not be read'); }
}

const normAud = (s) => String(s || '').trim().toLowerCase().replace(/\/+$/, '');

// Refuses unless the token is an APP token of the stored tenant and client, for this environment, not about to expire.
function checkClaims(claims, { tenant, client, host, nowMs }) {
  const bad = [];
  const tid = String(claims.tid || '').toLowerCase();
  const app = String(claims.appid || claims.azp || '').toLowerCase();
  if (tid !== tenant.toLowerCase()) bad.push(`its tenant is ${tid || 'missing'}, not ${tenant.toLowerCase()}`);
  if (app !== client.toLowerCase()) bad.push(`its client is ${app || 'missing'}, not ${client.toLowerCase()}`);
  if (normAud(claims.aud) !== normAud(host)) bad.push(`its audience is ${claims.aud || 'missing'}, not ${host}`);
  if (claims.scp !== undefined) bad.push('it is a user token (it carries delegated scopes), not the app\'s own');
  if (claims.idtyp !== undefined && claims.idtyp !== 'app') bad.push(`its identity type is ${claims.idtyp}, not app`);
  // Five minutes (round 4 F4: was one): room for the reads between the sign-in and the write. The client never signs in a
  // second time (round 5 F2): a token that runs out before the write refuses the write instead.
  if (!Number.isFinite(Number(claims.exp)) || Number(claims.exp) * 1000 < nowMs + TOKEN_MIN_LIFE_MS) bad.push('it expires within five minutes (or says nothing about when)');
  if (bad.length) throw new Error(`the token Entra returned is not the flow writer's for the ${host} (${bad.join('; ')}); nothing was sent with it`);
  return { tid, client: app, aud: claims.aud, oid: claims.oid ? String(claims.oid).toLowerCase() : null };
}

// Dataverse's answer, parsed as lib/cli.js request() parses the CLI's: an OData error is raised with its message and
// code (Power Automate's own words kept), never returned as data.
function parseDataverse(method, apiPath, res, scrub) {
  const where = `${method} ${API}${apiPath}`;
  const txt = String(res.text || '').trim();
  let got = null;
  if (txt) { try { got = JSON.parse(txt); } catch { got = null; } }
  if (got && typeof got === 'object' && got.error && typeof got.error === 'object') {
    // The code is scrubbed too (review 11/30 round 2 F3): it is a field of the error any caller may print or log.
    throw new DataverseError(scrub(`${where}: ${got.error.message || JSON.stringify(got.error)}`), { code: got.error.code === undefined ? undefined : scrub(got.error.code), status: res.status });
  }
  // Scrubbed WHOLE, then cut (round 3 F5): a cut first could split a token and leave a fragment no pattern matches.
  if (res.status < 200 || res.status >= 300) throw new DataverseError(scrub(`${where} failed (HTTP ${res.status}): ${scrub(txt).slice(0, 400)}`), { status: res.status });
  if (!txt) return {};
  if (got === null) throw new DataverseError(scrub(`non-JSON response to ${where}: ${scrub(txt).slice(0, 400)}`));
  return got;
}

// ---------- the client ----------

// One flow writer for one environment. `approval`: the object (or a function returning it) lib/ticket.js take() handed
// back; a PATCH is refused without a good one. Nothing is spawned or sent until the first request.
function client(host, { config, approval = null, io = IO, env } = {}) {
  if (!HOST.test(String(host || ''))) throw new Error('refusing a flow writer for a host that is not a bare https address');
  const cfg = config === undefined ? loadConfig({ env, io }) : config;
  if (!cfg) throw new Error('this computer has no flow writer set up (run `dataverse-write.js flowwriter setup --tenant <id> --client <id> --thumbprint <40 hex>` in your own terminal)');
  const bad = validConfig(cfg, { onMac: isMac(io) });
  if (bad.length) throw new Error(`the flow writer's settings are damaged (${bad.join('; ')})`);
  const tenant = String(cfg.tenant).toLowerCase();
  const clientId = String(cfg.client).toLowerCase();
  const thumbprint = String(cfg.thumbprint).toUpperCase();
  const secrets = []; // the assertion, its signature, the token: scrubbed from every message
  const scrub = scrubber(secrets);
  let token = null;
  let tokenExp = 0;
  let claims = null;
  let certNotAfter = null; // the certificate's expiry, read when the token was minted (review 11/30 F5/F12)

  // ONE sign-in per client (= per change; C2 review 11/30 round 5 F2). The apply signs in with the WhoAmI check BEFORE
  // the flow's last re-read; a second sign-in inside the write would fall after that re-read, so there is none: a token
  // too close to its end when the write goes is refused (nothing sent), never replaced.
  async function mint() {
    const nowMs = io.now();
    if (token) {
      if (tokenExp * 1000 > nowMs + TOKEN_SEND_MS) return token;
      throw new Error("the flow writer's sign-in for this change ends before the write could go (it signs in once per change, before the last check, never again); nothing was sent with it. Apply again");
    }
    const cert = readCertificate(io, thumbprint, cfg);
    const tokenUrl = `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`;
    const iat = Math.floor(nowMs / 1000);
    const header = { alg: 'RS256', typ: 'JWT', x5t: cert.x5t, 'x5t#S256': cert.x5tS256 };
    const payload = { aud: tokenUrl, iss: clientId, sub: clientId, jti: crypto.randomUUID(), nbf: iat - 30, iat, exp: iat + 600 };
    const signingInput = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(payload))}`;
    const sigBytes = signAssertion(io, thumbprint, signingInput, cert.cert, cfg);
    const sig = b64url(sigBytes);
    const assertion = `${signingInput}.${sig}`;
    // Both encodings of the signature (review 11/30 F2: an error echoing it in standard Base64 was not hidden).
    secrets.push(sig, sigBytes.toString('base64'), assertion);
    certNotAfter = cert.notAfter || null;
    const form = new URLSearchParams({ client_id: clientId, scope: `${host}/.default`, grant_type: 'client_credentials', client_assertion_type: ASSERTION_TYPE, client_assertion: assertion }).toString();
    let res;
    try {
      res = await io.https({ url: tokenUrl, method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Content-Length': Buffer.byteLength(form) }, body: form, timeoutMs: HTTP_MS });
    } catch (e) {
      throw new Error(scrub(`the flow writer could not reach Entra to sign in (${e && e.code === 'ETIMEDOUT' ? 'timed out' : e && e.message}); nothing was sent to Dataverse`));
    }
    let got = null;
    try { got = JSON.parse(String(res.text || '')); } catch { got = null; }
    if (!got || res.status !== 200 || typeof got.access_token !== 'string') {
      const why = got && got.error ? `${got.error}: ${String(got.error_description || '').split(/\r?\n/)[0]}` : `HTTP ${res.status}`;
      throw new Error(scrub(`Entra refused the flow writer's sign-in (${why}); nothing was sent to Dataverse`));
    }
    secrets.push(got.access_token);
    const c = tokenClaims(got.access_token);
    claims = checkClaims(c, { tenant, client: clientId, host, nowMs });
    token = got.access_token;
    tokenExp = Number(c.exp);
    return token;
  }

  // ONE request. `headers` are the route's own (checkRoute); the transport adds only Authorization and the OData ones.
  async function send(method, apiPath, body, headers = []) {
    const route = checkRoute(method, apiPath, headers, body);
    if (route.write) {
      const a = typeof approval === 'function' ? approval() : approval;
      if (!ticket.verify(a, { env })) throw new Error(`refusing to ${route.method} ${route.path} as the flow writer without an approval from Claude Code's permission prompt (no ticket for this change)`);
    }
    // A sign-in that fails sent nothing to Dataverse (round 2 F6): its words never read as a timeout ("may still land").
    let t;
    try { t = await mint(); } catch (e) { throw new Error(String(e && e.message).replace(/timed? ?out/gi, 'got no answer in time')); }
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const h = { Authorization: `Bearer ${t}`, Accept: 'application/json', 'OData-MaxVersion': '4.0', 'OData-Version': '4.0' };
    if (payload !== undefined) { h['Content-Type'] = 'application/json; charset=utf-8'; h['Content-Length'] = Buffer.byteLength(payload); }
    for (const x of headers) { const i = x.indexOf(':'); h[x.slice(0, i)] = x.slice(i + 1).trim(); }
    let res;
    try {
      res = await io.https({ url: `${host}/${API}${route.path}`, method: route.method, headers: h, body: payload, timeoutMs: HTTP_MS });
    } catch (e) {
      // Worded so lib/cli.js isTimeout() reads it: the caller re-reads before it says whether the write landed, and
      // nothing here ever sends it again. Only a WRITE "may still land" (review 11/30 round 3 F10): the WhoAmI read
      // that times out changed nothing and is worded as a read that got no answer.
      if (e && e.code === 'ETIMEDOUT') {
        if (route.write) throw new DataverseError(`${route.method} ${API}${route.path} timed out on this computer after ${HTTP_MS / 1000} s (sent as the flow writer; it may still land)`);
        throw new DataverseError(`${route.method} ${API}${route.path} got no answer within ${HTTP_MS / 1000} s (a read sent as the flow writer; it changes nothing)`);
      }
      // A WRITE whose connection dropped (socket hang up, ECONNRESET, a cut-off answer) may already have landed
      // (review 11/30 F3/F8): never "could not be sent", always the unknown outcome, so the caller re-reads it.
      if (route.write) throw new DataverseError(scrub(`${route.method} ${API}${route.path} got no answer (${e && e.message}); treated as timed out on this computer (sent as the flow writer; it may still land)`));
      throw new DataverseError(scrub(`${route.method} ${API}${route.path} could not be sent as the flow writer: ${e && e.message}`));
    }
    // A server-side answer with no Dataverse error in it (any 5xx: a gateway, a bare 500 page) to a WRITE: the request
    // may have landed behind it (round 3 F3: was 502 / 503 / 504 only). A 5xx that carries an OData error is
    // Dataverse's own refusal and stays a failure.
    if (route.write && res.status >= 500 && res.status < 600) {
      let odata = false;
      try { const g = JSON.parse(String(res.text || '')); odata = Boolean(g && g.error && typeof g.error === 'object'); } catch { odata = false; }
      if (!odata) throw new DataverseError(scrub(`${route.method} ${API}${route.path} got a server answer with no Dataverse error in it (HTTP ${res.status}); treated as timed out on this computer (sent as the flow writer; it may still land)`), { status: res.status });
    }
    // A success status to a WRITE whose body cannot be read (round 2 F2/F9): the server accepted it, so it is the
    // unknown outcome (re-read), never "failed".
    if (route.write && res.status >= 200 && res.status < 300 && String(res.text || '').trim()) {
      let parsed = true;
      try { JSON.parse(String(res.text)); } catch { parsed = false; }
      if (!parsed) throw new DataverseError(`${route.method} ${API}${route.path} was answered HTTP ${res.status} with a body that could not be read; treated as timed out on this computer (sent as the flow writer; it may still land)`, { status: res.status });
    }
    return parseDataverse(route.method, route.path, res, scrub);
  }

  return {
    host,
    name: NAME,
    clientId,
    tenant,
    send,
    // The one read the flow writer makes with no ticket: it is a fixed GET that changes nothing (who Dataverse says
    // the app is), used by `whoami <env> --as flowwriter` and by apply to check the token before the write.
    whoAmI() { return send('GET', 'WhoAmI', undefined, []); },
    // What the token said about itself (tenant, client, audience, object id), once one was minted. Never the token.
    claims() { return claims ? { ...claims } : null; },
    // The certificate's expiry (ISO), once a token was minted; null before. Not a secret.
    certificate() { return certNotAfter ? { notAfter: certNotAfter } : null; },
  };
}

// What the Mac health check signs (Dylan 12/7/26, review F8): JWT-shaped so both shape checks pass, but neither part
// decodes to JSON, so it can never serve as a sign-in assertion. The signature is verified and dropped.
const MAC_PROBE_TEXT = 'sbrm-doctor-probe.not-an-assertion';

// This computer's flow writer, for the health check (build-out 11/30/26): whether it is set up and when its
// certificate ends. Reads the stored settings and the PUBLIC certificate; on a Mac it also has the keychain sign the
// fixed probe text above and verifies the signature, then drops it (review F8), so a keychain that will not sign shows
// here and not at a flow change. No token is asked for and nothing is sent.
// Returns { set_up: false } | { set_up: true, client, notAfter, days } | { set_up: true, client, error }.
function status({ config, io = IO, env, nowMs = Date.now() } = {}) {
  let cfg;
  // 300, not 160 (review F9, 12/7/26, a Mac from 1.11.50; Windows too from 1.11.51, its pool card): at 160 a real
  // settings path pushed "Run flowwriter setup again." off the end.
  try { cfg = config === undefined ? loadConfig({ env, io }) : config; } catch (e) { return { set_up: true, client: null, error: `its settings could not be read (${String(e && e.message).slice(0, 300)})` }; }
  if (!cfg) return { set_up: false };
  const bad = validConfig(cfg, { onMac: isMac(io) });
  if (bad.length) return { set_up: true, client: null, error: `its settings are damaged (${bad.join('; ')})` };
  const client = String(cfg.client).toLowerCase();
  // On a Mac (MAC_RESULTS question 5, Dylan 12/4/26): the stored helper is this release's and still answers protocol 1,
  // so a changed or stale helper shows up here before a flow change needs it.
  if (isMac(io)) {
    try { mac().helperVersion(io, macSettings(cfg.thumbprint, cfg)); } catch (e) { return { set_up: true, client, error: String(e && e.message).slice(0, 300) }; }
  }
  let c;
  try { c = readCertificate(io, String(cfg.thumbprint).toUpperCase(), cfg); } catch (e) { return { set_up: true, client, error: String(e && e.message).slice(0, 300) }; }
  if (isMac(io)) {
    try { signAssertion(io, String(cfg.thumbprint).toUpperCase(), MAC_PROBE_TEXT, c.cert, cfg); } catch (e) {
      return { set_up: true, client, error: `the keychain did not sign a test text: ${String(e && e.message).slice(0, 300)}` };
    }
  }
  const t = Date.parse(c.notAfter);
  if (!Number.isFinite(t)) return { set_up: true, client, error: "its certificate's end date could not be read" };
  return { set_up: true, client, notAfter: new Date(t).toISOString(), days: Math.floor((t - nowMs) / 86400000) };
}

module.exports = { client, checkRoute, checkClaims, tokenClaims, loadConfig, saveConfig, validConfig, configFile, scrubber, status, installMacHelper, setupMac, IO, NAME, PWSH, GUID, THUMBPRINT, MAC_HELPER_SOURCE, MAC_HELPER_SHA256 };
