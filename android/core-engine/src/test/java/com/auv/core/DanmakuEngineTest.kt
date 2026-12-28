package com.auv.core

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.util.zip.Deflater

class DanmakuEngineTest {
    private val json = Json { ignoreUnknownKeys = true; isLenient = true }

    @Test
    fun strictSeasonDisambiguationPreventsCrossSeasonMismatch() {
        val qS2 = DanmakuMatcher.parseTitleAndSeason("庆余年 第二季")
        assertEquals(2, qS2.season)
        assertEquals("庆余年", qS2.baseNorm)

        assertTrue(DanmakuMatcher.scoreTitleCandidate(qS2, "<em>庆余年</em>第二季") >= 95)
        assertTrue(DanmakuMatcher.scoreTitleCandidate(qS2, "庆余年2") >= 95)
        assertEquals(0, DanmakuMatcher.scoreTitleCandidate(qS2, "庆余年"))
        assertEquals(0, DanmakuMatcher.scoreTitleCandidate(qS2, "庆余年 第一季"))
        assertEquals(0, DanmakuMatcher.scoreTitleCandidate(qS2, "庆余年第二季解说"))

        val qS1 = DanmakuMatcher.parseTitleAndSeason("庆余年")
        assertNull(qS1.season)
        assertTrue(DanmakuMatcher.scoreTitleCandidate(qS1, "庆余年") >= 95)
        assertTrue(DanmakuMatcher.scoreTitleCandidate(qS1, "庆余年第一季") >= 95)
        assertEquals(0, DanmakuMatcher.scoreTitleCandidate(qS1, "庆余年第二季"))
        assertEquals(0, DanmakuMatcher.scoreTitleCandidate(qS1, "庆余年2"))
    }

    @Test
    fun cleanSearchKeywordStripsQualityNoiseAndKeepsSeason() {
        assertEquals("人生来点甜", DanmakuMatcher.cleanSearchKeyword("人生来点甜（臻彩）"))
        assertEquals("庆余年 第二季", DanmakuMatcher.cleanSearchKeyword("庆余年 第二季 [4K HDR]"))
        assertEquals("洛基 第二季", DanmakuMatcher.cleanSearchKeyword("洛基 2160P", seasonHint = 2))
    }

    @Test
    fun episodeAndVarietyDateParsingCoversDramaNetdiskVarietyAndMovie() {
        val drama = DanmakuMatcher.parseEpisodeQuery("第02集", episodeIndex = 1, totalRealEpisodes = 36)
        assertEquals(2, drama.episodeNumber)
        assertFalse(drama.isMovie)

        val netdisk = DanmakuMatcher.parseEpisodeQuery(
            "[4.2GB] 洛基.S02E03.2160p.HDR10.H265.mkv",
            episodeIndex = 2,
            totalRealEpisodes = 6,
        )
        assertEquals(2, netdisk.seasonHint)
        assertEquals(3, netdisk.episodeNumber)

        val variety = DanmakuMatcher.parseEpisodeQuery("20261225沉浸版上", episodeIndex = 0, totalRealEpisodes = 55)
        assertEquals("20261225", variety.varietyDate)
        assertEquals("沉浸版上", variety.varietyPart)
        assertNull(variety.episodeNumber)

        val movie = DanmakuMatcher.parseEpisodeQuery("HD中字", episodeIndex = 0, totalRealEpisodes = 1)
        assertTrue(movie.isMovie)
        assertNull(movie.episodeNumber)

        assertTrue(DanmakuMatcher.isBonusOrTrailer("第03集预告"))
        assertTrue(DanmakuMatcher.isBonusOrTrailer("幕后花絮"))
        assertFalse(DanmakuMatcher.isBonusOrTrailer("第03集"))
    }

    @Test
    fun durationGuardRejectsShortClipsForFullEpisode() {
        assertTrue(DanmakuMatcher.isDurationCompatible(actualDurationSec = 2700, candDurationSec = 2640))
        assertFalse(DanmakuMatcher.isDurationCompatible(actualDurationSec = 2700, candDurationSec = 180))
        assertTrue(DanmakuMatcher.isDurationCompatible(actualDurationSec = 0, candDurationSec = 2700))
    }

    @Test
    fun allFourPlatformParsersDecodeCommentsCorrectly() {
        val biliXml = """
            <i>
              <d p="12.50,1,25,16777215,0,0,0,1">前方高能 &amp; 来了</d>
              <d p="20.00,5,25,16711680,0,0,0,2">顶部红字</d>
            </i>
        """.trimIndent()
        val bili = DanmakuMatcher.parseBilibiliXml(biliXml)
        assertEquals(2, bili.size)
        assertEquals(12_500L, bili[0].timeMs)
        assertEquals("前方高能 & 来了", bili[0].text)
        assertEquals(DanmakuComment.MODE_SCROLL, bili[0].mode)
        assertEquals(DanmakuComment.MODE_TOP, bili[1].mode)
        assertEquals(0xFFFF0000.toInt(), bili[1].color)

        val iqiyiXml = """
            <danmu><data><entry><list>
              <bulletInfo><content>强哥太稳了</content><showTime>35</showTime><color>00ffcc</color><position>0</position></bulletInfo>
            </list></entry></data></danmu>
        """.trimIndent()
        val deflater = Deflater()
        deflater.setInput(iqiyiXml.toByteArray(Charsets.UTF_8))
        deflater.finish()
        val baos = ByteArrayOutputStream()
        val buf = ByteArray(1024)
        while (!deflater.finished()) {
            val n = deflater.deflate(buf)
            baos.write(buf, 0, n)
        }
        deflater.end()
        val inflated = DanmakuMatcher.inflateZlibOrDeflate(baos.toByteArray(), nowrap = false)
        val iqiyi = DanmakuMatcher.parseIqiyiXml(inflated)
        assertEquals(1, iqiyi.size)
        assertEquals(35_000L, iqiyi[0].timeMs)
        assertEquals("强哥太稳了", iqiyi[0].text)
        assertEquals(0xFF00FFCC.toInt(), iqiyi[0].color)

        val qqJson = """
            {"barrage_list":[
              {"time_offset":"8400","content":"小范大人回来了","content_style":"{\"color\":\"#22d3ee\",\"position\":1}"}
            ]}
        """.trimIndent()
        val qq = DanmakuMatcher.parseTencentSegmentJson(qqJson, json)
        assertEquals(1, qq.size)
        assertEquals(8_400L, qq[0].timeMs)
        assertEquals("小范大人回来了", qq[0].text)
        assertEquals(0xFF22D3EE.toInt(), qq[0].color)

        val mgtvJson = """
            {"data":{"items":[
              {"time":15200,"content":"哈哈哈哈太好笑了","type":0,"v2_color":{"color_left":"#ff925e"}}
            ]}}
        """.trimIndent()
        val mgtv = DanmakuMatcher.parseMangoSegmentJson(mgtvJson, json)
        assertEquals(1, mgtv.size)
        assertEquals(15_200L, mgtv[0].timeMs)
        assertEquals("哈哈哈哈太好笑了", mgtv[0].text)
        assertEquals(0xFFFF925E.toInt(), mgtv[0].color)
    }

    @Test
    fun stageEngineAvoidsLaneOverlapAndReseedsCleanlyOnSeek() {
        val engine = DanmakuStageEngine()
        val comments = listOf(
            DanmakuComment(1_000L, "第一条弹幕"),
            DanmakuComment(1_050L, "第二条弹幕"),
            DanmakuComment(1_100L, "第三条弹幕"),
            DanmakuComment(40_000L, "四十秒弹幕"),
        )
        val frame1 = engine.step(
            positionMs = 1_200L,
            comments = comments,
            canvasWidthPx = 1080f,
            canvasHeightPx = 608f,
            laneHeightPx = 48f,
            measureTextWidth = { it.length * 36f },
        )
        assertEquals(3, frame1.size)
        assertEquals(3, frame1.map { it.lane }.toSet().size)

        val frame2 = engine.step(
            positionMs = 2_200L,
            comments = comments,
            canvasWidthPx = 1080f,
            canvasHeightPx = 608f,
            laneHeightPx = 48f,
            measureTextWidth = { it.length * 36f },
        )
        assertTrue(frame2[0].xPx < frame1[0].xPx)

        // Seek forward to 40.5s -> old 1s bullets cleared and 40s bullet immediately visible
        val afterSeek = engine.step(
            positionMs = 40_500L,
            comments = comments,
            canvasWidthPx = 1080f,
            canvasHeightPx = 608f,
            laneHeightPx = 48f,
            measureTextWidth = { it.length * 36f },
        )
        assertEquals(1, afterSeek.size)
        assertEquals("四十秒弹幕", afterSeek[0].comment.text)
        assertNotEquals(frame1[0].comment.text, afterSeek[0].comment.text)
    }
}
