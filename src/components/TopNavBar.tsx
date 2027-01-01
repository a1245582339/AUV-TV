import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  BookOpen,
  Check,
  Coffee,
  Copy,
  Download,
  ExternalLink,
  Globe,
  History,
  Home,
  Search,
  Settings,
  Sparkles,
  Tv,
  type LucideIcon,
} from 'lucide-react';
import { trackEvent } from '../analytics/posthog';
import {
  getKoFiUrl,
  getWechatRewardQr,
  hasSponsorChannels,
  type SponsorChannelOverrides,
} from '../config/support';
import { useBackdropClose } from '../hooks/useBackdropClose';
import type { TvBoxSite } from '../types/tvbox';
import { openExternalUrl } from '../updater/desktopUpdater';
import { cleanSiteDisplayName } from '../utils/displayClean';

export type TvTab = 'vod' | 'live' | 'search' | 'ai' | 'history' | 'settings';

export const DOCS_SITE_URL = 'https://docs.auvtv.ccwu.cc';
export const CLIENT_DOWNLOAD_URL = `${DOCS_SITE_URL}/download`;
export const PRIVACY_POLICY_URL = `${DOCS_SITE_URL}/privacy`;
export const ABOUT_US_URL = `${DOCS_SITE_URL}/about`;
export const GITHUB_REPO_URL = 'https://github.com/a1245582339/AUV-TV';

export const BACKUP_DOMAINS: Array<{
  label: string;
  host: string;
  url: string;
  note: string;
}> = [
  {
    label: '主用线路',
    host: 'auvtv.bbroot.com',
    url: 'https://auvtv.bbroot.com',
    note: '推荐 · .com 线路',
  },
  {
    label: '备用线路 1',
    host: 'auvbox.bbroot.com',
    url: 'https://auvbox.bbroot.com',
    note: '.com 备用节点',
  },
  {
    label: '备用线路 2',
    host: 'auvtv.ccwu.cc',
    url: 'https://auvtv.ccwu.cc',
    note: 'Cloudflare 独立托管',
  },
  {
    label: '默认源站',
    host: 'tvbox-web-87r.pages.dev',
    url: 'https://tvbox-web-87r.pages.dev',
    note: 'Cloudflare Pages 原始地址',
  },
];

interface TopNavBarProps {
  activeTab: TvTab;
  onSelectTab: (tab: TvTab) => void;
  currentSite: TvBoxSite | null;
  totalSites: number;
  onOpenSourcePicker: () => void;
  onOpenConfigModal: () => void;
  logoUrl?: string;
  sponsorOverrides?: SponsorChannelOverrides;
  isDesktopClient?: boolean;
  showAiTab?: boolean;
  hasAvailableUpdate?: boolean;
  onOpenExternalUrl?: (url: string) => void;
}

const BASE_NAV_ITEMS: Array<{ key: TvTab; label: string; Icon: LucideIcon }> = [
  { key: 'vod', label: '首页', Icon: Home },
  { key: 'live', label: '直播', Icon: Tv },
  { key: 'search', label: '搜索', Icon: Search },
  { key: 'history', label: '历史', Icon: History },
  { key: 'settings', label: '设置', Icon: Settings },
];

const MOBILE_NAV_MEDIA_QUERY = '(max-width: 768px)';

function getInitialMobileNavViewport(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia(MOBILE_NAV_MEDIA_QUERY).matches;
}

export const TopNavBar: React.FC<TopNavBarProps> = ({
  activeTab,
  onSelectTab,
  currentSite,
  totalSites,
  onOpenSourcePicker,
  onOpenConfigModal,
  sponsorOverrides,
  isDesktopClient = false,
  showAiTab = false,
  hasAvailableUpdate = false,
  onOpenExternalUrl,
}) => {
  const [clock, setClock] = useState('');
  const [isMobileViewport, setIsMobileViewport] = useState<boolean>(getInitialMobileNavViewport);
  const [domainsModalOpen, setDomainsModalOpen] = useState(false);
  const [sponsorModalOpen, setSponsorModalOpen] = useState(false);
  const [docsModalOpen, setDocsModalOpen] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
  const closeDomainsModal = useCallback(() => setDomainsModalOpen(false), []);
  const closeSponsorModal = useCallback(() => setSponsorModalOpen(false), []);
  const closeDocsModal = useCallback(() => setDocsModalOpen(false), []);
  const domainsBackdropProps = useBackdropClose(closeDomainsModal, domainsModalOpen);
  const sponsorBackdropProps = useBackdropClose(closeSponsorModal, sponsorModalOpen);
  const docsBackdropProps = useBackdropClose(closeDocsModal, docsModalOpen);

  const koFiUrl = getKoFiUrl(sponsorOverrides?.koFiUrl);
  const wechatQr = getWechatRewardQr(sponsorOverrides?.wechatQr);
  const showSponsorEntry = hasSponsorChannels(sponsorOverrides);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const mql = window.matchMedia(MOBILE_NAV_MEDIA_QUERY);
    const syncViewport = () => setIsMobileViewport(mql.matches || window.innerWidth <= 768);
    syncViewport();
    window.addEventListener('resize', syncViewport);
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', syncViewport);
      return () => {
        window.removeEventListener('resize', syncViewport);
        mql.removeEventListener('change', syncViewport);
      };
    }
    mql.addListener(syncViewport);
    return () => {
      window.removeEventListener('resize', syncViewport);
      mql.removeListener(syncViewport);
    };
  }, []);

  useEffect(() => {
    const tick = () => {
      const now = new Date();
      setClock(
        `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`
      );
    };
    tick();
    const timer = window.setInterval(tick, 15000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!domainsModalOpen && !sponsorModalOpen && !docsModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (docsModalOpen) {
        setDocsModalOpen(false);
      } else if (sponsorModalOpen) {
        setSponsorModalOpen(false);
      } else if (domainsModalOpen) {
        setDomainsModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [domainsModalOpen, sponsorModalOpen, docsModalOpen]);

  const handleCopyDomain = (url: string) => {
    void navigator.clipboard?.writeText(url).catch(() => {});
    setCopiedUrl(url);
    window.setTimeout(() => {
      setCopiedUrl((prev) => (prev === url ? null : prev));
    }, 1800);
  };

  const handleExternalClick = (url: string) => (e: React.MouseEvent<HTMLAnchorElement>) => {
    if (!isDesktopClient) return;
    e.preventDefault();
    if (onOpenExternalUrl) {
      onOpenExternalUrl(url);
    } else {
      void openExternalUrl(url, true);
    }
  };

  const currentHost = typeof window !== 'undefined' ? window.location.hostname.toLowerCase() : '';

  const cleanSiteLabel =
    totalSites > 0 && currentSite
      ? cleanSiteDisplayName(currentSite.name, { compact: true })
      : '配置点播源';

  const navItems = React.useMemo(() => {
    if (!showAiTab) return BASE_NAV_ITEMS;
    return [
      { key: 'vod' as TvTab, label: '首页', Icon: Home },
      { key: 'live' as TvTab, label: '直播', Icon: Tv },
      { key: 'search' as TvTab, label: '搜索', Icon: Search },
      { key: 'ai' as TvTab, label: 'AI', Icon: Sparkles },
      { key: 'history' as TvTab, label: '历史', Icon: History },
      { key: 'settings' as TvTab, label: '设置', Icon: Settings },
    ];
  }, [showAiTab]);

  const navPillsElement = (
    <nav className="tv-nav-pills" aria-label="主导航">
      {navItems.map((item) => {
        const NavIcon = item.Icon;
        return (
          <button
            key={item.key}
            type="button"
            data-testid={`nav-tab-${item.key}`}
            className={`tv-nav-pill ${activeTab === item.key ? 'is-active' : ''}`}
            onClick={() => onSelectTab(item.key)}
          >
            <NavIcon
              className="tv-nav-pill-icon"
              size={18}
              strokeWidth={1.9}
              aria-hidden="true"
            />
            <span className="tv-nav-pill-label">{item.label}</span>
            {isDesktopClient && hasAvailableUpdate && item.key === 'settings' && (
              <span
                className="tv-nav-update-dot"
                data-testid="nav-settings-update-dot"
                aria-label="有可用更新"
                title="发现新版本"
              />
            )}
          </button>
        );
      })}
    </nav>
  );

  return (
    <>
      <header className="tv-topbar" data-testid="tv-topbar">
        <div className="tv-topbar-left">
          <button
            type="button"
            className="tv-brand-badge"
            onClick={() => onSelectTab('vod')}
            title="返回首页"
          >
            <img
              src="/favicon.svg?v=2"
              alt=""
              width={22}
              height={22}
              className="tv-brand-icon-img"
              aria-hidden="true"
              style={{ width: 22, height: 22, display: 'block', flexShrink: 0 }}
            />
            <span className="tv-brand-text">地道影视</span>
            <span className="tv-brand-sep" aria-hidden="true" />
            <span className="tv-brand-slogan" data-testid="brand-free-badge">
              永久免费
            </span>
          </button>

          <button
            type="button"
            className="tv-source-capsule"
            data-testid="current-source-btn"
            onClick={totalSites > 0 ? onOpenSourcePicker : onOpenConfigModal}
          >
            <span className="tv-source-dot" />
            <span className="tv-source-name">{cleanSiteLabel}</span>
            <span className="tv-source-caret">▾</span>
          </button>
        </div>

        {!isMobileViewport && navPillsElement}

        <div className="tv-topbar-right">
          {!isDesktopClient && (
            <a
              href={CLIENT_DOWNLOAD_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="tv-topbar-action-btn tv-download-client-btn"
              data-testid="topbar-download-link"
              aria-label="客户端下载"
              title="下载客户端"
              onClick={() => trackEvent('client_download_clicked', { placement: 'topbar' })}
            >
              <Download size={14} strokeWidth={2.1} />
              <span className="tv-download-btn-label">客户端下载</span>
            </a>
          )}

          {!isDesktopClient && (
            <button
              type="button"
              className="tv-topbar-action-btn tv-domains-btn"
              data-testid="backup-domains-btn"
              onClick={() => {
                setSponsorModalOpen(false);
                setDocsModalOpen(false);
                setDomainsModalOpen(true);
                trackEvent('backup_domains_opened');
              }}
              aria-label="备用域名"
              title="查看全部备用域名"
            >
              <Globe size={14} strokeWidth={2} />
              <span className="tv-domains-btn-label">备用域名</span>
            </button>
          )}

          {showSponsorEntry && (
            <button
              type="button"
              className="tv-topbar-action-btn tv-sponsor-btn"
              data-testid="sponsor-btn"
              onClick={() => {
                setDomainsModalOpen(false);
                setDocsModalOpen(false);
                setSponsorModalOpen(true);
                trackEvent('sponsor_modal_opened');
              }}
              aria-label="赞赏支持"
              title="赞赏支持"
            >
              <Coffee size={14} strokeWidth={2} />
              <span className="tv-sponsor-btn-label">赞赏</span>
            </button>
          )}

          <button
            type="button"
            className="tv-topbar-icon-btn"
            data-testid="topbar-docs-btn"
            aria-label="使用说明"
            title="使用说明"
            onClick={() => {
              setDomainsModalOpen(false);
              setSponsorModalOpen(false);
              setDocsModalOpen(true);
            }}
          >
            <BookOpen size={16} strokeWidth={1.9} />
          </button>

          <a
            href={GITHUB_REPO_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="tv-topbar-icon-btn"
            data-testid="topbar-github-link"
            aria-label="GitHub 开源仓库"
            title="GitHub 开源仓库"
            onClick={(e) => {
              trackEvent('github_link_clicked', { placement: 'topbar' });
              handleExternalClick(GITHUB_REPO_URL)(e);
            }}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="currentColor"
              aria-hidden="true"
            >
              <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
            </svg>
          </a>

          <span className="tv-clock" data-testid="tv-clock">
            {clock}
          </span>
        </div>
      </header>

      {isMobileViewport && navPillsElement}

      {!isDesktopClient &&
        domainsModalOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="tv-modal-backdrop"
            data-testid="backup-domains-modal"
            {...domainsBackdropProps}
          >
            <div
              className="tv-modal-card tv-domains-dialog"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="tv-modal-header">
                <h2 className="tv-modal-title tv-domains-title">
                  <Globe size={18} />
                  <span>备用域名</span>
                </h2>
                <button
                  type="button"
                  className="tv-icon-close-btn"
                  onClick={() => setDomainsModalOpen(false)}
                  aria-label="关闭"
                >
                  ✕
                </button>
              </div>

              <p className="tv-domains-subtitle">
                建议收藏多个备用地址，如遇个别线路波动可随时切换直连访问
              </p>

              <div className="tv-domains-list">
                {BACKUP_DOMAINS.map((item) => {
                  const isCurrent = currentHost === item.host;
                  const isCopied = copiedUrl === item.url;
                  return (
                    <div
                      key={item.url}
                      className={`tv-domain-row ${isCurrent ? 'is-current' : ''}`}
                      data-testid={`backup-domain-item-${item.host}`}
                    >
                      <div className="tv-domain-info">
                        <div className="tv-domain-head">
                          <span className="tv-domain-host">{item.host}</span>
                          {isCurrent && <span className="tv-domain-current-badge">当前</span>}
                        </div>
                        <span className="tv-domain-meta">
                          {item.label} · {item.note}
                        </span>
                      </div>

                      <div className="tv-domain-actions">
                        <button
                          type="button"
                          className="tv-pill-btn is-subtle tv-domain-copy-btn"
                          onClick={() => handleCopyDomain(item.url)}
                          title="复制链接"
                        >
                          {isCopied ? <Check size={13} /> : <Copy size={13} />}
                          <span>{isCopied ? '已复制' : '复制'}</span>
                        </button>
                        <a
                          href={item.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className={`tv-pill-btn is-subtle ${isCurrent ? '' : 'is-primary'}`}
                          onClick={() =>
                            trackEvent('backup_domain_clicked', { target_host: item.host })
                          }
                        >
                          <ExternalLink size={13} />
                          <span>访问</span>
                        </a>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="tv-domains-footer">
                <a
                  href={DOCS_SITE_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="tv-domains-docs-link"
                  onClick={() =>
                    trackEvent('docs_link_clicked', { placement: 'backup_domains_modal' })
                  }
                >
                  <BookOpen size={14} />
                  <span>使用文档中心 · docs.auvtv.ccwu.cc</span>
                  <ExternalLink size={12} />
                </a>
              </div>
            </div>
          </div>,
          document.body
        )}

      {docsModalOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="tv-modal-backdrop"
            data-testid="docs-guide-modal"
            {...docsBackdropProps}
          >
            <div
              className="tv-modal-card tv-docs-dialog"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="tv-modal-header">
                <h2 className="tv-modal-title tv-docs-title">
                  <BookOpen size={18} />
                  <span>使用说明</span>
                </h2>
                <button
                  type="button"
                  className="tv-icon-close-btn"
                  onClick={() => setDocsModalOpen(false)}
                  aria-label="关闭"
                >
                  ✕
                </button>
              </div>

              <p className="tv-docs-subtitle">
                地道影视 · AUV 不内置片源，配置订阅后即可开始观影：
              </p>

              <div className="tv-docs-steps">
                <div className="tv-docs-step-card">
                  <span className="tv-docs-step-num">01</span>
                  <div className="tv-docs-step-body">
                    <strong>配置点播源</strong>
                    <p>
                      点击顶部「配置点播源」或进入「设置」，粘贴你自备的 TVBox 单仓 / 多仓订阅链接，即可搜索并在线播放。
                    </p>
                  </div>
                </div>

                <div className="tv-docs-step-card">
                  <span className="tv-docs-step-num">02</span>
                  <div className="tv-docs-step-body">
                    <strong>独立配置电视直播源</strong>
                    <p>
                      点播源与直播源分开管理，在「直播」或「设置」中填入 M3U / TXT 直播链接，即可观看频道并自由切换线路。
                    </p>
                  </div>
                </div>

                <div className="tv-docs-step-card">
                  <span className="tv-docs-step-num">03</span>
                  <div className="tv-docs-step-body">
                    <strong>网盘 4K 满速与离线缓存（客户端专享）</strong>
                    <p>
                      安装 Mac / Windows / Linux 或安卓客户端后，在「设置 → 网盘与多端同步」扫码绑定五大网盘直连看 4K 原画，并支持离线缓存观看。
                    </p>
                  </div>
                </div>

                <div className="tv-docs-step-card">
                  <span className="tv-docs-step-num">04</span>
                  <div className="tv-docs-step-body">
                    <strong>本地保存与个人网盘多端同步</strong>
                    <p>
                      订阅与记录默认仅存本地；需要手机/电脑/电视同步时，在「设置 → 我的设备」用 6 位匹配码经个人网盘同步。
                    </p>
                  </div>
                </div>
              </div>

              <div className="tv-docs-footer">
                <a
                  href={DOCS_SITE_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="tv-pill-btn is-primary tv-docs-primary-cta"
                  data-testid="topbar-docs-link"
                  onClick={(e) => {
                    trackEvent('docs_link_clicked', { placement: 'docs_modal' });
                    handleExternalClick(DOCS_SITE_URL)(e);
                  }}
                >
                  <BookOpen size={15} />
                  <span>前往官网查看详细文档</span>
                  <ExternalLink size={14} />
                </a>

                <div className="tv-docs-sublinks">
                  <a
                    href={`${DOCS_SITE_URL}/guide/getting-started`}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={handleExternalClick(`${DOCS_SITE_URL}/guide/getting-started`)}
                  >
                    新手上手指南
                  </a>
                  <span aria-hidden="true">·</span>
                  <a
                    href={`${DOCS_SITE_URL}/download`}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={handleExternalClick(`${DOCS_SITE_URL}/download`)}
                  >
                    下载客户端
                  </a>
                  <span aria-hidden="true">·</span>
                  <a
                    href={`${DOCS_SITE_URL}/guide/faq`}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={handleExternalClick(`${DOCS_SITE_URL}/guide/faq`)}
                  >
                    常见问题
                  </a>
                </div>
              </div>
            </div>
          </div>,
          document.body
        )}

      {sponsorModalOpen &&
        showSponsorEntry &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="tv-modal-backdrop"
            data-testid="sponsor-modal"
            {...sponsorBackdropProps}
          >
            <div
              className="tv-modal-card tv-sponsor-dialog"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="tv-modal-header">
                <h2 className="tv-modal-title tv-sponsor-title">
                  <Coffee size={18} strokeWidth={2} aria-hidden="true" />
                  <span>赞赏支持</span>
                </h2>
                <button
                  type="button"
                  className="tv-icon-close-btn"
                  data-testid="sponsor-close-btn"
                  onClick={closeSponsorModal}
                  aria-label="关闭"
                >
                  ✕
                </button>
              </div>

              <p className="tv-sponsor-subtitle">
                如果地道影视帮到了你，欢迎请作者喝杯咖啡，支持项目持续维护与更新
              </p>

              <div className="tv-sponsor-body">
                {wechatQr && (
                  <div className="tv-sponsor-qr-card" data-testid="sponsor-wechat-card">
                    <div className="tv-sponsor-qr-frame">
                      <img
                        src={wechatQr}
                        alt="微信赞赏码"
                        data-testid="sponsor-wechat-qr"
                        className="tv-sponsor-qr-img"
                      />
                    </div>
                    <div className="tv-sponsor-qr-caption">
                      {isDesktopClient ? '打开微信扫一扫赞赏' : '微信扫一扫赞赏'}
                    </div>
                    {!isDesktopClient && (
                      <div className="tv-sponsor-qr-hint">手机端可长按保存图片后在微信中识别</div>
                    )}
                  </div>
                )}

                {koFiUrl && (
                  <div className="tv-sponsor-channels" data-testid="sponsor-online-channels">
                    <div className="tv-sponsor-section-label">线上赞赏通道</div>
                    <div className="tv-sponsor-channel-list">
                      <div className="tv-sponsor-channel-row" data-testid="sponsor-kofi-row">
                        <div className="tv-sponsor-channel-info">
                          <span className="tv-sponsor-channel-name">Ko-fi</span>
                          <span className="tv-sponsor-channel-meta">支持 PayPal / 信用卡</span>
                        </div>
                        <a
                          href={koFiUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="tv-pill-btn is-subtle is-primary tv-sponsor-channel-btn"
                          data-testid="sponsor-kofi-link"
                          onClick={(e) => {
                            trackEvent('sponsor_kofi_clicked');
                            handleExternalClick(koFiUrl)(e);
                          }}
                        >
                          <span>前往 Ko-fi</span>
                          <ExternalLink size={13} />
                        </a>
                      </div>
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
};
