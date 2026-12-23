import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TvBoxSite } from '../../src/types/tvbox';

const invokeMock = vi.fn();

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => invokeMock(...args),
}));

import {
  coreAes128CbcDecrypt,
  coreNormalizeUrl,
  coreParseLive,
  corePurifyM3u8,
  coreResolveRelativeUrl,
  coreUnwrapSubscription,
  ensureCoreWasm,
  getCoreEngineMode,
  isNativeRustCoreActive,
  isRustWasmActive,
} from '../../src/wasm/coreBridge';
import {
  canUseJavaSpiderForSite,
  decodeJavaSpiderEpisodeUrl,
  encodeJavaSpiderEpisodeUrl,
  javaSpiderDetail,
  javaSpiderHome,
  javaSpiderSearch,
  parseSpiderHeaderField,
  resetJavaSpiderCaches,
  resolveEffectiveJarUrl,
  resolveJavaSpiderPlay,
  setActiveSubscriptionSpider,
} from '../../src/engine/javaSpiderBridge';

describe('Desktop heterogeneous core: Native Rust IPC (no Wasm)', () => {
  beforeEach(() => {
    invokeMock.mockReset();
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = { metadata: {} };
    window.__TVBOX_WASM_ACTIVE__ = undefined;
    window.__TVBOX_CORE_ENGINE__ = undefined;
  });

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  it('bypasses Wasm completely on Tauri Desktop and routes all 6 core functions to native Rust IPC', async () => {
    const mod = await ensureCoreWasm();
    expect(mod).toBeNull();
    expect(isRustWasmActive()).toBe(false);
    expect(isNativeRustCoreActive()).toBe(true);
    expect(getCoreEngineMode()).toBe('native-rust');
    expect(window.__TVBOX_WASM_ACTIVE__).toBe(false);
    expect(window.__TVBOX_CORE_ENGINE__).toBe('native-rust');

    invokeMock
      .mockResolvedValueOnce('http://www.xn--sss604efuw.cc/tv')
      .mockResolvedValueOnce('https://example.com/jar/spider.jar')
      .mockResolvedValueOnce(
        JSON.stringify({ kind: 'single', layers: ['plain_json'], clean_json: '{"sites":[]}' })
      )
      .mockResolvedValueOnce(
        JSON.stringify({ manifest: '#EXTM3U\nhttps://cdn.test/1.ts', removed_segments: 1, total_segments: 1, is_live: false })
      )
      .mockResolvedValueOnce(JSON.stringify([{ name: '央视', channels: [] }]))
      .mockResolvedValueOnce('decrypted-text');

    expect(await coreNormalizeUrl('http://www.饭太硬.cc/tv')).toBe('http://www.xn--sss604efuw.cc/tv');
    expect(await coreResolveRelativeUrl('https://example.com/tv.json', './jar/spider.jar')).toBe(
      'https://example.com/jar/spider.jar'
    );
    const unwrapped = await coreUnwrapSubscription(new Uint8Array([123, 125]));
    expect(unwrapped.kind).toBe('single');
    const purified = await corePurifyM3u8('#EXTM3U\n1.ts', 'https://cdn.test/index.m3u8', ['ad']);
    expect(purified.removed_segments).toBe(1);
    const liveGroups = await coreParseLive('央视,#genre#', 'okhttp/3.15');
    expect(liveGroups[0].name).toBe('央视');
    expect(await coreAes128CbcDecrypt('YWJj', 'k', 'i')).toBe('decrypted-text');

    expect(invokeMock.mock.calls.map((c) => c[0])).toEqual([
      'core_normalize_url',
      'core_resolve_relative_url',
      'core_unwrap_subscription',
      'core_purify_m3u8',
      'core_parse_live',
      'core_aes128_cbc_decrypt',
    ]);
  });
});

describe('Desktop Java spider.jar sidecar bridge', () => {
  const sampleSite: TvBoxSite = {
    key: 'guazi',
    name: '瓜子影视',
    type: 3,
    api: 'csp_GuaZi',
    ext: '',
    capability: 'bridge',
  };

  beforeEach(() => {
    invokeMock.mockReset();
    resetJavaSpiderCaches();
    setActiveSubscriptionSpider('https://example.com/custom_spider.jar;md5;abc123');
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = { metadata: {} };
  });

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    setActiveSubscriptionSpider(undefined);
    resetJavaSpiderCaches();
  });

  it('is strictly disabled on Web runtime', () => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    expect(canUseJavaSpiderForSite(sampleSite)).toBe(false);
  });

  it('resolves per-site jar override over subscription spider and parses stringified/object headers', () => {
    expect(resolveEffectiveJarUrl(sampleSite)).toBe('https://example.com/custom_spider.jar;md5;abc123');
    expect(
      resolveEffectiveJarUrl({ ...sampleSite, jar: 'https://cdn.test/override.jar' })
    ).toBe('https://cdn.test/override.jar');

    const encoded = encodeJavaSpiderEpisodeUrl({
      jarUrl: 'https://example.com/custom_spider.jar',
      api: 'csp_GuaZi',
      ext: '',
      flag: '线路1',
      id: 'vid_999',
    });
    expect(decodeJavaSpiderEpisodeUrl(encoded)).toEqual({
      jarUrl: 'https://example.com/custom_spider.jar',
      api: 'csp_GuaZi',
      ext: '',
      flag: '线路1',
      id: 'vid_999',
    });

    expect(
      parseSpiderHeaderField('{"Referer":"https://api.test","User-Agent":"CustomUA"}')
    ).toEqual({
      Referer: 'https://api.test',
      'User-Agent': 'CustomUA',
    });
    expect(parseSpiderHeaderField({ Origin: 'https://origin.test' })).toEqual({
      Origin: 'https://origin.test',
    });
  });

  it('executes home, search, detail, and play through java_spider_invoke and encodes javaspider episodes', async () => {
    invokeMock
      .mockResolvedValueOnce(
        JSON.stringify({
          ok: true,
          raw: JSON.stringify({
            class: [{ type_id: '1', type_name: '电影' }],
            list: [{ vod_id: '101', vod_name: '庆余年第二季', vod_pic: 'https://img.test/1.jpg' }],
          }),
        })
      )
      .mockResolvedValueOnce(
        JSON.stringify({
          ok: true,
          raw: JSON.stringify({
            list: [{ vod_id: '101', vod_name: '庆余年第二季', vod_pic: 'https://img.test/1.jpg' }],
          }),
        })
      )
      .mockResolvedValueOnce(
        JSON.stringify({
          ok: true,
          raw: JSON.stringify({
            list: [
              {
                vod_id: '101',
                vod_name: '庆余年第二季',
                vod_pic: 'https://img.test/1.jpg',
                vod_play_from: '超清线路',
                vod_play_url: '第01集$ep_001#第02集$ep_002',
              },
            ],
          }),
        })
      )
      .mockResolvedValueOnce(
        JSON.stringify({
          ok: true,
          raw: JSON.stringify({
            url: 'https://stream.test/hls/index.m3u8',
            header: '{"Referer":"https://api.test","User-Agent":"GuaZiUA"}',
            parse: 0,
          }),
        })
      );

    const home = await javaSpiderHome(sampleSite);
    expect(home?.categories).toEqual([{ type_id: '1', type_name: '电影' }]);
    expect(home?.recommend).toHaveLength(1);

    const hits = await javaSpiderSearch(sampleSite, '庆余年');
    expect(hits?.[0].vod_id).toBe('101');

    const detail = await javaSpiderDetail(sampleSite, '101');
    expect(detail?.playLines).toHaveLength(1);
    expect(detail?.playLines[0].episodes[0].url.startsWith('javaspider:')).toBe(true);

    const play = await resolveJavaSpiderPlay(detail!.playLines[0].episodes[0].url);
    expect(play).toEqual({
      url: 'https://stream.test/hls/index.m3u8',
      headers: { Referer: 'https://api.test', 'User-Agent': 'GuaZiUA' },
      parse: 0,
    });
  });

  it('negative-caches native_so_guard jars immediately and skips subsequent sites on that jar', async () => {
    invokeMock.mockResolvedValueOnce(
      JSON.stringify({ ok: false, fallback: true, reason: 'native_so_guard' })
    );

    const siteA: TvBoxSite = { ...sampleSite, key: 'a', api: 'csp_JpysGuard' };
    const siteB: TvBoxSite = { ...sampleSite, key: 'b', api: 'csp_GuaZiGuard' };

    expect(await javaSpiderHome(siteA)).toBeNull();
    expect(invokeMock).toHaveBeenCalledTimes(1);

    // Second site sharing the same native_so_guard jar must skip IPC completely
    expect(canUseJavaSpiderForSite(siteB)).toBe(false);
    expect(await javaSpiderHome(siteB)).toBeNull();
    expect(invokeMock).toHaveBeenCalledTimes(1);
  });

  it('negative-caches only the affected class for native_dex2c while keeping sibling spiders active', async () => {
    invokeMock.mockResolvedValueOnce(
      JSON.stringify({ ok: false, fallback: true, reason: 'native_dex2c' })
    );

    const dex2cSite: TvBoxSite = { ...sampleSite, key: 'wogg', api: 'csp_Wogg' };
    expect(await javaSpiderHome(dex2cSite)).toBeNull();
    expect(canUseJavaSpiderForSite(dex2cSite)).toBe(false);
    // Sibling pure-Java spider in same jar remains enabled
    expect(canUseJavaSpiderForSite(sampleSite)).toBe(true);
  });

  it('never passes synthetic @@ cspVodAdapter IDs to javaSpiderDetail', async () => {
    const res = await javaSpiderDetail(sampleSite, 'https://cj.rycjapi.com/api.php/provide/vod/@@92814');
    expect(res).toBeNull();
    expect(invokeMock).not.toHaveBeenCalled();
  });
});
