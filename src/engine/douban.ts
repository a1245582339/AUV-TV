import {
  readPageCache,
  writePageCache,
  removePageCache,
  type CacheReadResult,
} from '../storage/pageCache';
import { proxyFetch } from '../transport/proxyClient';

const DOUBAN_SEARCH_API = 'https://movie.douban.com/j/search_subjects';
const DOUBAN_HOT_KEYWORDS_CACHE_KEY = 'douban::hot_keywords_v1';
const DOUBAN_HOT_FRESH_TTL_MS = 2 * 60 * 60 * 1000; // 2 hours
const DOUBAN_HOT_STALE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

interface DoubanSubjectLite {
  title?: string;
}

let hotKeywordsInFlight: Promise<string[]> | null = null;

export function cleanHotSearchKeyword(rawTitle: string): string {
  const trimmed = (rawTitle || '').trim();
  if (!trimmed) return '';
  const cleaned = trimmed
    .replace(/^(?:【[^】]*】|\[[^\]]*\]|（[^）]*）|\([^)]*\))\s*/g, '')
    .replace(/\s*(?:【[^】]*】|\[[^\]]*\])\s*$/g, '')
    .replace(/\s*[（(]\d{4}[)）]\s*$/, '')
    .replace(
      /\s+(?:4K.*|2160[pP].*|1080[pP].*|HDR.*|SDR.*|DV.*|杜比.*|臻彩.*|高码.*|原盘.*|REMUX.*|WEB-DL.*|BluRay.*|全\d+集.*|更新至.*)$/i,
      ''
    )
    .trim();
  const candidate = cleaned || trimmed;
  if (candidate.length < 2 || candidate.length > 28) return '';
  if (/^(?:公告|通知|免责|声明|广告|测试|更多|全部)$/.test(candidate)) return '';
  return candidate;
}

export function readCachedDoubanHotKeywords(): CacheReadResult<string[]> | null {
  return readPageCache<string[]>(DOUBAN_HOT_KEYWORDS_CACHE_KEY, {
    freshTtlMs: DOUBAN_HOT_FRESH_TTL_MS,
    maxStaleMs: DOUBAN_HOT_STALE_TTL_MS,
  });
}

export function clearDoubanHotKeywordsCache(): void {
  hotKeywordsInFlight = null;
  removePageCache(DOUBAN_HOT_KEYWORDS_CACHE_KEY);
}

async function fetchDoubanHotTitlesByType(
  type: 'tv' | 'movie',
  signal?: AbortSignal
): Promise<string[]> {
  const u = new URL(DOUBAN_SEARCH_API);
  u.searchParams.set('type', type);
  u.searchParams.set('tag', '热门');
  u.searchParams.set('sort', 'recommend');
  u.searchParams.set('page_limit', '20');
  u.searchParams.set('page_start', '0');

  const res = await proxyFetch(u.toString(), {
    ua: BROWSER_UA,
    cacheTtl: 1800,
    signal,
  });
  if (!res.ok) return [];
  const data = (await res.json().catch(() => ({}))) as { subjects?: DoubanSubjectLite[] };
  if (!Array.isArray(data.subjects)) return [];
  return data.subjects
    .map((s) => cleanHotSearchKeyword(String(s?.title || '')))
    .filter(Boolean);
}

/**
 * Fetches live Douban hot TV & Movie titles with SWR caching.
 * Never returns a hardcoded static fallback list.
 */
export async function fetchDoubanHotKeywords(
  options: { limit?: number; forceRefresh?: boolean; signal?: AbortSignal } = {}
): Promise<string[]> {
  const limit = Math.max(1, options.limit ?? 16);
  const cached = readCachedDoubanHotKeywords();

  if (cached && cached.isFresh && !options.forceRefresh && cached.data.length > 0) {
    return cached.data.slice(0, limit);
  }

  if (!hotKeywordsInFlight) {
    hotKeywordsInFlight = (async (): Promise<string[]> => {
      try {
        const [tvTitles, movieTitles] = await Promise.all([
          fetchDoubanHotTitlesByType('tv', options.signal).catch(() => [] as string[]),
          fetchDoubanHotTitlesByType('movie', options.signal).catch(() => [] as string[]),
        ]);

        const merged: string[] = [];
        const seen = new Set<string>();
        const pushUnique = (kw: string) => {
          const clean = cleanHotSearchKeyword(kw);
          if (!clean) return;
          const norm = clean.toLowerCase();
          if (seen.has(norm)) return;
          seen.add(norm);
          merged.push(clean);
        };

        const maxLen = Math.max(tvTitles.length, movieTitles.length);
        for (let i = 0; i < maxLen; i += 1) {
          if (tvTitles[i]) pushUnique(tvTitles[i]);
          if (movieTitles[i]) pushUnique(movieTitles[i]);
        }

        if (merged.length > 0) {
          writePageCache(DOUBAN_HOT_KEYWORDS_CACHE_KEY, merged.slice(0, 32));
          return merged;
        }
        return cached?.data || [];
      } catch {
        return cached?.data || [];
      } finally {
        hotKeywordsInFlight = null;
      }
    })();
  }

  const list = await hotKeywordsInFlight;
  return list.slice(0, limit);
}

/**
 * Combines active subscription home/trending titles with live Douban hot titles.
 * Returns only real dynamic titles (empty array when neither source has data).
 */
export function buildLiveHotSearchKeywords(options: {
  subscriptionTitles?: string[];
  doubanTitles?: string[];
  limit?: number;
}): string[] {
  const limit = Math.max(1, options.limit ?? 12);
  const subList = (options.subscriptionTitles || [])
    .map((t) => cleanHotSearchKeyword(t))
    .filter(Boolean);
  const doubanList = (options.doubanTitles || [])
    .map((t) => cleanHotSearchKeyword(t))
    .filter(Boolean);

  const out: string[] = [];
  const seen = new Set<string>();
  const add = (kw: string) => {
    const norm = kw.toLowerCase();
    if (!kw || seen.has(norm) || out.length >= limit) return;
    seen.add(norm);
    out.push(kw);
  };

  // Interleave subscription home/trending titles with live Douban hot titles so both are fresh and represented
  const maxLen = Math.max(subList.length, doubanList.length);
  for (let i = 0; i < maxLen && out.length < limit; i += 1) {
    if (subList[i]) add(subList[i]);
    if (doubanList[i]) add(doubanList[i]);
  }
  return out;
}
