// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  cleanSearchKeyword,
  isBonusOrTrailer,
  isDurationCompatible,
  parseBilibiliXml,
  parseEpisodeQuery,
  parseIqiyiXml,
  parseMangoSegmentJson,
  parseTencentSegmentJson,
  parseTitleAndSeason,
  scoreTitleCandidate,
  throttleDanmakuDensity,
} from '../../src/engine/danmaku';
import { getPlayerSettings, savePlayerSettings } from '../../src/storage/localStore';
import { DualCorePlayer } from '../../src/player/DualCorePlayer';
import type { VodDetail } from '../../src/types/tvbox';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../../src/engine/spiderRouter', () => ({
  resolveEpisodePlayback: vi.fn(() => new Promise(() => {})),
}));

vi.mock('../../src/player/nativeMpvBridge', () => ({
  checkNativeMpvAvailability: vi.fn(async () => ({ available: false })),
  formatMpvTrackLabel: vi.fn(() => ''),
  getDesktopWindowFullscreen: vi.fn(async () => false),
  getNativeMpvState: vi.fn(async () => null),
  openNativeMpv: vi.fn(async () => {}),
  openNativeMpvPlaylist: vi.fn(async () => {}),
  seekNativeMpv: vi.fn(async () => {}),
  selectNativeMpvAudioTrack: vi.fn(async () => {}),
  selectNativeMpvSubTrack: vi.fn(async () => {}),
  setDesktopWindowFullscreen: vi.fn(async () => false),
  setNativeMpvAspectMode: vi.fn(async () => {}),
  setNativeMpvHdrPassthrough: vi.fn(async () => {}),
  setNativeMpvMuted: vi.fn(async () => {}),
  setNativeMpvSpeed: vi.fn(async () => {}),
  stopNativeMpv: vi.fn(async () => {}),
  toggleNativeMpvPause: vi.fn(async () => {}),
}));

describe('Native Multi-Platform Danmaku Engine', () => {
  let host: HTMLDivElement | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    localStorage.clear();
    host = document.createElement('div');
    document.body.appendChild(host);
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    if (host) {
      host.remove();
      host = null;
    }
    vi.restoreAllMocks();
  });

  it('strictly disambiguates seasons and rejects commentary/non-main results', () => {
    const qS2 = parseTitleAndSeason('庆余年 第二季');
    expect(qS2.season).toBe(2);
    expect(qS2.baseNorm).toBe('庆余年');

    expect(scoreTitleCandidate(qS2, '<em>庆余年</em>第二季')).toBeGreaterThanOrEqual(95);
    expect(scoreTitleCandidate(qS2, '庆余年2')).toBeGreaterThanOrEqual(95);
    expect(scoreTitleCandidate(qS2, '庆余年')).toBe(0);
    expect(scoreTitleCandidate(qS2, '庆余年 第一季')).toBe(0);
    expect(scoreTitleCandidate(qS2, '庆余年第二季解说')).toBe(0);

    const qS1 = parseTitleAndSeason('庆余年');
    expect(qS1.season).toBeNull();
    expect(scoreTitleCandidate(qS1, '庆余年')).toBeGreaterThanOrEqual(95);
    expect(scoreTitleCandidate(qS1, '庆余年第一季')).toBeGreaterThanOrEqual(95);
    expect(scoreTitleCandidate(qS1, '庆余年第二季')).toBe(0);
    expect(scoreTitleCandidate(qS1, '庆余年2')).toBe(0);
  });

  it('cleans quality noise from search keywords while retaining season info', () => {
    expect(cleanSearchKeyword('人生来点甜（臻彩）')).toBe('人生来点甜');
    expect(cleanSearchKeyword('庆余年 第二季 [4K HDR]')).toBe('庆余年 第二季');
    expect(cleanSearchKeyword('洛基 2160P', 2)).toBe('洛基 第二季');
  });

  it('extracts episode numbers, netdisk SxxExx, variety dates, and movie mode accurately', () => {
    const ep = parseEpisodeQuery('第02集', 1, 36);
    expect(ep.episodeNumber).toBe(2);
    expect(ep.isMovie).toBe(false);

    const nd = parseEpisodeQuery('[4.2GB] 洛基.S02E03.2160p.HDR10.mkv', 2, 6);
    expect(nd.seasonHint).toBe(2);
    expect(nd.episodeNumber).toBe(3);

    const variety = parseEpisodeQuery('20261225沉浸版上', 0, 55);
    expect(variety.varietyDate).toBe('20261225');
    expect(variety.varietyPart).toBe('沉浸版上');
    expect(variety.episodeNumber).toBeNull();

    const movie = parseEpisodeQuery('HD中字', 0, 1);
    expect(movie.isMovie).toBe(true);
    expect(movie.episodeNumber).toBeNull();

    expect(isBonusOrTrailer('第03集预告')).toBe(true);
    expect(isBonusOrTrailer('第03集')).toBe(false);
    expect(isDurationCompatible(2700, 2600)).toBe(true);
    expect(isDurationCompatible(2700, 180)).toBe(false);
  });

  it('parses Tencent, iQiyi, MangoTV, and Bilibili danmaku payloads and throttles spam', () => {
    const bili = parseBilibiliXml(
      '<i><d p="12.5,1,25,16777215,0,0,0,1">前方高能 &amp; 来了</d><d p="18,5,25,16711680,0,0,0,2">顶部</d></i>'
    );
    expect(bili).toEqual([
      { timeMs: 12500, text: '前方高能 & 来了', color: '#FFFFFF', mode: 1 },
      { timeMs: 18000, text: '顶部', color: '#FF0000', mode: 5 },
    ]);

    const iqiyi = parseIqiyiXml(
      '<danmu><bulletInfo><content>强哥稳了</content><showTime>35</showTime><color>00ffcc</color><position>0</position></bulletInfo></danmu>'
    );
    expect(iqiyi).toEqual([{ timeMs: 35000, text: '强哥稳了', color: '#00FFCC', mode: 1 }]);

    const qq = parseTencentSegmentJson({
      barrage_list: [
        { time_offset: '8400', content: '小范大人', content_style: '{"color":"#22d3ee","position":1}' },
      ],
    });
    expect(qq).toEqual([{ timeMs: 8400, text: '小范大人', color: '#22D3EE', mode: 1 }]);

    const mgtv = parseMangoSegmentJson({
      data: {
        items: [{ time: 15200, content: '哈哈哈哈', type: 0, v2_color: { color_left: '#ff925e' } }],
      },
    });
    expect(mgtv).toEqual([{ timeMs: 15200, text: '哈哈哈哈', color: '#FF925E', mode: 1 }]);

    const deduped = throttleDanmakuDensity([
      { timeMs: 1000, text: '刷屏', color: '#FFFFFF', mode: 1 },
      { timeMs: 3000, text: '刷屏', color: '#FFFFFF', mode: 1 },
      { timeMs: 15000, text: '刷屏', color: '#FFFFFF', mode: 1 },
    ]);
    expect(deduped).toHaveLength(2);
  });

  it('persists global danmaku toggle in DualCorePlayer controls with pure switch UI', () => {
    const sampleDetail: VodDetail = {
      vod_id: 'dm-1',
      vod_name: '庆余年 第二季',
      vod_pic: '',
      siteKey: 'fy',
      siteName: '风云',
      playLines: [
        {
          name: '自营线路',
          siteKey: 'fy',
          siteName: '风云',
          episodes: [
            { name: '第01集', url: 'https://example.com/1.m3u8' },
            { name: '第02集', url: 'https://example.com/2.m3u8' },
          ],
        },
      ],
    };

    expect(getPlayerSettings().danmakuEnabled).toBe(true);

    root = createRoot(host!);
    act(() => {
      root!.render(
        React.createElement(DualCorePlayer, {
          detail: sampleDetail,
          initialLineIndex: 0,
          initialEpisodeIndex: 0,
          subscription: null,
          onClose: vi.fn(),
        })
      );
    });

    const toggleBtn = host!.querySelector('[data-testid="player-danmaku-toggle"]') as HTMLButtonElement;
    expect(toggleBtn).toBeTruthy();
    expect(toggleBtn.textContent?.trim()).toBe('弹幕');
    expect(toggleBtn.getAttribute('title')).toBeNull();
    expect(toggleBtn.getAttribute('aria-pressed')).toBe('true');
    expect(host!.querySelector('[data-testid="tv-danmaku-canvas"]')).toBeTruthy();

    act(() => {
      toggleBtn.click();
    });

    expect(toggleBtn.getAttribute('aria-pressed')).toBe('false');
    expect(host!.querySelector('[data-testid="tv-danmaku-canvas"]')).toBeNull();
    expect(getPlayerSettings().danmakuEnabled).toBe(false);

    act(() => {
      root!.unmount();
    });

    // Mounting a brand new player session inherits the persisted global OFF state
    root = createRoot(host!);
    act(() => {
      root!.render(
        React.createElement(DualCorePlayer, {
          detail: { ...sampleDetail, vod_id: 'dm-2', vod_name: '狂飙' },
          initialLineIndex: 0,
          initialEpisodeIndex: 0,
          subscription: null,
          onClose: vi.fn(),
        })
      );
    });
    const secondToggle = host!.querySelector('[data-testid="player-danmaku-toggle"]') as HTMLButtonElement;
    expect(secondToggle.getAttribute('aria-pressed')).toBe('false');
    expect(host!.querySelector('[data-testid="tv-danmaku-canvas"]')).toBeNull();

    // Turning back on restores global ON state cleanly
    savePlayerSettings({ ...getPlayerSettings(), danmakuEnabled: true });
    expect(getPlayerSettings().danmakuEnabled).toBe(true);
  });

  it('keeps mobile portrait player controls uncluttered with fullscreen visible and secondary controls in top-right menu', () => {
    const origInnerWidth = window.innerWidth;
    const origMaxTouch = navigator.maxTouchPoints;
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 390 });
    Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: 5 });

    try {
      const sampleDetail: VodDetail = {
        vod_id: 'mob-1',
        vod_name: '明日乐园',
        vod_pic: '',
        siteKey: 'rb',
        siteName: '热播',
        playLines: [
          {
            name: '热播 · 播放',
            siteKey: 'rb',
            siteName: '热播',
            episodes: [
              { name: '1', url: 'https://example.com/1.m3u8' },
              { name: '2', url: 'https://example.com/2.m3u8' },
            ],
          },
          {
            name: '热播 · ff',
            siteKey: 'rb',
            siteName: '热播',
            episodes: [{ name: '1', url: 'https://example.com/ff1.m3u8' }],
          },
        ],
      };

      root = createRoot(host!);
      act(() => {
        root!.render(
          React.createElement(DualCorePlayer, {
            detail: sampleDetail,
            initialLineIndex: 0,
            initialEpisodeIndex: 0,
            subscription: null,
            onClose: vi.fn(),
          })
        );
      });

      // Essential portrait controls present: danmaku, fullscreen, and top-right ⋮ menu
      expect(host!.querySelector('[data-testid="player-danmaku-toggle"]')).toBeTruthy();
      expect(host!.querySelector('[data-testid="player-fullscreen-btn"]')).toBeTruthy();
      const topMoreBtn = host!.querySelector('[data-testid="player-top-more-btn"]') as HTMLButtonElement;
      expect(topMoreBtn).toBeTruthy();

      // Cluttering buttons hidden in non-fullscreen mobile portrait mode
      expect(host!.querySelector('[data-testid="player-lines-drawer-btn"]')).toBeNull();
      expect(host!.querySelector('[data-testid="player-speed-btn"]')).toBeNull();
      expect(host!.querySelector('[data-testid="player-ratio-btn"]')).toBeNull();
      expect(host!.querySelector('[data-testid="player-more-btn"]')).toBeNull();

      // Clicking top-right ⋮ reveals secondary controls (aspect ratio, speed, line switch)
      act(() => {
        topMoreBtn.click();
      });
      const drawer = host!.querySelector('[data-testid="player-more-drawer"]');
      expect(drawer).toBeTruthy();
      expect(drawer?.textContent).toContain('画面');
      expect(drawer?.textContent).toContain('倍速');
      expect(drawer?.textContent).toContain('切换线路');
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: origInnerWidth });
      Object.defineProperty(navigator, 'maxTouchPoints', { configurable: true, value: origMaxTouch });
    }
  });
});
