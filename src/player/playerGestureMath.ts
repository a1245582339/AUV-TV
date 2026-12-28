export type PlayerSlideGestureMode = 'none' | 'seek' | 'brightness' | 'volume';

export interface SeekGestureResult {
  targetSec: number;
  deltaSec: number;
}

export function isInEdgeExclusionZone(
  x: number,
  y: number,
  width: number,
  height: number,
  edgeMarginPx = 24
): boolean {
  if (width <= 0 || height <= 0) return true;
  const safeX = Math.min(edgeMarginPx, width * 0.14);
  const safeY = Math.min(edgeMarginPx, height * 0.14);
  return x < safeX || x > width - safeX || y < safeY || y > height - safeY;
}

export function classifySlideGesture(
  startX: number,
  stageWidth: number,
  totalDx: number,
  totalDy: number,
  touchSlopPx = 14
): PlayerSlideGestureMode {
  const absX = Math.abs(totalDx);
  const absY = Math.abs(totalDy);
  const threshold = Math.max(10, touchSlopPx);
  if (absX < threshold && absY < threshold) return 'none';

  if (absX > absY * 1.15) {
    return 'seek';
  }
  if (absY > absX * 1.15) {
    return startX < stageWidth * 0.5 ? 'brightness' : 'volume';
  }
  return 'none';
}

export function computeSeekTargetSec(
  startSec: number,
  durationSec: number,
  totalDxPx: number,
  stageWidthPx: number
): SeekGestureResult {
  const safeStart = Math.max(0, Number.isFinite(startSec) ? startSec : 0);
  if (!Number.isFinite(durationSec) || durationSec <= 0 || stageWidthPx <= 0) {
    return { targetSec: safeStart, deltaSec: 0 };
  }
  const spanSec = Math.max(30, Math.min(durationSec, 120));
  const rawDelta = (totalDxPx / stageWidthPx) * spanSec;
  const targetSec = Math.min(durationSec, Math.max(0, safeStart + rawDelta));
  return { targetSec, deltaSec: targetSec - safeStart };
}

export function computeVerticalFraction(
  startFraction: number,
  totalDyPx: number,
  stageHeightPx: number,
  minVal = 0,
  maxVal = 1
): number {
  if (stageHeightPx <= 0) {
    return Math.min(maxVal, Math.max(minVal, startFraction));
  }
  const effectiveSpan = Math.max(120, stageHeightPx * 0.65);
  const delta = -totalDyPx / effectiveSpan;
  return Math.min(maxVal, Math.max(minVal, startFraction + delta));
}
