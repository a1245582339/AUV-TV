import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as webAccessModule from '../../src/auth/webAccess';
import type { WebAccessState } from '../../src/auth/webAccess';
import { CloudSettingsView } from '../../src/components/CloudSettingsView';
import { DOCS_SITE_URL, TopNavBar } from '../../src/components/TopNavBar';
import { UpdateModal } from '../../src/components/UpdateModal';
import {
  AUTO_UPDATE_CHECK_INTERVAL_MS,
  AUTO_UPDATE_STARTUP_DELAY_MS,
  createInitialUpdaterState,
  DESKTOP_DOWNLOAD_PAGE_URL,
  formatDownloadSpeed,
  formatUpdaterError,
  getAutoCheckUpdates,
  getLastUpdateCheckAt,
  getSkippedUpdateVersion,
  setAutoCheckUpdatesStorage,
  setLastUpdateCheckAt,
  setSkippedUpdateVersion,
  shouldRunScheduledAutoCheck,
  UPDATE_STORAGE_KEYS,
  useDesktopUpdater,
  type DesktopEnvInfo,
  type DesktopUpdateDownloadEvent,
  type DesktopUpdateHandle,
  type DesktopUpdaterController,
  type DesktopUpdaterState,
  type DesktopUpdaterTransport,
} from '../../src/updater/desktopUpdater';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeWebAccess(overrides: Partial<WebAccessState> = {}): WebAccessState {
  return {
    loaded: true,
    isDesktopClient: false,
    authenticated: false,
    authConfigured: true,
    needsBootstrap: false,
    user: null,
    isAdmin: false,
    canUseWebNetdisk: false,
    appDownloadUrl: DESKTOP_DOWNLOAD_PAGE_URL,
    ...overrides,
  };
}

function makeMockTransport(
  overrides: Partial<DesktopUpdaterTransport> = {}
): DesktopUpdaterTransport {
  const defaultEnv: DesktopEnvInfo = {
    version: '1.1.1',
    os: 'macos',
    arch: 'aarch64',
    platformLabel: 'macOS Apple Silicon',
    proxyPort: 18421,
    appDataDir: '/Users/tester/Library/Application Support/com.auv.desktop',
  };
  return {
    isDesktopRuntime: vi.fn(() => true),
    getDesktopEnvInfo: vi.fn(async () => defaultEnv),
    getAppVersion: vi.fn(async () => defaultEnv.version),
    checkForUpdate: vi.fn(async () => null),
    relaunchApp: vi.fn(async () => {}),
    focusMainWindow: vi.fn(async () => {}),
    openAppDataDir: vi.fn(async () => {}),
    openExternalUrl: vi.fn(async () => {}),
    ...overrides,
  };
}

function dispatchDirectBackdropClick(el: HTMLElement) {
  act(() => {
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 }));
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, button: 0 }));
    el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
  });
}

function setReactInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  setter?.call(input, value);
  input.dispatchEvent(new Event('input', { bubbles: true }));
}

describe('Desktop Updater Storage & Schedule Helpers', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('defaults auv_auto_check_updates to true and persists OFF/ON toggles', () => {
    expect(localStorage.getItem(UPDATE_STORAGE_KEYS.AUTO_CHECK)).toBeNull();
    expect(getAutoCheckUpdates()).toBe(true);

    setAutoCheckUpdatesStorage(false);
    expect(localStorage.getItem('auv_auto_check_updates')).toBe('false');
    expect(getAutoCheckUpdates()).toBe(false);

    setAutoCheckUpdatesStorage(true);
    expect(localStorage.getItem('auv_auto_check_updates')).toBe('true');
    expect(getAutoCheckUpdates()).toBe(true);
  });

  it('gates scheduled auto-check on 48h (2-day) interval and auto-check toggle', () => {
    const baseNow = 1_700_000_000_000;
    expect(AUTO_UPDATE_CHECK_INTERVAL_MS).toBe(2 * 24 * 60 * 60 * 1000);
    // Never checked + auto-check ON -> due
    expect(shouldRunScheduledAutoCheck(baseNow)).toBe(true);

    // Checked 1 hour ago -> not due
    setLastUpdateCheckAt(baseNow - 3_600_000);
    expect(getLastUpdateCheckAt()).toBe(baseNow - 3_600_000);
    expect(shouldRunScheduledAutoCheck(baseNow)).toBe(false);

    // Checked 24h ago -> still not due (2-day interval)
    setLastUpdateCheckAt(baseNow - 24 * 3_600_000);
    expect(shouldRunScheduledAutoCheck(baseNow)).toBe(false);

    // Checked 48h ago -> due
    setLastUpdateCheckAt(baseNow - AUTO_UPDATE_CHECK_INTERVAL_MS);
    expect(shouldRunScheduledAutoCheck(baseNow)).toBe(true);

    // Toggle OFF -> never due
    setAutoCheckUpdatesStorage(false);
    expect(shouldRunScheduledAutoCheck(baseNow)).toBe(false);
  });

  it('persists normalized skipped version and formats macOS read-only DMG errors cleanly', () => {
    setSkippedUpdateVersion('v1.2.3');
    expect(localStorage.getItem('auv_skipped_update_version')).toBe('1.2.3');
    expect(getSkippedUpdateVersion()).toBe('1.2.3');

    const dmgErr = formatUpdaterError(
      new Error('EROFS: read-only file system while replacing AUV.app in /Volumes/AUV'),
      'install',
      'macos'
    );
    expect(dmgErr).toContain('应用程序');
    expect(dmgErr).toContain('前往下载页');

    const sigErr = formatUpdaterError(new Error('minisign signature verify failed'), 'install', 'macos');
    expect(sigErr).toContain('签名');
  });
});

describe('useDesktopUpdater Lifecycle & RetroWin Parity', () => {
  let container: HTMLDivElement;
  let root: Root;
  let latestCtrl: DesktopUpdaterController | null = null;

  beforeEach(() => {
    localStorage.clear();
    latestCtrl = null;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    vi.useRealTimers();
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  const HookHarness: React.FC<{
    isDesktopClient: boolean;
    transport: DesktopUpdaterTransport;
    now?: () => number;
  }> = ({ isDesktopClient, transport, now }) => {
    const ctrl = useDesktopUpdater({
      isDesktopClient,
      transport,
      now,
    });
    latestCtrl = ctrl;
    return null;
  };

  it('runs silent startup check 5s after launch when >=48h elapsed, and stays silent when up-to-date or error', async () => {
    vi.useFakeTimers();
    const fixedNow = 1_750_000_000_000;
    const transport = makeMockTransport({
      checkForUpdate: vi.fn(async () => null),
    });

    await act(async () => {
      root.render(
        React.createElement(HookHarness, {
          isDesktopClient: true,
          transport,
          now: () => fixedNow,
        })
      );
      await Promise.resolve();
    });

    // Before 5s: must not have checked yet
    await act(async () => {
      vi.advanceTimersByTime(AUTO_UPDATE_STARTUP_DELAY_MS - 100);
      await Promise.resolve();
    });
    expect(transport.checkForUpdate).not.toHaveBeenCalled();

    // At 5s: triggers background check silently
    await act(async () => {
      vi.advanceTimersByTime(150);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(transport.checkForUpdate).toHaveBeenCalledTimes(1);
    expect(latestCtrl?.state.modalOpen).toBe(false);
    expect(latestCtrl?.state.phase).toBe('idle');
    expect(getLastUpdateCheckAt()).toBe(fixedNow);
  });

  it('respects autoCheckUpdates=false and 48h interval gate on startup', async () => {
    vi.useFakeTimers();
    const fixedNow = 1_750_000_000_000;
    setAutoCheckUpdatesStorage(false);
    const transport = makeMockTransport();

    await act(async () => {
      root.render(
        React.createElement(HookHarness, {
          isDesktopClient: true,
          transport,
          now: () => fixedNow,
        })
      );
      await Promise.resolve();
    });
    await act(async () => {
      vi.advanceTimersByTime(AUTO_UPDATE_STARTUP_DELAY_MS + 1000);
      await Promise.resolve();
    });
    expect(transport.checkForUpdate).not.toHaveBeenCalled();

    // Re-enable toggle, but set last check 36 hours ago -> still gated (< 48h)
    act(() => {
      root.unmount();
    });
    root = createRoot(container);
    setAutoCheckUpdatesStorage(true);
    setLastUpdateCheckAt(fixedNow - 36 * 3_600_000);

    await act(async () => {
      root.render(
        React.createElement(HookHarness, {
          isDesktopClient: true,
          transport,
          now: () => fixedNow,
        })
      );
      await Promise.resolve();
    });
    await act(async () => {
      vi.advanceTimersByTime(AUTO_UPDATE_STARTUP_DELAY_MS + 1000);
      await Promise.resolve();
    });
    expect(transport.checkForUpdate).not.toHaveBeenCalled();
  });

  it('keeps skipped version silent in auto-check, but shows it on manual check', async () => {
    vi.useFakeTimers();
    setSkippedUpdateVersion('1.2.0');
    const closeSpy = vi.fn(async () => {});
    const mockHandle: DesktopUpdateHandle = {
      version: '1.2.0',
      currentVersion: '1.1.1',
      body: '## 新特性\n- 自动更新',
      downloadAndInstall: vi.fn(async () => {}),
      close: closeSpy,
    };
    const transport = makeMockTransport({
      checkForUpdate: vi.fn(async () => mockHandle),
    });

    await act(async () => {
      root.render(
        React.createElement(HookHarness, {
          isDesktopClient: true,
          transport,
        })
      );
      await Promise.resolve();
    });
    await act(async () => {
      vi.advanceTimersByTime(AUTO_UPDATE_STARTUP_DELAY_MS + 50);
      await Promise.resolve();
      await Promise.resolve();
    });

    // Background check stayed 100% silent for skipped version
    expect(transport.checkForUpdate).toHaveBeenCalledTimes(1);
    expect(latestCtrl?.state.modalOpen).toBe(false);
    expect(latestCtrl?.state.phase).toBe('idle');
    expect(transport.focusMainWindow).not.toHaveBeenCalled();
    expect(closeSpy).toHaveBeenCalledTimes(1);

    // Manual check overrides skipped version and opens available modal
    await act(async () => {
      await latestCtrl!.checkForUpdates({ manual: true });
    });
    expect(latestCtrl?.state.modalOpen).toBe(true);
    expect(latestCtrl?.state.phase).toBe('available');
    expect(latestCtrl?.state.availableUpdate?.version).toBe('1.2.0');
  });

  it('focuses main window and opens modal when startup auto-check finds a newer non-skipped version, then downloads and relaunches', async () => {
    vi.useFakeTimers();
    let emitProgress: ((e: DesktopUpdateDownloadEvent) => void) | undefined;
    let finishDownload!: () => void;

    const mockHandle: DesktopUpdateHandle = {
      version: '1.3.0',
      currentVersion: '1.1.1',
      body: '- 修复高码率网盘缓冲',
      downloadAndInstall: vi.fn(
        (onEvent) =>
          new Promise<void>((resolve) => {
            emitProgress = onEvent;
            finishDownload = resolve;
          })
      ),
      close: vi.fn(async () => {}),
    };
    const transport = makeMockTransport({
      checkForUpdate: vi.fn(async () => mockHandle),
    });

    await act(async () => {
      root.render(
        React.createElement(HookHarness, {
          isDesktopClient: true,
          transport,
        })
      );
      await Promise.resolve();
    });
    await act(async () => {
      vi.advanceTimersByTime(AUTO_UPDATE_STARTUP_DELAY_MS + 50);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(transport.focusMainWindow).toHaveBeenCalledTimes(1);
    expect(latestCtrl?.state.modalOpen).toBe(true);
    expect(latestCtrl?.state.phase).toBe('available');
    expect(latestCtrl?.hasAvailableUpdate).toBe(true);

    // Start download & install
    let installPromise!: Promise<void>;
    act(() => {
      installPromise = latestCtrl!.installAvailableUpdate();
    });
    expect(latestCtrl?.state.phase).toBe('downloading');

    act(() => {
      emitProgress?.({ event: 'Started', data: { contentLength: 10_000_000 } });
      emitProgress?.({ event: 'Progress', data: { chunkLength: 4_000_000 } });
    });
    expect(latestCtrl?.state.progress.downloadedBytes).toBe(4_000_000);
    expect(latestCtrl?.state.progress.totalBytes).toBe(10_000_000);
    expect(latestCtrl?.state.progress.percent).toBe(40);

    act(() => {
      emitProgress?.({ event: 'Finished' });
    });
    expect(latestCtrl?.state.phase).toBe('installing');

    await act(async () => {
      finishDownload();
      await installPromise;
    });
    expect(latestCtrl?.state.phase).toBe('ready-to-relaunch');
    expect(latestCtrl?.state.modalOpen).toBe(true);

    await act(async () => {
      await latestCtrl!.relaunchNow();
    });
    expect(transport.relaunchApp).toHaveBeenCalledTimes(1);
  });

  it('stays completely silent when background check throws network error, and shows error modal on manual check', async () => {
    vi.useFakeTimers();
    const transport = makeMockTransport({
      checkForUpdate: vi.fn(async () => {
        throw new Error('Failed to send request: network timeout');
      }),
    });

    await act(async () => {
      root.render(
        React.createElement(HookHarness, {
          isDesktopClient: true,
          transport,
        })
      );
      await Promise.resolve();
    });
    await act(async () => {
      vi.advanceTimersByTime(AUTO_UPDATE_STARTUP_DELAY_MS + 50);
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(transport.checkForUpdate).toHaveBeenCalledTimes(1);
    expect(latestCtrl?.state.modalOpen).toBe(false);
    expect(latestCtrl?.state.phase).toBe('idle');

    await act(async () => {
      await latestCtrl!.checkForUpdates({ manual: true });
    });
    expect(latestCtrl?.state.modalOpen).toBe(true);
    expect(latestCtrl?.state.phase).toBe('error');
    expect(latestCtrl?.state.errorTitle).toBe('无法检查更新');
    expect(latestCtrl?.state.errorMessage).toContain('无法连接到更新服务器');
  });

  it('supports Windows installing hint and cancel during in-flight manual check', async () => {
    let resolveCheck!: (val: DesktopUpdateHandle | null) => void;
    const winEnv: DesktopEnvInfo = {
      version: '1.1.1',
      os: 'windows',
      arch: 'x86_64',
      platformLabel: 'Windows 64位',
      proxyPort: 23456,
      appDataDir: 'C:\\Users\\Test\\AppData\\Roaming\\com.auv.desktop',
    };
    const transport = makeMockTransport({
      getDesktopEnvInfo: vi.fn(async () => winEnv),
      checkForUpdate: vi.fn(
        () =>
          new Promise<DesktopUpdateHandle | null>((resolve) => {
            resolveCheck = resolve;
          })
      ),
    });

    await act(async () => {
      root.render(
        React.createElement(HookHarness, {
          isDesktopClient: true,
          transport,
        })
      );
      await Promise.resolve();
    });

    expect(latestCtrl?.state.isWindowsPlatform).toBe(true);

    let checkPromise!: Promise<void>;
    act(() => {
      checkPromise = latestCtrl!.checkForUpdates({ manual: true });
    });
    expect(latestCtrl?.state.phase).toBe('checking');
    expect(latestCtrl?.state.modalOpen).toBe(true);

    // User cancels mid-check
    act(() => {
      latestCtrl!.cancelActiveOperation();
    });
    expect(latestCtrl?.state.modalOpen).toBe(false);
    expect(latestCtrl?.state.phase).toBe('idle');

    // Late resolution is ignored cleanly and resource is closed
    const closeLate = vi.fn(async () => {});
    await act(async () => {
      resolveCheck({
        version: '1.2.0',
        currentVersion: '1.1.1',
        downloadAndInstall: vi.fn(async () => {}),
        close: closeLate,
      });
      await checkPromise;
    });
    expect(latestCtrl?.state.modalOpen).toBe(false);
    expect(closeLate).toHaveBeenCalledTimes(1);
  });

  it('supports remindLater (keeps available pill/dot) and skipCurrentUpdate (persists skipped version)', async () => {
    const closeSpy = vi.fn(async () => {});
    const mockHandle: DesktopUpdateHandle = {
      version: '1.4.0',
      currentVersion: '1.1.1',
      body: '- 改进稳定性',
      downloadAndInstall: vi.fn(async () => {}),
      close: closeSpy,
    };
    const transport = makeMockTransport({
      checkForUpdate: vi.fn(async () => mockHandle),
    });

    await act(async () => {
      root.render(
        React.createElement(HookHarness, {
          isDesktopClient: true,
          transport,
        })
      );
      await Promise.resolve();
    });

    await act(async () => {
      await latestCtrl!.checkForUpdates({ manual: true });
    });
    expect(latestCtrl?.state.modalOpen).toBe(true);
    expect(latestCtrl?.hasAvailableUpdate).toBe(true);

    // Remind later closes modal but retains availableUpdate indicator
    act(() => {
      latestCtrl!.remindLater();
    });
    expect(latestCtrl?.state.modalOpen).toBe(false);
    expect(latestCtrl?.hasAvailableUpdate).toBe(true);

    // Reopen modal directly from available indicator
    act(() => {
      latestCtrl!.openModal();
    });
    expect(latestCtrl?.state.modalOpen).toBe(true);
    expect(latestCtrl?.state.phase).toBe('available');

    // Skip this version persists version, closes handle, clears availableUpdate
    act(() => {
      latestCtrl!.skipCurrentUpdate();
    });
    expect(latestCtrl?.state.modalOpen).toBe(false);
    expect(latestCtrl?.hasAvailableUpdate).toBe(false);
    expect(getSkippedUpdateVersion()).toBe('1.4.0');
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });
});

describe('UpdateModal UI — All 6 Sparkle/RetroWin States', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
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

  function renderModal(
    statePatch: Partial<DesktopUpdaterState>,
    callbacks: Partial<{
      onClose: () => void;
      onCancel: () => void;
      onSkipVersion: () => void;
      onRemindLater: () => void;
      onInstallUpdate: () => void;
      onRelaunchNow: () => void;
      onOpenDownloadPage: () => void;
    }> = {}
  ) {
    const state: DesktopUpdaterState = {
      ...createInitialUpdaterState(),
      currentVersion: '1.1.1',
      modalOpen: true,
      ...statePatch,
    };
    const handlers = {
      onClose: vi.fn(),
      onCancel: vi.fn(),
      onSkipVersion: vi.fn(),
      onRemindLater: vi.fn(),
      onInstallUpdate: vi.fn(),
      onRelaunchNow: vi.fn(),
      onOpenDownloadPage: vi.fn(),
      ...callbacks,
    };
    act(() => {
      root.render(React.createElement(UpdateModal, { state, ...handlers }));
    });
    return handlers;
  }

  it('renders checking state with indeterminate bar and cancel button', () => {
    const handlers = renderModal({ phase: 'checking' });
    const modal = document.body.querySelector('[data-testid="update-modal"]') as HTMLElement;
    expect(modal.textContent).toContain('正在检查更新…');
    expect(modal.querySelector('img[src^="/favicon.svg"]')).not.toBeNull();
    expect(modal.querySelector('.tv-update-progress-track.is-indeterminate')).not.toBeNull();

    const cancelBtn = modal.querySelector('[data-testid="update-cancel-btn"]') as HTMLButtonElement;
    act(() => {
      cancelBtn.click();
    });
    expect(handlers.onCancel).toHaveBeenCalledTimes(1);
  });

  it('renders up-to-date state with current version and 好 button', () => {
    const handlers = renderModal({ phase: 'up-to-date', currentVersion: '1.1.4' });
    const modal = document.body.querySelector('[data-testid="update-modal"]') as HTMLElement;
    expect(modal.textContent).toContain('您使用的就是最新版！');
    expect(modal.textContent).toContain('地道影视 · AUV v1.1.4 是当前的最新版本。');

    const okBtn = modal.querySelector('[data-testid="update-ok-btn"]') as HTMLButtonElement;
    act(() => {
      okBtn.click();
    });
    expect(handlers.onClose).toHaveBeenCalledTimes(1);
  });

  it('renders available state with formatted release notes and 3 Sparkle buttons', () => {
    const handlers = renderModal({
      phase: 'available',
      currentVersion: '1.1.1',
      availableUpdate: {
        version: '1.2.0',
        currentVersion: '1.1.1',
        date: '2026-12-23T08:00:00Z',
        body: '## 本次更新\n- 支持 macOS 与 Windows 自动更新\n- **更快**的 4K 云盘缓冲',
      },
    });
    const modal = document.body.querySelector('[data-testid="update-modal"]') as HTMLElement;
    expect(modal.textContent).toContain('发现新版本');
    expect(modal.textContent).toContain(
      '地道影视 · AUV v1.2.0 可供下载，您现在的版本是 v1.1.1。要现在下载吗？'
    );

    const notes = modal.querySelector('[data-testid="update-release-notes"]') as HTMLElement;
    expect(notes.querySelector('h4')?.textContent).toBe('本次更新');
    expect(notes.querySelectorAll('li').length).toBe(2);
    expect(notes.querySelector('strong')?.textContent).toBe('更快');

    act(() => {
      (modal.querySelector('[data-testid="update-skip-btn"]') as HTMLButtonElement).click();
      (modal.querySelector('[data-testid="update-later-btn"]') as HTMLButtonElement).click();
      (modal.querySelector('[data-testid="update-install-btn"]') as HTMLButtonElement).click();
    });
    expect(handlers.onSkipVersion).toHaveBeenCalledTimes(1);
    expect(handlers.onRemindLater).toHaveBeenCalledTimes(1);
    expect(handlers.onInstallUpdate).toHaveBeenCalledTimes(1);
  });

  it('renders downloading state with live MB, speed & percentage, and blocks backdrop/Escape dismiss', () => {
    expect(formatDownloadSpeed(0)).toBe('0 KB/s');
    expect(formatDownloadSpeed(512 * 1024)).toBe('512 KB/s');
    expect(formatDownloadSpeed(2.5 * 1024 * 1024)).toBe('2.5 MB/s');

    const handlers = renderModal({
      phase: 'downloading',
      availableUpdate: { version: '1.2.0', currentVersion: '1.1.1', body: '' },
      progress: {
        downloadedBytes: 5 * 1024 * 1024,
        totalBytes: 10 * 1024 * 1024,
        percent: 50,
        speedBytesPerSec: Math.round(2.5 * 1024 * 1024),
      },
    });
    const modal = document.body.querySelector('[data-testid="update-modal"]') as HTMLElement;
    expect(modal.textContent).toContain('正在下载更新…');
    const stats = modal.querySelector('[data-testid="update-download-stats"]') as HTMLElement;
    expect(stats.textContent).toContain('5.0 MB / 10.0 MB');
    expect(stats.textContent).toContain('2.5 MB/s');
    expect(stats.textContent).toContain('50%');
    expect(modal.querySelector('[data-testid="update-download-speed"]')?.textContent).toBe('2.5 MB/s');

    // Backdrop click and Escape must NOT close during downloading
    dispatchDirectBackdropClick(modal);
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(handlers.onClose).not.toHaveBeenCalled();
    expect(handlers.onCancel).not.toHaveBeenCalled();

    // Explicit cancel button works
    act(() => {
      (modal.querySelector('[data-testid="update-cancel-btn"]') as HTMLButtonElement).click();
    });
    expect(handlers.onCancel).toHaveBeenCalledTimes(1);
  });

  it('renders installing (locked) and ready-to-relaunch states accurately', () => {
    const lockedHandlers = renderModal({
      phase: 'installing',
      isWindowsPlatform: true,
      installingHint: '正在启动安装程序并自动重启…',
      availableUpdate: { version: '1.2.0', currentVersion: '1.1.1', body: '' },
    });
    let modal = document.body.querySelector('[data-testid="update-modal"]') as HTMLElement;
    expect(modal.textContent).toContain('正在安装更新…');
    expect(modal.textContent).toContain('正在启动安装程序并自动重启…');
    dispatchDirectBackdropClick(modal);
    expect(lockedHandlers.onClose).not.toHaveBeenCalled();

    const relaunchHandlers = renderModal({
      phase: 'ready-to-relaunch',
      isWindowsPlatform: false,
      availableUpdate: { version: '1.2.0', currentVersion: '1.1.1', body: '' },
    });
    modal = document.body.querySelector('[data-testid="update-modal"]') as HTMLElement;
    expect(modal.textContent).toContain('可以开始安装了');
    expect(modal.textContent).toContain('地道影视 · AUV v1.2.0 已准备就绪，重启应用即可生效。');
    act(() => {
      (modal.querySelector('[data-testid="update-relaunch-btn"]') as HTMLButtonElement).click();
    });
    expect(relaunchHandlers.onRelaunchNow).toHaveBeenCalledTimes(1);
  });

  it('renders error state with download page fallback button and 好 button', () => {
    const handlers = renderModal({
      phase: 'error',
      errorTitle: '更新失败',
      errorMessage: '无法替换当前应用程序：请先将 AUV.app 拖入「应用程序」文件夹。',
    });
    const modal = document.body.querySelector('[data-testid="update-modal"]') as HTMLElement;
    expect(modal.textContent).toContain('更新失败');
    expect(modal.querySelector('[data-testid="update-error-message"]')?.textContent).toContain(
      '应用程序'
    );

    act(() => {
      (modal.querySelector('[data-testid="update-download-page-btn"]') as HTMLButtonElement).click();
      (modal.querySelector('[data-testid="update-ok-btn"]') as HTMLButtonElement).click();
    });
    expect(handlers.onOpenDownloadPage).toHaveBeenCalledTimes(1);
    expect(handlers.onClose).toHaveBeenCalledTimes(1);
  });
});

describe('Desktop vs Web Settings & TopNavBar Separation + Bottom Web Admin Login', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    localStorage.clear();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('Desktop Settings renders Software Update & Desktop Env cards, dynamic version, and hides Web Admin / Download promo', () => {
    const onToggleAuto = vi.fn();
    const onCheck = vi.fn();
    const onOpenDir = vi.fn();
    const onOpenExt = vi.fn();
    const onOpenAdmin = vi.fn();

    const updaterState: DesktopUpdaterState = {
      ...createInitialUpdaterState(),
      currentVersion: '1.4.2',
      autoCheckUpdates: true,
      availableUpdate: { version: '1.5.0', currentVersion: '1.4.2', body: '' },
      desktopEnv: {
        version: '1.4.2',
        os: 'macos',
        arch: 'aarch64',
        platformLabel: 'macOS Apple Silicon',
        proxyPort: 19321,
        appDataDir: '/Users/demo/Library/Application Support/com.auv.desktop',
      },
    };

    act(() => {
      root.render(
        React.createElement(CloudSettingsView, {
          mode: 'settings',
          subscription: null,
          activeLiveUrl: '',
          webAccess: makeWebAccess({ isDesktopClient: true, canUseWebNetdisk: true }),
          onOpenConfigModal: vi.fn(),
          onOpenLiveConfigModal: vi.fn(),
          onClearCustomLiveUrl: vi.fn(),
          onReloadSubscription: vi.fn(),
          onClearWatchHistory: vi.fn(),
          onOpenQrLogin: vi.fn(),
          onOpenDirectDetail: vi.fn(),
          onOpenAdminBackdoor: onOpenAdmin,
          updaterState,
          onToggleAutoCheckUpdates: onToggleAuto,
          onCheckForUpdates: onCheck,
          onOpenAppDataDir: onOpenDir,
          onOpenExternalUrl: onOpenExt,
        })
      );
    });

    // Desktop-only rows present
    expect(container.querySelector('[data-testid="settings-auto-update-row"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="settings-check-update-row"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="settings-desktop-env-card"]')).not.toBeNull();
    expect(container.textContent).toContain('当前版本：v1.4.2 · macOS Apple Silicon');
    expect(container.querySelector('[data-testid="settings-update-available-pill"]')?.textContent).toContain(
      '发现 v1.5.0'
    );
    expect(container.querySelector('[data-testid="settings-version-row"]')?.textContent).toContain(
      '地道影视 · AUV 桌面客户端 v1.4.2'
    );

    // Web-only sections absent on Desktop
    expect(container.querySelector('[data-testid="settings-admin-section"]')).toBeNull();
    expect(container.querySelector('[data-testid="settings-desktop-download-row"]')).toBeNull();

    // Toggle switch default ON -> clicking turns OFF
    const toggle = container.querySelector('[data-testid="auto-update-toggle"]') as HTMLButtonElement;
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    act(() => {
      toggle.click();
    });
    expect(onToggleAuto).toHaveBeenCalledWith(false);

    // Check update, open data dir, open docs buttons work
    act(() => {
      (container.querySelector('[data-testid="check-update-btn"]') as HTMLButtonElement).click();
      (container.querySelector('[data-testid="open-app-data-dir-btn"]') as HTMLButtonElement).click();
      (container.querySelector('[data-testid="desktop-docs-btn"]') as HTMLButtonElement).click();
    });
    expect(onCheck).toHaveBeenCalledTimes(1);
    expect(onOpenDir).toHaveBeenCalledTimes(1);
    expect(onOpenExt).toHaveBeenCalledWith(DOCS_SITE_URL);

    // 5-tap version row backdoor MUST NOT fire on Desktop
    const versionRow = container.querySelector('[data-testid="settings-version-row"]') as HTMLElement;
    act(() => {
      for (let i = 0; i < 6; i++) versionRow.click();
    });
    expect(onOpenAdmin).not.toHaveBeenCalled();
  });

  it('TopNavBar hides backup domains & mobile QR copy on Desktop, shows update dot, and routes links via external opener', () => {
    const onOpenExt = vi.fn();

    act(() => {
      root.render(
        React.createElement(TopNavBar, {
          activeTab: 'vod',
          onSelectTab: vi.fn(),
          currentSite: null,
          totalSites: 0,
          onOpenSourcePicker: vi.fn(),
          onOpenConfigModal: vi.fn(),
          isDesktopClient: true,
          hasAvailableUpdate: true,
          onOpenExternalUrl: onOpenExt,
        })
      );
    });

    expect(container.querySelector('[data-testid="backup-domains-btn"]')).toBeNull();
    expect(container.querySelector('[data-testid="nav-settings-update-dot"]')).not.toBeNull();

    // Clicking docs icon opens Usage Guide modal, and its official docs link invokes desktop external opener
    const docsBtn = container.querySelector('[data-testid="topbar-docs-btn"]') as HTMLButtonElement;
    act(() => {
      docsBtn.click();
    });
    const docsModal = document.body.querySelector('[data-testid="docs-guide-modal"]') as HTMLElement;
    expect(docsModal).not.toBeNull();
    expect(docsModal.textContent).toContain('使用说明');
    expect(docsModal.textContent).toContain('前往官网查看详细文档');

    const docsLink = docsModal.querySelector('[data-testid="topbar-docs-link"]') as HTMLAnchorElement;
    act(() => {
      docsLink.click();
    });
    expect(onOpenExt).toHaveBeenCalledWith(DOCS_SITE_URL);

    // Sponsor modal omits mobile long-press copy on Desktop
    const sponsorBtn = container.querySelector('[data-testid="sponsor-btn"]') as HTMLButtonElement;
    act(() => {
      sponsorBtn.click();
    });
    const sponsorModal = document.body.querySelector('[data-testid="sponsor-modal"]') as HTMLElement;
    expect(sponsorModal).not.toBeNull();
    expect(sponsorModal.textContent).toContain('打开微信扫一扫赞赏');
    expect(sponsorModal.textContent).not.toContain('手机端可长按保存图片后在微信中识别');
  });

  it('Web Settings hides desktop-only cards, shows download promo, and places Admin Login at the very bottom with working login submit flow', async () => {
    const signInSpy = vi
      .spyOn(webAccessModule, 'signInWebAccount')
      .mockResolvedValueOnce(
        makeWebAccess({
          authenticated: true,
          isAdmin: true,
          canUseWebNetdisk: true,
          user: {
            id: 'u1',
            name: '超管',
            email: 'admin@auvtv.test',
            role: 'admin',
            netdiskAllowed: true,
            banned: false,
          },
        })
      );
    const onAuthChanged = vi.fn();
    const onRefresh = vi.fn();

    act(() => {
      root.render(
        React.createElement(CloudSettingsView, {
          mode: 'settings',
          subscription: null,
          activeLiveUrl: '',
          webAccess: makeWebAccess({ isDesktopClient: false, authenticated: false }),
          onOpenConfigModal: vi.fn(),
          onOpenLiveConfigModal: vi.fn(),
          onClearCustomLiveUrl: vi.fn(),
          onReloadSubscription: vi.fn(),
          onClearWatchHistory: vi.fn(),
          onOpenQrLogin: vi.fn(),
          onOpenDirectDetail: vi.fn(),
          onOpenAdminBackdoor: vi.fn(),
          onAuthChanged,
          onRefreshWebAccess: onRefresh,
        })
      );
    });

    // Desktop-only sections absent on Web
    expect(container.querySelector('[data-testid="settings-auto-update-row"]')).toBeNull();
    expect(container.querySelector('[data-testid="settings-desktop-env-card"]')).toBeNull();

    // Web download promo points to docs download page
    const dlLink = container.querySelector(
      '[data-testid="settings-desktop-download-link"]'
    ) as HTMLAnchorElement;
    expect(dlLink?.getAttribute('href')).toBe(DESKTOP_DOWNLOAD_PAGE_URL);

    // Admin login section is the LAST card at the very bottom of settings-view
    const settingsStage = container.querySelector('[data-testid="settings-view"]') as HTMLElement;
    const lastCard = settingsStage.lastElementChild as HTMLElement;
    expect(lastCard?.getAttribute('data-testid')).toBe('settings-admin-section');
    expect(lastCard?.textContent).toContain('管理员登录');

    // Fill email & password and submit inline login form
    const emailInput = container.querySelector(
      '[data-testid="settings-admin-email-input"]'
    ) as HTMLInputElement;
    const pwdInput = container.querySelector(
      '[data-testid="settings-admin-password-input"]'
    ) as HTMLInputElement;
    const form = container.querySelector(
      '[data-testid="settings-admin-login-form"]'
    ) as HTMLFormElement;

    act(() => {
      setReactInputValue(emailInput, 'Admin@Auvtv.Test');
      setReactInputValue(pwdInput, 'SuperSecret123!');
    });

    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(signInSpy).toHaveBeenCalledWith('admin@auvtv.test', 'SuperSecret123!');
    expect(onAuthChanged).toHaveBeenCalledTimes(1);
    expect(onRefresh).toHaveBeenCalledTimes(1);
  });

  it('Web bottom Admin Login supports bootstrap mode and authenticated admin/sign-out controls', async () => {
    const bootstrapSpy = vi
      .spyOn(webAccessModule, 'bootstrapWebAdmin')
      .mockResolvedValueOnce(
        makeWebAccess({
          authenticated: true,
          isAdmin: true,
          canUseWebNetdisk: true,
        })
      );

    // 1. Bootstrap mode
    act(() => {
      root.render(
        React.createElement(CloudSettingsView, {
          mode: 'settings',
          subscription: null,
          activeLiveUrl: '',
          webAccess: makeWebAccess({
            isDesktopClient: false,
            authenticated: false,
            needsBootstrap: true,
          }),
          onOpenConfigModal: vi.fn(),
          onOpenLiveConfigModal: vi.fn(),
          onClearCustomLiveUrl: vi.fn(),
          onReloadSubscription: vi.fn(),
          onClearWatchHistory: vi.fn(),
          onOpenQrLogin: vi.fn(),
          onOpenDirectDetail: vi.fn(),
          onOpenAdminBackdoor: vi.fn(),
        })
      );
    });

    const section = container.querySelector('[data-testid="settings-admin-section"]') as HTMLElement;
    expect(section.textContent).toContain('首次初始化管理员');
    expect(section.textContent).toContain('初始化并登录');

    const nameInput = container.querySelector(
      '[data-testid="settings-admin-name-input"]'
    ) as HTMLInputElement;
    const emailInput = container.querySelector(
      '[data-testid="settings-admin-email-input"]'
    ) as HTMLInputElement;
    const pwdInput = container.querySelector(
      '[data-testid="settings-admin-password-input"]'
    ) as HTMLInputElement;
    const form = container.querySelector(
      '[data-testid="settings-admin-login-form"]'
    ) as HTMLFormElement;

    act(() => {
      setReactInputValue(nameInput, '主管理员');
      setReactInputValue(emailInput, 'root@auvtv.test');
      setReactInputValue(pwdInput, 'StrongPass99!');
    });

    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(bootstrapSpy).toHaveBeenCalledWith({
      name: '主管理员',
      email: 'root@auvtv.test',
      password: 'StrongPass99!',
    });

    // 2. Authenticated Admin state shows role badge, 进入后台管理, and 退出登录
    const onOpenAdmin = vi.fn();
    const onSignOut = vi.fn();
    act(() => {
      root.render(
        React.createElement(CloudSettingsView, {
          mode: 'settings',
          subscription: null,
          activeLiveUrl: '',
          webAccess: makeWebAccess({
            isDesktopClient: false,
            authenticated: true,
            isAdmin: true,
            canUseWebNetdisk: true,
            user: {
              id: 'admin-1',
              name: '主管理员',
              email: 'root@auvtv.test',
              role: 'admin',
              netdiskAllowed: true,
              banned: false,
            },
          }),
          onOpenConfigModal: vi.fn(),
          onOpenLiveConfigModal: vi.fn(),
          onClearCustomLiveUrl: vi.fn(),
          onReloadSubscription: vi.fn(),
          onClearWatchHistory: vi.fn(),
          onOpenQrLogin: vi.fn(),
          onOpenDirectDetail: vi.fn(),
          onOpenAdminBackdoor: onOpenAdmin,
          onSignOut,
        })
      );
    });

    const accountRow = container.querySelector(
      '[data-testid="settings-admin-account-row"]'
    ) as HTMLElement;
    expect(accountRow.textContent).toContain('root@auvtv.test');
    expect(accountRow.textContent).toContain('管理员');

    await act(async () => {
      (container.querySelector('[data-testid="settings-open-admin-btn"]') as HTMLButtonElement).click();
      (container.querySelector('[data-testid="settings-admin-logout-btn"]') as HTMLButtonElement).click();
      await Promise.resolve();
    });
    expect(onOpenAdmin).toHaveBeenCalledTimes(1);
    expect(onSignOut).toHaveBeenCalledTimes(1);
  });

  it('Web bottom Admin Login displays inline error when credentials are rejected', async () => {
    vi.spyOn(webAccessModule, 'signInWebAccount').mockRejectedValueOnce(new Error('邮箱或密码错误'));

    act(() => {
      root.render(
        React.createElement(CloudSettingsView, {
          mode: 'settings',
          subscription: null,
          activeLiveUrl: '',
          webAccess: makeWebAccess({ isDesktopClient: false, authenticated: false }),
          onOpenConfigModal: vi.fn(),
          onOpenLiveConfigModal: vi.fn(),
          onClearCustomLiveUrl: vi.fn(),
          onReloadSubscription: vi.fn(),
          onClearWatchHistory: vi.fn(),
          onOpenQrLogin: vi.fn(),
          onOpenDirectDetail: vi.fn(),
          onOpenAdminBackdoor: vi.fn(),
        })
      );
    });

    const emailInput = container.querySelector(
      '[data-testid="settings-admin-email-input"]'
    ) as HTMLInputElement;
    const pwdInput = container.querySelector(
      '[data-testid="settings-admin-password-input"]'
    ) as HTMLInputElement;
    const form = container.querySelector(
      '[data-testid="settings-admin-login-form"]'
    ) as HTMLFormElement;

    act(() => {
      setReactInputValue(emailInput, 'bad@auvtv.test');
      setReactInputValue(pwdInput, 'wrongpass');
    });

    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(container.querySelector('[data-testid="settings-admin-error"]')?.textContent).toBe(
      '邮箱或密码错误'
    );
  });
});
