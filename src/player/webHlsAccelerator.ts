/**
 * Web HLS Direct-First Probe & Dual-Tier Concurrent Prefetch Accelerator.
 *
 * Eliminates the two biggest bottlenecks of Web playback:
 * 1. Unnecessary Cloudflare overseas proxy detour when the upstream VOD CDN already sends
 *    `Access-Control-Allow-Origin: *` (browser fetches directly from nearby domestic CDN nodes
 *    and strips disguised PNG/JPG headers before MPEG-TS sync byte `0x47` locally in JS).
 * 2. Serial 1-by-1 fragment downloading in default `hls.js` (replaces it with an in-browser
 *    sliding-window concurrent prefetch pool: 6x on direct CORS streams with 0 CF quota cost,
 *    and a quota-safe 4x / 4-segment lookahead window when falling back to `/api/proxy`).
 */

import Hls from 'hls.js';
import { buildProxiedUrl, isTauriRuntime, toAbsoluteProxyUrl } from '../transport/proxyClient';

export interface DirectHlsProxyProfile {
  ua?: string;
  referer?: string;
  origin?: string;
  cookie?: string;
  extraHeaders?: Record<string, string>;
}

export interface DirectHlsResolution {
  manifestText: string;
  directMode: boolean;
  segmentUrls: string[];
}

export interface WebHlsPlaybackGuard {
  paused: boolean;
  hidden: boolean;
  bufferedAheadSec: number;
}

export interface WebHlsPrefetchOptions {
  manifestText?: string;
  directMode: boolean;
  proxyProfile?: DirectHlsProxyProfile;
  getPlaybackGuard?: () => WebHlsPlaybackGuard;
  onThroughputBytes?: (bytes: number) => void;
  onModeChange?: (mode: 'direct' | 'proxy') => void;
}

const CORS_CACHE_TTL_MS = 10 * 60 * 1000;
const PREWARM_TTL_MS = 60 * 1000;
const MAX_PREWARM_ENTRIES = 4;

const DIRECT_CONCURRENCY = 6;
const DIRECT_LOOKAHEAD = 6;
const DIRECT_MAX_CACHE_BYTES = 32 * 1024 * 1024;
const DIRECT_MAX_BUFFERED_AHEAD_SEC = 45;

const PROXY_CONCURRENCY = 4;
const PROXY_LOOKAHEAD = 4;
const PROXY_MAX_CACHE_BYTES = 20 * 1024 * 1024;
const PROXY_MAX_BUFFERED_AHEAD_SEC = 22;

const PAUSED_BUFFER_BRAKE_SEC = 15;

interface CorsCacheEntry {
  supported: boolean;
  ts: number;
}

interface PrewarmEntry {
  data: ArrayBuffer;
  ts: number;
}

const directCorsHostCache = new Map<string, CorsCacheEntry>();
const prewarmedSegmentCache = new Map<string, PrewarmEntry>();

export function resetWebHlsAcceleratorCaches(): void {
  directCorsHostCache.clear();
  prewarmedSegmentCache.clear();
}

export function isProxiedProxyUrl(url: string): boolean {
  return url.startsWith('/api/proxy') || url.includes('/api/proxy?');
}

/**
 * Pure-JS MPEG-TS disguised header stripper (strips fake PNG/JPG/GIF/BMP padding before 0x47
 * 188-byte sync packets). Zero-copy fast path when byte 0 is already 0x47.
 */
export function stripDisguisedTsHeaderClient(buf: ArrayBuffer): {
  data: ArrayBuffer;
  didStrip: boolean;
} {
  const chunk = new Uint8Array(buf);
  if (chunk.length < 4) {
    return { data: buf, didStrip: false };
  }
  // Already starts at MPEG-TS sync byte 0x47
  if (chunk[0] === 0x47 && (chunk.length < 189 || chunk[188] === 0x47)) {
    return { data: buf, didStrip: false };
  }
  // Preserve `#EXTM3U` text playlists
  if (chunk[0] === 0x23 && chunk[1] === 0x45 && chunk[2] === 0x58 && chunk[3] === 0x54) {
    return { data: buf, didStrip: false };
  }
  // Preserve fMP4 / MP4 ISO BMFF boxes (`ftyp`, `styp`, `moof`, `sidx`, `moov`)
  if (chunk.length >= 8) {
    const box = String.fromCharCode(chunk[4], chunk[5], chunk[6], chunk[7]);
    if (box === 'ftyp' || box === 'styp' || box === 'moof' || box === 'sidx' || box === 'moov') {
      return { data: buf, didStrip: false };
    }
  }

  const maxScan = Math.min(chunk.length - 377, 65536);
  for (let i = 1; i <= maxScan; i++) {
    if (chunk[i] === 0x47 && chunk[i + 188] === 0x47 && chunk[i + 376] === 0x47) {
      return { data: buf.slice(i), didStrip: true };
    }
  }
  if (chunk.length >= 189 && chunk.length < 564) {
    for (let i = 1; i <= chunk.length - 189; i++) {
      if (chunk[i] === 0x47 && chunk[i + 188] === 0x47) {
        return { data: buf.slice(i), didStrip: true };
      }
    }
  }
  return { data: buf, didStrip: false };
}

export function extractHlsMediaSegmentUrls(manifestText: string, baseUrl?: string): string[] {
  const out: string[] = [];
  for (const rawLine of manifestText.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (trimmed.startsWith('data:') || trimmed.startsWith('blob:')) continue;
    try {
      const resolved = baseUrl ? new URL(trimmed, baseUrl).toString() : trimmed;
      out.push(resolved);
    } catch {
      out.push(trimmed);
    }
  }
  return out;
}

function isMixedContentBlocked(url: string): boolean {
  if (typeof window === 'undefined') return false;
  const pageProto = window.location?.protocol || '';
  return pageProto === 'https:' && url.startsWith('http://');
}

function getCachedCorsSupport(origin: string): boolean | null {
  const hit = directCorsHostCache.get(origin);
  if (!hit) return null;
  if (Date.now() - hit.ts > CORS_CACHE_TTL_MS) {
    directCorsHostCache.delete(origin);
    return null;
  }
  return hit.supported;
}

function setCachedCorsSupport(origin: string, supported: boolean): void {
  directCorsHostCache.set(origin, { supported, ts: Date.now() });
}

function putPrewarmedSegment(url: string, data: ArrayBuffer): void {
  const now = Date.now();
  for (const [k, v] of prewarmedSegmentCache.entries()) {
    if (now - v.ts > PREWARM_TTL_MS) prewarmedSegmentCache.delete(k);
  }
  while (prewarmedSegmentCache.size >= MAX_PREWARM_ENTRIES) {
    const oldestKey = prewarmedSegmentCache.keys().next().value;
    if (!oldestKey) break;
    prewarmedSegmentCache.delete(oldestKey);
  }
  prewarmedSegmentCache.set(url, { data, ts: now });
}

export function consumePrewarmedSegment(url: string): ArrayBuffer | null {
  const hit = prewarmedSegmentCache.get(url);
  if (!hit) return null;
  prewarmedSegmentCache.delete(url);
  if (Date.now() - hit.ts > PREWARM_TTL_MS) return null;
  return hit.data;
}

function looksLikeHtmlDecoy(contentType: string, buf: ArrayBuffer): boolean {
  if (/text\/html/i.test(contentType)) return true;
  if (buf.byteLength < 16) return false;
  const head = new Uint8Array(buf, 0, Math.min(buf.byteLength, 32));
  let offset = 0;
  while (offset < head.length && (head[offset] === 0x20 || head[offset] === 0x09 || head[offset] === 0x0a || head[offset] === 0x0d)) {
    offset++;
  }
  if (offset < head.length && head[offset] === 0x3c) {
    const text = new TextDecoder('latin1').decode(head.subarray(offset)).toLowerCase();
    if (text.startsWith('<!doctype') || text.startsWith('<html') || text.startsWith('<head') || text.startsWith('<body')) {
      return true;
    }
  }
  return false;
}

async function fetchSimpleCorsWithTimeout(url: string, timeoutMs: number): Promise<Response | null> {
  const ac = new AbortController();
  const timer = globalThis.setTimeout(() => ac.abort(), timeoutMs);
  try {
    // Simple CORS GET (no custom headers) avoids triggering an OPTIONS preflight that
    // most Chinese VOD CDNs reject even when they return `Access-Control-Allow-Origin: *`.
    const res = await fetch(url, {
      method: 'GET',
      mode: 'cors',
      credentials: 'omit',
      signal: ac.signal,
    });
    return res;
  } catch {
    return null;
  } finally {
    globalThis.clearTimeout(timer);
  }
}

/**
 * Probes whether a purified HLS manifest's media segments can be fetched directly by the browser
 * via CORS (bypassing Cloudflare proxy). On success, caches the already-fetched first segment so
 * playback starts immediately with zero wasted probe bytes.
 *
 * Returns `null` when Direct-First is ineligible or unsupported (caller falls back to `/api/proxy`).
 */
export async function tryResolveDirectWebHlsManifest(
  purifiedManifest: string,
  manifestUrl: string,
  profile: DirectHlsProxyProfile = {}
): Promise<DirectHlsResolution | null> {
  if (isTauriRuntime() || typeof fetch !== 'function') {
    return null;
  }
  // Streams requiring auth cookies or custom signed headers must go through the header relay
  if (profile.cookie || (profile.extraHeaders && Object.keys(profile.extraHeaders).length > 0)) {
    return null;
  }
  // Multi-variant / multi-audio / subtitle master playlists stay on the recursive M3U8 proxy path
  if (purifiedManifest.includes('#EXT-X-STREAM-INF')) {
    return null;
  }

  const segUrls = extractHlsMediaSegmentUrls(purifiedManifest, manifestUrl);
  if (segUrls.length === 0) return null;

  const firstSeg = segUrls[0];
  if (!firstSeg || isProxiedProxyUrl(firstSeg) || isMixedContentBlocked(firstSeg)) {
    return null;
  }

  let segOrigin: string;
  try {
    const u = new URL(firstSeg);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (u.hostname === '127.0.0.1' || u.hostname === 'localhost') return null;
    segOrigin = u.origin;
  } catch {
    return null;
  }

  const cachedSupport = getCachedCorsSupport(segOrigin);
  if (cachedSupport === false) {
    return null;
  }

  if (cachedSupport === null) {
    const res = await fetchSimpleCorsWithTimeout(firstSeg, 2200);
    if (!res || !res.ok) {
      setCachedCorsSupport(segOrigin, false);
      return null;
    }
    const ct = res.headers.get('content-type') || '';
    let rawBuf: ArrayBuffer;
    try {
      rawBuf = await res.arrayBuffer();
    } catch {
      setCachedCorsSupport(segOrigin, false);
      return null;
    }
    if (rawBuf.byteLength < 188 || looksLikeHtmlDecoy(ct, rawBuf)) {
      setCachedCorsSupport(segOrigin, false);
      return null;
    }
    const { data: cleanBuf } = stripDisguisedTsHeaderClient(rawBuf);
    setCachedCorsSupport(segOrigin, true);
    putPrewarmedSegment(firstSeg, cleanBuf);
  }

  // Verify any #EXT-X-KEY / #EXT-X-MAP tag URIs: keep direct if CORS-compatible,
  // otherwise proxy ONLY the tiny key URI so all heavy .ts segments still stream direct!
  const resolveAbs = (rawUri: string): string => {
    const clean = rawUri.trim();
    if (!clean || clean.startsWith('data:') || clean.startsWith('blob:')) return clean;
    try {
      return new URL(clean, manifestUrl).toString();
    } catch {
      return clean;
    }
  };

  const tagUris = new Set<string>();
  for (const line of purifiedManifest.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed.startsWith('#') || !trimmed.includes('URI="')) continue;
    const matches = trimmed.matchAll(/URI="([^"]+)"/g);
    for (const m of matches) {
      if (m[1]) {
        const abs = resolveAbs(m[1]);
        if (abs && !abs.startsWith('data:') && !abs.startsWith('blob:')) {
          tagUris.add(abs);
        }
      }
    }
  }

  const tagProxyNeeded = new Set<string>();
  for (const tagUrl of tagUris) {
    if (isMixedContentBlocked(tagUrl)) {
      tagProxyNeeded.add(tagUrl);
      continue;
    }
    let tagOrigin = '';
    try {
      tagOrigin = new URL(tagUrl).origin;
    } catch {
      tagProxyNeeded.add(tagUrl);
      continue;
    }
    if (tagOrigin === segOrigin) continue;
    const tagCors = getCachedCorsSupport(tagOrigin);
    if (tagCors === true) continue;
    if (tagCors === false) {
      tagProxyNeeded.add(tagUrl);
      continue;
    }
    const keyRes = await fetchSimpleCorsWithTimeout(tagUrl, 1200);
    if (keyRes && keyRes.ok) {
      setCachedCorsSupport(tagOrigin, true);
    } else {
      setCachedCorsSupport(tagOrigin, false);
      tagProxyNeeded.add(tagUrl);
    }
  }

  const rewrittenLines = purifiedManifest.split(/\r?\n/).map((line) => {
    const trimmed = line.trim();
    if (!trimmed) return line;
    if (trimmed.startsWith('#')) {
      if (!trimmed.includes('URI="')) return line;
      return line.replace(/URI="([^"]+)"/g, (_m, uriVal: string) => {
        const abs = resolveAbs(uriVal);
        if (tagProxyNeeded.has(abs)) {
          const proxied = toAbsoluteProxyUrl(
            buildProxiedUrl(abs, {
              ua: profile.ua,
              referer: profile.referer,
              origin: profile.origin,
              cookie: profile.cookie,
              isMediaStream: false,
            })
          );
          return `URI="${proxied}"`;
        }
        return `URI="${abs}"`;
      });
    }
    const absSeg = resolveAbs(trimmed);
    if (isMixedContentBlocked(absSeg)) {
      return toAbsoluteProxyUrl(
        buildProxiedUrl(absSeg, {
          ua: profile.ua,
          referer: profile.referer,
          origin: profile.origin,
          cookie: profile.cookie,
          isMediaStream: true,
          stripTs: true,
        })
      );
    }
    return absSeg;
  });

  const directManifest = rewrittenLines.join('\n');
  return {
    manifestText: directManifest,
    directMode: true,
    segmentUrls: extractHlsMediaSegmentUrls(directManifest),
  };
}

interface PoolInFlightEntry {
  url: string;
  idx: number;
  isPrefetch: boolean;
  controller: AbortController;
  promise: Promise<ArrayBuffer>;
}

interface PoolCacheEntry {
  data: ArrayBuffer;
  bytes: number;
  idx: number;
}

/**
 * Dual-tier sliding-window concurrent HLS segment prefetcher for browsers.
 * - Direct mode: 6 concurrent workers, 6-segment lookahead, 32 MiB RAM cap.
 * - Proxy fallback mode: 4 concurrent workers, 4-segment lookahead, 20 MiB RAM cap,
 *   plus paused/background-tab/buffered-ahead brakes so CF free-tier quota is never wasted.
 */
export class WebHlsPrefetchPool {
  private orderedUrls: string[] = [];
  private urlToIndex = new Map<string, number>();
  private cache = new Map<string, PoolCacheEntry>();
  private inFlight = new Map<string, PoolInFlightEntry>();
  private totalCachedBytes = 0;
  private lastDemandIdx = -1;
  private destroyed = false;
  private directMode: boolean;
  private consecutiveDirectFailures = 0;
  private readonly proxyProfile: DirectHlsProxyProfile;
  private readonly getPlaybackGuard?: () => WebHlsPlaybackGuard;
  private readonly onThroughputBytes?: (bytes: number) => void;
  private readonly onModeChange?: (mode: 'direct' | 'proxy') => void;

  constructor(options: WebHlsPrefetchOptions) {
    this.directMode = options.directMode;
    this.proxyProfile = options.proxyProfile || {};
    this.getPlaybackGuard = options.getPlaybackGuard;
    this.onThroughputBytes = options.onThroughputBytes;
    this.onModeChange = options.onModeChange;
    if (options.manifestText) {
      this.registerManifestText(options.manifestText);
    }
  }

  public isDirectMode(): boolean {
    return this.directMode;
  }

  public getLimits(): {
    maxConcurrency: number;
    lookahead: number;
    maxCacheBytes: number;
    maxBufferedAheadSec: number;
  } {
    if (this.directMode) {
      return {
        maxConcurrency: DIRECT_CONCURRENCY,
        lookahead: DIRECT_LOOKAHEAD,
        maxCacheBytes: DIRECT_MAX_CACHE_BYTES,
        maxBufferedAheadSec: DIRECT_MAX_BUFFERED_AHEAD_SEC,
      };
    }
    return {
      maxConcurrency: PROXY_CONCURRENCY,
      lookahead: PROXY_LOOKAHEAD,
      maxCacheBytes: PROXY_MAX_CACHE_BYTES,
      maxBufferedAheadSec: PROXY_MAX_BUFFERED_AHEAD_SEC,
    };
  }

  public getStats(): { cachedSegments: number; cachedBytes: number; inFlight: number } {
    return {
      cachedSegments: this.cache.size,
      cachedBytes: this.totalCachedBytes,
      inFlight: this.inFlight.size,
    };
  }

  public registerManifestText(manifestText: string, baseUrl?: string): void {
    const urls = extractHlsMediaSegmentUrls(manifestText, baseUrl);
    if (urls.length === 0) return;
    this.orderedUrls = urls;
    this.urlToIndex.clear();
    urls.forEach((u, idx) => {
      if (!this.urlToIndex.has(u)) {
        this.urlToIndex.set(u, idx);
      }
    });
  }

  private resolveIndex(url: string): number {
    const known = this.urlToIndex.get(url);
    if (typeof known === 'number') return known;
    const idx = this.orderedUrls.length;
    this.orderedUrls.push(url);
    this.urlToIndex.set(url, idx);
    return idx;
  }

  private toFallbackProxyUrl(rawUrl: string): string {
    if (isProxiedProxyUrl(rawUrl)) return rawUrl;
    return toAbsoluteProxyUrl(
      buildProxiedUrl(rawUrl, {
        ua: this.proxyProfile.ua,
        referer: this.proxyProfile.referer,
        origin: this.proxyProfile.origin,
        cookie: this.proxyProfile.cookie,
        isMediaStream: true,
        stripTs: true,
      })
    );
  }

  private evictOutsideWindow(minIdx: number, maxIdx: number): void {
    for (const [url, entry] of this.cache.entries()) {
      if (entry.idx < minIdx || entry.idx > maxIdx) {
        this.cache.delete(url);
        this.totalCachedBytes = Math.max(0, this.totalCachedBytes - entry.bytes);
      }
    }
    for (const [url, entry] of this.inFlight.entries()) {
      if (entry.isPrefetch && (entry.idx < minIdx || entry.idx > maxIdx)) {
        entry.controller.abort();
        this.inFlight.delete(url);
      }
    }
  }

  private evictOldestIfOverBudget(): void {
    const { maxCacheBytes } = this.getLimits();
    if (this.totalCachedBytes <= maxCacheBytes) return;
    const entries = Array.from(this.cache.entries()).sort((a, b) => a[1].idx - b[1].idx);
    for (const [url, entry] of entries) {
      if (this.totalCachedBytes <= maxCacheBytes) break;
      this.cache.delete(url);
      this.totalCachedBytes = Math.max(0, this.totalCachedBytes - entry.bytes);
    }
  }

  private async fetchSegmentBytes(url: string, signal: AbortSignal): Promise<ArrayBuffer> {
    const isAlreadyProxied = isProxiedProxyUrl(url);
    const tryDirect = this.directMode && !isAlreadyProxied && !isMixedContentBlocked(url);

    if (tryDirect) {
      try {
        const res = await fetch(url, {
          method: 'GET',
          mode: 'cors',
          credentials: 'omit',
          signal,
        });
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const ct = res.headers.get('content-type') || '';
        const raw = await res.arrayBuffer();
        if (looksLikeHtmlDecoy(ct, raw)) {
          throw new Error('HTML decoy response');
        }
        const { data } = stripDisguisedTsHeaderClient(raw);
        this.consecutiveDirectFailures = 0;
        this.onThroughputBytes?.(data.byteLength);
        return data;
      } catch (err) {
        if (signal.aborted || this.destroyed) {
          throw err;
        }
        this.consecutiveDirectFailures += 1;
        if (this.consecutiveDirectFailures >= 2 && this.directMode) {
          this.directMode = false;
          try {
            setCachedCorsSupport(new URL(url).origin, false);
          } catch {
            // ignore
          }
          this.onModeChange?.('proxy');
        }
        // Seamless single-segment fallback through /api/proxy
        const proxyUrl = this.toFallbackProxyUrl(url);
        const proxyRes = await fetch(proxyUrl, { method: 'GET', signal });
        if (!proxyRes.ok) {
          throw new Error(`Proxy HTTP ${proxyRes.status}`);
        }
        const raw = await proxyRes.arrayBuffer();
        const { data } = stripDisguisedTsHeaderClient(raw);
        this.onThroughputBytes?.(data.byteLength);
        return data;
      }
    }

    const effectiveUrl = isAlreadyProxied ? url : this.toFallbackProxyUrl(url);
    const res = await fetch(effectiveUrl, { method: 'GET', signal });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const raw = await res.arrayBuffer();
    const { data } = isAlreadyProxied ? { data: raw } : stripDisguisedTsHeaderClient(raw);
    this.onThroughputBytes?.(data.byteLength);
    return data;
  }

  private startWorker(url: string, idx: number, isPrefetch: boolean): Promise<ArrayBuffer> {
    const existing = this.inFlight.get(url);
    if (existing) {
      if (!isPrefetch) existing.isPrefetch = false;
      return existing.promise;
    }

    const controller = new AbortController();
    const promise = this.fetchSegmentBytes(url, controller.signal)
      .then((data) => {
        if (!this.destroyed && isPrefetch) {
          this.cache.set(url, { data, bytes: data.byteLength, idx });
          this.totalCachedBytes += data.byteLength;
          this.evictOldestIfOverBudget();
        }
        return data;
      })
      .finally(() => {
        const cur = this.inFlight.get(url);
        if (cur && cur.controller === controller) {
          this.inFlight.delete(url);
        }
        if (!this.destroyed && this.lastDemandIdx >= 0) {
          this.scheduleAhead(this.lastDemandIdx);
        }
      });

    this.inFlight.set(url, { url, idx, isPrefetch, controller, promise });
    return promise;
  }

  public scheduleAhead(anchorIdx: number): void {
    if (this.destroyed || this.orderedUrls.length === 0) return;

    const limits = this.getLimits();
    if (this.totalCachedBytes >= limits.maxCacheBytes) return;

    // Apply quota-saving brakes (background tab, paused with sufficient buffer, or buffer full)
    if (this.getPlaybackGuard) {
      const guard = this.getPlaybackGuard();
      if (guard.hidden) return;
      if (guard.paused && guard.bufferedAheadSec >= PAUSED_BUFFER_BRAKE_SEC) return;
      if (guard.bufferedAheadSec >= limits.maxBufferedAheadSec) return;
    }

    const endIdx = Math.min(this.orderedUrls.length - 1, anchorIdx + limits.lookahead);
    for (let i = anchorIdx + 1; i <= endIdx; i++) {
      if (this.inFlight.size >= limits.maxConcurrency) break;
      if (this.totalCachedBytes >= limits.maxCacheBytes) break;
      const segUrl = this.orderedUrls[i];
      if (!segUrl || this.cache.has(segUrl) || this.inFlight.has(segUrl)) continue;
      void this.startWorker(segUrl, i, true).catch(() => {
        // Background prefetch errors are silent; on-demand playback will retry cleanly if needed
      });
    }
  }

  public async fetchForPlayer(url: string, callerSignal?: AbortSignal): Promise<ArrayBuffer> {
    if (this.destroyed) {
      throw new Error('Prefetch pool destroyed');
    }

    const idx = this.resolveIndex(url);
    const { lookahead } = this.getLimits();
    const isSeekJump =
      this.lastDemandIdx >= 0 &&
      (idx < this.lastDemandIdx || idx > this.lastDemandIdx + lookahead + 2);
    this.lastDemandIdx = idx;

    if (isSeekJump) {
      this.evictOutsideWindow(idx, idx + lookahead);
    } else {
      // Drop already-passed segments behind current playhead
      this.evictOutsideWindow(idx, idx + lookahead + 2);
    }

    // 1. Prewarmed first segment from Direct-First CORS probe (0ms instant hit)
    const prewarmed = consumePrewarmedSegment(url);
    if (prewarmed) {
      this.onThroughputBytes?.(prewarmed.byteLength);
      this.scheduleAhead(idx);
      return prewarmed;
    }

    // 2. Already prefetched in memory sliding window (0ms instant hit)
    const cached = this.cache.get(url);
    if (cached) {
      this.cache.delete(url);
      this.totalCachedBytes = Math.max(0, this.totalCachedBytes - cached.bytes);
      this.scheduleAhead(idx);
      return cached.data;
    }

    // 3. Join in-flight prefetch or launch immediate demand fetch + trigger lookahead
    const activePromise = this.startWorker(url, idx, false);
    this.scheduleAhead(idx);

    if (!callerSignal) {
      return activePromise;
    }

    if (callerSignal.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    return new Promise<ArrayBuffer>((resolve, reject) => {
      const onAbort = () => {
        const entry = this.inFlight.get(url);
        if (entry && !entry.isPrefetch) {
          entry.controller.abort();
          this.inFlight.delete(url);
        }
        reject(new DOMException('Aborted', 'AbortError'));
      };
      callerSignal.addEventListener('abort', onAbort, { once: true });
      activePromise.then(
        (buf) => {
          callerSignal.removeEventListener('abort', onAbort);
          resolve(buf);
        },
        (err) => {
          callerSignal.removeEventListener('abort', onAbort);
          reject(err);
        }
      );
    });
  }

  public resume(): void {
    if (!this.destroyed && this.lastDemandIdx >= 0) {
      this.scheduleAhead(this.lastDemandIdx);
    }
  }

  public destroy(): void {
    this.destroyed = true;
    for (const entry of this.inFlight.values()) {
      entry.controller.abort();
    }
    this.inFlight.clear();
    this.cache.clear();
    this.totalCachedBytes = 0;
  }
}

/**
 * Creates a custom `hls.js` Loader backed by `WebHlsPrefetchPool`.
 * Manifests & byte-range sub-requests delegate cleanly to `Hls.DefaultConfig.loader`;
 * full media fragments go through the dual-tier concurrent prefetch pool.
 */
export function createWebPrefetchHlsLoader(
  pool: WebHlsPrefetchPool
): typeof Hls.DefaultConfig.loader {
  const BaseLoader = Hls.DefaultConfig.loader;

  return class WebPrefetchHlsLoader extends BaseLoader {
    private activeAbort: AbortController | null = null;

    abort(): void {
      if (this.activeAbort) {
        this.activeAbort.abort();
        this.activeAbort = null;
      }
      super.abort();
    }

    destroy(): void {
      if (this.activeAbort) {
        this.activeAbort.abort();
        this.activeAbort = null;
      }
      super.destroy();
    }

    load(
      context: Parameters<InstanceType<typeof BaseLoader>['load']>[0],
      config: Parameters<InstanceType<typeof BaseLoader>['load']>[1],
      callbacks: Parameters<InstanceType<typeof BaseLoader>['load']>[2]
    ): void {
      const ctxAny = context as unknown as {
        url: string;
        type?: string;
        responseType?: string;
        rangeStart?: number;
        rangeEnd?: number;
        frag?: unknown;
      };

      const isByteRange =
        typeof ctxAny.rangeStart === 'number' && typeof ctxAny.rangeEnd === 'number';
      const isMediaFragment =
        ctxAny.responseType === 'arraybuffer' &&
        !isByteRange &&
        (Boolean(ctxAny.frag) ||
          ctxAny.type === 'fragment' ||
          /\.(?:ts|m4s|aac|png|jpg|jpeg|bmp|gif)(?:\?|$)/i.test(ctxAny.url) ||
          isProxiedProxyUrl(ctxAny.url));

      if (!isMediaFragment) {
        super.load(context, config, callbacks);
        return;
      }

      const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
      const tStart = now();
      const stats = {
        aborted: false,
        loaded: 0,
        retry: 0,
        total: 0,
        chunkCount: 0,
        bwEstimate: 0,
        loading: { start: tStart, first: 0, end: 0 },
        parsing: { start: 0, end: 0 },
        buffering: { start: 0, first: 0, end: 0 },
      } as Parameters<typeof callbacks.onSuccess>[1];

      const ac = new AbortController();
      this.activeAbort = ac;

      const timeoutMs = config?.loadPolicy?.maxLoadTimeMs || 25_000;
      let timedOut = false;
      const timer = globalThis.setTimeout(() => {
        timedOut = true;
        ac.abort();
      }, timeoutMs);

      pool
        .fetchForPlayer(ctxAny.url, ac.signal)
        .then((buf) => {
          globalThis.clearTimeout(timer);
          if (this.activeAbort === ac) this.activeAbort = null;
          if (ac.signal.aborted) return;

          const tEnd = now();
          const len = buf.byteLength;
          stats.loaded = len;
          stats.total = len;
          stats.chunkCount = 1;
          stats.loading.first = Math.max(tStart + 1, tEnd - 1);
          stats.loading.end = Math.max(tStart + 1, tEnd);
          const durSec = Math.max(0.001, (stats.loading.end - tStart) / 1000);
          stats.bwEstimate = (len * 8) / durSec;

          callbacks.onSuccess(
            { url: ctxAny.url, data: buf },
            stats,
            context,
            null
          );
        })
        .catch((err) => {
          globalThis.clearTimeout(timer);
          if (this.activeAbort === ac) this.activeAbort = null;
          if (timedOut) {
            stats.aborted = true;
            callbacks.onTimeout(stats, context, null);
            return;
          }
          if (ac.signal.aborted) {
            stats.aborted = true;
            callbacks.onAbort?.(stats, context, null);
            return;
          }
          const msg = err instanceof Error ? err.message : 'Segment load failed';
          const codeMatch = msg.match(/HTTP\s+(\d{3})/);
          const code = codeMatch ? Number(codeMatch[1]) : 0;
          callbacks.onError({ code, text: msg }, context, null, stats);
        });
    }
  } as unknown as typeof Hls.DefaultConfig.loader;
}
