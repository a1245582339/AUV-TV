import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Bell, BellRing } from 'lucide-react';
import { inferCloudProviderFromHint } from '../engine/adapters/netdiskAdapter';
import {
  matchCrossSourcePlayLines,
  matchRelayLineIndex,
  mergeUniquePlayLines,
} from '../engine/spiderRouter';
import {
  probeDetailPlayLines,
  selectBestPlayLineIndex,
  type StreamProbeResult,
} from '../engine/streamProbe';
import { formatDurationClock } from '../player/DualCorePlayer';
import {
  getFollowRecordByTitle,
  markFollowUpdateRead,
  toggleFollowSeries,
} from '../storage/followStore';
import { hasCloudCredential } from '../storage/localStore';
import { formatPosterUrl } from '../transport/proxyClient';
import type {
  CloudProviderKey,
  TvBoxSite,
  VodDetail,
  VodPlayLine,
  WatchHistoryItem,
} from '../types/tvbox';
import { cleanSiteDisplayName } from '../utils/displayClean';
import { countRealEpisodesFromEpisodes, isBonusOrPreviewEpisodeName } from '../utils/mediaTitle';
import { PosterFallbackArtwork } from './PosterFallbackArtwork';

export interface PendingPlayAfterLogin {
  lineIndex: number;
  episodeIndex: number;
  resumeSec?: number;
}

export interface DetailSavedSelection {
  lineIndex: number;
  episodeIndex: number | null;
}

interface DetailModalViewProps {
  detail: VodDetail | null;
  loading: boolean;
  canUseNetdisk?: boolean;
  sites?: TvBoxSite[];
  historyRecord?: WatchHistoryItem;
  savedSelection?: DetailSavedSelection;
  onSelectedLineChange?: (lineIndex: number) => void;
  onDetailLinesMerged?: (nextDetail: VodDetail) => void;
  onPlayEpisode: (lineIndex: number, episodeIndex: number, resumeSec?: number) => void;
  onSearchOtherSites?: () => void;
  onOpenQrLogin: (provider: CloudProviderKey, pendingPlay?: PendingPlayAfterLogin) => void;
  onOpenAppDownloadGate?: (contextLabel?: string) => void;
  onBack: () => void;
}

const CHUNK_SIZE = 40;

function extractCleanBaseLineTitle(rawName: string): string {
  const parts = rawName.trim().split('·').map((s) => s.trim());
  const cleanedSite = cleanSiteDisplayName(parts[0] || rawName, { compact: true })
    .split('·')[0]
    .trim();
  const baseName = cleanedSite
    .replace(/(?:资源网|资源站|资源|影视|采集|点播|视频)$/g, '')
    .trim();
  return baseName || cleanedSite || parts[0] || rawName.trim();
}

export function formatCleanLineLabel(line: VodPlayLine, allLines: VodPlayLine[]): string {
  if (line.cloudProvider) {
    return line.name;
  }
  const cleanBase = extractCleanBaseLineTitle(line.name);
  const rawParts = line.name.split('·').map((s) => s.trim());

  const sameBaseLines = allLines.filter((other) => {
    if (other.cloudProvider) return false;
    return extractCleanBaseLineTitle(other.name) === cleanBase;
  });

  if (sameBaseLines.length > 1 && rawParts.length > 1) {
    const idx = sameBaseLines.indexOf(line);
    return idx > 0 ? `${cleanBase} ${idx + 1}` : cleanBase;
  }
  return cleanBase;
}

function resolveMatchingEpisodeForLine(
  line: VodPlayLine | undefined,
  historyRecord: WatchHistoryItem | undefined
): { epIdx: number; resumeSec: number } {
  if (!line || line.episodes.length === 0) {
    return { epIdx: 0, resumeSec: 0 };
  }
  if (!historyRecord) {
    return { epIdx: 0, resumeSec: 0 };
  }

  const resumeSec = Math.max(0, Math.floor(historyRecord.positionSec || 0));
  if (historyRecord.episodeName) {
    const exact = line.episodes.findIndex((e) => e.name.trim() === historyRecord.episodeName.trim());
    if (exact >= 0) return { epIdx: exact, resumeSec };
    const numMatch = historyRecord.episodeName.match(/(\d+)/);
    if (numMatch) {
      const targetNum = Number(numMatch[1]);
      const byNum = line.episodes.findIndex((e) => {
        const m = e.name.match(/(\d+)/);
        return m && Number(m[1]) === targetNum;
      });
      if (byNum >= 0) return { epIdx: byNum, resumeSec };
    }
  }

  if (historyRecord.episodeIndex >= 0 && historyRecord.episodeIndex < line.episodes.length) {
    return { epIdx: historyRecord.episodeIndex, resumeSec };
  }
  return { epIdx: 0, resumeSec: 0 };
}

export const DetailModalView: React.FC<DetailModalViewProps> = ({
  detail,
  loading,
  canUseNetdisk = true,
  sites,
  historyRecord,
  savedSelection,
  onSelectedLineChange,
  onDetailLinesMerged,
  onPlayEpisode,
  onSearchOtherSites,
  onOpenQrLogin,
  onOpenAppDownloadGate,
  onBack,
}) => {
  const [selectedLineIdx, setSelectedLineIdx] = useState(0);
  const [reversed, setReversed] = useState(false);
  const [chunkIdx, setChunkIdx] = useState(0);
  const [, setCredsRevision] = useState(0);
  const [isFollowed, setIsFollowed] = useState(false);
  const [probeMap, setProbeMap] = useState<Map<number, StreamProbeResult>>(new Map());
  const [detailPosterFailed, setDetailPosterFailed] = useState(false);

  const initializedDetailKeyRef = useRef<string>('');
  const userManuallyPickedLineRef = useRef<boolean>(false);
  const crossMatchKeyRef = useRef<string>('');

  useEffect(() => {
    setDetailPosterFailed(false);
  }, [detail?.vod_id, detail?.vod_pic]);

  useEffect(() => {
    const onCredsUpdated = () => setCredsRevision((v) => v + 1);
    window.addEventListener('tvbox-cloud-creds-updated', onCredsUpdated);
    return () => window.removeEventListener('tvbox-cloud-creds-updated', onCredsUpdated);
  }, []);

  const detailKey = detail ? `${detail.siteKey}::${detail.vod_id}` : '';

  // Sync followed state & clear unread update badge on opening the detail page
  useEffect(() => {
    if (!detail?.vod_name) {
      setIsFollowed(false);
      return;
    }
    const syncFollowState = () => {
      const rec = getFollowRecordByTitle(detail.vod_name);
      setIsFollowed(Boolean(rec));
      if (rec?.hasUnreadUpdate) {
        markFollowUpdateRead(detail.vod_name);
      }
    };
    syncFollowState();
    window.addEventListener('tvbox-follows-updated', syncFollowState);
    return () => window.removeEventListener('tvbox-follows-updated', syncFollowState);
  }, [detail?.vod_name]);

  useEffect(() => {
    if (loading || !detail || detail.playLines.length === 0 || !detailKey) {
      return;
    }

    if (initializedDetailKeyRef.current !== detailKey) {
      initializedDetailKeyRef.current = detailKey;
      setProbeMap(new Map());

      // 1. Restore exact line + episode chunk when returning from video player
      if (
        savedSelection &&
        savedSelection.lineIndex >= 0 &&
        savedSelection.lineIndex < detail.playLines.length
      ) {
        const restoredLine = detail.playLines[savedSelection.lineIndex];
        const restoredEpIdx =
          savedSelection.episodeIndex != null &&
          savedSelection.episodeIndex >= 0 &&
          savedSelection.episodeIndex < (restoredLine?.episodes.length || 0)
            ? savedSelection.episodeIndex
            : 0;
        userManuallyPickedLineRef.current = true;
        setSelectedLineIdx(savedSelection.lineIndex);
        setChunkIdx(Math.floor(restoredEpIdx / CHUNK_SIZE));
        return;
      }

      // 2. Otherwise align with existing watch history line + episode chunk if available
      if (historyRecord) {
        const histLineIdx = matchRelayLineIndex(
          detail.playLines,
          historyRecord.lineIndex,
          historyRecord.lineName
        );
        const safeHistLineIdx =
          histLineIdx >= 0 && histLineIdx < detail.playLines.length ? histLineIdx : 0;
        const matched = resolveMatchingEpisodeForLine(
          detail.playLines[safeHistLineIdx],
          historyRecord
        );
        userManuallyPickedLineRef.current = histLineIdx > 0;
        setSelectedLineIdx(safeHistLineIdx);
        setChunkIdx(Math.floor(matched.epIdx / CHUNK_SIZE));
        return;
      }

      userManuallyPickedLineRef.current = false;
      setChunkIdx(0);

      const firstLine = detail.playLines[0];
      const firstCloudProv =
        firstLine?.cloudProvider ||
        firstLine?.episodes[0]?.netdiskType ||
        inferCloudProviderFromHint(firstLine?.name, firstLine?.episodes[0]?.url);
      if (firstCloudProv) {
        const loggedInCloudIdx = detail.playLines.findIndex((ln) => {
          const prov =
            ln.cloudProvider ||
            ln.episodes[0]?.netdiskType ||
            inferCloudProviderFromHint(ln.name, ln.episodes[0]?.url);
          return Boolean(prov && hasCloudCredential(prov));
        });
        setSelectedLineIdx(loggedInCloudIdx >= 0 ? loggedInCloudIdx : 0);
      } else {
        setSelectedLineIdx(0);
      }
    }
  }, [detail, detailKey, historyRecord, loading, savedSelection]);

  // Discover cross-source play lines when current detail has few online lines so user gets multi-line speed comparison & backup failover
  useEffect(() => {
    if (
      loading ||
      !detail ||
      !sites ||
      sites.length === 0 ||
      !onDetailLinesMerged ||
      detail.vod_id.startsWith('ndshare::') ||
      detail.vod_id.startsWith('cloud_share_')
    ) {
      return;
    }
    const onlineLineCount = detail.playLines.filter((ln) => !ln.cloudProvider).length;
    if (onlineLineCount >= 4 || crossMatchKeyRef.current === detailKey) {
      return;
    }
    crossMatchKeyRef.current = detailKey;

    const controller = new AbortController();
    let latestDetail = detail;

    void matchCrossSourcePlayLines(
      detail.vod_name,
      sites,
      (incomingLines) => {
        if (controller.signal.aborted) return;
        const mergedLines = mergeUniquePlayLines(latestDetail.playLines, incomingLines);
        if (mergedLines.length > latestDetail.playLines.length) {
          latestDetail = {
            ...latestDetail,
            playLines: mergedLines,
          };
          onDetailLinesMerged(latestDetail);
        }
      },
      controller.signal,
      false
    );

    return () => {
      controller.abort();
    };
  }, [detail, detailKey, loading, onDetailLinesMerged, sites]);

  // Browser 128KB micro-probing on top 4 candidate play lines (2.5s budget, HTTPS direct first -> /api/proxy fallback)
  const playLinesSignature = useMemo(() => {
    if (!detail) return '';
    return detail.playLines
      .slice(0, 4)
      .map((ln) => `${ln.siteKey}:${ln.streamFingerprint || ln.episodes[0]?.url || ln.name}`)
      .join('|');
  }, [detail]);

  useEffect(() => {
    if (loading || !detail || detail.playLines.length === 0 || !playLinesSignature) {
      return;
    }
    const hasHttpOnlineLine = detail.playLines
      .slice(0, 4)
      .some((ln) => !ln.cloudProvider && /^https?:\/\//i.test(ln.episodes[0]?.url || ''));
    if (!hasHttpOnlineLine) {
      return;
    }

    const controller = new AbortController();
    const preferredEpIdx = historyRecord?.episodeIndex ?? 0;

    void probeDetailPlayLines(detail.playLines, {
      preferredEpisodeIndex: preferredEpIdx,
      maxLines: 4,
      timeoutMs: 2500,
      signal: controller.signal,
      onLineUpdate: (lineIndex, res) => {
        setProbeMap((prev) => {
          const next = new Map(prev);
          next.set(lineIndex, res);
          if (!userManuallyPickedLineRef.current && res.state !== 'probing') {
            const bestIdx = selectBestPlayLineIndex(detail.playLines, next, 0);
            setSelectedLineIdx(bestIdx);
          }
          return next;
        });
      },
    });

    return () => {
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detailKey, loading, playLinesSignature]);

  const safeLineIdx =
    detail && selectedLineIdx < detail.playLines.length ? selectedLineIdx : 0;
  const activeLine = detail?.playLines[safeLineIdx];
  const activeCloudProvider =
    activeLine?.cloudProvider ||
    activeLine?.episodes[0]?.netdiskType ||
    inferCloudProviderFromHint(activeLine?.name, activeLine?.episodes[0]?.url);

  const realEpStats = useMemo(
    () => countRealEpisodesFromEpisodes(activeLine?.episodes || []),
    [activeLine]
  );

  const episodeChunks = useMemo(() => {
    const eps = activeLine?.episodes || [];
    const total = eps.length;
    if (total === 0) return [];
    const list: Array<{
      label: string;
      items: Array<{
        name: string;
        subLabel?: string;
        is4K?: boolean;
        isBonus?: boolean;
        originalIndex: number;
      }>;
    }> = [];
    for (let start = 0; start < total; start += CHUNK_SIZE) {
      const end = Math.min(total, start + CHUNK_SIZE);
      const slice = eps.slice(start, end).map((ep, offset) => ({
        name: ep.name,
        subLabel: ep.subLabel,
        is4K: ep.is4K,
        isBonus: isBonusOrPreviewEpisodeName(ep.name),
        originalIndex: start + offset,
      }));
      list.push({
        label: `${start + 1}-${end}`,
        items: reversed ? [...slice].reverse() : slice,
      });
    }
    return list;
  }, [activeLine, reversed]);

  const activeChunk = episodeChunks[Math.min(chunkIdx, Math.max(0, episodeChunks.length - 1))];

  if (loading || !detail) {
    return (
      <section className="tv-detail-page" data-testid="detail-view">
        <div className="tv-detail-container">
          <div className="tv-detail-nav-row">
            <button
              type="button"
              className="tv-pill-btn is-ghost"
              data-testid="detail-back-btn"
              onClick={onBack}
            >
              ← 返回
            </button>
          </div>
          <div className="tv-loading-stage">
            <div className="tv-spinner" />
            <span>加载中…</span>
          </div>
        </div>
      </section>
    );
  }

  const posterSrc = detail.vod_pic ? formatPosterUrl(detail.vod_pic) : '';
  const activeLineProbe = probeMap.get(safeLineIdx);
  const allProbedDead =
    detail.playLines.length > 0 &&
    detail.playLines.every((ln, idx) => !ln.cloudProvider && probeMap.get(idx)?.state === 'dead');
  const canPlay =
    detail.playLines.length > 0 &&
    (activeLine?.episodes.length || 0) > 0 &&
    !allProbedDead &&
    activeLineProbe?.state !== 'dead';
  const cleanSiteLabel = cleanSiteDisplayName(detail.siteName, { compact: true });

  const matchedResume = resolveMatchingEpisodeForLine(activeLine, historyRecord);
  const hasMatchedHistory = Boolean(
    historyRecord && activeLine && matchedResume.epIdx < activeLine.episodes.length
  );
  const savedEpForActiveLine =
    savedSelection &&
    savedSelection.lineIndex === safeLineIdx &&
    savedSelection.episodeIndex != null &&
    savedSelection.episodeIndex >= 0 &&
    savedSelection.episodeIndex < (activeLine?.episodes.length || 0)
      ? savedSelection.episodeIndex
      : null;
  const highlightedEpIdx =
    savedEpForActiveLine !== null
      ? savedEpForActiveLine
      : hasMatchedHistory
        ? matchedResume.epIdx
        : -1;

  const primaryEpIdx =
    savedEpForActiveLine !== null
      ? savedEpForActiveLine
      : hasMatchedHistory
        ? matchedResume.epIdx
        : 0;
  const primaryUsesHistory = Boolean(
    hasMatchedHistory && historyRecord && matchedResume.epIdx === primaryEpIdx
  );

  const handlePrimaryPlay = () => {
    if (!canPlay) return;
    const targetEpIdx = primaryEpIdx;
    const targetResumeSec = primaryUsesHistory ? matchedResume.resumeSec : 0;

    if (activeCloudProvider && !canUseNetdisk && onOpenAppDownloadGate) {
      onOpenAppDownloadGate(detail.vod_name);
      return;
    }
    if (activeCloudProvider && !hasCloudCredential(activeCloudProvider)) {
      onOpenQrLogin(activeCloudProvider, {
        lineIndex: safeLineIdx,
        episodeIndex: targetEpIdx,
        resumeSec: targetResumeSec,
      });
      return;
    }
    onPlayEpisode(safeLineIdx, targetEpIdx, targetResumeSec);
  };

  const handleToggleFollow = () => {
    const res = toggleFollowSeries(detail);
    setIsFollowed(res.followed);
  };

  const handleSelectLine = (idx: number) => {
    const probe = probeMap.get(idx);
    if (probe?.state === 'dead') {
      return;
    }
    userManuallyPickedLineRef.current = true;
    setSelectedLineIdx(idx);
    const preservedEp =
      savedSelection && savedSelection.lineIndex === idx && savedSelection.episodeIndex != null
        ? savedSelection.episodeIndex
        : 0;
    setChunkIdx(Math.floor(preservedEp / CHUNK_SIZE));
    onSelectedLineChange?.(idx);
  };

  const handleClickEpisode = (epOriginalIdx: number) => {
    const ep = activeLine?.episodes[epOriginalIdx];
    const cloudProv =
      activeCloudProvider ||
      ep?.netdiskType ||
      inferCloudProviderFromHint(activeLine?.name, ep?.url);
    if (cloudProv && !canUseNetdisk && onOpenAppDownloadGate) {
      onOpenAppDownloadGate(detail.vod_name);
      return;
    }
    if (cloudProv && !hasCloudCredential(cloudProv)) {
      onOpenQrLogin(cloudProv, {
        lineIndex: safeLineIdx,
        episodeIndex: epOriginalIdx,
        resumeSec: 0,
      });
      return;
    }
    onPlayEpisode(safeLineIdx, epOriginalIdx, 0);
  };

  const metaTags = Array.from(
    new Set(
      [detail.vod_year, detail.vod_area, detail.type_name, detail.vod_remarks]
        .map((x) => (x || '').trim())
        .filter(Boolean)
    )
  );

  return (
    <section className="tv-detail-page" data-testid="detail-view">
      <div className="tv-detail-container">
        <div className="tv-detail-nav-row">
          <button
            type="button"
            className="tv-pill-btn is-ghost"
            data-testid="detail-back-btn"
            onClick={onBack}
          >
            ← 返回
          </button>
        </div>

        <div className="tv-detail-hero">
          <div className="tv-detail-poster">
            {posterSrc && !detailPosterFailed ? (
              <img
                src={posterSrc}
                alt={detail.vod_name}
                referrerPolicy="no-referrer"
                onError={() => setDetailPosterFailed(true)}
              />
            ) : (
              <PosterFallbackArtwork
                siteKey={detail.siteKey}
                siteName={detail.siteName}
                vodId={detail.vod_id}
                vodName={detail.vod_name}
                vodRemarks={detail.vod_remarks}
                extraHints={detail.playLines.map((l) => l.name)}
              />
            )}
          </div>

          <div className="tv-detail-meta">
            <div className="tv-detail-title-row">
              <h1 className="tv-detail-title" data-testid="detail-title">
                {detail.vod_name}
              </h1>
              {cleanSiteLabel && (
                <span className="tv-detail-site-pill" data-testid="detail-site-badge">
                  {cleanSiteLabel}
                </span>
              )}
              {detail.vod_score && <span className="tv-score-pill">★ {detail.vod_score}</span>}
            </div>

            {metaTags.length > 0 && (
              <div className="tv-meta-tags">
                {metaTags.map((tag) => (
                  <span key={tag} className="tv-meta-chip">
                    {tag}
                  </span>
                ))}
              </div>
            )}

            {detail.vod_director && (
              <div className="tv-meta-line">导演：{detail.vod_director}</div>
            )}
            {detail.vod_actor && <div className="tv-meta-line">主演：{detail.vod_actor}</div>}

            {detail.vod_content && <p className="tv-detail-desc">{detail.vod_content}</p>}

            <div className="tv-detail-actions">
              <button
                type="button"
                className="tv-pill-btn is-primary tv-hero-play-btn"
                data-testid="detail-play-btn"
                disabled={!canPlay}
                onClick={handlePrimaryPlay}
              >
                {primaryUsesHistory && historyRecord
                  ? `▶ 继续播放 ${activeLine?.episodes[primaryEpIdx]?.name || historyRecord.episodeName} · ${formatDurationClock(matchedResume.resumeSec)}`
                  : savedEpForActiveLine !== null && canPlay
                    ? `▶ 立即播放 ${activeLine?.episodes[savedEpForActiveLine]?.name || ''}`.trim()
                    : canPlay
                      ? '▶ 立即播放'
                      : allProbedDead
                        ? '当前线路不可用'
                        : '暂无片源'}
              </button>

              <button
                type="button"
                className={`tv-pill-btn tv-follow-btn ${isFollowed ? 'is-active' : ''}`}
                data-testid="detail-follow-btn"
                aria-pressed={isFollowed}
                onClick={handleToggleFollow}
              >
                {isFollowed && <span className="tv-follow-dot" aria-hidden="true" />}
                <span className="tv-follow-icon" aria-hidden="true">
                  {isFollowed ? <BellRing size={15} /> : <Bell size={15} />}
                </span>
                <span>{isFollowed ? '已追更' : '追更'}</span>
              </button>

              {onSearchOtherSites && (
                <button
                  type="button"
                  className="tv-pill-btn"
                  data-testid="detail-search-other-btn"
                  onClick={onSearchOtherSites}
                >
                  搜索其他源
                </button>
              )}
            </div>
          </div>
        </div>

        <div className="tv-source-panel">
          <div className="tv-panel-bar">
            <div className="tv-panel-bar-left">
              <span className="tv-panel-title">播放源</span>
              {probeMap.size > 0 && (
                <span className="tv-probe-hint-meta">已按实测带宽自动优选最快活源</span>
              )}
            </div>
          </div>

          {detail.playLines.length > 0 ? (
            <div className="tv-source-tabs" data-testid="detail-play-lines">
              {detail.playLines.map((line, idx) => {
                const cloudProv =
                  line.cloudProvider ||
                  line.episodes[0]?.netdiskType ||
                  inferCloudProviderFromHint(line.name, line.episodes[0]?.url);
                const cleanLabel = formatCleanLineLabel(line, detail.playLines);
                const probe = probeMap.get(idx);
                const isDead = probe?.state === 'dead';
                const isFastAlive = probe?.state === 'alive' && probe.alive;
                const isProbing = probe?.state === 'probing';

                return (
                  <button
                    key={`${line.streamFingerprint || line.name}-${idx}`}
                    type="button"
                    data-testid={`detail-line-pill-${idx}`}
                    data-cloud-provider={cloudProv || ''}
                    data-probe-state={probe?.state || 'idle'}
                    disabled={isDead}
                    className={`tv-source-tab ${idx === safeLineIdx ? 'is-active' : ''} ${
                      isDead ? 'is-dead-line' : ''
                    }`}
                    onClick={() => handleSelectLine(idx)}
                  >
                    <span>{cleanLabel}</span>
                    {probe && probe.speedLabel && (
                      <span
                        className={`tv-line-speed-badge ${
                          isDead ? 'is-dead' : isFastAlive ? 'is-alive' : isProbing ? 'is-probing' : ''
                        }`}
                        data-testid={`detail-line-speed-${idx}`}
                      >
                        {probe.speedLabel}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ) : detail.vod_id.startsWith('ndshare::') ? (
            <div className="tv-empty-inline tv-empty-share-notice" data-testid="detail-share-empty">
              <span>该网盘分享链接可能已失效或不含可播放视频文件，请返回选择其他资源</span>
              <button type="button" className="tv-pill-btn is-primary is-subtle" onClick={onBack}>
                ← 返回资源列表
              </button>
            </div>
          ) : (
            <div className="tv-empty-inline">未找到可用播放源</div>
          )}

          {activeLine && activeLine.episodes.length > 0 && (
            <>
              <div className="tv-episode-toolbar">
                <div className="tv-episode-toolbar-left">
                  <span className="tv-panel-title">选集</span>
                  <span className="tv-ep-count-meta">
                    {realEpStats.realCount > 0 && realEpStats.realCount < activeLine.episodes.length
                      ? `正片 ${realEpStats.realCount} 集（共 ${activeLine.episodes.length} 条）`
                      : `共 ${activeLine.episodes.length} 集`}
                  </span>
                  {episodeChunks.length > 1 && (
                    <div className="tv-chunk-pills">
                      {episodeChunks.map((ch, idx) => (
                        <button
                          key={ch.label}
                          type="button"
                          className={`tv-chunk-pill ${idx === chunkIdx ? 'is-active' : ''}`}
                          onClick={() => setChunkIdx(idx)}
                        >
                          {ch.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {activeLine.episodes.length > 1 && (
                  <button
                    type="button"
                    className="tv-text-action-btn"
                    onClick={() => setReversed(!reversed)}
                  >
                    {reversed ? '倒序 ↓' : '正序 ↑'}
                  </button>
                )}
              </div>

              <div className="tv-episodes-grid" data-testid="detail-episodes-grid">
                {(activeChunk?.items || []).map((ep) => {
                  const isWatchedEp = highlightedEpIdx === ep.originalIndex;
                  return (
                    <button
                      key={`${ep.originalIndex}-${ep.name}`}
                      type="button"
                      data-testid={`episode-btn-${ep.originalIndex}`}
                      className={`tv-ep-chip ${isWatchedEp ? 'is-active' : ''} ${
                        ep.subLabel ? 'has-sub' : ''
                      } ${ep.isBonus ? 'is-bonus-ep' : ''}`}
                      onClick={() => handleClickEpisode(ep.originalIndex)}
                    >
                      <span className="tv-ep-main-text">{ep.name}</span>
                      {ep.subLabel && <small className="tv-ep-sub-tag">{ep.subLabel}</small>}
                    </button>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </div>
    </section>
  );
};
