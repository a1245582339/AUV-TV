package com.auv.core

import android.util.Log
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.intOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive
import kotlinx.serialization.json.longOrNull
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.io.ByteArrayOutputStream
import java.net.URLEncoder
import java.util.UUID
import java.util.concurrent.TimeUnit
import java.util.zip.GZIPInputStream
import java.util.zip.Inflater
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/**
 * Single parsed danmaku bullet normalized across Tencent Video, iQiyi, MangoTV, and Bilibili.
 *
 * [mode]: 1 = scrolling right-to-left, 4 = bottom-fixed, 5 = top-fixed.
 */
data class DanmakuComment(
    val timeMs: Long,
    val text: String,
    val color: Int = 0xFFFFFFFF.toInt(),
    val mode: Int = MODE_SCROLL,
) {
    companion object {
        const val MODE_SCROLL = 1
        const val MODE_BOTTOM = 4
        const val MODE_TOP = 5
    }
}

data class DanmakuQuery(
    val title: String,
    val episodeName: String = "",
    val episodeIndex: Int = 0,
    val totalRealEpisodes: Int = 0,
    val year: String = "",
    val durationSec: Int = 0,
)

data class ParsedTitleInfo(
    val baseNorm: String,
    val season: Int?,
    val rawNorm: String,
)

data class ParsedEpisodeInfo(
    val episodeNumber: Int?,
    val seasonHint: Int?,
    val varietyDate: String?,
    val varietyPart: String?,
    val isMovie: Boolean,
)

data class DanmakuPlatformMatch(
    val platform: String,
    val title: String,
    val episodeLabel: String,
    val episodeId: String,
    val clipId: String = "",
    val durationSec: Int = 0,
    val confidence: Int = 0,
    val segmentDurationMs: Long = 0L,
    val qqSegments: Map<Long, String> = emptyMap(),
    val mgtvCdnHost: String = "",
    val mgtvCdnVersion: String = "",
)

/**
 * Stateless, per-episode multi-platform native danmaku engine.
 *
 * Strictly disambiguates seasons, episode numbers, variety broadcast dates, and episode duration
 * directly against official Tencent Video, iQiyi, MangoTV, and Bilibili endpoints. Never falls
 * back to Episode 1 when an episode cannot be matched with high confidence.
 */
object DanmakuMatcher {
    private val HTML_TAG_RE = Regex("""<[^>]+>""")
    private val SEASON_CN_RE = Regex("""第\s*([一二三四五六七八九十两\d]{1,3})\s*[季部辑]""")
    private val SEASON_EN_RE = Regex("""(?i)(?:season|s)\s*0?(\d{1,2})(?![0-9e])""")
    private val S_E_RE = Regex("""(?i)s0?(\d{1,2})\s*[.\-_ ]?\s*e0?(\d{1,4})""")
    private val TRAILING_SEASON_NUM_RE = Regex("""^([\u4e00-\u9fa5]{2,})\s*([2-9])$""")
    private val NON_MAIN_TITLE_WORDS = listOf(
        "解说", "速看", "精编", "幕后", "花絮", "反应", "二创", "预告",
        "彩蛋", "抢先", "纯享", "番外", "陪看", "合集", "剪辑", "片花", "特辑", "先导",
    )
    private val NON_MAIN_EP_RE = Regex(
        """(?i)(预告|先导|花絮|彩蛋|抢先|抢鲜|片花|特辑|幕后|采访|专访|直播|陪看|纯享|加更花絮|看点|\bPV\b|\bMV\b|\bOST\b|trailer)""",
    )
    private val VARIETY_DATE_RE = Regex("""(20\d{2})[-./]?(0[1-9]|1[0-2])[-./]?(0[1-9]|[12]\d|3[01])""")
    private val EP_CN_RE = Regex("""第\s*0*(\d{1,4})\s*[集期话回篇]""")
    private val EP_EN_RE = Regex("""(?i)(?:^|[^a-z0-9])(?:ep?|episode)\s*0*(\d{1,4})(?:[^a-z0-9]|$)""")
    private val STRIP_TECH_NOISE_RE = Regex(
        """(?i)\[[^\]]*]|\b(?:2160p|1080p|720p|480p|4k|8k|60fps|120fps|h\.?265|h\.?264|x265|x264|hdr10\+?|hdr|10bit|8bit|aac|dts|ac3|ddp5\.1|web-dl|bluray|remux)\b|\d+(?:\.\d+)?\s*(?:gb|mb|g|m)\b""",
    )
    private val BARE_EP_RE = Regex("""(?:^|[^0-9])0*(\d{1,4})(?:$|[^0-9])""")
    private val MOVIE_EP_HINT_RE = Regex(
        """(?i)(正片|完整版|未删减|导演剪辑|HD|BD|蓝光|超清|高清|4K|1080|中字|国语|粤语|英语|双语|TC|TS)""",
    )
    private val VARIETY_PART_RE = Regex("""(沉浸版[上中下]?|加更|纯享|[上中下])""")

    fun cleanSearchKeyword(rawTitle: String, seasonHint: Int? = null): String {
        var s = stripHtml(rawTitle).trim()
        if (s.isEmpty()) return ""
        s = Regex("""\[[^\]]*]|\([^\)]*\)|【[^】]*】|（[^）]*）""").replace(s) { m ->
            val inner = m.value.substring(1, m.value.length - 1).trim()
            if (SEASON_CN_RE.containsMatchIn(inner) || SEASON_EN_RE.containsMatchIn(inner)) " $inner " else " "
        }
        s = Regex(
            """(?i)\b(?:4k|8k|2160p|1080p|720p|480p|uhd|hdr10\+?|hdr|dovi|dolby|remux|bluray|blu-ray|web-dl|webrip|h\.?265|h\.?264|hevc|x265|x264|60fps|hd|bd)\b|臻彩视界|臻彩|杜比视界|杜比全景声|杜比|蓝光原盘|蓝光|原盘|未删减版|未删减|无删减|完整版|超清|高清|HD中字|BD中字|中文字幕|双语字幕|中字|国语|粤语|双语|纯享版|抢先版""",
        ).replace(s, " ")
        s = Regex("""\s+""").replace(s, " ").trim()
        if (s.isEmpty()) s = stripHtml(rawTitle).trim()
        if (seasonHint != null && seasonHint >= 2 && !SEASON_CN_RE.containsMatchIn(s) && !SEASON_EN_RE.containsMatchIn(s)) {
            val cn = intToChineseSeason(seasonHint)
            s = "$s 第${cn}季"
        }
        return s
    }

    private fun intToChineseSeason(n: Int): String = when (n) {
        1 -> "一"
        2 -> "二"
        3 -> "三"
        4 -> "四"
        5 -> "五"
        6 -> "六"
        7 -> "七"
        8 -> "八"
        9 -> "九"
        10 -> "十"
        else -> n.toString()
    }

    fun stripHtml(raw: String): String {
        if (raw.isBlank()) return ""
        return HTML_TAG_RE.replace(raw, "")
            .replace("&amp;", "&")
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&quot;", "\"")
            .replace("&#39;", "'")
            .replace("&nbsp;", " ")
            .trim()
    }

    fun chineseNumberToInt(raw: String): Int? {
        val clean = raw.trim()
        clean.toIntOrNull()?.let { return it }
        val digitMap = mapOf(
            '零' to 0, '一' to 1, '二' to 2, '两' to 2, '三' to 3, '四' to 4,
            '五' to 5, '六' to 6, '七' to 7, '八' to 8, '九' to 9,
        )
        if (clean == "十") return 10
        if (clean.length == 1) return digitMap[clean[0]]
        if (clean.startsWith("十") && clean.length == 2) {
            val ones = digitMap[clean[1]] ?: return null
            return 10 + ones
        }
        if (clean.endsWith("十") && clean.length == 2) {
            val tens = digitMap[clean[0]] ?: return null
            return tens * 10
        }
        if (clean.length == 3 && clean[1] == '十') {
            val tens = digitMap[clean[0]] ?: return null
            val ones = digitMap[clean[2]] ?: return null
            return tens * 10 + ones
        }
        return null
    }

    fun parseTitleAndSeason(rawTitle: String, seasonHint: Int? = null): ParsedTitleInfo {
        val cleaned = stripHtml(rawTitle)
        val rawNorm = MediaTitleNormalizer.normalizeTitle(cleaned)
        if (rawNorm.isEmpty()) return ParsedTitleInfo("", seasonHint, "")

        var detectedSeason: Int? = null
        var baseCandidate = cleaned

        SEASON_CN_RE.find(baseCandidate)?.let { m ->
            val n = chineseNumberToInt(m.groupValues[1])
            if (n != null && n in 1..30) {
                detectedSeason = n
                baseCandidate = baseCandidate.removeRange(m.range)
            }
        }
        if (detectedSeason == null) {
            SEASON_EN_RE.find(baseCandidate)?.let { m ->
                val n = m.groupValues[1].toIntOrNull()
                if (n != null && n in 1..30) {
                    detectedSeason = n
                    baseCandidate = baseCandidate.removeRange(m.range)
                }
            }
        }

        var baseNorm = MediaTitleNormalizer.normalizeTitle(baseCandidate)
        if (detectedSeason == null) {
            TRAILING_SEASON_NUM_RE.find(baseNorm)?.let { m ->
                detectedSeason = m.groupValues[2].toIntOrNull()
                baseNorm = m.groupValues[1]
            }
        }
        val finalSeason = detectedSeason ?: seasonHint
        return ParsedTitleInfo(
            baseNorm = baseNorm.ifEmpty { rawNorm },
            season = finalSeason,
            rawNorm = rawNorm,
        )
    }

    fun parseEpisodeQuery(
        episodeName: String,
        episodeIndex: Int = 0,
        totalRealEpisodes: Int = 0,
    ): ParsedEpisodeInfo {
        val clean = stripHtml(episodeName).trim()
        var seasonHint: Int? = null
        var epNum: Int? = null

        S_E_RE.find(clean)?.let { m ->
            seasonHint = m.groupValues[1].toIntOrNull()
            epNum = m.groupValues[2].toIntOrNull()
        }

        val dateMatch = VARIETY_DATE_RE.find(clean)
        val varietyDate = dateMatch?.let { "${it.groupValues[1]}${it.groupValues[2]}${it.groupValues[3]}" }
        val varietyPart = if (varietyDate != null) {
            val tail = clean.substring(dateMatch.range.last + 1)
            VARIETY_PART_RE.find(tail)?.groupValues?.get(1)
        } else {
            null
        }

        if (epNum == null && varietyDate == null) {
            EP_CN_RE.find(clean)?.let { m ->
                epNum = m.groupValues[1].toIntOrNull()
            }
        }
        if (epNum == null && varietyDate == null) {
            EP_EN_RE.find(clean)?.let { m ->
                epNum = m.groupValues[1].toIntOrNull()
            }
        }
        if (epNum == null && varietyDate == null) {
            val stripped = STRIP_TECH_NOISE_RE.replace(clean, " ").trim()
            val bareMatches = BARE_EP_RE.findAll(stripped)
                .mapNotNull { it.groupValues[1].toIntOrNull() }
                .filter { it in 1..2000 && it !in 1900..2099 }
                .toList()
            if (bareMatches.size == 1 && !MOVIE_EP_HINT_RE.containsMatchIn(stripped)) {
                epNum = bareMatches.first()
            } else if (stripped.matches(Regex("""^0*\d{1,4}$"""))) {
                val n = stripped.toIntOrNull()
                if (n != null && n in 1..2000 && n !in 1900..2099) {
                    epNum = n
                }
            }
        }

        val looksLikeMovie = epNum == null &&
            varietyDate == null &&
            (totalRealEpisodes <= 1 || MOVIE_EP_HINT_RE.containsMatchIn(clean))

        if (epNum == null && varietyDate == null && !looksLikeMovie && totalRealEpisodes > 1 && !isBonusOrTrailer(clean)) {
            epNum = episodeIndex + 1
        }

        return ParsedEpisodeInfo(
            episodeNumber = epNum,
            seasonHint = seasonHint,
            varietyDate = varietyDate,
            varietyPart = varietyPart,
            isMovie = looksLikeMovie,
        )
    }

    fun isBonusOrTrailer(rawTitle: String): Boolean {
        val clean = stripHtml(rawTitle).trim()
        if (clean.isEmpty()) return false
        return NON_MAIN_EP_RE.containsMatchIn(clean)
    }

    fun scoreTitleCandidate(
        query: ParsedTitleInfo,
        candRawTitle: String,
        queryYear: String = "",
        candYear: String = "",
    ): Int {
        if (query.baseNorm.isEmpty()) return 0
        val cleanCand = stripHtml(candRawTitle)
        if (cleanCand.isEmpty()) return 0

        for (word in NON_MAIN_TITLE_WORDS) {
            if (cleanCand.contains(word) && !query.rawNorm.contains(word)) {
                return 0
            }
        }

        val cand = parseTitleAndSeason(cleanCand)
        if (cand.baseNorm.isEmpty()) return 0

        // Strict season separation: Season 2 NEVER matches Season 1, and vice-versa.
        val qSeason = query.season
        val cSeason = cand.season
        if (qSeason != null) {
            if (qSeason == 1) {
                if (cSeason != null && cSeason != 1) return 0
            } else {
                if (cSeason != qSeason) return 0
            }
        } else {
            if (cSeason != null && cSeason >= 2) return 0
        }

        var score = when {
            cand.rawNorm == query.rawNorm -> 100
            cand.baseNorm == query.baseNorm -> if (qSeason == cSeason) 98 else 95
            cand.baseNorm.startsWith(query.baseNorm) || query.baseNorm.startsWith(cand.baseNorm) -> {
                val minLen = min(cand.baseNorm.length, query.baseNorm.length)
                val maxLen = max(cand.baseNorm.length, query.baseNorm.length)
                if (minLen >= 3 && minLen.toFloat() / maxLen.toFloat() >= 0.72f) 80 else 0
            }
            else -> 0
        }
        if (score == 0) return 0

        val qy = queryYear.trim().take(4).toIntOrNull()
        val cy = candYear.trim().take(4).toIntOrNull()
        if (qy != null && cy != null && qy in 1920..2099 && cy in 1920..2099) {
            val diff = abs(qy - cy)
            score += when {
                diff == 0 -> 6
                diff == 1 -> 2
                diff >= 4 -> -18
                else -> 0
            }
        }
        return score.coerceAtLeast(0)
    }

    fun isDurationCompatible(actualDurationSec: Int, candDurationSec: Int): Boolean {
        if (actualDurationSec < 300 || candDurationSec < 120) return true
        val tolerance = max(420, (actualDurationSec * 0.35).toInt())
        return abs(actualDurationSec - candDurationSec) <= tolerance
    }

    fun parseDurationTextToSec(raw: String?): Int {
        val clean = raw?.trim().orEmpty()
        if (clean.isEmpty()) return 0
        clean.toIntOrNull()?.let { return it }
        val parts = clean.split(':').mapNotNull { it.trim().toIntOrNull() }
        return when (parts.size) {
            2 -> parts[0] * 60 + parts[1]
            3 -> parts[0] * 3600 + parts[1] * 60 + parts[2]
            else -> 0
        }
    }

    fun parseHexColor(raw: String?): Int {
        val clean = raw?.trim().orEmpty().removePrefix("#").removePrefix("0x").removePrefix("0X")
        if (clean.length == 6) {
            val rgb = clean.toIntOrNull(16)
            if (rgb != null) return (0xFF shl 24) or rgb
        }
        return 0xFFFFFFFF.toInt()
    }

    fun parseDecimalColor(raw: String?): Int {
        val dec = raw?.trim()?.toLongOrNull() ?: return 0xFFFFFFFF.toInt()
        if (dec <= 0L) return 0xFFFFFFFF.toInt()
        return (0xFF000000L or (dec and 0xFFFFFFL)).toInt()
    }

    fun decodeXmlEntities(raw: String): String {
        if (!raw.contains('&')) return raw
        return raw
            .replace("&amp;", "&")
            .replace("&lt;", "<")
            .replace("&gt;", ">")
            .replace("&quot;", "\"")
            .replace("&apos;", "'")
            .replace("&#39;", "'")
            .replace("&#x27;", "'")
    }

    fun parseBilibiliXml(xml: String): List<DanmakuComment> {
        if (xml.isBlank()) return emptyList()
        val dRegex = Regex("""<d\s+p="([^"]+)"[^>]*>([^<]*)</d>""")
        val out = ArrayList<DanmakuComment>(512)
        for (m in dRegex.findAll(xml)) {
            val attrs = m.groupValues[1].split(',')
            if (attrs.size < 4) continue
            val timeSec = attrs[0].toDoubleOrNull() ?: continue
            val rawMode = attrs[1].toIntOrNull() ?: 1
            val mode = when (rawMode) {
                4 -> DanmakuComment.MODE_BOTTOM
                5 -> DanmakuComment.MODE_TOP
                1, 2, 3, 6 -> DanmakuComment.MODE_SCROLL
                else -> continue
            }
            val color = parseDecimalColor(attrs[3])
            val text = decodeXmlEntities(m.groupValues[2]).trim().replace('\n', ' ')
            if (text.isEmpty() || text.length > 60) continue
            out.add(DanmakuComment((timeSec * 1000.0).toLong().coerceAtLeast(0L), text, color, mode))
        }
        return throttleDanmakuDensity(out)
    }

    fun parseIqiyiXml(xml: String): List<DanmakuComment> {
        if (xml.isBlank()) return emptyList()
        val infoRegex = Regex("""<bulletInfo>([\s\S]*?)</bulletInfo>""")
        val contentRegex = Regex("""<content>([\s\S]*?)</content>""")
        val showTimeRegex = Regex("""<showTime>(\d+(?:\.\d+)?)</showTime>""")
        val colorRegex = Regex("""<color>([0-9a-fA-F]{6})</color>""")
        val posRegex = Regex("""<position>(\d+)</position>""")

        val out = ArrayList<DanmakuComment>(512)
        for (m in infoRegex.findAll(xml)) {
            val block = m.groupValues[1]
            val rawText = contentRegex.find(block)?.groupValues?.get(1) ?: continue
            val text = decodeXmlEntities(rawText).trim().replace('\n', ' ')
            if (text.isEmpty() || text.length > 60) continue
            val showSec = showTimeRegex.find(block)?.groupValues?.get(1)?.toDoubleOrNull() ?: continue
            val color = parseHexColor(colorRegex.find(block)?.groupValues?.get(1))
            val pos = posRegex.find(block)?.groupValues?.get(1)?.toIntOrNull() ?: 0
            val mode = when (pos) {
                1 -> DanmakuComment.MODE_TOP
                2 -> DanmakuComment.MODE_BOTTOM
                else -> DanmakuComment.MODE_SCROLL
            }
            out.add(DanmakuComment((showSec * 1000.0).toLong().coerceAtLeast(0L), text, color, mode))
        }
        return throttleDanmakuDensity(out)
    }

    fun parseTencentSegmentJson(rawJson: String, json: Json): List<DanmakuComment> {
        if (rawJson.isBlank()) return emptyList()
        val root = runCatching { json.parseToJsonElement(rawJson).jsonObject }.getOrNull() ?: return emptyList()
        val list = root["barrage_list"] as? JsonArray ?: return emptyList()
        val out = ArrayList<DanmakuComment>(list.size)
        for (el in list) {
            val obj = el as? JsonObject ?: continue
            val text = obj["content"]?.jsonPrimitive?.contentOrNull?.trim()?.replace('\n', ' ').orEmpty()
            if (text.isEmpty() || text.length > 60) continue
            val timeMs = obj["time_offset"]?.jsonPrimitive?.contentOrNull?.toLongOrNull()
                ?: obj["time_offset"]?.jsonPrimitive?.longOrNull
                ?: continue
            var color = 0xFFFFFFFF.toInt()
            var mode = DanmakuComment.MODE_SCROLL
            val styleRaw = obj["content_style"]?.jsonPrimitive?.contentOrNull
            if (!styleRaw.isNullOrBlank() && styleRaw.startsWith("{")) {
                runCatching {
                    val styleObj = json.parseToJsonElement(styleRaw).jsonObject
                    val c = styleObj["color"]?.jsonPrimitive?.contentOrNull
                    if (!c.isNullOrBlank()) color = parseHexColor(c)
                    val pos = styleObj["position"]?.jsonPrimitive?.intOrNull
                    if (pos == 2) mode = DanmakuComment.MODE_TOP
                }
            }
            out.add(DanmakuComment(timeMs.coerceAtLeast(0L), text, color, mode))
        }
        return throttleDanmakuDensity(out)
    }

    fun parseMangoSegmentJson(rawJson: String, json: Json): List<DanmakuComment> {
        if (rawJson.isBlank()) return emptyList()
        val root = runCatching { json.parseToJsonElement(rawJson).jsonObject }.getOrNull() ?: return emptyList()
        val data = root["data"] as? JsonObject ?: return emptyList()
        val items = data["items"] as? JsonArray ?: return emptyList()
        val out = ArrayList<DanmakuComment>(items.size)
        for (el in items) {
            val obj = el as? JsonObject ?: continue
            val text = obj["content"]?.jsonPrimitive?.contentOrNull?.trim()?.replace('\n', ' ').orEmpty()
            if (text.isEmpty() || text.length > 60) continue
            val timeMs = obj["time"]?.jsonPrimitive?.longOrNull
                ?: obj["time"]?.jsonPrimitive?.contentOrNull?.toLongOrNull()
                ?: continue
            var color = 0xFFFFFFFF.toInt()
            val v2Color = obj["v2_color"] as? JsonObject
            val hex = v2Color?.get("color_left")?.jsonPrimitive?.contentOrNull
                ?: v2Color?.get("color")?.jsonPrimitive?.contentOrNull
            if (!hex.isNullOrBlank()) color = parseHexColor(hex)
            val rawType = obj["type"]?.jsonPrimitive?.intOrNull ?: 0
            val mode = when (rawType) {
                1 -> DanmakuComment.MODE_TOP
                2 -> DanmakuComment.MODE_BOTTOM
                else -> DanmakuComment.MODE_SCROLL
            }
            out.add(DanmakuComment(timeMs.coerceAtLeast(0L), text, color, mode))
        }
        return throttleDanmakuDensity(out)
    }

    /**
     * Sorts bullets chronologically, drops duplicate spam within a 10s window, and caps density to
     * keep on-screen playback crisp and readable without overlapping walls of text.
     */
    fun throttleDanmakuDensity(
        raw: List<DanmakuComment>,
        bucketMs: Long = 2_000L,
        maxPerBucket: Int = 6,
    ): List<DanmakuComment> {
        if (raw.isEmpty()) return emptyList()
        val sorted = raw.sortedBy { it.timeMs }
        val result = ArrayList<DanmakuComment>(min(sorted.size, 2400))
        val lastSeenByText = HashMap<String, Long>(256)
        var currentBucket = Long.MIN_VALUE
        var countInBucket = 0

        for (item in sorted) {
            val prevTs = lastSeenByText[item.text]
            if (prevTs != null && item.timeMs - prevTs < 12_000L) continue
            val bucket = item.timeMs / bucketMs
            if (bucket != currentBucket) {
                currentBucket = bucket
                countInBucket = 0
            }
            if (countInBucket >= maxPerBucket) continue
            lastSeenByText[item.text] = item.timeMs
            // Deterministically stagger quantized timestamps (e.g. Tencent 1000ms buckets) across the
            // 2s window so bullets flow organically instead of forming robotic vertical columns.
            val staggerMs = if (item.mode == DanmakuComment.MODE_SCROLL && countInBucket > 0) {
                val hashJitter = ((item.text.hashCode() and 0x7FFFFFFF) % 420).toLong()
                ((countInBucket * 290L) + hashJitter) % (bucketMs - 150L)
            } else {
                0L
            }
            countInBucket += 1
            result.add(if (staggerMs > 0L) item.copy(timeMs = item.timeMs + staggerMs) else item)
        }
        result.sortBy { it.timeMs }
        return result
    }

    fun inflateZlibOrDeflate(bytes: ByteArray, nowrap: Boolean = false): String {
        if (bytes.isEmpty()) return ""
        // Already plain XML?
        if (bytes[0] == '<'.code.toByte()) {
            return String(bytes, Charsets.UTF_8)
        }
        // Gzip magic 1F 8B
        if (bytes.size >= 2 && bytes[0] == 0x1f.toByte() && bytes[1] == 0x8b.toByte()) {
            return GZIPInputStream(bytes.inputStream()).use { it.readBytes().toString(Charsets.UTF_8) }
        }
        fun tryInflate(rawMode: Boolean): String? = runCatching {
            val inflater = Inflater(rawMode)
            try {
                inflater.setInput(bytes)
                val out = ByteArrayOutputStream(bytes.size * 3)
                val buf = ByteArray(4096)
                while (!inflater.finished()) {
                    val count = inflater.inflate(buf)
                    if (count > 0) {
                        out.write(buf, 0, count)
                    } else if (inflater.needsInput() || inflater.needsDictionary()) {
                        break
                    }
                }
                val result = out.toByteArray()
                if (result.isEmpty()) null else String(result, Charsets.UTF_8)
            } finally {
                inflater.end()
            }
        }.getOrNull()

        return tryInflate(nowrap) ?: tryInflate(!nowrap) ?: String(bytes, Charsets.UTF_8)
    }
}

/**
 * Windowed progressive danmaku loader for a single active playback episode.
 * Calling [ensureWindowLoaded] around any playback timestamp fetches only the needed segment
 * window concurrently and caches results in memory for instant seek-back.
 */
class DanmakuEpisodeSession(
    val match: DanmakuPlatformMatch,
    private val fetcher: DanmakuRepository,
) {
    private val mutex = Mutex()
    private val loadedSegKeys = HashSet<String>()
    private val inFlightSegKeys = HashSet<String>()
    private val commentsBySeg = HashMap<String, List<DanmakuComment>>()

    @Volatile
    var comments: List<DanmakuComment> = emptyList()
        private set

    private fun buildRequiredSegments(positionMs: Long): List<String> {
        val safePos = positionMs.coerceAtLeast(0L)
        return when (match.platform) {
            "bili" -> listOf("all")
            "iqiyi" -> {
                val segStart = (safePos / 300_000L).toInt() + 1
                val maxSeg = if (match.durationSec > 0) (match.durationSec / 300) + 2 else segStart + 2
                (segStart..min(segStart + 1, maxSeg)).map { it.toString() }
            }
            "qq" -> {
                val span = match.segmentDurationMs.takeIf { it > 0L } ?: 30_000L
                val startBucket = (safePos / span) * span
                val endBucket = startBucket + span * 4L
                match.qqSegments.entries
                    .filter { it.key in startBucket..endBucket }
                    .sortedBy { it.key }
                    .map { it.value }
            }
            "mgtv" -> {
                val startMin = (safePos / 60_000L).toInt()
                val maxMin = if (match.durationSec > 0) (match.durationSec / 60) + 1 else startMin + 4
                (startMin..min(startMin + 3, maxMin)).map { it.toString() }
            }
            else -> emptyList()
        }
    }

    suspend fun ensureWindowLoaded(positionMs: Long): List<DanmakuComment> {
        val needed = buildRequiredSegments(positionMs)
        if (needed.isEmpty()) return comments

        val toFetch = mutex.withLock {
            needed.filter { key -> key !in loadedSegKeys && key !in inFlightSegKeys }.also { list ->
                inFlightSegKeys.addAll(list)
            }
        }
        if (toFetch.isEmpty()) return comments

        try {
            val fetchedPairs = coroutineScope {
                toFetch.map { segKey ->
                    async(Dispatchers.IO) {
                        segKey to runCatching { fetcher.fetchSegmentComments(match, segKey) }
                            .getOrDefault(emptyList())
                    }
                }.awaitAll()
            }
            return mutex.withLock {
                for ((segKey, list) in fetchedPairs) {
                    inFlightSegKeys.remove(segKey)
                    loadedSegKeys.add(segKey)
                    if (list.isNotEmpty()) {
                        commentsBySeg[segKey] = list
                    }
                }
                val merged = ArrayList<DanmakuComment>(commentsBySeg.values.sumOf { it.size })
                for (segList in commentsBySeg.values) {
                    merged.addAll(segList)
                }
                merged.sortBy { it.timeMs }
                comments = merged
                merged
            }
        } catch (ce: CancellationException) {
            mutex.withLock { inFlightSegKeys.removeAll(toFetch.toSet()) }
            throw ce
        } catch (_: Throwable) {
            mutex.withLock { inFlightSegKeys.removeAll(toFetch.toSet()) }
            return comments
        }
    }

    /**
     * Fetches ALL danmaku segments for the entire episode (bounded 4-way concurrency) so offline
     * video caches play back full-episode danmaku cleanly without any network connection.
     */
    suspend fun fetchAllComments(durationSecHint: Int = 0): List<DanmakuComment> {
        val durSec = max(match.durationSec, durationSecHint).let { if (it > 0) it else 3600 }
        val allSegKeys: List<String> = when (match.platform) {
            "bili" -> listOf("all")
            "iqiyi" -> {
                val maxSeg = ((durSec / 300) + 2).coerceIn(1, 60)
                (1..maxSeg).map { it.toString() }
            }
            "qq" -> match.qqSegments.entries.sortedBy { it.key }.map { it.value }
            "mgtv" -> {
                val maxMin = ((durSec / 60) + 1).coerceIn(1, 240)
                (0..maxMin).map { it.toString() }
            }
            else -> emptyList()
        }
        if (allSegKeys.isEmpty()) return comments

        val missing = mutex.withLock {
            allSegKeys.filter { it !in loadedSegKeys && it !in inFlightSegKeys }.also {
                inFlightSegKeys.addAll(it)
            }
        }
        if (missing.isEmpty()) return comments

        try {
            for (batch in missing.chunked(4)) {
                val pairs = coroutineScope {
                    batch.map { segKey ->
                        async(Dispatchers.IO) {
                            segKey to runCatching { fetcher.fetchSegmentComments(match, segKey) }
                                .getOrDefault(emptyList())
                        }
                    }.awaitAll()
                }
                mutex.withLock {
                    for ((segKey, list) in pairs) {
                        inFlightSegKeys.remove(segKey)
                        loadedSegKeys.add(segKey)
                        if (list.isNotEmpty()) {
                            commentsBySeg[segKey] = list
                        }
                    }
                }
            }
            return mutex.withLock {
                val seen = HashSet<String>()
                val merged = ArrayList<DanmakuComment>(commentsBySeg.values.sumOf { it.size })
                for (segList in commentsBySeg.values) {
                    for (item in segList) {
                        val dedup = "${item.timeMs / 500L}:${item.mode}:${item.text}"
                        if (seen.add(dedup)) {
                            merged.add(item)
                        }
                    }
                }
                merged.sortBy { it.timeMs }
                comments = merged
                merged
            }
        } catch (ce: CancellationException) {
            mutex.withLock { inFlightSegKeys.removeAll(missing.toSet()) }
            throw ce
        } catch (_: Throwable) {
            mutex.withLock { inFlightSegKeys.removeAll(missing.toSet()) }
            return comments
        }
    }
}

class DanmakuRepository(
    private val ioDispatcher: CoroutineDispatcher = Dispatchers.IO,
) {
    private val tag = "AuvDanmaku"
    private val deviceId = UUID.randomUUID().toString().replace("-", "")
    private val json = Json { ignoreUnknownKeys = true; isLenient = true }
    private val jsonMediaType = "application/json; charset=utf-8".toMediaType()
    private val client = OkHttpClient.Builder()
        .connectTimeout(4, TimeUnit.SECONDS)
        .readTimeout(6, TimeUnit.SECONDS)
        .callTimeout(8, TimeUnit.SECONDS)
        .retryOnConnectionFailure(true)
        .build()

    private val sessionCache = object : LinkedHashMap<String, DanmakuEpisodeSession>(16, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, DanmakuEpisodeSession>?): Boolean =
            size > 24
    }
    private val cacheMutex = Mutex()

    suspend fun resolveSession(query: DanmakuQuery, initialPositionMs: Long = 0L): DanmakuEpisodeSession? =
        withContext(ioDispatcher) {
            val epInfo = DanmakuMatcher.parseEpisodeQuery(
                episodeName = query.episodeName,
                episodeIndex = query.episodeIndex,
                totalRealEpisodes = query.totalRealEpisodes,
            )
            val titleInfo = DanmakuMatcher.parseTitleAndSeason(query.title, epInfo.seasonHint)
            if (titleInfo.baseNorm.isEmpty()) return@withContext null
            val searchKeyword = DanmakuMatcher.cleanSearchKeyword(query.title, epInfo.seasonHint)
            if (searchKeyword.isEmpty()) return@withContext null

            val cacheKey = "${titleInfo.rawNorm}::s${titleInfo.season ?: 0}::e${epInfo.episodeNumber ?: -1}::d${epInfo.varietyDate.orEmpty()}::p${epInfo.varietyPart.orEmpty()}::m${epInfo.isMovie}"
            cacheMutex.withLock { sessionCache[cacheKey] }?.let { cached ->
                cached.ensureWindowLoaded(initialPositionMs)
                return@withContext cached
            }

            val candidates = coroutineScope {
                val qqJob = async { runCatching { matchTencent(searchKeyword, query, titleInfo, epInfo) }.getOrNull() }
                val iqiyiJob = async { runCatching { matchIqiyi(searchKeyword, query, titleInfo, epInfo) }.getOrNull() }
                val mgtvJob = async { runCatching { matchMango(searchKeyword, query, titleInfo, epInfo) }.getOrNull() }
                val biliJob = async { runCatching { matchBilibili(searchKeyword, query, titleInfo, epInfo) }.getOrNull() }
                listOfNotNull(qqJob.await(), iqiyiJob.await(), mgtvJob.await(), biliJob.await())
            }

            val ranked = candidates
                .filter { it.confidence >= 75 && DanmakuMatcher.isDurationCompatible(query.durationSec, it.durationSec) }
                .sortedWith(
                    compareByDescending<DanmakuPlatformMatch> { it.confidence }
                        .thenBy { platformPriority(it.platform) },
                )

            if (ranked.isEmpty()) {
                Log.d(tag, "No high-confidence danmaku match for '${query.title}' ep='${query.episodeName}'")
                return@withContext null
            }

            for (candidate in ranked) {
                val session = DanmakuEpisodeSession(candidate, this@DanmakuRepository)
                val initialComments = session.ensureWindowLoaded(initialPositionMs)
                if (initialComments.isNotEmpty() || candidate == ranked.last()) {
                    Log.i(
                        tag,
                        "Matched danmaku platform=${candidate.platform} id=${candidate.episodeId} " +
                            "title='${candidate.title}' ep='${candidate.episodeLabel}' " +
                            "conf=${candidate.confidence} initialCount=${initialComments.size}",
                    )
                    cacheMutex.withLock { sessionCache[cacheKey] = session }
                    return@withContext session
                }
            }
            null
        }

    private fun platformPriority(platform: String): Int = when (platform) {
        "iqiyi" -> 0
        "qq" -> 1
        "mgtv" -> 2
        "bili" -> 3
        else -> 9
    }

    internal fun fetchSegmentComments(match: DanmakuPlatformMatch, segKey: String): List<DanmakuComment> {
        return when (match.platform) {
            "qq" -> {
                val url = "https://dm.video.qq.com/barrage/segment/${match.episodeId}/$segKey"
                val raw = httpGetString(url, referer = "https://v.qq.com/") ?: return emptyList()
                DanmakuMatcher.parseTencentSegmentJson(raw, json)
            }
            "iqiyi" -> {
                val tvid = match.episodeId
                if (tvid.length < 4) return emptyList()
                val t1 = tvid.substring(tvid.length - 4, tvid.length - 2)
                val t2 = tvid.substring(tvid.length - 2)
                val url = "https://cmts.iqiyi.com/bullet/$t1/$t2/${tvid}_300_$segKey.z"
                val bytes = httpGetBytes(url, referer = "https://www.iqiyi.com/") ?: return emptyList()
                val xml = DanmakuMatcher.inflateZlibOrDeflate(bytes, nowrap = false)
                DanmakuMatcher.parseIqiyiXml(xml)
            }
            "mgtv" -> {
                if (match.mgtvCdnHost.isBlank() || match.mgtvCdnVersion.isBlank()) return emptyList()
                val host = match.mgtvCdnHost.removePrefix("https://").removePrefix("http://").trimEnd('/')
                val ver = match.mgtvCdnVersion.trim('/')
                val url = "https://$host/$ver/$segKey.json"
                val raw = httpGetString(url, referer = "https://www.mgtv.com/") ?: return emptyList()
                DanmakuMatcher.parseMangoSegmentJson(raw, json)
            }
            "bili" -> {
                val url = "https://comment.bilibili.com/${match.episodeId}.xml"
                val bytes = httpGetBytes(
                    url,
                    referer = "https://www.bilibili.com/",
                    cookie = "buvid3=infoc;",
                ) ?: return emptyList()
                val xml = DanmakuMatcher.inflateZlibOrDeflate(bytes, nowrap = true)
                DanmakuMatcher.parseBilibiliXml(xml)
            }
            else -> emptyList()
        }
    }

    // --- Platform 1: Tencent Video (腾讯视频) ---

    private fun matchTencent(
        searchKeyword: String,
        query: DanmakuQuery,
        titleInfo: ParsedTitleInfo,
        epInfo: ParsedEpisodeInfo,
    ): DanmakuPlatformMatch? {
        val searchBody = """{"version":"24072901","clientType":1,"filterValue":"","uuid":"auv-$deviceId","retry":0,"query":${jsonQuote(searchKeyword)},"pagenum":0,"pagesize":8,"queryFrom":0,"searchDatakey":""}"""
        val raw = httpPostJson(
            url = "https://pbaccess.video.qq.com/trpc.videosearch.mobile_search.MultiTerminalSearch/MbSearch?vplatform=2",
            jsonBody = searchBody,
            origin = "https://v.qq.com",
            referer = "https://v.qq.com/",
        ) ?: return null
        val root = runCatching { json.parseToJsonElement(raw).jsonObject }.getOrNull() ?: return null
        val itemList = root["data"]?.asObj()?.get("normalList")?.asObj()?.get("itemList") as? JsonArray
            ?: return null

        data class QqCandidate(val cid: String, val title: String, val score: Int, val isMovieType: Boolean)
        val candidates = ArrayList<QqCandidate>()
        for (el in itemList) {
            val obj = el.asObj() ?: continue
            val cid = obj["doc"]?.asObj()?.get("id")?.asStr().orEmpty().trim()
            if (cid.length < 10 || !cid.all { it.isLetterOrDigit() }) continue
            val vInfo = obj["videoInfo"]?.asObj() ?: continue
            val candTitle = vInfo["title"]?.asStr().orEmpty()
            val candYear = vInfo["year"]?.asStr().orEmpty()
            val typeName = vInfo["typeName"]?.asStr().orEmpty()
            val score = DanmakuMatcher.scoreTitleCandidate(titleInfo, candTitle, query.year, candYear)
            if (score >= 75) {
                candidates.add(QqCandidate(cid, DanmakuMatcher.stripHtml(candTitle), score, typeName.contains("电影")))
            }
        }
        val best = candidates.maxByOrNull { it.score } ?: return null

        val firstPage = fetchTencentEpisodePage(best.cid, "") ?: return null
        var matchedEp = findTencentEpisode(firstPage.episodes, epInfo, best.isMovieType)

        if (matchedEp == null && firstPage.tabs.isNotEmpty()) {
            val targetTab = selectTencentTab(firstPage.tabs, epInfo)
            if (targetTab != null && targetTab.pageContext.isNotBlank()) {
                val tabPage = fetchTencentEpisodePage(best.cid, targetTab.pageContext)
                if (tabPage != null) {
                    matchedEp = findTencentEpisode(tabPage.episodes, epInfo, best.isMovieType)
                }
            }
        }
        val ep = matchedEp ?: return null

        val baseRaw = httpGetString("https://dm.video.qq.com/barrage/base/${ep.vid}", referer = "https://v.qq.com/")
            ?: return null
        val baseObj = runCatching { json.parseToJsonElement(baseRaw).jsonObject }.getOrNull() ?: return null
        val spanMs = baseObj["segment_span"]?.asStr()?.toLongOrNull() ?: 30_000L
        val segIndexObj = baseObj["segment_index"]?.asObj() ?: return null
        val segMap = LinkedHashMap<Long, String>(segIndexObj.size)
        for ((k, v) in segIndexObj) {
            val offsetMs = k.toLongOrNull() ?: continue
            val segName = v.asObj()?.get("segment_name")?.asStr().orEmpty()
            if (segName.isNotBlank()) segMap[offsetMs] = segName
        }
        if (segMap.isEmpty()) return null

        return DanmakuPlatformMatch(
            platform = "qq",
            title = best.title,
            episodeLabel = ep.title,
            episodeId = ep.vid,
            clipId = best.cid,
            durationSec = ep.durationSec,
            confidence = best.score,
            segmentDurationMs = spanMs,
            qqSegments = segMap,
        )
    }

    private data class QqEpisode(val vid: String, val title: String, val durationSec: Int, val isTrailer: Boolean)
    private data class QqTab(val text: String, val pageContext: String)
    private data class QqEpisodePage(val episodes: List<QqEpisode>, val tabs: List<QqTab>)

    private fun fetchTencentEpisodePage(cid: String, pageContext: String): QqEpisodePage? {
        val body = """{"page_params":{"req_from":"web_vsite","page_id":"vsite_episode_list","page_type":"detail_operation","id_type":"1","page_size":"100","cid":${jsonQuote(cid)},"vid":"","lid":"","page_num":"","page_context":${jsonQuote(pageContext)},"detail_page_type":"1"},"has_cache":1}"""
        val raw = httpPostJson(
            url = "https://pbaccess.video.qq.com/trpc.universal_backend_service.page_server_rpc.PageServer/GetPageData?video_appid=3000010&vplatform=2&vversion_name=8.2.96",
            jsonBody = body,
            origin = "https://v.qq.com",
            referer = "https://v.qq.com/",
        ) ?: return null
        val root = runCatching { json.parseToJsonElement(raw).jsonObject }.getOrNull() ?: return null
        val modules = root["data"]?.asObj()?.get("module_list_datas") as? JsonArray ?: return null

        val episodes = ArrayList<QqEpisode>()
        val tabs = ArrayList<QqTab>()
        for (modEl in modules) {
            val modDatas = modEl.asObj()?.get("module_datas") as? JsonArray ?: continue
            for (md in modDatas) {
                val mdObj = md.asObj() ?: continue
                val tabsRaw = mdObj["module_params"]?.asObj()?.get("tabs")?.asStr()
                if (!tabsRaw.isNullOrBlank() && tabsRaw.startsWith("[")) {
                    runCatching {
                        val arr = json.parseToJsonElement(tabsRaw).jsonArray
                        for (t in arr) {
                            val to = t.asObj() ?: continue
                            val txt = to["text"]?.asStr().orEmpty()
                            val ctx = to["page_context"]?.asStr().orEmpty()
                            if (ctx.isNotBlank()) tabs.add(QqTab(txt, ctx))
                        }
                    }
                }
                val itemDatas = mdObj["item_data_lists"]?.asObj()?.get("item_datas") as? JsonArray ?: continue
                for (itEl in itemDatas) {
                    val params = itEl.asObj()?.get("item_params")?.asObj() ?: continue
                    val vid = params["vid"]?.asStr().orEmpty().trim()
                    if (vid.isEmpty()) continue
                    val title = params["c_title_output"]?.asStr().orEmpty()
                        .ifBlank { params["title"]?.asStr().orEmpty() }
                    val isTrailer = params["is_trailer"]?.asStr() == "1" || DanmakuMatcher.isBonusOrTrailer(title)
                    val dur = DanmakuMatcher.parseDurationTextToSec(params["duration"]?.asStr())
                    episodes.add(QqEpisode(vid, title, dur, isTrailer))
                }
            }
        }
        return QqEpisodePage(episodes, tabs)
    }

    private fun selectTencentTab(tabs: List<QqTab>, epInfo: ParsedEpisodeInfo): QqTab? {
        val targetEp = epInfo.episodeNumber
        if (targetEp != null) {
            val rangeRe = Regex("""(\d+)\s*[-~至]\s*(\d+)""")
            for (tab in tabs) {
                val m = rangeRe.find(tab.text) ?: continue
                val start = m.groupValues[1].toIntOrNull() ?: continue
                val end = m.groupValues[2].toIntOrNull() ?: continue
                if (targetEp in start..end) return tab
            }
        }
        val targetDate = epInfo.varietyDate
        if (targetDate != null) {
            val yearMonth = "${targetDate.substring(0, 4)}-${targetDate.substring(4, 6)}"
            tabs.firstOrNull { it.text.contains(yearMonth) || it.text.contains(targetDate.substring(0, 6)) }?.let {
                return it
            }
        }
        return null
    }

    private fun findTencentEpisode(
        episodes: List<QqEpisode>,
        epInfo: ParsedEpisodeInfo,
        isMovieType: Boolean,
    ): QqEpisode? {
        val mainEps = episodes.filter { !it.isTrailer }
        if (mainEps.isEmpty()) return null

        epInfo.varietyDate?.let { date ->
            val dateMatches = mainEps.filter {
                it.title.replace("-", "").replace(".", "").contains(date)
            }
            if (dateMatches.isNotEmpty()) {
                val part = epInfo.varietyPart
                if (!part.isNullOrBlank()) {
                    dateMatches.firstOrNull { it.title.contains(part) }?.let { return it }
                }
                return dateMatches.first()
            }
            return null
        }

        epInfo.episodeNumber?.let { targetNum ->
            mainEps.firstOrNull { ep ->
                val clean = ep.title.trim()
                clean.toIntOrNull() == targetNum ||
                    DanmakuMatcher.parseEpisodeQuery(clean, totalRealEpisodes = mainEps.size).episodeNumber == targetNum
            }?.let { return it }
            return null
        }

        if (epInfo.isMovie && (isMovieType || mainEps.size <= 2)) {
            return mainEps.maxByOrNull { it.durationSec } ?: mainEps.first()
        }
        return null
    }

    // --- Platform 2: iQiyi (爱奇艺) ---

    private fun matchIqiyi(
        searchKeyword: String,
        query: DanmakuQuery,
        titleInfo: ParsedTitleInfo,
        epInfo: ParsedEpisodeInfo,
    ): DanmakuPlatformMatch? {
        val searchUrl = "https://search.video.iqiyi.com/o?if=html5&key=${urlEncode(searchKeyword)}&pageNum=1&pos=1&pageSize=10"
        val raw = httpGetString(searchUrl, referer = "https://www.iqiyi.com/") ?: return null
        val root = runCatching { json.parseToJsonElement(raw).jsonObject }.getOrNull() ?: return null
        val docinfos = root["data"]?.asObj()?.get("docinfos") as? JsonArray ?: return null

        data class IqiyiCandidate(
            val albumId: Long,
            val title: String,
            val score: Int,
            val isMovie: Boolean,
            val movieTvId: Long?,
            val movieDurationSec: Int,
        )

        val candidates = ArrayList<IqiyiCandidate>()
        for (el in docinfos) {
            val info = el.asObj()?.get("albumDocInfo")?.asObj() ?: continue
            if (info["siteId"]?.asStr() != "iqiyi") continue
            val albumId = info["albumId"]?.asLong() ?: continue
            if (albumId <= 0L) continue
            val candTitle = info["albumTitle"]?.asStr().orEmpty()
            val candYear = info["releaseDate"]?.asStr().orEmpty()
            val channel = info["channel"]?.asStr().orEmpty()
            val score = DanmakuMatcher.scoreTitleCandidate(titleInfo, candTitle, query.year, candYear)
            if (score >= 75) {
                val firstVid = (info["videoinfos"] as? JsonArray)?.firstOrNull()?.asObj()
                val mvTvId = firstVid?.get("tvId")?.asLong()
                val mvDur = firstVid?.get("timeLength")?.asInt() ?: 0
                candidates.add(
                    IqiyiCandidate(
                        albumId = albumId,
                        title = DanmakuMatcher.stripHtml(candTitle),
                        score = score,
                        isMovie = channel.contains("电影"),
                        movieTvId = mvTvId,
                        movieDurationSec = mvDur,
                    ),
                )
            }
        }
        val best = candidates.maxByOrNull { it.score } ?: return null

        if (epInfo.isMovie && best.isMovie && best.movieTvId != null && best.movieTvId > 0L) {
            return DanmakuPlatformMatch(
                platform = "iqiyi",
                title = best.title,
                episodeLabel = "正片",
                episodeId = best.movieTvId.toString(),
                clipId = best.albumId.toString(),
                durationSec = best.movieDurationSec,
                confidence = best.score,
                segmentDurationMs = 300_000L,
            )
        }

        val page = if (epInfo.episodeNumber != null && epInfo.episodeNumber > 100) {
            ((epInfo.episodeNumber - 1) / 100) + 1
        } else {
            1
        }
        val listUrl = "https://pcw-api.iqiyi.com/albums/album/avlistinfo?aid=${best.albumId}&page=$page&size=100"
        val listRaw = httpGetString(listUrl, referer = "https://www.iqiyi.com/") ?: return null
        val listRoot = runCatching { json.parseToJsonElement(listRaw).jsonObject }.getOrNull() ?: return null
        val epsArr = listRoot["data"]?.asObj()?.get("epsodelist") as? JsonArray ?: return null

        data class IqiyiEp(val tvId: Long, val order: Int, val name: String, val durationSec: Int)
        val mainEps = ArrayList<IqiyiEp>()
        for (el in epsArr) {
            val obj = el.asObj() ?: continue
            val tvId = obj["tvId"]?.asLong() ?: continue
            if (tvId <= 0L) continue
            val contentType = obj["contentType"]?.asInt()
            if (contentType != null && contentType != 1) continue
            val name = obj["shortTitle"]?.asStr().orEmpty().ifBlank { obj["name"]?.asStr().orEmpty() }
            if (DanmakuMatcher.isBonusOrTrailer(name)) continue
            val order = obj["order"]?.asInt() ?: 0
            val dur = obj["timeLength"]?.asInt() ?: 0
            mainEps.add(IqiyiEp(tvId, order, name, dur))
        }
        if (mainEps.isEmpty()) return null

        val matched = when {
            epInfo.varietyDate != null -> {
                val hits = mainEps.filter { it.name.replace("-", "").contains(epInfo.varietyDate) }
                if (hits.isEmpty()) null else {
                    val part = epInfo.varietyPart
                    if (!part.isNullOrBlank()) hits.firstOrNull { it.name.contains(part) } ?: hits.first()
                    else hits.first()
                }
            }
            epInfo.episodeNumber != null -> {
                mainEps.firstOrNull { it.order == epInfo.episodeNumber }
                    ?: mainEps.firstOrNull {
                        DanmakuMatcher.parseEpisodeQuery(it.name, totalRealEpisodes = mainEps.size).episodeNumber == epInfo.episodeNumber
                    }
            }
            epInfo.isMovie && mainEps.size <= 2 -> mainEps.maxByOrNull { it.durationSec }
            else -> null
        } ?: return null

        return DanmakuPlatformMatch(
            platform = "iqiyi",
            title = best.title,
            episodeLabel = matched.name,
            episodeId = matched.tvId.toString(),
            clipId = best.albumId.toString(),
            durationSec = matched.durationSec,
            confidence = best.score,
            segmentDurationMs = 300_000L,
        )
    }

    // --- Platform 3: MangoTV (芒果TV) ---

    private fun matchMango(
        searchKeyword: String,
        query: DanmakuQuery,
        titleInfo: ParsedTitleInfo,
        epInfo: ParsedEpisodeInfo,
    ): DanmakuPlatformMatch? {
        val searchUrl = "https://mobileso.bz.mgtv.com/aphone/search/rebirth/v2?q=${urlEncode(searchKeyword)}" +
            "&_support=10100001&device=23127PN0CC&osVersion=16&appVersion=9.3.3" +
            "&did=$deviceId&mac=020000000000&seqId=$deviceId&ticket=&userId=0&osType=android&type=10&abroad=0"
        val raw = httpGetString(searchUrl, userAgent = "okhttp/3.12.13") ?: return null
        val root = runCatching { json.parseToJsonElement(raw).jsonObject }.getOrNull() ?: return null
        val contents = root["data"]?.asObj()?.get("contents") as? JsonArray ?: return null

        data class MangoCandidate(val clipId: String, val title: String, val score: Int)
        val candidates = ArrayList<MangoCandidate>()
        for (cEl in contents) {
            val cObj = cEl.asObj() ?: continue
            val cType = cObj["type"]?.asStr().orEmpty()
            if (!cType.startsWith("media")) continue
            val dataArr = cObj["data"] as? JsonArray ?: continue
            for (dEl in dataArr) {
                val dObj = dEl.asObj() ?: continue
                val clipId = dObj["clipId"]?.asStr().orEmpty().trim()
                if (clipId.isEmpty() || !clipId.all { it.isDigit() }) continue
                val candTitle = dObj["title"]?.asStr().orEmpty()
                val candYear = dObj["year"]?.asStr().orEmpty()
                val score = DanmakuMatcher.scoreTitleCandidate(titleInfo, candTitle, query.year, candYear)
                if (score >= 75) {
                    candidates.add(MangoCandidate(clipId, DanmakuMatcher.stripHtml(candTitle), score))
                }
            }
        }
        val best = candidates.maxByOrNull { it.score } ?: return null

        data class MangoEp(val vid: String, val title: String, val t1: String, val durationSec: Int)
        var matchedEp: MangoEp? = null
        val maxPages = if (epInfo.varietyDate != null || (epInfo.episodeNumber ?: 0) > 50) 3 else 1
        for (page in 1..maxPages) {
            val listUrl = "https://pcweb.api.mgtv.com/episode/list?collection_id=${best.clipId}&page=$page&size=50"
            val listRaw = httpGetString(listUrl, referer = "https://www.mgtv.com/") ?: break
            val listRoot = runCatching { json.parseToJsonElement(listRaw).jsonObject }.getOrNull() ?: break
            val arr = listRoot["data"]?.asObj()?.get("list") as? JsonArray ?: break
            if (arr.isEmpty()) break

            val mainEps = ArrayList<MangoEp>()
            for (el in arr) {
                val obj = el.asObj() ?: continue
                val vid = obj["video_id"]?.asStr().orEmpty().trim()
                if (vid.isEmpty()) continue
                val isIntact = obj["isIntact"]?.asStr()
                if (isIntact == "3") continue // trailer
                val t1 = obj["t1"]?.asStr().orEmpty()
                val t2 = obj["t2"]?.asStr().orEmpty()
                val combined = "$t1 $t2".trim()
                if (DanmakuMatcher.isBonusOrTrailer(combined)) continue
                val dur = DanmakuMatcher.parseDurationTextToSec(obj["time"]?.asStr())
                mainEps.add(MangoEp(vid, combined, t1, dur))
            }

            matchedEp = when {
                epInfo.varietyDate != null -> {
                    val hits = mainEps.filter {
                        it.title.replace("-", "").replace(".", "").contains(epInfo.varietyDate)
                    }
                    if (hits.isEmpty()) null else {
                        val part = epInfo.varietyPart
                        if (!part.isNullOrBlank()) hits.firstOrNull { it.title.contains(part) } ?: hits.first()
                        else hits.first()
                    }
                }
                epInfo.episodeNumber != null -> {
                    mainEps.firstOrNull { ep ->
                        ep.t1.trim().toIntOrNull() == epInfo.episodeNumber ||
                            DanmakuMatcher.parseEpisodeQuery(ep.title, totalRealEpisodes = mainEps.size).episodeNumber == epInfo.episodeNumber
                    }
                }
                epInfo.isMovie && mainEps.size <= 2 -> mainEps.maxByOrNull { it.durationSec }
                else -> null
            }
            if (matchedEp != null) break
        }
        val ep = matchedEp ?: return null

        val ctlUrl = "https://galaxy.bz.mgtv.com/getctlbarrage?version=8.1.39&abroad=0&os=10.0&platform=0" +
            "&deviceid=$deviceId&vid=${ep.vid}&cid=${best.clipId}"
        val ctlRaw = httpGetString(ctlUrl, referer = "https://www.mgtv.com/") ?: return null
        val ctlRoot = runCatching { json.parseToJsonElement(ctlRaw).jsonObject }.getOrNull() ?: return null
        val ctlData = ctlRoot["data"]?.asObj() ?: return null
        val cdnVer = ctlData["cdn_version"]?.asStr().orEmpty()
        val cdnList = ctlData["cdn_list"]?.asStr().orEmpty()
        val cdnHost = cdnList.split(',').firstOrNull { it.isNotBlank() }?.trim().orEmpty()
        if (cdnHost.isBlank() || cdnVer.isBlank()) return null

        return DanmakuPlatformMatch(
            platform = "mgtv",
            title = best.title,
            episodeLabel = ep.title,
            episodeId = ep.vid,
            clipId = best.clipId,
            durationSec = ep.durationSec,
            confidence = best.score,
            segmentDurationMs = 60_000L,
            mgtvCdnHost = cdnHost,
            mgtvCdnVersion = cdnVer,
        )
    }

    // --- Platform 4: Bilibili (番剧 + 影视) ---

    private fun matchBilibili(
        searchKeyword: String,
        query: DanmakuQuery,
        titleInfo: ParsedTitleInfo,
        epInfo: ParsedEpisodeInfo,
    ): DanmakuPlatformMatch? {
        data class BiliSeasonCandidate(val seasonId: Long, val title: String, val score: Int, val isMovie: Boolean)
        val candidates = ArrayList<BiliSeasonCandidate>()

        for (searchType in listOf("media_bangumi", "media_ft")) {
            val url = "https://api.bilibili.com/x/web-interface/search/type?search_type=$searchType&keyword=${urlEncode(searchKeyword)}"
            val raw = httpGetString(url, referer = "https://www.bilibili.com/", cookie = "buvid3=infoc;") ?: continue
            val root = runCatching { json.parseToJsonElement(raw).jsonObject }.getOrNull() ?: continue
            val results = root["data"]?.asObj()?.get("result") as? JsonArray ?: continue
            for (el in results) {
                val obj = el.asObj() ?: continue
                val ssid = obj["season_id"]?.asLong() ?: continue
                if (ssid <= 0L) continue
                val candTitle = obj["title"]?.asStr().orEmpty()
                val typeName = obj["season_type_name"]?.asStr().orEmpty()
                val score = DanmakuMatcher.scoreTitleCandidate(titleInfo, candTitle, query.year)
                if (score >= 75) {
                    candidates.add(BiliSeasonCandidate(ssid, DanmakuMatcher.stripHtml(candTitle), score, typeName.contains("电影")))
                }
            }
        }
        val best = candidates.maxByOrNull { it.score } ?: return null

        val seasonRaw = httpGetString(
            "https://api.bilibili.com/pgc/view/web/season?season_id=${best.seasonId}",
            referer = "https://www.bilibili.com/",
            cookie = "buvid3=infoc;",
        ) ?: return null
        val seasonRoot = runCatching { json.parseToJsonElement(seasonRaw).jsonObject }.getOrNull() ?: return null
        val epsArr = seasonRoot["result"]?.asObj()?.get("episodes") as? JsonArray ?: return null

        data class BiliEp(val cid: Long, val title: String, val longTitle: String, val durationSec: Int)
        val mainEps = ArrayList<BiliEp>()
        for (el in epsArr) {
            val obj = el.asObj() ?: continue
            val cid = obj["cid"]?.asLong() ?: continue
            if (cid <= 0L) continue
            val badge = obj["badge"]?.asStr().orEmpty()
            val title = obj["title"]?.asStr().orEmpty()
            val longTitle = obj["long_title"]?.asStr().orEmpty()
            if (badge.contains("预告") || DanmakuMatcher.isBonusOrTrailer("$title $longTitle")) continue
            val durMs = obj["duration"]?.asLong() ?: 0L
            mainEps.add(BiliEp(cid, title, longTitle, (durMs / 1000L).toInt()))
        }
        if (mainEps.isEmpty()) return null

        val matched = when {
            epInfo.varietyDate != null -> {
                mainEps.firstOrNull {
                    "${it.title} ${it.longTitle}".replace("-", "").contains(epInfo.varietyDate)
                }
            }
            epInfo.episodeNumber != null -> {
                mainEps.firstOrNull { ep ->
                    ep.title.trim().toIntOrNull() == epInfo.episodeNumber ||
                        DanmakuMatcher.parseEpisodeQuery(ep.title, totalRealEpisodes = mainEps.size).episodeNumber == epInfo.episodeNumber
                }
            }
            epInfo.isMovie && (best.isMovie || mainEps.size <= 2) -> mainEps.maxByOrNull { it.durationSec }
            else -> null
        } ?: return null

        return DanmakuPlatformMatch(
            platform = "bili",
            title = best.title,
            episodeLabel = matched.title.ifBlank { matched.longTitle },
            episodeId = matched.cid.toString(),
            clipId = best.seasonId.toString(),
            durationSec = matched.durationSec,
            confidence = best.score,
            segmentDurationMs = Long.MAX_VALUE,
        )
    }

    // --- HTTP Helpers ---

    private fun httpGetString(
        url: String,
        referer: String? = null,
        cookie: String? = null,
        userAgent: String = DEFAULT_UA,
    ): String? {
        val bytes = httpGetBytes(url, referer, cookie, userAgent) ?: return null
        return String(bytes, Charsets.UTF_8)
    }

    private fun httpGetBytes(
        url: String,
        referer: String? = null,
        cookie: String? = null,
        userAgent: String = DEFAULT_UA,
    ): ByteArray? {
        val reqBuilder = Request.Builder()
            .url(url)
            .header("User-Agent", userAgent)
            .header("Accept", "*/*")
        if (!referer.isNullOrBlank()) reqBuilder.header("Referer", referer)
        if (!cookie.isNullOrBlank()) reqBuilder.header("Cookie", cookie)
        return runCatching {
            client.newCall(reqBuilder.build()).execute().use { resp ->
                if (!resp.isSuccessful) return@use null
                resp.body?.bytes()
            }
        }.getOrNull()
    }

    private fun httpPostJson(
        url: String,
        jsonBody: String,
        origin: String? = null,
        referer: String? = null,
        userAgent: String = DEFAULT_UA,
    ): String? {
        val reqBuilder = Request.Builder()
            .url(url)
            .post(jsonBody.toRequestBody(jsonMediaType))
            .header("User-Agent", userAgent)
            .header("Accept", "application/json, text/plain, */*")
        if (!origin.isNullOrBlank()) reqBuilder.header("Origin", origin)
        if (!referer.isNullOrBlank()) reqBuilder.header("Referer", referer)
        return runCatching {
            client.newCall(reqBuilder.build()).execute().use { resp ->
                if (!resp.isSuccessful) return@use null
                resp.body?.string()
            }
        }.getOrNull()
    }

    private fun urlEncode(value: String): String = URLEncoder.encode(value, "UTF-8")

    private fun jsonQuote(value: String): String = json.encodeToString(JsonPrimitive.serializer(), JsonPrimitive(value))

    private fun JsonElement.asObj(): JsonObject? = this as? JsonObject
    private fun JsonElement.asStr(): String? = (this as? JsonPrimitive)?.contentOrNull
    private fun JsonElement.asLong(): Long? = (this as? JsonPrimitive)?.let { it.longOrNull ?: it.contentOrNull?.toLongOrNull() }
    private fun JsonElement.asInt(): Int? = (this as? JsonPrimitive)?.let { it.intOrNull ?: it.contentOrNull?.toIntOrNull() }

    companion object {
        private const val DEFAULT_UA =
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

        val shared: DanmakuRepository by lazy { DanmakuRepository() }
    }
}

/**
 * Sub-millisecond floating-point Phase-Locked Loop (PLL) clock for butter-smooth 60/90/120Hz
 * danmaku scrolling.
 *
 * Eliminates the three classic sources of danmaku jitter:
 * 1. Integer nanosecond->millisecond truncation (`deltaNs / 1_000_000L` loses 40ms/s at 60/120Hz).
 * 2. Ignoring `playbackSpeed` (which causes repeated snap-forwards at 1.25x–2.0x).
 * 3. Hard threshold snapping on minor media-clock wobble (replaced with gentle ±12% PLL steering
 *    plus a strict forward-monotonicity guard while playing).
 */
class DanmakuSmoothClock {
    private var initialized: Boolean = false
    private var lastFrameNs: Long = 0L
    private var lastObservedMediaPosMs: Long = -1L
    var currentPosMs: Double = 0.0
        private set

    fun reset(initialPosMs: Long = 0L) {
        initialized = false
        lastFrameNs = 0L
        lastObservedMediaPosMs = -1L
        currentPosMs = initialPosMs.coerceAtLeast(0L).toDouble()
    }

    fun step(
        frameNanos: Long,
        mediaPosMs: Long,
        isPlaying: Boolean,
        playbackSpeed: Float = 1.0f,
    ): Double {
        val safeMediaLong = mediaPosMs.coerceAtLeast(0L)
        val safeMedia = safeMediaLong.toDouble()
        val safeSpeed = playbackSpeed.coerceIn(0.25f, 4.0f).toDouble()

        if (!initialized || lastFrameNs == 0L) {
            initialized = true
            lastFrameNs = frameNanos
            lastObservedMediaPosMs = safeMediaLong
            currentPosMs = safeMedia
            return currentPosMs
        }

        val dtMs = ((frameNanos - lastFrameNs) / 1_000_000.0).coerceIn(0.0, 50.0)
        lastFrameNs = frameNanos
        val mediaSampleChanged = safeMediaLong != lastObservedMediaPosMs
        lastObservedMediaPosMs = safeMediaLong

        if (!isPlaying) {
            if (kotlin.math.abs(safeMedia - currentPosMs) > 150.0) {
                currentPosMs = safeMedia
            }
            return currentPosMs
        }

        val advance = dtMs * safeSpeed
        val predicted = currentPosMs + advance
        val drift = safeMedia - predicted
        val absDrift = kotlin.math.abs(drift)

        currentPosMs = when {
            absDrift > 900.0 -> safeMedia
            !mediaSampleChanged || absDrift <= 35.0 -> predicted
            else -> {
                val maxCorrection = max(advance * 0.12, 0.4)
                val correction = (drift * 0.12).coerceIn(-maxCorrection, maxCorrection)
                val candidate = predicted + correction
                // Never step backwards on tiny clock wobble during forward playback
                max(currentPosMs, candidate)
            }
        }
        return currentPosMs
    }
}

/**
 * Pure-Kotlin 60/90/120fps danmaku lane scheduler & renderer model.
 * Keeps lanes collision-free across the top ~50% of the video stage so subtitles remain clear,
 * preserves in-flight bullets seamlessly across fullscreen/orientation resizes,
 * freezes smoothly on pause, and re-seeds instantaneously on seek.
 */
class DanmakuStageEngine(
    private var topAreaRatio: Float = 0.50f,
    private var maxLanes: Int = 6,
    private val scrollDurationMs: Long = 8_200L,
    private val fixedDurationMs: Long = 4_000L,
) {
    data class RenderedBullet(
        val comment: DanmakuComment,
        val lane: Int,
        val xPx: Float,
    )

    private class ActiveBullet(
        val comment: DanmakuComment,
        var lane: Int,
        val startTimeMs: Long,
        val durationMs: Long,
        var textWidthPx: Float,
    )

    private val activeScroll = ArrayList<ActiveBullet>(64)
    private val activeTop = ArrayList<ActiveBullet>(8)
    private val activeBottom = ArrayList<ActiveBullet>(4)

    private var lastTimelineMs: Double = -1.0
    private var nextCursorIdx: Int = 0
    private var lastCommentsIdentity: List<DanmakuComment>? = null
    private var lastCommentsSize: Int = 0
    private var lastLaneHeightPx: Float = 0f

    fun updateLayout(topAreaRatio: Float, maxLanes: Int) {
        this.topAreaRatio = topAreaRatio
        this.maxLanes = maxLanes
    }

    fun reset() {
        activeScroll.clear()
        activeTop.clear()
        activeBottom.clear()
        lastTimelineMs = -1.0
        nextCursorIdx = 0
        lastLaneHeightPx = 0f
    }

    fun step(
        positionMs: Long,
        comments: List<DanmakuComment>,
        canvasWidthPx: Float,
        canvasHeightPx: Float,
        laneHeightPx: Float,
        measureTextWidth: (String) -> Float,
    ): List<RenderedBullet> = step(
        positionMs = positionMs.toDouble(),
        comments = comments,
        canvasWidthPx = canvasWidthPx,
        canvasHeightPx = canvasHeightPx,
        laneHeightPx = laneHeightPx,
        measureTextWidth = measureTextWidth,
    )

    fun step(
        positionMs: Double,
        comments: List<DanmakuComment>,
        canvasWidthPx: Float,
        canvasHeightPx: Float,
        laneHeightPx: Float,
        measureTextWidth: (String) -> Float,
    ): List<RenderedBullet> {
        if (canvasWidthPx <= 0f || canvasHeightPx <= 0f || laneHeightPx <= 0f) {
            return emptyList()
        }
        val laneCount = ((canvasHeightPx * topAreaRatio) / laneHeightPx).toInt().coerceIn(3, maxLanes)
        val safePos = positionMs.coerceAtLeast(0.0)
        val safePosLong = safePos.toLong()

        // Smoothly re-measure existing bullets if font size changed (e.g. portrait <-> fullscreen)
        if (lastLaneHeightPx > 0f && kotlin.math.abs(laneHeightPx - lastLaneHeightPx) > 0.5f) {
            for (b in activeScroll) {
                b.textWidthPx = measureTextWidth(b.comment.text).coerceAtLeast(24f)
                if (b.lane >= laneCount) b.lane = laneCount - 1
            }
            for (b in activeTop) {
                b.textWidthPx = measureTextWidth(b.comment.text).coerceAtLeast(24f)
                if (b.lane >= laneCount) b.lane = (laneCount - 1).coerceAtLeast(0)
            }
            for (b in activeBottom) {
                b.textWidthPx = measureTextWidth(b.comment.text).coerceAtLeast(24f)
                b.lane = laneCount - 1
            }
        }
        lastLaneHeightPx = laneHeightPx

        // Detect comment list replacement (e.g. progressive segment merge or first arrival)
        val firstLoad = lastCommentsSize == 0 && comments.isNotEmpty()
        val commentsUpdated = comments !== lastCommentsIdentity || comments.size != lastCommentsSize
        val isSeek = lastTimelineMs < 0.0 || safePos < lastTimelineMs - 300.0 || safePos > lastTimelineMs + 1_800.0

        if (isSeek || firstLoad) {
            activeScroll.clear()
            activeTop.clear()
            activeBottom.clear()
            // Re-seed recent bullets within [safePos - 2600ms, safePos] so post-seek / initial screen populates smoothly
            val windowStart = (safePosLong - 2_600L).coerceAtLeast(0L)
            nextCursorIdx = lowerBound(comments, windowStart)
            spawnUpTo(safePosLong, comments, canvasWidthPx, laneCount, measureTextWidth)
        } else {
            if (commentsUpdated) {
                nextCursorIdx = lowerBound(comments, (lastTimelineMs.toLong() + 1L).coerceAtLeast(0L))
            }
            spawnUpTo(safePosLong, comments, canvasWidthPx, laneCount, measureTextWidth)
        }

        lastCommentsIdentity = comments
        lastCommentsSize = comments.size
        lastTimelineMs = safePos

        // Update positions & prune expired bullets with sub-millisecond floating-point precision
        val out = ArrayList<RenderedBullet>(activeScroll.size + activeTop.size + activeBottom.size)
        val scrollIt = activeScroll.iterator()
        while (scrollIt.hasNext()) {
            val b = scrollIt.next()
            val elapsed = safePos - b.startTimeMs.toDouble()
            if (elapsed < 0.0 || elapsed >= b.durationMs.toDouble()) {
                scrollIt.remove()
                continue
            }
            val frac = (elapsed / b.durationMs.toDouble()).toFloat()
            val xPx = canvasWidthPx - frac * (canvasWidthPx + b.textWidthPx)
            out.add(RenderedBullet(b.comment, b.lane, xPx))
        }

        val topIt = activeTop.iterator()
        while (topIt.hasNext()) {
            val b = topIt.next()
            val elapsed = safePos - b.startTimeMs.toDouble()
            if (elapsed < 0.0 || elapsed >= b.durationMs.toDouble()) {
                topIt.remove()
                continue
            }
            val xPx = (canvasWidthPx - b.textWidthPx) * 0.5f
            out.add(RenderedBullet(b.comment, b.lane, xPx))
        }

        val bottomIt = activeBottom.iterator()
        while (bottomIt.hasNext()) {
            val b = bottomIt.next()
            val elapsed = safePos - b.startTimeMs.toDouble()
            if (elapsed < 0.0 || elapsed >= b.durationMs.toDouble()) {
                bottomIt.remove()
                continue
            }
            val xPx = (canvasWidthPx - b.textWidthPx) * 0.5f
            out.add(RenderedBullet(b.comment, b.lane, xPx))
        }

        return out
    }

    private fun spawnUpTo(
        nowMs: Long,
        comments: List<DanmakuComment>,
        canvasWidthPx: Float,
        laneCount: Int,
        measureTextWidth: (String) -> Float,
    ) {
        var spawnedThisFrame = 0
        while (nextCursorIdx < comments.size) {
            val c = comments[nextCursorIdx]
            if (c.timeMs > nowMs) break
            nextCursorIdx += 1
            if (nowMs - c.timeMs > scrollDurationMs - 600L) continue
            if (spawnedThisFrame >= 16) continue

            val textWidth = measureTextWidth(c.text).coerceAtLeast(24f)
            when (c.mode) {
                DanmakuComment.MODE_TOP -> {
                    val maxTopLanes = min(2, laneCount)
                    val lane = (0 until maxTopLanes).firstOrNull { l -> activeTop.none { it.lane == l } }
                    if (lane != null) {
                        activeTop.add(ActiveBullet(c, lane, c.timeMs, fixedDurationMs, textWidth))
                        spawnedThisFrame += 1
                    }
                }
                DanmakuComment.MODE_BOTTOM -> {
                    if (activeBottom.isEmpty()) {
                        activeBottom.add(ActiveBullet(c, laneCount - 1, c.timeMs, fixedDurationMs, textWidth))
                        spawnedThisFrame += 1
                    }
                }
                else -> {
                    val dur = scrollDurationMs
                    val lane = findFreeScrollLane(c.timeMs, textWidth, dur, canvasWidthPx, laneCount)
                    if (lane != null) {
                        activeScroll.add(ActiveBullet(c, lane, c.timeMs, dur, textWidth))
                        spawnedThisFrame += 1
                    }
                }
            }
        }
    }

    private fun findFreeScrollLane(
        spawnMs: Long,
        newWidthPx: Float,
        newDurMs: Long,
        canvasWidthPx: Float,
        laneCount: Int,
    ): Int? {
        val gapPx = max(68f, canvasWidthPx * 0.075f)
        val newSpeed = (canvasWidthPx + newWidthPx) / newDurMs.toFloat()

        for (lane in 0 until laneCount) {
            var blocked = false
            for (existing in activeScroll) {
                if (existing.lane != lane) continue
                val elapsed = spawnMs - existing.startTimeMs
                if (elapsed < 0L || elapsed >= existing.durationMs) continue
                val existingSpeed = (canvasWidthPx + existing.textWidthPx) / existing.durationMs.toFloat()
                val existingLeft = canvasWidthPx - elapsed * existingSpeed
                val existingRight = existingLeft + existing.textWidthPx
                if (existingRight > canvasWidthPx - gapPx) {
                    blocked = true
                    break
                }
                // Catch-up check at left edge
                val existingRemainingMs = existing.durationMs - elapsed
                val newTravelToLeftEdgeMs = canvasWidthPx / newSpeed
                if (newTravelToLeftEdgeMs < existingRemainingMs) {
                    blocked = true
                    break
                }
            }
            if (!blocked) return lane
        }
        return null
    }

    private fun lowerBound(comments: List<DanmakuComment>, targetMs: Long): Int {
        var lo = 0
        var hi = comments.size
        while (lo < hi) {
            val mid = (lo + hi) ushr 1
            if (comments[mid].timeMs < targetMs) lo = mid + 1 else hi = mid
        }
        return lo
    }
}
