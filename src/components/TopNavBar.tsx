import React, { useEffect, useState } from 'react';
import {
  Cloud,
  Heart,
  History,
  Home,
  Search,
  Settings,
  Tv,
  type LucideIcon,
} from 'lucide-react';
import type { WebAccessState } from '../auth/webAccess';
import type { TvBoxSite } from '../types/tvbox';
import { cleanSiteDisplayName } from '../utils/displayClean';

export type TvTab = 'vod' | 'live' | 'search' | 'history' | 'favorites' | 'cloud' | 'settings';

interface TopNavBarProps {
  activeTab: TvTab;
  onSelectTab: (tab: TvTab) => void;
  currentSite: TvBoxSite | null;
  totalSites: number;
  onOpenSourcePicker: () => void;
  onOpenConfigModal: () => void;
  webAccess: WebAccessState;
  onOpenAuthModal: () => void;
  onSignOut: () => void;
  logoUrl?: string;
}

const NAV_ITEMS: Array<{ key: TvTab; label: string; Icon: LucideIcon }> = [
  { key: 'vod', label: '首页', Icon: Home },
  { key: 'live', label: '直播', Icon: Tv },
  { key: 'search', label: '搜索', Icon: Search },
  { key: 'favorites', label: '收藏', Icon: Heart },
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
  webAccess,
  onOpenAuthModal,
  onSignOut,
}) => {
  const [clock, setClock] = useState('');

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

  const cleanSiteLabel = currentSite
    ? cleanSiteDisplayName(currentSite.name, { compact: true })
    : '选择站点';

  return (
    <header className="tv-topbar" data-testid="tv-topbar">
      <div className="tv-topbar-left">
        <button
          type="button"
          className="tv-brand-badge"
          onClick={() => onSelectTab('vod')}
          title="返回首页"
        >
          <span className="tv-brand-icon">▶</span>
          <span className="tv-brand-text">TVBox</span>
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
              <NavIcon className="tv-nav-pill-icon" size={18} strokeWidth={1.9} aria-hidden="true" />
              <span className="tv-nav-pill-label">{item.label}</span>
            </button>
          );
        })}
      </nav>

      <div className="tv-topbar-right">
        {!webAccess.isDesktopClient && (
          <div className="tv-topbar-auth">
            {webAccess.authenticated && webAccess.user ? (
              <>
                <button
                  type="button"
                  className={`tv-auth-pill ${webAccess.isAdmin ? 'is-admin' : ''}`}
                  data-testid="topbar-user-btn"
                  onClick={() => onSelectTab('settings')}
                  title={`${webAccess.user.email}（点击管理账号与权限）`}
                >
                  <span
                    className={`tv-auth-dot ${webAccess.canUseWebNetdisk ? 'is-ok' : ''}`}
                  />
                  <span>{webAccess.isAdmin ? '管理员' : webAccess.user.name}</span>
                </button>
                <button
                  type="button"
                  className="tv-auth-logout-btn"
                  data-testid="topbar-logout-btn"
                  onClick={onSignOut}
                  title="退出登录"
                >
                  退出
                </button>
              </>
            ) : (
              <button
                type="button"
                className="tv-auth-pill"
                data-testid="topbar-login-btn"
                onClick={onOpenAuthModal}
              >
                {webAccess.needsBootstrap ? '初始化管理员' : '登录'}
              </button>
            )}
          </div>
        )}
        <span className="tv-clock" data-testid="tv-clock">
          {clock}
        </span>
      </div>
    </header>
  );
};
