import type { VodDetail } from '../types/tvbox';
import { countRealEpisodesFromLines, normalizeMediaTitle } from '../utils/mediaTitle';

export const FOLLOW_STORAGE_KEY = 'tvbox.follows.v1';
export const MAX_FOLLOW_ITEMS = 50;

export interface FollowSeriesItem {
  normKey: string;
  title: string;
  poster: string;
  knownMaxEpisode: number;
  latestEpisodeCount: number;
  latestEpisodeName: string;
  hasUnreadUpdate: boolean;
  preferredSiteKeys: string[];
  lastBestSiteKey?: string;
  lastBestSiteName?: string;
  lastBestVodId?: string;
  addedAt: number;
  updatedAt: number;
  deleted: boolean;
}

function sanitizeFollowItem(raw: Partial<FollowSeriesItem>): FollowSeriesItem | null {
  const title = String(raw.title || '').trim();
  const normKey = normalizeMediaTitle(raw.normKey || title) || String(raw.normKey || '').trim();
  if (!normKey || !title) return null;

  const knownMaxEpisode = Math.max(0, Math.round(Number(raw.knownMaxEpisode) || 0));
  const latestEpisodeCount = Math.max(
    knownMaxEpisode,
    Math.round(Number(raw.latestEpisodeCount) || 0)
  );
  const now = Date.now();
  const addedAt = Math.max(0, Math.round(Number(raw.addedAt) || now));
  const updatedAt = Math.max(0, Math.round(Number(raw.updatedAt) || addedAt));
  const preferredSiteKeys = Array.from(
    new Set(
      (Array.isArray(raw.preferredSiteKeys) ? raw.preferredSiteKeys : [])
        .map((k) => String(k || '').trim())
        .filter(Boolean)
    )
  ).slice(0, 8);

  return {
    normKey,
    title,
    poster: String(raw.poster || '').trim(),
    knownMaxEpisode,
    latestEpisodeCount,
    latestEpisodeName: String(raw.latestEpisodeName || '').trim(),
    hasUnreadUpdate: Boolean(raw.hasUnreadUpdate) && !raw.deleted,
    preferredSiteKeys,
    lastBestSiteKey: raw.lastBestSiteKey ? String(raw.lastBestSiteKey).trim() : undefined,
    lastBestSiteName: raw.lastBestSiteName ? String(raw.lastBestSiteName).trim() : undefined,
    lastBestVodId: raw.lastBestVodId ? String(raw.lastBestVodId).trim() : undefined,
    addedAt,
    updatedAt,
    deleted: Boolean(raw.deleted),
  };
}

function readAllFollowRecords(): FollowSeriesItem[] {
  try {
    const raw = localStorage.getItem(FOLLOW_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const map = new Map<string, FollowSeriesItem>();
    for (const entry of parsed) {
      const clean = sanitizeFollowItem(entry);
      if (!clean) continue;
      const existing = map.get(clean.normKey);
      if (!existing || clean.updatedAt >= existing.updatedAt) {
        map.set(clean.normKey, clean);
      }
    }
    return Array.from(map.values()).sort((a, b) => b.updatedAt - a.updatedAt);
  } catch {
    return [];
  }
}

function writeAllFollowRecords(items: FollowSeriesItem[], emitChange = true): void {
  const active = items
    .filter((x) => !x.deleted)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_FOLLOW_ITEMS);
  const tombstones = items
    .filter((x) => x.deleted)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, MAX_FOLLOW_ITEMS);
  const combined = [...active, ...tombstones];

  try {
    localStorage.setItem(FOLLOW_STORAGE_KEY, JSON.stringify(combined));
    if (emitChange && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('tvbox-follows-updated'));
    }
  } catch {
    // Ignore storage quota errors
  }
}

function notifyFollowMutationForSync(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('tvbox-local-sync-mutation', { detail: { reason: 'follow' } })
    );
  }
}

/**
 * Returns active (non-deleted) followed series, prioritizing items with unread episode updates.
 */
export function getFollowedSeries(): FollowSeriesItem[] {
  return readAllFollowRecords()
    .filter((x) => !x.deleted)
    .sort((a, b) => {
      if (a.hasUnreadUpdate !== b.hasUnreadUpdate) {
        return a.hasUnreadUpdate ? -1 : 1;
      }
      return b.updatedAt - a.updatedAt;
    });
}

/**
 * Returns all follow records including soft-delete tombstones (`deleted: true`) for E2EE sync.
 */
export function getAllFollowRecordsForSync(): FollowSeriesItem[] {
  return readAllFollowRecords().slice(0, MAX_FOLLOW_ITEMS);
}

/**
 * Replaces local follow ledger from merged E2EE sync state without triggering a feedback sync loop.
 */
export function replaceAllFollowRecordsFromSync(items: FollowSeriesItem[]): void {
  const sanitized: FollowSeriesItem[] = [];
  for (const item of items) {
    const clean = sanitizeFollowItem(item);
    if (clean) sanitized.push(clean);
  }
  writeAllFollowRecords(sanitized, true);
}

/**
 * Silently clears local followed series and local follow tombstones before overwriting
 * with an authoritative remote sync snapshot (never generates delete tombstones).
 */
export function wipeLocalFollowsForSyncOverwrite(): void {
  localStorage.removeItem(FOLLOW_STORAGE_KEY);
}

export function getFollowRecordByTitle(titleOrNormKey: string): FollowSeriesItem | undefined {
  const normKey = normalizeMediaTitle(titleOrNormKey) || titleOrNormKey.trim();
  if (!normKey) return undefined;
  return readAllFollowRecords().find((x) => x.normKey === normKey && !x.deleted);
}

export function isSeriesFollowed(titleOrNormKey: string): boolean {
  return Boolean(getFollowRecordByTitle(titleOrNormKey));
}

/**
 * Toggles follow status for a VOD detail.
 * - When following: computes genuine main-feature episode count (filtering out trailers/clips) as baseline.
 * - When unfollowing: writes a `deleted: true` tombstone with a fresh `updatedAt` so E2EE sync does not resurrect it.
 */
export function toggleFollowSeries(
  detail: VodDetail,
  now = Date.now()
): { followed: boolean; record: FollowSeriesItem } {
  const normKey = normalizeMediaTitle(detail.vod_name) || detail.vod_name.trim();
  const all = readAllFollowRecords();
  const existingIdx = all.findIndex((x) => x.normKey === normKey);
  const existing = existingIdx >= 0 ? all[existingIdx] : undefined;

  if (existing && !existing.deleted) {
    const tombstone: FollowSeriesItem = {
      ...existing,
      hasUnreadUpdate: false,
      deleted: true,
      updatedAt: Math.round(now),
    };
    all[existingIdx] = tombstone;
    writeAllFollowRecords(all, true);
    notifyFollowMutationForSync();
    return { followed: false, record: tombstone };
  }

  const epStats = countRealEpisodesFromLines(detail.playLines || []);
  const preferredSiteKeys = Array.from(
    new Set([detail.siteKey, ...(existing?.preferredSiteKeys || [])].filter(Boolean))
  ).slice(0, 8);

  const created: FollowSeriesItem = {
    normKey,
    title: detail.vod_name.trim(),
    poster: (detail.vod_pic || existing?.poster || '').trim(),
    knownMaxEpisode: epStats.realCount,
    latestEpisodeCount: epStats.realCount,
    latestEpisodeName: epStats.latestEpisodeName,
    hasUnreadUpdate: false,
    preferredSiteKeys,
    lastBestSiteKey: detail.siteKey,
    lastBestSiteName: detail.siteName,
    lastBestVodId: detail.vod_id,
    addedAt: existing && !existing.deleted ? existing.addedAt : Math.round(now),
    updatedAt: Math.round(now),
    deleted: false,
  };

  if (existingIdx >= 0) {
    all[existingIdx] = created;
  } else {
    all.unshift(created);
  }
  writeAllFollowRecords(all, true);
  notifyFollowMutationForSync();
  return { followed: true, record: created };
}

/**
 * Updates a followed series when background inspection detects `realEpisodeCount > knownMaxEpisode`.
 */
export function applyDetectedFollowUpdate(params: {
  normKey: string;
  realEpisodeCount: number;
  latestEpisodeName: string;
  bestSiteKey: string;
  bestSiteName: string;
  bestVodId: string;
  poster?: string;
  now?: number;
}): FollowSeriesItem | null {
  const now = Math.round(params.now ?? Date.now());
  const all = readAllFollowRecords();
  const idx = all.findIndex((x) => x.normKey === params.normKey && !x.deleted);
  if (idx < 0) return null;

  const current = all[idx];
  if (params.realEpisodeCount <= current.knownMaxEpisode) {
    return null;
  }

  const preferredSiteKeys = Array.from(
    new Set([params.bestSiteKey, ...current.preferredSiteKeys].filter(Boolean))
  ).slice(0, 8);

  const updated: FollowSeriesItem = {
    ...current,
    poster: current.poster || params.poster || '',
    latestEpisodeCount: Math.round(params.realEpisodeCount),
    latestEpisodeName: params.latestEpisodeName || `第${params.realEpisodeCount}集`,
    hasUnreadUpdate: true,
    preferredSiteKeys,
    lastBestSiteKey: params.bestSiteKey,
    lastBestSiteName: params.bestSiteName,
    lastBestVodId: params.bestVodId,
    updatedAt: now,
    deleted: false,
  };

  all[idx] = updated;
  writeAllFollowRecords(all, true);
  notifyFollowMutationForSync();
  return updated;
}

/**
 * Clears the unread update badge and advances `knownMaxEpisode` once the user opens or plays the updated series.
 */
export function markFollowUpdateRead(
  titleOrNormKey: string,
  knownEpisodeFloor?: number,
  now = Date.now()
): void {
  const normKey = normalizeMediaTitle(titleOrNormKey) || titleOrNormKey.trim();
  if (!normKey) return;
  const all = readAllFollowRecords();
  const idx = all.findIndex((x) => x.normKey === normKey && !x.deleted);
  if (idx < 0) return;

  const cur = all[idx];
  const nextKnown = Math.max(
    cur.knownMaxEpisode,
    cur.latestEpisodeCount,
    Math.round(knownEpisodeFloor || 0)
  );
  if (!cur.hasUnreadUpdate && nextKnown === cur.knownMaxEpisode) {
    return;
  }

  all[idx] = {
    ...cur,
    knownMaxEpisode: nextKnown,
    latestEpisodeCount: Math.max(cur.latestEpisodeCount, nextKnown),
    hasUnreadUpdate: false,
    updatedAt: Math.round(now),
  };
  writeAllFollowRecords(all, true);
  notifyFollowMutationForSync();
}
