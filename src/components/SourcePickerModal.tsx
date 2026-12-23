import React, { useMemo, useState } from 'react';
import { isAggregatePanSite } from '../engine/adapters/netdiskAdapter';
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

  const usableSites = useMemo(
    () => sites.filter((s) => s.capability !== 'notice' && s.capability !== 'config'),
    [sites]
  );

  const visibleSites = useMemo(() => {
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

  const badgeLabel = (s: TvBoxSite): string => {
    if (s.api.includes('DouDou')) return '榜单';
    if (s.capability === 'netdisk') {
      if (!canUseNetdisk) return '客户端';
      return isAggregatePanSite(s) ? '聚合盘' : '网盘';
    }
    if (s.api.includes('Bili')) return '合集';
    return '';
  };

  const backdropProps = useBackdropClose(onClose);

  return (
    <div className="tv-modal-backdrop" data-testid="source-picker-modal" {...backdropProps}>
      <div className="tv-modal-card tv-source-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="tv-modal-header">
          <div className="tv-header-row">
            <h2 className="tv-modal-title">切换站点</h2>
            <span className="tv-count-chip" data-testid="source-total-count">
              {usableSites.length}
            </span>
          </div>
          <div className="tv-header-actions">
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

        <div className="tv-source-grid" data-testid="source-grid">
          {visibleSites.map((site) => {
            const isCurrent = site.key === activeSiteKey;
            const isLockedNetdisk = !canUseNetdisk && site.capability === 'netdisk';
            const tag = badgeLabel(site);
            return (
              <button
                key={site.key}
                type="button"
                data-testid={`source-item-${site.key}`}
                className={`tv-source-tile ${isCurrent ? 'is-selected' : ''} ${isLockedNetdisk ? 'is-client-only' : ''}`}
                onClick={() => {
                  if (isLockedNetdisk) {
                    onBlockedNetdisk(cleanSiteDisplayName(site.name));
                    return;
                  }
                  onSelectSite(site);
                }}
              >
                <span className="tv-tile-title">{cleanSiteDisplayName(site.name)}</span>
                {tag && (
                  <span className={`tv-tile-tag ${isLockedNetdisk ? 'is-client-only' : ''}`}>
                    {tag}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
};
