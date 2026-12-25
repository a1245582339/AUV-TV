package com.auv.core

import android.content.Context
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import uniffi.auv_core_ffi.AuvNativeCore
import uniffi.auv_core_ffi.NativeLanPushCallback
import uniffi.auv_core_ffi.NativeLanPushInfo
import uniffi.auv_core_ffi.NativeProxyProfile
import uniffi.auv_core_ffi.NativeProxyStats

/**
 * Shared coroutine repository wrapping Rust `AuvNativeCore` + local proxy + SWR caching.
 * Both `app-mobile` and `app-tv` share this exact engine and only differ in their Compose UI layers.
 */
class AuvRepository(
    context: Context,
    private val proxyProfile: NativeProxyProfile,
) {
    val store = AndroidSecretStore(context)
    private val spiderHost = AndroidDexSpiderHost(context)
    private val core = AuvNativeCore(spiderHost, store)
    private val json = Json {
        ignoreUnknownKeys = true
        isLenient = true
        encodeDefaults = true
    }

    @Volatile
    var proxyPort: Int = 0
        private set

    init {
        store.readCachedSubscription()?.let { cached ->
            runCatching { core.setActiveSubscriptionJson(json.encodeToString(cached)) }
        }
    }

    suspend fun ensureProxyStarted(): Int = withContext(Dispatchers.IO) {
        if (proxyPort > 0) return@withContext proxyPort
        val port = core.startLocalProxy(proxyProfile).toInt()
        proxyPort = port
        port
    }

    fun getProxyStats(): NativeProxyStats = core.getProxyStats()

    fun buildLiveProxyUrl(rawUrl: String, ua: String?, referer: String?): String =
        core.buildMediaProxyUrl(rawUrl, ua, referer, null, true)

    fun buildPosterProxyUrl(rawPic: String): String {
        val clean = rawPic.trim()
        if (clean.isEmpty() || clean.startsWith("http://127.0.0.1")) return clean
        if (proxyPort <= 0) return clean
        val referer = if (clean.contains("doubanio.com")) "https://movie.douban.com/" else null
        return core.buildMediaProxyUrl(
            clean,
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            referer,
            null,
            false,
        )
    }

    suspend fun loadSubscription(rawUrl: String): LoadedConfigEnvelope = withContext(Dispatchers.IO) {
        val raw = core.loadSubscriptionJson(rawUrl)
        val env = json.decodeFromString<LoadedConfigEnvelope>(raw)
        if (env.kind == "single" && env.subscription != null) {
            store.vodSubUrl = rawUrl.trim()
            store.writeCachedSubscription(env.subscription)
            if (store.activeSiteKey.isBlank()) {
                val firstReady = env.subscription.sites.firstOrNull {
                    it.capability != "config" && it.capability != "notice"
                }
                if (firstReady != null) store.activeSiteKey = firstReady.key
            }
        }
        env
    }

    fun getCachedSubscription(): TvBoxSubscription? = store.readCachedSubscription()

    suspend fun vodHome(siteKey: String, forceRefresh: Boolean = false): HomePayload =
        withContext(Dispatchers.IO) {
            val key = "home::${siteKey.ifBlank { "__douban__" }}"
            if (!forceRefresh) {
                store.readSwrCache<HomePayload>(key, AndroidSecretStore.HOME_FRESH_MS)?.let {
                    if (it.isFresh) return@withContext it.data
                }
            }
            val raw = core.vodHomeJson(siteKey)
            val data = json.decodeFromString<HomePayload>(raw)
            if (data.recommend.isNotEmpty() || data.categories.isNotEmpty()) {
                store.writeSwrCache(key, data)
            }
            data
        }

    fun peekCachedHome(siteKey: String): HomePayload? {
        val key = "home::${siteKey.ifBlank { "__douban__" }}"
        return store.readSwrCache<HomePayload>(key, AndroidSecretStore.HOME_FRESH_MS)?.data
    }

    suspend fun vodCategory(siteKey: String, typeId: String, page: Int): CategoryPayload =
        withContext(Dispatchers.IO) {
            val raw = core.vodCategoryJson(siteKey, typeId, page.toUInt())
            json.decodeFromString(raw)
        }

    suspend fun vodSearch(keyword: String, siteKeys: List<String> = emptyList()): List<VodItem> =
        withContext(Dispatchers.IO) {
            val raw = core.vodSearchJson(keyword, siteKeys)
            json.decodeFromString(raw)
        }

    suspend fun vodDetail(siteKey: String, vodId: String, forceRefresh: Boolean = false): VodDetail =
        withContext(Dispatchers.IO) {
            val key = "detail::$siteKey::$vodId"
            if (!forceRefresh) {
                store.readSwrCache<VodDetail>(key, AndroidSecretStore.DETAIL_FRESH_MS)?.let {
                    if (it.isFresh) return@withContext it.data
                }
            }
            val raw = core.vodDetailJson(siteKey, vodId)
            val detail = json.decodeFromString<VodDetail>(raw)
            if (detail.playLines.isNotEmpty()) {
                store.writeSwrCache(key, detail)
            }
            detail
        }

    suspend fun aggregatePanDrives(keyword: String): List<AggregatePanDriveGroup> =
        withContext(Dispatchers.IO) {
            val raw = core.aggregatePanDrivesJson(keyword)
            json.decodeFromString(raw)
        }

    suspend fun aggregatePanShareDetail(
        provider: String,
        shareUrl: String,
        title: String,
        siteKey: String,
        siteName: String,
    ): VodDetail = withContext(Dispatchers.IO) {
        val raw = core.aggregatePanShareDetailJson(provider, shareUrl, title, siteKey, siteName)
        json.decodeFromString(raw)
    }

    suspend fun resolvePlayableStream(
        episodeUrl: String,
        siteKey: String,
        preferRaw: Boolean = true,
    ): ResolvedStream = withContext(Dispatchers.IO) {
        ensureProxyStarted()
        val raw = core.resolvePlayableStreamJson(episodeUrl, siteKey, preferRaw)
        json.decodeFromString(raw)
    }

    suspend fun resolveCustomLive(rawUrl: String): CustomLiveResolveResult =
        withContext(Dispatchers.IO) {
            val raw = core.resolveCustomLiveJson(rawUrl)
            val res = json.decodeFromString<CustomLiveResolveResult>(raw)
            if (res.sources.isNotEmpty()) {
                store.liveSubUrl = rawUrl.trim()
            }
            res
        }

    suspend fun loadLiveGroups(source: TvBoxLiveSource, forceRefresh: Boolean = false): List<LiveGroup> =
        withContext(Dispatchers.IO) {
            val key = "live::${source.url}"
            if (!forceRefresh) {
                store.readSwrCache<List<LiveGroup>>(key, AndroidSecretStore.LIVE_FRESH_MS)?.let {
                    if (it.isFresh) return@withContext it.data
                }
            }
            val raw = core.loadLiveGroupsJson(json.encodeToString(source))
            val groups = json.decodeFromString<List<LiveGroup>>(raw)
            if (groups.isNotEmpty()) {
                store.writeSwrCache(key, groups)
            }
            groups
        }

    fun getCredentials(): CloudCredentials =
        runCatching { json.decodeFromString<CloudCredentials>(core.getCredentialsJson()) }
            .getOrDefault(CloudCredentials())

    fun saveCredentials(creds: CloudCredentials) {
        core.setCredentialsJson(json.encodeToString(creds))
    }

    suspend fun cloudQrStart(provider: String): CloudQrSession = withContext(Dispatchers.IO) {
        val raw = core.cloudQrStartJson(provider)
        json.decodeFromString(raw)
    }

    suspend fun cloudQrPoll(session: CloudQrSession): CloudQrPollResult =
        withContext(Dispatchers.IO) {
            val raw = core.cloudQrPollJson(json.encodeToString(session))
            json.decodeFromString(raw)
        }

    suspend fun cloudPan123Login(passport: String, password: String): String =
        withContext(Dispatchers.IO) {
            core.cloudPan123Login(passport, password)
        }

    suspend fun cloudListDir(provider: String, dirId: String = "0"): List<CloudFileItem> =
        withContext(Dispatchers.IO) {
            val raw = core.cloudListDirJson(provider, dirId)
            json.decodeFromString(raw)
        }

    suspend fun startLanConfigPush(
        deviceName: String,
        onPushed: (LanPushPayload) -> Unit,
    ): NativeLanPushInfo = withContext(Dispatchers.IO) {
        core.startLanConfigPush(
            deviceName,
            object : NativeLanPushCallback {
                override fun onConfigPushed(payloadJson: String) {
                    runCatching { json.decodeFromString<LanPushPayload>(payloadJson) }
                        .onSuccess(onPushed)
                }
            },
        )
    }

    fun stopLanConfigPush() {
        core.stopLanConfigPush()
    }

    fun applyLanPushCredentials(payload: LanPushPayload) {
        val current = getCredentials()
        val updated = current.copy(
            quarkCookie = payload.quarkCookie?.takeIf { it.isNotBlank() } ?: current.quarkCookie,
            ucCookie = payload.ucCookie?.takeIf { it.isNotBlank() } ?: current.ucCookie,
            baiduCookie = payload.baiduCookie?.takeIf { it.isNotBlank() } ?: current.baiduCookie,
            aliRefreshToken = payload.aliRefreshToken?.takeIf { it.isNotBlank() } ?: current.aliRefreshToken,
            pan123Token = payload.pan123Token?.takeIf { it.isNotBlank() } ?: current.pan123Token,
            biliCookie = payload.biliCookie?.takeIf { it.isNotBlank() } ?: current.biliCookie,
        )
        saveCredentials(updated)
    }
}
