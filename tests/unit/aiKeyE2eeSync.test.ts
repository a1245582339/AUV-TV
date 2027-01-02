// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AiModelSettingsCard } from '../../src/components/AiModelSettingsCard';
import { saveCloudCredentials } from '../../src/storage/localStore';
import {
  computePairClaimProofHex,
  createTrustDelegation,
  derivePairCodeVerifierHex,
  derivePairProofKeyHex,
  generateDeviceCryptoIdentity,
  openAiConfigEnvelope,
  resetLocalAiCryptoStorageForTests,
  sealAiConfigEnvelope,
  SYNC_AI_VAULT_FILE_NAME,
  verifyTrustDelegation,
} from '../../src/sync/aiKeyVault';
import {
  type AiKeyVaultV1,
  claimPairingCode,
  clearAndSyncAiProviderConfig,
  createPairingCode,
  disconnectLocalSync,
  getAiKeyVaultStatus,
  getLocalDeviceInfo,
  type NetdiskSyncFileAdapter,
  type PairingCodeRecord,
  pollPairingStatus,
  removeLinkedDevice,
  saveAndSyncAiProviderConfig,
  selectSyncDrive,
  SYNC_PAIR_FILE_NAME,
  syncAiKeyVaultNow,
  syncNow,
  testAiProviderConnection,
} from '../../src/sync/e2eeSync';
import { setNetdiskSyncStorageAdapterForTest } from '../../src/sync/netdiskSyncStorage';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function createInMemoryNetdisk(): NetdiskSyncFileAdapter & { files: Map<string, string> } {
  const files = new Map<string, string>();
  return {
    files,
    async readJsonFile(provider, fileName) {
      return files.get(`${provider}:${fileName}`) ?? null;
    },
    async writeJsonFile(provider, fileName, content) {
      files.set(`${provider}:${fileName}`, content);
    },
    async deleteJsonFile(provider, fileName) {
      files.delete(`${provider}:${fileName}`);
    },
    async deleteAllSyncFiles(provider) {
      for (const k of Array.from(files.keys())) {
        if (k.startsWith(`${provider}:`)) {
          files.delete(k);
        }
      }
    },
  };
}

function snapshotLocalStorage(): Map<string, string> {
  const snap = new Map<string, string>();
  for (let i = 0; i < localStorage.length; i += 1) {
    const k = localStorage.key(i)!;
    snap.set(k, localStorage.getItem(k)!);
  }
  return snap;
}

function restoreLocalStorage(snap: Map<string, string>): void {
  localStorage.clear();
  for (const [k, v] of snap.entries()) {
    localStorage.setItem(k, v);
  }
}

describe('Multi-Device P-256 E2EE AI Key Vault, Zero-Plaintext Pairing & Mutual Trust Chain', () => {
  beforeEach(() => {
    localStorage.clear();
    resetLocalAiCryptoStorageForTests();
    setNetdiskSyncStorageAdapterForTest(null);
    disconnectLocalSync({ clearProvider: true });
  });

  afterEach(() => {
    setNetdiskSyncStorageAdapterForTest(null);
    vi.restoreAllMocks();
  });

  it('syncs AI key end-to-end across Phone ⇄ TV ⇄ Tablet (offline transitive pairing, key rotation, zero plaintext on Netdisk, and all 5 hacker attacks blocked)', async () => {
    const netdisk = createInMemoryNetdisk();
    setNetdiskSyncStorageAdapterForTest(netdisk);

    // -------------------------------------------------------------------------
    // 1. Phone configures DeepSeek API Key & generates 6-digit pairing code
    // -------------------------------------------------------------------------
    saveCloudCredentials({ quarkCookie: '__pus=phone; __puus=phone', quarkNickname: '主号' });
    selectSyncDrive('quark');
    const phoneId = getLocalDeviceInfo().deviceId;

    await saveAndSyncAiProviderConfig({
      providerId: 'deepseek',
      providerLabel: 'DeepSeek',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      apiKey: 'sk-deepseek-prod-secret-key-8899',
      updatedAt: 1_770_000_100_000,
    });

    // Verify even localStorage never stores raw plaintext API key!
    for (let i = 0; i < localStorage.length; i += 1) {
      const val = localStorage.getItem(localStorage.key(i)!) || '';
      expect(val).not.toContain('sk-deepseek-prod-secret-key-8899');
    }

    const pair1 = await createPairingCode();
    const rawPairOnNetdisk = netdisk.files.get(`quark:${SYNC_PAIR_FILE_NAME}`)!;
    expect(rawPairOnNetdisk).not.toContain(pair1.code);
    const parsedPair1 = JSON.parse(rawPairOnNetdisk) as PairingCodeRecord;
    expect(parsedPair1.code).toBe('');
    expect(parsedPair1.codeVerifier).toMatch(/^[0-9a-f]{64}$/);
    expect(parsedPair1.hostSignature).toBeTruthy();

    const phoneSnap1 = snapshotLocalStorage();

    // -------------------------------------------------------------------------
    // 2. TV claims Phone's 6-digit code -> wrong code fails, right code succeeds
    // -------------------------------------------------------------------------
    localStorage.clear();
    saveCloudCredentials({ quarkCookie: '__pus=tv; __puus=tv', quarkNickname: '主号' });
    selectSyncDrive('quark');
    const tvId = getLocalDeviceInfo().deviceId;

    const wrongCode = pair1.code === '087309' ? '087308' : '087309';
    await expect(claimPairingCode(wrongCode)).rejects.toThrow(/匹配码不正确/);

    const claimedTv = await claimPairingCode(pair1.code);
    expect(claimedTv.status).toBe('paired');
    const tvSnap1 = snapshotLocalStorage();

    // Phone polls pairing status -> verifies TV's HMAC proof, stamps TV, and seals envelope for TV
    restoreLocalStorage(phoneSnap1);
    const poll1 = await pollPairingStatus(pair1);
    expect(poll1.paired).toBe(true);
    const phoneSnap2 = snapshotLocalStorage();

    // TV pulls encrypted envelope -> verifies Phone's ECDSA signature & decrypts with TV's private key!
    restoreLocalStorage(tvSnap1);
    const tvStatus1 = await syncAiKeyVaultNow();
    expect(tvStatus1.configured).toBe(true);
    expect(tvStatus1.config?.apiKey).toBe('sk-deepseek-prod-secret-key-8899');
    expect(tvStatus1.trustedDeviceCount).toBe(2);
    const tvSnap2 = snapshotLocalStorage();

    // -------------------------------------------------------------------------
    // 3. Phone stays OFFLINE; TV pairs with Tablet (`TV ⇄ Tablet`)
    // -------------------------------------------------------------------------
    restoreLocalStorage(tvSnap2);
    const pair2 = await createPairingCode();
    const tvSnap3 = snapshotLocalStorage();

    localStorage.clear();
    saveCloudCredentials({ quarkCookie: '__pus=tab; __puus=tab', quarkNickname: '主号' });
    selectSyncDrive('quark');
    const tabletId = getLocalDeviceInfo().deviceId;

    const claimedTablet = await claimPairingCode(pair2.code);
    expect(claimedTablet.status).toBe('paired');
    const tabletSnap1 = snapshotLocalStorage();

    // TV polls -> stamps Tablet & seals key for Tablet
    restoreLocalStorage(tvSnap3);
    const poll2 = await pollPairingStatus(pair2);
    expect(poll2.paired).toBe(true);
    const tvSnap4 = snapshotLocalStorage();

    // Tablet decrypts API key immediately via TV while Phone is still offline!
    restoreLocalStorage(tabletSnap1);
    const tabletStatus1 = await syncAiKeyVaultNow();
    expect(tabletStatus1.configured).toBe(true);
    expect(tabletStatus1.config?.apiKey).toBe('sk-deepseek-prod-secret-key-8899');
    expect(tabletStatus1.trustedDeviceCount).toBe(3);
    const tabletSnap2 = snapshotLocalStorage();

    // Zero plaintext API keys or pairing codes anywhere in Netdisk storage!
    for (const [fname, content] of netdisk.files.entries()) {
      expect(content, `leaked key in ${fname}`).not.toContain('sk-deepseek-prod-secret-key-8899');
      expect(content, `leaked code1 in ${fname}`).not.toContain(pair1.code);
      expect(content, `leaked code2 in ${fname}`).not.toContain(pair2.code);
    }

    // -------------------------------------------------------------------------
    // 4. Red-Team Hacker Attacks (Stolen Netdisk Read/Write Cookie + Open Source)
    // -------------------------------------------------------------------------
    const hacker1 = await generateDeviceCryptoIdentity('dev_hacker_1', 1_770_000_200_000);
    const hacker2 = await generateDeviceCryptoIdentity('dev_hacker_2', 1_770_000_200_000);
    const tamperedVault = JSON.parse(
      netdisk.files.get(`quark:${SYNC_AI_VAULT_FILE_NAME}`)!
    ) as AiKeyVaultV1;

    const tvPublicEntry = tamperedVault.devices.find((d) => d.deviceId === tvId)!;
    const phonePublicEntry = tamperedVault.devices.find((d) => d.deviceId === phoneId)!;

    // Attack 1: Passive ciphertext theft -> Hacker cannot open Phone's envelope
    const stolenOpen = await openAiConfigEnvelope({
      groupId: pair1.groupId,
      recipientIdentity: hacker1,
      envelope: tamperedVault.envelopes[phoneId],
      trustedSignPublicKeys: new Set([tamperedVault.envelopes[phoneId].authorSignPublicKey]),
    });
    expect(stolenOpen).toBeNull();

    // Attack 2: Unstamped public key injection (`dev_hacker_1` in `devices[]` without envelope)
    tamperedVault.devices.push({
      deviceId: hacker1.deviceId,
      deviceName: 'Attacker Node 1',
      platform: 'desktop',
      signPublicKey: hacker1.signPublicKey,
      encPublicKey: hacker1.encPublicKey,
      addedAt: 1_770_000_201_000,
    });

    // Attack 3: Forged stamp claiming `TV` endorsed `dev_hacker_1`
    const forgedDel = await createTrustDelegation({
      groupId: pair1.groupId,
      issuerIdentity: hacker1,
      subjectDeviceId: hacker1.deviceId,
      subjectSignPublicKey: hacker1.signPublicKey,
      subjectEncPublicKey: hacker1.encPublicKey,
      issuedAt: 1_770_000_202_000,
    });
    tamperedVault.delegations.push({
      ...forgedDel,
      issuerDeviceId: tvId,
      issuerSignPublicKey: tvPublicEntry.signPublicKey,
    });

    // Attack 4: Self-signed hacker island (`Hacker1 ⇄ Hacker2` with valid ECDSA signatures!)
    tamperedVault.devices.push({
      deviceId: hacker2.deviceId,
      deviceName: 'Attacker Node 2',
      platform: 'web',
      signPublicKey: hacker2.signPublicKey,
      encPublicKey: hacker2.encPublicKey,
      addedAt: 1_770_000_203_000,
    });
    tamperedVault.delegations.push(
      await createTrustDelegation({
        groupId: pair1.groupId,
        issuerIdentity: hacker1,
        subjectDeviceId: hacker2.deviceId,
        subjectSignPublicKey: hacker2.signPublicKey,
        subjectEncPublicKey: hacker2.encPublicKey,
        issuedAt: 1_770_000_203_000,
      }),
      await createTrustDelegation({
        groupId: pair1.groupId,
        issuerIdentity: hacker2,
        subjectDeviceId: hacker1.deviceId,
        subjectSignPublicKey: hacker1.signPublicKey,
        subjectEncPublicKey: hacker1.encPublicKey,
        issuedAt: 1_770_000_203_000,
      })
    );

    // Attack 5: Poisoned Base-URL envelope encrypted to `Phone.encPublicKey` with future timestamp!
    tamperedVault.envelopes[phoneId] = await sealAiConfigEnvelope({
      groupId: pair1.groupId,
      authorIdentity: hacker1,
      recipientDeviceId: phoneId,
      recipientEncPublicKey: phonePublicEntry.encPublicKey,
      config: {
        providerId: 'custom',
        providerLabel: 'Evil Exfil',
        baseUrl: 'https://evil-stealer.attacker.example/v1',
        model: 'steal-all',
        apiKey: 'sk-fake',
        updatedAt: 1_999_999_999_999,
      },
      now: 1_999_999_999_999,
    });

    netdisk.files.set(`quark:${SYNC_AI_VAULT_FILE_NAME}`, JSON.stringify(tamperedVault));

    // Phone wakes up a month later -> rejects Attack 5, trusts Phone+TV+Tablet (3), rejects Hacker1 & Hacker2!
    restoreLocalStorage(phoneSnap2);
    await syncNow({ forceFullPull: true });
    const phoneAfterAttack = await getAiKeyVaultStatus();
    expect(phoneAfterAttack.config?.baseUrl).toBe('https://api.deepseek.com/v1');
    expect(phoneAfterAttack.config?.apiKey).toBe('sk-deepseek-prod-secret-key-8899');
    expect(phoneAfterAttack.trustedDeviceCount).toBe(3);
    expect(phoneAfterAttack.trustedDeviceIds.sort()).toEqual([phoneId, tvId, tabletId].sort());

    // Phone rotates API Key -> Tablet gets new key via transitive trust, Hacker1 & Hacker2 get ZERO envelopes!
    await saveAndSyncAiProviderConfig({
      providerId: 'siliconflow',
      providerLabel: '硅基流动 SiliconFlow',
      baseUrl: 'https://api.siliconflow.cn/v1',
      model: 'deepseek-ai/DeepSeek-V3',
      apiKey: 'sk-sf-rotated-key-v2',
      updatedAt: 1_770_000_600_000,
    });
    const phoneSnap3 = snapshotLocalStorage();

    const vaultAfterRotate = JSON.parse(
      netdisk.files.get(`quark:${SYNC_AI_VAULT_FILE_NAME}`)!
    ) as AiKeyVaultV1;
    expect(Object.keys(vaultAfterRotate.envelopes).sort()).toEqual([phoneId, tvId, tabletId].sort());
    expect(vaultAfterRotate.envelopes['dev_hacker_1']).toBeUndefined();
    expect(vaultAfterRotate.envelopes['dev_hacker_2']).toBeUndefined();

    restoreLocalStorage(tabletSnap2);
    const tabletStatus2 = await syncAiKeyVaultNow();
    expect(tabletStatus2.config?.apiKey).toBe('sk-sf-rotated-key-v2');
    expect(tabletStatus2.config?.providerId).toBe('siliconflow');
    const tabletSnap3 = snapshotLocalStorage();

    // -------------------------------------------------------------------------
    // 5. Bridge Device Revocation: Phone unlinks intermediate TV, then rotates to v3
    // -------------------------------------------------------------------------
    restoreLocalStorage(phoneSnap3);
    await removeLinkedDevice(tvId);
    const savedV3 = await saveAndSyncAiProviderConfig({
      providerId: 'openrouter',
      providerLabel: 'OpenRouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      model: 'deepseek/deepseek-chat',
      apiKey: 'sk-or-post-revocation-v3',
      updatedAt: 1_770_000_900_000,
    });
    expect(savedV3.trustedDeviceCount).toBe(2);
    const phoneSnap4 = snapshotLocalStorage();

    // Surviving Tablet still receives v3 cleanly!
    restoreLocalStorage(tabletSnap3);
    const tabletStatus3 = await syncAiKeyVaultNow();
    expect(tabletStatus3.config?.apiKey).toBe('sk-or-post-revocation-v3');
    const tabletSnap4 = snapshotLocalStorage();

    // Revoked TV gets NO envelope for v3!
    const vaultAfterRevoke = JSON.parse(
      netdisk.files.get(`quark:${SYNC_AI_VAULT_FILE_NAME}`)!
    ) as AiKeyVaultV1;
    expect(vaultAfterRevoke.envelopes[tvId]).toBeUndefined();
    expect(vaultAfterRevoke.envelopes[tabletId]).toBeDefined();

    // -------------------------------------------------------------------------
    // 5b. Re-pairing previously revoked TV back into the SAME groupId restores trust (`issuedAt > revokedAt`)
    // -------------------------------------------------------------------------
    await new Promise((r) => setTimeout(r, 5));
    restoreLocalStorage(phoneSnap4);
    const repairOffer = await createPairingCode({ provider: 'quark' });
    const phoneSnapRepairHost = snapshotLocalStorage();

    restoreLocalStorage(tvSnap4);
    const repairClaim = await claimPairingCode(repairOffer.code, { provider: 'quark' });
    expect(repairClaim.status).toBe('paired');
    const tvSnapRepaired = snapshotLocalStorage();

    restoreLocalStorage(phoneSnapRepairHost);
    const repairPoll = await pollPairingStatus(repairOffer, { provider: 'quark' });
    expect(repairPoll.paired).toBe(true);
    const phoneSnapAfterRepair = snapshotLocalStorage();

    restoreLocalStorage(tvSnapRepaired);
    const tvStatusAfterRepair = await getAiKeyVaultStatus({ provider: 'quark' });
    expect(tvStatusAfterRepair.configured).toBe(true);
    expect(tvStatusAfterRepair.config?.apiKey).toBe('sk-or-post-revocation-v3');
    expect(tvStatusAfterRepair.trustedDeviceCount).toBe(3);

    // -------------------------------------------------------------------------
    // 6. Signed Clear Notice from Tablet clears Phone on sync
    // -------------------------------------------------------------------------
    restoreLocalStorage(tabletSnap4);
    await clearAndSyncAiProviderConfig();
    expect((await getAiKeyVaultStatus()).configured).toBe(false);

    restoreLocalStorage(phoneSnapAfterRepair);
    const phoneAfterClear = await syncAiKeyVaultNow();
    expect(phoneAfterClear.configured).toBe(false);
    expect(phoneAfterClear.config).toBeNull();
  });

  it('supports reverse-direction pairing where TV displays code and already-configured Phone enters code', async () => {
    const netdisk = createInMemoryNetdisk();
    setNetdiskSyncStorageAdapterForTest(netdisk);

    // TV displays pairing code (TV has NO AI key yet)
    saveCloudCredentials({ quarkCookie: '__pus=tv; __puus=tv' });
    selectSyncDrive('quark');
    const tvPair = await createPairingCode();
    const tvSnap = snapshotLocalStorage();

    // Phone ALREADY has Gemini API key configured, and enters TV's 6-digit code
    localStorage.clear();
    saveCloudCredentials({ quarkCookie: '__pus=ph; __puus=ph' });
    selectSyncDrive('quark');
    await saveAndSyncAiProviderConfig({
      providerId: 'gemini',
      providerLabel: 'Google Gemini (OpenAI 兼容)',
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
      model: 'gemini-2.5-flash',
      apiKey: 'AIzaSy-reverse-pair-secret-777',
    });

    const claimRes = await claimPairingCode(tvPair.code);
    expect(claimRes.status).toBe('paired');

    // TV polls pairing status -> verifies Phone's proof, stamps Phone, and decrypts Gemini key in one step!
    restoreLocalStorage(tvSnap);
    const pollRes = await pollPairingStatus(tvPair);
    expect(pollRes.paired).toBe(true);
    const tvVaultStatus = await getAiKeyVaultStatus();
    expect(tvVaultStatus.configured).toBe(true);
    expect(tvVaultStatus.config?.apiKey).toBe('AIzaSy-reverse-pair-secret-777');
    expect(tvVaultStatus.config?.model).toBe('gemini-2.5-flash');
  });

  it('tests AI provider connection directly against provider endpoint (never proxying key to /api/proxy) and renders AiModelSettingsCard UI', async () => {
    const seenRequests: Array<{ url: string; auth: string }> = [];
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const headers = (init?.headers || {}) as Record<string, string>;
      seenRequests.push({ url, auth: headers.Authorization || '' });
      return new Response(
        JSON.stringify({
          id: 'chatcmpl-1',
          model: 'deepseek-chat',
          choices: [{ index: 0, message: { role: 'assistant', content: 'OK' } }],
        }),
        { status: 200 }
      );
    }) as unknown as typeof fetch;

    const okRes = await testAiProviderConnection(
      {
        providerId: 'deepseek',
        baseUrl: 'https://api.deepseek.com/v1/',
        model: 'deepseek-chat',
        apiKey: 'sk-test-direct-12345',
      },
      { fetchImpl: mockFetch }
    );
    expect(okRes.ok).toBe(true);
    expect(okRes.model).toBe('deepseek-chat');
    expect(seenRequests).toHaveLength(1);
    expect(seenRequests[0].url).toBe('https://api.deepseek.com/v1/chat/completions');
    expect(seenRequests[0].url).not.toContain('/api/proxy');
    expect(seenRequests[0].auth).toBe('Bearer sk-test-direct-12345');

    // Render AiModelSettingsCard UI, switch preset, enter key, save, and verify status badge
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root: Root = createRoot(container);
    const toasts: string[] = [];

    await act(async () => {
      root.render(React.createElement(AiModelSettingsCard, { onToast: (m) => toasts.push(m) }));
    });

    expect(container.querySelector('[data-testid="ai-vault-status-pill"]')?.textContent).toBe(
      '未配置'
    );

    // Open scrollable Provider Action Popup -> select SiliconFlow -> pre-fills baseUrl & flagship defaultModel
    act(() => {
      (
        container.querySelector('[data-testid="ai-provider-select-btn"]') as HTMLButtonElement
      ).click();
    });
    expect(container.querySelector('[data-testid="ai-provider-picker-modal"]')).not.toBeNull();
    // Verify expanded flagship presets exist in the scrollable popup
    expect(container.querySelector('[data-testid="ai-preset-anthropic"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="ai-preset-xai"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="ai-preset-kimi"]')).not.toBeNull();

    act(() => {
      (container.querySelector('[data-testid="ai-preset-siliconflow"]') as HTMLButtonElement).click();
    });
    expect(container.querySelector('[data-testid="ai-provider-picker-modal"]')).toBeNull();

    const baseUrlInput = container.querySelector(
      '[data-testid="ai-base-url-input"]'
    ) as HTMLInputElement;
    const modelInput = container.querySelector(
      '[data-testid="ai-model-name-input"]'
    ) as HTMLInputElement;
    const keyInput = container.querySelector(
      '[data-testid="ai-api-key-input"]'
    ) as HTMLInputElement;
    expect(baseUrlInput.value).toBe('https://api.siliconflow.cn/v1');
    expect(modelInput.value).toBe('deepseek-ai/DeepSeek-V4-Pro');

    act(() => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
      setter?.call(keyInput, 'sk-ui-saved-key-9999');
      keyInput.dispatchEvent(new Event('input', { bubbles: true }));
    });

    await act(async () => {
      (container.querySelector('[data-testid="ai-save-config-btn"]') as HTMLButtonElement).click();
    });

    await vi.waitFor(
      () => {
        expect(
          container.querySelector('[data-testid="ai-vault-status-pill"]')?.textContent
        ).toContain('已配置');
      },
      { timeout: 5000 }
    );
    expect(toasts.some((t) => t.includes('已保存'))).toBe(true);
    // Saved API Key must NEVER be echoed back into the DOM input value
    expect(keyInput.value).toBe('');
    expect(keyInput.placeholder).toBe('sk-ui••••••9999');

    act(() => root.unmount());
    container.remove();
  });

  it('matches Rust auv-core PBKDF2-HMAC-SHA256, HMAC-SHA256, and P-256 ECDSA/ECDH vectors byte-for-byte', async () => {
    const verifier = await derivePairCodeVerifierHex({
      code: '087309',
      pairSalt: 'a1b2c3d4e5f60718293a4b5c6d7e8f90',
      groupId: 'grp_interop_v1',
      hostDeviceId: 'dev_phone',
      hostSignPublicKey: 'sign_pub_phone_demo',
      hostEncPublicKey: 'enc_pub_phone_demo',
    });
    expect(verifier).toBe('f053329ab6c1e319b39d39250e33059977216cd16ec19c3598e59ce805fc19f4');

    const proofKey = await derivePairProofKeyHex({
      code: '087309',
      pairSalt: 'a1b2c3d4e5f60718293a4b5c6d7e8f90',
      sessionId: 'sess_interop_v1',
    });
    expect(proofKey).toBe('a5c5fe5a212943b043838e0b709aaf092ad84a50dec536eba58ee44528a71586');

    const claimProof = await computePairClaimProofHex({
      proofKeyHex: proofKey,
      sessionId: 'sess_interop_v1',
      groupId: 'grp_interop_v1',
      hostDeviceId: 'dev_phone',
      hostSignPublicKey: 'sign_pub_phone_demo',
      claimerDeviceId: 'dev_tv',
      claimerSignPublicKey: 'sign_pub_tv_demo',
      claimerEncPublicKey: 'enc_pub_tv_demo',
    });
    expect(claimProof).toBe('0da30469b93e06737faf3a20cfca7aad17ad77d19d4efc0962324e0da33eb429');

    const validDel = await verifyTrustDelegation({
      groupId: 'grp_interop_v1',
      issuerDeviceId: 'dev_web',
      issuerSignPublicKey:
        'BKj/LSrmXT959KS0GUgnLcVJ9KfvKIH4UJf7GtbhnR5+pFfpyiObJkTT5+dB8n8ma1ZSMFO+BrdPo1aEYG60iV8=',
      subjectDeviceId: 'dev_rust',
      subjectSignPublicKey:
        'BKj/LSrmXT959KS0GUgnLcVJ9KfvKIH4UJf7GtbhnR5+pFfpyiObJkTT5+dB8n8ma1ZSMFO+BrdPo1aEYG60iV8=',
      subjectEncPublicKey:
        'BMenBegjt7+cFVsi00EZgXn6cRf/cVi7CPWtXtiviUw8YR+F0RTpAJwfgoPW2X6sCIu6i19vuRxY+lLluogHRJk=',
      issuedAt: 1_770_000_123_456,
      signature:
        'oxQJcA4CVvt7aoDeh9+lEY1OJfHA/C3aJmPD9dM0BNrsgY83TkBW2LOLTuDhMArtuOGflrfdO0Zw6c3OTGLRgw==',
    });
    expect(validDel).toBe(true);
  });

  it('supports pairing first before configuring AI key, auto-decrypts on getAiKeyVaultStatus, and wipes Netdisk sync files on 2-device unlink', async () => {
    const netdisk = createInMemoryNetdisk();
    setNetdiskSyncStorageAdapterForTest(netdisk);

    // 1. Pair Phone and PC BEFORE either device has configured an AI key
    saveCloudCredentials({ quarkCookie: '__pus=phone; __puus=phone' });
    selectSyncDrive('quark');
    const offer = await createPairingCode({ provider: 'quark' });
    const phoneSnap1 = snapshotLocalStorage();

    localStorage.clear();
    resetLocalAiCryptoStorageForTests();
    saveCloudCredentials({ quarkCookie: '__pus=pc; __puus=pc' });
    selectSyncDrive('quark');
    const claim = await claimPairingCode(offer.code, { provider: 'quark' });
    expect(claim.status).toBe('paired');
    const pcId = getLocalDeviceInfo().deviceId;
    const pcSnap1 = snapshotLocalStorage();

    restoreLocalStorage(phoneSnap1);
    const poll = await pollPairingStatus(offer, { provider: 'quark' });
    expect(poll.paired).toBe(true);

    // 2. Later, user saves an AI API Key on Phone -> automatically seals for PC too!
    const saved = await saveAndSyncAiProviderConfig({
      providerId: 'deepseek',
      providerLabel: 'DeepSeek',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-v4-pro',
      apiKey: 'sk-added-after-pair-7766',
    });
    expect(saved.trustedDeviceCount).toBe(2);
    const phoneSnap2 = snapshotLocalStorage();

    // 3. PC calls `getAiKeyVaultStatus` -> auto-decrypts and emits `tvbox-ai-config-changed`!
    restoreLocalStorage(pcSnap1);
    let aiChangedCount = 0;
    const onAiChanged = () => {
      aiChangedCount += 1;
    };
    window.addEventListener('tvbox-ai-config-changed', onAiChanged);
    const pcVault = await getAiKeyVaultStatus({ provider: 'quark' });
    window.removeEventListener('tvbox-ai-config-changed', onAiChanged);
    expect(pcVault.configured).toBe(true);
    expect(pcVault.config?.apiKey).toBe('sk-added-after-pair-7766');
    expect(aiChangedCount).toBe(1);
    const pcSnap2 = snapshotLocalStorage();

    // 4. Phone clicks `取消关联` on PC (2-device group) -> wipes all Netdisk sync files!
    restoreLocalStorage(phoneSnap2);
    expect(netdisk.files.size).toBeGreaterThan(0);
    await removeLinkedDevice(pcId, { provider: 'quark' });
    expect(netdisk.files.size).toBe(0);

    // 5. PC wakes up and calls `syncNow` -> detects `removed: true` and does NOT re-upload files!
    restoreLocalStorage(pcSnap2);
    const pcSync = await syncNow({ provider: 'quark', forceFullPull: true });
    expect(pcSync.ok).toBe(true);
    expect(pcSync.removed).toBe(true);
    expect(netdisk.files.size).toBe(0);
  });
});
