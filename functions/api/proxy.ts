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
  waitUntil?: (promise: Promise<unknown>) => void;
}

export const PROXY_CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, HEAD, POST, PUT, OPTIONS',
  'Access-Control-Allow-Headers':
    'Content-Type, Range, X-TVBox-UA, X-TVBox-Referer, X-TVBox-Origin, X-TVBox-Cookie, X-TVBox-Extra-Headers, X-TVBox-Hosts, X-TVBox-Target, X-TVBox-Capture-Cookies, X-TVBox-Netdisk',
  'Access-Control-Expose-Headers':
    'Content-Length, Content-Range, Accept-Ranges, Content-Type, ETag, X-Final-Url, X-Upstream-Status, X-TVBox-Set-Cookie, X-TVBox-Accel',
};

export function isRawIpv4Host(hostname: string): boolean {
  const h = hostname.trim().replace(/^\[|\]$/g, '');
  return /^\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(h);
}

export function findHttpHeaderBoundary(buf: Uint8Array): number {
  for (let i = 0; i <= buf.length - 4; i++) {
    if (buf[i] === 0x0d && buf[i + 1] === 0x0a && buf[i + 2] === 0x0d && buf[i + 3] === 0x0a) {
      return i;
    }
  }
  return -1;
}

export function parseRawHttpResponseHead(headBytes: Uint8Array): {
  status: number;
  headers: Headers;
} {
  const text = new TextDecoder('latin1').decode(headBytes);
  const lines = text.split('\r\n');
  const statusLine = lines[0] || '';
  const m = statusLine.match(/^HTTP\/\d\.\d\s+(\d{3})/i);
  const status = m ? Number(m[1]) : 502;
  const headers = new Headers();
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim();
    const val = line.slice(colon + 1).trim();
    if (key) headers.append(key, val);
  }
  return { status, headers };
}

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  if (a.length === 0) return b;
  if (b.length === 0) return a;
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

export function createChunkedDecodedStream(
  initialBody: Uint8Array,
  reader: ReadableStreamDefaultReader<Uint8Array>,
  onClose?: () => void
): ReadableStream<Uint8Array> {
  let buf = initialBody;
  let state: 'size' | 'data' | 'crlf' | 'done' = 'size';
  let remaining = 0;

  const findCrlf = (arr: Uint8Array): number => {
    for (let i = 0; i < arr.length - 1; i++) {
      if (arr[i] === 0x0d && arr[i + 1] === 0x0a) return i;
    }
    return -1;
  };

  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      while (state !== 'done') {
        if (state === 'size') {
          const idx = findCrlf(buf);
          if (idx >= 0) {
            const line = new TextDecoder('latin1').decode(buf.subarray(0, idx)).trim();
            const sizeHex = line.split(';')[0].trim();
            const parsed = parseInt(sizeHex, 16);
            buf = buf.subarray(idx + 2);
            if (!Number.isFinite(parsed) || parsed <= 0) {
              state = 'done';
              controller.close();
              onClose?.();
              return;
            }
            remaining = parsed;
            state = 'data';
            continue;
          }
        } else if (state === 'data') {
          if (buf.length > 0) {
            const take = Math.min(buf.length, remaining);
            controller.enqueue(buf.slice(0, take));
            buf = buf.subarray(take);
            remaining -= take;
            if (remaining === 0) {
              state = 'crlf';
            }
            return;
          }
        } else if (state === 'crlf') {
          if (buf.length >= 2) {
            buf = buf.subarray(2);
            state = 'size';
            continue;
          }
        }

        const { value, done } = await reader.read();
        if (value && value.length > 0) {
          buf = concatBytes(buf, value);
        }
        if (done) {
          state = 'done';
          controller.close();
          onClose?.();
          return;
        }
      }
    },
    cancel() {
      state = 'done';
      void reader.cancel().catch(() => {});
      onClose?.();
    },
  });
}

/**
 * Cloudflare Workers `fetch()` forbids connecting to raw IPv4 addresses (`error code: 1003`).
 * Many IPTV live playlists (e.g. `101.35.240.114:88/live.php`, Wangsu CDN child IP streams)
 * use public IPv4 endpoints directly. This helper relays public IPv4 HTTP/1.1 requests over
 * `cloudflare:sockets` (`connect()`), preserving full streaming & multi-hop redirects.
 */
async function fetchViaCloudflareSocket(
  targetUrl: string,
  method: string,
  headers: Headers,
  body?: ArrayBuffer
): Promise<Response | null> {
  let connectFn: typeof import('cloudflare:sockets').connect | null = null;
  try {
    const modSpec = 'cloudflare:sockets';
    const mod = (await import(/* @vite-ignore */ modSpec)) as typeof import('cloudflare:sockets');
    connectFn = mod.connect;
  } catch {
    return null;
  }
  if (typeof connectFn !== 'function') return null;

  const parsed = new URL(targetUrl);
  const isHttps = parsed.protocol === 'https:';
  const port = parsed.port ? Number(parsed.port) : isHttps ? 443 : 80;
  const socket = connectFn(
    { hostname: parsed.hostname, port },
    isHttps ? { secureTransport: 'on' } : undefined
  );

  const closeSocket = () => {
    try {
      void socket.close();
    } catch {
      // ignore
    }
  };

  try {
    const reqPath = `${parsed.pathname || '/'}${parsed.search || ''}`;
    const headerLines: string[] = [`${method} ${reqPath} HTTP/1.1`];
    const hasHost = headers.has('host');
    if (!hasHost) {
      headerLines.push(`Host: ${parsed.host}`);
    }
    headers.forEach((value, key) => {
      const lower = key.toLowerCase();
      if (lower === 'connection' || lower === 'accept-encoding' || lower === 'content-length') {
        return;
      }
      headerLines.push(`${key}: ${value}`);
    });
    headerLines.push('Accept-Encoding: identity');
    headerLines.push('Connection: close');
    const hasRequestBody = Boolean(body && body.byteLength > 0 && (method === 'POST' || method === 'PUT'));
    if (hasRequestBody && body) {
      headerLines.push(`Content-Length: ${body.byteLength}`);
    }
    headerLines.push('', '');

    const writer = socket.writable.getWriter();
    await writer.write(new TextEncoder().encode(headerLines.join('\r\n')));
    if (hasRequestBody && body) {
      await writer.write(new Uint8Array(body));
    }
    writer.releaseLock();

    const reader = socket.readable.getReader();
    let headBuf: Uint8Array = new Uint8Array(0);
    let boundary = -1;
    while (boundary < 0) {
      const { value, done } = await reader.read();
      if (value && value.length > 0) {
        headBuf = concatBytes(headBuf, value);
        boundary = findHttpHeaderBoundary(headBuf);
        if (headBuf.length > 65536 && boundary < 0) {
          throw new Error('Upstream raw-IP HTTP header too large');
        }
      }
      if (done) break;
    }

    if (boundary < 0) {
      closeSocket();
      throw new Error('Incomplete HTTP response from raw-IP upstream');
    }

    const { status, headers: resHeaders } = parseRawHttpResponseHead(headBuf.subarray(0, boundary));
    const initialBody = headBuf.subarray(boundary + 4);
    const isRedirect = [301, 302, 303, 307, 308].includes(status) && resHeaders.has('location');
    const isHeadOrEmpty = method === 'HEAD' || status === 204 || status === 304 || isRedirect;

    if (isHeadOrEmpty) {
      void reader.cancel().catch(() => {});
      closeSocket();
      return new Response(null, { status, headers: resHeaders });
    }

    const transferEnc = (resHeaders.get('transfer-encoding') || '').toLowerCase();
    const responseHeaders = new Headers(resHeaders);
    responseHeaders.delete('transfer-encoding');
    responseHeaders.delete('connection');

    const bodyStream = transferEnc.includes('chunked')
      ? createChunkedDecodedStream(initialBody, reader, closeSocket)
      : new ReadableStream<Uint8Array>({
          start(controller) {
            if (initialBody.length > 0) controller.enqueue(initialBody);
          },
          async pull(controller) {
            const { value, done } = await reader.read();
            if (value && value.length > 0) {
              controller.enqueue(value);
            }
            if (done) {
              controller.close();
              closeSocket();
            }
          },
          cancel() {
            void reader.cancel().catch(() => {});
            closeSocket();
          },
        });

    return new Response(bodyStream, { status, headers: responseHeaders });
  } catch (err) {
    closeSocket();
    throw err;
  }
}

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
export function rewriteProxiedM3u8Manifest(
  playlistText: string,
  baseUrl: string,
  proxyOrigin: string,
  opts: {
    ua?: string;
    referer?: string;
    origin?: string;
    cookie?: string;
    hosts?: string;
    cloud?: boolean;
    netdisk?: string;
  } = {}
): string {
  const isMaster = playlistText.includes('#EXT-X-STREAM-INF');
  const buildProxyLink = (rawUri: string, isTagUri: boolean, isPlaylistHint: boolean): string => {
    const clean = rawUri.trim();
    if (!clean || clean.startsWith('data:') || clean.startsWith('blob:')) return clean;
    let absUrl = clean;
    try {
      absUrl = new URL(clean, baseUrl).toString();
    } catch {
      return clean;
    }
    const isChildPlaylist = isPlaylistHint || /\.m3u8(?:\?|#|$)/i.test(absUrl);
    const isSubtitleSeg = /\.(?:vtt|webvtt|srt|ass|ssa)(?:\?|#|$)/i.test(absUrl);
    const params = new URLSearchParams();
    params.set('url', absUrl);
    if (opts.ua) params.set('ua', opts.ua);
    if (opts.referer) params.set('referer', opts.referer);
    if (opts.origin) params.set('origin', opts.origin);
    if (opts.cookie) params.set('cookie', opts.cookie);
    if (opts.hosts) params.set('hosts', opts.hosts);
    if (opts.cloud) params.set('cloud', '1');
    if (opts.netdisk) params.set('netdisk', opts.netdisk);
    if (isChildPlaylist) {
      params.set('rewrite_m3u8', '1');
    } else if (!isTagUri) {
      params.set('media', '1');
      if (!isSubtitleSeg) {
        params.set('strip_ts', '1');
      }
    }
    const prefix = proxyOrigin ? `${proxyOrigin.replace(/\/$/, '')}/api/proxy` : '/api/proxy';
    return `${prefix}?${params.toString()}`;
  };

  return playlistText
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith('#')) {
        if (!trimmed.includes('URI="')) return line;
        const isMediaTag = trimmed.startsWith('#EXT-X-MEDIA:');
        return line.replace(/URI="([^"]+)"/g, (_m, uriVal: string) => {
          return `URI="${buildProxyLink(uriVal, true, isMediaTag)}"`;
        });
      }
      return buildProxyLink(trimmed, false, isMaster);
    })
    .join('\n');
}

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
  const rewriteM3u8 = reqUrl.searchParams.get('rewrite_m3u8') === '1';
  const isLive = reqUrl.searchParams.get('live') === '1';
  const isMedia = reqUrl.searchParams.get('media') === '1';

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
  const isBodyMethod = (m: string) => m === 'POST' || m === 'PUT';
  const requestBody = isBodyMethod(request.method) ? await request.arrayBuffer() : undefined;

  // Serve immutable VOD HLS segments directly from Cloudflare's local PoP cache when available,
  // avoiding a repeated cross-Pacific round trip to Chinese origin CDNs.
  const canUseEdgeMediaCache =
    request.method === 'GET' &&
    isMedia &&
    !isLive &&
    !initiallyNetdisk &&
    !customCookie &&
    !captureCookies &&
    !range &&
    !extraHeadersRaw &&
    /\.(?:ts|m4s|aac|png|jpg|jpeg|bmp|gif)(?:\?|$)/i.test(parsedTarget.pathname);

  let edgeCache: Cache | null = null;
  let edgeCacheKey: Request | null = null;
  if (canUseEdgeMediaCache) {
    try {
      const cfCaches = (globalThis as unknown as { caches?: { default?: Cache } }).caches;
      if (cfCaches?.default) {
        edgeCache = cfCaches.default;
        edgeCacheKey = new Request(reqUrl.toString(), { method: 'GET' });
        const cached = await edgeCache.match(edgeCacheKey);
        if (cached) {
          return cached;
        }
      }
    } catch {
      edgeCache = null;
      edgeCacheKey = null;
    }
  }

  try {
    const cookieJar = new Map<string, string>();
    mergeCookieJarFromHeaders(cookieJar, customCookie);

    let currentUrl = parsedTarget.toString();
    let currentMethod = request.method;
    let upstreamRes: Response | null = null;
    const maxHops = 6;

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
      if (range && (currentMethod === 'GET' || currentMethod === 'HEAD')) {
        upstreamHeaders.set('Range', range);
      }
      if (contentType && isBodyMethod(currentMethod)) upstreamHeaders.set('Content-Type', contentType);
      for (const [hk, hv] of Object.entries(parsedExtraHeaders)) {
        if (hk && typeof hv === 'string' && !/^(host|content-length)$/i.test(hk)) {
          upstreamHeaders.set(hk, hv);
        }
      }

      const connectParsed = new URL(connectUrl);
      const useRawIpSocket =
        isRawIpv4Host(connectParsed.hostname) && !isBlockedSsrfHost(connectParsed.hostname);

      if (useRawIpSocket) {
        const sockRes = await fetchViaCloudflareSocket(
          connectUrl,
          currentMethod,
          upstreamHeaders,
          isBodyMethod(currentMethod) ? requestBody : undefined
        );
        if (sockRes) {
          upstreamRes = sockRes;
        } else {
          upstreamRes = await fetch(connectUrl, {
            method: currentMethod,
            headers: upstreamHeaders,
            body: isBodyMethod(currentMethod) ? requestBody : undefined,
            redirect: 'manual',
          });
        }
      } else {
        upstreamRes = await fetch(connectUrl, {
          method: currentMethod,
          headers: upstreamHeaders,
          body: isBodyMethod(currentMethod) ? requestBody : undefined,
          redirect: 'manual',
        });
      }

      const hopSetCookies = readResponseSetCookies(upstreamRes.headers);
      if (hopSetCookies.length > 0) {
        mergeCookieJarFromHeaders(cookieJar, null, hopSetCookies);
      }

      if (
        hop + 1 < maxHops &&
        [301, 302, 303, 307, 308].includes(upstreamRes.status) &&
        upstreamRes.headers.get('location')
      ) {
        let nextResolved: URL;
        try {
          nextResolved = new URL(upstreamRes.headers.get('location')!, currentUrl);
        } catch {
          break;
        }
        if (nextResolved.protocol !== 'http:' && nextResolved.protocol !== 'https:') {
          break;
        }
        try {
          void upstreamRes.body?.cancel();
        } catch {
          // ignore
        }
        if (isBlockedSsrfHost(nextResolved.hostname)) {
          return new Response(
            JSON.stringify({ error: 'Redirect target blocked by SSRF policy' }),
            {
              status: 403,
              headers: { ...PROXY_CORS_HEADERS, 'Content-Type': 'application/json' },
            }
          );
        }
        if (!initiallyNetdisk && isNetdiskProxyHost(nextResolved.toString())) {
          const access = await resolveRequestNetdiskAccess(
            request,
            context.env?.DB,
            context.env || {}
          );
          if (!access.canUseWebNetdisk) {
            return new Response(
              JSON.stringify({
                error: NETDISK_CLIENT_ONLY_MESSAGE,
                code: NETDISK_CLIENT_ONLY_CODE,
              }),
              {
                status: 403,
                headers: {
                  ...PROXY_CORS_HEADERS,
                  'Content-Type': 'application/json; charset=utf-8',
                },
              }
            );
          }
        }
        currentUrl = nextResolved.toString();
        if (
          upstreamRes.status === 303 ||
          ((upstreamRes.status === 301 || upstreamRes.status === 302) && currentMethod === 'POST')
        ) {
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
    const finalResolvedUrl = currentUrl;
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
    for (const key of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'cache-control', 'etag']) {
      const val = upstreamRes.headers.get(key);
      if (val) outHeaders.set(key, val);
    }
    const cacheTtl = reqUrl.searchParams.get('cache_ttl');
    const upstreamCacheControl = (upstreamRes.headers.get('cache-control') || '').toLowerCase();
    const isImmutableVodMedia =
      isMedia &&
      !isLive &&
      !initiallyNetdisk &&
      !isNetdiskProxyHost(finalResolvedUrl) &&
      !captureCookies &&
      !range &&
      (upstreamRes.status === 200 || upstreamRes.status === 206);

    if (isLive) {
      outHeaders.set('Cache-Control', 'no-store');
    } else if (cacheTtl && upstreamRes.status === 200 && !range && !captureCookies) {
      outHeaders.set('Cache-Control', `public, max-age=${Number(cacheTtl) || 300}`);
    } else if (
      isImmutableVodMedia &&
      !upstreamCacheControl.includes('no-store') &&
      !upstreamCacheControl.includes('private')
    ) {
      // Allow browser & edge caching so seek-back / rewatch hits local cache (0 CF calls)
      outHeaders.set('Cache-Control', 'public, max-age=1800, immutable');
    }
    if (cookieJar.size > 0) {
      outHeaders.set('X-TVBox-Set-Cookie', serializeCookieJar(cookieJar));
    }
    outHeaders.set('X-Final-Url', finalResolvedUrl);
    outHeaders.set('X-Upstream-Status', String(upstreamRes.status));

    const contentLengthNum = Number(upstreamRes.headers.get('content-length') || '0');
    const shouldPopulateEdgeCache = Boolean(
      edgeCache &&
        edgeCacheKey &&
        isImmutableVodMedia &&
        upstreamRes.status === 200 &&
        (!Number.isFinite(contentLengthNum) || contentLengthNum <= 8 * 1024 * 1024)
    );

    const finalizeResponse = (res: Response): Response => {
      if (shouldPopulateEdgeCache && edgeCache && edgeCacheKey) {
        try {
          const putPromise = edgeCache.put(edgeCacheKey, res.clone());
          if (typeof context.waitUntil === 'function') {
            context.waitUntil(putPromise);
          } else {
            void putPromise.catch(() => {});
          }
        } catch {
          // ignore edge cache errors
        }
      }
      return res;
    };

    if (rewriteM3u8 && upstreamRes.status === 200) {
      const playlistText = await upstreamRes.text();
      if (playlistText.trimStart().startsWith('#EXTM3U')) {
        const rewritten = rewriteProxiedM3u8Manifest(playlistText, finalResolvedUrl, reqUrl.origin, {
          ua: customUa || undefined,
          referer: customReferer || undefined,
          origin: customOrigin || undefined,
          cookie: cookieJar.size > 0 ? serializeCookieJar(cookieJar) : customCookie || undefined,
          hosts: hostsRule || undefined,
          cloud: reqUrl.searchParams.get('cloud') === '1',
          netdisk: netdiskFlag || undefined,
        });
        outHeaders.delete('content-length');
        outHeaders.set('content-type', 'application/vnd.apple.mpegurl; charset=utf-8');
        return finalizeResponse(
          new Response(rewritten, {
            status: 200,
            headers: outHeaders,
          })
        );
      }
      outHeaders.delete('content-length');
      return finalizeResponse(
        new Response(playlistText, {
          status: 200,
          headers: outHeaders,
        })
      );
    }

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
        // Fast-path: break on the very first packet when payload is already clean MPEG-TS,
        // #EXTM3U, or fMP4/MP4 instead of waiting to accumulate 8 KiB!
        if (
          (headBuf.length >= 189 && headBuf[0] === 0x47 && headBuf[188] === 0x47) ||
          (headBuf.length >= 4 &&
            headBuf[0] === 0x23 &&
            headBuf[1] === 0x45 &&
            headBuf[2] === 0x58 &&
            headBuf[3] === 0x54)
        ) {
          break;
        }
        if (headBuf.length >= 8) {
          const box = String.fromCharCode(headBuf[4], headBuf[5], headBuf[6], headBuf[7]);
          if (box === 'ftyp' || box === 'styp' || box === 'moof' || box === 'sidx' || box === 'moov') {
            break;
          }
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
      return finalizeResponse(
        new Response(stream, {
          status: upstreamRes.status,
          headers: outHeaders,
        })
      );
    }

    return finalizeResponse(
      new Response(upstreamRes.body, {
        status: upstreamRes.status,
        headers: outHeaders,
      })
    );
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
