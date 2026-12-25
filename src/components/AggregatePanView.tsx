import React, { useEffect, useMemo, useState } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  FolderOpen,
  HardDrive,
  KeyRound,
  RefreshCw,
  Search,
  Sparkles,
} from 'lucide-react';
import type { WebAccessState } from '../auth/webAccess';
import { fetchAggregatePanDriveGroups } from '../engine/adapters/netdiskAdapter';
import { hasCloudCredential } from '../storage/localStore';
import { readAggregatePanCache, writeAggregatePanCache } from '../storage/pageCache';
import { formatPosterUrl } from '../transport/proxyClient';
import type {
  AggregatePanDriveGroup,
  AggregatePanResourceItem,
  CloudProviderKey,
  NetdiskCloudType,
} from '../types/tvbox';
import { cleanSiteDisplayName } from '../utils/displayClean';
import { AppDownloadGateCard } from './AppDownloadGateModal';

interface AggregatePanViewProps {
  siteKey: string;
  siteName: string;
  keyword: string;
  activeProvider?: NetdiskCloudType;
  canUseNetdisk: boolean;
  webAccess: WebAccessState;
  onSelectDrive: (provider: NetdiskCloudType) => void;
  onSelectResource: (item: AggregatePanResourceItem) => void;
  onBackToDrives: () => void;
  onBackExit: () => void;
  onSearchKeyword: (nextKeyword: string) => void;
  onOpenQrLogin: (provider: CloudProviderKey) => void;
}

type QualityFilterKey = 'all' | '4k' | 'hdr' | 'complete';

const PROVIDER_ACCENT_CLASS: Record<NetdiskCloudType, string> = {
  quark: 'is-quark',
  uc: 'is-uc',
  baidu: 'is-baidu',
  ali: 'is-ali',
  pan123: 'is-pan123',
};

const PROVIDER_SHORT_MARK: Record<NetdiskCloudType, string> = {
  quark: '夸',
  uc: 'UC',
  baidu: '度',
  ali: '阿',
  pan123: '123',
};

function is4KTitle(title: string): boolean {
  return /4k|2160[pP]|uhd/i.test(title);
}

function isHdrOrDvTitle(title: string): boolean {
  return /杜比|dovi|dolby|hdr\d*\+?|臻彩/i.test(title);
}

function isCompleteTitle(title: string): boolean {
  return /全\s*\d+\s*[集话期]|全集|完结|全[一二三四两\d]+季|合集/i.test(title);
}

function extractResourceBadges(item: AggregatePanResourceItem): Array<{ label: string; highlight?: boolean }> {
  const badges: Array<{ label: string; highlight?: boolean }> = [];
  if (is4KTitle(item.title)) {
    badges.push({ label: '4K', highlight: true });
  } else if (/1080[pP]|蓝光|bluray/i.test(item.title)) {
    badges.push({ label: '1080P' });
  }
  if (/杜比视界|dovi/i.test(item.title)) {
    badges.push({ label: '杜比视界', highlight: true });
  } else if (/hdr\d*\+?|臻彩/i.test(item.title)) {
    badges.push({ label: 'HDR', highlight: true });
  }
  if (/60帧|60fps/i.test(item.title)) {
    badges.push({ label: '60帧' });
  }
  if (/原盘|remux/i.test(item.title)) {
    badges.push({ label: '原盘' });
  }
  if (isCompleteTitle(item.title)) {
    badges.push({ label: '全集' });
  }
  if (item.passcode) {
    badges.push({ label: `码:${item.passcode}` });
  }
  return badges.slice(0, 4);
}

function formatShareDate(raw?: string): string {
  if (!raw) return '';
  const m = raw.match(/(\d{4}-\d{2}-\d{2})/);
  return m ? m[1] : raw.slice(0, 10);
}

export const AggregatePanView: React.FC<AggregatePanViewProps> = ({
  siteKey,
  siteName,
  keyword,
  activeProvider,
  canUseNetdisk,
  webAccess,
  onSelectDrive,
  onSelectResource,
  onBackToDrives,
  onBackExit,
  onSearchKeyword,
  onOpenQrLogin,
}) => {
  const [drives, setDrives] = useState<AggregatePanDriveGroup[]>(() => {
    const cached = canUseNetdisk ? readAggregatePanCache(keyword) : null;
    return cached?.data || [];
  });
  const [loading, setLoading] = useState<boolean>(() => {
    if (!canUseNetdisk || !keyword.trim()) return false;
    const cached = readAggregatePanCache(keyword);
    return !(cached && cached.data.length > 0);
  });
  const [refreshing, setRefreshing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [searchInput, setSearchInput] = useState(keyword);
  const [qualityFilter, setQualityFilter] = useState<QualityFilterKey>('all');
  const [textFilter, setTextFilter] = useState('');
  const [, setCredsRevision] = useState(0);

  useEffect(() => {
    setSearchInput(keyword);
  }, [keyword]);

  useEffect(() => {
    setQualityFilter('all');
    setTextFilter('');
  }, [activeProvider, keyword]);

  useEffect(() => {
    const onCredsUpdated = () => setCredsRevision((v) => v + 1);
    window.addEventListener('tvbox-cloud-creds-updated', onCredsUpdated);
    return () => window.removeEventListener('tvbox-cloud-creds-updated', onCredsUpdated);
  }, []);

  useEffect(() => {
    if (!canUseNetdisk) {
      setLoading(false);
      setRefreshing(false);
      return;
    }
    const cleanKw = keyword.trim();
    if (!cleanKw) {
      setDrives([]);
      setLoading(false);
      setRefreshing(false);
      return;
    }

    const cached = readAggregatePanCache(cleanKw);
    const hasCached = Boolean(cached && cached.data.length > 0);
    if (hasCached && cached) {
      setDrives(cached.data);
      setErrorMsg(null);
      setLoading(false);
      if (cached.isFresh && reloadNonce === 0) {
        setRefreshing(false);
        return;
      }
    }

    let cancelled = false;
    const ac = new AbortController();
    if (hasCached) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setErrorMsg(null);

    fetchAggregatePanDriveGroups(cleanKw, ac.signal)
      .then((groups) => {
        if (cancelled) return;
        setDrives(groups);
        if (groups.length > 0) {
          writeAggregatePanCache(cleanKw, groups);
        }
        setLoading(false);
        setRefreshing(false);
      })
      .catch((err) => {
        if (cancelled || ac.signal.aborted) return;
        if (!hasCached) {
          setErrorMsg(err instanceof Error ? err.message : '聚合网盘检索失败，请重试');
          setDrives([]);
        }
        setLoading(false);
        setRefreshing(false);
      });

    return () => {
      cancelled = true;
      ac.abort();
    };
  }, [canUseNetdisk, keyword, reloadNonce]);

  const totalResources = useMemo(
    () => drives.reduce((sum, g) => sum + g.items.length, 0),
    [drives]
  );

  const activeGroup = useMemo(
    () => (activeProvider ? drives.find((g) => g.provider === activeProvider) || null : null),
    [activeProvider, drives]
  );

  const activeDriveStats = useMemo(() => {
    const list = activeGroup?.items || [];
    return {
      all: list.length,
      fourK: list.filter((it) => is4KTitle(it.title)).length,
      hdr: list.filter((it) => isHdrOrDvTitle(it.title)).length,
      complete: list.filter((it) => isCompleteTitle(it.title)).length,
    };
  }, [activeGroup]);

  const filteredResources = useMemo(() => {
    const list = activeGroup?.items || [];
    const q = textFilter.trim().toLowerCase();
    return list.filter((item) => {
      if (qualityFilter === '4k' && !is4KTitle(item.title)) return false;
      if (qualityFilter === 'hdr' && !isHdrOrDvTitle(item.title)) return false;
      if (qualityFilter === 'complete' && !isCompleteTitle(item.title)) return false;
      if (q && !item.title.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [activeGroup, qualityFilter, textFilter]);

  if (!canUseNetdisk) {
    return (
      <section className="tv-settings-stage" data-testid="pan-netdisk-gate">
        <AppDownloadGateCard webAccess={webAccess} contextLabel={keyword || siteName} />
      </section>
    );
  }

  const cleanSite = cleanSiteDisplayName(siteName || siteKey, { compact: true }) || '聚合盘';

  return (
    <section className="tv-pan-page" data-testid="aggregate-pan-view">
      <div className="tv-pan-container">
        <div className="tv-pan-header-card">
          <div className="tv-pan-nav-row">
            <button
              type="button"
              className="tv-pill-btn is-ghost"
              data-testid={activeProvider ? 'pan-back-to-drives-btn' : 'pan-back-btn'}
              onClick={activeProvider ? onBackToDrives : onBackExit}
            >
              <ChevronLeft size={16} />
              <span>{activeProvider ? '返回网盘列表' : '返回'}</span>
            </button>

            <nav className="tv-pan-breadcrumb" aria-label="聚合盘路径">
              <span className="tv-pan-crumb-site">{cleanSite}</span>
              <ChevronRight size={14} className="tv-pan-crumb-sep" />
              {activeProvider ? (
                <>
                  <button
                    type="button"
                    className="tv-pan-crumb-link"
                    onClick={onBackToDrives}
                  >
                    {keyword}
                  </button>
                  <ChevronRight size={14} className="tv-pan-crumb-sep" />
                  <span className="tv-pan-crumb-current">
                    {activeGroup?.brandName || activeProvider}
                  </span>
                </>
              ) : (
                <span className="tv-pan-crumb-current">{keyword}</span>
              )}
            </nav>
          </div>

          <div className="tv-pan-hero-row">
            <div className="tv-pan-title-block">
              <h1 className="tv-pan-title" data-testid="pan-page-title">
                {activeProvider && activeGroup
                  ? `${activeGroup.brandName} · ${keyword}`
                  : `${keyword}`}
              </h1>
              <p className="tv-pan-subtitle">
                {loading
                  ? '正在聚合检索各大网盘资源…'
                  : activeProvider && activeGroup
                    ? `共 ${activeGroup.items.length} 条可解析资源 · 点击任意资源进入播放详情${refreshing ? '（后台同步中…）' : ''}`
                    : drives.length > 0
                      ? `共找到 ${drives.length} 个网盘、${totalResources} 条资源 · 先选择网盘，再挑选资源进入播放详情${refreshing ? '（后台同步中…）' : ''}`
                      : '暂未检索到可用网盘资源，可尝试缩短或调整片名重新检索'}
              </p>
            </div>

            {!activeProvider ? (
              <form
                className="tv-pan-inline-search"
                onSubmit={(e) => {
                  e.preventDefault();
                  const next = searchInput.trim();
                  if (next && next !== keyword) {
                    onSearchKeyword(next);
                  } else if (next) {
                    setReloadNonce((n) => n + 1);
                  }
                }}
              >
                <Search size={15} className="tv-pan-search-icon" />
                <input
                  type="text"
                  className="tv-text-input tv-pan-search-input"
                  data-testid="pan-keyword-input"
                  placeholder="在聚合盘中搜索其他片名…"
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                />
                <button type="submit" className="tv-pill-btn is-primary is-subtle">
                  检索
                </button>
              </form>
            ) : (
              activeGroup &&
              activeGroup.provider !== 'pan123' && (
                <div className="tv-pan-drive-auth-bar">
                  {hasCloudCredential(activeGroup.provider) ? (
                    <span className="tv-pan-auth-badge is-authed">
                      ● {activeGroup.brandName}已登录
                    </span>
                  ) : (
                    <button
                      type="button"
                      className="tv-pill-btn is-primary is-subtle"
                      data-testid="pan-header-qr-login-btn"
                      onClick={() => onOpenQrLogin(activeGroup.provider)}
                    >
                      <KeyRound size={14} /> 扫码登录{activeGroup.brandName}
                    </button>
                  )}
                </div>
              )
            )}
          </div>
        </div>

        {loading ? (
          <div className="tv-loading-stage" data-testid="pan-loading">
            <div className="tv-spinner" />
            <span>正在聚合检索各大网盘…</span>
          </div>
        ) : errorMsg ? (
          <div className="tv-empty-stage">
            <div className="tv-empty-box">
              <h3>{errorMsg}</h3>
              <button
                type="button"
                className="tv-pill-btn is-primary"
                onClick={() => setReloadNonce((n) => n + 1)}
              >
                <RefreshCw size={14} /> 重新检索
              </button>
            </div>
          </div>
        ) : drives.length === 0 ? (
          <div className="tv-empty-stage" data-testid="pan-empty-state">
            <div className="tv-empty-box">
              <FolderOpen size={28} />
              <h3>暂未找到「{keyword}」的网盘资源</h3>
              <p>可去掉年份或副标题后重新检索，或返回使用其他资源站搜索</p>
              <div className="tv-row-btns">
                <button
                  type="button"
                  className="tv-pill-btn is-primary"
                  onClick={() => setReloadNonce((n) => n + 1)}
                >
                  <RefreshCw size={14} /> 重试
                </button>
                <button type="button" className="tv-pill-btn" onClick={onBackExit}>
                  返回
                </button>
              </div>
            </div>
          </div>
        ) : !activeProvider ? (
          /* Level 1: 多个盘的列表 */
          <div className="tv-pan-drive-list" data-testid="pan-drive-list">
            {drives.map((group) => {
              const fourKCount = group.items.filter((it) => is4KTitle(it.title)).length;
              const hdrCount = group.items.filter((it) => isHdrOrDvTitle(it.title)).length;
              const isAuthed =
                group.provider === 'pan123' || hasCloudCredential(group.provider);
              const sampleTitle = group.items[0]?.title || '';

              return (
                <div
                  key={group.provider}
                  role="button"
                  tabIndex={0}
                  data-testid={`pan-drive-card-${group.provider}`}
                  className="tv-pan-drive-card"
                  onClick={() => onSelectDrive(group.provider)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelectDrive(group.provider);
                    }
                  }}
                >
                  <div className="tv-pan-drive-left">
                    <div
                      className={`tv-pan-drive-emblem ${PROVIDER_ACCENT_CLASS[group.provider]}`}
                      aria-hidden="true"
                    >
                      <span>{PROVIDER_SHORT_MARK[group.provider]}</span>
                    </div>
                    <div className="tv-pan-drive-info">
                      <div className="tv-pan-drive-name-row">
                        <strong className="tv-pan-drive-name">{group.brandName}</strong>
                        <span className="tv-pan-drive-alias">{group.alias}</span>
                        <span className="tv-pan-drive-count-pill">
                          {group.items.length} 条资源
                        </span>
                      </div>
                      <div className="tv-pan-drive-meta-row">
                        {fourKCount > 0 && (
                          <span className="tv-pan-spec-chip is-crystal">
                            <Sparkles size={11} /> 4K ×{fourKCount}
                          </span>
                        )}
                        {hdrCount > 0 && (
                          <span className="tv-pan-spec-chip is-crystal">HDR / 杜比 ×{hdrCount}</span>
                        )}
                        {sampleTitle && (
                          <span className="tv-pan-drive-preview" title={sampleTitle}>
                            {sampleTitle}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  <div className="tv-pan-drive-right">
                    {group.provider === 'pan123' ? (
                      <span className="tv-pan-auth-badge is-authed">免登直连</span>
                    ) : isAuthed ? (
                      <span className="tv-pan-auth-badge is-authed">已登录</span>
                    ) : (
                      <button
                        type="button"
                        className="tv-pill-btn is-subtle tv-pan-qr-mini-btn"
                        data-testid={`pan-drive-login-${group.provider}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenQrLogin(group.provider);
                        }}
                      >
                        扫码登录
                      </button>
                    )}
                    <ChevronRight size={18} className="tv-pan-row-chevron" />
                  </div>
                </div>
              );
            })}
          </div>
        ) : !activeGroup ? (
          <div className="tv-empty-stage">
            <div className="tv-empty-box">
              <HardDrive size={26} />
              <h3>该网盘下暂无匹配资源</h3>
              <button type="button" className="tv-pill-btn is-primary" onClick={onBackToDrives}>
                返回网盘列表
              </button>
            </div>
          </div>
        ) : (
          /* Level 2: 单个网盘下的资源列表 */
          <div className="tv-pan-resources-panel" data-testid="pan-resource-panel">
            <div className="tv-pan-filter-bar">
              <div className="tv-pan-filter-pills">
                <button
                  type="button"
                  className={`tv-pill-btn is-subtle ${qualityFilter === 'all' ? 'is-active' : ''}`}
                  onClick={() => setQualityFilter('all')}
                >
                  全部 ({activeDriveStats.all})
                </button>
                {activeDriveStats.fourK > 0 && (
                  <button
                    type="button"
                    className={`tv-pill-btn is-subtle ${qualityFilter === '4k' ? 'is-active' : ''}`}
                    onClick={() => setQualityFilter('4k')}
                  >
                    4K 原画 ({activeDriveStats.fourK})
                  </button>
                )}
                {activeDriveStats.hdr > 0 && (
                  <button
                    type="button"
                    className={`tv-pill-btn is-subtle ${qualityFilter === 'hdr' ? 'is-active' : ''}`}
                    onClick={() => setQualityFilter('hdr')}
                  >
                    HDR · 杜比 ({activeDriveStats.hdr})
                  </button>
                )}
                {activeDriveStats.complete > 0 && (
                  <button
                    type="button"
                    className={`tv-pill-btn is-subtle ${qualityFilter === 'complete' ? 'is-active' : ''}`}
                    onClick={() => setQualityFilter('complete')}
                  >
                    全集 ({activeDriveStats.complete})
                  </button>
                )}
              </div>

              {activeGroup.items.length > 6 && (
                <input
                  type="text"
                  className="tv-text-input is-compact tv-pan-filter-input"
                  data-testid="pan-resource-filter-input"
                  placeholder="筛选标题、季数、画质…"
                  value={textFilter}
                  onChange={(e) => setTextFilter(e.target.value)}
                />
              )}
            </div>

            {filteredResources.length === 0 ? (
              <div className="tv-empty-stage">
                <div className="tv-empty-box">
                  <h3>当前筛选条件下无匹配资源</h3>
                  <button
                    type="button"
                    className="tv-pill-btn"
                    onClick={() => {
                      setQualityFilter('all');
                      setTextFilter('');
                    }}
                  >
                    重置筛选
                  </button>
                </div>
              </div>
            ) : (
              <div className="tv-pan-resource-list" data-testid="pan-resource-list">
                {filteredResources.map((item, idx) => {
                  const badges = extractResourceBadges(item);
                  const dateLabel = formatShareDate(item.datetime);
                  const thumbSrc = item.pic ? formatPosterUrl(item.pic) : '';
                  return (
                    <button
                      key={`${item.url}-${idx}`}
                      type="button"
                      data-testid={`pan-resource-row-${idx}`}
                      className="tv-pan-resource-row"
                      onClick={() => onSelectResource(item)}
                    >
                      <div className="tv-pan-resource-index">
                        {thumbSrc ? (
                          <img
                            src={thumbSrc}
                            alt=""
                            loading="lazy"
                            referrerPolicy="no-referrer"
                            className="tv-pan-resource-thumb"
                            onError={(e) => {
                              e.currentTarget.style.display = 'none';
                            }}
                          />
                        ) : null}
                        <span>{String(idx + 1).padStart(2, '0')}</span>
                      </div>

                      <div className="tv-pan-resource-body">
                        <div className="tv-pan-resource-title" title={item.title}>
                          {item.title}
                        </div>
                        <div className="tv-pan-resource-tags">
                          <span
                            className={`tv-pan-provider-tag ${PROVIDER_ACCENT_CLASS[item.provider]}`}
                          >
                            {activeGroup.alias}
                          </span>
                          {badges.map((b) => (
                            <span
                              key={b.label}
                              className={`tv-pan-spec-chip ${b.highlight ? 'is-crystal' : ''}`}
                            >
                              {b.label}
                            </span>
                          ))}
                          {dateLabel && <span className="tv-pan-date-chip">{dateLabel}</span>}
                        </div>
                      </div>

                      <ChevronRight size={17} className="tv-pan-row-chevron" />
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
};
