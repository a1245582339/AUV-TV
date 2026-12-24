import {
  PAGE_CACHE_TTL,
  readLiveGroupsCache,
  writeLiveGroupsCache,
} from '../storage/pageCache';
import { proxyFetch } from '../transport/proxyClient';
import type { LiveChannel, LiveGroup, TvBoxLiveSource } from '../types/tvbox';
import { coreNormalizeUrl, coreParseLive, toError } from '../wasm/coreBridge';
import { loadSubscriptionFromUrl } from './configLoader';

const liveGroupsCache = new Map<string, { groups: LiveGroup[]; updatedAt: number }>();

const JUNK_GROUP_RE =
  /更新时间|列表更新|公告|说明|声明|免责|广告|测试|影音剧场|免费分享|切勿贩卖|组播|multicast/i;
const JUNK_CHANNEL_RE =
  /免费分享|永远免费|切勿贩卖|勿贩卖|测试源|4K60P.*测试|^\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}/i;
const JUNK_URL_RE = /feiyang666999\/testvideo/i;

export function isPlayableWebLiveUrl(rawUrl: string): boolean {
  const u = (rawUrl || '').trim();
  if (!u) return false;
  if (JUNK_URL_RE.test(u)) return false;
  if (u.startsWith('/')) return true;
  let parsed: URL;
  try {
    parsed = new URL(u);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }
  const h = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || h === 'localhost' || h.endsWith('.local') || h === '0.0.0.0' || h === '::1') {
    return false;
  }
  const ipv4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 10 || a === 127 || a === 0) return false;
    if (a === 169 && b === 254) return false;
    if (a === 172 && b >= 16 && b <= 31) return false;
    if (a === 192 && b === 168) return false;
    if (a === 100 && b >= 64 && b <= 127) return false;
  }
  return true;
}

function cleanGroupDisplayName(raw: string): string {
  return (raw || '')
    .replace(/^(?:[\u{1F1E6}-\u{1F1FF}]{2}|[\u{1F300}-\u{1FAFF}\u2600-\u27BF])+\s*/gu, '')
    .trim();
}

function scoreLiveGroupPriority(groupName: string): number {
  if (/央视|CCTV/i.test(groupName)) return 100;
  if (/卫视/i.test(groupName)) return 85;
  if (/4K|8K|超清|蓝光/i.test(groupName)) return 70;
  if (/一起看|影视|电影|轮播|春晚/i.test(groupName)) return 55;
  if (/IPv4|综合|精选/i.test(groupName)) return 40;
  if (/地方|河南|购物/i.test(groupName)) return 10;
  return 30;
}

/**
 * Strips spam, timestamp notices, multicast-only groups, private LAN URLs, and test videos
 * so users only see real, playable live TV groups and channels (matching OK影视's clean layout).
 */
export function sanitizeLiveGroups(rawGroups: LiveGroup[]): LiveGroup[] {
  const cleaned: LiveGroup[] = [];
  for (const grp of rawGroups) {
    const cleanName = cleanGroupDisplayName(grp.name);
    if (!cleanName || JUNK_GROUP_RE.test(cleanName)) continue;

    const channels: LiveChannel[] = [];
    for (const ch of grp.channels) {
      const chName = (ch.name || '').trim();
      if (!chName || JUNK_CHANNEL_RE.test(chName)) continue;
      const validLines = ch.lines.filter((l) => isPlayableWebLiveUrl(l.url));
      if (validLines.length === 0) continue;
      channels.push({
        ...ch,
        name: chName,
        group: cleanName,
        lines: validLines,
      });
    }

    if (channels.length > 0) {
      cleaned.push({ name: cleanName, channels });
    }
  }

  // Fallback: if aggressive filtering removed everything (e.g. a small custom test M3U), keep valid HTTP channels
  if (cleaned.length === 0 && rawGroups.length > 0) {
    for (const grp of rawGroups) {
      const channels = grp.channels
        .map((ch) => ({
          ...ch,
          lines: ch.lines.filter((l) => isPlayableWebLiveUrl(l.url)),
        }))
        .filter((ch) => ch.lines.length > 0);
      if (channels.length > 0) {
        cleaned.push({ name: cleanGroupDisplayName(grp.name) || grp.name, channels });
      }
    }
  }

  return cleaned;
}

/**
 * Ranks live sources so clean mainstream CCTV/Satellite IPTV M3U playlists (like OK影视's
 * 央视IPV4 / 卫视IPV4 / 4K8K频道) come first by default instead of noisy regional TXT lists.
 */
export function orderLiveSourcesForDefault(sources: TvBoxLiveSource[]): TvBoxLiveSource[] {
  if (sources.length <= 1) return sources;
  const scoreSource = (s: TvBoxLiveSource, idx: number): number => {
    const label = `${s.name} ${s.url}`.toLowerCase();
    let score = 0;
    if (/iptv\.m3u|kimentanm|aptv|央视|cctv/.test(label)) score += 60;
    else if (/\.m3u(\?|$)/.test(label) && !/huya|douyu|yy/.test(label)) score += 35;
    if (/huya|douyu|虎牙|斗鱼/.test(label)) score += 25;
    if (/yy|轮播/.test(label)) score += 15;
    if (/supprise|live\.txt/.test(label)) score += 5;
    // Slight tie-breaker preserving original order
    return score - idx * 0.01;
  };
  return sources
    .map((src, idx) => ({ src, score: scoreSource(src, idx) }))
    .sort((a, b) => b.score - a.score)
    .map((x) => x.src);
}

export function pickBestInitialGroupIndex(groups: LiveGroup[]): number {
  if (groups.length <= 1) return 0;
  let bestIdx = 0;
  let bestScore = -1;
  groups.forEach((g, idx) => {
    const s = scoreLiveGroupPriority(g.name);
    if (s > bestScore) {
      bestScore = s;
      bestIdx = idx;
    }
  });
  return bestIdx;
}

export function getCachedLiveSourceGroups(
  source: TvBoxLiveSource | undefined
): { groups: LiveGroup[]; isFresh: boolean } | null {
  if (!source?.url) return null;
  const cacheKey = `${source.name}::${source.url}`;
  const mem = liveGroupsCache.get(cacheKey);
  if (mem && mem.groups.length > 0) {
    return {
      groups: mem.groups,
      isFresh: Date.now() - mem.updatedAt < PAGE_CACHE_TTL.LIVE_FRESH_MS,
    };
  }
  const persisted = readLiveGroupsCache(source.url);
  if (persisted && persisted.data.length > 0) {
    liveGroupsCache.set(cacheKey, {
      groups: persisted.data,
      updatedAt: persisted.updatedAt,
    });
    return { groups: persisted.data, isFresh: persisted.isFresh };
  }
  return null;
}

export async function loadLiveSourceGroups(
  source: TvBoxLiveSource,
  forceRefresh = false
): Promise<LiveGroup[]> {
  const cacheKey = `${source.name}::${source.url}`;
  if (!forceRefresh) {
    const cached = getCachedLiveSourceGroups(source);
    if (cached && cached.isFresh) {
      return cached.groups;
    }
  }

  const normalizedUrl = await coreNormalizeUrl(source.url);
  const res = await proxyFetch(normalizedUrl, {
    ua: source.ua || 'okhttp/3.15',
    cacheTtl: 600,
  });

  if (!res.ok) {
    throw new Error(`直播源 ${source.name} 拉取失败 (HTTP ${res.status})`);
  }

  const rawText = await res.text();
  const trimmed = rawText.trim();
  if (/^<!doctype|^<html/i.test(trimmed)) {
    throw new Error(`直播源 ${source.name} 返回了网页而非频道列表`);
  }

  const parsed = await coreParseLive(rawText, source.ua);
  const groups = sanitizeLiveGroups(parsed);
  if (groups.length === 0) {
    throw new Error(`直播源 ${source.name} 中未解析到可播放的直播频道`);
  }

  liveGroupsCache.set(cacheKey, { groups, updatedAt: Date.now() });
  writeLiveGroupsCache(source.url, groups);
  return groups;
}

/**
 * Resolves a user-entered Live TV URL cleanly:
 * - If it is a direct M3U / TXT playlist, returns a single clean `TvBoxLiveSource`.
 * - If it is a full TVBox config URL (including encrypted/stego JSON like `http://www.饭太硬.cc/tv`),
 *   unwraps it and extracts its real `lives` list — never creating a broken `自定义 · tv` source!
 */
export async function resolveCustomLiveUrl(rawUrl: string): Promise<{
  sources: TvBoxLiveSource[];
  fromSubscription: boolean;
}> {
  const clean = rawUrl.trim();
  if (!clean) {
    throw new Error('请输入有效的直播源地址');
  }
  const normalized = await coreNormalizeUrl(clean);

  // First try direct M3U / TXT playlist fetch
  try {
    const res = await proxyFetch(normalized, {
      ua: 'okhttp/3.15',
      cacheTtl: 300,
    });
    if (res.ok) {
      const text = await res.text();
      const head = text.trimStart().slice(0, 2048);
      const looksLikeLiveText =
        head.startsWith('#EXTM3U') ||
        head.includes('#EXTINF:') ||
        head.includes(',#genre#') ||
        (/^[^<{\[][^\n]{1,60},https?:\/\//m.test(head) && !head.trimStart().startsWith('{'));

      if (looksLikeLiveText) {
        const parsed = sanitizeLiveGroups(await coreParseLive(text));
        if (parsed.length > 0) {
          let label = '自定义直播源';
          try {
            const u = new URL(normalized);
            const tail = u.pathname.split('/').filter(Boolean).pop();
            label = tail ? tail.replace(/\.(m3u8?|txt)$/i, '') || u.hostname : u.hostname;
          } catch {
            // keep default
          }
          const src: TvBoxLiveSource = { name: label, type: 0, url: normalized };
          liveGroupsCache.set(`${src.name}::${src.url}`, { groups: parsed, updatedAt: Date.now() });
          writeLiveGroupsCache(src.url, parsed);
          return { sources: [src], fromSubscription: false };
        }
      }
    }
  } catch {
    // Fall through to TVBox JSON unwrapping
  }

  // Otherwise try unwrapping as a TVBox subscription config and extracting its `lives` array
  let subscriptionErr: string | null = null;
  try {
    const subRes = await loadSubscriptionFromUrl(clean);
    if (subRes.kind === 'single' && subRes.subscription.lives.length > 0) {
      return {
        sources: orderLiveSourcesForDefault(subRes.subscription.lives),
        fromSubscription: true,
      };
    }
    if (subRes.kind === 'multi' && subRes.repos.length > 0) {
      for (const repo of subRes.repos.slice(0, 3)) {
        try {
          const inner = await loadSubscriptionFromUrl(repo.url);
          if (inner.kind === 'single' && inner.subscription.lives.length > 0) {
            return {
              sources: orderLiveSourcesForDefault(inner.subscription.lives),
              fromSubscription: true,
            };
          }
        } catch {
          // try next repo
        }
      }
    }
  } catch (err) {
    const msg = toError(err, '').message;
    if (msg.includes('已重定向至') || msg.includes('请求失败')) {
      subscriptionErr = msg;
    }
  }

  if (subscriptionErr) {
    throw new Error(subscriptionErr);
  }

  throw new Error('该地址未解析出可用的直播频道（支持 M3U / TXT 直播源或含直播的 TVBox 配置）');
}
