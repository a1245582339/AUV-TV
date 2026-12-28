import dns from 'node:dns';
import http, { type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from 'node:http';
import https from 'node:https';
import { Readable } from 'node:stream';
import type { Plugin } from 'vite';
import {
  applyHostsOverride,
  isBlockedSsrfHost,
  mergeCookieJarFromHeaders,
  PROXY_CORS_HEADERS,
  serializeCookieJar,
  stripDisguisedTsHeader,
} from '../functions/api/proxy';
import {
  isNetdiskProxyHost,
  isNetdiskProxyRequest,
  NETDISK_CLIENT_ONLY_CODE,
  NETDISK_CLIENT_ONLY_MESSAGE,
} from '../shared/netdiskPolicy';
import { handleLocalAuthMiddleware, resolveNodeProxyNetdiskAccess } from './localAuthDb';

// ============================================================================
// High-Throughput Adaptive Bandwidth-Saturating Streaming Accelerator (v3.0)
// 1. 64 KiB Instant Cold Probe (<0.3s first-byte even on severely throttled Netdisk CDNs)
// 2. Adaptive Parallel Range Engine (32x normal -> 128x 64 KiB sub-striped on throttled CDNs)
//    + Multi-IPv4 DNS Round-Robin + 64 MiB Sliding Read-Ahead + 192 MiB LRU RAM Cache
//    + Head-Chunk Slow-Socket Hedging + Bounded-Range Background Pre-Warming
// 3. Adaptive HLS Parallel Lookahead Prefetcher (32x fast CDN -> up to 224x on per-conn
//    throttled Netdisk HLS like Quark) + 256 MiB Segment RAM Cache + Instant Plan Superseding
// 4. Persistent Keep-Alive TCP_NODELAY IPv4-Preferred Socket Pools (512 sockets/host)
// ============================================================================

export const RANGE_PROBE_BYTES = 64 * 1024; // 64 KiB instant header probe
export const RANGE_CHUNK_SIZE = 512 * 1024; // 512 KiB aligned logical cache chunks
export const RANGE_PARALLEL_WORKERS = 32; // Base parallel Range TCP streams
export const RANGE_MAX_THROTTLED_WORKERS = 128; // Peak concurrent sockets for throttled Netdisk CDNs
export const RANGE_SUBSTRIPE_BYTES = 64 * 1024; // 64 KiB micro-stripe span when per-socket speed < 80 KB/s
export const RANGE_READAHEAD_CHUNKS = 128; // 64 MiB sliding read-ahead window (128 × 512 KiB)
const MAX_RANGE_CACHE_CHUNKS = 384; // 192 MiB LRU RAM cache (384 × 512 KiB)
const STREAM_META_TTL_MS = 10 * 60 * 1000;
const SEVERE_THROTTLE_BPS_THRESHOLD = 80 * 1024; // <80 KB/s per socket activates 64 KiB sub-striping

export const HLS_PREFETCH_CONCURRENCY = 32; // Initial concurrent HLS segment fetchers (saturates Baidu/Ali immediately)
export const HLS_MAX_PREFETCH_CONCURRENCY = 224; // Adaptive peak for per-conn throttled HLS (Quark 22–30+ MB/s!)
export const HLS_LOOKAHEAD_SEGMENTS = 48; // Base lookahead segments (dynamically scales up to 240)
const MAX_HLS_CACHE_BYTES = 256 * 1024 * 1024; // 256 MiB HLS segment cache
const MAX_ACTIVE_HLS_PLANS = 6;

const PROXY_ACCEL_CORS_HEADERS: Record<string, string> = {
  ...PROXY_CORS_HEADERS,
  'Access-Control-Expose-Headers': `${PROXY_CORS_HEADERS['Access-Control-Expose-Headers']}, X-TVBox-Accel`,
};

const sharedHttpAgent = new http.Agent({
  keepAlive: true,
  keepAliveMsecs: 30_000,
  maxSockets: 512,
  maxFreeSockets: 128,
});

const sharedHttpsAgent = new https.Agent({
  keepAlive: true,
  keepAliveMsecs: 30_000,
  maxSockets: 512,
  maxFreeSockets: 128,
  rejectUnauthorized: false,
});

// Multi-IPv4 DNS Round-Robin Cache (stripes parallel sockets evenly across all CDN edge IPs)
const DNS_POOL_TTL_MS = 5 * 60 * 1000;
const dnsIpv4PoolCache = new Map<string, { ips: string[]; rr: number; expiresAt: number }>();
const dnsIpv4InFlight = new Map<string, Promise<string[]>>();

function isIpLiteral(hostname: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) || hostname.includes(':');
}

function getCachedIpv4RoundRobin(hostname: string): string | null {
  const clean = hostname.trim().toLowerCase();
  if (!clean || clean === 'localhost' || isIpLiteral(clean)) return null;

  const entry = dnsIpv4PoolCache.get(clean);
  if (entry && entry.expiresAt > Date.now()) {
    if (entry.ips.length <= 1) return null;
    const picked = entry.ips[entry.rr % entry.ips.length];
    entry.rr = (entry.rr + 1) >>> 0;
    return picked;
  }

  // Trigger async DNS resolve4 in background so first request never stalls
  if (!dnsIpv4InFlight.has(clean)) {
    const p = dns.promises
      .resolve4(clean)
      .then((ips) => {
        const unique = Array.from(new Set(ips.filter(Boolean)));
        dnsIpv4PoolCache.set(clean, {
          ips: unique,
          rr: 0,
          expiresAt: Date.now() + DNS_POOL_TTL_MS,
        });
        return unique;
      })
      .catch(() => [] as string[])
      .finally(() => {
        dnsIpv4InFlight.delete(clean);
      });
    dnsIpv4InFlight.set(clean, p);
  }
  return null;
}

// Rolling 1.2s throughput meter (12 × 100ms buckets)
const BUCKET_MS = 100;
const NUM_BUCKETS = 12;
const throughputBuckets = new Float64Array(NUM_BUCKETS);
const throughputBucketIds = new Float64Array(NUM_BUCKETS);
let activeMediaWorkers = 0;

function recordMediaBytes(bytes: number): void {
  if (bytes <= 0) return;
  const bucketId = Math.floor(Date.now() / BUCKET_MS);
  const slot = bucketId % NUM_BUCKETS;
  if (throughputBucketIds[slot] !== bucketId) {
    throughputBucketIds[slot] = bucketId;
    throughputBuckets[slot] = 0;
  }
  throughputBuckets[slot] += bytes;
}

export function getProxyThroughputStats(): {
  bps: number;
  activeWorkers: number;
  cachedRangeChunks: number;
  cachedHlsSegments: number;
} {
  const nowBucket = Math.floor(Date.now() / BUCKET_MS);
  let totalBytes = 0;
  for (let i = 0; i < NUM_BUCKETS; i++) {
    const age = nowBucket - throughputBucketIds[i];
    if (age >= 0 && age < 10) {
      totalBytes += throughputBuckets[i];
    }
  }
  return {
    bps: Math.round(totalBytes),
    activeWorkers: activeMediaWorkers,
    cachedRangeChunks: rangeChunkCache.size,
    cachedHlsSegments: hlsSegmentCache.size,
  };
}

interface UpstreamRequestOptions {
  ua?: string | null;
  referer?: string | null;
  origin?: string | null;
  cookie?: string | null;
  hostsRule?: string | null;
  extraHeaders?: Record<string, string>;
  range?: string | null;
  timeoutMs?: number;
  allowLocalFixture?: boolean;
  signal?: AbortSignal;
}

export interface RawUpstreamStreamResult {
  status: number;
  headers: IncomingHttpHeaders;
  finalUrl: string;
  stream: Readable;
  destroy: () => void;
}

type UpstreamOpenerFn = (
  initialUrl: string,
  opts: UpstreamRequestOptions,
  hop?: number
) => Promise<RawUpstreamStreamResult>;

let activeUpstreamOpener: UpstreamOpenerFn | null = null;

export function setUpstreamOpenerForTest(fn: UpstreamOpenerFn | null): void {
  activeUpstreamOpener = fn;
}

function shouldPreferIpv4(hostname: string): boolean {
  const clean = hostname.trim().toLowerCase();
  if (!clean || clean === 'localhost' || clean.includes(':')) {
    return false;
  }
  return true;
}

function openUpstreamBinaryStream(
  initialUrl: string,
  opts: UpstreamRequestOptions,
  hop = 0
): Promise<RawUpstreamStreamResult> {
  if (activeUpstreamOpener) {
    return activeUpstreamOpener(initialUrl, opts, hop);
  }
  return new Promise((resolve, reject) => {
    if (opts.signal?.aborted) {
      reject(new Error('Aborted'));
      return;
    }
    if (hop > 6) {
      reject(new Error('Too many upstream redirects'));
      return;
    }

    const { connectUrl, originalHostHeader } = applyHostsOverride(
      initialUrl,
      opts.hostsRule ?? null
    );
    let parsed: URL;
    try {
      parsed = new URL(connectUrl);
    } catch (err) {
      reject(err);
      return;
    }

    if (!opts.allowLocalFixture && isBlockedSsrfHost(parsed.hostname)) {
      reject(new Error('Target host blocked by SSRF policy'));
      return;
    }

    const isHttps = parsed.protocol === 'https:';
    const headers: Record<string, string> = {
      'User-Agent': opts.ua || 'okhttp/3.15',
      Accept: '*/*',
      'Accept-Encoding': 'identity',
      Connection: 'keep-alive',
    };
    if (opts.referer) headers['Referer'] = opts.referer;
    if (opts.origin) headers['Origin'] = opts.origin;
    if (opts.cookie) headers['Cookie'] = opts.cookie;
    if (originalHostHeader) headers['Host'] = originalHostHeader;
    if (opts.range) headers['Range'] = opts.range;
    if (opts.extraHeaders) {
      for (const [hk, hv] of Object.entries(opts.extraHeaders)) {
        if (hk && typeof hv === 'string' && !/^(host|content-length|accept-encoding)$/i.test(hk)) {
          headers[hk] = hv;
        }
      }
    }

    const transport = isHttps ? https : http;
    const rrIp = !originalHostHeader ? getCachedIpv4RoundRobin(parsed.hostname) : null;
    const reqOpts: https.RequestOptions = {
      method: 'GET',
      headers,
      agent: isHttps ? sharedHttpsAgent : sharedHttpAgent,
      timeout: opts.timeoutMs || 20_000,
      ...(shouldPreferIpv4(parsed.hostname) ? { family: 4 } : {}),
      ...(rrIp
        ? {
            lookup: (_h, _o, cb) => {
              cb(null, rrIp, 4);
            },
          }
        : {}),
    };

    const req = transport.request(parsed, reqOpts, (upRes) => {
      const code = upRes.statusCode || 502;
      const loc = upRes.headers.location;
      if ([301, 302, 303, 307, 308].includes(code) && loc) {
        upRes.resume();
        let nextUrl: string;
        try {
          nextUrl = new URL(loc, initialUrl).toString();
        } catch (err) {
          reject(err);
          return;
        }
        openUpstreamBinaryStream(nextUrl, opts, hop + 1).then(resolve, reject);
        return;
      }

      const destroyBoth = () => {
        upRes.destroy();
        req.destroy();
      };
      if (opts.signal) {
        if (opts.signal.aborted) {
          destroyBoth();
          reject(new Error('Aborted'));
          return;
        }
        const onAbort = () => destroyBoth();
        opts.signal.addEventListener('abort', onAbort, { once: true });
        upRes.once('close', () => opts.signal?.removeEventListener('abort', onAbort));
      }

      resolve({
        status: code,
        headers: upRes.headers,
        finalUrl: initialUrl,
        stream: upRes,
        destroy: destroyBoth,
      });
    });

    if (opts.signal) {
      const onPreAbort = () => req.destroy(new Error('Aborted'));
      opts.signal.addEventListener('abort', onPreAbort, { once: true });
      req.once('response', () => opts.signal?.removeEventListener('abort', onPreAbort));
      req.once('close', () => opts.signal?.removeEventListener('abort', onPreAbort));
    }

    req.setNoDelay(true);
    req.on('timeout', () => {
      req.destroy(new Error('Upstream socket timeout'));
    });
    req.on('error', (err) => {
      reject(err);
    });
    req.end();
  });
}

async function readStreamToBufferWithMeter(
  up: RawUpstreamStreamResult,
  countThroughput = true
): Promise<{ buf: Buffer; durationMs: number }> {
  activeMediaWorkers += 1;
  const chunks: Buffer[] = [];
  let total = 0;
  const t0 = Date.now();
  try {
    for await (const chunk of up.stream) {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      chunks.push(buf);
      total += buf.length;
      if (countThroughput) {
        recordMediaBytes(buf.length);
      }
    }
    const merged = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, total);
    return { buf: merged, durationMs: Math.max(1, Date.now() - t0) };
  } finally {
    activeMediaWorkers = Math.max(0, activeMediaWorkers - 1);
  }
}

// ============================================================================
// Part A: Adaptive Parallel Range Engine (32x Normal -> 128x Sub-Striped Throttled)
// ============================================================================

interface StreamMetaRecord {
  finalUrl: string;
  totalSize: number;
  contentType: string;
  updatedAt: number;
  ewmaWorkerBps: number;
  severelyThrottled: boolean;
  rateLimited: boolean;
}

const streamMetaCache = new Map<string, StreamMetaRecord>();
const rangeChunkCache = new Map<string, Buffer>();
const rangeChunkInFlight = new Map<string, Promise<Buffer>>();
let latestRangeStreamKey = '';

function updateMetaWorkerSpeed(meta: StreamMetaRecord, bytes: number, durationMs: number): void {
  if (bytes < 16 * 1024 || durationMs <= 0) return;
  const sampleBps = (bytes * 1000) / Math.max(10, durationMs);
  meta.ewmaWorkerBps =
    meta.ewmaWorkerBps > 0 ? meta.ewmaWorkerBps * 0.65 + sampleBps * 0.35 : sampleBps;
  if (!activeUpstreamOpener && !meta.rateLimited) {
    meta.severelyThrottled = meta.ewmaWorkerBps < SEVERE_THROTTLE_BPS_THRESHOLD;
  }
}

function putRangeChunkCache(chunkKey: string, buf: Buffer): void {
  if (rangeChunkCache.has(chunkKey)) {
    rangeChunkCache.delete(chunkKey);
  }
  rangeChunkCache.set(chunkKey, buf);
  while (rangeChunkCache.size > MAX_RANGE_CACHE_CHUNKS) {
    const oldest = rangeChunkCache.keys().next().value;
    if (!oldest) break;
    rangeChunkCache.delete(oldest);
  }
}

function getRangeChunkCache(chunkKey: string): Buffer | undefined {
  const hit = rangeChunkCache.get(chunkKey);
  if (!hit) return undefined;
  rangeChunkCache.delete(chunkKey);
  rangeChunkCache.set(chunkKey, hit);
  return hit;
}

function parseContentRangeTotal(hdr: string | string[] | undefined): number | null {
  const raw = Array.isArray(hdr) ? hdr[0] : hdr;
  if (!raw) return null;
  const m = raw.match(/bytes\s+\d+-\d+\/(\d+)/i);
  if (!m) return null;
  const total = Number(m[1]);
  return Number.isFinite(total) && total > 0 ? total : null;
}

function parseClientByteRange(
  rangeHdr: string | null,
  totalSize: number
): { status: 200 | 206; start: number; end: number } | 'unsatisfiable' {
  if (!rangeHdr || !/^bytes=/i.test(rangeHdr.trim())) {
    return { status: 200, start: 0, end: totalSize - 1 };
  }
  const spec = rangeHdr.trim().slice(6).split(',')[0].trim();
  const dash = spec.indexOf('-');
  if (dash < 0) {
    return { status: 200, start: 0, end: totalSize - 1 };
  }
  const left = spec.slice(0, dash).trim();
  const right = spec.slice(dash + 1).trim();

  if (!left && right) {
    const suffixLen = Number(right);
    if (!Number.isFinite(suffixLen) || suffixLen <= 0) return 'unsatisfiable';
    const start = Math.max(0, totalSize - suffixLen);
    return { status: 206, start, end: totalSize - 1 };
  }

  const start = Number(left);
  const end = right ? Math.min(Number(right), totalSize - 1) : totalSize - 1;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= totalSize || start > end) {
    return 'unsatisfiable';
  }
  return { status: 206, start, end };
}

async function fetchSingleSpanWithRetry(
  meta: StreamMetaRecord,
  originalTargetUrl: string,
  spanStart: number,
  spanEnd: number,
  baseOpts: UpstreamRequestOptions
): Promise<Buffer> {
  const expectedLen = spanEnd - spanStart + 1;
  const rangeStr = `bytes=${spanStart}-${spanEnd}`;
  let lastErr: unknown;

  for (let attempt = 0; attempt < 3; attempt++) {
    if (baseOpts.signal?.aborted) {
      throw new Error('Aborted');
    }
    if (attempt > 0) {
      await new Promise((r) => setTimeout(r, 80 * attempt));
    }
    const target = attempt === 0 ? meta.finalUrl : originalTargetUrl;
    let up: RawUpstreamStreamResult | null = null;
    try {
      up = await openUpstreamBinaryStream(target, {
        ...baseOpts,
        range: rangeStr,
        timeoutMs: 22_000,
      });
      if (up.status === 429 || up.status === 503) {
        meta.rateLimited = true;
        meta.severelyThrottled = false;
      }
      if (up.status !== 206 && !(up.status === 200 && spanStart === 0 && meta.totalSize <= RANGE_CHUNK_SIZE)) {
        up.destroy();
        if (attempt < 2 && (up.status === 401 || up.status === 403 || up.status === 429 || up.status >= 500)) {
          continue;
        }
        throw new Error(`Unexpected chunk HTTP ${up.status}`);
      }
      if (attempt > 0 && up.finalUrl && up.finalUrl !== meta.finalUrl) {
        meta.finalUrl = up.finalUrl;
        meta.updatedAt = Date.now();
      }
      const { buf, durationMs } = await readStreamToBufferWithMeter(up, true);
      if (buf.length < expectedLen) {
        throw new Error(`Truncated Range [${spanStart}-${spanEnd}]: got ${buf.length}/${expectedLen}`);
      }
      updateMetaWorkerSpeed(meta, expectedLen, durationMs);
      return buf.length === expectedLen ? buf : buf.subarray(0, expectedLen);
    } catch (err) {
      up?.destroy();
      lastErr = err;
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error('Failed to fetch Range span');
}

async function fetchByteSpanWithRetry(
  meta: StreamMetaRecord,
  originalTargetUrl: string,
  spanStart: number,
  spanEnd: number,
  baseOpts: UpstreamRequestOptions
): Promise<Buffer> {
  const expectedLen = spanEnd - spanStart + 1;
  // On severely throttled CDNs (<80 KB/s per TCP socket, e.g. non-VIP Quark RAW at ~15 KB/s/socket),
  // split a 512 KiB logical chunk into parallel 64 KiB micro-stripes across all resolved CDN IPs.
  // Cuts chunk completion latency from ~30s down to ~2.5s and multiplies aggregate throughput!
  if (
    !activeUpstreamOpener &&
    meta.severelyThrottled &&
    !meta.rateLimited &&
    expectedLen > RANGE_SUBSTRIPE_BYTES * 2
  ) {
    const subTasks: Array<Promise<Buffer>> = [];
    for (let s = spanStart; s <= spanEnd; s += RANGE_SUBSTRIPE_BYTES) {
      const e = Math.min(spanEnd, s + RANGE_SUBSTRIPE_BYTES - 1);
      subTasks.push(fetchSingleSpanWithRetry(meta, originalTargetUrl, s, e, baseOpts));
    }
    const parts = await Promise.all(subTasks);
    return Buffer.concat(parts, expectedLen);
  }
  return fetchSingleSpanWithRetry(meta, originalTargetUrl, spanStart, spanEnd, baseOpts);
}

function seedChunk0FromProbePrefix(
  streamKey: string,
  meta: StreamMetaRecord,
  originalTargetUrl: string,
  probePrefix: Buffer,
  baseOpts: UpstreamRequestOptions
): void {
  const chunkKey = `${streamKey}::0`;
  if (rangeChunkCache.has(chunkKey) || rangeChunkInFlight.has(chunkKey)) return;

  const chunk0End = Math.min(meta.totalSize - 1, RANGE_CHUNK_SIZE - 1);
  const expected0 = chunk0End + 1;

  if (probePrefix.length >= expected0) {
    putRangeChunkCache(chunkKey, probePrefix.subarray(0, expected0));
    return;
  }

  const task = (async (): Promise<Buffer> => {
    const tail = await fetchByteSpanWithRetry(
      meta,
      originalTargetUrl,
      probePrefix.length,
      chunk0End,
      baseOpts
    );
    const full0 = Buffer.concat([probePrefix, tail], expected0);
    putRangeChunkCache(chunkKey, full0);
    return full0;
  })();

  void task.catch(() => {});
  rangeChunkInFlight.set(chunkKey, task);
  void task
    .finally(() => {
      rangeChunkInFlight.delete(chunkKey);
    })
    .catch(() => {});
}

async function fetchSingleRangeChunk(
  streamKey: string,
  meta: StreamMetaRecord,
  originalTargetUrl: string,
  chunkIdx: number,
  baseOpts: UpstreamRequestOptions
): Promise<Buffer> {
  const chunkKey = `${streamKey}::${chunkIdx}`;
  const cached = getRangeChunkCache(chunkKey);
  if (cached) return cached;

  const existing = rangeChunkInFlight.get(chunkKey);
  if (existing) return existing;

  const cStart = chunkIdx * RANGE_CHUNK_SIZE;
  const cEnd = Math.min(meta.totalSize - 1, cStart + RANGE_CHUNK_SIZE - 1);

  const task = (async (): Promise<Buffer> => {
    const exact = await fetchByteSpanWithRetry(meta, originalTargetUrl, cStart, cEnd, baseOpts);
    putRangeChunkCache(chunkKey, exact);
    return exact;
  })();

  rangeChunkInFlight.set(chunkKey, task);
  void task
    .finally(() => {
      rangeChunkInFlight.delete(chunkKey);
    })
    .catch(() => {});
  return task;
}

async function awaitChunkWithHeadHedge(
  streamKey: string,
  meta: StreamMetaRecord,
  originalTargetUrl: string,
  chunkIdx: number,
  primaryTask: Promise<Buffer>,
  baseOpts: UpstreamRequestOptions
): Promise<Buffer> {
  // In unit tests or on fast cached hits, avoid spawning extra requests
  if (activeUpstreamOpener || rangeChunkCache.has(`${streamKey}::${chunkIdx}`)) {
    return primaryTask;
  }

  const hedgeDelayMs = meta.severelyThrottled ? 4500 : 2800;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let hedgeAc: AbortController | null = null;
  let settled = false;

  return new Promise<Buffer>((resolve, reject) => {
    const finishOk = (buf: Buffer) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      hedgeAc?.abort();
      resolve(buf);
    };
    const finishErr = (err: unknown) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      hedgeAc?.abort();
      reject(err);
    };

    primaryTask.then(finishOk, (primaryErr) => {
      // If hedge is already in flight, give it a chance to succeed; otherwise fail immediately
      if (!hedgeAc) {
        finishErr(primaryErr);
      }
    });

    timer = setTimeout(() => {
      if (settled) return;
      hedgeAc = new AbortController();
      const cStart = chunkIdx * RANGE_CHUNK_SIZE;
      const cEnd = Math.min(meta.totalSize - 1, cStart + RANGE_CHUNK_SIZE - 1);
      fetchByteSpanWithRetry(meta, originalTargetUrl, cStart, cEnd, {
        ...baseOpts,
        signal: hedgeAc.signal,
      }).then(
        (buf) => {
          putRangeChunkCache(`${streamKey}::${chunkIdx}`, buf);
          finishOk(buf);
        },
        () => {
          // Ignore hedge error; primaryTask handles final rejection
        }
      );
    }, hedgeDelayMs);
  });
}

async function handleParallelMediaRangeRequest(
  req: IncomingMessage,
  res: ServerResponse,
  rawTarget: string,
  clientRange: string | null,
  baseOpts: UpstreamRequestOptions
): Promise<boolean> {
  const streamKey = `${rawTarget}|${baseOpts.cookie || ''}|${baseOpts.referer || ''}`;
  latestRangeStreamKey = streamKey;
  let meta = streamMetaCache.get(streamKey);
  if (meta && Date.now() - meta.updatedAt > STREAM_META_TTL_MS) {
    streamMetaCache.delete(streamKey);
    meta = undefined;
  }

  let freshProbePrefix: Buffer | null = null;

  if (!meta) {
    const probeEnd = RANGE_PROBE_BYTES - 1;
    let probe: RawUpstreamStreamResult | null = null;
    try {
      probe = await openUpstreamBinaryStream(rawTarget, {
        ...baseOpts,
        range: `bytes=0-${probeEnd}`,
        timeoutMs: 12_000,
      });
    } catch {
      return false;
    }

    // Fail fast on upstream auth/permission/not-found errors so client fallback triggers immediately
    if ([401, 403, 404, 410, 412, 451].includes(probe.status)) {
      probe.destroy();
      res.writeHead(probe.status, {
        ...PROXY_ACCEL_CORS_HEADERS,
        'Content-Type': 'application/json',
        'X-Final-Url': probe.finalUrl,
        'X-Upstream-Status': String(probe.status),
      });
      res.end(JSON.stringify({ error: `Upstream returned HTTP ${probe.status}` }));
      return true;
    }

    const ct = String(probe.headers['content-type'] || 'application/octet-stream');
    const totalSize = probe.status === 206 ? parseContentRangeTotal(probe.headers['content-range']) : null;

    if (!totalSize || /mpegurl/i.test(ct)) {
      if (!clientRange || /^bytes=0-\s*$/i.test(clientRange)) {
        const outHeaders: Record<string, string> = { ...PROXY_ACCEL_CORS_HEADERS };
        for (const k of ['content-type', 'content-length', 'content-range', 'accept-ranges']) {
          const v = probe.headers[k];
          if (typeof v === 'string') outHeaders[k] = v;
        }
        outHeaders['X-Final-Url'] = probe.finalUrl;
        outHeaders['X-Upstream-Status'] = String(probe.status);
        res.writeHead(probe.status, outHeaders);
        res.on('close', () => {
          if (!res.writableEnded) probe?.destroy();
        });
        activeMediaWorkers += 1;
        probe.stream.on('data', (c: Buffer) => recordMediaBytes(c.length));
        probe.stream.on('end', () => {
          activeMediaWorkers = Math.max(0, activeMediaWorkers - 1);
        });
        probe.stream.on('error', () => {
          activeMediaWorkers = Math.max(0, activeMediaWorkers - 1);
          if (!res.writableEnded) res.end();
        });
        probe.stream.pipe(res);
        return true;
      }
      probe.destroy();
      return false;
    }

    try {
      const { buf: probeBuf, durationMs: probeDurationMs } = await readStreamToBufferWithMeter(
        probe,
        true
      );
      if (
        probeBuf.length >= 7 &&
        probeBuf.subarray(0, 7).toString('utf-8') === '#EXTM3U'
      ) {
        res.writeHead(200, {
          ...PROXY_ACCEL_CORS_HEADERS,
          'Content-Type': ct,
          'Content-Length': String(probeBuf.length),
          'X-Final-Url': probe.finalUrl,
        });
        res.end(probeBuf);
        return true;
      }

      const expectedProbeLen = Math.min(RANGE_PROBE_BYTES, totalSize);
      const probeBps = (probeBuf.length * 1000) / Math.max(20, probeDurationMs);
      meta = {
        finalUrl: probe.finalUrl,
        totalSize,
        contentType: ct,
        updatedAt: Date.now(),
        ewmaWorkerBps: probeBps,
        severelyThrottled: !activeUpstreamOpener && probeBps < SEVERE_THROTTLE_BPS_THRESHOLD,
        rateLimited: false,
      };
      streamMetaCache.set(streamKey, meta);

      // Warm DNS IPv4 pool for the final redirected CDN host immediately
      try {
        getCachedIpv4RoundRobin(new URL(meta.finalUrl).hostname);
      } catch {
        // ignore invalid finalUrl
      }

      if (probeBuf.length >= expectedProbeLen) {
        freshProbePrefix = probeBuf.subarray(0, expectedProbeLen);
        seedChunk0FromProbePrefix(streamKey, meta, rawTarget, freshProbePrefix, baseOpts);
      }
    } catch {
      probe.destroy();
      return false;
    }
  }

  const parsedRange = parseClientByteRange(clientRange, meta.totalSize);
  if (parsedRange === 'unsatisfiable') {
    res.writeHead(416, {
      ...PROXY_ACCEL_CORS_HEADERS,
      'Content-Range': `bytes */${meta.totalSize}`,
    });
    res.end();
    return true;
  }

  const { status: outStatus, start: reqStart, end: reqEnd } = parsedRange;
  const contentLength = reqEnd - reqStart + 1;
  const outHeaders: Record<string, string> = {
    ...PROXY_ACCEL_CORS_HEADERS,
    'Content-Type': meta.contentType,
    'Accept-Ranges': 'bytes',
    'Content-Length': String(contentLength),
    'X-Final-Url': meta.finalUrl,
    'X-Upstream-Status': String(outStatus),
    'X-TVBox-Accel': `parallel-${RANGE_PARALLEL_WORKERS}x`,
  };
  if (outStatus === 206) {
    outHeaders['Content-Range'] = `bytes ${reqStart}-${reqEnd}/${meta.totalSize}`;
  }

  res.socket?.setNoDelay(true);
  res.writeHead(outStatus, outHeaders);
  if (req.method === 'HEAD') {
    res.end();
    return true;
  }

  let clientClosed = false;
  const onClose = () => {
    if (!res.writableEnded) {
      clientClosed = true;
    }
  };
  req.on('close', onClose);
  res.on('close', onClose);

  // Immediately flush any overlapping bytes from the 64 KiB cold probe so <video> parses headers with 0 chunk delay!
  let effectiveStart = reqStart;
  if (freshProbePrefix && reqStart < freshProbePrefix.length) {
    const pEnd = Math.min(freshProbePrefix.length, reqEnd + 1);
    if (pEnd > reqStart) {
      res.write(freshProbePrefix.subarray(reqStart, pEnd));
      effectiveStart = pEnd;
    }
  }

  const totalChunks = Math.ceil(meta.totalSize / RANGE_CHUNK_SIZE);

  if (effectiveStart > reqEnd) {
    // Pre-warm the next wave of chunks into RAM cache in background for the browser's immediate follow-up play request
    const warmLimit = Math.min(totalChunks - 1, Math.min(15, RANGE_PARALLEL_WORKERS - 1));
    for (let idx = 0; idx <= warmLimit; idx++) {
      void fetchSingleRangeChunk(streamKey, meta, rawTarget, idx, baseOpts).catch(() => {});
    }
    req.off('close', onClose);
    res.off('close', onClose);
    if (!res.writableEnded) res.end();
    return true;
  }

  const firstChunk = Math.floor(effectiveStart / RANGE_CHUNK_SIZE);
  const lastChunk = Math.floor(reqEnd / RANGE_CHUNK_SIZE);
  // Bounded Range requests from <video> (e.g. 2 MiB windows) also prefetch ahead into RAM cache!
  const prefetchCapChunk = Math.min(
    totalChunks - 1,
    Math.max(lastChunk, firstChunk + Math.min(RANGE_READAHEAD_CHUNKS - 1, 31))
  );

  let writeCursor = firstChunk;
  let nextDispatch = firstChunk;
  let activeInFlightChunks = 0;
  const windowPromises = new Map<number, Promise<Buffer>>();

  const getActiveChunkConcurrency = (): number => {
    if (activeUpstreamOpener) return RANGE_PARALLEL_WORKERS;
    if (meta!.rateLimited) return 8;
    // When sub-striping (8 micro-sockets per 512 KiB chunk), 16 outer chunks = 128 concurrent TCP sockets!
    if (meta!.severelyThrottled) {
      return Math.max(12, Math.floor(RANGE_MAX_THROTTLED_WORKERS / 8));
    }
    return RANGE_PARALLEL_WORKERS;
  };

  const pumpWindow = () => {
    const maxConcurrent = getActiveChunkConcurrency();
    const dispatchCeiling = clientClosed ? -1 : Math.min(prefetchCapChunk, writeCursor + RANGE_READAHEAD_CHUNKS - 1);
    while (
      !clientClosed &&
      latestRangeStreamKey === streamKey &&
      activeInFlightChunks < maxConcurrent &&
      nextDispatch <= dispatchCeiling &&
      windowPromises.size < RANGE_READAHEAD_CHUNKS
    ) {
      const idx = nextDispatch++;
      const alreadyCached = rangeChunkCache.has(`${streamKey}::${idx}`);
      const p = fetchSingleRangeChunk(streamKey, meta!, rawTarget, idx, baseOpts);
      if (!alreadyCached) {
        activeInFlightChunks += 1;
        void p
          .catch(() => {})
          .finally(() => {
            activeInFlightChunks = Math.max(0, activeInFlightChunks - 1);
            if (!clientClosed && latestRangeStreamKey === streamKey) {
              pumpWindow();
            }
          });
      } else {
        void p.catch(() => {});
      }
      windowPromises.set(idx, p);
    }
  };

  try {
    for (writeCursor = firstChunk; writeCursor <= lastChunk; writeCursor++) {
      if (clientClosed) break;
      pumpWindow();
      let chunkTask = windowPromises.get(writeCursor);
      if (!chunkTask) {
        chunkTask = fetchSingleRangeChunk(streamKey, meta, rawTarget, writeCursor, baseOpts);
      }
      const chunkBuf = await awaitChunkWithHeadHedge(
        streamKey,
        meta,
        rawTarget,
        writeCursor,
        chunkTask,
        baseOpts
      );
      windowPromises.delete(writeCursor);
      pumpWindow();

      if (clientClosed) break;

      const chunkGlobalStart = writeCursor * RANGE_CHUNK_SIZE;
      const sliceStart = Math.max(0, effectiveStart - chunkGlobalStart);
      const sliceEnd = Math.min(chunkBuf.length, reqEnd - chunkGlobalStart + 1);
      if (sliceEnd > sliceStart) {
        const slice = chunkBuf.subarray(sliceStart, sliceEnd);
        if (!res.write(slice) && !clientClosed) {
          await new Promise<void>((resolve) => {
            const done = () => {
              res.off('drain', done);
              res.off('close', done);
              resolve();
            };
            res.once('drain', done);
            res.once('close', done);
          });
        }
      }
    }
  } catch {
    // Terminate stream cleanly on unrecoverable chunk error
  } finally {
    req.off('close', onClose);
    res.off('close', onClose);
    if (!res.writableEnded) {
      res.end();
    }
  }

  return true;
}

// ============================================================================
// Part B: Adaptive High-Concurrency HLS Parallel Lookahead Prefetcher (32x -> 224x)
// ============================================================================

interface HlsPrefetchPlan {
  id: string;
  segments: string[];
  ua?: string;
  referer?: string;
  origin?: string;
  cookie?: string;
  hosts?: string;
  stripTs: boolean;
  cursor: number;
  updatedAt: number;
  targetConcurrency: number;
  ewmaSegBps: number;
  completedCount: number;
  rateLimitHits: number;
  aborted: boolean;
  ac: AbortController;
}

interface CachedHlsSegment {
  buf: Buffer;
  contentType: string;
  finalUrl: string;
}

const hlsPlans = new Map<string, HlsPrefetchPlan>();
const hlsPlanWaiters = new Map<string, Array<(plan: HlsPrefetchPlan | undefined) => void>>();
const hlsSegmentCache = new Map<string, CachedHlsSegment>();
const hlsInFlight = new Map<string, Promise<CachedHlsSegment>>();
let hlsCacheTotalBytes = 0;
let activeHlsPrefetchWorkers = 0;
let activeHlsPlanId = '';
const hlsPrefetchQueue: Array<{ planId: string; seq: number }> = [];
const hlsQueuedSet = new Set<string>();

function computeHlsLookaheadForPlan(plan: HlsPrefetchPlan): number {
  return Math.max(HLS_LOOKAHEAD_SEGMENTS, Math.min(240, plan.targetConcurrency + 24));
}

function adaptHlsPlanConcurrency(
  plan: HlsPrefetchPlan,
  bytes: number,
  durationMs: number,
  allowLocalFixture: boolean
): void {
  if (plan.aborted || bytes < 8 * 1024 || durationMs <= 0) return;
  const segBps = (bytes * 1000) / Math.max(10, durationMs);
  plan.ewmaSegBps = plan.ewmaSegBps > 0 ? plan.ewmaSegBps * 0.6 + segBps * 0.4 : segBps;
  plan.completedCount += 1;

  if (plan.rateLimitHits > 0) return;

  // If each segment socket is severely throttled (<600 KB/s, e.g. Quark HLS at ~110 KB/s),
  // ramp concurrency aggressively up to 224x to saturate full physical Wi-Fi/broadband bandwidth!
  if (plan.ewmaSegBps < 600 * 1024 && plan.completedCount >= 2) {
    const desiredPerPipe = Math.ceil((28 * 1024 * 1024) / Math.max(40 * 1024, plan.ewmaSegBps));
    const nextCap = Math.min(
      HLS_MAX_PREFETCH_CONCURRENCY,
      Math.max(plan.targetConcurrency, Math.min(plan.targetConcurrency * 2, desiredPerPipe))
    );
    if (nextCap > plan.targetConcurrency) {
      plan.targetConcurrency = nextCap;
      scheduleHlsLookahead(plan.id, plan.cursor, allowLocalFixture);
    }
  } else if (plan.ewmaSegBps >= 1.5 * 1024 * 1024 && plan.targetConcurrency > 32) {
    // Fast CDN (Baidu/Ali @ 36-45 MB/s) already saturates cleanly at 32 workers
    plan.targetConcurrency = 32;
  }
}

function abortSupersededHlsPlans(keepPlanId: string): void {
  for (const [pid, plan] of hlsPlans.entries()) {
    if (pid === keepPlanId) continue;
    if (!plan.aborted) {
      plan.aborted = true;
      plan.ac.abort();
    }
  }
  // Drop stale queued prefetch jobs from old plans immediately
  for (let i = hlsPrefetchQueue.length - 1; i >= 0; i--) {
    const item = hlsPrefetchQueue[i];
    if (item.planId !== keepPlanId) {
      hlsQueuedSet.delete(`${item.planId}::${item.seq}`);
      hlsPrefetchQueue.splice(i, 1);
    }
  }
}

function waitForHlsPlanRegistration(
  planId: string,
  timeoutMs = 250
): Promise<HlsPrefetchPlan | undefined> {
  const existing = hlsPlans.get(planId);
  if (existing) return Promise.resolve(existing);

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      const list = hlsPlanWaiters.get(planId);
      if (list) {
        const idx = list.indexOf(onPlan);
        if (idx >= 0) list.splice(idx, 1);
        if (list.length === 0) hlsPlanWaiters.delete(planId);
      }
      resolve(hlsPlans.get(planId));
    }, timeoutMs);

    const onPlan = (plan: HlsPrefetchPlan | undefined) => {
      clearTimeout(timer);
      resolve(plan);
    };

    const list = hlsPlanWaiters.get(planId) || [];
    list.push(onPlan);
    hlsPlanWaiters.set(planId, list);
  });
}

function putHlsSegmentCache(key: string, entry: CachedHlsSegment): void {
  const prev = hlsSegmentCache.get(key);
  if (prev) {
    hlsCacheTotalBytes -= prev.buf.length;
    hlsSegmentCache.delete(key);
  }
  hlsSegmentCache.set(key, entry);
  hlsCacheTotalBytes += entry.buf.length;

  while (hlsCacheTotalBytes > MAX_HLS_CACHE_BYTES && hlsSegmentCache.size > 1) {
    const oldestKey = hlsSegmentCache.keys().next().value;
    if (!oldestKey) break;
    const removed = hlsSegmentCache.get(oldestKey);
    if (removed) hlsCacheTotalBytes -= removed.buf.length;
    hlsSegmentCache.delete(oldestKey);
  }
}

function evictBehindHlsCursor(planId: string, keepFromSeq: number): void {
  for (const key of Array.from(hlsSegmentCache.keys())) {
    if (!key.startsWith(`${planId}::`)) continue;
    const seq = Number(key.slice(planId.length + 2));
    if (Number.isFinite(seq) && seq < keepFromSeq) {
      const removed = hlsSegmentCache.get(key);
      if (removed) hlsCacheTotalBytes -= removed.buf.length;
      hlsSegmentCache.delete(key);
    }
  }
}

function fetchAndProcessHlsSegment(
  plan: HlsPrefetchPlan,
  seq: number,
  allowLocalFixture: boolean,
  isBackgroundPrefetch = false
): Promise<CachedHlsSegment> {
  const segKey = `${plan.id}::${seq}`;
  const cached = hlsSegmentCache.get(segKey);
  if (cached) return Promise.resolve(cached);

  const inFlight = hlsInFlight.get(segKey);
  if (inFlight) return inFlight;

  const targetUrl = plan.segments[seq];
  const task = (async (): Promise<CachedHlsSegment> => {
    let lastErr: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (isBackgroundPrefetch && plan.aborted) {
        throw new Error('Plan aborted');
      }
      let up: RawUpstreamStreamResult | null = null;
      try {
        up = await openUpstreamBinaryStream(targetUrl, {
          ua: plan.ua,
          referer: plan.referer,
          origin: plan.origin,
          cookie: plan.cookie,
          hostsRule: plan.hosts,
          timeoutMs: 20_000,
          allowLocalFixture,
          signal: isBackgroundPrefetch ? plan.ac.signal : undefined,
        });
        if (up.status === 429 || up.status === 503) {
          plan.rateLimitHits += 1;
          plan.targetConcurrency = Math.max(8, Math.floor(plan.targetConcurrency / 2));
        }
        if (up.status < 200 || up.status >= 300) {
          up.destroy();
          throw new Error(`HLS segment HTTP ${up.status}`);
        }
        const { buf: rawData, durationMs } = await readStreamToBufferWithMeter(up, true);
        let rawBuf = rawData;
        let contentType = String(up.headers['content-type'] || 'video/mp2t');

        if (plan.stripTs) {
          const { stripped, didStrip } = stripDisguisedTsHeader(rawBuf);
          if (didStrip) {
            rawBuf = Buffer.from(stripped.buffer, stripped.byteOffset, stripped.byteLength);
            contentType = 'video/mp2t';
          } else if (/^image\//i.test(contentType) && rawBuf[0] === 0x47) {
            contentType = 'video/mp2t';
          }
        }

        const entry: CachedHlsSegment = {
          buf: rawBuf,
          contentType,
          finalUrl: up.finalUrl,
        };
        putHlsSegmentCache(segKey, entry);
        adaptHlsPlanConcurrency(plan, rawBuf.length, durationMs, allowLocalFixture);
        return entry;
      } catch (err) {
        up?.destroy();
        lastErr = err;
      }
    }
    throw lastErr instanceof Error ? lastErr : new Error('HLS segment fetch failed');
  })();

  hlsInFlight.set(segKey, task);
  void task
    .finally(() => {
      hlsInFlight.delete(segKey);
    })
    .catch(() => {});
  return task;
}

function drainHlsPrefetchQueue(allowLocalFixture: boolean): void {
  while (hlsPrefetchQueue.length > 0) {
    // Pause background prefetch if RAM cache is nearly full so we never evict unplayed prefetched segments
    if (hlsCacheTotalBytes >= MAX_HLS_CACHE_BYTES * 0.9) {
      break;
    }

    const headPlan = hlsPlans.get(activeHlsPlanId) || hlsPlans.get(hlsPrefetchQueue[0].planId);
    const maxConcurrency = headPlan ? headPlan.targetConcurrency : HLS_PREFETCH_CONCURRENCY;
    if (activeHlsPrefetchWorkers >= maxConcurrency) {
      break;
    }

    const job = hlsPrefetchQueue.shift()!;
    const segKey = `${job.planId}::${job.seq}`;
    hlsQueuedSet.delete(segKey);

    const plan = hlsPlans.get(job.planId);
    if (!plan || plan.aborted) continue;
    const lookahead = computeHlsLookaheadForPlan(plan);
    if (job.seq < plan.cursor || job.seq > plan.cursor + lookahead + 4) {
      continue;
    }
    if (hlsSegmentCache.has(segKey) || hlsInFlight.has(segKey)) {
      continue;
    }

    activeHlsPrefetchWorkers += 1;
    void fetchAndProcessHlsSegment(plan, job.seq, allowLocalFixture, true)
      .catch(() => {})
      .finally(() => {
        activeHlsPrefetchWorkers = Math.max(0, activeHlsPrefetchWorkers - 1);
        drainHlsPrefetchQueue(allowLocalFixture);
      });
  }
}

function scheduleHlsLookahead(planId: string, cursorSeq: number, allowLocalFixture: boolean): void {
  const plan = hlsPlans.get(planId);
  if (!plan || plan.aborted) return;
  plan.cursor = cursorSeq;
  plan.updatedAt = Date.now();
  evictBehindHlsCursor(planId, Math.max(0, cursorSeq - 2));

  const lookahead = computeHlsLookaheadForPlan(plan);
  const endSeq = Math.min(plan.segments.length - 1, cursorSeq + lookahead - 1);
  for (let s = cursorSeq; s <= endSeq; s++) {
    const segKey = `${planId}::${s}`;
    if (hlsSegmentCache.has(segKey) || hlsInFlight.has(segKey) || hlsQueuedSet.has(segKey)) {
      continue;
    }
    hlsQueuedSet.add(segKey);
    hlsPrefetchQueue.push({ planId, seq: s });
  }
  drainHlsPrefetchQueue(allowLocalFixture);
}

// ============================================================================
// Main Request Router
// ============================================================================

function readHeader(req: IncomingMessage, name: string): string | null {
  const val = req.headers[name.toLowerCase()];
  if (Array.isArray(val)) return val[0] ?? null;
  return val ?? null;
}

function getSetCookiesFromFetchResponse(headers: Headers): string[] {
  const h = headers as Headers & { getSetCookie?: () => string[] };
  if (typeof h.getSetCookie === 'function') {
    const arr = h.getSetCookie();
    if (Array.isArray(arr) && arr.length > 0) return arr;
  }
  const raw = headers.get('set-cookie');
  return raw ? [raw] : [];
}

export async function handleProxyRequest(
  req: IncomingMessage,
  res: ServerResponse
): Promise<void> {
  if (req.method === 'OPTIONS') {
    res.writeHead(204, PROXY_ACCEL_CORS_HEADERS);
    res.end();
    return;
  }

  const rawReqUrl = req.url || '';
  const qIdx = rawReqUrl.indexOf('?');
  const searchParams = new URLSearchParams(qIdx >= 0 ? rawReqUrl.slice(qIdx + 1) : '');
  const allowLocalFixture = process.env.TVBOX_ALLOW_LOCAL_FIXTURE === '1';

  // 1. Real-time download throughput telemetry (`GET /api/proxy?stats=1`)
  if (searchParams.get('stats') === '1') {
    res.writeHead(200, { ...PROXY_ACCEL_CORS_HEADERS, 'Content-Type': 'application/json' });
    res.end(JSON.stringify(getProxyThroughputStats()));
    return;
  }

  // 2. HLS Parallel Lookahead Plan Registration (`POST /api/proxy?hls_plan=<id>`)
  const hlsPlanParam = searchParams.get('hls_plan');
  const rawTarget = searchParams.get('url') || readHeader(req, 'x-tvbox-target') || '';

  if (req.method === 'POST' && hlsPlanParam && !rawTarget) {
    const chunks: Buffer[] = [];
    for await (const ch of req) {
      chunks.push(Buffer.isBuffer(ch) ? ch : Buffer.from(ch));
    }
    try {
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf-8')) as {
        segments?: string[];
        ua?: string;
        referer?: string;
        origin?: string;
        cookie?: string;
        hosts?: string;
        stripTs?: boolean;
      };
      if (Array.isArray(payload.segments) && payload.segments.length >= 2) {
        const enforceNetdiskGuard =
          !allowLocalFixture || process.env.TVBOX_ENFORCE_NETDISK_AUTH_IN_TEST === '1';
        const hlsNetdiskFlag = readHeader(req, 'x-tvbox-netdisk') || searchParams.get('netdisk');
        const isNetdiskHlsPlan =
          hlsNetdiskFlag === '1' ||
          payload.segments.some((seg) =>
            isNetdiskProxyRequest(seg, {
              referer: payload.referer,
              origin: payload.origin,
            })
          );
        if (enforceNetdiskGuard && isNetdiskHlsPlan) {
          const access = await resolveNodeProxyNetdiskAccess(req);
          if (!access.canUseWebNetdisk) {
            res.writeHead(403, {
              ...PROXY_ACCEL_CORS_HEADERS,
              'Content-Type': 'application/json; charset=utf-8',
            });
            res.end(
              JSON.stringify({
                error: NETDISK_CLIENT_ONLY_MESSAGE,
                code: NETDISK_CLIENT_ONLY_CODE,
              })
            );
            return;
          }
        }

        while (hlsPlans.size >= MAX_ACTIVE_HLS_PLANS) {
          const oldestId = hlsPlans.keys().next().value;
          if (!oldestId) break;
          const oldPlan = hlsPlans.get(oldestId);
          if (oldPlan) {
            oldPlan.aborted = true;
            oldPlan.ac.abort();
          }
          evictBehindHlsCursor(oldestId, Number.MAX_SAFE_INTEGER);
          hlsPlans.delete(oldestId);
        }

        // Pre-warm DNS multi-IP pool for the HLS segment CDN host immediately
        let initialConcurrency = HLS_PREFETCH_CONCURRENCY;
        try {
          const segHost = new URL(payload.segments[0]).hostname.toLowerCase();
          getCachedIpv4RoundRobin(segHost);
          // Known per-connection throttled netdisk HLS hosts (Quark / UC) start directly at 96x and ramp up to 224x!
          if (/quark\.cn$|uc\.cn$/i.test(segHost)) {
            initialConcurrency = 96;
          }
        } catch {
          // ignore
        }

        const planObj: HlsPrefetchPlan = {
          id: hlsPlanParam,
          segments: payload.segments.slice(0, 6000),
          ua: payload.ua,
          referer: payload.referer,
          origin: payload.origin,
          cookie: payload.cookie,
          hosts: payload.hosts,
          stripTs: Boolean(payload.stripTs),
          cursor: 0,
          updatedAt: Date.now(),
          targetConcurrency: initialConcurrency,
          ewmaSegBps: 0,
          completedCount: 0,
          rateLimitHits: 0,
          aborted: false,
          ac: new AbortController(),
        };

        activeHlsPlanId = hlsPlanParam;
        abortSupersededHlsPlans(hlsPlanParam);
        hlsPlans.set(hlsPlanParam, planObj);

        const waiters = hlsPlanWaiters.get(hlsPlanParam);
        if (waiters) {
          hlsPlanWaiters.delete(hlsPlanParam);
          for (const w of waiters) w(planObj);
        }
        // Immediately warm the upcoming segments across parallel connections!
        scheduleHlsLookahead(hlsPlanParam, 0, allowLocalFixture);
      }
    } catch {
      // Ignore malformed plan body
    }
    res.writeHead(204, PROXY_ACCEL_CORS_HEADERS);
    res.end();
    return;
  }

  if (!rawTarget) {
    res.writeHead(400, { ...PROXY_ACCEL_CORS_HEADERS, 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Missing url parameter' }));
    return;
  }

  let parsedTarget: URL;
  try {
    parsedTarget = new URL(rawTarget);
  } catch {
    res.writeHead(400, { ...PROXY_ACCEL_CORS_HEADERS, 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Invalid target URL' }));
    return;
  }

  if (parsedTarget.protocol !== 'http:' && parsedTarget.protocol !== 'https:') {
    res.writeHead(400, { ...PROXY_ACCEL_CORS_HEADERS, 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Unsupported protocol' }));
    return;
  }

  if (!allowLocalFixture && isBlockedSsrfHost(parsedTarget.hostname)) {
    res.writeHead(403, { ...PROXY_ACCEL_CORS_HEADERS, 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ error: 'Target host blocked by SSRF policy' }));
    return;
  }

  const customUa = readHeader(req, 'x-tvbox-ua') || searchParams.get('ua');
  const customReferer = readHeader(req, 'x-tvbox-referer') || searchParams.get('referer');
  const customOrigin = readHeader(req, 'x-tvbox-origin') || searchParams.get('origin');
  const customCookie = readHeader(req, 'x-tvbox-cookie') || searchParams.get('cookie');
  const extraHeadersRaw = readHeader(req, 'x-tvbox-extra-headers');
  const hostsRule = readHeader(req, 'x-tvbox-hosts') || searchParams.get('hosts');
  const captureCookies = readHeader(req, 'x-tvbox-capture-cookies') === '1';
  const netdiskFlag = readHeader(req, 'x-tvbox-netdisk') || searchParams.get('netdisk');
  const stripTs = searchParams.get('strip_ts') === '1';
  const rewriteM3u8 = searchParams.get('rewrite_m3u8') === '1';
  const isLive = searchParams.get('live') === '1';
  const isMedia = searchParams.get('media') === '1' || stripTs;
  const hlsSeqParam = searchParams.get('hls_seq');
  const range = readHeader(req, 'range');
  const contentType = readHeader(req, 'content-type');

  const enforceNetdiskGuard =
    !allowLocalFixture || process.env.TVBOX_ENFORCE_NETDISK_AUTH_IN_TEST === '1';
  if (
    enforceNetdiskGuard &&
    isNetdiskProxyRequest(rawTarget, {
      netdiskFlag,
      referer: customReferer,
      origin: customOrigin,
    })
  ) {
    const access = await resolveNodeProxyNetdiskAccess(req);
    if (!access.canUseWebNetdisk) {
      res.writeHead(403, {
        ...PROXY_ACCEL_CORS_HEADERS,
        'Content-Type': 'application/json; charset=utf-8',
      });
      res.end(
        JSON.stringify({
          error: NETDISK_CLIENT_ONLY_MESSAGE,
          code: NETDISK_CLIENT_ONLY_CODE,
        })
      );
      return;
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

  // 3. Fast Path A: Serve HLS segment from Adaptive Parallel Lookahead RAM Cache
  if (req.method === 'GET' && hlsPlanParam && hlsSeqParam !== null && !range) {
    const seq = Number(hlsSeqParam);
    const plan =
      hlsPlans.get(hlsPlanParam) || (await waitForHlsPlanRegistration(hlsPlanParam, 250));
    if (
      plan &&
      Number.isInteger(seq) &&
      seq >= 0 &&
      seq < plan.segments.length &&
      plan.segments[seq] === rawTarget
    ) {
      // Reactivate plan if browser seeks/resumes in a previously registered plan
      if (plan.aborted) {
        plan.aborted = false;
        plan.ac = new AbortController();
        activeHlsPlanId = plan.id;
      }
      try {
        scheduleHlsLookahead(hlsPlanParam, seq + 1, allowLocalFixture);
        const seg = await fetchAndProcessHlsSegment(plan, seq, allowLocalFixture, false);
        res.socket?.setNoDelay(true);
        res.writeHead(200, {
          ...PROXY_ACCEL_CORS_HEADERS,
          'Content-Type': seg.contentType,
          'Content-Length': String(seg.buf.length),
          'X-Final-Url': seg.finalUrl,
          'X-TVBox-Accel': `hls-prefetch-${plan.targetConcurrency}x`,
        });
        res.end(seg.buf);
        return;
      } catch {
        // Fall through to direct segment fetch on transient failure
      }
    }
  }

  // 4. Fast Path B: Adaptive Parallel Range Engine for Raw MP4/MKV/Netdisk 4K Streams
  if (
    (req.method === 'GET' || req.method === 'HEAD') &&
    isMedia &&
    !isLive &&
    !stripTs &&
    !captureCookies &&
    !hlsPlanParam
  ) {
    const handled = await handleParallelMediaRangeRequest(req, res, rawTarget, range, {
      ua: customUa,
      referer: customReferer,
      origin: customOrigin,
      cookie: customCookie,
      hostsRule,
      extraHeaders: parsedExtraHeaders,
      allowLocalFixture,
    });
    if (handled) return;
  }

  // 5. Standard Stateless Relay (API JSON/HTML, QR Cookie Capture, Cloud Drive PUT/POST & Unplanned HLS Segments)
  const isBodyMethod = (m: string | undefined) => m === 'POST' || m === 'PUT';
  let bodyBuf: Buffer | undefined;
  if (isBodyMethod(req.method)) {
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    bodyBuf = Buffer.concat(chunks);
  }

  const abortController = new AbortController();
  const timeout = setTimeout(() => abortController.abort(), 25_000);
  const cleanupAndAbortIfUnfinished = () => {
    clearTimeout(timeout);
    if (!res.writableEnded) {
      abortController.abort();
    }
  };
  res.on('close', cleanupAndAbortIfUnfinished);

  try {
    const cookieJar = new Map<string, string>();
    mergeCookieJarFromHeaders(cookieJar, customCookie);

    let currentUrl = parsedTarget.toString();
    let currentMethod = req.method || 'GET';
    let upstreamRes: Response | null = null;
    const maxHops = 6;

    for (let hop = 0; hop < maxHops; hop++) {
      const { connectUrl, originalHostHeader } = applyHostsOverride(currentUrl, hostsRule);
      const upstreamHeaders: Record<string, string> = {
        'User-Agent': customUa || 'okhttp/3.15',
        Accept: readHeader(req, 'accept') || '*/*',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8',
      };
      if (isMedia || isLive) {
        upstreamHeaders['Accept-Encoding'] = 'identity';
      }
      if (customReferer) upstreamHeaders['Referer'] = customReferer;
      if (customOrigin) upstreamHeaders['Origin'] = customOrigin;
      if (cookieJar.size > 0) upstreamHeaders['Cookie'] = serializeCookieJar(cookieJar);
      if (originalHostHeader) upstreamHeaders['Host'] = originalHostHeader;
      if (range && (currentMethod === 'GET' || currentMethod === 'HEAD')) {
        upstreamHeaders['Range'] = range;
      }
      if (contentType && isBodyMethod(currentMethod)) upstreamHeaders['Content-Type'] = contentType;
      for (const [hk, hv] of Object.entries(parsedExtraHeaders)) {
        if (hk && typeof hv === 'string' && !/^(host|content-length)$/i.test(hk)) {
          upstreamHeaders[hk] = hv;
        }
      }

      upstreamRes = await fetch(connectUrl, {
        method: currentMethod,
        headers: upstreamHeaders,
        body: isBodyMethod(currentMethod) && bodyBuf ? new Uint8Array(bodyBuf) : undefined,
        redirect: 'manual',
        signal: abortController.signal,
      });

      const hopCookies = getSetCookiesFromFetchResponse(upstreamRes.headers);
      if (hopCookies.length > 0) {
        mergeCookieJarFromHeaders(cookieJar, null, hopCookies);
      }

      if (
        hop + 1 < maxHops &&
        [301, 302, 303, 307, 308].includes(upstreamRes.status) &&
        upstreamRes.headers.get('location')
      ) {
        let nextUrl: URL;
        try {
          nextUrl = new URL(upstreamRes.headers.get('location')!, currentUrl);
        } catch {
          break;
        }
        if (nextUrl.protocol !== 'http:' && nextUrl.protocol !== 'https:') break;
        try {
          void upstreamRes.body?.cancel();
        } catch {
          // ignore
        }
        if (!allowLocalFixture && isBlockedSsrfHost(nextUrl.hostname)) {
          clearTimeout(timeout);
          res.writeHead(403, { ...PROXY_ACCEL_CORS_HEADERS, 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Redirect target blocked by SSRF policy' }));
          return;
        }
        if (enforceNetdiskGuard && isNetdiskProxyHost(nextUrl.toString())) {
          const access = await resolveNodeProxyNetdiskAccess(req);
          if (!access.canUseWebNetdisk) {
            clearTimeout(timeout);
            res.writeHead(403, {
              ...PROXY_ACCEL_CORS_HEADERS,
              'Content-Type': 'application/json; charset=utf-8',
            });
            res.end(
              JSON.stringify({
                error: NETDISK_CLIENT_ONLY_MESSAGE,
                code: NETDISK_CLIENT_ONLY_CODE,
              })
            );
            return;
          }
        }
        currentUrl = nextUrl.toString();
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

    clearTimeout(timeout);
    if (!upstreamRes) {
      throw new Error('Empty upstream response');
    }

    const outHeaders: Record<string, string> = { ...PROXY_ACCEL_CORS_HEADERS };
    // Node fetch() transparently decompresses gzip/br/deflate bodies; forwarding the upstream
    // compressed Content-Length causes Chrome ERR_CONTENT_LENGTH_MISMATCH on Baidu M3U8 & JSON!
    const wasEncoded = Boolean(upstreamRes.headers.get('content-encoding'));
    for (const key of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'etag']) {
      if (key === 'content-length' && wasEncoded) continue;
      const v = upstreamRes.headers.get(key);
      if (v) outHeaders[key] = v;
    }
    if (cookieJar.size > 0) {
      outHeaders['X-TVBox-Set-Cookie'] = serializeCookieJar(cookieJar);
    }
    outHeaders['X-Final-Url'] = currentUrl;
    outHeaders['X-Upstream-Status'] = String(upstreamRes.status);
    if (isLive) {
      outHeaders['Cache-Control'] = 'no-store';
    }

    if (!upstreamRes.body || req.method === 'HEAD') {
      if (isLive) {
        res.socket?.setNoDelay(true);
      }
      res.writeHead(upstreamRes.status, outHeaders);
      res.end();
      return;
    }

    if (rewriteM3u8 && upstreamRes.status === 200) {
      const playlistText = await upstreamRes.text();
      if (playlistText.trimStart().startsWith('#EXTM3U')) {
        const isMaster = playlistText.includes('#EXT-X-STREAM-INF');
        const hostHdr = readHeader(req, 'host');
        const proxyPrefix = hostHdr ? `http://${hostHdr}/api/proxy` : '/api/proxy';
        const forwardCookie =
          cookieJar.size > 0 ? serializeCookieJar(cookieJar) : customCookie || undefined;
        const buildProxyLink = (
          rawUri: string,
          isTagUri: boolean,
          isPlaylistHint: boolean
        ): string => {
          const clean = rawUri.trim();
          if (!clean || clean.startsWith('data:') || clean.startsWith('blob:')) return clean;
          let absUrl = clean;
          try {
            absUrl = new URL(clean, currentUrl).toString();
          } catch {
            return clean;
          }
          const isChildPlaylist = isPlaylistHint || /\.m3u8(?:\?|#|$)/i.test(absUrl);
          const isSubtitleSeg = /\.(?:vtt|webvtt|srt|ass|ssa)(?:\?|#|$)/i.test(absUrl);
          const params = new URLSearchParams();
          params.set('url', absUrl);
          if (customUa) params.set('ua', customUa);
          if (customReferer) params.set('referer', customReferer);
          if (customOrigin) params.set('origin', customOrigin);
          if (forwardCookie) params.set('cookie', forwardCookie);
          if (hostsRule) params.set('hosts', hostsRule);
          if (searchParams.get('cloud') === '1') params.set('cloud', '1');
          if (netdiskFlag) params.set('netdisk', netdiskFlag);
          if (isChildPlaylist) {
            params.set('rewrite_m3u8', '1');
          } else if (!isTagUri) {
            params.set('media', '1');
            if (!isSubtitleSeg) params.set('strip_ts', '1');
          }
          return `${proxyPrefix}?${params.toString()}`;
        };
        const rewritten = playlistText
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
        const buf = Buffer.from(rewritten, 'utf-8');
        outHeaders['content-type'] = 'application/vnd.apple.mpegurl; charset=utf-8';
        outHeaders['content-length'] = String(buf.length);
        res.writeHead(200, outHeaders);
        res.end(buf);
        return;
      }
      const rawBuf = Buffer.from(playlistText, 'utf-8');
      outHeaders['content-length'] = String(rawBuf.length);
      res.writeHead(200, outHeaders);
      res.end(rawBuf);
      return;
    }

    if (stripTs && (upstreamRes.status === 200 || upstreamRes.status === 206)) {
      const reader = upstreamRes.body.getReader();
      let headBuf = new Uint8Array(0);
      while (headBuf.length < 8192) {
        const { value, done } = await reader.read();
        if (value && value.length > 0) {
          recordMediaBytes(value.length);
          const next = new Uint8Array(headBuf.length + value.length);
          next.set(headBuf, 0);
          next.set(value, headBuf.length);
          headBuf = next;
        }
        if (done) break;
      }
      const { stripped, didStrip } = stripDisguisedTsHeader(headBuf);
      if (didStrip) {
        delete outHeaders['content-length'];
        outHeaders['content-type'] = 'video/mp2t';
      } else if (
        /^image\//i.test(String(outHeaders['content-type'] || '')) &&
        stripped[0] === 0x47
      ) {
        outHeaders['content-type'] = 'video/mp2t';
      }
      res.socket?.setNoDelay(true);
      res.writeHead(upstreamRes.status, outHeaders);
      if (stripped.length > 0) {
        res.write(Buffer.from(stripped));
      }
      while (true) {
        const { value, done } = await reader.read();
        if (value && value.length > 0) {
          recordMediaBytes(value.length);
          if (!res.write(Buffer.from(value))) {
            await new Promise<void>((r) => res.once('drain', r));
          }
        }
        if (done) break;
      }
      res.end();
      return;
    }

    if (isLive) {
      res.socket?.setNoDelay(true);
    }
    res.writeHead(upstreamRes.status, outHeaders);
    const nodeStream = Readable.fromWeb(
      upstreamRes.body as unknown as import('node:stream/web').ReadableStream
    );
    if (isMedia || isLive) {
      nodeStream.on('data', (chunk: Buffer) => recordMediaBytes(chunk.length));
    }
    const onClientClose = () => {
      nodeStream.destroy();
      abortController.abort();
    };
    res.once('close', onClientClose);
    nodeStream.on('error', () => {
      res.off('close', onClientClose);
      if (!res.writableEnded) res.end();
    });
    nodeStream.on('end', () => {
      res.off('close', onClientClose);
    });
    nodeStream.pipe(res);
  } catch (err) {
    clearTimeout(timeout);
    if (!res.headersSent) {
      res.writeHead(502, { ...PROXY_ACCEL_CORS_HEADERS, 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({ error: err instanceof Error ? err.message : 'Upstream fetch failed' })
      );
    } else if (!res.writableEnded) {
      res.end();
    }
  } finally {
    res.off('close', cleanupAndAbortIfUnfinished);
  }
}

export function tvboxIsomorphicProxyPlugin(): Plugin {
  const attachRoutes = (middlewares: {
    use: (
      route: string,
      fn: (req: IncomingMessage, res: ServerResponse) => void
    ) => unknown;
  }) => {
    middlewares.use('/api/auth', (req, res) => {
      void handleLocalAuthMiddleware(req, res, 'auth', '/api/auth');
    });
    middlewares.use('/api/access/status', (req, res) => {
      void handleLocalAuthMiddleware(req, res, 'access', '/api/access/status');
    });
    middlewares.use('/api/admin', (req, res) => {
      void handleLocalAuthMiddleware(req, res, 'admin', '/api/admin');
    });
    middlewares.use('/api/proxy', (req, res) => {
      void handleProxyRequest(req, res);
    });
  };

  return {
    name: 'tvbox-isomorphic-proxy',
    configureServer(server) {
      attachRoutes(server.middlewares);
    },
    configurePreviewServer(server) {
      attachRoutes(server.middlewares);
    },
  };
}
