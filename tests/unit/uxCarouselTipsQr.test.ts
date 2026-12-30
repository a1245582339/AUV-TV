// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CloudSettingsView } from '../../src/components/CloudSettingsView';
import { HomeVodView } from '../../src/components/HomeVodView';
import { QrLoginModal } from '../../src/components/QrLoginModal';
import { SearchView } from '../../src/components/SearchView';
import * as cloudQrAuth from '../../src/engine/cloudQrAuth';
import type { TvBoxSite, VodItem } from '../../src/types/tvbox';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root | null = null;

beforeEach(() => {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  if (root) {
    act(() => {
      root?.unmount();
    });
    root = null;
  }
  container.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const SAMPLE_SITE: TvBoxSite = {
  key: 'demo',
  name: '豆瓣热播',
  type: 3,
  api: 'csp_Douban',
  searchable: 1,
  capability: 'ready',
};

const SAMPLE_ITEMS: VodItem[] = [
  { vod_id: '1', vod_name: '沙丘2', vod_pic: 'https://img.example/1.jpg', vod_score: '8.9', siteKey: 'demo', siteName: '豆瓣热播' },
  { vod_id: '2', vod_name: '庆余年第二季', vod_pic: 'https://img.example/2.jpg', vod_score: '8.4', siteKey: 'demo', siteName: '豆瓣热播' },
  { vod_id: '3', vod_name: '洛基', vod_pic: 'https://img.example/3.jpg', vod_score: '8.7', siteKey: 'demo', siteName: '豆瓣热播' },
  { vod_id: '4', vod_name: '三体', vod_pic: 'https://img.example/4.jpg', vod_score: '8.8', siteKey: 'demo', siteName: '豆瓣热播' },
];

describe('Hero Carousel, Settings My Devices Order + Tips Modal, and QR Scanned Checkmark UX', () => {
  it('rotates 3D Coverflow automatically, pauses on manual click/wheel until idle timeout, and opens search on center click', () => {
    vi.useFakeTimers();
    const onSelectVod = vi.fn();

    act(() => {
      root!.render(
        React.createElement(HomeVodView, {
          site: SAMPLE_SITE,
          hasSubscription: true,
          categories: [],
          activeCategoryId: '__recommend__',
          items: SAMPLE_ITEMS,
          loading: false,
          loadingMore: false,
          hasMore: false,
          errorMsg: null,
          onSelectCategory: vi.fn(),
          onLoadMore: vi.fn(),
          onSelectVod,
          onOpenConfig: vi.fn(),
          onOpenLiveConfig: vi.fn(),
          onOpenCloudConfig: vi.fn(),
          onOpenQrLogin: vi.fn(),
        })
      );
    });

    const hero = container.querySelector('[data-testid="cinema-hero-billboard"]') as HTMLElement;
    const deck = container.querySelector('[data-testid="coverflow-poster-deck"]') as HTMLElement;
    expect(hero).toBeTruthy();
    expect(hero.getAttribute('data-slide-index')).toBe('0');
    expect(hero.getAttribute('data-slide-count')).toBe('4');

    // Title & score are rendered inside the center cover card itself
    const card0 = container.querySelector('[data-testid="coverflow-card-0"]') as HTMLButtonElement;
    expect(card0.textContent).toContain('沙丘2');
    expect(card0.textContent).toContain('8.9');

    // Auto-rotates cleanly while idle
    act(() => {
      vi.advanceTimersByTime(5600);
    });
    expect(hero.getAttribute('data-slide-index')).toBe('1');

    // Clicking a side cover focuses it WITHOUT opening search and PAUSES auto-rotate
    const card2 = container.querySelector('[data-testid="coverflow-card-2"]') as HTMLButtonElement;
    act(() => {
      card2.click();
    });
    expect(hero.getAttribute('data-slide-index')).toBe('2');
    expect(card2.getAttribute('data-offset')).toBe('0');
    expect(onSelectVod).not.toHaveBeenCalled();

    // Auto-rotate must stay paused while within the 12s idle cooldown
    act(() => {
      vi.advanceTimersByTime(8000);
    });
    expect(hero.getAttribute('data-slide-index')).toBe('2');

    // Mouse wheel advances slide and resets the 12s idle cooldown
    act(() => {
      deck.dispatchEvent(new WheelEvent('wheel', { deltaY: 120, cancelable: true, bubbles: true }));
    });
    expect(hero.getAttribute('data-slide-index')).toBe('3');

    act(() => {
      vi.advanceTimersByTime(10000);
    });
    expect(hero.getAttribute('data-slide-index')).toBe('3');

    // After full 12s idle + 5.5s auto interval, auto-rotate resumes smoothly
    act(() => {
      vi.advanceTimersByTime(2200);
    });
    act(() => {
      vi.advanceTimersByTime(5600);
    });
    expect(hero.getAttribute('data-slide-index')).toBe('0');

    // Clicking the active center cover triggers search navigation
    const activeCard0 = container.querySelector('[data-testid="coverflow-card-0"]') as HTMLButtonElement;
    act(() => {
      activeCard0.click();
    });
    expect(onSelectVod).toHaveBeenCalledTimes(1);
    expect(onSelectVod).toHaveBeenCalledWith(SAMPLE_ITEMS[0]);
  });

  it('places 我的设备 below 数据源配置 in Settings and opens explanation modal on Tips click', () => {
    act(() => {
      root!.render(
        React.createElement(CloudSettingsView, {
          mode: 'settings',
          subscription: null,
          activeLiveUrl: '',
          webAccess: {
            loaded: true,
            authConfigured: false,
            appDownloadUrl: 'https://docs.auvtv.ccwu.cc/download',
            isDesktopClient: false,
            authenticated: false,
            isAdmin: false,
            needsBootstrap: false,
            canUseWebNetdisk: false,
            user: null,
          },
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

    const settingsRoot = container.querySelector('[data-testid="settings-view"]') as HTMLElement;
    const vodRow = container.querySelector('[data-testid="settings-vod-source-row"]') as HTMLElement;
    const myDevicesCard = container.querySelector('[data-testid="multi-device-sync-card-settings"]') as HTMLElement;

    expect(vodRow.compareDocumentPosition(myDevicesCard) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(settingsRoot.contains(myDevicesCard)).toBe(true);

    // Clicking the Tips button opens the explanation modal rendered via portal
    const tipsBtn = container.querySelector('[data-testid="my-devices-tips-btn"]') as HTMLButtonElement;
    act(() => {
      tipsBtn.click();
    });
    const tipsModal = document.body.querySelector('[data-testid="my-devices-tips-modal"]') as HTMLElement;
    expect(tipsModal).toBeTruthy();
    expect(tipsModal.textContent).toContain('个人网盘');
    expect(tipsModal.textContent).toContain('匹配码');

    const okBtn = document.body.querySelector('[data-testid="my-devices-tips-ok-btn"]') as HTMLButtonElement;
    act(() => {
      okBtn.click();
    });
    expect(document.body.querySelector('[data-testid="my-devices-tips-modal"]')).toBeNull();
  });

  it('shows green checkmark scanned overlay and confirmed overlay during QR login polling', async () => {
    vi.useFakeTimers();

    vi.spyOn(cloudQrAuth, 'startCloudQrSession').mockResolvedValue({
      provider: 'quark',
      providerLabel: '夸克网盘',
      token: 'tok-1',
      qrText: 'https://pan.quark.cn/qr/tok-1',
      qrImageDataUrl: 'data:image/png;base64,iVBORw0KGgo=',
      appHint: '请使用夸克 App 扫码登录',
      createdAt: Date.now(),
    });

    const pollSpy = vi
      .spyOn(cloudQrAuth, 'pollCloudQrSession')
      .mockResolvedValueOnce({
        state: 'scanned',
        message: '已扫码，请在手机上点击确认登录',
      })
      .mockResolvedValueOnce({
        state: 'confirmed',
        message: '登录成功（测试用户）',
        nickname: '测试用户',
      });

    const onSuccess = vi.fn();
    act(() => {
      root!.render(
        React.createElement(QrLoginModal, {
          initialProvider: 'quark',
          singleProvider: true,
          onSuccess,
          onClose: vi.fn(),
        })
      );
    });

    await act(async () => {
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="qr-code-image"]')).toBeTruthy();

    // First poll tick -> scanned state with green check overlay
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1550);
    });
    expect(pollSpy).toHaveBeenCalledTimes(1);
    const scannedOverlay = container.querySelector('[data-testid="qr-scanned-overlay"]') as HTMLElement;
    expect(scannedOverlay).toBeTruthy();
    expect(scannedOverlay.textContent).toContain('扫码成功');
    expect(scannedOverlay.textContent).toContain('确认登录');
    expect(container.querySelector('[data-testid="qr-status-banner"]')?.textContent).toContain('扫码成功');

    // Second poll tick -> confirmed state with brief confirmation overlay before onSuccess
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1550);
    });
    const confirmedOverlay = container.querySelector('[data-testid="qr-confirmed-overlay"]') as HTMLElement;
    expect(confirmedOverlay).toBeTruthy();
    expect(confirmedOverlay.textContent).toContain('登录成功');
    expect(onSuccess).not.toHaveBeenCalled();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(700);
    });
    expect(onSuccess).toHaveBeenCalledWith('quark', '测试用户');
  });

  it('shows strict empty-shell prompt with config CTA in SearchView when no subscription is configured', () => {
    const onOpenConfig = vi.fn();
    act(() => {
      root!.render(
        React.createElement(SearchView, {
          sites: [],
          hasSubscription: false,
          onSelectVod: vi.fn(),
          onOpenConfig,
        })
      );
    });

    expect(container.textContent).toContain('尚未配置点播订阅源');
    const cfgBtn = container.querySelector('[data-testid="search-open-config-btn"]') as HTMLButtonElement;
    expect(cfgBtn).toBeTruthy();
    act(() => {
      cfgBtn.click();
    });
    expect(onOpenConfig).toHaveBeenCalledTimes(1);
  });
});
