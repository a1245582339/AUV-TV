// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetAiSearchMemorySnapshot } from '../../src/components/AiSearchPanel';
import {
  resetSearchViewMemorySnapshot,
  SearchView,
} from '../../src/components/SearchView';
import {
  parseAiSmartSearchOutput,
  runAiSmartSearch,
} from '../../src/engine/aiSmartSearch';
import { clearDoubanHotKeywordsCache } from '../../src/engine/douban';
import { clearAllPageCaches } from '../../src/storage/pageCache';
import {
  clearAndSyncAiProviderConfig,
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

describe('AI Smart Media Search (aiSmartSearch + SearchView mode integration)', () => {
  beforeEach(() => {
    localStorage.clear();
    clearAllPageCaches();
    clearDoubanHotKeywordsCache();
    resetSearchViewMemorySnapshot();
    resetAiSearchMemorySnapshot();
    aggregateSearchMock.mockReset();
    tauriInvokeMock.mockReset();
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  });

  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('parses clean JSON, DeepSeek R1 <think> blocks, markdown fences, and prose 《片名》 fallbacks', () => {
    const r1Raw = `<think>
用户描述的是程序员和女大学生在公交车上反复经历爆炸循环，对应 2022 年国产悬疑剧《开端》。
</think>
\`\`\`json
{
  "summary": "为你匹配到时间循环悬疑作品",
  "candidates": [
    {
      "title": "《开端》 (2022)",
      "year": "",
      "category": "剧集",
      "reason": "游戏架构师肖鹤云与李诗情在公交车爆炸循环中寻找真相"
    },
    {
      "title": "源代码",
      "year": 2011,
      "category": "电影",
      "reason": "列车爆炸8分钟时间循环科幻悬疑经典"
    }
  ]
}
\`\`\``;

    const parsed = parseAiSmartSearchOutput(r1Raw);
    expect(parsed.summary).toBe('为你匹配到时间循环悬疑作品');
    expect(parsed.candidates).toEqual([
      {
        title: '开端',
        year: '2022',
        category: '剧集',
        reason: '游戏架构师肖鹤云与李诗情在公交车爆炸循环中寻找真相',
      },
      {
        title: '源代码',
        year: '2011',
        category: '电影',
        reason: '列车爆炸8分钟时间循环科幻悬疑经典',
      },
    ]);

    const proseFallback =
      '推荐你看：\n1. 《火星救援》（2015）—— 独自被困火星种土豆求生\n2. 《星际穿越》(2014) —— 穿越虫洞拯救人类';
    const fb = parseAiSmartSearchOutput(proseFallback);
    expect(fb.candidates.map((c) => `${c.title}:${c.year}`)).toEqual([
      '火星救援:2015',
      '星际穿越:2014',
    ]);
  });

  it('enforces https:// on public endpoints while allowing loopback/LAN http:// and routes desktop AI search over Tauri native IPC', async () => {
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
      providerLabel: 'DeepSeek',
      baseUrl: 'https://llm-api.example.com/v1',
      model: 'deepseek-reasoner',
      apiKey: 'sk-unit-test-9999',
    });

    tauriInvokeMock.mockImplementation(async (cmd: string, args: Record<string, unknown>) => {
      expect(cmd).toBe('desktop_ai_chat_completions');
      return {
        status: 200,
        body: JSON.stringify({
          model: 'deepseek-reasoner',
          choices: [
            {
              message: {
                content:
                  '<think>推理中</think>{"summary":"匹配到诺兰梦境科幻片","candidates":[{"title":"盗梦空间","year":"2010","category":"电影","reason":"多层梦境潜入与图腾陀螺"}]}',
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
    expect(res.candidates[0].title).toBe('盗梦空间');

    // Verified: Desktop uses Tauri native Rust IPC exclusively, zero WebView fetch calls!
    expect(browserFetchSpy).not.toHaveBeenCalled();
    expect(tauriInvokeMock).toHaveBeenCalledTimes(1);
    const [cmd, payload] = tauriInvokeMock.mock.calls[0] as [string, Record<string, unknown>];
    expect(cmd).toBe('desktop_ai_chat_completions');
    expect(payload.baseUrl).toBe('https://llm-api.example.com/v1');
    expect(payload.apiKey).toBe('sk-unit-test-9999');
    const body = JSON.parse(String(payload.bodyJson)) as Record<string, unknown>;
    expect(body.temperature).toBeUndefined();
    expect(body.max_tokens).toBe(1600);
  });

  it('reveals AI 搜索 selector in Desktop SearchView once AI model is configured and aggregates playable VOD sources via Tauri IPC', async () => {
    (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));

    tauriInvokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'desktop_ai_chat_completions') {
        return {
          status: 200,
          body: JSON.stringify({
            model: 'deepseek-chat',
            choices: [
              {
                message: {
                  content: JSON.stringify({
                    summary: '找到符合描述的循环题材作品',
                    candidates: [
                      {
                        title: '开端',
                        year: '2022',
                        category: '剧集',
                        reason: '公交车爆炸时间循环',
                      },
                      {
                        title: '源代码',
                        year: '2011',
                        category: '电影',
                        reason: '列车8分钟记忆循环',
                      },
                    ],
                  }),
                },
              },
            ],
          }),
        };
      }
      throw new Error(`unexpected cmd: ${cmd}`);
    });

    aggregateSearchMock.mockImplementation(
      async (
        _sites: TvBoxSite[],
        kw: string,
        onBatch: (items: VodItem[]) => void
      ) => {
        if (kw === '开端') {
          onBatch([
            {
              vod_id: 'kd_1',
              vod_name: '开端',
              vod_pic: '',
              vod_remarks: '15集全',
              siteKey: 'site_vod',
              siteName: '极速点播',
            },
          ]);
        } else if (kw === '源代码') {
          onBatch([
            {
              vod_id: 'ydm_1',
              vod_name: '源代码',
              vod_pic: '',
              vod_remarks: '4K原画',
              siteKey: 'site_vod',
              siteName: '极速点播',
            },
          ]);
        }
      }
    );

    const container = document.createElement('div');
    document.body.appendChild(container);
    const root: Root = createRoot(container);

    try {
      await act(async () => {
        root.render(
          React.createElement(SearchView, {
            sites: SITES,
            hasSubscription: true,
            onSelectVod: () => {},
          })
        );
      });
      await flushAsync();

      // 1. Before AI model is configured: AI 搜索 switcher MUST NOT appear
      expect(container.querySelector('[data-testid="search-mode-switcher"]')).toBeNull();

      // 2. Configure AI model -> SearchView immediately reveals AI 搜索 switcher
      await act(async () => {
        await saveAndSyncAiProviderConfig({
          providerId: 'deepseek',
          providerLabel: 'DeepSeek',
          baseUrl: 'https://llm-api.example.com/v1',
          model: 'deepseek-chat',
          apiKey: 'sk-live-search-key',
        });
      });
      await flushAsync();

      const aiModeBtn = container.querySelector(
        '[data-testid="search-mode-ai"]'
      ) as HTMLButtonElement | null;
      expect(aiModeBtn).not.toBeNull();

      // 3. Switch to AI 搜索, enter a natural-language plot description, and submit
      await act(async () => {
        aiModeBtn!.click();
      });
      await flushAsync(2);

      const textarea = container.querySelector(
        '[data-testid="ai-search-input"]'
      ) as HTMLTextAreaElement;
      expect(textarea).not.toBeNull();

      await act(async () => {
        setNativeValue(textarea, '主角在公交车上反复爆炸循环的国产剧');
      });

      const submitBtn = container.querySelector(
        '[data-testid="ai-search-submit-btn"]'
      ) as HTMLButtonElement;
      await act(async () => {
        submitBtn.click();
      });
      await flushAsync(10);

      // 4. Verify AI candidate cards and aggregated playable VOD poster cards rendered
      expect(container.querySelector('[data-testid="ai-candidate-card-开端"]')).not.toBeNull();
      expect(container.querySelector('[data-testid="ai-candidate-card-源代码"]')).not.toBeNull();
      const grid = container.querySelector('[data-testid="search-results-grid"]');
      expect(grid).not.toBeNull();
      expect(grid!.textContent).toContain('开端');
      expect(grid!.textContent).toContain('源代码');

      // 5. Clicking a specific AI candidate filters playable results to that title
      const cand2 = container.querySelector(
        '[data-testid="ai-candidate-card-源代码"]'
      ) as HTMLButtonElement;
      await act(async () => {
        cand2.click();
      });
      await flushAsync(3);
      expect(grid!.textContent).toContain('源代码');
      expect(grid!.textContent).not.toContain('15集全');

      // 6. Clearing AI config hides AI 搜索 and returns SearchView to keyword mode
      await act(async () => {
        await clearAndSyncAiProviderConfig();
      });
      await flushAsync(4);
      expect(container.querySelector('[data-testid="search-mode-switcher"]')).toBeNull();
      expect(container.querySelector('[data-testid="search-input"]')).not.toBeNull();
    } finally {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    }
  });
});
