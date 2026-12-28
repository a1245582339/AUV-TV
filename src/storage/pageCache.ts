import type { QuarkCloudFileEntry } from '../engine/cloudQrAuth';
import type {
  AggregatePanDriveGroup,
  LiveGroup,
  VodCategory,
  VodDetail,
  VodItem,
} from '../types/tvbox';
import { normalizeMediaTitle } from '../utils/mediaTitle';

const CACHE_PREFIX = 'tvbox.pcache.v1::';
const INDEX_KEY = `${CACHE_PREFIX}__index__`;
const EPOCH_KEY = `${CACHE_PREFIX}__epoch__`;
const LAST_SEARCH_META_KEY = `${CACHE_PREFIX}__last_search__`;

const MAX_STORAGE_BYTES = 2_400_000; // ~2.4 MB budget inside localStorage (5–10 MB quota)
const MAX_INDEX_ENTRIES = 90;
const DEFAULT_MAX_ENTRY_BYTES = 450_000;
const LIVE_MAX_ENTRY_BYTES = 700_000;

export const PAGE_CACHE_TTL = {
  SITE_HOME_FRESH_MS: 10 * 60 * 1000,
  SITE_HOME_STALE_MS: 7 * 24 * 60 * 60 * 1000,
  SITE_CAT_FRESH_MS: 10 * 60 * 1000,
  SITE_CAT_STALE_MS: 7 * 24 * 60 * 60 * 1000,
  DETAIL_FRESH_MS: 30 * 60 * 1000,
  DETAIL_STALE_MS: 7 * 24 * 60 * 60 * 1000,
  LIVE_FRESH_MS: 20 * 60 * 1000,
  LIVE_STALE_MS: 7 * 24 * 60 * 60 * 1000,
  SEARCH_FRESH_MS: 15 * 60 * 1000,
  SEARCH_STALE_MS: 3 * 24 * 60 * 60 * 1000,
  PAN_FRESH_MS: 15 * 60 * 1000,
  PAN_STALE_MS: 3 * 24 * 60 * 60 * 1000,
  CLOUD_DIR_FRESH_MS: 5 * 60 * 1000,
  CLOUD_DIR_STALE_MS: 24 * 60 * 60 * 1000,
  SUBSCRIPTION_FRESH_MS: 2 * 60 * 60 * 1000,
} as const;

interface StoredEnvelope<T> {
  v: 1;
  updatedAt: number;
  data: T;
}

interface CacheIndexEntry {
  key: string;
  bytes: number;
  ts: number;
}

export interface CacheReadResult<T> {
  data: T;
  updatedAt: number;
  isFresh: boolean;
}

export interface SiteHomeCachePayload {
  categories: VodCategory[];
  recommend: VodItem[];
  activeCategoryId: string;
}

export interface SiteCategoryCachePayload {
  list: VodItem[];
  page: number;
  pageCount: number;
}

export interface SearchCachePayload {
  query: string;
  results: VodItem[];
  siteFilter: string;
}

interface LastSearchMeta {
  scope: string;
  canUseNetdisk: boolean;
  query: string;
  updatedAt: number;
}

const memoryStore = new Map<string, StoredEnvelope<unknown>>();
const scrollStore = new Map<string, number>();
let activeMemoryEpoch: string | null = null;

function hasLocalStorage(): boolean {
  try {
    return typeof localStorage !== 'undefined' && localStorage !== null;
  } catch {
    return false;
  }
}

function syncMemoryEpochWithStorage(): void {
  if (!hasLocalStorage()) return;
  try {
    const stored = localStorage.getItem(EPOCH_KEY);
    if (activeMemoryEpoch !== null && stored !== activeMemoryEpoch) {
      memoryStore.clear();
      activeMemoryEpoch = stored;
    } else if (activeMemoryEpoch === null && stored !== null) {
      activeMemoryEpoch = stored;
    }
  } catch {
    // ignore storage access errors
  }
}

function ensureStorageEpoch(): void {
  if (!hasLocalStorage()) return;
  try {
    let stored = localStorage.getItem(EPOCH_KEY);
    if (!stored) {
      stored = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      localStorage.setItem(EPOCH_KEY, stored);
    }
    activeMemoryEpoch = stored;
  } catch {
    // ignore
  }
}

function readIndex(): CacheIndexEntry[] {
  if (!hasLocalStorage()) return [];
  try {
    const raw = localStorage.getItem(INDEX_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as CacheIndexEntry[]) : [];
  } catch {
    return [];
  }
}

function writeIndex(entries: CacheIndexEntry[]): void {
  if (!hasLocalStorage()) return;
  try {
    localStorage.setItem(INDEX_KEY, JSON.stringify(entries));
  } catch {
    // ignore
  }
}

function evictToFit(entries: CacheIndexEntry[], incomingBytes: number): CacheIndexEntry[] {
  const sorted = [...entries].sort((a, b) => a.ts - b.ts);
  let totalBytes = sorted.reduce((sum, item) => sum + item.bytes, 0);

  while (
    sorted.length > 0 &&
    (totalBytes + incomingBytes > MAX_STORAGE_BYTES || sorted.length >= MAX_INDEX_ENTRIES)
  ) {
    const oldest = sorted.shift()!;
    totalBytes -= oldest.bytes;
    try {
      localStorage.removeItem(CACHE_PREFIX + oldest.key);
    } catch {
      // ignore
    }
  }
  return sorted;
}

function evictOldestFraction(fraction = 0.3): void {
  if (!hasLocalStorage()) return;
  const entries = readIndex().sort((a, b) => a.ts - b.ts);
  if (entries.length === 0) return;
  const dropCount = Math.max(1, Math.ceil(entries.length * fraction));
  const dropped = entries.splice(0, dropCount);
  for (const item of dropped) {
    try {
      localStorage.removeItem(CACHE_PREFIX + item.key);
    } catch {
      // ignore
    }
  }
  writeIndex(entries);
}

export function normalizeCacheScope(rawSubUrl?: string): string {
  const clean = (rawSubUrl || '').trim();
  if (!clean) return 'default';
  // Compact deterministic hash to keep localStorage keys short
  let hash = 2166136261;
  for (let i = 0; i < clean.length; i += 1) {
    hash ^= clean.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

export function readPageCache<T>(
  key: string,
  options: { freshTtlMs: number; maxStaleMs: number }
): CacheReadResult<T> | null {
  syncMemoryEpochWithStorage();
  const now = Date.now();

  const mem = memoryStore.get(key) as StoredEnvelope<T> | undefined;
  if (mem && mem.v === 1 && typeof mem.updatedAt === 'number') {
    const age = now - mem.updatedAt;
    if (age <= options.maxStaleMs) {
      return {
        data: mem.data,
        updatedAt: mem.updatedAt,
        isFresh: age < options.freshTtlMs,
      };
    }
    memoryStore.delete(key);
  }

  if (!hasLocalStorage()) return null;
  try {
    const raw = localStorage.getItem(CACHE_PREFIX + key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredEnvelope<T>;
    if (!parsed || parsed.v !== 1 || typeof parsed.updatedAt !== 'number') {
      localStorage.removeItem(CACHE_PREFIX + key);
      return null;
    }
    const age = now - parsed.updatedAt;
    if (age > options.maxStaleMs) {
      localStorage.removeItem(CACHE_PREFIX + key);
      return null;
    }
    memoryStore.set(key, parsed as StoredEnvelope<unknown>);
    return {
      data: parsed.data,
      updatedAt: parsed.updatedAt,
      isFresh: age < options.freshTtlMs,
    };
  } catch {
    return null;
  }
}

export function writePageCache<T>(
  key: string,
  data: T,
  options: { maxEntryBytes?: number } = {}
): void {
  syncMemoryEpochWithStorage();
  const now = Date.now();
  const envelope: StoredEnvelope<T> = { v: 1, updatedAt: now, data };
  memoryStore.set(key, envelope as StoredEnvelope<unknown>);

  if (!hasLocalStorage()) return;
  let serialized = '';
  try {
    serialized = JSON.stringify(envelope);
  } catch {
    return;
  }

  const maxBytes = options.maxEntryBytes ?? DEFAULT_MAX_ENTRY_BYTES;
  const byteSize = serialized.length * 2; // UTF-16 storage cost estimate
  if (byteSize > maxBytes) {
    // Still kept in L1 memoryStore for instant in-session switches without bloating localStorage
    return;
  }

  ensureStorageEpoch();
  const storageKey = CACHE_PREFIX + key;
  let index = readIndex().filter((item) => item.key !== key);
  index = evictToFit(index, byteSize);

  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      localStorage.setItem(storageKey, serialized);
      index.push({ key, bytes: byteSize, ts: now });
      writeIndex(index);
      return;
    } catch {
      evictOldestFraction(0.35);
      index = readIndex().filter((item) => item.key !== key);
    }
  }
}

export function removePageCache(key: string): void {
  memoryStore.delete(key);
  if (!hasLocalStorage()) return;
  try {
    localStorage.removeItem(CACHE_PREFIX + key);
    const next = readIndex().filter((item) => item.key !== key);
    writeIndex(next);
  } catch {
    // ignore
  }
}

export function clearAllPageCaches(): void {
  memoryStore.clear();
  scrollStore.clear();
  if (!hasLocalStorage()) return;
  try {
    const keysToDelete: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const k = localStorage.key(i);
      if (k && k.startsWith(CACHE_PREFIX)) {
        keysToDelete.push(k);
      }
    }
    for (const k of keysToDelete) {
      localStorage.removeItem(k);
    }
  } catch {
    // ignore
  }
  activeMemoryEpoch = null;
}

export function getPageCacheStats(): { entries: number; bytes: number } {
  syncMemoryEpochWithStorage();
  if (!hasLocalStorage()) {
    return { entries: memoryStore.size, bytes: 0 };
  }
  const index = readIndex();
  return {
    entries: index.length,
    bytes: index.reduce((sum, item) => sum + (item.bytes || 0), 0),
  };
}

// --- Domain-specific SWR Cache Helpers ---

function siteHomeKey(subUrl: string | undefined, siteKey: string): string {
  return `home::${normalizeCacheScope(subUrl)}::${siteKey}`;
}

function siteCategoryKey(subUrl: string | undefined, siteKey: string, catId: string): string {
  return `cat::${normalizeCacheScope(subUrl)}::${siteKey}::${catId}`;
}

export function readSiteHomeCache(
  subUrl: string | undefined,
  siteKey: string
): CacheReadResult<SiteHomeCachePayload> | null {
  if (!siteKey) return null;
  return readPageCache<SiteHomeCachePayload>(siteHomeKey(subUrl, siteKey), {
    freshTtlMs: PAGE_CACHE_TTL.SITE_HOME_FRESH_MS,
    maxStaleMs: PAGE_CACHE_TTL.SITE_HOME_STALE_MS,
  });
}

export function writeSiteHomeCache(
  subUrl: string | undefined,
  siteKey: string,
  payload: SiteHomeCachePayload
): void {
  if (!siteKey) return;
  if (payload.categories.length === 0 && payload.recommend.length === 0) return;
  writePageCache<SiteHomeCachePayload>(siteHomeKey(subUrl, siteKey), {
    categories: payload.categories.slice(0, 80),
    recommend: payload.recommend.slice(0, 80),
    activeCategoryId: payload.activeCategoryId || '__recommend__',
  });
}

export function readSiteCategoryCache(
  subUrl: string | undefined,
  siteKey: string,
  catId: string
): CacheReadResult<SiteCategoryCachePayload> | null {
  if (!siteKey || !catId) return null;
  return readPageCache<SiteCategoryCachePayload>(siteCategoryKey(subUrl, siteKey, catId), {
    freshTtlMs: PAGE_CACHE_TTL.SITE_CAT_FRESH_MS,
    maxStaleMs: PAGE_CACHE_TTL.SITE_CAT_STALE_MS,
  });
}

export function writeSiteCategoryCache(
  subUrl: string | undefined,
  siteKey: string,
  catId: string,
  payload: SiteCategoryCachePayload
): void {
  if (!siteKey || !catId || payload.list.length === 0) return;
  writePageCache<SiteCategoryCachePayload>(siteCategoryKey(subUrl, siteKey, catId), {
    list: payload.list.slice(0, 120),
    page: payload.page,
    pageCount: payload.pageCount,
  });
}

function detailCacheKey(siteKey: string, vodId: string): string {
  return `detail::${siteKey}::${vodId}`;
}

function detailNormIndexKey(normTitle: string): string {
  return `detail_norm::${normTitle}`;
}

export function readVodDetailCache(
  siteKey: string,
  vodId: string
): CacheReadResult<VodDetail> | null {
  if (!siteKey || !vodId) return null;
  return readPageCache<VodDetail>(detailCacheKey(siteKey, vodId), {
    freshTtlMs: PAGE_CACHE_TTL.DETAIL_FRESH_MS,
    maxStaleMs: PAGE_CACHE_TTL.DETAIL_STALE_MS,
  });
}

export function readVodDetailCacheByTitle(title: string): CacheReadResult<VodDetail> | null {
  const norm = normalizeMediaTitle(title);
  if (!norm) return null;
  const pointer = readPageCache<string>(detailNormIndexKey(norm), {
    freshTtlMs: PAGE_CACHE_TTL.DETAIL_FRESH_MS,
    maxStaleMs: PAGE_CACHE_TTL.DETAIL_STALE_MS,
  });
  const target = pointer?.data || '';
  const sep = target.indexOf('::');
  if (sep <= 0) return null;
  const siteKey = target.slice(0, sep);
  const vodId = target.slice(sep + 2);
  return readVodDetailCache(siteKey, vodId);
}

export function writeVodDetailCache(siteKey: string, vodId: string, detail: VodDetail): void {
  if (!siteKey || !vodId) return;
  if (!detail.vod_name && detail.playLines.length === 0) return;
  writePageCache<VodDetail>(detailCacheKey(siteKey, vodId), detail);
  const norm = normalizeMediaTitle(detail.vod_name);
  if (norm && detail.playLines.length > 0) {
    writePageCache<string>(detailNormIndexKey(norm), `${siteKey}::${vodId}`);
  }
}

function liveGroupsCacheKey(sourceUrl: string): string {
  return `live::${normalizeCacheScope(sourceUrl)}`;
}

export function readLiveGroupsCache(sourceUrl: string): CacheReadResult<LiveGroup[]> | null {
  if (!sourceUrl) return null;
  return readPageCache<LiveGroup[]>(liveGroupsCacheKey(sourceUrl), {
    freshTtlMs: PAGE_CACHE_TTL.LIVE_FRESH_MS,
    maxStaleMs: PAGE_CACHE_TTL.LIVE_STALE_MS,
  });
}

export function writeLiveGroupsCache(sourceUrl: string, groups: LiveGroup[]): void {
  if (!sourceUrl || groups.length === 0) return;
  writePageCache<LiveGroup[]>(liveGroupsCacheKey(sourceUrl), groups, {
    maxEntryBytes: LIVE_MAX_ENTRY_BYTES,
  });
}

function searchCacheKey(subUrl: string | undefined, canUseNetdisk: boolean, query: string): string {
  const norm = query.trim().toLowerCase();
  return `search::${normalizeCacheScope(subUrl)}::${canUseNetdisk ? 'nd' : 'web'}::${norm}`;
}

export function readSearchCache(
  subUrl: string | undefined,
  canUseNetdisk: boolean,
  query: string
): CacheReadResult<SearchCachePayload> | null {
  const clean = query.trim();
  if (!clean) return null;
  return readPageCache<SearchCachePayload>(searchCacheKey(subUrl, canUseNetdisk, clean), {
    freshTtlMs: PAGE_CACHE_TTL.SEARCH_FRESH_MS,
    maxStaleMs: PAGE_CACHE_TTL.SEARCH_STALE_MS,
  });
}

export function touchLastSearchCacheMeta(
  subUrl: string | undefined,
  canUseNetdisk: boolean,
  query: string
): void {
  const clean = query.trim();
  if (!clean || !hasLocalStorage()) return;
  try {
    const meta: LastSearchMeta = {
      scope: normalizeCacheScope(subUrl),
      canUseNetdisk,
      query: clean,
      updatedAt: Date.now(),
    };
    localStorage.setItem(LAST_SEARCH_META_KEY, JSON.stringify(meta));
  } catch {
    // ignore
  }
}

export function readLastSearchMeta(
  subUrl: string | undefined,
  canUseNetdisk: boolean
): { query: string; updatedAt: number } | null {
  if (!hasLocalStorage()) return null;
  try {
    const raw = localStorage.getItem(LAST_SEARCH_META_KEY);
    if (!raw) return null;
    const meta = JSON.parse(raw) as LastSearchMeta;
    if (
      !meta?.query ||
      meta.scope !== normalizeCacheScope(subUrl) ||
      Boolean(meta.canUseNetdisk) !== Boolean(canUseNetdisk)
    ) {
      return null;
    }
    if (typeof meta.updatedAt === 'number' && Date.now() - meta.updatedAt > PAGE_CACHE_TTL.SEARCH_STALE_MS) {
      return null;
    }
    return { query: meta.query, updatedAt: meta.updatedAt || Date.now() };
  } catch {
    return null;
  }
}

export function writeSearchCache(
  subUrl: string | undefined,
  canUseNetdisk: boolean,
  payload: SearchCachePayload
): void {
  const clean = payload.query.trim();
  if (!clean) return;
  const compact: SearchCachePayload = {
    query: clean,
    results: payload.results.slice(0, 120),
    siteFilter: payload.siteFilter || '__all__',
  };
  writePageCache<SearchCachePayload>(searchCacheKey(subUrl, canUseNetdisk, clean), compact);
  touchLastSearchCacheMeta(subUrl, canUseNetdisk, clean);
}

export function readLastSearchCache(
  subUrl: string | undefined,
  canUseNetdisk: boolean
): CacheReadResult<SearchCachePayload> | null {
  const meta = readLastSearchMeta(subUrl, canUseNetdisk);
  if (!meta) return null;
  return readSearchCache(subUrl, canUseNetdisk, meta.query);
}

export function clearLastSearchCacheMeta(): void {
  if (!hasLocalStorage()) return;
  try {
    localStorage.removeItem(LAST_SEARCH_META_KEY);
  } catch {
    // ignore
  }
}

function panCacheKey(keyword: string): string {
  return `pan::${keyword.trim().toLowerCase()}`;
}

export function readAggregatePanCache(
  keyword: string
): CacheReadResult<AggregatePanDriveGroup[]> | null {
  const clean = keyword.trim();
  if (!clean) return null;
  return readPageCache<AggregatePanDriveGroup[]>(panCacheKey(clean), {
    freshTtlMs: PAGE_CACHE_TTL.PAN_FRESH_MS,
    maxStaleMs: PAGE_CACHE_TTL.PAN_STALE_MS,
  });
}

export function writeAggregatePanCache(keyword: string, groups: AggregatePanDriveGroup[]): void {
  const clean = keyword.trim();
  if (!clean || groups.length === 0) return;
  writePageCache<AggregatePanDriveGroup[]>(panCacheKey(clean), groups);
}

function cloudDirKey(drive: 'quark' | 'baidu' | 'ali', fid: string): string {
  return `cdir::${drive}::${fid}`;
}

export function readCloudDirCache(
  drive: 'quark' | 'baidu' | 'ali',
  fid: string
): CacheReadResult<QuarkCloudFileEntry[]> | null {
  if (!fid) return null;
  return readPageCache<QuarkCloudFileEntry[]>(cloudDirKey(drive, fid), {
    freshTtlMs: PAGE_CACHE_TTL.CLOUD_DIR_FRESH_MS,
    maxStaleMs: PAGE_CACHE_TTL.CLOUD_DIR_STALE_MS,
  });
}

export function writeCloudDirCache(
  drive: 'quark' | 'baidu' | 'ali',
  fid: string,
  files: QuarkCloudFileEntry[]
): void {
  if (!fid) return;
  writePageCache<QuarkCloudFileEntry[]>(cloudDirKey(drive, fid), files.slice(0, 200));
}

function subFreshnessKey(subUrl: string): string {
  return `subts::${normalizeCacheScope(subUrl)}`;
}

export function isSubscriptionCacheFresh(subUrl: string): boolean {
  if (!subUrl) return true;
  const hit = readPageCache<number>(subFreshnessKey(subUrl), {
    freshTtlMs: PAGE_CACHE_TTL.SUBSCRIPTION_FRESH_MS,
    maxStaleMs: PAGE_CACHE_TTL.SUBSCRIPTION_FRESH_MS,
  });
  return Boolean(hit?.isFresh);
}

export function markSubscriptionCacheFresh(subUrl: string): void {
  if (!subUrl) return;
  writePageCache<number>(subFreshnessKey(subUrl), Date.now());
}

// --- In-Session Route Scroll Position Memory ---

export function saveRouteScroll(routeKey: string, scrollY: number): void {
  if (!routeKey) return;
  scrollStore.set(routeKey, Math.max(0, Math.round(scrollY)));
}

export function getRouteScroll(routeKey: string): number {
  return scrollStore.get(routeKey) ?? 0;
}
