// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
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
  type NetdiskSyncFileAdapter,
  resolvePairingExpiresAtMs,
  PAIR_CODE_TTL_SEC,
  selectSyncDrive,
  SYNC_REQUEST_TIMEOUT_MS,
  SYNC_TIMEOUT_ERROR_MESSAGE,
} from '../../src/sync/e2eeSync';
import {
  createSyncAbortError,
  setNetdiskSyncStorageAdapterForTest,
} from '../../src/sync/netdiskSyncStorage';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('Netdisk Sync AbortSignal, Clock-Drift Anchoring & Retry Recovery', () => {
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

  it('anchors 5-minute TTL under 2-hour clock drift and cancels createPairingCode / claimPairingCode immediately on AbortSignal', async () => {
    const fixedNow = 1_750_000_000_000;
    const ttlMs = PAIR_CODE_TTL_SEC * 1000;
    expect(resolvePairingExpiresAtMs(fixedNow + 2 * 3600_000 + ttlMs, fixedNow)).toBe(fixedNow + ttlMs);
    expect(resolvePairingExpiresAtMs(fixedNow - 2 * 3600_000 + ttlMs, fixedNow)).toBe(fixedNow + ttlMs);

    saveCloudCredentials({ quarkCookie: '__pus=ok; __puus=ok', quarkNickname: '测试夸克' });
    selectSyncDrive('quark');

    const hangingAdapter: NetdiskSyncFileAdapter = {
      readJsonFile(_provider, _fileName, options) {
        return new Promise<string | null>((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => reject(createSyncAbortError()));
        });
      },
      writeJsonFile(_provider, _fileName, _content, options) {
        return new Promise<void>((_resolve, reject) => {
          options?.signal?.addEventListener('abort', () => reject(createSyncAbortError()));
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

  it('supports switching logged-in sync drive and retries cleanly after timeout on pairing modals', async () => {
    saveCloudCredentials({
      quarkCookie: '__pus=q1; __puus=q2',
      quarkNickname: '夸克主号',
      aliRefreshToken: 'ali_tok_1',
      aliNickname: '阿里主号',
    });

    act(() => {
      root.render(React.createElement(MultiDeviceSyncCard, { onOpenQrLogin: vi.fn() }));
    });
    act(() => {
      (container.querySelector('[data-testid="sync-select-drive-ali"]') as HTMLButtonElement).click();
    });
    expect(getSyncDriveProvider()).toBe('ali');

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
      expect(document.body.querySelector('[data-testid="pair-code-digit-0"]')?.textContent).toMatch(/^\d$/);
    });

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
    const firstInput = document.body.querySelector('[data-testid="pair-code-input-0"]') as HTMLInputElement;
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
