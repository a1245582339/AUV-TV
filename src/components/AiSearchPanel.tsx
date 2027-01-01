import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { trackEvent } from '../analytics/posthog';
import {
  AI_SEARCH_EXAMPLE_PROMPTS,
  type AiSmartSearchCandidate,
  runAiSmartSearch,
} from '../engine/aiSmartSearch';
import { aggregateSearchAcrossSites } from '../engine/spiderRouter';
import type { TvBoxSite, VodItem } from '../types/tvbox';
import { cleanSiteDisplayName } from '../utils/displayClean';
import { PosterCard } from './PosterCard';
import { appendStreamingSearchBatch } from './SearchView';

export interface AiSearchPanelProps {
  sites: TvBoxSite[];
  subscriptionScope?: string;
  hasSubscription?: boolean;
  canGoBack?: boolean;
  canUseNetdisk?: boolean;
  modeSwitcher: React.ReactNode;
  onBack?: () => void;
  onSelectVod: (item: VodItem) => void;
  onOpenConfig?: () => void;
  onOpenAppDownloadGate?: () => void;
}

interface AiSearchMemorySnapshot {
  scope: string;
  canUseNetdisk: boolean;
  prompt: string;
  summary: string;
  model: string;
  candidates: AiSmartSearchCandidate[];
  selectedCandidate: string;
  resultsByTitle: Record<string, VodItem[]>;
  searchedTitles: string[];
  siteFilter: string;
}

let lastAiSearchSnapshot: AiSearchMemorySnapshot = {
  scope: '',
  canUseNetdisk: true,
  prompt: '',
  summary: '',
  model: '',
  candidates: [],
  selectedCandidate: '__all__',
  resultsByTitle: {},
  searchedTitles: [],
  siteFilter: '__all__',
};

export function resetAiSearchMemorySnapshot(): void {
  lastAiSearchSnapshot = {
    scope: '',
    canUseNetdisk: true,
    prompt: '',
    summary: '',
    model: '',
    candidates: [],
    selectedCandidate: '__all__',
    resultsByTitle: {},
    searchedTitles: [],
    siteFilter: '__all__',
  };
}

export const AiSearchPanel: React.FC<AiSearchPanelProps> = ({
  sites,
  subscriptionScope = '',
  hasSubscription,
  canGoBack = false,
  canUseNetdisk = true,
  modeSwitcher,
  onBack,
  onSelectVod,
  onOpenConfig,
  onOpenAppDownloadGate,
}) => {
  const matchesSnap =
    Boolean(lastAiSearchSnapshot.prompt) &&
    lastAiSearchSnapshot.scope === subscriptionScope &&
    lastAiSearchSnapshot.canUseNetdisk === canUseNetdisk;

  const [prompt, setPrompt] = useState<string>(() =>
    matchesSnap ? lastAiSearchSnapshot.prompt : ''
  );
  const [aiThinking, setAiThinking] = useState<boolean>(false);
  const [vodSearching, setVodSearching] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [summary, setSummary] = useState<string>(() =>
    matchesSnap ? lastAiSearchSnapshot.summary : ''
  );
  const [usedModel, setUsedModel] = useState<string>(() =>
    matchesSnap ? lastAiSearchSnapshot.model : ''
  );
  const [candidates, setCandidates] = useState<AiSmartSearchCandidate[]>(() =>
    matchesSnap ? lastAiSearchSnapshot.candidates : []
  );
  const [selectedCandidate, setSelectedCandidate] = useState<string>(() =>
    matchesSnap ? lastAiSearchSnapshot.selectedCandidate : '__all__'
  );
  const [resultsByTitle, setResultsByTitle] = useState<Record<string, VodItem[]>>(() =>
    matchesSnap ? lastAiSearchSnapshot.resultsByTitle : {}
  );
  const [siteFilter, setSiteFilter] = useState<string>(() =>
    matchesSnap ? lastAiSearchSnapshot.siteFilter : '__all__'
  );

  const abortRef = useRef<AbortController | null>(null);
  const searchedTitlesRef = useRef<Set<string>>(
    new Set(matchesSnap ? lastAiSearchSnapshot.searchedTitles : [])
  );

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const syncSnapshot = (patch: Partial<AiSearchMemorySnapshot>) => {
    lastAiSearchSnapshot = {
      ...lastAiSearchSnapshot,
      scope: subscriptionScope,
      canUseNetdisk,
      ...patch,
    };
  };

  const searchPlayableForTitle = async (
    title: string,
    maxSites: number,
    signal: AbortSignal,
    baseMap: Record<string, VodItem[]>
  ): Promise<Record<string, VodItem[]>> => {
    const cleanTitle = title.trim();
    if (!cleanTitle || sites.length === 0 || signal.aborted) return baseMap;

    let titleHits: VodItem[] = baseMap[cleanTitle] || [];
    let latestMap = baseMap;

    await aggregateSearchAcrossSites(
      sites,
      cleanTitle,
      (batch) => {
        if (batch.length === 0 || signal.aborted) return;
        titleHits = appendStreamingSearchBatch(titleHits, batch, cleanTitle);
        latestMap = {
          ...latestMap,
          [cleanTitle]: titleHits,
        };
        setResultsByTitle(latestMap);
        syncSnapshot({ resultsByTitle: latestMap });
      },
      {
        maxSites,
        signal,
        includeNetdisk: canUseNetdisk,
      }
    );

    searchedTitlesRef.current.add(cleanTitle);
    syncSnapshot({ searchedTitles: Array.from(searchedTitlesRef.current) });
    return latestMap;
  };

  const handleRunAiSearch = async (rawInput: string) => {
    const clean = rawInput.trim();
    if (!clean) return;

    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;

    setPrompt(clean);
    setErrorMsg('');
    setAiThinking(true);
    setVodSearching(false);
    setSummary('');
    setUsedModel('');
    setCandidates([]);
    setSelectedCandidate('__all__');
    setResultsByTitle({});
    setSiteFilter('__all__');
    searchedTitlesRef.current.clear();
    resetAiSearchMemorySnapshot();

    trackEvent('ai_search_submitted', {
      has_subscription: hasSubscription ?? sites.length > 0,
      prompt_length: clean.length,
    });

    try {
      const aiRes = await runAiSmartSearch(clean, { signal: ac.signal });
      if (ac.signal.aborted) return;

      const defaultSel =
        aiRes.candidates.length === 1 ? aiRes.candidates[0].title : '__all__';
      setSummary(aiRes.summary);
      setUsedModel(aiRes.model);
      setCandidates(aiRes.candidates);
      setSelectedCandidate(defaultSel);
      setAiThinking(false);

      syncSnapshot({
        prompt: clean,
        summary: aiRes.summary,
        model: aiRes.model,
        candidates: aiRes.candidates,
        selectedCandidate: defaultSel,
        resultsByTitle: {},
        searchedTitles: [],
        siteFilter: '__all__',
      });

      if (sites.length === 0 || aiRes.candidates.length === 0) {
        return;
      }

      setVodSearching(true);
      const topCandidates = aiRes.candidates.slice(0, 3);
      let workingMap: Record<string, VodItem[]> = {};
      for (let i = 0; i < topCandidates.length; i += 1) {
        if (ac.signal.aborted) break;
        const maxSites = i === 0 ? 18 : 14;
        workingMap = await searchPlayableForTitle(
          topCandidates[i].title,
          maxSites,
          ac.signal,
          workingMap
        );
      }
    } catch (err) {
      if (ac.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        return;
      }
      setErrorMsg(err instanceof Error ? err.message : String(err || 'AI 搜片失败'));
    } finally {
      if (!ac.signal.aborted) {
        setAiThinking(false);
        setVodSearching(false);
      }
    }
  };

  const handleSelectCandidate = async (targetTitle: string) => {
    setSelectedCandidate(targetTitle);
    setSiteFilter('__all__');
    syncSnapshot({ selectedCandidate: targetTitle, siteFilter: '__all__' });

    if (
      targetTitle !== '__all__' &&
      sites.length > 0 &&
      !searchedTitlesRef.current.has(targetTitle)
    ) {
      abortRef.current?.abort();
      const ac = new AbortController();
      abortRef.current = ac;
      setVodSearching(true);
      try {
        await searchPlayableForTitle(targetTitle, 20, ac.signal, resultsByTitle);
      } finally {
        if (!ac.signal.aborted) {
          setVodSearching(false);
        }
      }
    }
  };

  const handleClear = () => {
    abortRef.current?.abort();
    setAiThinking(false);
    setVodSearching(false);
    setPrompt('');
    setErrorMsg('');
    setSummary('');
    setUsedModel('');
    setCandidates([]);
    setSelectedCandidate('__all__');
    setResultsByTitle({});
    setSiteFilter('__all__');
    searchedTitlesRef.current.clear();
    resetAiSearchMemorySnapshot();
  };

  const combinedResults = useMemo(() => {
    if (selectedCandidate !== '__all__') {
      return resultsByTitle[selectedCandidate] || [];
    }
    const merged: VodItem[] = [];
    const seen = new Set<string>();
    for (const cand of candidates) {
      const list = resultsByTitle[cand.title] || [];
      for (const item of list) {
        const key = `${item.siteKey}::${item.vod_id}::${item.vod_name}`;
        if (!seen.has(key)) {
          seen.add(key);
          merged.push(item);
        }
      }
    }
    return merged;
  }, [candidates, resultsByTitle, selectedCandidate]);

  const siteHitCounts = useMemo(() => {
    const map = new Map<string, { name: string; count: number }>();
    for (const item of combinedResults) {
      const cur = map.get(item.siteKey);
      if (cur) cur.count += 1;
      else map.set(item.siteKey, { name: item.siteName, count: 1 });
    }
    return Array.from(map.entries());
  }, [combinedResults]);

  const effectiveSiteFilter = useMemo(() => {
    if (siteFilter === '__all__') return '__all__';
    return siteHitCounts.some(([k]) => k === siteFilter) ? siteFilter : '__all__';
  }, [siteFilter, siteHitCounts]);

  const filteredResults = useMemo(() => {
    if (effectiveSiteFilter === '__all__') return combinedResults;
    return combinedResults.filter((r) => r.siteKey === effectiveSiteFilter);
  }, [combinedResults, effectiveSiteFilter]);

  const hasSub = (hasSubscription ?? sites.length > 0) || sites.length > 0;

  return (
    <>
      <div className="tv-search-header-card">
        {modeSwitcher}
        <form
          className="tv-ai-search-form"
          onSubmit={(e) => {
            e.preventDefault();
            void handleRunAiSearch(prompt);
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
          <div className="tv-ai-textarea-wrap">
            <textarea
              className="tv-text-input tv-ai-search-textarea"
              data-testid="ai-search-input"
              rows={2}
              placeholder="描述剧情片段、名场面、角色特征或想看的类型…"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  void handleRunAiSearch(prompt);
                }
              }}
            />
            {prompt && (
              <button
                type="button"
                className="tv-ai-clear-btn"
                data-testid="ai-search-clear-btn"
                onClick={handleClear}
                aria-label="清空"
              >
                ✕
              </button>
            )}
          </div>
          <button
            type="submit"
            className="tv-pill-btn is-primary tv-ai-submit-btn"
            data-testid="ai-search-submit-btn"
            disabled={aiThinking || !prompt.trim()}
          >
            <Sparkles size={15} />
            <span>{aiThinking ? '分析中…' : 'AI 搜索'}</span>
          </button>
        </form>

        <div className="tv-search-meta-bar">
          <div className="tv-search-suggestions-inline">
            <span className="tv-suggest-label">示例</span>
            {AI_SEARCH_EXAMPLE_PROMPTS.map((sample) => (
              <button
                key={sample}
                type="button"
                className="tv-mini-chip"
                data-testid="ai-search-example-chip"
                onClick={() => void handleRunAiSearch(sample)}
              >
                {sample}
              </button>
            ))}
          </div>
          {!canUseNetdisk &&
            onOpenAppDownloadGate &&
            sites.some((s) => s.capability === 'netdisk') && (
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

      {errorMsg && (
        <div className="tv-ai-error-banner" data-testid="ai-search-error" role="alert">
          <span>{errorMsg}</span>
          <button
            type="button"
            className="tv-pill-btn is-ghost"
            onClick={() => void handleRunAiSearch(prompt)}
          >
            重试
          </button>
        </div>
      )}

      {candidates.length > 0 && (
        <div className="tv-ai-candidates-card" data-testid="ai-search-candidates">
          <div className="tv-ai-candidates-head">
            <div className="tv-ai-summary-line">
              <Sparkles size={15} className="tv-ai-sparkle-accent" />
              <span>{summary}</span>
            </div>
            <div className="tv-ai-head-right">
              {vodSearching && (
                <span className="tv-ai-searching-pill">
                  <span className="tv-mini-spinner" aria-hidden="true" />
                  正在检索片源…
                </span>
              )}
              {usedModel && <span className="tv-ai-model-tag">{usedModel}</span>}
            </div>
          </div>

          <div className="tv-ai-candidate-grid">
            {candidates.length > 1 && (
              <button
                type="button"
                data-testid="ai-candidate-all"
                className={`tv-ai-candidate-item is-all ${
                  selectedCandidate === '__all__' ? 'is-active' : ''
                }`}
                onClick={() => void handleSelectCandidate('__all__')}
              >
                <div className="tv-ai-cand-top">
                  <span className="tv-ai-cand-title">全部匹配</span>
                  <span className="tv-ai-cand-badge">{candidates.length} 部</span>
                </div>
                <div className="tv-ai-cand-reason">汇总展示匹配影片的可播片源</div>
              </button>
            )}
            {candidates.map((cand) => {
              const count = (resultsByTitle[cand.title] || []).length;
              const isSelected = selectedCandidate === cand.title;
              const meta = [cand.year, cand.category].filter(Boolean).join(' · ');
              return (
                <button
                  key={cand.title}
                  type="button"
                  data-testid={`ai-candidate-card-${cand.title}`}
                  className={`tv-ai-candidate-item ${isSelected ? 'is-active' : ''}`}
                  onClick={() => void handleSelectCandidate(cand.title)}
                >
                  <div className="tv-ai-cand-top">
                    <span className="tv-ai-cand-title">{cand.title}</span>
                    {meta && <span className="tv-ai-cand-meta">{meta}</span>}
                    {count > 0 && <span className="tv-ai-cand-badge">{count} 源</span>}
                  </div>
                  {cand.reason && <div className="tv-ai-cand-reason">{cand.reason}</div>}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {combinedResults.length > 0 ? (
        <div className="tv-search-collect-layout">
          <aside className="tv-search-site-sidebar" data-testid="search-site-filters">
            <div className="tv-search-sidebar-head">
              <span>资源站 ({siteHitCounts.length})</span>
              {vodSearching && <span className="tv-mini-spinner" aria-hidden="true" />}
            </div>
            <div className="tv-search-site-list">
              <button
                type="button"
                data-testid="search-site-pill-all"
                className={`tv-search-site-item ${
                  effectiveSiteFilter === '__all__' ? 'is-active' : ''
                }`}
                onClick={() => {
                  setSiteFilter('__all__');
                  syncSnapshot({ siteFilter: '__all__' });
                }}
              >
                <span className="tv-search-site-name">全部</span>
                <span className="tv-search-site-count">{combinedResults.length}</span>
              </button>
              {siteHitCounts.map(([sKey, info]) => (
                <button
                  key={sKey}
                  type="button"
                  data-testid={`search-site-pill-${sKey}`}
                  className={`tv-search-site-item ${
                    effectiveSiteFilter === sKey ? 'is-active' : ''
                  }`}
                  onClick={() => {
                    setSiteFilter(sKey);
                    syncSnapshot({ siteFilter: sKey });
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
      ) : aiThinking || vodSearching ? (
        <div className="tv-loading-stage" data-testid="ai-search-loading">
          <div className="tv-spinner" />
          <span>{aiThinking ? 'AI 正在分析剧情并匹配片单…' : '正在检索可播片源…'}</span>
        </div>
      ) : (
        <div className="tv-empty-stage">
          <div className="tv-empty-box">
            {!hasSub ? (
              <>
                <h3>尚未配置点播订阅源</h3>
                <p>导入点播订阅源后即可直接检索并播放 AI 匹配的影片资源</p>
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
            ) : candidates.length > 0 ? (
              <h3>当前订阅源暂未检索到对应片源，可点击上方其他候选片名尝试</h3>
            ) : (
              <>
                <h3>用自然语言描述你想找的影视作品</h3>
                <p>支持模糊剧情回忆、名场面细节、演员角色组合或观影口味推荐</p>
              </>
            )}
          </div>
        </div>
      )}
    </>
  );
};
