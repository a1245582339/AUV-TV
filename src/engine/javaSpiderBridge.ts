import { isTauriRuntime } from '../transport/proxyClient';
import type {
  ExternalSubtitle,
  TvBoxSite,
  VodCategory,
  VodDetail,
  VodEpisode,
  VodItem,
  VodPlayLine,
} from '../types/tvbox';
import type { CategoryPagePayload, HomeCategoryPayload } from './adapters/maccmsAdapter';
import {
  extractShareUrlProvider,
  inferCloudProviderFromHint,
} from './adapters/netdiskAdapter';

export interface JavaSpiderStatus {
  available: boolean;
  running: boolean;
  bundledJre: boolean;
  javaPath: string;
  jarPath: string;
  port: number;
  error?: string | null;
}

interface SidecarInvokeResponse {
  ok: boolean;
  fallback?: boolean;
  reason?: string;
  error?: string;
  raw?: string;
  elapsedMs?: number;
}

export interface JavaSpiderPlayPayload {
  jarUrl: string;
  api: string;
  ext: unknown;
  flag: string;
  id: string;
}

export interface JavaSpiderResolvedMedia {
  url: string;
  headers: Record<string, string>;
  parse: number;
  resolutionLabel?: string;
  subtitles?: ExternalSubtitle[];
}

const JAVA_SPIDER_URL_PREFIX = 'javaspider:';

let activeSubscriptionSpider: string | undefined;
let cachedSidecarUnavailable = false;
const unsupportedJarCache = new Set<string>();
const unsupportedSpiderCache = new Set<string>();

export function setActiveSubscriptionSpider(spider?: string): void {
  const clean = (spider || '').trim();
  activeSubscriptionSpider = clean || undefined;
}

export function getActiveSubscriptionSpider(): string | undefined {
  return activeSubscriptionSpider;
}

export function resetJavaSpiderCaches(): void {
  cachedSidecarUnavailable = false;
  unsupportedJarCache.clear();
  unsupportedSpiderCache.clear();
}

export function resolveEffectiveJarUrl(site: TvBoxSite, overrideSpider?: string): string | null {
  const raw = (site.jar || overrideSpider || activeSubscriptionSpider || '').trim();
  if (!raw) return null;
  const beforeSemi = raw.split(';')[0].trim();
  if (!beforeSemi.startsWith('http://') && !beforeSemi.startsWith('https://')) {
    return null;
  }
  return raw;
}

export function canUseJavaSpiderForSite(site: TvBoxSite, overrideSpider?: string): boolean {
  if (!isTauriRuntime() || cachedSidecarUnavailable) return false;
  if (!site.api || !site.api.startsWith('csp_')) return false;
  const jarUrl = resolveEffectiveJarUrl(site, overrideSpider);
  if (!jarUrl) return false;
  if (unsupportedJarCache.has(jarUrl)) return false;
  if (unsupportedSpiderCache.has(`${jarUrl}::${site.api}`)) return false;
  return true;
}

export async function getJavaSpiderStatus(): Promise<JavaSpiderStatus | null> {
  if (!isTauriRuntime()) return null;
  try {
    const { invoke } = await import('@tauri-apps/api/core');
    return await invoke<JavaSpiderStatus>('java_spider_status');
  } catch {
    return null;
  }
}

async function callJavaSpider(
  jarUrl: string,
  api: string,
  action: 'home' | 'home_video' | 'category' | 'search' | 'detail' | 'play',
  params: Record<string, unknown>
): Promise<string | null> {
  if (!isTauriRuntime() || cachedSidecarUnavailable) return null;
  if (unsupportedJarCache.has(jarUrl)) return null;
  const spiderKey = `${jarUrl}::${api}`;
  if (unsupportedSpiderCache.has(spiderKey)) return null;

  try {
    const { invoke } = await import('@tauri-apps/api/core');
    const rawResp = await invoke<string>('java_spider_invoke', {
      req: {
        jarUrl,
        api,
        action,
        ...params,
      },
    });
    const parsed = JSON.parse(rawResp) as SidecarInvokeResponse;
    if (parsed.ok && typeof parsed.raw === 'string' && parsed.raw.trim()) {
      return parsed.raw;
    }

    if (parsed.reason === 'native_so_guard') {
      unsupportedJarCache.add(jarUrl);
    } else if (
      parsed.reason === 'native_dex2c' ||
      parsed.reason === 'class_not_found' ||
      parsed.reason === 'missing_class' ||
      parsed.reason === 'not_a_spider' ||
      parsed.reason === 'link_error'
    ) {
      unsupportedSpiderCache.add(spiderKey);
    }
    return null;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err || '');
    if (/未检测到.*Java|未找到 auv-spider-runtime\.jar/i.test(msg)) {
      cachedSidecarUnavailable = true;
    }
    return null;
  }
}

function safeParseJsonObject(raw: string | null): Record<string, unknown> | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(trimmed);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function mapRawVodList(listRaw: unknown, site: TvBoxSite): VodItem[] {
  if (!Array.isArray(listRaw)) return [];
  const items: VodItem[] = [];
  for (const row of listRaw) {
    if (!row || typeof row !== 'object') continue;
    const r = row as Record<string, unknown>;
    const vodId = String(r.vod_id ?? '').trim();
    const vodName = String(r.vod_name ?? '').trim();
    if (!vodId || !vodName) continue;
    items.push({
      vod_id: vodId,
      vod_name: vodName,
      vod_pic: String(r.vod_pic ?? '').trim(),
      vod_remarks: r.vod_remarks ? String(r.vod_remarks).trim() : undefined,
      vod_year: r.vod_year ? String(r.vod_year).trim() : undefined,
      vod_score: r.vod_score ? String(r.vod_score).trim() : undefined,
      vod_tag: r.vod_tag ? String(r.vod_tag).trim() : undefined,
      siteKey: site.key,
      siteName: site.name,
      style: site.style,
    });
  }
  return items;
}

export function encodeJavaSpiderEpisodeUrl(payload: JavaSpiderPlayPayload): string {
  return `${JAVA_SPIDER_URL_PREFIX}${encodeURIComponent(JSON.stringify(payload))}`;
}

export function decodeJavaSpiderEpisodeUrl(rawUrl: string): JavaSpiderPlayPayload | null {
  if (!rawUrl.startsWith(JAVA_SPIDER_URL_PREFIX)) return null;
  try {
    const json = decodeURIComponent(rawUrl.slice(JAVA_SPIDER_URL_PREFIX.length));
    const parsed = JSON.parse(json) as Partial<JavaSpiderPlayPayload>;
    if (!parsed.jarUrl || !parsed.api || typeof parsed.id !== 'string') return null;
    return {
      jarUrl: parsed.jarUrl,
      api: parsed.api,
      ext: parsed.ext ?? '',
      flag: parsed.flag || '',
      id: parsed.id,
    };
  } catch {
    return null;
  }
}

export function parseSpiderHeaderField(rawHeader: unknown): Record<string, string> {
  if (!rawHeader) return {};
  let obj: unknown = rawHeader;
  if (typeof rawHeader === 'string') {
    const trimmed = rawHeader.trim();
    if (!trimmed) return {};
    try {
      obj = JSON.parse(trimmed);
    } catch {
      return {};
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return {};
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (k && v !== undefined && v !== null && String(v).trim()) {
      headers[k] = String(v).trim();
    }
  }
  return headers;
}

function splitInlineHeaderSuffix(rawUrl: string): {
  url: string;
  headers: Record<string, string>;
} {
  const trimmed = rawUrl.trim();
  const pipeIdx = trimmed.indexOf('|');
  if (pipeIdx <= 0) return { url: trimmed, headers: {} };
  const suffix = trimmed.slice(pipeIdx + 1);
  if (!suffix.includes('=')) return { url: trimmed, headers: {} };
  const headers: Record<string, string> = {};
  const params = new URLSearchParams(suffix);
  for (const [k, v] of params.entries()) {
    if (k.trim() && v.trim()) {
      headers[k.trim()] = v.trim();
    }
  }
  return { url: trimmed.slice(0, pipeIdx).trim(), headers };
}

function inferSpiderSubFormat(nameOrUrl: string, rawFormat?: string): string | undefined {
  const fmt = (rawFormat || '').trim().toLowerCase();
  if (fmt.includes('vtt')) return 'vtt';
  if (fmt.includes('ass')) return 'ass';
  if (fmt.includes('ssa')) return 'ssa';
  if (fmt.includes('subrip') || fmt.includes('srt')) return 'srt';
  if (fmt.includes('ttml')) return 'ttml';
  const clean = nameOrUrl.split('?')[0].split('#')[0].trim().toLowerCase();
  if (clean.endsWith('.vtt')) return 'vtt';
  if (clean.endsWith('.ass')) return 'ass';
  if (clean.endsWith('.ssa')) return 'ssa';
  if (clean.endsWith('.srt')) return 'srt';
  if (clean.endsWith('.ttml')) return 'ttml';
  return undefined;
}

export function parseSpiderSubtitles(
  rawSubs: unknown,
  rawSubt?: unknown
): ExternalSubtitle[] {
  const out: ExternalSubtitle[] = [];
  const seen = new Set<string>();

  const pushEntry = (
    rawUrl: string,
    rawName?: string,
    rawLang?: string,
    rawFormat?: string,
    extraHeaders?: Record<string, string>
  ) => {
    const split = splitInlineHeaderSuffix(rawUrl);
    if (!/^https?:\/\//i.test(split.url)) return;
    if (seen.has(split.url)) return;
    seen.add(split.url);
    const mergedHeaders = { ...(extraHeaders || {}), ...split.headers };
    const format =
      inferSpiderSubFormat(rawName || '', rawFormat) || inferSpiderSubFormat(split.url);
    const lang = (rawLang || '').trim() || undefined;
    const cleanName = (rawName || '').trim();
    const fallbackName = lang
      ? `${lang.toUpperCase()}${format ? ` (${format.toUpperCase()})` : ''}`
      : `外挂字幕 ${out.length + 1}`;
    out.push({
      url: split.url,
      name: cleanName || fallbackName,
      lang,
      format,
      ...(Object.keys(mergedHeaders).length > 0 ? { headers: mergedHeaders } : {}),
    });
  };

  const ingestArray = (arr: unknown[]) => {
    for (const item of arr) {
      if (typeof item === 'string') {
        pushEntry(item);
      } else if (item && typeof item === 'object' && !Array.isArray(item)) {
        const rec = item as Record<string, unknown>;
        const u = String(rec.url ?? '').trim();
        const name = String(rec.name ?? rec.title ?? rec.label ?? '').trim() || undefined;
        const lang = String(rec.lang ?? rec.language ?? '').trim() || undefined;
        const format = String(rec.format ?? rec.mime ?? rec.type ?? '').trim() || undefined;
        const hdrs = parseSpiderHeaderField(rec.header ?? rec.headers);
        pushEntry(u, name, lang, format, hdrs);
      }
    }
  };

  if (Array.isArray(rawSubs)) {
    ingestArray(rawSubs);
  } else if (typeof rawSubs === 'string') {
    const trimmed = rawSubs.trim();
    if (trimmed.startsWith('[')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) ingestArray(parsed);
      } catch {
        // ignore invalid JSON string
      }
    } else if (/^https?:\/\//i.test(trimmed)) {
      pushEntry(trimmed);
    }
  }

  if (typeof rawSubt === 'string' && rawSubt.trim()) {
    for (const seg of rawSubt.split('#')) {
      const t = seg.trim();
      if (!t) continue;
      const dollar = t.indexOf('$');
      if (dollar > 0) {
        pushEntry(t.slice(dollar + 1), t.slice(0, dollar));
      } else {
        pushEntry(t);
      }
    }
  }

  return out;
}

function isPlayableCandidateUrl(val: string): boolean {
  const s = val.trim();
  if (!s) return false;
  return /^(?:https?:\/\/|nd:|quark(?:-direct|-share)?:|magnet:|bili:|push:\/\/)/i.test(s);
}

function scorePlayCandidateQuality(label: string, url: string): number {
  const combined = `${label} ${url}`;
  if (/原画|4k|2160p|uhd|hdr|杜比/i.test(combined)) return 5;
  if (/蓝光|2k|1440p/i.test(combined)) return 4;
  if (/超清|1080p|fhd/i.test(combined)) return 3;
  if (/高清|720p|\bhd\b/i.test(combined)) return 2;
  if (/普画|标清|480p|\bsd\b/i.test(combined)) return 1;
  return 0;
}

/**
 * Extracts a playable URL (and optional quality label) from TVBox Java spider `playerContent().url`,
 * supporting plain strings, stringified JSON arrays, alternating `[label, url, label, url]` arrays,
 * plain URL arrays `["https://..."]`, and `{ name, url }` object arrays.
 */
export function extractJavaSpiderPlayUrl(
  rawUrlField: unknown
): { url: string; qualityLabel?: string } | null {
  if (!rawUrlField) return null;

  if (typeof rawUrlField === 'string') {
    const trimmed = rawUrlField.trim();
    if (!trimmed) return null;
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      try {
        const parsed = JSON.parse(trimmed);
        if (Array.isArray(parsed)) {
          return extractJavaSpiderPlayUrl(parsed);
        }
      } catch {
        // Not valid JSON array; treat as literal string
      }
    }
    return { url: trimmed };
  }

  if (Array.isArray(rawUrlField)) {
    const candidates: Array<{ url: string; qualityLabel?: string; score: number; order: number }> =
      [];

    for (let i = 0; i < rawUrlField.length; i += 1) {
      const entry = rawUrlField[i];
      if (typeof entry === 'string') {
        const s = entry.trim();
        if (!s) continue;
        // Alternating [label, url, label, url] format used by TVBox/OK影视 Java spiders
        const next = i + 1 < rawUrlField.length ? rawUrlField[i + 1] : undefined;
        if (!isPlayableCandidateUrl(s) && typeof next === 'string' && isPlayableCandidateUrl(next)) {
          const nextUrl = next.trim();
          candidates.push({
            url: nextUrl,
            qualityLabel: s,
            score: scorePlayCandidateQuality(s, nextUrl),
            order: candidates.length,
          });
          i += 1;
          continue;
        }
        if (isPlayableCandidateUrl(s)) {
          candidates.push({
            url: s,
            score: scorePlayCandidateQuality('', s),
            order: candidates.length,
          });
        }
      } else if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
        const rec = entry as Record<string, unknown>;
        const u = String(rec.url ?? '').trim();
        const label = String(rec.name ?? rec.label ?? rec.quality ?? '').trim() || undefined;
        if (u && isPlayableCandidateUrl(u)) {
          candidates.push({
            url: u,
            qualityLabel: label,
            score: scorePlayCandidateQuality(label || '', u),
            order: candidates.length,
          });
        }
      }
    }

    if (candidates.length === 0) return null;
    candidates.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.order - b.order));
    return {
      url: candidates[0].url,
      qualityLabel: candidates[0].qualityLabel,
    };
  }

  return null;
}

export function buildJavaSpiderPlayLines(
  playFromRaw: string,
  playUrlRaw: string,
  site: TvBoxSite,
  jarUrl: string
): VodPlayLine[] {
  const fromArr = (playFromRaw || '默认线路').split('$$$').map((s) => s.trim() || '线路');
  const urlGroups = (playUrlRaw || '').split('$$$');
  const lines: VodPlayLine[] = [];

  for (let i = 0; i < urlGroups.length; i++) {
    const groupStr = (urlGroups[i] || '').trim();
    if (!groupStr) continue;
    const rawFlag = fromArr[i] || `线路 ${i + 1}`;
    let lineCloudProvider = inferCloudProviderFromHint(rawFlag);

    const episodes: VodEpisode[] = [];
    const parts = groupStr
      .split('#')
      .map((s) => s.trim())
      .filter(Boolean);

    for (let idx = 0; idx < parts.length; idx++) {
      const part = parts[idx];
      let epName = `第 ${idx + 1} 集`;
      let epId = part;
      const dollarIdx = part.indexOf('$');
      if (dollarIdx >= 0) {
        epName = part.slice(0, dollarIdx).trim() || epName;
        epId = part.slice(dollarIdx + 1).trim();
      }
      if (!epId) continue;
      if (/公众号|加微信|下载APP|网址发布/i.test(epName)) continue;

      const lower = epId.toLowerCase();
      const isMagnet = lower.startsWith('magnet:') || lower.endsWith('.torrent');
      const directShareProvider = extractShareUrlProvider(epId);
      const epCloudProvider =
        directShareProvider ||
        inferCloudProviderFromHint(rawFlag, epId) ||
        lineCloudProvider;
      if (epCloudProvider && !lineCloudProvider) {
        lineCloudProvider = epCloudProvider;
      }

      const episodeUrl = isMagnet
        ? epId
        : directShareProvider
          ? `nd:${directShareProvider}:share:${encodeURIComponent(epId)}`
          : encodeJavaSpiderEpisodeUrl({
              jarUrl,
              api: site.api,
              ext: site.ext ?? '',
              flag: rawFlag,
              id: epId,
            });

      episodes.push({
        name: epName,
        url: episodeUrl,
        is4K: /4k|2160p|uhd|原画/i.test(epName) || /4k|2160p/i.test(rawFlag),
        isMkv: lower.includes('.mkv'),
        isMagnet,
        netdiskType: epCloudProvider,
      });
    }

    if (episodes.length > 0) {
      const displayLineName = rawFlag.startsWith(site.name) ? rawFlag : `${site.name} · ${rawFlag}`;
      lines.push({
        name: displayLineName,
        siteKey: site.key,
        siteName: site.name,
        upstreamHost: 'Java 爬虫直连',
        streamFingerprint: `javaspider::${site.key}::${rawFlag}::${episodes[0].name}`,
        cloudProvider: lineCloudProvider,
        episodes,
      });
    }
  }

  return lines;
}

export async function javaSpiderHome(
  site: TvBoxSite,
  overrideSpider?: string
): Promise<HomeCategoryPayload | null> {
  if (!canUseJavaSpiderForSite(site, overrideSpider)) return null;
  const jarUrl = resolveEffectiveJarUrl(site, overrideSpider);
  if (!jarUrl) return null;

  const raw = await callJavaSpider(jarUrl, site.api, 'home', {
    ext: site.ext ?? '',
    filter: true,
  });
  const parsed = safeParseJsonObject(raw);
  if (!parsed) return null;

  const rawClasses = Array.isArray(parsed.class) ? parsed.class : [];
  const categories: VodCategory[] = [];
  for (const c of rawClasses) {
    if (!c || typeof c !== 'object') continue;
    const rec = c as Record<string, unknown>;
    const type_id = String(rec.type_id ?? '').trim();
    const type_name = String(rec.type_name ?? '').trim();
    if (type_id && type_name) {
      categories.push({ type_id, type_name });
    }
  }

  let recommend = mapRawVodList(parsed.list, site);
  if (recommend.length === 0 && categories.length > 0) {
    const hvRaw = await callJavaSpider(jarUrl, site.api, 'home_video', {
      ext: site.ext ?? '',
    });
    const hvParsed = safeParseJsonObject(hvRaw);
    if (hvParsed) {
      recommend = mapRawVodList(hvParsed.list, site);
    }
  }

  if (categories.length === 0 && recommend.length === 0) {
    return null;
  }
  return { categories, recommend };
}

export async function javaSpiderCategory(
  site: TvBoxSite,
  tid: string,
  pg = 1,
  overrideSpider?: string
): Promise<CategoryPagePayload | null> {
  if (!canUseJavaSpiderForSite(site, overrideSpider)) return null;
  const jarUrl = resolveEffectiveJarUrl(site, overrideSpider);
  if (!jarUrl) return null;

  const raw = await callJavaSpider(jarUrl, site.api, 'category', {
    ext: site.ext ?? '',
    tid,
    page: String(pg),
    filter: false,
    extend: {},
  });
  const parsed = safeParseJsonObject(raw);
  if (!parsed) return null;

  const list = mapRawVodList(parsed.list, site);
  const page = Number(parsed.page || pg) || pg;
  const pageCount = Number(parsed.pagecount || parsed.pageCount || (list.length >= 10 ? page + 1 : page)) || page;

  if (list.length === 0 && pg === 1) {
    return null;
  }
  return { list, page, pageCount };
}

export async function javaSpiderSearch(
  site: TvBoxSite,
  keyword: string,
  overrideSpider?: string
): Promise<VodItem[] | null> {
  if (!canUseJavaSpiderForSite(site, overrideSpider)) return null;
  const jarUrl = resolveEffectiveJarUrl(site, overrideSpider);
  if (!jarUrl) return null;

  const raw = await callJavaSpider(jarUrl, site.api, 'search', {
    ext: site.ext ?? '',
    keyword,
    quick: false,
  });
  const parsed = safeParseJsonObject(raw);
  if (!parsed) return null;

  const list = mapRawVodList(parsed.list, site);
  return list.length > 0 ? list : null;
}

export async function javaSpiderDetail(
  site: TvBoxSite,
  vodId: string,
  overrideSpider?: string
): Promise<VodDetail | null> {
  // Never pass synthetic cspVodAdapter / netdisk / douban IDs into Java spiders
  if (
    !vodId ||
    vodId.includes('@@') ||
    vodId.startsWith('nd') ||
    vodId.startsWith('msearch::') ||
    vodId.startsWith('bili:')
  ) {
    return null;
  }
  if (!canUseJavaSpiderForSite(site, overrideSpider)) return null;
  const jarUrl = resolveEffectiveJarUrl(site, overrideSpider);
  if (!jarUrl) return null;

  const raw = await callJavaSpider(jarUrl, site.api, 'detail', {
    ext: site.ext ?? '',
    ids: [vodId],
  });
  const parsed = safeParseJsonObject(raw);
  if (!parsed || !Array.isArray(parsed.list) || parsed.list.length === 0) return null;

  const item = parsed.list[0] as Record<string, unknown>;
  const playFrom = String(item.vod_play_from ?? '');
  const playUrl = String(item.vod_play_url ?? '');
  const playLines = buildJavaSpiderPlayLines(playFrom, playUrl, site, jarUrl);
  if (playLines.length === 0) return null;

  return {
    vod_id: String(item.vod_id ?? vodId),
    vod_name: String(item.vod_name ?? ''),
    vod_pic: String(item.vod_pic ?? ''),
    type_name: item.type_name ? String(item.type_name) : undefined,
    vod_year: item.vod_year ? String(item.vod_year) : undefined,
    vod_area: item.vod_area ? String(item.vod_area) : undefined,
    vod_remarks: item.vod_remarks ? String(item.vod_remarks) : undefined,
    vod_score: item.vod_score ? String(item.vod_score) : undefined,
    vod_actor: item.vod_actor ? String(item.vod_actor) : undefined,
    vod_director: item.vod_director ? String(item.vod_director) : undefined,
    vod_content: item.vod_content ? String(item.vod_content) : undefined,
    siteKey: site.key,
    siteName: site.name,
    playLines,
  };
}

export function extractSpiderHeadersFromResponse(
  parsed: Record<string, unknown>
): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [k, v] of Object.entries(parsed)) {
    const kl = k.trim().toLowerCase();
    if (kl === 'header' || kl === 'headers') {
      Object.assign(headers, parseSpiderHeaderField(v));
    }
  }
  const hasKeyCi = (target: string) =>
    Object.keys(headers).some((hk) => hk.toLowerCase() === target.toLowerCase());
  for (const [k, v] of Object.entries(parsed)) {
    if (v === undefined || v === null) continue;
    const val = String(v).trim();
    if (!val) continue;
    const kl = k.trim().toLowerCase();
    const canonical =
      kl === 'ua' || kl === 'user-agent' || kl === 'useragent'
        ? 'User-Agent'
        : kl === 'referer' || kl === 'referrer'
          ? 'Referer'
          : kl === 'origin'
            ? 'Origin'
            : kl === 'cookie'
              ? 'Cookie'
              : kl === 'authorization'
                ? 'Authorization'
                : null;
    if (canonical && !hasKeyCi(canonical)) {
      headers[canonical] = val;
    }
  }
  return headers;
}

export async function resolveJavaSpiderPlay(
  encodedEpisodeUrl: string
): Promise<JavaSpiderResolvedMedia | null> {
  const payload = decodeJavaSpiderEpisodeUrl(encodedEpisodeUrl);
  if (!payload) return null;

  const raw = await callJavaSpider(payload.jarUrl, payload.api, 'play', {
    ext: payload.ext ?? '',
    flag: payload.flag,
    playId: payload.id,
    vipFlags: [],
  });
  const parsed = safeParseJsonObject(raw);
  if (parsed) {
    const extracted = extractJavaSpiderPlayUrl(parsed.url);
    if (extracted?.url) {
      const subtitles = parseSpiderSubtitles(parsed.subs, parsed.subt);
      return {
        url: extracted.url,
        headers: extractSpiderHeadersFromResponse(parsed),
        parse: Number(parsed.parse ?? 0) || 0,
        resolutionLabel: extracted.qualityLabel,
        ...(subtitles.length > 0 ? { subtitles } : {}),
      };
    }
  }

  // Fallback: if the episode ID itself is already a direct http(s) stream URL
  if (/^https?:\/\//i.test(payload.id)) {
    return { url: payload.id, headers: {}, parse: 0 };
  }
  return null;
}
