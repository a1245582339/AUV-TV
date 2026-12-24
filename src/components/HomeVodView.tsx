import React, { useState } from 'react';
import { FolderSearch, Tv, Link2, RefreshCw } from 'lucide-react';
import type { WebAccessState } from '../auth/webAccess';
import { isAggregatePanSite } from '../engine/adapters/netdiskAdapter';
import type { CloudProviderKey, TvBoxSite, VodCategory, VodItem } from '../types/tvbox';
import { cleanSiteDisplayName } from '../utils/displayClean';
import { AppDownloadGateCard } from './AppDownloadGateModal';
import { PosterCard } from './PosterCard';

interface HomeVodViewProps {
  site: TvBoxSite | null;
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
  onSelectCategory: (catId: string) => void;
  onRefresh?: () => void;
  onLoadMore: () => void;
  onSelectVod: (item: VodItem) => void;
  onSearchAggregatePan?: (keyword: string) => void;
  onOpenConfig: () => void;
  onOpenLiveConfig: () => void;
  onOpenCloudConfig: () => void;
  onOpenQrLogin: (provider: CloudProviderKey) => void;
}

export const HomeVodView: React.FC<HomeVodViewProps> = ({
  site,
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
  onSelectCategory,
  onRefresh,
  onLoadMore,
  onSelectVod,
  onSearchAggregatePan,
  onOpenConfig,
  onOpenLiveConfig,
  onOpenCloudConfig,
}) => {
  const [panSearchInput, setPanSearchInput] = useState('');
  const isAggPan = isAggregatePanSite(site);
  if (!site) {
    return (
      <section className="tv-empty-stage" data-testid="empty-shell-welcome">
        <div className="tv-empty-box">
          <h2>添加影视订阅</h2>
          <p>输入点播源或直播源地址即可开始观看</p>
          <div className="tv-row-btns">
            <button type="button" className="tv-pill-btn is-primary" onClick={onOpenConfig}>
              配置点播源
            </button>
            <button type="button" className="tv-pill-btn" onClick={onOpenLiveConfig}>
              配置直播源
            </button>
          </div>
        </div>
      </section>
    );
  }

  if (site.capability === 'netdisk' && webAccess && !webAccess.canUseWebNetdisk) {
    return (
      <section className="tv-settings-stage" data-testid="home-netdisk-gate">
        <AppDownloadGateCard webAccess={webAccess} contextLabel={site.name} />
      </section>
    );
  }

  if (site.capability === 'config') {
    return (
      <section className="tv-empty-stage" data-testid="netdisk-config-site-stage">
        <div className="tv-empty-box">
          <h2>{site.name}</h2>
          <p>管理已连接的网盘账号与个人云盘文件</p>
          <button type="button" className="tv-pill-btn is-primary" onClick={onOpenCloudConfig}>
            管理网盘账号
          </button>
        </div>
      </section>
    );
  }

  const isLandscapeGrid = site.style?.type === 'rect';

  return (
    <section className="tv-home-view" data-testid="home-vod-view">
      {!hasSubscription && (
        <div className="tv-onboarding-banner" data-testid="cold-start-guide-banner">
          <div className="tv-onboarding-text">
            <strong>豆瓣热播片单</strong>
            <span>配置你的点播源后即可点击海报全站搜索并在线播放，也可单独配置电视直播源</span>
          </div>
          <div className="tv-onboarding-actions">
            <button
              type="button"
              className="tv-pill-btn is-primary is-subtle"
              data-testid="guide-add-vod-btn"
              onClick={onOpenConfig}
            >
              <Link2 size={14} /> 配置点播源
            </button>
            <button
              type="button"
              className="tv-pill-btn is-subtle"
              data-testid="guide-add-live-btn"
              onClick={onOpenLiveConfig}
            >
              <Tv size={14} /> 配置直播源
            </button>
          </div>
        </div>
      )}

      {isAggPan && onSearchAggregatePan && (
        <form
          className="tv-pan-home-search-banner"
          data-testid="pan-home-search-bar"
          onSubmit={(e) => {
            e.preventDefault();
            const kw = panSearchInput.trim();
            if (kw) onSearchAggregatePan(kw);
          }}
        >
          <div className="tv-pan-home-search-info">
            <FolderSearch size={18} />
            <div>
              <strong>{cleanSiteDisplayName(site.name, { compact: true })} · 多网盘聚合检索</strong>
              <span>点开任意影片或直接输入片名，按「网盘列表 → 资源列表 → 播放详情」逐级筛选</span>
            </div>
          </div>
          <div className="tv-pan-home-search-form">
            <input
              type="text"
              className="tv-text-input"
              data-testid="pan-home-search-input"
              placeholder="输入片名检索夸克 / UC / 百度 / 阿里 / 123…"
              value={panSearchInput}
              onChange={(e) => setPanSearchInput(e.target.value)}
            />
            <button type="submit" className="tv-pill-btn is-primary">
              多盘检索
            </button>
          </div>
        </form>
      )}

      <div className="tv-category-strip" role="tablist" aria-label="影视分类">
        <button
          type="button"
          data-testid="cat-pill-recommend"
          className={`tv-cat-pill ${activeCategoryId === '__recommend__' ? 'is-active' : ''}`}
          onClick={() => onSelectCategory('__recommend__')}
        >
          推荐
        </button>
        {categories.map((cat) => (
          <button
            key={cat.type_id}
            type="button"
            data-testid={`cat-pill-${cat.type_name}`}
            className={`tv-cat-pill ${activeCategoryId === cat.type_id ? 'is-active' : ''}`}
            onClick={() => onSelectCategory(cat.type_id)}
          >
            {cat.type_name}
          </button>
        ))}
        {onRefresh && (
          <button
            type="button"
            className={`tv-cat-pill tv-cat-refresh-btn ${refreshing ? 'is-syncing' : ''}`}
            data-testid="home-refresh-btn"
            title={refreshing ? '正在后台同步最新片单…' : '刷新当前片单'}
            aria-label={refreshing ? '正在后台同步最新片单' : '刷新当前片单'}
            onClick={onRefresh}
            disabled={loading || refreshing}
          >
            <RefreshCw size={13} className={refreshing ? 'tv-spin-icon' : ''} />
            <span>{refreshing ? '同步中' : '刷新'}</span>
          </button>
        )}
      </div>

      {loading && items.length === 0 ? (
        <div
          className={`tv-poster-grid tv-skeleton-grid ${isLandscapeGrid ? 'is-landscape-grid' : ''}`}
          data-testid="vod-loading"
          aria-busy="true"
          aria-label="加载中"
        >
          {Array.from({ length: 12 }).map((_, idx) => (
            <div
              key={idx}
              className={`tv-poster-card tv-poster-skeleton ${isLandscapeGrid ? 'is-landscape' : ''}`}
            >
              <div className="tv-poster-frame tv-skeleton-shimmer" />
              <div className="tv-skeleton-title tv-skeleton-shimmer" />
            </div>
          ))}
        </div>
      ) : errorMsg && items.length === 0 ? (
        <div className="tv-empty-stage">
          <div className="tv-empty-box">
            <h3>{errorMsg}</h3>
            <button
              type="button"
              className="tv-pill-btn"
              onClick={() => onSelectCategory(activeCategoryId)}
            >
              重试
            </button>
          </div>
        </div>
      ) : items.length === 0 ? (
        <div className="tv-empty-stage">
          <div className="tv-empty-box">
            <h3>暂无内容</h3>
          </div>
        </div>
      ) : (
        <>
          <div
            className={`tv-poster-grid ${isLandscapeGrid ? 'is-landscape-grid' : ''}`}
            data-testid="vod-poster-grid"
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

          {hasMore && activeCategoryId !== '__recommend__' && (
            <div className="tv-loadmore-bar">
              <button
                type="button"
                className="tv-pill-btn"
                disabled={loadingMore}
                onClick={onLoadMore}
              >
                {loadingMore ? '加载中…' : '更多内容'}
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
};
