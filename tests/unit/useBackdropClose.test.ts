import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppDownloadGateModal } from '../../src/components/AppDownloadGateModal';
import { ConfigModal } from '../../src/components/ConfigModal';
import { QrLoginModal } from '../../src/components/QrLoginModal';
import { SourcePickerModal } from '../../src/components/SourcePickerModal';
import { TopNavBar } from '../../src/components/TopNavBar';
import { BUY_ME_A_COFFEE_URL, getBuyMeACoffeeUrl } from '../../src/config/support';
import { useBackdropClose } from '../../src/hooks/useBackdropClose';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function dispatchPointerEvent(
  target: EventTarget,
  type: 'pointerdown' | 'pointerup' | 'pointercancel',
  init: MouseEventInit = {}
) {
  const EvtCtor =
    typeof window !== 'undefined' && typeof window.PointerEvent === 'function'
      ? window.PointerEvent
      : MouseEvent;
  target.dispatchEvent(new EvtCtor(type, { bubbles: true, cancelable: true, button: 0, ...init }));
}

function dispatchMouseEvent(
  target: EventTarget,
  type: 'mousedown' | 'mouseup' | 'click',
  init: MouseEventInit = {}
) {
  target.dispatchEvent(
    new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, ...init })
  );
}

/**
 * Simulates the real browser sequence when a user presses down inside modal
 * content (e.g. selecting text in an <input>), drags outside onto the backdrop,
 * and releases: the browser fires `click` on the common ancestor (the backdrop).
 */
function simulateDragOutToBackdrop(innerEl: HTMLElement, backdropEl: HTMLElement) {
  act(() => {
    dispatchPointerEvent(innerEl, 'pointerdown');
    dispatchMouseEvent(innerEl, 'mousedown');
    dispatchPointerEvent(backdropEl, 'pointerup');
    dispatchMouseEvent(backdropEl, 'mouseup');
    dispatchMouseEvent(backdropEl, 'click');
  });
}

function simulateDirectBackdropClick(backdropEl: HTMLElement) {
  act(() => {
    dispatchPointerEvent(backdropEl, 'pointerdown');
    dispatchMouseEvent(backdropEl, 'mousedown');
    dispatchPointerEvent(backdropEl, 'pointerup');
    dispatchMouseEvent(backdropEl, 'mouseup');
    dispatchMouseEvent(backdropEl, 'click');
  });
}

describe('useBackdropClose', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  const Harness: React.FC<{ onClose?: () => void; enabled?: boolean }> = ({
    onClose,
    enabled = true,
  }) => {
    const backdropProps = useBackdropClose(onClose, enabled);
    return React.createElement(
      'div',
      { 'data-testid': 'backdrop', ...backdropProps },
      React.createElement(
        'div',
        { 'data-testid': 'card', onClick: (e: React.MouseEvent) => e.stopPropagation() },
        React.createElement('input', { 'data-testid': 'input', defaultValue: 'select me' })
      )
    );
  };

  it('does NOT close when pointerdown/mousedown starts inside modal content and mouseup/click ends on backdrop', () => {
    const onClose = vi.fn();
    act(() => {
      root.render(React.createElement(Harness, { onClose }));
    });

    const backdrop = container.querySelector('[data-testid="backdrop"]') as HTMLElement;
    const input = container.querySelector('[data-testid="input"]') as HTMLElement;

    // Full pointer + mouse drag-out sequence
    simulateDragOutToBackdrop(input, backdrop);
    expect(onClose).not.toHaveBeenCalled();

    // Mouse-only drag-out sequence (no pointer events)
    act(() => {
      dispatchMouseEvent(input, 'mousedown');
      dispatchMouseEvent(backdrop, 'mouseup');
      dispatchMouseEvent(backdrop, 'click');
    });
    expect(onClose).not.toHaveBeenCalled();
  });

  it('DOES close when pointerdown/mousedown starts directly on backdrop and click ends on backdrop', () => {
    const onClose = vi.fn();
    act(() => {
      root.render(React.createElement(Harness, { onClose }));
    });

    const backdrop = container.querySelector('[data-testid="backdrop"]') as HTMLElement;

    simulateDirectBackdropClick(backdrop);
    expect(onClose).toHaveBeenCalledTimes(1);

    // Mouse-only direct backdrop click
    act(() => {
      dispatchMouseEvent(backdrop, 'mousedown');
      dispatchMouseEvent(backdrop, 'click');
    });
    expect(onClose).toHaveBeenCalledTimes(2);

    // Pointer-only direct backdrop click
    act(() => {
      dispatchPointerEvent(backdrop, 'pointerdown');
      dispatchMouseEvent(backdrop, 'click');
    });
    expect(onClose).toHaveBeenCalledTimes(3);
  });

  it('resets state cleanly after drag-out, drag-in, pointercancel, right-click, and close', () => {
    const onClose = vi.fn();
    act(() => {
      root.render(React.createElement(Harness, { onClose }));
    });

    const backdrop = container.querySelector('[data-testid="backdrop"]') as HTMLElement;
    const input = container.querySelector('[data-testid="input"]') as HTMLElement;

    // Press on backdrop, drag INTO modal card, release inside card -> click on common ancestor (backdrop)
    act(() => {
      dispatchPointerEvent(backdrop, 'pointerdown');
      dispatchMouseEvent(backdrop, 'mousedown');
      dispatchPointerEvent(input, 'pointerup');
      dispatchMouseEvent(input, 'mouseup');
      dispatchMouseEvent(backdrop, 'click');
    });
    expect(onClose).not.toHaveBeenCalled();

    // Press on backdrop, then pointercancel -> stray click must NOT close
    act(() => {
      dispatchPointerEvent(backdrop, 'pointerdown');
      dispatchPointerEvent(backdrop, 'pointercancel');
      dispatchMouseEvent(backdrop, 'click');
    });
    expect(onClose).not.toHaveBeenCalled();

    // Secondary button (right-click) on backdrop must NOT close
    act(() => {
      dispatchPointerEvent(backdrop, 'pointerdown', { button: 2 });
      dispatchMouseEvent(backdrop, 'mousedown', { button: 2 });
      dispatchMouseEvent(backdrop, 'click', { button: 2 });
    });
    expect(onClose).not.toHaveBeenCalled();

    // Stray click without prior backdrop press must NOT close
    act(() => {
      dispatchMouseEvent(backdrop, 'click');
    });
    expect(onClose).not.toHaveBeenCalled();

    // Genuine backdrop click still closes afterwards
    simulateDirectBackdropClick(backdrop);
    expect(onClose).toHaveBeenCalledTimes(1);

    // Immediately following stray click must NOT re-trigger onClose
    act(() => {
      dispatchMouseEvent(backdrop, 'click');
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('respects enabled=false', () => {
    const onClose = vi.fn();
    act(() => {
      root.render(React.createElement(Harness, { onClose, enabled: false }));
    });

    const backdrop = container.querySelector('[data-testid="backdrop"]') as HTMLElement;
    simulateDirectBackdropClick(backdrop);
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('Modal backdrop drag-out protection across app modals', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('ConfigModal ignores drag-out from URL input and closes on direct backdrop click when canClose=true', () => {
    const onClose = vi.fn();
    act(() => {
      root.render(
        React.createElement(ConfigModal, {
          initialUrl: 'https://example.com/tvbox.json',
          savedSubs: [],
          multiRepos: null,
          loading: false,
          errorMsg: null,
          canClose: true,
          onSubmitUrl: vi.fn(),
          onDeleteSaved: vi.fn(),
          onClose,
        })
      );
    });

    const backdrop = container.querySelector('[data-testid="config-modal"]') as HTMLElement;
    const input = container.querySelector('[data-testid="config-url-input"]') as HTMLElement;

    simulateDragOutToBackdrop(input, backdrop);
    expect(onClose).not.toHaveBeenCalled();

    simulateDirectBackdropClick(backdrop);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('ConfigModal does not close on backdrop click when canClose=false', () => {
    const onClose = vi.fn();
    act(() => {
      root.render(
        React.createElement(ConfigModal, {
          initialUrl: '',
          savedSubs: [],
          multiRepos: null,
          loading: false,
          errorMsg: null,
          canClose: false,
          onSubmitUrl: vi.fn(),
          onDeleteSaved: vi.fn(),
          onClose,
        })
      );
    });

    const backdrop = container.querySelector('[data-testid="config-modal"]') as HTMLElement;
    simulateDirectBackdropClick(backdrop);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('SourcePickerModal ignores drag-out from search input and closes on direct backdrop click', () => {
    const onClose = vi.fn();
    act(() => {
      root.render(
        React.createElement(SourcePickerModal, {
          sites: [],
          activeSiteKey: '',
          canUseNetdisk: true,
          onSelectSite: vi.fn(),
          onBlockedNetdisk: vi.fn(),
          onOpenConfigModal: vi.fn(),
          onClose,
        })
      );
    });

    const backdrop = container.querySelector('[data-testid="source-picker-modal"]') as HTMLElement;
    const input = container.querySelector('input[type="text"]') as HTMLElement;

    simulateDragOutToBackdrop(input, backdrop);
    expect(onClose).not.toHaveBeenCalled();

    simulateDirectBackdropClick(backdrop);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('AppDownloadGateModal ignores drag-out from modal card and closes on direct backdrop click', () => {
    const onClose = vi.fn();
    act(() => {
      root.render(
        React.createElement(AppDownloadGateModal, {
          webAccess: {
            loaded: true,
            isDesktopClient: false,
            authenticated: false,
            canUseWebNetdisk: false,
            isAdmin: false,
            needsBootstrap: false,
            authConfigured: true,
            user: null,
            appDownloadUrl: 'https://example.com/download',
          },
          onClose,
        })
      );
    });

    const backdrop = container.querySelector(
      '[data-testid="app-download-gate-modal"]'
    ) as HTMLElement;
    const card = container.querySelector('[data-testid="app-download-gate"]') as HTMLElement;

    simulateDragOutToBackdrop(card, backdrop);
    expect(onClose).not.toHaveBeenCalled();

    simulateDirectBackdropClick(backdrop);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('QrLoginModal ignores drag-out from login input and closes on direct backdrop click', () => {
    const onClose = vi.fn();
    act(() => {
      root.render(
        React.createElement(QrLoginModal, {
          initialProvider: 'pan123',
          singleProvider: true,
          onSuccess: vi.fn(),
          onClose,
        })
      );
    });

    const backdrop = container.querySelector('[data-testid="qr-login-modal"]') as HTMLElement;
    const input = container.querySelector('input[type="text"]') as HTMLElement;

    simulateDragOutToBackdrop(input, backdrop);
    expect(onClose).not.toHaveBeenCalled();

    simulateDirectBackdropClick(backdrop);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('TopNavBar BackupDomainsModal ignores drag-out and closes on direct backdrop click', () => {
    act(() => {
      root.render(
        React.createElement(TopNavBar, {
          activeTab: 'vod',
          onSelectTab: vi.fn(),
          currentSite: null,
          totalSites: 0,
          onOpenSourcePicker: vi.fn(),
          onOpenConfigModal: vi.fn(),
        })
      );
    });

    const openBtn = container.querySelector('[data-testid="backup-domains-btn"]') as HTMLElement;
    act(() => {
      dispatchMouseEvent(openBtn, 'click');
    });

    const backdrop = document.body.querySelector(
      '[data-testid="backup-domains-modal"]'
    ) as HTMLElement;
    expect(backdrop).not.toBeNull();
    const dialog = backdrop.querySelector('.tv-domains-dialog') as HTMLElement;

    simulateDragOutToBackdrop(dialog, backdrop);
    expect(document.body.querySelector('[data-testid="backup-domains-modal"]')).not.toBeNull();

    simulateDirectBackdropClick(backdrop);
    expect(document.body.querySelector('[data-testid="backup-domains-modal"]')).toBeNull();
  });
});

describe('Buy Me a Coffee support slot', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  it('defaults to empty URL and sanitizes non-http(s) values', () => {
    expect(BUY_ME_A_COFFEE_URL).toBe('');
    expect(getBuyMeACoffeeUrl()).toBe('');
    expect(getBuyMeACoffeeUrl('   ')).toBe('');
    expect(getBuyMeACoffeeUrl('javascript:alert(1)')).toBe('');
    expect(getBuyMeACoffeeUrl('  https://buymeacoffee.com/example  ')).toBe(
      'https://buymeacoffee.com/example'
    );
  });

  it('hides Coffee links in TopNavBar and BackupDomainsModal when URL is empty', () => {
    act(() => {
      root.render(
        React.createElement(TopNavBar, {
          activeTab: 'vod',
          onSelectTab: vi.fn(),
          currentSite: null,
          totalSites: 0,
          onOpenSourcePicker: vi.fn(),
          onOpenConfigModal: vi.fn(),
        })
      );
    });

    expect(container.querySelector('[data-testid="topbar-coffee-link"]')).toBeNull();

    const openBtn = container.querySelector('[data-testid="backup-domains-btn"]') as HTMLElement;
    act(() => {
      dispatchMouseEvent(openBtn, 'click');
    });

    expect(document.body.querySelector('[data-testid="domains-coffee-link"]')).toBeNull();
  });

  it('renders Coffee links in TopNavBar and BackupDomainsModal when configured with a valid URL', () => {
    const sampleUrl = 'https://buymeacoffee.com/example';
    act(() => {
      root.render(
        React.createElement(TopNavBar, {
          activeTab: 'vod',
          onSelectTab: vi.fn(),
          currentSite: null,
          totalSites: 0,
          onOpenSourcePicker: vi.fn(),
          onOpenConfigModal: vi.fn(),
          supportUrl: sampleUrl,
        })
      );
    });

    const topbarCoffee = container.querySelector(
      '[data-testid="topbar-coffee-link"]'
    ) as HTMLAnchorElement | null;
    expect(topbarCoffee).not.toBeNull();
    expect(topbarCoffee?.getAttribute('href')).toBe(sampleUrl);
    expect(topbarCoffee?.getAttribute('target')).toBe('_blank');
    expect(topbarCoffee?.getAttribute('rel')).toBe('noopener noreferrer');
    expect(topbarCoffee?.getAttribute('aria-label')).toBe('请喝杯咖啡 / Buy Me a Coffee');

    const openBtn = container.querySelector('[data-testid="backup-domains-btn"]') as HTMLElement;
    act(() => {
      dispatchMouseEvent(openBtn, 'click');
    });

    const footerCoffee = document.body.querySelector(
      '[data-testid="domains-coffee-link"]'
    ) as HTMLAnchorElement | null;
    expect(footerCoffee).not.toBeNull();
    expect(footerCoffee?.getAttribute('href')).toBe(sampleUrl);
    expect(footerCoffee?.getAttribute('target')).toBe('_blank');
    expect(footerCoffee?.getAttribute('rel')).toBe('noopener noreferrer');
  });
});
