package com.auv.core

import android.app.Activity
import android.content.Context
import android.content.pm.ActivityInfo
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.os.Build
import android.view.Gravity
import android.view.LayoutInflater
import android.view.SurfaceView
import android.view.View
import android.view.Window
import android.view.WindowManager
import android.widget.PopupWindow
import androidx.annotation.OptIn
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.media3.common.util.UnstableApi
import androidx.media3.ui.PlayerView

/**
 * Coordinates Android Window + SurfaceView HDR state so HDR10 / HLG / Dolby Vision videos
 * render smoothly with zero decoder downgrade, accurate HDR detection, and clean HDR ON/OFF
 * toggling across Android 13–15+ (including ColorOS / OxygenOS / RealmeOS).
 *
 * Key platform invariants:
 * 1. Keep Window colorMode at [ActivityInfo.COLOR_MODE_DEFAULT]: per AOSP docs, SurfaceView
 *    negotiates 10-bit PQ/HLG/Dolby Vision dataspace independently without promoting Compose UI
 *    into a competing RGBA_16F layer.
 * 2. When HDR is ON, leave API 35+ `SurfaceView.setDesiredHdrHeadroom` at `0f` (system automatic
 *    maximum HDR headroom) so we never artificially cap or conflict with the display HAL.
 * 3. When HDR is OFF:
 *    - NEVER inject `MediaFormat.KEY_COLOR_TRANSFER_REQUEST` on MediaCodec (which forces slow
 *      C2/CPU software fallback and washed-out grey output on Qualcomm/ColorOS devices).
 *    - On API 35+: clamp `SurfaceView` + `Window` headroom to `1.0f` (`SDR_LOCKED_HEADROOM_RATIO`)
 *      so SurfaceFlinger's native `libtonemap` renders crisp SDR at full hardware decoding speed
 *      for HDR10, HLG, and Dolby Vision alike.
 *    - On API 33–34: for HDR10/HLG (non-Dolby-Vision), render via `TextureView` so Android's
 *      `libhwui` + `libtonemap` SkSL GPU shader tone-maps smoothly to SDR without decoder stutter.
 * 4. On OPPO / OnePlus / Realme (ColorOS / OxygenOS / RealmeOS), full-screen landscape HDR on a
 *    lone SurfaceView can drop to SDR once system bars hide unless a second non-culled window
 *    remains in the SurfaceFlinger stack (same mechanism as Portrait status bar or Volume popup).
 *    A 1x1 px, 1% opacity, non-focusable, non-touchable corner PopupWindow preserves hardware HDR
 *    luminance cleanly with zero visual or touch impact.
 */
object PlayerHdrWindowPolicy {
    /** Strictly SDR headroom on API 35+ SurfaceView/Window (zero HDR peak brightness boost). */
    const val SDR_LOCKED_HEADROOM_RATIO: Float = 1.0f

    /** Automatic system-managed HDR headroom (`0f` = full panel HDR capability per AOSP). */
    const val AUTO_HDR_HEADROOM_RATIO: Float = 0f

    @Suppress("UNUSED_PARAMETER")
    fun resolveDesiredColorMode(isHdrVideo: Boolean): Int {
        return ActivityInfo.COLOR_MODE_DEFAULT
    }

    fun resolveDesiredCutoutMode(sdkInt: Int): Int {
        return if (sdkInt >= Build.VERSION_CODES.P) {
            WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
        } else {
            0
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
     * Resolves API 35+ `SurfaceView.setDesiredHdrHeadroom`:
     * - HDR source with user HDR toggle OFF -> `1.0f` (strict SDR via SurfaceFlinger `libtonemap`).
     * - HDR source with user HDR toggle ON, or non-HDR source -> `0f` (automatic system default).
     */
    fun resolveSurfaceHdrHeadroom(
        isHdrVideo: Boolean,
        hdrEnabled: Boolean,
    ): Float {
        return if (isHdrVideo && !hdrEnabled) {
            SDR_LOCKED_HEADROOM_RATIO
        } else {
            AUTO_HDR_HEADROOM_RATIO
        }
    }

    fun resolveWindowHdrHeadroom(
        isHdrVideo: Boolean,
        hdrEnabled: Boolean,
    ): Float {
        return if (isHdrVideo && !hdrEnabled) {
            SDR_LOCKED_HEADROOM_RATIO
        } else {
            AUTO_HDR_HEADROOM_RATIO
        }
    }

    /**
     * True only when the device and active stream support lag-free, properly tone-mapped HDR->SDR
     * toggling (never relying on broken/laggy MediaCodec `KEY_COLOR_TRANSFER_REQUEST`):
     * - API 35+: all HDR formats (HDR10, HDR10+, HLG, Dolby Vision) via native headroom `1.0f`.
     * - API 33–34: HDR10 / HLG via `TextureView` (`libhwui` + `libtonemap` SkSL); Dolby Vision is
     *   excluded on API < 35 because `TextureView` can mis-render ICtCp on some chipsets.
     * - API < 33: false (neither `setDesiredHdrHeadroom` nor `libhwui` `libtonemap` exists).
     */
    fun canToggleHdrSmoothly(
        sdkInt: Int,
        isHdrVideo: Boolean,
        isDolbyVision: Boolean,
        displaySupportsHdr: Boolean,
    ): Boolean {
        if (!isHdrVideo || !displaySupportsHdr) return false
        return when {
            sdkInt >= Build.VERSION_CODES.VANILLA_ICE_CREAM -> true
            sdkInt >= Build.VERSION_CODES.TIRAMISU -> !isDolbyVision
            else -> false
        }
    }

    /**
     * True when HDR OFF should render through `TextureView` (`libhwui` + `libtonemap` GPU shader)
     * rather than `SurfaceView` headroom clamping (only needed on Android 13–14).
     */
    fun shouldUseTextureViewForSdrOverride(
        sdkInt: Int,
        isHdrVideo: Boolean,
        hdrEnabled: Boolean,
        isDolbyVision: Boolean,
    ): Boolean {
        return sdkInt in Build.VERSION_CODES.TIRAMISU..Build.VERSION_CODES.UPSIDE_DOWN_CAKE &&
            isHdrVideo &&
            !hdrEnabled &&
            !isDolbyVision
    }

    /**
     * OPPO / OnePlus / Realme devices running ColorOS / OxygenOS / RealmeOS have a known HWC
     * fullscreen bypass quirk where an isolated fullscreen landscape HDR SurfaceView drops back to
     * SDR once system bars disappear, yet stays full HDR when a second non-culled window exists.
     */
    fun requiresOplusFullscreenHdrAnchor(
        manufacturer: String = Build.MANUFACTURER,
        brand: String = Build.BRAND,
    ): Boolean {
        val m = manufacturer.trim().lowercase()
        val b = brand.trim().lowercase()
        return m in OPLUS_VENDORS || b in OPLUS_VENDORS
    }

    private val OPLUS_VENDORS = setOf("oppo", "oneplus", "realme")

    @Suppress("DEPRECATION")
    fun isDisplayHdrCapable(window: Window?): Boolean {
        if (window == null || Build.VERSION.SDK_INT < Build.VERSION_CODES.N) return false
        return runCatching {
            val display = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                window.context.display
            } else {
                window.windowManager.defaultDisplay
            }
            val caps = display?.hdrCapabilities
            val supported = caps?.supportedHdrTypes
            if (supported != null && supported.isNotEmpty()) {
                true
            } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) {
                display?.isHdrSdrRatioAvailable == true
            } else {
                false
            }
        }.getOrDefault(false)
    }

    @OptIn(UnstableApi::class)
    fun createPlayerView(
        context: Context,
        useTextureViewForSdr: Boolean,
    ): PlayerView {
        val pv = if (useTextureViewForSdr) {
            LayoutInflater.from(context).inflate(R.layout.auv_player_view_texture, null) as PlayerView
        } else {
            PlayerView(context)
        }
        configureComposePlayerView(pv)
        return pv
    }

    @OptIn(UnstableApi::class)
    fun configureComposePlayerView(playerView: PlayerView) {
        playerView.setShutterBackgroundColor(Color.TRANSPARENT)
        playerView.setBackgroundColor(Color.TRANSPARENT)
        if (shouldEnableComposeSurfaceSyncWorkaround(Build.VERSION.SDK_INT)) {
            playerView.setEnableComposeSurfaceSyncWorkaround(true)
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM) {
            (playerView.videoSurfaceView as? SurfaceView)?.setDesiredHdrHeadroom(AUTO_HDR_HEADROOM_RATIO)
        }
    }

    @Suppress("DEPRECATION")
    fun applyFullscreenSystemUi(window: Window, fullscreen: Boolean) {
        val controller = WindowCompat.getInsetsController(window, window.decorView)
        controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        if (fullscreen) {
            window.addFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN)
            controller.hide(WindowInsetsCompat.Type.systemBars())
        } else {
            window.clearFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN)
            controller.show(WindowInsetsCompat.Type.systemBars())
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
            window.desiredHdrHeadroom = resolveWindowHdrHeadroom(
                isHdrVideo = isHdrVideo,
                hdrEnabled = hdrEnabled,
            )
            surfaceView?.setDesiredHdrHeadroom(
                resolveSurfaceHdrHeadroom(
                    isHdrVideo = isHdrVideo,
                    hdrEnabled = hdrEnabled,
                ),
            )
        }
    }

    /**
     * Attaches a 1x1 px, 1% opacity, non-focusable, non-touchable corner sub-window while an HDR
     * video is in fullscreen landscape on OPPO/OnePlus/Realme devices so SurfaceFlinger keeps
     * multi-window HDR luminance active instead of falling into ColorOS's single-layer HWC dim bug.
     */
    fun attachOplusFullscreenHdrAnchor(activity: Activity?): PopupWindow? {
        if (activity == null || activity.isFinishing || activity.isDestroyed) return null
        if (!requiresOplusFullscreenHdrAnchor()) return null
        val anchorView = activity.window?.decorView ?: return null
        if (!anchorView.isAttachedToWindow) return null
        return runCatching {
            val pixelView = View(activity).apply {
                // Non-zero alpha (2/255 ≈ 0.78% black) prevents SurfaceFlinger from culling the
                // sub-window layer while remaining completely invisible in the top-left corner.
                setBackgroundColor(Color.argb(2, 0, 0, 0))
                isClickable = false
                isFocusable = false
                importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            }
            PopupWindow(pixelView, 1, 1, false).apply {
                isTouchable = false
                isFocusable = false
                isOutsideTouchable = false
                isClippingEnabled = false
                setBackgroundDrawable(ColorDrawable(Color.TRANSPARENT))
                elevation = 0f
                showAtLocation(anchorView, Gravity.TOP or Gravity.START, 0, 0)
            }
        }.getOrNull()
    }

    fun dismissOplusFullscreenHdrAnchor(popup: PopupWindow?) {
        if (popup == null) return
        runCatching {
            if (popup.isShowing) {
                popup.dismiss()
            }
        }
    }

    @Suppress("DEPRECATION")
    fun restoreDefaultWindowPolicy(window: Window) {
        window.clearFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            if (window.colorMode != ActivityInfo.COLOR_MODE_DEFAULT) {
                window.colorMode = ActivityInfo.COLOR_MODE_DEFAULT
            }
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.VANILLA_ICE_CREAM) {
            window.desiredHdrHeadroom = AUTO_HDR_HEADROOM_RATIO
        }
    }
}
