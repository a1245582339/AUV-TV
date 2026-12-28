import { getPlayerSettings } from '../storage/localStore';

declare global {
  interface Window {
    __TAURI_INTERNALS__?: unknown;
  }
}

export interface ProxyFetchOptions {
  ua?: string;
  referer?: string;
  origin?: string;
  cookie?: string;
  extraHeaders?: Record<string, string>;
  hosts?: string[];
  method?: 'GET' | 'HEAD' | 'POST' | 'PUT';
  body?: BodyInit | null;
  contentType?: string;
  cacheTtl?: number;
  signal?: AbortSignal;
  isMediaStream?: boolean;
  isLiveStream?: boolean;
  range?: string;
  captureCookies?: boolean;
  netdisk?: boolean;
}

export interface ProxyThroughputStats {
  bps: number;
  activeWorkers: number;
  edge?: boolean;
}

let cachedTauriProxyBase: string | null = null;
let activeSubscriptionHosts: string[] = [];
let hlsPlanSeqCounter = 0;
let pendingHlsPlanRegistration: Promise<void> | null = null;

export function setActiveSubscriptionHosts(hosts: string[]): void {
  activeSubscriptionHosts = hosts.filter(Boolean);
}

export function getActiveSubscriptionHosts(): string[] {
  return activeSubscriptionHosts;
}

export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && Boolean(window.__TAURI_INTERNALS__);
}

export async function resolveProxyBase(isMediaStream = false): Promise<string> {
  if (isMediaStream) {
    const custom = getPlayerSettings().customStreamProxy.trim();
    if (custom) return custom.replace(/\/$/, '');
  }

  if (isTauriRuntime()) {
    if (cachedTauriProxyBase) return cachedTauriProxyBase;
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      for (let attempt = 0; attempt < 15; attempt++) {
        const port = await invoke<number>('get_local_proxy_port');
        if (port > 0) {
          const proto = 'http';
          const loopHost = '127.0.0.1';
          cachedTauriProxyBase = `${proto}://${loopHost}:${port}/api/proxy`;
          return cachedTauriProxyBase;
        }
        await new Promise((r) => setTimeout(r, 60));
      }
    } catch {
      // Fall back to same-origin proxy
    }
  }

  return '/api/proxy';
}

export function getSyncProxyBase(isMediaStream = false): string {
  if (isMediaStream) {
    const custom = getPlayerSettings().customStreamProxy.trim();
    if (custom) return custom.replace(/\/$/, '');
  }
  if (cachedTauriProxyBase) return cachedTauriProxyBase;
  return '/api/proxy';
}

export function toAbsoluteProxyUrl(proxied: string): string {
  if (
    proxied.startsWith('/') &&
    typeof window !== 'undefined' &&
    window.location?.origin &&
    window.location.origin !== 'null'
  ) {
    return `${window.location.origin}${proxied}`;
  }
  return proxied;
}

export function buildProxiedUrl(
  targetUrl: string,
  opts: {
    ua?: string;
    referer?: string;
    origin?: string;
    cookie?: string;
    hosts?: string[];
    cacheTtl?: number;
    isMediaStream?: boolean;
    isLiveStream?: boolean;
    isCloudNetdisk?: boolean;
    stripTs?: boolean;
    rewriteM3u8?: boolean;
    hlsPlanId?: string;
    hlsSeq?: number;
    netdisk?: boolean;
  } = {}
): string {
  if (!targetUrl) return '';
  if (
    targetUrl.startsWith('data:') ||
    targetUrl.startsWith('blob:') ||
    targetUrl.startsWith('/api/proxy') ||
    targetUrl.includes('/api/proxy?')
  ) {
    return targetUrl;
  }
  const base = getSyncProxyBase(opts.isMediaStream);
  const params = new URLSearchParams();
  params.set('url', targetUrl);
  if (opts.ua) params.set('ua', opts.ua);
  if (opts.referer) params.set('referer', opts.referer);
  if (opts.origin) params.set('origin', opts.origin);
  if (opts.cookie) params.set('cookie', opts.cookie);
  const mergedHosts = opts.hosts?.length ? opts.hosts : activeSubscriptionHosts;
  if (mergedHosts.length > 0) {
    params.set('hosts', mergedHosts.join(','));
  }
  if (opts.cacheTtl) {
    params.set('cache_ttl', String(opts.cacheTtl));
  }
  if (opts.isLiveStream) {
    params.set('live', '1');
  } else if (opts.isMediaStream) {
    params.set('media', '1');
  }
  if (opts.isCloudNetdisk) {
    params.set('cloud', '1');
  }
  if (opts.stripTs) {
    params.set('strip_ts', '1');
  }
  if (opts.rewriteM3u8) {
    params.set('rewrite_m3u8', '1');
  }
  if (opts.hlsPlanId && typeof opts.hlsSeq === 'number') {
    params.set('hls_plan', opts.hlsPlanId);
    params.set('hls_seq', String(opts.hlsSeq));
  }
  if (opts.netdisk && !isTauriRuntime()) {
    params.set('netdisk', '1');
  }
  return `${base}?${params.toString()}`;
}

export function isLocalStatefulProxyBase(base: string): boolean {
  if (isTauriRuntime()) return true;
  return /^https?:\/\/(?:127\.0\.0\.1|localhost)(?::\d+)?\//i.test(base);
}

export function registerHlsSegmentPrefetchPlan(
  segments: string[],
  opts: {
    ua?: string;
    referer?: string;
    origin?: string;
    cookie?: string;
    stripTs?: boolean;
    isCloud?: boolean;
  }
): string | null {
  if (typeof window === 'undefined' || segments.length < 2) {
    return null;
  }
  // Stateless Cloudflare Pages /api/proxy does not maintain server-side HLS prefetch queues.
  // Skip POST ?hls_plan & random ?hls_plan=hp_* segment query params on Web so browser/CDN
  // caching works cleanly and zero wasted Function calls are sent.
  if (!isLocalStatefulProxyBase(getSyncProxyBase(true))) {
    return null;
  }
  hlsPlanSeqCounter = (hlsPlanSeqCounter + 1) % 100000;
  const planId = `hp_${Date.now().toString(36)}_${hlsPlanSeqCounter}`;
  const hosts = activeSubscriptionHosts.length > 0 ? activeSubscriptionHosts.join(',') : undefined;

  const regPromise = resolveProxyBase(true)
    .then((base) => {
      const endpoint = toAbsoluteProxyUrl(`${base}?hls_plan=${encodeURIComponent(planId)}`);
      return fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          segments,
          ua: opts.ua,
          referer: opts.referer,
          origin: opts.origin,
          cookie: opts.cookie,
          hosts,
          stripTs: Boolean(opts.stripTs),
          isCloud: Boolean(opts.isCloud),
        }),
      });
    })
    .then(() => undefined)
    .catch(() => {
      // Ignore if running against a stateless edge endpoint
    });
  pendingHlsPlanRegistration = regPromise;

  return planId;
}

export async function awaitPendingHlsPrefetchPlan(timeoutMs = 350): Promise<void> {
  const pending = pendingHlsPlanRegistration;
  if (!pending) return;
  await Promise.race([
    pending,
    new Promise<void>((resolve) => {
      window.setTimeout(resolve, timeoutMs);
    }),
  ]);
}

export async function fetchProxyThroughputStats(): Promise<ProxyThroughputStats | null> {
  // Never poll Cloudflare Pages /api/proxy?stats=1 every 800ms on Web: stateless edge
  // returns 0 and polling would burn ~3,375 Worker invocations per 45-min episode.
  if (!isLocalStatefulProxyBase(getSyncProxyBase(true))) {
    return null;
  }
  try {
    const base = await resolveProxyBase(true);
    if (!isLocalStatefulProxyBase(base)) return null;
    const endpoint = toAbsoluteProxyUrl(`${base}?stats=1`);
    const res = await fetch(endpoint, { cache: 'no-store' });
    if (!res.ok) return null;
    return (await res.json()) as ProxyThroughputStats;
  } catch {
    return null;
  }
}

const DOUBAN_API_ANCHOR = 'https://movie.douban.com/j/search_subjects';

export function formatPosterUrl(rawPic: string, refererHint?: string): string {
  const trimmed = (rawPic || '').trim();
  if (!trimmed) return '';
  if (trimmed.startsWith('data:') || trimmed.startsWith('blob:') || trimmed.startsWith('/')) {
    return trimmed;
  }
  if (trimmed.includes('127.0.0.1') || trimmed.includes('localhost')) {
    return trimmed;
  }
  let fallbackOriginRef: string | undefined;
  try {
    fallbackOriginRef = `${new URL(trimmed).origin}/`;
  } catch {
    fallbackOriginRef = undefined;
  }
  const autoReferer =
    refererHint ||
    (trimmed.includes('doubanio.com')
      ? `${new URL(DOUBAN_API_ANCHOR).origin}/`
      : fallbackOriginRef);
  return buildProxiedUrl(trimmed, {
    ua: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    referer: autoReferer,
    cacheTtl: 86400,
  });
}

export async function proxyFetch(targetUrl: string, opts: ProxyFetchOptions = {}): Promise<Response> {
  const base = await resolveProxyBase(opts.isMediaStream);
  const params = new URLSearchParams();
  params.set('url', targetUrl);
  if (opts.cacheTtl && !opts.captureCookies) {
    params.set('cache_ttl', String(opts.cacheTtl));
  }
  if (opts.isLiveStream) {
    params.set('live', '1');
  } else if (opts.isMediaStream) {
    params.set('media', '1');
  }

  const headers = new Headers();
  headers.set('X-TVBox-UA', opts.ua || 'okhttp/3.15');
  if (opts.referer) headers.set('X-TVBox-Referer', opts.referer);
  if (opts.origin) headers.set('X-TVBox-Origin', opts.origin);
  if (opts.cookie) headers.set('X-TVBox-Cookie', opts.cookie);
  if (opts.extraHeaders && Object.keys(opts.extraHeaders).length > 0) {
    headers.set('X-TVBox-Extra-Headers', JSON.stringify(opts.extraHeaders));
  }
  if (opts.range) headers.set('Range', opts.range);
  if (opts.contentType) headers.set('Content-Type', opts.contentType);
  if (opts.captureCookies) headers.set('X-TVBox-Capture-Cookies', '1');
  if (opts.netdisk && !isTauriRuntime()) headers.set('X-TVBox-Netdisk', '1');

  const mergedHosts = opts.hosts?.length ? opts.hosts : activeSubscriptionHosts;
  if (mergedHosts.length > 0) {
    headers.set('X-TVBox-Hosts', mergedHosts.join(','));
  }

  return fetch(`${base}?${params.toString()}`, {
    method: opts.method || 'GET',
    headers,
    body: opts.body,
    signal: opts.signal,
  });
}
