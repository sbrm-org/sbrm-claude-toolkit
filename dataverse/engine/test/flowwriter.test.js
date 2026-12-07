'use strict';
// The flow writer's transport (lib/flowwriter.js) and its wiring into the write connection (lib/write.js `via`),
// 11/23/26, flow_writer/PLAN.md T3. Everything runs on FAKES: a fake PowerShell (it signs with a key pair made here,
// in memory), a fake certificate parser, a fake Entra token endpoint and a fake Dataverse. The real effects are
// replaced with throwers FIRST, so no test can reach pwsh.exe, a certificate store or the network by accident.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const HOME = fs.mkdtempSync(path.join(os.tmpdir(), 'sbrmdv-flowwriter-'));
process.env.SBRM_DV_HOME = path.join(HOME, 'store');

const FW = require('../lib/flowwriter');
FW.IO.run = () => { throw new Error('a test reached the real PowerShell'); };
FW.IO.https = () => { throw new Error('a test reached the real network'); };
FW.IO.x509 = () => { throw new Error('a test parsed a real certificate'); };

const W = require('../lib/write');
const T = require('../lib/ticket');
const C = require('../lib/component');
const { isTimeout, DataverseError } = require('../lib/cli');
const { fakeComponentDv, IDS, FLOWWRITER, ENVS, flowCd } = require('./fake_component');

const TENANT = 'a0000000-0000-4000-8000-0000000000e1';
const CLIENT = FLOWWRITER.client;
const HOST = 'https://dev.invalid';
const TOKEN_URL = `https://login.microsoftonline.com/${TENANT}/oauth2/v2.0/token`;
const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const OTHER = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
// Not a certificate: bytes standing in for one (the fake parser pairs them with the public key above).
const DER = Buffer.from('FAKE-CERTIFICATE-DER-for-the-flow-writer-tests');
const THUMB = crypto.createHash('sha1').update(DER).digest('hex').toUpperCase();
const CFG = { tenant: TENANT, client: CLIENT, thumbprint: THUMB };
const SENTINEL = 'SENTINELtokenSignature0123456789abcdef';
const b64url = (s) => Buffer.from(s).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
const fromB64url = (s) => Buffer.from(String(s).replace(/-/g, '+').replace(/_/g, '/'), 'base64');
const WF = IDS.flow;

let ticketN = 0;
function approval() {
  ticketN += 1;
  const key = `20261123-18${String(ticketN).padStart(4, '0')}-abcdef01`;
  T.mint(key);
  return T.take(key).approval;
}

// One fake world: what PowerShell, Entra and Dataverse do, and a record of every spawn and request.
function world(over = {}) {
  const host = over.host || HOST;
  const w = {
    spawns: [], requests: [], assertions: [], signatures: [], tokens: [],
    claims: { tid: TENANT, appid: CLIENT, aud: `${host}/`, idtyp: 'app', oid: 'aaaaaaaa-0000-4000-8000-0000000f1e01', ...(over.claims || {}) },
    der: over.der || DER, signWith: over.signWith || privateKey,
    tokenError: over.tokenError || null, // echo: Entra's error echoes the assertion (scrub test)
    dataverse: over.dataverse || null,
    now: over.now || Date.now(),
    spawnError: over.spawnError || null,
  };
  const token = () => {
    const t = `${b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${b64url(JSON.stringify({ exp: Math.floor(w.now / 1000) + 3600, ...w.claims }))}.${SENTINEL}`;
    w.tokens.push(t);
    return t;
  };
  w.io = {
    now: () => w.now,
    x509: (der) => ({ raw: Buffer.from(der), publicKey }),
    run(cmd, args, opts) {
      w.spawns.push({ cmd, args: [...args], input: opts.input });
      if (w.spawnError) return { error: Object.assign(new Error('spawn failed'), { code: w.spawnError }) };
      const script = args[3];
      if (!script.includes(`Cert:\\CurrentUser\\My\\${THUMB}`)) return { status: 1, stdout: '', stderr: 'Get-Item: Cannot find path because it does not exist.' };
      if (script.includes('SignData')) {
        const sig = crypto.sign('sha256', Buffer.from(String(opts.input).trim(), 'ascii'), w.signWith);
        w.signatures.push(sig.toString('base64'));
        return { status: 0, stdout: `SIG=${sig.toString('base64')}\r\n`, stderr: '' };
      }
      if (script.includes('RawData')) return { status: 0, stdout: `CERT=${w.der.toString('base64')}\r\nNOTAFTER=2027-11-23T00:00:00.0000000Z\r\n`, stderr: '' };
      return { status: 1, stdout: '', stderr: 'unexpected script' };
    },
    async https(req) {
      w.requests.push({ ...req, headers: { ...req.headers } });
      if (req.url === TOKEN_URL) {
        const form = Object.fromEntries(new URLSearchParams(req.body));
        w.assertions.push(form.client_assertion);
        const [h, p, s] = String(form.client_assertion).split('.');
        const header = JSON.parse(fromB64url(h).toString('utf8'));
        const payload = JSON.parse(fromB64url(p).toString('utf8'));
        w.lastForm = form;
        w.lastAssertion = { header, payload, verifies: crypto.verify('sha256', Buffer.from(`${h}.${p}`, 'ascii'), publicKey, fromB64url(s)) };
        if (w.tokenError === 'signatureStd') { w.sigStd = fromB64url(s).toString('base64'); return { status: 400, text: JSON.stringify({ error: 'invalid_client', error_description: `AADSTS700027: Signature ${w.sigStd} is not valid.` }) }; }
        if (w.tokenError === 'signature') return { status: 400, text: JSON.stringify({ error: 'invalid_client', error_description: `AADSTS700027: Signature ${s} is not valid.` }) };
        if (w.tokenError) return { status: 400, text: JSON.stringify({ error: 'invalid_client', error_description: `AADSTS700027: Client assertion failed. Got ${form.client_assertion}\r\nTrace ID: x` }) };
        return { status: 200, text: JSON.stringify({ token_type: 'Bearer', expires_in: 3599, access_token: token() }) };
      }
      const prefix = `${host}/api/data/v9.2/`;
      if (!req.url.startsWith(prefix)) throw new Error(`fake world: unexpected url ${req.url}`);
      assert.ok(w.tokens.some((t) => req.headers.Authorization === `Bearer ${t}`), 'the request carries a token Entra issued');
      const p = req.url.slice(prefix.length);
      if (w.dataverse) return w.dataverse(req.method, p, req.headers, req.body, w);
      if (p === 'WhoAmI') return { status: 200, text: JSON.stringify({ UserId: FLOWWRITER.user, BusinessUnitId: 'b0000000-0000-4000-8000-000000000001' }) };
      return { status: 204, text: '' };
    },
  };
  return w;
}
const fw = (w, over = {}) => FW.client(HOST, { config: CFG, io: w.io, ...over });
const dvRequests = (w) => w.requests.filter((r) => r.url !== TOKEN_URL);
// Every secret the fake world handed out or saw: none may appear in anything that leaves the transport.
const secretsOf = (w) => [SENTINEL, ...w.tokens, ...w.assertions.filter(Boolean), ...w.signatures, ...w.signatures.map((s) => b64url(fromB64url(s)))];
function assertNoSecret(w, text, where) {
  const s = typeof text === 'string' ? text : JSON.stringify(text);
  for (const x of secretsOf(w)) assert.ok(!s.includes(x), `a secret leaked into ${where}: ...${x.slice(-12)}`);
}

test('the routes: only PATCH workflows(<guid>) with one If-Match, and GET WhoAmI with nothing; everything else refused', () => {
  assert.deepEqual(FW.checkRoute('PATCH', `workflows(${WF})`, ['If-Match: *'], { statecode: 1, statuscode: 2 }), { method: 'PATCH', path: `workflows(${WF})`, write: true });
  assert.equal(FW.checkRoute('PATCH', `workflows(${WF})`, ['If-Match: W/"123456"'], { clientdata: '{}' }).write, true);
  assert.deepEqual(FW.checkRoute('GET', 'WhoAmI', [], undefined), { method: 'GET', path: 'WhoAmI', write: false });
  const no = [
    ['POST', 'workflows', ['If-Match: *'], {}], ['PATCH', `contacts(${WF})`, ['If-Match: *'], {}], ['PATCH', `workflows(${WF})/statecode`, ['If-Match: *'], {}],
    ['PATCH', 'workflows(not-a-guid)', ['If-Match: *'], {}], ['DELETE', `workflows(${WF})`, ['If-Match: *'], undefined], ['GET', `workflows(${WF})`, [], undefined],
    ['PUT', `workflows(${WF})`, ['If-Match: *'], {}], ['PATCH', `sbrm_dataversewriteaccesses(${WF})`, ['If-Match: *'], {}], ['POST', 'WhoAmI', [], undefined],
    ['PATCH', `workflows(${WF})?$select=name`, ['If-Match: *'], {}], ['PATCH', `workflows(${WF}) `, ['If-Match: *'], {}],
  ];
  for (const [m, p, h, b] of no) assert.throws(() => FW.checkRoute(m, p, h, b), /refusing to send .* as the flow writer/, `${m} ${p}`);
  // the headers: exactly one If-Match; no impersonation, no second header, no line break, no body-less PATCH
  for (const h of [[], ['If-Match: *', 'CallerObjectId: x'], ['MSCRMCallerID: x'], ['If-Match: *\r\nX-Other: 1'], ['If-Match: W/"1" x'], ['Prefer: return=representation']]) {
    assert.throws(() => FW.checkRoute('PATCH', `workflows(${WF})`, h, {}), /exactly one If-Match header/, JSON.stringify(h));
  }
  assert.throws(() => FW.checkRoute('PATCH', `workflows(${WF})`, ['If-Match: *'], undefined), /needs a body/);
  assert.throws(() => FW.checkRoute('GET', 'WhoAmI', ['Prefer: x'], undefined), /no headers and no body/);
});

test('the write connection: `via` only after the ticket, only on the allowed routes; the flow writer is made on first use', async () => {
  const made = [];
  const sent = [];
  const factory = (host, opts) => { made.push({ host, opts }); return { clientId: CLIENT, send: async (...a) => { sent.push(a); return { ok: true }; } }; };
  // no ticket: refused before the flow writer is even made
  const none = W.writeConnection(HOST, { binary: 'never-run', version: 'x' }, { approval: null, flowWriter: factory });
  assert.throws(() => none.update('workflows', WF, { statecode: 1, statuscode: 2 }, '*', { via: 'flowwriter' }), /without an approval from Claude Code's permission prompt/);
  assert.throws(() => none.flowWriterWhoAmI(), /without an approval/);
  assert.deepEqual(made, []);
  // with a ticket: the routes are checked before the flow writer is made or asked
  const a = approval();
  const dv = W.writeConnection(HOST, { binary: 'never-run', version: 'x' }, { approval: a, flowWriter: factory });
  assert.throws(() => dv.update('contacts', WF, { lastname: 'x' }, '*', { via: 'flowwriter' }), /refusing to send PATCH contacts/);
  assert.throws(() => dv.update('sbrm_dataversewriteaccesses', WF, { sbrm_level: 'admin' }, '*', { via: 'flowwriter' }), /as the flow writer/);
  assert.throws(() => dv.update('workflows', 'x', { statecode: 1, statuscode: 2 }, '*', { via: 'flowwriter' }), /as the flow writer/);
  assert.deepEqual(made, [], 'a refused route never makes the flow writer');
  const p =dv.update('workflows', WF, { statecode: 1, statuscode: 2 }, '*', { via: 'flowwriter' });
  assert.equal(typeof p.then, 'function');
  assert.deepEqual(await p, { ok: true });
  assert.equal(made.length, 1);
  assert.equal(made[0].host, HOST);
  assert.equal(typeof made[0].opts.approval, 'object', 'the flow writer gets the approval, to check it again itself');
  assert.deepEqual(sent[0], ['PATCH', `workflows(${WF})`, { statecode: 1, statuscode: 2 }, ['If-Match: *']]);
  await dv.flowWriterWhoAmI();
  assert.deepEqual(sent[1], ['GET', 'WhoAmI', undefined, []]);
  assert.equal(made.length, 1, 'made once');
  assert.equal(dv.flowWriterClientId(), CLIENT);
});

test('the transport: a PATCH without a ticket sends nothing, signs nothing and asks Entra for nothing', async () => {
  for (const ap of [null, { key: '20261123-180000-abcdef12', sig: 'x', created: 'y', nonce: 'z' }]) {
    const w = world();
    await assert.rejects(fw(w, { approval: ap }).send('PATCH', `workflows(${WF})`, { statecode: 1, statuscode: 2 }, ['If-Match: *']), /without an approval from Claude Code's permission prompt/);
    assert.deepEqual(w.requests, []);
    assert.deepEqual(w.spawns, []);
  }
});

test('the transport: the assertion is RS256 with x5t#S256, signed by Windows through pwsh.exe (no script file), sent once; the token is used for the request', async () => {
  const w = world();
  const c = fw(w, { approval: approval() });
  assert.deepEqual(await c.send('PATCH', `workflows(${WF})`, { statecode: 1, statuscode: 2 }, ['If-Match: *']), {});
  // PowerShell 7, never Windows PowerShell, never a script file; the thumbprint is the configured one
  assert.equal(w.spawns.length, 2);
  for (const s of w.spawns) {
    assert.equal(s.cmd, 'pwsh.exe');
    assert.deepEqual(s.args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-Command']);
    assert.equal(s.args.length, 4);
    assert.ok(!s.args.includes('-File'));
    assert.match(s.args[3], new RegExp(`Cert:\\\\CurrentUser\\\\My\\\\${THUMB}`));
  }
  assert.match(w.spawns[1].args[3], /GetRSAPrivateKey[\s\S]*SignData[\s\S]*SHA256[\s\S]*Pkcs1/);
  assert.doesNotMatch(w.spawns[1].args[3], /eyJ/, 'the text to sign goes on standard input, not the command line');
  // the assertion
  const { header, payload, verifies } = w.lastAssertion;
  assert.equal(verifies, true);
  assert.deepEqual(Object.keys(header).sort(), ['alg', 'typ', 'x5t', 'x5t#S256']);
  assert.equal(header.x5t, b64url(crypto.createHash('sha1').update(DER).digest()), 'x5t = base64url of the SHA-1 thumbprint bytes');
  assert.equal(header.alg, 'RS256');
  assert.equal(header['x5t#S256'], b64url(crypto.createHash('sha256').update(DER).digest()));
  assert.equal(payload.aud, TOKEN_URL);
  assert.equal(payload.iss, CLIENT);
  assert.equal(payload.sub, CLIENT);
  assert.ok(payload.exp > payload.iat && payload.exp - payload.iat <= 600);
  assert.match(payload.jti, /^[0-9a-f-]{36}$/);
  assert.deepEqual({ ...w.lastForm, client_assertion: 'x' }, { client_id: CLIENT, scope: `${HOST}/.default`, grant_type: 'client_credentials', client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer', client_assertion: 'x' });
  // the one Dataverse request
  const r = dvRequests(w);
  assert.equal(r.length, 1);
  assert.equal(r[0].method, 'PATCH');
  assert.equal(r[0].url, `${HOST}/api/data/v9.2/workflows(${WF})`);
  assert.equal(r[0].headers['If-Match'], '*');
  assert.equal(r[0].headers['OData-Version'], '4.0');
  assert.deepEqual(JSON.parse(r[0].body), { statecode: 1, statuscode: 2 });
  assert.equal(Object.keys(r[0].headers).filter((k) => /caller/i.test(k)).length, 0);
  // the token is kept for the next request (one sign-in), and WhoAmI needs no ticket
  assert.deepEqual(await fw(w).whoAmI().then((x) => x.UserId), FLOWWRITER.user);
  assert.equal(await c.whoAmI().then((x) => x.UserId), FLOWWRITER.user);
  assert.equal(w.requests.filter((x) => x.url === TOKEN_URL).length, 2, 'the second client signed in once; the first reused its token');
  assert.deepEqual(c.claims(), { tid: TENANT, client: CLIENT, aud: `${HOST}/`, oid: 'aaaaaaaa-0000-4000-8000-0000000f1e01' });
});

test('the transport: a token that is not the flow writer\'s for this environment is refused before anything is sent to Dataverse', async () => {
  const cases = [
    [{ tid: 'b0000000-0000-4000-8000-0000000000e2' }, /its tenant is b0000000/],
    [{ appid: IDS.dev2 }, /its client is 88888888/],
    [{ appid: undefined, azp: undefined }, /its client is missing/],
    [{ aud: 'https://sbrmdonorapp.crm.dynamics.com/' }, /its audience is https:\/\/sbrmdonorapp/],
    [{ aud: 'https://dev.invalid.evil.example/' }, /its audience/],
    [{ scp: 'user_impersonation' }, /it is a user token/],
    [{ idtyp: 'user' }, /its identity type is user/],
    [{ exp: Math.floor(Date.now() / 1000) + 30 }, /it expires within five minutes/],
    // round 4 F4: 90 s left passed the old one-minute check, then was thrown away at the write (reuse needs two minutes)
    [{ exp: Math.floor(Date.now() / 1000) + 90 }, /it expires within five minutes/],
  ];
  for (const [claims, re] of cases) {
    const w = world({ claims });
    await assert.rejects(fw(w, { approval: approval() }).send('PATCH', `workflows(${WF})`, { statecode: 1, statuscode: 2 }, ['If-Match: *']), (e) => {
      assert.match(e.message, /the token Entra returned is not the flow writer's for the https:\/\/dev\.invalid/);
      assert.match(e.message, re);
      assertNoSecret(w, e.message, 'a claims refusal');
      return true;
    });
    assert.deepEqual(dvRequests(w), [], JSON.stringify(claims));
  }
  // the forms Entra may use are accepted: azp instead of appid, the audience without its slash or in capitals
  for (const claims of [{ appid: undefined, azp: CLIENT }, { aud: HOST }, { aud: 'HTTPS://DEV.INVALID/' }, { idtyp: undefined }]) {
    const w = world({ claims });
    assert.equal((await fw(w).whoAmI()).UserId, FLOWWRITER.user, JSON.stringify(claims));
  }
});

test('the transport: the token, the assertion and its signature never appear in an error, whatever echoes them', async () => {
  // Entra's error echoes the assertion
  let w = world({ tokenError: true });
  await assert.rejects(fw(w, { approval: approval() }).send('PATCH', `workflows(${WF})`, { statecode: 1, statuscode: 2 }, ['If-Match: *']), (e) => {
    assert.match(e.message, /Entra refused the flow writer's sign-in \(invalid_client: AADSTS700027: Client assertion failed\. Got \[hidden\]\); nothing was sent to Dataverse/);
    assertNoSecret(w, e.message, 'the sign-in refusal');
    return true;
  });
  assert.deepEqual(dvRequests(w), []);
  // the signature alone (not JWT-shaped): taken out by name, not only by the JWT pattern
  w = world({ tokenError: 'signature' });
  await assert.rejects(fw(w).whoAmI(), (e) => {
    assert.match(e.message, /AADSTS700027: Signature \[hidden\] is not valid\./);
    assertNoSecret(w, e.message, 'a signature echo');
    return true;
  });
  // Dataverse / Power Automate echoes the Authorization header in its refusal: its words are kept, the token is not
  w = world({ dataverse: (m, p, h) => ({ status: 403, text: JSON.stringify({ error: { code: '0x80060467', message: `Flow client error returned with status code "Forbidden" and details "{"error":{"code":"ConnectionAuthorizationFailed","message":"The caller object id is 'aaaaaaaa-0000-4000-8000-0000000f1e01'. Seen: ${h.Authorization}"}}"` } }) }) });
  await assert.rejects(fw(w, { approval: approval() }).send('PATCH', `workflows(${WF})`, { statecode: 1, statuscode: 2 }, ['If-Match: *']), (e) => {
    assert.ok(e instanceof DataverseError);
    assert.equal(e.code, '0x80060467');
    assert.equal(e.status, 403);
    assert.match(e.message, /^PATCH api\/data\/v9\.2\/workflows\([0-9a-f-]+\): Flow client error returned with status code "Forbidden"[\s\S]*ConnectionAuthorizationFailed[\s\S]*The caller object id is 'aaaaaaaa-0000-4000-8000-0000000f1e01'/);
    assert.match(e.message, /Seen: Bearer \[hidden\]/);
    assertNoSecret(w, e.message, 'a Dataverse refusal');
    return true;
  });
  // a non-JSON answer and a network error that carry it
  w = world({ dataverse: (m, p, h) => ({ status: 502, text: `<html>bad gateway ${h.Authorization}</html>` }) });
  await assert.rejects(fw(w).whoAmI(), (e) => { assert.match(e.message, /failed \(HTTP 502\)/); assertNoSecret(w, e.message, 'an HTTP failure'); return true; });
  w = world({ dataverse: (m, p, h) => { throw new Error(`socket hang up after ${h.Authorization}`); } });
  await assert.rejects(fw(w).whoAmI(), (e) => { assert.match(e.message, /could not be sent as the flow writer: socket hang up after Bearer \[hidden\]/); assertNoSecret(w, e.message, 'a network error'); return true; });
  // and the client object itself never shows them
  w = world();
  const c = fw(w);
  await c.whoAmI();
  assertNoSecret(w, JSON.stringify({ ...c, claims: c.claims() }), 'the client object');
  assert.equal(String(c.send).includes(SENTINEL), false);
});

test('the transport: a timeout reads as one (the caller re-reads, never re-sends); a refusal without JSON keeps its status', async () => {
  const w = world({ dataverse: () => { throw Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }); } });
  await assert.rejects(fw(w, { approval: approval() }).send('PATCH', `workflows(${WF})`, { statecode: 1, statuscode: 2 }, ['If-Match: *']), (e) => {
    assert.ok(isTimeout(e), e.message);
    assert.match(e.message, /timed out on this computer[\s\S]*it may still land/);
    return true;
  });
  assert.equal(dvRequests(w).length, 1, 'sent once');
});

// ---- review 11/30 ----

test('review F3/F8: a WRITE whose connection dropped, or that got a gateway answer, is an unknown outcome (re-read), never "failed"', async () => {
  for (const dataverse of [
    () => { throw new Error('socket hang up'); },
    () => { throw Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }); },
    () => ({ status: 504, text: '<html>Gateway Time-out</html>' }),
    () => ({ status: 502, text: '' }),
    () => ({ status: 503, text: 'Service Unavailable' }),
  ]) {
    const w = world({ dataverse });
    await assert.rejects(fw(w, { approval: approval() }).send('PATCH', `workflows(${WF})`, { statecode: 1, statuscode: 2 }, ['If-Match: *']), (e) => {
      assert.ok(isTimeout(e), `read as a timeout: ${e.message}`);
      assert.match(e.message, /it may still land/);
      assertNoSecret(w, e.message, 'an unknown-outcome write');
      return true;
    });
    assert.equal(dvRequests(w).length, 1, 'sent once, never again');
  }
  // a gateway status that DOES carry a Dataverse error is that error, not an unknown outcome
  const w2 = world({ dataverse: () => ({ status: 503, text: JSON.stringify({ error: { code: '0x80040216', message: 'Plugin failed' } }) }) });
  await assert.rejects(fw(w2, { approval: approval() }).send('PATCH', `workflows(${WF})`, { statecode: 1, statuscode: 2 }, ['If-Match: *']), (e) => { assert.ok(!isTimeout(e), e.message); assert.match(e.message, /Plugin failed/); return true; });
  // a READ that failed is still just a failure (nothing it sent could have landed)
  const w3 = world({ dataverse: () => { throw new Error('socket hang up'); } });
  await assert.rejects(fw(w3).whoAmI(), (e) => { assert.ok(!isTimeout(e)); assert.match(e.message, /could not be sent as the flow writer/); return true; });
});

test('review round 2: a 2xx write with an unreadable body is an unknown outcome; an error code is scrubbed; a sign-in timeout never reads as "may still land"', async () => {
  // F2/F9
  let w = world({ dataverse: () => ({ status: 200, text: '{truncated' }) });
  await assert.rejects(fw(w, { approval: approval() }).send('PATCH', `workflows(${WF})`, { statecode: 1, statuscode: 2 }, ['If-Match: *']), (e) => { assert.ok(isTimeout(e), e.message); assert.match(e.message, /it may still land/); return true; });
  // F3: Dataverse echoing the token as the error CODE
  w = world({ dataverse: (m, p, h) => ({ status: 403, text: JSON.stringify({ error: { code: h.Authorization.slice(7), message: 'denied' } }) }) });
  await assert.rejects(fw(w, { approval: approval() }).send('PATCH', `workflows(${WF})`, { statecode: 1, statuscode: 2 }, ['If-Match: *']), (e) => {
    assertNoSecret(w, JSON.stringify({ code: e.code, message: e.message }), 'the error code');
    assert.equal(e.code, '[hidden]');
    return true;
  });
  // F6: the sign-in itself timed out (Entra unreachable, or pwsh ETIMEDOUT): nothing was sent, never the unknown outcome
  w = world({ dataverse: () => ({ status: 204, text: '' }) });
  const io = w.io;
  const real = io.https;
  io.https = async (req) => { if (req.url === TOKEN_URL) throw Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }); return real(req); };
  await assert.rejects(fw(w, { approval: approval() }).send('PATCH', `workflows(${WF})`, { statecode: 1, statuscode: 2 }, ['If-Match: *']), (e) => {
    assert.ok(!isTimeout(e), `a sign-in failure must not read as a timeout: ${e.message}`);
    assert.match(e.message, /nothing was sent to Dataverse/);
    return true;
  });
  assert.equal(dvRequests(w).length, 0, 'nothing reached Dataverse');
});

test('review round 3: any 5xx with no Dataverse error is an unknown outcome; a token across the 400-character cut is hidden; a READ timeout never "may still land"', async () => {
  // F3: a bare 500 page (and 501, 599) to a write: re-read, never "failed"
  for (const status of [500, 501, 599]) {
    const w = world({ dataverse: () => ({ status, text: '<html>Internal Server Error</html>' }) });
    await assert.rejects(fw(w, { approval: approval() }).send('PATCH', `workflows(${WF})`, { statecode: 1, statuscode: 2 }, ['If-Match: *']), (e) => {
      assert.ok(isTimeout(e), `HTTP ${status} read as a timeout: ${e.message}`);
      assert.match(e.message, /it may still land/);
      return true;
    });
    assert.equal(dvRequests(w).length, 1, 'sent once, never again');
  }
  // a 500 that carries Dataverse's own error stays that error; a 4xx without one stays a failure
  let w = world({ dataverse: () => ({ status: 500, text: JSON.stringify({ error: { code: '0x80040265', message: 'Plugin threw' } }) }) });
  await assert.rejects(fw(w, { approval: approval() }).send('PATCH', `workflows(${WF})`, { statecode: 1, statuscode: 2 }, ['If-Match: *']), (e) => { assert.ok(!isTimeout(e), e.message); assert.match(e.message, /Plugin threw/); return true; });
  w = world({ dataverse: () => ({ status: 400, text: '<html>Bad Request</html>' }) });
  await assert.rejects(fw(w, { approval: approval() }).send('PATCH', `workflows(${WF})`, { statecode: 1, statuscode: 2 }, ['If-Match: *']), (e) => { assert.ok(!isTimeout(e), e.message); assert.match(e.message, /failed \(HTTP 400\)/); return true; });
  // F5: the token echoed so that the 400-character cut falls inside it: no piece of it is left
  let tok = null;
  w = world({ dataverse: (m, p, h) => { tok = h.Authorization.slice(7); return { status: 401, text: `${'x'.repeat(250)} Bearer ${tok} trailing` }; } });
  await assert.rejects(fw(w).whoAmI(), (e) => {
    assert.ok(tok && tok.length > 160, 'the token is long enough to cross the cut');
    assert.equal(e.message.includes(tok.slice(0, 20)), false, `a fragment of the token survived: ${e.message}`);
    assert.match(e.message, /Bearer \[hidden\]/);
    assertNoSecret(w, e.message, 'a token across the cut');
    return true;
  });
  // the same across the cut of a success answer that is not JSON (the WhoAmI read)
  tok = null;
  w = world({ dataverse: (m, p, h) => { tok = h.Authorization.slice(7); return { status: 200, text: `${'x'.repeat(250)} Bearer ${tok} trailing` }; } });
  await assert.rejects(fw(w).whoAmI(), (e) => {
    assert.match(e.message, /non-JSON response to GET/);
    assert.equal(e.message.includes(tok.slice(0, 20)), false, `a fragment of the token survived: ${e.message}`);
    assertNoSecret(w, e.message, 'a token across the cut (non-JSON)');
    return true;
  });
  // F10: the WhoAmI READ timing out changed nothing: never "may still land", never read as a write's unknown outcome
  w = world({ dataverse: () => { throw Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }); } });
  await assert.rejects(fw(w).whoAmI(), (e) => {
    assert.doesNotMatch(e.message, /may still land/);
    assert.match(e.message, /got no answer within \d+ s \(a read sent as the flow writer; it changes nothing\)/);
    return true;
  });
});

test('review round 5 F2: ONE sign-in per client; a token that runs out before the write refuses it, never a second sign-in', async () => {
  const w = world({ claims: { exp: Math.floor(Date.now() / 1000) + 302 } });
  const c = fw(w, { approval: approval() });
  await c.whoAmI();
  assert.equal(w.requests.filter((x) => x.url === TOKEN_URL).length, 1, 'signed in once');
  w.now += 189000; // the slow reads after WhoAmI: 112 s left, still more than the send margin, so the token is reused
  await c.send('PATCH', `workflows(${WF})`, { statecode: 1, statuscode: 2 }, ['If-Match: *']);
  assert.equal(w.requests.filter((x) => x.url === TOKEN_URL).length, 1, 'no second sign-in');
  w.now += 100000; // 12 s left: refused, nothing sent, still no second sign-in
  const before = dvRequests(w).length;
  await assert.rejects(c.send('PATCH', `workflows(${WF})`, { statecode: 1, statuscode: 2 }, ['If-Match: *']), (e) => {
    assert.match(e.message, /sign-in for this change ends before the write could go[\s\S]*nothing was sent with it/);
    assert.ok(!isTimeout(e), e.message);
    return true;
  });
  assert.equal(dvRequests(w).length, before, 'nothing reached Dataverse');
  assert.equal(w.requests.filter((x) => x.url === TOKEN_URL).length, 1, 'never a second sign-in');
});

test('review F2: the signature is hidden in standard Base64 too', async () => {
  const w = world({ tokenError: 'signatureStd' });
  await assert.rejects(fw(w).whoAmI(), (e) => {
    assert.ok(w.sigStd && w.sigStd.length > 40 && /[+/=]/.test(w.sigStd), 'the echo is the standard (non-url) Base64 form');
    assert.equal(e.message.includes(w.sigStd), false, 'the standard-Base64 signature was hidden');
    assert.match(e.message, /Signature \[hidden\] is not valid/);
    return true;
  });
});

test('review F4/F10: a flow PATCH is a definition edit or one state pair, nothing else', () => {
  const ok = (b) => FW.checkRoute('PATCH', `workflows(${WF})`, ['If-Match: *'], b);
  assert.equal(ok({ statecode: 1, statuscode: 2 }).write, true);
  assert.equal(ok({ statecode: 0, statuscode: 1 }).write, true);
  assert.equal(ok({ clientdata: '{}' }).write, true);
  assert.equal(ok({ clientdata: '{}', description: 'd', name: 'n' }).write, true);
  for (const b of [
    {}, { statecode: 1 }, { statecode: 1, statuscode: 1 }, { statecode: 2, statuscode: 2 }, { statecode: 1, statuscode: 2, clientdata: '{}' },
    { 'ownerid@odata.bind': '/systemusers(aaaaaaaa-0000-4000-8000-000000000001)' }, { category: 5 }, { clientdata: '{}', type: 1 },
    { clientdata: '{}', statecode: 0 },
  ]) assert.throws(() => ok(b), /a flow PATCH is a definition edit/, JSON.stringify(b));
});

test('review F5/F12: the client tells the certificate\'s expiry once it signed in (never before)', async () => {
  const w = world();
  const c = fw(w);
  assert.equal(c.certificate(), null);
  await c.whoAmI();
  const cert = c.certificate();
  assert.ok(cert && typeof cert.notAfter === 'string' && cert.notAfter.length >= 10, JSON.stringify(cert));
});

test('the signing: the wrong certificate, a signature that does not verify, or no PowerShell 7 all stop before Entra', async () => {
  let w = world({ der: Buffer.from('ANOTHER-CERTIFICATE') });
  await assert.rejects(fw(w).whoAmI(), /the certificate Windows returned is not the one the flow writer's settings name/);
  assert.deepEqual(w.requests, []);
  w = world({ signWith: OTHER.privateKey });
  await assert.rejects(fw(w).whoAmI(), /the signature Windows returned does not verify with the flow writer's certificate/);
  assert.deepEqual(w.requests, []);
  w = world({ spawnError: 'ENOENT' });
  await assert.rejects(fw(w).whoAmI(), /PowerShell 7 \(pwsh\.exe\) was not found/);
  w = world({ spawnError: 'EPERM' });
  await assert.rejects(fw(w).whoAmI(), /security software blocked PowerShell 7/);
  // a certificate not in the store: PowerShell's own words
  w = world();
  await assert.rejects(FW.client(HOST, { config: { ...CFG, thumbprint: 'A'.repeat(40) }, io: w.io }).whoAmI(), /could not be read from Cert:\\CurrentUser\\My: Get-Item: Cannot find path/);
  assert.deepEqual(w.requests, []);
});

test('the settings: three non-secret values in the store\'s config folder; damaged or missing settings are said plainly', () => {
  assert.equal(FW.loadConfig(), null);
  assert.throws(() => FW.client(HOST, { io: world().io }), /this computer has no flow writer set up/);
  assert.throws(() => FW.saveConfig({ tenant: 'x', client: CLIENT, thumbprint: THUMB }), /the tenant id is not a GUID/);
  assert.throws(() => FW.saveConfig({ tenant: TENANT, client: CLIENT, thumbprint: 'abc' }), /40 hex/);
  const { file } = FW.saveConfig({ tenant: TENANT.toUpperCase(), client: CLIENT, thumbprint: THUMB.toLowerCase() });
  assert.ok(file.startsWith(process.env.SBRM_DV_HOME), 'saved in the test store, never the real one');
  assert.deepEqual({ ...FW.loadConfig(), saved: null }, { tenant: TENANT, client: CLIENT, thumbprint: THUMB, saved: null });
  const stored = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(Object.keys(stored).sort(), ['_note', 'client', 'saved', 'tenant', 'thumbprint']);
  fs.writeFileSync(file, '{"tenant":"x"}');
  assert.throws(() => FW.loadConfig(), /are damaged/);
  fs.rmSync(file);
  assert.throws(() => FW.client('http://dev.invalid', { config: CFG, io: world().io }), /not a bare https address/);
});

// ---------- the CLI verbs ----------

test('CLI: Windows flowwriter setup prints exactly its 1.11.49 lines (1.11.51 Mac changes leave Windows alone)', async () => {
  const cli = require('../dataverse-write');
  const quiet = async (fn) => { const o = console.log; console.log = () => {}; try { return await fn(); } finally { console.log = o; } };
  const noDeps = { readConnection: () => { throw new Error('no connection expected'); }, eventConnection: () => { throw new Error('no events expected'); } };
  const keep = FW.IO.platform;
  FW.IO.platform = 'win32';
  try {
    assert.equal(await quiet(() => cli.runCli(['flowwriter', 'setup', '--tenant', TENANT, '--client', CLIENT, '--thumbprint', THUMB], noDeps)), 0);
    assert.deepEqual(cli.lastRun.output, [
      `\nSaved the flow writer for this computer (${FW.configFile()}):`,
      `  tenant ${TENANT}, client id ${CLIENT}, certificate thumbprint ${THUMB}`,
      '  These name the app and the certificate; they are not secrets. The private key stays in Windows.',
      '  Check it: whoami <env> --as flowwriter\n',
    ]);
    // a bad value: the usage refusal, nothing saved
    fs.rmSync(FW.configFile());
    assert.equal(await quiet(() => cli.runCli(['flowwriter', 'setup', '--tenant', 'x', '--client', CLIENT, '--thumbprint', THUMB], noDeps)), 2);
    assert.match(cli.lastRun.output.join('\n'), /REFUSED: flowwriter setup\. Nothing was saved\.\n/);
    assert.equal(FW.loadConfig(), null);
  } finally { FW.IO.platform = keep; }
});

test('CLI: flowwriter setup stores the three values; show prints them; whoami --as flowwriter reads WhoAmI as the app and leaks nothing', async () => {
  const cli = require('../dataverse-write');
  const quiet = async (fn) => { const o = console.log; console.log = () => {}; try { return await fn(); } finally { console.log = o; } };
  const noDeps = { readConnection: () => { throw new Error('no connection expected'); }, eventConnection: () => { throw new Error('no events expected'); } };
  assert.equal(await quiet(() => cli.runCli(['flowwriter', 'setup', '--tenant', TENANT, '--client', CLIENT, '--thumbprint', 'nope'], noDeps)), 2);
  assert.equal(FW.loadConfig(), null);
  assert.equal(await quiet(() => cli.runCli(['flowwriter', 'setup', '--tenant', TENANT, '--client', CLIENT, '--thumbprint', THUMB], noDeps)), 0);
  assert.equal(FW.loadConfig().thumbprint, THUMB);
  assert.equal(await quiet(() => cli.runCli(['flowwriter', 'show'], noDeps)), 0);
  assert.match(cli.lastRun.output.join('\n'), new RegExp(`client id ${CLIENT}, certificate thumbprint ${THUMB}`));

  const REAL_HOST = 'https://sbrmfedev.crm.dynamics.com';
  const w = world({ host: REAL_HOST });
  const ME = 'a0000000-0000-4000-8000-0000000000a1';
  const ROLE = (name, template = null, ismanaged = false) => ({ roleid: 'f1000000-0000-4000-8000-00000000f0a1', name, ismanaged, _roletemplateid_value: template });
  let heldRoles = [ROLE('System Customizer', '119f245c-3cc8-4b62-b31c-d1a046ced15d', true)];
  const readDv = {
    get(p) {
      if (p === 'WhoAmI') return { UserId: ME };
      if (p.startsWith(`systemusers(${ME})?`)) return { fullname: 'Admin Person', internalemailaddress: 'admin@example.org', domainname: 'admin@example.org' };
      if (p.startsWith('sbrm_dataversewriteaccesses')) return { value: [{ sbrm_name: '# SBRM Toolkit Flow Writer', sbrm_email: CLIENT, sbrm_level: 'flowwriter', sbrm_merge: false }] };
      if (p.startsWith('systemusers?')) { assert.match(decodeURIComponent(p), new RegExp(`applicationid eq ${CLIENT}`)); return { value: [{ systemuserid: FLOWWRITER.user, fullname: FLOWWRITER.name, isdisabled: false, applicationid: CLIENT }] }; }
      if (p.startsWith(`systemusers(${FLOWWRITER.user})/systemuserroles_association`)) return { value: heldRoles };
      if (p.startsWith(`systemusers(${FLOWWRITER.user})/teammembership_association`)) return { value: [] };
      throw new Error(`unexpected read ${p}`);
    },
  };
  const deps = { readConnection: () => readDv, flowWriter: (host, opts) => FW.client(host, { ...opts, io: w.io }), eventConnection: () => { throw new Error('no events expected'); } };
  const code = await quiet(() => cli.runCli(['whoami', 'fedev', '--as', 'flowwriter'], deps));
  const out = cli.lastRun.output.join('\n');
  assert.equal(code, 0, out);
  assert.match(out, new RegExp(`The flow writer \\(client id ${CLIENT}\\) in the Donor App Dev`));
  assert.match(out, new RegExp(`Dataverse user: ${FLOWWRITER.user}`));
  assert.match(out, /its application user is # SBRM Toolkit Flow Writer \([0-9a-f-]+\), the same user the token reads as/);
  // its roles, judged by the SAME lookup plan and apply use (build-out; review F20). Donor App Dev is a dev copy in the
  // real envs.json, so System Customizer is accepted there; System Administrator never is.
  assert.match(out, /Security roles \(direct and through teams\): System Customizer; plan and apply accept them/);
  heldRoles = [ROLE('System Administrator', '627090ff-40a3-4053-8790-584edc5be201', true)];
  assert.equal(await quiet(() => cli.runCli(['whoami', 'fedev', '--as', 'flowwriter'], deps)), 0);
  assert.match(cli.lastRun.output.join('\n'), /!! Plan and apply would refuse: the flow writer's application user holds System Administrator in the Donor App Dev/);
  heldRoles = [{}];
  assert.equal(await quiet(() => cli.runCli(['whoami', 'fedev', '--as', 'flowwriter'], deps)), 0);
  assert.match(cli.lastRun.output.join('\n'), /!! Plan and apply would refuse: the security roles of .*could not be read/);
  // three runs above, and the ONLY request ever sent as the app is the fixed WhoAmI read
  assert.deepEqual([...new Set(dvRequests(w).map((r) => `${r.method} ${r.url}`))], [`GET ${REAL_HOST}/api/data/v9.2/WhoAmI`]);
  assert.equal(dvRequests(w).length, 3);
  assert.equal(w.lastForm.scope, `${REAL_HOST}/.default`);
  assertNoSecret(w, out, 'the whoami output');
  // nothing under the test store holds a secret either (events, logs, settings)
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  for (const f of walk(process.env.SBRM_DV_HOME)) assertNoSecret(w, fs.readFileSync(f, 'utf8'), f);
  assert.equal(await quiet(() => cli.runCli(['whoami', 'fedev', '--as', 'someone'], deps)), 2);
  fs.rmSync(FW.configFile());
});

// ---------- end to end: the component apply over the REAL write connection and the REAL transport, on fakes ----------

// A component fake whose flow-writer calls go through W.writeConnection + FW.client, with the fake world's Dataverse
// applying the PATCH to the fake's own data as the flow writer.
function wired(w, { approvalObj = approval() } = {}) {
  const dv = fakeComponentDv({ email: 'admin@example.org', host: HOST });
  Object.assign(dv.data.workflows[IDS.flow], { statecode: 0, statuscode: 1 });
  dv.data.callbackregistrations = [];
  dv.connectionOwnerSaves = true;
  const fakeUpdate = dv.update;
  const wc = W.writeConnection(HOST, { binary: 'never-run', version: 'x' }, { approval: approvalObj, flowWriter: (h, o) => FW.client(h, { ...o, config: CFG, io: w.io }) });
  w.dataverse = w.dataverse || ((method, p, headers, body) => {
    if (p === 'WhoAmI') return { status: 200, text: JSON.stringify({ UserId: FLOWWRITER.user }) };
    const id = /^workflows\(([^)]+)\)$/.exec(p)[1];
    try { fakeUpdate('workflows', id, JSON.parse(body), headers['If-Match'], { via: 'flowwriter' }); } catch (e) {
      return { status: e.status || 412, text: JSON.stringify({ error: { code: e.code, message: `${e.message} (seen ${headers.Authorization})` } }) };
    }
    return { status: 204, text: '' };
  });
  dv.update = (set, id, body, etag, opts = {}) => (opts.via ? wc.update(set, id, body, etag, opts) : fakeUpdate(set, id, body, etag, opts));
  dv.flowWriterWhoAmI = () => wc.flowWriterWhoAmI();
  dv.flowWriterClientId = () => wc.flowWriterClientId();
  return dv;
}
const ACCESS = { people: { 'admin@example.org': { envs: { fedev: 'admin' } } }, service: { fedev: ['appadmin@example.org'] }, flowwriter: { fedev: [CLIENT] } };
const ctx = { envs: ENVS, access: ACCESS, warnRows: 50, flowWriterClientId: CLIENT, readEnv: () => { throw new Error('no dev read'); } };
function onJob(dv) {
  return C.validateComponentJob({ contract: 'sbrm-dv-job/1', kind: 'component', env: 'fedev', source: 'claude-session', reason: 'Turn it on as the flow writer.',
    component: { set: 'workflows', id: IDS.flow, name: 'Add Soft Credit' }, mode: 'on', snapshot_hash: C.snapshot('workflows', dv.data.workflows[IDS.flow]).hash,
    intent: { verb: 'on', component: 'flow', name: 'Add Soft Credit' }, act_as: 'flow_writer' }, { envs: ENVS }).job;
}
async function applyWired(dv, plan) {
  const file = path.join(HOME, `wired-${crypto.randomBytes(3).toString('hex')}.json`);
  fs.writeFileSync(file, '{}');
  const shown = [];
  const res = await C.applyComponent({ ...plan, created: new Date().toISOString() }, { access: ACCESS, connect: () => dv, confirm: (x) => { shown.push(x); return { approved: true }; }, sleep: () => {} },
    { id: '20261123-190000-abcdef01', file, fs });
  return { res, shown };
}

test('end to end: an on sent through the real write connection and transport lands as the flow writer; nothing secret in the outcome', async () => {
  const w = world();
  const dv = wired(w);
  const plan = await C.planComponent(dv, onJob(dv), ctx);
  const { res, shown } = await applyWired(dv, plan);
  assert.equal(res.outcome, 'applied', JSON.stringify(res.rows));
  assert.equal(dv.data.workflows[IDS.flow].statecode, 1);
  assert.equal(dv.data.workflows[IDS.flow]._modifiedby_value, FLOWWRITER.user);
  assert.deepEqual(dvRequests(w).map((r) => `${r.method} ${r.url.replace(`${HOST}/api/data/v9.2/`, '')}`), ['GET WhoAmI', `PATCH workflows(${IDS.flow})`]);
  assert.equal(w.requests.filter((r) => r.url === TOKEN_URL).length, 1, 'one sign-in, minted after the approval');
  assertNoSecret(w, res, 'the apply outcome and entry');
  assertNoSecret(w, shown, 'the prompt');
  assertNoSecret(w, plan, 'the plan');
});

test('end to end: Power Automate refusing the app keeps its words in the outcome, without the token', async () => {
  const w = world();
  const dv = wired(w);
  dv.sharedToFlowWriter = false;
  const { res } = await applyWired(dv, await C.planComponent(dv, onJob(dv), ctx));
  assert.equal(res.outcome, 'applied with problems');
  assert.match(res.rows[0].outcome, /^refused: Power Automate refused the write sent as # SBRM Toolkit Flow Writer[\s\S]*Power Automate said: PATCH api\/data\/v9\.2\/workflows\([0-9a-f-]+\): Flow client error returned with status code "Forbidden"[\s\S]*ConnectionAuthorizationFailed/);
  assert.match(res.rows[0].outcome, /seen Bearer \[hidden\]/);
  assertNoSecret(w, res, 'a refused apply');
  assert.equal(dv.data.workflows[IDS.flow].statecode, 0);
});

test('end to end: a token for another client or environment stops the apply at WhoAmI; nothing is written', async () => {
  for (const claims of [{ appid: IDS.dev2 }, { aud: 'https://sbrmdonorapp.crm.dynamics.com/' }, { tid: 'b0000000-0000-4000-8000-0000000000e2' }]) {
    const w = world({ claims });
    const dv = wired(w);
    const plan = await C.planComponent(dv, onJob(dv), ctx);
    await assert.rejects(applyWired(dv, plan), (e) => {
      assert.equal(e.name, 'ApplyRefused');
      assert.match(e.message, /the flow writer's sign-in check failed for this change \(signing in, then the one WhoAmI read\): the token Entra returned is not the flow writer's[\s\S]*Nothing was written\.$/);
      assertNoSecret(w, e.message, 'the refusal');
      return true;
    });
    assert.deepEqual(dvRequests(w), [], 'no request reached Dataverse');
    assert.equal(dv.data.workflows[IDS.flow].statecode, 0);
  }
});

test('end to end: an approval the write connection does not hold sends nothing (the transport checks the ticket too)', async () => {
  const w = world();
  const dv = wired(w, { approvalObj: null });
  const plan = await C.planComponent(dv, onJob(dv), ctx);
  await assert.rejects(applyWired(dv, plan), /the flow writer's sign-in check failed for this change \(signing in, then the one WhoAmI read\): refusing to GET WhoAmI without an approval/);
  assert.deepEqual(w.requests, []);
  assert.deepEqual(w.spawns, []);
  // and the transport alone, handed a forged approval, refuses the PATCH
  const forged = FW.client(HOST, { config: CFG, io: w.io, approval: { key: '20261123-190000-abcdef01', sig: '0'.repeat(64), created: new Date().toISOString(), nonce: '00' } });
  await assert.rejects(forged.send('PATCH', `workflows(${IDS.flow})`, { statecode: 1, statuscode: 2 }, ['If-Match: *']), /without an approval/);
  assert.deepEqual(w.requests, []);
  void flowCd;
});

// ---- build-out 11/30/26: this computer's flow writer for the health check ----

test('build-out: status() reads the settings and the public certificate only; nothing is signed, nothing is sent', () => {
  const w = world();
  const now = Date.parse('2027-10-24T00:00:00Z');
  const s = FW.status({ config: CFG, io: w.io, nowMs: now });
  assert.deepEqual(s, { set_up: true, client: CLIENT, notAfter: '2027-11-23T00:00:00.000Z', days: 30 });
  assert.equal(w.requests.length, 0, 'no request at all (no token, no Dataverse)');
  assert.equal(w.signatures.length, 0, 'nothing was signed');
  assert.equal(FW.status({ config: CFG, io: w.io, nowMs: Date.parse('2027-11-24T00:00:00Z') }).days, -1);
  assert.equal(FW.status({ config: CFG, io: w.io, nowMs: Date.parse('2027-10-24T12:00:00Z') }).days, 29, 'part of a day is not a day left');
  // not set up; damaged settings; a certificate Windows cannot hand back
  assert.deepEqual(FW.status({ config: null, io: w.io }), { set_up: false });
  const bad = FW.status({ config: { ...CFG, thumbprint: 'nope' }, io: w.io });
  assert.equal(bad.set_up, true);
  assert.equal(bad.client, null);
  assert.match(bad.error, /settings are damaged/);
  const gone = FW.status({ config: CFG, io: { ...w.io, run: () => ({ status: 1, stdout: '', stderr: 'Cannot find path' }) } });
  assert.equal(gone.client, CLIENT);
  assert.match(gone.error, /certificate .*could not be read/);
  assertNoSecret(w, JSON.stringify([s, bad, gone]), 'the status');
});
