import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, Copy, Link2Off, MoreHorizontal, RefreshCw, Smartphone } from 'lucide-react';
import { useBackdropClose } from '../hooks/useBackdropClose';
import {
  claimPairingCode,
  confirmOverwriteWithRemoteSync,
  createPairingCode,
  disconnectLocalSync,
  getSyncCredentials,
  getSyncRuntimeMeta,
  isAbortError,
  PAIR_CODE_TTL_SEC,
  PAIR_WAIT_POLL_INTERVAL_MS,
  type PairingCodeSession,
  type PendingSyncConflictSession,
  syncNow,
  type SyncCredentials,
  type SyncRuntimeMeta,
} from '../sync/e2eeSync';

interface MultiDeviceSyncCardProps {
  variant?: 'settings' | 'compact';
  onSyncCompleted?: () => void;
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

export const MultiDeviceSyncCard: React.FC<MultiDeviceSyncCardProps> = ({
  variant = 'settings',
  onSyncCompleted,
}) => {
  const [creds, setCreds] = useState<SyncCredentials | null>(getSyncCredentials);
  const [meta, setMeta] = useState<SyncRuntimeMeta>(getSyncRuntimeMeta);
  const [toastMsg, setToastMsg] = useState('');
  const [modalMode, setModalMode] = useState<'closed' | 'create' | 'claim'>('closed');
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);

  const toastTimerRef = useRef<number | null>(null);
  const moreMenuWrapRef = useRef<HTMLDivElement | null>(null);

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

  useEffect(() => {
    if (!moreMenuOpen) return;
    const onPointerDown = (e: MouseEvent) => {
      if (moreMenuWrapRef.current && !moreMenuWrapRef.current.contains(e.target as Node)) {
        setMoreMenuOpen(false);
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    return () => window.removeEventListener('mousedown', onPointerDown);
  }, [moreMenuOpen]);

  const showToast = (msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMsg(''), 2800);
  };

  const handleDisconnect = () => {
    setMoreMenuOpen(false);
    disconnectLocalSync();
    refreshSyncSnapshot();
    showToast('已断开本机同步');
  };

  const isConnected = Boolean(creds);

  const modalOverlay = modalMode !== 'closed' && (
    <MultiDeviceSyncModal
      initialTab={modalMode}
      onPaired={(reason) => {
        refreshSyncSnapshot();
        onSyncCompleted?.();
        showToast(
          reason === 'remote_connected'
            ? '新设备已连接，数据已自动同步'
            : '多端接力配对成功，数据已同步'
        );
      }}
      onClose={() => {
        setModalMode('closed');
        refreshSyncSnapshot();
        if (getSyncCredentials()) {
          void syncNow({ forceFullPull: false }).then(() => {
            refreshSyncSnapshot();
          });
        }
      }}
    />
  );

  if (variant === 'compact') {
    return (
      <>
        <button
          type="button"
          className={`tv-sync-compact-pill ${isConnected ? 'is-connected' : ''}`}
          data-testid="multi-device-sync-card-compact"
          onClick={() => setModalMode('claim')}
        >
          {isConnected ? (
            <span className="tv-sync-live-dot" aria-hidden="true" />
          ) : (
            <Smartphone size={13} aria-hidden="true" />
          )}
          <span>{isConnected ? '多端接力 · 已连接' : '多端接力'}</span>
        </button>
        {toastMsg && (
          <span className="tv-save-toast" data-testid="sync-toast-msg">
            {toastMsg}
          </span>
        )}
        {modalOverlay}
      </>
    );
  }

  return (
    <>
      <div
        className="tv-sync-card tv-sync-slim-bar"
        data-testid="multi-device-sync-card-settings"
      >
        <div className="tv-sync-slim-left">
          <div className="tv-sync-mini-orb" aria-hidden="true">
            <Smartphone size={14} />
          </div>
          <span className="tv-sync-slim-title">多端接力</span>
          <span
            className={`tv-sync-slim-status ${isConnected ? 'is-connected' : ''}`}
            data-testid="sync-connection-status"
          >
            {isConnected && <span className="tv-sync-live-dot" aria-hidden="true" />}
            <span>
              {isConnected
                ? `已连接 · ${formatRelativeSyncTime(meta.lastSyncedAt)}`
                : '未连接其他设备'}
            </span>
          </span>
          {toastMsg && (
            <span className="tv-save-toast" data-testid="sync-toast-msg">
              {toastMsg}
            </span>
          )}
        </div>

        <div className="tv-sync-slim-actions">
          <button
            type="button"
            className="tv-pill-btn is-subtle is-primary tv-sync-main-btn"
            data-testid="open-sync-modal-btn"
            onClick={() => setModalMode('claim')}
          >
            <span>{isConnected ? '添加设备' : '连接设备'}</span>
          </button>

          {isConnected && (
            <div className="tv-sync-more-wrap" ref={moreMenuWrapRef}>
              <button
                type="button"
                className="tv-sync-more-btn"
                data-testid="sync-more-menu-btn"
                aria-label="更多同步选项"
                aria-expanded={moreMenuOpen}
                onClick={() => setMoreMenuOpen((prev) => !prev)}
              >
                <MoreHorizontal size={15} />
              </button>

              {moreMenuOpen && (
                <div className="tv-sync-more-popover" role="menu">
                  <button
                    type="button"
                    role="menuitem"
                    className="tv-sync-more-danger-item"
                    data-testid="disconnect-sync-btn"
                    onClick={handleDisconnect}
                  >
                    <Link2Off size={13} />
                    <span>断开本机同步</span>
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {modalOverlay}
    </>
  );
};

interface MultiDeviceSyncModalProps {
  initialTab?: 'create' | 'claim';
  syncSourcesEnabled?: boolean;
  onToggleSyncSources?: () => void;
  onPaired: (reason?: 'claimed' | 'remote_connected') => void;
  onClose: () => void;
}

export const MultiDeviceSyncModal: React.FC<MultiDeviceSyncModalProps> = ({
  initialTab = 'claim',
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
  const [pendingConflict, setPendingConflict] = useState<PendingSyncConflictSession | null>(null);
  const [overwritingConflict, setOverwritingConflict] = useState(false);

  const autoClaimTriggeredRef = useRef<string>('');
  const initialVersionRef = useRef<number>(0);
  const pollInFlightRef = useRef<boolean>(false);
  const remotePairedDoneRef = useRef<boolean>(false);
  const createAbortRef = useRef<AbortController | null>(null);
  const claimAbortRef = useRef<AbortController | null>(null);
  const overwriteAbortRef = useRef<AbortController | null>(null);
  const pollAbortRef = useRef<AbortController | null>(null);
  const onPairedRef = useRef(onPaired);
  const onCloseRef = useRef(onClose);
  onPairedRef.current = onPaired;
  onCloseRef.current = onClose;

  const abortActiveOperations = useCallback(() => {
    if (createAbortRef.current) {
      createAbortRef.current.abort();
      createAbortRef.current = null;
    }
    if (claimAbortRef.current) {
      claimAbortRef.current.abort();
      claimAbortRef.current = null;
    }
    if (overwriteAbortRef.current) {
      overwriteAbortRef.current.abort();
      overwriteAbortRef.current = null;
    }
    if (pollAbortRef.current) {
      pollAbortRef.current.abort();
      pollAbortRef.current = null;
    }
    pollInFlightRef.current = false;
    autoClaimTriggeredRef.current = '';
    setCreating(false);
    setClaiming(false);
    setOverwritingConflict(false);
  }, []);

  useEffect(() => {
    return () => {
      createAbortRef.current?.abort();
      createAbortRef.current = null;
      claimAbortRef.current?.abort();
      claimAbortRef.current = null;
      overwriteAbortRef.current?.abort();
      overwriteAbortRef.current = null;
      pollAbortRef.current?.abort();
      pollAbortRef.current = null;
      pollInFlightRef.current = false;
    };
  }, []);

  const handleCancelModal = useCallback(() => {
    abortActiveOperations();
    setPendingConflict(null);
    onCloseRef.current();
  }, [abortActiveOperations]);

  const handleSelectTab = useCallback(
    (nextTab: 'create' | 'claim') => {
      if (nextTab === tab) return;
      abortActiveOperations();
      if (nextTab === 'claim') {
        setCreateError('');
      } else {
        setClaimError('');
      }
      setTab(nextTab);
    },
    [abortActiveOperations, tab]
  );

  const backdropProps = useBackdropClose(handleCancelModal);

  const startNewCode = useCallback(async () => {
    if (createAbortRef.current) {
      createAbortRef.current.abort();
    }
    const controller = new AbortController();
    createAbortRef.current = controller;

    setCreating(true);
    setCreateError('');
    setCopied(false);
    remotePairedDoneRef.current = false;
    try {
      const next = await createPairingCode({ signal: controller.signal });
      if (controller.signal.aborted || createAbortRef.current !== controller) {
        return;
      }
      initialVersionRef.current =
        typeof next.initialVersion === 'number' && next.initialVersion > 0
          ? next.initialVersion
          : getSyncRuntimeMeta().lastVersion;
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
      setCreateError(err instanceof Error ? err.message : '生成接力码失败，请检查网络后重试');
    } finally {
      if (createAbortRef.current === controller) {
        createAbortRef.current = null;
        setCreating(false);
      }
    }
  }, []);

  useEffect(() => {
    if (tab === 'create' && !session && !creating && !createError) {
      void startNewCode();
    }
  }, [createError, creating, session, startNewCode, tab]);

  useEffect(() => {
    if (!session || tab !== 'create') return;
    const tick = () => {
      setRemainingMs(Math.max(0, session.expiresAtMs - Date.now()));
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [session, tab]);

  // While displaying the 6-digit pairing code, quietly poll every 2.5s via lightweight `?sinceVersion=`.
  useEffect(() => {
    if (tab !== 'create' || !session || creating) return;
    if (session.expiresAtMs <= Date.now()) return;

    let cancelled = false;
    const checkRemotePaired = async () => {
      if (cancelled || pollInFlightRef.current || remotePairedDoneRef.current) return;
      if (session.expiresAtMs <= Date.now()) return;
      pollInFlightRef.current = true;
      const controller = new AbortController();
      pollAbortRef.current = controller;
      try {
        const res = await syncNow({ forceFullPull: false, signal: controller.signal });
        if (cancelled || controller.signal.aborted || remotePairedDoneRef.current) return;
        const latestVer = getSyncRuntimeMeta().lastVersion;
        if (res.diff && latestVer > initialVersionRef.current) {
          remotePairedDoneRef.current = true;
          onPairedRef.current('remote_connected');
          onCloseRef.current();
        } else if (!res.diff && latestVer > initialVersionRef.current) {
          initialVersionRef.current = latestVer;
        }
      } finally {
        if (pollAbortRef.current === controller) {
          pollAbortRef.current = null;
        }
        pollInFlightRef.current = false;
      }
    };

    const timer = window.setInterval(() => {
      void checkRemotePaired();
    }, PAIR_WAIT_POLL_INTERVAL_MS);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
      if (pollAbortRef.current) {
        pollAbortRef.current.abort();
        pollAbortRef.current = null;
      }
      pollInFlightRef.current = false;
    };
  }, [creating, session, tab]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        handleCancelModal();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleCancelModal]);

  const handleClaim = useCallback(async (targetCode: string) => {
    const digits = extractHalfWidthDigits(targetCode);
    if (digits.length !== 6 || claimAbortRef.current) return;

    const controller = new AbortController();
    claimAbortRef.current = controller;
    setClaiming(true);
    setClaimError('');
    try {
      const res = await claimPairingCode(digits, {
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
      onPairedRef.current('claimed');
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
      setClaimError(err instanceof Error ? err.message : '配对失败，请确认接力码未过期');
    } finally {
      if (claimAbortRef.current === controller) {
        claimAbortRef.current = null;
        setClaiming(false);
      }
    }
  }, []);

  const handleConfirmConflictOverwrite = async () => {
    if (!pendingConflict || overwriteAbortRef.current) return;
    const controller = new AbortController();
    overwriteAbortRef.current = controller;
    setOverwritingConflict(true);
    setClaimError('');
    try {
      await confirmOverwriteWithRemoteSync(pendingConflict, {
        signal: controller.signal,
      });
      if (controller.signal.aborted || overwriteAbortRef.current !== controller) {
        return;
      }
      setPendingConflict(null);
      onPairedRef.current('claimed');
      onCloseRef.current();
    } catch (err) {
      if (
        controller.signal.aborted ||
        isAbortError(err) ||
        overwriteAbortRef.current !== controller
      ) {
        return;
      }
      setClaimError(err instanceof Error ? err.message : '覆盖同步失败，请稍后重试');
    } finally {
      if (overwriteAbortRef.current === controller) {
        overwriteAbortRef.current = null;
        setOverwritingConflict(false);
      }
    }
  };

  const handleCancelConflict = () => {
    handleCancelModal();
  };

  const handleCodeInputChange = (rawVal: string) => {
    if (claiming || claimAbortRef.current) return;
    const digits = extractHalfWidthDigits(rawVal);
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
        {pendingConflict ? (
          <div className="tv-sync-conflict-pane" data-testid="sync-source-conflict-dialog">
            <div className="tv-modal-header">
              <h2 className="tv-modal-title">两端片源不一致，无法直接合并</h2>
              <button
                type="button"
                className="tv-icon-close-btn"
                onClick={handleCancelConflict}
                aria-label="关闭"
              >
                ✕
              </button>
            </div>

            <p className="tv-sync-conflict-desc">
              当前设备配置的片源与对方设备不同。继续同步将使用对方设备的片源，并覆盖本机当前的片源、观看历史与追更记录。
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
                onClick={handleCancelConflict}
              >
                取消同步
              </button>
              <button
                type="button"
                className="tv-pill-btn is-primary"
                data-testid="conflict-overwrite-sync-btn"
                disabled={overwritingConflict}
                onClick={() => void handleConfirmConflictOverwrite()}
              >
                {overwritingConflict ? '同步中…' : '覆盖本机并同步'}
              </button>
            </div>
          </div>
        ) : (
          <>
            <div className="tv-modal-header">
              <h2 className="tv-modal-title">多端接力</h2>
              <button
                type="button"
                className="tv-icon-close-btn"
                data-testid="sync-modal-close-btn"
                onClick={handleCancelModal}
                aria-label="关闭"
              >
                ✕
              </button>
            </div>

            <div className="tv-sync-segmented" role="tablist">
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'claim'}
                data-testid="sync-tab-claim"
                className={`tv-sync-seg-btn ${tab === 'claim' ? 'is-active' : ''}`}
                onClick={() => handleSelectTab('claim')}
              >
                输入接力码
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'create'}
                data-testid="sync-tab-create"
                className={`tv-sync-seg-btn ${tab === 'create' ? 'is-active' : ''}`}
                onClick={() => handleSelectTab('create')}
              >
                生成接力码
              </button>
            </div>

            {tab === 'claim' ? (
              <form
                className="tv-sync-claim-pane"
                data-testid="sync-claim-pane"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!claiming) {
                    void handleClaim(codeInput);
                  }
                }}
              >
                <p className="tv-sync-pane-hint">输入另一台设备的 6 位接力码，输满自动同步</p>

                <div className="tv-sync-pin-box">
                  <input
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    autoFocus
                    className="tv-sync-pin-input"
                    data-testid="claim-pair-code-input"
                    placeholder="000 000"
                    value={
                      codeInput.length > 3
                        ? `${codeInput.slice(0, 3)} ${codeInput.slice(3)}`
                        : codeInput
                    }
                    onChange={(e) => handleCodeInputChange(e.target.value)}
                    onCompositionEnd={(e) => handleCodeInputChange(e.currentTarget.value)}
                    onPaste={(e) => {
                      if (claiming) {
                        e.preventDefault();
                        return;
                      }
                      const pasted = e.clipboardData?.getData('text') || '';
                      const digits = extractHalfWidthDigits(pasted);
                      if (digits.length > 0) {
                        e.preventDefault();
                        handleCodeInputChange(digits);
                      }
                    }}
                    readOnly={claiming}
                    aria-readonly={claiming}
                  />
                </div>

                {claiming && (
                  <div className="tv-sync-claiming-status" data-testid="claim-pair-loading">
                    <div className="tv-mini-spinner" aria-hidden="true" />
                    <span>正在连接并自动同步…</span>
                  </div>
                )}

                {claimError && (
                  <>
                    <div className="tv-inline-alert" data-testid="claim-pair-error">
                      {claimError}
                    </div>
                    {!claiming && codeInput.length === 6 && (
                      <div className="tv-sync-claim-actions">
                        <button
                          type="button"
                          className="tv-pill-btn is-primary"
                          data-testid="retry-claim-pair-btn"
                          onClick={() => void handleClaim(codeInput)}
                        >
                          重试
                        </button>
                      </div>
                    )}
                  </>
                )}
              </form>
            ) : (
              <div className="tv-sync-create-pane" data-testid="sync-create-pane">
                {creating ? (
                  <div className="tv-sync-loading-box" data-testid="create-pair-loading">
                    <div className="tv-spinner" />
                    <span>正在生成接力码…</span>
                  </div>
                ) : createError ? (
                  <div className="tv-sync-error-box" data-testid="create-pair-error-box">
                    <div className="tv-inline-alert" data-testid="create-pair-error">
                      {createError}
                    </div>
                    <button
                      type="button"
                      className="tv-pill-btn is-primary"
                      data-testid="retry-create-pair-btn"
                      onClick={() => void startNewCode()}
                    >
                      重试
                    </button>
                  </div>
                ) : session ? (
                  <>
                    <p className="tv-sync-pane-hint">在其他设备输入 6 位数字或扫码即可自动同步</p>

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
                          {isExpired ? '已过期' : `${formatCountdownClock(remainingMs)} 内有效`}
                        </span>

                        <div className="tv-row-btns">
                          <button
                            type="button"
                            className="tv-pill-btn is-subtle tv-sync-mini-action"
                            data-testid="copy-pair-code-btn"
                            disabled={isExpired}
                            onClick={handleCopyCode}
                          >
                            {copied ? <Check size={12} /> : <Copy size={12} />}
                            <span>{copied ? '已复制' : '复制'}</span>
                          </button>
                          <button
                            type="button"
                            className="tv-pill-btn is-subtle tv-sync-mini-action"
                            data-testid="refresh-pair-code-btn"
                            onClick={() => void startNewCode()}
                          >
                            <RefreshCw size={12} />
                            <span>换码</span>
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
                      </div>
                    )}
                  </>
                ) : null}
              </div>
            )}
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
