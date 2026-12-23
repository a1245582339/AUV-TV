import posthog from 'posthog-js';

export const POSTHOG_PROJECT_KEY = 'phc_wqX7DfujvXLwJQ8swiKVjXUd4vuytluys0bMKeHhUQN';
export const POSTHOG_UI_HOST = 'https://us.posthog.com';
export const DESKTOP_POSTHOG_API_HOST = 'https://auvtv.bbroot.com/api/e';

const SENSITIVE_PROP_KEY_RE = /url|cookie|password|secret|token|auth|credential/i;
const SAFE_PROP_KEYS = new Set<string>(['target_host', 'placement']);
const LOCAL_HOSTNAMES = new Set<string>(['localhost', '127.0.0.1', '0.0.0.0', '::1', '[::1]']);

export interface PostHogEnableOptions {
  isDesktopClient?: boolean;
  hostname?: string;
  mode?: string;
  forceEnable?: boolean;
}

export interface InitPostHogOptions extends PostHogEnableOptions {
  isDesktopClient: boolean;
  appVersion: string;
  locationOrigin?: string;
}

export interface AnalyticsEventMap {
  tab_switched: { tab: string };
  vod_source_configured: {
    status: 'success' | 'error';
    site_count?: number;
    error_kind?: string;
  };
  live_source_configured: {
    status: 'success' | 'error';
    mode: 'custom' | 'cleared';
    error_kind?: string;
  };
  search_submitted: {
    has_subscription: boolean;
    query_length: number;
  };
  vod_play_started: {
    source_kind: string;
    core_mode: string;
  };
  vod_play_failed: {
    source_kind: string;
    core_mode: string;
    error_kind?: string;
  };
  live_channel_played: {
    stream_kind: string;
  };
  live_channel_failed: {
    stream_kind: string;
    error_kind?: string;
  };
  backup_domains_opened: Record<string, never>;
  backup_domain_clicked: { target_host: string };
  sponsor_modal_opened: Record<string, never>;
  sponsor_kofi_clicked: Record<string, never>;
  docs_link_clicked: { placement: string };
  github_link_clicked: { placement: string };
  desktop_download_clicked: { placement: string };
  desktop_update_checked: {
    manual: boolean;
    outcome: 'available' | 'up_to_date' | 'skipped' | 'error';
  };
  desktop_update_install_started: {
    target_version: string;
  };
}

export type AnalyticsEventName = keyof AnalyticsEventMap;

let initialized = false;

function getRuntimeMode(): string {
  try {
    return String(import.meta.env?.MODE || '');
  } catch {
    return '';
  }
}

function isForceEnableEnv(): boolean {
  try {
    return import.meta.env?.VITE_POSTHOG_FORCE_ENABLE === 'true';
  } catch {
    return false;
  }
}

function isLocalHostname(hostname: string): boolean {
  const clean = (hostname || '').trim().toLowerCase();
  if (!clean) return true;
  return (
    LOCAL_HOSTNAMES.has(clean) ||
    clean.endsWith('.localhost') ||
    clean.endsWith('.local')
  );
}

export function shouldEnablePostHog(opts: PostHogEnableOptions = {}): boolean {
  const mode = opts.mode ?? getRuntimeMode();
  if (mode === 'test') {
    return false;
  }

  const forceEnable = opts.forceEnable ?? isForceEnableEnv();
  if (forceEnable) {
    return true;
  }

  if (opts.isDesktopClient) {
    return true;
  }

  const hostname =
    opts.hostname ?? (typeof window !== 'undefined' ? window.location?.hostname || '' : '');

  return !isLocalHostname(hostname);
}

export function resolvePostHogApiHost(
  isDesktopClient: boolean,
  locationOrigin?: string
): string {
  if (isDesktopClient) {
    return DESKTOP_POSTHOG_API_HOST;
  }

  const rawOrigin = (
    locationOrigin ?? (typeof window !== 'undefined' ? window.location?.origin || '' : '')
  ).trim();

  if (!rawOrigin || rawOrigin === 'null') {
    return DESKTOP_POSTHOG_API_HOST;
  }

  try {
    const parsed = new URL(rawOrigin);
    if (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      parsed.hostname &&
      parsed.hostname.toLowerCase() !== 'tauri.localhost'
    ) {
      return `${parsed.origin}/api/e`;
    }
  } catch {
    // Fall through to desktop host for non-standard origins
  }

  return DESKTOP_POSTHOG_API_HOST;
}

function sanitizeValue(value: unknown, seen: WeakSet<object>): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value !== 'object') return value;

  if (seen.has(value)) {
    return undefined;
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value
      .map((item) => sanitizeValue(item, seen))
      .filter((item) => item !== undefined);
  }

  const sanitized: Record<string, unknown> = {};
  for (const [key, entryVal] of Object.entries(value as Record<string, unknown>)) {
    if (entryVal === undefined) continue;
    if (!SAFE_PROP_KEYS.has(key) && SENSITIVE_PROP_KEY_RE.test(key)) {
      continue;
    }
    const cleanVal = sanitizeValue(entryVal, seen);
    if (cleanVal !== undefined) {
      sanitized[key] = cleanVal;
    }
  }
  return sanitized;
}

export function sanitizeAnalyticsProps(
  props?: Record<string, unknown> | null
): Record<string, unknown> {
  if (!props || typeof props !== 'object' || Array.isArray(props)) {
    return {};
  }
  const seen = new WeakSet<object>();
  return sanitizeValue(props, seen) as Record<string, unknown>;
}

export function classifyAnalyticsErrorKind(err: unknown): string {
  const raw =
    err instanceof Error
      ? `${err.name} ${err.message}`
      : typeof err === 'string'
        ? err
        : '';
  const lower = raw.toLowerCase();

  if (!lower) return 'unknown';
  if (lower.includes('netdisk_client_only') || /客户端\s*app/.test(lower)) {
    return 'client_only';
  }
  if (lower.includes('cloud_auth') || lower.includes('cookie') || /登录|鉴权|授权/.test(lower)) {
    return 'auth_required';
  }
  if (lower.includes('timeout') || lower.includes('abort') || /超时/.test(lower)) {
    return 'timeout';
  }
  if (lower.includes('magnet') || /磁力/.test(lower)) {
    return 'unsupported_magnet';
  }
  if (/http\s*[45]\d\d/.test(lower) || /status\s*[45]\d\d/.test(lower)) {
    return 'http_error';
  }
  if (
    lower.includes('network') ||
    lower.includes('fetch') ||
    lower.includes('failed to fetch') ||
    lower.includes('cors') ||
    /连接失败|信号中断|暂不可用/.test(lower)
  ) {
    return 'network_error';
  }
  if (
    lower.includes('json') ||
    lower.includes('parse') ||
    lower.includes('syntax') ||
    /解析失败|格式|无效/.test(lower)
  ) {
    return 'parse_error';
  }
  if (lower.includes('decode') || lower.includes('codec') || /解码|播放/.test(lower)) {
    return 'media_error';
  }
  return 'unknown';
}

export function initPostHog(options: InitPostHogOptions): boolean {
  if (initialized) {
    return true;
  }

  if (typeof window === 'undefined') {
    return false;
  }

  if (
    !shouldEnablePostHog({
      isDesktopClient: options.isDesktopClient,
      hostname: options.hostname,
      mode: options.mode,
      forceEnable: options.forceEnable,
    })
  ) {
    return false;
  }

  const apiHost = resolvePostHogApiHost(options.isDesktopClient, options.locationOrigin);

  try {
    posthog.init(POSTHOG_PROJECT_KEY, {
      api_host: apiHost,
      ui_host: POSTHOG_UI_HOST,
      person_profiles: 'identified_only',
      capture_pageview: true,
      capture_pageleave: true,
      autocapture: true,
      disable_session_recording: options.isDesktopClient,
      session_recording: {
        maskAllInputs: true,
        maskTextSelector: '.ph-no-capture, [data-ph-no-capture]',
      },
      respect_dnt: false,
      persistence: options.isDesktopClient ? 'localStorage' : 'localStorage+cookie',
    });

    posthog.register({
      app_surface: options.isDesktopClient ? 'desktop' : 'web',
      app_version: options.appVersion,
    });

    initialized = true;
    return true;
  } catch {
    return false;
  }
}

export function isPostHogInitialized(): boolean {
  return initialized;
}

export function __resetPostHogForTest(): void {
  initialized = false;
}

export function trackEvent<K extends AnalyticsEventName>(
  eventName: K,
  ...args: keyof AnalyticsEventMap[K] extends never
    ? [props?: Record<string, unknown>]
    : [props: AnalyticsEventMap[K]]
): void;
export function trackEvent(eventName: string, props?: Record<string, unknown>): void;
export function trackEvent(eventName: string, props?: Record<string, unknown>): void {
  if (!initialized || !eventName) return;
  try {
    const sanitized = sanitizeAnalyticsProps(props);
    if (Object.keys(sanitized).length > 0) {
      posthog.capture(eventName, sanitized);
    } else {
      posthog.capture(eventName);
    }
  } catch {
    // Analytics must never interrupt user flows
  }
}
