import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearInMemoryPairRelayStoreForTests,
  handlePairRelayRequest,
} from '../../shared/pairRelayEdgeCore';
import { MultiDeviceSyncCard } from '../../src/components/MultiDeviceSyncCard';
import {
  getFollowedSeries,
  replaceAllFollowRecordsFromSync,
} from '../../src/storage/followStore';
import {
  getActiveLiveUrl,
  getActiveSubUrl,
  getCloudCredentials,
  getWatchHistory,
  saveCloudCredentials,
  saveWatchProgress,
  setActiveLiveUrl,
  setActiveSubUrl,
} from '../../src/storage/localStore';
import {
  claimPairingCode,
  confirmOverwriteWithRemoteSync,
  createPairingCode,
  getAiKeyVaultStatus,
  getLocalAiProviderConfig,
  getNetdiskSyncConfig,
  getSyncDriveProvider,
  type PairingCodeSession,
  pollPairingStatus,
  type PollPairingStatusResult,
  saveAndSyncAiProviderConfig,
} from '../../src/sync/e2eeSync';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

interface VirtualDeviceSnapshot {
  storage: Record<string, string>;
}

function captureLocalStorage(): VirtualDeviceSnapshot {
  const storage: Record<string, string> = {};
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k) {
      storage[k] = localStorage.getItem(k) || '';
    }
  }
  return { storage };
}

function restoreLocalStorage(snap: VirtualDeviceSnapshot): void {
  localStorage.clear();
  for (const [k, v] of Object.entries(snap.storage)) {
    localStorage.setItem(k, v);
  }
}

describe('Zero-Login 6-Digit E2EE Full-Config Pairing Relay & UI', () => {
  let container: HTMLDivElement;
  let root: Root;
  const capturedRelayBodies: string[] = [];
  let onClaimRegisteredHook: (() => Promise<void>) | null = null;

  const inProcessRelayFetch: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input.toString();
    const rawBody = typeof init?.body === 'string' ? init.body : '';
    capturedRelayBodies.push(rawBody);
    const req = new Request(url, {
      method: init?.method || 'POST',
      headers: init?.headers,
      body: rawBody,
    });
    const resp = await handlePairRelayRequest(req);
    if (url.endsWith('/api/pair/claim') && resp.status === 200 && onClaimRegisteredHook) {
      const hook = onClaimRegisteredHook;
      onClaimRegisteredHook = null;
      const callerSnap = captureLocalStorage();
      try {
        await hook();
      } finally {
        restoreLocalStorage(callerSnap);
      }
    }
    return resp;
  };

  function armHostAutoPollOnClaim(
    hostSession: PairingCodeSession,
    initialHostSnap: VirtualDeviceSnapshot
  ): { getHostSnap: () => VirtualDeviceSnapshot; getPollRes: () => PollPairingStatusResult | null } {
    let latestHostSnap = initialHostSnap;
    let pollResult: PollPairingStatusResult | null = null;
    onClaimRegisteredHook = async () => {
      restoreLocalStorage(latestHostSnap);
      pollResult = await pollPairingStatus(hostSession, {
        relayFetchImpl: inProcessRelayFetch,
      });
      latestHostSnap = captureLocalStorage();
    };
    return {
      getHostSnap: () => latestHostSnap,
      getPollRes: () => pollResult,
    };
  }

  beforeEach(() => {
    localStorage.clear();
    clearInMemoryPairRelayStoreForTests();
    capturedRelayBodies.length = 0;
    onClaimRegisteredHook = null;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    localStorage.clear();
    clearInMemoryPairRelayStoreForTests();
    onClaimRegisteredHook = null;
    vi.restoreAllMocks();
  });

  it('renders 查看匹配码 and 关联设备 immediately even when zero netdisks are logged in', () => {
    act(() => {
      root.render(React.createElement(MultiDeviceSyncCard, { embedded: true }));
    });

    expect(container.querySelector('[data-testid="view-pair-code-btn"]')?.textContent).toContain(
      '查看匹配码'
    );
    expect(container.querySelector('[data-testid="link-device-btn"]')?.textContent).toContain(
      '关联设备'
    );
  });

  it('syncs full config (VOD/Live URLs, history, follows, AI API Key) from zero-login Phone Host to fresh zero-login TV Claimer with zero plaintext on relay', async () => {
    const SECRET_VOD = 'https://private-vod.example.com/box.json';
    const SECRET_LIVE = 'https://private-live.example.com/tv.m3u';
    const SECRET_AI_KEY = 'sk-deepseek-ultra-secret-9988776655';

    // Configure Phone (Device A) WITHOUT logging into any Netdisk!
    setActiveSubUrl(SECRET_VOD);
    setActiveLiveUrl(SECRET_LIVE);
    saveWatchProgress({
      vod_id: 'vod88',
      vod_name: '漫长的季节',
      vod_pic: 'https://img.example.com/season.jpg',
      siteKey: 'site1',
      siteName: '主力站',
      lineIndex: 0,
      lineName: '4K线路',
      episodeIndex: 2,
      episodeName: '第03集',
      episodeUrl: 'https://play.example.com/ep3.m3u8',
      positionSec: 1350,
      durationSec: 3600,
    });
    replaceAllFollowRecordsFromSync([
      {
        normKey: '庆余年第二季',
        title: '庆余年第二季',
        poster: 'https://img.example.com/qyn2.jpg',
        knownMaxEpisode: 12,
        latestEpisodeCount: 15,
        latestEpisodeName: '第15集',
        hasUnreadUpdate: false,
        preferredSiteKeys: ['site1'],
        addedAt: 1_770_001_000_000,
        updatedAt: 1_770_001_000_000,
        deleted: false,
      },
    ]);
    await saveAndSyncAiProviderConfig({
      providerId: 'deepseek',
      providerLabel: 'DeepSeek（深度求索）',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-v4-pro',
      apiKey: SECRET_AI_KEY,
    });
    expect(getSyncDriveProvider()).toBeNull();

    // Step 1: Phone creates 6-digit pairing code with ZERO Netdisk logged in
    const hostSession = await createPairingCode({ relayFetchImpl: inProcessRelayFetch });
    expect(hostSession.code).toMatch(/^\d{6}$/);
    expect(hostSession.provider).toBeNull();
    const phoneWatcher = armHostAutoPollOnClaim(hostSession, captureLocalStorage());

    // Step 2: Switch to freshly installed TV (completely empty localStorage, ZERO Netdisks!)
    localStorage.clear();
    expect(getActiveSubUrl()).toBe('');
    expect(getSyncDriveProvider()).toBeNull();

    const claimRes = await claimPairingCode(hostSession.code, {
      relayFetchImpl: inProcessRelayFetch,
      deferOnSourceConflict: true,
    });
    expect(claimRes.status).toBe('paired');
    expect(phoneWatcher.getPollRes()?.paired).toBe(true);

    // Verify TV now has 100% of Phone's configuration!
    expect(getActiveSubUrl()).toBe(SECRET_VOD);
    expect(getActiveLiveUrl()).toBe(SECRET_LIVE);
    expect(getWatchHistory().some((h) => h.vod_name === '漫长的季节' && h.positionSec === 1350)).toBe(
      true
    );
    expect(getFollowedSeries().some((f) => f.title === '庆余年第二季')).toBe(true);
    const tvAi = await getLocalAiProviderConfig();
    expect(tvAi?.apiKey).toBe(SECRET_AI_KEY);
    expect(tvAi?.model).toBe('deepseek-v4-pro');
    const tvAiStatus = await getAiKeyVaultStatus();
    expect(tvAiStatus.configured).toBe(true);
    expect(getNetdiskSyncConfig().devices.length).toBe(2);

    // Verify Phone also sees both linked devices
    restoreLocalStorage(phoneWatcher.getHostSnap());
    expect(getNetdiskSyncConfig().devices.length).toBe(2);

    // Verify ZERO plaintext secrets ever crossed the relay wire!
    const allWireTraffic = capturedRelayBodies.join('\n');
    expect(allWireTraffic).not.toContain(hostSession.code);
    expect(allWireTraffic).not.toContain(SECRET_VOD);
    expect(allWireTraffic).not.toContain(SECRET_LIVE);
    expect(allWireTraffic).not.toContain(SECRET_AI_KEY);
    expect(allWireTraffic).not.toContain('漫长的季节');

    // Verify relay session was permanently deleted after consumption (`404 NOT_FOUND`)
    const inspectAfter = await handlePairRelayRequest(
      new Request('https://auvtv.bbroot.com/api/pair/inspect', {
        method: 'POST',
        body: JSON.stringify({ lookupId: hostSession.lookupId }),
      })
    );
    expect(inspectAfter.status).toBe(404);
  });

  it('supports reverse direction (fresh empty TV shows 6-digit code, configured Phone with Quark + AI Key enters code -> TV gets full config + Quark login!)', async () => {
    const QUARK_COOKIE = '__pus=quark_secret_cookie_1; __puus=quark_secret_cookie_2';
    const PHONE_VOD = 'https://phone-vod.example.com/main.json';
    const PHONE_AI_KEY = 'sk-openai-phone-key-112233';

    // Fresh empty TV clicks "查看匹配码"
    localStorage.clear();
    const tvHostSession = await createPairingCode({ relayFetchImpl: inProcessRelayFetch });
    const tvWatcher = armHostAutoPollOnClaim(tvHostSession, captureLocalStorage());

    // Phone has VOD source + Quark Netdisk logged in + AI Key, and enters TV's 6-digit code!
    localStorage.clear();
    setActiveSubUrl(PHONE_VOD);
    saveCloudCredentials({
      quarkCookie: QUARK_COOKIE,
      quarkNickname: '手机夸克号',
    });
    await saveAndSyncAiProviderConfig({
      providerId: 'openai',
      providerLabel: 'OpenAI',
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-6.3-astra',
      apiKey: PHONE_AI_KEY,
    });

    const phoneClaimRes = await claimPairingCode(tvHostSession.code, {
      relayFetchImpl: inProcessRelayFetch,
      deferOnSourceConflict: true,
    });
    expect(phoneClaimRes.status).toBe('paired');
    expect(tvWatcher.getPollRes()?.paired).toBe(true);

    // Fresh TV Host now automatically received Phone's VOD URL, Quark login, syncDriveProvider, and AI Key!
    restoreLocalStorage(tvWatcher.getHostSnap());
    expect(getActiveSubUrl()).toBe(PHONE_VOD);
    expect(getCloudCredentials().quarkCookie).toBe(QUARK_COOKIE);
    expect(getCloudCredentials().quarkNickname).toBe('手机夸克号');
    expect(getSyncDriveProvider()).toBe('quark');
    expect((await getLocalAiProviderConfig())?.apiKey).toBe(PHONE_AI_KEY);

    // Verify Quark cookie never appeared in plaintext on the relay!
    expect(capturedRelayBodies.join('\n')).not.toContain(QUARK_COOKIE);
    expect(capturedRelayBodies.join('\n')).not.toContain(PHONE_AI_KEY);
  });

  it('rejects wrong codes, forbids plaintext code offers, and preserves conflict overwrite confirmation on relay', async () => {
    // 1. Edge rejects accidental plaintext code in /api/pair/offer
    const badOfferResp = await handlePairRelayRequest(
      new Request('https://auvtv.bbroot.com/api/pair/offer', {
        method: 'POST',
        body: JSON.stringify({
          lookupId: 'a'.repeat(64),
          sessionId: 'b'.repeat(32),
          offer: { code: '234567' },
        }),
      })
    );
    expect(badOfferResp.status).toBe(400);

    // 2. Host has VOD_A, Claimer already has VOD_B -> prompts conflict first, then overwrites on confirm
    localStorage.clear();
    setActiveSubUrl('https://host-vod-a.example.com/tv.json');
    const hostSession = await createPairingCode({
      presetCode: '084921',
      relayFetchImpl: inProcessRelayFetch,
    });
    const hostWatcher = armHostAutoPollOnClaim(hostSession, captureLocalStorage());

    localStorage.clear();
    setActiveSubUrl('https://claimer-vod-b.example.com/tv.json');

    // Wrong code fails cleanly
    await expect(
      claimPairingCode('918273', { relayFetchImpl: inProcessRelayFetch })
    ).rejects.toThrow();

    // Correct code with conflicting local source returns status === 'conflict' without mutating Claimer yet
    const conflictRes = await claimPairingCode('084921', {
      relayFetchImpl: inProcessRelayFetch,
      deferOnSourceConflict: true,
    });
    expect(conflictRes.status).toBe('conflict');
    expect(conflictRes.conflict).toBeTruthy();

    // Claimer still has VOD_B until user confirms overwrite; Host kept its own VOD_A
    expect(getActiveSubUrl()).toBe('https://claimer-vod-b.example.com/tv.json');
    const claimerBeforeConfirmSnap = captureLocalStorage();

    restoreLocalStorage(hostWatcher.getHostSnap());
    expect(getActiveSubUrl()).toBe('https://host-vod-a.example.com/tv.json');

    // User clicks "覆盖并关联" -> applies immediately from verified relay bundle and burns D1 row!
    restoreLocalStorage(claimerBeforeConfirmSnap);
    await confirmOverwriteWithRemoteSync(conflictRes.conflict!, {
      relayFetchImpl: inProcessRelayFetch,
    });
    expect(getActiveSubUrl()).toBe('https://host-vod-a.example.com/tv.json');
  });
});
