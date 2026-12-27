// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebAccessState } from '../../src/auth/webAccess';
import { CategoryHubView } from '../../src/components/CategoryHubView';
import { TopNavBar } from '../../src/components/TopNavBar';
import {
  appendCategoryPageItems,
  buildCategorySiteEntries,
  CATEGORY_FALLBACK_RECOMMEND_ID,
  normalizeSiteCategories,
  pickDefaultCategorySite,
  pickInitialCategoryId,
} from '../../src/engine/categoryCatalog';
import { recordSiteRequestFailure, resetSiteCircuitBreakers } from '../../src/engine/siteHealth';
import { buildUrlForRoute, parseLocationToRoute } from '../../src/router/appRouter';
import type { TvBoxSite, VodCategory, VodItem } from '../../src/types/tvbox';
import { resolveDocumentTitle } from '../../src/utils/seoMeta';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

const FALLBACK_DOUBAN: TvBoxSite = {
  key: '__douban_home__',
  name: '豆瓣热播',
  type: 3,
  api: 'csp_DouDouGuard',
  searchable: 0,
  quickSearch: 0,
  filterable: 1,
  capability: 'ready',
};

const SAMPLE_SITES: TvBoxSite[] = [
  {
    key: 'douban',
    name: '豆瓣热播',
    type: 3,
    api: 'csp_DouDouGuard',
    searchable: 0,
    quickSearch: 0,
    filterable: 1,
    capability: 'ready',
  },
  {
    key: 'cfg_pan',
    name: '配置中心',
    type: 3,
    api: 'csp_Config',
    searchable: 0,
    quickSearch: 0,
    filterable: 0,
    capability: 'config',
  },
  {
    key: 'wogg',
    name: '玩偶哥哥',
    type: 3,
    api: 'csp_WoGGGuard',
    searchable: 1,
    quickSearch: 1,
    filterable: 1,
    capability: 'netdisk',
  },
  {
    key: 'czzy',
    name: '厂长资源',
    type: 1,
    api: 'https://cz.example.com/api.php/provide/vod/',
    searchable: 1,
    quickSearch: 1,
    filterable: 1,
    capability: 'ready',
  },
  {
    key: 'guazi',
    name: '瓜子影视',
    type: 1,
    api: 'https://gz.example.com/api.php/provide/vod/',
    searchable: 1,
    quickSearch: 1,
    filterable: 1,
    capability: 'ready',
  },
];

let container: HTMLDivElement;
let root: Root | null = null;

function renderNode(el: React.ReactElement): void {
  act(() => {
    root!.render(el);
  });
}

function clickEl(el: Element | null): void {
  expect(el).not.toBeNull();
  act(() => {
    el!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  });
}

describe('Category Hub ("分类") catalog, routing & UI', () => {
  beforeEach(() => {
    localStorage.clear();
    resetSiteCircuitBreakers();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    container.remove();
    vi.restoreAllMocks();
  });

  it('orders real subscription VOD sites ahead of netdisk & Douban and filters dead/config sites', () => {
    // Trip circuit breaker on guazi (2 consecutive failures)
    recordSiteRequestFailure('guazi', 'timeout');
    recordSiteRequestFailure('guazi', 'timeout');

    const res = buildCategorySiteEntries(SAMPLE_SITES, FALLBACK_DOUBAN, {
      canUseNetdisk: true,
    });

    expect(res.hiddenDeadCount).toBe(1);
    expect(res.sites.map((s) => s.key)).toEqual(['czzy', 'wogg', 'douban']);

    const picked = pickDefaultCategorySite({
      orderedSites: res.sites,
      homeSiteKey: 'douban',
      canUseNetdisk: true,
      fallbackDoubanSite: FALLBACK_DOUBAN,
    });
    expect(picked.key).toBe('czzy');
  });

  it('falls back to Douban on cold start and skips locked netdisk sites on Web browser', () => {
    const emptyRes = buildCategorySiteEntries([], FALLBACK_DOUBAN, { canUseNetdisk: false });
    expect(emptyRes.sites.map((s) => s.key)).toEqual(['__douban_home__']);

    const netdiskOnlyRes = buildCategorySiteEntries(
      [SAMPLE_SITES[2], SAMPLE_SITES[0]],
      FALLBACK_DOUBAN,
      { canUseNetdisk: false }
    );
    const pickedWeb = pickDefaultCategorySite({
      orderedSites: netdiskOnlyRes.sites,
      preferredSiteKey: 'wogg',
      canUseNetdisk: false,
      fallbackDoubanSite: FALLBACK_DOUBAN,
    });
    expect(pickedWeb.key).toBe('douban');
  });

  it('normalizes subscription categories, synthesizes fallback when empty, and deduplicates paginated items', () => {
    const normalized = normalizeSiteCategories(
      [
        { type_id: ' 1 ', type_name: ' 电影 ' },
        { type_id: '2', type_name: '电视剧' },
        { type_id: '1', type_name: '重复电影' },
        { type_id: '', type_name: '无效' },
      ],
      true
    );
    expect(normalized).toEqual([
      { type_id: '1', type_name: '电影' },
      { type_id: '2', type_name: '电视剧' },
    ]);
    expect(pickInitialCategoryId(normalized, '2')).toBe('2');
    expect(pickInitialCategoryId(normalized, 'missing')).toBe('1');

    const fallback = normalizeSiteCategories([], true);
    expect(fallback).toEqual([
      { type_id: CATEGORY_FALLBACK_RECOMMEND_ID, type_name: '全部推荐' },
    ]);

    const p1: VodItem[] = [
      { vod_id: 'a', vod_name: '片A', vod_pic: '', siteKey: 'czzy', siteName: '厂长' },
    ];
    const p2: VodItem[] = [
      { vod_id: 'a', vod_name: '片A', vod_pic: '', siteKey: 'czzy', siteName: '厂长' },
      { vod_id: 'b', vod_name: '片B', vod_pic: '', siteKey: 'czzy', siteName: '厂长' },
    ];
    expect(appendCategoryPageItems(p1, p2).map((i) => i.vod_id)).toEqual(['a', 'b']);
  });

  it('routes /category cleanly and exposes the "分类" tab right after "首页" in TopNavBar', () => {
    expect(buildUrlForRoute({ view: 'category' })).toBe('/category');
    expect(parseLocationToRoute('/category', '')).toMatchObject({
      view: 'category',
      tab: 'category',
    });
    expect(resolveDocumentTitle('category')).toContain('影视分类');

    const onSelectTab = vi.fn();
    renderNode(
      React.createElement(TopNavBar, {
        activeTab: 'category',
        onSelectTab,
        currentSite: SAMPLE_SITES[3],
        totalSites: SAMPLE_SITES.length,
        onOpenSourcePicker: vi.fn(),
        onOpenConfigModal: vi.fn(),
      })
    );

    const navButtons = Array.from(container.querySelectorAll('.tv-nav-pill')).map((el) =>
      el.textContent?.trim()
    );
    expect(navButtons[0]).toBe('首页');
    expect(navButtons[1]).toBe('分类');

    const catBtn = container.querySelector('[data-testid="nav-tab-category"]');
    expect(catBtn?.classList.contains('is-active')).toBe(true);
    clickEl(catBtn);
    expect(onSelectTab).toHaveBeenCalledWith('category');
  });

  it('renders CategoryHubView with subscription sites, expandable categories, posters & pagination', () => {
    const manyCategories: VodCategory[] = Array.from({ length: 20 }, (_, i) => ({
      type_id: String(i + 1),
      type_name: `分类${i + 1}`,
    }));
    const items: VodItem[] = [
      {
        vod_id: 'v1',
        vod_name: '流浪地球3',
        vod_pic: '',
        vod_remarks: 'HD国语',
        siteKey: 'czzy',
        siteName: '厂长资源',
      },
    ];
    const onSelectSite = vi.fn();
    const onSelectCategory = vi.fn();
    const onLoadMore = vi.fn();
    const onSelectVod = vi.fn();

    renderNode(
      React.createElement(CategoryHubView, {
        site: SAMPLE_SITES[3],
        siteOptions: [SAMPLE_SITES[3], SAMPLE_SITES[4], SAMPLE_SITES[0]],
        hiddenDeadCount: 0,
        hasSubscription: true,
        categories: manyCategories,
        activeCategoryId: '1',
        items,
        loading: false,
        loadingMore: false,
        hasMore: true,
        errorMsg: null,
        onSelectSite,
        onSelectCategory,
        onRefresh: vi.fn(),
        onLoadMore,
        onSelectVod,
        onOpenSourcePicker: vi.fn(),
        onOpenConfig: vi.fn(),
      })
    );

    expect(container.querySelector('[data-testid="category-hub-view"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="category-total-count"]')?.textContent).toContain(
      '20 个分类'
    );
    // Collapsed desktop cap shows 16 initially, expands to all 20 on click
    expect(container.querySelector('[data-testid="category-hub-pill-20"]')).toBeNull();
    clickEl(container.querySelector('[data-testid="category-expand-toggle"]'));
    expect(container.querySelector('[data-testid="category-hub-pill-20"]')).not.toBeNull();

    clickEl(container.querySelector('[data-testid="category-hub-pill-20"]'));
    expect(onSelectCategory).toHaveBeenCalledWith('20');

    clickEl(container.querySelector('[data-testid="category-site-pill-guazi"]'));
    expect(onSelectSite).toHaveBeenCalledWith(SAMPLE_SITES[4]);

    clickEl(container.querySelector('[data-testid="category-load-more-btn"]'));
    expect(onLoadMore).toHaveBeenCalledTimes(1);

    const posterCard = container.querySelector('.tv-poster-card');
    clickEl(posterCard);
    expect(onSelectVod).toHaveBeenCalledWith(items[0]);
  });

  it('shows Web netdisk download gate when selecting a locked netdisk site on Web browser', () => {
    const lockedAccess: WebAccessState = {
      loaded: true,
      isDesktopClient: false,
      authenticated: false,
      authConfigured: true,
      needsBootstrap: false,
      user: null,
      isAdmin: false,
      canUseWebNetdisk: false,
      appDownloadUrl: 'https://docs.auvtv.ccwu.cc/download',
    };

    renderNode(
      React.createElement(CategoryHubView, {
        site: SAMPLE_SITES[2],
        siteOptions: [SAMPLE_SITES[2], SAMPLE_SITES[0]],
        hiddenDeadCount: 0,
        hasSubscription: true,
        categories: [],
        activeCategoryId: '',
        items: [],
        loading: false,
        loadingMore: false,
        hasMore: false,
        errorMsg: null,
        webAccess: lockedAccess,
        onSelectSite: vi.fn(),
        onSelectCategory: vi.fn(),
        onRefresh: vi.fn(),
        onLoadMore: vi.fn(),
        onSelectVod: vi.fn(),
        onOpenSourcePicker: vi.fn(),
        onOpenConfig: vi.fn(),
      })
    );

    expect(container.querySelector('[data-testid="category-netdisk-gate"]')).not.toBeNull();
  });
});
