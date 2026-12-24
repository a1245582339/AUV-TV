// @vitest-environment jsdom
import React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AggregatePanView } from '../../src/components/AggregatePanView';
import { HomeVodView } from '../../src/components/HomeVodView';
import {
  clearAllPageCaches,
  getPageCacheStats,
  getRouteScroll,
  isSubscriptionCacheFresh,
  markSubscriptionCacheFresh,
  PAGE_CACHE_TTL,
  readAggregatePanCache,
  readCloudDirCache,
  readLastSearchCache,
  readLiveGroupsCache,
  readPageCache,
  readSearchCache,
  readSiteCategoryCache,
  readSiteHomeCache,
  readVodDetailCache,
  saveRouteScroll,
  writeAggregatePanCache,
  writeCloudDirCache,
  writeLiveGroupsCache,
  writePageCache,
  writeSearchCache,
  writeSiteCategoryCache,
  writeSiteHomeCache,
  writeVodDetailCache,
} from '../../src/storage/pageCache';
import type { AggregatePanDriveGroup, LiveGroup, TvBoxSite, VodDetail, VodItem } from '../../src/types/tvbox';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const SAMPLE_SITE: TvBoxSite = {
  key: 'douban_site',
  name: '豆瓣热播',
  type: 3,
  api: 'csp_DouDouGuard',
  capability: 'ready',
};

const SAMPLE_VOD: VodItem = {
  vod_id: 'vod-101',
  vod_name: '三体',
  vod_pic: 'https://img.example.com/santi.jpg',
  vod_remarks: '30集全',
  siteKey: 'douban_site',
  siteName: '豆瓣热播',
};

describe('Persistent SWR Page Cache (src/storage/pageCache.ts)', () => {
  beforeEach(() => {
    localStorage.clear();
    clearAllPageCaches();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('persists site home, category, detail, live, search, pan, and cloud dir payloads across reads', () => {
    const subUrl = 'https://sub.example.com/tv.json';

    writeSiteHomeCache(subUrl, SAMPLE_SITE.key, {
      categories: [{ type_id: '1', type_name: '热门电影' }],
      recommend: [SAMPLE_VOD],
      activeCategoryId: '1',
    });
    const homeHit = readSiteHomeCache(subUrl, SAMPLE_SITE.key);
    expect(homeHit?.isFresh).toBe(true);
    expect(homeHit?.data.activeCategoryId).toBe('1');
    expect(homeHit?.data.recommend).toHaveLength(1);

    writeSiteCategoryCache(subUrl, SAMPLE_SITE.key, '1', {
      list: [SAMPLE_VOD],
      page: 2,
      pageCount: 5,
    });
    const catHit = readSiteCategoryCache(subUrl, SAMPLE_SITE.key, '1');
    expect(catHit?.isFresh).toBe(true);
    expect(catHit?.data.page).toBe(2);
    expect(catHit?.data.list[0].vod_name).toBe('三体');

    const detail: VodDetail = {
      vod_id: 'vod-101',
      vod_name: '三体',
      vod_pic: SAMPLE_VOD.vod_pic,
      siteKey: 'douban_site',
      siteName: '豆瓣热播',
      playLines: [
        {
          name: '线路1',
          siteKey: 'douban_site',
          siteName: '豆瓣热播',
          episodes: [{ name: '第01集', url: 'https://cdn.example/1.m3u8' }],
        },
      ],
    };
    writeVodDetailCache('douban_site', 'vod-101', detail);
    expect(readVodDetailCache('douban_site', 'vod-101')?.data.playLines).toHaveLength(1);

    const liveGroups: LiveGroup[] = [
      {
        name: '央视',
        channels: [
          {
            id: 'cctv1',
            name: 'CCTV1',
            group: '央视',
            lines: [{ label: '线路1', url: 'https://live.example/cctv1.m3u8' }],
          },
        ],
      },
    ];
    writeLiveGroupsCache('https://live.example/iptv.m3u', liveGroups);
    expect(readLiveGroupsCache('https://live.example/iptv.m3u')?.data[0].channels[0].name).toBe('CCTV1');

    writeSearchCache(subUrl, true, {
      query: '庆余年',
      results: [SAMPLE_VOD],
      siteFilter: 'douban_site',
    });
    expect(readSearchCache(subUrl, true, '庆余年')?.data.siteFilter).toBe('douban_site');
    expect(readLastSearchCache(subUrl, true)?.data.query).toBe('庆余年');
    expect(readLastSearchCache(subUrl, false)).toBeNull();

    const panGroups: AggregatePanDriveGroup[] = [
      {
        provider: 'quark',
        brandName: '夸克网盘',
        alias: '夸父',
        items: [{ title: '庆余年 4K HDR', url: 'https://pan.quark.cn/s/abc', provider: 'quark' }],
      },
    ];
    writeAggregatePanCache('庆余年', panGroups);
    expect(readAggregatePanCache('庆余年')?.data[0].items[0].title).toBe('庆余年 4K HDR');

    writeCloudDirCache('quark', '0', [
      {
        fid: 'f1',
        fileName: 'movie.mkv',
        isDir: false,
        isVideo: true,
        sizeBytes: 1024,
        updatedAt: Date.now(),
      },
    ]);
    expect(readCloudDirCache('quark', '0')?.data[0].fileName).toBe('movie.mkv');

    expect(isSubscriptionCacheFresh(subUrl)).toBe(false);
    markSubscriptionCacheFresh(subUrl);
    expect(isSubscriptionCacheFresh(subUrl)).toBe(true);

    const stats = getPageCacheStats();
    expect(stats.entries).toBeGreaterThanOrEqual(7);
    expect(stats.bytes).toBeGreaterThan(0);

    saveRouteScroll('vod::douban_site::1', 640);
    expect(getRouteScroll('vod::douban_site::1')).toBe(640);

    clearAllPageCaches();
    expect(readSiteHomeCache(subUrl, SAMPLE_SITE.key)).toBeNull();
    expect(getPageCacheStats().entries).toBe(0);
    expect(getRouteScroll('vod::douban_site::1')).toBe(0);
  });

  it('distinguishes fresh vs stale-while-revalidate vs expired entries and flushes L1 when localStorage is cleared', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-24T00:00:00Z'));

    writePageCache('custom::k1', { title: 'cached' });
    expect(
      readPageCache<{ title: string }>('custom::k1', {
        freshTtlMs: 60_000,
        maxStaleMs: 300_000,
      })?.isFresh
    ).toBe(true);

    // Past fresh TTL, still inside stale display window -> returns cached payload with isFresh=false
    vi.advanceTimersByTime(90_000);
    const staleHit = readPageCache<{ title: string }>('custom::k1', {
      freshTtlMs: 60_000,
      maxStaleMs: 300_000,
    });
    expect(staleHit).not.toBeNull();
    expect(staleHit?.isFresh).toBe(false);
    expect(staleHit?.data.title).toBe('cached');

    // External localStorage.clear() automatically invalidates L1 memory store via epoch mismatch
    localStorage.clear();
    expect(
      readPageCache<{ title: string }>('custom::k1', {
        freshTtlMs: 60_000,
        maxStaleMs: 300_000,
      })
    ).toBeNull();

    // Past maxStaleMs -> expired
    writePageCache('custom::k2', { title: 'old' });
    vi.advanceTimersByTime(PAGE_CACHE_TTL.SITE_HOME_STALE_MS + 1000);
    expect(
      readPageCache<{ title: string }>('custom::k2', {
        freshTtlMs: PAGE_CACHE_TTL.SITE_HOME_FRESH_MS,
        maxStaleMs: PAGE_CACHE_TTL.SITE_HOME_STALE_MS,
      })
    ).toBeNull();
  });

  it('recovers gracefully from localStorage QuotaExceededError without disturbing user data', () => {
    localStorage.setItem('tvbox.cloud_creds.v1', JSON.stringify({ quarkCookie: 'keep-me' }));
    writePageCache('quota::a', 'A'.repeat(2000));
    writePageCache('quota::b', 'B'.repeat(2000));

    let failedOnce = false;
    const origSetItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (
      this: Storage,
      key: string,
      value: string
    ) {
      if (key.includes('quota::c') && !failedOnce) {
        failedOnce = true;
        throw new DOMException('QuotaExceededError', 'QuotaExceededError');
      }
      return origSetItem.call(this, key, value);
    });

    expect(() => writePageCache('quota::c', 'C'.repeat(2000))).not.toThrow();
    expect(readPageCache<string>('quota::c', { freshTtlMs: 60_000, maxStaleMs: 60_000 })?.data).toBe(
      'C'.repeat(2000)
    );
    expect(localStorage.getItem('tvbox.cloud_creds.v1')).toContain('keep-me');
  });

  it('renders poster skeleton cards on cold HomeVodView miss and instant cached posters during background refresh', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => {
      root.render(
        React.createElement(HomeVodView, {
          site: SAMPLE_SITE,
          hasSubscription: true,
          categories: [{ type_id: '1', type_name: '电影' }],
          activeCategoryId: '__recommend__',
          items: [],
          loading: true,
          refreshing: false,
          loadingMore: false,
          hasMore: false,
          errorMsg: null,
          onSelectCategory: () => {},
          onRefresh: () => {},
          onLoadMore: () => {},
          onSelectVod: () => {},
          onOpenConfig: () => {},
          onOpenLiveConfig: () => {},
          onOpenCloudConfig: () => {},
          onOpenQrLogin: () => {},
        })
      );
    });

    expect(container.querySelector('[data-testid="vod-loading"]')?.className).toContain(
      'tv-skeleton-grid'
    );
    expect(container.querySelectorAll('.tv-poster-skeleton').length).toBe(12);

    // When cached items exist and refreshing=true in background, posters stay visible (no blank screen!)
    act(() => {
      root.render(
        React.createElement(HomeVodView, {
          site: SAMPLE_SITE,
          hasSubscription: true,
          categories: [{ type_id: '1', type_name: '电影' }],
          activeCategoryId: '__recommend__',
          items: [SAMPLE_VOD],
          loading: false,
          refreshing: true,
          loadingMore: false,
          hasMore: false,
          errorMsg: null,
          onSelectCategory: () => {},
          onRefresh: () => {},
          onLoadMore: () => {},
          onSelectVod: () => {},
          onOpenConfig: () => {},
          onOpenLiveConfig: () => {},
          onOpenCloudConfig: () => {},
          onOpenQrLogin: () => {},
        })
      );
    });

    expect(container.querySelector('[data-testid="vod-poster-grid"]')).not.toBeNull();
    expect(container.textContent).toContain('三体');
    expect(container.querySelector('[data-testid="home-refresh-btn"]')?.textContent).toContain('同步中');

    act(() => root.unmount());
    container.remove();
  });

  it('hydrates AggregatePanView synchronously from fresh cache with zero loading spinner or network fetch', () => {
    writeAggregatePanCache('流浪地球', [
      {
        provider: 'quark',
        brandName: '夸克网盘',
        alias: '夸父',
        items: [{ title: '流浪地球2 4K 杜比视界', url: 'https://pan.quark.cn/s/xyz', provider: 'quark' }],
      },
    ]);
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    act(() => {
      root.render(
        React.createElement(AggregatePanView, {
          siteKey: 'pan_agg',
          siteName: '聚合盘',
          keyword: '流浪地球',
          canUseNetdisk: true,
          webAccess: {
            loaded: true,
            isDesktopClient: true,
            authConfigured: false,
            needsBootstrap: false,
            authenticated: true,
            user: null,
            canUseWebNetdisk: true,
            isAdmin: true,
            appDownloadUrl: 'https://docs.auvtv.ccwu.cc/download',
          },
          onSelectDrive: () => {},
          onSelectResource: () => {},
          onBackToDrives: () => {},
          onBackExit: () => {},
          onSearchKeyword: () => {},
          onOpenQrLogin: () => {},
        })
      );
    });

    expect(container.querySelector('[data-testid="pan-loading"]')).toBeNull();
    expect(container.textContent).toContain('夸克网盘');
    expect(fetchSpy).not.toHaveBeenCalled();

    act(() => root.unmount());
    container.remove();
  });
});
