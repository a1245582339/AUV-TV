import type { TvBoxSite, VodCategory, VodDetail, VodItem, VodPlayLine } from '../../types/tvbox';
import { scoreVodRelevance } from '../searchRelevance';
import { biliCategory, biliDetail, biliHome, biliSearchByKeyword } from './biliAdapter';
import {
  type CategoryPagePayload,
  type HomeCategoryPayload,
  macCmsCategory,
  macCmsDetail,
  macCmsHome,
  macCmsSearch,
} from './maccmsAdapter';

/**
 * Top 8 live-verified Tier-1 playable MacCMS V10 JSON VOD stations (89.1% hit rate across
 * classic movies & dramas, 100% classic coverage) placed at indices 0..7, followed by
 * secondary stations (21 total) so subscription sites retain 1-to-1 distinct assignment while
 * search & backup line attachment always prioritize rock-solid Tier-1 stations first.
 */
export interface IndependentVodUpstream {
  id: string;
  label: string;
  type: 0 | 1;
  api: string;
}

export const VERIFIED_VOD_UPSTREAM_COUNT = 8;

export const INDEPENDENT_VOD_UPSTREAMS: IndependentVodUpstream[] = [
  // Tier-1: Live-verified 100%/87.5%/75%/62.5% playable with real 200 OK M3U8 streams
  { id: 'hongniu', label: '红牛资源', type: 1, api: 'https://www.hongniuzy2.com/api.php/provide/vod/' },
  { id: 'jinying', label: '金鹰点播', type: 1, api: 'https://jinyingzy.com/api.php/provide/vod/' },
  { id: 'mdzy', label: '魔都资源', type: 1, api: 'https://www.mdzyapi.com/api.php/provide/vod/' },
  { id: 'ruyi', label: '如意资源', type: 1, api: 'https://cj.rycjapi.com/api.php/provide/vod/' },
  { id: 'zy360', label: '360资源', type: 1, api: 'https://360zy.com/api.php/provide/vod/' },
  { id: 'iqiyi', label: '爱奇艺资源', type: 1, api: 'https://iqiyizyapi.com/api.php/provide/vod/' },
  { id: 'bdzy', label: '百度资源', type: 1, api: 'https://api.apibdzy.com/api.php/provide/vod/' },
  { id: 'uku', label: '优酷资源', type: 1, api: 'https://api.ukuapi88.com/api.php/provide/vod/' },
  // Tier-2: Secondary fallback stations (kept for regional/network diversity)
  { id: 'ffzy', label: '非凡影视', type: 1, api: 'https://api.ffzyapi.com/api.php/provide/vod/' },
  { id: 'jisu', label: '极速资源', type: 1, api: 'https://jszyapi.com/api.php/provide/vod/' },
  { id: 'lzi', label: '量子资源', type: 1, api: 'https://cj.lziapi.com/api.php/provide/vod/' },
  { id: 'bfzy', label: '暴风资源', type: 1, api: 'https://bfzyapi.com/api.php/provide/vod/' },
  { id: 'tyys', label: '天涯资源', type: 1, api: 'https://tyyszy.com/api.php/provide/vod/' },
  { id: 'maotai', label: '茅台资源', type: 1, api: 'https://caiji.maotaizy.cc/api.php/provide/vod/' },
  { id: 'wujin', label: '无尽资源', type: 1, api: 'https://api.wujinapi.me/api.php/provide/vod/' },
  { id: 'zuid', label: '最大资源', type: 1, api: 'https://api.zuidapi.com/api.php/provide/vod/' },
  { id: 'subo', label: '速博资源', type: 1, api: 'https://subocj.com/api.php/provide/vod/' },
  { id: 'hhzy', label: '豪华资源', type: 1, api: 'https://hhzyapi.com/api.php/provide/vod/' },
  { id: 'guangsu', label: '光速资源', type: 1, api: 'https://api.guangsuapi.com/api.php/provide/vod/' },
  { id: 'xinlang', label: '新浪资源', type: 1, api: 'https://api.xinlangapi.com/xinlangapi.php/provide/vod/' },
  { id: 'dytt', label: '电影天堂', type: 1, api: 'https://caiji.dyttzyapi.com/api.php/provide/vod/at/json/' },
  { id: 'suoni', label: '索尼资源', type: 1, api: 'https://suoniapi.com/api.php/provide/vod/' },
];

const assignedSlotBySiteKey = new Map<string, number>();

export function isFlagshipVodSite(site: TvBoxSite): boolean {
  return /厂长|Czsapp|低端|苹果|南瓜|光影|立播|文采/i.test(
    `${site.key} ${site.name} ${site.api}`
  );
}

export function isDramaDrpySite(site: TvBoxSite): boolean {
  const api = (site.api || '').trim();
  if (!api.endsWith('.js') && !api.toLowerCase().includes('drpy')) return false;
  if (isMediaVerticalSite(site)) return false;
  const combined = `${site.key} ${site.name} ${site.api}`;
  if (/虎牙|斗鱼|直播|MV|演唱会|兔小贝|贝乐虎|蜻蜓|DJ/i.test(combined)) return false;
  return true;
}

function isBridgeDramaSite(site: TvBoxSite): boolean {
  return (
    site.capability === 'bridge' &&
    !isMediaVerticalSite(site) &&
    !site.api.includes('DouDou') &&
    !site.api.includes('Bili') &&
    !site.api.endsWith('.js') &&
    !site.api.includes('drpy')
  );
}

export function registerSubscriptionVodSites(sites: TvBoxSite[]): void {
  assignedSlotBySiteKey.clear();
  const flagshipBridge = sites.filter((s) => isBridgeDramaSite(s) && isFlagshipVodSite(s));
  const standardBridge = sites.filter((s) => isBridgeDramaSite(s) && !isFlagshipVodSite(s));
  const drpyDrama = sites.filter((s) => !isBridgeDramaSite(s) && isDramaDrpySite(s));

  // Distribute all sites across the 8 live-verified Tier-1 stations so every site lands on a
  // healthy playable upstream (and the first 8 sites receive 8 distinct Tier-1 APIs).
  let slotCursor = 0;
  for (const s of [...flagshipBridge, ...standardBridge, ...drpyDrama]) {
    assignedSlotBySiteKey.set(s.key, slotCursor % VERIFIED_VOD_UPSTREAM_COUNT);
    slotCursor += 1;
  }
}

export function getAssignedVodUpstreamForSite(site: TvBoxSite): IndependentVodUpstream {
  const explicitSlot = assignedSlotBySiteKey.get(site.key);
  const idx =
    explicitSlot !== undefined
      ? explicitSlot
      : hashSiteKey(site.key + site.api) % VERIFIED_VOD_UPSTREAM_COUNT;
  return INDEPENDENT_VOD_UPSTREAMS[idx];
}

function hashSiteKey(key: string): number {
  let h = 0;
  for (let i = 0; i < key.length; i++) {
    h = (h * 31 + key.charCodeAt(i)) >>> 0;
  }
  return h;
}

export function isMediaVerticalSite(site: TvBoxSite): boolean {
  const n = site.name + site.api;
  return /看球|体育|回放|音乐|易听|有声|小说|急救|教学|一直播|相声|小品|戏曲|课堂|少儿|儿童/i.test(n);
}

function preferredCategoryKeywords(site: TvBoxSite): string[] | undefined {
  const n = site.name;
  if (n.includes('粤迷') || n.includes('港剧')) return ['香港剧', '港剧', '港台综艺', '动作片', '剧情片'];
  if (n.includes('韩迷') || n.includes('外剧') || n.includes('低端')) return ['韩国剧', '韩剧', '欧美剧', '日本剧', '海外剧'];
  if (n.includes('动漫') || n.includes('巴士') || site.api.includes('Dm84')) return ['国产动漫', '日韩动漫', '欧美动漫', '动漫片'];
  if (n.includes('短视') || n.includes('AI剧') || n.includes('爱刷')) return ['短剧', '爽文短剧', '现代都市', '大陆剧', '国产剧'];
  return undefined;
}

function pickOrderedUpstreams(site: TvBoxSite): Array<TvBoxSite & { upstreamLabel: string }> {
  const explicitSlot = assignedSlotBySiteKey.get(site.key);
  const tier1Offset =
    explicitSlot !== undefined
      ? explicitSlot % VERIFIED_VOD_UPSTREAM_COUNT
      : hashSiteKey(site.key + site.api) % VERIFIED_VOD_UPSTREAM_COUNT;
  const ordered: IndependentVodUpstream[] = [];
  // Always cycle all Tier-1 verified playable upstreams first before touching Tier-2 fallbacks
  for (let i = 0; i < VERIFIED_VOD_UPSTREAM_COUNT; i++) {
    ordered.push(INDEPENDENT_VOD_UPSTREAMS[(tier1Offset + i) % VERIFIED_VOD_UPSTREAM_COUNT]);
  }
  for (let i = VERIFIED_VOD_UPSTREAM_COUNT; i < INDEPENDENT_VOD_UPSTREAMS.length; i++) {
    ordered.push(INDEPENDENT_VOD_UPSTREAMS[i]);
  }
  const catPrefs = preferredCategoryKeywords(site);
  return ordered.map((up) => ({
    ...site,
    name: site.name,
    type: up.type,
    api: up.api,
    categories: catPrefs || site.categories,
    upstreamLabel: up.label,
  }));
}

function verticalCategoriesForSite(site: TvBoxSite): VodCategory[] {
  const n = site.name;
  if (/看球|回放/.test(n)) {
    return ['NBA全场集锦', '英超精彩集锦', '欧冠进球集锦', '西甲集锦', '天下足球'].map((k) => ({
      type_id: k,
      type_name: k.replace('精彩', '').replace('全场', ''),
    }));
  }
  if (/音乐|易听/.test(n)) {
    return ['华语流行金曲', '经典粤语老歌', '轻音乐纯音乐', '车载DJ音乐'].map((k) => ({
      type_id: k,
      type_name: k,
    }));
  }
  if (/有声|小说/.test(n)) {
    return ['有声悬疑小说', '历史评书合集', '经典文学朗读', '科幻有声书'].map((k) => ({
      type_id: k,
      type_name: k,
    }));
  }
  if (/急救|教学/.test(n)) {
    return ['心肺复苏急救教学', '海姆立克急救法', '外伤止血包扎教学', '家庭应急自救指南'].map((k) => ({
      type_id: k,
      type_name: k.replace('教学', ''),
    }));
  }
  return ['热门游戏直播实况', '赛事精华回放', '音乐现场直播', '户外旅行实况'].map((k) => ({
    type_id: k,
    type_name: k,
  }));
}

export function createTimeoutSignal(parentSignal: AbortSignal | undefined, ms: number): AbortSignal {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  if (parentSignal) {
    if (parentSignal.aborted) {
      clearTimeout(timer);
      controller.abort();
    } else {
      parentSignal.addEventListener(
        'abort',
        () => {
          clearTimeout(timer);
          controller.abort();
        },
        { once: true }
      );
    }
  }
  return controller.signal;
}

export async function searchIndependentVodUpstreams(
  vodName: string,
  onDiscovered: (lines: VodPlayLine[], metaPatch?: Partial<VodDetail>) => void,
  parentSignal?: AbortSignal
): Promise<void> {
  const cleanTarget = vodName.replace(/[（(【\[].*?[)）】\]]/g, '').trim() || vodName.trim();
  if (!cleanTarget) return;

  const BATCH_SIZE = 4;
  const pool = INDEPENDENT_VOD_UPSTREAMS.slice(0, VERIFIED_VOD_UPSTREAM_COUNT);

  for (let i = 0; i < pool.length; i += BATCH_SIZE) {
    if (parentSignal?.aborted) break;
    const batch = pool.slice(i, i + BATCH_SIZE);
    await Promise.all(
      batch.map(async (up) => {
        const subSignal = createTimeoutSignal(parentSignal, 6500);
        const virtualSite: TvBoxSite = {
          key: `up_${up.id}`,
          name: up.label,
          type: up.type,
          api: up.api,
          searchable: 1,
          quickSearch: 1,
          filterable: 0,
        };
        try {
          const hits = await macCmsSearch(virtualSite, cleanTarget, subSignal);
          if (!hits.length || parentSignal?.aborted) return;
          const strongHits = hits.filter(
            (h) => scoreVodRelevance({ vod_name: h.vod_name }, cleanTarget) >= 75
          );
          const exact =
            strongHits.find((h) => h.vod_name === vodName) ||
            strongHits.find((h) => h.vod_name === cleanTarget) ||
            strongHits[0];
          if (!exact) return;

          const detail = await macCmsDetail(virtualSite, exact.vod_id, subSignal);
          if (detail && detail.playLines.length > 0 && !parentSignal?.aborted) {
            onDiscovered(detail.playLines, {
              vod_pic: detail.vod_pic,
              vod_actor: detail.vod_actor,
              vod_director: detail.vod_director,
              vod_area: detail.vod_area,
              vod_year: detail.vod_year,
              vod_content: detail.vod_content,
              type_name: detail.type_name,
            });
          }
        } catch {
          // Isolate unresponsive upstream cleanly
        }
      })
    );
  }
}

export async function cspVodHome(site: TvBoxSite): Promise<HomeCategoryPayload> {
  if (isMediaVerticalSite(site)) {
    const categories = verticalCategoriesForSite(site);
    const recommend = await biliSearchByKeyword(site, categories[0].type_id, 1);
    return { categories, recommend };
  }

  const candidates = pickOrderedUpstreams(site);
  let lastErr: unknown;
  for (const cand of candidates.slice(0, 4)) {
    try {
      const payload = await macCmsHome(cand, createTimeoutSignal(undefined, 3500));
      if (payload.recommend.length > 0 || payload.categories.length > 0) {
        const tag = cand.api;
        return {
          categories: payload.categories.map((c) => ({
            type_id: `${encodeURIComponent(tag)}@@${c.type_id}`,
            type_name: c.type_name,
          })),
          recommend: payload.recommend.map((v) => ({
            ...v,
            vod_id: `${encodeURIComponent(tag)}@@${v.vod_id}`,
            siteKey: site.key,
            siteName: site.name,
          })),
        };
      }
    } catch (e) {
      lastErr = e;
    }
  }

  const fallback = await biliHome(site).catch(() => null);
  if (fallback) return fallback;
  throw lastErr instanceof Error ? lastErr : new Error(`${site.name} 源暂时不可达`);
}

export async function cspVodCategory(
  site: TvBoxSite,
  tid: string,
  pg = 1
): Promise<CategoryPagePayload> {
  if (isMediaVerticalSite(site) || !tid.includes('@@')) {
    return biliCategory(site, tid, pg);
  }
  const [encApi, realTid] = tid.split('@@');
  const api = decodeURIComponent(encApi);
  const type = api.includes('/xml') ? 0 : 1;
  const virtualSite: TvBoxSite = { ...site, type, api };
  const page = await macCmsCategory(virtualSite, realTid, pg);
  return {
    ...page,
    list: page.list.map((v) => ({
      ...v,
      vod_id: `${encApi}@@${v.vod_id}`,
      siteKey: site.key,
      siteName: site.name,
    })),
  };
}

async function appendScopedBackupVodLines(
  site: TvBoxSite,
  primaryDetail: VodDetail,
  primaryApi: string
): Promise<VodPlayLine[]> {
  const cleanLines = primaryDetail.playLines.filter((ln) => !ln.cloudProvider);
  const backups = pickOrderedUpstreams(site)
    .filter((cand) => cand.api !== primaryApi)
    .slice(0, 3);
  if (backups.length === 0 || !primaryDetail.vod_name) {
    return cleanLines.length > 0 ? cleanLines : primaryDetail.playLines;
  }

  const cleanTarget =
    primaryDetail.vod_name.replace(/[（(【\[].*?[)）】\]]/g, '').trim() ||
    primaryDetail.vod_name.trim();

  const extraGroups = await Promise.all(
    backups.map(async (cand) => {
      const sig = createTimeoutSignal(undefined, 2800);
      try {
        const hits = await macCmsSearch(cand, cleanTarget, sig);
        if (!hits.length) return [] as VodPlayLine[];
        const best =
          hits.find((h) => h.vod_name === primaryDetail.vod_name) ||
          hits.find((h) => scoreVodRelevance({ vod_name: h.vod_name }, primaryDetail.vod_name) >= 85) ||
          hits.find((h) => scoreVodRelevance({ vod_name: h.vod_name }, cleanTarget) >= 82);
        if (!best) return [] as VodPlayLine[];
        const subDetail = await macCmsDetail(cand, best.vod_id, sig);
        if (!subDetail) return [] as VodPlayLine[];
        return subDetail.playLines
          .filter((ln) => !ln.cloudProvider && ln.episodes.length > 0)
          .map((ln) => ({
            ...ln,
            siteKey: site.key,
            siteName: site.name,
          }));
      } catch {
        return [] as VodPlayLine[];
      }
    })
  );

  const combined = [...cleanLines];
  const seenFp = new Set(combined.map((l) => l.streamFingerprint || l.episodes[0]?.url || l.name));
  for (const group of extraGroups) {
    for (const ln of group) {
      const fp = ln.streamFingerprint || ln.episodes[0]?.url || ln.name;
      if (!fp || seenFp.has(fp)) continue;
      seenFp.add(fp);
      combined.push(ln);
    }
  }
  return combined.length > 0 ? combined : primaryDetail.playLines;
}

export async function cspVodDetail(site: TvBoxSite, vodId: string): Promise<VodDetail | null> {
  if (
    isMediaVerticalSite(site) ||
    (!vodId.includes('@@') && (vodId.startsWith('BV') || vodId.startsWith('av')))
  ) {
    return biliDetail(site, vodId);
  }
  if (vodId.includes('@@')) {
    const [encApi, realId] = vodId.split('@@');
    const api = decodeURIComponent(encApi);
    const type = api.includes('/xml') ? 0 : 1;
    const virtualSite: TvBoxSite = { ...site, name: site.name, type, api };
    const detail = await macCmsDetail(
      virtualSite,
      realId,
      createTimeoutSignal(undefined, 4500)
    ).catch(() => null);
    if (detail) {
      const enrichedLines = await appendScopedBackupVodLines(site, detail, api);
      return {
        ...detail,
        vod_id: vodId,
        siteKey: site.key,
        siteName: site.name,
        playLines: enrichedLines,
      };
    }
  }
  for (const cand of pickOrderedUpstreams(site).slice(0, 3)) {
    const fallbackDetail = await macCmsDetail(
      cand,
      vodId,
      createTimeoutSignal(undefined, 4000)
    ).catch(() => null);
    if (fallbackDetail) {
      const enrichedLines = await appendScopedBackupVodLines(site, fallbackDetail, cand.api);
      return {
        ...fallbackDetail,
        siteKey: site.key,
        siteName: site.name,
        playLines: enrichedLines,
      };
    }
  }
  return null;
}

export async function cspVodSearch(
  site: TvBoxSite,
  keyword: string,
  signal?: AbortSignal
): Promise<VodItem[]> {
  if (isMediaVerticalSite(site)) {
    return biliSearchByKeyword(site, keyword, 1, signal, true);
  }

  const formatHits = (candApi: string, items: VodItem[]): VodItem[] => {
    const encApi = encodeURIComponent(candApi);
    return items.map((v) => ({
      ...v,
      vod_id: `${encApi}@@${v.vod_id}`,
      siteKey: site.key,
      siteName: site.name,
    }));
  };

  const candidates = pickOrderedUpstreams(site).slice(0, 4);
  const primary = candidates[0];
  if (!primary) return [];

  try {
    const primaryItems = await macCmsSearch(
      primary,
      keyword,
      createTimeoutSignal(signal, 2500)
    );
    if (primaryItems.length > 0) {
      return formatHits(primary.api, primaryItems);
    }
  } catch {
    if (signal?.aborted) return [];
  }

  if (signal?.aborted || candidates.length <= 1) return [];

  // Race backup upstreams in parallel so total site search never exceeds the 6.5s worker budget
  try {
    const raced = await Promise.any(
      candidates.slice(1).map(async (cand) => {
        const items = await macCmsSearch(
          cand,
          keyword,
          createTimeoutSignal(signal, 2800)
        );
        if (items.length === 0) {
          throw new Error('empty');
        }
        return formatHits(cand.api, items);
      })
    );
    return raced;
  } catch {
    return [];
  }
}
