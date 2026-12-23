import React, { useEffect, useMemo, useRef, useState } from 'react';
import { trackEvent } from '../analytics/posthog';
import { filterAndRankVodItems } from '../engine/searchRelevance';
import { aggregateSearchAcrossSites } from '../engine/spiderRouter';
import { addSearchKeyword, clearSearchHistory, getSearchHistory } from '../storage/localStore';
import type { TvBoxSite, VodItem } from '../types/tvbox';
import { cleanSiteDisplayName } from '../utils/displayClean';
import { PosterCard } from './PosterCard';

interface SearchViewProps {
  sites: TvBoxSite[];
  hasSubscription?: boolean;
  initialQuery?: string;
  canGoBack?: boolean;
  canUseNetdisk?: boolean;
  onBack?: () => void;
  onQueryChange?: (q: string) => void;
  onSelectVod: (item: VodItem) => void;
  onOpenAppDownloadGate?: () => void;
}

const QUICK_SUGGESTIONS = ['庆余年', '狂飙', '漫长的季节', '流浪地球', '凡人修仙传', '三体'];

let lastSearchSnapshot: {
  query: string;
  results: VodItem[];
  siteFilter: string;
} = {
  query: '',
  results: [],
  siteFilter: '__all__',
};

export const SearchView: React.FC<SearchViewProps> = ({
  sites,
  hasSubscription,
  initialQuery = '',
  canGoBack = false,
  canUseNetdisk = true,
  onBack,
  onQueryChange,
  onSelectVod,
  onOpenAppDownloadGate,
}) => {
  const cleanInitProp = initialQuery.trim();
  const canRestoreSnapshot =
    Boolean(lastSearchSnapshot.query) &&
    (!cleanInitProp || cleanInitProp === lastSearchSnapshot.query);

  const [query, setQuery] = useState<string>(() =>
    cleanInitProp || (canRestoreSnapshot ? lastSearchSnapshot.query : '')
  );
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<VodItem[]>(() =>
    canRestoreSnapshot ? lastSearchSnapshot.results : []
  );
  const [siteFilter, setSiteFilter] = useState<string>(() =>
    canRestoreSnapshot ? lastSearchSnapshot.siteFilter : '__all__'
  );
  const [history, setHistory] = useState<string[]>(getSearchHistory);
  const abortRef = useRef<AbortController | null>(null);
  const activeSearchKwRef = useRef<string>(canRestoreSnapshot ? lastSearchSnapshot.query : '');
  const prevCanUseNetdiskRef = useRef<boolean>(canUseNetdisk);

  useEffect(() => {
    if (prevCanUseNetdiskRef.current !== canUseNetdisk) {
      prevCanUseNetdiskRef.current = canUseNetdisk;
      lastSearchSnapshot = { query: '', results: [], siteFilter: '__all__' };
    }
  }, [canUseNetdisk]);

  const runSearch = async (
    kw: string,
    options: { maxSites?: number; syncUrl?: boolean } = {}
  ) => {
    const clean = kw.trim();
    if (!clean) return;

    trackEvent('search_submitted', {
      has_subscription: hasSubscription ?? sites.length > 0,
      query_length: clean.length,
    });

    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    activeSearchKwRef.current = clean;

    setQuery(clean);
    if (options.syncUrl !== false) {
      onQueryChange?.(clean);
    }
    setHistory(addSearchKeyword(clean));
    setResults([]);
    setSiteFilter('__all__');
    lastSearchSnapshot = {
      query: clean,
      results: [],
      siteFilter: '__all__',
    };
    setSearching(true);

    try {
      await aggregateSearchAcrossSites(
        sites,
        clean,
        (batch) => {
          setResults((prev) => {
            const combined = [...prev, ...batch];
            const ranked = filterAndRankVodItems(
              combined.map((item) => ({ item })),
              clean
            );
            lastSearchSnapshot = {
              query: clean,
              results: ranked,
              siteFilter: lastSearchSnapshot.siteFilter || '__all__',
            };
            return ranked;
          });
        },
        {
          maxSites: options.maxSites ?? 22,
          signal: ac.signal,
          includeNetdisk: canUseNetdisk,
        }
      );
    } finally {
      if (!ac.signal.aborted) {
        setSearching(false);
      }
    }
  };

  useEffect(() => {
    const cleanInit = initialQuery.trim();
    if (!cleanInit || sites.length === 0) return;
    if (
      cleanInit === lastSearchSnapshot.query &&
      lastSearchSnapshot.results.length > 0 &&
      activeSearchKwRef.current === cleanInit
    ) {
      return;
    }
    if (activeSearchKwRef.current !== cleanInit || lastSearchSnapshot.results.length === 0) {
      void runSearch(cleanInit, { syncUrl: false });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialQuery, sites.length]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const siteHitCounts = useMemo(() => {
    const map = new Map<string, { name: string; count: number }>();
    for (const item of results) {
      const cur = map.get(item.siteKey);
      if (cur) cur.count += 1;
      else map.set(item.siteKey, { name: item.siteName, count: 1 });
    }
    return Array.from(map.entries());
  }, [results]);

  const effectiveSiteFilter = useMemo(() => {
    if (siteFilter === '__all__') return '__all__';
    return siteHitCounts.some(([k]) => k === siteFilter) ? siteFilter : '__all__';
  }, [siteFilter, siteHitCounts]);

  const filteredResults = useMemo(() => {
    if (effectiveSiteFilter === '__all__') return results;
    return results.filter((r) => r.siteKey === effectiveSiteFilter);
  }, [results, effectiveSiteFilter]);

  return (
    <section className="tv-search-page" data-testid="search-view">
      <div className="tv-search-header-card">
        <form
          className="tv-search-bar-main"
          onSubmit={(e) => {
            e.preventDefault();
            void runSearch(query);
          }}
        >
          {canGoBack && onBack && (
            <button
              type="button"
              className="tv-pill-btn is-ghost"
              data-testid="search-back-btn"
              onClick={onBack}
            >
              ← 返回
            </button>
          )}
          <div className="tv-search-input-wrap">
            <input
              type="text"
              className="tv-text-input tv-search-main-input"
              data-testid="search-input"
              placeholder="搜索片名、演员…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            {query && (
              <button
                type="button"
                className="tv-search-clear-btn"
                onClick={() => {
                  abortRef.current?.abort();
                  activeSearchKwRef.current = '';
                  setSearching(false);
                  setQuery('');
                  setResults([]);
                  setSiteFilter('__all__');
                  lastSearchSnapshot = {
                    query: '',
                    results: [],
                    siteFilter: '__all__',
                  };
                  onQueryChange?.('');
                }}
                aria-label="清空"
              >
                ✕
              </button>
            )}
          </div>
          <button
            type="submit"
            className="tv-pill-btn is-primary"
            data-testid="search-submit-btn"
          >
            搜索
          </button>
        </form>

        <div className="tv-search-meta-bar">
          <div className="tv-search-suggestions-inline">
            {history.length > 0 ? (
              <>
                <span className="tv-suggest-label">最近</span>
                {history.slice(0, 6).map((kw) => (
                  <button
                    key={kw}
                    type="button"
                    className="tv-mini-chip"
                    onClick={() => void runSearch(kw)}
                  >
                    {kw}
                  </button>
                ))}
                <button
                  type="button"
                  className="tv-text-action-btn"
                  onClick={() => {
                    clearSearchHistory();
                    setHistory([]);
                  }}
                >
                  清除
                </button>
              </>
            ) : (
              <>
                <span className="tv-suggest-label">热门</span>
                {QUICK_SUGGESTIONS.map((kw) => (
                  <button
                    key={kw}
                    type="button"
                    className="tv-mini-chip"
                    onClick={() => void runSearch(kw)}
                  >
                    {kw}
                  </button>
                ))}
              </>
            )}
          </div>
          {!canUseNetdisk && onOpenAppDownloadGate && sites.some((s) => s.capability === 'netdisk') && (
            <button
              type="button"
              className="tv-search-client-tip"
              data-testid="search-netdisk-app-tip"
              onClick={onOpenAppDownloadGate}
            >
              网盘 4K 片源仅限客户端 App · 立即下载
            </button>
          )}
        </div>
      </div>

      {results.length > 0 ? (
        <div className="tv-search-collect-layout">
          <aside className="tv-search-site-sidebar" data-testid="search-site-filters">
            <div className="tv-search-sidebar-head">
              <span>资源站 ({siteHitCounts.length})</span>
              {searching && <span className="tv-mini-spinner" aria-hidden="true" />}
            </div>
            <div className="tv-search-site-list">
              <button
                type="button"
                data-testid="search-site-pill-all"
                className={`tv-search-site-item ${effectiveSiteFilter === '__all__' ? 'is-active' : ''}`}
                onClick={() => {
                  setSiteFilter('__all__');
                  lastSearchSnapshot.siteFilter = '__all__';
                }}
              >
                <span className="tv-search-site-name">全部</span>
                <span className="tv-search-site-count">{results.length}</span>
              </button>
              {siteHitCounts.map(([sKey, info]) => (
                <button
                  key={sKey}
                  type="button"
                  data-testid={`search-site-pill-${sKey}`}
                  className={`tv-search-site-item ${effectiveSiteFilter === sKey ? 'is-active' : ''}`}
                  onClick={() => {
                    setSiteFilter(sKey);
                    lastSearchSnapshot.siteFilter = sKey;
                  }}
                >
                  <span className="tv-search-site-name">
                    {cleanSiteDisplayName(info.name, { compact: true })}
                  </span>
                  <span className="tv-search-site-count">{info.count}</span>
                </button>
              ))}
            </div>
          </aside>

          <div className="tv-search-results-pane">
            <div className="tv-poster-grid" data-testid="search-results-grid">
              {filteredResults.map((item, idx) => (
                <PosterCard
                  key={`${item.siteKey}-${item.vod_id}-${idx}`}
                  item={item}
                  showSiteBadge
                  onSelect={onSelectVod}
                />
              ))}
            </div>
          </div>
        </div>
      ) : searching ? (
        <div className="tv-loading-stage">
          <div className="tv-spinner" />
          <span>搜索中…</span>
        </div>
      ) : (
        <div className="tv-empty-stage">
          <div className="tv-empty-box">
            <h3>{query ? `未找到 “${query}” 相关影片` : '搜索电影、剧集、动漫与综艺'}</h3>
            {!query && (
              <div className="tv-tags-wrap tv-justify-center">
                {QUICK_SUGGESTIONS.map((kw) => (
                  <button
                    key={kw}
                    type="button"
                    className="tv-mini-chip"
                    onClick={() => void runSearch(kw)}
                  >
                    {kw}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  );
};
