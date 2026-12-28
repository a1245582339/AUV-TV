import { describe, expect, it } from 'vitest';
import { DanmakuSmoothClock } from '../../src/player/danmakuClock';
import {
  classifySlideGesture,
  computeSeekTargetSec,
  computeVerticalFraction,
  isInEdgeExclusionZone,
} from '../../src/player/playerGestureMath';

describe('DanmakuSmoothClock', () => {
  it('stays monotonic with zero snap-back under 300ms libmpv polling staleness', () => {
    const clock = new DanmakuSmoothClock();
    clock.reset(10_000);
    let ts = 1_000;
    let prev = clock.step(ts, 10_000, true, 1);

    // Simulate 10 seconds at 60Hz where native-mpv only refreshes mediaPos every 330ms
    let polledMediaPos = 10_000;
    for (let i = 1; i <= 600; i++) {
      ts += 16.6667;
      if (i % 20 === 0) {
        polledMediaPos = 10_000 + i * 16.6667;
      }
      const now = clock.step(ts, polledMediaPos, true, 1);
      const stepDelta = now - prev;
      expect(stepDelta).toBeGreaterThanOrEqual(0);
      expect(stepDelta).toBeLessThan(25);
      prev = now;
    }
    expect(Math.abs(prev - 20_000)).toBeLessThan(120);
  });

  it('tracks 1.5x and 2.0x playback speeds smoothly without periodic snaps', () => {
    const clock = new DanmakuSmoothClock();
    clock.reset(5_000);
    let ts = 1_000;
    let prev = clock.step(ts, 5_000, true, 2.0);

    for (let i = 1; i <= 120; i++) {
      ts += 16.6667;
      const mediaPos = 5_000 + i * 16.6667 * 2.0;
      const now = clock.step(ts, mediaPos, true, 2.0);
      const stepDelta = now - prev;
      expect(stepDelta).toBeGreaterThan(28);
      expect(stepDelta).toBeLessThan(38);
      prev = now;
    }
    expect(Math.abs(prev - 9_000)).toBeLessThan(20);
  });

  it('never jumps backwards on minor media clock wobble and snaps immediately on real seeks', () => {
    const clock = new DanmakuSmoothClock();
    clock.reset(20_000);
    let ts = 1_000;
    let prev = clock.step(ts, 20_000, true, 1.0);

    ts += 16.6667;
    const afterWobble = clock.step(ts, 19_800, true, 1.0);
    expect(afterWobble).toBeGreaterThanOrEqual(prev);

    // Genuine seek (+25s) snaps immediately
    ts += 16.6667;
    const afterSeek = clock.step(ts, 45_000, true, 1.0);
    expect(afterSeek).toBeCloseTo(45_000, 1);

    // Paused scrub preview snaps cleanly
    ts += 16.6667;
    const afterPausedScrub = clock.step(ts, 60_000, false, 1.0);
    expect(afterPausedScrub).toBeCloseTo(60_000, 1);
  });
});

describe('playerGestureMath', () => {
  it('excludes screen edges so OS back/notification gestures remain untouched', () => {
    expect(isInEdgeExclusionZone(10, 300, 1280, 720, 24)).toBe(true);
    expect(isInEdgeExclusionZone(1270, 300, 1280, 720, 24)).toBe(true);
    expect(isInEdgeExclusionZone(600, 10, 1280, 720, 24)).toBe(true);
    expect(isInEdgeExclusionZone(300, 300, 1280, 720, 24)).toBe(false);
  });

  it('classifies horizontal seek, left vertical brightness, and right vertical volume', () => {
    expect(classifySlideGesture(500, 1000, 40, 6, 14)).toBe('seek');
    expect(classifySlideGesture(200, 1000, 4, -36, 14)).toBe('brightness');
    expect(classifySlideGesture(800, 1000, -5, 36, 14)).toBe('volume');
    expect(classifySlideGesture(500, 1000, 6, 6, 14)).toBe('none');
  });

  it('computes clamped seek targets and vertical brightness/volume fractions', () => {
    const fwd = computeSeekTargetSec(100, 1200, 250, 1000);
    expect(fwd.targetSec).toBeCloseTo(130, 1);
    expect(fwd.deltaSec).toBeCloseTo(30, 1);

    const clampZero = computeSeekTargetSec(10, 1200, -500, 1000);
    expect(clampZero.targetSec).toBe(0);

    const brighter = computeVerticalFraction(0.5, -195, 600, 0.25, 1);
    expect(brighter).toBeCloseTo(1.0, 2);

    const quieter = computeVerticalFraction(0.6, 195, 600, 0, 1);
    expect(quieter).toBeCloseTo(0.1, 2);
  });
});
