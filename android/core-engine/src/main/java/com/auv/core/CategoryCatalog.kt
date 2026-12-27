package com.auv.core

/**
 * Shared pure helpers for the dedicated "分类" (Category) hub across Android Mobile & Android TV.
 * Hosts all categories dynamically exposed by the user's configured subscription sites (and falls
 * back seamlessly to built-in Douban categories when no subscription is configured).
 */
object CategoryCatalog {
    const val DOUBAN_SITE_KEY = "__douban__"
    const val FALLBACK_RECOMMEND_ID = "__cat_recommend__"

    data class CategorySiteOption(
        val siteKey: String,
        val displayName: String,
        val isDouban: Boolean = false,
        val isNetdisk: Boolean = false,
        val isAggregatePan: Boolean = false,
        val avgLatencyMs: Long = 0L,
        val site: TvBoxSite? = null,
    )

    fun isDoubanSite(siteKey: String, api: String = ""): Boolean {
        val k = siteKey.trim()
        return k.isEmpty() || k == DOUBAN_SITE_KEY || api.contains("DouDou", ignoreCase = true)
    }

    /**
     * Builds the ordered list of healthy sites shown in the "分类" hub's site strip.
     * - Excludes config/notice decorative entries.
     * - Prioritizes direct/CSP VOD sites (richest category lists), then single-portal netdisk sites,
     *   then aggregate pan sites, and appends Douban hot-list as a built-in fallback.
     */
    fun buildSiteOptions(
        healthySites: List<SiteWithHealth>,
        allConfiguredSites: List<TvBoxSite>,
    ): List<CategorySiteOption> {
        val pool: List<SiteWithHealth> = if (healthySites.isNotEmpty()) {
            healthySites.filter { it.site.capability != "config" && it.site.capability != "notice" }
        } else {
            allConfiguredSites
                .filter { it.capability != "config" && it.capability != "notice" }
                .map { SiteWithHealth(site = it, alive = true) }
        }

        if (pool.isEmpty()) {
            return listOf(
                CategorySiteOption(
                    siteKey = DOUBAN_SITE_KEY,
                    displayName = "豆瓣热播",
                    isDouban = true,
                ),
            )
        }

        val regularVod = mutableListOf<CategorySiteOption>()
        val singleNetdisk = mutableListOf<CategorySiteOption>()
        val aggregatePan = mutableListOf<CategorySiteOption>()
        val doubanList = mutableListOf<CategorySiteOption>()

        val seenKeys = LinkedHashSet<String>()
        for (entry in pool) {
            val s = entry.site
            if (!seenKeys.add(s.key)) continue
            val isDb = isDoubanSite(s.key, s.api)
            val opt = CategorySiteOption(
                siteKey = s.key,
                displayName = cleanSiteDisplayName(s.name, compact = true).ifBlank { s.name },
                isDouban = isDb,
                isNetdisk = s.capability == "netdisk",
                isAggregatePan = s.isAggregatePan,
                avgLatencyMs = entry.avgLatencyMs,
                site = s,
            )
            when {
                isDb -> doubanList.add(opt)
                s.isAggregatePan -> aggregatePan.add(opt)
                s.capability == "netdisk" -> singleNetdisk.add(opt)
                else -> regularVod.add(opt)
            }
        }

        val ordered = mutableListOf<CategorySiteOption>()
        ordered.addAll(regularVod)
        ordered.addAll(singleNetdisk)
        ordered.addAll(aggregatePan)
        if (doubanList.isNotEmpty()) {
            ordered.addAll(doubanList)
        } else {
            ordered.add(
                CategorySiteOption(
                    siteKey = DOUBAN_SITE_KEY,
                    displayName = "豆瓣热播",
                    isDouban = true,
                ),
            )
        }
        return ordered
    }

    /**
     * Picks the best default site key for the "分类" hub:
     * 1. Keep `preferredSiteKey` if it is still available in `options`.
     * 2. Else use `homeSiteKey` if it is a real non-Douban, non-aggregate-pan subscription site.
     * 3. Else pick the first healthy non-Douban, non-aggregate-pan subscription site.
     * 4. Else fall back to the first available option (or Douban).
     */
    fun pickDefaultSiteKey(
        options: List<CategorySiteOption>,
        preferredSiteKey: String? = null,
        homeSiteKey: String? = null,
    ): String {
        if (options.isEmpty()) return DOUBAN_SITE_KEY

        val pref = preferredSiteKey?.trim().orEmpty()
        if (pref.isNotEmpty() && options.any { it.siteKey == pref }) {
            return pref
        }

        val home = homeSiteKey?.trim().orEmpty()
        if (home.isNotEmpty()) {
            val homeOpt = options.firstOrNull { it.siteKey == home }
            if (homeOpt != null && !homeOpt.isDouban && !homeOpt.isAggregatePan) {
                return homeOpt.siteKey
            }
        }

        options.firstOrNull { !it.isDouban && !it.isAggregatePan }?.let { return it.siteKey }
        options.firstOrNull { !it.isDouban }?.let { return it.siteKey }
        return options.first().siteKey
    }

    /**
     * Normalizes & deduplicates raw `VodCategory` entries returned by a subscription site while
     * preserving upstream ordering. Synthesizes a single fallback entry when `categories` is empty
     * but `hasRecommend` is true so the category hub never renders an empty blank state.
     */
    fun normalizeCategories(
        raw: List<VodCategory>,
        hasRecommend: Boolean,
    ): List<VodCategory> {
        val seen = LinkedHashSet<String>()
        val out = mutableListOf<VodCategory>()
        for (cat in raw) {
            val id = cat.typeId.trim()
            val name = cat.typeName.trim()
            if (id.isEmpty() || name.isEmpty()) continue
            if (!seen.add(id)) continue
            out.add(VodCategory(typeId = id, typeName = name))
        }
        if (out.isEmpty() && hasRecommend) {
            out.add(VodCategory(typeId = FALLBACK_RECOMMEND_ID, typeName = "全部推荐"))
        }
        return out
    }

    fun pickInitialCategoryId(
        categories: List<VodCategory>,
        preferredTypeId: String? = null,
    ): String? {
        if (categories.isEmpty()) return null
        val pref = preferredTypeId?.trim().orEmpty()
        if (pref.isNotEmpty() && categories.any { it.typeId == pref }) {
            return pref
        }
        return categories.first().typeId
    }

    fun appendPageItems(
        existing: List<VodItem>,
        incoming: List<VodItem>,
    ): List<VodItem> {
        if (incoming.isEmpty()) return existing
        val seen = HashSet<String>(existing.size + incoming.size)
        val merged = ArrayList<VodItem>(existing.size + incoming.size)
        for (item in existing) {
            seen.add("${item.siteKey}::${item.vodId}")
            merged.add(item)
        }
        for (item in incoming) {
            if (seen.add("${item.siteKey}::${item.vodId}")) {
                merged.add(item)
            }
        }
        return merged
    }
}
