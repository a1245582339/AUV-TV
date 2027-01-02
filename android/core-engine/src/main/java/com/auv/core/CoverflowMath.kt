package com.auv.core

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.sin

/**
 * Resting 3D slot pose for a card in the frameless concave Coverflow poster stage.
 * Shared identically by Android Mobile (3-card phone / 5-card tablet) and Android TV (5-card).
 */
data class CoverflowSlotPose(
    val offset: Int,
    val visible: Boolean,
    val zIndex: Float,
    val translationXDp: Float,
    val translationYDp: Float,
    val scale: Float,
    val rotationYDeg: Float,
    val hingeRollDeg: Float,
    val alpha: Float,
    val dimOverlayAlpha: Float,
    val entryDelayMs: Int,
)

/**
 * Continuously interpolated 3D pose driven by a single float carousel position so all cards can
 * update strictly inside Compose Draw phase (`graphicsLayer`) with zero per-frame recomposition.
 */
data class CoverflowContinuousPose(
    val fractionalOffset: Float,
    val visible: Boolean,
    val zIndex: Float,
    val translationXDp: Float,
    val translationYDp: Float,
    val scale: Float,
    val rotationYDeg: Float,
    val hingeRollDeg: Float,
    val alpha: Float,
    val dimOverlayAlpha: Float,
    val captionAlpha: Float,
)

/**
 * Animated 3D frame produced by combining a card's resting [CoverflowSlotPose] with its
 * elevated, per-card-angled face-up fold-down entrance arc (`progress` in `0f..1f`).
 */
data class CoverflowAnimatedFrame(
    val translationXPx: Float,
    val translationYPx: Float,
    val scale: Float,
    val rotationXDeg: Float,
    val rotationYDeg: Float,
    val rotationZDeg: Float,
    val alpha: Float,
)

object CoverflowMath {
    const val AUTO_ROTATE_INTERVAL_MS: Long = 5_500L
    const val INTERACTION_IDLE_RESUME_MS: Long = 12_000L
    const val ENTRANCE_DURATION_MS: Int = 820
    const val ENTRANCE_INITIAL_PITCH_DEG: Float = 62f

    /**
     * Shortest signed circular distance from [activeIndex] to [index] in a carousel of [total] items.
     */
    fun circularOffset(index: Int, activeIndex: Int, total: Int): Int {
        if (total <= 1) return 0
        val safeActive = ((activeIndex % total) + total) % total
        var diff = index - safeActive
        val half = total / 2
        if (diff > half) diff -= total
        if (diff < -half) diff += total
        return diff
    }

    /**
     * Shortest signed fractional circular distance from continuous [activePosition] to [index]
     * in `[-total / 2f, +total / 2f]`.
     */
    fun circularFractionalOffset(index: Int, activePosition: Float, total: Int): Float {
        if (total <= 1) return 0f
        val totalF = total.toFloat()
        val safeActive = ((activePosition % totalF) + totalF) % totalF
        var diff = index.toFloat() - safeActive
        val half = totalF * 0.5f
        if (diff > half) diff -= totalF
        if (diff < -half) diff += totalF
        return diff
    }

    /**
     * Resolves an unbounded target carousel position closest to [currentPosition] around the ring
     * of [total] slides so wrap-around steps (`last -> 0` or `0 -> last`) glide forward/backward
     * by 1 slot instead of rewinding across the deck.
     */
    fun shortestTargetPosition(currentPosition: Float, targetIndex: Int, total: Int): Float {
        if (total <= 1) return 0f
        val totalF = total.toFloat()
        val safeTarget = ((targetIndex % total) + total) % total
        val wrappedCurrent = ((currentPosition % totalF) + totalF) % totalF
        var delta = safeTarget.toFloat() - wrappedCurrent
        val half = totalF * 0.5f
        if (delta > half) delta -= totalF
        if (delta < -half) delta += totalF
        return currentPosition + delta
    }

    private fun lerpFloat(a: Float, b: Float, t: Float): Float = a + (b - a) * t

    /**
     * Smoothly interpolates [resolveSlotPose] for any fractional offset during a Coverflow transition.
     */
    fun resolveContinuousPose(
        fractionalOffset: Float,
        fiveCardMode: Boolean,
        spreadX1Dp: Float,
        spreadX2Dp: Float,
    ): CoverflowContinuousPose {
        val maxVisible = if (fiveCardMode) 3f else 2f
        val clamped = fractionalOffset.coerceIn(-3f, 3f)
        val lowSlot = kotlin.math.floor(clamped.toDouble()).toInt()
        val highSlot = kotlin.math.ceil(clamped.toDouble()).toInt()
        val t = (clamped - lowSlot.toFloat()).coerceIn(0f, 1f)
        val low = resolveSlotPose(lowSlot, fiveCardMode, spreadX1Dp, spreadX2Dp)
        val high = if (highSlot == lowSlot) low else resolveSlotPose(highSlot, fiveCardMode, spreadX1Dp, spreadX2Dp)
        val alpha = lerpFloat(low.alpha, high.alpha, t)
        val absOff = abs(fractionalOffset)
        val captionAlpha = (1f - (absOff / 0.52f)).coerceIn(0f, 1f)
        return CoverflowContinuousPose(
            fractionalOffset = fractionalOffset,
            visible = absOff < maxVisible && alpha > 0.004f,
            zIndex = (5f - absOff).coerceAtLeast(0.5f),
            translationXDp = lerpFloat(low.translationXDp, high.translationXDp, t),
            translationYDp = lerpFloat(low.translationYDp, high.translationYDp, t),
            scale = lerpFloat(low.scale, high.scale, t),
            rotationYDeg = lerpFloat(low.rotationYDeg, high.rotationYDeg, t),
            hingeRollDeg = lerpFloat(low.hingeRollDeg, high.hingeRollDeg, t),
            alpha = alpha,
            dimOverlayAlpha = lerpFloat(low.dimOverlayAlpha, high.dimOverlayAlpha, t),
            captionAlpha = captionAlpha,
        )
    }

    /**
     * Computes resting 3D slot pose matching the approved Web v1.5.44 Coverflow geometry:
     * - 5-card wide mode (TV / tablet): offsets -2..+2 visible with concave `±14° / ±22°` Y tilt
     *   and per-card elevated hinge axis tilt `±7° / ±13°`.
     * - 3-card compact phone mode: offsets -1..+1 visible with `±16°` Y tilt and `±8°` hinge tilt.
     */
    fun resolveSlotPose(
        offset: Int,
        fiveCardMode: Boolean,
        spreadX1Dp: Float,
        spreadX2Dp: Float,
    ): CoverflowSlotPose {
        return when (offset) {
            0 -> CoverflowSlotPose(
                offset = 0,
                visible = true,
                zIndex = 5f,
                translationXDp = 0f,
                translationYDp = 0f,
                scale = 1f,
                rotationYDeg = 0f,
                hingeRollDeg = 0f,
                alpha = 1f,
                dimOverlayAlpha = 0f,
                entryDelayMs = 30,
            )
            -1 -> CoverflowSlotPose(
                offset = -1,
                visible = true,
                zIndex = 4f,
                translationXDp = -spreadX1Dp,
                translationYDp = 11f,
                scale = if (fiveCardMode) 0.84f else 0.81f,
                rotationYDeg = if (fiveCardMode) 14f else 16f,
                hingeRollDeg = if (fiveCardMode) 7f else 8f,
                alpha = 0.92f,
                dimOverlayAlpha = 0.24f,
                entryDelayMs = 110,
            )
            1 -> CoverflowSlotPose(
                offset = 1,
                visible = true,
                zIndex = 4f,
                translationXDp = spreadX1Dp,
                translationYDp = 11f,
                scale = if (fiveCardMode) 0.84f else 0.81f,
                rotationYDeg = if (fiveCardMode) -14f else -16f,
                hingeRollDeg = if (fiveCardMode) -7f else -8f,
                alpha = 0.92f,
                dimOverlayAlpha = 0.24f,
                entryDelayMs = 145,
            )
            -2 -> CoverflowSlotPose(
                offset = -2,
                visible = fiveCardMode,
                zIndex = 3f,
                translationXDp = -spreadX2Dp,
                translationYDp = 24f,
                scale = 0.69f,
                rotationYDeg = 22f,
                hingeRollDeg = 13f,
                alpha = if (fiveCardMode) 0.58f else 0f,
                dimOverlayAlpha = 0.46f,
                entryDelayMs = 220,
            )
            2 -> CoverflowSlotPose(
                offset = 2,
                visible = fiveCardMode,
                zIndex = 3f,
                translationXDp = spreadX2Dp,
                translationYDp = 24f,
                scale = 0.69f,
                rotationYDeg = -22f,
                hingeRollDeg = -13f,
                alpha = if (fiveCardMode) 0.58f else 0f,
                dimOverlayAlpha = 0.46f,
                entryDelayMs = 260,
            )
            else -> {
                val sign = if (offset < 0) -1f else 1f
                CoverflowSlotPose(
                    offset = offset,
                    visible = false,
                    zIndex = 1f,
                    translationXDp = sign * (spreadX2Dp + 72f),
                    translationYDp = 32f,
                    scale = 0.54f,
                    rotationYDeg = -sign * 26f,
                    hingeRollDeg = -sign * 16f,
                    alpha = 0f,
                    dimOverlayAlpha = 0.6f,
                    entryDelayMs = 0,
                )
            }
        }
    }

    /**
     * Evaluates the smooth elevated-axis 3D pendulum fold-down transform for a single card.
     *
     * At `easedProgress = 0f`, the card sits high above the stage tilted face-up (`+62°` around an
     * elevated pivot `~1.65 × cardHeight` above center, i.e., `~1.15 × cardHeight` above the card's
     * top edge) with each card's hinge axis uniquely angled by its slot's [CoverflowSlotPose.rotationYDeg]
     * and [CoverflowSlotPose.hingeRollDeg].
     *
     * At `easedProgress = 1f`, all entrance terms collapse identically to `0f` so there is zero
     * jump, bounce, or jitter on settle.
     */
    fun evaluateEntranceFrame(
        baseTxPx: Float,
        baseTyPx: Float,
        baseScale: Float,
        baseRotationYDeg: Float,
        baseHingeRollDeg: Float,
        baseAlpha: Float,
        cardHeightPx: Float,
        easedProgress: Float,
    ): CoverflowAnimatedFrame {
        val p = easedProgress.coerceIn(0f, 1f)
        val rem = 1f - p
        if (rem <= 0.0001f) {
            return CoverflowAnimatedFrame(
                translationXPx = baseTxPx,
                translationYPx = baseTyPx,
                scale = baseScale,
                rotationXDeg = 0f,
                rotationYDeg = baseRotationYDeg,
                rotationZDeg = 0f,
                alpha = baseAlpha,
            )
        }
        val pitchDeg = ENTRANCE_INITIAL_PITCH_DEG * rem
        val rollDeg = baseHingeRollDeg * rem
        val pitchRad = (pitchDeg * PI / 180.0).toFloat()
        val rollRad = (rollDeg * PI / 180.0).toFloat()
        // High overhead pivot (~1.15x card height above the card's top edge)
        val pivotPx = cardHeightPx * 1.65f * baseScale

        // Rigid-body arc around elevated angled hinge (0, -pivotPx)
        val swingY = -pivotPx * (1f - cos(pitchRad))
        val swingX = -pivotPx * sin(rollRad)
        // Subtle depth compensation keeps bottom edge crisp without fisheye blowup
        val depthScale = baseScale * (1f - 0.10f * rem)
        val fadeIn = (p / 0.22f).coerceIn(0f, 1f)

        return CoverflowAnimatedFrame(
            translationXPx = baseTxPx + swingX,
            translationYPx = baseTyPx + swingY,
            scale = depthScale,
            rotationXDeg = pitchDeg,
            rotationYDeg = baseRotationYDeg,
            rotationZDeg = rollDeg,
            alpha = baseAlpha * fadeIn,
        )
    }

    /**
     * Strips redundant leading `豆瓣 X.X ·` prefix when the score is already rendered alongside.
     */
    fun cleanCaptionRemark(rawRemarks: String?, score: String?): String {
        val raw = rawRemarks?.trim().orEmpty()
        if (raw.isBlank()) return ""
        if (score.isNullOrBlank()) return raw
        val escaped = Regex.escape(score)
        return raw.replace(Regex("^豆瓣\\s*$escaped\\s*[·•|\\\\/\\s]*"), "").trim()
    }

    /**
     * Returns true when a card is close enough to center to display in the active deck.
     */
    fun isRenderableOffset(offset: Int, fiveCardMode: Boolean): Boolean =
        abs(offset) <= if (fiveCardMode) 3 else 2
}
