import React, { useState } from 'react';
import {
  bootstrapWebAdmin,
  signInWebAccount,
  type WebAccessState,
} from '../auth/webAccess';

interface AdminAuthModalProps {
  webAccess: WebAccessState;
  onSuccess: (next: WebAccessState) => void;
  onClose: () => void;
}

export const AdminAuthModal: React.FC<AdminAuthModalProps> = ({
  webAccess,
  onSuccess,
  onClose,
}) => {
  const isBootstrap = webAccess.needsBootstrap;
  const [name, setName] = useState('管理员');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanEmail = email.trim().toLowerCase();
    if (!cleanEmail || !password) {
      setErrorMsg('请填写邮箱和密码');
      return;
    }
    if (isBootstrap && password.length < 8) {
      setErrorMsg('管理员密码长度至少需要 8 位');
      return;
    }

    setSubmitting(true);
    setErrorMsg('');
    try {
      const next = isBootstrap
        ? await bootstrapWebAdmin({
            name: name.trim() || '管理员',
            email: cleanEmail,
            password,
          })
        : await signInWebAccount(cleanEmail, password);
      onSuccess(next);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : '操作失败');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="tv-modal-backdrop" data-testid="admin-auth-modal" onClick={onClose}>
      <div className="tv-modal-card tv-auth-dialog" onClick={(e) => e.stopPropagation()}>
        <div className="tv-modal-header">
          <h2 className="tv-modal-title">
            {isBootstrap ? '初始化管理员账号' : '账号密码登录'}
          </h2>
          <button
            type="button"
            className="tv-icon-close-btn"
            onClick={onClose}
            aria-label="关闭"
          >
            ✕
          </button>
        </div>

        <p className="tv-auth-subtitle">
          {isBootstrap
            ? '检测到当前尚未创建管理员。初始化首个管理员账号后，系统将自动关闭公开注册，仅管理员可在后台分配授权账号。'
            : '管理员及已获授权的指定用户登录后可解锁网页端网盘功能。公开注册已关闭，普通访客请下载桌面客户端 App。'}
        </p>

        {!webAccess.authConfigured && (
          <div className="tv-inline-alert">
            服务端尚未绑定 D1 数据库或配置 BETTER_AUTH_SECRET，请联系站点管理员完成部署配置。
          </div>
        )}

        <form className="tv-auth-form" onSubmit={(e) => void handleSubmit(e)}>
          {isBootstrap && (
            <label className="tv-field">
              <span>管理员昵称</span>
              <input
                type="text"
                className="tv-text-input"
                data-testid="auth-name-input"
                placeholder="管理员"
                value={name}
                onChange={(e) => setName(e.target.value)}
                autoComplete="name"
              />
            </label>
          )}

          <label className="tv-field">
            <span>邮箱账号</span>
            <input
              type="email"
              className="tv-text-input"
              data-testid="auth-email-input"
              placeholder="admin@example.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="username"
              autoFocus
              required
            />
          </label>

          <label className="tv-field">
            <span>登录密码</span>
            <input
              type="password"
              className="tv-text-input"
              data-testid="auth-password-input"
              placeholder={isBootstrap ? '请设置至少 8 位密码' : '输入密码'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete={isBootstrap ? 'new-password' : 'current-password'}
              required
            />
          </label>

          {errorMsg && (
            <div className="tv-inline-alert" data-testid="auth-error-msg">
              {errorMsg}
            </div>
          )}

          <div className="tv-auth-form-actions">
            <button type="button" className="tv-pill-btn is-subtle" onClick={onClose}>
              取消
            </button>
            <button
              type="submit"
              className="tv-pill-btn is-primary"
              data-testid="auth-submit-btn"
              disabled={submitting || !webAccess.authConfigured}
            >
              {submitting ? '处理中…' : isBootstrap ? '创建管理员并登录' : '立即登录'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
