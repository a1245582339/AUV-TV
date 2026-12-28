import { proxyFetch } from '../transport/proxyClient';

export interface SearchSuggestion {
  keyword: string;
  tag?: string;
  source: 'history' | 'iqiyi' | 'douban';
}

const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1';

const NOISE_SUFFIX_RE =
  /(?:免费全集|全集免费|完整版免费|免费观看|在线观看|高清免费|免费播放|免费完整版|百度云|夸克网盘|网盘资源|全集完整版|免费)+$/g;

const SUGGEST_CACHE_TTL_MS = 5 * 60 * 1000;
const SUGGEST_CACHE_MAX = 64;
const suggestCache = new Map<string, { at: number; items: SearchSuggestion[] }>();

function normalizeKey(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/[\s·•・:：\-—_,.，。!！?？'"“”‘’《》()（）[\]【】]/g, '');
}

export function cleanSuggestKeyword(raw: string): string {
  const trimmed = (raw || '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim();
  if (!trimmed) return '';
  const stripped = trimmed.replace(NOISE_SUFFIX_RE, '').trim();
  return stripped || trimmed;
}

export function parseIqiyiSuggestJson(payload: unknown): SearchSuggestion[] {
  if (!payload || typeof payload !== 'object') return [];
  const data = (payload as { data?: unknown }).data;
  if (!Array.isArray(data)) return [];

  const tagged: SearchSuggestion[] = [];
  const plain: SearchSuggestion[] = [];
  for (const row of data) {
    if (!row || typeof row !== 'object') continue;
    const rec = row as {
      name?: unknown;
      presentation_element?: { tags?: Array<{ name?: unknown }> };
    };
    const rawName = typeof rec.name === 'string' ? rec.name : '';
    const cleaned = cleanSuggestKeyword(rawName);
    if (!cleaned || cleaned.length > 42) continue;
    const tagRaw = rec.presentation_element?.tags?.[0]?.name;
    const tag = typeof tagRaw === 'string' && tagRaw.trim() ? tagRaw.trim() : undefined;
    // Drop pure SEO clickbait entries that had noise suffixes when untagged & duplicate-heavy
    if (!tag && /(?:免费全集|免费观看|在线观看|免费播放|百度云|夸克网盘)/.test(rawName)) {
      continue;
    }
    const item: SearchSuggestion = { keyword: cleaned, tag, source: 'iqiyi' };
    if (tag) tagged.push(item);
    else plain.push(item);
  }
  return [...tagged, ...plain];
}

export function parseDoubanSuggestJson(payload: unknown): SearchSuggestion[] {
  if (!payload || typeof payload !== 'object') return [];
  const cards = (payload as { cards?: unknown }).cards;
  if (!Array.isArray(cards)) return [];

  const out: SearchSuggestion[] = [];
  for (const c of cards) {
    if (!c || typeof c !== 'object') continue;
    const card = c as {
      target_type?: unknown;
      target?: { title?: unknown; year?: unknown };
    };
    const targetType = typeof card.target_type === 'string' ? card.target_type : '';
    if (targetType !== 'movie' && targetType !== 'tv') continue;
    const title = cleanSuggestKeyword(typeof card.target?.title === 'string' ? card.target.title : '');
    if (!title || title.length > 42) continue;
    const typeLabel = targetType === 'movie' ? '电影' : '剧集';
    const year = typeof card.target?.year === 'string' ? card.target.year.trim() : '';
    const tag = /^\d{4}$/.test(year) ? `${typeLabel} · ${year}` : typeLabel;
    out.push({ keyword: title, tag, source: 'douban' });
  }
  return out;
}

export function mergeSearchSuggestions(
  query: string,
  history: string[],
  iqiyi: SearchSuggestion[],
  douban: SearchSuggestion[],
  limit = 8
): SearchSuggestion[] {
  const cleanQuery = query.trim();
  if (!cleanQuery) return [];
  const normQuery = normalizeKey(cleanQuery);

  const out: SearchSuggestion[] = [];
  const seen = new Set<string>();
  const pushUnique = (item: SearchSuggestion) => {
    if (out.length >= limit) return;
    const k = normalizeKey(item.keyword);
    if (!k || seen.has(k)) return;
    seen.add(k);
    out.push(item);
  };

  // 1. Up to 2 matching local search history terms first
  let histAdded = 0;
  for (const h of history) {
    if (histAdded >= 2) break;
    const cleanH = h.trim();
    if (!cleanH) continue;
    const normH = normalizeKey(cleanH);
    if (!normH || normH === normQuery) continue;
    if (normH.includes(normQuery) || cleanH.toLowerCase().includes(cleanQuery.toLowerCase())) {
      pushUnique({ keyword: cleanH, tag: '历史', source: 'history' });
      histAdded += 1;
    }
  }

  // 2. Prioritize tagged iQiyi entries, then interleave Douban film/TV, then remaining iQiyi
  const iqiyiTagged = iqiyi.filter((x) => Boolean(x.tag));
  const iqiyiPlain = iqiyi.filter((x) => !x.tag);

  let i = 0;
  let d = 0;
  while (out.length < limit && (i < iqiyiTagged.length || d < douban.length)) {
    if (i < iqiyiTagged.length) pushUnique(iqiyiTagged[i++]);
    if (i < iqiyiTagged.length) pushUnique(iqiyiTagged[i++]);
    if (d < douban.length) pushUnique(douban[d++]);
  }
  for (const item of iqiyiPlain) {
    if (out.length >= limit) break;
    pushUnique(item);
  }
  return out;
}

function createCombinedSignal(parent: AbortSignal | undefined, timeoutMs: number): {
  signal: AbortSignal;
  cleanup: () => void;
} {
  const ac = new AbortController();
  const timer = globalThis.setTimeout(() => ac.abort(), timeoutMs);
  const onParentAbort = () => ac.abort();
  if (parent) {
    if (parent.aborted) ac.abort();
    else parent.addEventListener('abort', onParentAbort, { once: true });
  }
  return {
    signal: ac.signal,
    cleanup: () => {
      globalThis.clearTimeout(timer);
      if (parent) parent.removeEventListener('abort', onParentAbort);
    },
  };
}

export async function fetchSearchSuggestions(
  query: string,
  opts: {
    history?: string[];
    limit?: number;
    signal?: AbortSignal;
  } = {}
): Promise<SearchSuggestion[]> {
  const clean = query.trim();
  const limit = opts.limit ?? 8;
  const history = opts.history ?? [];
  if (!clean) return [];

  const cacheKey = clean.toLowerCase();
  const now = Date.now();
  const cached = suggestCache.get(cacheKey);
  if (cached && now - cached.at < SUGGEST_CACHE_TTL_MS) {
    return mergeSearchSuggestions(
      clean,
      history,
      cached.items.filter((x) => x.source === 'iqiyi'),
      cached.items.filter((x) => x.source === 'douban'),
      limit
    );
  }

  const encoded = encodeURIComponent(clean);

  const fetchIqiyi = async (): Promise<SearchSuggestion[]> => {
    const { signal, cleanup } = createCombinedSignal(opts.signal, 2500);
    try {
      const res = await proxyFetch(`https://suggest.video.iqiyi.com/?if=mobile&key=${encoded}`, {
        referer: 'https://www.iqiyi.com/',
        cacheTtl: 300,
        signal,
      });
      if (!res.ok) return [];
      const json = await res.json();
      return parseIqiyiSuggestJson(json);
    } catch {
      return [];
    } finally {
      cleanup();
    }
  };

  const fetchDouban = async (): Promise<SearchSuggestion[]> => {
    const { signal, cleanup } = createCombinedSignal(opts.signal, 2500);
    try {
      const res = await proxyFetch(
        `https://m.douban.com/rexxar/api/v2/search/suggestion?q=${encoded}`,
        {
          ua: MOBILE_UA,
          referer: 'https://m.douban.com/',
          cacheTtl: 300,
          signal,
        }
      );
      if (!res.ok) return [];
      const json = await res.json();
      return parseDoubanSuggestJson(json);
    } catch {
      return [];
    } finally {
      cleanup();
    }
  };

  const [iqiyi, douban] = await Promise.all([fetchIqiyi(), fetchDouban()]);
  if (opts.signal?.aborted) return [];

  const remoteCombined = [...iqiyi, ...douban];
  if (remoteCombined.length > 0) {
    if (suggestCache.size >= SUGGEST_CACHE_MAX) {
      const oldest = suggestCache.keys().next().value;
      if (oldest !== undefined) suggestCache.delete(oldest);
    }
    suggestCache.set(cacheKey, { at: Date.now(), items: remoteCombined });
  }

  return mergeSearchSuggestions(clean, history, iqiyi, douban, limit);
}

export function clearSearchSuggestCache(): void {
  suggestCache.clear();
}
