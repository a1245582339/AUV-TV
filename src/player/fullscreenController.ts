export interface FullscreenCapableElement extends HTMLElement {
  webkitRequestFullscreen?: () => Promise<void> | void;
  mozRequestFullScreen?: () => Promise<void> | void;
  msRequestFullscreen?: () => Promise<void> | void;
}

export interface FullscreenCapableVideo extends HTMLVideoElement {
  webkitEnterFullscreen?: () => void;
  webkitExitFullscreen?: () => void;
  webkitDisplayingFullscreen?: boolean;
  webkitSupportsFullscreen?: boolean;
}

export interface FullscreenCapableDocument extends Document {
  webkitFullscreenElement?: Element | null;
  mozFullScreenElement?: Element | null;
  msFullscreenElement?: Element | null;
  webkitExitFullscreen?: () => Promise<void> | void;
  mozCancelFullScreen?: () => Promise<void> | void;
  msExitFullscreen?: () => Promise<void> | void;
}

type LockableOrientation = {
  lock?: (orientation: string) => Promise<void>;
  unlock?: () => void;
};

const DOC_FULLSCREEN_CLASS = 'tv-player-fullscreen';

export function isVideoNativeFullscreen(videoEl?: FullscreenCapableVideo | null): boolean {
  return Boolean(videoEl?.webkitDisplayingFullscreen);
}

export function isDocumentFullscreen(doc: FullscreenCapableDocument = document): boolean {
  return Boolean(
    doc.fullscreenElement ||
      doc.webkitFullscreenElement ||
      doc.mozFullScreenElement ||
      doc.msFullscreenElement
  );
}

export function isNativeFullscreenActive(
  doc: FullscreenCapableDocument = document,
  videoEl?: FullscreenCapableVideo | null
): boolean {
  return isDocumentFullscreen(doc) || isVideoNativeFullscreen(videoEl);
}

export function canUseVideoWebkitFullscreen(videoEl?: FullscreenCapableVideo | null): boolean {
  if (!videoEl || typeof videoEl.webkitEnterFullscreen !== 'function') {
    return false;
  }
  if (videoEl.webkitSupportsFullscreen === false) {
    return false;
  }
  return true;
}

export function isPortraitViewportNow(win: Pick<Window, 'innerWidth' | 'innerHeight'> = window): boolean {
  return win.innerHeight > win.innerWidth;
}

export function shouldUseRotatedLandscape(opts: {
  effectiveFullscreen: boolean;
  isMobile: boolean;
  isPortraitViewport: boolean;
  isNativeVideoFullscreen: boolean;
}): boolean {
  return (
    opts.effectiveFullscreen &&
    opts.isMobile &&
    opts.isPortraitViewport &&
    !opts.isNativeVideoFullscreen
  );
}

export function tryLockLandscapeOrientation(
  isMobile: boolean,
  scr: Pick<Screen, 'orientation'> | undefined = typeof screen !== 'undefined' ? screen : undefined
): void {
  if (!isMobile) return;
  try {
    const ori = scr?.orientation as LockableOrientation | undefined;
    if (typeof ori?.lock === 'function') {
      void Promise.resolve(ori.lock('landscape')).catch(() => {});
    }
  } catch {
    // Orientation lock is unsupported or blocked on this browser/OS.
  }
}

export function tryUnlockOrientation(
  scr: Pick<Screen, 'orientation'> | undefined = typeof screen !== 'undefined' ? screen : undefined
): void {
  try {
    const ori = scr?.orientation as LockableOrientation | undefined;
    ori?.unlock?.();
  } catch {
    // Ignore unlock failures on browsers without orientation lock support.
  }
}

export function syncDocumentFullscreenClass(
  active: boolean,
  doc: Document | undefined = typeof document !== 'undefined' ? document : undefined
): void {
  if (!doc?.documentElement) return;
  doc.documentElement.classList.toggle(DOC_FULLSCREEN_CLASS, active);
}

export type EnterFullscreenOutcome = 'native-element' | 'native-video' | 'pseudo';

export async function enterWebFullscreen(opts: {
  stageEl: FullscreenCapableElement | null;
  videoEl?: FullscreenCapableVideo | null;
  isMobile: boolean;
  canUseVideoNative?: boolean;
  doc?: FullscreenCapableDocument;
  onEnterPseudo: () => void;
}): Promise<EnterFullscreenOutcome> {
  const {
    stageEl,
    videoEl = null,
    isMobile,
    canUseVideoNative = true,
    doc = document as FullscreenCapableDocument,
    onEnterPseudo,
  } = opts;

  const fallbackAfterElementFailure = (): EnterFullscreenOutcome => {
    if (canUseVideoNative && canUseVideoWebkitFullscreen(videoEl)) {
      try {
        videoEl!.webkitEnterFullscreen!();
        return 'native-video';
      } catch {
        // Fall through to full-viewport CSS fullscreen.
      }
    }
    onEnterPseudo();
    tryLockLandscapeOrientation(isMobile);
    return 'pseudo';
  };

  if (stageEl && typeof stageEl.requestFullscreen === 'function') {
    try {
      try {
        await stageEl.requestFullscreen({ navigationUI: 'hide' } as FullscreenOptions);
      } catch (err) {
        if (err instanceof TypeError) {
          await stageEl.requestFullscreen();
        } else {
          throw err;
        }
      }
      tryLockLandscapeOrientation(isMobile);
      return 'native-element';
    } catch {
      return fallbackAfterElementFailure();
    }
  }

  if (stageEl && typeof stageEl.webkitRequestFullscreen === 'function') {
    try {
      const maybePromise = stageEl.webkitRequestFullscreen();
      if (maybePromise && typeof (maybePromise as Promise<void>).then === 'function') {
        await maybePromise;
      }
      if (isDocumentFullscreen(doc)) {
        tryLockLandscapeOrientation(isMobile);
        return 'native-element';
      }
      // Some Safari/WebKit versions update fullscreenElement asynchronously on the next tick.
      // Only treat it as accepted when not on iPhone-class mobile without element fullscreen.
      if (!canUseVideoNative || !canUseVideoWebkitFullscreen(videoEl)) {
        tryLockLandscapeOrientation(isMobile);
        return 'native-element';
      }
    } catch {
      // Fall through to iOS native video fullscreen / pseudo fullscreen.
    }
  }

  return fallbackAfterElementFailure();
}

export async function exitWebFullscreen(opts: {
  videoEl?: FullscreenCapableVideo | null;
  doc?: FullscreenCapableDocument;
  onExitPseudo: () => void;
}): Promise<void> {
  const {
    videoEl = null,
    doc = document as FullscreenCapableDocument,
    onExitPseudo,
  } = opts;

  onExitPseudo();

  try {
    if (doc.fullscreenElement && typeof doc.exitFullscreen === 'function') {
      await doc.exitFullscreen();
    } else if (doc.webkitFullscreenElement && typeof doc.webkitExitFullscreen === 'function') {
      await Promise.resolve(doc.webkitExitFullscreen());
    } else if (doc.mozFullScreenElement && typeof doc.mozCancelFullScreen === 'function') {
      await Promise.resolve(doc.mozCancelFullScreen());
    } else if (doc.msFullscreenElement && typeof doc.msExitFullscreen === 'function') {
      await Promise.resolve(doc.msExitFullscreen());
    } else if (
      videoEl?.webkitDisplayingFullscreen &&
      typeof videoEl.webkitExitFullscreen === 'function'
    ) {
      videoEl.webkitExitFullscreen();
    }
  } catch {
    // Ignore errors if the browser already exited fullscreen.
  }

  tryUnlockOrientation();
}
