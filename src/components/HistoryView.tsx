import React from 'react';
import { formatDurationClock } from '../player/DualCorePlayer';
import type { VodItem, WatchHistoryItem } from '../types/tvbox';
import { PosterCard } from './PosterCard';

interface HistoryViewProps {
  historyList: WatchHistoryItem[];
  onSelectVod: (item: VodItem) => void;
  onClearHistory: () => void;
}

export const HistoryView: React.FC<HistoryViewProps> = ({
  historyList,
  onSelectVod,
  onClearHistory,
}) => {
  return (
    <section className="tv-home-view" data-testid="history-view">
      <div className="tv-section-topbar">
        <h2>观看历史 ({historyList.length})</h2>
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

      {historyList.length === 0 ? (
        <div className="tv-empty-stage">
          <div className="tv-empty-box">
            <h3>暂无观看记录</h3>
          </div>
        </div>
      ) : (
        <div className="tv-poster-grid">
          {historyList.map((h) => (
            <PosterCard
              key={h.id}
              item={{
                vod_id: h.vod_id,
                vod_name: h.vod_name,
                vod_pic: h.vod_pic,
                siteKey: h.siteKey,
                siteName: h.siteName,
              }}
              showSiteBadge
              progressText={`${h.episodeName} · ${formatDurationClock(h.positionSec)}`}
              onSelect={onSelectVod}
            />
          ))}
        </div>
      )}
    </section>
  );
};
