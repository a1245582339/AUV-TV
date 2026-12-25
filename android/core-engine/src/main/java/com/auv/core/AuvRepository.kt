package com.auv.core

import android.content.Context
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Deferred
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.ExperimentalCoroutinesApi
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeout
import kotlinx.serialization.Serializable
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.Json
import uniffi.auv_core_ffi.AuvNativeCore
import uniffi.auv_core_ffi.NativeLanPushCallback
import uniffi.auv_core_ffi.NativeLanPushInfo
import uniffi.auv_core_ffi.NativeProxyProfile
import uniffi.auv_core_ffi.NativeProxyStats
import java.security.SecureRandom
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.atomic.AtomicLong
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

data class RelayPlaybackTarget(
    val detail: VodDetail,
    val lineIndex: Int,
    val episodeIndex: Int,
    val startPositionMs: Long,
    val switchedSite: Boolean,
)

@Serializable
internal data class StoredSyncConfigRecord(
    val apiBase: String = AuvRepository.DEFAULT_SYNC_API_BASE,
    val credentials: ClaimedSyncCredentials? = null,
    val lastVersion: Long = 0L,
    val lastSyncedAtMs: Long = 0L,
)

/**
 * Shared coroutine repository wrapping Rust `AuvNativeCore` + local proxy + SWR caching +
 * site health circuit-breaking + 256KB stream probing + series follow check + E2EE 6-digit sync.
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

    @Volatile
    private var snapshotPushJob: Job? = null

    @Volatile
    private var lastSelfPushedVersion: Long = 0L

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
        store.siteHealthLedgerJson.takeIf { it.isNotBlank() }?.let { savedLedger ->
            runCatching { core.importSiteHealthLedgerJson(savedLedger) }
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

    private fun activateLoadedSingleSubscription(sub: TvBoxSubscription) {
        store.writeCachedSubscription(sub)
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

    suspend fun vodCategory(siteKey: String, typeId: String, page: Int): CategoryPayload =
        withContext(Dispatchers.IO) {
            val raw = core.vodCategoryJson(siteKey, typeId, page.toUInt())
            persistSiteHealthLedger()
            json.decodeFromString(raw)
        }

    suspend fun vodSearch(keyword: String, siteKeys: List<String> = emptyList()): List<VodItem> =
        withContext(Dispatchers.IO) {
            val raw = core.vodSearchJson(keyword, siteKeys)
            persistSiteHealthLedger()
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
                        otherDet.playLines.take(2).map { ln ->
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
    // 3. 6-Digit Pairing, E2EE Sync (`https://sync.auvtv.ccwu.cc`) & Seamless Relay
    // =========================================================================

    fun getSyncStatus(): NativeSyncStatus =
        runCatching { json.decodeFromString<NativeSyncStatus>(core.syncGetStatusJson()) }
            .getOrDefault(NativeSyncStatus(lastSyncedAtMs = store.syncLastSyncedAtMs))

    fun disconnectSync() {
        activePairAttemptId.incrementAndGet()
        snapshotPushJob?.cancel()
        snapshotPushJob = null
        lastSelfPushedVersion = 0L
        runCatching { core.syncDisconnect() }
        store.syncDirty = false
    }

    fun buildLocalSyncState(): SyncStateV1 {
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

        return SyncStateV1(
            schemaVersion = 1,
            updatedAt = now,
            subscriptions = subs,
            history = history,
            follows = follows,
            siteHealth = healthMap,
        )
    }

    private fun applyMergedSyncState(
        merged: SyncStateV1,
        version: Long,
        syncedAtMs: Long,
    ): SyncApplySummary {
        val localRawByNorm = store.loadAllWatchHistoryRaw().associateBy {
            it.normKey.ifBlank { normalizeTitle(it.vodName) }
        }
        val mergedHistory = merged.history.map { h ->
            val norm = h.normKey.ifBlank { normalizeTitle(h.title) }
            val existing = localRawByNorm[norm]
            val preservedEpUrl = if (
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
            WatchHistoryItem(
                id = if (h.siteKey.isNotBlank() && h.vodId.isNotBlank()) "${h.siteKey}::${h.vodId}" else "sync::$norm",
                vodId = h.vodId,
                vodName = h.title,
                vodPic = h.poster,
                siteKey = h.siteKey,
                siteName = h.siteName,
                lineIndex = h.lineIndex,
                lineName = h.lineName,
                episodeIndex = h.episodeIndex,
                episodeName = h.episodeName,
                episodeUrl = preservedEpUrl,
                positionMs = (h.positionSec * 1000.0).toLong().coerceAtLeast(0L),
                durationMs = (h.durationSec * 1000.0).toLong().coerceAtLeast(0L),
                updatedAtMs = h.updatedAt,
                normKey = norm,
                deleted = h.deleted,
            )
        }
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

        val now = System.currentTimeMillis()
        store.syncLastPullAtMs = now
        store.syncLastSyncedAtMs = if (syncedAtMs > 0L) syncedAtMs else now

        return SyncApplySummary(
            vodUrlToReload = vodToReload,
            liveUrlToReload = liveToReload,
            historyCount = store.loadWatchHistory().size,
            followCount = store.loadFollows().size,
            version = version,
            syncedAtMs = store.syncLastSyncedAtMs,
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

    @Synchronized
    private fun ensureLocalSyncCredentialsReady(): Pair<Boolean, String?> {
        val prevRaw = store.getString(SYNC_CONFIG_STORAGE_KEY)
        if (getSyncStatus().configured) {
            return true to prevRaw
        }
        val existingBase = prevRaw?.let {
            runCatching { json.decodeFromString<StoredSyncConfigRecord>(it).apiBase }.getOrNull()
        }?.takeIf { it.isNotBlank() } ?: DEFAULT_SYNC_API_BASE
        val freshCfg = StoredSyncConfigRecord(
            apiBase = existingBase,
            credentials = generateFreshSyncCredentials(),
            lastVersion = 0L,
            lastSyncedAtMs = 0L,
        )
        store.setString(SYNC_CONFIG_STORAGE_KEY, json.encodeToString(freshCfg))
        return false to prevRaw
    }

    suspend fun createPairingCode(): PairingCodeSession = withContext(Dispatchers.IO) {
        val attemptId = activePairAttemptId.incrementAndGet()
        val (wasConfigured, previousConfigRaw) = ensureLocalSyncCredentialsReady()
        val preVersion = getSyncStatus().lastVersion
        val localStateJson = runCatching { json.encodeToString(buildLocalSyncState()) }.getOrNull()
        val abortedUnconfigured = AtomicBoolean(false)

        // Launch snapshot push in parallel without waiting on syncMutex or blocking 6-digit code UI display
        snapshotPushJob?.cancel()
        val pushJob = if (localStateJson != null) {
            repoScope.launch {
                runCatching {
                    withTimeout(PAIR_SNAPSHOT_PUSH_TIMEOUT_MS) {
                        val ackRaw = core.syncPushStateJson(localStateJson, DEFAULT_SYNC_API_BASE)
                        if (abortedUnconfigured.get() && activePairAttemptId.get() == attemptId) {
                            restorePreviousSyncConfigOnly(previousConfigRaw)
                            return@withTimeout
                        }
                        val ack = json.decodeFromString<SyncPushAck>(ackRaw)
                        if (ack.version > 0L && ack.version <= preVersion + 1L) {
                            lastSelfPushedVersion = maxOf(lastSelfPushedVersion, ack.version)
                        }
                        store.syncDirty = false
                        store.syncLastSyncedAtMs = if (ack.updatedAt > 0L) ack.updatedAt else System.currentTimeMillis()
                    }
                }.onFailure { err ->
                    if (abortedUnconfigured.get() && activePairAttemptId.get() == attemptId) {
                        restorePreviousSyncConfigOnly(previousConfigRaw)
                    } else if (err !is CancellationException) {
                        store.syncDirty = true
                    }
                }
            }.also { snapshotPushJob = it }
        } else {
            null
        }

        try {
            val createDeferred = repoScope.async(Dispatchers.IO) {
                core.syncCreatePairingCodeJson(DEFAULT_SYNC_API_BASE)
            }
            val rawSession = withTimeout(PAIR_CREATE_TIMEOUT_MS) {
                createDeferred.awaitCancellable()
            }
            val session = json.decodeFromString<PairingCodeSession>(rawSession)
            val baselineVersion = maxOf(preVersion, getSyncStatus().lastVersion, lastSelfPushedVersion)
            session.copy(initialVersion = baselineVersion)
        } catch (t: Throwable) {
            if (!wasConfigured) {
                abortedUnconfigured.set(true)
                if (activePairAttemptId.get() == attemptId) {
                    restorePreviousSyncConfigOnly(previousConfigRaw)
                }
            }
            pushJob?.cancel()
            throw t
        }
    }

    private fun restorePreviousSyncConfigOnly(previousSyncConfigRaw: String?) {
        if (previousSyncConfigRaw != null) {
            store.setString(SYNC_CONFIG_STORAGE_KEY, previousSyncConfigRaw)
        } else {
            store.remove(SYNC_CONFIG_STORAGE_KEY)
        }
    }

    /**
     * Lightweight `?sinceVersion=` poll used while the generated 6-digit pairing code modal is open.
     * Returns a non-null [SyncApplySummary] as soon as a peer device claims the code and advances the box version.
     */
    suspend fun pollPairingPeerSync(sinceVersion: Long): SyncApplySummary? =
        withContext(Dispatchers.IO) {
            val status = getSyncStatus()
            if (!status.configured) return@withContext null
            if (!syncMutex.tryLock()) return@withContext null
            try {
                val effectiveSince = maxOf(sinceVersion, lastSelfPushedVersion)
                val sinceArg = effectiveSince.takeIf { it > 0L }?.toULong()
                val pulledRaw = core.syncPullStateJson(sinceArg, DEFAULT_SYNC_API_BASE)
                val pulled = json.decodeFromString<SyncPullOutcome>(pulledRaw)
                if (!pulled.found || pulled.notModified || pulled.version <= effectiveSince) {
                    return@withContext null
                }
                val remoteState = pulled.state
                if (remoteState != null) {
                    val localJson = json.encodeToString(buildLocalSyncState())
                    val remoteJson = json.encodeToString(remoteState)
                    val mergedRaw = core.syncMergeStatesJson(
                        localJson,
                        remoteJson,
                        true,
                    )
                    val merged = json.decodeFromString<SyncStateV1>(mergedRaw)
                    var finalVer = pulled.version
                    var finalTs = pulled.updatedAt
                    if (store.syncDirty) {
                        runCatching {
                            val ackRaw = core.syncPushStateJson(json.encodeToString(merged), DEFAULT_SYNC_API_BASE)
                            val ack = json.decodeFromString<SyncPushAck>(ackRaw)
                            finalVer = ack.version
                            finalTs = ack.updatedAt
                            store.syncDirty = false
                        }
                    }
                    return@withContext applyMergedSyncState(merged, finalVer, finalTs)
                }
                val localJson = json.encodeToString(buildLocalSyncState())
                val raw = core.syncPullAndMergeJson(
                    localJson,
                    true,
                    false,
                    DEFAULT_SYNC_API_BASE,
                )
                val out = json.decodeFromString<SyncPullAndMergeOutcome>(raw)
                applyMergedSyncState(out.mergedState, out.version, out.updatedAt)
            } finally {
                syncMutex.unlock()
            }
        }

    private fun restoreSyncConfigAndLedger(
        previousSyncConfigRaw: String?,
        previousHealthLedgerRaw: String,
    ) {
        if (previousSyncConfigRaw != null) {
            store.setString(SYNC_CONFIG_STORAGE_KEY, previousSyncConfigRaw)
        } else {
            store.remove(SYNC_CONFIG_STORAGE_KEY)
        }
        if (previousHealthLedgerRaw.isNotBlank()) {
            runCatching { core.importSiteHealthLedgerJson(previousHealthLedgerRaw) }
            store.siteHealthLedgerJson = previousHealthLedgerRaw
        }
    }

    suspend fun claimPairingCode(rawCode: String): ClaimPairingOutcome = withContext(Dispatchers.IO) {
        val clean = rawCode.filter { it.isDigit() }
        require(clean.length == 6) { "请输入完整的 6 位数字接力码" }
        val callerCancelled = AtomicBoolean(false)
        val claimDeferred = repoScope.async(Dispatchers.IO) {
            syncMutex.withLock {
                if (callerCancelled.get()) throw CancellationException()
                val previousSyncConfigRaw = store.getString(SYNC_CONFIG_STORAGE_KEY)
                val previousHealthLedgerRaw = runCatching { core.getSiteHealthLedgerJson() }.getOrDefault("")

                core.syncClaimPairingCodeJson(clean, DEFAULT_SYNC_API_BASE)
                if (callerCancelled.get()) {
                    restoreSyncConfigAndLedger(previousSyncConfigRaw, previousHealthLedgerRaw)
                    throw CancellationException()
                }
                val claimedSyncConfigRaw = store.getString(SYNC_CONFIG_STORAGE_KEY)
                    ?: error("配对凭证解析失败")

                val pulled = try {
                    val pulledRaw = core.syncPullStateJson(null, DEFAULT_SYNC_API_BASE)
                    json.decodeFromString<SyncPullOutcome>(pulledRaw)
                } catch (t: Throwable) {
                    restoreSyncConfigAndLedger(previousSyncConfigRaw, previousHealthLedgerRaw)
                    throw t
                }

                if (callerCancelled.get()) {
                    restoreSyncConfigAndLedger(previousSyncConfigRaw, previousHealthLedgerRaw)
                    throw CancellationException()
                }

                val remoteState = pulled.state
                val branch = SyncSourceMatcher.classifyPairing(
                    localVodUrl = store.vodSubUrl,
                    localLiveUrl = store.liveSubUrl,
                    remoteSubs = remoteState?.subscriptions,
                )

                if (branch == PairingConflictBranch.CONFLICT_PROMPT_OVERWRITE && remoteState != null) {
                    // Keep credentials & remote snapshot strictly in memory; restore disk state untouched!
                    restoreSyncConfigAndLedger(previousSyncConfigRaw, previousHealthLedgerRaw)
                    return@withLock ClaimPairingOutcome.RequiresOverwriteConfirm(
                        PendingPairingOverwriteSession(
                            stagedSyncConfigRaw = claimedSyncConfigRaw,
                            remoteState = remoteState,
                            remoteVersion = pulled.version,
                            remoteUpdatedAt = pulled.updatedAt,
                        ),
                    )
                }

                val localJson = json.encodeToString(buildLocalSyncState())
                val merged = if (remoteState != null) {
                    val mergedRaw = core.syncMergeStatesJson(
                        localJson,
                        json.encodeToString(remoteState),
                        true,
                    )
                    json.decodeFromString<SyncStateV1>(mergedRaw)
                } else {
                    json.decodeFromString<SyncStateV1>(localJson)
                }

                val ackRaw = core.syncPushStateJson(json.encodeToString(merged), DEFAULT_SYNC_API_BASE)
                val ack = json.decodeFromString<SyncPushAck>(ackRaw)
                store.syncDirty = false
                val summary = applyMergedSyncState(merged, ack.version, ack.updatedAt)
                ClaimPairingOutcome.AutoSynced(summary)
            }
        }
        claimDeferred.awaitCancellable(onCancelled = { callerCancelled.set(true) })
    }

    suspend fun confirmOverwriteWithRemotePairing(
        pending: PendingPairingOverwriteSession,
    ): SyncApplySummary = withContext(Dispatchers.IO) {
        syncMutex.withLock {
            store.purgeLocalDataWithoutTombstones()
            runCatching { core.resetSiteHealth(null) }
            store.setString(SYNC_CONFIG_STORAGE_KEY, pending.stagedSyncConfigRaw)

            var finalVersion = pending.remoteVersion
            var finalUpdatedAt = pending.remoteUpdatedAt
            runCatching {
                val ackRaw = core.syncPushStateJson(
                    json.encodeToString(pending.remoteState),
                    DEFAULT_SYNC_API_BASE,
                )
                val ack = json.decodeFromString<SyncPushAck>(ackRaw)
                finalVersion = ack.version
                finalUpdatedAt = ack.updatedAt
            }
            store.syncDirty = false
            applyMergedSyncState(pending.remoteState, finalVersion, finalUpdatedAt)
        }
    }

    suspend fun syncPullAndMergeIfDue(force: Boolean = false): SyncApplySummary? =
        withContext(Dispatchers.IO) {
            val status = getSyncStatus()
            if (!status.configured) return@withContext null
            val now = System.currentTimeMillis()
            if (!force && (now - store.syncLastPullAtMs) < AndroidSecretStore.FOREGROUND_SYNC_PULL_INTERVAL_MS) {
                if (store.syncDirty) {
                    syncPushQuietly()
                }
                return@withContext null
            }
            syncMutex.withLock {
                val localJson = json.encodeToString(buildLocalSyncState())
                val pushBack = force || store.syncDirty
                val raw = core.syncPullAndMergeJson(
                    localJson,
                    true,
                    pushBack,
                    DEFAULT_SYNC_API_BASE,
                )
                val out = json.decodeFromString<SyncPullAndMergeOutcome>(raw)
                if (pushBack) store.syncDirty = false
                applyMergedSyncState(out.mergedState, out.version, out.updatedAt)
            }
        }

    suspend fun syncPushQuietly(): Boolean = withContext(Dispatchers.IO) {
        val status = getSyncStatus()
        if (!status.configured) return@withContext false
        syncMutex.withLock {
            runCatching {
                val localJson = json.encodeToString(buildLocalSyncState())
                val ackRaw = core.syncPushStateJson(localJson, DEFAULT_SYNC_API_BASE)
                val ack = json.decodeFromString<SyncPushAck>(ackRaw)
                store.syncDirty = false
                store.syncLastSyncedAtMs = if (ack.updatedAt > 0L) ack.updatedAt else System.currentTimeMillis()
                true
            }.onFailure {
                store.syncDirty = true
            }.getOrDefault(false)
        }
    }

    /**
     * Cross-source seamless relay playback resolver:
     * 1. If local subscription contains `item.siteKey` and that site is alive, loads its full `VodDetail`
     *    and matches the exact episode index + positionMs.
     * 2. If `item.siteKey` belongs to another device's source or is offline/circuit-broken, searches by
     *    normalized title across top healthy alive sites, probes candidate lines, matches the corresponding
     *    episode, and resumes at `item.positionMs` seamlessly.
     */
    suspend fun resolveRelayPlayback(item: WatchHistoryItem): RelayPlaybackTarget =
        withContext(Dispatchers.IO) {
            val healthySites = getHealthySites(includeDead = false)
            val hasHealthySameSite = item.siteKey.isNotBlank() &&
                item.vodId.isNotBlank() &&
                (healthySites.any { it.site.key == item.siteKey } || item.siteKey in CLOUD_PROVIDER_KEYS)

            if (hasHealthySameSite) {
                val sameDetail = runCatching { vodDetail(item.siteKey, item.vodId) }.getOrNull()
                if (sameDetail != null && sameDetail.playLines.isNotEmpty()) {
                    val lineIdx = sameDetail.playLines
                        .indexOfFirst { it.name == item.lineName }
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
                    )
                }
            }

            // Cross-source lookup by normalized media title across healthy alive sites
            val targetNorm = item.normKey.ifBlank { normalizeTitle(item.vodName) }
            if (item.vodName.isNotBlank() && healthySites.isNotEmpty()) {
                val hits = runCatching { vodSearch(item.vodName) }.getOrDefault(emptyList())
                val ranked = hits
                    .filter { !it.isMetaSearch && it.vodTag != "folder" }
                    .sortedWith(
                        compareByDescending<VodItem> { normalizeTitle(it.vodName) == targetNorm }
                            .thenByDescending { normalizeTitle(it.vodName).contains(targetNorm) },
                    )
                    .take(4)

                for (cand in ranked) {
                    val det = runCatching { vodDetail(cand.siteKey, cand.vodId) }.getOrNull() ?: continue
                    if (det.playLines.isEmpty()) continue
                    var bestLineIdx = 0
                    if (det.playLines.size > 1) {
                        val probes = runCatching { probeDetailPlayLines(det, item.episodeIndex) }.getOrDefault(emptyMap())
                        val fastest = probes.entries
                            .filter { it.value.alive && it.value.speedKbps > 0L }
                            .maxByOrNull { it.value.speedKbps }
                        if (fastest != null) bestLineIdx = fastest.key
                    }
                    val chosenLine = det.playLines[bestLineIdx]
                    val epIdx = MediaTitleNormalizer.findMatchingEpisodeIndex(
                        chosenLine.episodes,
                        item.episodeIndex,
                        item.episodeName,
                    )
                    return@withContext RelayPlaybackTarget(
                        detail = det,
                        lineIndex = bestLineIdx,
                        episodeIndex = epIdx,
                        startPositionMs = item.positionMs,
                        switchedSite = cand.siteKey != item.siteKey,
                    )
                }
            }

            // Final fallback: direct synthetic detail if local episodeUrl is cached
            if (item.episodeUrl.isNotBlank()) {
                val synthetic = VodDetail(
                    vodId = item.vodId,
                    vodName = item.vodName,
                    vodPic = item.vodPic,
                    siteKey = item.siteKey,
                    siteName = item.siteName,
                    playLines = listOf(
                        VodPlayLine(
                            name = item.lineName.ifBlank { "默认线路" },
                            siteKey = item.siteKey,
                            siteName = item.siteName,
                            episodes = listOf(VodEpisode(name = item.episodeName.ifBlank { "正片" }, url = item.episodeUrl)),
                        ),
                    ),
                )
                return@withContext RelayPlaybackTarget(
                    detail = synthetic,
                    lineIndex = 0,
                    episodeIndex = 0,
                    startPositionMs = item.positionMs,
                    switchedSite = false,
                )
            }

            throw IllegalStateException("未找到可用的接力播放源，请先同步或配置有效点播订阅源")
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

    companion object {
        const val DEFAULT_SYNC_API_BASE = "https://sync.auvtv.ccwu.cc"
        private const val SYNC_CONFIG_STORAGE_KEY = "auv_e2ee_sync_config_v1"
        private const val PAIR_CREATE_TIMEOUT_MS = 7_500L
        private const val PAIR_SNAPSHOT_PUSH_TIMEOUT_MS = 7_500L
        private const val URL_SAFE_B64_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
        private val CLOUD_PROVIDER_KEYS = setOf("quark", "uc", "baidu", "ali", "pan123", "bili")
        private val secureRandom = SecureRandom()

        internal fun encodeBase64UrlNoPad(bytes: ByteArray): String {
            if (bytes.isEmpty()) return ""
            val out = StringBuilder((bytes.size * 4 + 2) / 3)
            var i = 0
            while (i + 3 <= bytes.size) {
                val n = ((bytes[i].toInt() and 0xFF) shl 16) or
                    ((bytes[i + 1].toInt() and 0xFF) shl 8) or
                    (bytes[i + 2].toInt() and 0xFF)
                out.append(URL_SAFE_B64_ALPHABET[(n ushr 18) and 0x3F])
                out.append(URL_SAFE_B64_ALPHABET[(n ushr 12) and 0x3F])
                out.append(URL_SAFE_B64_ALPHABET[(n ushr 6) and 0x3F])
                out.append(URL_SAFE_B64_ALPHABET[n and 0x3F])
                i += 3
            }
            val rem = bytes.size - i
            if (rem == 1) {
                val n = (bytes[i].toInt() and 0xFF) shl 16
                out.append(URL_SAFE_B64_ALPHABET[(n ushr 18) and 0x3F])
                out.append(URL_SAFE_B64_ALPHABET[(n ushr 12) and 0x3F])
            } else if (rem == 2) {
                val n = ((bytes[i].toInt() and 0xFF) shl 16) or ((bytes[i + 1].toInt() and 0xFF) shl 8)
                out.append(URL_SAFE_B64_ALPHABET[(n ushr 18) and 0x3F])
                out.append(URL_SAFE_B64_ALPHABET[(n ushr 12) and 0x3F])
                out.append(URL_SAFE_B64_ALPHABET[(n ushr 6) and 0x3F])
            }
            return out.toString()
        }

        internal fun generateFreshSyncCredentials(): ClaimedSyncCredentials {
            val boxBytes = ByteArray(16)
            val keyBytes = ByteArray(32)
            secureRandom.nextBytes(boxBytes)
            secureRandom.nextBytes(keyBytes)
            val boxHex = buildString(32) {
                for (b in boxBytes) {
                    val v = b.toInt() and 0xFF
                    append("0123456789abcdef"[v ushr 4])
                    append("0123456789abcdef"[v and 0x0F])
                }
            }
            return ClaimedSyncCredentials(
                boxId = boxHex,
                masterKey = encodeBase64UrlNoPad(keyBytes),
            )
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
