/**
 * Cloudflare Pages Function — PostHog US Cloud Reverse Proxy (`/api/e/*`)
 *
 * AdBlock-resistant, mainland-China-friendly reverse proxy for PostHog analytics:
 * - Routes `/api/e/static/*` to `https://us-assets.i.posthog.com/static/*`
 * - Routes all other `/api/e/*` paths to `https://us.i.posthog.com/*`
 * - Enforces strict origin allowlist CORS (supporting web, docs, preview deployments, Tauri desktop, and localhost dev)
 * - Strips app auth credentials (`Cookie`, `Authorization`) and host/referer headers before forwarding
 * - Forwards `CF-Connecting-IP` via `X-Forwarded-For` for accurate PostHog Geo-IP
 * - Preserves raw POST payload bytes (including gzip/deflate compressed batches) unmodified
 */

export interface PagesContext {
  request: Request;
  params?: {
    path?: string | string[];
  };
}

export const PROXY_ROUTE_PREFIX = '/api/e';
export const POSTHOG_API_ORIGIN = 'https://us.i.posthog.com';
export const POSTHOG_ASSETS_ORIGIN = 'https://us-assets.i.posthog.com';

const ALLOWED_METHODS = new Set(['GET', 'POST', 'HEAD', 'OPTIONS']);
const ALLOWED_METHODS_HEADER = 'GET, POST, HEAD, OPTIONS';
const ALLOWED_HEADERS_HEADER = 'Content-Type, Content-Encoding, Accept, X-Requested-With';
const CORS_MAX_AGE_HEADER = '86400';
const DEFAULT_STATIC_CACHE_CONTROL = 'public, max-age=3600';

const EXACT_ALLOWED_ORIGINS = new Set<string>([
  'https://auvtv.bbroot.com',
  'https://auvbox.bbroot.com',
  'https://auvtv.ccwu.cc',
  'https://tvbox-web-87r.pages.dev',
  'https://docs.auvtv.ccwu.cc',
  'https://tvbox-web-docs.pages.dev',
  'tauri://localhost',
  'http://tauri.localhost',
  'https://tauri.localhost',
]);

const PAGES_PREVIEW_ORIGIN_REGEX =
  /^https:\/\/[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.(?:tvbox-web-87r|tvbox-web-docs)\.pages\.dev$/;

const LOCALHOST_ORIGIN_REGEX = /^http:\/\/(?:localhost|127\.0\.0\.1)(?::([1-9]\d{0,4}))?$/;

const STRIPPED_REQUEST_HEADERS = [
  'cookie',
  'authorization',
  'proxy-authorization',
  'host',
  'origin',
  'referer',
  'connection',
  'keep-alive',
  'transfer-encoding',
  'upgrade',
  'te',
  'trailer',
  'content-length',
  'cf-connecting-ip',
] as const;

const STRIPPED_RESPONSE_HOP_HEADERS = [
  'set-cookie',
  'connection',
  'keep-alive',
  'transfer-encoding',
] as const;

export interface ResolvedUpstreamTarget {
  url: string;
  subPath: string;
  isStaticAsset: boolean;
}

export function resolveAllowedOrigin(rawOrigin: string | null | undefined): string | null {
  if (!rawOrigin) {
    return null;
  }
  const trimmed = rawOrigin.trim();
  if (!trimmed || trimmed !== rawOrigin) {
    return null;
  }

  if (EXACT_ALLOWED_ORIGINS.has(trimmed)) {
    return trimmed;
  }

  if (PAGES_PREVIEW_ORIGIN_REGEX.test(trimmed)) {
    return trimmed;
  }

  const localMatch = LOCALHOST_ORIGIN_REGEX.exec(trimmed);
  if (localMatch) {
    if (!localMatch[1]) {
      return trimmed;
    }
    const port = Number(localMatch[1]);
    if (port >= 1 && port <= 65535) {
      return trimmed;
    }
  }

  return null;
}

function hasUnsafePathChars(raw: string): boolean {
  if (
    raw.includes('..') ||
    raw.includes('\\') ||
    raw.includes('\0') ||
    /[\x00-\x1f\x7f]/.test(raw) ||
    /%00|%5c/i.test(raw)
  ) {
    return true;
  }

  let current = raw;
  for (let pass = 0; pass < 2; pass++) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(current);
    } catch {
      return true;
    }
    if (
      decoded.includes('..') ||
      decoded.includes('\\') ||
      decoded.includes('\0') ||
      /[\x00-\x1f\x7f]/.test(decoded)
    ) {
      return true;
    }
    if (decoded === current) {
      break;
    }
    current = decoded;
  }

  return false;
}

function hasUnsafeParamsPath(pathParam: string | string[] | undefined): boolean {
  if (typeof pathParam === 'string') {
    return hasUnsafePathChars(pathParam);
  }
  if (Array.isArray(pathParam)) {
    return pathParam.some((segment) => typeof segment !== 'string' || hasUnsafePathChars(segment));
  }
  return false;
}

export function resolveUpstreamTarget(
  requestUrlString: string,
  paramsPath?: string | string[]
): ResolvedUpstreamTarget | null {
  if (hasUnsafeParamsPath(paramsPath)) {
    return null;
  }

  let requestUrl: URL;
  try {
    requestUrl = new URL(requestUrlString);
  } catch {
    return null;
  }

  const { pathname, search } = requestUrl;
  if (pathname !== PROXY_ROUTE_PREFIX && !pathname.startsWith(`${PROXY_ROUTE_PREFIX}/`)) {
    return null;
  }

  const rawSubPath = pathname.slice(PROXY_ROUTE_PREFIX.length);
  if (hasUnsafePathChars(rawSubPath)) {
    return null;
  }

  const subPath = rawSubPath.replace(/^\/+/, '');
  const isStaticAsset = subPath.startsWith('static/');
  const targetOrigin = isStaticAsset ? POSTHOG_ASSETS_ORIGIN : POSTHOG_API_ORIGIN;

  let upstreamUrl: URL;
  try {
    upstreamUrl = new URL(`${targetOrigin}/${subPath}${search}`);
  } catch {
    return null;
  }

  // Hard SSRF invariant: upstream origin must strictly match hardcoded PostHog US Cloud origin.
  if (upstreamUrl.origin !== targetOrigin) {
    return null;
  }

  return {
    url: upstreamUrl.toString(),
    subPath,
    isStaticAsset,
  };
}

function appendVaryHeader(headers: Headers, value: string): void {
  const existing = headers.get('vary');
  if (!existing) {
    headers.set('Vary', value);
    return;
  }
  const parts = existing
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.some((part) => part === '*' || part.toLowerCase() === value.toLowerCase())) {
    return;
  }
  headers.set('Vary', `${existing}, ${value}`);
}

function applyCorsHeaders(headers: Headers, allowedOrigin: string | null): void {
  if (allowedOrigin) {
    headers.set('Access-Control-Allow-Origin', allowedOrigin);
  }
  appendVaryHeader(headers, 'Origin');
}

function jsonErrorResponse(
  status: number,
  message: string,
  allowedOrigin: string | null,
  extraHeaders?: Record<string, string>
): Response {
  const headers = new Headers({
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders,
  });
  applyCorsHeaders(headers, allowedOrigin);
  return new Response(JSON.stringify({ error: message }), { status, headers });
}

export function buildUpstreamRequestHeaders(incomingHeaders: Headers): Headers {
  const upstreamHeaders = new Headers(incomingHeaders);

  const clientIp = incomingHeaders.get('cf-connecting-ip')?.trim();

  for (const name of STRIPPED_REQUEST_HEADERS) {
    upstreamHeaders.delete(name);
  }

  if (clientIp) {
    upstreamHeaders.set('x-forwarded-for', clientIp);
  }

  return upstreamHeaders;
}

export const onRequest = async (context: PagesContext): Promise<Response> => {
  const { request, params } = context;
  const method = request.method.toUpperCase();
  const allowedOrigin = resolveAllowedOrigin(request.headers.get('origin'));

  if (!ALLOWED_METHODS.has(method)) {
    return jsonErrorResponse(405, 'Method Not Allowed', allowedOrigin, {
      Allow: ALLOWED_METHODS_HEADER,
    });
  }

  const target = resolveUpstreamTarget(request.url, params?.path);
  if (!target) {
    return jsonErrorResponse(400, 'Bad Request: invalid proxy path', allowedOrigin);
  }

  if (method === 'OPTIONS') {
    const preflightHeaders = new Headers({
      'Access-Control-Allow-Methods': ALLOWED_METHODS_HEADER,
      'Access-Control-Allow-Headers': ALLOWED_HEADERS_HEADER,
      'Access-Control-Max-Age': CORS_MAX_AGE_HEADER,
      Vary: 'Origin',
    });
    if (allowedOrigin) {
      preflightHeaders.set('Access-Control-Allow-Origin', allowedOrigin);
    }
    return new Response(null, { status: 204, headers: preflightHeaders });
  }

  const upstreamHeaders = buildUpstreamRequestHeaders(request.headers);

  let requestBody: ArrayBuffer | undefined;
  if (method === 'POST' && request.body !== null) {
    requestBody = await request.arrayBuffer();
  }

  let upstreamRes: Response;
  try {
    upstreamRes = await fetch(target.url, {
      method,
      headers: upstreamHeaders,
      body: requestBody,
      redirect: 'follow',
    });
  } catch {
    return jsonErrorResponse(502, 'Failed to reach upstream analytics service', allowedOrigin);
  }

  const responseHeaders = new Headers(upstreamRes.headers);

  for (const name of STRIPPED_RESPONSE_HOP_HEADERS) {
    responseHeaders.delete(name);
  }

  for (const key of Array.from(responseHeaders.keys())) {
    if (key.toLowerCase().startsWith('access-control-')) {
      responseHeaders.delete(key);
    }
  }

  // `fetch()` transparently decompresses response bodies in Workers/Node; drop mismatched encoding headers.
  if (responseHeaders.has('content-encoding')) {
    responseHeaders.delete('content-encoding');
    responseHeaders.delete('content-length');
  }

  if (
    target.isStaticAsset &&
    upstreamRes.status >= 200 &&
    upstreamRes.status < 400 &&
    !responseHeaders.get('cache-control')
  ) {
    responseHeaders.set('Cache-Control', DEFAULT_STATIC_CACHE_CONTROL);
  }

  applyCorsHeaders(responseHeaders, allowedOrigin);

  const isNullBodyStatus =
    upstreamRes.status === 204 ||
    upstreamRes.status === 205 ||
    upstreamRes.status === 304;

  if (isNullBodyStatus || method === 'HEAD') {
    try {
      await upstreamRes.body?.cancel?.();
    } catch {
      // ignore stream cancel errors
    }
    return new Response(null, {
      status: upstreamRes.status,
      headers: responseHeaders,
    });
  }

  return new Response(upstreamRes.body, {
    status: upstreamRes.status,
    headers: responseHeaders,
  });
};
