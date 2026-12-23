import type {
  CloudDriveCredentials,
  CloudProviderKey,
  PlayerSettings,
  SavedSubRecord,
  TvBoxLiveSource,
  TvBoxSubscription,
  VodDetail,
  WatchHistoryItem,
} from '../types/tvbox';

const KEYS = {
  ACTIVE_SUB_URL: 'tvbox.active_sub_url.v1',
  SAVED_SUBS: 'tvbox.saved_subs.v1',
  ACTIVE_LIVE_URL: 'tvbox.active_live_url.v1',
  SAVED_LIVE_URLS: 'tvbox.saved_live_urls.v1',
  CACHED_LIVE_SOURCES_PREFIX: 'tvbox.live_sources_cache.v1::',
  LAST_LIVE_CHANNEL: 'tvbox.last_live_channel.v1',
  CACHED_SUB_PREFIX: 'tvbox.sub_cache.v1::',
  ACTIVE_SITE_KEY: 'tvbox.active_site.v1',
  HISTORY: 'tvbox.watch_history.v1',
  CLOUD_CREDS: 'tvbox.cloud_creds.v1',
  PLAYER_SETTINGS: 'tvbox.player_settings.v1',
  SEARCH_HISTORY: 'tvbox.search_history.v1',
  DETAIL_SNAPSHOT_PREFIX: 'tvbox.detail_snap.v1::',
};

const DEFAULT_SETTINGS: PlayerSettings = {
  preferredCore: 'auto',
  dvToneMap: true,
  hdrPassthrough: true,
  skipIntroSec: 0,
  skipOutroSec: 0,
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

export function getActiveSubUrl(): string {
  return localStorage.getItem(KEYS.ACTIVE_SUB_URL) || '';
}

export function setActiveSubUrl(url: string): void {
  const clean = url.trim();
  if (!clean) {
    localStorage.removeItem(KEYS.ACTIVE_SUB_URL);
    return;
  }
  localStorage.setItem(KEYS.ACTIVE_SUB_URL, clean);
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

export function setActiveLiveUrl(url: string): void {
  const clean = url.trim();
  if (!clean) {
    localStorage.removeItem(KEYS.ACTIVE_LIVE_URL);
    return;
  }
  localStorage.setItem(KEYS.ACTIVE_LIVE_URL, clean);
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

export function saveWatchProgress(
  item: Omit<WatchHistoryItem, 'id' | 'updatedAt'>
): WatchHistoryItem[] {
  const id = `${item.siteKey}::${item.vod_id}`;
  const list = getWatchHistory().filter((x) => x.id !== id && x.vod_name !== item.vod_name);
  const next: WatchHistoryItem[] = [
    {
      ...item,
      id,
      updatedAt: Date.now(),
    },
    ...list,
  ].slice(0, 80);
  writeJson(KEYS.HISTORY, next);
  return next;
}

export function findWatchHistory(
  siteKey: string,
  vodId: string,
  vodName: string
): WatchHistoryItem | undefined {
  const id = `${siteKey}::${vodId}`;
  const list = getWatchHistory();
  return list.find((x) => x.id === id) || list.find((x) => x.vod_name === vodName);
}

export function removeWatchHistoryItem(id: string): WatchHistoryItem[] {
  const next = getWatchHistory().filter((x) => x.id !== id);
  writeJson(KEYS.HISTORY, next);
  return next;
}

export function clearWatchHistory(): void {
  localStorage.removeItem(KEYS.HISTORY);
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
  return { ...DEFAULT_SETTINGS, ...readJson<Partial<PlayerSettings>>(KEYS.PLAYER_SETTINGS, {}) };
}

export function savePlayerSettings(settings: PlayerSettings): void {
  writeJson(KEYS.PLAYER_SETTINGS, settings);
}

export function getSearchHistory(): string[] {
  return readJson<string[]>(KEYS.SEARCH_HISTORY, []);
}

export function addSearchKeyword(kw: string): string[] {
  const clean = kw.trim();
  if (!clean) return getSearchHistory();
  const next = [clean, ...getSearchHistory().filter((x) => x !== clean)].slice(0, 12);
  writeJson(KEYS.SEARCH_HISTORY, next);
  return next;
}

export function clearSearchHistory(): void {
  localStorage.removeItem(KEYS.SEARCH_HISTORY);
}
