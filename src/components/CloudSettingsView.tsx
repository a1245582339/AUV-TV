import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BookOpen, Download, FolderOpen, RefreshCw, ShieldCheck, Sparkles } from 'lucide-react';
import { trackEvent } from '../analytics/posthog';
import {
  bootstrapWebAdmin,
  signInWebAccount,
  signOutWebAccount,
  type WebAccessState,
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
  clearSearchHistory,
  getCloudCredentials,
  getPlayerSettings,
  isValidUcCookie,
  saveCloudCredentials,
  savePlayerSettings,
} from '../storage/localStore';
import {
  clearAllPageCaches,
  getPageCacheStats,
  readCloudDirCache,
  writeCloudDirCache,
} from '../storage/pageCache';
import type {
  CloudDriveCredentials,
  CloudProviderKey,
  PlayerCoreMode,
  PlayerSettings,
  TvBoxSubscription,
  VodDetail,
} from '../types/tvbox';
import {
  DESKTOP_DOWNLOAD_PAGE_URL,
  formatVersion,
  getAutoCheckUpdates,
  getBuildAppVersion,
  normalizeVersion,
  openExternalUrl,
  type DesktopUpdaterState,
} from '../updater/desktopUpdater';
import { AppDownloadGateCard } from './AppDownloadGateModal';
import { MultiDeviceSyncCard } from './MultiDeviceSyncCard';
import { DOCS_SITE_URL } from './TopNavBar';
import { getJavaSpiderStatus, type JavaSpiderStatus } from '../engine/javaSpiderBridge';
import { checkNativeMpvAvailability, type MpvAvailability } from '../player/nativeMpvBridge';

interface CloudSettingsViewProps {
  mode: 'cloud' | 'settings';
  subscription: TvBoxSubscription | null;
  activeLiveUrl: string;
  webAccess: WebAccessState;
  onOpenConfigModal: () => void;
  onOpenLiveConfigModal: () => void;
  onClearCustomLiveUrl: () => void;
  onReloadSubscription: () => void;
  onClearWatchHistory: () => void;
  onOpenQrLogin: (provider: CloudProviderKey) => void;
  onOpenDirectDetail: (detail: VodDetail) => void;
  onOpenAdminBackdoor: () => void;
  onSignOut?: () => void | Promise<void>;
  onAuthChanged?: (nextState: WebAccessState) => void;
  onRefreshWebAccess?: () => void | Promise<void>;
  updaterState?: DesktopUpdaterState;
  onToggleAutoCheckUpdates?: (enabled: boolean) => void;
  onCheckForUpdates?: () => void;
  onOpenUpdateModal?: () => void;
  onOpenAppDataDir?: () => void | Promise<void>;
  onOpenExternalUrl?: (url: string) => void | Promise<void>;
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
  activeLiveUrl,
  webAccess,
  onOpenConfigModal,
  onOpenLiveConfigModal,
  onClearCustomLiveUrl,
  onReloadSubscription,
  onClearWatchHistory,
  onOpenQrLogin,
  onOpenDirectDetail,
  onOpenAdminBackdoor,
  onSignOut,
  onAuthChanged,
  onRefreshWebAccess,
  updaterState,
  onToggleAutoCheckUpdates,
  onCheckForUpdates,
  onOpenUpdateModal,
  onOpenAppDataDir,
  onOpenExternalUrl,
}) => {
  const [creds, setCreds] = useState<CloudDriveCredentials>(getCloudCredentials);
  const [settings, setSettings] = useState<PlayerSettings>(getPlayerSettings);
  const [savedBanner, setSavedBanner] = useState('');

  // Inline bottom Web Admin Login state
  const [adminLoginName, setAdminLoginName] = useState('管理员');
  const [adminLoginEmail, setAdminLoginEmail] = useState('');
  const [adminLoginPassword, setAdminLoginPassword] = useState('');
  const [adminLoginSubmitting, setAdminLoginSubmitting] = useState(false);
  const [adminLoginError, setAdminLoginError] = useState('');
  const [localAutoCheck, setLocalAutoCheck] = useState<boolean>(getAutoCheckUpdates);
  const [mpvAvailability, setMpvAvailability] = useState<MpvAvailability | null>(null);
  const [javaSpiderStatus, setJavaSpiderStatus] = useState<JavaSpiderStatus | null>(null);
  const [cacheStats, setCacheStats] = useState<{ entries: number; bytes: number }>(getPageCacheStats);

  useEffect(() => {
    if (mode === 'settings') {
      setCacheStats(getPageCacheStats());
    }
  }, [mode]);

  useEffect(() => {
    if (!webAccess.isDesktopClient) return;
    let active = true;
    void checkNativeMpvAvailability().then((res) => {
      if (active) setMpvAvailability(res);
    });
    void getJavaSpiderStatus().then((res) => {
      if (active) setJavaSpiderStatus(res);
    });
    return () => {
      active = false;
    };
  }, [webAccess.isDesktopClient]);

  // Hidden 5-tap trigger on version row to reach /admin backdoor
  const versionTapCountRef = useRef(0);
  const versionTapTimerRef = useRef<number | null>(null);
  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (versionTapTimerRef.current) window.clearTimeout(versionTapTimerRef.current);
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  const handleVersionTap = () => {
    if (webAccess.isDesktopClient) return;
    versionTapCountRef.current += 1;
    if (versionTapTimerRef.current) {
      window.clearTimeout(versionTapTimerRef.current);
    }
    if (versionTapCountRef.current >= 5) {
      versionTapCountRef.current = 0;
      onOpenAdminBackdoor();
      return;
    }
    versionTapTimerRef.current = window.setTimeout(() => {
      versionTapCountRef.current = 0;
    }, 3000);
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
    const rootFid = rootFidForDrive(drive);
    const cached = readCloudDirCache(drive, rootFid);
    setActiveBrowserDrive(drive);
    setDriveFiles(cached?.data || []);
    setDriveError('');
    setFolderStack([{ fid: rootFid, name: '全部文件' }]);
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

  const loadDriveFolder = useCallback(
    async (drive: 'quark' | 'baidu' | 'ali', fid: string, forceRefresh = false) => {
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

      const cached = readCloudDirCache(drive, fid);
      const hasCached = Boolean(cached);
      if (hasCached && cached) {
        setDriveFiles(cached.data);
        setDriveError('');
        setDriveLoading(false);
        if (cached.isFresh && !forceRefresh) {
          return;
        }
      } else {
        setDriveLoading(true);
      }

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
        writeCloudDirCache(drive, fid, files);
      } catch (err) {
        if (driveReqSeqRef.current !== reqSeq) return;
        if (!hasCached) {
          setDriveError(err instanceof Error ? err.message : '读取目录失败');
        }
      } finally {
        if (driveReqSeqRef.current === reqSeq) {
          setDriveLoading(false);
        }
      }
    },
    []
  );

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

  const showToast = (msg: string) => {
    setSavedBanner(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setSavedBanner(''), 2200);
  };

  const handleAdminLoginSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (webAccess.isDesktopClient) return;
    const cleanEmail = adminLoginEmail.trim().toLowerCase();
    if (!cleanEmail || !adminLoginPassword) {
      setAdminLoginError('请填写邮箱和密码');
      return;
    }
    if (webAccess.needsBootstrap && adminLoginPassword.length < 8) {
      setAdminLoginError('管理员密码长度至少需要 8 位');
      return;
    }
    setAdminLoginSubmitting(true);
    setAdminLoginError('');
    try {
      const nextState = webAccess.needsBootstrap
        ? await bootstrapWebAdmin({
            name: adminLoginName.trim() || '管理员',
            email: cleanEmail,
            password: adminLoginPassword,
          })
        : await signInWebAccount(cleanEmail, adminLoginPassword);
      setAdminLoginPassword('');
      onAuthChanged?.(nextState);
      if (onRefreshWebAccess) {
        void onRefreshWebAccess();
      }
      showToast(webAccess.needsBootstrap ? '管理员已初始化并登录' : '登录成功');
    } catch (err) {
      setAdminLoginError(err instanceof Error ? err.message : '登录失败');
    } finally {
      setAdminLoginSubmitting(false);
    }
  };

  const handleAdminSignOut = async () => {
    if (onSignOut) {
      await onSignOut();
    } else {
      const nextState = await signOutWebAccount();
      onAuthChanged?.(nextState);
    }
    showToast('已退出登录');
  };

  const handleOpenExternal = (url: string) => {
    if (onOpenExternalUrl) {
      void onOpenExternalUrl(url);
    } else {
      void openExternalUrl(url, webAccess.isDesktopClient);
    }
  };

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
    showToast('已保存');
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
            <span>加载中…</span>
          </div>
        </section>
      );
    }

    if (!webAccess.canUseWebNetdisk) {
      return (
        <section className="tv-settings-stage" data-testid="cloud-drive-view">
          <AppDownloadGateCard webAccess={webAccess} placement="cloud_gate" />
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

          <div className="tv-cloud-share-box ph-no-capture" data-ph-no-capture="true">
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
            <div
              className="tv-my-drive-browser ph-no-capture"
              data-ph-no-capture="true"
              data-testid="quark-drive-browser"
            >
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
                  onClick={() => void loadDriveFolder(activeBrowserDrive, currentFolder.fid, true)}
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

          <details className="tv-manual-creds-details ph-no-capture" data-ph-no-capture="true">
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

  const subLiveCount = subscription?.lives.length || 0;
  const appVersion =
    normalizeVersion(updaterState?.currentVersion) ||
    normalizeVersion(updaterState?.desktopEnv?.version) ||
    getBuildAppVersion();
  const appVersionTag = formatVersion(appVersion) || 'v0.0.0';
  const autoCheckUpdates = updaterState ? updaterState.autoCheckUpdates : localAutoCheck;
  const updaterPhase = updaterState?.phase ?? 'idle';
  const isUpdateBusy =
    updaterPhase === 'checking' || updaterPhase === 'downloading' || updaterPhase === 'installing';
  const availableUpdate = updaterState?.availableUpdate ?? null;
  const desktopEnv = updaterState?.desktopEnv ?? null;
  const platformLabel = desktopEnv?.platformLabel || '';
  const localProxyPort = desktopEnv?.proxyPort ?? 0;

  return (
    <section className="tv-settings-stage" data-testid="settings-view">
      <MultiDeviceSyncCard
        creds={creds}
        onOpenQrLogin={onOpenQrLogin}
        webAccess={webAccess}
      />

      <div className="tv-settings-card tv-settings-section-gap">
        <div className="tv-section-topbar">
          <h2>数据源配置</h2>
          {savedBanner && <span className="tv-save-toast">{savedBanner}</span>}
        </div>

        <div className="tv-settings-rows">
          <div
            className="tv-setting-row ph-no-capture"
            data-ph-no-capture="true"
            data-testid="settings-vod-source-row"
          >
            <div className="tv-setting-info">
              <strong>点播源</strong>
              <span>{subscription ? subscription.sourceUrl : '未配置（首页展示豆瓣热播）'}</span>
            </div>
            <div className="tv-row-btns">
              <button
                type="button"
                className="tv-pill-btn is-subtle is-primary"
                data-testid="settings-vod-config-btn"
                onClick={onOpenConfigModal}
              >
                {subscription ? '更换' : '配置'}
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

          <div
            className="tv-setting-row ph-no-capture"
            data-ph-no-capture="true"
            data-testid="settings-live-source-row"
          >
            <div className="tv-setting-info">
              <strong>直播源</strong>
              <span>
                {activeLiveUrl
                  ? activeLiveUrl
                  : subLiveCount > 0
                    ? `跟随点播订阅内置直播源（${subLiveCount} 路）`
                    : '未单独配置'}
              </span>
            </div>
            <div className="tv-row-btns">
              <button
                type="button"
                className="tv-pill-btn is-subtle"
                data-testid="settings-live-config-btn"
                onClick={onOpenLiveConfigModal}
              >
                {activeLiveUrl ? '更换' : '配置'}
              </button>
              {activeLiveUrl && (
                <button
                  type="button"
                  className="tv-pill-btn is-subtle"
                  data-testid="settings-live-reset-btn"
                  onClick={() => {
                    onClearCustomLiveUrl();
                  }}
                >
                  重置
                </button>
              )}
            </div>
          </div>

          <div className="tv-setting-row ph-no-capture" data-ph-no-capture="true">
            <div className="tv-setting-info">
              <strong>自定义代理节点</strong>
              <span>
                {webAccess.isDesktopClient
                  ? '留空默认使用本机 32 线程高速代理（仅高级用户填写）'
                  : '留空默认使用网页内置代理'}
              </span>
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

      {webAccess.isDesktopClient && (
        <div
          className="tv-settings-card tv-settings-section-gap"
          data-testid="settings-software-update-card"
        >
          <h2>软件更新</h2>

          <div className="tv-settings-rows">
            <div className="tv-setting-row" data-testid="settings-auto-update-row">
              <div className="tv-setting-info">
                <strong>自动检查更新</strong>
                <span>启动应用时自动检查是否有新版本。</span>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={autoCheckUpdates}
                aria-label="自动检查更新"
                data-testid="auto-update-toggle"
                className={`tv-toggle-switch ${autoCheckUpdates ? 'is-on' : ''}`}
                onClick={() => {
                  const next = !autoCheckUpdates;
                  setLocalAutoCheck(next);
                  onToggleAutoCheckUpdates?.(next);
                }}
              >
                <span className="tv-toggle-thumb" />
              </button>
            </div>

            <div className="tv-setting-row" data-testid="settings-check-update-row">
              <div className="tv-setting-info">
                <div className="tv-setting-title-inline">
                  <strong>版本与更新</strong>
                  {availableUpdate && (
                    <button
                      type="button"
                      className="tv-update-available-pill"
                      data-testid="settings-update-available-pill"
                      onClick={() => onOpenUpdateModal?.()}
                    >
                      <Sparkles size={11} aria-hidden="true" />
                      <span>
                        {updaterPhase === 'ready-to-relaunch'
                          ? `${formatVersion(availableUpdate.version)} 待重启`
                          : `发现 ${formatVersion(availableUpdate.version)}`}
                      </span>
                    </button>
                  )}
                </div>
                <span>
                  当前版本：{appVersionTag}
                  {platformLabel ? ` · ${platformLabel}` : ''}
                </span>
              </div>
              <button
                type="button"
                className="tv-pill-btn is-subtle is-primary tv-check-update-btn"
                data-testid="check-update-btn"
                disabled={isUpdateBusy}
                onClick={() => onCheckForUpdates?.()}
              >
                <RefreshCw
                  size={13}
                  className={isUpdateBusy ? 'tv-spin-icon' : undefined}
                  aria-hidden="true"
                />
                <span>
                  {updaterPhase === 'checking'
                    ? '检查中…'
                    : updaterPhase === 'downloading'
                      ? '下载中…'
                      : updaterPhase === 'installing'
                        ? '安装中…'
                        : '立即检查更新'}
                </span>
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="tv-settings-card tv-settings-section-gap">
        <h2>播放设置</h2>

        <div className="tv-settings-rows">
          <div className="tv-setting-row">
            <div className="tv-setting-info">
              <strong>播放模式</strong>
              <span>
                {webAccess.isDesktopClient
                  ? '自动模式优先使用内置 libmpv + libplacebo 真 HDR 引擎；兼容模式回退 WebView'
                  : '根据视频格式自动匹配最佳播放方式'}
              </span>
            </div>
            <div className="tv-row-btns">
              {(
                [
                  ['auto', webAccess.isDesktopClient ? '自动 (HDR)' : '自动'],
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
              <strong>自动跳过片尾</strong>
              <span>临近片尾时自动切换下一集</span>
            </div>
            <div className="tv-row-btns">
              {[0, 30, 60, 90, 120].map((sec) => (
                <button
                  key={sec}
                  type="button"
                  className={`tv-pill-btn is-subtle ${settings.skipOutroSec === sec ? 'is-active' : ''}`}
                  onClick={() => updateSetting('skipOutroSec', sec)}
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

          {webAccess.isDesktopClient ? (
            <div className="tv-setting-row" data-testid="settings-hdr-passthrough-row">
              <div className="tv-setting-info">
                <strong>HDR / 杜比视界直出</strong>
                <span>开启后通过 libmpv + libplacebo 在 HDR / XDR 屏点亮真 HDR，关闭则强制映射为 SDR</span>
              </div>
              <button
                type="button"
                className={`tv-pill-btn is-subtle ${settings.hdrPassthrough !== false ? 'is-active' : ''}`}
                data-testid="settings-hdr-passthrough-toggle"
                onClick={() => updateSetting('hdrPassthrough', settings.hdrPassthrough === false)}
              >
                {settings.hdrPassthrough !== false ? '开启' : '关闭'}
              </button>
            </div>
          ) : (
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
          )}
        </div>
      </div>

      {webAccess.isDesktopClient && (
        <div
          className="tv-settings-card tv-settings-section-gap"
          data-testid="settings-desktop-env-card"
        >
          <h2>桌面客户端环境</h2>

          <div className="tv-settings-rows">
            <div className="tv-setting-row" data-testid="settings-local-proxy-row">
              <div className="tv-setting-info">
                <strong>本机高速代理</strong>
                <span>本机 Rust 24 线程多连接加速引擎，支持网盘并发分片与慢节点自动对冲</span>
              </div>
              <span
                className={`tv-proxy-status-pill ${localProxyPort > 0 ? 'is-running' : ''}`}
                data-testid="settings-local-proxy-status"
              >
                <span className="tv-proxy-status-dot" aria-hidden="true" />
                {localProxyPort > 0 ? `运行中 · 127.0.0.1:${localProxyPort}` : '初始化中'}
              </span>
            </div>

            <div className="tv-setting-row" data-testid="settings-native-mpv-row">
              <div className="tv-setting-info">
                <strong>原生 HDR 播放内核</strong>
                <span>
                  {mpvAvailability?.available
                    ? mpvAvailability.backend
                    : '未检测到本地 libmpv 动态库，当前自动使用内置 WebView 兼容内核'}
                </span>
              </div>
              <span
                className={`tv-proxy-status-pill ${mpvAvailability?.available ? 'is-running' : ''}`}
                data-testid="settings-native-mpv-status"
              >
                <span className="tv-proxy-status-dot" aria-hidden="true" />
                {mpvAvailability === null
                  ? '检测中'
                  : mpvAvailability.available
                    ? `libmpv ${mpvAvailability.apiVersion} 已就绪`
                    : 'WebView 兼容模式'}
              </span>
            </div>

            <div className="tv-setting-row" data-testid="settings-native-engine-row">
              <div className="tv-setting-info">
                <strong>原生解析与 Java 爬虫内核</strong>
                <span>
                  {javaSpiderStatus?.running
                    ? `原生 Rust 核心（免 Wasm）· Java spider.jar 引擎运行中（127.0.0.1:${javaSpiderStatus.port}）`
                    : javaSpiderStatus?.available
                      ? `原生 Rust 核心（免 Wasm）· TVBox spider.jar 运行时已就绪（${javaSpiderStatus.bundledJre ? '内置精简 JRE 17' : '系统 Java 运行时'}）`
                      : '原生 Rust 核心（免 Wasm）· 未检测到 Java 运行时，自动使用 TypeScript 适配内核'}
                </span>
              </div>
              <span
                className={`tv-proxy-status-pill ${javaSpiderStatus?.available ? 'is-running' : ''}`}
                data-testid="settings-native-engine-status"
              >
                <span className="tv-proxy-status-dot" aria-hidden="true" />
                {javaSpiderStatus === null
                  ? '检测中'
                  : javaSpiderStatus.running
                    ? `Java 运行中 · :${javaSpiderStatus.port}`
                    : javaSpiderStatus.available
                      ? 'Rust + Java 就绪'
                      : 'Rust 原生核心'}
              </span>
            </div>

            <div className="tv-setting-row" data-testid="settings-desktop-tools-row">
              <div className="tv-setting-info">
                <strong>快捷工具</strong>
                <span>快速打开本地应用数据目录或查阅完整桌面端使用指南</span>
              </div>
              <div className="tv-row-btns">
                <button
                  type="button"
                  className="tv-pill-btn is-subtle tv-icon-label-btn"
                  data-testid="open-app-data-dir-btn"
                  onClick={() => void onOpenAppDataDir?.()}
                >
                  <FolderOpen size={13} aria-hidden="true" />
                  <span>打开数据目录</span>
                </button>
                <button
                  type="button"
                  className="tv-pill-btn is-subtle tv-icon-label-btn"
                  data-testid="desktop-docs-btn"
                  onClick={() => {
                    trackEvent('docs_link_clicked', { placement: 'desktop_settings' });
                    handleOpenExternal(DOCS_SITE_URL);
                  }}
                >
                  <BookOpen size={13} aria-hidden="true" />
                  <span>使用文档</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      <div className="tv-settings-card tv-settings-section-gap">
        <h2>数据与关于</h2>

        <div className="tv-settings-rows">
          <div className="tv-setting-row">
            <div className="tv-setting-info">
              <strong>本地缓存清理</strong>
              <span>
                {cacheStats.entries > 0
                  ? `已缓存 ${cacheStats.entries} 个页面数据（约 ${Math.max(1, Math.round(cacheStats.bytes / 1024))} KB），再次打开秒显示`
                  : '清空页面缓存、搜索历史与播放进度记录'}
              </span>
            </div>
            <div className="tv-row-btns">
              <button
                type="button"
                className="tv-pill-btn is-subtle"
                data-testid="clear-page-cache-btn"
                onClick={() => {
                  clearAllPageCaches();
                  setCacheStats({ entries: 0, bytes: 0 });
                  showToast('已清空页面缓存');
                }}
              >
                清页面缓存
              </button>
              <button
                type="button"
                className="tv-pill-btn is-subtle"
                onClick={() => {
                  clearSearchHistory();
                  showToast('已清除搜索记录');
                }}
              >
                清搜索
              </button>
              <button
                type="button"
                className="tv-pill-btn is-subtle"
                onClick={() => {
                  onClearWatchHistory();
                  showToast('已清空观看历史');
                }}
              >
                清历史
              </button>
            </div>
          </div>

          {!webAccess.isDesktopClient && (
            <div className="tv-setting-row" data-testid="settings-desktop-download-row">
              <div className="tv-setting-info">
                <strong>桌面客户端下载</strong>
                <span>支持 macOS / Windows / Linux，本机高速代理无网盘流量限制</span>
              </div>
              <a
                href={DESKTOP_DOWNLOAD_PAGE_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="tv-pill-btn is-subtle is-primary tv-icon-label-btn"
                data-testid="settings-desktop-download-link"
                onClick={() => trackEvent('desktop_download_clicked', { placement: 'settings' })}
              >
                <Download size={13} aria-hidden="true" />
                <span>下载客户端</span>
              </a>
            </div>
          )}

          <div
            className="tv-setting-row tv-version-row"
            data-testid="settings-version-row"
            onClick={webAccess.isDesktopClient ? undefined : handleVersionTap}
          >
            <div className="tv-setting-info">
              <strong>版本信息</strong>
              <span>
                {webAccess.isDesktopClient
                  ? `地道影视 · AUV 桌面客户端 ${appVersionTag}`
                  : `地道影视 · AUV 网页版 ${appVersionTag}`}
              </span>
            </div>
            <span className="tv-version-tag">{appVersionTag}</span>
          </div>
        </div>
      </div>

      {!webAccess.isDesktopClient && (
        <div
          className="tv-settings-card tv-settings-section-gap tv-settings-admin-card ph-no-capture"
          data-ph-no-capture="true"
          data-testid="settings-admin-section"
        >
          <div className="tv-section-topbar">
            <h2 className="tv-settings-admin-title">
              <ShieldCheck size={18} className="tv-settings-admin-icon" aria-hidden="true" />
              <span>
                {!webAccess.authenticated && webAccess.needsBootstrap
                  ? '首次初始化管理员'
                  : '管理员登录'}
              </span>
            </h2>
            {webAccess.authenticated && (
              <span
                className={`tv-perm-pill ${webAccess.canUseWebNetdisk ? 'is-ok' : 'is-locked'}`}
              >
                {webAccess.canUseWebNetdisk ? '网页端网盘已授权' : '网页端网盘未开通'}
              </span>
            )}
          </div>

          {!webAccess.authenticated ? (
            <>
              <p className="tv-settings-admin-desc">
                {webAccess.needsBootstrap
                  ? '首次部署请创建管理员账号，初始化后公开注册将自动关闭。'
                  : '管理员与内部授权测试账号登录入口，登录后可管理授权用户或开启网页端网盘权限。'}
              </p>

              {!webAccess.authConfigured && (
                <div className="tv-inline-alert">
                  服务端尚未绑定 D1 数据库或配置 BETTER_AUTH_SECRET。
                </div>
              )}

              <form
                className="tv-settings-admin-form"
                data-testid="settings-admin-login-form"
                onSubmit={(e) => void handleAdminLoginSubmit(e)}
              >
                <div
                  className={`tv-settings-admin-fields ${webAccess.needsBootstrap ? 'has-three' : ''}`}
                >
                  {webAccess.needsBootstrap && (
                    <label className="tv-field">
                      <span>管理员昵称</span>
                      <input
                        type="text"
                        className="tv-text-input"
                        data-testid="settings-admin-name-input"
                        value={adminLoginName}
                        onChange={(e) => setAdminLoginName(e.target.value)}
                      />
                    </label>
                  )}

                  <label className="tv-field">
                    <span>邮箱账号</span>
                    <input
                      type="email"
                      className="tv-text-input"
                      data-testid="settings-admin-email-input"
                      placeholder="admin@example.com"
                      value={adminLoginEmail}
                      onChange={(e) => setAdminLoginEmail(e.target.value)}
                      autoComplete="username"
                      required
                    />
                  </label>

                  <label className="tv-field">
                    <span>登录密码</span>
                    <input
                      type="password"
                      className="tv-text-input"
                      data-testid="settings-admin-password-input"
                      placeholder={webAccess.needsBootstrap ? '至少 8 位密码' : '输入密码'}
                      value={adminLoginPassword}
                      onChange={(e) => setAdminLoginPassword(e.target.value)}
                      autoComplete={webAccess.needsBootstrap ? 'new-password' : 'current-password'}
                      required
                    />
                  </label>
                </div>

                {adminLoginError && (
                  <div className="tv-inline-alert" data-testid="settings-admin-error">
                    {adminLoginError}
                  </div>
                )}

                <div className="tv-settings-admin-actions">
                  <button
                    type="submit"
                    className="tv-pill-btn is-primary"
                    data-testid="settings-admin-submit-btn"
                    disabled={adminLoginSubmitting || !webAccess.authConfigured}
                  >
                    {adminLoginSubmitting
                      ? '处理中…'
                      : webAccess.needsBootstrap
                        ? '初始化并登录'
                        : '登录'}
                  </button>
                </div>
              </form>
            </>
          ) : (
            <div className="tv-setting-row" data-testid="settings-admin-account-row">
              <div className="tv-setting-info">
                <div className="tv-setting-title-inline">
                  <strong>{webAccess.user?.email || webAccess.user?.name || '已登录账号'}</strong>
                  <span className={`tv-role-chip ${webAccess.isAdmin ? 'is-admin' : ''}`}>
                    {webAccess.isAdmin ? '管理员' : '普通用户'}
                  </span>
                </div>
                <span>
                  {webAccess.user?.name && webAccess.user.name !== webAccess.user.email
                    ? `${webAccess.user.name} · `
                    : ''}
                  {webAccess.isAdmin ? '已拥有后台用户管理与授权权限' : '当前以内部授权账号登录'}
                </span>
              </div>

              <div className="tv-row-btns">
                {webAccess.isAdmin && (
                  <button
                    type="button"
                    className="tv-pill-btn is-subtle is-primary"
                    data-testid="settings-open-admin-btn"
                    onClick={onOpenAdminBackdoor}
                  >
                    进入后台管理
                  </button>
                )}
                <button
                  type="button"
                  className="tv-pill-btn is-subtle"
                  data-testid="settings-admin-logout-btn"
                  onClick={() => void handleAdminSignOut()}
                >
                  退出登录
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
};
