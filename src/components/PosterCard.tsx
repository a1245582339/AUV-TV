import React, { useEffect, useState } from 'react';
import { Folder } from 'lucide-react';
import { formatPosterUrl } from '../transport/proxyClient';
import type { SiteStyle, VodItem } from '../types/tvbox';
import { cleanSiteDisplayName } from '../utils/displayClean';
import { PosterFallbackArtwork } from './PosterFallbackArtwork';

interface PosterCardProps {
  item: VodItem;
  siteStyle?: SiteStyle;
  showSiteBadge?: boolean;
  progressText?: string;
  updateBadgeText?: string;
  onSelect: (item: VodItem) => void;
  onHover?: (item: VodItem) => void;
}

export const PosterCard: React.FC<PosterCardProps> = ({
  item,
  siteStyle,
  showSiteBadge = false,
  progressText,
  updateBadgeText,
  onSelect,
  onHover,
}) => {
  const [imgFailed, setImgFailed] = useState(false);
  useEffect(() => {
    setImgFailed(false);
  }, [item.vod_pic]);
  const style = item.style || siteStyle;
  const isRect = style?.type === 'rect';
  const isFolder = item.vod_tag === 'folder' || item.vod_id.startsWith('ndpan::');
  const posterSrc = !imgFailed && item.vod_pic ? formatPosterUrl(item.vod_pic) : '';

  return (
    <button
      type="button"
      data-focusable="true"
      data-testid="vod-poster-card"
      className={`tv-poster-card ${isRect ? 'is-landscape' : ''}`}
      onClick={() => onSelect(item)}
      onMouseEnter={() => onHover?.(item)}
      onFocus={() => onHover?.(item)}
    >
      <div className="tv-poster-frame">
        {posterSrc ? (
          <img
            src={posterSrc}
            alt={item.vod_name}
            loading="lazy"
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
          />
        ) : (
          <PosterFallbackArtwork
            siteKey={item.siteKey}
            siteName={item.siteName}
            vodId={item.vod_id}
            vodName={item.vod_name}
            vodRemarks={item.vod_remarks}
          />
        )}

        {isFolder && (
          <span className="tv-poster-folder-badge" data-testid="vod-folder-badge">
            <Folder size={11} /> 多盘
          </span>
        )}

        {updateBadgeText ? (
          <span className="tv-poster-update-badge" data-testid="poster-update-badge">
            {updateBadgeText}
          </span>
        ) : (
          (showSiteBadge || item.vod_score) && (
            <span className="tv-poster-top-badge">
              {showSiteBadge
                ? cleanSiteDisplayName(item.siteName, { compact: true })
                : `★ ${item.vod_score}`}
            </span>
          )
        )}

        {(progressText || item.vod_remarks) && (
          <div className="tv-poster-remark">
            <span>{progressText || item.vod_remarks}</span>
          </div>
        )}
      </div>

      <div className="tv-poster-title" title={item.vod_name}>
        {item.vod_name}
      </div>
    </button>
  );
};
