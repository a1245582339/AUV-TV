package com.auv.core

import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

enum class PlayerSlideGestureMode {
    NONE,
    SEEK,
    BRIGHTNESS,
    VOLUME,
}

data class SeekGestureResult(
    val targetMs: Long,
    val deltaMs: Long,
)

/**
 * Pure gesture math for horizontal seek scrubbing, left-side brightness swipe,
 * and right-side volume swipe on touch players.
 */
object PlayerGestureMath {
    fun isInEdgeExclusionZone(
        x: Float,
        y: Float,
        width: Float,
        height: Float,
        edgeMarginPx: Float,
    ): Boolean {
        if (width <= 0f || height <= 0f) return true
        val safeMarginX = min(edgeMarginPx, width * 0.14f)
        val safeMarginY = min(edgeMarginPx, height * 0.14f)
        return x < safeMarginX || x > (width - safeMarginX) || y < safeMarginY || y > (height - safeMarginY)
    }

    fun classifySlideGesture(
        startX: Float,
        stageWidth: Float,
        totalDx: Float,
        totalDy: Float,
        touchSlopPx: Float,
    ): PlayerSlideGestureMode {
        val absX = abs(totalDx)
        val absY = abs(totalDy)
        val threshold = max(12f, touchSlopPx)
        if (absX < threshold && absY < threshold) return PlayerSlideGestureMode.NONE

        return if (absX > absY * 1.15f) {
            PlayerSlideGestureMode.SEEK
        } else if (absY > absX * 1.15f) {
            if (startX < stageWidth * 0.5f) {
                PlayerSlideGestureMode.BRIGHTNESS
            } else {
                PlayerSlideGestureMode.VOLUME
            }
        } else {
            PlayerSlideGestureMode.NONE
        }
    }

    /**
     * Full horizontal swipe across the player spans up to 120 seconds (or full duration for short clips),
     * so small swipes naturally adjust by ±5s..±30s.
     */
    fun computeSeekTarget(
        startPositionMs: Long,
        durationMs: Long,
        totalDxPx: Float,
        stageWidthPx: Float,
    ): SeekGestureResult {
        val safeStart = startPositionMs.coerceAtLeast(0L)
        if (durationMs <= 0L || stageWidthPx <= 0f) {
            return SeekGestureResult(safeStart, 0L)
        }
        val spanMs = min(durationMs.toDouble(), 120_000.0).coerceAtLeast(30_000.0)
        val rawDelta = ((totalDxPx / stageWidthPx).toDouble() * spanMs).toLong()
        val target = (safeStart + rawDelta).coerceIn(0L, durationMs)
        return SeekGestureResult(targetMs = target, deltaMs = target - safeStart)
    }

    /**
     * Dragging UP (`totalDyPx < 0`) increases the value; dragging DOWN decreases it.
     * ~65% of player height spans the full 0..1 range so it feels comfortable in both portrait and landscape.
     */
    fun computeVerticalFraction(
        startFraction: Float,
        totalDyPx: Float,
        stageHeightPx: Float,
        minVal: Float = 0f,
        maxVal: Float = 1f,
    ): Float {
        if (stageHeightPx <= 0f) return startFraction.coerceIn(minVal, maxVal)
        val effectiveSpan = max(120f, stageHeightPx * 0.65f)
        val delta = -totalDyPx / effectiveSpan
        return (startFraction + delta).coerceIn(minVal, maxVal)
    }

    fun fractionToVolumeIndex(fraction: Float, maxVolumeIndex: Int): Int {
        if (maxVolumeIndex <= 0) return 0
        return (fraction.coerceIn(0f, 1f) * maxVolumeIndex).roundToInt().coerceIn(0, maxVolumeIndex)
    }
}
