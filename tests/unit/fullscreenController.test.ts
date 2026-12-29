import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  enterWebFullscreen,
  exitWebFullscreen,
  shouldUseRotatedLandscape,
  syncDocumentFullscreenClass,
  type FullscreenCapableDocument,
  type FullscreenCapableElement,
  type FullscreenCapableVideo,
} from '../../src/player/fullscreenController';

describe('fullscreenController', () => {
  afterEach(() => {
    document.documentElement.classList.remove('tv-player-fullscreen');
    vi.restoreAllMocks();
  });

  it('requests element fullscreen with navigationUI hide and locks landscape on mobile', async () => {
    const requestFullscreen = vi.fn().mockResolvedValue(undefined);
    const lock = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(globalThis, 'screen', {
      configurable: true,
      value: { orientation: { lock, unlock: vi.fn() } },
    });

    const stageEl = { requestFullscreen } as unknown as FullscreenCapableElement;
    const onEnterPseudo = vi.fn();

    const outcome = await enterWebFullscreen({
      stageEl,
      isMobile: true,
      onEnterPseudo,
    });

    expect(outcome).toBe('native-element');
    expect(requestFullscreen).toHaveBeenCalledWith({ navigationUI: 'hide' });
    expect(lock).toHaveBeenCalledWith('landscape');
    expect(onEnterPseudo).not.toHaveBeenCalled();
  });

  it('falls back to iOS video.webkitEnterFullscreen when div.requestFullscreen is absent (iPhone Safari)', async () => {
    const webkitEnterFullscreen = vi.fn();
    const stageEl = {} as FullscreenCapableElement;
    const videoEl = {
      webkitEnterFullscreen,
      webkitSupportsFullscreen: true,
    } as unknown as FullscreenCapableVideo;
    const onEnterPseudo = vi.fn();

    const outcome = await enterWebFullscreen({
      stageEl,
      videoEl,
      isMobile: true,
      canUseVideoNative: true,
      onEnterPseudo,
    });

    expect(outcome).toBe('native-video');
    expect(webkitEnterFullscreen).toHaveBeenCalledTimes(1);
    expect(onEnterPseudo).not.toHaveBeenCalled();
  });

  it('falls back to pseudoFullscreen when requestFullscreen rejects and video webkit fullscreen is unavailable', async () => {
    const requestFullscreen = vi.fn().mockRejectedValue(new Error('Disallowed by WebView'));
    const lock = vi.fn().mockRejectedValue(new Error('Not supported'));
    Object.defineProperty(globalThis, 'screen', {
      configurable: true,
      value: { orientation: { lock, unlock: vi.fn() } },
    });

    const stageEl = { requestFullscreen } as unknown as FullscreenCapableElement;
    const onEnterPseudo = vi.fn();

    const outcome = await enterWebFullscreen({
      stageEl,
      videoEl: null,
      isMobile: true,
      canUseVideoNative: true,
      onEnterPseudo,
    });

    expect(outcome).toBe('pseudo');
    expect(onEnterPseudo).toHaveBeenCalledTimes(1);
    expect(lock).toHaveBeenCalledWith('landscape');
  });

  it('toggles tv-player-fullscreen document class and exits cleanly with orientation unlock', async () => {
    const exitFullscreen = vi.fn().mockResolvedValue(undefined);
    const unlock = vi.fn();
    Object.defineProperty(globalThis, 'screen', {
      configurable: true,
      value: { orientation: { unlock } },
    });

    syncDocumentFullscreenClass(true);
    expect(document.documentElement.classList.contains('tv-player-fullscreen')).toBe(true);

    const onExitPseudo = vi.fn();
    const fakeDoc = {
      fullscreenElement: document.createElement('div'),
      exitFullscreen,
    } as unknown as FullscreenCapableDocument;

    await exitWebFullscreen({ doc: fakeDoc, onExitPseudo });
    syncDocumentFullscreenClass(false);

    expect(onExitPseudo).toHaveBeenCalledTimes(1);
    expect(exitFullscreen).toHaveBeenCalledTimes(1);
    expect(unlock).toHaveBeenCalledTimes(1);
    expect(document.documentElement.classList.contains('tv-player-fullscreen')).toBe(false);
  });

  it('rotates portrait mobile fullscreen 90deg only when hardware orientation did not flip and not native video fs', () => {
    expect(
      shouldUseRotatedLandscape({
        effectiveFullscreen: true,
        isMobile: true,
        isPortraitViewport: true,
        isNativeVideoFullscreen: false,
      })
    ).toBe(true);

    expect(
      shouldUseRotatedLandscape({
        effectiveFullscreen: true,
        isMobile: true,
        isPortraitViewport: false,
        isNativeVideoFullscreen: false,
      })
    ).toBe(false);

    expect(
      shouldUseRotatedLandscape({
        effectiveFullscreen: true,
        isMobile: true,
        isPortraitViewport: true,
        isNativeVideoFullscreen: true,
      })
    ).toBe(false);

    expect(
      shouldUseRotatedLandscape({
        effectiveFullscreen: true,
        isMobile: false,
        isPortraitViewport: true,
        isNativeVideoFullscreen: false,
      })
    ).toBe(false);
  });
});
