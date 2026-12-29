package com.auv.core

import android.content.pm.ActivityInfo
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
 * Android 14/15 & OEM skins like ColorOS / HyperOS / OriginOS where unconfigured windows fall
 * back to SDR GPU composition when the SurfaceView rotates 90/270 degrees).
 */
object PlayerHdrWindowPolicy {
    fun resolveDesiredColorMode(isHdrVideo: Boolean): Int {
        return if (isHdrVideo) {
            ActivityInfo.COLOR_MODE_HDR
        } else {
            ActivityInfo.COLOR_MODE_DEFAULT
        }
    }

    fun resolveDesiredCutoutMode(sdkInt: Int): Int {
        return when {
            sdkInt >= Build.VERSION_CODES.R -> WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS
            sdkInt >= Build.VERSION_CODES.P -> WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES
            else -> 0
        }
    }

    @OptIn(UnstableApi::class)
    fun configureComposePlayerView(playerView: PlayerView) {
        playerView.setShutterBackgroundColor(Color.TRANSPARENT)
        playerView.setBackgroundColor(Color.TRANSPARENT)
        if (Build.VERSION.SDK_INT >= 34) {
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
            // 0f delegates to the system's unconstrained full HDR headroom capability for this display.
            window.desiredHdrHeadroom = 0f
            surfaceView?.setDesiredHdrHeadroom(0f)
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
