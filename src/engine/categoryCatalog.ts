import { isAggregatePanSite } from './adapters/netdiskAdapter';
import { partitionSitesByHealth } from './siteHealth';
import type { TvBoxSite, VodCategory, VodItem } from '../types/tvbox';

export const CATEGORY_FALLBACK_RECOMMEND_ID = '__cat_recommend__';

export interface CategorySiteListResult {
  /** Healthy non-decorative sites ordered for category browsing (subscription sites first, Douban included). */
  sites: TvBoxSite[];
  /** Number of currently circuit-broken / hidden sites from the subscription. */
  hiddenDeadCount: number;
}

export function isDoubanMetaSite(site: Pick<TvBoxSite, 'key' | 'api'> | null | undefined): boolean {
  if (!site) return false;
  return site.key === '__douban_home__' || site.key === '__douban__' || /DouDou/i.test(site.api || '');
}

/**
 * Builds the ordered list of sites exposed in the dedicated "分类" (Category) hub.
 * - Drops config/notice decorative entries.
 * - Filters out currently circuit-broken sites via `partitionSitesByHealth` (falling back to all usable sites if none pass).
 * - Places real subscription VOD/category sites first, then netdisk/aggregate sites, and keeps Douban available as fallback.
 */
export function buildCategorySiteEntries(
  subscriptionSites: readonly TvBoxSite[],
  fallbackDoubanSite: TvBoxSite,
  options: { canUseNetdisk?: boolean } = {}
): CategorySiteListResult {
  const canUseNetdisk = options.canUseNetdisk !== false;
  const usable = subscriptionSites.filter(
    (s) => s.capability !== 'config' && s.capability !== 'notice'
  );

  if (usable.length === 0) {
    return {
      sites: [fallbackDoubanSite],
      hiddenDeadCount: 0,
    };
  }

  const { healthySites, cooledDownSites } = partitionSitesByHealth(usable);
  const activePool = healthySites.length > 0 ? healthySites : usable;
  const hiddenDeadCount = healthySites.length > 0 ? cooledDownSites.length : 0;

  // Partition into priority tiers while preserving subscription order inside each tier:
  // 1. Direct VOD / CSP / Bili / DRPY sites (richest category trees)
  // 2. Allowed single-portal netdisk sites (play/browse categories directly)
  // 3. Aggregate pan / client-locked netdisk sites
  // 4. Douban hot-list site(s)
  const regularVod: TvBoxSite[] = [];
  const allowedNetdisk: TvBoxSite[] = [];
  const secondaryPan: TvBoxSite[] = [];
  const doubanSites: TvBoxSite[] = [];

  for (const s of activePool) {
    if (isDoubanMetaSite(s)) {
      doubanSites.push(s);
    } else if (s.capability === 'netdisk') {
      if (canUseNetdisk && !isAggregatePanSite(s)) {
        allowedNetdisk.push(s);
      } else {
        secondaryPan.push(s);
      }
    } else {
      regularVod.push(s);
    }
  }

  const ordered = [...regularVod, ...allowedNetdisk, ...secondaryPan, ...doubanSites];
  if (doubanSites.length === 0) {
    ordered.push(fallbackDoubanSite);
  }

  return {
    sites: ordered,
    hiddenDeadCount,
  };
}

/**
 * Picks the best default site when entering the "分类" tab:
 * 1. Keep user's explicit category-tab selection if still present and usable.
 * 2. Else prefer Home's active site if it is a real non-Douban subscription site (and allowed on Web).
 * 3. Else pick the first healthy non-Douban, non-aggregate-pan content site from the subscription.
 * 4. Else fall back to Douban (9 built-in video categories so cold start is immediately browsable).
 */
export function pickDefaultCategorySite(params: {
  orderedSites: readonly TvBoxSite[];
  preferredSiteKey?: string | null;
  homeSiteKey?: string | null;
  canUseNetdisk?: boolean;
  fallbackDoubanSite: TvBoxSite;
}): TvBoxSite {
  const {
    orderedSites,
    preferredSiteKey,
    homeSiteKey,
    canUseNetdisk = true,
    fallbackDoubanSite,
  } = params;

  const isAllowed = (s: TvBoxSite) => canUseNetdisk || s.capability !== 'netdisk';

  if (preferredSiteKey) {
    const matched = orderedSites.find((s) => s.key === preferredSiteKey);
    if (matched && isAllowed(matched)) return matched;
  }

  if (homeSiteKey) {
    const homeMatch = orderedSites.find((s) => s.key === homeSiteKey);
    if (
      homeMatch &&
      !isDoubanMetaSite(homeMatch) &&
      !isAggregatePanSite(homeMatch) &&
      isAllowed(homeMatch)
    ) {
      return homeMatch;
    }
  }

  const firstRealContent = orderedSites.find(
    (s) => !isDoubanMetaSite(s) && !isAggregatePanSite(s) && isAllowed(s)
  );
  if (firstRealContent) return firstRealContent;

  const firstNonDouban = orderedSites.find((s) => !isDoubanMetaSite(s) && isAllowed(s));
  if (firstNonDouban) return firstNonDouban;

  const douban = orderedSites.find((s) => isDoubanMetaSite(s));
  return douban || orderedSites[0] || fallbackDoubanSite;
}

/**
 * Normalizes and deduplicates raw subscription categories from a site's home payload.
 * Preserves the subscription source's exact ordering and labels.
 * If a site returns no categories but has recommend items, synthesizes a single fallback entry.
 */
export function normalizeSiteCategories(
  rawCategories: readonly VodCategory[],
  hasRecommendItems: boolean
): VodCategory[] {
  const seen = new Set<string>();
  const out: VodCategory[] = [];

  for (const cat of rawCategories) {
    const typeId = String(cat.type_id ?? '').trim();
    const typeName = String(cat.type_name ?? '').trim();
    if (!typeId || !typeName) continue;
    if (seen.has(typeId)) continue;
    seen.add(typeId);
    out.push({ type_id: typeId, type_name: typeName });
  }

  if (out.length === 0 && hasRecommendItems) {
    out.push({
      type_id: CATEGORY_FALLBACK_RECOMMEND_ID,
      type_name: '全部推荐',
    });
  }

  return out;
}

/**
 * Resolves which category ID should be active when a site's categories load/refresh.
 */
export function pickInitialCategoryId(
  categories: readonly VodCategory[],
  preferredTypeId?: string | null
): string {
  if (categories.length === 0) return '';
  if (preferredTypeId && categories.some((c) => c.type_id === preferredTypeId)) {
    return preferredTypeId;
  }
  return categories[0].type_id;
}

/**
 * Appends next-page items while deduplicating by `(siteKey, vod_id)`.
 */
export function appendCategoryPageItems(
  existing: readonly VodItem[],
  incoming: readonly VodItem[]
): VodItem[] {
  if (incoming.length === 0) return [...existing];
  const seen = new Set<string>(existing.map((i) => `${i.siteKey}::${i.vod_id}`));
  const merged = [...existing];
  for (const item of incoming) {
    const key = `${item.siteKey}::${item.vod_id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(item);
  }
  return merged;
}
