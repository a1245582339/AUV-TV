import {
  applyDetectedFollowUpdate,
  type FollowSeriesItem,
  getFollowedSeries,
} from '../storage/followStore';
import type { TvBoxSite } from '../types/tvbox';
import { countRealEpisodesFromLines, normalizeMediaTitle } from '../utils/mediaTitle';
import { createTimeoutSignal } from './adapters/cspVodAdapter';
import { scoreVodRelevance } from './searchRelevance';
import { isSiteInCooldown, partitionSitesByHealth } from './siteHealth';
import { fetchSiteDetail, searchSingleSite } from './spiderRouter';

export interface FollowUpdateNotice {
  normKey: string;
  title: string;
  poster: string;
  previousMaxEpisode: number;
  latestEpisodeCount: number;
  latestEpisodeName: string;
  bestSiteKey: string;
  bestSiteName: string;
  bestVodId: string;
  bestLineIndex: number;
  bestEpisodeIndex: number;
}

function selectCandidateSitesForFollow(
  follow: FollowSeriesItem,
  allSites: TvBoxSite[],
  maxSites: number
): TvBoxSite[] {
  const eligible = allSites.filter(
    (s) =>
      s.searchable !== 0 &&
      s.capability !== 'config' &&
      s.capability !== 'notice' &&
      s.capability !== 'netdisk' &&
      !s.api.includes('DouDou') &&
      !isSiteInCooldown(s.key)
  );
  if (eligible.length === 0) return [];

  const picked: TvBoxSite[] = [];
  const seen = new Set<string>();

  for (const prefKey of follow.preferredSiteKeys) {
    const found = eligible.find((s) => s.key === prefKey);
    if (found && !seen.has(found.key)) {
      seen.add(found.key);
      picked.push(found);
      if (picked.length >= maxSites) return picked;
    }
  }

  const { healthySites } = partitionSitesByHealth(eligible);
  for (const site of healthySites) {
    if (seen.has(site.key)) continue;
    seen.add(site.key);
    picked.push(site);
    if (picked.length >= maxSites) break;
  }

  return picked;
}

async function checkSingleFollowedSeries(
  follow: FollowSeriesItem,
  allSites: TvBoxSite[],
  maxSitesPerItem: number,
  signal?: AbortSignal
): Promise<FollowUpdateNotice | null> {
  const candidates = selectCandidateSitesForFollow(follow, allSites, maxSitesPerItem);
  if (candidates.length === 0) return null;

  const targetNorm = follow.normKey || normalizeMediaTitle(follow.title);
  const outcomes = await Promise.all(
    candidates.map(async (site) => {
      const startedAt = performance.now();
      try {
        const searchSig = createTimeoutSignal(signal, 5500);
        const hits = await searchSingleSite(site, follow.title, searchSig, signal);
        if (!hits.length || signal?.aborted) return null;

        const exactHit =
          hits.find((h) => normalizeMediaTitle(h.vod_name) === targetNorm) ||
          hits.find(
            (h) =>
              scoreVodRelevance({ vod_name: h.vod_name }, follow.title) >= 88 &&
              normalizeMediaTitle(h.vod_name).startsWith(targetNorm)
          );
        if (!exactHit) return null;

        const detailSig = createTimeoutSignal(signal, 5500);
        const detail = await fetchSiteDetail(site, exactHit.vod_id, detailSig);
        if (!detail || detail.playLines.length === 0 || signal?.aborted) return null;

        const stats = countRealEpisodesFromLines(detail.playLines);
        if (stats.realCount <= 0) return null;

        return {
          site,
          vodId: exactHit.vod_id,
          poster: detail.vod_pic || exactHit.vod_pic || follow.poster,
          realCount: stats.realCount,
          latestEpisodeName: stats.latestEpisodeName || `第${stats.realCount}集`,
          bestLineIndex: Math.max(0, stats.bestLineIndex),
          bestEpisodeIndex: Math.max(0, stats.latestEpisodeIndex),
          elapsedMs: performance.now() - startedAt,
        };
      } catch {
        return null;
      }
    })
  );

  const valid = outcomes.filter((x): x is NonNullable<typeof x> => x !== null);
  if (valid.length === 0) return null;

  // Prefer highest genuine episode count, tie-breaking by fastest response time
  valid.sort((a, b) => b.realCount - a.realCount || a.elapsedMs - b.elapsedMs);
  const winner = valid[0];

  if (winner.realCount <= follow.knownMaxEpisode) {
    return null;
  }

  applyDetectedFollowUpdate({
    normKey: follow.normKey,
    realEpisodeCount: winner.realCount,
    latestEpisodeName: winner.latestEpisodeName,
    bestSiteKey: winner.site.key,
    bestSiteName: winner.site.name,
    bestVodId: winner.vodId,
    poster: winner.poster,
  });

  return {
    normKey: follow.normKey,
    title: follow.title,
    poster: winner.poster,
    previousMaxEpisode: follow.knownMaxEpisode,
    latestEpisodeCount: winner.realCount,
    latestEpisodeName: winner.latestEpisodeName,
    bestSiteKey: winner.site.key,
    bestSiteName: winner.site.name,
    bestVodId: winner.vodId,
    bestLineIndex: winner.bestLineIndex,
    bestEpisodeIndex: winner.bestEpisodeIndex,
  };
}

/**
 * Quietly checks followed series in the background across at most `maxSitesPerItem` (default 4)
 * preferred & top-health VOD sites, strictly ignoring trailers/bonus clips.
 */
export async function checkFollowedSeriesUpdates(
  sites: TvBoxSite[],
  options: {
    maxSitesPerItem?: number;
    maxFollowItems?: number;
    signal?: AbortSignal;
  } = {}
): Promise<FollowUpdateNotice[]> {
  const follows = getFollowedSeries().slice(0, options.maxFollowItems ?? 12);
  if (follows.length === 0 || sites.length === 0) return [];

  const maxSitesPerItem = Math.max(1, Math.min(4, options.maxSitesPerItem ?? 4));
  const notices: FollowUpdateNotice[] = [];

  // Process at most 2 series in parallel so background inspection stays lightweight
  const SERIES_CONCURRENCY = 2;
  let cursor = 0;

  const worker = async () => {
    while (!options.signal?.aborted) {
      const idx = cursor++;
      if (idx >= follows.length) break;
      const notice = await checkSingleFollowedSeries(
        follows[idx],
        sites,
        maxSitesPerItem,
        options.signal
      );
      if (notice && !options.signal?.aborted) {
        notices.push(notice);
      }
    }
  };

  await Promise.all(
    Array.from({ length: Math.min(SERIES_CONCURRENCY, follows.length) }, () => worker())
  );

  return notices;
}
