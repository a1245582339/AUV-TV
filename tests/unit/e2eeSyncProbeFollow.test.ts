// @vitest-environment jsdom
import nodeCrypto from 'node:crypto';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DetailModalView } from '../../src/components/DetailModalView';
import {
  MultiDeviceSyncCard,
  MultiDeviceSyncModal,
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
  saveWatchProgress,
  setActiveLiveUrl,
  setActiveSubUrl,
} from '../../src/storage/localStore';
import {
  base64UrlNoPadDecode,
  base64UrlNoPadEncode,
  buildLocalSyncState,
  claimPairingCode,
  classifySyncSourceCompatibility,
  computeBoxAuthHeader,
  computePairingCodeHash,
  createPairingCode,
  decryptAes256GcmV1WithCryptoKey,
  decryptWithMasterKey,
  DEFAULT_SYNC_API_BASE,
  derivePairingAesKey,
  disconnectLocalSync,
  encryptAes256GcmV1WithCryptoKey,
  encryptWithMasterKey,
  generateSixDigitPairingCode,
  generateSyncCredentials,
  getSyncCredentials,
  getSyncRuntimeMeta,
  isValidSixDigitPairingCode,
  mergeSyncStates,
  normalizeSyncSourceUrl,
  pushSyncStateToBox,
  type SyncStateV1,
} from '../../src/sync/e2eeSync';
import { App } from '../../src/App';
import type { TvBoxSite, VodDetail, VodPlayLine } from '../../src/types/tvbox';
import {
  countRealEpisodesFromLines,
  countRealEpisodesFromRawPlayUrl,
  isBonusOrPreviewEpisodeName,
  normalizeMediaTitle,
} from '../../src/utils/mediaTitle';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

describe('1. 6-Digit Pairing & AES-256-GCM E2EE Interop (WebCrypto <-> Rust Core Standard Vectors)', () => {
  beforeEach(() => {
    localStorage.clear();
    disconnectLocalSync();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('produces RFC 4648 URL-safe base64 without padding and validates 6-digit pairing codes', () => {
    const sample = new Uint8Array([251, 255, 254, 1, 2, 3, 248]);
    const encoded = base64UrlNoPadEncode(sample);
    expect(encoded).not.toContain('=');
    expect(encoded).not.toContain('+');
    expect(encoded).not.toContain('/');
    expect(Array.from(base64UrlNoPadDecode(encoded))).toEqual(Array.from(sample));

    expect(isValidSixDigitPairingCode('583921')).toBe(true);
    expect(isValidSixDigitPairingCode('123456')).toBe(false);
    expect(isValidSixDigitPairingCode('654321')).toBe(false);
    expect(isValidSixDigitPairingCode('888888')).toBe(false);
    expect(isValidSixDigitPairingCode('012345')).toBe(false);
    expect(isValidSixDigitPairingCode('99999')).toBe(false);

    for (let i = 0; i < 30; i++) {
      const generated = generateSixDigitPairingCode();
      expect(isValidSixDigitPairingCode(generated)).toBe(true);
    }
  });

  it('interoperates byte-for-byte with raw AES-256-GCM + PBKDF2-HMAC-SHA256(100_000) reference implementation', async () => {
    const creds = generateSyncCredentials();
    expect(creds.boxId).toMatch(/^[0-9a-f]{32}$/);
    expect(base64UrlNoPadDecode(creds.masterKey).byteLength).toBe(32);

    // Reference X-Box-Auth & codeHash check against node:crypto SHA-256
    const expectedAuth = nodeCrypto
      .createHash('sha256')
      .update(`auv-auth-v1:${creds.masterKey}`, 'utf8')
      .digest('hex');
    expect(await computeBoxAuthHeader(creds.masterKey)).toBe(expectedAuth);

    const code = '583921';
    const expectedCodeHash = nodeCrypto
      .createHash('sha256')
      .update(`auv-pair-v1:${code}`, 'utf8')
      .digest('hex');
    expect(await computePairingCodeHash(code)).toBe(expectedCodeHash);

    // Encrypt in WebCrypto -> Decrypt in independent node:crypto (simulating rust-core `aes-gcm` + `pbkdf2`)
    const rawSalt = new Uint8Array(nodeCrypto.randomBytes(16));
    const webPairKey = await derivePairingAesKey(code, rawSalt, 100_000);
    const payloadJson = JSON.stringify({ boxId: creds.boxId, masterKey: creds.masterKey });
    const envelope = await encryptAes256GcmV1WithCryptoKey(webPairKey, payloadJson);

    expect(envelope.startsWith('v1.')).toBe(true);
    const [ver, ivB64, ctTagB64] = envelope.split('.');
    expect(ver).toBe('v1');

    const rustDerivedKey = nodeCrypto.pbkdf2Sync(
      Buffer.from(code, 'utf8'),
      Buffer.from(rawSalt),
      100_000,
      32,
      'sha256'
    );
    const ivBuf = Buffer.from(base64UrlNoPadDecode(ivB64));
    const ctWithTag = Buffer.from(base64UrlNoPadDecode(ctTagB64));
    const ciphertextOnly = ctWithTag.subarray(0, ctWithTag.length - 16);
    const authTag = ctWithTag.subarray(ctWithTag.length - 16);

    const decipher = nodeCrypto.createDecipheriv('aes-256-gcm', rustDerivedKey, ivBuf);
    decipher.setAuthTag(authTag);
    const rustDecrypted = Buffer.concat([
      decipher.update(ciphertextOnly),
      decipher.final(),
    ]).toString('utf8');
    expect(JSON.parse(rustDecrypted)).toEqual({
      boxId: creds.boxId,
      masterKey: creds.masterKey,
    });

    // Reverse direction: Encrypt in node:crypto (simulating rust-core) -> Decrypt in WebCrypto
    const rustMasterRaw = Buffer.from(base64UrlNoPadDecode(creds.masterKey));
    const rustIv = nodeCrypto.randomBytes(12);
    const cipher = nodeCrypto.createCipheriv('aes-256-gcm', rustMasterRaw, rustIv);
    const sampleState = JSON.stringify({ schemaVersion: 1, updatedAt: 1735000000000, history: [], follows: [], siteHealth: {} });
    const encPart = Buffer.concat([cipher.update(sampleState, 'utf8'), cipher.final()]);
    const tagPart = cipher.getAuthTag();
    const rustEnvelope = `v1.${base64UrlNoPadEncode(new Uint8Array(rustIv))}.${base64UrlNoPadEncode(
      new Uint8Array(Buffer.concat([encPart, tagPart]))
    )}`;

    const webDecrypted = await decryptWithMasterKey(creds.masterKey, rustEnvelope);
    expect(webDecrypted).toBe(sampleState);
    expect(await decryptAes256GcmV1WithCryptoKey(webPairKey, envelope)).toBe(payloadJson);

    // Master key roundtrip
    const webBoxCt = await encryptWithMasterKey(creds.masterKey, sampleState);
    expect(await decryptWithMasterKey(creds.masterKey, webBoxCt)).toBe(sampleState);
  });

  it('handles 409 collision retry on createPairingCode, claims on Device B, merges state, and stays silent on 429/offline', async () => {
    // Mock in-memory sync server matching sync.auvtv.ccwu.cc contract
    const boxes = new Map<string, { authHeader: string; version: number; updatedAt: number; ciphertext: string }>();
    const pairs = new Map<string, { salt: string; encryptedCredentials: string; expiresAt: number }>();
    let injectedFirst409 = false;

    const mockServerFetch: typeof fetch = vi.fn(async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      const method = (init?.method || 'GET').toUpperCase();
      const headers = new Headers(init?.headers);

      if (url.pathname === '/v1/pair/create' && method === 'POST') {
        const body = JSON.parse(String(init?.body || '{}'));
        if (!injectedFirst409) {
          injectedFirst409 = true;
          return new Response(JSON.stringify({ ok: false, error: 'CODE_COLLISION' }), { status: 409 });
        }
        const expiresAt = Date.now() + (body.ttlSec || 600) * 1000;
        pairs.set(body.codeHash, {
          salt: body.salt,
          encryptedCredentials: body.encryptedCredentials,
          expiresAt,
        });
        return new Response(JSON.stringify({ ok: true, expiresAt }), { status: 200 });
      }

      if (url.pathname === '/v1/pair/claim' && method === 'POST') {
        const body = JSON.parse(String(init?.body || '{}'));
        const entry = pairs.get(body.codeHash);
        if (!entry) {
          return new Response(JSON.stringify({ ok: false, error: 'CODE_NOT_FOUND_OR_EXPIRED' }), {
            status: 404,
          });
        }
        pairs.delete(body.codeHash); // Burn after reading
        return new Response(
          JSON.stringify({
            ok: true,
            salt: entry.salt,
            encryptedCredentials: entry.encryptedCredentials,
          }),
          { status: 200 }
        );
      }

      const boxMatch = url.pathname.match(/^\/v1\/box\/([0-9a-f]{32})$/);
      if (boxMatch) {
        const boxId = boxMatch[1];
        const auth = headers.get('X-Box-Auth') || '';
        if (method === 'PUT') {
          const body = JSON.parse(String(init?.body || '{}'));
          const prev = boxes.get(boxId);
          if (prev && prev.authHeader !== auth) {
            return new Response(JSON.stringify({ ok: false }), { status: 403 });
          }
          const version = (prev?.version || 0) + 1;
          boxes.set(boxId, {
            authHeader: auth,
            version,
            updatedAt: body.updatedAt,
            ciphertext: body.ciphertext,
          });
          return new Response(
            JSON.stringify({ ok: true, version, updatedAt: body.updatedAt }),
            { status: 200 }
          );
        }
        if (method === 'GET') {
          const existing = boxes.get(boxId);
          if (!existing) {
            return new Response(JSON.stringify({ ok: false, error: 'BOX_NOT_FOUND' }), {
              status: 404,
            });
          }
          if (existing.authHeader !== auth) {
            return new Response(JSON.stringify({ ok: false }), { status: 403 });
          }
          const sinceVer = Number(url.searchParams.get('sinceVersion') || '0');
          if (sinceVer > 0 && sinceVer === existing.version) {
            return new Response(
              JSON.stringify({
                ok: true,
                notModified: true,
                version: existing.version,
                updatedAt: existing.updatedAt,
              }),
              { status: 200 }
            );
          }
          return new Response(
            JSON.stringify({
              ok: true,
              notModified: false,
              version: existing.version,
              updatedAt: existing.updatedAt,
              ciphertext: existing.ciphertext,
            }),
            { status: 200 }
          );
        }
      }

      return new Response('Not Found', { status: 404 });
    });

    // Device A: configure VOD/Live URLs, watch progress, and follow a drama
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

    const session = await createPairingCode({
      apiBase: DEFAULT_SYNC_API_BASE,
      fetchImpl: mockServerFetch,
    });
    expect(injectedFirst409).toBe(true); // Proves 409 collision retry worked
    expect(session.code).toMatch(/^\d{6}$/);
    expect(session.qrPayload).toBe(`auvsync://pair?code=${session.code}`);
    const deviceACreds = getSyncCredentials()!;
    expect(deviceACreds.boxId).toBe(session.boxId);

    // Simulate Device B (fresh empty localStorage, except one distinct local watch item)
    localStorage.clear();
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

    const claimed = await claimPairingCode(` ${session.code.slice(0, 3)} ${session.code.slice(3)} `, {
      fetchImpl: mockServerFetch,
    });
    expect(claimed.creds.boxId).toBe(deviceACreds.boxId);
    expect(claimed.creds.masterKey).toBe(deviceACreds.masterKey);

    // Subscriptions, Watch History (merged 2 items!), and Followed Series (knownMaxEpisode=2) are all synced!
    expect(getActiveSubUrl()).toBe('https://example.com/vod-a.json');
    expect(getActiveLiveUrl()).toBe('https://example.com/live-a.m3u');
    expect(getWatchHistory().map((h) => normalizeMediaTitle(h.vod_name)).sort()).toEqual(
      ['庆余年第二季', '漫长的季节'].sort()
    );
    const followsOnB = getFollowedSeries();
    expect(followsOnB).toHaveLength(1);
    expect(followsOnB[0].knownMaxEpisode).toBe(2);

    // Claiming the same code again must fail with 404 (burn-after-reading)
    await expect(
      claimPairingCode(session.code, { fetchImpl: mockServerFetch })
    ).rejects.toThrow(/不存在或已过期/);

    // Simulate 429 rate-limit during push -> quietly marks dirty=true without throwing
    const rateLimitedPush = await pushSyncStateToBox(claimed.creds, buildLocalSyncState(), {
      fetchImpl: async () => new Response(JSON.stringify({ ok: false }), { status: 429 }),
    });
    expect(rateLimitedPush.ok).toBe(false);
    expect(rateLimitedPush.rateLimitedOrOffline).toBe(true);
    expect(getSyncRuntimeMeta().dirty).toBe(true);
  });

  it('MultiDeviceSyncModal protects against drag-out backdrop accidental closes', () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root: Root = createRoot(container);
    const onClose = vi.fn();

    act(() => {
      root.render(
        React.createElement(MultiDeviceSyncModal, {
          initialTab: 'claim',
          syncSourcesEnabled: true,
          onToggleSyncSources: vi.fn(),
          onPaired: vi.fn(),
          onClose,
        })
      );
    });

    const backdrop = document.body.querySelector(
      '[data-testid="multi-device-sync-modal"]'
    ) as HTMLElement;
    const input = document.body.querySelector(
      '[data-testid="claim-pair-code-input"]'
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

    const local: SyncStateV1 = {
      schemaVersion: 1,
      updatedAt: 2000,
      subscriptions: {
        vodUrl: 'https://example.com/local.json',
        liveUrl: '',
        updatedAt: 1500,
      },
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

    const remote: SyncStateV1 = {
      schemaVersion: 1,
      updatedAt: 2500,
      subscriptions: {
        vodUrl: 'https://example.com/remote-newer.json',
        liveUrl: 'https://example.com/live.m3u',
        updatedAt: 2400,
      },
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

describe('5. Zero-Click Two-Way 6-Digit Auto-Sync, Empty-Device Timestamp Guard & Multi-Repo Auto-Load', () => {
  beforeEach(() => {
    localStorage.clear();
    disconnectLocalSync();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('preserves non-empty VOD/Live subscription URLs even when an unconfigured empty device has a newer updatedAt timestamp', () => {
    const configuredOlder: SyncStateV1 = {
      schemaVersion: 1,
      updatedAt: 1_700_000_000_000,
      subscriptions: {
        vodUrl: 'https://example.com/multi-repo.json',
        liveUrl: 'https://example.com/iptv.m3u',
        updatedAt: 1_700_000_000_000,
      },
      history: [],
      follows: [],
      siteHealth: {},
    };

    const emptyNewer: SyncStateV1 = {
      schemaVersion: 1,
      updatedAt: 1_700_000_999_000,
      subscriptions: {
        vodUrl: '',
        liveUrl: '',
        updatedAt: 1_700_000_999_000,
      },
      history: [],
      follows: [],
      siteHealth: {},
    };

    // Case A: Configured device (local) merges with freshly booted empty device (remote)
    const mergedA = mergeSyncStates(configuredOlder, emptyNewer, true);
    expect(mergedA.subscriptions?.vodUrl).toBe('https://example.com/multi-repo.json');
    expect(mergedA.subscriptions?.liveUrl).toBe('https://example.com/iptv.m3u');
    expect(mergedA.subscriptions?.updatedAt).toBe(1_700_000_999_000);

    // Case B: Freshly booted empty device (local) merges with configured device (remote)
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

  it('auto-syncs on 6th digit input (including full-width/pasted codes) and auto-closes creator modal with toast within 2.5s when remote device connects', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });

    const boxes = new Map<
      string,
      { authHeader: string; version: number; updatedAt: number; ciphertext: string }
    >();
    const pairs = new Map<
      string,
      { salt: string; encryptedCredentials: string; expiresAt: number }
    >();

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      const method = (init?.method || 'GET').toUpperCase();
      const headers = new Headers(init?.headers);

      if (url.pathname === '/v1/pair/create' && method === 'POST') {
        const body = JSON.parse(String(init?.body || '{}'));
        const expiresAt = Date.now() + 600_000;
        pairs.set(body.codeHash, {
          salt: body.salt,
          encryptedCredentials: body.encryptedCredentials,
          expiresAt,
        });
        return new Response(JSON.stringify({ ok: true, expiresAt }), { status: 200 });
      }

      if (url.pathname === '/v1/pair/claim' && method === 'POST') {
        const body = JSON.parse(String(init?.body || '{}'));
        const entry = pairs.get(body.codeHash);
        if (!entry) {
          return new Response(JSON.stringify({ ok: false }), { status: 404 });
        }
        pairs.delete(body.codeHash);
        return new Response(
          JSON.stringify({
            ok: true,
            salt: entry.salt,
            encryptedCredentials: entry.encryptedCredentials,
          }),
          { status: 200 }
        );
      }

      const boxMatch = url.pathname.match(/^\/v1\/box\/([0-9a-f]{32})$/);
      if (boxMatch) {
        const boxId = boxMatch[1];
        const auth = headers.get('X-Box-Auth') || '';
        if (method === 'PUT') {
          const body = JSON.parse(String(init?.body || '{}'));
          const prev = boxes.get(boxId);
          const version = (prev?.version || 0) + 1;
          boxes.set(boxId, {
            authHeader: auth,
            version,
            updatedAt: body.updatedAt,
            ciphertext: body.ciphertext,
          });
          return new Response(
            JSON.stringify({ ok: true, version, updatedAt: body.updatedAt }),
            { status: 200 }
          );
        }
        if (method === 'GET') {
          const existing = boxes.get(boxId);
          if (!existing) return new Response(JSON.stringify({ ok: false }), { status: 404 });
          const sinceVer = Number(url.searchParams.get('sinceVersion') || '0');
          if (sinceVer > 0 && sinceVer === existing.version) {
            return new Response(
              JSON.stringify({
                ok: true,
                notModified: true,
                version: existing.version,
                updatedAt: existing.updatedAt,
              }),
              { status: 200 }
            );
          }
          return new Response(
            JSON.stringify({
              ok: true,
              notModified: false,
              version: existing.version,
              updatedAt: existing.updatedAt,
              ciphertext: existing.ciphertext,
            }),
            { status: 200 }
          );
        }
      }

      return new Response('Not Found', { status: 404 });
    });

    // Step 1: Fresh unconfigured Device A clicks "连接设备" -> switches to "生成接力码" tab
    const containerA = document.createElement('div');
    document.body.appendChild(containerA);
    const rootA: Root = createRoot(containerA);

    act(() => {
      rootA.render(React.createElement(MultiDeviceSyncCard, { variant: 'settings' }));
    });

    const openModalBtn = containerA.querySelector(
      '[data-testid="open-sync-modal-btn"]'
    ) as HTMLButtonElement;
    expect(openModalBtn.textContent).toContain('连接设备');
    await act(async () => {
      openModalBtn.click();
    });

    // Default tab when unconnected must be "输入接力码" (claim)
    const claimTabBtn = document.body.querySelector(
      '[data-testid="sync-tab-claim"]'
    ) as HTMLButtonElement;
    const createTabBtn = document.body.querySelector(
      '[data-testid="sync-tab-create"]'
    ) as HTMLButtonElement;
    expect(claimTabBtn.getAttribute('aria-selected')).toBe('true');

    await act(async () => {
      createTabBtn.click();
    });

    await vi.waitFor(
      () => {
        expect(document.body.querySelector('[data-testid="pair-code-digits"]')).toBeTruthy();
      },
      { timeout: 4000 }
    );

    const digitsEl = document.body.querySelector('[data-testid="pair-code-digits"]') as HTMLElement;
    const generatedCode = (digitsEl.textContent || '').replace(/\D+/g, '');
    expect(generatedCode).toMatch(/^\d{6}$/);
    const deviceABoxId = getSyncCredentials()!.boxId;
    expect(getSyncRuntimeMeta().lastVersion).toBe(1);

    // Snapshot Device A's localStorage so we can simulate Device B claiming on another machine,
    // then restore Device A's storage before firing the 2.5s poll timer!
    const deviceAStorage = new Map<string, string>();
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)!;
      deviceAStorage.set(k, localStorage.getItem(k)!);
    }

    // Step 2: Simulate Device B (already has VOD URL + watch progress) typing/pasting full-width 6 digits
    localStorage.clear();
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

    const onClaimPaired = vi.fn();
    const onClaimClose = vi.fn();
    const containerB = document.createElement('div');
    document.body.appendChild(containerB);
    const rootB: Root = createRoot(containerB);

    act(() => {
      rootB.render(
        React.createElement(MultiDeviceSyncModal, {
          initialTab: 'claim',
          syncSourcesEnabled: true,
          onToggleSyncSources: vi.fn(),
          onPaired: onClaimPaired,
          onClose: onClaimClose,
        })
      );
    });

    const claimInputs = document.body.querySelectorAll('[data-testid="claim-pair-code-input"]');
    const claimInput = claimInputs[claimInputs.length - 1] as HTMLInputElement;
    // Convert digits to full-width Unicode digits with spaces to verify IME/paste normalization + auto-submit!
    const fullWidthWithSpaces = `  ${generatedCode
      .split('')
      .map((d) => String.fromCharCode(d.charCodeAt(0) + 0xfee0))
      .join(' ')}  `;

    await act(async () => {
      const nativeValueSetter = Object.getOwnPropertyDescriptor(
        window.HTMLInputElement.prototype,
        'value'
      )?.set;
      nativeValueSetter?.call(claimInput, fullWidthWithSpaces);
      claimInput.dispatchEvent(new Event('input', { bubbles: true }));
    });

    await vi.waitFor(
      () => {
        expect(onClaimPaired).toHaveBeenCalledWith('claimed');
      },
      { timeout: 4000 }
    );
    expect(onClaimClose).toHaveBeenCalledTimes(1);
    expect(boxes.get(deviceABoxId)?.version).toBe(2);

    act(() => rootB.unmount());
    containerB.remove();

    // Step 3: Restore Device A's localStorage and advance timer by 2.5s -> Device A must auto-pull,
    // apply Device B's VOD/Live URLs + Watch History, auto-close its pairing modal, and toast!
    localStorage.clear();
    for (const [k, v] of deviceAStorage.entries()) {
      localStorage.setItem(k, v);
    }
    expect(getActiveSubUrl()).toBe('');

    await act(async () => {
      vi.advanceTimersByTime(2600);
    });

    await vi.waitFor(
      () => {
        expect(document.body.querySelector('[data-testid="multi-device-sync-modal"]')).toBeNull();
      },
      { timeout: 4000 }
    );

    expect(getActiveSubUrl()).toBe('https://example.com/device-b-vod.json');
    expect(getActiveLiveUrl()).toBe('https://example.com/device-b-live.m3u');
    expect(getWatchHistory()).toHaveLength(1);
    expect(getWatchHistory()[0].vod_name).toBe('繁花');
    expect(document.body.querySelector('[data-testid="multi-device-sync-modal"]')).toBeNull();

    const toastEl = containerA.querySelector('[data-testid="sync-toast-msg"]');
    expect(toastEl?.textContent).toContain('新设备已连接，数据已自动同步');

    // Connected card now shows "添加设备" + "⋯" menu with red "断开本机同步"
    expect(
      (containerA.querySelector('[data-testid="open-sync-modal-btn"]') as HTMLElement).textContent
    ).toContain('添加设备');
    const moreBtn = containerA.querySelector(
      '[data-testid="sync-more-menu-btn"]'
    ) as HTMLButtonElement;
    expect(moreBtn).toBeTruthy();
    act(() => {
      moreBtn.click();
    });
    const disconnectBtn = containerA.querySelector(
      '[data-testid="disconnect-sync-btn"]'
    ) as HTMLButtonElement;
    expect(disconnectBtn.textContent).toContain('断开本机同步');
    act(() => {
      disconnectBtn.click();
    });
    expect(getSyncCredentials()).toBeNull();

    act(() => rootA.unmount());
    containerA.remove();
  });

  it('enforces 3-branch source compatibility on claim (prompting overwrite dialog on conflict without tombstones, leaving local intact on cancel)', async () => {
    // 1. Direct unit check of 3-branch classifier & trailing slash normalization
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

    // 2. End-to-end UI flow for Branch 3 conflict: Cancel vs Overwrite
    const boxes = new Map<
      string,
      { authHeader: string; version: number; updatedAt: number; ciphertext: string }
    >();
    const pairs = new Map<
      string,
      { salt: string; encryptedCredentials: string; expiresAt: number }
    >();

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      const method = (init?.method || 'GET').toUpperCase();
      const headers = new Headers(init?.headers);

      if (url.pathname === '/v1/pair/create' && method === 'POST') {
        const body = JSON.parse(String(init?.body || '{}'));
        const expiresAt = Date.now() + 600_000;
        pairs.set(body.codeHash, {
          salt: body.salt,
          encryptedCredentials: body.encryptedCredentials,
          expiresAt,
        });
        return new Response(JSON.stringify({ ok: true, expiresAt }), { status: 200 });
      }
      if (url.pathname === '/v1/pair/claim' && method === 'POST') {
        const body = JSON.parse(String(init?.body || '{}'));
        const entry = pairs.get(body.codeHash);
        if (!entry) return new Response(JSON.stringify({ ok: false }), { status: 404 });
        pairs.delete(body.codeHash);
        return new Response(
          JSON.stringify({
            ok: true,
            salt: entry.salt,
            encryptedCredentials: entry.encryptedCredentials,
          }),
          { status: 200 }
        );
      }
      const boxMatch = url.pathname.match(/^\/v1\/box\/([0-9a-f]{32})$/);
      if (boxMatch) {
        const boxId = boxMatch[1];
        const auth = headers.get('X-Box-Auth') || '';
        if (method === 'PUT') {
          const body = JSON.parse(String(init?.body || '{}'));
          const prev = boxes.get(boxId);
          const version = (prev?.version || 0) + 1;
          boxes.set(boxId, {
            authHeader: auth,
            version,
            updatedAt: body.updatedAt,
            ciphertext: body.ciphertext,
          });
          return new Response(
            JSON.stringify({ ok: true, version, updatedAt: body.updatedAt }),
            { status: 200 }
          );
        }
        if (method === 'GET') {
          const existing = boxes.get(boxId);
          if (!existing) return new Response(JSON.stringify({ ok: false }), { status: 404 });
          return new Response(
            JSON.stringify({
              ok: true,
              notModified: false,
              version: existing.version,
              updatedAt: existing.updatedAt,
              ciphertext: existing.ciphertext,
            }),
            { status: 200 }
          );
        }
      }
      return new Response('Not Found', { status: 404 });
    });

    // Remote Device A creates two pairing codes on a box configured with `remote-vod.json` +《远端大片》+《远端追更》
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

    const session1 = await createPairingCode();
    const session2 = await createPairingCode();
    const remoteCreds = getSyncCredentials()!;

    // Switch to Local Device B with DIFFERENT sources (`local-old.json`), local watch history《本地旧片》, local follow《本地旧追更》
    localStorage.clear();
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

    // Round A: Claim `session1.code` -> conflict dialog pops up -> click "取消同步"
    const onPaired1 = vi.fn();
    const onClose1 = vi.fn();
    const container1 = document.createElement('div');
    document.body.appendChild(container1);
    const root1: Root = createRoot(container1);
    act(() => {
      root1.render(
        React.createElement(MultiDeviceSyncModal, {
          initialTab: 'claim',
          onPaired: onPaired1,
          onClose: onClose1,
        })
      );
    });

    const input1 = document.body.querySelector('[data-testid="claim-pair-code-input"]') as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      setter?.call(input1, session1.code);
      input1.dispatchEvent(new Event('input', { bubbles: true }));
    });

    await vi.waitFor(() => {
      expect(document.body.querySelector('[data-testid="sync-source-conflict-dialog"]')).toBeTruthy();
    });
    expect(document.body.textContent).toContain('两端片源不一致，无法直接合并');
    // Before confirmation, local credentials and data MUST remain untouched!
    expect(getSyncCredentials()).toBeNull();
    expect(getActiveSubUrl()).toBe('https://local.example.com/old-vod.json');

    const cancelBtn = document.body.querySelector('[data-testid="conflict-cancel-sync-btn"]') as HTMLButtonElement;
    act(() => {
      cancelBtn.click();
    });
    expect(onPaired1).not.toHaveBeenCalled();
    expect(onClose1).toHaveBeenCalledTimes(1);
    expect(getSyncCredentials()).toBeNull();
    expect(getActiveSubUrl()).toBe('https://local.example.com/old-vod.json');
    expect(getWatchHistory().map((h) => h.vod_name)).toEqual(['本地旧片']);
    expect(getFollowedSeries().map((f) => f.title)).toEqual(['本地旧追更']);

    act(() => root1.unmount());
    container1.remove();

    // Round B: Claim `session2.code` -> conflict dialog pops up -> click "覆盖本机并同步"
    const onPaired2 = vi.fn();
    const onClose2 = vi.fn();
    const container2 = document.createElement('div');
    document.body.appendChild(container2);
    const root2: Root = createRoot(container2);
    act(() => {
      root2.render(
        React.createElement(MultiDeviceSyncModal, {
          initialTab: 'claim',
          onPaired: onPaired2,
          onClose: onClose2,
        })
      );
    });

    const input2 = document.body.querySelector('[data-testid="claim-pair-code-input"]') as HTMLInputElement;
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      setter?.call(input2, session2.code);
      input2.dispatchEvent(new Event('input', { bubbles: true }));
    });

    await vi.waitFor(() => {
      expect(document.body.querySelector('[data-testid="conflict-overwrite-sync-btn"]')).toBeTruthy();
    });

    const overwriteBtn = document.body.querySelector(
      '[data-testid="conflict-overwrite-sync-btn"]'
    ) as HTMLButtonElement;
    await act(async () => {
      overwriteBtn.click();
    });

    await vi.waitFor(() => {
      expect(onPaired2).toHaveBeenCalledWith('claimed');
    });

    // Local device is 100% overwritten by remote sources, history, and follows (0 local old items, 0 tombstones)
    expect(getSyncCredentials()?.boxId).toBe(remoteCreds.boxId);
    expect(getActiveSubUrl()).toBe('https://remote.example.com/vod.json');
    expect(getActiveLiveUrl()).toBe('https://remote.example.com/live.m3u');
    expect(getWatchHistory().map((h) => h.vod_name)).toEqual(['远端大片']);
    expect(getFollowedSeries().map((f) => f.title)).toEqual(['远端追更剧']);

    // Verify cloud box was NOT polluted with local old items or tombstones
    const cloudDecrypted = JSON.parse(
      await decryptWithMasterKey(remoteCreds.masterKey, boxes.get(remoteCreds.boxId)!.ciphertext)
    ) as SyncStateV1;
    expect(cloudDecrypted.history.map((h) => h.title)).toEqual(['远端大片']);
    expect(cloudDecrypted.follows.map((f) => f.title)).toEqual(['远端追更剧']);

    act(() => root2.unmount());
    container2.remove();
  });

  it('prompts "更换片源将断开本机同步" when changing sources while synced, disconnects locally first, and never pushes new source to old box', async () => {
    let boxPutCount = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const rawUrl = typeof input === 'string' ? input : input.toString();
      const method = (init?.method || 'GET').toUpperCase();
      if (rawUrl.includes('/v1/box/') && method === 'PUT') {
        boxPutCount += 1;
        return new Response(JSON.stringify({ ok: true, version: 2, updatedAt: Date.now() }), {
          status: 200,
        });
      }
      if (rawUrl.includes('/v1/box/') && method === 'GET') {
        return new Response(JSON.stringify({ ok: true, notModified: true, version: 1 }), {
          status: 200,
        });
      }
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

    // Seed active VOD source + active sync credentials
    setActiveSubUrl('https://original.example.com/vod.json');
    const creds = generateSyncCredentials();
    localStorage.setItem('tvbox.e2ee_sync_creds.v1', JSON.stringify(creds));

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root: Root = createRoot(container);

    await act(async () => {
      root.render(React.createElement(App));
    });

    // Open VOD config modal via topbar source capsule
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

    // Must intercept with "更换片源将断开本机同步" modal!
    const disconnectModal = document.body.querySelector('[data-testid="source-change-disconnect-modal"]');
    expect(disconnectModal).toBeTruthy();
    expect(disconnectModal?.textContent).toContain('更换片源将断开本机同步');

    // Clicking "取消" keeps original source & sync credentials intact
    const cancelBtn = document.body.querySelector(
      '[data-testid="source-change-cancel-btn"]'
    ) as HTMLButtonElement;
    act(() => {
      cancelBtn.click();
    });
    expect(getSyncCredentials()?.boxId).toBe(creds.boxId);
    expect(getActiveSubUrl()).toBe('https://original.example.com/vod.json');

    // Submit again and click "断开同步并换源"
    act(() => {
      submitBtn.click();
    });
    const confirmBtn = document.body.querySelector(
      '[data-testid="source-change-confirm-btn"]'
    ) as HTMLButtonElement;
    await act(async () => {
      confirmBtn.click();
    });

    await vi.waitFor(() => {
      expect(getActiveSubUrl()).toBe('https://brand-new-vod.example.com/vod.json');
    });
    // Sync credentials MUST be cleared BEFORE source mutation, and zero PUTs sent to the old sync box!
    expect(getSyncCredentials()).toBeNull();
    expect(boxPutCount).toBe(0);

    act(() => root.unmount());
    container.remove();
  });
});
