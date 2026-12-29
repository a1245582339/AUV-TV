import { describe, expect, it, afterEach } from 'vitest';
import {
  buildOfflineCoverUrl,
  buildOfflinePlaybackDetail,
  buildOfflineSeriesKey,
  desktopOfflineCacheManager,
  formatOfflineBytes,
  formatOfflineSpeed,
  getOfflineEntryProgress,
  groupOfflineEntriesBySeries,
  type DesktopOfflineCacheBackend,
  type OfflineCacheEntry,
  type OfflineCacheStats,
} from '../../src/engine/desktopOfflineCache';

function makeEntry(overrides: Partial<OfflineCacheEntry> = {}): OfflineCacheEntry {
  return {
    entryId: 'auv_ep01',
    seriesKey: '云初令',
    vodId: 'vod1',
    siteKey: 'site1',
    siteName: '玩偶哥哥',
    vodName: '云初令 (臻彩)',
    vodPic: 'https://example.com/poster.jpg',
    vodYear: '2026',
    vodRemarks: '4K HDR',
    lineName: '夸父原画',
    episodeIndex: 0,
    episodeName: '第01集',
    episodeUrl: 'quark:ep1',
    preferRaw: true,
    totalRealEpisodes: 12,
    streamKind: 'PROGRESSIVE',
    mimeType: 'video/mp4',
    resolutionLabel: '4K HDR',
    isHdr: true,
    status: 'COMPLETED',
    downloadedBytes: 2 * 1024 * 1024 * 1024,
    totalBytes: 2 * 1024 * 1024 * 1024,
    completedBlocks: 1024,
    totalBlocks: 1024,
    speedBps: 0,
    errorMessage: null,
    createdAtMs: 1000,
    updatedAtMs: 2000,
    includeDanmaku: true,
    danmakuCount: 1520,
    danmakuReady: true,
    cachedSubtitles: [],
    lastPositionMs: 650_000,
    durationMs: 2_700_000,
    coverReady: true,
    ...overrides,
  };
}

describe('desktopOfflineCache helpers and series grouping', () => {
  afterEach(() => {
    desktopOfflineCacheManager.setBackendForTesting(null);
  });

  it('normalizes series key cleanly across decorated titles', () => {
    expect(buildOfflineSeriesKey('云初令 (臻彩 4K)', 's1', 'v1')).toBe(
      buildOfflineSeriesKey('云初令', 's2', 'v2')
    );
  });

  it('formats byte sizes and transfer speeds cleanly', () => {
    expect(formatOfflineBytes(0)).toBe('0 B');
    expect(formatOfflineBytes(1536)).toBe('2 KB');
    expect(formatOfflineBytes(25 * 1024 * 1024)).toBe('25.0 MB');
    expect(formatOfflineBytes(2.5 * 1024 * 1024 * 1024)).toBe('2.50 GB');
    expect(formatOfflineSpeed(0)).toBe('');
    expect(formatOfflineSpeed(512 * 1024)).toBe('512 KB/s');
    expect(formatOfflineSpeed(4.2 * 1024 * 1024)).toBe('4.2 MB/s');
  });

  it('computes accurate progress for byte-based and block-based entries', () => {
    expect(getOfflineEntryProgress(makeEntry({ status: 'COMPLETED', downloadedBytes: 0 }))).toBe(1);
    expect(
      getOfflineEntryProgress(
        makeEntry({ status: 'DOWNLOADING', downloadedBytes: 500, totalBytes: 1000 })
      )
    ).toBeCloseTo(0.5);
    expect(
      getOfflineEntryProgress(
        makeEntry({
          status: 'DOWNLOADING',
          downloadedBytes: 0,
          totalBytes: 0,
          completedBlocks: 3,
          totalBlocks: 10,
        })
      )
    ).toBeCloseTo(0.3);
  });

  it('groups episodes by series, sorts completed episodes, and computes last watched', () => {
    const ep2 = makeEntry({
      entryId: 'auv_ep02',
      episodeIndex: 1,
      episodeName: '第02集',
      lastPositionMs: 120_000,
      updatedAtMs: 5000,
      danmakuCount: 800,
    });
    const ep1 = makeEntry({
      entryId: 'auv_ep01',
      episodeIndex: 0,
      episodeName: '第01集',
      lastPositionMs: 650_000,
      updatedAtMs: 3000,
      danmakuCount: 1200,
    });
    const ep3Downloading = makeEntry({
      entryId: 'auv_ep03',
      episodeIndex: 2,
      episodeName: '第03集',
      status: 'DOWNLOADING',
      downloadedBytes: 100 * 1024 * 1024,
      totalBytes: 500 * 1024 * 1024,
      danmakuCount: 0,
    });

    const groups = groupOfflineEntriesBySeries([ep2, ep1, ep3Downloading]);
    expect(groups).toHaveLength(1);
    const g = groups[0];
    expect(g.completedEpisodes.map((e) => e.entryId)).toEqual(['auv_ep01', 'auv_ep02']);
    expect(g.activeEpisodes.map((e) => e.entryId)).toEqual(['auv_ep03']);
    expect(g.totalDanmakuCount).toBe(2000);
    expect(g.lastWatchedEntry?.entryId).toBe('auv_ep02');
    expect(g.coverEntryId).toBe('auv_ep02');
  });

  it('builds synthetic offline VodDetail containing only completed series episodes', () => {
    const ep1 = makeEntry({ entryId: 'auv_ep01', episodeIndex: 0, episodeName: '第01集' });
    const ep2 = makeEntry({ entryId: 'auv_ep02', episodeIndex: 1, episodeName: '第02集' });
    const ep3Pending = makeEntry({
      entryId: 'auv_ep03',
      episodeIndex: 2,
      episodeName: '第03集',
      status: 'PAUSED',
    });

    const { detail, episodeIndex } = buildOfflinePlaybackDetail(ep2, [ep1, ep2, ep3Pending]);
    expect(episodeIndex).toBe(1);
    expect(detail.siteKey).toBe('offline');
    expect(detail.playLines).toHaveLength(1);
    expect(detail.playLines[0].name).toBe('本地离线');
    expect(detail.playLines[0].episodes.map((e) => e.url)).toEqual(['auv_ep01', 'auv_ep02']);
  });

  it('constructs authenticated loopback cover URL strictly with per-launch token', () => {
    const stats: OfflineCacheStats = {
      vaultUsedBytes: 1024,
      deviceAvailableBytes: 1024 * 1024 * 1024,
      vaultPort: 54321,
      vaultToken: 'deadbeef01234567',
    };
    expect(buildOfflineCoverUrl('auv_ep01', stats)).toBe(
      'http://127.0.0.1:54321/vault/auv_ep01/cover?vt=deadbeef01234567'
    );
    expect(buildOfflineCoverUrl(null, stats)).toBeNull();
  });

  it('supports pause, resume, and delete through the desktop cache manager store', async () => {
    let store: OfflineCacheEntry[] = [
      makeEntry({ entryId: 'e1', status: 'DOWNLOADING' }),
      makeEntry({ entryId: 'e2', status: 'COMPLETED' }),
    ];
    const mockBackend: DesktopOfflineCacheBackend = {
      isAvailable: () => true,
      list: async () => store,
      stats: async () => ({
        vaultUsedBytes: 2048,
        deviceAvailableBytes: 50_000_000_000,
        vaultPort: 41234,
        vaultToken: 'tok123',
      }),
      enqueue: async () => store,
      markResolving: async () => store,
      markFailed: async () => store,
      startDownload: async (id) => store.find((e) => e.entryId === id)!,
      pause: async (id) => {
        store = store.map((e) => (e.entryId === id ? { ...e, status: 'PAUSED' } : e));
        return store;
      },
      resume: async (id) => {
        store = store.map((e) => (e.entryId === id ? { ...e, status: 'QUEUED' } : e));
        return store;
      },
      pauseAll: async () => store,
      resumeAll: async () => store,
      deleteEntries: async (ids) => {
        store = store.filter((e) => !ids.includes(e.entryId));
        return store;
      },
      deleteSeries: async (sk) => {
        store = store.filter((e) => e.seriesKey !== sk);
        return store;
      },
      saveDanmaku: async () => 0,
      loadDanmaku: async () => [],
      updateProgress: async () => {},
      getPlayback: async () => ({
        entryId: 'e2',
        playbackUrl: 'http://127.0.0.1:41234/vault/e2/stream?vt=tok123',
        streamKind: 'PROGRESSIVE',
        mimeType: 'video/mp4',
        subtitles: [],
        lastPositionMs: 0,
        durationMs: 0,
        danmakuCount: 0,
      }),
    };

    desktopOfflineCacheManager.setBackendForTesting(mockBackend);
    await desktopOfflineCacheManager.refresh();
    expect(desktopOfflineCacheManager.getSnapshot().entries).toHaveLength(2);

    await desktopOfflineCacheManager.pauseEntry('e1');
    expect(
      desktopOfflineCacheManager.getSnapshot().entries.find((e) => e.entryId === 'e1')?.status
    ).toBe('PAUSED');

    await desktopOfflineCacheManager.deleteEntries(['e2']);
    expect(desktopOfflineCacheManager.getSnapshot().entries.map((e) => e.entryId)).toEqual(['e1']);
  });
});
