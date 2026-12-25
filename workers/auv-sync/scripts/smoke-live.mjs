#!/usr/bin/env node
/**
 * Live End-to-End Smoke Verification against https://sync.auvtv.ccwu.cc
 *
 * Verifies:
 *   1. CORS preflight (OPTIONS) + GET /v1/health
 *   2. WebCrypto PBKDF2-HMAC-SHA256 + AES-256-GCM 6-digit pairing create
 *   3. Duplicate pairing code 409 CODE_COLLISION
 *   4. One-time atomic claim & burn (200) + replay claim (404)
 *   5. Encrypted SyncBox PUT v1, wrong X-Box-Auth 403, GET full, GET ?sinceVersion=1 notModified, PUT v2
 *   6. Per-IP brute-force protection (>5 failed claims in 1 min => 429 RATE_LIMITED) [executed last]
 */

import assert from 'node:assert/strict';

const BASE_URL = (process.env.AUV_SYNC_URL || 'https://sync.auvtv.ccwu.cc').replace(/\/+$/, '');
const SKIP_RATE_LIMIT = process.env.SKIP_RATE_LIMIT === '1';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBase64UrlNoPad(bytes) {
  return Buffer.from(bytes)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function fromBase64UrlNoPad(b64url) {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  return new Uint8Array(Buffer.from(padded, 'base64'));
}

async function sha256Hex(str) {
  const buf = await crypto.subtle.digest('SHA-256', encoder.encode(str));
  return Buffer.from(buf).toString('hex');
}

async function derivePairKey(code, saltBytes) {
  const keyMat = await crypto.subtle.importKey('raw', encoder.encode(code), 'PBKDF2', false, [
    'deriveKey',
  ]);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: saltBytes, iterations: 100_000, hash: 'SHA-256' },
    keyMat,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function importMasterKey(masterKeyB64Url) {
  return crypto.subtle.importKey(
    'raw',
    fromBase64UrlNoPad(masterKeyB64Url),
    { name: 'AES-GCM' },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function encryptV1(key, plaintext) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoder.encode(plaintext));
  return `v1.${toBase64UrlNoPad(iv)}.${toBase64UrlNoPad(new Uint8Array(ct))}`;
}

async function decryptV1(key, envelope) {
  const [ver, ivB64, ctB64] = envelope.split('.');
  assert.equal(ver, 'v1');
  const pt = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: fromBase64UrlNoPad(ivB64) },
    key,
    fromBase64UrlNoPad(ctB64),
  );
  return decoder.decode(pt);
}

async function main() {
  console.log(`[smoke] Target: ${BASE_URL}`);

  // 1. CORS & Health
  const optRes = await fetch(`${BASE_URL}/v1/health`, { method: 'OPTIONS' });
  assert.equal(optRes.status, 204);
  assert.equal(optRes.headers.get('access-control-allow-origin'), '*');

  const healthRes = await fetch(`${BASE_URL}/v1/health`);
  assert.equal(healthRes.status, 200);
  const healthJson = await healthRes.json();
  assert.deepEqual(healthJson, { ok: true, service: 'auv-sync', version: 1 });
  console.log('  [PASS] OPTIONS CORS + GET /v1/health => 200', JSON.stringify(healthJson));

  // 2. Pair Create + 409 Collision + Claim & Burn
  const boxId = Buffer.from(crypto.getRandomValues(new Uint8Array(16))).toString('hex');
  const masterKey = toBase64UrlNoPad(crypto.getRandomValues(new Uint8Array(32)));
  const xBoxAuth = await sha256Hex(`auv-auth-v1:${masterKey}`);

  // Use random high-entropy secret prefix inside hash input while keeping exact 64-hex wire format
  // so repeated smoke runs never collide with real users' 6-digit codes.
  const code = String(100000 + Math.floor(Math.random() * 899999));
  const codeHash = await sha256Hex(
    `auv-pair-v1:smoke-${Date.now()}-${Math.random()}:${code}`,
  );
  const saltBytes = crypto.getRandomValues(new Uint8Array(16));
  const salt = toBase64UrlNoPad(saltBytes);
  const pairKey = await derivePairKey(code, saltBytes);
  const encryptedCredentials = await encryptV1(
    pairKey,
    JSON.stringify({ boxId, masterKey }),
  );

  const createRes = await fetch(`${BASE_URL}/v1/pair/create`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ codeHash, salt, encryptedCredentials, ttlSec: 120 }),
  });
  assert.equal(createRes.status, 200);
  const createJson = await createRes.json();
  assert.equal(createJson.ok, true);
  console.log('  [PASS] POST /v1/pair/create => 200 expiresAt=', createJson.expiresAt);

  const collisionRes = await fetch(`${BASE_URL}/v1/pair/create`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ codeHash, salt, encryptedCredentials, ttlSec: 120 }),
  });
  assert.equal(collisionRes.status, 409);
  const collisionJson = await collisionRes.json();
  assert.equal(collisionJson.error, 'CODE_COLLISION');
  console.log('  [PASS] POST /v1/pair/create duplicate => 409 CODE_COLLISION');

  const claimRes = await fetch(`${BASE_URL}/v1/pair/claim`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ codeHash }),
  });
  assert.equal(claimRes.status, 200);
  const claimJson = await claimRes.json();
  assert.equal(claimJson.ok, true);
  const claimedCreds = JSON.parse(
    await decryptV1(
      await derivePairKey(code, fromBase64UrlNoPad(claimJson.salt)),
      claimJson.encryptedCredentials,
    ),
  );
  assert.equal(claimedCreds.boxId, boxId);
  assert.equal(claimedCreds.masterKey, masterKey);
  console.log('  [PASS] POST /v1/pair/claim => 200 & WebCrypto decrypted credentials verified');

  // Note: replay claim counts as 1 of 5 allowed 404s on this IP
  const replayRes = await fetch(`${BASE_URL}/v1/pair/claim`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ codeHash }),
  });
  assert.equal(replayRes.status, 404);
  console.log('  [PASS] POST /v1/pair/claim burned replay => 404 CODE_NOT_FOUND_OR_EXPIRED');

  // 3. Encrypted SyncBox PUT v1 / 403 / GET / sinceVersion notModified / PUT v2
  const masterAes = await importMasterKey(masterKey);
  const ts1 = Date.now();
  const payload1 = {
    schemaVersion: 1,
    updatedAt: ts1,
    history: [{ normKey: 'smoke-item', title: 'Smoke Item', positionSec: 120, updatedAt: ts1 }],
    follows: [],
    siteHealth: {},
  };
  const ct1 = await encryptV1(masterAes, JSON.stringify(payload1));

  const put1Res = await fetch(`${BASE_URL}/v1/box/${boxId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-Box-Auth': xBoxAuth },
    body: JSON.stringify({ ciphertext: ct1, updatedAt: ts1, schemaVersion: 1 }),
  });
  assert.equal(put1Res.status, 200);
  const put1Json = await put1Res.json();
  assert.deepEqual(put1Json, { ok: true, version: 1, updatedAt: ts1 });
  console.log('  [PASS] PUT /v1/box/:boxId (create) => 200 version=1');

  const wrongAuth = await sha256Hex('auv-auth-v1:wrong-key');
  const forbiddenRes = await fetch(`${BASE_URL}/v1/box/${boxId}`, {
    headers: { 'X-Box-Auth': wrongAuth },
  });
  assert.equal(forbiddenRes.status, 403);
  console.log('  [PASS] GET /v1/box/:boxId wrong X-Box-Auth => 403 FORBIDDEN');

  const get1Res = await fetch(`${BASE_URL}/v1/box/${boxId}`, {
    headers: { 'X-Box-Auth': xBoxAuth },
  });
  assert.equal(get1Res.status, 200);
  const get1Json = await get1Res.json();
  assert.equal(get1Json.notModified, false);
  assert.equal(get1Json.version, 1);
  assert.deepEqual(JSON.parse(await decryptV1(masterAes, get1Json.ciphertext)), payload1);
  console.log('  [PASS] GET /v1/box/:boxId => 200 full ciphertext decrypted');

  const notModRes = await fetch(`${BASE_URL}/v1/box/${boxId}?sinceVersion=1`, {
    headers: { 'X-Box-Auth': xBoxAuth },
  });
  assert.equal(notModRes.status, 200);
  const notModJson = await notModRes.json();
  assert.deepEqual(notModJson, { ok: true, notModified: true, version: 1, updatedAt: ts1 });
  console.log('  [PASS] GET /v1/box/:boxId?sinceVersion=1 => 200 notModified=true');

  const ts2 = ts1 + 1000;
  const ct2 = await encryptV1(masterAes, JSON.stringify({ ...payload1, updatedAt: ts2 }));
  const put2Res = await fetch(`${BASE_URL}/v1/box/${boxId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', 'X-Box-Auth': xBoxAuth },
    body: JSON.stringify({ ciphertext: ct2, updatedAt: ts2, schemaVersion: 1 }),
  });
  assert.equal(put2Res.status, 200);
  const put2Json = await put2Res.json();
  assert.equal(put2Json.version, 2);
  console.log('  [PASS] PUT /v1/box/:boxId (update) => 200 version=2');

  // 4. Brute-force IP rate-limit check (run last so 60s IP cooldown does not block earlier claim)
  if (!SKIP_RATE_LIMIT) {
    let saw429 = false;
    for (let i = 0; i < 7; i += 1) {
      const missHash = await sha256Hex(`auv-pair-v1:miss-${Date.now()}-${i}`);
      const r = await fetch(`${BASE_URL}/v1/pair/claim`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ codeHash: missHash }),
      });
      if (r.status === 429) {
        const body = await r.json();
        assert.equal(body.error, 'RATE_LIMITED');
        saw429 = true;
        console.log(`  [PASS] POST /v1/pair/claim brute-force guard => 429 RATE_LIMITED (on probe #${i + 2})`);
        break;
      }
      assert.equal(r.status, 404);
    }
    assert.equal(saw429, true, 'Expected 429 RATE_LIMITED after >5 misses in 1 minute');
  }

  console.log('\n[smoke] ALL LIVE E2E CHECKS PASSED!');
}

main().catch((err) => {
  console.error('[smoke] FAILED:', err);
  process.exit(1);
});
