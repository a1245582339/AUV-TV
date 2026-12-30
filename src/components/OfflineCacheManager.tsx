import React, { useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  ExternalLink,
  Film,
  FolderOpen,
  HardDrive,
  MessageSquareText,
  Pause,
  Play,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import {
  buildOfflineCoverUrl,
  buildOfflineSeriesKey,
  desktopOfflineCacheManager,
  formatOfflineBytes,
  formatOfflineSpeed,
  getOfflineEntryProgress,
  groupOfflineEntriesBySeries,
  isOfflineEntryActive,
  type OfflineCacheEntry,
  type OfflineCacheSnapshot,
} from '../engine/desktopOfflineCache';
import type { VodDetail } from '../types/tvbox';

export function useDesktopOfflineCache(): OfflineCacheSnapshot {
  const [snapshot, setSnapshot] = useState<OfflineCacheSnapshot>(() =>
    desktopOfflineCacheManager.getSnapshot()
  );

  useEffect(() => {
    return desktopOfflineCacheManager.subscribe(setSnapshot);
  }, []);

  return snapshot;
}

interface OfflineCachePickerModalProps {
  detail: VodDetail;
  lineIndex: number;
  currentEpisodeIndex: number;
  onClose: () => void;
  onOpenCacheManager?: () => void;
}

/**
 * Bilibili-style Episode Cache Picker modal rendered inside DualCorePlayer on Desktop.
 */
export const OfflineCachePickerModal: React.FC<OfflineCachePickerModalProps> = ({
  detail,
  lineIndex,
  currentEpisodeIndex,
  onClose,
  onOpenCacheManager,
}) => {
  const { entries, stats } = useDesktopOfflineCache();
  const line = detail.playLines[lineIndex];
  const episodes = line?.episodes || [];
  const seriesKey = useMemo(
    () => buildOfflineSeriesKey(detail.vod_name, detail.siteKey, detail.vod_id),
    [detail.vod_name, detail.siteKey, detail.vod_id]
  );

  const existingByUrl = useMemo(() => {
    const map = new Map<string, OfflineCacheEntry>();
    for (const e of entries) {
      if (e.seriesKey === seriesKey && (!line || e.lineName === line.name)) {
        map.set(e.episodeUrl, e);
      }
    }
    return map;
  }, [entries, seriesKey, line]);

  const activeQueueCount = useMemo(() => entries.filter(isOfflineEntryActive).length, [entries]);

  const [includeDanmaku, setIncludeDanmaku] = useState(true);
  const [selectedSet, setSelectedSet] = useState<Set<number>>(() => new Set());
  const [submitting, setSubmitting] = useState(false);

  // Pre-select current episode if selectable
  useEffect(() => {
    const cur = episodes[currentEpisodeIndex];
    if (!cur?.url) return;
    const prev = existingByUrl.get(cur.url);
    if (!prev || prev.status === 'PAUSED' || prev.status === 'FAILED') {
      setSelectedSet(new Set([currentEpisodeIndex]));
    }
  }, [detail.vod_id, lineIndex, currentEpisodeIndex]); // eslint-disable-line react-hooks/exhaustive-deps

  const selectableIndices = useMemo(() => {
    const list: number[] = [];
    episodes.forEach((ep, idx) => {
      if (!ep?.url) return;
      const prev = existingByUrl.get(ep.url);
      if (!prev || prev.status === 'PAUSED' || prev.status === 'FAILED') {
        list.push(idx);
      }
    });
    return list;
  }, [episodes, existingByUrl]);

  const pickedIndices = useMemo(
    () => selectableIndices.filter((idx) => selectedSet.has(idx)),
    [selectableIndices, selectedSet]
  );
  const allPicked =
    selectableIndices.length > 0 && pickedIndices.length === selectableIndices.length;

  const toggleIndex = (idx: number) => {
    setSelectedSet((prev) => {
      const next = new Set(prev);
      if (next.has(idx)) next.delete(idx);
      else next.add(idx);
      return next;
    });
  };

  const handleToggleAll = () => {
    if (allPicked) {
      setSelectedSet(new Set());
    } else {
      setSelectedSet(new Set(selectableIndices));
    }
  };

  const handleStartCache = async () => {
    if (pickedIndices.length === 0 || submitting) return;
    setSubmitting(true);
    try {
      await desktopOfflineCacheManager.enqueueEpisodes({
        detail,
        lineIndex,
        episodeIndices: pickedIndices,
        includeDanmaku,
      });
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="tv-cache-picker-backdrop"
      data-testid="offline-cache-picker-modal"
      onClick={onClose}
    >
      <div
        className="tv-cache-picker-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="选择要缓存的剧集"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="tv-cache-picker-header">
          <div className="tv-cache-picker-title-block">
            <h3>选择要缓存的剧集</h3>
            <p>
              {line?.name || '当前线路'} · 磁盘可用{' '}
              {stats.deviceAvailableBytes > 0
                ? formatOfflineBytes(stats.deviceAvailableBytes)
                : '充足'}
            </p>
          </div>
          <div className="tv-cache-picker-header-actions">
            {onOpenCacheManager && (
              <button
                type="button"
                className="tv-pill-btn is-subtle"
                data-testid="cache-picker-open-manager-btn"
                onClick={() => {
                  onClose();
                  onOpenCacheManager();
                }}
              >
                <Download size={14} />
                <span>{activeQueueCount > 0 ? `缓存管理 (${activeQueueCount})` : '缓存管理'}</span>
              </button>
            )}
            <button
              type="button"
              className="tv-pill-btn is-ghost tv-icon-only-btn"
              onClick={onClose}
              aria-label="关闭"
            >
              <X size={17} />
            </button>
          </div>
        </div>

        <label className="tv-cache-picker-danmaku-row">
          <span className="tv-cache-picker-danmaku-info">
            <MessageSquareText size={16} />
            <span>
              <strong>同时缓存弹幕</strong>
              <small>无网离线播放时也可开启弹幕观看</small>
            </span>
          </span>
          <input
            type="checkbox"
            checked={includeDanmaku}
            onChange={(e) => setIncludeDanmaku(e.target.checked)}
            data-testid="cache-picker-danmaku-toggle"
          />
        </label>

        <div className="tv-cache-picker-list" data-testid="cache-picker-episode-list">
          {episodes.map((ep, idx) => {
            const existing = existingByUrl.get(ep.url);
            const status = existing?.status;
            const isCompleted = status === 'COMPLETED';
            const isActive = existing ? isOfflineEntryActive(existing) : false;
            const canSelect = !isCompleted && !isActive && Boolean(ep.url);
            const checked = canSelect && selectedSet.has(idx);
            const pct = existing ? Math.round(getOfflineEntryProgress(existing) * 100) : 0;

            return (
              <button
                key={`${ep.name}-${idx}`}
                type="button"
                disabled={!canSelect}
                data-testid={`cache-picker-ep-${idx}`}
                className={`tv-cache-picker-ep ${checked ? 'is-selected' : ''} ${isCompleted ? 'is-completed' : ''} ${isActive ? 'is-active' : ''}`}
                onClick={() => canSelect && toggleIndex(idx)}
              >
                <span className="tv-cache-picker-ep-left">
                  {isCompleted ? (
                    <CheckCircle2 size={16} className="is-success" />
                  ) : isActive ? (
                    <Download size={16} className="is-cyan" />
                  ) : (
                    <span className={`tv-cache-checkbox ${checked ? 'is-checked' : ''}`}>
                      {checked && <Check size={12} />}
                    </span>
                  )}
                  <span className="tv-cache-picker-ep-name">{ep.name}</span>
                  {idx === currentEpisodeIndex && (
                    <span className="tv-cache-current-tag">当前</span>
                  )}
                </span>
                <span className="tv-cache-picker-ep-status">
                  {status === 'COMPLETED' && <em className="is-success">已缓存</em>}
                  {status === 'DOWNLOADING' && <em className="is-cyan">{pct}%</em>}
                  {status === 'RESOLVING' && <em className="is-cyan">解析中</em>}
                  {status === 'QUEUED' && <em className="is-cyan">排队中</em>}
                  {status === 'PAUSED' && <em className="is-warn">已暂停 · 点选继续</em>}
                  {status === 'FAILED' && <em className="is-danger">失败 · 点选重试</em>}
                </span>
              </button>
            );
          })}
        </div>

        <div className="tv-cache-picker-footer">
          <button
            type="button"
            className="tv-pill-btn is-subtle"
            data-testid="cache-picker-select-all-btn"
            disabled={selectableIndices.length === 0}
            onClick={handleToggleAll}
          >
            {allPicked ? '取消全选' : '全选未缓存'}
          </button>
          <button
            type="button"
            className="tv-pill-btn is-primary tv-cache-picker-cta"
            data-testid="cache-picker-submit-btn"
            disabled={pickedIndices.length === 0 || submitting}
            onClick={() => void handleStartCache()}
          >
            <Download size={15} />
            <span>
              {pickedIndices.length > 0
                ? `开始缓存 (${pickedIndices.length} 集)`
                : '请选择要缓存的剧集'}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};

interface OfflineCacheManagerSectionProps {
  onPlayOfflineEpisode: (entry: OfflineCacheEntry) => void;
  onOpenSeriesDetail?: (entry: OfflineCacheEntry) => void;
  embedded?: boolean;
}

/**
 * Full Desktop Offline Cache Manager embedded inside Settings (CloudSettingsView).
 * Supports offline viewing, encrypted local covers, sequential download queue controls,
 * and single/series/batch deletion with reclaimed space confirmation.
 */
export const OfflineCacheManagerSection: React.FC<OfflineCacheManagerSectionProps> = ({
  onPlayOfflineEpisode,
  onOpenSeriesDetail,
  embedded = false,
}) => {
  const { entries, stats } = useDesktopOfflineCache();
  const [editMode, setEditMode] = useState(false);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [expandedSeries, setExpandedSeries] = useState<Record<string, boolean>>({});
  const [confirmDeleteIds, setConfirmDeleteIds] = useState<string[] | null>(null);

  const activeQueue = useMemo(
    () =>
      entries
        .filter((e) => e.status !== 'COMPLETED')
        .sort((a, b) => a.createdAtMs - b.createdAtMs),
    [entries]
  );

  const completedGroups = useMemo(
    () => groupOfflineEntriesBySeries(entries).filter((g) => g.completedEpisodes.length > 0),
    [entries]
  );

  const validSelectedIds = useMemo(() => {
    const allIds = new Set(entries.map((e) => e.entryId));
    return Array.from(selectedIds).filter((id) => allIds.has(id));
  }, [entries, selectedIds]);

  const selectedBytes = useMemo(() => {
    const sel = new Set(validSelectedIds);
    return entries
      .filter((e) => sel.has(e.entryId))
      .reduce(
        (sum, e) => sum + Math.max(e.downloadedBytes, e.status === 'COMPLETED' ? e.totalBytes : 0),
        0
      );
  }, [entries, validSelectedIds]);

  const confirmReclaimBytes = useMemo(() => {
    if (!confirmDeleteIds) return 0;
    const sel = new Set(confirmDeleteIds);
    return entries
      .filter((e) => sel.has(e.entryId))
      .reduce(
        (sum, e) => sum + Math.max(e.downloadedBytes, e.status === 'COMPLETED' ? e.totalBytes : 0),
        0
      );
  }, [entries, confirmDeleteIds]);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const hasRunning = activeQueue.some(isOfflineEntryActive);

  return (
    <div
      className={
        embedded
          ? 'tv-offline-cache-embedded'
          : 'tv-settings-card tv-settings-section-gap tv-offline-cache-card'
      }
      data-testid="settings-offline-cache-card"
    >
      <div className="tv-offline-cache-head">
        <div>
          {embedded ? (
            <h3 className="tv-settings-subhead">离线缓存管理</h3>
          ) : (
            <h2>离线缓存管理</h2>
          )}
          <p className="tv-offline-cache-storage-hint">
            <HardDrive size={14} aria-hidden="true" />
            <span>
              已缓存占用 <strong>{formatOfflineBytes(stats.vaultUsedBytes)}</strong>
              {stats.deviceAvailableBytes > 0
                ? ` · 磁盘可用 ${formatOfflineBytes(stats.deviceAvailableBytes)}`
                : ''}
              {' · 加密分片仅本应用可播'}
            </span>
          </p>
        </div>
        <div className="tv-row-btns">
          {activeQueue.length > 0 && (
            <button
              type="button"
              className="tv-pill-btn is-subtle"
              data-testid="offline-cache-toggle-all-btn"
              onClick={() =>
                void (hasRunning
                  ? desktopOfflineCacheManager.pauseAll()
                  : desktopOfflineCacheManager.resumeAll())
              }
            >
              {hasRunning ? <Pause size={13} /> : <Play size={13} />}
              <span>{hasRunning ? '全部暂停' : '全部继续'}</span>
            </button>
          )}
          {entries.length > 0 && (
            <button
              type="button"
              className={`tv-pill-btn is-subtle ${editMode ? 'is-active' : ''}`}
              data-testid="offline-cache-edit-btn"
              onClick={() => {
                setEditMode((v) => !v);
                setSelectedIds(new Set());
              }}
            >
              {editMode ? '完成' : '批量管理'}
            </button>
          )}
        </div>
      </div>

      {entries.length === 0 ? (
        <div className="tv-offline-cache-empty" data-testid="offline-cache-empty">
          <FolderOpen size={28} aria-hidden="true" />
          <strong>还没有离线缓存视频</strong>
          <span>在播放器中点击「缓存」按钮选择剧集即可加密保存到本机，断网也能直接看。</span>
        </div>
      ) : (
        <div className="tv-offline-cache-body">
          {activeQueue.length > 0 && (
            <div className="tv-offline-cache-section" data-testid="offline-cache-queue-section">
              <div className="tv-offline-cache-subhead">正在缓存 ({activeQueue.length})</div>
              <div className="tv-offline-queue-list">
                {activeQueue.map((item) => {
                  const pct = Math.round(getOfflineEntryProgress(item) * 100);
                  const speed = formatOfflineSpeed(item.speedBps);
                  const isAct = isOfflineEntryActive(item);
                  const isSel = selectedIds.has(item.entryId);
                  return (
                    <div
                      key={item.entryId}
                      className={`tv-offline-queue-row ${editMode && isSel ? 'is-selected' : ''}`}
                      data-testid={`offline-queue-item-${item.entryId}`}
                      onClick={() => editMode && toggleSelect(item.entryId)}
                    >
                      {editMode && (
                        <span className={`tv-cache-checkbox ${isSel ? 'is-checked' : ''}`}>
                          {isSel && <Check size={12} />}
                        </span>
                      )}
                      <div className="tv-offline-queue-main">
                        <div className="tv-offline-queue-title">
                          {item.vodName} · {item.episodeName}
                        </div>
                        <div className="tv-offline-progress-track">
                          <div
                            className={`tv-offline-progress-fill ${item.status === 'FAILED' ? 'is-failed' : ''}`}
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        <div
                          className={`tv-offline-queue-meta ${item.status === 'FAILED' ? 'is-danger' : ''}`}
                        >
                          {item.status === 'QUEUED' && '排队等待中'}
                          {item.status === 'RESOLVING' && '正在解析播放流...'}
                          {item.status === 'DOWNLOADING' &&
                            [
                              `缓存中 ${pct}%`,
                              speed,
                              item.totalBytes > 0
                                ? `${formatOfflineBytes(item.downloadedBytes)} / ${formatOfflineBytes(item.totalBytes)}`
                                : formatOfflineBytes(item.downloadedBytes),
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          {item.status === 'PAUSED' &&
                            (item.errorMessage || `已暂停 (${pct}%)`)}
                          {item.status === 'FAILED' && (item.errorMessage || '缓存失败，点击重试')}
                        </div>
                      </div>
                      {!editMode && (
                        <div className="tv-row-btns">
                          <button
                            type="button"
                            className="tv-pill-btn is-subtle tv-icon-only-btn"
                            title={isAct ? '暂停' : item.status === 'FAILED' ? '重试' : '继续'}
                            onClick={() =>
                              void (isAct
                                ? desktopOfflineCacheManager.pauseEntry(item.entryId)
                                : desktopOfflineCacheManager.resumeEntry(item.entryId))
                            }
                          >
                            {item.status === 'FAILED' ? (
                              <RefreshCw size={14} />
                            ) : isAct ? (
                              <Pause size={14} />
                            ) : (
                              <Play size={14} />
                            )}
                          </button>
                          <button
                            type="button"
                            className="tv-pill-btn is-subtle tv-icon-only-btn"
                            title="删除任务"
                            onClick={() => setConfirmDeleteIds([item.entryId])}
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {completedGroups.length > 0 && (
            <div className="tv-offline-cache-section" data-testid="offline-cache-completed-section">
              <div className="tv-offline-cache-subhead">
                已缓存剧集 ({completedGroups.length} 部)
              </div>
              <div className="tv-offline-series-list">
                {completedGroups.map((group) => {
                  const isExpanded =
                    expandedSeries[group.seriesKey] ?? completedGroups.length <= 2;
                  const coverUrl = buildOfflineCoverUrl(group.coverEntryId, stats);
                  return (
                    <div
                      key={group.seriesKey}
                      className="tv-offline-series-card"
                      data-testid={`offline-series-card-${group.seriesKey}`}
                    >
                      <div
                        className="tv-offline-series-head"
                        onClick={() =>
                          setExpandedSeries((prev) => ({
                            ...prev,
                            [group.seriesKey]: !isExpanded,
                          }))
                        }
                      >
                        <div className="tv-offline-series-poster">
                          {coverUrl ? (
                            <img src={coverUrl} alt={group.vodName} />
                          ) : (
                            <Film size={22} aria-hidden="true" />
                          )}
                        </div>
                        <div className="tv-offline-series-info">
                          <strong>{group.vodName}</strong>
                          <span className="is-cyan">
                            已缓存 {group.completedEpisodes.length} 集 ·{' '}
                            {formatOfflineBytes(group.totalBytes)}
                          </span>
                          <span className="is-muted">
                            {[
                              group.totalDanmakuCount > 0
                                ? `弹幕 ${group.totalDanmakuCount} 条`
                                : '',
                              group.lastWatchedEntry
                                ? `上次看到 ${group.lastWatchedEntry.episodeName}`
                                : '',
                            ]
                              .filter(Boolean)
                              .join(' · ') || '断网可直接播放'}
                          </span>
                        </div>
                        <div
                          className="tv-row-btns"
                          onClick={(e) => e.stopPropagation()}
                        >
                          {!editMode && onOpenSeriesDetail && (
                            <button
                              type="button"
                              className="tv-pill-btn is-subtle tv-icon-label-btn"
                              data-testid={`offline-series-detail-btn-${group.seriesKey}`}
                              title="跳转到视频详情页"
                              onClick={() => {
                                const rep =
                                  group.completedEpisodes[0] || group.activeEpisodes[0];
                                if (rep) onOpenSeriesDetail(rep);
                              }}
                            >
                              <ExternalLink size={13} aria-hidden="true" />
                              <span>详情</span>
                            </button>
                          )}
                          {!editMode && (
                            <button
                              type="button"
                              className="tv-pill-btn is-subtle tv-icon-only-btn"
                              title="删除整剧缓存"
                              onClick={() =>
                                setConfirmDeleteIds(
                                  group.completedEpisodes.map((e) => e.entryId)
                                )
                              }
                            >
                              <Trash2 size={14} />
                            </button>
                          )}
                          <button
                            type="button"
                            className="tv-pill-btn is-ghost tv-icon-only-btn"
                            aria-label={isExpanded ? '收起剧集' : '展开剧集'}
                            onClick={() =>
                              setExpandedSeries((prev) => ({
                                ...prev,
                                [group.seriesKey]: !isExpanded,
                              }))
                            }
                          >
                            {isExpanded ? <ChevronUp size={16} /> : <ChevronDown size={16} />}
                          </button>
                        </div>
                      </div>

                      {isExpanded && (
                        <div className="tv-offline-ep-list">
                          {group.completedEpisodes.map((ep) => {
                            const isSel = selectedIds.has(ep.entryId);
                            const watchedPct =
                              ep.lastPositionMs > 5000 && ep.durationMs > 0
                                ? Math.min(
                                    100,
                                    Math.max(1, Math.round((ep.lastPositionMs * 100) / ep.durationMs))
                                  )
                                : 0;
                            const meta = [
                              formatOfflineBytes(ep.totalBytes),
                              ep.resolutionLabel || '',
                              ep.danmakuCount > 0 ? `${ep.danmakuCount} 条弹幕` : '',
                              watchedPct > 0 ? `已看 ${watchedPct}%` : '',
                            ]
                              .filter(Boolean)
                              .join(' · ');

                            return (
                              <div
                                key={ep.entryId}
                                className={`tv-offline-ep-row ${editMode && isSel ? 'is-selected' : ''}`}
                                data-testid={`offline-completed-ep-${ep.entryId}`}
                                onClick={() =>
                                  editMode ? toggleSelect(ep.entryId) : onPlayOfflineEpisode(ep)
                                }
                              >
                                <div className="tv-offline-ep-left">
                                  {editMode ? (
                                    <span
                                      className={`tv-cache-checkbox ${isSel ? 'is-checked' : ''}`}
                                    >
                                      {isSel && <Check size={12} />}
                                    </span>
                                  ) : (
                                    <span className="tv-offline-play-dot">
                                      <Play size={13} />
                                    </span>
                                  )}
                                  <div>
                                    <div className="tv-offline-ep-name">{ep.episodeName}</div>
                                    <div className="tv-offline-ep-meta">{meta}</div>
                                  </div>
                                </div>
                                {!editMode && (
                                  <div
                                    className="tv-row-btns"
                                    onClick={(e) => e.stopPropagation()}
                                  >
                                    <button
                                      type="button"
                                      className="tv-pill-btn is-subtle is-primary"
                                      data-testid={`offline-play-btn-${ep.entryId}`}
                                      onClick={() => onPlayOfflineEpisode(ep)}
                                    >
                                      离线播放
                                    </button>
                                    <button
                                      type="button"
                                      className="tv-pill-btn is-subtle tv-icon-only-btn"
                                      title="删除本集"
                                      data-testid={`offline-delete-btn-${ep.entryId}`}
                                      onClick={() => setConfirmDeleteIds([ep.entryId])}
                                    >
                                      <Trash2 size={14} />
                                    </button>
                                  </div>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {editMode && (
            <div className="tv-offline-batch-bar">
              <button
                type="button"
                className="tv-pill-btn is-subtle"
                onClick={() => {
                  if (validSelectedIds.length === entries.length) {
                    setSelectedIds(new Set());
                  } else {
                    setSelectedIds(new Set(entries.map((e) => e.entryId)));
                  }
                }}
              >
                {validSelectedIds.length === entries.length ? '取消全选' : '全选'}
              </button>
              <button
                type="button"
                className="tv-pill-btn tv-offline-danger-btn"
                disabled={validSelectedIds.length === 0}
                onClick={() => setConfirmDeleteIds(validSelectedIds)}
              >
                <Trash2 size={14} />
                <span>
                  {validSelectedIds.length > 0
                    ? `删除所选 (${validSelectedIds.length} 集 · 释放 ${formatOfflineBytes(selectedBytes)})`
                    : '删除所选'}
                </span>
              </button>
            </div>
          )}
        </div>
      )}

      {confirmDeleteIds && confirmDeleteIds.length > 0 && (
        <div
          className="tv-cache-picker-backdrop"
          data-testid="offline-delete-confirm-modal"
          onClick={() => setConfirmDeleteIds(null)}
        >
          <div
            className="tv-offline-confirm-dialog"
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
          >
            <h4>确认删除离线缓存？</h4>
            <p>
              将删除 {confirmDeleteIds.length} 个离线视频及对应弹幕缓存，预计释放{' '}
              <strong>{formatOfflineBytes(confirmReclaimBytes)}</strong> 磁盘空间。
            </p>
            <div className="tv-row-btns tv-offline-confirm-actions">
              <button
                type="button"
                className="tv-pill-btn is-subtle"
                onClick={() => setConfirmDeleteIds(null)}
              >
                取消
              </button>
              <button
                type="button"
                className="tv-pill-btn tv-offline-danger-btn"
                data-testid="offline-delete-confirm-btn"
                onClick={() => {
                  const ids = confirmDeleteIds;
                  setConfirmDeleteIds(null);
                  setSelectedIds(new Set());
                  void desktopOfflineCacheManager.deleteEntries(ids);
                }}
              >
                确认删除
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
