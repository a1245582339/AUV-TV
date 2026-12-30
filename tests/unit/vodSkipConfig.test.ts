// @vitest-environment jsdom
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  getVodSkipConfig,
  resolveIntroStartSec,
  resolveVodSkipKey,
  saveVodSkipConfig,
  shouldTriggerOutroSkip,
} from '../../src/storage/localStore';
import { DualCorePlayer } from '../../src/player/DualCorePlayer';
import type { VodDetail } from '../../src/types/tvbox';

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('../../src/engine/spiderRouter', () => ({
  matchRelayEpisodeIndex: vi.fn((_eps: unknown[], idx: number) => idx),
  resolveEpisodePlayback: vi.fn(() => new Promise(() => {})),
}));

vi.mock('../../src/player/nativeMpvBridge', () => ({
  addNativeMpvSubContent: vi.fn(async () => {}),
  checkNativeMpvAvailability: vi.fn(async () => ({ available: false })),
  formatMpvTrackLabel: vi.fn(() => ''),
  getDesktopWindowFullscreen: vi.fn(async () => false),
  getNativeMpvState: vi.fn(async () => null),
  openNativeMpv: vi.fn(async () => {}),
  openNativeMpvPlaylist: vi.fn(async () => {}),
  seekNativeMpv: vi.fn(async () => {}),
  selectNativeMpvAudioTrack: vi.fn(async () => {}),
  selectNativeMpvSubTrack: vi.fn(async () => {}),
  setDesktopWindowFullscreen: vi.fn(async () => false),
  setNativeMpvAspectMode: vi.fn(async () => {}),
  setNativeMpvHdrPassthrough: vi.fn(async () => {}),
  setNativeMpvMuted: vi.fn(async () => {}),
  setNativeMpvSpeed: vi.fn(async () => {}),
  setNativeMpvVolume: vi.fn(async () => {}),
  stopNativeMpv: vi.fn(async () => {}),
  toggleNativeMpvPause: vi.fn(async () => {}),
}));

function makeDetail(siteKey: string, vodId: string, vodName: string): VodDetail {
  return {
    siteKey,
    siteName: '测试源',
    vod_id: vodId,
    vod_name: vodName,
    vod_pic: '',
    playLines: [
      {
        siteKey,
        siteName: '测试源',
        name: '线路1',
        episodes: [
          { name: '第01集', url: `https://example.com/${vodId}/ep1.m3u8` },
          { name: '第02集', url: `https://example.com/${vodId}/ep2.m3u8` },
        ],
      },
    ],
  };
}

describe('Per-resource intro/outro skip configuration and player controls', () => {
  let host: HTMLDivElement | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    localStorage.clear();
    host = document.createElement('div');
    document.body.appendChild(host);
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    if (host) {
      host.remove();
      host = null;
    }
    vi.restoreAllMocks();
  });

  it('isolates skip intro/outro per resource, preserves seasons, and shares across quality/source variants of the same show', () => {
    saveVodSkipConfig('siteA', '101', '庆余年 第二季 [4K HDR]', { introSec: 90, outroSec: 120 });

    // Same show under another site/quality tag inherits the per-resource skip config
    expect(getVodSkipConfig('siteB', '999', '庆余年 第二季 (2024)').introSec).toBe(90);
    expect(getVodSkipConfig('siteB', '999', '庆余年 第二季 (2024)').outroSec).toBe(120);

    // Different season or different show remains cleanly isolated
    expect(getVodSkipConfig('siteA', '100', '庆余年 第一季')).toEqual({
      introSec: 0,
      outroSec: 0,
      updatedAt: 0,
    });
    expect(getVodSkipConfig('siteA', '202', '洛基 第一季')).toEqual({
      introSec: 0,
      outroSec: 0,
      updatedAt: 0,
    });

    // Clamping and zero-pruning
    const clamped = saveVodSkipConfig('siteA', '202', '洛基 第一季', { introSec: 9999, outroSec: -5 });
    expect(clamped.introSec).toBe(600);
    expect(clamped.outroSec).toBe(0);

    saveVodSkipConfig('siteA', '202', '洛基 第一季', { introSec: 0, outroSec: 0 });
    expect(getVodSkipConfig('siteA', '202', '洛基 第一季').introSec).toBe(0);
    expect(resolveVodSkipKey('siteX', 'id42', '')).toBe('vod::siteX::id42');
  });

  it('computes safe intro start position and outro skip triggers', () => {
    expect(resolveIntroStartSec(0, 90, 2700)).toBe(90);
    expect(resolveIntroStartSec(340, 90, 2700)).toBe(340);
    expect(resolveIntroStartSec(0, 90, 80)).toBe(0);

    expect(
      shouldTriggerOutroSkip({
        outroSec: 120,
        introSec: 90,
        currentSec: 2585,
        durationSec: 2700,
        hasNextEpisode: true,
      })
    ).toBe(true);
    // Does not trigger when no next episode or still early in playback
    expect(
      shouldTriggerOutroSkip({
        outroSec: 120,
        introSec: 90,
        currentSec: 2585,
        durationSec: 2700,
        hasNextEpisode: false,
      })
    ).toBe(false);
    expect(
      shouldTriggerOutroSkip({
        outroSec: 120,
        introSec: 90,
        currentSec: 40,
        durationSec: 2700,
        hasNextEpisode: true,
      })
    ).toBe(false);
  });

  it('controls skip intro and outro per resource inside DualCorePlayer more drawer without leaking to another show', () => {
    const showA = makeDetail('siteA', 'a1', '庆余年 第二季');
    const showB = makeDetail('siteA', 'b1', '三体');

    root = createRoot(host!);
    act(() => {
      root!.render(
        React.createElement(DualCorePlayer, {
          detail: showA,
          initialLineIndex: 0,
          initialEpisodeIndex: 0,
          subscription: null,
          onClose: vi.fn(),
        })
      );
    });

    const moreBtn = host!.querySelector('[data-testid="player-more-btn"]') as HTMLButtonElement;
    expect(moreBtn).not.toBeNull();
    act(() => {
      moreBtn.click();
    });

    const intro90 = host!.querySelector('[data-testid="player-skip-intro-90"]') as HTMLButtonElement;
    const outro120 = host!.querySelector('[data-testid="player-skip-outro-120"]') as HTMLButtonElement;
    expect(intro90).not.toBeNull();
    expect(outro120).not.toBeNull();

    act(() => {
      intro90.click();
      outro120.click();
    });

    expect(intro90.className).toContain('is-active');
    expect(outro120.className).toContain('is-active');
    expect(getVodSkipConfig('siteA', 'a1', '庆余年 第二季').introSec).toBe(90);
    expect(getVodSkipConfig('siteA', 'a1', '庆余年 第二季').outroSec).toBe(120);
    expect(getVodSkipConfig('siteA', 'b1', '三体').introSec).toBe(0);
    expect(getVodSkipConfig('siteA', 'b1', '三体').outroSec).toBe(0);

    // Switching player to showB loads showB's independent default (0 / 0)
    act(() => {
      root!.render(
        React.createElement(DualCorePlayer, {
          detail: showB,
          initialLineIndex: 0,
          initialEpisodeIndex: 0,
          subscription: null,
          onClose: vi.fn(),
        })
      );
    });

    const showBIntro0 = host!.querySelector('[data-testid="player-skip-intro-0"]') as HTMLButtonElement;
    const showBOutro0 = host!.querySelector('[data-testid="player-skip-outro-0"]') as HTMLButtonElement;
    expect(showBIntro0.className).toContain('is-active');
    expect(showBOutro0.className).toContain('is-active');
  });
});
