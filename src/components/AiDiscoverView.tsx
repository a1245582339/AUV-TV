import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, Loader2, RefreshCw, Sparkles } from 'lucide-react';
import { trackEvent } from '../analytics/posthog';
import {
  AI_SEARCH_EXAMPLE_PROMPTS,
  type AiSmartSearchCandidate,
  MAX_AI_DISCOVER_BATCH_SIZE,
  normalizeTitleForAiDedup,
  runAiSmartSearch,
  sanitizeAiSummary,
} from '../engine/aiSmartSearch';
import type { VodItem } from '../types/tvbox';
import { PosterCard } from './PosterCard';

export interface AiDiscoverViewProps {
  activeQuery?: string;
  onOpenResults?: (query: string) => void;
  onBackToInput?: () => void;
  onSelectCandidate: (candidate: AiSmartSearchCandidate) => void;
  onToast?: (msg: string) => void;
}

interface AiDiscoverSnapshot {
  prompt: string;
  summary: string;
  model: string;
  candidates: AiSmartSearchCandidate[];
  seenTitles: string[];
  exhausted: boolean;
  noMoreNotice: boolean;
  errorMsg: string;
}

let lastAiDiscoverSnapshot: AiDiscoverSnapshot = {
  prompt: '',
  summary: '',
  model: '',
  candidates: [],
  seenTitles: [],
  exhausted: false,
  noMoreNotice: false,
  errorMsg: '',
};

export function resetAiDiscoverMemorySnapshot(): void {
  lastAiDiscoverSnapshot = {
    prompt: '',
    summary: '',
    model: '',
    candidates: [],
    seenTitles: [],
    exhausted: false,
    noMoreNotice: false,
    errorMsg: '',
  };
}

function candidateToPosterVodItem(cand: AiSmartSearchCandidate, idx: number): VodItem {
  const remarks = [cand.year, cand.category].filter(Boolean).join(' · ');
  return {
    vod_id: `ai_cand::${idx}::${cand.title}`,
    vod_name: cand.title,
    vod_pic: cand.poster || '',
    vod_remarks: remarks || undefined,
    vod_year: cand.year || undefined,
    vod_score: cand.score || undefined,
    siteKey: '__ai_discover__',
    siteName: cand.category || 'AI',
    isMetaSearch: true,
  };
}

export const AiDiscoverView: React.FC<AiDiscoverViewProps> = ({
  activeQuery,
  onOpenResults,
  onBackToInput,
  onSelectCandidate,
  onToast,
}) => {
  const isRouterControlled = activeQuery !== undefined && Boolean(onOpenResults);
  const [internalResultsQuery, setInternalResultsQuery] = useState<string>(() =>
    !isRouterControlled && lastAiDiscoverSnapshot.candidates.length > 0
      ? lastAiDiscoverSnapshot.prompt
      : ''
  );

  const effectiveResultsQuery = (
    isRouterControlled ? activeQuery || '' : internalResultsQuery
  ).trim();

  const [inputDraft, setInputDraft] = useState<string>(
    () => effectiveResultsQuery || lastAiDiscoverSnapshot.prompt
  );
  const [thinking, setThinking] = useState<boolean>(false);
  const [loadingNextBatch, setLoadingNextBatch] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>(() =>
    effectiveResultsQuery && lastAiDiscoverSnapshot.prompt === effectiveResultsQuery
      ? lastAiDiscoverSnapshot.errorMsg
      : ''
  );
  const [summary, setSummary] = useState<string>(() =>
    effectiveResultsQuery && lastAiDiscoverSnapshot.prompt === effectiveResultsQuery
      ? lastAiDiscoverSnapshot.summary
      : ''
  );
  const [usedModel, setUsedModel] = useState<string>(() =>
    effectiveResultsQuery && lastAiDiscoverSnapshot.prompt === effectiveResultsQuery
      ? lastAiDiscoverSnapshot.model
      : ''
  );
  const [candidates, setCandidates] = useState<AiSmartSearchCandidate[]>(() =>
    effectiveResultsQuery && lastAiDiscoverSnapshot.prompt === effectiveResultsQuery
      ? lastAiDiscoverSnapshot.candidates
      : []
  );
  const [seenTitles, setSeenTitles] = useState<string[]>(() =>
    effectiveResultsQuery && lastAiDiscoverSnapshot.prompt === effectiveResultsQuery
      ? lastAiDiscoverSnapshot.seenTitles
      : []
  );
  const [exhausted, setExhausted] = useState<boolean>(() =>
    effectiveResultsQuery && lastAiDiscoverSnapshot.prompt === effectiveResultsQuery
      ? lastAiDiscoverSnapshot.exhausted
      : false
  );
  const [noMoreNotice, setNoMoreNotice] = useState<boolean>(() =>
    effectiveResultsQuery && lastAiDiscoverSnapshot.prompt === effectiveResultsQuery
      ? lastAiDiscoverSnapshot.noMoreNotice
      : false
  );

  const abortRef = useRef<AbortController | null>(null);
  const executingQueryRef = useRef<string>('');

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const executePrompt = useCallback(async (rawText: string) => {
    const clean = rawText.trim();
    if (!clean) return;

    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;
    executingQueryRef.current = clean;

    setInputDraft(clean);
    setErrorMsg('');
    setThinking(true);
    setLoadingNextBatch(false);
    setSummary('');
    setUsedModel('');
    setCandidates([]);
    setSeenTitles([]);
    setExhausted(false);
    setNoMoreNotice(false);

    trackEvent('ai_search_submitted', {
      prompt_length: clean.length,
    });

    try {
      const aiRes = await runAiSmartSearch(clean, {
        enrichPosters: true,
        signal: ac.signal,
      });
      if (ac.signal.aborted) return;

      const batch = aiRes.candidates.slice(0, MAX_AI_DISCOVER_BATCH_SIZE);
      const nextSeen = batch.map((c) => c.title);
      const isExhausted = !aiRes.hasMore || batch.length < MAX_AI_DISCOVER_BATCH_SIZE;
      const cleanReason = sanitizeAiSummary(aiRes.summary);

      setSummary(cleanReason);
      setUsedModel(aiRes.model);
      setCandidates(batch);
      setSeenTitles(nextSeen);
      setExhausted(isExhausted);
      setNoMoreNotice(false);

      lastAiDiscoverSnapshot = {
        prompt: clean,
        summary: cleanReason,
        model: aiRes.model,
        candidates: batch,
        seenTitles: nextSeen,
        exhausted: isExhausted,
        noMoreNotice: false,
        errorMsg: '',
      };
    } catch (err) {
      if (ac.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        return;
      }
      const msg = err instanceof Error ? err.message : '请求失败，请稍后重试';
      setErrorMsg(msg);
      lastAiDiscoverSnapshot = {
        prompt: clean,
        summary: '',
        model: '',
        candidates: [],
        seenTitles: [],
        exhausted: false,
        noMoreNotice: false,
        errorMsg: msg,
      };
    } finally {
      if (!ac.signal.aborted) {
        setThinking(false);
        executingQueryRef.current = '';
      }
    }
  }, []);

  useEffect(() => {
    if (!effectiveResultsQuery) {
      abortRef.current?.abort();
      executingQueryRef.current = '';
      setThinking(false);
      setLoadingNextBatch(false);
      return;
    }

    if (
      lastAiDiscoverSnapshot.prompt === effectiveResultsQuery &&
      (lastAiDiscoverSnapshot.candidates.length > 0 || Boolean(lastAiDiscoverSnapshot.errorMsg))
    ) {
      setInputDraft(effectiveResultsQuery);
      setSummary(lastAiDiscoverSnapshot.summary);
      setUsedModel(lastAiDiscoverSnapshot.model);
      setCandidates(lastAiDiscoverSnapshot.candidates);
      setSeenTitles(lastAiDiscoverSnapshot.seenTitles);
      setExhausted(lastAiDiscoverSnapshot.exhausted);
      setNoMoreNotice(lastAiDiscoverSnapshot.noMoreNotice);
      setErrorMsg(lastAiDiscoverSnapshot.errorMsg);
      setThinking(false);
      return;
    }

    if (executingQueryRef.current === effectiveResultsQuery) {
      return;
    }

    void executePrompt(effectiveResultsQuery);
  }, [effectiveResultsQuery, executePrompt]);

  const handleOpenSecondaryResults = (rawText: string) => {
    const clean = rawText.trim();
    if (!clean) return;
    setInputDraft(clean);
    resetAiDiscoverMemorySnapshot();
    lastAiDiscoverSnapshot.prompt = clean;

    if (isRouterControlled && onOpenResults) {
      if (effectiveResultsQuery === clean) {
        void executePrompt(clean);
      } else {
        onOpenResults(clean);
      }
    } else if (internalResultsQuery === clean) {
      void executePrompt(clean);
    } else {
      setInternalResultsQuery(clean);
    }
  };

  const handleBackToPrimary = () => {
    abortRef.current?.abort();
    executingQueryRef.current = '';
    setThinking(false);
    setLoadingNextBatch(false);
    if (isRouterControlled && onBackToInput) {
      onBackToInput();
    } else {
      setInternalResultsQuery('');
    }
  };

  const handleNextBatch = async () => {
    if (thinking || loadingNextBatch) return;
    const activePrompt = effectiveResultsQuery;
    if (!activePrompt || candidates.length === 0) return;

    if (exhausted) {
      setNoMoreNotice(true);
      lastAiDiscoverSnapshot = {
        ...lastAiDiscoverSnapshot,
        exhausted: true,
        noMoreNotice: true,
      };
      onToast?.('没有更多了');
      return;
    }

    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;

    setLoadingNextBatch(true);
    setErrorMsg('');

    try {
      const aiRes = await runAiSmartSearch(activePrompt, {
        excludeTitles: seenTitles,
        enrichPosters: true,
        signal: ac.signal,
      });
      if (ac.signal.aborted) return;

      const seenNormSet = new Set(seenTitles.map(normalizeTitleForAiDedup).filter(Boolean));
      const freshBatch = aiRes.candidates
        .filter((c) => {
          const norm = normalizeTitleForAiDedup(c.title);
          if (!norm || seenNormSet.has(norm)) return false;
          seenNormSet.add(norm);
          return true;
        })
        .slice(0, MAX_AI_DISCOVER_BATCH_SIZE);

      if (freshBatch.length === 0) {
        setExhausted(true);
        setNoMoreNotice(true);
        lastAiDiscoverSnapshot = {
          ...lastAiDiscoverSnapshot,
          exhausted: true,
          noMoreNotice: true,
        };
        onToast?.('没有更多了');
        return;
      }

      const nextSeen = [...seenTitles, ...freshBatch.map((c) => c.title)];
      const isExhausted = !aiRes.hasMore || freshBatch.length < MAX_AI_DISCOVER_BATCH_SIZE;
      // Preserve Batch 1's recommendation reason across "换一批" — never overwrite it!
      const lockedSummary = summary || sanitizeAiSummary(aiRes.summary);

      setSummary(lockedSummary);
      setUsedModel(aiRes.model || usedModel);
      setCandidates(freshBatch);
      setSeenTitles(nextSeen);
      setExhausted(isExhausted);
      setNoMoreNotice(false);

      lastAiDiscoverSnapshot = {
        prompt: activePrompt,
        summary: lockedSummary,
        model: aiRes.model || usedModel,
        candidates: freshBatch,
        seenTitles: nextSeen,
        exhausted: isExhausted,
        noMoreNotice: false,
        errorMsg: '',
      };
    } catch (err) {
      if (ac.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        return;
      }
      setErrorMsg(err instanceof Error ? err.message : '换一批请求失败，请稍后重试');
    } finally {
      if (!ac.signal.aborted) {
        setLoadingNextBatch(false);
      }
    }
  };

  const handleClearDraft = () => {
    setInputDraft('');
    resetAiDiscoverMemorySnapshot();
  };

  // Level 1: Primary Input Page
  if (!effectiveResultsQuery) {
    return (
      <section className="tv-ai-entry-stage" data-testid="ai-discover-view">
        <div className="tv-ai-entry-card">
          <div className="tv-ai-entry-head">
            <h1 className="tv-ai-entry-title">AI 找片</h1>
          </div>

          <form
            className="tv-ai-entry-form"
            onSubmit={(e) => {
              e.preventDefault();
              handleOpenSecondaryResults(inputDraft);
            }}
          >
            <div className="tv-ai-textarea-wrap">
              <textarea
                className="tv-text-input tv-ai-entry-textarea"
                data-testid="ai-search-input"
                rows={3}
                placeholder="输入想看的题材、系列或剧情…"
                value={inputDraft}
                onChange={(e) => setInputDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    handleOpenSecondaryResults(inputDraft);
                  }
                }}
              />
              {inputDraft && (
                <button
                  type="button"
                  className="tv-ai-clear-btn"
                  data-testid="ai-search-clear-btn"
                  onClick={handleClearDraft}
                  aria-label="清空"
                >
                  ✕
                </button>
              )}
            </div>

            <div className="tv-ai-entry-actions">
              <button
                type="submit"
                className="tv-pill-btn is-primary tv-ai-submit-btn"
                data-testid="ai-search-submit-btn"
                disabled={!inputDraft.trim()}
              >
                <Sparkles size={15} />
                <span>AI 找片</span>
              </button>
            </div>
          </form>

          <div className="tv-ai-entry-chips">
            {AI_SEARCH_EXAMPLE_PROMPTS.map((sample, idx) => (
              <button
                key={idx}
                type="button"
                className="tv-mini-chip"
                data-testid={`ai-example-chip-${idx}`}
                onClick={() => handleOpenSecondaryResults(sample)}
              >
                {sample}
              </button>
            ))}
          </div>
        </div>
      </section>
    );
  }

  // Level 2: Secondary Results Page
  return (
    <section
      className="tv-search-page tv-ai-results-page"
      data-testid="ai-discover-view"
    >
      <div className="tv-ai-results-topbar" data-testid="ai-discover-results-view">
        <div className="tv-ai-results-head-left">
          <button
            type="button"
            className="tv-pill-btn is-ghost tv-icon-label-btn"
            data-testid="ai-results-back-btn"
            onClick={handleBackToPrimary}
          >
            <ChevronLeft size={16} />
            <span>返回</span>
          </button>
          <h1 className="tv-ai-results-title" title={effectiveResultsQuery}>
            {effectiveResultsQuery}
          </h1>
          {usedModel && <span className="tv-ai-model-tag">{usedModel}</span>}
        </div>

        <div className="tv-ai-waterfall-actions">
          {noMoreNotice && (
            <span className="tv-ai-no-more-pill" data-testid="ai-no-more-badge">
              没有更多了
            </span>
          )}
          {candidates.length > 0 && (
            <button
              type="button"
              className="tv-pill-btn is-subtle tv-icon-label-btn"
              data-testid="ai-next-batch-btn"
              disabled={loadingNextBatch || thinking}
              onClick={() => void handleNextBatch()}
            >
              <RefreshCw
                size={14}
                className={loadingNextBatch ? 'tv-spin-icon' : ''}
                aria-hidden="true"
              />
              <span>{loadingNextBatch ? '换一批中…' : '换一批'}</span>
            </button>
          )}
        </div>
      </div>

      {summary && (
        <div className="tv-ai-reason-card" data-testid="ai-reason-banner">
          <Sparkles size={16} className="tv-ai-sparkle-accent" aria-hidden="true" />
          <p className="tv-ai-reason-text">{summary}</p>
        </div>
      )}

      {errorMsg && (
        <div className="tv-ai-error-banner" data-testid="ai-search-error" role="alert">
          <span>{errorMsg}</span>
          <button
            type="button"
            className="tv-pill-btn is-subtle"
            onClick={() => void executePrompt(effectiveResultsQuery)}
          >
            重试
          </button>
        </div>
      )}

      {candidates.length > 0 && (
        <div
          className="tv-poster-grid tv-ai-waterfall-grid"
          data-testid="ai-waterfall-grid"
        >
          {candidates.map((cand, idx) => (
            <div
              key={`${cand.title}-${idx}`}
              className="tv-ai-waterfall-item"
              data-testid={`ai-waterfall-card-${cand.title}`}
            >
              <PosterCard
                item={candidateToPosterVodItem(cand, idx)}
                onSelect={() => onSelectCandidate(cand)}
              />
            </div>
          ))}
        </div>
      )}

      {thinking && candidates.length === 0 && (
        <div className="tv-empty-state" data-testid="ai-thinking-state">
          <div className="tv-spinner" />
          <p>正在找片…</p>
        </div>
      )}
    </section>
  );
};
