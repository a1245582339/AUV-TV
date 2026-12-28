// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DetailModalView } from '../../src/components/DetailModalView';
import {
  buildMultiCloudPlayLines,
  clearNetdiskPerfCaches,
  CloudAuthRequiredError,
  inferCloudProviderFromHint,
  listBaiduShareEpisodes,
  resolveBaiduPlayPlayback,
} from '../../src/engine/adapters/netdiskAdapter';
import {
  buildJavaSpiderPlayLines,
  encodeJavaSpiderEpisodeUrl,
  extractJavaSpiderPlayUrl,
} from '../../src/engine/javaSpiderBridge';
import { resolveEpisodePlayback } from '../../src/engine/spiderRouter';
import { DualCorePlayer } from '../../src/player/DualCorePlayer';
import { saveCloudCredentials } from '../../src/storage/localStore';
import type { TvBoxSite, VodDetail } from '../../src/types/tvbox';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function parseProxyTarget(input: RequestInfo | URL, init?: RequestInit): {
  target: string;
  ua: string;
  referer: string;
} {
  const reqStr = typeof input === 'string' ? input : input.toString();
  const headers = new Headers(init?.headers);
  const headerUa = headers.get('X-TVBox-UA') || '';
  const headerRef = headers.get('X-TVBox-Referer') || '';
  const qPos = reqStr.indexOf('?');
  if (qPos >= 0) {
    const sp = new URLSearchParams(reqStr.slice(qPos + 1));
    return {
      target: sp.get('url') || reqStr,
      ua: sp.get('ua') || headerUa,
      referer: sp.get('referer') || headerRef,
    };
  }
  return { target: reqStr, ua: headerUa, referer: headerRef };
}

async function flushAsync(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i++) {
    await act(async () => {
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 15));
    });
  }
}

describe('Baidu (嘟嘟) + All Netdisk subfolder, wxlist, dlink, JSON array URL & auth prompts', () => {
  beforeEach(() => {
    localStorage.clear();
    clearNetdiskPerfCaches();
    (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
  });

  afterEach(() => {
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('listBaiduShareEpisodes traverses subfolders up to depth 4 and falls back to /share/wxlist', async () => {
    let wxlistCalls = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const { target } = parseProxyTarget(input);
        const bodyStr = typeof init?.body === 'string' ? init.body : '';

        if (target.includes('pan.baidu.com/s/')) {
          return new Response('<html><script>locals.mset({"shareid":100,"share_uk":200});</script></html>', {
            status: 200,
          });
        }
        if (target.includes('/api/shorturlinfo')) {
          return new Response(JSON.stringify({ errno: 0, shareid: 100, uk: 200 }), { status: 200 });
        }
        // Web /share/list returns empty -> forces /share/wxlist fallback!
        if (target.includes('/share/list')) {
          return new Response(JSON.stringify({ errno: -9, list: [] }), { status: 200 });
        }
        if (target.includes('/share/wxlist')) {
          wxlistCalls += 1;
          const sp = new URLSearchParams(bodyStr);
          const dir = sp.get('dir') || '';
          if (!dir) {
            return new Response(
              JSON.stringify({
                errno: 0,
                data: {
                  shareid: 100,
                  uk: 200,
                  list: [{ fs_id: 1, server_filename: 'Season1', path: '/Season1', isdir: 1 }],
                },
              }),
              { status: 200 }
            );
          }
          if (dir === '/Season1') {
            return new Response(
              JSON.stringify({
                errno: 0,
                data: {
                  list: [{ fs_id: 2, server_filename: '4K', path: '/Season1/4K', isdir: 1 }],
                },
              }),
              { status: 200 }
            );
          }
          if (dir === '/Season1/4K') {
            return new Response(
              JSON.stringify({
                errno: 0,
                data: {
                  list: [{ fs_id: 3, server_filename: 'HDR', path: '/Season1/4K/HDR', isdir: 1 }],
                },
              }),
              { status: 200 }
            );
          }
          if (dir === '/Season1/4K/HDR') {
            return new Response(
              JSON.stringify({
                errno: 0,
                data: {
                  list: [
                    {
                      fs_id: 401,
                      server_filename: 'S01E01.2160p.mkv',
                      path: '/Season1/4K/HDR/S01E01.2160p.mkv',
                      isdir: 0,
                      size: 3_200_000_000,
                    },
                    {
                      fs_id: 402,
                      server_filename: 'S01E02.2160p.mkv',
                      path: '/Season1/4K/HDR/S01E02.2160p.mkv',
                      isdir: 0,
                      size: 3_100_000_000,
                    },
                  ],
                },
              }),
              { status: 200 }
            );
          }
        }
        return new Response('{}', { status: 200 });
      })
    );

    const eps = await listBaiduShareEpisodes('https://pan.baidu.com/s/1deepShareKey?pwd=ab12');
    expect(wxlistCalls).toBeGreaterThanOrEqual(4);
    expect(eps).toHaveLength(2);
    expect(eps[0].netdiskType).toBe('baidu');
    expect(eps[0].is4K).toBe(true);
    expect(eps[0].isMkv).toBe(true);
  });

  it('Baidu dlink tries netdisk;P2SP;3.0.10.22 and pan.baidu.com UAs without mismatched /s/ referer', async () => {
    saveCloudCredentials({ baiduCookie: 'BDUSS=bd_good; STOKEN=st_good' });
    const dlinkAttempts: Array<{ ua: string; referer: string }> = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const { target, ua, referer } = parseProxyTarget(input, init);

        if (target.includes('pan.baidu.com/s/')) {
          return new Response('<script>locals.mset({"shareid":11,"share_uk":22});</script>', {
            status: 200,
          });
        }
        if (target.includes('/api/shorturlinfo')) {
          return new Response(JSON.stringify({ errno: 0, shareid: 11, uk: 22 }), { status: 200 });
        }
        if (target.includes('/api/gettemplatevariable')) {
          return new Response(JSON.stringify({ errno: 0, result: { bdstoken: 'bds_1' } }), {
            status: 200,
          });
        }
        if (target.includes('/api/create')) {
          return new Response(JSON.stringify({ errno: 0 }), { status: 200 });
        }
        if (target.includes('/api/list')) {
          return new Response(
            JSON.stringify({
              errno: 0,
              list: [{ fs_id: 88, server_filename: 'movie.mkv', path: '/TVBox缓存/movie.mkv', isdir: 0 }],
            }),
            { status: 200 }
          );
        }
        if (target.includes('/api/filemetas')) {
          // /api/filemetas must NOT receive a `/s/` share referer
          expect(referer).not.toContain('/s/');
          return new Response(
            JSON.stringify({
              errno: 0,
              info: [{ dlink: 'https://d.pcs.baidu.com/file/movie_4k.mkv' }],
            }),
            { status: 200 }
          );
        }
        if (target === 'https://d.pcs.baidu.com/file/movie_4k.mkv') {
          dlinkAttempts.push({ ua, referer });
          // Reject first UA (netdisk;P2SP;3.0.10.22), accept second UA (pan.baidu.com)
          if (ua === 'pan.baidu.com') {
            return new Response('mkv-bytes', { status: 206 });
          }
          return new Response('forbidden', { status: 403 });
        }
        return new Response(JSON.stringify({ errno: 0 }), { status: 200 });
      })
    );

    const resolved = await resolveBaiduPlayPlayback(
      `nd:baidu:raw:${encodeURIComponent('https://pan.baidu.com/s/1abcXYZ')}:88:movie.mkv`
    );

    expect(resolved.format).toBe('mkv');
    expect(dlinkAttempts).toHaveLength(2);
    expect(dlinkAttempts[0].ua).toBe('netdisk;P2SP;3.0.10.22');
    expect(dlinkAttempts[0].referer).toBe('');
    expect(dlinkAttempts[1].ua).toBe('pan.baidu.com');
    expect(dlinkAttempts[1].referer).toBe('');
    expect(resolved.streamUrl).toContain('ua=pan.baidu.com');
    expect(resolved.streamUrl).not.toContain('%2Fs%2F');
  });

  it('keeps login-gated unlogged-in Baidu (嘟嘟) share visible as a login-requiring line instead of dropping it', async () => {
    // No baidu credentials set!
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const { target } = parseProxyTarget(input);
        if (target.includes('pan.baidu.com/s/')) {
          return new Response('<html><title>百度网盘 请输入提取码</title></html>', { status: 200 });
        }
        if (target.includes('/api/shorturlinfo')) {
          return new Response(JSON.stringify({ errno: -6 }), { status: 200 });
        }
        if (target.includes('/share/list') || target.includes('/share/wxlist')) {
          return new Response(JSON.stringify({ errno: -6, list: [] }), { status: 200 });
        }
        return new Response('{}', { status: 200 });
      })
    );

    const site: TvBoxSite = {
      key: 'duoduo',
      name: '多多影音',
      type: 3,
      api: 'csp_DuoDuo',
      capability: 'netdisk',
    };

    const lines = await buildMultiCloudPlayLines(
      [{ provider: 'baidu', label: '嘟嘟', url: 'https://pan.baidu.com/s/1gatedBaiduShare' }],
      site,
      '测试电影',
      false
    );

    expect(lines).toHaveLength(1);
    expect(lines[0].cloudProvider).toBe('baidu');
    expect(lines[0].name).toContain('嘟嘟');
    expect(lines[0].episodes[0].requiresAuth).toBe(true);

    // Resolving that episode while unlogged-in MUST throw CloudAuthRequiredError('baidu', ...)
    await expect(resolveEpisodePlayback(lines[0].episodes[0], null)).rejects.toMatchObject({
      name: 'CloudAuthRequiredError',
      provider: 'baidu',
    });
  });

  it('triggers exact CloudAuthRequiredError for ALL 5 unlogged-in netdisk JavaSpider lines (嘟嘟/夸父/优汐/阿狸/123盘) rather than generic errors', async () => {
    const cases: Array<{ flag: string; expectedProvider: 'baidu' | 'quark' | 'uc' | 'ali' | 'pan123' }> = [
      { flag: '嘟嘟#1', expectedProvider: 'baidu' },
      { flag: '百度4K', expectedProvider: 'baidu' },
      { flag: '度盘原画', expectedProvider: 'baidu' },
      { flag: '夸父原画', expectedProvider: 'quark' },
      { flag: '优汐4K', expectedProvider: 'uc' },
      { flag: '阿狸臻彩', expectedProvider: 'ali' },
      { flag: '123盘直连', expectedProvider: 'pan123' },
    ];

    for (const { flag, expectedProvider } of cases) {
      expect(inferCloudProviderFromHint(flag)).toBe(expectedProvider);

      const encoded = encodeJavaSpiderEpisodeUrl({
        jarUrl: 'https://example.com/spider.jar',
        api: 'csp_PanSpider',
        ext: '',
        flag,
        id: 'raw_ep_id_123',
      });

      let caught: unknown = null;
      try {
        await resolveEpisodePlayback({ name: '第01集', url: encoded }, null);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(CloudAuthRequiredError);
      expect((caught as CloudAuthRequiredError).provider).toBe(expectedProvider);
    }

    // buildJavaSpiderPlayLines also stamps cloudProvider and routes direct share URLs to nd:<provider>:share:
    const site: TvBoxSite = {
      key: 'wogg',
      name: '玩偶',
      type: 3,
      api: 'csp_WoGG',
      capability: 'netdisk',
    };
    const built = buildJavaSpiderPlayLines(
      '嘟嘟#1$$$夸父#1$$$优汐#1$$$阿狸#1$$$123盘#1',
      '正片$https://pan.baidu.com/s/1abc$$$正片$ep_q1$$$正片$ep_u1$$$正片$ep_a1$$$正片$ep_123',
      site,
      'https://example.com/fan.jar'
    );
    expect(built.map((l) => l.cloudProvider)).toEqual(['baidu', 'quark', 'uc', 'ali', 'pan123']);
    expect(built[0].episodes[0].url).toContain('nd:baidu:share:');
  });

  it('extractJavaSpiderPlayUrl supports JSON arrays ([label, url, ...], stringified arrays, plain URL arrays, object arrays)', () => {
    expect(
      extractJavaSpiderPlayUrl([
        '高清',
        'https://cdn.example.com/720p.m3u8',
        '原画4K',
        'https://cdn.example.com/4k.m3u8',
      ])
    ).toEqual({
      url: 'https://cdn.example.com/4k.m3u8',
      qualityLabel: '原画4K',
    });

    expect(
      extractJavaSpiderPlayUrl(
        JSON.stringify(['1080P', 'https://cdn.example.com/1080p.mp4', '标清', 'https://cdn.example.com/480p.mp4'])
      )
    ).toEqual({
      url: 'https://cdn.example.com/1080p.mp4',
      qualityLabel: '1080P',
    });

    expect(
      extractJavaSpiderPlayUrl(['https://cdn.example.com/first.m3u8', 'https://cdn.example.com/second.m3u8'])
    ).toEqual({
      url: 'https://cdn.example.com/first.m3u8',
      qualityLabel: undefined,
    });

    expect(
      extractJavaSpiderPlayUrl([
        { name: '流畅', url: 'https://cdn.example.com/sd.mp4' },
        { name: '蓝光', url: 'https://cdn.example.com/bluray.mp4' },
      ])
    ).toEqual({
      url: 'https://cdn.example.com/bluray.mp4',
      qualityLabel: '蓝光',
    });
  });

  it('DetailModalView and DualCorePlayer trigger Baidu QR login (not Quark) for unlogged-in 嘟嘟 lines', async () => {
    const onOpenQrLogin = vi.fn();
    const detail: VodDetail = {
      vod_id: 'v1',
      vod_name: '测试大片',
      vod_pic: '',
      siteKey: 'duoduo',
      siteName: '多多',
      playLines: [
        {
          name: '多多 · 嘟嘟#1',
          siteKey: 'duoduo',
          siteName: '多多',
          episodes: [
            {
              name: '正片',
              url: encodeJavaSpiderEpisodeUrl({
                jarUrl: 'https://example.com/fan.jar',
                api: 'csp_DuoDuo',
                ext: '',
                flag: '嘟嘟#1',
                id: 'item_1',
              }),
            },
          ],
        },
      ],
    };

    const container = document.createElement('div');
    document.body.appendChild(container);
    let root: Root | null = createRoot(container);

    act(() => {
      root?.render(
        React.createElement(DetailModalView, {
          detail,
          loading: false,
          canUseNetdisk: true,
          onPlayEpisode: vi.fn(),
          onOpenQrLogin,
          onBack: vi.fn(),
        })
      );
    });

    const playBtn = container.querySelector('[data-testid="detail-play-btn"]') as HTMLButtonElement;
    act(() => playBtn.click());
    expect(onOpenQrLogin).toHaveBeenCalledWith('baidu', expect.any(Object));

    // Also verify DualCorePlayer displays Baidu login button if navigated straight into player
    onOpenQrLogin.mockClear();
    act(() => {
      root?.render(
        React.createElement(DualCorePlayer, {
          detail,
          initialLineIndex: 0,
          initialEpisodeIndex: 0,
          subscription: null,
          onOpenQrLogin,
          onClose: vi.fn(),
        })
      );
    });

    await flushAsync(6);
    const loginBtn = container.querySelector('[data-testid="player-qr-login-btn"]') as HTMLButtonElement;
    expect(loginBtn).not.toBeNull();
    expect(loginBtn.textContent).toContain('百度');
    act(() => loginBtn.click());
    expect(onOpenQrLogin).toHaveBeenCalledWith('baidu');

    act(() => root?.unmount());
    root = null;
    container.remove();
  });
});
