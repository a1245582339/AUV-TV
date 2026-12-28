import React, { useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { ExternalLink, RefreshCw, Sparkles } from 'lucide-react';
import { useBackdropClose } from '../hooks/useBackdropClose';
import {
  formatDownloadBytes,
  formatDownloadSpeed,
  formatVersion,
  type DesktopUpdaterState,
} from '../updater/desktopUpdater';

export interface UpdateModalProps {
  state: DesktopUpdaterState;
  onClose: () => void;
  onCancel: () => void;
  onSkipVersion: () => void;
  onRemindLater: () => void;
  onInstallUpdate: () => void;
  onRelaunchNow: () => void;
  onOpenDownloadPage: () => void;
}

type ReleaseNoteBlock =
  | { kind: 'heading'; text: string }
  | { kind: 'list'; items: string[] }
  | { kind: 'paragraph'; text: string };

function parseReleaseNotes(raw: string): ReleaseNoteBlock[] {
  const lines = (raw || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => line.trim());

  const blocks: ReleaseNoteBlock[] = [];
  let pendingList: string[] = [];

  const flushList = () => {
    if (pendingList.length > 0) {
      blocks.push({ kind: 'list', items: pendingList });
      pendingList = [];
    }
  };

  for (const line of lines) {
    if (!line) {
      flushList();
      continue;
    }

    const headingMatch = /^#{1,4}\s+(.+)$/.exec(line);
    if (headingMatch) {
      flushList();
      blocks.push({ kind: 'heading', text: headingMatch[1].trim() });
      continue;
    }

    const bulletMatch = /^(?:[-*•]|\d+\.)\s+(.+)$/.exec(line);
    if (bulletMatch) {
      pendingList.push(bulletMatch[1].trim());
      continue;
    }

    flushList();
    blocks.push({ kind: 'paragraph', text: line });
  }

  flushList();
  return blocks;
}

function renderInlineBold(text: string): React.ReactNode {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  if (parts.length === 1) return text;
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={idx}>{part.slice(2, -2)}</strong>;
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

function formatReleaseDate(dateStr?: string): string {
  if (!dateStr) return '';
  const parsed = new Date(dateStr);
  if (Number.isNaN(parsed.getTime())) return '';
  const yyyy = parsed.getFullYear();
  const mm = String(parsed.getMonth() + 1).padStart(2, '0');
  const dd = String(parsed.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

export const UpdateModal: React.FC<UpdateModalProps> = ({
  state,
  onClose,
  onCancel,
  onSkipVersion,
  onRemindLater,
  onInstallUpdate,
  onRelaunchNow,
  onOpenDownloadPage,
}) => {
  const { phase, currentVersion, availableUpdate, progress, errorTitle, errorMessage } = state;

  const isLockedPhase = phase === 'downloading' || phase === 'installing';
  const canDismiss = !isLockedPhase;

  const handleDismiss = () => {
    if (!canDismiss) return;
    if (phase === 'checking') {
      onCancel();
      return;
    }
    onClose();
  };

  const backdropProps = useBackdropClose(handleDismiss, canDismiss);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (!canDismiss) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (phase === 'checking') {
        onCancel();
      } else {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [canDismiss, onCancel, onClose, phase]);

  const noteBlocks = useMemo(
    () => parseReleaseNotes(availableUpdate?.body || ''),
    [availableUpdate?.body]
  );

  if (typeof document === 'undefined') return null;

  const currentTag = formatVersion(currentVersion) || 'v0.0.0';
  const nextTag = formatVersion(availableUpdate?.version) || '';
  const releaseDateLabel = formatReleaseDate(availableUpdate?.date);

  const hasDeterminateProgress =
    typeof progress.totalBytes === 'number' &&
    progress.totalBytes > 0 &&
    typeof progress.percent === 'number';
  const progressPercent = hasDeterminateProgress
    ? Math.max(0, Math.min(100, progress.percent ?? 0))
    : 0;

  return createPortal(
    <div
      className="tv-modal-backdrop tv-update-backdrop"
      data-testid="update-modal"
      data-phase={phase}
      {...backdropProps}
    >
      <div
        className={`tv-modal-card tv-update-dialog ${phase === 'available' ? 'is-expanded' : ''}`}
        data-testid="update-modal-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="tv-update-dialog-title"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="tv-update-layout">
          <div className="tv-update-icon-col" aria-hidden="true">
            <div className="tv-update-icon-frame">
              <img src="/favicon.svg?v=2" alt="地道影视 AUV" className="tv-update-app-icon" />
            </div>
          </div>

          <div className="tv-update-content-col">
            {phase === 'checking' && (
              <>
                <div className="tv-update-head">
                  <h2 id="tv-update-dialog-title" className="tv-update-title">
                    正在检查更新…
                  </h2>
                </div>
                <p className="tv-update-desc">正在连接更新服务器，检查地道影视 · AUV 最新版本。</p>
                <div
                  className="tv-update-progress-track is-indeterminate"
                  role="progressbar"
                  aria-label="正在检查更新"
                >
                  <div className="tv-update-progress-bar" />
                </div>
                <div className="tv-update-actions is-end">
                  <button
                    type="button"
                    className="tv-pill-btn is-subtle"
                    data-testid="update-cancel-btn"
                    onClick={onCancel}
                  >
                    取消
                  </button>
                </div>
              </>
            )}

            {phase === 'up-to-date' && (
              <>
                <div className="tv-update-head">
                  <h2 id="tv-update-dialog-title" className="tv-update-title">
                    您使用的就是最新版！
                  </h2>
                </div>
                <p className="tv-update-desc">
                  地道影视 · AUV {currentTag} 是当前的最新版本。
                </p>
                <div className="tv-update-actions is-end">
                  <button
                    type="button"
                    className="tv-pill-btn is-primary"
                    data-testid="update-ok-btn"
                    onClick={onClose}
                  >
                    好
                  </button>
                </div>
              </>
            )}

            {phase === 'available' && availableUpdate && (
              <>
                <div className="tv-update-head">
                  <h2 id="tv-update-dialog-title" className="tv-update-title">
                    <Sparkles size={17} className="tv-update-title-icon" aria-hidden="true" />
                    <span>发现新版本</span>
                  </h2>
                  {releaseDateLabel && (
                    <span className="tv-update-date-chip">{releaseDateLabel}</span>
                  )}
                </div>
                <p className="tv-update-desc">
                  地道影视 · AUV {nextTag} 可供下载，您现在的版本是{' '}
                  {formatVersion(availableUpdate.currentVersion) || currentTag}。要现在下载吗？
                </p>

                <div className="tv-update-notes-panel" data-testid="update-release-notes">
                  <div className="tv-update-notes-label">发行说明</div>
                  <div className="tv-update-notes-body">
                    {noteBlocks.length === 0 ? (
                      <p className="tv-update-notes-p">包含体验优化、播放稳定性提升及问题修复。</p>
                    ) : (
                      noteBlocks.map((block, idx) => {
                        if (block.kind === 'heading') {
                          return (
                            <h4 key={idx} className="tv-update-notes-heading">
                              {renderInlineBold(block.text)}
                            </h4>
                          );
                        }
                        if (block.kind === 'list') {
                          return (
                            <ul key={idx} className="tv-update-notes-list">
                              {block.items.map((item, itemIdx) => (
                                <li key={itemIdx}>{renderInlineBold(item)}</li>
                              ))}
                            </ul>
                          );
                        }
                        return (
                          <p key={idx} className="tv-update-notes-p">
                            {renderInlineBold(block.text)}
                          </p>
                        );
                      })
                    )}
                  </div>
                </div>

                <div className="tv-update-actions is-split">
                  <button
                    type="button"
                    className="tv-pill-btn is-subtle tv-update-skip-btn"
                    data-testid="update-skip-btn"
                    onClick={onSkipVersion}
                  >
                    跳过这个版本
                  </button>
                  <div className="tv-update-actions-right">
                    <button
                      type="button"
                      className="tv-pill-btn is-subtle"
                      data-testid="update-later-btn"
                      onClick={onRemindLater}
                    >
                      稍后提醒我
                    </button>
                    <button
                      type="button"
                      className="tv-pill-btn is-primary"
                      data-testid="update-install-btn"
                      onClick={onInstallUpdate}
                    >
                      安装更新
                    </button>
                  </div>
                </div>
              </>
            )}

            {phase === 'downloading' && (
              <>
                <div className="tv-update-head">
                  <h2 id="tv-update-dialog-title" className="tv-update-title">
                    正在下载更新…
                  </h2>
                  {nextTag && <span className="tv-update-version-pill">{nextTag}</span>}
                </div>
                <p className="tv-update-desc">
                  正在获取地道影视 · AUV {nextTag || '最新版本'} 安装包，请稍候…
                </p>

                <div className="tv-update-progress-card" data-testid="update-download-stats">
                  <div className="tv-update-progress-header">
                    <span className="tv-update-progress-status">正在下载安装包</span>
                    <span className="tv-update-percent-text">
                      {hasDeterminateProgress ? `${progressPercent}%` : '—'}
                    </span>
                  </div>

                  <div
                    className={`tv-update-progress-track ${hasDeterminateProgress ? '' : 'is-indeterminate'}`}
                    role="progressbar"
                    aria-label="下载更新进度"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={hasDeterminateProgress ? progressPercent : undefined}
                  >
                    <div
                      className="tv-update-progress-bar"
                      style={hasDeterminateProgress ? { width: `${progressPercent}%` } : undefined}
                    />
                  </div>

                  <div className="tv-update-metrics-list">
                    <div className="tv-update-metric-row">
                      <span className="tv-update-metric-label">下载速度</span>
                      <span className="tv-update-speed-text" data-testid="update-download-speed">
                        {formatDownloadSpeed(progress.speedBytesPerSec)}
                      </span>
                    </div>
                    <div className="tv-update-metric-row">
                      <span className="tv-update-metric-label">已下载</span>
                      <span className="tv-update-size-text">
                        {hasDeterminateProgress && progress.totalBytes
                          ? `${formatDownloadBytes(progress.downloadedBytes)} / ${formatDownloadBytes(progress.totalBytes)}`
                          : formatDownloadBytes(progress.downloadedBytes)}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="tv-update-actions is-end">
                  <button
                    type="button"
                    className="tv-pill-btn is-subtle"
                    data-testid="update-cancel-btn"
                    onClick={onCancel}
                  >
                    取消
                  </button>
                </div>
              </>
            )}

            {phase === 'installing' && (
              <>
                <div className="tv-update-head">
                  <h2 id="tv-update-dialog-title" className="tv-update-title">
                    正在安装更新…
                  </h2>
                  {nextTag && <span className="tv-update-version-pill">{nextTag}</span>}
                </div>
                <p className="tv-update-desc">
                  {state.installingHint ||
                    (state.isWindowsPlatform
                      ? '正在启动安装程序并自动重启…'
                      : '正在校验并安装更新，请勿关闭应用…')}
                </p>
                <div
                  className="tv-update-progress-track is-indeterminate"
                  role="progressbar"
                  aria-label="正在安装更新"
                >
                  <div className="tv-update-progress-bar" />
                </div>
              </>
            )}

            {phase === 'ready-to-relaunch' && (
              <>
                <div className="tv-update-head">
                  <h2 id="tv-update-dialog-title" className="tv-update-title">
                    可以开始安装了
                  </h2>
                  {nextTag && <span className="tv-update-version-pill">{nextTag}</span>}
                </div>
                <p className="tv-update-desc">
                  地道影视 · AUV {nextTag || '新版本'} 已准备就绪，重启应用即可生效。
                </p>
                {state.isWindowsPlatform && (
                  <p className="tv-update-subhint">
                    Windows 安装程序若未自动重启，可点击下方按钮立即重启应用。
                  </p>
                )}
                <div className="tv-update-actions is-end">
                  <button
                    type="button"
                    className="tv-pill-btn is-subtle"
                    data-testid="update-relaunch-later-btn"
                    onClick={onClose}
                  >
                    稍后重启
                  </button>
                  <button
                    type="button"
                    className="tv-pill-btn is-primary tv-update-relaunch-btn"
                    data-testid="update-relaunch-btn"
                    onClick={onRelaunchNow}
                  >
                    <RefreshCw size={14} aria-hidden="true" />
                    <span>立即重启应用</span>
                  </button>
                </div>
              </>
            )}

            {phase === 'error' && (
              <>
                <div className="tv-update-head">
                  <h2 id="tv-update-dialog-title" className="tv-update-title">
                    {errorTitle || '无法检查更新'}
                  </h2>
                </div>
                <div className="tv-update-error-box" data-testid="update-error-message">
                  {errorMessage || '检查更新失败，请稍后重试或前往下载页手动下载。'}
                </div>
                <div className="tv-update-actions is-split">
                  <button
                    type="button"
                    className="tv-pill-btn is-subtle tv-update-download-page-btn"
                    data-testid="update-download-page-btn"
                    onClick={onOpenDownloadPage}
                  >
                    <ExternalLink size={13} aria-hidden="true" />
                    <span>前往下载页</span>
                  </button>
                  <button
                    type="button"
                    className="tv-pill-btn is-primary"
                    data-testid="update-ok-btn"
                    onClick={onClose}
                  >
                    好
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};
