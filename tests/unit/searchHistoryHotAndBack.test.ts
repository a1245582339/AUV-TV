// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  appendStreamingSearchBatch,
  resetSearchViewMemorySnapshot,
  SearchView,
} from '../../src/components/SearchView';
import {
  buildLiveHotSearchKeywords,
  clearDoubanHotKeywordsCache,
  fetchDoubanHotKeywords,
} from '../../src/engine/douban';
import { parseLocationToRoute, useAppRouter } from '../../src/router/appRouter';
import {
  addSearchKeyword,
  clearSearchHistory,
  getSearchHistory,
  removeSearchKeyword,
} from '../../src/storage/localStore';
import { clearAllPageCaches, writeSearchCache } from '../../src/storage/pageCache';
import type { TvBoxSite, VodItem } from '../../src/types/tvbox';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const aggregateSearchMock = vi.fn();

vi.mock('../../src/engine/spiderRouter', () => ({
  aggregateSearchAcrossSites: (...args: unknown[]) => aggregateSearchMock(...args),
}));

const SITES: TvBoxSite[] = [
  {
    key: 'site_a',
    name: '测试源',
    type: 1,
    api: 'https://api.example.com/vod',
    capability: 'ready',
  },
];

const SAMPLE_VOD: VodItem = {
  vod_id: 'v1',
  vod_name: '沙尘暴',
  vod_pic: '',
  vod_remarks: '12集全',
  siteKey: 'site_a',
  siteName: '测试源',
};

async function flushAsync(ticks = 5): Promise<void> {
  for (let i = 0; i < ticks; i++) {
    await act(async () => {
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 10));
    });
  }
}

describe('Search history, live Douban/subscription hot search, and Home→Search single-back', () => {
  beforeEach(() => {
    localStorage.clear();
    clearAllPageCaches();
    clearDoubanHotKeywordsCache();
    resetSearchViewMemorySnapshot();
    aggregateSearchMock.mockReset();
    window.history.replaceState({ __tvboxIdx: 0 }, '', '/');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('records Home/Category card jumps into search history (even on fresh cache hit) and supports removing individual chips', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));

    // Pre-populate fresh cache so initialQuery takes the fast-cache path
    const subScope = 'https://sub.example.com/tv.json';
    writeSearchCache(subScope, false, {
      query: '沙尘暴',
      results: [SAMPLE_VOD],
      siteFilter: '__all__',
    });
    addSearchKeyword('旧片名');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root: Root = createRoot(container);

    act(() => {
      root.render(
        React.createElement(SearchView, {
          sites: SITES,
          subscriptionScope: subScope,
          hasSubscription: true,
          initialQuery: '沙尘暴',
          canGoBack: true,
          canUseNetdisk: false,
          onBack: vi.fn(),
          onSelectVod: vi.fn(),
        })
      );
    });

    await flushAsync(3);

    // Home-card jump MUST be recorded at top of search history even when cache was already fresh
    expect(getSearchHistory()).toEqual(['沙尘暴', '旧片名']);

    // Individual chip removal (`×`) removes ONLY the clicked keyword
    const removeOldBtn = container.querySelector(
      '[data-testid="search-history-remove-旧片名"]'
    ) as HTMLButtonElement;
    expect(removeOldBtn).not.toBeNull();
    act(() => removeOldBtn.click());
    expect(getSearchHistory()).toEqual(['沙尘暴']);

    // removeSearchKeyword & clearSearchHistory helpers work cleanly
    addSearchKeyword('测试B');
    expect(removeSearchKeyword('沙尘暴')).toEqual(['测试B']);
    clearSearchHistory();
    expect(getSearchHistory()).toEqual([]);

    act(() => root.unmount());
    container.remove();
  });

  it('fetches live Douban hot keywords with SWR cache, merges subscription trending titles, and never shows hardcoded static suggestions', async () => {
    let doubanFetchCount = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const reqStr = typeof input === 'string' ? input : input.toString();
        const qPos = reqStr.indexOf('?');
        const sp = new URLSearchParams(qPos >= 0 ? reqStr.slice(qPos + 1) : '');
        const target = sp.get('url') || reqStr;
        if (target.includes('movie.douban.com/j/search_subjects')) {
          doubanFetchCount += 1;
          if (target.includes('type=tv')) {
            return new Response(
              JSON.stringify({ subjects: [{ title: '藏海传' }, { title: '棋士' }] }),
              { status: 200 }
            );
          }
          return new Response(
            JSON.stringify({ subjects: [{ title: '哪吒之魔童闹海' }, { title: '唐探1900' }] }),
            { status: 200 }
          );
        }
        return new Response('{}', { status: 404 });
      })
    );

    const live1 = await fetchDoubanHotKeywords({ limit: 10 });
    expect(live1).toEqual(['藏海传', '哪吒之魔童闹海', '棋士', '唐探1900']);
    expect(doubanFetchCount).toBe(2);

    // SWR fresh cache hit: zero additional network calls
    const live2 = await fetchDoubanHotKeywords({ limit: 10 });
    expect(live2).toEqual(live1);
    expect(doubanFetchCount).toBe(2);

    // Merge subscription home titles + live Douban hot titles
    const merged = buildLiveHotSearchKeywords({
      subscriptionTitles: ['[4K] 无尽的尽头 (2025)', '棋士'],
      doubanTitles: live1,
      limit: 6,
    });
    expect(merged).toEqual(['无尽的尽头', '藏海传', '棋士', '哪吒之魔童闹海', '唐探1900']);

    // Render SearchView with live data -> shows dynamic hot chips, NOT old hardcoded list
    const container = document.createElement('div');
    document.body.appendChild(container);
    let root: Root = createRoot(container);

    act(() => {
      root.render(
        React.createElement(SearchView, {
          sites: SITES,
          subscriptionScope: 'sub_live',
          hasSubscription: true,
          initialQuery: '',
          trendingTitles: ['无尽的尽头'],
          canUseNetdisk: false,
          onSelectVod: vi.fn(),
        })
      );
    });
    await flushAsync(4);

    const chips = Array.from(container.querySelectorAll('[data-testid="search-hot-chip"]')).map(
      (el) => el.textContent?.trim()
    );
    expect(chips).toContain('无尽的尽头');
    expect(chips).toContain('藏海传');
    expect(chips).not.toContain('庆余年');
    expect(chips).not.toContain('狂飙');
    expect(chips).not.toContain('漫长的季节');

    act(() => root.unmount());

    // Now test offline + empty subscription trendingTitles -> ZERO hardcoded static suggestions!
    clearDoubanHotKeywordsCache();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network down')));
    root = createRoot(container);
    act(() => {
      root.render(
        React.createElement(SearchView, {
          sites: SITES,
          subscriptionScope: 'sub_offline',
          hasSubscription: true,
          initialQuery: '',
          trendingTitles: [],
          canUseNetdisk: false,
          onSelectVod: vi.fn(),
        })
      );
    });
    await flushAsync(4);

    expect(container.querySelectorAll('[data-testid="search-hot-chip"]')).toHaveLength(0);
    for (const legacy of ['庆余年', '狂飙', '漫长的季节', '流浪地球', '凡人修仙传', '三体']) {
      expect(container.textContent).not.toContain(legacy);
    }

    act(() => root.unmount());
    container.remove();
  });

  it('Home→Search and Category→Search preserve searchOriginTab and return straight to origin in 1 Back step', async () => {
    // 1) parseLocationToRoute behavior
    expect(parseLocationToRoute('/search', '?q=沙尘暴', { fromTab: 'vod' }).searchOriginTab).toBe(
      'vod'
    );
    expect(
      parseLocationToRoute('/search', '?q=沙尘暴', { fromTab: 'category' }).searchOriginTab
    ).toBe('category');
    expect(
      parseLocationToRoute('/search', '', { fromTab: 'search' }).searchOriginTab
    ).toBeUndefined();

    // 2) Full router roundtrip: Home ('/') -> Search ('/search?q=沙尘暴') -> query replace -> 1 Back -> Home ('/')
    let latestRouter!: ReturnType<typeof useAppRouter>;
    const Harness: React.FC = () => {
      latestRouter = useAppRouter();
      return null;
    };

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root: Root = createRoot(container);

    act(() => {
      root.render(React.createElement(Harness));
    });
    expect(latestRouter.route.view).toBe('vod');

    // Jump from Home card -> Search
    act(() => {
      latestRouter.navigate(
        { view: 'search', searchQuery: '沙尘暴' },
        { fromTab: 'vod', searchOriginTab: 'vod' }
      );
    });
    expect(latestRouter.route.view).toBe('search');
    expect(latestRouter.route.searchOriginTab).toBe('vod');
    expect(window.location.pathname).toBe('/search');

    // SearchView updates query in-place (replace: true) preserving searchOriginTab
    act(() => {
      latestRouter.navigate(
        { view: 'search', searchQuery: '无尽的尽头' },
        {
          replace: true,
          fromTab: latestRouter.route.searchOriginTab || 'search',
          searchOriginTab: latestRouter.route.searchOriginTab,
        }
      );
    });
    expect(latestRouter.route.view).toBe('search');
    expect(latestRouter.route.searchOriginTab).toBe('vod');

    // Single Back returns directly to Home ('vod') without stopping at an empty Search view!
    act(() => {
      latestRouter.goBack(latestRouter.route.searchOriginTab || 'vod');
    });
    await flushAsync(4);
    expect(latestRouter.route.view).toBe('vod');
    expect(window.location.pathname).toBe('/');

    // Also verify Category -> Search -> single Back -> Category
    act(() => {
      latestRouter.navigate({ view: 'category' }, { fromTab: 'category' });
    });
    expect(latestRouter.route.view).toBe('category');

    act(() => {
      latestRouter.navigate(
        { view: 'search', searchQuery: '藏海传' },
        { fromTab: 'category', searchOriginTab: 'category' }
      );
    });
    expect(latestRouter.route.view).toBe('search');
    expect(latestRouter.route.searchOriginTab).toBe('category');

    act(() => {
      latestRouter.goBack(latestRouter.route.searchOriginTab || 'vod');
    });
    await flushAsync(4);
    expect(latestRouter.route.view).toBe('category');
    expect(window.location.pathname).toBe('/category');

    // Verify SearchView renders `← 返回` button when canGoBack=true and calls onBack in 1 click
    const onBack = vi.fn();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    act(() => {
      root.render(
        React.createElement(SearchView, {
          sites: SITES,
          hasSubscription: true,
          initialQuery: '藏海传',
          canGoBack: true,
          onBack,
          onSelectVod: vi.fn(),
        })
      );
    });
    const backBtn = container.querySelector('[data-testid="search-back-btn"]') as HTMLButtonElement;
    expect(backBtn).not.toBeNull();
    act(() => backBtn.click());
    expect(onBack).toHaveBeenCalledTimes(1);

    act(() => root.unmount());
    container.remove();
  });

  it('strictly appends incoming streaming search batches at the tail and never prepends before existing hits', () => {
    const first: VodItem[] = [
      {
        vod_id: 'a1',
        vod_name: '庆余年 第二季',
        vod_pic: '',
        siteKey: 'site_a',
        siteName: '片源A',
      },
    ];
    const second: VodItem[] = [
      {
        vod_id: 'b2',
        vod_name: '庆余年 番外',
        vod_pic: '',
        siteKey: 'site_b',
        siteName: '片源B',
      },
      {
        vod_id: 'b1',
        vod_name: '庆余年',
        vod_pic: 'https://img.example/qyn.jpg',
        siteKey: 'site_b',
        siteName: '片源B',
      },
    ];

    const merged = appendStreamingSearchBatch(first, second, '庆余年');
    // Existing item MUST stay locked at index 0 even though b1 has a higher exact-match score!
    expect(merged.map((x) => x.vod_id)).toEqual(['a1', 'b1', 'b2']);
    // Duplicate incoming items are ignored without changing order
    const deduped = appendStreamingSearchBatch(merged, [first[0], second[1]], '庆余年');
    expect(deduped.map((x) => x.vod_id)).toEqual(['a1', 'b1', 'b2']);
  });
});
