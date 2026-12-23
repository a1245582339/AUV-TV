/**
 * Cloudflare Pages Middleware — SEO, GEO, Multi-Domain Canonicalization & Soft-200 Protection
 *
 * Responsibilities:
 * 1. Pass `/api/*` directly to downstream Pages Functions while adding `X-Robots-Tag: noindex, nofollow`.
 * 2. Keep `/robots.txt` untouched (`200 text/plain; charset=utf-8`, no `X-Robots-Tag`) on ALL hosts.
 * 3. Implement HTTP `Accept: text/markdown` content negotiation on `/` (and `/index.html`) serving `/index.md`.
 * 4. Fix SPA Soft-200 poisoning: return real HTTP `404 Not Found` HTML with `X-Robots-Tag: noindex, nofollow`
 *    on unknown junk paths and missing static files while allowing real static assets and valid SPA routes.
 * 5. Multi-domain mirror protection WITHOUT redirects: backup domains (`auvbox.bbroot.com`, `auvtv.ccwu.cc`,
 *    `tvbox-web-87r.pages.dev`, preview subdomains) stay HTTP 200 for real users while receiving
 *    `X-Robots-Tag: noindex, follow` + `Link: <https://auvtv.bbroot.com{path}>; rel="canonical"`.
 * 6. Mark utility/private SPA routes (`/admin`, `/search`, `/history`, `/cloud`, `/settings`, `/detail/*`, `/play/*`)
 *    as `X-Robots-Tag: noindex, nofollow`.
 */

export interface AssetsFetcher {
  fetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response>;
}

export interface MiddlewareEnv {
  ASSETS?: AssetsFetcher;
  [key: string]: unknown;
}

export interface MiddlewareContext {
  request: Request;
  env?: MiddlewareEnv;
  next: (input?: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
}

export const PRIMARY_HOST = 'auvtv.bbroot.com';
export const CANONICAL_ORIGIN = `https://${PRIMARY_HOST}`;
export const CONTENT_SIGNAL_HEADER = 'search=yes, ai-input=yes';

const SPA_EXACT_ROUTES = new Set<string>([
  '/',
  '/index.html',
  '/vod',
  '/live',
  '/search',
  '/history',
  '/cloud',
  '/settings',
  '/admin',
]);

const UTILITY_EXACT_ROUTES = new Set<string>([
  '/admin',
  '/search',
  '/history',
  '/cloud',
  '/settings',
]);

const UTILITY_PREFIX_ROUTES = ['/detail', '/play'] as const;

const STATIC_ASSET_EXTENSIONS = new Set<string>([
  '.js',
  '.mjs',
  '.cjs',
  '.css',
  '.wasm',
  '.png',
  '.jpg',
  '.jpeg',
  '.webp',
  '.gif',
  '.svg',
  '.ico',
  '.avif',
  '.txt',
  '.xml',
  '.md',
  '.webmanifest',
  '.json',
  '.map',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf',
  '.mp4',
  '.webm',
  '.pdf',
]);

const MIRROR_NOINDEX_DOC_FILES = new Set<string>([
  '/sitemap.xml',
  '/llms.txt',
  '/llms-full.txt',
  '/index.md',
]);

const NULL_BODY_STATUSES = new Set<number>([204, 205, 304]);

const NOT_FOUND_HTML = `<!DOCTYPE html>
<html lang="zh-CN">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="robots" content="noindex, nofollow" />
    <meta name="theme-color" content="#060608" />
    <title>404 页面未找到 — 地道影视 · AUV</title>
    <style>
      html,
      body {
        margin: 0;
        min-height: 100%;
        background: #060608;
        color: #f4f4f6;
        font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', 'PingFang SC',
          'Hiragino Sans GB', 'Microsoft YaHei', sans-serif;
      }
      main {
        min-height: 100vh;
        display: flex;
        align-items: center;
        justify-content: center;
        padding: 32px 20px;
        box-sizing: border-box;
      }
      .card {
        max-width: 480px;
        width: 100%;
        padding: 32px 28px;
        border-radius: 16px;
        border: 1px solid rgba(201, 166, 107, 0.22);
        background: rgba(18, 18, 22, 0.9);
        text-align: center;
      }
      .code {
        font-size: 48px;
        font-weight: 700;
        color: #e2c792;
        letter-spacing: 0.04em;
        margin: 0 0 8px;
      }
      h1 {
        font-size: 20px;
        margin: 0 0 12px;
        color: #f8f4ea;
      }
      p {
        font-size: 14px;
        line-height: 1.7;
        color: #a6a6b0;
        margin: 0 0 24px;
      }
      .actions {
        display: flex;
        flex-wrap: wrap;
        justify-content: center;
        gap: 12px;
      }
      a {
        display: inline-block;
        padding: 10px 18px;
        border-radius: 999px;
        font-size: 14px;
        text-decoration: none;
        border: 1px solid rgba(201, 166, 107, 0.35);
      }
      a.primary {
        background: rgba(201, 166, 107, 0.2);
        color: #f5dfb0;
      }
      a.secondary {
        background: rgba(255, 255, 255, 0.04);
        color: #d4d4dc;
      }
    </style>
  </head>
  <body>
    <main>
      <div class="card">
        <div class="code">404</div>
        <h1>页面未找到</h1>
        <p>你访问的路径不存在或已失效。请返回地道影视 · AUV 首页继续观影，或前往文档中心查看使用指南。</p>
        <div class="actions">
          <a class="primary" href="/">返回地道影视 · AUV 首页</a>
          <a class="secondary" href="https://docs.auvtv.ccwu.cc/">查看使用文档</a>
        </div>
      </div>
    </main>
  </body>
</html>`;

export function normalizePathname(pathname: string): string {
  if (!pathname || pathname === '/') return '/';
  const stripped = pathname.replace(/\/+$/, '');
  return stripped || '/';
}

export function isApiRoute(pathname: string): boolean {
  const norm = normalizePathname(pathname);
  return norm === '/api' || norm.startsWith('/api/');
}

export function isValidSpaRoute(pathname: string): boolean {
  const norm = normalizePathname(pathname);
  if (SPA_EXACT_ROUTES.has(norm)) return true;
  for (const prefix of UTILITY_PREFIX_ROUTES) {
    if (norm === prefix || norm.startsWith(`${prefix}/`)) {
      return true;
    }
  }
  return false;
}

export function isUtilitySpaRoute(pathname: string): boolean {
  const norm = normalizePathname(pathname);
  if (UTILITY_EXACT_ROUTES.has(norm)) return true;
  for (const prefix of UTILITY_PREFIX_ROUTES) {
    if (norm === prefix || norm.startsWith(`${prefix}/`)) {
      return true;
    }
  }
  return false;
}

export function isStaticAssetPath(pathname: string): boolean {
  if (pathname.startsWith('/assets/') || pathname.startsWith('/sponsor/')) {
    return true;
  }
  const lastSlash = pathname.lastIndexOf('/');
  const filename = lastSlash >= 0 ? pathname.slice(lastSlash + 1) : pathname;
  const dotIdx = filename.lastIndexOf('.');
  if (dotIdx <= 0 || dotIdx === filename.length - 1) {
    return false;
  }
  const ext = filename.slice(dotIdx).toLowerCase();
  return STATIC_ASSET_EXTENSIONS.has(ext);
}

export function prefersMarkdown(acceptHeader: string | null): boolean {
  if (!acceptHeader) return false;
  const ranges = acceptHeader.split(',');
  for (const rawRange of ranges) {
    const parts = rawRange.trim().split(';');
    const mediaType = (parts[0] || '').trim().toLowerCase();
    if (mediaType !== 'text/markdown' && mediaType !== 'text/x-markdown') {
      continue;
    }
    let quality = 1;
    for (let i = 1; i < parts.length; i++) {
      const param = parts[i].trim().toLowerCase();
      if (param.startsWith('q=')) {
        const parsed = Number.parseFloat(param.slice(2));
        if (!Number.isNaN(parsed)) {
          quality = parsed;
        }
      }
    }
    if (quality > 0) {
      return true;
    }
  }
  return false;
}

export function buildCanonicalUrl(pathname: string): string {
  const norm = normalizePathname(pathname);
  if (norm === '/' || norm === '/index.html' || norm === '/vod') {
    return `${CANONICAL_ORIGIN}/`;
  }
  return `${CANONICAL_ORIGIN}${norm}`;
}

function appendVary(headers: Headers, token: string): void {
  const existing = headers.get('Vary');
  if (!existing) {
    headers.set('Vary', token);
    return;
  }
  const parts = existing
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  if (!parts.some((item) => item.toLowerCase() === token.toLowerCase())) {
    parts.push(token);
    headers.set('Vary', parts.join(', '));
  }
}

function cloneWithHeaders(res: Response, mutate: (headers: Headers) => void, method: string): Response {
  if (res.status === 101) {
    return res;
  }
  const headers = new Headers(res.headers);
  mutate(headers);
  const body = NULL_BODY_STATUSES.has(res.status) || method === 'HEAD' ? null : res.body;
  return new Response(body, {
    status: res.status,
    statusText: res.statusText,
    headers,
  });
}

export function buildNotFoundResponse(method: string): Response {
  const isHead = method.toUpperCase() === 'HEAD';
  return new Response(isHead ? null : NOT_FOUND_HTML, {
    status: 404,
    statusText: 'Not Found',
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'X-Robots-Tag': 'noindex, nofollow',
      'Cache-Control': 'no-store',
    },
  });
}

export async function onRequest(context: MiddlewareContext): Promise<Response> {
  const { request } = context;
  const url = new URL(request.url);
  const pathname = url.pathname;
  const normPath = normalizePathname(pathname);
  const hostname = url.hostname.toLowerCase();
  const isPrimary = hostname === PRIMARY_HOST;
  const method = request.method.toUpperCase();

  // 1. Pass `/api/*` straight through to Pages Functions with non-indexing header
  if (isApiRoute(normPath)) {
    const res = await context.next();
    return cloneWithHeaders(
      res,
      (headers) => {
        headers.set('X-Robots-Tag', 'noindex, nofollow');
      },
      method
    );
  }

  // 2. Never interfere with `/robots.txt` on any host (must return 200 text/plain; charset=utf-8)
  if (normPath === '/robots.txt') {
    const res = await context.next();
    return cloneWithHeaders(
      res,
      (headers) => {
        const contentType = (headers.get('Content-Type') || '').toLowerCase();
        if (!contentType.includes('text/plain')) {
          headers.set('Content-Type', 'text/plain; charset=utf-8');
        }
        headers.delete('X-Robots-Tag');
      },
      method
    );
  }

  // 3. HTTP Accept: text/markdown negotiation on `/` or `/index.html`
  if (
    (normPath === '/' || normPath === '/index.html') &&
    (method === 'GET' || method === 'HEAD') &&
    prefersMarkdown(request.headers.get('Accept'))
  ) {
    const assets = context.env?.ASSETS;
    if (assets && typeof assets.fetch === 'function') {
      const mdUrl = new URL('/index.md', url.origin);
      const mdRes = await assets.fetch(new Request(mdUrl.toString(), { method }));
      if (mdRes.ok) {
        const headers = new Headers();
        headers.set('Content-Type', 'text/markdown; charset=utf-8');
        headers.set('Vary', 'Accept');
        headers.set('Content-Signal', CONTENT_SIGNAL_HEADER);
        headers.set('Cache-Control', 'public, max-age=0, must-revalidate');
        headers.set('Link', `<${CANONICAL_ORIGIN}/>; rel="canonical"`);
        if (!isPrimary) {
          headers.set('X-Robots-Tag', 'noindex, follow');
        }
        return new Response(method === 'HEAD' ? null : mdRes.body, {
          status: 200,
          headers,
        });
      }
    }
  }

  // 4. Static assets: serve directly, but catch Soft-200 HTML fallback for missing files
  if (isStaticAssetPath(pathname)) {
    const res = await context.next();
    const contentType = (res.headers.get('Content-Type') || '').toLowerCase();
    if (res.status === 200 && contentType.includes('text/html')) {
      return buildNotFoundResponse(method);
    }
    if (!isPrimary && MIRROR_NOINDEX_DOC_FILES.has(normPath) && res.status >= 200 && res.status < 300) {
      return cloneWithHeaders(
        res,
        (headers) => {
          headers.set('X-Robots-Tag', 'noindex, follow');
          headers.set('Link', `<${buildCanonicalUrl(normPath)}>; rel="canonical"`);
        },
        method
      );
    }
    return res;
  }

  // 5. Real HTTP 404 on unknown junk paths (prevent SPA Soft-200 index poisoning)
  if (!isValidSpaRoute(normPath)) {
    return buildNotFoundResponse(method);
  }

  // 6. Valid SPA routes: apply primary canonical, mirror noindex+canonical, and utility noindex rules
  const res = await context.next();
  const isUtility = isUtilitySpaRoute(normPath);

  return cloneWithHeaders(
    res,
    (headers) => {
      if (normPath === '/' || normPath === '/index.html') {
        appendVary(headers, 'Accept');
      }

      if (!isPrimary) {
        headers.set('Link', `<${buildCanonicalUrl(normPath)}>; rel="canonical"`);
        headers.set('X-Robots-Tag', isUtility ? 'noindex, nofollow' : 'noindex, follow');
        if (!isUtility) {
          headers.set('Content-Signal', CONTENT_SIGNAL_HEADER);
        }
        return;
      }

      if (isUtility) {
        headers.set('X-Robots-Tag', 'noindex, nofollow');
        return;
      }

      headers.set('Link', `<${CANONICAL_ORIGIN}/>; rel="canonical"`);
      headers.set('Content-Signal', CONTENT_SIGNAL_HEADER);
      headers.delete('X-Robots-Tag');
    },
    method
  );
}
