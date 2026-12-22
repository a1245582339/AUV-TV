import React from 'react';
import type { WebAccessState } from '../auth/webAccess';

interface AppDownloadGateProps {
  webAccess: WebAccessState;
  contextLabel?: string;
  onOpenLogin: () => void;
  onSignOut?: () => void;
  onClose?: () => void;
}

export const AppDownloadGateCard: React.FC<AppDownloadGateProps> = ({
  webAccess,
  contextLabel,
  onOpenLogin,
  onSignOut,
  onClose,
}) => {
  const downloadUrl = webAccess.appDownloadUrl.trim();
  const isLoggedInWithoutNetdisk = webAccess.authenticated && !webAccess.canUseWebNetdisk;

  return (
    <div className="tv-app-gate-card" data-testid="app-download-gate">
      <div className="tv-app-gate-badge">桌面客户端专享</div>
      <h2 className="tv-app-gate-title">
        {contextLabel ? `「${contextLabel}」属于网盘片源` : '网盘功能请下载桌面客户端 App'}
      </h2>
      <p className="tv-app-gate-desc">
        为保护云端代理流量额度，网页端网盘检索、扫码绑定与云盘 4K
        播放仅对授权账号开放。下载安装 TVBox 桌面客户端即可通过本地高速代理无限制使用夸克、UC、百度、阿里云盘及
        123 云盘。
      </p>
      <p className="tv-app-gate-subnote">
        网页端常规在线点播与电视直播不受限制，可直接继续观看。
      </p>

      <div className="tv-app-gate-platforms" aria-label="支持平台">
        <span className="tv-platform-chip">macOS (Apple Silicon / Intel)</span>
        <span className="tv-platform-chip">Windows (x64)</span>
        <span className="tv-platform-chip">Linux (AppImage / deb)</span>
      </div>

      {isLoggedInWithoutNetdisk && webAccess.user && (
        <div className="tv-app-gate-account-note" data-testid="gate-no-permission-note">
          当前登录账号 <strong>{webAccess.user.email}</strong>{' '}
          暂未开通网页端网盘权限，请联系管理员开启授权，或直接下载桌面客户端无限制使用。
        </div>
      )}

      <div className="tv-app-gate-actions">
        {downloadUrl ? (
          <a
            href={downloadUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="tv-pill-btn is-primary tv-gate-download-btn"
            data-testid="app-download-link"
          >
            ⬇ 下载桌面客户端 App
          </a>
        ) : (
          <div className="tv-gate-download-placeholder" data-testid="app-download-unconfigured">
            客户端下载地址暂未配置（管理员可在「设置 → 管理员后台」或环境变量{' '}
            <code>VITE_APP_DOWNLOAD_URL</code> 中设置安装包链接）
          </div>
        )}

        <div className="tv-gate-secondary-row">
          {!webAccess.authenticated ? (
            <button
              type="button"
              className="tv-pill-btn is-subtle"
              data-testid="gate-open-login-btn"
              onClick={onOpenLogin}
            >
              {webAccess.needsBootstrap ? '初始化管理员账号' : '管理员 / 授权用户登录'}
            </button>
          ) : (
            onSignOut && (
              <button
                type="button"
                className="tv-pill-btn is-subtle"
                data-testid="gate-switch-account-btn"
                onClick={onSignOut}
              >
                切换其他授权账号
              </button>
            )
          )}
          {onClose && (
            <button type="button" className="tv-pill-btn is-ghost" onClick={onClose}>
              继续看在线点播
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

export const AppDownloadGateModal: React.FC<AppDownloadGateProps> = (props) => {
  return (
    <div
      className="tv-modal-backdrop"
      data-testid="app-download-gate-modal"
      onClick={props.onClose}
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
        <AppDownloadGateCard {...props} />
      </div>
    </div>
  );
};
