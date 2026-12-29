import React, { useEffect, useRef } from 'react';
import type { DanmakuComment } from '../engine/danmaku';
import { DanmakuSmoothClock } from './danmakuClock';

interface DanmakuCanvasProps {
  enabled: boolean;
  comments: DanmakuComment[];
  isPlaying: boolean;
  getCurrentTimeMs: () => number;
  resetKey: string;
  playbackRate?: number;
}

interface ActiveBullet {
  comment: DanmakuComment;
  lane: number;
  startTimeMs: number;
  durationMs: number;
  textWidthPx: number;
  xPx: number;
}

interface CachedSprite {
  canvas: HTMLCanvasElement;
  logicalW: number;
  logicalH: number;
  pad: number;
  textWidth: number;
}

const SCROLL_DURATION_MS = 8200;
const FIXED_DURATION_MS = 4000;
const TOP_AREA_RATIO = 0.5;
const MAX_SPRITE_CACHE = 120;

function lowerBound(comments: DanmakuComment[], targetMs: number): number {
  let lo = 0;
  let hi = comments.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (comments[mid].timeMs < targetMs) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

export const DanmakuCanvas: React.FC<DanmakuCanvasProps> = ({
  enabled,
  comments,
  isPlaying,
  getCurrentTimeMs,
  resetKey,
  playbackRate = 1,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const commentsRef = useRef<DanmakuComment[]>(comments);
  const isPlayingRef = useRef<boolean>(isPlaying);
  const getTimeRef = useRef(getCurrentTimeMs);
  const playbackRateRef = useRef<number>(playbackRate);

  commentsRef.current = comments;
  isPlayingRef.current = isPlaying;
  getTimeRef.current = getCurrentTimeMs;
  playbackRateRef.current = playbackRate;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    if (!enabled) {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      return;
    }

    let rafId = 0;
    let activeScroll: ActiveBullet[] = [];
    let activeTop: ActiveBullet[] = [];
    let activeBottom: ActiveBullet[] = [];
    let lastTimelineMs = -1;
    let nextCursorIdx = 0;
    let lastCommentsRef: DanmakuComment[] | null = null;
    let lastCommentsLen = 0;
    let lastFontSize = 0;
    let lastDpr = 0;
    const clock = new DanmakuSmoothClock();
    clock.reset(Math.max(0, getTimeRef.current()));

    const widthCache = new Map<string, number>();
    const spriteCache = new Map<string, CachedSprite>();

    // Cache canvas dimensions outside the rAF loop via ResizeObserver so we never trigger
    // synchronous layout thrashing (`getBoundingClientRect()`) 60-120 times per second.
    let cachedW = 1;
    let cachedH = 1;
    let cachedDpr = Math.min(window.devicePixelRatio || 1, 2);

    const updateDimensions = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      // Prefer clientWidth/clientHeight so 90deg CSS rotated mobile landscape fullscreen keeps
      // true pre-transform canvas coordinates instead of swapped axis-aligned bounding dims.
      const w = Math.max(1, Math.round(canvas.clientWidth || rect.width));
      const h = Math.max(1, Math.round(canvas.clientHeight || rect.height));
      cachedW = w;
      cachedH = h;
      cachedDpr = dpr;
      const targetPixelW = Math.round(w * dpr);
      const targetPixelH = Math.round(h * dpr);
      if (canvas.width !== targetPixelW || canvas.height !== targetPixelH) {
        canvas.width = targetPixelW;
        canvas.height = targetPixelH;
      }
    };
    updateDimensions();

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver === 'function') {
      resizeObserver = new ResizeObserver(() => updateDimensions());
      resizeObserver.observe(canvas);
    }
    const onWindowResize = () => updateDimensions();
    window.addEventListener('resize', onWindowResize);
    window.addEventListener('orientationchange', onWindowResize);
    document.addEventListener('fullscreenchange', onWindowResize);
    document.addEventListener('webkitfullscreenchange', onWindowResize);

    const findFreeScrollLane = (
      spawnMs: number,
      newWidth: number,
      canvasW: number,
      laneCount: number
    ): number | null => {
      const gapPx = Math.max(68, canvasW * 0.075);
      const newSpeed = (canvasW + newWidth) / SCROLL_DURATION_MS;
      for (let lane = 0; lane < laneCount; lane++) {
        let blocked = false;
        for (const ex of activeScroll) {
          if (ex.lane !== lane) continue;
          const elapsed = spawnMs - ex.startTimeMs;
          if (elapsed < 0 || elapsed >= ex.durationMs) continue;
          const exSpeed = (canvasW + ex.textWidthPx) / ex.durationMs;
          const exRight = canvasW - elapsed * exSpeed + ex.textWidthPx;
          if (exRight > canvasW - gapPx) {
            blocked = true;
            break;
          }
          const exRemaining = ex.durationMs - elapsed;
          const newToLeftEdge = canvasW / newSpeed;
          if (newToLeftEdge < exRemaining) {
            blocked = true;
            break;
          }
        }
        if (!blocked) return lane;
      }
      return null;
    };

    const measureText = (text: string): number => {
      const cached = widthCache.get(text);
      if (cached !== undefined) return cached;
      if (widthCache.size > 600) widthCache.clear();
      const measured = Math.max(24, ctx.measureText(text).width);
      widthCache.set(text, measured);
      return measured;
    };

    const getOrBakeSprite = (
      text: string,
      color: string,
      fontSpec: string,
      fontSize: number,
      lineWidth: number,
      dpr: number
    ): CachedSprite | null => {
      const key = `${color}|${text}`;
      const hit = spriteCache.get(key);
      if (hit) {
        // Refresh LRU order
        spriteCache.delete(key);
        spriteCache.set(key, hit);
        return hit;
      }
      const textWidth = measureText(text);
      const pad = Math.ceil(lineWidth) + 2;
      const logicalW = Math.ceil(textWidth) + pad * 2;
      const logicalH = Math.ceil(fontSize * 1.35) + pad * 2;
      const off = document.createElement('canvas');
      off.width = Math.max(1, Math.round(logicalW * dpr));
      off.height = Math.max(1, Math.round(logicalH * dpr));
      const octx = off.getContext('2d');
      if (!octx) return null;

      octx.setTransform(dpr, 0, 0, dpr, 0, 0);
      octx.font = fontSpec;
      octx.textBaseline = 'top';
      octx.lineJoin = 'round';
      octx.lineWidth = lineWidth;
      octx.strokeStyle = 'rgba(0, 0, 0, 0.70)';
      octx.strokeText(text, pad, pad);
      octx.fillStyle = color;
      octx.fillText(text, pad, pad);

      if (spriteCache.size >= MAX_SPRITE_CACHE) {
        const oldestKey = spriteCache.keys().next().value;
        if (oldestKey !== undefined) spriteCache.delete(oldestKey);
      }
      const entry: CachedSprite = { canvas: off, logicalW, logicalH, pad, textWidth };
      spriteCache.set(key, entry);
      return entry;
    };

    const spawnUpTo = (nowMs: number, list: DanmakuComment[], canvasW: number, laneCount: number) => {
      let spawned = 0;
      while (nextCursorIdx < list.length) {
        const c = list[nextCursorIdx];
        if (c.timeMs > nowMs) break;
        nextCursorIdx += 1;
        if (nowMs - c.timeMs > SCROLL_DURATION_MS - 600) continue;
        if (spawned >= 16) continue;

        const w = measureText(c.text);
        if (c.mode === 5) {
          const maxTop = Math.min(2, laneCount);
          let lane: number | null = null;
          for (let l = 0; l < maxTop; l++) {
            if (!activeTop.some((b) => b.lane === l)) {
              lane = l;
              break;
            }
          }
          if (lane !== null) {
            activeTop.push({
              comment: c,
              lane,
              startTimeMs: c.timeMs,
              durationMs: FIXED_DURATION_MS,
              textWidthPx: w,
              xPx: 0,
            });
            spawned += 1;
          }
        } else if (c.mode === 4) {
          if (activeBottom.length === 0) {
            activeBottom.push({
              comment: c,
              lane: laneCount - 1,
              startTimeMs: c.timeMs,
              durationMs: FIXED_DURATION_MS,
              textWidthPx: w,
              xPx: 0,
            });
            spawned += 1;
          }
        } else {
          const lane = findFreeScrollLane(c.timeMs, w, canvasW, laneCount);
          if (lane !== null) {
            activeScroll.push({
              comment: c,
              lane,
              startTimeMs: c.timeMs,
              durationMs: SCROLL_DURATION_MS,
              textWidthPx: w,
              xPx: 0,
            });
            spawned += 1;
          }
        }
      }
    };

    const drawBullet = (
      b: ActiveBullet,
      y: number,
      fontSpec: string,
      fontSize: number,
      lineWidth: number,
      dpr: number
    ) => {
      const sprite = getOrBakeSprite(b.comment.text, b.comment.color, fontSpec, fontSize, lineWidth, dpr);
      if (sprite) {
        ctx.drawImage(
          sprite.canvas,
          b.xPx - sprite.pad,
          y - sprite.pad,
          sprite.logicalW,
          sprite.logicalH
        );
      } else {
        ctx.strokeText(b.comment.text, b.xPx, y);
        ctx.fillStyle = b.comment.color;
        ctx.fillText(b.comment.text, b.xPx, y);
      }
    };

    const renderFrame = (ts: number) => {
      rafId = window.requestAnimationFrame(renderFrame);
      const w = cachedW;
      const h = cachedH;
      const dpr = cachedDpr;

      const actualPos = Math.max(0, getTimeRef.current());
      const smoothPosMs = clock.step(ts, actualPos, isPlayingRef.current, playbackRateRef.current);

      const fontSize = w < 640 ? 14 : w > 1440 ? 20 : 18;
      const laneHeight = fontSize * 1.56;
      const topPadding = w < 640 ? 12 : 20;
      const laneCount = Math.max(3, Math.min(6, Math.floor((h * TOP_AREA_RATIO) / laneHeight)));
      const lineWidth = Math.max(2.0, fontSize * 0.13);
      const fontSpec = `600 ${fontSize}px -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif`;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.font = fontSpec;
      ctx.textBaseline = 'top';
      ctx.lineJoin = 'round';
      ctx.lineWidth = lineWidth;
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.70)';

      // When fontSize or DPR changes (e.g. entering/exiting fullscreen), keep active bullets gliding
      // smoothly instead of clearing them — just invalidate caches and re-measure widths cleanly.
      if (fontSize !== lastFontSize || dpr !== lastDpr) {
        widthCache.clear();
        spriteCache.clear();
        for (const b of activeScroll) {
          b.textWidthPx = measureText(b.comment.text);
          if (b.lane >= laneCount) b.lane = laneCount - 1;
        }
        for (const b of activeTop) {
          b.textWidthPx = measureText(b.comment.text);
          if (b.lane >= laneCount) b.lane = Math.max(0, laneCount - 1);
        }
        for (const b of activeBottom) {
          b.textWidthPx = measureText(b.comment.text);
          b.lane = laneCount - 1;
        }
        lastFontSize = fontSize;
        lastDpr = dpr;
      }

      const clearHeight = Math.min(h, Math.ceil(topPadding + laneCount * laneHeight + fontSize * 1.8));
      ctx.clearRect(0, 0, w, clearHeight);

      const list = commentsRef.current;
      if (list.length === 0) return;

      const firstLoad = lastCommentsLen === 0 && list.length > 0;
      const updated = list !== lastCommentsRef || list.length !== lastCommentsLen;
      const isSeek =
        lastTimelineMs < 0 ||
        smoothPosMs < lastTimelineMs - 300 ||
        smoothPosMs > lastTimelineMs + 1800;

      if (isSeek || firstLoad) {
        activeScroll = [];
        activeTop = [];
        activeBottom = [];
        const seedStart = Math.max(0, smoothPosMs - 2600);
        nextCursorIdx = lowerBound(list, seedStart);
        spawnUpTo(smoothPosMs, list, w, laneCount);
      } else {
        if (updated) {
          nextCursorIdx = lowerBound(list, Math.max(0, lastTimelineMs + 1));
        }
        spawnUpTo(smoothPosMs, list, w, laneCount);
      }

      lastCommentsRef = list;
      lastCommentsLen = list.length;
      lastTimelineMs = smoothPosMs;

      ctx.globalAlpha = 0.84;

      activeScroll = activeScroll.filter((b) => {
        const elapsed = smoothPosMs - b.startTimeMs;
        if (elapsed < 0 || elapsed >= b.durationMs) return false;
        const frac = elapsed / b.durationMs;
        b.xPx = w - frac * (w + b.textWidthPx);
        const y = topPadding + b.lane * laneHeight;
        drawBullet(b, y, fontSpec, fontSize, lineWidth, dpr);
        return true;
      });

      activeTop = activeTop.filter((b) => {
        const elapsed = smoothPosMs - b.startTimeMs;
        if (elapsed < 0 || elapsed >= b.durationMs) return false;
        b.xPx = (w - b.textWidthPx) * 0.5;
        const y = topPadding + b.lane * laneHeight;
        drawBullet(b, y, fontSpec, fontSize, lineWidth, dpr);
        return true;
      });

      activeBottom = activeBottom.filter((b) => {
        const elapsed = smoothPosMs - b.startTimeMs;
        if (elapsed < 0 || elapsed >= b.durationMs) return false;
        b.xPx = (w - b.textWidthPx) * 0.5;
        const y = topPadding + b.lane * laneHeight;
        drawBullet(b, y, fontSpec, fontSize, lineWidth, dpr);
        return true;
      });

      ctx.globalAlpha = 1;
    };

    rafId = window.requestAnimationFrame(renderFrame);
    return () => {
      window.cancelAnimationFrame(rafId);
      resizeObserver?.disconnect();
      window.removeEventListener('resize', onWindowResize);
      window.removeEventListener('orientationchange', onWindowResize);
      document.removeEventListener('fullscreenchange', onWindowResize);
      document.removeEventListener('webkitfullscreenchange', onWindowResize);
      spriteCache.clear();
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    };
  }, [enabled, resetKey]);

  if (!enabled) return null;

  return (
    <canvas
      ref={canvasRef}
      className="tv-danmaku-canvas"
      data-testid="tv-danmaku-canvas"
      aria-hidden="true"
    />
  );
};
