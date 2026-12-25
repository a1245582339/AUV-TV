// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  MultiDeviceSyncCard,
  MultiDeviceSyncModal,
} from '../../src/components/MultiDeviceSyncCard';
import {
  buildLocalSyncState,
  claimPairingCode,
  createPairingCode,
  disconnectLocalSync,
  fetchWithTimeout,
  generateSyncCredentials,
  getSyncCredentials,
  getSyncRuntimeMeta,
  isAbortError,
  PAIR_CODE_TTL_SEC,
  pullSyncStateFromBox,
  pushSyncStateToBox,
  resolvePairingExpiresAtMs,
  saveSyncCredentials,
  SYNC_REQUEST_TIMEOUT_MS,
  SYNC_TIMEOUT_ERROR_MESSAGE,
} from '../../src/sync/e2eeSync';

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

describe('Sync HTTP Timeout, AbortSignal Cancellation & Parallel Pairing Creation', () => {
  beforeEach(() => {
    localStorage.clear();
    disconnectLocalSync();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('enforces 8-second timeout and external AbortSignal across fetchWithTimeout and all sync endpoints', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });

    expect(SYNC_REQUEST_TIMEOUT_MS).toBe(8000);

    // 1. fetchWithTimeout aborts underlying fetch after 8s with clear Chinese timeout message
    let seenInnerSignal: AbortSignal | undefined;
    const hangingFetch: typeof fetch = vi.fn((_input, init) => {
      seenInnerSignal = init?.signal ?? undefined;
      return new Promise<Response>(() => {});
    });

    const timeoutPromise = fetchWithTimeout(
      'https://sync.auvtv.ccwu.cc/v1/pair/create',
      { method: 'POST' },
      { fetchImpl: hangingFetch }
    );
    const timeoutAssertion = expect(timeoutPromise).rejects.toThrow(SYNC_TIMEOUT_ERROR_MESSAGE);
    await vi.advanceTimersByTimeAsync(SYNC_REQUEST_TIMEOUT_MS);
    await timeoutAssertion;
    expect(seenInnerSignal?.aborted).toBe(true);

    // 2. External AbortController cancels immediately without waiting for timeout
    const extController = new AbortController();
    let abortInnerSignal: AbortSignal | undefined;
    const abortableFetch: typeof fetch = vi.fn((_input, init) => {
      abortInnerSignal = init?.signal ?? undefined;
      return new Promise<Response>(() => {});
    });

    const cancelPromise = fetchWithTimeout(
      'https://sync.auvtv.ccwu.cc/v1/pair/claim',
      { method: 'POST' },
      { fetchImpl: abortableFetch, signal: extController.signal }
    );
    extController.abort();
    await expect(cancelPromise).rejects.toSatisfy((err: unknown) => isAbortError(err));
    expect(abortInnerSignal?.aborted).toBe(true);

    // 3. pushSyncStateToBox & pullSyncStateFromBox apply 8s timeout cleanly
    const creds = generateSyncCredentials();
    saveSyncCredentials(creds);
    const hungPushFetch = vi.fn(() => new Promise<Response>(() => {}));
    const pushPromise = pushSyncStateToBox(creds, buildLocalSyncState(), {
      fetchImpl: hungPushFetch,
    });
    await vi.waitFor(() => expect(hungPushFetch).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(SYNC_REQUEST_TIMEOUT_MS);
    const pushRes = await pushPromise;
    expect(pushRes.ok).toBe(false);
    expect(pushRes.timedOut).toBe(true);
    expect(getSyncRuntimeMeta().dirty).toBe(true);

    const hungPullFetch = vi.fn(() => new Promise<Response>(() => {}));
    const pullPromise = pullSyncStateFromBox(creds, {
      fetchImpl: hungPullFetch,
    });
    await vi.waitFor(() => expect(hungPullFetch).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(SYNC_REQUEST_TIMEOUT_MS);
    const pullRes = await pullPromise;
    expect(pullRes.ok).toBe(false);
    expect(pullRes.timedOut).toBe(true);

    // 4. createPairingCode & claimPairingCode surface 8s timeout error
    let createPairCalls = 0;
    const createPromise = createPairingCode({
      fetchImpl: (input) => {
        const u = typeof input === 'string' ? input : input.toString();
        if (u.includes('/v1/pair/create')) createPairCalls += 1;
        return new Promise<Response>(() => {});
      },
    });
    const createTimeoutExpectation = expect(createPromise).rejects.toThrow(
      SYNC_TIMEOUT_ERROR_MESSAGE
    );
    await vi.waitFor(() => expect(createPairCalls).toBe(1));
    await vi.advanceTimersByTimeAsync(SYNC_REQUEST_TIMEOUT_MS);
    await createTimeoutExpectation;

    const hungClaimFetch = vi.fn(() => new Promise<Response>(() => {}));
    const claimPromise = claimPairingCode('583921', {
      fetchImpl: hungClaimFetch,
    });
    const claimTimeoutExpectation = expect(claimPromise).rejects.toThrow(
      SYNC_TIMEOUT_ERROR_MESSAGE
    );
    await vi.waitFor(() => expect(hungClaimFetch).toHaveBeenCalledTimes(1));
    await vi.advanceTimersByTimeAsync(SYNC_REQUEST_TIMEOUT_MS);
    await claimTimeoutExpectation;
  });

  it('runs initial snapshot push in parallel with /v1/pair/create and returns 6-digit code without waiting when snapshot upload hangs', async () => {
    let boxPutStarted = false;
    let boxPutResolved = false;
    let pairCreateSawPendingPut = false;

    const slowSnapshotFetch: typeof fetch = vi.fn(async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      const method = (init?.method || 'GET').toUpperCase();

      if (url.pathname.startsWith('/v1/box/') && method === 'PUT') {
        boxPutStarted = true;
        // Simulate a hung snapshot upload that never resolves before timeout
        return new Promise<Response>(() => {});
      }

      if (url.pathname === '/v1/pair/create' && method === 'POST') {
        pairCreateSawPendingPut = boxPutStarted && !boxPutResolved;
        return new Response(
          JSON.stringify({ ok: true, expiresAt: Date.now() + 600_000 }),
          { status: 200 }
        );
      }

      return new Response('Not Found', { status: 404 });
    });

    const startMs = Date.now();
    const session = await createPairingCode({
      fetchImpl: slowSnapshotFetch,
      timeoutMs: 8000,
      initialPushGraceMs: 60,
    });
    const elapsedMs = Date.now() - startMs;

    expect(pairCreateSawPendingPut).toBe(true);
    expect(session.code).toMatch(/^\d{6}$/);
    expect(session.qrDataUrl).toContain('data:image/');
    expect(elapsedMs).toBeLessThan(1500);
    // Snapshot failed/deferred -> dirty marked true for background retry
    expect(getSyncCredentials()?.boxId).toBe(session.boxId);
    expect(getSyncRuntimeMeta().dirty).toBe(true);
  });

  it('anchors pairing code expiresAtMs to local clock when device clock skews beyond 30s and clamps within [now + 1s, now + 10m]', async () => {
    const fixedNow = 1_750_000_000_000;
    const ttlMs = PAIR_CODE_TTL_SEC * 1000;

    // Direct helper assertions: 2h behind, 2h ahead, missing, and minor jitter within 30s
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

    // End-to-end createPairingCode check when local clock is 2h ahead or 2h behind server UTC
    let serverOffsetMs = 2 * 3600_000; // Local clock 2h behind server
    const skewedServerFetch: typeof fetch = vi.fn(async (input) => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      if (url.pathname.startsWith('/v1/box/')) {
        return new Response(JSON.stringify({ ok: true, version: 1, updatedAt: Date.now() }), {
          status: 200,
        });
      }
      if (url.pathname === '/v1/pair/create') {
        return new Response(
          JSON.stringify({
            ok: true,
            expiresAt: Date.now() + serverOffsetMs + ttlMs,
          }),
          { status: 200 }
        );
      }
      return new Response('Not Found', { status: 404 });
    });

    const beforeSlow = Date.now();
    const behindSession = await createPairingCode({ fetchImpl: skewedServerFetch });
    const afterSlow = Date.now();
    expect(behindSession.expiresAtMs).toBeGreaterThanOrEqual(beforeSlow + ttlMs - 500);
    expect(behindSession.expiresAtMs).toBeLessThanOrEqual(afterSlow + ttlMs);

    serverOffsetMs = -2 * 3600_000; // Local clock 2h ahead of server (server expiresAt < localNow!)
    const beforeFast = Date.now();
    const aheadSession = await createPairingCode({ fetchImpl: skewedServerFetch });
    const afterFast = Date.now();
    expect(aheadSession.expiresAtMs).toBeGreaterThan(afterFast);
    expect(aheadSession.expiresAtMs).toBeGreaterThanOrEqual(beforeFast + ttlMs - 500);
    expect(aheadSession.expiresAtMs).toBeLessThanOrEqual(afterFast + ttlMs);
  });
});

describe('MultiDeviceSyncModal Non-Blocking Cancel, Tab Switch & 8s Timeout Retry', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.clear();
    disconnectLocalSync();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('aborts in-flight createPairingCode and closes immediately via close button, backdrop click, or Escape during slow network', async () => {
    const abortedSignals: AbortSignal[] = [];
    let activeHangingRequests = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation((_input, init) => {
      activeHangingRequests += 1;
      if (init?.signal) {
        init.signal.addEventListener('abort', () => {
          abortedSignals.push(init.signal!);
        });
      }
      return new Promise<Response>(() => {});
    });

    act(() => {
      root.render(React.createElement(MultiDeviceSyncCard, { variant: 'settings' }));
    });

    const openBtn = container.querySelector('[data-testid="open-sync-modal-btn"]') as HTMLButtonElement;

    // Case 1: Close via top-right ✕ while "正在生成接力码…" network request is hanging in-flight
    await act(async () => {
      openBtn.click();
    });
    await act(async () => {
      (document.body.querySelector('[data-testid="sync-tab-create"]') as HTMLButtonElement).click();
    });
    expect(document.body.querySelector('[data-testid="create-pair-loading"]')).toBeTruthy();
    await vi.waitFor(() => {
      expect(activeHangingRequests).toBeGreaterThanOrEqual(2);
    });

    act(() => {
      (document.body.querySelector('[data-testid="sync-modal-close-btn"]') as HTMLButtonElement).click();
    });
    expect(document.body.querySelector('[data-testid="multi-device-sync-modal"]')).toBeNull();
    expect(abortedSignals.length).toBeGreaterThanOrEqual(2);
    // Unfinished code creation on an unconnected device leaves credentials clean
    expect(getSyncCredentials()).toBeNull();

    // Case 2: Reopen, switch to create tab, and close via direct backdrop click while hanging in-flight
    const prevRequests = activeHangingRequests;
    const prevAborts = abortedSignals.length;
    await act(async () => {
      openBtn.click();
    });
    await act(async () => {
      (document.body.querySelector('[data-testid="sync-tab-create"]') as HTMLButtonElement).click();
    });
    const backdrop = document.body.querySelector('[data-testid="multi-device-sync-modal"]') as HTMLElement;
    expect(backdrop).toBeTruthy();
    await vi.waitFor(() => {
      expect(activeHangingRequests).toBeGreaterThan(prevRequests);
    });

    act(() => {
      simulateDirectBackdropClick(backdrop);
    });
    expect(document.body.querySelector('[data-testid="multi-device-sync-modal"]')).toBeNull();
    expect(abortedSignals.length).toBeGreaterThan(prevAborts);

    // Case 3: Reopen, switch to create tab, and close via Escape key while hanging in-flight
    const prevRequestsBeforeEsc = activeHangingRequests;
    const prevAbortsBeforeEsc = abortedSignals.length;
    await act(async () => {
      openBtn.click();
    });
    await act(async () => {
      (document.body.querySelector('[data-testid="sync-tab-create"]') as HTMLButtonElement).click();
    });
    expect(document.body.querySelector('[data-testid="create-pair-loading"]')).toBeTruthy();
    await vi.waitFor(() => {
      expect(activeHangingRequests).toBeGreaterThan(prevRequestsBeforeEsc);
    });

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(document.body.querySelector('[data-testid="multi-device-sync-modal"]')).toBeNull();
    expect(abortedSignals.length).toBeGreaterThan(prevAbortsBeforeEsc);
  });

  it('aborts in-flight requests when switching segmented tabs during both creating and claiming states', async () => {
    let createFetchInFlight = 0;
    let claimFetchInFlight = 0;
    let createAbortedCount = 0;
    let claimAbortedCount = 0;
    let allowFastSuccess = false;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      if (allowFastSuccess) {
        if (url.pathname.startsWith('/v1/box/')) {
          return new Response(JSON.stringify({ ok: true, version: 1, updatedAt: Date.now() }), {
            status: 200,
          });
        }
        if (url.pathname === '/v1/pair/create') {
          return new Response(JSON.stringify({ ok: true, expiresAt: Date.now() + 600_000 }), {
            status: 200,
          });
        }
      }

      if (url.pathname === '/v1/pair/create') {
        createFetchInFlight += 1;
        init?.signal?.addEventListener('abort', () => {
          createAbortedCount += 1;
        });
      }
      if (url.pathname === '/v1/pair/claim') {
        claimFetchInFlight += 1;
        init?.signal?.addEventListener('abort', () => {
          claimAbortedCount += 1;
        });
      }
      return new Promise<Response>(() => {});
    });

    const onClose = vi.fn();
    await act(async () => {
      root.render(
        React.createElement(MultiDeviceSyncModal, {
          initialTab: 'create',
          onPaired: vi.fn(),
          onClose,
        })
      );
    });

    // Wait until /v1/pair/create HTTP request is in-flight and spinner is shown
    await vi.waitFor(() => {
      expect(document.body.querySelector('[data-testid="create-pair-loading"]')).toBeTruthy();
      expect(createFetchInFlight).toBe(1);
    });

    // Switch immediately to "输入接力码" while creating is stuck
    const claimTabBtn = document.body.querySelector('[data-testid="sync-tab-claim"]') as HTMLButtonElement;
    const createTabBtn = document.body.querySelector('[data-testid="sync-tab-create"]') as HTMLButtonElement;
    await act(async () => {
      claimTabBtn.click();
    });

    expect(document.body.querySelector('[data-testid="sync-claim-pane"]')).toBeTruthy();
    expect(createAbortedCount).toBe(1);

    // Enter 6 digits to trigger auto-claim while network is still hanging
    const pinInput = document.body.querySelector('[data-testid="claim-pair-code-input"]') as HTMLInputElement;
    expect(pinInput.readOnly).toBe(false);
    await act(async () => {
      setInputValue(pinInput, '583921');
    });

    expect(document.body.querySelector('[data-testid="claim-pair-loading"]')).toBeTruthy();
    await vi.waitFor(() => {
      expect(claimFetchInFlight).toBe(1);
    });
    // While claiming, input is read-only to prevent duplicate submit, while close & tab buttons remain active
    expect(pinInput.readOnly).toBe(true);
    expect(pinInput.disabled).toBe(false);
    expect(createTabBtn.disabled).toBe(false);
    expect(
      (document.body.querySelector('[data-testid="sync-modal-close-btn"]') as HTMLButtonElement)
        .disabled
    ).toBe(false);

    // Switch back to "生成接力码" while claiming is stuck -> immediately aborts claim!
    await act(async () => {
      createTabBtn.click();
    });
    expect(claimAbortedCount).toBe(1);
    expect(document.body.querySelector('[data-testid="sync-create-pane"]')).toBeTruthy();

    // Switch back to "输入接力码" (even before PBKDF2 finishes!) -> cancels cleanly and restores editable input
    await act(async () => {
      claimTabBtn.click();
    });
    const pinInputAfterReturn = document.body.querySelector(
      '[data-testid="claim-pair-code-input"]'
    ) as HTMLInputElement;
    expect(pinInputAfterReturn.readOnly).toBe(false);
    expect(document.body.querySelector('[data-testid="claim-pair-loading"]')).toBeNull();
    expect(document.body.querySelector('[data-testid="claim-pair-error"]')).toBeNull();

    // Now restore network and switch back to "生成接力码" -> generates 6-digit code cleanly
    allowFastSuccess = true;
    await act(async () => {
      createTabBtn.click();
    });
    await vi.waitFor(() => {
      expect(document.body.querySelector('[data-testid="pair-code-digits"]')).toBeTruthy();
    });

    // Trigger claiming again under slow network and verify closing modal aborts claim immediately
    allowFastSuccess = false;
    await act(async () => {
      claimTabBtn.click();
    });
    const pinInputForClose = document.body.querySelector(
      '[data-testid="claim-pair-code-input"]'
    ) as HTMLInputElement;
    await act(async () => {
      setInputValue(pinInputForClose, '749263');
    });
    expect(document.body.querySelector('[data-testid="claim-pair-loading"]')).toBeTruthy();
    await vi.waitFor(() => {
      expect(claimFetchInFlight).toBe(2);
    });

    act(() => {
      (document.body.querySelector('[data-testid="sync-modal-close-btn"]') as HTMLButtonElement).click();
    });
    expect(claimAbortedCount).toBe(2);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('displays timeout error and working retry button after 8 seconds on hung createPairingCode and claimPairingCode', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });

    let networkHealthy = false;
    let createRequests = 0;
    let claimRequests = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = new URL(typeof input === 'string' ? input : input.toString());
      if (url.pathname === '/v1/pair/create') createRequests += 1;
      if (url.pathname === '/v1/pair/claim') claimRequests += 1;
      if (!networkHealthy) {
        return new Promise<Response>(() => {});
      }
      if (url.pathname.startsWith('/v1/box/')) {
        return new Response(JSON.stringify({ ok: true, version: 1, updatedAt: Date.now() }), {
          status: 200,
        });
      }
      if (url.pathname === '/v1/pair/create') {
        return new Response(JSON.stringify({ ok: true, expiresAt: Date.now() + 600_000 }), {
          status: 200,
        });
      }
      if (url.pathname === '/v1/pair/claim') {
        return new Response(JSON.stringify({ ok: false }), { status: 404 });
      }
      return new Response('Not Found', { status: 404 });
    });

    await act(async () => {
      root.render(
        React.createElement(MultiDeviceSyncModal, {
          initialTab: 'create',
          onPaired: vi.fn(),
          onClose: vi.fn(),
        })
      );
    });

    // Wait until /v1/pair/create reaches fetchWithTimeout and registers its 8s timer
    await vi.waitFor(() => {
      expect(createRequests).toBe(1);
    });
    expect(document.body.querySelector('[data-testid="create-pair-loading"]')).toBeTruthy();

    // Advance to 8-second timeout
    await act(async () => {
      await vi.advanceTimersByTimeAsync(SYNC_REQUEST_TIMEOUT_MS);
    });

    expect(document.body.querySelector('[data-testid="create-pair-loading"]')).toBeNull();
    const createErrEl = document.body.querySelector('[data-testid="create-pair-error"]');
    expect(createErrEl?.textContent).toBe(SYNC_TIMEOUT_ERROR_MESSAGE);

    const retryCreateBtn = document.body.querySelector(
      '[data-testid="retry-create-pair-btn"]'
    ) as HTMLButtonElement;
    expect(retryCreateBtn).toBeTruthy();
    expect(retryCreateBtn.textContent).toBe('重试');

    // Recover network and click "重试" -> generates 6-digit code
    networkHealthy = true;
    vi.useRealTimers();
    await act(async () => {
      retryCreateBtn.click();
    });
    await vi.waitFor(() => {
      expect(document.body.querySelector('[data-testid="pair-code-digits"]')).toBeTruthy();
    });

    // Switch to claim tab, simulate 8s timeout on claim, verify timeout message & retry button
    vi.useFakeTimers({ shouldAdvanceTime: true });
    networkHealthy = false;
    await act(async () => {
      (document.body.querySelector('[data-testid="sync-tab-claim"]') as HTMLButtonElement).click();
    });
    const pinInput = document.body.querySelector(
      '[data-testid="claim-pair-code-input"]'
    ) as HTMLInputElement;
    await act(async () => {
      setInputValue(pinInput, '839261');
    });
    await vi.waitFor(() => {
      expect(claimRequests).toBe(1);
    });
    expect(document.body.querySelector('[data-testid="claim-pair-loading"]')).toBeTruthy();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(SYNC_REQUEST_TIMEOUT_MS);
    });

    expect(document.body.querySelector('[data-testid="claim-pair-loading"]')).toBeNull();
    expect(pinInput.readOnly).toBe(false);
    const claimErrEl = document.body.querySelector('[data-testid="claim-pair-error"]');
    expect(claimErrEl?.textContent).toBe(SYNC_TIMEOUT_ERROR_MESSAGE);
    const retryClaimBtn = document.body.querySelector(
      '[data-testid="retry-claim-pair-btn"]'
    ) as HTMLButtonElement;
    expect(retryClaimBtn).toBeTruthy();
    expect(retryClaimBtn.textContent).toBe('重试');

    // Clicking retry triggers a new claim attempt immediately
    networkHealthy = true;
    vi.useRealTimers();
    await act(async () => {
      retryClaimBtn.click();
    });
    await vi.waitFor(() => {
      expect(
        document.body.querySelector('[data-testid="claim-pair-error"]')?.textContent
      ).toContain('不存在或已过期');
    });
  });
});
