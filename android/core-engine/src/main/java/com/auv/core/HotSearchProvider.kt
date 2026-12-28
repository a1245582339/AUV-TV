package com.auv.core

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import java.util.concurrent.TimeUnit

@Serializable
data class HotSearchCacheEntry(
    val sourceKey: String = "",
    val fetchedAtMs: Long = 0L,
    val terms: List<String> = emptyList(),
)

/**
 * Resolves live hot-search keywords without any hardcoded fallback list:
 * 1. Explicit hot-word fields carried in subscription site `ext` JSON.
 * 2. Trending/recommended titles from the subscription's spider `homeContent` (cached or live).
 * 3. Live Douban hot TV + Movie subjects merged in alternating order.
 * Results are cached for [cacheTtlMs] (default 4 hours) per subscription source.
 */
class HotSearchProvider(
    private val readCache: (String) -> String?,
    private val writeCache: (String, String) -> Unit,
    private val nowMs: () -> Long = { System.currentTimeMillis() },
    private val cacheTtlMs: Long = DEFAULT_CACHE_TTL_MS,
    private val fetchDoubanJson: suspend (mediaType: String) -> String? = { mediaType ->
        fetchDoubanHotSubjectsJson(mediaType)
    },
) {
    fun peekCached(sourceKey: String, limit: Int = DEFAULT_LIMIT): List<String> {
        val entry = readCacheEntry() ?: return emptyList()
        if (entry.terms.isEmpty()) return emptyList()
        if (entry.sourceKey != sourceKey) return emptyList()
        return entry.terms.take(limit)
    }

    suspend fun loadHotKeywords(
        subscription: TvBoxSubscription?,
        peekSiteHome: (String) -> HomePayload?,
        fetchSiteHome: suspend (String) -> HomePayload?,
        forceRefresh: Boolean = false,
        limit: Int = DEFAULT_LIMIT,
    ): List<String> = withContext(Dispatchers.IO) {
        val sourceKey = subscriptionSourceKey(subscription)
        val cached = readCacheEntry()
        val now = nowMs()
        if (
            !forceRefresh &&
            cached != null &&
            cached.terms.isNotEmpty() &&
            cached.sourceKey == sourceKey &&
            (now - cached.fetchedAtMs) in 0L until cacheTtlMs
        ) {
            return@withContext cached.terms.take(limit)
        }

        // 1. Try subscription first (explicit hot words in site ext, then spider homeContent)
        val sites = subscription?.sites.orEmpty()
        if (sites.isNotEmpty()) {
            val extTerms = extractFromSubscriptionExt(sites, limit)
            if (extTerms.size >= MIN_SUBSCRIPTION_TERMS) {
                saveCacheEntry(sourceKey, extTerms)
                return@withContext extTerms
            }

            val candidates = selectCandidateHotSites(sites, maxSites = 2)
            for (site in candidates) {
                val cachedHome = runCatching { peekSiteHome(site.key) }.getOrNull()
                val homeTerms = extractFromVodItems(cachedHome?.recommend.orEmpty(), limit)
                val combined = mergeHotTerms(extTerms, homeTerms, limit = limit)
                if (combined.size >= MIN_SUBSCRIPTION_TERMS) {
                    saveCacheEntry(sourceKey, combined)
                    return@withContext combined
                }
            }

            for (site in candidates) {
                val liveHome = withTimeoutOrNull(SUBSCRIPTION_HOME_TIMEOUT_MS) {
                    runCatching { fetchSiteHome(site.key) }.getOrNull()
                }
                val homeTerms = extractFromVodItems(liveHome?.recommend.orEmpty(), limit)
                val combined = mergeHotTerms(extTerms, homeTerms, limit = limit)
                if (combined.size >= MIN_SUBSCRIPTION_TERMS) {
                    saveCacheEntry(sourceKey, combined)
                    return@withContext combined
                }
            }

            if (extTerms.isNotEmpty()) {
                val douban = fetchDoubanMerged(limit)
                val combined = mergeHotTerms(extTerms, douban, limit = limit)
                if (combined.isNotEmpty()) {
                    saveCacheEntry(sourceKey, combined)
                    return@withContext combined
                }
                saveCacheEntry(sourceKey, extTerms)
                return@withContext extTerms
            }
        }

        // 2. Fetch live Douban hot TV + Movie lists and interleave titles
        val doubanTerms = fetchDoubanMerged(limit)
        if (doubanTerms.isNotEmpty()) {
            saveCacheEntry(sourceKey, doubanTerms)
            return@withContext doubanTerms
        }

        // 3. Offline / transient error: reuse stale cached live data if available, otherwise empty
        if (cached != null && cached.terms.isNotEmpty()) {
            return@withContext cached.terms.take(limit)
        }
        emptyList()
    }

    private suspend fun fetchDoubanMerged(limit: Int): List<String> = coroutineScope {
        val tvDeferred = async {
            withTimeoutOrNull(DOUBAN_TIMEOUT_MS) {
                runCatching { fetchDoubanJson("tv") }.getOrNull()
            }?.let { parseDoubanSubjectsJson(it) }.orEmpty()
        }
        val movieDeferred = async {
            withTimeoutOrNull(DOUBAN_TIMEOUT_MS) {
                runCatching { fetchDoubanJson("movie") }.getOrNull()
            }?.let { parseDoubanSubjectsJson(it) }.orEmpty()
        }
        mergeHotTerms(tvDeferred.await(), movieDeferred.await(), limit = limit)
    }

    private fun readCacheEntry(): HotSearchCacheEntry? {
        val raw = runCatching { readCache(CACHE_KEY) }.getOrNull()
        if (raw.isNullOrBlank()) return null
        return runCatching { codec.decodeFromString<HotSearchCacheEntry>(raw) }.getOrNull()
    }

    private fun saveCacheEntry(sourceKey: String, terms: List<String>) {
        if (terms.isEmpty()) return
        val entry = HotSearchCacheEntry(
            sourceKey = sourceKey,
            fetchedAtMs = nowMs(),
            terms = terms,
        )
        runCatching { writeCache(CACHE_KEY, codec.encodeToString(entry)) }
    }

    companion object {
        const val CACHE_KEY = "hot_search_cache_v1"
        const val DEFAULT_CACHE_TTL_MS = 4 * 60 * 60 * 1000L
        const val DEFAULT_LIMIT = 16
        private const val MIN_SUBSCRIPTION_TERMS = 4
        private const val SUBSCRIPTION_HOME_TIMEOUT_MS = 4_500L
        private const val DOUBAN_TIMEOUT_MS = 8_000L
        private const val BROWSER_UA =
            "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"

        private val codec = Json {
            ignoreUnknownKeys = true
            isLenient = true
            encodeDefaults = true
        }

        private val httpClient: OkHttpClient by lazy {
            OkHttpClient.Builder()
                .dns(Ipv4FirstDns)
                .connectTimeout(6, TimeUnit.SECONDS)
                .readTimeout(8, TimeUnit.SECONDS)
                .followRedirects(true)
                .build()
        }

        private val LEADING_TAG_RE = Regex("""^(?:\[[^\]]*]|【[^】]*】|\([^)]*\)|（[^）]*）)\s*""")
        private val TRAILING_TAG_RE = Regex(
            """(?i)\s*(?:\[[^\]]*]|【[^】]*】|\((?:4k|1080p|720p|hd|bd|国语|粤语|双语|中字|完结|更新[^)]*|19\d{2}|20\d{2})\)|（(?:4k|1080p|720p|hd|bd|国语|粤语|双语|中字|完结|更新[^）]*|19\d{2}|20\d{2})）)$""",
        )
        private val WHITESPACE_RE = Regex("""\s+""")
        private val DELIMITER_RE = Regex("""[,，、;；|\n\r]+""")
        private val URL_RE = Regex("""(?i)https?://|www\.|\.(?:com|cn|net|org|tv|cc)\b""")

        private val HOT_EXT_KEYS = setOf(
            "hot",
            "hotsearch",
            "hot_search",
            "hotwords",
            "hot_words",
            "hotkeywords",
            "hot_keywords",
            "keywords",
            "suggest",
            "searchhot",
            "search_hot",
            "recommendwords",
            "recommend_words",
            "trending",
        )

        private val ITEM_TITLE_KEYS = listOf("title", "name", "word", "keyword", "vod_name", "text")

        private val NOTICE_NOISE_TOKENS = listOf(
            "公告",
            "公众号",
            "防失联",
            "扫码",
            "配置",
            "赞助",
            "打赏",
            "声明",
            "教程",
            "点我",
            "接口",
            "更新日志",
            "失效",
            "qq群",
            "微信",
            "免责",
            "通知",
            "豆瓣热播",
            "热门推荐",
            "网盘搜索",
        )

        private val HOT_SITE_MARKERS = listOf(
            "douban",
            "豆瓣",
            "hot",
            "热搜",
            "热播",
            "recommend",
            "推荐",
            "榜单",
        )

        fun subscriptionSourceKey(subscription: TvBoxSubscription?): String {
            if (subscription == null) return ""
            return subscription.normalizedUrl.trim().ifBlank { subscription.sourceUrl.trim() }
        }

        fun cleanTerm(raw: String): String {
            var s = WHITESPACE_RE.replace(raw.trim(), " ")
            if (s.isEmpty()) return ""
            // Strip decorative bracket tags wrapping metadata around titles
            repeat(3) {
                val strippedLead = LEADING_TAG_RE.replace(s, "").trim()
                val strippedTrail = TRAILING_TAG_RE.replace(strippedLead, "").trim()
                if (strippedTrail == s) return@repeat
                s = strippedTrail
            }
            s = s.trim()
            if (s.isEmpty() || s.length > 24) return ""
            if (URL_RE.containsMatchIn(s)) return ""
            val lower = s.lowercase()
            if (NOTICE_NOISE_TOKENS.any { lower.contains(it) }) return ""
            // Require at least one letter, digit, or CJK character
            if (!s.any { it.isLetterOrDigit() }) return ""
            return s
        }

        fun extractFromExtJson(ext: String?, limit: Int = DEFAULT_LIMIT): List<String> {
            val trimmed = ext?.trim().orEmpty()
            if (trimmed.isEmpty() || (!trimmed.startsWith("{") && !trimmed.startsWith("["))) {
                return emptyList()
            }
            val root = runCatching { codec.parseToJsonElement(trimmed) }.getOrNull() ?: return emptyList()
            val rawTerms = ArrayList<String>()
            collectHotTermsFromElement(root, inHotField = false, out = rawTerms)
            return deduplicateTerms(rawTerms, limit)
        }

        fun extractFromSubscriptionExt(sites: List<TvBoxSite>, limit: Int = DEFAULT_LIMIT): List<String> {
            if (sites.isEmpty()) return emptyList()
            val collected = ArrayList<String>()
            for (site in sites) {
                val ext = site.ext ?: continue
                if (ext.isBlank()) continue
                collected.addAll(extractFromExtJson(ext, limit))
                if (collected.size >= limit * 2) break
            }
            return deduplicateTerms(collected, limit)
        }

        fun selectCandidateHotSites(sites: List<TvBoxSite>, maxSites: Int = 2): List<TvBoxSite> {
            if (sites.isEmpty() || maxSites <= 0) return emptyList()
            val eligible = sites.filter { site ->
                site.key.isNotBlank() &&
                    site.capability != "config" &&
                    site.capability != "notice" &&
                    !site.isAggregatePan
            }
            if (eligible.isEmpty()) return emptyList()

            val prioritized = eligible.sortedByDescending { site ->
                val marker = "${site.key} ${site.name} ${site.api}".lowercase()
                when {
                    HOT_SITE_MARKERS.any { marker.contains(it) } -> 2
                    site.searchable -> 1
                    else -> 0
                }
            }
            val result = ArrayList<TvBoxSite>(maxSites)
            val seen = HashSet<String>()
            for (site in prioritized) {
                if (seen.add(site.key)) {
                    result.add(site)
                    if (result.size >= maxSites) break
                }
            }
            return result
        }

        fun extractFromVodItems(items: List<VodItem>, limit: Int = DEFAULT_LIMIT): List<String> {
            if (items.isEmpty()) return emptyList()
            return deduplicateTerms(items.map { it.vodName }, limit)
        }

        fun parseDoubanSubjectsJson(rawJson: String, limit: Int = 20): List<String> {
            if (rawJson.isBlank()) return emptyList()
            val root = runCatching { codec.parseToJsonElement(rawJson) }.getOrNull() as? JsonObject
                ?: return emptyList()
            val subjects = root["subjects"] as? JsonArray ?: return emptyList()
            val titles = ArrayList<String>(subjects.size)
            for (el in subjects) {
                val obj = el as? JsonObject ?: continue
                val title = (obj["title"] as? JsonPrimitive)?.contentOrNull ?: continue
                titles.add(title)
            }
            return deduplicateTerms(titles, limit)
        }

        fun mergeHotTerms(vararg lists: List<String>, limit: Int = DEFAULT_LIMIT): List<String> {
            val nonEmpty = lists.filter { it.isNotEmpty() }
            if (nonEmpty.isEmpty()) return emptyList()
            val maxLen = nonEmpty.maxOf { it.size }
            val interleaved = ArrayList<String>(minOf(maxLen * nonEmpty.size, limit * 2))
            for (i in 0 until maxLen) {
                for (list in nonEmpty) {
                    if (i < list.size) interleaved.add(list[i])
                }
            }
            return deduplicateTerms(interleaved, limit)
        }

        private fun deduplicateTerms(rawTerms: List<String>, limit: Int): List<String> {
            if (rawTerms.isEmpty() || limit <= 0) return emptyList()
            val seen = HashSet<String>()
            val out = ArrayList<String>(minOf(rawTerms.size, limit))
            for (raw in rawTerms) {
                val cleaned = cleanTerm(raw)
                if (cleaned.isEmpty()) continue
                val key = MediaTitleNormalizer.normalizeTitle(cleaned).ifBlank { cleaned.lowercase() }
                if (seen.add(key)) {
                    out.add(cleaned)
                    if (out.size >= limit) break
                }
            }
            return out
        }

        private fun collectHotTermsFromElement(
            element: JsonElement,
            inHotField: Boolean,
            out: MutableList<String>,
            depth: Int = 0,
        ) {
            if (depth > 3) return
            when (element) {
                is JsonObject -> {
                    for ((k, v) in element) {
                        val lowerKey = k.trim().lowercase()
                        when {
                            lowerKey in HOT_EXT_KEYS -> collectHotTermsFromElement(v, inHotField = true, out = out, depth = depth + 1)
                            inHotField && lowerKey in ITEM_TITLE_KEYS -> {
                                (v as? JsonPrimitive)?.contentOrNull?.let { out.add(it) }
                            }
                            !inHotField && (lowerKey == "data" || lowerKey == "search" || lowerKey == "config") -> {
                                collectHotTermsFromElement(v, inHotField = false, out = out, depth = depth + 1)
                            }
                        }
                    }
                }
                is JsonArray -> {
                    if (!inHotField) return
                    for (item in element) {
                        when (item) {
                            is JsonPrimitive -> item.contentOrNull?.let { out.add(it) }
                            is JsonObject -> {
                                val title = ITEM_TITLE_KEYS.firstNotNullOfOrNull { key ->
                                    (item[key] as? JsonPrimitive)?.contentOrNull?.takeIf { it.isNotBlank() }
                                }
                                if (title != null) out.add(title)
                            }
                            else -> Unit
                        }
                    }
                }
                is JsonPrimitive -> {
                    if (!inHotField) return
                    val content = element.contentOrNull ?: return
                    DELIMITER_RE.split(content).forEach { part ->
                        if (part.isNotBlank()) out.add(part)
                    }
                }
            }
        }

        private fun fetchDoubanHotSubjectsJson(mediaType: String): String? {
            val url =
                "https://movie.douban.com/j/search_subjects?type=$mediaType&tag=%E7%83%AD%E9%97%A8&sort=recommend&page_limit=20&page_start=0"
            val req = Request.Builder()
                .url(url)
                .header("User-Agent", BROWSER_UA)
                .header("Referer", "https://movie.douban.com/")
                .header("Accept", "application/json, text/plain, */*")
                .get()
                .build()
            return httpClient.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) null else resp.body?.string()
            }
        }
    }
}
