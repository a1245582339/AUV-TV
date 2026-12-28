import React, { useEffect, useRef } from 'react';
import type { DanmakuComment } from '../engine/danmaku';

interface DanmakuCanvasProps {
  enabled: boolean;
  comments: DanmakuComment[];
  isPlaying: boolean;
  getCurrentTimeMs: () => number;
  resetKey: string;
}

interface ActiveBullet {
  comment: DanmakuComment;
  lane: number;
  startTimeMs: number;
  durationMs: number;
  textWidthPx: number;
  xPx: number;
}

const SCROLL_DURATION_MS = 8200;
const FIXED_DURATION_MS = 4000;
const TOP_AREA_RATIO = 0.50;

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
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const commentsRef = useRef<DanmakuComment[]>(comments);
  const isPlayingRef = useRef<boolean>(isPlaying);
  const getTimeRef = useRef(getCurrentTimeMs);

  commentsRef.current = comments;
  isPlayingRef.current = isPlaying;
  getTimeRef.current = getCurrentTimeMs;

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
    let smoothPosMs = Math.max(0, getTimeRef.current());
    let lastFrameTs = 0;
    const widthCache = new Map<string, number>();

    const syncCanvasSize = (): { w: number; h: number; dpr: number } => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.max(1, Math.round(rect.width));
      const h = Math.max(1, Math.round(rect.height));
      if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
        widthCache.clear();
      }
      return { w, h, dpr };
    };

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
            activeTop.push({ comment: c, lane, startTimeMs: c.timeMs, durationMs: FIXED_DURATION_MS, textWidthPx: w, xPx: 0 });
            spawned += 1;
          }
        } else if (c.mode === 4) {
          if (activeBottom.length === 0) {
            activeBottom.push({ comment: c, lane: laneCount - 1, startTimeMs: c.timeMs, durationMs: FIXED_DURATION_MS, textWidthPx: w, xPx: 0 });
            spawned += 1;
          }
        } else {
          const lane = findFreeScrollLane(c.timeMs, w, canvasW, laneCount);
          if (lane !== null) {
            activeScroll.push({ comment: c, lane, startTimeMs: c.timeMs, durationMs: SCROLL_DURATION_MS, textWidthPx: w, xPx: 0 });
            spawned += 1;
          }
        }
      }
    };

    const renderFrame = (ts: number) => {
      rafId = window.requestAnimationFrame(renderFrame);
      const { w, h, dpr } = syncCanvasSize();
      const actualPos = Math.max(0, getTimeRef.current());
      if (lastFrameTs > 0 && isPlayingRef.current) {
        const dt = Math.min(100, Math.max(0, ts - lastFrameTs));
        smoothPosMs += dt;
        if (Math.abs(smoothPosMs - actualPos) > 320) {
          smoothPosMs = actualPos;
        }
      } else {
        smoothPosMs = actualPos;
      }
      lastFrameTs = ts;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);

      const list = commentsRef.current;
      if (list.length === 0) return;

      const fontSize = w < 640 ? 14 : w > 1440 ? 20 : 18;
      const laneHeight = fontSize * 1.56;
      const topPadding = w < 640 ? 12 : 20;
      const laneCount = Math.max(3, Math.min(6, Math.floor((h * TOP_AREA_RATIO) / laneHeight)));

      ctx.font = `600 ${fontSize}px -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif`;
      ctx.textBaseline = 'top';
      ctx.lineJoin = 'round';
      ctx.lineWidth = Math.max(2.0, fontSize * 0.13);
      ctx.strokeStyle = 'rgba(0, 0, 0, 0.68)';

      const firstLoad = lastCommentsLen === 0 && list.length > 0;
      const updated = list !== lastCommentsRef || list.length !== lastCommentsLen;
      const isSeek =
        lastTimelineMs < 0 ||
        smoothPosMs < lastTimelineMs - 250 ||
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

      ctx.globalAlpha = 0.80;

      activeScroll = activeScroll.filter((b) => {
        const elapsed = smoothPosMs - b.startTimeMs;
        if (elapsed < 0 || elapsed >= b.durationMs) return false;
        const frac = elapsed / b.durationMs;
        b.xPx = w - frac * (w + b.textWidthPx);
        const y = topPadding + b.lane * laneHeight;
        ctx.strokeText(b.comment.text, b.xPx, y);
        ctx.fillStyle = b.comment.color;
        ctx.fillText(b.comment.text, b.xPx, y);
        return true;
      });

      activeTop = activeTop.filter((b) => {
        const elapsed = smoothPosMs - b.startTimeMs;
        if (elapsed < 0 || elapsed >= b.durationMs) return false;
        b.xPx = (w - b.textWidthPx) * 0.5;
        const y = topPadding + b.lane * laneHeight;
        ctx.strokeText(b.comment.text, b.xPx, y);
        ctx.fillStyle = b.comment.color;
        ctx.fillText(b.comment.text, b.xPx, y);
        return true;
      });

      activeBottom = activeBottom.filter((b) => {
        const elapsed = smoothPosMs - b.startTimeMs;
        if (elapsed < 0 || elapsed >= b.durationMs) return false;
        b.xPx = (w - b.textWidthPx) * 0.5;
        const y = topPadding + b.lane * laneHeight;
        ctx.strokeText(b.comment.text, b.xPx, y);
        ctx.fillStyle = b.comment.color;
        ctx.fillText(b.comment.text, b.xPx, y);
        return true;
      });

      ctx.globalAlpha = 1;
    };

    rafId = window.requestAnimationFrame(renderFrame);
    return () => {
      window.cancelAnimationFrame(rafId);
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
