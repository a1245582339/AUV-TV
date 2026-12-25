export interface D1Meta {
  changes?: number;
  last_row_id?: number;
  duration?: number;
}

export interface D1Result<T = Record<string, unknown>> {
  results: T[];
  success: boolean;
  meta: D1Meta;
}

export interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(colName?: string): Promise<T | null>;
  run(): Promise<D1Result>;
  all<T = Record<string, unknown>>(): Promise<D1Result<T>>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatement;
  batch<T = Record<string, unknown>>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]>;
}

export interface Env {
  DB: D1DatabaseLike;
}

export interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void;
}

export interface SyncHandlerOptions {
  now?: () => number;
  random?: () => number;
  cleanupProbability?: number;
}

const HEX_32_RE = /^[0-9a-f]{32}$/;
const HEX_64_RE = /^[0-9a-f]{64}$/;
const BASE64URL_SALT_RE = /^[A-Za-z0-9_-]{8,128}$/;
// v1.<12-to-48-byte-iv-b64url>.<at-least-16-byte-gcm-tag-b64url>
const V1_ENVELOPE_RE = /^v1\.[A-Za-z0-9_-]{12,64}\.[A-Za-z0-9_-]{22,}$/;

const MAX_PAIR_CREDENTIALS_BYTES = 4096;
const MAX_PAIR_REQUEST_BYTES = 16_384;
const MAX_BOX_CIPHERTEXT_BYTES = 262_144;
const MAX_BOX_REQUEST_BYTES = 300_000;

const DEFAULT_PAIR_TTL_SEC = 600;
const MIN_PAIR_TTL_SEC = 30;
const MAX_PAIR_TTL_SEC = 3600;

const CLAIM_WINDOW_MS = 60_000;
const CLAIM_MAX_FAILURES = 5;
const CLAIM_CLEANUP_STALE_MS = 120_000;

const ZOMBIE_BOX_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const DEFAULT_CLEANUP_PROBABILITY = 0.02;

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, X-Box-Auth',
  'Access-Control-Max-Age': '86400',
};

const encoder = new TextEncoder();

function utf8ByteLength(value: string): number {
  return encoder.encode(value).byteLength;
}

export async function sha256Hex(input: string): Promise<string> {
  const bytes = encoder.encode(input);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const arr = new Uint8Array(digest);
  let hex = '';
  for (let i = 0; i < arr.length; i += 1) {
    hex += arr[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function timingSafeEqualStr(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function jsonResponse(
  status: number,
  body: Record<string, unknown>,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...CORS_HEADERS,
      ...extraHeaders,
    },
  });
}

async function readJsonBody(
  request: Request,
  maxBytes: number,
): Promise<{ ok: true; data: Record<string, unknown> } | { ok: false; response: Response }> {
  const declaredLen = request.headers.get('Content-Length');
  if (declaredLen !== null) {
    const parsedLen = Number(declaredLen);
    if (Number.isFinite(parsedLen) && parsedLen > maxBytes) {
      return {
        ok: false,
        response: jsonResponse(413, { ok: false, error: 'PAYLOAD_TOO_LARGE' }),
      };
    }
  }

  let rawText: string;
  try {
    rawText = await request.text();
  } catch {
    return {
      ok: false,
      response: jsonResponse(400, { ok: false, error: 'INVALID_BODY' }),
    };
  }

  if (utf8ByteLength(rawText) > maxBytes) {
    return {
      ok: false,
      response: jsonResponse(413, { ok: false, error: 'PAYLOAD_TOO_LARGE' }),
    };
  }

  try {
    const parsed: unknown = JSON.parse(rawText);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return {
        ok: false,
        response: jsonResponse(400, { ok: false, error: 'INVALID_JSON_OBJECT' }),
      };
    }
    return { ok: true, data: parsed as Record<string, unknown> };
  } catch {
    return {
      ok: false,
      response: jsonResponse(400, { ok: false, error: 'INVALID_JSON' }),
    };
  }
}

function scheduleBackground(
  ctx: ExecutionContextLike | undefined,
  promise: Promise<unknown>,
): Promise<void> {
  const guarded = promise.then(
    () => undefined,
    () => undefined,
  );
  if (ctx && typeof ctx.waitUntil === 'function') {
    ctx.waitUntil(guarded);
    return Promise.resolve();
  }
  return guarded;
}

export function createSyncHandler(options: SyncHandlerOptions = {}) {
  const getNow = options.now ?? (() => Date.now());
  const getRandom = options.random ?? (() => Math.random());
  const cleanupProb = options.cleanupProbability ?? DEFAULT_CLEANUP_PROBABILITY;

  async function handlePairCreate(request: Request, env: Env): Promise<Response> {
    const parsed = await readJsonBody(request, MAX_PAIR_REQUEST_BYTES);
    if (!parsed.ok) return parsed.response;

    const { codeHash, salt, encryptedCredentials, ttlSec } = parsed.data;

    if (typeof codeHash !== 'string' || !HEX_64_RE.test(codeHash)) {
      return jsonResponse(400, { ok: false, error: 'INVALID_CODE_HASH' });
    }
    if (typeof salt !== 'string' || !BASE64URL_SALT_RE.test(salt)) {
      return jsonResponse(400, { ok: false, error: 'INVALID_SALT' });
    }
    if (typeof encryptedCredentials !== 'string') {
      return jsonResponse(400, { ok: false, error: 'INVALID_ENCRYPTED_CREDENTIALS' });
    }
    if (utf8ByteLength(encryptedCredentials) > MAX_PAIR_CREDENTIALS_BYTES) {
      return jsonResponse(413, { ok: false, error: 'CREDENTIALS_TOO_LARGE' });
    }
    if (!V1_ENVELOPE_RE.test(encryptedCredentials)) {
      return jsonResponse(400, { ok: false, error: 'INVALID_ENCRYPTED_CREDENTIALS' });
    }

    let resolvedTtlSec = DEFAULT_PAIR_TTL_SEC;
    if (ttlSec !== undefined && ttlSec !== null) {
      if (
        typeof ttlSec !== 'number' ||
        !Number.isInteger(ttlSec) ||
        ttlSec < MIN_PAIR_TTL_SEC ||
        ttlSec > MAX_PAIR_TTL_SEC
      ) {
        return jsonResponse(400, { ok: false, error: 'INVALID_TTL' });
      }
      resolvedTtlSec = ttlSec;
    }

    const now = getNow();
    const expiresAt = now + resolvedTtlSec * 1000;

    // Atomically purge expired pair_codes first, then insert if code_hash is free.
    const [, insertResult] = await env.DB.batch([
      env.DB.prepare('DELETE FROM pair_codes WHERE expires_at <= ?1').bind(now),
      env.DB.prepare(
        `INSERT OR IGNORE INTO pair_codes (
           code_hash, salt, encrypted_credentials, expires_at, created_at
         ) VALUES (?1, ?2, ?3, ?4, ?5)`,
      ).bind(codeHash, salt, encryptedCredentials, expiresAt, now),
    ]);

    const inserted = Number(insertResult?.meta?.changes ?? 0) > 0;
    if (!inserted) {
      return jsonResponse(409, { ok: false, error: 'CODE_COLLISION' });
    }

    return jsonResponse(200, { ok: true, expiresAt });
  }

  async function handlePairClaim(
    request: Request,
    env: Env,
    ctx?: ExecutionContextLike,
  ): Promise<Response> {
    const parsed = await readJsonBody(request, MAX_PAIR_REQUEST_BYTES);
    if (!parsed.ok) return parsed.response;

    const { codeHash } = parsed.data;
    if (typeof codeHash !== 'string' || !HEX_64_RE.test(codeHash)) {
      return jsonResponse(400, { ok: false, error: 'INVALID_CODE_HASH' });
    }

    const now = getNow();
    const clientIp = request.headers.get('CF-Connecting-IP')?.trim() || '0.0.0.0';
    const ipHash = await sha256Hex(`auv-ip-v1:${clientIp}`);

    // Pre-check per-IP 1-minute failure counter (> 5 failed attempts => 429 RATE_LIMITED)
    const rlRow = await env.DB.prepare(
      'SELECT fail_count, window_start FROM claim_rate_limits WHERE ip_hash = ?1',
    )
      .bind(ipHash)
      .first<{ fail_count: number; window_start: number }>();

    if (
      rlRow &&
      now - Number(rlRow.window_start) < CLAIM_WINDOW_MS &&
      Number(rlRow.fail_count) >= CLAIM_MAX_FAILURES
    ) {
      const retryAfterSec = Math.max(
        1,
        Math.ceil((CLAIM_WINDOW_MS - (now - Number(rlRow.window_start))) / 1000),
      );
      return jsonResponse(
        429,
        { ok: false, error: 'RATE_LIMITED' },
        { 'Retry-After': String(retryAfterSec) },
      );
    }

    // Atomic one-time claim & burn: only deletes the exact matching unexpired row.
    const claimResult = await env.DB.prepare(
      `DELETE FROM pair_codes
       WHERE code_hash = ?1 AND expires_at > ?2
       RETURNING salt, encrypted_credentials`,
    )
      .bind(codeHash, now)
      .all<{ salt: string; encrypted_credentials: string }>();

    const claimed = claimResult.results[0] ?? null;
    if (claimed) {
      return jsonResponse(200, {
        ok: true,
        salt: String(claimed.salt),
        encryptedCredentials: String(claimed.encrypted_credentials),
      });
    }

    // Miss or expired: atomically increment IP failure count within 1-minute window.
    const failResult = await env.DB.prepare(
      `INSERT INTO claim_rate_limits (ip_hash, fail_count, window_start)
       VALUES (?1, 1, ?2)
       ON CONFLICT(ip_hash) DO UPDATE SET
         fail_count = CASE
           WHEN (?2 - claim_rate_limits.window_start) >= ?3 THEN 1
           ELSE claim_rate_limits.fail_count + 1
         END,
         window_start = CASE
           WHEN (?2 - claim_rate_limits.window_start) >= ?3 THEN ?2
           ELSE claim_rate_limits.window_start
         END
       RETURNING fail_count, window_start`,
    )
      .bind(ipHash, now, CLAIM_WINDOW_MS)
      .all<{ fail_count: number; window_start: number }>();

    if (getRandom() < cleanupProb) {
      await scheduleBackground(
        ctx,
        env.DB.prepare('DELETE FROM claim_rate_limits WHERE window_start <= ?1')
          .bind(now - CLAIM_CLEANUP_STALE_MS)
          .run(),
      );
    }

    const updatedFailCount = Number(failResult.results[0]?.fail_count ?? 1);
    if (updatedFailCount > CLAIM_MAX_FAILURES) {
      const winStart = Number(failResult.results[0]?.window_start ?? now);
      const retryAfterSec = Math.max(1, Math.ceil((CLAIM_WINDOW_MS - (now - winStart)) / 1000));
      return jsonResponse(
        429,
        { ok: false, error: 'RATE_LIMITED' },
        { 'Retry-After': String(retryAfterSec) },
      );
    }

    return jsonResponse(404, { ok: false, error: 'CODE_NOT_FOUND_OR_EXPIRED' });
  }

  async function handleBoxPut(
    request: Request,
    env: Env,
    boxId: string,
    ctx?: ExecutionContextLike,
  ): Promise<Response> {
    if (!HEX_32_RE.test(boxId)) {
      return jsonResponse(400, { ok: false, error: 'INVALID_BOX_ID' });
    }

    const xBoxAuth = request.headers.get('X-Box-Auth')?.trim() ?? '';
    if (!xBoxAuth) {
      return jsonResponse(401, { ok: false, error: 'MISSING_BOX_AUTH' });
    }

    const parsed = await readJsonBody(request, MAX_BOX_REQUEST_BYTES);
    if (!parsed.ok) return parsed.response;

    const { ciphertext, updatedAt: rawUpdatedAt, schemaVersion: rawSchemaVersion } = parsed.data;

    if (typeof ciphertext !== 'string') {
      return jsonResponse(400, { ok: false, error: 'INVALID_CIPHERTEXT' });
    }
    if (utf8ByteLength(ciphertext) > MAX_BOX_CIPHERTEXT_BYTES) {
      return jsonResponse(413, { ok: false, error: 'CIPHERTEXT_TOO_LARGE' });
    }
    if (!V1_ENVELOPE_RE.test(ciphertext)) {
      return jsonResponse(400, { ok: false, error: 'INVALID_CIPHERTEXT' });
    }

    const now = getNow();
    let updatedAt = now;
    if (rawUpdatedAt !== undefined && rawUpdatedAt !== null) {
      if (typeof rawUpdatedAt !== 'number' || !Number.isFinite(rawUpdatedAt) || rawUpdatedAt <= 0) {
        return jsonResponse(400, { ok: false, error: 'INVALID_UPDATED_AT' });
      }
      updatedAt = Math.trunc(rawUpdatedAt);
    }

    let schemaVersion = 1;
    if (rawSchemaVersion !== undefined && rawSchemaVersion !== null) {
      if (
        typeof rawSchemaVersion !== 'number' ||
        !Number.isInteger(rawSchemaVersion) ||
        rawSchemaVersion < 1
      ) {
        return jsonResponse(400, { ok: false, error: 'INVALID_SCHEMA_VERSION' });
      }
      schemaVersion = rawSchemaVersion;
    }

    const authHash = await sha256Hex(xBoxAuth);

    let existing = await env.DB.prepare('SELECT auth_hash FROM sync_boxes WHERE box_id = ?1')
      .bind(boxId)
      .first<{ auth_hash: string }>();

    if (!existing) {
      if (!HEX_64_RE.test(xBoxAuth)) {
        return jsonResponse(400, { ok: false, error: 'INVALID_BOX_AUTH' });
      }

      const insertRes = await env.DB.prepare(
        `INSERT OR IGNORE INTO sync_boxes (
           box_id, auth_hash, ciphertext, version, schema_version, updated_at, created_at
         ) VALUES (?1, ?2, ?3, 1, ?4, ?5, ?6)`,
      )
        .bind(boxId, authHash, ciphertext, schemaVersion, updatedAt, now)
        .run();

      if (Number(insertRes?.meta?.changes ?? 0) > 0) {
        if (getRandom() < cleanupProb) {
          await scheduleBackground(
            ctx,
            env.DB.prepare('DELETE FROM sync_boxes WHERE updated_at < ?1')
              .bind(now - ZOMBIE_BOX_TTL_MS)
              .run(),
          );
        }
        return jsonResponse(200, { ok: true, version: 1, updatedAt });
      }

      // Concurrent initial creation raced; reload existing box to authenticate and increment.
      existing = await env.DB.prepare('SELECT auth_hash FROM sync_boxes WHERE box_id = ?1')
        .bind(boxId)
        .first<{ auth_hash: string }>();
    }

    if (!existing || !timingSafeEqualStr(authHash, String(existing.auth_hash))) {
      return jsonResponse(403, { ok: false, error: 'FORBIDDEN' });
    }

    const updateRes = await env.DB.prepare(
      `UPDATE sync_boxes
       SET ciphertext = ?1,
           schema_version = ?2,
           updated_at = ?3,
           version = version + 1
       WHERE box_id = ?4 AND auth_hash = ?5
       RETURNING version, updated_at`,
    )
      .bind(ciphertext, schemaVersion, updatedAt, boxId, authHash)
      .all<{ version: number; updated_at: number }>();

    const updated = updateRes.results[0];
    if (!updated) {
      return jsonResponse(403, { ok: false, error: 'FORBIDDEN' });
    }

    if (getRandom() < cleanupProb) {
      await scheduleBackground(
        ctx,
        env.DB.prepare('DELETE FROM sync_boxes WHERE updated_at < ?1')
          .bind(now - ZOMBIE_BOX_TTL_MS)
          .run(),
      );
    }

    return jsonResponse(200, {
      ok: true,
      version: Number(updated.version),
      updatedAt: Number(updated.updated_at),
    });
  }

  async function handleBoxGet(request: Request, env: Env, boxId: string, url: URL): Promise<Response> {
    if (!HEX_32_RE.test(boxId)) {
      return jsonResponse(400, { ok: false, error: 'INVALID_BOX_ID' });
    }

    const xBoxAuth = request.headers.get('X-Box-Auth')?.trim() ?? '';
    if (!xBoxAuth) {
      return jsonResponse(401, { ok: false, error: 'MISSING_BOX_AUTH' });
    }

    const rawSince = url.searchParams.get('sinceVersion');
    let sinceVersion: number | null = null;
    if (rawSince !== null && rawSince !== '') {
      if (!/^\d+$/.test(rawSince)) {
        return jsonResponse(400, { ok: false, error: 'INVALID_SINCE_VERSION' });
      }
      const parsedSince = Number(rawSince);
      if (!Number.isSafeInteger(parsedSince)) {
        return jsonResponse(400, { ok: false, error: 'INVALID_SINCE_VERSION' });
      }
      sinceVersion = parsedSince;
    }

    const row = await env.DB.prepare(
      'SELECT auth_hash, ciphertext, version, updated_at FROM sync_boxes WHERE box_id = ?1',
    )
      .bind(boxId)
      .first<{ auth_hash: string; ciphertext: string; version: number; updated_at: number }>();

    if (!row) {
      return jsonResponse(404, { ok: false, error: 'BOX_NOT_FOUND' });
    }

    const authHash = await sha256Hex(xBoxAuth);
    if (!timingSafeEqualStr(authHash, String(row.auth_hash))) {
      return jsonResponse(403, { ok: false, error: 'FORBIDDEN' });
    }

    const currentVersion = Number(row.version);
    const updatedAt = Number(row.updated_at);

    if (sinceVersion !== null && sinceVersion === currentVersion) {
      return jsonResponse(200, {
        ok: true,
        notModified: true,
        version: currentVersion,
        updatedAt,
      });
    }

    return jsonResponse(200, {
      ok: true,
      notModified: false,
      version: currentVersion,
      updatedAt,
      ciphertext: String(row.ciphertext),
    });
  }

  return async function handleRequest(
    request: Request,
    env: Env,
    ctx?: ExecutionContextLike,
  ): Promise<Response> {
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    let url: URL;
    try {
      url = new URL(request.url);
    } catch {
      return jsonResponse(400, { ok: false, error: 'INVALID_URL' });
    }

    const path = url.pathname.replace(/\/+$/, '') || '/';

    try {
      if (path === '/v1/health') {
        if (request.method !== 'GET') {
          return jsonResponse(405, { ok: false, error: 'METHOD_NOT_ALLOWED' });
        }
        return jsonResponse(200, { ok: true, service: 'auv-sync', version: 1 });
      }

      if (path === '/v1/pair/create') {
        if (request.method !== 'POST') {
          return jsonResponse(405, { ok: false, error: 'METHOD_NOT_ALLOWED' });
        }
        return await handlePairCreate(request, env);
      }

      if (path === '/v1/pair/claim') {
        if (request.method !== 'POST') {
          return jsonResponse(405, { ok: false, error: 'METHOD_NOT_ALLOWED' });
        }
        return await handlePairClaim(request, env, ctx);
      }

      const boxMatch = path.match(/^\/v1\/box\/([^/]+)$/);
      if (boxMatch) {
        const boxId = decodeURIComponent(boxMatch[1]);
        if (request.method === 'PUT') {
          return await handleBoxPut(request, env, boxId, ctx);
        }
        if (request.method === 'GET') {
          return await handleBoxGet(request, env, boxId, url);
        }
        return jsonResponse(405, { ok: false, error: 'METHOD_NOT_ALLOWED' });
      }

      return jsonResponse(404, { ok: false, error: 'NOT_FOUND' });
    } catch {
      return jsonResponse(500, { ok: false, error: 'INTERNAL_ERROR' });
    }
  };
}

const defaultHandler = createSyncHandler();

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContextLike): Promise<Response> {
    return defaultHandler(request, env, ctx);
  },
};
