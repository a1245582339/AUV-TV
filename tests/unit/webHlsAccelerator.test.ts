// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { onRequest as cfProxyOnRequest } from '../../functions/api/proxy';
import {
  consumePrewarmedSegment,
  resetWebHlsAcceleratorCaches,
  stripDisguisedTsHeaderClient,
  tryResolveDirectWebHlsManifest,
  WebHlsPrefetchPool,
} from '../../src/player/webHlsAccelerator';
import {
  fetchProxyThroughputStats,
  registerHlsSegmentPrefetchPlan,
} from '../../src/transport/proxyClient';

function makeValidTsBytes(packets = 4): Uint8Array<ArrayBuffer> {
  const buf = new Uint8Array(new ArrayBuffer(packets * 188));
  for (let i = 0; i < packets; i++) {
    buf[i * 188] = 0x47;
    buf[i * 188 + 1] = i & 0xff;
  }
  return buf;
}

function makeDisguisedPngTsBytes(prefixLen = 40): Uint8Array<ArrayBuffer> {
  const ts = makeValidTsBytes(4);
  const out = new Uint8Array(new ArrayBuffer(prefixLen + ts.length));
  // PNG magic header
  out[0] = 0x89;
  out[1] = 0x50;
  out[2] = 0x4e;
  out[3] = 0x47;
  out.set(ts, prefixLen);
  return out;
}

const SAMPLE_M3U8 = [
  '#EXTM3U',
  '#EXT-X-VERSION:3',
  '#EXT-X-TARGETDURATION:4',
  ...Array.from({ length: 12 }, (_, i) => `#EXTINF:4.0,\nseg_${i}.ts`),
  '#EXT-X-ENDLIST',
].join('\n');

describe('Web HLS Direct-First & Dual-Tier Concurrent Prefetch Accelerator', () => {
  beforeEach(() => {
    resetWebHlsAcceleratorCaches();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('strips disguised PNG/JPG headers before MPEG-TS sync byte 0x47 locally and keeps clean TS zero-copy', () => {
    const clean = makeValidTsBytes(4);
    const cleanRes = stripDisguisedTsHeaderClient(clean.buffer);
    expect(cleanRes.didStrip).toBe(false);
    expect(cleanRes.data).toBe(clean.buffer);

    const disguised = makeDisguisedPngTsBytes(64);
    const stripped = stripDisguisedTsHeaderClient(disguised.buffer);
    expect(stripped.didStrip).toBe(true);
    const view = new Uint8Array(stripped.data);
    expect(view[0]).toBe(0x47);
    expect(view[188]).toBe(0x47);
    expect(view.byteLength).toBe(4 * 188);

    // fMP4 box stays untouched
    const fmp4 = new Uint8Array(64);
    fmp4.set([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70], 0);
    expect(stripDisguisedTsHeaderClient(fmp4.buffer).didStrip).toBe(false);
  });

  it('skips useless POST ?hls_plan and 800ms ?stats=1 Cloudflare polling on Web', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    const planId = registerHlsSegmentPrefetchPlan(
      ['https://cdn.example.com/a.ts', 'https://cdn.example.com/b.ts'],
      { stripTs: true }
    );
    expect(planId).toBeNull();

    const stats = await fetchProxyThroughputStats();
    expect(stats).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('resolves CORS-capable HLS streams directly (0 CF segment proxy), prewarms seg_0, and proxies only non-CORS cross-origin keys', async () => {
    const disguisedFirst = makeDisguisedPngTsBytes(32);
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url === 'https://fast-cdn.example.com/v1/seg_0.ts') {
        return new Response(disguisedFirst, {
          status: 200,
          headers: { 'Content-Type': 'image/png', 'Access-Control-Allow-Origin': '*' },
        });
      }
      if (url === 'https://key-only.other.com/enc.key') {
        throw new TypeError('Failed to fetch (CORS)');
      }
      return new Response('not found', { status: 404 });
    });

    const encryptedM3u8 = [
      '#EXTM3U',
      '#EXT-X-VERSION:3',
      '#EXT-X-KEY:METHOD=AES-128,URI="https://key-only.other.com/enc.key"',
      '#EXTINF:4.0,',
      'seg_0.ts',
      '#EXTINF:4.0,',
      'seg_1.ts',
    ].join('\n');

    const resolved = await tryResolveDirectWebHlsManifest(
      encryptedM3u8,
      'https://fast-cdn.example.com/v1/index.m3u8',
      { ua: 'Mozilla/5.0' }
    );

    expect(resolved).not.toBeNull();
    expect(resolved?.directMode).toBe(true);
    // Heavy .ts segments stay 100% direct (zero /api/proxy detour!)
    expect(resolved?.segmentUrls).toEqual([
      'https://fast-cdn.example.com/v1/seg_0.ts',
      'https://fast-cdn.example.com/v1/seg_1.ts',
    ]);
    // Only the non-CORS cross-origin 16-byte key URI falls back to /api/proxy
    expect(resolved?.manifestText).toContain('/api/proxy?url=https%3A%2F%2Fkey-only.other.com%2Fenc.key');

    // First segment was already downloaded & stripped during probe -> 0ms instant hit!
    const prewarmed = consumePrewarmedSegment('https://fast-cdn.example.com/v1/seg_0.ts');
    expect(prewarmed).not.toBeNull();
    expect(new Uint8Array(prewarmed!)[0]).toBe(0x47);
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    // Second episode from the same origin hits CORS host cache -> 0 probe fetches!
    const resolved2 = await tryResolveDirectWebHlsManifest(
      SAMPLE_M3U8,
      'https://fast-cdn.example.com/v2/index.m3u8'
    );
    expect(resolved2?.directMode).toBe(true);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('caches CORS failure per origin and falls back cleanly without re-probing', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('CORS blocked'));

    const first = await tryResolveDirectWebHlsManifest(
      SAMPLE_M3U8,
      'https://nocors.example.com/v1/index.m3u8'
    );
    expect(first).toBeNull();
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    const second = await tryResolveDirectWebHlsManifest(
      SAMPLE_M3U8,
      'https://nocors.example.com/v2/index.m3u8'
    );
    expect(second).toBeNull();
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  it('enforces dual-tier concurrency (6x direct vs 4x proxy), deduplicates in-flight fetches, and obeys quota brakes & seek aborts', async () => {
    const directManifest = SAMPLE_M3U8.replace(/seg_(\d+)\.ts/g, 'https://direct.example.com/seg_$1.ts');
    const proxyManifest = SAMPLE_M3U8.replace(
      /seg_(\d+)\.ts/g,
      'http://localhost/api/proxy?url=https%3A%2F%2Fproxy.example.com%2Fseg_$1.ts&media=1'
    );

    const pendingResolvers = new Map<string, () => void>();
    const abortedUrls: string[] = [];
    let maxConcurrent = 0;
    let activeNow = 0;
    const requestedUrls: string[] = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = String(input);
      requestedUrls.push(url);
      activeNow += 1;
      maxConcurrent = Math.max(maxConcurrent, activeNow);
      return new Promise<Response>((resolve, reject) => {
        const finish = () => {
          activeNow -= 1;
          resolve(new Response(makeValidTsBytes(4), { status: 200 }));
        };
        init?.signal?.addEventListener(
          'abort',
          () => {
            activeNow -= 1;
            abortedUrls.push(url);
            reject(new DOMException('Aborted', 'AbortError'));
          },
          { once: true }
        );
        pendingResolvers.set(url, finish);
      });
    });

    // 1. Direct mode: allows up to 6 concurrent fetches (seg_0 demand + seg_1..seg_5 prefetch)
    let guard = { paused: false, hidden: false, bufferedAheadSec: 0 };
    const directPool = new WebHlsPrefetchPool({
      manifestText: directManifest,
      directMode: true,
      getPlaybackGuard: () => guard,
    });
    expect(directPool.getLimits().maxConcurrency).toBe(6);
    expect(directPool.getLimits().lookahead).toBe(6);

    const p0 = directPool.fetchForPlayer('https://direct.example.com/seg_0.ts');
    expect(maxConcurrent).toBe(6);

    // Seeking far ahead (seg_10) immediately aborts stale prefetch workers (seg_1..seg_5)
    const p10 = directPool.fetchForPlayer('https://direct.example.com/seg_10.ts');
    expect(abortedUrls.length).toBeGreaterThanOrEqual(4);
    pendingResolvers.get('https://direct.example.com/seg_0.ts')?.();
    pendingResolvers.get('https://direct.example.com/seg_10.ts')?.();
    pendingResolvers.get('https://direct.example.com/seg_11.ts')?.();
    await Promise.all([p0, p10]);
    directPool.destroy();

    // 2. Proxy mode: strictly capped at 4 concurrent & stops prefetching when paused with >=15s buffer or hidden
    requestedUrls.length = 0;
    pendingResolvers.clear();
    maxConcurrent = 0;
    activeNow = 0;
    guard = { paused: true, hidden: false, bufferedAheadSec: 18 };

    const proxyPool = new WebHlsPrefetchPool({
      manifestText: proxyManifest,
      directMode: false,
      getPlaybackGuard: () => guard,
    });
    expect(proxyPool.getLimits().maxConcurrency).toBe(4);
    expect(proxyPool.getLimits().lookahead).toBe(4);

    // Because paused with 18s buffered ahead, ONLY demanded seg_0 is fetched (0 lookahead waste!)
    const pp0 = proxyPool.fetchForPlayer(
      'http://localhost/api/proxy?url=https%3A%2F%2Fproxy.example.com%2Fseg_0.ts&media=1'
    );
    expect(requestedUrls).toHaveLength(1);
    pendingResolvers.get(requestedUrls[0])?.();
    await pp0;

    // Resuming playback lifts brake -> prefetches up to 4 proxy segments
    guard = { paused: false, hidden: false, bufferedAheadSec: 4 };
    proxyPool.resume();
    expect(maxConcurrent).toBe(4);
    expect(requestedUrls).toHaveLength(5); // seg_0 + seg_1..seg_4

    proxyPool.destroy();
  });

  it('auto-falls back from direct to /api/proxy mid-stream on CORS/network failure and switches tier to 4x', async () => {
    const manifest = SAMPLE_M3U8.replace(/seg_(\d+)\.ts/g, 'https://flaky-direct.example.com/seg_$1.ts');
    const seenUrls: string[] = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      seenUrls.push(url);
      if (url.startsWith('https://flaky-direct.example.com/')) {
        throw new TypeError('CORS failed mid-episode');
      }
      return new Response(makeValidTsBytes(4), { status: 200 });
    });

    const modes: string[] = [];
    const pool = new WebHlsPrefetchPool({
      manifestText: manifest,
      directMode: true,
      getPlaybackGuard: () => ({ paused: true, hidden: false, bufferedAheadSec: 20 }),
      onModeChange: (m) => modes.push(m),
    });

    const seg0 = await pool.fetchForPlayer('https://flaky-direct.example.com/seg_0.ts');
    expect(new Uint8Array(seg0)[0]).toBe(0x47);
    expect(seenUrls.some((u) => u.includes('/api/proxy?url=https%3A%2F%2Fflaky-direct.example.com%2Fseg_0.ts'))).toBe(true);

    const seg1 = await pool.fetchForPlayer('https://flaky-direct.example.com/seg_1.ts');
    expect(new Uint8Array(seg1)[0]).toBe(0x47);
    expect(pool.isDirectMode()).toBe(false);
    expect(modes).toEqual(['proxy']);
    expect(pool.getLimits().maxConcurrency).toBe(4);

    pool.destroy();
  });

  it('adds immutable browser Cache-Control on VOD media=1 proxy responses and fast-paths clean TS without buffering 8KB', async () => {
    let pullCount = 0;
    const totalChunks = 25; // 25 * 376 = 9400 bytes (> 8192 bytes)
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pullCount < totalChunks) {
          pullCount += 1;
          controller.enqueue(makeValidTsBytes(2));
        } else {
          controller.close();
        }
      },
    });

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'video/mp2t' },
      })
    );

    const req = new Request(
      'https://auvtv.bbroot.com/api/proxy?url=https%3A%2F%2Fcdn.example.com%2Fseg0.ts&media=1&strip_ts=1'
    );
    const res = await cfProxyOnRequest({ request: req });

    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('public, max-age=1800, immutable');
    // Clean TS fast-path exits immediately after packet #1 (pullCount <= 2 with HWM=1),
    // instead of pulling 22 chunks to fill 8192 bytes before returning Response headers!
    expect(pullCount).toBeLessThanOrEqual(2);
    const body = new Uint8Array(await res.arrayBuffer());
    expect(body.byteLength).toBe(totalChunks * 376);
    expect(body[0]).toBe(0x47);
    expect(body[188]).toBe(0x47);
  });
});
