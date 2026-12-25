package com.auv.core

import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CoreModelsAndUpdaterTest {
    private val json = Json { ignoreUnknownKeys = true; isLenient = true; encodeDefaults = true }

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

    @Test
    fun normalizesMediaTitlesAcrossSitesPreservingSeasonNumbers() {
        val a = MediaTitleNormalizer.normalizeTitle("[4K] 庆余年 第二季 (2024) HD中字")
        val b = MediaTitleNormalizer.normalizeTitle("庆余年·第二季 国语超清")
        val s1 = MediaTitleNormalizer.normalizeTitle("庆余年 (2019) 1080P")
        assertEquals(a, b)
        assertTrue(a.contains("第二季"))
        assertFalse(a == s1)
    }

    @Test
    fun countsRealMainFeatureEpisodesExcludingTrailersAndExtras() {
        val lines = listOf(
            VodPlayLine(
                name = "线路A",
                episodes = listOf(
                    VodEpisode(name = "先导预告", url = "https://a/0.m3u8"),
                    VodEpisode(name = "第01集", url = "https://a/1.m3u8"),
                    VodEpisode(name = "第02集", url = "https://a/2.m3u8"),
                    VodEpisode(name = "第03集预告", url = "https://a/3p.m3u8"),
                    VodEpisode(name = "幕后花絮", url = "https://a/extra.m3u8"),
                    VodEpisode(name = "特别彩蛋", url = "https://a/egg.m3u8"),
                    VodEpisode(name = "主创采访PV", url = "https://a/pv.m3u8"),
                ),
            ),
            VodPlayLine(
                name = "线路B",
                episodes = listOf(
                    VodEpisode(name = "第1集", url = "https://b/1.m3u8"),
                    VodEpisode(name = "第2集", url = "https://b/2.m3u8"),
                    VodEpisode(name = "第3集", url = "https://b/3.m3u8"),
                    VodEpisode(name = "抢先片花", url = "https://b/t.m3u8"),
                ),
            ),
        )
        val (count, latest) = MediaTitleNormalizer.countRealEpisodesFromLines(lines)
        assertEquals(3, count)
        assertEquals("第3集", latest)
        assertEquals(2, MediaTitleNormalizer.findLatestRealEpisodeIndex(lines[1].episodes))
    }

    @Test
    fun matchesCrossSiteEpisodeIndexByNumberEvenWithLeadingTrailers() {
        val targetEpisodes = listOf(
            VodEpisode(name = "定档预告", url = "https://c/trailer.m3u8"),
            VodEpisode(name = "01", url = "https://c/1.m3u8"),
            VodEpisode(name = "02", url = "https://c/2.m3u8"),
            VodEpisode(name = "03", url = "https://c/3.m3u8"),
        )
        val matched = MediaTitleNormalizer.findMatchingEpisodeIndex(targetEpisodes, 1, "第02集")
        assertEquals(2, matched)
    }

    @Test
    fun decodesAndEncodesSyncStateV1WithIntegerAndFloatSeconds() {
        val webPayload = """
            {
              "schemaVersion": 1,
              "updatedAt": 1735100000000,
              "subscriptions": {
                "vodUrl": "https://example.invalid/vod.json",
                "liveUrl": "https://example.invalid/live.m3u",
                "updatedAt": 1735099000000
              },
              "history": [
                {
                  "normKey": "庆余年第二季",
                  "title": "庆余年 第二季",
                  "poster": "https://example.invalid/p.jpg",
                  "siteKey": "lz",
                  "siteName": "量子",
                  "vodId": "991",
                  "lineIndex": 0,
                  "lineName": "lzm3u8",
                  "episodeIndex": 5,
                  "episodeName": "第06集",
                  "positionSec": 842,
                  "durationSec": 2700.5,
                  "updatedAt": 1735100000000,
                  "deleted": false
                }
              ],
              "follows": [
                {
                  "normKey": "庆余年第二季",
                  "title": "庆余年 第二季",
                  "poster": "https://example.invalid/p.jpg",
                  "knownMaxEpisode": 6,
                  "latestEpisodeCount": 8,
                  "latestEpisodeName": "第08集",
                  "hasUnreadUpdate": true,
                  "preferredSiteKeys": ["lz"],
                  "lastBestSiteKey": "lz",
                  "lastBestSiteName": "量子",
                  "lastBestVodId": "991",
                  "addedAt": 1735000000000,
                  "updatedAt": 1735100000000,
                  "deleted": false
                }
              ],
              "siteHealth": {
                "lz": {"score": 96, "avgLatencyMs": 180, "cooldownUntil": 0, "updatedAt": 1735100000000}
              }
            }
        """.trimIndent()
        val state = json.decodeFromString<SyncStateV1>(webPayload)
        assertEquals(1, state.schemaVersion)
        assertEquals("https://example.invalid/vod.json", state.subscriptions?.vodUrl)
        assertEquals(842.0, state.history.first().positionSec, 0.01)
        assertEquals(2700.5, state.history.first().durationSec, 0.01)
        assertTrue(state.follows.first().hasUnreadUpdate)
        assertEquals(8, state.follows.first().latestEpisodeCount)

        val encoded = json.encodeToString(state)
        val roundTrip = json.decodeFromString<SyncStateV1>(encoded)
        assertEquals(state.follows.first().normKey, roundTrip.follows.first().normKey)
    }

    @Test
    fun decodesStreamProbeResultsWithDeadSourceFallback() {
        val raw = """
            [
              {"candidateId": "0", "siteKey": "fast", "alive": true, "ttfbMs": 140, "bytesRead": 262144, "speedKbps": 4915, "speedLabel": "4.8 MB/s"},
              {"candidateId": "1", "siteKey": "dead", "alive": false, "ttfbMs": 0, "bytesRead": 0, "speedKbps": 0, "speedLabel": "不可用"}
            ]
        """.trimIndent()
        val list = json.decodeFromString<List<StreamProbeResult>>(raw)
        assertEquals(2, list.size)
        assertTrue(list[0].alive)
        assertEquals("4.8 MB/s", list[0].speedLabel)
        assertFalse(list[1].alive)
        assertEquals("不可用", list[1].speedLabel)
    }

    @Test
    fun decodesPairingSessionAndMultiRepoEnvelopeForSeamlessAutoSync() {
        val rawSession = """
            {"code":"583921","qrPayload":"auvsync://pair?code=583921","expiresAtMs":1735100600000,"boxId":"0123456789abcdef0123456789abcdef"}
        """.trimIndent()
        val parsed = json.decodeFromString<PairingCodeSession>(rawSession)
        assertEquals("583921", parsed.code)
        assertEquals(0L, parsed.initialVersion)
        val tracked = parsed.copy(initialVersion = 1L)
        assertEquals(1L, tracked.initialVersion)

        val rawMulti = """
            {
              "kind": "multi",
              "repos": [
                {"name": "主力线路", "url": "https://example.invalid/sub1.json"},
                {"name": "备用线路", "url": "https://example.invalid/sub2.json"}
              ]
            }
        """.trimIndent()
        val multiEnv = json.decodeFromString<LoadedConfigEnvelope>(rawMulti)
        assertEquals("multi", multiEnv.kind)
        assertEquals(2, multiEnv.repos.size)
        assertEquals("https://example.invalid/sub1.json", multiEnv.repos.first().url)
    }

    @Test
    fun syncSourceMatcherClassifiesThreeBranchesAndNormalizesTrailingSlash() {
        assertTrue(SyncSourceMatcher.isSameSourceUrl(" https://example.com/vod.json/ ", "https://example.com/vod.json"))
        assertFalse(SyncSourceMatcher.isSameSourceUrl("https://example.com/a.json", "https://example.com/b.json"))

        val remoteA = SyncedSubscriptions(
            vodUrl = "https://example.com/vod.json/",
            liveUrl = "https://example.com/live.m3u/",
            updatedAt = 1000L,
        )

        // Branch 1: Either local or remote is unconfigured
        assertEquals(
            PairingConflictBranch.ONE_SIDE_EMPTY_AUTO_MERGE,
            SyncSourceMatcher.classifyPairing("", "", remoteA),
        )
        assertEquals(
            PairingConflictBranch.ONE_SIDE_EMPTY_AUTO_MERGE,
            SyncSourceMatcher.classifyPairing("https://example.com/vod.json", "", null),
        )
        assertEquals(
            PairingConflictBranch.ONE_SIDE_EMPTY_AUTO_MERGE,
            SyncSourceMatcher.classifyPairing("https://example.com/vod.json", "", SyncedSubscriptions()),
        )

        // Branch 2: Same VOD + identical or one-side-empty custom Live
        assertEquals(
            PairingConflictBranch.SAME_SOURCE_AUTO_MERGE,
            SyncSourceMatcher.classifyPairing("https://example.com/vod.json", "", remoteA),
        )
        assertEquals(
            PairingConflictBranch.SAME_SOURCE_AUTO_MERGE,
            SyncSourceMatcher.classifyPairing("https://example.com/vod.json/", "https://example.com/live.m3u", remoteA),
        )

        // Branch 3: Conflicting VOD or conflicting custom Live
        assertEquals(
            PairingConflictBranch.CONFLICT_PROMPT_OVERWRITE,
            SyncSourceMatcher.classifyPairing("https://other.example.com/vod.json", "", remoteA),
        )
        assertEquals(
            PairingConflictBranch.CONFLICT_PROMPT_OVERWRITE,
            SyncSourceMatcher.classifyPairing("https://example.com/vod.json", "https://other.example.com/live.m3u", remoteA),
        )
    }

    @Test
    fun generatesRustCompatibleSyncCredentialsForParallelPairing() {
        val sample16 = ByteArray(16) { it.toByte() }
        assertEquals("AAECAwQFBgcICQoLDA0ODw", AuvRepository.encodeBase64UrlNoPad(sample16))

        val creds = AuvRepository.generateFreshSyncCredentials()
        assertEquals(32, creds.boxId.length)
        assertTrue(creds.boxId.all { it in '0'..'9' || it in 'a'..'f' })
        assertEquals(43, creds.masterKey.length)
        assertFalse(creds.masterKey.contains('='))

        val record = StoredSyncConfigRecord(credentials = creds)
        val serialized = json.encodeToString(record)
        val parsed = json.decodeFromString<StoredSyncConfigRecord>(serialized)
        assertEquals(creds, parsed.credentials)
        assertEquals(AuvRepository.DEFAULT_SYNC_API_BASE, parsed.apiBase)
    }
}
