import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Check, RefreshCw, Smartphone, AlertCircle } from 'lucide-react';
import {
  CLOUD_PROVIDER_META,
  loginPan123WithPassword,
  pollCloudQrSession,
  type QrLoginSession,
  startCloudQrSession,
} from '../engine/cloudQrAuth';
import { useBackdropClose } from '../hooks/useBackdropClose';
import { saveCloudCredentials } from '../storage/localStore';
import type { CloudProviderKey } from '../types/tvbox';

interface QrLoginModalProps {
  initialProvider?: CloudProviderKey;
  singleProvider?: boolean;
  onSuccess: (provider: CloudProviderKey, nickname: string) => void;
  onClose: () => void;
}

const PROVIDERS: Array<{ key: CloudProviderKey; label: string }> = [
  { key: 'quark', label: '夸克网盘' },
  { key: 'uc', label: 'UC网盘' },
  { key: 'baidu', label: '百度网盘' },
  { key: 'ali', label: '阿里云盘' },
  { key: 'pan123', label: '123云盘' },
  { key: 'bili', label: '哔哩哔哩' },
];

export const QrLoginModal: React.FC<QrLoginModalProps> = ({
  initialProvider = 'quark',
  singleProvider = true,
  onSuccess,
  onClose,
}) => {
  const [provider, setProvider] = useState<CloudProviderKey>(initialProvider);
  const [session, setSession] = useState<QrLoginSession | null>(null);
  const [loadingQr, setLoadingQr] = useState(true);
  const [statusState, setStatusState] = useState<
    'waiting' | 'scanned' | 'confirmed' | 'expired' | 'error'
  >('waiting');
  const [statusText, setStatusText] = useState('');
  const [zoomed, setZoomed] = useState(false);
  const [manualValue, setManualValue] = useState('');

  // 123Pan account sign-in state
  const [pan123Account, setPan123Account] = useState('');
  const [pan123Password, setPan123Password] = useState('');
  const [submittingPassword, setSubmittingPassword] = useState(false);

  const pollTimerRef = useRef<number | null>(null);
  const finishTimerRef = useRef<number | null>(null);
  const pollInFlightRef = useRef<boolean>(false);
  const mountedRef = useRef<boolean>(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (finishTimerRef.current) {
        window.clearTimeout(finishTimerRef.current);
        finishTimerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    setProvider(initialProvider);
  }, [initialProvider]);

  const clearPoll = () => {
    if (pollTimerRef.current) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
    pollInFlightRef.current = false;
  };

  const clearFinishTimer = () => {
    if (finishTimerRef.current) {
      window.clearTimeout(finishTimerRef.current);
      finishTimerRef.current = null;
    }
  };

  const generateQr = useCallback(async (targetProvider: CloudProviderKey) => {
    clearPoll();
    clearFinishTimer();
    setManualValue('');
    if (targetProvider === 'pan123') {
      setLoadingQr(false);
      setSession(null);
      setStatusState('waiting');
      setStatusText('');
      return;
    }

    setLoadingQr(true);
    setSession(null);
    setStatusState('waiting');
    setStatusText('正在加载二维码…');

    try {
      const nextSession = await startCloudQrSession(targetProvider);
      setSession(nextSession);
      setLoadingQr(false);
      setStatusState('waiting');
      setStatusText(nextSession.appHint);
    } catch (err) {
      setLoadingQr(false);
      setStatusState('error');
      setStatusText(err instanceof Error ? err.message : '获取二维码失败，请重试');
    }
  }, []);

  useEffect(() => {
    void generateQr(provider);
    return () => clearPoll();
  }, [generateQr, provider]);

  useEffect(() => {
    if (
      provider === 'pan123' ||
      !session ||
      statusState === 'confirmed' ||
      statusState === 'expired'
    ) {
      return;
    }

    let cancelled = false;
    pollInFlightRef.current = false;
    const tick = async () => {
      if (cancelled || pollInFlightRef.current) return;
      pollInFlightRef.current = true;
      try {
        const res = await pollCloudQrSession(session);
        if (cancelled) return;
        setStatusState(res.state);
        setStatusText(res.message);

        if (res.state === 'confirmed') {
          clearPoll();
          clearFinishTimer();
          const nick = res.nickname || '已登录';
          const confirmedProvider = session.provider;
          finishTimerRef.current = window.setTimeout(() => {
            finishTimerRef.current = null;
            if (mountedRef.current) {
              onSuccess(confirmedProvider, nick);
            }
          }, 650);
        } else if (res.state === 'expired') {
          clearPoll();
        }
      } catch {
        // Ignore transient network poll hiccup
      } finally {
        pollInFlightRef.current = false;
      }
    };

    pollTimerRef.current = window.setInterval(() => {
      void tick();
    }, 1500);

    return () => {
      cancelled = true;
      clearPoll();
    };
  }, [onSuccess, provider, session, statusState]);

  const handlePan123PasswordLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pan123Account.trim() || !pan123Password.trim() || submittingPassword) return;
    setSubmittingPassword(true);
    setStatusState('waiting');
    setStatusText('正在登录…');
    try {
      const { nickname } = await loginPan123WithPassword(pan123Account, pan123Password);
      setStatusState('confirmed');
      setStatusText(`登录成功（${nickname}）`);
      onSuccess('pan123', nickname);
    } catch (err) {
      setStatusState('error');
      setStatusText(err instanceof Error ? err.message : '登录失败');
    } finally {
      setSubmittingPassword(false);
    }
  };

  const handleSaveManualCredential = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = manualValue.trim();
    if (!clean) return;
    const meta = CLOUD_PROVIDER_META[provider];
    const nick = `${meta.brandName}用户`;

    if (provider === 'quark') {
      saveCloudCredentials({ quarkCookie: clean, quarkNickname: nick });
    } else if (provider === 'uc') {
      saveCloudCredentials({ ucCookie: clean, ucNickname: nick });
    } else if (provider === 'baidu') {
      saveCloudCredentials({ baiduCookie: clean, baiduNickname: nick });
    } else if (provider === 'ali') {
      saveCloudCredentials({ aliRefreshToken: clean, aliNickname: nick });
    } else if (provider === 'pan123') {
      saveCloudCredentials({ pan123Token: clean, pan123Nickname: nick });
    } else if (provider === 'bili') {
      saveCloudCredentials({ biliCookie: clean, biliNickname: nick });
    }

    clearPoll();
    setStatusState('confirmed');
    onSuccess(provider, nick);
  };

  const activeMeta = CLOUD_PROVIDER_META[provider];
  const backdropProps = useBackdropClose(onClose);

  const hasOverlay =
    statusState === 'scanned' ||
    statusState === 'confirmed' ||
    statusState === 'expired' ||
    statusState === 'error';

  return (
    <div
      className="tv-modal-backdrop ph-no-capture"
      data-ph-no-capture="true"
      data-testid="qr-login-modal"
      data-provider={provider}
      data-qr-state={statusState}
      {...backdropProps}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      <div
        className="tv-modal-card tv-qr-dialog ph-no-capture"
        data-ph-no-capture="true"
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
      >
        <div className="tv-modal-header">
          <h2 className="tv-modal-title" data-testid="qr-modal-title">
            登录{activeMeta.brandName}
          </h2>
          <button
            type="button"
            className="tv-icon-close-btn"
            data-testid="qr-close-btn"
            onClick={onClose}
            aria-label="关闭"
          >
            ✕
          </button>
        </div>

        {!singleProvider && (
          <div className="tv-qr-provider-tabs" data-testid="qr-provider-tabs">
            {PROVIDERS.map((p) => (
              <button
                key={p.key}
                type="button"
                data-testid={`qr-tab-${p.key}`}
                className={`tv-pill-btn is-subtle ${provider === p.key ? 'is-active' : ''}`}
                onClick={() => setProvider(p.key)}
              >
                {p.label}
              </button>
            ))}
          </div>
        )}

        {provider === 'pan123' ? (
          <div className="tv-qr-stage">
            <form className="tv-login-stack-form" onSubmit={handlePan123PasswordLogin}>
              <input
                type="text"
                className="tv-text-input"
                placeholder="手机号或邮箱"
                value={pan123Account}
                onChange={(e) => setPan123Account(e.target.value)}
                autoFocus
              />
              <input
                type="password"
                className="tv-text-input"
                placeholder="登录密码"
                value={pan123Password}
                onChange={(e) => setPan123Password(e.target.value)}
              />
              <button
                type="submit"
                className="tv-pill-btn is-primary"
                disabled={submittingPassword || !pan123Account.trim() || !pan123Password.trim()}
              >
                {submittingPassword ? '登录中…' : '登录'}
              </button>
            </form>

            {statusText && (
              <div className={`tv-qr-status-banner is-${statusState}`} data-testid="qr-status-banner">
                {statusText}
              </div>
            )}

            <details className="tv-qr-manual-box">
              <summary>使用 Token 登录</summary>
              <form className="tv-config-form" onSubmit={handleSaveManualCredential}>
                <input
                  type="password"
                  className="tv-text-input"
                  data-testid="qr-manual-cred-input"
                  placeholder="粘贴 123 云盘 Bearer Token"
                  value={manualValue}
                  onChange={(e) => setManualValue(e.target.value)}
                />
                <button
                  type="submit"
                  className="tv-pill-btn is-primary"
                  data-testid="qr-manual-save-btn"
                  disabled={!manualValue.trim()}
                >
                  确定
                </button>
              </form>
            </details>
          </div>
        ) : (
          <div className="tv-qr-stage">
            {loadingQr ? (
              <div className="tv-qr-box is-loading">
                <div className="tv-spinner" />
                <span className="tv-qr-loading-label">正在生成二维码…</span>
              </div>
            ) : session?.qrImageDataUrl ? (
              <div
                className={`tv-qr-box ${zoomed ? 'is-zoomed' : ''} ${hasOverlay ? 'is-dimmed' : ''}`}
                onClick={() => {
                  if (!hasOverlay) setZoomed((z) => !z);
                }}
                title={hasOverlay ? undefined : '点击缩放二维码'}
              >
                <img
                  src={session.qrImageDataUrl}
                  alt={`${activeMeta.brandName}登录二维码`}
                  data-testid="qr-code-image"
                  data-qr-url={session.qrText}
                />

                {statusState === 'scanned' && (
                  <div className="tv-qr-scanned-mask" data-testid="qr-scanned-overlay">
                    <div className="tv-qr-check-circle" aria-hidden="true">
                      <Check size={28} strokeWidth={3} />
                    </div>
                    <span className="tv-qr-overlay-title">扫码成功</span>
                    <small className="tv-qr-overlay-sub">请在手机端点击确认登录</small>
                  </div>
                )}

                {statusState === 'confirmed' && (
                  <div className="tv-qr-scanned-mask is-confirmed" data-testid="qr-confirmed-overlay">
                    <div className="tv-qr-check-circle" aria-hidden="true">
                      <Check size={28} strokeWidth={3} />
                    </div>
                    <span className="tv-qr-overlay-title">登录成功</span>
                    <small className="tv-qr-overlay-sub">正在进入…</small>
                  </div>
                )}

                {statusState === 'expired' && (
                  <div className="tv-qr-expired-mask" data-testid="qr-expired-overlay">
                    <div className="tv-qr-expired-icon" aria-hidden="true">
                      <RefreshCw size={24} />
                    </div>
                    <span className="tv-qr-overlay-title">二维码已过期</span>
                    <button
                      type="button"
                      className="tv-pill-btn is-primary"
                      onClick={(e) => {
                        e.stopPropagation();
                        void generateQr(provider);
                      }}
                    >
                      点击刷新
                    </button>
                  </div>
                )}

                {statusState === 'error' && (
                  <div className="tv-qr-expired-mask" data-testid="qr-error-overlay">
                    <div className="tv-qr-expired-icon is-error" aria-hidden="true">
                      <AlertCircle size={24} />
                    </div>
                    <span className="tv-qr-overlay-title">授权未完成</span>
                    <button
                      type="button"
                      className="tv-pill-btn is-primary"
                      onClick={(e) => {
                        e.stopPropagation();
                        void generateQr(provider);
                      }}
                    >
                      重新获取
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <div className="tv-qr-box is-loading">
                <span>{statusText || '加载失败'}</span>
                <button
                  type="button"
                  className="tv-pill-btn is-primary"
                  onClick={() => void generateQr(provider)}
                >
                  重试
                </button>
              </div>
            )}

            <div className={`tv-qr-status-banner is-${statusState}`} data-testid="qr-status-banner">
              {statusState === 'scanned' ? (
                <>
                  <Smartphone size={15} aria-hidden="true" />
                  <span>扫码成功，请在手机端确认登录</span>
                </>
              ) : statusState === 'confirmed' ? (
                <>
                  <Check size={15} aria-hidden="true" />
                  <span>{statusText || '登录成功'}</span>
                </>
              ) : (
                <span>{statusText}</span>
              )}
            </div>

            <button
              type="button"
              className="tv-text-action-btn"
              data-testid="qr-refresh-btn"
              onClick={() => void generateQr(provider)}
            >
              {statusState === 'scanned' ? '重新扫码' : '刷新二维码'}
            </button>

            <details className="tv-qr-manual-box">
              <summary>
                使用 {provider === 'ali' ? 'RefreshToken' : 'Cookie'} 登录
              </summary>
              <form className="tv-config-form" onSubmit={handleSaveManualCredential}>
                <input
                  type="password"
                  className="tv-text-input"
                  data-testid="qr-manual-cred-input"
                  placeholder={
                    provider === 'ali'
                      ? '粘贴阿里云盘 refresh_token'
                      : `粘贴 ${activeMeta.brandName} Cookie`
                  }
                  value={manualValue}
                  onChange={(e) => setManualValue(e.target.value)}
                />
                <button
                  type="submit"
                  className="tv-pill-btn is-primary"
                  data-testid="qr-manual-save-btn"
                  disabled={!manualValue.trim()}
                >
                  确定
                </button>
              </form>
            </details>
          </div>
        )}
      </div>
    </div>
  );
};
