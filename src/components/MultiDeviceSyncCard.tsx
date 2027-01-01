import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { trackEvent } from '../analytics/posthog';
import {
  Check,
  ChevronDown,
  Copy,
  Globe,
  HelpCircle,
  Link2,
  Monitor,
  RefreshCw,
  Smartphone,
  Tv,
} from 'lucide-react';
import { NetdiskBrandIcon } from './NetdiskBrandIcon';
import type { WebAccessState } from '../auth/webAccess';
import { useBackdropClose } from '../hooks/useBackdropClose';
import { getCloudCredentials } from '../storage/localStore';
import {
  claimPairingCode,
  classifyNetdiskSyncError,
  confirmOverwriteWithRemoteSync,
  createPairingCode,
  emitSyncFailureNotice,
  generateSixDigitPairingCode,
  getLoggedInSyncDrives,
  getNetdiskSyncConfig,
  getSyncDriveLabel,
  getSyncDriveNickname,
  getSyncRuntimeMeta,
  isAbortError,
  isSyncDriveLoggedIn,
  type NetdiskSyncConfig,
  PAIR_CODE_TTL_SEC,
  PAIR_WAIT_POLL_INTERVAL_MS,
  type PairingCodeSession,
  type PendingSyncConflictSession,
  pollPairingStatus,
  removeLinkedDevice,
  selectSyncDrive,
  SYNC_DRIVE_PROVIDERS,
  type SyncDevicePlatform,
  type SyncDriveProvider,
  type SyncedDeviceInfo,
  syncNow,
  type SyncRuntimeMeta,
} from '../sync/e2eeSync';
import type { CloudDriveCredentials, CloudProviderKey } from '../types/tvbox';

export interface MultiDeviceSyncCardProps {
  creds?: CloudDriveCredentials;
  onOpenQrLogin?: (provider: CloudProviderKey) => void;
  webAccess?: WebAccessState;
  onSyncCompleted?: () => void;
  embedded?: boolean;
}

function formatRelativeSyncTime(ts: number): string {
  if (!ts || ts <= 0) return '刚刚同步';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 15) return '刚刚同步';
  if (diffSec < 60) return `${diffSec} 秒前同步`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前同步`;
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm} 同步`;
}

function formatCountdownClock(remainingMs: number): string {
  const totalSec = Math.min(PAIR_CODE_TTL_SEC, Math.max(0, Math.ceil(remainingMs / 1000)));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

function extractHalfWidthDigits(raw: string): string {
  const halfWidth = String(raw || '').replace(/[\uFF10-\uFF19]/g, (ch) =>
    String.fromCharCode(ch.charCodeAt(0) - 0xfee0)
  );
  const uriMatch = halfWidth.match(/[?&]code=(\d{6})\b/i);
  if (uriMatch?.[1]) return uriMatch[1];
  return halfWidth.replace(/\D+/g, '').slice(0, 6);
}

function renderPlatformIcon(platform: SyncDevicePlatform, size = 18): React.ReactNode {
  switch (platform) {
    case 'desktop':
      return <Monitor size={size} aria-hidden="true" />;
    case 'mobile':
      return <Smartphone size={size} aria-hidden="true" />;
    case 'tv':
      return <Tv size={size} aria-hidden="true" />;
    case 'web':
    default:
      return <Globe size={size} aria-hidden="true" />;
  }
}

function formatPlatformSubtitle(platform: SyncDevicePlatform): string {
  switch (platform) {
    case 'desktop':
      return '桌面端';
    case 'mobile':
      return '手机端';
    case 'tv':
      return '电视端';
    case 'web':
    default:
      return '网页端';
  }
}

export const MultiDeviceSyncCard: React.FC<MultiDeviceSyncCardProps> = ({
  creds: credsProp,
  onOpenQrLogin,
  onSyncCompleted,
  embedded = false,
}) => {
  const [localCreds, setLocalCreds] = useState<CloudDriveCredentials>(() =>
    credsProp ?? getCloudCredentials()
  );
  const [config, setConfig] = useState<NetdiskSyncConfig>(getNetdiskSyncConfig);
  const [meta, setMeta] = useState<SyncRuntimeMeta>(getSyncRuntimeMeta);
  const [toastMsg, setToastMsg] = useState('');
  const [activeModal, setActiveModal] = useState<'none' | 'show-code' | 'enter-code'>('none');
  const [tipsModalOpen, setTipsModalOpen] = useState(false);
  const closeTipsModal = useCallback(() => setTipsModalOpen(false), []);
  const tipsBackdropProps = useBackdropClose(closeTipsModal, tipsModalOpen);
  const [driveSwitcherOpen, setDriveSwitcherOpen] = useState(false);
  const [showOtherDrivesInPicker, setShowOtherDrivesInPicker] = useState(false);
  const [removingDeviceId, setRemovingDeviceId] = useState<string | null>(null);

  const toastTimerRef = useRef<number | null>(null);
  const switcherWrapRef = useRef<HTMLDivElement | null>(null);
  const pendingLoginProviderRef = useRef<SyncDriveProvider | null>(null);
  const prevLoggedInCountRef = useRef<number>(
    getLoggedInSyncDrives(credsProp ?? getCloudCredentials()).length
  );

  const effectiveCreds = credsProp ?? localCreds;

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMsg(''), 2800);
  }, []);

  const refreshSnapshot = useCallback(() => {
    setLocalCreds(getCloudCredentials());
    setConfig(getNetdiskSyncConfig());
    setMeta(getSyncRuntimeMeta());
  }, []);

  useEffect(() => {
    window.addEventListener('tvbox-sync-status-changed', refreshSnapshot);
    window.addEventListener('tvbox-sync-state-applied', refreshSnapshot);
    window.addEventListener('tvbox-cloud-creds-updated', refreshSnapshot);
    return () => {
      window.removeEventListener('tvbox-sync-status-changed', refreshSnapshot);
      window.removeEventListener('tvbox-sync-state-applied', refreshSnapshot);
      window.removeEventListener('tvbox-cloud-creds-updated', refreshSnapshot);
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, [refreshSnapshot]);

  const loggedInDrives = useMemo(
    () => getLoggedInSyncDrives(effectiveCreds),
    [effectiveCreds]
  );

  const activeDrive: SyncDriveProvider | null = useMemo(() => {
    if (config.syncDriveProvider && isSyncDriveLoggedIn(config.syncDriveProvider, effectiveCreds)) {
      return config.syncDriveProvider;
    }
    return null;
  }, [config.syncDriveProvider, effectiveCreds]);

  // Auto-select sync drive right after user completes login triggered from this panel
  useEffect(() => {
    const pending = pendingLoginProviderRef.current;
    if (pending && isSyncDriveLoggedIn(pending, effectiveCreds)) {
      pendingLoginProviderRef.current = null;
      selectSyncDrive(pending);
      setConfig(getNetdiskSyncConfig());
      setMeta(getSyncRuntimeMeta());
      setDriveSwitcherOpen(false);
      setShowOtherDrivesInPicker(false);
      showToast(`已选择${getSyncDriveLabel(pending)}作为同步网盘`);
    } else if (
      prevLoggedInCountRef.current === 0 &&
      loggedInDrives.length === 1 &&
      !config.syncDriveProvider
    ) {
      selectSyncDrive(loggedInDrives[0]);
      setConfig(getNetdiskSyncConfig());
      setMeta(getSyncRuntimeMeta());
    }
    prevLoggedInCountRef.current = loggedInDrives.length;
  }, [config.syncDriveProvider, effectiveCreds, loggedInDrives, showToast]);

  useEffect(() => {
    if (!driveSwitcherOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (switcherWrapRef.current && !switcherWrapRef.current.contains(e.target as Node)) {
        setDriveSwitcherOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, [driveSwitcherOpen]);

  const otherDevices = useMemo(
    () => config.devices.filter((d) => d.deviceId !== config.deviceId),
    [config.deviceId, config.devices]
  );

  const handleRequestDriveLogin = (provider: SyncDriveProvider) => {
    pendingLoginProviderRef.current = provider;
    setDriveSwitcherOpen(false);
    onOpenQrLogin?.(provider);
  };

  const handleSelectDrive = (provider: SyncDriveProvider) => {
    selectSyncDrive(provider);
    refreshSnapshot();
    setDriveSwitcherOpen(false);
    setShowOtherDrivesInPicker(false);
    showToast(`同步网盘已切换为${getSyncDriveLabel(provider)}`);
  };

  const handleUnlinkOtherDevice = async (device: SyncedDeviceInfo) => {
    if (removingDeviceId) return;
    setRemovingDeviceId(device.deviceId);
    try {
      await removeLinkedDevice(device.deviceId);
      refreshSnapshot();
      showToast(`已取消与「${device.name}」的关联`);
    } catch (err) {
      const prov = getNetdiskSyncConfig().syncDriveProvider;
      const msg = prov
        ? classifyNetdiskSyncError(err, prov).message
        : err instanceof Error
          ? err.message
          : '取消关联失败，请稍后重试';
      showToast(msg);
    } finally {
      setRemovingDeviceId(null);
    }
  };

  const unloggedDrives = useMemo(
    () => SYNC_DRIVE_PROVIDERS.filter((p) => !loggedInDrives.includes(p)),
    [loggedInDrives]
  );

  const selfSubtitle =
    meta.lastSyncedAt > 0 && config.groupId
      ? `本机 · ${formatRelativeSyncTime(meta.lastSyncedAt)}`
      : '本机';

  return (
    <div
      className={`tv-my-devices-section${embedded ? ' is-embedded' : ''}`}
      data-testid="multi-device-sync-card-settings"
    >
      <div className="tv-my-devices-header">
        <div className="tv-my-devices-title-wrap">
          {embedded ? (
            <h3 className="tv-settings-subhead">我的设备 · 多端同步</h3>
          ) : (
            <h2 className="tv-my-devices-heading">我的设备</h2>
          )}
          <button
            type="button"
            className="tv-my-devices-tips-btn"
            data-testid="my-devices-tips-btn"
            aria-label="查看多端关联说明"
            title="使用说明"
            onClick={() => setTipsModalOpen(true)}
          >
            <HelpCircle size={15} aria-hidden="true" />
          </button>
          {toastMsg && (
            <span className="tv-save-toast" data-testid="sync-toast-msg">
              {toastMsg}
            </span>
          )}
        </div>

        {activeDrive && (
          <div className="tv-sync-drive-switcher-wrap" ref={switcherWrapRef}>
            <button
              type="button"
              className="tv-sync-drive-pill"
              data-testid="sync-drive-switcher-btn"
              aria-expanded={driveSwitcherOpen}
              onClick={() => setDriveSwitcherOpen((prev) => !prev)}
            >
              <NetdiskBrandIcon provider={activeDrive} size="sm" />
              <span>{getSyncDriveLabel(activeDrive)} · 切换</span>
              <ChevronDown size={13} aria-hidden="true" />
            </button>

            {driveSwitcherOpen && (
              <div
                className="tv-sync-drive-popover"
                role="menu"
                data-testid="sync-drive-picker-popover"
              >
                {SYNC_DRIVE_PROVIDERS.map((provider) => {
                  const loggedIn = loggedInDrives.includes(provider);
                  const isCurrent = provider === activeDrive;
                  const nickname = loggedIn ? getSyncDriveNickname(provider, effectiveCreds) : '';
                  return (
                    <button
                      key={provider}
                      type="button"
                      role="menuitem"
                      className={`tv-sync-drive-popover-item ${isCurrent ? 'is-current' : ''}`}
                      data-testid={`sync-switcher-item-${provider}`}
                      onClick={() => {
                        if (isCurrent) {
                          setDriveSwitcherOpen(false);
                        } else if (loggedIn) {
                          handleSelectDrive(provider);
                        } else {
                          handleRequestDriveLogin(provider);
                        }
                      }}
                    >
                      <span className="tv-sync-drive-popover-leading">
                        <NetdiskBrandIcon provider={provider} size="sm" />
                        <span className="tv-sync-drive-popover-name">
                          <strong>{getSyncDriveLabel(provider)}</strong>
                          {nickname && <small>{nickname}</small>}
                        </span>
                      </span>
                      <span className={`tv-sync-drive-popover-tag ${loggedIn ? 'is-logged' : ''}`}>
                        {isCurrent ? (
                          <>
                            <Check size={12} aria-hidden="true" />
                            <span>当前</span>
                          </>
                        ) : loggedIn ? (
                          '切换'
                        ) : (
                          '去登录'
                        )}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {loggedInDrives.length === 0 ? (
        <div
          className="tv-sync-card tv-sync-onboarding-card"
          data-testid="sync-drive-login-guide"
        >
          <p className="tv-sync-onboarding-desc">
            多端同步数据直接保存在您自己的个人网盘中，请选择一个网盘登录
          </p>
          <div className="tv-sync-drive-grid">
            {SYNC_DRIVE_PROVIDERS.map((provider) => (
              <button
                key={provider}
                type="button"
                className="tv-sync-drive-option"
                data-testid={`sync-login-drive-${provider}`}
                onClick={() => handleRequestDriveLogin(provider)}
              >
                <span className="tv-sync-drive-option-left">
                  <NetdiskBrandIcon provider={provider} size="sm" />
                  <span>{getSyncDriveLabel(provider)}</span>
                </span>
                <span className="tv-sync-drive-option-action">去登录</span>
              </button>
            ))}
          </div>
        </div>
      ) : !activeDrive ? (
        <div
          className="tv-sync-card tv-sync-onboarding-card"
          data-testid="sync-drive-select-guide"
        >
          <p className="tv-sync-onboarding-desc">
            请选择一个已登录的网盘用于保存多端同步数据
          </p>
          <div className="tv-sync-drive-grid">
            {loggedInDrives.map((provider) => {
              const nickname = getSyncDriveNickname(provider, effectiveCreds);
              return (
                <button
                  key={provider}
                  type="button"
                  className="tv-sync-drive-option is-ready"
                  data-testid={`sync-select-drive-${provider}`}
                  onClick={() => handleSelectDrive(provider)}
                >
                  <span className="tv-sync-drive-option-left">
                    <NetdiskBrandIcon provider={provider} size="sm" />
                    <span>
                      {getSyncDriveLabel(provider)}
                      {nickname ? ` · ${nickname}` : ''}
                    </span>
                  </span>
                  <span className="tv-sync-drive-option-action is-primary">使用此网盘</span>
                </button>
              );
            })}
          </div>

          {unloggedDrives.length > 0 && (
            <div className="tv-sync-other-drives-wrap">
              <button
                type="button"
                className="tv-pair-help-link"
                data-testid="sync-login-other-drive-btn"
                onClick={() => setShowOtherDrivesInPicker((prev) => !prev)}
              >
                {showOtherDrivesInPicker ? '收起其他网盘' : '登录其他网盘'}
              </button>

              {showOtherDrivesInPicker && (
                <div className="tv-sync-drive-grid tv-sync-other-drives-grid">
                  {unloggedDrives.map((provider) => (
                    <button
                      key={provider}
                      type="button"
                      className="tv-sync-drive-option"
                      data-testid={`sync-login-drive-${provider}`}
                      onClick={() => handleRequestDriveLogin(provider)}
                    >
                      <span className="tv-sync-drive-option-left">
                        <NetdiskBrandIcon provider={provider} size="sm" />
                        <span>{getSyncDriveLabel(provider)}</span>
                      </span>
                      <span className="tv-sync-drive-option-action">去登录</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className="tv-wechat-devices-stack" data-testid="sync-wechat-devices-layout">
          <div className="tv-sync-card tv-my-devices-list-card">
            <div className="tv-my-device-row" data-testid="sync-device-row-self">
              <div className="tv-my-device-left">
                <div className="tv-my-device-icon is-self">
                  {renderPlatformIcon(config.platform, 18)}
                </div>
                <div className="tv-my-device-meta">
                  <strong className="tv-my-device-name">{config.deviceName}</strong>
                  <span className="tv-my-device-sub" data-testid="sync-connection-status">
                    {selfSubtitle}
                  </span>
                </div>
              </div>

              <button
                type="button"
                className="tv-pill-btn is-primary tv-my-device-code-btn"
                data-testid="view-pair-code-btn"
                onClick={() => setActiveModal('show-code')}
              >
                查看匹配码
              </button>
            </div>

            {otherDevices.map((device) => (
              <div
                key={device.deviceId}
                className="tv-my-device-row is-peer"
                data-testid={`sync-device-row-${device.deviceId}`}
              >
                <div className="tv-my-device-left">
                  <div className="tv-my-device-icon">
                    {renderPlatformIcon(device.platform, 18)}
                  </div>
                  <div className="tv-my-device-meta">
                    <strong className="tv-my-device-name">{device.name}</strong>
                    <span className="tv-my-device-sub">
                      {formatPlatformSubtitle(device.platform)}
                    </span>
                  </div>
                </div>

                <button
                  type="button"
                  className="tv-my-device-unlink-btn"
                  data-testid={`unlink-device-btn-${device.deviceId}`}
                  disabled={removingDeviceId === device.deviceId}
                  onClick={() => void handleUnlinkOtherDevice(device)}
                >
                  {removingDeviceId === device.deviceId ? '取消中…' : '取消关联'}
                </button>
              </div>
            ))}
          </div>

          <button
            type="button"
            className="tv-sync-card tv-link-device-card-btn"
            data-testid="link-device-btn"
            onClick={() => setActiveModal('enter-code')}
          >
            <Link2 size={16} aria-hidden="true" />
            <span>关联设备</span>
          </button>
        </div>
      )}

      {activeModal === 'show-code' && activeDrive && (
        <ShowPairingCodeModal
          provider={activeDrive}
          onPaired={() => {
            refreshSnapshot();
            onSyncCompleted?.();
            showToast('新设备已关联，数据已自动同步');
          }}
          onClose={() => {
            setActiveModal('none');
            refreshSnapshot();
            if (getNetdiskSyncConfig().groupId) {
              void syncNow({ forceFullPull: false }).then(() => {
                refreshSnapshot();
              });
            }
          }}
        />
      )}

      {activeModal === 'enter-code' && activeDrive && (
        <EnterPairingCodeModal
          provider={activeDrive}
          onPaired={() => {
            refreshSnapshot();
            onSyncCompleted?.();
            showToast('设备关联成功，数据已同步');
          }}
          onClose={() => {
            setActiveModal('none');
            refreshSnapshot();
          }}
        />
      )}

      {tipsModalOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="tv-modal-backdrop"
            data-testid="my-devices-tips-modal"
            {...tipsBackdropProps}
          >
            <div
              className="tv-modal-card tv-sync-dialog tv-sync-tips-modal"
              role="dialog"
              aria-modal="true"
              aria-labelledby="my-devices-tips-title"
              onClick={(e) => e.stopPropagation()}
            >
              <div className="tv-modal-header">
                <h3 id="my-devices-tips-title" className="tv-modal-title">
                  多端设备关联说明
                </h3>
                <button
                  type="button"
                  className="tv-icon-close-btn"
                  aria-label="关闭"
                  onClick={closeTipsModal}
                >
                  ✕
                </button>
              </div>
              <div className="tv-sync-tips-body">
                <p>
                  「我的设备」通过将设备关联信息、订阅源、追更列表与观看历史安全保存在<strong>你自己的个人网盘</strong>中来实现多端同步。
                </p>
                <ol className="tv-sync-tips-steps">
                  <li>
                    <strong>第一步：登录网盘</strong>
                    <span>先选择一个常用网盘（支持夸克、UC、阿里、百度或 123 云盘）完成登录。</span>
                  </li>
                  <li>
                    <strong>第二步：生成并输入匹配码</strong>
                    <span>在另一台设备上登录同一个网盘，点击「关联设备」输入本机 6 位匹配码，即可完成多台设备关联与自动同步。</span>
                  </li>
                </ol>
              </div>
              <div className="tv-sync-tips-footer">
                <button
                  type="button"
                  className="tv-pill-btn is-primary"
                  data-testid="my-devices-tips-ok-btn"
                  onClick={closeTipsModal}
                >
                  知道了
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};

// ---------------------------------------------------------------------------
// Independent Modal 1: 本机匹配码 (Show 6 Individual Rounded Digit Boxes)
// ---------------------------------------------------------------------------

export interface ShowPairingCodeModalProps {
  provider?: SyncDriveProvider;
  onPaired: () => void;
  onClose: () => void;
}

export const ShowPairingCodeModal: React.FC<ShowPairingCodeModalProps> = ({
  provider,
  onPaired,
  onClose,
}) => {
  const [session, setSession] = useState<PairingCodeSession | null>(null);
  const [optimisticCode, setOptimisticCode] = useState(() => generateSixDigitPairingCode());
  const [creating, setCreating] = useState(true);
  const [createError, setCreateError] = useState('');
  const [copied, setCopied] = useState(false);
  const [remainingMs, setRemainingMs] = useState(PAIR_CODE_TTL_SEC * 1000);

  const createAbortRef = useRef<AbortController | null>(null);
  const pollAbortRef = useRef<AbortController | null>(null);
  const pollInFlightRef = useRef(false);
  const pairedDoneRef = useRef(false);
  const onPairedRef = useRef(onPaired);
  const onCloseRef = useRef(onClose);
  onPairedRef.current = onPaired;
  onCloseRef.current = onClose;

  const abortAll = useCallback(() => {
    createAbortRef.current?.abort();
    createAbortRef.current = null;
    pollAbortRef.current?.abort();
    pollAbortRef.current = null;
    pollInFlightRef.current = false;
  }, []);

  const handleClose = useCallback(() => {
    abortAll();
    onCloseRef.current();
  }, [abortAll]);

  const backdropProps = useBackdropClose(handleClose);

  const startGenerateCode = useCallback(async () => {
    createAbortRef.current?.abort();
    const controller = new AbortController();
    createAbortRef.current = controller;

    const presetCode = generateSixDigitPairingCode();
    setOptimisticCode(presetCode);
    setSession(null);
    setCreating(true);
    setCreateError('');
    setCopied(false);
    pairedDoneRef.current = false;

    try {
      const next = await createPairingCode({
        provider,
        presetCode,
        signal: controller.signal,
      });
      if (controller.signal.aborted || createAbortRef.current !== controller) {
        return;
      }
      setSession(next);
      setRemainingMs(Math.max(0, next.expiresAtMs - Date.now()));
    } catch (err) {
      if (
        controller.signal.aborted ||
        isAbortError(err) ||
        createAbortRef.current !== controller
      ) {
        return;
      }
      const rawMsg = err instanceof Error ? err.message : '';
      const activeProv = provider ?? getNetdiskSyncConfig().syncDriveProvider;
      if (activeProv && /\[QUOTA_EXCEEDED|\[AUTH_REQUIRED|空间不足|容量不足/i.test(rawMsg)) {
        const classified = emitSyncFailureNotice(err, activeProv, { force: true });
        setCreateError(classified.message);
      } else {
        setCreateError(rawMsg || '获取匹配码失败，请稍后重试');
      }
    } finally {
      if (createAbortRef.current === controller) {
        createAbortRef.current = null;
        setCreating(false);
      }
    }
  }, [provider]);

  useEffect(() => {
    void startGenerateCode();
    return () => {
      abortAll();
    };
  }, [abortAll, startGenerateCode]);

  useEffect(() => {
    if (!session) return;
    const tick = () => {
      setRemainingMs(Math.max(0, session.expiresAtMs - Date.now()));
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [session]);

  useEffect(() => {
    if (!session || creating) return;
    if (session.expiresAtMs <= Date.now()) return;

    let cancelled = false;
    const runPoll = async () => {
      if (cancelled || pollInFlightRef.current || pairedDoneRef.current) return;
      if (session.expiresAtMs <= Date.now()) return;
      pollInFlightRef.current = true;
      const controller = new AbortController();
      pollAbortRef.current = controller;
      try {
        const res = await pollPairingStatus(session, {
          provider: provider ?? session.provider,
          signal: controller.signal,
        });
        if (cancelled || controller.signal.aborted || pairedDoneRef.current) return;
        if (res.paired) {
          pairedDoneRef.current = true;
          trackEvent('sync_device_paired', {
            provider:
              provider ?? session.provider ?? getNetdiskSyncConfig().syncDriveProvider ?? 'unknown',
            mode: 'create',
          });
          onPairedRef.current();
          onCloseRef.current();
        }
      } finally {
        if (pollAbortRef.current === controller) {
          pollAbortRef.current = null;
        }
        pollInFlightRef.current = false;
      }
    };

    const timer = window.setInterval(() => {
      void runPoll();
    }, PAIR_WAIT_POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      pollAbortRef.current?.abort();
      pollAbortRef.current = null;
      pollInFlightRef.current = false;
    };
  }, [creating, provider, session]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        handleClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleClose]);

  const handleCopy = () => {
    const codeToCopy = session?.code || optimisticCode;
    if (!codeToCopy) return;
    void navigator.clipboard?.writeText(codeToCopy).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const isExpired = Boolean(session && !creating && remainingMs <= 0);
  const activeCode = !creating && session ? session.code : '';
  const digits = activeCode ? activeCode.padEnd(6, ' ').slice(0, 6).split('') : ['·', '·', '·', '·', '·', '·'];

  const modalNode = (
    <div
      className="tv-modal-backdrop ph-no-capture"
      data-ph-no-capture="true"
      data-testid="show-pair-code-modal"
      {...backdropProps}
    >
      <div
        className="tv-modal-card tv-sync-dialog tv-pair-modal ph-no-capture"
        data-ph-no-capture="true"
        onClick={(e) => e.stopPropagation()}
      >
        <button
          type="button"
          className="tv-icon-close-btn tv-pair-modal-close"
          data-testid="sync-modal-close-btn"
          onClick={handleClose}
          aria-label="关闭"
        >
          ✕
        </button>

        <div className="tv-pair-modal-body">
          <h2 className="tv-pair-modal-title">本机匹配码</h2>

          <div className="tv-pair-modal-subtitle-row">
            <span>匹配码5分钟内有效</span>
            {session && !creating && (
              <span
                className={`tv-sync-countdown-pill ${isExpired ? 'is-expired' : ''}`}
                data-testid="pair-code-countdown"
              >
                {isExpired ? '已过期' : formatCountdownClock(remainingMs)}
              </span>
            )}
          </div>

          {createError ? (
            <div className="tv-sync-error-box" data-testid="create-pair-error-box">
              <div className="tv-inline-alert" data-testid="create-pair-error">
                {createError}
              </div>
              <button
                type="button"
                className="tv-pill-btn is-primary"
                data-testid="retry-create-pair-btn"
                onClick={() => void startGenerateCode()}
              >
                重新获取
              </button>
            </div>
          ) : (
            <>
              <div
                className={`tv-pair-code-grid ${isExpired ? 'is-expired' : ''}`}
                data-testid="pair-code-digits"
                aria-label={activeCode}
              >
                {digits.map((ch, idx) => (
                  <div
                    key={idx}
                    className="tv-pair-digit-tile"
                    data-testid={`pair-code-digit-${idx}`}
                  >
                    {ch}
                  </div>
                ))}
              </div>

              {creating ? (
                <div className="tv-sync-claiming-status" data-testid="create-pair-loading">
                  <div className="tv-mini-spinner" aria-hidden="true" />
                  <span>正在同步到{provider ? getSyncDriveLabel(provider) : '个人网盘'}…</span>
                </div>
              ) : (
                <div className="tv-pair-utility-row">
                {isExpired ? (
                  <button
                    type="button"
                    className="tv-pill-btn is-primary"
                    data-testid="retry-create-pair-btn"
                    onClick={() => void startGenerateCode()}
                  >
                    <RefreshCw size={13} aria-hidden="true" />
                    <span>重新获取</span>
                  </button>
                ) : (
                  <>
                    <button
                      type="button"
                      className="tv-pill-btn is-subtle tv-sync-mini-action"
                      data-testid="copy-pair-code-btn"
                      onClick={handleCopy}
                    >
                      {copied ? <Check size={12} /> : <Copy size={12} />}
                      <span>{copied ? '已复制' : '复制'}</span>
                    </button>
                    <button
                      type="button"
                      className="tv-pill-btn is-subtle tv-sync-mini-action"
                      data-testid="refresh-pair-code-btn"
                      onClick={() => void startGenerateCode()}
                    >
                      <RefreshCw size={12} />
                      <span>重新获取</span>
                    </button>
                  </>
                )}
              </div>
              )}
            </>
          )}

          <p className="tv-pair-modal-footer-guide">
            请在你的另一台设备中进入「设置 → 我的设备 → 关联设备」输入上方匹配码关联
          </p>
        </div>
      </div>
    </div>
  );

  if (typeof document !== 'undefined') {
    return createPortal(modalNode, document.body);
  }
  return modalNode;
};

// ---------------------------------------------------------------------------
// Independent Modal 2: 请输入另一台设备的匹配码 (6 Individual Input Boxes)
// ---------------------------------------------------------------------------

export interface EnterPairingCodeModalProps {
  provider?: SyncDriveProvider;
  onPaired: () => void;
  onClose: () => void;
}

export const EnterPairingCodeModal: React.FC<EnterPairingCodeModalProps> = ({
  provider,
  onPaired,
  onClose,
}) => {
  const [digits, setDigits] = useState<string[]>(() => Array(6).fill(''));
  const [focusedIdx, setFocusedIdx] = useState<number>(0);
  const [claiming, setClaiming] = useState(false);
  const [claimError, setClaimError] = useState('');
  const [showHowToTip, setShowHowToTip] = useState(false);
  const [pendingConflict, setPendingConflict] = useState<PendingSyncConflictSession | null>(null);
  const [overwritingConflict, setOverwritingConflict] = useState(false);

  const inputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const autoClaimTriggeredRef = useRef('');
  const claimAbortRef = useRef<AbortController | null>(null);
  const overwriteAbortRef = useRef<AbortController | null>(null);
  const onPairedRef = useRef(onPaired);
  const onCloseRef = useRef(onClose);
  onPairedRef.current = onPaired;
  onCloseRef.current = onClose;

  const abortAll = useCallback(() => {
    claimAbortRef.current?.abort();
    claimAbortRef.current = null;
    overwriteAbortRef.current?.abort();
    overwriteAbortRef.current = null;
    autoClaimTriggeredRef.current = '';
    setClaiming(false);
    setOverwritingConflict(false);
  }, []);

  const handleClose = useCallback(() => {
    abortAll();
    setPendingConflict(null);
    onCloseRef.current();
  }, [abortAll]);

  const backdropProps = useBackdropClose(handleClose);

  useEffect(() => {
    const first = inputRefs.current[0];
    if (first) {
      first.focus();
    }
    return () => {
      claimAbortRef.current?.abort();
      claimAbortRef.current = null;
      overwriteAbortRef.current?.abort();
      overwriteAbortRef.current = null;
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        handleClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleClose]);

  const submitCode = useCallback(
    async (fullCode: string) => {
      const clean = extractHalfWidthDigits(fullCode);
      if (clean.length !== 6 || claimAbortRef.current) return;

      const controller = new AbortController();
      claimAbortRef.current = controller;
      setClaiming(true);
      setClaimError('');

      try {
        const res = await claimPairingCode(clean, {
          provider,
          deferOnSourceConflict: true,
          signal: controller.signal,
        });
        if (controller.signal.aborted || claimAbortRef.current !== controller) {
          return;
        }
        if (res.status === 'conflict' && res.conflict) {
          setPendingConflict(res.conflict);
          return;
        }
        trackEvent('sync_device_paired', {
          provider: provider ?? getNetdiskSyncConfig().syncDriveProvider ?? 'unknown',
          mode: 'claim',
        });
        onPairedRef.current();
        onCloseRef.current();
      } catch (err) {
        if (
          controller.signal.aborted ||
          isAbortError(err) ||
          claimAbortRef.current !== controller
        ) {
          return;
        }
        autoClaimTriggeredRef.current = '';
        const rawMsg = err instanceof Error ? err.message : '';
        const activeProv = provider ?? getNetdiskSyncConfig().syncDriveProvider;
        if (activeProv && /\[QUOTA_EXCEEDED|\[AUTH_REQUIRED|空间不足|容量不足/i.test(rawMsg)) {
          const classified = emitSyncFailureNotice(err, activeProv, { force: true });
          setClaimError(classified.message);
        } else {
          setClaimError(rawMsg || '关联失败，请核对 6 位匹配码');
        }
      } finally {
        if (claimAbortRef.current === controller) {
          claimAbortRef.current = null;
          setClaiming(false);
        }
      }
    },
    [provider]
  );

  const focusSlot = (idx: number) => {
    const clamped = Math.max(0, Math.min(5, idx));
    setFocusedIdx(clamped);
    inputRefs.current[clamped]?.focus();
  };

  const applyDigitsAndMaybeSubmit = (nextDigits: string[], nextFocusIdx: number) => {
    setDigits(nextDigits);
    setClaimError('');
    focusSlot(nextFocusIdx);
    const joined = nextDigits.join('');
    if (joined.length === 6 && nextDigits.every((d) => /^\d$/.test(d))) {
      if (autoClaimTriggeredRef.current !== joined) {
        autoClaimTriggeredRef.current = joined;
        void submitCode(joined);
      }
    } else {
      autoClaimTriggeredRef.current = '';
    }
  };

  const handleSlotChange = (index: number, rawVal: string) => {
    if (claiming || claimAbortRef.current) return;
    const cleaned = extractHalfWidthDigits(rawVal);

    if (!cleaned) {
      const next = [...digits];
      next[index] = '';
      applyDigitsAndMaybeSubmit(next, index);
      return;
    }

    if (cleaned.length >= 2) {
      const next = [...digits];
      const startAt = cleaned.length === 6 ? 0 : index;
      for (let offset = 0; offset < cleaned.length && startAt + offset < 6; offset++) {
        next[startAt + offset] = cleaned[offset];
      }
      const nextFocus = Math.min(5, startAt + cleaned.length);
      applyDigitsAndMaybeSubmit(next, nextFocus);
      return;
    }

    const next = [...digits];
    next[index] = cleaned[0];
    applyDigitsAndMaybeSubmit(next, index < 5 ? index + 1 : 5);
  };

  const handleSlotKeyDown = (index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
    if (claiming) return;
    if (e.key === 'Backspace') {
      if (!digits[index] && index > 0) {
        e.preventDefault();
        const next = [...digits];
        next[index - 1] = '';
        applyDigitsAndMaybeSubmit(next, index - 1);
      }
    } else if (e.key === 'ArrowLeft' && index > 0) {
      e.preventDefault();
      focusSlot(index - 1);
    } else if (e.key === 'ArrowRight' && index < 5) {
      e.preventDefault();
      focusSlot(index + 1);
    } else if (e.key === 'Enter') {
      const joined = digits.join('');
      if (joined.length === 6 && !claiming) {
        e.preventDefault();
        void submitCode(joined);
      }
    }
  };

  const handleSlotPaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    if (claiming || claimAbortRef.current) {
      e.preventDefault();
      return;
    }
    const pasted = e.clipboardData?.getData('text') || '';
    const cleaned = extractHalfWidthDigits(pasted);
    if (!cleaned) return;
    e.preventDefault();
    const next = Array(6).fill('');
    for (let i = 0; i < cleaned.length && i < 6; i++) {
      next[i] = cleaned[i];
    }
    applyDigitsAndMaybeSubmit(next, Math.min(5, cleaned.length));
  };

  const handleConfirmConflictOverwrite = async () => {
    if (!pendingConflict || overwriteAbortRef.current) return;
    const controller = new AbortController();
    overwriteAbortRef.current = controller;
    setOverwritingConflict(true);
    setClaimError('');

    try {
      await confirmOverwriteWithRemoteSync(pendingConflict, {
        provider,
        signal: controller.signal,
      });
      if (controller.signal.aborted || overwriteAbortRef.current !== controller) {
        return;
      }
      setPendingConflict(null);
      trackEvent('sync_device_paired', {
        provider: provider ?? getNetdiskSyncConfig().syncDriveProvider ?? 'unknown',
        mode: 'claim',
      });
      onPairedRef.current();
      onCloseRef.current();
    } catch (err) {
      if (
        controller.signal.aborted ||
        isAbortError(err) ||
        overwriteAbortRef.current !== controller
      ) {
        return;
      }
      setClaimError(err instanceof Error ? err.message : '覆盖关联失败，请稍后重试');
    } finally {
      if (overwriteAbortRef.current === controller) {
        overwriteAbortRef.current = null;
        setOverwritingConflict(false);
      }
    }
  };

  const joinedCode = digits.join('');

  const modalNode = (
    <div
      className="tv-modal-backdrop ph-no-capture"
      data-ph-no-capture="true"
      data-testid="enter-pair-code-modal"
      {...backdropProps}
    >
      <div
        className="tv-modal-card tv-sync-dialog tv-pair-modal ph-no-capture"
        data-ph-no-capture="true"
        onClick={(e) => e.stopPropagation()}
      >
        {pendingConflict ? (
          <div className="tv-sync-conflict-pane" data-testid="sync-source-conflict-dialog">
            <div className="tv-modal-header">
              <h2 className="tv-modal-title">两端片源不一致，无法直接合并</h2>
              <button
                type="button"
                className="tv-icon-close-btn"
                data-testid="sync-modal-close-btn"
                onClick={handleClose}
                aria-label="关闭"
              >
                ✕
              </button>
            </div>

            <p className="tv-sync-conflict-desc">
              当前设备配置的片源与对方设备不同。继续关联将使用对方设备的片源，并覆盖本机当前的片源、观看历史与追更记录。
            </p>

            {claimError && (
              <div className="tv-inline-alert" data-testid="claim-pair-error">
                {claimError}
              </div>
            )}

            <div className="tv-sync-conflict-actions">
              <button
                type="button"
                className="tv-pill-btn"
                data-testid="conflict-cancel-sync-btn"
                onClick={handleClose}
              >
                取消
              </button>
              <button
                type="button"
                className="tv-pill-btn is-primary"
                data-testid="conflict-overwrite-sync-btn"
                disabled={overwritingConflict}
                onClick={() => void handleConfirmConflictOverwrite()}
              >
                {overwritingConflict ? '关联中…' : '覆盖并关联'}
              </button>
            </div>
          </div>
        ) : (
          <>
            <button
              type="button"
              className="tv-icon-close-btn tv-pair-modal-close"
              data-testid="sync-modal-close-btn"
              onClick={handleClose}
              aria-label="关闭"
            >
              ✕
            </button>

            <div className="tv-pair-modal-body">
              <h2 className="tv-pair-modal-title">请输入另一台设备的匹配码</h2>
              <p className="tv-pair-modal-subtitle">
                在另一台设备的「设置 → 我的设备」页面查看匹配码
              </p>

              <div
                className="tv-pair-code-grid"
                data-testid="pair-code-otp-group"
                role="group"
                aria-label="6 位设备匹配码输入框"
              >
                {digits.map((digit, idx) => (
                  <input
                    key={idx}
                    ref={(el) => {
                      inputRefs.current[idx] = el;
                    }}
                    type="text"
                    inputMode="numeric"
                    autoComplete={idx === 0 ? 'one-time-code' : 'off'}
                    aria-label={`匹配码第 ${idx + 1} 位`}
                    data-testid={`pair-code-input-${idx}`}
                    className={`tv-pair-digit-input ${focusedIdx === idx ? 'is-focused' : ''} ${digit ? 'is-filled' : ''}`}
                    value={digit}
                    readOnly={claiming}
                    aria-readonly={claiming}
                    onFocus={() => setFocusedIdx(idx)}
                    onChange={(e) => handleSlotChange(idx, e.target.value)}
                    onCompositionEnd={(e) => handleSlotChange(idx, e.currentTarget.value)}
                    onKeyDown={(e) => handleSlotKeyDown(idx, e)}
                    onPaste={handleSlotPaste}
                  />
                ))}
              </div>

              {claiming && (
                <div className="tv-sync-claiming-status" data-testid="claim-pair-loading">
                  <div className="tv-mini-spinner" aria-hidden="true" />
                  <span>正在验证匹配码并同步…</span>
                </div>
              )}

              {claimError && (
                <div className="tv-pair-error-wrap">
                  <div className="tv-inline-alert" data-testid="claim-pair-error">
                    {claimError}
                  </div>
                  {!claiming && joinedCode.length === 6 && (
                    <button
                      type="button"
                      className="tv-pill-btn is-primary"
                      data-testid="retry-claim-pair-btn"
                      onClick={() => void submitCode(joinedCode)}
                    >
                      重试
                    </button>
                  )}
                </div>
              )}

              <button
                type="button"
                className="tv-pair-help-link"
                data-testid="how-to-find-pair-code-btn"
                onClick={() => setShowHowToTip((prev) => !prev)}
              >
                如何找到设备匹配码
              </button>

              {showHowToTip && (
                <div className="tv-pair-help-box" data-testid="how-to-find-pair-code-tip">
                  <p>1. 两台设备均登录并选择同一个网盘</p>
                  <p>2. 在原设备点击「查看匹配码」，将 6 位数字输入上方即可自动关联</p>
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );

  if (typeof document !== 'undefined') {
    return createPortal(modalNode, document.body);
  }
  return modalNode;
};
