import { isTauriRuntime } from '../transport/proxyClient';

export interface MobileDetectOverride {
  isTauri?: boolean;
  userAgent?: string;
  innerWidth?: number;
  maxTouchPoints?: number;
  hasCoarsePointer?: boolean;
}

/**
 * Distinguishes mobile touch playback vs desktop PC playback using UA + viewport size.
 * Windows & macOS desktop clients (Tauri or desktop browsers) are ALWAYS treated as PC.
 */
export function isMobilePlaybackDevice(override?: MobileDetectOverride): boolean {
  const isTauri = override?.isTauri ?? isTauriRuntime();
  if (isTauri) {
    return false;
  }

  const ua =
    override?.userAgent ??
    (typeof navigator !== 'undefined' ? navigator.userAgent : '');
  const width =
    override?.innerWidth ??
    (typeof window !== 'undefined' ? window.innerWidth : 1280);
  const touchPoints =
    override?.maxTouchPoints ??
    (typeof navigator !== 'undefined' ? navigator.maxTouchPoints || 0 : 0);
  const coarse =
    override?.hasCoarsePointer ??
    (typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(pointer: coarse)').matches
      : false);

  // Mobile / tablet UA (iPhone, iPad, Android, HarmonyOS Mobile, etc.)
  if (/Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile|HarmonyOS/i.test(ua)) {
    return true;
  }

  // iPadOS Safari reports Macintosh UA along with multi-touch screen
  if (/Macintosh/i.test(ua) && touchPoints > 1 && width <= 1366) {
    return true;
  }

  // Windows & macOS desktop browsers are always PC even when window is narrow
  if (/Windows NT|Macintosh|Mac OS X/i.test(ua)) {
    return false;
  }

  // Fallback for other browsers (e.g. Android "Desktop site" reporting Linux)
  return width <= 768 && (coarse || touchPoints > 0);
}
