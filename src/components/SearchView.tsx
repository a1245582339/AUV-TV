import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Search as SearchIcon, Sparkles } from 'lucide-react';
import { type SearchSubmitTrigger, trackEvent } from '../analytics/posthog';
import {
  AI_CONFIG_CHANGED_EVENT,
  getLocalAiProviderConfig,
} from '../sync/e2eeSync';
import { isTauriRuntime } from '../transport/proxyClient';
import { AiSearchPanel } from './AiSearchPanel';
import {
  buildLiveHotSearchKeywords,
  fetchDoubanHotKeywords,
  readCachedDoubanHotKeywords,
} from '../engine/douban';
import { filterAndRankVodItems } from '../engine/searchRelevance';
import {
  fetchSearchSuggestions,
  type SearchSuggestion,
} from '../engine/searchSuggest';
import { aggregateSearchAcrossSites } from '../engine/spiderRouter';
import {
  addSearchKeyword,
  clearSearchHistory,
  getSearchHistory,
  removeSearchKeyword,
} from '../storage/localStore';
import {
  clearLastSearchCacheMeta,
  readLastSearchCache,
  readLastSearchMeta,
  readSearchCache,
  touchLastSearchCacheMeta,
  writeSearchCache,
} from '../storage/pageCache';
import type { TvBoxSite, VodItem } from '../types/tvbox';
import { cleanSiteDisplayName } from '../utils/displayClean';
import { PosterCard } from './PosterCard';

interface SearchViewProps {
  sites: TvBoxSite[];
  subscriptionScope?: string;
  hasSubscription?: boolean;
  initialQuery?: string;
  trendingTitles?: string[];
  canGoBack?: boolean;
  canUseNetdisk?: boolean;
  onBack?: () => void;
  onQueryChange?: (q: string) => void;
  onSelectVod: (item: VodItem) => void;
  onOpenConfig?: () => void;
  onOpenAppDownloadGate?: () => void;
}

let lastSearchSnapshot: {
  scope: string;
  canUseNetdisk: boolean;
  query: string;
  results: VodItem[];
  siteFilter: string;
  incomplete: boolean;
} = {
  scope: '',
  canUseNetdisk: true,
  query: '',
  results: [],
  siteFilter: '__all__',
  incomplete: false,
};

export function appendStreamingSearchBatch(
  existing: VodItem[],
  incoming: VodItem[],
  keyword: string
): VodItem[] {
  if (incoming.length === 0) return existing;
  const seen = new Set<string>();
  for (const item of existing) {
    seen.add(`${item.siteKey}::${item.vod_id}::${item.vod_name}`);
  }
  const rankedIncoming = filterAndRankVodItems(
    incoming.map((item) => ({ item })),
    keyword
  );
  const appended: VodItem[] = [];
  for (const item of rankedIncoming) {
    const key = `${item.siteKey}::${item.vod_id}::${item.vod_name}`;
    if (!seen.has(key)) {
      seen.add(key);
      appended.push(item);
    }
  }
  if (appended.length === 0) return existing;
  return [...existing, ...appended];
}

export function resetSearchViewMemorySnapshot(): void {
  lastSearchSnapshot = {
    scope: '',
    canUseNetdisk: true,
    query: '',
    results: [],
    siteFilter: '__all__',
    incomplete: false,
  };
}

export const SearchView: React.FC<SearchViewProps> = ({
  sites,
  subscriptionScope = '',
  hasSubscription,
  initialQuery = '',
  trendingTitles = [],
  canGoBack = false,
  canUseNetdisk = true,
  onBack,
  onQueryChange,
  onSelectVod,
  onOpenConfig,
  onOpenAppDownloadGate,
}) => {
  const cleanInitProp = initialQuery.trim();
  const matchesMemoryScope =
    Boolean(lastSearchSnapshot.query) &&
    lastSearchSnapshot.scope === subscriptionScope &&
    lastSearchSnapshot.canUseNetdisk === canUseNetdisk;

  const bootState = useMemo(() => {
    if (cleanInitProp) {
      const memHit =
        matchesMemoryScope && lastSearchSnapshot.query === cleanInitProp
          ? lastSearchSnapshot
          : null;
      const diskHit = readSearchCache(subscriptionScope, canUseNetdisk, cleanInitProp)?.data || null;
      const picked =
        memHit && (memHit.results.length > 0 || !diskHit) ? memHit : diskHit || memHit;
      return {
        query: cleanInitProp,
        results: picked?.results || [],
        siteFilter: picked?.siteFilter || '__all__',
        shouldResume: false,
      };
    }

    // Returning to the Search tab without ?q=: prioritize the latest in-session snapshot
    // (including home/category poster jumps, even if cached or interrupted before results arrived)
    if (matchesMemoryScope) {
      const diskForMem =
        lastSearchSnapshot.results.length === 0
          ? readSearchCache(subscriptionScope, canUseNetdisk, lastSearchSnapshot.query)?.data || null
          : null;
      return {
        query: lastSearchSnapshot.query,
        results:
          lastSearchSnapshot.results.length > 0
            ? lastSearchSnapshot.results
            : diskForMem?.results || [],
        siteFilter: lastSearchSnapshot.siteFilter || diskForMem?.siteFilter || '__all__',
        shouldResume:
          lastSearchSnapshot.incomplete &&
          lastSearchSnapshot.results.length === 0 &&
          !(diskForMem && diskForMem.results.length > 0),
      };
    }

    const diskLast = readLastSearchCache(subscriptionScope, canUseNetdisk)?.data || null;
    if (diskLast) {
      return {
        query: diskLast.query,
        results: diskLast.results,
        siteFilter: diskLast.siteFilter || '__all__',
        shouldResume: false,
      };
    }

    const diskMeta = readLastSearchMeta(subscriptionScope, canUseNetdisk);
    if (diskMeta?.query) {
      return {
        query: diskMeta.query,
        results: [],
        siteFilter: '__all__',
        shouldResume: true,
      };
    }

    return {
      query: '',
      results: [],
      siteFilter: '__all__',
      shouldResume: false,
    };
    // Only evaluate once for initial synchronous state hydration
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [query, setQuery] = useState<string>(() => bootState.query);
  const [searching, setSearching] = useState(false);
  const [results, setResults] = useState<VodItem[]>(() => bootState.results);
  const [siteFilter, setSiteFilter] = useState<string>(() => bootState.siteFilter);
  const [history, setHistory] = useState<string[]>(getSearchHistory);
  const [doubanHotKeywords, setDoubanHotKeywords] = useState<string[]>(
    () => readCachedDoubanHotKeywords()?.data || []
  );
  const [suggestions, setSuggestions] = useState<SearchSuggestion[]>([]);
  const [suggestOpen, setSuggestOpen] = useState(false);
  const [activeSuggestIdx, setActiveSuggestIdx] = useState(-1);
  const [aiConfigured, setAiConfigured] = useState<boolean>(false);
  const [searchMode, setSearchMode] = useState<'keyword' | 'ai'>('keyword');
  const suggestAbortRef = useRef<AbortController | null>(null);
  const inputFocusedRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const activeSearchKwRef = useRef<string>(bootState.query);
  const pendingResumeRef = useRef<boolean>(bootState.shouldResume);
  const prevScopeRef = useRef<string>(`${subscriptionScope}::${canUseNetdisk ? '1' : '0'}`);
  const lastTrackedInitQueryRef = useRef<string>('');
  const siteFilterRef = useRef<string>(bootState.siteFilter);
  siteFilterRef.current = siteFilter;

  useEffect(() => {
    const syncHistory = () => setHistory(getSearchHistory());
    window.addEventListener('tvbox-search-history-updated', syncHistory);
    return () => window.removeEventListener('tvbox-search-history-updated', syncHistory);
  }, []);

  useEffect(() => {
    const cached = readCachedDoubanHotKeywords();
    if (cached && cached.isFresh && cached.data.length > 0) {
      return;
    }
    let alive = true;
    const ac = new AbortController();
    void fetchDoubanHotKeywords({ limit: 16, signal: ac.signal })
      .then((list) => {
        if (!alive || list.length === 0) return;
        setDoubanHotKeywords((prev) =>
          prev.length === list.length && prev.every((v, idx) => v === list[idx]) ? prev : list
        );
      })
      .catch(() => {});
    return () => {
      alive = false;
      ac.abort();
    };
  }, []);

  const hotKeywords = useMemo(
    () =>
      buildLiveHotSearchKeywords({
        subscriptionTitles: trendingTitles,
        doubanTitles: doubanHotKeywords,
        limit: 12,
      }),
    [trendingTitles, doubanHotKeywords]
  );

  useEffect(() => {
    const nextScopeKey = `${subscriptionScope}::${canUseNetdisk ? '1' : '0'}`;
    if (prevScopeRef.current !== nextScopeKey) {
      prevScopeRef.current = nextScopeKey;
      resetSearchViewMemorySnapshot();
    }
  }, [subscriptionScope, canUseNetdisk]);

  const runSearch = async (
    kw: string,
    options: {
      maxSites?: number;
      syncUrl?: boolean;
      forceRefresh?: boolean;
      trigger?: SearchSubmitTrigger;
    } = {}
  ) => {
    const clean = kw.trim();
    if (!clean) return;
    suggestAbortRef.current?.abort();
    setSuggestOpen(false);
    setActiveSuggestIdx(-1);
    const trigger: SearchSubmitTrigger = options.trigger ?? 'manual';

    const cachedHit = readSearchCache(subscriptionScope, canUseNetdisk, clean);
    const hasCachedResults = Boolean(cachedHit && cachedHit.data.results.length > 0);

    setQuery(clean);
    touchLastSearchCacheMeta(subscriptionScope, canUseNetdisk, clean);
    if (options.syncUrl !== false) {
      onQueryChange?.(clean);
    }
    setHistory(addSearchKeyword(clean));

    trackEvent('search_submitted', {
      has_subscription: hasSubscription ?? sites.length > 0,
      query_length: clean.length,
      trigger,
    });

    if (hasCachedResults && cachedHit) {
      activeSearchKwRef.current = clean;
      setResults(cachedHit.data.results);
      setSiteFilter(cachedHit.data.siteFilter || '__all__');
      lastSearchSnapshot = {
        scope: subscriptionScope,
        canUseNetdisk,
        query: clean,
        results: cachedHit.data.results,
        siteFilter: cachedHit.data.siteFilter || '__all__',
        incomplete: false,
      };
      // Instant return when fresh and not explicitly forced
      if (cachedHit.isFresh && !options.forceRefresh) {
        setSearching(false);
        return;
      }
    }

    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    activeSearchKwRef.current = clean;

    // Keep cached results visible during background refresh instead of blanking the grid
    const hadStaleOnScreen = hasCachedResults;
    if (!hadStaleOnScreen) {
      setResults([]);
      setSiteFilter('__all__');
      lastSearchSnapshot = {
        scope: subscriptionScope,
        canUseNetdisk,
        query: clean,
        results: [],
        siteFilter: '__all__',
        incomplete: true,
      };
    } else if (cachedHit) {
      lastSearchSnapshot = {
        scope: subscriptionScope,
        canUseNetdisk,
        query: clean,
        results: cachedHit.data.results,
        siteFilter: cachedHit.data.siteFilter || '__all__',
        incomplete: true,
      };
    }
    setSearching(true);

    let accumulatedFresh: VodItem[] = [];

    try {
      await aggregateSearchAcrossSites(
        sites,
        clean,
        (batch) => {
          if (batch.length === 0) return;
          accumulatedFresh = appendStreamingSearchBatch(accumulatedFresh, batch, clean);
          const nextFilter = siteFilterRef.current || '__all__';
          lastSearchSnapshot = {
            scope: subscriptionScope,
            canUseNetdisk,
            query: clean,
            results: accumulatedFresh,
            siteFilter: nextFilter,
            incomplete: true,
          };
          setResults(accumulatedFresh);
          writeSearchCache(subscriptionScope, canUseNetdisk, {
            query: clean,
            results: accumulatedFresh,
            siteFilter: nextFilter,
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
        if (lastSearchSnapshot.query === clean && lastSearchSnapshot.scope === subscriptionScope) {
          lastSearchSnapshot.incomplete = false;
        }
      }
    }
  };

  useEffect(() => {
    const cleanInit = initialQuery.trim();
    if (!cleanInit) {
      // Returning to /search without ?q=: keep URL & scroll key aligned with restored last search
      const restoredKw = activeSearchKwRef.current.trim();
      if (restoredKw) {
        touchLastSearchCacheMeta(subscriptionScope, canUseNetdisk, restoredKw);
        if (pendingResumeRef.current && sites.length > 0) {
          pendingResumeRef.current = false;
          void runSearch(restoredKw, { syncUrl: true });
        } else {
          onQueryChange?.(restoredKw);
        }
      }
      return;
    }

    pendingResumeRef.current = false;
    touchLastSearchCacheMeta(subscriptionScope, canUseNetdisk, cleanInit);
    setHistory(addSearchKeyword(cleanInit));
    if (sites.length === 0) {
      activeSearchKwRef.current = cleanInit;
      setQuery(cleanInit);
      lastSearchSnapshot = {
        scope: subscriptionScope,
        canUseNetdisk,
        query: cleanInit,
        results:
          lastSearchSnapshot.scope === subscriptionScope &&
          lastSearchSnapshot.canUseNetdisk === canUseNetdisk &&
          lastSearchSnapshot.query === cleanInit
            ? lastSearchSnapshot.results
            : [],
        siteFilter: '__all__',
        incomplete: true,
      };
      return;
    }

    const initTrigger: SearchSubmitTrigger = canGoBack ? 'home_card' : 'manual';
    const trackInitialSearchOnce = () => {
      const trackKey = `${subscriptionScope}::${initTrigger}::${cleanInit}`;
      if (lastTrackedInitQueryRef.current === trackKey) return;
      lastTrackedInitQueryRef.current = trackKey;
      trackEvent('search_submitted', {
        has_subscription: hasSubscription ?? sites.length > 0,
        query_length: cleanInit.length,
        trigger: initTrigger,
      });
    };

    const cachedHit = readSearchCache(subscriptionScope, canUseNetdisk, cleanInit);
    if (cachedHit && cachedHit.data.results.length > 0) {
      activeSearchKwRef.current = cleanInit;
      setQuery(cleanInit);
      setResults(cachedHit.data.results);
      setSiteFilter(cachedHit.data.siteFilter || '__all__');
      lastSearchSnapshot = {
        scope: subscriptionScope,
        canUseNetdisk,
        query: cleanInit,
        results: cachedHit.data.results,
        siteFilter: cachedHit.data.siteFilter || '__all__',
        incomplete: false,
      };
      if (cachedHit.isFresh) {
        trackInitialSearchOnce();
        setSearching(false);
        return;
      }
    }
    if (
      lastSearchSnapshot.scope === subscriptionScope &&
      lastSearchSnapshot.canUseNetdisk === canUseNetdisk &&
      cleanInit === lastSearchSnapshot.query &&
      lastSearchSnapshot.results.length > 0 &&
      !lastSearchSnapshot.incomplete &&
      activeSearchKwRef.current === cleanInit &&
      (!cachedHit || cachedHit.isFresh)
    ) {
      trackInitialSearchOnce();
      return;
    }
    lastTrackedInitQueryRef.current = `${subscriptionScope}::${initTrigger}::${cleanInit}`;
    void runSearch(cleanInit, { syncUrl: false, trigger: initTrigger });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialQuery, sites.length, subscriptionScope, canUseNetdisk]);

  useEffect(() => {
    const trimmed = query.trim();
    if (!trimmed || !inputFocusedRef.current) {
      suggestAbortRef.current?.abort();
      setSuggestions([]);
      setSuggestOpen(false);
      setActiveSuggestIdx(-1);
      return;
    }
    const ac = new AbortController();
    suggestAbortRef.current?.abort();
    suggestAbortRef.current = ac;
    const timer = window.setTimeout(() => {
      void fetchSearchSuggestions(trimmed, {
        history,
        limit: 8,
        signal: ac.signal,
      }).then((items) => {
        if (ac.signal.aborted || !inputFocusedRef.current) return;
        setSuggestions(items);
        setSuggestOpen(items.length > 0);
        setActiveSuggestIdx(-1);
      });
    }, 180);

    return () => {
      window.clearTimeout(timer);
      ac.abort();
    };
  }, [query, history]);

  useEffect(() => {
    let alive = true;
    const checkAiStatus = () => {
      if (!isTauriRuntime()) {
        setAiConfigured(false);
        setSearchMode('keyword');
        return;
      }
      void getLocalAiProviderConfig()
        .then((cfg) => {
          if (!alive) return;
          const ok = Boolean(cfg?.apiKey);
          setAiConfigured(ok);
          if (!ok) {
            setSearchMode('keyword');
          }
        })
        .catch(() => {});
    };
    checkAiStatus();
    window.addEventListener(AI_CONFIG_CHANGED_EVENT, checkAiStatus);
    window.addEventListener('tvbox-sync-status-changed', checkAiStatus);
    window.addEventListener('tvbox-sync-state-applied', checkAiStatus);
    return () => {
      alive = false;
      window.removeEventListener(AI_CONFIG_CHANGED_EVENT, checkAiStatus);
      window.removeEventListener('tvbox-sync-status-changed', checkAiStatus);
      window.removeEventListener('tvbox-sync-state-applied', checkAiStatus);
    };
  }, []);

  useEffect(() => {
    if (initialQuery.trim()) {
      setSearchMode('keyword');
    }
  }, [initialQuery]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      suggestAbortRef.current?.abort();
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

  const effectiveMode: 'keyword' | 'ai' = aiConfigured ? searchMode : 'keyword';

  const modeSwitcherNode = aiConfigured ? (
    <div className="tv-search-mode-row" data-testid="search-mode-switcher">
      <div className="tv-segmented-control" role="tablist" aria-label="搜索方式">
        <button
          type="button"
          role="tab"
          aria-selected={effectiveMode === 'keyword'}
          data-testid="search-mode-keyword"
          className={`tv-seg-btn ${effectiveMode === 'keyword' ? 'is-active' : ''}`}
          onClick={() => setSearchMode('keyword')}
        >
          关键词搜索
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={effectiveMode === 'ai'}
          data-testid="search-mode-ai"
          className={`tv-seg-btn tv-seg-btn-ai ${effectiveMode === 'ai' ? 'is-active' : ''}`}
          onClick={() => setSearchMode('ai')}
        >
          <Sparkles size={13} />
          <span>AI 搜索</span>
        </button>
      </div>
    </div>
  ) : null;

  if (effectiveMode === 'ai') {
    return (
      <section className="tv-search-page" data-testid="search-view">
        <AiSearchPanel
          sites={sites}
          subscriptionScope={subscriptionScope}
          hasSubscription={hasSubscription}
          canGoBack={canGoBack}
          canUseNetdisk={canUseNetdisk}
          modeSwitcher={modeSwitcherNode}
          onBack={onBack}
          onSelectVod={onSelectVod}
          onOpenConfig={onOpenConfig}
          onOpenAppDownloadGate={onOpenAppDownloadGate}
        />
      </section>
    );
  }

  return (
    <section className="tv-search-page" data-testid="search-view">
      <div className="tv-search-header-card">
        {modeSwitcherNode}
        <form
          className="tv-search-bar-main"
          onSubmit={(e) => {
            e.preventDefault();
            const isSameQuery = query.trim() === activeSearchKwRef.current && results.length > 0;
            void runSearch(query, { forceRefresh: isSameQuery, trigger: 'manual' });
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
              autoComplete="off"
              onFocus={() => {
                inputFocusedRef.current = true;
                if (query.trim() && suggestions.length > 0) {
                  setSuggestOpen(true);
                } else if (query.trim()) {
                  const ac = new AbortController();
                  suggestAbortRef.current?.abort();
                  suggestAbortRef.current = ac;
                  void fetchSearchSuggestions(query.trim(), {
                    history,
                    limit: 8,
                    signal: ac.signal,
                  }).then((items) => {
                    if (ac.signal.aborted || !inputFocusedRef.current) return;
                    setSuggestions(items);
                    setSuggestOpen(items.length > 0);
                  });
                }
              }}
              onBlur={() => {
                inputFocusedRef.current = false;
                setSuggestOpen(false);
                setActiveSuggestIdx(-1);
              }}
              onChange={(e) => {
                inputFocusedRef.current = true;
                setQuery(e.target.value);
              }}
              onKeyDown={(e) => {
                if (!suggestOpen || suggestions.length === 0) return;
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setActiveSuggestIdx((prev) => (prev + 1) % suggestions.length);
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setActiveSuggestIdx((prev) => (prev <= 0 ? suggestions.length - 1 : prev - 1));
                } else if (e.key === 'Escape') {
                  setSuggestOpen(false);
                  setActiveSuggestIdx(-1);
                } else if (e.key === 'Enter' && activeSuggestIdx >= 0 && suggestions[activeSuggestIdx]) {
                  e.preventDefault();
                  const picked = suggestions[activeSuggestIdx].keyword;
                  inputFocusedRef.current = false;
                  void runSearch(picked, { trigger: 'manual' });
                }
              }}
            />
            {query && (
              <button
                type="button"
                className="tv-search-clear-btn"
                onClick={() => {
                  abortRef.current?.abort();
                  suggestAbortRef.current?.abort();
                  activeSearchKwRef.current = '';
                  pendingResumeRef.current = false;
                  setSearching(false);
                  setQuery('');
                  setSuggestions([]);
                  setSuggestOpen(false);
                  setActiveSuggestIdx(-1);
                  setResults([]);
                  setSiteFilter('__all__');
                  resetSearchViewMemorySnapshot();
                  clearLastSearchCacheMeta();
                  onQueryChange?.('');
                }}
                aria-label="清空"
              >
                ✕
              </button>
            )}
            {suggestOpen && suggestions.length > 0 && (
              <div
                className="tv-search-suggest-dropdown"
                data-testid="search-suggest-dropdown"
                role="listbox"
              >
                {suggestions.map((item, idx) => {
                  const kw = item.keyword;
                  const qLower = query.trim().toLowerCase();
                  const matchIdx = qLower ? kw.toLowerCase().indexOf(qLower) : -1;
                  return (
                    <button
                      key={`${item.source}-${kw}`}
                      type="button"
                      role="option"
                      aria-selected={idx === activeSuggestIdx}
                      data-testid="search-suggest-item"
                      className={`tv-search-suggest-item ${idx === activeSuggestIdx ? 'is-active' : ''}`}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        inputFocusedRef.current = false;
                        void runSearch(kw, { trigger: 'manual' });
                      }}
                    >
                      <SearchIcon size={14} className="tv-search-suggest-icon" />
                      <span className="tv-search-suggest-text">
                        {matchIdx >= 0 ? (
                          <>
                            {kw.slice(0, matchIdx)}
                            <mark className="tv-search-suggest-match">
                              {kw.slice(matchIdx, matchIdx + qLower.length)}
                            </mark>
                            {kw.slice(matchIdx + qLower.length)}
                          </>
                        ) : (
                          kw
                        )}
                      </span>
                      {item.tag && <span className="tv-search-suggest-tag">{item.tag}</span>}
                    </button>
                  );
                })}
              </div>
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
                {history.slice(0, 8).map((kw) => (
                  <span key={kw} className="tv-history-chip" data-testid="search-history-chip">
                    <button
                      type="button"
                      className="tv-history-chip-text"
                      onClick={() => void runSearch(kw, { trigger: 'history' })}
                    >
                      {kw}
                    </button>
                    <button
                      type="button"
                      className="tv-history-chip-remove"
                      data-testid={`search-history-remove-${kw}`}
                      aria-label={`移除 ${kw}`}
                      onClick={() => setHistory(removeSearchKeyword(kw))}
                    >
                      ×
                    </button>
                  </span>
                ))}
                <button
                  type="button"
                  className="tv-text-action-btn"
                  data-testid="search-history-clear-btn"
                  onClick={() => {
                    clearSearchHistory();
                    setHistory([]);
                  }}
                >
                  清除
                </button>
              </>
            ) : hotKeywords.length > 0 ? (
              <>
                <span className="tv-suggest-label">热门</span>
                {hotKeywords.slice(0, 8).map((kw) => (
                  <button
                    key={kw}
                    type="button"
                    className="tv-mini-chip"
                    data-testid="search-hot-chip"
                    onClick={() => void runSearch(kw, { trigger: 'hot' })}
                  >
                    {kw}
                  </button>
                ))}
              </>
            ) : null}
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
                  if (activeSearchKwRef.current && results.length > 0) {
                    writeSearchCache(subscriptionScope, canUseNetdisk, {
                      query: activeSearchKwRef.current,
                      results,
                      siteFilter: '__all__',
                    });
                  }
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
                    if (activeSearchKwRef.current && results.length > 0) {
                      writeSearchCache(subscriptionScope, canUseNetdisk, {
                        query: activeSearchKwRef.current,
                        results,
                        siteFilter: sKey,
                      });
                    }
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
            {!(hasSubscription ?? sites.length > 0) && sites.length === 0 ? (
              <>
                <h3>尚未配置点播订阅源</h3>
                <p>导入点播订阅源后即可全网聚合搜索影片与网盘资源</p>
                {onOpenConfig && (
                  <button
                    type="button"
                    className="tv-pill-btn is-primary"
                    data-testid="search-open-config-btn"
                    onClick={onOpenConfig}
                  >
                    前往配置订阅源
                  </button>
                )}
              </>
            ) : (
              <>
                <h3>
                  {activeSearchKwRef.current
                    ? `未找到 “${activeSearchKwRef.current}” 相关影片`
                    : '搜索电影、剧集、动漫与综艺'}
                </h3>
                {!activeSearchKwRef.current && hotKeywords.length > 0 && (
                  <div className="tv-tags-wrap tv-justify-center" data-testid="search-hot-list">
                    {hotKeywords.slice(0, 10).map((kw) => (
                      <button
                        key={kw}
                        type="button"
                        className="tv-mini-chip"
                        data-testid="search-hot-chip"
                        onClick={() => void runSearch(kw, { trigger: 'hot' })}
                      >
                        {kw}
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </section>
  );
};
