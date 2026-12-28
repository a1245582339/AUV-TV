// @vitest-environment jsdom
import React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  matchRelayEpisodeIndex,
  matchRelayLineIndex,
} from '../../src/engine/spiderRouter';
import { DualCorePlayer } from '../../src/player/DualCorePlayer';
import {
  clearWatchHistory,
  getWatchHistory,
  saveWatchProgress,
} from '../../src/storage/localStore';
import {
  clearAllPageCaches,
  readVodDetailCacheByTitle,
  writeVodDetailCache,
} from '../../src/storage/pageCache';
import {
  applyMergedSyncStateToLocal,
  buildLocalSyncState,
  mergeSyncStates,
  type SyncStateV2,
} from '../../src/sync/e2eeSync';
import type { VodDetail, VodEpisode, VodPlayLine } from '../../src/types/tvbox';

describe('Continue Watching instant line, episode, cache, sync & in-player relay', () => {
  beforeEach(() => {
    localStorage.clear();
    clearAllPageCaches();
    clearWatchHistory();
  });

  const sampleLines: VodPlayLine[] = [
    {
      name: '普通线路',
      siteKey: 'site1',
      siteName: '站点1',
      episodes: [
        { name: '第01集', url: 'https://cdn.example.com/1.m3u8' },
        { name: '第02集', url: 'https://cdn.example.com/2.m3u8' },
      ],
    },
    {
      name: '夸父原画',
      siteKey: 'site1',
      siteName: '站点1',
      cloudProvider: 'quark',
      episodes: [
        { name: 'S02E01', url: 'nd:quark:raw:p1:s1:f1:t1:0:ep1.mkv' },
        { name: 'S02E02', url: 'nd:quark:raw:p1:s1:f2:t2:0:ep2.mkv' },
      ],
    },
    {
      name: '空线路',
      siteKey: 'site1',
      siteName: '站点1',
      episodes: [],
    },
  ];

  it('matches exact saved lineName ahead of fallback lineIndex', () => {
    expect(matchRelayLineIndex(sampleLines, 0, '夸父原画')).toBe(1);
    expect(matchRelayLineIndex(sampleLines, 1, '不存在的线路')).toBe(1);
  });

  it('skips empty lines and falls back to first playable line', () => {
    expect(matchRelayLineIndex(sampleLines, 2, '空线路')).toBe(0);
    expect(matchRelayLineIndex(sampleLines, 99, '')).toBe(0);
  });

  it('matches episode by exact name, numeric index, or clamped fallback index', () => {
    const eps: VodEpisode[] = [
      { name: '第01集', url: 'u1' },
      { name: '第02集', url: 'u2' },
      { name: '第03集', url: 'u3' },
    ];
    expect(matchRelayEpisodeIndex(eps, 0, '第02集')).toBe(1);
    expect(matchRelayEpisodeIndex(eps, 0, 'EP3')).toBe(2);
    expect(matchRelayEpisodeIndex(eps, 99, '')).toBe(2);
  });

  it('resolves cached VodDetail via normalized title fallback index even when siteKey/vodId differ', () => {
    const detail: VodDetail = {
      vod_id: 'vod_99',
      vod_name: '[4K] 梦响年代 (2026)',
      vod_pic: 'https://img.example.com/mx.jpg',
      siteKey: 'fy',
      siteName: '风云',
      playLines: sampleLines,
    };
    writeVodDetailCache('fy', 'vod_99', detail);

    const hit = readVodDetailCacheByTitle('梦响年代');
    expect(hit?.data.vod_id).toBe('vod_99');
    expect(hit?.data.siteKey).toBe('fy');
    expect(hit?.data.playLines).toHaveLength(3);
  });

  it('preserves episodeUrl and lineSiteKey across local saves and multi-device sync merges', () => {
    saveWatchProgress({
      vod_id: '42',
      vod_name: '梦响年代',
      vod_pic: 'https://img.example.com/mx.jpg',
      siteKey: 'fy',
      siteName: '风云',
      lineSiteKey: 'fy_cdn',
      lineIndex: 1,
      lineName: '极速',
      episodeIndex: 1,
      episodeName: '第02集',
      episodeUrl: 'https://cdn.example.com/ep02.m3u8',
      positionSec: 320,
      durationSec: 2700,
    });

    // Updating progress for the same episode without episodeUrl preserves the saved URL
    saveWatchProgress({
      vod_id: '42',
      vod_name: '梦响年代',
      vod_pic: 'https://img.example.com/mx.jpg',
      siteKey: 'fy',
      siteName: '风云',
      lineIndex: 1,
      lineName: '极速',
      episodeIndex: 1,
      episodeName: '第02集',
      episodeUrl: '',
      positionSec: 480,
      durationSec: 2700,
    });
    expect(getWatchHistory()[0].episodeUrl).toBe('https://cdn.example.com/ep02.m3u8');
    expect(getWatchHistory()[0].lineSiteKey).toBe('fy_cdn');

    const localState = buildLocalSyncState(false, 2000);
    expect(localState.history[0].episodeUrl).toBe('https://cdn.example.com/ep02.m3u8');
    expect(localState.history[0].lineSiteKey).toBe('fy_cdn');

    // Simulate a newer remote entry from an older client that lacks episodeUrl
    const remoteLegacy: SyncStateV2 = {
      schemaVersion: 2,
      groupId: 'grp1',
      version: 3,
      updatedAt: 5000,
      subscriptions: null,
      devices: [],
      history: [
        {
          normKey: '梦响年代',
          title: '梦响年代',
          poster: 'https://img.example.com/mx.jpg',
          siteKey: 'fy',
          siteName: '风云',
          vodId: '42',
          lineIndex: 1,
          lineName: '极速',
          episodeIndex: 1,
          episodeName: '第02集',
          positionSec: 640,
          durationSec: 2700,
          updatedAt: Date.now() + 10_000,
          deleted: false,
        },
      ],
      follows: [],
      siteHealth: {},
    };

    const merged = mergeSyncStates(localState, remoteLegacy, false);
    expect(merged.history[0].positionSec).toBe(640);
    expect(merged.history[0].episodeUrl).toBe('https://cdn.example.com/ep02.m3u8');
    expect(merged.history[0].lineSiteKey).toBe('fy_cdn');

    // Apply onto a brand new device (empty local history) -> episodeUrl & lineSiteKey restored for 0ms Tier 1!
    clearWatchHistory();
    applyMergedSyncStateToLocal(merged, false);
    const restored = getWatchHistory()[0];
    expect(restored.positionSec).toBe(640);
    expect(restored.episodeUrl).toBe('https://cdn.example.com/ep02.m3u8');
    expect(restored.lineSiteKey).toBe('fy_cdn');
  });

  it('renders Tier-2 in-player relay resolving indicator and Retry/Search error actions cleanly', () => {
    const placeholderDetail: VodDetail = {
      vod_id: 'legacy_1',
      vod_name: '梦响年代',
      vod_pic: '',
      siteKey: 'fy',
      siteName: '风云',
      playLines: [],
    };

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const onRetryRelay = vi.fn();
    const onSearchOtherSites = vi.fn();
    const onClose = vi.fn();

    try {
      act(() => {
        root.render(
          React.createElement(DualCorePlayer, {
            detail: placeholderDetail,
            initialLineIndex: 0,
            initialEpisodeIndex: 0,
            initialPositionSec: 615,
            relayResolving: true,
            relayError: null,
            pendingEpisodeName: '第02集',
            subscription: null,
            onRetryRelay,
            onSearchOtherSites,
            onClose,
          })
        );
      });

      expect(container.querySelector('[data-testid="player-relay-status"]')?.textContent).toContain(
        '正在定位续播片源'
      );
      expect(container.querySelector('.tv-osd-title')?.textContent).toContain('梦响年代 · 第02集');

      // Transition to Tier-2 failure -> displays in-player Retry + Search Other Sources + Back
      act(() => {
        root.render(
          React.createElement(DualCorePlayer, {
            detail: placeholderDetail,
            initialLineIndex: 0,
            initialEpisodeIndex: 0,
            initialPositionSec: 615,
            relayResolving: false,
            relayError: '未找到可用的续播片源，可重试或搜索其他源继续观看',
            pendingEpisodeName: '第02集',
            subscription: null,
            onRetryRelay,
            onSearchOtherSites,
            onClose,
          })
        );
      });

      const errorCard = container.querySelector('[data-testid="player-error-card"]');
      expect(errorCard?.textContent).toContain('未找到可用的续播片源');

      const retryBtn = container.querySelector('[data-testid="player-retry-btn"]') as HTMLButtonElement;
      const searchBtn = container.querySelector(
        '[data-testid="player-error-search-other-btn"]'
      ) as HTMLButtonElement;
      expect(retryBtn).not.toBeNull();
      expect(searchBtn).not.toBeNull();

      act(() => {
        retryBtn.click();
        searchBtn.click();
      });
      expect(onRetryRelay).toHaveBeenCalledTimes(1);
      expect(onSearchOtherSites).toHaveBeenCalledWith('梦响年代');
    } finally {
      act(() => {
        root.unmount();
      });
      container.remove();
    }
  });
});
