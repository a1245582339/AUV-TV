package com.auv.core

import androidx.media3.common.PlaybackException
import com.github.catvod.crawler.Spider
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class VodSpiderPlaybackTest {
    @Test
    fun parseQueryParamsDecodesNestedUrlsAndSpecialChars() {
        val q = "do=m3u8&url=https%3A%2F%2Fcdn.example.com%2Fa%2Findex.m3u8%3Fk%3D1%26v%3D2&seg=1"
        val params = AndroidDexSpiderHost.parseQueryParams(q)
        assertEquals("m3u8", params["do"])
        assertEquals("https://cdn.example.com/a/index.m3u8?k=1&v=2", params["url"])
        assertEquals("1", params["seg"])
    }

    @Test
    fun sniffVideoUrlMatcherAcceptsMediaAndRejectsStaticAssets() {
        assertTrue(AndroidDexSpiderHost.isSniffedVideoUrl("https://cdn.example.com/video/index.m3u8?token=abc"))
        assertTrue(AndroidDexSpiderHost.isSniffedVideoUrl("https://cdn.example.com/movie.mp4"))
        assertTrue(AndroidDexSpiderHost.isSniffedVideoUrl("https://cdn.example.com/hls/playlist?mime=video"))
        assertFalse(AndroidDexSpiderHost.isSniffedVideoUrl("https://cdn.example.com/player.js"))
        assertFalse(AndroidDexSpiderHost.isSniffedVideoUrl("https://cdn.example.com/poster.jpg"))
        assertFalse(AndroidDexSpiderHost.isSniffedVideoUrl("https://player.example.com/watch.html"))
        assertFalse(AndroidDexSpiderHost.isSniffedVideoUrl("javascript:void(0)"))
    }

    @Test
    fun friendlyErrorsDistinguishVodFromLiveAndSurfaceHttpCodes() {
        val vod404 = AuvMediaPlayer.formatFriendlyError(
            PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS,
            null,
            isLive = false,
            httpStatusCode = 404,
        )
        assertTrue(vod404.contains("404"))
        assertFalse(vod404.contains("直播"))

        val vod403 = AuvMediaPlayer.formatFriendlyError(
            PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS,
            null,
            isLive = false,
            httpStatusCode = 403,
        )
        assertTrue(vod403.contains("403"))
        assertFalse(vod403.contains("直播"))

        val live404 = AuvMediaPlayer.formatFriendlyError(
            PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS,
            null,
            isLive = true,
            httpStatusCode = 404,
        )
        assertTrue(live404.contains("直播"))

        val vodParse = AuvMediaPlayer.formatFriendlyError(
            PlaybackException.ERROR_CODE_PARSING_MANIFEST_MALFORMED,
            null,
            isLive = false,
        )
        assertFalse(vodParse.contains("直播"))
    }

    @Test
    fun extractProxyMetadataReadsTargetHeadersAndCloudFlag() {
        val proxyUrl = "http://127.0.0.1:45678/api/proxy?url=https%3A%2F%2Fcdn.example.com%2Fplay.m3u8" +
            "&ua=CustomUA%2F2.0&referer=https%3A%2F%2Fsite.example%2F&origin=https%3A%2F%2Fsite.example&cookie=a%3D1&media=1"
        val meta = AuvMediaPlayer.extractProxyMetadata(proxyUrl)
        assertEquals("https://cdn.example.com/play.m3u8", meta.targetUrl)
        assertEquals("CustomUA/2.0", meta.ua)
        assertEquals("https://site.example/", meta.referer)
        assertEquals("https://site.example", meta.origin)
        assertEquals("a=1", meta.cookie)
        assertFalse(meta.isCloud)

        val directMeta = AuvMediaPlayer.extractProxyMetadata("http://127.0.0.1:9978/proxy?do=m3u8&url=https%3A%2F%2Fa.com%2Fb.m3u8")
        assertNull(directMeta.targetUrl)
    }

    @Test
    fun spiderBaseClassExposesFongMiCompatibilityMethods() {
        val dummy = object : Spider() {}
        assertEquals("", dummy.action("test"))
        assertEquals("", dummy.liveContent("http://example.com"))
        assertFalse(dummy.manualVideoCheck())
        assertFalse(dummy.isVideoFormat("https://example.com/a.m3u8"))
        assertNull(dummy.proxyLocal(mapOf("do" to "ck")))
        assertNotNull(Spider.safeDns())
    }
}
