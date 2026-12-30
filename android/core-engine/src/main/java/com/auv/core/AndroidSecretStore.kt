package com.auv.core

import android.content.Context
import android.content.SharedPreferences
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import uniffi.auv_core_ffi.NativeSecretStoreCallback
import java.util.UUID

/**
 * Persistent SharedPreferences store implementing Rust `auv-core`'s `NativeSecretStoreCallback`,
 * plus SWR page caching (home/detail/live), tombstone-aware watch history & follows persistence,
 * site health ledger storage, and personal netdisk multi-device sync metadata.
 */
class AndroidSecretStore(context: Context) : NativeSecretStoreCallback {
    private val prefs: SharedPreferences =
        context.applicationContext.getSharedPreferences("auv_core_store_v1", Context.MODE_PRIVATE)
    @PublishedApi
    internal val cachePrefs: SharedPreferences =
        context.applicationContext.getSharedPreferences("auv_page_cache_v1", Context.MODE_PRIVATE)

    val json = Json {
        ignoreUnknownKeys = true
        isLenient = true
        encodeDefaults = true
    }

    override fun getString(key: String): String? = prefs.getString(key, null)

    override fun setString(key: String, value: String) {
        prefs.edit().putString(key, value).apply()
    }

    override fun remove(key: String) {
        prefs.edit().remove(key).apply()
    }

    // --- Saved subscription & live URLs (stored separately) ---

    var vodSubUrl: String
        get() = prefs.getString(KEY_VOD_SUB_URL, "") ?: ""
        set(value) {
            val clean = value.trim()
            val prev = vodSubUrl
            val editor = prefs.edit().putString(KEY_VOD_SUB_URL, clean)
            if (clean != prev) {
                editor.putLong(KEY_SUBS_UPDATED_AT, System.currentTimeMillis())
            }
            editor.apply()
        }

    var liveSubUrl: String
        get() = prefs.getString(KEY_LIVE_SUB_URL, "") ?: ""
        set(value) {
            val clean = value.trim()
            val prev = liveSubUrl
            val editor = prefs.edit().putString(KEY_LIVE_SUB_URL, clean)
            if (clean != prev) {
                editor.putLong(KEY_SUBS_UPDATED_AT, System.currentTimeMillis())
            }
            editor.apply()
        }

    var subscriptionsUpdatedAtMs: Long
        get() = prefs.getLong(KEY_SUBS_UPDATED_AT, 0L)
        set(value) = prefs.edit().putLong(KEY_SUBS_UPDATED_AT, value).apply()

    var activeSiteKey: String
        get() = prefs.getString(KEY_ACTIVE_SITE_KEY, "") ?: ""
        set(value) = prefs.edit().putString(KEY_ACTIVE_SITE_KEY, value.trim()).apply()

    var autoCheckUpdates: Boolean
        get() = prefs.getBoolean(KEY_AUTO_CHECK_UPDATES, true)
        set(value) = prefs.edit().putBoolean(KEY_AUTO_CHECK_UPDATES, value).apply()

    var skippedUpdateVersion: String
        get() = prefs.getString(KEY_SKIPPED_VERSION, "") ?: ""
        set(value) = prefs.edit().putString(KEY_SKIPPED_VERSION, value).apply()

    var lastUpdateCheckAtMs: Long
        get() = prefs.getLong(KEY_LAST_UPDATE_CHECK_AT, 0L)
        set(value) = prefs.edit().putLong(KEY_LAST_UPDATE_CHECK_AT, value).apply()

    var danmakuEnabled: Boolean
        get() = prefs.getBoolean(KEY_DANMAKU_ENABLED, true)
        set(value) = prefs.edit().putBoolean(KEY_DANMAKU_ENABLED, value).apply()

    var hdrEnabled: Boolean
        get() = prefs.getBoolean(KEY_HDR_ENABLED, true)
        set(value) = prefs.edit().putBoolean(KEY_HDR_ENABLED, value).apply()

    // --- Per-Resource Intro/Outro Skip Configs ---

    private fun loadVodSkipMap(): MutableMap<String, VodSkipConfig> {
        val raw = prefs.getString(KEY_VOD_SKIP_CONFIGS, null) ?: return LinkedHashMap()
        return runCatching {
            json.decodeFromString<Map<String, VodSkipConfig>>(raw).toMutableMap()
        }.getOrDefault(LinkedHashMap())
    }

    fun getVodSkipConfig(siteKey: String, vodId: String, vodName: String): VodSkipConfig {
        val key = VodSkipPolicy.resolveKey(siteKey, vodId, vodName)
        if (key.isBlank()) return VodSkipConfig()
        val hit = loadVodSkipMap()[key] ?: return VodSkipConfig()
        return VodSkipConfig(
            introSec = VodSkipPolicy.clampSec(hit.introSec),
            outroSec = VodSkipPolicy.clampSec(hit.outroSec),
            updatedAtMs = hit.updatedAtMs,
        )
    }

    fun saveVodSkipConfig(
        siteKey: String,
        vodId: String,
        vodName: String,
        introSec: Int? = null,
        outroSec: Int? = null,
    ): VodSkipConfig {
        val key = VodSkipPolicy.resolveKey(siteKey, vodId, vodName)
        val cur = getVodSkipConfig(siteKey, vodId, vodName)
        val next = VodSkipConfig(
            introSec = introSec?.let { VodSkipPolicy.clampSec(it) } ?: cur.introSec,
            outroSec = outroSec?.let { VodSkipPolicy.clampSec(it) } ?: cur.outroSec,
            updatedAtMs = System.currentTimeMillis(),
        )
        if (key.isBlank()) return next
        val map = loadVodSkipMap()
        if (next.introSec == 0 && next.outroSec == 0) {
            map.remove(key)
        } else {
            map[key] = next
            if (map.size > VOD_SKIP_MAX_ENTRIES) {
                val keepKeys = map.entries
                    .sortedByDescending { it.value.updatedAtMs }
                    .take(VOD_SKIP_MAX_ENTRIES)
                    .map { it.key }
                    .toHashSet()
                map.keys.retainAll(keepKeys)
            }
        }
        prefs.edit().putString(KEY_VOD_SKIP_CONFIGS, json.encodeToString(map)).apply()
        return next
    }

    // --- Personal Netdisk Multi-Device Sync Metadata ---

    @Synchronized
    fun getOrCreateDeviceId(): String {
        val existing = prefs.getString(KEY_SYNC_DEVICE_ID, null)?.trim()
        if (!existing.isNullOrEmpty()) return existing
        val created = "and-${UUID.randomUUID().toString().replace("-", "").take(16)}"
        prefs.edit().putString(KEY_SYNC_DEVICE_ID, created).apply()
        return created
    }

    var syncDeviceName: String
        get() = prefs.getString(KEY_SYNC_DEVICE_NAME, "") ?: ""
        set(value) = prefs.edit().putString(KEY_SYNC_DEVICE_NAME, value.trim()).apply()

    var syncDriveProvider: String?
        get() = prefs.getString(KEY_SYNC_DRIVE_PROVIDER, null)?.trim()?.takeIf { it.isNotEmpty() }
        set(value) {
            val clean = value?.trim()?.takeIf { it.isNotEmpty() }
            val ed = prefs.edit()
            if (clean != null) ed.putString(KEY_SYNC_DRIVE_PROVIDER, clean) else ed.remove(KEY_SYNC_DRIVE_PROVIDER)
            ed.apply()
        }

    var syncGroupId: String?
        get() = prefs.getString(KEY_SYNC_GROUP_ID, null)?.trim()?.takeIf { it.isNotEmpty() }
        set(value) {
            val clean = value?.trim()?.takeIf { it.isNotEmpty() }
            val ed = prefs.edit()
            if (clean != null) ed.putString(KEY_SYNC_GROUP_ID, clean) else ed.remove(KEY_SYNC_GROUP_ID)
            ed.apply()
        }

    var syncLastVersion: Long
        get() = prefs.getLong(KEY_SYNC_LAST_VERSION, 0L)
        set(value) = prefs.edit().putLong(KEY_SYNC_LAST_VERSION, value).apply()

    fun loadLinkedDevices(): List<SyncedDeviceInfo> {
        val raw = prefs.getString(KEY_SYNC_LINKED_DEVICES, null) ?: return emptyList()
        return runCatching { json.decodeFromString<List<SyncedDeviceInfo>>(raw) }
            .getOrDefault(emptyList())
    }

    fun saveLinkedDevices(devices: List<SyncedDeviceInfo>) {
        prefs.edit().putString(KEY_SYNC_LINKED_DEVICES, json.encodeToString(devices)).apply()
    }

    fun clearSyncGroupMetadata(clearDriveSelection: Boolean = false) {
        val ed = prefs.edit()
            .remove(KEY_SYNC_GROUP_ID)
            .remove(KEY_SYNC_LINKED_DEVICES)
            .remove(KEY_SYNC_LAST_VERSION)
            .remove(KEY_SYNC_LAST_SYNCED_AT)
            .remove(KEY_SYNC_LAST_PULL_AT)
            .remove(LEGACY_SYNC_CONFIG_KEY)
            .putBoolean(KEY_SYNC_DIRTY, false)
        if (clearDriveSelection) {
            ed.remove(KEY_SYNC_DRIVE_PROVIDER)
        }
        ed.apply()
    }

    fun removeLegacyCloudflareSyncConfig() {
        if (prefs.contains(LEGACY_SYNC_CONFIG_KEY)) {
            prefs.edit().remove(LEGACY_SYNC_CONFIG_KEY).apply()
        }
    }

    var syncSourcesEnabled: Boolean
        get() = prefs.getBoolean(KEY_SYNC_SOURCES_ENABLED, true)
        set(value) = prefs.edit().putBoolean(KEY_SYNC_SOURCES_ENABLED, value).apply()

    var syncDirty: Boolean
        get() = prefs.getBoolean(KEY_SYNC_DIRTY, false)
        set(value) = prefs.edit().putBoolean(KEY_SYNC_DIRTY, value).apply()

    var syncLastPullAtMs: Long
        get() = prefs.getLong(KEY_SYNC_LAST_PULL_AT, 0L)
        set(value) = prefs.edit().putLong(KEY_SYNC_LAST_PULL_AT, value).apply()

    var syncLastSyncedAtMs: Long
        get() = prefs.getLong(KEY_SYNC_LAST_SYNCED_AT, 0L)
        set(value) = prefs.edit().putLong(KEY_SYNC_LAST_SYNCED_AT, value).apply()

    var siteHealthLedgerJson: String
        get() = prefs.getString(KEY_SITE_HEALTH_LEDGER, "") ?: ""
        set(value) = prefs.edit().putString(KEY_SITE_HEALTH_LEDGER, value).apply()

    // --- Cached subscription ---

    fun readCachedSubscription(): TvBoxSubscription? {
        val raw = cachePrefs.getString(KEY_CACHED_SUB, null) ?: return null
        return runCatching { json.decodeFromString<TvBoxSubscription>(raw) }.getOrNull()
    }

    fun writeCachedSubscription(sub: TvBoxSubscription) {
        cachePrefs.edit().putString(KEY_CACHED_SUB, json.encodeToString(sub)).apply()
    }

    // --- Generic SWR page cache ---

    data class CacheEntry<T>(val data: T, val updatedAtMs: Long, val isFresh: Boolean)

    inline fun <reified T> readSwrCache(cacheKey: String, freshTtlMs: Long): CacheEntry<T>? {
        val ts = cachePrefs.getLong("${cacheKey}__ts", 0L)
        if (ts <= 0L) return null
        val raw = cachePrefs.getString(cacheKey, null) ?: return null
        val decoded = runCatching { json.decodeFromString<T>(raw) }.getOrNull() ?: return null
        val isFresh = (System.currentTimeMillis() - ts) < freshTtlMs
        return CacheEntry(decoded, ts, isFresh)
    }

    inline fun <reified T> writeSwrCache(cacheKey: String, data: T) {
        val raw = json.encodeToString(data)
        cachePrefs.edit()
            .putString(cacheKey, raw)
            .putLong("${cacheKey}__ts", System.currentTimeMillis())
            .apply()
    }

    fun getPageCacheEntryCount(): Int {
        return cachePrefs.all.keys.count { !it.endsWith("__ts") }
    }

    fun clearPageCache() {
        cachePrefs.edit().clear().apply()
    }

    // --- Watch History (with soft-delete tombstones for conflict-free E2EE sync) ---

    fun loadAllWatchHistoryRaw(): List<WatchHistoryItem> {
        val raw = prefs.getString(KEY_WATCH_HISTORY, null) ?: return emptyList()
        val parsed = runCatching { json.decodeFromString<List<WatchHistoryItem>>(raw) }
            .getOrDefault(emptyList())
        return sanitizeWatchHistoryItems(parsed)
    }

    fun loadWatchHistory(): List<WatchHistoryItem> =
        loadAllWatchHistoryRaw().filter { !it.deleted }

    fun upsertWatchHistory(item: WatchHistoryItem) {
        val norm = item.normKey.ifBlank { MediaTitleNormalizer.normalizeTitle(item.vodName) }
        val list = loadAllWatchHistoryRaw().toMutableList()
        val existingMatch = list.firstOrNull {
            it.id == item.id ||
                (it.siteKey == item.siteKey && it.vodId == item.vodId && item.vodId.isNotBlank()) ||
                (norm.isNotBlank() && (it.normKey.ifBlank { MediaTitleNormalizer.normalizeTitle(it.vodName) }) == norm)
        }
        val effectivePic = item.vodPic.ifBlank { existingMatch?.vodPic.orEmpty() }
        val sameEpisodeAsExisting = existingMatch != null &&
            existingMatch.siteKey == item.siteKey &&
            existingMatch.vodId == item.vodId &&
            existingMatch.episodeIndex == item.episodeIndex
        val effectiveEpUrl = item.episodeUrl.ifBlank {
            if (sameEpisodeAsExisting) existingMatch?.episodeUrl.orEmpty() else ""
        }
        val effectiveLineSiteKey = item.lineSiteKey.ifBlank {
            if (sameEpisodeAsExisting) existingMatch?.lineSiteKey.orEmpty() else ""
        }
        val normalizedItem = item.copy(
            vodPic = effectivePic,
            episodeUrl = effectiveEpUrl,
            lineSiteKey = effectiveLineSiteKey,
            normKey = norm,
            deleted = false,
        )
        list.removeAll {
            it.id == normalizedItem.id ||
                (it.siteKey == normalizedItem.siteKey && it.vodId == normalizedItem.vodId && normalizedItem.vodId.isNotBlank()) ||
                (norm.isNotBlank() && (it.normKey.ifBlank { MediaTitleNormalizer.normalizeTitle(it.vodName) }) == norm)
        }
        list.add(0, normalizedItem)
        val sanitized = sanitizeWatchHistoryItems(list)
        prefs.edit().putString(KEY_WATCH_HISTORY, json.encodeToString(sanitized)).apply()
    }

    fun removeWatchHistoryItem(item: WatchHistoryItem): List<WatchHistoryItem> {
        val updated = removeWatchHistoryItemFromRaw(
            rawItems = loadAllWatchHistoryRaw(),
            itemId = item.id,
            siteKey = item.siteKey,
            vodId = item.vodId,
            vodName = item.vodName,
            normKeyHint = item.normKey,
        )
        prefs.edit().putString(KEY_WATCH_HISTORY, json.encodeToString(updated)).apply()
        return updated.filter { !it.deleted }
    }

    fun clearWatchHistory() {
        val now = System.currentTimeMillis()
        val tombstones = sanitizeWatchHistoryItems(
            loadAllWatchHistoryRaw().map {
                val norm = it.normKey.ifBlank { MediaTitleNormalizer.normalizeTitle(it.vodName) }
                it.copy(normKey = norm, deleted = true, updatedAtMs = maxOf(now, it.updatedAtMs + 1L))
            },
        )
        prefs.edit().putString(KEY_WATCH_HISTORY, json.encodeToString(tombstones)).apply()
    }

    fun saveMergedWatchHistory(items: List<WatchHistoryItem>) {
        val sanitized = sanitizeWatchHistoryItems(items)
        prefs.edit().putString(KEY_WATCH_HISTORY, json.encodeToString(sanitized)).apply()
    }

    // --- Followed Series (with soft-delete tombstones for E2EE sync) ---

    fun loadAllFollowsRaw(): List<FollowedSeriesItem> {
        val raw = prefs.getString(KEY_FOLLOW_SERIES, null) ?: return emptyList()
        val parsed = runCatching { json.decodeFromString<List<FollowedSeriesItem>>(raw) }
            .getOrDefault(emptyList())
        return sanitizeFollowedSeriesItems(parsed)
    }

    fun loadFollows(): List<FollowedSeriesItem> =
        loadAllFollowsRaw()
            .filter { !it.deleted && it.title.isNotBlank() }
            .sortedWith(
                compareByDescending<FollowedSeriesItem> { it.hasUnreadUpdate }
                    .thenByDescending { it.updatedAt },
            )

    fun findFollow(rawTitle: String, normKeyHint: String = ""): FollowedSeriesItem? {
        val targetNorm = normKeyHint.ifBlank { MediaTitleNormalizer.normalizeTitle(rawTitle) }
        if (targetNorm.isBlank()) return null
        return loadAllFollowsRaw().firstOrNull {
            !it.deleted && (it.normKey.ifBlank { MediaTitleNormalizer.normalizeTitle(it.title) }) == targetNorm
        }
    }

    fun upsertFollow(item: FollowedSeriesItem) {
        val norm = item.normKey.ifBlank { MediaTitleNormalizer.normalizeTitle(item.title) }
        if (norm.isBlank()) return
        val clean = item.copy(normKey = norm, deleted = false)
        val list = loadAllFollowsRaw().toMutableList()
        list.removeAll { (it.normKey.ifBlank { MediaTitleNormalizer.normalizeTitle(it.title) }) == norm }
        list.add(0, clean)
        val trimmed = list.take(50)
        prefs.edit().putString(KEY_FOLLOW_SERIES, json.encodeToString(trimmed)).apply()
    }

    fun unfollowByTitle(rawTitle: String, normKeyHint: String = "") {
        val norm = normKeyHint.ifBlank { MediaTitleNormalizer.normalizeTitle(rawTitle) }
        if (norm.isBlank()) return
        val now = System.currentTimeMillis()
        val list = loadAllFollowsRaw().toMutableList()
        val idx = list.indexOfFirst { (it.normKey.ifBlank { MediaTitleNormalizer.normalizeTitle(it.title) }) == norm }
        if (idx >= 0) {
            list[idx] = list[idx].copy(
                normKey = norm,
                deleted = true,
                hasUnreadUpdate = false,
                updatedAt = now,
            )
            prefs.edit().putString(KEY_FOLLOW_SERIES, json.encodeToString(list.take(50))).apply()
        }
    }

    fun markFollowRead(normKey: String, watchedEpisodeNumber: Int? = null) {
        if (normKey.isBlank()) return
        val list = loadAllFollowsRaw().toMutableList()
        val idx = list.indexOfFirst { !it.deleted && it.normKey == normKey }
        if (idx >= 0) {
            val cur = list[idx]
            val nextKnown = maxOf(
                cur.knownMaxEpisode,
                watchedEpisodeNumber ?: cur.latestEpisodeCount,
            )
            val stillUnread = cur.latestEpisodeCount > nextKnown
            list[idx] = cur.copy(
                knownMaxEpisode = nextKnown,
                hasUnreadUpdate = stillUnread,
                updatedAt = System.currentTimeMillis(),
            )
            prefs.edit().putString(KEY_FOLLOW_SERIES, json.encodeToString(list)).apply()
        }
    }

    fun dismissFollowAlert(normKey: String) {
        if (normKey.isBlank()) return
        val list = loadAllFollowsRaw().toMutableList()
        val idx = list.indexOfFirst { !it.deleted && it.normKey == normKey }
        if (idx >= 0) {
            val cur = list[idx]
            list[idx] = cur.copy(
                knownMaxEpisode = maxOf(cur.knownMaxEpisode, cur.latestEpisodeCount),
                hasUnreadUpdate = false,
                updatedAt = System.currentTimeMillis(),
            )
            prefs.edit().putString(KEY_FOLLOW_SERIES, json.encodeToString(list)).apply()
        }
    }

    fun saveMergedFollows(items: List<FollowedSeriesItem>) {
        val sanitized = sanitizeFollowedSeriesItems(items)
        prefs.edit().putString(KEY_FOLLOW_SERIES, json.encodeToString(sanitized)).apply()
    }

    /**
     * Hard-wipes local subscriptions, cached subscription, watch history, and followed series
     * WITHOUT generating soft-delete tombstones, so overwriting this device with a remote sync box
     * never deletes remote history or follows on subsequent sync pushes.
     */
    fun purgeLocalDataWithoutTombstones() {
        prefs.edit()
            .remove(KEY_VOD_SUB_URL)
            .remove(KEY_LIVE_SUB_URL)
            .remove(KEY_SUBS_UPDATED_AT)
            .remove(KEY_ACTIVE_SITE_KEY)
            .remove(KEY_WATCH_HISTORY)
            .remove(KEY_FOLLOW_SERIES)
            .remove(KEY_SITE_HEALTH_LEDGER)
            .putBoolean(KEY_SYNC_DIRTY, false)
            .apply()
        cachePrefs.edit().clear().apply()
    }

    fun clearVodSubscriptionLocal() {
        prefs.edit()
            .remove(KEY_VOD_SUB_URL)
            .remove(KEY_ACTIVE_SITE_KEY)
            .putLong(KEY_SUBS_UPDATED_AT, System.currentTimeMillis())
            .apply()
        cachePrefs.edit().remove(KEY_CACHED_SUB).apply()
    }

    fun clearLiveSubscriptionLocal() {
        prefs.edit()
            .remove(KEY_LIVE_SUB_URL)
            .putLong(KEY_SUBS_UPDATED_AT, System.currentTimeMillis())
            .apply()
    }

    companion object {
        private const val KEY_VOD_SUB_URL = "auv_vod_sub_url"
        private const val KEY_LIVE_SUB_URL = "auv_live_sub_url"
        private const val KEY_SUBS_UPDATED_AT = "auv_subs_updated_at_ms"
        private const val KEY_ACTIVE_SITE_KEY = "auv_active_site_key"
        private const val KEY_AUTO_CHECK_UPDATES = "auv_auto_check_updates"
        private const val KEY_SKIPPED_VERSION = "auv_skipped_update_version"
        private const val KEY_LAST_UPDATE_CHECK_AT = "auv_last_update_check_at_ms"
        private const val KEY_DANMAKU_ENABLED = "auv_danmaku_enabled"
        private const val KEY_HDR_ENABLED = "auv_hdr_enabled"
        private const val KEY_VOD_SKIP_CONFIGS = "auv_vod_skip_configs_v1"
        private const val VOD_SKIP_MAX_ENTRIES = 200
        private const val KEY_CACHED_SUB = "auv_cached_subscription_v1"
        private const val KEY_WATCH_HISTORY = "auv_watch_history_v1"
        private const val KEY_FOLLOW_SERIES = "auv_follow_series_v1"
        private const val KEY_SYNC_DEVICE_ID = "auv_sync_device_id_v2"
        private const val KEY_SYNC_DEVICE_NAME = "auv_sync_device_name_v2"
        private const val KEY_SYNC_DRIVE_PROVIDER = "auv_sync_drive_provider_v2"
        private const val KEY_SYNC_GROUP_ID = "auv_sync_group_id_v2"
        private const val KEY_SYNC_LINKED_DEVICES = "auv_sync_linked_devices_v2"
        private const val KEY_SYNC_LAST_VERSION = "auv_sync_last_version_v2"
        private const val LEGACY_SYNC_CONFIG_KEY = "auv_e2ee_sync_config_v1"
        private const val KEY_SYNC_SOURCES_ENABLED = "auv_sync_sources_enabled_v1"
        private const val KEY_SYNC_DIRTY = "auv_sync_dirty_v1"
        private const val KEY_SYNC_LAST_PULL_AT = "auv_sync_last_pull_ms_v1"
        private const val KEY_SYNC_LAST_SYNCED_AT = "auv_sync_last_synced_ms_v1"
        private const val KEY_SITE_HEALTH_LEDGER = "auv_site_health_ledger_v1"

        const val HOME_FRESH_MS = 10 * 60 * 1000L
        const val DETAIL_FRESH_MS = 60 * 60 * 1000L
        const val LIVE_FRESH_MS = 30 * 60 * 1000L
        const val FOREGROUND_SYNC_PULL_INTERVAL_MS = 5 * 60 * 1000L

        /**
         * Sorts watch history newest-first, deduplicates identical normalized titles, and guarantees
         * every retained item has a non-blank, strictly unique [WatchHistoryItem.id] so Compose
         * LazyRow/LazyColumn keys can never collide even when two seasons/entries share a netdisk
         * `siteKey::vodId` or arrive from cross-platform sync.
         */
        fun sanitizeWatchHistoryItems(
            rawItems: List<WatchHistoryItem>,
            limit: Int = 80,
        ): List<WatchHistoryItem> {
            if (rawItems.isEmpty()) return emptyList()
            val sorted = rawItems.sortedByDescending { it.updatedAtMs }
            val seenNormKeys = HashSet<String>(sorted.size)
            val seenIds = HashSet<String>(sorted.size)
            val result = ArrayList<WatchHistoryItem>(minOf(sorted.size, limit))

            for ((idx, item) in sorted.withIndex()) {
                val norm = item.normKey.trim().ifBlank { MediaTitleNormalizer.normalizeTitle(item.vodName) }
                if (norm.isNotBlank() && !seenNormKeys.add(norm)) {
                    continue
                }
                val baseId = item.id.trim().ifBlank {
                    when {
                        item.siteKey.isNotBlank() && item.vodId.isNotBlank() -> "${item.siteKey}::${item.vodId}"
                        norm.isNotBlank() -> "sync::$norm"
                        else -> "history::$idx"
                    }
                }
                var uniqueId = baseId
                if (!seenIds.add(uniqueId)) {
                    val normDisambiguated = if (norm.isNotBlank()) "$baseId::$norm" else ""
                    if (normDisambiguated.isNotBlank() && seenIds.add(normDisambiguated)) {
                        uniqueId = normDisambiguated
                    } else {
                        var suffix = 2
                        while (true) {
                            val candidate = "$baseId#$suffix"
                            if (seenIds.add(candidate)) {
                                uniqueId = candidate
                                break
                            }
                            suffix += 1
                        }
                    }
                }
                result.add(
                    if (uniqueId == item.id && norm == item.normKey) {
                        item
                    } else {
                        item.copy(id = uniqueId, normKey = norm)
                    },
                )
                if (result.size >= limit) break
            }
            return result
        }

        /**
         * Soft-deletes a single watch history entry (matching by id, siteKey+vodId, or normalized
         * title) while recording a newer tombstone timestamp so multi-device sync removes it
         * cleanly across linked devices without resurrecting it.
         */
        fun removeWatchHistoryItemFromRaw(
            rawItems: List<WatchHistoryItem>,
            itemId: String,
            siteKey: String = "",
            vodId: String = "",
            vodName: String = "",
            normKeyHint: String = "",
            nowMs: Long = System.currentTimeMillis(),
        ): List<WatchHistoryItem> {
            if (rawItems.isEmpty()) return emptyList()
            val targetNorm = normKeyHint.trim().ifBlank { MediaTitleNormalizer.normalizeTitle(vodName) }
            val updated = rawItems.map { existing ->
                val existingNorm = existing.normKey.trim().ifBlank {
                    MediaTitleNormalizer.normalizeTitle(existing.vodName)
                }
                val matches =
                    (itemId.isNotBlank() && existing.id == itemId) ||
                        (siteKey.isNotBlank() && vodId.isNotBlank() && existing.siteKey == siteKey && existing.vodId == vodId) ||
                        (targetNorm.isNotBlank() && existingNorm == targetNorm)
                if (matches) {
                    existing.copy(
                        normKey = existingNorm.ifBlank { targetNorm },
                        deleted = true,
                        updatedAtMs = maxOf(nowMs, existing.updatedAtMs + 1L),
                    )
                } else {
                    existing
                }
            }
            return sanitizeWatchHistoryItems(updated)
        }

        /**
         * Sorts followed series newest-first and deduplicates by normalized title key so every
         * entry carries a non-blank, strictly unique [FollowedSeriesItem.normKey].
         */
        fun sanitizeFollowedSeriesItems(
            rawItems: List<FollowedSeriesItem>,
            limit: Int = 50,
        ): List<FollowedSeriesItem> {
            if (rawItems.isEmpty()) return emptyList()
            val sorted = rawItems.sortedByDescending { it.updatedAt }
            val seenNormKeys = HashSet<String>(sorted.size)
            val result = ArrayList<FollowedSeriesItem>(minOf(sorted.size, limit))
            for (item in sorted) {
                val norm = item.normKey.trim().ifBlank { MediaTitleNormalizer.normalizeTitle(item.title) }
                if (norm.isBlank() || !seenNormKeys.add(norm)) continue
                result.add(if (norm == item.normKey) item else item.copy(normKey = norm))
                if (result.size >= limit) break
            }
            return result
        }
    }
}
