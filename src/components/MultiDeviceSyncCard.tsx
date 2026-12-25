import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  Copy,
  KeyRound,
  Link2Off,
  QrCode,
  RefreshCw,
  Shield,
  Smartphone,
} from 'lucide-react';
import { useBackdropClose } from '../hooks/useBackdropClose';
import {
  claimPairingCode,
  createPairingCode,
  disconnectLocalSync,
  getSyncCredentials,
  getSyncRuntimeMeta,
  type PairingCodeSession,
  setSyncSourcesPreference,
  syncNow,
  type SyncCredentials,
  type SyncRuntimeMeta,
} from '../sync/e2eeSync';

interface MultiDeviceSyncCardProps {
  variant?: 'settings' | 'compact';
  onSyncCompleted?: () => void;
}

function formatRelativeSyncTime(ts: number): string {
  if (!ts || ts <= 0) return '尚未同步';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 15) return '刚刚同步';
  if (diffSec < 60) return `${diffSec} 秒前已同步`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前已同步`;
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `今日 ${hh}:${mm} 已同步`;
}

function formatCountdownClock(remainingMs: number): string {
  const totalSec = Math.max(0, Math.ceil(remainingMs / 1000));
  const m = Math.floor(totalSec / 60);
  const s = totalSec % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export const MultiDeviceSyncCard: React.FC<MultiDeviceSyncCardProps> = ({
  variant = 'settings',
  onSyncCompleted,
}) => {
  const [creds, setCreds] = useState<SyncCredentials | null>(getSyncCredentials);
  const [meta, setMeta] = useState<SyncRuntimeMeta>(getSyncRuntimeMeta);
  const [syncingNow, setSyncingNow] = useState(false);
  const [toastMsg, setToastMsg] = useState('');
  const [modalMode, setModalMode] = useState<'closed' | 'create' | 'claim'>('closed');

  const toastTimerRef = useRef<number | null>(null);

  const refreshSyncSnapshot = useCallback(() => {
    setCreds(getSyncCredentials());
    setMeta(getSyncRuntimeMeta());
  }, []);

  useEffect(() => {
    window.addEventListener('tvbox-sync-status-changed', refreshSyncSnapshot);
    window.addEventListener('tvbox-sync-state-applied', refreshSyncSnapshot);
    return () => {
      window.removeEventListener('tvbox-sync-status-changed', refreshSyncSnapshot);
      window.removeEventListener('tvbox-sync-state-applied', refreshSyncSnapshot);
      if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    };
  }, [refreshSyncSnapshot]);

  const showToast = (msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMsg(''), 2600);
  };

  const handleManualSync = async () => {
    if (!creds || syncingNow) return;
    setSyncingNow(true);
    try {
      const res = await syncNow({ forceFullPull: false, pushIfDirtyOrChanged: true });
      refreshSyncSnapshot();
      onSyncCompleted?.();
      showToast(res.ok ? '多端数据已加密同步' : '当前网络繁忙，稍后自动同步');
    } finally {
      setSyncingNow(false);
    }
  };

  const handleToggleSyncSources = () => {
    const next = !meta.syncSourcesEnabled;
    setSyncSourcesPreference(next);
    refreshSyncSnapshot();
    showToast(next ? '已开启订阅源同步' : '已关闭订阅源同步');
  };

  const handleDisconnect = () => {
    disconnectLocalSync();
    refreshSyncSnapshot();
    showToast('已断开本机多端同步');
  };

  const isConnected = Boolean(creds);

  return (
    <>
      <div
        className={`tv-sync-card ${variant === 'compact' ? 'is-compact' : ''}`}
        data-testid={`multi-device-sync-card-${variant}`}
      >
        <div className="tv-sync-card-head">
          <div className="tv-sync-title-wrap">
            <div className="tv-sync-icon-orb" aria-hidden="true">
              <Smartphone size={17} />
            </div>
            <div className="tv-sync-heading-text">
              <div className="tv-sync-title-line">
                <h3>多端接力同步</h3>
                <span
                  className={`tv-sync-status-pill ${isConnected ? 'is-connected' : ''}`}
                  data-testid="sync-connection-status"
                >
                  <span className="tv-sync-status-dot" aria-hidden="true" />
                  {isConnected ? '已开启多端同步' : '未连接其他设备'}
                </span>
                {toastMsg && <span className="tv-save-toast">{toastMsg}</span>}
              </div>
              <p className="tv-sync-desc">
                {isConnected
                  ? `${formatRelativeSyncTime(meta.lastSyncedAt)}${meta.dirty ? ' · 本地新进度待同步' : ''} · 端到端 AES-256-GCM 加密`
                  : '免注册登录，用 6 位纯数字接力码即可在网页、桌面端、手机与电视间端到端加密同步观看进度、追更与订阅源'}
              </p>
            </div>
          </div>

          <div className="tv-sync-primary-actions">
            <button
              type="button"
              className="tv-pill-btn is-primary"
              data-testid="open-create-pair-code-btn"
              onClick={() => setModalMode('create')}
            >
              <QrCode size={14} />
              <span>生成 6 位接力码</span>
            </button>
            <button
              type="button"
              className="tv-pill-btn"
              data-testid="open-claim-pair-code-btn"
              onClick={() => setModalMode('claim')}
            >
              <KeyRound size={14} />
              <span>输入 6 位接力码</span>
            </button>
            {isConnected && (
              <button
                type="button"
                className="tv-pill-btn is-subtle"
                data-testid="sync-now-btn"
                disabled={syncingNow}
                onClick={() => void handleManualSync()}
              >
                <RefreshCw size={13} className={syncingNow ? 'tv-spin-icon' : undefined} />
                <span>{syncingNow ? '同步中…' : '立即同步'}</span>
              </button>
            )}
          </div>
        </div>

        {(variant === 'settings' || isConnected) && (
          <div className="tv-sync-card-footer">
            <div className="tv-sync-source-switch-row">
              <div className="tv-sync-switch-label">
                <Shield size={13} aria-hidden="true" />
                <span>同步点播源与直播源地址</span>
              </div>
              <button
                type="button"
                role="switch"
                aria-checked={meta.syncSourcesEnabled}
                aria-label="同步点播源与直播源地址"
                data-testid="sync-sources-toggle"
                className={`tv-toggle-switch ${meta.syncSourcesEnabled ? 'is-on' : ''}`}
                onClick={handleToggleSyncSources}
              >
                <span className="tv-toggle-thumb" />
              </button>
            </div>

            {isConnected && (
              <button
                type="button"
                className="tv-text-action-btn tv-sync-disconnect-btn"
                data-testid="disconnect-sync-btn"
                onClick={handleDisconnect}
              >
                <Link2Off size={13} />
                <span>断开本机同步</span>
              </button>
            )}
          </div>
        )}
      </div>

      {modalMode !== 'closed' && (
        <MultiDeviceSyncModal
          initialTab={modalMode}
          syncSourcesEnabled={meta.syncSourcesEnabled}
          onToggleSyncSources={handleToggleSyncSources}
          onPaired={() => {
            refreshSyncSnapshot();
            onSyncCompleted?.();
            showToast('多端接力配对成功，数据已同步');
          }}
          onClose={() => {
            setModalMode('closed');
            refreshSyncSnapshot();
          }}
        />
      )}
    </>
  );
};

interface MultiDeviceSyncModalProps {
  initialTab: 'create' | 'claim';
  syncSourcesEnabled: boolean;
  onToggleSyncSources: () => void;
  onPaired: () => void;
  onClose: () => void;
}

export const MultiDeviceSyncModal: React.FC<MultiDeviceSyncModalProps> = ({
  initialTab,
  syncSourcesEnabled,
  onToggleSyncSources,
  onPaired,
  onClose,
}) => {
  const [tab, setTab] = useState<'create' | 'claim'>(initialTab);
  const [session, setSession] = useState<PairingCodeSession | null>(null);
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState('');
  const [copied, setCopied] = useState(false);
  const [remainingMs, setRemainingMs] = useState(0);

  const [codeInput, setCodeInput] = useState('');
  const [claiming, setClaiming] = useState(false);
  const [claimError, setClaimError] = useState('');
  const autoClaimTriggeredRef = useRef<string>('');

  const backdropProps = useBackdropClose(onClose);

  const startNewCode = useCallback(async () => {
    setCreating(true);
    setCreateError('');
    setCopied(false);
    try {
      const next = await createPairingCode();
      setSession(next);
      setRemainingMs(Math.max(0, next.expiresAtMs - Date.now()));
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : '生成接力码失败，请检查网络后重试');
    } finally {
      setCreating(false);
    }
  }, []);

  useEffect(() => {
    if (tab === 'create' && !session && !creating && !createError) {
      void startNewCode();
    }
  }, [createError, creating, session, startNewCode, tab]);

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
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  const handleClaim = useCallback(
    async (targetCode: string) => {
      const digits = targetCode.replace(/\D+/g, '');
      if (digits.length !== 6 || claiming) return;
      setClaiming(true);
      setClaimError('');
      try {
        await claimPairingCode(digits);
        onPaired();
        onClose();
      } catch (err) {
        setClaimError(err instanceof Error ? err.message : '配对失败，请确认接力码未过期');
      } finally {
        setClaiming(false);
      }
    },
    [claiming, onClose, onPaired]
  );

  const handleCodeInputChange = (rawVal: string) => {
    const digits = rawVal.replace(/\D+/g, '').slice(0, 6);
    setCodeInput(digits);
    setClaimError('');
    if (digits.length === 6 && autoClaimTriggeredRef.current !== digits) {
      autoClaimTriggeredRef.current = digits;
      void handleClaim(digits);
    } else if (digits.length < 6) {
      autoClaimTriggeredRef.current = '';
    }
  };

  const handleCopyCode = () => {
    if (!session) return;
    void navigator.clipboard?.writeText(session.code).catch(() => {});
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1800);
  };

  const isExpired = Boolean(session && remainingMs <= 0);

  const modalNode = (
    <div
      className="tv-modal-backdrop ph-no-capture"
      data-ph-no-capture="true"
      data-testid="multi-device-sync-modal"
      {...backdropProps}
    >
      <div
        className="tv-modal-card tv-sync-dialog ph-no-capture"
        data-ph-no-capture="true"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="tv-modal-header">
          <h2 className="tv-modal-title">多端接力同步</h2>
          <button
            type="button"
            className="tv-icon-close-btn"
            data-testid="sync-modal-close-btn"
            onClick={onClose}
            aria-label="关闭"
          >
            ✕
          </button>
        </div>

        <div className="tv-sync-modal-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'create'}
            data-testid="sync-tab-create"
            className={`tv-pill-btn is-subtle ${tab === 'create' ? 'is-active' : ''}`}
            onClick={() => setTab('create')}
          >
            生成 6 位接力码
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'claim'}
            data-testid="sync-tab-claim"
            className={`tv-pill-btn is-subtle ${tab === 'claim' ? 'is-active' : ''}`}
            onClick={() => setTab('claim')}
          >
            输入 6 位接力码
          </button>
        </div>

        {tab === 'create' ? (
          <div className="tv-sync-create-pane" data-testid="sync-create-pane">
            {creating ? (
              <div className="tv-sync-loading-box">
                <div className="tv-spinner" />
                <span>正在加密生成 6 位接力码…</span>
              </div>
            ) : createError ? (
              <div className="tv-sync-error-box">
                <div className="tv-inline-alert">{createError}</div>
                <button
                  type="button"
                  className="tv-pill-btn is-primary"
                  onClick={() => void startNewCode()}
                >
                  重试生成
                </button>
              </div>
            ) : session ? (
              <>
                <p className="tv-sync-pane-hint">
                  在电视端、手机 App 或另一台电脑打开「多端接力同步」，输入下方 6 位数字或扫码即可完成端到端加密绑定
                </p>

                <div className="tv-sync-code-showcase">
                  <div
                    className={`tv-sync-digits-display ${isExpired ? 'is-expired' : ''}`}
                    data-testid="pair-code-digits"
                  >
                    {session.formattedCode}
                  </div>

                  <div className="tv-sync-code-meta-row">
                    <span
                      className={`tv-sync-countdown-pill ${isExpired ? 'is-expired' : ''}`}
                      data-testid="pair-code-countdown"
                    >
                      {isExpired
                        ? '接力码已过期'
                        : `有效期 ${formatCountdownClock(remainingMs)} · 单次认领即焚`}
                    </span>

                    <div className="tv-row-btns">
                      <button
                        type="button"
                        className="tv-pill-btn is-subtle"
                        data-testid="copy-pair-code-btn"
                        disabled={isExpired}
                        onClick={handleCopyCode}
                      >
                        {copied ? <Check size={13} /> : <Copy size={13} />}
                        <span>{copied ? '已复制' : '复制数字'}</span>
                      </button>
                      <button
                        type="button"
                        className="tv-pill-btn is-subtle"
                        data-testid="refresh-pair-code-btn"
                        onClick={() => void startNewCode()}
                      >
                        <RefreshCw size={13} />
                        <span>换一个码</span>
                      </button>
                    </div>
                  </div>
                </div>

                {session.qrDataUrl && !isExpired && (
                  <div className="tv-sync-qr-wrap">
                    <div className="tv-sync-qr-frame">
                      <img
                        src={session.qrDataUrl}
                        alt="6位接力码二维码"
                        data-testid="pair-code-qr-img"
                      />
                    </div>
                    <span className="tv-sync-qr-caption">手机端支持直接扫码配对</span>
                  </div>
                )}
              </>
            ) : null}

            <div className="tv-sync-modal-switch-bar">
              <span>同步点播源与直播源地址</span>
              <button
                type="button"
                role="switch"
                aria-checked={syncSourcesEnabled}
                className={`tv-toggle-switch ${syncSourcesEnabled ? 'is-on' : ''}`}
                onClick={onToggleSyncSources}
              >
                <span className="tv-toggle-thumb" />
              </button>
            </div>
          </div>
        ) : (
          <form
            className="tv-sync-claim-pane"
            data-testid="sync-claim-pane"
            onSubmit={(e) => {
              e.preventDefault();
              void handleClaim(codeInput);
            }}
          >
            <p className="tv-sync-pane-hint">
              输入另一台设备上显示的 6 位纯数字接力码，输满 6 位自动连接并同步观看历史、追更与订阅源
            </p>

            <div className="tv-sync-pin-box">
              <input
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                maxLength={7}
                autoFocus
                className="tv-sync-pin-input"
                data-testid="claim-pair-code-input"
                placeholder="输入 6 位数字"
                value={
                  codeInput.length > 3
                    ? `${codeInput.slice(0, 3)} ${codeInput.slice(3)}`
                    : codeInput
                }
                onChange={(e) => handleCodeInputChange(e.target.value)}
                disabled={claiming}
              />
            </div>

            {claimError && (
              <div className="tv-inline-alert" data-testid="claim-pair-error">
                {claimError}
              </div>
            )}

            <div className="tv-sync-claim-actions">
              <button
                type="submit"
                className="tv-pill-btn is-primary"
                data-testid="claim-pair-submit-btn"
                disabled={claiming || codeInput.length !== 6}
              >
                {claiming ? '加密验证同步中…' : '立即连接同步'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );

  if (typeof document !== 'undefined') {
    return createPortal(modalNode, document.body);
  }
  return modalNode;
};
