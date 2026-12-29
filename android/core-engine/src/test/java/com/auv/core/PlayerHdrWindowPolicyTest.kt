package com.auv.core

import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.os.Build
import android.view.WindowManager
import androidx.media3.common.C
import androidx.media3.common.ColorInfo
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class PlayerHdrWindowPolicyTest {
    @Test
    fun detectsPqHlgDolbyVisionAndStaticMetadataFormatsAndLabels() {
        val pqFormat = Format.Builder()
            .setSampleMimeType(MimeTypes.VIDEO_H265)
            .setColorInfo(
                ColorInfo.Builder()
                    .setColorSpace(C.COLOR_SPACE_BT2020)
                    .setColorRange(C.COLOR_RANGE_LIMITED)
                    .setColorTransfer(C.COLOR_TRANSFER_ST2084)
                    .build(),
            )
            .build()
        assertTrue(AuvMediaPlayer.isHdrFormat(pqFormat))
        assertEquals("HDR", AuvMediaPlayer.resolveHdrFormatLabel(pqFormat))

        val hlgFormat = Format.Builder()
            .setSampleMimeType(MimeTypes.VIDEO_H265)
            .setColorInfo(
                ColorInfo.Builder()
                    .setColorSpace(C.COLOR_SPACE_BT2020)
                    .setColorRange(C.COLOR_RANGE_LIMITED)
                    .setColorTransfer(C.COLOR_TRANSFER_HLG)
                    .build(),
            )
            .build()
        assertTrue(AuvMediaPlayer.isHdrFormat(hlgFormat))
        assertEquals("HLG", AuvMediaPlayer.resolveHdrFormatLabel(hlgFormat))

        val dvFormat = Format.Builder()
            .setSampleMimeType(MimeTypes.VIDEO_DOLBY_VISION)
            .setCodecs("dvhe.08.06")
            .build()
        assertTrue(AuvMediaPlayer.isHdrFormat(dvFormat))
        assertEquals("杜比视界", AuvMediaPlayer.resolveHdrFormatLabel(dvFormat))

        val dvCodecOnly = Format.Builder()
            .setSampleMimeType(MimeTypes.VIDEO_H265)
            .setCodecs("dvh1.05.06")
            .build()
        assertTrue(AuvMediaPlayer.isHdrFormat(dvCodecOnly))
        assertEquals("杜比视界", AuvMediaPlayer.resolveHdrFormatLabel(dvCodecOnly))

        val staticMetaOnly = Format.Builder()
            .setSampleMimeType(MimeTypes.VIDEO_H265)
            .setColorInfo(
                ColorInfo.Builder()
                    .setHdrStaticInfo(ByteArray(25) { 1 })
                    .build(),
            )
            .build()
        assertTrue(AuvMediaPlayer.isHdrFormat(staticMetaOnly))
        assertEquals("HDR", AuvMediaPlayer.resolveHdrFormatLabel(staticMetaOnly))

        val untaggedHevc = Format.Builder()
            .setSampleMimeType(MimeTypes.VIDEO_H265)
            .build()
        assertFalse(AuvMediaPlayer.isHdrFormat(untaggedHevc))
        assertTrue(AuvMediaPlayer.isPotentialUntaggedHdrFormat(untaggedHevc))

        val sdrFormat = Format.Builder()
            .setSampleMimeType(MimeTypes.VIDEO_H264)
            .setColorInfo(
                ColorInfo.Builder()
                    .setColorSpace(C.COLOR_SPACE_BT709)
                    .setColorRange(C.COLOR_RANGE_LIMITED)
                    .setColorTransfer(C.COLOR_TRANSFER_SDR)
                    .build(),
            )
            .build()
        assertFalse(AuvMediaPlayer.isHdrFormat(sdrFormat))
        assertFalse(AuvMediaPlayer.isPotentialUntaggedHdrFormat(sdrFormat))
        assertNull(AuvMediaPlayer.resolveHdrFormatLabel(sdrFormat))
        assertFalse(AuvMediaPlayer.isHdrFormat(null))
    }

    @Test
    fun keepsWindowColorModeDefaultAndRestrictsSyncWorkaroundToApi34() {
        // Window stays COLOR_MODE_DEFAULT so Compose UI never competes with SurfaceView for HWC HDR plane
        assertEquals(
            ActivityInfo.COLOR_MODE_DEFAULT,
            PlayerHdrWindowPolicy.resolveDesiredColorMode(isHdrVideo = true),
        )
        assertEquals(
            ActivityInfo.COLOR_MODE_DEFAULT,
            PlayerHdrWindowPolicy.resolveDesiredColorMode(isHdrVideo = false),
        )

        assertFalse(PlayerHdrWindowPolicy.shouldEnableComposeSurfaceSyncWorkaround(33))
        assertTrue(PlayerHdrWindowPolicy.shouldEnableComposeSurfaceSyncWorkaround(34))
        assertFalse(PlayerHdrWindowPolicy.shouldEnableComposeSurfaceSyncWorkaround(35))

        assertEquals(
            WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_ALWAYS,
            PlayerHdrWindowPolicy.resolveDesiredCutoutMode(Build.VERSION_CODES.R),
        )
        assertEquals(
            WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES,
            PlayerHdrWindowPolicy.resolveDesiredCutoutMode(Build.VERSION_CODES.P),
        )
        assertEquals(
            0,
            PlayerHdrWindowPolicy.resolveDesiredCutoutMode(Build.VERSION_CODES.O),
        )
    }

    @Test
    fun resolvesSurfaceHdrHeadroomAndOrientationRebuildAndDecoderSdrToneMap() {
        // Non-HDR -> untouched system default (0f)
        assertEquals(0f, PlayerHdrWindowPolicy.resolveSurfaceHdrHeadroom(false, true, 5.0f), 0.001f)
        assertEquals(0f, PlayerHdrWindowPolicy.resolveSurfaceHdrHeadroom(false, false, 5.0f), 0.001f)

        // HDR OFF -> strict 1.0f SDR headroom cap
        assertEquals(1.0f, PlayerHdrWindowPolicy.resolveSurfaceHdrHeadroom(true, false, 5.0f), 0.001f)

        // HDR ON -> at least 1000/203 (~4.926x) or higher display native ratio
        assertEquals(
            PlayerHdrWindowPolicy.DEFAULT_HDR_HEADROOM_RATIO,
            PlayerHdrWindowPolicy.resolveSurfaceHdrHeadroom(true, true, 1.0f),
            0.001f,
        )
        assertEquals(
            8.0f,
            PlayerHdrWindowPolicy.resolveSurfaceHdrHeadroom(true, true, 8.0f),
            0.001f,
        )

        // Orientation SurfaceView rebuild only for HDR videos when orientation actually changed
        assertTrue(
            PlayerHdrWindowPolicy.shouldRebuildSurfaceAfterOrientationChange(
                isHdrVideo = true,
                surfaceCreatedOrientation = Configuration.ORIENTATION_PORTRAIT,
                settledOrientation = Configuration.ORIENTATION_LANDSCAPE,
            ),
        )
        assertTrue(
            PlayerHdrWindowPolicy.shouldRebuildSurfaceAfterOrientationChange(
                isHdrVideo = true,
                surfaceCreatedOrientation = Configuration.ORIENTATION_LANDSCAPE,
                settledOrientation = Configuration.ORIENTATION_PORTRAIT,
            ),
        )
        assertFalse(
            PlayerHdrWindowPolicy.shouldRebuildSurfaceAfterOrientationChange(
                isHdrVideo = true,
                surfaceCreatedOrientation = Configuration.ORIENTATION_LANDSCAPE,
                settledOrientation = Configuration.ORIENTATION_LANDSCAPE,
            ),
        )
        assertFalse(
            PlayerHdrWindowPolicy.shouldRebuildSurfaceAfterOrientationChange(
                isHdrVideo = false,
                surfaceCreatedOrientation = Configuration.ORIENTATION_PORTRAIT,
                settledOrientation = Configuration.ORIENTATION_LANDSCAPE,
            ),
        )

        // Decoder KEY_COLOR_TRANSFER_REQUEST SDR tone-mapping only when HDR toggled OFF on API 31+
        assertTrue(PlayerHdrWindowPolicy.shouldRequestDecoderSdrToneMapping(hdrEnabled = false, sdkInt = 31, isHdrSource = true))
        assertTrue(PlayerHdrWindowPolicy.shouldRequestDecoderSdrToneMapping(hdrEnabled = false, sdkInt = 35, isHdrSource = true))
        assertFalse(PlayerHdrWindowPolicy.shouldRequestDecoderSdrToneMapping(hdrEnabled = true, sdkInt = 35, isHdrSource = true))
        assertFalse(PlayerHdrWindowPolicy.shouldRequestDecoderSdrToneMapping(hdrEnabled = false, sdkInt = 30, isHdrSource = true))
        assertFalse(PlayerHdrWindowPolicy.shouldRequestDecoderSdrToneMapping(hdrEnabled = false, sdkInt = 35, isHdrSource = false))
    }
}
