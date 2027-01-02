// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DetailModalView } from '../../src/components/DetailModalView';
import {
  EnterPairingCodeModal,
  MultiDeviceSyncCard,
  ShowPairingCodeModal,
} from '../../src/components/MultiDeviceSyncCard';
import { resolveAutoSubscriptionFromUrl } from '../../src/engine/configLoader';
import { checkFollowedSeriesUpdates } from '../../src/engine/followChecker';
import {
  getSiteHealth,
  isSiteInCooldown,
  mergeSyncedSiteHealth,
  partitionSitesByHealth,
  recordSiteRequestFailure,
  recordSiteRequestSuccess,
  resetSiteCircuitBreakers,
  SITE_COOLDOWN_MS,
} from '../../src/engine/siteHealth';
import {
  aggregateSearchAcrossSites,
  fetchSiteHome,
  resolveCrossSourceRelayPlayback,
} from '../../src/engine/spiderRouter';
import {
  clearStreamProbeCache,
  parseHlsProbeTarget,
  probeStreamUrl,
  selectBestPlayLineIndex,
  STREAM_PROBE_BYTES,
  type StreamProbeResult,
} from '../../src/engine/streamProbe';
import {
  getFollowedSeries,
  isSeriesFollowed,
  toggleFollowSeries,
} from '../../src/storage/followStore';
import {
  clearWatchHistory,
  getActiveLiveUrl,
  getActiveSubUrl,
  getWatchHistory,
  removeWatchHistoryItem,
  saveCloudCredentials,
  saveWatchProgress,
  setActiveLiveUrl,
  setActiveSubUrl,
} from '../../src/storage/localStore';
import {
  buildLocalSyncState,
  claimPairingCode,
  classifySyncSourceCompatibility,
  createPairingCode,
  disconnectLocalSync,
  generateSixDigitPairingCode,
  getLocalDeviceInfo,
  getNetdiskSyncConfig,
  getOtherLinkedDevices,
  hasLinkedOtherDevices,
  isValidSixDigitPairingCode,
  mergeSyncStates,
  type NetdiskSyncFileAdapter,
  normalizeSyncSourceUrl,
  PAIR_WAIT_POLL_INTERVAL_MS,
  removeLinkedDevice,
  selectSyncDrive,
  SYNC_PAIR_FILE_NAME,
  SYNC_STATE_FILE_NAME,
  syncNow,
  type SyncStateV2,
} from '../../src/sync/e2eeSync';
import { setNetdiskSyncStorageAdapterForTest } from '../../src/sync/netdiskSyncStorage';
import { App } from '../../src/App';
import type { TvBoxSite, VodDetail, VodPlayLine } from '../../src/types/tvbox';
import {
  countRealEpisodesFromLines,
  countRealEpisodesFromRawPlayUrl,
  isBonusOrPreviewEpisodeName,
  normalizeMediaTitle,
} from '../../src/utils/mediaTitle';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function createInMemorySyncNetdisk(files = new Map<string, string>()): NetdiskSyncFileAdapter & {
  files: Map<string, string>;
  writeCount: number;
} {
  const adapter = {
    files,
    writeCount: 0,
    async readJsonFile(provider: string, fileName: string) {
      return files.get(`${provider}:${fileName}`) ?? null;
    },
    async writeJsonFile(provider: string, fileName: string, content: string) {
      adapter.writeCount += 1;
      files.set(`${provider}:${fileName}`, content);
    },
    async deleteJsonFile(provider: string, fileName: string) {
      files.delete(`${provider}:${fileName}`);
    },
    async deleteAllSyncFiles(provider: string) {
      for (const k of Array.from(files.keys())) {
        if (k.startsWith(`${provider}:`)) {
          files.delete(k);
        }
      }
    },
  };
  return adapter;
}

describe('1. Netdisk Sync v2 Protocol, 6-Digit Pairing & Backdrop Drag Protection', () => {
  beforeEach(() => {
    localStorage.clear();
    setNetdiskSyncStorageAdapterForTest(null);
    disconnectLocalSync({ clearProvider: true });
  });

  afterEach(() => {
    setNetdiskSyncStorageAdapterForTest(null);
    vi.restoreAllMocks();
  });

  it('validates 6-digit pairing codes (including leading zeros) and rejects trivial sequences', () => {
    expect(isValidSixDigitPairingCode('087309')).toBe(true);
    expect(isValidSixDigitPairingCode('583921')).toBe(true);
    expect(isValidSixDigitPairingCode('123456')).toBe(false);
    expect(isValidSixDigitPairingCode('654321')).toBe(false);
    expect(isValidSixDigitPairingCode('888888')).toBe(false);
    expect(isValidSixDigitPairingCode('000000')).toBe(false);
    expect(isValidSixDigitPairingCode('99999')).toBe(false);

    for (let i = 0; i < 30; i++) {
      const generated = generateSixDigitPairingCode();
      expect(isValidSixDigitPairingCode(generated)).toBe(true);
    }
  });

  it('pairs Device A and Device B strictly through netdisk JSON files, supports device unlinking, and detects remote removal', async () => {
    const netdisk = createInMemorySyncNetdisk();
    setNetdiskSyncStorageAdapterForTest(netdisk);

    // Device A: log into Quark, configure VOD/Live URLs, watch progress, and follow a drama
    saveCloudCredentials({ quarkCookie: '__pus=a; __puus=a', quarkNickname: '夸克主号' });
    selectSyncDrive('quark');
    setActiveSubUrl('https://example.com/vod-a.json');
    setActiveLiveUrl('https://example.com/live-a.m3u');
    saveWatchProgress({
      vod_id: '9001',
      vod_name: '[4K] 庆余年 第二季 (2024)',
      vod_pic: 'https://example.com/qyn2.jpg',
      siteKey: 'site_a',
      siteName: '极速源A',
      lineIndex: 0,
      lineName: '极速云',
      episodeIndex: 7,
      episodeName: '第08集',
      episodeUrl: 'https://example.com/ep8.m3u8',
      positionSec: 1345,
      durationSec: 2700,
    });
    toggleFollowSeries({
      vod_id: '9001',
      vod_name: '庆余年 第二季',
      vod_pic: 'https://example.com/qyn2.jpg',
      siteKey: 'site_a',
      siteName: '极速源A',
      playLines: [
        {
          name: '极速云',
          siteKey: 'site_a',
          siteName: '极速源A',
          episodes: [
            { name: '第01集', url: 'https://example.com/1.m3u8' },
            { name: '第02集', url: 'https://example.com/2.m3u8' },
            { name: '第03集预告', url: 'https://example.com/3-pre.m3u8' },
          ],
        },
      ],
    });

    const session = await createPairingCode();
    const deviceAId = getLocalDeviceInfo().deviceId;
    expect(session.code).toMatch(/^\d{6}$/);
    expect(netdisk.files.has(`quark:${SYNC_STATE_FILE_NAME}`)).toBe(true);
    expect(netdisk.files.has(`quark:${SYNC_PAIR_FILE_NAME}`)).toBe(true);

    const writtenState = JSON.parse(netdisk.files.get(`quark:${SYNC_STATE_FILE_NAME}`)!) as SyncStateV2;
    expect(writtenState.schemaVersion).toBe(2);
    expect(writtenState.groupId).toBe(session.groupId);
    expect(writtenState.devices).toHaveLength(1);
    expect(writtenState.devices[0].deviceId).toBe(deviceAId);

    // Snapshot Device A localStorage before simulating Device B
    const deviceAStorage = new Map<string, string>();
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)!;
      deviceAStorage.set(k, localStorage.getItem(k)!);
    }

    // Simulate Device B (fresh device on same Quark drive with one local watch item)
    localStorage.clear();
    saveCloudCredentials({ quarkCookie: '__pus=b; __puus=b', quarkNickname: '夸克主号' });
    selectSyncDrive('quark');
    saveWatchProgress({
      vod_id: '3002',
      vod_name: '漫长的季节',
      vod_pic: 'https://example.com/longseason.jpg',
      siteKey: 'site_b',
      siteName: '高清源B',
      lineIndex: 0,
      lineName: '线路1',
      episodeIndex: 2,
      episodeName: '第03集',
      episodeUrl: 'https://example.com/ls3.m3u8',
      positionSec: 620,
      durationSec: 3200,
    });

    const claimed = await claimPairingCode(` ${session.code.slice(0, 3)} ${session.code.slice(3)} `);
    const deviceBId = getLocalDeviceInfo().deviceId;
    expect(claimed.status).toBe('paired');
    expect(claimed.groupId).toBe(session.groupId);
    expect(claimed.devices?.map((d) => d.deviceId).sort()).toEqual([deviceAId, deviceBId].sort());
    expect(hasLinkedOtherDevices()).toBe(true);

    // Subscriptions, Watch History (merged 2 items), and Followed Series (knownMaxEpisode=2) are all synced
    expect(getActiveSubUrl()).toBe('https://example.com/vod-a.json');
    expect(getActiveLiveUrl()).toBe('https://example.com/live-a.m3u');
    expect(getWatchHistory().map((h) => normalizeMediaTitle(h.vod_name)).sort()).toEqual(
      ['庆余年第二季', '漫长的季节'].sort()
    );
    const followsOnB = getFollowedSeries();
    expect(followsOnB).toHaveLength(1);
    expect(followsOnB[0].knownMaxEpisode).toBe(2);

    // Snapshot Device B storage, then switch back to Device A and unlink Device B
    const deviceBStorage = new Map<string, string>();
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)!;
      deviceBStorage.set(k, localStorage.getItem(k)!);
    }

    localStorage.clear();
    for (const [k, v] of deviceAStorage.entries()) localStorage.setItem(k, v);
    const syncA = await syncNow({ forceFullPull: true });
    expect(syncA.ok).toBe(true);
    expect(getOtherLinkedDevices().map((d) => d.deviceId)).toEqual([deviceBId]);

    await removeLinkedDevice(deviceBId);
    expect(getOtherLinkedDevices()).toHaveLength(0);
    expect(getNetdiskSyncConfig().groupId).toBeNull();
    expect(netdisk.files.size).toBe(0);

    // Switch back to Device B -> syncNow detects removal from group and disconnects locally without re-uploading!
    localStorage.clear();
    for (const [k, v] of deviceBStorage.entries()) localStorage.setItem(k, v);
    const syncB = await syncNow({ forceFullPull: true });
    expect(syncB.ok).toBe(true);
    expect(syncB.removed).toBe(true);
    expect(getNetdiskSyncConfig().groupId).toBeNull();
    expect(netdisk.files.size).toBe(0);
  });

  it('EnterPairingCodeModal & ShowPairingCodeModal protect against drag-out backdrop accidental closes', () => {
    const netdisk = createInMemorySyncNetdisk();
    setNetdiskSyncStorageAdapterForTest(netdisk);
    saveCloudCredentials({ quarkCookie: '__pus=ok; __puus=ok' });
    selectSyncDrive('quark');

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root: Root = createRoot(container);
    const onClose = vi.fn();

    act(() => {
      root.render(
        React.createElement(EnterPairingCodeModal, {
          provider: 'quark',
          onPaired: vi.fn(),
          onClose,
        })
      );
    });

    const backdrop = document.body.querySelector(
      '[data-testid="enter-pair-code-modal"]'
    ) as HTMLElement;
    const input = document.body.querySelector(
      '[data-testid="pair-code-input-0"]'
    ) as HTMLElement;
    expect(backdrop).toBeTruthy();
    expect(input).toBeTruthy();

    // Dragging from input out to backdrop must NOT close
    act(() => {
      input.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
      backdrop.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
      backdrop.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
    });
    expect(onClose).not.toHaveBeenCalled();

    // Direct backdrop press + release closes cleanly
    act(() => {
      backdrop.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
      backdrop.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
      backdrop.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    // Also verify ShowPairingCodeModal backdrop behavior
    const onShowClose = vi.fn();
    act(() => {
      root.render(
        React.createElement(ShowPairingCodeModal, {
          provider: 'quark',
          onPaired: vi.fn(),
          onClose: onShowClose,
        })
      );
    });
    const showBackdrop = document.body.querySelector(
      '[data-testid="show-pair-code-modal"]'
    ) as HTMLElement;
    act(() => {
      showBackdrop.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
      showBackdrop.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
      showBackdrop.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0 }));
    });
    expect(onShowClose).toHaveBeenCalledTimes(1);

    act(() => root.unmount());
    container.remove();
  });
});

describe('2. Soft-Delete Tombstone Merge & Cross-Source Seamless Relay Playback', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('normalizes titles across Simplified/Traditional/4K/year tags while keeping seasons distinct, and prevents tombstone resurrection', () => {
    expect(normalizeMediaTitle('[4K] 庆余年 第二季 (2024) HD中字 国语')).toBe('庆余年第二季');
    expect(normalizeMediaTitle('【藍光1080P】慶餘年 第二季（全36集）')).toBe('庆余年第二季');
    expect(normalizeMediaTitle('庆余年 (2019) 4K HDR 杜比视界')).toBe('庆余年');
    expect(normalizeMediaTitle('流浪地球2 2023 REMUX')).toBe('流浪地球2');

    const local: SyncStateV2 = {
      schemaVersion: 2,
      groupId: 'g1',
      version: 1,
      updatedAt: 2000,
      subscriptions: {
        vodUrl: 'https://example.com/local.json',
        liveUrl: '',
        updatedAt: 1500,
      },
      devices: [],
      history: [
        {
          normKey: '庆余年第二季',
          title: '庆余年 第二季',
          poster: '',
          siteKey: 'site_1',
          siteName: '站1',
          vodId: '101',
          lineIndex: 0,
          lineName: 'L1',
          episodeIndex: 5,
          episodeName: '第06集',
          positionSec: 900,
          durationSec: 2700,
          updatedAt: 2000,
          deleted: true, // Soft-deleted on local device at t=2000
        },
        {
          normKey: '三体',
          title: '三体 [4K]',
          poster: '',
          siteKey: 'site_1',
          siteName: '站1',
          vodId: '102',
          lineIndex: 0,
          lineName: 'L1',
          episodeIndex: 1,
          episodeName: '第02集',
          positionSec: 120,
          durationSec: 2600,
          updatedAt: 1200,
          deleted: false,
        },
      ],
      follows: [
        {
          normKey: '凡人修仙传',
          title: '凡人修仙传',
          poster: '',
          knownMaxEpisode: 120,
          latestEpisodeCount: 120,
          latestEpisodeName: '第120集',
          hasUnreadUpdate: false,
          preferredSiteKeys: ['site_1'],
          addedAt: 1000,
          updatedAt: 2200,
          deleted: true, // Unfollowed at t=2200
        },
      ],
      siteHealth: {},
    };

    const remote: SyncStateV2 = {
      schemaVersion: 2,
      groupId: 'g1',
      version: 2,
      updatedAt: 2500,
      subscriptions: {
        vodUrl: 'https://example.com/remote-newer.json',
        liveUrl: 'https://example.com/live.m3u',
        updatedAt: 2400,
      },
      devices: [],
      history: [
        {
          // Stale active record from t=1800 -> MUST NOT resurrect over local t=2000 tombstone!
          normKey: '',
          title: '【HD中字】慶餘年 第二季 (2024)',
          poster: '',
          siteKey: 'site_tv',
          siteName: '电视源',
          vodId: '888',
          lineIndex: 0,
          lineName: 'TV',
          episodeIndex: 4,
          episodeName: '第05集',
          positionSec: 500,
          durationSec: 2700,
          updatedAt: 1800,
          deleted: false,
        },
        {
          // Newer watch progress on TV at t=2500 for 三体 -> wins over local t=1200
          normKey: '三体',
          title: '三体',
          poster: 'https://example.com/3body.jpg',
          siteKey: 'site_tv',
          siteName: '电视源',
          vodId: '999',
          lineIndex: 0,
          lineName: 'TV线',
          episodeIndex: 9,
          episodeName: '第10集',
          positionSec: 1888,
          durationSec: 2600,
          updatedAt: 2500,
          deleted: false,
        },
      ],
      follows: [
        {
          // Stale follow from t=1900 -> MUST remain deleted
          normKey: '凡人修仙传',
          title: '凡人修仙传',
          poster: '',
          knownMaxEpisode: 118,
          latestEpisodeCount: 118,
          latestEpisodeName: '第118集',
          hasUnreadUpdate: false,
          preferredSiteKeys: ['site_tv'],
          addedAt: 1000,
          updatedAt: 1900,
          deleted: false,
        },
      ],
      siteHealth: {},
    };

    const merged = mergeSyncStates(local, remote, true);
    expect(merged.subscriptions?.vodUrl).toBe('https://example.com/remote-newer.json');

    const qyn = merged.history.find((x) => x.normKey === '庆余年第二季')!;
    expect(qyn.deleted).toBe(true);
    expect(qyn.updatedAt).toBe(2000);

    const threeBody = merged.history.find((x) => x.normKey === '三体')!;
    expect(threeBody.deleted).toBe(false);
    expect(threeBody.siteKey).toBe('site_tv');
    expect(threeBody.episodeIndex).toBe(9);
    expect(threeBody.positionSec).toBe(1888);

    const fanren = merged.follows.find((x) => x.normKey === '凡人修仙传')!;
    expect(fanren.deleted).toBe(true);

    // Also verify local removeWatchHistoryItem & clearWatchHistory create tombstones
    saveWatchProgress({
      vod_id: '55',
      vod_name: '狂飙',
      vod_pic: '',
      siteKey: 's1',
      siteName: 'S1',
      lineIndex: 0,
      lineName: 'L1',
      episodeIndex: 0,
      episodeName: '第01集',
      episodeUrl: 'https://example.com/1.m3u8',
      positionSec: 300,
      durationSec: 2500,
    });
    removeWatchHistoryItem('s1::55');
    const snapAfterDelete = buildLocalSyncState();
    expect(snapAfterDelete.history.find((h) => h.normKey === '狂飙')?.deleted).toBe(true);

    saveWatchProgress({
      vod_id: '56',
      vod_name: '繁花',
      vod_pic: '',
      siteKey: 's1',
      siteName: 'S1',
      lineIndex: 0,
      lineName: 'L1',
      episodeIndex: 0,
      episodeName: '第01集',
      episodeUrl: 'https://example.com/fh1.m3u8',
      positionSec: 100,
      durationSec: 2500,
    });
    clearWatchHistory();
    expect(buildLocalSyncState().history.find((h) => h.normKey === '繁花')?.deleted).toBe(true);
  });

  it('seamlessly relays cross-device watch history onto the fastest active local site at exact episode & positionSec', async () => {
    // Mark dead_site as 24h circuit-broken, fast_site as high-score healthy
    recordSiteRequestFailure('dead_site', 'timeout');
    recordSiteRequestFailure('dead_site', 'timeout');
    recordSiteRequestSuccess('fast_site', 180);

    const sites: TvBoxSite[] = [
      { key: 'dead_site', name: '死源站', type: 1, api: 'https://dead.example.com/api.php/provide/vod/' },
      { key: 'fast_site', name: '极速活源', type: 1, api: 'https://fast.example.com/api.php/provide/vod/' },
    ];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const rawUrl = typeof input === 'string' ? input : input.toString();
      const proxiedTarget = new URL(rawUrl, 'https://auvtv.bbroot.com').searchParams.get('url') || rawUrl;
      if (proxiedTarget.includes('fast.example.com') && proxiedTarget.includes('wd=')) {
        return new Response(
          JSON.stringify({
            code: 1,
            list: [
              {
                vod_id: 7788,
                vod_name: '[4K] 庆余年 第二季 (2024)',
                vod_pic: 'https://example.com/qyn2.jpg',
                vod_remarks: '全36集',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      if (proxiedTarget.includes('fast.example.com') && proxiedTarget.includes('ids=7788')) {
        return new Response(
          JSON.stringify({
            code: 1,
            list: [
              {
                vod_id: 7788,
                vod_name: '庆余年 第二季',
                vod_pic: 'https://example.com/qyn2.jpg',
                vod_play_from: 'fastm3u8',
                vod_play_url:
                  '第01集$https://cdn.example.com/1.m3u8#第02集$https://cdn.example.com/2.m3u8#第08集$https://cdn.example.com/8.m3u8',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response('unreachable', { status: 502 });
    });

    // Synced history came from Android TV (`android_tv_only_site`), which doesn't exist in Web's subscription!
    const relay = await resolveCrossSourceRelayPlayback({
      title: '慶餘年 第二季',
      siteKey: 'android_tv_only_site',
      vodId: 'tv_999',
      episodeIndex: 7,
      episodeName: '第08集',
      positionSec: 1428,
      sites,
    });

    expect(relay).not.toBeNull();
    expect(relay?.detail.siteKey).toBe('fast_site');
    expect(relay?.detail.vod_id).toBe('7788');
    expect(relay?.episodeIndex).toBe(2); // Matched "第08集" accurately even when index differed!
    expect(relay?.resumeSec).toBe(1428);
  });
});

describe('3. Browser 128KB M3U8 First-Segment Micro-Probe & 24h Circuit Breaker', () => {
  beforeEach(() => {
    localStorage.clear();
    clearStreamProbeCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('trips 24h circuit breaker after 2 consecutive failures or disguised empty home, skips dead sites in search, and resets cleanly', async () => {
    const now = 1_735_000_000_000;
    recordSiteRequestFailure('broken_cms', 'timeout', now);
    expect(isSiteInCooldown('broken_cms', now)).toBe(false); // 1st failure: not yet tripped

    const rec2 = recordSiteRequestFailure('broken_cms', 'http_502', now + 1000);
    expect(isSiteInCooldown('broken_cms', now + 2000)).toBe(true);
    expect(rec2.cooldownUntil).toBe(now + 1000 + SITE_COOLDOWN_MS);
    expect(isSiteInCooldown('broken_cms', now + 1000 + SITE_COOLDOWN_MS + 1)).toBe(false);

    // Disguised empty home response (HTTP 200 with empty categories & list) counts as failure
    const disguisedSite: TvBoxSite = {
      key: 'parked_cms',
      name: '伪装空站',
      type: 1,
      api: 'https://parked.example.com/api.php/provide/vod/',
    };
    const healthySite: TvBoxSite = {
      key: 'good_cms',
      name: '优质活站',
      type: 1,
      api: 'https://good.example.com/api.php/provide/vod/',
    };

    const requestedUrls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const rawUrl = typeof input === 'string' ? input : input.toString();
      const target = new URL(rawUrl, 'https://auvtv.bbroot.com').searchParams.get('url') || rawUrl;
      requestedUrls.push(target);
      if (target.includes('parked.example.com')) {
        return new Response(JSON.stringify({ code: 1, class: [], list: [] }), { status: 200 });
      }
      return new Response(
        JSON.stringify({
          code: 1,
          class: [{ type_id: 1, type_name: '电影' }],
          list: [{ vod_id: 1, vod_name: '三体', vod_pic: '' }],
        }),
        { status: 200 }
      );
    });

    await fetchSiteHome(disguisedSite);
    await fetchSiteHome(disguisedSite);
    expect(isSiteInCooldown('parked_cms')).toBe(true);

    // Aggregate search MUST skip `parked_cms` and `broken_cms` completely (0 network requests to dead sites!)
    requestedUrls.length = 0;
    const hits = await aggregateSearchAcrossSites(
      [disguisedSite, healthySite],
      '三体',
      () => {}
    );
    expect(hits).toHaveLength(1);
    expect(hits[0].siteKey).toBe('good_cms');
    expect(requestedUrls.some((u) => u.includes('parked.example.com'))).toBe(false);

    // Absorbing client-synced siteHealth also merges cooldown state
    mergeSyncedSiteHealth({
      desktop_dead: {
        score: 0,
        avgLatencyMs: 5000,
        cooldownUntil: Date.now() + SITE_COOLDOWN_MS,
        updatedAt: Date.now(),
      },
    });
    expect(isSiteInCooldown('desktop_dead')).toBe(true);

    const partitioned = partitionSitesByHealth([
      disguisedSite,
      healthySite,
      { key: 'desktop_dead', name: '客户端测死源', type: 1, api: 'https://d.example.com/vod' },
    ]);
    expect(partitioned.healthySites.map((s) => s.key)).toEqual(['good_cms']);
    expect(partitioned.cooledDownSites.map((s) => s.key).sort()).toEqual(
      ['desktop_dead', 'parked_cms'].sort()
    );

    // One-click reset restores all circuit breakers
    resetSiteCircuitBreakers();
    expect(isSiteInCooldown('parked_cms')).toBe(false);
    expect(isSiteInCooldown('desktop_dead')).toBe(false);
    expect(getSiteHealth('parked_cms')?.alive).toBe(true);
  });

  it('probes HTTPS M3U8 -> variant -> 1st .ts segment directly (0 CF proxy quota), aborts immediately at 128KB, falls back to /api/proxy on CORS, and filters dead lines', async () => {
    // Verify HLS master & media parser
    const masterM3u8 = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=4000000\nsub/1080p.m3u8\n';
    expect(parseHlsProbeTarget(masterM3u8, 'https://cdn.example.com/vod/master.m3u8')).toEqual({
      kind: 'variant',
      url: 'https://cdn.example.com/vod/sub/1080p.m3u8',
    });

    const mediaM3u8 = '#EXTM3U\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg_0001.ts\n#EXTINF:6.0,\nseg_0002.ts\n';
    expect(parseHlsProbeTarget(mediaM3u8, 'https://cdn.example.com/vod/sub/1080p.m3u8')).toEqual({
      kind: 'segment',
      url: 'https://cdn.example.com/vod/sub/seg_0001.ts',
    });

    let segmentAborted = false;
    let proxyCallsForDirectHttps = 0;
    let rangeHeaderSeen = '';

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input.toString();

      // Case A: Direct HTTPS M3U8 + 512KB segment stream -> must NOT hit /api/proxy and must abort right at 128KB!
      if (url === 'https://direct-cdn.example.com/live/master.m3u8') {
        return new Response(masterM3u8, {
          status: 200,
          headers: { 'Content-Type': 'application/vnd.apple.mpegurl' },
        });
      }
      if (url === 'https://direct-cdn.example.com/live/sub/1080p.m3u8') {
        return new Response(mediaM3u8, {
          status: 200,
          headers: { 'Content-Type': 'application/vnd.apple.mpegurl' },
        });
      }
      if (url === 'https://direct-cdn.example.com/live/sub/seg_0001.ts') {
        const hdrObj = (init?.headers || {}) as Record<string, string>;
        rangeHeaderSeen = hdrObj.Range || hdrObj.range || '';
        init?.signal?.addEventListener('abort', () => {
          segmentAborted = true;
        });
        // Stream 4 chunks of 64KB (256KB total); reader MUST stop & abort after 2 chunks (128KB)!
        let emittedChunks = 0;
        const stream = new ReadableStream<Uint8Array>({
          async pull(controller) {
            await new Promise((r) => setTimeout(r, 12));
            if (emittedChunks >= 4) {
              controller.close();
              return;
            }
            emittedChunks += 1;
            const chunk = new Uint8Array(65_536);
            chunk[0] = 0x47; // MPEG-TS sync byte
            controller.enqueue(chunk);
          },
        });
        return new Response(stream, {
          status: 206,
          headers: { 'Content-Type': 'video/mp2t' },
        });
      }

      // Case B: CORS-blocked HTTPS stream -> direct fetch throws TypeError, `/api/proxy` succeeds
      if (url === 'https://cors-blocked.example.com/movie.mp4') {
        throw new TypeError('Failed to fetch (CORS)');
      }
      if (url.startsWith('/api/proxy') && url.includes('cors-blocked.example.com')) {
        const buf = new Uint8Array(STREAM_PROBE_BYTES);
        buf[0] = 0x00;
        buf[4] = 0x66; // 'ftyp' MP4 binary header
        return new Response(buf, {
          status: 206,
          headers: { 'Content-Type': 'video/mp4' },
        });
      }

      if (url.startsWith('/api/proxy') && url.includes('direct-cdn.example.com')) {
        proxyCallsForDirectHttps += 1;
      }

      // Case C: Dead 404 stream
      return new Response('Not Found', { status: 404 });
    });

    const directProbe = await probeStreamUrl(
      'https://direct-cdn.example.com/live/master.m3u8',
      { siteKey: 'direct_site', bypassCache: true }
    );
    expect(directProbe.alive).toBe(true);
    expect(directProbe.viaDirectFetch).toBe(true);
    expect(proxyCallsForDirectHttps).toBe(0);
    expect(rangeHeaderSeen).toBe('bytes=0-131071');
    expect(directProbe.bytesRead).toBe(STREAM_PROBE_BYTES);
    expect(segmentAborted).toBe(true);
    expect(directProbe.speedKbps).toBeGreaterThan(0);
    expect(directProbe.speedLabel).toMatch(/(?:MB\/s|KB\/s)/);

    const corsFallbackProbe = await probeStreamUrl(
      'https://cors-blocked.example.com/movie.mp4',
      { bypassCache: true }
    );
    expect(corsFallbackProbe.alive).toBe(true);
    expect(corsFallbackProbe.viaDirectFetch).toBe(false);
    expect(corsFallbackProbe.bytesRead).toBe(STREAM_PROBE_BYTES);

    const deadProbe = await probeStreamUrl('https://dead-cdn.example.com/404.m3u8', {
      bypassCache: true,
    });
    expect(deadProbe.alive).toBe(false);
    expect(deadProbe.state).toBe('dead');
    expect(deadProbe.speedKbps).toBe(0);
    expect(deadProbe.speedLabel).toBe('不可用');

    // Verify fastest alive line auto-selection skipping dead line 0
    const mockLines: VodPlayLine[] = [
      { name: '死源线', siteKey: 's0', siteName: 'S0', episodes: [{ name: '第1集', url: 'https://dead-cdn.example.com/404.m3u8' }] },
      { name: '普通线', siteKey: 's1', siteName: 'S1', episodes: [{ name: '第1集', url: 'https://slow.example.com/1.m3u8' }] },
      { name: '极速线', siteKey: 's2', siteName: 'S2', episodes: [{ name: '第1集', url: 'https://fast.example.com/1.m3u8' }] },
    ];
    const map = new Map<number, StreamProbeResult>([
      [0, deadProbe],
      [1, { ...directProbe, speedKbps: 640, speedLabel: '640 KB/s' }],
      [2, { ...directProbe, speedKbps: 4200, speedLabel: '⚡ 4.1 MB/s' }],
    ]);
    expect(selectBestPlayLineIndex(mockLines, map, 0)).toBe(2);
  });
});

describe('4. Anti-Fake-Episode Real Count Algorithm & Background Follow Update Checker', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('strictly filters out 预告/花絮/彩蛋/抢先/片花/特辑/PV/采访/直播 fake episodes', () => {
    expect(isBonusOrPreviewEpisodeName('第16集预告')).toBe(true);
    expect(isBonusOrPreviewEpisodeName('拍摄花絮02')).toBe(true);
    expect(isBonusOrPreviewEpisodeName('番外彩蛋')).toBe(true);
    expect(isBonusOrPreviewEpisodeName('第17集抢先看')).toBe(true);
    expect(isBonusOrPreviewEpisodeName('超长片花')).toBe(true);
    expect(isBonusOrPreviewEpisodeName('幕后制作特辑')).toBe(true);
    expect(isBonusOrPreviewEpisodeName('先导PV')).toBe(true);
    expect(isBonusOrPreviewEpisodeName('PV2')).toBe(true);
    expect(isBonusOrPreviewEpisodeName('主创采访')).toBe(true);
    expect(isBonusOrPreviewEpisodeName('主演陪看直播')).toBe(true);

    expect(isBonusOrPreviewEpisodeName('第15集')).toBe(false);
    expect(isBonusOrPreviewEpisodeName('EP15')).toBe(false);
    expect(isBonusOrPreviewEpisodeName('15')).toBe(false);

    const rawPlayUrl = [
      '第01集$https://example.com/1.m3u8#第02集$https://example.com/2.m3u8#第03集预告$https://example.com/3p.m3u8#花絮特辑$https://example.com/hx.m3u8#终极PV$https://example.com/pv.m3u8',
      '第01集$https://b.example.com/1.m3u8#第02集$https://b.example.com/2.m3u8#第03集$https://b.example.com/3.m3u8#主创采访$https://b.example.com/cf.m3u8#彩蛋抢先$https://b.example.com/cd.m3u8',
    ].join('$$$');

    const parsed = countRealEpisodesFromRawPlayUrl(rawPlayUrl);
    expect(parsed.realCount).toBe(3);
    expect(parsed.latestEpisodeName).toBe('第03集');
  });

  it('ignores fake trailer updates and triggers follow notification only when genuine main-feature episodes increase', async () => {
    const initialDetail: VodDetail = {
      vod_id: '501',
      vod_name: '庆余年 第二季',
      vod_pic: 'https://example.com/qyn2.jpg',
      siteKey: 'site_pref',
      siteName: '首选站',
      playLines: [
        {
          name: '主线',
          siteKey: 'site_pref',
          siteName: '首选站',
          episodes: Array.from({ length: 15 }, (_, i) => ({
            name: `第${String(i + 1).padStart(2, '0')}集`,
            url: `https://example.com/${i + 1}.m3u8`,
          })),
        },
      ],
    };

    const toggled = toggleFollowSeries(initialDetail);
    expect(toggled.followed).toBe(true);
    expect(toggled.record.knownMaxEpisode).toBe(15);
    expect(isSeriesFollowed('【4K】慶餘年 第二季 (2024)')).toBe(true);

    const sites: TvBoxSite[] = [
      { key: 'site_pref', name: '首选站', type: 1, api: 'https://pref.example.com/api.php/provide/vod/' },
      { key: 'site_fast', name: '极速更站', type: 1, api: 'https://fast.example.com/api.php/provide/vod/' },
    ];

    // Round 1: `site_pref` adds 3 fake trailers ("第16集预告", "花絮", "PV"), still only 15 real episodes -> NO false alert!
    let fastSiteHasRealEp16 = false;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const rawUrl = typeof input === 'string' ? input : input.toString();
      const target = new URL(rawUrl, 'https://auvtv.bbroot.com').searchParams.get('url') || rawUrl;

      if (target.includes('wd=')) {
        return new Response(
          JSON.stringify({
            code: 1,
            list: [{ vod_id: 501, vod_name: '庆余年 第二季', vod_pic: 'https://example.com/qyn2.jpg' }],
          }),
          { status: 200 }
        );
      }

      const base15 = Array.from(
        { length: 15 },
        (_, i) => `第${String(i + 1).padStart(2, '0')}集$https://example.com/${i + 1}.m3u8`
      );
      if (target.includes('pref.example.com')) {
        const fakePadded = [
          ...base15,
          '第16集预告$https://example.com/16pre.m3u8',
          '幕后花絮$https://example.com/hx.m3u8',
          '角色采访PV$https://example.com/pv.m3u8',
        ].join('#');
        return new Response(
          JSON.stringify({
            code: 1,
            list: [
              {
                vod_id: 501,
                vod_name: '庆余年 第二季',
                vod_play_from: 'm3u8',
                vod_play_url: fakePadded,
              },
            ],
          }),
          { status: 200 }
        );
      }

      const fastEps = fastSiteHasRealEp16
        ? [
            ...base15,
            '第16集$https://fast.example.com/16.m3u8',
            '第17集抢先片花$https://fast.example.com/17pre.m3u8',
          ]
        : base15;
      return new Response(
        JSON.stringify({
          code: 1,
          list: [
            {
              vod_id: 501,
              vod_name: '庆余年 第二季',
              vod_play_from: 'fastm3u8',
              vod_play_url: fastEps.join('#'),
            },
          ],
        }),
        { status: 200 }
      );
    });

    const round1Notices = await checkFollowedSeriesUpdates(sites, { maxSitesPerItem: 4 });
    expect(round1Notices).toHaveLength(0);
    expect(getFollowedSeries()[0].hasUnreadUpdate).toBe(false);

    // Round 2: `site_fast` publishes real Episode 16 (+ a fake Ep 17 preview) -> must report realCount = 16!
    fastSiteHasRealEp16 = true;
    const round2Notices = await checkFollowedSeriesUpdates(sites, { maxSitesPerItem: 4 });
    expect(round2Notices).toHaveLength(1);
    expect(round2Notices[0].latestEpisodeCount).toBe(16);
    expect(round2Notices[0].latestEpisodeName).toBe('第16集');
    expect(round2Notices[0].bestSiteKey).toBe('site_fast');

    const storedAfterUpdate = getFollowedSeries()[0];
    expect(storedAfterUpdate.hasUnreadUpdate).toBe(true);
    expect(storedAfterUpdate.latestEpisodeCount).toBe(16);

    // Also verify DetailModalView renders the Chinese follow button & toggles follow state
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root: Root = createRoot(container);
    act(() => {
      root.render(
        React.createElement(DetailModalView, {
          detail: initialDetail,
          loading: false,
          onPlayEpisode: vi.fn(),
          onOpenQrLogin: vi.fn(),
          onBack: vi.fn(),
        })
      );
    });

    const followBtn = container.querySelector('[data-testid="detail-follow-btn"]') as HTMLButtonElement;
    expect(followBtn).toBeTruthy();
    expect(followBtn.textContent).toContain('已追更');
    expect(countRealEpisodesFromLines(initialDetail.playLines).realCount).toBe(15);

    act(() => {
      followBtn.click();
    });
    expect(followBtn.textContent).toContain('追更');
    expect(isSeriesFollowed('庆余年 第二季')).toBe(false);

    act(() => root.unmount());
    container.remove();
  });
});

describe('5. Zero-Click Two-Way 6-Digit Netdisk Auto-Sync, Source Conflict & Disconnect on Source Switch', () => {
  beforeEach(() => {
    localStorage.clear();
    setNetdiskSyncStorageAdapterForTest(null);
    disconnectLocalSync({ clearProvider: true });
  });

  afterEach(() => {
    setNetdiskSyncStorageAdapterForTest(null);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('preserves non-empty VOD/Live subscription URLs even when an unconfigured empty device has a newer updatedAt timestamp', () => {
    const configuredOlder: SyncStateV2 = {
      schemaVersion: 2,
      groupId: 'g1',
      version: 1,
      updatedAt: 1_700_000_000_000,
      subscriptions: {
        vodUrl: 'https://example.com/multi-repo.json',
        liveUrl: 'https://example.com/iptv.m3u',
        updatedAt: 1_700_000_000_000,
      },
      devices: [],
      history: [],
      follows: [],
      siteHealth: {},
    };

    const emptyNewer: SyncStateV2 = {
      schemaVersion: 2,
      groupId: 'g1',
      version: 2,
      updatedAt: 1_700_000_999_000,
      subscriptions: {
        vodUrl: '',
        liveUrl: '',
        updatedAt: 1_700_000_999_000,
      },
      devices: [],
      history: [],
      follows: [],
      siteHealth: {},
    };

    const mergedA = mergeSyncStates(configuredOlder, emptyNewer, true);
    expect(mergedA.subscriptions?.vodUrl).toBe('https://example.com/multi-repo.json');
    expect(mergedA.subscriptions?.liveUrl).toBe('https://example.com/iptv.m3u');
    expect(mergedA.subscriptions?.updatedAt).toBe(1_700_000_999_000);

    const mergedB = mergeSyncStates(emptyNewer, configuredOlder, true);
    expect(mergedB.subscriptions?.vodUrl).toBe('https://example.com/multi-repo.json');
    expect(mergedB.subscriptions?.liveUrl).toBe('https://example.com/iptv.m3u');
    expect(mergedB.subscriptions?.updatedAt).toBe(1_700_000_999_000);
  });

  it('automatically resolves multi-repo subscription URLs to the first working child repository', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const rawUrl = typeof input === 'string' ? input : input.toString();
      const target = new URL(rawUrl, 'https://auvtv.bbroot.com').searchParams.get('url') || rawUrl;

      if (target.includes('multi-hub.example.com')) {
        return new Response(
          JSON.stringify({
            urls: [
              { name: '离线子仓', url: 'https://offline-child.example.com/sub.json' },
              { name: '主力精品仓', url: 'https://healthy-child.example.com/sub.json' },
            ],
          }),
          { status: 200 }
        );
      }

      if (target.includes('offline-child.example.com')) {
        return new Response('Gateway Timeout', { status: 504 });
      }

      if (target.includes('healthy-child.example.com')) {
        return new Response(
          JSON.stringify({
            sites: [
              {
                key: 'vod_main',
                name: '主力影视站',
                type: 1,
                api: 'https://cms.example.com/api.php/provide/vod/',
              },
            ],
          }),
          { status: 200 }
        );
      }

      return new Response('Not Found', { status: 404 });
    });

    const resolved = await resolveAutoSubscriptionFromUrl('https://multi-hub.example.com/index.json');
    expect(resolved).not.toBeNull();
    expect(resolved?.activeUrl).toBe('https://healthy-child.example.com/sub.json');
    expect(resolved?.repoName).toBe('主力精品仓');
    expect(resolved?.subscription.sites).toHaveLength(1);
    expect(resolved?.subscription.sites[0].key).toBe('vod_main');
  });

  it('auto-syncs on 6th digit input across 6 OTP boxes, auto-closes host modal within 3s poll, renders peer device row, and unlinks cleanly', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const netdisk = createInMemorySyncNetdisk();
    setNetdiskSyncStorageAdapterForTest(netdisk);

    // Step 1: Device A logs into Quark, selects it, clicks "查看匹配码"
    saveCloudCredentials({ quarkCookie: '__pus=a; __puus=a', quarkNickname: '测试夸克' });
    selectSyncDrive('quark');

    const containerA = document.createElement('div');
    document.body.appendChild(containerA);
    const rootA: Root = createRoot(containerA);

    act(() => {
      rootA.render(React.createElement(MultiDeviceSyncCard, {}));
    });

    await act(async () => {
      (containerA.querySelector('[data-testid="view-pair-code-btn"]') as HTMLButtonElement).click();
    });

    await vi.waitFor(
      () => {
        expect(document.body.querySelector('[data-testid="pair-code-digit-5"]')?.textContent).toMatch(
          /^\d$/
        );
      },
      { timeout: 4000 }
    );

    const generatedCode = Array.from({ length: 6 }, (_, i) =>
      document.body.querySelector(`[data-testid="pair-code-digit-${i}"]`)?.textContent?.trim()
    ).join('');
    expect(generatedCode).toMatch(/^\d{6}$/);

    // Snapshot Device A localStorage
    const deviceAStorage = new Map<string, string>();
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)!;
      deviceAStorage.set(k, localStorage.getItem(k)!);
    }

    // Step 2: Simulate Device B with VOD/Live URLs + watch progress pasting full-width 6 digits into EnterPairingCodeModal
    localStorage.clear();
    saveCloudCredentials({ quarkCookie: '__pus=b; __puus=b', quarkNickname: '测试夸克' });
    selectSyncDrive('quark');
    setActiveSubUrl('https://example.com/device-b-vod.json');
    setActiveLiveUrl('https://example.com/device-b-live.m3u');
    saveWatchProgress({
      vod_id: '777',
      vod_name: '繁花',
      vod_pic: 'https://example.com/fanhua.jpg',
      siteKey: 'site_b',
      siteName: '极速B',
      lineIndex: 0,
      lineName: '主线',
      episodeIndex: 3,
      episodeName: '第04集',
      episodeUrl: 'https://example.com/4.m3u8',
      positionSec: 880,
      durationSec: 2600,
    });

    const deviceBId = getLocalDeviceInfo().deviceId;
    const onClaimPaired = vi.fn();
    const onClaimClose = vi.fn();
    const containerB = document.createElement('div');
    document.body.appendChild(containerB);
    const rootB: Root = createRoot(containerB);

    act(() => {
      rootB.render(
        React.createElement(EnterPairingCodeModal, {
          provider: 'quark',
          onPaired: onClaimPaired,
          onClose: onClaimClose,
        })
      );
    });

    const firstSlot = document.body.querySelector(
      '[data-testid="pair-code-input-0"]'
    ) as HTMLInputElement;
    const fullWidthWithSpaces = `  ${generatedCode
      .split('')
      .map((d) => String.fromCharCode(d.charCodeAt(0) + 0xfee0))
      .join(' ')}  `;

    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      setter?.call(firstSlot, fullWidthWithSpaces);
      firstSlot.dispatchEvent(new Event('input', { bubbles: true }));
    });

    await vi.waitFor(
      () => {
        expect(onClaimPaired).toHaveBeenCalledTimes(1);
      },
      { timeout: 4000 }
    );
    expect(onClaimClose).toHaveBeenCalledTimes(1);

    act(() => rootB.unmount());
    containerB.remove();

    // Step 3: Restore Device A localStorage and advance 3s poll -> Device A auto-closes modal, syncs data, & renders Device B row with "取消关联"!
    localStorage.clear();
    for (const [k, v] of deviceAStorage.entries()) {
      localStorage.setItem(k, v);
    }
    expect(getActiveSubUrl()).toBe('');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(PAIR_WAIT_POLL_INTERVAL_MS + 100);
    });

    await vi.waitFor(
      () => {
        expect(document.body.querySelector('[data-testid="show-pair-code-modal"]')).toBeNull();
      },
      { timeout: 4000 }
    );

    expect(getActiveSubUrl()).toBe('https://example.com/device-b-vod.json');
    expect(getActiveLiveUrl()).toBe('https://example.com/device-b-live.m3u');
    expect(getWatchHistory()).toHaveLength(1);
    expect(getWatchHistory()[0].vod_name).toBe('繁花');

    const toastEl = containerA.querySelector('[data-testid="sync-toast-msg"]');
    expect(toastEl?.textContent).toContain('新设备已关联，数据已自动同步');

    // Peer device row renders with "取消关联" button
    const unlinkBtn = containerA.querySelector(
      `[data-testid="unlink-device-btn-${deviceBId}"]`
    ) as HTMLButtonElement;
    expect(unlinkBtn).toBeTruthy();
    expect(unlinkBtn.textContent).toContain('取消关联');

    await act(async () => {
      unlinkBtn.click();
    });
    await vi.waitFor(() => {
      expect(containerA.querySelector(`[data-testid="sync-device-row-${deviceBId}"]`)).toBeNull();
    });

    act(() => rootA.unmount());
    containerA.remove();
  });

  it('enforces 3-branch source compatibility on claim (prompting overwrite dialog on conflict without tombstones, leaving local intact on cancel)', async () => {
    expect(normalizeSyncSourceUrl('  https://example.com/vod.json///  ')).toBe(
      'https://example.com/vod.json'
    );
    expect(
      classifySyncSourceCompatibility({ vodUrl: '', liveUrl: '' }, { vodUrl: 'https://a.com/v.json', liveUrl: '' })
    ).toBe('either_empty');
    expect(
      classifySyncSourceCompatibility(
        { vodUrl: 'https://a.com/v.json/', liveUrl: '' },
        { vodUrl: 'https://a.com/v.json', liveUrl: 'https://a.com/live.m3u' }
      )
    ).toBe('same_source');
    expect(
      classifySyncSourceCompatibility(
        { vodUrl: 'https://a.com/v1.json', liveUrl: '' },
        { vodUrl: 'https://b.com/v2.json', liveUrl: '' }
      )
    ).toBe('conflict');

    const netdisk = createInMemorySyncNetdisk();
    setNetdiskSyncStorageAdapterForTest(netdisk);

    // Remote Device A creates a pairing code on Quark with remote sources + history + follows
    saveCloudCredentials({ quarkCookie: '__pus=r; __puus=r' });
    selectSyncDrive('quark');
    setActiveSubUrl('https://remote.example.com/vod.json');
    setActiveLiveUrl('https://remote.example.com/live.m3u');
    saveWatchProgress({
      vod_id: 'r1',
      vod_name: '远端大片',
      vod_pic: '',
      siteKey: 'remote_site',
      siteName: '远端站',
      lineIndex: 0,
      lineName: '主线',
      episodeIndex: 1,
      episodeName: '第02集',
      episodeUrl: 'https://remote.example.com/2.m3u8',
      positionSec: 500,
      durationSec: 2400,
    });
    toggleFollowSeries({
      vod_id: 'r2',
      vod_name: '远端追更剧',
      vod_pic: '',
      siteKey: 'remote_site',
      siteName: '远端站',
      playLines: [{ name: 'L1', siteKey: 'remote_site', siteName: '远端站', episodes: [{ name: '第01集', url: 'https://r/1.m3u8' }] }],
    });

    const session = await createPairingCode();

    // Local Device B has DIFFERENT sources (`local-old.json`), local watch history, and local follow
    localStorage.clear();
    saveCloudCredentials({ quarkCookie: '__pus=l; __puus=l' });
    selectSyncDrive('quark');
    setActiveSubUrl('https://local.example.com/old-vod.json');
    setActiveLiveUrl('https://local.example.com/old-live.m3u');
    saveWatchProgress({
      vod_id: 'l1',
      vod_name: '本地旧片',
      vod_pic: '',
      siteKey: 'local_site',
      siteName: '本地站',
      lineIndex: 0,
      lineName: '主线',
      episodeIndex: 0,
      episodeName: '第01集',
      episodeUrl: 'https://local.example.com/1.m3u8',
      positionSec: 120,
      durationSec: 1800,
    });
    toggleFollowSeries({
      vod_id: 'l2',
      vod_name: '本地旧追更',
      vod_pic: '',
      siteKey: 'local_site',
      siteName: '本地站',
      playLines: [{ name: 'L1', siteKey: 'local_site', siteName: '本地站', episodes: [{ name: '第01集', url: 'https://l/1.m3u8' }] }],
    });

    // Round A: Enter code -> conflict dialog appears -> click "取消"
    const onPaired1 = vi.fn();
    const onClose1 = vi.fn();
    const container1 = document.createElement('div');
    document.body.appendChild(container1);
    const root1: Root = createRoot(container1);
    act(() => {
      root1.render(
        React.createElement(EnterPairingCodeModal, {
          provider: 'quark',
          onPaired: onPaired1,
          onClose: onClose1,
        })
      );
    });

    const input1 = document.body.querySelector('[data-testid="pair-code-input-0"]') as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      setter?.call(input1, session.code);
      input1.dispatchEvent(new Event('input', { bubbles: true }));
    });

    await vi.waitFor(() => {
      expect(document.body.querySelector('[data-testid="sync-source-conflict-dialog"]')).toBeTruthy();
    });
    expect(document.body.textContent).toContain('两端片源不一致，无法直接合并');
    expect(getNetdiskSyncConfig().groupId).toBeNull();
    expect(getActiveSubUrl()).toBe('https://local.example.com/old-vod.json');

    act(() => {
      (document.body.querySelector('[data-testid="conflict-cancel-sync-btn"]') as HTMLButtonElement).click();
    });
    expect(onPaired1).not.toHaveBeenCalled();
    expect(onClose1).toHaveBeenCalledTimes(1);
    expect(getNetdiskSyncConfig().groupId).toBeNull();
    expect(getActiveSubUrl()).toBe('https://local.example.com/old-vod.json');
    expect(getWatchHistory().map((h) => h.vod_name)).toEqual(['本地旧片']);
    expect(getFollowedSeries().map((f) => f.title)).toEqual(['本地旧追更']);

    act(() => root1.unmount());
    container1.remove();

    // Round B: Enter same unclaimed code -> conflict dialog -> click "覆盖并关联"
    const onPaired2 = vi.fn();
    const onClose2 = vi.fn();
    const container2 = document.createElement('div');
    document.body.appendChild(container2);
    const root2: Root = createRoot(container2);
    act(() => {
      root2.render(
        React.createElement(EnterPairingCodeModal, {
          provider: 'quark',
          onPaired: onPaired2,
          onClose: onClose2,
        })
      );
    });

    const input2 = document.body.querySelector('[data-testid="pair-code-input-0"]') as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      setter?.call(input2, session.code);
      input2.dispatchEvent(new Event('input', { bubbles: true }));
    });

    await vi.waitFor(() => {
      expect(document.body.querySelector('[data-testid="conflict-overwrite-sync-btn"]')).toBeTruthy();
    });

    await act(async () => {
      (document.body.querySelector('[data-testid="conflict-overwrite-sync-btn"]') as HTMLButtonElement).click();
    });

    await vi.waitFor(() => {
      expect(onPaired2).toHaveBeenCalledTimes(1);
    });

    expect(getNetdiskSyncConfig().groupId).toBe(session.groupId);
    expect(getActiveSubUrl()).toBe('https://remote.example.com/vod.json');
    expect(getActiveLiveUrl()).toBe('https://remote.example.com/live.m3u');
    expect(getWatchHistory().map((h) => h.vod_name)).toEqual(['远端大片']);
    expect(getFollowedSeries().map((f) => f.title)).toEqual(['远端追更剧']);

    // Verify netdisk state was NOT polluted with local old items or tombstones
    const cloudState = JSON.parse(netdisk.files.get(`quark:${SYNC_STATE_FILE_NAME}`)!) as SyncStateV2;
    expect(cloudState.history.map((h) => h.title)).toEqual(['远端大片']);
    expect(cloudState.follows.map((f) => f.title)).toEqual(['远端追更剧']);
    expect(cloudState.devices).toHaveLength(2);

    act(() => root2.unmount());
    container2.remove();
  });

  it('prompts "更换片源将断开本机关联" when changing sources while linked to another device, removes self from netdisk devices[], and never pushes new source to old group', async () => {
    const netdisk = createInMemorySyncNetdisk();
    setNetdiskSyncStorageAdapterForTest(netdisk);

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const rawUrl = typeof input === 'string' ? input : input.toString();
      if (rawUrl.includes('brand-new-vod.example.com')) {
        return new Response(
          JSON.stringify({
            sites: [{ key: 'new_site', name: '新片源站', type: 1, api: 'https://cms.example.com/api' }],
          }),
          { status: 200 }
        );
      }
      return new Response(JSON.stringify({ list: [], class: [] }), { status: 200 });
    });

    // Seed active VOD source + linked group with self + peer TV device on Quark
    saveCloudCredentials({ quarkCookie: '__pus=ok; __puus=ok' });
    selectSyncDrive('quark');
    setActiveSubUrl('https://original.example.com/vod.json');
    const selfDevice = getLocalDeviceInfo();
    const peerDevice = {
      deviceId: 'tv_peer_999',
      name: '客厅电视',
      platform: 'tv' as const,
      pairedAt: Date.now() - 1000,
      lastSeenAt: Date.now(),
    };
    const groupId = 'group_linked_test_1';
    const initialState: SyncStateV2 = {
      schemaVersion: 2,
      groupId,
      version: 3,
      updatedAt: Date.now(),
      subscriptions: {
        vodUrl: 'https://original.example.com/vod.json',
        liveUrl: '',
        updatedAt: Date.now(),
      },
      devices: [selfDevice, peerDevice],
      history: [],
      follows: [],
      siteHealth: {},
    };
    netdisk.files.set(`quark:${SYNC_STATE_FILE_NAME}`, JSON.stringify(initialState));
    localStorage.setItem(
      'tvbox.netdisk_sync_config.v2',
      JSON.stringify({
        ...getNetdiskSyncConfig(),
        syncDriveProvider: 'quark',
        groupId,
        devices: [selfDevice, peerDevice],
      })
    );
    expect(hasLinkedOtherDevices()).toBe(true);

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root: Root = createRoot(container);

    await act(async () => {
      root.render(React.createElement(App));
    });

    const sourceBtn = container.querySelector('[data-testid="current-source-btn"]') as HTMLButtonElement;
    act(() => {
      sourceBtn.click();
    });

    const urlInput = document.body.querySelector('[data-testid="config-url-input"]') as HTMLInputElement;
    const submitBtn = document.body.querySelector('[data-testid="config-submit-btn"]') as HTMLButtonElement;
    expect(urlInput).toBeTruthy();

    act(() => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      setter?.call(urlInput, 'https://brand-new-vod.example.com/vod.json');
      urlInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => {
      submitBtn.click();
    });

    const disconnectModal = document.body.querySelector('[data-testid="source-change-disconnect-modal"]');
    expect(disconnectModal).toBeTruthy();
    expect(disconnectModal?.textContent).toContain('更换片源将断开本机关联');

    // Clicking "取消" keeps original source & group linkage intact
    act(() => {
      (document.body.querySelector('[data-testid="source-change-cancel-btn"]') as HTMLButtonElement).click();
    });
    expect(getNetdiskSyncConfig().groupId).toBe(groupId);
    expect(getActiveSubUrl()).toBe('https://original.example.com/vod.json');

    // Submit again and click "断开关联并换源"
    act(() => {
      submitBtn.click();
    });
    await act(async () => {
      (document.body.querySelector('[data-testid="source-change-confirm-btn"]') as HTMLButtonElement).click();
    });

    await vi.waitFor(() => {
      expect(getActiveSubUrl()).toBe('https://brand-new-vod.example.com/vod.json');
    });

    expect(getNetdiskSyncConfig().groupId).toBeNull();
    expect(hasLinkedOtherDevices()).toBe(false);

    // Verify netdisk state removed ONLY selfDevice and NEVER pushed brand-new-vod.example.com!
    await vi.waitFor(() => {
      const updated = JSON.parse(netdisk.files.get(`quark:${SYNC_STATE_FILE_NAME}`)!) as SyncStateV2;
      expect(updated.devices.map((d) => d.deviceId)).toEqual(['tv_peer_999']);
      expect(updated.subscriptions?.vodUrl).toBe('https://original.example.com/vod.json');
    });

    act(() => root.unmount());
    container.remove();
  });
});
