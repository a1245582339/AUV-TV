package com.auv.core

import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.graphics.Color
import android.os.Build
import android.view.SurfaceView
import android.view.Window
import android.view.WindowManager
import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.ui.PlayerView

/**
 * Coordinates Android Window + SurfaceView HDR state so HDR10 / HLG / Dolby Vision videos keep
 * full hardware HDR rendering across portrait <-> landscape fullscreen transitions (notably on
 * Android 14/15 & OEM skins like ColorOS / HyperOS / OriginOS).
 *
 * Key platform invariants:
 * 1. Keep Window colorMode at [ActivityInfo.COLOR_MODE_DEFAULT]: per AOSP docs, Window
 *    COLOR_MODE_HDR does NOT affect SurfaceView/SurfaceControl — instead it promotes the Compose
 *    UI Window into a competing RGBA_16F HDR layer stacked above the video SurfaceView, causing
 *    HWC HDR plane exhaustion / fallback on Qualcomm & ColorOS devices.
 * 2. Drive HDR headroom strictly on the [SurfaceView] itself on API 35+: explicitly request full
 *    HDR headroom (~1000/203 ≈ 4.93x or display max) when HDR is active, and 1.0f (strict SDR)
 *    when the user toggles HDR OFF.
 * 3. Restrict Media3's Compose SurfaceSyncGroup workaround strictly to API 34 (b/334901521).
 * 4. Rebuild [PlayerView]/[SurfaceView] once after orientation settles on HDR videos so Android
 *    allocates a fresh orientation-native SurfaceControl and MediaCodec re-applies BT.2020 PQ/HLG
 *    dataspace & static/dynamic HDR metadata cleanly.
 */
object PlayerHdrWindowPolicy {
    /** Standard 1000-nit PQ / 203-nit SDR white reference ratio (~4.926x); SF clamps to panel max. */
    const val DEFAULT_HDR_HEADROOM_RATIO: Float = 1000f / 203f

    /** Strictly SDR headroom on API 35+ SurfaceView (zero HDR peak brightness boost). */
    const val SDR_LOCKED_HEADROOM_RATIO: Float = 1.0f

    /**
     * Always keep the Activity UI Window in [ActivityInfo.COLOR_MODE_DEFAULT] for SurfaceView
     * video playback so the 10-bit hardware video plane owns the HWC HDR layer exclusively.
     */
    @Suppress("UNUSED_PARAMETER")
    fun resolveDesiredColorMode(isHdrVideo: Boolean): Int {
        return ActivityInfo.COLOR_MODE_DEFAULT
    }

    fun resolveDesiredCutoutMode(sdkInt: Int): Int {
        return when {
            sdkInt >= Build.VERSION_CODES.R -> WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
            sdkInt >= Build.VERSION_CODES.P -> WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            else -> 0
        }
    }

    /**
     * Media3's `SurfaceSyncGroupCompatV34` targets an API 34-only Compose SurfaceView sync bug
     * (b/334901521). Enabling it on API 35+ adds redundant root SurfaceControl transactions.
     */
    fun shouldEnableComposeSurfaceSyncWorkaround(sdkInt: Int): Boolean {
        return sdkInt == 34
    }

    /**
     * Resolves the API 35+ `SurfaceView.setDesiredHdrHeadroom` value:
     * - Non-HDR source: `0f` (untouched system default).
     * - HDR source with user HDR toggle OFF: `1.0f` (strict SDR luminance cap).
     * - HDR source with user HDR toggle ON: at least [DEFAULT_HDR_HEADROOM_RATIO] (or higher if
     *   display reports a larger HDR/SDR ratio); SurfaceFlinger clamps to panel hardware capability.
     */
    fun resolveSurfaceHdrHeadroom(
        isHdrVideo: Boolean,
        hdrEnabled: Boolean,
        displayHdrSdrRatio: Float = 0f,
    ): Float {
        if (!isHdrVideo) return 0f
        if (!hdrEnabled) return SDR_LOCKED_HEADROOM_RATIO
        val validDisplayRatio = if (displayHdrSdrRatio.isFinite() && displayHdrSdrRatio > 1.0f) {
            displayHdrSdrRatio
        } else {
            0f
        }
        return maxOf(validDisplayRatio, DEFAULT_HDR_HEADROOM_RATIO).coerceIn(1.0f, 10_000f)
    }

    /**
     * True when an active HDR video's SurfaceView was created in a different screen orientation
     * than the currently settled orientation, requiring a clean SurfaceView rebuild + MediaCodec
     * surface re-handshake so OEM SurfaceFlinger/HWC allocates a native landscape/portrait HDR plane.
     */
    fun shouldRebuildSurfaceAfterOrientationChange(
        isHdrVideo: Boolean,
        surfaceCreatedOrientation: Int,
        settledOrientation: Int,
    ): Boolean {
        if (!isHdrVideo) return false
        if (settledOrientation == Configuration.ORIENTATION_UNDEFINED) return false
        return surfaceCreatedOrientation != settledOrientation
    }

    /**
     * True when the MediaCodec video decoder should be configured with
     * `MediaFormat.KEY_COLOR_TRANSFER_REQUEST = COLOR_TRANSFER_SDR_VIDEO` (API 31+) to perform
     * hardware BT.2020 -> BT.709 SDR tone-mapping when the user disables HDR.
     */
    fun shouldRequestDecoderSdrToneMapping(
        hdrEnabled: Boolean,
        sdkInt: Int,
        isHdrSource: Boolean,
    ): Boolean {
        return !hdrEnabled && sdkInt >= Build.VERSION_CODES.S && isHdrSource
    }

    @OptIn(UnstableApi::class)
    fun configureComposePlayerView(playerView: PlayerView) {
        playerView.setShutterBackgroundColor(Color.TRANSPARENT)
        playerView.setBackgroundColor(Color.TRANSPARENT)
        if (shouldEnableComposeSurfaceSyncWorkaround(Build.VERSION.SDK_INT)) {
            playerView.setEnableComposeSurfaceSyncWorkaround(true)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM) {
            (playerView.videoSurfaceView as? SurfaceView)?.setDesiredHdrHeadroom(0f)
        }
    }

    fun applyWindowHdrPolicy(
        window: Window,
        surfaceView: SurfaceView?,
        isHdrVideo: Boolean,
        hdrEnabled: Boolean = true,
    ) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            val desiredCutout = resolveDesiredCutoutMode(Build.VERSION.SDK_INT)
            val lp = window.attributes
            if (lp.layoutInDisplayCutoutMode != desiredCutout) {
                lp.layoutInDisplayCutoutMode = desiredCutout
                window.attributes = lp
            }
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            val desiredColorMode = resolveDesiredColorMode(isHdrVideo)
            if (window.colorMode != desiredColorMode) {
                window.colorMode = desiredColorMode
            }
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM) {
            window.desiredHdrHeadroom = 0f
            val displayRatio = runCatching {
                val d = window.context.display
                if (d.isHdrSdrRatioAvailable) d.hdrSdrRatio else 0f
            }.getOrDefault(0f)
            val surfaceHeadroom = resolveSurfaceHdrHeadroom(
                isHdrVideo = isHdrVideo,
                hdrEnabled = hdrEnabled,
                displayHdrSdrRatio = displayRatio,
            )
            surfaceView?.setDesiredHdrHeadroom(surfaceHeadroom)
        }
    }

    fun restoreDefaultWindowPolicy(window: Window) {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            if (window.colorMode != ActivityInfo.COLOR_MODE_DEFAULT) {
                window.colorMode = ActivityInfo.COLOR_MODE_DEFAULT
            }
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM) {
            window.desiredHdrHeadroom = 0f
        }
    }
}
