import QRCode from 'qrcode';
import {
  exportSyncedSiteHealth,
  mergeSyncedSiteHealth,
  type SyncedSiteHealth,
} from '../engine/siteHealth';
import {
  type FollowSeriesItem,
  getAllFollowRecordsForSync,
  replaceAllFollowRecordsFromSync,
} from '../storage/followStore';
import {
  getActiveLiveUrl,
  getActiveSubUrl,
  getSubscriptionsUpdatedAt,
  getWatchHistory,
  getWatchHistoryTombstones,
  replaceWatchHistoryFromSync,
  setActiveLiveUrl,
  setActiveSubUrl,
  upsertSavedLiveUrl,
  upsertSavedSubscription,
  type WatchHistoryTombstone,
} from '../storage/localStore';
import type { WatchHistoryItem } from '../types/tvbox';
import { normalizeMediaTitle } from '../utils/mediaTitle';

export const DEFAULT_SYNC_API_BASE = 'https://sync.auvtv.ccwu.cc';
export const FOREGROUND_PULL_MIN_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes
export const PUSH_DEBOUNCE_MS = 1400;
export const PAIR_CODE_TTL_SEC = 600; // 10 minutes
export const PBKDF2_ITERATIONS = 100_000;
export const MAX_SYNC_HISTORY = 80;
export const MAX_SYNC_FOLLOWS = 50;

const SYNC_STORAGE_KEYS = {
  CREDENTIALS: 'tvbox.e2ee_sync_creds.v1',
  META: 'tvbox.e2ee_sync_meta.v1',
};

export interface SyncCredentials {
  boxId: string; // 32-char lowercase hex (16 random bytes)
  masterKey: string; // 43-char base64url_nopad (32 random bytes)
  apiBase?: string;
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
  vodId: string;
  lineIndex: number;
  lineName: string;
  episodeIndex: number;
  episodeName: string;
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

export interface SyncStateV1 {
  schemaVersion: 1;
  updatedAt: number;
  subscriptions?: SyncedSubscriptions | null;
  history: SyncedHistoryItem[];
  follows: SyncedFollowItem[];
  siteHealth: Record<string, SyncedSiteHealth>;
}

export interface PairingCodeSession {
  code: string;
  formattedCode: string;
  qrPayload: string;
  qrDataUrl: string;
  expiresAtMs: number;
  boxId: string;
}

function getWebCrypto(): Crypto {
  const c = globalThis.crypto;
  if (!c || !c.subtle) {
    throw new Error('当前浏览器环境不支持 WebCrypto 加密接口');
  }
  return c;
}

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export function hexToBytes(hex: string): Uint8Array {
  const clean = hex.trim().toLowerCase();
  if (clean.length % 2 !== 0 || !/^[0-9a-f]*$/.test(clean)) {
    throw new Error('无效的十六进制编码');
  }
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

export function base64UrlNoPadEncode(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  const b64 =
    typeof btoa === 'function'
      ? btoa(binary)
      : Buffer.from(bytes).toString('base64');
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlNoPadDecode(input: string): Uint8Array {
  const clean = String(input || '').trim().replace(/-/g, '+').replace(/_/g, '/');
  const padLen = (4 - (clean.length % 4)) % 4;
  const padded = clean + '='.repeat(padLen);
  if (typeof atob === 'function') {
    const bin = atob(padded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }
  return new Uint8Array(Buffer.from(padded, 'base64'));
}

export async function sha256Hex(message: string): Promise<string> {
  const wc = getWebCrypto();
  const data = new TextEncoder().encode(message);
  const digest = await wc.subtle.digest('SHA-256', data);
  return bytesToHex(new Uint8Array(digest));
}

/**
 * Generates a fresh sync box identity:
 * - `boxId`: 16 random bytes -> 32 lowercase hex chars
 * - `masterKey`: 32 random bytes -> `base64url_nopad`
 */
export function generateSyncCredentials(apiBase = DEFAULT_SYNC_API_BASE): SyncCredentials {
  const wc = getWebCrypto();
  const boxBytes = new Uint8Array(16);
  const keyBytes = new Uint8Array(32);
  wc.getRandomValues(boxBytes);
  wc.getRandomValues(keyBytes);
  return {
    boxId: bytesToHex(boxBytes),
    masterKey: base64UrlNoPadEncode(keyBytes),
    apiBase: apiBase.replace(/\/+$/, ''),
  };
}

/**
 * Computes `X-Box-Auth = hex(SHA-256("auv-auth-v1:" + masterKey))`.
 */
export async function computeBoxAuthHeader(masterKey: string): Promise<string> {
  return sha256Hex(`auv-auth-v1:${masterKey}`);
}

/**
 * Computes `codeHash = hex(SHA-256("auv-pair-v1:" + code))`.
 */
export async function computePairingCodeHash(code: string): Promise<string> {
  return sha256Hex(`auv-pair-v1:${code}`);
}

async function importRawAesGcmKey(rawKey32: Uint8Array): Promise<CryptoKey> {
  if (rawKey32.byteLength !== 32) {
    throw new Error('AES-256-GCM 密钥长度必须为 32 字节');
  }
  const wc = getWebCrypto();
  return wc.subtle.importKey(
    'raw',
    rawKey32.buffer.slice(rawKey32.byteOffset, rawKey32.byteOffset + rawKey32.byteLength) as ArrayBuffer,
    { name: 'AES-GCM' },
    false,
    ['encrypt', 'decrypt']
  );
}

/**
 * Derives a 256-bit AES-GCM key using `PBKDF2-HMAC-SHA256(UTF8(code), rawSalt16Bytes, 100_000)`.
 * Byte-for-byte compatible with `rust-core` (`pbkdf2_hmac::<Sha256>`).
 */
export async function derivePairingAesKey(
  code: string,
  rawSaltBytes: Uint8Array,
  iterations = PBKDF2_ITERATIONS
): Promise<CryptoKey> {
  const wc = getWebCrypto();
  const baseKey = await wc.subtle.importKey(
    'raw',
    new TextEncoder().encode(code),
    { name: 'PBKDF2' },
    false,
    ['deriveKey']
  );
  const saltBuf = rawSaltBytes.buffer.slice(
    rawSaltBytes.byteOffset,
    rawSaltBytes.byteOffset + rawSaltBytes.byteLength
  ) as ArrayBuffer;
  return wc.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: saltBuf,
      iterations,
      hash: 'SHA-256',
    },
    baseKey,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

/**
 * Encrypts UTF-8 plaintext into `"v1." + base64url_nopad(iv12) + "." + base64url_nopad(ciphertextWith16ByteTag)`.
 */
export async function encryptAes256GcmV1WithCryptoKey(
  cryptoKey: CryptoKey,
  plaintext: string,
  fixedIvForTest?: Uint8Array
): Promise<string> {
  const wc = getWebCrypto();
  const iv = fixedIvForTest ?? wc.getRandomValues(new Uint8Array(12));
  if (iv.byteLength !== 12) {
    throw new Error('AES-GCM IV 必须为 12 字节');
  }
  const ivBuf = iv.buffer.slice(iv.byteOffset, iv.byteOffset + iv.byteLength) as ArrayBuffer;
  const encoded = new TextEncoder().encode(plaintext);
  const ctBuf = await wc.subtle.encrypt(
    { name: 'AES-GCM', iv: ivBuf, tagLength: 128 },
    cryptoKey,
    encoded
  );
  const ctBytes = new Uint8Array(ctBuf);
  return `v1.${base64UrlNoPadEncode(iv)}.${base64UrlNoPadEncode(ctBytes)}`;
}

/**
 * Decrypts `"v1.<iv_b64url>.<ct_with_tag_b64url>"` back to UTF-8 string.
 */
export async function decryptAes256GcmV1WithCryptoKey(
  cryptoKey: CryptoKey,
  envelope: string
): Promise<string> {
  const parts = String(envelope || '').trim().split('.');
  if (parts.length !== 3 || parts[0] !== 'v1') {
    throw new Error('不支持的加密数据格式');
  }
  const iv = base64UrlNoPadDecode(parts[1]);
  const ct = base64UrlNoPadDecode(parts[2]);
  if (iv.byteLength !== 12 || ct.byteLength < 16) {
    throw new Error('密文参数损坏或长度异常');
  }
  const wc = getWebCrypto();
  const ivBuf = iv.buffer.slice(iv.byteOffset, iv.byteOffset + iv.byteLength) as ArrayBuffer;
  const ctBuf = ct.buffer.slice(ct.byteOffset, ct.byteOffset + ct.byteLength) as ArrayBuffer;
  const ptBuf = await wc.subtle.decrypt(
    { name: 'AES-GCM', iv: ivBuf, tagLength: 128 },
    cryptoKey,
    ctBuf
  );
  return new TextDecoder().decode(ptBuf);
}

export async function encryptWithMasterKey(
  masterKeyB64: string,
  plaintext: string,
  fixedIvForTest?: Uint8Array
): Promise<string> {
  const keyBytes = base64UrlNoPadDecode(masterKeyB64);
  const key = await importRawAesGcmKey(keyBytes);
  return encryptAes256GcmV1WithCryptoKey(key, plaintext, fixedIvForTest);
}

export async function decryptWithMasterKey(
  masterKeyB64: string,
  envelope: string
): Promise<string> {
  const keyBytes = base64UrlNoPadDecode(masterKeyB64);
  const key = await importRawAesGcmKey(keyBytes);
  return decryptAes256GcmV1WithCryptoKey(key, envelope);
}

export function isValidSixDigitPairingCode(code: string): boolean {
  if (!/^[1-9]\d{5}$/.test(code)) return false;
  if (/^(\d)\1{5}$/.test(code)) return false;
  if (code === '123456' || code === '654321') return false;
  return true;
}

export function generateSixDigitPairingCode(): string {
  const wc = getWebCrypto();
  const buf = new Uint32Array(1);
  for (let attempt = 0; attempt < 64; attempt++) {
    wc.getRandomValues(buf);
    const num = 100_000 + (buf[0] % 900_000);
    const str = String(num);
    if (isValidSixDigitPairingCode(str)) {
      return str;
    }
  }
  return '583921';
}

export function formatSixDigitCode(code: string): string {
  const clean = code.replace(/\D+/g, '').slice(0, 6);
  if (clean.length <= 3) return clean;
  return `${clean.slice(0, 3)} ${clean.slice(3)}`;
}

/**
 * Extracts a 6-digit pairing code from user input (supports raw `583 921` or `auvsync://pair?code=583921`).
 */
export function normalizeClaimCodeInput(rawInput: string): string {
  const trimmed = String(rawInput || '').trim();
  const uriMatch = trimmed.match(/[?&]code=(\d{6})\b/i);
  if (uriMatch?.[1]) return uriMatch[1];
  const compact = trimmed.replace(/\s+/g, '');
  if (/^\d{6}$/.test(compact)) return compact;
  throw new Error('请输入有效的 6 位数字接力码');
}

export function getSyncCredentials(): SyncCredentials | null {
  try {
    const raw = localStorage.getItem(SYNC_STORAGE_KEYS.CREDENTIALS);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SyncCredentials>;
    if (
      typeof parsed.boxId === 'string' &&
      /^[0-9a-f]{32}$/.test(parsed.boxId) &&
      typeof parsed.masterKey === 'string' &&
      parsed.masterKey.length >= 40
    ) {
      return {
        boxId: parsed.boxId,
        masterKey: parsed.masterKey,
        apiBase: (parsed.apiBase || DEFAULT_SYNC_API_BASE).replace(/\/+$/, ''),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function saveSyncCredentials(creds: SyncCredentials | null): void {
  if (!creds) {
    localStorage.removeItem(SYNC_STORAGE_KEYS.CREDENTIALS);
  } else {
    localStorage.setItem(
      SYNC_STORAGE_KEYS.CREDENTIALS,
      JSON.stringify({
        boxId: creds.boxId.toLowerCase(),
        masterKey: creds.masterKey,
        apiBase: (creds.apiBase || DEFAULT_SYNC_API_BASE).replace(/\/+$/, ''),
      })
    );
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('tvbox-sync-status-changed'));
  }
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
    // ignore quota errors
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('tvbox-sync-status-changed'));
  }
  return next;
}

export function setSyncSourcesPreference(enabled: boolean): void {
  updateSyncRuntimeMeta({ syncSourcesEnabled: enabled });
  if (enabled && getSyncCredentials()) {
    scheduleSyncPush('toggle_sync_sources');
  }
}

export function disconnectLocalSync(): void {
  if (pendingPushTimer !== null) {
    clearTimeout(pendingPushTimer);
    pendingPushTimer = null;
  }
  const keepPref = getSyncRuntimeMeta().syncSourcesEnabled;
  saveSyncCredentials(null);
  updateSyncRuntimeMeta({
    syncSourcesEnabled: keepPref,
    lastVersion: 0,
    lastPulledAt: 0,
    lastSyncedAt: 0,
    dirty: false,
  });
}

function toInt(val: unknown, fallback = 0): number {
  const n = Number(val);
  return Number.isFinite(n) ? Math.max(0, Math.round(n)) : fallback;
}

function sanitizeSyncedHistoryItem(raw: Partial<SyncedHistoryItem>): SyncedHistoryItem | null {
  const title = String(raw.title || '').trim();
  const normKey = normalizeMediaTitle(raw.normKey || title) || String(raw.normKey || '').trim();
  if (!normKey || !title) return null;
  return {
    normKey,
    title,
    poster: String(raw.poster || '').trim(),
    siteKey: String(raw.siteKey || '').trim(),
    siteName: String(raw.siteName || '').trim(),
    vodId: String(raw.vodId || '').trim(),
    lineIndex: toInt(raw.lineIndex),
    lineName: String(raw.lineName || '').trim(),
    episodeIndex: toInt(raw.episodeIndex),
    episodeName: String(raw.episodeName || '').trim(),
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

/**
 * Builds a clean, integer-normalized `SyncStateV1` snapshot from local storage.
 */
export function buildLocalSyncState(
  syncSources = getSyncRuntimeMeta().syncSourcesEnabled,
  now = Date.now()
): SyncStateV1 {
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
      vodId: h.vod_id,
      lineIndex: h.lineIndex,
      lineName: h.lineName,
      episodeIndex: h.episodeIndex,
      episodeName: h.episodeName,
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
  const subscriptions: SyncedSubscriptions | undefined =
    syncSources && (vodUrl || liveUrl || subsUpdated > 0)
      ? {
          vodUrl,
          liveUrl,
          updatedAt: Math.round(subsUpdated || now),
        }
      : undefined;

  return {
    schemaVersion: 1,
    updatedAt: Math.round(now),
    ...(subscriptions ? { subscriptions } : {}),
    history: Array.from(historyMap.values())
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_SYNC_HISTORY),
    follows: follows.sort((a, b) => b.updatedAt - a.updatedAt).slice(0, MAX_SYNC_FOLLOWS),
    siteHealth: exportSyncedSiteHealth(),
  };
}

/**
 * Conflict-free LWW + tombstone merge between `local` and `remote` `SyncStateV1` snapshots.
 * Aligns `history` and `follows` by `normKey = normalizeMediaTitle(title)` so cross-source items merge cleanly,
 * and honors `deleted: true` soft-delete tombstones to prevent resurrection.
 */
export function mergeSyncStates(
  local: SyncStateV1,
  remote: Partial<SyncStateV1> | null | undefined,
  syncSources = true
): SyncStateV1 {
  if (!remote || typeof remote !== 'object') {
    return local;
  }

  // 1. Merge Watch History (LWW by normKey, retaining tombstones)
  const historyMap = new Map<string, SyncedHistoryItem>();
  for (const rawItem of [...(local.history || []), ...(remote.history || [])]) {
    const item = sanitizeSyncedHistoryItem(rawItem);
    if (!item) continue;
    const prev = historyMap.get(item.normKey);
    if (!prev || item.updatedAt > prev.updatedAt) {
      historyMap.set(item.normKey, item);
    } else if (item.updatedAt === prev.updatedAt && item.deleted && !prev.deleted) {
      // Tie-break identical timestamp in favor of explicit tombstone deletion
      historyMap.set(item.normKey, item);
    }
  }

  // 2. Merge Followed Series (LWW by normKey, retaining tombstones)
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

  // 3. Merge Site Health (LWW per siteKey)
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

  // 4. Merge Subscriptions (when `syncSources` is enabled)
  let mergedSubs: SyncedSubscriptions | undefined;
  if (syncSources) {
    const lSub = local.subscriptions || undefined;
    const rSub = remote.subscriptions || undefined;
    if (lSub && rSub) {
      const rHasAny = Boolean(rSub.vodUrl?.trim() || rSub.liveUrl?.trim());
      const lHasAny = Boolean(lSub.vodUrl?.trim() || lSub.liveUrl?.trim());
      if (rHasAny && !lHasAny) {
        mergedSubs = {
          vodUrl: (rSub.vodUrl || '').trim(),
          liveUrl: (rSub.liveUrl || '').trim(),
          updatedAt: toInt(rSub.updatedAt, Date.now()),
        };
      } else if (lHasAny && !rHasAny && toInt(lSub.updatedAt) >= toInt(rSub.updatedAt)) {
        mergedSubs = {
          vodUrl: (lSub.vodUrl || '').trim(),
          liveUrl: (lSub.liveUrl || '').trim(),
          updatedAt: toInt(lSub.updatedAt, Date.now()),
        };
      } else {
        const winner = toInt(rSub.updatedAt) > toInt(lSub.updatedAt) ? rSub : lSub;
        mergedSubs = {
          vodUrl: (winner.vodUrl || '').trim(),
          liveUrl: (winner.liveUrl || '').trim(),
          updatedAt: toInt(winner.updatedAt, Date.now()),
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

  const mergedUpdatedAt = Math.max(
    toInt(local.updatedAt),
    toInt(remote.updatedAt),
    Date.now()
  );

  return {
    schemaVersion: 1,
    updatedAt: Math.round(mergedUpdatedAt),
    ...(mergedSubs ? { subscriptions: mergedSubs } : {}),
    history: Array.from(historyMap.values())
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_SYNC_HISTORY),
    follows: Array.from(followMap.values())
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, MAX_SYNC_FOLLOWS),
    siteHealth,
  };
}

export interface AppliedSyncDiff {
  vodUrlChangedTo?: string;
  liveUrlChangedTo?: string;
  historyCount: number;
  followsCount: number;
}

/**
 * Applies a merged `SyncStateV1` snapshot into local stores and notifies UI subscribers.
 */
export function applyMergedSyncStateToLocal(
  merged: SyncStateV1,
  syncSources = getSyncRuntimeMeta().syncSourcesEnabled
): AppliedSyncDiff {
  // 1. Write Watch History + Tombstones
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
      activeHistory.push({
        id,
        vod_id: item.vodId,
        vod_name: item.title,
        vod_pic: item.poster,
        siteKey: item.siteKey,
        siteName: item.siteName,
        lineIndex: item.lineIndex,
        lineName: item.lineName,
        episodeIndex: item.episodeIndex,
        episodeName: item.episodeName,
        episodeUrl: prev?.episodeUrl || '',
        positionSec: item.positionSec,
        durationSec: item.durationSec,
        updatedAt: item.updatedAt,
      });
    }
  }
  replaceWatchHistoryFromSync(activeHistory, tombstones);

  // 2. Write Follows + Tombstones
  const followRecords: FollowSeriesItem[] = merged.follows.map((f) => ({
    ...f,
    deleted: Boolean(f.deleted),
  }));
  replaceAllFollowRecordsFromSync(followRecords);

  // 3. Merge Site Health Ledger
  mergeSyncedSiteHealth(merged.siteHealth);

  // 4. Apply Subscriptions if enabled & changed
  let vodUrlChangedTo: string | undefined;
  let liveUrlChangedTo: string | undefined;

  if (syncSources && merged.subscriptions) {
    const curVod = getActiveSubUrl().trim();
    const curLive = getActiveLiveUrl().trim();
    const nextVod = (merged.subscriptions.vodUrl || '').trim();
    const nextLive = (merged.subscriptions.liveUrl || '').trim();

    if (nextVod && nextVod !== curVod) {
      setActiveSubUrl(nextVod, { fromSync: true, updatedAt: merged.subscriptions.updatedAt });
      upsertSavedSubscription(nextVod);
      vodUrlChangedTo = nextVod;
    }
    if (nextLive !== curLive && (nextLive || merged.subscriptions.updatedAt > getSubscriptionsUpdatedAt())) {
      setActiveLiveUrl(nextLive, { fromSync: true, updatedAt: merged.subscriptions.updatedAt });
      if (nextLive) upsertSavedLiveUrl(nextLive);
      liveUrlChangedTo = nextLive;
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

/**
 * Encrypts and uploads `state` to `PUT /v1/box/:boxId`.
 */
export async function pushSyncStateToBox(
  creds: SyncCredentials,
  state: SyncStateV1,
  options: { fetchImpl?: typeof fetch; keepalive?: boolean } = {}
): Promise<{ ok: boolean; version?: number; updatedAt?: number; rateLimitedOrOffline?: boolean }> {
  const fetchFn = options.fetchImpl ?? fetch;
  const apiBase = (creds.apiBase || DEFAULT_SYNC_API_BASE).replace(/\/+$/, '');
  const ciphertext = await encryptWithMasterKey(creds.masterKey, JSON.stringify(state));
  const authHeader = await computeBoxAuthHeader(creds.masterKey);

  try {
    const res = await fetchFn(`${apiBase}/v1/box/${creds.boxId}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        'X-Box-Auth': authHeader,
      },
      body: JSON.stringify({
        ciphertext,
        updatedAt: Math.round(state.updatedAt),
        schemaVersion: 1,
      }),
      keepalive: options.keepalive,
    });

    if (res.status === 429 || res.status >= 500) {
      updateSyncRuntimeMeta({ dirty: true });
      return { ok: false, rateLimitedOrOffline: true };
    }
    if (!res.ok) {
      updateSyncRuntimeMeta({ dirty: true });
      return { ok: false };
    }

    const payload = (await res.json()) as {
      ok?: boolean;
      version?: number;
      updatedAt?: number;
    };
    const now = Date.now();
    updateSyncRuntimeMeta({
      lastVersion: toInt(payload.version, getSyncRuntimeMeta().lastVersion),
      lastSyncedAt: now,
      dirty: false,
    });
    return {
      ok: true,
      version: payload.version,
      updatedAt: payload.updatedAt,
    };
  } catch {
    // Quietly mark dirty when offline without throwing errors at the user
    updateSyncRuntimeMeta({ dirty: true });
    return { ok: false, rateLimitedOrOffline: true };
  }
}

/**
 * Downloads and decrypts `SyncStateV1` from `GET /v1/box/:boxId?sinceVersion=`.
 */
export async function pullSyncStateFromBox(
  creds: SyncCredentials,
  options: { sinceVersion?: number; fetchImpl?: typeof fetch } = {}
): Promise<{
  ok: boolean;
  found: boolean;
  notModified: boolean;
  version: number;
  state?: SyncStateV1;
  rateLimitedOrOffline?: boolean;
}> {
  const fetchFn = options.fetchImpl ?? fetch;
  const apiBase = (creds.apiBase || DEFAULT_SYNC_API_BASE).replace(/\/+$/, '');
  const authHeader = await computeBoxAuthHeader(creds.masterKey);
  const qs =
    options.sinceVersion && options.sinceVersion > 0
      ? `?sinceVersion=${Math.round(options.sinceVersion)}`
      : '';

  try {
    const res = await fetchFn(`${apiBase}/v1/box/${creds.boxId}${qs}`, {
      method: 'GET',
      headers: {
        'X-Box-Auth': authHeader,
      },
    });

    if (res.status === 404) {
      updateSyncRuntimeMeta({ lastPulledAt: Date.now() });
      return { ok: true, found: false, notModified: false, version: 0 };
    }
    if (res.status === 429 || res.status >= 500) {
      return {
        ok: false,
        found: false,
        notModified: false,
        version: 0,
        rateLimitedOrOffline: true,
      };
    }
    if (!res.ok) {
      return { ok: false, found: false, notModified: false, version: 0 };
    }

    const payload = (await res.json()) as {
      ok?: boolean;
      notModified?: boolean;
      version?: number;
      updatedAt?: number;
      ciphertext?: string;
    };
    const version = toInt(payload.version);
    const now = Date.now();

    if (payload.notModified) {
      updateSyncRuntimeMeta({
        lastVersion: version || getSyncRuntimeMeta().lastVersion,
        lastPulledAt: now,
        lastSyncedAt: now,
      });
      return { ok: true, found: true, notModified: true, version };
    }

    if (!payload.ciphertext) {
      return { ok: false, found: false, notModified: false, version };
    }

    const plaintext = await decryptWithMasterKey(creds.masterKey, payload.ciphertext);
    const remoteState = JSON.parse(plaintext) as SyncStateV1;
    updateSyncRuntimeMeta({
      lastVersion: version,
      lastPulledAt: now,
      lastSyncedAt: now,
    });
    return {
      ok: true,
      found: true,
      notModified: false,
      version,
      state: remoteState,
    };
  } catch {
    return {
      ok: false,
      found: false,
      notModified: false,
      version: 0,
      rateLimitedOrOffline: true,
    };
  }
}

/**
 * Performs a full Pull -> LWW Merge -> Apply Local -> Optional Push-back cycle.
 */
export async function syncNow(options: {
  forceFullPull?: boolean;
  pushIfDirtyOrChanged?: boolean;
  fetchImpl?: typeof fetch;
} = {}): Promise<{ ok: boolean; diff?: AppliedSyncDiff }> {
  const creds = getSyncCredentials();
  if (!creds) return { ok: false };

  const meta = getSyncRuntimeMeta();
  const sinceVersion = options.forceFullPull ? undefined : meta.lastVersion || undefined;

  const pulled = await pullSyncStateFromBox(creds, {
    sinceVersion,
    fetchImpl: options.fetchImpl,
  });

  if (!pulled.ok) {
    return { ok: false };
  }

  const localState = buildLocalSyncState(meta.syncSourcesEnabled);

  if (!pulled.found) {
    // Box doesn't exist on server yet -> push initial local snapshot
    const pushed = await pushSyncStateToBox(creds, localState, { fetchImpl: options.fetchImpl });
    return { ok: pushed.ok };
  }

  if (pulled.notModified) {
    if ((meta.dirty || options.pushIfDirtyOrChanged) && meta.dirty) {
      const pushed = await pushSyncStateToBox(creds, localState, { fetchImpl: options.fetchImpl });
      return { ok: pushed.ok };
    }
    return { ok: true };
  }

  const merged = mergeSyncStates(localState, pulled.state, meta.syncSourcesEnabled);
  const diff = applyMergedSyncStateToLocal(merged, meta.syncSourcesEnabled);

  // Push merged superset back if local had newer changes or dirty flag was set
  const shouldPushBack =
    options.pushIfDirtyOrChanged ??
    (meta.dirty || JSON.stringify(merged) !== JSON.stringify(pulled.state));

  if (shouldPushBack) {
    await pushSyncStateToBox(creds, merged, { fetchImpl: options.fetchImpl });
  }

  return { ok: true, diff };
}

/**
 * Creates a 6-digit numeric pairing code:
 * - Auto-initializes sync credentials if none exist yet, and uploads initial encrypted box snapshot
 *   so the claiming device receives subscriptions, watch progress, and follows immediately
 * - Derives temporary AES-256-GCM key via `PBKDF2-HMAC-SHA256(UTF8(code), rawSalt16Bytes, 100_000)`
 * - Retries automatically with a fresh 6-digit code upon HTTP 409 collision
 * - Generates a scannable QR code data URL (`auvsync://pair?code=xxxxxx`)
 */
export async function createPairingCode(options: {
  apiBase?: string;
  fetchImpl?: typeof fetch;
} = {}): Promise<PairingCodeSession> {
  const fetchFn = options.fetchImpl ?? fetch;
  const apiBase = (options.apiBase || getSyncCredentials()?.apiBase || DEFAULT_SYNC_API_BASE).replace(
    /\/+$/,
    ''
  );

  let creds = getSyncCredentials();
  if (!creds) {
    creds = generateSyncCredentials(apiBase);
    saveSyncCredentials(creds);
  } else if (options.apiBase && creds.apiBase !== apiBase) {
    creds = { ...creds, apiBase };
    saveSyncCredentials(creds);
  }

  // Upload latest local encrypted snapshot first so any device claiming this code gets instant state
  const currentSnapshot = buildLocalSyncState(getSyncRuntimeMeta().syncSourcesEnabled);
  await pushSyncStateToBox(creds, currentSnapshot, { fetchImpl: fetchFn });

  const wc = getWebCrypto();
  const credentialsJson = JSON.stringify({
    boxId: creds.boxId,
    masterKey: creds.masterKey,
  });

  for (let attempt = 0; attempt < 4; attempt++) {
    const code = generateSixDigitPairingCode();
    const codeHash = await computePairingCodeHash(code);
    const rawSalt = wc.getRandomValues(new Uint8Array(16));
    const saltB64 = base64UrlNoPadEncode(rawSalt);
    const pairAesKey = await derivePairingAesKey(code, rawSalt, PBKDF2_ITERATIONS);
    const encryptedCredentials = await encryptAes256GcmV1WithCryptoKey(
      pairAesKey,
      credentialsJson
    );

    const res = await fetchFn(`${apiBase}/v1/pair/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        codeHash,
        salt: saltB64,
        encryptedCredentials,
        ttlSec: PAIR_CODE_TTL_SEC,
      }),
    });

    if (res.status === 409) {
      // Code collision -> retry with another random 6-digit code
      continue;
    }

    if (!res.ok) {
      let errMsg = `创建接力码失败 (${res.status})`;
      try {
        const errBody = (await res.json()) as { error?: string };
        if (errBody?.error) errMsg = `创建接力码失败：${errBody.error}`;
      } catch {
        // ignore
      }
      throw new Error(errMsg);
    }

    const body = (await res.json()) as { ok?: boolean; expiresAt?: number };
    const expiresAtMs = toInt(body.expiresAt, Date.now() + PAIR_CODE_TTL_SEC * 1000);
    const qrPayload = `auvsync://pair?code=${code}`;
    let qrDataUrl = '';
    try {
      qrDataUrl = await QRCode.toDataURL(qrPayload, {
        width: 220,
        margin: 1,
        color: {
          dark: '#0a0b10',
          light: '#ffffff',
        },
      });
    } catch {
      qrDataUrl = '';
    }

    return {
      code,
      formattedCode: formatSixDigitCode(code),
      qrPayload,
      qrDataUrl,
      expiresAtMs,
      boxId: creds.boxId,
    };
  }

  throw new Error('接力码生成繁忙，请稍后重试');
}

/**
 * Claims a 6-digit pairing code from `/v1/pair/claim`, decrypts `{ boxId, masterKey }` via
 * `PBKDF2-HMAC-SHA256(100_000)`, saves credentials to `localStorage`, and immediately pulls,
 * merges, and pushes back the unified state!
 */
export async function claimPairingCode(
  rawCodeInput: string,
  options: { apiBase?: string; fetchImpl?: typeof fetch } = {}
): Promise<{ creds: SyncCredentials; diff?: AppliedSyncDiff }> {
  const fetchFn = options.fetchImpl ?? fetch;
  const code = normalizeClaimCodeInput(rawCodeInput);
  const apiBase = (options.apiBase || DEFAULT_SYNC_API_BASE).replace(/\/+$/, '');
  const codeHash = await computePairingCodeHash(code);

  const res = await fetchFn(`${apiBase}/v1/pair/claim`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ codeHash }),
  });

  if (res.status === 404) {
    throw new Error('接力码不存在或已过期（有效期 10 分钟，单次有效）');
  }
  if (res.status === 429) {
    throw new Error('尝试次数过多，请等待 1 分钟后再试');
  }
  if (!res.ok) {
    throw new Error(`配对请求失败 (${res.status})`);
  }

  const payload = (await res.json()) as {
    ok?: boolean;
    salt?: string;
    encryptedCredentials?: string;
  };
  if (!payload.salt || !payload.encryptedCredentials) {
    throw new Error('服务端返回的加密凭证不完整');
  }

  const rawSalt = base64UrlNoPadDecode(payload.salt);
  const pairAesKey = await derivePairingAesKey(code, rawSalt, PBKDF2_ITERATIONS);
  let decryptedJson: string;
  try {
    decryptedJson = await decryptAes256GcmV1WithCryptoKey(
      pairAesKey,
      payload.encryptedCredentials
    );
  } catch {
    throw new Error('接力码解密失败，请核对 6 位数字是否正确');
  }

  const parsed = JSON.parse(decryptedJson) as { boxId?: string; masterKey?: string };
  if (
    typeof parsed.boxId !== 'string' ||
    !/^[0-9a-f]{32}$/i.test(parsed.boxId) ||
    typeof parsed.masterKey !== 'string' ||
    parsed.masterKey.length < 40
  ) {
    throw new Error('解密出的同步箱凭证格式无效');
  }

  const creds: SyncCredentials = {
    boxId: parsed.boxId.toLowerCase(),
    masterKey: parsed.masterKey,
    apiBase,
  };
  saveSyncCredentials(creds);
  updateSyncRuntimeMeta({
    lastVersion: 0,
    lastPulledAt: 0,
    dirty: false,
  });

  // Immediately pull remote state, merge with local data, and push back merged superset!
  const syncRes = await syncNow({
    forceFullPull: true,
    pushIfDirtyOrChanged: true,
    fetchImpl: fetchFn,
  });

  return { creds, diff: syncRes.diff };
}

// ---------------------------------------------------------------------------
// Local-First Lifecycle Scheduler (Protects Cloudflare Free Quota)
// ---------------------------------------------------------------------------

let pendingPushTimer: ReturnType<typeof setTimeout> | null = null;
let lifecycleInstalled = false;

export function flushSyncPushNow(options: { keepalive?: boolean } = {}): void {
  if (pendingPushTimer !== null) {
    clearTimeout(pendingPushTimer);
    pendingPushTimer = null;
  }
  const creds = getSyncCredentials();
  if (!creds) return;
  const meta = getSyncRuntimeMeta();
  const state = buildLocalSyncState(meta.syncSourcesEnabled);
  void pushSyncStateToBox(creds, state, { keepalive: options.keepalive });
}

/**
 * Schedules a debounced encrypted push at key user milestones (pause, exit playback,
 * episode switch, follow toggle, subscription change). Never called on 1s playback ticks.
 */
export function scheduleSyncPush(_reason = 'mutation', debounceMs = PUSH_DEBOUNCE_MS): void {
  const creds = getSyncCredentials();
  if (!creds) return;
  updateSyncRuntimeMeta({ dirty: true });
  if (pendingPushTimer !== null) {
    clearTimeout(pendingPushTimer);
  }
  pendingPushTimer = setTimeout(() => {
    pendingPushTimer = null;
    const activeCreds = getSyncCredentials();
    if (!activeCreds) return;
    const meta = getSyncRuntimeMeta();
    const state = buildLocalSyncState(meta.syncSourcesEnabled);
    void pushSyncStateToBox(activeCreds, state);
  }, debounceMs);
}

/**
 * Installs automatic Local-First E2EE sync lifecycle hooks:
 * - Pulls once on boot (if paired)
 * - Pulls on `visibilitychange -> visible` only when `now - lastPulledAt > 5 minutes`
 * - Flushes pending / dirty state immediately on `visibilitychange -> hidden`
 * - Listens to local follow/subscription/history-delete mutation events for debounced push
 */
export function installE2eeSyncLifecycle(): () => void {
  if (typeof window === 'undefined' || lifecycleInstalled) {
    return () => {};
  }
  lifecycleInstalled = true;

  if (getSyncCredentials()) {
    void syncNow({ forceFullPull: false });
  }

  const onVisibilityChange = () => {
    if (!getSyncCredentials()) return;
    if (document.visibilityState === 'hidden') {
      if (pendingPushTimer !== null || getSyncRuntimeMeta().dirty) {
        flushSyncPushNow({ keepalive: true });
      }
    } else if (document.visibilityState === 'visible') {
      const meta = getSyncRuntimeMeta();
      if (Date.now() - meta.lastPulledAt > FOREGROUND_PULL_MIN_INTERVAL_MS) {
        void syncNow({ forceFullPull: false });
      } else if (meta.dirty) {
        flushSyncPushNow();
      }
    }
  };

  const onLocalMutation = () => {
    if (getSyncCredentials()) {
      scheduleSyncPush('local_event');
    }
  };

  const onOnline = () => {
    if (getSyncCredentials() && getSyncRuntimeMeta().dirty) {
      scheduleSyncPush('network_online', 500);
    }
  };

  document.addEventListener('visibilitychange', onVisibilityChange);
  window.addEventListener('tvbox-local-sync-mutation', onLocalMutation);
  window.addEventListener('online', onOnline);

  return () => {
    lifecycleInstalled = false;
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('tvbox-local-sync-mutation', onLocalMutation);
    window.removeEventListener('online', onOnline);
  };
}
