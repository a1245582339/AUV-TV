import React, { useCallback, useEffect, useState } from 'react';
import {
  adminCreateUser,
  adminDeleteUser,
  adminListUsers,
  adminSaveAppDownloadUrl,
  adminUpdateUser,
  bootstrapWebAdmin,
  signInWebAccount,
  type WebAccessState,
  type WebAuthUser,
} from '../auth/webAccess';

interface AdminBackdoorViewProps {
  webAccess: WebAccessState;
  onSignOut: () => void;
  onBackToSettings: () => void;
}

export const AdminBackdoorView: React.FC<AdminBackdoorViewProps> = ({
  webAccess,
  onSignOut,
  onBackToSettings,
}) => {
  const isBootstrap = webAccess.needsBootstrap;
  const [loginName, setLoginName] = useState('管理员');
  const [loginEmail, setLoginEmail] = useState('');
  const [loginPassword, setLoginPassword] = useState('');
  const [loginSubmitting, setLoginSubmitting] = useState(false);
  const [loginError, setLoginError] = useState('');

  const [adminUsers, setAdminUsers] = useState<WebAuthUser[]>([]);
  const [adminLoading, setAdminLoading] = useState(false);
  const [adminError, setAdminError] = useState('');
  const [adminNotice, setAdminNotice] = useState('');
  const [newUserName, setNewUserName] = useState('');
  const [newUserEmail, setNewUserEmail] = useState('');
  const [newUserPassword, setNewUserPassword] = useState('');
  const [newUserRole, setNewUserRole] = useState<'user' | 'admin'>('user');
  const [newUserNetdisk, setNewUserNetdisk] = useState(true);
  const [creatingUser, setCreatingUser] = useState(false);
  const [downloadUrlDraft, setDownloadUrlDraft] = useState(webAccess.appDownloadUrl || '');
  const [savingDownloadUrl, setSavingDownloadUrl] = useState(false);

  const loadAdminData = useCallback(async () => {
    if (!webAccess.isAdmin || webAccess.isDesktopClient) return;
    setAdminLoading(true);
    setAdminError('');
    try {
      const data = await adminListUsers();
      setAdminUsers(data.users);
      setDownloadUrlDraft(data.appDownloadUrl || webAccess.appDownloadUrl || '');
    } catch (err) {
      setAdminError(err instanceof Error ? err.message : '读取用户列表失败');
    } finally {
      setAdminLoading(false);
    }
  }, [webAccess.appDownloadUrl, webAccess.isAdmin, webAccess.isDesktopClient]);

  useEffect(() => {
    if (webAccess.isAdmin && !webAccess.isDesktopClient) {
      void loadAdminData();
    }
  }, [loadAdminData, webAccess.isAdmin, webAccess.isDesktopClient]);

  const showAdminToast = (msg: string) => {
    setAdminNotice(msg);
    window.setTimeout(() => setAdminNotice(''), 2600);
  };

  const handleLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanEmail = loginEmail.trim().toLowerCase();
    if (!cleanEmail || !loginPassword) {
      setLoginError('请填写邮箱和密码');
      return;
    }
    if (isBootstrap && loginPassword.length < 8) {
      setLoginError('管理员密码长度至少需要 8 位');
      return;
    }
    setLoginSubmitting(true);
    setLoginError('');
    try {
      if (isBootstrap) {
        await bootstrapWebAdmin({
          name: loginName.trim() || '管理员',
          email: cleanEmail,
          password: loginPassword,
        });
      } else {
        await signInWebAccount(cleanEmail, loginPassword);
      }
      setLoginPassword('');
    } catch (err) {
      setLoginError(err instanceof Error ? err.message : '登录失败');
    } finally {
      setLoginSubmitting(false);
    }
  };

  const handleAdminCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newUserEmail.trim() || !newUserPassword.trim()) {
      setAdminError('请填写邮箱和初始密码');
      return;
    }
    setCreatingUser(true);
    setAdminError('');
    try {
      await adminCreateUser({
        name: newUserName.trim() || newUserEmail.trim().split('@')[0],
        email: newUserEmail.trim().toLowerCase(),
        password: newUserPassword,
        role: newUserRole,
        netdiskAllowed: newUserRole === 'admin' ? true : newUserNetdisk,
      });
      setNewUserName('');
      setNewUserEmail('');
      setNewUserPassword('');
      setNewUserRole('user');
      setNewUserNetdisk(true);
      showAdminToast('账号创建成功');
      await loadAdminData();
    } catch (err) {
      setAdminError(err instanceof Error ? err.message : '创建用户失败');
    } finally {
      setCreatingUser(false);
    }
  };

  const handleToggleUserNetdisk = async (u: WebAuthUser) => {
    setAdminError('');
    try {
      const updated = await adminUpdateUser({
        userId: u.id,
        netdiskAllowed: !u.netdiskAllowed,
      });
      setAdminUsers((prev) => prev.map((item) => (item.id === u.id ? updated : item)));
      showAdminToast(updated.netdiskAllowed ? '已开通网页端网盘权限' : '已关闭网页端网盘权限');
    } catch (err) {
      setAdminError(err instanceof Error ? err.message : '更新权限失败');
    }
  };

  const handleToggleUserBanned = async (u: WebAuthUser) => {
    setAdminError('');
    try {
      const updated = await adminUpdateUser({
        userId: u.id,
        banned: !u.banned,
      });
      setAdminUsers((prev) => prev.map((item) => (item.id === u.id ? updated : item)));
      showAdminToast(updated.banned ? '账号已禁用' : '账号已恢复');
    } catch (err) {
      setAdminError(err instanceof Error ? err.message : '更新账号状态失败');
    }
  };

  const handleDeleteUser = async (u: WebAuthUser) => {
    setAdminError('');
    try {
      await adminDeleteUser(u.id);
      setAdminUsers((prev) => prev.filter((item) => item.id !== u.id));
      showAdminToast(`已删除 ${u.email}`);
    } catch (err) {
      setAdminError(err instanceof Error ? err.message : '删除用户失败');
    }
  };

  const handleSaveDownloadUrl = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingDownloadUrl(true);
    setAdminError('');
    try {
      await adminSaveAppDownloadUrl(downloadUrlDraft);
      showAdminToast('客户端下载地址已保存');
    } catch (err) {
      setAdminError(err instanceof Error ? err.message : '保存下载地址失败');
    } finally {
      setSavingDownloadUrl(false);
    }
  };

  if (webAccess.isDesktopClient) {
    return (
      <section
        className="tv-settings-stage ph-no-capture"
        data-ph-no-capture="true"
        data-testid="admin-backdoor-view"
      >
        <div className="tv-settings-card">
          <div className="tv-section-topbar">
            <h2>桌面端本地模式</h2>
            <button type="button" className="tv-pill-btn is-subtle" onClick={onBackToSettings}>
              返回设置
            </button>
          </div>
          <p className="tv-admin-hint">桌面客户端走本机代理，无需网页端管理员鉴权。</p>
        </div>
      </section>
    );
  }

  return (
    <section
      className="tv-settings-stage ph-no-capture"
      data-ph-no-capture="true"
      data-testid="admin-backdoor-view"
    >
      <div className="tv-detail-nav-row">
        <button
          type="button"
          className="tv-pill-btn is-ghost"
          data-testid="admin-back-btn"
          onClick={onBackToSettings}
        >
          ← 返回设置
        </button>
      </div>

      {!webAccess.authenticated ? (
        <div className="tv-settings-card tv-admin-login-card" data-testid="admin-auth-modal">
          <h2>{isBootstrap ? '初始化管理员账号' : '管理员登录'}</h2>
          <p className="tv-auth-subtitle">
            {isBootstrap
              ? '首次部署，请设置管理员邮箱与登录密码。初始化后公开注册自动关闭。'
              : '仅限管理员与内部授权测试账号登录，公开注册已关闭。'}
          </p>

          {!webAccess.authConfigured && (
            <div className="tv-inline-alert">
              服务端尚未绑定 D1 数据库或配置 BETTER_AUTH_SECRET。
            </div>
          )}

          <form className="tv-auth-form" onSubmit={(e) => void handleLoginSubmit(e)}>
            {isBootstrap && (
              <label className="tv-field">
                <span>管理员昵称</span>
                <input
                  type="text"
                  className="tv-text-input"
                  data-testid="auth-name-input"
                  value={loginName}
                  onChange={(e) => setLoginName(e.target.value)}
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
                value={loginEmail}
                onChange={(e) => setLoginEmail(e.target.value)}
                autoComplete="username"
                required
              />
            </label>
            <label className="tv-field">
              <span>登录密码</span>
              <input
                type="password"
                className="tv-text-input"
                data-testid="auth-password-input"
                placeholder={isBootstrap ? '至少 8 位密码' : '输入密码'}
                value={loginPassword}
                onChange={(e) => setLoginPassword(e.target.value)}
                autoComplete={isBootstrap ? 'new-password' : 'current-password'}
                required
              />
            </label>

            {loginError && (
              <div className="tv-inline-alert" data-testid="auth-error-msg">
                {loginError}
              </div>
            )}

            <div className="tv-auth-form-actions">
              <button
                type="submit"
                className="tv-pill-btn is-primary"
                data-testid="auth-submit-btn"
                disabled={loginSubmitting || !webAccess.authConfigured}
              >
                {loginSubmitting ? '处理中…' : isBootstrap ? '创建管理员并登录' : '登录'}
              </button>
            </div>
          </form>
        </div>
      ) : (
        <>
          <div className="tv-settings-card tv-account-card" data-testid="web-account-card">
            <div className="tv-section-topbar">
              <h2>当前授权状态</h2>
              <span
                className={`tv-perm-pill ${webAccess.canUseWebNetdisk ? 'is-ok' : 'is-locked'}`}
                data-testid="account-netdisk-status"
              >
                {webAccess.canUseWebNetdisk ? '网页端网盘已授权' : '网页端网盘未开通'}
              </span>
            </div>
            <div className="tv-setting-row">
              <div className="tv-setting-info">
                <strong>
                  {webAccess.user?.name} ({webAccess.user?.email})
                </strong>
                <span>{webAccess.isAdmin ? '管理员账号' : '普通 / 指定测试账号'}</span>
              </div>
              <button
                type="button"
                className="tv-pill-btn is-subtle"
                data-testid="admin-logout-btn"
                onClick={onSignOut}
              >
                退出登录
              </button>
            </div>
          </div>

          {webAccess.isAdmin && (
            <div className="tv-settings-card tv-admin-card" data-testid="admin-panel">
              <div className="tv-section-topbar">
                <h2>管理员后台 · 授权用户管理</h2>
                <div className="tv-row-btns">
                  {adminNotice && <span className="tv-save-toast">{adminNotice}</span>}
                  <button
                    type="button"
                    className="tv-text-action-btn"
                    onClick={() => void loadAdminData()}
                  >
                    刷新列表
                  </button>
                </div>
              </div>

              {adminError && (
                <div className="tv-inline-alert" data-testid="admin-error-banner">
                  {adminError}
                </div>
              )}

              <form
                className="tv-admin-create-form"
                data-testid="admin-create-user-form"
                onSubmit={(e) => void handleAdminCreateUser(e)}
              >
                <h3>新增指定用户</h3>
                <div className="tv-admin-form-grid">
                  <input
                    type="text"
                    className="tv-text-input"
                    data-testid="admin-new-name"
                    placeholder="昵称（选填）"
                    value={newUserName}
                    onChange={(e) => setNewUserName(e.target.value)}
                  />
                  <input
                    type="email"
                    className="tv-text-input"
                    data-testid="admin-new-email"
                    placeholder="用户邮箱（必填）"
                    value={newUserEmail}
                    onChange={(e) => setNewUserEmail(e.target.value)}
                    required
                  />
                  <input
                    type="password"
                    className="tv-text-input"
                    data-testid="admin-new-password"
                    placeholder="初始密码（至少 8 位）"
                    value={newUserPassword}
                    onChange={(e) => setNewUserPassword(e.target.value)}
                    required
                  />
                  <select
                    className="tv-text-input tv-select-input"
                    data-testid="admin-new-role"
                    value={newUserRole}
                    onChange={(e) => setNewUserRole(e.target.value === 'admin' ? 'admin' : 'user')}
                  >
                    <option value="user">普通 / 指定用户</option>
                    <option value="admin">管理员</option>
                  </select>
                </div>
                <div className="tv-admin-form-footer">
                  <label className="tv-checkbox-label">
                    <input
                      type="checkbox"
                      data-testid="admin-new-netdisk-checkbox"
                      checked={newUserRole === 'admin' ? true : newUserNetdisk}
                      disabled={newUserRole === 'admin'}
                      onChange={(e) => setNewUserNetdisk(e.target.checked)}
                    />
                    <span>允许该账号在网页端使用网盘功能</span>
                  </label>
                  <button
                    type="submit"
                    className="tv-pill-btn is-primary"
                    data-testid="admin-create-user-btn"
                    disabled={creatingUser}
                  >
                    {creatingUser ? '创建中…' : '创建用户'}
                  </button>
                </div>
              </form>

              <div className="tv-admin-users-section">
                <h3>账号列表（{adminUsers.length}）</h3>
                {adminLoading ? (
                  <div className="tv-drive-empty">加载中…</div>
                ) : adminUsers.length === 0 ? (
                  <div className="tv-drive-empty">暂无用户</div>
                ) : (
                  <div className="tv-admin-users-list" data-testid="admin-users-list">
                    {adminUsers.map((u) => {
                      const isSelf = u.id === webAccess.user?.id;
                      return (
                        <div
                          key={u.id}
                          className={`tv-admin-user-row ${u.banned ? 'is-banned' : ''}`}
                          data-testid={`admin-user-row-${u.email}`}
                        >
                          <div className="tv-admin-user-meta">
                            <div className="tv-admin-user-title">
                              <strong>{u.name}</strong>
                              <span className="tv-admin-user-email">{u.email}</span>
                              <span
                                className={`tv-role-chip ${u.role === 'admin' ? 'is-admin' : ''}`}
                              >
                                {u.role === 'admin' ? '管理员' : '用户'}
                              </span>
                              {u.banned && <span className="tv-role-chip is-banned">已禁用</span>}
                            </div>
                          </div>
                          <div className="tv-row-btns">
                            {u.role !== 'admin' && (
                              <button
                                type="button"
                                className={`tv-pill-btn is-subtle ${u.netdiskAllowed ? 'is-active' : ''}`}
                                data-testid={`admin-toggle-netdisk-${u.email}`}
                                onClick={() => void handleToggleUserNetdisk(u)}
                              >
                                {u.netdiskAllowed ? '网盘：已开通' : '网盘：已关闭'}
                              </button>
                            )}
                            {!isSelf && (
                              <>
                                <button
                                  type="button"
                                  className="tv-pill-btn is-subtle"
                                  onClick={() => void handleToggleUserBanned(u)}
                                >
                                  {u.banned ? '恢复' : '禁用'}
                                </button>
                                <button
                                  type="button"
                                  className="tv-pill-btn is-subtle tv-danger-btn"
                                  onClick={() => void handleDeleteUser(u)}
                                >
                                  删除
                                </button>
                              </>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              <form
                className="tv-admin-download-form"
                data-testid="admin-download-url-form"
                onSubmit={(e) => void handleSaveDownloadUrl(e)}
              >
                <h3>桌面客户端 App 下载地址</h3>
                <div className="tv-config-form">
                  <input
                    type="url"
                    className="tv-text-input"
                    data-testid="admin-download-url-input"
                    placeholder="https://github.com/your-org/tvbox-web/releases/latest"
                    value={downloadUrlDraft}
                    onChange={(e) => setDownloadUrlDraft(e.target.value)}
                  />
                  <button
                    type="submit"
                    className="tv-pill-btn is-primary"
                    data-testid="admin-save-download-url-btn"
                    disabled={savingDownloadUrl}
                  >
                    {savingDownloadUrl ? '保存中…' : '保存下载地址'}
                  </button>
                </div>
              </form>
            </div>
          )}
        </>
      )}
    </section>
  );
};
