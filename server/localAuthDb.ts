import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createRequire } from 'node:module';
import path from 'node:path';
import {
  type AuthRuntimeEnv,
  dbExecute,
  dbQueryOne,
  ensureAuthSchema,
  handleAccessStatusRequest,
  handleAdminApiRequest,
  handleBetterAuthRequest,
  type NodeSqliteDatabaseLike,
  resolveRequestNetdiskAccess,
  type WebAccessResolution,
} from '../shared/authEdgeCore';

const LOCAL_SECRET_SETTING_KEY = '__local_auth_secret__';
const nodeRequire = createRequire(import.meta.url);

export function openNodeSqliteDatabase(dbPath: string): NodeSqliteDatabaseLike {
  const sqliteMod = nodeRequire('node:sqlite') as {
    DatabaseSync: new (location: string) => NodeSqliteDatabaseLike;
  };
  return new sqliteMod.DatabaseSync(dbPath);
}

let defaultLocalDb: NodeSqliteDatabaseLike | null = null;
let overrideTestDb: NodeSqliteDatabaseLike | null = null;
let cachedLocalSecret: string | null = null;

export function setLocalAuthDbForTest(db: NodeSqliteDatabaseLike | null): void {
  overrideTestDb = db;
  cachedLocalSecret = null;
}

export function getLocalAuthDb(): NodeSqliteDatabaseLike {
  if (overrideTestDb) return overrideTestDb;
  if (defaultLocalDb) return defaultLocalDb;

  const dbPath =
    (process.env.TVBOX_AUTH_DB_PATH || '').trim() ||
    path.resolve(process.cwd(), '.tvbox-auth.sqlite');
  defaultLocalDb = openNodeSqliteDatabase(dbPath);
  defaultLocalDb.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  return defaultLocalDb;
}

async function resolveLocalSecret(db: NodeSqliteDatabaseLike): Promise<string> {
  const fromEnv = (process.env.BETTER_AUTH_SECRET || '').trim();
  if (fromEnv) return fromEnv;
  if (cachedLocalSecret) return cachedLocalSecret;

  await ensureAuthSchema(db);
  const existing = await dbQueryOne<{ value: string }>(
    db,
    `SELECT "value" FROM "app_settings" WHERE "key" = ? LIMIT 1`,
    [LOCAL_SECRET_SETTING_KEY]
  );
  if (existing?.value && existing.value.length >= 32) {
    cachedLocalSecret = existing.value;
    return cachedLocalSecret;
  }

  const generated = crypto.randomBytes(32).toString('hex');
  await dbExecute(
    db,
    `INSERT OR REPLACE INTO "app_settings" ("key", "value", "updatedAt") VALUES (?, ?, ?)`,
    [LOCAL_SECRET_SETTING_KEY, generated, new Date().toISOString()]
  );
  cachedLocalSecret = generated;
  return generated;
}

export async function getLocalAuthRuntimeEnv(
  db: NodeSqliteDatabaseLike
): Promise<AuthRuntimeEnv> {
  const secret = await resolveLocalSecret(db);
  return {
    BETTER_AUTH_SECRET: secret,
    BETTER_AUTH_URL: process.env.BETTER_AUTH_URL,
    BETTER_AUTH_TRUSTED_ORIGINS: process.env.BETTER_AUTH_TRUSTED_ORIGINS,
    ADMIN_EMAIL: process.env.ADMIN_EMAIL,
    ADMIN_PASSWORD: process.env.ADMIN_PASSWORD,
    ADMIN_NAME: process.env.ADMIN_NAME,
    ALLOWED_NETDISK_EMAILS: process.env.ALLOWED_NETDISK_EMAILS,
    APP_DOWNLOAD_URL: process.env.APP_DOWNLOAD_URL,
    VITE_APP_DOWNLOAD_URL: process.env.VITE_APP_DOWNLOAD_URL,
  };
}

export async function nodeRequestToWebRequest(
  req: IncomingMessage,
  mountedPrefix = ''
): Promise<Request> {
  const host = req.headers.host || 'localhost:5175';
  const proto =
    (req.headers['x-forwarded-proto'] as string | undefined)?.split(',')[0]?.trim() || 'http';
  const rawUrl = req.url || '/';
  let fullPath: string;
  if (!mountedPrefix || rawUrl.startsWith(mountedPrefix)) {
    fullPath = rawUrl;
  } else if (rawUrl === '/' || rawUrl === '') {
    fullPath = mountedPrefix;
  } else if (rawUrl.startsWith('?')) {
    fullPath = `${mountedPrefix}${rawUrl}`;
  } else {
    fullPath = `${mountedPrefix}${rawUrl.startsWith('/') ? rawUrl : `/${rawUrl}`}`;
  }
  const fullUrl = `${proto}://${host}${fullPath}`;

  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (v === undefined) continue;
    if (Array.isArray(v)) {
      for (const item of v) headers.append(k, item);
    } else {
      headers.set(k, v);
    }
  }

  const method = (req.method || 'GET').toUpperCase();
  if (method === 'GET' || method === 'HEAD') {
    return new Request(fullUrl, { method, headers });
  }

  const chunks: Buffer[] = [];
  for await (const ch of req) {
    chunks.push(Buffer.isBuffer(ch) ? ch : Buffer.from(ch));
  }
  const body = chunks.length > 0 ? new Uint8Array(Buffer.concat(chunks)) : undefined;
  return new Request(fullUrl, { method, headers, body });
}

export async function sendWebResponseToNode(
  webRes: Response,
  res: ServerResponse
): Promise<void> {
  const anyHeaders = webRes.headers as Headers & { getSetCookie?: () => string[] };
  const setCookies =
    typeof anyHeaders.getSetCookie === 'function' ? anyHeaders.getSetCookie() : [];

  for (const [key, value] of webRes.headers.entries()) {
    if (key.toLowerCase() === 'set-cookie') continue;
    res.setHeader(key, value);
  }
  if (setCookies.length > 0) {
    res.setHeader('Set-Cookie', setCookies);
  } else {
    const single = webRes.headers.get('set-cookie');
    if (single) res.setHeader('Set-Cookie', single);
  }

  res.statusCode = webRes.status;
  if (!webRes.body) {
    res.end();
    return;
  }
  const buf = Buffer.from(await webRes.arrayBuffer());
  res.end(buf);
}

export async function handleLocalAuthMiddleware(
  req: IncomingMessage,
  res: ServerResponse,
  routeGroup: 'auth' | 'access' | 'admin',
  mountedPrefix: string
): Promise<void> {
  try {
    const db = getLocalAuthDb();
    const env = await getLocalAuthRuntimeEnv(db);
    const webReq = await nodeRequestToWebRequest(req, mountedPrefix);

    let webRes: Response;
    if (routeGroup === 'auth') {
      webRes = await handleBetterAuthRequest(webReq, db, env);
    } else if (routeGroup === 'access') {
      webRes = await handleAccessStatusRequest(webReq, db, env);
    } else {
      webRes = await handleAdminApiRequest(webReq, db, env);
    }
    await sendWebResponseToNode(webRes, res);
  } catch (err) {
    if (!res.headersSent) {
      res.statusCode = 500;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.end(
        JSON.stringify({
          error: err instanceof Error ? err.message : '认证服务内部错误',
        })
      );
    } else if (!res.writableEnded) {
      res.end();
    }
  }
}

export async function resolveNodeProxyNetdiskAccess(
  req: IncomingMessage
): Promise<WebAccessResolution> {
  const db = getLocalAuthDb();
  const env = await getLocalAuthRuntimeEnv(db);
  const host = req.headers.host || 'localhost:5175';
  const proto =
    (req.headers['x-forwarded-proto'] as string | undefined)?.split(',')[0]?.trim() || 'http';
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (v === undefined) continue;
    if (Array.isArray(v)) {
      for (const item of v) headers.append(k, item);
    } else {
      headers.set(k, v);
    }
  }
  const webReq = new Request(`${proto}://${host}${req.url || '/api/proxy'}`, {
    method: 'GET',
    headers,
  });
  return resolveRequestNetdiskAccess(webReq, db, env);
}
