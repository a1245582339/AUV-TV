import { afterEach, describe, expect, it } from 'vitest';
import {
  applyHostsOverride,
  isBlockedSsrfHost,
  onRequest as cfProxyOnRequest,
} from '../../functions/api/proxy';
import { NETDISK_CLIENT_ONLY_CODE } from '../../shared/netdiskPolicy';
import {
  isDifferentRedirectDomain,
  loadSubscriptionFromUrl,
  SUBSCRIPTION_UA_CANDIDATES,
} from '../../src/engine/configLoader';
import { readEbmlVint } from '../../src/player/mkvWebCodecsCore';
import {
  coreNormalizeUrl,
  coreParseLive,
  corePurifyM3u8,
  coreResolveRelativeUrl,
  coreUnwrapSubscription,
  sanitizeLooseJsonFallback,
  toError,
} from '../../src/wasm/coreBridge';

describe('Isomorphic Proxy Security & Hosts Override', () => {
  it('blocks private IPv4, loopback, link-local, and internal hostnames against SSRF', () => {
    expect(isBlockedSsrfHost('localhost')).toBe(true);
    expect(isBlockedSsrfHost('127.0.0.1')).toBe(true);
    expect(isBlockedSsrfHost('10.0.0.8')).toBe(true);
    expect(isBlockedSsrfHost('172.20.1.4')).toBe(true);
    expect(isBlockedSsrfHost('192.168.1.254')).toBe(true);
    expect(isBlockedSsrfHost('169.254.169.254')).toBe(true);
    expect(isBlockedSsrfHost('::1')).toBe(true);
    expect(isBlockedSsrfHost('bfzyapi.com')).toBe(false);
  });

  it('applies TVBox hosts domain mappings on HTTP while preserving HTTPS TLS SNI', () => {
    const httpRes = applyHostsOverride(
      'http://bfzyapi.com/api.php/provide/vod',
      'fiizvfck.top=cmcc.vvvv.ee,bfzyapi.com=cmcc.vvvv.ee'
    );
    expect(httpRes.connectUrl).toContain('cmcc.vvvv.ee/api.php/provide/vod');
    expect(httpRes.originalHostHeader).toBe('bfzyapi.com');

    // HTTPS must NOT rewrite hostname to preferred IP/CDN host (breaks TLS SNI -> HTTP 403 on Cloudflare)
    const httpsRes = applyHostsOverride(
      'https://sub.ottiptv.cc/huyayqk.m3u',
      'sub.ottiptv.cc=cmcc.vvvv.ee'
    );
    expect(httpsRes.connectUrl).toBe('https://sub.ottiptv.cc/huyayqk.m3u');
    expect(httpsRes.originalHostHeader).toBeNull();
  });

  it('refuses hosts override pointing to an internal SSRF address', () => {
    const res = applyHostsOverride(
      'http://bfzyapi.com/api.php/provide/vod',
      'bfzyapi.com=127.0.0.1'
    );
    expect(res.connectUrl).toBe('http://bfzyapi.com/api.php/provide/vod');
    expect(res.originalHostHeader).toBeNull();
  });
});

describe('TVBox Subscription Unwrapping & URL Normalization', () => {
  it('normalizes Chinese IDN URL to Punycode', async () => {
    const norm = await coreNormalizeUrl('http://www.饭太硬.cc/tv');
    expect(norm).toContain('xn--sss604efuw.cc/tv');
  });

  it('resolves relative ./jar paths while preserving ;md5 checksum suffixes', async () => {
    const resolvedJar = await coreResolveRelativeUrl(
      'http://www.饭太硬.cc/tv',
      './jar/fan.txt;md5;59126ce800be5972d1d4864b024aaabb'
    );
    expect(resolvedJar).toContain('xn--sss604efuw.cc/jar/fan.txt;md5;59126ce800be5972d1d4864b024aaabb');
  });

  it('strips comments and trailing commas from non-strict TVBox JSON', () => {
    const loose = `
      // 头部注释
      {
        "spider": "./jar/fan.txt", /* inline block comment */
        "sites": [
          { "key": "douban", "name": "豆瓣", "type": 3, "api": "csp_DouDouGuard", },
        ],
      }
    `;
    const clean = sanitizeLooseJsonFallback(loose);
    const parsed = JSON.parse(clean) as { sites: Array<{ key: string }> };
    expect(parsed.sites).toHaveLength(1);
    expect(parsed.sites[0].key).toBe('douban');
  });

  it('unwraps PNG image binary + ** + Base64 steganography payload', async () => {
    const innerConfig = `
      // stego config
      {
        "sites": [
          { "key": "bfzy", "name": "暴风资源", "type": 1, "api": "https://bfzyapi.com/api.php/provide/vod", }
        ],
        "lives": [
          { "name": "测试直播", "type": 0, "url": "./live.txt" }
        ],
      }
    `;
    const b64 = Buffer.from(innerConfig, 'utf-8').toString('base64');
    const fakePngHeader = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x11]);
    const sep = Buffer.from('**', 'utf-8');
    const combined = new Uint8Array(Buffer.concat([fakePngHeader, sep, Buffer.from(b64, 'utf-8')]));

    const outcome = await coreUnwrapSubscription(combined);
    expect(outcome.kind).toBe('single');
    expect(outcome.layers).toContain('image_stego_base64');
    const parsed = JSON.parse(outcome.clean_json) as { sites: Array<{ key: string }> };
    expect(parsed.sites[0].key).toBe('bfzy');
  });

  it('parses both M3U and #genre# TXT live channel playlists', async () => {
    const txtSample = [
      '央视频道,#genre#',
      'CCTV-1综合,/live/cctv1_a.m3u8$主线#/live/cctv1_b.m3u8$备线',
      '卫视频道,#genre#',
      '湖南卫视,/live/hunan.m3u8',
    ].join('\n');
    const groups = await coreParseLive(txtSample, 'okhttp/3.15');
    expect(groups).toHaveLength(2);
    expect(groups[0].name).toBe('央视频道');
    expect(groups[0].channels[0].lines).toHaveLength(2);
    expect(groups[0].channels[0].lines[0].label).toBe('主线');

    const m3uSample = [
      '#EXTM3U',
      '#EXTINF:-1 group-title="纪录频道",CCTV-9纪录',
      '/live/cctv9.m3u8',
    ].join('\n');
    const m3uGroups = await coreParseLive(m3uSample);
    expect(m3uGroups).toHaveLength(1);
    expect(m3uGroups[0].name).toBe('纪录频道');
    expect(m3uGroups[0].channels[0].name).toBe('CCTV-9纪录');
  });

  it('rewrites relative HLS segment URLs against manifest base URL', async () => {
    const rawM3u8 = [
      '#EXTM3U',
      '#EXT-X-TARGETDURATION:6',
      '#EXTINF:5.0,',
      'seg_001.ts',
      '#EXT-X-ENDLIST',
    ].join('\n');
    const res = await corePurifyM3u8(rawM3u8, 'https://bfzyapi.com/api.php/provide/vod');
    expect(res.manifest).toContain('/api.php/provide/seg_001.ts');
    expect(res.is_live).toBe(false);
  });
});

describe('Matroska / EBML VINT Parser (4K MKV Demuxer Core)', () => {
  it('decodes 1-byte and 4-byte EBML variable-size integers accurately', () => {
    const buf1 = new Uint8Array([0xa3]);
    expect(readEbmlVint(buf1, 0, true)).toEqual({ value: 0xa3, length: 1 });
    expect(readEbmlVint(buf1, 0, false)).toEqual({ value: 0x23, length: 1 });

    const segId = new Uint8Array([0x18, 0x53, 0x80, 0x67]);
    expect(readEbmlVint(segId, 0, true)).toEqual({ value: 0x18538067, length: 4 });
  });
});

describe('QuickJS Release-Sync Wasm Sandbox (drpySandbox)', () => {
  it('executes self-contained CatVod JS spider code in isolated Wasm memory without host globals', async () => {
    const { evalInQuickJsSandbox } = await import('../../src/engine/adapters/drpySandbox');
    const spiderScript = `
      var __JS_SPIDER__ = {
        home: function(filter) {
          return {
            filter: Boolean(filter),
            hasWindow: typeof window !== 'undefined',
            hasLocalStorage: typeof localStorage !== 'undefined',
            class: [{ type_id: '1', type_name: '电影' }]
          };
        }
      };
    `;
    const out = await evalInQuickJsSandbox(
      spiderScript,
      'JSON.stringify(__JS_SPIDER__.home(true))'
    );
    const parsed = JSON.parse(out) as {
      filter: boolean;
      hasWindow: boolean;
      hasLocalStorage: boolean;
      class: Array<{ type_id: string; type_name: string }>;
    };
    expect(parsed.filter).toBe(true);
    expect(parsed.hasWindow).toBe(false);
    expect(parsed.hasLocalStorage).toBe(false);
    expect(parsed.class).toEqual([{ type_id: '1', type_name: '电影' }]);
  });
});

describe('Subscription Redirect Diagnostics, Multi-UA Fallback & Edge Proxy Redirects', () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('normalizes raw Wasm string rejections into Error instances via toError and detects HTML comment/anchor decoys', async () => {
    const err = toError('上游返回了 HTML 网页而非 TVBox 配置');
    expect(err).toBeInstanceOf(Error);
    expect(err.message).toBe('上游返回了 HTML 网页而非 TVBox 配置');
    expect(toError(null, '加载失败').message).toBe('加载失败');

    await expect(
      coreUnwrapSubscription(new TextEncoder().encode('<!--STATUS OK--><html><title>Redirect</title></html>'))
    ).rejects.toThrow(/HTML 网页/);
    await expect(
      coreUnwrapSubscription(new TextEncoder().encode("<a href='https://landing.example.org'>Found</a>."))
    ).rejects.toThrow(/HTML 网页/);
  });

  it('detects cross-domain redirects while ignoring bare/www host equivalence', () => {
    expect(
      isDifferentRedirectDomain('http://www.retired.example.test/tv', 'https://www.landing.example.org/')
    ).toBe(true);
    expect(
      isDifferentRedirectDomain('http://portal.example.test/tv', 'https://www.portal.example.test/tv')
    ).toBe(false);
  });

  it('reports actionable cross-domain redirect diagnostics when a retired source redirects to HTML', async () => {
    const seenUas: string[] = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const hdrs = new Headers(init?.headers);
      seenUas.push(hdrs.get('X-TVBox-UA') || '');
      return new Response('<!--STATUS OK--><html><title>Landing</title></html>', {
        status: 200,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'X-Final-Url': 'https://landing.example.org/',
        },
      });
    }) as typeof fetch;

    await expect(loadSubscriptionFromUrl('http://retired.example.test/tv')).rejects.toThrow(
      /已重定向至 https:\/\/landing\.example\.org\/ 并返回网页内容/
    );
    expect(seenUas).toEqual([...SUBSCRIPTION_UA_CANDIDATES]);
  });

  it('retries newer okhttp User-Agent when primary okhttp/3.15 receives HTTP 200 HTML decoy and resolves relative URLs against X-Final-Url', async () => {
    const validCfg = JSON.stringify({
      spider: './jar/demo.jar;md5;abcdef123456',
      sites: [{ key: 'demo_vod', name: '示例站点', type: 1, api: './api/vod' }],
      lives: [{ name: '示例直播', type: 0, url: './live.m3u' }],
    });
    const fakeJpgStego = Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
      Buffer.from('**', 'utf-8'),
      Buffer.from(Buffer.from(validCfg, 'utf-8').toString('base64'), 'utf-8'),
    ]);

    const seenUas: string[] = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const hdrs = new Headers(init?.headers);
      const ua = hdrs.get('X-TVBox-UA') || '';
      seenUas.push(ua);
      if (ua === 'okhttp/3.15') {
        return new Response('<!DOCTYPE html><html><body>Decoy</body></html>', {
          status: 200,
          headers: {
            'Content-Type': 'text/html',
            'X-Final-Url': 'https://cdn.example.net/v2/config.bmp',
          },
        });
      }
      return new Response(fakeJpgStego, {
        status: 200,
        headers: {
          'Content-Type': 'image/x-ms-bmp',
          'X-Final-Url': 'https://cdn.example.net/v2/config.bmp',
        },
      });
    }) as typeof fetch;

    const loaded = await loadSubscriptionFromUrl('http://short.example.test/tv');
    expect(seenUas).toEqual(['okhttp/3.15', 'okhttp/4.12.0']);
    expect(loaded.kind).toBe('single');
    if (loaded.kind === 'single') {
      expect(loaded.subscription.sites).toHaveLength(1);
      expect(loaded.subscription.sites[0].api).toBe('https://cdn.example.net/v2/api/vod');
      expect(loaded.subscription.spider).toBe('https://cdn.example.net/v2/jar/demo.jar;md5;abcdef123456');
      expect(loaded.subscription.lives[0].url).toBe('https://cdn.example.net/v2/live.m3u');
    }
  });

  it('manually follows redirects in Edge /api/proxy, exposes accurate X-Final-Url, and blocks SSRF/netdisk redirect targets', async () => {
    const requested: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      requested.push(`${url}|redirect=${init?.redirect}`);
      if (url === 'http://redirect.example.test/tv') {
        return new Response(null, {
          status: 301,
          headers: { Location: 'https://final.example.org/payload.json' },
        });
      }
      if (url === 'https://final.example.org/payload.json') {
        return new Response('{"sites":[]}', {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url === 'http://ssrf-bounce.example.test/tv') {
        return new Response(null, {
          status: 302,
          headers: { Location: 'http://127.0.0.1:8080/internal' },
        });
      }
      if (url === 'http://netdisk-bounce.example.test/tv') {
        return new Response('redirecting', {
          status: 302,
          headers: { Location: 'https://drive-pc.quark.cn/1/clouddrive/file/sort' },
        });
      }
      if (url === 'http://ftp-bounce.example.test/tv') {
        return new Response('redirect to ftp', {
          status: 302,
          headers: {
            Location: 'ftp://files.example.org/item',
            'Content-Type': 'text/plain',
          },
        });
      }
      return new Response('not found', { status: 404 });
    }) as typeof fetch;

    const okRes = await cfProxyOnRequest({
      request: new Request(
        'https://auv.example.test/api/proxy?url=http%3A%2F%2Fredirect.example.test%2Ftv'
      ),
      env: {},
    });
    expect(okRes.status).toBe(200);
    expect(okRes.headers.get('X-Final-Url')).toBe('https://final.example.org/payload.json');
    expect(await okRes.text()).toBe('{"sites":[]}');
    expect(requested).toEqual([
      'http://redirect.example.test/tv|redirect=manual',
      'https://final.example.org/payload.json|redirect=manual',
    ]);

    const ssrfRes = await cfProxyOnRequest({
      request: new Request(
        'https://auv.example.test/api/proxy?url=http%3A%2F%2Fssrf-bounce.example.test%2Ftv'
      ),
      env: {},
    });
    expect(ssrfRes.status).toBe(403);
    expect(await ssrfRes.text()).toContain('SSRF');

    const netdiskRes = await cfProxyOnRequest({
      request: new Request(
        'https://auv.example.test/api/proxy?url=http%3A%2F%2Fnetdisk-bounce.example.test%2Ftv'
      ),
      env: {},
    });
    expect(netdiskRes.status).toBe(403);
    expect(await netdiskRes.text()).toContain(NETDISK_CLIENT_ONLY_CODE);

    const ftpRes = await cfProxyOnRequest({
      request: new Request(
        'https://auv.example.test/api/proxy?url=http%3A%2F%2Fftp-bounce.example.test%2Ftv'
      ),
      env: {},
    });
    expect(ftpRes.status).toBe(302);
    expect(await ftpRes.text()).toBe('redirect to ftp');
  });
});
