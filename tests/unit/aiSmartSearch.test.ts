// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AiDiscoverView,
  resetAiDiscoverMemorySnapshot,
} from '../../src/components/AiDiscoverView';
import {
  resetSearchViewMemorySnapshot,
  SearchView,
} from '../../src/components/SearchView';
import { TopNavBar } from '../../src/components/TopNavBar';
import {
  parseAiSmartSearchOutput,
  parseDoubanRexxarCardMeta,
  runAiSmartSearch,
} from '../../src/engine/aiSmartSearch';
import { clearDoubanHotKeywordsCache } from '../../src/engine/douban';
import { parseLocationToRoute, useAppRouter } from '../../src/router/appRouter';
import { clearAllPageCaches } from '../../src/storage/pageCache';
import {
  resolveStrictAiChatEndpoint,
  saveAndSyncAiProviderConfig,
} from '../../src/sync/e2eeSync';
import type { TvBoxSite, VodItem } from '../../src/types/tvbox';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const aggregateSearchMock = vi.fn();
const tauriInvokeMock = vi.fn();

vi.mock('../../src/engine/spiderRouter', () => ({
  aggregateSearchAcrossSites: (...args: unknown[]) => aggregateSearchMock(...args),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => tauriInvokeMock(...args),
}));

const SITES: TvBoxSite[] = [
  {
    key: 'site_vod',
    name: '极速点播',
    type: 1,
    api: 'https://api.example.com/vod',
    capability: 'ready',
  },
];

async function flushAsync(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    await act(async () => {
      await Promise.resolve();
      await new Promise((r) => setTimeout(r, 12));
    });
  }
}

function setNativeValue(el: HTMLElement, value: string): void {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  setter?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('AI Discover Waterfall Tab, Smart Batching ("换一批"), and Search-Back Flow', () => {
  beforeEach(() => {
    localStorage.clear();
    clearAllPageCaches();
    clearDoubanHotKeywordsCache();
    resetSearchViewMemorySnapshot();
    resetAiDiscoverMemorySnapshot();
    aggregateSearchMock.mockReset();
    tauriInvokeMock.mockReset();
    window.history.replaceState({ __tvboxIdx: 0 }, '', '/');
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('parses up-to-10 JSON batches, <think> blocks, exclusion lists, and Douban poster/rating metadata', () => {
    const avengersRaw = `<think>
用户明确要复仇者联盟前四部，只有4部，不能凑数。
</think>
\`\`\`json
{
  "summary": "复仇者联盟前四部系列电影",
  "hasMore": false,
  "candidates": [
    {"title": "《复仇者联盟》 (2012)", "year": "", "category": "电影", "reason": "初代复联纽约集结"},
    {"title": "复仇者联盟2：奥创纪元", "year": 2015, "category": "电影", "reason": "迎战人工智能奥创"},
    {"title": "复仇者联盟3：无限战争", "year": "2018", "category": "电影", "reason": "灭霸无限宝石之战"},
    {"title": "复仇者联盟4：终局之战", "year": "2019", "category": "电影", "reason": "时空逆转终局决战"}
  ]
}
\`\`\``;

    const parsed = parseAiSmartSearchOutput(avengersRaw);
    expect(parsed.summary).toBe('复仇者联盟前四部系列电影');
    expect(parsed.hasMore).toBe(false);
    expect(parsed.candidates).toHaveLength(4);
    expect(parsed.candidates[0]).toEqual({
      title: '复仇者联盟',
      year: '2012',
      category: '电影',
      reason: '初代复联纽约集结',
    });

    // Excluding all 4 with allowEmpty=true yields empty candidates + hasMore=false
    const afterExclude = parseAiSmartSearchOutput(avengersRaw, {
      excludeTitles: [
        '复仇者联盟',
        '复仇者联盟2：奥创纪元',
        '复仇者联盟3：无限战争',
        '复仇者联盟4：终局之战',
      ],
      allowEmpty: true,
    });
    expect(afterExclude.candidates).toEqual([]);
    expect(afterExclude.hasMore).toBe(false);

    // Douban Rexxar metadata matcher picks exact title + year over sequel
    const doubanMeta = parseDoubanRexxarCardMeta(
      {
        cards: [
          {
            target_type: 'movie',
            target: {
              title: '复仇者联盟5',
              year: '2026',
              cover_url:
                'https://qnmob3-sign.doubanio.com/view/photo/large/public/p2936595686.jpg?sa_cv=1',
              rating: { value: 5.7 },
            },
          },
          {
            target_type: 'movie',
            target: {
              title: '复仇者联盟',
              year: '2012',
              cover_url:
                'https://qnmob3-sign.doubanio.com/view/photo/large/public/p1469137689.jpg?sa_cv=2',
              rating: { value: 8.3 },
            },
          },
        ],
      },
      '复仇者联盟',
      '2012'
    );
    expect(doubanMeta).toEqual({
      poster: 'https://img9.doubanio.com/view/photo/s_ratio_poster/public/p1469137689.jpg',
      score: '8.3',
      year: '2012',
    });
  });

  it('enforces https:// on public endpoints while allowing loopback/LAN http:// and routes desktop AI calls over Tauri native IPC', async () => {
    expect(() => resolveStrictAiChatEndpoint('http://llm-api.example.com/v1')).toThrow(/https:\/\//);
    expect(resolveStrictAiChatEndpoint('https://llm-api.example.com/v1')).toBe(
      'https://llm-api.example.com/v1/chat/completions'
    );
    expect(resolveStrictAiChatEndpoint('http://127.0.0.1:11434/v1')).toBe(
      'http://127.0.0.1:11434/v1/chat/completions'
    );

    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};

    await saveAndSyncAiProviderConfig({
      providerId: 'deepseek',
      providerLabel: 'DeepSeek（深度求索）',
      baseUrl: 'https://llm-api.example.com/v1',
      model: 'deepseek-reasoner',
      apiKey: 'sk-unit-test-9999',
    });

    tauriInvokeMock.mockImplementation(async (cmd: string) => {
      expect(cmd).toBe('desktop_ai_chat_completions');
      return {
        status: 200,
        body: JSON.stringify({
          model: 'deepseek-reasoner',
          choices: [
            {
              message: {
                content:
                  '<think>推理中</think>{"summary":"匹配到诺兰梦境科幻片","hasMore":false,"candidates":[{"title":"盗梦空间","year":"2010","category":"电影","reason":"多层梦境潜入与图腾陀螺"}]}',
              },
            },
          ],
        }),
      };
    });

    const browserFetchSpy = vi.fn();
    vi.stubGlobal('fetch', browserFetchSpy);

    const res = await runAiSmartSearch('诺兰拍的多层梦境潜入电影');

    expect(res.model).toBe('deepseek-reasoner');
    expect(res.candidates).toHaveLength(1);
    expect(res.hasMore).toBe(false);
    expect(res.candidates[0].title).toBe('盗梦空间');
    expect(browserFetchSpy).not.toHaveBeenCalled();
    expect(tauriInvokeMock).toHaveBeenCalledTimes(1);
    const [cmd, payload] = tauriInvokeMock.mock.calls[0] as [string, Record<string, unknown>];
    expect(cmd).toBe('desktop_ai_chat_completions');
    expect(payload.apiKey).toBe('sk-unit-test-9999');
    const body = JSON.parse(String(payload.bodyJson)) as Record<string, unknown>;
    expect(body.temperature).toBeUndefined();
    expect(body.max_tokens).toBe(3200);
  });

  it('supports bounded (<10) immediate exhaustion, open-ended 10-card "换一批" exclusion, and card click -> Search -> Back to AI tab', async () => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));

    await saveAndSyncAiProviderConfig({
      providerId: 'deepseek',
      providerLabel: 'DeepSeek（深度求索）',
      baseUrl: 'https://llm-api.example.com/v1',
      model: 'deepseek-v4-pro',
      apiKey: 'sk-live-waterfall-key',
    });

    const seenUserMessages: string[] = [];
    tauriInvokeMock.mockImplementation(async (cmd: string, args: Record<string, unknown>) => {
      if (cmd !== 'desktop_ai_chat_completions') {
        throw new Error(`unexpected cmd: ${cmd}`);
      }
      const reqBody = JSON.parse(String(args.bodyJson)) as {
        messages: Array<{ role: string; content: string }>;
      };
      const userMsg = reqBody.messages.find((m) => m.role === 'user')?.content || '';
      seenUserMessages.push(userMsg);

      // Bounded query: "复仇者联盟前四部" -> returns exact 4 items
      if (userMsg.includes('复仇者联盟前四部')) {
        return {
          status: 200,
          body: JSON.stringify({
            model: 'deepseek-v4-pro',
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    summary: '复仇者联盟前四部电影',
                    hasMore: false,
                    candidates: [
                      { title: '复仇者联盟', year: '2012', category: '电影', reason: '第一部' },
                      { title: '复仇者联盟2：奥创纪元', year: '2015', category: '电影', reason: '第二部' },
                      { title: '复仇者联盟3：无限战争', year: '2018', category: '电影', reason: '第三部' },
                      { title: '复仇者联盟4：终局之战', year: '2019', category: '电影', reason: '第四部' },
                    ],
                  }),
                },
              },
            ],
          }),
        };
      }

      // Open-ended query: "超级英雄电影"
      if (!userMsg.includes('已展示过的片名列表')) {
        // Batch 1: 10 superhero films (Marvel + DC + X-Men)
        return {
          status: 200,
          body: JSON.stringify({
            model: 'deepseek-v4-pro',
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    summary: '经典超级英雄代表作',
                    hasMore: true,
                    candidates: Array.from({ length: 10 }, (_, idx) => ({
                      title: `超级英雄作品第${idx + 1}部`,
                      year: String(2012 + idx),
                      category: '电影',
                      reason: `漫威与DC高口碑作品 #${idx + 1}`,
                    })),
                  }),
                },
              },
            ],
          }),
        };
      }

      // Batch 2 (after excluding first 10): returns remaining 3 films (< 10)
      return {
        status: 200,
        body: JSON.stringify({
          model: 'deepseek-v4-pro',
          choices: [
            {
              message: {
                content: JSON.stringify({
                  summary: '更多超级英雄佳作',
                  hasMore: false,
                  candidates: [
                    { title: '金刚狼3：殊死一战', year: '2017', category: '电影', reason: 'X战警暮年英雄绝唱' },
                    { title: '黑暗骑士', year: '2008', category: '电影', reason: 'DC蝙蝠侠巅峰之作' },
                    { title: '守望者', year: '2009', category: '电影', reason: '反乌托邦超级英雄史诗' },
                  ],
                }),
              },
            },
          ],
        }),
      };
    });

    aggregateSearchMock.mockImplementation(
      async (_sites: TvBoxSite[], kw: string, onBatch: (items: VodItem[]) => void) => {
        onBatch([
          {
            vod_id: 'vod_1',
            vod_name: kw,
            vod_pic: '',
            vod_remarks: '4K原盘',
            siteKey: 'site_vod',
            siteName: '极速点播',
          },
        ]);
      }
    );

    const toasts: string[] = [];

    const MiniShell: React.FC<{ aiReady: boolean }> = ({ aiReady }) => {
      const { route, navigate, goBack } = useAppRouter();
      return React.createElement(
        'div',
        null,
        React.createElement(TopNavBar, {
          activeTab: route.tab,
          onSelectTab: (tab) => navigate({ view: tab }, { fromTab: tab }),
          currentSite: SITES[0],
          totalSites: 1,
          onOpenSourcePicker: () => {},
          onOpenConfigModal: () => {},
          isDesktopClient: true,
          showAiTab: aiReady,
        }),
        route.view === 'ai' &&
          aiReady &&
          React.createElement(AiDiscoverView, {
            onSelectCandidate: (cand) =>
              navigate(
                { view: 'search', searchQuery: cand.title },
                { fromTab: 'ai', searchOriginTab: 'ai' }
              ),
            onToast: (m) => toasts.push(m),
          }),
        route.view === 'search' &&
          React.createElement(SearchView, {
            sites: SITES,
            hasSubscription: true,
            initialQuery: route.searchQuery || '',
            canGoBack: Boolean(route.searchOriginTab),
            onBack: () => goBack(route.searchOriginTab || 'vod'),
            onSelectVod: () => {},
          })
      );
    };

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root: Root = createRoot(container);

    try {
      // 1. When AI is NOT configured: peer AI tab is hidden; once configured: peer AI tab appears
      await act(async () => {
        root.render(React.createElement(MiniShell, { aiReady: false }));
      });
      expect(container.querySelector('[data-testid="nav-tab-ai"]')).toBeNull();

      await act(async () => {
        root.render(React.createElement(MiniShell, { aiReady: true }));
      });
      const aiTabBtn = container.querySelector('[data-testid="nav-tab-ai"]') as HTMLButtonElement;
      expect(aiTabBtn).not.toBeNull();

      // 2. Switch to AI tab and test bounded query ("复仇者联盟前四部") -> 4 cards -> "换一批" immediately says "没有更多了" without extra API call
      await act(async () => {
        aiTabBtn.click();
      });
      await flushAsync(2);

      const input = container.querySelector('[data-testid="ai-search-input"]') as HTMLTextAreaElement;
      await act(async () => {
        setNativeValue(input, '复仇者联盟前四部');
      });
      await act(async () => {
        (container.querySelector('[data-testid="ai-search-submit-btn"]') as HTMLButtonElement).click();
      });
      await flushAsync(8);

      expect(container.querySelectorAll('[data-testid^="ai-waterfall-card-"]')).toHaveLength(4);
      expect(seenUserMessages).toHaveLength(1);

      await act(async () => {
        (container.querySelector('[data-testid="ai-next-batch-btn"]') as HTMLButtonElement).click();
      });
      await flushAsync(2);
      // Zero extra LLM call because 4 < 10 already proved exhaustion!
      expect(seenUserMessages).toHaveLength(1);
      expect(toasts).toContain('没有更多了');
      expect(container.querySelector('[data-testid="ai-no-more-badge"]')?.textContent).toBe('没有更多了');

      // 3. Test open-ended query ("超级英雄电影") -> 10 cards -> "换一批" excludes first 10 and loads next 3 -> second "换一批" shows "没有更多了"
      toasts.length = 0;
      await act(async () => {
        setNativeValue(input, '超级英雄电影');
      });
      await act(async () => {
        (container.querySelector('[data-testid="ai-search-submit-btn"]') as HTMLButtonElement).click();
      });
      await flushAsync(8);

      expect(container.querySelectorAll('[data-testid^="ai-waterfall-card-"]')).toHaveLength(10);
      expect(container.querySelector('[data-testid="ai-waterfall-card-超级英雄作品第1部"]')).not.toBeNull();

      await act(async () => {
        (container.querySelector('[data-testid="ai-next-batch-btn"]') as HTMLButtonElement).click();
      });
      await flushAsync(8);

      expect(seenUserMessages).toHaveLength(3);
      expect(seenUserMessages[2]).toContain('已展示过的片名列表');
      expect(seenUserMessages[2]).toContain('超级英雄作品第1部');
      expect(seenUserMessages[2]).toContain('超级英雄作品第10部');
      expect(container.querySelectorAll('[data-testid^="ai-waterfall-card-"]')).toHaveLength(3);
      expect(container.querySelector('[data-testid="ai-waterfall-card-金刚狼3：殊死一战"]')).not.toBeNull();

      // Clicking "换一批" once more immediately shows "没有更多了" and keeps the 3 cards visible
      await act(async () => {
        (container.querySelector('[data-testid="ai-next-batch-btn"]') as HTMLButtonElement).click();
      });
      await flushAsync(2);
      expect(seenUserMessages).toHaveLength(3);
      expect(toasts).toContain('没有更多了');
      expect(container.querySelectorAll('[data-testid^="ai-waterfall-card-"]')).toHaveLength(3);

      // 4. Click "黑暗骑士" card -> jumps to SearchView (`searchOriginTab: 'ai'`) -> click "← 返回" -> returns straight to AI tab with cards intact!
      const darkKnightCardBtn = container.querySelector(
        '[data-testid="ai-waterfall-card-黑暗骑士"] [data-testid="vod-poster-card"]'
      ) as HTMLButtonElement;
      expect(darkKnightCardBtn).not.toBeNull();

      await act(async () => {
        darkKnightCardBtn.click();
      });
      await flushAsync(6);

      expect(parseLocationToRoute(window.location.pathname, window.location.search, window.history.state)).toMatchObject({
        view: 'search',
        tab: 'search',
        searchOriginTab: 'ai',
        searchQuery: '黑暗骑士',
      });
      expect(container.querySelector('[data-testid="search-view"]')).not.toBeNull();
      expect(aggregateSearchMock).toHaveBeenCalledWith(
        SITES,
        '黑暗骑士',
        expect.any(Function),
        expect.any(Object)
      );

      const backBtn = container.querySelector('[data-testid="search-back-btn"]') as HTMLButtonElement;
      expect(backBtn).not.toBeNull();

      await act(async () => {
        backBtn.click();
        // jsdom history.back() is async; wait for popstate
      });
      await flushAsync(6);

      expect(window.location.pathname).toBe('/ai');
      expect(container.querySelector('[data-testid="ai-discover-view"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="ai-waterfall-card-黑暗骑士"]')).not.toBeNull();
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });
});
