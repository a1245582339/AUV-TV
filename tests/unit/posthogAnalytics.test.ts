import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { initMock, registerMock, captureMock } = vi.hoisted(() => ({
  initMock: vi.fn(),
  registerMock: vi.fn(),
  captureMock: vi.fn(),
}));

vi.mock('posthog-js', () => ({
  default: {
    init: initMock,
    register: registerMock,
    capture: captureMock,
  },
}));

import {
  __resetPostHogForTest,
  classifyAnalyticsErrorKind,
  DESKTOP_POSTHOG_API_HOST,
  detectDesktopOs,
  initPostHog,
  isPostHogInitialized,
  POSTHOG_PROJECT_KEY,
  POSTHOG_UI_HOST,
  resolvePostHogApiHost,
  sanitizeAnalyticsProps,
  shouldEnablePostHog,
  trackEvent,
} from '../../src/analytics/posthog';
import type { WebAccessState } from '../../src/auth/webAccess';
import { AdminBackdoorView } from '../../src/components/AdminBackdoorView';
import { AppDownloadGateModal } from '../../src/components/AppDownloadGateModal';
import { CloudSettingsView } from '../../src/components/CloudSettingsView';
import { ConfigModal } from '../../src/components/ConfigModal';
import { QrLoginModal } from '../../src/components/QrLoginModal';
import { resetSearchViewMemorySnapshot, SearchView } from '../../src/components/SearchView';
import { TopNavBar } from '../../src/components/TopNavBar';
import { addSearchKeyword, clearSearchHistory } from '../../src/storage/localStore';
import { clearAllPageCaches } from '../../src/storage/pageCache';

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
    appDownloadUrl: 'https://docs.auvtv.ccwu.cc/download',
    ...overrides,
  };
}

describe('PostHog Analytics Core', () => {
  beforeEach(() => {
    __resetPostHogForTest();
    initMock.mockReset();
    registerMock.mockReset();
    captureMock.mockReset();
  });

  afterEach(() => {
    __resetPostHogForTest();
  });

  describe('resolvePostHogApiHost', () => {
    it('resolves same-origin /api/e for production Web domains', () => {
      expect(resolvePostHogApiHost(false, 'https://auvtv.bbroot.com')).toBe(
        'https://auvtv.bbroot.com/api/e'
      );
      expect(resolvePostHogApiHost(false, 'https://auvbox.bbroot.com/')).toBe(
        'https://auvbox.bbroot.com/api/e'
      );
      expect(resolvePostHogApiHost(false, 'https://auvtv.ccwu.cc')).toBe(
        'https://auvtv.ccwu.cc/api/e'
      );
      expect(resolvePostHogApiHost(false, 'https://tvbox-web-87r.pages.dev')).toBe(
        'https://tvbox-web-87r.pages.dev/api/e'
      );
    });

    it('resolves fixed auvtv.bbroot.com/api/e for Desktop Tauri and non-http origins', () => {
      expect(resolvePostHogApiHost(true, 'https://auvtv.bbroot.com')).toBe(
        DESKTOP_POSTHOG_API_HOST
      );
      expect(resolvePostHogApiHost(true, 'tauri://localhost')).toBe(DESKTOP_POSTHOG_API_HOST);
      expect(resolvePostHogApiHost(true, 'http://tauri.localhost')).toBe(DESKTOP_POSTHOG_API_HOST);
      expect(resolvePostHogApiHost(true, 'ipc://localhost')).toBe(DESKTOP_POSTHOG_API_HOST);
      expect(resolvePostHogApiHost(false, 'tauri://localhost')).toBe(DESKTOP_POSTHOG_API_HOST);
      expect(resolvePostHogApiHost(false, 'ipc://localhost')).toBe(DESKTOP_POSTHOG_API_HOST);
      expect(resolvePostHogApiHost(false, 'http://tauri.localhost')).toBe(
        DESKTOP_POSTHOG_API_HOST
      );
      expect(resolvePostHogApiHost(false, 'file://')).toBe(DESKTOP_POSTHOG_API_HOST);
      expect(resolvePostHogApiHost(false, 'null')).toBe(DESKTOP_POSTHOG_API_HOST);
      expect(resolvePostHogApiHost(false, '')).toBe(DESKTOP_POSTHOG_API_HOST);
    });
  });

  describe('shouldEnablePostHog', () => {
    it('disables during Vitest test mode and on local web dev hosts', () => {
      // Default runtime in Vitest has MODE === 'test'
      expect(shouldEnablePostHog({ hostname: 'auvtv.bbroot.com', isDesktopClient: false })).toBe(
        false
      );
      expect(shouldEnablePostHog({ mode: 'test', isDesktopClient: true })).toBe(false);
      expect(
        shouldEnablePostHog({ mode: 'development', hostname: 'localhost', isDesktopClient: false })
      ).toBe(false);
      expect(
        shouldEnablePostHog({ mode: 'development', hostname: '127.0.0.1', isDesktopClient: false })
      ).toBe(false);
      expect(
        shouldEnablePostHog({ mode: 'production', hostname: 'localhost', isDesktopClient: false })
      ).toBe(false);
      expect(
        shouldEnablePostHog({ mode: 'production', hostname: '127.0.0.1', isDesktopClient: false })
      ).toBe(false);
      expect(
        shouldEnablePostHog({ mode: 'production', hostname: '', isDesktopClient: false })
      ).toBe(false);
    });

    it('enables on production Web domains, Desktop Tauri client, or when force-enabled in dev', () => {
      expect(
        shouldEnablePostHog({
          mode: 'production',
          hostname: 'auvtv.bbroot.com',
          isDesktopClient: false,
        })
      ).toBe(true);
      expect(
        shouldEnablePostHog({
          mode: 'production',
          hostname: 'auvbox.bbroot.com',
          isDesktopClient: false,
        })
      ).toBe(true);
      expect(
        shouldEnablePostHog({
          mode: 'production',
          hostname: 'auvtv.ccwu.cc',
          isDesktopClient: false,
        })
      ).toBe(true);
      expect(
        shouldEnablePostHog({
          mode: 'production',
          hostname: 'tvbox-web-87r.pages.dev',
          isDesktopClient: false,
        })
      ).toBe(true);
      expect(
        shouldEnablePostHog({
          mode: 'production',
          hostname: 'localhost',
          isDesktopClient: true,
        })
      ).toBe(true);
      expect(
        shouldEnablePostHog({
          mode: 'production',
          hostname: 'tauri.localhost',
          isDesktopClient: true,
        })
      ).toBe(true);
      expect(
        shouldEnablePostHog({
          mode: 'production',
          hostname: 'tauri.localhost',
          locationOrigin: 'http://tauri.localhost',
          isDesktopClient: false,
        })
      ).toBe(true);
      expect(
        shouldEnablePostHog({
          mode: 'production',
          hostname: 'localhost',
          locationOrigin: 'ipc://localhost',
          isDesktopClient: false,
        })
      ).toBe(true);
      expect(
        shouldEnablePostHog({
          mode: 'development',
          hostname: 'localhost',
          isDesktopClient: false,
          forceEnable: true,
        })
      ).toBe(true);
    });
  });

  describe('sanitizeAnalyticsProps', () => {
    it('recursively strips sensitive keys while preserving safe product props', () => {
      const cleaned = sanitizeAnalyticsProps({
        status: 'success',
        site_count: 18,
        target_host: 'auvtv.bbroot.com',
        placement: 'topbar',
        url: 'https://secret-source.example/sub.json',
        sourceUrl: 'https://secret-source.example/tvbox.json',
        cookie: 'BDUSS=secret-cookie',
        password: 'super-secret-password',
        token: 'Bearer xyz123',
        authHeader: 'Basic abc',
        secretKey: 's3cr3t',
        userCredential: 'cred',
        nested: {
          keep: true,
          rawPlayUrl: 'https://cdn.example/private.m3u8?token=abc',
          quarkCookie: '__puus=secret',
          deep: [{ token: 'strip-me', count: 3 }],
        },
      });

      expect(cleaned).toEqual({
        status: 'success',
        site_count: 18,
        target_host: 'auvtv.bbroot.com',
        placement: 'topbar',
        nested: {
          keep: true,
          deep: [{ count: 3 }],
        },
      });
    });

    it('handles null, undefined, and circular references safely', () => {
      expect(sanitizeAnalyticsProps(null)).toEqual({});
      expect(sanitizeAnalyticsProps(undefined)).toEqual({});

      const cyclic: Record<string, unknown> = { status: 'ok', url: 'https://drop.me' };
      cyclic.self = cyclic;
      expect(sanitizeAnalyticsProps(cyclic)).toEqual({ status: 'ok' });
    });
  });

  describe('classifyAnalyticsErrorKind', () => {
    it('maps raw errors to privacy-safe buckets without echoing URLs', () => {
      expect(
        classifyAnalyticsErrorKind(new Error('Failed to fetch https://private.example/sub.json'))
      ).toBe('network_error');
      expect(classifyAnalyticsErrorKind(new Error('Request timeout after 15s'))).toBe('timeout');
      expect(classifyAnalyticsErrorKind(new Error('HTTP 502 Bad Gateway'))).toBe('http_error');
      expect(classifyAnalyticsErrorKind(new Error('[NETDISK_CLIENT_ONLY] 请下载客户端 App'))).toBe(
        'client_only'
      );
      expect(classifyAnalyticsErrorKind(new Error('Invalid JSON syntax'))).toBe('parse_error');
    });
  });

  describe('initPostHog & trackEvent', () => {
    it('initializes Web config with Session Replay, maskAllInputs, maskTextSelector, and localStorage+cookie persistence', () => {
      const ok = initPostHog({
        isDesktopClient: false,
        appVersion: '1.1.1',
        mode: 'production',
        hostname: 'auvtv.bbroot.com',
        locationOrigin: 'https://auvtv.bbroot.com',
      });

      expect(ok).toBe(true);
      expect(isPostHogInitialized()).toBe(true);
      expect(initMock).toHaveBeenCalledTimes(1);
      expect(initMock).toHaveBeenCalledWith(POSTHOG_PROJECT_KEY, {
        api_host: 'https://auvtv.bbroot.com/api/e',
        ui_host: POSTHOG_UI_HOST,
        person_profiles: 'identified_only',
        capture_pageview: true,
        capture_pageleave: true,
        autocapture: true,
        disable_session_recording: false,
        session_recording: {
          maskAllInputs: true,
          maskTextSelector: '.ph-no-capture, [data-ph-no-capture]',
        },
        respect_dnt: false,
        persistence: 'localStorage+cookie',
      });
      expect(registerMock).toHaveBeenCalledWith({
        app_surface: 'web',
        app_platform: 'web',
        app_version: '1.1.1',
      });

      // Idempotent second call must not re-initialize
      expect(
        initPostHog({
          isDesktopClient: false,
          appVersion: '1.1.1',
          mode: 'production',
          hostname: 'auvtv.bbroot.com',
        })
      ).toBe(true);
      expect(initMock).toHaveBeenCalledTimes(1);
    });

    it('initializes Desktop config on tauri.localhost / ipc:// with app_platform=desktop, desktop_os, disable_session_recording: true, localStorage persistence, and fixed api_host', () => {
      expect(detectDesktopOs('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', 'MacIntel')).toBe(
        'macOS'
      );
      expect(detectDesktopOs('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 'Win32')).toBe('Windows');
      expect(detectDesktopOs('Mozilla/5.0 (X11; Linux x86_64)', 'Linux x86_64')).toBe('Linux');

      const ok = initPostHog({
        isDesktopClient: true,
        appVersion: '1.2.0',
        mode: 'production',
        hostname: 'tauri.localhost',
        locationOrigin: 'tauri://localhost',
        desktopOs: 'macOS',
      });

      expect(ok).toBe(true);
      expect(initMock).toHaveBeenCalledTimes(1);
      expect(initMock).toHaveBeenCalledWith(POSTHOG_PROJECT_KEY, {
        api_host: DESKTOP_POSTHOG_API_HOST,
        ui_host: POSTHOG_UI_HOST,
        person_profiles: 'identified_only',
        capture_pageview: true,
        capture_pageleave: true,
        autocapture: true,
        disable_session_recording: true,
        session_recording: {
          maskAllInputs: true,
          maskTextSelector: '.ph-no-capture, [data-ph-no-capture]',
        },
        respect_dnt: false,
        persistence: 'localStorage',
      });
      expect(registerMock).toHaveBeenCalledWith({
        app_surface: 'desktop',
        app_platform: 'desktop',
        app_version: '1.2.0',
        desktop_os: 'macOS',
      });

      // Also auto-detects desktop mode on ipc:// even if isDesktopClient was not yet hydrated
      __resetPostHogForTest();
      initMock.mockReset();
      registerMock.mockReset();
      expect(
        initPostHog({
          isDesktopClient: false,
          appVersion: '1.5.13',
          mode: 'production',
          hostname: 'localhost',
          locationOrigin: 'ipc://localhost',
          desktopOs: 'Windows',
        })
      ).toBe(true);
      expect(registerMock).toHaveBeenCalledWith({
        app_surface: 'desktop',
        app_platform: 'desktop',
        app_version: '1.5.13',
        desktop_os: 'Windows',
      });
    });

    it('is a safe no-op in test mode / before initialization and sanitizes properties on capture', () => {
      // Disabled in Vitest by default
      expect(initPostHog({ isDesktopClient: false, appVersion: '1.1.1' })).toBe(false);
      expect(isPostHogInitialized()).toBe(false);

      // No-op before initialization
      trackEvent('tab_switched', { tab: 'live' });
      expect(captureMock).not.toHaveBeenCalled();

      // Enable explicitly for test verification
      initPostHog({
        isDesktopClient: false,
        appVersion: '1.1.1',
        mode: 'production',
        hostname: 'auvtv.bbroot.com',
        locationOrigin: 'https://auvtv.bbroot.com',
      });

      trackEvent('vod_source_configured', {
        status: 'success',
        site_count: 12,
        sourceUrl: 'https://private.example/sub.json',
        cookie: 'secret=1',
      } as unknown as { status: 'success'; site_count: number });

      expect(captureMock).toHaveBeenCalledTimes(1);
      expect(captureMock).toHaveBeenCalledWith('vod_source_configured', {
        status: 'success',
        site_count: 12,
      });
    });
  });
});

describe('Privacy Masking (ph-no-capture) & UI Product Events', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    __resetPostHogForTest();
    initMock.mockReset();
    registerMock.mockReset();
    captureMock.mockReset();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    __resetPostHogForTest();
  });

  it('applies ph-no-capture and data-ph-no-capture to sensitive UI containers', () => {
    // 1. ConfigModal
    act(() => {
      root.render(
        React.createElement(ConfigModal, {
          mode: 'vod',
          initialUrl: 'https://secret.example/sub.json',
          savedSubs: [{ name: 'Test', url: 'https://secret.example/sub.json', updatedAt: 1 }],
          multiRepos: null,
          loading: false,
          errorMsg: null,
          canClose: true,
          onSubmitUrl: vi.fn(),
          onDeleteSaved: vi.fn(),
          onClose: vi.fn(),
        })
      );
    });
    expect(container.querySelector('.tv-config-form.ph-no-capture[data-ph-no-capture="true"]')).not.toBeNull();
    expect(container.querySelector('.tv-saved-list.ph-no-capture[data-ph-no-capture="true"]')).not.toBeNull();

    // 2. CloudSettingsView (settings mode: source rows + bottom admin login card)
    act(() => {
      root.render(
        React.createElement(CloudSettingsView, {
          mode: 'settings',
          subscription: null,
          activeLiveUrl: '',
          webAccess: makeWebAccess(),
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
    expect(
      container.querySelector('[data-testid="settings-vod-source-row"]')?.classList.contains('ph-no-capture')
    ).toBe(true);
    expect(
      container.querySelector('[data-testid="settings-live-source-row"]')?.classList.contains('ph-no-capture')
    ).toBe(true);
    expect(
      container.querySelector('[data-testid="settings-admin-section"]')?.classList.contains('ph-no-capture')
    ).toBe(true);

    // 3. CloudSettingsView (settings with netdisk access: manual credentials details)
    act(() => {
      root.render(
        React.createElement(CloudSettingsView, {
          subscription: null,
          activeLiveUrl: '',
          webAccess: makeWebAccess({ canUseWebNetdisk: true }),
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
    expect(
      container.querySelector('.tv-manual-creds-details.ph-no-capture[data-ph-no-capture="true"]')
    ).not.toBeNull();

    // 4. AdminBackdoorView
    act(() => {
      root.render(
        React.createElement(AdminBackdoorView, {
          webAccess: makeWebAccess(),
          onSignOut: vi.fn(),
          onBackToSettings: vi.fn(),
        })
      );
    });
    expect(
      container.querySelector('[data-testid="admin-backdoor-view"]')?.classList.contains('ph-no-capture')
    ).toBe(true);

    // 5. QrLoginModal
    act(() => {
      root.render(
        React.createElement(QrLoginModal, {
          initialProvider: 'pan123',
          onSuccess: vi.fn(),
          onClose: vi.fn(),
        })
      );
    });
    expect(
      container.querySelector('[data-testid="qr-login-modal"]')?.classList.contains('ph-no-capture')
    ).toBe(true);
  });

  it('tracks TopNavBar & AppDownloadGateModal click events with safe properties', () => {
    initPostHog({
      isDesktopClient: false,
      appVersion: '1.1.1',
      mode: 'production',
      hostname: 'auvtv.bbroot.com',
      locationOrigin: 'https://auvtv.bbroot.com',
    });

    act(() => {
      root.render(
        React.createElement(TopNavBar, {
          activeTab: 'vod',
          onSelectTab: vi.fn(),
          currentSite: null,
          totalSites: 0,
          onOpenSourcePicker: vi.fn(),
          onOpenConfigModal: vi.fn(),
          sponsorOverrides: {
            koFiUrl: 'https://ko-fi.com/example',
            wechatQr: '/reward.png',
          },
        })
      );
    });

    // Backup domains modal open + click target host
    act(() => {
      (container.querySelector('[data-testid="backup-domains-btn"]') as HTMLButtonElement).click();
    });
    expect(captureMock).toHaveBeenCalledWith('backup_domains_opened');

    const domainLink = document.body.querySelector(
      '[data-testid="backup-domain-item-auvbox.bbroot.com"] a'
    ) as HTMLAnchorElement;
    act(() => {
      domainLink.addEventListener('click', (e) => e.preventDefault(), { once: true });
      domainLink.click();
    });
    expect(captureMock).toHaveBeenCalledWith('backup_domain_clicked', {
      target_host: 'auvbox.bbroot.com',
    });

    // Sponsor modal open + Ko-fi click
    act(() => {
      (container.querySelector('[data-testid="sponsor-btn"]') as HTMLButtonElement).click();
    });
    expect(captureMock).toHaveBeenCalledWith('sponsor_modal_opened');

    const kofiLink = document.body.querySelector(
      '[data-testid="sponsor-kofi-link"]'
    ) as HTMLAnchorElement;
    act(() => {
      kofiLink.addEventListener('click', (e) => e.preventDefault(), { once: true });
      kofiLink.click();
    });
    expect(captureMock).toHaveBeenCalledWith('sponsor_kofi_clicked');

    // Docs icon opens Usage Guide modal -> clicking official docs link tracks placement
    const docsBtn = container.querySelector('[data-testid="topbar-docs-btn"]') as HTMLButtonElement;
    act(() => {
      docsBtn.click();
    });
    const docsLink = document.body.querySelector(
      '[data-testid="topbar-docs-link"]'
    ) as HTMLAnchorElement;
    act(() => {
      docsLink.addEventListener('click', (e) => e.preventDefault(), { once: true });
      docsLink.click();
    });
    expect(captureMock).toHaveBeenCalledWith('docs_link_clicked', { placement: 'docs_modal' });

    // AppDownloadGateModal download link
    act(() => {
      root.render(
        React.createElement(AppDownloadGateModal, {
          webAccess: makeWebAccess(),
          onClose: vi.fn(),
        })
      );
    });
    const gateLink = container.querySelector('[data-testid="app-download-link"]') as HTMLAnchorElement;
    act(() => {
      gateLink.addEventListener('click', (e) => e.preventDefault(), { once: true });
      gateLink.click();
    });
    expect(captureMock).toHaveBeenCalledWith('desktop_download_clicked', {
      placement: 'app_download_gate_modal',
    });
  });

  it('tracks app_opened, netdisk_login_completed, sync_device_paired, and search_submitted triggers without leaking sensitive props', () => {
    localStorage.clear();
    clearAllPageCaches();
    clearSearchHistory();
    resetSearchViewMemorySnapshot();

    initPostHog({
      isDesktopClient: true,
      appVersion: '1.5.13',
      mode: 'production',
      hostname: 'tauri.localhost',
      locationOrigin: 'http://tauri.localhost',
      desktopOs: 'macOS',
    });

    trackEvent('app_opened', { has_subscription: true });
    expect(captureMock).toHaveBeenCalledWith('app_opened', { has_subscription: true });

    trackEvent('netdisk_login_completed', {
      provider: 'baidu',
      cookie: 'BDUSS=must_be_stripped',
    } as unknown as { provider: string });
    expect(captureMock).toHaveBeenCalledWith('netdisk_login_completed', { provider: 'baidu' });

    trackEvent('sync_device_paired', {
      provider: 'quark',
      mode: 'create',
      token: 'secret_tok',
    } as unknown as { provider: string; mode: 'create' });
    expect(captureMock).toHaveBeenCalledWith('sync_device_paired', {
      provider: 'quark',
      mode: 'create',
    });

    trackEvent('sync_device_paired', { provider: 'uc', mode: 'claim' });
    expect(captureMock).toHaveBeenCalledWith('sync_device_paired', {
      provider: 'uc',
      mode: 'claim',
    });

    // Verify SearchView emits search_submitted with trigger = home_card / history / hot / manual
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));
    addSearchKeyword('历史词');

    // 1) Home-card jump (`canGoBack: true` + `initialQuery`)
    act(() => {
      root.render(
        React.createElement(SearchView, {
          sites: [{ key: 's1', name: '源1', type: 1, api: 'https://a.example', capability: 'ready' }],
          subscriptionScope: 'sub_ph',
          hasSubscription: true,
          initialQuery: '首页片名',
          trendingTitles: ['热搜片名'],
          canGoBack: true,
          canUseNetdisk: false,
          onBack: vi.fn(),
          onSelectVod: vi.fn(),
        })
      );
    });
    expect(captureMock).toHaveBeenCalledWith('search_submitted', {
      has_subscription: true,
      query_length: 4,
      trigger: 'home_card',
    });

    // 2) History chip click
    const histBtn = Array.from(container.querySelectorAll('.tv-history-chip-text')).find(
      (el) => el.textContent?.trim() === '历史词'
    ) as HTMLButtonElement;
    expect(histBtn).toBeDefined();
    act(() => histBtn.click());
    expect(captureMock).toHaveBeenCalledWith('search_submitted', {
      has_subscription: true,
      query_length: 3,
      trigger: 'history',
    });

    // 3) Clear search + clear history -> click live hot chip
    const clearHistBtn = container.querySelector(
      '[data-testid="search-history-clear-btn"]'
    ) as HTMLButtonElement;
    act(() => clearHistBtn.click());
    const hotChip = container.querySelector('[data-testid="search-hot-chip"]') as HTMLButtonElement;
    expect(hotChip).not.toBeNull();
    act(() => hotChip.click());
    expect(captureMock).toHaveBeenCalledWith('search_submitted', {
      has_subscription: true,
      query_length: 4,
      trigger: 'hot',
    });

    // 4) Manual form submit
    const form = container.querySelector('form') as HTMLFormElement;
    act(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(captureMock).toHaveBeenCalledWith('search_submitted', {
      has_subscription: true,
      query_length: 4,
      trigger: 'manual',
    });

    vi.unstubAllGlobals();
  });
});
