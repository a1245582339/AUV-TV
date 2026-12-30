import type {
  CloudDriveCredentials,
  CloudProviderKey,
  PlayerSettings,
  SavedSubRecord,
  TvBoxLiveSource,
  TvBoxSubscription,
  VodDetail,
  VodSkipConfig,
  WatchHistoryItem,
} from '../types/tvbox';
import { normalizeMediaTitle } from '../utils/mediaTitle';

const KEYS = {
  ACTIVE_SUB_URL: 'tvbox.active_sub_url.v1',
  SAVED_SUBS: 'tvbox.saved_subs.v1',
  ACTIVE_LIVE_URL: 'tvbox.active_live_url.v1',
  SAVED_LIVE_URLS: 'tvbox.saved_live_urls.v1',
  SUBS_UPDATED_AT: 'tvbox.subs_updated_at.v1',
  CACHED_LIVE_SOURCES_PREFIX: 'tvbox.live_sources_cache.v1::',
  LAST_LIVE_CHANNEL: 'tvbox.last_live_channel.v1',
  CACHED_SUB_PREFIX: 'tvbox.sub_cache.v1::',
  ACTIVE_SITE_KEY: 'tvbox.active_site.v1',
  HISTORY: 'tvbox.watch_history.v1',
  HISTORY_TOMBSTONES: 'tvbox.watch_history_tombstones.v1',
  CLOUD_CREDS: 'tvbox.cloud_creds.v1',
  PLAYER_SETTINGS: 'tvbox.player_settings.v1',
  VOD_SKIP_CONFIGS: 'tvbox.vod_skip_configs.v1',
  SEARCH_HISTORY: 'tvbox.search_history.v1',
  DETAIL_SNAPSHOT_PREFIX: 'tvbox.detail_snap.v1::',
};

export interface WatchHistoryTombstone {
  normKey: string;
  title: string;
  poster: string;
  siteKey: string;
  siteName: string;
  vodId: string;
  lineIndex: number;
  lineName: string;
  episodeIndex: number;
  episodeName: string;
  positionSec: number;
  durationSec: number;
  updatedAt: number;
  deleted: true;
}

const DEFAULT_SETTINGS: PlayerSettings = {
  preferredCore: 'auto',
  dvToneMap: true,
  hdrPassthrough: true,
  danmakuEnabled: true,
  adFilter: true,
  customStreamProxy: '',
};

const DEFAULT_CREDS: CloudDriveCredentials = {
  quarkCookie: '',
  quarkNickname: '',
  ucCookie: '',
  ucNickname: '',
  aliRefreshToken: '',
  aliNickname: '',
  baiduCookie: '',
  baiduNickname: '',
  pan123Token: '',
  pan123Nickname: '',
  biliCookie: '',
  biliNickname: '',
  alistBaseUrl: '',
  alistToken: '',
};

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, val: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(val));
  } catch {
    // Ignore quota errors cleanly
  }
}

export function getSubscriptionsUpdatedAt(): number {
  const raw = localStorage.getItem(KEYS.SUBS_UPDATED_AT);
  const parsed = raw ? Number(raw) : 0;
  return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed) : 0;
}

export function setSubscriptionsUpdatedAt(ts: number): void {
  if (Number.isFinite(ts) && ts > 0) {
    localStorage.setItem(KEYS.SUBS_UPDATED_AT, String(Math.round(ts)));
  }
}

function notifySubscriptionMutationForSync(): void {
  setSubscriptionsUpdatedAt(Date.now());
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('tvbox-local-sync-mutation', { detail: { reason: 'subscription' } })
    );
  }
}

export function getActiveSubUrl(): string {
  return localStorage.getItem(KEYS.ACTIVE_SUB_URL) || '';
}

export function setActiveSubUrl(url: string, options: { fromSync?: boolean; updatedAt?: number } = {}): void {
  const clean = url.trim();
  const prev = getActiveSubUrl();
  if (!clean) {
    localStorage.removeItem(KEYS.ACTIVE_SUB_URL);
  } else {
    localStorage.setItem(KEYS.ACTIVE_SUB_URL, clean);
  }
  if (options.fromSync) {
    if (options.updatedAt) setSubscriptionsUpdatedAt(options.updatedAt);
  } else if (clean !== prev) {
    notifySubscriptionMutationForSync();
  }
}

export function getSavedSubscriptions(): SavedSubRecord[] {
  return readJson<SavedSubRecord[]>(KEYS.SAVED_SUBS, []);
}

export function upsertSavedSubscription(url: string, name?: string): SavedSubRecord[] {
  const clean = url.trim();
  if (!clean) return getSavedSubscriptions();
  const list = getSavedSubscriptions().filter((s) => s.url !== clean);
  let label = name?.trim() || '';
  if (!label) {
    try {
      const withScheme = clean.includes('://') ? clean : `https://${clean}`;
      const u = new URL(withScheme);
      label = u.hostname.replace(/^www\./, '');
    } catch {
      label = clean.slice(0, 24);
    }
  }
  const next: SavedSubRecord[] = [{ name: label, url: clean, updatedAt: Date.now() }, ...list].slice(
    0,
    20
  );
  writeJson(KEYS.SAVED_SUBS, next);
  return next;
}

export function removeSavedSubscription(url: string): SavedSubRecord[] {
  const next = getSavedSubscriptions().filter((s) => s.url !== url);
  writeJson(KEYS.SAVED_SUBS, next);
  localStorage.removeItem(KEYS.CACHED_SUB_PREFIX + url);
  if (getActiveSubUrl() === url) {
    setActiveSubUrl(next[0]?.url || '');
  }
  return next;
}

export function getActiveLiveUrl(): string {
  return localStorage.getItem(KEYS.ACTIVE_LIVE_URL) || '';
}

export function setActiveLiveUrl(url: string, options: { fromSync?: boolean; updatedAt?: number } = {}): void {
  const clean = url.trim();
  const prev = getActiveLiveUrl();
  if (!clean) {
    localStorage.removeItem(KEYS.ACTIVE_LIVE_URL);
  } else {
    localStorage.setItem(KEYS.ACTIVE_LIVE_URL, clean);
  }
  if (options.fromSync) {
    if (options.updatedAt) setSubscriptionsUpdatedAt(options.updatedAt);
  } else if (clean !== prev) {
    notifySubscriptionMutationForSync();
  }
}

export function getSavedLiveUrls(): SavedSubRecord[] {
  return readJson<SavedSubRecord[]>(KEYS.SAVED_LIVE_URLS, []);
}

export function upsertSavedLiveUrl(url: string, name?: string): SavedSubRecord[] {
  const clean = url.trim();
  if (!clean) return getSavedLiveUrls();
  const list = getSavedLiveUrls().filter((s) => s.url !== clean);
  let label = name?.trim() || '';
  if (!label) {
    try {
      const withScheme = clean.includes('://') ? clean : `https://${clean}`;
      const u = new URL(withScheme);
      const tail = u.pathname.split('/').filter(Boolean).pop();
      label = tail ? `${u.hostname.replace(/^www\./, '')}/${tail}` : u.hostname.replace(/^www\./, '');
    } catch {
      label = clean.slice(0, 28);
    }
  }
  const next: SavedSubRecord[] = [{ name: label, url: clean, updatedAt: Date.now() }, ...list].slice(
    0,
    20
  );
  writeJson(KEYS.SAVED_LIVE_URLS, next);
  return next;
}

export function removeSavedLiveUrl(url: string): SavedSubRecord[] {
  const next = getSavedLiveUrls().filter((s) => s.url !== url);
  writeJson(KEYS.SAVED_LIVE_URLS, next);
  localStorage.removeItem(KEYS.CACHED_LIVE_SOURCES_PREFIX + url);
  if (getActiveLiveUrl() === url) {
    setActiveLiveUrl('');
  }
  return next;
}

export function getCachedCustomLiveSources(url: string): TvBoxLiveSource[] | null {
  if (!url) return null;
  return readJson<TvBoxLiveSource[] | null>(KEYS.CACHED_LIVE_SOURCES_PREFIX + url.trim(), null);
}

export function cacheCustomLiveSources(url: string, sources: TvBoxLiveSource[]): void {
  if (!url) return;
  writeJson(KEYS.CACHED_LIVE_SOURCES_PREFIX + url.trim(), sources);
}

export interface LastLiveChannelRecord {
  sourceUrl: string;
  groupName: string;
  channelName: string;
}

export function getLastLiveChannel(): LastLiveChannelRecord | null {
  return readJson<LastLiveChannelRecord | null>(KEYS.LAST_LIVE_CHANNEL, null);
}

export function setLastLiveChannel(rec: LastLiveChannelRecord | null): void {
  if (!rec) {
    localStorage.removeItem(KEYS.LAST_LIVE_CHANNEL);
    return;
  }
  writeJson(KEYS.LAST_LIVE_CHANNEL, rec);
}

export function cacheSubscriptionPayload(rawUrl: string, sub: TvBoxSubscription): void {
  writeJson(KEYS.CACHED_SUB_PREFIX + rawUrl.trim(), sub);
}

export function getCachedSubscriptionPayload(rawUrl: string): TvBoxSubscription | null {
  return readJson<TvBoxSubscription | null>(KEYS.CACHED_SUB_PREFIX + rawUrl.trim(), null);
}

export function getActiveSiteKey(): string {
  return localStorage.getItem(KEYS.ACTIVE_SITE_KEY) || '';
}

export function setActiveSiteKey(key: string): void {
  localStorage.setItem(KEYS.ACTIVE_SITE_KEY, key);
}

export function cacheVodDetailSnapshot(siteKey: string, vodId: string, detail: VodDetail): void {
  try {
    sessionStorage.setItem(
      `${KEYS.DETAIL_SNAPSHOT_PREFIX}${siteKey}::${vodId}`,
      JSON.stringify(detail)
    );
  } catch {
    // Ignore sessionStorage quota
  }
}

export function getCachedVodDetailSnapshot(siteKey: string, vodId: string): VodDetail | null {
  try {
    const raw = sessionStorage.getItem(`${KEYS.DETAIL_SNAPSHOT_PREFIX}${siteKey}::${vodId}`);
    return raw ? (JSON.parse(raw) as VodDetail) : null;
  } catch {
    return null;
  }
}

export function getWatchHistory(): WatchHistoryItem[] {
  return readJson<WatchHistoryItem[]>(KEYS.HISTORY, []);
}

export function getWatchHistoryTombstones(): WatchHistoryTombstone[] {
  return readJson<WatchHistoryTombstone[]>(KEYS.HISTORY_TOMBSTONES, []);
}

function recordHistoryTombstones(removed: WatchHistoryItem[], now = Date.now()): void {
  if (removed.length === 0) return;
  const map = new Map<string, WatchHistoryTombstone>();
  for (const t of getWatchHistoryTombstones()) {
    if (t.normKey) map.set(t.normKey, t);
  }
  for (const item of removed) {
    const normKey = normalizeMediaTitle(item.vod_name) || item.vod_name.trim();
    if (!normKey) continue;
    map.set(normKey, {
      normKey,
      title: item.vod_name,
      poster: item.vod_pic || '',
      siteKey: item.siteKey,
      siteName: item.siteName,
      vodId: item.vod_id,
      lineIndex: Math.max(0, Math.round(item.lineIndex || 0)),
      lineName: item.lineName || '',
      episodeIndex: Math.max(0, Math.round(item.episodeIndex || 0)),
      episodeName: item.episodeName || '',
      positionSec: Math.max(0, Math.round(item.positionSec || 0)),
      durationSec: Math.max(0, Math.round(item.durationSec || 0)),
      updatedAt: Math.max(Math.round(now), Math.round(item.updatedAt || 0) + 1),
      deleted: true,
    });
  }
  const next = Array.from(map.values())
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 80);
  writeJson(KEYS.HISTORY_TOMBSTONES, next);
}

export function saveWatchProgress(
  item: Omit<WatchHistoryItem, 'id' | 'updatedAt'>
): WatchHistoryItem[] {
  const id = `${item.siteKey}::${item.vod_id}`;
  const normKey = normalizeMediaTitle(item.vod_name) || item.vod_name.trim();
  const existingList = getWatchHistory();
  const prevMatch = existingList.find(
    (x) =>
      x.id === id ||
      x.vod_name === item.vod_name ||
      (normKey && normalizeMediaTitle(x.vod_name) === normKey)
  );
  const sameEpisodeAsPrev = Boolean(
    prevMatch &&
      prevMatch.siteKey === item.siteKey &&
      prevMatch.vod_id === item.vod_id &&
      prevMatch.episodeIndex === item.episodeIndex
  );
  const preservedEpisodeUrl =
    (item.episodeUrl || '').trim() ||
    (sameEpisodeAsPrev ? (prevMatch?.episodeUrl || '').trim() : '');
  const preservedLineSiteKey =
    (item.lineSiteKey || '').trim() ||
    (sameEpisodeAsPrev ? (prevMatch?.lineSiteKey || '').trim() : '') ||
    undefined;
  const list = existingList.filter((x) => {
    if (x.id === id || x.vod_name === item.vod_name) return false;
    if (normKey && normalizeMediaTitle(x.vod_name) === normKey) return false;
    return true;
  });
  const next: WatchHistoryItem[] = [
    {
      ...item,
      episodeUrl: preservedEpisodeUrl,
      ...(preservedLineSiteKey ? { lineSiteKey: preservedLineSiteKey } : {}),
      id,
      updatedAt: Date.now(),
    },
    ...list,
  ].slice(0, 80);
  writeJson(KEYS.HISTORY, next);

  if (normKey) {
    const tombstones = getWatchHistoryTombstones();
    if (tombstones.some((t) => t.normKey === normKey)) {
      writeJson(
        KEYS.HISTORY_TOMBSTONES,
        tombstones.filter((t) => t.normKey !== normKey)
      );
    }
  }
  return next;
}

export function findWatchHistory(
  siteKey: string,
  vodId: string,
  vodName: string
): WatchHistoryItem | undefined {
  const id = `${siteKey}::${vodId}`;
  const list = getWatchHistory();
  const exact = list.find((x) => x.id === id) || list.find((x) => x.vod_name === vodName);
  if (exact) return exact;
  const normTarget = normalizeMediaTitle(vodName);
  if (!normTarget) return undefined;
  return list.find((x) => normalizeMediaTitle(x.vod_name) === normTarget);
}

export function removeWatchHistoryItem(id: string): WatchHistoryItem[] {
  const current = getWatchHistory();
  const target = current.find((x) => x.id === id);
  const targetNorm = target ? normalizeMediaTitle(target.vod_name) || target.vod_name.trim() : '';
  const matchesTarget = (x: WatchHistoryItem) => {
    if (x.id === id) return true;
    if (!targetNorm) return false;
    const norm = normalizeMediaTitle(x.vod_name) || x.vod_name.trim();
    return Boolean(norm && norm === targetNorm);
  };
  const removed = current.filter(matchesTarget);
  const next = current.filter((x) => !matchesTarget(x));
  recordHistoryTombstones(removed);
  writeJson(KEYS.HISTORY, next);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('tvbox-history-updated'));
    window.dispatchEvent(
      new CustomEvent('tvbox-local-sync-mutation', { detail: { reason: 'history_delete' } })
    );
  }
  return next;
}

export function clearWatchHistory(): void {
  const current = getWatchHistory();
  recordHistoryTombstones(current);
  localStorage.removeItem(KEYS.HISTORY);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('tvbox-history-updated'));
    window.dispatchEvent(
      new CustomEvent('tvbox-local-sync-mutation', { detail: { reason: 'history_clear' } })
    );
  }
}

export function replaceWatchHistoryFromSync(
  activeItems: WatchHistoryItem[],
  tombstones: WatchHistoryTombstone[]
): void {
  writeJson(KEYS.HISTORY, activeItems.slice(0, 80));
  writeJson(KEYS.HISTORY_TOMBSTONES, tombstones.slice(0, 80));
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('tvbox-history-updated'));
  }
}

/**
 * Silently clears local active VOD/Live source URLs, watch history, and local history tombstones
 * before overwriting with an authoritative remote sync snapshot (never generates delete tombstones).
 */
export function wipeLocalHistoryAndSourcesForSyncOverwrite(): void {
  localStorage.removeItem(KEYS.ACTIVE_SUB_URL);
  localStorage.removeItem(KEYS.ACTIVE_LIVE_URL);
  localStorage.removeItem(KEYS.ACTIVE_SITE_KEY);
  localStorage.removeItem(KEYS.HISTORY);
  localStorage.removeItem(KEYS.HISTORY_TOMBSTONES);
  localStorage.removeItem(KEYS.SUBS_UPDATED_AT);
}

export function getCloudCredentials(): CloudDriveCredentials {
  return {
    ...DEFAULT_CREDS,
    ...readJson<Partial<CloudDriveCredentials>>(KEYS.CLOUD_CREDS, {}),
  };
}

export function saveCloudCredentials(creds: Partial<CloudDriveCredentials>): void {
  const merged: CloudDriveCredentials = {
    ...getCloudCredentials(),
    ...creds,
  };
  writeJson(KEYS.CLOUD_CREDS, merged);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('tvbox-cloud-creds-updated'));
  }
}

export function isValidUcCookie(raw: string): boolean {
  const s = (raw || '').trim();
  if (!s) return false;
  // Require real UC user session keys — reject guest-only cookies such as `ctoken; UDRIVE_TRANSFER_SESS`
  return /(?:^|;\s*)(?:__pus|__puus|_UP_A4A_11_|_UP_D_|__kp|__uid)=/i.test(s);
}

export function hasCloudCredential(provider: CloudProviderKey): boolean {
  const c = getCloudCredentials();
  switch (provider) {
    case 'quark':
      return Boolean(c.quarkCookie.trim());
    case 'uc':
      return isValidUcCookie(c.ucCookie);
    case 'baidu':
      return Boolean(c.baiduCookie.trim());
    case 'ali':
      return Boolean(c.aliRefreshToken.trim());
    case 'pan123':
      return Boolean(c.pan123Token.trim());
    case 'bili':
      return Boolean(c.biliCookie.trim());
  }
}

export function hasAnyCloudCredential(): Record<CloudProviderKey, boolean> {
  const c = getCloudCredentials();
  return {
    quark: Boolean(c.quarkCookie.trim()),
    uc: isValidUcCookie(c.ucCookie),
    baidu: Boolean(c.baiduCookie.trim()),
    ali: Boolean(c.aliRefreshToken.trim()),
    pan123: Boolean(c.pan123Token.trim()),
    bili: Boolean(c.biliCookie.trim()),
  };
}

export function getPlayerSettings(): PlayerSettings {
  const stored = readJson<Partial<PlayerSettings>>(KEYS.PLAYER_SETTINGS, {});
  return {
    preferredCore: stored.preferredCore ?? DEFAULT_SETTINGS.preferredCore,
    dvToneMap: stored.dvToneMap ?? DEFAULT_SETTINGS.dvToneMap,
    hdrPassthrough: stored.hdrPassthrough ?? DEFAULT_SETTINGS.hdrPassthrough,
    danmakuEnabled: stored.danmakuEnabled ?? DEFAULT_SETTINGS.danmakuEnabled,
    adFilter: stored.adFilter ?? DEFAULT_SETTINGS.adFilter,
    customStreamProxy: stored.customStreamProxy ?? DEFAULT_SETTINGS.customStreamProxy,
  };
}

export function savePlayerSettings(settings: PlayerSettings): void {
  writeJson(KEYS.PLAYER_SETTINGS, settings);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('tvbox-player-settings-updated'));
  }
}

export const VOD_SKIP_MAX_SEC = 600;
const VOD_SKIP_MAX_ENTRIES = 200;

export function clampVodSkipSec(sec: number): number {
  if (!Number.isFinite(sec) || sec <= 0) return 0;
  return Math.min(VOD_SKIP_MAX_SEC, Math.floor(sec));
}

export function resolveIntroStartSec(
  resumeSec: number,
  introSec: number,
  durationSec = 0
): number {
  if (Number.isFinite(resumeSec) && resumeSec > 2) return resumeSec;
  const clampedIntro = clampVodSkipSec(introSec);
  if (clampedIntro <= 0) return 0;
  if (Number.isFinite(durationSec) && durationSec > 0 && clampedIntro >= durationSec - 10) {
    return 0;
  }
  return clampedIntro;
}

export function shouldTriggerOutroSkip(params: {
  outroSec: number;
  introSec: number;
  currentSec: number;
  durationSec: number;
  hasNextEpisode: boolean;
}): boolean {
  const { outroSec, introSec, currentSec, durationSec, hasNextEpisode } = params;
  if (!hasNextEpisode || outroSec <= 0) return false;
  if (!Number.isFinite(durationSec) || durationSec <= 60) return false;
  if (outroSec >= durationSec - 15) return false;
  if (!Number.isFinite(currentSec) || currentSec <= Math.max(5, introSec + 3)) return false;
  return durationSec - currentSec <= outroSec;
}

export function resolveVodSkipKey(siteKey: string, vodId: string, vodName: string): string {
  const norm = normalizeMediaTitle(vodName);
  if (norm) return `title::${norm}`;
  const cleanSite = (siteKey || '').trim();
  const cleanVod = (vodId || '').trim();
  if (cleanSite || cleanVod) return `vod::${cleanSite}::${cleanVod}`;
  return '';
}

export function getVodSkipConfig(
  siteKey: string,
  vodId: string,
  vodName: string
): VodSkipConfig {
  const key = resolveVodSkipKey(siteKey, vodId, vodName);
  if (!key) return { introSec: 0, outroSec: 0, updatedAt: 0 };
  const map = readJson<Record<string, Partial<VodSkipConfig>>>(KEYS.VOD_SKIP_CONFIGS, {});
  const hit = map[key];
  if (!hit) return { introSec: 0, outroSec: 0, updatedAt: 0 };
  return {
    introSec: clampVodSkipSec(Number(hit.introSec ?? 0)),
    outroSec: clampVodSkipSec(Number(hit.outroSec ?? 0)),
    updatedAt: Number.isFinite(hit.updatedAt) ? Number(hit.updatedAt) : 0,
  };
}

export function saveVodSkipConfig(
  siteKey: string,
  vodId: string,
  vodName: string,
  patch: Partial<Pick<VodSkipConfig, 'introSec' | 'outroSec'>>
): VodSkipConfig {
  const key = resolveVodSkipKey(siteKey, vodId, vodName);
  const current = getVodSkipConfig(siteKey, vodId, vodName);
  const next: VodSkipConfig = {
    introSec:
      patch.introSec !== undefined ? clampVodSkipSec(patch.introSec) : current.introSec,
    outroSec:
      patch.outroSec !== undefined ? clampVodSkipSec(patch.outroSec) : current.outroSec,
    updatedAt: Date.now(),
  };
  if (!key) return next;

  const map = readJson<Record<string, VodSkipConfig>>(KEYS.VOD_SKIP_CONFIGS, {});
  if (next.introSec === 0 && next.outroSec === 0) {
    delete map[key];
  } else {
    map[key] = next;
    const keys = Object.keys(map);
    if (keys.length > VOD_SKIP_MAX_ENTRIES) {
      keys
        .sort((a, b) => (map[b]?.updatedAt || 0) - (map[a]?.updatedAt || 0))
        .slice(VOD_SKIP_MAX_ENTRIES)
        .forEach((staleKey) => {
          delete map[staleKey];
        });
    }
  }
  writeJson(KEYS.VOD_SKIP_CONFIGS, map);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('tvbox-vod-skip-updated', { detail: { key, config: next } }));
  }
  return next;
}

export function getSearchHistory(): string[] {
  return readJson<string[]>(KEYS.SEARCH_HISTORY, []);
}

function notifySearchHistoryUpdated(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('tvbox-search-history-updated'));
  }
}

export function addSearchKeyword(kw: string): string[] {
  const clean = kw.trim();
  if (!clean) return getSearchHistory();
  const next = [clean, ...getSearchHistory().filter((x) => x !== clean)].slice(0, 20);
  writeJson(KEYS.SEARCH_HISTORY, next);
  notifySearchHistoryUpdated();
  return next;
}

export function removeSearchKeyword(kw: string): string[] {
  const clean = kw.trim();
  if (!clean) return getSearchHistory();
  const next = getSearchHistory().filter((x) => x !== clean);
  if (next.length === 0) {
    localStorage.removeItem(KEYS.SEARCH_HISTORY);
  } else {
    writeJson(KEYS.SEARCH_HISTORY, next);
  }
  notifySearchHistoryUpdated();
  return next;
}

export function clearSearchHistory(): void {
  localStorage.removeItem(KEYS.SEARCH_HISTORY);
  notifySearchHistoryUpdated();
}
