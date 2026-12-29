import { proxyFetch } from '../transport/proxyClient';
import { normalizeMediaTitle } from '../utils/mediaTitle';

export type DanmakuMode = 1 | 4 | 5; // 1 = scroll, 4 = bottom, 5 = top

export interface DanmakuComment {
  timeMs: number;
  text: string;
  color: string; // CSS hex like "#FFFFFF"
  mode: DanmakuMode;
}

export interface DanmakuQuery {
  title: string;
  episodeName?: string;
  episodeIndex?: number;
  totalRealEpisodes?: number;
  year?: string;
  durationSec?: number;
}

export interface ParsedTitleInfo {
  baseNorm: string;
  season: number | null;
  rawNorm: string;
}

export interface ParsedEpisodeInfo {
  episodeNumber: number | null;
  seasonHint: number | null;
  varietyDate: string | null;
  varietyPart: string | null;
  isMovie: boolean;
}

export interface DanmakuPlatformMatch {
  platform: 'qq' | 'iqiyi' | 'mgtv' | 'bili';
  title: string;
  episodeLabel: string;
  episodeId: string;
  clipId?: string;
  durationSec: number;
  confidence: number;
  segmentDurationMs: number;
  qqSegments?: Record<number, string>;
  mgtvCdnHost?: string;
  mgtvCdnVersion?: string;
}

const DEFAULT_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

const HTML_TAG_RE = /<[^>]+>/g;
const SEASON_CN_RE = /第\s*([一二三四五六七八九十两\d]{1,3})\s*[季部辑]/;
const SEASON_EN_RE = /(?:season|s)\s*0?(\d{1,2})(?![0-9e])/i;
const S_E_RE = /s0?(\d{1,2})\s*[.\-_ ]?\s*e0?(\d{1,4})/i;
const TRAILING_SEASON_NUM_RE = /^([\u4e00-\u9fa5]{2,})\s*([2-9])$/;
const NON_MAIN_TITLE_WORDS = [
  '解说', '速看', '精编', '幕后', '花絮', '反应', '二创', '预告',
  '彩蛋', '抢先', '纯享', '番外', '陪看', '合集', '剪辑', '片花', '特辑', '先导',
];
const NON_MAIN_EP_RE =
  /(?:预告|先导|花絮|彩蛋|抢先|抢鲜|片花|特辑|幕后|采访|专访|直播|陪看|纯享|加更花絮|看点|\bPV\b|\bMV\b|\bOST\b|trailer)/i;
const VARIETY_DATE_RE = /(20\d{2})[-./]?(0[1-9]|1[0-2])[-./]?(0[1-9]|[12]\d|3[01])/;
const EP_CN_RE = /第\s*0*(\d{1,4})\s*[集期话回篇]/;
const EP_EN_RE = /(?:^|[^a-z0-9])(?:ep?|episode)\s*0*(\d{1,4})(?:[^a-z0-9]|$)/i;
const STRIP_TECH_NOISE_RE =
  /\[[^\]]*]|\b(?:2160p|1080p|720p|480p|4k|8k|60fps|120fps|h\.?265|h\.?264|x265|x264|hdr10\+?|hdr|10bit|8bit|aac|dts|ac3|ddp5\.1|web-dl|bluray|remux)\b|\d+(?:\.\d+)?\s*(?:gb|mb|g|m)\b/gi;
const MOVIE_EP_HINT_RE =
  /(?:正片|完整版|未删减|导演剪辑|HD|BD|蓝光|超清|高清|4K|1080|中字|国语|粤语|英语|双语|TC|TS)/i;
const VARIETY_PART_RE = /(沉浸版[上中下]?|加更|纯享|[上中下])/;

export function stripHtml(raw: string): string {
  if (!raw) return '';
  return raw
    .replace(HTML_TAG_RE, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .trim();
}

export function decodeXmlEntities(raw: string): string {
  if (!raw || !raw.includes('&')) return raw;
  return raw
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&#x27;/g, "'");
}

export function chineseNumberToInt(raw: string): number | null {
  const clean = raw.trim();
  if (/^\d+$/.test(clean)) return Number(clean);
  const digits: Record<string, number> = {
    零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9,
  };
  if (clean === '十') return 10;
  if (clean.length === 1) return digits[clean] ?? null;
  if (clean.startsWith('十') && clean.length === 2) {
    const ones = digits[clean[1]];
    return ones !== undefined ? 10 + ones : null;
  }
  if (clean.endsWith('十') && clean.length === 2) {
    const tens = digits[clean[0]];
    return tens !== undefined ? tens * 10 : null;
  }
  if (clean.length === 3 && clean[1] === '十') {
    const tens = digits[clean[0]];
    const ones = digits[clean[2]];
    return tens !== undefined && ones !== undefined ? tens * 10 + ones : null;
  }
  return null;
}

function intToChineseSeason(n: number): string {
  const map = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九', '十'];
  return map[n] || String(n);
}

export function cleanSearchKeyword(rawTitle: string, seasonHint?: number | null): string {
  let s = stripHtml(rawTitle).trim();
  if (!s) return '';
  s = s.replace(/\[[^\]]*]|\([^\)]*\)|【[^】]*】|（[^）]*）/g, (m) => {
    const inner = m.slice(1, -1).trim();
    if (SEASON_CN_RE.test(inner) || SEASON_EN_RE.test(inner)) return ` ${inner} `;
    return ' ';
  });
  s = s.replace(
    /\b(?:4k|8k|2160p|1080p|720p|480p|uhd|hdr10\+?|hdr|dovi|dolby|remux|bluray|blu-ray|web-dl|webrip|h\.?265|h\.?264|hevc|x265|x264|60fps|hd|bd)\b|臻彩视界|臻彩|杜比视界|杜比全景声|杜比|蓝光原盘|蓝光|原盘|未删减版|未删减|无删减|完整版|超清|高清|HD中字|BD中字|中文字幕|双语字幕|中字|国语|粤语|双语|纯享版|抢先版/gi,
    ' '
  );
  s = s.replace(/\s+/g, ' ').trim();
  if (!s) s = stripHtml(rawTitle).trim();
  if (seasonHint && seasonHint >= 2 && !SEASON_CN_RE.test(s) && !SEASON_EN_RE.test(s)) {
    s = `${s} 第${intToChineseSeason(seasonHint)}季`;
  }
  return s;
}

export function parseTitleAndSeason(rawTitle: string, seasonHint?: number | null): ParsedTitleInfo {
  const cleaned = stripHtml(rawTitle);
  const rawNorm = normalizeMediaTitle(cleaned);
  if (!rawNorm) return { baseNorm: '', season: seasonHint ?? null, rawNorm: '' };

  let detectedSeason: number | null = null;
  let baseCandidate = cleaned;

  const cnMatch = baseCandidate.match(SEASON_CN_RE);
  if (cnMatch?.[1]) {
    const n = chineseNumberToInt(cnMatch[1]);
    if (n && n >= 1 && n <= 30) {
      detectedSeason = n;
      baseCandidate = baseCandidate.replace(SEASON_CN_RE, ' ');
    }
  }
  if (detectedSeason === null) {
    const enMatch = baseCandidate.match(SEASON_EN_RE);
    if (enMatch?.[1]) {
      const n = Number(enMatch[1]);
      if (n >= 1 && n <= 30) {
        detectedSeason = n;
        baseCandidate = baseCandidate.replace(SEASON_EN_RE, ' ');
      }
    }
  }

  let baseNorm = normalizeMediaTitle(baseCandidate);
  if (detectedSeason === null) {
    const trail = baseNorm.match(TRAILING_SEASON_NUM_RE);
    if (trail) {
      detectedSeason = Number(trail[2]);
      baseNorm = trail[1];
    }
  }

  return {
    baseNorm: baseNorm || rawNorm,
    season: detectedSeason ?? seasonHint ?? null,
    rawNorm,
  };
}

export function isBonusOrTrailer(rawTitle: string): boolean {
  const clean = stripHtml(rawTitle).trim();
  if (!clean) return false;
  return NON_MAIN_EP_RE.test(clean);
}

export function parseEpisodeQuery(
  episodeName = '',
  episodeIndex = 0,
  totalRealEpisodes = 0
): ParsedEpisodeInfo {
  const clean = stripHtml(episodeName).trim();
  let seasonHint: number | null = null;
  let epNum: number | null = null;

  const se = clean.match(S_E_RE);
  if (se) {
    seasonHint = Number(se[1]);
    epNum = Number(se[2]);
  }

  const dateMatch = clean.match(VARIETY_DATE_RE);
  const varietyDate = dateMatch ? `${dateMatch[1]}${dateMatch[2]}${dateMatch[3]}` : null;
  let varietyPart: string | null = null;
  if (varietyDate && dateMatch && dateMatch.index !== undefined) {
    const tail = clean.slice(dateMatch.index + dateMatch[0].length);
    const pm = tail.match(VARIETY_PART_RE);
    if (pm?.[1]) varietyPart = pm[1];
  }

  if (epNum === null && !varietyDate) {
    const m = clean.match(EP_CN_RE);
    if (m?.[1]) epNum = Number(m[1]);
  }
  if (epNum === null && !varietyDate) {
    const m = clean.match(EP_EN_RE);
    if (m?.[1]) epNum = Number(m[1]);
  }
  if (epNum === null && !varietyDate) {
    const stripped = clean.replace(STRIP_TECH_NOISE_RE, ' ').trim();
    if (/^0*\d{1,4}$/.test(stripped)) {
      const n = Number(stripped);
      if (n >= 1 && n <= 2000 && !(n >= 1900 && n <= 2099)) {
        epNum = n;
      }
    } else if (!MOVIE_EP_HINT_RE.test(stripped)) {
      const nums = Array.from(stripped.matchAll(/(?:^|[^0-9])0*(\d{1,4})(?=$|[^0-9])/g))
        .map((m) => Number(m[1]))
        .filter((n) => n >= 1 && n <= 2000 && !(n >= 1900 && n <= 2099));
      if (nums.length === 1) {
        epNum = nums[0];
      }
    }
  }

  const isMovie =
    epNum === null &&
    varietyDate === null &&
    (totalRealEpisodes <= 1 || MOVIE_EP_HINT_RE.test(clean));

  if (epNum === null && varietyDate === null && !isMovie && totalRealEpisodes > 1 && !isBonusOrTrailer(clean)) {
    epNum = episodeIndex + 1;
  }

  return {
    episodeNumber: epNum,
    seasonHint,
    varietyDate,
    varietyPart,
    isMovie,
  };
}

export function scoreTitleCandidate(
  query: ParsedTitleInfo,
  candRawTitle: string,
  queryYear = '',
  candYear = ''
): number {
  if (!query.baseNorm) return 0;
  const cleanCand = stripHtml(candRawTitle);
  if (!cleanCand) return 0;

  for (const word of NON_MAIN_TITLE_WORDS) {
    if (cleanCand.includes(word) && !query.rawNorm.includes(word)) {
      return 0;
    }
  }

  const cand = parseTitleAndSeason(cleanCand);
  if (!cand.baseNorm) return 0;

  const qSeason = query.season;
  const cSeason = cand.season;
  if (qSeason !== null) {
    if (qSeason === 1) {
      if (cSeason !== null && cSeason !== 1) return 0;
    } else if (cSeason !== qSeason) {
      return 0;
    }
  } else if (cSeason !== null && cSeason >= 2) {
    return 0;
  }

  let score = 0;
  if (cand.rawNorm === query.rawNorm) {
    score = 100;
  } else if (cand.baseNorm === query.baseNorm) {
    score = qSeason === cSeason ? 98 : 95;
  } else if (cand.baseNorm.startsWith(query.baseNorm) || query.baseNorm.startsWith(cand.baseNorm)) {
    const minLen = Math.min(cand.baseNorm.length, query.baseNorm.length);
    const maxLen = Math.max(cand.baseNorm.length, query.baseNorm.length);
    if (minLen >= 3 && minLen / maxLen >= 0.72) {
      score = 80;
    }
  }
  if (score === 0) return 0;

  const qy = Number(String(queryYear || '').trim().slice(0, 4));
  const cy = Number(String(candYear || '').trim().slice(0, 4));
  if (qy >= 1920 && qy <= 2099 && cy >= 1920 && cy <= 2099) {
    const diff = Math.abs(qy - cy);
    if (diff === 0) score += 6;
    else if (diff === 1) score += 2;
    else if (diff >= 4) score -= 18;
  }
  return Math.max(0, score);
}

export function isDurationCompatible(actualDurationSec: number, candDurationSec: number): boolean {
  if (actualDurationSec < 300 || candDurationSec < 120) return true;
  const tolerance = Math.max(420, Math.round(actualDurationSec * 0.35));
  return Math.abs(actualDurationSec - candDurationSec) <= tolerance;
}

export function parseDurationTextToSec(raw: unknown): number {
  const clean = String(raw || '').trim();
  if (!clean) return 0;
  if (/^\d+$/.test(clean)) return Number(clean);
  const parts = clean.split(':').map((p) => Number(p.trim()));
  if (parts.some((n) => !Number.isFinite(n))) return 0;
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  return 0;
}

function normalizeHexColor(raw: unknown): string {
  const clean = String(raw || '')
    .trim()
    .replace(/^#|^0x/i, '');
  if (/^[0-9a-fA-F]{6}$/.test(clean)) {
    return `#${clean.toUpperCase()}`;
  }
  return '#FFFFFF';
}

function decimalToHexColor(raw: unknown): string {
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return '#FFFFFF';
  return `#${(Math.floor(n) & 0xffffff).toString(16).padStart(6, '0').toUpperCase()}`;
}

export function throttleDanmakuDensity(
  raw: DanmakuComment[],
  bucketMs = 2000,
  maxPerBucket = 6
): DanmakuComment[] {
  if (raw.length === 0) return [];
  const sorted = [...raw].sort((a, b) => a.timeMs - b.timeMs);
  const out: DanmakuComment[] = [];
  const lastSeen = new Map<string, number>();
  let curBucket = -1;
  let countInBucket = 0;

  for (const item of sorted) {
    const prev = lastSeen.get(item.text);
    if (prev !== undefined && item.timeMs - prev < 12_000) continue;
    const bucket = Math.floor(item.timeMs / bucketMs);
    if (bucket !== curBucket) {
      curBucket = bucket;
      countInBucket = 0;
    }
    if (countInBucket >= maxPerBucket) continue;
    lastSeen.set(item.text, item.timeMs);
    let staggerMs = 0;
    if (item.mode === 1 && countInBucket > 0) {
      let hash = 0;
      for (let i = 0; i < item.text.length; i++) {
        hash = (hash * 31 + item.text.charCodeAt(i)) | 0;
      }
      staggerMs = ((countInBucket * 290) + (Math.abs(hash) % 420)) % (bucketMs - 150);
    }
    countInBucket += 1;
    out.push(staggerMs > 0 ? { ...item, timeMs: item.timeMs + staggerMs } : item);
    if (out.length >= 2400) break;
  }
  out.sort((a, b) => a.timeMs - b.timeMs);
  return out;
}

export function parseBilibiliXml(xml: string): DanmakuComment[] {
  if (!xml) return [];
  const out: DanmakuComment[] = [];
  const re = /<d\s+p="([^"]+)"[^>]*>([^<]*)<\/d>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml)) !== null) {
    const attrs = m[1].split(',');
    if (attrs.length < 4) continue;
    const timeSec = Number(attrs[0]);
    if (!Number.isFinite(timeSec) || timeSec < 0) continue;
    const rawMode = Number(attrs[1]);
    let mode: DanmakuMode;
    if (rawMode === 4) mode = 4;
    else if (rawMode === 5) mode = 5;
    else if (rawMode === 1 || rawMode === 2 || rawMode === 3 || rawMode === 6) mode = 1;
    else continue;
    const text = decodeXmlEntities(m[2]).replace(/\s+/g, ' ').trim();
    if (!text || text.length > 60) continue;
    out.push({
      timeMs: Math.max(0, Math.round(timeSec * 1000)),
      text,
      color: decimalToHexColor(attrs[3]),
      mode,
    });
  }
  return throttleDanmakuDensity(out);
}

export function parseIqiyiXml(xml: string): DanmakuComment[] {
  if (!xml) return [];
  const out: DanmakuComment[] = [];
  const blockRe = /<bulletInfo>([\s\S]*?)<\/bulletInfo>/g;
  let m: RegExpExecArray | null;
  while ((m = blockRe.exec(xml)) !== null) {
    const block = m[1];
    const contentM = block.match(/<content>([\s\S]*?)<\/content>/);
    const timeM = block.match(/<showTime>(\d+(?:\.\d+)?)<\/showTime>/);
    if (!contentM || !timeM) continue;
    const text = decodeXmlEntities(contentM[1]).replace(/\s+/g, ' ').trim();
    if (!text || text.length > 60) continue;
    const sec = Number(timeM[1]);
    if (!Number.isFinite(sec) || sec < 0) continue;
    const colorM = block.match(/<color>([0-9a-fA-F]{6})<\/color>/);
    const posM = block.match(/<position>(\d+)<\/position>/);
    const pos = posM ? Number(posM[1]) : 0;
    const mode: DanmakuMode = pos === 1 ? 5 : pos === 2 ? 4 : 1;
    out.push({
      timeMs: Math.max(0, Math.round(sec * 1000)),
      text,
      color: normalizeHexColor(colorM?.[1]),
      mode,
    });
  }
  return throttleDanmakuDensity(out);
}

export function parseTencentSegmentJson(raw: unknown): DanmakuComment[] {
  const root = typeof raw === 'string' ? safeJsonParse(raw) : raw;
  const list = (root as { barrage_list?: unknown[] } | null)?.barrage_list;
  if (!Array.isArray(list)) return [];
  const out: DanmakuComment[] = [];
  for (const el of list) {
    const obj = el as Record<string, unknown>;
    const text = String(obj?.content || '').replace(/\s+/g, ' ').trim();
    if (!text || text.length > 60) continue;
    const timeMs = Number(obj?.time_offset);
    if (!Number.isFinite(timeMs) || timeMs < 0) continue;
    let color = '#FFFFFF';
    let mode: DanmakuMode = 1;
    const styleRaw = obj?.content_style;
    if (typeof styleRaw === 'string' && styleRaw.startsWith('{')) {
      const styleObj = safeJsonParse(styleRaw) as { color?: string; position?: number } | null;
      if (styleObj?.color) color = normalizeHexColor(styleObj.color);
      if (styleObj?.position === 2) mode = 5;
    }
    out.push({ timeMs: Math.round(timeMs), text, color, mode });
  }
  return throttleDanmakuDensity(out);
}

export function parseMangoSegmentJson(raw: unknown): DanmakuComment[] {
  const root = typeof raw === 'string' ? safeJsonParse(raw) : raw;
  const items = (root as { data?: { items?: unknown[] } } | null)?.data?.items;
  if (!Array.isArray(items)) return [];
  const out: DanmakuComment[] = [];
  for (const el of items) {
    const obj = el as Record<string, unknown>;
    const text = String(obj?.content || '').replace(/\s+/g, ' ').trim();
    if (!text || text.length > 60) continue;
    const timeMs = Number(obj?.time);
    if (!Number.isFinite(timeMs) || timeMs < 0) continue;
    const v2 = obj?.v2_color as { color_left?: string; color?: string } | undefined;
    const color = normalizeHexColor(v2?.color_left || v2?.color);
    const rawType = Number(obj?.type || 0);
    const mode: DanmakuMode = rawType === 1 ? 5 : rawType === 2 ? 4 : 1;
    out.push({ timeMs: Math.round(timeMs), text, color, mode });
  }
  return throttleDanmakuDensity(out);
}

function safeJsonParse(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function decompressWithStream(
  bytes: Uint8Array,
  format: 'deflate' | 'deflate-raw' | 'gzip'
): Promise<string | null> {
  if (typeof DecompressionStream === 'undefined') return null;
  try {
    const ds = new DecompressionStream(format);
    const writer = ds.writable.getWriter();
    await writer.write(bytes as unknown as BufferSource);
    await writer.close();
    const reader = ds.readable.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (value) {
        chunks.push(value);
        total += value.byteLength;
      }
      if (done) break;
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.byteLength;
    }
    return new TextDecoder('utf-8').decode(merged);
  } catch {
    return null;
  }
}

export async function inflateBytesToText(
  bytes: Uint8Array,
  preferRawDeflate = false
): Promise<string> {
  if (bytes.byteLength === 0) return '';
  if (bytes[0] === 0x3c) {
    return new TextDecoder('utf-8').decode(bytes);
  }
  if (bytes.byteLength >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const gz = await decompressWithStream(bytes, 'gzip');
    if (gz) return gz;
  }
  const first: 'deflate-raw' | 'deflate' = preferRawDeflate ? 'deflate-raw' : 'deflate';
  const second: 'deflate-raw' | 'deflate' = preferRawDeflate ? 'deflate' : 'deflate-raw';
  return (
    (await decompressWithStream(bytes, first)) ||
    (await decompressWithStream(bytes, second)) ||
    new TextDecoder('utf-8').decode(bytes)
  );
}

// --- Network Fetchers (via proxyFetch -> local Rust proxy on Desktop / Pages Function on Web) ---

const DEVICE_ID = `auv${Math.random().toString(16).slice(2, 14)}${Date.now().toString(16)}`;

async function fetchJsonViaProxy(
  url: string,
  opts: {
    method?: 'GET' | 'POST';
    body?: unknown;
    origin?: string;
    referer?: string;
    cookie?: string;
    ua?: string;
    cacheTtl?: number;
    signal?: AbortSignal;
  } = {}
): Promise<unknown> {
  const controller = new AbortController();
  const timeoutId = globalThis.setTimeout(() => controller.abort(), 6500);
  const onOuterAbort = () => controller.abort();
  opts.signal?.addEventListener('abort', onOuterAbort, { once: true });
  try {
    const res = await proxyFetch(url, {
      method: opts.method || 'GET',
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      contentType: opts.body !== undefined ? 'application/json' : undefined,
      origin: opts.origin,
      referer: opts.referer,
      cookie: opts.cookie,
      ua: opts.ua || DEFAULT_UA,
      cacheTtl: opts.method === 'POST' ? undefined : opts.cacheTtl ?? 300,
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const text = await res.text();
    return safeJsonParse(text);
  } catch {
    return null;
  } finally {
    globalThis.clearTimeout(timeoutId);
    opts.signal?.removeEventListener('abort', onOuterAbort);
  }
}

async function fetchBytesViaProxy(
  url: string,
  opts: { referer?: string; cookie?: string; ua?: string; cacheTtl?: number; signal?: AbortSignal } = {}
): Promise<Uint8Array | null> {
  const controller = new AbortController();
  const timeoutId = globalThis.setTimeout(() => controller.abort(), 6500);
  const onOuterAbort = () => controller.abort();
  opts.signal?.addEventListener('abort', onOuterAbort, { once: true });
  try {
    const res = await proxyFetch(url, {
      referer: opts.referer,
      cookie: opts.cookie,
      ua: opts.ua || DEFAULT_UA,
      cacheTtl: opts.cacheTtl ?? 600,
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const ab = await res.arrayBuffer();
    return new Uint8Array(ab);
  } catch {
    return null;
  } finally {
    globalThis.clearTimeout(timeoutId);
    opts.signal?.removeEventListener('abort', onOuterAbort);
  }
}

interface QqEpItem {
  vid: string;
  title: string;
  durationSec: number;
  isTrailer: boolean;
}
interface QqTabItem {
  text: string;
  pageContext: string;
}

async function fetchTencentEpisodePage(
  cid: string,
  pageContext: string,
  signal?: AbortSignal
): Promise<{ episodes: QqEpItem[]; tabs: QqTabItem[] } | null> {
  const root = (await fetchJsonViaProxy(
    'https://pbaccess.video.qq.com/trpc.universal_backend_service.page_server_rpc.PageServer/GetPageData?video_appid=3000010&vplatform=2&vversion_name=8.2.96',
    {
      method: 'POST',
      origin: 'https://v.qq.com',
      referer: 'https://v.qq.com/',
      signal,
      body: {
        page_params: {
          req_from: 'web_vsite',
          page_id: 'vsite_episode_list',
          page_type: 'detail_operation',
          id_type: '1',
          page_size: '100',
          cid,
          vid: '',
          lid: '',
          page_num: '',
          page_context: pageContext,
          detail_page_type: '1',
        },
        has_cache: 1,
      },
    }
  )) as { data?: { module_list_datas?: Array<{ module_datas?: Array<Record<string, unknown>> }> } } | null;

  const mods = root?.data?.module_list_datas;
  if (!Array.isArray(mods)) return null;

  const episodes: QqEpItem[] = [];
  const tabs: QqTabItem[] = [];
  for (const mod of mods) {
    const mds = mod?.module_datas;
    if (!Array.isArray(mds)) continue;
    for (const md of mds) {
      const mp = md?.module_params as { tabs?: string } | undefined;
      if (typeof mp?.tabs === 'string' && mp.tabs.startsWith('[')) {
        const parsedTabs = safeJsonParse(mp.tabs);
        if (Array.isArray(parsedTabs)) {
          for (const t of parsedTabs as Array<{ text?: string; page_context?: string }>) {
            if (t?.page_context) tabs.push({ text: String(t.text || ''), pageContext: t.page_context });
          }
        }
      }
      const itemDatas = (md?.item_data_lists as { item_datas?: Array<{ item_params?: Record<string, string> }> } | undefined)
        ?.item_datas;
      if (!Array.isArray(itemDatas)) continue;
      for (const it of itemDatas) {
        const p = it?.item_params;
        const vid = String(p?.vid || '').trim();
        if (!vid) continue;
        const title = String(p?.c_title_output || p?.title || '').trim();
        const isTrailer = p?.is_trailer === '1' || isBonusOrTrailer(title);
        episodes.push({
          vid,
          title,
          durationSec: parseDurationTextToSec(p?.duration),
          isTrailer,
        });
      }
    }
  }
  return { episodes, tabs };
}

function findTencentEpisode(
  episodes: QqEpItem[],
  epInfo: ParsedEpisodeInfo,
  isMovieType: boolean
): QqEpItem | null {
  const main = episodes.filter((e) => !e.isTrailer);
  if (main.length === 0) return null;
  if (epInfo.varietyDate) {
    const hits = main.filter((e) => e.title.replace(/[-.]/g, '').includes(epInfo.varietyDate!));
    if (hits.length === 0) return null;
    if (epInfo.varietyPart) {
      return hits.find((e) => e.title.includes(epInfo.varietyPart!)) || hits[0];
    }
    return hits[0];
  }
  if (epInfo.episodeNumber !== null) {
    return (
      main.find((e) => {
        const t = e.title.trim();
        return (
          (/^\d+$/.test(t) && Number(t) === epInfo.episodeNumber) ||
          parseEpisodeQuery(t, 0, main.length).episodeNumber === epInfo.episodeNumber
        );
      }) || null
    );
  }
  if (epInfo.isMovie && (isMovieType || main.length <= 2)) {
    return main.reduce((best, cur) => (cur.durationSec > best.durationSec ? cur : best), main[0]);
  }
  return null;
}

async function matchTencent(
  searchKeyword: string,
  query: DanmakuQuery,
  titleInfo: ParsedTitleInfo,
  epInfo: ParsedEpisodeInfo,
  signal?: AbortSignal
): Promise<DanmakuPlatformMatch | null> {
  const root = (await fetchJsonViaProxy(
    'https://pbaccess.video.qq.com/trpc.videosearch.mobile_search.MultiTerminalSearch/MbSearch?vplatform=2',
    {
      method: 'POST',
      origin: 'https://v.qq.com',
      referer: 'https://v.qq.com/',
      signal,
      body: {
        version: '24072901',
        clientType: 1,
        filterValue: '',
        uuid: DEVICE_ID,
        retry: 0,
        query: searchKeyword,
        pagenum: 0,
        pagesize: 8,
        queryFrom: 0,
        searchDatakey: '',
      },
    }
  )) as {
    data?: {
      normalList?: {
        itemList?: Array<{
          doc?: { id?: string };
          videoInfo?: { title?: string; year?: string; typeName?: string };
        }>;
      };
    };
  } | null;

  const list = root?.data?.normalList?.itemList;
  if (!Array.isArray(list)) return null;

  let best: { cid: string; title: string; score: number; isMovie: boolean } | null = null;
  for (const item of list) {
    const cid = String(item?.doc?.id || '').trim();
    if (cid.length < 10 || !/^[a-zA-Z0-9]+$/.test(cid)) continue;
    const vi = item?.videoInfo;
    if (!vi?.title) continue;
    const score = scoreTitleCandidate(titleInfo, vi.title, query.year || '', String(vi.year || ''));
    if (score >= 75 && (!best || score > best.score)) {
      best = {
        cid,
        title: stripHtml(vi.title),
        score,
        isMovie: String(vi.typeName || '').includes('电影'),
      };
    }
  }
  if (!best) return null;

  const page1 = await fetchTencentEpisodePage(best.cid, '', signal);
  if (!page1) return null;
  let ep = findTencentEpisode(page1.episodes, epInfo, best.isMovie);

  if (!ep && page1.tabs.length > 0) {
    let targetTab: QqTabItem | undefined;
    if (epInfo.episodeNumber !== null) {
      targetTab = page1.tabs.find((tab) => {
        const m = tab.text.match(/(\d+)\s*[-~至]\s*(\d+)/);
        if (!m) return false;
        return epInfo.episodeNumber! >= Number(m[1]) && epInfo.episodeNumber! <= Number(m[2]);
      });
    } else if (epInfo.varietyDate) {
      const ymDash = `${epInfo.varietyDate.slice(0, 4)}-${epInfo.varietyDate.slice(4, 6)}`;
      const ymCompact = epInfo.varietyDate.slice(0, 6);
      targetTab = page1.tabs.find((t) => t.text.includes(ymDash) || t.text.includes(ymCompact));
    }
    if (targetTab?.pageContext) {
      const tabPage = await fetchTencentEpisodePage(best.cid, targetTab.pageContext, signal);
      if (tabPage) ep = findTencentEpisode(tabPage.episodes, epInfo, best.isMovie);
    }
  }
  if (!ep) return null;

  const base = (await fetchJsonViaProxy(`https://dm.video.qq.com/barrage/base/${ep.vid}`, {
    referer: 'https://v.qq.com/',
    signal,
  })) as { segment_span?: string; segment_index?: Record<string, { segment_name?: string }> } | null;

  const segIndex = base?.segment_index;
  if (!segIndex || typeof segIndex !== 'object') return null;
  const qqSegments: Record<number, string> = {};
  for (const [k, v] of Object.entries(segIndex)) {
    const offset = Number(k);
    if (Number.isFinite(offset) && v?.segment_name) {
      qqSegments[offset] = v.segment_name;
    }
  }
  if (Object.keys(qqSegments).length === 0) return null;

  return {
    platform: 'qq',
    title: best.title,
    episodeLabel: ep.title,
    episodeId: ep.vid,
    clipId: best.cid,
    durationSec: ep.durationSec,
    confidence: best.score,
    segmentDurationMs: Number(base?.segment_span) || 30_000,
    qqSegments,
  };
}

async function matchIqiyi(
  searchKeyword: string,
  query: DanmakuQuery,
  titleInfo: ParsedTitleInfo,
  epInfo: ParsedEpisodeInfo,
  signal?: AbortSignal
): Promise<DanmakuPlatformMatch | null> {
  const root = (await fetchJsonViaProxy(
    `https://search.video.iqiyi.com/o?if=html5&key=${encodeURIComponent(searchKeyword)}&pageNum=1&pos=1&pageSize=10`,
    { referer: 'https://www.iqiyi.com/', signal }
  )) as {
    data?: {
      docinfos?: Array<{
        albumDocInfo?: {
          siteId?: string;
          albumId?: number;
          albumTitle?: string;
          releaseDate?: string;
          channel?: string;
          videoinfos?: Array<{ tvId?: number; timeLength?: number }>;
        };
      }>;
    };
  } | null;

  const docs = root?.data?.docinfos;
  if (!Array.isArray(docs)) return null;

  let best: {
    albumId: number;
    title: string;
    score: number;
    isMovie: boolean;
    movieTvId: number;
    movieDur: number;
  } | null = null;

  for (const doc of docs) {
    const info = doc?.albumDocInfo;
    if (!info || info.siteId !== 'iqiyi' || !info.albumId || info.albumId <= 0) continue;
    const score = scoreTitleCandidate(
      titleInfo,
      String(info.albumTitle || ''),
      query.year || '',
      String(info.releaseDate || '')
    );
    if (score >= 75 && (!best || score > best.score)) {
      const firstVid = info.videoinfos?.[0];
      best = {
        albumId: info.albumId,
        title: stripHtml(String(info.albumTitle || '')),
        score,
        isMovie: String(info.channel || '').includes('电影'),
        movieTvId: Number(firstVid?.tvId || 0),
        movieDur: Number(firstVid?.timeLength || 0),
      };
    }
  }
  if (!best) return null;

  if (epInfo.isMovie && best.isMovie && best.movieTvId > 0) {
    return {
      platform: 'iqiyi',
      title: best.title,
      episodeLabel: '正片',
      episodeId: String(best.movieTvId),
      clipId: String(best.albumId),
      durationSec: best.movieDur,
      confidence: best.score,
      segmentDurationMs: 300_000,
    };
  }

  const page = epInfo.episodeNumber && epInfo.episodeNumber > 100
    ? Math.floor((epInfo.episodeNumber - 1) / 100) + 1
    : 1;
  const listRoot = (await fetchJsonViaProxy(
    `https://pcw-api.iqiyi.com/albums/album/avlistinfo?aid=${best.albumId}&page=${page}&size=100`,
    { referer: 'https://www.iqiyi.com/', signal }
  )) as {
    data?: {
      epsodelist?: Array<{
        tvId?: number;
        order?: number;
        name?: string;
        shortTitle?: string;
        timeLength?: number;
        contentType?: number;
      }>;
    };
  } | null;

  const eps = (listRoot?.data?.epsodelist || [])
    .filter((e) => {
      if (!e?.tvId || e.tvId <= 0) return false;
      if (e.contentType !== undefined && e.contentType !== 1) return false;
      const name = String(e.shortTitle || e.name || '');
      return !isBonusOrTrailer(name);
    })
    .map((e) => ({
      tvId: Number(e.tvId),
      order: Number(e.order || 0),
      name: String(e.shortTitle || e.name || ''),
      durationSec: Number(e.timeLength || 0),
    }));
  if (eps.length === 0) return null;

  let matched: (typeof eps)[number] | undefined;
  if (epInfo.varietyDate) {
    const hits = eps.filter((e) => e.name.replace(/-/g, '').includes(epInfo.varietyDate!));
    matched = epInfo.varietyPart
      ? hits.find((e) => e.name.includes(epInfo.varietyPart!)) || hits[0]
      : hits[0];
  } else if (epInfo.episodeNumber !== null) {
    matched =
      eps.find((e) => e.order === epInfo.episodeNumber) ||
      eps.find((e) => parseEpisodeQuery(e.name, 0, eps.length).episodeNumber === epInfo.episodeNumber);
  } else if (epInfo.isMovie && eps.length <= 2) {
    matched = eps.reduce((a, b) => (b.durationSec > a.durationSec ? b : a), eps[0]);
  }
  if (!matched) return null;

  return {
    platform: 'iqiyi',
    title: best.title,
    episodeLabel: matched.name,
    episodeId: String(matched.tvId),
    clipId: String(best.albumId),
    durationSec: matched.durationSec,
    confidence: best.score,
    segmentDurationMs: 300_000,
  };
}

async function matchMango(
  searchKeyword: string,
  query: DanmakuQuery,
  titleInfo: ParsedTitleInfo,
  epInfo: ParsedEpisodeInfo,
  signal?: AbortSignal
): Promise<DanmakuPlatformMatch | null> {
  const searchUrl =
    `https://mobileso.bz.mgtv.com/aphone/search/rebirth/v2?q=${encodeURIComponent(searchKeyword)}` +
    `&_support=10100001&device=23127PN0CC&osVersion=16&appVersion=9.3.3` +
    `&did=${DEVICE_ID}&mac=020000000000&seqId=${DEVICE_ID}&ticket=&userId=0&osType=android&type=10&abroad=0`;

  const root = (await fetchJsonViaProxy(searchUrl, { ua: 'okhttp/3.12.13', signal })) as {
    data?: {
      contents?: Array<{
        type?: string;
        data?: Array<{ clipId?: string | number; title?: string; year?: string }>;
      }>;
    };
  } | null;

  const contents = root?.data?.contents;
  if (!Array.isArray(contents)) return null;

  let best: { clipId: string; title: string; score: number } | null = null;
  for (const c of contents) {
    if (!String(c?.type || '').startsWith('media') || !Array.isArray(c.data)) continue;
    for (const d of c.data) {
      const clipId = String(d?.clipId || '').trim();
      if (!clipId || !/^\d+$/.test(clipId)) continue;
      const score = scoreTitleCandidate(
        titleInfo,
        String(d?.title || ''),
        query.year || '',
        String(d?.year || '')
      );
      if (score >= 75 && (!best || score > best.score)) {
        best = { clipId, title: stripHtml(String(d?.title || '')), score };
      }
    }
  }
  if (!best) return null;

  const maxPages = epInfo.varietyDate || (epInfo.episodeNumber || 0) > 50 ? 3 : 1;
  let matchedEp: { vid: string; title: string; durationSec: number } | null = null;

  for (let page = 1; page <= maxPages; page++) {
    const listRoot = (await fetchJsonViaProxy(
      `https://pcweb.api.mgtv.com/episode/list?collection_id=${best.clipId}&page=${page}&size=50`,
      { referer: 'https://www.mgtv.com/', signal }
    )) as {
      data?: {
        list?: Array<{
          video_id?: string | number;
          t1?: string;
          t2?: string;
          time?: string;
          isIntact?: string;
        }>;
      };
    } | null;
    const arr = listRoot?.data?.list;
    if (!Array.isArray(arr) || arr.length === 0) break;

    const mainEps = arr
      .filter((e) => {
        if (!e?.video_id || e.isIntact === '3') return false;
        return !isBonusOrTrailer(`${e.t1 || ''} ${e.t2 || ''}`);
      })
      .map((e) => ({
        vid: String(e.video_id).trim(),
        t1: String(e.t1 || '').trim(),
        title: `${e.t1 || ''} ${e.t2 || ''}`.trim(),
        durationSec: parseDurationTextToSec(e.time),
      }));

    if (epInfo.varietyDate) {
      const hits = mainEps.filter((e) => e.title.replace(/[-.]/g, '').includes(epInfo.varietyDate!));
      if (hits.length > 0) {
        matchedEp = epInfo.varietyPart
          ? hits.find((e) => e.title.includes(epInfo.varietyPart!)) || hits[0]
          : hits[0];
      }
    } else if (epInfo.episodeNumber !== null) {
      matchedEp =
        mainEps.find(
          (e) =>
            (/^\d+$/.test(e.t1) && Number(e.t1) === epInfo.episodeNumber) ||
            parseEpisodeQuery(e.title, 0, mainEps.length).episodeNumber === epInfo.episodeNumber
        ) || null;
    } else if (epInfo.isMovie && mainEps.length <= 2) {
      matchedEp = mainEps.reduce((a, b) => (b.durationSec > a.durationSec ? b : a), mainEps[0]);
    }
    if (matchedEp) break;
  }
  if (!matchedEp) return null;

  const ctl = (await fetchJsonViaProxy(
    `https://galaxy.bz.mgtv.com/getctlbarrage?version=8.1.39&abroad=0&os=10.0&platform=0&deviceid=${DEVICE_ID}&vid=${matchedEp.vid}&cid=${best.clipId}`,
    { referer: 'https://www.mgtv.com/', signal }
  )) as { data?: { cdn_list?: string; cdn_version?: string } } | null;

  const cdnHost = String(ctl?.data?.cdn_list || '')
    .split(',')
    .map((s) => s.trim())
    .find(Boolean);
  const cdnVer = String(ctl?.data?.cdn_version || '').trim();
  if (!cdnHost || !cdnVer) return null;

  return {
    platform: 'mgtv',
    title: best.title,
    episodeLabel: matchedEp.title,
    episodeId: matchedEp.vid,
    clipId: best.clipId,
    durationSec: matchedEp.durationSec,
    confidence: best.score,
    segmentDurationMs: 60_000,
    mgtvCdnHost: cdnHost,
    mgtvCdnVersion: cdnVer,
  };
}

async function matchBilibili(
  searchKeyword: string,
  query: DanmakuQuery,
  titleInfo: ParsedTitleInfo,
  epInfo: ParsedEpisodeInfo,
  signal?: AbortSignal
): Promise<DanmakuPlatformMatch | null> {
  const [bangumiRoot, ftRoot] = await Promise.all(
    (['media_bangumi', 'media_ft'] as const).map((st) =>
      fetchJsonViaProxy(
        `https://api.bilibili.com/x/web-interface/search/type?search_type=${st}&keyword=${encodeURIComponent(searchKeyword)}`,
        { referer: 'https://www.bilibili.com/', cookie: 'buvid3=infoc;', signal }
      )
    )
  );

  let best: { seasonId: number; title: string; score: number; isMovie: boolean } | null = null;
  for (const r of [bangumiRoot, ftRoot]) {
    const items = (r as { data?: { result?: Array<{ season_id?: number; title?: string; season_type_name?: string }> } } | null)
      ?.data?.result;
    if (!Array.isArray(items)) continue;
    for (const item of items) {
      if (!item?.season_id || item.season_id <= 0) continue;
      const score = scoreTitleCandidate(titleInfo, String(item.title || ''), query.year || '');
      if (score >= 75 && (!best || score > best.score)) {
        best = {
          seasonId: item.season_id,
          title: stripHtml(String(item.title || '')),
          score,
          isMovie: String(item.season_type_name || '').includes('电影'),
        };
      }
    }
  }
  if (!best) return null;

  const seasonRoot = (await fetchJsonViaProxy(
    `https://api.bilibili.com/pgc/view/web/season?season_id=${best.seasonId}`,
    { referer: 'https://www.bilibili.com/', cookie: 'buvid3=infoc;', signal }
  )) as {
    result?: {
      episodes?: Array<{
        cid?: number;
        title?: string;
        long_title?: string;
        duration?: number;
        badge?: string;
      }>;
    };
  } | null;

  const mainEps = (seasonRoot?.result?.episodes || [])
    .filter((e) => {
      if (!e?.cid || e.cid <= 0) return false;
      if (String(e.badge || '').includes('预告')) return false;
      return !isBonusOrTrailer(`${e.title || ''} ${e.long_title || ''}`);
    })
    .map((e) => ({
      cid: Number(e.cid),
      title: String(e.title || ''),
      longTitle: String(e.long_title || ''),
      durationSec: Math.round(Number(e.duration || 0) / 1000),
    }));
  if (mainEps.length === 0) return null;

  let matched: (typeof mainEps)[number] | undefined;
  if (epInfo.varietyDate) {
    matched = mainEps.find((e) => `${e.title} ${e.longTitle}`.replace(/-/g, '').includes(epInfo.varietyDate!));
  } else if (epInfo.episodeNumber !== null) {
    matched = mainEps.find(
      (e) =>
        (/^\d+$/.test(e.title.trim()) && Number(e.title.trim()) === epInfo.episodeNumber) ||
        parseEpisodeQuery(e.title, 0, mainEps.length).episodeNumber === epInfo.episodeNumber
    );
  } else if (epInfo.isMovie && (best.isMovie || mainEps.length <= 2)) {
    matched = mainEps.reduce((a, b) => (b.durationSec > a.durationSec ? b : a), mainEps[0]);
  }
  if (!matched) return null;

  return {
    platform: 'bili',
    title: best.title,
    episodeLabel: matched.title || matched.longTitle,
    episodeId: String(matched.cid),
    clipId: String(best.seasonId),
    durationSec: matched.durationSec,
    confidence: best.score,
    segmentDurationMs: Number.MAX_SAFE_INTEGER,
  };
}

async function fetchSegmentComments(
  match: DanmakuPlatformMatch,
  segKey: string,
  signal?: AbortSignal
): Promise<DanmakuComment[]> {
  if (match.platform === 'qq') {
    const data = await fetchJsonViaProxy(
      `https://dm.video.qq.com/barrage/segment/${match.episodeId}/${segKey}`,
      { referer: 'https://v.qq.com/', cacheTtl: 600, signal }
    );
    return parseTencentSegmentJson(data);
  }
  if (match.platform === 'iqiyi') {
    const tvid = match.episodeId;
    if (tvid.length < 4) return [];
    const t1 = tvid.slice(-4, -2);
    const t2 = tvid.slice(-2);
    const bytes = await fetchBytesViaProxy(
      `https://cmts.iqiyi.com/bullet/${t1}/${t2}/${tvid}_300_${segKey}.z`,
      { referer: 'https://www.iqiyi.com/', cacheTtl: 600, signal }
    );
    if (!bytes) return [];
    const xml = await inflateBytesToText(bytes, false);
    return parseIqiyiXml(xml);
  }
  if (match.platform === 'mgtv') {
    if (!match.mgtvCdnHost || !match.mgtvCdnVersion) return [];
    const host = match.mgtvCdnHost.replace(/^https?:\/\//, '').replace(/\/+$/, '');
    const ver = match.mgtvCdnVersion.replace(/^\/+|\/+$/g, '');
    const data = await fetchJsonViaProxy(`https://${host}/${ver}/${segKey}.json`, {
      referer: 'https://www.mgtv.com/',
      cacheTtl: 600,
      signal,
    });
    return parseMangoSegmentJson(data);
  }
  if (match.platform === 'bili') {
    const bytes = await fetchBytesViaProxy(`https://comment.bilibili.com/${match.episodeId}.xml`, {
      referer: 'https://www.bilibili.com/',
      cookie: 'buvid3=infoc;',
      cacheTtl: 600,
      signal,
    });
    if (!bytes) return [];
    const xml = await inflateBytesToText(bytes, true);
    return parseBilibiliXml(xml);
  }
  return [];
}

export class DanmakuEpisodeSession {
  public readonly match: DanmakuPlatformMatch;
  private readonly loaded = new Set<string>();
  private readonly inFlight = new Set<string>();
  private readonly segComments = new Map<string, DanmakuComment[]>();
  public comments: DanmakuComment[] = [];

  constructor(match: DanmakuPlatformMatch) {
    this.match = match;
  }

  private getRequiredSegments(positionMs: number): string[] {
    const safePos = Math.max(0, positionMs);
    if (this.match.platform === 'bili') return ['all'];
    if (this.match.platform === 'iqiyi') {
      const start = Math.floor(safePos / 300_000) + 1;
      const maxSeg = this.match.durationSec > 0 ? Math.floor(this.match.durationSec / 300) + 2 : start + 2;
      const keys: string[] = [];
      for (let s = start; s <= Math.min(start + 1, maxSeg); s++) keys.push(String(s));
      return keys;
    }
    if (this.match.platform === 'qq') {
      const span = this.match.segmentDurationMs > 0 ? this.match.segmentDurationMs : 30_000;
      const startBucket = Math.floor(safePos / span) * span;
      const endBucket = startBucket + span * 4;
      return Object.entries(this.match.qqSegments || {})
        .map(([k, v]) => [Number(k), v] as const)
        .filter(([offset]) => offset >= startBucket && offset <= endBucket)
        .sort((a, b) => a[0] - b[0])
        .map(([, name]) => name);
    }
    if (this.match.platform === 'mgtv') {
      const startMin = Math.floor(safePos / 60_000);
      const maxMin = this.match.durationSec > 0 ? Math.floor(this.match.durationSec / 60) + 1 : startMin + 4;
      const keys: string[] = [];
      for (let m = startMin; m <= Math.min(startMin + 3, maxMin); m++) keys.push(String(m));
      return keys;
    }
    return [];
  }

  async ensureWindowLoaded(positionMs: number, signal?: AbortSignal): Promise<DanmakuComment[]> {
    const needed = this.getRequiredSegments(positionMs).filter(
      (k) => !this.loaded.has(k) && !this.inFlight.has(k)
    );
    if (needed.length === 0) return this.comments;

    for (const k of needed) this.inFlight.add(k);
    try {
      const results = await Promise.all(
        needed.map(async (segKey) => ({
          segKey,
          items: await fetchSegmentComments(this.match, segKey, signal).catch(() => []),
        }))
      );
      if (signal?.aborted) return this.comments;
      for (const { segKey, items } of results) {
        this.loaded.add(segKey);
        if (items.length > 0) this.segComments.set(segKey, items);
      }
      const merged: DanmakuComment[] = [];
      for (const arr of this.segComments.values()) {
        for (const item of arr) merged.push(item);
      }
      merged.sort((a, b) => a.timeMs - b.timeMs);
      this.comments = merged;
      return this.comments;
    } finally {
      for (const k of needed) this.inFlight.delete(k);
    }
  }

  /**
   * Pulls every danmaku segment across the full episode (with bounded 4-way concurrency)
   * so offline video caching can persist complete episode danmaku locally.
   */
  async fetchAllComments(durationSecHint = 0, signal?: AbortSignal): Promise<DanmakuComment[]> {
    const durationSec = Math.max(durationSecHint, this.match.durationSec || 0, 3600);
    let allKeys: string[] = [];
    if (this.match.platform === 'bili') {
      allKeys = ['all'];
    } else if (this.match.platform === 'iqiyi') {
      const maxPart = Math.min(Math.max(Math.ceil(durationSec / 300), 1), 40);
      for (let p = 1; p <= maxPart; p++) allKeys.push(String(p));
    } else if (this.match.platform === 'qq') {
      allKeys = Object.entries(this.match.qqSegments || {})
        .map(([k, v]) => [Number(k), v] as const)
        .sort((a, b) => a[0] - b[0])
        .map(([, name]) => name);
    } else if (this.match.platform === 'mgtv') {
      const maxMin = Math.min(Math.max(Math.ceil(durationSec / 60), 1), 180);
      for (let m = 0; m <= maxMin; m++) allKeys.push(String(m));
    }

    const pending = allKeys.filter((k) => !this.loaded.has(k));
    const concurrency = 4;
    let cursor = 0;

    const worker = async () => {
      while (cursor < pending.length) {
        if (signal?.aborted) return;
        const segKey = pending[cursor++];
        if (!segKey || this.loaded.has(segKey)) continue;
        this.inFlight.add(segKey);
        try {
          const items = await fetchSegmentComments(this.match, segKey, signal).catch(() => []);
          if (!signal?.aborted) {
            this.loaded.add(segKey);
            if (items.length > 0) this.segComments.set(segKey, items);
          }
        } finally {
          this.inFlight.delete(segKey);
        }
      }
    };

    await Promise.all(Array.from({ length: Math.min(concurrency, pending.length) }, () => worker()));

    const dedup = new Map<string, DanmakuComment>();
    for (const arr of this.segComments.values()) {
      for (const item of arr) {
        const key = `${Math.floor(item.timeMs / 200)}:${item.text}`;
        if (!dedup.has(key)) dedup.set(key, item);
      }
    }
    const merged = Array.from(dedup.values()).sort((a, b) => a.timeMs - b.timeMs);
    this.comments = merged;
    return merged;
  }
}

const sessionCache = new Map<string, DanmakuEpisodeSession>();

function platformPriority(p: DanmakuPlatformMatch['platform']): number {
  switch (p) {
    case 'iqiyi':
      return 0;
    case 'qq':
      return 1;
    case 'mgtv':
      return 2;
    case 'bili':
      return 3;
  }
}

export async function resolveDanmakuSession(
  query: DanmakuQuery,
  initialPositionMs = 0,
  signal?: AbortSignal
): Promise<DanmakuEpisodeSession | null> {
  const epInfo = parseEpisodeQuery(
    query.episodeName || '',
    query.episodeIndex || 0,
    query.totalRealEpisodes || 0
  );
  const titleInfo = parseTitleAndSeason(query.title || '', epInfo.seasonHint);
  if (!titleInfo.baseNorm) return null;
  const searchKeyword = cleanSearchKeyword(query.title || '', epInfo.seasonHint);
  if (!searchKeyword) return null;

  const cacheKey = `${titleInfo.rawNorm}::s${titleInfo.season || 0}::e${epInfo.episodeNumber ?? -1}::d${epInfo.varietyDate || ''}::p${epInfo.varietyPart || ''}::m${epInfo.isMovie}`;
  const cached = sessionCache.get(cacheKey);
  if (cached) {
    await cached.ensureWindowLoaded(initialPositionMs, signal);
    return cached;
  }

  const rawCandidates = await Promise.all([
    matchTencent(searchKeyword, query, titleInfo, epInfo, signal).catch(() => null),
    matchIqiyi(searchKeyword, query, titleInfo, epInfo, signal).catch(() => null),
    matchMango(searchKeyword, query, titleInfo, epInfo, signal).catch(() => null),
    matchBilibili(searchKeyword, query, titleInfo, epInfo, signal).catch(() => null),
  ]);
  if (signal?.aborted) return null;

  const ranked = rawCandidates
    .filter((c): c is DanmakuPlatformMatch => Boolean(c))
    .filter(
      (c) =>
        c.confidence >= 75 && isDurationCompatible(query.durationSec || 0, c.durationSec || 0)
    )
    .sort((a, b) => b.confidence - a.confidence || platformPriority(a.platform) - platformPriority(b.platform));

  if (ranked.length === 0) return null;

  for (let i = 0; i < ranked.length; i++) {
    const candidate = ranked[i];
    const session = new DanmakuEpisodeSession(candidate);
    const items = await session.ensureWindowLoaded(initialPositionMs, signal);
    if (signal?.aborted) return null;
    if (items.length > 0 || i === ranked.length - 1) {
      if (sessionCache.size >= 24) {
        const oldestKey = sessionCache.keys().next().value;
        if (oldestKey) sessionCache.delete(oldestKey);
      }
      sessionCache.set(cacheKey, session);
      return session;
    }
  }
  return null;
}

export function clearDanmakuSessionCache(): void {
  sessionCache.clear();
}
