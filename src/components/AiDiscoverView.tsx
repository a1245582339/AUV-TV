import React, { useEffect, useRef, useState } from 'react';
import { Loader2, RefreshCw, Sparkles } from 'lucide-react';
import { trackEvent } from '../analytics/posthog';
import {
  AI_SEARCH_EXAMPLE_PROMPTS,
  type AiSmartSearchCandidate,
  MAX_AI_DISCOVER_BATCH_SIZE,
  normalizeTitleForAiDedup,
  runAiSmartSearch,
} from '../engine/aiSmartSearch';
import type { VodItem } from '../types/tvbox';
import { PosterCard } from './PosterCard';

export interface AiDiscoverViewProps {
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
}

let lastAiDiscoverSnapshot: AiDiscoverSnapshot = {
  prompt: '',
  summary: '',
  model: '',
  candidates: [],
  seenTitles: [],
  exhausted: false,
  noMoreNotice: false,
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
    siteName: cand.category || 'AI 推荐',
    isMetaSearch: true,
  };
}

export const AiDiscoverView: React.FC<AiDiscoverViewProps> = ({
  onSelectCandidate,
  onToast,
}) => {
  const [prompt, setPrompt] = useState<string>(() => lastAiDiscoverSnapshot.prompt);
  const [thinking, setThinking] = useState<boolean>(false);
  const [loadingNextBatch, setLoadingNextBatch] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string>('');
  const [summary, setSummary] = useState<string>(() => lastAiDiscoverSnapshot.summary);
  const [usedModel, setUsedModel] = useState<string>(() => lastAiDiscoverSnapshot.model);
  const [candidates, setCandidates] = useState<AiSmartSearchCandidate[]>(
    () => lastAiDiscoverSnapshot.candidates
  );
  const [seenTitles, setSeenTitles] = useState<string[]>(
    () => lastAiDiscoverSnapshot.seenTitles
  );
  const [exhausted, setExhausted] = useState<boolean>(
    () => lastAiDiscoverSnapshot.exhausted
  );
  const [noMoreNotice, setNoMoreNotice] = useState<boolean>(
    () => lastAiDiscoverSnapshot.noMoreNotice
  );

  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const executePrompt = async (rawText: string) => {
    const clean = rawText.trim();
    if (!clean) return;

    abortRef.current?.abort();
    const ac = new AbortController();
    abortRef.current = ac;

    setPrompt(clean);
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

      setSummary(aiRes.summary);
      setUsedModel(aiRes.model);
      setCandidates(batch);
      setSeenTitles(nextSeen);
      setExhausted(isExhausted);
      setNoMoreNotice(false);

      lastAiDiscoverSnapshot = {
        prompt: clean,
        summary: aiRes.summary,
        model: aiRes.model,
        candidates: batch,
        seenTitles: nextSeen,
        exhausted: isExhausted,
        noMoreNotice: false,
      };
    } catch (err) {
      if (ac.signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) {
        return;
      }
      setErrorMsg(err instanceof Error ? err.message : 'AI 搜片请求失败，请稍后重试');
    } finally {
      if (!ac.signal.aborted) {
        setThinking(false);
      }
    }
  };

  const handleNextBatch = async () => {
    if (thinking || loadingNextBatch) return;
    const activePrompt = prompt.trim();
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

      setSummary(aiRes.summary || summary);
      setUsedModel(aiRes.model || usedModel);
      setCandidates(freshBatch);
      setSeenTitles(nextSeen);
      setExhausted(isExhausted);
      setNoMoreNotice(false);

      lastAiDiscoverSnapshot = {
        prompt: activePrompt,
        summary: aiRes.summary || summary,
        model: aiRes.model || usedModel,
        candidates: freshBatch,
        seenTitles: nextSeen,
        exhausted: isExhausted,
        noMoreNotice: false,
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

  const handleClear = () => {
    abortRef.current?.abort();
    setThinking(false);
    setLoadingNextBatch(false);
    setPrompt('');
    setErrorMsg('');
    setSummary('');
    setUsedModel('');
    setCandidates([]);
    setSeenTitles([]);
    setExhausted(false);
    setNoMoreNotice(false);
    resetAiDiscoverMemorySnapshot();
  };

  return (
    <section className="tv-search-page tv-ai-discover-page" data-testid="ai-discover-view">
      <div className="tv-search-header-card">
        <form
          className="tv-ai-search-form"
          onSubmit={(e) => {
            e.preventDefault();
            void executePrompt(prompt);
          }}
        >
          <div className="tv-ai-textarea-wrap">
            <textarea
              className="tv-text-input tv-ai-search-textarea"
              data-testid="ai-search-input"
              rows={2}
              placeholder="输入想看的题材、系列、剧情片段或心情，例如：超级英雄电影 / 复仇者联盟前四部…"
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void executePrompt(prompt);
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
            disabled={thinking || loadingNextBatch || !prompt.trim()}
          >
            {thinking ? (
              <>
                <Loader2 size={15} className="tv-spin-icon" />
                <span>分析中…</span>
              </>
            ) : (
              <>
                <Sparkles size={15} />
                <span>AI 找片</span>
              </>
            )}
          </button>
        </form>

        <div className="tv-search-meta-bar">
          <div className="tv-search-suggestions-inline">
            <span className="tv-suggest-label">提示词</span>
            {AI_SEARCH_EXAMPLE_PROMPTS.map((sample, idx) => (
              <button
                key={idx}
                type="button"
                className="tv-mini-chip"
                data-testid={`ai-example-chip-${idx}`}
                onClick={() => void executePrompt(sample)}
              >
                {sample}
              </button>
            ))}
          </div>
        </div>
      </div>

      {errorMsg && (
        <div className="tv-ai-error-banner" data-testid="ai-search-error" role="alert">
          <span>{errorMsg}</span>
          {prompt.trim() && (
            <button
              type="button"
              className="tv-pill-btn is-subtle"
              onClick={() => void executePrompt(prompt)}
            >
              重试
            </button>
          )}
        </div>
      )}

      {candidates.length > 0 && (
        <>
          <div className="tv-ai-waterfall-toolbar" data-testid="ai-waterfall-toolbar">
            <div className="tv-ai-summary-line">
              <Sparkles size={15} className="tv-ai-sparkle-accent" />
              <span>{summary}</span>
              {usedModel && <span className="tv-ai-model-tag">{usedModel}</span>}
            </div>

            <div className="tv-ai-waterfall-actions">
              {noMoreNotice && (
                <span className="tv-ai-no-more-pill" data-testid="ai-no-more-badge">
                  没有更多了
                </span>
              )}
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
            </div>
          </div>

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
                {cand.reason && (
                  <p className="tv-ai-card-reason" title={cand.reason}>
                    {cand.reason}
                  </p>
                )}
              </div>
            ))}
          </div>
        </>
      )}

      {thinking && candidates.length === 0 && (
        <div className="tv-empty-state" data-testid="ai-thinking-state">
          <div className="tv-spinner" />
          <p>AI 正在为你生成推荐卡片瀑布流…</p>
        </div>
      )}

      {!thinking && candidates.length === 0 && !errorMsg && (
        <div className="tv-empty-state" data-testid="ai-idle-state">
          <p className="tv-empty-title">输入提示词或点击上方示例，生成影视卡片瀑布流</p>
          <p className="tv-empty-sub">点击任意作品卡片即可自动跳转搜索可播片源</p>
        </div>
      )}
    </section>
  );
};
