import React, { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronUp, RotateCcw } from 'lucide-react';
import { isAggregatePanSite } from '../engine/adapters/netdiskAdapter';
import {
  getSiteHealthLedger,
  partitionSitesByHealth,
  resetSiteCircuitBreakers,
  type SiteHealthRecord,
} from '../engine/siteHealth';
import { useBackdropClose } from '../hooks/useBackdropClose';
import type { TvBoxSite } from '../types/tvbox';
import { cleanSiteDisplayName } from '../utils/displayClean';

interface SourcePickerModalProps {
  sites: TvBoxSite[];
  activeSiteKey: string;
  canUseNetdisk: boolean;
  onSelectSite: (site: TvBoxSite) => void;
  onBlockedNetdisk: (siteName: string) => void;
  onOpenConfigModal: () => void;
  onClose: () => void;
}

type GroupFilter = 'all' | 'vod' | 'netdisk' | 'featured';

function formatHealthStatusChip(rec: SiteHealthRecord | undefined, now: number): {
  text: string;
  tone: 'fast' | 'normal' | 'dead';
} | null {
  if (!rec) return null;
  if (rec.cooldownUntil > now) {
    return { text: '已熔断', tone: 'dead' };
  }
  if (rec.avgLatencyMs > 0) {
    if (rec.score >= 82) {
      return { text: `${rec.avgLatencyMs}ms`, tone: 'fast' };
    }
    return { text: `${rec.avgLatencyMs}ms`, tone: 'normal' };
  }
  return null;
}

export const SourcePickerModal: React.FC<SourcePickerModalProps> = ({
  sites,
  activeSiteKey,
  canUseNetdisk,
  onSelectSite,
  onBlockedNetdisk,
  onOpenConfigModal,
  onClose,
}) => {
  const [group, setGroup] = useState<GroupFilter>('all');
  const [keyword, setKeyword] = useState('');
  const [showCooledDown, setShowCooledDown] = useState(false);
  const [healthLedger, setHealthLedger] = useState<Record<string, SiteHealthRecord>>(
    getSiteHealthLedger
  );

  useEffect(() => {
    const syncHealth = () => setHealthLedger(getSiteHealthLedger());
    window.addEventListener('tvbox-site-health-updated', syncHealth);
    return () => window.removeEventListener('tvbox-site-health-updated', syncHealth);
  }, []);

  const usableSites = useMemo(
    () => sites.filter((s) => s.capability !== 'notice' && s.capability !== 'config'),
    [sites]
  );

  const filteredSites = useMemo(() => {
    return usableSites.filter((s) => {
      if (keyword.trim() && !s.name.toLowerCase().includes(keyword.trim().toLowerCase())) {
        return false;
      }
      if (group === 'netdisk') return s.capability === 'netdisk';
      if (group === 'featured') {
        return s.api.includes('DouDou') || s.api.includes('Bili') || s.api.endsWith('.js');
      }
      if (group === 'vod') return s.capability !== 'netdisk' && !s.api.includes('DouDou');
      return true;
    });
  }, [group, keyword, usableSites]);

  const { healthySites, cooledDownSites } = useMemo(
    () => partitionSitesByHealth(filteredSites),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [filteredSites, healthLedger]
  );

  const totalCooledCount = useMemo(() => {
    const now = Date.now();
    return usableSites.filter((s) => {
      const rec = healthLedger[s.key];
      return Boolean(rec && rec.cooldownUntil > now);
    }).length;
  }, [healthLedger, usableSites]);

  const badgeLabel = (s: TvBoxSite): string => {
    if (s.api.includes('DouDou')) return '榜单';
    if (s.capability === 'netdisk') {
      if (!canUseNetdisk) return '客户端';
      return isAggregatePanSite(s) ? '聚合盘' : '网盘';
    }
    if (s.api.includes('Bili')) return '合集';
    return '';
  };

  const handleResetCircuitBreakers = () => {
    resetSiteCircuitBreakers();
    setHealthLedger(getSiteHealthLedger());
    setShowCooledDown(false);
  };

  const backdropProps = useBackdropClose(onClose);
  const now = Date.now();

  const renderSiteTile = (site: TvBoxSite, isCooled: boolean) => {
    const isCurrent = site.key === activeSiteKey;
    const isLockedNetdisk = !canUseNetdisk && site.capability === 'netdisk';
    const tag = badgeLabel(site);
    const healthChip = formatHealthStatusChip(healthLedger[site.key], now);

    return (
      <button
        key={site.key}
        type="button"
        data-testid={`source-item-${site.key}`}
        className={`tv-source-tile ${isCurrent ? 'is-selected' : ''} ${
          isLockedNetdisk ? 'is-client-only' : ''
        } ${isCooled ? 'is-cooled-down' : ''}`}
        onClick={() => {
          if (isLockedNetdisk) {
            onBlockedNetdisk(cleanSiteDisplayName(site.name));
            return;
          }
          if (isCooled) {
            // Manually clicking a cooled-down source gives it a fresh chance
            resetSiteCircuitBreakers(site.key);
          }
          onSelectSite(site);
        }}
      >
        <span className="tv-tile-title">{cleanSiteDisplayName(site.name)}</span>
        <span className="tv-tile-badges">
          {healthChip && (
            <span
              className={`tv-tile-health-chip is-${healthChip.tone}`}
              data-testid={`source-health-${site.key}`}
            >
              {healthChip.text}
            </span>
          )}
          {tag && (
            <span className={`tv-tile-tag ${isLockedNetdisk ? 'is-client-only' : ''}`}>
              {tag}
            </span>
          )}
        </span>
      </button>
    );
  };

  return (
    <div className="tv-modal-backdrop" data-testid="source-picker-modal" {...backdropProps}>
      <div className="tv-modal-card tv-source-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="tv-modal-header">
          <div className="tv-header-row">
            <h2 className="tv-modal-title">切换站点</h2>
            <span className="tv-count-chip" data-testid="source-total-count">
              {healthySites.length}
              {cooledDownSites.length > 0 ? ` / ${usableSites.length}` : ''}
            </span>
          </div>
          <div className="tv-header-actions">
            {totalCooledCount > 0 && (
              <button
                type="button"
                className="tv-pill-btn is-subtle"
                data-testid="reset-circuit-breakers-btn"
                onClick={handleResetCircuitBreakers}
                title="解除全部 24 小时离线死源熔断冷却"
              >
                <RotateCcw size={13} />
                <span>重置熔断 ({totalCooledCount})</span>
              </button>
            )}
            <button type="button" className="tv-pill-btn is-subtle" onClick={onOpenConfigModal}>
              订阅管理
            </button>
            <button
              type="button"
              className="tv-icon-close-btn"
              onClick={onClose}
              aria-label="关闭"
            >
              ✕
            </button>
          </div>
        </div>

        <div className="tv-source-toolbar">
          <div className="tv-filter-capsules">
            {(
              [
                ['all', '全部'],
                ['vod', '影视'],
                ['netdisk', '网盘'],
                ['featured', '专题'],
              ] as Array<[GroupFilter, string]>
            ).map(([gKey, label]) => (
              <button
                key={gKey}
                type="button"
                className={`tv-pill-btn is-subtle ${group === gKey ? 'is-active' : ''}`}
                onClick={() => setGroup(gKey)}
              >
                {label}
              </button>
            ))}
          </div>
          <input
            type="text"
            className="tv-text-input is-compact"
            placeholder="搜索站点…"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
          />
        </div>

        <div className="tv-source-scroll-body">
          <div className="tv-source-grid" data-testid="source-grid">
            {healthySites.map((site) => renderSiteTile(site, false))}
          </div>

          {cooledDownSites.length > 0 && (
            <div className="tv-cooled-sources-section" data-testid="cooled-sources-section">
              <button
                type="button"
                className="tv-cooled-sources-toggle"
                data-testid="toggle-cooled-sources-btn"
                onClick={() => setShowCooledDown((v) => !v)}
              >
                <span>
                  已自动沉底折叠 {cooledDownSites.length} 个连续无响应死源（24 小时熔断冷却中）
                </span>
                {showCooledDown ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
              </button>

              {showCooledDown && (
                <div
                  className="tv-source-grid tv-cooled-source-grid"
                  data-testid="cooled-source-grid"
                >
                  {cooledDownSites.map((site) => renderSiteTile(site, true))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
