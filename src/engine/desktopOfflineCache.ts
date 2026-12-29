import { invoke } from '@tauri-apps/api/core';
import { trackEvent } from '../analytics/posthog';
import { releaseActiveNetdiskTempForPlayback } from '../engine/adapters/netdiskAdapter';
import { type DanmakuComment, resolveDanmakuSession } from '../engine/danmaku';
import { resolveEpisodePlayback } from '../engine/spiderRouter';
import {
  awaitPendingHlsPrefetchPlan,
  isTauriRuntime,
  resolveProxyBase,
} from '../transport/proxyClient';
import type { TvBoxSubscription, VodDetail, VodEpisode } from '../types/tvbox';
import { countRealEpisodesFromEpisodes, normalizeMediaTitle } from '../utils/mediaTitle';

export type OfflineCacheStatus =
  | 'QUEUED'
  | 'RESOLVING'
  | 'DOWNLOADING'
  | 'PAUSED'
  | 'COMPLETED'
  | 'FAILED';

export type OfflineStreamKind = 'PROGRESSIVE' | 'HLS';

export interface CachedSubtitleMeta {
  index: number;
  name: string;
  lang?: string | null;
  format?: string | null;
  fileName: string;
}

export interface OfflineCacheEntry {
  entryId: string;
  seriesKey: string;
  vodId: string;
  siteKey: string;
  siteName: string;
  vodName: string;
  vodPic: string;
  vodYear?: string | null;
  vodRemarks?: string | null;
  lineName: string;
  episodeIndex: number;
  episodeName: string;
  episodeUrl: string;
  preferRaw: boolean;
  totalRealEpisodes: number;
  streamKind: OfflineStreamKind;
  mimeType: string;
  resolutionLabel?: string | null;
  isHdr: boolean;
  status: OfflineCacheStatus;
  downloadedBytes: number;
  totalBytes: number;
  completedBlocks: number;
  totalBlocks: number;
  speedBps: number;
  errorMessage?: string | null;
  createdAtMs: number;
  updatedAtMs: number;
  includeDanmaku: boolean;
  danmakuCount: number;
  danmakuReady: boolean;
  cachedSubtitles: CachedSubtitleMeta[];
  lastPositionMs: number;
  durationMs: number;
  coverReady: boolean;
}

export interface OfflineCacheStats {
  vaultUsedBytes: number;
  deviceAvailableBytes: number;
  vaultPort: number;
  vaultToken: string;
}

export interface OfflinePlaybackSubtitle {
  url: string;
  name: string;
  lang?: string | null;
  format?: string | null;
}

export interface OfflinePlaybackInfo {
  entryId: string;
  playbackUrl: string;
  streamKind: OfflineStreamKind;
  mimeType: string;
  coverUrl?: string | null;
  subtitles: OfflinePlaybackSubtitle[];
  lastPositionMs: number;
  durationMs: number;
  danmakuCount: number;
}

export interface OfflineDanmakuItem {
  timeMs: number;
  text: string;
  color: string;
  mode: number;
}

export interface OfflineSeriesGroup {
  seriesKey: string;
  vodName: string;
  vodPic: string;
  vodYear?: string | null;
  siteName: string;
  coverEntryId: string | null;
  completedEpisodes: OfflineCacheEntry[];
  activeEpisodes: OfflineCacheEntry[];
  totalBytes: number;
  totalDanmakuCount: number;
  lastWatchedEntry: OfflineCacheEntry | null;
  updatedAtMs: number;
}

export interface OfflineCacheSnapshot {
  entries: OfflineCacheEntry[];
  stats: OfflineCacheStats;
}

export function buildOfflineSeriesKey(vodName: string, siteKey: string, vodId: string): string {
  const norm = normalizeMediaTitle(vodName || '').trim() || (vodName || '').trim().toLowerCase();
  return norm || `${(siteKey || '').trim()}::${(vodId || '').trim()}`;
}

export function isOfflineEntryActive(entry: OfflineCacheEntry): boolean {
  return (
    entry.status === 'QUEUED' ||
    entry.status === 'RESOLVING' ||
    entry.status === 'DOWNLOADING'
  );
}

export function getOfflineEntryProgress(entry: OfflineCacheEntry): number {
  if (entry.status === 'COMPLETED') return 1;
  if (entry.totalBytes > 0) {
    return Math.max(0, Math.min(1, entry.downloadedBytes / entry.totalBytes));
  }
  if (entry.totalBlocks > 0) {
    return Math.max(0, Math.min(1, entry.completedBlocks / entry.totalBlocks));
  }
  return 0;
}

export function formatOfflineBytes(bytes: number): string {
  const b = Math.max(0, Number.isFinite(bytes) ? bytes : 0);
  if (b >= 1024 * 1024 * 1024) return `${(b / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (b >= 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(1)} MB`;
  if (b >= 1024) return `${Math.round(b / 1024)} KB`;
  return `${Math.round(b)} B`;
}

export function formatOfflineSpeed(bps: number): string {
  const b = Math.max(0, Number.isFinite(bps) ? bps : 0);
  if (b <= 0) return '';
  if (b >= 1024 * 1024) return `${(b / (1024 * 1024)).toFixed(1)} MB/s`;
  if (b >= 1024) return `${Math.round(b / 1024)} KB/s`;
  return `${Math.round(b)} B/s`;
}

export function groupOfflineEntriesBySeries(entries: OfflineCacheEntry[]): OfflineSeriesGroup[] {
  const bySeries = new Map<string, OfflineCacheEntry[]>();
  for (const e of entries) {
    const arr = bySeries.get(e.seriesKey);
    if (arr) arr.push(e);
    else bySeries.set(e.seriesKey, [e]);
  }
  const groups: OfflineSeriesGroup[] = [];
  for (const [seriesKey, items] of bySeries.entries()) {
    const completed = items
      .filter((x) => x.status === 'COMPLETED')
      .sort((a, b) => a.episodeIndex - b.episodeIndex || a.createdAtMs - b.createdAtMs);
    const active = items
      .filter((x) => x.status !== 'COMPLETED')
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs);
    const rep =
      completed[0] ||
      items.reduce((acc, cur) => (cur.updatedAtMs > acc.updatedAtMs ? cur : acc), items[0]);
    const coverOwner = items.find((x) => x.coverReady) || null;
    const lastWatched =
      completed
        .filter((x) => x.lastPositionMs > 0)
        .sort((a, b) => b.updatedAtMs - a.updatedAtMs)[0] || null;
    const totalBytes = items.reduce(
      (sum, x) => sum + Math.max(x.downloadedBytes, x.status === 'COMPLETED' ? x.totalBytes : 0),
      0
    );
    const totalDanmakuCount = completed.reduce((sum, x) => sum + (x.danmakuCount || 0), 0);
    const updatedAtMs = items.reduce((m, x) => Math.max(m, x.updatedAtMs), 0);
    groups.push({
      seriesKey,
      vodName: rep.vodName,
      vodPic: rep.vodPic,
      vodYear: rep.vodYear,
      siteName: rep.siteName,
      coverEntryId: coverOwner?.entryId || null,
      completedEpisodes: completed,
      activeEpisodes: active,
      totalBytes,
      totalDanmakuCount,
      lastWatchedEntry: lastWatched,
      updatedAtMs,
    });
  }
  return groups.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
}

export function buildOfflineCoverUrl(
  entryId: string | null | undefined,
  stats: OfflineCacheStats
): string | null {
  if (!entryId || !stats.vaultPort || !stats.vaultToken) return null;
  return `http://127.0.0.1:${stats.vaultPort}/vault/${encodeURIComponent(entryId)}/cover?vt=${encodeURIComponent(stats.vaultToken)}`;
}

export function buildOfflinePlaybackDetail(
  targetEntry: OfflineCacheEntry,
  allEntries: OfflineCacheEntry[]
): { detail: VodDetail; episodeIndex: number } {
  const seriesEpisodes = allEntries
    .filter((e) => e.seriesKey === targetEntry.seriesKey && e.status === 'COMPLETED')
    .sort((a, b) => a.episodeIndex - b.episodeIndex || a.createdAtMs - b.createdAtMs);
  const finalList = seriesEpisodes.length > 0 ? seriesEpisodes : [targetEntry];
  const targetIdx = Math.max(
    0,
    finalList.findIndex((e) => e.entryId === targetEntry.entryId)
  );
  const episodes: VodEpisode[] = finalList.map((ep) => ({
    name: ep.episodeName,
    url: ep.entryId,
    subLabel: formatOfflineBytes(ep.totalBytes),
  }));
  const detail: VodDetail = {
    vod_id: `offline::${targetEntry.seriesKey}`,
    vod_name: targetEntry.vodName,
    vod_pic: targetEntry.vodPic,
    vod_year: targetEntry.vodYear || undefined,
    vod_remarks: `已缓存 ${finalList.length} 集`,
    siteKey: 'offline',
    siteName: '本地离线',
    playLines: [
      {
        name: '本地离线',
        episodes,
        siteKey: 'offline',
        siteName: '本地离线',
      },
    ],
  };
  return { detail, episodeIndex: targetIdx };
}

export interface DesktopOfflineCacheBackend {
  isAvailable(): boolean;
  list(): Promise<OfflineCacheEntry[]>;
  stats(): Promise<OfflineCacheStats>;
  enqueue(entries: Array<Record<string, unknown>>): Promise<OfflineCacheEntry[]>;
  markResolving(entryId: string): Promise<OfflineCacheEntry[]>;
  markFailed(entryId: string, error: string): Promise<OfflineCacheEntry[]>;
  startDownload(entryId: string, resolved: Record<string, unknown>): Promise<OfflineCacheEntry>;
  pause(entryId: string): Promise<OfflineCacheEntry[]>;
  resume(entryId: string): Promise<OfflineCacheEntry[]>;
  pauseAll(): Promise<OfflineCacheEntry[]>;
  resumeAll(): Promise<OfflineCacheEntry[]>;
  deleteEntries(entryIds: string[]): Promise<OfflineCacheEntry[]>;
  deleteSeries(seriesKey: string): Promise<OfflineCacheEntry[]>;
  saveDanmaku(entryId: string, comments: OfflineDanmakuItem[]): Promise<number>;
  loadDanmaku(entryId: string): Promise<OfflineDanmakuItem[]>;
  updateProgress(entryId: string, positionMs: number, durationMs: number): Promise<void>;
  getPlayback(entryId: string): Promise<OfflinePlaybackInfo>;
}

const EMPTY_STATS: OfflineCacheStats = {
  vaultUsedBytes: 0,
  deviceAvailableBytes: 0,
  vaultPort: 0,
  vaultToken: '',
};

const tauriOfflineBackend: DesktopOfflineCacheBackend = {
  isAvailable: () => isTauriRuntime(),
  list: () => invoke<OfflineCacheEntry[]>('offline_cache_list'),
  stats: () => invoke<OfflineCacheStats>('offline_cache_stats'),
  enqueue: (entries) => invoke<OfflineCacheEntry[]>('offline_cache_enqueue', { entries }),
  markResolving: (entryId) =>
    invoke<OfflineCacheEntry[]>('offline_cache_mark_resolving', { entryId }),
  markFailed: (entryId, error) =>
    invoke<OfflineCacheEntry[]>('offline_cache_mark_failed', { entryId, error }),
  startDownload: (entryId, resolved) =>
    invoke<OfflineCacheEntry>('offline_cache_start_download', { entryId, resolved }),
  pause: (entryId) => invoke<OfflineCacheEntry[]>('offline_cache_pause', { entryId }),
  resume: (entryId) => invoke<OfflineCacheEntry[]>('offline_cache_resume', { entryId }),
  pauseAll: () => invoke<OfflineCacheEntry[]>('offline_cache_pause_all'),
  resumeAll: () => invoke<OfflineCacheEntry[]>('offline_cache_resume_all'),
  deleteEntries: (entryIds) =>
    invoke<OfflineCacheEntry[]>('offline_cache_delete', { entryIds }),
  deleteSeries: (seriesKey) =>
    invoke<OfflineCacheEntry[]>('offline_cache_delete_series', { seriesKey }),
  saveDanmaku: (entryId, comments) =>
    invoke<number>('offline_cache_save_danmaku', { entryId, comments }),
  loadDanmaku: (entryId) =>
    invoke<OfflineDanmakuItem[]>('offline_cache_load_danmaku', { entryId }),
  updateProgress: (entryId, positionMs, durationMs) =>
    invoke<void>('offline_cache_update_progress', { entryId, positionMs, durationMs }),
  getPlayback: (entryId) => invoke<OfflinePlaybackInfo>('offline_cache_get_playback', { entryId }),
};

type Listener = (snapshot: OfflineCacheSnapshot) => void;

class DesktopOfflineCacheManager {
  private backend: DesktopOfflineCacheBackend = tauriOfflineBackend;
  private listeners = new Set<Listener>();
  private snapshot: OfflineCacheSnapshot = { entries: [], stats: { ...EMPTY_STATS } };
  private subscription: TvBoxSubscription | null = null;
  private activePlayerEpisodeUrl: string | null = null;
  private workerRunning = false;
  private pollTimer: number | null = null;

  setBackendForTesting(backend: DesktopOfflineCacheBackend | null): void {
    this.backend = backend ?? tauriOfflineBackend;
  }

  isAvailable(): boolean {
    return this.backend.isAvailable();
  }

  setSubscription(sub: TvBoxSubscription | null): void {
    this.subscription = sub;
  }

  setActivePlayerEpisodeUrl(url: string | null): void {
    this.activePlayerEpisodeUrl = url?.trim() || null;
  }

  getSnapshot(): OfflineCacheSnapshot {
    return this.snapshot;
  }

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener(this.snapshot);
    if (this.backend.isAvailable()) {
      void this.refresh();
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0 && !this.workerRunning && this.pollTimer !== null) {
        window.clearInterval(this.pollTimer);
        this.pollTimer = null;
      }
    };
  }

  private emit(): void {
    for (const fn of this.listeners) {
      fn(this.snapshot);
    }
    this.syncPolling();
  }

  private syncPolling(): void {
    if (typeof window === 'undefined' || !this.backend.isAvailable()) return;
    const hasActive = this.snapshot.entries.some(isOfflineEntryActive);
    if ((hasActive || this.workerRunning) && this.pollTimer === null) {
      this.pollTimer = window.setInterval(() => {
        void this.refresh();
      }, 900);
    } else if (!hasActive && !this.workerRunning && this.pollTimer !== null) {
      window.clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }

  async refresh(): Promise<OfflineCacheSnapshot> {
    if (!this.backend.isAvailable()) return this.snapshot;
    try {
      const [entries, stats] = await Promise.all([
        this.backend.list(),
        this.backend.stats(),
      ]);
      this.snapshot = { entries, stats };
      this.emit();
    } catch {
      // ignore transient errors during startup before vault init completes
    }
    return this.snapshot;
  }

  async enqueueEpisodes(params: {
    detail: VodDetail;
    lineIndex: number;
    episodeIndices: number[];
    includeDanmaku: boolean;
  }): Promise<number> {
    if (!this.backend.isAvailable()) return 0;
    const line = params.detail.playLines[params.lineIndex];
    if (!line || line.episodes.length === 0) return 0;

    const seriesKey = buildOfflineSeriesKey(
      params.detail.vod_name,
      params.detail.siteKey,
      params.detail.vod_id
    );
    const totalRealEpisodes = countRealEpisodesFromEpisodes(line.episodes);
    const prevCount = this.snapshot.entries.length;
    const prevQueuedIds = new Set(
      this.snapshot.entries
        .filter((e) => e.status === 'QUEUED' || e.status === 'DOWNLOADING' || e.status === 'RESOLVING')
        .map((e) => e.entryId)
    );

    const payload = params.episodeIndices
      .filter((idx) => idx >= 0 && idx < line.episodes.length)
      .sort((a, b) => a - b)
      .map((idx) => {
        const ep = line.episodes[idx];
        const preferRaw = !line.name.includes('普画') && !ep.url.includes(':hls:');
        return {
          seriesKey,
          vodId: params.detail.vod_id,
          siteKey: line.siteKey || params.detail.siteKey,
          siteName: line.siteName || params.detail.siteName || '',
          vodName: params.detail.vod_name,
          vodPic: params.detail.vod_pic || '',
          vodYear: params.detail.vod_year || null,
          vodRemarks: params.detail.vod_remarks || null,
          lineName: line.name,
          episodeIndex: idx,
          episodeName: ep.name,
          episodeUrl: ep.url,
          preferRaw,
          totalRealEpisodes,
          includeDanmaku: params.includeDanmaku,
        };
      });

    if (payload.length === 0) return 0;

    const entries = await this.backend.enqueue(payload);
    const stats = await this.backend.stats().catch(() => this.snapshot.stats);
    this.snapshot = { entries, stats };
    this.emit();

    const newlyActive = entries.filter(
      (e) => e.status === 'QUEUED' && !prevQueuedIds.has(e.entryId)
    ).length;
    const added = Math.max(newlyActive, entries.length - prevCount);
    if (added > 0) {
      trackEvent('offline_cache_enqueued', {
        count: added,
        danmaku: params.includeDanmaku,
      });
    }
    this.kickWorker();
    return added;
  }

  async pauseEntry(entryId: string): Promise<void> {
    if (!this.backend.isAvailable()) return;
    const entries = await this.backend.pause(entryId);
    this.snapshot = { ...this.snapshot, entries };
    this.emit();
  }

  async resumeEntry(entryId: string): Promise<void> {
    if (!this.backend.isAvailable()) return;
    const entries = await this.backend.resume(entryId);
    this.snapshot = { ...this.snapshot, entries };
    this.emit();
    this.kickWorker();
  }

  async pauseAll(): Promise<void> {
    if (!this.backend.isAvailable()) return;
    const entries = await this.backend.pauseAll();
    this.snapshot = { ...this.snapshot, entries };
    this.emit();
  }

  async resumeAll(): Promise<void> {
    if (!this.backend.isAvailable()) return;
    const entries = await this.backend.resumeAll();
    this.snapshot = { ...this.snapshot, entries };
    this.emit();
    this.kickWorker();
  }

  async deleteEntries(entryIds: string[]): Promise<void> {
    if (!this.backend.isAvailable() || entryIds.length === 0) return;
    const deleting = this.snapshot.entries.filter(
      (e) => entryIds.includes(e.entryId) && e.status !== 'COMPLETED'
    );
    const entries = await this.backend.deleteEntries(entryIds);
    const stats = await this.backend.stats().catch(() => this.snapshot.stats);
    this.snapshot = { entries, stats };
    this.emit();
    for (const d of deleting) {
      this.maybeReleaseNetdiskTemp(d.episodeUrl);
    }
  }

  async deleteSeries(seriesKey: string): Promise<void> {
    if (!this.backend.isAvailable()) return;
    const deleting = this.snapshot.entries.filter(
      (e) => e.seriesKey === seriesKey && e.status !== 'COMPLETED'
    );
    const entries = await this.backend.deleteSeries(seriesKey);
    const stats = await this.backend.stats().catch(() => this.snapshot.stats);
    this.snapshot = { entries, stats };
    this.emit();
    for (const d of deleting) {
      this.maybeReleaseNetdiskTemp(d.episodeUrl);
    }
  }

  async getPlayback(entryId: string): Promise<OfflinePlaybackInfo> {
    return this.backend.getPlayback(entryId);
  }

  async loadDanmaku(entryId: string): Promise<DanmakuComment[]> {
    if (!this.backend.isAvailable()) return [];
    try {
      const rows = await this.backend.loadDanmaku(entryId);
      return rows.map((r) => ({
        timeMs: r.timeMs,
        text: r.text,
        color: r.color || '#ffffff',
        mode: r.mode === 4 || r.mode === 5 ? r.mode : 1,
      }));
    } catch {
      return [];
    }
  }

  async updateProgress(entryId: string, positionMs: number, durationMs: number): Promise<void> {
    if (!this.backend.isAvailable()) return;
    await this.backend.updateProgress(entryId, Math.max(0, Math.round(positionMs)), Math.max(0, Math.round(durationMs))).catch(() => {});
  }

  private maybeReleaseNetdiskTemp(episodeUrl: string): void {
    if (!episodeUrl || episodeUrl === this.activePlayerEpisodeUrl) return;
    void releaseActiveNetdiskTempForPlayback();
  }

  kickWorker(): void {
    if (!this.backend.isAvailable() || this.workerRunning) return;
    this.workerRunning = true;
    this.syncPolling();
    void this.runQueueLoop().finally(() => {
      this.workerRunning = false;
      void this.refresh();
    });
  }

  private async runQueueLoop(): Promise<void> {
    while (true) {
      const entries = await this.backend.list().catch(() => [] as OfflineCacheEntry[]);
      const next = entries
        .filter((e) => e.status === 'QUEUED')
        .sort((a, b) => a.createdAtMs - b.createdAtMs)[0];
      if (!next) break;

      await this.processSingleEntry(next);
    }
  }

  private async processSingleEntry(entry: OfflineCacheEntry): Promise<void> {
    try {
      const resolvingEntries = await this.backend.markResolving(entry.entryId);
      this.snapshot = { ...this.snapshot, entries: resolvingEntries };
      this.emit();

      // Pull full-episode danmaku concurrently if requested (best effort, never blocks video)
      const danmakuTask =
        entry.includeDanmaku && !entry.danmakuReady
          ? this.fetchAndPersistDanmaku(entry)
          : Promise.resolve();

      const ep: VodEpisode = {
        name: entry.episodeName,
        url: entry.episodeUrl,
      };
      const resolved = await resolveEpisodePlayback(ep, this.subscription);

      let targetUrl = resolved.streamUrl;
      if (targetUrl.startsWith('blob:')) {
        await awaitPendingHlsPrefetchPlan();
        // Use original upstream URL (via local proxy if needed) for Rust HLS downloader
        targetUrl = resolved.rawUrl || targetUrl;
      }
      if (targetUrl.startsWith('/api/proxy')) {
        const proxyBase = await resolveProxyBase(true);
        const qs = targetUrl.includes('?') ? targetUrl.slice(targetUrl.indexOf('?')) : '';
        targetUrl = `${proxyBase}${qs}`;
      }

      const proxyBaseForSubs =
        (resolved.subtitles || []).some((s) => s.url?.startsWith('/api/proxy'))
          ? await resolveProxyBase(true)
          : '';
      const subtitles = (resolved.subtitles || [])
        .filter((s) => Boolean(s?.url?.trim()))
        .map((s) => {
          let subUrl = s.url.trim();
          if (subUrl.startsWith('/api/proxy') && proxyBaseForSubs) {
            const qs = subUrl.includes('?') ? subUrl.slice(subUrl.indexOf('?')) : '';
            subUrl = `${proxyBaseForSubs}${qs}`;
          }
          return {
            url: subUrl,
            name: s.name || '外挂字幕',
            lang: s.lang || null,
            format: s.format || null,
          };
        });

      const resolvedInput = {
        streamUrl: targetUrl,
        headers: {},
        contentType: resolved.format === 'hls' ? 'application/vnd.apple.mpegurl' : null,
        resolutionLabel: resolved.resolutionLabel || null,
        isHdr: /HDR|杜比|DV/i.test(resolved.resolutionLabel || ''),
        coverUrl: entry.vodPic || null,
        subtitles,
      };

      await Promise.all([
        this.backend.startDownload(entry.entryId, resolvedInput),
        danmakuTask,
      ]);
      await this.refresh();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err || '缓存失败');
      if (!/已暂停|取消/.test(msg)) {
        await this.backend.markFailed(entry.entryId, msg).catch(() => {});
      }
      await this.refresh();
    } finally {
      this.maybeReleaseNetdiskTemp(entry.episodeUrl);
    }
  }

  private async fetchAndPersistDanmaku(entry: OfflineCacheEntry): Promise<void> {
    try {
      const session = await resolveDanmakuSession(
        {
          title: entry.vodName,
          episodeName: entry.episodeName,
          episodeIndex: entry.episodeIndex,
          totalRealEpisodes: entry.totalRealEpisodes,
          year: entry.vodYear || '',
        },
        0
      );
      if (!session) return;
      const all = await session.fetchAllComments(0);
      if (all.length > 0) {
        const payload: OfflineDanmakuItem[] = all.map((c) => ({
          timeMs: Math.max(0, Math.round(c.timeMs)),
          text: c.text,
          color: c.color || '#ffffff',
          mode: c.mode || 1,
        }));
        await this.backend.saveDanmaku(entry.entryId, payload);
      }
    } catch {
      // Danmaku fetch failure never blocks offline video caching
    }
  }
}

export const desktopOfflineCacheManager = new DesktopOfflineCacheManager();
