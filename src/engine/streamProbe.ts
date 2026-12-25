import { isTauriRuntime, proxyFetch } from '../transport/proxyClient';
import type { VodEpisode, VodPlayLine } from '../types/tvbox';
import { recordSiteStreamProbeFeedback } from './siteHealth';

export const STREAM_PROBE_BYTES = 131_072; // 128 KB (Range: bytes=0-131071)
export const STREAM_PROBE_RANGE_HEADER = 'bytes=0-131071';
export const STREAM_PROBE_TIMEOUT_MS = 2500;
export const STREAM_PROBE_CACHE_TTL_MS = 3 * 60 * 1000;

export type LineProbeState = 'idle' | 'probing' | 'alive' | 'dead' | 'skipped';

export interface StreamProbeResult {
  state: LineProbeState;
  alive: boolean;
  bytesRead: number;
  ttfbMs: number;
  elapsedMs: number;
  speedBps: number;
  speedKbps: number;
  speedLabel: string;
  viaDirectFetch: boolean;
  probedUrl: string;
  errorReason?: string;
  updatedAt: number;
}

const probeMemoryCache = new Map<string, StreamProbeResult>();

export function clearStreamProbeCache(): void {
  probeMemoryCache.clear();
}

export function getCachedStreamProbe(rawUrl: string | undefined): StreamProbeResult | undefined {
  if (!rawUrl) return undefined;
  return probeMemoryCache.get(rawUrl.trim());
}

export function formatProbeSpeedLabel(speedKbps: number, alive: boolean): string {
  if (!alive || !Number.isFinite(speedKbps) || speedKbps <= 0) {
    return '不可用';
  }
  if (speedKbps >= 1024) {
    const mb = speedKbps / 1024;
    return `⚡ ${mb >= 10 ? mb.toFixed(1) : mb.toFixed(1)} MB/s`;
  }
  return `${Math.max(1, Math.round(speedKbps))} KB/s`;
}

export function isHttpPlayableCandidateUrl(rawUrl: string): boolean {
  const clean = String(rawUrl || '').trim().toLowerCase();
  return clean.startsWith('https://') || clean.startsWith('http://');
}

function canAttemptDirectBrowserFetch(targetUrl: string): boolean {
  const trimmed = targetUrl.trim();
  if (trimmed.startsWith('https://')) return true;
  if (trimmed.startsWith('http://')) {
    // Only allow direct HTTP fetch when the page itself is not on HTTPS (otherwise Mixed Content blocks it)
    if (typeof window !== 'undefined' && window.location?.protocol === 'https:') {
      return false;
    }
    return !isTauriRuntime();
  }
  return false;
}

/**
 * Extracts either a child media playlist URL (from a master HLS playlist)
 * or the first genuine media segment URL (`.ts`, `.m4s`, fMP4 `#EXT-X-MAP`, etc.) from an M3U8 manifest.
 */
export function parseHlsProbeTarget(
  manifestText: string,
  baseUrl: string
): { kind: 'variant' | 'segment'; url: string } | null {
  const text = String(manifestText || '');
  if (!text.includes('#EXTM3U')) return null;

  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  // 1. Check if Master Playlist (#EXT-X-STREAM-INF)
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith('#EXT-X-STREAM-INF')) {
      for (let j = i + 1; j < lines.length; j++) {
        const candidate = lines[j];
        if (candidate.startsWith('#')) continue;
        try {
          return { kind: 'variant', url: new URL(candidate, baseUrl).toString() };
        } catch {
          break;
        }
      }
    }
  }

  // 2. Media Playlist: look for the first non-comment media segment URI
  let initMapFallback: string | null = null;
  for (const line of lines) {
    if (line.startsWith('#')) {
      if (!initMapFallback && line.startsWith('#EXT-X-MAP:')) {
        const m = line.match(/URI="([^"]+)"/i);
        if (m?.[1]) {
          try {
            initMapFallback = new URL(m[1].trim(), baseUrl).toString();
          } catch {
            // ignore
          }
        }
      }
      continue;
    }
    try {
      return { kind: 'segment', url: new URL(line, baseUrl).toString() };
    } catch {
      continue;
    }
  }

  if (initMapFallback) {
    return { kind: 'segment', url: initMapFallback };
  }
  return null;
}

function extractEmbeddedVideoFromHtml(bodyText: string, baseUrl: string): string | null {
  if (!bodyText || bodyText.includes('#EXTM3U')) return null;
  const unescaped = bodyText.replace(/\\\//g, '/');
  const absMatch = unescaped.match(
    /https?:\/\/[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]+\.(?:m3u8|mp4)(?:\?[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]*)?/i
  );
  if (absMatch?.[0]) return absMatch[0];

  const varMatch = unescaped.match(
    /(?:var\s+(?:main|url|vid|playurl)|"url"|'url')\s*[:=]\s*["']([^"']+\.(?:m3u8|mp4)[^"']*)["']/i
  );
  if (varMatch?.[1]) {
    try {
      return new URL(varMatch[1].trim(), baseUrl).toString();
    } catch {
      return null;
    }
  }
  return null;
}

function looksLikeM3u8Url(url: string, contentType = ''): boolean {
  const ct = contentType.toLowerCase();
  if (ct.includes('mpegurl') || ct.includes('m3u')) return true;
  return /\.m3u8?(?:$|\?|#)/i.test(url);
}

function createDeadlineController(
  deadlineMs: number,
  outerSignal?: AbortSignal
): { controller: AbortController; cleanup: () => void } {
  const controller = new AbortController();
  const remaining = Math.max(50, deadlineMs - Date.now());
  const timer = setTimeout(() => controller.abort(new DOMException('ProbeTimeout', 'TimeoutError')), remaining);
  const onOuterAbort = () => controller.abort(outerSignal?.reason);
  if (outerSignal) {
    if (outerSignal.aborted) {
      clearTimeout(timer);
      controller.abort(outerSignal.reason);
    } else {
      outerSignal.addEventListener('abort', onOuterAbort, { once: true });
    }
  }
  return {
    controller,
    cleanup: () => {
      clearTimeout(timer);
      outerSignal?.removeEventListener('abort', onOuterAbort);
    },
  };
}

async function fetchManifestDirectThenProxy(
  targetUrl: string,
  deadlineMs: number,
  headers?: Record<string, string>,
  outerSignal?: AbortSignal
): Promise<{ text: string; finalUrl: string; contentType: string; viaDirect: boolean; status: number } | null> {
  // 1. Zero-CF-quota browser direct fetch for HTTPS targets (when no custom cookie/referer forces proxy)
  const hasCustomRestrictedHeaders = Boolean(
    headers &&
      Object.keys(headers).some((k) =>
        ['referer', 'origin', 'cookie', 'user-agent'].includes(k.toLowerCase())
      )
  );

  if (canAttemptDirectBrowserFetch(targetUrl) && !hasCustomRestrictedHeaders) {
    const { controller, cleanup } = createDeadlineController(deadlineMs, outerSignal);
    try {
      const res = await fetch(targetUrl, {
        method: 'GET',
        mode: 'cors',
        credentials: 'omit',
        signal: controller.signal,
      });
      if (res.ok) {
        const contentType = res.headers.get('Content-Type') || '';
        const text = await res.text();
        cleanup();
        return {
          text,
          finalUrl: res.url || targetUrl,
          contentType,
          viaDirect: true,
          status: res.status,
        };
      }
      if (res.status === 404 || res.status === 410) {
        cleanup();
        return { text: '', finalUrl: targetUrl, contentType: '', viaDirect: true, status: res.status };
      }
    } catch {
      // CORS or network error -> fall back to /api/proxy below
    } finally {
      cleanup();
    }
  }

  if (Date.now() >= deadlineMs - 60 || outerSignal?.aborted) return null;

  // 2. Fallback to /api/proxy
  const { controller, cleanup } = createDeadlineController(deadlineMs, outerSignal);
  try {
    let originRef: string | undefined;
    try {
      originRef = `${new URL(targetUrl).origin}/`;
    } catch {
      originRef = undefined;
    }
    const res = await proxyFetch(targetUrl, {
      ua: headers?.['User-Agent'] || headers?.['user-agent'],
      referer: headers?.['Referer'] || headers?.['referer'] || originRef,
      origin: headers?.['Origin'] || headers?.['origin'],
      cookie: headers?.['Cookie'] || headers?.['cookie'],
      signal: controller.signal,
    });
    if (!res.ok) {
      return { text: '', finalUrl: targetUrl, contentType: '', viaDirect: false, status: res.status };
    }
    const contentType = res.headers.get('Content-Type') || '';
    const finalUrl = res.headers.get('X-Final-Url') || targetUrl;
    const text = await res.text();
    return {
      text,
      finalUrl,
      contentType,
      viaDirect: false,
      status: res.status,
    };
  } catch {
    return null;
  } finally {
    cleanup();
  }
}

async function readUpTo128KbAndAbort(
  res: Response,
  controller: AbortController,
  maxBytes = STREAM_PROBE_BYTES
): Promise<{ bytesRead: number; firstFourBytes: Uint8Array }> {
  const firstFour = new Uint8Array(4);
  let firstFourFilled = 0;

  if (res.body && typeof res.body.getReader === 'function') {
    const reader = res.body.getReader();
    let total = 0;
    try {
      while (total < maxBytes) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          for (let i = 0; i < value.byteLength && firstFourFilled < 4; i++) {
            firstFour[firstFourFilled++] = value[i];
          }
          total += value.byteLength;
          if (total >= maxBytes) {
            break;
          }
        }
      }
    } catch {
      // If we already read bytes before abort/timeout, keep partial count
    } finally {
      try {
        controller.abort();
      } catch {
        // ignore
      }
      try {
        await reader.cancel();
      } catch {
        // ignore
      }
    }
    return { bytesRead: Math.min(total, maxBytes), firstFourBytes: firstFour };
  }

  const buf = new Uint8Array(await res.arrayBuffer());
  controller.abort();
  const len = Math.min(buf.byteLength, maxBytes);
  for (let i = 0; i < len && i < 4; i++) {
    firstFour[i] = buf[i];
  }
  return { bytesRead: len, firstFourBytes: firstFour };
}

function isHtmlErrorPayload(contentType: string, firstFour: Uint8Array): boolean {
  const ct = contentType.toLowerCase();
  if (ct.includes('text/html')) return true;
  // '<htm' or '<!DO' (ASCII 0x3c '<')
  if (firstFour[0] === 0x3c && (firstFour[1] === 0x21 || firstFour[1] === 0x68 || firstFour[1] === 0x48)) {
    return true;
  }
  return false;
}

async function probeBinaryChunk128Kb(
  mediaUrl: string,
  deadlineMs: number,
  preferDirect: boolean,
  headers?: Record<string, string>,
  outerSignal?: AbortSignal
): Promise<{
  alive: boolean;
  bytesRead: number;
  ttfbMs: number;
  transferMs: number;
  viaDirect: boolean;
  errorReason?: string;
}> {
  const tryOnce = async (
    direct: boolean,
    withRangeHeader: boolean
  ): Promise<{
    ok: boolean;
    hardHttpDead?: boolean;
    bytesRead: number;
    ttfbMs: number;
    transferMs: number;
    viaDirect: boolean;
    errorReason?: string;
  }> => {
    if (Date.now() >= deadlineMs - 40 || outerSignal?.aborted) {
      return { ok: false, bytesRead: 0, ttfbMs: 0, transferMs: 0, viaDirect: direct, errorReason: 'timeout' };
    }
    const { controller, cleanup } = createDeadlineController(deadlineMs, outerSignal);
    const reqStart = performance.now();
    try {
      let res: Response;
      if (direct) {
        const reqHeaders: Record<string, string> = {};
        if (withRangeHeader) {
          reqHeaders['Range'] = STREAM_PROBE_RANGE_HEADER;
        }
        res = await fetch(mediaUrl, {
          method: 'GET',
          mode: 'cors',
          credentials: 'omit',
          headers: reqHeaders,
          signal: controller.signal,
        });
      } else {
        let originRef: string | undefined;
        try {
          originRef = `${new URL(mediaUrl).origin}/`;
        } catch {
          originRef = undefined;
        }
        res = await proxyFetch(mediaUrl, {
          ua: headers?.['User-Agent'] || headers?.['user-agent'],
          referer: headers?.['Referer'] || headers?.['referer'] || originRef,
          origin: headers?.['Origin'] || headers?.['origin'],
          cookie: headers?.['Cookie'] || headers?.['cookie'],
          range: STREAM_PROBE_RANGE_HEADER,
          isMediaStream: true,
          signal: controller.signal,
        });
      }

      const headerArrived = performance.now();
      const ttfbMs = Math.max(1, Math.round(headerArrived - reqStart));

      if (!res.ok && res.status !== 206) {
        const hardDead = res.status === 404 || res.status === 410;
        return {
          ok: false,
          hardHttpDead: hardDead,
          bytesRead: 0,
          ttfbMs,
          transferMs: ttfbMs,
          viaDirect: direct,
          errorReason: `http_${res.status}`,
        };
      }

      const contentType = res.headers.get('Content-Type') || '';
      const { bytesRead, firstFourBytes } = await readUpTo128KbAndAbort(
        res,
        controller,
        STREAM_PROBE_BYTES
      );
      const finishedAt = performance.now();
      // Measure throughput across actual payload transfer window (with small floor to avoid unreal spikes on cached mock buffers)
      const bodyDurationMs = finishedAt - headerArrived;
      const totalDurationMs = finishedAt - reqStart;
      const effectiveTransferMs = Math.max(18, bodyDurationMs >= 8 ? bodyDurationMs : totalDurationMs * 0.65);

      if (bytesRead <= 0 || isHtmlErrorPayload(contentType, firstFourBytes)) {
        return {
          ok: false,
          bytesRead: 0,
          ttfbMs,
          transferMs: Math.round(totalDurationMs),
          viaDirect: direct,
          errorReason: bytesRead <= 0 ? 'zero_bytes' : 'html_disguised',
        };
      }

      return {
        ok: true,
        bytesRead,
        ttfbMs,
        transferMs: effectiveTransferMs,
        viaDirect: direct,
      };
    } catch (err) {
      return {
        ok: false,
        bytesRead: 0,
        ttfbMs: Math.round(performance.now() - reqStart),
        transferMs: Math.round(performance.now() - reqStart),
        viaDirect: direct,
        errorReason: err instanceof Error ? err.message : 'network_error',
      };
    } finally {
      cleanup();
    }
  };

  if (preferDirect && canAttemptDirectBrowserFetch(mediaUrl)) {
    // Try direct HTTPS with Range: bytes=0-131071 first
    const directRange = await tryOnce(true, true);
    if (directRange.ok) {
      return {
        alive: true,
        bytesRead: directRange.bytesRead,
        ttfbMs: directRange.ttfbMs,
        transferMs: directRange.transferMs,
        viaDirect: true,
      };
    }
    if (directRange.hardHttpDead) {
      return {
        alive: false,
        bytesRead: 0,
        ttfbMs: directRange.ttfbMs,
        transferMs: directRange.transferMs,
        viaDirect: true,
        errorReason: directRange.errorReason,
      };
    }
    // Some CORS CDNs allow simple GET without preflight `Range` header; abort() still cuts stream immediately at 128KB!
    if (Date.now() < deadlineMs - 450 && !outerSignal?.aborted) {
      const directSimple = await tryOnce(true, false);
      if (directSimple.ok) {
        return {
          alive: true,
          bytesRead: directSimple.bytesRead,
          ttfbMs: directSimple.ttfbMs,
          transferMs: directSimple.transferMs,
          viaDirect: true,
        };
      }
      if (directSimple.hardHttpDead) {
        return {
          alive: false,
          bytesRead: 0,
          ttfbMs: directSimple.ttfbMs,
          transferMs: directSimple.transferMs,
          viaDirect: true,
          errorReason: directSimple.errorReason,
        };
      }
    }
  }

  // Fallback to /api/proxy with Range: bytes=0-131071
  const proxied = await tryOnce(false, true);
  return {
    alive: proxied.ok,
    bytesRead: proxied.bytesRead,
    ttfbMs: proxied.ttfbMs,
    transferMs: proxied.transferMs,
    viaDirect: false,
    errorReason: proxied.errorReason,
  };
}

/**
 * Probes a single stream URL within a strict 2.5s budget:
 * - HTTPS direct `fetch` first (0 Cloudflare Worker quota), falling back to `/api/proxy` on CORS / mixed content
 * - Resolves M3U8 master -> media playlist -> 1st real `.ts` / `.m4s` segment
 * - Reads at most 128KB (`Range: bytes=0-131071`), immediately aborts, and computes throughput speed.
 */
export async function probeStreamUrl(
  rawUrl: string,
  options: {
    siteKey?: string;
    headers?: Record<string, string>;
    timeoutMs?: number;
    signal?: AbortSignal;
    bypassCache?: boolean;
  } = {}
): Promise<StreamProbeResult> {
  const cleanUrl = String(rawUrl || '').trim();
  const now = Date.now();

  if (!isHttpPlayableCandidateUrl(cleanUrl)) {
    return {
      state: 'skipped',
      alive: true,
      bytesRead: 0,
      ttfbMs: 0,
      elapsedMs: 0,
      speedBps: 0,
      speedKbps: 0,
      speedLabel: '',
      viaDirectFetch: false,
      probedUrl: cleanUrl,
      updatedAt: now,
    };
  }

  if (!options.bypassCache) {
    const cached = probeMemoryCache.get(cleanUrl);
    if (cached && now - cached.updatedAt < STREAM_PROBE_CACHE_TTL_MS) {
      return cached;
    }
  }

  const timeoutMs = options.timeoutMs ?? STREAM_PROBE_TIMEOUT_MS;
  const deadlineMs = Date.now() + timeoutMs;
  const overallStart = performance.now();

  let targetBinaryUrl = cleanUrl;
  let preferDirect = canAttemptDirectBrowserFetch(cleanUrl);

  // Determine whether URL is M3U8 (or potentially HTML wrapper without direct binary extension)
  const isDirectVideoExt = /\.(?:mp4|mkv|flv|webm|ts|m4s)(?:$|\?|#)/i.test(cleanUrl);
  if (!isDirectVideoExt || looksLikeM3u8Url(cleanUrl)) {
    let currentManifestUrl = cleanUrl;
    for (let depth = 0; depth < 3; depth++) {
      const mf = await fetchManifestDirectThenProxy(
        currentManifestUrl,
        deadlineMs,
        options.headers,
        options.signal
      );
      if (!mf || mf.status >= 400 || !mf.text) {
        const deadRes: StreamProbeResult = {
          state: 'dead',
          alive: false,
          bytesRead: 0,
          ttfbMs: Math.round(performance.now() - overallStart),
          elapsedMs: Math.round(performance.now() - overallStart),
          speedBps: 0,
          speedKbps: 0,
          speedLabel: '不可用',
          viaDirectFetch: Boolean(mf?.viaDirect),
          probedUrl: currentManifestUrl,
          errorReason: mf ? `http_${mf.status}` : 'manifest_unreachable',
          updatedAt: Date.now(),
        };
        probeMemoryCache.set(cleanUrl, deadRes);
        if (options.siteKey) {
          recordSiteStreamProbeFeedback(options.siteKey, 0, false, deadRes.ttfbMs);
        }
        return deadRes;
      }

      preferDirect = mf.viaDirect;

      if (mf.text.includes('#EXTM3U')) {
        const parsedTarget = parseHlsProbeTarget(mf.text, mf.finalUrl);
        if (!parsedTarget) {
          const emptyM3u8Res: StreamProbeResult = {
            state: 'dead',
            alive: false,
            bytesRead: 0,
            ttfbMs: Math.round(performance.now() - overallStart),
            elapsedMs: Math.round(performance.now() - overallStart),
            speedBps: 0,
            speedKbps: 0,
            speedLabel: '不可用',
            viaDirectFetch: mf.viaDirect,
            probedUrl: mf.finalUrl,
            errorReason: 'empty_m3u8',
            updatedAt: Date.now(),
          };
          probeMemoryCache.set(cleanUrl, emptyM3u8Res);
          if (options.siteKey) {
            recordSiteStreamProbeFeedback(options.siteKey, 0, false, emptyM3u8Res.ttfbMs);
          }
          return emptyM3u8Res;
        }

        if (parsedTarget.kind === 'variant') {
          currentManifestUrl = parsedTarget.url;
          continue;
        }

        targetBinaryUrl = parsedTarget.url;
        preferDirect = mf.viaDirect && canAttemptDirectBrowserFetch(targetBinaryUrl);
        break;
      }

      // Check if an HTML wrapper hides an inner .m3u8 or .mp4 URL
      const embedded = extractEmbeddedVideoFromHtml(mf.text, mf.finalUrl);
      if (embedded && embedded !== currentManifestUrl) {
        if (looksLikeM3u8Url(embedded)) {
          currentManifestUrl = embedded;
          continue;
        }
        targetBinaryUrl = embedded;
        preferDirect = canAttemptDirectBrowserFetch(targetBinaryUrl);
        break;
      }

      // If content-type was video/* directly, probe `mf.finalUrl` with 128KB Range
      if (mf.contentType.toLowerCase().startsWith('video/')) {
        targetBinaryUrl = mf.finalUrl;
        break;
      }

      // Returned non-M3U8, non-video HTML/JSON garbage -> dead source
      const garbageRes: StreamProbeResult = {
        state: 'dead',
        alive: false,
        bytesRead: 0,
        ttfbMs: Math.round(performance.now() - overallStart),
        elapsedMs: Math.round(performance.now() - overallStart),
        speedBps: 0,
        speedKbps: 0,
        speedLabel: '不可用',
        viaDirectFetch: mf.viaDirect,
        probedUrl: mf.finalUrl,
        errorReason: 'invalid_stream_payload',
        updatedAt: Date.now(),
      };
      probeMemoryCache.set(cleanUrl, garbageRes);
      if (options.siteKey) {
        recordSiteStreamProbeFeedback(options.siteKey, 0, false, garbageRes.ttfbMs);
      }
      return garbageRes;
    }
  }

  const chunkRes = await probeBinaryChunk128Kb(
    targetBinaryUrl,
    deadlineMs,
    preferDirect,
    options.headers,
    options.signal
  );
  const totalElapsedMs = Math.max(1, Math.round(performance.now() - overallStart));

  if (!chunkRes.alive || chunkRes.bytesRead <= 0) {
    const deadResult: StreamProbeResult = {
      state: 'dead',
      alive: false,
      bytesRead: 0,
      ttfbMs: chunkRes.ttfbMs,
      elapsedMs: totalElapsedMs,
      speedBps: 0,
      speedKbps: 0,
      speedLabel: '不可用',
      viaDirectFetch: chunkRes.viaDirect,
      probedUrl: targetBinaryUrl,
      errorReason: chunkRes.errorReason || 'dead_stream',
      updatedAt: Date.now(),
    };
    probeMemoryCache.set(cleanUrl, deadResult);
    if (options.siteKey) {
      recordSiteStreamProbeFeedback(options.siteKey, 0, false, chunkRes.ttfbMs);
    }
    return deadResult;
  }

  const speedBps = Math.round((chunkRes.bytesRead * 1000) / Math.max(18, chunkRes.transferMs));
  const speedKbps = Math.max(1, Math.round(speedBps / 1024));
  const result: StreamProbeResult = {
    state: 'alive',
    alive: true,
    bytesRead: chunkRes.bytesRead,
    ttfbMs: chunkRes.ttfbMs,
    elapsedMs: totalElapsedMs,
    speedBps,
    speedKbps,
    speedLabel: formatProbeSpeedLabel(speedKbps, true),
    viaDirectFetch: chunkRes.viaDirect,
    probedUrl: targetBinaryUrl,
    updatedAt: Date.now(),
  };

  probeMemoryCache.set(cleanUrl, result);
  if (options.siteKey) {
    recordSiteStreamProbeFeedback(options.siteKey, speedKbps, true, chunkRes.ttfbMs);
  }
  return result;
}

/**
 * Concurrently probes the first `maxLines` (default 4) HTTP(S) candidate play lines on a detail page,
 * reporting incremental per-line updates via `onLineUpdate`.
 */
export async function probeDetailPlayLines(
  playLines: VodPlayLine[],
  options: {
    preferredEpisodeIndex?: number;
    maxLines?: number;
    timeoutMs?: number;
    signal?: AbortSignal;
    onLineUpdate?: (lineIndex: number, result: StreamProbeResult) => void;
  } = {}
): Promise<Map<number, StreamProbeResult>> {
  const maxLines = options.maxLines ?? 4;
  const results = new Map<number, StreamProbeResult>();
  const candidateIndices: Array<{ lineIdx: number; ep: VodEpisode; siteKey: string }> = [];

  for (let idx = 0; idx < playLines.length; idx++) {
    const line = playLines[idx];
    if (!line || line.cloudProvider || !line.episodes || line.episodes.length === 0) {
      continue;
    }
    const epIdx =
      options.preferredEpisodeIndex !== undefined &&
      options.preferredEpisodeIndex >= 0 &&
      options.preferredEpisodeIndex < line.episodes.length
        ? options.preferredEpisodeIndex
        : 0;
    const ep = line.episodes[epIdx] || line.episodes[0];
    if (!ep || !isHttpPlayableCandidateUrl(ep.url)) {
      continue;
    }
    candidateIndices.push({ lineIdx: idx, ep, siteKey: line.siteKey });
    if (candidateIndices.length >= maxLines) break;
  }

  for (const item of candidateIndices) {
    options.onLineUpdate?.(item.lineIdx, {
      state: 'probing',
      alive: true,
      bytesRead: 0,
      ttfbMs: 0,
      elapsedMs: 0,
      speedBps: 0,
      speedKbps: 0,
      speedLabel: '测速中…',
      viaDirectFetch: false,
      probedUrl: item.ep.url,
      updatedAt: Date.now(),
    });
  }

  await Promise.all(
    candidateIndices.map(async ({ lineIdx, ep, siteKey }) => {
      if (options.signal?.aborted) return;
      const res = await probeStreamUrl(ep.url, {
        siteKey,
        headers: ep.headers,
        timeoutMs: options.timeoutMs ?? STREAM_PROBE_TIMEOUT_MS,
        signal: options.signal,
      });
      if (options.signal?.aborted) return;
      results.set(lineIdx, res);
      options.onLineUpdate?.(lineIdx, res);
    })
  );

  return results;
}

/**
 * Picks the fastest alive play line index among probed lines, skipping `0 KB/s` / dead lines.
 */
export function selectBestPlayLineIndex(
  playLines: VodPlayLine[],
  probeMap: ReadonlyMap<number, StreamProbeResult>,
  currentSelectedIdx = 0
): number {
  if (playLines.length === 0) return 0;

  let bestAliveIdx = -1;
  let bestSpeedKbps = -1;

  for (let i = 0; i < playLines.length; i++) {
    const res = probeMap.get(i);
    if (res && res.state === 'alive' && res.alive && res.speedKbps > bestSpeedKbps) {
      bestSpeedKbps = res.speedKbps;
      bestAliveIdx = i;
    }
  }

  if (bestAliveIdx >= 0) {
    return bestAliveIdx;
  }

  // If current line was explicitly proved dead, jump to first non-dead line
  const curProbe = probeMap.get(currentSelectedIdx);
  if (curProbe && curProbe.state === 'dead') {
    const firstNonDead = playLines.findIndex((_, idx) => probeMap.get(idx)?.state !== 'dead');
    if (firstNonDead >= 0) return firstNonDead;
  }

  return Math.min(currentSelectedIdx, playLines.length - 1);
}
