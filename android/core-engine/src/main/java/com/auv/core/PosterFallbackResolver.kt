package com.auv.core

enum class PosterFallbackKind(val label: String) {
    QUARK("夸克网盘"),
    UC("UC 网盘"),
    BAIDU("百度网盘"),
    ALI("阿里云盘"),
    PAN123("123 云盘"),
    TIANYI("天翼云盘"),
    YIDONG("移动云盘"),
    XUNLEI("迅雷云盘"),
    GENERIC_NETDISK("云盘资源"),
    AUV_APP("地道影视");

    val isNetdisk: Boolean
        get() = this != AUV_APP
}

object PosterFallbackResolver {
    private val UC_WORD_REGEX = Regex("""(^|[\s┃|·/_\-(（【])uc($|[\s┃|·/_\-)）】])""", RegexOption.IGNORE_CASE)
    private val GENERIC_NETDISK_KEYWORDS = listOf(
        "网盘",
        "云盘",
        "四盘",
        "三盘",
        "双盘",
        "多盘",
        "玩偶",
        "蜡笔",
        "木偶",
        "二小",
        "虎斑",
        "雷鲸",
        "盘搜",
        "小米盘",
        "欧歌",
        "小飒",
        "聚剧",
        "wogg",
        "yiso",
        "pansou",
        "pansearch",
        "alyp",
        "ucquark",
        "netdisk",
        "cloudpan",
    )

    fun hasUsablePosterUrl(rawUrl: String?): Boolean {
        val clean = rawUrl?.trim().orEmpty()
        if (clean.isEmpty()) return false
        val lower = clean.lowercase()
        if (lower == "null" || lower == "undefined" || lower == "none" || lower == "about:blank") {
            return false
        }
        return lower.startsWith("http://") ||
            lower.startsWith("https://") ||
            lower.startsWith("data:image/")
    }

    fun resolve(
        siteKey: String = "",
        siteName: String = "",
        vodId: String = "",
        vodName: String = "",
        vodRemarks: String? = null,
        siteCapability: String? = null,
        siteApi: String? = null,
        extraHints: List<String> = emptyList(),
    ): PosterFallbackKind {
        val primaryFields = buildList {
            if (!vodRemarks.isNullOrBlank()) add(vodRemarks)
            if (vodId.isNotBlank()) add(vodId)
            if (siteName.isNotBlank()) add(siteName)
            if (siteKey.isNotBlank()) add(siteKey)
            if (!siteApi.isNullOrBlank()) add(siteApi)
            addAll(extraHints.filter { it.isNotBlank() })
        }
        val primaryText = primaryFields.joinToString(" ")
        val primaryLower = primaryText.lowercase()
        val fullLower = "$primaryLower ${vodName.lowercase()}"

        detectSpecificDrive(primaryText, primaryLower)?.let { return it }
        if (vodName.isNotBlank()) {
            detectSpecificDrive(vodName, vodName.lowercase())?.let { return it }
        }

        val isNetdiskCapability = siteCapability.equals("netdisk", ignoreCase = true)
        val isNetdiskVodId = vodId.startsWith("ndpan::", ignoreCase = true) ||
            vodId.startsWith("ndagg::", ignoreCase = true) ||
            vodId.startsWith("ndshare::", ignoreCase = true)
        val hasGenericNetdiskCue = GENERIC_NETDISK_KEYWORDS.any { kw ->
            primaryLower.contains(kw) || fullLower.contains("pan.")
        }

        if (isNetdiskCapability || isNetdiskVodId || hasGenericNetdiskCue) {
            return PosterFallbackKind.GENERIC_NETDISK
        }
        return PosterFallbackKind.AUV_APP
    }

    fun resolveForVod(item: VodItem, site: TvBoxSite? = null): PosterFallbackKind = resolve(
        siteKey = item.siteKey,
        siteName = item.siteName.ifBlank { site?.name.orEmpty() },
        vodId = item.vodId,
        vodName = item.vodName,
        vodRemarks = item.vodRemarks,
        siteCapability = site?.capability,
        siteApi = site?.api,
    )

    fun resolveForDetail(detail: VodDetail, site: TvBoxSite? = null): PosterFallbackKind = resolve(
        siteKey = detail.siteKey,
        siteName = detail.siteName.ifBlank { site?.name.orEmpty() },
        vodId = detail.vodId,
        vodName = detail.vodName,
        vodRemarks = detail.vodRemarks,
        siteCapability = site?.capability,
        siteApi = site?.api,
        extraHints = detail.playLines.map { it.name },
    )

    fun resolveForHistory(item: WatchHistoryItem, site: TvBoxSite? = null): PosterFallbackKind = resolve(
        siteKey = item.siteKey,
        siteName = item.siteName.ifBlank { site?.name.orEmpty() },
        vodId = item.vodId,
        vodName = item.vodName,
        siteCapability = site?.capability,
        siteApi = site?.api,
        extraHints = listOf(item.lineName),
    )

    fun resolveForFollow(item: FollowedSeriesItem, site: TvBoxSite? = null): PosterFallbackKind = resolve(
        siteKey = item.lastBestSiteKey.orEmpty(),
        siteName = item.lastBestSiteName.orEmpty().ifBlank { site?.name.orEmpty() },
        vodId = item.lastBestVodId.orEmpty(),
        vodName = item.title,
        siteCapability = site?.capability,
        siteApi = site?.api,
    )

    private fun detectSpecificDrive(raw: String, lower: String): PosterFallbackKind? {
        if (lower.contains("quark") || raw.contains("夸克") || raw.contains("夸父")) {
            return PosterFallbackKind.QUARK
        }
        if (lower.contains("drive.uc.cn") ||
            lower.contains("uc网盘") ||
            lower.contains("uc盘") ||
            raw.contains("优视") ||
            UC_WORD_REGEX.containsMatchIn(raw)
        ) {
            return PosterFallbackKind.UC
        }
        if (lower.contains("baidu") || raw.contains("百度") || raw.contains("度盘")) {
            return PosterFallbackKind.BAIDU
        }
        if (lower.contains("aliyundrive") ||
            lower.contains("alipan") ||
            raw.contains("阿里云") ||
            raw.contains("阿里盘") ||
            raw.contains("小纸条") ||
            lower.contains("ali") && (raw.contains("盘") || lower.contains("pan"))
        ) {
            return PosterFallbackKind.ALI
        }
        if (lower.contains("123pan") ||
            lower.contains("pan123") ||
            lower.contains("123云盘") ||
            lower.contains("123盘") ||
            lower.contains("123684") ||
            lower.contains("123865")
        ) {
            return PosterFallbackKind.PAN123
        }
        if (lower.contains("cloud.189.cn") || raw.contains("天翼") || raw.contains("189云")) {
            return PosterFallbackKind.TIANYI
        }
        if (lower.contains("yun.139.com") || raw.contains("移动云") || raw.contains("彩云")) {
            return PosterFallbackKind.YIDONG
        }
        if (lower.contains("pan.xunlei.com") || raw.contains("迅雷")) {
            return PosterFallbackKind.XUNLEI
        }
        return null
    }
}
