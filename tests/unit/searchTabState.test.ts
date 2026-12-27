// @vitest-environment jsdom
import React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetSearchViewMemorySnapshot, SearchView } from '../../src/components/SearchView';
import {
  clearAllPageCaches,
  readLastSearchCache,
  writeSearchCache,
} from '../../src/storage/pageCache';
import type { TvBoxSite, VodItem } from '../../src/types/tvbox';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const aggregateSearchMock = vi.fn();

vi.mock('../../src/engine/spiderRouter', () => ({
  aggregateSearchAcrossSites: (...args: unknown[]) => aggregateSearchMock(...args),
}));

const SITES: TvBoxSite[] = [
  {
    key: 'site_a',
    name: '测试源A',
    type: 1,
    api: 'https://api.example.com/vod',
    capability: 'ready',
  },
];

const QING_VOD: VodItem = {
  vod_id: 'q1',
  vod_name: '庆余年 第二季',
  vod_pic: 'https://img.example.com/q.jpg',
  vod_remarks: '36集全',
  siteKey: 'site_a',
  siteName: '测试源A',
};

const HARRY_VOD: VodItem = {
  vod_id: 'h1',
  vod_name: '哈利·波特与魔法石',
  vod_pic: 'https://img.example.com/h.jpg',
  vod_remarks: 'HD',
  siteKey: 'site_a',
  siteName: '测试源A',
};

describe('SearchView tab-return state after Home poster jump', () => {
  beforeEach(() => {
    localStorage.clear();
    clearAllPageCaches();
    resetSearchViewMemorySnapshot();
    aggregateSearchMock.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('preserves Home-card jumped query (even on fresh cache hit) instead of reverting to prior manual search', () => {
    const subScope = 'https://sub.example.com/tv.json';

    // 1. Pre-populate fresh cache for both 哈利波特 and 庆余年, with 庆余年 being the earlier manual search meta
    writeSearchCache(subScope, false, {
      query: '哈利波特',
      results: [HARRY_VOD],
      siteFilter: '__all__',
    });
    writeSearchCache(subScope, false, {
      query: '庆余年',
      results: [QING_VOD],
      siteFilter: '__all__',
    });
    expect(readLastSearchCache(subScope, false)?.data.query).toBe('庆余年');

    // 2. User clicks Home poster "哈利波特" -> navigates to /search?q=哈利波特 (hits fresh cache)
    const container = document.createElement('div');
    document.body.appendChild(container);
    let root = createRoot(container);

    act(() => {
      root.render(
        React.createElement(SearchView, {
          sites: SITES,
          subscriptionScope: subScope,
          hasSubscription: true,
          initialQuery: '哈利波特',
          canUseNetdisk: false,
          onSelectVod: () => {},
        })
      );
    });

    const input1 = container.querySelector('[data-testid="search-input"]') as HTMLInputElement;
    expect(input1.value).toBe('哈利波特');
    expect(container.textContent).toContain('哈利·波特与魔法石');

    // 3. User switches away to another tab (SearchView unmounts)
    act(() => root.unmount());

    // 4. User switches back to Search tab (/search, initialQuery = "")
    const onQueryChange = vi.fn();
    root = createRoot(container);
    act(() => {
      root.render(
        React.createElement(SearchView, {
          sites: SITES,
          subscriptionScope: subScope,
          hasSubscription: true,
          initialQuery: '',
          canUseNetdisk: false,
          onQueryChange,
          onSelectVod: () => {},
        })
      );
    });

    const input2 = container.querySelector('[data-testid="search-input"]') as HTMLInputElement;
    expect(input2.value).toBe('哈利波特');
    expect(container.textContent).toContain('哈利·波特与魔法石');
    expect(container.textContent).not.toContain('庆余年 第二季');
    expect(onQueryChange).toHaveBeenCalledWith('哈利波特');
    expect(readLastSearchCache(subScope, false)?.data.query).toBe('哈利波特');

    act(() => root.unmount());
    container.remove();
  });

  it('preserves and resumes Home-card jumped query when switched away before first batch returns', async () => {
    const subScope = 'https://sub.example.com/tv.json';

    // Prior manual search was "庆余年"
    writeSearchCache(subScope, false, {
      query: '庆余年',
      results: [QING_VOD],
      siteFilter: '__all__',
    });

    // First search (triggered by Home card click) stays pending until aborted on tab switch
    aggregateSearchMock
      .mockImplementationOnce(
        (_sites: TvBoxSite[], _kw: string, _onBatch: (b: VodItem[]) => void, opts: { signal?: AbortSignal }) =>
          new Promise<void>((resolve) => {
            opts?.signal?.addEventListener('abort', () => resolve(), { once: true });
          })
      )
      .mockImplementationOnce(
        async (_sites: TvBoxSite[], _kw: string, onBatch: (b: VodItem[]) => void) => {
          onBatch([HARRY_VOD]);
        }
      );

    const container = document.createElement('div');
    document.body.appendChild(container);
    let root = createRoot(container);

    // Jump from Home card "哈利波特"
    await act(async () => {
      root.render(
        React.createElement(SearchView, {
          sites: SITES,
          subscriptionScope: subScope,
          hasSubscription: true,
          initialQuery: '哈利波特',
          canUseNetdisk: false,
          onSelectVod: () => {},
        })
      );
    });

    // Switch away immediately before batch arrives
    act(() => root.unmount());

    // Switch back to Search tab (/search, initialQuery = "")
    const onQueryChange = vi.fn();
    root = createRoot(container);
    await act(async () => {
      root.render(
        React.createElement(SearchView, {
          sites: SITES,
          subscriptionScope: subScope,
          hasSubscription: true,
          initialQuery: '',
          canUseNetdisk: false,
          onQueryChange,
          onSelectVod: () => {},
        })
      );
    });

    const input = container.querySelector('[data-testid="search-input"]') as HTMLInputElement;
    expect(input.value).toBe('哈利波特');
    expect(container.textContent).toContain('哈利·波特与魔法石');
    expect(container.textContent).not.toContain('庆余年 第二季');
    expect(aggregateSearchMock).toHaveBeenCalledTimes(2);
    expect(aggregateSearchMock).toHaveBeenLastCalledWith(
      SITES,
      '哈利波特',
      expect.any(Function),
      expect.any(Object)
    );

    act(() => root.unmount());
    container.remove();
  });

  it('keeps SearchView empty after explicitly clearing the query and switching tabs', () => {
    const subScope = 'https://sub.example.com/tv.json';
    writeSearchCache(subScope, false, {
      query: '哈利波特',
      results: [HARRY_VOD],
      siteFilter: '__all__',
    });

    const container = document.createElement('div');
    document.body.appendChild(container);
    let root = createRoot(container);

    act(() => {
      root.render(
        React.createElement(SearchView, {
          sites: SITES,
          subscriptionScope: subScope,
          hasSubscription: true,
          initialQuery: '哈利波特',
          canUseNetdisk: false,
          onSelectVod: () => {},
        })
      );
    });

    const clearBtn = container.querySelector('.tv-search-clear-btn') as HTMLButtonElement;
    expect(clearBtn).not.toBeNull();
    act(() => clearBtn.click());

    act(() => root.unmount());

    root = createRoot(container);
    act(() => {
      root.render(
        React.createElement(SearchView, {
          sites: SITES,
          subscriptionScope: subScope,
          hasSubscription: true,
          initialQuery: '',
          canUseNetdisk: false,
          onSelectVod: () => {},
        })
      );
    });

    const input = container.querySelector('[data-testid="search-input"]') as HTMLInputElement;
    expect(input.value).toBe('');
    expect(container.textContent).not.toContain('哈利·波特与魔法石');

    act(() => root.unmount());
    container.remove();
  });
});
