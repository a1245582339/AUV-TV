import React from 'react';
import { Download } from 'lucide-react';
import { trackEvent } from '../analytics/posthog';
import type { WebAccessState } from '../auth/webAccess';
import { useBackdropClose } from '../hooks/useBackdropClose';

interface AppDownloadGateProps {
  webAccess: WebAccessState;
  contextLabel?: string;
  placement?: string;
  onClose?: () => void;
}

export const AppDownloadGateCard: React.FC<AppDownloadGateProps> = ({
  webAccess,
  contextLabel,
  placement = 'app_download_gate',
  onClose,
}) => {
  const downloadUrl = webAccess.appDownloadUrl.trim();

  return (
    <div className="tv-app-gate-card" data-testid="app-download-gate">
      <div className="tv-app-gate-badge">桌面客户端专享</div>
      <h2 className="tv-app-gate-title">
        {contextLabel ? `「${contextLabel}」属于网盘片源` : '网盘功能请下载桌面客户端 App'}
      </h2>
      <p className="tv-app-gate-desc">
        请下载安装地道影视桌面客户端，绑定夸克、UC、百度、阿里云盘及 123 云盘后直接观看。
      </p>
      <p className="tv-app-gate-subnote">
        网页端在线点播与电视直播不受限制，可直接免费观看。
      </p>

      <div className="tv-app-gate-platforms" aria-label="支持平台">
        <span className="tv-platform-chip">macOS (Apple Silicon / Intel)</span>
        <span className="tv-platform-chip">Windows (x64)</span>
        <span className="tv-platform-chip">Linux (AppImage / deb)</span>
      </div>

      <div className="tv-app-gate-actions">
        {downloadUrl ? (
          <a
            href={downloadUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="tv-pill-btn is-primary tv-gate-download-btn"
            data-testid="app-download-link"
            onClick={() => trackEvent('desktop_download_clicked', { placement })}
          >
            <Download size={16} /> 下载桌面客户端 App
          </a>
        ) : (
          <div className="tv-gate-download-placeholder" data-testid="app-download-unconfigured">
            桌面客户端安装包暂未配置下载地址
          </div>
        )}

        {onClose && (
          <div className="tv-gate-secondary-row">
            <button type="button" className="tv-pill-btn is-subtle" onClick={onClose}>
              继续看在线点播
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

export const AppDownloadGateModal: React.FC<AppDownloadGateProps> = (props) => {
  const backdropProps = useBackdropClose(props.onClose);

  return (
    <div
      className="tv-modal-backdrop"
      data-testid="app-download-gate-modal"
      {...backdropProps}
    >
      <div className="tv-modal-card tv-gate-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="tv-modal-header tv-gate-modal-head">
          <span className="tv-modal-title">客户端专享提示</span>
          {props.onClose && (
            <button
              type="button"
              className="tv-icon-close-btn"
              onClick={props.onClose}
              aria-label="关闭"
            >
              ✕
            </button>
          )}
        </div>
        <AppDownloadGateCard
          {...props}
          placement={props.placement || 'app_download_gate_modal'}
        />
      </div>
    </div>
  );
};
