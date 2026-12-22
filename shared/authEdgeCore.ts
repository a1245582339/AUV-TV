import { betterAuth } from 'better-auth';
import { admin } from 'better-auth/plugins';

export interface D1PreparedStatementLike {
  bind(...values: unknown[]): D1PreparedStatementLike;
  all<T = Record<string, unknown>>(): Promise<{ results: T[] }>;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  run(): Promise<unknown>;
}

export interface D1DatabaseLike {
  prepare(query: string): D1PreparedStatementLike;
  batch<T = unknown>(statements: D1PreparedStatementLike[]): Promise<T[]>;
  exec(query: string): Promise<unknown>;
}

export interface NodeSqliteStatementLike {
  all(...params: unknown[]): unknown[];
  get(...params: unknown[]): unknown;
  run(...params: unknown[]): unknown;
}

export interface NodeSqliteDatabaseLike {
  prepare(query: string): NodeSqliteStatementLike;
  exec(query: string): void;
}

export type AuthDatabaseLike = D1DatabaseLike | NodeSqliteDatabaseLike;

export interface AuthRuntimeEnv {
  DB?: D1DatabaseLike;
  BETTER_AUTH_SECRET?: string;
  BETTER_AUTH_URL?: string;
  BETTER_AUTH_TRUSTED_ORIGINS?: string;
  ADMIN_EMAIL?: string;
  ADMIN_PASSWORD?: string;
  ADMIN_NAME?: string;
  ALLOWED_NETDISK_EMAILS?: string;
  APP_DOWNLOAD_URL?: string;
  VITE_APP_DOWNLOAD_URL?: string;
}

export interface WebAuthUserSummary {
  id: string;
  name: string;
  email: string;
  role: string;
  netdiskAllowed: boolean;
  banned: boolean;
  createdAt?: string;
}

export interface WebAccessResolution {
  authenticated: boolean;
  user: WebAuthUserSummary | null;
  isAdmin: boolean;
  canUseWebNetdisk: boolean;
}

export const BETTER_AUTH_DDL_STATEMENTS: string[] = [
  `CREATE TABLE IF NOT EXISTS "user" ("id" text not null primary key, "name" text not null, "email" text not null unique, "emailVerified" integer not null, "image" text, "createdAt" date not null, "updatedAt" date not null, "role" text, "banned" integer, "banReason" text, "banExpires" date, "netdiskAllowed" integer)`,
  `CREATE TABLE IF NOT EXISTS "session" ("id" text not null primary key, "expiresAt" date not null, "token" text not null unique, "createdAt" date not null, "updatedAt" date not null, "ipAddress" text, "userAgent" text, "userId" text not null references "user" ("id") on delete cascade, "impersonatedBy" text)`,
  `CREATE TABLE IF NOT EXISTS "account" ("id" text not null primary key, "accountId" text not null, "providerId" text not null, "userId" text not null references "user" ("id") on delete cascade, "accessToken" text, "refreshToken" text, "idToken" text, "accessTokenExpiresAt" date, "refreshTokenExpiresAt" date, "scope" text, "password" text, "createdAt" date not null, "updatedAt" date not null)`,
  `CREATE TABLE IF NOT EXISTS "verification" ("id" text not null primary key, "identifier" text not null, "value" text not null, "expiresAt" date not null, "createdAt" date not null, "updatedAt" date not null)`,
  `CREATE TABLE IF NOT EXISTS "app_settings" ("key" text not null primary key, "value" text not null, "updatedAt" text not null)`,
];

const APP_DOWNLOAD_SETTING_KEY = 'app_download_url';
const PBKDF2_ITERATIONS = 100_000;
const PBKDF2_PREFIX = 'pbkdf2_sha256';

function isD1Database(db: AuthDatabaseLike): db is D1DatabaseLike {
  return typeof (db as D1DatabaseLike).batch === 'function';
}

export async function dbQueryAll<T = Record<string, unknown>>(
  db: AuthDatabaseLike,
  sql: string,
  params: unknown[] = []
): Promise<T[]> {
  if (isD1Database(db)) {
    const stmt = params.length > 0 ? db.prepare(sql).bind(...params) : db.prepare(sql);
    const res = await stmt.all<T>();
    return Array.isArray(res?.results) ? res.results : [];
  }
  return db.prepare(sql).all(...params) as T[];
}

export async function dbQueryOne<T = Record<string, unknown>>(
  db: AuthDatabaseLike,
  sql: string,
  params: unknown[] = []
): Promise<T | null> {
  if (isD1Database(db)) {
    const stmt = params.length > 0 ? db.prepare(sql).bind(...params) : db.prepare(sql);
    return (await stmt.first<T>()) ?? null;
  }
  const row = db.prepare(sql).get(...params);
  return (row as T | undefined) ?? null;
}

export async function dbExecute(
  db: AuthDatabaseLike,
  sql: string,
  params: unknown[] = []
): Promise<void> {
  if (isD1Database(db)) {
    const stmt = params.length > 0 ? db.prepare(sql).bind(...params) : db.prepare(sql);
    await stmt.run();
    return;
  }
  db.prepare(sql).run(...params);
}

function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array | null {
  if (!hex || hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) {
    return null;
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a[i] ^ b[i];
  }
  return diff === 0;
}

/**
 * Web Crypto PBKDF2-SHA256 password hasher:
 * Runs in native C++/BoringSSL in <2ms on Cloudflare Workers (staying well inside the 10ms Free-tier CPU cap)
 * and identically on Node 22+ without native C addons.
 */
async function hashPasswordEdge(password: string): Promise<string> {
  const salt = new Uint8Array(16);
  globalThis.crypto.getRandomValues(salt);
  const keyMaterial = await globalThis.crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const derived = new Uint8Array(
    await globalThis.crypto.subtle.deriveBits(
      {
        name: 'PBKDF2',
        salt,
        iterations: PBKDF2_ITERATIONS,
        hash: 'SHA-256',
      },
      keyMaterial,
      256
    )
  );
  return `${PBKDF2_PREFIX}$${PBKDF2_ITERATIONS}$${bytesToHex(salt)}$${bytesToHex(derived)}`;
}

async function verifyPasswordEdge(data: { hash: string; password: string }): Promise<boolean> {
  const parts = (data.hash || '').split('$');
  if (parts.length !== 4 || parts[0] !== PBKDF2_PREFIX) {
    return false;
  }
  const iterations = Number(parts[1]);
  const salt = hexToBytes(parts[2]);
  const expected = hexToBytes(parts[3]);
  if (!Number.isInteger(iterations) || iterations < 10_000 || iterations > 500_000 || !salt || !expected) {
    return false;
  }
  const keyMaterial = await globalThis.crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(data.password),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const derived = new Uint8Array(
    await globalThis.crypto.subtle.deriveBits(
      {
        name: 'PBKDF2',
        salt: salt as BufferSource,
        iterations,
        hash: 'SHA-256',
      },
      keyMaterial,
      expected.length * 8
    )
  );
  return constantTimeEqual(derived, expected);
}

const initializedDbPromises = new WeakMap<object, Promise<void>>();

export async function ensureAuthSchema(db: AuthDatabaseLike): Promise<void> {
  const existing = initializedDbPromises.get(db as object);
  if (existing) return existing;

  const task = (async () => {
    if (isD1Database(db)) {
      for (const ddl of BETTER_AUTH_DDL_STATEMENTS) {
        await db.prepare(ddl).run();
      }
    } else {
      for (const ddl of BETTER_AUTH_DDL_STATEMENTS) {
        db.exec(ddl);
      }
    }
  })();

  initializedDbPromises.set(db as object, task);
  try {
    await task;
  } catch (err) {
    initializedDbPromises.delete(db as object);
    throw err;
  }
}

function parseAllowlistEmails(raw?: string): Set<string> {
  const out = new Set<string>();
  if (!raw) return out;
  for (const part of raw.split(/[,\s;]+/)) {
    const clean = part.trim().toLowerCase();
    if (clean) out.add(clean);
  }
  return out;
}

export function normalizeUserSummary(raw: Record<string, unknown>): WebAuthUserSummary {
  const role = String(raw.role || 'user');
  const banned = Boolean(raw.banned === true || raw.banned === 1 || raw.banned === '1');
  const netdiskAllowed = Boolean(
    raw.netdiskAllowed === true || raw.netdiskAllowed === 1 || raw.netdiskAllowed === '1'
  );
  const createdAt =
    raw.createdAt instanceof Date
      ? raw.createdAt.toISOString()
      : raw.createdAt
        ? String(raw.createdAt)
        : undefined;
  return {
    id: String(raw.id || ''),
    name: String(raw.name || ''),
    email: String(raw.email || ''),
    role,
    netdiskAllowed: role === 'admin' ? true : netdiskAllowed,
    banned,
    createdAt,
  };
}

export function canUserAccessWebNetdisk(
  user: WebAuthUserSummary | null | undefined,
  env?: AuthRuntimeEnv
): boolean {
  if (!user || user.banned) return false;
  if (user.role === 'admin') return true;
  if (user.netdiskAllowed) return true;
  const allowlist = parseAllowlistEmails(env?.ALLOWED_NETDISK_EMAILS);
  if (allowlist.has(user.email.trim().toLowerCase())) {
    return true;
  }
  return false;
}

export function resolveRequestOrigin(request: Request, env?: AuthRuntimeEnv): string {
  try {
    const u = new URL(request.url);
    if (u.origin && u.origin !== 'null') {
      return u.origin;
    }
  } catch {
    // ignore
  }
  if (env?.BETTER_AUTH_URL) {
    return env.BETTER_AUTH_URL.replace(/\/+$/, '');
  }
  return 'http://localhost:5175';
}

export function createTvBoxAuth(
  db: AuthDatabaseLike,
  env: AuthRuntimeEnv,
  requestOrigin: string
) {
  const secret = (env.BETTER_AUTH_SECRET || '').trim();
  const baseURL = (env.BETTER_AUTH_URL || requestOrigin).replace(/\/+$/, '');
  const trustedSet = new Set<string>([baseURL, requestOrigin.replace(/\/+$/, '')]);
  if (env.BETTER_AUTH_TRUSTED_ORIGINS) {
    for (const item of env.BETTER_AUTH_TRUSTED_ORIGINS.split(',')) {
      const clean = item.trim().replace(/\/+$/, '');
      if (clean) trustedSet.add(clean);
    }
  }

  return betterAuth({
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    database: db as any,
    secret,
    baseURL,
    basePath: '/api/auth',
    trustedOrigins: Array.from(trustedSet),
    emailAndPassword: {
      enabled: true,
      disableSignUp: true,
      minPasswordLength: 8,
      maxPasswordLength: 128,
      password: {
        hash: hashPasswordEdge,
        verify: verifyPasswordEdge,
      },
    },
    user: {
      additionalFields: {
        netdiskAllowed: {
          type: 'boolean',
          defaultValue: false,
          input: false,
        },
      },
    },
    session: {
      expiresIn: 60 * 60 * 24 * 14, // 14 days
      updateAge: 60 * 60 * 24, // refresh once per day
      cookieCache: {
        enabled: true,
        maxAge: 30, // 30s signed cookie cache => 0 D1 reads per video chunk
        strategy: 'compact',
      },
    },
    advanced: {
      ipAddress: {
        ipAddressHeaders: ['cf-connecting-ip', 'x-forwarded-for'],
      },
    },
    plugins: [
      admin({
        defaultRole: 'user',
        adminRoles: ['admin'],
      }),
    ],
  });
}

const seededAdminDbSet = new WeakSet<object>();

export async function ensureAuthReadyAndSeedAdmin(
  db: AuthDatabaseLike,
  env: AuthRuntimeEnv,
  requestOrigin: string
): Promise<ReturnType<typeof createTvBoxAuth>> {
  await ensureAuthSchema(db);
  const auth = createTvBoxAuth(db, env, requestOrigin);

  const seedEmail = (env.ADMIN_EMAIL || '').trim().toLowerCase();
  const seedPassword = (env.ADMIN_PASSWORD || '').trim();
  if (seedEmail && seedPassword.length >= 8 && !seededAdminDbSet.has(db as object)) {
    seededAdminDbSet.add(db as object);
    try {
      const existing = await dbQueryOne<{ id: string }>(
        db,
        `SELECT "id" FROM "user" WHERE LOWER("email") = ? LIMIT 1`,
        [seedEmail]
      );
      if (!existing) {
        await auth.api.createUser({
          body: {
            email: seedEmail,
            password: seedPassword,
            name: (env.ADMIN_NAME || '管理员').trim() || '管理员',
            role: 'admin',
            data: { netdiskAllowed: true },
          },
        });
      }
    } catch {
      // Allow retry if cold-start seed failed due to transient DB issue
      seededAdminDbSet.delete(db as object);
    }
  }

  return auth;
}

export async function getStoredAppDownloadUrl(
  db: AuthDatabaseLike | null | undefined,
  env?: AuthRuntimeEnv
): Promise<string> {
  if (db) {
    try {
      await ensureAuthSchema(db);
      const row = await dbQueryOne<{ value: string }>(
        db,
        `SELECT "value" FROM "app_settings" WHERE "key" = ? LIMIT 1`,
        [APP_DOWNLOAD_SETTING_KEY]
      );
      if (row?.value && row.value.trim()) {
        return row.value.trim();
      }
    } catch {
      // fall back to env
    }
  }
  return (env?.APP_DOWNLOAD_URL || env?.VITE_APP_DOWNLOAD_URL || '').trim();
}

export async function setStoredAppDownloadUrl(
  db: AuthDatabaseLike,
  url: string
): Promise<string> {
  await ensureAuthSchema(db);
  const clean = url.trim();
  if (clean && !/^https?:\/\//i.test(clean)) {
    throw new Error('下载地址必须以 http:// 或 https:// 开头');
  }
  await dbExecute(
    db,
    `INSERT OR REPLACE INTO "app_settings" ("key", "value", "updatedAt") VALUES (?, ?, ?)`,
    [APP_DOWNLOAD_SETTING_KEY, clean, new Date().toISOString()]
  );
  return clean;
}

export async function getUserCount(db: AuthDatabaseLike): Promise<number> {
  await ensureAuthSchema(db);
  const row = await dbQueryOne<{ cnt: number }>(db, `SELECT COUNT(*) AS cnt FROM "user"`);
  return Number(row?.cnt || 0);
}

/**
 * Resolves the caller's web netdisk permission from Better Auth session cookies.
 * Uses compact cookieCache by default (0 DB reads per video chunk!).
 * Fails closed (`canUseWebNetdisk: false`) when DB or secret is missing or unauthenticated.
 */
export async function resolveRequestNetdiskAccess(
  request: Request,
  db: AuthDatabaseLike | null | undefined,
  env: AuthRuntimeEnv,
  options: { disableCookieCache?: boolean } = {}
): Promise<WebAccessResolution> {
  if (!db || !(env.BETTER_AUTH_SECRET || '').trim()) {
    return {
      authenticated: false,
      user: null,
      isAdmin: false,
      canUseWebNetdisk: false,
    };
  }
  // Fast exit when request carries no cookies at all (zero crypto / zero DB work for public guests!)
  const cookieHeader = request.headers.get('cookie') || '';
  if (!cookieHeader.includes('session_token') && !cookieHeader.includes('session_data')) {
    return {
      authenticated: false,
      user: null,
      isAdmin: false,
      canUseWebNetdisk: false,
    };
  }

  try {
    const origin = resolveRequestOrigin(request, env);
    const auth = await ensureAuthReadyAndSeedAdmin(db, env, origin);
    const sessionRes = await auth.api.getSession({
      headers: request.headers,
      ...(options.disableCookieCache ? { query: { disableCookieCache: true } } : {}),
    });

    if (!sessionRes || !sessionRes.user) {
      return {
        authenticated: false,
        user: null,
        isAdmin: false,
        canUseWebNetdisk: false,
      };
    }

    const user = normalizeUserSummary(sessionRes.user as unknown as Record<string, unknown>);
    const isAdmin = !user.banned && user.role === 'admin';
    return {
      authenticated: !user.banned,
      user: user.banned ? null : user,
      isAdmin,
      canUseWebNetdisk: canUserAccessWebNetdisk(user, env),
    };
  } catch {
    return {
      authenticated: false,
      user: null,
      isAdmin: false,
      canUseWebNetdisk: false,
    };
  }
}

function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders?: HeadersInit
): Response {
  const headers = new Headers(extraHeaders);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  return new Response(JSON.stringify(body), { status, headers });
}

function appendSetCookiesFromResponse(targetHeaders: Headers, sourceRes: Response): void {
  const anyHeaders = sourceRes.headers as Headers & { getSetCookie?: () => string[] };
  if (typeof anyHeaders.getSetCookie === 'function') {
    for (const c of anyHeaders.getSetCookie()) {
      targetHeaders.append('Set-Cookie', c);
    }
    return;
  }
  const single = sourceRes.headers.get('set-cookie');
  if (single) {
    targetHeaders.append('Set-Cookie', single);
  }
}

export async function handleBetterAuthRequest(
  request: Request,
  db: AuthDatabaseLike | null | undefined,
  env: AuthRuntimeEnv
): Promise<Response> {
  if (!db || !(env.BETTER_AUTH_SECRET || '').trim()) {
    return jsonResponse(
      { error: '未配置认证数据库或 BETTER_AUTH_SECRET，请先完成服务端配置' },
      503
    );
  }
  const origin = resolveRequestOrigin(request, env);
  const auth = await ensureAuthReadyAndSeedAdmin(db, env, origin);
  return auth.handler(request);
}

export async function handleAccessStatusRequest(
  request: Request,
  db: AuthDatabaseLike | null | undefined,
  env: AuthRuntimeEnv
): Promise<Response> {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204 });
  }
  if (!db || !(env.BETTER_AUTH_SECRET || '').trim()) {
    const appDownloadUrl = await getStoredAppDownloadUrl(null, env);
    return jsonResponse({
      authenticated: false,
      authConfigured: false,
      needsBootstrap: false,
      user: null,
      isAdmin: false,
      canUseWebNetdisk: false,
      appDownloadUrl,
    });
  }

  const origin = resolveRequestOrigin(request, env);
  const auth = await ensureAuthReadyAndSeedAdmin(db, env, origin);
  const [userCount, appDownloadUrl] = await Promise.all([
    getUserCount(db),
    getStoredAppDownloadUrl(db, env),
  ]);

  const outHeaders = new Headers();
  let user: WebAuthUserSummary | null = null;
  const cookieHeader = request.headers.get('cookie') || '';
  if (cookieHeader.includes('session_token') || cookieHeader.includes('session_data')) {
    try {
      const freshRes = await auth.api.getSession({
        headers: request.headers,
        query: { disableCookieCache: true },
        asResponse: true,
      });
      appendSetCookiesFromResponse(outHeaders, freshRes);
      if (freshRes.ok) {
        const data = (await freshRes.json().catch(() => null)) as {
          user?: Record<string, unknown>;
        } | null;
        if (data?.user) {
          const parsed = normalizeUserSummary(data.user);
          if (!parsed.banned) {
            user = parsed;
          }
        }
      }
    } catch {
      user = null;
    }
  }

  const isAdmin = Boolean(user && user.role === 'admin' && !user.banned);
  const canUseWebNetdisk = canUserAccessWebNetdisk(user, env);

  return jsonResponse(
    {
      authenticated: Boolean(user),
      authConfigured: true,
      needsBootstrap: userCount === 0,
      user,
      isAdmin,
      canUseWebNetdisk,
      appDownloadUrl,
    },
    200,
    outHeaders
  );
}

export async function handleAdminApiRequest(
  request: Request,
  db: AuthDatabaseLike | null | undefined,
  env: AuthRuntimeEnv
): Promise<Response> {
  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204 });
  }
  if (!db || !(env.BETTER_AUTH_SECRET || '').trim()) {
    return jsonResponse({ error: '未配置认证数据库或 BETTER_AUTH_SECRET' }, 503);
  }

  const url = new URL(request.url);
  const pathname = url.pathname.replace(/\/+$/, '');
  const origin = resolveRequestOrigin(request, env);
  const auth = await ensureAuthReadyAndSeedAdmin(db, env, origin);

  // 1. One-time initial admin bootstrap (locked permanently once any user exists)
  if (pathname === '/api/admin/bootstrap' && request.method === 'POST') {
    const count = await getUserCount(db);
    if (count > 0) {
      return jsonResponse({ error: '管理员账号已存在，禁止重复初始化，请直接登录' }, 403);
    }

    let body: { email?: string; password?: string; name?: string };
    try {
      body = (await request.json()) as { email?: string; password?: string; name?: string };
    } catch {
      return jsonResponse({ error: '请求格式无效' }, 400);
    }

    const email = (body.email || '').trim().toLowerCase();
    const password = (body.password || '').trim();
    const name = (body.name || '管理员').trim() || '管理员';

    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return jsonResponse({ error: '请输入有效的邮箱地址' }, 400);
    }
    if (password.length < 8) {
      return jsonResponse({ error: '密码长度至少需要 8 位' }, 400);
    }

    // Re-check user count right before creation to avoid race
    if ((await getUserCount(db)) > 0) {
      return jsonResponse({ error: '管理员账号已存在，请直接登录' }, 403);
    }

    try {
      const created = await auth.api.createUser({
        body: {
          email,
          password,
          name,
          role: 'admin',
          data: { netdiskAllowed: true },
        },
      });
      await dbExecute(
        db,
        `UPDATE "user" SET "role" = 'admin', "netdiskAllowed" = 1 WHERE "id" = ?`,
        [created.user.id]
      );

      // Immediately issue Better Auth session cookies so admin enters logged-in state
      const signInRes = await auth.handler(
        new Request(`${origin}/api/auth/sign-in/email`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Origin: origin,
          },
          body: JSON.stringify({ email, password }),
        })
      );

      const outHeaders = new Headers();
      appendSetCookiesFromResponse(outHeaders, signInRes);

      const userSummary: WebAuthUserSummary = {
        id: created.user.id,
        name: created.user.name,
        email: created.user.email,
        role: 'admin',
        netdiskAllowed: true,
        banned: false,
      };
      return jsonResponse(
        {
          ok: true,
          user: userSummary,
          isAdmin: true,
          canUseWebNetdisk: true,
        },
        200,
        outHeaders
      );
    } catch (err) {
      return jsonResponse(
        { error: err instanceof Error ? err.message : '初始化管理员失败' },
        400
      );
    }
  }

  // All remaining /api/admin/* endpoints strictly require an authenticated non-banned admin
  const access = await resolveRequestNetdiskAccess(request, db, env, {
    disableCookieCache: true,
  });
  if (!access.authenticated || !access.isAdmin || !access.user) {
    return jsonResponse({ error: '仅管理员可执行此操作' }, 403);
  }

  // 2. User management (`/api/admin/users`)
  if (pathname === '/api/admin/users') {
    if (request.method === 'GET') {
      const rows = await dbQueryAll<Record<string, unknown>>(
        db,
        `SELECT "id", "name", "email", "role", "netdiskAllowed", "banned", "createdAt" FROM "user" ORDER BY "createdAt" DESC`
      );
      const users = rows.map(normalizeUserSummary);
      const appDownloadUrl = await getStoredAppDownloadUrl(db, env);
      return jsonResponse({ users, appDownloadUrl });
    }

    if (request.method === 'POST') {
      let body: {
        email?: string;
        password?: string;
        name?: string;
        role?: string;
        netdiskAllowed?: boolean;
      };
      try {
        body = (await request.json()) as typeof body;
      } catch {
        return jsonResponse({ error: '请求格式无效' }, 400);
      }

      const email = (body.email || '').trim().toLowerCase();
      const password = (body.password || '').trim();
      const name = (body.name || email.split('@')[0] || '用户').trim();
      const role = body.role === 'admin' ? 'admin' : 'user';
      const netdiskAllowed = role === 'admin' ? true : body.netdiskAllowed !== false;

      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return jsonResponse({ error: '请输入有效的邮箱地址' }, 400);
      }
      if (password.length < 8) {
        return jsonResponse({ error: '密码长度至少需要 8 位' }, 400);
      }

      const dup = await dbQueryOne<{ id: string }>(
        db,
        `SELECT "id" FROM "user" WHERE LOWER("email") = ? LIMIT 1`,
        [email]
      );
      if (dup) {
        return jsonResponse({ error: '该邮箱账号已存在' }, 409);
      }

      try {
        const created = await auth.api.createUser({
          body: {
            email,
            password,
            name,
            role,
            data: { netdiskAllowed },
          },
        });
        await dbExecute(
          db,
          `UPDATE "user" SET "role" = ?, "netdiskAllowed" = ? WHERE "id" = ?`,
          [role, netdiskAllowed ? 1 : 0, created.user.id]
        );
        return jsonResponse(
          {
            user: {
              id: created.user.id,
              name: created.user.name,
              email: created.user.email,
              role,
              netdiskAllowed,
              banned: false,
            } satisfies WebAuthUserSummary,
          },
          201
        );
      } catch (err) {
        return jsonResponse(
          { error: err instanceof Error ? err.message : '创建用户失败' },
          400
        );
      }
    }

    if (request.method === 'PATCH') {
      let body: {
        userId?: string;
        name?: string;
        role?: string;
        netdiskAllowed?: boolean;
        banned?: boolean;
        password?: string;
      };
      try {
        body = (await request.json()) as typeof body;
      } catch {
        return jsonResponse({ error: '请求格式无效' }, 400);
      }

      const targetId = (body.userId || '').trim();
      if (!targetId) {
        return jsonResponse({ error: '缺少 userId' }, 400);
      }

      const target = await dbQueryOne<Record<string, unknown>>(
        db,
        `SELECT "id", "name", "email", "role", "netdiskAllowed", "banned", "createdAt" FROM "user" WHERE "id" = ? LIMIT 1`,
        [targetId]
      );
      if (!target) {
        return jsonResponse({ error: '用户不存在' }, 404);
      }

      const currentSummary = normalizeUserSummary(target);
      const isSelf = targetId === access.user.id;
      if (isSelf && (body.banned === true || (body.role && body.role !== 'admin'))) {
        return jsonResponse({ error: '不能禁用自己或移除自己的管理员角色' }, 400);
      }

      const nextRole =
        body.role === 'admin' || body.role === 'user' ? body.role : currentSummary.role;
      const nextBanned =
        typeof body.banned === 'boolean' ? body.banned : currentSummary.banned;
      const nextNetdiskAllowed =
        nextRole === 'admin'
          ? true
          : typeof body.netdiskAllowed === 'boolean'
            ? body.netdiskAllowed
            : currentSummary.netdiskAllowed;
      const nextName =
        typeof body.name === 'string' && body.name.trim()
          ? body.name.trim()
          : currentSummary.name;

      await dbExecute(
        db,
        `UPDATE "user" SET "name" = ?, "role" = ?, "netdiskAllowed" = ?, "banned" = ?, "updatedAt" = ? WHERE "id" = ?`,
        [
          nextName,
          nextRole,
          nextNetdiskAllowed ? 1 : 0,
          nextBanned ? 1 : 0,
          new Date().toISOString(),
          targetId,
        ]
      );

      if (body.password && body.password.trim().length > 0) {
        const cleanPass = body.password.trim();
        if (cleanPass.length < 8) {
          return jsonResponse({ error: '新密码长度至少需要 8 位' }, 400);
        }
        const hashed = await hashPasswordEdge(cleanPass);
        await dbExecute(
          db,
          `UPDATE "account" SET "password" = ?, "updatedAt" = ? WHERE "userId" = ? AND "providerId" = 'credential'`,
          [hashed, new Date().toISOString(), targetId]
        );
      }

      if (nextBanned) {
        await dbExecute(db, `DELETE FROM "session" WHERE "userId" = ?`, [targetId]);
      }

      return jsonResponse({
        user: {
          ...currentSummary,
          name: nextName,
          role: nextRole,
          netdiskAllowed: nextNetdiskAllowed,
          banned: nextBanned,
        } satisfies WebAuthUserSummary,
      });
    }

    if (request.method === 'DELETE') {
      const targetId = (url.searchParams.get('id') || '').trim();
      if (!targetId) {
        return jsonResponse({ error: '缺少用户 id' }, 400);
      }
      if (targetId === access.user.id) {
        return jsonResponse({ error: '不能删除当前登录的管理员账号' }, 400);
      }
      await dbExecute(db, `DELETE FROM "session" WHERE "userId" = ?`, [targetId]);
      await dbExecute(db, `DELETE FROM "account" WHERE "userId" = ?`, [targetId]);
      await dbExecute(db, `DELETE FROM "user" WHERE "id" = ?`, [targetId]);
      return jsonResponse({ ok: true, deletedId: targetId });
    }
  }

  // 3. Runtime settings (`/api/admin/settings`)
  if (pathname === '/api/admin/settings') {
    if (request.method === 'GET') {
      const appDownloadUrl = await getStoredAppDownloadUrl(db, env);
      return jsonResponse({ appDownloadUrl });
    }
    if (request.method === 'PATCH' || request.method === 'POST') {
      let body: { appDownloadUrl?: string };
      try {
        body = (await request.json()) as { appDownloadUrl?: string };
      } catch {
        return jsonResponse({ error: '请求格式无效' }, 400);
      }
      try {
        const saved = await setStoredAppDownloadUrl(db, body.appDownloadUrl || '');
        return jsonResponse({ ok: true, appDownloadUrl: saved });
      } catch (err) {
        return jsonResponse(
          { error: err instanceof Error ? err.message : '保存设置失败' },
          400
        );
      }
    }
  }

  return jsonResponse({ error: 'Not Found' }, 404);
}
