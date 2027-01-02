import {
  ensureFreshQuarkSessionCookie,
  ensureFreshUcSessionCookie,
} from '../engine/adapters/netdiskAdapter';
import { CLOUD_PROVIDER_META, UC_PC_UA } from '../engine/cloudQrAuth';
import {
  getCloudCredentials,
  isValidUcCookie,
  saveCloudCredentials,
} from '../storage/localStore';
import { proxyFetch as transportProxyFetch, type ProxyFetchOptions } from '../transport/proxyClient';
import type { CloudDriveCredentials } from '../types/tvbox';

export type SyncDriveProvider = 'quark' | 'uc' | 'ali' | 'baidu' | 'pan123';

export const SYNC_DRIVE_PROVIDERS: readonly SyncDriveProvider[] = [
  'quark',
  'uc',
  'ali',
  'baidu',
  'pan123',
] as const;

export const SYNC_FOLDER_NAME = '地道影视同步';
export const SYNC_FOLDER_PATH = `/${SYNC_FOLDER_NAME}`;
export const SYNC_STATE_FILE_NAME = 'auv_sync_state.json';
export const SYNC_PAIR_FILE_NAME = 'auv_sync_pair.json';
export const SYNC_README_FILE_NAME = '请勿删除-地道影视同步说明.txt';
export const SYNC_README_CONTENT = [
  '地道影视 · AUV 多端同步说明',
  '=============================',
  '',
  '【这个文件夹和里面的文件是做什么的？】',
  '本文件夹由「地道影视 · AUV」的「多端同步（我的设备）」功能自动创建，用于在你自己的个人网盘里保存以下同步数据：',
  `- ${SYNC_STATE_FILE_NAME}：已关联设备列表、观看历史、追更记录以及订阅源配置；`,
  `- ${SYNC_PAIR_FILE_NAME}：关联新设备时临时生成的 5 分钟防篡改配对凭证（不含明文匹配码）；`,
  '- auv_ai_vault.json：经各设备本地非对称公私钥加密并双向签名校验的 AI 模型配置密文信封。',
  '',
  '借助这些文件，你可以在手机、电视、电脑和网页端之间自动同步观看进度与追更列表。',
  '',
  '【删除或修改会有什么后果？】',
  `1. 删除 ${SYNC_STATE_FILE_NAME} 或整个「${SYNC_FOLDER_NAME}」文件夹：`,
  '   - 所有已关联设备之间的多端同步将中断，云端保存的观看历史、追更和订阅源配置会被清空；',
  '   - 已绑定设备后续同步时可能无法读取历史记录或需要重新关联。',
  '2. 手动修改同步文件内容导致格式损坏：',
  '   - 会导致云端历史记录无法解析、同步失效。',
  '3. 仅删除本说明文档：',
  '   - 不会影响已有同步数据，但下次写入同步记录时应用会自动重新补回本说明。',
  '',
  '【温馨提示】',
  '- 请保持网盘有足够的可用空间；如果网盘空间已满，观看历史与多端同步将无法继续写入。',
  '- 如果以后彻底不再使用多端同步，请先在应用「设置 → 我的设备」中断开关联，再手动删除整个文件夹，不会影响网盘里的其他个人文件。',
  '',
].join('\n');
export const NETDISK_SYNC_TIMEOUT_MS = 10_000;
export const NETDISK_SYNC_TIMEOUT_ERROR = '连接网盘超时，请稍后重试';

export type NetdiskSyncErrorKind =
  | 'quota_exceeded'
  | 'auth_expired'
  | 'corrupted'
  | 'unavailable';

export interface ClassifiedNetdiskSyncError {
  kind: NetdiskSyncErrorKind;
  provider: SyncDriveProvider;
  message: string;
  rawMessage: string;
}

const QUOTA_ERROR_KEYWORDS_RE =
  /\[QUOTA_EXCEEDED|空间不足|容量不足|空间已满|容量已满|剩余空间|超出容量|超出空间|存储空间|quota\s*exhausted|capacity\s*not\s*enough|space\s*not\s*enough|not\s*enough\s*space|insufficient\s*storage|no\s*space\s*left|exceed.*quota|disk\s*full/i;

const QUARK_QUOTA_CODES = new Set([32003, 41008, 41016, 23018, 31004]);
const BAIDU_QUOTA_CODES = new Set([-10, 31112, 31075]);
const PAN123_QUOTA_CODES = new Set([5113]);

export function isNetdiskQuotaErrorMessage(
  raw: string,
  code?: number | string | null,
  httpStatus?: number
): boolean {
  if (httpStatus === 507) return true;
  if (typeof code === 'number') {
    if (
      QUARK_QUOTA_CODES.has(code) ||
      BAIDU_QUOTA_CODES.has(code) ||
      PAN123_QUOTA_CODES.has(code)
    ) {
      return true;
    }
  }
  if (typeof code === 'string' && /QuotaExhausted|CapacityNotEnough|SpaceNotEnough/i.test(code)) {
    return true;
  }
  return QUOTA_ERROR_KEYWORDS_RE.test(raw || '');
}

export function classifyNetdiskSyncError(
  err: unknown,
  provider: SyncDriveProvider
): ClassifiedNetdiskSyncError {
  const label = getSyncDriveLabel(provider);
  const rawMessage =
    err instanceof Error ? err.message : typeof err === 'string' ? err : String(err || '');
  const cleanRaw = rawMessage.replace(/^\[[A-Z0-9_:-]+\]\s*/i, '').trim();

  if (
    /\[QUOTA_EXCEEDED/i.test(rawMessage) ||
    isNetdiskQuotaErrorMessage(rawMessage)
  ) {
    return {
      kind: 'quota_exceeded',
      provider,
      message: `${label}空间不足，观看历史同步已不可用，请清理网盘空间后重试`,
      rawMessage,
    };
  }

  if (
    /\[AUTH_REQUIRED/i.test(rawMessage) ||
    /登录已过期|登录已失效|请先登录|401|AccessTokenInvalid|AccessTokenExpired/i.test(rawMessage)
  ) {
    return {
      kind: 'auth_expired',
      provider,
      message: `${label}登录已失效，观看历史同步暂不可用，请在设置中重新登录`,
      rawMessage,
    };
  }

  if (/\[SYNC_CORRUPTED|解析失败|格式损坏|JSON/i.test(rawMessage)) {
    return {
      kind: 'corrupted',
      provider,
      message: `${label}中的同步记录已损坏，历史同步暂不可用`,
      rawMessage,
    };
  }

  if (/超时|timeout|network|failed to fetch|load failed|ECONN/i.test(rawMessage)) {
    return {
      kind: 'unavailable',
      provider,
      message: `${label}连接异常，观看历史暂未同步到云端`,
      rawMessage,
    };
  }

  const brief = cleanRaw.length > 32 ? `${cleanRaw.slice(0, 32)}…` : cleanRaw;
  return {
    kind: 'unavailable',
    provider,
    message: brief
      ? `${label}同步暂不可用（${brief}），观看历史暂未同步`
      : `${label}同步暂不可用，观看历史暂未同步`,
    rawMessage,
  };
}

const QUARK_PC_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) quark-cloud-drive/2.5.56 Chrome/100.0.4896.160 Electron/18.3.5.12-a038f7b798 Safari/537.36 Channel/pckk_other_ch';

const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const BAIDU_PCS_UA = 'netdisk;P2SP;3.0.0.8;netdisk;11.12.3;PC;PC-Windows';

const OSS_SDK_UA = 'aliyun-sdk-js/6.6.1 Chrome 98.0.4758.80 on Windows 10 64-bit';

export interface NetdiskSyncIoOptions {
  signal?: AbortSignal;
  timeoutMs?: number;
  proxyFetchImpl?: typeof transportProxyFetch;
}

export interface NetdiskSyncFileAdapter {
  readJsonFile(
    provider: SyncDriveProvider,
    fileName: string,
    options?: NetdiskSyncIoOptions
  ): Promise<string | null>;
  writeJsonFile(
    provider: SyncDriveProvider,
    fileName: string,
    content: string,
    options?: NetdiskSyncIoOptions
  ): Promise<void>;
  deleteJsonFile?(
    provider: SyncDriveProvider,
    fileName: string,
    options?: NetdiskSyncIoOptions
  ): Promise<void>;
  deleteAllSyncFiles?(
    provider: SyncDriveProvider,
    options?: NetdiskSyncIoOptions
  ): Promise<void>;
}

export interface NetdiskSyncStorageDeps {
  proxyFetchImpl?: typeof transportProxyFetch;
  getCredentials?: () => CloudDriveCredentials;
  saveCredentials?: (patch: Partial<CloudDriveCredentials>) => void;
  ensureQuarkCookie?: (rawCookie: string, forceFlush?: boolean) => Promise<string>;
  ensureUcCookie?: (rawCookie: string, forceFlush?: boolean) => Promise<string>;
  now?: () => number;
}

export function createSyncAbortError(message = '请求已取消'): Error {
  if (typeof DOMException === 'function') {
    return new DOMException(message, 'AbortError');
  }
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

export function isSyncAbortError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  return (err as { name?: string }).name === 'AbortError';
}

export function getSyncDriveLabel(provider: SyncDriveProvider): string {
  return CLOUD_PROVIDER_META[provider]?.brandName || provider;
}

export function isSyncDriveLoggedIn(
  provider: SyncDriveProvider,
  creds: CloudDriveCredentials = getCloudCredentials()
): boolean {
  switch (provider) {
    case 'quark':
      return Boolean(creds.quarkCookie.trim());
    case 'uc':
      return isValidUcCookie(creds.ucCookie);
    case 'ali':
      return Boolean(creds.aliRefreshToken.trim());
    case 'baidu':
      return Boolean(creds.baiduCookie.trim());
    case 'pan123':
      return Boolean(creds.pan123Token.trim());
    default:
      return false;
  }
}

export function getLoggedInSyncDrives(
  creds: CloudDriveCredentials = getCloudCredentials()
): SyncDriveProvider[] {
  return SYNC_DRIVE_PROVIDERS.filter((p) => isSyncDriveLoggedIn(p, creds));
}

export function getSyncDriveNickname(
  provider: SyncDriveProvider,
  creds: CloudDriveCredentials = getCloudCredentials()
): string {
  switch (provider) {
    case 'quark':
      return (creds.quarkNickname || '').trim();
    case 'uc':
      return (creds.ucNickname || '').trim();
    case 'ali':
      return (creds.aliNickname || '').trim();
    case 'baidu':
      return (creds.baiduNickname || '').trim();
    case 'pan123':
      return (creds.pan123Nickname || '').trim();
    default:
      return '';
  }
}

// ---------------------------------------------------------------------------
// Zero-Dependency Pure-TS MD5 & SHA-1 (RFC 1321 & RFC 3174)
// ---------------------------------------------------------------------------

function bytesToHexLower(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  if (typeof btoa === 'function') {
    return btoa(binary);
  }
  return Buffer.from(bytes).toString('base64');
}

function rotl32(val: number, shift: number): number {
  return ((val << shift) | (val >>> (32 - shift))) >>> 0;
}

const MD5_SHIFTS = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];

const MD5_K = Array.from({ length: 64 }, (_, i) =>
  Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) >>> 0
);

export function md5Bytes(input: Uint8Array): Uint8Array {
  const len = input.length;
  const paddedLen = ((len + 8) >> 6) * 64 + 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(input, 0);
  buf[len] = 0x80;

  const bitLenLow = (len * 8) >>> 0;
  const bitLenHigh = Math.floor((len * 8) / 0x100000000) >>> 0;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, bitLenLow, true);
  view.setUint32(paddedLen - 4, bitLenHigh, true);

  let a0 = 0x67452301;
  let b0 = 0xefcdab89;
  let c0 = 0x98badcfe;
  let d0 = 0x10325476;

  const M = new Uint32Array(16);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let j = 0; j < 16; j++) {
      M[j] = view.getUint32(offset + j * 4, true);
    }

    let A = a0;
    let B = b0;
    let C = c0;
    let D = d0;

    for (let i = 0; i < 64; i++) {
      let F: number;
      let g: number;
      if (i < 16) {
        F = (B & C) | (~B & D);
        g = i;
      } else if (i < 32) {
        F = (D & B) | (~D & C);
        g = (5 * i + 1) % 16;
      } else if (i < 48) {
        F = B ^ C ^ D;
        g = (3 * i + 5) % 16;
      } else {
        F = C ^ (B | ~D);
        g = (7 * i) % 16;
      }
      const sum = (A + (F >>> 0) + MD5_K[i] + M[g]) >>> 0;
      A = D;
      D = C;
      C = B;
      B = (B + rotl32(sum, MD5_SHIFTS[i])) >>> 0;
    }

    a0 = (a0 + A) >>> 0;
    b0 = (b0 + B) >>> 0;
    c0 = (c0 + C) >>> 0;
    d0 = (d0 + D) >>> 0;
  }

  const out = new Uint8Array(16);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, a0, true);
  outView.setUint32(4, b0, true);
  outView.setUint32(8, c0, true);
  outView.setUint32(12, d0, true);
  return out;
}

export function md5Hex(input: Uint8Array): string {
  return bytesToHexLower(md5Bytes(input));
}

export function sha1Bytes(input: Uint8Array): Uint8Array {
  const len = input.length;
  const paddedLen = ((len + 8) >> 6) * 64 + 64;
  const buf = new Uint8Array(paddedLen);
  buf.set(input, 0);
  buf[len] = 0x80;

  const bitLenLow = (len * 8) >>> 0;
  const bitLenHigh = Math.floor((len * 8) / 0x100000000) >>> 0;
  const view = new DataView(buf.buffer);
  view.setUint32(paddedLen - 8, bitLenHigh, false);
  view.setUint32(paddedLen - 4, bitLenLow, false);

  let h0 = 0x67452301;
  let h1 = 0xefcdab89;
  let h2 = 0x98badcfe;
  let h3 = 0x10325476;
  let h4 = 0xc3d2e1f0;

  const w = new Uint32Array(80);
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i++) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 80; i++) {
      w[i] = rotl32(w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16], 1);
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;

    for (let i = 0; i < 80; i++) {
      let f: number;
      let k: number;
      if (i < 20) {
        f = (b & c) | (~b & d);
        k = 0x5a827999;
      } else if (i < 40) {
        f = b ^ c ^ d;
        k = 0x6ed9eba1;
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d);
        k = 0x8f1bbcdc;
      } else {
        f = b ^ c ^ d;
        k = 0xca62c1d6;
      }
      const temp = (rotl32(a, 5) + (f >>> 0) + e + k + w[i]) >>> 0;
      e = d;
      d = c;
      c = rotl32(b, 30);
      b = a;
      a = temp;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
  }

  const out = new Uint8Array(20);
  const outView = new DataView(out.buffer);
  outView.setUint32(0, h0, false);
  outView.setUint32(4, h1, false);
  outView.setUint32(8, h2, false);
  outView.setUint32(12, h3, false);
  outView.setUint32(16, h4, false);
  return out;
}

export function sha1Hex(input: Uint8Array): string {
  return bytesToHexLower(sha1Bytes(input));
}

// ---------------------------------------------------------------------------
// Timed Proxy Fetch Helper (10s default timeout + AbortSignal cancellation)
// ---------------------------------------------------------------------------

async function timedProxyFetch(
  proxyFetchFn: typeof transportProxyFetch,
  targetUrl: string,
  opts: ProxyFetchOptions,
  ioOptions?: NetdiskSyncIoOptions
): Promise<Response> {
  const timeoutMs = ioOptions?.timeoutMs ?? NETDISK_SYNC_TIMEOUT_MS;
  const externalSignal = ioOptions?.signal ?? opts.signal;

  if (externalSignal?.aborted) {
    throw createSyncAbortError();
  }

  const controller = new AbortController();
  let timedOut = false;

  return new Promise<Response>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const cleanup = () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    };

    const onExternalAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      controller.abort();
      reject(createSyncAbortError());
    };

    if (externalSignal) {
      externalSignal.addEventListener('abort', onExternalAbort, { once: true });
    }

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        timedOut = true;
        cleanup();
        controller.abort();
        reject(new Error(NETDISK_SYNC_TIMEOUT_ERROR));
      }, timeoutMs);
    }

    Promise.resolve()
      .then(() =>
        proxyFetchFn(targetUrl, {
          ...opts,
          netdisk: true,
          signal: controller.signal,
        })
      )
      .then(
        (res) => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve(res);
        },
        (err) => {
          if (settled) return;
          settled = true;
          cleanup();
          if (timedOut) {
            reject(new Error(NETDISK_SYNC_TIMEOUT_ERROR));
            return;
          }
          if (externalSignal?.aborted || isSyncAbortError(err)) {
            reject(createSyncAbortError());
            return;
          }
          reject(err);
        }
      );
  });
}

function buildMultipartSingleFileBody(
  fieldName: string,
  fileName: string,
  fileBytes: Uint8Array,
  mimeType = 'application/json'
): { body: Uint8Array<ArrayBuffer>; contentType: string } {
  const boundary = `----AuvNetdiskSync${Date.now().toString(36)}${Math.random().toString(16).slice(2, 8)}`;
  const enc = new TextEncoder();
  const header = enc.encode(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="${fieldName}"; filename="${fileName}"\r\n` +
      `Content-Type: ${mimeType}\r\n\r\n`
  );
  const footer = enc.encode(`\r\n--${boundary}--\r\n`);
  const merged = new Uint8Array(header.length + fileBytes.length + footer.length);
  merged.set(header, 0);
  merged.set(fileBytes, header.length);
  merged.set(footer, header.length + fileBytes.length);
  return {
    body: merged,
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

function escapeXmlText(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function formatOssQuotedEtag(rawEtag: string | null | undefined, fallbackMd5Hex: string): string {
  const cleaned = (rawEtag || '').trim().replace(/^W\//i, '').replace(/^"+|"+$/g, '');
  const value = cleaned || fallbackMd5Hex.toUpperCase();
  return `"${value}"`;
}

function unwrapPan123DownloadUrl(rawUrl: string): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    const b64 = parsed.searchParams.get('params');
    if (b64) {
      const normalized = b64.replace(/-/g, '+').replace(/_/g, '/');
      const pad = (4 - (normalized.length % 4)) % 4;
      const decoded =
        typeof atob === 'function'
          ? atob(normalized + '='.repeat(pad))
          : Buffer.from(normalized + '='.repeat(pad), 'base64').toString('utf8');
      if (/^https?:\/\//i.test(decoded.trim())) {
        return decoded.trim();
      }
    }
  } catch {
    // Keep original URL
  }
  return trimmed;
}

// ---------------------------------------------------------------------------
// Quark & UC Shared Parameterized Implementation
// ---------------------------------------------------------------------------

interface QuarkLikeProfile {
  provider: 'quark' | 'uc';
  label: string;
  apiBase: string;
  pr: string;
  origin: string;
  referer: string;
  ua: string;
}

const QUARK_LIKE_PROFILES: Record<'quark' | 'uc', QuarkLikeProfile> = {
  quark: {
    provider: 'quark',
    label: '夸克网盘',
    apiBase: 'https://drive-pc.quark.cn/1/clouddrive/',
    pr: 'ucpro',
    origin: 'https://pan.quark.cn',
    referer: 'https://pan.quark.cn/',
    ua: QUARK_PC_UA,
  },
  uc: {
    provider: 'uc',
    label: 'UC网盘',
    apiBase: 'https://pc-api.uc.cn/1/clouddrive/',
    pr: 'UCBrowser',
    origin: 'https://drive.uc.cn',
    referer: 'https://drive.uc.cn/',
    ua: UC_PC_UA,
  },
};

function isQuarkLikeAuthError(status: number, json: { status?: number; code?: number }): boolean {
  return (
    status === 401 ||
    json.status === 401 ||
    json.code === 401 ||
    json.code === 31001 ||
    json.code === 41001
  );
}

// ---------------------------------------------------------------------------
// Default 5-Drive Netdisk Sync Storage Adapter
// ---------------------------------------------------------------------------

const FOLDER_CACHE_TTL_MS = 5 * 60 * 1000;
const ALI_TOKEN_CACHE_TTL_MS = 25 * 60 * 1000;

interface CachedFolderEntry {
  folderId: string;
  expiresAt: number;
}

interface CachedAliAuth {
  refreshToken: string;
  accessToken: string;
  driveId: string;
  expiresAt: number;
}

const sharedFolderCache = new Map<string, CachedFolderEntry>();
const sharedFolderInFlight = new Map<string, Promise<string | null>>();
const sharedReadmeEnsuredCache = new Map<string, number>();
const sharedReadmeInFlight = new Map<string, Promise<void>>();
let sharedAliAuthCache: CachedAliAuth | null = null;

export function clearNetdiskSyncStorageCaches(): void {
  sharedFolderCache.clear();
  sharedFolderInFlight.clear();
  sharedReadmeEnsuredCache.clear();
  sharedReadmeInFlight.clear();
  sharedAliAuthCache = null;
}

function resolveSyncFileMimeType(fileName: string): string {
  return fileName.toLowerCase().endsWith('.txt')
    ? 'text/plain; charset=utf-8'
    : 'application/json';
}

export function createDefaultNetdiskSyncStorageAdapter(
  deps: NetdiskSyncStorageDeps = {}
): NetdiskSyncFileAdapter {
  const getCreds = deps.getCredentials ?? getCloudCredentials;
  const saveCreds = deps.saveCredentials ?? saveCloudCredentials;
  const ensureQuark = deps.ensureQuarkCookie ?? ensureFreshQuarkSessionCookie;
  const ensureUc = deps.ensureUcCookie ?? ensureFreshUcSessionCookie;
  const nowFn = deps.now ?? (() => Date.now());

  const getProxyFetch = (ioOptions?: NetdiskSyncIoOptions) =>
    ioOptions?.proxyFetchImpl ?? deps.proxyFetchImpl ?? transportProxyFetch;

  // ---- Quark / UC Shared Helpers ----

  const resolveQuarkLikeCookie = async (
    provider: 'quark' | 'uc',
    forceFlush = false
  ): Promise<string> => {
    const creds = getCreds();
    if (provider === 'quark') {
      const raw = creds.quarkCookie.trim();
      if (!raw) throw new Error('[AUTH_REQUIRED:quark] 请先登录夸克网盘');
      return ensureQuark(raw, forceFlush);
    }
    const raw = creds.ucCookie.trim();
    if (!isValidUcCookie(raw)) {
      throw new Error('[AUTH_REQUIRED:uc] 请先登录 UC 网盘');
    }
    return ensureUc(raw, forceFlush);
  };

  const buildQuarkUrl = (profile: QuarkLikeProfile, path: string, extra?: Record<string, string>) => {
    const u = new URL(path, profile.apiBase);
    u.searchParams.set('pr', profile.pr);
    u.searchParams.set('fr', 'pc');
    u.searchParams.set('uc_param_str', '');
    if (extra) {
      for (const [k, v] of Object.entries(extra)) {
        u.searchParams.set(k, v);
      }
    }
    return u.toString();
  };

  const quarkApiJson = async <T extends { status?: number; code?: number; message?: string }>(
    profile: QuarkLikeProfile,
    cookieRef: { value: string },
    path: string,
    opts: {
      method?: 'GET' | 'POST';
      query?: Record<string, string>;
      body?: unknown;
    },
    ioOptions?: NetdiskSyncIoOptions
  ): Promise<T> => {
    const proxyFetchFn = getProxyFetch(ioOptions);
    const url = buildQuarkUrl(profile, path, opts.query);
    const callOnce = async () => {
      const res = await timedProxyFetch(
        proxyFetchFn,
        url,
        {
          method: opts.method || 'GET',
          ua: profile.ua,
          origin: profile.origin,
          referer: profile.referer,
          cookie: cookieRef.value,
          contentType: opts.body !== undefined ? 'application/json' : undefined,
          body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
        },
        ioOptions
      );
      const json = (await res.json().catch(() => ({}))) as T;
      return { res, json };
    };

    let { res, json } = await callOnce();
    if (isQuarkLikeAuthError(res.status, json)) {
      cookieRef.value = await resolveQuarkLikeCookie(profile.provider, true);
      ({ res, json } = await callOnce());
    }
    if (isQuarkLikeAuthError(res.status, json)) {
      throw new Error(`[AUTH_REQUIRED:${profile.provider}] ${profile.label}登录已过期，请重新登录`);
    }
    if (isNetdiskQuotaErrorMessage(json.message || '', json.code, res.status)) {
      throw new Error(
        `[QUOTA_EXCEEDED:${profile.provider}] ${profile.label}空间不足，请清理网盘空间后重试`
      );
    }
    if (!res.ok || (typeof json.code === 'number' && json.code !== 0)) {
      throw new Error(json.message || `${profile.label}接口请求失败 (HTTP ${res.status})`);
    }
    return json;
  };

  interface QuarkListItem {
    fid: string;
    file_name: string;
    dir?: boolean;
    file?: boolean;
    updated_at?: number;
    l_updated_at?: number;
  }

  const listQuarkLikeDir = async (
    profile: QuarkLikeProfile,
    cookieRef: { value: string },
    pdirFid: string,
    ioOptions?: NetdiskSyncIoOptions
  ): Promise<QuarkListItem[]> => {
    const json = await quarkApiJson<{
      status?: number;
      code?: number;
      message?: string;
      data?: { list?: QuarkListItem[] };
    }>(
      profile,
      cookieRef,
      'file/sort',
      {
        method: 'GET',
        query: {
          pdir_fid: pdirFid,
          _page: '1',
          _size: '100',
          _fetch_total: '1',
          _fetch_sub_dirs: '0',
          _sort: 'file_type:asc,updated_at:desc',
        },
      },
      ioOptions
    );
    return json.data?.list || [];
  };

  const ensureQuarkLikeSyncFolder = async (
    profile: QuarkLikeProfile,
    cookieRef: { value: string },
    createIfMissing: boolean,
    ioOptions?: NetdiskSyncIoOptions
  ): Promise<string | null> => {
    const cacheKey = `${profile.provider}::folder`;
    const cached = sharedFolderCache.get(cacheKey);
    if (cached && cached.expiresAt > nowFn()) {
      return cached.folderId;
    }

    const inFlightKey = `${cacheKey}::${createIfMissing ? 'create' : 'find'}`;
    const existing = sharedFolderInFlight.get(inFlightKey);
    if (existing) return existing;

    const task = (async (): Promise<string | null> => {
      const rootItems = await listQuarkLikeDir(profile, cookieRef, '0', ioOptions);
      const hit = rootItems.find(
        (item) =>
          (item.dir === true || (item.file === false && item.dir !== false)) &&
          item.file_name === SYNC_FOLDER_NAME
      );
      if (hit?.fid) {
        sharedFolderCache.set(cacheKey, {
          folderId: hit.fid,
          expiresAt: nowFn() + FOLDER_CACHE_TTL_MS,
        });
        return hit.fid;
      }
      if (!createIfMissing) return null;

      const created = await quarkApiJson<{
        status?: number;
        code?: number;
        message?: string;
        data?: { fid?: string };
      }>(
        profile,
        cookieRef,
        'file',
        {
          method: 'POST',
          body: {
            pdir_fid: '0',
            file_name: SYNC_FOLDER_NAME,
            dir_path: '',
            dir_init_lock: false,
          },
        },
        ioOptions
      );

      let fid = created.data?.fid || '';
      if (!fid) {
        const retryItems = await listQuarkLikeDir(profile, cookieRef, '0', ioOptions);
        const found = retryItems.find(
          (item) =>
            (item.dir === true || (item.file === false && item.dir !== false)) &&
            item.file_name === SYNC_FOLDER_NAME
        );
        fid = found?.fid || '';
      }
      if (!fid) {
        throw new Error(`${profile.label}创建同步目录失败`);
      }
      sharedFolderCache.set(cacheKey, {
        folderId: fid,
        expiresAt: nowFn() + FOLDER_CACHE_TTL_MS,
      });
      return fid;
    })();

    sharedFolderInFlight.set(inFlightKey, task);
    try {
      return await task;
    } finally {
      sharedFolderInFlight.delete(inFlightKey);
    }
  };

  const readQuarkLikeJsonFile = async (
    provider: 'quark' | 'uc',
    fileName: string,
    ioOptions?: NetdiskSyncIoOptions
  ): Promise<string | null> => {
    const profile = QUARK_LIKE_PROFILES[provider];
    const cookieRef = { value: await resolveQuarkLikeCookie(provider) };
    const folderFid = await ensureQuarkLikeSyncFolder(profile, cookieRef, false, ioOptions);
    if (!folderFid) return null;

    const files = await listQuarkLikeDir(profile, cookieRef, folderFid, ioOptions);
    const matching = files
      .filter((item) => item.file_name === fileName && item.dir !== true)
      .sort(
        (a, b) =>
          Number(b.l_updated_at || b.updated_at || 0) -
          Number(a.l_updated_at || a.updated_at || 0)
      );
    const target = matching[0];
    if (!target?.fid) return null;

    const dlJson = await quarkApiJson<{
      status?: number;
      code?: number;
      message?: string;
      data?: Array<{ download_url?: string }>;
    }>(
      profile,
      cookieRef,
      'file/download',
      {
        method: 'POST',
        body: { fids: [target.fid] },
      },
      ioOptions
    );

    const downloadUrl = dlJson.data?.[0]?.download_url;
    if (!downloadUrl) {
      throw new Error(`${profile.label}获取同步文件下载链接失败`);
    }

    const proxyFetchFn = getProxyFetch(ioOptions);
    const fileRes = await timedProxyFetch(
      proxyFetchFn,
      downloadUrl,
      {
        method: 'GET',
        ua: profile.ua,
        origin: profile.origin,
        referer: profile.referer,
        cookie: cookieRef.value,
      },
      ioOptions
    );
    if (fileRes.status === 404) return null;
    if (!fileRes.ok) {
      throw new Error(`${profile.label}下载同步文件失败 (HTTP ${fileRes.status})`);
    }
    return await fileRes.text();
  };

  const writeQuarkLikeJsonFile = async (
    provider: 'quark' | 'uc',
    fileName: string,
    content: string,
    ioOptions?: NetdiskSyncIoOptions,
    preListedItems?: QuarkListItem[]
  ): Promise<{ existingItems: QuarkListItem[] }> => {
    const profile = QUARK_LIKE_PROFILES[provider];
    const proxyFetchFn = getProxyFetch(ioOptions);
    const cookieRef = { value: await resolveQuarkLikeCookie(provider) };
    const folderFid = await ensureQuarkLikeSyncFolder(profile, cookieRef, true, ioOptions);
    if (!folderFid) {
      throw new Error(`${profile.label}同步目录不可用`);
    }

    const existingItems =
      preListedItems ?? (await listQuarkLikeDir(profile, cookieRef, folderFid, ioOptions));
    const oldFids = existingItems
      .filter((item) => item.file_name === fileName && item.dir !== true)
      .map((item) => item.fid);

    const bytes = new TextEncoder().encode(content);
    const fileMd5Hex = md5Hex(bytes);
    const fileSha1Hex = sha1Hex(bytes);
    const nowMs = nowFn();
    const mimeType = resolveSyncFileMimeType(fileName);

    const preJson = await quarkApiJson<{
      status?: number;
      code?: number;
      message?: string;
      data?: {
        task_id?: string;
        finish?: boolean;
        upload_id?: string;
        obj_key?: string;
        upload_url?: string;
        bucket?: string;
        callback?: Record<string, unknown>;
        auth_info?: string;
        fid?: string;
        file_name?: string;
      };
    }>(
      profile,
      cookieRef,
      'file/upload/pre',
      {
        method: 'POST',
        body: {
          ccp_hash_update: true,
          dir_name: '',
          file_name: fileName,
          format_type: mimeType,
          l_created_at: nowMs,
          l_updated_at: nowMs,
          pdir_fid: folderFid,
          size: bytes.byteLength,
        },
      },
      ioOptions
    );

    const pre = preJson.data;
    if (!pre?.task_id) {
      throw new Error(preJson.message || `${profile.label}初始化上传任务失败`);
    }

    let finished = Boolean(pre.finish);
    let newFid = pre.fid || '';
    let finalRemoteName = pre.file_name || fileName;

    if (!finished) {
      const hashJson = await quarkApiJson<{
        status?: number;
        code?: number;
        message?: string;
        data?: { finish?: boolean; fid?: string; file_name?: string };
      }>(
        profile,
        cookieRef,
        'file/update/hash',
        {
          method: 'POST',
          body: {
            md5: fileMd5Hex,
            sha1: fileSha1Hex,
            task_id: pre.task_id,
          },
        },
        ioOptions
      );

      if (hashJson.data?.finish) {
        finished = true;
        newFid = hashJson.data.fid || newFid;
        finalRemoteName = hashJson.data.file_name || finalRemoteName;
      }
    }

    if (!finished) {
      if (!pre.upload_id || !pre.obj_key || !pre.bucket || !pre.upload_url || !pre.auth_info) {
        throw new Error(`${profile.label}上传参数不完整`);
      }

      const rawHost = pre.upload_url.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
      const ossBaseUrl = rawHost.startsWith(`${pre.bucket}.`)
        ? `https://${rawHost}/${pre.obj_key}`
        : `https://${pre.bucket}.${rawHost}/${pre.obj_key}`;

      // Step 1: Sign & PUT part 1 to OSS
      const putDate = new Date(nowFn()).toUTCString();
      const putAuthMeta =
        `PUT\n\n${mimeType}\n${putDate}\n` +
        `x-oss-date:${putDate}\n` +
        `x-oss-user-agent:${OSS_SDK_UA}\n` +
        `/${pre.bucket}/${pre.obj_key}?partNumber=1&uploadId=${pre.upload_id}`;

      const putAuthJson = await quarkApiJson<{
        status?: number;
        code?: number;
        message?: string;
        data?: { auth_key?: string };
      }>(
        profile,
        cookieRef,
        'file/upload/auth',
        {
          method: 'POST',
          body: {
            auth_info: pre.auth_info,
            auth_meta: putAuthMeta,
            task_id: pre.task_id,
          },
        },
        ioOptions
      );

      const putAuthKey = putAuthJson.data?.auth_key;
      if (!putAuthKey) {
        throw new Error(`${profile.label}获取分片上传授权失败`);
      }

      const partPutUrl = `${ossBaseUrl}?partNumber=1&uploadId=${encodeURIComponent(pre.upload_id)}`;
      const putRes = await timedProxyFetch(
        proxyFetchFn,
        partPutUrl,
        {
          method: 'PUT',
          ua: profile.ua,
          contentType: mimeType,
          extraHeaders: {
            Authorization: putAuthKey,
            'x-oss-date': putDate,
            'x-oss-user-agent': OSS_SDK_UA,
          },
          body: bytes,
        },
        ioOptions
      );
      if (!putRes.ok) {
        throw new Error(`${profile.label}上传同步数据分片失败 (HTTP ${putRes.status})`);
      }

      const etagQuoted = formatOssQuotedEtag(putRes.headers.get('etag'), fileMd5Hex);

      // Step 2: Sign & POST CompleteMultipartUpload XML to OSS
      const xmlBody =
        `<?xml version="1.0" encoding="UTF-8"?>` +
        `<CompleteMultipartUpload><Part><PartNumber>1</PartNumber>` +
        `<ETag>${escapeXmlText(etagQuoted)}</ETag></Part></CompleteMultipartUpload>`;
      const xmlBytes = new TextEncoder().encode(xmlBody);
      const xmlMd5Base64 = bytesToBase64(md5Bytes(xmlBytes));
      const callbackBase64 = pre.callback
        ? bytesToBase64(new TextEncoder().encode(JSON.stringify(pre.callback)))
        : '';

      const commitDate = new Date(nowFn()).toUTCString();
      const canonicalOssHeaders =
        (callbackBase64 ? `x-oss-callback:${callbackBase64}\n` : '') +
        `x-oss-date:${commitDate}\n` +
        `x-oss-user-agent:${OSS_SDK_UA}\n`;
      const commitAuthMeta =
        `POST\n${xmlMd5Base64}\napplication/xml\n${commitDate}\n` +
        `${canonicalOssHeaders}/${pre.bucket}/${pre.obj_key}?uploadId=${pre.upload_id}`;

      const commitAuthJson = await quarkApiJson<{
        status?: number;
        code?: number;
        message?: string;
        data?: { auth_key?: string };
      }>(
        profile,
        cookieRef,
        'file/upload/auth',
        {
          method: 'POST',
          body: {
            auth_info: pre.auth_info,
            auth_meta: commitAuthMeta,
            task_id: pre.task_id,
          },
        },
        ioOptions
      );

      const commitAuthKey = commitAuthJson.data?.auth_key;
      if (!commitAuthKey) {
        throw new Error(`${profile.label}获取完成上传授权失败`);
      }

      const completeHeaders: Record<string, string> = {
        Authorization: commitAuthKey,
        'Content-MD5': xmlMd5Base64,
        'x-oss-date': commitDate,
        'x-oss-user-agent': OSS_SDK_UA,
      };
      if (callbackBase64) {
        completeHeaders['x-oss-callback'] = callbackBase64;
      }

      const completeUrl = `${ossBaseUrl}?uploadId=${encodeURIComponent(pre.upload_id)}`;
      const completeRes = await timedProxyFetch(
        proxyFetchFn,
        completeUrl,
        {
          method: 'POST',
          ua: profile.ua,
          contentType: 'application/xml',
          extraHeaders: completeHeaders,
          body: xmlBody,
        },
        ioOptions
      );
      if (!completeRes.ok) {
        throw new Error(`${profile.label}合并上传分片失败 (HTTP ${completeRes.status})`);
      }

      // Step 3: Notify Quark/UC cloud drive finish
      const finishJson = await quarkApiJson<{
        status?: number;
        code?: number;
        message?: string;
        data?: { fid?: string; file_name?: string };
      }>(
        profile,
        cookieRef,
        'file/upload/finish',
        {
          method: 'POST',
          body: {
            obj_key: pre.obj_key,
            task_id: pre.task_id,
          },
        },
        ioOptions
      );
      newFid = finishJson.data?.fid || newFid;
      finalRemoteName = finishJson.data?.file_name || finalRemoteName;
    }

    // Step 4: Clean up previous same-name fids AFTER upload succeeded to avoid data loss.
    // If Quark didn't auto-rename our new file, delete superseded fids asynchronously so
    // pairing-code / state writes don't block on extra cleanup RTTs.
    const fidsToDelete = oldFids.filter((fid) => fid && fid !== newFid);
    const needsRename = Boolean(newFid && finalRemoteName && finalRemoteName !== fileName);
    if (fidsToDelete.length > 0) {
      const deleteTask = quarkApiJson(
        profile,
        cookieRef,
        'file/delete',
        {
          method: 'POST',
          body: {
            action_type: 2,
            filelist: fidsToDelete,
            exclude_fids: [],
          },
        },
        ioOptions
      ).catch(() => {});
      if (needsRename) {
        await deleteTask;
      } else {
        void deleteTask;
      }
    }

    if (needsRename) {
      await quarkApiJson(
        profile,
        cookieRef,
        'file/rename',
        {
          method: 'POST',
          body: {
            fid: newFid,
            file_name: fileName,
          },
        },
        ioOptions
      ).catch(() => {});
    }

    return { existingItems };
  };

  // ---- Aliyun Drive Helpers ----

  const resolveAliAuth = async (
    forceRefresh = false,
    ioOptions?: NetdiskSyncIoOptions
  ): Promise<{ accessToken: string; driveId: string }> => {
    const refreshToken = getCreds().aliRefreshToken.trim();
    if (!refreshToken) {
      throw new Error('[AUTH_REQUIRED:ali] 请先登录阿里云盘');
    }

    if (
      !forceRefresh &&
      sharedAliAuthCache &&
      sharedAliAuthCache.refreshToken === refreshToken &&
      sharedAliAuthCache.expiresAt > nowFn()
    ) {
      return {
        accessToken: sharedAliAuthCache.accessToken,
        driveId: sharedAliAuthCache.driveId,
      };
    }

    const proxyFetchFn = getProxyFetch(ioOptions);
    const authRes = await timedProxyFetch(
      proxyFetchFn,
      'https://auth.aliyundrive.com/v2/account/token',
      {
        method: 'POST',
        ua: BROWSER_UA,
        contentType: 'application/json',
        body: JSON.stringify({
          grant_type: 'refresh_token',
          refresh_token: refreshToken,
        }),
      },
      ioOptions
    );
    const authJson = (await authRes.json().catch(() => ({}))) as {
      access_token?: string;
      refresh_token?: string;
      default_drive_id?: string;
      resource_drive_id?: string;
      message?: string;
    };

    if (!authRes.ok || !authJson.access_token) {
      sharedAliAuthCache = null;
      throw new Error('[AUTH_REQUIRED:ali] 阿里云盘登录已过期，请重新登录');
    }

    const driveId = authJson.default_drive_id || authJson.resource_drive_id || '';
    if (!driveId) {
      throw new Error('阿里云盘未返回默认网盘空间');
    }

    const nextRefresh = authJson.refresh_token || refreshToken;
    if (nextRefresh !== refreshToken) {
      saveCreds({ aliRefreshToken: nextRefresh });
    }

    sharedAliAuthCache = {
      refreshToken: nextRefresh,
      accessToken: authJson.access_token,
      driveId,
      expiresAt: nowFn() + ALI_TOKEN_CACHE_TTL_MS,
    };

    return { accessToken: authJson.access_token, driveId };
  };

  const aliApiJson = async <T extends { code?: string; message?: string }>(
    url: string,
    buildBody: (driveId: string) => Record<string, unknown>,
    ioOptions?: NetdiskSyncIoOptions
  ): Promise<{ json: T; driveId: string }> => {
    const proxyFetchFn = getProxyFetch(ioOptions);
    let auth = await resolveAliAuth(false, ioOptions);

    const callOnce = async (curAuth: { accessToken: string; driveId: string }) => {
      const res = await timedProxyFetch(
        proxyFetchFn,
        url,
        {
          method: 'POST',
          ua: BROWSER_UA,
          origin: 'https://www.alipan.com',
          referer: 'https://www.alipan.com/',
          contentType: 'application/json',
          extraHeaders: { Authorization: `Bearer ${curAuth.accessToken}` },
          body: JSON.stringify(buildBody(curAuth.driveId)),
        },
        ioOptions
      );
      const json = (await res.json().catch(() => ({}))) as T;
      return { res, json };
    };

    let { res, json } = await callOnce(auth);
    if (res.status === 401 || json.code === 'AccessTokenInvalid' || json.code === 'AccessTokenExpired') {
      auth = await resolveAliAuth(true, ioOptions);
      ({ res, json } = await callOnce(auth));
    }
    if (res.status === 401) {
      throw new Error('[AUTH_REQUIRED:ali] 阿里云盘登录已过期，请重新登录');
    }
    if (isNetdiskQuotaErrorMessage(json.message || '', json.code, res.status)) {
      throw new Error('[QUOTA_EXCEEDED:ali] 阿里云盘空间不足，请清理网盘空间后重试');
    }
    if (!res.ok) {
      throw new Error(json.message || json.code || `阿里云盘接口请求失败 (HTTP ${res.status})`);
    }
    return { json, driveId: auth.driveId };
  };

  interface AliFileEntry {
    file_id: string;
    name: string;
    type: string;
  }

  const ensureAliSyncFolder = async (
    createIfMissing: boolean,
    ioOptions?: NetdiskSyncIoOptions
  ): Promise<string | null> => {
    const cacheKey = 'ali::folder';
    const cached = sharedFolderCache.get(cacheKey);
    if (cached && cached.expiresAt > nowFn()) {
      return cached.folderId;
    }

    const inFlightKey = `${cacheKey}::${createIfMissing ? 'create' : 'find'}`;
    const existing = sharedFolderInFlight.get(inFlightKey);
    if (existing) return existing;

    const task = (async (): Promise<string | null> => {
      const { json: listJson } = await aliApiJson<{ items?: AliFileEntry[]; code?: string; message?: string }>(
        'https://api.alipan.com/adrive/v2/file/list',
        (driveId) => ({
          drive_id: driveId,
          parent_file_id: 'root',
          limit: 100,
          order_by: 'updated_at',
          order_direction: 'DESC',
        }),
        ioOptions
      );

      const hit = (listJson.items || []).find(
        (item) => item.type === 'folder' && item.name === SYNC_FOLDER_NAME
      );
      if (hit?.file_id) {
        sharedFolderCache.set(cacheKey, {
          folderId: hit.file_id,
          expiresAt: nowFn() + FOLDER_CACHE_TTL_MS,
        });
        return hit.file_id;
      }
      if (!createIfMissing) return null;

      const { json: createJson } = await aliApiJson<{
        file_id?: string;
        code?: string;
        message?: string;
      }>(
        'https://api.alipan.com/adrive/v2/file/createWithFolders',
        (driveId) => ({
          drive_id: driveId,
          parent_file_id: 'root',
          name: SYNC_FOLDER_NAME,
          type: 'folder',
          check_name_mode: 'refuse',
        }),
        ioOptions
      );

      if (!createJson.file_id) {
        throw new Error('阿里云盘创建同步目录失败');
      }
      sharedFolderCache.set(cacheKey, {
        folderId: createJson.file_id,
        expiresAt: nowFn() + FOLDER_CACHE_TTL_MS,
      });
      return createJson.file_id;
    })();

    sharedFolderInFlight.set(inFlightKey, task);
    try {
      return await task;
    } finally {
      sharedFolderInFlight.delete(inFlightKey);
    }
  };

  const readAliJsonFile = async (
    fileName: string,
    ioOptions?: NetdiskSyncIoOptions
  ): Promise<string | null> => {
    const folderId = await ensureAliSyncFolder(false, ioOptions);
    if (!folderId) return null;

    const { json: listJson } = await aliApiJson<{ items?: AliFileEntry[]; code?: string; message?: string }>(
      'https://api.alipan.com/adrive/v2/file/list',
      (driveId) => ({
        drive_id: driveId,
        parent_file_id: folderId,
        limit: 100,
        order_by: 'updated_at',
        order_direction: 'DESC',
      }),
      ioOptions
    );
    const target = (listJson.items || []).find(
      (item) => item.type === 'file' && item.name === fileName
    );
    if (!target?.file_id) return null;

    const { json: dlJson } = await aliApiJson<{ url?: string; code?: string; message?: string }>(
      'https://api.alipan.com/v2/file/get_download_url',
      (driveId) => ({
        drive_id: driveId,
        file_id: target.file_id,
      }),
      ioOptions
    );
    if (!dlJson.url) {
      throw new Error('阿里云盘获取同步文件下载链接失败');
    }

    const proxyFetchFn = getProxyFetch(ioOptions);
    const fileRes = await timedProxyFetch(
      proxyFetchFn,
      dlJson.url,
      {
        method: 'GET',
        ua: BROWSER_UA,
        referer: 'https://www.alipan.com/',
      },
      ioOptions
    );
    if (fileRes.status === 404) return null;
    if (!fileRes.ok) {
      throw new Error(`阿里云盘下载同步文件失败 (HTTP ${fileRes.status})`);
    }
    return await fileRes.text();
  };

  const writeAliJsonFile = async (
    fileName: string,
    content: string,
    ioOptions?: NetdiskSyncIoOptions
  ): Promise<void> => {
    const folderId = await ensureAliSyncFolder(true, ioOptions);
    if (!folderId) throw new Error('阿里云盘同步目录不可用');

    const bytes = new TextEncoder().encode(content);
    const sha1Upper = sha1Hex(bytes).toUpperCase();

    const { json: createJson } = await aliApiJson<{
      file_id?: string;
      upload_id?: string;
      rapid_upload?: boolean;
      part_info_list?: Array<{ part_number?: number; upload_url?: string }>;
      code?: string;
      message?: string;
    }>(
      'https://api.alipan.com/adrive/v2/file/createWithFolders',
      (driveId) => ({
        drive_id: driveId,
        parent_file_id: folderId,
        name: fileName,
        type: 'file',
        check_name_mode: 'overwrite',
        size: bytes.byteLength,
        content_hash: sha1Upper,
        content_hash_name: 'sha1',
        part_info_list: [{ part_number: 1 }],
      }),
      ioOptions
    );

    if (createJson.rapid_upload) {
      return;
    }

    const uploadUrl = createJson.part_info_list?.[0]?.upload_url;
    if (!createJson.file_id || !createJson.upload_id || !uploadUrl) {
      throw new Error(createJson.message || '阿里云盘初始化上传地址失败');
    }

    const proxyFetchFn = getProxyFetch(ioOptions);
    const putRes = await timedProxyFetch(
      proxyFetchFn,
      uploadUrl,
      {
        method: 'PUT',
        ua: BROWSER_UA,
        contentType: 'application/octet-stream',
        body: bytes,
      },
      ioOptions
    );
    if (!putRes.ok) {
      throw new Error(`阿里云盘上传同步文件失败 (HTTP ${putRes.status})`);
    }

    await aliApiJson(
      'https://api.alipan.com/v2/file/complete',
      (driveId) => ({
        drive_id: driveId,
        file_id: createJson.file_id!,
        upload_id: createJson.upload_id!,
      }),
      ioOptions
    );
  };

  // ---- Baidu Netdisk Helpers ----

  const resolveBaiduCookie = (): string => {
    const cookie = getCreds().baiduCookie.trim();
    if (!cookie) {
      throw new Error('[AUTH_REQUIRED:baidu] 请先登录百度网盘');
    }
    return cookie;
  };

  const ensureBaiduSyncFolder = async (
    cookie: string,
    ioOptions?: NetdiskSyncIoOptions
  ): Promise<void> => {
    const cacheKey = 'baidu::folder';
    const cached = sharedFolderCache.get(cacheKey);
    if (cached && cached.expiresAt > nowFn()) return;

    const proxyFetchFn = getProxyFetch(ioOptions);
    const form = new URLSearchParams();
    form.set('path', SYNC_FOLDER_PATH);
    form.set('isdir', '1');
    form.set('block_list', '[]');

    const res = await timedProxyFetch(
      proxyFetchFn,
      'https://pan.baidu.com/api/create?a=commit&channel=chunlei&web=1&app_id=250528&clienttype=0',
      {
        method: 'POST',
        ua: BROWSER_UA,
        origin: 'https://pan.baidu.com',
        referer: 'https://pan.baidu.com/disk/main',
        cookie,
        contentType: 'application/x-www-form-urlencoded',
        body: form.toString(),
      },
      ioOptions
    );
    const json = (await res.json().catch(() => ({}))) as { errno?: number; errmsg?: string };
    if (res.status === 401 || json.errno === -6) {
      throw new Error('[AUTH_REQUIRED:baidu] 百度网盘登录已过期，请重新登录');
    }
    if (isNetdiskQuotaErrorMessage(json.errmsg || '', json.errno, res.status)) {
      throw new Error('[QUOTA_EXCEEDED:baidu] 百度网盘空间不足，请清理网盘空间后重试');
    }
    sharedFolderCache.set(cacheKey, {
      folderId: SYNC_FOLDER_PATH,
      expiresAt: nowFn() + FOLDER_CACHE_TTL_MS,
    });
  };

  const readBaiduJsonFile = async (
    fileName: string,
    ioOptions?: NetdiskSyncIoOptions
  ): Promise<string | null> => {
    const cookie = resolveBaiduCookie();
    const proxyFetchFn = getProxyFetch(ioOptions);
    const remotePath = `${SYNC_FOLDER_PATH}/${fileName}`;
    const directUrl =
      `https://d.pcs.baidu.com/rest/2.0/pcs/file?method=download&app_id=250528&path=${encodeURIComponent(remotePath)}`;

    const directRes = await timedProxyFetch(
      proxyFetchFn,
      directUrl,
      {
        method: 'GET',
        ua: BAIDU_PCS_UA,
        referer: 'https://pan.baidu.com/disk/main',
        cookie,
      },
      ioOptions
    );

    if (directRes.status === 404) {
      return null;
    }
    if (directRes.status === 401) {
      throw new Error('[AUTH_REQUIRED:baidu] 百度网盘登录已过期，请重新登录');
    }
    if (directRes.ok) {
      const text = await directRes.text();
      try {
        const parsed = JSON.parse(text) as { error_code?: number; errno?: number };
        if (parsed.error_code === 31066) return null;
        if (parsed.error_code === 31023 || parsed.errno === -6) {
          throw new Error('[AUTH_REQUIRED:baidu] 百度网盘登录已过期，请重新登录');
        }
        if (parsed.error_code === undefined) {
          return text;
        }
      } catch (err) {
        if (err instanceof Error && err.message.includes('AUTH_REQUIRED')) {
          throw err;
        }
        return text;
      }
    }

    // Fallback via api/list -> api/filemetas dlink
    const listUrl =
      `https://pan.baidu.com/api/list?dir=${encodeURIComponent(SYNC_FOLDER_PATH)}&web=1&channel=chunlei&app_id=250528&clienttype=0&num=100&page=1`;
    const listRes = await timedProxyFetch(
      proxyFetchFn,
      listUrl,
      {
        method: 'GET',
        ua: BROWSER_UA,
        origin: 'https://pan.baidu.com',
        referer: 'https://pan.baidu.com/disk/main',
        cookie,
      },
      ioOptions
    );
    const listJson = (await listRes.json().catch(() => ({}))) as {
      errno?: number;
      list?: Array<{ fs_id: number | string; server_filename: string; isdir?: number }>;
    };
    if (listRes.status === 401 || listJson.errno === -6) {
      throw new Error('[AUTH_REQUIRED:baidu] 百度网盘登录已过期，请重新登录');
    }
    if (listJson.errno === -9) {
      return null;
    }

    const hit = (listJson.list || []).find(
      (item) => Number(item.isdir || 0) === 0 && item.server_filename === fileName
    );
    if (!hit) return null;

    const metasUrl =
      `https://pan.baidu.com/api/filemetas?dlink=1&fsids=${encodeURIComponent(JSON.stringify([hit.fs_id]))}&web=1&channel=chunlei&app_id=250528&clienttype=0`;
    const metasRes = await timedProxyFetch(
      proxyFetchFn,
      metasUrl,
      {
        method: 'GET',
        ua: BROWSER_UA,
        origin: 'https://pan.baidu.com',
        referer: 'https://pan.baidu.com/disk/main',
        cookie,
      },
      ioOptions
    );
    const metasJson = (await metasRes.json().catch(() => ({}))) as {
      errno?: number;
      info?: Array<{ dlink?: string }>;
    };
    const dlink = metasJson.info?.[0]?.dlink;
    if (!dlink) {
      throw new Error('百度网盘获取同步文件下载链接失败');
    }

    const dlRes = await timedProxyFetch(
      proxyFetchFn,
      dlink,
      {
        method: 'GET',
        ua: BAIDU_PCS_UA,
        referer: 'https://pan.baidu.com/disk/main',
        cookie,
      },
      ioOptions
    );
    if (!dlRes.ok) {
      throw new Error(`百度网盘下载同步文件失败 (HTTP ${dlRes.status})`);
    }
    return await dlRes.text();
  };

  const writeBaiduJsonFile = async (
    fileName: string,
    content: string,
    ioOptions?: NetdiskSyncIoOptions
  ): Promise<void> => {
    const cookie = resolveBaiduCookie();
    const proxyFetchFn = getProxyFetch(ioOptions);
    await ensureBaiduSyncFolder(cookie, ioOptions);

    const bytes = new TextEncoder().encode(content);
    const remotePath = `${SYNC_FOLDER_PATH}/${fileName}`;
    const multipart = buildMultipartSingleFileBody(
      'file',
      fileName,
      bytes,
      resolveSyncFileMimeType(fileName)
    );

    const uploadUrl =
      `https://c.pcs.baidu.com/rest/2.0/pcs/file?method=upload&app_id=250528&path=${encodeURIComponent(remotePath)}&ondup=overwrite`;
    const directRes = await timedProxyFetch(
      proxyFetchFn,
      uploadUrl,
      {
        method: 'POST',
        ua: BAIDU_PCS_UA,
        origin: 'https://pan.baidu.com',
        referer: 'https://pan.baidu.com/disk/main',
        cookie,
        contentType: multipart.contentType,
        body: multipart.body,
      },
      ioOptions
    );

    if (directRes.status === 401) {
      throw new Error('[AUTH_REQUIRED:baidu] 百度网盘登录已过期，请重新登录');
    }
    const directJson = (await directRes.json().catch(() => ({}))) as {
      error_code?: number;
      error_msg?: string;
      errno?: number;
      errmsg?: string;
    };
    if (directJson.error_code === 31023 || directJson.errno === -6) {
      throw new Error('[AUTH_REQUIRED:baidu] 百度网盘登录已过期，请重新登录');
    }
    if (
      isNetdiskQuotaErrorMessage(
        directJson.error_msg || directJson.errmsg || '',
        directJson.error_code ?? directJson.errno,
        directRes.status
      )
    ) {
      throw new Error('[QUOTA_EXCEEDED:baidu] 百度网盘空间不足，请清理网盘空间后重试');
    }
    if (directRes.ok && !directJson.error_code && (!directJson.errno || directJson.errno === 0)) {
      return;
    }

    // Fallback: precreate -> superfile2 -> create
    const blockListStr = JSON.stringify([md5Hex(bytes)]);
    const preForm = new URLSearchParams();
    preForm.set('path', remotePath);
    preForm.set('size', String(bytes.byteLength));
    preForm.set('isdir', '0');
    preForm.set('autoinit', '1');
    preForm.set('rtype', '3');
    preForm.set('block_list', blockListStr);

    const preRes = await timedProxyFetch(
      proxyFetchFn,
      'https://pan.baidu.com/api/precreate?channel=chunlei&web=1&app_id=250528&clienttype=0',
      {
        method: 'POST',
        ua: BROWSER_UA,
        origin: 'https://pan.baidu.com',
        referer: 'https://pan.baidu.com/disk/main',
        cookie,
        contentType: 'application/x-www-form-urlencoded',
        body: preForm.toString(),
      },
      ioOptions
    );
    const preJson = (await preRes.json().catch(() => ({}))) as {
      errno?: number;
      errmsg?: string;
      uploadid?: string;
    };
    if (preJson.errno === -6) {
      throw new Error('[AUTH_REQUIRED:baidu] 百度网盘登录已过期，请重新登录');
    }
    if (isNetdiskQuotaErrorMessage(preJson.errmsg || '', preJson.errno, preRes.status)) {
      throw new Error('[QUOTA_EXCEEDED:baidu] 百度网盘空间不足，请清理网盘空间后重试');
    }
    if (!preRes.ok || !preJson.uploadid) {
      throw new Error(`百度网盘预创建同步文件失败 (errno=${preJson.errno ?? preRes.status})`);
    }

    const superUrl =
      `https://c.pcs.baidu.com/rest/2.0/pcs/superfile2?method=upload&app_id=250528&type=tmpfile&path=${encodeURIComponent(remotePath)}&uploadid=${encodeURIComponent(preJson.uploadid)}&partseq=0`;
    const superRes = await timedProxyFetch(
      proxyFetchFn,
      superUrl,
      {
        method: 'POST',
        ua: BAIDU_PCS_UA,
        origin: 'https://pan.baidu.com',
        referer: 'https://pan.baidu.com/disk/main',
        cookie,
        contentType: multipart.contentType,
        body: multipart.body,
      },
      ioOptions
    );
    if (!superRes.ok) {
      const superText = await superRes.text().catch(() => '');
      if (isNetdiskQuotaErrorMessage(superText, undefined, superRes.status)) {
        throw new Error('[QUOTA_EXCEEDED:baidu] 百度网盘空间不足，请清理网盘空间后重试');
      }
      throw new Error(`百度网盘分片上传同步文件失败 (HTTP ${superRes.status})`);
    }

    const createForm = new URLSearchParams();
    createForm.set('path', remotePath);
    createForm.set('size', String(bytes.byteLength));
    createForm.set('isdir', '0');
    createForm.set('rtype', '3');
    createForm.set('uploadid', preJson.uploadid);
    createForm.set('block_list', blockListStr);

    const commitRes = await timedProxyFetch(
      proxyFetchFn,
      'https://pan.baidu.com/api/create?a=commit&channel=chunlei&web=1&app_id=250528&clienttype=0',
      {
        method: 'POST',
        ua: BROWSER_UA,
        origin: 'https://pan.baidu.com',
        referer: 'https://pan.baidu.com/disk/main',
        cookie,
        contentType: 'application/x-www-form-urlencoded',
        body: createForm.toString(),
      },
      ioOptions
    );
    const commitJson = (await commitRes.json().catch(() => ({}))) as {
      errno?: number;
      errmsg?: string;
    };
    if (isNetdiskQuotaErrorMessage(commitJson.errmsg || '', commitJson.errno, commitRes.status)) {
      throw new Error('[QUOTA_EXCEEDED:baidu] 百度网盘空间不足，请清理网盘空间后重试');
    }
    if (!commitRes.ok || (commitJson.errno && commitJson.errno !== 0)) {
      throw new Error(`百度网盘提交同步文件失败 (errno=${commitJson.errno ?? commitRes.status})`);
    }
  };

  // ---- 123 Cloud Drive Helpers ----

  const resolvePan123Token = (): string => {
    const token = getCreds().pan123Token.trim();
    if (!token) {
      throw new Error('[AUTH_REQUIRED:pan123] 请先登录 123 云盘');
    }
    return token;
  };

  const pan123ApiJson = async <T extends { code?: number; message?: string }>(
    url: string,
    opts: { method?: 'GET' | 'POST'; body?: unknown },
    ioOptions?: NetdiskSyncIoOptions
  ): Promise<T> => {
    const token = resolvePan123Token();
    const proxyFetchFn = getProxyFetch(ioOptions);
    const res = await timedProxyFetch(
      proxyFetchFn,
      url,
      {
        method: opts.method || 'GET',
        ua: BROWSER_UA,
        origin: 'https://www.123pan.com',
        referer: 'https://www.123pan.com/',
        contentType: opts.body !== undefined ? 'application/json' : undefined,
        extraHeaders: {
          Authorization: `Bearer ${token}`,
          platform: 'web',
          'App-Version': '3',
        },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      },
      ioOptions
    );
    const json = (await res.json().catch(() => ({}))) as T;
    if (res.status === 401 || json.code === 401) {
      throw new Error('[AUTH_REQUIRED:pan123] 123 云盘登录已过期，请重新登录');
    }
    if (isNetdiskQuotaErrorMessage(json.message || '', json.code, res.status)) {
      throw new Error('[QUOTA_EXCEEDED:pan123] 123 云盘空间不足，请清理网盘空间后重试');
    }
    if (!res.ok || (typeof json.code === 'number' && json.code !== 0)) {
      throw new Error(json.message || `123 云盘接口请求失败 (HTTP ${res.status})`);
    }
    return json;
  };

  interface Pan123FileItem {
    FileId: number;
    FileName: string;
    Type: number; // 1 = folder, 0 = file
    Size?: number;
    Etag?: string;
    S3KeyFlag?: string;
  }

  const listPan123Dir = async (
    parentFileId: number,
    ioOptions?: NetdiskSyncIoOptions
  ): Promise<Pan123FileItem[]> => {
    const listUrl =
      `https://www.123pan.com/b/api/file/list/new?driveId=0&limit=100&next=0&orderBy=file_id&orderDirection=desc&parentFileId=${parentFileId}&trashed=false&SearchData=&Page=1&OnlyLookAbnormalFile=0`;
    const json = await pan123ApiJson<{
      code?: number;
      message?: string;
      data?: { InfoList?: Pan123FileItem[] };
    }>(listUrl, { method: 'GET' }, ioOptions);
    return json.data?.InfoList || [];
  };

  const ensurePan123SyncFolder = async (
    createIfMissing: boolean,
    ioOptions?: NetdiskSyncIoOptions
  ): Promise<number | null> => {
    const cacheKey = 'pan123::folder';
    const cached = sharedFolderCache.get(cacheKey);
    if (cached && cached.expiresAt > nowFn()) {
      return Number(cached.folderId);
    }

    const inFlightKey = `${cacheKey}::${createIfMissing ? 'create' : 'find'}`;
    const existing = sharedFolderInFlight.get(inFlightKey);
    if (existing) {
      const id = await existing;
      return id ? Number(id) : null;
    }

    const task = (async (): Promise<string | null> => {
      const rootItems = await listPan123Dir(0, ioOptions);
      const hit = rootItems.find((item) => item.Type === 1 && item.FileName === SYNC_FOLDER_NAME);
      if (hit?.FileId) {
        sharedFolderCache.set(cacheKey, {
          folderId: String(hit.FileId),
          expiresAt: nowFn() + FOLDER_CACHE_TTL_MS,
        });
        return String(hit.FileId);
      }
      if (!createIfMissing) return null;

      const created = await pan123ApiJson<{
        code?: number;
        message?: string;
        data?: { Info?: { FileId?: number }; FileId?: number };
      }>(
        'https://www.123pan.com/b/api/file/upload_request',
        {
          method: 'POST',
          body: {
            driveId: 0,
            etag: '',
            fileName: SYNC_FOLDER_NAME,
            parentFileId: 0,
            size: 0,
            type: 1,
            duplicate: 1,
          },
        },
        ioOptions
      );

      let folderId = created.data?.Info?.FileId ?? created.data?.FileId ?? 0;
      if (!folderId) {
        const retryItems = await listPan123Dir(0, ioOptions);
        folderId =
          retryItems.find((item) => item.Type === 1 && item.FileName === SYNC_FOLDER_NAME)
            ?.FileId || 0;
      }
      if (!folderId) {
        throw new Error('123 云盘创建同步目录失败');
      }
      sharedFolderCache.set(cacheKey, {
        folderId: String(folderId),
        expiresAt: nowFn() + FOLDER_CACHE_TTL_MS,
      });
      return String(folderId);
    })();

    sharedFolderInFlight.set(inFlightKey, task);
    try {
      const id = await task;
      return id ? Number(id) : null;
    } finally {
      sharedFolderInFlight.delete(inFlightKey);
    }
  };

  const readPan123JsonFile = async (
    fileName: string,
    ioOptions?: NetdiskSyncIoOptions
  ): Promise<string | null> => {
    const folderId = await ensurePan123SyncFolder(false, ioOptions);
    if (!folderId) return null;

    const files = await listPan123Dir(folderId, ioOptions);
    const target = files.find((item) => item.Type === 0 && item.FileName === fileName);
    if (!target) return null;

    const dlInfo = await pan123ApiJson<{
      code?: number;
      message?: string;
      data?: { DownloadUrl?: string };
    }>(
      'https://www.123pan.com/b/api/file/download_info',
      {
        method: 'POST',
        body: {
          driveId: 0,
          etag: target.Etag || '',
          fileId: target.FileId,
          s3keyFlag: target.S3KeyFlag || '',
          type: 0,
          fileName: target.FileName,
          size: target.Size || 0,
        },
      },
      ioOptions
    );

    const downloadUrl = unwrapPan123DownloadUrl(dlInfo.data?.DownloadUrl || '');
    if (!downloadUrl) {
      throw new Error('123 云盘获取同步文件下载链接失败');
    }

    const proxyFetchFn = getProxyFetch(ioOptions);
    const fileRes = await timedProxyFetch(
      proxyFetchFn,
      downloadUrl,
      {
        method: 'GET',
        ua: BROWSER_UA,
        referer: 'https://www.123pan.com/',
      },
      ioOptions
    );
    if (fileRes.status === 404) return null;
    if (!fileRes.ok) {
      throw new Error(`123 云盘下载同步文件失败 (HTTP ${fileRes.status})`);
    }
    return await fileRes.text();
  };

  const writePan123JsonFile = async (
    fileName: string,
    content: string,
    ioOptions?: NetdiskSyncIoOptions
  ): Promise<void> => {
    const folderId = await ensurePan123SyncFolder(true, ioOptions);
    if (!folderId) throw new Error('123 云盘同步目录不可用');

    const bytes = new TextEncoder().encode(content);
    const etag = md5Hex(bytes);

    const uploadReq = await pan123ApiJson<{
      code?: number;
      message?: string;
      data?: {
        Reuse?: boolean;
        Bucket?: string;
        Key?: string;
        UploadId?: string;
        StorageNode?: string;
        FileId?: number;
        Info?: { FileId?: number };
      };
    }>(
      'https://www.123pan.com/b/api/file/upload_request',
      {
        method: 'POST',
        body: {
          driveId: 0,
          etag,
          fileName,
          parentFileId: folderId,
          size: bytes.byteLength,
          type: 0,
          duplicate: 2,
        },
      },
      ioOptions
    );

    const reqData = uploadReq.data;
    if (reqData?.Reuse) {
      return;
    }
    if (!reqData?.Bucket || !reqData?.Key || !reqData?.UploadId) {
      throw new Error('123 云盘初始化上传参数不完整');
    }

    const partsJson = await pan123ApiJson<{
      code?: number;
      message?: string;
      data?: { presignedUrls?: Record<string, string> };
    }>(
      'https://www.123pan.com/b/api/file/s3_repare_upload_parts_batch',
      {
        method: 'POST',
        body: {
          bucket: reqData.Bucket,
          key: reqData.Key,
          maxPartNumber: 1,
          partNumberEnd: 1,
          partNumberStart: 1,
          uploadId: reqData.UploadId,
          StorageNode: reqData.StorageNode || '',
        },
      },
      ioOptions
    );

    const presignedUrl = partsJson.data?.presignedUrls?.['1'];
    if (!presignedUrl) {
      throw new Error('123 云盘获取分片上传地址失败');
    }

    const proxyFetchFn = getProxyFetch(ioOptions);
    const putRes = await timedProxyFetch(
      proxyFetchFn,
      presignedUrl,
      {
        method: 'PUT',
        ua: BROWSER_UA,
        contentType: 'application/octet-stream',
        body: bytes,
      },
      ioOptions
    );
    if (!putRes.ok) {
      throw new Error(`123 云盘上传同步文件失败 (HTTP ${putRes.status})`);
    }

    await pan123ApiJson(
      'https://www.123pan.com/b/api/file/s3_complete_multipart_upload',
      {
        method: 'POST',
        body: {
          bucket: reqData.Bucket,
          key: reqData.Key,
          uploadId: reqData.UploadId,
          StorageNode: reqData.StorageNode || '',
        },
      },
      ioOptions
    );

    await pan123ApiJson(
      'https://www.123pan.com/b/api/file/upload_complete',
      {
        method: 'POST',
        body: {
          fileId: reqData.FileId ?? reqData.Info?.FileId ?? 0,
        },
      },
      ioOptions
    );
  };

  const checkBaiduFileExists = async (
    fileName: string,
    ioOptions?: NetdiskSyncIoOptions
  ): Promise<boolean> => {
    const cookie = resolveBaiduCookie();
    const proxyFetchFn = getProxyFetch(ioOptions);
    const listUrl =
      `https://pan.baidu.com/api/list?dir=${encodeURIComponent(SYNC_FOLDER_PATH)}&web=1&channel=chunlei&app_id=250528&clienttype=0&num=100&page=1`;
    const listRes = await timedProxyFetch(
      proxyFetchFn,
      listUrl,
      {
        method: 'GET',
        ua: BROWSER_UA,
        origin: 'https://pan.baidu.com',
        referer: 'https://pan.baidu.com/disk/main',
        cookie,
      },
      ioOptions
    );
    if (!listRes.ok) return false;
    const listJson = (await listRes.json().catch(() => ({}))) as {
      errno?: number;
      list?: Array<{ server_filename: string; isdir?: number }>;
    };
    if (listJson.errno && listJson.errno !== 0) return false;
    return (listJson.list || []).some(
      (item) => Number(item.isdir || 0) === 0 && item.server_filename === fileName
    );
  };

  const ensureSyncReadmeIfMissing = async (
    provider: SyncDriveProvider,
    ioOptions?: NetdiskSyncIoOptions,
    quarkPreListed?: QuarkListItem[]
  ): Promise<void> => {
    const cacheKey = `${provider}::readme`;
    const cachedUntil = sharedReadmeEnsuredCache.get(cacheKey);
    if (cachedUntil && cachedUntil > nowFn()) {
      return;
    }

    const existingTask = sharedReadmeInFlight.get(cacheKey);
    if (existingTask) {
      await existingTask;
      return;
    }

    const task = (async () => {
      try {
        let alreadyExists = false;
        if (provider === 'quark' || provider === 'uc') {
          if (quarkPreListed) {
            alreadyExists = quarkPreListed.some(
              (item) => item.dir !== true && item.file_name === SYNC_README_FILE_NAME
            );
          } else {
            const profile = QUARK_LIKE_PROFILES[provider];
            const cookieRef = { value: await resolveQuarkLikeCookie(provider) };
            const folderFid = await ensureQuarkLikeSyncFolder(profile, cookieRef, false, ioOptions);
            if (folderFid) {
              const items = await listQuarkLikeDir(profile, cookieRef, folderFid, ioOptions);
              alreadyExists = items.some(
                (item) => item.dir !== true && item.file_name === SYNC_README_FILE_NAME
              );
            }
          }
        } else if (provider === 'ali') {
          const folderId = await ensureAliSyncFolder(false, ioOptions);
          if (folderId) {
            const { json: listJson } = await aliApiJson<{
              items?: AliFileEntry[];
              code?: string;
              message?: string;
            }>(
              'https://api.alipan.com/adrive/v2/file/list',
              (driveId) => ({
                drive_id: driveId,
                parent_file_id: folderId,
                limit: 100,
                order_by: 'updated_at',
                order_direction: 'DESC',
              }),
              ioOptions
            );
            alreadyExists = (listJson.items || []).some(
              (item) => item.type === 'file' && item.name === SYNC_README_FILE_NAME
            );
          }
        } else if (provider === 'baidu') {
          alreadyExists = await checkBaiduFileExists(SYNC_README_FILE_NAME, ioOptions);
        } else if (provider === 'pan123') {
          const folderId = await ensurePan123SyncFolder(false, ioOptions);
          if (folderId) {
            const files = await listPan123Dir(folderId, ioOptions);
            alreadyExists = files.some(
              (item) => item.Type === 0 && item.FileName === SYNC_README_FILE_NAME
            );
          }
        }

        if (alreadyExists) {
          sharedReadmeEnsuredCache.set(cacheKey, nowFn() + FOLDER_CACHE_TTL_MS);
          return;
        }

        switch (provider) {
          case 'quark':
          case 'uc':
            await writeQuarkLikeJsonFile(
              provider,
              SYNC_README_FILE_NAME,
              SYNC_README_CONTENT,
              ioOptions,
              quarkPreListed
            );
            break;
          case 'ali':
            await writeAliJsonFile(SYNC_README_FILE_NAME, SYNC_README_CONTENT, ioOptions);
            break;
          case 'baidu':
            await writeBaiduJsonFile(SYNC_README_FILE_NAME, SYNC_README_CONTENT, ioOptions);
            break;
          case 'pan123':
            await writePan123JsonFile(SYNC_README_FILE_NAME, SYNC_README_CONTENT, ioOptions);
            break;
        }

        sharedReadmeEnsuredCache.set(cacheKey, nowFn() + FOLDER_CACHE_TTL_MS);
      } catch (err) {
        if (isSyncAbortError(err)) throw err;
        // Propagate quota errors so the user gets alerted that their netdisk is full;
        // swallow non-critical README write hiccups so an already-saved sync record isn't lost.
        if (
          err instanceof Error &&
          (/\[QUOTA_EXCEEDED/i.test(err.message) || isNetdiskQuotaErrorMessage(err.message))
        ) {
          throw err;
        }
      }
    })();

    sharedReadmeInFlight.set(cacheKey, task);
    try {
      await task;
    } finally {
      sharedReadmeInFlight.delete(cacheKey);
    }
  };

  const evictProviderSyncCaches = (provider: SyncDriveProvider): void => {
    for (const key of Array.from(sharedFolderCache.keys())) {
      if (key === `${provider}::folder` || key.startsWith(`${provider}:`)) {
        sharedFolderCache.delete(key);
      }
    }
    sharedReadmeEnsuredCache.delete(`${provider}::readme`);
  };

  const deleteQuarkLikeJsonFile = async (
    provider: 'quark' | 'uc',
    fileName: string,
    ioOptions?: NetdiskSyncIoOptions
  ): Promise<void> => {
    const profile = QUARK_LIKE_PROFILES[provider];
    const cookieRef = { value: await resolveQuarkLikeCookie(provider) };
    const folderFid = await ensureQuarkLikeSyncFolder(profile, cookieRef, false, ioOptions);
    if (!folderFid) return;
    const files = await listQuarkLikeDir(profile, cookieRef, folderFid, ioOptions);
    const fids = files
      .filter((item) => item.file_name === fileName && item.dir !== true && Boolean(item.fid))
      .map((item) => item.fid);
    if (fids.length > 0) {
      await quarkApiJson(
        profile,
        cookieRef,
        'file/delete',
        {
          method: 'POST',
          body: {
            action_type: 2,
            filelist: fids,
            exclude_fids: [],
          },
        },
        ioOptions
      ).catch(() => {});
    }
  };

  const deleteQuarkLikeSyncFolder = async (
    provider: 'quark' | 'uc',
    ioOptions?: NetdiskSyncIoOptions
  ): Promise<void> => {
    const profile = QUARK_LIKE_PROFILES[provider];
    const cookieRef = { value: await resolveQuarkLikeCookie(provider) };
    const rootItems = await listQuarkLikeDir(profile, cookieRef, '0', ioOptions);
    const dirFids = rootItems
      .filter(
        (item) =>
          (item.dir === true || (item.file === false && item.dir !== false)) &&
          item.file_name === SYNC_FOLDER_NAME &&
          Boolean(item.fid)
      )
      .map((item) => item.fid);
    if (dirFids.length > 0) {
      await quarkApiJson(
        profile,
        cookieRef,
        'file/delete',
        {
          method: 'POST',
          body: {
            action_type: 2,
            filelist: dirFids,
            exclude_fids: [],
          },
        },
        ioOptions
      ).catch(() => {});
    }
  };

  const deleteAliFidBestEffort = async (
    fileId: string,
    ioOptions?: NetdiskSyncIoOptions
  ): Promise<void> => {
    try {
      await aliApiJson(
        'https://api.alipan.com/adrive/v3/file/delete',
        (driveId) => ({ drive_id: driveId, file_id: fileId }),
        ioOptions
      );
      return;
    } catch {
      // Fall back to recyclebin trash + v2 delete
    }
    await aliApiJson(
      'https://api.alipan.com/adrive/v2/recyclebin/trash',
      (driveId) => ({ drive_id: driveId, file_id: fileId }),
      ioOptions
    ).catch(() => {});
    await aliApiJson(
      'https://api.alipan.com/adrive/v2/file/delete',
      (driveId) => ({ drive_id: driveId, file_id: fileId }),
      ioOptions
    ).catch(() => {});
  };

  const deleteAliJsonFile = async (
    fileName: string,
    ioOptions?: NetdiskSyncIoOptions
  ): Promise<void> => {
    const folderId = await ensureAliSyncFolder(false, ioOptions);
    if (!folderId) return;
    const { json: listJson } = await aliApiJson<{
      items?: AliFileEntry[];
      code?: string;
      message?: string;
    }>(
      'https://api.alipan.com/adrive/v2/file/list',
      (driveId) => ({
        drive_id: driveId,
        parent_file_id: folderId,
        limit: 100,
        order_by: 'updated_at',
        order_direction: 'DESC',
      }),
      ioOptions
    );
    for (const item of listJson.items || []) {
      if (item.type === 'file' && item.name === fileName && item.file_id) {
        await deleteAliFidBestEffort(item.file_id, ioOptions);
      }
    }
  };

  const deleteAliSyncFolder = async (ioOptions?: NetdiskSyncIoOptions): Promise<void> => {
    const { json: rootJson } = await aliApiJson<{
      items?: AliFileEntry[];
      code?: string;
      message?: string;
    }>(
      'https://api.alipan.com/adrive/v2/file/list',
      (driveId) => ({
        drive_id: driveId,
        parent_file_id: 'root',
        limit: 100,
        order_by: 'updated_at',
        order_direction: 'DESC',
      }),
      ioOptions
    );
    for (const dirItem of rootJson.items || []) {
      if (dirItem.type === 'folder' && dirItem.name === SYNC_FOLDER_NAME && dirItem.file_id) {
        const { json: childJson } = await aliApiJson<{
          items?: AliFileEntry[];
          code?: string;
          message?: string;
        }>(
          'https://api.alipan.com/adrive/v2/file/list',
          (driveId) => ({
            drive_id: driveId,
            parent_file_id: dirItem.file_id,
            limit: 100,
          }),
          ioOptions
        ).catch(() => ({ json: { items: [] as AliFileEntry[] } }));
        for (const child of childJson.items || []) {
          if (child.file_id) {
            await deleteAliFidBestEffort(child.file_id, ioOptions);
          }
        }
        await deleteAliFidBestEffort(dirItem.file_id, ioOptions);
      }
    }
  };

  const deleteBaiduPaths = async (
    paths: string[],
    ioOptions?: NetdiskSyncIoOptions
  ): Promise<void> => {
    if (!paths.length) return;
    const cookie = resolveBaiduCookie();
    const proxyFetchFn = getProxyFetch(ioOptions);
    const form = new URLSearchParams();
    form.set('filelist', JSON.stringify(paths));
    await timedProxyFetch(
      proxyFetchFn,
      'https://pan.baidu.com/api/filemanager?opera=delete&async=2&onnest=fail&channel=chunlei&web=1&app_id=250528&clienttype=0',
      {
        method: 'POST',
        ua: BROWSER_UA,
        origin: 'https://pan.baidu.com',
        referer: 'https://pan.baidu.com/disk/main',
        cookie,
        contentType: 'application/x-www-form-urlencoded',
        body: form.toString(),
      },
      ioOptions
    ).catch(() => {});

    // Best-effort purge of `/地道影视同步` entries from Baidu recycle bin
    const listRes = await timedProxyFetch(
      proxyFetchFn,
      'https://pan.baidu.com/api/recycle/list?num=100&page=1&channel=chunlei&web=1&app_id=250528&clienttype=0',
      {
        method: 'GET',
        ua: BROWSER_UA,
        origin: 'https://pan.baidu.com',
        referer: 'https://pan.baidu.com/disk/main',
        cookie,
      },
      ioOptions
    ).catch(() => null);
    if (!listRes || !listRes.ok) return;
    const listJson = (await listRes.json().catch(() => ({}))) as {
      list?: Array<{ fs_id?: number | string; path?: string }>;
    };
    const fids: number[] = [];
    for (const entry of listJson.list || []) {
      const p = String(entry.path || '');
      if (p !== SYNC_FOLDER_PATH && !p.startsWith(`${SYNC_FOLDER_PATH}/`)) continue;
      const num = Number(entry.fs_id);
      if (Number.isFinite(num) && num > 0) {
        fids.push(num);
      }
    }
    if (fids.length > 0) {
      const purgeForm = new URLSearchParams();
      purgeForm.set('fidlist', JSON.stringify(fids));
      await timedProxyFetch(
        proxyFetchFn,
        'https://pan.baidu.com/api/recycle/delete?async=2&channel=chunlei&web=1&app_id=250528&clienttype=0',
        {
          method: 'POST',
          ua: BROWSER_UA,
          origin: 'https://pan.baidu.com',
          referer: 'https://pan.baidu.com/disk/main',
          cookie,
          contentType: 'application/x-www-form-urlencoded',
          body: purgeForm.toString(),
        },
        ioOptions
      ).catch(() => {});
    }
  };

  const trashAndPurgePan123Items = async (
    items: Pan123FileItem[],
    ioOptions?: NetdiskSyncIoOptions
  ): Promise<void> => {
    if (!items.length) return;
    await pan123ApiJson(
      'https://www.123pan.com/b/api/file/trash',
      {
        method: 'POST',
        body: {
          driveId: 0,
          fileTrashInfoList: items,
          operation: true,
        },
      },
      ioOptions
    ).catch(() => {});
    await pan123ApiJson(
      'https://www.123pan.com/b/api/file/delete',
      {
        method: 'POST',
        body: {
          driveId: 0,
          fileTrashInfoList: items,
        },
      },
      ioOptions
    ).catch(() => {});
  };

  const deletePan123JsonFile = async (
    fileName: string,
    ioOptions?: NetdiskSyncIoOptions
  ): Promise<void> => {
    const folderId = await ensurePan123SyncFolder(false, ioOptions);
    if (!folderId) return;
    const files = await listPan123Dir(folderId, ioOptions);
    const targets = files.filter((item) => item.Type === 0 && item.FileName === fileName);
    await trashAndPurgePan123Items(targets, ioOptions);
  };

  const deletePan123SyncFolder = async (ioOptions?: NetdiskSyncIoOptions): Promise<void> => {
    const rootItems = await listPan123Dir(0, ioOptions);
    const dirs = rootItems.filter(
      (item) => item.Type === 1 && item.FileName === SYNC_FOLDER_NAME
    );
    await trashAndPurgePan123Items(dirs, ioOptions);
  };

  return {
    async readJsonFile(provider, fileName, ioOptions) {
      switch (provider) {
        case 'quark':
        case 'uc':
          return readQuarkLikeJsonFile(provider, fileName, ioOptions);
        case 'ali':
          return readAliJsonFile(fileName, ioOptions);
        case 'baidu':
          return readBaiduJsonFile(fileName, ioOptions);
        case 'pan123':
          return readPan123JsonFile(fileName, ioOptions);
        default:
          throw new Error(`不支持的同步网盘类型: ${String(provider)}`);
      }
    },
    async writeJsonFile(provider, fileName, content, ioOptions) {
      let quarkPreListed: QuarkListItem[] | undefined;
      switch (provider) {
        case 'quark':
        case 'uc': {
          const res = await writeQuarkLikeJsonFile(provider, fileName, content, ioOptions);
          quarkPreListed = res.existingItems;
          break;
        }
        case 'ali':
          await writeAliJsonFile(fileName, content, ioOptions);
          break;
        case 'baidu':
          await writeBaiduJsonFile(fileName, content, ioOptions);
          break;
        case 'pan123':
          await writePan123JsonFile(fileName, content, ioOptions);
          break;
        default:
          throw new Error(`不支持的同步网盘类型: ${String(provider)}`);
      }

      if (fileName !== SYNC_README_FILE_NAME) {
        await ensureSyncReadmeIfMissing(provider, ioOptions, quarkPreListed);
      }
    },
    async deleteJsonFile(provider, fileName, ioOptions) {
      switch (provider) {
        case 'quark':
        case 'uc':
          await deleteQuarkLikeJsonFile(provider, fileName, ioOptions);
          break;
        case 'ali':
          await deleteAliJsonFile(fileName, ioOptions);
          break;
        case 'baidu':
          await deleteBaiduPaths([`${SYNC_FOLDER_PATH}/${fileName}`], ioOptions);
          break;
        case 'pan123':
          await deletePan123JsonFile(fileName, ioOptions);
          break;
      }
    },
    async deleteAllSyncFiles(provider, ioOptions) {
      evictProviderSyncCaches(provider);
      switch (provider) {
        case 'quark':
        case 'uc':
          await deleteQuarkLikeSyncFolder(provider, ioOptions);
          break;
        case 'ali':
          await deleteAliSyncFolder(ioOptions);
          break;
        case 'baidu':
          await deleteBaiduPaths([SYNC_FOLDER_PATH], ioOptions);
          break;
        case 'pan123':
          await deletePan123SyncFolder(ioOptions);
          break;
      }
      evictProviderSyncCaches(provider);
    },
  };
}

const defaultAdapter = createDefaultNetdiskSyncStorageAdapter();
let testAdapterOverride: NetdiskSyncFileAdapter | null = null;

export function setNetdiskSyncStorageAdapterForTest(adapter: NetdiskSyncFileAdapter | null): void {
  testAdapterOverride = adapter;
  clearNetdiskSyncStorageCaches();
}

export function hasNetdiskSyncStorageAdapterOverrideForTest(): boolean {
  return testAdapterOverride !== null;
}

export function getActiveNetdiskSyncStorageAdapter(): NetdiskSyncFileAdapter {
  return testAdapterOverride ?? defaultAdapter;
}

export async function readSyncFileFromNetdisk(
  provider: SyncDriveProvider,
  fileName: string,
  options?: NetdiskSyncIoOptions
): Promise<string | null> {
  return getActiveNetdiskSyncStorageAdapter().readJsonFile(provider, fileName, options);
}

export async function writeSyncFileToNetdisk(
  provider: SyncDriveProvider,
  fileName: string,
  content: string,
  options?: NetdiskSyncIoOptions
): Promise<void> {
  return getActiveNetdiskSyncStorageAdapter().writeJsonFile(provider, fileName, content, options);
}
