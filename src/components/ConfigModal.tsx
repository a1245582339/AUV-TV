import React, { useState } from 'react';
import type { MultiRepoEntry, SavedSubRecord } from '../types/tvbox';

interface ConfigModalProps {
  initialUrl: string;
  savedSubs: SavedSubRecord[];
  multiRepos: MultiRepoEntry[] | null;
  loading: boolean;
  errorMsg: string | null;
  canClose: boolean;
  onSubmitUrl: (url: string) => void;
  onDeleteSaved: (url: string) => void;
  onClose: () => void;
}

export const ConfigModal: React.FC<ConfigModalProps> = ({
  initialUrl,
  savedSubs,
  multiRepos,
  loading,
  errorMsg,
  canClose,
  onSubmitUrl,
  onDeleteSaved,
  onClose,
}) => {
  const [urlInput, setUrlInput] = useState(initialUrl);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!urlInput.trim() || loading) return;
    onSubmitUrl(urlInput.trim());
  };

  return (
    <div
      className="tv-modal-backdrop"
      data-testid="config-modal"
      onClick={() => {
        if (canClose) onClose();
      }}
    >
      <div className="tv-modal-card tv-config-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="tv-modal-header">
          <h2 className="tv-modal-title">订阅地址</h2>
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

        <form className="tv-config-form" onSubmit={handleSubmit}>
          <input
            type="text"
            className="tv-text-input"
            data-testid="config-url-input"
            value={urlInput}
            onChange={(e) => setUrlInput(e.target.value)}
            placeholder="输入订阅地址"
            autoFocus
          />
          <button
            type="submit"
            className="tv-pill-btn is-primary"
            data-testid="config-submit-btn"
            disabled={loading || !urlInput.trim()}
          >
            {loading ? '加载中…' : '连接'}
          </button>
        </form>

        {errorMsg && (
          <div className="tv-inline-alert" data-testid="config-error-msg">
            {errorMsg}
          </div>
        )}

        {multiRepos && multiRepos.length > 0 && (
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
            <div className="tv-saved-list">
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
