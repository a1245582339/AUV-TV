/**
 * Sub-millisecond floating-point Phase-Locked Loop (PLL) clock for butter-smooth 60/90/120Hz
 * danmaku rendering across Web HTML5 video, WebCodecs MKV, and Desktop native libmpv.
 *
 * Eliminates:
 * - Periodic hard snap-backs caused by 300ms libmpv IPC polling vs 320ms hard thresholds.
 * - Playback speed drift at 1.25x / 1.5x / 2.0x.
 * - Backwards single-frame jitter on minor audio/video clock resyncs (e.g. fullscreen switch).
 */
export class DanmakuSmoothClock {
  private initialized = false;
  private lastFrameTsMs = 0;
  private lastObservedMediaPosMs = -1;
  public currentPosMs = 0;

  reset(initialPosMs = 0): void {
    this.initialized = false;
    this.lastFrameTsMs = 0;
    this.lastObservedMediaPosMs = -1;
    this.currentPosMs = Math.max(0, initialPosMs);
  }

  step(
    frameTsMs: number,
    mediaPosMs: number,
    isPlaying: boolean,
    playbackRate = 1
  ): number {
    const safeMedia = Math.max(0, Number.isFinite(mediaPosMs) ? mediaPosMs : 0);
    const safeRate = Math.min(4, Math.max(0.25, Number.isFinite(playbackRate) ? playbackRate : 1));

    if (!this.initialized || this.lastFrameTsMs <= 0) {
      this.initialized = true;
      this.lastFrameTsMs = frameTsMs;
      this.lastObservedMediaPosMs = safeMedia;
      this.currentPosMs = safeMedia;
      return this.currentPosMs;
    }

    const dtMs = Math.min(50, Math.max(0, frameTsMs - this.lastFrameTsMs));
    this.lastFrameTsMs = frameTsMs;
    const mediaSampleChanged = Math.abs(safeMedia - this.lastObservedMediaPosMs) > 0.5;
    this.lastObservedMediaPosMs = safeMedia;

    if (!isPlaying) {
      if (Math.abs(safeMedia - this.currentPosMs) > 150) {
        this.currentPosMs = safeMedia;
      }
      return this.currentPosMs;
    }

    const advance = dtMs * safeRate;
    const predicted = this.currentPosMs + advance;
    const drift = safeMedia - predicted;
    const absDrift = Math.abs(drift);

    if (absDrift > 900) {
      this.currentPosMs = safeMedia;
    } else if (!mediaSampleChanged || absDrift <= 35) {
      // Between coarse media-clock polls (e.g. 300ms libmpv IPC), trust pure vsync advance
      // instead of being dragged backwards toward a stale repeated timestamp.
      this.currentPosMs = predicted;
    } else {
      const maxCorrection = Math.max(advance * 0.12, 0.4);
      const correction = Math.min(maxCorrection, Math.max(-maxCorrection, drift * 0.12));
      const candidate = predicted + correction;
      // Forward monotonicity guard: never step backwards on small clock wobble while playing
      this.currentPosMs = Math.max(this.currentPosMs, candidate);
    }

    return this.currentPosMs;
  }
}
