import {
  getLocalAiProviderConfig,
  invokeDesktopStrictAiChat,
  resolveStrictAiChatEndpoint,
} from '../sync/e2eeSync';
import { type AiProviderConfig, sanitizeAiProviderConfig } from '../sync/aiKeyVault';
import { isTauriRuntime, proxyFetch } from '../transport/proxyClient';

export const MAX_AI_DISCOVER_BATCH_SIZE = 9;

export interface AiSmartSearchCandidate {
  title: string;
  year: string;
  category: string;
  reason: string;
  poster?: string;
  score?: string;
}

export interface AiSmartSearchResult {
  summary: string;
  candidates: AiSmartSearchCandidate[];
  hasMore: boolean;
  model: string;
  latencyMs: number;
}

export const AI_SEARCH_EXAMPLE_PROMPTS: string[] = [
  '超级英雄电影',
  '硬核太空科幻片',
  '时间循环悬疑剧',
  '高分反转悬疑电影',
  '国产年代家庭剧',
  '治愈系日本动画电影',
];

const AI_SMART_SEARCH_SYSTEM_PROMPT = `你是影视片单推荐与检索助手，负责根据用户的剧情记忆、场景描述、角色特征、系列名称或观影偏好，返回真实存在的电影、剧集、动漫、综艺或纪录片。

请严格只输出一个合法的 JSON 对象（不要输出 Markdown 代码块，不要输出额外解释文字），格式如下：
{
  "summary": "推荐原因：直接点明这批作品与用户需求契合的共同看点、时代背景、叙事风格或核心设定（一两句自然完整的话，严禁出现“排除已展示”“换一批”“根据您的描述”“为您推荐”“匹配到”“以下是”等流程说明或客套话）",
  "hasMore": true,
  "candidates": [
    {
      "title": "标准中文影视片名",
      "year": "四位年份如2012，不确定填空字符串",
      "category": "电影/剧集/动漫/综艺/纪录片"
    }
  ]
}

核心规则（必须严格遵守）：
1. 每次最多返回 9 部真实影视作品（0 <= candidates.length <= 9），按契合度从高到低排列，严禁虚构不存在的作品。
2. 明确数量或特定作品查询（严禁凑数）：若用户明确指定了某一部具体作品或固定数量的系列（例如"复仇者联盟前四部"、"指环王三部曲"、或指向唯一一部剧的剧情），只返回真正符合要求的那几部（例如"复仇者联盟前四部"只返回前 4 部），严禁塞入其他续作或无关作品凑满 9 部，且必须将 "hasMore" 设为 false。
3. 开放式题材或类型推荐：若用户搜索的是开放式题材，当符合条件的作品充足时优先返回满 9 部代表作；若除本次返回的 9 部外仍有其他符合条件的作品，将 "hasMore" 设为 true，否则设为 false。
4. 去重过滤：若用户消息中提供了「不可重复片名」，本次 candidates 必须严格避开其中所有作品（含同名及同部作品的不同译名）。若过滤后已无其他真正符合要求的作品，请直接返回 "candidates": [] 且 "hasMore": false，严禁强行凑数。
5. summary 仅写作品本身的看点与推荐原因，严禁提及“排除”“已展示”“换一批”“补充”“为您推荐”“根据描述”等过程字眼。
6. title 必须是国内主流影视库收录的纯净标准中文片名（如"复仇者联盟"、"开端"、"火星救援"），严禁带书名号《》、引号、年份后缀或多余标点。`;

const MOBILE_DOUBAN_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';
const DESKTOP_DOUBAN_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

interface CachedDoubanCardMeta {
  poster: string;
  score: string;
  year: string;
}

const doubanCardMetaCache = new Map<string, CachedDoubanCardMeta>();

export function normalizeTitleForAiDedup(raw: string): string {
  return (raw || '')
    .trim()
    .toLowerCase()
    .replace(/[\s·•・:：\-—_,.，。!！?？'"“”‘’《》「」『』()（）[\]【】]/g, '');
}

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
  cleaned = cleaned.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  if (/^<think>/i.test(cleaned)) {
    const jsonIdx = cleaned.search(/[{\[]/);
    if (jsonIdx >= 0) {
      cleaned = cleaned.slice(jsonIdx).trim();
    }
  }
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

export function sanitizeAiSummary(raw: string): string {
  let s = (raw || '').trim().replace(/\s+/g, ' ');
  if (!s) return '';

  for (let i = 0; i < 4; i += 1) {
    const next = s
      .replace(
        /^(?:在|已)?(?:排除|剔除|过滤|跳过|避开)[^，,。；;：:]{0,36}[，,；;：:\s]*/u,
        ''
      )
      .replace(/^(?:本次)?换一批(?:之?后)?[，,；;：:\s]*/u, '')
      .replace(
        /^(?:根据|按照|结合)(?:您|你|用户)(?:输入|提供|给出)?的?(?:描述|需求|要求|提示|条件|偏好)[^，,。；;：:]{0,20}[，,；;：:\s]*/u,
        ''
      )
      .replace(
        /^(?:继续|再次|补充|另外|新)?(?:为您|为你|给您|给你)(?:精选|推荐|挑选|整理|带来|送上|提供|筛选)(?:了|出)?(?:以下)?(?:\s*\d+\s*部)?(?:\s*(?:其他|更多|新的|同类型))?\s*/u,
        ''
      )
      .replace(/^以下是(?:为您|为你)?(?:推荐|精选|筛选)?的?\s*/u, '')
      .trim();
    if (next === s) break;
    s = next;
  }

  s = s.replace(/[：:;；,，]+$/u, '').trim();
  if (!s || s === '没有更多了') return '';
  return s.slice(0, 300);
}

export function parseAiSmartSearchOutput(
  rawText: string,
  options: { excludeTitles?: string[]; allowEmpty?: boolean } = {}
): {
  summary: string;
  candidates: AiSmartSearchCandidate[];
  hasMore: boolean;
} {
  const cleaned = stripThinkingAndFences(rawText);
  const jsonSub = extractBalancedJsonSubstring(cleaned);
  const excludedNorms = new Set(
    (options.excludeTitles || []).map(normalizeTitleForAiDedup).filter(Boolean)
  );
  const allowEmpty = Boolean(options.allowEmpty);

  const dedupPush = (
    list: AiSmartSearchCandidate[],
    seen: Set<string>,
    cand: AiSmartSearchCandidate | null
  ) => {
    if (!cand || list.length >= MAX_AI_DISCOVER_BATCH_SIZE) return;
    const norm = normalizeTitleForAiDedup(cand.title);
    if (!norm || excludedNorms.has(norm) || seen.has(norm)) return;
    seen.add(norm);
    list.push(cand);
  };

  if (jsonSub) {
    try {
      const parsed = JSON.parse(jsonSub) as unknown;
      const out: AiSmartSearchCandidate[] = [];
      const seen = new Set<string>();
      let summary = '';
      let explicitHasMore: boolean | undefined;
      let hadStructuredArray = false;

      if (Array.isArray(parsed)) {
        hadStructuredArray = true;
        for (const item of parsed) {
          dedupPush(out, seen, normalizeCandidateRecord(item));
        }
      } else if (parsed && typeof parsed === 'object') {
        const obj = parsed as Record<string, unknown>;
        if (typeof obj.summary === 'string') {
          summary = sanitizeAiSummary(obj.summary);
        }
        if (typeof obj.hasMore === 'boolean') {
          explicitHasMore = obj.hasMore;
        } else if (typeof obj.has_more === 'boolean') {
          explicitHasMore = obj.has_more;
        }
        const arr =
          (Array.isArray(obj.candidates) && obj.candidates) ||
          (Array.isArray(obj.movies) && obj.movies) ||
          (Array.isArray(obj.items) && obj.items) ||
          (Array.isArray(obj.results) && obj.results) ||
          null;
        if (arr) {
          hadStructuredArray = true;
          for (const item of arr) {
            dedupPush(out, seen, normalizeCandidateRecord(item));
          }
        }
      }

      if (out.length > 0) {
        const hasMore = (explicitHasMore ?? true) && out.length >= MAX_AI_DISCOVER_BATCH_SIZE;
        return {
          summary,
          candidates: out,
          hasMore,
        };
      }

      if (allowEmpty && hadStructuredArray) {
        return {
          summary: '',
          candidates: [],
          hasMore: false,
        };
      }
    } catch {
      // Fall through to book-title mark fallback
    }
  }

  // Fallback for prose responses containing 《片名》
  const fallbackList: AiSmartSearchCandidate[] = [];
  const seen = new Set<string>();
  const bookRegex =
    /《([^《》\n]{1,36})》(?:[\s(（]*((?:19|20)\d{2})[)）]?)?(?:[\s：:—\-·]+([^\n《]{2,64}))?/g;
  let match: RegExpExecArray | null;
  while (
    (match = bookRegex.exec(cleaned)) !== null &&
    fallbackList.length < MAX_AI_DISCOVER_BATCH_SIZE
  ) {
    const { title, extractedYear } = cleanCandidateTitle(match[1] || '');
    if (!title) continue;
    const norm = normalizeTitleForAiDedup(title);
    if (!norm || excludedNorms.has(norm) || seen.has(norm)) continue;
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
      summary: '',
      candidates: fallbackList,
      hasMore: fallbackList.length >= MAX_AI_DISCOVER_BATCH_SIZE,
    };
  }

  if (allowEmpty) {
    return {
      summary: '',
      candidates: [],
      hasMore: false,
    };
  }

  throw new Error('AI 未能识别出对应的影视片名，请换一种方式描述剧情或特征');
}

function normalizeDoubanPosterUrl(rawUrl: string): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return '';
  const m = trimmed.match(/\/public\/(p\d{5,}\.(?:jpg|webp|png))/i);
  if (m && m[1]) {
    return `https://img9.doubanio.com/view/photo/s_ratio_poster/public/${m[1]}`;
  }
  return trimmed;
}

function scoreDoubanCandidateMatch(
  queryNorm: string,
  queryYear: string,
  candTitle: string,
  candYear: string,
  hasPoster: boolean,
  hasScore: boolean
): number {
  const candNorm = normalizeTitleForAiDedup(candTitle);
  if (!candNorm || !queryNorm) return -1;
  let pts = 0;
  if (candNorm === queryNorm) {
    pts = 110;
  } else if (candNorm.startsWith(queryNorm) || queryNorm.startsWith(candNorm)) {
    pts = 62;
  } else if (candNorm.includes(queryNorm) || queryNorm.includes(candNorm)) {
    pts = 38;
  } else {
    return -1;
  }

  if (queryYear && candYear) {
    if (queryYear === candYear) {
      pts += 45;
    } else {
      const qy = Number(queryYear);
      const cy = Number(candYear);
      if (Number.isFinite(qy) && Number.isFinite(cy)) {
        pts += Math.abs(qy - cy) <= 1 ? 22 : -12;
      }
    }
  }
  if (hasPoster) pts += 10;
  if (hasScore) pts += 5;
  return pts;
}

export function parseDoubanRexxarCardMeta(
  payload: unknown,
  title: string,
  yearHint = ''
): CachedDoubanCardMeta | null {
  if (!payload || typeof payload !== 'object') return null;
  const cards = (payload as { cards?: unknown }).cards;
  if (!Array.isArray(cards)) return null;
  const queryNorm = normalizeTitleForAiDedup(title);
  let bestPts = -1;
  let best: CachedDoubanCardMeta | null = null;

  for (const c of cards) {
    if (!c || typeof c !== 'object') continue;
    const card = c as {
      target_type?: unknown;
      target?: {
        title?: unknown;
        year?: unknown;
        cover_url?: unknown;
        rating?: { value?: unknown };
      };
    };
    if (card.target_type !== 'movie' && card.target_type !== 'tv') continue;
    const target = card.target;
    if (!target) continue;
    const candTitle = typeof target.title === 'string' ? target.title : '';
    const candYear = typeof target.year === 'string' ? target.year.trim() : '';
    const poster = normalizeDoubanPosterUrl(
      typeof target.cover_url === 'string' ? target.cover_url : ''
    );
    const ratingVal =
      typeof target.rating?.value === 'number' && target.rating.value > 0
        ? target.rating.value.toFixed(1)
        : '';

    const pts = scoreDoubanCandidateMatch(
      queryNorm,
      yearHint,
      candTitle,
      candYear,
      Boolean(poster),
      Boolean(ratingVal)
    );
    if (pts > bestPts) {
      bestPts = pts;
      best = { poster, score: ratingVal, year: candYear };
    }
  }
  return best;
}

async function lookupDoubanMetaForCandidate(
  cand: AiSmartSearchCandidate,
  signal?: AbortSignal
): Promise<CachedDoubanCardMeta | null> {
  const cacheKey = `${normalizeTitleForAiDedup(cand.title)}::${cand.year}`;
  const hit = doubanCardMetaCache.get(cacheKey);
  if (hit) return hit;

  const encoded = encodeURIComponent(cand.title.trim());
  const ac = new AbortController();
  const timer = globalThis.setTimeout(() => ac.abort(), 1700);
  const onAbort = () => ac.abort();
  signal?.addEventListener('abort', onAbort, { once: true });

  try {
    const res = await proxyFetch(
      `https://m.douban.com/rexxar/api/v2/search/suggestion?q=${encoded}`,
      {
        ua: MOBILE_DOUBAN_UA,
        referer: 'https://m.douban.com/movie/',
        cacheTtl: 3600,
        signal: ac.signal,
      }
    );
    if (res.ok) {
      const json = await res.json().catch(() => null);
      const parsed = parseDoubanRexxarCardMeta(json, cand.title, cand.year);
      if (parsed && parsed.poster) {
        if (doubanCardMetaCache.size > 256) doubanCardMetaCache.clear();
        doubanCardMetaCache.set(cacheKey, parsed);
        return parsed;
      }
    }

    const fallbackRes = await proxyFetch(
      `https://movie.douban.com/j/subject_suggest?q=${encoded}`,
      {
        ua: DESKTOP_DOUBAN_UA,
        referer: 'https://movie.douban.com/',
        cacheTtl: 3600,
        signal: ac.signal,
      }
    );
    if (fallbackRes.ok) {
      const arr = (await fallbackRes.json().catch(() => [])) as Array<{
        title?: string;
        year?: string;
        img?: string;
      }>;
      if (Array.isArray(arr)) {
        const queryNorm = normalizeTitleForAiDedup(cand.title);
        let bestPts = -1;
        let best: CachedDoubanCardMeta | null = null;
        for (const row of arr) {
          const poster = normalizeDoubanPosterUrl(String(row?.img || ''));
          const candYear = String(row?.year || '').trim();
          const pts = scoreDoubanCandidateMatch(
            queryNorm,
            cand.year,
            String(row?.title || ''),
            candYear,
            Boolean(poster),
            false
          );
          if (pts > bestPts) {
            bestPts = pts;
            best = { poster, score: '', year: candYear };
          }
        }
        if (best && best.poster) {
          if (doubanCardMetaCache.size > 256) doubanCardMetaCache.clear();
          doubanCardMetaCache.set(cacheKey, best);
          return best;
        }
      }
    }
    return null;
  } catch {
    return null;
  } finally {
    globalThis.clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

export async function enrichAiCandidatesWithDoubanMeta(
  candidates: AiSmartSearchCandidate[],
  signal?: AbortSignal
): Promise<AiSmartSearchCandidate[]> {
  if (candidates.length === 0) return candidates;
  const metas = await Promise.all(
    candidates.map((cand) => lookupDoubanMetaForCandidate(cand, signal))
  );
  return candidates.map((cand, idx) => {
    const meta = metas[idx];
    if (!meta) return cand;
    return {
      ...cand,
      poster: cand.poster || meta.poster || undefined,
      score: cand.score || meta.score || undefined,
      year: cand.year || meta.year,
    };
  });
}

export function buildAiDiscoverUserMessage(prompt: string, excludeTitles: string[] = []): string {
  const truncatedPrompt = prompt.trim().slice(0, 600);
  const cleanExcludes = excludeTitles
    .map((s) => s.trim())
    .filter(Boolean)
    .slice(0, 120);
  if (cleanExcludes.length === 0) {
    return truncatedPrompt;
  }
  const numbered = cleanExcludes.map((t, idx) => `${idx + 1}. ${t}`).join('\n');
  return `搜片需求：${truncatedPrompt}\n\n不可重复片名：\n${numbered}\n\n要求：candidates 严禁包含上述不可重复片名（含同部作品的其他译名）；若不可重复名单之外已无其他真正符合需求的作品，直接返回 "candidates": [] 且 "hasMore": false，严禁凑数；summary 仅写作品本身的看点与契合原因，严禁出现“排除”“已展示”“换一批”“补充”等字眼。`;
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
        if (
          part &&
          typeof part === 'object' &&
          typeof (part as Record<string, unknown>).text === 'string'
        ) {
          return (part as Record<string, unknown>).text as string;
        }
        return '';
      })
      .join('\n');
  }
  return '';
}

/**
 * Resolves a natural-language film/series description into up to 9 structured work cards.
 * Security guarantee:
 * - Disabled on pure Web browsers (zero WebView/browser `fetch`, zero `/api/proxy` for API key).
 * - On Tauri Desktop, LLM call executes exclusively through native Rust IPC (`desktop_ai_chat_completions`)
 *   backed by `StrictAiHttpClient` (`rustls` + compiled-in `webpki-roots` ONLY).
 */
export async function runAiSmartSearch(
  userPrompt: string,
  options: {
    excludeTitles?: string[];
    enrichPosters?: boolean;
    configOverride?: AiProviderConfig | null;
    signal?: AbortSignal;
    fetchImpl?: typeof fetch;
  } = {}
): Promise<AiSmartSearchResult> {
  const prompt = userPrompt.trim();
  if (!prompt) {
    throw new Error('请输入想找的影片剧情、角色特征或类型描述');
  }

  if (!options.fetchImpl && !isTauriRuntime()) {
    throw new Error('AI 搜索仅在客户端 App 内提供');
  }

  const rawCfg = options.configOverride ?? (await getLocalAiProviderConfig());
  const clean = rawCfg ? sanitizeAiProviderConfig(rawCfg) : null;
  if (!clean || !clean.apiKey) {
    throw new Error('请先在「设置」中配置 AI 模型与 API Key');
  }
  if (!clean.model) {
    throw new Error('AI 模型名称未填写，请在「设置」中检查');
  }

  const endpoint = resolveStrictAiChatEndpoint(clean.baseUrl);
  const excludeTitles = options.excludeTitles || [];
  const userMessage = buildAiDiscoverUserMessage(prompt, excludeTitles);

  const reasoning = isReasoningModelName(clean.model);
  const requestPayload: Record<string, unknown> = {
    model: clean.model,
    messages: [
      { role: 'system', content: AI_SMART_SEARCH_SYSTEM_PROMPT },
      { role: 'user', content: userMessage },
    ],
    max_tokens: reasoning ? 3200 : 1800,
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
  }, 40_000);
  const onExternalAbort = () => ac.abort();
  if (options.signal?.aborted) {
    clearTimeout(timer);
    throw new DOMException('Aborted', 'AbortError');
  }
  options.signal?.addEventListener('abort', onExternalAbort, { once: true });

  const parseRawResult = (status: number, rawText: string): AiSmartSearchResult => {
    const latencyMs = Math.max(1, Date.now() - startedAt);
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      parsed = null;
    }

    if (status < 200 || status >= 300) {
      const errObj = parsed?.error as Record<string, unknown> | string | undefined;
      const errMsg =
        (typeof errObj === 'object' && errObj && typeof errObj.message === 'string'
          ? errObj.message
          : typeof errObj === 'string'
            ? errObj
            : typeof parsed?.message === 'string'
              ? parsed.message
              : '') || `HTTP ${status}`;
      throw new Error(
        status === 401 || status === 403
          ? `AI 模型鉴权失败：${errMsg}`
          : `AI 模型请求失败：${errMsg}`
      );
    }

    const content = extractChatCompletionContent(parsed);
    if (!content.trim()) {
      throw new Error('AI 模型返回了空内容，请稍后重试');
    }

    const extracted = parseAiSmartSearchOutput(content, {
      excludeTitles,
      allowEmpty: excludeTitles.length > 0,
    });
    const actualModel = typeof parsed?.model === 'string' ? parsed.model : clean.model;

    return {
      summary: extracted.summary,
      candidates: extracted.candidates,
      hasMore: extracted.hasMore,
      model: actualModel,
      latencyMs,
    };
  };

  try {
    let baseResult: AiSmartSearchResult;
    if (options.fetchImpl) {
      const resp = await options.fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${clean.apiKey}`,
        },
        body: bodyJson,
        signal: ac.signal,
      });
      baseResult = parseRawResult(resp.status, await resp.text());
    } else {
      const ipcResp = await invokeDesktopStrictAiChat(
        clean.baseUrl,
        clean.apiKey,
        bodyJson,
        40_000
      );
      if (options.signal?.aborted) {
        throw new DOMException('Aborted', 'AbortError');
      }
      baseResult = parseRawResult(ipcResp.status, ipcResp.body);
    }

    if (options.enrichPosters && baseResult.candidates.length > 0) {
      const enriched = await enrichAiCandidatesWithDoubanMeta(baseResult.candidates, ac.signal);
      return {
        ...baseResult,
        candidates: enriched,
      };
    }
    return baseResult;
  } catch (err) {
    if (options.signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }
    if (timedOut) {
      throw new Error('AI 搜片响应超时（40秒），请检查网络或切换更快的模型');
    }
    throw err instanceof Error ? err : new Error(String(err || 'AI 搜片请求异常'));
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onExternalAbort);
  }
}
