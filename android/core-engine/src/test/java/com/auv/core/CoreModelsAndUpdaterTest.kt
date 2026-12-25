package com.auv.core

import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CoreModelsAndUpdaterTest {
    private val json = Json { ignoreUnknownKeys = true; isLenient = true }

    @Test
    fun semVerComparisonHandlesPrefixesAndPatchDifferences() {
        assertTrue(ApkUpdater.isNewerSemVer("1.5.1", "1.5.0"))
        assertTrue(ApkUpdater.isNewerSemVer("v2.0.0", "1.9.9"))
        assertFalse(ApkUpdater.isNewerSemVer("1.5.0", "1.5.0"))
        assertFalse(ApkUpdater.isNewerSemVer("1.4.9", "1.5.0"))
    }

    @Test
    fun decodesSubscriptionEnvelopeFromRustCoreJson() {
        val raw = """
            {
              "kind": "single",
              "subscription": {
                "sourceUrl": "https://example.invalid/tv.json",
                "spider": "https://example.invalid/spider.jar;md5;abc",
                "sites": [
                  {"key": "demo", "name": "示例源", "siteType": 3, "api": "csp_Demo", "searchable": true, "capability": "ready"}
                ],
                "lives": [
                  {"name": "默认直播", "url": "https://example.invalid/live.txt", "sourceType": 0}
                ]
              }
            }
        """.trimIndent()
        val env = json.decodeFromString<LoadedConfigEnvelope>(raw)
        assertEquals("single", env.kind)
        assertEquals(1, env.subscription?.sites?.size)
        assertEquals("示例源", env.subscription?.sites?.first()?.name)
        assertEquals(1, env.subscription?.lives?.size)
    }

    @Test
    fun decodesAggregatePanGroupsAndResolvedStream() {
        val raw = """
            {
              "streamUrl": "http://127.0.0.1:49999/proxy?url=abc",
              "rawUrl": "https://cdn.example.invalid/video.mp4",
              "upstreamHost": "cdn.example.invalid",
              "format": "mp4",
              "resolutionLabel": "夸克原画"
            }
        """.trimIndent()
        val stream = json.decodeFromString<ResolvedStream>(raw)
        assertEquals("mp4", stream.format)
        assertEquals("夸克原画", stream.resolutionLabel)
        assertTrue(stream.streamUrl.startsWith("http://127.0.0.1:49999/"))
    }
}
