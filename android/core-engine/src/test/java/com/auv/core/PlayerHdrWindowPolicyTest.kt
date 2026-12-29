package com.auv.core

import android.content.pm.ActivityInfo
import android.view.WindowManager
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.ColorInfo
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

@OptIn(UnstableApi::class)
class PlayerHdrWindowPolicyTest {

    @Test
    fun detectsHdr10PqFormatAndLabel() {
        val hdr10 = Format.Builder()
            .setSampleMimeType(MimeTypes.VIDEO_H265)
            .setColorInfo(
                ColorInfo.Builder()
                    .setColorSpace(C.COLOR_SPACE_BT2020)
                    .setColorTransfer(C.COLOR_TRANSFER_ST2084)
                    .setColorRange(C.COLOR_RANGE_LIMITED)
                    .build(),
            )
            .build()
        assertTrue(AuvMediaPlayer.isHdrFormat(hdr10))
        assertFalse(AuvMediaPlayer.isDolbyVisionFormat(hdr10))
        assertEquals("HDR", AuvMediaPlayer.resolveHdrFormatLabel(hdr10))
    }

    @Test
    fun detectsHlgFormatAndLabel() {
        val hlg = Format.Builder()
            .setSampleMimeType(MimeTypes.VIDEO_H265)
            .setColorInfo(
                ColorInfo.Builder()
                    .setColorSpace(C.COLOR_SPACE_BT2020)
                    .setColorTransfer(C.COLOR_TRANSFER_HLG)
                    .build(),
            )
            .build()
        assertTrue(AuvMediaPlayer.isHdrFormat(hlg))
        assertFalse(AuvMediaPlayer.isDolbyVisionFormat(hlg))
        assertEquals("HLG", AuvMediaPlayer.resolveHdrFormatLabel(hlg))
    }

    @Test
    fun detectsDolbyVisionMimeAndCodecs() {
        val dvMime = Format.Builder()
            .setSampleMimeType(MimeTypes.VIDEO_DOLBY_VISION)
            .build()
        val dvCodec = Format.Builder()
            .setSampleMimeType(MimeTypes.VIDEO_H265)
            .setCodecs("dvhe.08.06")
            .build()
        assertTrue(AuvMediaPlayer.isHdrFormat(dvMime))
        assertTrue(AuvMediaPlayer.isDolbyVisionFormat(dvMime))
        assertTrue(AuvMediaPlayer.isHdrFormat(dvCodec))
        assertTrue(AuvMediaPlayer.isDolbyVisionFormat(dvCodec))
        assertEquals("杜比视界", AuvMediaPlayer.resolveHdrFormatLabel(dvMime))
        assertEquals("杜比视界", AuvMediaPlayer.resolveHdrFormatLabel(dvCodec))
    }

    @Test
    fun doesNotFalsePositiveSdrStreamsEvenWithStaticInfoBytes() {
        val plainSdr = Format.Builder()
            .setSampleMimeType(MimeTypes.VIDEO_H264)
            .setColorInfo(
                ColorInfo.Builder()
                    .setColorSpace(C.COLOR_SPACE_BT709)
                    .setColorTransfer(C.COLOR_TRANSFER_SDR)
                    .build(),
            )
            .build()
        val sdrWithZeroStaticInfo = Format.Builder()
            .setSampleMimeType(MimeTypes.VIDEO_H265)
            .setColorInfo(
                ColorInfo.Builder()
                    .setColorSpace(C.COLOR_SPACE_BT709)
                    .setColorTransfer(C.COLOR_TRANSFER_SDR)
                    .setHdrStaticInfo(ByteArray(25))
                    .build(),
            )
            .build()
        val untaggedWithStaticInfo = Format.Builder()
            .setSampleMimeType(MimeTypes.VIDEO_H265)
            .setColorInfo(
                ColorInfo.Builder()
                    .setHdrStaticInfo(ByteArray(25))
                    .build(),
            )
            .build()
        assertFalse(AuvMediaPlayer.isHdrFormat(plainSdr))
        assertFalse(AuvMediaPlayer.isHdrFormat(sdrWithZeroStaticInfo))
        assertFalse(AuvMediaPlayer.isHdrFormat(untaggedWithStaticInfo))
        assertFalse(AuvMediaPlayer.isHdrFormat(null))
        assertNull(AuvMediaPlayer.resolveHdrFormatLabel(plainSdr))
        assertNull(AuvMediaPlayer.resolveHdrFormatLabel(sdrWithZeroStaticInfo))
        assertNull(AuvMediaPlayer.resolveHdrFormatLabel(untaggedWithStaticInfo))
    }

    @Test
    fun windowColorModeStaysDefaultAndHeadroomOnlyClampsWhenHdrDisabled() {
        assertEquals(
            ActivityInfo.COLOR_MODE_DEFAULT,
            PlayerHdrWindowPolicy.resolveDesiredColorMode(isHdrVideo = true),
        )
        assertEquals(
            ActivityInfo.COLOR_MODE_DEFAULT,
            PlayerHdrWindowPolicy.resolveDesiredColorMode(isHdrVideo = false),
        )
        // HDR ON -> 0f (automatic full panel HDR headroom, never artificially capped)
        assertEquals(
            0f,
            PlayerHdrWindowPolicy.resolveSurfaceHdrHeadroom(isHdrVideo = true, hdrEnabled = true),
            0.001f,
        )
        assertEquals(
            0f,
            PlayerHdrWindowPolicy.resolveWindowHdrHeadroom(isHdrVideo = true, hdrEnabled = true),
            0.001f,
        )
        // HDR OFF -> 1.0f (strict SDR headroom via SurfaceFlinger libtonemap, zero decoder lag)
        assertEquals(
            1.0f,
            PlayerHdrWindowPolicy.resolveSurfaceHdrHeadroom(isHdrVideo = true, hdrEnabled = false),
            0.001f,
        )
        assertEquals(
            1.0f,
            PlayerHdrWindowPolicy.resolveWindowHdrHeadroom(isHdrVideo = true, hdrEnabled = false),
            0.001f,
        )
        // SDR -> 0f (untouched)
        assertEquals(
            0f,
            PlayerHdrWindowPolicy.resolveSurfaceHdrHeadroom(isHdrVideo = false, hdrEnabled = false),
            0.001f,
        )
    }

    @Test
    fun smoothHdrToggleAndTextureViewFallbackRespectApiAndFormat() {
        // Non-HDR stream or non-HDR display -> never show toggle
        assertFalse(
            PlayerHdrWindowPolicy.canToggleHdrSmoothly(
                sdkInt = 35,
                isHdrVideo = false,
                isDolbyVision = false,
                displaySupportsHdr = true,
            ),
        )
        assertFalse(
            PlayerHdrWindowPolicy.canToggleHdrSmoothly(
                sdkInt = 35,
                isHdrVideo = true,
                isDolbyVision = false,
                displaySupportsHdr = false,
            ),
        )
        // API 35+: all HDR formats (including Dolby Vision) toggle smoothly on SurfaceView
        assertTrue(
            PlayerHdrWindowPolicy.canToggleHdrSmoothly(
                sdkInt = 35,
                isHdrVideo = true,
                isDolbyVision = true,
                displaySupportsHdr = true,
            ),
        )
        assertFalse(
            PlayerHdrWindowPolicy.shouldUseTextureViewForSdrOverride(
                sdkInt = 35,
                isHdrVideo = true,
                hdrEnabled = false,
                isDolbyVision = false,
            ),
        )
        // API 33-34: HDR10/HLG toggles via TextureView libtonemap, DV stays on SurfaceView
        assertTrue(
            PlayerHdrWindowPolicy.canToggleHdrSmoothly(
                sdkInt = 34,
                isHdrVideo = true,
                isDolbyVision = false,
                displaySupportsHdr = true,
            ),
        )
        assertTrue(
            PlayerHdrWindowPolicy.shouldUseTextureViewForSdrOverride(
                sdkInt = 34,
                isHdrVideo = true,
                hdrEnabled = false,
                isDolbyVision = false,
            ),
        )
        assertFalse(
            PlayerHdrWindowPolicy.canToggleHdrSmoothly(
                sdkInt = 34,
                isHdrVideo = true,
                isDolbyVision = true,
                displaySupportsHdr = true,
            ),
        )
        // API < 33: no clean HDR->SDR toggle
        assertFalse(
            PlayerHdrWindowPolicy.canToggleHdrSmoothly(
                sdkInt = 31,
                isHdrVideo = true,
                isDolbyVision = false,
                displaySupportsHdr = true,
            ),
        )
    }

    @Test
    fun cutoutSyncWorkaroundAndOplusAnchorDetection() {
        assertEquals(
            WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES,
            PlayerHdrWindowPolicy.resolveDesiredCutoutMode(35),
        )
        assertEquals(0, PlayerHdrWindowPolicy.resolveDesiredCutoutMode(27))
        assertFalse(PlayerHdrWindowPolicy.shouldEnableComposeSurfaceSyncWorkaround(33))
        assertTrue(PlayerHdrWindowPolicy.shouldEnableComposeSurfaceSyncWorkaround(34))
        assertFalse(PlayerHdrWindowPolicy.shouldEnableComposeSurfaceSyncWorkaround(35))

        assertTrue(PlayerHdrWindowPolicy.requiresOplusFullscreenHdrAnchor("OPPO", "OPPO"))
        assertTrue(PlayerHdrWindowPolicy.requiresOplusFullscreenHdrAnchor("OnePlus", "OnePlus"))
        assertTrue(PlayerHdrWindowPolicy.requiresOplusFullscreenHdrAnchor("realme", "realme"))
        assertFalse(PlayerHdrWindowPolicy.requiresOplusFullscreenHdrAnchor("Google", "google"))
        assertFalse(PlayerHdrWindowPolicy.requiresOplusFullscreenHdrAnchor("samsung", "samsung"))
    }

    @Test
    fun fastStartLoadControlBufferThresholdsRespectMedia3Invariants() {
        assertEquals(500, AuvMediaPlayer.BUFFER_FOR_PLAYBACK_MS)
        assertEquals(1_200, AuvMediaPlayer.BUFFER_FOR_PLAYBACK_AFTER_REBUFFER_MS)
        assertTrue(AuvMediaPlayer.MOBILE_MIN_BUFFER_MS >= AuvMediaPlayer.BUFFER_FOR_PLAYBACK_AFTER_REBUFFER_MS)
        assertTrue(AuvMediaPlayer.TV_MIN_BUFFER_MS >= AuvMediaPlayer.BUFFER_FOR_PLAYBACK_AFTER_REBUFFER_MS)
        assertTrue(AuvMediaPlayer.MOBILE_MAX_BUFFER_MS >= AuvMediaPlayer.MOBILE_MIN_BUFFER_MS)
        assertTrue(AuvMediaPlayer.TV_MAX_BUFFER_MS >= AuvMediaPlayer.TV_MIN_BUFFER_MS)
    }
}
