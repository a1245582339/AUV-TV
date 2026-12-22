import { proxyFetch } from '../transport/proxyClient';
import type { LiveGroup, TvBoxLiveSource } from '../types/tvbox';
import { coreParseLive } from '../wasm/coreBridge';

const liveGroupsCache = new Map<string, LiveGroup[]>();

export async function loadLiveSourceGroups(
  source: TvBoxLiveSource,
  forceRefresh = false
): Promise<LiveGroup[]> {
  const cacheKey = `${source.name}::${source.url}`;
  if (!forceRefresh && liveGroupsCache.has(cacheKey)) {
    return liveGroupsCache.get(cacheKey)!;
  }

  const res = await proxyFetch(source.url, {
    ua: source.ua || 'okhttp/3.15',
    cacheTtl: 600,
  });

  if (!res.ok) {
    throw new Error(`直播源 ${source.name} 拉取失败 (HTTP ${res.status})`);
  }

  const rawText = await res.text();
  if (/^<!doctype|^<html/i.test(rawText.trim())) {
    throw new Error(`直播源 ${source.name} 返回了网页而非频道列表`);
  }

  const groups = await coreParseLive(rawText, source.ua);
  if (groups.length > 0) {
    liveGroupsCache.set(cacheKey, groups);
  }
  return groups;
}
