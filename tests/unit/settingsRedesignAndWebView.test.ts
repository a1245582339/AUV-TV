// @vitest-environment jsdom
import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebAccessState } from '../../src/auth/webAccess';
import { CloudSettingsView } from '../../src/components/CloudSettingsView';
import {
  ABOUT_US_URL,
  DOCS_SITE_URL,
  PRIVACY_POLICY_URL,
} from '../../src/components/TopNavBar';

function makeDesktopAccess(): WebAccessState {
  return {
    loaded: true,
    isDesktopClient: true,
    authConfigured: false,
    needsBootstrap: false,
    authenticated: false,
    canUseWebNetdisk: true,
    isAdmin: false,
    user: null,
    appDownloadUrl: 'https://docs.auvtv.ccwu.cc/download',
  };
}

describe('Settings Reorganization, Brand Netdisk Icons & In-App Legal/About WebView', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(() => {
    localStorage.clear();
    container = document.createElement('div');
    document.body.appendChild(container);
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    container.remove();
    vi.restoreAllMocks();
  });

  it('renders 5 cohesive settings groups with authentic brand icons for all 5 netdisks and merged devices/storage sections', () => {
    const onOpenExt = vi.fn();
    root = createRoot(container);
    act(() => {
      root?.render(
        React.createElement(CloudSettingsView, {
          mode: 'settings',
          subscription: null,
          activeLiveUrl: '',
          webAccess: makeDesktopAccess(),
          onOpenConfigModal: vi.fn(),
          onOpenLiveConfigModal: vi.fn(),
          onClearCustomLiveUrl: vi.fn(),
          onReloadSubscription: vi.fn(),
          onClearWatchHistory: vi.fn(),
          onOpenQrLogin: vi.fn(),
          onOpenDirectDetail: vi.fn(),
          onOpenAdminBackdoor: vi.fn(),
          onOpenExternalUrl: onOpenExt,
        })
      );
    });

    const stage = container.querySelector('[data-testid="settings-view"]') as HTMLElement;
    const sectionHeadings = Array.from(stage.querySelectorAll(':scope > .tv-settings-card > h2, :scope > .tv-settings-card > .tv-section-topbar > h2')).map(
      (el) => el.textContent?.trim()
    );
    expect(sectionHeadings).toEqual([
      '片源与网络',
      '网盘与多端同步',
      '播放偏好',
      '存储与缓存',
      '关于与支持',
    ]);

    // Multi-device sync is merged inside 网盘与多端同步
    const cloudCard = container.querySelector('[data-testid="settings-cloud-accounts-card"]') as HTMLElement;
    expect(cloudCard.querySelector('[data-testid="multi-device-sync-card-settings"]')).not.toBeNull();

    // All 5 netdisks display their real bundled official brand PNG logos (<img>, never hand-drawn SVGs)
    for (const provider of ['quark', 'uc', 'baidu', 'ali', 'pan123']) {
      const icons = cloudCard.querySelectorAll(`[data-testid="netdisk-brand-icon-${provider}"]`);
      expect(icons.length).toBeGreaterThanOrEqual(2);
      icons.forEach((el) => {
        const img = el.querySelector('img');
        expect(img).not.toBeNull();
        expect(img?.getAttribute('src')).toBeTruthy();
        expect(el.querySelector('svg')).toBeNull();
      });
    }

    // Auto-update row must NOT contain manual-style frequency description copy
    const autoUpdateRow = container.querySelector('[data-testid="settings-auto-update-row"]') as HTMLElement | null;
    expect(autoUpdateRow?.textContent || '').not.toContain('每 2 天');
    expect(container.textContent || '').not.toContain('加密分片仅本应用可播');
    expect(container.textContent || '').not.toContain('仅本应用可播');

    // Clicking 访问官网 invokes the system default browser opener with DOCS_SITE_URL
    const officialBtn = container.querySelector('[data-testid="desktop-docs-btn"]') as HTMLButtonElement;
    expect(officialBtn).not.toBeNull();
    act(() => {
      officialBtn.click();
    });
    expect(onOpenExt).toHaveBeenCalledWith(DOCS_SITE_URL);
  });

  it('opens in-app WebView modals for Privacy Policy and About Us pointing to official docs embed URLs', () => {
    const onOpenExt = vi.fn();
    root = createRoot(container);
    act(() => {
      root?.render(
        React.createElement(CloudSettingsView, {
          mode: 'settings',
          subscription: null,
          activeLiveUrl: '',
          webAccess: makeDesktopAccess(),
          onOpenConfigModal: vi.fn(),
          onOpenLiveConfigModal: vi.fn(),
          onClearCustomLiveUrl: vi.fn(),
          onReloadSubscription: vi.fn(),
          onClearWatchHistory: vi.fn(),
          onOpenQrLogin: vi.fn(),
          onOpenDirectDetail: vi.fn(),
          onOpenAdminBackdoor: vi.fn(),
          onOpenExternalUrl: onOpenExt,
        })
      );
    });

    // 1. Privacy Policy WebView
    act(() => {
      (container.querySelector('[data-testid="settings-privacy-policy-btn"]') as HTMLButtonElement).click();
    });
    let modal = document.body.querySelector('[data-testid="inapp-doc-webview-modal"]') as HTMLElement;
    expect(modal).not.toBeNull();
    expect(modal.getAttribute('data-doc-kind')).toBe('privacy');
    let iframe = modal.querySelector('[data-testid="inapp-doc-webview-iframe"]') as HTMLIFrameElement;
    expect(iframe?.getAttribute('src')).toBe(`${PRIVACY_POLICY_URL}?embed=1`);

    act(() => {
      (modal.querySelector('[data-testid="inapp-doc-webview-external-btn"]') as HTMLButtonElement).click();
    });
    expect(onOpenExt).toHaveBeenCalledWith(PRIVACY_POLICY_URL);

    act(() => {
      (modal.querySelector('[data-testid="inapp-doc-webview-close-btn"]') as HTMLButtonElement).click();
    });
    expect(document.body.querySelector('[data-testid="inapp-doc-webview-modal"]')).toBeNull();

    // 2. About Us WebView
    act(() => {
      (container.querySelector('[data-testid="settings-about-us-btn"]') as HTMLButtonElement).click();
    });
    modal = document.body.querySelector('[data-testid="inapp-doc-webview-modal"]') as HTMLElement;
    expect(modal).not.toBeNull();
    expect(modal.getAttribute('data-doc-kind')).toBe('about');
    iframe = modal.querySelector('[data-testid="inapp-doc-webview-iframe"]') as HTMLIFrameElement;
    expect(iframe?.getAttribute('src')).toBe(`${ABOUT_US_URL}?embed=1`);
  });

  it('ships official docs privacy.md and about.md pages registered in VitePress and embed-friendly worker headers', () => {
    const repoRoot = process.cwd();
    const privacyMd = fs.readFileSync(path.join(repoRoot, 'docs/privacy.md'), 'utf8');
    const aboutMd = fs.readFileSync(path.join(repoRoot, 'docs/about.md'), 'utf8');
    const seoBuilder = fs.readFileSync(path.join(repoRoot, 'scripts/build-docs-seo.mjs'), 'utf8');

    expect(privacyMd).toContain('# 隐私协议');
    expect(aboutMd).toContain('# 关于我们');
    expect(seoBuilder).toContain("route: '/privacy'");
    expect(seoBuilder).toContain("route: '/about'");
    expect(seoBuilder).toContain('EMBEDDABLE_DOC_PATHS');
  });
});
