import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  BookOpen,
  Check,
  Cloud,
  Coffee,
  Copy,
  ExternalLink,
  Globe,
  History,
  Home,
  Search,
  Settings,
  Tv,
  type LucideIcon,
} from 'lucide-react';
import { getBuyMeACoffeeUrl } from '../config/support';
import { useBackdropClose } from '../hooks/useBackdropClose';
import type { TvBoxSite } from '../types/tvbox';
import { cleanSiteDisplayName } from '../utils/displayClean';

export type TvTab = 'vod' | 'live' | 'search' | 'history' | 'cloud' | 'settings';

export const DOCS_SITE_URL = 'https://docs.auvtv.ccwu.cc';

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
  supportUrl?: string;
}

const NAV_ITEMS: Array<{ key: TvTab; label: string; Icon: LucideIcon }> = [
  { key: 'vod', label: '首页', Icon: Home },
  { key: 'live', label: '直播', Icon: Tv },
  { key: 'search', label: '搜索', Icon: Search },
  { key: 'history', label: '历史', Icon: History },
  { key: 'cloud', label: '网盘', Icon: Cloud },
  { key: 'settings', label: '设置', Icon: Settings },
];

export const TopNavBar: React.FC<TopNavBarProps> = ({
  activeTab,
  onSelectTab,
  currentSite,
  totalSites,
  onOpenSourcePicker,
  onOpenConfigModal,
  supportUrl,
}) => {
  const [clock, setClock] = useState('');
  const [domainsModalOpen, setDomainsModalOpen] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);
  const closeDomainsModal = useCallback(() => setDomainsModalOpen(false), []);
  const domainsBackdropProps = useBackdropClose(closeDomainsModal, domainsModalOpen);
  const coffeeUrl = getBuyMeACoffeeUrl(supportUrl);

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
    if (!domainsModalOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setDomainsModalOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [domainsModalOpen]);

  const handleCopyDomain = (url: string) => {
    void navigator.clipboard?.writeText(url).catch(() => {});
    setCopiedUrl(url);
    window.setTimeout(() => {
      setCopiedUrl((prev) => (prev === url ? null : prev));
    }, 1800);
  };

  const currentHost = typeof window !== 'undefined' ? window.location.hostname.toLowerCase() : '';

  const cleanSiteLabel =
    totalSites > 0 && currentSite
      ? cleanSiteDisplayName(currentSite.name, { compact: true })
      : '配置点播源';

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
            <span className="tv-brand-icon">▶</span>
            <span className="tv-brand-text">
              地道影视<span className="tv-brand-en">AUV</span>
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

        <nav className="tv-nav-pills" aria-label="主导航">
          {NAV_ITEMS.map((item) => {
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
              </button>
            );
          })}
        </nav>

        <div className="tv-topbar-right">
          <button
            type="button"
            className="tv-topbar-action-btn"
            data-testid="backup-domains-btn"
            onClick={() => setDomainsModalOpen(true)}
            title="查看全部备用域名"
          >
            <Globe size={14} strokeWidth={2} />
            <span>备用域名</span>
          </button>

          <a
            href={DOCS_SITE_URL}
            target="_blank"
            rel="noopener noreferrer"
            className="tv-topbar-icon-btn"
            data-testid="topbar-docs-link"
            aria-label="使用文档"
            title="使用文档 (docs.auvtv.ccwu.cc)"
          >
            <BookOpen size={16} strokeWidth={1.9} />
          </a>

          {coffeeUrl && (
            <a
              href={coffeeUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="tv-topbar-icon-btn tv-coffee-icon-btn"
              data-testid="topbar-coffee-link"
              aria-label="请喝杯咖啡 / Buy Me a Coffee"
              title="请喝杯咖啡 / Buy Me a Coffee"
            >
              <Coffee size={16} strokeWidth={1.9} />
            </a>
          )}

          <span className="tv-clock" data-testid="tv-clock">
            {clock}
          </span>
        </div>
      </header>

      {domainsModalOpen &&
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
                >
                  <BookOpen size={14} />
                  <span>使用文档中心 · docs.auvtv.ccwu.cc</span>
                  <ExternalLink size={12} />
                </a>
                {coffeeUrl && (
                  <a
                    href={coffeeUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="tv-domains-coffee-link"
                    data-testid="domains-coffee-link"
                    aria-label="请喝杯咖啡 / Buy Me a Coffee"
                    title="请喝杯咖啡 / Buy Me a Coffee"
                  >
                    <Coffee size={14} />
                    <span>请喝杯咖啡</span>
                    <ExternalLink size={12} />
                  </a>
                )}
              </div>
            </div>
          </div>,
          document.body
        )}
    </>
  );
};
