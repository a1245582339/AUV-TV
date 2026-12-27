import type { AppRouteView } from '../router/appRouter';

export const SITE_BRAND_NAME = '地道影视 · AUV';

export const DEFAULT_DOCUMENT_TITLE =
  '地道影视 · AUV — 免费 TVBox 网页版与电脑端｜在线点播・电视直播・4K网盘播放';

export interface DocumentTitleOptions {
  searchQuery?: string;
  detailTitle?: string;
}

const VIEW_TITLES: Record<AppRouteView, string> = {
  vod: DEFAULT_DOCUMENT_TITLE,
  category: `影视分类 — ${SITE_BRAND_NAME}`,
  live: `电视直播 — ${SITE_BRAND_NAME}`,
  search: `全站搜索 — ${SITE_BRAND_NAME}`,
  history: `观看历史 — ${SITE_BRAND_NAME}`,
  cloud: `个人网盘 — ${SITE_BRAND_NAME}`,
  settings: `设置与数据源 — ${SITE_BRAND_NAME}`,
  admin: `管理控制台 — ${SITE_BRAND_NAME}`,
  pan: `聚合盘资源 — ${SITE_BRAND_NAME}`,
  detail: `影片详情 — ${SITE_BRAND_NAME}`,
  play: `视频播放 — ${SITE_BRAND_NAME}`,
};

export function resolveDocumentTitle(
  view: AppRouteView,
  options: DocumentTitleOptions = {}
): string {
  if (view === 'search') {
    const query = (options.searchQuery || '').trim();
    if (query) {
      return `搜索「${query}」— ${SITE_BRAND_NAME}`;
    }
  }

  if (view === 'pan') {
    const query = (options.searchQuery || options.detailTitle || '').trim();
    if (query) {
      return `聚合盘「${query}」— ${SITE_BRAND_NAME}`;
    }
  }

  if (view === 'detail') {
    const title = (options.detailTitle || '').trim();
    if (title) {
      return `${title} — ${SITE_BRAND_NAME}`;
    }
  }

  if (view === 'play') {
    const title = (options.detailTitle || '').trim();
    if (title) {
      return `正在播放：${title} — ${SITE_BRAND_NAME}`;
    }
  }

  return VIEW_TITLES[view] || DEFAULT_DOCUMENT_TITLE;
}

export function syncDocumentTitle(
  view: AppRouteView,
  options: DocumentTitleOptions = {}
): string {
  const nextTitle = resolveDocumentTitle(view, options);
  if (typeof document !== 'undefined' && document.title !== nextTitle) {
    document.title = nextTitle;
  }
  return nextTitle;
}
