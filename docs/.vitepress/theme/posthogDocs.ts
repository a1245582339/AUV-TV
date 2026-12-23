import type { PostHog } from 'posthog-js';

const POSTHOG_KEY = 'phc_wqX7DfujvXLwJQ8swiKVjXUd4vuytluys0bMKeHhUQN';
const POSTHOG_API_HOST = 'https://auvtv.bbroot.com/api/e';
const POSTHOG_UI_HOST = 'https://us.posthog.com';

const WEB_APP_HOSTS = new Set([
  'auvtv.bbroot.com',
  'auvbox.bbroot.com',
  'auvtv.ccwu.cc',
  'tvbox-web-87r.pages.dev',
]);

interface QueuedEvent {
  name: string;
  properties?: Record<string, unknown>;
}

const MAX_PENDING_EVENTS = 50;

let posthogClient: PostHog | null = null;
let initPromise: Promise<PostHog | null> | null = null;
let clickListenerBound = false;
let lastCapturedPageUrl: string | null = null;
const pendingEvents: QueuedEvent[] = [];

function isLocalhost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '[::1]' ||
    host === '0.0.0.0' ||
    host.endsWith('.localhost')
  );
}

function shouldTrack(): boolean {
  if (typeof window === 'undefined') {
    return false;
  }
  return !isLocalhost(window.location.hostname);
}

function flushPendingEvents(client: PostHog): void {
  if (pendingEvents.length === 0) return;
  const queued = pendingEvents.splice(0, pendingEvents.length);
  for (const item of queued) {
    client.capture(item.name, item.properties);
  }
}

function enqueueOrCapture(name: string, properties?: Record<string, unknown>): void {
  if (!shouldTrack()) return;

  if (posthogClient) {
    posthogClient.capture(name, properties);
    return;
  }

  if (pendingEvents.length < MAX_PENDING_EVENTS) {
    pendingEvents.push({ name, properties });
  }
  void initDocsPostHog();
}

function isGitHubReleasesLink(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  if (host !== 'github.com' && host !== 'www.github.com') {
    return false;
  }
  return /^\/[^/]+\/[^/]+\/releases(\/|$)/.test(url.pathname);
}

function handleDocumentClick(event: MouseEvent): void {
  const rawTarget = event.target;
  const element =
    rawTarget instanceof Element
      ? rawTarget
      : rawTarget instanceof Node
        ? rawTarget.parentElement
        : null;
  const anchor = element?.closest('a[href]');
  if (!(anchor instanceof HTMLAnchorElement)) {
    return;
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(anchor.href, window.location.href);
  } catch {
    return;
  }

  if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
    return;
  }

  const targetHost = parsedUrl.hostname.toLowerCase();
  if (WEB_APP_HOSTS.has(targetHost)) {
    trackDocsEvent('docs_open_web_clicked', { target_host: targetHost });
    return;
  }

  if (isGitHubReleasesLink(parsedUrl)) {
    trackDocsEvent('docs_download_release_clicked', {
      target_path: parsedUrl.pathname,
    });
  }
}

function bindOutboundClickTracking(): void {
  if (clickListenerBound || typeof document === 'undefined') {
    return;
  }
  clickListenerBound = true;
  document.addEventListener('click', handleDocumentClick, { capture: true });
}

export function initDocsPostHog(): Promise<PostHog | null> | void {
  if (typeof window === 'undefined') return;
  if (!shouldTrack()) return;

  bindOutboundClickTracking();

  if (posthogClient) {
    return Promise.resolve(posthogClient);
  }
  if (initPromise) {
    return initPromise;
  }

  initPromise = import('posthog-js')
    .then(({ default: posthog }) => {
      posthog.init(POSTHOG_KEY, {
        api_host: POSTHOG_API_HOST,
        ui_host: POSTHOG_UI_HOST,
        person_profiles: 'identified_only',
        capture_pageview: false,
        capture_pageleave: true,
        autocapture: true,
        session_recording: {
          maskAllInputs: true,
        },
      });
      posthog.register({ app_surface: 'docs' });
      posthogClient = posthog;

      flushPendingEvents(posthog);

      if (lastCapturedPageUrl === null) {
        captureDocsPageview();
      }

      return posthog;
    })
    .catch(() => {
      pendingEvents.length = 0;
      initPromise = null;
      return null;
    });

  return initPromise;
}

export function captureDocsPageview(): void {
  if (typeof window === 'undefined') return;
  if (!shouldTrack()) return;

  const currentUrl = window.location.href;
  if (currentUrl === lastCapturedPageUrl) {
    return;
  }
  lastCapturedPageUrl = currentUrl;

  enqueueOrCapture('$pageview', {
    $current_url: currentUrl,
  });
}

export function trackDocsEvent(
  name: string,
  props?: Record<string, unknown>,
): void {
  if (typeof window === 'undefined') return;
  if (!shouldTrack()) return;

  enqueueOrCapture(name, props);
}
