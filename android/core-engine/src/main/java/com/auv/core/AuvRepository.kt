package com.auv.core

import android.content.Context
import android.os.Build
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.MutableSharedFlow
import kotlinx.coroutines.flow.SharedFlow
import kotlinx.coroutines.flow.asSharedFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.sync.withPermit
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import uniffi.auv_core_ffi.AuvNativeCore
import uniffi.auv_core_ffi.NativeLanAiSearchCallback
import uniffi.auv_core_ffi.NativeLanPushCallback
import uniffi.auv_core_ffi.NativeLanPushInfo
import uniffi.auv_core_ffi.NativeProxyProfile
import uniffi.auv_core_ffi.NativeProxyStats
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

data class RelayPlaybackTarget(
    val detail: VodDetail,
    val lineIndex: Int,
    val episodeIndex: Int,
    val startPositionMs: Long,
    val switchedSite: Boolean,
    val needsBackgroundHydration: Boolean = false,
)

/**
 * Shared coroutine repository wrapping Rust `AuvNativeCore` + local proxy + SWR caching +
 * site health circuit-breaking + 256KB stream probing + series follow check +
 * personal netdisk multi-device sync protocol v2.
 * Both `app-mobile` (including `FollowUpdateWorker`) and `app-tv` share this exact engine.
 */
class AuvRepository(
    context: Context,
    private val proxyProfile: NativeProxyProfile,
) {
    val store = AndroidSecretStore(context.applicationContext)
    private val spiderHost = AndroidDexSpiderHost(context.applicationContext)
    private val core = AuvNativeCore(spiderHost, store)
    private val syncMutex = Mutex()
    private val repoScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private val activePairAttemptId = AtomicLong(0L)
    private val startupTempPurgeStarted = AtomicBoolean(false)
    private val devicePlatform: String =
        if (proxyProfile == NativeProxyProfile.TV_LOW_MEM) "tv" else "mobile"

    @Volatile
    private var activePairingCode: String? = null
    @Volatile
    private var appInBackground: Boolean = false

    fun setAppInBackground(inBackground: Boolean) {
        appInBackground = inBackground
        spiderHost.setAppInBackground(inBackground)
    }

    private val _syncFailureEvents = MutableSharedFlow<SyncFailureNotice>(extraBufferCapacity = 8)
    val syncFailureEvents: SharedFlow<SyncFailureNotice> = _syncFailureEvents.asSharedFlow()

    private val syncErrorLock = Any()
    private var lastSyncErrorKey: String = ""
    private var lastSyncErrorAtMs: Long = 0L

    private fun resetSyncErrorThrottle() {
        synchronized(syncErrorLock) {
            lastSyncErrorKey = ""
            lastSyncErrorAtMs = 0L
        }
    }

    fun reportSyncFailure(
        t: Throwable,
        provider: String? = getSyncStatus().syncDriveProvider,
        force: Boolean = false,
    ): SyncFailureNotice {
        val notice = NetdiskSyncErrorFormatter.classify(t, provider)
        val now = System.currentTimeMillis()
        val dedupKey = "${notice.provider}:${notice.kind.name}"
        val shouldEmit = synchronized(syncErrorLock) {
            val allowed = force ||
                dedupKey != lastSyncErrorKey ||
                (now - lastSyncErrorAtMs) >= SYNC_ERROR_TOAST_THROTTLE_MS
            if (allowed) {
                lastSyncErrorKey = dedupKey
                lastSyncErrorAtMs = now
            }
            allowed
        }
        if (shouldEmit) {
            _syncFailureEvents.tryEmit(notice)
        }
        return notice
    }

    private val json = Json {
        ignoreUnknownKeys = true
        isLenient = true
        encodeDefaults = true
    }

    @Volatile
    var proxyPort: Int = 0
        private set

    init {
        store.removeLegacyCloudflareSyncConfig()
        store.readCachedSubscription()?.let { cached ->
            runCatching { core.setActiveSubscriptionJson(json.encodeToString(cached)) }
            prewarmSubscriptionSpiderAsync(cached)
        }
        store.siteHealthLedgerJson.takeIf { it.isNotBlank() }?.let { savedLedger ->
            runCatching { core.importSiteHealthLedgerJson(savedLedger) }
        }
    }

    private fun prewarmSubscriptionSpiderAsync(sub: TvBoxSubscription?) {
        val jar = sub?.spider?.trim().orEmpty()
        if (jar.isEmpty()) return
        repoScope.launch {
            spiderHost.prewarmJar(jar)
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
        var clean = rawPic.trim()
        if (clean.isEmpty()) return ""

        // Unwrap relative or stale-port proxy URLs (e.g. synced from Web /api/proxy?url=... or Desktop 127.0.0.1:<oldPort>/api/proxy?url=...)
        if (clean.contains("/api/proxy?")) {
            runCatching {
                val parsed = android.net.Uri.parse(if (clean.startsWith("/")) "http://127.0.0.1$clean" else clean)
                val inner = parsed.getQueryParameter("url")?.trim()
                if (!inner.isNullOrBlank()) {
                    clean = inner
                }
            }
        }

        // Parse TVBox header suffix syntax: https://host/a.jpg@Referer=https://...&User-Agent=...
        var explicitReferer: String? = null
        var explicitUa: String? = null
        var explicitCookie: String? = null
        val atIdx = clean.indexOf('@')
        if (atIdx > 0 && clean.substring(atIdx + 1).contains('=')) {
            val suffix = clean.substring(atIdx + 1)
            clean = clean.substring(0, atIdx).trim()
            suffix.split('@', '&').forEach { part ->
                val eq = part.indexOf('=')
                if (eq > 0) {
                    val k = part.substring(0, eq).trim().lowercase()
                    val v = part.substring(eq + 1).trim()
                    when (k) {
                        "referer" -> if (v.isNotBlank()) explicitReferer = v
                        "user-agent", "ua" -> if (v.isNotBlank()) explicitUa = v
                        "cookie" -> if (v.isNotBlank()) explicitCookie = v
                    }
                }
            }
        }

        if (clean.startsWith("//")) {
            clean = "https:$clean"
        }
        if (clean.isEmpty() || clean.startsWith("http://127.0.0.1:$proxyPort/")) return clean

        val hasCustomHeaders = explicitReferer != null || explicitUa != null || explicitCookie != null
        val needsProxy = hasCustomHeaders ||
            clean.contains("doubanio.com") ||
            clean.contains("hdslb.com") ||
            clean.startsWith("http://")
        if (!needsProxy || proxyPort <= 0) return clean
        val referer = explicitReferer ?: when {
            clean.contains("doubanio.com") -> "https://movie.douban.com/"
            clean.contains("hdslb.com") -> "https://www.bilibili.com/"
            else -> null
        }
        val ua = explicitUa ?: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
        val proxied = runCatching {
            core.buildMediaProxyUrl(
                clean,
                ua,
                referer,
                explicitCookie,
                false,
            )
        }.getOrDefault(clean)
        // Never route poster images through the 32x video Range accelerator (`&media=1`).
        return proxied
            .replace("&media=1", "")
            .replace("?media=1&", "?")
            .replace("?media=1", "")
    }

    private fun activateLoadedSingleSubscription(sub: TvBoxSubscription) {
        store.writeCachedSubscription(sub)
        prewarmSubscriptionSpiderAsync(sub)
        val validSites = sub.sites.filter {
            it.capability != "config" && it.capability != "notice"
        }
        if (store.activeSiteKey.isBlank() || validSites.none { it.key == store.activeSiteKey }) {
            val firstReady = validSites.firstOrNull()
            if (firstReady != null) store.activeSiteKey = firstReady.key
        }
    }

    suspend fun loadSubscription(
        rawUrl: String,
        autoSelectFirstMultiRepo: Boolean = false,
    ): LoadedConfigEnvelope = withContext(Dispatchers.IO) {
        val trimmedUrl = rawUrl.trim()
        val raw = core.loadSubscriptionJson(trimmedUrl)
        val env = json.decodeFromString<LoadedConfigEnvelope>(raw)
        if (env.kind == "single" && env.subscription != null) {
            store.vodSubUrl = trimmedUrl
            activateLoadedSingleSubscription(env.subscription)
            return@withContext env
        }
        if (env.kind == "multi" && autoSelectFirstMultiRepo && env.repos.isNotEmpty()) {
            store.vodSubUrl = trimmedUrl
            var fallbackSingle: LoadedConfigEnvelope? = null
            for (repoEntry in env.repos) {
                val childUrl = repoEntry.url.trim()
                if (childUrl.isEmpty()) continue
                val childEnv = runCatching {
                    val childRaw = core.loadSubscriptionJson(childUrl)
                    json.decodeFromString<LoadedConfigEnvelope>(childRaw)
                }.getOrNull() ?: continue
                val childSub = childEnv.subscription
                if (childEnv.kind == "single" && childSub != null) {
                    val hasValidSites = childSub.sites.any {
                        it.capability != "config" && it.capability != "notice"
                    }
                    if (hasValidSites) {
                        activateLoadedSingleSubscription(childSub)
                        return@withContext childEnv
                    }
                    if (fallbackSingle == null) {
                        fallbackSingle = childEnv
                    }
                }
            }
            if (fallbackSingle?.subscription != null) {
                activateLoadedSingleSubscription(fallbackSingle.subscription)
                return@withContext fallbackSingle
            }
        }
        env
    }

    fun getCachedSubscription(): TvBoxSubscription? = store.readCachedSubscription()

    fun clearVodSubscription() {
        store.clearVodSubscriptionLocal()
        runCatching { core.setActiveSubscriptionJson(json.encodeToString(TvBoxSubscription())) }
    }

    fun clearLiveSubscription() {
        store.clearLiveSubscriptionLocal()
    }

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
            persistSiteHealthLedger()
            data
        }

    fun peekCachedHome(siteKey: String): HomePayload? {
        val key = "home::${siteKey.ifBlank { "__douban__" }}"
        return store.readSwrCache<HomePayload>(key, AndroidSecretStore.HOME_FRESH_MS)?.data
    }

    suspend fun vodCategory(
        siteKey: String,
        typeId: String,
        page: Int,
        forceRefresh: Boolean = false,
    ): CategoryPayload =
        withContext(Dispatchers.IO) {
            val normSite = siteKey.ifBlank { "__douban__" }
            val cacheKey = "cat::$normSite::$typeId"
            if (page == 1 && !forceRefresh) {
                store.readSwrCache<CategoryPayload>(cacheKey, AndroidSecretStore.HOME_FRESH_MS)?.let {
                    if (it.isFresh && it.data.list.isNotEmpty()) return@withContext it.data
                }
            }
            val raw = core.vodCategoryJson(siteKey, typeId, page.toUInt())
            persistSiteHealthLedger()
            val payload = json.decodeFromString<CategoryPayload>(raw)
            if (page == 1 && payload.list.isNotEmpty()) {
                store.writeSwrCache(cacheKey, payload)
            }
            payload
        }

    fun peekCachedCategory(siteKey: String, typeId: String): CategoryPayload? {
        val normSite = siteKey.ifBlank { "__douban__" }
        val cacheKey = "cat::$normSite::$typeId"
        return store.readSwrCache<CategoryPayload>(cacheKey, AndroidSecretStore.HOME_FRESH_MS)?.data
    }

    suspend fun vodSearch(keyword: String, siteKeys: List<String> = emptyList()): List<VodItem> =
        withContext(Dispatchers.IO) {
            val sub = store.readCachedSubscription()
            if (sub == null || sub.sites.isEmpty()) return@withContext emptyList()
            val raw = core.vodSearchJson(keyword, siteKeys)
            persistSiteHealthLedger()
            json.decodeFromString(raw)
        }

    /**
     * Streams multi-site search results as soon as each site responds instead of blocking until the
     * slowest spider times out. Returns immediately with an empty list when no VOD subscription is configured.
     */
    suspend fun vodSearchStreaming(
        keyword: String,
        maxSites: Int = 26,
        concurrency: Int = 10,
        onUpdate: suspend (StreamingSearchUpdate) -> Unit,
    ): List<VodItem> = withContext(Dispatchers.IO) {
        val kw = keyword.trim()
        val sub = store.readCachedSubscription()
        if (kw.isEmpty() || sub == null || sub.sites.isEmpty()) {
            onUpdate(StreamingSearchUpdate(emptyList(), 0, 0))
            return@withContext emptyList()
        }

        val healthy = getHealthySites(includeDead = false).map { it.site }
        val basePool = healthy.ifEmpty { sub.sites }
        val planned = SearchSiteCandidatePlanner.planSearchSites(basePool, maxSites = maxSites)
        if (planned.isEmpty()) {
            onUpdate(StreamingSearchUpdate(emptyList(), 0, 0))
            return@withContext emptyList()
        }

        // Ensure the shared DEX spider JAR is loaded once before fanning out across concurrent workers
        if (planned.any { it.api.startsWith("csp_") }) {
            sub.spider?.takeIf { it.isNotBlank() }?.let { jar ->
                withTimeoutOrNull(8_000L) { spiderHost.prewarmJar(jar) }
            }
        }

        val totalSites = planned.size
        onUpdate(StreamingSearchUpdate(emptyList(), 0, totalSites))

        val sem = Semaphore(concurrency.coerceIn(1, 14))
        val mergeLock = Mutex()
        val completed = AtomicInteger(0)
        var accumulated: List<VodItem> = emptyList()

        coroutineScope {
            planned.map { site ->
                launch(Dispatchers.IO) {
                    val timeoutMs = if (site.capability == "netdisk" || site.isAggregatePan) 8_000L else 6_500L
                    val hits: List<VodItem> = sem.withPermit {
                        withTimeoutOrNull(timeoutMs) {
                            runCatching {
                                val raw = core.vodSearchJson(kw, listOf(site.key))
                                json.decodeFromString<List<VodItem>>(raw)
                            }.getOrDefault(emptyList())
                        }.orEmpty()
                    }
                    val doneCount = completed.incrementAndGet()
                    val snapshot = mergeLock.withLock {
                        if (hits.isNotEmpty()) {
                            accumulated = SearchSiteCandidatePlanner.mergeAndRankSearchResults(
                                existing = accumulated,
                                incoming = hits,
                                keyword = kw,
                            )
                        }
                        accumulated
                    }
                    onUpdate(
                        StreamingSearchUpdate(
                            results = snapshot,
                            completedSites = doneCount,
                            totalSites = totalSites,
                        ),
                    )
                }
            }.forEach { it.join() }
        }

        persistSiteHealthLedger()
        accumulated
    }

    fun peekCachedDetail(siteKey: String, vodId: String, titleHint: String = ""): VodDetail? {
        if (siteKey.isNotBlank() && vodId.isNotBlank()) {
            val key = "detail::$siteKey::$vodId"
            store.readSwrCache<VodDetail>(key, AndroidSecretStore.DETAIL_FRESH_MS)?.data
                ?.takeIf { it.playLines.isNotEmpty() }
                ?.let { return it }
        }
        val norm = normalizeTitle(titleHint)
        if (norm.isNotBlank()) {
            val pointer = store.readSwrCache<String>("detail_norm::$norm", AndroidSecretStore.DETAIL_FRESH_MS)?.data
            if (!pointer.isNullOrBlank()) {
                store.readSwrCache<VodDetail>("detail::$pointer", AndroidSecretStore.DETAIL_FRESH_MS)?.data
                    ?.takeIf { it.playLines.isNotEmpty() }
                    ?.let { return it }
            }
        }
        return null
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
                val norm = normalizeTitle(detail.vodName)
                if (norm.isNotBlank()) {
                    store.writeSwrCache("detail_norm::$norm", "$siteKey::$vodId")
                }
            }
            persistSiteHealthLedger()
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
        val detail = json.decodeFromString<VodDetail>(raw)
        if (detail.playLines.isNotEmpty() && detail.vodId.isNotBlank()) {
            store.writeSwrCache("detail::$siteKey::${detail.vodId}", detail)
        }
        detail
    }

    suspend fun resolvePlayableStream(
        episodeUrl: String,
        siteKey: String,
        preferRaw: Boolean = true,
        playFlag: String? = null,
    ): ResolvedStream = withContext(Dispatchers.IO) {
        ensureProxyStarted()
        val effectiveUrl = attachPlayFlagIfNeeded(episodeUrl, playFlag)
        val raw = core.resolvePlayableStreamJson(effectiveUrl, siteKey, preferRaw)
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

    // =========================================================================
    // 1. Site Health Patrol, 24h Circuit Breaker & 256KB First-Segment Probe
    // =========================================================================

    private fun persistSiteHealthLedger() {
        runCatching {
            val raw = core.getSiteHealthLedgerJson()
            if (raw.isNotBlank()) store.siteHealthLedgerJson = raw
        }
    }

    suspend fun probeSitesHealth(forceRefresh: Boolean = false, concurrency: Int = 6): List<SiteProbeOutcome> =
        withContext(Dispatchers.IO) {
            val raw = core.probeSitesHealthJson(forceRefresh, concurrency.coerceIn(1, 10).toUInt())
            persistSiteHealthLedger()
            json.decodeFromString(raw)
        }

    fun getHealthySites(includeDead: Boolean = false): List<SiteWithHealth> =
        runCatching {
            val raw = core.getHealthySitesJson(includeDead)
            json.decodeFromString<List<SiteWithHealth>>(raw)
        }.getOrElse {
            val sub = store.readCachedSubscription() ?: return@getOrElse emptyList()
            sub.sites
                .filter { it.capability != "config" && it.capability != "notice" }
                .map { SiteWithHealth(site = it, alive = true, inCooldown = false, score = 100) }
        }

    fun resetAllSiteCircuitBreakers() {
        runCatching {
            core.resetSiteHealth(null)
            persistSiteHealthLedger()
        }
    }

    /**
     * Enriches a `VodDetail` with backup cross-site lines from top healthy sites (when current
     * detail has few lines) so users get richer speed comparisons and seamless stall failover.
     */
    suspend fun enrichCrossSitePlayLines(detail: VodDetail): VodDetail = withContext(Dispatchers.IO) {
        if (detail.vodName.isBlank() || detail.vodId.startsWith("ndshare::") || detail.playLines.size >= 5) {
            return@withContext detail
        }
        val targetNorm = normalizeTitle(detail.vodName)
        if (targetNorm.isBlank()) return@withContext detail

        val healthyCandidates = getHealthySites(includeDead = false)
            .map { it.site }
            .filter {
                it.searchable &&
                    !it.isAggregatePan &&
                    it.capability != "netdisk" &&
                    it.capability != "config" &&
                    it.capability != "notice" &&
                    it.key != detail.siteKey
            }
            .take(3)
        if (healthyCandidates.isEmpty()) return@withContext detail

        val hits = runCatching {
            vodSearch(detail.vodName, healthyCandidates.map { it.key })
        }.getOrDefault(emptyList())

        val matched = hits.filter {
            !it.isMetaSearch &&
                it.vodTag != "folder" &&
                it.siteKey != detail.siteKey &&
                normalizeTitle(it.vodName) == targetNorm
        }.distinctBy { it.siteKey }.take(3)

        if (matched.isEmpty()) return@withContext detail

        val extraLines = coroutineScope {
            matched.map { hit ->
                async {
                    runCatching { vodDetail(hit.siteKey, hit.vodId) }.getOrNull()?.let { otherDet ->
                        otherDet.playLines.take(6).map { ln ->
                            val sName = ln.siteName.ifBlank { otherDet.siteName.ifBlank { hit.siteName } }
                            val displayName = if (sName.isNotBlank() && !ln.name.contains(sName)) {
                                "$sName · ${ln.name}"
                            } else {
                                ln.name
                            }
                            ln.copy(
                                name = displayName,
                                siteKey = ln.siteKey.ifBlank { otherDet.siteKey.ifBlank { hit.siteKey } },
                                siteName = sName,
                            )
                        }
                    }.orEmpty()
                }
            }.awaitAll().flatten()
        }

        if (extraLines.isEmpty()) return@withContext detail
        val baseLines = detail.playLines.map { ln ->
            ln.copy(
                siteKey = ln.siteKey.ifBlank { detail.siteKey },
                siteName = ln.siteName.ifBlank { detail.siteName },
            )
        }
        detail.copy(playLines = baseLines + extraLines)
    }

    /**
     * Concurrently probes candidate play lines (256KB first media segment throughput test).
     * Returns map of `lineIndex -> StreamProbeResult`.
     */
    suspend fun probeDetailPlayLines(
        detail: VodDetail,
        episodeIndex: Int = 0,
    ): Map<Int, StreamProbeResult> = withContext(Dispatchers.IO) {
        if (detail.playLines.isEmpty()) return@withContext emptyMap()
        val inputs = detail.playLines.mapIndexedNotNull { idx, line ->
            val ep = line.episodes.getOrNull(episodeIndex) ?: line.episodes.firstOrNull() ?: return@mapIndexedNotNull null
            if (ep.url.isBlank()) return@mapIndexedNotNull null
            val isNetdiskLine = !line.cloudProvider.isNullOrBlank() ||
                !ep.netdiskType.isNullOrBlank() ||
                ep.url.startsWith("nd:", ignoreCase = true) ||
                ep.url.startsWith("quark", ignoreCase = true) ||
                NetdiskProviderResolver.inferFromLineOrUrl(line.name, ep.url) != null
            if (isNetdiskLine) return@mapIndexedNotNull null
            PlayProbeCandidateInput(
                candidateId = idx.toString(),
                siteKey = line.siteKey.ifBlank { detail.siteKey },
                episodeUrl = ep.url,
                headers = ep.headers,
            )
        }
        if (inputs.isEmpty()) return@withContext emptyMap()
        val raw = core.probePlayCandidatesJson(json.encodeToString(inputs), 4u)
        persistSiteHealthLedger()
        val results = json.decodeFromString<List<StreamProbeResult>>(raw)
        results.mapNotNull { r ->
            val idx = r.candidateId.toIntOrNull() ?: return@mapNotNull null
            idx to r
        }.toMap()
    }

    // =========================================================================
    // 2. Series Follow & Anti-Trailer Real Episode Update Detection
    // =========================================================================

    fun normalizeTitle(rawTitle: String): String =
        runCatching { core.normalizeMediaTitle(rawTitle) }
            .getOrElse { MediaTitleNormalizer.normalizeTitle(rawTitle) }
            .ifBlank { MediaTitleNormalizer.normalizeTitle(rawTitle) }

    fun countRealEpisodesForDetail(detail: VodDetail): Pair<Int, String> {
        if (detail.playLines.isEmpty()) return 0 to ""
        val vodPlayUrl = detail.playLines.joinToString("$$$") { line ->
            line.episodes.joinToString("#") { ep -> "${ep.name}$${ep.url}" }
        }
        return runCatching {
            val res = core.countRealEpisodes(vodPlayUrl)
            res.count.toInt() to res.latestName
        }.getOrElse {
            MediaTitleNormalizer.countRealEpisodesFromLines(detail.playLines)
        }
    }

    fun isSeriesFollowed(vodName: String): Boolean =
        store.findFollow(vodName, normalizeTitle(vodName)) != null

    /**
     * Toggles follow status for a `VodDetail`. Returns `true` if now followed, `false` if unfollowed.
     */
    fun toggleFollowSeries(detail: VodDetail): Boolean {
        val norm = normalizeTitle(detail.vodName)
        if (norm.isBlank()) return false
        val existing = store.findFollow(detail.vodName, norm)
        return if (existing != null) {
            store.unfollowByTitle(detail.vodName, norm)
            store.syncDirty = true
            false
        } else {
            val (realCount, latestName) = countRealEpisodesForDetail(detail)
            val now = System.currentTimeMillis()
            val siteKeys = buildList {
                if (detail.siteKey.isNotBlank()) add(detail.siteKey)
                detail.playLines.mapNotNull { it.siteKey.takeIf { k -> k.isNotBlank() } }.forEach { add(it) }
            }.distinct().take(5)
            store.upsertFollow(
                FollowedSeriesItem(
                    normKey = norm,
                    title = detail.vodName,
                    poster = detail.vodPic,
                    knownMaxEpisode = realCount,
                    latestEpisodeCount = realCount,
                    latestEpisodeName = latestName,
                    hasUnreadUpdate = false,
                    preferredSiteKeys = siteKeys,
                    lastBestSiteKey = detail.siteKey.takeIf { it.isNotBlank() },
                    lastBestSiteName = detail.siteName.takeIf { it.isNotBlank() },
                    lastBestVodId = detail.vodId.takeIf { it.isNotBlank() },
                    addedAt = now,
                    updatedAt = now,
                    deleted = false,
                ),
            )
            store.syncDirty = true
            true
        }
    }

    /**
     * Background silent check for followed series updates across preferred + top alive sites.
     * Returns only series that newly advanced (`latestEpisodeCount > knownMaxEpisode`).
     */
    suspend fun checkFollowedUpdates(maxSitesPerItem: Int = 4): List<FollowedSeriesItem> =
        withContext(Dispatchers.IO) {
            val activeFollows = store.loadFollows()
            if (activeFollows.isEmpty()) return@withContext emptyList()
            val sub = store.readCachedSubscription()
            if (sub == null || sub.sites.isEmpty()) return@withContext emptyList()

            val inputs = activeFollows.map { f ->
                FollowCheckInput(
                    normKey = f.normKey.ifBlank { normalizeTitle(f.title) },
                    title = f.title,
                    poster = f.poster,
                    knownMaxEpisode = f.knownMaxEpisode,
                    preferredSiteKeys = f.preferredSiteKeys,
                )
            }
            val raw = core.checkFollowedUpdatesJson(
                json.encodeToString(inputs),
                maxSitesPerItem.coerceIn(1, 6).toUInt(),
            )
            val results = json.decodeFromString<List<FollowUpdateCheckItem>>(raw)
            val newlyUpdated = mutableListOf<FollowedSeriesItem>()
            val now = System.currentTimeMillis()

            for (res in results) {
                if (!res.hasUpdate || res.latestEpisodeCount <= 0) continue
                val current = store.findFollow(res.title, res.normKey) ?: continue
                if (res.latestEpisodeCount > current.knownMaxEpisode) {
                    val isBrandNew = res.latestEpisodeCount > current.latestEpisodeCount || !current.hasUnreadUpdate
                    val prefKeys = (listOfNotNull(res.bestSiteKey) + current.preferredSiteKeys)
                        .filter { it.isNotBlank() }
                        .distinct()
                        .take(5)
                    val updatedItem = current.copy(
                        latestEpisodeCount = res.latestEpisodeCount,
                        latestEpisodeName = res.latestEpisodeName.ifBlank { "第${res.latestEpisodeCount}集" },
                        hasUnreadUpdate = true,
                        preferredSiteKeys = prefKeys,
                        lastBestSiteKey = res.bestSiteKey?.takeIf { it.isNotBlank() } ?: current.lastBestSiteKey,
                        lastBestSiteName = res.bestSiteName?.takeIf { it.isNotBlank() } ?: current.lastBestSiteName,
                        lastBestVodId = res.bestVodId?.takeIf { it.isNotBlank() } ?: current.lastBestVodId,
                        updatedAt = now,
                    )
                    store.upsertFollow(updatedItem)
                    store.syncDirty = true
                    if (isBrandNew) {
                        newlyUpdated.add(updatedItem)
                    }
                }
            }
            newlyUpdated
        }

    /**
     * Resolves a followed series directly to its best updated `VodDetail`, fastest line, and latest real episode index.
     */
    suspend fun resolveFollowToLatestEpisode(follow: FollowedSeriesItem): RelayPlaybackTarget? =
        withContext(Dispatchers.IO) {
            var targetDetail: VodDetail? = null
            val bestSite = follow.lastBestSiteKey.orEmpty()
            val bestVod = follow.lastBestVodId.orEmpty()
            if (bestSite.isNotBlank() && bestVod.isNotBlank()) {
                targetDetail = runCatching { vodDetail(bestSite, bestVod, forceRefresh = true) }.getOrNull()
            }
            if (targetDetail == null || targetDetail.playLines.isEmpty()) {
                val hits = runCatching { vodSearch(follow.title) }.getOrDefault(emptyList())
                val norm = follow.normKey.ifBlank { normalizeTitle(follow.title) }
                val candidates = hits.filter { !it.isMetaSearch && it.vodTag != "folder" }
                    .sortedByDescending { if (normalizeTitle(it.vodName) == norm) 1 else 0 }
                    .take(4)
                for (cand in candidates) {
                    val det = runCatching { vodDetail(cand.siteKey, cand.vodId, forceRefresh = true) }.getOrNull()
                    if (det != null && det.playLines.isNotEmpty()) {
                        val (realCnt, _) = countRealEpisodesForDetail(det)
                        if (targetDetail == null || realCnt >= follow.latestEpisodeCount) {
                            targetDetail = det
                            if (realCnt >= follow.latestEpisodeCount) break
                        }
                    }
                }
            }
            val det = targetDetail ?: return@withContext null
            if (det.playLines.isEmpty()) return@withContext null

            // Pick line that actually has the highest real episode count
            var bestLineIdx = 0
            var bestEpCount = -1
            det.playLines.forEachIndexed { idx, line ->
                val cnt = line.episodes.count { MediaTitleNormalizer.isRealEpisodeName(it.name) }
                if (cnt > bestEpCount) {
                    bestEpCount = cnt
                    bestLineIdx = idx
                }
            }
            val chosenLine = det.playLines[bestLineIdx]
            val latestEpIdx = MediaTitleNormalizer.findLatestRealEpisodeIndex(chosenLine.episodes)
            store.markFollowRead(follow.normKey.ifBlank { normalizeTitle(follow.title) }, follow.latestEpisodeCount)
            store.syncDirty = true
            RelayPlaybackTarget(
                detail = det,
                lineIndex = bestLineIdx,
                episodeIndex = latestEpIdx,
                startPositionMs = 0L,
                switchedSite = false,
            )
        }

    // =========================================================================
    // 3. Personal Netdisk Multi-Device Sync (Protocol v2) & Seamless Resume
    // =========================================================================

    fun getSelfDeviceInfo(): SyncedDeviceInfo {
        val deviceId = store.getOrCreateDeviceId()
        val storedName = store.syncDeviceName
        val name = storedName.ifBlank {
            formatReadableDeviceName(
                manufacturer = runCatching { Build.MANUFACTURER }.getOrNull(),
                model = runCatching { Build.MODEL }.getOrNull(),
                platform = devicePlatform,
            ).also { store.syncDeviceName = it }
        }
        val now = System.currentTimeMillis()
        val existing = store.loadLinkedDevices().firstOrNull { it.deviceId == deviceId }
        return SyncedDeviceInfo(
            deviceId = deviceId,
            name = name,
            platform = devicePlatform,
            pairedAt = existing?.pairedAt?.takeIf { it > 0L } ?: now,
            lastSeenAt = now,
        )
    }

    fun loggedInSyncDrives(): List<LoggedInSyncDrive> {
        val creds = getCredentials()
        return buildList {
            if (creds.quarkCookie.isNotBlank()) {
                add(LoggedInSyncDrive(SyncDriveProvider.QUARK, creds.quarkNickname))
            }
            if (creds.ucCookie.isNotBlank()) {
                add(LoggedInSyncDrive(SyncDriveProvider.UC, creds.ucNickname))
            }
            if (creds.aliRefreshToken.isNotBlank()) {
                add(LoggedInSyncDrive(SyncDriveProvider.ALI, creds.aliNickname))
            }
            if (creds.baiduCookie.isNotBlank()) {
                add(LoggedInSyncDrive(SyncDriveProvider.BAIDU, creds.baiduNickname))
            }
            if (creds.pan123Token.isNotBlank()) {
                add(LoggedInSyncDrive(SyncDriveProvider.PAN123, creds.pan123Nickname))
            }
        }
    }

    fun getSyncStatus(): NetdiskSyncStatus {
        val self = getSelfDeviceInfo()
        val loggedKeys = loggedInSyncDrives().map { it.provider.key }.toSet()
        val rawProvider = store.syncDriveProvider?.takeIf { SyncDriveProvider.fromKey(it) != null }
        val activeProvider = rawProvider?.takeIf { it in loggedKeys }
        val activeGroup = store.syncGroupId?.takeIf { it.isNotBlank() }
        val devices = if (activeGroup != null) store.loadLinkedDevices() else emptyList()
        return NetdiskSyncStatus(
            deviceId = self.deviceId,
            deviceName = self.name,
            platform = self.platform,
            syncDriveProvider = activeProvider,
            syncGroupId = activeGroup,
            linkedDevices = devices,
            lastVersion = if (activeGroup != null) store.syncLastVersion else 0L,
            lastSyncedAtMs = if (activeGroup != null) store.syncLastSyncedAtMs else 0L,
        )
    }

    fun selectSyncDrive(provider: String?): NetdiskSyncStatus {
        val normalized = SyncDriveProvider.fromKey(provider)?.key
        val prevProvider = store.syncDriveProvider
        val prevGroup = store.syncGroupId
        if (prevProvider != null && prevProvider != normalized) {
            val selfId = getSelfDeviceInfo().deviceId
            activePairAttemptId.incrementAndGet()
            activePairingCode = null
            store.clearSyncGroupMetadata(clearDriveSelection = false)
            if (!prevGroup.isNullOrBlank()) {
                repoScope.launch {
                    runCatching {
                        withTimeout(8_000L) {
                            core.syncRemoveNetdiskDeviceJson(prevProvider, prevGroup, selfId)
                        }
                    }
                }
            }
        }
        store.syncDriveProvider = normalized
        return getSyncStatus()
    }

    fun disconnectSync(clearDriveSelection: Boolean = false) {
        activePairAttemptId.incrementAndGet()
        activePairingCode = null
        val prevProvider = store.syncDriveProvider
        val prevGroup = store.syncGroupId
        val selfId = getSelfDeviceInfo().deviceId
        store.clearSyncGroupMetadata(clearDriveSelection = clearDriveSelection)
        if (!prevProvider.isNullOrBlank() && !prevGroup.isNullOrBlank()) {
            repoScope.launch {
                runCatching {
                    withTimeout(8_000L) {
                        core.syncRemoveNetdiskDeviceJson(prevProvider, prevGroup, selfId)
                    }
                }
            }
        }
    }

    fun buildLocalSyncState(): SyncStateV2 {
        val now = System.currentTimeMillis()
        val subs = if (store.vodSubUrl.isNotBlank() || store.liveSubUrl.isNotBlank()) {
            SyncedSubscriptions(
                vodUrl = store.vodSubUrl,
                liveUrl = store.liveSubUrl,
                updatedAt = store.subscriptionsUpdatedAtMs.takeIf { it > 0L } ?: 1_000L,
            )
        } else {
            null
        }

        val history = store.loadAllWatchHistoryRaw().map { item ->
            val norm = item.normKey.ifBlank { normalizeTitle(item.vodName) }
            SyncedHistoryItem(
                normKey = norm,
                title = item.vodName,
                poster = item.vodPic,
                siteKey = item.siteKey,
                siteName = item.siteName,
                vodId = item.vodId,
                lineIndex = item.lineIndex,
                lineName = item.lineName,
                episodeIndex = item.episodeIndex,
                episodeName = item.episodeName,
                episodeUrl = item.episodeUrl.trim().takeIf { it.length <= 2048 }.orEmpty(),
                lineSiteKey = item.lineSiteKey.trim(),
                positionSec = (item.positionMs / 1000L).toDouble(),
                durationSec = (item.durationMs / 1000L).toDouble(),
                updatedAt = item.updatedAtMs,
                deleted = item.deleted,
            )
        }

        val follows = store.loadAllFollowsRaw().map { f ->
            val norm = f.normKey.ifBlank { normalizeTitle(f.title) }
            SyncedFollowItem(
                normKey = norm,
                title = f.title,
                poster = f.poster,
                knownMaxEpisode = f.knownMaxEpisode,
                latestEpisodeCount = f.latestEpisodeCount,
                latestEpisodeName = f.latestEpisodeName,
                hasUnreadUpdate = f.hasUnreadUpdate,
                preferredSiteKeys = f.preferredSiteKeys,
                lastBestSiteKey = f.lastBestSiteKey,
                lastBestSiteName = f.lastBestSiteName,
                lastBestVodId = f.lastBestVodId,
                addedAt = f.addedAt,
                updatedAt = f.updatedAt,
                deleted = f.deleted,
            )
        }

        val healthMap = getHealthySites(includeDead = true)
            .filter { it.avgLatencyMs > 0L || !it.alive || it.inCooldown }
            .associate { entry ->
                entry.site.key to SyncedSiteHealth(
                    score = entry.score,
                    avgLatencyMs = entry.avgLatencyMs,
                    cooldownUntil = entry.cooldownUntilMs,
                    updatedAt = now,
                )
            }

        return SyncStateV2(
            schemaVersion = 2,
            groupId = store.syncGroupId.orEmpty(),
            version = store.syncLastVersion,
            updatedAt = now,
            subscriptions = subs,
            devices = store.loadLinkedDevices(),
            history = history,
            follows = follows,
            siteHealth = healthMap,
        )
    }

    private fun applyMergedSyncState(
        merged: SyncStateV2,
        version: Long,
        syncedAtMs: Long,
        groupIdOverride: String? = null,
        devicesOverride: List<SyncedDeviceInfo>? = null,
    ): SyncApplySummary {
        val localRaw = store.loadAllWatchHistoryRaw()
        val localRawByNorm = localRaw.associateBy {
            it.normKey.ifBlank { normalizeTitle(it.vodName) }
        }
        val localRawBySiteVod = localRaw
            .filter { it.siteKey.isNotBlank() && it.vodId.isNotBlank() }
            .associateBy { "${it.siteKey}::${it.vodId}" }
        val mergedHistory = AndroidSecretStore.sanitizeWatchHistoryItems(
            merged.history.map { h ->
                val norm = h.normKey.ifBlank { normalizeTitle(h.title) }
                val existing = localRawByNorm[norm]
                    ?: if (h.siteKey.isNotBlank() && h.vodId.isNotBlank()) {
                        localRawBySiteVod["${h.siteKey}::${h.vodId}"]
                    } else {
                        null
                    }
                val preservedEpUrl = h.episodeUrl.trim().takeIf { it.isNotBlank() && it.length <= 2048 }
                    ?: if (
                        existing != null &&
                        existing.siteKey == h.siteKey &&
                        existing.vodId == h.vodId &&
                        existing.episodeIndex == h.episodeIndex &&
                        existing.episodeUrl.isNotBlank()
                    ) {
                        existing.episodeUrl
                    } else {
                        ""
                    }
                val preservedLineSiteKey = h.lineSiteKey.trim().ifBlank {
                    if (existing != null && existing.siteKey == h.siteKey && existing.vodId == h.vodId) {
                        existing.lineSiteKey
                    } else {
                        ""
                    }
                }
                WatchHistoryItem(
                    id = if (h.siteKey.isNotBlank() && h.vodId.isNotBlank()) "${h.siteKey}::${h.vodId}" else "sync::$norm",
                    vodId = h.vodId,
                    vodName = h.title,
                    vodPic = h.poster.ifBlank { existing?.vodPic.orEmpty() },
                    siteKey = h.siteKey,
                    siteName = h.siteName,
                    lineIndex = h.lineIndex,
                    lineName = h.lineName,
                    episodeIndex = h.episodeIndex,
                    episodeName = h.episodeName,
                    episodeUrl = preservedEpUrl,
                    lineSiteKey = preservedLineSiteKey,
                    positionMs = (h.positionSec * 1000.0).toLong().coerceAtLeast(0L),
                    durationMs = (h.durationSec * 1000.0).toLong().coerceAtLeast(0L),
                    updatedAtMs = h.updatedAt,
                    normKey = norm,
                    deleted = h.deleted,
                )
            },
        )
        store.saveMergedWatchHistory(mergedHistory)

        val mergedFollows = merged.follows.map { f ->
            val norm = f.normKey.ifBlank { normalizeTitle(f.title) }
            FollowedSeriesItem(
                normKey = norm,
                title = f.title,
                poster = f.poster,
                knownMaxEpisode = f.knownMaxEpisode,
                latestEpisodeCount = f.latestEpisodeCount,
                latestEpisodeName = f.latestEpisodeName,
                hasUnreadUpdate = f.hasUnreadUpdate,
                preferredSiteKeys = f.preferredSiteKeys,
                lastBestSiteKey = f.lastBestSiteKey,
                lastBestSiteName = f.lastBestSiteName,
                lastBestVodId = f.lastBestVodId,
                addedAt = f.addedAt,
                updatedAt = f.updatedAt,
                deleted = f.deleted,
            )
        }
        store.saveMergedFollows(mergedFollows)

        var vodToReload: String? = null
        var liveToReload: String? = null
        val remoteSubs = merged.subscriptions
        if (remoteSubs != null) {
            var changedSubUrl = false
            val nextVod = remoteSubs.vodUrl.trim()
            if (nextVod.isNotBlank() && (!SyncSourceMatcher.isSameSourceUrl(nextVod, store.vodSubUrl) || store.readCachedSubscription() == null)) {
                store.vodSubUrl = nextVod
                vodToReload = nextVod
                changedSubUrl = true
            }
            val nextLive = remoteSubs.liveUrl.trim()
            if (nextLive.isNotBlank() && !SyncSourceMatcher.isSameSourceUrl(nextLive, store.liveSubUrl)) {
                store.liveSubUrl = nextLive
                liveToReload = nextLive
                changedSubUrl = true
            }
            if (remoteSubs.updatedAt > 0L && (changedSubUrl || remoteSubs.updatedAt > store.subscriptionsUpdatedAtMs)) {
                store.subscriptionsUpdatedAtMs = remoteSubs.updatedAt
            }
        }

        val effectiveGroupId = (groupIdOverride?.takeIf { it.isNotBlank() } ?: merged.groupId).trim()
        if (effectiveGroupId.isNotBlank()) {
            store.syncGroupId = effectiveGroupId
        }
        val effectiveDevices = devicesOverride ?: merged.devices
        if (effectiveDevices.isNotEmpty() || effectiveGroupId.isNotBlank()) {
            store.saveLinkedDevices(effectiveDevices)
        }
        if (version > 0L) {
            store.syncLastVersion = version
        }

        val now = System.currentTimeMillis()
        store.syncLastPullAtMs = now
        store.syncLastSyncedAtMs = if (syncedAtMs > 0L) syncedAtMs else now

        return SyncApplySummary(
            vodUrlToReload = vodToReload,
            liveUrlToReload = liveToReload,
            historyCount = store.loadWatchHistory().size,
            followCount = store.loadFollows().size,
            version = store.syncLastVersion,
            syncedAtMs = store.syncLastSyncedAtMs,
            groupId = effectiveGroupId,
            devices = effectiveDevices,
        )
    }

    private suspend fun <T> Deferred<T>.awaitCancellable(onCancelled: (() -> Unit)? = null): T =
        suspendCancellableCoroutine { cont ->
            cont.invokeOnCancellation {
                onCancelled?.invoke()
                this.cancel()
            }
            this.invokeOnCompletion { err ->
                if (cont.isActive) {
                    if (err != null) {
                        cont.resumeWithException(err)
                    } else {
                        @OptIn(ExperimentalCoroutinesApi::class)
                        cont.resume(this.getCompleted())
                    }
                }
            }
        }

    /**
     * Generates a 5-minute 6-digit pairing code (works with ZERO Netdisk logins via the zero-plaintext
     * E2EE relay, and simultaneously syncs to personal Netdisk whenever a Netdisk is logged in).
     */
    suspend fun createPairingCode(): PairingCodeSession = withContext(Dispatchers.IO) {
        val provider = getSyncStatus().syncDriveProvider.orEmpty()
        val attemptId = activePairAttemptId.incrementAndGet()
        val callerCancelled = AtomicBoolean(false)
        val selfJson = json.encodeToString(getSelfDeviceInfo())
        val localStateJson = json.encodeToString(buildLocalSyncState())

        val createDeferred = repoScope.async(Dispatchers.IO) {
            core.syncCreateNetdiskPairingJson(provider, selfJson, localStateJson)
        }
        val raw = withTimeoutOrNull(NETDISK_PAIR_TIMEOUT_MS) {
            createDeferred.awaitCancellable(onCancelled = { callerCancelled.set(true) })
        } ?: run {
            createDeferred.cancel()
            throw java.io.IOException("生成匹配码超时，请检查网络连接后重试")
        }
        if (callerCancelled.get() || activePairAttemptId.get() != attemptId) {
            throw CancellationException()
        }
        val parsed = json.decodeFromString<PairingCodeSession>(raw)
        val anchoredExpiresAt = SyncClockAnchor.anchorExpiresAtMs(parsed.expiresAtMs)
        val session = parsed.copy(expiresAtMs = anchoredExpiresAt)
        activePairingCode = session.code

        val now = System.currentTimeMillis()
        session.syncedDriveProvider?.takeIf { SyncDriveProvider.fromKey(it) != null }?.let { autoDrive ->
            if (store.syncDriveProvider.isNullOrBlank()) {
                store.syncDriveProvider = autoDrive
            }
        }
        if (session.groupId.isNotBlank()) {
            store.syncGroupId = session.groupId
        }
        if (session.devices.isNotEmpty()) {
            store.saveLinkedDevices(session.devices)
        }
        if (session.stateVersion > 0L) {
            store.syncLastVersion = session.stateVersion
        }
        store.syncDirty = false
        store.syncLastSyncedAtMs = now
        session
    }

    /**
     * Polls zero-plaintext E2EE pairing relay & Netdisk while the pairing code modal is open.
     * Never blocks behind [syncMutex] and supports 0ms cancellation.
     */
    suspend fun pollPairingStatus(
        expectedCode: String = activePairingCode.orEmpty(),
        groupId: String? = store.syncGroupId,
    ): Pair<NetdiskPairingPollResult, SyncApplySummary?>? = withContext(Dispatchers.IO) {
        val provider = getSyncStatus().syncDriveProvider.orEmpty()
        val cleanCode = expectedCode.filter { it.isDigit() }
        if (cleanCode.length != 6) return@withContext null
        val gid = groupId.orEmpty()
        val callerCancelled = AtomicBoolean(false)

        val pollDeferred = repoScope.async(Dispatchers.IO) {
            core.syncPollNetdiskPairingJson(provider, cleanCode, gid)
        }
        val raw = withTimeoutOrNull(NETDISK_POLL_TIMEOUT_MS) {
            pollDeferred.awaitCancellable(onCancelled = { callerCancelled.set(true) })
        } ?: run {
            pollDeferred.cancel()
            return@withContext null
        }
        if (callerCancelled.get()) throw CancellationException()

        val result = json.decodeFromString<NetdiskPairingPollResult>(raw)
        var summary: SyncApplySummary? = null
        if (result.claimed) {
            result.syncedDriveProvider?.takeIf { SyncDriveProvider.fromKey(it) != null }?.let { syncedProv ->
                store.syncDriveProvider = syncedProv
            }
            val remoteState = result.state
            if (remoteState != null) {
                summary = applyMergedSyncState(
                    merged = remoteState,
                    version = result.stateVersion.takeIf { it > 0L } ?: remoteState.version,
                    syncedAtMs = System.currentTimeMillis(),
                    groupIdOverride = result.groupId,
                    devicesOverride = result.devices.ifEmpty { remoteState.devices },
                )
            } else {
                if (result.groupId.isNotBlank()) store.syncGroupId = result.groupId
                if (result.devices.isNotEmpty()) store.saveLinkedDevices(result.devices)
                if (result.stateVersion > 0L) store.syncLastVersion = result.stateVersion
                store.syncLastSyncedAtMs = System.currentTimeMillis()
                summary = SyncApplySummary(
                    historyCount = store.loadWatchHistory().size,
                    followCount = store.loadFollows().size,
                    version = store.syncLastVersion,
                    syncedAtMs = store.syncLastSyncedAtMs,
                    groupId = store.syncGroupId.orEmpty(),
                    devices = store.loadLinkedDevices(),
                )
            }
            activePairingCode = null
        } else if (result.devices.isNotEmpty()) {
            store.saveLinkedDevices(result.devices)
        }
        result to summary
    }

    /**
     * Claims a 6-digit pairing code (works even on a freshly installed device with ZERO Netdisk logins!).
     * Never queues behind background [syncMutex] and supports 0ms coroutine cancellation.
     * Preserves 3-branch source conflict confirmation (does not touch local data when conflicting).
     */
    suspend fun claimPairingCode(
        code: String,
        overwriteOnConflict: Boolean = false,
    ): ClaimPairingOutcome = withContext(Dispatchers.IO) {
        val clean = code.filter { it.isDigit() }
        require(clean.length == 6) { "请输入完整的 6 位数字匹配码" }
        val provider = getSyncStatus().syncDriveProvider.orEmpty()

        val attemptId = activePairAttemptId.incrementAndGet()
        val callerCancelled = AtomicBoolean(false)
        val selfJson = json.encodeToString(getSelfDeviceInfo())
        val localStateJson = json.encodeToString(buildLocalSyncState())

        val claimDeferred = repoScope.async(Dispatchers.IO) {
            core.syncClaimNetdiskPairingJson(
                provider,
                clean,
                selfJson,
                localStateJson,
                overwriteOnConflict,
            )
        }
        val raw = withTimeoutOrNull(NETDISK_PAIR_TIMEOUT_MS) {
            claimDeferred.awaitCancellable(onCancelled = { callerCancelled.set(true) })
        } ?: run {
            claimDeferred.cancel()
            throw java.io.IOException("连接配对服务超时，请确认另一台设备正打开匹配码弹窗后重试")
        }
        if (callerCancelled.get() || activePairAttemptId.get() != attemptId) {
            throw CancellationException()
        }

        val res = json.decodeFromString<NetdiskPairingClaimResult>(raw)
        if (res.status == "conflict" && res.remoteState != null) {
            return@withContext ClaimPairingOutcome.RequiresOverwriteConfirm(
                PendingPairingOverwriteSession(
                    code = clean,
                    provider = res.syncedDriveProvider ?: provider,
                    groupId = res.groupId,
                    localVodUrl = res.localVodUrl.orEmpty(),
                    remoteVodUrl = res.remoteVodUrl.orEmpty(),
                    localLiveUrl = res.localLiveUrl.orEmpty(),
                    remoteLiveUrl = res.remoteLiveUrl.orEmpty(),
                    remoteState = res.remoteState,
                    stateVersion = res.stateVersion,
                    devices = res.devices,
                ),
            )
        }

        val merged = res.mergedState ?: error("同步数据解析失败，请重试")
        if (res.overwroteLocal || overwriteOnConflict) {
            store.purgeLocalDataWithoutTombstones()
            runCatching { core.resetSiteHealth(null) }
        }
        res.syncedDriveProvider?.takeIf { SyncDriveProvider.fromKey(it) != null }?.let { syncedProv ->
            store.syncDriveProvider = syncedProv
        }
        store.syncDirty = false
        val summary = applyMergedSyncState(
            merged = merged,
            version = res.stateVersion.takeIf { it > 0L } ?: merged.version,
            syncedAtMs = System.currentTimeMillis(),
            groupIdOverride = res.groupId,
            devicesOverride = res.devices.ifEmpty { merged.devices },
        )
        ClaimPairingOutcome.Paired(summary)
    }

    /**
     * Persists the newly paired state & mutual AI Vault trust chain to personal Netdisk in the background
     * without ever blocking the interactive 6-digit pairing handshake.
     */
    fun pushPairedStateToNetdiskInBackground() {
        val status = getSyncStatus()
        if (status.syncDriveProvider.isNullOrBlank() || status.syncGroupId.isNullOrBlank()) return
        repoScope.launch(Dispatchers.IO) {
            runCatching { syncNow(forcePush = true) }
            runCatching { syncAiVaultNow() }
        }
    }

    /**
     * Synchronizes local state with the selected netdisk (`auv_sync_state.json`).
     * Only runs automatically when already joined to a sync group (or when [forcePush] is true).
     */
    suspend fun syncNow(forcePush: Boolean = false): SyncApplySummary? = withContext(Dispatchers.IO) {
        val status = getSyncStatus()
        val provider = status.syncDriveProvider ?: return@withContext null
        if (!status.isLinked && !forcePush) return@withContext null

        syncMutex.withLock {
            val selfJson = json.encodeToString(getSelfDeviceInfo())
            val localStateJson = json.encodeToString(buildLocalSyncState())
            val effectiveForcePush = forcePush || store.syncDirty
            val syncDeferred = repoScope.async(Dispatchers.IO) {
                core.syncNetdiskNowJson(provider, selfJson, localStateJson, effectiveForcePush)
            }
            val raw = withTimeout(NETDISK_SYNC_TIMEOUT_MS) {
                syncDeferred.awaitCancellable()
            }
            val res = json.decodeFromString<NetdiskSyncResult>(raw)
            if (res.removed) {
                store.clearSyncGroupMetadata(clearDriveSelection = false)
                resetSyncErrorThrottle()
                return@withLock SyncApplySummary(removedFromGroup = true)
            }
            if (res.pushed || effectiveForcePush) {
                store.syncDirty = false
            }
            resetSyncErrorThrottle()
            applyMergedSyncState(
                merged = res.mergedState,
                version = res.version,
                syncedAtMs = res.updatedAt.takeIf { it > 0L } ?: System.currentTimeMillis(),
                groupIdOverride = res.groupId,
                devicesOverride = res.devices.ifEmpty { res.mergedState.devices },
            )
        }
    }

    suspend fun removeDevice(targetDeviceId: String): NetdiskRemoveDeviceResult = withContext(Dispatchers.IO) {
        val status = getSyncStatus()
        val groupId = status.syncGroupId
            ?: throw IllegalStateException("当前未加入同步设备组")
        val cleanTarget = targetDeviceId.trim()
        require(cleanTarget.isNotEmpty()) { "无效的设备标识" }
        val provider = status.syncDriveProvider

        if (provider.isNullOrBlank()) {
            val remaining = status.linkedDevices.filter { it.deviceId != cleanTarget }
            if (cleanTarget == status.deviceId || remaining.size <= 1) {
                store.clearSyncGroupMetadata(clearDriveSelection = false)
                return@withContext NetdiskRemoveDeviceResult(
                    removed = true,
                    groupId = "",
                    version = 0L,
                    devices = emptyList(),
                )
            }
            store.saveLinkedDevices(remaining)
            store.syncLastSyncedAtMs = System.currentTimeMillis()
            return@withContext NetdiskRemoveDeviceResult(
                removed = true,
                groupId = groupId,
                version = status.lastVersion + 1L,
                devices = remaining,
            )
        }

        val removeDeferred = repoScope.async(Dispatchers.IO) {
            core.syncRemoveNetdiskDeviceJson(provider, groupId, cleanTarget)
        }
        val raw = withTimeout(NETDISK_SYNC_TIMEOUT_MS) {
            removeDeferred.awaitCancellable()
        }
        val res = json.decodeFromString<NetdiskRemoveDeviceResult>(raw)
        if (cleanTarget == status.deviceId || res.groupId.isBlank() || res.devices.size <= 1) {
            store.clearSyncGroupMetadata(clearDriveSelection = false)
        } else {
            store.saveLinkedDevices(res.devices)
            if (res.version > 0L) store.syncLastVersion = res.version
            store.syncLastSyncedAtMs = System.currentTimeMillis()
        }
        res
    }

    suspend fun syncPullAndMergeIfDue(force: Boolean = false): SyncApplySummary? =
        withContext(Dispatchers.IO) {
            val status = getSyncStatus()
            if (!status.isLinked) return@withContext null
            val now = System.currentTimeMillis()
            if (!force && (now - store.syncLastPullAtMs) < AndroidSecretStore.FOREGROUND_SYNC_PULL_INTERVAL_MS) {
                if (store.syncDirty) {
                    syncPushQuietly()
                }
                return@withContext null
            }
            try {
                syncNow(forcePush = force || store.syncDirty)
            } catch (t: Throwable) {
                if (t is CancellationException) throw t
                reportSyncFailure(t, status.syncDriveProvider, force = false)
                throw t
            }
        }

    suspend fun syncPushQuietly(suppressTransientErrors: Boolean = false): Boolean = withContext(Dispatchers.IO) {
        val status = getSyncStatus()
        if (!status.isLinked) return@withContext false
        runCatching {
            val summary = syncNow(forcePush = true)
            summary != null && !summary.removedFromGroup
        }.onFailure {
            if (it !is CancellationException) {
                store.syncDirty = true
                val classified = NetdiskSyncErrorFormatter.classify(it, status.syncDriveProvider)
                val skipToast = (suppressTransientErrors || appInBackground) &&
                    classified.kind == NetdiskSyncErrorKind.UNAVAILABLE
                if (!skipToast) {
                    reportSyncFailure(it, status.syncDriveProvider, force = false)
                }
            }
        }.getOrDefault(false)
    }

    /**
     * Zero-latency synchronous Continue Watching resolver (Tier 0 cache hit + Tier 1 saved episodeUrl).
     * Returns immediately (<1ms) whenever the detail is cached locally (even stale) or `item.episodeUrl`
     * was recorded on this device, eliminating the blocking "正在打开..." spinner on Home resume cards.
     */
    fun tryResolveRelayInstant(item: WatchHistoryItem): RelayPlaybackTarget? {
        // Tier 0: Local detail cache hit (exact site+vodId OR normalized-title index)
        val cached = peekCachedDetail(item.siteKey, item.vodId, item.vodName)
        if (cached != null && cached.playLines.isNotEmpty()) {
            val lineIdx = cached.playLines
                .indexOfFirst { it.name == item.lineName && it.episodes.isNotEmpty() }
                .takeIf { it >= 0 }
                ?: item.lineIndex.coerceIn(0, cached.playLines.lastIndex)
            val epIdx = MediaTitleNormalizer.findMatchingEpisodeIndex(
                cached.playLines[lineIdx].episodes,
                item.episodeIndex,
                item.episodeName,
            )
            return RelayPlaybackTarget(
                detail = cached,
                lineIndex = lineIdx,
                episodeIndex = epIdx,
                startPositionMs = item.positionMs,
                switchedSite = cached.siteKey != item.siteKey,
                needsBackgroundHydration = false,
            )
        }

        // Tier 1: Saved or synced playable `episodeUrl` — launch Player immediately and hydrate full episode list in background
        val savedEpUrl = item.episodeUrl.trim()
        if (savedEpUrl.isNotBlank()) {
            val inferredCloud = when {
                savedEpUrl.startsWith("nd:quark:") || savedEpUrl.startsWith("quark") -> "quark"
                savedEpUrl.startsWith("nd:uc:") -> "uc"
                savedEpUrl.startsWith("nd:baidu:") -> "baidu"
                savedEpUrl.startsWith("nd:ali:") -> "ali"
                savedEpUrl.startsWith("nd:pan123:") -> "pan123"
                else -> null
            }
            val effectiveLineSiteKey = item.lineSiteKey.ifBlank { item.siteKey }
            val synthetic = VodDetail(
                vodId = item.vodId,
                vodName = item.vodName,
                vodPic = item.vodPic,
                siteKey = item.siteKey,
                siteName = item.siteName,
                playLines = listOf(
                    VodPlayLine(
                        name = item.lineName.ifBlank { "默认线路" },
                        siteKey = effectiveLineSiteKey,
                        siteName = item.siteName,
                        cloudProvider = inferredCloud,
                        episodes = listOf(
                            VodEpisode(
                                name = item.episodeName.ifBlank { "正片" },
                                url = savedEpUrl,
                                netdiskType = inferredCloud,
                            ),
                        ),
                    ),
                ),
            )
            return RelayPlaybackTarget(
                detail = synthetic,
                lineIndex = 0,
                episodeIndex = 0,
                startPositionMs = item.positionMs,
                switchedSite = false,
                needsBackgroundHydration = item.siteKey.isNotBlank() && item.vodId.isNotBlank(),
            )
        }

        return null
    }

    /**
     * Cross-source seamless relay playback resolver (always runs INSIDE the already-opened Player screen):
     * 1. Tier 0/1: Instant 0ms return via local detail cache or saved/synced `item.episodeUrl`.
     * 2. Prewarms DEX spider JAR if needed (prevents cold-start 5s timeouts on first Home click).
     * 3. Tier 2A: Exact same-site `vodDetail` even if site was temporarily cooled down (7s cap).
     * 4. Tier 2B: Parallel first-win race across top 8 planned sites (including netdisk sites for 4K/netdisk history).
     */
    suspend fun resolveRelayPlayback(item: WatchHistoryItem): RelayPlaybackTarget =
        withContext(Dispatchers.IO) {
            tryResolveRelayInstant(item)?.let { return@withContext it }

            var sub = store.readCachedSubscription()
            if (sub == null && store.vodSubUrl.isNotBlank()) {
                sub = withTimeoutOrNull(8_000L) {
                    runCatching {
                        loadSubscription(store.vodSubUrl, autoSelectFirstMultiRepo = true).subscription
                    }.getOrNull()
                } ?: store.readCachedSubscription()
            }
            val allSubSites = sub?.sites.orEmpty()
            val healthySites = getHealthySites(includeDead = false)
            val isSelfContainedNetdisk = item.vodId.startsWith("ndshare::") ||
                item.vodId.startsWith("ndmulti::") ||
                item.vodId.startsWith("ndhtml::")

            // Prewarm DEX spider JAR once before detail/search calls so cold boot never eats our timeout
            sub?.spider?.takeIf { it.isNotBlank() }?.let { jar ->
                if (allSubSites.any { it.api.startsWith("csp_") }) {
                    withTimeoutOrNull(6_000L) { spiderHost.prewarmJar(jar) }
                }
            }

            val hasSameSite = item.siteKey.isNotBlank() &&
                item.vodId.isNotBlank() &&
                (allSubSites.any { it.key == item.siteKey } ||
                    healthySites.any { it.site.key == item.siteKey } ||
                    item.siteKey in CLOUD_PROVIDER_KEYS ||
                    isSelfContainedNetdisk)

            if (hasSameSite) {
                val sameDetail = withTimeoutOrNull(7_000L) {
                    runCatching { vodDetail(item.siteKey, item.vodId) }.getOrNull()
                }
                if (sameDetail != null && sameDetail.playLines.isNotEmpty()) {
                    val lineIdx = sameDetail.playLines
                        .indexOfFirst { it.name == item.lineName && it.episodes.isNotEmpty() }
                        .takeIf { it >= 0 }
                        ?: item.lineIndex.coerceIn(0, sameDetail.playLines.lastIndex)
                    val epIdx = MediaTitleNormalizer.findMatchingEpisodeIndex(
                        sameDetail.playLines[lineIdx].episodes,
                        item.episodeIndex,
                        item.episodeName,
                    )
                    return@withContext RelayPlaybackTarget(
                        detail = sameDetail,
                        lineIndex = lineIdx,
                        episodeIndex = epIdx,
                        startPositionMs = item.positionMs,
                        switchedSite = false,
                        needsBackgroundHydration = false,
                    )
                }
            }

            // Tier 2B: Parallel first-win cross-source race across top 8 planned sites (including netdisk)
            val targetNorm = item.normKey.ifBlank { normalizeTitle(item.vodName) }
            val poolSource = healthySites.map { it.site }.ifEmpty { allSubSites }
            val candidates = SearchSiteCandidatePlanner.planSearchSites(poolSource, maxSites = 12)
                .filter { it.key != item.siteKey }
                .take(8)

            if (item.vodName.isNotBlank() && candidates.isNotEmpty()) {
                val raced = withTimeoutOrNull(9_000L) {
                    coroutineScope {
                        val winner = CompletableDeferred<RelayPlaybackTarget?>()
                        val remaining = AtomicInteger(candidates.size)
                        val jobs = candidates.map { site ->
                            launch(Dispatchers.IO) {
                                val resolvedTarget = runCatching {
                                    val rawHits = withTimeoutOrNull(5_000L) {
                                        core.vodSearchJson(item.vodName, listOf(site.key))
                                    } ?: return@runCatching null
                                    val hits = json.decodeFromString<List<VodItem>>(rawHits)
                                    val matched = hits
                                        .filter { !it.isMetaSearch && it.vodTag != "folder" }
                                        .sortedWith(
                                            compareByDescending<VodItem> { normalizeTitle(it.vodName) == targetNorm }
                                                .thenByDescending { normalizeTitle(it.vodName).contains(targetNorm) },
                                        )
                                        .firstOrNull {
                                            val n = normalizeTitle(it.vodName)
                                            n == targetNorm || (targetNorm.length >= 2 && n.contains(targetNorm))
                                        } ?: return@runCatching null

                                    val det = withTimeoutOrNull(5_000L) {
                                        vodDetail(matched.siteKey, matched.vodId)
                                    } ?: return@runCatching null
                                    if (det.playLines.isEmpty()) return@runCatching null
                                    val bestLineIdx = det.playLines
                                        .indexOfFirst { it.name == item.lineName && it.episodes.isNotEmpty() }
                                        .takeIf { it >= 0 }
                                        ?: det.playLines
                                            .indexOfFirst { it.cloudProvider == null && it.episodes.isNotEmpty() }
                                            .takeIf { it >= 0 }
                                        ?: det.playLines.indexOfFirst { it.episodes.isNotEmpty() }.coerceAtLeast(0)
                                    val chosenLine = det.playLines.getOrNull(bestLineIdx) ?: return@runCatching null
                                    if (chosenLine.episodes.isEmpty()) return@runCatching null
                                    val epIdx = MediaTitleNormalizer.findMatchingEpisodeIndex(
                                        chosenLine.episodes,
                                        item.episodeIndex,
                                        item.episodeName,
                                    )
                                    RelayPlaybackTarget(
                                        detail = det,
                                        lineIndex = bestLineIdx,
                                        episodeIndex = epIdx,
                                        startPositionMs = item.positionMs,
                                        switchedSite = matched.siteKey != item.siteKey,
                                        needsBackgroundHydration = false,
                                    )
                                }.getOrNull()

                                if (resolvedTarget != null) {
                                    winner.complete(resolvedTarget)
                                } else if (remaining.decrementAndGet() <= 0) {
                                    winner.complete(null)
                                }
                            }
                        }
                        val out = winner.await()
                        jobs.forEach { it.cancel() }
                        out
                    }
                }
                if (raced != null) {
                    return@withContext raced
                }
            }

            throw IllegalStateException("未找到可用的续播播放源，可搜索其他片源继续观看")
        }

    // =========================================================================
    // 4. Cloud Netdisk Credentials, QR & LAN Config Push
    // =========================================================================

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

    /**
     * Purges leftover files inside `TVBox缓存` (and matching recycle-bin entries) across all
     * logged-in cloud drives once per process startup (covers kill -9 / force-quit leftovers).
     * Never blocks UI threads and never touches `/地道影视同步` or any user folder.
     */
    fun purgeNetdiskTempOnStartup() {
        if (!startupTempPurgeStarted.compareAndSet(false, true)) return
        repoScope.launch {
            runCatching { core.cloudPurgeAllTemp() }
        }
    }

    /**
     * Releases and deletes the temporary `TVBox缓存` file(s) transferred for [episodeUrl]
     * (including `nd:*:share:*`, raw share URLs, and DEX spider URLs that resolved to a netdisk
     * transfer — or all tracked session temp files if [episodeUrl] is null/blank) on player exit
     * or episode switch. Non-blocking; O(1) zero-I/O no-op in Rust when nothing is tracked.
     */
    fun releaseNetdiskTempForEpisode(episodeUrl: String?) {
        val clean = episodeUrl?.trim().orEmpty()
        repoScope.launch {
            runCatching { core.cloudReleaseTempForEpisodeJson(clean) }
        }
    }

    suspend fun cleanupNetdiskTemp(provider: String, keepIds: List<String> = emptyList()): String =
        withContext(Dispatchers.IO) {
            core.cloudCleanupTempJson(provider, keepIds)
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

    // =========================================================================
    // 5. Multi-Device E2EE AI Provider Config & Mutual Trust-Chain Vault
    // =========================================================================

    suspend fun getAiVaultStatus(): AiVaultStatusSummary = withContext(Dispatchers.IO) {
        val status = getSyncStatus()
        val selfJson = json.encodeToString(getSelfDeviceInfo())
        val raw = core.aiGetVaultStatusJson(
            selfJson,
            status.syncDriveProvider.orEmpty(),
            status.syncGroupId.orEmpty(),
        )
        json.decodeFromString(raw)
    }

    suspend fun saveAiProviderConfig(config: AiProviderConfig): AiVaultStatusSummary =
        withContext(Dispatchers.IO) {
            val status = getSyncStatus()
            val selfJson = json.encodeToString(getSelfDeviceInfo())
            val cfgJson = json.encodeToString(
                config.copy(
                    updatedAt = if (config.updatedAt > 0L) config.updatedAt else System.currentTimeMillis(),
                ),
            )
            val raw = core.aiSaveProviderConfigJson(
                cfgJson,
                selfJson,
                status.syncDriveProvider.orEmpty(),
                status.syncGroupId.orEmpty(),
            )
            json.decodeFromString(raw)
        }

    suspend fun clearAiProviderConfig(): AiVaultStatusSummary = withContext(Dispatchers.IO) {
        val status = getSyncStatus()
        val selfJson = json.encodeToString(getSelfDeviceInfo())
        val raw = core.aiClearProviderConfigJson(
            selfJson,
            status.syncDriveProvider.orEmpty(),
            status.syncGroupId.orEmpty(),
        )
        json.decodeFromString(raw)
    }

    suspend fun syncAiVaultNow(): AiVaultStatusSummary = withContext(Dispatchers.IO) {
        val status = getSyncStatus()
        val selfJson = json.encodeToString(getSelfDeviceInfo())
        val provider = status.syncDriveProvider
        val groupId = status.syncGroupId
        val raw = if (!provider.isNullOrBlank() && !groupId.isNullOrBlank()) {
            core.aiSyncVaultNowJson(provider, selfJson, groupId)
        } else {
            core.aiGetVaultStatusJson(selfJson, provider.orEmpty(), groupId.orEmpty())
        }
        json.decodeFromString(raw)
    }

    suspend fun testAiProviderConnection(config: AiProviderConfig): AiConnectionTestResult =
        withContext(Dispatchers.IO) {
            val effective = if (config.apiKey.isBlank()) {
                val storedKey = runCatching { getAiVaultStatus().config?.apiKey.orEmpty() }
                    .getOrDefault("")
                config.copy(apiKey = storedKey)
            } else {
                config
            }
            val raw = core.aiTestProviderConnectionJson(json.encodeToString(effective))
            json.decodeFromString(raw)
        }

    fun hasLocalAiConfig(): Boolean =
        runCatching { core.aiHasLocalConfig(json.encodeToString(getSelfDeviceInfo())) }
            .getOrDefault(false)

    suspend fun aiSmartSearch(
        prompt: String,
        excludeTitles: List<String> = emptyList(),
    ): AiSmartSearchResult =
        withContext(Dispatchers.IO) {
            val selfJson = json.encodeToString(getSelfDeviceInfo())
            val excludeJson = if (excludeTitles.isEmpty()) {
                "[]"
            } else {
                json.encodeToString(excludeTitles)
            }
            val raw = core.aiSmartSearchJson(selfJson, prompt, excludeJson)
            json.decodeFromString(raw)
        }

    suspend fun startLanAiSearchPush(
        deviceName: String,
        onPromptSubmitted: (seq: Long, prompt: String) -> Unit,
        onNextBatchRequested: (seq: Long) -> Unit = {},
        onCandidateSelected: (title: String?) -> Unit,
    ): NativeLanPushInfo = withContext(Dispatchers.IO) {
        core.startLanAiSearchPush(
            deviceName,
            object : NativeLanAiSearchCallback {
                override fun onAiPromptSubmitted(seq: ULong, prompt: String) {
                    onPromptSubmitted(seq.toLong(), prompt)
                }

                override fun onAiNextBatchRequested(seq: ULong) {
                    onNextBatchRequested(seq.toLong())
                }

                override fun onAiCandidateSelected(title: String) {
                    onCandidateSelected(title.trim().takeIf { it.isNotEmpty() })
                }
            },
        )
    }

    fun updateLanAiSearchStatus(status: LanAiSearchStatus) {
        runCatching {
            core.updateLanAiSearchStatusJson(json.encodeToString(status))
        }
    }

    fun stopLanAiSearchPush() {
        runCatching { core.stopLanAiSearchPush() }
    }

    companion object {
        private const val NETDISK_PAIR_TIMEOUT_MS = 25_000L
        private const val NETDISK_POLL_TIMEOUT_MS = 12_000L
        private const val NETDISK_SYNC_TIMEOUT_MS = 25_000L
        private const val SYNC_ERROR_TOAST_THROTTLE_MS = 60_000L
        private val CLOUD_PROVIDER_KEYS = setOf("quark", "uc", "baidu", "ali", "pan123", "bili")

        internal fun attachPlayFlagIfNeeded(episodeUrl: String, playFlag: String?): String {
            val raw = episodeUrl.trim()
            val flag = playFlag?.trim().orEmpty()
            if (raw.isEmpty() || flag.isEmpty()) return raw
            val lower = raw.lowercase()
            if (lower.startsWith("spiderflag::") ||
                lower.startsWith("nd:") ||
                lower.startsWith("ndshare::") ||
                lower.startsWith("quark:") ||
                lower.startsWith("quark-direct:") ||
                lower.startsWith("quark-share:") ||
                lower.startsWith("push://") ||
                lower.startsWith("push:") ||
                lower.startsWith("magnet:") ||
                lower.endsWith(".torrent") ||
                lower.startsWith("auvcache://")
            ) {
                return raw
            }
            val encodedFlag = java.net.URLEncoder.encode(flag, "UTF-8").replace("+", "%20")
            return "spiderflag::$encodedFlag::$raw"
        }

        internal fun formatReadableDeviceName(
            manufacturer: String?,
            model: String?,
            platform: String,
        ): String {
            val cleanModel = model?.trim().orEmpty()
            val cleanMfg = manufacturer?.trim().orEmpty()
            val combined = when {
                cleanModel.isBlank() -> if (platform == "tv") "Android TV" else "Android 手机"
                cleanMfg.isNotBlank() &&
                    !cleanModel.startsWith(cleanMfg, ignoreCase = true) &&
                    !cleanModel.contains("Android", ignoreCase = true) &&
                    !cleanModel.startsWith("sdk_", ignoreCase = true) -> "$cleanMfg $cleanModel"
                else -> cleanModel
            }
            return combined.take(36)
        }

        @Volatile
        private var sharedInstance: AuvRepository? = null

        fun getOrCreate(context: Context, proxyProfile: NativeProxyProfile): AuvRepository {
            sharedInstance?.let { return it }
            return synchronized(this) {
                sharedInstance ?: AuvRepository(context.applicationContext, proxyProfile).also {
                    sharedInstance = it
                }
            }
        }
    }
}
