import React, { useEffect, useState } from 'react';
import { useBackdropClose } from '../hooks/useBackdropClose';
import type { MultiRepoEntry, SavedSubRecord } from '../types/tvbox';

interface ConfigModalProps {
  mode?: 'vod' | 'live';
  initialUrl: string;
  savedSubs: SavedSubRecord[];
  multiRepos: MultiRepoEntry[] | null;
  loading: boolean;
  errorMsg: string | null;
  hintText?: string | null;
  canClose: boolean;
  onSubmitUrl: (url: string) => void;
  onDeleteSaved: (url: string) => void;
  onClearActive?: () => void;
  onClose: () => void;
}

export const ConfigModal: React.FC<ConfigModalProps> = ({
  mode = 'vod',
  initialUrl,
  savedSubs,
  multiRepos,
  loading,
  errorMsg,
  hintText,
  canClose,
  onSubmitUrl,
  onDeleteSaved,
  onClearActive,
  onClose,
}) => {
  const [urlInput, setUrlInput] = useState(initialUrl);

  useEffect(() => {
    setUrlInput(initialUrl);
  }, [initialUrl, mode]);

  const isLiveMode = mode === 'live';
  const backdropProps = useBackdropClose(onClose, canClose);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!urlInput.trim() || loading) return;
    onSubmitUrl(urlInput.trim());
  };

  return (
    <div
      className="tv-modal-backdrop"
      data-testid="config-modal"
      data-config-mode={mode}
      {...backdropProps}
    >
      <div className="tv-modal-card tv-config-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="tv-modal-header">
          <h2 className="tv-modal-title">{isLiveMode ? '直播源地址' : '点播源地址'}</h2>
          {canClose && (
            <button
              type="button"
              className="tv-icon-close-btn"
              onClick={onClose}
              aria-label="关闭"
            >
              ✕
            </button>
          )}
        </div>

        {hintText && <p className="tv-config-hint">{hintText}</p>}

        <form
          className="tv-config-form ph-no-capture"
          data-ph-no-capture="true"
          onSubmit={handleSubmit}
        >
          <input
            type="text"
            className="tv-text-input"
            data-testid="config-url-input"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder={
              isLiveMode
                ? '输入直播源地址（支持 M3U / TXT 或含直播的 TVBox 配置）'
                : '输入点播订阅地址（支持 TVBox JSON 单仓 / 多仓）'
            }
            autoFocus
          />
          <button
            type="submit"
            className="tv-pill-btn is-primary"
            data-testid="config-submit-btn"
            disabled={loading || !urlInput.trim()}
          >
            {loading ? '加载中…' : isLiveMode ? '保存' : '连接'}
          </button>
        </form>

        {isLiveMode && initialUrl && onClearActive && (
          <div className="tv-config-inline-action">
            <button
              type="button"
              className="tv-text-action-btn"
              data-testid="clear-custom-live-btn"
              onClick={onClearActive}
            >
              恢复跟随点播订阅内置直播源
            </button>
          </div>
        )}

        {errorMsg && (
          <div className="tv-inline-alert" data-testid="config-error-msg">
            {errorMsg}
          </div>
        )}

        {!isLiveMode && multiRepos && multiRepos.length > 0 && (
          <div className="tv-sub-section">
            <div className="tv-sub-label">选择线路仓库</div>
            <div className="tv-repo-grid">
              {multiRepos.map((repo) => (
                <button
                  key={`${repo.name}-${repo.url}`}
                  type="button"
                  className="tv-source-tile"
                  onClick={() => {
                    setUrlInput(repo.url);
                    onSubmitUrl(repo.url);
                  }}
                >
                  <span className="tv-tile-title">{repo.name}</span>
                </button>
              ))}
            </div>
          </div>
        )}

        {savedSubs.length > 0 && (
          <div className="tv-sub-section">
            <div className="tv-sub-label">最近使用</div>
            <div className="tv-saved-list ph-no-capture" data-ph-no-capture="true">
              {savedSubs.map((sub) => (
                <div key={sub.url} className="tv-saved-row">
                  <button
                    type="button"
                    className="tv-saved-select"
                    onClick={() => {
                      setUrlInput(sub.url);
                      onSubmitUrl(sub.url);
                    }}
                  >
                    <span className="tv-saved-name">{sub.name}</span>
                    <span className="tv-saved-url">{sub.url}</span>
                  </button>
                  <button
                    type="button"
                    className="tv-pill-btn is-subtle"
                    onClick={() => onDeleteSaved(sub.url)}
                  >
                    移除
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
