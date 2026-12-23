import fs from 'node:fs';
import path from 'node:path';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearNetdiskPerfCaches,
  netdiskDetail,
} from '../../src/engine/adapters/netdiskAdapter';
import { resolveEpisodePlayback } from '../../src/engine/spiderRouter';
import { DualCorePlayer } from '../../src/player/DualCorePlayer';
import { saveCloudCredentials } from '../../src/storage/localStore';
import type { TvBoxSite, VodDetail } from '../../src/types/tvbox';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function flushAsync(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i++) {
    await act(async () => {
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 15));
    });
  }
}

describe('Live playback regression fixes', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(() => {
    localStorage.clear();
    clearNetdiskPerfCaches();
    container = document.createElement('div');
    document.body.appendChild(container);
    (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    container.remove();
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('keeps modal and update backdrops strictly above fullscreen player stage z-index', () => {
    const cssPath = path.resolve(process.cwd(), 'src/styles/tvbox.css');
    const css = fs.readFileSync(cssPath, 'utf8');

    const extractZ = (selector: string): number => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const m = css.match(new RegExp(`${escaped}\\s*\\{[^}]*z-index:\\s*(\\d+)`, 'm'));
      expect(m, `Expected z-index rule for ${selector}`).not.toBeNull();
      return Number(m![1]);
    };

    const playerStageZ = extractZ('.tv-player-stage');
    const modalBackdropZ = extractZ('.tv-modal-backdrop');
    const updateBackdropZ = extractZ('.tv-update-backdrop');

    expect(modalBackdropZ).toBeGreaterThan(playerStageZ);
    expect(updateBackdropZ).toBeGreaterThan(modalBackdropZ);
  });

  it('triggers QR login button from player error card and auto-retries when Quark credentials arrive', async () => {
    const onOpenQrLogin = vi.fn();
    let quarkApiAttempts = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const reqStr = typeof input === 'string' ? input : input.toString();
        if (reqStr.includes('drive-pc.quark.cn')) {
          quarkApiAttempts += 1;
          return new Response(JSON.stringify({ status: 400, code: 41001, message: 'expired' }), {
            status: 200,
          });
        }
        return new Response('', { status: 404 });
      })
    );

    const detail: VodDetail = {
      vod_id: 'quark-test-1',
      vod_name: '云初令',
      vod_pic: '',
      siteKey: 'YpanSo',
      siteName: '盘搜',
      playLines: [
        {
          name: '夸父普画 1',
          siteKey: 'YpanSo',
          siteName: '盘搜',
          cloudProvider: 'quark',
          episodes: [
            {
              name: '第01集',
              url: 'nd:quark:hls:abc123:stoken1:fid1:token1:0:ep01.mkv',
              netdiskType: 'quark',
            },
          ],
        },
      ],
    };

    root = createRoot(container);
    act(() => {
      root?.render(
        React.createElement(DualCorePlayer, {
          detail,
          subscription: null,
          initialLineIndex: 0,
          initialEpisodeIndex: 0,
          onClose: () => {},
          onOpenQrLogin,
        })
      );
    });
    await flushAsync();

    const qrBtn = container.querySelector(
      '[data-testid="player-qr-login-btn"]'
    ) as HTMLButtonElement | null;
    expect(qrBtn).not.toBeNull();
    expect(qrBtn?.textContent).toContain('登录夸克网盘');

    act(() => {
      qrBtn?.click();
    });
    expect(onOpenQrLogin).toHaveBeenCalledWith('quark');
    expect(quarkApiAttempts).toBe(0);

    // Simulate user finishing QR login in QrLoginModal
    act(() => {
      saveCloudCredentials({ quarkCookie: '__pus=ok_pus; __puus=ok_puus' });
    });
    await flushAsync(8);

    // Player should automatically retry resolving Quark stream after credentials were saved
    expect(quarkApiAttempts).toBeGreaterThan(0);
  });

  it('falls back to colon-stripped title on PanSou and keeps online fallback lines behind 4K Quark lines', async () => {
    const queriedKws: string[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const reqStr = typeof input === 'string' ? input : input.toString();
        const qPos = reqStr.indexOf('?');
        const sp = new URLSearchParams(qPos >= 0 ? reqStr.slice(qPos + 1) : '');
        const target = sp.get('url') || reqStr;

        if (target.includes('cj.rycjapi.com/api.php/provide/vod/')) {
          return new Response(
            JSON.stringify({
              code: 1,
              list: [
                {
                  vod_id: 92814,
                  vod_name: '一支叫西班牙的球队：世界冠军',
                  vod_pic: 'https://img.example.com/spain.jpg',
                  vod_play_from: 'rym3u8',
                  vod_play_url:
                    '第01集$https://svip.ryplay14.com/20261214/24848_9a29005c/index.m3u8',
                },
              ],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }

        if (target.includes('so.252035.xyz/api/search')) {
          const u = new URL(target);
          const kw = u.searchParams.get('kw') || '';
          queriedKws.push(kw);
          if (kw.includes('：')) {
            return new Response(
              JSON.stringify({ code: 0, data: { total: 0, merged_by_type: {} } }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            );
          }
          return new Response(
            JSON.stringify({
              code: 0,
              data: {
                total: 1,
                merged_by_type: {
                  quark: [
                    {
                      url: 'https://pan.quark.cn/s/b594c0f8f09c',
                      note: '一支叫西班牙的球队：世界冠军 (2026) 4K',
                      datetime: '2026-12-14T06:27:29Z',
                    },
                  ],
                },
              },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }

        if (target.includes('share/sharepage/token')) {
          return new Response(
            JSON.stringify({ status: 200, code: 0, data: { stoken: 'mock_stoken_spain' } }),
            { status: 200 }
          );
        }

        if (target.includes('share/sharepage/detail')) {
          return new Response(
            JSON.stringify({
              status: 200,
              code: 0,
              data: {
                is_owner: 0,
                list: [
                  {
                    fid: 'ep1_fid',
                    file_name: 'Un.equipo.llamado.Espana.S01E01.2160p.mkv',
                    pdir_fid: '0',
                    file_type: 1,
                    dir: false,
                    file: true,
                    size: 4_800_000_000,
                    share_fid_token: 'tok1',
                  },
                ],
              },
            }),
            { status: 200 }
          );
        }

        return new Response('', { status: 404 });
      })
    );

    const woggSite: TvBoxSite = {
      key: '玩偶',
      name: '玩偶哥哥',
      type: 3,
      api: 'csp_WoGG',
      capability: 'netdisk',
    };

    const detail = await netdiskDetail(
      woggSite,
      'https://cj.rycjapi.com/api.php/provide/vod/@@92814'
    );

    expect(queriedKws).toContain('一支叫西班牙的球队：世界冠军');
    expect(queriedKws).toContain('一支叫西班牙的球队');
    expect(detail).not.toBeNull();
    expect(detail?.playLines.length).toBeGreaterThanOrEqual(3);
    expect(detail?.playLines[0].cloudProvider).toBe('quark');
    expect(detail?.playLines[0].name).toContain('夸父原画');
    expect(detail?.playLines[1].name).toContain('夸父普画');
    expect(
      detail?.playLines.some((l) =>
        l.episodes.some((ep) => ep.url.includes('svip.ryplay14.com'))
      )
    ).toBe(true);
  });

  it('rescues geo-blocked proxy HLS via direct browser fetch with direct absolute segment URLs', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const reqStr = typeof input === 'string' ? input : input.toString();
        if (reqStr.includes('/api/proxy')) {
          return new Response('<h1>403 Forbidden</h1><p>The region has been denied.</p>', {
            status: 403,
            headers: { 'Content-Type': 'text/html' },
          });
        }
        if (reqStr === 'https://svip.ryplay14.com/20261214/24848_9a29005c/index.m3u8') {
          return new Response(
            '#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:6\n#EXTINF:5.0,\nseg001.ts\n#EXT-X-ENDLIST\n',
            { status: 200, headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } }
          );
        }
        return new Response('', { status: 404 });
      })
    );

    const target = await resolveEpisodePlayback({
      name: '第01集',
      url: 'https://svip.ryplay14.com/20261214/24848_9a29005c/index.m3u8',
    });

    expect(target.format).toBe('hls');
    expect(target.skipProxyRetry).toBe(true);
    expect(target.geoBlockedOnProxy).toBe(true);
    expect(target.manifestText).toContain(
      'https://svip.ryplay14.com/20261214/24848_9a29005c/seg001.ts'
    );
    expect(target.manifestText).not.toContain('/api/proxy');
  });

  it('surfaces a clear region-blocked Chinese error when both proxy and direct IP receive 403', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        return new Response('<h1>403 Forbidden</h1><p>The region has been denied.</p>', {
          status: 403,
          headers: { 'Content-Type': 'text/html' },
        });
      })
    );

    await expect(
      resolveEpisodePlayback({
        name: '第01集',
        url: 'https://svip.ryplay14.com/20261214/24848_9a29005c/index.m3u8',
      })
    ).rejects.toThrow(/限制当前地区 IP 访问/);
  });
});
