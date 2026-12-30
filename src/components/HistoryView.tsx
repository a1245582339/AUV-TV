import React, { useState } from 'react';
import { Trash2 } from 'lucide-react';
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
  const [confirmClear, setConfirmClear] = useState(false);

  return (
    <section className="tv-home-view" data-testid="history-view">
      <div className="tv-section-topbar tv-history-topbar">
        <h2>观看历史 ({historyList.length})</h2>
        <div className="tv-row-btns">
          {historyList.length > 0 && (
            <button
              type="button"
              className="tv-pill-btn"
              data-testid="clear-history-btn"
              data-focusable="true"
              onClick={() => setConfirmClear(true)}
            >
              <Trash2 size={14} />
              <span>清空全部</span>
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
                  title={`删除 ${h.vod_name}`}
                  aria-label={`删除 ${h.vod_name}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onRemoveHistoryItem(h.id);
                  }}
                >
                  <Trash2 size={13} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {confirmClear && (
        <div
          className="tv-cache-picker-backdrop"
          data-testid="clear-history-confirm-modal"
          onClick={() => setConfirmClear(false)}
        >
          <div
            className="tv-offline-confirm-dialog"
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
          >
            <h4>清空全部观看历史？</h4>
            <p>清空后将移除全部 {historyList.length} 条观看记录。</p>
            <div className="tv-row-btns tv-offline-confirm-actions">
              <button
                type="button"
                className="tv-pill-btn is-subtle"
                onClick={() => setConfirmClear(false)}
              >
                取消
              </button>
              <button
                type="button"
                className="tv-pill-btn tv-offline-danger-btn"
                data-testid="clear-history-confirm-btn"
                onClick={() => {
                  setConfirmClear(false);
                  onClearHistory();
                }}
              >
                确认清空
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
};
