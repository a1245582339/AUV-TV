import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createSyncHandler, sha256Hex } from '../src/index.ts';
import { createTestD1Database } from './d1SqliteAdapter.ts';

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBase64UrlNoPad(bytes: Uint8Array): string {
  return Buffer.from(bytes)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '');
}

function fromBase64UrlNoPad(b64url: string): Uint8Array {
  const b64 = b64url.replace(/-/g, '+').replace(/_/g, '/');
  const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
  return new Uint8Array(Buffer.from(padded, 'base64'));
}

function toHex(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('hex');
}

async function derivePairAesKey(code: string, salt: Uint8Array): Promise<CryptoKey> {
  const baseKey = await crypto.subtle.importKey(
    'raw',
    encoder.encode(code),
    'PBKDF2',
    false,
    ['deriveKey'],
  );
  return crypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt,
      iterations: 100_000,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function importMasterAesKey(masterKeyB64Url: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    fromBase64UrlNoPad(masterKeyB64Url),
    { name: 'AES-GCM' },
    false,
    ['encrypt', 'decrypt'],
  );
}

async function encryptV1(key: CryptoKey, plaintextJson: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ctBuf = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    encoder.encode(plaintextJson),
  );
  return `v1.${toBase64UrlNoPad(iv)}.${toBase64UrlNoPad(new Uint8Array(ctBuf))}`;
}

async function decryptV1(key: CryptoKey, envelope: string): Promise<string> {
  const parts = envelope.split('.');
  assert.equal(parts.length, 3);
  assert.equal(parts[0], 'v1');
  const iv = fromBase64UrlNoPad(parts[1]);
  const ct = fromBase64UrlNoPad(parts[2]);
  const ptBuf = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
  return decoder.decode(ptBuf);
}

describe('auv-sync Cloudflare Worker + D1 protocol suite', () => {
  it('serves GET /v1/health and full CORS preflight headers', async () => {
    const ctx = createTestD1Database();
    try {
      const handler = createSyncHandler();

      const preflight = await handler(
        new Request('https://sync.auvtv.ccwu.cc/v1/box/0123456789abcdef0123456789abcdef', {
          method: 'OPTIONS',
        }),
        { DB: ctx.db },
      );
      assert.equal(preflight.status, 204);
      assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), '*');
      assert.equal(
        preflight.headers.get('Access-Control-Allow-Methods'),
        'GET, POST, PUT, OPTIONS',
      );
      assert.equal(
        preflight.headers.get('Access-Control-Allow-Headers'),
        'Content-Type, X-Box-Auth',
      );

      const res = await handler(
        new Request('https://sync.auvtv.ccwu.cc/v1/health'),
        { DB: ctx.db },
      );
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('Access-Control-Allow-Origin'), '*');
      const body = await res.json();
      assert.deepEqual(body, { ok: true, service: 'auv-sync', version: 1 });
    } finally {
      ctx.close();
    }
  });

  it('completes full WebCrypto E2EE 6-digit pairing, burn-on-claim, and SyncStateV1 PUT/GET/notModified', async () => {
    const ctx = createTestD1Database();
    try {
      let currentNow = 1_766_640_000_000;
      const handler = createSyncHandler({ now: () => currentNow });

      // 1. Device A creates box identity
      const boxId = toHex(crypto.getRandomValues(new Uint8Array(16)));
      const masterKey = toBase64UrlNoPad(crypto.getRandomValues(new Uint8Array(32)));
      const xBoxAuth = await sha256Hex(`auv-auth-v1:${masterKey}`);

      // 2. Device A creates 6-digit pairing code
      const code = '583921';
      const codeHash = await sha256Hex(`auv-pair-v1:${code}`);
      const saltBytes = crypto.getRandomValues(new Uint8Array(16));
      const salt = toBase64UrlNoPad(saltBytes);
      const pairKeyA = await derivePairAesKey(code, saltBytes);
      const encryptedCredentials = await encryptV1(
        pairKeyA,
        JSON.stringify({ boxId, masterKey }),
      );

      const createRes = await handler(
        new Request('https://sync.auvtv.ccwu.cc/v1/pair/create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            codeHash,
            salt,
            encryptedCredentials,
            ttlSec: 600,
          }),
        }),
        { DB: ctx.db },
      );
      assert.equal(createRes.status, 200);
      const createBody = (await createRes.json()) as { ok: boolean; expiresAt: number };
      assert.equal(createBody.ok, true);
      assert.equal(createBody.expiresAt, currentNow + 600_000);

      // 3. Collision detection: duplicate active codeHash returns 409 CODE_COLLISION
      const collisionRes = await handler(
        new Request('https://sync.auvtv.ccwu.cc/v1/pair/create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            codeHash,
            salt,
            encryptedCredentials,
            ttlSec: 600,
          }),
        }),
        { DB: ctx.db },
      );
      assert.equal(collisionRes.status, 409);
      assert.deepEqual(await collisionRes.json(), { ok: false, error: 'CODE_COLLISION' });

      // 4. Device B claims the 6-digit pairing code (burn after reading)
      const claimRes = await handler(
        new Request('https://sync.auvtv.ccwu.cc/v1/pair/claim', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'CF-Connecting-IP': '198.51.100.12',
          },
          body: JSON.stringify({ codeHash }),
        }),
        { DB: ctx.db },
      );
      assert.equal(claimRes.status, 200);
      const claimBody = (await claimRes.json()) as {
        ok: boolean;
        salt: string;
        encryptedCredentials: string;
      };
      assert.equal(claimBody.ok, true);
      assert.equal(claimBody.salt, salt);

      const pairKeyB = await derivePairAesKey(code, fromBase64UrlNoPad(claimBody.salt));
      const claimedCreds = JSON.parse(
        await decryptV1(pairKeyB, claimBody.encryptedCredentials),
      ) as { boxId: string; masterKey: string };
      assert.equal(claimedCreds.boxId, boxId);
      assert.equal(claimedCreds.masterKey, masterKey);

      // 5. Second claim of burned code immediately returns 404
      const replayClaimRes = await handler(
        new Request('https://sync.auvtv.ccwu.cc/v1/pair/claim', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'CF-Connecting-IP': '198.51.100.13',
          },
          body: JSON.stringify({ codeHash }),
        }),
        { DB: ctx.db },
      );
      assert.equal(replayClaimRes.status, 404);
      assert.deepEqual(await replayClaimRes.json(), {
        ok: false,
        error: 'CODE_NOT_FOUND_OR_EXPIRED',
      });

      // 6. Before initial PUT, GET /v1/box/:boxId returns 404 BOX_NOT_FOUND
      const preGetRes = await handler(
        new Request(`https://sync.auvtv.ccwu.cc/v1/box/${boxId}`, {
          headers: { 'X-Box-Auth': xBoxAuth },
        }),
        { DB: ctx.db },
      );
      assert.equal(preGetRes.status, 404);
      assert.deepEqual(await preGetRes.json(), { ok: false, error: 'BOX_NOT_FOUND' });

      // 7. Device A pushes initial encrypted SyncStateV1 -> version 1
      const aesMasterA = await importMasterAesKey(masterKey);
      const stateV1 = {
        schemaVersion: 1,
        updatedAt: currentNow,
        subscriptions: {
          vodUrl: 'https://example.com/vod.json',
          liveUrl: 'https://example.com/live.m3u',
          updatedAt: currentNow,
        },
        history: [
          {
            normKey: '庆余年第二季',
            title: '庆余年 第二季 [4K]',
            episodeIndex: 11,
            episodeName: '第12集',
            positionSec: 1425,
            durationSec: 2700,
            updatedAt: currentNow,
          },
        ],
        follows: [],
        siteHealth: {},
      };
      const ct1 = await encryptV1(aesMasterA, JSON.stringify(stateV1));

      const put1Res = await handler(
        new Request(`https://sync.auvtv.ccwu.cc/v1/box/${boxId}`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            'X-Box-Auth': xBoxAuth,
          },
          body: JSON.stringify({
            ciphertext: ct1,
            updatedAt: currentNow,
            schemaVersion: 1,
          }),
        }),
        { DB: ctx.db },
      );
      assert.equal(put1Res.status, 200);
      assert.deepEqual(await put1Res.json(), {
        ok: true,
        version: 1,
        updatedAt: currentNow,
      });

      // Verify zero plaintext & hashed auth token in D1 database
      const rawRow = ctx.raw
        .prepare('SELECT auth_hash, ciphertext FROM sync_boxes WHERE box_id = ?')
        .get(boxId) as { auth_hash: string; ciphertext: string };
      assert.notEqual(rawRow.auth_hash, xBoxAuth);
      assert.equal(rawRow.auth_hash, await sha256Hex(xBoxAuth));
      assert.equal(rawRow.ciphertext.includes('庆余年'), false);

      // 8. Wrong X-Box-Auth returns 403 FORBIDDEN on both PUT and GET
      const wrongAuth = await sha256Hex('auv-auth-v1:wrong-master-key');
      const badPutRes = await handler(
        new Request(`https://sync.auvtv.ccwu.cc/v1/box/${boxId}`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            'X-Box-Auth': wrongAuth,
          },
          body: JSON.stringify({
            ciphertext: ct1,
            updatedAt: currentNow + 1000,
            schemaVersion: 1,
          }),
        }),
        { DB: ctx.db },
      );
      assert.equal(badPutRes.status, 403);
      assert.deepEqual(await badPutRes.json(), { ok: false, error: 'FORBIDDEN' });

      const badGetRes = await handler(
        new Request(`https://sync.auvtv.ccwu.cc/v1/box/${boxId}`, {
          headers: { 'X-Box-Auth': wrongAuth },
        }),
        { DB: ctx.db },
      );
      assert.equal(badGetRes.status, 403);
      assert.deepEqual(await badGetRes.json(), { ok: false, error: 'FORBIDDEN' });

      // 9. Device B pulls full state and decrypts with claimed masterKey
      const xBoxAuthB = await sha256Hex(`auv-auth-v1:${claimedCreds.masterKey}`);
      const get1Res = await handler(
        new Request(`https://sync.auvtv.ccwu.cc/v1/box/${claimedCreds.boxId}`, {
          headers: { 'X-Box-Auth': xBoxAuthB },
        }),
        { DB: ctx.db },
      );
      assert.equal(get1Res.status, 200);
      const get1Body = (await get1Res.json()) as {
        ok: boolean;
        notModified: boolean;
        version: number;
        updatedAt: number;
        ciphertext: string;
      };
      assert.equal(get1Body.ok, true);
      assert.equal(get1Body.notModified, false);
      assert.equal(get1Body.version, 1);

      const aesMasterB = await importMasterAesKey(claimedCreds.masterKey);
      const decryptedState = JSON.parse(await decryptV1(aesMasterB, get1Body.ciphertext));
      assert.deepEqual(decryptedState, stateV1);

      // 10. Conditional pull with ?sinceVersion=1 returns notModified: true without ciphertext
      const getNotModRes = await handler(
        new Request(`https://sync.auvtv.ccwu.cc/v1/box/${boxId}?sinceVersion=1`, {
          headers: { 'X-Box-Auth': xBoxAuthB },
        }),
        { DB: ctx.db },
      );
      assert.equal(getNotModRes.status, 200);
      assert.deepEqual(await getNotModRes.json(), {
        ok: true,
        notModified: true,
        version: 1,
        updatedAt: currentNow,
      });

      // 11. Device B updates box -> version increments to 2 -> sinceVersion=1 now returns full ciphertext
      currentNow += 30_000;
      const ct2 = await encryptV1(
        aesMasterB,
        JSON.stringify({ ...stateV1, updatedAt: currentNow }),
      );
      const put2Res = await handler(
        new Request(`https://sync.auvtv.ccwu.cc/v1/box/${boxId}`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            'X-Box-Auth': xBoxAuthB,
          },
          body: JSON.stringify({
            ciphertext: ct2,
            updatedAt: currentNow,
            schemaVersion: 1,
          }),
        }),
        { DB: ctx.db },
      );
      assert.equal(put2Res.status, 200);
      assert.deepEqual(await put2Res.json(), {
        ok: true,
        version: 2,
        updatedAt: currentNow,
      });

      const getDeltaRes = await handler(
        new Request(`https://sync.auvtv.ccwu.cc/v1/box/${boxId}?sinceVersion=1`, {
          headers: { 'X-Box-Auth': xBoxAuth },
        }),
        { DB: ctx.db },
      );
      assert.equal(getDeltaRes.status, 200);
      const getDeltaBody = (await getDeltaRes.json()) as {
        notModified: boolean;
        version: number;
        ciphertext: string;
      };
      assert.equal(getDeltaBody.notModified, false);
      assert.equal(getDeltaBody.version, 2);
      assert.equal(getDeltaBody.ciphertext, ct2);
    } finally {
      ctx.close();
    }
  });

  it('enforces per-IP 1-minute brute-force rate limit (>5 404s => 429) without deleting valid codes', async () => {
    const ctx = createTestD1Database();
    try {
      let currentNow = 1_766_650_000_000;
      const handler = createSyncHandler({ now: () => currentNow });

      // Seed a valid pairing code that must survive brute-force misses
      const validHash = await sha256Hex('auv-pair-v1:849201');
      const sampleEnvelope =
        'v1.AAAAAAAAAAAAAAAA.BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
      const createRes = await handler(
        new Request('https://sync.auvtv.ccwu.cc/v1/pair/create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            codeHash: validHash,
            salt: 'abcdefghijklmnop',
            encryptedCredentials: sampleEnvelope,
            ttlSec: 600,
          }),
        }),
        { DB: ctx.db },
      );
      assert.equal(createRes.status, 200);

      // Same attacker IP fails 5 times -> 404; 6th attempt -> 429 RATE_LIMITED
      const attackerIp = '203.0.113.77';
      for (let i = 1; i <= 5; i += 1) {
        const missHash = await sha256Hex(`auv-pair-v1:10000${i}`);
        const res = await handler(
          new Request('https://sync.auvtv.ccwu.cc/v1/pair/claim', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'CF-Connecting-IP': attackerIp,
            },
            body: JSON.stringify({ codeHash: missHash }),
          }),
          { DB: ctx.db },
        );
        assert.equal(res.status, 404, `attempt ${i} should be 404`);
      }

      // 6th attempt within 1 minute is immediately blocked with 429 (even if guessing the valid hash!)
      const blockedRes = await handler(
        new Request('https://sync.auvtv.ccwu.cc/v1/pair/claim', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'CF-Connecting-IP': attackerIp,
          },
          body: JSON.stringify({ codeHash: validHash }),
        }),
        { DB: ctx.db },
      );
      assert.equal(blockedRes.status, 429);
      assert.deepEqual(await blockedRes.json(), { ok: false, error: 'RATE_LIMITED' });

      // Legitimate user on a different IP can still claim the untouched valid code!
      const legitRes = await handler(
        new Request('https://sync.auvtv.ccwu.cc/v1/pair/claim', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'CF-Connecting-IP': '198.51.100.200',
          },
          body: JSON.stringify({ codeHash: validHash }),
        }),
        { DB: ctx.db },
      );
      assert.equal(legitRes.status, 200);

      // Advance clock past 60s window -> attackerIp rate limit resets
      currentNow += 60_001;
      const afterWindowMiss = await handler(
        new Request('https://sync.auvtv.ccwu.cc/v1/pair/claim', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'CF-Connecting-IP': attackerIp,
          },
          body: JSON.stringify({ codeHash: validHash }),
        }),
        { DB: ctx.db },
      );
      assert.equal(afterWindowMiss.status, 404);
    } finally {
      ctx.close();
    }
  });

  it('expires old pair_codes for reuse and cleans >90-day zombie sync_boxes & payload limits', async () => {
    const ctx = createTestD1Database();
    try {
      let currentNow = 1_766_700_000_000;
      const handler = createSyncHandler({
        now: () => currentNow,
        cleanupProbability: 1, // force deterministic async cleanup
      });

      const codeHash = await sha256Hex('auv-pair-v1:739184');
      const envelope = 'v1.AAAAAAAAAAAAAAAA.BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';

      // Reject > 4096-byte encryptedCredentials
      const hugeCreds = `v1.AAAAAAAAAAAAAAAA.${'A'.repeat(4100)}`;
      const tooBigPairRes = await handler(
        new Request('https://sync.auvtv.ccwu.cc/v1/pair/create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            codeHash,
            salt: 'abcdefghijklmnop',
            encryptedCredentials: hugeCreds,
            ttlSec: 600,
          }),
        }),
        { DB: ctx.db },
      );
      assert.equal(tooBigPairRes.status, 413);

      // Create pair code, advance past 600s TTL -> claim fails with 404, re-create succeeds (no 409)
      const firstCreate = await handler(
        new Request('https://sync.auvtv.ccwu.cc/v1/pair/create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            codeHash,
            salt: 'abcdefghijklmnop',
            encryptedCredentials: envelope,
            ttlSec: 600,
          }),
        }),
        { DB: ctx.db },
      );
      assert.equal(firstCreate.status, 200);

      currentNow += 600_001;
      const expiredClaim = await handler(
        new Request('https://sync.auvtv.ccwu.cc/v1/pair/claim', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ codeHash }),
        }),
        { DB: ctx.db },
      );
      assert.equal(expiredClaim.status, 404);

      const secondCreate = await handler(
        new Request('https://sync.auvtv.ccwu.cc/v1/pair/create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            codeHash,
            salt: 'abcdefghijklmnop',
            encryptedCredentials: envelope,
            ttlSec: 600,
          }),
        }),
        { DB: ctx.db },
      );
      assert.equal(secondCreate.status, 200);

      // Reject > 262144-byte box ciphertext
      const zombieBoxId = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
      const activeBoxId = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
      const auth = await sha256Hex('auv-auth-v1:test-key');

      const hugeBoxRes = await handler(
        new Request(`https://sync.auvtv.ccwu.cc/v1/box/${activeBoxId}`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            'X-Box-Auth': auth,
          },
          body: JSON.stringify({
            ciphertext: `v1.AAAAAAAAAAAAAAAA.${'B'.repeat(262_200)}`,
            updatedAt: currentNow,
            schemaVersion: 1,
          }),
        }),
        { DB: ctx.db },
      );
      assert.equal(hugeBoxRes.status, 413);

      // Create zombie box, advance > 90 days, PUT active box -> zombie box is cleaned up
      const putZombie = await handler(
        new Request(`https://sync.auvtv.ccwu.cc/v1/box/${zombieBoxId}`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            'X-Box-Auth': auth,
          },
          body: JSON.stringify({
            ciphertext: envelope,
            updatedAt: currentNow,
            schemaVersion: 1,
          }),
        }),
        { DB: ctx.db },
      );
      assert.equal(putZombie.status, 200);

      currentNow += 91 * 24 * 60 * 60 * 1000;

      const putActive = await handler(
        new Request(`https://sync.auvtv.ccwu.cc/v1/box/${activeBoxId}`, {
          method: 'PUT',
          headers: {
            'Content-Type': 'application/json',
            'X-Box-Auth': auth,
          },
          body: JSON.stringify({
            ciphertext: envelope,
            updatedAt: currentNow,
            schemaVersion: 1,
          }),
        }),
        { DB: ctx.db },
      );
      assert.equal(putActive.status, 200);

      const getZombie = await handler(
        new Request(`https://sync.auvtv.ccwu.cc/v1/box/${zombieBoxId}`, {
          headers: { 'X-Box-Auth': auth },
        }),
        { DB: ctx.db },
      );
      assert.equal(getZombie.status, 404);
    } finally {
      ctx.close();
    }
  });

  it('validates malformed inputs, missing auth, wrong methods, and concurrent claim/rate-limit races', async () => {
    const ctx = createTestD1Database();
    try {
      const handler = createSyncHandler({ now: () => 1_766_800_000_000 });
      const validBoxId = '0123456789abcdef0123456789abcdef';
      const validAuth = await sha256Hex('auv-auth-v1:race-key');
      const envelope = 'v1.AAAAAAAAAAAAAAAA.BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';

      // Unknown route -> 404 with CORS
      const notFound = await handler(
        new Request('https://sync.auvtv.ccwu.cc/v1/unknown'),
        { DB: ctx.db },
      );
      assert.equal(notFound.status, 404);
      assert.equal(notFound.headers.get('Access-Control-Allow-Origin'), '*');

      // Wrong HTTP methods -> 405
      const badHealthMethod = await handler(
        new Request('https://sync.auvtv.ccwu.cc/v1/health', { method: 'POST' }),
        { DB: ctx.db },
      );
      assert.equal(badHealthMethod.status, 405);

      const badBoxMethod = await handler(
        new Request(`https://sync.auvtv.ccwu.cc/v1/box/${validBoxId}`, { method: 'POST' }),
        { DB: ctx.db },
      );
      assert.equal(badBoxMethod.status, 405);

      // Invalid boxId -> 400
      const badBoxId = await handler(
        new Request('https://sync.auvtv.ccwu.cc/v1/box/not-a-32-char-hex', {
          headers: { 'X-Box-Auth': validAuth },
        }),
        { DB: ctx.db },
      );
      assert.equal(badBoxId.status, 400);

      // Missing X-Box-Auth -> 401
      const missingAuthGet = await handler(
        new Request(`https://sync.auvtv.ccwu.cc/v1/box/${validBoxId}`),
        { DB: ctx.db },
      );
      assert.equal(missingAuthGet.status, 401);

      const missingAuthPut = await handler(
        new Request(`https://sync.auvtv.ccwu.cc/v1/box/${validBoxId}`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ciphertext: envelope, updatedAt: 1000, schemaVersion: 1 }),
        }),
        { DB: ctx.db },
      );
      assert.equal(missingAuthPut.status, 401);

      // Invalid sinceVersion -> 400
      const badSince = await handler(
        new Request(`https://sync.auvtv.ccwu.cc/v1/box/${validBoxId}?sinceVersion=abc`, {
          headers: { 'X-Box-Auth': validAuth },
        }),
        { DB: ctx.db },
      );
      assert.equal(badSince.status, 400);

      // Malformed pair/create fields -> 400
      const badPair = await handler(
        new Request('https://sync.auvtv.ccwu.cc/v1/pair/create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            codeHash: 'UPPERCASE_OR_SHORT',
            salt: 'abcdefghijklmnop',
            encryptedCredentials: envelope,
          }),
        }),
        { DB: ctx.db },
      );
      assert.equal(badPair.status, 400);

      // Concurrent double-claim race: strictly 1 wins (200) and 1 gets 404
      const raceCodeHash = await sha256Hex('auv-pair-v1:918273');
      const seeded = await handler(
        new Request('https://sync.auvtv.ccwu.cc/v1/pair/create', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            codeHash: raceCodeHash,
            salt: 'abcdefghijklmnop',
            encryptedCredentials: envelope,
          }),
        }),
        { DB: ctx.db },
      );
      assert.equal(seeded.status, 200);

      const [c1, c2] = await Promise.all([
        handler(
          new Request('https://sync.auvtv.ccwu.cc/v1/pair/claim', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.1' },
            body: JSON.stringify({ codeHash: raceCodeHash }),
          }),
          { DB: ctx.db },
        ),
        handler(
          new Request('https://sync.auvtv.ccwu.cc/v1/pair/claim', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '192.0.2.2' },
            body: JSON.stringify({ codeHash: raceCodeHash }),
          }),
          { DB: ctx.db },
        ),
      ]);
      const statuses = [c1.status, c2.status].sort((a, b) => a - b);
      assert.deepEqual(statuses, [200, 404]);

      // Concurrent burst of 8 wrong claims from 1 IP: strictly 5 return 404 and 3 return 429
      const burstIp = '192.0.2.99';
      const burstResponses = await Promise.all(
        Array.from({ length: 8 }, async (_, idx) => {
          const h = await sha256Hex(`auv-pair-v1:burst-${idx}`);
          return handler(
            new Request('https://sync.auvtv.ccwu.cc/v1/pair/claim', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': burstIp },
              body: JSON.stringify({ codeHash: h }),
            }),
            { DB: ctx.db },
          );
        }),
      );
      const count404 = burstResponses.filter((r) => r.status === 404).length;
      const count429 = burstResponses.filter((r) => r.status === 429).length;
      assert.equal(count404, 5);
      assert.equal(count429, 3);
    } finally {
      ctx.close();
    }
  });
});
