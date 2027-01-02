package com.auv.core

import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.net.Inet4Address
import java.net.Inet6Address
import java.net.InetAddress
import java.util.concurrent.atomic.AtomicBoolean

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
    fun ipv4FirstDnsPrioritizesIpv4BeforeIpv6WhileKeepingFallback() {
        val v6 = InetAddress.getByName("2606:4700:310c::ac42:2f79")
        val v4 = InetAddress.getByName("104.21.30.62")
        val ordered = Ipv4FirstDns.prioritize(listOf(v6, v4))
        assertTrue(ordered[0] is Inet4Address)
        assertTrue(ordered[1] is Inet6Address)
        // IPv6-only list preserved intact
        assertEquals(listOf(v6), Ipv4FirstDns.prioritize(listOf(v6)))
    }

    @Test
    fun raceEndpointsReturnsFastestHealthyMirrorAndCancelsStalledOnes() = runBlocking {
        val cancelledPending = AtomicBoolean(false)
        val startedAt = System.currentTimeMillis()
        val winner = ApkUpdater.raceEndpoints(
            endpoints = listOf("https://slow.invalid", "https://fast.invalid", "https://broken.invalid"),
            fetchOne = { ep ->
                when (ep) {
                    "https://slow.invalid" -> {
                        delay(3000)
                        LatestUpdateManifest(version = "1.5.0")
                    }
                    "https://fast.invalid" -> {
                        delay(20)
                        LatestUpdateManifest(version = "1.5.1")
                    }
                    else -> null
                }
            },
            onCancelPending = { cancelledPending.set(true) },
        )
        val elapsedMs = System.currentTimeMillis() - startedAt
        assertEquals("https://fast.invalid", winner?.first)
        assertEquals("1.5.1", winner?.second?.version)
        assertTrue("Expected fast winner cancellation", cancelledPending.get())
        assertTrue("Expected race to finish quickly, took ${elapsedMs}ms", elapsedMs < 1000)

        val failed = ApkUpdater.raceEndpoints(
            endpoints = listOf("https://a.invalid", "https://b.invalid"),
            fetchOne = { null },
        )
        assertNull(failed)
    }

    @Test
    fun raceEndpointsGraceWindowPrefersNewerProxyOverFasterStaleMirror() = runBlocking {
        val winner = ApkUpdater.raceEndpoints(
            endpoints = listOf(
                "mirror://https://ghproxy.io/",
                "https://auvtv.bbroot.com/api/desktop/latest.json?target=android&refresh=1",
                "https://stalled.invalid/latest.json",
            ),
            fetchOne = { ep ->
                when {
                    ep.startsWith("mirror://") -> {
                        delay(20)
                        LatestUpdateManifest(version = "1.5.24")
                    }
                    ep.contains("auvtv.bbroot.com") -> {
                        delay(120)
                        LatestUpdateManifest(version = "1.5.25")
                    }
                    else -> {
                        delay(3000)
                        LatestUpdateManifest(version = "1.5.20")
                    }
                }
            },
            graceWindowMs = 350L,
        )
        assertEquals("https://auvtv.bbroot.com/api/desktop/latest.json?target=android&refresh=1", winner?.first)
        assertEquals("1.5.25", winner?.second?.version)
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
    fun decodesAndEncodesSyncStateV2WithDevicesAndIntegerOrFloatSeconds() {
        val webPayload = """
            {
              "schemaVersion": 2,
              "groupId": "grp-0123456789abcdef",
              "version": 4,
              "updatedAt": 1735100000000,
              "subscriptions": {
                "vodUrl": "https://example.invalid/vod.json",
                "liveUrl": "https://example.invalid/live.m3u",
                "updatedAt": 1735099000000
              },
              "devices": [
                {
                  "deviceId": "and-pixel7",
                  "name": "Pixel 7",
                  "platform": "mobile",
                  "pairedAt": 1735090000000,
                  "lastSeenAt": 1735100000000
                },
                {
                  "deviceId": "tv-shield",
                  "name": "Android TV",
                  "platform": "tv",
                  "pairedAt": 1735095000000,
                  "lastSeenAt": 1735100000000
                }
              ],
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
        val state = json.decodeFromString<SyncStateV2>(webPayload)
        assertEquals(2, state.schemaVersion)
        assertEquals("grp-0123456789abcdef", state.groupId)
        assertEquals(4L, state.version)
        assertEquals(2, state.devices.size)
        assertEquals("tv", state.devices[1].platform)
        assertEquals("https://example.invalid/vod.json", state.subscriptions?.vodUrl)
        assertEquals(842.0, state.history.first().positionSec, 0.01)
        assertEquals(2700.5, state.history.first().durationSec, 0.01)
        assertTrue(state.follows.first().hasUnreadUpdate)
        assertEquals(8, state.follows.first().latestEpisodeCount)

        val encoded = json.encodeToString(state)
        val roundTrip = json.decodeFromString<SyncStateV2>(encoded)
        assertEquals(state.follows.first().normKey, roundTrip.follows.first().normKey)
        assertEquals(state.devices.map { it.deviceId }, roundTrip.devices.map { it.deviceId })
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
    fun decodesNetdiskPairingSessionPollClaimAndMultiRepoEnvelope() {
        val rawSession = """
            {
              "code": "087309",
              "groupId": "grp-abcdef0123456789",
              "expiresAtMs": 1735100300000,
              "stateVersion": 2,
              "devices": [
                {"deviceId": "and-host", "name": "Pixel 7", "platform": "mobile", "pairedAt": 1735100000000, "lastSeenAt": 1735100000000}
              ]
            }
        """.trimIndent()
        val parsed = json.decodeFromString<PairingCodeSession>(rawSession)
        assertEquals("087309", parsed.code)
        assertEquals("grp-abcdef0123456789", parsed.groupId)
        assertEquals(2L, parsed.stateVersion)
        assertEquals(1, parsed.devices.size)

        val rawPoll = """
            {
              "status": "claimed",
              "claimed": true,
              "expired": false,
              "claimedByDeviceId": "tv-2",
              "claimedAt": 1735100050000,
              "groupId": "grp-abcdef0123456789",
              "stateVersion": 3,
              "devices": [
                {"deviceId": "and-host", "name": "Pixel 7", "platform": "mobile"},
                {"deviceId": "tv-2", "name": "Android TV", "platform": "tv"}
              ]
            }
        """.trimIndent()
        val poll = json.decodeFromString<NetdiskPairingPollResult>(rawPoll)
        assertTrue(poll.claimed)
        assertFalse(poll.expired)
        assertEquals(2, poll.devices.size)

        val rawConflict = """
            {
              "status": "conflict",
              "groupId": "grp-abcdef0123456789",
              "localVodUrl": "https://a.example/vod.json",
              "remoteVodUrl": "https://b.example/vod.json",
              "stateVersion": 3,
              "devices": [],
              "overwroteLocal": false
            }
        """.trimIndent()
        val claim = json.decodeFromString<NetdiskPairingClaimResult>(rawConflict)
        assertEquals("conflict", claim.status)
        assertEquals("https://b.example/vod.json", claim.remoteVodUrl)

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
    fun anchorsFiveMinutePairingCountdownAgainstClockSkewAndFormatsDeviceNames() {
        val localNow = 1_735_100_000_000L
        // Remote clock 2 hours fast -> anchored strictly to localNow + 300s
        val fastRemote = localNow + 2 * 3_600_000L + 300_000L
        assertEquals(localNow + 300_000L, SyncClockAnchor.anchorExpiresAtMs(fastRemote, localNow))
        assertEquals(300L, SyncClockAnchor.remainingSeconds(fastRemote, localNow))

        // Remote clock 2 hours slow -> anchored strictly to localNow + 300s
        val slowRemote = localNow - 2 * 3_600_000L
        assertEquals(localNow + 300_000L, SyncClockAnchor.anchorExpiresAtMs(slowRemote, localNow))

        // Within 30s tolerance -> preserves remote within [1s, 300s]
        val slightlyBehind = localNow + 290_000L
        assertEquals(slightlyBehind, SyncClockAnchor.anchorExpiresAtMs(slightlyBehind, localNow))
        assertEquals(290L, SyncClockAnchor.remainingSeconds(slightlyBehind, localNow))

        // Past expiry clamps cleanly to 0
        assertEquals(0L, SyncClockAnchor.remainingSeconds(localNow - 5_000L, localNow))

        // 5 supported sync drives + status helpers
        assertEquals(5, SyncDriveProvider.entries.size)
        assertEquals(SyncDriveProvider.QUARK, SyncDriveProvider.fromKey("quark"))
        assertEquals(SyncDriveProvider.PAN123, SyncDriveProvider.fromKey("PAN123"))
        assertTrue(SyncDriveProvider.PAN123.usesAccountPassword)
        assertFalse(SyncDriveProvider.QUARK.usesAccountPassword)

        val status = NetdiskSyncStatus(
            deviceId = "dev-self",
            deviceName = "Pixel 7",
            platform = "mobile",
            syncDriveProvider = "quark",
            syncGroupId = "grp-1",
            linkedDevices = listOf(
                SyncedDeviceInfo(deviceId = "dev-self", name = "Pixel 7", platform = "mobile"),
                SyncedDeviceInfo(deviceId = "dev-tv", name = "Android TV", platform = "tv"),
            ),
        )
        assertTrue(status.hasSelectedDrive)
        assertTrue(status.isLinked)
        assertTrue(status.hasOtherDevices)
        assertEquals(1, status.otherDevices.size)
        assertEquals("dev-tv", status.otherDevices.first().deviceId)

        assertEquals("Google Pixel 7", AuvRepository.formatReadableDeviceName("Google", "Pixel 7", "mobile"))
        assertEquals("Android TV", AuvRepository.formatReadableDeviceName("", "", "tv"))
        assertEquals("Android 手机", AuvRepository.formatReadableDeviceName(null, null, "mobile"))
    }

    @Test
    fun liveSourceLoadPolicyNeverFallsBackToSourceZeroOnExplicitSwitchAndPreservesSelection() {
        // Explicit user tap on source 2 (e.g. 虎牙一起看) must ONLY attempt source 2 — never snap back to source 0
        assertEquals(
            listOf(2),
            LiveSourceLoadPolicy.candidateIndices(requestedIdx = 2, totalSources = 5, allowFallback = false),
        )
        // Cold bootstrap (allowFallback = true) tries requested first, then remaining sources
        assertEquals(
            listOf(0, 1, 2, 3, 4),
            LiveSourceLoadPolicy.candidateIndices(requestedIdx = 0, totalSources = 5, allowFallback = true),
        )
        assertEquals(
            emptyList<Int>(),
            LiveSourceLoadPolicy.candidateIndices(requestedIdx = 9, totalSources = 5, allowFallback = false),
        )

        val chDefault = LiveChannel(
            id = "电影在线::赵本山经典小品",
            name = "赵本山经典小品",
            group = "电影在线",
            lines = listOf(LiveLine(label = "线路 1", url = "https://example.com/1.m3u8")),
        )
        val chCctv5 = LiveChannel(
            id = "IPV4线路::CCTV-5",
            name = "CCTV-5",
            group = "IPV4线路",
            lines = listOf(
                LiveLine(label = "线路 1", url = "https://example.com/cctv5_a.m3u8"),
                LiveLine(label = "线路 2", url = "https://example.com/cctv5_b.m3u8"),
            ),
        )
        val chHunan = LiveChannel(
            id = "卫视::湖南卫视",
            name = "湖南卫视",
            group = "卫视",
            lines = listOf(LiveLine(label = "线路 1", url = "https://example.com/hunan.m3u8")),
        )
        val groups = listOf(
            LiveGroup(name = "电影在线", channels = listOf(chDefault)),
            LiveGroup(name = "IPV4线路", channels = listOf(chCctv5)),
            LiveGroup(name = "卫视", channels = listOf(chHunan)),
        )

        // When reloading/syncing the same source, preserve the user's chosen channel instead of jumping back to group 0 / ch 0
        val preserved = LiveSourceLoadPolicy.resolveSelection(
            groups = groups,
            currentChannel = chHunan,
            currentGroupIdx = 2,
            preserveSelection = true,
        )
        assertNotNull(preserved)
        assertEquals(2, preserved!!.groupIdx)
        assertEquals(0, preserved.channelIdx)
        assertEquals("卫视::湖南卫视", preserved.channel.id)

        // Switching to a brand-new source selects its first available channel cleanly
        val fresh = LiveSourceLoadPolicy.resolveSelection(
            groups = groups,
            currentChannel = chHunan,
            currentGroupIdx = 2,
            preserveSelection = false,
        )
        assertNotNull(fresh)
        assertEquals(0, fresh!!.groupIdx)
        assertEquals("电影在线::赵本山经典小品", fresh.channel.id)

        // Finding group index for a channel clicked in another group stays accurate
        assertEquals(1, LiveSourceLoadPolicy.findGroupIndexForChannel(groups, chCctv5, preferredGroupIdx = 0))
        assertEquals(2, LiveSourceLoadPolicy.findGroupIndexForChannel(groups, chHunan, preferredGroupIdx = 2))
    }

    @Test
    fun syncSourceMatcherTreatsUnicodeAndPunycodeIdnUrlsAsIdentical() {
        assertTrue(
            SyncSourceMatcher.isSameSourceUrl(
                "http://www.饭太硬.cc/tv",
                "http://www.xn--sss604efuw.cc/tv/",
            ),
        )
        assertTrue(
            SyncSourceMatcher.isSameSourceUrl(
                "HTTP://WWW.饭太硬.CC/tv",
                "http://www.xn--sss604efuw.cc/tv",
            ),
        )
    }

    @Test
    fun cleanSiteDisplayNameAndSearchSiteCandidatePlannerUnlockFantaiyingAndComputeFilters() {
        assertEquals("厂长", cleanSiteDisplayName("📔厂长┃不卡", compact = true))
        assertEquals("玩偶哥哥", cleanSiteDisplayName("👽玩偶哥哥┃4K弹幕", compact = true))
        assertEquals("立播", cleanSiteDisplayName("🌟立播┃不卡", compact = true))
        assertEquals("文采", cleanSiteDisplayName("💮文采┃秒播", compact = true))
        assertEquals("聚剧", cleanSiteDisplayName("💡聚剧┃四盘", compact = true))
        assertEquals("哔哔合集", cleanSiteDisplayName("🅱哔哔合集┃弹幕", compact = true))

        // Build a Fantaiying-like site list with noise + 18 drama sites + 6 netdisk sites
        val sites = mutableListOf(
            TvBoxSite(key = "douban", name = "片单", api = "csp_DouDouGuard", searchable = false),
            TvBoxSite(key = "mdrive", name = "我的云盘", api = "csp_MyDriveGuard", capability = "config", searchable = true),
            TvBoxSite(key = "huya", name = "🐯虎牙┃直播", api = "drpy2.min.js", searchable = true),
            TvBoxSite(key = "notice", name = "请勿信广告", api = "csp_XPathGuard", capability = "notice", searchable = true),
        )
        for (i in 1..16) {
            val isFlagship = i in listOf(1, 2, 3, 4)
            val name = when (i) {
                1 -> "📔厂长┃不卡"
                2 -> "🌟立播┃不卡"
                3 -> "👀瓜子┃不卡"
                4 -> "💮文采┃秒播"
                else -> "影视站$i"
            }
            sites.add(
                TvBoxSite(
                    key = "drama_$i",
                    name = name,
                    siteType = 3,
                    api = if (isFlagship) "csp_NewCzGuard" else "csp_Drama${i}Guard",
                    capability = "bridge",
                    searchable = true,
                ),
            )
        }
        for (i in 1..6) {
            sites.add(
                TvBoxSite(
                    key = "pan_$i",
                    name = "网盘$i",
                    siteType = 3,
                    api = "csp_Pan${i}Guard",
                    capability = "netdisk",
                    searchable = true,
                ),
            )
        }

        // Empty list returns empty (strict empty-shell)
        assertTrue(SearchSiteCandidatePlanner.planSearchSites(emptyList()).isEmpty())

        // Planned list drops DouDou/config/notice/live noise and keeps >12 real sites (all 22!)
        val planned = SearchSiteCandidatePlanner.planSearchSites(sites, maxSites = 26)
        assertEquals(22, planned.size)
        assertTrue(planned.none { it.key in setOf("douban", "mdrive", "huya", "notice") })
        // Flagship drama and netdisk sites are interleaved early for fast first-second hits
        assertTrue(planned.take(8).any { it.key == "drama_1" })
        assertTrue(planned.take(8).any { it.key == "pan_1" })

        // Merge + cover backfill + source filter counts
        val hitsA = listOf(
            VodItem(vodId = "1", vodName = "庆余年", vodPic = "https://img.test/qyn.jpg", siteKey = "drama_1", siteName = "📔厂长┃不卡"),
            VodItem(vodId = "2", vodName = "庆余年 第二季", vodPic = "https://img.test/qyn2.jpg", siteKey = "drama_1", siteName = "📔厂长┃不卡"),
        )
        val hitsB = listOf(
            VodItem(vodId = "nd1", vodName = "庆余年", vodPic = "", siteKey = "pan_1", siteName = "👽玩偶哥哥┃4K弹幕"),
        )
        val merged = SearchSiteCandidatePlanner.mergeAndRankSearchResults(hitsA, hitsB, "庆余年")
        assertEquals(3, merged.size)
        // Missing cover on netdisk hit gets backfilled from sibling VOD hit
        val netdiskHit = merged.first { it.siteKey == "pan_1" }
        assertEquals("https://img.test/qyn.jpg", netdiskHit.vodPic)

        val options = SearchSiteCandidatePlanner.computeSiteHitCounts(merged)
        assertEquals(2, options.size)
        assertEquals("drama_1", options[0].siteKey)
        assertEquals("厂长", options[0].displayName)
        assertEquals(2, options[0].count)
        assertEquals("pan_1", options[1].siteKey)
        assertEquals("玩偶哥哥", options[1].displayName)
        assertEquals(1, options[1].count)

        assertEquals(1, SearchSiteCandidatePlanner.filterResultsBySite(merged, "pan_1").size)
        assertEquals(3, SearchSiteCandidatePlanner.filterResultsBySite(merged, SearchSiteCandidatePlanner.ALL_SITES_KEY).size)
    }

    @Test
    fun apkUpdaterExpandsFastChinaMirrorsBeforeCfFallbackAndMeasuresTransferSpeed() {
        val urls = ApkUpdater.expandMirrorDownloadUrls(
            primaryUrl = "https://auvtv.bbroot.com/api/desktop/download/v1.5.3/AUV-v1.5.3-Android-Phone-Tablet-arm64.apk",
            explicitMirrors = listOf(
                "https://ghproxy.io/https://github.com/a1245582339/AUV-TV/releases/download/v1.5.3/AUV-v1.5.3-Android-Phone-Tablet-arm64.apk",
                "https://auvtv.bbroot.com/api/desktop/download/v1.5.3/AUV-v1.5.3-Android-Phone-Tablet-arm64.apk?proxy=1",
            ),
        )
        assertTrue(urls.isNotEmpty())
        val firstMirrorIdx = urls.indexOfFirst { it.startsWith("https://ghproxy.io/") }
        val directGhIdx = urls.indexOfFirst { it.startsWith("https://github.com/") }
        val firstCfProxyIdx = urls.indexOfFirst { it.contains("auvtv.bbroot.com") }
        assertTrue("ghproxy.io mirror must be present", firstMirrorIdx >= 0)
        assertTrue("gh-proxy.com mirror must be present ahead of CF fallback", urls.any { it.startsWith("https://gh-proxy.com/") })
        assertTrue("wget.la mirror must be present ahead of CF fallback", urls.any { it.startsWith("https://wget.la/") })
        assertEquals("https://gh-proxy.com/", ApkUpdater.chinaMirrorPrefixes.first())
        assertTrue("direct GitHub fallback must be present", directGhIdx > firstMirrorIdx)
        assertTrue("CF proxy fallback must come after fast mirrors", firstCfProxyIdx > directGhIdx)
        assertTrue(urls.any { it.contains("?proxy=1") })

        // Blended probe score must reward sustained body bandwidth over low-TTFB throttled proxies
        val fastMirrorScore = ApkUpdater.computeBlendedProbeScore(bytesRead = 256 * 1024L, totalElapsedMs = 860L, bodyElapsedMs = 60L)
        val slowMirrorScore = ApkUpdater.computeBlendedProbeScore(bytesRead = 256 * 1024L, totalElapsedMs = 4_120L, bodyElapsedMs = 4_000L)
        assertTrue("Fast high-bandwidth mirror ($fastMirrorScore) must outrank slow low-TTFB mirror ($slowMirrorScore)", fastMirrorScore > slowMirrorScore * 20)

        assertEquals(22307140L, ApkUpdater.parseContentRangeTotal("bytes 0-65535/22307140"))
        assertEquals(-1L, ApkUpdater.parseContentRangeTotal("bytes 0-65535/*"))
        assertTrue(ApkUpdater.isZipMagic(byteArrayOf(0x50, 0x4B, 0x03, 0x04, 0x00)))
        assertFalse(ApkUpdater.isZipMagic("<html>403</html>".toByteArray()))

        assertEquals("0 KB/s", ApkUpdater.formatDownloadSpeed(0L))
        assertEquals("512 KB/s", ApkUpdater.formatDownloadSpeed(512 * 1024L))
        assertEquals("2.5 MB/s", ApkUpdater.formatDownloadSpeed((2.5 * 1024 * 1024).toLong()))
        assertEquals("21.3 MB", ApkUpdater.formatByteSize(22307140L))

        var fakeNow = 1_000L
        val meter = TransferSpeedMeter(windowMs = 1_600L, nowMs = { fakeNow })
        meter.record(512 * 1024L)
        fakeNow += 500L
        meter.record(512 * 1024L)
        val bps = meter.bytesPerSecond()
        assertTrue("Expected ~2 MB/s, got $bps", bps in 1_800_000L..2_400_000L)
        fakeNow += 3_500L
        assertEquals(0L, meter.bytesPerSecond())
    }

    @Test
    fun mediaPlayerErrorCopyResolutionBadgeRecoveryAndLineHealthRules() {
        // 1. VOD vs Live format error wording
        val vodMsg = AuvMediaPlayer.formatFriendlyError(
            androidx.media3.common.PlaybackException.ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED,
            null,
            isLive = false,
        )
        assertTrue(vodMsg.contains("视频") && !vodMsg.contains("直播流"))
        val liveMsg = AuvMediaPlayer.formatFriendlyError(
            androidx.media3.common.PlaybackException.ERROR_CODE_PARSING_CONTAINER_UNSUPPORTED,
            null,
            isLive = true,
        )
        assertTrue(liveMsg.contains("直播") && !liveMsg.contains("媒体流"))

        // 2. Background-to-foreground recovery: already-ready or decoder error retries same stream once without MIME flip
        assertTrue(
            AuvMediaPlayer.shouldRetrySameStreamOnError(
                hasReachedReady = true,
                retriedSameStream = false,
                errorCode = androidx.media3.common.PlaybackException.ERROR_CODE_IO_UNSPECIFIED,
            ),
        )
        assertTrue(
            AuvMediaPlayer.shouldRetrySameStreamOnError(
                hasReachedReady = false,
                retriedSameStream = false,
                errorCode = androidx.media3.common.PlaybackException.ERROR_CODE_DECODING_FAILED,
            ),
        )
        assertFalse(
            AuvMediaPlayer.shouldRetrySameStreamOnError(
                hasReachedReady = true,
                retriedSameStream = true,
                errorCode = androidx.media3.common.PlaybackException.ERROR_CODE_IO_UNSPECIFIED,
            ),
        )

        // 3. Real decoded video resolution badge formatting
        assertEquals("4K · 3840×2160", AuvMediaPlayer.formatVideoResolutionBadge(3840, 2160))
        assertEquals("2K · 2560×1440", AuvMediaPlayer.formatVideoResolutionBadge(2560, 1440))
        assertEquals("1080P · 1920×1080", AuvMediaPlayer.formatVideoResolutionBadge(1920, 1080))
        assertEquals("720P · 1280×720", AuvMediaPlayer.formatVideoResolutionBadge(1280, 720))
        assertEquals("480P · 854×480", AuvMediaPlayer.formatVideoResolutionBadge(854, 480))
        assertEquals("4K 原画", AuvMediaPlayer.formatVideoResolutionBadge(0, 0, fallbackLabel = "4K 原画"))
        assertNull(AuvMediaPlayer.formatVideoResolutionBadge(0, 0, fallbackLabel = null))

        // 4. Playing line NEVER shows 不可用, and transient probe timeouts never falsely stamp 不可用
        val timedOutProbe = StreamProbeResult(alive = false, speedKbps = 0L, speedLabel = "不可用", error = "解析播放地址超时")
        val dead404Probe = StreamProbeResult(alive = false, speedKbps = 0L, speedLabel = "不可用", error = "HTTP 404")
        val fastProbe = StreamProbeResult(alive = true, speedKbps = 2048L, speedLabel = "2.0 MB/s")

        assertFalse(AuvMediaPlayer.shouldShowLineUnavailable(timedOutProbe, playbackFailed = false, isPlayingNow = false))
        assertEquals("热播 | 多线 · bf", AuvMediaPlayer.formatLinePillLabel("热播 | 多线 · bf", timedOutProbe))

        assertTrue(AuvMediaPlayer.shouldShowLineUnavailable(dead404Probe, playbackFailed = false, isPlayingNow = false))
        assertEquals("死链 · 不可用", AuvMediaPlayer.formatLinePillLabel("死链", dead404Probe))

        // Even if probe said 404 or prior failure, actively playing line MUST NOT show 不可用
        assertFalse(AuvMediaPlayer.shouldShowLineUnavailable(dead404Probe, playbackFailed = true, isPlayingNow = true))
        assertEquals("热播 | 多线 · bf", AuvMediaPlayer.formatLinePillLabel("热播 | 多线 · bf", dead404Probe, playbackFailed = true, isPlayingNow = true))
        assertEquals("量子 · ⚡ 2.0 MB/s", AuvMediaPlayer.formatLinePillLabel("量子", fastProbe, isPlayingNow = true))
    }

    @Test
    fun apkUpdaterSupportsIndependentAndroidTagsAndRejectsDesktopOnlyTags() {
        val androidManifest = LatestUpdateManifest(
            version = "1.5.6",
            tag = "android-v1.5.6",
            notes = "安卓独立更新",
        )
        val url = ApkUpdater.resolveAndroidArtifactUrl(
            manifest = androidManifest,
            endpointUrl = "https://auvtv.bbroot.com/api/desktop/latest.json?target=android",
            variantKey = "mobile-arm64",
        )
        assertEquals(
            "https://auvtv.bbroot.com/api/desktop/download/android-v1.5.6/AUV-v1.5.6-Android-Phone-Tablet-arm64.apk",
            url,
        )

        val mirrors = ApkUpdater.expandMirrorDownloadUrls(url)
        assertTrue(
            mirrors.contains(
                "https://ghproxy.io/https://github.com/a1245582339/AUV-TV/releases/download/android-v1.5.6/AUV-v1.5.6-Android-Phone-Tablet-arm64.apk",
            ),
        )

        // Desktop-only release tags must NEVER synthesize fake Android APK URLs
        val macOnlyManifest = LatestUpdateManifest(version = "1.5.7", tag = "macos-v1.5.7")
        assertEquals(
            "",
            ApkUpdater.resolveAndroidArtifactUrl(
                manifest = macOnlyManifest,
                endpointUrl = "https://auvtv.bbroot.com/api/desktop/latest.json",
                variantKey = "mobile-arm64",
            ),
        )
    }

    @Test
    fun posterFallbackResolverDistinguishesNetdiskBrandsFromStandardVod() {
        assertFalse(PosterFallbackResolver.hasUsablePosterUrl(""))
        assertFalse(PosterFallbackResolver.hasUsablePosterUrl("null"))
        assertFalse(PosterFallbackResolver.hasUsablePosterUrl("undefined"))
        assertTrue(PosterFallbackResolver.hasUsablePosterUrl("https://img.example.com/a.jpg"))

        assertEquals(
            PosterFallbackKind.QUARK,
            PosterFallbackResolver.resolve(siteName = "👽玩偶哥哥┃4K", vodRemarks = "夸克原画"),
        )
        assertEquals(
            PosterFallbackKind.UC,
            PosterFallbackResolver.resolve(siteName = "UC网盘资源"),
        )
        assertEquals(
            PosterFallbackKind.BAIDU,
            PosterFallbackResolver.resolve(siteName = "百度网盘合集"),
        )
        assertEquals(
            PosterFallbackKind.ALI,
            PosterFallbackResolver.resolve(siteName = "小纸条"),
        )
        assertEquals(
            PosterFallbackKind.PAN123,
            PosterFallbackResolver.resolve(siteName = "123云盘"),
        )
        assertEquals(
            PosterFallbackKind.GENERIC_NETDISK,
            PosterFallbackResolver.resolve(siteName = "💡聚剧┃四盘"),
        )
        assertEquals(
            PosterFallbackKind.GENERIC_NETDISK,
            PosterFallbackResolver.resolve(siteName = "资源站", siteCapability = "netdisk"),
        )
        assertEquals(
            PosterFallbackKind.AUV_APP,
            PosterFallbackResolver.resolve(siteName = "📔厂长┃不卡", vodName = "庆余年"),
        )
    }

    @Test
    fun netdiskSyncErrorFormatterClassifiesQuotaAuthCorruptedAndUnavailable() {
        val quotaNotice = NetdiskSyncErrorFormatter.classify(
            RuntimeException("[QUOTA_EXCEEDED:quark] 夸克网盘空间不足"),
            provider = "quark",
        )
        assertEquals(NetdiskSyncErrorKind.QUOTA_EXCEEDED, quotaNotice.kind)
        assertTrue(quotaNotice.message.contains("夸克网盘空间不足"))
        assertTrue(quotaNotice.message.contains("观看历史同步已不可用"))

        val aliQuota = NetdiskSyncErrorFormatter.classify(
            RuntimeException("阿里云盘请求失败 (HTTP 400): QuotaExhausted.Drive"),
            provider = "ali",
        )
        assertEquals(NetdiskSyncErrorKind.QUOTA_EXCEEDED, aliQuota.kind)
        assertTrue(aliQuota.message.contains("阿里云盘空间不足"))

        val baiduQuota = NetdiskSyncErrorFormatter.classify(
            RuntimeException("百度网盘上传返回错误 (31112): exceed quota"),
            provider = "baidu",
        )
        assertEquals(NetdiskSyncErrorKind.QUOTA_EXCEEDED, baiduQuota.kind)
        assertTrue(baiduQuota.message.contains("百度网盘空间不足"))

        val authNotice = NetdiskSyncErrorFormatter.classify(
            RuntimeException("[AUTH_REQUIRED:uc] UC 网盘登录已失效"),
            provider = "uc",
        )
        assertEquals(NetdiskSyncErrorKind.AUTH_EXPIRED, authNotice.kind)
        assertTrue(authNotice.message.contains("UC 网盘登录已失效"))

        val corruptNotice = NetdiskSyncErrorFormatter.classify(
            RuntimeException("数据解析失败: 网盘同步状态文件解析失败"),
            provider = "pan123",
        )
        assertEquals(NetdiskSyncErrorKind.CORRUPTED, corruptNotice.kind)
        assertTrue(corruptNotice.message.contains("123 云盘中的同步记录已损坏"))

        val netNotice = NetdiskSyncErrorFormatter.classify(
            RuntimeException("连接网盘超时，请稍后重试"),
            provider = "quark",
        )
        assertEquals(NetdiskSyncErrorKind.UNAVAILABLE, netNotice.kind)
        assertTrue(netNotice.message.contains("夸克网盘连接异常"))

        // 41008 is Quark's expired stoken error code, NOT quota exceeded
        assertFalse(NetdiskSyncErrorFormatter.isQuotaMessage("转存失败：分享的stoken过期 (41008)"))
        assertTrue(NetdiskSyncErrorFormatter.isShareTokenExpiredError("转存失败：分享的stoken过期"))
        val humanized = NetdiskSyncErrorFormatter.humanizePlaybackError("转存失败：分享的stoken过期")
        assertFalse("Humanized error must not expose raw stoken jargon", humanized.contains("stoken", ignoreCase = true))
        assertTrue(humanized.contains("分享链接已过期"))

        // 41011 is Quark/UC's dead share link error ("分享地址已失效"), NOT merely an expired stoken
        assertFalse(NetdiskSyncErrorFormatter.isShareTokenExpiredError("分享地址已失效 (41011)"))
        assertTrue(
            NetdiskSyncErrorFormatter.isShareDeadOrExpiredError(
                uniffi.auv_core_ffi.NativeCoreException.ShareDead("分享地址已失效")
            )
        )
        assertTrue(
            NetdiskSyncErrorFormatter.isShareDeadOrExpiredError(
                uniffi.auv_core_ffi.NativeCoreException.Failure("分享地址已失效 (41011)")
            )
        )
        assertTrue(
            NetdiskSyncErrorFormatter.isShareDeadOrExpiredError(
                uniffi.auv_core_ffi.NativeCoreException.Failure("转存失败：分享的stoken过期 (41008)")
            )
        )
        assertTrue(
            NetdiskSyncErrorFormatter.isShareDeadOrExpiredError(
                uniffi.auv_core_ffi.NativeCoreException.Failure("文件没有被分享 (41038)")
            )
        )
        assertFalse(
            NetdiskSyncErrorFormatter.isShareDeadOrExpiredError(
                uniffi.auv_core_ffi.NativeCoreException.AuthRequired("quark", "请先登录夸克网盘")
            )
        )
        assertFalse(
            NetdiskSyncErrorFormatter.isShareDeadOrExpiredError(
                RuntimeException("夸克网盘空间不足 (32003)")
            )
        )
        val deadHumanized = NetdiskSyncErrorFormatter.humanizePlaybackError("分享地址已失效 (41011)")
        assertTrue("Dead share should humanize to 分享链接已失效, got: $deadHumanized", deadHumanized.contains("分享链接已失效"))

        // Official website & in-app docs WebView URLs + Netdisk brand badge mapping
        assertEquals("https://docs.auvtv.ccwu.cc", AuvOfficialLinks.OFFICIAL_WEBSITE_URL)
        assertEquals("https://docs.auvtv.ccwu.cc/privacy?embed=1", AuvOfficialLinks.PRIVACY_POLICY_EMBED_URL)
        assertEquals("https://docs.auvtv.ccwu.cc/about?embed=1", AuvOfficialLinks.ABOUT_US_EMBED_URL)
        assertEquals(PosterFallbackKind.QUARK, AuvOfficialLinks.toFallbackKind(SyncDriveProvider.QUARK))
        assertEquals(PosterFallbackKind.UC, AuvOfficialLinks.toFallbackKind(SyncDriveProvider.UC))
        assertEquals(PosterFallbackKind.BAIDU, AuvOfficialLinks.toFallbackKind(SyncDriveProvider.BAIDU))
        assertEquals(PosterFallbackKind.ALI, AuvOfficialLinks.toFallbackKind(SyncDriveProvider.ALI))
        assertEquals(PosterFallbackKind.PAN123, AuvOfficialLinks.toFallbackKind(SyncDriveProvider.PAN123))
    }

    @Test
    fun watchHistorySanitizerEliminatesDuplicateIdsAndFollowKeys() {
        fun sampleHistory(
            id: String,
            vodName: String,
            updatedAtMs: Long,
            siteKey: String = "wogg",
            vodId: String = "ndshare_123",
            normKey: String = "",
        ) = WatchHistoryItem(
            id = id,
            vodId = vodId,
            vodName = vodName,
            vodPic = "",
            siteKey = siteKey,
            siteName = "玩偶哥哥",
            lineIndex = 0,
            lineName = "夸克原画",
            episodeIndex = 0,
            episodeName = "第01集",
            positionMs = 60_000L,
            durationMs = 2_400_000L,
            updatedAtMs = updatedAtMs,
            normKey = normKey,
        )

        // Two distinct seasons from the same netdisk share carry the exact same `siteKey::vodId` id,
        // plus an older duplicate of Season 1 and two blank-id entries.
        val raw = listOf(
            sampleHistory(id = "wogg::ndshare_123", vodName = "洛基 第一季", updatedAtMs = 1000L),
            sampleHistory(id = "wogg::ndshare_123", vodName = "洛基 第二季", updatedAtMs = 3000L),
            sampleHistory(id = "wogg::ndshare_123", vodName = "洛基 第一季 [4K]", updatedAtMs = 2000L),
            sampleHistory(id = "", vodName = "???", updatedAtMs = 1500L, siteKey = "", vodId = "", normKey = ""),
            sampleHistory(id = "", vodName = "!!!", updatedAtMs = 1400L, siteKey = "", vodId = "", normKey = ""),
        )

        val clean = AndroidSecretStore.sanitizeWatchHistoryItems(raw)
        // Season 1 duplicate collapsed to newer 2000L; Season 2 + Season 1 + 2 symbol-only items all kept
        assertEquals(4, clean.size)
        // Newest-first ordering
        assertEquals("洛基 第二季", clean[0].vodName)
        assertEquals("洛基 第一季 [4K]", clean[1].vodName)
        // Strictly unique, non-blank Compose keys across every single retained item
        val ids = clean.map { it.id }
        assertTrue(ids.all { it.isNotBlank() })
        assertEquals(ids.size, ids.toSet().size)
        // Distinct seasons sharing siteKey::vodId are both preserved with disambiguated IDs
        assertEquals("wogg::ndshare_123", clean[0].id)
        assertTrue(clean[1].id.startsWith("wogg::ndshare_123::"))

        // Followed series deduplication guarantees unique non-blank normKey
        val rawFollows = listOf(
            FollowedSeriesItem(normKey = "", title = "庆余年 第二季", latestEpisodeCount = 12, updatedAt = 100L),
            FollowedSeriesItem(normKey = "庆余年第二季", title = "庆余年 第二季 [4K]", latestEpisodeCount = 18, updatedAt = 200L),
            FollowedSeriesItem(normKey = "", title = "   ", latestEpisodeCount = 1, updatedAt = 300L),
        )
        val cleanFollows = AndroidSecretStore.sanitizeFollowedSeriesItems(rawFollows)
        assertEquals(1, cleanFollows.size)
        assertEquals(18, cleanFollows.first().latestEpisodeCount)
        assertEquals("庆余年第二季", cleanFollows.first().normKey)
    }

    @Test
    fun streamingSearchMergeStrictlyAppendsAndNeverPrependsBeforeExistingItems() {
        // First site responds with a partial match without cover (lower score)
        val firstBatch = listOf(
            VodItem(vodId = "1", vodName = "庆余年 幕后花絮", vodPic = "", siteKey = "site_a", siteName = "片源A"),
            VodItem(vodId = "2", vodName = "庆余年 第二季", vodPic = "https://img.test/s2.jpg", siteKey = "site_a", siteName = "片源A"),
        )
        // Second site responds later with exact title match + cover (higher score!)
        val secondBatch = listOf(
            VodItem(vodId = "3", vodName = "庆余年 番外", vodPic = "", siteKey = "site_b", siteName = "片源B"),
            VodItem(vodId = "4", vodName = "庆余年", vodPic = "https://img.test/exact.jpg", siteKey = "site_b", siteName = "片源B"),
            VodItem(vodId = "5", vodName = "庆余年 幕后花絮", vodPic = "https://img.test/bonus.jpg", siteKey = "site_b", siteName = "片源B"),
        )

        val merged = SearchSiteCandidatePlanner.mergeAndRankSearchResults(firstBatch, secondBatch, "庆余年")
        assertEquals(5, merged.size)
        // Existing items stay strictly locked at indices 0 and 1 (NEVER prepended or moved!)
        assertEquals("1", merged[0].vodId)
        assertEquals("2", merged[1].vodId)
        // Missing cover on existing[0] backfilled in-place without changing its index
        assertEquals("https://img.test/bonus.jpg", merged[0].vodPic)
        // Incoming batch is ranked internally (exact match "4" first among incoming) and appended at tail
        assertEquals("4", merged[2].vodId)
        assertTrue(setOf("3", "5") == setOf(merged[3].vodId, merged[4].vodId))

        // Site filter chips also preserve first-seen order (site_a before site_b even though site_b has more hits!)
        val siteOptions = SearchSiteCandidatePlanner.computeSiteHitCounts(merged)
        assertEquals(listOf("site_a", "site_b"), siteOptions.map { it.siteKey })
        assertEquals(listOf(2, 3), siteOptions.map { it.count })
    }

    @Test
    fun syncAndLocalHistoryPreserveEpisodeUrlAndLineSiteKeyWithLegacyBackwardCompat() {
        val localItem = WatchHistoryItem(
            id = "fy::42",
            vodId = "42",
            vodName = "梦响年代",
            vodPic = "https://img.test/poster.jpg",
            siteKey = "fy",
            siteName = "风云",
            lineSiteKey = "fy_cdn",
            lineIndex = 1,
            lineName = "极速",
            episodeIndex = 1,
            episodeName = "第02集",
            episodeUrl = "https://cdn.example.com/ep02.m3u8",
            positionMs = 615_000L,
            durationMs = 2_700_000L,
            updatedAtMs = 1_735_200_000_000L,
            normKey = "梦响年代",
        )
        val encodedLocal = json.encodeToString(localItem)
        val decodedLocal = json.decodeFromString<WatchHistoryItem>(encodedLocal)
        assertEquals("fy", decodedLocal.siteKey)
        assertEquals("fy_cdn", decodedLocal.lineSiteKey)
        assertEquals("https://cdn.example.com/ep02.m3u8", decodedLocal.episodeUrl)
        assertEquals(615_000L, decodedLocal.positionMs)

        // Legacy synced history JSON without episodeUrl / lineSiteKey still decodes safely
        val legacySyncJson = """
            {
              "normKey": "梦响年代",
              "title": "梦响年代",
              "siteKey": "fy",
              "siteName": "风云",
              "vodId": "42",
              "lineIndex": 1,
              "lineName": "极速",
              "episodeIndex": 1,
              "episodeName": "第02集",
              "positionSec": 615,
              "durationSec": 2700,
              "updatedAt": 1735200000000,
              "deleted": false
            }
        """.trimIndent()
        val decodedLegacy = json.decodeFromString<SyncedHistoryItem>(legacySyncJson)
        assertEquals("", decodedLegacy.episodeUrl)
        assertEquals("", decodedLegacy.lineSiteKey)
        assertEquals(615.0, decodedLegacy.positionSec, 0.01)

        // Modern synced history JSON carries episodeUrl + lineSiteKey
        val modernSync = decodedLegacy.copy(
            episodeUrl = "https://cdn.example.com/ep02.m3u8",
            lineSiteKey = "fy_cdn",
        )
        val roundTripped = json.decodeFromString<SyncedHistoryItem>(json.encodeToString(modernSync))
        assertEquals("https://cdn.example.com/ep02.m3u8", roundTripped.episodeUrl)
        assertEquals("fy_cdn", roundTripped.lineSiteKey)
    }

    @Test
    fun scheduledAutoUpdateCheckEnforcesTwoDayCooldown() {
        val now = 1_750_000_000_000L
        assertEquals(2L * 24 * 60 * 60 * 1000L, ApkUpdater.AUTO_UPDATE_CHECK_INTERVAL_MS)

        // Never checked + auto-check ON -> due
        assertTrue(ApkUpdater.shouldRunScheduledAutoCheck(autoCheckEnabled = true, lastCheckedAtMs = 0L, nowMs = now))
        // Checked 1 hour ago -> blocked
        assertFalse(ApkUpdater.shouldRunScheduledAutoCheck(true, now - 3_600_000L, now))
        // Checked 24 hours ago -> still blocked (< 48h)
        assertFalse(ApkUpdater.shouldRunScheduledAutoCheck(true, now - 24L * 3_600_000L, now))
        // Checked 47h 59m ago -> still blocked
        assertFalse(ApkUpdater.shouldRunScheduledAutoCheck(true, now - ApkUpdater.AUTO_UPDATE_CHECK_INTERVAL_MS + 60_000L, now))
        // Checked exactly 48 hours ago -> due
        assertTrue(ApkUpdater.shouldRunScheduledAutoCheck(true, now - ApkUpdater.AUTO_UPDATE_CHECK_INTERVAL_MS, now))
        // Auto-check disabled -> never due
        assertFalse(ApkUpdater.shouldRunScheduledAutoCheck(false, 0L, now))
        assertFalse(ApkUpdater.shouldRunScheduledAutoCheck(false, now - ApkUpdater.AUTO_UPDATE_CHECK_INTERVAL_MS * 3, now))
    }

    @Test
    fun externalSubtitleResolutionAndTrackLabelFormatting() {
        assertEquals(
            androidx.media3.common.MimeTypes.APPLICATION_SUBRIP,
            AuvMediaPlayer.resolveSubtitleMimeType("srt", "https://cdn.example.com/a.srt", "中文字幕"),
        )
        assertEquals(
            androidx.media3.common.MimeTypes.TEXT_SSA,
            AuvMediaPlayer.resolveSubtitleMimeType(null, "https://cdn.example.com/a.ass?token=1", "特效"),
        )
        assertEquals(
            androidx.media3.common.MimeTypes.TEXT_VTT,
            AuvMediaPlayer.resolveSubtitleMimeType("vtt", "https://cdn.example.com/sub", "VTT"),
        )

        val audioLbl = AuvMediaPlayer.formatAudioTrackLabel(
            rawLabel = null,
            rawLang = "zh-CN",
            sampleMimeType = androidx.media3.common.MimeTypes.AUDIO_E_AC3,
            channelCount = 6,
            index = 0,
        )
        assertEquals("简体中文 · EAC3 5.1", audioLbl)

        val subLbl = AuvMediaPlayer.formatSubtitleTrackLabel(
            rawLabel = "中英双语",
            rawLang = "zh-Hans",
            sampleMimeType = androidx.media3.common.MimeTypes.TEXT_SSA,
            isExternal = true,
            index = 0,
        )
        assertEquals("外挂 · 中英双语 (ASS)", subLbl)

        val streamJson = """
            {
              "streamUrl": "http://127.0.0.1:8080/proxy?url=test",
              "rawUrl": "https://cdn.example.com/movie.mkv",
              "upstreamHost": "夸父云盘",
              "format": "mkv",
              "subtitles": [
                {"url": "http://127.0.0.1:8080/proxy?url=sub", "name": "中英双语.ass", "lang": "zh-Hans", "format": "ass"}
              ]
            }
        """.trimIndent()
        val parsed = json.decodeFromString<ResolvedStream>(streamJson)
        assertEquals(1, parsed.subtitles.size)
        assertEquals("中英双语.ass", parsed.subtitles[0].name)
        assertEquals("ass", parsed.subtitles[0].format)
    }

    @Test
    fun removeWatchHistoryItemSoftDeletesOnlyTargetWithNewerTombstone() {
        val raw = listOf(
            WatchHistoryItem(
                id = "site_a::101",
                vodId = "101",
                vodName = "庆余年 第二季",
                vodPic = "",
                siteKey = "site_a",
                siteName = "极速源",
                lineIndex = 0,
                lineName = "主线",
                episodeIndex = 2,
                episodeName = "第03集",
                positionMs = 120_000L,
                durationMs = 2_400_000L,
                updatedAtMs = 5_000L,
            ),
            WatchHistoryItem(
                id = "site_b::202",
                vodId = "202",
                vodName = "唐朝诡事录之西行",
                vodPic = "",
                siteKey = "site_b",
                siteName = "高清源",
                lineIndex = 0,
                lineName = "蓝光",
                episodeIndex = 7,
                episodeName = "第08集",
                positionMs = 300_000L,
                durationMs = 2_600_000L,
                updatedAtMs = 6_000L,
            ),
        )

        val afterRaw = AndroidSecretStore.removeWatchHistoryItemFromRaw(
            rawItems = raw,
            itemId = "site_a::101",
            siteKey = "site_a",
            vodId = "101",
            vodName = "庆余年 第二季",
            nowMs = 4_000L, // Even if local clock is slightly behind, tombstone must beat old updatedAtMs
        )

        val active = afterRaw.filter { !it.deleted }
        assertEquals(1, active.size)
        assertEquals("site_b::202", active.first().id)

        val deletedEntry = afterRaw.first { it.id == "site_a::101" }
        assertTrue(deletedEntry.deleted)
        assertTrue(deletedEntry.updatedAtMs > 5_000L)
        assertEquals("庆余年第二季", deletedEntry.normKey)
    }

    @Test
    fun vodSkipPolicyIsolatesPerResourceAndGuardsIntroOutroBounds() {
        val s2a = VodSkipPolicy.resolveKey("site_a", "101", "庆余年 第二季 [4K HDR]")
        val s2b = VodSkipPolicy.resolveKey("site_b", "999", "庆余年 第二季 (2024)")
        val s1 = VodSkipPolicy.resolveKey("site_a", "100", "庆余年 第一季")
        assertEquals(s2a, s2b)
        assertTrue(s2a != s1)
        assertEquals("vod::site_x::42", VodSkipPolicy.resolveKey("site_x", "42", ""))

        assertEquals(0, VodSkipPolicy.clampSec(-10))
        assertEquals(VodSkipPolicy.MAX_SKIP_SEC, VodSkipPolicy.clampSec(9999))

        assertEquals(90_000L, VodSkipPolicy.resolveStartPositionMs(0L, 90, 2_700_000L))
        assertEquals(340_000L, VodSkipPolicy.resolveStartPositionMs(340_000L, 90, 2_700_000L))
        assertEquals(0L, VodSkipPolicy.resolveStartPositionMs(0L, 90, 80_000L))

        assertTrue(
            VodSkipPolicy.shouldAutoSkipOutro(
                outroSec = 120,
                introSec = 90,
                positionMs = 2_585_000L,
                durationMs = 2_700_000L,
                hasNextEpisode = true,
            ),
        )
        assertFalse(
            VodSkipPolicy.shouldAutoSkipOutro(
                outroSec = 120,
                introSec = 90,
                positionMs = 2_585_000L,
                durationMs = 2_700_000L,
                hasNextEpisode = false,
            ),
        )
        assertFalse(
            VodSkipPolicy.shouldAutoSkipOutro(
                outroSec = 120,
                introSec = 90,
                positionMs = 40_000L,
                durationMs = 2_700_000L,
                hasNextEpisode = true,
            ),
        )
        assertEquals("1:42", VodSkipPolicy.formatBadgeLabel(102))
        assertEquals("90秒", VodSkipPolicy.formatBadgeLabel(90))
        assertEquals("关闭", VodSkipPolicy.formatBadgeLabel(0))
    }

    @Test
    fun coverflowMathProvidesSymmetricCurvedSlotsAndElevatedPerCardAngledFoldDown() {
        // Circular wraparound across 7 slides
        assertEquals(0, CoverflowMath.circularOffset(0, 0, 7))
        assertEquals(1, CoverflowMath.circularOffset(1, 0, 7))
        assertEquals(-1, CoverflowMath.circularOffset(6, 0, 7))
        assertEquals(-2, CoverflowMath.circularOffset(5, 0, 7))
        assertEquals(2, CoverflowMath.circularOffset(2, 0, 7))

        val center = CoverflowMath.resolveSlotPose(0, fiveCardMode = true, spreadX1Dp = 168f, spreadX2Dp = 302f)
        val left1 = CoverflowMath.resolveSlotPose(-1, fiveCardMode = true, spreadX1Dp = 168f, spreadX2Dp = 302f)
        val right1 = CoverflowMath.resolveSlotPose(1, fiveCardMode = true, spreadX1Dp = 168f, spreadX2Dp = 302f)
        val left2 = CoverflowMath.resolveSlotPose(-2, fiveCardMode = true, spreadX1Dp = 168f, spreadX2Dp = 302f)
        val right2 = CoverflowMath.resolveSlotPose(2, fiveCardMode = true, spreadX1Dp = 168f, spreadX2Dp = 302f)

        // Distinct per-card hinge angles aligned symmetrically with curved slots
        assertEquals(0f, center.hingeRollDeg)
        assertEquals(-left1.hingeRollDeg, right1.hingeRollDeg)
        assertEquals(-left2.hingeRollDeg, right2.hingeRollDeg)
        assertTrue(left2.hingeRollDeg > left1.hingeRollDeg && left1.hingeRollDeg > 0f)
        assertEquals(-left1.rotationYDeg, right1.rotationYDeg)
        assertEquals(-left2.rotationYDeg, right2.rotationYDeg)

        // Mid-flight entrance frame: positive face-up pitch, elevated negative Y swing, distinct angled axes
        val midCenter = CoverflowMath.evaluateEntranceFrame(
            baseTxPx = 0f,
            baseTyPx = 0f,
            baseScale = center.scale,
            baseRotationYDeg = center.rotationYDeg,
            baseHingeRollDeg = center.hingeRollDeg,
            baseAlpha = center.alpha,
            cardHeightPx = 372f,
            easedProgress = 0.4f,
        )
        val midLeft2 = CoverflowMath.evaluateEntranceFrame(
            baseTxPx = -302f,
            baseTyPx = 24f,
            baseScale = left2.scale,
            baseRotationYDeg = left2.rotationYDeg,
            baseHingeRollDeg = left2.hingeRollDeg,
            baseAlpha = left2.alpha,
            cardHeightPx = 372f,
            easedProgress = 0.4f,
        )
        assertTrue(midCenter.rotationXDeg > 30f) // Face-up positive pitch
        assertTrue(midCenter.translationYPx < -100f) // Elevated overhead swing
        assertEquals(0f, midCenter.rotationZDeg)
        assertTrue(midLeft2.rotationZDeg > 5f) // Outer left card tilts around steeper angled axis
        assertTrue(midLeft2.translationXPx < -302f) // Sweeps inward from upper-left arc

        // Settled frame collapses identically to resting pose (zero jump/bounce)
        val settled = CoverflowMath.evaluateEntranceFrame(
            baseTxPx = -302f,
            baseTyPx = 24f,
            baseScale = left2.scale,
            baseRotationYDeg = left2.rotationYDeg,
            baseHingeRollDeg = left2.hingeRollDeg,
            baseAlpha = left2.alpha,
            cardHeightPx = 372f,
            easedProgress = 1f,
        )
        assertEquals(-302f, settled.translationXPx)
        assertEquals(24f, settled.translationYPx)
        assertEquals(left2.scale, settled.scale)
        assertEquals(0f, settled.rotationXDeg)
        assertEquals(left2.rotationYDeg, settled.rotationYDeg)
        assertEquals(0f, settled.rotationZDeg)
        assertEquals(left2.alpha, settled.alpha)

        assertEquals("新片", CoverflowMath.cleanCaptionRemark("豆瓣 8.9 · 新片", "8.9"))
    }

    @Test
    fun decodesAiSmartSearchResultAndLanAiSearchStatusFromRustJson() {
        val json = kotlinx.serialization.json.Json { ignoreUnknownKeys = true }
        val aiPayload = """
            {
              "summary": "为你匹配到时间循环悬疑剧",
              "hasMore": false,
              "model": "deepseek-v4-pro",
              "latencyMs": 640,
              "candidates": [
                {
                  "title": "开端",
                  "year": "2022",
                  "category": "剧集",
                  "reason": "公交车爆炸时间循环",
                  "poster": "https://img9.doubanio.com/view/photo/s_ratio_poster/public/p2767903352.jpg",
                  "score": "7.9"
                }
              ]
            }
        """.trimIndent()
        val parsed = json.decodeFromString<AiSmartSearchResult>(aiPayload)
        assertEquals("deepseek-v4-pro", parsed.model)
        assertEquals(false, parsed.hasMore)
        assertEquals(1, parsed.candidates.size)
        assertEquals("开端", parsed.candidates.first().title)
        assertEquals("2022", parsed.candidates.first().year)
        assertEquals("7.9", parsed.candidates.first().score)
        assertTrue(parsed.candidates.first().poster.contains("doubanio.com"))

        // Verify expanded flagship presets
        assertEquals("deepseek-v4-pro", AiProviderPresetOption.DEEPSEEK.defaultModel)
        assertEquals("gpt-6.3-astra", AiProviderPresetOption.OPENAI.defaultModel)
        assertEquals("gemini-3.1-pro-preview", AiProviderPresetOption.GEMINI.defaultModel)
        assertEquals("claude-opus-5-6", AiProviderPresetOption.ANTHROPIC.defaultModel)
        assertEquals("grok-4.7", AiProviderPresetOption.XAI.defaultModel)
        assertEquals("kimi-k3.1-pro", AiProviderPresetOption.KIMI.defaultModel)
        assertEquals("glm-5.3", AiProviderPresetOption.ZHIPU.defaultModel)
        assertEquals(9, MAX_AI_DISCOVER_BATCH_SIZE)
        assertTrue(AiProviderPresetOption.entries.size >= 15)

        val lanStatus = LanAiSearchStatus(
            seq = 2L,
            phase = "ready",
            prompt = "公交车循环剧",
            summary = parsed.summary,
            hasMore = false,
            noMoreNotice = true,
            selectedTitle = "开端",
            candidates = listOf(
                LanAiSearchCandidateView(
                    title = "开端",
                    year = "2022",
                    category = "剧集",
                    reason = "公交车爆炸时间循环",
                ),
            ),
        )
        val roundTrip = json.decodeFromString(
            LanAiSearchStatus.serializer(),
            json.encodeToString(LanAiSearchStatus.serializer(), lanStatus),
        )
        assertEquals(2L, roundTrip.seq)
        assertEquals("ready", roundTrip.phase)
        assertEquals(false, roundTrip.hasMore)
        assertEquals(true, roundTrip.noMoreNotice)
        assertEquals("开端", roundTrip.selectedTitle)
        assertEquals(1, roundTrip.candidates.size)
    }

    @Test
    fun coverflowContinuousPose_interpolatesSmoothlyAndWrapsShortestRingArc() {
        // Wrap-around from slide 6 -> slide 0 in a 7-card deck must advance +1f (to 7f), not rewind -6f
        assertEquals(7f, CoverflowMath.shortestTargetPosition(currentPosition = 6f, targetIndex = 0, total = 7), 0.0001f)
        // Reverse wrap-around from slide 0 -> slide 6 must step -1f
        assertEquals(-1f, CoverflowMath.shortestTargetPosition(currentPosition = 0f, targetIndex = 6, total = 7), 0.0001f)
        // Mid-flight rapid right tap from 6.4f -> target 1 advances +1.6f to 8.0f seamlessly
        assertEquals(8f, CoverflowMath.shortestTargetPosition(currentPosition = 6.4f, targetIndex = 1, total = 7), 0.0001f)

        assertEquals(0f, CoverflowMath.circularFractionalOffset(index = 0, activePosition = 7f, total = 7), 0.0001f)
        assertEquals(0.5f, CoverflowMath.circularFractionalOffset(index = 1, activePosition = 0.5f, total = 7), 0.0001f)
        assertEquals(-0.5f, CoverflowMath.circularFractionalOffset(index = 0, activePosition = 0.5f, total = 7), 0.0001f)

        val center = CoverflowMath.resolveContinuousPose(0f, fiveCardMode = true, spreadX1Dp = 172f, spreadX2Dp = 308f)
        assertEquals(0f, center.translationXDp, 0.001f)
        assertEquals(1f, center.scale, 0.001f)
        assertEquals(0f, center.rotationYDeg, 0.001f)
        assertEquals(1f, center.captionAlpha, 0.001f)

        val midRight = CoverflowMath.resolveContinuousPose(0.5f, fiveCardMode = true, spreadX1Dp = 172f, spreadX2Dp = 308f)
        assertEquals(86f, midRight.translationXDp, 0.001f)
        assertEquals(0.92f, midRight.scale, 0.001f)
        assertEquals(-7f, midRight.rotationYDeg, 0.001f)
        assertTrue(midRight.captionAlpha in 0.01f..0.15f)
    }

    @Test
    fun apkUpdateDownloadController_launchesInProcessWithoutServiceAndPreservesModalUpdateAcrossStates() = kotlinx.coroutines.runBlocking {
        val fakeCtx = java.lang.reflect.Proxy.newProxyInstance(
            android.content.Context::class.java.classLoader,
            arrayOf<Class<*>>()
        ) { _, _, _ -> null }
        // Use a minimal Context subclass so startDownload runs cleanly on JVM without Robolectric
        val stubContext = object : android.content.ContextWrapper(null) {
            override fun getApplicationContext(): android.content.Context = this
            override fun getSystemService(name: String): Any? = null
        }
        assertNotNull(fakeCtx)

        val tempApk = java.io.File.createTempFile("auv_tv_upd_test_", ".apk")
        tempApk.writeBytes(ByteArray(4096) { 0x50 })

        ApkUpdateDownloadController.skipForegroundServiceForTest = true
        try {
            val upd = AvailableApkUpdate(
                version = "1.5.47",
                notes = "修复电视端应用内更新弹窗进度与安装引导",
                downloadUrl = "https://github.com/a1245582339/AUV-TV/releases/download/android-v1.5.47/AUV-v1.5.47-AndroidTV-64bit-arm64.apk",
            )

            // 1) In-process download starts immediately and transitions Downloading -> ReadyToInstall without Service.onStartCommand
            val progressGate = kotlinx.coroutines.CompletableDeferred<Unit>()
            val finishGate = kotlinx.coroutines.CompletableDeferred<Unit>()
            ApkUpdateDownloadController.downloadExecutorOverrideForTest = { _, onProgress ->
                onProgress(
                    ApkDownloadProgress(
                        fraction = 0.45f,
                        downloadedBytes = 14_000_000L,
                        totalBytes = 31_000_000L,
                        speedBytesPerSec = 5_200_000L,
                        stageLabel = "正在下载安装包",
                    ),
                )
                progressGate.complete(Unit)
                finishGate.await()
                tempApk
            }

            val sid1 = ApkUpdateDownloadController.startDownload(
                context = stubContext,
                update = upd,
                fileProviderAuthority = "com.auv.tv.fileprovider",
            )
            progressGate.await()

            val midState = ApkUpdateDownloadController.state.value
            assertTrue("Expected Downloading state, got $midState", midState is ApkUpdateDownloadState.Downloading)
            val downloading = midState as ApkUpdateDownloadState.Downloading
            assertEquals(sid1, downloading.sessionId)
            assertEquals("1.5.47", downloading.update?.version)
            assertEquals(0.45f, downloading.progress.fraction, 0.001f)

            finishGate.complete(Unit)
            val deadline1 = System.currentTimeMillis() + 2_000L
            while (ApkUpdateDownloadController.state.value !is ApkUpdateDownloadState.ReadyToInstall && System.currentTimeMillis() < deadline1) {
                kotlinx.coroutines.delay(15)
            }
            val ready = ApkUpdateDownloadController.state.value as ApkUpdateDownloadState.ReadyToInstall
            assertEquals(sid1, ready.sessionId)
            assertEquals(4096L, ready.apkSizeBytes)
            assertEquals("1.5.47", ready.update?.version)
            ApkUpdateDownloadController.consumeTerminalEvent(sid1)
            assertEquals(ApkUpdateDownloadState.Idle, ApkUpdateDownloadController.state.value)

            // 2) Failed download retains update reference and friendly error message until user explicitly closes or retries
            ApkUpdateDownloadController.downloadExecutorOverrideForTest = { _, _ -> null }
            val sid2 = ApkUpdateDownloadController.startDownload(
                context = stubContext,
                update = upd,
                fileProviderAuthority = "com.auv.tv.fileprovider",
            )
            val deadline2 = System.currentTimeMillis() + 2_000L
            while (ApkUpdateDownloadController.state.value !is ApkUpdateDownloadState.Failed && System.currentTimeMillis() < deadline2) {
                kotlinx.coroutines.delay(15)
            }
            val failed = ApkUpdateDownloadController.state.value as ApkUpdateDownloadState.Failed
            assertEquals(sid2, failed.sessionId)
            assertEquals("1.5.47", failed.update?.version)
            assertTrue(failed.message.contains("失败"))
            ApkUpdateDownloadController.cancelDownload(stubContext)
            assertEquals(ApkUpdateDownloadState.Idle, ApkUpdateDownloadController.state.value)
        } finally {
            ApkUpdateDownloadController.downloadExecutorOverrideForTest = null
            ApkUpdateDownloadController.skipForegroundServiceForTest = false
            tempApk.delete()
        }
    }
}
