import { getLocalAiProviderConfig } from '../sync/e2eeSync';
import { type AiProviderConfig, sanitizeAiProviderConfig } from '../sync/aiKeyVault';
import { isTauriRuntime, proxyFetch } from '../transport/proxyClient';

export interface AiSmartSearchCandidate {
  title: string;
  year: string;
  category: string;
  reason: string;
}

export interface AiSmartSearchResult {
  summary: string;
  candidates: AiSmartSearchCandidate[];
  model: string;
  latencyMs: number;
}

export const AI_SEARCH_EXAMPLE_PROMPTS: string[] = [
  '主角在公交车上反复经历爆炸时间循环的国产剧',
  '男主独自被困火星靠种土豆求生的硬核科幻片',
  '适合周末夜晚看的高分悬疑反转电影',
  '画面治愈、节奏温柔的高分日本动画电影',
];

const AI_SMART_SEARCH_SYSTEM_PROMPT = `你是影视资料检索助手，负责根据用户的剧情记忆、场景描述、角色特征或观影偏好，精准匹配对应的电影、剧集、动漫、综艺或纪录片片名，供点播搜索引擎检索片源。

请严格只输出一个合法的 JSON 对象（不要输出 Markdown 代码块，不要输出额外解释文字），格式如下：
{
  "summary": "简短总结匹配结果（12~36字）",
  "candidates": [
    {
      "title": "标准中文影视片名",
      "year": "四位年份如2022，不确定填空字符串",
      "category": "电影/剧集/动漫/综艺/纪录片",
      "reason": "一句话说明与用户描述的契合点（15~42字）"
    }
  ]
}

规则：
1. 返回 1 到 5 部最契合的真实影视作品，按匹配度从高到低排列。若用户描述的是具体某一部作品，将最准确的那部排在第一位；若用户寻求推荐，给出 4 到 5 部高契合度代表作。
2. title 必须是国内主流影视库收录的纯净标准中文译名或原名（例如"开端"、"火星救援"、"盗梦空间"），严禁带书名号《》、引号、年份后缀或多余标点。
3. 严禁虚构不存在的影视作品。`;

function isReasoningModelName(model: string): boolean {
  const lower = model.trim().toLowerCase();
  return (
    lower.includes('reasoner') ||
    /(^|[-_/])r1($|[-_/.])/i.test(lower) ||
    /(^|[-_/])o1($|[-_/.])/i.test(lower) ||
    /(^|[-_/])o3($|[-_/.])/i.test(lower) ||
    /(^|[-_/])o4($|[-_/.])/i.test(lower) ||
    lower.includes('qwq')
  );
}

function cleanCandidateTitle(rawTitle: string): { title: string; extractedYear: string } {
  let text = rawTitle.trim();
  // Strip outer quotes / book title marks
  text = text
    .replace(/^[《「『【"'“‘]+/, '')
    .replace(/[》」』】"'”’]+$/, '')
    .trim();

  let extractedYear = '';
  const trailingYearMatch = text.match(/[\s(（【[]((?:19|20)\d{2})[)）】\]]\s*$/);
  if (trailingYearMatch && trailingYearMatch.index && trailingYearMatch.index > 0) {
    extractedYear = trailingYearMatch[1];
    text = text.slice(0, trailingYearMatch.index).trim();
  }

  text = text
    .replace(/^[《「『【"'“‘]+/, '')
    .replace(/[》」』】"'”’]+$/, '')
    .trim();

  return { title: text, extractedYear };
}

function stripThinkingAndFences(raw: string): string {
  let cleaned = raw.trim();
  // Strip closed <think>...</think> blocks
  cleaned = cleaned.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  // If an unclosed <think> precedes a JSON block, drop everything up to the first '{' or '['
  if (/^<think>/i.test(cleaned)) {
    const jsonIdx = cleaned.search(/[{\[]/);
    if (jsonIdx >= 0) {
      cleaned = cleaned.slice(jsonIdx).trim();
    }
  }
  // Strip markdown code fences if present
  const fenceMatch = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenceMatch && fenceMatch[1]) {
    const inner = fenceMatch[1].trim();
    if (inner.startsWith('{') || inner.startsWith('[')) {
      return inner;
    }
  }
  return cleaned;
}

function extractBalancedJsonSubstring(text: string): string | null {
  let startIdx = -1;
  let openChar = '';
  let closeChar = '';
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === '{') {
      startIdx = i;
      openChar = '{';
      closeChar = '}';
      break;
    }
    if (ch === '[') {
      startIdx = i;
      openChar = '[';
      closeChar = ']';
      break;
    }
  }
  if (startIdx < 0) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = startIdx; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === openChar) {
      depth += 1;
    } else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) {
        return text.slice(startIdx, i + 1);
      }
    }
  }
  return null;
}

function normalizeCandidateRecord(raw: unknown): AiSmartSearchCandidate | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const rawTitle =
    (typeof obj.title === 'string' && obj.title) ||
    (typeof obj.name === 'string' && obj.name) ||
    (typeof obj.vod_name === 'string' && obj.vod_name) ||
    (typeof obj.movie === 'string' && obj.movie) ||
    '';
  if (!rawTitle.trim()) return null;

  const { title, extractedYear } = cleanCandidateTitle(rawTitle);
  if (!title || title.length > 48) return null;

  const rawYear =
    typeof obj.year === 'string'
      ? obj.year.trim()
      : typeof obj.year === 'number' && Number.isFinite(obj.year)
        ? String(Math.trunc(obj.year))
        : '';
  const yearMatch = (rawYear || extractedYear).match(/(?:19|20)\d{2}/);
  const year = yearMatch ? yearMatch[0] : '';

  const category =
    typeof obj.category === 'string'
      ? obj.category.trim().slice(0, 12)
      : typeof obj.type === 'string'
        ? obj.type.trim().slice(0, 12)
        : '';

  const reason =
    (typeof obj.reason === 'string' && obj.reason.trim()) ||
    (typeof obj.description === 'string' && obj.description.trim()) ||
    (typeof obj.desc === 'string' && obj.desc.trim()) ||
    (typeof obj.matchReason === 'string' && obj.matchReason.trim()) ||
    '';

  return {
    title,
    year,
    category,
    reason: reason.slice(0, 96),
  };
}

export function parseAiSmartSearchOutput(rawText: string): {
  summary: string;
  candidates: AiSmartSearchCandidate[];
} {
  const cleaned = stripThinkingAndFences(rawText);
  const jsonSub = extractBalancedJsonSubstring(cleaned);

  const dedupPush = (
    list: AiSmartSearchCandidate[],
    seen: Set<string>,
    cand: AiSmartSearchCandidate | null
  ) => {
    if (!cand || list.length >= 6) return;
    const norm = cand.title.toLowerCase().replace(/\s+/g, '');
    if (!norm || seen.has(norm)) return;
    seen.add(norm);
    list.push(cand);
  };

  if (jsonSub) {
    try {
      const parsed = JSON.parse(jsonSub) as unknown;
      const out: AiSmartSearchCandidate[] = [];
      const seen = new Set<string>();
      let summary = '';

      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          dedupPush(out, seen, normalizeCandidateRecord(item));
        }
      } else if (parsed && typeof parsed === 'object') {
        const obj = parsed as Record<string, unknown>;
        if (typeof obj.summary === 'string') {
          summary = obj.summary.trim().slice(0, 120);
        }
        const arr =
          (Array.isArray(obj.candidates) && obj.candidates) ||
          (Array.isArray(obj.movies) && obj.movies) ||
          (Array.isArray(obj.items) && obj.items) ||
          (Array.isArray(obj.results) && obj.results) ||
          [];
        for (const item of arr) {
          dedupPush(out, seen, normalizeCandidateRecord(item));
        }
      }

      if (out.length > 0) {
        return {
          summary: summary || `匹配到 ${out.length} 部相关作品`,
          candidates: out,
        };
      }
    } catch {
      // Fall through to book-title mark fallback
    }
  }

  // Fallback for prose responses containing 《片名》
  const fallbackList: AiSmartSearchCandidate[] = [];
  const seen = new Set<string>();
  const bookRegex = /《([^《》\n]{1,36})》(?:[\s(（]*((?:19|20)\d{2})[)）]?)?(?:[\s：:—\-·]+([^\n《]{2,64}))?/g;
  let match: RegExpExecArray | null;
  while ((match = bookRegex.exec(cleaned)) !== null && fallbackList.length < 5) {
    const { title, extractedYear } = cleanCandidateTitle(match[1] || '');
    if (!title) continue;
    const norm = title.toLowerCase().replace(/\s+/g, '');
    if (seen.has(norm)) continue;
    seen.add(norm);
    fallbackList.push({
      title,
      year: match[2] || extractedYear || '',
      category: '',
      reason: (match[3] || '').trim().slice(0, 80),
    });
  }

  if (fallbackList.length > 0) {
    return {
      summary: `匹配到 ${fallbackList.length} 部相关作品`,
      candidates: fallbackList,
    };
  }

  throw new Error('AI 未能识别出对应的影视片名，请换一种方式描述剧情或特征');
}

function extractChatCompletionContent(parsed: Record<string, unknown> | null): string {
  const choices = Array.isArray(parsed?.choices)
    ? (parsed.choices as Array<Record<string, unknown>>)
    : [];
  const msg = choices[0]?.message as Record<string, unknown> | undefined;
  const content = msg?.content;
  if (typeof content === 'string') {
    return content;
  }
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && typeof (part as Record<string, unknown>).text === 'string') {
          return (part as Record<string, unknown>).text as string;
        }
        return '';
      })
      .join('\n');
  }
  return '';
}

/**
 * Resolves a natural-language film/series description into structured VOD candidate titles.
 * Security guarantee: On Web, requests go directly from the browser to the user's configured
 * AI endpoint (never routed through Cloudflare `/api/proxy`). On Tauri Desktop, local loopback
 * proxy (`127.0.0.1`) is used only if direct `fetch` encounters a WebView CORS restriction.
 */
export async function runAiSmartSearch(
  userPrompt: string,
  options: {
    configOverride?: AiProviderConfig | null;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
  } = {}
): Promise<AiSmartSearchResult> {
  const prompt = userPrompt.trim();
  if (!prompt) {
    throw new Error('请输入想找的影片剧情、角色特征或类型描述');
  }

  const rawCfg = options.configOverride ?? (await getLocalAiProviderConfig());
  const clean = rawCfg ? sanitizeAiProviderConfig(rawCfg) : null;
  if (!clean || !clean.apiKey) {
    throw new Error('请先在「设置」中配置 AI 模型与 API Key');
  }
  if (!clean.baseUrl || !/^https?:\/\//i.test(clean.baseUrl)) {
    throw new Error('AI 模型服务地址无效，请在「设置」中检查 Base URL');
  }
  if (!clean.model) {
    throw new Error('AI 模型名称未填写，请在「设置」中检查');
  }

  const endpoint = clean.baseUrl.endsWith('/chat/completions')
    ? clean.baseUrl
    : `${clean.baseUrl.replace(/\/+$/, '')}/chat/completions`;

  const reasoning = isReasoningModelName(clean.model);
  const requestPayload: Record<string, unknown> = {
    model: clean.model,
    messages: [
      { role: 'system', content: AI_SMART_SEARCH_SYSTEM_PROMPT },
      { role: 'user', content: prompt.slice(0, 600) },
    ],
    max_tokens: reasoning ? 1600 : 900,
    stream: false,
  };
  if (!reasoning) {
    requestPayload.temperature = 0.3;
  }

  const bodyJson = JSON.stringify(requestPayload);
  const startedAt = Date.now();
  const ac = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    ac.abort();
  }, 35_000);
  const onExternalAbort = () => ac.abort();
  if (options.signal?.aborted) {
    clearTimeout(timer);
    throw new DOMException('Aborted', 'AbortError');
  }
  options.signal?.addEventListener('abort', onExternalAbort, { once: true });

  const handleResponse = async (resp: Response): Promise<AiSmartSearchResult> => {
    const latencyMs = Math.max(1, Date.now() - startedAt);
    const rawText = await resp.text();
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      parsed = null;
    }

    if (!resp.ok) {
      const errObj = parsed?.error as Record<string, unknown> | string | undefined;
      const errMsg =
        (typeof errObj === 'object' && errObj && typeof errObj.message === 'string'
          ? errObj.message
          : typeof errObj === 'string'
            ? errObj
            : typeof parsed?.message === 'string'
              ? parsed.message
              : '') || `HTTP ${resp.status}`;
      throw new Error(
        resp.status === 401 || resp.status === 403
          ? `AI 模型鉴权失败：${errMsg}`
          : `AI 模型请求失败：${errMsg}`
      );
    }

    const content = extractChatCompletionContent(parsed);
    if (!content.trim()) {
      throw new Error('AI 模型返回了空内容，请稍后重试');
    }

    const extracted = parseAiSmartSearchOutput(content);
    const actualModel = typeof parsed?.model === 'string' ? parsed.model : clean.model;

    return {
      summary: extracted.summary,
      candidates: extracted.candidates,
      model: actualModel,
      latencyMs,
    };
  };

  try {
    const doFetch = options.fetchImpl ?? globalThis.fetch;
    try {
      const resp = await doFetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${clean.apiKey}`,
        },
        body: bodyJson,
        signal: ac.signal,
      });
      return await handleResponse(resp);
    } catch (directErr) {
      if (options.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      if (!options.fetchImpl && isTauriRuntime() && !ac.signal.aborted) {
        const resp = await proxyFetch(endpoint, {
          method: 'POST',
          contentType: 'application/json',
          extraHeaders: { Authorization: `Bearer ${clean.apiKey}` },
          body: bodyJson,
          signal: ac.signal,
        });
        return await handleResponse(resp);
      }
      throw directErr;
    }
  } catch (err) {
    if (options.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    if (timedOut) {
      throw new Error('AI 搜片响应超时（35秒），请检查网络或切换更快的模型');
    }
    throw err instanceof Error ? err : new Error(String(err || 'AI 搜片请求异常'));
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onExternalAbort);
  }
}
