package com.auv.core

import java.util.concurrent.atomic.AtomicInteger
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class SearchAndHotSearchTest {
    @Test
    fun searchHistoryDeduplicatesLatestFirstAndCapsAtMax() {
        val backing = LinkedHashMap<String, String>()
        val store = SearchHistoryStore(
            read = { backing[it] },
            write = { k, v -> backing[k] = v },
            max = 20,
        )

        assertEquals(emptyList<String>(), store.load())

        // Blank inputs are ignored
        assertEquals(emptyList<String>(), store.record("   "))

        // Records in latest-first order and collapses whitespace
        store.record("  三体  ")
        store.record("长安的   荔枝")
        store.record("Dune")
        assertEquals(listOf("Dune", "长安的 荔枝", "三体"), store.load())

        // Case-insensitive deduplication promotes existing term to front with latest casing
        store.record("dune")
        assertEquals(listOf("dune", "长安的 荔枝", "三体"), store.load())

        // Fill beyond 20 entries and verify cap + eviction of oldest
        for (i in 1..25) {
            store.record("剧集$i")
        }
        val capped = store.load()
        assertEquals(20, capped.size)
        assertEquals("剧集25", capped.first())
        assertEquals("剧集6", capped.last())
        assertFalse(capped.contains("三体"))

        // Remove single item & clear all
        store.remove("剧集25")
        assertEquals(19, store.load().size)
        assertEquals("剧集24", store.load().first())

        store.clear()
        assertEquals(emptyList<String>(), store.load())
    }

    @Test
    fun searchHistoryDecodeHandlesMalformedJsonAndDuplicates() {
        assertEquals(emptyList<String>(), SearchHistory.decode(null))
        assertEquals(emptyList<String>(), SearchHistory.decode("not-json"))
        val decoded = SearchHistory.decode("""["  A  ", "", "a", "B", "b", "C"]""", max = 2)
        assertEquals(listOf("A", "B"), decoded)
    }

    @Test
    fun parsesDoubanHotSubjectsAndInterleavesTvAndMovieLists() {
        val tvJson = """
            {
              "subjects": [
                {"id": "1", "title": "藏海传", "rate": "8.1"},
                {"id": "2", "title": "无尽的尽头", "rate": "8.4"},
                {"id": "3", "title": "   "}
              ]
            }
        """.trimIndent()
        val movieJson = """
            {
              "subjects": [
                {"id": "10", "title": "哪吒之魔童闹海", "rate": "8.5"},
                {"id": "11", "title": "[4K] 藏海传", "rate": "8.1"},
                {"id": "12", "title": "唐探1900", "rate": "6.7"}
              ]
            }
        """.trimIndent()

        val tv = HotSearchProvider.parseDoubanSubjectsJson(tvJson)
        val movie = HotSearchProvider.parseDoubanSubjectsJson(movieJson)
        assertEquals(listOf("藏海传", "无尽的尽头"), tv)
        assertEquals(listOf("哪吒之魔童闹海", "藏海传", "唐探1900"), movie)

        val merged = HotSearchProvider.mergeHotTerms(tv, movie, limit = 10)
        // Interleaved TV/Movie order with normalized deduplication ("藏海传" appears only once)
        assertEquals(listOf("藏海传", "哪吒之魔童闹海", "无尽的尽头", "唐探1900"), merged)
    }

    @Test
    fun extractsHotTermsFromSubscriptionExtAndFiltersNoiseFromHomeItems() {
        val sites = listOf(
            TvBoxSite(
                key = "cfg",
                name = "配置中心",
                capability = "config",
                ext = """{"hotWords": ["热播剧一", {"title": "热播剧二"}, {"word": "热播剧三"}, "热播剧四"]}""",
            ),
            TvBoxSite(
                key = "s2",
                name = "备用站",
                ext = """{"search": {"keywords": "热播剧五，热播剧二，https://spam.example.com"}}""",
            ),
        )
        val extTerms = HotSearchProvider.extractFromSubscriptionExt(sites)
        assertEquals(listOf("热播剧一", "热播剧二", "热播剧三", "热播剧四", "热播剧五"), extTerms)

        val homeItems = listOf(
            VodItem(vodName = "最新防失联公告请扫码"),
            VodItem(vodName = "[4K] 淮水竹亭 (2025)"),
            VodItem(vodName = "【热播】赴山海"),
            VodItem(vodName = "https://example.invalid/tv"),
            VodItem(vodName = "淮水竹亭"),
        )
        val fromHome = HotSearchProvider.extractFromVodItems(homeItems)
        assertEquals(listOf("淮水竹亭", "赴山海"), fromHome)
    }

    @Test
    fun hotSearchProviderPrefersSubscriptionThenDoubanWithCacheAndNoHardcodedFallback() = runBlocking {
        val cache = LinkedHashMap<String, String>()
        var clock = 1_000_000L
        val doubanCalls = AtomicInteger(0)
        val homeCalls = AtomicInteger(0)

        val provider = HotSearchProvider(
            readCache = { cache[it] },
            writeCache = { k, v -> cache[k] = v },
            nowMs = { clock },
            cacheTtlMs = 4 * 60 * 60 * 1000L,
            fetchDoubanJson = { mediaType ->
                doubanCalls.incrementAndGet()
                if (mediaType == "tv") {
                    """{"subjects":[{"title":"豆瓣剧A"},{"title":"豆瓣剧B"}]}"""
                } else {
                    """{"subjects":[{"title":"豆瓣电影A"},{"title":"豆瓣电影B"}]}"""
                }
            },
        )

        val subWithHome = TvBoxSubscription(
            sourceUrl = "https://sub.example.invalid/tv.json",
            sites = listOf(
                TvBoxSite(key = "notice", name = "公告", capability = "notice"),
                TvBoxSite(key = "pan", name = "聚合盘搜", api = "csp_PanSou"),
                TvBoxSite(key = "hot_site", name = "豆瓣热播", api = "csp_DouDou"),
            ),
        )

        // 1. Subscription spider homeContent succeeds -> used without hitting Douban directly
        val fromSub = provider.loadHotKeywords(
            subscription = subWithHome,
            peekSiteHome = { null },
            fetchSiteHome = { key ->
                homeCalls.incrementAndGet()
                assertEquals("hot_site", key)
                HomePayload(
                    recommend = listOf(
                        VodItem(vodName = "订阅剧一"),
                        VodItem(vodName = "订阅剧二"),
                        VodItem(vodName = "订阅剧三"),
                        VodItem(vodName = "订阅剧四"),
                    ),
                )
            },
        )
        assertEquals(listOf("订阅剧一", "订阅剧二", "订阅剧三", "订阅剧四"), fromSub)
        assertEquals(1, homeCalls.get())
        assertEquals(0, doubanCalls.get())

        // 2. Within TTL, cache hit avoids all network fetches
        clock += 60 * 60 * 1000L // +1h (< 4h TTL)
        val fromCache = provider.loadHotKeywords(
            subscription = subWithHome,
            peekSiteHome = { null },
            fetchSiteHome = {
                homeCalls.incrementAndGet()
                null
            },
        )
        assertEquals(fromSub, fromCache)
        assertEquals(1, homeCalls.get())
        assertEquals(0, doubanCalls.get())

        // 3. After TTL expires and subscription returns empty, falls back to Douban TV + Movie merge
        clock += 4 * 60 * 60 * 1000L // expired
        val fromDouban = provider.loadHotKeywords(
            subscription = subWithHome,
            peekSiteHome = { null },
            fetchSiteHome = { HomePayload() },
        )
        assertEquals(listOf("豆瓣剧A", "豆瓣电影A", "豆瓣剧B", "豆瓣电影B"), fromDouban)
        assertEquals(2, doubanCalls.get())

        // 4. Subscription URL change invalidates cache and refreshes for the new source
        val otherSub = TvBoxSubscription(
            sourceUrl = "https://other.example.invalid/tv.json",
            sites = listOf(
                TvBoxSite(
                    key = "s1",
                    name = "新站",
                    ext = """{"hotSearch": ["新站热一", "新站热二", "新站热三", "新站热四"]}""",
                ),
            ),
        )
        val fromOtherSub = provider.loadHotKeywords(
            subscription = otherSub,
            peekSiteHome = { null },
            fetchSiteHome = { null },
        )
        assertEquals(listOf("新站热一", "新站热二", "新站热三", "新站热四"), fromOtherSub)

        // 5. Offline after cache expiry degrades gracefully to stale previously-fetched live cache
        clock += 10 * 60 * 60 * 1000L
        val offlineWithStale = HotSearchProvider(
            readCache = { cache[it] },
            writeCache = { k, v -> cache[k] = v },
            nowMs = { clock },
            fetchDoubanJson = { null },
        ).loadHotKeywords(
            subscription = otherSub.copy(sites = emptyList()),
            peekSiteHome = { null },
            fetchSiteHome = { null },
        )
        assertEquals(fromOtherSub, offlineWithStale)

        // 6. Completely offline with no cache -> graceful empty list (never hardcoded fallback!)
        val offlineProvider = HotSearchProvider(
            readCache = { null },
            writeCache = { _, _ -> },
            fetchDoubanJson = { null },
        )
        val offline = offlineProvider.loadHotKeywords(
            subscription = null,
            peekSiteHome = { null },
            fetchSiteHome = { null },
        )
        assertEquals(emptyList<String>(), offline)
    }

    @Test
    fun hotSearchCleanTermStripsTagsPreservesValidTitlesAndRejectsSpam() {
        assertEquals("2012", HotSearchProvider.cleanTerm("2012"))
        assertEquals("1917", HotSearchProvider.cleanTerm("[4K] 1917 (2019)"))
        assertEquals("藏海传", HotSearchProvider.cleanTerm("【热播】藏海传（更新至20集）"))
        assertEquals("", HotSearchProvider.cleanTerm("https://pan.quark.cn/s/abc"))
        assertEquals("", HotSearchProvider.cleanTerm("公众号防失联公告"))
        assertEquals("", HotSearchProvider.cleanTerm("   ...   "))
    }

    @Test
    fun resolvesAllFiveNetdiskProviderAliases() {
        assertEquals(SyncDriveProvider.QUARK, NetdiskProviderResolver.resolve("quark"))
        assertEquals(SyncDriveProvider.QUARK, NetdiskProviderResolver.resolve("夸父"))
        assertEquals(SyncDriveProvider.UC, NetdiskProviderResolver.resolve("uc"))
        assertEquals(SyncDriveProvider.UC, NetdiskProviderResolver.resolve("优汐"))
        assertEquals(SyncDriveProvider.BAIDU, NetdiskProviderResolver.resolve("baidu"))
        assertEquals(SyncDriveProvider.BAIDU, NetdiskProviderResolver.resolve("嘟嘟"))
        assertEquals(SyncDriveProvider.ALI, NetdiskProviderResolver.resolve("aliyun"))
        assertEquals(SyncDriveProvider.ALI, NetdiskProviderResolver.resolve("阿狸"))
        assertEquals(SyncDriveProvider.PAN123, NetdiskProviderResolver.resolve("123"))
        assertEquals(SyncDriveProvider.PAN123, NetdiskProviderResolver.resolve("pan123"))
        assertTrue(NetdiskProviderResolver.resolve("123")!!.usesAccountPassword)
        assertEquals("pan123", NetdiskProviderResolver.canonicalKey("123"))
        assertEquals("百度网盘", NetdiskProviderResolver.displayName("baidu"))
        assertNull(NetdiskProviderResolver.resolve("unknown_site"))
    }

    @Test
    fun searchSuggestProviderParsesCleansDeduplicatesAndCaches() = runBlocking {
        var iqiyiCalls = 0
        var doubanCalls = 0
        val provider = SearchSuggestProvider(
            fetchIqiyiJson = {
                iqiyiCalls += 1
                """
                {
                  "code":"A00000",
                  "data":[
                    {"name":"庆余年第3季免费全集"},
                    {"name":"庆余年","presentation_element":{"tags":[{"name":"电视剧"}]}},
                    {"name":"庆余年第二季","presentation_element":{"tags":[{"name":"电视剧"}]}}
                  ]
                }
                """.trimIndent()
            },
            fetchDoubanJson = {
                doubanCalls += 1
                """
                {
                  "cards":[
                    {"target_type":"book","target":{"title":"庆余年原著","year":"2007"}},
                    {"target_type":"tv","target":{"title":"庆余年 第二季","year":"2024"}},
                    {"target_type":"tv","target":{"title":"庆余年 第三季","year":"2026"}}
                  ]
                }
                """.trimIndent()
            },
        )

        val first = provider.fetchSuggestions("庆余", history = listOf("庆余年第一季", "狂飙"), limit = 8)
        assertEquals(
            listOf("庆余年第一季", "庆余年", "庆余年第二季", "庆余年 第三季"),
            first.map { it.keyword },
        )
        assertEquals("历史", first[0].tag)
        assertEquals("电视剧", first[1].tag)
        assertEquals(1, iqiyiCalls)
        assertEquals(1, doubanCalls)

        // Second call within TTL hits memory cache without extra network requests
        val cached = provider.fetchSuggestions("庆余", history = listOf("庆余年第一季"), limit = 8)
        assertEquals(first.map { it.keyword }, cached.map { it.keyword })
        assertEquals(1, iqiyiCalls)
        assertEquals(1, doubanCalls)
    }
}
