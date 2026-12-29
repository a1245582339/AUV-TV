import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearNetdiskPerfCaches,
  isCloudShareDead,
  isCloudShareExpiredOrDeadError,
  isCloudShareTokenExpired,
  listQuarkShareEpisodes,
  resolveAliPlayPlayback,
  resolveBaiduPlayPlayback,
  resolveQuarkOwnedFilePlayback,
  resolveQuarkPlayPlayback,
  resolveUcPlayPlayback,
} from '../../src/engine/adapters/netdiskAdapter';
import { DetailModalView } from '../../src/components/DetailModalView';
import { DualCorePlayer } from '../../src/player/DualCorePlayer';
import {
  isEbmlUnknownSize,
  MkvWebCodecsSession,
  readEbmlVint,
} from '../../src/player/mkvWebCodecsCore';
import { saveCloudCredentials } from '../../src/storage/localStore';
import type { VodDetail } from '../../src/types/tvbox';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function flushAsync(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i++) {
    await act(async () => {
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 15));
    });
  }
}

describe('Netdisk 原画 strict mode & playback resilience', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(() => {
    localStorage.clear();
    clearNetdiskPerfCaches();
    container = document.createElement('div');
    document.body.appendChild(container);
    // Simulate Tauri desktop runtime so netdisk playback is allowed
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

  it('keeps Quark 原画 strictly on raw download on error (no silent HLS transcode fallback), while manual 普画 HLS still resolves', async () => {
    saveCloudCredentials({ quarkCookie: '__pus=quark_pus_ok; __puus=quark_puus_ok' });

    let v2PlayCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const reqStr = typeof input === 'string' ? input : input.toString();
        const qPos = reqStr.indexOf('?');
        const sp = new URLSearchParams(qPos >= 0 ? reqStr.slice(qPos + 1) : '');
        const target = sp.get('url') || reqStr;

        if (target.includes('auth/pc/flush')) {
          return new Response(JSON.stringify({ status: 200, code: 0 }), {
            status: 200,
            headers: { 'X-TVBox-Set-Cookie': '__puus=fresh_puus_1' },
          });
        }
        if (target.includes('file/download')) {
          return new Response(
            JSON.stringify({ status: 400, code: 23018, message: 'rate limited' }),
            { status: 200 }
          );
        }
        if (target.includes('file/v2/play')) {
          v2PlayCalls += 1;
          return new Response(
            JSON.stringify({
              status: 200,
              code: 0,
              data: {
                video_list: [
                  {
                    resolution: 'super',
                    accessable: true,
                    video_info: { url: 'https://video.quark.cn/transcoded/super.m3u8' },
                  },
                ],
              },
            }),
            { status: 200 }
          );
        }
        if (target === 'https://video.quark.cn/transcoded/super.m3u8') {
          return new Response(
            ['#EXTM3U', '#EXT-X-TARGETDURATION:6', '#EXTINF:5.0,', 'seg0.ts', '#EXT-X-ENDLIST'].join(
              '\n'
            ),
            { status: 200, headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } }
          );
        }
        return new Response('{}', { status: 200 });
      })
    );

    await expect(resolveQuarkOwnedFilePlayback('fid_4k_remux', 'movie.mkv', 'raw')).rejects.toThrow(
      /原画直链/
    );
    expect(v2PlayCalls).toBe(0);

    // Manual 普画 ('hls') selection still works cleanly
    const hlsRes = await resolveQuarkOwnedFilePlayback('fid_4k_remux', 'movie.mkv', 'hls');
    expect(hlsRes.format).toBe('hls');
    expect(v2PlayCalls).toBe(1);
  });

  it('keeps UC, Baidu, and Ali explicit 原画 requests strictly on raw download when raw fails', async () => {
    saveCloudCredentials({
      ucCookie: '__pus=uc_pus_ok; __puus=uc_puus_ok',
      baiduCookie: 'BDUSS=baidu_bduss; STOKEN=baidu_stoken',
      aliRefreshToken: 'ali_refresh_token_32chars_valid01',
    });

    let cloudTranscodeHits = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const reqStr = typeof input === 'string' ? input : input.toString();
        const qPos = reqStr.indexOf('?');
        const sp = new URLSearchParams(qPos >= 0 ? reqStr.slice(qPos + 1) : '');
        const target = sp.get('url') || reqStr;

        if (target.includes('auth/pc/flush')) {
          return new Response(JSON.stringify({ status: 200, code: 0 }), {
            status: 200,
            headers: { 'X-TVBox-Set-Cookie': '__puus=uc_puus_fresh' },
          });
        }
        if (target.includes('file/sort')) {
          return new Response(
            JSON.stringify({
              status: 200,
              code: 0,
              data: { list: [{ fid: 'temp_dir_1', file_name: 'TVBox缓存', dir: true }] },
            }),
            { status: 200 }
          );
        }
        if (target.includes('share/sharepage/save')) {
          return new Response(JSON.stringify({ status: 200, code: 0, data: { task_id: 't1' } }), {
            status: 200,
          });
        }
        if (target.includes('/1/clouddrive/task')) {
          return new Response(
            JSON.stringify({
              status: 200,
              code: 0,
              data: { status: 2, save_as: { save_as_top_fids: ['uc_saved_fid_1'] } },
            }),
            { status: 200 }
          );
        }
        if (target.includes('file/download')) {
          return new Response(JSON.stringify({ status: 200, code: 0, data: [] }), { status: 200 });
        }
        if (
          target.includes('file/v2/play') ||
          target.includes('/api/streaming') ||
          target.includes('video_preview_play_info')
        ) {
          cloudTranscodeHits += 1;
          return new Response(JSON.stringify({ status: 200, code: 0 }), { status: 200 });
        }
        if (target.includes('auth.aliyundrive.com/v2/account/token')) {
          return new Response(
            JSON.stringify({
              access_token: 'ali_tok_1',
              default_drive_id: 'drv_1',
              resource_drive_id: 'drv_1',
            }),
            { status: 200 }
          );
        }
        if (target.includes('get_share_link_download_url')) {
          return new Response(JSON.stringify({}), { status: 500 });
        }
        if (target.includes('/api/gettemplatevariable')) {
          return new Response(JSON.stringify({ errno: 0, result: { bdstoken: 'bds1' } }), {
            status: 200,
          });
        }
        if (target.includes('/share/list') || target.includes('pan.baidu.com/s/')) {
          return new Response(
            '<script>locals.mset({"shareid":12345,"share_uk":67890});</script>',
            { status: 200 }
          );
        }
        if (target.includes('/api/create')) {
          return new Response(JSON.stringify({ errno: 0 }), { status: 200 });
        }
        if (target.includes('/api/list')) {
          return new Response(
            JSON.stringify({
              errno: 0,
              list: [{ fs_id: 99, server_filename: 'ep1.mkv', path: '/TVBox缓存/ep1.mkv', isdir: 0 }],
            }),
            { status: 200 }
          );
        }
        if (target.includes('/api/filemetas')) {
          return new Response(JSON.stringify({ errno: 0, info: [] }), { status: 200 });
        }
        return new Response('{}', { status: 200 });
      })
    );

    await expect(
      resolveUcPlayPlayback('nd:uc:raw:pwd1:st1:f1:tk1:0:ep1.mkv')
    ).rejects.toThrow(/原画直链/);

    await expect(
      resolveAliPlayPlayback('nd:ali:raw:sid1:stok1:fid1:ep1.mkv')
    ).rejects.toThrow(/原画直链/);

    await expect(
      resolveBaiduPlayPlayback(
        `nd:baidu:raw:${encodeURIComponent('https://pan.baidu.com/s/1abcDEF')}:99:ep1.mkv`
      )
    ).rejects.toThrow(/原画直链/);

    expect(cloudTranscodeHits).toBe(0);
  });

  it('DualCorePlayer stays on 夸父原画 with Retry + External Player when 原画 fails, and only switches to 夸父普画 on manual user click', async () => {
    saveCloudCredentials({ quarkCookie: '__pus=quark_pus_ok; __puus=quark_puus_ok' });

    let rawDownloadAttempts = 0;
    let hlsPlayAttempts = 0;
    const mockRawDirectUrl = 'https://dl-pc.quark.cn/movie_4k_hdr.mp4';
    const mockHlsUrl = 'https://video.quark.cn/hls/normal.m3u8';

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const reqStr = typeof input === 'string' ? input : input.toString();
        if (reqStr.includes('stats=1')) {
          return new Response(JSON.stringify({ bps: 0, activeWorkers: 0 }), { status: 200 });
        }
        const qPos = reqStr.indexOf('?');
        const sp = new URLSearchParams(qPos >= 0 ? reqStr.slice(qPos + 1) : '');
        const target = sp.get('url') || reqStr;

        if (target.includes('auth/pc/flush')) {
          return new Response(JSON.stringify({ status: 200, code: 0 }), {
            status: 200,
            headers: { 'X-TVBox-Set-Cookie': '__puus=fresh_puus_ok' },
          });
        }
        if (target.includes('file/download')) {
          rawDownloadAttempts += 1;
          return new Response(
            JSON.stringify({
              status: 200,
              code: 0,
              data: [{ download_url: mockRawDirectUrl }],
            }),
            { status: 200 }
          );
        }
        if (target === mockRawDirectUrl) {
          return new Response(new Uint8Array(64), { status: 206 });
        }
        if (target.includes('file/v2/play')) {
          hlsPlayAttempts += 1;
          return new Response(
            JSON.stringify({
              status: 200,
              code: 0,
              data: {
                video_list: [
                  {
                    resolution: 'super',
                    accessable: true,
                    video_info: { url: mockHlsUrl },
                  },
                ],
              },
            }),
            { status: 200 }
          );
        }
        if (target === mockHlsUrl) {
          return new Response(
            ['#EXTM3U', '#EXT-X-TARGETDURATION:6', '#EXTINF:5.0,', 'seg0.ts', '#EXT-X-ENDLIST'].join(
              '\n'
            ),
            { status: 200, headers: { 'Content-Type': 'application/vnd.apple.mpegurl' } }
          );
        }
        return new Response('{}', { status: 200 });
      })
    );

    const detail: VodDetail = {
      vod_id: 'vod_quark_1',
      vod_name: '测试4K原盘电影',
      vod_pic: '',
      siteKey: 'wogg',
      siteName: '玩偶哥哥',
      playLines: [
        {
          name: '夸父原画',
          siteKey: 'wogg',
          siteName: '玩偶哥哥',
          cloudProvider: 'quark',
          shareUrl: 'https://pan.quark.cn/s/abc123',
          episodes: [
            {
              name: '正片',
              url: 'nd:quark:direct:fid_raw_4k:movie_4k_hdr.mp4',
              netdiskType: 'quark',
              is4K: true,
            },
          ],
        },
        {
          name: '夸父普画',
          siteKey: 'wogg',
          siteName: '玩偶哥哥',
          cloudProvider: 'quark',
          shareUrl: 'https://pan.quark.cn/s/abc123',
          episodes: [
            {
              name: '正片',
              url: 'nd:quark:directhls:fid_raw_4k:movie_4k_hdr.mp4',
              netdiskType: 'quark',
            },
          ],
        },
      ],
    };

    const routeChanges: Array<[number, number]> = [];
    root = createRoot(container);
    act(() => {
      root?.render(
        React.createElement(DualCorePlayer, {
          detail,
          initialLineIndex: 0,
          initialEpisodeIndex: 0,
          subscription: null,
          onRouteSelectionChange: (l, e) => routeChanges.push([l, e]),
          onClose: () => {},
        })
      );
    });

    await flushAsync(8);
    expect(rawDownloadAttempts).toBe(1);
    expect(hlsPlayAttempts).toBe(0);

    const stage = container.querySelector('[data-testid="tv-player-stage"]') as HTMLElement;
    const video = container.querySelector('[data-testid="tv-video-element"]') as HTMLVideoElement;
    expect(stage.getAttribute('data-active-line')).toBe('夸父原画');
    expect(video.getAttribute('src')).toContain(encodeURIComponent(mockRawDirectUrl));

    // Simulate `<video>` failing to decode the 原画 stream
    act(() => {
      video.dispatchEvent(new Event('error'));
    });
    await flushAsync(4);

    // MUST stay strictly on `夸父原画`, NEVER auto-switch to `夸父普画`!
    expect(stage.getAttribute('data-active-line')).toBe('夸父原画');
    expect(routeChanges).toEqual([]);
    expect(hlsPlayAttempts).toBe(0);

    const errorCard = container.querySelector('[data-testid="player-error-card"]');
    expect(errorCard).not.toBeNull();
    const retryBtn = container.querySelector('[data-testid="player-retry-btn"]') as HTMLButtonElement;
    const extBtn = container.querySelector('[data-testid="player-error-external-btn"]') as HTMLButtonElement;
    const switchBtn = container.querySelector('[data-testid="player-error-switch-line-btn"]') as HTMLButtonElement;
    expect(retryBtn).not.toBeNull();
    expect(extBtn).not.toBeNull();
    expect(switchBtn).not.toBeNull();

    // Clicking Retry re-attempts `夸父原画` (still zero HLS calls)
    act(() => {
      retryBtn.click();
    });
    await flushAsync(8);
    expect(rawDownloadAttempts).toBe(2);
    expect(hlsPlayAttempts).toBe(0);
    expect(stage.getAttribute('data-active-line')).toBe('夸父原画');

    // Manual user selection of `夸父普画` works cleanly when user explicitly clicks it
    act(() => {
      video.dispatchEvent(new Event('error'));
    });
    await flushAsync(4);
    const switchBtn2 = container.querySelector(
      '[data-testid="player-error-switch-line-btn"]'
    ) as HTMLButtonElement;
    act(() => {
      switchBtn2.click();
    });
    const manualHlsLineBtn = container.querySelector(
      '[data-testid="player-line-option-1"]'
    ) as HTMLButtonElement;
    expect(manualHlsLineBtn).not.toBeNull();
    act(() => {
      manualHlsLineBtn.click();
    });
    await flushAsync(8);
    expect(stage.getAttribute('data-active-line')).toBe('夸父普画');
    expect(routeChanges).toEqual([[1, 0]]);
    expect(hlsPlayAttempts).toBe(1);
  });

  it('MkvWebCodecsSession detects EBML unknown size, skips large Void/Attachments without buffering, and aborts fetch on invalid stream', async () => {
    // 1) Unknown-size VINT detection (1-byte 0xFF and 8-byte 0x01FFFFFFFFFFFFFF)
    const rawUnknown1 = new Uint8Array([0xff]);
    const unknown1 = readEbmlVint(rawUnknown1, 0, false);
    expect(unknown1).not.toBeNull();
    expect(isEbmlUnknownSize(rawUnknown1, 0, unknown1!.length)).toBe(true);

    const rawUnknown8 = new Uint8Array([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
    const unknown8 = readEbmlVint(rawUnknown8, 0, false);
    expect(unknown8).not.toBeNull();
    expect(isEbmlUnknownSize(rawUnknown8, 0, unknown8!.length)).toBe(true);

    const rawKnown2 = new Uint8Array([0x40, 0x10]);
    const known2 = readEbmlVint(rawKnown2, 0, false);
    expect(known2).toEqual({ value: 16, length: 2 });
    expect(isEbmlUnknownSize(rawKnown2, 0, known2!.length)).toBe(false);

    // 2) Invalid non-MKV stream immediately triggers onError & aborts fetch without spinning
    let fetchAborted = false;
    vi.stubGlobal('VideoDecoder', class FakeVideoDecoder {
      static isConfigSupported = vi.fn(async () => ({ supported: false }));
    });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
        init?.signal?.addEventListener('abort', () => {
          fetchAborted = true;
        });
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            // MP4 ftyp header instead of MKV EBML magic 1A 45 DF A3
            controller.enqueue(new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]));
          },
        });
        return new Response(stream, { status: 206 });
      })
    );

    const canvas = document.createElement('canvas');
    let errText = '';
    const session = new MkvWebCodecsSession(canvas, '/api/proxy?url=test.mkv&media=1', {
      onError: (m) => {
        errText = m;
      },
    });
    await session.start();

    expect(errText).toContain('MKV');
    expect(fetchAborted).toBe(true);

    // 3) Large Void/Attachments block (2 MiB) is stream-skipped, Tracks is parsed, and unsupported codec aborts fetch immediately!
    let tracksSeenCount = 0;
    let unsupportedErr = '';
    let abortedUnsupported = false;
    let resolutionCalled = false;

    const codecBytes = new TextEncoder().encode('V_MPEGH/ISO/HEVC');
    // TrackEntry (0xAE): TrackNumber=1 (0xD7 0x81 0x01), TrackType=1 (0x83 0x81 0x01), CodecID (0x86 ...)
    const trackEntryBody = new Uint8Array([
      0xd7, 0x81, 0x01,
      0x83, 0x81, 0x01,
      0x86, 0x80 | codecBytes.length, ...codecBytes,
    ]);
    const trackEntry = new Uint8Array([0xae, 0x80 | trackEntryBody.length, ...trackEntryBody]);
    const tracksElem = new Uint8Array([
      0x16, 0x54, 0xae, 0x6b,
      0x80 | trackEntry.length,
      ...trackEntry,
    ]);

    // Build EBML header (1A 45 DF A3, size 0) + Segment (18 53 80 67, unknown size 01 FF..FF)
    // + 2 MiB Void element (0xEC, 4-byte VINT size 0x10200000 = 2 MiB) + Tracks!
    const voidSize = 2 * 1024 * 1024;
    const headerChunk = new Uint8Array([
      0x1a, 0x45, 0xdf, 0xa3, 0x80,
      0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
      0xec, 0x10, 0x20, 0x00, 0x00,
    ]);

    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
        init?.signal?.addEventListener('abort', () => {
          abortedUnsupported = true;
        });
        let sentStep = 0;
        const stream = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (sentStep === 0) {
              sentStep = 1;
              controller.enqueue(headerChunk);
            } else if (sentStep <= 8) {
              sentStep += 1;
              // 8 × 256 KiB = 2 MiB Void payload
              controller.enqueue(new Uint8Array(voidSize / 8));
            } else if (sentStep === 9) {
              sentStep = 10;
              controller.enqueue(tracksElem);
            } else {
              // Keep stream open to prove unsupported decoder aborts it instead of reading forever
            }
          },
        });
        return new Response(stream, { status: 206 });
      })
    );

    const session2 = new MkvWebCodecsSession(canvas, '/api/proxy?url=remux_20gb.mkv&media=1', {
      onTracks: (t) => {
        tracksSeenCount = t.length;
      },
      onResolution: () => {
        resolutionCalled = true;
      },
      onError: (m) => {
        unsupportedErr = m;
      },
    });
    await session2.start();

    expect(tracksSeenCount).toBe(1);
    expect(resolutionCalled).toBe(false);
    expect(unsupportedErr).toContain('不支持解码');
    expect(abortedUnsupported).toBe(true);
  });

  it('detects expired cloud share tokens accurately without confusing them with login expiry or dead shares', () => {
    expect(isCloudShareTokenExpired(41008, '分享的stoken过期')).toBe(true);
    expect(isCloudShareTokenExpired(41005, 'stoken invalid')).toBe(true);
    expect(isCloudShareTokenExpired(41010, '')).toBe(true);
    expect(isCloudShareTokenExpired(41017, '')).toBe(true);
    expect(isCloudShareTokenExpired(59999, '分享的stoken过期')).toBe(true);
    expect(isCloudShareTokenExpired(undefined, 'share_fid_token expired')).toBe(true);
    expect(isCloudShareTokenExpired('ShareLinkTokenInvalid', 'ShareLinkToken is invalid')).toBe(
      true
    );

    // Must NOT misclassify account auth failure, quota exhaustion, or permanently cancelled shares
    expect(isCloudShareTokenExpired(41001, 'not login')).toBe(false);
    expect(isCloudShareTokenExpired(401, '登录态已过期')).toBe(false);
    expect(isCloudShareTokenExpired(32003, '容量不足')).toBe(false);
    expect(isCloudShareTokenExpired(41006, '分享链接已失效')).toBe(false);
  });

  it('auto-refreshes expired Quark stoken + fid_token with remembered passcode and proactively reuses fresh tokens for sibling episodes', async () => {
    saveCloudCredentials({ quarkCookie: '__pus=quark_pus_ok; __puus=quark_puus_ok' });

    const seenSavePayloads: Array<{ stoken: string; fid: string; fidToken: string }> = [];
    const seenTokenPasscodes: string[] = [];
    let tokenCounter = 0;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const reqStr = typeof input === 'string' ? input : input.toString();
        const qPos = reqStr.indexOf('?');
        const sp = new URLSearchParams(qPos >= 0 ? reqStr.slice(qPos + 1) : '');
        const target = sp.get('url') || reqStr;
        const bodyObj =
          typeof init?.body === 'string' && init.body.startsWith('{')
            ? (JSON.parse(init.body) as Record<string, unknown>)
            : {};

        if (target.includes('auth/pc/flush')) {
          return new Response(JSON.stringify({ status: 200, code: 0 }), {
            status: 200,
            headers: { 'X-TVBox-Set-Cookie': '__puus=fresh_puus_ok' },
          });
        }
        if (target.includes('share/sharepage/token')) {
          tokenCounter += 1;
          seenTokenPasscodes.push(String(bodyObj.passcode || ''));
          return new Response(
            JSON.stringify({
              status: 200,
              code: 0,
              data: { stoken: `fresh_stoken_${tokenCounter}` },
            }),
            { status: 200 }
          );
        }
        if (target.includes('share/sharepage/detail')) {
          const st = new URL(target).searchParams.get('stoken') || '';
          const suffix = st.endsWith('_2') ? 'v2' : 'v1';
          return new Response(
            JSON.stringify({
              status: 200,
              code: 0,
              data: {
                is_owner: 0,
                list: [
                  {
                    fid: 'ep1_fid',
                    file_name: 'Loki.S02E01.mkv',
                    file: true,
                    dir: false,
                    size: 3_000_000_000,
                    share_fid_token: `fid_tok_ep1_${suffix}`,
                    pdir_fid: '0',
                  },
                  {
                    fid: 'ep2_fid',
                    file_name: 'Loki.S02E02.mkv',
                    file: true,
                    dir: false,
                    size: 3_000_000_000,
                    share_fid_token: `fid_tok_ep2_${suffix}`,
                    pdir_fid: '0',
                  },
                ],
              },
            }),
            { status: 200 }
          );
        }
        if (target.includes('file/sort')) {
          const isTempDir = target.includes('pdir_fid=temp_dir_1');
          return new Response(
            JSON.stringify({
              status: 200,
              code: 0,
              data: {
                list: isTempDir
                  ? []
                  : [{ fid: 'temp_dir_1', file_name: 'TVBox缓存', dir: true }],
              },
            }),
            { status: 200 }
          );
        }
        if (target.includes('share/sharepage/save')) {
          const st = String(bodyObj.stoken || '');
          const fid = Array.isArray(bodyObj.fid_list) ? String(bodyObj.fid_list[0] || '') : '';
          const fidTk = Array.isArray(bodyObj.fid_token_list)
            ? String(bodyObj.fid_token_list[0] || '')
            : '';
          seenSavePayloads.push({ stoken: st, fid, fidToken: fidTk });

          // Simulate exact Quark error seen on mobile: stoken expired -> 41008 "分享的stoken过期"
          if (st === 'expired_stoken_from_cache') {
            return new Response(
              JSON.stringify({ status: 400, code: 41008, message: '分享的stoken过期' }),
              { status: 400 }
            );
          }
          // Simulate fid_token also needing refresh for the new stoken
          if (!fidTk.endsWith('_v2')) {
            return new Response(
              JSON.stringify({ status: 400, code: 41017, message: 'share_fid_token invalid' }),
              { status: 400 }
            );
          }
          return new Response(
            JSON.stringify({ status: 200, code: 0, data: { task_id: `task_${fid}` } }),
            { status: 200 }
          );
        }
        if (target.includes('/1/clouddrive/task')) {
          const taskId = new URL(target).searchParams.get('task_id') || '';
          return new Response(
            JSON.stringify({
              status: 200,
              code: 0,
              data: { status: 2, save_as: { save_as_top_fids: [`saved_${taskId}`] } },
            }),
            { status: 200 }
          );
        }
        if (target.includes('file/download')) {
          return new Response(
            JSON.stringify({
              status: 200,
              code: 0,
              data: [{ download_url: 'https://dl-pc.quark.cn/loki_4k.mkv' }],
            }),
            { status: 200 }
          );
        }
        if (target === 'https://dl-pc.quark.cn/loki_4k.mkv') {
          return new Response(new Uint8Array(64), { status: 206 });
        }
        return new Response('{}', { status: 200 });
      })
    );

    // Initial listing remembers passcode `8899` in localStorage/memory
    const listed = await listQuarkShareEpisodes('https://pan.quark.cn/s/pwdLoki123?pwd=8899');
    expect(listed.length).toBe(2);
    expect(seenTokenPasscodes).toEqual(['8899']);

    // Simulate reload / cache age-out of in-memory share session (localStorage still keeps passcode)
    clearNetdiskPerfCaches();

    // Play Episode 1 using a stale cached URL (expired stoken + old fidToken)
    const ep1Res = await resolveQuarkPlayPlayback(
      `nd:quark:raw:pwdLoki123:${encodeURIComponent('expired_stoken_from_cache')}:ep1_fid:${encodeURIComponent('fid_tok_ep1_v1')}:0:${encodeURIComponent('Loki.S02E01.mkv')}`
    );
    expect(ep1Res.rawUrl).toBe('https://dl-pc.quark.cn/loki_4k.mkv');
    expect(seenTokenPasscodes).toEqual(['8899', '8899']);
    expect(seenSavePayloads).toEqual([
      { stoken: 'expired_stoken_from_cache', fid: 'ep1_fid', fidToken: 'fid_tok_ep1_v1' },
      { stoken: 'fresh_stoken_2', fid: 'ep1_fid', fidToken: 'fid_tok_ep1_v1' },
      { stoken: 'fresh_stoken_2', fid: 'ep1_fid', fidToken: 'fid_tok_ep1_v2' },
    ]);

    // Play Episode 2 using its stale cached URL — should PROACTIVELY use fresh_stoken_2 + fid_tok_ep2_v2 on the FIRST save call!
    const ep2Res = await resolveQuarkPlayPlayback(
      `nd:quark:raw:pwdLoki123:${encodeURIComponent('expired_stoken_from_cache')}:ep2_fid:${encodeURIComponent('fid_tok_ep2_v1')}:0:${encodeURIComponent('Loki.S02E02.mkv')}`
    );
    expect(ep2Res.rawUrl).toBe('https://dl-pc.quark.cn/loki_4k.mkv');
    expect(seenSavePayloads[3]).toEqual({
      stoken: 'fresh_stoken_2',
      fid: 'ep2_fid',
      fidToken: 'fid_tok_ep2_v2',
    });
  });

  it('surfaces clean dead-share error when Quark stoken refresh confirms share is cancelled', async () => {
    saveCloudCredentials({ quarkCookie: '__pus=quark_pus_ok; __puus=quark_puus_ok' });

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const reqStr = typeof input === 'string' ? input : input.toString();
        const qPos = reqStr.indexOf('?');
        const sp = new URLSearchParams(qPos >= 0 ? reqStr.slice(qPos + 1) : '');
        const target = sp.get('url') || reqStr;

        if (target.includes('auth/pc/flush')) {
          return new Response(JSON.stringify({ status: 200, code: 0 }), { status: 200 });
        }
        if (target.includes('file/sort')) {
          return new Response(
            JSON.stringify({
              status: 200,
              code: 0,
              data: { list: target.includes('temp_dir') ? [] : [{ fid: 'temp_dir', file_name: 'TVBox缓存', dir: true }] },
            }),
            { status: 200 }
          );
        }
        if (target.includes('share/sharepage/save')) {
          return new Response(
            JSON.stringify({ status: 400, code: 41008, message: '分享的stoken过期' }),
            { status: 400 }
          );
        }
        if (target.includes('share/sharepage/token')) {
          return new Response(
            JSON.stringify({ status: 404, code: 41006, message: '分享链接已失效' }),
            { status: 404 }
          );
        }
        return new Response('{}', { status: 200 });
      })
    );

    await expect(
      resolveQuarkPlayPlayback('nd:quark:raw:deadPwd:oldStok:f1:tk1:0:movie.mkv')
    ).rejects.toThrow(/分享链接已失效/);
  });

  it('auto-refreshes expired UC stoken on share save and Ali share_token on ShareLinkTokenInvalid', async () => {
    saveCloudCredentials({
      ucCookie: '__pus=uc_pus_ok; __puus=uc_puus_ok',
      aliRefreshToken: 'ali_refresh_token_32chars_valid02',
    });

    const ucSaveStokens: string[] = [];
    const aliShareTokensSeen: string[] = [];

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const reqStr = typeof input === 'string' ? input : input.toString();
        const qPos = reqStr.indexOf('?');
        const sp = new URLSearchParams(qPos >= 0 ? reqStr.slice(qPos + 1) : '');
        const target = sp.get('url') || reqStr;
        const bodyObj =
          typeof init?.body === 'string' && init.body.startsWith('{')
            ? (JSON.parse(init.body) as Record<string, unknown>)
            : {};

        if (target.includes('auth/pc/flush')) {
          return new Response(JSON.stringify({ status: 200, code: 0 }), {
            status: 200,
            headers: { 'X-TVBox-Set-Cookie': '__puus=uc_puus_fresh' },
          });
        }
        if (target.includes('pc-api.uc.cn') && target.includes('file/sort')) {
          return new Response(
            JSON.stringify({
              status: 200,
              code: 0,
              data: {
                list: target.includes('uc_temp_1')
                  ? []
                  : [{ fid: 'uc_temp_1', file_name: 'TVBox缓存', dir: true }],
              },
            }),
            { status: 200 }
          );
        }
        if (target.includes('pc-api.uc.cn') && target.includes('share/sharepage/token')) {
          return new Response(
            JSON.stringify({ status: 200, code: 0, data: { stoken: 'uc_fresh_stoken' } }),
            { status: 200 }
          );
        }
        if (target.includes('pc-api.uc.cn') && target.includes('share/sharepage/save')) {
          const st = String(bodyObj.stoken || '');
          ucSaveStokens.push(st);
          if (st === 'uc_stale_stoken') {
            return new Response(
              JSON.stringify({ status: 400, code: 41008, message: '分享的stoken过期' }),
              { status: 400 }
            );
          }
          return new Response(
            JSON.stringify({ status: 200, code: 0, data: { task_id: 'uc_task_1' } }),
            { status: 200 }
          );
        }
        if (target.includes('pc-api.uc.cn') && target.includes('/1/clouddrive/task')) {
          return new Response(
            JSON.stringify({
              status: 200,
              code: 0,
              data: { status: 2, save_as: { save_as_top_fids: ['uc_saved_99'] } },
            }),
            { status: 200 }
          );
        }
        if (target.includes('pc-api.uc.cn') && target.includes('file/download')) {
          return new Response(
            JSON.stringify({
              status: 200,
              code: 0,
              data: [{ download_url: 'https://dl-pc.uc.cn/uc_ep1.mkv' }],
            }),
            { status: 200 }
          );
        }
        if (target === 'https://dl-pc.uc.cn/uc_ep1.mkv') {
          return new Response(new Uint8Array(64), { status: 206 });
        }

        // Ali endpoints
        if (target.includes('auth.aliyundrive.com/v2/account/token')) {
          return new Response(
            JSON.stringify({
              access_token: 'ali_access_1',
              default_drive_id: 'drv_1',
              resource_drive_id: 'drv_1',
            }),
            { status: 200 }
          );
        }
        if (target.includes('/v2/share_link/get_share_token')) {
          return new Response(JSON.stringify({ share_token: 'ali_fresh_share_token' }), {
            status: 200,
          });
        }
        if (target.includes('/v2/file/get_share_link_download_url')) {
          const reqHeaders = new Headers(init?.headers);
          const extraRaw = reqHeaders.get('X-TVBox-Extra-Headers');
          const parsedHeaders = extraRaw ? (JSON.parse(extraRaw) as Record<string, string>) : {};
          const tok = parsedHeaders['x-share-token'] || '';
          aliShareTokensSeen.push(tok);
          if (tok === 'ali_stale_share_token') {
            return new Response(
              JSON.stringify({
                code: 'ShareLinkTokenInvalid',
                message: 'ShareLinkToken is invalid',
              }),
              { status: 401 }
            );
          }
          return new Response(
            JSON.stringify({ download_url: 'https://cn-beijing-data.aliyundrive.net/ep1.mkv' }),
            { status: 200 }
          );
        }

        return new Response('{}', { status: 200 });
      })
    );

    const ucRes = await resolveUcPlayPlayback(
      'nd:uc:raw:ucPwd1:uc_stale_stoken:uc_fid_1:uc_tk_1:0:ep1.mkv'
    );
    expect(ucRes.rawUrl).toBe('https://dl-pc.uc.cn/uc_ep1.mkv');
    expect(ucSaveStokens).toEqual(['uc_stale_stoken', 'uc_fresh_stoken']);

    const aliRes = await resolveAliPlayPlayback(
      'nd:ali:raw:aliShare1:ali_stale_share_token:ali_file_1:ep1.mkv'
    );
    expect(aliRes.rawUrl).toBe('https://cn-beijing-data.aliyundrive.net/ep1.mkv');
    expect(aliShareTokensSeen).toEqual(['ali_stale_share_token', 'ali_fresh_share_token']);
  });

  it('uses Quark fast-transfer acquire_dl_token speedup channel, caches token, refreshes on expiry, and supports batch_send fallback', async () => {
    saveCloudCredentials({ quarkCookie: '__pus=quark_sp_pus; __puus=quark_sp_puus' });

    let tokenAcquireCalls = 0;
    let cdnProbeCalls = 0;
    let batchSendCalls = 0;
    let rejectTok1 = false;
    let forceStage2 = false;

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const reqStr = typeof input === 'string' ? input : input.toString();
        const qPos = reqStr.indexOf('?');
        const sp = new URLSearchParams(qPos >= 0 ? reqStr.slice(qPos + 1) : '');
        const target = sp.get('url') || reqStr;
        const bodyText = typeof init?.body === 'string' ? init.body : '';

        if (target.includes('auth/pc/flush')) {
          return new Response(JSON.stringify({ status: 200, code: 0 }), {
            status: 200,
            headers: { 'X-TVBox-Set-Cookie': '__puus=fresh_puus' },
          });
        }
        if (target.includes('chat/conv/msg/batch_send')) {
          batchSendCalls += 1;
          return new Response(
            JSON.stringify({ code: 0, data: { msg_list: [{ store_msg_id: '77665544' }] } }),
            { status: 200 }
          );
        }
        if (target.includes('chat/conv/file/acquire_dl_token')) {
          if (forceStage2 && !bodyText.includes('77665544')) {
            return new Response(JSON.stringify({ code: 40001, message: 'need batch_send' }), {
              status: 200,
            });
          }
          tokenAcquireCalls += 1;
          return new Response(
            JSON.stringify({
              code: 0,
              data: {
                token: `ts_speedup_tok_${tokenAcquireCalls}`,
                expired_timestamp: 4_102_444_800,
              },
            }),
            { status: 200, headers: { 'X-TVBox-Set-Cookie': `__puus=sp_puus_${tokenAcquireCalls}` } }
          );
        }
        if (target.includes('drive-pc.quark.cn/1/clouddrive/file/download') && target.includes('ve=6.9.7.761')) {
          const reqHeaders = new Headers(init?.headers);
          expect(reqHeaders.get('X-TVBox-UA') || '').toContain('QuarkPC/6.9.7.761');
          const parsed = JSON.parse(bodyText || '{}') as {
            speedup_session?: string;
            token?: string;
          };
          expect(parsed.speedup_session).toBe('');
          if (rejectTok1 && parsed.token === 'ts_speedup_tok_1') {
            return new Response(JSON.stringify({ code: 40300, message: 'token expired' }), {
              status: 403,
            });
          }
          const dlUrl =
            parsed.token === 'ts_speedup_tok_3'
              ? 'https://dl-c-hz.quark.cn/stage2_fast.mkv'
              : parsed.token === 'ts_speedup_tok_2'
                ? 'https://dl-c-zb-u.quark.cn/refreshed_fast.mkv'
                : 'https://dl-c-zb-u.quark.cn/direct_fast.mkv';
          return new Response(
            JSON.stringify({ code: 0, data: [{ download_url: dlUrl }] }),
            { status: 200, headers: { 'X-TVBox-Set-Cookie': '__puus=dl_rotated' } }
          );
        }
        if (target.includes('dl-c-')) {
          cdnProbeCalls += 1;
          return new Response(new Uint8Array(64), { status: 206 });
        }
        return new Response('{}', { status: 200 });
      })
    );

    // 1) Direct acquire_dl_token -> dl-c-* speedup URL without wasting pre-probe
    const r1 = await resolveQuarkOwnedFilePlayback('fid_sp_1', 'movie.mkv', 'raw');
    expect(r1.rawUrl).toBe('https://dl-c-zb-u.quark.cn/direct_fast.mkv');
    expect(r1.streamUrl).toContain('QuarkPC%2F6.9.7.761');
    expect(tokenAcquireCalls).toBe(1);
    expect(cdnProbeCalls).toBe(0);

    // 2) Cached grant reused on second call
    const r2 = await resolveQuarkOwnedFilePlayback('fid_sp_2', 'movie2.mkv', 'raw');
    expect(r2.rawUrl).toBe('https://dl-c-zb-u.quark.cn/direct_fast.mkv');
    expect(tokenAcquireCalls).toBe(1);

    // 3) Expired token rejected -> auto-refresh acquires tok_2
    rejectTok1 = true;
    const r3 = await resolveQuarkOwnedFilePlayback('fid_sp_3', 'movie3.mkv', 'raw');
    expect(r3.rawUrl).toBe('https://dl-c-zb-u.quark.cn/refreshed_fast.mkv');
    expect(tokenAcquireCalls).toBe(2);

    // 4) Clear cache + fail Stage 1 -> Stage 2 batch_send fallback acquires tok_3
    clearNetdiskPerfCaches();
    forceStage2 = true;
    const r4 = await resolveQuarkOwnedFilePlayback('fid_sp_4', 'movie4.mkv', 'raw');
    expect(r4.rawUrl).toBe('https://dl-c-hz.quark.cn/stage2_fast.mkv');
    expect(batchSendCalls).toBe(1);
    expect(tokenAcquireCalls).toBe(3);
  });

  it('classifies Quark 41011 分享地址已失效 as dead share, anchors root pdir_fid to 0, and DualCorePlayer auto-refreshes stale detail to live 夸父原画', async () => {
    // 1) Quark 41011 ("分享地址已失效") is a dead share link, NOT an expired stoken
    expect(isCloudShareDead(41011, '分享地址已失效')).toBe(true);
    expect(isCloudShareTokenExpired(41011, '分享地址已失效')).toBe(false);
    expect(isCloudShareExpiredOrDeadError('该分享链接已失效，请切换其他线路')).toBe(true);
    expect(isCloudShareExpiredOrDeadError('该资源分享链接已过期，请返回重新进入或切换其他线路')).toBe(true);
    expect(isCloudShareExpiredOrDeadError('夸克网盘剩余空间不足，请清理空间或切换其他线路')).toBe(false);

    saveCloudCredentials({ quarkCookie: '__pus=quark_pus_ok; __puus=quark_puus_ok' });

    const seenDetailPdirs: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const reqStr = typeof input === 'string' ? input : input.toString();
        if (reqStr.includes('stats=1')) {
          return new Response(JSON.stringify({ bps: 0, activeWorkers: 0 }), { status: 200 });
        }
        const qPos = reqStr.indexOf('?');
        const sp = new URLSearchParams(qPos >= 0 ? reqStr.slice(qPos + 1) : '');
        const target = sp.get('url') || reqStr;
        const bodyObj =
          typeof init?.body === 'string' && init.body.startsWith('{')
            ? (JSON.parse(init.body) as Record<string, unknown>)
            : {};

        if (target.includes('auth/pc/flush')) {
          return new Response(JSON.stringify({ status: 200, code: 0 }), {
            status: 200,
            headers: { 'X-TVBox-Set-Cookie': '__puus=fresh_puus_ok' },
          });
        }
        if (target.includes('share/sharepage/token')) {
          if (bodyObj.pwd_id === 'c25cc5e624f1') {
            return new Response(
              JSON.stringify({ status: 404, code: 41011, message: '分享地址已失效' }),
              { status: 404 }
            );
          }
          return new Response(
            JSON.stringify({ status: 200, code: 0, data: { stoken: 'live_stoken_d0cb' } }),
            { status: 200 }
          );
        }
        if (target.includes('share/sharepage/detail')) {
          const u = new URL(target);
          seenDetailPdirs.push(u.searchParams.get('pdir_fid') || '');
          // Return sharer's private pdir_fid at share root — must be anchored to '0', NOT leaked!
          return new Response(
            JSON.stringify({
              status: 200,
              code: 0,
              data: {
                list: [
                  {
                    fid: 'ep1_live_fid',
                    file_name: 'E01.mov',
                    dir: false,
                    file: true,
                    pdir_fid: 'sharer_private_root_fid_should_not_leak',
                    share_fid_token: 'live_fid_tok_1',
                    size: 3_000_000_000,
                  },
                ],
              },
            }),
            { status: 200 }
          );
        }
        if (target.includes('file/sort')) {
          return new Response(
            JSON.stringify({
              status: 200,
              code: 0,
              data: {
                list: target.includes('temp_dir')
                  ? []
                  : [{ fid: 'temp_dir', file_name: 'TVBox缓存', dir: true }],
              },
            }),
            { status: 200 }
          );
        }
        if (target.includes('share/sharepage/save')) {
          if (bodyObj.pwd_id === 'c25cc5e624f1') {
            return new Response(
              JSON.stringify({ status: 404, code: 41011, message: '分享地址已失效' }),
              { status: 404 }
            );
          }
          return new Response(
            JSON.stringify({ status: 200, code: 0, data: { task_id: 'live_task_1' } }),
            { status: 200 }
          );
        }
        if (target.includes('/1/clouddrive/task')) {
          return new Response(
            JSON.stringify({
              status: 200,
              code: 0,
              data: { status: 2, save_as: { save_as_top_fids: ['saved_live_fid_1'] } },
            }),
            { status: 200 }
          );
        }
        if (target.includes('file/download')) {
          return new Response(
            JSON.stringify({
              status: 200,
              code: 0,
              data: [{ download_url: 'https://dl-pc.quark.cn/tomorrow_land_e01.mp4' }],
            }),
            { status: 200 }
          );
        }
        if (target === 'https://dl-pc.quark.cn/tomorrow_land_e01.mp4') {
          return new Response(new Uint8Array(64), { status: 206 });
        }
        return new Response('{}', { status: 200 });
      })
    );

    // 2) Root-level Quark listing anchors parentFid to '0' instead of sharer private fid
    const eps = await listQuarkShareEpisodes('https://pan.quark.cn/s/d0cb871e444f');
    expect(eps).toHaveLength(1);
    expect(eps[0].url).toContain(':0:E01.mov');
    expect(eps[0].url).not.toContain('sharer_private_root_fid_should_not_leak');

    // 3) DualCorePlayer auto-refreshes stale cached detail (dead c25cc5e624f1 -> live d0cb871e444f)
    const staleDetail: VodDetail = {
      vod_id: '519352',
      vod_name: '明日乐园（臻彩）',
      vod_pic: '',
      siteKey: 'wogg',
      siteName: '玩偶哥哥',
      playLines: [
        {
          name: '夸父原画',
          siteKey: 'wogg',
          siteName: '玩偶哥哥',
          cloudProvider: 'quark',
          episodes: [
            {
              name: '第01集',
              url: 'nd:quark:raw:c25cc5e624f1:dead_stoken:old_fid:old_tok:0:E01.mov',
              netdiskType: 'quark',
            },
          ],
        },
        {
          name: '夸父普画',
          siteKey: 'wogg',
          siteName: '玩偶哥哥',
          cloudProvider: 'quark',
          episodes: [
            {
              name: '第01集',
              url: 'nd:quark:hls:c25cc5e624f1:dead_stoken:old_fid:old_tok:0:E01.mov',
              netdiskType: 'quark',
            },
          ],
        },
      ],
    };

    const freshDetail: VodDetail = {
      ...staleDetail,
      playLines: [
        {
          name: '夸父原画',
          siteKey: 'wogg',
          siteName: '玩偶哥哥',
          cloudProvider: 'quark',
          episodes: [
            {
              name: '第01集',
              url: 'nd:quark:raw:d0cb871e444f:live_stoken_d0cb:ep1_live_fid:live_fid_tok_1:0:E01.mov',
              netdiskType: 'quark',
            },
          ],
        },
      ],
    };

    let refreshCalls = 0;
    const Wrapper: React.FC = () => {
      const [det, setDet] = React.useState<VodDetail>(staleDetail);
      const [sel, setSel] = React.useState({ l: 0, e: 0 });
      return React.createElement(DualCorePlayer, {
        detail: det,
        initialLineIndex: sel.l,
        initialEpisodeIndex: sel.e,
        subscription: null,
        onRouteSelectionChange: (l, e) => setSel({ l, e }),
        onRefreshStaleDetail: async () => {
          refreshCalls += 1;
          setDet(freshDetail);
          return freshDetail;
        },
        onClose: () => {},
      });
    };

    root = createRoot(container);
    act(() => {
      root?.render(React.createElement(Wrapper));
    });
    await flushAsync(14);

    expect(refreshCalls).toBe(1);
    const video = container.querySelector('video') as HTMLVideoElement | null;
    expect(video?.src || '').toContain('tomorrow_land_e01.mp4');
    expect(container.textContent || '').not.toContain('分享链接已过期');
    expect(container.textContent || '').not.toContain('分享链接已失效');
    expect(seenDetailPdirs[0]).toBe('0');
  });

  it('DetailModalView restores exact selected line, episode highlight, and chunk when returning from player', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response('#EXTM3U\n#EXTINF:6.0,\nseg0.ts\n', {
          status: 200,
          headers: { 'content-type': 'application/vnd.apple.mpegurl' },
        })
      )
    );

    const episodesLine0 = Array.from({ length: 45 }, (_, i) => ({
      name: `第${String(i + 1).padStart(2, '0')}集`,
      url: `https://cdn0.example.com/ep${i + 1}.m3u8`,
    }));
    const episodesLine1 = Array.from({ length: 45 }, (_, i) => ({
      name: `第${String(i + 1).padStart(2, '0')}集`,
      url: `https://cdn1.example.com/ep${i + 1}.m3u8`,
    }));
    const detail: VodDetail = {
      vod_id: 'vod_sel_1',
      vod_name: '测试剧集',
      vod_pic: '',
      siteKey: 'site_a',
      siteName: '站点A',
      playLines: [
        { name: '站点A · 线路A+', siteKey: 'site_a', siteName: '站点A', episodes: episodesLine0 },
        { name: '站点A · 线路QS+', siteKey: 'site_a', siteName: '站点A', episodes: episodesLine1 },
      ],
    };

    const playedArgs: Array<[number, number, number | undefined]> = [];
    root = createRoot(container);
    act(() => {
      root?.render(
        React.createElement(DetailModalView, {
          detail,
          loading: false,
          savedSelection: { lineIndex: 1, episodeIndex: 42 },
          onPlayEpisode: (l, e, r) => playedArgs.push([l, e, r]),
          onOpenQrLogin: () => {},
          onBack: () => {},
        })
      );
    });
    await flushAsync(8);

    // Line 1 pill must remain active even after stream probes complete (NOT reset to Line 0)
    const line0Btn = container.querySelector('[data-testid="detail-line-pill-0"]');
    const line1Btn = container.querySelector('[data-testid="detail-line-pill-1"]');
    expect(line0Btn?.className).not.toContain('is-active');
    expect(line1Btn?.className).toContain('is-active');

    // Episode 42 (in 2nd chunk: 41-45) must be visible AND highlighted as active!
    const ep42Btn = container.querySelector('[data-testid="episode-btn-42"]');
    expect(ep42Btn).not.toBeNull();
    expect(ep42Btn?.className).toContain('is-active');

    // Clicking primary play CTA resumes the preserved line 1 + episode 42 and shows its label
    const primaryBtn = container.querySelector('[data-testid="detail-play-btn"]') as HTMLButtonElement | null;
    expect(primaryBtn).not.toBeNull();
    expect(primaryBtn?.textContent || '').toContain('第43集');
    act(() => {
      primaryBtn?.click();
    });
    expect(playedArgs).toEqual([[1, 42, 0]]);
  });
});
