import React from 'react';
import { formatDurationClock } from '../player/DualCorePlayer';
import type { VodItem, WatchHistoryItem } from '../types/tvbox';
import { PosterCard } from './PosterCard';

interface HistoryViewProps {
  historyList: WatchHistoryItem[];
  availableSiteKeys?: ReadonlySet<string>;
  onSelectVod: (item: VodItem) => void;
  onRelayHistoryItem?: (item: WatchHistoryItem) => void;
  onRemoveHistoryItem?: (id: string) => void;
  onClearHistory: () => void;
}

export const HistoryView: React.FC<HistoryViewProps> = ({
  historyList,
  onSelectVod,
  onRelayHistoryItem,
  onRemoveHistoryItem,
  onClearHistory,
}) => {
  return (
    <section className="tv-home-view" data-testid="history-view">
      <div className="tv-section-topbar tv-history-topbar">
        <h2>观看历史 ({historyList.length})</h2>
        <div className="tv-row-btns">
          {historyList.length > 0 && (
            <button
              type="button"
              className="tv-pill-btn"
              data-focusable="true"
              onClick={onClearHistory}
            >
              清空记录
            </button>
          )}
        </div>
      </div>

      {historyList.length === 0 ? (
        <div className="tv-empty-stage">
          <div className="tv-empty-box">
            <h3>暂无观看记录</h3>
            <p>观看过的影视将自动记录在这里</p>
          </div>
        </div>
      ) : (
        <div className="tv-poster-grid">
          {historyList.map((h) => (
            <div key={h.id} className="tv-history-card-wrap">
              <PosterCard
                item={{
                  vod_id: h.vod_id,
                  vod_name: h.vod_name,
                  vod_pic: h.vod_pic,
                  siteKey: h.siteKey,
                  siteName: h.siteName,
                }}
                showSiteBadge={Boolean(h.siteName)}
                progressText={`${h.episodeName || `第${h.episodeIndex + 1}集`} · ${formatDurationClock(h.positionSec)}`}
                onSelect={(vod) => {
                  if (onRelayHistoryItem) {
                    onRelayHistoryItem(h);
                  } else {
                    onSelectVod(vod);
                  }
                }}
              />
              {onRemoveHistoryItem && (
                <button
                  type="button"
                  className="tv-history-remove-btn"
                  data-testid={`remove-history-${h.id}`}
                  title="移除该条记录"
                  aria-label={`移除 ${h.vod_name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onRemoveHistoryItem(h.id);
                  }}
                >
                  ✕
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
};
