/**
 * Cloudflare Pages Functions — Stateless Zero-Buffer Streaming Header Relay (`/api/proxy`)
 * Blocks SSRF internal ranges, restores `X-TVBox-*` headers (`User-Agent`, `Referer`, `Origin`, `Cookie`),
 * captures multi-hop `Set-Cookie` headers when `X-TVBox-Capture-Cookies: 1` is requested (for QR code login),
 * applies subscription `hosts` domain mapping, and streams HTTP 200 / 206 Range responses.
 */

import {
  type AuthRuntimeEnv,
  resolveRequestNetdiskAccess,
} from '../../shared/authEdgeCore';
import {
  isNetdiskProxyHost,
  isNetdiskProxyRequest,
  NETDISK_CLIENT_ONLY_CODE,
  NETDISK_CLIENT_ONLY_MESSAGE,
} from '../../shared/netdiskPolicy';

interface PagesContext {
  request: Request;
  env?: AuthRuntimeEnv;
}

export const PROXY_CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, POST, OPTIONS',
  'Access-Control-Allow-Headers':
    'Content-Type, Range, X-TVBox-UA, X-TVBox-Referer, X-TVBox-Origin, X-TVBox-Cookie, X-TVBox-Extra-Headers, X-TVBox-Hosts, X-TVBox-Target, X-TVBox-Capture-Cookies, X-TVBox-Netdisk',
  'Access-Control-Expose-Headers':
    'Content-Length, Content-Range, Accept-Ranges, Content-Type, X-Final-Url, X-Upstream-Status, X-TVBox-Set-Cookie, X-TVBox-Accel',
};

export function isBlockedSsrfHost(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    h === '0.0.0.0' ||
    h === '::1' ||
    h === '::'
  ) {
    return true;
  }

  const ipv4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }

  if (h.includes(':')) {
    if (h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80')) return true;
  }
  return false;
}

export function applyHostsOverride(rawTargetUrl: string, hostsHeader: string | null): {
  connectUrl: string;
  originalHostHeader: string | null;
} {
  if (!hostsHeader) return { connectUrl: rawTargetUrl, originalHostHeader: null };
  try {
    const parsed = new URL(rawTargetUrl);
    // Rewriting URL hostname on HTTPS changes TLS SNI and causes Cloudflare/CDNs to reject with HTTP 403.
    // Only apply URL-level hosts mapping to plaintext HTTP where SNI is not negotiated.
    if (parsed.protocol === 'https:') {
      return { connectUrl: rawTargetUrl, originalHostHeader: null };
    }
    const entries = hostsHeader.split(',').map((s) => s.trim()).filter(Boolean);
    for (const rule of entries) {
      const eq = rule.indexOf('=');
      if (eq <= 0) continue;
      const srcHost = rule.slice(0, eq).trim().toLowerCase();
      const dstHost = rule.slice(eq + 1).trim();
      if (parsed.hostname.toLowerCase() === srcHost && dstHost && !isBlockedSsrfHost(dstHost)) {
        const originalHost = parsed.host;
        parsed.hostname = dstHost;
        return { connectUrl: parsed.toString(), originalHostHeader: originalHost };
      }
    }
  } catch {
    // ignore malformed hosts rule
  }
  return { connectUrl: rawTargetUrl, originalHostHeader: null };
}

export function mergeCookieJarFromHeaders(
  jar: Map<string, string>,
  initialCookie: string | null | undefined,
  setCookieHeaders?: string[]
): void {
  if (initialCookie) {
    for (const seg of initialCookie.split(';')) {
      const eq = seg.indexOf('=');
      if (eq > 0) {
        const k = seg.slice(0, eq).trim();
        const v = seg.slice(eq + 1).trim();
        if (k && v) jar.set(k, v);
      }
    }
  }
  if (setCookieHeaders && setCookieHeaders.length > 0) {
    for (const line of setCookieHeaders) {
      const firstPart = line.split(';')[0] || '';
      const eq = firstPart.indexOf('=');
      if (eq > 0) {
        const k = firstPart.slice(0, eq).trim();
        const v = firstPart.slice(eq + 1).trim();
        if (!k) continue;
        if (/max-age=0/i.test(line) || v === '' || v === 'deleted') {
          jar.delete(k);
        } else {
          jar.set(k, v);
        }
      }
    }
  }
}

export function serializeCookieJar(jar: Map<string, string>): string {
  return Array.from(jar.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

/**
 * Detects and strips fake PNG/JPG/GIF/BMP header padding prepended before MPEG-TS (0x47, 188-byte stride)
 * segments by Chinese MacCMS VOD CDNs (such as ffzy / jisu / bfzy / lzi).
 * Preserves standard MPEG-TS, fMP4 (`ftyp`/`styp`/`moof`), and text playlists untouched.
 */
export function stripDisguisedTsHeader(chunk: Uint8Array): {
  stripped: Uint8Array;
  didStrip: boolean;
} {
  if (!chunk || chunk.length < 4) {
    return { stripped: chunk, didStrip: false };
  }
  // Already starts at MPEG-TS sync byte 0x47
  if (chunk[0] === 0x47 && (chunk.length < 189 || chunk[188] === 0x47)) {
    return { stripped: chunk, didStrip: false };
  }
  // Preserve `#EXTM3U` text playlists
  if (chunk[0] === 0x23 && chunk[1] === 0x45 && chunk[2] === 0x58 && chunk[3] === 0x54) {
    return { stripped: chunk, didStrip: false };
  }
  // Preserve fMP4 / MP4 ISO BMFF boxes (`ftyp`, `styp`, `moof`, `sidx`, `moov`)
  if (chunk.length >= 8) {
    const box = String.fromCharCode(chunk[4], chunk[5], chunk[6], chunk[7]);
    if (box === 'ftyp' || box === 'styp' || box === 'moof' || box === 'sidx' || box === 'moov') {
      return { stripped: chunk, didStrip: false };
    }
  }

  const maxScan = Math.min(chunk.length - 377, 65536);
  for (let i = 1; i <= maxScan; i++) {
    if (chunk[i] === 0x47 && chunk[i + 188] === 0x47 && chunk[i + 376] === 0x47) {
      return { stripped: chunk.subarray(i), didStrip: true };
    }
  }
  // Fallback for short 2-packet test segments (< 564 bytes)
  if (chunk.length >= 189 && chunk.length < 564) {
    for (let i = 1; i <= chunk.length - 189; i++) {
      if (chunk[i] === 0x47 && chunk[i + 188] === 0x47) {
        return { stripped: chunk.subarray(i), didStrip: true };
      }
    }
  }

  return { stripped: chunk, didStrip: false };
}

function readResponseSetCookies(headers: Headers): string[] {
  const anyHeaders = headers as Headers & { getSetCookie?: () => string[] };
  if (typeof anyHeaders.getSetCookie === 'function') {
    const list = anyHeaders.getSetCookie();
    if (Array.isArray(list) && list.length > 0) return list;
  }
  const single = headers.get('set-cookie');
  return single ? [single] : [];
}

export const onRequest = async (context: PagesContext): Promise<Response> => {
  const { request } = context;

  if (request.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: PROXY_CORS_HEADERS });
  }

  const reqUrl = new URL(request.url);
  if (reqUrl.searchParams.get('stats') === '1') {
    return new Response(JSON.stringify({ bps: 0, activeWorkers: 0, edge: true }), {
      status: 200,
      headers: { ...PROXY_CORS_HEADERS, 'Content-Type': 'application/json' },
    });
  }
  if (
    request.method === 'POST' &&
    reqUrl.searchParams.get('hls_plan') &&
    !reqUrl.searchParams.get('url')
  ) {
    return new Response(null, { status: 204, headers: PROXY_CORS_HEADERS });
  }

  const rawTarget = reqUrl.searchParams.get('url') || request.headers.get('X-TVBox-Target') || '';
  if (!rawTarget) {
    return new Response(JSON.stringify({ error: 'Missing target url parameter' }), {
      status: 400,
      headers: { ...PROXY_CORS_HEADERS, 'Content-Type': 'application/json' },
    });
  }

  let parsedTarget: URL;
  try {
    parsedTarget = new URL(rawTarget);
  } catch {
    return new Response(JSON.stringify({ error: 'Invalid target URL' }), {
      status: 400,
      headers: { ...PROXY_CORS_HEADERS, 'Content-Type': 'application/json' },
    });
  }

  if (parsedTarget.protocol !== 'http:' && parsedTarget.protocol !== 'https:') {
    return new Response(JSON.stringify({ error: 'Unsupported protocol' }), {
      status: 400,
      headers: { ...PROXY_CORS_HEADERS, 'Content-Type': 'application/json' },
    });
  }

  if (isBlockedSsrfHost(parsedTarget.hostname)) {
    return new Response(JSON.stringify({ error: 'Target host blocked by SSRF policy' }), {
      status: 403,
      headers: { ...PROXY_CORS_HEADERS, 'Content-Type': 'application/json' },
    });
  }

  const customUa = request.headers.get('X-TVBox-UA') || reqUrl.searchParams.get('ua');
  const customReferer = request.headers.get('X-TVBox-Referer') || reqUrl.searchParams.get('referer');
  const customOrigin = request.headers.get('X-TVBox-Origin') || reqUrl.searchParams.get('origin');
  const customCookie = request.headers.get('X-TVBox-Cookie') || reqUrl.searchParams.get('cookie');
  const extraHeadersRaw = request.headers.get('X-TVBox-Extra-Headers');
  const hostsRule = request.headers.get('X-TVBox-Hosts') || reqUrl.searchParams.get('hosts');
  const captureCookies = request.headers.get('X-TVBox-Capture-Cookies') === '1';
  const netdiskFlag = request.headers.get('X-TVBox-Netdisk') || reqUrl.searchParams.get('netdisk');
  const stripTs = reqUrl.searchParams.get('strip_ts') === '1';
  const isLive = reqUrl.searchParams.get('live') === '1';

  // Enforce Better Auth netdisk guard on Cloudflare Pages Functions (protects edge Function quota)
  const initiallyNetdisk = isNetdiskProxyRequest(rawTarget, {
    netdiskFlag,
    referer: customReferer,
    origin: customOrigin,
  });
  if (initiallyNetdisk) {
    const access = await resolveRequestNetdiskAccess(request, context.env?.DB, context.env || {});
    if (!access.canUseWebNetdisk) {
      return new Response(
        JSON.stringify({
          error: NETDISK_CLIENT_ONLY_MESSAGE,
          code: NETDISK_CLIENT_ONLY_CODE,
        }),
        {
          status: 403,
          headers: { ...PROXY_CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8' },
        }
      );
    }
  }

  let parsedExtraHeaders: Record<string, string> = {};
  if (extraHeadersRaw) {
    try {
      parsedExtraHeaders = JSON.parse(extraHeadersRaw) as Record<string, string>;
    } catch {
      parsedExtraHeaders = {};
    }
  }

  const range = request.headers.get('Range');
  const contentType = request.headers.get('Content-Type');
  const postBody = request.method === 'POST' ? await request.arrayBuffer() : undefined;

  try {
    const cookieJar = new Map<string, string>();
    mergeCookieJarFromHeaders(cookieJar, customCookie);

    let currentUrl = parsedTarget.toString();
    let currentMethod = request.method;
    let upstreamRes: Response | null = null;
    const maxHops = captureCookies ? 6 : 1;

    for (let hop = 0; hop < maxHops; hop++) {
      const { connectUrl, originalHostHeader } = applyHostsOverride(currentUrl, hostsRule);
      const upstreamHeaders = new Headers();
      upstreamHeaders.set('User-Agent', customUa || 'okhttp/3.15');
      upstreamHeaders.set('Accept', request.headers.get('Accept') || '*/*');
      upstreamHeaders.set('Accept-Language', 'zh-CN,zh;q=0.9,en;q=0.8');

      if (customReferer) upstreamHeaders.set('Referer', customReferer);
      if (customOrigin) upstreamHeaders.set('Origin', customOrigin);
      if (cookieJar.size > 0) upstreamHeaders.set('Cookie', serializeCookieJar(cookieJar));
      if (originalHostHeader) upstreamHeaders.set('Host', originalHostHeader);
      if (range && hop === 0) upstreamHeaders.set('Range', range);
      if (contentType && currentMethod === 'POST') upstreamHeaders.set('Content-Type', contentType);
      for (const [hk, hv] of Object.entries(parsedExtraHeaders)) {
        if (hk && typeof hv === 'string' && !/^(host|content-length)$/i.test(hk)) {
          upstreamHeaders.set(hk, hv);
        }
      }

      upstreamRes = await fetch(connectUrl, {
        method: currentMethod,
        headers: upstreamHeaders,
        body: currentMethod === 'POST' ? postBody : undefined,
        redirect: captureCookies ? 'manual' : 'follow',
      });

      const hopSetCookies = readResponseSetCookies(upstreamRes.headers);
      if (hopSetCookies.length > 0) {
        mergeCookieJarFromHeaders(cookieJar, null, hopSetCookies);
      }

      if (
        captureCookies &&
        [301, 302, 303, 307, 308].includes(upstreamRes.status) &&
        upstreamRes.headers.get('location')
      ) {
        const nextResolved = new URL(upstreamRes.headers.get('location')!, currentUrl);
        if (isBlockedSsrfHost(nextResolved.hostname)) break;
        currentUrl = nextResolved.toString();
        if (upstreamRes.status === 303 || (upstreamRes.status === 302 && currentMethod === 'POST')) {
          currentMethod = 'GET';
        }
        continue;
      }
      break;
    }

    if (!upstreamRes) {
      throw new Error('Empty upstream response');
    }

    // Catch open-redirect bypasses landing on a netdisk CDN/API host
    const finalResolvedUrl = upstreamRes.url || currentUrl;
    if (!initiallyNetdisk && isNetdiskProxyHost(finalResolvedUrl)) {
      const access = await resolveRequestNetdiskAccess(request, context.env?.DB, context.env || {});
      if (!access.canUseWebNetdisk) {
        try {
          await upstreamRes.body?.cancel();
        } catch {
          // ignore
        }
        return new Response(
          JSON.stringify({
            error: NETDISK_CLIENT_ONLY_MESSAGE,
            code: NETDISK_CLIENT_ONLY_CODE,
          }),
          {
            status: 403,
            headers: { ...PROXY_CORS_HEADERS, 'Content-Type': 'application/json; charset=utf-8' },
          }
        );
      }
    }

    const outHeaders = new Headers(PROXY_CORS_HEADERS);
    for (const key of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'cache-control']) {
      const val = upstreamRes.headers.get(key);
      if (val) outHeaders.set(key, val);
    }
    const cacheTtl = reqUrl.searchParams.get('cache_ttl');
    if (isLive) {
      outHeaders.set('Cache-Control', 'no-store');
    } else if (cacheTtl && upstreamRes.status === 200 && !range && !captureCookies) {
      outHeaders.set('Cache-Control', `public, max-age=${Number(cacheTtl) || 300}`);
    }
    if (cookieJar.size > 0) {
      outHeaders.set('X-TVBox-Set-Cookie', serializeCookieJar(cookieJar));
    }
    outHeaders.set('X-Final-Url', upstreamRes.url || currentUrl);
    outHeaders.set('X-Upstream-Status', String(upstreamRes.status));

    if (stripTs && upstreamRes.body && (upstreamRes.status === 200 || upstreamRes.status === 206)) {
      const reader = upstreamRes.body.getReader();
      let headBuf = new Uint8Array(0);
      while (headBuf.length < 8192) {
        const { value, done } = await reader.read();
        if (value && value.length > 0) {
          const next = new Uint8Array(headBuf.length + value.length);
          next.set(headBuf, 0);
          next.set(value, headBuf.length);
          headBuf = next;
        }
        if (done) break;
      }
      const { stripped, didStrip } = stripDisguisedTsHeader(headBuf);
      if (didStrip) {
        outHeaders.delete('content-length');
        outHeaders.set('content-type', 'video/mp2t');
      } else if (/^image\//i.test(outHeaders.get('content-type') || '') && stripped[0] === 0x47) {
        outHeaders.set('content-type', 'video/mp2t');
      }
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          if (stripped.length > 0) controller.enqueue(stripped);
        },
        async pull(controller) {
          const { value, done } = await reader.read();
          if (value && value.length > 0) controller.enqueue(value);
          if (done) controller.close();
        },
        cancel() {
          void reader.cancel();
        },
      });
      return new Response(stream, {
        status: upstreamRes.status,
        headers: outHeaders,
      });
    }

    return new Response(upstreamRes.body, {
      status: upstreamRes.status,
      headers: outHeaders,
    });
  } catch (err) {
    return new Response(
      JSON.stringify({ error: err instanceof Error ? err.message : 'Upstream fetch failed' }),
      {
        status: 502,
        headers: { ...PROXY_CORS_HEADERS, 'Content-Type': 'application/json' },
      }
    );
  }
};
