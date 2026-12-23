import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WebAccessState } from '../../src/auth/webAccess';
import { AggregatePanView } from '../../src/components/AggregatePanView';
import {
  buildStrictNetdiskShareVodId,
  clearNetdiskPerfCaches,
  isAggregatePanSite,
  netdiskDetail,
  netdiskSearch,
  parseAggregatePanFolderId,
} from '../../src/engine/adapters/netdiskAdapter';
import { classifySiteCapability } from '../../src/engine/configLoader';
import { buildUrlForRoute, parseLocationToRoute } from '../../src/router/appRouter';
import type { TvBoxSite } from '../../src/types/tvbox';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

async function flushAsync(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i++) {
    await act(async () => {
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 15));
    });
  }
}

const MOCK_PANSOU_RESPONSE = {
  code: 0,
  message: 'success',
  data: {
    total: 5,
    merged_by_type: {
      quark: [
        {
          url: 'https://pan.quark.cn/s/quark4k001',
          password: '',
          note: '庆余年 (2019-2024) 全2季 4K 2160P 杜比视界 高码率',
          datetime: '2026-12-18T10:14:02Z',
          source: 'tg:leoziyuan',
        },
        {
          url: 'https://pan.quark.cn/s/quark10802',
          password: '',
          note: '庆余年 第一季 1080P 中字',
          datetime: '2026-12-10T08:00:00Z',
          source: 'tg:demo',
        },
      ],
      aliyun: [
        {
          url: 'https://www.alipan.com/s/ali4k001',
          password: '',
          note: '资源名称：庆余年 两季全 4K HDR 完整版',
          datetime: '2026-12-15T12:00:00Z',
        },
      ],
      '123': [
        {
          url: 'https://123pan.com/s/H6Y7Vv-1LYFv?提取码%EF%BC%9Arevo',
          password: 'revo',
          note: '名称: 庆余年第二季(全)',
          datetime: '2026-12-12T10:00:00Z',
        },
      ],
      tianyi: [
        {
          url: 'https://cloud.189.cn/t/unsupported1',
          note: '庆余年 天翼云',
          datetime: '2026-12-11T00:00:00Z',
        },
      ],
    },
  },
};

const DESKTOP_WEB_ACCESS: WebAccessState = {
  loaded: true,
  isDesktopClient: true,
  authConfigured: false,
  needsBootstrap: false,
  authenticated: false,
  isAdmin: false,
  canUseWebNetdisk: true,
  user: null,
  appDownloadUrl: 'https://github.com/a1245582339/tvbox-web/releases/latest',
};

describe('OK影视-aligned 3-level 聚合盘 (网盘列表 -> 资源列表 -> 播放详情)', () => {
  let container: HTMLDivElement;
  let root: Root | null = null;

  beforeEach(() => {
    localStorage.clear();
    clearNetdiskPerfCaches();
    container = document.createElement('div');
    document.body.appendChild(container);
    (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__ = {};
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    container.remove();
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('classifies 聚合盘 / PanSou / 四盘 sites as netdisk + aggregate pan while keeping single-portal sites separate', () => {
    const aggSites: TvBoxSite[] = [
      { key: 'juhepan', name: '📂 聚合盘┃全网搜', type: 3, api: 'csp_PanSearch' },
      { key: 'ZPan', name: '🎈盘搜┃四盘', type: 3, api: 'csp_S_zpsGuard' },
      { key: 'JPan', name: '🦋易搜┃四盘', type: 3, api: 'csp_S_zpsGuard' },
      { key: 'seed', name: '💡聚剧┃四盘', type: 3, api: 'csp_SeedhubGuard' },
    ];
    for (const s of aggSites) {
      expect(classifySiteCapability(s)).toBe('netdisk');
      expect(isAggregatePanSite(s)).toBe(true);
    }

    const woggSite: TvBoxSite = { key: '玩偶', name: '👽玩偶哥哥┃4K弹幕', type: 3, api: 'csp_WoGGGuard' };
    const ypanSite: TvBoxSite = { key: 'YpanSo', name: '🐌盘她┃夸父', type: 3, api: 'csp_YpanSoGuard' };
    expect(classifySiteCapability(woggSite)).toBe('netdisk');
    expect(isAggregatePanSite(woggSite)).toBe(false);
    expect(isAggregatePanSite(ypanSite)).toBe(false);
  });

  it('round-trips Level 1 (/pan/:site/:kw) and Level 2 (/pan/:site/:kw/:provider) routes cleanly', () => {
    const level1Url = buildUrlForRoute({
      view: 'pan',
      siteKey: '聚合盘',
      searchQuery: '庆余年',
    });
    expect(level1Url).toBe('/pan/%E8%81%9A%E5%90%88%E7%9B%98/%E5%BA%86%E4%BD%99%E5%B9%B4');
    const parsed1 = parseLocationToRoute(level1Url, '');
    expect(parsed1.view).toBe('pan');
    expect(parsed1.siteKey).toBe('聚合盘');
    expect(parsed1.searchQuery).toBe('庆余年');
    expect(parsed1.panProvider).toBeUndefined();

    const level2Url = buildUrlForRoute({
      view: 'pan',
      siteKey: '聚合盘',
      searchQuery: '庆余年',
      panProvider: 'quark',
    });
    expect(level2Url).toBe('/pan/%E8%81%9A%E5%90%88%E7%9B%98/%E5%BA%86%E4%BD%99%E5%B9%B4/quark');
    const parsed2 = parseLocationToRoute(level2Url, '');
    expect(parsed2.view).toBe('pan');
    expect(parsed2.panProvider).toBe('quark');
  });

  it('returns folder-mode search item for 聚合盘 sites so clicking opens drive list instead of detail page', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify(MOCK_PANSOU_RESPONSE), { status: 200 }))
    );

    const aggSite: TvBoxSite = {
      key: 'juhepan',
      name: '聚合盘',
      type: 3,
      api: 'csp_PanSearch',
      capability: 'netdisk',
    };

    const items = await netdiskSearch(aggSite, '庆余年');
    expect(items).toHaveLength(1);
    expect(items[0].vod_tag).toBe('folder');
    expect(parseAggregatePanFolderId(items[0].vod_id)).toBe('庆余年');
    expect(items[0].vod_remarks).toContain('3个网盘');
    expect(items[0].vod_remarks).toContain('4条资源');
  });

  it('renders Level 1 drive list -> drills into Level 2 resource list -> triggers Level 3 strict share detail', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify(MOCK_PANSOU_RESPONSE), { status: 200 }))
    );

    const onSelectDrive = vi.fn();
    const onSelectResource = vi.fn();
    const onBackToDrives = vi.fn();
    const onOpenQrLogin = vi.fn();

    root = createRoot(container);

    // Level 1: 多个盘的列表
    act(() => {
      root?.render(
        React.createElement(AggregatePanView, {
          siteKey: 'juhepan',
          siteName: '聚合盘',
          keyword: '庆余年',
          canUseNetdisk: true,
          webAccess: DESKTOP_WEB_ACCESS,
          onSelectDrive,
          onSelectResource,
          onBackToDrives,
          onBackExit: () => {},
          onSearchKeyword: () => {},
          onOpenQrLogin,
        })
      );
    });
    await flushAsync();

    expect(container.querySelector('[data-testid="pan-drive-list"]')).not.toBeNull();
    const quarkCard = container.querySelector('[data-testid="pan-drive-card-quark"]') as HTMLElement | null;
    const aliCard = container.querySelector('[data-testid="pan-drive-card-ali"]') as HTMLElement | null;
    const pan123Card = container.querySelector('[data-testid="pan-drive-card-pan123"]') as HTMLElement | null;
    expect(quarkCard).not.toBeNull();
    expect(aliCard).not.toBeNull();
    expect(pan123Card).not.toBeNull();
    expect(quarkCard?.textContent).toContain('夸克网盘');
    expect(quarkCard?.textContent).toContain('2 条资源');

    // Clicking mini QR login button should NOT drill into drive
    const qrMini = container.querySelector('[data-testid="pan-drive-login-quark"]') as HTMLButtonElement | null;
    expect(qrMini).not.toBeNull();
    act(() => {
      qrMini?.click();
    });
    expect(onOpenQrLogin).toHaveBeenCalledWith('quark');
    expect(onSelectDrive).not.toHaveBeenCalled();

    // Clicking drive card itself drills into Level 2
    act(() => {
      quarkCard?.click();
    });
    expect(onSelectDrive).toHaveBeenCalledWith('quark');

    // Level 2: 夸克网盘下的资源列表
    act(() => {
      root?.render(
        React.createElement(AggregatePanView, {
          siteKey: 'juhepan',
          siteName: '聚合盘',
          keyword: '庆余年',
          activeProvider: 'quark',
          canUseNetdisk: true,
          webAccess: DESKTOP_WEB_ACCESS,
          onSelectDrive,
          onSelectResource,
          onBackToDrives,
          onBackExit: () => {},
          onSearchKeyword: () => {},
          onOpenQrLogin,
        })
      );
    });
    await flushAsync();

    const rows = container.querySelectorAll('[data-testid^="pan-resource-row-"]');
    expect(rows.length).toBe(2);
    expect(rows[0].textContent).toContain('庆余年 (2019-2024) 全2季 4K 2160P 杜比视界 高码率');
    expect(rows[0].textContent).toContain('4K');
    expect(rows[0].textContent).toContain('杜比视界');

    // Clicking a specific resource triggers Level 3 detail
    act(() => {
      (rows[0] as HTMLButtonElement).click();
    });
    expect(onSelectResource).toHaveBeenCalledTimes(1);
    expect(onSelectResource.mock.calls[0][0].url).toBe('https://pan.quark.cn/s/quark4k001');

    // Back button returns to Level 1 drive list
    const backBtn = container.querySelector('[data-testid="pan-back-to-drives-btn"]') as HTMLButtonElement | null;
    act(() => {
      backBtn?.click();
    });
    expect(onBackToDrives).toHaveBeenCalledTimes(1);
  });

  it('probes ONLY the chosen share in strict mode (no cross-rescue swap when chosen share is expired)', async () => {
    let panSouCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const reqStr = typeof input === 'string' ? input : input.toString();
        if (reqStr.includes('so.252035.xyz')) {
          panSouCalls += 1;
          return new Response(JSON.stringify(MOCK_PANSOU_RESPONSE), { status: 200 });
        }
        if (reqStr.includes('share/sharepage/token')) {
          // Simulate an expired share link
          return new Response(JSON.stringify({ status: 404, code: 41008, message: 'expired' }), {
            status: 200,
          });
        }
        return new Response('', { status: 404 });
      })
    );

    const strictVodId = buildStrictNetdiskShareVodId({
      title: '庆余年 4K 失效链接测试',
      url: 'https://pan.quark.cn/s/expired999',
      provider: 'quark',
    });

    const aggSite: TvBoxSite = {
      key: 'juhepan',
      name: '聚合盘',
      type: 3,
      api: 'csp_PanSearch',
      capability: 'netdisk',
    };

    const detail = await netdiskDetail(aggSite, strictVodId);
    expect(detail).not.toBeNull();
    expect(detail?.playLines).toEqual([]);
    expect(panSouCalls).toBe(0);
  });

  it('shows client-only download gate when web netdisk access is disabled', async () => {
    root = createRoot(container);
    act(() => {
      root?.render(
        React.createElement(AggregatePanView, {
          siteKey: 'juhepan',
          siteName: '聚合盘',
          keyword: '庆余年',
          canUseNetdisk: false,
          webAccess: { ...DESKTOP_WEB_ACCESS, isDesktopClient: false, canUseWebNetdisk: false },
          onSelectDrive: () => {},
          onSelectResource: () => {},
          onBackToDrives: () => {},
          onBackExit: () => {},
          onSearchKeyword: () => {},
          onOpenQrLogin: () => {},
        })
      );
    });
    await flushAsync();

    expect(container.querySelector('[data-testid="pan-netdisk-gate"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="pan-drive-list"]')).toBeNull();
  });
});
