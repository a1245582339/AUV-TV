package com.auv.mobile

import android.app.Application
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.auv.core.AggregatePanDriveGroup
import com.auv.core.ApkUpdater
import com.auv.core.AuvRepository
import com.auv.core.AvailableApkUpdate
import com.auv.core.CloudCredentials
import com.auv.core.CloudFileItem
import com.auv.core.CloudQrPollResult
import com.auv.core.CloudQrSession
import com.auv.core.HomePayload
import com.auv.core.LiveChannel
import com.auv.core.LiveGroup
import com.auv.core.MultiRepoEntry
import com.auv.core.ResolvedStream
import com.auv.core.TvBoxLiveSource
import com.auv.core.TvBoxSite
import com.auv.core.TvBoxSubscription
import com.auv.core.VodDetail
import com.auv.core.VodItem
import com.auv.core.WatchHistoryItem
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import uniffi.auv_core_ffi.NativeCoreException
import uniffi.auv_core_ffi.NativeProxyProfile

enum class MobileTab(val label: String) {
    HOME("首页"),
    LIVE("直播"),
    SEARCH("搜索"),
    HISTORY("历史"),
    CLOUD("网盘"),
    SETTINGS("设置"),
}

sealed interface MobileOverlayRoute {
    data object None : MobileOverlayRoute
    data class Detail(val siteKey: String, val vodId: String, val titleHint: String) : MobileOverlayRoute
    data class AggregatePan(val siteKey: String, val siteName: String, val keyword: String) : MobileOverlayRoute
    data class Player(
        val detail: VodDetail,
        val lineIndex: Int,
        val episodeIndex: Int,
        val startPositionMs: Long = 0L,
    ) : MobileOverlayRoute
}

data class PlayerResolveState(
    val loading: Boolean = false,
    val stream: ResolvedStream? = null,
    val error: String? = null,
    val authProvider: String? = null,
)

class MobileViewModel(app: Application) : AndroidViewModel(app) {
    val repo = AuvRepository(app.applicationContext, NativeProxyProfile.MOBILE)

    private val _activeTab = MutableStateFlow(MobileTab.HOME)
    val activeTab: StateFlow<MobileTab> = _activeTab.asStateFlow()

    private val _overlayRoute = MutableStateFlow<MobileOverlayRoute>(MobileOverlayRoute.None)
    val overlayRoute: StateFlow<MobileOverlayRoute> = _overlayRoute.asStateFlow()

    private val _subscription = MutableStateFlow<TvBoxSubscription?>(repo.getCachedSubscription())
    val subscription: StateFlow<TvBoxSubscription?> = _subscription.asStateFlow()

    private val _multiRepos = MutableStateFlow<List<MultiRepoEntry>>(emptyList())
    val multiRepos: StateFlow<List<MultiRepoEntry>> = _multiRepos.asStateFlow()

    private val _activeSiteKey = MutableStateFlow(repo.store.activeSiteKey.ifBlank { "__douban__" })
    val activeSiteKey: StateFlow<String> = _activeSiteKey.asStateFlow()

    private val _homePayload = MutableStateFlow(repo.peekCachedHome(_activeSiteKey.value) ?: HomePayload())
    val homePayload: StateFlow<HomePayload> = _homePayload.asStateFlow()

    private val _activeCategoryId = MutableStateFlow<String?>(null)
    val activeCategoryId: StateFlow<String?> = _activeCategoryId.asStateFlow()

    private val _categoryItems = MutableStateFlow<List<VodItem>>(emptyList())
    val categoryItems: StateFlow<List<VodItem>> = _categoryItems.asStateFlow()

    private val _homeLoading = MutableStateFlow(false)
    val homeLoading: StateFlow<Boolean> = _homeLoading.asStateFlow()

    private val _homeError = MutableStateFlow<String?>(null)
    val homeError: StateFlow<String?> = _homeError.asStateFlow()

    // Search & Aggregate Pan
    private val _searchQuery = MutableStateFlow("")
    val searchQuery: StateFlow<String> = _searchQuery.asStateFlow()

    private val _searchResults = MutableStateFlow<List<VodItem>>(emptyList())
    val searchResults: StateFlow<List<VodItem>> = _searchResults.asStateFlow()

    private val _searchLoading = MutableStateFlow(false)
    val searchLoading: StateFlow<Boolean> = _searchLoading.asStateFlow()

    private val _aggGroups = MutableStateFlow<List<AggregatePanDriveGroup>>(emptyList())
    val aggGroups: StateFlow<List<AggregatePanDriveGroup>> = _aggGroups.asStateFlow()

    private val _aggLoading = MutableStateFlow(false)
    val aggLoading: StateFlow<Boolean> = _aggLoading.asStateFlow()

    // Detail & Player
    private val _detailLoading = MutableStateFlow(false)
    val detailLoading: StateFlow<Boolean> = _detailLoading.asStateFlow()

    private val _currentDetail = MutableStateFlow<VodDetail?>(null)
    val currentDetail: StateFlow<VodDetail?> = _currentDetail.asStateFlow()

    private val _detailError = MutableStateFlow<String?>(null)
    val detailError: StateFlow<String?> = _detailError.asStateFlow()

    private val _playerResolve = MutableStateFlow(PlayerResolveState())
    val playerResolve: StateFlow<PlayerResolveState> = _playerResolve.asStateFlow()

    // Live TV
    private val _liveSources = MutableStateFlow<List<TvBoxLiveSource>>(emptyList())
    val liveSources: StateFlow<List<TvBoxLiveSource>> = _liveSources.asStateFlow()

    private val _activeLiveSourceIdx = MutableStateFlow(0)
    val activeLiveSourceIdx: StateFlow<Int> = _activeLiveSourceIdx.asStateFlow()

    private val _liveGroups = MutableStateFlow<List<LiveGroup>>(emptyList())
    val liveGroups: StateFlow<List<LiveGroup>> = _liveGroups.asStateFlow()

    private val _liveLoading = MutableStateFlow(false)
    val liveLoading: StateFlow<Boolean> = _liveLoading.asStateFlow()

    private val _liveError = MutableStateFlow<String?>(null)
    val liveError: StateFlow<String?> = _liveError.asStateFlow()

    private val _activeLiveChannel = MutableStateFlow<LiveChannel?>(null)
    val activeLiveChannel: StateFlow<LiveChannel?> = _activeLiveChannel.asStateFlow()

    private val _activeLiveLineIdx = MutableStateFlow(0)
    val activeLiveLineIdx: StateFlow<Int> = _activeLiveLineIdx.asStateFlow()

    // History & Cloud & Settings
    private val _history = MutableStateFlow(repo.store.loadWatchHistory())
    val history: StateFlow<List<WatchHistoryItem>> = _history.asStateFlow()

    private val _credentials = MutableStateFlow(repo.getCredentials())
    val credentials: StateFlow<CloudCredentials> = _credentials.asStateFlow()

    private val _cloudFiles = MutableStateFlow<List<CloudFileItem>>(emptyList())
    val cloudFiles: StateFlow<List<CloudFileItem>> = _cloudFiles.asStateFlow()

    private val _cloudLoading = MutableStateFlow(false)
    val cloudLoading: StateFlow<Boolean> = _cloudLoading.asStateFlow()

    private val _qrSession = MutableStateFlow<CloudQrSession?>(null)
    val qrSession: StateFlow<CloudQrSession?> = _qrSession.asStateFlow()

    private val _qrStatusText = MutableStateFlow("")
    val qrStatusText: StateFlow<String> = _qrStatusText.asStateFlow()

    private val _toastMessage = MutableStateFlow<String?>(null)
    val toastMessage: StateFlow<String?> = _toastMessage.asStateFlow()

    private val _availableUpdate = MutableStateFlow<AvailableApkUpdate?>(null)
    val availableUpdate: StateFlow<AvailableApkUpdate?> = _availableUpdate.asStateFlow()

    private val _cacheCount = MutableStateFlow(repo.store.getPageCacheEntryCount())
    val cacheCount: StateFlow<Int> = _cacheCount.asStateFlow()

    private var qrPollJob: Job? = null

    init {
        viewModelScope.launch {
            repo.ensureProxyStarted()
            // Sync initial live sources from cached sub or standalone live URL
            val cachedSub = _subscription.value
            if (cachedSub != null && cachedSub.lives.isNotEmpty() && repo.store.liveSubUrl.isBlank()) {
                _liveSources.value = cachedSub.lives
            }
            loadHome(_activeSiteKey.value, forceRefresh = false)
            if (repo.store.liveSubUrl.isNotBlank()) {
                runCatching { repo.resolveCustomLive(repo.store.liveSubUrl) }
                    .onSuccess { _liveSources.value = it.sources }
            }
            if (repo.store.autoCheckUpdates) {
                delay(3000)
                checkAppUpdate(silent = true)
            }
        }
    }

    fun showToast(msg: String) {
        _toastMessage.value = msg
    }

    fun clearToast() {
        _toastMessage.value = null
    }

    fun selectTab(tab: MobileTab) {
        _activeTab.value = tab
        if (tab == MobileTab.LIVE && _liveGroups.value.isEmpty() && _liveSources.value.isNotEmpty()) {
            loadLiveSource(0)
        }
        if (tab == MobileTab.HISTORY) {
            _history.value = repo.store.loadWatchHistory()
        }
    }

    fun dismissOverlay() {
        _overlayRoute.value = MobileOverlayRoute.None
    }

    fun selectSite(siteKey: String) {
        _activeSiteKey.value = siteKey
        repo.store.activeSiteKey = siteKey
        _activeCategoryId.value = null
        _categoryItems.value = emptyList()
        loadHome(siteKey, forceRefresh = false)
    }

    fun loadHome(siteKey: String = _activeSiteKey.value, forceRefresh: Boolean = false) {
        viewModelScope.launch {
            if (!forceRefresh) {
                repo.peekCachedHome(siteKey)?.let { _homePayload.value = it }
            }
            _homeLoading.value = true
            _homeError.value = null
            runCatching { repo.vodHome(siteKey, forceRefresh) }
                .onSuccess {
                    _homePayload.value = it
                    _cacheCount.value = repo.store.getPageCacheEntryCount()
                }
                .onFailure {
                    _homeError.value = it.message ?: "加载片单失败"
                }
            _homeLoading.value = false
        }
    }

    fun selectCategory(typeId: String?) {
        _activeCategoryId.value = typeId
        if (typeId == null) {
            _categoryItems.value = emptyList()
            return
        }
        viewModelScope.launch {
            _homeLoading.value = true
            runCatching { repo.vodCategory(_activeSiteKey.value, typeId, 1) }
                .onSuccess { _categoryItems.value = it.list }
                .onFailure { showToast(it.message ?: "分类加载失败") }
            _homeLoading.value = false
        }
    }

    fun applyVodSubscription(rawUrl: String) {
        viewModelScope.launch {
            _homeLoading.value = true
            _homeError.value = null
            runCatching { repo.loadSubscription(rawUrl) }
                .onSuccess { env ->
                    val sub = env.subscription
                    if (env.kind == "multi") {
                        _multiRepos.value = env.repos
                        showToast("检测到多仓订阅，请选择一个子仓库")
                    } else if (sub != null) {
                        _multiRepos.value = emptyList()
                        _subscription.value = sub
                        if (repo.store.liveSubUrl.isBlank() && sub.lives.isNotEmpty()) {
                            _liveSources.value = sub.lives
                        }
                        val first = sub.sites.firstOrNull {
                            it.capability != "config" && it.capability != "notice"
                        }
                        val nextKey = first?.key ?: "__douban__"
                        selectSite(nextKey)
                        showToast("已加载点播源（${sub.sites.size} 个站点）")
                    }
                }
                .onFailure {
                    _homeError.value = it.message ?: "点播源加载失败"
                    showToast(it.message ?: "点播源加载失败")
                }
            _homeLoading.value = false
        }
    }

    fun clearMultiRepos() {
        _multiRepos.value = emptyList()
    }

    fun applyLiveSubscription(rawUrl: String) {
        viewModelScope.launch {
            _liveLoading.value = true
            _liveError.value = null
            runCatching { repo.resolveCustomLive(rawUrl) }
                .onSuccess { res ->
                    _liveSources.value = res.sources
                    _activeLiveSourceIdx.value = 0
                    loadLiveSource(0, forceRefresh = true)
                    showToast("已加载直播源（${res.sources.size} 条路线）")
                }
                .onFailure {
                    _liveError.value = it.message ?: "直播源解析失败"
                    showToast(it.message ?: "直播源解析失败")
                }
            _liveLoading.value = false
        }
    }

    private fun friendlyError(t: Throwable, fallback: String): String = when (t) {
        is NativeCoreException.AuthRequired -> t.reason
        is NativeCoreException.ShareDead -> t.reason
        is NativeCoreException.Failure -> t.reason
        else -> t.message?.removePrefix("reason=")?.ifBlank { fallback } ?: fallback
    }

    fun loadLiveSource(index: Int, forceRefresh: Boolean = false) {
        val sources = _liveSources.value
        if (sources.isEmpty() || index !in sources.indices) return
        viewModelScope.launch {
            _liveLoading.value = true
            _liveError.value = null
            var lastErr: Throwable? = null
            val tryOrder = listOf(index) + sources.indices.filter { it != index }
            for (candidateIdx in tryOrder) {
                val src = sources[candidateIdx]
                val res = runCatching { repo.loadLiveGroups(src, forceRefresh) }
                val groups = res.getOrNull()
                if (groups != null && groups.isNotEmpty()) {
                    _activeLiveSourceIdx.value = candidateIdx
                    _liveGroups.value = groups
                    val firstCh = groups.firstOrNull()?.channels?.firstOrNull()
                    if (firstCh != null) {
                        _activeLiveChannel.value = firstCh
                        _activeLiveLineIdx.value = 0
                    }
                    _cacheCount.value = repo.store.getPageCacheEntryCount()
                    _liveLoading.value = false
                    return@launch
                }
                lastErr = res.exceptionOrNull()
            }
            _liveError.value = lastErr?.let { friendlyError(it, "直播列表加载失败") } ?: "直播源暂无可用频道"
            _liveLoading.value = false
        }
    }

    fun selectLiveChannel(ch: LiveChannel, lineIdx: Int = 0) {
        _activeLiveChannel.value = ch
        _activeLiveLineIdx.value = lineIdx.coerceIn(0, (ch.lines.size - 1).coerceAtLeast(0))
    }

    fun searchVod(query: String) {
        _searchQuery.value = query
        if (query.isBlank()) return
        viewModelScope.launch {
            _searchLoading.value = true
            runCatching { repo.vodSearch(query.trim()) }
                .onSuccess { _searchResults.value = it }
                .onFailure { showToast(it.message ?: "搜索失败") }
            _searchLoading.value = false
        }
    }

    fun openVodItem(item: VodItem) {
        if (item.vodTag == "folder" || item.vodId.startsWith("ndagg::")) {
            val kw = item.vodName.ifBlank { item.vodId.removePrefix("ndagg::") }
            openAggregatePan(item.siteKey, item.siteName, kw)
            return
        }
        if (item.isMetaSearch || item.vodId.startsWith("msearch::")) {
            _activeTab.value = MobileTab.SEARCH
            searchVod(item.vodName)
            return
        }
        _overlayRoute.value = MobileOverlayRoute.Detail(item.siteKey, item.vodId, item.vodName)
        loadDetail(item.siteKey, item.vodId)
    }

    fun openAggregatePan(siteKey: String, siteName: String, keyword: String) {
        _overlayRoute.value = MobileOverlayRoute.AggregatePan(siteKey, siteName, keyword)
        viewModelScope.launch {
            _aggLoading.value = true
            runCatching { repo.aggregatePanDrives(keyword) }
                .onSuccess { _aggGroups.value = it }
                .onFailure { showToast(it.message ?: "聚合盘搜索失败") }
            _aggLoading.value = false
        }
    }

    fun openAggregatePanShare(provider: String, shareUrl: String, title: String, siteKey: String, siteName: String) {
        _overlayRoute.value = MobileOverlayRoute.Detail(siteKey, "ndshare::$provider:$shareUrl", title)
        viewModelScope.launch {
            _detailLoading.value = true
            _detailError.value = null
            _currentDetail.value = null
            runCatching { repo.aggregatePanShareDetail(provider, shareUrl, title, siteKey, siteName) }
                .onSuccess { _currentDetail.value = it }
                .onFailure { _detailError.value = it.message ?: "分享解析失败" }
            _detailLoading.value = false
        }
    }

    fun loadDetail(siteKey: String, vodId: String, forceRefresh: Boolean = false) {
        viewModelScope.launch {
            _detailLoading.value = true
            _detailError.value = null
            _currentDetail.value = null
            runCatching { repo.vodDetail(siteKey, vodId, forceRefresh) }
                .onSuccess {
                    _currentDetail.value = it
                    _cacheCount.value = repo.store.getPageCacheEntryCount()
                }
                .onFailure { _detailError.value = it.message ?: "详情加载失败" }
            _detailLoading.value = false
        }
    }

    fun openPlayer(detail: VodDetail, lineIndex: Int, episodeIndex: Int, startPositionMs: Long = 0L) {
        _overlayRoute.value = MobileOverlayRoute.Player(detail, lineIndex, episodeIndex, startPositionMs)
        resolveCurrentEpisode(detail, lineIndex, episodeIndex)
    }

    fun openHistoryItem(item: WatchHistoryItem) {
        val syntheticDetail = VodDetail(
            vodId = item.vodId,
            vodName = item.vodName,
            vodPic = item.vodPic,
            siteKey = item.siteKey,
            siteName = item.siteName,
            playLines = listOf(
                com.auv.core.VodPlayLine(
                    name = item.lineName,
                    siteKey = item.siteKey,
                    siteName = item.siteName,
                    episodes = listOf(
                        com.auv.core.VodEpisode(name = item.episodeName, url = item.episodeUrl),
                    ),
                ),
            ),
        )
        openPlayer(syntheticDetail, 0, 0, item.positionMs)
    }

    fun resolveCurrentEpisode(detail: VodDetail, lineIndex: Int, episodeIndex: Int) {
        val line = detail.playLines.getOrNull(lineIndex) ?: return
        val ep = line.episodes.getOrNull(episodeIndex) ?: return
        val preferRaw = !line.name.contains("普画") && !ep.url.contains(":hls:")
        viewModelScope.launch {
            _playerResolve.value = PlayerResolveState(loading = true)
            try {
                val stream = repo.resolvePlayableStream(ep.url, detail.siteKey, preferRaw)
                _playerResolve.value = PlayerResolveState(loading = false, stream = stream)
            } catch (e: NativeCoreException.AuthRequired) {
                _playerResolve.value = PlayerResolveState(
                    loading = false,
                    error = e.reason,
                    authProvider = e.provider,
                )
            } catch (e: NativeCoreException.ShareDead) {
                _playerResolve.value = PlayerResolveState(
                    loading = false,
                    error = e.reason,
                )
            } catch (e: NativeCoreException.Failure) {
                _playerResolve.value = PlayerResolveState(
                    loading = false,
                    error = e.reason,
                )
            } catch (t: Throwable) {
                _playerResolve.value = PlayerResolveState(
                    loading = false,
                    error = t.message ?: "解析播放流失败",
                )
            }
        }
    }

    fun recordPlaybackProgress(
        detail: VodDetail,
        lineIndex: Int,
        episodeIndex: Int,
        positionMs: Long,
        durationMs: Long,
    ) {
        val line = detail.playLines.getOrNull(lineIndex) ?: return
        val ep = line.episodes.getOrNull(episodeIndex) ?: return
        repo.store.upsertWatchHistory(
            WatchHistoryItem(
                id = "${detail.siteKey}::${detail.vodId}",
                vodId = detail.vodId,
                vodName = detail.vodName,
                vodPic = detail.vodPic,
                siteKey = detail.siteKey,
                siteName = detail.siteName,
                lineIndex = lineIndex,
                lineName = line.name,
                episodeIndex = episodeIndex,
                episodeName = ep.name,
                episodeUrl = ep.url,
                positionMs = positionMs,
                durationMs = durationMs,
                updatedAtMs = System.currentTimeMillis(),
            ),
        )
        _history.value = repo.store.loadWatchHistory()
    }

    // --- Cloud auth & files ---

    fun startCloudQr(provider: String) {
        qrPollJob?.cancel()
        viewModelScope.launch {
            _qrStatusText.value = "正在生成二维码..."
            runCatching { repo.cloudQrStart(provider) }
                .onSuccess { session ->
                    _qrSession.value = session
                    _qrStatusText.value = session.hint
                    startQrPolling(session)
                }
                .onFailure {
                    _qrStatusText.value = it.message ?: "获取二维码失败"
                }
        }
    }

    private fun startQrPolling(session: CloudQrSession) {
        qrPollJob = viewModelScope.launch {
            repeat(90) {
                delay(2000)
                val res: CloudQrPollResult = runCatching { repo.cloudQrPoll(session) }.getOrNull() ?: return@repeat
                _qrStatusText.value = res.message
                when (res.status) {
                    "confirmed" -> {
                        _credentials.value = repo.getCredentials()
                        _qrSession.value = null
                        showToast(res.message)
                        return@launch
                    }
                    "expired", "error" -> return@launch
                }
            }
        }
    }

    fun cancelCloudQr() {
        qrPollJob?.cancel()
        _qrSession.value = null
        _qrStatusText.value = ""
    }

    fun saveCloudCredentials(creds: CloudCredentials) {
        repo.saveCredentials(creds)
        _credentials.value = repo.getCredentials()
        showToast("网盘凭证已保存")
    }

    fun loadCloudDir(provider: String, dirId: String = "0") {
        viewModelScope.launch {
            _cloudLoading.value = true
            runCatching { repo.cloudListDir(provider, dirId) }
                .onSuccess { _cloudFiles.value = it }
                .onFailure { showToast(it.message ?: "加载网盘目录失败") }
            _cloudLoading.value = false
        }
    }

    // --- Cache, history & updates ---

    fun clearPageCache() {
        repo.store.clearPageCache()
        _cacheCount.value = repo.store.getPageCacheEntryCount()
        showToast("已清空页面缓存")
    }

    fun clearWatchHistory() {
        repo.store.clearWatchHistory()
        _history.value = emptyList()
        showToast("已清空观看历史")
    }

    fun setAutoCheckUpdates(enabled: Boolean) {
        repo.store.autoCheckUpdates = enabled
    }

    fun checkAppUpdate(silent: Boolean = false) {
        viewModelScope.launch {
            val found = ApkUpdater.checkForUpdate(BuildConfig.VERSION_NAME, "mobile-arm64")
            if (found != null) {
                if (!silent || repo.store.skippedUpdateVersion != found.version) {
                    _availableUpdate.value = found
                }
            } else if (!silent) {
                showToast("当前已是最新版本 v${BuildConfig.VERSION_NAME}")
            }
        }
    }

    fun dismissUpdate() {
        _availableUpdate.value = null
    }
}
