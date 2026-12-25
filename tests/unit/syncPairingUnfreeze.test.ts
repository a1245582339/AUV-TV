// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HistoryView } from '../../src/components/HistoryView';
import { HomeVodView } from '../../src/components/HomeVodView';
import {
  EnterPairingCodeModal,
  MultiDeviceSyncCard,
  ShowPairingCodeModal,
} from '../../src/components/MultiDeviceSyncCard';
import { saveCloudCredentials } from '../../src/storage/localStore';
import {
  claimPairingCode,
  createPairingCode,
  disconnectLocalSync,
  getNetdiskSyncConfig,
  getSyncDriveProvider,
  isAbortError,
  isValidSixDigitPairingCode,
  type NetdiskSyncFileAdapter,
  PAIR_CODE_TTL_SEC,
  resolvePairingExpiresAtMs,
  selectSyncDrive,
  SYNC_REQUEST_TIMEOUT_MS,
  SYNC_TIMEOUT_ERROR_MESSAGE,
} from '../../src/sync/e2eeSync';
import {
  createSyncAbortError,
  setNetdiskSyncStorageAdapterForTest,
} from '../../src/sync/netdiskSyncStorage';
import type { TvBoxSite, WatchHistoryItem } from '../../src/types/tvbox';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function simulateDirectBackdropClick(backdropEl: HTMLElement) {
  const PointerCtor =
    typeof window !== 'undefined' && typeof window.PointerEvent === 'function'
      ? window.PointerEvent
      : MouseEvent;
  backdropEl.dispatchEvent(new PointerCtor('pointerdown', { bubbles: true, cancelable: true, button: 0 }));
  backdropEl.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
  backdropEl.dispatchEvent(new PointerCtor('pointerup', { bubbles: true, cancelable: true, button: 0 }));
  backdropEl.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0 }));
  backdropEl.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

function createInMemoryNetdiskAdapter(
  files = new Map<string, string>()
): NetdiskSyncFileAdapter & { files: Map<string, string> } {
  return {
    files,
    async readJsonFile(provider, fileName, options) {
      if (options?.signal?.aborted) throw createSyncAbortError();
      return files.get(`${provider}:${fileName}`) ?? null;
    },
    async writeJsonFile(provider, fileName, content, options) {
      if (options?.signal?.aborted) throw createSyncAbortError();
      files.set(`${provider}:${fileName}`, content);
    },
  };
}

describe('Netdisk Sync Timeout, AbortSignal Cancellation & 5-Minute Clock-Drift Anchoring', () => {
  beforeEach(() => {
    localStorage.clear();
    setNetdiskSyncStorageAdapterForTest(null);
    disconnectLocalSync({ clearProvider: true });
    saveCloudCredentials({ quarkCookie: '__pus=ok; __puus=ok', quarkNickname: '测试夸克' });
    selectSyncDrive('quark');
  });

  afterEach(() => {
    setNetdiskSyncStorageAdapterForTest(null);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('supports leading-zero 6-digit pairing codes and anchors 5-minute TTL to local clock even under 2-hour drift', async () => {
    expect(PAIR_CODE_TTL_SEC).toBe(300);
    expect(isValidSixDigitPairingCode('087309')).toBe(true);
    expect(isValidSixDigitPairingCode('000000')).toBe(false);
    expect(isValidSixDigitPairingCode('888888')).toBe(false);
    expect(isValidSixDigitPairingCode('123456')).toBe(false);
    expect(isValidSixDigitPairingCode('654321')).toBe(false);

    const fixedNow = 1_750_000_000_000;
    const ttlMs = PAIR_CODE_TTL_SEC * 1000;

    // 2h behind, 2h ahead, undefined, and small valid offset within 30s tolerance
    expect(resolvePairingExpiresAtMs(fixedNow + 2 * 3600_000 + ttlMs, fixedNow)).toBe(
      fixedNow + ttlMs
    );
    expect(resolvePairingExpiresAtMs(fixedNow - 2 * 3600_000 + ttlMs, fixedNow)).toBe(
      fixedNow + ttlMs
    );
    expect(resolvePairingExpiresAtMs(undefined, fixedNow)).toBe(fixedNow + ttlMs);
    expect(resolvePairingExpiresAtMs(fixedNow + ttlMs - 4_000, fixedNow)).toBe(
      fixedNow + ttlMs - 4_000
    );
    expect(resolvePairingExpiresAtMs(fixedNow + ttlMs + 8_000, fixedNow)).toBe(
      fixedNow + ttlMs
    );

    const adapter = createInMemoryNetdiskAdapter();
    setNetdiskSyncStorageAdapterForTest(adapter);

    const before = Date.now();
    const session = await createPairingCode();
    const after = Date.now();
    expect(session.code).toMatch(/^\d{6}$/);
    expect(session.expiresAtMs).toBeGreaterThanOrEqual(before + ttlMs - 500);
    expect(session.expiresAtMs).toBeLessThanOrEqual(after + ttlMs);
  });

  it('cancels createPairingCode and claimPairingCode immediately on AbortSignal without mutating local sync group', async () => {
    const abortedSignals: AbortSignal[] = [];
    const hangingAdapter: NetdiskSyncFileAdapter = {
      readJsonFile(_provider, _fileName, options) {
        return new Promise<string | null>((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => {
            abortedSignals.push(options.signal!);
            reject(createSyncAbortError());
          });
        });
      },
      writeJsonFile(_provider, _fileName, _content, options) {
        return new Promise<void>((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => {
            abortedSignals.push(options.signal!);
            reject(createSyncAbortError());
          });
        });
      },
    };
    setNetdiskSyncStorageAdapterForTest(hangingAdapter);

    const ac1 = new AbortController();
    const createPromise = createPairingCode({ signal: ac1.signal });
    ac1.abort();
    await expect(createPromise).rejects.toSatisfy((err: unknown) => isAbortError(err));
    expect(getNetdiskSyncConfig().groupId).toBeNull();

    const ac2 = new AbortController();
    const claimPromise = claimPairingCode('087309', { signal: ac2.signal });
    ac2.abort();
    await expect(claimPromise).rejects.toSatisfy((err: unknown) => isAbortError(err));
    expect(getNetdiskSyncConfig().groupId).toBeNull();
  });
});

describe('WeChat-IME My Devices Card & Two Independent Tabless Modals', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.clear();
    setNetdiskSyncStorageAdapterForTest(null);
    disconnectLocalSync({ clearProvider: true });
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    setNetdiskSyncStorageAdapterForTest(null);
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('guides unauthenticated users to pick 1 of 5 netdisks, auto-binds after login, and renders WeChat-IME layout', async () => {
    const onOpenQrLogin = vi.fn();
    act(() => {
      root.render(React.createElement(MultiDeviceSyncCard, { onOpenQrLogin }));
    });

    // State 1: No netdisk logged in -> shows 5 drive login buttons
    expect(container.querySelector('[data-testid="sync-drive-login-guide"]')).toBeTruthy();
    for (const p of ['quark', 'uc', 'ali', 'baidu', 'pan123']) {
      expect(container.querySelector(`[data-testid="sync-login-drive-${p}"]`)).toBeTruthy();
    }

    // Click Quark login button -> calls onOpenQrLogin('quark')
    act(() => {
      (container.querySelector('[data-testid="sync-login-drive-quark"]') as HTMLButtonElement).click();
    });
    expect(onOpenQrLogin).toHaveBeenCalledWith('quark');

    // Simulate login succeeding via saveCloudCredentials -> auto-selects quark and enters State 3!
    await act(async () => {
      saveCloudCredentials({ quarkCookie: '__pus=abc; __puus=def', quarkNickname: '我的夸克' });
    });

    expect(getSyncDriveProvider()).toBe('quark');
    expect(container.querySelector('[data-testid="sync-wechat-devices-layout"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="sync-drive-switcher-btn"]')?.textContent).toContain(
      '夸克网盘'
    );
    expect(container.querySelector('[data-testid="view-pair-code-btn"]')?.textContent).toContain(
      '查看匹配码'
    );
    expect(container.querySelector('[data-testid="link-device-btn"]')?.textContent).toContain(
      '关联设备'
    );

    // Clicking drive switcher opens popover with all 5 drives (Ali shows 去登录)
    act(() => {
      (container.querySelector('[data-testid="sync-drive-switcher-btn"]') as HTMLButtonElement).click();
    });
    expect(container.querySelector('[data-testid="sync-drive-picker-popover"]')).toBeTruthy();
    expect(
      container.querySelector('[data-testid="sync-switcher-item-ali"]')?.textContent
    ).toContain('去登录');
  });

  it('shows logged-in drive picker when drives are logged in but no sync drive is selected yet', () => {
    saveCloudCredentials({
      quarkCookie: '__pus=q1; __puus=q2',
      quarkNickname: '夸克主号',
      aliRefreshToken: 'ali_tok_1',
      aliNickname: '阿里主号',
    });

    act(() => {
      root.render(React.createElement(MultiDeviceSyncCard, { onOpenQrLogin: vi.fn() }));
    });

    expect(container.querySelector('[data-testid="sync-drive-select-guide"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="sync-select-drive-quark"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="sync-select-drive-ali"]')).toBeTruthy();

    act(() => {
      (container.querySelector('[data-testid="sync-select-drive-ali"]') as HTMLButtonElement).click();
    });

    expect(getSyncDriveProvider()).toBe('ali');
    expect(container.querySelector('[data-testid="sync-wechat-devices-layout"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="sync-drive-switcher-btn"]')?.textContent).toContain(
      '阿里云盘'
    );
  });

  it('opens two independent tabless modals: ShowPairingCodeModal (6 digit tiles) & EnterPairingCodeModal (6 OTP inputs + help link), with instant abort/close', async () => {
    saveCloudCredentials({ quarkCookie: '__pus=ok; __puus=ok' });
    selectSyncDrive('quark');

    const abortedSignals: AbortSignal[] = [];
    let allowSuccess = false;
    const memFiles = new Map<string, string>();
    const controllableAdapter: NetdiskSyncFileAdapter = {
      async readJsonFile(provider, fileName, options) {
        if (!allowSuccess) {
          return new Promise<string | null>((_resolve, reject) => {
            options?.signal?.addEventListener('abort', () => {
              abortedSignals.push(options.signal!);
              reject(createSyncAbortError());
            });
          });
        }
        return memFiles.get(`${provider}:${fileName}`) ?? null;
      },
      async writeJsonFile(provider, fileName, content, options) {
        if (!allowSuccess) {
          return new Promise<void>((_resolve, reject) => {
            options?.signal?.addEventListener('abort', () => {
              abortedSignals.push(options.signal!);
              reject(createSyncAbortError());
            });
          });
        }
        memFiles.set(`${provider}:${fileName}`, content);
      },
    };
    setNetdiskSyncStorageAdapterForTest(controllableAdapter);

    act(() => {
      root.render(React.createElement(MultiDeviceSyncCard, {}));
    });

    // 1. Click "查看匹配码" -> opens independent ShowPairingCodeModal with ZERO tabs
    await act(async () => {
      (container.querySelector('[data-testid="view-pair-code-btn"]') as HTMLButtonElement).click();
    });
    const showModal = document.body.querySelector('[data-testid="show-pair-code-modal"]') as HTMLElement;
    expect(showModal).toBeTruthy();
    expect(showModal.querySelectorAll('[role="tab"]').length).toBe(0);
    expect(showModal.querySelectorAll('[role="tablist"]').length).toBe(0);
    expect(showModal.textContent).toContain('本机匹配码');
    expect(showModal.textContent).toContain('匹配码5分钟内有效');
    expect(showModal.querySelector('[data-testid="create-pair-loading"]')).toBeTruthy();

    // Close via ✕ while hanging -> closes immediately & aborts signal
    act(() => {
      (showModal.querySelector('[data-testid="sync-modal-close-btn"]') as HTMLButtonElement).click();
    });
    expect(document.body.querySelector('[data-testid="show-pair-code-modal"]')).toBeNull();
    expect(abortedSignals.length).toBeGreaterThanOrEqual(1);

    // Reopen and close via Escape while hanging
    const abortsBeforeEsc = abortedSignals.length;
    await act(async () => {
      (container.querySelector('[data-testid="view-pair-code-btn"]') as HTMLButtonElement).click();
    });
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(document.body.querySelector('[data-testid="show-pair-code-modal"]')).toBeNull();
    expect(abortedSignals.length).toBeGreaterThan(abortsBeforeEsc);

    // Reopen with healthy netdisk -> shows 6 individual rounded digit tiles
    allowSuccess = true;
    await act(async () => {
      (container.querySelector('[data-testid="view-pair-code-btn"]') as HTMLButtonElement).click();
    });
    await vi.waitFor(() => {
      expect(document.body.querySelector('[data-testid="pair-code-digit-5"]')?.textContent).toMatch(
        /^\d$/
      );
    });
    const renderedDigits = Array.from({ length: 6 }, (_, i) =>
      document.body.querySelector(`[data-testid="pair-code-digit-${i}"]`)?.textContent?.trim()
    ).join('');
    expect(renderedDigits).toMatch(/^\d{6}$/);
    expect(document.body.querySelector('[data-testid="pair-code-countdown"]')?.textContent).toMatch(
      /^0[45]:\d{2}$/
    );

    // Close via direct backdrop click
    const showBackdrop = document.body.querySelector('[data-testid="show-pair-code-modal"]') as HTMLElement;
    act(() => {
      simulateDirectBackdropClick(showBackdrop);
    });
    expect(document.body.querySelector('[data-testid="show-pair-code-modal"]')).toBeNull();

    // 2. Click "关联设备" -> opens independent EnterPairingCodeModal with ZERO tabs & 6 OTP inputs
    allowSuccess = false;
    await act(async () => {
      (container.querySelector('[data-testid="link-device-btn"]') as HTMLButtonElement).click();
    });
    const enterModal = document.body.querySelector('[data-testid="enter-pair-code-modal"]') as HTMLElement;
    expect(enterModal).toBeTruthy();
    expect(enterModal.querySelectorAll('[role="tab"]').length).toBe(0);
    expect(enterModal.querySelectorAll('[role="tablist"]').length).toBe(0);
    expect(enterModal.textContent).toContain('请输入另一台设备的匹配码');

    const otpInputs = Array.from(
      { length: 6 },
      (_, i) => enterModal.querySelector(`[data-testid="pair-code-input-${i}"]`) as HTMLInputElement
    );
    expect(otpInputs.every(Boolean)).toBe(true);

    // Clicking "如何找到设备匹配码" expands 2-step guide
    expect(enterModal.querySelector('[data-testid="how-to-find-pair-code-tip"]')).toBeNull();
    act(() => {
      (enterModal.querySelector('[data-testid="how-to-find-pair-code-btn"]') as HTMLButtonElement).click();
    });
    expect(enterModal.querySelector('[data-testid="how-to-find-pair-code-tip"]')).toBeTruthy();

    // Typing digits advances across slots and auto-submits on the 6th digit
    const abortsBeforeClaim = abortedSignals.length;
    await act(async () => {
      setInputValue(otpInputs[0], '0');
    });
    await act(async () => {
      setInputValue(otpInputs[1], '8');
    });
    await act(async () => {
      setInputValue(otpInputs[2], '7');
    });
    await act(async () => {
      setInputValue(otpInputs[3], '3');
    });
    await act(async () => {
      setInputValue(otpInputs[4], '0');
    });
    await act(async () => {
      setInputValue(otpInputs[5], '9');
    });

    expect(enterModal.querySelector('[data-testid="claim-pair-loading"]')).toBeTruthy();
    expect(otpInputs[0].readOnly).toBe(true);

    // Close via ✕ while claiming -> aborts immediately
    act(() => {
      (enterModal.querySelector('[data-testid="sync-modal-close-btn"]') as HTMLButtonElement).click();
    });
    expect(document.body.querySelector('[data-testid="enter-pair-code-modal"]')).toBeNull();
    expect(abortedSignals.length).toBeGreaterThan(abortsBeforeClaim);
  });

  it('displays timeout error and working retry button on ShowPairingCodeModal and EnterPairingCodeModal', async () => {
    saveCloudCredentials({ quarkCookie: '__pus=ok; __puus=ok' });
    selectSyncDrive('quark');

    let shouldFail = true;
    const mem = new Map<string, string>();
    setNetdiskSyncStorageAdapterForTest({
      async readJsonFile(provider, fileName) {
        if (shouldFail) throw new Error(SYNC_TIMEOUT_ERROR_MESSAGE);
        return mem.get(`${provider}:${fileName}`) ?? null;
      },
      async writeJsonFile(provider, fileName, content) {
        if (shouldFail) throw new Error(SYNC_TIMEOUT_ERROR_MESSAGE);
        mem.set(`${provider}:${fileName}`, content);
      },
    });

    expect(SYNC_REQUEST_TIMEOUT_MS).toBe(10_000);

    // ShowPairingCodeModal failure -> displays error + "重新获取" -> succeeds after recovery
    await act(async () => {
      root.render(
        React.createElement(ShowPairingCodeModal, {
          provider: 'quark',
          onPaired: vi.fn(),
          onClose: vi.fn(),
        })
      );
    });
    await vi.waitFor(() => {
      expect(document.body.querySelector('[data-testid="create-pair-error"]')?.textContent).toBe(
        SYNC_TIMEOUT_ERROR_MESSAGE
      );
    });

    shouldFail = false;
    await act(async () => {
      (document.body.querySelector('[data-testid="retry-create-pair-btn"]') as HTMLButtonElement).click();
    });
    await vi.waitFor(() => {
      expect(document.body.querySelector('[data-testid="pair-code-digit-0"]')?.textContent).toMatch(
        /^\d$/
      );
    });

    // EnterPairingCodeModal failure -> displays error + "重试" button
    shouldFail = true;
    await act(async () => {
      root.render(
        React.createElement(EnterPairingCodeModal, {
          provider: 'quark',
          onPaired: vi.fn(),
          onClose: vi.fn(),
        })
      );
    });

    const firstInput = document.body.querySelector(
      '[data-testid="pair-code-input-0"]'
    ) as HTMLInputElement;
    await act(async () => {
      setInputValue(firstInput, '087309');
    });
    await vi.waitFor(() => {
      expect(document.body.querySelector('[data-testid="claim-pair-error"]')?.textContent).toBe(
        SYNC_TIMEOUT_ERROR_MESSAGE
      );
    });
    expect(document.body.querySelector('[data-testid="retry-claim-pair-btn"]')).toBeTruthy();
  });
});

describe('HistoryView & HomeVodView Remove Multi-Device Relay UI Badges While Keeping Smart Resume', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.clear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  const sampleHistory: WatchHistoryItem[] = [
    {
      id: 'missing_site::901',
      vod_id: '901',
      vod_name: '庆余年 第二季',
      vod_pic: '',
      siteKey: 'missing_site',
      siteName: '极速影视',
      lineIndex: 0,
      lineName: '主线',
      episodeIndex: 4,
      episodeName: '第05集',
      episodeUrl: 'https://example.com/5.m3u8',
      positionSec: 612,
      durationSec: 2700,
      updatedAt: Date.now(),
    },
  ];

  it('HistoryView has no MultiDeviceSyncCard, no 多端接力 copy, and no 接力观看 badge while still invoking onRelayHistoryItem', () => {
    const onRelay = vi.fn();

    // Empty state
    act(() => {
      root.render(
        React.createElement(HistoryView, {
          historyList: [],
          availableSiteKeys: new Set<string>(),
          onSelectVod: vi.fn(),
          onRelayHistoryItem: onRelay,
          onClearHistory: vi.fn(),
        })
      );
    });
    expect(container.querySelector('[data-testid="multi-device-sync-card-compact"]')).toBeNull();
    expect(container.textContent).not.toContain('多端接力');
    expect(container.textContent).toContain('观看过的影视将自动记录在这里');

    // Non-empty cross-site history item
    act(() => {
      root.render(
        React.createElement(HistoryView, {
          historyList: sampleHistory,
          availableSiteKeys: new Set(['other_site']),
          onSelectVod: vi.fn(),
          onRelayHistoryItem: onRelay,
          onClearHistory: vi.fn(),
        })
      );
    });
    expect(container.textContent).not.toContain('多端接力');
    expect(container.textContent).not.toContain('接力观看');
    expect(container.querySelector('.tv-poster-update-badge')).toBeNull();

    const posterCard = container.querySelector('.tv-poster-card') as HTMLElement;
    expect(posterCard).toBeTruthy();
    act(() => {
      posterCard.click();
    });
    expect(onRelay).toHaveBeenCalledWith(sampleHistory[0]);
  });

  it('HomeVodView continue watching shelf shows 普通「继续观看」without 多端接力 or 接力观看 badges', () => {
    const mockSite: TvBoxSite = {
      key: 'main_site',
      name: '主力影视',
      type: 1,
      api: 'https://example.com/api',
      capability: 'ready',
    };

    act(() => {
      root.render(
        React.createElement(HomeVodView, {
          site: mockSite,
          hasSubscription: true,
          categories: [],
          activeCategoryId: '__recommend__',
          items: [
            {
              vod_id: '1',
              vod_name: '测试电影',
              vod_pic: '',
              siteKey: 'main_site',
              siteName: '主力影视',
            },
          ],
          loading: false,
          loadingMore: false,
          hasMore: false,
          errorMsg: null,
          relayHistoryList: sampleHistory,
          availableSiteKeys: new Set(['main_site']),
          onSelectCategory: vi.fn(),
          onLoadMore: vi.fn(),
          onSelectVod: vi.fn(),
          onOpenConfig: vi.fn(),
          onOpenLiveConfig: vi.fn(),
          onOpenCloudConfig: vi.fn(),
          onOpenQrLogin: vi.fn(),
        })
      );
    });

    const shelf = container.querySelector('[data-testid="home-continue-relay-shelf"]');
    expect(shelf).toBeTruthy();
    expect(shelf?.querySelector('h3')?.textContent).toBe('继续观看');
    expect(shelf?.textContent).not.toContain('多端接力');
    expect(shelf?.textContent).not.toContain('接力观看');
  });
});
