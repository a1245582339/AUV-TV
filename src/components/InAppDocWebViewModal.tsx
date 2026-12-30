import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { ExternalLink, Info, RefreshCw, ShieldCheck, X } from 'lucide-react';
import { useBackdropClose } from '../hooks/useBackdropClose';

export interface InAppDocWebViewTarget {
  kind: 'privacy' | 'about';
  title: string;
  url: string;
}

interface InAppDocWebViewModalProps {
  target: InAppDocWebViewTarget | null;
  onClose: () => void;
  onOpenExternalUrl: (url: string) => void;
}

function buildEmbedUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    parsed.searchParams.set('embed', '1');
    return parsed.toString();
  } catch {
    return rawUrl.includes('?') ? `${rawUrl}&embed=1` : `${rawUrl}?embed=1`;
  }
}

/**
 * In-App WebView modal rendering official docs pages (Privacy Policy / About Us)
 * inside a clean native-feeling container with external browser fallback.
 */
export const InAppDocWebViewModal: React.FC<InAppDocWebViewModalProps> = ({
  target,
  onClose,
  onOpenExternalUrl,
}) => {
  const [loading, setLoading] = useState(true);
  const [loadSlow, setLoadSlow] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const backdropProps = useBackdropClose(onClose, Boolean(target));

  const embedUrl = useMemo(() => (target ? buildEmbedUrl(target.url) : ''), [target]);

  useEffect(() => {
    if (!target) return;
    setLoading(true);
    setLoadSlow(false);
    const timer = window.setTimeout(() => {
      setLoadSlow(true);
    }, 8000);
    return () => window.clearTimeout(timer);
  }, [target, reloadNonce]);

  useEffect(() => {
    if (!target) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [target, onClose]);

  if (!target || typeof document === 'undefined') return null;

  const IconComp = target.kind === 'privacy' ? ShieldCheck : Info;

  return createPortal(
    <div
      className="tv-modal-backdrop tv-doc-webview-backdrop"
      data-testid="inapp-doc-webview-modal"
      data-doc-kind={target.kind}
      {...backdropProps}
    >
      <div
        className="tv-modal-card tv-doc-webview-card"
        role="dialog"
        aria-modal="true"
        aria-label={target.title}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="tv-doc-webview-header">
          <div className="tv-doc-webview-title-wrap">
            <span className="tv-setting-icon-badge is-cyan">
              <IconComp size={16} aria-hidden="true" />
            </span>
            <div className="tv-doc-webview-title-meta">
              <h3>{target.title}</h3>
              <span className="tv-doc-webview-host">{target.url.replace(/^https?:\/\//i, '')}</span>
            </div>
          </div>

          <div className="tv-row-btns">
            <button
              type="button"
              className="tv-pill-btn is-subtle tv-icon-label-btn"
              data-testid="inapp-doc-webview-external-btn"
              onClick={() => onOpenExternalUrl(target.url)}
            >
              <ExternalLink size={13} aria-hidden="true" />
              <span>浏览器打开</span>
            </button>
            <button
              type="button"
              className="tv-icon-close-btn"
              data-testid="inapp-doc-webview-close-btn"
              aria-label="关闭"
              onClick={onClose}
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="tv-doc-webview-body">
          {loading && (
            <div className="tv-doc-webview-loading" data-testid="inapp-doc-webview-loading">
              <div className="tv-spinner" />
              <span>正在加载官网文档…</span>
              {loadSlow && (
                <div className="tv-doc-webview-fallback-actions">
                  <button
                    type="button"
                    className="tv-pill-btn is-subtle tv-icon-label-btn"
                    onClick={() => setReloadNonce((n) => n + 1)}
                  >
                    <RefreshCw size={13} aria-hidden="true" />
                    <span>重新加载</span>
                  </button>
                  <button
                    type="button"
                    className="tv-pill-btn is-subtle is-primary tv-icon-label-btn"
                    onClick={() => onOpenExternalUrl(target.url)}
                  >
                    <ExternalLink size={13} aria-hidden="true" />
                    <span>用系统浏览器打开</span>
                  </button>
                </div>
              )}
            </div>
          )}

          <iframe
            key={`${embedUrl}#${reloadNonce}`}
            src={embedUrl}
            title={target.title}
            className={`tv-doc-webview-iframe ${loading ? 'is-loading' : ''}`}
            data-testid="inapp-doc-webview-iframe"
            referrerPolicy="no-referrer-when-downgrade"
            onLoad={() => setLoading(false)}
          />
        </div>
      </div>
    </div>,
    document.body
  );
};
