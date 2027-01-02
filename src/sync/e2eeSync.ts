import {
  exportSyncedSiteHealth,
  mergeSyncedSiteHealth,
  type SyncedSiteHealth,
} from '../engine/siteHealth';
import {
  type FollowSeriesItem,
  getAllFollowRecordsForSync,
  replaceAllFollowRecordsFromSync,
  wipeLocalFollowsForSyncOverwrite,
} from '../storage/followStore';
import {
  getActiveLiveUrl,
  getActiveSubUrl,
  getCloudCredentials,
  getSubscriptionsUpdatedAt,
  getWatchHistory,
  getWatchHistoryTombstones,
  replaceWatchHistoryFromSync,
  saveCloudCredentials,
  setActiveLiveUrl,
  setActiveSubUrl,
  upsertSavedLiveUrl,
  upsertSavedSubscription,
  type WatchHistoryTombstone,
  wipeLocalHistoryAndSourcesForSyncOverwrite,
} from '../storage/localStore';
import { isTauriRuntime } from '../transport/proxyClient';
import type { CloudDriveCredentials, WatchHistoryItem } from '../types/tvbox';
import { normalizeMediaTitle } from '../utils/mediaTitle';
import {
  AI_PROVIDER_PRESETS,
  type AiKeyVaultV1,
  type AiProviderConfig,
  type AiProviderPreset,
  type AiProviderPresetId,
  buildPairOfferSignMessage,
  clearActiveHostPairSecret,
  clearLocalEncryptedAiConfig,
  computePairClaimProofHex,
  constantTimeEqualHex,
  createEmptyAiKeyVault,
  createSignedAiClearNotice,
  createTrustDelegation,
  createTrustRevocation,
  type DeviceTrustDelegation,
  derivePairCodeVerifierHex,
  derivePairProofKeyHex,
  derivePairRelayLookupIdHex,
  type EncryptedAiKeyEnvelope,
  type EncryptedPairBootstrapEnvelope,
  formatPublicKeyShortId,
  getOrCreateLocalDeviceCryptoIdentity,
  isValidP256UncompressedPublicKey,
  loadActiveHostPairSecret,
  loadLocalEncryptedAiConfig,
  maskApiKey,
  mergeVaultDelegations,
  mergeVaultDevices,
  mergeVaultRevocations,
  normalizeAiKeyVault,
  openAiConfigEnvelope,
  openPairBootstrapEnvelope,
  pruneSupersededRevocations,
  readExistingLocalDeviceCryptoIdentity,
  resolveTrustedPeersFromSelf,
  sanitizeAiProviderConfig,
  saveActiveHostPairSecret,
  saveLocalEncryptedAiConfig,
  sealAiConfigEnvelope,
  sealPairBootstrapEnvelope,
  signMessageP256,
  SYNC_AI_VAULT_FILE_NAME,
  type VaultDevicePublicEntry,
  verifySignatureP256,
  verifySignedAiClearNotice,
  verifyTrustDelegation,
} from './aiKeyVault';
import {
  classifyNetdiskSyncError,
  type ClassifiedNetdiskSyncError,
  createSyncAbortError,
  getActiveNetdiskSyncStorageAdapter,
  getLoggedInSyncDrives,
  getSyncDriveLabel,
  getSyncDriveNickname,
  hasNetdiskSyncStorageAdapterOverrideForTest,
  isSyncAbortError,
  isSyncDriveLoggedIn,
  NETDISK_SYNC_TIMEOUT_ERROR,
  NETDISK_SYNC_TIMEOUT_MS,
  type NetdiskSyncErrorKind,
  type NetdiskSyncFileAdapter,
  type NetdiskSyncIoOptions,
  SYNC_DRIVE_PROVIDERS,
  SYNC_FOLDER_NAME,
  SYNC_FOLDER_PATH,
  SYNC_PAIR_FILE_NAME,
  SYNC_README_CONTENT,
  SYNC_README_FILE_NAME,
  SYNC_STATE_FILE_NAME,
  type SyncDriveProvider,
} from './netdiskSyncStorage';

export {
  AI_PROVIDER_PRESETS,
  classifyNetdiskSyncError,
  getLoggedInSyncDrives,
  getSyncDriveLabel,
  getSyncDriveNickname,
  isSyncDriveLoggedIn,
  maskApiKey,
  SYNC_AI_VAULT_FILE_NAME,
  SYNC_DRIVE_PROVIDERS,
  SYNC_FOLDER_NAME,
  SYNC_FOLDER_PATH,
  SYNC_PAIR_FILE_NAME,
  SYNC_README_CONTENT,
  SYNC_README_FILE_NAME,
  SYNC_STATE_FILE_NAME,
  type AiKeyVaultV1,
  type AiProviderConfig,
  type AiProviderPreset,
  type AiProviderPresetId,
  type ClassifiedNetdiskSyncError,
  type DeviceTrustDelegation,
  type EncryptedAiKeyEnvelope,
  type NetdiskSyncErrorKind,
  type NetdiskSyncFileAdapter,
  type SyncDriveProvider,
};

export const FOREGROUND_PULL_MIN_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes
export const PUSH_DEBOUNCE_MS = 1400;
export const SYNC_REQUEST_TIMEOUT_MS = NETDISK_SYNC_TIMEOUT_MS; // 10 seconds
export const SYNC_TIMEOUT_ERROR_MESSAGE = NETDISK_SYNC_TIMEOUT_ERROR;
export const PAIR_CODE_TTL_SEC = 300; // 5 minutes
export const PAIR_CLOCK_SKEW_TOLERANCE_MS = 30_000;
export const PAIR_WAIT_POLL_INTERVAL_MS = 850; // 0.85s responsive poll while displaying 6-digit code
export const MAX_SYNC_HISTORY = 80;
export const MAX_SYNC_FOLLOWS = 50;

const SYNC_STORAGE_KEYS = {
  CONFIG: 'tvbox.netdisk_sync_config.v2',
  META: 'tvbox.netdisk_sync_meta.v2',
};

export type SyncDevicePlatform = 'web' | 'desktop' | 'mobile' | 'tv';

export interface SyncedDeviceInfo {
  deviceId: string;
  name: string;
  platform: SyncDevicePlatform;
  pairedAt: number;
  lastSeenAt: number;
}

export interface NetdiskSyncConfig {
  deviceId: string;
  deviceName: string;
  platform: SyncDevicePlatform;
  syncDriveProvider: SyncDriveProvider | null;
  groupId: string | null;
  devices: SyncedDeviceInfo[];
}

export interface SyncRuntimeMeta {
  syncSourcesEnabled: boolean;
  lastVersion: number;
  lastPulledAt: number;
  lastSyncedAt: number;
  dirty: boolean;
}

export interface SyncedSubscriptions {
  vodUrl: string;
  liveUrl: string;
  updatedAt: number;
}

export interface SyncedHistoryItem {
  normKey: string;
  title: string;
  poster: string;
  siteKey: string;
  siteName: string;
  lineSiteKey?: string;
  vodId: string;
  lineIndex: number;
  lineName: string;
  episodeIndex: number;
  episodeName: string;
  episodeUrl?: string;
  positionSec: number;
  durationSec: number;
  updatedAt: number;
  deleted: boolean;
}

export interface SyncedFollowItem {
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

export interface SyncStateV2 {
  schemaVersion: 2;
  groupId: string;
  version: number;
  updatedAt: number;
  subscriptions: SyncedSubscriptions | null;
  devices: SyncedDeviceInfo[];
  history: SyncedHistoryItem[];
  follows: SyncedFollowItem[];
  siteHealth: Record<string, SyncedSiteHealth>;
}

/** Backwards-compatible alias for callers expecting SyncStateV1 type shape */
export type SyncStateV1 = SyncStateV2;

export interface PairingCodeRecord {
  code: string;
  groupId: string;
  hostDeviceId: string;
  hostDeviceName: string;
  hostPlatform: SyncDevicePlatform;
  createdAt: number;
  expiresAt: number;
  claimedByDeviceId?: string | null;
  claimedAt?: number | null;
  sessionId?: string;
  pairSalt?: string;
  hostSignPublicKey?: string;
  hostEncPublicKey?: string;
  codeVerifier?: string;
  hostSignature?: string;
  claimerSignPublicKey?: string;
  claimerEncPublicKey?: string;
  claimerCodeProof?: string;
  claimerDelegation?: DeviceTrustDelegation | null;
}

export interface PairingCodeSession {
  code: string;
  formattedCode: string;
  groupId: string;
  provider: SyncDriveProvider | null;
  createdAtMs: number;
  expiresAtMs: number;
  initialVersion: number;
  initialDeviceIds: string[];
  sessionId?: string;
  lookupId?: string;
  pairSalt?: string;
  proofKeyHex?: string;
  relayRegistered?: boolean;
  hostState?: SyncStateV2;
}

export interface PendingSyncConflictSession {
  provider: SyncDriveProvider | null;
  pairRecord: PairingCodeRecord;
  remoteState: SyncStateV2;
  localVodUrl: string;
  remoteVodUrl: string;
  enteredCode?: string;
  relayFulfilled?: {
    lookupId: string;
    sessionId: string;
    hostBundle: PairBootstrapBundleV1;
    claimerDelegation: DeviceTrustDelegation;
  };
}

export interface AppliedSyncDiff {
  vodUrlChangedTo?: string;
  liveUrlChangedTo?: string;
  historyCount: number;
  followsCount: number;
}

export interface NetdiskSyncCallOptions extends NetdiskSyncIoOptions {
  adapter?: NetdiskSyncFileAdapter;
  provider?: SyncDriveProvider | null;
  /** Optional pre-generated 6-digit code so UI can render the code at 0ms while uploading. */
  presetCode?: string;
  /** Optional custom relay fetch handler (used by in-memory unit tests for zero-login E2EE relay). */
  relayFetchImpl?: typeof fetch;
}

export interface BootstrapCloudCredentials {
  quarkCookie: string;
  quarkNickname?: string | null;
  ucCookie: string;
  ucNickname?: string | null;
  aliRefreshToken: string;
  aliNickname?: string | null;
  baiduCookie: string;
  baiduNickname?: string | null;
  pan123Token: string;
  pan123Nickname?: string | null;
  biliCookie: string;
  biliNickname?: string | null;
}

export interface PairBootstrapBundleV1 {
  schemaVersion: 1;
  senderDevice: SyncedDeviceInfo;
  syncState: SyncStateV2;
  originalSubscriptions?: SyncedSubscriptions | null;
  syncDriveProvider?: SyncDriveProvider | null;
  cloudCredentials?: BootstrapCloudCredentials | null;
  aiProviderConfig?: AiProviderConfig | null;
  delegation?: DeviceTrustDelegation | null;
}

function getRandomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  if (globalThis.crypto && typeof globalThis.crypto.getRandomValues === 'function') {
    globalThis.crypto.getRandomValues(bytes);
    return bytes;
  }
  for (let i = 0; i < length; i++) {
    bytes[i] = Math.floor(Math.random() * 256);
  }
  return bytes;
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function generateRandomHexId(byteLen = 16): string {
  return bytesToHex(getRandomBytes(byteLen));
}

export function isAbortError(err: unknown): boolean {
  return isSyncAbortError(err);
}

function toInt(val: unknown, fallback = 0): number {
  const n = Number(val);
  return Number.isFinite(n) ? Math.max(0, Math.round(n)) : fallback;
}

function isValidDriveProvider(raw: unknown): raw is SyncDriveProvider {
  return (
    raw === 'quark' ||
    raw === 'uc' ||
    raw === 'ali' ||
    raw === 'baidu' ||
    raw === 'pan123'
  );
}

function normalizeDevicePlatform(raw: unknown, fallback: SyncDevicePlatform = 'web'): SyncDevicePlatform {
  if (raw === 'web' || raw === 'desktop' || raw === 'mobile' || raw === 'tv') {
    return raw;
  }
  return fallback;
}

export function detectDefaultDeviceProfile(): {
  name: string;
  platform: SyncDevicePlatform;
} {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent || '' : '';
  const navPlatform = typeof navigator !== 'undefined' ? navigator.platform || '' : '';
  const combined = `${navPlatform} ${ua}`;

  if (isTauriRuntime()) {
    if (/mac|darwin/i.test(combined)) return { name: 'Mac 桌面端', platform: 'desktop' };
    if (/win/i.test(combined)) return { name: 'Windows 桌面端', platform: 'desktop' };
    if (/linux/i.test(combined)) return { name: 'Linux 桌面端', platform: 'desktop' };
    return { name: '桌面客户端', platform: 'desktop' };
  }

  let browser = '';
  if (/Edg\//i.test(ua)) browser = 'Edge';
  else if (/Chrome\//i.test(ua) && !/Edg\//i.test(ua)) browser = 'Chrome';
  else if (/Firefox\//i.test(ua)) browser = 'Firefox';
  else if (/Safari\//i.test(ua) && !/Chrome\//i.test(ua)) browser = 'Safari';

  return {
    name: browser ? `网页端 ${browser}` : '网页端',
    platform: 'web',
  };
}

function sanitizeDeviceInfo(raw: Partial<SyncedDeviceInfo>, now = Date.now()): SyncedDeviceInfo | null {
  const deviceId = String(raw.deviceId || '').trim();
  if (!deviceId) return null;
  const platform = normalizeDevicePlatform(raw.platform, 'web');
  const fallbackName =
    platform === 'tv'
      ? '电视端'
      : platform === 'mobile'
        ? '手机端'
        : platform === 'desktop'
          ? '桌面端'
          : '网页端';
  const name = String(raw.name || '').trim() || fallbackName;
  const pairedAt = toInt(raw.pairedAt, now);
  const lastSeenAt = toInt(raw.lastSeenAt, pairedAt);
  return {
    deviceId,
    name,
    platform,
    pairedAt,
    lastSeenAt,
  };
}

function mergeDeviceLists(
  lists: Array<Array<Partial<SyncedDeviceInfo>> | undefined | null>,
  now = Date.now()
): SyncedDeviceInfo[] {
  const map = new Map<string, SyncedDeviceInfo>();
  for (const list of lists) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      const clean = sanitizeDeviceInfo(raw, now);
      if (!clean) continue;
      const prev = map.get(clean.deviceId);
      if (!prev) {
        map.set(clean.deviceId, clean);
      } else {
        map.set(clean.deviceId, {
          deviceId: clean.deviceId,
          name: clean.lastSeenAt >= prev.lastSeenAt ? clean.name : prev.name,
          platform: clean.lastSeenAt >= prev.lastSeenAt ? clean.platform : prev.platform,
          pairedAt: Math.min(prev.pairedAt, clean.pairedAt) || clean.pairedAt,
          lastSeenAt: Math.max(prev.lastSeenAt, clean.lastSeenAt),
        });
      }
    }
  }
  return Array.from(map.values()).sort((a, b) => a.pairedAt - b.pairedAt);
}

// ---------------------------------------------------------------------------
// Local Sync Config & Runtime Meta Persistence
// ---------------------------------------------------------------------------

export const SYNC_ERROR_EVENT = 'tvbox-sync-error';
export const SYNC_ERROR_TOAST_THROTTLE_MS = 60_000;

let lastEmittedSyncErrorKey = '';
let lastEmittedSyncErrorAt = 0;

export function resetSyncErrorToastThrottle(): void {
  lastEmittedSyncErrorKey = '';
  lastEmittedSyncErrorAt = 0;
}

export function emitSyncFailureNotice(
  err: unknown,
  provider: SyncDriveProvider,
  options: { force?: boolean; now?: number } = {}
): ClassifiedNetdiskSyncError {
  const classified = classifyNetdiskSyncError(err, provider);
  const now = options.now ?? Date.now();
  const dedupKey = `${provider}:${classified.kind}`;
  const shouldEmit =
    Boolean(options.force) ||
    dedupKey !== lastEmittedSyncErrorKey ||
    now - lastEmittedSyncErrorAt >= SYNC_ERROR_TOAST_THROTTLE_MS;

  if (shouldEmit) {
    lastEmittedSyncErrorKey = dedupKey;
    lastEmittedSyncErrorAt = now;
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent(SYNC_ERROR_EVENT, { detail: classified }));
    }
  }
  return classified;
}

function dispatchSyncStatusChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('tvbox-sync-status-changed'));
  }
}

export function getNetdiskSyncConfig(): NetdiskSyncConfig {
  const detected = detectDefaultDeviceProfile();
  try {
    const raw = localStorage.getItem(SYNC_STORAGE_KEYS.CONFIG);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<NetdiskSyncConfig>;
      const deviceId =
        typeof parsed.deviceId === 'string' && parsed.deviceId.trim().length >= 8
          ? parsed.deviceId.trim()
          : generateRandomHexId(16);
      const deviceName =
        typeof parsed.deviceName === 'string' && parsed.deviceName.trim()
          ? parsed.deviceName.trim()
          : detected.name;
      const platform = detected.platform;
      const syncDriveProvider = isValidDriveProvider(parsed.syncDriveProvider)
        ? parsed.syncDriveProvider
        : null;
      const groupId =
        typeof parsed.groupId === 'string' && parsed.groupId.trim()
          ? parsed.groupId.trim()
          : null;
      const devices = mergeDeviceLists([parsed.devices]);
      const cfg: NetdiskSyncConfig = {
        deviceId,
        deviceName,
        platform,
        syncDriveProvider,
        groupId,
        devices,
      };
      if (!parsed.deviceId) {
        saveNetdiskSyncConfig(cfg, false);
      }
      return cfg;
    }
  } catch {
    // Fallback to fresh local profile
  }

  const fresh: NetdiskSyncConfig = {
    deviceId: generateRandomHexId(16),
    deviceName: detected.name,
    platform: detected.platform,
    syncDriveProvider: null,
    groupId: null,
    devices: [],
  };
  saveNetdiskSyncConfig(fresh, false);
  return fresh;
}

function saveNetdiskSyncConfig(cfg: NetdiskSyncConfig, emitEvent = true): void {
  try {
    localStorage.setItem(SYNC_STORAGE_KEYS.CONFIG, JSON.stringify(cfg));
  } catch {
    // Ignore storage quota errors
  }
  if (emitEvent) {
    dispatchSyncStatusChanged();
  }
}

export function getLocalDeviceInfo(now = Date.now()): SyncedDeviceInfo {
  const cfg = getNetdiskSyncConfig();
  const existing = cfg.devices.find((d) => d.deviceId === cfg.deviceId);
  return {
    deviceId: cfg.deviceId,
    name: cfg.deviceName,
    platform: cfg.platform,
    pairedAt: existing?.pairedAt || now,
    lastSeenAt: now,
  };
}

export function setLocalDeviceName(name: string): NetdiskSyncConfig {
  const clean = name.trim();
  const cfg = getNetdiskSyncConfig();
  if (!clean) return cfg;
  const next: NetdiskSyncConfig = {
    ...cfg,
    deviceName: clean,
    devices: cfg.devices.map((d) =>
      d.deviceId === cfg.deviceId ? { ...d, name: clean } : d
    ),
  };
  saveNetdiskSyncConfig(next);
  return next;
}

export function getSyncDriveProvider(): SyncDriveProvider | null {
  return getNetdiskSyncConfig().syncDriveProvider;
}

export function selectSyncDrive(provider: SyncDriveProvider | null): NetdiskSyncConfig {
  const cfg = getNetdiskSyncConfig();
  const providerChanged = cfg.syncDriveProvider !== provider;
  const switchingBetweenTwoDrives = Boolean(cfg.syncDriveProvider && providerChanged);
  const next: NetdiskSyncConfig = {
    ...cfg,
    syncDriveProvider: provider,
    groupId: switchingBetweenTwoDrives ? null : cfg.groupId,
    devices: switchingBetweenTwoDrives ? [] : cfg.devices,
  };
  saveNetdiskSyncConfig(next);
  if (switchingBetweenTwoDrives) {
    if (pendingPushTimer !== null) {
      clearTimeout(pendingPushTimer);
      pendingPushTimer = null;
    }
    updateSyncRuntimeMeta({
      lastVersion: 0,
      lastPulledAt: 0,
      lastSyncedAt: 0,
      dirty: false,
    });
  }
  return next;
}

export function getSyncGroupId(): string | null {
  return getNetdiskSyncConfig().groupId;
}

export function getLinkedDevices(): SyncedDeviceInfo[] {
  return getNetdiskSyncConfig().devices;
}

export function getOtherLinkedDevices(): SyncedDeviceInfo[] {
  const cfg = getNetdiskSyncConfig();
  return cfg.devices.filter((d) => d.deviceId !== cfg.deviceId);
}

/**
 * Returns true when this device is actively linked with at least one other device in its sync group.
 */
export function hasLinkedOtherDevices(): boolean {
  const cfg = getNetdiskSyncConfig();
  if (!cfg.groupId) return false;
  return cfg.devices.some((d) => d.deviceId !== cfg.deviceId);
}

/**
 * Returns true when this device belongs to an active netdisk sync group on a logged-in drive.
 */
export function isNetdiskSyncActive(): boolean {
  const cfg = getNetdiskSyncConfig();
  return Boolean(
    cfg.syncDriveProvider &&
      cfg.groupId &&
      isSyncDriveLoggedIn(cfg.syncDriveProvider)
  );
}

const DEFAULT_META: SyncRuntimeMeta = {
  syncSourcesEnabled: true,
  lastVersion: 0,
  lastPulledAt: 0,
  lastSyncedAt: 0,
  dirty: false,
};

export function getSyncRuntimeMeta(): SyncRuntimeMeta {
  try {
    const raw = localStorage.getItem(SYNC_STORAGE_KEYS.META);
    if (!raw) return { ...DEFAULT_META };
    const parsed = JSON.parse(raw) as Partial<SyncRuntimeMeta>;
    return {
      syncSourcesEnabled: parsed.syncSourcesEnabled !== false,
      lastVersion: Math.max(0, Math.round(Number(parsed.lastVersion) || 0)),
      lastPulledAt: Math.max(0, Math.round(Number(parsed.lastPulledAt) || 0)),
      lastSyncedAt: Math.max(0, Math.round(Number(parsed.lastSyncedAt) || 0)),
      dirty: Boolean(parsed.dirty),
    };
  } catch {
    return { ...DEFAULT_META };
  }
}

export function updateSyncRuntimeMeta(patch: Partial<SyncRuntimeMeta>): SyncRuntimeMeta {
  const next: SyncRuntimeMeta = {
    ...getSyncRuntimeMeta(),
    ...patch,
  };
  try {
    localStorage.setItem(SYNC_STORAGE_KEYS.META, JSON.stringify(next));
  } catch {
    // Ignore quota errors
  }
  dispatchSyncStatusChanged();
  return next;
}

export function setSyncSourcesPreference(enabled: boolean): void {
  updateSyncRuntimeMeta({ syncSourcesEnabled: enabled });
  if (enabled && isNetdiskSyncActive()) {
    scheduleSyncPush('toggle_sync_sources');
  }
}

// ---------------------------------------------------------------------------
// 6-Digit Pairing Code Validation, Formatting & Clock-Drift Anchoring
// ---------------------------------------------------------------------------

/**
 * Validates a 6-digit numeric pairing code (allows leading `0` such as `087309`,
 * rejects all-identical sequences like `000000`/`888888` and trivial `123456`/`654321`).
 */
export function isValidSixDigitPairingCode(code: string): boolean {
  if (!/^\d{6}$/.test(code)) return false;
  if (/^(\d)\1{5}$/.test(code)) return false;
  if (code === '123456' || code === '654321') return false;
  return true;
}

export function generateSixDigitPairingCode(): string {
  for (let attempt = 0; attempt < 64; attempt++) {
    const bytes = getRandomBytes(4);
    const val =
      ((bytes[0] << 24) | (bytes[1] << 16) | (bytes[2] << 8) | bytes[3]) >>> 0;
    const str = String(val % 1_000_000).padStart(6, '0');
    if (isValidSixDigitPairingCode(str)) {
      return str;
    }
  }
  return '087309';
}

export function formatSixDigitCode(code: string): string {
  const clean = code.replace(/\D+/g, '').slice(0, 6);
  if (clean.length <= 3) return clean;
  return `${clean.slice(0, 3)} ${clean.slice(3)}`;
}

export function normalizeClaimCodeInput(rawInput: string): string {
  const halfWidth = String(rawInput || '').replace(/[\uFF10-\uFF19]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0xfee0)
  );
  const trimmed = halfWidth.trim();
  const uriMatch = trimmed.match(/[?&]code=(\d{6})\b/i);
  if (uriMatch?.[1]) return uriMatch[1];
  const digitsOnly = trimmed.replace(/\D+/g, '');
  if (/^\d{6}$/.test(digitsOnly)) return digitsOnly;
  throw new Error('请输入有效的 6 位数字匹配码');
}

/**
 * Anchors pairing code expiration timestamp to the local clock so clock drift
 * never shows negative/expired or inflated countdowns (`[localNow + 1s, localNow + ttlSec]`).
 */
export function resolvePairingExpiresAtMs(
  remoteExpiresAt: unknown,
  localNow = Date.now(),
  ttlSec = PAIR_CODE_TTL_SEC
): number {
  const nowMs = Math.round(localNow);
  const ttlMs = Math.max(1000, Math.round(ttlSec * 1000));
  const localExpected = nowMs + ttlMs;
  const parsed = Number(remoteExpiresAt);
  const hasValidRemoteTs = Number.isFinite(parsed) && parsed > 0;
  const candidate =
    hasValidRemoteTs && Math.abs(Math.round(parsed) - localExpected) <= PAIR_CLOCK_SKEW_TOLERANCE_MS
      ? Math.round(parsed)
      : localExpected;
  return Math.min(localExpected, Math.max(nowMs + 1000, candidate));
}

// ---------------------------------------------------------------------------
// 3-Branch Source Compatibility Classifier
// ---------------------------------------------------------------------------

export function normalizeSyncSourceUrl(url?: string | null): string {
  return String(url || '')
    .trim()
    .replace(/\/+$/, '');
}

export type SyncSourceCompatibilityBranch = 'either_empty' | 'same_source' | 'conflict';

export function classifySyncSourceCompatibility(
  localSubs: { vodUrl?: string | null; liveUrl?: string | null },
  remoteSubs?: { vodUrl?: string | null; liveUrl?: string | null } | null
): SyncSourceCompatibilityBranch {
  const lVod = normalizeSyncSourceUrl(localSubs.vodUrl);
  const lLive = normalizeSyncSourceUrl(localSubs.liveUrl);
  const rVod = normalizeSyncSourceUrl(remoteSubs?.vodUrl);
  const rLive = normalizeSyncSourceUrl(remoteSubs?.liveUrl);

  const localEmpty = !lVod && !lLive;
  const remoteEmpty = !rVod && !rLive;
  if (localEmpty || remoteEmpty) {
    return 'either_empty';
  }

  if (lVod === rVod && (lLive === rLive || !lLive || !rLive)) {
    return 'same_source';
  }

  return 'conflict';
}

// ---------------------------------------------------------------------------
// SyncStateV2 Snapshot Building, LWW + Tombstone Merge & Local Application
// ---------------------------------------------------------------------------

function sanitizeSyncedHistoryItem(raw: Partial<SyncedHistoryItem>): SyncedHistoryItem | null {
  const title = String(raw.title || '').trim();
  const normKey = normalizeMediaTitle(raw.normKey || title) || String(raw.normKey || '').trim();
  if (!normKey || !title) return null;
  const rawEpUrl = String(raw.episodeUrl || '').trim();
  const episodeUrl = rawEpUrl && rawEpUrl.length <= 2048 ? rawEpUrl : undefined;
  const lineSiteKey = String(raw.lineSiteKey || '').trim() || undefined;
  return {
    normKey,
    title,
    poster: String(raw.poster || '').trim(),
    siteKey: String(raw.siteKey || '').trim(),
    siteName: String(raw.siteName || '').trim(),
    ...(lineSiteKey ? { lineSiteKey } : {}),
    vodId: String(raw.vodId || '').trim(),
    lineIndex: toInt(raw.lineIndex),
    lineName: String(raw.lineName || '').trim(),
    episodeIndex: toInt(raw.episodeIndex),
    episodeName: String(raw.episodeName || '').trim(),
    ...(episodeUrl ? { episodeUrl } : {}),
    positionSec: toInt(raw.positionSec),
    durationSec: toInt(raw.durationSec),
    updatedAt: toInt(raw.updatedAt, Date.now()),
    deleted: Boolean(raw.deleted),
  };
}

function sanitizeSyncedFollowItem(raw: Partial<SyncedFollowItem>): SyncedFollowItem | null {
  const title = String(raw.title || '').trim();
  const normKey = normalizeMediaTitle(raw.normKey || title) || String(raw.normKey || '').trim();
  if (!normKey || !title) return null;
  const knownMax = toInt(raw.knownMaxEpisode);
  const latestCount = Math.max(knownMax, toInt(raw.latestEpisodeCount));
  const addedAt = toInt(raw.addedAt, Date.now());
  const updatedAt = toInt(raw.updatedAt, addedAt);
  const preferredSiteKeys = Array.from(
    new Set(
      (Array.isArray(raw.preferredSiteKeys) ? raw.preferredSiteKeys : [])
        .map((s) => String(s || '').trim())
        .filter(Boolean)
    )
  ).slice(0, 8);
  return {
    normKey,
    title,
    poster: String(raw.poster || '').trim(),
    knownMaxEpisode: knownMax,
    latestEpisodeCount: latestCount,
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

function normalizeRemoteSyncState(raw: unknown): SyncStateV2 | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const now = Date.now();
  const rawSubs = obj.subscriptions as Partial<SyncedSubscriptions> | null | undefined;
  const subscriptions: SyncedSubscriptions | null =
    rawSubs && typeof rawSubs === 'object'
      ? {
          vodUrl: String(rawSubs.vodUrl || '').trim(),
          liveUrl: String(rawSubs.liveUrl || '').trim(),
          updatedAt: toInt(rawSubs.updatedAt, now),
        }
      : null;

  const history: SyncedHistoryItem[] = [];
  if (Array.isArray(obj.history)) {
    for (const item of obj.history) {
      const clean = sanitizeSyncedHistoryItem(item as Partial<SyncedHistoryItem>);
      if (clean) history.push(clean);
    }
  }

  const follows: SyncedFollowItem[] = [];
  if (Array.isArray(obj.follows)) {
    for (const item of obj.follows) {
      const clean = sanitizeSyncedFollowItem(item as Partial<SyncedFollowItem>);
      if (clean) follows.push(clean);
    }
  }

  const siteHealth: Record<string, SyncedSiteHealth> = {};
  if (obj.siteHealth && typeof obj.siteHealth === 'object') {
    for (const [k, v] of Object.entries(obj.siteHealth as Record<string, Partial<SyncedSiteHealth>>)) {
      if (!k || !v || typeof v !== 'object') continue;
      siteHealth[k] = {
        score: Math.max(0, Math.min(100, toInt(v.score, 78))),
        avgLatencyMs: toInt(v.avgLatencyMs),
        cooldownUntil: toInt(v.cooldownUntil),
        updatedAt: toInt(v.updatedAt),
      };
    }
  }

  return {
    schemaVersion: 2,
    groupId: String(obj.groupId || '').trim(),
    version: toInt(obj.version),
    updatedAt: toInt(obj.updatedAt, now),
    subscriptions,
    devices: mergeDeviceLists([obj.devices as Array<Partial<SyncedDeviceInfo>> | undefined], now),
    history: history.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_SYNC_HISTORY),
    follows: follows.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_SYNC_FOLLOWS),
    siteHealth,
  };
}

export function buildLocalSyncState(
  syncSources = getSyncRuntimeMeta().syncSourcesEnabled,
  now = Date.now(),
  overrides?: { groupId?: string; version?: number; devices?: SyncedDeviceInfo[] }
): SyncStateV2 {
  const cfg = getNetdiskSyncConfig();
  const meta = getSyncRuntimeMeta();
  const activeHistory = getWatchHistory();
  const tombstones = getWatchHistoryTombstones();
  const historyMap = new Map<string, SyncedHistoryItem>();

  for (const h of activeHistory) {
    const clean = sanitizeSyncedHistoryItem({
      normKey: normalizeMediaTitle(h.vod_name),
      title: h.vod_name,
      poster: h.vod_pic,
      siteKey: h.siteKey,
      siteName: h.siteName,
      lineSiteKey: h.lineSiteKey,
      vodId: h.vod_id,
      lineIndex: h.lineIndex,
      lineName: h.lineName,
      episodeIndex: h.episodeIndex,
      episodeName: h.episodeName,
      episodeUrl: h.episodeUrl,
      positionSec: h.positionSec,
      durationSec: h.durationSec,
      updatedAt: h.updatedAt,
      deleted: false,
    });
    if (!clean) continue;
    const prev = historyMap.get(clean.normKey);
    if (!prev || clean.updatedAt >= prev.updatedAt) {
      historyMap.set(clean.normKey, clean);
    }
  }

  for (const t of tombstones) {
    const clean = sanitizeSyncedHistoryItem(t);
    if (!clean) continue;
    const prev = historyMap.get(clean.normKey);
    if (!prev || clean.updatedAt > prev.updatedAt) {
      historyMap.set(clean.normKey, clean);
    }
  }

  const follows: SyncedFollowItem[] = [];
  for (const f of getAllFollowRecordsForSync()) {
    const clean = sanitizeSyncedFollowItem(f);
    if (clean) follows.push(clean);
  }

  const vodUrl = getActiveSubUrl().trim();
  const liveUrl = getActiveLiveUrl().trim();
  const subsUpdated = getSubscriptionsUpdatedAt() || (vodUrl || liveUrl ? Math.round(now) : 0);
  const subscriptions: SyncedSubscriptions | null =
    syncSources && (vodUrl || liveUrl || subsUpdated > 0)
      ? {
          vodUrl,
          liveUrl,
          updatedAt: Math.round(subsUpdated || now),
        }
      : null;

  const selfDevice = getLocalDeviceInfo(now);
  const devices = overrides?.devices
    ? mergeDeviceLists([overrides.devices], now)
    : mergeDeviceLists([cfg.devices, [selfDevice]], now);

  return {
    schemaVersion: 2,
    groupId: overrides?.groupId ?? cfg.groupId ?? '',
    version: overrides?.version ?? meta.lastVersion,
    updatedAt: Math.round(now),
    subscriptions,
    devices,
    history: Array.from(historyMap.values())
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_SYNC_HISTORY),
    follows: follows.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_SYNC_FOLLOWS),
    siteHealth: exportSyncedSiteHealth(),
  };
}

export function mergeSyncStates(
  local: SyncStateV2,
  remote: Partial<SyncStateV2> | null | undefined,
  syncSources = true
): SyncStateV2 {
  if (!remote || typeof remote !== 'object') {
    return local;
  }

  // 1. Watch History (LWW by normKey, honoring tombstones while preserving episodeUrl/lineSiteKey across versions)
  const historyMap = new Map<string, SyncedHistoryItem>();
  for (const rawItem of [...(local.history || []), ...(remote.history || [])]) {
    const item = sanitizeSyncedHistoryItem(rawItem);
    if (!item) continue;
    const prev = historyMap.get(item.normKey);
    if (!prev) {
      historyMap.set(item.normKey, item);
      continue;
    }
    const incomingWins =
      item.updatedAt > prev.updatedAt ||
      (item.updatedAt === prev.updatedAt && item.deleted && !prev.deleted);
    const winner = incomingWins ? item : prev;
    const loser = incomingWins ? prev : item;
    const sameEpisode =
      !winner.deleted &&
      !loser.deleted &&
      winner.siteKey === loser.siteKey &&
      winner.vodId === loser.vodId &&
      winner.episodeIndex === loser.episodeIndex;
    const mergedItem: SyncedHistoryItem = {
      ...winner,
      ...(winner.episodeUrl
        ? { episodeUrl: winner.episodeUrl }
        : sameEpisode && loser.episodeUrl
          ? { episodeUrl: loser.episodeUrl }
          : {}),
      ...(winner.lineSiteKey
        ? { lineSiteKey: winner.lineSiteKey }
        : sameEpisode && loser.lineSiteKey
          ? { lineSiteKey: loser.lineSiteKey }
          : {}),
    };
    historyMap.set(item.normKey, mergedItem);
  }

  // 2. Followed Series (LWW by normKey, honoring tombstones)
  const followMap = new Map<string, SyncedFollowItem>();
  for (const rawFollow of [...(local.follows || []), ...(remote.follows || [])]) {
    const item = sanitizeSyncedFollowItem(rawFollow);
    if (!item) continue;
    const prev = followMap.get(item.normKey);
    if (!prev || item.updatedAt > prev.updatedAt) {
      followMap.set(item.normKey, item);
    } else if (item.updatedAt === prev.updatedAt && item.deleted && !prev.deleted) {
      followMap.set(item.normKey, item);
    }
  }

  // 3. Site Health (LWW per siteKey)
  const siteHealth: Record<string, SyncedSiteHealth> = {};
  const allHealthEntries: Array<[string, SyncedSiteHealth]> = [
    ...Object.entries(local.siteHealth || {}),
    ...Object.entries(remote.siteHealth || {}),
  ];
  for (const [siteKey, rec] of allHealthEntries) {
    if (!siteKey || !rec || typeof rec !== 'object') continue;
    const cleanRec: SyncedSiteHealth = {
      score: Math.max(0, Math.min(100, toInt(rec.score, 78))),
      avgLatencyMs: toInt(rec.avgLatencyMs),
      cooldownUntil: toInt(rec.cooldownUntil),
      updatedAt: toInt(rec.updatedAt),
    };
    const existing = siteHealth[siteKey];
    if (!existing || cleanRec.updatedAt > existing.updatedAt) {
      siteHealth[siteKey] = cleanRec;
    }
  }

  // 4. Subscriptions (preserving non-empty URL over empty URL from a freshly booted device)
  let mergedSubs: SyncedSubscriptions | null = null;
  if (syncSources) {
    const lSub = local.subscriptions || null;
    const rSub = remote.subscriptions || null;
    if (lSub && rSub) {
      const lVod = (lSub.vodUrl || '').trim();
      const rVod = (rSub.vodUrl || '').trim();
      const lLive = (lSub.liveUrl || '').trim();
      const rLive = (rSub.liveUrl || '').trim();
      const lTs = toInt(lSub.updatedAt);
      const rTs = toInt(rSub.updatedAt);

      const mergedVod =
        lVod && !rVod ? lVod : !lVod && rVod ? rVod : rTs > lTs ? rVod : lVod;
      const mergedLive =
        lLive && !rLive ? lLive : !lLive && rLive ? rLive : rTs > lTs ? rLive : lLive;
      const mergedSubTs = Math.max(lTs, rTs) || Date.now();

      if (mergedVod || mergedLive || mergedSubTs > 0) {
        mergedSubs = {
          vodUrl: mergedVod,
          liveUrl: mergedLive,
          updatedAt: mergedSubTs,
        };
      }
    } else {
      const only = rSub || lSub;
      if (only) {
        mergedSubs = {
          vodUrl: (only.vodUrl || '').trim(),
          liveUrl: (only.liveUrl || '').trim(),
          updatedAt: toInt(only.updatedAt, Date.now()),
        };
      }
    }
  } else if (local.subscriptions) {
    mergedSubs = {
      vodUrl: (local.subscriptions.vodUrl || '').trim(),
      liveUrl: (local.subscriptions.liveUrl || '').trim(),
      updatedAt: toInt(local.subscriptions.updatedAt, Date.now()),
    };
  }

  const now = Date.now();
  const mergedUpdatedAt = Math.max(toInt(local.updatedAt), toInt(remote.updatedAt), now);
  const mergedGroupId = String(remote.groupId || local.groupId || '').trim();
  const mergedVersion = Math.max(toInt(local.version), toInt(remote.version));
  const mergedDevices = mergeDeviceLists([remote.devices, local.devices], now);

  return {
    schemaVersion: 2,
    groupId: mergedGroupId,
    version: mergedVersion,
    updatedAt: Math.round(mergedUpdatedAt),
    subscriptions: mergedSubs,
    devices: mergedDevices,
    history: Array.from(historyMap.values())
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_SYNC_HISTORY),
    follows: Array.from(followMap.values())
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_SYNC_FOLLOWS),
    siteHealth,
  };
}

export function applyMergedSyncStateToLocal(
  merged: SyncStateV2,
  syncSources = true,
  options: { forceBroadcastVodAndLive?: boolean } = {}
): AppliedSyncDiff {
  const prevHistoryByKey = new Map<string, WatchHistoryItem>();
  for (const h of getWatchHistory()) {
    prevHistoryByKey.set(`${h.siteKey}::${h.vod_id}`, h);
  }

  const activeHistory: WatchHistoryItem[] = [];
  const tombstones: WatchHistoryTombstone[] = [];

  for (const item of merged.history) {
    if (item.deleted) {
      tombstones.push({
        ...item,
        deleted: true,
      });
    } else {
      const id = `${item.siteKey}::${item.vodId}`;
      const prev = prevHistoryByKey.get(id);
      const samePrevEp = Boolean(prev && prev.episodeIndex === item.episodeIndex);
      activeHistory.push({
        id,
        vod_id: item.vodId,
        vod_name: item.title,
        vod_pic: item.poster,
        siteKey: item.siteKey,
        siteName: item.siteName,
        ...(item.lineSiteKey || (samePrevEp && prev?.lineSiteKey)
          ? { lineSiteKey: item.lineSiteKey || prev?.lineSiteKey }
          : {}),
        lineIndex: item.lineIndex,
        lineName: item.lineName,
        episodeIndex: item.episodeIndex,
        episodeName: item.episodeName,
        episodeUrl: item.episodeUrl || (samePrevEp ? prev?.episodeUrl : '') || '',
        positionSec: item.positionSec,
        durationSec: item.durationSec,
        updatedAt: item.updatedAt,
      });
    }
  }
  replaceWatchHistoryFromSync(activeHistory, tombstones);

  const followRecords: FollowSeriesItem[] = merged.follows.map((f) => ({
    ...f,
    deleted: Boolean(f.deleted),
  }));
  replaceAllFollowRecordsFromSync(followRecords);

  mergeSyncedSiteHealth(merged.siteHealth);

  let vodUrlChangedTo: string | undefined;
  let liveUrlChangedTo: string | undefined;

  if (syncSources && (merged.subscriptions || options.forceBroadcastVodAndLive)) {
    const curVod = getActiveSubUrl().trim();
    const curLive = getActiveLiveUrl().trim();
    const nextVod = (merged.subscriptions?.vodUrl || '').trim();
    const nextLive = (merged.subscriptions?.liveUrl || '').trim();
    const subTs = merged.subscriptions?.updatedAt;

    if (options.forceBroadcastVodAndLive) {
      setActiveSubUrl(nextVod, { fromSync: true, updatedAt: subTs });
      if (nextVod) upsertSavedSubscription(nextVod);
      vodUrlChangedTo = nextVod;

      setActiveLiveUrl(nextLive, { fromSync: true, updatedAt: subTs });
      if (nextLive) upsertSavedLiveUrl(nextLive);
      liveUrlChangedTo = nextLive;
    } else {
      if (nextVod && normalizeSyncSourceUrl(nextVod) !== normalizeSyncSourceUrl(curVod)) {
        setActiveSubUrl(nextVod, { fromSync: true, updatedAt: subTs });
        upsertSavedSubscription(nextVod);
        vodUrlChangedTo = nextVod;
      }
      if (
        normalizeSyncSourceUrl(nextLive) !== normalizeSyncSourceUrl(curLive) &&
        (nextLive || toInt(subTs) > getSubscriptionsUpdatedAt())
      ) {
        setActiveLiveUrl(nextLive, { fromSync: true, updatedAt: subTs });
        if (nextLive) upsertSavedLiveUrl(nextLive);
        liveUrlChangedTo = nextLive;
      }
    }
  }

  const diff: AppliedSyncDiff = {
    vodUrlChangedTo,
    liveUrlChangedTo,
    historyCount: activeHistory.length,
    followsCount: followRecords.filter((f) => !f.deleted).length,
  };

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('tvbox-sync-state-applied', { detail: diff }));
  }

  return diff;
}

// ---------------------------------------------------------------------------
// Netdisk JSON Helpers
// ---------------------------------------------------------------------------

function resolveRequiredProvider(options?: NetdiskSyncCallOptions): SyncDriveProvider {
  const provider = options?.provider ?? getSyncDriveProvider();
  if (!provider) {
    throw new Error('请先选择用于多端同步的网盘');
  }
  if (!options?.adapter && !isSyncDriveLoggedIn(provider)) {
    throw new Error(`请先登录${getSyncDriveLabel(provider)}`);
  }
  return provider;
}

function getStorageAdapter(options?: NetdiskSyncCallOptions): NetdiskSyncFileAdapter {
  return options?.adapter ?? getActiveNetdiskSyncStorageAdapter();
}

async function readRemoteStateJson(
  provider: SyncDriveProvider,
  options?: NetdiskSyncCallOptions
): Promise<SyncStateV2 | null> {
  const adapter = getStorageAdapter(options);
  const rawText = await adapter.readJsonFile(provider, SYNC_STATE_FILE_NAME, options);
  if (!rawText || !rawText.trim()) return null;
  try {
    const parsed = JSON.parse(rawText);
    const normalized = normalizeRemoteSyncState(parsed);
    if (!normalized) {
      throw new Error('[SYNC_CORRUPTED] 网盘同步状态文件格式异常');
    }
    return normalized;
  } catch (err) {
    if (err instanceof Error && err.message.includes('[SYNC_CORRUPTED]')) {
      throw err;
    }
    throw new Error('[SYNC_CORRUPTED] 网盘同步状态文件解析失败');
  }
}

async function writeRemoteStateJson(
  provider: SyncDriveProvider,
  state: SyncStateV2,
  options?: NetdiskSyncCallOptions
): Promise<void> {
  const adapter = getStorageAdapter(options);
  await adapter.writeJsonFile(provider, SYNC_STATE_FILE_NAME, JSON.stringify(state), options);
}

async function deleteRemoteSyncFile(
  provider: SyncDriveProvider,
  fileName: string,
  options?: NetdiskSyncCallOptions
): Promise<void> {
  const adapter = getStorageAdapter(options);
  if (adapter.deleteJsonFile) {
    await adapter.deleteJsonFile(provider, fileName, options);
  } else {
    await adapter.writeJsonFile(provider, fileName, '', options);
  }
}

async function wipeRemoteSyncData(
  provider: SyncDriveProvider,
  options?: NetdiskSyncCallOptions
): Promise<void> {
  const adapter = getStorageAdapter(options);
  if (adapter.deleteAllSyncFiles) {
    await adapter.deleteAllSyncFiles(provider, options);
  } else {
    await Promise.all([
      adapter.writeJsonFile(provider, SYNC_STATE_FILE_NAME, '', options).catch(() => {}),
      adapter.writeJsonFile(provider, SYNC_PAIR_FILE_NAME, '', options).catch(() => {}),
      adapter.writeJsonFile(provider, SYNC_AI_VAULT_FILE_NAME, '', options).catch(() => {}),
    ]);
  }
}

async function readRemotePairJson(
  provider: SyncDriveProvider,
  options?: NetdiskSyncCallOptions
): Promise<PairingCodeRecord | null> {
  const adapter = getStorageAdapter(options);
  const rawText = await adapter.readJsonFile(provider, SYNC_PAIR_FILE_NAME, options);
  if (!rawText || !rawText.trim()) return null;
  try {
    const parsed = JSON.parse(rawText) as Partial<PairingCodeRecord>;
    if (!parsed || typeof parsed.groupId !== 'string') {
      return null;
    }
    const rawCode = typeof parsed.code === 'string' ? parsed.code.trim() : '';
    const codeVerifier =
      typeof parsed.codeVerifier === 'string' && parsed.codeVerifier.trim()
        ? parsed.codeVerifier.trim()
        : undefined;
    if (!rawCode && !codeVerifier) {
      return null;
    }
    return {
      code: rawCode,
      groupId: parsed.groupId.trim(),
      hostDeviceId: String(parsed.hostDeviceId || '').trim(),
      hostDeviceName: String(parsed.hostDeviceName || '').trim() || '其他设备',
      hostPlatform: normalizeDevicePlatform(parsed.hostPlatform, 'web'),
      createdAt: toInt(parsed.createdAt),
      expiresAt: toInt(parsed.expiresAt),
      claimedByDeviceId: parsed.claimedByDeviceId ?? null,
      claimedAt: parsed.claimedAt ? toInt(parsed.claimedAt) : null,
      ...(typeof parsed.sessionId === 'string' && parsed.sessionId.trim()
        ? { sessionId: parsed.sessionId.trim() }
        : {}),
      ...(typeof parsed.pairSalt === 'string' && parsed.pairSalt.trim()
        ? { pairSalt: parsed.pairSalt.trim() }
        : {}),
      ...(typeof parsed.hostSignPublicKey === 'string' && parsed.hostSignPublicKey.trim()
        ? { hostSignPublicKey: parsed.hostSignPublicKey.trim() }
        : {}),
      ...(typeof parsed.hostEncPublicKey === 'string' && parsed.hostEncPublicKey.trim()
        ? { hostEncPublicKey: parsed.hostEncPublicKey.trim() }
        : {}),
      ...(codeVerifier ? { codeVerifier } : {}),
      ...(typeof parsed.hostSignature === 'string' && parsed.hostSignature.trim()
        ? { hostSignature: parsed.hostSignature.trim() }
        : {}),
      ...(typeof parsed.claimerSignPublicKey === 'string' && parsed.claimerSignPublicKey.trim()
        ? { claimerSignPublicKey: parsed.claimerSignPublicKey.trim() }
        : {}),
      ...(typeof parsed.claimerEncPublicKey === 'string' && parsed.claimerEncPublicKey.trim()
        ? { claimerEncPublicKey: parsed.claimerEncPublicKey.trim() }
        : {}),
      ...(typeof parsed.claimerCodeProof === 'string' && parsed.claimerCodeProof.trim()
        ? { claimerCodeProof: parsed.claimerCodeProof.trim() }
        : {}),
      ...(parsed.claimerDelegation && typeof parsed.claimerDelegation === 'object'
        ? { claimerDelegation: parsed.claimerDelegation }
        : {}),
    };
  } catch {
    return null;
  }
}

async function writeRemotePairJson(
  provider: SyncDriveProvider,
  record: PairingCodeRecord,
  options?: NetdiskSyncCallOptions
): Promise<void> {
  const adapter = getStorageAdapter(options);
  await adapter.writeJsonFile(provider, SYNC_PAIR_FILE_NAME, JSON.stringify(record), options);
}

async function readRemoteAiVaultJson(
  provider: SyncDriveProvider,
  options?: NetdiskSyncCallOptions
): Promise<AiKeyVaultV1 | null> {
  const adapter = getStorageAdapter(options);
  const rawText = await adapter.readJsonFile(provider, SYNC_AI_VAULT_FILE_NAME, options);
  if (!rawText || !rawText.trim()) return null;
  try {
    return normalizeAiKeyVault(JSON.parse(rawText));
  } catch {
    return null;
  }
}

async function writeRemoteAiVaultJson(
  provider: SyncDriveProvider,
  vault: AiKeyVaultV1,
  options?: NetdiskSyncCallOptions
): Promise<void> {
  const adapter = getStorageAdapter(options);
  await adapter.writeJsonFile(provider, SYNC_AI_VAULT_FILE_NAME, JSON.stringify(vault), options);
}

export const AI_CONFIG_CHANGED_EVENT = 'tvbox-ai-config-changed';

function dispatchAiConfigChanged(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(AI_CONFIG_CHANGED_EVENT));
  }
}

async function verifyRemotePairCodeOrThrow(
  pairRecord: PairingCodeRecord,
  enteredCode: string
): Promise<'v3_crypto' | 'v2_legacy'> {
  if (pairRecord.codeVerifier) {
    if (
      !pairRecord.sessionId ||
      !pairRecord.pairSalt ||
      !pairRecord.hostSignPublicKey ||
      !pairRecord.hostEncPublicKey ||
      !pairRecord.hostSignature ||
      !isValidP256UncompressedPublicKey(pairRecord.hostSignPublicKey) ||
      !isValidP256UncompressedPublicKey(pairRecord.hostEncPublicKey)
    ) {
      throw new Error('匹配码安全凭证不完整，请在另一台设备重新获取');
    }
    const offerMsg = buildPairOfferSignMessage({
      sessionId: pairRecord.sessionId,
      pairSalt: pairRecord.pairSalt,
      groupId: pairRecord.groupId,
      hostDeviceId: pairRecord.hostDeviceId,
      hostSignPublicKey: pairRecord.hostSignPublicKey,
      hostEncPublicKey: pairRecord.hostEncPublicKey,
      codeVerifier: pairRecord.codeVerifier,
      expiresAt: pairRecord.expiresAt,
    });
    const sigOk = await verifySignatureP256(
      pairRecord.hostSignPublicKey,
      offerMsg,
      pairRecord.hostSignature
    );
    if (!sigOk) {
      throw new Error('匹配码数字签名校验失败，请在另一台设备重新获取');
    }
    const derivedVerifier = await derivePairCodeVerifierHex({
      code: enteredCode,
      pairSalt: pairRecord.pairSalt,
      groupId: pairRecord.groupId,
      hostDeviceId: pairRecord.hostDeviceId,
      hostSignPublicKey: pairRecord.hostSignPublicKey,
      hostEncPublicKey: pairRecord.hostEncPublicKey,
    });
    if (!constantTimeEqualHex(derivedVerifier, pairRecord.codeVerifier)) {
      throw new Error('匹配码不正确，请核对另一台设备显示的 6 位数字');
    }
    return 'v3_crypto';
  }

  if (pairRecord.code !== enteredCode) {
    throw new Error('匹配码不正确，请核对另一台设备显示的 6 位数字');
  }
  return 'v2_legacy';
}

async function buildClaimerCryptoFields(
  pairRecord: PairingCodeRecord,
  enteredCode: string | undefined,
  selfDevice: SyncedDeviceInfo,
  now: number
): Promise<{
  claimerPatch: Partial<PairingCodeRecord>;
  extraDevices: VaultDevicePublicEntry[];
  extraDelegations: DeviceTrustDelegation[];
}> {
  if (
    !enteredCode ||
    !pairRecord.codeVerifier ||
    !pairRecord.sessionId ||
    !pairRecord.pairSalt ||
    !pairRecord.hostSignPublicKey ||
    !pairRecord.hostEncPublicKey
  ) {
    return { claimerPatch: {}, extraDevices: [], extraDelegations: [] };
  }
  const selfIdentity = await getOrCreateLocalDeviceCryptoIdentity(selfDevice.deviceId, now);
  const proofKeyHex = await derivePairProofKeyHex({
    code: enteredCode,
    pairSalt: pairRecord.pairSalt,
    sessionId: pairRecord.sessionId,
  });
  const claimerCodeProof = await computePairClaimProofHex({
    proofKeyHex,
    sessionId: pairRecord.sessionId,
    groupId: pairRecord.groupId,
    hostDeviceId: pairRecord.hostDeviceId,
    hostSignPublicKey: pairRecord.hostSignPublicKey,
    claimerDeviceId: selfDevice.deviceId,
    claimerSignPublicKey: selfIdentity.signPublicKey,
    claimerEncPublicKey: selfIdentity.encPublicKey,
  });
  const claimerDelegation = await createTrustDelegation({
    groupId: pairRecord.groupId,
    issuerIdentity: selfIdentity,
    subjectDeviceId: pairRecord.hostDeviceId,
    subjectSignPublicKey: pairRecord.hostSignPublicKey,
    subjectEncPublicKey: pairRecord.hostEncPublicKey,
    issuedAt: now,
  });

  return {
    claimerPatch: {
      code: '',
      claimerSignPublicKey: selfIdentity.signPublicKey,
      claimerEncPublicKey: selfIdentity.encPublicKey,
      claimerCodeProof,
      claimerDelegation,
    },
    extraDevices: [
      {
        deviceId: pairRecord.hostDeviceId,
        deviceName: pairRecord.hostDeviceName,
        platform: pairRecord.hostPlatform,
        signPublicKey: pairRecord.hostSignPublicKey,
        encPublicKey: pairRecord.hostEncPublicKey,
        addedAt: pairRecord.createdAt || now,
      },
      {
        deviceId: selfDevice.deviceId,
        deviceName: selfDevice.name,
        platform: selfDevice.platform,
        signPublicKey: selfIdentity.signPublicKey,
        encPublicKey: selfIdentity.encPublicKey,
        addedAt: now,
      },
    ],
    extraDelegations: [claimerDelegation],
  };
}

async function tryFinalizePendingHostPairClaim(
  provider: SyncDriveProvider,
  groupId: string,
  selfDevice: SyncedDeviceInfo,
  preloadedPairRecord: PairingCodeRecord | null,
  knownDevices: SyncedDeviceInfo[],
  now: number,
  options?: NetdiskSyncCallOptions
): Promise<{
  extraDevices: VaultDevicePublicEntry[];
  extraDelegations: DeviceTrustDelegation[];
} | null> {
  const activeSecret = loadActiveHostPairSecret(selfDevice.deviceId);
  if (!activeSecret || activeSecret.groupId !== groupId) {
    return null;
  }

  const pairRecord =
    preloadedPairRecord ?? (await readRemotePairJson(provider, options).catch(() => null));
  if (
    !pairRecord ||
    pairRecord.sessionId !== activeSecret.sessionId ||
    !pairRecord.claimedByDeviceId ||
    pairRecord.claimedByDeviceId === selfDevice.deviceId
  ) {
    return null;
  }

  // Strictly single-use: burn the local pairing proof secret immediately upon seeing a claim
  clearActiveHostPairSecret(selfDevice.deviceId);

  if (
    !pairRecord.claimerSignPublicKey ||
    !pairRecord.claimerEncPublicKey ||
    !pairRecord.claimerCodeProof ||
    !pairRecord.claimerDelegation ||
    !isValidP256UncompressedPublicKey(pairRecord.claimerSignPublicKey) ||
    !isValidP256UncompressedPublicKey(pairRecord.claimerEncPublicKey)
  ) {
    return null;
  }

  const expectedProof = await computePairClaimProofHex({
    proofKeyHex: activeSecret.proofKeyHex,
    sessionId: activeSecret.sessionId,
    groupId: activeSecret.groupId,
    hostDeviceId: selfDevice.deviceId,
    hostSignPublicKey: activeSecret.hostSignPublicKey,
    claimerDeviceId: pairRecord.claimedByDeviceId,
    claimerSignPublicKey: pairRecord.claimerSignPublicKey,
    claimerEncPublicKey: pairRecord.claimerEncPublicKey,
  });
  if (!constantTimeEqualHex(expectedProof, pairRecord.claimerCodeProof)) {
    return null;
  }

  const del = pairRecord.claimerDelegation;
  if (
    del.groupId !== groupId ||
    del.issuerDeviceId !== pairRecord.claimedByDeviceId ||
    del.issuerSignPublicKey !== pairRecord.claimerSignPublicKey ||
    del.subjectDeviceId !== selfDevice.deviceId ||
    del.subjectSignPublicKey !== activeSecret.hostSignPublicKey ||
    !(await verifyTrustDelegation(del))
  ) {
    return null;
  }

  const selfIdentity = await getOrCreateLocalDeviceCryptoIdentity(selfDevice.deviceId, now);
  const hostDelegation = await createTrustDelegation({
    groupId,
    issuerIdentity: selfIdentity,
    subjectDeviceId: pairRecord.claimedByDeviceId,
    subjectSignPublicKey: pairRecord.claimerSignPublicKey,
    subjectEncPublicKey: pairRecord.claimerEncPublicKey,
    issuedAt: now,
  });

  const matchedPeer = knownDevices.find((d) => d.deviceId === pairRecord.claimedByDeviceId);

  return {
    extraDevices: [
      {
        deviceId: selfDevice.deviceId,
        deviceName: selfDevice.name,
        platform: selfDevice.platform,
        signPublicKey: selfIdentity.signPublicKey,
        encPublicKey: selfIdentity.encPublicKey,
        addedAt: now,
      },
      {
        deviceId: pairRecord.claimedByDeviceId,
        deviceName: matchedPeer?.name || '已关联设备',
        platform: matchedPeer?.platform || 'web',
        signPublicKey: pairRecord.claimerSignPublicKey,
        encPublicKey: pairRecord.claimerEncPublicKey,
        addedAt: pairRecord.claimedAt || now,
      },
    ],
    extraDelegations: [hostDelegation, del],
  };
}

const PENDING_VAULT_BOOTSTRAP_STORAGE_KEY = 'auv_pending_vault_bootstrap_v1';

interface PendingVaultPeerBootstrap {
  groupId: string;
  devices: VaultDevicePublicEntry[];
  delegations: DeviceTrustDelegation[];
}

function loadPendingVaultBootstrap(groupId: string): PendingVaultPeerBootstrap | null {
  try {
    const raw = localStorage.getItem(PENDING_VAULT_BOOTSTRAP_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PendingVaultPeerBootstrap;
    if (!parsed || parsed.groupId !== groupId) return null;
    return {
      groupId: parsed.groupId,
      devices: Array.isArray(parsed.devices) ? parsed.devices : [],
      delegations: Array.isArray(parsed.delegations) ? parsed.delegations : [],
    };
  } catch {
    return null;
  }
}

function savePendingVaultBootstrap(
  groupId: string,
  devices: VaultDevicePublicEntry[],
  delegations: DeviceTrustDelegation[]
): void {
  if (!groupId || (!devices.length && !delegations.length)) return;
  try {
    const prev = loadPendingVaultBootstrap(groupId);
    const mergedDevices = prev ? mergeVaultDevices(prev.devices, devices) : devices;
    const mergedDelegations = prev
      ? mergeVaultDelegations(prev.delegations, delegations)
      : delegations;
    localStorage.setItem(
      PENDING_VAULT_BOOTSTRAP_STORAGE_KEY,
      JSON.stringify({
        groupId,
        devices: mergedDevices,
        delegations: mergedDelegations,
      } satisfies PendingVaultPeerBootstrap)
    );
  } catch {
    // ignore storage quota error
  }
}

function clearPendingVaultBootstrap(): void {
  try {
    localStorage.removeItem(PENDING_VAULT_BOOTSTRAP_STORAGE_KEY);
  } catch {
    // ignore
  }
}

async function syncAiKeyVaultInternal(
  provider: SyncDriveProvider,
  groupId: string,
  selfDevice: SyncedDeviceInfo,
  options: NetdiskSyncCallOptions & {
    extraDevices?: VaultDevicePublicEntry[];
    extraDelegations?: DeviceTrustDelegation[];
    forcePushLocalConfig?: boolean;
  } = {}
): Promise<AiKeyVaultV1 | null> {
  if (!groupId || options.signal?.aborted) return null;
  const now = Date.now();
  const selfIdentity = await getOrCreateLocalDeviceCryptoIdentity(selfDevice.deviceId, now);
  let localConfig = await loadLocalEncryptedAiConfig(selfIdentity);

  const remoteRaw = await readRemoteAiVaultJson(provider, options);
  if (options.signal?.aborted) return null;

  const remoteVault =
    remoteRaw && remoteRaw.groupId === groupId ? remoteRaw : null;

  const pendingBootstrap = loadPendingVaultBootstrap(groupId);
  const combinedExtraDevices = [
    ...(options.extraDevices ?? []),
    ...(pendingBootstrap?.devices ?? []),
  ];
  const combinedExtraDelegations = [
    ...(options.extraDelegations ?? []),
    ...(pendingBootstrap?.delegations ?? []),
  ];

  const hasExtraTrust =
    combinedExtraDevices.length > 0 || combinedExtraDelegations.length > 0;

  // Fast exit: no AI vault on Netdisk, no local AI key, and no new pairing delegations to record
  if (!remoteVault && !localConfig && !hasExtraTrust) {
    return null;
  }

  const selfEntry: VaultDevicePublicEntry = {
    deviceId: selfDevice.deviceId,
    deviceName: selfDevice.name,
    platform: selfDevice.platform,
    signPublicKey: selfIdentity.signPublicKey,
    encPublicKey: selfIdentity.encPublicKey,
    addedAt: now,
  };

  const baseVault = remoteVault ?? createEmptyAiKeyVault(groupId, now);
  const mergedDevices = mergeVaultDevices(baseVault.devices, [
    selfEntry,
    ...combinedExtraDevices,
  ]);
  const mergedDelegations = mergeVaultDelegations(
    baseVault.delegations,
    combinedExtraDelegations
  );
  const mergedRevocations = await pruneSupersededRevocations(
    baseVault.revocations,
    combinedExtraDelegations
  );

  const trustedPeers = await resolveTrustedPeersFromSelf({
    groupId,
    selfIdentity,
    delegations: mergedDelegations,
    revocations: mergedRevocations,
  });
  const trustedSignKeys = new Set<string>(
    Array.from(trustedPeers.values()).map((p) => p.signPublicKey)
  );

  // 1. Check valid signed clearNotice from a trusted peer
  let validClearAt = 0;
  let validClearNotice = baseVault.clearNotice;
  if (
    baseVault.clearNotice &&
    (await verifySignedAiClearNotice(baseVault.clearNotice, groupId, trustedSignKeys))
  ) {
    validClearAt = baseVault.clearNotice.clearedAt;
  } else {
    validClearNotice = null;
  }

  // 2. Check remote encrypted envelope addressed to THIS device and signed by a trusted peer
  let remoteDecrypted: AiProviderConfig | null = null;
  const selfRemoteEnvelope = baseVault.envelopes[selfDevice.deviceId];
  if (selfRemoteEnvelope) {
    remoteDecrypted = await openAiConfigEnvelope({
      groupId,
      recipientIdentity: selfIdentity,
      envelope: selfRemoteEnvelope,
      trustedSignPublicKeys: trustedSignKeys,
    });
  }

  // 3. Reconcile local vs remote config & clearNotice by timestamp
  let effectiveConfig: AiProviderConfig | null = localConfig;
  let localChanged = false;

  if (remoteDecrypted && remoteDecrypted.updatedAt > validClearAt) {
    if (!effectiveConfig || remoteDecrypted.updatedAt > effectiveConfig.updatedAt) {
      effectiveConfig = remoteDecrypted;
      await saveLocalEncryptedAiConfig(selfIdentity, remoteDecrypted);
      localConfig = remoteDecrypted;
      localChanged = true;
    }
  }

  if (validClearAt > 0 && (!effectiveConfig || validClearAt >= effectiveConfig.updatedAt)) {
    if (localConfig) {
      clearLocalEncryptedAiConfig(selfIdentity.deviceId);
      localConfig = null;
      localChanged = true;
    }
    effectiveConfig = null;
  }

  if (localChanged) {
    dispatchAiConfigChanged();
  }

  // 4. Determine whether we need to seal missing/updated envelopes for verified trusted peers or write new delegations
  let shouldWriteVault = hasExtraTrust || (!remoteVault && Boolean(effectiveConfig));
  const nextEnvelopes: Record<string, EncryptedAiKeyEnvelope> = {
    ...baseVault.envelopes,
  };
  let nextConfigUpdatedAt = baseVault.configUpdatedAt;
  let nextConfigAuthorId = baseVault.configAuthorDeviceId;

  if (effectiveConfig && effectiveConfig.updatedAt > validClearAt) {
    const isNewerConfig =
      Boolean(options.forcePushLocalConfig) ||
      effectiveConfig.updatedAt > baseVault.configUpdatedAt;

    if (isNewerConfig) {
      // Strictly seal ONLY for verified trustedPeers reachable from self's signature root!
      for (const key of Object.keys(nextEnvelopes)) {
        delete nextEnvelopes[key];
      }
      for (const peer of trustedPeers.values()) {
        nextEnvelopes[peer.deviceId] = await sealAiConfigEnvelope({
          groupId,
          authorIdentity: selfIdentity,
          recipientDeviceId: peer.deviceId,
          recipientEncPublicKey: peer.encPublicKey,
          config: effectiveConfig,
          now: effectiveConfig.updatedAt,
        });
      }
      nextConfigUpdatedAt = effectiveConfig.updatedAt;
      nextConfigAuthorId = selfIdentity.deviceId;
      validClearNotice = null;
      shouldWriteVault = true;
    } else {
      // Same or older config version: automatically heal any verified trusted peer (e.g. transitive Tablet) missing an up-to-date envelope!
      for (const peer of trustedPeers.values()) {
        const existingEnv = nextEnvelopes[peer.deviceId];
        if (
          !existingEnv ||
          existingEnv.recipientEncPublicKey !== peer.encPublicKey ||
          existingEnv.updatedAt < effectiveConfig.updatedAt
        ) {
          nextEnvelopes[peer.deviceId] = await sealAiConfigEnvelope({
            groupId,
            authorIdentity: selfIdentity,
            recipientDeviceId: peer.deviceId,
            recipientEncPublicKey: peer.encPublicKey,
            config: effectiveConfig,
            now: effectiveConfig.updatedAt,
          });
          if (effectiveConfig.updatedAt > nextConfigUpdatedAt) {
            nextConfigUpdatedAt = effectiveConfig.updatedAt;
            nextConfigAuthorId = selfIdentity.deviceId;
          }
          shouldWriteVault = true;
        }
      }
    }
  }

  const nextVault: AiKeyVaultV1 = {
    schemaVersion: 1,
    groupId,
    version: shouldWriteVault ? baseVault.version + 1 : baseVault.version,
    updatedAt: shouldWriteVault ? now : baseVault.updatedAt,
    configUpdatedAt: nextConfigUpdatedAt,
    configAuthorDeviceId: nextConfigAuthorId,
    clearNotice: validClearNotice,
    devices: mergedDevices,
    delegations: mergedDelegations,
    revocations: mergedRevocations,
    envelopes: nextEnvelopes,
  };

  if (shouldWriteVault) {
    await writeRemoteAiVaultJson(provider, nextVault, options);
  }
  if (pendingBootstrap) {
    clearPendingVaultBootstrap();
  }

  return nextVault;
}

function stateDataFingerprint(state: SyncStateV2): string {
  return JSON.stringify({
    subscriptions: state.subscriptions,
    devices: state.devices.map((d) => ({
      deviceId: d.deviceId,
      name: d.name,
      platform: d.platform,
    })),
    history: state.history,
    follows: state.follows,
    siteHealth: state.siteHealth,
  });
}

const PAIR_RELAY_ORIGINS = [
  'https://auvtv.bbroot.com',
  'https://auvbox.bbroot.com',
  'https://auvtv.ccwu.cc',
] as const;

interface RelayClaimPayload {
  claimerDevice: SyncedDeviceInfo;
  claimerSignPublicKey: string;
  claimerEncPublicKey: string;
  claimerCodeProof: string;
  claimerDelegation: DeviceTrustDelegation;
  claimerEncryptedBundle: EncryptedPairBootstrapEnvelope;
  claimedAt: number;
}

interface RelayFulfillPayload {
  hostDevice: SyncedDeviceInfo;
  hostSignPublicKey: string;
  hostEncPublicKey: string;
  hostDelegation: DeviceTrustDelegation;
  hostEncryptedBundle: EncryptedPairBootstrapEnvelope;
  fulfilledAt: number;
}

function extractBootstrapCredentials(creds: CloudDriveCredentials): BootstrapCloudCredentials | null {
  const clean: BootstrapCloudCredentials = {
    quarkCookie: (creds.quarkCookie || '').trim(),
    quarkNickname: (creds.quarkNickname || '').trim() || null,
    ucCookie: (creds.ucCookie || '').trim(),
    ucNickname: (creds.ucNickname || '').trim() || null,
    aliRefreshToken: (creds.aliRefreshToken || '').trim(),
    aliNickname: (creds.aliNickname || '').trim() || null,
    baiduCookie: (creds.baiduCookie || '').trim(),
    baiduNickname: (creds.baiduNickname || '').trim() || null,
    pan123Token: (creds.pan123Token || '').trim(),
    pan123Nickname: (creds.pan123Nickname || '').trim() || null,
    biliCookie: (creds.biliCookie || '').trim(),
    biliNickname: (creds.biliNickname || '').trim() || null,
  };
  const anyLoggedIn = Boolean(
    clean.quarkCookie ||
      clean.ucCookie ||
      clean.aliRefreshToken ||
      clean.baiduCookie ||
      clean.pan123Token ||
      clean.biliCookie
  );
  return anyLoggedIn ? clean : null;
}

function mergeBootstrapCredentialsIntoLocal(
  incoming: BootstrapCloudCredentials | null | undefined,
  preferIncoming: boolean
): { merged: CloudDriveCredentials; changed: boolean } {
  const cur = getCloudCredentials();
  if (!incoming) {
    return { merged: cur, changed: false };
  }
  const pick = (
    lTok: string,
    lNick: string | undefined,
    rTok: string | undefined | null,
    rNick: string | undefined | null
  ): [string, string] => {
    const lt = (lTok || '').trim();
    const rt = (rTok || '').trim();
    const ln = (lNick || '').trim();
    const rn = (rNick || '').trim();
    if (lt && rt) {
      return preferIncoming ? [rt, rn || ln] : [lt, ln || rn];
    }
    if (!lt && rt) return [rt, rn];
    if (lt && !rt) return [lt, ln];
    return ['', ''];
  };

  const [quarkCookie, quarkNickname] = pick(
    cur.quarkCookie,
    cur.quarkNickname,
    incoming.quarkCookie,
    incoming.quarkNickname
  );
  const [ucCookie, ucNickname] = pick(
    cur.ucCookie,
    cur.ucNickname,
    incoming.ucCookie,
    incoming.ucNickname
  );
  const [aliRefreshToken, aliNickname] = pick(
    cur.aliRefreshToken,
    cur.aliNickname,
    incoming.aliRefreshToken,
    incoming.aliNickname
  );
  const [baiduCookie, baiduNickname] = pick(
    cur.baiduCookie,
    cur.baiduNickname,
    incoming.baiduCookie,
    incoming.baiduNickname
  );
  const [pan123Token, pan123Nickname] = pick(
    cur.pan123Token,
    cur.pan123Nickname,
    incoming.pan123Token,
    incoming.pan123Nickname
  );
  const [biliCookie, biliNickname] = pick(
    cur.biliCookie,
    cur.biliNickname,
    incoming.biliCookie,
    incoming.biliNickname
  );

  const next: CloudDriveCredentials = {
    ...cur,
    quarkCookie,
    quarkNickname,
    ucCookie,
    ucNickname,
    aliRefreshToken,
    aliNickname,
    baiduCookie,
    baiduNickname,
    pan123Token,
    pan123Nickname,
    biliCookie,
    biliNickname,
  };
  const changed = JSON.stringify(next) !== JSON.stringify(cur);
  if (changed) {
    saveCloudCredentials(next);
  }
  return { merged: next, changed };
}

function resolveOptionalSyncProvider(
  options?: NetdiskSyncCallOptions,
  credsOverride?: CloudDriveCredentials
): SyncDriveProvider | null {
  const creds = credsOverride ?? getCloudCredentials();
  const explicit = options?.provider ?? getSyncDriveProvider();
  if (explicit && (options?.adapter || isSyncDriveLoggedIn(explicit, creds))) {
    return explicit;
  }
  const logged = getLoggedInSyncDrives(creds);
  return logged[0] ?? null;
}

function resolveRelayOrigins(options?: NetdiskSyncCallOptions): string[] {
  if (options?.relayFetchImpl) {
    return ['https://auvtv.bbroot.com'];
  }
  const origins: string[] = [];
  if (typeof window !== 'undefined' && window.location?.origin) {
    const loc = window.location.origin;
    if (
      loc.startsWith('https://') &&
      !loc.includes('tauri.localhost') &&
      !origins.includes(loc)
    ) {
      origins.push(loc);
    }
  }
  for (const base of PAIR_RELAY_ORIGINS) {
    if (!origins.includes(base)) {
      origins.push(base);
    }
  }
  return origins;
}

async function postPairRelayJson<T = Record<string, unknown>>(
  subRoute: string,
  payload: Record<string, unknown>,
  options?: NetdiskSyncCallOptions
): Promise<{ status: number; data: T & { ok?: boolean; error?: string } } | null> {
  if ((options?.adapter || hasNetdiskSyncStorageAdapterOverrideForTest()) && !options?.relayFetchImpl) {
    return null;
  }
  const fetchFn =
    options?.relayFetchImpl ?? (typeof globalThis.fetch === 'function' ? globalThis.fetch : null);
  if (!fetchFn) return null;
  if (options?.signal?.aborted) {
    throw createSyncAbortError();
  }

  const origins = resolveRelayOrigins(options);
  if (origins.length === 0) return null;

  const bodyText = JSON.stringify(payload);
  const controllers: AbortController[] = [];
  const timers: ReturnType<typeof setTimeout>[] = [];

  const cleanup = (skipIdx = -1) => {
    for (let i = 0; i < timers.length; i++) {
      clearTimeout(timers[i]);
    }
    for (let i = 0; i < controllers.length; i++) {
      if (i !== skipIdx) {
        try {
          controllers[i].abort();
        } catch {
          // ignore
        }
      }
    }
  };

  return new Promise((resolve, reject) => {
    let settled = false;
    let remaining = origins.length;

    const onCallerAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(createSyncAbortError());
    };
    options?.signal?.addEventListener('abort', onCallerAbort, { once: true });

    const finishNullIfAllDone = () => {
      remaining -= 1;
      if (!settled && remaining <= 0) {
        settled = true;
        options?.signal?.removeEventListener('abort', onCallerAbort);
        cleanup();
        resolve(null);
      }
    };

    origins.forEach((origin, idx) => {
      const ac = new AbortController();
      controllers.push(ac);
      const timer = setTimeout(() => {
        try {
          ac.abort();
        } catch {
          // ignore
        }
      }, 7000);
      timers.push(timer);

      void (async () => {
        try {
          const resp = await fetchFn(`${origin}/api/pair/${subRoute}`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Accept: 'application/json',
            },
            body: bodyText,
            signal: ac.signal,
          });
          if (settled) return;
          if (resp.status >= 500) {
            finishNullIfAllDone();
            return;
          }
          const txt = await resp.text();
          if (settled) return;
          if (!txt) {
            finishNullIfAllDone();
            return;
          }
          const parsed = JSON.parse(txt) as T & { ok?: boolean; error?: string };
          if (parsed && typeof parsed === 'object' && 'ok' in parsed) {
            settled = true;
            options?.signal?.removeEventListener('abort', onCallerAbort);
            cleanup(idx);
            resolve({ status: resp.status, data: parsed });
            return;
          }
          finishNullIfAllDone();
        } catch {
          if (options?.signal?.aborted) {
            onCallerAbort();
            return;
          }
          finishNullIfAllDone();
        }
      })();
    });
  });
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(createSyncAbortError());
  }
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(createSyncAbortError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

// ---------------------------------------------------------------------------
// Core Multi-Device Pairing (Zero-Login E2EE Relay + Personal Netdisk Dual-Channel)
// ---------------------------------------------------------------------------

/**
 * Generates a 5-minute 6-digit pairing code (supporting leading `0`).
 * Works immediately even with ZERO Netdisks logged in via the zero-plaintext E2EE relay,
 * and simultaneously writes `auv_sync_state.json` + `auv_sync_pair.json` to personal Netdisk
 * whenever a sync Netdisk is logged in.
 */
export async function createPairingCode(
  options: NetdiskSyncCallOptions = {}
): Promise<PairingCodeSession> {
  if (options.signal?.aborted) {
    throw createSyncAbortError();
  }

  const provider = resolveOptionalSyncProvider(options);
  if (
    options.provider &&
    !options.adapter &&
    !isSyncDriveLoggedIn(options.provider)
  ) {
    throw new Error(`请先登录${getSyncDriveLabel(options.provider)}`);
  }

  const cfg = getNetdiskSyncConfig();
  const meta = getSyncRuntimeMeta();
  const now = Date.now();
  const selfDevice = getLocalDeviceInfo(now);
  const skipLiveRelay =
    (Boolean(options.adapter) || hasNetdiskSyncStorageAdapterOverrideForTest()) &&
    !options.relayFetchImpl;

  let groupId = cfg.groupId || '';
  if (!groupId) {
    groupId = generateRandomHexId(16);
  }

  const baseDevices = mergeDeviceLists(
    [cfg.groupId === groupId ? cfg.devices : [], [selfDevice]],
    now
  );

  const localState = buildLocalSyncState(meta.syncSourcesEnabled, now, {
    groupId,
    version: meta.lastVersion,
    devices: baseDevices,
  });

  let nextVersion = Math.max(localState.version, meta.lastVersion) + 1;
  let authoritativeState: SyncStateV2 = {
    ...localState,
    schemaVersion: 2,
    groupId,
    version: nextVersion,
    updatedAt: now,
    devices: mergeDeviceLists([localState.devices, [selfDevice]], now),
  };

  const cleanPreset = options.presetCode ? options.presetCode.trim() : '';
  const code =
    cleanPreset && isValidSixDigitPairingCode(cleanPreset)
      ? cleanPreset
      : generateSixDigitPairingCode();
  const createdAt = now;
  const rawExpiresAt = createdAt + PAIR_CODE_TTL_SEC * 1000;

  const selfIdentity = await getOrCreateLocalDeviceCryptoIdentity(selfDevice.deviceId, now);
  if (options.signal?.aborted) {
    throw createSyncAbortError();
  }
  const sessionId = generateRandomHexId(16);
  const pairSalt = generateRandomHexId(16);
  const [lookupId, codeVerifier, proofKeyHex, existingLocalAi] = await Promise.all([
    derivePairRelayLookupIdHex(code),
    derivePairCodeVerifierHex({
      code,
      pairSalt,
      groupId,
      hostDeviceId: selfDevice.deviceId,
      hostSignPublicKey: selfIdentity.signPublicKey,
      hostEncPublicKey: selfIdentity.encPublicKey,
    }),
    derivePairProofKeyHex({
      code,
      pairSalt,
      sessionId,
    }),
    loadLocalEncryptedAiConfig(selfIdentity),
  ]);
  if (options.signal?.aborted) {
    throw createSyncAbortError();
  }
  const hostSignature = await signMessageP256(
    selfIdentity.signPrivateKeyPkcs8,
    buildPairOfferSignMessage({
      sessionId,
      pairSalt,
      groupId,
      hostDeviceId: selfDevice.deviceId,
      hostSignPublicKey: selfIdentity.signPublicKey,
      hostEncPublicKey: selfIdentity.encPublicKey,
      codeVerifier,
      expiresAt: rawExpiresAt,
    })
  );
  if (options.signal?.aborted) {
    throw createSyncAbortError();
  }

  saveActiveHostPairSecret({
    sessionId,
    pairSalt,
    groupId,
    hostDeviceId: selfDevice.deviceId,
    hostSignPublicKey: selfIdentity.signPublicKey,
    hostEncPublicKey: selfIdentity.encPublicKey,
    proofKeyHex,
    expiresAt: rawExpiresAt,
  });

  // Zero-plaintext pairing offer: `code` is NEVER written in plaintext to Netdisk or Relay!
  const pairRecord: PairingCodeRecord = {
    code: '',
    groupId,
    hostDeviceId: selfDevice.deviceId,
    hostDeviceName: selfDevice.name,
    hostPlatform: selfDevice.platform,
    createdAt,
    expiresAt: rawExpiresAt,
    claimedByDeviceId: null,
    claimedAt: null,
    sessionId,
    pairSalt,
    hostSignPublicKey: selfIdentity.signPublicKey,
    hostEncPublicKey: selfIdentity.encPublicKey,
    codeVerifier,
    hostSignature,
  };

  // Relay-first: race all 3 relay origins in parallel with ZERO Netdisk OSS blocking!
  let relayRegistered = false;
  if (!skipLiveRelay) {
    const relayResp = await postPairRelayJson(
      'offer',
      {
        lookupId,
        sessionId,
        expiresAt: rawExpiresAt,
        offer: pairRecord,
      },
      options
    ).catch((err) => {
      if (options.signal?.aborted || isAbortError(err)) throw err;
      return null;
    });
    relayRegistered = Boolean(relayResp && relayResp.status === 200 && relayResp.data.ok);
  }

  if (!relayRegistered) {
    if (!provider) {
      throw new Error('连接配对服务失败，请检查网络连接后重试');
    }
    if (cfg.groupId) {
      const remoteState = await readRemoteStateJson(provider, options).catch((err) => {
        if (options.signal?.aborted || isAbortError(err)) throw err;
        return null;
      });
      if (remoteState && remoteState.groupId === groupId) {
        const mergedState = mergeSyncStates(localState, remoteState, meta.syncSourcesEnabled);
        nextVersion = Math.max(mergedState.version, remoteState.version, meta.lastVersion) + 1;
        authoritativeState = {
          ...mergedState,
          schemaVersion: 2,
          groupId,
          version: nextVersion,
          updatedAt: now,
          devices: mergeDeviceLists([remoteState.devices, mergedState.devices, [selfDevice]], now),
        };
      }
    }
    await Promise.all([
      writeRemoteStateJson(provider, authoritativeState, options),
      writeRemotePairJson(provider, pairRecord, options),
      ...(existingLocalAi
        ? [syncAiKeyVaultInternal(provider, groupId, selfDevice, options).catch(() => null)]
        : []),
    ]);
  }

  if (options.signal?.aborted) {
    clearActiveHostPairSecret(selfDevice.deviceId);
    throw createSyncAbortError();
  }

  const expiresAtMs = resolvePairingExpiresAtMs(pairRecord.expiresAt, Date.now(), PAIR_CODE_TTL_SEC);
  const savedDevices = authoritativeState.devices;

  const currentCfg = getNetdiskSyncConfig();
  if (currentCfg.deviceId === selfDevice.deviceId) {
    saveNetdiskSyncConfig({
      ...currentCfg,
      syncDriveProvider: provider ?? currentCfg.syncDriveProvider,
      groupId,
      devices: savedDevices,
    });
    updateSyncRuntimeMeta({
      lastVersion: nextVersion,
      lastSyncedAt: Date.now(),
      dirty: false,
    });
  }

  return {
    code,
    formattedCode: formatSixDigitCode(code),
    groupId,
    provider,
    createdAtMs: createdAt,
    expiresAtMs,
    initialVersion: nextVersion,
    initialDeviceIds: savedDevices.map((d) => d.deviceId),
    sessionId,
    lookupId,
    pairSalt,
    proofKeyHex,
    relayRegistered,
    hostState: authoritativeState,
  };
}

export interface PollPairingStatusResult {
  paired: boolean;
  devices: SyncedDeviceInfo[];
  diff?: AppliedSyncDiff;
}

async function tryPollAndFulfillRelayHostSession(
  session: PairingCodeSession,
  selfDevice: SyncedDeviceInfo,
  options: NetdiskSyncCallOptions
): Promise<PollPairingStatusResult | null> {
  if (!session.relayRegistered || !session.lookupId || !session.sessionId || !session.proofKeyHex) {
    return null;
  }
  const relayPoll = await postPairRelayJson<{
    status?: string;
    claim?: RelayClaimPayload;
  }>(
    'poll',
    {
      lookupId: session.lookupId,
      sessionId: session.sessionId,
    },
    options
  );
  if (!relayPoll || relayPoll.status !== 200 || !relayPoll.data.ok) {
    return null;
  }
  if (relayPoll.data.status !== 'claimed' || !relayPoll.data.claim) {
    return { paired: false, devices: getLinkedDevices() };
  }

  const claim = relayPoll.data.claim;
  const now = Date.now();
  const hostIdentity = await getOrCreateLocalDeviceCryptoIdentity(selfDevice.deviceId, now);
  const expectedProof = await computePairClaimProofHex({
    proofKeyHex: session.proofKeyHex,
    sessionId: session.sessionId,
    groupId: session.groupId,
    hostDeviceId: selfDevice.deviceId,
    hostSignPublicKey: hostIdentity.signPublicKey,
    claimerDeviceId: claim.claimerDevice?.deviceId || '',
    claimerSignPublicKey: claim.claimerSignPublicKey || '',
    claimerEncPublicKey: claim.claimerEncPublicKey || '',
  }).catch(() => '');

  const del = claim.claimerDelegation;
  const validClaim =
    Boolean(claim.claimerDevice?.deviceId) &&
    claim.claimerDevice.deviceId !== selfDevice.deviceId &&
    isValidP256UncompressedPublicKey(claim.claimerSignPublicKey) &&
    isValidP256UncompressedPublicKey(claim.claimerEncPublicKey) &&
    Boolean(expectedProof) &&
    constantTimeEqualHex(expectedProof, claim.claimerCodeProof || '') &&
    Boolean(del) &&
    del.groupId === session.groupId &&
    del.issuerDeviceId === claim.claimerDevice.deviceId &&
    del.issuerSignPublicKey === claim.claimerSignPublicKey &&
    del.subjectDeviceId === selfDevice.deviceId &&
    del.subjectSignPublicKey === hostIdentity.signPublicKey &&
    del.subjectEncPublicKey === hostIdentity.encPublicKey &&
    (await verifyTrustDelegation(del));

  if (!validClaim) {
    await postPairRelayJson(
      'reject-claim',
      { lookupId: session.lookupId, sessionId: session.sessionId },
      options
    ).catch(() => null);
    return { paired: false, devices: getLinkedDevices() };
  }

  const decryptedJson = await openPairBootstrapEnvelope({
    expectedSessionId: session.sessionId,
    proofKeyHex: session.proofKeyHex,
    recipientIdentity: hostIdentity,
    envelope: claim.claimerEncryptedBundle,
    expectedAuthorSignPublicKey: claim.claimerSignPublicKey,
  });
  if (!decryptedJson) {
    await postPairRelayJson(
      'reject-claim',
      { lookupId: session.lookupId, sessionId: session.sessionId },
      options
    ).catch(() => null);
    return { paired: false, devices: getLinkedDevices() };
  }

  let claimerBundle: PairBootstrapBundleV1;
  try {
    claimerBundle = JSON.parse(decryptedJson) as PairBootstrapBundleV1;
  } catch {
    return { paired: false, devices: getLinkedDevices() };
  }

  const { merged: mergedCreds } = mergeBootstrapCredentialsIntoLocal(
    claimerBundle.cloudCredentials,
    false
  );
  const candidateDrive =
    session.provider ??
    (isValidDriveProvider(claimerBundle.syncDriveProvider)
      ? claimerBundle.syncDriveProvider
      : null);
  const effectiveProvider = resolveOptionalSyncProvider(
    { ...options, provider: candidateDrive },
    mergedCreds
  );

  const hostAi = await loadLocalEncryptedAiConfig(hostIdentity);
  let effectiveAi: AiProviderConfig | null = hostAi;
  if (claimerBundle.aiProviderConfig) {
    const cleanIncomingAi = sanitizeAiProviderConfig(claimerBundle.aiProviderConfig);
    if (cleanIncomingAi && (!hostAi || cleanIncomingAi.updatedAt > hostAi.updatedAt)) {
      await saveLocalEncryptedAiConfig(hostIdentity, cleanIncomingAi);
      dispatchAiConfigChanged();
      effectiveAi = cleanIncomingAi;
    }
  }

  const meta = getSyncRuntimeMeta();
  const baseHostState =
    session.hostState ??
    buildLocalSyncState(meta.syncSourcesEnabled, now, {
      groupId: session.groupId,
      version: session.initialVersion,
      devices: [selfDevice],
    });

  const branch = classifySyncSourceCompatibility(
    {
      vodUrl: baseHostState.subscriptions?.vodUrl,
      liveUrl: baseHostState.subscriptions?.liveUrl,
    },
    claimerBundle.syncState?.subscriptions
  );

  const updatedDevices = mergeDeviceLists(
    [baseHostState.devices, claimerBundle.syncState?.devices, [selfDevice, claim.claimerDevice]],
    now
  );
  const nextVersion =
    Math.max(
      meta.lastVersion,
      baseHostState.version,
      claimerBundle.syncState?.version || 0
    ) + 1;

  const mergedState: SyncStateV2 =
    branch === 'conflict'
      ? {
          ...baseHostState,
          schemaVersion: 2,
          groupId: session.groupId,
          version: nextVersion,
          updatedAt: now,
          devices: updatedDevices,
        }
      : {
          ...mergeSyncStates(baseHostState, claimerBundle.syncState, true),
          schemaVersion: 2,
          groupId: session.groupId,
          version: nextVersion,
          updatedAt: now,
          devices: updatedDevices,
        };

  const hostDelegation = await createTrustDelegation({
    groupId: session.groupId,
    issuerIdentity: hostIdentity,
    subjectDeviceId: claim.claimerDevice.deviceId,
    subjectSignPublicKey: claim.claimerSignPublicKey,
    subjectEncPublicKey: claim.claimerEncPublicKey,
    issuedAt: now,
  });

  const hostOutBundle: PairBootstrapBundleV1 = {
    schemaVersion: 1,
    senderDevice: selfDevice,
    syncState: mergedState,
    originalSubscriptions: baseHostState.subscriptions,
    syncDriveProvider: effectiveProvider,
    cloudCredentials: extractBootstrapCredentials(mergedCreds),
    aiProviderConfig: effectiveAi,
    delegation: hostDelegation,
  };

  const hostEncryptedBundle = await sealPairBootstrapEnvelope({
    sessionId: session.sessionId,
    proofKeyHex: session.proofKeyHex,
    authorIdentity: hostIdentity,
    recipientDeviceId: claim.claimerDevice.deviceId,
    recipientEncPublicKey: claim.claimerEncPublicKey,
    plaintextJson: JSON.stringify(hostOutBundle),
    now,
  });

  const fulfillPayload: RelayFulfillPayload = {
    hostDevice: selfDevice,
    hostSignPublicKey: hostIdentity.signPublicKey,
    hostEncPublicKey: hostIdentity.encPublicKey,
    hostDelegation,
    hostEncryptedBundle,
    fulfilledAt: now,
  };

  const fulfillResp = await postPairRelayJson(
    'fulfill',
    {
      lookupId: session.lookupId,
      sessionId: session.sessionId,
      fulfill: fulfillPayload,
    },
    options
  );
  if (!fulfillResp || fulfillResp.status !== 200 || !fulfillResp.data.ok) {
    return { paired: false, devices: getLinkedDevices() };
  }

  clearActiveHostPairSecret(selfDevice.deviceId);
  const diff = applyMergedSyncStateToLocal(mergedState, meta.syncSourcesEnabled);

  saveNetdiskSyncConfig({
    ...getNetdiskSyncConfig(),
    syncDriveProvider: effectiveProvider,
    groupId: session.groupId,
    devices: updatedDevices,
  });
  updateSyncRuntimeMeta({
    lastVersion: nextVersion,
    lastPulledAt: now,
    lastSyncedAt: now,
    dirty: false,
  });

  const extraDevices: VaultDevicePublicEntry[] = [
    {
      deviceId: selfDevice.deviceId,
      deviceName: selfDevice.name,
      platform: selfDevice.platform,
      signPublicKey: hostIdentity.signPublicKey,
      encPublicKey: hostIdentity.encPublicKey,
      addedAt: session.createdAtMs,
    },
    {
      deviceId: claim.claimerDevice.deviceId,
      deviceName: claim.claimerDevice.name,
      platform: claim.claimerDevice.platform,
      signPublicKey: claim.claimerSignPublicKey,
      encPublicKey: claim.claimerEncPublicKey,
      addedAt: now,
    },
  ];
  savePendingVaultBootstrap(session.groupId, extraDevices, [
    claim.claimerDelegation,
    hostDelegation,
  ]);

  if (effectiveProvider) {
    // Non-blocking background Netdisk persistence: never delay closing the pairing modal!
    void Promise.all([
      writeRemoteStateJson(effectiveProvider, mergedState, { ...options, signal: undefined }).catch(
        () => {}
      ),
      syncAiKeyVaultInternal(effectiveProvider, session.groupId, selfDevice, {
        ...options,
        signal: undefined,
        extraDevices,
        extraDelegations: [claim.claimerDelegation, hostDelegation],
      }).catch(() => null),
    ]);
  }

  return {
    paired: true,
    devices: updatedDevices,
    diff,
  };
}

/**
 * Quietly polls both the zero-plaintext E2EE relay and (when logged in) `/地道影视同步/auv_sync_pair.json`
 * while the "本机匹配码" modal is open, auto-merging once another device claims the code.
 */
export async function pollPairingStatus(
  session: PairingCodeSession,
  options: NetdiskSyncCallOptions = {}
): Promise<PollPairingStatusResult> {
  if (options.signal?.aborted) {
    return { paired: false, devices: getLinkedDevices() };
  }

  const selfDevice = getLocalDeviceInfo();
  const relayOutcome = await tryPollAndFulfillRelayHostSession(
    session,
    selfDevice,
    options
  ).catch(() => null);
  if (options.signal?.aborted) {
    return { paired: false, devices: getLinkedDevices() };
  }
  if (relayOutcome?.paired || session.relayRegistered) {
    return relayOutcome ?? { paired: false, devices: getLinkedDevices() };
  }

  const provider = options.provider ?? session.provider ?? resolveOptionalSyncProvider(options);
  if (!provider) {
    return relayOutcome ?? { paired: false, devices: getLinkedDevices() };
  }

  const [pairRecord, remoteState] = await Promise.all([
    readRemotePairJson(provider, options).catch(() => null),
    readRemoteStateJson(provider, options).catch(() => null),
  ]);

  if (options.signal?.aborted) {
    return { paired: false, devices: getLinkedDevices() };
  }

  let pairMatchesSession = false;
  if (pairRecord && pairRecord.groupId === session.groupId) {
    if (session.sessionId && pairRecord.sessionId) {
      pairMatchesSession = pairRecord.sessionId === session.sessionId;
    } else if (
      pairRecord.codeVerifier &&
      pairRecord.pairSalt &&
      pairRecord.hostSignPublicKey &&
      pairRecord.hostEncPublicKey
    ) {
      const derived = await derivePairCodeVerifierHex({
        code: session.code,
        pairSalt: pairRecord.pairSalt,
        groupId: pairRecord.groupId,
        hostDeviceId: pairRecord.hostDeviceId,
        hostSignPublicKey: pairRecord.hostSignPublicKey,
        hostEncPublicKey: pairRecord.hostEncPublicKey,
      }).catch(() => '');
      pairMatchesSession = Boolean(derived) && constantTimeEqualHex(derived, pairRecord.codeVerifier);
    } else {
      pairMatchesSession = pairRecord.code === session.code;
    }
  }

  const pairClaimedByOther = Boolean(
    pairMatchesSession &&
      pairRecord &&
      pairRecord.claimedByDeviceId &&
      pairRecord.claimedByDeviceId !== selfDevice.deviceId
  );

  const newDeviceJoined = Boolean(
    remoteState &&
      remoteState.groupId === session.groupId &&
      remoteState.devices.some((d) => !session.initialDeviceIds.includes(d.deviceId))
  );

  if (!pairClaimedByOther && !newDeviceJoined) {
    return { paired: false, devices: getLinkedDevices() };
  }

  const now = Date.now();
  const knownDevices = remoteState?.devices ?? getLinkedDevices();
  const finalized = await tryFinalizePendingHostPairClaim(
    provider,
    session.groupId,
    selfDevice,
    pairRecord,
    knownDevices,
    now,
    options
  ).catch(() => null);

  await syncAiKeyVaultInternal(provider, session.groupId, selfDevice, {
    ...options,
    extraDevices: finalized?.extraDevices,
    extraDelegations: finalized?.extraDelegations,
  }).catch(() => null);

  if (remoteState && remoteState.groupId === session.groupId) {
    const meta = getSyncRuntimeMeta();
    const localState = buildLocalSyncState(meta.syncSourcesEnabled, now, {
      groupId: session.groupId,
      version: meta.lastVersion,
    });
    const merged = mergeSyncStates(localState, remoteState, meta.syncSourcesEnabled);
    const diff = applyMergedSyncStateToLocal(merged, meta.syncSourcesEnabled);
    const updatedDevices = mergeDeviceLists([remoteState.devices, [selfDevice]], now);

    saveNetdiskSyncConfig({
      ...getNetdiskSyncConfig(),
      syncDriveProvider: provider,
      groupId: session.groupId,
      devices: updatedDevices,
    });
    updateSyncRuntimeMeta({
      lastVersion: Math.max(meta.lastVersion, remoteState.version),
      lastPulledAt: now,
      lastSyncedAt: now,
      dirty: false,
    });

    return { paired: true, devices: updatedDevices, diff };
  }

  return { paired: pairClaimedByOther, devices: getLinkedDevices() };
}

export interface ClaimPairingResult {
  status: 'paired' | 'conflict';
  groupId: string;
  provider: SyncDriveProvider | null;
  branch: SyncSourceCompatibilityBranch;
  devices?: SyncedDeviceInfo[];
  diff?: AppliedSyncDiff;
  conflict?: PendingSyncConflictSession;
}

async function applyFulfilledRelayClaimOnLocal(params: {
  offer: PairingCodeRecord;
  hostBundle: PairBootstrapBundleV1;
  claimerDelegation: DeviceTrustDelegation;
  lookupId: string;
  code: string;
  selfDevice: SyncedDeviceInfo;
  overwriteConflict: boolean;
  deferOnSourceConflict?: boolean;
  options: NetdiskSyncCallOptions;
}): Promise<ClaimPairingResult> {
  const {
    offer,
    hostBundle,
    claimerDelegation,
    lookupId,
    code,
    selfDevice,
    overwriteConflict,
    deferOnSourceConflict,
    options,
  } = params;
  const now = Date.now();
  const groupId = offer.groupId || hostBundle.syncState?.groupId || generateRandomHexId(16);
  const hostSubs = hostBundle.originalSubscriptions ?? hostBundle.syncState?.subscriptions ?? null;
  const localVodUrl = getActiveSubUrl();
  const localLiveUrl = getActiveLiveUrl();
  const branch = classifySyncSourceCompatibility(
    { vodUrl: localVodUrl, liveUrl: localLiveUrl },
    hostSubs
  );

  const conflictRemoteState: SyncStateV2 = {
    ...hostBundle.syncState,
    schemaVersion: 2,
    groupId,
    subscriptions: hostSubs,
  };

  if (branch === 'conflict' && deferOnSourceConflict && !overwriteConflict) {
    return {
      status: 'conflict',
      groupId,
      provider: isValidDriveProvider(hostBundle.syncDriveProvider)
        ? hostBundle.syncDriveProvider
        : resolveOptionalSyncProvider(options),
      branch: 'conflict',
      conflict: {
        provider: isValidDriveProvider(hostBundle.syncDriveProvider)
          ? hostBundle.syncDriveProvider
          : resolveOptionalSyncProvider(options),
        pairRecord: offer,
        remoteState: conflictRemoteState,
        localVodUrl: localVodUrl.trim(),
        remoteVodUrl: (hostSubs?.vodUrl || '').trim(),
        enteredCode: code,
        relayFulfilled: {
          lookupId,
          sessionId: offer.sessionId || '',
          hostBundle,
          claimerDelegation,
        },
      },
    };
  }

  // Permanently consume/burn the D1 pairing row
  if (offer.sessionId) {
    await postPairRelayJson(
      'result',
      {
        lookupId,
        sessionId: offer.sessionId,
        claimerDeviceId: selfDevice.deviceId,
        consume: true,
      },
      options
    ).catch(() => null);
  }

  const isOverwriting = branch === 'conflict' && overwriteConflict;
  if (isOverwriting) {
    wipeLocalHistoryAndSourcesForSyncOverwrite();
    wipeLocalFollowsForSyncOverwrite();
  }

  const { merged: mergedCreds } = mergeBootstrapCredentialsIntoLocal(
    hostBundle.cloudCredentials,
    isOverwriting
  );
  const hostDrive = isValidDriveProvider(hostBundle.syncDriveProvider)
    ? hostBundle.syncDriveProvider
    : null;
  const localDrive = options.provider ?? getSyncDriveProvider();
  const preferredDrive = isOverwriting ? (hostDrive ?? localDrive) : (localDrive ?? hostDrive);
  const effectiveProvider = resolveOptionalSyncProvider(
    { ...options, provider: preferredDrive },
    mergedCreds
  );

  const selfIdentity = await getOrCreateLocalDeviceCryptoIdentity(selfDevice.deviceId, now);
  if (hostBundle.aiProviderConfig) {
    const cleanAi = sanitizeAiProviderConfig(hostBundle.aiProviderConfig);
    const localAi = await loadLocalEncryptedAiConfig(selfIdentity);
    if (cleanAi && (isOverwriting || !localAi || cleanAi.updatedAt >= localAi.updatedAt)) {
      await saveLocalEncryptedAiConfig(selfIdentity, cleanAi);
      dispatchAiConfigChanged();
    }
  }

  const authoritativeRemote: SyncStateV2 = isOverwriting
    ? conflictRemoteState
    : hostBundle.syncState;
  const localBase: SyncStateV2 = isOverwriting
    ? {
        schemaVersion: 2,
        groupId,
        version: authoritativeRemote.version,
        updatedAt: now,
        subscriptions: null,
        devices: [selfDevice],
        history: [],
        follows: [],
        siteHealth: {},
      }
    : buildLocalSyncState(true, now, {
        groupId,
        version: authoritativeRemote.version,
        devices: [selfDevice],
      });

  const merged = mergeSyncStates(localBase, authoritativeRemote, true);
  const nextVersion = Math.max(authoritativeRemote.version, merged.version) + 1;
  const finalDevices = mergeDeviceLists(
    [authoritativeRemote.devices, [hostBundle.senderDevice, selfDevice]],
    now
  );
  const finalState: SyncStateV2 = {
    ...merged,
    schemaVersion: 2,
    groupId,
    version: nextVersion,
    updatedAt: now,
    devices: finalDevices,
  };

  saveNetdiskSyncConfig({
    ...getNetdiskSyncConfig(),
    syncDriveProvider: effectiveProvider,
    groupId,
    devices: finalDevices,
  });
  updateSyncRuntimeMeta({
    syncSourcesEnabled: true,
    lastVersion: nextVersion,
    lastPulledAt: now,
    lastSyncedAt: now,
    dirty: false,
  });

  const diff = applyMergedSyncStateToLocal(finalState, true, {
    forceBroadcastVodAndLive: isOverwriting,
  });

  const extraDevices: VaultDevicePublicEntry[] =
    offer.hostSignPublicKey && offer.hostEncPublicKey
      ? [
          {
            deviceId: offer.hostDeviceId,
            deviceName: offer.hostDeviceName,
            platform: offer.hostPlatform,
            signPublicKey: offer.hostSignPublicKey,
            encPublicKey: offer.hostEncPublicKey,
            addedAt: offer.createdAt || now,
          },
          {
            deviceId: selfDevice.deviceId,
            deviceName: selfDevice.name,
            platform: selfDevice.platform,
            signPublicKey: selfIdentity.signPublicKey,
            encPublicKey: selfIdentity.encPublicKey,
            addedAt: now,
          },
        ]
      : [];
  const extraDelegations: DeviceTrustDelegation[] = [claimerDelegation];
  if (hostBundle.delegation && (await verifyTrustDelegation(hostBundle.delegation))) {
    extraDelegations.push(hostBundle.delegation);
  }
  savePendingVaultBootstrap(groupId, extraDevices, extraDelegations);

  if (effectiveProvider) {
    // Non-blocking background Netdisk persistence so Claimer UI finishes in ~1-2s!
    void Promise.all([
      writeRemoteStateJson(effectiveProvider, finalState, { ...options, signal: undefined }).catch(
        () => {}
      ),
      syncAiKeyVaultInternal(effectiveProvider, groupId, selfDevice, {
        ...options,
        signal: undefined,
        extraDevices: extraDevices.length > 0 ? extraDevices : undefined,
        extraDelegations,
      }).catch(() => null),
    ]);
    if (!options.adapter) {
      schedulePostClaimAiVaultCatchup(effectiveProvider, groupId);
    }
  }

  return {
    status: 'paired',
    groupId,
    provider: effectiveProvider,
    branch,
    devices: finalDevices,
    diff,
  };
}

/**
 * Claims a 6-digit pairing code:
 * - Resolves first via the zero-plaintext E2EE relay (`/api/pair/*`) so unlogged-in fresh devices
 *   receive full config (VOD/Live URLs, history, follows, Netdisk logins, E2EE AI Key) immediately.
 * - Falls back seamlessly to `/地道影视同步/auv_sync_pair.json` on personal Netdisk when logged in.
 */
export async function claimPairingCode(
  rawCodeInput: string,
  options: NetdiskSyncCallOptions & {
    deferOnSourceConflict?: boolean;
    overwriteOnConflict?: boolean;
  } = {}
): Promise<ClaimPairingResult> {
  if (options.signal?.aborted) {
    throw createSyncAbortError();
  }

  const code = normalizeClaimCodeInput(rawCodeInput);
  const selfDevice = getLocalDeviceInfo();
  const skipLiveRelay =
    (Boolean(options.adapter) || hasNetdiskSyncStorageAdapterOverrideForTest()) &&
    !options.relayFetchImpl;

  // 1. Try zero-plaintext E2EE relay first (unless running an isolated Netdisk-adapter unit test)
  let lookupId = '';
  let inspectResp: {
    status: number;
    data: {
      ok?: boolean;
      error?: string;
      offer?: PairingCodeRecord;
      alreadyClaimedBy?: string | null;
      serverNow?: number;
      relayExpiresAt?: number;
    };
  } | null = null;
  if (!skipLiveRelay) {
    lookupId = await derivePairRelayLookupIdHex(code);
    if (options.signal?.aborted) {
      throw createSyncAbortError();
    }
    inspectResp = await postPairRelayJson<{
      offer?: PairingCodeRecord;
      alreadyClaimedBy?: string | null;
      serverNow?: number;
      relayExpiresAt?: number;
    }>('inspect', { lookupId }, options);
    if (options.signal?.aborted) {
      throw createSyncAbortError();
    }
  }

  if (inspectResp) {
    if (inspectResp.status === 410) {
      throw new Error('匹配码尝试次数过多已失效，请在另一台设备重新获取');
    }
    if (inspectResp.status === 200 && inspectResp.data.ok && inspectResp.data.offer) {
      const offer = inspectResp.data.offer;
      await verifyRemotePairCodeOrThrow(offer, code);
      if (offer.hostDeviceId && offer.hostDeviceId === selfDevice.deviceId) {
        throw new Error('不能输入本机的匹配码，请在另一台设备上关联');
      }
      if (
        inspectResp.data.alreadyClaimedBy &&
        inspectResp.data.alreadyClaimedBy !== selfDevice.deviceId
      ) {
        throw new Error('该匹配码已被使用，请在另一台设备重新获取');
      }
      const now = Date.now();
      const sNow = inspectResp.data.serverNow;
      const rExp = inspectResp.data.relayExpiresAt;
      const relayExpired =
        typeof sNow === 'number' && typeof rExp === 'number' && sNow > 0 && rExp > 0
          ? sNow > rExp
          : (() => {
              const effectiveExpires =
                offer.expiresAt > 0
                  ? offer.expiresAt
                  : offer.createdAt > 0
                    ? offer.createdAt + PAIR_CODE_TTL_SEC * 1000
                    : 0;
              return effectiveExpires > 0 && now > effectiveExpires + PAIR_CLOCK_SKEW_TOLERANCE_MS;
            })();
      if (relayExpired) {
        throw new Error('匹配码已过期（有效期 5 分钟），请在另一台设备重新获取');
      }
      if (
        !offer.sessionId ||
        !offer.pairSalt ||
        !offer.hostSignPublicKey ||
        !offer.hostEncPublicKey
      ) {
        throw new Error('配对信息不完整，请在另一台设备重新获取匹配码');
      }

      const selfIdentity = await getOrCreateLocalDeviceCryptoIdentity(selfDevice.deviceId, now);
      const proofKeyHex = await derivePairProofKeyHex({
        code,
        pairSalt: offer.pairSalt,
        sessionId: offer.sessionId,
      });
      const claimerCodeProof = await computePairClaimProofHex({
        proofKeyHex,
        sessionId: offer.sessionId,
        groupId: offer.groupId,
        hostDeviceId: offer.hostDeviceId,
        hostSignPublicKey: offer.hostSignPublicKey,
        claimerDeviceId: selfDevice.deviceId,
        claimerSignPublicKey: selfIdentity.signPublicKey,
        claimerEncPublicKey: selfIdentity.encPublicKey,
      });
      const claimerDelegation = await createTrustDelegation({
        groupId: offer.groupId,
        issuerIdentity: selfIdentity,
        subjectDeviceId: offer.hostDeviceId,
        subjectSignPublicKey: offer.hostSignPublicKey,
        subjectEncPublicKey: offer.hostEncPublicKey,
        issuedAt: now,
      });

      const localCreds = getCloudCredentials();
      const localProvider = resolveOptionalSyncProvider(options, localCreds);
      const localAi = await loadLocalEncryptedAiConfig(selfIdentity);
      const localState = buildLocalSyncState(true, now, {
        groupId: offer.groupId,
        version: getSyncRuntimeMeta().lastVersion,
        devices: [selfDevice],
      });

      const claimerBundle: PairBootstrapBundleV1 = {
        schemaVersion: 1,
        senderDevice: selfDevice,
        syncState: localState,
        originalSubscriptions: localState.subscriptions,
        syncDriveProvider: localProvider,
        cloudCredentials: extractBootstrapCredentials(localCreds),
        aiProviderConfig: localAi,
        delegation: claimerDelegation,
      };

      const claimerEncryptedBundle = await sealPairBootstrapEnvelope({
        sessionId: offer.sessionId,
        proofKeyHex,
        authorIdentity: selfIdentity,
        recipientDeviceId: offer.hostDeviceId,
        recipientEncPublicKey: offer.hostEncPublicKey,
        plaintextJson: JSON.stringify(claimerBundle),
        now,
      });

      const claimPayload: RelayClaimPayload = {
        claimerDevice: selfDevice,
        claimerSignPublicKey: selfIdentity.signPublicKey,
        claimerEncPublicKey: selfIdentity.encPublicKey,
        claimerCodeProof,
        claimerDelegation,
        claimerEncryptedBundle,
        claimedAt: now,
      };

      const claimResp = await postPairRelayJson(
        'claim',
        {
          lookupId,
          sessionId: offer.sessionId,
          claim: claimPayload,
        },
        options
      );
      if (!claimResp) {
        throw new Error('发送匹配请求失败，请检查网络连接后重试');
      }
      if (claimResp.status === 409) {
        throw new Error('该匹配码已被使用，请在另一台设备重新获取');
      }
      if (claimResp.status !== 200 || !claimResp.data.ok) {
        throw new Error('匹配码无效或已过期，请核对后重试');
      }

      for (let attempt = 0; attempt < 30; attempt++) {
        await sleepAbortable(attempt === 0 ? 200 : 420, options.signal);
        const resResp = await postPairRelayJson<{
          status?: string;
          fulfill?: RelayFulfillPayload;
        }>(
          'result',
          {
            lookupId,
            sessionId: offer.sessionId,
            claimerDeviceId: selfDevice.deviceId,
            consume: false,
          },
          options
        );
        if (!resResp || resResp.status !== 200 || !resResp.data.ok) {
          break;
        }
        if (resResp.data.status === 'expired') {
          throw new Error('匹配码已过期，请在另一台设备重新获取');
        }
        if (resResp.data.status === 'fulfilled' && resResp.data.fulfill) {
          const fulfill = resResp.data.fulfill;
          if (fulfill.hostSignPublicKey !== offer.hostSignPublicKey) {
            throw new Error('对端签名公钥校验不一致，已拦截异常同步请求');
          }
          const decryptedText = await openPairBootstrapEnvelope({
            expectedSessionId: offer.sessionId,
            proofKeyHex,
            recipientIdentity: selfIdentity,
            envelope: fulfill.hostEncryptedBundle,
            expectedAuthorSignPublicKey: offer.hostSignPublicKey,
          });
          if (!decryptedText) {
            throw new Error('端到端加密配置解密校验失败，请核对匹配码后重试');
          }
          const hostBundle = JSON.parse(decryptedText) as PairBootstrapBundleV1;
          return applyFulfilledRelayClaimOnLocal({
            offer,
            hostBundle,
            claimerDelegation,
            lookupId,
            code,
            selfDevice,
            overwriteConflict: Boolean(options.overwriteOnConflict),
            deferOnSourceConflict: options.deferOnSourceConflict,
            options,
          });
        }
      }

      throw new Error('等待原设备响应超时，请保持原设备「本机匹配码」弹窗打开后重试');
    }
  }

  // 2. Fallback to personal Netdisk `/地道影视同步/auv_sync_pair.json` when logged in
  const provider = resolveOptionalSyncProvider(options);
  if (
    options.provider &&
    !options.adapter &&
    !isSyncDriveLoggedIn(options.provider)
  ) {
    throw new Error(`请先登录${getSyncDriveLabel(options.provider)}`);
  }
  if (!provider) {
    if (!skipLiveRelay && !inspectResp) {
      throw new Error('连接配对服务失败，请检查网络连接后重试');
    }
    throw new Error('匹配码无效或已过期，请确认另一台设备正打开「查看匹配码」弹窗');
  }

  const pairRecord = await readRemotePairJson(provider, options);
  if (options.signal?.aborted) {
    throw createSyncAbortError();
  }
  if (!pairRecord) {
    throw new Error('未找到匹配码，请先在另一台设备点击「查看匹配码」');
  }
  await verifyRemotePairCodeOrThrow(pairRecord, code);
  if (pairRecord.hostDeviceId && pairRecord.hostDeviceId === selfDevice.deviceId) {
    throw new Error('不能输入本机的匹配码，请在另一台设备上关联');
  }
  if (pairRecord.claimedByDeviceId && pairRecord.claimedByDeviceId !== selfDevice.deviceId) {
    throw new Error('该匹配码已被使用，请在另一台设备重新获取');
  }

  const now = Date.now();
  const effectiveExpiresAt =
    pairRecord.expiresAt > 0
      ? pairRecord.expiresAt
      : pairRecord.createdAt > 0
        ? pairRecord.createdAt + PAIR_CODE_TTL_SEC * 1000
        : 0;
  if (effectiveExpiresAt > 0 && now > effectiveExpiresAt + PAIR_CLOCK_SKEW_TOLERANCE_MS) {
    throw new Error('匹配码已过期（有效期 5 分钟），请在另一台设备重新获取');
  }

  const remoteStateRaw = await readRemoteStateJson(provider, options);
  if (options.signal?.aborted) {
    throw createSyncAbortError();
  }

  const hostFallbackDevice: SyncedDeviceInfo = {
    deviceId: pairRecord.hostDeviceId || generateRandomHexId(8),
    name: pairRecord.hostDeviceName,
    platform: pairRecord.hostPlatform,
    pairedAt: pairRecord.createdAt || now,
    lastSeenAt: pairRecord.createdAt || now,
  };

  const remoteState: SyncStateV2 =
    remoteStateRaw && (!remoteStateRaw.groupId || remoteStateRaw.groupId === pairRecord.groupId)
      ? {
          ...remoteStateRaw,
          groupId: pairRecord.groupId,
          devices: mergeDeviceLists([remoteStateRaw.devices, [hostFallbackDevice]], now),
        }
      : {
          schemaVersion: 2,
          groupId: pairRecord.groupId,
          version: 0,
          updatedAt: pairRecord.createdAt || now,
          subscriptions: null,
          devices: [hostFallbackDevice],
          history: [],
          follows: [],
          siteHealth: {},
        };

  const localVodUrl = getActiveSubUrl();
  const localLiveUrl = getActiveLiveUrl();
  const branch = classifySyncSourceCompatibility(
    { vodUrl: localVodUrl, liveUrl: localLiveUrl },
    remoteState.subscriptions
  );

  if (branch === 'conflict' && options.deferOnSourceConflict && !options.overwriteOnConflict) {
    return {
      status: 'conflict',
      groupId: pairRecord.groupId,
      provider,
      branch: 'conflict',
      conflict: {
        provider,
        pairRecord,
        remoteState,
        localVodUrl: localVodUrl.trim(),
        remoteVodUrl: (remoteState.subscriptions?.vodUrl || '').trim(),
        enteredCode: code,
      },
    };
  }

  if (branch === 'conflict' && options.overwriteOnConflict) {
    const overwritten = await confirmOverwriteWithRemoteSync(
      {
        provider,
        pairRecord,
        remoteState,
        localVodUrl: localVodUrl.trim(),
        remoteVodUrl: (remoteState.subscriptions?.vodUrl || '').trim(),
        enteredCode: code,
      },
      options
    );
    return {
      status: 'paired',
      groupId: pairRecord.groupId,
      provider: overwritten.provider,
      branch: 'conflict',
      devices: overwritten.devices,
      diff: overwritten.diff,
    };
  }

  const localState = buildLocalSyncState(true, now, {
    groupId: pairRecord.groupId,
    version: remoteState.version,
    devices: [selfDevice],
  });
  const merged = mergeSyncStates(localState, remoteState, true);
  const nextVersion = Math.max(remoteState.version, merged.version) + 1;
  const finalDevices = mergeDeviceLists([remoteState.devices, [hostFallbackDevice, selfDevice]], now);
  const finalState: SyncStateV2 = {
    ...merged,
    schemaVersion: 2,
    groupId: pairRecord.groupId,
    version: nextVersion,
    updatedAt: now,
    devices: finalDevices,
  };

  const { claimerPatch, extraDevices, extraDelegations } = await buildClaimerCryptoFields(
    pairRecord,
    code,
    selfDevice,
    now
  );

  await writeRemoteStateJson(provider, finalState, options);
  if (options.signal?.aborted) {
    throw createSyncAbortError();
  }

  await writeRemotePairJson(
    provider,
    {
      ...pairRecord,
      ...claimerPatch,
      claimedByDeviceId: selfDevice.deviceId,
      claimedAt: now,
    },
    options
  );
  if (options.signal?.aborted) {
    throw createSyncAbortError();
  }

  await syncAiKeyVaultInternal(provider, pairRecord.groupId, selfDevice, {
    ...options,
    extraDevices,
    extraDelegations,
  }).catch(() => null);

  saveNetdiskSyncConfig({
    ...getNetdiskSyncConfig(),
    syncDriveProvider: provider,
    groupId: pairRecord.groupId,
    devices: finalDevices,
  });
  updateSyncRuntimeMeta({
    syncSourcesEnabled: true,
    lastVersion: nextVersion,
    lastPulledAt: now,
    lastSyncedAt: now,
    dirty: false,
  });

  const diff = applyMergedSyncStateToLocal(finalState, true);
  if (!options.adapter) {
    schedulePostClaimAiVaultCatchup(provider, pairRecord.groupId);
  }

  return {
    status: 'paired',
    groupId: pairRecord.groupId,
    provider,
    branch,
    devices: finalDevices,
    diff,
  };
}

/**
 * Executes Branch 3 overwrite confirmation ("覆盖并关联"):
 * Supports both zero-login E2EE relay conflicts and personal Netdisk conflicts.
 */
export async function confirmOverwriteWithRemoteSync(
  conflict: PendingSyncConflictSession,
  options: NetdiskSyncCallOptions = {}
): Promise<{
  groupId: string;
  provider: SyncDriveProvider | null;
  devices: SyncedDeviceInfo[];
  diff: AppliedSyncDiff;
}> {
  if (options.signal?.aborted) {
    throw createSyncAbortError();
  }

  if (conflict.relayFulfilled) {
    const selfDevice = getLocalDeviceInfo();
    const res = await applyFulfilledRelayClaimOnLocal({
      offer: conflict.pairRecord,
      hostBundle: conflict.relayFulfilled.hostBundle,
      claimerDelegation: conflict.relayFulfilled.claimerDelegation,
      lookupId: conflict.relayFulfilled.lookupId,
      code: conflict.enteredCode || '',
      selfDevice,
      overwriteConflict: true,
      deferOnSourceConflict: false,
      options,
    });
    return {
      groupId: res.groupId,
      provider: res.provider,
      devices: res.devices ?? getLinkedDevices(),
      diff: res.diff ?? { historyCount: 0, followsCount: 0 },
    };
  }

  const provider = options.provider ?? conflict.provider ?? resolveRequiredProvider(options);
  const now = Date.now();
  const selfDevice = getLocalDeviceInfo(now);
  const nextVersion = Math.max(conflict.remoteState.version, 0) + 1;
  const finalDevices = mergeDeviceLists([conflict.remoteState.devices, [selfDevice]], now);

  const emptyCleanLocal: SyncStateV2 = {
    schemaVersion: 2,
    groupId: conflict.pairRecord.groupId,
    version: nextVersion,
    updatedAt: toInt(conflict.remoteState.updatedAt, now),
    subscriptions: null,
    devices: [selfDevice],
    history: [],
    follows: [],
    siteHealth: {},
  };

  const authoritative: SyncStateV2 = {
    ...mergeSyncStates(emptyCleanLocal, conflict.remoteState, true),
    schemaVersion: 2,
    groupId: conflict.pairRecord.groupId,
    version: nextVersion,
    updatedAt: now,
    devices: finalDevices,
  };

  const { claimerPatch, extraDevices, extraDelegations } = await buildClaimerCryptoFields(
    conflict.pairRecord,
    conflict.enteredCode || conflict.pairRecord.code || undefined,
    selfDevice,
    now
  );

  await writeRemoteStateJson(provider, authoritative, options);
  if (options.signal?.aborted) {
    throw createSyncAbortError();
  }

  await writeRemotePairJson(
    provider,
    {
      ...conflict.pairRecord,
      ...claimerPatch,
      claimedByDeviceId: selfDevice.deviceId,
      claimedAt: now,
    },
    options
  );
  if (options.signal?.aborted) {
    throw createSyncAbortError();
  }

  await syncAiKeyVaultInternal(provider, conflict.pairRecord.groupId, selfDevice, {
    ...options,
    extraDevices,
    extraDelegations,
  }).catch(() => null);

  wipeLocalHistoryAndSourcesForSyncOverwrite();
  wipeLocalFollowsForSyncOverwrite();

  saveNetdiskSyncConfig({
    ...getNetdiskSyncConfig(),
    syncDriveProvider: provider,
    groupId: conflict.pairRecord.groupId,
    devices: finalDevices,
  });
  updateSyncRuntimeMeta({
    syncSourcesEnabled: true,
    lastVersion: nextVersion,
    lastPulledAt: now,
    lastSyncedAt: now,
    dirty: false,
  });

  const diff = applyMergedSyncStateToLocal(authoritative, true, {
    forceBroadcastVodAndLive: true,
  });
  if (!options.adapter) {
    schedulePostClaimAiVaultCatchup(provider, conflict.pairRecord.groupId);
  }

  return {
    groupId: conflict.pairRecord.groupId,
    provider,
    devices: finalDevices,
    diff,
  };
}

/**
 * Performs a Pull -> Membership Check -> LWW Merge -> Apply Local -> Conditional Push cycle.
 */
export async function syncNow(
  options: NetdiskSyncCallOptions & {
    forceFullPull?: boolean;
    pushIfDirtyOrChanged?: boolean;
    forceErrorToast?: boolean;
  } = {}
): Promise<{
  ok: boolean;
  removed?: boolean;
  diff?: AppliedSyncDiff;
  devices?: SyncedDeviceInfo[];
  error?: string;
  errorKind?: NetdiskSyncErrorKind;
}> {
  if (options.signal?.aborted) return { ok: false };

  const cfg = getNetdiskSyncConfig();
  const provider = options.provider ?? cfg.syncDriveProvider;
  const groupId = cfg.groupId;
  if (!provider || !groupId) return { ok: false };
  if (!options.adapter && !isSyncDriveLoggedIn(provider)) {
    const classified = emitSyncFailureNotice(
      new Error(`[AUTH_REQUIRED:${provider}] 请重新登录`),
      provider,
      { force: options.forceErrorToast }
    );
    return { ok: false, error: classified.message, errorKind: classified.kind };
  }

  const meta = getSyncRuntimeMeta();
  const now = Date.now();
  const selfDevice = getLocalDeviceInfo(now);

  try {
    const remoteState = await readRemoteStateJson(provider, options);
    if (options.signal?.aborted) return { ok: false };

    if (!remoteState) {
      // Remote `auv_sync_state.json` was deleted on Netdisk (either another device unlinked and
      // cleaned up `/地道影视同步`, or the user deleted the folder). Disconnect locally instead
      // of resurrecting deleted Netdisk files!
      disconnectLocalSync();
      resetSyncErrorToastThrottle();
      return { ok: true, removed: true, devices: [] };
    }

    // Check if another group replaced the file or another device removed this device
    const groupMismatch = Boolean(remoteState.groupId && remoteState.groupId !== groupId);
    const removedFromGroup =
      remoteState.devices.length > 0 &&
      !remoteState.devices.some((d) => d.deviceId === selfDevice.deviceId);

    if (groupMismatch || removedFromGroup) {
      disconnectLocalSync();
      resetSyncErrorToastThrottle();
      return { ok: true, removed: true, devices: [] };
    }

    const remoteDevicesWithSelf = mergeDeviceLists([remoteState.devices, [selfDevice]], now);
    const localState = buildLocalSyncState(meta.syncSourcesEnabled, now, {
      groupId,
      version: meta.lastVersion,
      devices: remoteDevicesWithSelf,
    });

    const isRemoteNewer =
      options.forceFullPull || remoteState.version > meta.lastVersion || meta.lastVersion === 0;

    let merged = localState;
    let diff: AppliedSyncDiff | undefined;

    if (isRemoteNewer) {
      merged = mergeSyncStates(localState, remoteState, meta.syncSourcesEnabled);
      merged.devices = remoteDevicesWithSelf;
      diff = applyMergedSyncStateToLocal(merged, meta.syncSourcesEnabled);
    } else {
      merged = {
        ...mergeSyncStates(localState, remoteState, meta.syncSourcesEnabled),
        devices: remoteDevicesWithSelf,
      };
    }

    const remoteFp = stateDataFingerprint({
      ...remoteState,
      devices: remoteDevicesWithSelf,
    });
    const mergedFp = stateDataFingerprint(merged);
    const hasLocalAddition = mergedFp !== remoteFp;
    const shouldPushBack =
      options.pushIfDirtyOrChanged ?? (meta.dirty || hasLocalAddition);

    let finalVersion = Math.max(meta.lastVersion, remoteState.version);
    if (shouldPushBack) {
      finalVersion += 1;
      const toPush: SyncStateV2 = {
        ...merged,
        schemaVersion: 2,
        groupId,
        version: finalVersion,
        updatedAt: now,
        devices: remoteDevicesWithSelf,
      };
      await writeRemoteStateJson(provider, toPush, options);
    }

    const finalized = await tryFinalizePendingHostPairClaim(
      provider,
      groupId,
      selfDevice,
      null,
      remoteDevicesWithSelf,
      now,
      options
    ).catch(() => null);

    await syncAiKeyVaultInternal(provider, groupId, selfDevice, {
      ...options,
      extraDevices: finalized?.extraDevices,
      extraDelegations: finalized?.extraDelegations,
    }).catch(() => null);

    saveNetdiskSyncConfig({
      ...getNetdiskSyncConfig(),
      devices: remoteDevicesWithSelf,
    });
    updateSyncRuntimeMeta({
      lastVersion: finalVersion,
      lastPulledAt: now,
      lastSyncedAt: now,
      dirty: false,
    });
    resetSyncErrorToastThrottle();

    return { ok: true, diff, devices: remoteDevicesWithSelf };
  } catch (err) {
    if (options.signal?.aborted || isAbortError(err)) {
      return { ok: false };
    }
    if (meta.dirty) {
      updateSyncRuntimeMeta({ dirty: true });
    }
    const classified = emitSyncFailureNotice(err, provider, {
      force: options.forceErrorToast,
    });
    return { ok: false, error: classified.message, errorKind: classified.kind };
  }
}

/**
 * Removes a target device from the netdisk sync group's `devices[]` list and updates local cache.
 * If removing the current device itself, also disconnects local sync state.
 */
export async function removeLinkedDevice(
  targetDeviceId: string,
  options: NetdiskSyncCallOptions = {}
): Promise<{ ok: boolean; devices: SyncedDeviceInfo[] }> {
  if (options.signal?.aborted) {
    throw createSyncAbortError();
  }

  const cfg = getNetdiskSyncConfig();
  const provider = options.provider ?? cfg.syncDriveProvider;
  const groupId = cfg.groupId;
  const isSelf = targetDeviceId === cfg.deviceId;

  if (!groupId) {
    if (isSelf) disconnectLocalSync();
    return { ok: true, devices: [] };
  }

  if (!provider) {
    const remaining = cfg.devices.filter((d) => d.deviceId !== targetDeviceId);
    if (isSelf || remaining.length <= 1) {
      clearActiveHostPairSecret(cfg.deviceId);
      clearActiveHostPairSecret();
      disconnectLocalSync();
      return { ok: true, devices: [] };
    }
    saveNetdiskSyncConfig({
      ...cfg,
      devices: remaining,
    });
    updateSyncRuntimeMeta({ lastSyncedAt: Date.now() });
    return { ok: true, devices: remaining };
  }

  const now = Date.now();
  const remoteState = await readRemoteStateJson(provider, options);
  if (options.signal?.aborted) {
    throw createSyncAbortError();
  }

  const baseDevices = remoteState?.groupId === groupId ? remoteState.devices : cfg.devices;
  const remainingDevices = baseDevices.filter((d) => d.deviceId !== targetDeviceId);

  // If <= 1 device remains in the group, no multi-device pairing exists anymore:
  // completely clean up `/地道影视同步` on Netdisk and clear local sync linkage!
  if (!remoteState || remainingDevices.length <= 1) {
    clearActiveHostPairSecret(cfg.deviceId);
    clearActiveHostPairSecret();
    disconnectLocalSync();
    await wipeRemoteSyncData(provider, options);
    return { ok: true, devices: [] };
  }

  if (!remoteState.groupId || remoteState.groupId === groupId) {
    const nextVersion = Math.max(remoteState.version, getSyncRuntimeMeta().lastVersion) + 1;
    const updatedState: SyncStateV2 = {
      ...remoteState,
      schemaVersion: 2,
      groupId,
      version: nextVersion,
      updatedAt: now,
      devices: remainingDevices,
    };
    await writeRemoteStateJson(provider, updatedState, options);
    if (!isSelf) {
      updateSyncRuntimeMeta({
        lastVersion: nextVersion,
        lastSyncedAt: now,
      });
    }
  }

  const pairRec = await readRemotePairJson(provider, options).catch(() => null);
  if (
    pairRec &&
    (pairRec.hostDeviceId === targetDeviceId || pairRec.claimedByDeviceId === targetDeviceId)
  ) {
    await deleteRemoteSyncFile(provider, SYNC_PAIR_FILE_NAME, options).catch(() => {});
  }

  if (isSelf) {
    try {
      const remoteVault = await readRemoteAiVaultJson(provider, options);
      if (remoteVault && remoteVault.groupId === groupId) {
        const nextEnvelopes = { ...remoteVault.envelopes };
        delete nextEnvelopes[selfDeviceIdOrCfg(cfg)];
        await writeRemoteAiVaultJson(
          provider,
          {
            ...remoteVault,
            version: remoteVault.version + 1,
            updatedAt: now,
            devices: remoteVault.devices.filter((d) => d.deviceId !== cfg.deviceId),
            envelopes: nextEnvelopes,
          },
          options
        );
      }
    } catch {
      // Best-effort vault cleanup
    }
    disconnectLocalSync();
    return { ok: true, devices: [] };
  }

  // Cryptographically revoke the removed peer in `auv_ai_vault.json` and re-seal envelopes strictly for surviving trusted peers
  try {
    const remoteVault = await readRemoteAiVaultJson(provider, options);
    if (remoteVault && remoteVault.groupId === groupId) {
      const selfDevice = getLocalDeviceInfo(now);
      const selfIdentity = await getOrCreateLocalDeviceCryptoIdentity(selfDevice.deviceId, now);
      const trustedBefore = await resolveTrustedPeersFromSelf({
        groupId,
        selfIdentity,
        delegations: remoteVault.delegations,
        revocations: remoteVault.revocations,
      });

      const targetPeer = trustedBefore.get(targetDeviceId);
      const fallbackPub = remoteVault.devices.find(
        (d) => d.deviceId === targetDeviceId
      )?.signPublicKey;
      const revokedSignPub = targetPeer?.signPublicKey || fallbackPub || '';

      if (revokedSignPub && revokedSignPub !== selfIdentity.signPublicKey) {
        // Issue direct endorsements to all surviving trusted peers before revoking an intermediate bridge node
        const bridgeDelegations: DeviceTrustDelegation[] = [];
        for (const survivor of trustedBefore.values()) {
          if (
            survivor.deviceId !== selfIdentity.deviceId &&
            survivor.deviceId !== targetDeviceId &&
            survivor.signPublicKey !== revokedSignPub
          ) {
            bridgeDelegations.push(
              await createTrustDelegation({
                groupId,
                issuerIdentity: selfIdentity,
                subjectDeviceId: survivor.deviceId,
                subjectSignPublicKey: survivor.signPublicKey,
                subjectEncPublicKey: survivor.encPublicKey,
                issuedAt: now,
              })
            );
          }
        }

        const revocation = await createTrustRevocation({
          groupId,
          issuerIdentity: selfIdentity,
          revokedDeviceId: targetDeviceId,
          revokedSignPublicKey: revokedSignPub,
          revokedAt: now,
        });

        const nextDelegations = mergeVaultDelegations(remoteVault.delegations, bridgeDelegations);
        const nextRevocations = mergeVaultRevocations(remoteVault.revocations, [revocation]);
        const trustedAfter = await resolveTrustedPeersFromSelf({
          groupId,
          selfIdentity,
          delegations: nextDelegations,
          revocations: nextRevocations,
        });

        const localConfig = await loadLocalEncryptedAiConfig(selfIdentity);
        const nextEnvelopes: Record<string, EncryptedAiKeyEnvelope> = {};
        if (localConfig) {
          for (const survivor of trustedAfter.values()) {
            nextEnvelopes[survivor.deviceId] = await sealAiConfigEnvelope({
              groupId,
              authorIdentity: selfIdentity,
              recipientDeviceId: survivor.deviceId,
              recipientEncPublicKey: survivor.encPublicKey,
              config: localConfig,
              now,
            });
          }
        } else {
          for (const [devId, env] of Object.entries(remoteVault.envelopes)) {
            if (devId !== targetDeviceId && trustedAfter.has(devId)) {
              nextEnvelopes[devId] = env;
            }
          }
        }

        await writeRemoteAiVaultJson(
          provider,
          {
            ...remoteVault,
            version: remoteVault.version + 1,
            updatedAt: now,
            configUpdatedAt: localConfig ? Math.max(remoteVault.configUpdatedAt, now) : remoteVault.configUpdatedAt,
            configAuthorDeviceId: localConfig ? selfIdentity.deviceId : remoteVault.configAuthorDeviceId,
            devices: remoteVault.devices.filter((d) => d.deviceId !== targetDeviceId),
            delegations: nextDelegations,
            revocations: nextRevocations,
            envelopes: nextEnvelopes,
          },
          options
        );
      }
    }
  } catch {
    // Non-fatal if no AI vault exists yet
  }

  const latestCfg = getNetdiskSyncConfig();
  saveNetdiskSyncConfig({
    ...latestCfg,
    devices: remainingDevices,
  });

  return { ok: true, devices: remainingDevices };
}

/**
 * Immediately clears local group linkage and cancels any pending debounced push.
 * Keeps the selected `syncDriveProvider` unless `clearProvider: true`.
 */
export function disconnectLocalSync(options: { clearProvider?: boolean } = {}): void {
  if (pendingPushTimer !== null) {
    clearTimeout(pendingPushTimer);
    pendingPushTimer = null;
  }
  const cfg = getNetdiskSyncConfig();
  const keepPref = getSyncRuntimeMeta().syncSourcesEnabled;
  saveNetdiskSyncConfig({
    ...cfg,
    syncDriveProvider: options.clearProvider ? null : cfg.syncDriveProvider,
    groupId: null,
    devices: [],
  });
  updateSyncRuntimeMeta({
    syncSourcesEnabled: keepPref,
    lastVersion: 0,
    lastPulledAt: 0,
    lastSyncedAt: 0,
    dirty: false,
  });
}

/**
 * Disconnects this device from its linked group:
 * 1. Synchronously disconnects local state first so subsequent local mutations never leak into the old group;
 * 2. Removes this device from `/地道影视同步/auv_sync_state.json`'s `devices[]` on netdisk (best-effort).
 */
export async function disconnectSync(
  options: NetdiskSyncCallOptions & {
    clearProvider?: boolean;
    syncToNetdisk?: boolean;
  } = {}
): Promise<void> {
  const cfg = getNetdiskSyncConfig();
  const prevProvider = options.provider ?? cfg.syncDriveProvider;
  const prevGroupId = cfg.groupId;
  const selfDeviceId = cfg.deviceId;

  // Disconnect locally first synchronously to guarantee zero leakage on source switch
  disconnectLocalSync({ clearProvider: options.clearProvider });

  if (
    options.syncToNetdisk === false ||
    !prevProvider ||
    !prevGroupId ||
    (!options.adapter && !isSyncDriveLoggedIn(prevProvider))
  ) {
    return;
  }

  try {
    const remoteState = await readRemoteStateJson(prevProvider, options);
    if (!remoteState) {
      await wipeRemoteSyncData(prevProvider, options);
      return;
    }
    if (remoteState.groupId && remoteState.groupId !== prevGroupId) {
      return;
    }
    const remaining = remoteState.devices.filter((d) => d.deviceId !== selfDeviceId);
    if (remaining.length === 0) {
      clearActiveHostPairSecret(selfDeviceId);
      clearActiveHostPairSecret();
      await wipeRemoteSyncData(prevProvider, options);
      return;
    }
    if (remaining.length === remoteState.devices.length) {
      return;
    }
    const now = Date.now();
    const updatedState: SyncStateV2 = {
      ...remoteState,
      schemaVersion: 2,
      groupId: prevGroupId,
      version: remoteState.version + 1,
      updatedAt: now,
      devices: remaining,
    };
    await writeRemoteStateJson(prevProvider, updatedState, options);

    const remoteVault = await readRemoteAiVaultJson(prevProvider, options).catch(() => null);
    if (remoteVault && remoteVault.groupId === prevGroupId) {
      const nextEnvelopes = { ...remoteVault.envelopes };
      delete nextEnvelopes[selfDeviceId];
      await writeRemoteAiVaultJson(
        prevProvider,
        {
          ...remoteVault,
          version: remoteVault.version + 1,
          updatedAt: now,
          devices: remoteVault.devices.filter((d) => d.deviceId !== selfDeviceId),
          envelopes: nextEnvelopes,
        },
        options
      ).catch(() => {});
    }
  } catch {
    // Best-effort remote cleanup when offline
  }
}

function selfDeviceIdOrCfg(cfg: NetdiskSyncConfig): string {
  return cfg.deviceId;
}

const FOREGROUND_AI_VAULT_PULL_MIN_INTERVAL_MS = 15_000;
let lastAiVaultCheckAt = 0;
let postClaimVaultCatchupTimers: Array<ReturnType<typeof setTimeout>> = [];

function clearPostClaimAiVaultCatchup(): void {
  for (const t of postClaimVaultCatchupTimers) {
    clearTimeout(t);
  }
  postClaimVaultCatchupTimers = [];
}

/**
 * When Claimer enters the 6-digit pairing code, Host polls ~1–2s later to finalize `hostDelegation`
 * and seal the AI API Key envelope for Claimer's public key. These lightweight follow-up pulls ensure
 * Claimer automatically decrypts and displays the `AI` tab within seconds without manual refresh.
 */
function schedulePostClaimAiVaultCatchup(
  expectedProvider: SyncDriveProvider,
  expectedGroupId: string
): void {
  if (typeof window === 'undefined') return;
  clearPostClaimAiVaultCatchup();
  for (const delayMs of [2_600, 6_200]) {
    const timer = setTimeout(() => {
      const cfg = getNetdiskSyncConfig();
      if (cfg.syncDriveProvider !== expectedProvider || cfg.groupId !== expectedGroupId) {
        return;
      }
      if (!isSyncDriveLoggedIn(expectedProvider)) return;
      void getLocalAiProviderConfig().then((existing) => {
        if (existing?.apiKey) return;
        lastAiVaultCheckAt = Date.now();
        void syncAiKeyVaultNow();
      });
    }, delayMs);
    postClaimVaultCatchupTimers.push(timer);
  }
}

// ---------------------------------------------------------------------------
// Local-First Lifecycle Scheduler
// ---------------------------------------------------------------------------

let pendingPushTimer: ReturnType<typeof setTimeout> | null = null;
let lifecycleInstalled = false;

export function flushSyncPushNow(): void {
  if (pendingPushTimer !== null) {
    clearTimeout(pendingPushTimer);
    pendingPushTimer = null;
  }
  if (!isNetdiskSyncActive()) return;
  void syncNow({ forceFullPull: false, pushIfDirtyOrChanged: true });
}

/**
 * Schedules a debounced netdisk sync push at key user milestones (pause, exit playback,
 * episode switch, follow toggle, subscription change).
 */
export function scheduleSyncPush(_reason = 'mutation', debounceMs = PUSH_DEBOUNCE_MS): void {
  if (!isNetdiskSyncActive()) return;
  updateSyncRuntimeMeta({ dirty: true });
  if (pendingPushTimer !== null) {
    clearTimeout(pendingPushTimer);
  }
  pendingPushTimer = setTimeout(() => {
    pendingPushTimer = null;
    if (!isNetdiskSyncActive()) return;
    void syncNow({ forceFullPull: false, pushIfDirtyOrChanged: true });
  }, debounceMs);
}

/**
 * Installs automatic Local-First Netdisk sync lifecycle hooks:
 * - Pulls once on boot (if linked on a logged-in drive)
 * - Pulls on `visibilitychange -> visible` when `now - lastPulledAt > 5 minutes`
 * - Flushes pending / dirty state when page goes hidden
 * - Listens to local follow/subscription/history-delete mutation events for debounced push
 */
export function installE2eeSyncLifecycle(): () => void {
  if (typeof window === 'undefined' || lifecycleInstalled) {
    return () => {};
  }
  lifecycleInstalled = true;

  if (isNetdiskSyncActive()) {
    void syncNow({ forceFullPull: false });
  }

  const onVisibilityChange = () => {
    if (!isNetdiskSyncActive()) return;
    if (document.visibilityState === 'hidden') {
      if (pendingPushTimer !== null || getSyncRuntimeMeta().dirty) {
        flushSyncPushNow();
      }
    } else if (document.visibilityState === 'visible') {
      const meta = getSyncRuntimeMeta();
      const now = Date.now();
      if (now - meta.lastPulledAt > FOREGROUND_PULL_MIN_INTERVAL_MS) {
        lastAiVaultCheckAt = now;
        void syncNow({ forceFullPull: false });
      } else {
        if (meta.dirty) {
          flushSyncPushNow();
        }
        if (now - lastAiVaultCheckAt > FOREGROUND_AI_VAULT_PULL_MIN_INTERVAL_MS) {
          lastAiVaultCheckAt = now;
          void syncAiKeyVaultNow().catch(() => null);
        }
      }
    }
  };

  const onWindowFocus = () => {
    if (!isNetdiskSyncActive()) return;
    const now = Date.now();
    if (now - lastAiVaultCheckAt > FOREGROUND_AI_VAULT_PULL_MIN_INTERVAL_MS) {
      lastAiVaultCheckAt = now;
      void syncAiKeyVaultNow().catch(() => null);
    }
  };

  const onLocalMutation = () => {
    if (isNetdiskSyncActive()) {
      scheduleSyncPush('local_event');
    }
  };

  const onOnline = () => {
    if (isNetdiskSyncActive() && getSyncRuntimeMeta().dirty) {
      scheduleSyncPush('network_online', 500);
    }
  };

  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('focus', onWindowFocus);
  window.addEventListener('tvbox-local-sync-mutation', onLocalMutation);
  window.addEventListener('online', onOnline);

  return () => {
    lifecycleInstalled = false;
    clearPostClaimAiVaultCatchup();
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('focus', onWindowFocus);
    window.removeEventListener('tvbox-local-sync-mutation', onLocalMutation);
    window.removeEventListener('online', onOnline);
  };
}

// ---------------------------------------------------------------------------
// High-Level AI Provider Config & Multi-Device E2EE Key Vault Operations
// ---------------------------------------------------------------------------

export interface AiKeyVaultStatus {
  configured: boolean;
  config: AiProviderConfig | null;
  maskedApiKey: string;
  publicKeyShortId: string;
  signPublicKey: string;
  encPublicKey: string;
  trustedDeviceCount: number;
  trustedDeviceIds: string[];
  syncLinked: boolean;
  syncProvider: SyncDriveProvider | null;
}

/**
 * Fast local-only lookup of the device's decrypted AI provider configuration (zero network I/O).
 */
export async function getLocalAiProviderConfig(): Promise<AiProviderConfig | null> {
  const cfg = getNetdiskSyncConfig();
  const existingIdentity = readExistingLocalDeviceCryptoIdentity(cfg.deviceId);
  if (!existingIdentity) {
    return null;
  }
  return loadLocalEncryptedAiConfig(existingIdentity);
}

export async function getAiKeyVaultStatus(
  options: NetdiskSyncCallOptions = {}
): Promise<AiKeyVaultStatus> {
  const cfg = getNetdiskSyncConfig();
  const now = Date.now();
  const selfDevice = getLocalDeviceInfo(now);
  const selfIdentity = await getOrCreateLocalDeviceCryptoIdentity(cfg.deviceId, now);

  let trustedDeviceIds = [selfIdentity.deviceId];
  const provider = options.provider ?? cfg.syncDriveProvider;
  const syncLinked = Boolean(provider && cfg.groupId && (options.adapter || isSyncDriveLoggedIn(provider)));

  if (syncLinked && provider && cfg.groupId) {
    const finalized = await tryFinalizePendingHostPairClaim(
      provider,
      cfg.groupId,
      selfDevice,
      null,
      cfg.devices,
      now,
      options
    ).catch(() => null);

    const syncedVault = await syncAiKeyVaultInternal(provider, cfg.groupId, selfDevice, {
      ...options,
      extraDevices: finalized?.extraDevices,
      extraDelegations: finalized?.extraDelegations,
    }).catch(() => null);

    if (syncedVault && syncedVault.groupId === cfg.groupId) {
      const peers = await resolveTrustedPeersFromSelf({
        groupId: cfg.groupId,
        selfIdentity,
        delegations: syncedVault.delegations,
        revocations: syncedVault.revocations,
      });
      trustedDeviceIds = Array.from(peers.keys());
    }
  }

  const [config, publicKeyShortId] = await Promise.all([
    loadLocalEncryptedAiConfig(selfIdentity),
    formatPublicKeyShortId(selfIdentity.signPublicKey),
  ]);

  return {
    configured: Boolean(config?.apiKey),
    config,
    maskedApiKey: config ? maskApiKey(config.apiKey) : '',
    publicKeyShortId,
    signPublicKey: selfIdentity.signPublicKey,
    encPublicKey: selfIdentity.encPublicKey,
    trustedDeviceCount: trustedDeviceIds.length,
    trustedDeviceIds,
    syncLinked,
    syncProvider: provider ?? null,
  };
}

export function isLocalOrPrivateLanHost(rawHost: string): boolean {
  const h = rawHost.trim().replace(/^\[|\]$/g, '').toLowerCase();
  if (!h) return false;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local')) {
    return true;
  }
  if (h === '::1' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80:')) {
    return true;
  }
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const [a, b, c, d] = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
  if ([a, b, c, d].some((n) => n > 255)) return false;
  if (a === 127 || a === 10) return true;
  if (a === 192 && b === 168) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 169 && b === 254) return true;
  return false;
}

export function resolveStrictAiChatEndpoint(rawBaseUrl: string): string {
  const trimmed = rawBaseUrl.trim();
  if (!trimmed) {
    throw new Error('请填写模型服务接口地址');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('请填写有效的 https:// 模型服务接口地址');
  }
  if (parsed.protocol === 'https:') {
    // Allowed
  } else if (parsed.protocol === 'http:') {
    if (!isLocalOrPrivateLanHost(parsed.hostname)) {
      throw new Error(
        '为保护 API Key 不被明文抓包，公网模型接口必须使用 https:// 加密地址（仅本机或局域网服务可使用 http://）'
      );
    }
  } else {
    throw new Error('模型服务接口仅支持 https:// 协议（或本机局域网 http://）');
  }
  const clean = trimmed.replace(/\/+$/, '');
  return clean.endsWith('/chat/completions') ? clean : `${clean}/chat/completions`;
}

export async function invokeDesktopStrictAiChat(
  baseUrl: string,
  apiKey: string,
  bodyJson: string,
  timeoutMs = 35_000
): Promise<{ status: number; body: string }> {
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<{ status: number; body: string }>('desktop_ai_chat_completions', {
    baseUrl,
    apiKey,
    bodyJson,
    timeoutMs,
  });
}

export async function saveAndSyncAiProviderConfig(
  input: Omit<AiProviderConfig, 'updatedAt'> & { updatedAt?: number },
  options: NetdiskSyncCallOptions = {}
): Promise<{
  config: AiProviderConfig;
  syncedToNetdisk: boolean;
  trustedDeviceCount: number;
}> {
  const now = Date.now();
  let effectiveKey = (input.apiKey || '').trim();
  if (!effectiveKey) {
    const existing = await getLocalAiProviderConfig();
    if (existing?.apiKey) {
      effectiveKey = existing.apiKey;
    }
  }
  const clean = sanitizeAiProviderConfig({
    ...input,
    apiKey: effectiveKey,
    updatedAt: input.updatedAt && input.updatedAt > 0 ? input.updatedAt : now,
  });
  if (!clean) {
    throw new Error('请填写有效的 API Key');
  }
  if (!clean.baseUrl) {
    throw new Error('请填写模型服务 Base URL');
  }
  resolveStrictAiChatEndpoint(clean.baseUrl);
  if (!clean.model) {
    throw new Error('请填写模型名称');
  }

  const cfg = getNetdiskSyncConfig();
  const selfDevice = getLocalDeviceInfo(now);
  const selfIdentity = await getOrCreateLocalDeviceCryptoIdentity(selfDevice.deviceId, now);
  await saveLocalEncryptedAiConfig(selfIdentity, clean);
  dispatchAiConfigChanged();

  const provider = options.provider ?? cfg.syncDriveProvider;
  const canSync = Boolean(
    provider && cfg.groupId && (options.adapter || isSyncDriveLoggedIn(provider))
  );

  if (canSync && provider && cfg.groupId) {
    const finalized = await tryFinalizePendingHostPairClaim(
      provider,
      cfg.groupId,
      selfDevice,
      null,
      cfg.devices,
      now,
      options
    ).catch(() => null);

    const vault = await syncAiKeyVaultInternal(provider, cfg.groupId, selfDevice, {
      ...options,
      extraDevices: finalized?.extraDevices,
      extraDelegations: finalized?.extraDelegations,
      forcePushLocalConfig: true,
    });
    const peers = vault
      ? await resolveTrustedPeersFromSelf({
          groupId: cfg.groupId,
          selfIdentity,
          delegations: vault.delegations,
          revocations: vault.revocations,
        })
      : new Map([[selfIdentity.deviceId, selfIdentity]]);
    return {
      config: clean,
      syncedToNetdisk: Boolean(vault),
      trustedDeviceCount: peers.size,
    };
  }

  return {
    config: clean,
    syncedToNetdisk: false,
    trustedDeviceCount: 1,
  };
}

export async function clearAndSyncAiProviderConfig(
  options: NetdiskSyncCallOptions = {}
): Promise<{ cleared: boolean; syncedToNetdisk: boolean }> {
  const now = Date.now();
  const cfg = getNetdiskSyncConfig();
  const selfDevice = getLocalDeviceInfo(now);
  const selfIdentity = await getOrCreateLocalDeviceCryptoIdentity(selfDevice.deviceId, now);

  clearLocalEncryptedAiConfig(selfIdentity.deviceId);
  dispatchAiConfigChanged();

  const provider = options.provider ?? cfg.syncDriveProvider;
  const canSync = Boolean(
    provider && cfg.groupId && (options.adapter || isSyncDriveLoggedIn(provider))
  );

  if (canSync && provider && cfg.groupId) {
    const remoteVault =
      (await readRemoteAiVaultJson(provider, options).catch(() => null)) ??
      createEmptyAiKeyVault(cfg.groupId, now);
    const baseVault =
      remoteVault.groupId === cfg.groupId
        ? remoteVault
        : createEmptyAiKeyVault(cfg.groupId, now);

    const clearNotice = await createSignedAiClearNotice({
      groupId: cfg.groupId,
      authorIdentity: selfIdentity,
      clearedAt: now,
    });

    const selfEntry: VaultDevicePublicEntry = {
      deviceId: selfDevice.deviceId,
      deviceName: selfDevice.name,
      platform: selfDevice.platform,
      signPublicKey: selfIdentity.signPublicKey,
      encPublicKey: selfIdentity.encPublicKey,
      addedAt: now,
    };

    await writeRemoteAiVaultJson(
      provider,
      {
        ...baseVault,
        version: baseVault.version + 1,
        updatedAt: now,
        configUpdatedAt: now,
        configAuthorDeviceId: selfIdentity.deviceId,
        clearNotice,
        devices: mergeVaultDevices(baseVault.devices, [selfEntry]),
        envelopes: {},
      },
      options
    );
    return { cleared: true, syncedToNetdisk: true };
  }

  return { cleared: true, syncedToNetdisk: false };
}

export async function syncAiKeyVaultNow(
  options: NetdiskSyncCallOptions = {}
): Promise<AiKeyVaultStatus> {
  const cfg = getNetdiskSyncConfig();
  const provider = options.provider ?? cfg.syncDriveProvider;
  if (provider && cfg.groupId && (options.adapter || isSyncDriveLoggedIn(provider))) {
    const now = Date.now();
    const selfDevice = getLocalDeviceInfo(now);
    const finalized = await tryFinalizePendingHostPairClaim(
      provider,
      cfg.groupId,
      selfDevice,
      null,
      cfg.devices,
      now,
      options
    ).catch(() => null);

    await syncAiKeyVaultInternal(provider, cfg.groupId, selfDevice, {
      ...options,
      extraDevices: finalized?.extraDevices,
      extraDelegations: finalized?.extraDelegations,
    });
  }
  return getAiKeyVaultStatus(options);
}

export interface AiConnectionTestResult {
  ok: boolean;
  latencyMs: number;
  model: string;
  replyPreview: string;
  error?: string;
}

/**
 * Verifies AI Provider connectivity against `{baseUrl}/chat/completions`.
 * Security guarantee:
 * - Disabled on pure Web browsers (no browser `fetch`, no `/api/proxy`).
 * - On Tauri Desktop, executes exclusively through native Rust IPC (`desktop_ai_chat_completions`)
 *   backed by `StrictAiHttpClient` (`rustls` + compiled-in `webpki-roots` ONLY, rejecting
 *   OS/user self-signed MITM certificates and enforcing `https://` for public hosts).
 */
export async function testAiProviderConnection(
  input: Pick<AiProviderConfig, 'providerId' | 'baseUrl' | 'model' | 'apiKey'>,
  options: { signal?: AbortSignal; fetchImpl?: typeof fetch } = {}
): Promise<AiConnectionTestResult> {
  let effectiveKey = (input.apiKey || '').trim();
  if (!effectiveKey) {
    const existing = await getLocalAiProviderConfig();
    if (existing?.apiKey) {
      effectiveKey = existing.apiKey;
    }
  }
  const clean = sanitizeAiProviderConfig({
    ...input,
    apiKey: effectiveKey,
  });
  if (!clean || !clean.apiKey) {
    return { ok: false, latencyMs: 0, model: '', replyPreview: '', error: '请先填写 API Key' };
  }
  if (!clean.model) {
    return { ok: false, latencyMs: 0, model: '', replyPreview: '', error: '请填写模型名称' };
  }

  let endpoint: string;
  try {
    endpoint = resolveStrictAiChatEndpoint(clean.baseUrl);
  } catch (urlErr) {
    return {
      ok: false,
      latencyMs: 0,
      model: clean.model,
      replyPreview: '',
      error: urlErr instanceof Error ? urlErr.message : '请填写有效的 https:// 服务地址',
    };
  }

  if (!options.fetchImpl && !isTauriRuntime()) {
    return {
      ok: false,
      latencyMs: 0,
      model: clean.model,
      replyPreview: '',
      error: 'AI 模型能力仅在客户端 App 内提供',
    };
  }

  const bodyJson = JSON.stringify({
    model: clean.model,
    messages: [{ role: 'user', content: 'Reply with OK' }],
    max_tokens: 8,
    temperature: 0,
    stream: false,
  });

  const startedAt = Date.now();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 12_000);
  const onExternalAbort = () => ac.abort();
  options.signal?.addEventListener('abort', onExternalAbort, { once: true });

  const parseRawResult = (status: number, rawText: string): AiConnectionTestResult => {
    const latencyMs = Math.max(1, Date.now() - startedAt);
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = JSON.parse(rawText) as Record<string, unknown>;
    } catch {
      parsed = null;
    }

    if (status < 200 || status >= 300) {
      const errObj = parsed?.error as Record<string, unknown> | string | undefined;
      const errMsg =
        (typeof errObj === 'object' && errObj && typeof errObj.message === 'string'
          ? errObj.message
          : typeof errObj === 'string'
            ? errObj
            : typeof parsed?.message === 'string'
              ? parsed.message
              : '') || `HTTP ${status}`;
      return {
        ok: false,
        latencyMs,
        model: clean.model,
        replyPreview: '',
        error: status === 401 || status === 403 ? `鉴权失败：${errMsg}` : `请求失败：${errMsg}`,
      };
    }

    const choices = Array.isArray(parsed?.choices)
      ? (parsed.choices as Array<Record<string, unknown>>)
      : [];
    const firstMsg = (choices[0]?.message as Record<string, unknown> | undefined)?.content;
    const replyPreview = typeof firstMsg === 'string' ? firstMsg.trim().slice(0, 40) : 'OK';
    const actualModel = typeof parsed?.model === 'string' ? parsed.model : clean.model;

    return {
      ok: true,
      latencyMs,
      model: actualModel,
      replyPreview: replyPreview || 'OK',
    };
  };

  try {
    if (options.fetchImpl) {
      const resp = await options.fetchImpl(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${clean.apiKey}`,
        },
        body: bodyJson,
        signal: ac.signal,
      });
      return parseRawResult(resp.status, await resp.text());
    }

    const ipcResp = await invokeDesktopStrictAiChat(
      clean.baseUrl,
      clean.apiKey,
      bodyJson,
      12_000
    );
    return parseRawResult(ipcResp.status, ipcResp.body);
  } catch (err) {
    const latencyMs = Math.max(1, Date.now() - startedAt);
    const msg = ac.signal.aborted
      ? '连接超时（12秒），请检查网络或服务地址'
      : err instanceof Error
        ? err.message
        : String(err || '网络请求异常');
    return {
      ok: false,
      latencyMs,
      model: clean.model,
      replyPreview: '',
      error: msg,
    };
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onExternalAbort);
  }
}
