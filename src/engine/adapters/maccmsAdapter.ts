import { proxyFetch } from '../../transport/proxyClient';
import type {
  TvBoxSite,
  VodCategory,
  VodDetail,
  VodEpisode,
  VodItem,
  VodPlayLine,
} from '../../types/tvbox';
import { filterAndRankVodItems } from '../searchRelevance';

export interface HomeCategoryPayload {
  categories: VodCategory[];
  recommend: VodItem[];
}

export interface CategoryPagePayload {
  list: VodItem[];
  page: number;
  pageCount: number;
}

const VIRTUAL_STREAM_PREFIX_RE = /^(?:nd:|bili:|quark:|quark-direct:|quark-share:|javaspider:)/i;

export function isDirectPlayableStreamUrl(rawUrl: string): boolean {
  const lower = rawUrl.trim().toLowerCase();
  if (!lower) return false;
  if (VIRTUAL_STREAM_PREFIX_RE.test(lower) || lower.startsWith('magnet:')) {
    return true;
  }
  return /\.(m3u8|mp4|mkv|flv|ts|webm|mov)(\?|#|$)/i.test(lower);
}

export function extractStreamHostname(rawUrl: string): string | undefined {
  const lower = rawUrl.trim().toLowerCase();
  if (
    lower.startsWith('nd:quark:') ||
    lower.startsWith('quark:') ||
    lower.startsWith('quark-direct:') ||
    lower.startsWith('quark-share:')
  ) {
    return '夸父云盘';
  }
  if (lower.startsWith('nd:uc:')) {
    return '优汐云盘';
  }
  if (lower.startsWith('nd:baidu:')) {
    return '嘟嘟云盘';
  }
  if (lower.startsWith('nd:ali:')) {
    return '阿狸云盘';
  }
  if (lower.startsWith('nd:pan123:')) {
    return '123云盘';
  }
  if (lower.startsWith('bili:')) {
    return '哔哩直连';
  }
  if (lower.startsWith('javaspider:')) {
    return 'Java 爬虫直连';
  }
  try {
    return new URL(rawUrl.trim()).hostname.toLowerCase();
  } catch {
    return undefined;
  }
}

export function computeStreamFingerprint(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (VIRTUAL_STREAM_PREFIX_RE.test(trimmed) || trimmed.toLowerCase().startsWith('magnet:')) {
    return trimmed.toLowerCase();
  }
  try {
    const parsed = new URL(trimmed);
    const base = `${parsed.hostname.toLowerCase()}${parsed.pathname.replace(/\/+$/, '').toLowerCase()}`;
    if (parsed.search && !/\.(m3u8|mp4|mkv|flv|ts|webm|mov)$/i.test(parsed.pathname)) {
      return `${base}${parsed.search.toLowerCase()}`;
    }
    return base;
  } catch {
    if (/\.(m3u8|mp4|mkv|flv|ts|webm|mov)(\?|#|$)/i.test(trimmed)) {
      return trimmed.split('?')[0].toLowerCase();
    }
    return trimmed.toLowerCase();
  }
}

function isHtmlWrapperPlayUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed) return true;
  if (isDirectPlayableStreamUrl(trimmed)) return false;
  const lower = trimmed.toLowerCase();
  const pathOnly = lower.split(/[?#]/)[0];
  if (
    pathOnly.endsWith('.html') ||
    pathOnly.endsWith('.htm') ||
    pathOnly.endsWith('.shtml') ||
    pathOnly.includes('/share/')
  ) {
    return true;
  }
  return !(lower.startsWith('http://') || lower.startsWith('https://'));
}

export function parseVodPlayMatrix(
  playFromRaw: string,
  playUrlRaw: string,
  siteKey: string,
  siteName: string,
  options?: { preserveAllLines?: boolean; t4ApiUrl?: string; t4Ext?: unknown }
): VodPlayLine[] {
  const preserveAll = Boolean(options?.preserveAllLines);
  const t4ApiUrl = options?.t4ApiUrl?.trim() || '';
  const fromArr = (playFromRaw || '默认线路').split('$$$').map((s) => s.trim() || '线路');
  const urlGroups = (playUrlRaw || '').split('$$$');

  const candidateLines: Array<VodPlayLine & { playable: boolean; dedupKey: string }> = [];

  for (let i = 0; i < urlGroups.length; i++) {
    const groupStr = (urlGroups[i] || '').trim();
    if (!groupStr) continue;
    const rawLineName = fromArr[i] || `线路 ${i + 1}`;

    const episodes: VodEpisode[] = [];
    const items = groupStr
      .split('#')
      .map((s) => s.trim())
      .filter(Boolean);

    for (let idx = 0; idx < items.length; idx++) {
      const part = items[idx];
      let epName = `第 ${idx + 1} 集`;
      let epUrl = part;
      const dollarIdx = part.indexOf('$');
      if (dollarIdx >= 0) {
        epName = part.slice(0, dollarIdx).trim() || epName;
        epUrl = part.slice(dollarIdx + 1).trim();
      }
      if (!epUrl) continue;
      if (/公众号|加微信|下载APP|网址发布/i.test(epName)) continue;

      const lower = epUrl.toLowerCase();
      const headers: Record<string, string> = {};
      if (rawLineName) headers['X-Auv-Play-Flag'] = rawLineName;
      if (t4ApiUrl) {
        headers['X-Auv-T4-Api'] = t4ApiUrl;
        if (options?.t4Ext !== undefined && options?.t4Ext !== null && String(options.t4Ext).trim()) {
          headers['X-Auv-T4-Ext'] =
            typeof options.t4Ext === 'string' ? options.t4Ext : JSON.stringify(options.t4Ext);
        }
      }
      episodes.push({
        name: epName,
        url: epUrl,
        is4K: /4k|2160p|uhd|原画/i.test(epName) || /4k|2160p/i.test(rawLineName),
        isMkv: lower.includes('.mkv'),
        isMagnet: lower.startsWith('magnet:') || lower.endsWith('.torrent'),
        netdiskType: lower.includes('quark')
          ? 'quark'
          : lower.includes('/s/') && lower.includes('uc')
            ? 'uc'
            : lower.includes('alipan') || lower.includes('aliyun')
              ? 'ali'
              : lower.includes('baidu')
                ? 'baidu'
                : undefined,
        ...(Object.keys(headers).length > 0 ? { headers } : {}),
      });
    }

    if (episodes.length > 0) {
      const firstUrl = episodes[0].url;
      const isDirectMedia =
        preserveAll || isDirectPlayableStreamUrl(firstUrl) || Boolean(episodes[0].netdiskType);
      const isWrapperOnly = !preserveAll && !isDirectMedia && isHtmlWrapperPlayUrl(firstUrl);
      const upstreamHost = extractStreamHostname(firstUrl);
      const baseFingerprint = computeStreamFingerprint(firstUrl);
      const streamFingerprint = preserveAll
        ? `${siteKey}::${rawLineName.toLowerCase()}::${firstUrl.toLowerCase()}::${episodes.length}`
        : baseFingerprint;
      const dedupKey = preserveAll
        ? `${rawLineName.toLowerCase()}::${firstUrl.toLowerCase()}::${episodes.length}`
        : `${rawLineName.toLowerCase()}::${baseFingerprint}`;
      const displayLineName = rawLineName.startsWith(siteName)
        ? rawLineName
        : `${siteName} · ${rawLineName}`;

      candidateLines.push({
        name: displayLineName,
        siteKey,
        siteName,
        upstreamHost,
        streamFingerprint,
        episodes,
        playable: !isWrapperOnly,
        dedupKey,
      });
    }
  }

  const hasPlayableGroup = !preserveAll && candidateLines.some((l) => l.playable);
  const filtered = hasPlayableGroup
    ? candidateLines.filter((l) => l.playable)
    : candidateLines;

  const seenFingerprints = new Set<string>();
  const deduped: VodPlayLine[] = [];
  for (const line of filtered) {
    const fp = line.dedupKey || line.name;
    if (seenFingerprints.has(fp)) continue;
    seenFingerprints.add(fp);
    const { playable: _drop, dedupKey: _dropKey, ...cleanLine } = line;
    deduped.push(cleanLine);
  }

  return deduped;
}

function buildQueryUrl(baseApi: string, params: Record<string, string>): string {
  const cleanBase = baseApi.trim();
  const u = new URL(cleanBase);
  for (const [k, v] of Object.entries(params)) {
    u.searchParams.set(k, v);
  }
  return u.toString();
}

function stripHtmlTags(raw: string): string {
  return (raw || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .trim();
}

function parseXmlTag(block: string, tag: string): string {
  const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i');
  const m = block.match(re);
  return m ? stripHtmlTags(m[1]) : '';
}

function parseMacCmsXml(
  xmlText: string,
  site: TvBoxSite
): {
  categories: VodCategory[];
  items: VodItem[];
  details: VodDetail[];
  pageCount: number;
} {
  const categories: VodCategory[] = [];
  const tyRegex = /<ty\s+id="([^"]+)"[^>]*>([\s\S]*?)<\/ty>/gi;
  let tm: RegExpExecArray | null;
  while ((tm = tyRegex.exec(xmlText)) !== null) {
    const name = stripHtmlTags(tm[2]);
    if (name && !/伦理|福利|情色|三级/.test(name)) {
      categories.push({ type_id: tm[1].trim(), type_name: name });
    }
  }

  let pageCount = 1;
  const listHeader = xmlText.match(/<list[^>]*pagecount="(\d+)"/i);
  if (listHeader) {
    pageCount = Math.max(1, Number(listHeader[1]) || 1);
  }

  const items: VodItem[] = [];
  const details: VodDetail[] = [];

  const videoRegex = /<video>([\s\S]*?)<\/video>/gi;
  let vm: RegExpExecArray | null;
  while ((vm = videoRegex.exec(xmlText)) !== null) {
    const block = vm[1];
    const vod_id = parseXmlTag(block, 'id');
    const vod_name = parseXmlTag(block, 'name');
    const type_name = parseXmlTag(block, 'type');
    if (!vod_id || !vod_name || /伦理|情色|三级/.test(type_name)) continue;

    const vod_pic = parseXmlTag(block, 'pic');
    const vod_remarks = parseXmlTag(block, 'note');
    const vod_year = parseXmlTag(block, 'year');
    const vod_area = parseXmlTag(block, 'area');
    const vod_actor = parseXmlTag(block, 'actor');
    const vod_director = parseXmlTag(block, 'director');
    const vod_content = parseXmlTag(block, 'des');

    items.push({
      vod_id,
      vod_name,
      vod_pic,
      vod_remarks,
      vod_year,
      siteKey: site.key,
      siteName: site.name,
      style: site.style,
    });

    const ddRegex = /<dd(?:\s+flag="([^"]*)")?[^>]*>([\s\S]*?)<\/dd>/gi;
    const fromParts: string[] = [];
    const urlParts: string[] = [];
    let dm: RegExpExecArray | null;
    while ((dm = ddRegex.exec(block)) !== null) {
      fromParts.push(stripHtmlTags(dm[1] || '默认'));
      urlParts.push(stripHtmlTags(dm[2] || ''));
    }

    const playLines = parseVodPlayMatrix(
      fromParts.join('$$$'),
      urlParts.join('$$$'),
      site.key,
      site.name
    );

    details.push({
      vod_id,
      vod_name,
      vod_pic,
      type_name,
      vod_year,
      vod_area,
      vod_remarks,
      vod_actor,
      vod_director,
      vod_content,
      siteKey: site.key,
      siteName: site.name,
      playLines,
    });
  }

  return { categories, items, details, pageCount };
}

export async function macCmsHome(
  site: TvBoxSite,
  signal?: AbortSignal
): Promise<HomeCategoryPayload> {
  const isXml = site.type === 0 || site.api.toLowerCase().includes('/xml');
  const listUrl = buildQueryUrl(site.api, { ac: 'list' });
  const res = await proxyFetch(listUrl, { ua: 'okhttp/3.15', cacheTtl: 300, signal });
  const text = await res.text();

  if (isXml || text.trimStart().startsWith('<')) {
    const parsed = parseMacCmsXml(text, site);
    let cats = parsed.categories;
    if (site.categories?.length) {
      const allowed = new Set(site.categories);
      const filtered = cats.filter((c) => allowed.has(c.type_name));
      if (filtered.length > 0) cats = filtered;
    }
    const detailUrl = buildQueryUrl(site.api, { ac: 'videolist', pg: '1' });
    const dRes = await proxyFetch(detailUrl, { ua: 'okhttp/3.15', cacheTtl: 180, signal });
    const dXml = parseMacCmsXml(await dRes.text(), site);
    return {
      categories: cats,
      recommend: dXml.items.length > 0 ? dXml.items : parsed.items,
    };
  }

  const data = JSON.parse(text) as {
    class?: Array<{ type_id: number | string; type_name: string }>;
    list?: Array<Record<string, unknown>>;
  };

  let categories: VodCategory[] = (data.class || [])
    .map((c) => ({
      type_id: String(c.type_id),
      type_name: String(c.type_name || '').trim(),
    }))
    .filter((c) => c.type_name && !/伦理|福利|情色|三级/.test(c.type_name));

  if (site.categories?.length) {
    const allowed = new Set(site.categories);
    const filtered = categories.filter((c) => allowed.has(c.type_name));
    if (filtered.length > 0) categories = filtered;
  }

  const recRes = await proxyFetch(buildQueryUrl(site.api, { ac: 'detail', pg: '1' }), {
    ua: 'okhttp/3.15',
    cacheTtl: 180,
    signal,
  });
  const recData = (await recRes.json().catch(() => data)) as {
    list?: Array<Record<string, unknown>>;
  };

  const recommend: VodItem[] = (recData.list || data.list || [])
    .filter((item) => !/伦理|情色|三级/.test(String(item.type_name || '')))
    .map((item) => ({
      vod_id: String(item.vod_id ?? ''),
      vod_name: String(item.vod_name ?? '').trim(),
      vod_pic: String(item.vod_pic ?? '').trim(),
      vod_remarks: String(item.vod_remarks ?? '').trim(),
      vod_year: String(item.vod_year ?? '').trim(),
      vod_score: item.vod_score ? String(item.vod_score) : undefined,
      siteKey: site.key,
      siteName: site.name,
      style: site.style,
    }))
    .filter((v) => v.vod_id && v.vod_name);

  return { categories, recommend };
}

export async function macCmsCategory(
  site: TvBoxSite,
  tid: string,
  pg = 1
): Promise<CategoryPagePayload> {
  const isXml = site.type === 0 || site.api.toLowerCase().includes('/xml');
  const ac = isXml ? 'videolist' : 'detail';
  const url = buildQueryUrl(site.api, { ac, t: tid, pg: String(pg) });
  const res = await proxyFetch(url, { ua: 'okhttp/3.15', cacheTtl: 120 });
  const text = await res.text();

  if (isXml || text.trimStart().startsWith('<')) {
    const parsed = parseMacCmsXml(text, site);
    return {
      list: parsed.items,
      page: pg,
      pageCount: parsed.pageCount,
    };
  }

  const data = JSON.parse(text) as {
    page?: number | string;
    pagecount?: number | string;
    list?: Array<Record<string, unknown>>;
  };

  const list: VodItem[] = (data.list || [])
    .filter((item) => !/伦理|情色|三级/.test(String(item.type_name || '')))
    .map((item) => ({
      vod_id: String(item.vod_id ?? ''),
      vod_name: String(item.vod_name ?? '').trim(),
      vod_pic: String(item.vod_pic ?? '').trim(),
      vod_remarks: String(item.vod_remarks ?? '').trim(),
      vod_year: String(item.vod_year ?? '').trim(),
      siteKey: site.key,
      siteName: site.name,
      style: site.style,
    }))
    .filter((v) => v.vod_id && v.vod_name);

  return {
    list,
    page: Number(data.page || pg),
    pageCount: Number(data.pagecount || pg),
  };
}

export async function macCmsDetail(
  site: TvBoxSite,
  vodId: string,
  signal?: AbortSignal
): Promise<VodDetail | null> {
  const isXml = site.type === 0 || site.api.toLowerCase().includes('/xml');
  const ac = isXml ? 'videolist' : 'detail';
  const url = buildQueryUrl(site.api, { ac, ids: vodId });
  const res = await proxyFetch(url, { ua: 'okhttp/3.15', cacheTtl: 300, signal });
  const text = await res.text();

  if (isXml || text.trimStart().startsWith('<')) {
    const parsed = parseMacCmsXml(text, site);
    return parsed.details[0] || null;
  }

  const data = JSON.parse(text) as { list?: Array<Record<string, unknown>> };
  const item = data.list?.[0];
  if (!item) return null;

  const playLines = parseVodPlayMatrix(
    String(item.vod_play_from ?? ''),
    String(item.vod_play_url ?? ''),
    site.key,
    site.name,
    site.type === 4
      ? { preserveAllLines: true, t4ApiUrl: site.api, t4Ext: site.ext }
      : undefined
  );

  return {
    vod_id: String(item.vod_id ?? vodId),
    vod_name: String(item.vod_name ?? '').trim(),
    vod_pic: String(item.vod_pic ?? '').trim(),
    type_name: String(item.type_name ?? '').trim(),
    vod_year: String(item.vod_year ?? '').trim(),
    vod_area: String(item.vod_area ?? '').trim(),
    vod_remarks: String(item.vod_remarks ?? '').trim(),
    vod_score:
      item.vod_score && String(item.vod_score) !== '0.0' ? String(item.vod_score) : undefined,
    vod_actor: stripHtmlTags(String(item.vod_actor ?? '')),
    vod_director: stripHtmlTags(String(item.vod_director ?? '')),
    vod_content: stripHtmlTags(String(item.vod_content ?? '')),
    siteKey: site.key,
    siteName: site.name,
    playLines,
  };
}

export async function macCmsSearch(
  site: TvBoxSite,
  keyword: string,
  signal?: AbortSignal
): Promise<VodItem[]> {
  const kw = keyword.trim();
  if (!kw) return [];
  const isXml = site.type === 0 || site.api.toLowerCase().includes('/xml');

  const fetchAndFilter = async (
    acMode: string
  ): Promise<{ rawCount: number; matched: VodItem[] }> => {
    const url = buildQueryUrl(site.api, { ac: acMode, wd: kw });
    const res = await proxyFetch(url, { ua: 'okhttp/3.15', signal });
    const text = await res.text();

    if (isXml || text.trimStart().startsWith('<')) {
      const parsed = parseMacCmsXml(text, site);
      const detailById = new Map(parsed.details.map((d) => [d.vod_id, d]));
      const candidates = parsed.items.map((item) => {
        const det = detailById.get(item.vod_id);
        return {
          item,
          extraMeta: {
            vod_actor: det?.vod_actor,
            vod_director: det?.vod_director,
          },
        };
      });
      return {
        rawCount: parsed.items.length,
        matched: filterAndRankVodItems(candidates, kw),
      };
    }

    const data = JSON.parse(text) as { list?: Array<Record<string, unknown>> };
    const rawList = data.list || [];
    const candidates = rawList
      .filter((raw) => !/伦理|情色|三级/.test(String(raw.type_name || '')))
      .map((raw) => ({
        item: {
          vod_id: String(raw.vod_id ?? ''),
          vod_name: String(raw.vod_name ?? '').trim(),
          vod_pic: String(raw.vod_pic ?? '').trim(),
          vod_remarks: String(raw.vod_remarks ?? '').trim(),
          vod_year: String(raw.vod_year ?? '').trim(),
          siteKey: site.key,
          siteName: site.name,
          style: site.style,
        } satisfies VodItem,
        extraMeta: {
          vod_sub: String(raw.vod_sub ?? '').trim(),
          vod_actor: stripHtmlTags(String(raw.vod_actor ?? '')),
          vod_director: stripHtmlTags(String(raw.vod_director ?? '')),
        },
      }))
      .filter((c) => c.item.vod_id && c.item.vod_name);

    return {
      rawCount: rawList.length,
      matched: filterAndRankVodItems(candidates, kw),
    };
  };

  const primaryAc = isXml ? 'videolist' : 'detail';
  const primary = await fetchAndFilter(primaryAc);
  if (primary.matched.length > 0) {
    return primary.matched;
  }

  if (!isXml && primary.rawCount === 0 && !signal?.aborted) {
    try {
      const videoListTry = await fetchAndFilter('videolist');
      if (videoListTry.matched.length > 0) {
        return videoListTry.matched;
      }
    } catch {
      // Fall through to list fallback
    }
  }

  if (!isXml && !signal?.aborted) {
    try {
      const listFallback = await fetchAndFilter('list');
      if (listFallback.matched.length > 0) {
        const ids = listFallback.matched
          .slice(0, 12)
          .map((m) => m.vod_id)
          .join(',');
        const detailRes = await proxyFetch(buildQueryUrl(site.api, { ac: 'detail', ids }), {
          ua: 'okhttp/3.15',
          signal,
        });
        const detailJson = (await detailRes.json()) as { list?: Array<Record<string, unknown>> };
        if (Array.isArray(detailJson.list) && detailJson.list.length > 0) {
          const enriched = detailJson.list.map((raw) => ({
            item: {
              vod_id: String(raw.vod_id ?? ''),
              vod_name: String(raw.vod_name ?? '').trim(),
              vod_pic: String(raw.vod_pic ?? '').trim(),
              vod_remarks: String(raw.vod_remarks ?? '').trim(),
              vod_year: String(raw.vod_year ?? '').trim(),
              siteKey: site.key,
              siteName: site.name,
              style: site.style,
            } satisfies VodItem,
          }));
          return filterAndRankVodItems(enriched, kw);
        }
        return listFallback.matched;
      }
    } catch {
      // Ignore fallback failure
    }
  }

  return [];
}
