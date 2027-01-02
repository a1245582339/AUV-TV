import {
  type AuthDatabaseLike,
  dbQueryAll,
  type D1DatabaseLike,
  type NodeSqliteDatabaseLike,
} from './authEdgeCore';

export const PAIR_RELAY_MAX_TTL_MS = 330_000; // 5.5 min cap
export const PAIR_RELAY_DEFAULT_TTL_MS = 300_000; // 5 min
export const PAIR_RELAY_MAX_FAIL_ATTEMPTS = 5;
export const PAIR_RELAY_MAX_BODY_BYTES = 262_144; // 256 KB

const LOOKUP_ID_HEX_REGEX = /^[0-9a-f]{64}$/;
const SESSION_ID_HEX_REGEX = /^[0-9a-f]{16,64}$/;

const PAIR_RELAY_DDL = `CREATE TABLE IF NOT EXISTS "ephemeral_pair_sessions" (
  "lookup_id" text NOT NULL PRIMARY KEY,
  "session_id" text NOT NULL,
  "offer_json" text NOT NULL,
  "claim_json" text,
  "fulfill_json" text,
  "fail_count" integer NOT NULL DEFAULT 0,
  "created_at" integer NOT NULL,
  "expires_at" integer NOT NULL
)`;

interface EphemeralPairRow {
  lookup_id: string;
  session_id: string;
  offer_json: string;
  claim_json: string | null;
  fulfill_json: string | null;
  fail_count: number;
  created_at: number;
  expires_at: number;
}

const memoryFallbackStore = new Map<string, EphemeralPairRow>();
let ddlInitializedForDb = new WeakSet<object>();

function isD1(db: AuthDatabaseLike): db is D1DatabaseLike {
  return typeof (db as D1DatabaseLike).batch === 'function';
}

async function dbRun(
  db: AuthDatabaseLike,
  sql: string,
  params: unknown[] = []
): Promise<void> {
  if (isD1(db)) {
    const stmt = db.prepare(sql);
    const bound = params.length > 0 ? stmt.bind(...params) : stmt;
    await bound.run();
    return;
  }
  const sqlite = db as NodeSqliteDatabaseLike;
  sqlite.prepare(sql).run(...params);
}

async function ensurePairTable(db?: AuthDatabaseLike, now = Date.now()): Promise<void> {
  if (!db) {
    for (const [k, row] of memoryFallbackStore.entries()) {
      if (row.expires_at < now) {
        memoryFallbackStore.delete(k);
      }
    }
    return;
  }
  if (!ddlInitializedForDb.has(db as object)) {
    await dbRun(db, PAIR_RELAY_DDL);
    ddlInitializedForDb.add(db as object);
  }
}

async function pruneExpiredSessions(db: AuthDatabaseLike | undefined, now: number): Promise<void> {
  if (!db) {
    for (const [k, row] of memoryFallbackStore.entries()) {
      if (row.expires_at < now) {
        memoryFallbackStore.delete(k);
      }
    }
    return;
  }
  await dbRun(db, `DELETE FROM "ephemeral_pair_sessions" WHERE "expires_at" < ?`, [now]).catch(
    () => {}
  );
}

async function getRow(
  db: AuthDatabaseLike | undefined,
  lookupId: string
): Promise<EphemeralPairRow | null> {
  if (!db) {
    return memoryFallbackStore.get(lookupId) ?? null;
  }
  const rows = await dbQueryAll<EphemeralPairRow>(
    db,
    `SELECT "lookup_id", "session_id", "offer_json", "claim_json", "fulfill_json", "fail_count", "created_at", "expires_at"
     FROM "ephemeral_pair_sessions"
     WHERE "lookup_id" = ? LIMIT 1`,
    [lookupId]
  );
  return rows[0] ?? null;
}

async function deleteRow(db: AuthDatabaseLike | undefined, lookupId: string): Promise<void> {
  if (!db) {
    memoryFallbackStore.delete(lookupId);
    return;
  }
  await dbRun(db, `DELETE FROM "ephemeral_pair_sessions" WHERE "lookup_id" = ?`, [lookupId]);
}

function buildCorsHeaders(request: Request): Headers {
  const origin = request.headers.get('Origin');
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    'Access-Control-Allow-Origin': origin || '*',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Accept, X-Requested-With',
    'Access-Control-Max-Age': '86400',
  });
  if (origin) {
    headers.set('Vary', 'Origin');
  }
  return headers;
}

function jsonResponse(
  request: Request,
  status: number,
  payload: Record<string, unknown>
): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: buildCorsHeaders(request),
  });
}

function normalizeLookupId(raw: unknown): string | null {
  const clean = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return LOOKUP_ID_HEX_REGEX.test(clean) ? clean : null;
}

function normalizeSessionId(raw: unknown): string | null {
  const clean = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return SESSION_ID_HEX_REGEX.test(clean) ? clean : null;
}

function safeJsonParse<T = Record<string, unknown>>(raw: string | null | undefined): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function clearInMemoryPairRelayStoreForTests(): void {
  memoryFallbackStore.clear();
  ddlInitializedForDb = new WeakSet<object>();
}

/**
 * Zero-Knowledge Ephemeral 6-Digit Pairing Relay (`/api/pair/*`).
 *
 * Security invariants:
 * - Never receives or stores plaintext 6-digit pairing codes (`lookupId` is a 120,000-round PBKDF2 hash).
 * - Never receives or stores plaintext URLs, watch history, Netdisk cookies, or AI API keys:
 *   `/offer` stores ONLY Host's public keys & ECDSA signature; `/claim` and `/fulfill` carry ONLY
 *   P-256 ECDH + PBKDF2(code) + AES-256-GCM authenticated ciphertext envelopes.
 * - Strict 5-minute TTL, max 5 failed claims before auto-burn, single-claimer lock, and immediate
 *   deletion from D1 upon consumption (`consume: true`).
 */
export async function handlePairRelayRequest(
  request: Request,
  db?: AuthDatabaseLike,
  nowOverride?: number
): Promise<Response> {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: buildCorsHeaders(request) });
  }
  if (request.method !== 'POST') {
    return jsonResponse(request, 405, { ok: false, error: 'METHOD_NOT_ALLOWED' });
  }

  const url = new URL(request.url);
  const subRoute = url.pathname.replace(/^\/api\/pair\/?/, '').replace(/\/+$/, '');

  const rawBody = await request.text();
  if (rawBody.length > PAIR_RELAY_MAX_BODY_BYTES) {
    return jsonResponse(request, 413, { ok: false, error: 'PAYLOAD_TOO_LARGE' });
  }

  const body = safeJsonParse<Record<string, unknown>>(rawBody);
  if (!body || typeof body !== 'object') {
    return jsonResponse(request, 400, { ok: false, error: 'INVALID_JSON' });
  }

  const now = typeof nowOverride === 'number' && nowOverride > 0 ? nowOverride : Date.now();
  await ensurePairTable(db, now);

  // 1. Host registers a zero-plaintext pairing offer
  if (subRoute === 'offer') {
    await pruneExpiredSessions(db, now);
    const lookupId = normalizeLookupId(body.lookupId);
    const sessionId = normalizeSessionId(body.sessionId);
    const offer = body.offer as Record<string, unknown> | undefined;
    if (!lookupId || !sessionId || !offer || typeof offer !== 'object') {
      return jsonResponse(request, 400, { ok: false, error: 'INVALID_OFFER_PARAMS' });
    }
    // Reject accidental plaintext `code` submission at the edge boundary
    if (typeof offer.code === 'string' && offer.code.trim().length > 0) {
      return jsonResponse(request, 400, { ok: false, error: 'PLAINTEXT_CODE_FORBIDDEN' });
    }
    const requestedExpires = Number(body.expiresAt ?? offer.expiresAt ?? 0);
    const expiresAt =
      Number.isFinite(requestedExpires) && requestedExpires > now
        ? Math.min(Math.round(requestedExpires), now + PAIR_RELAY_MAX_TTL_MS)
        : now + PAIR_RELAY_DEFAULT_TTL_MS;

    const sanitizedOffer = {
      ...offer,
      code: '',
      sessionId,
      // Preserve Host's original signed expiresAt verbatim so server/client clock skew never invalidates hostSignature.
      expiresAt:
        typeof offer.expiresAt === 'number' && Number.isFinite(offer.expiresAt) && offer.expiresAt > 0
          ? Math.round(offer.expiresAt)
          : expiresAt,
    };
    const offerJson = JSON.stringify(sanitizedOffer);

    if (!db) {
      memoryFallbackStore.set(lookupId, {
        lookup_id: lookupId,
        session_id: sessionId,
        offer_json: offerJson,
        claim_json: null,
        fulfill_json: null,
        fail_count: 0,
        created_at: now,
        expires_at: expiresAt,
      });
    } else {
      await dbRun(
        db,
        `INSERT INTO "ephemeral_pair_sessions"
          ("lookup_id", "session_id", "offer_json", "claim_json", "fulfill_json", "fail_count", "created_at", "expires_at")
         VALUES (?, ?, ?, NULL, NULL, 0, ?, ?)
         ON CONFLICT("lookup_id") DO UPDATE SET
          "session_id" = excluded."session_id",
          "offer_json" = excluded."offer_json",
          "claim_json" = NULL,
          "fulfill_json" = NULL,
          "fail_count" = 0,
          "created_at" = excluded."created_at",
          "expires_at" = excluded."expires_at"`,
        [lookupId, sessionId, offerJson, now, expiresAt]
      );
    }

    return jsonResponse(request, 200, { ok: true, expiresAt });
  }

  // 2. Claimer inspects Host's public offer by derived lookupId
  if (subRoute === 'inspect') {
    const lookupId = normalizeLookupId(body.lookupId);
    if (!lookupId) {
      return jsonResponse(request, 400, { ok: false, error: 'INVALID_LOOKUP_ID' });
    }
    const row = await getRow(db, lookupId);
    if (!row || row.expires_at < now) {
      if (row) await deleteRow(db, lookupId);
      return jsonResponse(request, 404, { ok: false, error: 'NOT_FOUND' });
    }
    if (row.fail_count >= PAIR_RELAY_MAX_FAIL_ATTEMPTS) {
      await deleteRow(db, lookupId);
      return jsonResponse(request, 410, { ok: false, error: 'SESSION_BURNED' });
    }
    const offer = safeJsonParse<Record<string, unknown>>(row.offer_json);
    const existingClaim = safeJsonParse<Record<string, unknown>>(row.claim_json);
    const claimedDevice = existingClaim?.claimerDevice as Record<string, unknown> | undefined;
    return jsonResponse(request, 200, {
      ok: true,
      offer,
      alreadyClaimedBy:
        typeof claimedDevice?.deviceId === 'string' ? claimedDevice.deviceId : null,
      serverNow: now,
      relayExpiresAt: row.expires_at,
    });
  }

  // 3. Claimer posts cryptographic proof + Claimer's E2EE-sealed bootstrap bundle
  if (subRoute === 'claim') {
    const lookupId = normalizeLookupId(body.lookupId);
    const sessionId = normalizeSessionId(body.sessionId);
    const claim = body.claim as Record<string, unknown> | undefined;
    if (!lookupId || !sessionId || !claim || typeof claim !== 'object') {
      return jsonResponse(request, 400, { ok: false, error: 'INVALID_CLAIM_PARAMS' });
    }

    const row = await getRow(db, lookupId);
    if (!row || row.expires_at < now) {
      if (row) await deleteRow(db, lookupId);
      return jsonResponse(request, 404, { ok: false, error: 'NOT_FOUND' });
    }
    if (row.fail_count >= PAIR_RELAY_MAX_FAIL_ATTEMPTS) {
      await deleteRow(db, lookupId);
      return jsonResponse(request, 410, { ok: false, error: 'SESSION_BURNED' });
    }
    if (row.session_id !== sessionId) {
      const nextFail = row.fail_count + 1;
      if (nextFail >= PAIR_RELAY_MAX_FAIL_ATTEMPTS) {
        await deleteRow(db, lookupId);
      } else if (!db) {
        row.fail_count = nextFail;
      } else {
        await dbRun(
          db,
          `UPDATE "ephemeral_pair_sessions" SET "fail_count" = ? WHERE "lookup_id" = ?`,
          [nextFail, lookupId]
        );
      }
      return jsonResponse(request, 403, { ok: false, error: 'SESSION_MISMATCH' });
    }

    const incomingDevice = claim.claimerDevice as Record<string, unknown> | undefined;
    const incomingDeviceId =
      typeof incomingDevice?.deviceId === 'string' ? incomingDevice.deviceId.trim() : '';
    if (!incomingDeviceId) {
      return jsonResponse(request, 400, { ok: false, error: 'MISSING_CLAIMER_DEVICE' });
    }

    const existingClaim = safeJsonParse<Record<string, unknown>>(row.claim_json);
    const existingDevice = existingClaim?.claimerDevice as Record<string, unknown> | undefined;
    const existingDeviceId =
      typeof existingDevice?.deviceId === 'string' ? existingDevice.deviceId.trim() : '';
    if (existingDeviceId && existingDeviceId !== incomingDeviceId) {
      return jsonResponse(request, 409, { ok: false, error: 'ALREADY_CLAIMED' });
    }

    const claimJson = JSON.stringify(claim);
    if (!db) {
      row.claim_json = claimJson;
    } else {
      await dbRun(
        db,
        `UPDATE "ephemeral_pair_sessions" SET "claim_json" = ? WHERE "lookup_id" = ? AND "session_id" = ?`,
        [claimJson, lookupId, sessionId]
      );
    }

    return jsonResponse(request, 200, { ok: true });
  }

  // 4. Host polls for Claimer's claim
  if (subRoute === 'poll') {
    const lookupId = normalizeLookupId(body.lookupId);
    const sessionId = normalizeSessionId(body.sessionId);
    if (!lookupId || !sessionId) {
      return jsonResponse(request, 400, { ok: false, error: 'INVALID_POLL_PARAMS' });
    }
    const row = await getRow(db, lookupId);
    if (!row || row.expires_at < now || row.session_id !== sessionId) {
      if (row && row.expires_at < now) await deleteRow(db, lookupId);
      return jsonResponse(request, 200, { ok: true, status: 'expired' });
    }
    const claim = safeJsonParse<Record<string, unknown>>(row.claim_json);
    if (!claim) {
      return jsonResponse(request, 200, { ok: true, status: 'waiting' });
    }
    return jsonResponse(request, 200, {
      ok: true,
      status: 'claimed',
      claim,
      fulfilled: Boolean(row.fulfill_json),
    });
  }

  // 4b. Host rejects an unverified claim (invalid claimerCodeProof)
  if (subRoute === 'reject-claim') {
    const lookupId = normalizeLookupId(body.lookupId);
    const sessionId = normalizeSessionId(body.sessionId);
    if (!lookupId || !sessionId) {
      return jsonResponse(request, 400, { ok: false, error: 'INVALID_REJECT_PARAMS' });
    }
    const row = await getRow(db, lookupId);
    if (!row || row.session_id !== sessionId) {
      return jsonResponse(request, 404, { ok: false, error: 'NOT_FOUND' });
    }
    const nextFail = row.fail_count + 1;
    if (nextFail >= PAIR_RELAY_MAX_FAIL_ATTEMPTS) {
      await deleteRow(db, lookupId);
      return jsonResponse(request, 200, { ok: true, burned: true });
    }
    if (!db) {
      row.claim_json = null;
      row.fail_count = nextFail;
    } else {
      await dbRun(
        db,
        `UPDATE "ephemeral_pair_sessions" SET "claim_json" = NULL, "fail_count" = ? WHERE "lookup_id" = ? AND "session_id" = ?`,
        [nextFail, lookupId, sessionId]
      );
    }
    return jsonResponse(request, 200, { ok: true, burned: false });
  }

  // 5. Host posts E2EE-sealed full bootstrap response for Claimer
  if (subRoute === 'fulfill') {
    const lookupId = normalizeLookupId(body.lookupId);
    const sessionId = normalizeSessionId(body.sessionId);
    const fulfill = body.fulfill as Record<string, unknown> | undefined;
    if (!lookupId || !sessionId || !fulfill || typeof fulfill !== 'object') {
      return jsonResponse(request, 400, { ok: false, error: 'INVALID_FULFILL_PARAMS' });
    }
    const row = await getRow(db, lookupId);
    if (!row || row.expires_at < now || row.session_id !== sessionId) {
      if (row && row.expires_at < now) await deleteRow(db, lookupId);
      return jsonResponse(request, 404, { ok: false, error: 'NOT_FOUND' });
    }
    const fulfillJson = JSON.stringify(fulfill);
    if (!db) {
      row.fulfill_json = fulfillJson;
    } else {
      await dbRun(
        db,
        `UPDATE "ephemeral_pair_sessions" SET "fulfill_json" = ? WHERE "lookup_id" = ? AND "session_id" = ?`,
        [fulfillJson, lookupId, sessionId]
      );
    }
    return jsonResponse(request, 200, { ok: true });
  }

  // 6. Claimer fetches Host's E2EE-sealed bootstrap response and optionally deletes the session immediately
  if (subRoute === 'result') {
    const lookupId = normalizeLookupId(body.lookupId);
    const sessionId = normalizeSessionId(body.sessionId);
    const claimerDeviceId =
      typeof body.claimerDeviceId === 'string' ? body.claimerDeviceId.trim() : '';
    const consume = Boolean(body.consume);
    if (!lookupId || !sessionId || !claimerDeviceId) {
      return jsonResponse(request, 400, { ok: false, error: 'INVALID_RESULT_PARAMS' });
    }
    const row = await getRow(db, lookupId);
    if (!row || row.expires_at < now || row.session_id !== sessionId) {
      if (row && row.expires_at < now) await deleteRow(db, lookupId);
      return jsonResponse(request, 200, { ok: true, status: 'expired' });
    }
    const claim = safeJsonParse<Record<string, unknown>>(row.claim_json);
    const claimedDevice = claim?.claimerDevice as Record<string, unknown> | undefined;
    if (!claimedDevice || claimedDevice.deviceId !== claimerDeviceId) {
      return jsonResponse(request, 403, { ok: false, error: 'CLAIMER_MISMATCH' });
    }
    const fulfill = safeJsonParse<Record<string, unknown>>(row.fulfill_json);
    if (!fulfill) {
      return jsonResponse(request, 200, { ok: true, status: 'waiting' });
    }
    if (consume) {
      await deleteRow(db, lookupId);
    }
    return jsonResponse(request, 200, {
      ok: true,
      status: 'fulfilled',
      fulfill,
    });
  }

  // Diagnostic health check (reports zero user data)
  if (subRoute === 'health' && db) {
    const rows = await dbQueryAll<{ cnt: number }>(
      db,
      `SELECT COUNT(*) AS cnt FROM "ephemeral_pair_sessions" WHERE "expires_at" >= ?`,
      [now]
    ).catch(() => []);
    return jsonResponse(request, 200, {
      ok: true,
      activeCount: Number(rows[0]?.cnt ?? 0),
    });
  }

  return jsonResponse(request, 404, { ok: false, error: 'UNKNOWN_PAIR_ROUTE' });
}
