import {
  isWebNetdiskAllowed,
  isWebNetdiskClientOnlyError,
  makeWebNetdiskClientOnlyError,
} from '../auth/webAccess';
import { getPlayerSettings, hasCloudCredential } from '../storage/localStore';
import { buildProxiedUrl, isTauriRuntime, proxyFetch } from '../transport/proxyClient';
import {
  tryResolveDirectWebHlsManifest,
  type DirectHlsProxyProfile,
} from '../player/webHlsAccelerator';
import type {
  ExternalSubtitle,
  TvBoxSite,
  TvBoxSubscription,
  VodDetail,
  VodEpisode,
  VodItem,
  VodPlayLine,
} from '../types/tvbox';
import { corePurifyM3u8 } from '../wasm/coreBridge';
import {
  biliCategory,
  biliDetail,
  biliHome,
  biliSearchByKeyword,
  resolveBiliPlayableStream,
} from './adapters/biliAdapter';
import {
  createTimeoutSignal,
  cspVodCategory,
  cspVodDetail,
  cspVodHome,
  cspVodSearch,
  isFlagshipVodSite,
  isMediaVerticalSite,
  searchIndependentVodUpstreams,
} from './adapters/cspVodAdapter';
import {
  buildDoubanMetaPlaceholderDetail,
  doubanCategory,
  doubanHome,
} from './adapters/doubanAdapter';
import { drpyCategory, drpyDetail, drpyHome, drpySearch } from './adapters/drpySandbox';
import {
  type CategoryPagePayload,
  computeStreamFingerprint,
  extractStreamHostname,
  type HomeCategoryPayload,
  macCmsCategory,
  macCmsDetail,
  macCmsHome,
  macCmsSearch,
} from './adapters/maccmsAdapter';
import {
  buildMultiCloudPlayLines,
  dedupeExternalSubtitles,
  extractShareUrlProvider,
  inferCloudProviderFromHint,
  makeCloudAuthError,
  netdiskCategory,
  netdiskDetail,
  netdiskHome,
  netdiskSearch,
  resolveAliPlayPlayback,
  resolveBaiduPlayPlayback,
  resolvePan123PlayPlayback,
  resolveQuarkPlayPlayback,
  resolveUcPlayPlayback,
  rewriteHlsManifestWithProxy,
} from './adapters/netdiskAdapter';
import { CLOUD_PROVIDER_META } from './cloudQrAuth';
import {
  decodeJavaSpiderEpisodeUrl,
  extractJavaSpiderPlayUrl,
  extractSpiderHeadersFromResponse,
  javaSpiderCategory,
  javaSpiderDetail,
  javaSpiderHome,
  javaSpiderSearch,
  parseSpiderSubtitles,
  resolveJavaSpiderPlay,
} from './javaSpiderBridge';
import { filterAndRankVodItems, scoreVodRelevance } from './searchRelevance';
import {
  isDisguisedEmptyHomePayload,
  isSiteInCooldown,
  partitionSitesByHealth,
  recordSiteRequestFailure,
  recordSiteRequestSuccess,
} from './siteHealth';
import { normalizeMediaTitle } from '../utils/mediaTitle';

const BROWSER_HLS_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

type AdapterKind =
  | 'douban'
  | 'bili'
  | 'drpy'
  | 'maccms'
  | 'netdisk'
  | 'csp_vod'
  | 'config'
  | 'notice';

export function routeSiteAdapter(site: TvBoxSite): AdapterKind {
  if (site.capability === 'config') return 'config';
  if (site.capability === 'notice') return 'notice';
  const api = (site.api || '').trim();
  if (api.includes('DouDou')) return 'douban';
  if (api.includes('Bili')) return 'bili';
  if (api.endsWith('.js') || api.includes('drpy')) return 'drpy';
  if (site.type === 0 || site.type === 1 || site.type === 4) return 'maccms';
  if (site.capability === 'netdisk') return 'netdisk';
  return 'csp_vod';
}

const FAILED_STREAM_HOST_TTL_MS = 10 * 60 * 1000;
const failedStreamHosts = new Map<string, number>();

export function markStreamHostFailed(rawUrlOrHost: string, ttlMs = FAILED_STREAM_HOST_TTL_MS): void {
  const host = extractStreamHostname(rawUrlOrHost) || rawUrlOrHost.trim().toLowerCase();
  if (!host) return;
  failedStreamHosts.set(host.toLowerCase(), Date.now() + ttlMs);
}

export function isStreamHostFailed(rawUrlOrHost: string, now = Date.now()): boolean {
  const host = extractStreamHostname(rawUrlOrHost) || rawUrlOrHost.trim().toLowerCase();
  if (!host) return false;
  const until = failedStreamHosts.get(host.toLowerCase());
  if (!until) return false;
  if (now >= until) {
    failedStreamHosts.delete(host.toLowerCase());
    return false;
  }
  return true;
}

export function mergeUniquePlayLines(
  existing: VodPlayLine[],
  incoming: VodPlayLine[]
): VodPlayLine[] {
  const result = [...existing];
  const seenFingerprints = new Set<string>();

  for (const line of existing) {
    const fp =
      line.streamFingerprint ||
      computeStreamFingerprint(line.episodes[0]?.url || '') ||
      line.name;
    seenFingerprints.add(fp);
  }

  for (const line of incoming) {
    if (!line.episodes || line.episodes.length === 0) continue;
    const firstUrl = line.episodes[0].url;
    const fp = line.streamFingerprint || computeStreamFingerprint(firstUrl);
    if (!fp || seenFingerprints.has(fp)) {
      continue;
    }
    seenFingerprints.add(fp);
    result.push({
      ...line,
      upstreamHost: line.upstreamHost || extractStreamHostname(firstUrl),
      streamFingerprint: fp,
    });
  }

  // Demote lines whose stream host recently failed (403/444/502/timeout) after healthy lines
  const now = Date.now();
  return result.sort((a, b) => {
    const aFailed = !a.cloudProvider && isStreamHostFailed(a.upstreamHost || a.episodes[0]?.url || '', now);
    const bFailed = !b.cloudProvider && isStreamHostFailed(b.upstreamHost || b.episodes[0]?.url || '', now);
    if (aFailed !== bFailed) return aFailed ? 1 : -1;
    return 0;
  });
}

function shouldRecordSpiderFailure(err: unknown, externalSignal?: AbortSignal): boolean {
  if (externalSignal?.aborted) return false;
  const msg = err instanceof Error ? err.message : String(err || '');
  if (isWebNetdiskClientOnlyError(msg)) return false;
  if (/CLOUD_AUTH_REQUIRED|请先登录/i.test(msg)) return false;
  return true;
}

export async function fetchSiteHome(site: TvBoxSite): Promise<HomeCategoryPayload> {
  const kind = routeSiteAdapter(site);
  if (kind === 'config') {
    return {
      categories: [{ type_id: 'cloud', type_name: '网盘账号' }],
      recommend: [],
    };
  }
  if (kind === 'notice') {
    return {
      categories: [{ type_id: 'notice', type_name: site.name }],
      recommend: [],
    };
  }

  const startedAt = performance.now();
  try {
    let payload: HomeCategoryPayload;
    switch (kind) {
      case 'douban':
        payload = await doubanHome(site);
        break;
      case 'bili':
        payload = await biliHome(site);
        break;
      case 'drpy':
        payload = await drpyHome(site);
        break;
      case 'maccms':
        payload = await macCmsHome(site);
        break;
      case 'netdisk':
        if (!isWebNetdiskAllowed()) {
          throw makeWebNetdiskClientOnlyError();
        }
        payload = await netdiskHome(site);
        break;
      case 'csp_vod': {
        const javaHome = await javaSpiderHome(site);
        payload = javaHome || (await cspVodHome(site));
        break;
      }
    }

    if (kind !== 'douban' && kind !== 'netdisk' && isDisguisedEmptyHomePayload(payload)) {
      recordSiteRequestFailure(site.key, 'disguised_empty_home');
    } else if (kind !== 'douban') {
      recordSiteRequestSuccess(site.key, performance.now() - startedAt);
    }
    return payload;
  } catch (err) {
    if (kind !== 'douban' && shouldRecordSpiderFailure(err)) {
      recordSiteRequestFailure(site.key, err instanceof Error ? err.message : 'home_failed');
    }
    throw err;
  }
}

export async function fetchSiteCategory(
  site: TvBoxSite,
  tid: string,
  pg = 1
): Promise<CategoryPagePayload> {
  const kind = routeSiteAdapter(site);
  const startedAt = performance.now();
  try {
    let payload: CategoryPagePayload;
    switch (kind) {
      case 'douban':
        payload = await doubanCategory(site, tid, pg);
        break;
      case 'bili':
        payload = await biliCategory(site, tid, pg);
        break;
      case 'drpy':
        payload = await drpyCategory(site, tid, pg);
        break;
      case 'maccms':
        payload = await macCmsCategory(site, tid, pg);
        break;
      case 'netdisk':
        if (!isWebNetdiskAllowed()) {
          throw makeWebNetdiskClientOnlyError();
        }
        payload = await netdiskCategory(site, tid, pg);
        break;
      case 'csp_vod': {
        const javaCat = await javaSpiderCategory(site, tid, pg);
        payload = javaCat || (await cspVodCategory(site, tid, pg));
        break;
      }
      default:
        return { list: [], page: 1, pageCount: 1 };
    }
    if (kind !== 'douban') {
      recordSiteRequestSuccess(site.key, performance.now() - startedAt);
    }
    return payload;
  } catch (err) {
    if (kind !== 'douban' && shouldRecordSpiderFailure(err)) {
      recordSiteRequestFailure(site.key, err instanceof Error ? err.message : 'category_failed');
    }
    throw err;
  }
}

export async function fetchSiteDetail(
  site: TvBoxSite,
  vodId: string,
  signal?: AbortSignal
): Promise<VodDetail | null> {
  if (vodId.startsWith('msearch::')) {
    return buildDoubanMetaPlaceholderDetail(site, vodId);
  }
  const kind = routeSiteAdapter(site);
  const startedAt = performance.now();
  let detail: VodDetail | null = null;
  try {
    switch (kind) {
      case 'bili':
        detail = await biliDetail(site, vodId);
        break;
      case 'drpy':
        detail = await drpyDetail(site, vodId);
        break;
      case 'maccms':
        detail = await macCmsDetail(site, vodId);
        break;
      case 'netdisk':
        if (!isWebNetdiskAllowed()) {
          throw makeWebNetdiskClientOnlyError();
        }
        detail = await netdiskDetail(site, vodId, signal);
        break;
      case 'csp_vod': {
        const javaDetail = await javaSpiderDetail(site, vodId);
        detail = javaDetail || (await cspVodDetail(site, vodId));
        break;
      }
      default:
        detail = null;
    }

    if (kind !== 'douban' && detail && detail.playLines.length > 0) {
      recordSiteRequestSuccess(site.key, performance.now() - startedAt);
    }
  } catch (err) {
    if (kind !== 'douban' && shouldRecordSpiderFailure(err, signal)) {
      recordSiteRequestFailure(site.key, err instanceof Error ? err.message : 'detail_failed');
    }
    throw err;
  }

  if (detail) {
    detail.playLines = mergeUniquePlayLines([], detail.playLines);
  }
  return detail;
}

export async function searchSingleSite(
  site: TvBoxSite,
  keyword: string,
  signal?: AbortSignal,
  outerCancelSignal?: AbortSignal
): Promise<VodItem[]> {
  if (site.searchable === 0) return [];
  const kind = routeSiteAdapter(site);
  const startedAt = performance.now();
  let rawHits: VodItem[] = [];
  try {
    switch (kind) {
      case 'bili':
        rawHits = await biliSearchByKeyword(site, keyword, 1, signal, true);
        break;
      case 'drpy':
        rawHits = await drpySearch(site, keyword, signal);
        break;
      case 'maccms':
        rawHits = await macCmsSearch(site, keyword, signal);
        break;
      case 'netdisk':
        if (!isWebNetdiskAllowed()) {
          rawHits = [];
          break;
        }
        rawHits = await netdiskSearch(site, keyword, signal);
        break;
      case 'csp_vod': {
        const javaHits = await javaSpiderSearch(site, keyword);
        rawHits =
          javaHits && javaHits.length > 0
            ? javaHits
            : await cspVodSearch(site, keyword, signal);
        break;
      }
      default:
        rawHits = [];
    }
    if (kind !== 'douban') {
      recordSiteRequestSuccess(site.key, performance.now() - startedAt);
    }
  } catch (err) {
    if (kind !== 'douban' && shouldRecordSpiderFailure(err, outerCancelSignal ?? undefined)) {
      recordSiteRequestFailure(site.key, err instanceof Error ? err.message : 'search_failed');
    }
    throw err;
  }

  return filterAndRankVodItems(
    rawHits.map((item) => ({ item })),
    keyword
  );
}

function isNonDramaNoiseSite(site: TvBoxSite): boolean {
  if (isMediaVerticalSite(site)) return true;
  const label = `${site.key} ${site.name} ${site.api}`;
  return /虎牙|斗鱼|直播|MV|演唱会|音乐|听书|相声|小品|戏曲|少儿|儿童|小学|初中|高中|课堂|兔小贝|贝乐虎|蜻蜓|DJ|急救/i.test(
    label
  );
}

export async function aggregateSearchAcrossSites(
  sites: TvBoxSite[],
  keyword: string,
  onBatchHits: (items: VodItem[], siteKey: string) => void,
  options: {
    maxSites?: number;
    preferredSiteKey?: string;
    onlySiteKey?: string;
    signal?: AbortSignal;
    includeNetdisk?: boolean;
  } = {}
): Promise<VodItem[]> {
  const kw = keyword.trim();
  if (!kw) return [];

  const allowNetdisk = options.includeNetdisk ?? isWebNetdiskAllowed();

  const allCandidateSites = sites.filter(
    (s) =>
      s.searchable !== 0 &&
      s.capability !== 'config' &&
      s.capability !== 'notice' &&
      (allowNetdisk || s.capability !== 'netdisk') &&
      !s.api.includes('DouDou')
  );

  // Skip 24h circuit-broken dead sites automatically during aggregate search
  const { healthySites: searchableSites } = partitionSitesByHealth(allCandidateSites);

  let pool: TvBoxSite[];
  if (options.onlySiteKey) {
    const target = sites.find(
      (s) =>
        s.key === options.onlySiteKey &&
        s.capability !== 'config' &&
        s.capability !== 'notice' &&
        (allowNetdisk || s.capability !== 'netdisk')
    );
    pool = target ? [target] : [];
  } else {
    const preferred = options.preferredSiteKey
      ? searchableSites.find(
          (s) => s.key === options.preferredSiteKey && !isNonDramaNoiseSite(s)
        )
      : undefined;

    const rest = searchableSites.filter(
      (s) => s.key !== preferred?.key && !isNonDramaNoiseSite(s)
    );

    const netdiskSites = rest.filter((s) => s.capability === 'netdisk');
    const nativeCms = rest.filter((s) => s.type === 0 || s.type === 1 || s.type === 4);
    const cspDramaSites = rest
      .filter(
        (s) =>
          !netdiskSites.includes(s) &&
          !nativeCms.includes(s) &&
          !s.api.includes('Bili') &&
          !s.api.endsWith('.js') &&
          !s.api.includes('drpy')
      )
      .sort((a, b) => Number(isFlagshipVodSite(b)) - Number(isFlagshipVodSite(a)));
    const drpyDramaSites = rest.filter(
      (s) =>
        !netdiskSites.includes(s) &&
        !nativeCms.includes(s) &&
        (s.api.endsWith('.js') || s.api.includes('drpy'))
    );

    // Interleave netdisk sites and online VOD sites so both categories stream into the sidebar immediately
    const interleaved: TvBoxSite[] = [];
    if (preferred) interleaved.push(preferred);
    interleaved.push(...nativeCms);

    const maxLen = Math.max(netdiskSites.length, cspDramaSites.length);
    for (let i = 0; i < maxLen; i++) {
      if (i < cspDramaSites.length) interleaved.push(cspDramaSites[i]);
      if (i < netdiskSites.length && i < 6) interleaved.push(netdiskSites[i]);
    }
    interleaved.push(...drpyDramaSites.slice(0, 4));

    const uniquePool: TvBoxSite[] = [];
    const seenKeys = new Set<string>();
    for (const s of interleaved) {
      if (seenKeys.has(s.key)) continue;
      seenKeys.add(s.key);
      uniquePool.push(s);
    }

    pool = uniquePool.slice(0, options.maxSites || 22);
  }

  const allResults: VodItem[] = [];
  const seenResultKeys = new Set<string>();
  const CONCURRENCY = 6;
  let nextIdx = 0;

  const runWorker = async (): Promise<void> => {
    while (!options.signal?.aborted) {
      const myIdx = nextIdx;
      nextIdx += 1;
      if (myIdx >= pool.length) break;
      const site = pool[myIdx];
      const timeoutMs = site.capability === 'netdisk' ? 9500 : 6500;
      const siteSig = createTimeoutSignal(options.signal, timeoutMs);
      try {
        const hits = await searchSingleSite(site, kw, siteSig, options.signal);
        const uniqueHits = hits.filter((h) => {
          const dedupeKey = `${h.siteKey}::${h.vod_id}::${h.vod_name}`;
          if (seenResultKeys.has(dedupeKey)) return false;
          seenResultKeys.add(dedupeKey);
          return true;
        });
        if (uniqueHits.length > 0 && !options.signal?.aborted) {
          allResults.push(...uniqueHits);
          onBatchHits(uniqueHits, site.key);
        }
      } catch {
        // Isolate single slow or unreachable site without blocking other workers
      }
    }
  };

  const workerCount = Math.min(CONCURRENCY, pool.length);
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));

  return filterAndRankVodItems(
    allResults.map((item) => ({ item })),
    kw
  );
}

export async function matchCrossSourcePlayLines(
  vodName: string,
  sites: TvBoxSite[],
  onLineDiscovered: (lines: VodPlayLine[], metaPatch?: Partial<VodDetail>) => void,
  signal?: AbortSignal,
  includeNetdiskRescue = false
): Promise<void> {
  const cleanTarget = vodName.replace(/[（(【\[].*?[)）】\]]/g, '').trim() || vodName.trim();
  if (!cleanTarget) return;

  const seenNativeApis = new Set<string>();
  const rawNativeCmsSites = sites.filter((s) => {
    if (s.searchable === 0 || (s.type !== 0 && s.type !== 1 && s.type !== 4)) return false;
    if (isSiteInCooldown(s.key)) return false;
    const normApi = s.api.trim().toLowerCase().replace(/\/+$/, '');
    if (!normApi || seenNativeApis.has(normApi)) return false;
    seenNativeApis.add(normApi);
    return true;
  });
  const { healthySites: nativeCmsSites } = partitionSitesByHealth(rawNativeCmsSites);

  const nativeTasks = Promise.all(
    nativeCmsSites.slice(0, 8).map(async (site) => {
      try {
        const hits = await searchSingleSite(site, cleanTarget, signal);
        if (!hits.length || signal?.aborted) return;
        const strongHits = hits.filter(
          (h) => scoreVodRelevance({ vod_name: h.vod_name }, cleanTarget) >= 75
        );
        const exact =
          strongHits.find((h) => h.vod_name === vodName) ||
          strongHits.find((h) => h.vod_name === cleanTarget) ||
          strongHits[0];
        if (!exact) return;

        const detail = await fetchSiteDetail(site, exact.vod_id);
        if (detail && detail.playLines.length > 0 && !signal?.aborted) {
          onLineDiscovered(detail.playLines, {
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
        // Ignore single site error
      }
    })
  );

  const hasCspBridgeSites = sites.some(
    (s) =>
      s.type === 3 &&
      (s.capability === 'bridge' || s.capability === 'netdisk' || s.api.includes('DouDou'))
  );

  const independentTasks = hasCspBridgeSites
    ? searchIndependentVodUpstreams(cleanTarget, onLineDiscovered, signal)
    : Promise.resolve();

  const netdiskSite = sites.find((s) => s.capability === 'netdisk');
  const netdiskTasks =
    includeNetdiskRescue && isWebNetdiskAllowed() && netdiskSite
      ? buildMultiCloudPlayLines([], netdiskSite, cleanTarget, true)
          .then((cloudLines) => {
            if (cloudLines.length > 0 && !signal?.aborted) {
              onLineDiscovered(cloudLines);
            }
          })
          .catch(() => {})
      : Promise.resolve();

  await Promise.all([nativeTasks, independentTasks, netdiskTasks]);
}

export interface CrossSourceRelayTarget {
  detail: VodDetail;
  lineIndex: number;
  episodeIndex: number;
  resumeSec: number;
}

export function matchRelayLineIndex(
  playLines: VodPlayLine[],
  targetLineIndex?: number,
  targetLineName?: string
): number {
  if (playLines.length === 0) return 0;
  const cleanName = (targetLineName || '').trim();
  if (cleanName) {
    const exactIdx = playLines.findIndex(
      (ln) => ln.name.trim() === cleanName && ln.episodes.length > 0
    );
    if (exactIdx >= 0) return exactIdx;
  }
  if (
    typeof targetLineIndex === 'number' &&
    targetLineIndex >= 0 &&
    targetLineIndex < playLines.length &&
    playLines[targetLineIndex].episodes.length > 0
  ) {
    return targetLineIndex;
  }
  const firstNonEmpty = playLines.findIndex((ln) => ln.episodes.length > 0);
  return firstNonEmpty >= 0 ? firstNonEmpty : 0;
}

export function matchRelayEpisodeIndex(
  episodes: VodEpisode[],
  targetEpIdx: number,
  targetEpName?: string
): number {
  if (episodes.length === 0) return 0;
  if (targetEpName) {
    const cleanTarget = targetEpName.trim();
    const exact = episodes.findIndex((e) => e.name.trim() === cleanTarget);
    if (exact >= 0) return exact;
    const numMatch = cleanTarget.match(/(\d+)/);
    if (numMatch) {
      const targetNum = Number(numMatch[1]);
      const byNum = episodes.findIndex((e) => {
        const m = e.name.match(/(\d+)/);
        return m && Number(m[1]) === targetNum;
      });
      if (byNum >= 0) return byNum;
    }
  }
  return Math.max(0, Math.min(targetEpIdx, episodes.length - 1));
}

/**
 * Resolves seamless cross-source relay playback when a synced watch history item
 * comes from another device whose `siteKey + vodId` does not exist locally or is unreachable.
 * Searches the healthiest active VOD sites by normalized title, locates the matching episode,
 * and returns a ready-to-play target at `positionSec`.
 */
export async function resolveCrossSourceRelayPlayback(params: {
  title: string;
  siteKey: string;
  vodId: string;
  lineIndex?: number;
  lineName?: string;
  episodeIndex: number;
  episodeName?: string;
  positionSec: number;
  poster?: string;
  sites: TvBoxSite[];
  allowNetdisk?: boolean;
  signal?: AbortSignal;
}): Promise<CrossSourceRelayTarget | null> {
  const {
    title,
    siteKey,
    vodId,
    lineIndex,
    lineName,
    episodeIndex,
    episodeName,
    positionSec,
    poster,
    sites,
    allowNetdisk = false,
    signal,
  } = params;
  const resumeSec = Math.max(0, Math.floor(positionSec || 0));

  // 1. Always try exact origin site first if it exists locally (even if temporarily cooled down),
  //    or if it is a self-contained netdisk share ID.
  const isSelfContainedNetdiskId =
    vodId.startsWith('ndshare::') ||
    vodId.startsWith('ndmulti::') ||
    vodId.startsWith('ndhtml::');
  const exactSite =
    sites.find(
      (s) =>
        s.key === siteKey &&
        s.capability !== 'config' &&
        s.capability !== 'notice'
    ) ||
    (isSelfContainedNetdiskId
      ? ({
          key: siteKey || 'pansou',
          name: siteKey || '网盘资源',
          type: 3,
          api: 'csp_PanSou',
          capability: 'netdisk',
        } as TvBoxSite)
      : undefined);
  if (exactSite && vodId) {
    try {
      const directDetail = await fetchSiteDetail(
        exactSite,
        vodId,
        createTimeoutSignal(signal, 5500)
      );
      if (directDetail && directDetail.playLines.length > 0) {
        const matchedLineIdx = matchRelayLineIndex(
          directDetail.playLines,
          lineIndex,
          lineName
        );
        const chosenLine = directDetail.playLines[matchedLineIdx];
        if (chosenLine && chosenLine.episodes.length > 0) {
          return {
            detail: {
              ...directDetail,
              vod_pic: directDetail.vod_pic || poster || '',
              siteKey: exactSite.key,
              siteName: exactSite.name,
            },
            lineIndex: matchedLineIdx,
            episodeIndex: matchRelayEpisodeIndex(
              chosenLine.episodes,
              episodeIndex,
              episodeName
            ),
            resumeSec,
          };
        }
      }
    } catch {
      // Fall through to cross-source relay search
    }
  }

  // 2. Cross-source relay: race top 6 healthy VOD sites concurrently by normalized title
  //    with a hard 7.5s overall budget so Continue Watching can never hang indefinitely.
  const normTarget = normalizeMediaTitle(title);
  const cleanSearchKw =
    title
      .replace(/^(?:【[^】]*】|\[[^\]]*\]|（[^）]*）|\([^)]*\))\s*/g, '')
      .replace(/\s*[（(]\d{4}[)）]\s*$/, '')
      .trim() || title.trim();
  if (!cleanSearchKw) return null;

  const onlineCandidates = partitionSitesByHealth(
    sites.filter(
      (s) =>
        s.key !== exactSite?.key &&
        s.searchable !== 0 &&
        s.capability !== 'config' &&
        s.capability !== 'notice' &&
        s.capability !== 'netdisk' &&
        !s.api.includes('DouDou') &&
        !isNonDramaNoiseSite(s)
    )
  ).healthySites;
  const netdiskCandidates = allowNetdisk
    ? partitionSitesByHealth(
        sites.filter(
          (s) =>
            s.key !== exactSite?.key &&
            s.searchable !== 0 &&
            s.capability === 'netdisk' &&
            !s.api.includes('DouDou') &&
            !isNonDramaNoiseSite(s)
        )
      ).healthySites
    : [];
  const candidates = [...onlineCandidates, ...netdiskCandidates].slice(0, allowNetdisk ? 8 : 6);

  if (candidates.length === 0) return null;

  return new Promise<CrossSourceRelayTarget | null>((resolve) => {
    let settled = false;
    let remaining = candidates.length;
    const budgetController = new AbortController();
    const onParentAbort = () => {
      budgetController.abort();
      finishOnce(null);
    };
    signal?.addEventListener('abort', onParentAbort, { once: true });

    const budgetTimer = setTimeout(() => {
      budgetController.abort();
      finishOnce(null);
    }, 7500);

    const finishOnce = (val: CrossSourceRelayTarget | null) => {
      if (settled) return;
      if (val) {
        settled = true;
        clearTimeout(budgetTimer);
        signal?.removeEventListener('abort', onParentAbort);
        budgetController.abort();
        resolve(val);
        return;
      }
      remaining -= 1;
      if (remaining <= 0 || budgetController.signal.aborted) {
        settled = true;
        clearTimeout(budgetTimer);
        signal?.removeEventListener('abort', onParentAbort);
        resolve(null);
      }
    };

    for (const site of candidates) {
      void (async () => {
        try {
          const siteSig = createTimeoutSignal(budgetController.signal, 4000);
          const hits = await searchSingleSite(site, cleanSearchKw, siteSig, budgetController.signal);
          if (settled || budgetController.signal.aborted || hits.length === 0) {
            finishOnce(null);
            return;
          }
          const matched =
            hits.find((h) => normTarget && normalizeMediaTitle(h.vod_name) === normTarget) ||
            hits.find((h) => scoreVodRelevance({ vod_name: h.vod_name }, cleanSearchKw) >= 82);
          if (!matched) {
            finishOnce(null);
            return;
          }
          const detail = await fetchSiteDetail(
            site,
            matched.vod_id,
            createTimeoutSignal(budgetController.signal, 4000)
          );
          if (settled || !detail || detail.playLines.length === 0) {
            finishOnce(null);
            return;
          }
          const bestLineIdx = detail.playLines.findIndex(
            (ln) => !ln.cloudProvider && ln.episodes.length > 0
          );
          const lineIdx = bestLineIdx >= 0 ? bestLineIdx : 0;
          const line = detail.playLines[lineIdx];
          if (!line || line.episodes.length === 0) {
            finishOnce(null);
            return;
          }
          const epIdx = matchRelayEpisodeIndex(line.episodes, episodeIndex, episodeName);
          finishOnce({
            detail: {
              ...detail,
              vod_id: matched.vod_id,
              vod_pic: detail.vod_pic || matched.vod_pic || poster || '',
              siteKey: site.key,
              siteName: site.name,
            },
            lineIndex: lineIdx,
            episodeIndex: epIdx,
            resumeSec,
          });
        } catch {
          finishOnce(null);
        }
      })();
    }
  });
}

export function pickBestHlsVariantUrl(manifestText: string, baseUrl: string): string | null {
  if (!manifestText.includes('#EXT-X-STREAM-INF')) return null;
  // Preserve master playlists declaring alternate AUDIO or SUBTITLES renditions so
  // hls.js / libmpv / ExoPlayer can expose multi-audio and HLS subtitle track switching.
  if (/#EXT-X-MEDIA:[^\r\n]*TYPE=(?:AUDIO|SUBTITLES)\b/i.test(manifestText)) {
    return null;
  }
  const lines = manifestText.split(/\r?\n/).map((l) => l.trim());
  let bestH264Uri: string | null = null;
  let bestH264Score = -1;
  let bestAnyUri: string | null = null;
  let bestAnyScore = -1;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.startsWith('#EXT-X-STREAM-INF')) continue;
    let score = 0;
    const bw = line.match(/BANDWIDTH=(\d+)/i);
    if (bw) score += Number(bw[1]);
    const res = line.match(/RESOLUTION=(\d+)x(\d+)/i);
    if (res) score += Number(res[1]) * Number(res[2]);

    const codecsMatch = line.match(/CODECS="([^"]+)"/i);
    const codecs = codecsMatch?.[1] || '';
    const isHevcOnly =
      /\b(?:hev1|hvc1|hevc|dvh1|dvhe)\b/i.test(codecs) && !/\bavc1\b/i.test(codecs);

    for (let j = i + 1; j < lines.length; j++) {
      const next = lines[j];
      if (!next) continue;
      if (next.startsWith('#')) continue;
      try {
        const resolved = new URL(next, baseUrl).toString();
        if (score >= bestAnyScore) {
          bestAnyScore = score;
          bestAnyUri = resolved;
        }
        if (!isHevcOnly && score >= bestH264Score) {
          bestH264Score = score;
          bestH264Uri = resolved;
        }
      } catch {
        // Ignore malformed URI
      }
      break;
    }
  }
  return bestH264Uri || bestAnyUri;
}

function extractEmbeddedStreamUrlFromHtml(bodyText: string, baseUrl: string): string | null {
  if (!bodyText || bodyText.includes('#EXTM3U')) return null;
  const unescaped = bodyText.replace(/\\\//g, '/');

  const absMatch = unescaped.match(
    /https?:\/\/[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]+\.(?:m3u8|mp4)(?:\?[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]*)?/i
  );
  if (absMatch?.[0]) {
    return absMatch[0];
  }

  const varMatch = unescaped.match(
    /(?:var\s+(?:main|url|vid|playurl)|"url"|'url')\s*[:=]\s*["']([^"']+\.(?:m3u8|mp4)[^"']*)["']/i
  );
  if (varMatch?.[1]) {
    try {
      return new URL(varMatch[1].trim(), baseUrl).toString();
    } catch {
      return null;
    }
  }
  return null;
}

interface HlsHeaderProfile {
  ua: string;
  origin?: string;
  referer?: string;
  cookie?: string;
  extraHeaders?: Record<string, string>;
}

function buildHeaderProfileFromRecord(headers: Record<string, string>): HlsHeaderProfile | null {
  const entries = Object.entries(headers);
  if (entries.length === 0) return null;
  let ua = BROWSER_HLS_UA;
  let referer: string | undefined;
  let origin: string | undefined;
  let cookie: string | undefined;
  const extraHeaders: Record<string, string> = {};
  for (const [k, v] of entries) {
    const low = k.toLowerCase();
    if (low === 'user-agent') ua = v;
    else if (low === 'referer') referer = v;
    else if (low === 'origin') origin = v;
    else if (low === 'cookie') cookie = v;
    else extraHeaders[k] = v;
  }
  return {
    ua,
    referer,
    origin,
    cookie,
    extraHeaders: Object.keys(extraHeaders).length > 0 ? extraHeaders : undefined,
  };
}

function buildHlsHeaderProfiles(
  targetUrl: string,
  preferredProfile?: HlsHeaderProfile | null
): HlsHeaderProfile[] {
  let targetOrigin = '';
  try {
    const parsed = new URL(targetUrl);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      targetOrigin = parsed.origin;
    }
  } catch {
    targetOrigin = '';
  }

  const profiles: HlsHeaderProfile[] = [];
  if (preferredProfile) {
    profiles.push(preferredProfile);
  }
  profiles.push({ ua: BROWSER_HLS_UA });
  if (targetOrigin && !targetOrigin.includes('127.0.0.1') && !targetOrigin.includes('localhost')) {
    profiles.push({
      ua: BROWSER_HLS_UA,
      origin: targetOrigin,
      referer: `${targetOrigin}/`,
    });
  }
  profiles.push({ ua: 'okhttp/3.15' });
  return profiles;
}

export interface ResolvedPlaybackTarget {
  streamUrl: string;
  rawUrl: string;
  upstreamHost?: string;
  format: 'hls' | 'mp4' | 'mkv' | 'flv' | 'magnet';
  resolutionLabel?: string;
  manifestText?: string;
  removedAdSegments?: number;
  skipProxyRetry?: boolean;
  geoBlockedOnProxy?: boolean;
  directWebHls?: boolean;
  proxyProfile?: DirectHlsProxyProfile;
  subtitles?: ExternalSubtitle[];
}

function proxyExternalSubtitles(
  subs: ExternalSubtitle[],
  fallbackProfile: HlsHeaderProfile | null
): ExternalSubtitle[] {
  if (!subs.length) return [];
  const out: ExternalSubtitle[] = [];
  for (const sub of subs) {
    const cleanUrl = (sub.url || '').trim();
    if (!cleanUrl) continue;
    const isAlreadyProxied =
      cleanUrl.startsWith('/api/proxy?') ||
      cleanUrl.includes('/api/proxy?') ||
      cleanUrl.startsWith('http://127.0.0.1:') ||
      cleanUrl.startsWith('blob:') ||
      cleanUrl.startsWith('data:');
    let finalUrl = cleanUrl;
    if (!isAlreadyProxied && /^https?:\/\//i.test(cleanUrl)) {
      const subProfile = sub.headers ? buildHeaderProfileFromRecord(sub.headers) : null;
      finalUrl = buildProxiedUrl(cleanUrl, {
        ua: subProfile?.ua || fallbackProfile?.ua || BROWSER_HLS_UA,
        referer: subProfile?.referer || fallbackProfile?.referer,
        origin: subProfile?.origin || fallbackProfile?.origin,
        cookie: subProfile?.cookie || fallbackProfile?.cookie,
        isMediaStream: false,
      });
    }
    out.push({
      url: finalUrl,
      name: sub.name,
      lang: sub.lang,
      format: sub.format,
    });
  }
  return dedupeExternalSubtitles(out);
}

const GEO_BLOCKED_PLAYBACK_ERROR =
  '该线路限制当前地区 IP 访问（如开启了代理请关闭或切换直连），请切换其他线路重试';

function rewriteHlsManifestToDirectAbsolute(manifestText: string, manifestUrl: string): string {
  const resolveAbs = (rawUri: string): string => {
    const clean = rawUri.trim();
    if (!clean || clean.startsWith('data:') || clean.startsWith('blob:')) return clean;
    try {
      return new URL(clean, manifestUrl).toString();
    } catch {
      return clean;
    }
  };

  return manifestText
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith('#')) {
        return line.replace(/URI="([^"]+)"/g, (_m, uri: string) => `URI="${resolveAbs(uri)}"`);
      }
      return resolveAbs(trimmed);
    })
    .join('\n');
}

export async function resolveEpisodePlayback(
  episode: VodEpisode,
  subscription?: TvBoxSubscription | null
): Promise<ResolvedPlaybackTarget> {
  let raw = episode.url.trim();
  let preferredProfile: HlsHeaderProfile | null = episode.headers
    ? buildHeaderProfileFromRecord(episode.headers)
    : null;
  let spiderQualityLabel: string | undefined;
  const collectedRawSubtitles: ExternalSubtitle[] = [...(episode.subtitles || [])];

  if (raw.startsWith('javaspider:')) {
    const decoded = decodeJavaSpiderEpisodeUrl(raw);
    const hintedCloud =
      episode.netdiskType ||
      inferCloudProviderFromHint(decoded?.flag, decoded?.id) ||
      inferCloudProviderFromHint(episode.name, decoded?.id);

    if (hintedCloud) {
      if (!isWebNetdiskAllowed()) {
        throw makeWebNetdiskClientOnlyError();
      }
      if (!hasCloudCredential(hintedCloud)) {
        throw makeCloudAuthError(
          hintedCloud,
          `请先登录${CLOUD_PROVIDER_META[hintedCloud].brandName}`
        );
      }
    }

    const resolved = await resolveJavaSpiderPlay(raw);
    if (!resolved || !resolved.url) {
      if (hintedCloud && !hasCloudCredential(hintedCloud)) {
        throw makeCloudAuthError(
          hintedCloud,
          `请先登录${CLOUD_PROVIDER_META[hintedCloud].brandName}`
        );
      }
      throw new Error('Java 爬虫未返回有效播放地址，请切换其他线路重试');
    }
    raw = resolved.url.trim();
    spiderQualityLabel = resolved.resolutionLabel;
    const spiderProfile = buildHeaderProfileFromRecord(resolved.headers);
    if (spiderProfile) {
      preferredProfile = spiderProfile;
    }
    if (resolved.subtitles && resolved.subtitles.length > 0) {
      collectedRawSubtitles.push(...resolved.subtitles);
    }
  } else if (episode.headers?.['X-Auv-T4-Api']) {
    const t4Api = episode.headers['X-Auv-T4-Api'].trim();
    const t4Flag = episode.headers['X-Auv-Play-Flag']?.trim() || '';
    const t4Ext = episode.headers['X-Auv-T4-Ext']?.trim() || '';
    try {
      const t4Url = new URL(t4Api);
      t4Url.searchParams.set('play', raw);
      if (t4Flag) t4Url.searchParams.set('flag', t4Flag);
      if (t4Ext) t4Url.searchParams.set('extend', t4Ext);
      const t4Res = await proxyFetch(t4Url.toString(), { ua: 'okhttp/3.15', cacheTtl: 0 });
      const t4Text = (await t4Res.text()).trim();
      if (t4Text.startsWith('{')) {
        const t4Json = JSON.parse(t4Text) as Record<string, unknown>;
        const extracted = extractJavaSpiderPlayUrl(t4Json.url);
        if (extracted?.url) {
          raw = extracted.url.trim();
          spiderQualityLabel = extracted.qualityLabel;
          const t4Headers = extractSpiderHeadersFromResponse(t4Json);
          const t4Profile = buildHeaderProfileFromRecord(t4Headers);
          if (t4Profile) preferredProfile = t4Profile;
          const t4Subs = parseSpiderSubtitles(t4Json.subs, t4Json.subt);
          if (t4Subs.length > 0) collectedRawSubtitles.push(...t4Subs);
        }
      }
    } catch {
      // Fall back to direct URL if T4 play endpoint failed and raw URL is already HTTP(S)
    }
  }

  const mergeWithSpiderSubtitles = (
    cloudSubs?: ExternalSubtitle[]
  ): ExternalSubtitle[] | undefined => {
    const proxied = proxyExternalSubtitles(collectedRawSubtitles, preferredProfile);
    const merged = dedupeExternalSubtitles([...(cloudSubs || []), ...proxied]);
    return merged.length > 0 ? merged : undefined;
  };

  // Normalize direct cloud share links (e.g. from Java spiders, drpy, or MacCMS) into native netdisk protocol
  const directShareProvider = extractShareUrlProvider(raw);
  if (directShareProvider) {
    raw = `nd:${directShareProvider}:share:${encodeURIComponent(raw)}`;
  }

  const episodeHintedCloud =
    episode.netdiskType || inferCloudProviderFromHint(episode.name, raw);
  if (episodeHintedCloud && !raw.startsWith('nd:') && !raw.startsWith('quark')) {
    if (!isWebNetdiskAllowed()) {
      throw makeWebNetdiskClientOnlyError();
    }
    if (!hasCloudCredential(episodeHintedCloud)) {
      throw makeCloudAuthError(
        episodeHintedCloud,
        `请先登录${CLOUD_PROVIDER_META[episodeHintedCloud].brandName}`
      );
    }
  }

  const upstreamHost = extractStreamHostname(raw);

  if (raw.startsWith('magnet:') || raw.endsWith('.torrent')) {
    return { streamUrl: raw, rawUrl: raw, upstreamHost, format: 'magnet' };
  }

  if (raw.startsWith('bili:')) {
    const targetUrl = await resolveBiliPlayableStream(raw);
    return {
      streamUrl: targetUrl,
      rawUrl: raw,
      upstreamHost: '哔哩直连',
      format: 'mp4',
    };
  }

  if (
    raw.startsWith('nd:') ||
    raw.startsWith('quark:') ||
    raw.startsWith('quark-direct:') ||
    raw.startsWith('quark-share:')
  ) {
    if (!isWebNetdiskAllowed()) {
      throw makeWebNetdiskClientOnlyError();
    }
  }

  if (
    raw.startsWith('nd:quark:') ||
    raw.startsWith('quark:') ||
    raw.startsWith('quark-direct:') ||
    raw.startsWith('quark-share:')
  ) {
    const resolved = await resolveQuarkPlayPlayback(raw);
    return {
      streamUrl: resolved.streamUrl,
      rawUrl: resolved.rawUrl,
      upstreamHost: '夸父云盘',
      format: resolved.format,
      resolutionLabel: resolved.resolutionLabel,
      subtitles: mergeWithSpiderSubtitles(resolved.subtitles),
    };
  }

  if (raw.startsWith('nd:uc:')) {
    const resolved = await resolveUcPlayPlayback(raw);
    return {
      streamUrl: resolved.streamUrl,
      rawUrl: resolved.rawUrl,
      upstreamHost: '优汐云盘',
      format: resolved.format,
      resolutionLabel: resolved.resolutionLabel,
      subtitles: mergeWithSpiderSubtitles(resolved.subtitles),
    };
  }

  if (raw.startsWith('nd:baidu:')) {
    const resolved = await resolveBaiduPlayPlayback(raw);
    return {
      streamUrl: resolved.streamUrl,
      rawUrl: resolved.rawUrl,
      upstreamHost: '嘟嘟云盘',
      format: resolved.format,
      resolutionLabel: resolved.resolutionLabel,
      subtitles: mergeWithSpiderSubtitles(resolved.subtitles),
    };
  }

  if (raw.startsWith('nd:ali:')) {
    const resolved = await resolveAliPlayPlayback(raw);
    return {
      streamUrl: resolved.streamUrl,
      rawUrl: resolved.rawUrl,
      upstreamHost: '阿狸云盘',
      format: resolved.format,
      resolutionLabel: resolved.resolutionLabel,
      subtitles: mergeWithSpiderSubtitles(resolved.subtitles),
    };
  }

  if (raw.startsWith('nd:pan123:')) {
    const resolved = await resolvePan123PlayPlayback(raw);
    const isMkv = resolved.format === 'mkv' || episode.isMkv || /\.mkv(\?|$)/i.test(episode.name);
    return {
      streamUrl: resolved.streamUrl,
      rawUrl: resolved.rawUrl,
      upstreamHost: '123云盘',
      format: isMkv ? 'mkv' : 'mp4',
      resolutionLabel: resolved.resolutionLabel,
      subtitles: mergeWithSpiderSubtitles(resolved.subtitles),
    };
  }

  const lower = raw.toLowerCase();
  const isCloudDirectUrl =
    /(?:quark\.cn|quark\.com|uc\.cn|uczzd\.cn|baidupcs\.com|pcs\.baidu\.com|pan\.baidu\.com|alipan\.com|aliyundrive\.(?:com|net)|alicloudccp\.com|123pan\.(?:com|cn)|123(?:684|865|912|592)\.(?:com|cn)|cjjd19\.com)/i.test(
      lower
    ) ||
    /(?:quark\.cn|uc\.cn|baidu\.com|alipan\.com|aliyundrive\.com|123pan\.com)/i.test(
      preferredProfile?.referer || ''
    );
  if (/\.mkv(\?|#|$)/i.test(lower)) {
    return {
      streamUrl: buildProxiedUrl(raw, {
        ua: preferredProfile?.ua || BROWSER_HLS_UA,
        referer: preferredProfile?.referer,
        origin: preferredProfile?.origin,
        cookie: preferredProfile?.cookie,
        isMediaStream: true,
        isCloudNetdisk: isCloudDirectUrl,
      }),
      rawUrl: raw,
      upstreamHost,
      format: 'mkv',
      resolutionLabel: spiderQualityLabel,
      subtitles: mergeWithSpiderSubtitles(),
    };
  }
  if (/\.flv(\?|#|$)/i.test(lower)) {
    return {
      streamUrl: raw,
      rawUrl: raw,
      upstreamHost,
      format: 'flv',
      resolutionLabel: spiderQualityLabel,
      subtitles: mergeWithSpiderSubtitles(),
    };
  }
  if (/\.mp4(\?|#|$)/i.test(lower)) {
    return {
      streamUrl: buildProxiedUrl(raw, {
        ua: preferredProfile?.ua || BROWSER_HLS_UA,
        referer: preferredProfile?.referer,
        origin: preferredProfile?.origin,
        cookie: preferredProfile?.cookie,
        isMediaStream: true,
        isCloudNetdisk: isCloudDirectUrl,
      }),
      rawUrl: raw,
      upstreamHost,
      format: 'mp4',
      resolutionLabel: spiderQualityLabel,
      subtitles: mergeWithSpiderSubtitles(),
    };
  }
  if (isCloudDirectUrl && !/\.m3u8(\?|#|$)/i.test(lower)) {
    return {
      streamUrl: buildProxiedUrl(raw, {
        ua: preferredProfile?.ua || BROWSER_HLS_UA,
        referer: preferredProfile?.referer,
        origin: preferredProfile?.origin,
        cookie: preferredProfile?.cookie,
        isMediaStream: true,
        isCloudNetdisk: true,
      }),
      rawUrl: raw,
      upstreamHost,
      format: episode.isMkv ? 'mkv' : 'mp4',
      resolutionLabel: spiderQualityLabel,
      subtitles: mergeWithSpiderSubtitles(),
    };
  }

  const settings = getPlayerSettings();
  let currentUrl = raw;
  let currentText = '';
  let finalHost = upstreamHost;
  let winningProfile: HlsHeaderProfile = preferredProfile || { ua: BROWSER_HLS_UA };
  let sawGeoBlock403 = false;

  for (let depth = 0; depth < 5; depth++) {
    const candidateProfiles = buildHlsHeaderProfiles(
      currentUrl,
      depth === 0 ? preferredProfile : null
    );
    // Try last winning profile style first on child hops so Referer-requiring CDNs stay consistent
    if (depth > 0 && winningProfile.referer) {
      const withRefIdx = candidateProfiles.findIndex((p) => Boolean(p.referer));
      if (withRefIdx > 0) {
        const [picked] = candidateProfiles.splice(withRefIdx, 1);
        candidateProfiles.unshift(picked);
      }
    } else if (depth > 0 && winningProfile.ua.startsWith('okhttp')) {
      const okIdx = candidateProfiles.findIndex((p) => p.ua.startsWith('okhttp'));
      if (okIdx > 0) {
        const [picked] = candidateProfiles.splice(okIdx, 1);
        candidateProfiles.unshift(picked);
      }
    }

    let hopSucceeded = false;
    for (const profile of candidateProfiles) {
      const sig = createTimeoutSignal(undefined, 8000);
      const res = await proxyFetch(currentUrl, {
        ua: profile.ua,
        origin: profile.origin,
        referer: profile.referer,
        cookie: profile.cookie,
        extraHeaders: profile.extraHeaders,
        signal: sig,
      }).catch(() => null);
      if (!res) continue;
      if (!res.ok) {
        if (res.status === 403) {
          const errSnippet = await res.text().catch(() => '');
          if (/region has been denied|当前区域禁止访问|geo|country/i.test(errSnippet)) {
            sawGeoBlock403 = true;
            break;
          }
        }
        continue;
      }

      const hopFinalUrl = res.headers.get('X-Final-Url') || currentUrl;
      finalHost = extractStreamHostname(hopFinalUrl) || finalHost;
      const contentType = (res.headers.get('Content-Type') || '').toLowerCase();
      if (contentType.includes('video/mp4') || /\.mp4(\?|#|$)/i.test(hopFinalUrl)) {
        return {
          streamUrl: buildProxiedUrl(hopFinalUrl, {
            ua: profile.ua,
            origin: profile.origin,
            referer: profile.referer,
            cookie: profile.cookie,
            isMediaStream: true,
          }),
          rawUrl: raw,
          upstreamHost: finalHost,
          format: 'mp4',
          subtitles: mergeWithSpiderSubtitles(),
        };
      }

      const bodyText = await res.text().catch(() => '');
      if (bodyText.includes('#EXTM3U')) {
        winningProfile = profile;
        currentUrl = hopFinalUrl;
        currentText = bodyText;
        hopSucceeded = true;
        break;
      }

      const embeddedUrl = extractEmbeddedStreamUrlFromHtml(bodyText, hopFinalUrl);
      if (embeddedUrl && embeddedUrl !== currentUrl) {
        winningProfile = profile;
        currentUrl = embeddedUrl;
        hopSucceeded = true;
        break;
      }
    }

    if (!hopSucceeded) {
      break;
    }

    if (!currentText.includes('#EXTM3U')) {
      // `currentUrl` was updated from an HTML wrapper; fetch the unwrapped stream on the next hop
      continue;
    }

    const variantUrl = pickBestHlsVariantUrl(currentText, currentUrl);
    if (!variantUrl || variantUrl === currentUrl) {
      break;
    }
    currentUrl = variantUrl;
    currentText = '';
  }

  if (currentText.includes('#EXTM3U')) {
    const adRules = settings.adFilter ? subscription?.ads || [] : [];
    const purified = await corePurifyM3u8(currentText, currentUrl, adRules).catch(() => ({
      manifest: currentText,
      removed_segments: 0,
    }));

    // On Web browsers (non-Tauri), probe Direct-First CORS so domestic VOD CDNs stream
    // directly to the user's browser (0 CF proxy detour & 0 CF Function quota for segments),
    // automatically falling back to `/api/proxy` when CORS/mixed-content blocks direct fetch.
    const directResolved = !isTauriRuntime()
      ? await tryResolveDirectWebHlsManifest(purified.manifest, currentUrl, winningProfile)
      : null;

    if (directResolved) {
      const blobUrl =
        typeof URL.createObjectURL === 'function'
          ? URL.createObjectURL(
              new Blob([directResolved.manifestText], {
                type: 'application/vnd.apple.mpegurl',
              })
            )
          : `data:application/vnd.apple.mpegurl;charset=utf-8,${encodeURIComponent(directResolved.manifestText)}`;
      return {
        streamUrl: blobUrl,
        rawUrl: currentUrl,
        upstreamHost: finalHost,
        format: 'hls',
        manifestText: directResolved.manifestText,
        removedAdSegments: settings.adFilter ? purified.removed_segments : 0,
        directWebHls: true,
        proxyProfile: winningProfile,
        subtitles: mergeWithSpiderSubtitles(),
      };
    }

    const proxiedManifest = rewriteHlsManifestWithProxy(purified.manifest, currentUrl, {
      ua: winningProfile.ua,
      origin: winningProfile.origin,
      referer: winningProfile.referer,
      cookie: winningProfile.cookie,
      stripTs: true,
      enablePrefetchPlan: true,
    });
    const blobUrl =
      typeof URL.createObjectURL === 'function'
        ? URL.createObjectURL(
            new Blob([proxiedManifest], {
              type: 'application/vnd.apple.mpegurl',
            })
          )
        : `data:application/vnd.apple.mpegurl;charset=utf-8,${encodeURIComponent(proxiedManifest)}`;
    return {
      streamUrl: blobUrl,
      rawUrl: currentUrl,
      upstreamHost: finalHost,
      format: 'hls',
      manifestText: proxiedManifest,
      removedAdSegments: settings.adFilter ? purified.removed_segments : 0,
      directWebHls: false,
      proxyProfile: winningProfile,
      subtitles: mergeWithSpiderSubtitles(),
    };
  }

  if (!currentText.includes('#EXTM3U') && sawGeoBlock403) {
    // Upstream CDN geo-blocked Cloudflare edge proxy (HTTP 403). Try direct browser fetch
    // so mainland China users (without overseas VPN) can play directly from their own IP.
    if (typeof fetch === 'function') {
      let directUrl = currentUrl;
      let directText = '';
      let directGeoBlocked = false;
      for (let hop = 0; hop < 3; hop++) {
        try {
          const directRes = await fetch(directUrl, {
            signal: createTimeoutSignal(undefined, 7000),
          });
          if (directRes.status === 403) {
            directGeoBlocked = true;
            break;
          }
          if (!directRes.ok) break;
          const text = await directRes.text().catch(() => '');
          if (!text.includes('#EXTM3U')) break;
          const resolvedDirectUrl = directRes.url || directUrl;
          const variant = pickBestHlsVariantUrl(text, resolvedDirectUrl);
          if (variant && variant !== resolvedDirectUrl) {
            directUrl = variant;
            continue;
          }
          directUrl = resolvedDirectUrl;
          directText = text;
          break;
        } catch {
          break;
        }
      }

      if (directText.includes('#EXTM3U')) {
        const adRules = settings.adFilter ? subscription?.ads || [] : [];
        const purified = await corePurifyM3u8(directText, directUrl, adRules).catch(() => ({
          manifest: directText,
          removed_segments: 0,
        }));
        const directManifest = rewriteHlsManifestToDirectAbsolute(purified.manifest, directUrl);
        const blobUrl =
          typeof URL.createObjectURL === 'function'
            ? URL.createObjectURL(
                new Blob([directManifest], {
                  type: 'application/vnd.apple.mpegurl',
                })
              )
            : `data:application/vnd.apple.mpegurl;charset=utf-8,${encodeURIComponent(directManifest)}`;
        return {
          streamUrl: blobUrl,
          rawUrl: directUrl,
          upstreamHost: extractStreamHostname(directUrl) || finalHost,
          format: 'hls',
          manifestText: directManifest,
          removedAdSegments: settings.adFilter ? purified.removed_segments : 0,
          skipProxyRetry: true,
          geoBlockedOnProxy: true,
          directWebHls: true,
          proxyProfile: winningProfile,
          subtitles: mergeWithSpiderSubtitles(),
        };
      }

      if (directGeoBlocked) {
        markStreamHostFailed(finalHost || upstreamHost || raw);
        throw new Error(GEO_BLOCKED_PLAYBACK_ERROR);
      }
    }

    if (/\.m3u8(\?|#|$)/i.test(currentUrl)) {
      return {
        streamUrl: currentUrl,
        rawUrl: currentUrl,
        upstreamHost: finalHost,
        format: 'hls',
        skipProxyRetry: true,
        geoBlockedOnProxy: true,
        subtitles: mergeWithSpiderSubtitles(),
      };
    }

    markStreamHostFailed(finalHost || upstreamHost || raw);
    throw new Error(GEO_BLOCKED_PLAYBACK_ERROR);
  }

  markStreamHostFailed(finalHost || upstreamHost || raw);
  throw new Error('视频加载失败，请切换其他线路重试');
}
