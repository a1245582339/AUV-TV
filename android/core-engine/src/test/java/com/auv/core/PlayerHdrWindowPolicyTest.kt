package com.auv.core

import android.content.pm.ActivityInfo
import android.os.Build
import android.view.WindowManager
import androidx.media3.common.C
import androidx.media3.common.ColorInfo
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PlayerHdrWindowPolicyTest {
    @Test
    fun detectsPqAndHlgAndDolbyVisionAsHdrFormats() {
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

        val dvFormat = Format.Builder()
            .setSampleMimeType(MimeTypes.VIDEO_DOLBY_VISION)
            .setCodecs("dvhe.08.06")
            .build()
        assertTrue(AuvMediaPlayer.isHdrFormat(dvFormat))

        val dvCodecOnly = Format.Builder()
            .setSampleMimeType(MimeTypes.VIDEO_H265)
            .setCodecs("dvh1.05.06")
            .build()
        assertTrue(AuvMediaPlayer.isHdrFormat(dvCodecOnly))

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
        assertFalse(AuvMediaPlayer.isHdrFormat(null))
    }

    @Test
    fun resolvesHdrColorModeAndConsistentCutoutMode() {
        assertEquals(
            ActivityInfo.COLOR_MODE_HDR,
            PlayerHdrWindowPolicy.resolveDesiredColorMode(isHdrVideo = true),
        )
        assertEquals(
            ActivityInfo.COLOR_MODE_DEFAULT,
            PlayerHdrWindowPolicy.resolveDesiredColorMode(isHdrVideo = false),
        )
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
}
