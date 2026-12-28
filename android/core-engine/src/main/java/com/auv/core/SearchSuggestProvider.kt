package com.auv.core

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import java.net.URLEncoder
import java.util.concurrent.TimeUnit

data class SearchSuggestion(
    val keyword: String,
    val tag: String = "",
    val source: String = "iqiyi",
)

/**
 * Real-time film/TV keyword autocomplete backed by:
 * 1. iQiyi film/TV suggestion API (`suggest.video.iqiyi.com`) — primary source (supports Chinese + pinyin initials).
 * 2. Douban film/TV suggestion API (`m.douban.com/rexxar/api/v2/search/suggestion`) — concurrent supplement for movies & overseas dramas.
 * Results are noise-cleaned, deduplicated, merged with matching local history, and cached in memory for 5 minutes.
 */
class SearchSuggestProvider(
    private val fetchIqiyiJson: suspend (String) -> String? = { q -> fetchIqiyiSuggestRaw(q) },
    private val fetchDoubanJson: suspend (String) -> String? = { q -> fetchDoubanSuggestRaw(q) },
) {
    private data class CacheEntry(
        val fetchedAtMs: Long,
        val iqiyi: List<SearchSuggestion>,
        val douban: List<SearchSuggestion>,
    )

    private val cacheLock = Any()
    private val cache = object : LinkedHashMap<String, CacheEntry>(64, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, CacheEntry>?): Boolean =
            size > 64
    }

    suspend fun fetchSuggestions(
        query: String,
        history: List<String> = emptyList(),
        limit: Int = 8,
    ): List<SearchSuggestion> = withContext(Dispatchers.IO) {
        val clean = query.trim()
        if (clean.isEmpty()) return@withContext emptyList()
        val key = clean.lowercase()
        val now = System.currentTimeMillis()

        val cached = synchronized(cacheLock) {
            cache[key]?.takeIf { now - it.fetchedAtMs in 0L until CACHE_TTL_MS }
        }
        if (cached != null) {
            return@withContext mergeSuggestions(clean, history, cached.iqiyi, cached.douban, limit)
        }

        val (iqiyi, douban) = coroutineScope {
            val iqDeferred = async {
                withTimeoutOrNull(TIMEOUT_MS) {
                    runCatching { fetchIqiyiJson(clean) }.getOrNull()
                }?.let { parseIqiyiSuggestJson(it) }.orEmpty()
            }
            val dbDeferred = async {
                withTimeoutOrNull(TIMEOUT_MS) {
                    runCatching { fetchDoubanJson(clean) }.getOrNull()
                }?.let { parseDoubanSuggestJson(it) }.orEmpty()
            }
            iqDeferred.await() to dbDeferred.await()
        }

        if (iqiyi.isNotEmpty() || douban.isNotEmpty()) {
            synchronized(cacheLock) {
                cache[key] = CacheEntry(System.currentTimeMillis(), iqiyi, douban)
            }
        }
        mergeSuggestions(clean, history, iqiyi, douban, limit)
    }

    companion object {
        private const val CACHE_TTL_MS = 5 * 60 * 1000L
        private const val TIMEOUT_MS = 2_400L

        private val json = Json { ignoreUnknownKeys = true; isLenient = true }
        private val htmlTagRe = Regex("<[^>]+>")
        private val multiSpaceRe = Regex("\\s+")
        private val noiseSuffixRe = Regex("(?:免费全集|全集免费|完整版免费|免费观看|在线观看|高清免费|免费播放|免费完整版|百度云|夸克网盘|网盘资源|全集完整版|免费)+$")
        private val seoSpamRe = Regex("(?:免费全集|免费观看|在线观看|免费播放|百度云|夸克网盘)")
        private val normPunctRe = Regex("[\\s·•・:：\\-—_,.，。!！?？'\"“”‘’《》()（）\\[\\]【】]")
        private val yearRe = Regex("^\\d{4}$")

        private val httpClient: OkHttpClient by lazy {
            OkHttpClient.Builder()
                .connectTimeout(2, TimeUnit.SECONDS)
                .readTimeout(2, TimeUnit.SECONDS)
                .followRedirects(true)
                .build()
        }

        private const val MOBILE_UA =
            "Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.4 Mobile/15E148 Safari/604.1"

        private fun normalizeKey(raw: String): String =
            raw.trim().lowercase().replace(normPunctRe, "")

        fun cleanKeyword(raw: String): String {
            val trimmed = raw.replace(htmlTagRe, "").replace(multiSpaceRe, " ").trim()
            if (trimmed.isEmpty()) return ""
            val stripped = trimmed.replace(noiseSuffixRe, "").trim()
            return stripped.ifEmpty { trimmed }
        }

        fun parseIqiyiSuggestJson(raw: String): List<SearchSuggestion> {
            val root = runCatching { json.parseToJsonElement(raw) as? JsonObject }.getOrNull() ?: return emptyList()
            val arr = root["data"] as? JsonArray ?: return emptyList()
            val tagged = ArrayList<SearchSuggestion>()
            val plain = ArrayList<SearchSuggestion>()
            for (el in arr) {
                val obj = el as? JsonObject ?: continue
                val rawName = (obj["name"] as? JsonPrimitive)?.contentOrNull.orEmpty()
                val cleaned = cleanKeyword(rawName)
                if (cleaned.isEmpty() || cleaned.length > 42) continue
                val tagsArr = ((obj["presentation_element"] as? JsonObject)?.get("tags") as? JsonArray)
                val tag = ((tagsArr?.firstOrNull() as? JsonObject)?.get("name") as? JsonPrimitive)
                    ?.contentOrNull?.trim().orEmpty()
                if (tag.isEmpty() && seoSpamRe.containsMatchIn(rawName)) continue
                val item = SearchSuggestion(keyword = cleaned, tag = tag, source = "iqiyi")
                if (tag.isNotEmpty()) tagged.add(item) else plain.add(item)
            }
            return tagged + plain
        }

        fun parseDoubanSuggestJson(raw: String): List<SearchSuggestion> {
            val root = runCatching { json.parseToJsonElement(raw) as? JsonObject }.getOrNull() ?: return emptyList()
            val cards = root["cards"] as? JsonArray ?: return emptyList()
            val out = ArrayList<SearchSuggestion>()
            for (el in cards) {
                val card = el as? JsonObject ?: continue
                val targetType = (card["target_type"] as? JsonPrimitive)?.contentOrNull.orEmpty()
                if (targetType != "movie" && targetType != "tv") continue
                val target = card["target"] as? JsonObject ?: continue
                val title = cleanKeyword((target["title"] as? JsonPrimitive)?.contentOrNull.orEmpty())
                if (title.isEmpty() || title.length > 42) continue
                val typeLabel = if (targetType == "movie") "电影" else "剧集"
                val year = (target["year"] as? JsonPrimitive)?.contentOrNull?.trim().orEmpty()
                val tag = if (yearRe.matches(year)) "$typeLabel · $year" else typeLabel
                out.add(SearchSuggestion(keyword = title, tag = tag, source = "douban"))
            }
            return out
        }

        fun mergeSuggestions(
            query: String,
            history: List<String>,
            iqiyi: List<SearchSuggestion>,
            douban: List<SearchSuggestion>,
            limit: Int = 8,
        ): List<SearchSuggestion> {
            val cleanQuery = query.trim()
            if (cleanQuery.isEmpty()) return emptyList()
            val normQuery = normalizeKey(cleanQuery)
            val out = ArrayList<SearchSuggestion>(limit)
            val seen = HashSet<String>(limit * 2)

            fun pushUnique(item: SearchSuggestion) {
                if (out.size >= limit) return
                val k = normalizeKey(item.keyword)
                if (k.isEmpty() || !seen.add(k)) return
                out.add(item)
            }

            var histAdded = 0
            for (h in history) {
                if (histAdded >= 2) break
                val cleanH = h.trim()
                if (cleanH.isEmpty()) continue
                val normH = normalizeKey(cleanH)
                if (normH.isEmpty() || normH == normQuery) continue
                if (normH.contains(normQuery) || cleanH.lowercase().contains(cleanQuery.lowercase())) {
                    pushUnique(SearchSuggestion(keyword = cleanH, tag = "历史", source = "history"))
                    histAdded += 1
                }
            }

            val iqiyiTagged = iqiyi.filter { it.tag.isNotEmpty() }
            val iqiyiPlain = iqiyi.filter { it.tag.isEmpty() }

            var i = 0
            var d = 0
            while (out.size < limit && (i < iqiyiTagged.size || d < douban.size)) {
                if (i < iqiyiTagged.size) pushUnique(iqiyiTagged[i++])
                if (i < iqiyiTagged.size) pushUnique(iqiyiTagged[i++])
                if (d < douban.size) pushUnique(douban[d++])
            }
            for (item in iqiyiPlain) {
                if (out.size >= limit) break
                pushUnique(item)
            }
            return out
        }

        private fun fetchIqiyiSuggestRaw(query: String): String? {
            val encoded = URLEncoder.encode(query, "UTF-8")
            val req = Request.Builder()
                .url("https://suggest.video.iqiyi.com/?if=mobile&key=$encoded")
                .header("Referer", "https://www.iqiyi.com/")
                .header("User-Agent", MOBILE_UA)
                .get()
                .build()
            return httpClient.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) null else resp.body?.string()
            }
        }

        private fun fetchDoubanSuggestRaw(query: String): String? {
            val encoded = URLEncoder.encode(query, "UTF-8")
            val req = Request.Builder()
                .url("https://m.douban.com/rexxar/api/v2/search/suggestion?q=$encoded")
                .header("Referer", "https://m.douban.com/")
                .header("User-Agent", MOBILE_UA)
                .get()
                .build()
            return httpClient.newCall(req).execute().use { resp ->
                if (!resp.isSuccessful) null else resp.body?.string()
            }
        }
    }
}
