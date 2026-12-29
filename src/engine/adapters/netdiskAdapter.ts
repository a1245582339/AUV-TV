import {
  getCloudCredentials,
  hasCloudCredential,
  isValidUcCookie,
  saveCloudCredentials,
} from '../../storage/localStore';
import {
  buildProxiedUrl,
  proxyFetch as transportProxyFetch,
  type ProxyFetchOptions,
  registerHlsSegmentPrefetchPlan,
  toAbsoluteProxyUrl,
} from '../../transport/proxyClient';

function proxyFetch(targetUrl: string, opts: ProxyFetchOptions = {}): Promise<Response> {
  return transportProxyFetch(targetUrl, { ...opts, netdisk: true });
}
import type {
  AggregatePanDriveGroup,
  AggregatePanResourceItem,
  CloudProviderKey,
  ExternalSubtitle,
  NetdiskCloudType,
  TvBoxSite,
  VodCategory,
  VodDetail,
  VodEpisode,
  VodItem,
  VodPlayLine,
} from '../../types/tvbox';
import { CLOUD_PROVIDER_META, UC_PC_UA } from '../cloudQrAuth';
import {
  filterAndRankVodItems,
  normalizeForSearchMatch,
  scoreVodRelevance,
} from '../searchRelevance';
import {
  createTimeoutSignal,
  cspVodCategory,
  cspVodDetail,
  cspVodHome,
  cspVodSearch,
} from './cspVodAdapter';
import { doubanCategory, doubanHome } from './doubanAdapter';
import type { CategoryPagePayload, HomeCategoryPayload } from './maccmsAdapter';

const QUARK_DRIVE_BASE = 'https://drive-pc.quark.cn/1/clouddrive/';
const QUARK_DOWNLOAD_BASE = 'https://drive.quark.cn/1/clouddrive/';
const QUARK_SOCIAL_BASE = 'https://drive-social-api.quark.cn/1/clouddrive/';
const QUARK_ORIGIN = 'https://pan.quark.cn';
const QUARK_REFERER = 'https://pan.quark.cn/';

const UC_PC_API_BASE = 'https://pc-api.uc.cn';
const UC_DRIVE_ORIGIN = 'https://drive.uc.cn';
const UC_DRIVE_REFERER = 'https://drive.uc.cn/';
const UC_CLOUD_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) uc-cloud-drive/1.6.1 Chrome/100.0.4896.160 Electron/18.3.5.16-b62cf9c50d Safari/537.36 Channel/ucpan_other_ch';

const BAIDU_PAN_REF_URL = 'https://pan.baidu.com/share/pset';

const ALI_API_HOSTS = ['https://api.aliyundrive.com', 'https://api.alipan.com'];
const ALI_ORIGIN = 'https://www.alipan.com';

const PAN123_API_HOSTS = [
  'https://www.123pan.com',
  'https://www.123684.com',
  'https://www.123865.com',
  'https://www.123912.com',
  'https://www.123592.com',
  'https://yun.123pan.cn',
];
const PAN123_ORIGIN = 'https://www.123pan.com';

const DEFAULT_PANSOU_BASES = ['https://so.252035.xyz'];

const QUARK_SPEEDUP_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 QuarkPC/6.9.7.761 QuarkCloudDrivePC/6.9.7.761 quark-cloud-drive/2.5.40';
const QUARK_CLIENT_UA_2520 =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) quark-cloud-drive/2.5.20 Chrome/100.0.4896.160 Electron/18.3.5.4-b478491100 Safari/537.36 Channel/pckk_other_ch';
const QUARK_CLIENT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) quark-cloud-drive/2.5.56 Chrome/100.0.4896.160 Electron/18.3.5.12-a038f7b798 Safari/537.36 Channel/pckk_other_ch';
const QUARK_CLIENT_UA_V3 =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) quark-cloud-drive/3.20.0 Chrome/112.0.5615.165 Electron/24.1.3.8 Safari/537.36 Channel/pckk_other_ch';

const BROWSER_HTML_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const VIDEO_EXT_RE = /\.(mkv|mp4|ts|m3u8|flv|avi|mov|webm|m4v|mpg|mpeg|rmvb|wmv|iso)$/i;
const SUBTITLE_EXT_RE = /\.(srt|ass|ssa|vtt)$/i;
const EXTRAS_DIR_RE = /^(?:花絮|预告|预告片|片花|海报|封面|壁纸|字体|sample|extras|featurettes|ost|原声)$/i;
const TRAILER_FILE_RE = /(?:预告|花絮|片花|彩蛋|sample|trailer)/i;
const NON_VIDEO_SHARE_NOTE_RE =
  /\.(?:epub|mobi|azw3|pdf|txt|doc|docx|xls|xlsx|ppt|pptx|zip|rar|7z|apk|exe|dmg)(?:\b|$)|(?:电子书|实体书|原著小说|小说全集|有声(?:书|小说)|广播剧|漫画全集)/i;

export function isNonVideoShareTitle(title: string): boolean {
  return NON_VIDEO_SHARE_NOTE_RE.test(title || '');
}

export const NETDISK_PRIORITY_ORDER: NetdiskCloudType[] = [
  'quark',
  'uc',
  'baidu',
  'ali',
  'pan123',
];

const NETDISK_UPSTREAM_HOST: Record<NetdiskCloudType, string> = {
  quark: '夸父云盘',
  uc: '优汐云盘',
  baidu: '嘟嘟云盘',
  ali: '阿狸云盘',
  pan123: '123云盘',
};

const CLOUD_TEMP_DIR_NAME = 'TVBox缓存';
const SYNC_PROTECTED_NAME_RE = /地道影视同步|auv_sync_|请勿删除-地道影视同步说明/i;
const cachedTempDirFidByProvider = new Map<string, string>();

export type NetdiskTempProvider = 'quark' | 'uc' | 'baidu' | 'ali';

export interface TrackedNetdiskTempEntry {
  provider: NetdiskTempProvider;
  /** Quark/UC fid, Baidu full path (/TVBox缓存/...), or Ali file_id */
  itemId: string;
  fileName: string;
  /** Quark/UC temp dir fid, Ali drive_id, or Baidu temp dir path */
  containerId?: string;
  trackedAt: number;
}

export interface CleanupNetdiskTempOptions {
  provider?: NetdiskCloudType;
  keepActive?: boolean;
}

export interface CleanupNetdiskTempResult {
  deletedCount: number;
  providers: NetdiskCloudType[];
}

let activePlaybackNetdiskTemp: TrackedNetdiskTempEntry | null = null;
const trackedNetdiskTempEntries = new Map<string, TrackedNetdiskTempEntry>();
const RECENTLY_DELETED_TEMP_TTL_MS = 90_000;
const recentlyDeletedTempIds = new Map<string, number>();
const providerTempOpTail = new Map<string, Promise<void>>();

async function withProviderTempLock<T>(
  provider: NetdiskCloudType,
  fn: () => Promise<T>
): Promise<T> {
  const prev = providerTempOpTail.get(provider) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.catch(() => {}).then(() => current);
  providerTempOpTail.set(provider, chained);
  await prev.catch(() => {});
  try {
    return await fn();
  } finally {
    release();
    if (providerTempOpTail.get(provider) === chained) {
      providerTempOpTail.delete(provider);
    }
  }
}

function markTempDeleted(provider: NetdiskCloudType, itemId: string): void {
  const id = (itemId || '').trim();
  if (!id || id === '0' || id === '/') return;
  const now = Date.now();
  for (const [k, ts] of recentlyDeletedTempIds.entries()) {
    if (now - ts >= RECENTLY_DELETED_TEMP_TTL_MS) {
      recentlyDeletedTempIds.delete(k);
    }
  }
  recentlyDeletedTempIds.set(`${provider}::${id}`, now);
}

function clearTempDeleted(provider: NetdiskCloudType, itemId: string): void {
  const id = (itemId || '').trim();
  if (!id) return;
  recentlyDeletedTempIds.delete(`${provider}::${id}`);
}

function isTempRecentlyDeleted(provider: NetdiskCloudType, itemId: string): boolean {
  const id = (itemId || '').trim();
  if (!id) return false;
  const key = `${provider}::${id}`;
  const ts = recentlyDeletedTempIds.get(key);
  if (ts == null) return false;
  if (Date.now() - ts < RECENTLY_DELETED_TEMP_TTL_MS) return true;
  recentlyDeletedTempIds.delete(key);
  return false;
}

function isFileNotFoundError(code?: number, message?: string): boolean {
  if (code === 404 || code === -9) return true;
  const msg = (message || '').trim();
  if (!msg) return false;
  return /file\s*not\s*found|notfound\.file|no\s*such\s*file|object\s*not\s*exist|文件不存在|文件已删除|已被删除/i.test(
    msg
  );
}

function isProtectedSyncPathOrName(value: string | undefined | null): boolean {
  return Boolean(value && SYNC_PROTECTED_NAME_RE.test(value));
}

function isSafeNetdiskTempTarget(entry: {
  provider: NetdiskTempProvider;
  itemId: string;
  fileName?: string;
  containerId?: string;
}): boolean {
  const id = (entry.itemId || '').trim();
  const container = (entry.containerId || '').trim();
  const fileName = (entry.fileName || '').trim();
  if (!id) return false;
  if (isProtectedSyncPathOrName(id) || isProtectedSyncPathOrName(fileName) || isProtectedSyncPathOrName(container)) {
    return false;
  }
  if (entry.provider === 'baidu') {
    if (!id.startsWith(`/${CLOUD_TEMP_DIR_NAME}/`)) return false;
    if (id.includes('..') || id === `/${CLOUD_TEMP_DIR_NAME}` || id === `/${CLOUD_TEMP_DIR_NAME}/`) {
      return false;
    }
    return true;
  }
  if (entry.provider === 'quark' || entry.provider === 'uc') {
    if (!container || container === '0' || id === '0' || id === container) return false;
    return true;
  }
  // Ali
  if (!container || id === 'root') return false;
  return true;
}

function trackActiveNetdiskTemp(entry: TrackedNetdiskTempEntry): void {
  if (!isSafeNetdiskTempTarget(entry)) return;
  const key = `${entry.provider}::${entry.itemId}`;
  activePlaybackNetdiskTemp = entry;
  trackedNetdiskTempEntries.set(key, entry);
}

export function getActiveNetdiskTempEntry(): TrackedNetdiskTempEntry | null {
  return activePlaybackNetdiskTemp ? { ...activePlaybackNetdiskTemp } : null;
}

export interface CloudResolvedStream {
  streamUrl: string;
  rawUrl: string;
  format: 'hls' | 'mp4' | 'mkv';
  resolutionLabel?: string;
  subtitles?: ExternalSubtitle[];
}

export interface ShareSubtitleEntry {
  fileId: string;
  fileName: string;
  fidToken?: string;
  pdirFid?: string;
  folderLabel?: string;
  s3KeyFlag?: string;
  etag?: string;
  size?: number;
}

const shareSubtitlesCache = new Map<
  string,
  { videoCount: number; entries: ShareSubtitleEntry[] }
>();

function setShareSubtitlesCache(
  provider: NetdiskCloudType,
  shareKey: string,
  videoCount: number,
  entries: ShareSubtitleEntry[]
): void {
  const key = `${provider}:${shareKey.trim()}`;
  if (entries.length === 0) {
    shareSubtitlesCache.delete(key);
    return;
  }
  if (shareSubtitlesCache.size > 64) {
    shareSubtitlesCache.clear();
  }
  shareSubtitlesCache.set(key, { videoCount, entries });
}

function getShareSubtitlesCache(
  provider: NetdiskCloudType,
  shareKey: string
): { videoCount: number; entries: ShareSubtitleEntry[] } | null {
  return shareSubtitlesCache.get(`${provider}:${shareKey.trim()}`) || null;
}

export function inferSubtitleFormat(
  nameOrUrl: string,
  explicitFormat?: string
): string | undefined {
  const rawFmt = (explicitFormat || '').trim().toLowerCase();
  if (rawFmt.includes('vtt')) return 'vtt';
  if (rawFmt.includes('ass')) return 'ass';
  if (rawFmt.includes('ssa')) return 'ssa';
  if (rawFmt.includes('subrip') || rawFmt.includes('srt')) return 'srt';
  if (rawFmt.includes('ttml')) return 'ttml';
  const clean = (nameOrUrl || '').split('?')[0].split('#')[0].trim().toLowerCase();
  if (clean.endsWith('.vtt')) return 'vtt';
  if (clean.endsWith('.ass')) return 'ass';
  if (clean.endsWith('.ssa')) return 'ssa';
  if (clean.endsWith('.srt')) return 'srt';
  if (clean.endsWith('.ttml')) return 'ttml';
  return undefined;
}

export function inferSubtitleLang(text: string): string | undefined {
  const lower = (text || '').toLowerCase();
  if (
    /简英|中英|双语|简体|简中/.test(text) ||
    /chs|zh[-_]cn|\.sc(?:\.|$)/.test(lower)
  ) {
    return 'zh-Hans';
  }
  if (/繁英|繁体|繁中/.test(text) || /cht|zh[-_](?:tw|hk)|\.tc(?:\.|$)/.test(lower)) {
    return 'zh-Hant';
  }
  if (/中文|国语/.test(text) || /\.zh(?:\.|$)|chi/.test(lower)) return 'zh';
  if (/英文|英语/.test(text) || /\.eng(?:\.|$)|\.en(?:\.|$)/.test(lower)) return 'en';
  if (/日文|日语/.test(text) || /\.jpn(?:\.|$)|\.ja(?:\.|$)/.test(lower)) return 'ja';
  if (/韩文|韩语/.test(text) || /\.kor(?:\.|$)|\.ko(?:\.|$)/.test(lower)) return 'ko';
  return undefined;
}

export function formatSubtitleDisplayName(
  rawName?: string,
  lang?: string,
  format?: string
): string {
  const clean = (rawName || '').trim();
  if (clean) return clean;
  const langMap: Record<string, string> = {
    'zh-hans': '中文',
    'zh-cn': '中文',
    chs: '中文',
    chi: '中文',
    zho: '中文',
    zh: '中文',
    'zh-hant': '繁体中文',
    'zh-tw': '繁体中文',
    'zh-hk': '繁体中文',
    cht: '繁体中文',
    en: '英文',
    eng: '英文',
    ja: '日文',
    jpn: '日文',
    ko: '韩文',
    kor: '韩文',
  };
  const label = langMap[(lang || '').toLowerCase()] || (lang || '外挂字幕');
  return format ? `${label} (${format.toUpperCase()})` : label;
}

function stripExtForSubMatch(name: string): string {
  const trimmed = (name || '').trim();
  const dot = trimmed.lastIndexOf('.');
  if (dot > 0 && trimmed.length - dot <= 6) {
    return trimmed.slice(0, dot).toLowerCase();
  }
  return trimmed.toLowerCase();
}

function extractSeasonEpForSubMatch(name: string): [number, number] | null {
  const se = name.match(/S(\d{1,2})\s*[.\-_ ]*E(\d{1,4})/i);
  if (se) return [Number(se[1]), Number(se[2])];
  const ep = name.match(/第\s*(\d{1,4})\s*[集话期]|(?:^|[^a-z0-9])(?:EP?|SP)\s*0*(\d{1,4})(?:[^0-9]|$)/i);
  if (ep) return [0, Number(ep[1] || ep[2])];
  return null;
}

export function matchSubtitlesForVideo(
  candidates: ShareSubtitleEntry[],
  videoFileName: string,
  videoCountInShare: number
): ShareSubtitleEntry[] {
  if (!candidates.length) return [];
  const vStem = stripExtForSubMatch(videoFileName);
  const vEp = extractSeasonEpForSubMatch(videoFileName);

  const scored: Array<{ score: number; idx: number; entry: ShareSubtitleEntry }> = [];
  candidates.forEach((entry, idx) => {
    const sStem = stripExtForSubMatch(entry.fileName);
    let score = 0;
    if (vStem && sStem) {
      if (sStem === vStem) {
        score = 100;
      } else if (
        sStem.startsWith(vStem) &&
        sStem.length > vStem.length &&
        /[._\- [\](]/.test(sStem[vStem.length])
      ) {
        score = 95;
      } else if (vStem.startsWith(sStem) && sStem.length >= 6) {
        score = 80;
      }
    }
    if (score === 0 && vEp) {
      const sEp = extractSeasonEpForSubMatch(entry.fileName);
      if (sEp && sEp[1] === vEp[1] && (sEp[0] === vEp[0] || sEp[0] === 0 || vEp[0] === 0)) {
        score = sEp[0] === vEp[0] ? 75 : 68;
      }
    }
    if (score === 0 && videoCountInShare <= 1) {
      score = 40;
    }
    if (score > 0) {
      const lang = inferSubtitleLang(entry.fileName);
      const bonus =
        lang === 'zh-Hans' ? 8 : lang === 'zh' ? 6 : lang === 'zh-Hant' ? 5 : lang === 'en' ? 2 : 0;
      scored.push({ score: score + bonus, idx, entry });
    }
  });
  scored.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.idx - b.idx));
  return scored.slice(0, 6).map((x) => x.entry);
}

export function dedupeExternalSubtitles(list: ExternalSubtitle[]): ExternalSubtitle[] {
  const seen = new Set<string>();
  const out: ExternalSubtitle[] = [];
  for (const item of list) {
    const u = (item.url || '').trim();
    if (!u || seen.has(u)) continue;
    seen.add(u);
    out.push(item);
  }
  return out;
}

export class CloudAuthRequiredError extends Error {
  readonly provider: CloudProviderKey;

  constructor(provider: CloudProviderKey, message: string) {
    const clean = (message || '').replace(/^\[AUTH_REQUIRED:[a-z0-9]+\]\s*/i, '').trim();
    super(`[AUTH_REQUIRED:${provider}] ${clean || '请先登录网盘'}`);
    this.name = 'CloudAuthRequiredError';
    this.provider = provider;
  }
}

export function makeCloudAuthError(provider: CloudProviderKey, message: string): CloudAuthRequiredError {
  return new CloudAuthRequiredError(provider, message);
}

export function extractCloudAuthProvider(msg: string | null | undefined): CloudProviderKey | null {
  if (!msg) return null;
  const m = msg.match(/\[AUTH_REQUIRED:([a-z0-9]+)\]/i);
  if (!m?.[1]) return null;
  const p = m[1].toLowerCase();
  if (p === 'quark' || p === 'uc' || p === 'baidu' || p === 'ali' || p === 'pan123' || p === 'bili') {
    return p;
  }
  return null;
}

export function extractShareUrlProvider(rawUrl: string | undefined | null): NetdiskCloudType | null {
  const url = (rawUrl || '').trim();
  if (!url) return null;
  if (extractBaiduSurl(url)) return 'baidu';
  if (extractQuarkPwdId(url)) return 'quark';
  if (extractUcPwdId(url)) return 'uc';
  if (extractAliShareId(url)) return 'ali';
  if (extractPan123ShareKey(url)) return 'pan123';
  return null;
}

export function inferCloudProviderFromHint(
  lineName?: string | null,
  rawUrl?: string | null
): NetdiskCloudType | undefined {
  const url = (rawUrl || '').trim();
  if (url) {
    const lowUrl = url.toLowerCase();
    if (
      lowUrl.startsWith('nd:baidu:') ||
      /(?:pan|yun)\.baidu\.com|baidupcs\.com|pcs\.baidu\.com/i.test(lowUrl)
    ) {
      return 'baidu';
    }
    if (
      lowUrl.startsWith('nd:quark:') ||
      lowUrl.startsWith('quark:') ||
      lowUrl.startsWith('quark-direct:') ||
      lowUrl.startsWith('quark-share:') ||
      /pan\.q(?:ua|oa)rk\.cn|drive(?:-pc)?\.quark\.cn/i.test(lowUrl)
    ) {
      return 'quark';
    }
    if (
      lowUrl.startsWith('nd:uc:') ||
      /(?:drive|fast)\.uc\.cn|pc-api\.uc\.cn/i.test(lowUrl)
    ) {
      return 'uc';
    }
    if (
      lowUrl.startsWith('nd:ali:') ||
      /(?:alipan|aliyundrive)\.com/i.test(lowUrl)
    ) {
      return 'ali';
    }
    if (
      lowUrl.startsWith('nd:pan123:') ||
      /(?:123pan\.(?:com|cn)|123(?:684|865|912|592)\.(?:com|cn))/i.test(lowUrl)
    ) {
      return 'pan123';
    }
  }

  const label = (lineName || '').trim();
  if (!label) return undefined;
  if (/嘟嘟|百度|度盘|bdpan|baidu/i.test(label)) return 'baidu';
  if (/夸父|夸克|quark/i.test(label)) return 'quark';
  if (/(?:优汐|优西|uc网盘|uc云盘|uc原画|uc普画|uc4k|uc盘|(?:^|[^a-z0-9])uc(?:[^a-z0-9]|$))/i.test(label)) {
    return 'uc';
  }
  if (/阿狸|阿里|alipan|aliyundrive/i.test(label)) return 'ali';
  if (/123盘|123云盘|123网盘|pan123|123pan/i.test(label)) return 'pan123';
  return undefined;
}

export function isCloudAuthRequiredError(msg: string | null | undefined): boolean {
  if (!msg) return false;
  return /\[AUTH_REQUIRED:[a-z0-9]+\]|请先(?:扫码)?登录|登录(?:态)?已(?:过期|失效)|RefreshToken\s*已过期/i.test(
    msg
  );
}

export function stripCloudAuthTag(msg: string): string {
  return (msg || '').replace(/^\[AUTH_REQUIRED:[a-z0-9]+\]\s*/i, '').trim();
}

const CLOUD_SHARE_TOKEN_EXPIRED_CODES = new Set([
  41002, // invalid share token / param
  41004, // stoken invalid
  41005, // stoken expired
  41008, // 分享的stoken过期 (Quark / UC)
  41010, // stoken expired / mismatch
  41017, // share_fid_token invalid / expired
  41020, // share token expired
  41028, // stoken verification failed
]);

const CLOUD_SHARE_TOKEN_EXPIRED_RE =
  /stoken|fid_?token|share_?token|ShareLinkTokenInvalid|InvalidParameter\.ShareToken|分享.*令牌.*(?:过期|失效|无效)|令牌.*(?:过期|失效|无效)|token.*(?:expir|invalid|illegal)/i;

const CLOUD_SHARE_DEAD_CODES = new Set([
  41006, // share deleted / cancelled / expired link
  41007, // share forbidden / violation
  41011, // 分享地址已失效 (Quark / UC 404 dead share)
]);

const CLOUD_SHARE_DEAD_RE =
  /分享(?:链接|地址)?(?:已)?(?:失效|取消|删除|不存在|违规)|ShareLink\.NotFound|ShareLink\.Cancelled|share.*(?:not\s*found|cancel|delete|forbid|violat)/i;

export function isCloudShareTokenExpired(code?: number | string, message?: string): boolean {
  if (typeof code === 'number' && CLOUD_SHARE_TOKEN_EXPIRED_CODES.has(code)) {
    return true;
  }
  if (
    typeof code === 'string' &&
    /ShareLinkTokenInvalid|InvalidParameter\.ShareToken/i.test(code)
  ) {
    return true;
  }
  const msg = (message || '').trim();
  if (!msg) return false;
  if (/登录(?:态)?已(?:过期|失效)|not\s*login|require\s*login/i.test(msg)) {
    return false;
  }
  return CLOUD_SHARE_TOKEN_EXPIRED_RE.test(msg);
}

export function isCloudShareDead(code?: number | string, message?: string): boolean {
  const msg = (message || '').trim();
  if (msg && CLOUD_SHARE_TOKEN_EXPIRED_RE.test(msg)) {
    return false;
  }
  if (typeof code === 'number' && CLOUD_SHARE_DEAD_CODES.has(code)) {
    return true;
  }
  if (typeof code === 'string' && /ShareLink\.(?:NotFound|Cancelled|Forbidden)/i.test(code)) {
    return true;
  }
  return Boolean(msg && CLOUD_SHARE_DEAD_RE.test(msg));
}

export function isCloudShareExpiredOrDeadError(message?: string | null): boolean {
  const msg = (message || '').trim();
  if (!msg || isCloudAuthRequiredError(msg)) return false;
  if (/空间不足|容量不足|空间已满|quota/i.test(msg)) return false;
  return (
    isCloudShareDead(undefined, msg) ||
    isCloudShareTokenExpired(undefined, msg) ||
    /分享(?:链接|地址)?已过期|未找到该视频文件|文件没有被分享|\b41038\b/i.test(msg)
  );
}

function isUpstreamAuthFailure(
  httpStatus: number,
  code?: number,
  statusField?: number,
  message?: string
): boolean {
  if (isCloudShareTokenExpired(code, message)) {
    return false;
  }
  if (httpStatus === 401 || statusField === 401 || code === 401 || code === 41001 || code === 31001) {
    return true;
  }
  if (message && /not\s*login|require\s*login|未登录|登录已过期|登录态失效/i.test(message)) {
    return true;
  }
  return false;
}

const NETDISK_MIRROR_CLUSTERS: Record<string, string[]> = {
  // Dead/CF-blocked legacy clusters fall back straight to verified live mirrors first
  wogg: [
    'http://103.40.14.172:12512',
    'https://woog.nxog.eu.org',
    'http://xsayang.fun',
    'https://www.wogg.net',
    'https://wogg.xxooo.cf',
  ],
  muou: [
    'http://xhban.xyz',
    'https://ogkk.nxog.eu.org',
    'http://38.76.197.172:12521',
    'https://www.muou.site',
  ],
  labi: [
    'http://38.76.197.172:16969',
    'https://www.huanjuanwp.shop',
    'http://sd.sduc.live',
    'https://www.fmcf.fun',
  ],
  duoduo: ['http://sd.sduc.live', 'http://go.sduc.store', 'https://tv.yydsys.top'],
  shandian: ['http://sd.sduc.live', 'http://go.sduc.store', 'http://shandian.blog'],
  huban: ['http://103.40.14.172:12512', 'http://xhban.xyz', 'http://38.76.197.172:16969'],
  kuaiying: ['http://xsayang.fun', 'http://38.76.197.172:12521'],
  huajuan: ['https://www.huanjuanwp.shop', 'https://www.hjzhencai.top'],
  zhizhen: ['https://woog.nxog.eu.org', 'http://103.40.14.172:12512', 'https://www.mihdr.top'],
  erxiao: ['http://xsayang.fun', 'https://ogkk.nxog.eu.org', 'https://www.2xiaozhan.top'],
  ouge: ['https://woog.nxog.eu.org', 'https://ogkk.nxog.eu.org', 'https://woog.430520.xyz'],
  pan123fx: ['https://123panfx.com', 'https://pan1.me'],
  sub_extra: [],
};

let dynamicPanSouBases: string[] = [...DEFAULT_PANSOU_BASES];

function getAllFallbackMirrors(): string[] {
  return Array.from(
    new Set([
      ...NETDISK_MIRROR_CLUSTERS.huban,
      ...NETDISK_MIRROR_CLUSTERS.kuaiying,
      ...NETDISK_MIRROR_CLUSTERS.ouge,
      ...NETDISK_MIRROR_CLUSTERS.huajuan,
      ...NETDISK_MIRROR_CLUSTERS.shandian,
      ...NETDISK_MIRROR_CLUSTERS.sub_extra,
      ...NETDISK_MIRROR_CLUSTERS.wogg,
      ...NETDISK_MIRROR_CLUSTERS.muou,
      ...NETDISK_MIRROR_CLUSTERS.labi,
      ...NETDISK_MIRROR_CLUSTERS.duoduo,
      ...NETDISK_MIRROR_CLUSTERS.zhizhen,
      ...NETDISK_MIRROR_CLUSTERS.erxiao,
      ...NETDISK_MIRROR_CLUSTERS.pan123fx,
    ])
  );
}

const healthyMirrorCache = new Map<string, string>();
const mirrorSearchPathCache = new Map<string, string>();

const ORIGIN_COOLDOWN_TTL_MS = 10 * 60 * 1000;
const SEARCH_RESULT_CACHE_TTL_MS = 3 * 60 * 1000;
const failedOriginCooldown = new Map<string, number>();
const panSouShareCache = new Map<string, { expiresAt: number; hits: RawPanSouShareHit[] }>();
const panSouInFlight = new Map<string, Promise<RawPanSouShareHit[]>>();
const siblingPortalShareCache = new Map<
  string,
  { expiresAt: number; links: ExtractedShareLink[] }
>();

function normalizeOriginKey(rawUrl: string): string {
  try {
    return new URL(rawUrl).origin.toLowerCase();
  } catch {
    return rawUrl.trim().toLowerCase().replace(/\/+$/, '');
  }
}

export function isOriginInCooldown(rawUrl: string, now = Date.now()): boolean {
  const key = normalizeOriginKey(rawUrl);
  const until = failedOriginCooldown.get(key);
  if (!until) return false;
  if (now >= until) {
    failedOriginCooldown.delete(key);
    return false;
  }
  return true;
}

export function markOriginFailed(rawUrl: string, ttlMs = ORIGIN_COOLDOWN_TTL_MS): void {
  const key = normalizeOriginKey(rawUrl);
  if (!key) return;
  failedOriginCooldown.set(key, Date.now() + ttlMs);
}

const PUUS_FLUSH_TTL_MS = 12 * 60 * 1000;
const lastPuusFlushedAt: Record<'quark' | 'uc', number> = {
  quark: 0,
  uc: 0,
};
const baiduVipTierCache = new Map<string, { isSvip: boolean; expiresAt: number }>();
const aliSessionCache = new Map<
  string,
  {
    accessToken: string;
    defaultDriveId: string;
    resourceDriveId: string;
    expiresAt: number;
  }
>();

const SHARE_SESSION_CACHE_TTL_MS = 25 * 60 * 1000;
const SHARE_PASSCODE_STORAGE_KEY = 'tvbox_netdisk_share_passcodes_v1';
const MAX_STORED_SHARE_PASSCODES = 200;

interface FreshShareSessionEntry {
  stoken: string;
  fidTokens: Map<string, string>;
  updatedAt: number;
}

const freshShareSessionCache = new Map<string, FreshShareSessionEntry>();
const sharePasscodeCache = new Map<string, string>();
let sharePasscodesHydrated = false;

function hydrateSharePasscodesFromStorage(): void {
  if (sharePasscodesHydrated) return;
  sharePasscodesHydrated = true;
  if (typeof localStorage === 'undefined') return;
  try {
    const raw = localStorage.getItem(SHARE_PASSCODE_STORAGE_KEY);
    if (!raw) return;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return;
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof v === 'string' && v.trim()) {
        sharePasscodeCache.set(k, v.trim());
      }
    }
  } catch {
    // ignore storage read errors
  }
}

function rememberSharePasscode(
  provider: 'quark' | 'uc' | 'ali',
  shareKey: string,
  passcode: string
): void {
  const cleanKey = (shareKey || '').trim();
  const cleanPass = (passcode || '').trim();
  if (!cleanKey || !cleanPass) return;
  hydrateSharePasscodesFromStorage();
  const mapKey = `${provider}::${cleanKey}`;
  sharePasscodeCache.delete(mapKey);
  sharePasscodeCache.set(mapKey, cleanPass);
  while (sharePasscodeCache.size > MAX_STORED_SHARE_PASSCODES) {
    const oldest = sharePasscodeCache.keys().next().value;
    if (!oldest) break;
    sharePasscodeCache.delete(oldest);
  }
  if (typeof localStorage !== 'undefined') {
    try {
      const obj: Record<string, string> = {};
      for (const [k, v] of sharePasscodeCache.entries()) {
        obj[k] = v;
      }
      localStorage.setItem(SHARE_PASSCODE_STORAGE_KEY, JSON.stringify(obj));
    } catch {
      // ignore storage quota errors
    }
  }
}

function getSharePasscode(provider: 'quark' | 'uc' | 'ali', shareKey: string): string {
  const cleanKey = (shareKey || '').trim();
  if (!cleanKey) return '';
  hydrateSharePasscodesFromStorage();
  return sharePasscodeCache.get(`${provider}::${cleanKey}`) || '';
}

function getFreshShareSession(
  provider: 'quark' | 'uc' | 'ali',
  shareKey: string
): FreshShareSessionEntry | null {
  const cleanKey = (shareKey || '').trim();
  if (!cleanKey) return null;
  const mapKey = `${provider}::${cleanKey}`;
  const entry = freshShareSessionCache.get(mapKey);
  if (!entry) return null;
  if (Date.now() - entry.updatedAt >= SHARE_SESSION_CACHE_TTL_MS) {
    freshShareSessionCache.delete(mapKey);
    return null;
  }
  return entry;
}

function setFreshShareSession(
  provider: 'quark' | 'uc' | 'ali',
  shareKey: string,
  stoken: string,
  fidTokens?: Map<string, string>
): void {
  const cleanKey = (shareKey || '').trim();
  const cleanToken = (stoken || '').trim();
  if (!cleanKey || !cleanToken) return;
  const mapKey = `${provider}::${cleanKey}`;
  const existing = freshShareSessionCache.get(mapKey);
  const nextFidTokens =
    existing && existing.stoken === cleanToken
      ? new Map(existing.fidTokens)
      : new Map<string, string>();
  if (fidTokens) {
    for (const [fid, tk] of fidTokens.entries()) {
      if (fid && tk) nextFidTokens.set(fid, tk);
    }
  }
  freshShareSessionCache.set(mapKey, {
    stoken: cleanToken,
    fidTokens: nextFidTokens,
    updatedAt: Date.now(),
  });
}

export function clearNetdiskPerfCaches(): void {
  failedOriginCooldown.clear();
  panSouShareCache.clear();
  panSouInFlight.clear();
  siblingPortalShareCache.clear();
  healthyMirrorCache.clear();
  mirrorSearchPathCache.clear();
  cachedTempDirFidByProvider.clear();
  activePlaybackNetdiskTemp = null;
  trackedNetdiskTempEntries.clear();
  recentlyDeletedTempIds.clear();
  providerTempOpTail.clear();
  baiduVipTierCache.clear();
  aliSessionCache.clear();
  freshShareSessionCache.clear();
  sharePasscodeCache.clear();
  sharePasscodesHydrated = false;
  lastPuusFlushedAt.quark = 0;
  lastPuusFlushedAt.uc = 0;
  cachedQuarkDlGrant = null;
  if (typeof sessionStorage !== 'undefined') {
    try {
      for (let i = sessionStorage.length - 1; i >= 0; i--) {
        const k = sessionStorage.key(i);
        if (k && k.startsWith(PANSOU_SESSION_STORAGE_PREFIX)) {
          sessionStorage.removeItem(k);
        }
      }
    } catch {
      // ignore storage errors
    }
  }
}

const SEARCH_PATH_TEMPLATES = [
  '/index.php/vod/search.html?wd={kw}',
  '/vodsearch/-------------.html?wd={kw}',
  '/index.php/vod/search/page/{pg}/wd/{kw}.html',
];

function formatCompactSize(sizeBytes?: number): string {
  const n = Number(sizeBytes || 0);
  if (!Number.isFinite(n) || n <= 0) return '';
  const gb = n / (1024 * 1024 * 1024);
  if (gb >= 1) return `${gb.toFixed(1)}G`;
  const mb = n / (1024 * 1024);
  if (mb >= 1) return `${mb.toFixed(0)}M`;
  return '';
}

function formatEpisodeLabelAndSub(
  fileName: string,
  folderLabel: string | undefined,
  sizeBytes: number | undefined,
  totalCount: number,
  indexZeroBased: number
): { name: string; subLabel?: string } {
  const sizeStr = formatCompactSize(sizeBytes);
  const stem = fileName.replace(/\.[^.]+$/, '').trim();
  const combined = `${folderLabel || ''} ${stem}`;

  let qTag = '';
  if (/120帧|120fps/i.test(combined)) qTag = '4K 120FPS';
  else if (/杜比|dv|dolby/i.test(combined) && /4k|2160p/i.test(combined)) qTag = '4K杜比';
  else if (/hdr/i.test(combined) && /4k|2160p/i.test(combined)) qTag = '4K HDR';
  else if (/4k|2160p|uhd|臻彩/i.test(combined) || Number(sizeBytes || 0) > 2.4e9) qTag = '4K';
  else if (/1080p|fhd/i.test(combined)) qTag = '1080P';

  const subParts = [qTag, sizeStr].filter(Boolean);
  const subLabel = subParts.length > 0 ? subParts.join(' · ') : undefined;

  if (totalCount >= 2) {
    const sxe = stem.match(/(?:^|[^0-9A-Za-z])S(\d{1,2})E(\d{1,3})(?:[^0-9]|$)/i);
    const cnEp = stem.match(/第\s*(\d{1,3})\s*[集话期]/);
    const epTag = stem.match(/(?:^|[._\-\s\[【])E[Pp]?(\d{1,3})(?:[._\-\s\]】]|$)/);
    const bareLead = stem.match(/^(\d{1,3})(?:[._\-\s]|$)/);

    if (sxe) {
      const sNum = Number(sxe[1]);
      const ePad = sxe[2].padStart(2, '0');
      return {
        name: sNum > 1 ? `S${String(sNum).padStart(2, '0')}第${ePad}集` : `第${ePad}集`,
        subLabel,
      };
    }
    if (cnEp) {
      return { name: `第${cnEp[1].padStart(2, '0')}集`, subLabel };
    }
    if (epTag) {
      return { name: `第${epTag[1].padStart(2, '0')}集`, subLabel };
    }
    if (bareLead && Number(bareLead[1]) <= 400) {
      return { name: `第${bareLead[1].padStart(2, '0')}集`, subLabel };
    }
    return {
      name: stem.length <= 18 ? stem : `第${String(indexZeroBased + 1).padStart(2, '0')}集`,
      subLabel,
    };
  }

  // Single movie file: keep clean edition title without release-group noise
  const cleanMovieName = stem
    .replace(/\b(2160p|1080p|WEB-DL|BluRay|REMUX|x264|x265|H264|H265|HEVC|AAC|DDP5\.1|Atmos)[\w.-]*/gi, '')
    .replace(/[._]+/g, ' ')
    .trim();

  return {
    name: cleanMovieName.slice(0, 24) || '正片',
    subLabel,
  };
}

function mergeCookies(baseCookie: string, extraCookie: string): string {
  const map = new Map<string, string>();
  for (const raw of [baseCookie, extraCookie]) {
    for (const part of (raw || '').split(';')) {
      const eq = part.indexOf('=');
      if (eq > 0) {
        const k = part.slice(0, eq).trim();
        const v = part.slice(eq + 1).trim();
        if (k && v) map.set(k, v);
      }
    }
  }
  return Array.from(map.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join('; ');
}

function stripCookieKey(rawCookie: string, keyToRemove: string): string {
  return (rawCookie || '')
    .split(';')
    .map((p) => p.trim())
    .filter((p) => p && !p.toLowerCase().startsWith(`${keyToRemove.toLowerCase()}=`))
    .join('; ');
}

export function compactCloudCookieForUrl(rawCookie: string | undefined): string | undefined {
  if (!rawCookie) return undefined;
  const trimmed = rawCookie.trim();
  if (!trimmed) return undefined;
  if (trimmed.length <= 1600) return trimmed;

  const BLOAT_COOKIE_RE =
    /^(?:_ga|_gid|_gat|Hm_lvt_|Hm_lpvt_|isg|tfstk|l|cna|xlly_s|__itrace|BIDUPSID|PSTM|H_PS_PSSID|bdorz_)/i;
  const PRIORITY_AUTH_RE =
    /^(?:__pus|__puus|__pugs|_UP_A4A_11_|_UP_D_|_UP_F7E_8D_|__kp|__kps|__ktd|__uid|Video-Auth|Ctoken|BDUSS|BDUSS_BFESS|STOKEN|BDCLND|PANPSC|BAIDUID|BAIDUID_BFESS)$/i;

  const priorityPairs: string[] = [];
  const otherPairs: string[] = [];
  for (const part of trimmed.split(';')) {
    const clean = part.trim();
    const eq = clean.indexOf('=');
    if (eq <= 0) continue;
    const key = clean.slice(0, eq).trim();
    if (BLOAT_COOKIE_RE.test(key)) continue;
    if (PRIORITY_AUTH_RE.test(key)) {
      priorityPairs.push(clean);
    } else {
      otherPairs.push(clean);
    }
  }

  const out = [...priorityPairs];
  let totalLen = out.join('; ').length;
  for (const extra of otherPairs) {
    if (totalLen + extra.length + 2 > 2600) break;
    out.push(extra);
    totalLen += extra.length + 2;
  }
  return out.join('; ') || trimmed;
}

function syncRotatedDriveCookie(
  provider: 'quark' | 'uc',
  currentCookie: string,
  res: Response | null | undefined
): string {
  if (!res) return currentCookie;
  const setCk = res.headers.get('X-TVBox-Set-Cookie') || '';
  if (!setCk) return currentCookie;
  if (!/(?:__puus|__pus|__pugs|_UP_A4A_11_|_UP_D_|Video-Auth|Ctoken)=/i.test(setCk)) return currentCookie;
  const next = mergeCookies(currentCookie, setCk);
  if (next && next !== currentCookie) {
    if (provider === 'quark') saveCloudCredentials({ quarkCookie: next });
    else saveCloudCredentials({ ucCookie: next });
  }
  return next || currentCookie;
}

export function rewriteHlsManifestWithProxy(
  manifestText: string,
  manifestUrl: string,
  proxyOpts: {
    ua?: string;
    referer?: string;
    origin?: string;
    cookie?: string;
    stripTs?: boolean;
    skipLocalhost?: boolean;
    enablePrefetchPlan?: boolean;
    isCloud?: boolean;
  }
): string {
  const safeCookie = compactCloudCookieForUrl(proxyOpts.cookie);
  const resolveAbs = (rawUri: string): string => {
    const clean = rawUri.trim();
    if (!clean || clean.startsWith('data:') || clean.startsWith('blob:')) return clean;
    try {
      return new URL(clean, manifestUrl).toString();
    } catch {
      return clean;
    }
  };

  const lines = manifestText.split(/\r?\n/);
  const isMasterPlaylist = manifestText.includes('#EXT-X-STREAM-INF');
  const effectiveStripTs = Boolean(proxyOpts.stripTs) && !isMasterPlaylist;
  const mediaSegments: string[] = [];
  if (proxyOpts.enablePrefetchPlan && !isMasterPlaylist) {
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith('#')) continue;
      const absUrl = resolveAbs(trimmed);
      if (absUrl && !absUrl.startsWith('data:') && !absUrl.startsWith('blob:')) {
        mediaSegments.push(absUrl);
      }
    }
  }

  const planId =
    proxyOpts.enablePrefetchPlan && !isMasterPlaylist && mediaSegments.length >= 2
      ? registerHlsSegmentPrefetchPlan(mediaSegments, {
          ua: proxyOpts.ua,
          referer: proxyOpts.referer,
          origin: proxyOpts.origin,
          cookie: safeCookie,
          stripTs: effectiveStripTs,
          isCloud: proxyOpts.isCloud,
        })
      : null;

  const toProxied = (
    rawUri: string,
    seqIdx?: number,
    isTagUri = false,
    isPlaylistHint = false
  ): string => {
    const clean = rawUri.trim();
    if (!clean || clean.startsWith('data:') || clean.startsWith('blob:')) return clean;
    const absUrl = resolveAbs(clean);
    if (
      proxyOpts.skipLocalhost &&
      (absUrl.includes('://127.0.0.1:') || absUrl.includes('://localhost:'))
    ) {
      return absUrl;
    }
    const isChildPlaylist = isPlaylistHint || /\.m3u8(?:\?|#|$)/i.test(absUrl);
    const isSubtitleSeg = /\.(?:vtt|webvtt|srt|ass|ssa)(?:\?|#|$)/i.test(absUrl);
    const proxied = buildProxiedUrl(absUrl, {
      ua: proxyOpts.ua,
      referer: proxyOpts.referer,
      origin: proxyOpts.origin,
      cookie: safeCookie,
      isMediaStream: !isTagUri && !isChildPlaylist,
      isCloudNetdisk: Boolean(proxyOpts.isCloud),
      stripTs: isTagUri || isChildPlaylist || isSubtitleSeg ? false : effectiveStripTs,
      rewriteM3u8: isChildPlaylist,
      hlsPlanId: !isTagUri && !isChildPlaylist && planId && typeof seqIdx === 'number' ? planId : undefined,
      hlsSeq: !isTagUri && !isChildPlaylist && planId && typeof seqIdx === 'number' ? seqIdx : undefined,
    });
    return toAbsoluteProxyUrl(proxied);
  };

  let mediaSeqCursor = 0;
  return lines
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith('#')) {
        if (!trimmed.includes('URI="')) return line;
        const isMediaRenditionTag = trimmed.startsWith('#EXT-X-MEDIA:');
        return line.replace(/URI="([^"]+)"/g, (_full, uriVal: string) => {
          return `URI="${toProxied(uriVal, undefined, true, isMediaRenditionTag)}"`;
        });
      }
      const idx = mediaSeqCursor++;
      return toProxied(trimmed, idx, false, isMasterPlaylist);
    })
    .join('\n');
}

export function extractQuarkPwdId(shareUrl: string): { pwdId: string; passcode: string } | null {
  const clean = (shareUrl || '').split('#')[0];
  const m = clean.match(/pan\.q(?:ua|oa)rk\.cn\/s\/([a-zA-Z0-9]+)/i);
  if (!m) return null;
  const pwdMatch = shareUrl.match(/[?&](?:pwd|passcode|password)=([a-zA-Z0-9]+)/i);
  return {
    pwdId: m[1],
    passcode: pwdMatch?.[1] || '',
  };
}

export function extractUcPwdId(shareUrl: string): { pwdId: string; passcode: string } | null {
  const clean = (shareUrl || '').split('#')[0];
  const m = clean.match(/(?:drive|fast)\.uc\.cn\/s\/([a-zA-Z0-9]+)/i);
  if (!m) return null;
  const pwdMatch = shareUrl.match(/[?&](?:pwd|passcode|password)=([a-zA-Z0-9]+)/i);
  return {
    pwdId: m[1],
    passcode: pwdMatch?.[1] || '',
  };
}

export function extractBaiduSurl(
  shareUrl: string
): { fullKey: string; surlNo1: string; passcode: string } | null {
  const clean = (shareUrl || '').split('#')[0];
  let rawKey = '';
  const pathMatch = clean.match(/(?:pan|yun)\.baidu\.com\/s\/([A-Za-z0-9_-]+)/i);
  if (pathMatch) {
    rawKey = pathMatch[1];
  } else {
    const initMatch = clean.match(
      /(?:pan|yun)\.baidu\.com\/share\/init\?[^#\s]*surl=([A-Za-z0-9_-]+)/i
    );
    if (initMatch) {
      rawKey = initMatch[1];
    }
  }
  if (!rawKey) return null;

  const fullKey = rawKey.startsWith('1') ? rawKey : `1${rawKey}`;
  const surlNo1 = rawKey.startsWith('1') ? rawKey.slice(1) : rawKey;
  const pwdMatch = shareUrl.match(/[?&](?:pwd|passcode|password)=([A-Za-z0-9]{4})/i);
  return {
    fullKey,
    surlNo1,
    passcode: pwdMatch?.[1] || '',
  };
}

export function extractAliShareId(shareUrl: string): { shareId: string; sharePwd: string } | null {
  const clean = (shareUrl || '').split('#')[0];
  const m = clean.match(/(?:alipan\.com|aliyundrive\.com)\/s\/([A-Za-z0-9]+)/i);
  if (!m) return null;
  const pwdMatch = shareUrl.match(/[?&](?:pwd|passcode|password)=([A-Za-z0-9]+)/i);
  return {
    shareId: m[1],
    sharePwd: pwdMatch?.[1] || '',
  };
}

export function extractPan123ShareKey(
  shareUrl: string
): { shareKey: string; sharePwd: string } | null {
  const clean = (shareUrl || '').split('#')[0];
  const m = clean.match(
    /(?:123pan\.(?:com|cn)|123\d{3}\.com)\/s\/([A-Za-z0-9_-]+)/i
  );
  if (!m) return null;
  let shareKey = m[1];
  let sharePwd = '';
  const pwdMatch = shareUrl.match(/[?&](?:pwd|passcode|password)=([A-Za-z0-9]{4,12})/i);
  if (pwdMatch?.[1]) {
    sharePwd = pwdMatch[1];
  } else {
    // Some Wogg links format 123pan keys with a trailing `-pwd` (e.g. `xxxx-yyyy-zzzz`)
    const parts = shareKey.split('-');
    if (parts.length >= 3 && parts[parts.length - 1].length === 4) {
      sharePwd = parts.pop() || '';
      shareKey = parts.join('-');
    }
  }
  return { shareKey, sharePwd };
}

interface GenericVideoFile {
  id: string;
  fileName: string;
  folderLabel?: string;
  sizeBytes: number;
}

function computeQualityFolderRank(folderLabel: string, fileName: string): number {
  const combined = `${folderLabel} ${fileName}`;
  if (/4k|2160p|uhd|杜比|臻彩|高码/i.test(combined)) return 0;
  if (/1080p|fhd|蓝光/i.test(combined)) return 1;
  return 2;
}

function sortGenericVideoFiles<T extends GenericVideoFile>(entries: T[]): T[] {
  const distinctFolders = new Set(entries.map((e) => e.folderLabel || ''));
  const hasMultipleFolders = distinctFolders.size > 1;

  return [...entries].sort((a, b) => {
    if (hasMultipleFolders) {
      const rankA = computeQualityFolderRank(a.folderLabel || '', a.fileName);
      const rankB = computeQualityFolderRank(b.folderLabel || '', b.fileName);
      if (rankA !== rankB) return rankA - rankB;
      const folderCmp = (a.folderLabel || '').localeCompare(b.folderLabel || '', 'zh-CN', {
        numeric: true,
      });
      if (folderCmp !== 0) return folderCmp;
    }
    return a.fileName.localeCompare(b.fileName, 'zh-CN', { numeric: true });
  });
}

function pruneTrailerNoise<T extends { fileName: string; sizeBytes: number }>(items: T[]): T[] {
  if (items.length <= 1) return items;
  const mainItems = items.filter(
    (x) => !(x.sizeBytes > 0 && x.sizeBytes < 20 * 1024 * 1024 && TRAILER_FILE_RE.test(x.fileName))
  );
  return mainItems.length > 0 ? mainItems : items;
}

interface ClouddriveShareEntry {
  fid: string;
  file_name: string;
  dir?: boolean;
  file?: boolean;
  file_type?: number;
  size?: number;
  share_fid_token?: string;
  pdir_fid?: string;
  parentFid?: string;
  folderLabel?: string;
}

function isClouddriveFolder(entry: ClouddriveShareEntry): boolean {
  if (typeof entry.dir === 'boolean') return entry.dir;
  if (typeof entry.file === 'boolean') return !entry.file;
  return false;
}

async function requestQuarkStokenDetailed(
  pwdId: string,
  passcode: string,
  cookie?: string
): Promise<{ stoken: string; code?: number; message?: string; cookie?: string }> {
  const tokenUrl = new URL('share/sharepage/token', QUARK_DRIVE_BASE);
  tokenUrl.searchParams.set('pr', 'ucpro');
  tokenUrl.searchParams.set('fr', 'pc');

  const tryFetch = async (
    ck?: string
  ): Promise<{ stoken: string; code?: number; message?: string; cookie?: string }> => {
    const tokenRes = await proxyFetch(tokenUrl.toString(), {
      method: 'POST',
      ua: QUARK_CLIENT_UA,
      origin: QUARK_ORIGIN,
      referer: QUARK_REFERER,
      cookie: ck,
      captureCookies: Boolean(ck),
      contentType: 'application/json',
      body: JSON.stringify({
        pwd_id: pwdId,
        passcode,
        support_visit_limit_private_share: true,
      }),
    });
    const nextCookie = ck ? syncRotatedDriveCookie('quark', ck, tokenRes) : undefined;
    const tokenJson = (await tokenRes.json().catch(() => ({}))) as {
      code?: number;
      message?: string;
      data?: { stoken?: string };
    };
    return {
      stoken: tokenJson.data?.stoken || '',
      code: tokenJson.code,
      message: tokenJson.message,
      cookie: nextCookie,
    };
  };

  const primary = await tryFetch(cookie);
  if (primary.stoken || !cookie || isCloudShareDead(primary.code, primary.message)) return primary;
  const fallback = await tryFetch(undefined);
  return fallback.stoken ? { ...fallback, cookie: primary.cookie || cookie } : primary;
}

async function requestQuarkStoken(
  pwdId: string,
  passcode: string,
  cookie?: string
): Promise<string> {
  const res = await requestQuarkStokenDetailed(pwdId, passcode, cookie);
  return res.stoken;
}

async function refreshQuarkShareFileToken(
  pwdId: string,
  stoken: string,
  targetFid: string,
  sharePdirFid: string,
  fileName: string,
  cookie?: string
): Promise<{ fid: string; fidToken: string; parentFid: string; isOwner: boolean } | null> {
  const discoveredFidTokens = new Map<string, string>();
  const visitedDirFids = new Set<string>();
  let foundByName: { fid: string; fidToken: string; parentFid: string; isOwner: boolean } | null =
    null;

  const inspectList = (
    list: ClouddriveShareEntry[],
    dirFid: string,
    isOwner: boolean
  ): {
    exact: { fid: string; fidToken: string; parentFid: string; isOwner: boolean } | null;
    subDirs: string[];
  } => {
    const subDirs: string[] = [];
    let exact: { fid: string; fidToken: string; parentFid: string; isOwner: boolean } | null = null;
    for (const entry of list) {
      if (isClouddriveFolder(entry)) {
        if (entry.fid && !visitedDirFids.has(entry.fid) && !EXTRAS_DIR_RE.test(entry.file_name.trim())) {
          subDirs.push(entry.fid);
        }
        continue;
      }
      if (entry.fid && entry.share_fid_token) {
        discoveredFidTokens.set(entry.fid, entry.share_fid_token);
      }
      if (entry.fid === targetFid) {
        exact = {
          fid: entry.fid,
          fidToken: entry.share_fid_token || '',
          parentFid: entry.parentFid || dirFid || '0',
          isOwner,
        };
      } else if (!foundByName && fileName && entry.file_name === fileName) {
        foundByName = {
          fid: entry.fid,
          fidToken: entry.share_fid_token || '',
          parentFid: entry.parentFid || dirFid || '0',
          isOwner,
        };
      }
    }
    return { exact, subDirs };
  };

  const initialDir = sharePdirFid || '0';
  visitedDirFids.add(initialDir);
  let firstRes = await fetchQuarkShareDir(pwdId, stoken, initialDir, '', cookie).catch(() => ({
    isOwner: false,
    list: [] as ClouddriveShareEntry[],
  }));
  if (firstRes.list.length === 0 && cookie) {
    const anonFirst = await fetchQuarkShareDir(pwdId, stoken, initialDir, '', undefined).catch(() => ({
      isOwner: false,
      list: [] as ClouddriveShareEntry[],
    }));
    if (anonFirst.list.length > 0) firstRes = anonFirst;
  }
  const firstInspect = inspectList(firstRes.list, initialDir, firstRes.isOwner);
  if (firstInspect.exact) {
    setFreshShareSession('quark', pwdId, stoken, discoveredFidTokens);
    return firstInspect.exact;
  }

  let currentDirs = initialDir === '0' ? firstInspect.subDirs : ['0', ...firstInspect.subDirs];
  let visitedExtra = 0;
  const MAX_EXTRA_DIRS = 24;

  for (let depth = 0; depth < 4 && currentDirs.length > 0 && visitedExtra < MAX_EXTRA_DIRS; depth++) {
    const batch = currentDirs
      .filter((d) => d && !visitedDirFids.has(d))
      .slice(0, MAX_EXTRA_DIRS - visitedExtra);
    if (batch.length === 0) break;
    batch.forEach((d) => visitedDirFids.add(d));
    visitedExtra += batch.length;

    const results = await Promise.all(
      batch.map(async (dirFid) => {
        let res = await fetchQuarkShareDir(pwdId, stoken, dirFid, '', cookie).catch(() => ({
          isOwner: false,
          list: [] as ClouddriveShareEntry[],
        }));
        if (res.list.length === 0 && cookie) {
          const anonRes = await fetchQuarkShareDir(pwdId, stoken, dirFid, '', undefined).catch(() => ({
            isOwner: false,
            list: [] as ClouddriveShareEntry[],
          }));
          if (anonRes.list.length > 0) res = anonRes;
        }
        return { dirFid, res };
      })
    );

    const nextDirs: string[] = [];
    for (const { dirFid, res } of results) {
      const inspected = inspectList(res.list, dirFid, res.isOwner);
      if (inspected.exact) {
        setFreshShareSession('quark', pwdId, stoken, discoveredFidTokens);
        return inspected.exact;
      }
      nextDirs.push(...inspected.subDirs);
    }
    currentDirs = nextDirs;
  }

  setFreshShareSession('quark', pwdId, stoken, discoveredFidTokens);
  return foundByName;
}

async function fetchQuarkShareDir(
  pwdId: string,
  stoken: string,
  pdirFid: string,
  folderLabel: string,
  cookie?: string
): Promise<{ isOwner: boolean; list: ClouddriveShareEntry[] }> {
  const combined: ClouddriveShareEntry[] = [];
  let isOwner = false;

  for (let page = 1; page <= 3; page++) {
    const detailUrl = new URL('share/sharepage/detail', QUARK_DRIVE_BASE);
    detailUrl.searchParams.set('pr', 'ucpro');
    detailUrl.searchParams.set('fr', 'pc');
    detailUrl.searchParams.set('pwd_id', pwdId);
    detailUrl.searchParams.set('stoken', stoken);
    detailUrl.searchParams.set('pdir_fid', pdirFid);
    detailUrl.searchParams.set('force', '0');
    detailUrl.searchParams.set('_page', String(page));
    detailUrl.searchParams.set('_size', '100');
    detailUrl.searchParams.set('_sort', 'file_type:asc,file_name:asc');

    const detailRes = await proxyFetch(detailUrl.toString(), {
      ua: QUARK_CLIENT_UA,
      origin: QUARK_ORIGIN,
      referer: QUARK_REFERER,
      cookie: cookie || undefined,
    });
    const detailJson = (await detailRes.json().catch(() => ({}))) as {
      data?: {
        is_owner?: number;
        list?: ClouddriveShareEntry[];
      };
    };

    if (detailJson.data?.is_owner === 1) isOwner = true;
    const pageList = (detailJson.data?.list || []).map((item) => ({
      ...item,
      // When listing share root (`pdirFid === '0'`), Quark returns the sharer's private parent
      // directory fid in `item.pdir_fid`, which causes HTTP 404 code 41038 ("文件没有被分享") if
      // later queried via `share/sharepage/detail` or `save`. Always anchor root entries to `'0'`.
      parentFid: pdirFid === '0' ? '0' : item.pdir_fid || pdirFid,
      folderLabel,
    }));
    combined.push(...pageList);
    if (pageList.length < 100) break;
  }

  return { isOwner, list: combined };
}

export async function listQuarkShareEpisodes(shareUrl: string): Promise<VodEpisode[]> {
  const parsed = extractQuarkPwdId(shareUrl);
  if (!parsed) return [];
  if (parsed.passcode) {
    rememberSharePasscode('quark', parsed.pwdId, parsed.passcode);
  }
  const creds = getCloudCredentials();
  const cookie = creds.quarkCookie.trim() || undefined;
  const authed = Boolean(cookie);

  const stoken = await requestQuarkStoken(parsed.pwdId, parsed.passcode, cookie);
  if (!stoken) return [];

  let isOwner = false;
  const collectedMap = new Map<string, ClouddriveShareEntry>();
  const subtitlesMap = new Map<string, ShareSubtitleEntry>();
  let currentLevel: Array<{ fid: string; label: string }> = [{ fid: '0', label: '' }];
  let visitedDirs = 0;
  const MAX_DIRS = 18;
  const MAX_DEPTH = 4;

  for (let depth = 0; depth < MAX_DEPTH && currentLevel.length > 0; depth++) {
    const batch = currentLevel.slice(0, Math.max(0, MAX_DIRS - visitedDirs));
    if (batch.length === 0) break;
    visitedDirs += batch.length;

    const dirResults = await Promise.all(
      batch.map((dir) =>
        fetchQuarkShareDir(parsed.pwdId, stoken, dir.fid, dir.label, cookie).catch(() => ({
          isOwner: false,
          list: [] as ClouddriveShareEntry[],
        }))
      )
    );

    const nextLevel: Array<{ fid: string; label: string }> = [];
    for (const res of dirResults) {
      if (res.isOwner) isOwner = true;
      for (const entry of res.list) {
        if (isClouddriveFolder(entry)) {
          if (!EXTRAS_DIR_RE.test(entry.file_name.trim())) {
            nextLevel.push({ fid: entry.fid, label: entry.file_name.trim() });
          }
        } else if (VIDEO_EXT_RE.test(entry.file_name)) {
          collectedMap.set(entry.fid, entry);
        } else if (SUBTITLE_EXT_RE.test(entry.file_name)) {
          subtitlesMap.set(entry.fid, {
            fileId: entry.fid,
            fileName: entry.file_name,
            fidToken: entry.share_fid_token,
            pdirFid: entry.parentFid || '0',
            folderLabel: entry.folderLabel,
            size: Number(entry.size || 0),
          });
        }
      }
    }
    currentLevel = nextLevel;
  }

  const fidTokenMap = new Map<string, string>();
  for (const entry of collectedMap.values()) {
    if (entry.fid && entry.share_fid_token) {
      fidTokenMap.set(entry.fid, entry.share_fid_token);
    }
  }
  for (const sub of subtitlesMap.values()) {
    if (sub.fileId && sub.fidToken) {
      fidTokenMap.set(sub.fileId, sub.fidToken);
    }
  }
  setFreshShareSession('quark', parsed.pwdId, stoken, fidTokenMap);

  const normalized = pruneTrailerNoise(
    Array.from(collectedMap.values()).map((entry) => ({
      entry,
      id: entry.fid,
      fileName: entry.file_name,
      folderLabel: entry.folderLabel,
      sizeBytes: Number(entry.size || 0),
    }))
  );

  const sorted = sortGenericVideoFiles(normalized);
  setShareSubtitlesCache('quark', parsed.pwdId, sorted.length, Array.from(subtitlesMap.values()));

  return sorted.map((item, idx) => {
    const f = item.entry;
    const { name, subLabel } = formatEpisodeLabelAndSub(
      f.file_name,
      f.folderLabel,
      f.size,
      sorted.length,
      idx
    );
    return {
      name,
      subLabel,
      url: isOwner
        ? `nd:quark:direct:${f.fid}:${encodeURIComponent(f.file_name)}`
        : `nd:quark:file:${parsed.pwdId}:${encodeURIComponent(stoken)}:${f.fid}:${encodeURIComponent(f.share_fid_token || '')}:${encodeURIComponent(f.parentFid || '0')}:${encodeURIComponent(f.file_name)}`,
      is4K:
        /4k|2160p|uhd|hdr|dv|臻彩|杜比/i.test(`${f.folderLabel || ''} ${f.file_name}`) ||
        Number(f.size || 0) > 2.2e9,
      isMkv: /\.mkv$/i.test(f.file_name),
      netdiskType: 'quark',
      requiresAuth: !authed,
    };
  });
}

async function fetchUcShareDir(
  pwdId: string,
  stoken: string,
  pdirFid: string,
  folderLabel: string,
  cookie?: string
): Promise<ClouddriveShareEntry[]> {
  const combined: ClouddriveShareEntry[] = [];
  for (let page = 1; page <= 3; page++) {
    const detailUrl = new URL('/1/clouddrive/share/sharepage/detail', UC_PC_API_BASE);
    detailUrl.searchParams.set('pr', 'UCBrowser');
    detailUrl.searchParams.set('fr', 'pc');
    detailUrl.searchParams.set('pwd_id', pwdId);
    detailUrl.searchParams.set('stoken', stoken);
    detailUrl.searchParams.set('pdir_fid', pdirFid);
    detailUrl.searchParams.set('_page', String(page));
    detailUrl.searchParams.set('_size', '100');
    detailUrl.searchParams.set('_sort', 'file_type:asc,file_name:asc');

    const res = await proxyFetch(detailUrl.toString(), {
      ua: UC_PC_UA,
      origin: UC_DRIVE_ORIGIN,
      referer: UC_DRIVE_REFERER,
      cookie,
    });
    const json = (await res.json().catch(() => ({}))) as {
      data?: { list?: ClouddriveShareEntry[] };
    };
    const pageList = (json.data?.list || []).map((item) => ({
      ...item,
      parentFid: pdirFid === '0' ? '0' : item.pdir_fid || pdirFid,
      folderLabel,
    }));
    combined.push(...pageList);
    if (pageList.length < 100) break;
  }
  return combined;
}

async function requestUcStokenDetailed(
  pwdId: string,
  passcode: string,
  cookie?: string
): Promise<{ stoken: string; code?: number; message?: string; cookie?: string }> {
  const tokenUrl = new URL('/1/clouddrive/share/sharepage/token', UC_PC_API_BASE);
  tokenUrl.searchParams.set('pr', 'UCBrowser');
  tokenUrl.searchParams.set('fr', 'pc');

  const fetchToken = async (
    ck?: string
  ): Promise<{ stoken: string; code?: number; message?: string; cookie?: string }> => {
    const tokenRes = await proxyFetch(tokenUrl.toString(), {
      method: 'POST',
      ua: UC_PC_UA,
      origin: UC_DRIVE_ORIGIN,
      referer: UC_DRIVE_REFERER,
      cookie: ck,
      captureCookies: Boolean(ck),
      contentType: 'application/json',
      body: JSON.stringify({
        pwd_id: pwdId,
        passcode,
      }),
    });
    const nextCookie = ck ? syncRotatedDriveCookie('uc', ck, tokenRes) : undefined;
    const tokenJson = (await tokenRes.json().catch(() => ({}))) as {
      code?: number;
      message?: string;
      data?: { stoken?: string };
    };
    return {
      stoken: tokenJson.data?.stoken || '',
      code: tokenJson.code,
      message: tokenJson.message,
      cookie: nextCookie,
    };
  };

  const primary = await fetchToken(cookie);
  if (primary.stoken || !cookie || isCloudShareDead(primary.code, primary.message)) return primary;
  const fallback = await fetchToken(undefined);
  return fallback.stoken ? { ...fallback, cookie: primary.cookie || cookie } : primary;
}

async function refreshUcShareFileToken(
  pwdId: string,
  stoken: string,
  targetFid: string,
  sharePdirFid: string,
  fileName: string,
  cookie?: string
): Promise<{ fid: string; fidToken: string; parentFid: string } | null> {
  const discoveredFidTokens = new Map<string, string>();
  const visitedDirFids = new Set<string>();
  let foundByName: { fid: string; fidToken: string; parentFid: string } | null = null;

  const inspectList = (
    list: ClouddriveShareEntry[],
    dirFid: string
  ): {
    exact: { fid: string; fidToken: string; parentFid: string } | null;
    subDirs: string[];
  } => {
    const subDirs: string[] = [];
    let exact: { fid: string; fidToken: string; parentFid: string } | null = null;
    for (const entry of list) {
      if (isClouddriveFolder(entry)) {
        if (entry.fid && !visitedDirFids.has(entry.fid) && !EXTRAS_DIR_RE.test(entry.file_name.trim())) {
          subDirs.push(entry.fid);
        }
        continue;
      }
      if (entry.fid && entry.share_fid_token) {
        discoveredFidTokens.set(entry.fid, entry.share_fid_token);
      }
      if (entry.fid === targetFid) {
        exact = {
          fid: entry.fid,
          fidToken: entry.share_fid_token || '',
          parentFid: entry.parentFid || dirFid || '0',
        };
      } else if (!foundByName && fileName && entry.file_name === fileName) {
        foundByName = {
          fid: entry.fid,
          fidToken: entry.share_fid_token || '',
          parentFid: entry.parentFid || dirFid || '0',
        };
      }
    }
    return { exact, subDirs };
  };

  const initialDir = sharePdirFid || '0';
  visitedDirFids.add(initialDir);
  const firstList = await fetchUcShareDir(pwdId, stoken, initialDir, '', cookie).catch(
    () => [] as ClouddriveShareEntry[]
  );
  const firstInspect = inspectList(firstList, initialDir);
  if (firstInspect.exact) {
    setFreshShareSession('uc', pwdId, stoken, discoveredFidTokens);
    return firstInspect.exact;
  }

  let currentDirs = initialDir === '0' ? firstInspect.subDirs : ['0', ...firstInspect.subDirs];
  let visitedExtra = 0;
  const MAX_EXTRA_DIRS = 24;

  for (let depth = 0; depth < 4 && currentDirs.length > 0 && visitedExtra < MAX_EXTRA_DIRS; depth++) {
    const batch = currentDirs
      .filter((d) => d && !visitedDirFids.has(d))
      .slice(0, MAX_EXTRA_DIRS - visitedExtra);
    if (batch.length === 0) break;
    batch.forEach((d) => visitedDirFids.add(d));
    visitedExtra += batch.length;

    const results = await Promise.all(
      batch.map((dirFid) =>
        fetchUcShareDir(pwdId, stoken, dirFid, '', cookie)
          .then((list) => ({ dirFid, list }))
          .catch(() => ({ dirFid, list: [] as ClouddriveShareEntry[] }))
      )
    );

    const nextDirs: string[] = [];
    for (const { dirFid, list } of results) {
      const inspected = inspectList(list, dirFid);
      if (inspected.exact) {
        setFreshShareSession('uc', pwdId, stoken, discoveredFidTokens);
        return inspected.exact;
      }
      nextDirs.push(...inspected.subDirs);
    }
    currentDirs = nextDirs;
  }

  setFreshShareSession('uc', pwdId, stoken, discoveredFidTokens);
  return foundByName;
}

export async function listUcShareEpisodes(shareUrl: string): Promise<VodEpisode[]> {
  const parsed = extractUcPwdId(shareUrl);
  if (!parsed) return [];
  if (parsed.passcode) {
    rememberSharePasscode('uc', parsed.pwdId, parsed.passcode);
  }
  const cookie = getCloudCredentials().ucCookie.trim() || undefined;
  const authed = Boolean(cookie);

  const tokenRes = await requestUcStokenDetailed(parsed.pwdId, parsed.passcode, cookie);
  const stoken = tokenRes.stoken;
  if (!stoken) return [];

  const collectedMap = new Map<string, ClouddriveShareEntry>();
  const subtitlesMap = new Map<string, ShareSubtitleEntry>();
  let currentLevel: Array<{ fid: string; label: string }> = [{ fid: '0', label: '' }];
  let visitedDirs = 0;
  const MAX_DIRS = 16;
  const MAX_DEPTH = 4;

  for (let depth = 0; depth < MAX_DEPTH && currentLevel.length > 0; depth++) {
    const batch = currentLevel.slice(0, Math.max(0, MAX_DIRS - visitedDirs));
    if (batch.length === 0) break;
    visitedDirs += batch.length;

    const lists = await Promise.all(
      batch.map((dir) =>
        fetchUcShareDir(parsed.pwdId, stoken, dir.fid, dir.label, cookie).catch(
          () => [] as ClouddriveShareEntry[]
        )
      )
    );

    const nextLevel: Array<{ fid: string; label: string }> = [];
    for (const list of lists) {
      for (const entry of list) {
        if (isClouddriveFolder(entry)) {
          if (!EXTRAS_DIR_RE.test(entry.file_name.trim())) {
            nextLevel.push({ fid: entry.fid, label: entry.file_name.trim() });
          }
        } else if (VIDEO_EXT_RE.test(entry.file_name)) {
          collectedMap.set(entry.fid, entry);
        } else if (SUBTITLE_EXT_RE.test(entry.file_name)) {
          subtitlesMap.set(entry.fid, {
            fileId: entry.fid,
            fileName: entry.file_name,
            fidToken: entry.share_fid_token,
            pdirFid: entry.parentFid || '0',
            folderLabel: entry.folderLabel,
            size: Number(entry.size || 0),
          });
        }
      }
    }
    currentLevel = nextLevel;
  }

  const fidTokenMap = new Map<string, string>();
  for (const entry of collectedMap.values()) {
    if (entry.fid && entry.share_fid_token) {
      fidTokenMap.set(entry.fid, entry.share_fid_token);
    }
  }
  for (const sub of subtitlesMap.values()) {
    if (sub.fileId && sub.fidToken) {
      fidTokenMap.set(sub.fileId, sub.fidToken);
    }
  }
  setFreshShareSession('uc', parsed.pwdId, stoken, fidTokenMap);

  const normalized = pruneTrailerNoise(
    Array.from(collectedMap.values()).map((entry) => ({
      entry,
      id: entry.fid,
      fileName: entry.file_name,
      folderLabel: entry.folderLabel,
      sizeBytes: Number(entry.size || 0),
    }))
  );

  const sorted = sortGenericVideoFiles(normalized);
  setShareSubtitlesCache('uc', parsed.pwdId, sorted.length, Array.from(subtitlesMap.values()));

  return sorted.map((item, idx) => {
    const f = item.entry;
    const { name, subLabel } = formatEpisodeLabelAndSub(
      f.file_name,
      f.folderLabel,
      f.size,
      sorted.length,
      idx
    );
    return {
      name,
      subLabel,
      url: `nd:uc:file:${parsed.pwdId}:${encodeURIComponent(stoken)}:${f.fid}:${encodeURIComponent(f.share_fid_token || '')}:${encodeURIComponent(f.parentFid || '0')}:${encodeURIComponent(f.file_name)}`,
      is4K:
        /4k|2160p|uhd|hdr|dv|臻彩|杜比/i.test(`${f.folderLabel || ''} ${f.file_name}`) ||
        Number(f.size || 0) > 2.2e9,
      isMkv: /\.mkv$/i.test(f.file_name),
      netdiskType: 'uc',
      requiresAuth: !authed,
    };
  });
}

interface BaiduShareEntry {
  fs_id: string | number;
  server_filename: string;
  size?: number | string;
  isdir?: number | string;
  path?: string;
  folderLabel?: string;
}

function parseEmbeddedBaiduEntriesFromHtml(html: string): BaiduShareEntry[] {
  if (!html) return [];
  const entries: BaiduShareEntry[] = [];
  const listMatch = html.match(/"file_list"\s*:\s*(\[\s*\{[\s\S]*?\}\s*\])/);
  if (listMatch?.[1]) {
    try {
      const parsed = JSON.parse(listMatch[1]) as BaiduShareEntry[];
      if (Array.isArray(parsed)) entries.push(...parsed);
    } catch {
      // ignore malformed JSON snippet
    }
  }
  return entries;
}

async function ensureBaiduShareCookie(
  surlNo1: string,
  fullKey: string,
  passcode: string,
  baseCookie: string
): Promise<{
  cookie: string;
  referer: string;
  randsk: string;
  shareId: string;
  uk: string;
  verifyErrno: number;
  shareDead: boolean;
  embeddedList: BaiduShareEntry[];
}> {
  const referer = new URL(`/s/${fullKey}`, BAIDU_PAN_REF_URL).toString();
  let workingCookie = stripCookieKey(baseCookie, 'BDCLND');
  let verifyErrno = 0;
  let randsk = '';
  let shareId = '';
  let uk = '';
  let embeddedList: BaiduShareEntry[] = [];

  // Step 1: Bootstrap share page to capture BAIDUID + PANPSC and inspect share liveness / HTML metadata
  try {
    const bootRes = await proxyFetch(referer, {
      ua: BROWSER_HTML_UA,
      cookie: workingCookie || undefined,
      captureCookies: true,
    });
    const bootCookies = bootRes.headers.get('X-TVBox-Set-Cookie') || '';
    if (bootCookies) {
      workingCookie = mergeCookies(workingCookie, bootCookies);
    }
    const bootHtml = await bootRes.text().catch(() => '');
    if (
      /啊哦，你来晚了|分享的文件已经被取消|此链接分享内容可能因为涉及侵权|分享已过期|链接不存在/i.test(
        bootHtml
      )
    ) {
      return {
        cookie: workingCookie,
        referer,
        randsk: '',
        shareId: '',
        uk: '',
        verifyErrno: -1,
        shareDead: true,
        embeddedList: [],
      };
    }
    const sidMatch =
      bootHtml.match(/"shareid"\s*:\s*"?(\d+)"?/i) ||
      bootHtml.match(/SHARE_ID\s*=\s*["']?(\d+)/i);
    const ukMatch =
      bootHtml.match(/"(?:share_)?uk"\s*:\s*"?(\d+)"?/i) ||
      bootHtml.match(/SHARE_UK\s*=\s*["']?(\d+)/i);
    if (sidMatch?.[1]) shareId = sidMatch[1];
    if (ukMatch?.[1]) uk = ukMatch[1];
    embeddedList = parseEmbeddedBaiduEntriesFromHtml(bootHtml);
  } catch {
    // ignore bootstrap network hiccup
  }

  // Step 2: Verify passcode (surl MUST omit leading '1') and inject encoded BDCLND cookie
  if (passcode) {
    const verifyUrl = new URL('/share/verify', BAIDU_PAN_REF_URL);
    verifyUrl.searchParams.set('surl', surlNo1);
    verifyUrl.searchParams.set('t', String(Date.now()));
    verifyUrl.searchParams.set('channel', 'chunlei');
    verifyUrl.searchParams.set('web', '1');
    verifyUrl.searchParams.set('app_id', '250528');
    verifyUrl.searchParams.set('clienttype', '0');

    const body = new URLSearchParams();
    body.set('pwd', passcode);
    body.set('vcode', '');
    body.set('vcode_str', '');

    const vRes = await proxyFetch(verifyUrl.toString(), {
      method: 'POST',
      ua: BROWSER_HTML_UA,
      referer,
      cookie: workingCookie || undefined,
      contentType: 'application/x-www-form-urlencoded',
      body: body.toString(),
      captureCookies: true,
    });
    const setCookies = vRes.headers.get('X-TVBox-Set-Cookie') || '';
    const vJson = (await vRes.json().catch(() => ({}))) as {
      errno?: number;
      randsk?: string;
    };
    if (typeof vJson.errno === 'number') verifyErrno = vJson.errno;
    if (vJson.randsk) {
      randsk = vJson.randsk;
      const encodedBdclnd = vJson.randsk.includes('%')
        ? vJson.randsk
        : encodeURIComponent(vJson.randsk);
      workingCookie = mergeCookies(workingCookie, `BDCLND=${encodedBdclnd}`);
    }
    if (setCookies) {
      workingCookie = mergeCookies(workingCookie, setCookies);
    }
  }

  const isWrongPwdOrDead =
    verifyErrno === -9 || verifyErrno === -12 || verifyErrno === 105 || verifyErrno === 145;
  if (isWrongPwdOrDead) {
    return {
      cookie: workingCookie,
      referer,
      randsk,
      shareId,
      uk,
      verifyErrno,
      shareDead: true,
      embeddedList: [],
    };
  }

  // Step 3: Fetch `/api/shorturlinfo` (shorturl WITH leading '1') to obtain `shareid`, `uk`, and root `file_list`
  // Subfolder `/share/list` REQUIRES `shareid` and `uk`!
  try {
    const infoUrl = new URL('/api/shorturlinfo', BAIDU_PAN_REF_URL);
    infoUrl.searchParams.set('shorturl', fullKey);
    infoUrl.searchParams.set('web', '1');
    infoUrl.searchParams.set('app_id', '250528');
    infoUrl.searchParams.set('channel', 'chunlei');
    infoUrl.searchParams.set('clienttype', '0');

    const infoRes = await proxyFetch(infoUrl.toString(), {
      ua: BROWSER_HTML_UA,
      referer,
      cookie: workingCookie || undefined,
      captureCookies: true,
    });
    const infoCookies = infoRes.headers.get('X-TVBox-Set-Cookie') || '';
    if (infoCookies) {
      workingCookie = mergeCookies(workingCookie, infoCookies);
    }
    const infoJson = (await infoRes.json().catch(() => ({}))) as {
      errno?: number;
      shareid?: string | number;
      uk?: string | number;
      file_list?: BaiduShareEntry[] | { list?: BaiduShareEntry[] };
      list?: BaiduShareEntry[];
    };
    if (infoJson.errno === -21 || infoJson.errno === 140) {
      return {
        cookie: workingCookie,
        referer,
        randsk,
        shareId: '',
        uk: '',
        verifyErrno: infoJson.errno,
        shareDead: true,
        embeddedList: [],
      };
    }
    if (infoJson.shareid) shareId = String(infoJson.shareid);
    if (infoJson.uk) uk = String(infoJson.uk);
    const infoFiles = Array.isArray(infoJson.file_list)
      ? infoJson.file_list
      : Array.isArray(infoJson.file_list?.list)
        ? infoJson.file_list.list
        : Array.isArray(infoJson.list)
          ? infoJson.list
          : [];
    if (infoFiles.length > 0) {
      embeddedList = infoFiles;
    }
  } catch {
    // keep HTML fallback metadata if shorturlinfo unavailable
  }

  return {
    cookie: workingCookie,
    referer,
    randsk,
    shareId,
    uk,
    verifyErrno,
    shareDead: false,
    embeddedList,
  };
}

async function fetchBaiduShareDir(
  surlNo1: string,
  referer: string,
  cookie: string,
  randsk: string,
  shareId: string,
  uk: string,
  dirPath?: string
): Promise<{ errno: number; list: BaiduShareEntry[]; shareId?: string; uk?: string }> {
  const tryFetchPage = async (
    webParam: string,
    pageNum: number
  ): Promise<{ errno: number; list: BaiduShareEntry[]; shareId?: string; uk?: string }> => {
    const listUrl = new URL('/share/list', BAIDU_PAN_REF_URL);
    listUrl.searchParams.set('shorturl', surlNo1);
    listUrl.searchParams.set('web', webParam);
    listUrl.searchParams.set('num', '100');
    listUrl.searchParams.set('page', String(pageNum));
    listUrl.searchParams.set('order', 'name');
    listUrl.searchParams.set('desc', '0');
    listUrl.searchParams.set('showempty', '0');
    listUrl.searchParams.set('channel', 'chunlei');
    listUrl.searchParams.set('app_id', '250528');
    listUrl.searchParams.set('clienttype', '0');
    if (shareId) listUrl.searchParams.set('shareid', shareId);
    if (uk) listUrl.searchParams.set('uk', uk);
    if (randsk) {
      try {
        listUrl.searchParams.set('sekey', decodeURIComponent(randsk));
      } catch {
        listUrl.searchParams.set('sekey', randsk);
      }
    }
    if (dirPath) {
      listUrl.searchParams.set('dir', dirPath);
    } else {
      listUrl.searchParams.set('root', '1');
    }

    const res = await proxyFetch(listUrl.toString(), {
      ua: BROWSER_HTML_UA,
      referer,
      cookie: cookie || undefined,
    });
    const json = (await res.json().catch(() => ({}))) as {
      errno?: number;
      share_id?: string | number;
      shareid?: string | number;
      uk?: string | number;
      list?: BaiduShareEntry[];
    };
    return {
      errno: typeof json.errno === 'number' ? json.errno : 0,
      list: json.list || [],
      shareId: json.shareid
        ? String(json.shareid)
        : json.share_id
          ? String(json.share_id)
          : undefined,
      uk: json.uk ? String(json.uk) : undefined,
    };
  };

  let activeWeb = dirPath ? '1' : '5';
  let first = await tryFetchPage(activeWeb, 1);
  if (first.list.length === 0) {
    activeWeb = activeWeb === '5' ? '1' : '5';
    first = await tryFetchPage(activeWeb, 1);
  }
  if (first.list.length < 100) {
    return first;
  }

  const all = [...first.list];
  for (let pg = 2; pg <= 3; pg++) {
    const more = await tryFetchPage(activeWeb, pg);
    if (more.list.length === 0) break;
    all.push(...more.list);
    if (more.list.length < 100) break;
  }
  return { ...first, list: all };
}

const BAIDU_WX_UA = 'netdisk;2.2.51.6;netdisk;10.0.63;PC;android-android;QTP/1.0.32.2';
const BAIDU_WX_REFERER = 'https://servicewechat.com/wxdcd3d073e47d1742/228/page-frame.html';

async function fetchBaiduShareWxList(
  surlNo1: string,
  passcode: string,
  dirPath?: string,
  cookie?: string
): Promise<{
  errno: number;
  list: BaiduShareEntry[];
  shareId?: string;
  uk?: string;
  randsk?: string;
}> {
  const fetchPage = async (pageNum: number) => {
    const wxUrl = new URL('/share/wxlist', BAIDU_PAN_REF_URL);
    wxUrl.searchParams.set('channel', 'weixin');
    wxUrl.searchParams.set('version', '2.2.2');
    wxUrl.searchParams.set('clienttype', '25');
    wxUrl.searchParams.set('web', '1');

    const body = new URLSearchParams();
    body.set('shorturl', surlNo1);
    body.set('page', String(pageNum));
    body.set('num', '100');
    body.set('order', 'name');
    body.set('desc', '0');
    if (passcode) body.set('pwd', passcode);
    if (dirPath) {
      body.set('dir', dirPath);
      body.set('root', '0');
    } else {
      body.set('root', '1');
    }

    const res = await proxyFetch(wxUrl.toString(), {
      method: 'POST',
      ua: BAIDU_WX_UA,
      referer: BAIDU_WX_REFERER,
      cookie: cookie || undefined,
      contentType: 'application/x-www-form-urlencoded',
      body: body.toString(),
    });
    const json = (await res.json().catch(() => ({}))) as {
      errno?: number;
      shareid?: string | number;
      uk?: string | number;
      seckey?: string;
      list?: BaiduShareEntry[];
      data?: {
        uk?: string | number;
        shareid?: string | number;
        seckey?: string;
        list?: BaiduShareEntry[];
      };
    };
    const data = json.data || {};
    const list = Array.isArray(data.list)
      ? data.list
      : Array.isArray(json.list)
        ? json.list
        : [];
    const sid = data.shareid ?? json.shareid;
    const ukVal = data.uk ?? json.uk;
    return {
      errno: typeof json.errno === 'number' ? json.errno : 0,
      list,
      shareId: sid ? String(sid) : undefined,
      uk: ukVal ? String(ukVal) : undefined,
      randsk: data.seckey || json.seckey || undefined,
    };
  };

  try {
    const first = await fetchPage(1);
    if (first.list.length < 100) {
      return first;
    }
    const all = [...first.list];
    for (let pg = 2; pg <= 3; pg++) {
      const more = await fetchPage(pg);
      if (more.list.length === 0) break;
      all.push(...more.list);
      if (more.list.length < 100) break;
    }
    return { ...first, list: all };
  } catch {
    return { errno: -1, list: [] };
  }
}

async function probeBaiduShareWithAuthStatus(
  shareUrl: string
): Promise<{ episodes: VodEpisode[]; gatedByLogin: boolean }> {
  const parsed = extractBaiduSurl(shareUrl);
  if (!parsed) return { episodes: [], gatedByLogin: false };
  const baseCookie = getCloudCredentials().baiduCookie.trim();
  const authed = Boolean(baseCookie);

  const boot = await ensureBaiduShareCookie(
    parsed.surlNo1,
    parsed.fullKey,
    parsed.passcode,
    ''
  );

  if (boot.shareDead) {
    return { episodes: [], gatedByLogin: false };
  }

  let activeCookie = boot.cookie;
  let shareId = boot.shareId;
  let uk = boot.uk;
  let randsk = boot.randsk;
  let preferWxList = false;

  let rootRes = await fetchBaiduShareDir(
    parsed.surlNo1,
    boot.referer,
    activeCookie,
    randsk,
    shareId,
    uk
  );
  if (!shareId && rootRes.shareId) shareId = rootRes.shareId;
  if (!uk && rootRes.uk) uk = rootRes.uk;

  if (rootRes.list.length === 0 && boot.embeddedList.length > 0) {
    rootRes = { errno: 0, list: boot.embeddedList };
  }

  if (rootRes.list.length === 0 && authed) {
    activeCookie = mergeCookies(activeCookie, baseCookie);
    rootRes = await fetchBaiduShareDir(
      parsed.surlNo1,
      boot.referer,
      activeCookie,
      randsk,
      shareId,
      uk
    );
    if (!shareId && rootRes.shareId) shareId = rootRes.shareId;
    if (!uk && rootRes.uk) uk = rootRes.uk;
  }

  // Fallback to Baidu WeChat mini-program `/share/wxlist` API when web `/share/list` fails or returns empty
  if (rootRes.list.length === 0) {
    const wxRoot = await fetchBaiduShareWxList(
      parsed.surlNo1,
      parsed.passcode,
      undefined,
      activeCookie || undefined
    );
    if (wxRoot.errno === -21 || wxRoot.errno === 140 || wxRoot.errno === 105 || wxRoot.errno === 145) {
      return { episodes: [], gatedByLogin: false };
    }
    if (wxRoot.shareId && !shareId) shareId = wxRoot.shareId;
    if (wxRoot.uk && !uk) uk = wxRoot.uk;
    if (wxRoot.randsk && !randsk) randsk = wxRoot.randsk;
    if (wxRoot.list.length > 0) {
      rootRes = { errno: 0, list: wxRoot.list, shareId: wxRoot.shareId, uk: wxRoot.uk };
      preferWxList = true;
    }
  }

  if (rootRes.list.length === 0) {
    // Share is not confirmed dead, and user is not logged in to Baidu -> mark login-gated so the
    // 嘟嘟 line stays visible and prompts Baidu QR login instead of failing with a generic error.
    return { episodes: [], gatedByLogin: !authed };
  }

  const isDir = (e: BaiduShareEntry) => Number(e.isdir) === 1;
  const collectedMap = new Map<string, BaiduShareEntry>();
  const subtitlesMap = new Map<string, ShareSubtitleEntry>();
  const visitedPaths = new Set<string>();
  for (const f of rootRes.list) {
    if (!isDir(f) && VIDEO_EXT_RE.test(f.server_filename)) {
      collectedMap.set(String(f.fs_id), f);
    } else if (!isDir(f) && SUBTITLE_EXT_RE.test(f.server_filename)) {
      subtitlesMap.set(String(f.fs_id), {
        fileId: String(f.fs_id),
        fileName: f.server_filename,
        pdirFid: f.path,
        folderLabel: f.folderLabel,
        size: Number(f.size || 0),
      });
    }
  }

  let subDirs = rootRes.list
    .filter((f) => {
      if (!isDir(f) || !f.path || EXTRAS_DIR_RE.test(f.server_filename.trim())) return false;
      if (visitedPaths.has(f.path)) return false;
      visitedPaths.add(f.path);
      return true;
    })
    .slice(0, 10);

  let subDirFailedCount = 0;

  const listSubDirWithFallback = async (sub: BaiduShareEntry): Promise<BaiduShareEntry[]> => {
    if (!sub.path) return [];
    if (!preferWxList) {
      const primary = await fetchBaiduShareDir(
        parsed.surlNo1,
        boot.referer,
        activeCookie,
        randsk,
        shareId,
        uk,
        sub.path
      ).catch(() => ({ errno: -1, list: [] as BaiduShareEntry[] }));
      if (primary.list.length > 0) return primary.list;
    }
    const wxSub = await fetchBaiduShareWxList(
      parsed.surlNo1,
      parsed.passcode,
      sub.path,
      activeCookie || undefined
    );
    if (wxSub.list.length > 0) {
      preferWxList = true;
      return wxSub.list;
    }
    if (preferWxList) {
      const webFallback = await fetchBaiduShareDir(
        parsed.surlNo1,
        boot.referer,
        activeCookie,
        randsk,
        shareId,
        uk,
        sub.path
      ).catch(() => ({ errno: -1, list: [] as BaiduShareEntry[] }));
      if (webFallback.list.length > 0) return webFallback.list;
    }
    subDirFailedCount += 1;
    return [];
  };

  for (let depth = 0; depth < 4 && subDirs.length > 0; depth++) {
    const subResults = await Promise.all(
      subDirs.map((sub) =>
        listSubDirWithFallback(sub)
          .then((list) => ({
            folderLabel: sub.server_filename.trim(),
            list,
          }))
          .catch(() => ({ folderLabel: '', list: [] as BaiduShareEntry[] }))
      )
    );
    const nextDirs: BaiduShareEntry[] = [];
    for (const r of subResults) {
      for (const item of r.list) {
        if (isDir(item) && item.path && !EXTRAS_DIR_RE.test(item.server_filename.trim())) {
          if (!visitedPaths.has(item.path)) {
            visitedPaths.add(item.path);
            nextDirs.push(item);
          }
        } else if (!isDir(item) && VIDEO_EXT_RE.test(item.server_filename)) {
          collectedMap.set(String(item.fs_id), { ...item, folderLabel: r.folderLabel });
        } else if (!isDir(item) && SUBTITLE_EXT_RE.test(item.server_filename)) {
          subtitlesMap.set(String(item.fs_id), {
            fileId: String(item.fs_id),
            fileName: item.server_filename,
            pdirFid: item.path,
            folderLabel: r.folderLabel,
            size: Number(item.size || 0),
          });
        }
      }
    }
    subDirs = nextDirs.slice(0, 8);
  }

  const normalized = pruneTrailerNoise(
    Array.from(collectedMap.values()).map((entry) => ({
      entry,
      id: String(entry.fs_id),
      fileName: entry.server_filename,
      folderLabel: entry.folderLabel,
      sizeBytes: Number(entry.size || 0),
    }))
  );

  const sorted = sortGenericVideoFiles(normalized);
  setShareSubtitlesCache('baidu', parsed.surlNo1, sorted.length, Array.from(subtitlesMap.values()));

  const episodes: VodEpisode[] = sorted.map((item, idx) => {
    const f = item.entry;
    const { name, subLabel } = formatEpisodeLabelAndSub(
      f.server_filename,
      f.folderLabel,
      Number(f.size || 0),
      sorted.length,
      idx
    );
    return {
      name,
      subLabel,
      url: `nd:baidu:file:${encodeURIComponent(shareUrl)}:${String(f.fs_id)}:${encodeURIComponent(f.server_filename)}`,
      is4K:
        /4k|2160p|uhd|hdr|dv|臻彩|杜比/i.test(`${f.folderLabel || ''} ${f.server_filename}`) ||
        Number(f.size || 0) > 2.2e9,
      isMkv: /\.mkv$/i.test(f.server_filename),
      netdiskType: 'baidu',
      requiresAuth: !authed,
    };
  });

  return {
    episodes,
    gatedByLogin: !authed && episodes.length === 0 && subDirFailedCount > 0,
  };
}

export async function listBaiduShareEpisodes(shareUrl: string): Promise<VodEpisode[]> {
  const res = await probeBaiduShareWithAuthStatus(shareUrl);
  return res.episodes;
}

async function requestAliShareToken(
  shareId: string,
  sharePwd: string
): Promise<{ shareToken: string; activeApiHost: string; dead?: boolean }> {
  let activeApiHost = ALI_API_HOSTS[0];
  let dead = false;

  for (const host of ALI_API_HOSTS) {
    try {
      const tokenEndpoint = new URL('/v2/share_link/get_share_token', host).toString();
      const tokenRes = await proxyFetch(tokenEndpoint, {
        method: 'POST',
        ua: BROWSER_HTML_UA,
        origin: ALI_ORIGIN,
        referer: `${ALI_ORIGIN}/`,
        contentType: 'application/json',
        body: JSON.stringify({
          share_id: shareId,
          share_pwd: sharePwd || '',
        }),
      });
      const tokenJson = (await tokenRes.json().catch(() => ({}))) as {
        share_token?: string;
        code?: string;
        message?: string;
      };
      if (tokenJson.share_token) {
        return {
          shareToken: tokenJson.share_token,
          activeApiHost: host,
        };
      }
      if (isCloudShareDead(tokenJson.code, tokenJson.message)) {
        dead = true;
      }
    } catch {
      // Try next Aliyun API host
    }
  }

  return { shareToken: '', activeApiHost, dead };
}

export async function listAliShareEpisodes(shareUrl: string): Promise<VodEpisode[]> {
  const parsed = extractAliShareId(shareUrl);
  if (!parsed) return [];
  if (parsed.sharePwd) {
    rememberSharePasscode('ali', parsed.shareId, parsed.sharePwd);
  }
  const authed = hasCloudCredential('ali');

  const { shareToken, activeApiHost } = await requestAliShareToken(
    parsed.shareId,
    parsed.sharePwd || ''
  );

  if (!shareToken) return [];
  setFreshShareSession('ali', parsed.shareId, shareToken);

  // Critical protocol fix: anonymous share folder listing uses `/adrive/v3/file/list_by_share`
  // (NOT `/adrive/v2/file/list`, which requires personal `drive_id`!)
  const listEndpoint = new URL('/adrive/v3/file/list_by_share', activeApiHost).toString();
  type AliEntry = {
    file_id: string;
    name: string;
    type: string;
    size?: number;
    folderLabel?: string;
  };

  const fetchAliDir = async (parentFileId: string, folderLabel: string): Promise<AliEntry[]> => {
    const r = await proxyFetch(listEndpoint, {
      method: 'POST',
      ua: BROWSER_HTML_UA,
      origin: ALI_ORIGIN,
      referer: `${ALI_ORIGIN}/`,
      contentType: 'application/json',
      extraHeaders: { 'x-share-token': shareToken },
      body: JSON.stringify({
        share_id: parsed.shareId,
        parent_file_id: parentFileId,
        limit: 100,
        order_by: 'name',
        order_direction: 'ASC',
      }),
    });
    const j = (await r.json().catch(() => ({}))) as { items?: AliEntry[] };
    return (j.items || []).map((item) => ({ ...item, folderLabel }));
  };

  const collectedMap = new Map<string, AliEntry>();
  const subtitlesMap = new Map<string, ShareSubtitleEntry>();
  let currentParents: Array<{ id: string; label: string }> = [{ id: 'root', label: '' }];
  for (let depth = 0; depth < 4 && currentParents.length > 0; depth++) {
    const lists = await Promise.all(
      currentParents
        .slice(0, 8)
        .map((p) => fetchAliDir(p.id, p.label).catch(() => [] as AliEntry[]))
    );
    const nextParents: Array<{ id: string; label: string }> = [];
    for (const items of lists) {
      for (const item of items) {
        if (item.type === 'folder' && !EXTRAS_DIR_RE.test(item.name.trim())) {
          nextParents.push({ id: item.file_id, label: item.name.trim() });
        } else if (item.type === 'file' && VIDEO_EXT_RE.test(item.name)) {
          collectedMap.set(item.file_id, item);
        } else if (item.type === 'file' && SUBTITLE_EXT_RE.test(item.name)) {
          subtitlesMap.set(item.file_id, {
            fileId: item.file_id,
            fileName: item.name,
            folderLabel: item.folderLabel,
            size: Number(item.size || 0),
          });
        }
      }
    }
    currentParents = nextParents;
  }

  const normalized = pruneTrailerNoise(
    Array.from(collectedMap.values()).map((entry) => ({
      entry,
      id: entry.file_id,
      fileName: entry.name,
      folderLabel: entry.folderLabel,
      sizeBytes: Number(entry.size || 0),
    }))
  );

  const sorted = sortGenericVideoFiles(normalized);
  setShareSubtitlesCache('ali', parsed.shareId, sorted.length, Array.from(subtitlesMap.values()));

  return sorted.map((item, idx) => {
    const f = item.entry;
    const { name, subLabel } = formatEpisodeLabelAndSub(
      f.name,
      f.folderLabel,
      f.size,
      sorted.length,
      idx
    );
    return {
      name,
      subLabel,
      url: `nd:ali:file:${parsed.shareId}:${encodeURIComponent(shareToken)}:${f.file_id}:${encodeURIComponent(f.name)}`,
      is4K:
        /4k|2160p|uhd|hdr|dv|臻彩|杜比/i.test(`${f.folderLabel || ''} ${f.name}`) ||
        Number(f.size || 0) > 2.2e9,
      isMkv: /\.mkv$/i.test(f.name),
      netdiskType: 'ali',
      requiresAuth: !authed,
    };
  });
}

interface Pan123ShareEntry {
  FileId: number | string;
  FileName: string;
  Type?: number; // 1 = folder, 0 = file
  Size?: number;
  Etag?: string;
  S3KeyFlag?: string;
  folderLabel?: string;
}

export async function listPan123ShareEpisodes(shareUrl: string): Promise<VodEpisode[]> {
  const parsed = extractPan123ShareKey(shareUrl);
  if (!parsed) return [];
  const authed = hasCloudCredential('pan123');

  let activeHost = PAN123_API_HOSTS[0];
  try {
    const shareOrigin = new URL(shareUrl).origin;
    if (/(?:123pan\.(?:com|cn)|123\d{3}\.com)/i.test(shareOrigin)) {
      activeHost = shareOrigin;
    }
  } catch {
    // keep default activeHost
  }

  const fetchPan123Dir = async (
    parentFileId: string,
    folderLabel: string
  ): Promise<Pan123ShareEntry[]> => {
    const out: Pan123ShareEntry[] = [];
    for (const host of [activeHost, ...PAN123_API_HOSTS.filter((h) => h !== activeHost)]) {
      try {
        const listUrl = new URL('/b/api/share/get', host);
        listUrl.searchParams.set('limit', '100');
        listUrl.searchParams.set('next', '1');
        listUrl.searchParams.set('orderBy', 'file_name');
        listUrl.searchParams.set('orderDirection', 'asc');
        listUrl.searchParams.set('shareKey', parsed.shareKey);
        if (parsed.sharePwd) {
          listUrl.searchParams.set('SharePwd', parsed.sharePwd);
        }
        listUrl.searchParams.set('ParentFileId', parentFileId);
        listUrl.searchParams.set('Page', '1');

        const res = await proxyFetch(listUrl.toString(), {
          ua: BROWSER_HTML_UA,
          origin: host,
          referer: `${host}/s/${parsed.shareKey}`,
        });
        if (!res.ok) continue;
        const json = (await res.json().catch(() => ({}))) as {
          code?: number;
          data?: { InfoList?: Pan123ShareEntry[] };
        };
        if (json.code === 0 && Array.isArray(json.data?.InfoList)) {
          activeHost = host;
          out.push(
            ...json.data.InfoList.map((item) => ({
              ...item,
              folderLabel,
            }))
          );
          return out;
        }
      } catch {
        // try next 123pan mirror host
      }
    }
    return out;
  };

  const collectedMap = new Map<string, Pan123ShareEntry>();
  const subtitlesMap = new Map<string, ShareSubtitleEntry>();
  let currentParents: Array<{ id: string; label: string }> = [{ id: '0', label: '' }];

  for (let depth = 0; depth < 4 && currentParents.length > 0; depth++) {
    const lists = await Promise.all(
      currentParents
        .slice(0, 8)
        .map((p) => fetchPan123Dir(p.id, p.label).catch(() => [] as Pan123ShareEntry[]))
    );
    const nextParents: Array<{ id: string; label: string }> = [];
    for (const items of lists) {
      for (const item of items) {
        const isFolder = Number(item.Type) === 1;
        if (isFolder) {
          if (!EXTRAS_DIR_RE.test(item.FileName.trim())) {
            nextParents.push({ id: String(item.FileId), label: item.FileName.trim() });
          }
        } else if (VIDEO_EXT_RE.test(item.FileName)) {
          collectedMap.set(String(item.FileId), item);
        } else if (SUBTITLE_EXT_RE.test(item.FileName)) {
          subtitlesMap.set(String(item.FileId), {
            fileId: String(item.FileId),
            fileName: item.FileName,
            folderLabel: item.folderLabel,
            s3KeyFlag: item.S3KeyFlag,
            etag: item.Etag,
            size: Number(item.Size || 0),
          });
        }
      }
    }
    currentParents = nextParents;
  }

  const normalized = pruneTrailerNoise(
    Array.from(collectedMap.values()).map((entry) => ({
      entry,
      id: String(entry.FileId),
      fileName: entry.FileName,
      folderLabel: entry.folderLabel,
      sizeBytes: Number(entry.Size || 0),
    }))
  );

  const sorted = sortGenericVideoFiles(normalized);
  setShareSubtitlesCache('pan123', parsed.shareKey, sorted.length, Array.from(subtitlesMap.values()));

  return sorted.map((item, idx) => {
    const f = item.entry;
    const { name, subLabel } = formatEpisodeLabelAndSub(
      f.FileName,
      f.folderLabel,
      f.Size,
      sorted.length,
      idx
    );
    return {
      name,
      subLabel,
      url: `nd:pan123:file:${encodeURIComponent(parsed.shareKey)}:${encodeURIComponent(parsed.sharePwd)}:${String(f.FileId)}:${encodeURIComponent(f.S3KeyFlag || '')}:${String(f.Size || 0)}:${encodeURIComponent(f.Etag || '')}:${encodeURIComponent(f.FileName)}`,
      is4K:
        /4k|2160p|uhd|hdr|dv|臻彩|杜比/i.test(`${f.folderLabel || ''} ${f.FileName}`) ||
        Number(f.Size || 0) > 2.2e9,
      isMkv: /\.mkv$/i.test(f.FileName),
      netdiskType: 'pan123',
      requiresAuth: !authed,
    };
  });
}

export async function listNetdiskShareEpisodes(
  shareUrl: string
): Promise<{ provider: NetdiskCloudType; episodes: VodEpisode[] }> {
  const lower = shareUrl.toLowerCase();
  if (lower.includes('uc.cn')) {
    return { provider: 'uc', episodes: await listUcShareEpisodes(shareUrl) };
  }
  if (lower.includes('baidu.com')) {
    return { provider: 'baidu', episodes: await listBaiduShareEpisodes(shareUrl) };
  }
  if (lower.includes('alipan.com') || lower.includes('aliyundrive.com')) {
    return { provider: 'ali', episodes: await listAliShareEpisodes(shareUrl) };
  }
  if (/(?:123pan\.(?:com|cn)|123\d{3}\.com)/.test(lower)) {
    return { provider: 'pan123', episodes: await listPan123ShareEpisodes(shareUrl) };
  }
  return { provider: 'quark', episodes: await listQuarkShareEpisodes(shareUrl) };
}

export async function ensureFreshQuarkSessionCookie(
  rawCookie: string,
  forceFlush = false
): Promise<string> {
  const originalCookie = rawCookie.trim();
  if (!originalCookie) return '';
  const isRecentlyFlushed =
    !forceFlush &&
    originalCookie.includes('__puus=') &&
    lastPuusFlushedAt.quark > 0 &&
    Date.now() - lastPuusFlushedAt.quark < PUUS_FLUSH_TTL_MS;
  if (isRecentlyFlushed) return originalCookie;

  // Strip stale __puus when __pus master token is present so expired __puus never poisons renewal (401)
  const hasMasterKey = /(?:^|;\s*)__pus=/i.test(originalCookie);
  let cookie = hasMasterKey ? stripCookieKey(originalCookie, '__puus') : originalCookie;

  try {
    const flushUrl = new URL('auth/pc/flush?pr=ucpro&fr=pc', QUARK_DRIVE_BASE).toString();
    const flushRes = await proxyFetch(flushUrl, {
      ua: QUARK_CLIENT_UA,
      origin: QUARK_ORIGIN,
      referer: QUARK_REFERER,
      cookie,
      captureCookies: true,
    }).catch(() => null);
    cookie = syncRotatedDriveCookie('quark', cookie, flushRes);

    if (!cookie.includes('__puus=')) {
      const cfgUrl = new URL('config?pr=ucpro&fr=pc', QUARK_DRIVE_BASE).toString();
      const cfgRes = await proxyFetch(cfgUrl, {
        ua: QUARK_CLIENT_UA,
        origin: QUARK_ORIGIN,
        referer: QUARK_REFERER,
        cookie,
        captureCookies: true,
      }).catch(() => null);
      cookie = syncRotatedDriveCookie('quark', cookie, cfgRes);
    }

    if (!cookie.includes('__puus=') && !forceFlush && originalCookie.includes('__puus=')) {
      cookie = mergeCookies(originalCookie, cookie);
    }

    if (cookie !== originalCookie) {
      saveCloudCredentials({ quarkCookie: cookie });
    }
    if (cookie.includes('__puus=')) {
      lastPuusFlushedAt.quark = Date.now();
    }
  } catch {
    return forceFlush ? cookie : originalCookie;
  }
  return cookie;
}

export async function ensureFreshUcSessionCookie(
  rawCookie: string,
  forceFlush = false
): Promise<string> {
  const originalCookie = rawCookie.trim();
  if (!originalCookie) return '';
  const isRecentlyFlushed =
    !forceFlush &&
    originalCookie.includes('__puus=') &&
    lastPuusFlushedAt.uc > 0 &&
    Date.now() - lastPuusFlushedAt.uc < PUUS_FLUSH_TTL_MS;
  if (isRecentlyFlushed) return originalCookie;

  // Strip stale __puus when __pus or _UP_A4A_11_ master token is present so expired __puus never triggers 401
  const hasMasterKey = /(?:^|;\s*)(?:__pus|_UP_A4A_11_)=/i.test(originalCookie);
  let cookie = hasMasterKey ? stripCookieKey(originalCookie, '__puus') : originalCookie;

  const callUcRefreshEndpoint = async (pathWithQuery: string): Promise<Response | null> => {
    const targetUrl = new URL(pathWithQuery, UC_PC_API_BASE).toString();
    let res = await proxyFetch(targetUrl, {
      ua: UC_PC_UA,
      origin: UC_DRIVE_ORIGIN,
      referer: UC_DRIVE_REFERER,
      cookie,
      captureCookies: true,
    }).catch(() => null);
    if (res && res.status === 401) {
      res = await proxyFetch(targetUrl, {
        ua: BROWSER_HTML_UA,
        origin: UC_DRIVE_ORIGIN,
        referer: UC_DRIVE_REFERER,
        cookie,
        captureCookies: true,
      }).catch(() => null);
    }
    return res;
  };

  try {
    const flushRes = await callUcRefreshEndpoint('/1/clouddrive/auth/pc/flush?pr=UCBrowser&fr=pc');
    cookie = syncRotatedDriveCookie('uc', cookie, flushRes);

    if (!cookie.includes('__puus=')) {
      const cfgRes = await callUcRefreshEndpoint('/1/clouddrive/config?pr=UCBrowser&fr=pc');
      cookie = syncRotatedDriveCookie('uc', cookie, cfgRes);
    }

    if (!cookie.includes('__puus=')) {
      const memRes = await callUcRefreshEndpoint(
        '/1/clouddrive/member?pr=UCBrowser&fr=pc&fetch_subscribe=true&_ch=home'
      );
      cookie = syncRotatedDriveCookie('uc', cookie, memRes);
    }

    if (!cookie.includes('__puus=')) {
      const sortRes = await callUcRefreshEndpoint(
        '/1/clouddrive/file/sort?pr=UCBrowser&fr=pc&pdir_fid=0&_page=1&_size=20&_fetch_total=1&_fetch_sub_dirs=0&_sort=file_type:asc,updated_at:desc'
      );
      cookie = syncRotatedDriveCookie('uc', cookie, sortRes);
    }

    if (!cookie.includes('__puus=') && !forceFlush && originalCookie.includes('__puus=')) {
      cookie = mergeCookies(originalCookie, cookie);
    }

    if (cookie !== originalCookie) {
      saveCloudCredentials({ ucCookie: cookie });
    }
    if (cookie.includes('__puus=')) {
      lastPuusFlushedAt.uc = Date.now();
    }
  } catch {
    return forceFlush ? cookie : originalCookie;
  }
  return cookie;
}

async function probeRawStreamPlayable(
  directUrl: string,
  opts: { ua: string; origin?: string; referer?: string; cookie?: string }
): Promise<'ok' | 'auth_rejected' | 'http_rejected'> {
  try {
    const res = await proxyFetch(directUrl, {
      ua: opts.ua,
      origin: opts.origin,
      referer: opts.referer,
      cookie: opts.cookie,
      range: 'bytes=0-63',
      signal: createTimeoutSignal(undefined, 4500),
    });
    if (res.status === 206 || res.status === 200) {
      return 'ok';
    }
    if (res.status === 401 || res.status === 403 || res.status === 412) {
      return 'auth_rejected';
    }
    return 'http_rejected';
  } catch {
    // On soft network timeout, let the 32-worker parallel media engine handle retries
    return 'ok';
  }
}

interface DriveSortEntry {
  fid: string;
  file_name: string;
  dir?: boolean;
  file?: boolean;
  updated_at?: number;
}

async function listQuarkUserDir(pdirFid: string, cookie: string): Promise<DriveSortEntry[]> {
  const sortUrl = new URL('file/sort', QUARK_DRIVE_BASE);
  sortUrl.searchParams.set('pr', 'ucpro');
  sortUrl.searchParams.set('fr', 'pc');
  sortUrl.searchParams.set('uc_param_str', '');
  sortUrl.searchParams.set('pdir_fid', pdirFid);
  sortUrl.searchParams.set('_page', '1');
  sortUrl.searchParams.set('_size', '100');
  sortUrl.searchParams.set('_sort', 'file_type:asc,updated_at:desc');

  const res = await proxyFetch(sortUrl.toString(), {
    ua: QUARK_CLIENT_UA,
    origin: QUARK_ORIGIN,
    referer: QUARK_REFERER,
    cookie,
  });
  const json = (await res.json().catch(() => ({}))) as {
    status?: number;
    code?: number;
    message?: string;
    data?: { list?: DriveSortEntry[] };
  };

  if (isUpstreamAuthFailure(res.status, json.code, json.status, json.message)) {
    throw makeCloudAuthError('quark', '夸克网盘登录已失效，请重新扫码登录');
  }
  return json.data?.list || [];
}

interface ClouddriveRecycleEntry {
  record_id?: string;
  fid?: string;
  pdir_fid?: string;
  file_name?: string;
}

async function purgeQuarkRecycleEntries(
  cookie: string,
  opts: {
    matchFids?: Set<string>;
    matchTempDirFid?: string;
    matchNames?: Set<string>;
    excludeFid?: string;
  } = {}
): Promise<number> {
  const hasAnyMatcher =
    Boolean(opts.matchFids && opts.matchFids.size > 0) ||
    Boolean(opts.matchTempDirFid && opts.matchTempDirFid !== '0') ||
    Boolean(opts.matchNames && opts.matchNames.size > 0);
  if (!hasAnyMatcher) return 0;

  try {
    const listUrl = new URL(
      'file/recycle/list?pr=ucpro&fr=pc&_page=1&_size=100&_sort=file_type:asc,updated_at:desc',
      QUARK_DRIVE_BASE
    ).toString();
    const listRes = await proxyFetch(listUrl, {
      ua: QUARK_CLIENT_UA,
      origin: QUARK_ORIGIN,
      referer: QUARK_REFERER,
      cookie,
      captureCookies: true,
    });
    cookie = syncRotatedDriveCookie('quark', cookie, listRes);
    const listJson = (await listRes.json().catch(() => ({}))) as {
      data?: { list?: ClouddriveRecycleEntry[] };
    };
    const entries = listJson.data?.list || [];
    const matchedRecordIds: string[] = [];
    for (const entry of entries) {
      const recId = (entry.record_id || '').trim();
      const fid = (entry.fid || '').trim();
      const name = (entry.file_name || '').trim();
      if (!recId) continue;
      if (isProtectedSyncPathOrName(name)) continue;
      if (opts.excludeFid && fid && fid === opts.excludeFid) continue;

      const byFid = Boolean(fid && opts.matchFids?.has(fid));
      const byTempDir = Boolean(
        opts.matchTempDirFid &&
          opts.matchTempDirFid !== '0' &&
          entry.pdir_fid &&
          entry.pdir_fid === opts.matchTempDirFid
      );
      const byName = Boolean(name && opts.matchNames?.has(name));
      if (byFid || byTempDir || byName) {
        matchedRecordIds.push(recId);
      }
    }
    if (matchedRecordIds.length === 0) return 0;

    const removeUrl = new URL('file/recycle/remove?pr=ucpro&fr=pc', QUARK_DRIVE_BASE).toString();
    await proxyFetch(removeUrl, {
      method: 'POST',
      ua: QUARK_CLIENT_UA,
      origin: QUARK_ORIGIN,
      referer: QUARK_REFERER,
      cookie,
      contentType: 'application/json',
      body: JSON.stringify({
        select_mode: 2,
        record_list: matchedRecordIds,
      }),
    }).catch(() => {});
    return matchedRecordIds.length;
  } catch {
    return 0;
  }
}

async function deleteQuarkFiles(
  fids: string[],
  cookie: string,
  opts: { purgeRecycle?: boolean; tempDirFid?: string; fileNames?: string[]; excludeFid?: string } = {}
): Promise<void> {
  const safeFids = Array.from(
    new Set(fids.map((f) => f.trim()).filter((f) => f && f !== '0' && f !== opts.tempDirFid))
  );
  if (safeFids.length === 0) return;
  for (const f of safeFids) markTempDeleted('quark', f);

  const delUrl = new URL('file/delete?pr=ucpro&fr=pc', QUARK_DRIVE_BASE).toString();
  const delRes = await proxyFetch(delUrl, {
    method: 'POST',
    ua: QUARK_CLIENT_UA,
    origin: QUARK_ORIGIN,
    referer: QUARK_REFERER,
    cookie,
    contentType: 'application/json',
    body: JSON.stringify({
      action_type: 2,
      filelist: safeFids,
      exclude_fids: [],
    }),
  }).catch(() => null);

  // Quark `file/delete` executes asynchronously via `data.task_id`; briefly poll until done so
  // subsequent `file/sort` / `file/recycle/list` sees consistent state.
  if (delRes && delRes.ok) {
    const delJson = (await delRes.json().catch(() => ({}))) as {
      data?: { task_id?: string };
    };
    const taskId = delJson.data?.task_id;
    if (taskId) {
      const delays = [80, 140, 220, 320, 420];
      for (let retry = 0; retry < delays.length; retry++) {
        await new Promise((r) => setTimeout(r, delays[retry]));
        const tUrl = new URL('task', QUARK_DRIVE_BASE);
        tUrl.searchParams.set('pr', 'ucpro');
        tUrl.searchParams.set('fr', 'pc');
        tUrl.searchParams.set('task_id', taskId);
        tUrl.searchParams.set('retry_index', String(retry));
        const tRes = await proxyFetch(tUrl.toString(), {
          ua: QUARK_CLIENT_UA,
          origin: QUARK_ORIGIN,
          referer: QUARK_REFERER,
          cookie,
        }).catch(() => null);
        if (!tRes) break;
        const tJson = (await tRes.json().catch(() => ({}))) as {
          code?: number;
          data?: { status?: number };
        };
        if ((tJson.code && tJson.code !== 0) || tJson.data?.status === 2 || tJson.data?.status === 3) {
          break;
        }
      }
    }
  }

  if (opts.purgeRecycle !== false) {
    await purgeQuarkRecycleEntries(cookie, {
      matchFids: new Set(safeFids),
      matchTempDirFid: opts.tempDirFid,
      matchNames: opts.fileNames ? new Set(opts.fileNames) : undefined,
      excludeFid: opts.excludeFid,
    });
  }
}

async function findQuarkTempDirFid(cookie: string): Promise<string> {
  const cacheKey = `quark:${cookie.slice(0, 48)}`;
  const memFid = cachedTempDirFidByProvider.get(cacheKey);
  if (memFid && memFid !== '0') return memFid;
  try {
    const rootItems = await listQuarkUserDir('0', cookie);
    const existing = rootItems.find(
      (item) => item.dir === true && item.file_name === CLOUD_TEMP_DIR_NAME
    );
    if (existing?.fid && existing.fid !== '0') {
      cachedTempDirFidByProvider.set(cacheKey, existing.fid);
      return existing.fid;
    }
  } catch {
    // ignore
  }
  return '';
}

async function ensureQuarkTempDir(cookie: string): Promise<string> {
  const cacheKey = `quark:${cookie.slice(0, 48)}`;
  const memFid = cachedTempDirFidByProvider.get(cacheKey);
  if (memFid) return memFid;

  try {
    const rootItems = await listQuarkUserDir('0', cookie);
    const existing = rootItems.find(
      (item) => item.dir === true && item.file_name === CLOUD_TEMP_DIR_NAME
    );
    if (existing?.fid) {
      cachedTempDirFidByProvider.set(cacheKey, existing.fid);
      return existing.fid;
    }

    const createUrl = new URL('file?pr=ucpro&fr=pc', QUARK_DRIVE_BASE).toString();
    const createRes = await proxyFetch(createUrl, {
      method: 'POST',
      ua: QUARK_CLIENT_UA,
      origin: QUARK_ORIGIN,
      referer: QUARK_REFERER,
      cookie,
      contentType: 'application/json',
      body: JSON.stringify({
        pdir_fid: '0',
        file_name: CLOUD_TEMP_DIR_NAME,
        dir_path: '',
        dir_init_lock: false,
      }),
    });
    const createJson = (await createRes.json().catch(() => ({}))) as {
      data?: { fid?: string };
    };
    if (createJson.data?.fid) {
      cachedTempDirFidByProvider.set(cacheKey, createJson.data.fid);
      return createJson.data.fid;
    }
  } catch (err) {
    if (err instanceof Error && isCloudAuthRequiredError(err.message)) {
      throw err;
    }
  }
  return '0';
}

async function ensureUcTempDir(cookie: string, activeUa = UC_PC_UA): Promise<string> {
  const cacheKey = `uc:${cookie.slice(0, 48)}`;
  const memFid = cachedTempDirFidByProvider.get(cacheKey);
  if (memFid) return memFid;

  try {
    const sortUrl = new URL(
      '/1/clouddrive/file/sort?pr=UCBrowser&fr=pc&pdir_fid=0&_page=1&_size=100&_sort=file_type:asc,updated_at:desc',
      UC_PC_API_BASE
    ).toString();
    let usedUa = activeUa;
    let res = await proxyFetch(sortUrl, {
      ua: usedUa,
      origin: UC_DRIVE_ORIGIN,
      referer: UC_DRIVE_REFERER,
      cookie,
      captureCookies: true,
    });
    syncRotatedDriveCookie('uc', cookie, res);
    let json = (await res.json().catch(() => ({}))) as {
      status?: number;
      code?: number;
      message?: string;
      data?: { list?: DriveSortEntry[] };
    };
    if (
      isUpstreamAuthFailure(res.status, json.code, json.status, json.message) &&
      usedUa !== BROWSER_HTML_UA
    ) {
      usedUa = BROWSER_HTML_UA;
      res = await proxyFetch(sortUrl, {
        ua: usedUa,
        origin: UC_DRIVE_ORIGIN,
        referer: UC_DRIVE_REFERER,
        cookie,
        captureCookies: true,
      });
      syncRotatedDriveCookie('uc', cookie, res);
      json = (await res.json().catch(() => ({}))) as typeof json;
    }
    if (isUpstreamAuthFailure(res.status, json.code, json.status, json.message)) {
      throw makeCloudAuthError('uc', 'UC 网盘登录已失效，请重新扫码登录');
    }
    const existing = (json.data?.list || []).find(
      (item) => item.dir === true && item.file_name === CLOUD_TEMP_DIR_NAME
    );
    if (existing?.fid) {
      cachedTempDirFidByProvider.set(cacheKey, existing.fid);
      return existing.fid;
    }

    const createUrl = new URL('/1/clouddrive/file?pr=UCBrowser&fr=pc', UC_PC_API_BASE).toString();
    const createRes = await proxyFetch(createUrl, {
      method: 'POST',
      ua: usedUa,
      origin: UC_DRIVE_ORIGIN,
      referer: UC_DRIVE_REFERER,
      cookie,
      contentType: 'application/json',
      body: JSON.stringify({
        pdir_fid: '0',
        file_name: CLOUD_TEMP_DIR_NAME,
        dir_path: '',
        dir_init_lock: false,
      }),
    });
    const createJson = (await createRes.json().catch(() => ({}))) as {
      data?: { fid?: string };
    };
    if (createJson.data?.fid) {
      cachedTempDirFidByProvider.set(cacheKey, createJson.data.fid);
      return createJson.data.fid;
    }
  } catch (err) {
    if (err instanceof Error && isCloudAuthRequiredError(err.message)) {
      throw err;
    }
  }
  return '0';
}

interface ClouddriveVideoPlayItem {
  resolution?: string;
  trans_status?: string;
  accessable?: boolean;
  video_info?: {
    url?: string;
    format?: string;
    codec?: string;
    width?: number;
    height?: number;
  };
}

const RESOLUTION_RANK = ['4k', '2k', 'super', 'high', 'normal', 'low'];

function pickBestCloudHlsVariant(
  videoList: ClouddriveVideoPlayItem[]
): { url: string; label: string } | null {
  const ready = (videoList || []).filter(
    (item) => Boolean(item?.video_info?.url) && item.accessable !== false
  );
  if (ready.length === 0) return null;

  ready.sort((a, b) => {
    const ra = RESOLUTION_RANK.indexOf((a.resolution || '').toLowerCase());
    const rb = RESOLUTION_RANK.indexOf((b.resolution || '').toLowerCase());
    const idxA = ra >= 0 ? ra : 99;
    const idxB = rb >= 0 ? rb : 99;
    if (idxA !== idxB) return idxA - idxB;
    const h264A = /h264|avc/i.test(a.video_info?.codec || '') ? 0 : 1;
    const h264B = /h264|avc/i.test(b.video_info?.codec || '') ? 0 : 1;
    return h264A - h264B;
  });

  const best = ready[0];
  const url = best.video_info?.url || '';
  if (!url) return null;
  const tier = (best.resolution || 'HD').toUpperCase();
  return { url, label: tier };
}

async function fetchAndRewriteCloudHlsManifest(
  m3u8Url: string,
  proxyOpts: { ua: string; origin: string; referer: string; cookie: string }
): Promise<string | null> {
  const res = await proxyFetch(m3u8Url, {
    ua: proxyOpts.ua,
    origin: proxyOpts.origin,
    referer: proxyOpts.referer,
    cookie: proxyOpts.cookie,
  });
  if (!res.ok) return null;

  let finalUrl = res.headers.get('X-Final-Url') || m3u8Url;
  let text = await res.text();
  if (!text.includes('#EXTM3U')) return null;

  if (text.includes('#EXT-X-STREAM-INF')) {
    const lines = text.split(/\r?\n/).map((l) => l.trim());
    let bestVariantUri = '';
    let bestBandwidth = -1;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].startsWith('#EXT-X-STREAM-INF')) {
        const bwMatch = lines[i].match(/BANDWIDTH=(\d+)/i);
        const bw = bwMatch ? Number(bwMatch[1]) : 0;
        const nextUri = lines.slice(i + 1).find((l) => l && !l.startsWith('#'));
        if (nextUri && bw >= bestBandwidth) {
          bestBandwidth = bw;
          bestVariantUri = nextUri;
        }
      }
    }
    if (bestVariantUri) {
      const absVariant = new URL(bestVariantUri, finalUrl).toString();
      const subRes = await proxyFetch(absVariant, {
        ua: proxyOpts.ua,
        origin: proxyOpts.origin,
        referer: proxyOpts.referer,
        cookie: proxyOpts.cookie,
      });
      if (subRes.ok) {
        const subText = await subRes.text();
        if (subText.includes('#EXTM3U')) {
          finalUrl = subRes.headers.get('X-Final-Url') || absVariant;
          text = subText;
        }
      }
    }
  }

  const rewritten = rewriteHlsManifestWithProxy(text, finalUrl, {
    ...proxyOpts,
    enablePrefetchPlan: true,
    isCloud: true,
  });
  if (typeof URL.createObjectURL === 'function') {
    const blob = new Blob([rewritten], { type: 'application/vnd.apple.mpegurl' });
    return URL.createObjectURL(blob);
  }
  return `data:application/vnd.apple.mpegurl;charset=utf-8,${encodeURIComponent(rewritten)}`;
}

interface CachedQuarkDlGrant {
  accountKey: string;
  token: string;
  expiresAtSec: number;
}

let cachedQuarkDlGrant: CachedQuarkDlGrant | null = null;

function quarkDlAccountKey(cookie: string): string {
  for (const part of cookie.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    if (part.slice(0, idx).trim().toLowerCase() === '__pus') {
      const val = part.slice(idx + 1).trim();
      if (val) return val.slice(0, 64);
    }
  }
  return cookie.trim().slice(0, 64);
}

function parseQuarkDlTokenGrant(
  payload: unknown,
  nowSec: number
): { token: string; expiresAtSec: number } | null {
  if (!payload || typeof payload !== 'object') return null;
  const obj = payload as {
    token?: unknown;
    data?: {
      token?: unknown;
      expired_timestamp?: unknown;
      expire_time?: unknown;
      expired_at?: unknown;
    };
  };
  const rawTok =
    typeof obj.data?.token === 'string'
      ? obj.data.token.trim()
      : typeof obj.token === 'string'
        ? obj.token.trim()
        : '';
  if (!rawTok) return null;
  const rawExp = obj.data?.expired_timestamp ?? obj.data?.expire_time ?? obj.data?.expired_at;
  const parsedExp =
    typeof rawExp === 'number' && Number.isFinite(rawExp)
      ? Math.floor(rawExp)
      : typeof rawExp === 'string' && /^\d+$/.test(rawExp.trim())
        ? Number.parseInt(rawExp.trim(), 10)
        : 0;
  let expiresAtSec = nowSec + 30 * 60;
  if (parsedExp > 1_000_000_000_000) {
    expiresAtSec = Math.floor(parsedExp / 1000);
  } else if (parsedExp > nowSec) {
    expiresAtSec = parsedExp;
  }
  return { token: rawTok, expiresAtSec };
}

function isQuarkDlTokenRejected(status: number, code?: number, message?: string): boolean {
  if (status === 401 || status === 403) return true;
  if (message && /token|expired|invalid|speedup/i.test(message)) return true;
  return code === 40100 || code === 40300 || code === 23018;
}

async function acquireQuarkDlToken(
  cookie: string,
  fid: string,
  fileName: string,
  forceRefresh = false
): Promise<{ token: string | null; cookie: string }> {
  const nowSec = Math.floor(Date.now() / 1000);
  const acct = quarkDlAccountKey(cookie);
  if (
    !forceRefresh &&
    acct &&
    cachedQuarkDlGrant &&
    cachedQuarkDlGrant.accountKey === acct &&
    cachedQuarkDlGrant.expiresAtSec > nowSec + 60
  ) {
    return { token: cachedQuarkDlGrant.token, cookie };
  }
  if (forceRefresh) {
    cachedQuarkDlGrant = null;
  }

  let activeCookie = cookie;
  const directAttempts: Array<{ url: string; body: Record<string, unknown> }> = [
    {
      url: `${QUARK_SOCIAL_BASE}chat/conv/file/acquire_dl_token?pr=ucpro&fr=pc&sys=win32&ve=6.9.7.761&la=zh-CN&ch=pckk@product_guanwan`,
      body: {
        conversation_id: `300000${nowSec}`,
        conversation_type: 3,
        msg_id: `${nowSec}000`,
      },
    },
    {
      url: `${QUARK_SOCIAL_BASE}chat/conv/file/acquire_dl_token?pr=ucpro&fr=pc&sys=darwin&ve=3.19`,
      body: {
        conversation_id: '300000238288007742',
        conversation_type: 3,
        msg_id: '1789369843892000',
      },
    },
  ];

  for (const attempt of directAttempts) {
    try {
      const res = await proxyFetch(attempt.url, {
        method: 'POST',
        ua: QUARK_SPEEDUP_UA,
        origin: QUARK_ORIGIN,
        referer: QUARK_REFERER,
        cookie: activeCookie,
        captureCookies: true,
        contentType: 'application/json',
        body: JSON.stringify(attempt.body),
        signal: createTimeoutSignal(undefined, 4_500),
      });
      activeCookie = syncRotatedDriveCookie('quark', activeCookie, res);
      const data = await res.json().catch(() => null);
      const grant = parseQuarkDlTokenGrant(data, nowSec);
      if (grant) {
        if (acct) {
          cachedQuarkDlGrant = {
            accountKey: acct,
            token: grant.token,
            expiresAtSec: grant.expiresAtSec,
          };
        }
        return { token: grant.token, cookie: activeCookie };
      }
    } catch {
      // fall through to next attempt
    }
  }

  // Stage 2: fallback via `batch_send` + `acquire_dl_token`
  if (!fid.trim()) {
    return { token: null, cookie: activeCookie };
  }
  try {
    const nowMs = Date.now();
    const convId = '3000008641494773';
    const sendRes = await proxyFetch(
      `${QUARK_SOCIAL_BASE}chat/conv/msg/batch_send?pr=ucpro&fr=pc&sys=win32&ve=3.19.0`,
      {
        method: 'POST',
        ua: QUARK_SPEEDUP_UA,
        origin: QUARK_ORIGIN,
        referer: QUARK_REFERER,
        cookie: activeCookie,
        captureCookies: true,
        contentType: 'application/json',
        body: JSON.stringify({
          conversation_id: convId,
          conversation_type: 3,
          merge_file: 0,
          return_msg_as_list: 1,
          file_list: [
            {
              fid,
              content: fileName.trim() || 'video.mp4',
              client_extra: {
                device_model: 'TVBOX',
                group_id: String(nowMs),
                local_msg_id: `${nowMs}_1`,
              },
            },
          ],
        }),
        signal: createTimeoutSignal(undefined, 4_500),
      }
    );
    activeCookie = syncRotatedDriveCookie('quark', activeCookie, sendRes);
    const sendJson = (await sendRes.json().catch(() => null)) as {
      data?: {
        msg_list?: Array<{ store_msg_id?: string | number; msg_id?: string | number }>;
        list?: Array<{ store_msg_id?: string | number; msg_id?: string | number }>;
        store_msg_id?: string | number;
        msg_id?: string | number;
      } & Array<{ store_msg_id?: string | number; msg_id?: string | number }>;
    } | null;
    const rawMsgId =
      sendJson?.data?.msg_list?.[0]?.store_msg_id ??
      sendJson?.data?.msg_list?.[0]?.msg_id ??
      sendJson?.data?.list?.[0]?.store_msg_id ??
      sendJson?.data?.list?.[0]?.msg_id ??
      sendJson?.data?.[0]?.store_msg_id ??
      sendJson?.data?.store_msg_id ??
      sendJson?.data?.msg_id;
    const msgId = rawMsgId != null && String(rawMsgId).trim() !== '' && String(rawMsgId) !== '0'
      ? String(rawMsgId).trim()
      : '';
    if (!msgId) {
      return { token: null, cookie: activeCookie };
    }
    const tokRes = await proxyFetch(
      `${QUARK_SOCIAL_BASE}chat/conv/file/acquire_dl_token?pr=ucpro&fr=pc&sys=win32&ve=3.19.0`,
      {
        method: 'POST',
        ua: QUARK_SPEEDUP_UA,
        origin: QUARK_ORIGIN,
        referer: QUARK_REFERER,
        cookie: activeCookie,
        captureCookies: true,
        contentType: 'application/json',
        body: JSON.stringify({
          conversation_id: convId,
          conversation_type: 3,
          msg_id: msgId,
        }),
        signal: createTimeoutSignal(undefined, 4_500),
      }
    );
    activeCookie = syncRotatedDriveCookie('quark', activeCookie, tokRes);
    const tokJson = await tokRes.json().catch(() => null);
    const grant = parseQuarkDlTokenGrant(tokJson, nowSec);
    if (grant) {
      if (acct) {
        cachedQuarkDlGrant = {
          accountKey: acct,
          token: grant.token,
          expiresAtSec: grant.expiresAtSec,
        };
      }
      return { token: grant.token, cookie: activeCookie };
    }
  } catch {
    // ignore social API failure and fall back cleanly
  }

  return { token: null, cookie: activeCookie };
}

export async function resolveQuarkOwnedFilePlayback(
  fid: string,
  fileNameHint = 'video.mp4',
  preferMode: 'raw' | 'hls' = 'raw'
): Promise<CloudResolvedStream> {
  const rawCookie = getCloudCredentials().quarkCookie.trim();
  if (!rawCookie) {
    throw makeCloudAuthError('quark', '请先登录夸克网盘');
  }
  let cookie = await ensureFreshQuarkSessionCookie(rawCookie);

  let lastDlCode: number | undefined;
  let lastDlMsg: string | undefined;
  let lastPlayCode: number | undefined;
  let lastPlayMsg: string | undefined;
  let rawAuthRejected = false;

  const tryRawDownload = async (): Promise<CloudResolvedStream | null> => {
    // Primary path: Quark Fast-Transfer Speedup Channel (`acquire_dl_token` + `speedup_session`
    // + `QuarkPC/6.9.7.761`) -> routes to high-speed `dl-c-*` CDN nodes (~7x faster per socket).
    for (let speedupAttempt = 0; speedupAttempt < 2; speedupAttempt++) {
      const acquired = await acquireQuarkDlToken(
        cookie,
        fid,
        fileNameHint,
        speedupAttempt > 0
      );
      cookie = acquired.cookie;
      if (!acquired.token) break;

      const spUrl = new URL('file/download', QUARK_DRIVE_BASE);
      spUrl.searchParams.set('pr', 'ucpro');
      spUrl.searchParams.set('fr', 'pc');
      spUrl.searchParams.set('sys', 'win32');
      spUrl.searchParams.set('ve', '6.9.7.761');

      const spRes = await proxyFetch(spUrl.toString(), {
        method: 'POST',
        ua: QUARK_SPEEDUP_UA,
        origin: QUARK_ORIGIN,
        referer: QUARK_REFERER,
        cookie,
        captureCookies: true,
        contentType: 'application/json',
        body: JSON.stringify({
          fids: [fid],
          speedup_session: '',
          token: acquired.token,
        }),
      });
      cookie = syncRotatedDriveCookie('quark', cookie, spRes);
      const spJson = (await spRes.json().catch(() => ({}))) as {
        status?: number;
        code?: number;
        message?: string;
        data?: Array<{ download_url?: string }>;
      };

      if (isFileNotFoundError(spJson.code, spJson.message)) {
        lastDlCode = spJson.code;
        lastDlMsg = spJson.message;
        return null;
      }

      const spDirectUrl = spJson.data?.[0]?.download_url;
      if (spDirectUrl) {
        const compactedCk = compactCloudCookieForUrl(cookie);
        // Skip extra pre-probe on speedup `dl-c-*` URLs so `auv-proxy`'s single `probe_head`
        // handles both check & initial 64 KiB delivery without burning an `auth_key` hit.
        return {
          streamUrl: buildProxiedUrl(spDirectUrl, {
            ua: QUARK_SPEEDUP_UA,
            referer: QUARK_REFERER,
            cookie: compactedCk,
            isMediaStream: true,
            isCloudNetdisk: true,
          }),
          rawUrl: spDirectUrl,
          format: /\.mkv$/i.test(fileNameHint) ? 'mkv' : 'mp4',
          resolutionLabel: '原画',
        };
      }

      lastDlCode = spJson.code;
      lastDlMsg = spJson.message;
      if (speedupAttempt === 0 && isQuarkDlTokenRejected(spRes.status, spJson.code, spJson.message)) {
        cachedQuarkDlGrant = null;
        continue;
      }
      if (
        isUpstreamAuthFailure(spRes.status, spJson.code, spJson.status, spJson.message) &&
        !isQuarkDlTokenRejected(0, spJson.code, spJson.message)
      ) {
        throw makeCloudAuthError('quark', '夸克网盘登录已失效，请重新扫码登录');
      }
      break;
    }

    // Fallback: legacy `drive.quark.cn` + `drive-pc.quark.cn` without fast-transfer token
    const uaVariants: Array<{ base: string; ua: string; ve?: string }> = [
      { base: QUARK_DOWNLOAD_BASE, ua: QUARK_CLIENT_UA },
      { base: QUARK_DOWNLOAD_BASE, ua: QUARK_CLIENT_UA_2520 },
      { base: QUARK_DRIVE_BASE, ua: QUARK_CLIENT_UA, ve: '2.5.56' },
      { base: QUARK_DRIVE_BASE, ua: QUARK_CLIENT_UA_V3, ve: '3.20.0' },
    ];
    let didForceReFlush = false;

    for (let idx = 0; idx < uaVariants.length; idx++) {
      const { base, ua, ve } = uaVariants[idx];
      const dlUrl = new URL('file/download', base);
      dlUrl.searchParams.set('pr', 'ucpro');
      dlUrl.searchParams.set('fr', 'pc');
      if (ve) {
        dlUrl.searchParams.set('sys', 'win32');
        dlUrl.searchParams.set('ve', ve);
      } else {
        dlUrl.searchParams.set('uc_param_str', '');
      }

      const dlRes = await proxyFetch(dlUrl.toString(), {
        method: 'POST',
        ua,
        origin: base === QUARK_DOWNLOAD_BASE ? undefined : QUARK_ORIGIN,
        referer: QUARK_REFERER,
        cookie,
        captureCookies: true,
        contentType: 'application/json',
        body: JSON.stringify({ fids: [fid] }),
      });
      cookie = syncRotatedDriveCookie('quark', cookie, dlRes);
      const dlJson = (await dlRes.json().catch(() => ({}))) as {
        status?: number;
        code?: number;
        message?: string;
        data?: Array<{ download_url?: string }>;
      };

      if (isUpstreamAuthFailure(dlRes.status, dlJson.code, dlJson.status, dlJson.message)) {
        throw makeCloudAuthError('quark', '夸克网盘登录已失效，请重新扫码登录');
      }

      lastDlCode = dlJson.code;
      lastDlMsg = dlJson.message;

      if (isFileNotFoundError(dlJson.code, dlJson.message)) {
        break;
      }

      const directUrl = dlJson.data?.[0]?.download_url;
      if (directUrl) {
        const compactedCk = compactCloudCookieForUrl(cookie);
        // Omit `Origin` header on binary CDN GET (matches native Electron downloader / OpenList / Gopeed)
        const liveness = await probeRawStreamPlayable(directUrl, {
          ua,
          referer: QUARK_REFERER,
          cookie: compactedCk,
        });
        if (liveness === 'ok') {
          return {
            streamUrl: buildProxiedUrl(directUrl, {
              ua,
              referer: QUARK_REFERER,
              cookie: compactedCk,
              isMediaStream: true,
              isCloudNetdisk: true,
            }),
            rawUrl: directUrl,
            format: /\.mkv$/i.test(fileNameHint) ? 'mkv' : 'mp4',
            resolutionLabel: '原画',
          };
        }
        if (liveness === 'auth_rejected') {
          if (!didForceReFlush) {
            didForceReFlush = true;
            cookie = await ensureFreshQuarkSessionCookie(cookie, true);
            idx -= 1;
            continue;
          }
          rawAuthRejected = true;
          continue;
        }
        lastDlMsg = lastDlMsg || '原画直链响应异常';
        continue;
      }

      if (dlJson.code !== 23018) {
        break;
      }
    }
    return null;
  };

  const tryCloudHls = async (): Promise<CloudResolvedStream | null> => {
    const callVideoPlayApi = async (resolutions: string) => {
      const playUrl = new URL('file/v2/play', QUARK_DRIVE_BASE);
      playUrl.searchParams.set('pr', 'ucpro');
      playUrl.searchParams.set('fr', 'pc');
      playUrl.searchParams.set('uc_param_str', '');
      playUrl.searchParams.set('__dt', '1000');
      playUrl.searchParams.set('__t', String(Date.now()));

      const pRes = await proxyFetch(playUrl.toString(), {
        method: 'POST',
        ua: QUARK_CLIENT_UA,
        origin: QUARK_ORIGIN,
        referer: QUARK_REFERER,
        cookie,
        captureCookies: true,
        contentType: 'application/json',
        body: JSON.stringify({
          fid,
          resolutions,
          supports: 'fmp4,m3u8',
        }),
      });
      cookie = syncRotatedDriveCookie('quark', cookie, pRes);
      const pJson = (await pRes.json().catch(() => ({}))) as {
        status?: number;
        code?: number;
        message?: string;
        data?: { video_list?: ClouddriveVideoPlayItem[] };
      };
      return { httpStatus: pRes.status, json: pJson };
    };

    let playAttempt = await callVideoPlayApi('normal,low,high,super,2k,4k');
    if (
      isUpstreamAuthFailure(
        playAttempt.httpStatus,
        playAttempt.json.code,
        playAttempt.json.status,
        playAttempt.json.message
      )
    ) {
      throw makeCloudAuthError('quark', '夸克网盘登录已失效，请重新扫码登录');
    }

    if (playAttempt.json.code === 21111) {
      playAttempt = await callVideoPlayApi('');
    }

    const transcodeDelays = [1500, 2200, 3000, 3500];
    for (let i = 0; i < transcodeDelays.length && playAttempt.json.code === 21002; i++) {
      await new Promise((r) => setTimeout(r, transcodeDelays[i]));
      playAttempt = await callVideoPlayApi('');
    }

    lastPlayCode = playAttempt.json.code;
    lastPlayMsg = playAttempt.json.message;

    const pickedHls = pickBestCloudHlsVariant(playAttempt.json.data?.video_list || []);
    if (pickedHls) {
      const hlsBlobUrl = await fetchAndRewriteCloudHlsManifest(pickedHls.url, {
        ua: QUARK_CLIENT_UA,
        origin: QUARK_ORIGIN,
        referer: QUARK_REFERER,
        cookie,
      });
      if (hlsBlobUrl) {
        return {
          streamUrl: hlsBlobUrl,
          rawUrl: pickedHls.url,
          format: 'hls',
          resolutionLabel: pickedHls.label,
        };
      }
    }
    return null;
  };

  if (preferMode === 'raw') {
    const rawStream = await tryRawDownload();
    if (rawStream) return rawStream;
    if (rawAuthRejected) {
      throw makeCloudAuthError('quark', '夸克网盘原画播放鉴权失败，请重新扫码登录');
    }
    if (lastDlCode === 23018) {
      throw new Error('夸克网盘原画直链暂不可用（触发限流/风控），请稍后重试或手动切换其他线路');
    }
    throw new Error(
      lastDlMsg
        ? `无法获取夸克网盘原画直链：${lastDlMsg}`
        : '无法获取夸克网盘原画直链，请重试、使用外部播放器或手动切换线路'
    );
  } else {
    const hlsStream = await tryCloudHls();
    if (hlsStream) return hlsStream;
  }

  if (lastPlayCode === 21002) {
    throw new Error('云端正在准备转码播放流，请稍候几秒重试或手动切换其他线路');
  }

  throw new Error(lastPlayMsg || '无法获取播放流，请重试或手动切换其他线路');
}

export async function resolveQuarkOwnedFileStream(fid: string): Promise<string> {
  const res = await resolveQuarkOwnedFilePlayback(fid);
  return res.streamUrl;
}

export async function resolveQuarkPlayPlayback(protoUrl: string): Promise<CloudResolvedStream> {
  const rawCookie = getCloudCredentials().quarkCookie.trim();
  if (!rawCookie) {
    throw makeCloudAuthError('quark', '请先登录夸克网盘');
  }
  let cookie = await ensureFreshQuarkSessionCookie(rawCookie);

  const preferMode: 'raw' | 'hls' =
    protoUrl.startsWith('nd:quark:hls:') || protoUrl.startsWith('nd:quark:directhls:')
      ? 'hls'
      : 'raw';

  if (protoUrl.startsWith('nd:quark:search:')) {
    const kw = decodeURIComponent(protoUrl.slice('nd:quark:search:'.length));
    const shares = await fetchPanSouSharesByCloud(kw);
    for (const candidate of shares.filter((s) => s.provider === 'quark').slice(0, 8)) {
      const eps = await listQuarkShareEpisodes(candidate.url);
      if (eps.length > 0) {
        return resolveQuarkPlayPlayback(eps[0].url);
      }
    }
    throw new Error(`未找到《${kw}》可用夸克分享源，请切换其他线路`);
  }

  if (protoUrl.startsWith('nd:quark:share:') || protoUrl.startsWith('quark-share:')) {
    const encoded = protoUrl.startsWith('nd:quark:share:')
      ? protoUrl.slice('nd:quark:share:'.length)
      : protoUrl.replace(/^quark-share:\/*/, '');
    const shareUrl = decodeURIComponent(encoded);
    const episodes = await listQuarkShareEpisodes(shareUrl);
    if (episodes.length === 0) {
      throw new Error('该分享链接已失效，请切换其他线路');
    }
    return resolveQuarkPlayPlayback(episodes[0].url);
  }

  if (
    protoUrl.startsWith('nd:quark:direct:') ||
    protoUrl.startsWith('nd:quark:directhls:') ||
    protoUrl.startsWith('quark-direct:')
  ) {
    const parts = protoUrl.startsWith('nd:quark:directhls:')
      ? protoUrl.slice('nd:quark:directhls:'.length).split(':')
      : protoUrl.startsWith('nd:quark:direct:')
        ? protoUrl.slice('nd:quark:direct:'.length).split(':')
        : protoUrl.replace(/^quark-direct:\/*/, '').split('/');
    const fid = parts[0];
    const fileName = decodeURIComponent(parts[1] || 'video.mp4');
    return resolveQuarkOwnedFilePlayback(fid, fileName, preferMode);
  }

  const rawBody = protoUrl.startsWith('nd:quark:raw:')
    ? protoUrl.slice('nd:quark:raw:'.length)
    : protoUrl.startsWith('nd:quark:hls:')
      ? protoUrl.slice('nd:quark:hls:'.length)
      : protoUrl.startsWith('nd:quark:file:')
        ? protoUrl.slice('nd:quark:file:'.length)
        : protoUrl.replace(/^quark:\/*/, '');
  const tokens = rawBody.includes(':') ? rawBody.split(':') : rawBody.split('/');

  const pwdId = tokens[0] || '';
  let stoken = decodeURIComponent(tokens[1] || '');
  let fid = tokens[2] || '';
  let fidToken = decodeURIComponent(tokens[3] || '');
  let sharePdirFid = tokens.length >= 6 ? decodeURIComponent(tokens[4] || '0') : '0';
  const fileName = decodeURIComponent(
    (tokens.length >= 6 ? tokens.slice(5).join(':') : tokens[4]) || 'video.mp4'
  );

  const cachedQuarkShare = pwdId ? getFreshShareSession('quark', pwdId) : null;
  if (cachedQuarkShare) {
    if (cachedQuarkShare.stoken) {
      stoken = cachedQuarkShare.stoken;
    }
    const cachedFidTk = cachedQuarkShare.fidTokens.get(fid);
    if (cachedFidTk) {
      fidToken = cachedFidTk;
    }
  }

  return withProviderTempLock('quark', async () => {
    const tempDirFid = await ensureQuarkTempDir(cookie);

    if (tempDirFid !== '0') {
      const cachedItems = await listQuarkUserDir(tempDirFid, cookie);
      const hit = cachedItems.find(
        (item) =>
          !item.dir &&
          item.file_name === fileName &&
          !isTempRecentlyDeleted('quark', item.fid)
      );
      if (hit?.fid) {
        try {
          const stream = await resolveQuarkOwnedFilePlayback(hit.fid, fileName, preferMode);
          trackActiveNetdiskTemp({
            provider: 'quark',
            itemId: hit.fid,
            fileName,
            containerId: tempDirFid,
            trackedAt: Date.now(),
          });
          const subs = await resolveQuarkShareSubtitlesTs(
            pwdId,
            stoken,
            tempDirFid,
            fileName,
            cookie
          );
          if (subs.length > 0) stream.subtitles = subs;
          return stream;
        } catch (err) {
          const msg = err instanceof Error ? err.message : '';
          if (isCloudAuthRequiredError(msg)) {
            throw err;
          }
          // Ghost / deleted cached entry (`file not found [...]`): mark deleted and fall through to fresh save!
          markTempDeleted('quark', hit.fid);
          if (activePlaybackNetdiskTemp?.provider === 'quark' && activePlaybackNetdiskTemp.itemId === hit.fid) {
            activePlaybackNetdiskTemp = null;
          }
          trackedNetdiskTempEntries.delete(`quark::${hit.fid}`);
        }
      }
      const cachedFiles = cachedItems.filter(
        (item) =>
          !item.dir &&
          !isProtectedSyncPathOrName(item.file_name) &&
          !isTempRecentlyDeleted('quark', item.fid)
      );
      if (cachedFiles.length >= 20) {
        const oldest = cachedFiles.slice(12);
        void deleteQuarkFiles(
          oldest.map((x) => x.fid),
          cookie,
          { tempDirFid, fileNames: oldest.map((x) => x.file_name) }
        );
      }
    }

    if (!stoken && pwdId) {
      const initialTokenRes = await requestQuarkStokenDetailed(
        pwdId,
        getSharePasscode('quark', pwdId),
        cookie
      );
      if (initialTokenRes.stoken) {
        stoken = initialTokenRes.stoken;
        setFreshShareSession('quark', pwdId, stoken);
      } else if (isCloudShareDead(initialTokenRes.code, initialTokenRes.message)) {
        throw new Error('该分享链接已失效，请切换其他线路');
      }
    }

    const executeSaveAndWait = async (
      activeStoken: string,
      activeFid: string,
      activeFidToken: string,
      activeSharePdirFid: string
    ): Promise<{ savedFid: string; code?: number; message?: string }> => {
      const saveUrl = new URL('share/sharepage/save', QUARK_DRIVE_BASE);
      saveUrl.searchParams.set('pr', 'ucpro');
      saveUrl.searchParams.set('fr', 'pc');

      const saveRes = await proxyFetch(saveUrl.toString(), {
        method: 'POST',
        ua: QUARK_CLIENT_UA,
        origin: QUARK_ORIGIN,
        referer: QUARK_REFERER,
        cookie,
        captureCookies: true,
        contentType: 'application/json',
        body: JSON.stringify({
          fid_list: [activeFid],
          fid_token_list: [activeFidToken],
          to_pdir_fid: tempDirFid,
          pwd_id: pwdId,
          stoken: activeStoken,
          pdir_fid: activeSharePdirFid || '0',
          scene: 'link',
        }),
      });
      cookie = syncRotatedDriveCookie('quark', cookie, saveRes);
      const saveJson = (await saveRes.json().catch(() => ({}))) as {
        status?: number;
        code?: number;
        message?: string;
        data?: { task_id?: string };
      };

      if (isUpstreamAuthFailure(saveRes.status, saveJson.code, saveJson.status, saveJson.message)) {
        throw makeCloudAuthError('quark', '夸克网盘登录已失效，请重新扫码登录');
      }

      const taskId = saveJson.data?.task_id;
      if (!taskId) {
        return { savedFid: '', code: saveJson.code, message: saveJson.message };
      }

      const taskEndpoint = new URL('task', QUARK_DRIVE_BASE);
      const pollDelays = [60, 120, 180, 260, 340, 420, 420, 420, 420, 420, 420, 420];
      for (let retry = 0; retry < pollDelays.length; retry++) {
        await new Promise((r) => setTimeout(r, pollDelays[retry]));
        const tUrl = new URL(taskEndpoint.toString());
        tUrl.searchParams.set('pr', 'ucpro');
        tUrl.searchParams.set('fr', 'pc');
        tUrl.searchParams.set('task_id', taskId);
        tUrl.searchParams.set('retry_index', String(retry));

        const tRes = await proxyFetch(tUrl.toString(), {
          ua: QUARK_CLIENT_UA,
          origin: QUARK_ORIGIN,
          referer: QUARK_REFERER,
          cookie,
          captureCookies: true,
        });
        cookie = syncRotatedDriveCookie('quark', cookie, tRes);
        const tJson = (await tRes.json().catch(() => ({}))) as {
          status?: number;
          code?: number;
          message?: string;
          data?: {
            status?: number;
            task_title?: string;
            save_as?: { save_as_top_fids?: string[] };
          };
        };

        if (isUpstreamAuthFailure(tRes.status, tJson.code, tJson.status, tJson.message)) {
          throw makeCloudAuthError('quark', '夸克网盘登录已失效，请重新扫码登录');
        }
        if (tJson.code && tJson.code !== 0) {
          return { savedFid: '', code: tJson.code, message: tJson.message };
        }
        if (tJson.data?.status === 2) {
          const topFid = tJson.data.save_as?.save_as_top_fids?.[0] || '';
          if (topFid) return { savedFid: topFid };
          if (tempDirFid !== '0') {
            const refreshed = await listQuarkUserDir(tempDirFid, cookie);
            const byName = refreshed.find(
              (x) => !x.dir && x.file_name === fileName && !isTempRecentlyDeleted('quark', x.fid)
            );
            if (byName?.fid) return { savedFid: byName.fid };
          }
          break;
        }
        if (tJson.data?.status === 3) {
          return { savedFid: '', code: tJson.code, message: tJson.message || '转存失败' };
        }
      }
      return { savedFid: '', message: '转存等待超时' };
    };

    const isQuarkQuotaFailure = (outcome: { code?: number; message?: string }) =>
      outcome.code === 32003 ||
      outcome.code === 31004 ||
      /空间不足|容量不足|空间已满|容量已满|超出容量|超出空间|quota|space\s*not\s*enough/i.test(
        outcome.message || ''
      );

    let saveOutcome = await executeSaveAndWait(stoken, fid, fidToken, sharePdirFid);

    const needsTokenOrFileRefresh =
      !saveOutcome.savedFid &&
      Boolean(pwdId) &&
      (isCloudShareTokenExpired(saveOutcome.code, saveOutcome.message) ||
        saveOutcome.code === 41038 ||
        /文件没有被分享/i.test(saveOutcome.message || ''));

    if (needsTokenOrFileRefresh) {
      let tokenRes = await requestQuarkStokenDetailed(
        pwdId,
        getSharePasscode('quark', pwdId),
        cookie
      );
      if (tokenRes.cookie) cookie = tokenRes.cookie;
      if (
        !isCloudShareDead(tokenRes.code, tokenRes.message) &&
        (!tokenRes.stoken || tokenRes.stoken === stoken)
      ) {
        // Force-flush stale __puus once and re-exchange stoken so a stale session never strands a live share
        cookie = await ensureFreshQuarkSessionCookie(cookie, true);
        const retryTokenRes = await requestQuarkStokenDetailed(
          pwdId,
          getSharePasscode('quark', pwdId),
          cookie
        );
        if (retryTokenRes.cookie) cookie = retryTokenRes.cookie;
        if (retryTokenRes.stoken || isCloudShareDead(retryTokenRes.code, retryTokenRes.message)) {
          tokenRes = retryTokenRes;
        }
      }
      if (tokenRes.stoken) {
        const stokenChanged = tokenRes.stoken !== stoken;
        const effectivePdir = saveOutcome.code === 41038 ? '0' : sharePdirFid;
        stoken = tokenRes.stoken;
        setFreshShareSession('quark', pwdId, stoken);
        if (stokenChanged) {
          saveOutcome = await executeSaveAndWait(stoken, fid, fidToken, effectivePdir);
        }
        if (
          !saveOutcome.savedFid &&
          !isQuarkQuotaFailure(saveOutcome) &&
          !isCloudShareDead(saveOutcome.code, saveOutcome.message)
        ) {
          const refreshedFile = await refreshQuarkShareFileToken(
            pwdId,
            stoken,
            fid,
            effectivePdir,
            fileName,
            cookie
          );
          if (refreshedFile?.isOwner) {
            return resolveQuarkOwnedFilePlayback(refreshedFile.fid, fileName, preferMode);
          }
          if (
            refreshedFile &&
            (refreshedFile.fidToken !== fidToken ||
              refreshedFile.fid !== fid ||
              refreshedFile.parentFid !== sharePdirFid ||
              !stokenChanged)
          ) {
            fid = refreshedFile.fid;
            fidToken = refreshedFile.fidToken;
            sharePdirFid = refreshedFile.parentFid;
            saveOutcome = await executeSaveAndWait(stoken, fid, fidToken, sharePdirFid);
            if (
              !saveOutcome.savedFid &&
              sharePdirFid !== '0' &&
              (saveOutcome.code === 41038 || /文件没有被分享/i.test(saveOutcome.message || ''))
            ) {
              sharePdirFid = '0';
              saveOutcome = await executeSaveAndWait(stoken, fid, fidToken, '0');
            }
          }
        }
      } else if (isCloudShareDead(tokenRes.code, tokenRes.message)) {
        throw new Error('该分享链接已失效，请切换其他线路');
      }
    }

    const isQuotaError = isQuarkQuotaFailure(saveOutcome);
    if (!saveOutcome.savedFid && isQuotaError && tempDirFid !== '0') {
      await cleanupSingleProviderTempCache('quark', false);
      saveOutcome = await executeSaveAndWait(stoken, fid, fidToken, sharePdirFid);
    }

    if (!saveOutcome.savedFid) {
      if (isQuarkQuotaFailure(saveOutcome)) {
        throw new Error('夸克网盘剩余空间不足，请清理空间或切换其他线路');
      }
      if (isCloudShareDead(saveOutcome.code, saveOutcome.message)) {
        throw new Error('该分享链接已失效，请切换其他线路');
      }
      if (isCloudShareTokenExpired(saveOutcome.code, saveOutcome.message)) {
        throw new Error('该资源分享链接已过期，请返回重新进入或切换其他线路');
      }
      throw new Error(
        saveOutcome.message
          ? `转存失败：${saveOutcome.message}`
          : '转存未成功，请检查网盘剩余空间或切换其他线路'
      );
    }

    clearTempDeleted('quark', saveOutcome.savedFid);
    if (tempDirFid !== '0') {
      trackActiveNetdiskTemp({
        provider: 'quark',
        itemId: saveOutcome.savedFid,
        fileName,
        containerId: tempDirFid,
        trackedAt: Date.now(),
      });
    }

    let stream: CloudResolvedStream;
    try {
      stream = await resolveQuarkOwnedFilePlayback(saveOutcome.savedFid, fileName, preferMode);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '';
      if (!isCloudAuthRequiredError(msg) && isFileNotFoundError(undefined, msg)) {
        await new Promise((r) => setTimeout(r, 300));
        stream = await resolveQuarkOwnedFilePlayback(saveOutcome.savedFid, fileName, preferMode);
      } else {
        throw err;
      }
    }
    const subs = await resolveQuarkShareSubtitlesTs(pwdId, stoken, tempDirFid, fileName, cookie);
    if (subs.length > 0) stream.subtitles = subs;
    return stream;
  });
}

async function resolveQuarkShareSubtitlesTs(
  pwdId: string,
  stoken: string,
  tempDirFid: string,
  videoFileName: string,
  cookie: string
): Promise<ExternalSubtitle[]> {
  if (!pwdId || !stoken || !tempDirFid || tempDirFid === '0') return [];
  const cached = getShareSubtitlesCache('quark', pwdId);
  if (!cached) return [];
  const matched = matchSubtitlesForVideo(cached.entries, videoFileName, cached.videoCount);
  if (matched.length === 0) return [];

  try {
    const existing = await listQuarkUserDir(tempDirFid, cookie).catch(() => [] as DriveSortEntry[]);
    const ready: Array<{ fid: string; fileName: string }> = [];
    const toSave: ShareSubtitleEntry[] = [];
    for (const entry of matched) {
      const hit = existing.find(
        (it) =>
          !it.dir &&
          it.file_name === entry.fileName &&
          !isTempRecentlyDeleted('quark', it.fid)
      );
      if (hit?.fid) {
        ready.push({ fid: hit.fid, fileName: entry.fileName });
        trackedNetdiskTempEntries.set(`quark::${hit.fid}`, {
          provider: 'quark',
          itemId: hit.fid,
          fileName: entry.fileName,
          containerId: tempDirFid,
          trackedAt: Date.now(),
        });
      } else {
        toSave.push(entry);
      }
    }

    if (toSave.length > 0) {
      const saveUrl = new URL('share/sharepage/save', QUARK_DRIVE_BASE);
      saveUrl.searchParams.set('pr', 'ucpro');
      saveUrl.searchParams.set('fr', 'pc');
      const saveRes = await proxyFetch(saveUrl.toString(), {
        method: 'POST',
        ua: QUARK_CLIENT_UA,
        origin: QUARK_ORIGIN,
        referer: QUARK_REFERER,
        cookie,
        contentType: 'application/json',
        signal: createTimeoutSignal(undefined, 4500),
        body: JSON.stringify({
          fid_list: toSave.map((e) => e.fileId),
          fid_token_list: toSave.map((e) => e.fidToken || ''),
          to_pdir_fid: tempDirFid,
          pwd_id: pwdId,
          stoken,
          pdir_fid: toSave[0].pdirFid || '0',
          scene: 'link',
        }),
      }).catch(() => null);
      if (saveRes?.ok) {
        const sj = (await saveRes.json().catch(() => ({}))) as { data?: { task_id?: string } };
        const taskId = sj.data?.task_id;
        if (taskId) {
          for (let retry = 0; retry < 5; retry++) {
            await new Promise((r) => setTimeout(r, [80, 150, 250, 350, 450][retry]));
            const tUrl = new URL('task', QUARK_DRIVE_BASE);
            tUrl.searchParams.set('pr', 'ucpro');
            tUrl.searchParams.set('fr', 'pc');
            tUrl.searchParams.set('task_id', taskId);
            tUrl.searchParams.set('retry_index', String(retry));
            const tRes = await proxyFetch(tUrl.toString(), {
              ua: QUARK_CLIENT_UA,
              origin: QUARK_ORIGIN,
              referer: QUARK_REFERER,
              cookie,
              signal: createTimeoutSignal(undefined, 3000),
            }).catch(() => null);
            if (!tRes?.ok) break;
            const tj = (await tRes.json().catch(() => ({}))) as {
              data?: { status?: number; save_as?: { save_as_top_fids?: string[] } };
            };
            if (tj.data?.status === 2) {
              const fids = tj.data.save_as?.save_as_top_fids || [];
              fids.forEach((fid, idx) => {
                const ent = toSave[idx];
                if (fid && ent) {
                  clearTempDeleted('quark', fid);
                  trackedNetdiskTempEntries.set(`quark::${fid}`, {
                    provider: 'quark',
                    itemId: fid,
                    fileName: ent.fileName,
                    containerId: tempDirFid,
                    trackedAt: Date.now(),
                  });
                  ready.push({ fid, fileName: ent.fileName });
                }
              });
              break;
            }
            if (tj.data?.status === 3) break;
          }
        }
      }
    }

    if (ready.length === 0) return [];
    const dlUrl = new URL('file/download', QUARK_DRIVE_BASE);
    dlUrl.searchParams.set('pr', 'ucpro');
    dlUrl.searchParams.set('fr', 'pc');
    const dlRes = await proxyFetch(dlUrl.toString(), {
      method: 'POST',
      ua: QUARK_CLIENT_UA_2520,
      origin: QUARK_ORIGIN,
      referer: QUARK_REFERER,
      cookie,
      contentType: 'application/json',
      signal: createTimeoutSignal(undefined, 4500),
      body: JSON.stringify({ fids: ready.map((r) => r.fid) }),
    }).catch(() => null);
    if (!dlRes?.ok) return [];
    const dj = (await dlRes.json().catch(() => ({}))) as {
      data?: Array<{ fid?: string; file_name?: string; download_url?: string }>;
    };
    const nameMap = new Map(ready.map((r) => [r.fid, r.fileName]));
    const out: ExternalSubtitle[] = [];
    for (const item of dj.data || []) {
      if (!item.download_url) continue;
      const fname = item.file_name || (item.fid ? nameMap.get(item.fid) : '') || '';
      const format = inferSubtitleFormat(fname) || inferSubtitleFormat(item.download_url);
      const lang = inferSubtitleLang(fname);
      out.push({
        url: buildProxiedUrl(item.download_url, {
          ua: QUARK_CLIENT_UA_2520,
          referer: QUARK_REFERER,
          cookie,
          isMediaStream: false,
          isCloudNetdisk: true,
        }),
        name: formatSubtitleDisplayName(fname, lang, format),
        lang,
        format,
      });
    }
    return dedupeExternalSubtitles(out);
  } catch {
    return [];
  }
}

export async function resolveQuarkPlayStream(protoUrl: string): Promise<string> {
  const res = await resolveQuarkPlayPlayback(protoUrl);
  return res.streamUrl;
}

async function listUcUserDir(
  pdirFid: string,
  cookie: string,
  activeUa = UC_PC_UA
): Promise<DriveSortEntry[]> {
  const sortUrl = new URL(
    `/1/clouddrive/file/sort?pr=UCBrowser&fr=pc&pdir_fid=${encodeURIComponent(pdirFid)}&_page=1&_size=100&_sort=file_type:asc,updated_at:desc`,
    UC_PC_API_BASE
  ).toString();
  let res = await proxyFetch(sortUrl, {
    ua: activeUa,
    origin: UC_DRIVE_ORIGIN,
    referer: UC_DRIVE_REFERER,
    cookie,
    captureCookies: true,
  });
  syncRotatedDriveCookie('uc', cookie, res);
  let json = (await res.json().catch(() => ({}))) as {
    status?: number;
    code?: number;
    message?: string;
    data?: { list?: DriveSortEntry[] };
  };
  if (
    isUpstreamAuthFailure(res.status, json.code, json.status, json.message) &&
    activeUa !== BROWSER_HTML_UA
  ) {
    res = await proxyFetch(sortUrl, {
      ua: BROWSER_HTML_UA,
      origin: UC_DRIVE_ORIGIN,
      referer: UC_DRIVE_REFERER,
      cookie,
      captureCookies: true,
    });
    syncRotatedDriveCookie('uc', cookie, res);
    json = (await res.json().catch(() => ({}))) as typeof json;
  }
  if (isUpstreamAuthFailure(res.status, json.code, json.status, json.message)) {
    throw makeCloudAuthError('uc', 'UC 网盘登录已失效，请重新扫码登录');
  }
  return json.data?.list || [];
}

async function purgeUcRecycleEntries(
  cookie: string,
  opts: {
    matchFids?: Set<string>;
    matchTempDirFid?: string;
    matchNames?: Set<string>;
    excludeFid?: string;
  } = {}
): Promise<number> {
  const hasAnyMatcher =
    Boolean(opts.matchFids && opts.matchFids.size > 0) ||
    Boolean(opts.matchTempDirFid && opts.matchTempDirFid !== '0') ||
    Boolean(opts.matchNames && opts.matchNames.size > 0);
  if (!hasAnyMatcher) return 0;

  try {
    const listUrl = new URL(
      '/1/clouddrive/file/recycle/list?pr=UCBrowser&fr=pc&_page=1&_size=100&_sort=file_type:asc,updated_at:desc',
      UC_PC_API_BASE
    ).toString();
    let usedUa = UC_PC_UA;
    let listRes = await proxyFetch(listUrl, {
      ua: usedUa,
      origin: UC_DRIVE_ORIGIN,
      referer: UC_DRIVE_REFERER,
      cookie,
      captureCookies: true,
    });
    cookie = syncRotatedDriveCookie('uc', cookie, listRes);
    let listJson = (await listRes.json().catch(() => ({}))) as {
      status?: number;
      code?: number;
      message?: string;
      data?: { list?: ClouddriveRecycleEntry[] };
    };
    if (isUpstreamAuthFailure(listRes.status, listJson.code, listJson.status, listJson.message)) {
      usedUa = BROWSER_HTML_UA;
      listRes = await proxyFetch(listUrl, {
        ua: usedUa,
        origin: UC_DRIVE_ORIGIN,
        referer: UC_DRIVE_REFERER,
        cookie,
        captureCookies: true,
      });
      cookie = syncRotatedDriveCookie('uc', cookie, listRes);
      listJson = (await listRes.json().catch(() => ({}))) as typeof listJson;
    }

    const entries = listJson.data?.list || [];
    const matchedRecordIds: string[] = [];
    for (const entry of entries) {
      const recId = (entry.record_id || '').trim();
      const fid = (entry.fid || '').trim();
      const name = (entry.file_name || '').trim();
      if (!recId) continue;
      if (isProtectedSyncPathOrName(name)) continue;
      if (opts.excludeFid && fid && fid === opts.excludeFid) continue;

      const byFid = Boolean(fid && opts.matchFids?.has(fid));
      const byTempDir = Boolean(
        opts.matchTempDirFid &&
          opts.matchTempDirFid !== '0' &&
          entry.pdir_fid &&
          entry.pdir_fid === opts.matchTempDirFid
      );
      const byName = Boolean(name && opts.matchNames?.has(name));
      if (byFid || byTempDir || byName) {
        matchedRecordIds.push(recId);
      }
    }
    if (matchedRecordIds.length === 0) return 0;

    const removeUrl = new URL('/1/clouddrive/file/recycle/remove?pr=UCBrowser&fr=pc', UC_PC_API_BASE).toString();
    await proxyFetch(removeUrl, {
      method: 'POST',
      ua: usedUa,
      origin: UC_DRIVE_ORIGIN,
      referer: UC_DRIVE_REFERER,
      cookie,
      contentType: 'application/json',
      body: JSON.stringify({
        select_mode: 2,
        record_list: matchedRecordIds,
      }),
    }).catch(() => {});
    return matchedRecordIds.length;
  } catch {
    return 0;
  }
}

async function deleteUcFiles(
  fids: string[],
  cookie: string,
  opts: { purgeRecycle?: boolean; tempDirFid?: string; fileNames?: string[]; excludeFid?: string } = {}
): Promise<void> {
  const safeFids = Array.from(
    new Set(fids.map((f) => f.trim()).filter((f) => f && f !== '0' && f !== opts.tempDirFid))
  );
  if (safeFids.length === 0) return;
  for (const f of safeFids) markTempDeleted('uc', f);

  const delUrl = new URL('/1/clouddrive/file/delete?pr=UCBrowser&fr=pc', UC_PC_API_BASE).toString();
  const delRes = await proxyFetch(delUrl, {
    method: 'POST',
    ua: UC_PC_UA,
    origin: UC_DRIVE_ORIGIN,
    referer: UC_DRIVE_REFERER,
    cookie,
    contentType: 'application/json',
    body: JSON.stringify({
      action_type: 2,
      filelist: safeFids,
      exclude_fids: [],
    }),
  }).catch(() => null);

  if (delRes && delRes.ok) {
    const delJson = (await delRes.json().catch(() => ({}))) as {
      data?: { task_id?: string };
    };
    const taskId = delJson.data?.task_id;
    if (taskId) {
      const delays = [80, 140, 220, 320, 420];
      for (let retry = 0; retry < delays.length; retry++) {
        await new Promise((r) => setTimeout(r, delays[retry]));
        const tUrl = new URL('/1/clouddrive/task', UC_PC_API_BASE);
        tUrl.searchParams.set('pr', 'UCBrowser');
        tUrl.searchParams.set('fr', 'pc');
        tUrl.searchParams.set('task_id', taskId);
        tUrl.searchParams.set('retry_index', String(retry));
        const tRes = await proxyFetch(tUrl.toString(), {
          ua: UC_PC_UA,
          origin: UC_DRIVE_ORIGIN,
          referer: UC_DRIVE_REFERER,
          cookie,
        }).catch(() => null);
        if (!tRes) break;
        const tJson = (await tRes.json().catch(() => ({}))) as {
          code?: number;
          data?: { status?: number };
        };
        if ((tJson.code && tJson.code !== 0) || tJson.data?.status === 2 || tJson.data?.status === 3) {
          break;
        }
      }
    }
  }

  if (opts.purgeRecycle !== false) {
    await purgeUcRecycleEntries(cookie, {
      matchFids: new Set(safeFids),
      matchTempDirFid: opts.tempDirFid,
      matchNames: opts.fileNames ? new Set(opts.fileNames) : undefined,
      excludeFid: opts.excludeFid,
    });
  }
}

async function findUcTempDirFid(cookie: string): Promise<string> {
  const cacheKey = `uc:${cookie.slice(0, 48)}`;
  const memFid = cachedTempDirFidByProvider.get(cacheKey);
  if (memFid && memFid !== '0') return memFid;
  try {
    const rootItems = await listUcUserDir('0', cookie);
    const existing = rootItems.find(
      (item) => item.dir === true && item.file_name === CLOUD_TEMP_DIR_NAME
    );
    if (existing?.fid && existing.fid !== '0') {
      cachedTempDirFidByProvider.set(cacheKey, existing.fid);
      return existing.fid;
    }
  } catch {
    // ignore
  }
  return '';
}

export async function resolveUcPlayPlayback(protoUrl: string): Promise<CloudResolvedStream> {
  const rawCookie = getCloudCredentials().ucCookie.trim();
  if (!isValidUcCookie(rawCookie)) {
    throw makeCloudAuthError('uc', '请先登录 UC 网盘');
  }
  let cookie = await ensureFreshUcSessionCookie(rawCookie);

  const preferMode: 'raw' | 'hls' = protoUrl.startsWith('nd:uc:hls:') ? 'hls' : 'raw';

  if (protoUrl.startsWith('nd:uc:search:')) {
    const kw = decodeURIComponent(protoUrl.slice('nd:uc:search:'.length));
    const shares = await fetchPanSouSharesByCloud(kw);
    for (const candidate of shares.filter((s) => s.provider === 'uc').slice(0, 6)) {
      const eps = await listUcShareEpisodes(candidate.url);
      if (eps.length > 0) {
        return resolveUcPlayPlayback(eps[0].url);
      }
    }
    throw new Error(`未找到《${kw}》可用 UC 分享源，请切换其他线路`);
  }

  if (protoUrl.startsWith('nd:uc:share:')) {
    const shareUrl = decodeURIComponent(protoUrl.slice('nd:uc:share:'.length));
    const episodes = await listUcShareEpisodes(shareUrl);
    if (episodes.length === 0) {
      throw new Error('该分享链接已失效，请切换其他线路');
    }
    return resolveUcPlayPlayback(episodes[0].url);
  }

  const rawBody = protoUrl.startsWith('nd:uc:raw:')
    ? protoUrl.slice('nd:uc:raw:'.length)
    : protoUrl.startsWith('nd:uc:hls:')
      ? protoUrl.slice('nd:uc:hls:'.length)
      : protoUrl.slice('nd:uc:file:'.length);
  const tokens = rawBody.split(':');
  const pwdId = tokens[0] || '';
  let stoken = decodeURIComponent(tokens[1] || '');
  let fid = tokens[2] || '';
  let fidToken = decodeURIComponent(tokens[3] || '');
  let sharePdirFid = tokens.length >= 6 ? decodeURIComponent(tokens[4] || '0') : '0';
  const fileName = decodeURIComponent(
    (tokens.length >= 6 ? tokens.slice(5).join(':') : tokens[4]) || 'video.mp4'
  );

  const cachedUcShare = pwdId ? getFreshShareSession('uc', pwdId) : null;
  if (cachedUcShare) {
    if (cachedUcShare.stoken) {
      stoken = cachedUcShare.stoken;
    }
    const cachedFidTk = cachedUcShare.fidTokens.get(fid);
    if (cachedFidTk) {
      fidToken = cachedFidTk;
    }
  }

  // Step 1: Try authenticated TVBox缓存 save first to acquire account-tier download speed.
  // If a stale __puus triggers 401, strip __puus & force-flush once; if save auth still fails,
  // fall back to `entry=ft` direct share download (`__pugs` + 32x parallel Range) before throwing.
  let savedFid = '';
  let saveHitAuthFailure = false;
  let ucShareDead = false;
  let ucStokenRefreshed = false;
  let ucFidTokenRefreshed = false;

  const refreshUcShareSession = async (forceFidRefresh = false): Promise<boolean> => {
    if (!pwdId) return false;
    if (!ucStokenRefreshed) {
      ucStokenRefreshed = true;
      const tokenRes = await requestUcStokenDetailed(
        pwdId,
        getSharePasscode('uc', pwdId),
        cookie
      );
      if (tokenRes.cookie) cookie = tokenRes.cookie;
      if (tokenRes.stoken) {
        const stokenChanged = tokenRes.stoken !== stoken;
        stoken = tokenRes.stoken;
        setFreshShareSession('uc', pwdId, stoken);
        if (stokenChanged && !forceFidRefresh) {
          return true;
        }
      } else if (isCloudShareDead(tokenRes.code, tokenRes.message)) {
        ucShareDead = true;
        return false;
      }
    }

    if (!ucFidTokenRefreshed && stoken) {
      ucFidTokenRefreshed = true;
      const refreshedFile = await refreshUcShareFileToken(
        pwdId,
        stoken,
        fid,
        sharePdirFid,
        fileName,
        cookie
      );
      if (
        refreshedFile &&
        (refreshedFile.fidToken !== fidToken ||
          refreshedFile.fid !== fid ||
          refreshedFile.parentFid !== sharePdirFid)
      ) {
        fid = refreshedFile.fid;
        fidToken = refreshedFile.fidToken;
        sharePdirFid = refreshedFile.parentFid;
        return true;
      }
    }

    return false;
  };

  if (!stoken && pwdId) {
    await refreshUcShareSession(false);
    if (ucShareDead) {
      throw new Error('该分享链接已失效，请切换其他线路');
    }
  }

  let reusedCachedFid = false;
  const runAuthenticatedUcSave = async (skipCachedLookup = false): Promise<string> => {
    const tempDirFid = await ensureUcTempDir(cookie);
    if (!skipCachedLookup && tempDirFid !== '0') {
      const cachedItems = await listUcUserDir(tempDirFid, cookie);
      cookie = getCloudCredentials().ucCookie.trim() || cookie;
      const hit = cachedItems.find(
        (item) =>
          !item.dir &&
          item.file_name === fileName &&
          !isTempRecentlyDeleted('uc', item.fid)
      );
      if (hit?.fid) {
        reusedCachedFid = true;
        trackActiveNetdiskTemp({
          provider: 'uc',
          itemId: hit.fid,
          fileName,
          containerId: tempDirFid,
          trackedAt: Date.now(),
        });
        return hit.fid;
      }
      const cachedFiles = cachedItems.filter(
        (item) =>
          !item.dir &&
          !isProtectedSyncPathOrName(item.file_name) &&
          !isTempRecentlyDeleted('uc', item.fid)
      );
      if (cachedFiles.length >= 20) {
        const oldest = cachedFiles.slice(12);
        void deleteUcFiles(
          oldest.map((x) => x.fid),
          cookie,
          { tempDirFid, fileNames: oldest.map((x) => x.file_name) }
        );
      }
    }

    const executeUcSave = async (
      activeUa: string
    ): Promise<{ fid: string; code?: number; message?: string; authFailed?: boolean }> => {
      const saveUrl = new URL('/1/clouddrive/share/sharepage/save', UC_PC_API_BASE);
      saveUrl.searchParams.set('pr', 'UCBrowser');
      saveUrl.searchParams.set('fr', 'pc');
      const saveRes = await proxyFetch(saveUrl.toString(), {
        method: 'POST',
        ua: activeUa,
        origin: UC_DRIVE_ORIGIN,
        referer: UC_DRIVE_REFERER,
        cookie,
        captureCookies: true,
        contentType: 'application/json',
        body: JSON.stringify({
          fid_list: [fid],
          fid_token_list: [fidToken],
          to_pdir_fid: tempDirFid,
          pwd_id: pwdId,
          stoken,
          pdir_fid: sharePdirFid || '0',
          scene: 'link',
        }),
      });
      cookie = syncRotatedDriveCookie('uc', cookie, saveRes);
      const saveJson = (await saveRes.json().catch(() => ({}))) as {
        status?: number;
        code?: number;
        message?: string;
        data?: { task_id?: string };
      };

      if (isUpstreamAuthFailure(saveRes.status, saveJson.code, saveJson.status, saveJson.message)) {
        return { fid: '', code: saveJson.code, message: saveJson.message, authFailed: true };
      }

      const taskId = saveJson.data?.task_id;
      if (!taskId) {
        return { fid: '', code: saveJson.code, message: saveJson.message };
      }

      const ucPollDelays = [60, 120, 180, 260, 340, 420, 420, 420, 420, 420, 420, 420];
      for (let retry = 0; retry < ucPollDelays.length; retry++) {
        await new Promise((r) => setTimeout(r, ucPollDelays[retry]));
        const tUrl = new URL('/1/clouddrive/task', UC_PC_API_BASE);
        tUrl.searchParams.set('pr', 'UCBrowser');
        tUrl.searchParams.set('fr', 'pc');
        tUrl.searchParams.set('task_id', taskId);
        tUrl.searchParams.set('retry_index', String(retry));
        const tRes = await proxyFetch(tUrl.toString(), {
          ua: activeUa,
          origin: UC_DRIVE_ORIGIN,
          referer: UC_DRIVE_REFERER,
          cookie,
          captureCookies: true,
        });
        cookie = syncRotatedDriveCookie('uc', cookie, tRes);
        const tJson = (await tRes.json().catch(() => ({}))) as {
          code?: number;
          message?: string;
          data?: { status?: number; save_as?: { save_as_top_fids?: string[] } };
        };
        if (tJson.code && tJson.code !== 0) {
          return { fid: '', code: tJson.code, message: tJson.message };
        }
        if (tJson.data?.status === 2) {
          const topFid = tJson.data.save_as?.save_as_top_fids?.[0] || '';
          if (topFid) return { fid: topFid };
          if (tempDirFid !== '0') {
            const refreshed = await listUcUserDir(tempDirFid, cookie, activeUa);
            const byName = refreshed.find((x) => !x.dir && x.file_name === fileName);
            if (byName?.fid) return { fid: byName.fid };
          }
          break;
        }
        if (tJson.data?.status === 3) {
          return { fid: '', code: tJson.code, message: tJson.message };
        }
      }
      return { fid: '' };
    };

    const isUcQuotaFailure = (outcome: { code?: number; message?: string }) =>
      outcome.code === 32003 ||
      outcome.code === 31004 ||
      /空间不足|容量不足|空间已满|容量已满|超出容量|超出空间|quota|space\s*not\s*enough/i.test(
        outcome.message || ''
      );

    const attemptUcSaveWithUaFallback = async () => {
      let out = await executeUcSave(UC_PC_UA);
      if (out.authFailed) {
        out = await executeUcSave(BROWSER_HTML_UA);
      }
      if (out.authFailed) {
        throw makeCloudAuthError('uc', 'UC 网盘登录已失效，请重新扫码登录');
      }
      return out;
    };

    let ucSave = await attemptUcSaveWithUaFallback();
    const isUcUnsharedFileError = (outcome: { code?: number; message?: string }) =>
      outcome.code === 41038 || /文件没有被分享/i.test(outcome.message || '');
    if (
      !ucSave.fid &&
      pwdId &&
      (isCloudShareTokenExpired(ucSave.code, ucSave.message) || isUcUnsharedFileError(ucSave))
    ) {
      if (await refreshUcShareSession(isUcUnsharedFileError(ucSave))) {
        ucSave = await attemptUcSaveWithUaFallback();
      }
      if (ucShareDead) {
        throw new Error('该分享链接已失效，请切换其他线路');
      }
      if (
        !ucSave.fid &&
        !isUcQuotaFailure(ucSave) &&
        !isCloudShareDead(ucSave.code, ucSave.message) &&
        (await refreshUcShareSession(true))
      ) {
        ucSave = await attemptUcSaveWithUaFallback();
      }
      if (!ucSave.fid && isUcUnsharedFileError(ucSave) && sharePdirFid !== '0') {
        sharePdirFid = '0';
        ucSave = await attemptUcSaveWithUaFallback();
      }
    }
    if (!ucSave.fid && isUcQuotaFailure(ucSave) && tempDirFid !== '0') {
      await cleanupSingleProviderTempCache('uc', false);
      ucSave = await attemptUcSaveWithUaFallback();
    }
    if (!ucSave.fid && isCloudShareDead(ucSave.code, ucSave.message)) {
      ucShareDead = true;
    }
    if (ucSave.fid && tempDirFid !== '0') {
      reusedCachedFid = false;
      clearTempDeleted('uc', ucSave.fid);
      trackActiveNetdiskTemp({
        provider: 'uc',
        itemId: ucSave.fid,
        fileName,
        containerId: tempDirFid,
        trackedAt: Date.now(),
      });
    }
    return ucSave.fid;
  };

  return withProviderTempLock('uc', async () => {
    for (let saveTry = 0; saveTry < 2; saveTry++) {
      try {
        savedFid = await runAuthenticatedUcSave(false);
        saveHitAuthFailure = false;
        break;
      } catch (err) {
        const msg = err instanceof Error ? err.message : '';
        if (isCloudAuthRequiredError(msg)) {
          saveHitAuthFailure = true;
          cachedTempDirFidByProvider.clear();
          if (saveTry === 0) {
            cookie = await ensureFreshUcSessionCookie(cookie, true);
            continue;
          }
        }
        break;
      }
    }

    const requestUcDownloadStream = async (
      dlBody: Record<string, unknown>,
      activeCookie: string | undefined
    ): Promise<{
      stream: CloudResolvedStream | null;
      authFailed: boolean;
      code?: number;
      message?: string;
    }> => {
      const isOwnedFile = !('pwd_id' in dlBody);
      const variants: Array<{ query: string; ua: string }> = isOwnedFile
        ? [
            { query: 'pr=UCBrowser&fr=pc&sys=win32&ve=1.6.1', ua: UC_CLOUD_UA },
            { query: 'entry=ft&pr=UCBrowser&fr=pc', ua: UC_PC_UA },
          ]
        : [{ query: 'entry=ft&pr=UCBrowser&fr=pc', ua: UC_PC_UA }];

      let lastCode: number | undefined;
      let lastMessage: string | undefined;
      let sawAuthRejected = false;
      let currentCookie = activeCookie;

      for (const variant of variants) {
        const dlUrl = `${UC_PC_API_BASE}/1/clouddrive/file/download?${variant.query}`;
        const directRes = await proxyFetch(dlUrl, {
          method: 'POST',
          ua: variant.ua,
          origin: UC_DRIVE_ORIGIN,
          referer: UC_DRIVE_REFERER,
          cookie: currentCookie,
          captureCookies: true,
          contentType: 'application/json',
          body: JSON.stringify(dlBody),
        });
        const setCk = directRes.headers.get('X-TVBox-Set-Cookie') || '';
        let mergedStreamCookie = currentCookie || '';
        if (setCk) {
          mergedStreamCookie = mergeCookies(mergedStreamCookie, setCk);
          if (currentCookie) {
            cookie = syncRotatedDriveCookie('uc', cookie, directRes);
            currentCookie = cookie;
          }
        }

        const directJson = (await directRes.json().catch(() => ({}))) as {
          status?: number;
          code?: number;
          data?: Array<{ download_url?: string }>;
          message?: string;
        };
        if (
          isUpstreamAuthFailure(
            directRes.status,
            directJson.code,
            directJson.status,
            directJson.message
          )
        ) {
          return {
            stream: null,
            authFailed: true,
            code: directJson.code,
            message: directJson.message,
          };
        }

        lastCode = directJson.code;
        lastMessage = directJson.message;
        const downloadUrl = directJson.data?.[0]?.download_url || '';
        if (!downloadUrl) {
          continue;
        }

        const compactedCk = compactCloudCookieForUrl(mergedStreamCookie);
        const liveness = await probeRawStreamPlayable(downloadUrl, {
          ua: variant.ua,
          referer: UC_DRIVE_REFERER,
          cookie: compactedCk,
        });
        if (liveness === 'ok') {
          return {
            stream: {
              streamUrl: buildProxiedUrl(downloadUrl, {
                ua: variant.ua,
                referer: UC_DRIVE_REFERER,
                cookie: compactedCk,
                isMediaStream: true,
                isCloudNetdisk: true,
              }),
              rawUrl: downloadUrl,
              format: /\.mkv$/i.test(fileName) ? 'mkv' : 'mp4',
              resolutionLabel: '原画',
            },
            authFailed: false,
          };
        }
        if (liveness === 'auth_rejected') {
          sawAuthRejected = true;
        }
      }
      return { stream: null, authFailed: sawAuthRejected, code: lastCode, message: lastMessage };
    };

    const tryUcRawDownload = async (): Promise<CloudResolvedStream | null> => {
      for (let round = 0; round < 2; round++) {
        if (savedFid) {
          for (let attempt = 0; attempt < 2; attempt++) {
            const ownedOut = await requestUcDownloadStream({ fids: [savedFid] }, cookie);
            if (ownedOut.stream) return ownedOut.stream;
            if (ownedOut.authFailed && attempt === 0) {
              cookie = await ensureFreshUcSessionCookie(cookie, true);
              continue;
            }
            if (ownedOut.authFailed) {
              saveHitAuthFailure = true;
            }
            break;
          }
          if (round === 0 && reusedCachedFid && !saveHitAuthFailure) {
            markTempDeleted('uc', savedFid);
            if (activePlaybackNetdiskTemp?.provider === 'uc' && activePlaybackNetdiskTemp.itemId === savedFid) {
              activePlaybackNetdiskTemp = null;
            }
            trackedNetdiskTempEntries.delete(`uc::${savedFid}`);
            reusedCachedFid = false;
            savedFid = await runAuthenticatedUcSave(true).catch(() => '');
            if (savedFid) continue;
          }
        }
        break;
      }

      // Fallback: direct share download via `entry=ft` (`__pugs` capture + parallel Range engine)
      if (fid && pwdId && stoken) {
        for (let shareAttempt = 0; shareAttempt < 3; shareAttempt++) {
          const sharePayload = {
            fids: [fid],
            pwd_id: pwdId,
            stoken,
            fids_token: [fidToken],
          };
          const withCookieOut = await requestUcDownloadStream(sharePayload, cookie || undefined);
          if (withCookieOut.stream) return withCookieOut.stream;

          if (isCloudShareTokenExpired(withCookieOut.code, withCookieOut.message)) {
            if (await refreshUcShareSession(shareAttempt > 0)) {
              continue;
            }
          }

          if (cookie) {
            const cleanAnonOut = await requestUcDownloadStream(sharePayload, undefined);
            if (cleanAnonOut.stream) return cleanAnonOut.stream;
            if (isCloudShareTokenExpired(cleanAnonOut.code, cleanAnonOut.message)) {
              if (await refreshUcShareSession(shareAttempt > 0)) {
                continue;
              }
            }
            if (cleanAnonOut.authFailed) saveHitAuthFailure = true;
          } else if (withCookieOut.authFailed) {
            saveHitAuthFailure = true;
          }
          break;
        }
      }

      return null;
    };

    const tryUcCloudHls = async (): Promise<CloudResolvedStream | null> => {
      if (!savedFid) return null;
      const callUcVideoPlay = async (resolutions: string, activeUa = UC_PC_UA) => {
        const playUrl = new URL('/1/clouddrive/file/v2/play', UC_PC_API_BASE);
        playUrl.searchParams.set('pr', 'UCBrowser');
        playUrl.searchParams.set('fr', 'pc');
        const pRes = await proxyFetch(playUrl.toString(), {
          method: 'POST',
          ua: activeUa,
          origin: UC_DRIVE_ORIGIN,
          referer: UC_DRIVE_REFERER,
          cookie,
          captureCookies: true,
          contentType: 'application/json',
          body: JSON.stringify({
            fid: savedFid,
            resolutions,
            supports: 'fmp4,m3u8',
          }),
        });
        cookie = syncRotatedDriveCookie('uc', cookie, pRes);
        const pJson = (await pRes.json().catch(() => ({}))) as {
          status?: number;
          code?: number;
          message?: string;
          data?: { video_list?: ClouddriveVideoPlayItem[] };
        };
        return { httpStatus: pRes.status, json: pJson, usedUa: activeUa };
      };

      let playAttempt = await callUcVideoPlay('normal,low,high,super,2k,4k', UC_PC_UA);
      if (
        isUpstreamAuthFailure(
          playAttempt.httpStatus,
          playAttempt.json.code,
          playAttempt.json.status,
          playAttempt.json.message
        )
      ) {
        playAttempt = await callUcVideoPlay('normal,low,high,super,2k,4k', BROWSER_HTML_UA);
      }
      if (
        isUpstreamAuthFailure(
          playAttempt.httpStatus,
          playAttempt.json.code,
          playAttempt.json.status,
          playAttempt.json.message
        )
      ) {
        saveHitAuthFailure = true;
        return null;
      }
      const winningPlayUa = playAttempt.usedUa;
      if (playAttempt.json.code === 21111) {
        playAttempt = await callUcVideoPlay('', winningPlayUa);
      }
      const transcodeDelays = [1500, 2200, 3000];
      for (let i = 0; i < transcodeDelays.length && playAttempt.json.code === 21002; i++) {
        await new Promise((r) => setTimeout(r, transcodeDelays[i]));
        playAttempt = await callUcVideoPlay('', winningPlayUa);
      }

      const picked = pickBestCloudHlsVariant(playAttempt.json.data?.video_list || []);
      if (picked) {
        const blobUrl = await fetchAndRewriteCloudHlsManifest(picked.url, {
          ua: winningPlayUa,
          origin: UC_DRIVE_ORIGIN,
          referer: UC_DRIVE_REFERER,
          cookie,
        });
        if (blobUrl) {
          return {
            streamUrl: blobUrl,
            rawUrl: picked.url,
            format: 'hls',
            resolutionLabel: picked.label,
          };
        }
      }
      return null;
    };

    if (preferMode === 'raw') {
      const raw = await tryUcRawDownload();
      if (raw) {
        const subs = await resolveUcShareSubtitlesTs(pwdId, stoken, fileName, cookie);
        if (subs.length > 0) raw.subtitles = subs;
        return raw;
      }
    } else {
      const hls = await tryUcCloudHls();
      if (hls) {
        const subs = await resolveUcShareSubtitlesTs(pwdId, stoken, fileName, cookie);
        if (subs.length > 0) hls.subtitles = subs;
        return hls;
      }
    }

    if (saveHitAuthFailure) {
      throw makeCloudAuthError('uc', 'UC 网盘登录已失效，请重新扫码登录');
    }
    if (ucShareDead) {
      throw new Error('该分享链接已失效，请切换其他线路');
    }

    throw new Error(
      preferMode === 'raw'
        ? '无法获取 UC 网盘原画直链，请重试、使用外部播放器或手动切换线路'
        : '无法获取 UC 网盘普画播放流，请重试或手动切换线路'
    );
  });
}

async function resolveUcShareSubtitlesTs(
  pwdId: string,
  stoken: string,
  videoFileName: string,
  cookie: string
): Promise<ExternalSubtitle[]> {
  if (!pwdId || !stoken) return [];
  const cached = getShareSubtitlesCache('uc', pwdId);
  if (!cached) return [];
  const matched = matchSubtitlesForVideo(cached.entries, videoFileName, cached.videoCount);
  if (matched.length === 0) return [];
  try {
    const dlRes = await proxyFetch(
      `${UC_PC_API_BASE}/1/clouddrive/file/download?pr=UCBrowser&fr=pc&entry=ft`,
      {
        method: 'POST',
        ua: UC_PC_UA,
        origin: UC_DRIVE_ORIGIN,
        referer: UC_DRIVE_REFERER,
        cookie: cookie || undefined,
        contentType: 'application/json',
        signal: createTimeoutSignal(undefined, 4000),
        body: JSON.stringify({
          fids: matched.map((e) => e.fileId),
          pwd_id: pwdId,
          stoken,
          fids_token: matched.map((e) => e.fidToken || ''),
        }),
      }
    ).catch(() => null);
    if (!dlRes?.ok) return [];
    const dj = (await dlRes.json().catch(() => ({}))) as {
      data?: Array<{ fid?: string; file_name?: string; download_url?: string }>;
    };
    const nameMap = new Map(matched.map((m) => [m.fileId, m.fileName]));
    const out: ExternalSubtitle[] = [];
    for (const item of dj.data || []) {
      if (!item.download_url) continue;
      const fname = item.file_name || (item.fid ? nameMap.get(item.fid) : '') || '';
      const format = inferSubtitleFormat(fname) || inferSubtitleFormat(item.download_url);
      const lang = inferSubtitleLang(fname);
      out.push({
        url: buildProxiedUrl(item.download_url, {
          ua: UC_PC_UA,
          referer: UC_DRIVE_REFERER,
          cookie: cookie || undefined,
          isMediaStream: false,
          isCloudNetdisk: true,
        }),
        name: formatSubtitleDisplayName(fname, lang, format),
        lang,
        format,
      });
    }
    return dedupeExternalSubtitles(out);
  } catch {
    return [];
  }
}

export async function resolveUcPlayStream(protoUrl: string): Promise<string> {
  const res = await resolveUcPlayPlayback(protoUrl);
  return res.streamUrl;
}

async function detectBaiduIsSvip(cookie: string, referer: string): Promise<boolean> {
  const cacheKey = cookie.slice(0, 64);
  const hit = baiduVipTierCache.get(cacheKey);
  if (hit && hit.expiresAt > Date.now()) {
    return hit.isSvip;
  }
  let isSvip = false;
  try {
    const vipUrl = new URL('/rest/2.0/membership/user', BAIDU_PAN_REF_URL);
    vipUrl.searchParams.set('method', 'query');
    vipUrl.searchParams.set('clienttype', '0');
    vipUrl.searchParams.set('app_id', '250528');
    vipUrl.searchParams.set('web', '1');
    const res = await proxyFetch(vipUrl.toString(), {
      ua: BROWSER_HTML_UA,
      referer,
      cookie,
      signal: createTimeoutSignal(undefined, 3500),
    });
    if (res.ok) {
      const json = (await res.json().catch(() => ({}))) as {
        product_infos?: Array<{ product_name?: string; cur_svip_type?: string; end_time?: number }>;
        reminder?: { svip?: { leftseconds?: number } };
        vip_type?: number;
      };
      const nowSec = Math.floor(Date.now() / 1000);
      const hasSvipProduct = Array.isArray(json.product_infos)
        ? json.product_infos.some(
            (p) =>
              (/svip/i.test(p.product_name || '') || Boolean(p.cur_svip_type)) &&
              (!p.end_time || p.end_time > nowSec)
          )
        : false;
      isSvip =
        Number(json.vip_type || 0) >= 2 ||
        Number(json.reminder?.svip?.leftseconds || 0) > 0 ||
        hasSvipProduct;
    }
  } catch {
    isSvip = false;
  }
  baiduVipTierCache.set(cacheKey, { isSvip, expiresAt: Date.now() + 10 * 60 * 1000 });
  return isSvip;
}

interface BaiduUserDirItem {
  fs_id: number | string;
  server_filename: string;
  path: string;
  isdir: number;
  size?: number;
  server_mtime?: number;
}

async function listBaiduUserDir(
  dirPath: string,
  cookie: string,
  referer: string
): Promise<BaiduUserDirItem[]> {
  const listUrl = new URL('/api/list', BAIDU_PAN_REF_URL);
  listUrl.searchParams.set('dir', dirPath);
  listUrl.searchParams.set('order', 'time');
  listUrl.searchParams.set('desc', '1');
  listUrl.searchParams.set('num', '100');
  listUrl.searchParams.set('page', '1');
  listUrl.searchParams.set('web', '1');
  listUrl.searchParams.set('channel', 'chunlei');
  listUrl.searchParams.set('app_id', '250528');
  listUrl.searchParams.set('clienttype', '0');

  const res = await proxyFetch(listUrl.toString(), {
    ua: BROWSER_HTML_UA,
    referer,
    cookie,
  }).catch(() => null);
  if (!res || !res.ok) return [];
  const json = (await res.json().catch(() => ({}))) as {
    errno?: number;
    list?: BaiduUserDirItem[];
  };
  if (json.errno === -6) {
    throw makeCloudAuthError('baidu', '百度网盘登录已失效，请重新扫码登录');
  }
  return Array.isArray(json.list) ? json.list : [];
}

async function ensureBaiduTempDir(
  cookie: string,
  referer: string,
  bdstoken: string
): Promise<string> {
  const targetDir = `/${CLOUD_TEMP_DIR_NAME}`;
  const cacheKey = `baidu:${cookie.slice(0, 48)}`;
  if (cachedTempDirFidByProvider.get(cacheKey) === targetDir) {
    return targetDir;
  }
  try {
    const createUrl = new URL('/api/create', BAIDU_PAN_REF_URL);
    createUrl.searchParams.set('a', 'commit');
    createUrl.searchParams.set('channel', 'chunlei');
    createUrl.searchParams.set('web', '1');
    createUrl.searchParams.set('app_id', '250528');
    createUrl.searchParams.set('clienttype', '0');
    if (bdstoken) createUrl.searchParams.set('bdstoken', bdstoken);

    const body = new URLSearchParams();
    body.set('path', targetDir);
    body.set('isdir', '1');
    body.set('block_list', '[]');

    const res = await proxyFetch(createUrl.toString(), {
      method: 'POST',
      ua: BROWSER_HTML_UA,
      referer,
      cookie,
      contentType: 'application/x-www-form-urlencoded',
      body: body.toString(),
    });
    const json = (await res.json().catch(() => ({}))) as { errno?: number };
    if (json.errno === 0 || json.errno === -8) {
      cachedTempDirFidByProvider.set(cacheKey, targetDir);
      return targetDir;
    }
  } catch {
    // Fall back to root if folder creation fails
  }
  return '/';
}

interface BaiduRecycleItem {
  fs_id?: number | string;
  path?: string;
  server_filename?: string;
}

async function purgeBaiduRecycleEntries(
  cookie: string,
  referer: string,
  bdstoken: string,
  opts: { matchPaths?: Set<string>; matchFsIds?: Set<string>; excludePath?: string } = {}
): Promise<number> {
  try {
    const listUrl = new URL('/api/recycle/list', BAIDU_PAN_REF_URL);
    listUrl.searchParams.set('channel', 'chunlei');
    listUrl.searchParams.set('web', '1');
    listUrl.searchParams.set('app_id', '250528');
    listUrl.searchParams.set('clienttype', '0');
    listUrl.searchParams.set('dir', '/');
    listUrl.searchParams.set('num', '100');
    listUrl.searchParams.set('page', '1');
    listUrl.searchParams.set('order', 'time');
    listUrl.searchParams.set('desc', '1');
    if (bdstoken) listUrl.searchParams.set('bdstoken', bdstoken);

    const listRes = await proxyFetch(listUrl.toString(), {
      ua: BROWSER_HTML_UA,
      referer,
      cookie,
    });
    const listJson = (await listRes.json().catch(() => ({}))) as {
      errno?: number;
      list?: BaiduRecycleItem[];
    };
    const items = Array.isArray(listJson.list) ? listJson.list : [];
    const matchedFsIds: Array<number | string> = [];
    for (const item of items) {
      const path = (item.path || '').trim();
      const name = (item.server_filename || '').trim();
      if (isProtectedSyncPathOrName(path) || isProtectedSyncPathOrName(name)) continue;
      if (opts.excludePath && path && path === opts.excludePath) continue;

      const isTempPath = path.startsWith(`/${CLOUD_TEMP_DIR_NAME}/`);
      const byPath = Boolean(path && opts.matchPaths?.has(path));
      const byFsId = Boolean(item.fs_id != null && opts.matchFsIds?.has(String(item.fs_id)));
      if ((isTempPath || byPath || byFsId) && item.fs_id != null) {
        const numeric = Number(item.fs_id);
        matchedFsIds.push(Number.isSafeInteger(numeric) ? numeric : String(item.fs_id));
      }
    }
    if (matchedFsIds.length === 0) return 0;

    const delUrl = new URL('/api/recycle/delete', BAIDU_PAN_REF_URL);
    delUrl.searchParams.set('async', '2');
    delUrl.searchParams.set('channel', 'chunlei');
    delUrl.searchParams.set('web', '1');
    delUrl.searchParams.set('app_id', '250528');
    delUrl.searchParams.set('clienttype', '0');
    if (bdstoken) delUrl.searchParams.set('bdstoken', bdstoken);

    const body = new URLSearchParams();
    body.set('fidlist', JSON.stringify(matchedFsIds));
    await proxyFetch(delUrl.toString(), {
      method: 'POST',
      ua: BROWSER_HTML_UA,
      referer,
      cookie,
      contentType: 'application/x-www-form-urlencoded',
      body: body.toString(),
    }).catch(() => {});
    return matchedFsIds.length;
  } catch {
    return 0;
  }
}

async function deleteBaiduFiles(
  paths: string[],
  cookie: string,
  referer: string,
  bdstoken: string,
  opts: { purgeRecycle?: boolean; fsIds?: Array<string | number>; excludePath?: string } = {}
): Promise<void> {
  const safePaths = Array.from(
    new Set(
      paths
        .map((p) => (p || '').trim())
        .filter(
          (p) =>
            p.startsWith(`/${CLOUD_TEMP_DIR_NAME}/`) &&
            !p.includes('..') &&
            !isProtectedSyncPathOrName(p) &&
            p !== opts.excludePath
        )
    )
  );
  if (safePaths.length === 0) return;

  const fmUrl = new URL('/api/filemanager', BAIDU_PAN_REF_URL);
  fmUrl.searchParams.set('opera', 'delete');
  fmUrl.searchParams.set('async', '2');
  fmUrl.searchParams.set('onnest', 'fail');
  fmUrl.searchParams.set('channel', 'chunlei');
  fmUrl.searchParams.set('web', '1');
  fmUrl.searchParams.set('app_id', '250528');
  fmUrl.searchParams.set('clienttype', '0');
  if (bdstoken) fmUrl.searchParams.set('bdstoken', bdstoken);

  const body = new URLSearchParams();
  body.set('filelist', JSON.stringify(safePaths));
  await proxyFetch(fmUrl.toString(), {
    method: 'POST',
    ua: BROWSER_HTML_UA,
    referer,
    cookie,
    contentType: 'application/x-www-form-urlencoded',
    body: body.toString(),
  }).catch(() => {});

  if (opts.purgeRecycle !== false) {
    await purgeBaiduRecycleEntries(cookie, referer, bdstoken, {
      matchPaths: new Set(safePaths),
      matchFsIds: opts.fsIds ? new Set(opts.fsIds.map(String)) : undefined,
      excludePath: opts.excludePath,
    });
  }
}

async function fetchBaiduBdstoken(cookie: string, referer: string): Promise<string> {
  const tplUrl = new URL('/api/gettemplatevariable', BAIDU_PAN_REF_URL);
  tplUrl.searchParams.set('clienttype', '0');
  tplUrl.searchParams.set('app_id', '250528');
  tplUrl.searchParams.set('web', '1');
  tplUrl.searchParams.set('fields', '["bdstoken"]');

  const tplRes = await proxyFetch(tplUrl.toString(), { ua: BROWSER_HTML_UA, referer, cookie });
  const tplJson = (await tplRes.json().catch(() => ({}))) as {
    errno?: number;
    result?: { bdstoken?: string };
  };
  if (tplJson.errno === -6) {
    throw makeCloudAuthError('baidu', '百度网盘登录已失效，请重新扫码登录');
  }
  return tplJson.result?.bdstoken || '';
}

async function resolveBaiduOwnedPathPlayback(
  savedPath: string,
  fileName: string,
  cookie: string,
  referer: string,
  bdstoken: string,
  mode: 'auto' | 'hls' | 'raw'
): Promise<CloudResolvedStream> {
  const baiduOrigin = new URL('/', BAIDU_PAN_REF_URL).origin;

  const tryBaiduCloudHls = async (): Promise<CloudResolvedStream | null> => {
    const buildStreamingUrl = (tier: string, adToken?: string): string => {
      const m3u8Url = new URL('/api/streaming', BAIDU_PAN_REF_URL);
      m3u8Url.searchParams.set('app_id', '250528');
      m3u8Url.searchParams.set('clienttype', '0');
      m3u8Url.searchParams.set('channel', 'chunlei');
      m3u8Url.searchParams.set('web', '1');
      m3u8Url.searchParams.set('isplayer', '1');
      m3u8Url.searchParams.set('check_blue', '1');
      m3u8Url.searchParams.set('type', tier);
      if (bdstoken) m3u8Url.searchParams.set('bdstoken', bdstoken);
      m3u8Url.searchParams.set('path', savedPath);
      if (adToken) m3u8Url.searchParams.set('adToken', adToken);
      return m3u8Url.toString();
    };

    for (const tier of ['M3U8_AUTO_4K', 'M3U8_AUTO_1080', 'M3U8_AUTO_720', 'M3U8_AUTO_480']) {
      const firstUrl = buildStreamingUrl(tier);
      let sRes = await proxyFetch(firstUrl, {
        ua: BROWSER_HTML_UA,
        origin: baiduOrigin,
        referer: `${baiduOrigin}/disk/main`,
        cookie,
      }).catch(() => null);
      if (!sRes) continue;

      let text = await sRes.text().catch(() => '');
      let finalM3u8Url = sRes.headers.get('X-Final-Url') || firstUrl;

      // Baidu returns HTTP 400 + `{ errno: 133, adToken: "..." }` on first /api/streaming hit;
      // re-requesting immediately with `adToken` yields a clean full-speed 4K/1080p #EXTM3U (40+ MB/s)!
      if (!text.includes('#EXTM3U') && text.trim().startsWith('{')) {
        try {
          const parsed = JSON.parse(text) as { errno?: number; adToken?: string };
          if (parsed.errno === -6) {
            throw makeCloudAuthError('baidu', '百度网盘登录已失效，请重新扫码登录');
          }
          if (parsed.errno === 133 && parsed.adToken) {
            const secondUrl = buildStreamingUrl(tier, parsed.adToken);
            const sRes2 = await proxyFetch(secondUrl, {
              ua: BROWSER_HTML_UA,
              origin: baiduOrigin,
              referer: `${baiduOrigin}/disk/main`,
              cookie,
            }).catch(() => null);
            if (sRes2) {
              sRes = sRes2;
              text = await sRes2.text().catch(() => '');
              finalM3u8Url = sRes2.headers.get('X-Final-Url') || secondUrl;
            }
          }
        } catch (err) {
          if (err instanceof Error && isCloudAuthRequiredError(err.message)) {
            throw err;
          }
        }
      }

      if (text.includes('#EXTM3U')) {
        const rewritten = rewriteHlsManifestWithProxy(text, finalM3u8Url, {
          ua: BROWSER_HTML_UA,
          origin: baiduOrigin,
          referer: `${baiduOrigin}/disk/main`,
          cookie,
          enablePrefetchPlan: true,
          isCloud: true,
        });
        const blobUrl =
          typeof URL.createObjectURL === 'function'
            ? URL.createObjectURL(
                new Blob([rewritten], { type: 'application/vnd.apple.mpegurl' })
              )
            : `data:application/vnd.apple.mpegurl;charset=utf-8,${encodeURIComponent(rewritten)}`;
        return {
          streamUrl: blobUrl,
          rawUrl: finalM3u8Url,
          format: 'hls',
          resolutionLabel: tier.replace('M3U8_AUTO_', ''),
        };
      }
    }
    return null;
  };

  const tryBaiduRawDownload = async (): Promise<CloudResolvedStream | null> => {
    const diskReferer = `${baiduOrigin}/disk/main`;
    const candidateUrls: string[] = [];

    // 1) `/api/filemetas?dlink=1&web=5&origin=dlna` (matches OpenList PC/DLNA flow)
    const metaUrl = new URL('/api/filemetas', BAIDU_PAN_REF_URL);
    metaUrl.searchParams.set('dlink', '1');
    metaUrl.searchParams.set('web', '5');
    metaUrl.searchParams.set('origin', 'dlna');
    metaUrl.searchParams.set('target', JSON.stringify([savedPath]));

    const metaRes = await proxyFetch(metaUrl.toString(), {
      ua: BROWSER_HTML_UA,
      referer: diskReferer,
      cookie,
    });
    const metaJson = (await metaRes.json().catch(() => ({}))) as {
      errno?: number;
      info?: Array<{ dlink?: string }>;
    };
    if (metaJson.errno === -6) {
      throw makeCloudAuthError('baidu', '百度网盘登录已失效，请重新扫码登录');
    }
    const dlink = metaJson.info?.[0]?.dlink;
    if (dlink) {
      candidateUrls.push(dlink);
    }

    // 2) `/api/mediainfo?type=VideoURL&nom3u8=1&dlink=1&media=1&origin=dlna` (OpenList DLNA video link path)
    try {
      const mediaInfoUrl = new URL('/api/mediainfo', BAIDU_PAN_REF_URL);
      mediaInfoUrl.searchParams.set('type', 'VideoURL');
      mediaInfoUrl.searchParams.set('nom3u8', '1');
      mediaInfoUrl.searchParams.set('dlink', '1');
      mediaInfoUrl.searchParams.set('media', '1');
      mediaInfoUrl.searchParams.set('origin', 'dlna');
      mediaInfoUrl.searchParams.set('path', savedPath);
      const miRes = await proxyFetch(mediaInfoUrl.toString(), {
        ua: 'pan.baidu.com',
        referer: diskReferer,
        cookie,
      });
      const miJson = (await miRes.json().catch(() => ({}))) as {
        dlink?: string;
        url?: string;
        info?: { dlink?: string } | Array<{ dlink?: string }>;
      };
      const miDlink =
        (Array.isArray(miJson.info) ? miJson.info[0]?.dlink : miJson.info?.dlink) ||
        miJson.dlink ||
        miJson.url;
      if (miDlink && /^https?:\/\//i.test(miDlink) && !candidateUrls.includes(miDlink)) {
        candidateUrls.push(miDlink);
      }
    } catch {
      // Optional fast-path fallback; ignore transient errors
    }

    const compactedCk = compactCloudCookieForUrl(cookie);
    // Never pass a mismatched `/s/` share Referer to Baidu PCS dlink; try P2SP 3.0.10.22 and pan.baidu.com UAs first.
    const dlinkProfiles: Array<{ ua: string; referer?: string }> = [
      { ua: 'netdisk;P2SP;3.0.10.22' },
      { ua: 'pan.baidu.com' },
      { ua: 'netdisk;P2SP;3.0.0.8;netdisk;11.12.3;PC;PC-Windows', referer: diskReferer },
    ];
    for (const rawCandidate of candidateUrls) {
      for (const profile of dlinkProfiles) {
        const liveness = await probeRawStreamPlayable(rawCandidate, {
          ua: profile.ua,
          referer: profile.referer,
          cookie: compactedCk,
        });
        if (liveness === 'ok') {
          return {
            streamUrl: buildProxiedUrl(rawCandidate, {
              ua: profile.ua,
              referer: profile.referer,
              cookie: compactedCk,
              isMediaStream: true,
              isCloudNetdisk: true,
            }),
            rawUrl: rawCandidate,
            format: /\.mkv$/i.test(fileName) ? 'mkv' : 'mp4',
            resolutionLabel: '原画',
          };
        }
      }
    }
    return null;
  };

  if (mode === 'raw') {
    const raw = await tryBaiduRawDownload();
    if (raw) return raw;
    throw new Error('无法获取百度网盘原画直链，请重试、使用外部播放器或手动切换线路');
  }

  if (mode === 'hls') {
    const hls = await tryBaiduCloudHls();
    if (hls) return hls;
    throw new Error('无法获取百度网盘转码播放流，请重试或手动切换线路');
  }

  // Unified auto mode: non-SVIP accounts use /api/streaming M3U8_AUTO_4K; SVIP uses raw原画 without silent downgrade.
  const isSvip = await detectBaiduIsSvip(cookie, referer);
  if (!isSvip) {
    const hls = await tryBaiduCloudHls();
    if (hls) return hls;
    const raw = await tryBaiduRawDownload();
    if (raw) return raw;
  } else {
    const raw = await tryBaiduRawDownload();
    if (raw) return raw;
    throw new Error('无法获取百度网盘原画直链，请重试、使用外部播放器或手动切换线路');
  }

  throw new Error('无法获取百度网盘播放流，请检查网盘剩余空间或手动切换线路');
}

export async function resolveBaiduPlayPlayback(protoUrl: string): Promise<CloudResolvedStream> {
  const baseCookie = getCloudCredentials().baiduCookie.trim();
  if (!baseCookie) {
    throw makeCloudAuthError('baidu', '请先登录百度网盘');
  }

  if (protoUrl.startsWith('nd:baidu:search:')) {
    const kw = decodeURIComponent(protoUrl.slice('nd:baidu:search:'.length));
    const shares = await fetchPanSouSharesByCloud(kw);
    for (const candidate of shares.filter((s) => s.provider === 'baidu').slice(0, 5)) {
      const eps = await listBaiduShareEpisodes(candidate.url);
      if (eps.length > 0) {
        return resolveBaiduPlayPlayback(eps[0].url);
      }
    }
    throw new Error(`未找到《${kw}》可用百度网盘分享源，请切换其他线路`);
  }

  if (protoUrl.startsWith('nd:baidu:share:')) {
    const shareUrl = decodeURIComponent(protoUrl.slice('nd:baidu:share:'.length));
    const episodes = await listBaiduShareEpisodes(shareUrl);
    if (episodes.length === 0) {
      throw new Error('该分享链接已失效，请切换其他线路');
    }
    return resolveBaiduPlayPlayback(episodes[0].url);
  }

  if (protoUrl.startsWith('nd:baidu:direct:') || protoUrl.startsWith('nd:baidu:directhls:')) {
    const forceHls = protoUrl.startsWith('nd:baidu:directhls:');
    const encodedPath = forceHls
      ? protoUrl.slice('nd:baidu:directhls:'.length)
      : protoUrl.slice('nd:baidu:direct:'.length);
    const savedPath = decodeURIComponent(encodedPath || '/');
    const fileName = savedPath.split('/').pop() || 'video.mp4';
    const referer = `${new URL('/', BAIDU_PAN_REF_URL).origin}/disk/main`;
    const bdstoken = await fetchBaiduBdstoken(baseCookie, referer);
    return resolveBaiduOwnedPathPlayback(
      savedPath,
      fileName,
      baseCookie,
      referer,
      bdstoken,
      forceHls ? 'hls' : 'auto'
    );
  }

  const mode: 'auto' | 'hls' | 'raw' = protoUrl.startsWith('nd:baidu:hls:')
    ? 'hls'
    : protoUrl.startsWith('nd:baidu:raw:')
      ? 'raw'
      : 'auto';
  const bodySlice = protoUrl.startsWith('nd:baidu:hls:')
    ? protoUrl.slice('nd:baidu:hls:'.length)
    : protoUrl.startsWith('nd:baidu:raw:')
      ? protoUrl.slice('nd:baidu:raw:'.length)
      : protoUrl.slice('nd:baidu:file:'.length);
  const [encShareUrl, fsId, encFileName] = bodySlice.split(':');
  const shareUrl = decodeURIComponent(encShareUrl || '');
  const fileName = decodeURIComponent(encFileName || 'video.mp4');
  const parsed = extractBaiduSurl(shareUrl);
  if (!parsed) {
    throw new Error('无效的百度网盘分享链接');
  }

  const boot = await ensureBaiduShareCookie(
    parsed.surlNo1,
    parsed.fullKey,
    parsed.passcode,
    baseCookie
  );
  const cookie = boot.cookie;
  const referer = boot.referer;
  const bdstoken = await fetchBaiduBdstoken(cookie, referer);

  const shareId = boot.shareId;
  const uk = boot.uk;

  if (!shareId || !uk) {
    throw new Error('该百度网盘分享已失效，请切换其他线路');
  }

  return withProviderTempLock('baidu', async () => {
    const tempDirPath = await ensureBaiduTempDir(cookie, referer, bdstoken);
    const diskReferer = `${new URL('/', BAIDU_PAN_REF_URL).origin}/disk/main`;
    if (tempDirPath !== '/') {
      const cachedItems = await listBaiduUserDir(tempDirPath, cookie, diskReferer);
      const hit = cachedItems.find(
        (item) =>
          item.isdir === 0 &&
          item.server_filename === fileName &&
          !isTempRecentlyDeleted('baidu', item.path)
      );
      if (hit?.path) {
        try {
          const stream = await resolveBaiduOwnedPathPlayback(
            hit.path,
            fileName,
            cookie,
            diskReferer,
            bdstoken,
            mode
          );
          trackActiveNetdiskTemp({
            provider: 'baidu',
            itemId: hit.path,
            fileName,
            containerId: tempDirPath,
            trackedAt: Date.now(),
          });
          return stream;
        } catch (err) {
          const msg = err instanceof Error ? err.message : '';
          if (isCloudAuthRequiredError(msg)) {
            throw err;
          }
          markTempDeleted('baidu', hit.path);
          if (activePlaybackNetdiskTemp?.provider === 'baidu' && activePlaybackNetdiskTemp.itemId === hit.path) {
            activePlaybackNetdiskTemp = null;
          }
          trackedNetdiskTempEntries.delete(`baidu::${hit.path}`);
        }
      }
      const cachedFiles = cachedItems.filter(
        (item) =>
          item.isdir === 0 &&
          !isProtectedSyncPathOrName(item.path) &&
          !isTempRecentlyDeleted('baidu', item.path)
      );
      if (cachedFiles.length >= 16) {
        const oldest = cachedFiles.slice(10);
        void deleteBaiduFiles(
          oldest.map((f) => f.path),
          cookie,
          diskReferer,
          bdstoken,
          { fsIds: oldest.map((f) => f.fs_id) }
        );
      }
    }

    const executeBaiduTransfer = async () => {
      const transferUrl = new URL('/share/transfer', BAIDU_PAN_REF_URL);
      transferUrl.searchParams.set('shareid', String(shareId));
      transferUrl.searchParams.set('from', String(uk));
      if (bdstoken) transferUrl.searchParams.set('bdstoken', bdstoken);
      transferUrl.searchParams.set('channel', 'chunlei');
      transferUrl.searchParams.set('web', '1');
      transferUrl.searchParams.set('clienttype', '0');
      transferUrl.searchParams.set('app_id', '250528');
      transferUrl.searchParams.set('ondup', 'overwrite');

      const tfBody = new URLSearchParams();
      tfBody.set('fsidlist', `[${fsId}]`);
      tfBody.set('path', tempDirPath);

      const tfRes = await proxyFetch(transferUrl.toString(), {
        method: 'POST',
        ua: BROWSER_HTML_UA,
        referer,
        cookie,
        contentType: 'application/x-www-form-urlencoded',
        body: tfBody.toString(),
      });
      return (await tfRes.json().catch(() => ({}))) as {
        errno?: number;
        show_msg?: string;
        errmsg?: string;
        extra?: { list?: Array<{ to?: string }> };
      };
    };

    const isBaiduQuotaFailure = (res: { errno?: number; show_msg?: string; errmsg?: string }) =>
      res.errno === -10 ||
      res.errno === -32 ||
      res.errno === 114 ||
      res.errno === 31075 ||
      res.errno === 31080 ||
      res.errno === 31112 ||
      /空间不足|容量不足|空间已满|容量已满|超出.*(?:容量|空间|上限)|quota|space/i.test(
        `${res.show_msg || ''} ${res.errmsg || ''}`
      );

    let tfJson = await executeBaiduTransfer();

    if (tfJson.errno === -4 || tfJson.errno === -6) {
      throw makeCloudAuthError('baidu', '百度网盘登录已失效，请重新扫码登录');
    }

    if (
      tfJson.errno &&
      tfJson.errno !== 0 &&
      tfJson.errno !== 12 &&
      !tfJson.extra?.list?.[0]?.to &&
      isBaiduQuotaFailure(tfJson) &&
      tempDirPath !== '/'
    ) {
      await cleanupSingleProviderTempCache('baidu', false);
      tfJson = await executeBaiduTransfer();
      if (tfJson.errno === -4 || tfJson.errno === -6) {
        throw makeCloudAuthError('baidu', '百度网盘登录已失效，请重新扫码登录');
      }
    }

    const fallbackDirPrefix = tempDirPath === '/' ? '' : tempDirPath;
    const savedPath = tfJson.extra?.list?.[0]?.to || `${fallbackDirPrefix}/${fileName}`;
    if (tfJson.errno && tfJson.errno !== 0 && tfJson.errno !== 12 && !tfJson.extra?.list?.[0]?.to) {
      if (isBaiduQuotaFailure(tfJson)) {
        throw new Error('百度网盘剩余空间不足，请清理空间或切换其他线路');
      }
      throw new Error(tfJson.show_msg || '百度网盘转存失败，请检查剩余空间或切换其他线路');
    }

    clearTempDeleted('baidu', savedPath);
    if (savedPath.startsWith(`/${CLOUD_TEMP_DIR_NAME}/`)) {
      trackActiveNetdiskTemp({
        provider: 'baidu',
        itemId: savedPath,
        fileName,
        containerId: tempDirPath,
        trackedAt: Date.now(),
      });
    }

    const stream = await resolveBaiduOwnedPathPlayback(
      savedPath,
      fileName,
      cookie,
      diskReferer,
      bdstoken,
      mode
    );
    const parsedBaidu = extractBaiduSurl(shareUrl);
    if (parsedBaidu?.surlNo1) {
      const subs = await resolveBaiduShareSubtitlesTs(
        parsedBaidu.surlNo1,
        String(shareId),
        String(uk),
        tempDirPath,
        fileName,
        cookie,
        referer,
        diskReferer,
        bdstoken
      );
      if (subs.length > 0) stream.subtitles = subs;
    }
    return stream;
  });
}

async function resolveBaiduShareSubtitlesTs(
  surlNo1: string,
  shareId: string,
  uk: string,
  tempDirPath: string,
  videoFileName: string,
  cookie: string,
  referer: string,
  diskReferer: string,
  bdstoken: string
): Promise<ExternalSubtitle[]> {
  const cached = getShareSubtitlesCache('baidu', surlNo1);
  if (!cached || !shareId || !uk) return [];
  const matched = matchSubtitlesForVideo(cached.entries, videoFileName, cached.videoCount);
  if (matched.length === 0) return [];
  try {
    const existing = await listBaiduUserDir(tempDirPath, cookie, diskReferer).catch(
      () => [] as BaiduUserDirItem[]
    );
    const ready: Array<{ path: string; fileName: string }> = [];
    const toTransfer: ShareSubtitleEntry[] = [];
    for (const entry of matched) {
      const hit = existing.find(
        (it) =>
          !it.isdir &&
          it.server_filename === entry.fileName &&
          !isTempRecentlyDeleted('baidu', it.path)
      );
      if (hit?.path) {
        ready.push({ path: hit.path, fileName: entry.fileName });
        trackedNetdiskTempEntries.set(`baidu::${hit.path}`, {
          provider: 'baidu',
          itemId: hit.path,
          fileName: entry.fileName,
          containerId: tempDirPath,
          trackedAt: Date.now(),
        });
      } else {
        toTransfer.push(entry);
      }
    }

    if (toTransfer.length > 0) {
      const transferUrl = new URL('/share/transfer', BAIDU_PAN_REF_URL);
      transferUrl.searchParams.set('shareid', shareId);
      transferUrl.searchParams.set('from', uk);
      if (bdstoken) transferUrl.searchParams.set('bdstoken', bdstoken);
      transferUrl.searchParams.set('channel', 'chunlei');
      transferUrl.searchParams.set('web', '1');
      transferUrl.searchParams.set('clienttype', '0');
      transferUrl.searchParams.set('app_id', '250528');
      transferUrl.searchParams.set('ondup', 'overwrite');

      const tfBody = new URLSearchParams();
      tfBody.set('fsidlist', `[${toTransfer.map((e) => e.fileId).join(',')}]`);
      tfBody.set('path', tempDirPath);
      const tfRes = await proxyFetch(transferUrl.toString(), {
        method: 'POST',
        ua: BROWSER_HTML_UA,
        referer,
        cookie,
        contentType: 'application/x-www-form-urlencoded',
        signal: createTimeoutSignal(undefined, 4500),
        body: tfBody.toString(),
      }).catch(() => null);
      if (tfRes?.ok) {
        const tj = (await tfRes.json().catch(() => ({}))) as {
          extra?: { list?: Array<{ to?: string }> };
        };
        const prefix = tempDirPath === '/' ? '' : tempDirPath;
        toTransfer.forEach((entry, idx) => {
          const p = tj.extra?.list?.[idx]?.to || `${prefix}/${entry.fileName}`;
          clearTempDeleted('baidu', p);
          trackedNetdiskTempEntries.set(`baidu::${p}`, {
            provider: 'baidu',
            itemId: p,
            fileName: entry.fileName,
            containerId: tempDirPath,
            trackedAt: Date.now(),
          });
          ready.push({ path: p, fileName: entry.fileName });
        });
      }
    }

    const out: ExternalSubtitle[] = [];
    for (const item of ready) {
      const subRes = await resolveBaiduOwnedPathPlayback(
        item.path,
        item.fileName,
        cookie,
        diskReferer,
        bdstoken,
        'raw'
      ).catch(() => null);
      if (!subRes?.rawUrl) continue;
      const format = inferSubtitleFormat(item.fileName);
      const lang = inferSubtitleLang(item.fileName);
      out.push({
        url: buildProxiedUrl(subRes.rawUrl, {
          ua: 'pan.baidu.com',
          cookie,
          isMediaStream: false,
          isCloudNetdisk: true,
        }),
        name: formatSubtitleDisplayName(item.fileName, lang, format),
        lang,
        format,
      });
    }
    return dedupeExternalSubtitles(out);
  } catch {
    return [];
  }
}

export async function resolveBaiduPlayStream(protoUrl: string): Promise<string> {
  const res = await resolveBaiduPlayPlayback(protoUrl);
  return res.streamUrl;
}

const ALI_TRANSCODE_RANK = ['QHD', 'FHD', 'HD', 'SD', 'LD'];

interface AliTranscodingTask {
  template_id?: string;
  status?: string;
  url?: string;
}

function pickBestAliTranscodeTask(
  tasks: AliTranscodingTask[] | undefined
): { url: string; label: string } | null {
  const ready = (tasks || []).filter(
    (t) => Boolean(t?.url) && (!t.status || t.status === 'finished')
  );
  if (ready.length === 0) return null;
  ready.sort((a, b) => {
    const ia = ALI_TRANSCODE_RANK.indexOf((a.template_id || '').toUpperCase());
    const ib = ALI_TRANSCODE_RANK.indexOf((b.template_id || '').toUpperCase());
    return (ia >= 0 ? ia : 99) - (ib >= 0 ? ib : 99);
  });
  const best = ready[0];
  if (!best.url) return null;
  const id = (best.template_id || 'HD').toUpperCase();
  const labelMap: Record<string, string> = {
    QHD: '2K',
    FHD: '1080P',
    HD: '720P',
    SD: '540P',
    LD: '360P',
  };
  return { url: best.url, label: labelMap[id] || id };
}

async function getAliAuthedSession(refreshToken: string): Promise<{
  accessToken: string;
  defaultDriveId: string;
  resourceDriveId: string;
}> {
  const cacheKey = refreshToken.slice(0, 32);
  const cached = aliSessionCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return {
      accessToken: cached.accessToken,
      defaultDriveId: cached.defaultDriveId,
      resourceDriveId: cached.resourceDriveId,
    };
  }

  const authEndpoint = 'https://auth.aliyundrive.com/v2/account/token';
  const authRes = await proxyFetch(authEndpoint, {
    method: 'POST',
    ua: BROWSER_HTML_UA,
    contentType: 'application/json',
    body: JSON.stringify({
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
    }),
  });
  if (!authRes.ok && authRes.status >= 500) {
    throw new Error(`阿里云盘认证服务暂时不可用 (HTTP ${authRes.status})`);
  }
  const authJson = (await authRes.json().catch(() => ({}))) as {
    access_token?: string;
    refresh_token?: string;
    default_drive_id?: string;
    resource_drive_id?: string;
    message?: string;
  };
  if (!authJson.access_token) {
    throw makeCloudAuthError('ali', authJson.message || '阿里云盘登录已过期，请重新扫码登录');
  }

  if (authJson.refresh_token && authJson.refresh_token !== refreshToken) {
    saveCloudCredentials({ aliRefreshToken: authJson.refresh_token });
  }

  let defaultDriveId = authJson.default_drive_id || '';
  let resourceDriveId = authJson.resource_drive_id || '';
  if (!resourceDriveId || !defaultDriveId) {
    try {
      const userRes = await proxyFetch('https://user.aliyundrive.com/v2/user/get', {
        method: 'POST',
        ua: BROWSER_HTML_UA,
        contentType: 'application/json',
        extraHeaders: { Authorization: `Bearer ${authJson.access_token}` },
        body: '{}',
        signal: createTimeoutSignal(undefined, 3500),
      });
      if (userRes.ok) {
        const uJson = (await userRes.json().catch(() => ({}))) as {
          default_drive_id?: string;
          resource_drive_id?: string;
        };
        defaultDriveId = uJson.default_drive_id || defaultDriveId;
        resourceDriveId = uJson.resource_drive_id || resourceDriveId;
      }
    } catch {
      // Keep token default_drive_id
    }
  }

  const result = {
    accessToken: authJson.access_token,
    defaultDriveId,
    resourceDriveId: resourceDriveId || defaultDriveId,
  };
  aliSessionCache.set(cacheKey, {
    ...result,
    expiresAt: Date.now() + 10 * 60 * 1000,
  });
  return result;
}

async function deleteAliFilesPermanently(
  accessToken: string,
  driveId: string,
  fileIds: string[]
): Promise<number> {
  const safeIds = Array.from(
    new Set(fileIds.map((id) => (id || '').trim()).filter((id) => id && id !== 'root'))
  );
  if (!driveId || safeIds.length === 0) return 0;

  let deleted = 0;
  for (const fileId of safeIds) {
    try {
      const permRes = await proxyFetch(`${ALI_API_HOSTS[1]}/v3/file/delete`, {
        method: 'POST',
        ua: BROWSER_HTML_UA,
        origin: ALI_ORIGIN,
        referer: `${ALI_ORIGIN}/`,
        contentType: 'application/json',
        extraHeaders: { Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ drive_id: driveId, file_id: fileId }),
      }).catch(() => null);
      if (permRes && permRes.ok) {
        deleted += 1;
        continue;
      }
      const trashRes = await proxyFetch(`${ALI_API_HOSTS[1]}/v2/recyclebin/trash`, {
        method: 'POST',
        ua: BROWSER_HTML_UA,
        origin: ALI_ORIGIN,
        referer: `${ALI_ORIGIN}/`,
        contentType: 'application/json',
        extraHeaders: { Authorization: `Bearer ${accessToken}` },
        body: JSON.stringify({ drive_id: driveId, file_id: fileId }),
      }).catch(() => null);
      if (trashRes && trashRes.ok) {
        deleted += 1;
      }
    } catch {
      // best-effort permanent delete
    }
  }
  return deleted;
}

async function findAliTempDirId(accessToken: string, driveId: string): Promise<string> {
  const cacheKey = `ali:${driveId}`;
  const cached = cachedTempDirFidByProvider.get(cacheKey);
  if (cached && cached !== 'root') return cached;
  try {
    const listRes = await proxyFetch(`${ALI_API_HOSTS[1]}/adrive/v3/file/list`, {
      method: 'POST',
      ua: BROWSER_HTML_UA,
      origin: ALI_ORIGIN,
      referer: `${ALI_ORIGIN}/`,
      contentType: 'application/json',
      extraHeaders: { Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({
        drive_id: driveId,
        parent_file_id: 'root',
        limit: 100,
      }),
    });
    const listJson = (await listRes.json().catch(() => ({}))) as {
      items?: Array<{ file_id: string; name: string; type: string }>;
    };
    const existing = (listJson.items || []).find(
      (it) => it.type === 'folder' && it.name === CLOUD_TEMP_DIR_NAME
    );
    if (existing?.file_id && existing.file_id !== 'root') {
      cachedTempDirFidByProvider.set(cacheKey, existing.file_id);
      return existing.file_id;
    }
  } catch {
    // ignore
  }
  return '';
}

async function ensureAliTempDir(accessToken: string, driveId: string): Promise<string> {
  const cacheKey = `ali:${driveId}`;
  const cached = cachedTempDirFidByProvider.get(cacheKey);
  if (cached) return cached;

  try {
    const listRes = await proxyFetch(`${ALI_API_HOSTS[1]}/adrive/v3/file/list`, {
      method: 'POST',
      ua: BROWSER_HTML_UA,
      origin: ALI_ORIGIN,
      referer: `${ALI_ORIGIN}/`,
      contentType: 'application/json',
      extraHeaders: { Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({
        drive_id: driveId,
        parent_file_id: 'root',
        limit: 100,
      }),
    });
    const listJson = (await listRes.json().catch(() => ({}))) as {
      items?: Array<{ file_id: string; name: string; type: string }>;
    };
    const existing = (listJson.items || []).find(
      (it) => it.type === 'folder' && it.name === CLOUD_TEMP_DIR_NAME
    );
    if (existing?.file_id) {
      cachedTempDirFidByProvider.set(cacheKey, existing.file_id);
      return existing.file_id;
    }

    const createRes = await proxyFetch(`${ALI_API_HOSTS[1]}/adrive/v2/file/createWithFolders`, {
      method: 'POST',
      ua: BROWSER_HTML_UA,
      origin: ALI_ORIGIN,
      referer: `${ALI_ORIGIN}/`,
      contentType: 'application/json',
      extraHeaders: { Authorization: `Bearer ${accessToken}` },
      body: JSON.stringify({
        drive_id: driveId,
        parent_file_id: 'root',
        name: CLOUD_TEMP_DIR_NAME,
        type: 'folder',
        check_name_mode: 'refuse',
      }),
    });
    const createJson = (await createRes.json().catch(() => ({}))) as { file_id?: string };
    if (createJson.file_id) {
      cachedTempDirFidByProvider.set(cacheKey, createJson.file_id);
      return createJson.file_id;
    }
  } catch {
    // Fallback to root
  }
  return 'root';
}

export async function resolveAliPlayPlayback(protoUrl: string): Promise<CloudResolvedStream> {
  const refreshToken = getCloudCredentials().aliRefreshToken.trim();
  if (!refreshToken) {
    throw makeCloudAuthError('ali', '请先登录阿里云盘');
  }

  if (protoUrl.startsWith('nd:ali:search:')) {
    const kw = decodeURIComponent(protoUrl.slice('nd:ali:search:'.length));
    const shares = await fetchPanSouSharesByCloud(kw);
    for (const candidate of shares.filter((s) => s.provider === 'ali').slice(0, 5)) {
      const eps = await listAliShareEpisodes(candidate.url);
      if (eps.length > 0) {
        return resolveAliPlayPlayback(eps[0].url);
      }
    }
    throw new Error(`未找到《${kw}》可用阿里云盘分享源，请切换其他线路`);
  }

  if (protoUrl.startsWith('nd:ali:share:')) {
    const shareUrl = decodeURIComponent(protoUrl.slice('nd:ali:share:'.length));
    const episodes = await listAliShareEpisodes(shareUrl);
    if (episodes.length === 0) {
      throw new Error('该分享链接已失效，请切换其他线路');
    }
    return resolveAliPlayPlayback(episodes[0].url);
  }

  const session = await getAliAuthedSession(refreshToken);

  const tryAliOwnedHls = async (
    driveId: string,
    ownedFileId: string
  ): Promise<CloudResolvedStream | null> => {
    for (const host of [ALI_API_HOSTS[1], ALI_API_HOSTS[0]]) {
      const prevRes = await proxyFetch(`${host}/v2/file/get_video_preview_play_info`, {
        method: 'POST',
        ua: BROWSER_HTML_UA,
        origin: ALI_ORIGIN,
        referer: `${ALI_ORIGIN}/`,
        contentType: 'application/json',
        extraHeaders: { Authorization: `Bearer ${session.accessToken}` },
        body: JSON.stringify({
          drive_id: driveId,
          file_id: ownedFileId,
          category: 'live_transcoding',
          template_id: '',
          url_expire_sec: 14400,
        }),
      }).catch(() => null);
      if (!prevRes || !prevRes.ok) continue;
      const prevJson = (await prevRes.json().catch(() => ({}))) as {
        video_preview_play_info?: {
          live_transcoding_task_list?: AliTranscodingTask[];
        };
      };
      const picked = pickBestAliTranscodeTask(
        prevJson.video_preview_play_info?.live_transcoding_task_list
      );
      if (!picked) continue;
      const hlsBlobUrl = await fetchAndRewriteCloudHlsManifest(picked.url, {
        ua: BROWSER_HTML_UA,
        origin: ALI_ORIGIN,
        referer: `${ALI_ORIGIN}/`,
        cookie: '',
      });
      if (hlsBlobUrl) {
        return {
          streamUrl: hlsBlobUrl,
          rawUrl: picked.url,
          format: 'hls',
          resolutionLabel: picked.label,
        };
      }
    }
    return null;
  };

  const tryAliOwnedRaw = async (
    driveId: string,
    ownedFileId: string,
    fileName: string
  ): Promise<CloudResolvedStream | null> => {
    const dlRes = await proxyFetch(`${ALI_API_HOSTS[1]}/v2/file/get_download_url`, {
      method: 'POST',
      ua: BROWSER_HTML_UA,
      origin: ALI_ORIGIN,
      referer: `${ALI_ORIGIN}/`,
      contentType: 'application/json',
      extraHeaders: { Authorization: `Bearer ${session.accessToken}` },
      body: JSON.stringify({
        drive_id: driveId,
        file_id: ownedFileId,
        expire_sec: 14400,
      }),
    }).catch(() => null);
    if (!dlRes || !dlRes.ok) return null;
    const dlJson = (await dlRes.json().catch(() => ({}))) as { url?: string };
    const directUrl = (dlJson.url || '').trim();
    if (!directUrl) return null;
    const liveness = await probeRawStreamPlayable(directUrl, {
      ua: BROWSER_HTML_UA,
      referer: `${ALI_ORIGIN}/`,
    });
    if (liveness !== 'ok') return null;
    return {
      streamUrl: buildProxiedUrl(directUrl, {
        ua: BROWSER_HTML_UA,
        referer: `${ALI_ORIGIN}/`,
        isMediaStream: true,
        isCloudNetdisk: true,
      }),
      rawUrl: directUrl,
      format: /\.mkv$/i.test(fileName) ? 'mkv' : 'mp4',
      resolutionLabel: '原画',
    };
  };

  if (protoUrl.startsWith('nd:ali:direct:') || protoUrl.startsWith('nd:ali:directhls:')) {
    const isHls = protoUrl.startsWith('nd:ali:directhls:');
    const body = isHls
      ? protoUrl.slice('nd:ali:directhls:'.length)
      : protoUrl.slice('nd:ali:direct:'.length);
    const [driveIdRaw, ownedFileId, encName] = body.split(':');
    const driveId = driveIdRaw || session.defaultDriveId || session.resourceDriveId;
    const fileName = decodeURIComponent(encName || 'video.mp4');
    const hls = await tryAliOwnedHls(driveId, ownedFileId);
    if (hls) return hls;
    const raw = await tryAliOwnedRaw(driveId, ownedFileId, fileName);
    if (raw) return raw;
    throw new Error('无法获取阿里云盘播放流，请切换其他线路');
  }

  const preferRaw = protoUrl.startsWith('nd:ali:raw:');
  const bodySlice = protoUrl.startsWith('nd:ali:hls:')
    ? protoUrl.slice('nd:ali:hls:'.length)
    : protoUrl.startsWith('nd:ali:raw:')
      ? protoUrl.slice('nd:ali:raw:'.length)
      : protoUrl.slice('nd:ali:file:'.length);
  const [shareId, encShareToken, fileId, encName] = bodySlice.split(':');
  let shareToken = decodeURIComponent(encShareToken || '');
  const fileName = decodeURIComponent(encName || 'video.mp4');

  const cachedAliShare = shareId ? getFreshShareSession('ali', shareId) : null;
  if (cachedAliShare?.stoken) {
    shareToken = cachedAliShare.stoken;
  }

  let aliShareTokenRefreshed = false;
  let aliShareDead = false;
  const ensureFreshAliShareToken = async (): Promise<boolean> => {
    if (aliShareTokenRefreshed || !shareId) return false;
    aliShareTokenRefreshed = true;
    const refreshed = await requestAliShareToken(shareId, getSharePasscode('ali', shareId));
    if (refreshed.shareToken) {
      shareToken = refreshed.shareToken;
      setFreshShareSession('ali', shareId, shareToken);
      return true;
    }
    if (refreshed.dead) {
      aliShareDead = true;
    }
    return false;
  };

  if (!shareToken && shareId) {
    await ensureFreshAliShareToken();
    if (aliShareDead) {
      throw new Error('该分享链接已失效，请切换其他线路');
    }
  }

  const aliSharePost = async (endpoint: string, bodyObj: Record<string, unknown>) => {
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await proxyFetch(endpoint, {
        method: 'POST',
        ua: BROWSER_HTML_UA,
        origin: ALI_ORIGIN,
        referer: `${ALI_ORIGIN}/`,
        contentType: 'application/json',
        extraHeaders: {
          Authorization: `Bearer ${session.accessToken}`,
          'x-share-token': shareToken,
        },
        body: JSON.stringify(bodyObj),
      }).catch(() => null);
      if (!res) return null;
      const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (res.ok) {
        return { ok: true as const, json };
      }
      const errCode = typeof json.code === 'string' || typeof json.code === 'number' ? json.code : undefined;
      const errMsg = typeof json.message === 'string' ? json.message : undefined;
      if (
        !isCloudShareTokenExpired(errCode, errMsg) &&
        (res.status === 401 ||
          (typeof errCode === 'string' &&
            /AccessTokenInvalid|AccessTokenExpired|TokenExpired/i.test(errCode)))
      ) {
        throw makeCloudAuthError('ali', '阿里云盘登录已失效，请重新扫码登录');
      }
      if (isCloudShareDead(errCode, errMsg)) {
        aliShareDead = true;
        return { ok: false as const, json };
      }
      if (attempt === 0 && isCloudShareTokenExpired(errCode, errMsg)) {
        if (await ensureFreshAliShareToken()) {
          continue;
        }
      }
      return { ok: false as const, json };
    }
    return null;
  };

  const tryAliShareHls = async (): Promise<CloudResolvedStream | null> => {
    // 1) Try direct share live_transcoding preview (zero copy overhead when allowed)
    for (const host of [ALI_API_HOSTS[1], ALI_API_HOSTS[0]]) {
      const prevOut = await aliSharePost(`${host}/v2/file/get_share_link_video_preview_play_info`, {
        share_id: shareId,
        file_id: fileId,
        category: 'live_transcoding',
        get_subtitle_info: true,
        template_id: '',
        url_expire_sec: 14400,
      });
      if (prevOut?.ok) {
        const prevJson = prevOut.json as {
          video_preview_play_info?: {
            live_transcoding_task_list?: AliTranscodingTask[];
            live_transcoding_subtitle_task_list?: Array<{
              language?: string;
              status?: string;
              url?: string;
            }>;
          };
        };
        const picked = pickBestAliTranscodeTask(
          prevJson.video_preview_play_info?.live_transcoding_task_list
        );
        if (picked) {
          const hlsBlobUrl = await fetchAndRewriteCloudHlsManifest(picked.url, {
            ua: BROWSER_HTML_UA,
            origin: ALI_ORIGIN,
            referer: `${ALI_ORIGIN}/`,
            cookie: '',
          });
          if (hlsBlobUrl) {
            const previewSubs = extractAliPreviewSubtitles(
              prevJson.video_preview_play_info?.live_transcoding_subtitle_task_list
            );
            const shareSubs = await resolveAliShareSubtitlesTs();
            const mergedSubs = dedupeExternalSubtitles([...previewSubs, ...shareSubs]);
            return {
              streamUrl: hlsBlobUrl,
              rawUrl: picked.url,
              format: 'hls',
              resolutionLabel: picked.label,
              ...(mergedSubs.length > 0 ? { subtitles: mergedSubs } : {}),
            };
          }
        }
      }
    }

    // 2) Copy to own Ali Drive TVBox缓存 folder & request live_transcoding HLS (35+ MB/s!)
    const targetDriveId = session.resourceDriveId || session.defaultDriveId;
    if (!targetDriveId) return null;
    const tempDirId = await ensureAliTempDir(session.accessToken, targetDriveId);

    let savedFileId = '';
    if (tempDirId !== 'root') {
      const cachedListRes = await proxyFetch(`${ALI_API_HOSTS[1]}/adrive/v3/file/list`, {
        method: 'POST',
        ua: BROWSER_HTML_UA,
        origin: ALI_ORIGIN,
        referer: `${ALI_ORIGIN}/`,
        contentType: 'application/json',
        extraHeaders: { Authorization: `Bearer ${session.accessToken}` },
        body: JSON.stringify({
          drive_id: targetDriveId,
          parent_file_id: tempDirId,
          limit: 100,
          order_by: 'updated_at',
          order_direction: 'DESC',
        }),
      }).catch(() => null);
      if (cachedListRes && cachedListRes.ok) {
        const listJson = (await cachedListRes.json().catch(() => ({}))) as {
          items?: Array<{ file_id: string; name: string; type: string }>;
        };
        const items = listJson.items || [];
        const hit = items.find((it) => it.type === 'file' && it.name === fileName);
        if (hit?.file_id) {
          savedFileId = hit.file_id;
        } else {
          const files = items.filter(
            (it) => it.type === 'file' && !isProtectedSyncPathOrName(it.name)
          );
          if (files.length >= 16) {
            void deleteAliFilesPermanently(
              session.accessToken,
              targetDriveId,
              files.slice(10).map((old) => old.file_id)
            );
          }
        }
      }
    }

    const isAliQuotaFailure = (out: { ok: boolean; json: Record<string, unknown> } | null) => {
      if (!out || out.ok) return false;
      const code = String(out.json.code || '');
      const msg = String(out.json.message || '');
      return (
        /QuotaExhausted|CapacityNotEnough|SpaceNotEnough|UserSpaceNotEnough/i.test(code) ||
        /空间不足|容量不足|空间已满|容量已满|超出.*(?:容量|空间)|quota|not enough space/i.test(msg)
      );
    };

    if (!savedFileId) {
      let copyOut = await aliSharePost(`${ALI_API_HOSTS[1]}/adrive/v2/file/copy`, {
        file_id: fileId,
        share_id: shareId,
        auto_rename: true,
        to_parent_file_id: tempDirId,
        to_drive_id: targetDriveId,
      });
      if (!copyOut?.ok && isAliQuotaFailure(copyOut) && tempDirId !== 'root') {
        await cleanupNetdiskTempCache({ provider: 'ali', keepActive: false });
        copyOut = await aliSharePost(`${ALI_API_HOSTS[1]}/adrive/v2/file/copy`, {
          file_id: fileId,
          share_id: shareId,
          auto_rename: true,
          to_parent_file_id: tempDirId,
          to_drive_id: targetDriveId,
        });
      }
      if (copyOut?.ok) {
        const cpJson = copyOut.json as { file_id?: string };
        savedFileId = cpJson.file_id || '';
      }
    }

    if (!savedFileId) return null;
    if (tempDirId !== 'root') {
      trackActiveNetdiskTemp({
        provider: 'ali',
        itemId: savedFileId,
        fileName,
        containerId: targetDriveId,
        trackedAt: Date.now(),
      });
    }
    return tryAliOwnedHls(targetDriveId, savedFileId);
  };

  const resolveAliShareSubtitlesTs = async (): Promise<ExternalSubtitle[]> => {
    const cached = getShareSubtitlesCache('ali', shareId);
    if (!cached) return [];
    const matched = matchSubtitlesForVideo(cached.entries, fileName, cached.videoCount);
    if (matched.length === 0) return [];
    const out: ExternalSubtitle[] = [];
    for (const entry of matched) {
      const subDl = await aliSharePost(`${ALI_API_HOSTS[0]}/v2/file/get_share_link_download_url`, {
        share_id: shareId,
        file_id: entry.fileId,
        expire_sec: 14400,
      }).catch(() => null);
      if (!subDl?.ok) continue;
      const dlJson = subDl.json as { download_url?: string; url?: string };
      const u = (dlJson.download_url || dlJson.url || '').trim();
      if (!u) continue;
      const format = inferSubtitleFormat(entry.fileName);
      const lang = inferSubtitleLang(entry.fileName);
      out.push({
        url: buildProxiedUrl(u, {
          ua: BROWSER_HTML_UA,
          referer: `${ALI_ORIGIN}/`,
          isMediaStream: false,
          isCloudNetdisk: true,
        }),
        name: formatSubtitleDisplayName(entry.fileName, lang, format),
        lang,
        format,
      });
    }
    return dedupeExternalSubtitles(out);
  };

  const tryAliShareRaw = async (): Promise<CloudResolvedStream | null> => {
    const dlOut = await aliSharePost(`${ALI_API_HOSTS[0]}/v2/file/get_share_link_download_url`, {
      share_id: shareId,
      file_id: fileId,
      expire_sec: 14400,
    });
    if (!dlOut?.ok) return null;
    const dlJson = dlOut.json as {
      download_url?: string;
      url?: string;
    };
    const directUrl = (dlJson.download_url || dlJson.url || '').trim();
    if (!directUrl) return null;
    const shareSubs = await resolveAliShareSubtitlesTs();
    return {
      streamUrl: buildProxiedUrl(directUrl, {
        ua: BROWSER_HTML_UA,
        referer: `${ALI_ORIGIN}/`,
        isMediaStream: true,
        isCloudNetdisk: true,
      }),
      rawUrl: directUrl,
      format: /\.mkv$/i.test(fileName) ? 'mkv' : 'mp4',
      resolutionLabel: '原画',
      ...(shareSubs.length > 0 ? { subtitles: shareSubs } : {}),
    };
  };

  if (preferRaw) {
    const raw = await tryAliShareRaw();
    if (raw) return raw;
    if (aliShareDead) {
      throw new Error('该分享链接已失效，请切换其他线路');
    }
    throw new Error('无法获取阿里云盘原画直链，请重试、使用外部播放器或手动切换线路');
  } else {
    const hls = await tryAliShareHls();
    if (hls) return hls;
    const raw = await tryAliShareRaw();
    if (raw) return raw;
  }

  if (aliShareDead) {
    throw new Error('该分享链接已失效，请切换其他线路');
  }
  throw new Error('无法获取阿里云盘播放流，请重试或手动切换线路');
}

export function extractAliPreviewSubtitles(
  list: Array<{ language?: string; status?: string; url?: string }> | undefined
): ExternalSubtitle[] {
  if (!Array.isArray(list) || list.length === 0) return [];
  const out: ExternalSubtitle[] = [];
  for (const item of list) {
    if (item.status && item.status.toLowerCase() !== 'finished') continue;
    const u = (item.url || '').trim();
    if (!u) continue;
    const lang = (item.language || '').trim() || undefined;
    const format = inferSubtitleFormat(u, 'vtt') || 'vtt';
    out.push({
      url: buildProxiedUrl(u, {
        ua: BROWSER_HTML_UA,
        referer: `${ALI_ORIGIN}/`,
        isMediaStream: false,
        isCloudNetdisk: true,
      }),
      name: formatSubtitleDisplayName('', lang, format),
      lang,
      format,
    });
  }
  return dedupeExternalSubtitles(out);
}

export async function resolveAliPlayStream(protoUrl: string): Promise<string> {
  const res = await resolveAliPlayPlayback(protoUrl);
  return res.streamUrl;
}

export async function resolvePan123PlayPlayback(protoUrl: string): Promise<CloudResolvedStream> {
  const token = getCloudCredentials().pan123Token.trim();

  if (protoUrl.startsWith('nd:pan123:search:')) {
    const kw = decodeURIComponent(protoUrl.slice('nd:pan123:search:'.length));
    const shares = await fetchPanSouSharesByCloud(kw);
    for (const candidate of shares.filter((s) => s.provider === 'pan123').slice(0, 5)) {
      const eps = await listPan123ShareEpisodes(candidate.url);
      if (eps.length > 0) {
        return resolvePan123PlayPlayback(eps[0].url);
      }
    }
    if (!token) {
      throw makeCloudAuthError('pan123', '请先登录 123 云盘账号');
    }
    throw new Error(`未找到《${kw}》可用 123 云盘分享源，请切换其他线路`);
  }

  if (protoUrl.startsWith('nd:pan123:share:')) {
    const shareUrl = decodeURIComponent(protoUrl.slice('nd:pan123:share:'.length));
    const episodes = await listPan123ShareEpisodes(shareUrl);
    if (episodes.length === 0) {
      if (!token) {
        throw makeCloudAuthError('pan123', '请先登录 123 云盘账号');
      }
      throw new Error('该 123 云盘分享链接已失效，请切换其他线路');
    }
    return resolvePan123PlayPlayback(episodes[0].url);
  }

  const tokens = protoUrl.slice('nd:pan123:file:'.length).split(':');
  const shareKey = decodeURIComponent(tokens[0] || '');
  const sharePwd = decodeURIComponent(tokens[1] || '');
  const fileId = tokens[2] || '0';
  const s3KeyFlag = decodeURIComponent(tokens[3] || '');
  const size = Number(tokens[4] || 0);
  const etag = decodeURIComponent(tokens[5] || '');
  const fileName = decodeURIComponent(tokens[6] || 'video.mp4');

  const extraHeaders: Record<string, string> = {
    platform: 'web',
    'App-Version': '3',
  };
  if (token) {
    extraHeaders.Authorization = token.startsWith('Bearer ') ? token : `Bearer ${token}`;
  }

  const fetchPan123DownloadUrl = async (
    fid: string,
    s3: string,
    sz: number,
    et: string
  ): Promise<{ downloadUrl: string; status: number; code?: number; message?: string }> => {
    const dlEndpoint = `${PAN123_ORIGIN}/b/api/share/download/info`;
    const dlRes = await proxyFetch(dlEndpoint, {
      method: 'POST',
      ua: BROWSER_HTML_UA,
      origin: PAN123_ORIGIN,
      referer: `${PAN123_ORIGIN}/s/${shareKey}`,
      contentType: 'application/json',
      extraHeaders,
      body: JSON.stringify({
        ShareKey: shareKey,
        FileID: Number(fid),
        S3keyFlag: s3,
        Size: sz,
        Etag: et,
        ...(sharePwd ? { SharePwd: sharePwd } : {}),
      }),
    });
    const dlJson = (await dlRes.json().catch(() => ({}))) as {
      code?: number;
      message?: string;
      data?: { DownloadURL?: string; DownloadUrl?: string };
    };
    let downloadUrl = dlJson.data?.DownloadURL || dlJson.data?.DownloadUrl || '';
    if (downloadUrl) {
      try {
        const parsedUrl = new URL(downloadUrl);
        const b64Params = parsedUrl.searchParams.get('params');
        if (b64Params) {
          const decoded = atob(b64Params);
          if (decoded.startsWith('http://') || decoded.startsWith('https://')) {
            const redirRes = await proxyFetch(downloadUrl, {
              ua: BROWSER_HTML_UA,
              referer: `${PAN123_ORIGIN}/`,
            });
            const redirJson = (await redirRes.json().catch(() => null)) as {
              data?: { redirect_url?: string };
            } | null;
            downloadUrl = redirJson?.data?.redirect_url || decoded;
          }
        }
      } catch {
        // Keep direct downloadUrl
      }
    }
    return { downloadUrl, status: dlRes.status, code: dlJson.code, message: dlJson.message };
  };

  const mainRes = await fetchPan123DownloadUrl(fileId, s3KeyFlag, size, etag);
  if (
    mainRes.status === 401 ||
    (mainRes.status === 403 && !token) ||
    mainRes.code === 401 ||
    mainRes.code === 5113 ||
    /登录/i.test(mainRes.message || '')
  ) {
    throw makeCloudAuthError('pan123', '请先登录 123 云盘账号');
  }
  if (!mainRes.downloadUrl) {
    if (!token) {
      throw makeCloudAuthError('pan123', '请先登录 123 云盘账号');
    }
    throw new Error(mainRes.message || '无法获取 123 云盘播放流，请切换其他线路');
  }

  const subtitles: ExternalSubtitle[] = [];
  const cached = getShareSubtitlesCache('pan123', shareKey);
  if (cached) {
    const matched = matchSubtitlesForVideo(cached.entries, fileName, cached.videoCount);
    for (const entry of matched) {
      const subRes = await fetchPan123DownloadUrl(
        entry.fileId,
        entry.s3KeyFlag || '',
        entry.size || 0,
        entry.etag || ''
      ).catch(() => null);
      if (!subRes?.downloadUrl) continue;
      const format = inferSubtitleFormat(entry.fileName);
      const lang = inferSubtitleLang(entry.fileName);
      subtitles.push({
        url: buildProxiedUrl(subRes.downloadUrl, {
          ua: BROWSER_HTML_UA,
          referer: `${PAN123_ORIGIN}/`,
          isMediaStream: false,
          isCloudNetdisk: true,
        }),
        name: formatSubtitleDisplayName(entry.fileName, lang, format),
        lang,
        format,
      });
    }
  }

  return {
    streamUrl: buildProxiedUrl(mainRes.downloadUrl, {
      ua: BROWSER_HTML_UA,
      referer: `${PAN123_ORIGIN}/`,
      isMediaStream: true,
      isCloudNetdisk: true,
    }),
    rawUrl: mainRes.downloadUrl,
    format: /\.mkv$/i.test(fileName) ? 'mkv' : 'mp4',
    resolutionLabel: '原画',
    ...(subtitles.length > 0 ? { subtitles: dedupeExternalSubtitles(subtitles) } : {}),
  };
}

export async function resolvePan123PlayStream(protoUrl: string): Promise<string> {
  const res = await resolvePan123PlayPlayback(protoUrl);
  return res.streamUrl;
}

async function cleanupSingleProviderTempCache(
  provider: NetdiskCloudType,
  keepActive: boolean
): Promise<number> {
  if (!hasCloudCredential(provider)) return 0;

  const activeEntry =
    keepActive && activePlaybackNetdiskTemp?.provider === provider ? activePlaybackNetdiskTemp : null;
  const activeItemId = activeEntry?.itemId || '';

  const removeTrackedExceptActive = (prov: NetdiskTempProvider) => {
    for (const [k, entry] of trackedNetdiskTempEntries.entries()) {
      if (entry.provider !== prov) continue;
      if (activeItemId && entry.itemId === activeItemId) continue;
      trackedNetdiskTempEntries.delete(k);
    }
    if (!keepActive && activePlaybackNetdiskTemp?.provider === prov) {
      activePlaybackNetdiskTemp = null;
    }
  };

  try {
    if (provider === 'quark') {
      const rawCookie = getCloudCredentials().quarkCookie.trim();
      if (!rawCookie) return 0;
      const cookie = await ensureFreshQuarkSessionCookie(rawCookie);
      const tempDirFid = await findQuarkTempDirFid(cookie);
      const tracked = Array.from(trackedNetdiskTempEntries.values()).filter(
        (e) => e.provider === 'quark' && e.itemId !== activeItemId
      );
      if (!tempDirFid && tracked.length === 0) return 0;

      const fidsToDelete = new Set<string>(tracked.map((e) => e.itemId));
      const namesToMatch = new Set<string>(tracked.map((e) => e.fileName).filter(Boolean));
      if (tempDirFid) {
        const items = await listQuarkUserDir(tempDirFid, cookie).catch(() => [] as DriveSortEntry[]);
        for (const item of items) {
          if (item.dir || !item.fid || item.fid === activeItemId) continue;
          if (isProtectedSyncPathOrName(item.file_name)) continue;
          fidsToDelete.add(item.fid);
          if (item.file_name) namesToMatch.add(item.file_name);
        }
      }
      const fidArr = Array.from(fidsToDelete);
      if (fidArr.length > 0) {
        await deleteQuarkFiles(fidArr, cookie, {
          purgeRecycle: true,
          tempDirFid: tempDirFid || undefined,
          fileNames: Array.from(namesToMatch),
          excludeFid: activeItemId || undefined,
        });
      } else if (tempDirFid) {
        await purgeQuarkRecycleEntries(cookie, {
          matchTempDirFid: tempDirFid,
          excludeFid: activeItemId || undefined,
        });
      }
      removeTrackedExceptActive('quark');
      return fidArr.length;
    }

    if (provider === 'uc') {
      const rawCookie = getCloudCredentials().ucCookie.trim();
      if (!isValidUcCookie(rawCookie)) return 0;
      const cookie = await ensureFreshUcSessionCookie(rawCookie);
      const tempDirFid = await findUcTempDirFid(cookie);
      const tracked = Array.from(trackedNetdiskTempEntries.values()).filter(
        (e) => e.provider === 'uc' && e.itemId !== activeItemId
      );
      if (!tempDirFid && tracked.length === 0) return 0;

      const fidsToDelete = new Set<string>(tracked.map((e) => e.itemId));
      const namesToMatch = new Set<string>(tracked.map((e) => e.fileName).filter(Boolean));
      if (tempDirFid) {
        const items = await listUcUserDir(tempDirFid, cookie).catch(() => [] as DriveSortEntry[]);
        for (const item of items) {
          if (item.dir || !item.fid || item.fid === activeItemId) continue;
          if (isProtectedSyncPathOrName(item.file_name)) continue;
          fidsToDelete.add(item.fid);
          if (item.file_name) namesToMatch.add(item.file_name);
        }
      }
      const fidArr = Array.from(fidsToDelete);
      if (fidArr.length > 0) {
        await deleteUcFiles(fidArr, cookie, {
          purgeRecycle: true,
          tempDirFid: tempDirFid || undefined,
          fileNames: Array.from(namesToMatch),
          excludeFid: activeItemId || undefined,
        });
      } else if (tempDirFid) {
        await purgeUcRecycleEntries(cookie, {
          matchTempDirFid: tempDirFid,
          excludeFid: activeItemId || undefined,
        });
      }
      removeTrackedExceptActive('uc');
      return fidArr.length;
    }

    if (provider === 'baidu') {
      const cookie = getCloudCredentials().baiduCookie.trim();
      if (!cookie) return 0;
      const diskReferer = `${new URL('/', BAIDU_PAN_REF_URL).origin}/disk/main`;
      const bdstoken = await fetchBaiduBdstoken(cookie, diskReferer).catch(() => '');
      const tempDirPath = `/${CLOUD_TEMP_DIR_NAME}`;
      const items = await listBaiduUserDir(tempDirPath, cookie, diskReferer).catch(
        () => [] as BaiduUserDirItem[]
      );
      const pathsToDelete = new Set<string>();
      const fsIds: Array<string | number> = [];

      for (const entry of trackedNetdiskTempEntries.values()) {
        if (
          entry.provider === 'baidu' &&
          entry.itemId !== activeItemId &&
          entry.itemId.startsWith(`${tempDirPath}/`) &&
          !isProtectedSyncPathOrName(entry.itemId)
        ) {
          pathsToDelete.add(entry.itemId);
        }
      }
      for (const item of items) {
        if (
          item.isdir !== 0 ||
          !item.path ||
          !item.path.startsWith(`${tempDirPath}/`) ||
          item.path === activeItemId ||
          isProtectedSyncPathOrName(item.path) ||
          isProtectedSyncPathOrName(item.server_filename)
        ) {
          continue;
        }
        pathsToDelete.add(item.path);
        if (item.fs_id != null) fsIds.push(item.fs_id);
      }

      const pathArr = Array.from(pathsToDelete);
      if (pathArr.length > 0) {
        await deleteBaiduFiles(pathArr, cookie, diskReferer, bdstoken, {
          purgeRecycle: true,
          fsIds,
          excludePath: activeItemId || undefined,
        });
      } else {
        await purgeBaiduRecycleEntries(cookie, diskReferer, bdstoken, {
          excludePath: activeItemId || undefined,
        });
      }
      removeTrackedExceptActive('baidu');
      return pathArr.length;
    }

    if (provider === 'ali') {
      const refreshToken = getCloudCredentials().aliRefreshToken.trim();
      if (!refreshToken) return 0;
      const session = await getAliAuthedSession(refreshToken);
      const driveIds = Array.from(
        new Set([session.resourceDriveId, session.defaultDriveId].filter(Boolean))
      );
      let totalDeleted = 0;

      for (const driveId of driveIds) {
        const tempDirId = await findAliTempDirId(session.accessToken, driveId);
        const idsToDelete = new Set<string>();
        for (const entry of trackedNetdiskTempEntries.values()) {
          if (
            entry.provider === 'ali' &&
            entry.containerId === driveId &&
            entry.itemId !== activeItemId
          ) {
            idsToDelete.add(entry.itemId);
          }
        }
        if (tempDirId) {
          const listRes = await proxyFetch(`${ALI_API_HOSTS[1]}/adrive/v3/file/list`, {
            method: 'POST',
            ua: BROWSER_HTML_UA,
            origin: ALI_ORIGIN,
            referer: `${ALI_ORIGIN}/`,
            contentType: 'application/json',
            extraHeaders: { Authorization: `Bearer ${session.accessToken}` },
            body: JSON.stringify({
              drive_id: driveId,
              parent_file_id: tempDirId,
              limit: 100,
              order_by: 'updated_at',
              order_direction: 'DESC',
            }),
          }).catch(() => null);
          if (listRes && listRes.ok) {
            const listJson = (await listRes.json().catch(() => ({}))) as {
              items?: Array<{ file_id: string; name: string; type: string }>;
            };
            for (const item of listJson.items || []) {
              if (
                item.type !== 'file' ||
                !item.file_id ||
                item.file_id === activeItemId ||
                isProtectedSyncPathOrName(item.name)
              ) {
                continue;
              }
              idsToDelete.add(item.file_id);
            }
          }
        }
        if (idsToDelete.size > 0) {
          totalDeleted += await deleteAliFilesPermanently(
            session.accessToken,
            driveId,
            Array.from(idsToDelete)
          );
        }
      }
      removeTrackedExceptActive('ali');
      return totalDeleted;
    }

    return 0;
  } catch {
    return 0;
  }
}

/**
 * Cleans temporary transferred video files inside `TVBox缓存` (and purges corresponding recycle bin
 * entries on Quark/UC/Baidu; permanently deletes on Ali). Never touches `/地道影视同步` or any user
 * folder outside `TVBox缓存`, and preserves the currently active playback file when `keepActive` is true.
 */
export async function cleanupNetdiskTempCache(
  options: CleanupNetdiskTempOptions = {}
): Promise<CleanupNetdiskTempResult> {
  const keepActive = options.keepActive !== false;
  const targetProviders: NetdiskCloudType[] = options.provider
    ? [options.provider]
    : ['quark', 'uc', 'baidu', 'ali', 'pan123'];

  let deletedCount = 0;
  const cleanedProviders: NetdiskCloudType[] = [];

  await Promise.allSettled(
    targetProviders.map(async (provider) => {
      if (!hasCloudCredential(provider)) return;
      const count = await withProviderTempLock(provider, () =>
        cleanupSingleProviderTempCache(provider, keepActive)
      );
      deletedCount += count;
      cleanedProviders.push(provider);
    })
  );

  return { deletedCount, providers: cleanedProviders };
}

/**
 * Releases and deletes the currently active transferred temp file in `TVBox缓存` (and purges its
 * recycle bin entry) when leaving playback, switching episodes, or unloading the page.
 * Safe and idempotent across concurrent/repeated exit hooks.
 */
export async function releaseActiveNetdiskTempForPlayback(): Promise<boolean> {
  const entry = activePlaybackNetdiskTemp;
  if (!entry) return false;
  activePlaybackNetdiskTemp = null;
  trackedNetdiskTempEntries.delete(`${entry.provider}::${entry.itemId}`);

  if (!isSafeNetdiskTempTarget(entry)) return false;

  // Immediately mark as deleted before awaiting the provider lock so an instant re-enter skips it.
  markTempDeleted(entry.provider, entry.itemId);

  const stillActive = () =>
    activePlaybackNetdiskTemp?.provider === entry.provider &&
    activePlaybackNetdiskTemp?.itemId === entry.itemId;

  try {
    if (entry.provider === 'quark') {
      const rawCookie = getCloudCredentials().quarkCookie.trim();
      if (!rawCookie) return false;
      const cookie = await ensureFreshQuarkSessionCookie(rawCookie);
      const didDelete = await withProviderTempLock('quark', async () => {
        if (stillActive()) return false;
        await deleteQuarkFiles([entry.itemId], cookie, {
          purgeRecycle: false,
          tempDirFid: entry.containerId,
          fileNames: entry.fileName ? [entry.fileName] : undefined,
        });
        return true;
      });
      if (!didDelete) return false;
      await purgeQuarkRecycleEntries(cookie, {
        matchFids: new Set([entry.itemId]),
        matchTempDirFid: entry.containerId,
        matchNames: entry.fileName ? new Set([entry.fileName]) : undefined,
      });
      return true;
    }

    if (entry.provider === 'uc') {
      const rawCookie = getCloudCredentials().ucCookie.trim();
      if (!isValidUcCookie(rawCookie)) return false;
      const cookie = await ensureFreshUcSessionCookie(rawCookie);
      const didDelete = await withProviderTempLock('uc', async () => {
        if (stillActive()) return false;
        await deleteUcFiles([entry.itemId], cookie, {
          purgeRecycle: false,
          tempDirFid: entry.containerId,
          fileNames: entry.fileName ? [entry.fileName] : undefined,
        });
        return true;
      });
      if (!didDelete) return false;
      await purgeUcRecycleEntries(cookie, {
        matchFids: new Set([entry.itemId]),
        matchTempDirFid: entry.containerId,
        matchNames: entry.fileName ? new Set([entry.fileName]) : undefined,
      });
      return true;
    }

    if (entry.provider === 'baidu') {
      const cookie = getCloudCredentials().baiduCookie.trim();
      if (!cookie) return false;
      const diskReferer = `${new URL('/', BAIDU_PAN_REF_URL).origin}/disk/main`;
      const bdstoken = await fetchBaiduBdstoken(cookie, diskReferer).catch(() => '');
      const didDelete = await withProviderTempLock('baidu', async () => {
        if (stillActive()) return false;
        await deleteBaiduFiles([entry.itemId], cookie, diskReferer, bdstoken, {
          purgeRecycle: false,
        });
        return true;
      });
      if (!didDelete) return false;
      await purgeBaiduRecycleEntries(cookie, diskReferer, bdstoken, {
        matchPaths: new Set([entry.itemId]),
      });
      return true;
    }

    if (entry.provider === 'ali') {
      const refreshToken = getCloudCredentials().aliRefreshToken.trim();
      if (!refreshToken || !entry.containerId) return false;
      const session = await getAliAuthedSession(refreshToken);
      return withProviderTempLock('ali', async () => {
        if (stillActive()) return false;
        const count = await deleteAliFilesPermanently(
          session.accessToken,
          entry.containerId!,
          [entry.itemId]
        );
        return count > 0;
      });
    }
  } catch {
    return false;
  }
  return false;
}

function tryDecodeBase64Text(raw: string): string | null {
  const clean = raw.trim().replace(/^\$+/, '');
  if (clean.length < 16 || clean.includes('://') || !/^[A-Za-z0-9+/=_-]+$/.test(clean)) {
    return null;
  }
  try {
    const std = clean.replace(/-/g, '+').replace(/_/g, '/');
    const padded = std.length % 4 === 0 ? std : std + '='.repeat(4 - (std.length % 4));
    const decoded = atob(padded);
    if (/https?:\/\//i.test(decoded)) return decoded;
  } catch {
    // not base64
  }
  return null;
}

function extractExtDomains(ext: unknown): string[] {
  const origins: string[] = [];
  const tryCollect = (raw: string) => {
    const directAndDecoded = [raw];
    const b64 = tryDecodeBase64Text(raw);
    if (b64) directAndDecoded.push(b64);

    for (const chunk of directAndDecoded) {
      const urlMatches = chunk.match(/https?:\/\/[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=-]+/gi) || [];
      for (const rawToken of [...chunk.split(/[\s,$|"'<>]+/), ...urlMatches]) {
        const token = rawToken.trim().replace(/[,;'"\])}]+$/, '');
        if (!token.includes('://')) continue;
        try {
          const parsed = new URL(token);
          if (
            (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
            parsed.port !== '9978' &&
            !/\/file\/tvbox/i.test(parsed.pathname) &&
            !/\.(?:json|txt|js|jar|py)$/i.test(parsed.pathname) &&
            !parsed.hostname.includes('github')
          ) {
            origins.push(
              `${parsed.origin}${parsed.pathname !== '/' ? parsed.pathname.replace(/\/+$/, '') : ''}`
            );
          }
        } catch {
          // ignore non-URL token
        }
      }
    }
  };

  if (typeof ext === 'string') {
    tryCollect(ext);
  } else if (ext && typeof ext === 'object') {
    const rec = ext as Record<string, unknown>;
    for (const val of Object.values(rec)) {
      if (typeof val === 'string') tryCollect(val);
      else if (Array.isArray(val)) {
        for (const item of val) {
          if (typeof item === 'string') tryCollect(item);
        }
      }
    }
  }
  return Array.from(new Set(origins));
}

function detectClusterKeyForSiteLabel(labelLower: string): string | null {
  if (/wogg|玩偶/.test(labelLower)) return 'wogg';
  if (/muou|木偶/.test(labelLower)) return 'muou';
  if (/蜡笔|labi/.test(labelLower)) return 'labi';
  if (/多多|duoduo|yyds/.test(labelLower)) return 'duoduo';
  if (/闪电|shandian|sduc/.test(labelLower)) return 'shandian';
  if (/虎斑|huban/.test(labelLower)) return 'huban';
  if (/快映|xsayang/.test(labelLower)) return 'kuaiying';
  if (/花卷|huajuan/.test(labelLower)) return 'huajuan';
  if (/至臻|zhizhen|mihdr|小米/.test(labelLower)) return 'zhizhen';
  if (/二小|erxiao|2xiao/.test(labelLower)) return 'erxiao';
  if (/欧哥|讴歌|ouge/.test(labelLower)) return 'ouge';
  return null;
}

const AGGREGATE_PAN_SITE_RE =
  /pansou|pansearch|panwebsearch|panwebshare|s_zps|zpan|jpan|jhpan|juhepan|yiso|xzso|mipan|qupanso|seedhub|聚合盘|聚合网盘|盘搜|易搜|四盘|聚剧|觅盘|趣盘|全盘/i;

export function isAggregatePanSite(
  site: Pick<TvBoxSite, 'key' | 'name' | 'api'> | null | undefined
): boolean {
  if (!site) return false;
  const label = `${site.key || ''} ${site.name || ''} ${site.api || ''}`;
  return AGGREGATE_PAN_SITE_RE.test(label);
}

export function buildAggregatePanFolderId(keyword: string): string {
  return `ndpan::${encodeURIComponent(keyword.trim())}`;
}

export function parseAggregatePanFolderId(vodId: string): string | null {
  if (!vodId || !vodId.startsWith('ndpan::')) return null;
  try {
    const decoded = decodeURIComponent(vodId.slice('ndpan::'.length)).trim();
    return decoded || null;
  } catch {
    return vodId.slice('ndpan::'.length).trim() || null;
  }
}

export function buildStrictNetdiskShareVodId(item: {
  title: string;
  url: string;
  provider: NetdiskCloudType;
}): string {
  const payload = {
    title: cleanAggregateResourceTitle(item.title).slice(0, 96) || item.title.slice(0, 96),
    url: item.url,
    provider: item.provider,
    strict: true,
  };
  return `ndshare::${encodeURIComponent(JSON.stringify(payload))}`;
}

export function cleanAggregateResourceTitle(rawTitle: string): string {
  const cleaned = cleanText(rawTitle)
    .replace(/^[\p{Extended_Pictographic}\uFE0F\u200D\s]+/gu, '')
    .replace(/^(?:【标题】|标题|资源名称|名称|片名|剧名)\s*[:：]\s*/i, '')
    .replace(/\s*(?:剧情简介|简介|描述|链接|地址|大小|标签|分类|频道|群组|声明)\s*[:：][\s\S]*$/i, '')
    .replace(/\s*(?:夸克|百度|阿里|UC|优汐|123)\s*[:：]\s*$/i, '')
    .trim();
  return cleaned || cleanText(rawTitle);
}

export function registerSubscriptionNetdiskSites(sites: TvBoxSite[]): void {
  const discoveredPanSou: string[] = [];
  for (const site of sites || []) {
    if (site.type === 0 || site.type === 1 || site.type === 4) continue;
    const label = `${site.key} ${site.name} ${site.api}`.toLowerCase();
    const isPanSou = isAggregatePanSite(site);
    const isNetdisk =
      isPanSou ||
      site.capability === 'netdisk' ||
      /wogg|muou|labi|duoduo|zhizhen|mihdr|ouge|erxiao|huban|shandian|huajuan|panwebshare|123pan/i.test(
        label
      );
    if (!isNetdisk) continue;

    const urls = extractExtDomains(site.ext);
    if (urls.length === 0) continue;

    if (isPanSou) {
      for (const u of urls) {
        if (!u.includes('127.0.0.1') && !u.includes('localhost')) {
          discoveredPanSou.push(u.replace(/\/api\/search\/?$/i, '').replace(/\/+$/, ''));
        }
      }
      continue;
    }

    const clusterKey = detectClusterKeyForSiteLabel(label) || 'sub_extra';
    const existing = NETDISK_MIRROR_CLUSTERS[clusterKey] || [];
    const freshOrigins: string[] = [];
    for (const u of urls) {
      try {
        const parsed = new URL(u);
        if (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') continue;
        freshOrigins.push(parsed.origin);
      } catch {
        // ignore invalid origin
      }
    }
    if (freshOrigins.length > 0) {
      NETDISK_MIRROR_CLUSTERS[clusterKey] = Array.from(new Set([...freshOrigins, ...existing]));
    }
  }

  if (discoveredPanSou.length > 0) {
    // Prefer verified HTTPS PanSou gateways; skip bare-IP HTTP endpoints that often 502
    const httpsDiscovered = discoveredPanSou.filter((u) => u.startsWith('https://'));
    dynamicPanSouBases = Array.from(new Set([...DEFAULT_PANSOU_BASES, ...httpsDiscovered]));
  }
}

function resolveCandidateMirrorsForSite(site: TvBoxSite): string[] {
  const fromExt = extractExtDomains(site.ext).map((u) => {
    try {
      return new URL(u).origin;
    } catch {
      return u;
    }
  });
  const label = `${site.key} ${site.name} ${site.api}`.toLowerCase();
  const clusterKey = detectClusterKeyForSiteLabel(label);
  const cluster = clusterKey ? NETDISK_MIRROR_CLUSTERS[clusterKey] || [] : [];

  const cached = healthyMirrorCache.get(site.key);
  return Array.from(
    new Set([...(cached ? [cached] : []), ...fromExt, ...cluster, ...getAllFallbackMirrors()])
  );
}

function isValidPortalHtml(html: string): boolean {
  if (!html || html.length < 220) return false;
  if (/Just a moment|cf-browser-verification|Attention Required! \| Cloudflare/i.test(html)) {
    return false;
  }
  return /module-item|module-search-item|voddetail|vod\/detail|stui-vodlist/i.test(html);
}

async function fetchPortalHtmlWithRacing(
  site: TvBoxSite,
  relativePath: string,
  parentSignal?: AbortSignal
): Promise<{ html: string; origin: string } | null> {
  const allMirrors = resolveCandidateMirrorsForSite(site);
  const mirrors = allMirrors.filter((o) => !isOriginInCooldown(o));
  const pool = mirrors.length > 0 ? mirrors : allMirrors.slice(0, 3);
  const BATCH = 3;

  for (let i = 0; i < Math.min(pool.length, 9); i += BATCH) {
    if (parentSignal?.aborted) return null;
    const slice = pool.slice(i, i + BATCH);
    try {
      const winner = await Promise.any(
        slice.map(async (origin) => {
          const sig = createTimeoutSignal(parentSignal, 3200);
          const targetUrl = new URL(relativePath, origin).toString();
          try {
            const res = await proxyFetch(targetUrl, {
              ua: BROWSER_HTML_UA,
              referer: origin,
              signal: sig,
            });
            if (!res.ok) {
              if (res.status >= 500 || res.status === 403 || res.status === 404) {
                markOriginFailed(origin);
              }
              throw new Error(`HTTP ${res.status}`);
            }
            const html = await res.text();
            if (!isValidPortalHtml(html)) {
              markOriginFailed(origin, 2 * 60 * 1000);
              throw new Error('Invalid or CF-blocked HTML');
            }
            return { html, origin };
          } catch (err) {
            if (!parentSignal?.aborted) {
              markOriginFailed(origin);
            }
            throw err;
          }
        })
      );
      healthyMirrorCache.set(site.key, winner.origin);
      return winner;
    } catch {
      // Continue to next mirror batch
    }
  }
  return null;
}

function resolveAssetAgainstOrigin(rawPic: string, baseOrigin: string): string {
  if (!rawPic) return '';
  let candidate = rawPic.trim();
  const downIdx = candidate.indexOf('search/down?url=');
  if (downIdx >= 0) {
    const encoded = candidate.slice(downIdx + 'search/down?url='.length).split('&')[0];
    try {
      candidate = decodeURIComponent(encoded);
    } catch {
      // keep raw
    }
  }
  try {
    return new URL(candidate, baseOrigin).toString();
  } catch {
    return candidate;
  }
}

function cleanText(s: string | null | undefined): string {
  return String(s || '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseWoggCardsFromHtml(
  html: string,
  baseOrigin: string,
  site: TvBoxSite,
  mode: 'list' | 'search'
): VodItem[] {
  if (typeof DOMParser === 'undefined') return [];
  const doc = new DOMParser().parseFromString(html, 'text/html');

  const selectors =
    mode === 'search'
      ? ['.module-search-item', '.module-items .module-item', '.module-list .module-item']
      : ['.module-items .module-item', '#main .module-item', '.module-item', '.stui-vodlist li'];

  let elements: Element[] = [];
  for (const sel of selectors) {
    const found = Array.from(doc.querySelectorAll(sel));
    if (found.length > 0) {
      elements = found;
      break;
    }
  }

  const out: VodItem[] = [];
  const seenHrefs = new Set<string>();

  for (const el of elements) {
    const titleAnchor =
      el.querySelector(
        '.video-info-header h3 a[href], .module-item-titlebox a[href], a.video-serial[href]'
      ) ||
      el.querySelector('a[href*="voddetail"], a[href*="vod/detail"], a[href*="vodplay"]') ||
      el.querySelector('a[href]');
    if (!titleAnchor) continue;

    let rawHref = titleAnchor.getAttribute('href') || '';
    if (!rawHref) continue;
    rawHref = rawHref
      .replace('/vodplay/', '/voddetail/')
      .replace(/-\d+-\d+\.html$/i, '.html');
    if (!/voddetail|vod\/detail/i.test(rawHref)) continue;

    let absHref = rawHref;
    try {
      absHref = new URL(rawHref, baseOrigin).toString();
    } catch {
      continue;
    }
    if (seenHrefs.has(absHref)) continue;
    seenHrefs.add(absHref);

    const img = el.querySelector('img');
    const rawTitle =
      cleanText(el.querySelector('.video-info-header h3 a, .module-item-title')?.textContent) ||
      cleanText(titleAnchor.getAttribute('title')) ||
      cleanText(img?.getAttribute('alt')) ||
      cleanText(titleAnchor.textContent);
    if (!rawTitle) continue;

    const cleanTitle = rawTitle
      .replace(/^[【\[]?(?:立即|超清|高清|蓝光)?(?:播放|观看)[：:\s]*/i, '')
      .trim();

    const rawPic =
      img?.getAttribute('data-src') ||
      img?.getAttribute('data-original') ||
      img?.getAttribute('src') ||
      '';
    const remark = cleanText(
      el.querySelector('.video-serial, .module-item-note, .module-item-text')?.textContent
    );

    out.push({
      vod_id: `ndhtml::${encodeURIComponent(absHref)}`,
      vod_name: cleanTitle,
      vod_pic: resolveAssetAgainstOrigin(rawPic, baseOrigin),
      vod_remarks: remark || undefined,
      siteKey: site.key,
      siteName: site.name,
      style: site.style,
    });
  }

  return out;
}

function parseNavCategoriesFromHtml(html: string): VodCategory[] {
  if (typeof DOMParser === 'undefined') return [];
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const out: VodCategory[] = [];
  const seen = new Set<string>();

  const anchors = Array.from(
    doc.querySelectorAll('.module-nav a[href], .nav-menu a[href], header nav a[href], a[href]')
  );
  for (const a of anchors) {
    const href = a.getAttribute('href') || '';
    const m =
      href.match(/\/vodshow\/(\d+)[-_/.]/i) ||
      href.match(/\/vod\/show\/id\/(\d+)/i) ||
      href.match(/\/vodtype\/(\d+)/i) ||
      href.match(/\/type\/id\/(\d+)/i);
    if (!m) continue;
    const id = m[1];
    if (seen.has(id)) continue;
    const name = cleanText(a.textContent);
    if (!name || name.length > 6 || /首页|排行|留言|求片|公告|APP|下载|登录|今日|热榜/.test(name)) {
      continue;
    }
    seen.add(id);
    out.push({ type_id: id, type_name: name });
  }
  return out.slice(0, 10);
}

export interface ExtractedShareLink {
  provider: NetdiskCloudType | 'magnet';
  label: string;
  url: string;
}

function canonicalOriginForProvider(provider: NetdiskCloudType): string {
  if (provider === 'quark') return QUARK_ORIGIN;
  if (provider === 'uc') return UC_DRIVE_ORIGIN;
  if (provider === 'baidu') return new URL('/', BAIDU_PAN_REF_URL).origin;
  if (provider === 'pan123') return PAN123_ORIGIN;
  return ALI_ORIGIN;
}

export function extractShareLinksFromDetailHtml(html: string): ExtractedShareLink[] {
  const normalizedHtml = (html || '')
    .replace(/\\\//g, '/')
    .replace(/&amp;/g, '&')
    .replace(/&#x3D;/gi, '=')
    .replace(/&#61;/g, '=');
  const found: ExtractedShareLink[] = [];
  const seen = new Set<string>();

  const SHARE_RE =
    /(?:pan\.q(?:ua|oa)rk\.cn\/s\/[A-Za-z0-9]+|(?:drive|fast)\.uc\.cn\/s\/[A-Za-z0-9]+|(?:pan|yun)\.baidu\.com\/(?:s\/[A-Za-z0-9_-]+|share\/init\?surl=[A-Za-z0-9_-]+)|(?:www\.)?(?:alipan|aliyundrive)\.com\/s\/[A-Za-z0-9]+|(?:www\.|yun\.)?(?:123pan\.(?:com|cn)|123\d{3}\.com)\/s\/[A-Za-z0-9_-]+)(?:#\/list\/share[A-Za-z0-9/_=-]*)?(?:[?&][A-Za-z0-9_=&%-]+)?(?:#\/list\/share[A-Za-z0-9/_=-]*)?/gi;

  let m: RegExpExecArray | null;
  while ((m = SHARE_RE.exec(normalizedHtml)) !== null) {
    const rawMatch = m[0].trim().replace(/\.html$/i, '');
    const lower = rawMatch.toLowerCase();
    let provider: NetdiskCloudType = 'quark';
    if (lower.includes('uc.cn')) provider = 'uc';
    else if (lower.includes('baidu.com')) provider = 'baidu';
    else if (lower.includes('alipan') || lower.includes('aliyundrive')) provider = 'ali';
    else if (/(?:123pan\.(?:com|cn)|123\d{3}\.com)/.test(lower)) provider = 'pan123';

    const inlinePwdMatch = rawMatch.match(/[?&](?:pwd|passcode|password)=([A-Za-z0-9]{4,12})/i);
    const withoutHash = rawMatch.replace(/#\/list\/share[A-Za-z0-9/_=-]*/gi, '');
    const slashIdx = withoutHash.indexOf('/');
    const pathAndQuery = slashIdx >= 0 ? withoutHash.slice(slashIdx) : '/';
    let fullUrl = new URL(pathAndQuery, canonicalOriginForProvider(provider)).toString();

    if (inlinePwdMatch?.[1] && !/[?&](?:pwd|passcode|password)=/i.test(fullUrl)) {
      fullUrl += (fullUrl.includes('?') ? '&' : '?') + `pwd=${inlinePwdMatch[1]}`;
    }

    if (!/[?&](?:pwd|passcode|password)=/i.test(fullUrl)) {
      const trailing = normalizedHtml.slice(
        m.index + m[0].length,
        m.index + m[0].length + 140
      );
      const codeMatch = trailing.match(/(?:提取码|密码|访问码|pwd)[：:\s=]*([A-Za-z0-9]{4})\b/i);
      if (codeMatch?.[1]) {
        fullUrl += (fullUrl.includes('?') ? '&' : '?') + `pwd=${codeMatch[1]}`;
      }
    }

    const dedupeKey = `${provider}|${fullUrl.split('#')[0]}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    found.push({
      provider,
      label: CLOUD_PROVIDER_META[provider].alias,
      url: fullUrl,
    });
  }

  const MAGNET_RE = /magnet:\?xt=urn:btih:[a-zA-Z0-9]{32,40}[^\s"'<>]*/gi;
  while ((m = MAGNET_RE.exec(normalizedHtml)) !== null) {
    const url = m[0].trim();
    if (seen.has(url)) continue;
    seen.add(url);
    found.push({ provider: 'magnet', label: '磁力', url });
  }

  found.sort((a, b) => {
    const ia = a.provider === 'magnet' ? 99 : NETDISK_PRIORITY_ORDER.indexOf(a.provider);
    const ib = b.provider === 'magnet' ? 99 : NETDISK_PRIORITY_ORDER.indexOf(b.provider);
    return ia - ib;
  });

  return found;
}

const CN_SEASON_MAP: Record<string, number> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
};

function parseSeasonNum(token: string | undefined): number | null {
  if (!token) return null;
  const t = token.trim();
  if (/^\d+$/.test(t)) return Number(t);
  if (CN_SEASON_MAP[t]) return CN_SEASON_MAP[t];
  if (t.startsWith('十') && t.length === 2 && CN_SEASON_MAP[t[1]]) {
    return 10 + CN_SEASON_MAP[t[1]];
  }
  return null;
}

export interface RescueQuerySpec {
  rawTitle: string;
  coreKw: string;
  targetSeason: number | null;
}

/**
 * Normalizes noisy detail titles (e.g. `"庆余年 第一季 (2019)"`, `"[4K臻彩] 庆余年 第二季 全集"`)
 * into a clean core series keyword (`"庆余年"`) + season target so sibling MacCMS portals and
 * PanSou never reject valid un-suffixed shares (`"庆余年 4K 全46集"`).
 */
export function parseRescueQuerySpec(vodTitle: string): RescueQuerySpec {
  const rawTitle = cleanText(vodTitle);
  if (!rawTitle) return { rawTitle: '', coreKw: '', targetSeason: null };

  let s = rawTitle
    .replace(/^[【\[](?:4K|2160[pP]|1080[pP]|蓝光|超清|杜比|臻彩|高码|国语|粤语|双语|中字)[^】\]]*[】\]]\s*/gi, '')
    .replace(/[《》【】\[\]]/g, ' ')
    .replace(/[(（](?:19|20)\d{2}[)）]/g, ' ')
    .replace(/[(（][^)）]{1,18}[)）]/g, ' ');

  let targetSeason: number | null = null;
  const cnSeason = s.match(/第\s*([一二三四五六七八九十\d]{1,2})\s*[季部]/);
  const enSeason = s.match(/\b(?:Season\s*0?|S0?)([1-9]\d?)\b/i);
  if (cnSeason) {
    targetSeason = parseSeasonNum(cnSeason[1]);
  } else if (enSeason) {
    targetSeason = Number(enSeason[1]);
  }

  s = s
    .replace(/第\s*[一二三四五六七八九十\d]{1,2}\s*[季部]/g, ' ')
    .replace(/\b(?:Season\s*0?\d+|S0?\d+(?:E\d+)?)\b/gi, ' ')
    .replace(
      /\b(?:4K|2160[pP]|1080[pP]|720[pP]|UHD|HDR\d*\+?|DoVi|Dolby|REMUX|BluRay|WEB-DL|HEVC|H\.?265|x265|60fps|120fps)\b/gi,
      ' '
    )
    .replace(
      /(?:臻彩视界|臻彩|杜比视界|杜比|高码率|高码|蓝光原盘|原盘|未删减版|完整版|国粤双语|中英双语|国语|粤语|中字|全\s*\d+\s*[集话期]|更新至\s*\d+\s*[集话期]|完结)/gi,
      ' '
    );

  let coreKw = cleanText(s);
  const trailingSeq = coreKw.match(/^([\u4e00-\u9fa5A-Za-z]{2,})\s*([2-9])$/);
  if (trailingSeq) {
    if (!targetSeason) targetSeason = Number(trailingSeq[2]);
    coreKw = trailingSeq[1].trim();
  }

  if (!coreKw) {
    coreKw = cleanText(rawTitle.replace(/[《》\[\]【】()（）]/g, ''));
  }

  return { rawTitle, coreKw, targetSeason };
}

function detectCandidateSeasonInfo(
  candidateTitle: string,
  coreKw: string
): { explicitSeason: number | null; coversMultiSeasons: boolean } {
  const s = cleanText(candidateTitle);
  const coversMultiSeasons =
    /(?:1|一)\s*[-~至到、]\s*[2-9二三四五六七八九]\s*[季部]|第\s*一\s*[二三四]\s*季|全\s*[2-9二三四五六七八九]\s*季|\bS0?1\s*[-~]\s*S0?[2-9]\b/i.test(
      s
    );
  if (coversMultiSeasons) {
    return { explicitSeason: null, coversMultiSeasons: true };
  }

  const cnSeason = s.match(/第\s*([一二三四五六七八九十\d]{1,2})\s*[季部]/);
  if (cnSeason) {
    return { explicitSeason: parseSeasonNum(cnSeason[1]), coversMultiSeasons: false };
  }
  const enSeason = s.match(/\b(?:Season\s*0?|S0?)([1-9]\d?)(?:[^0-9]|$)/i);
  if (enSeason) {
    return { explicitSeason: Number(enSeason[1]), coversMultiSeasons: false };
  }
  if (coreKw.length >= 2) {
    const strippedQuality = s.replace(
      /\b(?:[248][kK]|2160[pP]|1080[pP]|720[pP]|60fps|120fps|H\.?26[45]|x26[45]|HDR\d*\+?)\b/g,
      ' '
    );
    const escaped = coreKw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const seqMatch = strippedQuality.match(
      new RegExp(`${escaped}\\s*([2-9])(?![0-9A-Za-z帧集话期季部月日.])`, 'i')
    );
    if (seqMatch) {
      return { explicitSeason: Number(seqMatch[1]), coversMultiSeasons: false };
    }
  }
  return { explicitSeason: null, coversMultiSeasons: false };
}

export function matchesRescueSeriesTitle(candidateTitle: string, spec: RescueQuerySpec): boolean {
  if (!spec.coreKw || !candidateTitle) return false;
  if (scoreVodRelevance({ vod_name: candidateTitle }, spec.coreKw) < 72) {
    return false;
  }
  const { explicitSeason, coversMultiSeasons } = detectCandidateSeasonInfo(
    candidateTitle,
    spec.coreKw
  );
  if (coversMultiSeasons) return true;

  if (spec.targetSeason && spec.targetSeason >= 2) {
    return explicitSeason === spec.targetSeason;
  }
  // Target is Season 1 or unspecified: accept unnumbered or Season 1, reject Season >= 2
  if (explicitSeason !== null && explicitSeason >= 2) {
    return false;
  }
  return true;
}

interface RawPanSouShareHit {
  provider: NetdiskCloudType;
  title: string;
  url: string;
  datetime: string;
  pic?: string;
  passcode?: string;
  source?: string;
}

const PANSOU_SESSION_STORAGE_PREFIX = 'tvbox.pansou_cache.v1::';
const PANSOU_SESSION_TTL_MS = 10 * 60 * 1000;

function readPanSouSessionCache(cacheKey: string): RawPanSouShareHit[] | null {
  if (typeof sessionStorage === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem(PANSOU_SESSION_STORAGE_PREFIX + cacheKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { expiresAt?: number; hits?: RawPanSouShareHit[] };
    if (
      typeof parsed.expiresAt === 'number' &&
      parsed.expiresAt > Date.now() &&
      Array.isArray(parsed.hits) &&
      parsed.hits.length > 0
    ) {
      return parsed.hits;
    }
    sessionStorage.removeItem(PANSOU_SESSION_STORAGE_PREFIX + cacheKey);
  } catch {
    // ignore storage errors
  }
  return null;
}

function writePanSouSessionCache(cacheKey: string, hits: RawPanSouShareHit[]): void {
  if (typeof sessionStorage === 'undefined' || hits.length === 0) return;
  try {
    sessionStorage.setItem(
      PANSOU_SESSION_STORAGE_PREFIX + cacheKey,
      JSON.stringify({
        expiresAt: Date.now() + PANSOU_SESSION_TTL_MS,
        hits: hits.slice(0, 160),
      })
    );
  } catch {
    // ignore quota errors
  }
}

async function fetchPanSouSharesByCloud(
  keyword: string,
  parentSignal?: AbortSignal,
  options?: { allowAllSeasons?: boolean }
): Promise<RawPanSouShareHit[]> {
  const spec = parseRescueQuerySpec(keyword);
  if (!spec.coreKw) return [];
  const allowAllSeasons = Boolean(options?.allowAllSeasons && !spec.targetSeason);

  const cacheKey = `${spec.coreKw}::${spec.targetSeason ?? 'any'}::${allowAllSeasons ? 'all' : 'strict'}`;
  const cached = panSouShareCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.hits;
  }
  const sessionCached = readPanSouSessionCache(cacheKey);
  if (sessionCached) {
    panSouShareCache.set(cacheKey, {
      expiresAt: Date.now() + SEARCH_RESULT_CACHE_TTL_MS,
      hits: sessionCached,
    });
    return sessionCached;
  }
  const existingInFlight = panSouInFlight.get(cacheKey);
  if (existingInFlight) {
    return existingInFlight;
  }

  const runPanSouQuery = async (): Promise<RawPanSouShareHit[]> => {
  const colonBase = spec.coreKw.split(/[:：]/)[0]?.trim() || '';
  const colonBaseSpec =
    colonBase && colonBase !== spec.coreKw && colonBase.replace(/\s+/g, '').length >= 4
      ? parseRescueQuerySpec(colonBase)
      : null;

  const matchesHitTitle = (candidateTitle: string, fallbackSpec?: RescueQuerySpec | null): boolean => {
    if (!candidateTitle || isNonVideoShareTitle(candidateTitle)) return false;
    if (allowAllSeasons) {
      if (scoreVodRelevance({ vod_name: candidateTitle }, spec.coreKw) >= 72) return true;
      return Boolean(
        fallbackSpec && scoreVodRelevance({ vod_name: candidateTitle }, fallbackSpec.coreKw) >= 85
      );
    }
    if (matchesRescueSeriesTitle(candidateTitle, spec)) return true;
    return Boolean(
      fallbackSpec &&
        scoreVodRelevance({ vod_name: candidateTitle }, fallbackSpec.coreKw) >= 85 &&
        matchesRescueSeriesTitle(candidateTitle, fallbackSpec)
    );
  };

  const endpoints = dynamicPanSouBases
    .filter((base) => !isOriginInCooldown(base))
    .slice(0, 2);
  if (endpoints.length === 0) return [];
  const out: RawPanSouShareHit[] = [];
  const seenUrls = new Set<string>();

  const typeMap: Array<{ panKeys: string[]; provider: NetdiskCloudType }> = [
    { panKeys: ['quark'], provider: 'quark' },
    { panKeys: ['uc'], provider: 'uc' },
    { panKeys: ['baidu'], provider: 'baidu' },
    { panKeys: ['aliyun', 'ali'], provider: 'ali' },
    { panKeys: ['123', '123pan', 'pan123'], provider: 'pan123' },
  ];

  const queryEndpoints = async (
    queryKw: string,
    getTimeoutMs: number,
    postTimeoutMs: number,
    fallbackSpec?: RescueQuerySpec | null
  ): Promise<void> => {
    await Promise.all(
      endpoints.map(async (base) => {
        try {
          // Prefer GET /api/search?kw=...&res=merge&src=all first (most reliable across PanSou edge gateways)
          // Cold PanSou aggregate queries frequently take 5.5–8s, so allow >=10s before giving up.
          const getUrl = new URL('/api/search', base);
          getUrl.searchParams.set('kw', queryKw);
          getUrl.searchParams.set('res', 'merge');
          getUrl.searchParams.set('src', 'all');
          let res = await proxyFetch(getUrl.toString(), {
            ua: BROWSER_HTML_UA,
            signal: createTimeoutSignal(parentSignal, getTimeoutMs),
          }).catch(() => null);

          if (!res || !res.ok) {
            const postEndpoint = new URL('/api/search', base).toString();
            res = await proxyFetch(postEndpoint, {
              method: 'POST',
              ua: BROWSER_HTML_UA,
              contentType: 'application/json',
              body: JSON.stringify({
                kw: queryKw,
                res: 'merge',
                src: 'all',
              }),
              signal: createTimeoutSignal(parentSignal, postTimeoutMs),
            }).catch(() => null);
          }
          if (!res || !res.ok) {
            if (res && (res.status >= 500 || res.status === 404 || res.status === 403)) {
              markOriginFailed(base, 30_000);
            }
            return;
          }
          const rawText = await res.text().catch(() => '');
          if (!rawText.trim().startsWith('{')) {
            markOriginFailed(base, 30_000);
            return;
          }
          const data = JSON.parse(rawText) as {
            data?: {
              merged_by_type?: Record<string, Array<Record<string, unknown>>>;
              results?: Array<Record<string, unknown>>;
            };
            merged_by_type?: Record<string, Array<Record<string, unknown>>>;
            results?: Array<Record<string, unknown>>;
          };
          const byType = data.data?.merged_by_type || data.merged_by_type || {};

          for (const { panKeys, provider } of typeMap) {
            const mergedEntries: Array<Record<string, unknown>> = [];
            for (const k of panKeys) {
              if (Array.isArray(byType[k])) {
                mergedEntries.push(...byType[k]);
              }
            }
            mergedEntries.sort((a, b) => {
              const ta = String(a.datetime || a.updated_at || a.time || '');
              const tb = String(b.datetime || b.updated_at || b.time || '');
              return tb.localeCompare(ta);
            });

            for (const entry of mergedEntries) {
              let rawShareUrl = String(entry.url || entry.share_url || '').trim();
              if (!rawShareUrl) continue;
              rawShareUrl = rawShareUrl
                .replace(/pan\.qoark\.cn/gi, 'pan.quark.cn')
                .replace(/#\/list\/share[^\s?]*/i, '')
                .replace(/\?提取码(?:%EF%BC%9A|:|：)[^&\s]*/i, '');
              const pwd = String(entry.password || entry.pwd || '').trim();
              if (pwd && !/[?&](?:pwd|passcode|password)=/i.test(rawShareUrl)) {
                rawShareUrl += (rawShareUrl.includes('?') ? '&' : '?') + `pwd=${pwd}`;
              }
              const dedupeKey = `${provider}|${rawShareUrl.split('#')[0]}`;
              if (seenUrls.has(dedupeKey)) continue;

              const title = cleanText(
                String(entry.note || entry.title || entry.name || queryKw)
              );
              if (!matchesHitTitle(title, fallbackSpec)) continue;

              const imgs = Array.isArray(entry.images) ? entry.images : [];
              const pic = typeof imgs[0] === 'string' ? imgs[0].trim() : undefined;
              const source = typeof entry.source === 'string' ? entry.source.trim() : undefined;

              seenUrls.add(dedupeKey);
              out.push({
                provider,
                title,
                url: rawShareUrl,
                datetime: String(entry.datetime || ''),
                pic,
                passcode: pwd || undefined,
                source,
              });
            }
          }

          // Fallback if a PanSou instance returned `results[].links` instead of `merged_by_type`
          const rawResults = data.data?.results || data.results || [];
          for (const rItem of rawResults) {
            const rTitle = cleanText(String(rItem.title || rItem.content || queryKw));
            if (!matchesHitTitle(rTitle, fallbackSpec)) continue;
            const links = Array.isArray(rItem.links)
              ? (rItem.links as Array<Record<string, unknown>>)
              : [];
            for (const lk of links) {
              const lkType = String(lk.type || '').toLowerCase();
              const mapped = typeMap.find((m) => m.panKeys.includes(lkType));
              if (!mapped) continue;
              let rawShareUrl = String(lk.url || '').trim();
              if (!rawShareUrl) continue;
              rawShareUrl = rawShareUrl
                .replace(/pan\.qoark\.cn/gi, 'pan.quark.cn')
                .replace(/#\/list\/share[^\s?]*/i, '')
                .replace(/\?提取码(?:%EF%BC%9A|:|：)[^&\s]*/i, '');
              const pwd = String(lk.password || lk.pwd || '').trim();
              if (pwd && !/[?&](?:pwd|passcode|password)=/i.test(rawShareUrl)) {
                rawShareUrl += (rawShareUrl.includes('?') ? '&' : '?') + `pwd=${pwd}`;
              }
              const dedupeKey = `${mapped.provider}|${rawShareUrl.split('#')[0]}`;
              if (seenUrls.has(dedupeKey)) continue;
              seenUrls.add(dedupeKey);
              out.push({
                provider: mapped.provider,
                title: rTitle,
                url: rawShareUrl,
                datetime: String(lk.datetime || rItem.datetime || ''),
                passcode: pwd || undefined,
              });
            }
          }
        } catch {
          if (!parentSignal?.aborted) {
            markOriginFailed(base, 30_000);
          }
        }
      })
    );
  };

  await queryEndpoints(spec.coreKw, 10_500, 8_500);
  if (out.length === 0 && colonBaseSpec && !parentSignal?.aborted) {
    await queryEndpoints(colonBaseSpec.coreKw, 9_000, 7_500, colonBaseSpec);
  }

  if (!parentSignal?.aborted && out.length > 0) {
    panSouShareCache.set(cacheKey, {
      expiresAt: Date.now() + SEARCH_RESULT_CACHE_TTL_MS,
      hits: out,
    });
    writePanSouSessionCache(cacheKey, out);
  }
  return out;
  };

  const task = runPanSouQuery();
  panSouInFlight.set(cacheKey, task);
  void task
    .finally(() => {
      if (panSouInFlight.get(cacheKey) === task) {
        panSouInFlight.delete(cacheKey);
      }
    })
    .catch(() => {});
  return task;
}

async function fetchSiblingPortalShares(
  vodTitle: string,
  excludeOrigin?: string,
  parentSignal?: AbortSignal
): Promise<ExtractedShareLink[]> {
  if (parentSignal?.aborted) return [];
  if (excludeOrigin && excludeOrigin.includes('127.0.0.1')) {
    return [];
  }

  const spec = parseRescueQuerySpec(vodTitle);
  if (!spec.coreKw) return [];

  const cacheKey = `${spec.coreKw}::${spec.targetSeason ?? 'any'}`;
  const cached = siblingPortalShareCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.links;
  }

  const allClusters: Array<{ key: string; origins: string[] }> = [
    { key: 'sib_huban', origins: NETDISK_MIRROR_CLUSTERS.huban },
    { key: 'sib_kuaiying', origins: NETDISK_MIRROR_CLUSTERS.kuaiying },
    { key: 'sib_ouge', origins: NETDISK_MIRROR_CLUSTERS.ouge },
    { key: 'sib_huajuan', origins: NETDISK_MIRROR_CLUSTERS.huajuan },
    { key: 'sib_shandian', origins: NETDISK_MIRROR_CLUSTERS.shandian },
    { key: 'sib_duoduo', origins: NETDISK_MIRROR_CLUSTERS.duoduo },
    { key: 'sib_muou', origins: NETDISK_MIRROR_CLUSTERS.muou },
    { key: 'sib_labi', origins: NETDISK_MIRROR_CLUSTERS.labi },
    { key: 'sib_wogg', origins: NETDISK_MIRROR_CLUSTERS.wogg },
  ];

  // Prefer clusters with a known healthy mirror, and cap total clusters per rescue
  const rankedClusters = allClusters
    .map((cluster) => {
      const cachedOrigin = healthyMirrorCache.get(cluster.key);
      const aliveOrigins = Array.from(
        new Set([...(cachedOrigin ? [cachedOrigin] : []), ...cluster.origins])
      ).filter((o) => o && o !== excludeOrigin && !isOriginInCooldown(o));
      return {
        cluster,
        hasHealthyCache: Boolean(cachedOrigin && aliveOrigins.includes(cachedOrigin)),
        aliveOrigins,
      };
    })
    .filter((entry) => entry.aliveOrigins.length > 0)
    .sort((a, b) => Number(b.hasHealthyCache) - Number(a.hasHealthyCache))
    .slice(0, 4);

  const encKw = encodeURIComponent(spec.coreKw);
  const collected: ExtractedShareLink[] = [];
  const seenProviders = new Set<string>();

  const queryCluster = async (
    cluster: { key: string; origins: string[] },
    aliveOrigins: string[]
  ): Promise<ExtractedShareLink[]> => {
    if (parentSignal?.aborted) return [];
    const dummySite: TvBoxSite = {
      key: cluster.key,
      name: cluster.key,
      type: 3,
      api: 'csp_WoGGGuard',
      searchable: 1,
      quickSearch: 1,
      filterable: 0,
    };

    const preferredTpl = mirrorSearchPathCache.get(cluster.key) || SEARCH_PATH_TEMPLATES[0];
    const relPath = preferredTpl.replace(/\{kw\}/g, encKw).replace(/\{pg\}/g, '1');
    let winner: { html: string; origin: string } | null = null;
    try {
      winner = await Promise.any(
        aliveOrigins.slice(0, 2).map(async (origin) => {
          const sig = createTimeoutSignal(parentSignal, 3000);
          try {
            const sRes = await proxyFetch(new URL(relPath, origin).toString(), {
              ua: BROWSER_HTML_UA,
              referer: origin,
              signal: sig,
            });
            if (!sRes.ok) {
              if (sRes.status >= 500 || sRes.status === 404 || sRes.status === 403) {
                markOriginFailed(origin);
              }
              throw new Error(`HTTP ${sRes.status}`);
            }
            const sHtml = await sRes.text();
            if (!isValidPortalHtml(sHtml)) {
              markOriginFailed(origin, 2 * 60 * 1000);
              throw new Error('Invalid portal HTML');
            }
            return { html: sHtml, origin };
          } catch (err) {
            if (!parentSignal?.aborted) {
              markOriginFailed(origin);
            }
            throw err;
          }
        })
      );
    } catch {
      winner = null;
    }
    if (!winner || parentSignal?.aborted) return [];

    healthyMirrorCache.set(cluster.key, winner.origin);
    mirrorSearchPathCache.set(cluster.key, preferredTpl);
    const cards = parseWoggCardsFromHtml(winner.html, winner.origin, dummySite, 'search');
    const matchedCard = cards
      .filter((c) => matchesRescueSeriesTitle(c.vod_name, spec))
      .sort(
        (a, b) =>
          scoreVodRelevance({ vod_name: b.vod_name }, spec.rawTitle || spec.coreKw) -
          scoreVodRelevance({ vod_name: a.vod_name }, spec.rawTitle || spec.coreKw)
      )[0];

    if (!matchedCard || !matchedCard.vod_id.startsWith('ndhtml::')) return [];

    try {
      const detailUrl = decodeURIComponent(matchedCard.vod_id.slice('ndhtml::'.length));
      const dRes = await proxyFetch(detailUrl, {
        ua: BROWSER_HTML_UA,
        referer: winner.origin,
        signal: createTimeoutSignal(parentSignal, 3000),
      });
      if (!dRes.ok) return [];
      const dHtml = await dRes.text();
      return extractShareLinksFromDetailHtml(dHtml).filter((s) => s.provider !== 'magnet');
    } catch {
      return [];
    }
  };

  // Bounded waves of 2 clusters max, short-circuiting as soon as playable links are found
  const CLUSTER_WAVE_SIZE = 2;
  for (let i = 0; i < rankedClusters.length; i += CLUSTER_WAVE_SIZE) {
    if (parentSignal?.aborted) break;
    const wave = rankedClusters.slice(i, i + CLUSTER_WAVE_SIZE);
    const waveResults = await Promise.all(
      wave.map((entry) => queryCluster(entry.cluster, entry.aliveOrigins))
    );
    for (const links of waveResults) {
      for (const lk of links) {
        collected.push(lk);
        seenProviders.add(lk.provider);
      }
    }
    if (seenProviders.size >= 2 || collected.length >= 2) {
      break;
    }
  }

  if (!parentSignal?.aborted && collected.length > 0) {
    siblingPortalShareCache.set(cacheKey, {
      expiresAt: Date.now() + SEARCH_RESULT_CACHE_TTL_MS,
      links: collected,
    });
  }

  return collected;
}

interface MultiShareVodPayload {
  title: string;
  pic?: string;
  shares: Array<{ provider: NetdiskCloudType; url: string; label?: string }>;
}

function groupPanSouSharesIntoVodItems(
  hits: RawPanSouShareHit[],
  site: TvBoxSite,
  keyword: string
): VodItem[] {
  if (hits.length === 0) return [];
  const groups = new Map<
    string,
    {
      displayTitle: string;
      pic?: string;
      shares: Array<{ provider: NetdiskCloudType; url: string }>;
    }
  >();

  for (const hit of hits) {
    const cleanDisplay =
      hit.title
        .replace(
          /\s*(?:4K|2160[pP]|1080[pP]|HDR\d*\+?|杜比视界|臻彩|高码|蓝光|原盘|全集|完结).*$/i,
          ''
        )
        .trim() || hit.title;
    const hitSpec = parseRescueQuerySpec(hit.title);
    const canonicalTitle = hitSpec.coreKw
      ? hitSpec.targetSeason && hitSpec.targetSeason >= 2
        ? `${hitSpec.coreKw} 第${hitSpec.targetSeason}季`
        : hitSpec.coreKw
      : cleanDisplay;
    const normKey =
      normalizeForSearchMatch(canonicalTitle) ||
      normalizeForSearchMatch(cleanDisplay) ||
      normalizeForSearchMatch(hit.title);
    if (!normKey) continue;

    let grp = groups.get(normKey);
    if (!grp) {
      grp = { displayTitle: canonicalTitle.slice(0, 42), pic: hit.pic, shares: [] };
      groups.set(normKey, grp);
    } else if (!grp.pic && hit.pic) {
      grp.pic = hit.pic;
    }
    if (grp.shares.filter((s) => s.provider === hit.provider).length < 4) {
      grp.shares.push({ provider: hit.provider, url: hit.url });
    }
  }

  const items: VodItem[] = [];
  for (const grp of groups.values()) {
    grp.shares.sort(
      (a, b) =>
        NETDISK_PRIORITY_ORDER.indexOf(a.provider) - NETDISK_PRIORITY_ORDER.indexOf(b.provider)
    );
    const presentAliases = Array.from(
      new Set(grp.shares.map((s) => CLOUD_PROVIDER_META[s.provider].alias))
    );
    const payload: MultiShareVodPayload = {
      title: grp.displayTitle,
      pic: grp.pic,
      shares: grp.shares,
    };
    items.push({
      vod_id: `ndmulti::${encodeURIComponent(JSON.stringify(payload))}`,
      vod_name: grp.displayTitle,
      vod_pic: grp.pic || '',
      vod_remarks: presentAliases.join(' / '),
      siteKey: site.key,
      siteName: site.name,
      style: site.style,
    });
  }

  return filterAndRankVodItems(
    items.map((item) => ({ item })),
    keyword
  ).slice(0, 20);
}

interface ProbedShareCandidate {
  provider: NetdiskCloudType;
  shareUrl: string;
  episodes: VodEpisode[];
  baiduGatedByLogin?: boolean;
  fromPrimaryHtml: boolean;
}

async function probeSingleCloudShare(
  provider: NetdiskCloudType,
  shareUrl: string,
  fromPrimaryHtml: boolean
): Promise<ProbedShareCandidate> {
  try {
    if (provider === 'quark') {
      const episodes = await listQuarkShareEpisodes(shareUrl);
      return { provider, shareUrl, episodes, fromPrimaryHtml };
    }
    if (provider === 'uc') {
      const episodes = await listUcShareEpisodes(shareUrl);
      return { provider, shareUrl, episodes, fromPrimaryHtml };
    }
    if (provider === 'ali') {
      const episodes = await listAliShareEpisodes(shareUrl);
      return { provider, shareUrl, episodes, fromPrimaryHtml };
    }
    if (provider === 'pan123') {
      const episodes = await listPan123ShareEpisodes(shareUrl);
      return { provider, shareUrl, episodes, fromPrimaryHtml };
    }
    const baiduRes = await probeBaiduShareWithAuthStatus(shareUrl);
    return {
      provider,
      shareUrl,
      episodes: baiduRes.episodes,
      baiduGatedByLogin: baiduRes.gatedByLogin,
      fromPrimaryHtml,
    };
  } catch {
    return { provider, shareUrl, episodes: [], fromPrimaryHtml };
  }
}

export async function buildMultiCloudPlayLines(
  shares: ExtractedShareLink[],
  site: TvBoxSite,
  vodTitle: string,
  enableCrossRescue: boolean,
  primaryOriginHint?: string,
  signal?: AbortSignal
): Promise<VodPlayLine[]> {
  const magnets = shares.filter((s) => s.provider === 'magnet');
  const htmlCloudShares = shares.filter(
    (s): s is ExtractedShareLink & { provider: NetdiskCloudType } => s.provider !== 'magnet'
  );

  const seenUrlsByProvider = new Map<NetdiskCloudType, Set<string>>();
  const markSeen = (provider: NetdiskCloudType, url: string): boolean => {
    const key = url.split('#')[0].trim();
    if (!key) return false;
    let set = seenUrlsByProvider.get(provider);
    if (!set) {
      set = new Set();
      seenUrlsByProvider.set(provider, set);
    }
    if (set.has(key)) return false;
    set.add(key);
    return true;
  };

  const byProviderBuckets = new Map<NetdiskCloudType, Array<{ provider: NetdiskCloudType; url: string }>>();
  for (const s of htmlCloudShares) {
    if (markSeen(s.provider, s.url)) {
      const list = byProviderBuckets.get(s.provider) || [];
      list.push({ provider: s.provider, url: s.url });
      byProviderBuckets.set(s.provider, list);
    }
  }

  // Round-robin across providers so Baidu/Ali/UC shares are never starved by 6+ Quark links
  const cappedInitial: Array<{ provider: NetdiskCloudType; url: string }> = [];
  for (let round = 0; round < 3 && cappedInitial.length < 10; round++) {
    for (const provider of NETDISK_PRIORITY_ORDER) {
      const bucket = byProviderBuckets.get(provider);
      if (bucket && bucket[round] && cappedInitial.length < 10) {
        cappedInitial.push(bucket[round]);
      }
    }
  }
  const probedList: ProbedShareCandidate[] = await Promise.all(
    cappedInitial.map((item) => probeSingleCloudShare(item.provider, item.url, true))
  );

  const hasAnyPlayablePrimary = probedList.some(
    (p) => p.episodes.length > 0 || (p.provider === 'baidu' && p.baiduGatedByLogin)
  );

  // Only run rescue fallback when the primary item yielded ZERO playable netdisk lines!
  // Avoids blasting sibling portals/PanSou on every healthy detail page open.
  if (enableCrossRescue && !hasAnyPlayablePrimary && vodTitle.trim() && !signal?.aborted) {
    const panHits = await fetchPanSouSharesByCloud(vodTitle, signal);
    const probeRescuePool = async (
      candidates: Array<{ provider: NetdiskCloudType; url: string }>
    ): Promise<void> => {
      const unique: Array<{ provider: NetdiskCloudType; url: string }> = [];
      for (const item of candidates) {
        if (markSeen(item.provider, item.url)) {
          unique.push(item);
        }
      }
      if (unique.length === 0 || signal?.aborted) return;

      const WAVE_SIZE = 3;
      const slice = unique.slice(0, WAVE_SIZE);
      const results = await Promise.all(
        slice.map((item) => probeSingleCloudShare(item.provider, item.url, false))
      );
      probedList.push(...results);
    };

    const panCandidates = panHits
      .map((h) => ({ provider: h.provider, url: h.url }))
      .sort(
        (a, b) =>
          NETDISK_PRIORITY_ORDER.indexOf(a.provider) - NETDISK_PRIORITY_ORDER.indexOf(b.provider)
      );
    await probeRescuePool(panCandidates);

    const hasPlayableAfterPanSou = probedList.some(
      (p) => p.episodes.length > 0 || (p.provider === 'baidu' && p.baiduGatedByLogin)
    );
    if (!hasPlayableAfterPanSou && !signal?.aborted) {
      const siblingHits = await fetchSiblingPortalShares(vodTitle, primaryOriginHint, signal);
      const sibCandidates = siblingHits
        .filter((s): s is ExtractedShareLink & { provider: NetdiskCloudType } => s.provider !== 'magnet')
        .map((s) => ({ provider: s.provider, url: s.url }))
        .sort(
          (a, b) =>
            NETDISK_PRIORITY_ORDER.indexOf(a.provider) - NETDISK_PRIORITY_ORDER.indexOf(b.provider)
        );
      await probeRescuePool(sibCandidates);
    }
  }

  const resolvedCloudLines: VodPlayLine[] = [];

  for (const provider of NETDISK_PRIORITY_ORDER) {
    const alias = CLOUD_PROVIDER_META[provider].alias;
    const hostLabel = NETDISK_UPSTREAM_HOST[provider];

    const liveWithEpisodes = probedList
      .filter((p) => p.provider === provider && p.episodes.length > 0)
      .sort((a, b) => {
        if (b.episodes.length !== a.episodes.length) {
          return b.episodes.length - a.episodes.length;
        }
        if (a.fromPrimaryHtml !== b.fromPrimaryHtml) {
          return a.fromPrimaryHtml ? -1 : 1;
        }
        return 0;
      })
      .slice(0, 2);

    if (liveWithEpisodes.length > 0) {
      const multiSuffix = (idx: number) => (liveWithEpisodes.length > 1 ? ` ${idx + 1}` : '');
      liveWithEpisodes.forEach((cand, idx) => {
        if (provider === 'quark' || provider === 'uc') {
          const rawPrefix = `nd:${provider}:raw:`;
          const hlsPrefix = `nd:${provider}:hls:`;
          const filePrefix = `nd:${provider}:file:`;
          const directPrefix = `nd:${provider}:direct:`;
          const directHlsPrefix = `nd:${provider}:directhls:`;

          const rawEpisodes: VodEpisode[] = cand.episodes.map((ep) => ({
            ...ep,
            url: ep.url.startsWith(filePrefix)
              ? rawPrefix + ep.url.slice(filePrefix.length)
              : ep.url,
          }));
          const hlsEpisodes: VodEpisode[] = cand.episodes.map((ep) => ({
            ...ep,
            url: ep.url.startsWith(filePrefix)
              ? hlsPrefix + ep.url.slice(filePrefix.length)
              : ep.url.startsWith(directPrefix)
                ? directHlsPrefix + ep.url.slice(directPrefix.length)
                : ep.url,
          }));

          resolvedCloudLines.push({
            name: `${alias}原画${multiSuffix(idx)}`,
            siteKey: site.key,
            siteName: site.name,
            upstreamHost: hostLabel,
            streamFingerprint: `nd:${provider}:raw:${cand.shareUrl.toLowerCase()}`,
            cloudProvider: provider,
            shareUrl: cand.shareUrl,
            episodes: rawEpisodes,
          });
          resolvedCloudLines.push({
            name: `${alias}普画${multiSuffix(idx)}`,
            siteKey: site.key,
            siteName: site.name,
            upstreamHost: hostLabel,
            streamFingerprint: `nd:${provider}:hls:${cand.shareUrl.toLowerCase()}`,
            cloudProvider: provider,
            shareUrl: cand.shareUrl,
            episodes: hlsEpisodes,
          });
        } else {
          const lineName = `${alias}${multiSuffix(idx)}`;
          resolvedCloudLines.push({
            name: lineName,
            siteKey: site.key,
            siteName: site.name,
            upstreamHost: hostLabel,
            streamFingerprint: `nd:${provider}:${cand.shareUrl.toLowerCase()}`,
            cloudProvider: provider,
            shareUrl: cand.shareUrl,
            episodes: cand.episodes,
          });
        }
      });
      continue;
    }

    const gatedCandidates = probedList
      .filter((p) => p.provider === provider && p.baiduGatedByLogin)
      .slice(0, 1);
    if (gatedCandidates.length > 0 && !hasCloudCredential(provider)) {
      const gated = gatedCandidates[0];
      resolvedCloudLines.push({
        name: alias,
        siteKey: site.key,
        siteName: site.name,
        upstreamHost: hostLabel,
        streamFingerprint: `nd:${provider}:auth:${gated.shareUrl.toLowerCase()}`,
        cloudProvider: provider,
        shareUrl: gated.shareUrl,
        episodes: [
          {
            name: '点击播放',
            subLabel: '需登录',
            url: `nd:${provider}:share:${encodeURIComponent(gated.shareUrl)}`,
            netdiskType: provider,
            requiresAuth: true,
          },
        ],
      });
    }
  }

  const magnetLines: VodPlayLine[] = magnets.slice(0, 2).map((mag, idx) => ({
    name: idx > 0 ? `磁力 ${idx + 1}` : '磁力',
    siteKey: site.key,
    siteName: site.name,
    upstreamHost: 'BT磁力',
    streamFingerprint: mag.url.toLowerCase(),
    episodes: [{ name: '原盘', subLabel: '磁力', url: mag.url, is4K: true, isMagnet: true }],
  }));

  return [...resolvedCloudLines, ...magnetLines];
}

function scoreAggregateResourceRank(item: AggregatePanResourceItem, keyword: string): number {
  let score = scoreVodRelevance({ vod_name: item.title }, keyword);
  if (/4k|2160[pP]|uhd/i.test(item.title)) score += 12;
  if (/杜比|dovi|dolby|hdr\d*\+?|臻彩/i.test(item.title)) score += 6;
  if (/高码|蓝光|原盘|remux|60帧|60fps/i.test(item.title)) score += 4;
  if (/全\s*\d+\s*集|全集|完结|全[一二三四两\d]+季/i.test(item.title)) score += 3;
  return score;
}

export function groupHitsIntoAggregatePanDrives(
  hits: RawPanSouShareHit[],
  keyword: string
): AggregatePanDriveGroup[] {
  const byProvider = new Map<NetdiskCloudType, AggregatePanResourceItem[]>();
  const seenPerProvider = new Map<NetdiskCloudType, Set<string>>();

  for (const hit of hits) {
    const cleanUrl = hit.url.trim();
    if (!cleanUrl) continue;
    let seen = seenPerProvider.get(hit.provider);
    if (!seen) {
      seen = new Set();
      seenPerProvider.set(hit.provider, seen);
    }
    const dedupeKey = cleanUrl.split('#')[0];
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);

    const list = byProvider.get(hit.provider) || [];
    list.push({
      provider: hit.provider,
      title: cleanAggregateResourceTitle(hit.title),
      url: cleanUrl,
      datetime: hit.datetime || undefined,
      pic: hit.pic || undefined,
      passcode: hit.passcode || undefined,
      source: hit.source || undefined,
    });
    byProvider.set(hit.provider, list);
  }

  const groups: AggregatePanDriveGroup[] = [];
  for (const provider of NETDISK_PRIORITY_ORDER) {
    const items = byProvider.get(provider);
    if (!items || items.length === 0) continue;
    items.sort((a, b) => {
      const rankDiff = scoreAggregateResourceRank(b, keyword) - scoreAggregateResourceRank(a, keyword);
      if (rankDiff !== 0) return rankDiff;
      return String(b.datetime || '').localeCompare(String(a.datetime || ''));
    });
    const meta = CLOUD_PROVIDER_META[provider];
    groups.push({
      provider,
      brandName: meta.brandName,
      alias: meta.alias,
      items,
    });
  }
  return groups;
}

export async function fetchAggregatePanDriveGroups(
  keyword: string,
  signal?: AbortSignal
): Promise<AggregatePanDriveGroup[]> {
  const kw = keyword.trim();
  if (!kw) return [];
  const hits = await fetchPanSouSharesByCloud(kw, signal, { allowAllSeasons: true });
  return groupHitsIntoAggregatePanDrives(hits, kw);
}

function buildAggregatePanFolderSearchItems(
  hits: RawPanSouShareHit[],
  site: TvBoxSite,
  keyword: string
): VodItem[] {
  const groups = groupHitsIntoAggregatePanDrives(hits, keyword);
  if (groups.length === 0) return [];
  const totalCount = groups.reduce((acc, g) => acc + g.items.length, 0);
  const firstPic = groups.flatMap((g) => g.items).find((it) => it.pic)?.pic || '';
  const summaryNames = groups
    .slice(0, 3)
    .map((g) => `${g.alias}${g.items.length}`)
    .join(' · ');

  return [
    {
      vod_id: buildAggregatePanFolderId(keyword),
      vod_name: keyword.trim(),
      vod_pic: firstPic,
      vod_remarks: `${groups.length}个网盘 · ${totalCount}条资源${summaryNames ? ` (${summaryNames})` : ''}`,
      vod_tag: 'folder',
      siteKey: site.key,
      siteName: site.name,
      style: site.style,
    },
  ];
}

export async function netdiskHome(site: TvBoxSite): Promise<HomeCategoryPayload> {
  if (isAggregatePanSite(site)) {
    const douban = await doubanHome(site);
    return {
      categories: douban.categories,
      recommend: douban.recommend.map((item) => ({
        ...item,
        vod_id: buildAggregatePanFolderId(item.vod_name),
        vod_tag: 'folder',
        vod_remarks: item.vod_remarks ? `${item.vod_remarks} · 多盘` : '多盘聚合',
        siteKey: site.key,
        siteName: site.name,
      })),
    };
  }

  const portal = await fetchPortalHtmlWithRacing(site, '/');
  if (portal) {
    const parsedCats = parseNavCategoriesFromHtml(portal.html);
    const categories =
      parsedCats.length >= 2
        ? parsedCats
        : [
            { type_id: '1', type_name: '电影' },
            { type_id: '2', type_name: '剧集' },
            { type_id: '3', type_name: '动漫' },
            { type_id: '4', type_name: '综艺' },
            { type_id: '6', type_name: '短剧' },
          ];
    const cards = parseWoggCardsFromHtml(portal.html, portal.origin, site, 'list');
    if (cards.length > 0) {
      return {
        categories,
        recommend: cards,
      };
    }
  }

  return cspVodHome(site);
}

export async function netdiskCategory(
  site: TvBoxSite,
  tid: string,
  pg = 1
): Promise<CategoryPagePayload> {
  if (isAggregatePanSite(site)) {
    const page = await doubanCategory(site, tid, pg);
    return {
      ...page,
      list: page.list.map((item) => ({
        ...item,
        vod_id: buildAggregatePanFolderId(item.vod_name),
        vod_tag: 'folder',
        vod_remarks: item.vod_remarks ? `${item.vod_remarks} · 多盘` : '多盘聚合',
        siteKey: site.key,
        siteName: site.name,
      })),
    };
  }

  if (tid.includes('@@')) {
    return cspVodCategory(site, tid, pg);
  }

  for (const tpl of [
    `/index.php/vod/show/id/${tid}/page/${pg}.html`,
    `/vodshow/${tid}--------${pg}---.html`,
  ]) {
    const portal = await fetchPortalHtmlWithRacing(site, tpl);
    if (portal) {
      const list = parseWoggCardsFromHtml(portal.html, portal.origin, site, 'list');
      if (list.length > 0) {
        return {
          list,
          page: pg,
          pageCount: list.length >= 12 ? pg + 1 : pg,
        };
      }
    }
  }

  return cspVodCategory(site, tid, pg);
}

function parseDetailMetaFromWoggDoc(doc: Document | null): {
  year?: string;
  area?: string;
  typeName?: string;
  director?: string;
  actor?: string;
  remarks?: string;
} {
  if (!doc) return {};
  const tagLinks = Array.from(doc.querySelectorAll('.module-info-tag-link'))
    .map((el) => cleanText(el.textContent))
    .filter(Boolean);

  let year: string | undefined;
  let area: string | undefined;
  let typeName: string | undefined;
  for (const t of tagLinks) {
    if (/^\d{4}$/.test(t) && !year) year = t;
    else if (/大陆|中国|美国|韩国|日本|香港|台湾|英国|法国|泰国/.test(t) && !area) area = t;
    else if (!typeName) typeName = t;
  }

  let director: string | undefined;
  let actor: string | undefined;
  let remarks: string | undefined;

  for (const row of Array.from(doc.querySelectorAll('.module-info-item, .video-info-items'))) {
    const label = cleanText(
      row.querySelector('.module-info-item-title, .video-info-itemtitle')?.textContent
    );
    const val = cleanText(
      row.querySelector('.module-info-item-content, .video-info-item')?.textContent
    );
    if (!label || !val) continue;
    if (/导演/.test(label)) director = cleanPortalPeopleList(val);
    else if (/主演|演员/.test(label)) actor = cleanPortalPeopleList(val);
    else if (/集数|备注|状态|更新/.test(label)) remarks = val;
  }

  return { year, area, typeName, director, actor, remarks };
}

export function cleanPortalPeopleList(raw: string): string {
  return (raw || '')
    .split(/[\/、,，]+/)
    .map((s) => s.trim())
    .filter(Boolean)
    .join(' / ');
}

export function cleanPortalSynopsis(raw: string): string {
  if (!raw) return '';
  const segments = raw
    .split(/\[(?:展开全部|收起部分|收起)\]/)
    .map((part) =>
      part
        .replace(
          /^[\p{Extended_Pictographic}\uFE0F\u200D\s]*(?:夸克和谐|请优先观看)[^。！？\n]*?(?:[\p{Extended_Pictographic}\uFE0F\u200D]+|[。！？\n])/gu,
          ''
        )
        .replace(/^[\p{Extended_Pictographic}\uFE0F\u200D\s]+/gu, '')
        .replace(/\s+/g, ' ')
        .trim()
    )
    .filter(Boolean);
  if (segments.length === 0) return '';
  segments.sort((a, b) => b.length - a.length);
  return segments[0];
}

export async function netdiskDetail(
  site: TvBoxSite,
  vodId: string,
  signal?: AbortSignal
): Promise<VodDetail | null> {
  if (vodId.startsWith('ndmulti::')) {
    const raw = JSON.parse(
      decodeURIComponent(vodId.slice('ndmulti::'.length))
    ) as MultiShareVodPayload;
    const shares: ExtractedShareLink[] = (raw.shares || []).map((s) => ({
      provider: s.provider,
      label: CLOUD_PROVIDER_META[s.provider].alias,
      url: s.url,
    }));
    const playLines = await buildMultiCloudPlayLines(
      shares,
      site,
      raw.title,
      true,
      undefined,
      signal
    );
    return {
      vod_id: vodId,
      vod_name: raw.title,
      vod_pic: raw.pic || '',
      siteKey: site.key,
      siteName: site.name,
      playLines,
    };
  }

  if (vodId.startsWith('ndshare::')) {
    const raw = JSON.parse(decodeURIComponent(vodId.slice('ndshare::'.length))) as {
      title: string;
      url: string;
      provider: NetdiskCloudType;
      pic?: string;
      strict?: boolean;
    };
    const playLines = await buildMultiCloudPlayLines(
      [{ provider: raw.provider, label: CLOUD_PROVIDER_META[raw.provider].alias, url: raw.url }],
      site,
      raw.title,
      !raw.strict,
      undefined,
      signal
    );
    return {
      vod_id: vodId,
      vod_name: raw.title,
      vod_pic: raw.pic || '',
      siteKey: site.key,
      siteName: site.name,
      playLines,
    };
  }

  if (vodId.startsWith('ndhtml::')) {
    const detailUrl = decodeURIComponent(vodId.slice('ndhtml::'.length));
    let origin = '';
    try {
      origin = new URL(detailUrl).origin;
    } catch {
      origin = '';
    }

    const res = await proxyFetch(detailUrl, {
      ua: BROWSER_HTML_UA,
      referer: origin || undefined,
      signal: createTimeoutSignal(signal, 6000),
    });
    if (res.ok) {
      const html = await res.text();
      const doc =
        typeof DOMParser !== 'undefined'
          ? new DOMParser().parseFromString(html, 'text/html')
          : null;
      const title =
        cleanText(doc?.querySelector('.module-info-heading h1, .page-title, h1')?.textContent) ||
        '影视详情';
      const picEl = doc?.querySelector('.module-info-poster img, .module-item-pic img, .lazyload');
      const rawPic =
        picEl?.getAttribute('data-src') ||
        picEl?.getAttribute('data-original') ||
        picEl?.getAttribute('src') ||
        '';
      const desc = cleanPortalSynopsis(
        cleanText(
          (
            doc?.querySelector('.module-info-introduction-content p') ||
            doc?.querySelector('.module-info-introduction-content') ||
            doc?.querySelector('.video-info-content') ||
            doc?.querySelector('.module-info-introduction')
          )?.textContent
        )
      );
      const parsedMeta = parseDetailMetaFromWoggDoc(doc);

      const shares = extractShareLinksFromDetailHtml(html);
      const playLines = await buildMultiCloudPlayLines(shares, site, title, true, origin, signal);

      return {
        vod_id: vodId,
        vod_name: title,
        vod_pic: origin ? resolveAssetAgainstOrigin(rawPic, origin) : rawPic,
        vod_year: parsedMeta.year,
        vod_area: parsedMeta.area,
        type_name: parsedMeta.typeName,
        vod_director: parsedMeta.director,
        vod_actor: parsedMeta.actor,
        vod_remarks: parsedMeta.remarks,
        vod_content: desc || undefined,
        siteKey: site.key,
        siteName: site.name,
        playLines,
      };
    }
  }

  const baseDetail = await cspVodDetail(site, vodId);
  if (!baseDetail) return null;

  const cloudLines = await buildMultiCloudPlayLines(
    [],
    site,
    baseDetail.vod_name,
    true,
    undefined,
    signal
  );
  return {
    ...baseDetail,
    playLines:
      cloudLines.length > 0 ? [...cloudLines, ...baseDetail.playLines] : baseDetail.playLines,
  };
}

export async function netdiskSearch(
  site: TvBoxSite,
  keyword: string,
  signal?: AbortSignal
): Promise<VodItem[]> {
  const kw = keyword.trim();
  if (!kw) return [];

  const isAggPan = isAggregatePanSite(site);
  const isPanSouOnly =
    isAggPan ||
    /pansou|s_zps|盘搜|易搜|四盘|yiso|kkss|uuss|觅盘|趣盘/i.test(
      `${site.key} ${site.name} ${site.api}`
    );

  if (isAggPan) {
    const hits = await fetchPanSouSharesByCloud(kw, signal, { allowAllSeasons: true });
    return buildAggregatePanFolderSearchItems(hits, site, kw);
  }

  const panSouPromise = fetchPanSouSharesByCloud(kw, signal, { allowAllSeasons: true }).then(
    (hits) => groupPanSouSharesIntoVodItems(hits, site, kw)
  );

  if (isPanSouOnly) {
    const panItems = await panSouPromise;
    if (panItems.length > 0) return panItems;
  }

  const encKw = encodeURIComponent(kw);
  const portalSearchPromise = (async (): Promise<VodItem[]> => {
    const cachedTpl = mirrorSearchPathCache.get(site.key);
    const templates = cachedTpl
      ? [cachedTpl, ...SEARCH_PATH_TEMPLATES.filter((t) => t !== cachedTpl)]
      : SEARCH_PATH_TEMPLATES;

    for (const tpl of templates) {
      if (signal?.aborted) return [];
      const relPath = tpl.replace(/\{kw\}/g, encKw).replace(/\{pg\}/g, '1');
      const portal = await fetchPortalHtmlWithRacing(site, relPath, signal);
      if (!portal) continue;

      const rawCards = parseWoggCardsFromHtml(portal.html, portal.origin, site, 'search');
      const relevantCards = filterAndRankVodItems(
        rawCards.map((item) => ({ item })),
        kw
      );
      if (relevantCards.length > 0) {
        mirrorSearchPathCache.set(site.key, tpl);
        return relevantCards;
      }
    }
    return [];
  })();

  const posterMetaPromise = cspVodSearch(site, kw, signal).catch(() => [] as VodItem[]);

  // Cap slow HTML portal racing at 3.8s so fast PanSou multi-cloud results return immediately
  const boundedPortalPromise = Promise.race([
    portalSearchPromise,
    new Promise<VodItem[]>((resolve) => setTimeout(() => resolve([]), 3800)),
  ]);
  const boundedMetaPromise = Promise.race([
    posterMetaPromise,
    new Promise<VodItem[]>((resolve) => setTimeout(() => resolve([]), 3800)),
  ]);

  const [portalHits, panSouHits, metaHits] = await Promise.all([
    boundedPortalPromise,
    panSouPromise,
    boundedMetaPromise,
  ]);

  const enrichWithPoster = (items: VodItem[]): VodItem[] => {
    if (metaHits.length === 0) return items;
    return items.map((item) => {
      if (item.vod_pic) return item;
      const bestMeta = metaHits.find(
        (m) => m.vod_pic && scoreVodRelevance({ vod_name: m.vod_name }, item.vod_name) >= 75
      );
      if (!bestMeta) return item;
      if (item.vod_id.startsWith('ndmulti::')) {
        try {
          const parsed = JSON.parse(
            decodeURIComponent(item.vod_id.slice('ndmulti::'.length))
          ) as MultiShareVodPayload;
          parsed.pic = bestMeta.vod_pic;
          return {
            ...item,
            vod_pic: bestMeta.vod_pic,
            vod_id: `ndmulti::${encodeURIComponent(JSON.stringify(parsed))}`,
          };
        } catch {
          return { ...item, vod_pic: bestMeta.vod_pic };
        }
      }
      return { ...item, vod_pic: bestMeta.vod_pic };
    });
  };

  const combined = enrichWithPoster([...portalHits, ...panSouHits]);
  if (combined.length > 0) {
    const seenNames = new Set<string>();
    const deduped = combined.filter((item) => {
      const norm = normalizeForSearchMatch(item.vod_name) || item.vod_id;
      if (seenNames.has(norm)) return false;
      seenNames.add(norm);
      return true;
    });
    return filterAndRankVodItems(
      deduped.map((item) => ({ item })),
      kw
    );
  }

  return metaHits;
}
