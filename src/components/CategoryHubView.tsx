import React, { useEffect, useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Compass,
  LayoutGrid,
  Link2,
  RefreshCw,
} from 'lucide-react';
import type { WebAccessState } from '../auth/webAccess';
import { isAggregatePanSite } from '../engine/adapters/netdiskAdapter';
import type { TvBoxSite, VodCategory, VodItem } from '../types/tvbox';
import { cleanSiteDisplayName } from '../utils/displayClean';
import { AppDownloadGateCard } from './AppDownloadGateModal';
import { PosterCard } from './PosterCard';

interface CategoryHubViewProps {
  site: TvBoxSite;
  siteOptions: TvBoxSite[];
  hiddenDeadCount: number;
  hasSubscription: boolean;
  categories: VodCategory[];
  activeCategoryId: string;
  items: VodItem[];
  loading: boolean;
  refreshing?: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  errorMsg: string | null;
  webAccess?: WebAccessState;
  onSelectSite: (site: TvBoxSite) => void;
  onSelectCategory: (catId: string) => void;
  onRefresh: () => void;
  onLoadMore: () => void;
  onSelectVod: (item: VodItem) => void;
  onOpenSourcePicker: () => void;
  onOpenConfig: () => void;
}

const DESKTOP_VISIBLE_CAT_CAP = 16;

export const CategoryHubView: React.FC<CategoryHubViewProps> = ({
  site,
  siteOptions,
  hiddenDeadCount,
  hasSubscription,
  categories,
  activeCategoryId,
  items,
  loading,
  refreshing = false,
  loadingMore,
  hasMore,
  errorMsg,
  webAccess,
  onSelectSite,
  onSelectCategory,
  onRefresh,
  onLoadMore,
  onSelectVod,
  onOpenSourcePicker,
  onOpenConfig,
}) => {
  const [categoriesExpanded, setCategoriesExpanded] = useState(false);

  useEffect(() => {
    setCategoriesExpanded(false);
  }, [site.key]);

  const activeCategoryName = useMemo(() => {
    const found = categories.find((c) => c.type_id === activeCategoryId);
    return found?.type_name || '全部内容';
  }, [activeCategoryId, categories]);

  const activeSiteDisplayName = useMemo(
    () => cleanSiteDisplayName(site.name, { compact: true }) || site.name,
    [site.name]
  );

  const isLockedNetdisk =
    site.capability === 'netdisk' && Boolean(webAccess && !webAccess.canUseWebNetdisk);
  const isLandscapeGrid = site.style?.type === 'rect';

  const hasDesktopOverflow = categories.length > DESKTOP_VISIBLE_CAT_CAP;
  const hasMobileOverflow = categories.length > 6;
  const visibleCategories =
    categoriesExpanded || !hasDesktopOverflow
      ? categories
      : categories.slice(0, DESKTOP_VISIBLE_CAT_CAP);

  const activeCategoryHiddenByCollapse =
    !categoriesExpanded &&
    hasDesktopOverflow &&
    Boolean(activeCategoryId) &&
    !visibleCategories.some((c) => c.type_id === activeCategoryId);

  const displayCategories = useMemo(() => {
    if (!activeCategoryHiddenByCollapse) return visibleCategories;
    const activeObj = categories.find((c) => c.type_id === activeCategoryId);
    return activeObj ? [...visibleCategories, activeObj] : visibleCategories;
  }, [activeCategoryHiddenByCollapse, activeCategoryId, categories, visibleCategories]);

  return (
    <section className="tv-category-hub" data-testid="category-hub-view">
      {/* Header Bar */}
      <div className="tv-cat-hub-header">
        <div className="tv-cat-hub-title-group">
          <div className="tv-cat-hub-title-row">
            <LayoutGrid size={20} className="tv-cat-hub-icon" aria-hidden="true" />
            <h1 className="tv-cat-hub-title">分类</h1>
            <span className="tv-cat-hub-site-chip" data-testid="category-active-site-chip">
              {activeSiteDisplayName}
            </span>
            {categories.length > 0 && (
              <span className="tv-count-chip" data-testid="category-total-count">
                {categories.length} 个分类
              </span>
            )}
          </div>
        </div>

        <div className="tv-cat-hub-actions">
          {hasSubscription ? (
            <button
              type="button"
              className="tv-pill-btn is-subtle"
              data-testid="category-open-source-picker-btn"
              onClick={onOpenSourcePicker}
            >
              <Compass size={14} />
              <span>
                全部站点
                {siteOptions.length > 1 ? ` (${siteOptions.length})` : ''}
              </span>
            </button>
          ) : (
            <button
              type="button"
              className="tv-pill-btn is-primary"
              data-testid="category-config-sub-btn"
              onClick={onOpenConfig}
            >
              <Link2 size={14} />
              <span>配置订阅源</span>
            </button>
          )}

          <button
            type="button"
            className={`tv-pill-btn is-subtle ${refreshing ? 'is-syncing' : ''}`}
            data-testid="category-refresh-btn"
            onClick={onRefresh}
            disabled={loading || refreshing}
          >
            <RefreshCw size={14} className={refreshing ? 'tv-spin-icon' : ''} />
            <span>{refreshing ? '同步中' : '刷新'}</span>
          </button>
        </div>
      </div>

      {/* Subscription Source Site Strip (when subscription has multiple healthy sites) */}
      {siteOptions.length > 1 && (
        <div
          className="tv-cat-site-strip"
          role="tablist"
          aria-label="订阅源片源切换"
          data-testid="category-site-strip"
        >
          {siteOptions.slice(0, 18).map((opt) => {
            const isSelected = opt.key === site.key;
            const locked =
              opt.capability === 'netdisk' && Boolean(webAccess && !webAccess.canUseWebNetdisk);
            const label = cleanSiteDisplayName(opt.name, { compact: true }) || opt.name;
            return (
              <button
                key={opt.key}
                type="button"
                role="tab"
                aria-selected={isSelected}
                data-testid={`category-site-pill-${opt.key}`}
                className={`tv-cat-site-pill ${isSelected ? 'is-active' : ''} ${
                  locked ? 'is-client-only' : ''
                }`}
                onClick={() => onSelectSite(opt)}
              >
                <span>{label}</span>
                {opt.capability === 'netdisk' && (
                  <span className="tv-cat-site-tag">
                    {locked ? '客户端' : isAggregatePanSite(opt) ? '聚合盘' : '网盘'}
                  </span>
                )}
              </button>
            );
          })}
          {siteOptions.length > 18 && (
            <button
              type="button"
              className="tv-cat-site-pill tv-cat-site-more"
              onClick={onOpenSourcePicker}
            >
              更多 ({siteOptions.length - 18}+)
            </button>
          )}
          {hiddenDeadCount > 0 && (
            <button
              type="button"
              className="tv-cat-site-pill tv-cat-site-muted"
              onClick={onOpenSourcePicker}
              title="查看或恢复已自动隐藏的不可用站点"
            >
              已过滤 {hiddenDeadCount} 个不可用
            </button>
          )}
        </div>
      )}

      {/* Video Categories Panel */}
      {isLockedNetdisk ? (
        <div className="tv-cat-gate-wrap" data-testid="category-netdisk-gate">
          <AppDownloadGateCard webAccess={webAccess!} contextLabel={activeSiteDisplayName} />
        </div>
      ) : (
        <>
          <div className="tv-cat-panel" data-testid="category-pills-panel">
            <div className="tv-cat-panel-head">
              <span className="tv-cat-panel-label">视频分类</span>
              {hasMobileOverflow && (
                <button
                  type="button"
                  className={`tv-cat-expand-btn ${!hasDesktopOverflow ? 'is-mobile-only' : ''}`}
                  data-testid="category-expand-toggle"
                  onClick={() => setCategoriesExpanded((v) => !v)}
                >
                  <span>
                    {categoriesExpanded ? '收起分类' : `展开全部 (${categories.length})`}
                  </span>
                  {categoriesExpanded ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                </button>
              )}
            </div>

            {categories.length > 0 ? (
              <div
                className={`tv-cat-chips-grid ${categoriesExpanded ? 'is-expanded' : ''}`}
                role="tablist"
                aria-label="视频分类"
              >
                {displayCategories.map((cat) => {
                  const isActive = cat.type_id === activeCategoryId;
                  return (
                    <button
                      key={cat.type_id}
                      type="button"
                      role="tab"
                      aria-selected={isActive}
                      data-testid={`category-hub-pill-${cat.type_id}`}
                      className={`tv-cat-pill ${isActive ? 'is-active' : ''}`}
                      onClick={() => onSelectCategory(cat.type_id)}
                    >
                      {cat.type_name}
                    </button>
                  );
                })}
              </div>
            ) : loading ? (
              <div className="tv-cat-chips-skeleton" aria-busy="true">
                {Array.from({ length: 8 }).map((_, idx) => (
                  <div key={idx} className="tv-cat-pill-skeleton tv-skeleton-shimmer" />
                ))}
              </div>
            ) : (
              <p className="tv-cat-empty-hint">当前站点暂未返回分类列表，可尝试切换其他站点</p>
            )}
          </div>

          {/* Active Category Section Meta */}
          <div className="tv-cat-wall-bar">
            <div className="tv-cat-wall-heading">
              <h2>{activeCategoryName}</h2>
              {items.length > 0 && (
                <span className="tv-cat-wall-count">已加载 {items.length} 部</span>
              )}
            </div>
            {refreshing && <span className="tv-cat-sync-hint">后台同步最新片单…</span>}
          </div>

          {/* Poster Wall */}
          {loading && items.length === 0 ? (
            <div
              className={`tv-poster-grid tv-skeleton-grid ${
                isLandscapeGrid ? 'is-landscape-grid' : ''
              }`}
              data-testid="category-loading"
              aria-busy="true"
              aria-label="加载中"
            >
              {Array.from({ length: 12 }).map((_, idx) => (
                <div
                  key={idx}
                  className={`tv-poster-card tv-poster-skeleton ${
                    isLandscapeGrid ? 'is-landscape' : ''
                  }`}
                >
                  <div className="tv-poster-frame tv-skeleton-shimmer" />
                  <div className="tv-skeleton-title tv-skeleton-shimmer" />
                </div>
              ))}
            </div>
          ) : errorMsg && items.length === 0 ? (
            <div className="tv-empty-stage" data-testid="category-error-state">
              <div className="tv-empty-box">
                <h3>{errorMsg}</h3>
                <button type="button" className="tv-pill-btn is-primary" onClick={onRefresh}>
                  重新加载
                </button>
              </div>
            </div>
          ) : items.length === 0 ? (
            <div className="tv-empty-stage" data-testid="category-empty-state">
              <div className="tv-empty-box">
                <h3>当前分类暂无内容</h3>
                <div className="tv-row-btns">
                  <button type="button" className="tv-pill-btn" onClick={onRefresh}>
                    刷新重试
                  </button>
                  {hasSubscription && siteOptions.length > 1 && (
                    <button
                      type="button"
                      className="tv-pill-btn is-primary"
                      onClick={onOpenSourcePicker}
                    >
                      切换其他站点
                    </button>
                  )}
                </div>
              </div>
            </div>
          ) : (
            <>
              <div
                className={`tv-poster-grid ${isLandscapeGrid ? 'is-landscape-grid' : ''}`}
                data-testid="category-poster-grid"
              >
                {items.map((item, idx) => (
                  <PosterCard
                    key={`${item.siteKey}-${item.vod_id}-${idx}`}
                    item={item}
                    siteStyle={site.style}
                    onSelect={onSelectVod}
                  />
                ))}
              </div>

              {hasMore && (
                <div className="tv-loadmore-bar">
                  <button
                    type="button"
                    className="tv-pill-btn"
                    data-testid="category-load-more-btn"
                    disabled={loadingMore}
                    onClick={onLoadMore}
                  >
                    {loadingMore ? '加载中…' : '加载更多'}
                  </button>
                </div>
              )}
            </>
          )}
        </>
      )}
    </section>
  );
};
