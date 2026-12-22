import { proxyFetch } from '../../transport/proxyClient';
import type { TvBoxSite, VodCategory, VodDetail, VodItem } from '../../types/tvbox';
import type { CategoryPagePayload, HomeCategoryPayload } from './maccmsAdapter';

const DOUBAN_SEARCH_API = 'https://movie.douban.com/j/search_subjects';

const DOUBAN_CATEGORIES: Array<{ id: string; name: string; type: 'movie' | 'tv'; tag: string }> = [
  { id: 'hot_movie', name: '热门电影', type: 'movie', tag: '热门' },
  { id: 'hot_tv', name: '热门剧集', type: 'tv', tag: '热门' },
  { id: 'cn_tv', name: '国产剧', type: 'tv', tag: '国产剧' },
  { id: 'variety', name: '热门综艺', type: 'tv', tag: '综艺' },
  { id: 'anime', name: '日本动画', type: 'tv', tag: '日本动画' },
  { id: 'us_tv', name: '美剧', type: 'tv', tag: '美剧' },
  { id: 'kr_tv', name: '韩剧', type: 'tv', tag: '韩剧' },
  { id: 'top_movie', name: '豆瓣高分', type: 'movie', tag: '豆瓣高分' },
  { id: 'scifi', name: '科幻动作', type: 'movie', tag: '科幻' },
];

const BROWSER_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

interface DoubanSubject {
  id: string;
  title: string;
  rate: string;
  cover: string;
  episodes_info?: string;
  is_new?: boolean;
}

const subjectSnapshotCache = new Map<string, DoubanSubject>();

async function fetchDoubanTagSubjects(
  type: 'movie' | 'tv',
  tag: string,
  page = 1,
  site: TvBoxSite
): Promise<VodItem[]> {
  const pageLimit = 24;
  const pageStart = (page - 1) * pageLimit;
  const u = new URL(DOUBAN_SEARCH_API);
  u.searchParams.set('type', type);
  u.searchParams.set('tag', tag);
  u.searchParams.set('sort', 'recommend');
  u.searchParams.set('page_limit', String(pageLimit));
  u.searchParams.set('page_start', String(pageStart));

  const res = await proxyFetch(u.toString(), {
    ua: BROWSER_UA,
    cacheTtl: 600,
  });
  if (!res.ok) {
    throw new Error(`豆瓣榜单请求返回 HTTP ${res.status}`);
  }
  const data = (await res.json()) as { subjects?: DoubanSubject[] };
  const subjects = data.subjects || [];

  return subjects.map((sub) => {
    const posterCover = sub.cover || '';
    subjectSnapshotCache.set(sub.id, { ...sub, cover: posterCover });
    const remarksParts: string[] = [];
    if (sub.rate) remarksParts.push(`豆瓣 ${sub.rate}`);
    if (sub.episodes_info) remarksParts.push(sub.episodes_info);
    else if (sub.is_new) remarksParts.push('新片');

    return {
      vod_id: `msearch::${sub.id}::${encodeURIComponent(sub.title)}`,
      vod_name: sub.title,
      vod_pic: posterCover,
      vod_remarks: remarksParts.join(' · ') || '热播推荐',
      vod_score: sub.rate || undefined,
      siteKey: site.key,
      siteName: site.name,
      isMetaSearch: true,
    };
  });
}

export async function doubanHome(site: TvBoxSite): Promise<HomeCategoryPayload> {
  const categories: VodCategory[] = DOUBAN_CATEGORIES.map((c) => ({
    type_id: c.id,
    type_name: c.name,
  }));

  const [movies, dramas] = await Promise.all([
    fetchDoubanTagSubjects('movie', '热门', 1, site).catch(() => []),
    fetchDoubanTagSubjects('tv', '热门', 1, site).catch(() => []),
  ]);

  // Interleave top hot dramas and movies for an authentic DouDou home wall
  const recommend: VodItem[] = [];
  const maxLen = Math.max(movies.length, dramas.length);
  for (let i = 0; i < maxLen && recommend.length < 30; i++) {
    if (dramas[i]) recommend.push(dramas[i]);
    if (movies[i]) recommend.push(movies[i]);
  }

  return { categories, recommend };
}

export async function doubanCategory(
  site: TvBoxSite,
  tid: string,
  pg = 1
): Promise<CategoryPagePayload> {
  const matched = DOUBAN_CATEGORIES.find((c) => c.id === tid) || DOUBAN_CATEGORIES[0];
  const list = await fetchDoubanTagSubjects(matched.type, matched.tag, pg, site);
  return {
    list,
    page: pg,
    pageCount: list.length >= 20 ? pg + 1 : pg,
  };
}

export function buildDoubanMetaPlaceholderDetail(site: TvBoxSite, vodId: string): VodDetail {
  const parts = vodId.split('::');
  const dbId = parts[1] || '';
  const decodedTitle = decodeURIComponent(parts[2] || vodId);
  const snap = subjectSnapshotCache.get(dbId);

  return {
    vod_id: vodId,
    vod_name: snap?.title || decodedTitle,
    vod_pic: snap?.cover || '',
    vod_score: snap?.rate || undefined,
    vod_remarks: snap?.episodes_info || undefined,
    vod_content: '',
    siteKey: site.key,
    siteName: site.name,
    playLines: [],
  };
}
