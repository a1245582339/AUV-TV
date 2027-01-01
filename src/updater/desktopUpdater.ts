import { useCallback, useEffect, useRef, useState } from 'react';
import { trackEvent } from '../analytics/posthog';
import { isTauriRuntime } from '../transport/proxyClient';

export const UPDATE_STORAGE_KEYS = {
  AUTO_CHECK: 'auv_auto_check_updates',
  LAST_CHECK_AT: 'auv_last_update_check_at',
  SKIPPED_VERSION: 'auv_skipped_update_version',
} as const;

export const AUTO_UPDATE_STARTUP_DELAY_MS = 5_000;
export const AUTO_UPDATE_CHECK_INTERVAL_MS = 172_800_000; // 48 hours (2 days)
export const DESKTOP_DOWNLOAD_PAGE_URL = 'https://docs.auvtv.ccwu.cc/download';

export type UpdaterPhase =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'available'
  | 'downloading'
  | 'installing'
  | 'ready-to-relaunch'
  | 'error';

export interface DesktopEnvInfo {
  version: string;
  os: string;
  arch: string;
  platformLabel: string;
  proxyPort: number;
  appDataDir: string;
}

export type DesktopUpdateDownloadEvent =
  | { event: 'Started'; data: { contentLength?: number } }
  | { event: 'Progress'; data: { chunkLength: number } }
  | { event: 'Finished' };

export interface DesktopUpdateHandle {
  version: string;
  currentVersion: string;
  date?: string;
  body?: string;
  downloadAndInstall: (
    onEvent?: (event: DesktopUpdateDownloadEvent) => void
  ) => Promise<void>;
  close?: () => Promise<void>;
}

export interface DesktopUpdaterTransport {
  isDesktopRuntime: () => boolean;
  getDesktopEnvInfo: () => Promise<DesktopEnvInfo>;
  getAppVersion: () => Promise<string>;
  checkForUpdate: () => Promise<DesktopUpdateHandle | null>;
  relaunchApp: () => Promise<void>;
  focusMainWindow: () => Promise<void>;
  openAppDataDir: () => Promise<void>;
  openExternalUrl: (url: string) => Promise<void>;
}

export interface DesktopUpdaterProgress {
  downloadedBytes: number;
  totalBytes: number | null;
  percent: number | null;
  speedBytesPerSec: number;
}

export interface AvailableUpdateInfo {
  version: string;
  currentVersion: string;
  date?: string;
  body: string;
}

export interface DesktopUpdaterState {
  phase: UpdaterPhase;
  modalOpen: boolean;
  isManualCheck: boolean;
  autoCheckUpdates: boolean;
  currentVersion: string;
  desktopEnv: DesktopEnvInfo | null;
  availableUpdate: AvailableUpdateInfo | null;
  skippedVersion: string;
  lastCheckedAt: number;
  progress: DesktopUpdaterProgress;
  errorTitle: string;
  errorMessage: string;
  isWindowsPlatform: boolean;
  installingHint: string;
}

export interface CheckForUpdatesOptions {
  manual?: boolean;
}

export interface UseDesktopUpdaterOptions {
  isDesktopClient: boolean;
  transport?: DesktopUpdaterTransport;
  startupDelayMs?: number;
  checkIntervalMs?: number;
  now?: () => number;
}

export interface DesktopUpdaterController {
  state: DesktopUpdaterState;
  hasAvailableUpdate: boolean;
  setAutoCheckUpdates: (enabled: boolean) => void;
  checkForUpdates: (options?: CheckForUpdatesOptions) => Promise<void>;
  installAvailableUpdate: () => Promise<void>;
  relaunchNow: () => Promise<void>;
  skipCurrentUpdate: () => void;
  remindLater: () => void;
  cancelActiveOperation: () => void;
  closeModal: () => void;
  openModal: () => void;
  openAppDataDir: () => Promise<void>;
  openDownloadPage: () => Promise<void>;
  openExternalUrl: (url: string) => Promise<void>;
}

export function normalizeVersion(raw: string | null | undefined): string {
  return String(raw || '')
    .trim()
    .replace(/^[vV]+/, '');
}

export function formatVersion(raw: string | null | undefined): string {
  const clean = normalizeVersion(raw);
  return clean ? `v${clean}` : '';
}

export function getBuildAppVersion(): string {
  try {
    if (typeof __APP_VERSION__ === 'string' && __APP_VERSION__.trim()) {
      return normalizeVersion(__APP_VERSION__);
    }
  } catch {
    // Fallback outside Vite define context (e.g. Vitest without Vite define)
  }
  return '0.0.0-dev';
}

export function getAutoCheckUpdates(): boolean {
  try {
    const raw = localStorage.getItem(UPDATE_STORAGE_KEYS.AUTO_CHECK);
    if (raw === null || raw === '') return true;
    const normalized = raw.trim().toLowerCase();
    if (normalized === 'false' || normalized === '0') return false;
    return true;
  } catch {
    return true;
  }
}

export function setAutoCheckUpdatesStorage(enabled: boolean): void {
  try {
    localStorage.setItem(UPDATE_STORAGE_KEYS.AUTO_CHECK, enabled ? 'true' : 'false');
  } catch {
    // Ignore storage quota errors
  }
}

export function getLastUpdateCheckAt(): number {
  try {
    const raw = localStorage.getItem(UPDATE_STORAGE_KEYS.LAST_CHECK_AT);
    if (!raw) return 0;
    const num = Number(raw);
    return Number.isFinite(num) && num > 0 ? num : 0;
  } catch {
    return 0;
  }
}

export function setLastUpdateCheckAt(timestampMs: number): void {
  try {
    if (!Number.isFinite(timestampMs) || timestampMs <= 0) {
      localStorage.removeItem(UPDATE_STORAGE_KEYS.LAST_CHECK_AT);
      return;
    }
    localStorage.setItem(UPDATE_STORAGE_KEYS.LAST_CHECK_AT, String(Math.floor(timestampMs)));
  } catch {
    // Ignore storage quota errors
  }
}

export function getSkippedUpdateVersion(): string {
  try {
    return normalizeVersion(localStorage.getItem(UPDATE_STORAGE_KEYS.SKIPPED_VERSION));
  } catch {
    return '';
  }
}

export function setSkippedUpdateVersion(version: string): void {
  try {
    const clean = normalizeVersion(version);
    if (!clean) {
      localStorage.removeItem(UPDATE_STORAGE_KEYS.SKIPPED_VERSION);
      return;
    }
    localStorage.setItem(UPDATE_STORAGE_KEYS.SKIPPED_VERSION, clean);
  } catch {
    // Ignore storage quota errors
  }
}

export function shouldRunScheduledAutoCheck(
  nowMs: number = Date.now(),
  intervalMs: number = AUTO_UPDATE_CHECK_INTERVAL_MS
): boolean {
  if (!getAutoCheckUpdates()) return false;
  const lastAt = getLastUpdateCheckAt();
  if (lastAt <= 0) return true;
  return nowMs - lastAt >= intervalMs;
}

export function isSafeExternalUrl(url: string): boolean {
  const trimmed = (url || '').trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

export async function openExternalUrl(
  url: string,
  desktopOverride?: boolean
): Promise<void> {
  if (!isSafeExternalUrl(url)) return;
  const cleanUrl = url.trim();
  const useDesktopOpener = desktopOverride ?? isTauriRuntime();
  if (useDesktopOpener) {
    try {
      const { openUrl } = await import('@tauri-apps/plugin-opener');
      await openUrl(cleanUrl);
      return;
    } catch {
      // Fall back to window.open if plugin-opener is unavailable
    }
  }
  if (typeof window !== 'undefined' && typeof window.open === 'function') {
    window.open(cleanUrl, '_blank', 'noopener,noreferrer');
  }
}

export function formatDownloadBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0.0 MB';
  const mb = bytes / (1024 * 1024);
  if (mb >= 0.1) return `${mb.toFixed(1)} MB`;
  const kb = bytes / 1024;
  return `${Math.max(1, Math.round(kb))} KB`;
}

export function formatDownloadSpeed(bytesPerSec: number): string {
  if (!Number.isFinite(bytesPerSec) || bytesPerSec <= 0) return '0 KB/s';
  if (bytesPerSec >= 1024 * 1024) {
    return `${(bytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`;
  }
  return `${Math.max(1, Math.round(bytesPerSec / 1024))} KB/s`;
}

export function formatUpdaterError(
  err: unknown,
  stage: 'check' | 'install' | 'relaunch',
  os?: string
): string {
  const raw =
    err instanceof Error
      ? err.message
      : typeof err === 'string'
        ? err
        : err && typeof err === 'object' && 'message' in err
          ? String((err as { message?: unknown }).message || '')
          : '';
  const msg = raw.trim();
  const lower = msg.toLowerCase();

  // macOS read-only DMG / App Translocation / filesystem permission guidance
  if (
    lower.includes('read-only') ||
    lower.includes('readonly') ||
    lower.includes('erofs') ||
    lower.includes('apptranslocation') ||
    lower.includes('translocat') ||
    lower.includes('permission denied') ||
    lower.includes('operation not permitted') ||
    lower.includes('eacces') ||
    lower.includes('eperm') ||
    lower.includes('not writable') ||
    (stage === 'install' &&
      (os === 'macos' || lower.includes('.app')) &&
      (lower.includes('replace') || lower.includes('move') || lower.includes('rename')))
  ) {
    return '无法替换当前应用程序：应用可能正在磁盘映像（DMG）或只读目录中运行。请先将 AUV.app 拖入「应用程序」文件夹后重新打开，或点击下方「前往下载页」手动安装最新版。';
  }

  // Signature / verification failures
  if (
    lower.includes('signature') ||
    lower.includes('minisign') ||
    lower.includes('pubkey') ||
    lower.includes('public key') ||
    lower.includes('verify') ||
    lower.includes('checksum') ||
    lower.includes('digest')
  ) {
    return '更新包数字签名校验未通过，为保障安全已中止安装。请稍后重试，或点击「前往下载页」手动获取安装包。';
  }

  // Network / connectivity / timeout errors
  if (
    lower.includes('network') ||
    lower.includes('timeout') ||
    lower.includes('timed out') ||
    lower.includes('failed to send request') ||
    lower.includes('error sending request') ||
    lower.includes('dns') ||
    lower.includes('connect') ||
    lower.includes('offline') ||
    lower.includes('fetch') ||
    lower.includes('econn') ||
    lower.includes('enotfound') ||
    lower.includes('tls') ||
    lower.includes('ssl') ||
    lower.includes('http 5') ||
    lower.includes('status 5')
  ) {
    return stage === 'install'
      ? '下载更新包时网络连接中断，请检查网络后重试，或前往下载页手动下载安装包。'
      : '无法连接到更新服务器，请检查网络连接后重试，或前往下载页手动获取最新版。';
  }

  // Missing platform / manifest parse errors
  if (
    lower.includes('platform') ||
    lower.includes('target') ||
    lower.includes('manifest') ||
    lower.includes('deserialize') ||
    lower.includes('json')
  ) {
    return '当前系统的更新清单暂不可用，请稍后重试或点击「前往下载页」手动安装。';
  }

  if (stage === 'relaunch') {
    return msg
      ? `自动重启失败（${msg.slice(0, 120)}），请手动退出并重新打开应用。`
      : '自动重启失败，请手动退出并重新打开应用。';
  }

  if (msg) {
    const brief = msg.length > 160 ? `${msg.slice(0, 160)}…` : msg;
    return stage === 'install'
      ? `下载或安装更新时出现错误：${brief}`
      : `检查更新时出现错误：${brief}`;
  }

  return stage === 'install'
    ? '下载或安装更新失败，请稍后重试或前往下载页手动安装。'
    : '检查更新失败，请稍后重试或前往下载页查看最新版本。';
}

function normalizeDesktopEnvPayload(raw: Record<string, unknown>, fallbackVersion: string): DesktopEnvInfo {
  const version = normalizeVersion(String(raw.version || '')) || fallbackVersion;
  const os = String(raw.os || '').toLowerCase();
  const arch = String(raw.arch || '').toLowerCase();
  const platformLabel = String(raw.platformLabel ?? raw.platform_label ?? '').trim();
  const proxyPortRaw = raw.proxyPort ?? raw.proxy_port ?? 0;
  const proxyPort = typeof proxyPortRaw === 'number' && Number.isFinite(proxyPortRaw) ? proxyPortRaw : 0;
  const appDataDir = String(raw.appDataDir ?? raw.app_data_dir ?? '').trim();
  return {
    version,
    os,
    arch,
    platformLabel: platformLabel || buildFallbackPlatformLabel(os, arch),
    proxyPort,
    appDataDir,
  };
}

function buildFallbackPlatformLabel(os: string, arch: string): string {
  if (os === 'macos' || os === 'darwin') {
    if (arch === 'aarch64' || arch === 'arm64') return 'macOS Apple Silicon';
    if (arch === 'x86_64' || arch === 'x64') return 'macOS Intel';
    return 'macOS';
  }
  if (os === 'windows' || os === 'win32') {
    return arch === 'aarch64' ? 'Windows ARM64' : 'Windows 64位';
  }
  if (os === 'linux') {
    return arch === 'aarch64' ? 'Linux ARM64' : 'Linux 64位';
  }
  return '';
}

function detectWindowsFallback(env: DesktopEnvInfo | null): boolean {
  if (env?.os) {
    return env.os.toLowerCase().includes('win');
  }
  if (typeof navigator !== 'undefined') {
    return /windows|win32|win64/i.test(navigator.userAgent || navigator.platform || '');
  }
  return false;
}

export function createDefaultDesktopUpdaterTransport(): DesktopUpdaterTransport {
  return {
    isDesktopRuntime: () => isTauriRuntime(),

    async getDesktopEnvInfo(): Promise<DesktopEnvInfo> {
      const fallbackVersion = getBuildAppVersion();
      if (!isTauriRuntime()) {
        return {
          version: fallbackVersion,
          os: '',
          arch: '',
          platformLabel: '',
          proxyPort: 0,
          appDataDir: '',
        };
      }
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const info = await invoke<Record<string, unknown>>('get_desktop_env_info');
        if (info && typeof info === 'object') {
          return normalizeDesktopEnvPayload(info, fallbackVersion);
        }
      } catch {
        // Fallback to individual Tauri APIs if command unavailable
      }
      let version = fallbackVersion;
      let proxyPort = 0;
      try {
        const { getVersion } = await import('@tauri-apps/api/app');
        const runtimeVer = await getVersion();
        if (runtimeVer) version = normalizeVersion(runtimeVer);
      } catch {
        // ignore
      }
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        const port = await invoke<number>('get_local_proxy_port');
        if (typeof port === 'number' && port > 0) proxyPort = port;
      } catch {
        // ignore
      }
      return {
        version,
        os: '',
        arch: '',
        platformLabel: '',
        proxyPort,
        appDataDir: '',
      };
    },

    async getAppVersion(): Promise<string> {
      const fallback = getBuildAppVersion();
      if (!isTauriRuntime()) return fallback;
      try {
        const { getVersion } = await import('@tauri-apps/api/app');
        const ver = normalizeVersion(await getVersion());
        if (ver) return ver;
      } catch {
        // ignore
      }
      return fallback;
    },

    async checkForUpdate(): Promise<DesktopUpdateHandle | null> {
      // Prefer native Rust multi-mirror parallel Range downloader (8 workers + Minisign verification).
      if (isTauriRuntime()) {
        try {
          const { invoke } = await import('@tauri-apps/api/core');
          const pending = await invoke<{
            version: string;
            currentVersion: string;
            date?: string | null;
            body?: string | null;
          } | null>('desktop_check_update');
          if (!pending) return null;
          return {
            version: normalizeVersion(pending.version),
            currentVersion: normalizeVersion(pending.currentVersion),
            date: pending.date ?? undefined,
            body: pending.body ?? undefined,
            downloadAndInstall: async (onEvent) => {
              const { listen } = await import('@tauri-apps/api/event');
              const unlisten = await listen<DesktopUpdateDownloadEvent>(
                'desktop-update-progress',
                (ev) => {
                  onEvent?.(ev.payload);
                }
              );
              try {
                await invoke('desktop_download_and_install_update');
              } finally {
                unlisten();
              }
            },
            close: async () => {
              try {
                await invoke('desktop_cancel_update');
              } catch {
                // ignore
              }
            },
          };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err || '');
          // Only fall back to JS updater if the custom Rust command is unavailable.
          if (!/command .* not found|unknown command/i.test(msg)) {
            throw err;
          }
        }
      }

      const { check } = await import('@tauri-apps/plugin-updater');
      const update = await check();
      if (!update) return null;
      return {
        version: normalizeVersion(update.version),
        currentVersion: normalizeVersion(update.currentVersion),
        date: update.date,
        body: update.body,
        downloadAndInstall: (onEvent) => update.downloadAndInstall(onEvent),
        close: () => update.close(),
      };
    },

    async relaunchApp(): Promise<void> {
      const { relaunch } = await import('@tauri-apps/plugin-process');
      await relaunch();
    },

    async focusMainWindow(): Promise<void> {
      if (!isTauriRuntime()) return;
      try {
        const { invoke } = await import('@tauri-apps/api/core');
        await invoke('focus_main_window');
      } catch {
        // Best-effort window focus
      }
    },

    async openAppDataDir(): Promise<void> {
      if (!isTauriRuntime()) return;
      const { invoke } = await import('@tauri-apps/api/core');
      await invoke('open_app_data_dir');
    },

    async openExternalUrl(url: string): Promise<void> {
      await openExternalUrl(url, isTauriRuntime());
    },
  };
}

const EMPTY_PROGRESS: DesktopUpdaterProgress = {
  downloadedBytes: 0,
  totalBytes: null,
  percent: null,
  speedBytesPerSec: 0,
};

export function createInitialUpdaterState(): DesktopUpdaterState {
  return {
    phase: 'idle',
    modalOpen: false,
    isManualCheck: false,
    autoCheckUpdates: getAutoCheckUpdates(),
    currentVersion: getBuildAppVersion(),
    desktopEnv: null,
    availableUpdate: null,
    skippedVersion: getSkippedUpdateVersion(),
    lastCheckedAt: getLastUpdateCheckAt(),
    progress: { ...EMPTY_PROGRESS },
    errorTitle: '',
    errorMessage: '',
    isWindowsPlatform: false,
    installingHint: '',
  };
}

export function useDesktopUpdater(
  options: UseDesktopUpdaterOptions
): DesktopUpdaterController {
  const {
    isDesktopClient,
    transport: providedTransport,
    startupDelayMs = AUTO_UPDATE_STARTUP_DELAY_MS,
    checkIntervalMs = AUTO_UPDATE_CHECK_INTERVAL_MS,
    now = () => Date.now(),
  } = options;

  const defaultTransportRef = useRef<DesktopUpdaterTransport | null>(null);
  if (!providedTransport && !defaultTransportRef.current) {
    defaultTransportRef.current = createDefaultDesktopUpdaterTransport();
  }
  const transportRef = useRef<DesktopUpdaterTransport>(
    providedTransport || defaultTransportRef.current!
  );
  transportRef.current = providedTransport || defaultTransportRef.current!;

  const nowRef = useRef(now);
  nowRef.current = now;

  const [state, setState] = useState<DesktopUpdaterState>(() => createInitialUpdaterState());
  const stateRef = useRef(state);
  stateRef.current = state;

  const updateHandleRef = useRef<DesktopUpdateHandle | null>(null);
  const opSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      const handle = updateHandleRef.current;
      updateHandleRef.current = null;
      if (handle?.close) {
        void handle.close().catch(() => {});
      }
    };
  }, []);

  const replaceUpdateHandle = useCallback((nextHandle: DesktopUpdateHandle | null) => {
    const prev = updateHandleRef.current;
    updateHandleRef.current = nextHandle;
    if (prev && prev !== nextHandle && prev.close) {
      void prev.close().catch(() => {});
    }
  }, []);

  // Load desktop environment info & runtime version (retrying briefly if proxyPort is still warming up)
  useEffect(() => {
    if (!isDesktopClient) return;
    let cancelled = false;
    let retryTimer: number | null = null;

    const loadEnv = async (attempt: number) => {
      try {
        const info = await transportRef.current.getDesktopEnvInfo();
        if (cancelled || !mountedRef.current) return;
        const resolvedVersion =
          normalizeVersion(info.version) ||
          normalizeVersion(await transportRef.current.getAppVersion().catch(() => '')) ||
          getBuildAppVersion();
        const normalizedInfo: DesktopEnvInfo = {
          ...info,
          version: resolvedVersion,
        };
        setState((prev) => ({
          ...prev,
          currentVersion: resolvedVersion,
          desktopEnv: normalizedInfo,
          isWindowsPlatform: detectWindowsFallback(normalizedInfo),
        }));
        if (normalizedInfo.proxyPort <= 0 && attempt < 10) {
          retryTimer = window.setTimeout(() => {
            void loadEnv(attempt + 1);
          }, 150);
        }
      } catch {
        try {
          const ver = normalizeVersion(await transportRef.current.getAppVersion());
          if (!cancelled && mountedRef.current && ver) {
            setState((prev) => ({ ...prev, currentVersion: ver }));
          }
        } catch {
          // Keep build version fallback
        }
      }
    };

    void loadEnv(0);

    return () => {
      cancelled = true;
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer);
      }
    };
  }, [isDesktopClient]);

  const setAutoCheckUpdates = useCallback((enabled: boolean) => {
    setAutoCheckUpdatesStorage(enabled);
    setState((prev) => ({ ...prev, autoCheckUpdates: enabled }));
  }, []);

  const checkForUpdates = useCallback(
    async ({ manual = true }: CheckForUpdatesOptions = {}) => {
      if (!isDesktopClient) return;
      const curPhase = stateRef.current.phase;
      if (curPhase === 'downloading' || curPhase === 'installing') {
        if (manual) {
          setState((prev) => ({ ...prev, modalOpen: true }));
        }
        return;
      }
      if (curPhase === 'ready-to-relaunch' && manual) {
        setState((prev) => ({ ...prev, modalOpen: true }));
        return;
      }

      const seq = ++opSeqRef.current;

      if (manual) {
        setState((prev) => ({
          ...prev,
          phase: 'checking',
          modalOpen: true,
          isManualCheck: true,
          errorTitle: '',
          errorMessage: '',
        }));
      }

      try {
        const update = await transportRef.current.checkForUpdate();
        if (!mountedRef.current || opSeqRef.current !== seq) {
          if (update?.close) void update.close().catch(() => {});
          return;
        }

        const checkedAt = nowRef.current();
        setLastUpdateCheckAt(checkedAt);

        if (!update) {
          replaceUpdateHandle(null);
          trackEvent('desktop_update_checked', { manual, outcome: 'up_to_date' });
          setState((prev) => ({
            ...prev,
            phase: manual ? 'up-to-date' : 'idle',
            modalOpen: manual,
            isManualCheck: manual,
            availableUpdate: null,
            lastCheckedAt: checkedAt,
            errorTitle: '',
            errorMessage: '',
          }));
          return;
        }

        const nextVersion = normalizeVersion(update.version);
        const currentVer =
          normalizeVersion(update.currentVersion) ||
          stateRef.current.currentVersion ||
          getBuildAppVersion();
        const skippedVer = getSkippedUpdateVersion();

        if (!manual && skippedVer && nextVersion === skippedVer) {
          if (update.close) void update.close().catch(() => {});
          trackEvent('desktop_update_checked', { manual, outcome: 'skipped' });
          setState((prev) => ({
            ...prev,
            phase: 'idle',
            modalOpen: false,
            lastCheckedAt: checkedAt,
            skippedVersion: skippedVer,
          }));
          return;
        }

        replaceUpdateHandle(update);
        trackEvent('desktop_update_checked', { manual, outcome: 'available' });

        const availableInfo: AvailableUpdateInfo = {
          version: nextVersion,
          currentVersion: currentVer,
          date: update.date,
          body: (update.body || '').trim(),
        };

        setState((prev) => ({
          ...prev,
          phase: 'available',
          modalOpen: true,
          isManualCheck: manual,
          currentVersion: currentVer,
          availableUpdate: availableInfo,
          lastCheckedAt: checkedAt,
          progress: { ...EMPTY_PROGRESS },
          errorTitle: '',
          errorMessage: '',
        }));

        if (!manual) {
          void transportRef.current.focusMainWindow().catch(() => {});
        }
      } catch (err) {
        if (!mountedRef.current || opSeqRef.current !== seq) return;
        trackEvent('desktop_update_checked', { manual, outcome: 'error' });
        if (!manual) {
          // Silent background check error — zero modal/toast interruption
          setState((prev) => ({
            ...prev,
            phase: prev.phase === 'checking' ? 'idle' : prev.phase,
            modalOpen: false,
          }));
          return;
        }
        const os = stateRef.current.desktopEnv?.os;
        setState((prev) => ({
          ...prev,
          phase: 'error',
          modalOpen: true,
          isManualCheck: true,
          errorTitle: '无法检查更新',
          errorMessage: formatUpdaterError(err, 'check', os),
        }));
      }
    },
    [isDesktopClient, replaceUpdateHandle]
  );

  // Startup background auto-check: 5s delay + 48h (2-day) interval gate
  useEffect(() => {
    if (!isDesktopClient) return;
    const timer = window.setTimeout(() => {
      if (!mountedRef.current) return;
      if (!shouldRunScheduledAutoCheck(nowRef.current(), checkIntervalMs)) return;
      void checkForUpdates({ manual: false });
    }, startupDelayMs);

    return () => {
      window.clearTimeout(timer);
    };
  }, [checkForUpdates, checkIntervalMs, isDesktopClient, startupDelayMs]);

  const installAvailableUpdate = useCallback(async () => {
    const handle = updateHandleRef.current;
    if (!handle) {
      await checkForUpdates({ manual: true });
      return;
    }

    const seq = ++opSeqRef.current;
    trackEvent('desktop_update_install_started', {
      target_version: normalizeVersion(handle.version),
    });
    const isWin = detectWindowsFallback(stateRef.current.desktopEnv);
    let downloadedBytes = 0;
    let totalBytes: number | null = null;
    const speedWindowMs = 1_500;
    const speedSamples: Array<{ at: number; bytes: number }> = [];
    let speedWindowBytes = 0;
    let startedAtMs = nowRef.current();

    setState((prev) => ({
      ...prev,
      phase: 'downloading',
      modalOpen: true,
      progress: { downloadedBytes: 0, totalBytes: null, percent: null, speedBytesPerSec: 0 },
      errorTitle: '',
      errorMessage: '',
      isWindowsPlatform: isWin,
      installingHint: isWin
        ? '正在启动安装程序并自动重启…'
        : '正在校验并安装更新，请勿关闭应用…',
    }));

    try {
      await handle.downloadAndInstall((event) => {
        if (!mountedRef.current || opSeqRef.current !== seq) return;
        if (event.event === 'Started') {
          const len = event.data.contentLength;
          totalBytes = typeof len === 'number' && len > 0 ? len : null;
          downloadedBytes = 0;
          speedSamples.length = 0;
          speedWindowBytes = 0;
          startedAtMs = nowRef.current();
          setState((prev) => ({
            ...prev,
            phase: 'downloading',
            progress: {
              downloadedBytes: 0,
              totalBytes,
              percent: totalBytes ? 0 : null,
              speedBytesPerSec: 0,
            },
          }));
        } else if (event.event === 'Progress') {
          const chunk = Math.max(0, event.data.chunkLength || 0);
          downloadedBytes += chunk;
          const nowTs = nowRef.current();
          if (chunk > 0) {
            speedSamples.push({ at: nowTs, bytes: chunk });
            speedWindowBytes += chunk;
          }
          const cutoff = nowTs - speedWindowMs;
          while (speedSamples.length > 0 && speedSamples[0].at < cutoff) {
            speedWindowBytes -= speedSamples.shift()!.bytes;
          }
          const oldestAt = speedSamples.length > 0 ? speedSamples[0].at : startedAtMs;
          const spanMs = Math.max(250, Math.min(speedWindowMs, nowTs - oldestAt));
          const speedBytesPerSec = speedWindowBytes > 0 ? Math.round((speedWindowBytes * 1000) / spanMs) : 0;
          const percent = totalBytes
            ? Math.min(100, Math.round((downloadedBytes / totalBytes) * 100))
            : null;
          setState((prev) => ({
            ...prev,
            phase: 'downloading',
            progress: {
              downloadedBytes,
              totalBytes,
              percent,
              speedBytesPerSec,
            },
          }));
        } else if (event.event === 'Finished') {
          setState((prev) => ({
            ...prev,
            phase: 'installing',
            progress: {
              downloadedBytes: totalBytes ?? downloadedBytes,
              totalBytes,
              percent: 100,
              speedBytesPerSec: 0,
            },
            installingHint: isWin
              ? '正在启动安装程序并自动重启…'
              : '正在校验并安装更新，请勿关闭应用…',
          }));
        }
      });

      if (!mountedRef.current || opSeqRef.current !== seq) return;

      replaceUpdateHandle(null);
      setState((prev) => ({
        ...prev,
        phase: 'ready-to-relaunch',
        modalOpen: true,
        progress: {
          downloadedBytes: prev.progress.totalBytes ?? prev.progress.downloadedBytes,
          totalBytes: prev.progress.totalBytes,
          percent: 100,
          speedBytesPerSec: 0,
        },
        installingHint: isWin
          ? '安装程序已启动，如未自动重启请点击下方「立即重启应用」。'
          : '安装完成，准备重启应用即可生效。',
      }));
    } catch (err) {
      if (!mountedRef.current || opSeqRef.current !== seq) return;
      const os = stateRef.current.desktopEnv?.os;
      setState((prev) => ({
        ...prev,
        phase: 'error',
        modalOpen: true,
        errorTitle: '更新失败',
        errorMessage: formatUpdaterError(err, 'install', os),
      }));
    }
  }, [checkForUpdates, replaceUpdateHandle]);

  const relaunchNow = useCallback(async () => {
    try {
      await transportRef.current.relaunchApp();
    } catch (err) {
      if (!mountedRef.current) return;
      const os = stateRef.current.desktopEnv?.os;
      setState((prev) => ({
        ...prev,
        phase: 'error',
        modalOpen: true,
        errorTitle: '更新失败',
        errorMessage: formatUpdaterError(err, 'relaunch', os),
      }));
    }
  }, []);

  const skipCurrentUpdate = useCallback(() => {
    const ver = stateRef.current.availableUpdate?.version || '';
    if (ver) {
      setSkippedUpdateVersion(ver);
    }
    replaceUpdateHandle(null);
    setState((prev) => ({
      ...prev,
      phase: 'idle',
      modalOpen: false,
      availableUpdate: null,
      skippedVersion: normalizeVersion(ver) || prev.skippedVersion,
    }));
  }, [replaceUpdateHandle]);

  const remindLater = useCallback(() => {
    setState((prev) => ({
      ...prev,
      modalOpen: false,
    }));
  }, []);

  const cancelActiveOperation = useCallback(() => {
    opSeqRef.current += 1;
    const phase = stateRef.current.phase;
    if (phase === 'downloading') {
      replaceUpdateHandle(null);
      setState((prev) => ({
        ...prev,
        phase: 'idle',
        modalOpen: false,
        progress: { ...EMPTY_PROGRESS },
      }));
      return;
    }
    setState((prev) => ({
      ...prev,
      phase: prev.availableUpdate ? 'available' : 'idle',
      modalOpen: false,
    }));
  }, [replaceUpdateHandle]);

  const closeModal = useCallback(() => {
    const phase = stateRef.current.phase;
    if (phase === 'downloading' || phase === 'installing') return;
    if (phase === 'checking') {
      cancelActiveOperation();
      return;
    }
    setState((prev) => ({
      ...prev,
      modalOpen: false,
      phase: phase === 'up-to-date' || phase === 'error' ? 'idle' : prev.phase,
    }));
  }, [cancelActiveOperation]);

  const openModal = useCallback(() => {
    setState((prev) => {
      if (prev.phase === 'ready-to-relaunch' || prev.availableUpdate) {
        return {
          ...prev,
          phase: prev.phase === 'ready-to-relaunch' ? 'ready-to-relaunch' : 'available',
          modalOpen: true,
        };
      }
      return prev;
    });
  }, []);

  const openAppDataDir = useCallback(async () => {
    try {
      await transportRef.current.openAppDataDir();
    } catch {
      // Ignore error cleanly
    }
  }, []);

  const openDownloadPage = useCallback(async () => {
    trackEvent('desktop_download_clicked', { placement: 'update_error_modal' });
    await transportRef.current.openExternalUrl(DESKTOP_DOWNLOAD_PAGE_URL);
  }, []);

  const handleOpenExternalUrl = useCallback(async (url: string) => {
    await transportRef.current.openExternalUrl(url);
  }, []);

  // Dev-only preview inspection hook (stripped from production builds by Vite)
  useEffect(() => {
    if (!import.meta.env?.DEV || typeof window === 'undefined') return;
    const win = window as unknown as {
      __AUV_DEV_UPDATER__?: {
        previewState: (patch: Partial<DesktopUpdaterState>) => void;
        reset: () => void;
      };
    };
    win.__AUV_DEV_UPDATER__ = {
      previewState: (patch) => {
        setState((prev) => ({ ...prev, ...patch }));
      },
      reset: () => {
        setState(createInitialUpdaterState());
      },
    };
    return () => {
      delete win.__AUV_DEV_UPDATER__;
    };
  }, []);

  const hasAvailableUpdate = Boolean(
    isDesktopClient && (state.availableUpdate || state.phase === 'ready-to-relaunch')
  );

  return {
    state,
    hasAvailableUpdate,
    setAutoCheckUpdates,
    checkForUpdates,
    installAvailableUpdate,
    relaunchNow,
    skipCurrentUpdate,
    remindLater,
    cancelActiveOperation,
    closeModal,
    openModal,
    openAppDataDir,
    openDownloadPage,
    openExternalUrl: handleOpenExternalUrl,
  };
}
