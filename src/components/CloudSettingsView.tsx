import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  adminCreateUser,
  adminDeleteUser,
  adminListUsers,
  adminSaveAppDownloadUrl,
  adminUpdateUser,
  type WebAccessState,
  type WebAuthUser,
} from '../auth/webAccess';
import { listNetdiskShareEpisodes } from '../engine/adapters/netdiskAdapter';
import {
  CLOUD_PROVIDER_META,
  listMyAliDriveFiles,
  listMyBaiduDriveFiles,
  listMyQuarkDriveFiles,
  type QuarkCloudFileEntry,
} from '../engine/cloudQrAuth';
import {
  getCloudCredentials,
  getPlayerSettings,
  isValidUcCookie,
  saveCloudCredentials,
  savePlayerSettings,
} from '../storage/localStore';
import type {
  CloudDriveCredentials,
  CloudProviderKey,
  PlayerCoreMode,
  PlayerSettings,
  TvBoxSubscription,
  VodDetail,
} from '../types/tvbox';
import { AppDownloadGateCard } from './AppDownloadGateModal';

interface CloudSettingsViewProps {
  mode: 'cloud' | 'settings';
  subscription: TvBoxSubscription | null;
  webAccess: WebAccessState;
  onOpenConfigModal: () => void;
  onReloadSubscription: () => void;
  onOpenQrLogin: (provider: CloudProviderKey) => void;
  onOpenDirectDetail: (detail: VodDetail) => void;
  onOpenAuthModal: () => void;
  onOpenAppDownloadGate: () => void;
  onSignOut: () => void;
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '';
  const gb = bytes / (1024 * 1024 * 1024);
  if (gb >= 1) return `${gb.toFixed(2)} GB`;
  const mb = bytes / (1024 * 1024);
  return `${mb.toFixed(1)} MB`;
}

export const CloudSettingsView: React.FC<CloudSettingsViewProps> = ({
  mode,
  subscription,
  webAccess,
  onOpenConfigModal,
  onReloadSubscription,
  onOpenQrLogin,
  onOpenDirectDetail,
  onOpenAuthModal,
  onOpenAppDownloadGate,
  onSignOut,
}) => {
  const [creds, setCreds] = useState<CloudDriveCredentials>(getCloudCredentials);
  const [settings, setSettings] = useState<PlayerSettings>(getPlayerSettings);
  const [savedBanner, setSavedBanner] = useState('');

  // Admin panel state (only active when webAccess.isAdmin on Web)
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
    if (mode === 'settings' && webAccess.isAdmin && !webAccess.isDesktopClient) {
      void loadAdminData();
    }
  }, [loadAdminData, mode, webAccess.isAdmin, webAccess.isDesktopClient]);

  const showAdminToast = (msg: string) => {
    setAdminNotice(msg);
    window.setTimeout(() => setAdminNotice(''), 2600);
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

  const [shareInput, setShareInput] = useState('');
  const [shareParsing, setShareParsing] = useState(false);
  const [shareError, setShareError] = useState('');

  const [activeBrowserDrive, setActiveBrowserDrive] = useState<'quark' | 'baidu' | 'ali'>('quark');
  const [folderStack, setFolderStack] = useState<Array<{ fid: string; name: string }>>([
    { fid: '0', name: '全部文件' },
  ]);
  const [driveFiles, setDriveFiles] = useState<QuarkCloudFileEntry[]>([]);
  const [driveLoading, setDriveLoading] = useState(false);
  const [driveError, setDriveError] = useState('');
  const driveReqSeqRef = useRef(0);

  useEffect(() => {
    const syncCreds = () => setCreds(getCloudCredentials());
    window.addEventListener('tvbox-cloud-creds-updated', syncCreds);
    return () => window.removeEventListener('tvbox-cloud-creds-updated', syncCreds);
  }, []);

  const currentFolder = folderStack[folderStack.length - 1];
  const hasQuark = Boolean(creds.quarkCookie.trim());
  const hasUc = isValidUcCookie(creds.ucCookie);
  const hasBaidu = Boolean(creds.baiduCookie.trim());
  const hasAli = Boolean(creds.aliRefreshToken.trim());
  const hasPan123 = Boolean(creds.pan123Token.trim());
  const hasBili = Boolean(creds.biliCookie.trim());
  const hasBrowsableDrive = hasQuark || hasBaidu || hasAli;

  const rootFidForDrive = (drive: 'quark' | 'baidu' | 'ali'): string =>
    drive === 'baidu' ? '/' : drive === 'ali' ? 'root' : '0';

  const switchBrowserDrive = (drive: 'quark' | 'baidu' | 'ali') => {
    driveReqSeqRef.current += 1;
    setActiveBrowserDrive(drive);
    setDriveFiles([]);
    setDriveError('');
    setFolderStack([{ fid: rootFidForDrive(drive), name: '全部文件' }]);
  };

  useEffect(() => {
    if (activeBrowserDrive === 'quark' && !hasQuark) {
      if (hasBaidu) switchBrowserDrive('baidu');
      else if (hasAli) switchBrowserDrive('ali');
    } else if (activeBrowserDrive === 'baidu' && !hasBaidu) {
      if (hasQuark) switchBrowserDrive('quark');
      else if (hasAli) switchBrowserDrive('ali');
    } else if (activeBrowserDrive === 'ali' && !hasAli) {
      if (hasQuark) switchBrowserDrive('quark');
      else if (hasBaidu) switchBrowserDrive('baidu');
    }
  }, [activeBrowserDrive, hasAli, hasBaidu, hasQuark]);

  const loadDriveFolder = useCallback(async (drive: 'quark' | 'baidu' | 'ali', fid: string) => {
    const reqSeq = ++driveReqSeqRef.current;
    const cur = getCloudCredentials();
    if (
      (drive === 'quark' && !cur.quarkCookie.trim()) ||
      (drive === 'baidu' && !cur.baiduCookie.trim()) ||
      (drive === 'ali' && !cur.aliRefreshToken.trim())
    ) {
      setDriveFiles([]);
      setDriveLoading(false);
      return;
    }
    setDriveLoading(true);
    setDriveError('');
    try {
      const files =
        drive === 'baidu'
          ? await listMyBaiduDriveFiles(fid)
          : drive === 'ali'
            ? await listMyAliDriveFiles(fid)
            : await listMyQuarkDriveFiles(fid);
      if (driveReqSeqRef.current !== reqSeq) return;
      setDriveFiles(files);
    } catch (err) {
      if (driveReqSeqRef.current !== reqSeq) return;
      setDriveError(err instanceof Error ? err.message : '读取目录失败');
    } finally {
      if (driveReqSeqRef.current === reqSeq) {
        setDriveLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    if (mode === 'cloud' && webAccess.canUseWebNetdisk && hasBrowsableDrive) {
      void loadDriveFolder(activeBrowserDrive, currentFolder.fid);
    }
  }, [
    activeBrowserDrive,
    currentFolder.fid,
    hasBrowsableDrive,
    loadDriveFolder,
    mode,
    webAccess.canUseWebNetdisk,
  ]);

  const handleLogoutProvider = (provider: CloudProviderKey) => {
    const next = { ...creds };
    if (provider === 'quark') {
      next.quarkCookie = '';
      next.quarkNickname = '';
      setDriveFiles([]);
    } else if (provider === 'uc') {
      next.ucCookie = '';
      next.ucNickname = '';
    } else if (provider === 'baidu') {
      next.baiduCookie = '';
      next.baiduNickname = '';
    } else if (provider === 'ali') {
      next.aliRefreshToken = '';
      next.aliNickname = '';
    } else if (provider === 'pan123') {
      next.pan123Token = '';
      next.pan123Nickname = '';
    } else if (provider === 'bili') {
      next.biliCookie = '';
      next.biliNickname = '';
    }
    setCreds(next);
    saveCloudCredentials(next);
  };

  const handleParseShareLink = async (e: React.FormEvent) => {
    e.preventDefault();
    const clean = shareInput.trim();
    if (!clean) return;
    setShareParsing(true);
    setShareError('');
    try {
      const { provider, episodes } = await listNetdiskShareEpisodes(clean);
      if (episodes.length === 0) {
        setShareError('未找到可播放的视频文件，请检查链接或提取码');
        return;
      }
      const meta = CLOUD_PROVIDER_META[provider];
      onOpenDirectDetail({
        vod_id: `cloud_share_${Date.now()}`,
        vod_name: episodes[0].name.replace(/\.[^.]+$/, ''),
        vod_pic: '',
        vod_remarks: `共 ${episodes.length} 集`,
        siteKey: 'quark_cloud',
        siteName: meta.brandName,
        playLines: [
          {
            name: meta.alias,
            siteKey: 'quark_cloud',
            siteName: meta.brandName,
            upstreamHost: `${meta.alias}云盘`,
            streamFingerprint: episodes[0].url,
            cloudProvider: provider,
            shareUrl: clean,
            episodes,
          },
        ],
      });
    } catch (err) {
      setShareError(err instanceof Error ? err.message : '解析链接失败');
    } finally {
      setShareParsing(false);
    }
  };

  const handlePlayMyCloudVideo = (targetFile: QuarkCloudFileEntry) => {
    const videoSiblings = driveFiles.filter((f) => f.isVideo);
    const meta = CLOUD_PROVIDER_META[activeBrowserDrive];
    const buildDirectUrl = (f: QuarkCloudFileEntry): string => {
      if (activeBrowserDrive === 'baidu') {
        return `nd:baidu:direct:${encodeURIComponent(f.extraId || f.fid)}`;
      }
      if (activeBrowserDrive === 'ali') {
        return `nd:ali:direct:${f.extraId || ''}:${f.fid}:${encodeURIComponent(f.fileName)}`;
      }
      return `nd:quark:direct:${f.fid}:${encodeURIComponent(f.fileName)}`;
    };

    const episodes = videoSiblings.map((f) => ({
      name: f.fileName.replace(/\.[^.]+$/, ''),
      subLabel: formatBytes(f.sizeBytes) || undefined,
      url: buildDirectUrl(f),
      is4K: /4k|2160p|uhd|hdr|dv/i.test(f.fileName) || f.sizeBytes > 3 * 1024 * 1024 * 1024,
      isMkv: /\.mkv$/i.test(f.fileName),
      netdiskType: activeBrowserDrive,
    }));

    const targetStem = targetFile.fileName.replace(/\.[^.]+$/, '');
    const reordered = [
      ...episodes.filter((e) => e.name === targetStem),
      ...episodes.filter((e) => e.name !== targetStem),
    ];

    const playLines =
      activeBrowserDrive === 'quark'
        ? [
            {
              name: '夸父原画',
              siteKey: 'quark_cloud',
              siteName: meta.brandName,
              upstreamHost: `${meta.alias}云盘`,
              streamFingerprint: reordered[0]?.url || targetFile.fid,
              cloudProvider: 'quark' as const,
              episodes: reordered,
            },
            {
              name: '夸父普画',
              siteKey: 'quark_cloud',
              siteName: meta.brandName,
              upstreamHost: `${meta.alias}云盘`,
              streamFingerprint: `hls:${reordered[0]?.url || targetFile.fid}`,
              cloudProvider: 'quark' as const,
              episodes: reordered.map((ep) => ({
                ...ep,
                url: ep.url.replace(/^nd:quark:direct:/, 'nd:quark:directhls:'),
              })),
            },
          ]
        : [
            {
              name: meta.alias,
              siteKey: `${activeBrowserDrive}_cloud`,
              siteName: meta.brandName,
              upstreamHost: `${meta.alias}云盘`,
              streamFingerprint: reordered[0]?.url || targetFile.fid,
              cloudProvider: activeBrowserDrive,
              episodes: reordered,
            },
          ];

    onOpenDirectDetail({
      vod_id: `${activeBrowserDrive}_my_${targetFile.fid}`,
      vod_name: targetStem,
      vod_pic: '',
      vod_remarks: formatBytes(targetFile.sizeBytes) || undefined,
      siteKey: `${activeBrowserDrive}_cloud`,
      siteName: meta.brandName,
      playLines,
    });
  };

  const handleSaveManualCreds = (e: React.FormEvent) => {
    e.preventDefault();
    saveCloudCredentials(creds);
    setSavedBanner('已保存');
    window.setTimeout(() => setSavedBanner(''), 2200);
  };

  const updateSetting = <K extends keyof PlayerSettings>(key: K, val: PlayerSettings[K]) => {
    const next = { ...settings, [key]: val };
    setSettings(next);
    savePlayerSettings(next);
  };

  if (mode === 'cloud') {
    if (!webAccess.isDesktopClient && !webAccess.loaded) {
      return (
        <section className="tv-settings-stage" data-testid="cloud-drive-view">
          <div className="tv-loading-stage">
            <div className="tv-spinner" />
            <span>检查访问权限…</span>
          </div>
        </section>
      );
    }

    if (!webAccess.canUseWebNetdisk) {
      return (
        <section className="tv-settings-stage" data-testid="cloud-drive-view">
          <AppDownloadGateCard
            webAccess={webAccess}
            onOpenLogin={onOpenAuthModal}
            onSignOut={onSignOut}
          />
        </section>
      );
    }

    const accountCards: Array<{
      key: CloudProviderKey;
      brand: string;
      alias: string;
      loggedIn: boolean;
      nickname: string;
    }> = [
      {
        key: 'quark',
        brand: '夸克网盘',
        alias: '夸父',
        loggedIn: hasQuark,
        nickname: creds.quarkNickname || '已连接',
      },
      {
        key: 'uc',
        brand: 'UC网盘',
        alias: '优汐',
        loggedIn: hasUc,
        nickname: creds.ucNickname || '已连接',
      },
      {
        key: 'baidu',
        brand: '百度网盘',
        alias: '嘟嘟',
        loggedIn: hasBaidu,
        nickname: creds.baiduNickname || '已连接',
      },
      {
        key: 'ali',
        brand: '阿里云盘',
        alias: '阿狸',
        loggedIn: hasAli,
        nickname: creds.aliNickname || '已连接',
      },
      {
        key: 'pan123',
        brand: '123云盘',
        alias: '123',
        loggedIn: hasPan123,
        nickname: creds.pan123Nickname || '已连接',
      },
      {
        key: 'bili',
        brand: '哔哩哔哩',
        alias: 'B站',
        loggedIn: hasBili,
        nickname: creds.biliNickname || '已连接',
      },
    ];

    return (
      <section className="tv-settings-stage" data-testid="cloud-drive-view">
        <div className="tv-settings-card">
          <div className="tv-section-topbar">
            <h2>网盘账号</h2>
            {savedBanner && <span className="tv-save-toast">{savedBanner}</span>}
          </div>

          <div className="tv-cloud-accounts-grid" data-testid="cloud-qr-cards">
            {accountCards.map((card) => (
              <div
                key={card.key}
                className={`tv-cloud-account-card ${card.loggedIn ? 'is-logged-in' : ''}`}
              >
                <div className="tv-cloud-card-head">
                  <div className="tv-cloud-brand-row">
                    <strong>{card.brand}</strong>
                    <span className="tv-cloud-alias-chip">{card.alias}</span>
                  </div>
                  <span className={`tv-status-dot ${card.loggedIn ? 'is-ok' : ''}`}>
                    {card.loggedIn ? card.nickname : '未登录'}
                  </span>
                </div>
                <div className="tv-row-btns">
                  <button
                    type="button"
                    className={`tv-pill-btn is-subtle ${card.loggedIn ? '' : 'is-primary'}`}
                    data-testid={`qr-login-btn-${card.key}`}
                    onClick={() => onOpenQrLogin(card.key)}
                  >
                    {card.loggedIn ? '切换账号' : '登录'}
                  </button>
                  {card.loggedIn && (
                    <button
                      type="button"
                      className="tv-pill-btn is-subtle"
                      onClick={() => handleLogoutProvider(card.key)}
                    >
                      退出
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>

          <div className="tv-cloud-share-box">
            <h3>分享链接播放</h3>
            <form className="tv-config-form" onSubmit={handleParseShareLink}>
              <input
                type="text"
                className="tv-text-input"
                placeholder="粘贴夸克 / UC / 百度 / 阿里 / 123云盘分享链接"
                value={shareInput}
                onChange={(e) => setShareInput(e.target.value)}
              />
              <button
                type="submit"
                className="tv-pill-btn is-primary"
                disabled={shareParsing || !shareInput.trim()}
              >
                {shareParsing ? '打开中…' : '打开'}
              </button>
            </form>
            {shareError && <div className="tv-inline-alert">{shareError}</div>}
          </div>

          {hasBrowsableDrive && (
            <div className="tv-my-drive-browser" data-testid="quark-drive-browser">
              <div className="tv-row-btns" style={{ marginBottom: 10 }}>
                {hasQuark && (
                  <button
                    type="button"
                    data-testid="drive-tab-quark"
                    className={`tv-pill-btn is-subtle ${activeBrowserDrive === 'quark' ? 'is-active' : ''}`}
                    onClick={() => switchBrowserDrive('quark')}
                  >
                    夸克网盘
                  </button>
                )}
                {hasBaidu && (
                  <button
                    type="button"
                    data-testid="drive-tab-baidu"
                    className={`tv-pill-btn is-subtle ${activeBrowserDrive === 'baidu' ? 'is-active' : ''}`}
                    onClick={() => switchBrowserDrive('baidu')}
                  >
                    百度网盘
                  </button>
                )}
                {hasAli && (
                  <button
                    type="button"
                    data-testid="drive-tab-ali"
                    className={`tv-pill-btn is-subtle ${activeBrowserDrive === 'ali' ? 'is-active' : ''}`}
                    onClick={() => switchBrowserDrive('ali')}
                  >
                    阿里云盘
                  </button>
                )}
              </div>
              <div className="tv-section-topbar">
                <div className="tv-drive-breadcrumbs">
                  {folderStack.map((crumb, idx) => (
                    <React.Fragment key={crumb.fid}>
                      {idx > 0 && <span className="tv-crumb-sep">/</span>}
                      <button
                        type="button"
                        className="tv-link-btn"
                        onClick={() => setFolderStack(folderStack.slice(0, idx + 1))}
                      >
                        {crumb.name}
                      </button>
                    </React.Fragment>
                  ))}
                </div>
                <button
                  type="button"
                  className="tv-text-action-btn"
                  onClick={() => void loadDriveFolder(activeBrowserDrive, currentFolder.fid)}
                >
                  刷新
                </button>
              </div>

              {driveLoading ? (
                <div className="tv-drive-empty">加载中…</div>
              ) : driveError ? (
                <div className="tv-inline-alert">{driveError}</div>
              ) : driveFiles.length === 0 ? (
                <div className="tv-drive-empty">空文件夹</div>
              ) : (
                <div className="tv-drive-file-list">
                  {driveFiles.map((entry) => (
                    <button
                      key={entry.fid}
                      type="button"
                      className="tv-drive-file-row"
                      disabled={!entry.isDir && !entry.isVideo}
                      onClick={() => {
                        if (entry.isDir) {
                          setFolderStack([...folderStack, { fid: entry.fid, name: entry.fileName }]);
                        } else if (entry.isVideo) {
                          handlePlayMyCloudVideo(entry);
                        }
                      }}
                    >
                      <span className="tv-drive-file-name">
                        {entry.isDir ? '📁' : entry.isVideo ? '🎬' : '📄'} {entry.fileName}
                      </span>
                      <span className="tv-drive-file-meta">
                        {entry.isDir ? '文件夹' : formatBytes(entry.sizeBytes)}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          <details className="tv-manual-creds-details">
            <summary>高级凭证与自建服务</summary>
            <form className="tv-form-grid" onSubmit={handleSaveManualCreds}>
              <label className="tv-field">
                <span>夸克网盘 Cookie</span>
                <input
                  type="password"
                  className="tv-text-input"
                  data-testid="quark-cookie-input"
                  placeholder="粘贴 Cookie"
                  value={creds.quarkCookie}
                  onChange={(e) => setCreds({ ...creds, quarkCookie: e.target.value })}
                />
              </label>

              <label className="tv-field">
                <span>UC网盘 Cookie</span>
                <input
                  type="password"
                  className="tv-text-input"
                  data-testid="uc-cookie-input"
                  placeholder="粘贴 Cookie"
                  value={creds.ucCookie}
                  onChange={(e) => setCreds({ ...creds, ucCookie: e.target.value })}
                />
              </label>

              <label className="tv-field">
                <span>百度网盘 Cookie</span>
                <input
                  type="password"
                  className="tv-text-input"
                  data-testid="baidu-cookie-input"
                  placeholder="粘贴含 BDUSS 的 Cookie"
                  value={creds.baiduCookie}
                  onChange={(e) => setCreds({ ...creds, baiduCookie: e.target.value })}
                />
              </label>

              <label className="tv-field">
                <span>阿里云盘 Refresh Token</span>
                <input
                  type="password"
                  className="tv-text-input"
                  placeholder="粘贴 refresh_token"
                  value={creds.aliRefreshToken}
                  onChange={(e) => setCreds({ ...creds, aliRefreshToken: e.target.value })}
                />
              </label>

              <label className="tv-field">
                <span>123云盘 Token</span>
                <input
                  type="password"
                  className="tv-text-input"
                  placeholder="粘贴 Bearer Token"
                  value={creds.pan123Token}
                  onChange={(e) => setCreds({ ...creds, pan123Token: e.target.value })}
                />
              </label>

              <label className="tv-field">
                <span>AList / OpenList 地址</span>
                <input
                  type="text"
                  className="tv-text-input"
                  placeholder="选填服务地址"
                  value={creds.alistBaseUrl}
                  onChange={(e) => setCreds({ ...creds, alistBaseUrl: e.target.value })}
                />
              </label>

              <div className="tv-form-actions">
                <button
                  type="submit"
                  className="tv-pill-btn is-primary"
                  data-testid="save-cloud-creds-btn"
                >
                  保存
                </button>
              </div>
            </form>
          </details>
        </div>
      </section>
    );
  }

  return (
    <section className="tv-settings-stage" data-testid="settings-view">
      {!webAccess.isDesktopClient && (
        <div className="tv-settings-card tv-account-card" data-testid="web-account-card">
          <div className="tv-section-topbar">
            <h2>网页端账号与网盘权限</h2>
            {webAccess.canUseWebNetdisk ? (
              <span className="tv-perm-pill is-ok" data-testid="account-netdisk-status">
                网页端网盘已授权
              </span>
            ) : (
              <span className="tv-perm-pill is-locked" data-testid="account-netdisk-status">
                网盘仅限客户端 App
              </span>
            )}
          </div>

          <div className="tv-setting-row">
            <div className="tv-setting-info">
              <strong>
                {webAccess.authenticated && webAccess.user
                  ? `${webAccess.user.name} (${webAccess.user.email})`
                  : '当前为访客模式'}
              </strong>
              <span>
                {webAccess.authenticated && webAccess.user
                  ? webAccess.isAdmin
                    ? '角色：管理员 · 可管理指定授权用户并无限制使用网页端网盘'
                    : webAccess.canUseWebNetdisk
                      ? '角色：授权用户 · 已开通网页端网盘检索与播放权限'
                      : '角色：普通用户 · 网页端网盘未开通，请下载桌面客户端或联系管理员授权'
                  : '访客可正常使用在线点播与直播；网盘功能请下载桌面客户端或登录授权账号'}
              </span>
            </div>
            <div className="tv-row-btns">
              {!webAccess.canUseWebNetdisk && (
                <button
                  type="button"
                  className="tv-pill-btn is-subtle"
                  data-testid="settings-download-app-btn"
                  onClick={onOpenAppDownloadGate}
                >
                  下载客户端 App
                </button>
              )}
              {webAccess.authenticated ? (
                <button
                  type="button"
                  className="tv-pill-btn is-subtle"
                  data-testid="settings-logout-btn"
                  onClick={onSignOut}
                >
                  退出登录
                </button>
              ) : (
                <button
                  type="button"
                  className="tv-pill-btn is-primary"
                  data-testid="settings-login-btn"
                  onClick={onOpenAuthModal}
                >
                  {webAccess.needsBootstrap ? '初始化管理员' : '登录账号'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {!webAccess.isDesktopClient && webAccess.isAdmin && (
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
                          <span className={`tv-role-chip ${u.role === 'admin' ? 'is-admin' : ''}`}>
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
                              data-testid={`admin-toggle-ban-${u.email}`}
                              onClick={() => void handleToggleUserBanned(u)}
                            >
                              {u.banned ? '恢复' : '禁用'}
                            </button>
                            <button
                              type="button"
                              className="tv-pill-btn is-subtle tv-danger-btn"
                              data-testid={`admin-delete-user-${u.email}`}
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
            <p className="tv-admin-hint">
              非授权访客在网页端尝试使用网盘功能时，将展示此下载链接引导安装桌面客户端（可填写
              GitHub Releases、R2 或自定义安装包页面地址）。
            </p>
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

      <div className="tv-settings-card">
        <h2>偏好设置</h2>

        <div className="tv-settings-rows">
          <div className="tv-setting-row">
            <div className="tv-setting-info">
              <strong>订阅地址</strong>
              <span>{subscription ? subscription.sourceUrl : '未设置'}</span>
            </div>
            <div className="tv-row-btns">
              <button type="button" className="tv-pill-btn is-subtle" onClick={onOpenConfigModal}>
                更换
              </button>
              {subscription && (
                <button
                  type="button"
                  className="tv-pill-btn is-subtle"
                  onClick={onReloadSubscription}
                >
                  刷新
                </button>
              )}
            </div>
          </div>

          <div className="tv-setting-row">
            <div className="tv-setting-info">
              <strong>自动跳过片头</strong>
              <span>播放剧集时自动跳过指定时长</span>
            </div>
            <div className="tv-row-btns">
              {[0, 30, 60, 90, 120].map((sec) => (
                <button
                  key={sec}
                  type="button"
                  className={`tv-pill-btn is-subtle ${settings.skipIntroSec === sec ? 'is-active' : ''}`}
                  onClick={() => updateSetting('skipIntroSec', sec)}
                >
                  {sec === 0 ? '关闭' : `${sec}秒`}
                </button>
              ))}
            </div>
          </div>

          <div className="tv-setting-row">
            <div className="tv-setting-info">
              <strong>广告过滤</strong>
              <span>自动过滤视频流中的插播片段</span>
            </div>
            <button
              type="button"
              className={`tv-pill-btn is-subtle ${settings.adFilter ? 'is-active' : ''}`}
              onClick={() => updateSetting('adFilter', !settings.adFilter)}
            >
              {settings.adFilter ? '开启' : '关闭'}
            </button>
          </div>

          <div className="tv-setting-row">
            <div className="tv-setting-info">
              <strong>杜比视界色彩修正</strong>
              <span>改善非 HDR 屏幕播放杜比视界片源时的偏色</span>
            </div>
            <button
              type="button"
              className={`tv-pill-btn is-subtle ${settings.dvToneMap ? 'is-active' : ''}`}
              onClick={() => updateSetting('dvToneMap', !settings.dvToneMap)}
            >
              {settings.dvToneMap ? '开启' : '关闭'}
            </button>
          </div>

          <div className="tv-setting-row">
            <div className="tv-setting-info">
              <strong>播放模式</strong>
              <span>根据视频格式自动匹配最佳播放方式</span>
            </div>
            <div className="tv-row-btns">
              {(
                [
                  ['auto', '自动'],
                  ['hls', '兼容'],
                  ['wasm4k', '增强'],
                ] as Array<[PlayerCoreMode, string]>
              ).map(([modeKey, lbl]) => (
                <button
                  key={modeKey}
                  type="button"
                  className={`tv-pill-btn is-subtle ${settings.preferredCore === modeKey ? 'is-active' : ''}`}
                  onClick={() => updateSetting('preferredCore', modeKey)}
                >
                  {lbl}
                </button>
              ))}
            </div>
          </div>

          <div className="tv-setting-row">
            <div className="tv-setting-info">
              <strong>自定义代理节点</strong>
              <span>留空默认使用内置连接</span>
            </div>
            <input
              type="text"
              className="tv-text-input is-compact"
              placeholder="选填代理地址"
              value={settings.customStreamProxy}
              onChange={(e) => updateSetting('customStreamProxy', e.target.value)}
            />
          </div>
        </div>
      </div>
    </section>
  );
};
