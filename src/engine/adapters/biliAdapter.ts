import { getCloudCredentials } from '../../storage/localStore';
import { buildProxiedUrl, proxyFetch } from '../../transport/proxyClient';
import type { TvBoxSite, VodCategory, VodDetail, VodEpisode, VodItem } from '../../types/tvbox';
import { filterAndRankVodItems } from '../searchRelevance';
import type { CategoryPagePayload, HomeCategoryPayload } from './maccmsAdapter';

const BILI_SEARCH_API = 'https://api.bilibili.com/x/web-interface/search/type';
const BILI_VIEW_API = 'https://api.bilibili.com/x/web-interface/view';
const BILI_PLAYURL_API = 'https://api.bilibili.com/x/player/playurl';

const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

interface BiliExtManifest {
  classes?: Array<{ type_name: string; type_id: string }>;
}

const siteClassesCache = new Map<string, VodCategory[]>();

function getBiliSessionCookie(): string {
  const userCookie = getCloudCredentials().biliCookie.trim();
  if (userCookie) {
    return userCookie.includes('buvid3=')
      ? userCookie
      : `buvid3=TVBOX-WEB-CLIENT-2026-INFINITE; ${userCookie}`;
  }
  return 'buvid3=TVBOX-WEB-CLIENT-2026-INFINITE;';
}

function defaultBiliCategoriesForSite(site: TvBoxSite): VodCategory[] {
  const name = site.name;
  if (name.includes('演唱会')) {
    return ['周杰伦演唱会', '林俊杰演唱会', '陈奕迅演唱会', '五月天演唱会', '张学友演唱会', '邓紫棋演唱会'].map(
      (k) => ({ type_id: k, type_name: k.replace('演唱会', '') })
    );
  }
  if (name.includes('MV') || name.includes('音乐')) {
    return ['华语金曲MV', '粤语经典MV', '欧美流行MV', '日韩MV', '现场Live'].map((k) => ({
      type_id: k,
      type_name: k,
    }));
  }
  if (name.includes('小学')) {
    return ['小学一年级语文', '小学二年级数学', '小学三年级英语', '小学四年级数学', '小学五年级语文', '小学六年级总复习'].map(
      (k) => ({ type_id: k, type_name: k.replace('小学', '') })
    );
  }
  if (name.includes('初中')) {
    return ['初一数学同步课', '初二物理同步课', '初三化学总复习', '初中英语语法', '初中历史地理'].map((k) => ({
      type_id: k,
      type_name: k,
    }));
  }
  if (name.includes('高中')) {
    return ['高一数学必修', '高中物理模型', '高中化学实验', '高中英语完形', '高考数学压轴'].map((k) => ({
      type_id: k,
      type_name: k,
    }));
  }
  if (name.includes('少儿') || name.includes('儿童')) {
    return ['儿童益智动画', '少儿科普百科', '睡前绘本故事', '经典儿歌童谣'].map((k) => ({
      type_id: k,
      type_name: k,
    }));
  }
  return ['纪录片4K', '经典相声小品', '科普人文', '高分影视解说', '美食探店', '公开课'].map((k) => ({
    type_id: k,
    type_name: k,
  }));
}

async function resolveSiteBiliCategories(site: TvBoxSite): Promise<VodCategory[]> {
  if (siteClassesCache.has(site.key)) {
    return siteClassesCache.get(site.key)!;
  }

  let extJsonUrl = '';
  if (site.ext && typeof site.ext === 'object' && 'json' in (site.ext as Record<string, unknown>)) {
    extJsonUrl = String((site.ext as Record<string, unknown>).json || '').trim();
  } else if (typeof site.ext === 'string' && site.ext.includes('://')) {
    extJsonUrl = site.ext.trim();
  }

  if (extJsonUrl) {
    try {
      const res = await proxyFetch(extJsonUrl, { ua: 'okhttp/3.15', cacheTtl: 1800 });
      if (res.ok) {
        const parsed = (await res.json()) as BiliExtManifest;
        if (Array.isArray(parsed.classes) && parsed.classes.length > 0) {
          const cats = parsed.classes
            .map((c) => ({
              type_id: String(c.type_id || c.type_name).trim(),
              type_name: String(c.type_name || c.type_id).trim(),
            }))
            .filter((c) => c.type_id && c.type_name);
          if (cats.length > 0) {
            siteClassesCache.set(site.key, cats);
            return cats;
          }
        }
      }
    } catch {
      // Fallback to curated categories
    }
  }

  const fallback = defaultBiliCategoriesForSite(site);
  siteClassesCache.set(site.key, fallback);
  return fallback;
}

function cleanBiliTitle(raw: string): string {
  return (raw || '')
    .replace(/<em[^>]*>/gi, '')
    .replace(/<\/em>/gi, '')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
    .trim();
}

export async function biliSearchByKeyword(
  site: TvBoxSite,
  keyword: string,
  page = 1,
  signal?: AbortSignal,
  strictKeywordMatch = false
): Promise<VodItem[]> {
  const u = new URL(BILI_SEARCH_API);
  u.searchParams.set('search_type', 'video');
  u.searchParams.set('keyword', keyword);
  u.searchParams.set('page', String(page));

  const res = await proxyFetch(u.toString(), {
    ua: BROWSER_UA,
    cookie: getBiliSessionCookie(),
    signal,
    cacheTtl: 300,
  });

  if (!res.ok) return [];
  const payload = (await res.json()) as {
    data?: { result?: Array<Record<string, unknown>> };
  };

  const results = payload.data?.result || [];
  const mapped = results
    .map((r) => {
      const bvid = String(r.bvid || '').trim();
      const aid = String(r.aid || '').trim();
      let pic = String(r.pic || '').trim();
      if (pic.startsWith('//')) pic = `https:${pic}`;
      const duration = String(r.duration || '').trim();
      const author = String(r.author || '').trim();
      return {
        vod_id: bvid || (aid ? `av${aid}` : ''),
        vod_name: cleanBiliTitle(String(r.title || '')),
        vod_pic: pic,
        vod_remarks: [duration, author].filter(Boolean).join(' · '),
        siteKey: site.key,
        siteName: site.name,
        style: site.style || { type: 'rect', ratio: 1.597 },
      };
    })
    .filter((v) => v.vod_id && v.vod_name);

  if (!strictKeywordMatch) {
    return mapped;
  }
  return filterAndRankVodItems(
    mapped.map((item) => ({ item })),
    keyword
  );
}

export async function biliHome(site: TvBoxSite): Promise<HomeCategoryPayload> {
  const categories = await resolveSiteBiliCategories(site);
  const firstKw = categories[0]?.type_id || site.name.replace(/[^\u4e00-\u9fa5a-zA-Z0-9]/g, '');
  const recommend = await biliSearchByKeyword(site, firstKw, 1);
  return { categories, recommend };
}

export async function biliCategory(
  site: TvBoxSite,
  tid: string,
  pg = 1
): Promise<CategoryPagePayload> {
  const list = await biliSearchByKeyword(site, tid, pg);
  return {
    list,
    page: pg,
    pageCount: list.length >= 15 ? pg + 1 : pg,
  };
}

export async function biliDetail(site: TvBoxSite, vodId: string): Promise<VodDetail | null> {
  const u = new URL(BILI_VIEW_API);
  if (vodId.startsWith('BV')) {
    u.searchParams.set('bvid', vodId);
  } else {
    u.searchParams.set('aid', vodId.replace(/^av/i, ''));
  }

  const res = await proxyFetch(u.toString(), {
    ua: BROWSER_UA,
    cookie: getBiliSessionCookie(),
    cacheTtl: 300,
  });
  const payload = (await res.json()) as {
    data?: {
      bvid?: string;
      aid?: number;
      title?: string;
      pic?: string;
      desc?: string;
      owner?: { name?: string };
      pages?: Array<{ cid: number; part: string; page: number }>;
    };
  };

  const d = payload.data;
  if (!d) return null;

  const bvid = d.bvid || vodId;
  const aid = d.aid ? String(d.aid) : '';
  const pages = d.pages?.length ? d.pages : [];

  const episodes: VodEpisode[] = pages.map((p, idx) => ({
    name: p.part?.trim() || `P${idx + 1}`,
    url: `bili://${bvid}/${aid}/${p.cid}`,
  }));

  const firstUrl = episodes[0]?.url || `bili://${bvid}`;

  return {
    vod_id: vodId,
    vod_name: d.title || vodId,
    vod_pic: d.pic || '',
    vod_director: d.owner?.name || 'UP主',
    vod_content: d.desc || '',
    vod_remarks: `共 ${episodes.length} 集`,
    siteKey: site.key,
    siteName: site.name,
    playLines: [
      {
        name: `哔哩哔哩 · ${site.name}`,
        siteKey: site.key,
        siteName: site.name,
        upstreamHost: 'bilibili.com',
        streamFingerprint: firstUrl.toLowerCase(),
        episodes,
      },
    ],
  };
}

export async function resolveBiliPlayableStream(biliProtoUrl: string): Promise<string> {
  const stripped = biliProtoUrl.replace(/^bili:\/\//, '');
  const [bvid, aid, cid] = stripped.split('/');
  const hasLogin = Boolean(getCloudCredentials().biliCookie.trim());
  const videoReferer =
    bvid && bvid.startsWith('BV')
      ? `https://www.bilibili.com/video/${bvid}/`
      : 'https://www.bilibili.com/';
  const u = new URL(BILI_PLAYURL_API);
  if (bvid && bvid.startsWith('BV')) u.searchParams.set('bvid', bvid);
  if (aid) u.searchParams.set('avid', aid);
  u.searchParams.set('cid', cid);
  u.searchParams.set('qn', hasLogin ? '112' : '80');
  u.searchParams.set('fnval', '1');
  u.searchParams.set('platform', 'html5');
  u.searchParams.set('high_quality', '1');

  const res = await proxyFetch(u.toString(), {
    ua: BROWSER_UA,
    origin: 'https://www.bilibili.com',
    referer: videoReferer,
    cookie: getBiliSessionCookie(),
  });
  const payload = (await res.json()) as {
    data?: { durl?: Array<{ url: string }> };
  };
  const rawMediaUrl = payload.data?.durl?.[0]?.url;
  if (!rawMediaUrl) {
    throw new Error('未能获取到 B 站视频流地址');
  }
  return buildProxiedUrl(rawMediaUrl, {
    ua: BROWSER_UA,
    origin: 'https://www.bilibili.com',
    referer: videoReferer,
    isMediaStream: true,
  });
}
