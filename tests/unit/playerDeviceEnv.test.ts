import { describe, expect, it } from 'vitest';
import { isMobilePlaybackDevice } from '../../src/utils/deviceEnv';
import { buildUrlForRoute, parseLocationToRoute } from '../../src/router/appRouter';
import {
  getActiveLiveUrl,
  getSavedLiveUrls,
  removeSavedLiveUrl,
  setActiveLiveUrl,
  upsertSavedLiveUrl,
} from '../../src/storage/localStore';

describe('isMobilePlaybackDevice (UA + viewport + Win/Mac PC override)', () => {
  it('always treats Tauri desktop client as PC regardless of narrow viewport or touch', () => {
    expect(
      isMobilePlaybackDevice({
        isTauri: true,
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) Mobile/15E148',
        innerWidth: 390,
        maxTouchPoints: 5,
        hasCoarsePointer: true,
      })
    ).toBe(false);
  });

  it('always treats Windows and macOS desktop browsers as PC even on narrow windows', () => {
    expect(
      isMobilePlaybackDevice({
        isTauri: false,
        userAgent:
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        innerWidth: 420,
        maxTouchPoints: 0,
        hasCoarsePointer: false,
      })
    ).toBe(false);

    expect(
      isMobilePlaybackDevice({
        isTauri: false,
        userAgent:
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
        innerWidth: 390,
        maxTouchPoints: 0,
        hasCoarsePointer: false,
      })
    ).toBe(false);
  });

  it('detects iPhone, Android, HarmonyOS, and iPadOS as mobile playback devices', () => {
    expect(
      isMobilePlaybackDevice({
        isTauri: false,
        userAgent:
          'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
        innerWidth: 390,
        maxTouchPoints: 5,
        hasCoarsePointer: true,
      })
    ).toBe(true);

    expect(
      isMobilePlaybackDevice({
        isTauri: false,
        userAgent:
          'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
        innerWidth: 412,
        maxTouchPoints: 5,
        hasCoarsePointer: true,
      })
    ).toBe(true);

    expect(
      isMobilePlaybackDevice({
        isTauri: false,
        userAgent:
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15',
        innerWidth: 820,
        maxTouchPoints: 5,
        hasCoarsePointer: true,
      })
    ).toBe(true);
  });
});

describe('hidden /admin backdoor route and independent live source persistence', () => {
  it('parses and builds hidden /admin route cleanly', () => {
    const parsed = parseLocationToRoute('/admin', '');
    expect(parsed.view).toBe('admin');
    expect(parsed.tab).toBe('settings');
    expect(buildUrlForRoute({ view: 'admin' })).toBe('/admin');
  });

  it('persists active live URL separately from VOD subscription', () => {
    const store = new Map<string, string>();
    const prevLS = globalThis.localStorage;
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, String(v)),
        removeItem: (k: string) => store.delete(k),
        clear: () => store.clear(),
      },
    });

    try {
      expect(getActiveLiveUrl()).toBe('');
      setActiveLiveUrl('https://example.com/live/channels.m3u');
      expect(getActiveLiveUrl()).toBe('https://example.com/live/channels.m3u');

      const saved = upsertSavedLiveUrl('https://example.com/live/channels.m3u', '自建直播');
      expect(saved).toHaveLength(1);
      expect(saved[0].name).toBe('自建直播');
      expect(getSavedLiveUrls()[0].url).toBe('https://example.com/live/channels.m3u');

      const afterRemove = removeSavedLiveUrl('https://example.com/live/channels.m3u');
      expect(afterRemove).toHaveLength(0);
      expect(getActiveLiveUrl()).toBe('');
    } finally {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        value: prevLS,
      });
    }
  });
});
