import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BellRing,
  ChevronLeft,
  ChevronRight,
  Compass,
  FolderSearch,
  History,
  Link2,
  Play,
  RefreshCw,
  Sparkles,
  Tv,
} from 'lucide-react';
import type { WebAccessState } from '../auth/webAccess';
import { isAggregatePanSite } from '../engine/adapters/netdiskAdapter';
import { formatDurationClock } from '../player/DualCorePlayer';
import type { FollowSeriesItem } from '../storage/followStore';
import { formatPosterUrl } from '../transport/proxyClient';
import type {
  CloudProviderKey,
  TvBoxSite,
  VodCategory,
  VodItem,
  WatchHistoryItem,
} from '../types/tvbox';
import { cleanSiteDisplayName } from '../utils/displayClean';
import { AppDownloadGateCard } from './AppDownloadGateModal';
import { PosterCard } from './PosterCard';
import { PosterFallbackArtwork } from './PosterFallbackArtwork';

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
  relayHistoryList?: WatchHistoryItem[];
  followedList?: FollowSeriesItem[];
  availableSiteKeys?: ReadonlySet<string>;
  onSelectCategory: (catId: string) => void;
  onRefresh?: () => void;
  onLoadMore: () => void;
  onSelectVod: (item: VodItem) => void;
  onRelayHistoryItem?: (item: WatchHistoryItem) => void;
  onSelectFollowedItem?: (item: FollowSeriesItem) => void;
  onSearchAggregatePan?: (keyword: string) => void;
  onOpenConfig: () => void;
  onOpenLiveConfig: () => void;
  onOpenSourcePicker?: () => void;
  onOpenCloudConfig: () => void;
  onOpenQrLogin: (provider: CloudProviderKey) => void;
}

// Cool frosted-glass cinema ambient studio palette
const AMBIENT_STUDIO_PALETTE = [
  '28, 66, 128', // Deep Arctic Cobalt
  '18, 86, 98', // Glacial Teal
  '74, 42, 122', // Aurora Violet
  '34, 72, 108', // Nordic Ice Slate
  '22, 92, 78', // Boreal Emerald
  '58, 52, 114', // Midnight Indigo
  '38, 64, 92', // Frosted Titanium Blue
];

function pickAmbientRgb(seed: string): string {
  if (!seed) return AMBIENT_STUDIO_PALETTE[0];
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return AMBIENT_STUDIO_PALETTE[Math.abs(hash) % AMBIENT_STUDIO_PALETTE.length];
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
  relayHistoryList = [],
  followedList = [],
  onSelectCategory,
  onRefresh,
  onLoadMore,
  onSelectVod,
  onRelayHistoryItem,
  onSelectFollowedItem,
  onSearchAggregatePan,
  onOpenConfig,
  onOpenLiveConfig,
  onOpenSourcePicker,
  onOpenCloudConfig,
}) => {
  const [panSearchInput, setPanSearchInput] = useState('');
  const [activeSlideIdx, setActiveSlideIdx] = useState(0);
  const [heroPaused, setHeroPaused] = useState(false);
  const [failedRelayIds, setFailedRelayIds] = useState<Record<string, boolean>>({});
  const [heroArtFailed, setHeroArtFailed] = useState(false);
  const touchStartXRef = useRef<number | null>(null);
  const isAggPan = isAggregatePanSite(site);

  const heroSlides = useMemo(
    () => (activeCategoryId === '__recommend__' && !isAggPan ? items.slice(0, 6) : []),
    [activeCategoryId, isAggPan, items]
  );

  const firstSlideKey = heroSlides[0]
    ? `${heroSlides[0].siteKey}:${heroSlides[0].vod_id}`
    : '';

  useEffect(() => {
    setActiveSlideIdx(0);
  }, [site?.key, activeCategoryId, firstSlideKey]);

  useEffect(() => {
    if (heroSlides.length <= 1 || heroPaused) return;
    const timer = window.setInterval(() => {
      setActiveSlideIdx((prev) => (prev + 1) % heroSlides.length);
    }, 5500);
    return () => window.clearInterval(timer);
  }, [heroSlides.length, heroPaused]);

  const safeSlideIdx = heroSlides.length > 0 ? activeSlideIdx % heroSlides.length : 0;
  const heroItem = heroSlides[safeSlideIdx] ?? null;

  const stepHeroSlide = useCallback(
    (delta: number) => {
      if (heroSlides.length <= 1) return;
      setActiveSlideIdx((prev) => (prev + delta + heroSlides.length) % heroSlides.length);
    },
    [heroSlides.length]
  );

  const heroAmbientRgb = useMemo(
    () => pickAmbientRgb(heroItem ? `${heroItem.vod_id}:${heroItem.vod_name}` : 'auv'),
    [heroItem]
  );

  const heroPosterSrc = heroItem?.vod_pic ? formatPosterUrl(heroItem.vod_pic) : '';
  useEffect(() => {
    setHeroArtFailed(false);
  }, [heroPosterSrc]);
  const showHero = activeCategoryId === '__recommend__' && !isAggPan && heroItem !== null;
  const spotlightItems = heroSlides;
  const showPersonalShelves =
    activeCategoryId === '__recommend__' &&
    (relayHistoryList.length > 0 || followedList.length > 0);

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
    <section
      className="tv-home-view tv-cinema-home"
      data-testid="home-vod-view"
      style={{ ['--cinema-ambient-rgb' as string]: heroAmbientRgb }}
    >
      {/* Dynamic Frosted-Glass Hero Carousel Billboard */}
      {showHero && heroItem && (
        <div
          className="tv-cinema-hero"
          data-testid="cinema-hero-billboard"
          data-slide-index={safeSlideIdx}
          data-slide-count={heroSlides.length}
          onMouseEnter={() => setHeroPaused(true)}
          onMouseLeave={() => setHeroPaused(false)}
          onFocusCapture={() => setHeroPaused(true)}
          onBlurCapture={() => setHeroPaused(false)}
          onTouchStart={(e) => {
            touchStartXRef.current = e.touches[0]?.clientX ?? null;
            setHeroPaused(true);
          }}
          onTouchEnd={(e) => {
            const startX = touchStartXRef.current;
            touchStartXRef.current = null;
            const endX = e.changedTouches[0]?.clientX;
            if (startX !== null && typeof endX === 'number') {
              const dx = endX - startX;
              if (Math.abs(dx) >= 40) {
                stepHeroSlide(dx < 0 ? 1 : -1);
              }
            }
            setHeroPaused(false);
          }}
        >
          <div className="tv-cinema-hero-wash" aria-hidden="true" />
          {heroPosterSrc && (
            <div
              key={`hero-bg-${heroItem.siteKey}-${heroItem.vod_id}`}
              className="tv-cinema-hero-backdrop tv-hero-slide-fade"
              aria-hidden="true"
            >
              <img src={heroPosterSrc} alt="" referrerPolicy="no-referrer" />
            </div>
          )}

          {heroSlides.length > 1 && (
            <>
              <button
                type="button"
                className="tv-hero-nav-btn is-prev"
                data-testid="hero-carousel-prev"
                aria-label="上一张推荐"
                onClick={() => stepHeroSlide(-1)}
              >
                <ChevronLeft size={18} />
              </button>
              <button
                type="button"
                className="tv-hero-nav-btn is-next"
                data-testid="hero-carousel-next"
                aria-label="下一张推荐"
                onClick={() => stepHeroSlide(1)}
              >
                <ChevronRight size={18} />
              </button>
            </>
          )}

          <div
            key={`hero-inner-${heroItem.siteKey}-${heroItem.vod_id}`}
            className="tv-cinema-hero-inner tv-hero-slide-fade"
          >
            <div className="tv-cinema-hero-copy">
              <div className="tv-cinema-hero-kicker">
                <Sparkles size={13} />
                <span>
                  {hasSubscription
                    ? `${cleanSiteDisplayName(site.name, { compact: true })} · 精选推荐`
                    : '豆瓣热播 · 今日精选'}
                  {heroItem.vod_score ? `  ·  ★ ${heroItem.vod_score}` : ''}
                </span>
              </div>

              <h1 className="tv-cinema-hero-title">{heroItem.vod_name}</h1>

              {heroItem.vod_remarks && (
                <p className="tv-cinema-hero-meta">{heroItem.vod_remarks}</p>
              )}

              <div
                className="tv-cinema-hero-actions"
                data-testid={!hasSubscription ? 'cold-start-guide-banner' : undefined}
              >
                <button
                  type="button"
                  className="tv-cinema-btn-white"
                  onClick={() => onSelectVod(heroItem)}
                >
                  <Play size={16} fill="currentColor" />
                  <span>{hasSubscription ? '立即播放' : '全网检索'}</span>
                </button>

                {!hasSubscription ? (
                  <>
                    <button
                      type="button"
                      className="tv-cinema-btn-glass"
                      data-testid="guide-add-vod-btn"
                      onClick={onOpenConfig}
                    >
                      <Link2 size={15} />
                      <span>配置点播源</span>
                    </button>
                    <button
                      type="button"
                      className="tv-cinema-btn-glass"
                      data-testid="guide-add-live-btn"
                      onClick={onOpenLiveConfig}
                    >
                      <Tv size={15} />
                      <span>配置直播源</span>
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="tv-cinema-btn-glass"
                    onClick={() =>
                      onOpenSourcePicker ? onOpenSourcePicker() : onSelectVod(heroItem)
                    }
                  >
                    <Compass size={15} />
                    <span>切换片源</span>
                  </button>
                )}
              </div>
            </div>

            <div className="tv-cinema-hero-art" onClick={() => onSelectVod(heroItem)}>
              {heroPosterSrc && !heroArtFailed ? (
                <img
                  src={heroPosterSrc}
                  alt={heroItem.vod_name}
                  referrerPolicy="no-referrer"
                  onError={() => setHeroArtFailed(true)}
                />
              ) : (
                <PosterFallbackArtwork
                  siteKey={heroItem.siteKey}
                  siteName={heroItem.siteName || site?.name}
                  siteCapability={site?.capability}
                  siteApi={site?.api}
                  vodId={heroItem.vod_id}
                  vodName={heroItem.vod_name}
                  vodRemarks={heroItem.vod_remarks}
                />
              )}
            </div>
          </div>

          {heroSlides.length > 1 && (
            <div className="tv-hero-dots" role="tablist" aria-label="推荐轮播指示器">
              {heroSlides.map((slide, idx) => (
                <button
                  key={`hero-dot-${slide.siteKey}-${slide.vod_id}-${idx}`}
                  type="button"
                  role="tab"
                  aria-selected={idx === safeSlideIdx}
                  aria-label={`切换到第 ${idx + 1} 个推荐：${slide.vod_name}`}
                  data-testid={`hero-carousel-dot-${idx}`}
                  className={`tv-hero-dot ${idx === safeSlideIdx ? 'is-active' : ''}`}
                  onClick={() => setActiveSlideIdx(idx)}
                />
              ))}
            </div>
          )}
        </div>
      )}

      {/* Wide Spotlight Row */}
      {showHero && spotlightItems.length >= 3 && (
        <div
          className="tv-cinema-spotlight-row"
          aria-label="焦点推荐"
          onMouseEnter={() => setHeroPaused(true)}
          onMouseLeave={() => setHeroPaused(false)}
        >
          {spotlightItems.map((item, idx) => {
            const pic = item.vod_pic ? formatPosterUrl(item.vod_pic) : '';
            const isActive = idx === safeSlideIdx;
            return (
              <button
                key={`spot-${item.siteKey}-${item.vod_id}-${idx}`}
                type="button"
                className={`tv-cinema-spot-card ${isActive ? 'is-focused-hero' : ''}`}
                onMouseEnter={() => setActiveSlideIdx(idx)}
                onFocus={() => setActiveSlideIdx(idx)}
                onClick={() => onSelectVod(item)}
              >
                {pic && (
                  <img
                    src={pic}
                    alt={item.vod_name}
                    loading="lazy"
                    referrerPolicy="no-referrer"
                  />
                )}
                <div className="tv-cinema-spot-scrim" />
                {item.vod_score && (
                  <span className="tv-cinema-spot-score">★ {item.vod_score}</span>
                )}
                <span className="tv-cinema-spot-title">{item.vod_name}</span>
              </button>
            );
          })}
        </div>
      )}

      {/* Continue Watching & Followed Series Horizontal Shelves */}
      {showPersonalShelves && (
        <div className="tv-personal-shelves-wrap">
          {relayHistoryList.length > 0 && (
            <div className="tv-shelf-block" data-testid="home-continue-relay-shelf">
              <div className="tv-shelf-header">
                <div className="tv-shelf-title-row">
                  <History size={16} />
                  <h3>继续观看</h3>
                </div>
                <span className="tv-shelf-sub">点击从上次观看进度继续播放</span>
              </div>

              <div className="tv-horizontal-shelf">
                {relayHistoryList.slice(0, 14).map((h) => {
                  const pic = h.vod_pic ? formatPosterUrl(h.vod_pic) : '';
                  const siteLabel = cleanSiteDisplayName(h.siteName, { compact: true });
                  const pct =
                    h.durationSec > 10
                      ? Math.min(98, Math.max(4, Math.round((h.positionSec / h.durationSec) * 100)))
                      : 0;
                  return (
                    <button
                      key={`relay-${h.id}`}
                      type="button"
                      className="tv-relay-shelf-card"
                      data-testid={`relay-history-card-${h.vod_id}`}
                      onClick={() => {
                        if (onRelayHistoryItem) {
                          onRelayHistoryItem(h);
                        } else {
                          onSelectVod({
                            vod_id: h.vod_id,
                            vod_name: h.vod_name,
                            vod_pic: h.vod_pic,
                            siteKey: h.siteKey,
                            siteName: h.siteName,
                          });
                        }
                      }}
                    >
                      <div className="tv-relay-thumb">
                        {pic && !failedRelayIds[h.id] ? (
                          <img
                            src={pic}
                            alt={h.vod_name}
                            loading="lazy"
                            referrerPolicy="no-referrer"
                            onError={() =>
                              setFailedRelayIds((prev) => ({ ...prev, [h.id]: true }))
                            }
                          />
                        ) : (
                          <PosterFallbackArtwork
                            siteKey={h.siteKey}
                            siteName={h.siteName}
                            vodId={h.vod_id}
                            vodName={h.vod_name}
                            extraHints={[h.lineName || '']}
                            compact
                          />
                        )}
                        <div className="tv-relay-scrim" />
                        {siteLabel && <span className="tv-relay-chip">{siteLabel}</span>}
                        <span className="tv-relay-play-icon" aria-hidden="true">
                          <Play size={14} fill="currentColor" />
                        </span>
                        {pct > 0 && (
                          <div className="tv-relay-progress-track">
                            <div
                              className="tv-relay-progress-fill"
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                        )}
                      </div>
                      <div className="tv-relay-card-meta">
                        <strong className="tv-relay-card-title">{h.vod_name}</strong>
                        <span className="tv-relay-card-sub">
                          {h.episodeName || `第${h.episodeIndex + 1}集`} ·{' '}
                          {formatDurationClock(h.positionSec)}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {followedList.length > 0 && (
            <div className="tv-shelf-block" data-testid="home-followed-shelf">
              <div className="tv-shelf-header">
                <div className="tv-shelf-title-row">
                  <BellRing size={16} />
                  <h3>我的追更</h3>
                </div>
                <span className="tv-shelf-sub">自动剔除预告花絮，新集上线即时提醒</span>
              </div>

              <div className="tv-horizontal-poster-shelf">
                {followedList.slice(0, 14).map((f) => {
                  const updateBadge =
                    f.hasUnreadUpdate && f.latestEpisodeCount > 0
                      ? `更新至第${f.latestEpisodeCount}集`
                      : undefined;
                  const remarkText =
                    f.latestEpisodeCount > 0
                      ? f.latestEpisodeName || `第${f.latestEpisodeCount}集`
                      : '追更中';
                  return (
                    <div key={`follow-${f.normKey}`} className="tv-shelf-poster-slot">
                      <PosterCard
                        item={{
                          vod_id: f.lastBestVodId || `msearch::${f.title}`,
                          vod_name: f.title,
                          vod_pic: f.poster,
                          vod_remarks: remarkText,
                          siteKey: f.lastBestSiteKey || site.key,
                          siteName: f.lastBestSiteName || site.name,
                        }}
                        updateBadgeText={updateBadge}
                        showSiteBadge={!updateBadge && Boolean(f.lastBestSiteName)}
                        onSelect={() => {
                          if (onSelectFollowedItem) {
                            onSelectFollowedItem(f);
                          } else {
                            onSelectVod({
                              vod_id: f.lastBestVodId || `msearch::${f.title}`,
                              vod_name: f.title,
                              vod_pic: f.poster,
                              siteKey: f.lastBestSiteKey || site.key,
                              siteName: f.lastBestSiteName || site.name,
                            });
                          }
                        }}
                      />
                    </div>
                  );
                })}
              </div>
            </div>
          )}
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
              <strong>
                {cleanSiteDisplayName(site.name, { compact: true })} · 多网盘聚合检索
              </strong>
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
                onHover={(hovered) => {
                  if (!showHero) return;
                  const slidePos = heroSlides.findIndex(
                    (s) => s.vod_id === hovered.vod_id && s.siteKey === hovered.siteKey
                  );
                  if (slidePos >= 0) setActiveSlideIdx(slidePos);
                }}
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
