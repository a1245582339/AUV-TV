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
    fun friendlyErrorsDistinguishVodFromLiveAndUsePlainHumanCopy() {
        val vod404 = AuvMediaPlayer.formatFriendlyError(
            PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS,
            null,
            isLive = false,
            httpStatusCode = 404,
        )
        assertTrue(vod404.contains("已失效"))
        assertFalse(vod404.contains("HTTP"))
        assertFalse(vod404.contains("直播"))

        val vod403 = AuvMediaPlayer.formatFriendlyError(
            PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS,
            null,
            isLive = false,
            httpStatusCode = 403,
        )
        assertTrue(vod403.contains("切换其他线路"))
        assertFalse(vod403.contains("鉴权"))
        assertFalse(vod403.contains("防盗链"))
        assertFalse(vod403.contains("403"))
        assertFalse(vod403.contains("HTTP"))
        assertFalse(vod403.contains("直播"))

        val live404 = AuvMediaPlayer.formatFriendlyError(
            PlaybackException.ERROR_CODE_IO_BAD_HTTP_STATUS,
            null,
            isLive = true,
            httpStatusCode = 404,
        )
        assertTrue(live404.contains("直播"))
        assertFalse(live404.contains("HTTP"))

        val vodParse = AuvMediaPlayer.formatFriendlyError(
            PlaybackException.ERROR_CODE_PARSING_MANIFEST_MALFORMED,
            null,
            isLive = false,
        )
        assertFalse(vodParse.contains("直播"))
        assertFalse(vodParse.contains("媒体流"))
    }

    @Test
    fun humanizePlaybackErrorTranslatesHttp403AndPreservesLoginPrompts() {
        val humanized403 = NetdiskSyncErrorFormatter.humanizePlaybackError(
            "当前视频线路鉴权或防盗链校验失败 (HTTP 403)，请切换其他线路",
        )
        assertTrue(humanized403.contains("暂时无法播放"))
        assertFalse(humanized403.contains("防盗链"))
        assertFalse(humanized403.contains("403"))

        val humanizedRawCode = NetdiskSyncErrorFormatter.humanizePlaybackError("Response code: 403")
        assertTrue(humanizedRawCode.contains("暂时无法播放"))

        val humanized502 = NetdiskSyncErrorFormatter.humanizePlaybackError("HTTP 502 Bad Gateway")
        assertTrue(humanized502.contains("开小差"))

        val loginPrompt = NetdiskSyncErrorFormatter.humanizePlaybackError("请先登录夸克网盘后再播放")
        assertEquals("请先登录夸克网盘后再播放", loginPrompt)
    }

    @Test
    fun decodeSpiderProxyHeadersParamSupportsBase64LinesAndJson() {
        // Base64 of "User-Agent:Mozilla%2F5.0\nReferer:https%3A%2F%2Fjianpian.example%2F"
        val rawText = "User-Agent:Mozilla%2F5.0\nReferer:https%3A%2F%2Fjianpian.example%2F\nX-Token:abc%2B123"
        val b64 = java.util.Base64.getEncoder().encodeToString(rawText.toByteArray())
        val parsed = AndroidDexSpiderHost.decodeSpiderProxyHeadersParam(b64)
        assertEquals("Mozilla/5.0", parsed["User-Agent"])
        assertEquals("https://jianpian.example/", parsed["Referer"])
        assertEquals("abc+123", parsed["X-Token"])

        val jsonParsed = AndroidDexSpiderHost.decodeSpiderProxyHeadersParam(
            """{"UA":"CustomPlayer/1.0","Origin":"https://v.example.com"}""",
        )
        assertEquals("CustomPlayer/1.0", jsonParsed["User-Agent"])
        assertEquals("https://v.example.com", jsonParsed["Origin"])
    }

    @Test
    fun attachPlayFlagIfNeededPreservesSpiderFlagForDirectHttpEpisodesOnly() {
        assertEquals(
            "spiderflag::%E7%BA%BF%E8%B7%AFA%2B::https://api.example.com/play?id=1",
            AuvRepository.attachPlayFlagIfNeeded("https://api.example.com/play?id=1", "线路A+"),
        )
        // Already tagged -> untouched
        assertEquals(
            "spiderflag::%E7%BA%BF%E8%B7%AFA%2B::https://api.example.com/play?id=1",
            AuvRepository.attachPlayFlagIfNeeded(
                "spiderflag::%E7%BA%BF%E8%B7%AFA%2B::https://api.example.com/play?id=1",
                "线路QS+",
            ),
        )
        // Netdisk / magnet -> untouched
        assertEquals(
            "nd:quark:file:abc:st:f1:tk:0:E01.mkv",
            AuvRepository.attachPlayFlagIfNeeded("nd:quark:file:abc:st:f1:tk:0:E01.mkv", "夸父原画"),
        )
        assertEquals(
            "magnet:?xt=urn:btih:1234",
            AuvRepository.attachPlayFlagIfNeeded("magnet:?xt=urn:btih:1234", "磁力"),
        )
    }

    @Test
    fun extractProxyMetadataReadsTargetHeadersExtraHeadersAndCloudFlag() {
        val ehEncoded = java.net.URLEncoder.encode("""{"X-Custom":"token1","Authorization":"Bearer xyz"}""", "UTF-8")
        val proxyUrl = "http://127.0.0.1:45678/api/proxy?url=https%3A%2F%2Fcdn.example.com%2Fplay.m3u8" +
            "&ua=CustomUA%2F2.0&referer=https%3A%2F%2Fsite.example%2F&origin=https%3A%2F%2Fsite.example&cookie=a%3D1&eh=$ehEncoded&media=1"
        val meta = AuvMediaPlayer.extractProxyMetadata(proxyUrl)
        assertEquals("https://cdn.example.com/play.m3u8", meta.targetUrl)
        assertEquals("CustomUA/2.0", meta.ua)
        assertEquals("https://site.example/", meta.referer)
        assertEquals("https://site.example", meta.origin)
        assertEquals("a=1", meta.cookie)
        assertEquals("token1", meta.extraHeaders["X-Custom"])
        assertEquals("Bearer xyz", meta.extraHeaders["Authorization"])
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
