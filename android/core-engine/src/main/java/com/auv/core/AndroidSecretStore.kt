package com.auv.core

import android.content.Context
import android.content.SharedPreferences
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import uniffi.auv_core_ffi.NativeSecretStoreCallback

/**
 * Persistent SharedPreferences store implementing Rust `auv-core`'s `NativeSecretStoreCallback`,
 * plus SWR page caching (home/detail/live) and watch history persistence.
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
        set(value) = prefs.edit().putString(KEY_VOD_SUB_URL, value.trim()).apply()

    var liveSubUrl: String
        get() = prefs.getString(KEY_LIVE_SUB_URL, "") ?: ""
        set(value) = prefs.edit().putString(KEY_LIVE_SUB_URL, value.trim()).apply()

    var activeSiteKey: String
        get() = prefs.getString(KEY_ACTIVE_SITE_KEY, "") ?: ""
        set(value) = prefs.edit().putString(KEY_ACTIVE_SITE_KEY, value.trim()).apply()

    var autoCheckUpdates: Boolean
        get() = prefs.getBoolean(KEY_AUTO_CHECK_UPDATES, true)
        set(value) = prefs.edit().putBoolean(KEY_AUTO_CHECK_UPDATES, value).apply()

    var skippedUpdateVersion: String
        get() = prefs.getString(KEY_SKIPPED_VERSION, "") ?: ""
        set(value) = prefs.edit().putString(KEY_SKIPPED_VERSION, value).apply()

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

    // --- Watch History ---

    fun loadWatchHistory(): List<WatchHistoryItem> {
        val raw = prefs.getString(KEY_WATCH_HISTORY, null) ?: return emptyList()
        return runCatching { json.decodeFromString<List<WatchHistoryItem>>(raw) }
            .getOrDefault(emptyList())
            .sortedByDescending { it.updatedAtMs }
    }

    fun upsertWatchHistory(item: WatchHistoryItem) {
        val list = loadWatchHistory().toMutableList()
        list.removeAll { it.id == item.id || (it.siteKey == item.siteKey && it.vodId == item.vodId) }
        list.add(0, item)
        val trimmed = list.take(80)
        prefs.edit().putString(KEY_WATCH_HISTORY, json.encodeToString(trimmed)).apply()
    }

    fun clearWatchHistory() {
        prefs.edit().remove(KEY_WATCH_HISTORY).apply()
    }

    companion object {
        private const val KEY_VOD_SUB_URL = "auv_vod_sub_url"
        private const val KEY_LIVE_SUB_URL = "auv_live_sub_url"
        private const val KEY_ACTIVE_SITE_KEY = "auv_active_site_key"
        private const val KEY_AUTO_CHECK_UPDATES = "auv_auto_check_updates"
        private const val KEY_SKIPPED_VERSION = "auv_skipped_update_version"
        private const val KEY_CACHED_SUB = "auv_cached_subscription_v1"
        private const val KEY_WATCH_HISTORY = "auv_watch_history_v1"

        const val HOME_FRESH_MS = 10 * 60 * 1000L
        const val DETAIL_FRESH_MS = 60 * 60 * 1000L
        const val LIVE_FRESH_MS = 30 * 60 * 1000L
    }
}
