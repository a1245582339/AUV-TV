import React, { useEffect, useMemo, useRef, useState } from 'react';
import { formatDurationClock } from '../player/DualCorePlayer';
import { hasCloudCredential } from '../storage/localStore';
import { formatPosterUrl } from '../transport/proxyClient';
import type { CloudProviderKey, VodDetail, VodPlayLine, WatchHistoryItem } from '../types/tvbox';
import { cleanSiteDisplayName } from '../utils/displayClean';

export interface PendingPlayAfterLogin {
  lineIndex: number;
  episodeIndex: number;
  resumeSec?: number;
}

interface DetailModalViewProps {
  detail: VodDetail | null;
  loading: boolean;
  favorited: boolean;
  canUseNetdisk?: boolean;
  historyRecord?: WatchHistoryItem;
  onPlayEpisode: (lineIndex: number, episodeIndex: number, resumeSec?: number) => void;
  onSearchOtherSites?: () => void;
  onToggleFavorite: () => void;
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

export const DetailModalView: React.FC<DetailModalViewProps> = ({
  detail,
  loading,
  favorited,
  canUseNetdisk = true,
  historyRecord,
  onPlayEpisode,
  onSearchOtherSites,
  onToggleFavorite,
  onOpenQrLogin,
  onOpenAppDownloadGate,
  onBack,
}) => {
  const [selectedLineIdx, setSelectedLineIdx] = useState(0);
  const [reversed, setReversed] = useState(false);
  const [chunkIdx, setChunkIdx] = useState(0);
  const [, setCredsRevision] = useState(0);

  const initializedDetailKeyRef = useRef<string>('');

  useEffect(() => {
    const onCredsUpdated = () => setCredsRevision((v) => v + 1);
    window.addEventListener('tvbox-cloud-creds-updated', onCredsUpdated);
    return () => window.removeEventListener('tvbox-cloud-creds-updated', onCredsUpdated);
  }, []);

  const detailKey = detail ? `${detail.siteKey}::${detail.vod_id}` : '';

  useEffect(() => {
    if (loading || !detail || detail.playLines.length === 0 || !detailKey) {
      return;
    }

    if (initializedDetailKeyRef.current !== detailKey) {
      initializedDetailKeyRef.current = detailKey;
      setChunkIdx(0);

      const firstLine = detail.playLines[0];
      if (firstLine?.cloudProvider) {
        const loggedInCloudIdx = detail.playLines.findIndex(
          (ln) => ln.cloudProvider && hasCloudCredential(ln.cloudProvider)
        );
        setSelectedLineIdx(loggedInCloudIdx >= 0 ? loggedInCloudIdx : 0);
      } else {
        setSelectedLineIdx(0);
      }
    }
  }, [detail, detailKey, loading]);

  const safeLineIdx =
    detail && selectedLineIdx < detail.playLines.length ? selectedLineIdx : 0;
  const activeLine = detail?.playLines[safeLineIdx];
  const activeCloudProvider = activeLine?.cloudProvider;

  const episodeChunks = useMemo(() => {
    const eps = activeLine?.episodes || [];
    const total = eps.length;
    if (total === 0) return [];
    const list: Array<{
      label: string;
      items: Array<{ name: string; subLabel?: string; is4K?: boolean; originalIndex: number }>;
    }> = [];
    for (let start = 0; start < total; start += CHUNK_SIZE) {
      const end = Math.min(total, start + CHUNK_SIZE);
      const slice = eps.slice(start, end).map((ep, offset) => ({
        name: ep.name,
        subLabel: ep.subLabel,
        is4K: ep.is4K,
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
  const canPlay = detail.playLines.length > 0 && (activeLine?.episodes.length || 0) > 0;
  const cleanSiteLabel = cleanSiteDisplayName(detail.siteName, { compact: true });

  const handlePrimaryPlay = () => {
    if (!canPlay) return;
    const targetEpIdx =
      historyRecord &&
      historyRecord.lineIndex === safeLineIdx &&
      historyRecord.episodeIndex < (activeLine?.episodes.length || 0)
        ? historyRecord.episodeIndex
        : 0;
    const targetResumeSec =
      historyRecord && historyRecord.lineIndex === safeLineIdx ? historyRecord.positionSec : 0;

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

  const handleSelectLine = (idx: number) => {
    setSelectedLineIdx(idx);
    setChunkIdx(0);
  };

  const handleClickEpisode = (epOriginalIdx: number) => {
    const ep = activeLine?.episodes[epOriginalIdx];
    const cloudProv = activeCloudProvider || ep?.netdiskType;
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
            {posterSrc ? (
              <img src={posterSrc} alt={detail.vod_name} referrerPolicy="no-referrer" />
            ) : (
              <div className="tv-poster-placeholder">
                <span>{detail.vod_name.slice(0, 2)}</span>
              </div>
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
                {historyRecord && historyRecord.lineIndex === safeLineIdx
                  ? `▶ 继续播放 ${historyRecord.episodeName} · ${formatDurationClock(historyRecord.positionSec)}`
                  : canPlay
                    ? '▶ 立即播放'
                    : '暂无片源'}
              </button>

              <button
                type="button"
                className={`tv-pill-btn ${favorited ? 'is-active' : ''}`}
                data-testid="detail-fav-btn"
                onClick={onToggleFavorite}
              >
                {favorited ? '♥ 已收藏' : '♡ 收藏'}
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
            </div>
          </div>

          {detail.playLines.length > 0 ? (
            <div className="tv-source-tabs" data-testid="detail-play-lines">
              {detail.playLines.map((line, idx) => {
                const cloudProv = line.cloudProvider;
                const cleanLabel = formatCleanLineLabel(line, detail.playLines);
                return (
                  <button
                    key={`${line.streamFingerprint || line.name}-${idx}`}
                    type="button"
                    data-testid={`detail-line-pill-${idx}`}
                    data-cloud-provider={cloudProv || ''}
                    className={`tv-source-tab ${idx === safeLineIdx ? 'is-active' : ''}`}
                    onClick={() => handleSelectLine(idx)}
                  >
                    <span>{cleanLabel}</span>
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="tv-empty-inline">未找到可用播放源</div>
          )}

          {activeLine && activeLine.episodes.length > 0 && (
            <>
              <div className="tv-episode-toolbar">
                <div className="tv-episode-toolbar-left">
                  <span className="tv-panel-title">选集</span>
                  <span className="tv-ep-count-meta">共 {activeLine.episodes.length} 集</span>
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
                  const isWatchedEp =
                    historyRecord &&
                    historyRecord.lineIndex === safeLineIdx &&
                    historyRecord.episodeIndex === ep.originalIndex;
                  return (
                    <button
                      key={`${ep.originalIndex}-${ep.name}`}
                      type="button"
                      data-testid={`episode-btn-${ep.originalIndex}`}
                      className={`tv-ep-chip ${isWatchedEp ? 'is-active' : ''} ${ep.subLabel ? 'has-sub' : ''}`}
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
