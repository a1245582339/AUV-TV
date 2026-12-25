package com.auv.core

/**
 * Pure Kotlin companion utilities for standard media title normalization, anti-trailer real
 * episode counting on `VodPlayLine`s, and cross-site episode matching for seamless relay playback.
 */
object MediaTitleNormalizer {
    private val BRACKET_TAG_RE = Regex("""\[[^\]]*]|\([^\)]*\)|【[^】]*】|（[^）]*）""")
    private val QUALITY_NOISE_RE = Regex(
        """(?i)\b(4k|8k|1080p|720p|2160p|hd|bd|uhd|hdr|remux|bluray|web-dl|h264|h265|hevc)\b|HD中字|中文字幕|国语|粤语|双语|超清|高清|蓝光|无删减|未删减|完整版|纯享版|抢先版|TC版|TS版""",
    )
    private val YEAR_SUFFIX_RE = Regex("""(?:19|20)\d{2}$""")
    private val PUNCT_SPACE_RE = Regex("""[\s\p{Punct}·•：:，,。！!？?、/\\\-_~～《》〈〉「」『』“”"']+""")
    private val NON_MAIN_EPISODE_RE = Regex("""(?i)(预告|花絮|彩蛋|抢先|片花|特辑|\bPV\b|采访|直播)""")
    private val EPISODE_NUM_RE = Regex("""第\s*(\d+)\s*[集期话回]|(?i)\bEP?\s*(\d+)\b|^(\d+)$""")

    fun normalizeTitle(raw: String): String {
        if (raw.isBlank()) return ""
        var s = raw.trim()
        // Keep season markers inside brackets if any before stripping generic bracket tags
        s = BRACKET_TAG_RE.replace(s) { m ->
            val inner = m.value
            if (inner.contains("季") || inner.contains("部") || Regex("""(?i)season\s*\d+|s\d+""").containsMatchIn(inner)) {
                inner.substring(1, inner.length - 1)
            } else {
                " "
            }
        }
        s = QUALITY_NOISE_RE.replace(s, " ")
        s = s.lowercase()
        s = PUNCT_SPACE_RE.replace(s, "")
        // Strip trailing release year only if string has substantial prefix (don't strip movie "2012" or "1917")
        if (s.length > 5) {
            s = YEAR_SUFFIX_RE.replace(s, "")
        }
        return s.trim()
    }

    fun isRealEpisodeName(name: String): Boolean {
        val clean = name.trim()
        if (clean.isEmpty()) return false
        return !NON_MAIN_EPISODE_RE.containsMatchIn(clean)
    }

    fun countRealEpisodesFromLines(lines: List<VodPlayLine>): Pair<Int, String> {
        var bestCount = 0
        var bestLatestName = ""
        for (line in lines) {
            val realEps = line.episodes.filter { isRealEpisodeName(it.name) && it.url.isNotBlank() }
            if (realEps.size > bestCount) {
                bestCount = realEps.size
                bestLatestName = realEps.lastOrNull()?.name.orEmpty()
            }
        }
        return bestCount to bestLatestName
    }

    fun extractEpisodeNumber(name: String): Int? {
        val clean = name.trim()
        val match = EPISODE_NUM_RE.find(clean) ?: return null
        for (i in 1 until match.groupValues.size) {
            val v = match.groupValues[i]
            if (v.isNotEmpty()) return v.toIntOrNull()
        }
        return null
    }

    /**
     * Locates the matching episode index on a target line across different sites.
     * Matches exact normalized name first, then episode number (e.g. "第12集" <-> "12" <-> "EP12"),
     * then falls back to `targetIndex` if within bounds.
     */
    fun findMatchingEpisodeIndex(
        episodes: List<VodEpisode>,
        targetIndex: Int,
        targetName: String,
    ): Int {
        if (episodes.isEmpty()) return 0
        val cleanTarget = targetName.trim()
        if (cleanTarget.isNotEmpty()) {
            val exactIdx = episodes.indexOfFirst { it.name.trim().equals(cleanTarget, ignoreCase = true) }
            if (exactIdx >= 0) return exactIdx

            val targetNum = extractEpisodeNumber(cleanTarget)
            if (targetNum != null) {
                val numIdx = episodes.indexOfFirst {
                    isRealEpisodeName(it.name) && extractEpisodeNumber(it.name) == targetNum
                }
                if (numIdx >= 0) return numIdx
            }
        }
        return targetIndex.coerceIn(0, episodes.lastIndex)
    }

    /**
     * Finds the index of the latest real main-feature episode on a play line (skipping trailing trailers/花絮).
     */
    fun findLatestRealEpisodeIndex(episodes: List<VodEpisode>): Int {
        if (episodes.isEmpty()) return 0
        for (i in episodes.indices.reversed()) {
            if (isRealEpisodeName(episodes[i].name)) return i
        }
        return episodes.lastIndex
    }
}
