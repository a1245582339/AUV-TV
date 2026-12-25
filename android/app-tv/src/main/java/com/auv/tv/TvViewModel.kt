package com.auv.tv

import android.app.Application
import android.os.Build
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.auv.core.AggregatePanDriveGroup
import com.auv.core.ApkUpdater
import com.auv.core.AuvRepository
import com.auv.core.AvailableApkUpdate
import com.auv.core.CloudCredentials
import com.auv.core.CloudFileItem
import com.auv.core.CloudQrSession
import com.auv.core.HomePayload
import com.auv.core.LanPushPayload
import com.auv.core.LiveChannel
import com.auv.core.LiveGroup
import com.auv.core.MultiRepoEntry
import com.auv.core.ResolvedStream
import com.auv.core.TvBoxLiveSource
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
import uniffi.auv_core_ffi.NativeLanPushInfo
import uniffi.auv_core_ffi.NativeProxyProfile

enum class TvTab(val label: String) {
    HOME("首页"),
    LIVE("直播"),
    SEARCH("搜索"),
    HISTORY("历史"),
    CLOUD("网盘"),
    SETTINGS("设置"),
}

sealed interface TvOverlay {
    data object None : TvOverlay
    data class Detail(val siteKey: String, val vodId: String, val titleHint: String) : TvOverlay
    data class AggregatePan(val siteKey: String, val siteName: String, val keyword: String) : TvOverlay
    data class Player(
        val detail: VodDetail,
        val lineIndex: Int,
        val episodeIndex: Int,
        val startPositionMs: Long = 0L,
    ) : TvOverlay
}

data class TvResolveState(
    val loading: Boolean = false,
    val stream: ResolvedStream? = null,
    val error: String? = null,
    val authProvider: String? = null,
)

class TvViewModel(app: Application) : AndroidViewModel(app) {
    // Low-memory TV proxy profile: 8x cloud parallel workers, 24 MiB LRU cap (OOM-safe on 1.5-2GB boxes!)
    val repo = AuvRepository(app.applicationContext, NativeProxyProfile.TV_LOW_MEM)

    private val _activeTab = MutableStateFlow(TvTab.HOME)
    val activeTab: StateFlow<TvTab> = _activeTab.asStateFlow()

    private val _overlay = MutableStateFlow<TvOverlay>(TvOverlay.None)
    val overlay: StateFlow<TvOverlay> = _overlay.asStateFlow()

    private val _subscription = MutableStateFlow(repo.getCachedSubscription())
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

    private val _focusedPreviewItem = MutableStateFlow<VodItem?>(null)
    val focusedPreviewItem: StateFlow<VodItem?> = _focusedPreviewItem.asStateFlow()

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

    private val _resolveState = MutableStateFlow(TvResolveState())
    val resolveState: StateFlow<TvResolveState> = _resolveState.asStateFlow()

    // Live TV (instant playback + D-Pad UP/DOWN channel zapping)
    private val _liveSources = MutableStateFlow<List<TvBoxLiveSource>>(emptyList())
    val liveSources: StateFlow<List<TvBoxLiveSource>> = _liveSources.asStateFlow()

    private val _liveGroups = MutableStateFlow<List<LiveGroup>>(emptyList())
    val liveGroups: StateFlow<List<LiveGroup>> = _liveGroups.asStateFlow()

    private val _liveGroupIdx = MutableStateFlow(0)
    val liveGroupIdx: StateFlow<Int> = _liveGroupIdx.asStateFlow()

    private val _liveChannelIdx = MutableStateFlow(0)
    val liveChannelIdx: StateFlow<Int> = _liveChannelIdx.asStateFlow()

    private val _liveLineIdx = MutableStateFlow(0)
    val liveLineIdx: StateFlow<Int> = _liveLineIdx.asStateFlow()

    private val _liveLoading = MutableStateFlow(false)
    val liveLoading: StateFlow<Boolean> = _liveLoading.asStateFlow()

    private val _liveError = MutableStateFlow<String?>(null)
    val liveError: StateFlow<String?> = _liveError.asStateFlow()

    // History, Cloud, LAN QR Push, Update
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

    private val _qrStatus = MutableStateFlow("")
    val qrStatus: StateFlow<String> = _qrStatus.asStateFlow()

    private val _lanPushInfo = MutableStateFlow<NativeLanPushInfo?>(null)
    val lanPushInfo: StateFlow<NativeLanPushInfo?> = _lanPushInfo.asStateFlow()

    private val _lanPushStatus = MutableStateFlow("")
    val lanPushStatus: StateFlow<String> = _lanPushStatus.asStateFlow()

    private val _bannerMessage = MutableStateFlow<String?>(null)
    val bannerMessage: StateFlow<String?> = _bannerMessage.asStateFlow()

    private val _cacheCount = MutableStateFlow(repo.store.getPageCacheEntryCount())
    val cacheCount: StateFlow<Int> = _cacheCount.asStateFlow()

    private val _availableUpdate = MutableStateFlow<AvailableApkUpdate?>(null)
    val availableUpdate: StateFlow<AvailableApkUpdate?> = _availableUpdate.asStateFlow()

    private var qrJob: Job? = null

    init {
        viewModelScope.launch {
            repo.ensureProxyStarted()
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
                delay(4000)
                checkAppUpdate(silent = true)
            }
        }
    }

    override fun onCleared() {
        repo.stopLanConfigPush()
        super.onCleared()
    }

    fun showBanner(msg: String) {
        _bannerMessage.value = msg
        viewModelScope.launch {
            delay(3200)
            if (_bannerMessage.value == msg) _bannerMessage.value = null
        }
    }

    fun selectTab(tab: TvTab) {
        _activeTab.value = tab
        if (tab == TvTab.LIVE && _liveGroups.value.isEmpty() && _liveSources.value.isNotEmpty()) {
            loadLiveSource(0)
        }
        if (tab == TvTab.HISTORY) {
            _history.value = repo.store.loadWatchHistory()
        }
    }

    fun dismissOverlay() {
        _overlay.value = TvOverlay.None
    }

    fun setFocusedPreview(item: VodItem?) {
        _focusedPreviewItem.value = item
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
            runCatching { repo.vodHome(siteKey, forceRefresh) }
                .onSuccess {
                    _homePayload.value = it
                    _cacheCount.value = repo.store.getPageCacheEntryCount()
                    if (_focusedPreviewItem.value == null) {
                        _focusedPreviewItem.value = it.recommend.firstOrNull()
                    }
                }
                .onFailure { showBanner(it.message ?: "片单加载失败") }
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
                .onFailure { showBanner(it.message ?: "分类加载失败") }
            _homeLoading.value = false
        }
    }

    fun applyVodSubscription(rawUrl: String) {
        viewModelScope.launch {
            _homeLoading.value = true
            runCatching { repo.loadSubscription(rawUrl) }
                .onSuccess { env ->
                    val sub = env.subscription
                    if (env.kind == "multi") {
                        _multiRepos.value = env.repos
                        showBanner("多仓订阅已加载，请用遥控器选择子仓库")
                    } else if (sub != null) {
                        _multiRepos.value = emptyList()
                        _subscription.value = sub
                        if (repo.store.liveSubUrl.isBlank() && sub.lives.isNotEmpty()) {
                            _liveSources.value = sub.lives
                        }
                        val first = sub.sites.firstOrNull {
                            it.capability != "config" && it.capability != "notice"
                        }
                        selectSite(first?.key ?: "__douban__")
                        showBanner("已同步点播源（${sub.sites.size} 个站点）")
                    }
                }
                .onFailure { showBanner(it.message ?: "点播源加载失败") }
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
                    loadLiveSource(0, forceRefresh = true)
                    showBanner("已同步直播源（${res.sources.size} 条路线）")
                }
                .onFailure {
                    _liveError.value = it.message ?: "直播源解析失败"
                    showBanner(it.message ?: "直播源解析失败")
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
            // Auto-fallthrough across remaining live sources if the selected one returns 403/timeout
            var lastErr: Throwable? = null
            val tryOrder = listOf(index) + sources.indices.filter { it != index }
            for (candidateIdx in tryOrder) {
                val src = sources[candidateIdx]
                val res = runCatching { repo.loadLiveGroups(src, forceRefresh) }
                val groups = res.getOrNull()
                if (groups != null && groups.isNotEmpty()) {
                    _liveGroups.value = groups
                    _liveGroupIdx.value = 0
                    _liveChannelIdx.value = 0
                    _liveLineIdx.value = 0
                    _cacheCount.value = repo.store.getPageCacheEntryCount()
                    _liveLoading.value = false
                    return@launch
                }
                lastErr = res.exceptionOrNull()
            }
            _liveError.value = lastErr?.let { friendlyError(it, "直播频道加载失败") } ?: "直播源暂无可用频道"
            _liveLoading.value = false
        }
    }

    fun currentLiveChannel(): LiveChannel? =
        _liveGroups.value.getOrNull(_liveGroupIdx.value)?.channels?.getOrNull(_liveChannelIdx.value)

    fun stepLiveChannel(delta: Int) {
        val channels = _liveGroups.value.getOrNull(_liveGroupIdx.value)?.channels.orEmpty()
        if (channels.isEmpty()) return
        val next = (_liveChannelIdx.value + delta + channels.size) % channels.size
        _liveChannelIdx.value = next
        _liveLineIdx.value = 0
    }

    fun stepLiveLine(delta: Int) {
        val lines = currentLiveChannel()?.lines.orEmpty()
        if (lines.size <= 1) return
        _liveLineIdx.value = (_liveLineIdx.value + delta + lines.size) % lines.size
    }

    fun selectLiveChannel(groupIdx: Int, channelIdx: Int) {
        _liveGroupIdx.value = groupIdx
        _liveChannelIdx.value = channelIdx
        _liveLineIdx.value = 0
    }

    fun searchVod(query: String) {
        _searchQuery.value = query
        if (query.isBlank()) return
        viewModelScope.launch {
            _searchLoading.value = true
            runCatching { repo.vodSearch(query.trim()) }
                .onSuccess { _searchResults.value = it }
                .onFailure { showBanner(it.message ?: "搜索失败") }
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
            _activeTab.value = TvTab.SEARCH
            searchVod(item.vodName)
            return
        }
        _overlay.value = TvOverlay.Detail(item.siteKey, item.vodId, item.vodName)
        viewModelScope.launch {
            _detailLoading.value = true
            _detailError.value = null
            _currentDetail.value = null
            runCatching { repo.vodDetail(item.siteKey, item.vodId) }
                .onSuccess { _currentDetail.value = it }
                .onFailure { _detailError.value = it.message ?: "详情加载失败" }
            _detailLoading.value = false
        }
    }

    fun openAggregatePan(siteKey: String, siteName: String, keyword: String) {
        _overlay.value = TvOverlay.AggregatePan(siteKey, siteName, keyword)
        viewModelScope.launch {
            _aggLoading.value = true
            runCatching { repo.aggregatePanDrives(keyword) }
                .onSuccess { _aggGroups.value = it }
                .onFailure { showBanner(it.message ?: "聚合盘搜索失败") }
            _aggLoading.value = false
        }
    }

    fun openAggregatePanShare(provider: String, shareUrl: String, title: String, siteKey: String, siteName: String) {
        _overlay.value = TvOverlay.Detail(siteKey, "ndshare::$provider:$shareUrl", title)
        viewModelScope.launch {
            _detailLoading.value = true
            _detailError.value = null
            _currentDetail.value = null
            runCatching { repo.aggregatePanShareDetail(provider, shareUrl, title, siteKey, siteName) }
                .onSuccess { _currentDetail.value = it }
                .onFailure { _detailError.value = it.message ?: "网盘分享解析失败" }
            _detailLoading.value = false
        }
    }

    fun openPlayer(detail: VodDetail, lineIndex: Int, episodeIndex: Int, startPositionMs: Long = 0L) {
        _overlay.value = TvOverlay.Player(detail, lineIndex, episodeIndex, startPositionMs)
        resolveEpisode(detail, lineIndex, episodeIndex)
    }

    fun openHistoryItem(item: WatchHistoryItem) {
        val det = VodDetail(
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
                    episodes = listOf(com.auv.core.VodEpisode(name = item.episodeName, url = item.episodeUrl)),
                ),
            ),
        )
        openPlayer(det, 0, 0, item.positionMs)
    }

    fun resolveEpisode(detail: VodDetail, lineIndex: Int, episodeIndex: Int) {
        val line = detail.playLines.getOrNull(lineIndex) ?: return
        val ep = line.episodes.getOrNull(episodeIndex) ?: return
        val preferRaw = !line.name.contains("普画") && !ep.url.contains(":hls:")
        viewModelScope.launch {
            _resolveState.value = TvResolveState(loading = true)
            try {
                val stream = repo.resolvePlayableStream(ep.url, detail.siteKey, preferRaw)
                _resolveState.value = TvResolveState(loading = false, stream = stream)
            } catch (e: NativeCoreException.AuthRequired) {
                _resolveState.value = TvResolveState(loading = false, error = e.reason, authProvider = e.provider)
            } catch (e: NativeCoreException.ShareDead) {
                _resolveState.value = TvResolveState(loading = false, error = e.reason)
            } catch (e: NativeCoreException.Failure) {
                _resolveState.value = TvResolveState(loading = false, error = e.reason)
            } catch (t: Throwable) {
                _resolveState.value = TvResolveState(loading = false, error = t.message ?: "播放流解析失败")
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

    // --- TV LAN Phone QR Config Push ---

    fun startLanConfigPush() {
        viewModelScope.launch {
            _lanPushStatus.value = "正在启动局域网扫码推送服务..."
            runCatching {
                repo.startLanConfigPush(Build.MODEL.ifBlank { "地道影视 TV" }) { payload ->
                    handleLanPushPayload(payload)
                }
            }.onSuccess { info ->
                _lanPushInfo.value = info
                _lanPushStatus.value = "手机与电视连同一 Wi-Fi，扫码即可一键推送点播源、直播源和网盘 Cookie"
            }.onFailure {
                _lanPushStatus.value = it.message ?: "启动扫码配置服务失败"
            }
        }
    }

    fun stopLanConfigPush() {
        repo.stopLanConfigPush()
        _lanPushInfo.value = null
        _lanPushStatus.value = ""
    }

    private fun handleLanPushPayload(payload: LanPushPayload) {
        viewModelScope.launch {
            repo.applyLanPushCredentials(payload)
            _credentials.value = repo.getCredentials()
            val updated = mutableListOf<String>()
            if (!payload.vodSubUrl.isNullOrBlank()) {
                updated.add("点播源")
                applyVodSubscription(payload.vodSubUrl!!)
            }
            if (!payload.liveSubUrl.isNullOrBlank()) {
                updated.add("直播源")
                applyLiveSubscription(payload.liveSubUrl!!)
            }
            if (listOf(payload.quarkCookie, payload.ucCookie, payload.baiduCookie, payload.aliRefreshToken, payload.pan123Token)
                    .any { !it.isNullOrBlank() }
            ) {
                updated.add("网盘凭证")
            }
            val summary = if (updated.isEmpty()) "配置已更新" else "已收到手机推送：${updated.joinToString(" + ")}"
            _lanPushStatus.value = summary
            showBanner(summary)
        }
    }

    // --- Cloud QR Login & Directory ---

    fun startCloudQr(provider: String) {
        qrJob?.cancel()
        viewModelScope.launch {
            _qrStatus.value = "正在生成登录二维码..."
            runCatching { repo.cloudQrStart(provider) }
                .onSuccess { session ->
                    _qrSession.value = session
                    _qrStatus.value = session.hint
                    qrJob = viewModelScope.launch {
                        repeat(90) {
                            delay(2000)
                            val poll = runCatching { repo.cloudQrPoll(session) }.getOrNull() ?: return@repeat
                            _qrStatus.value = poll.message
                            if (poll.status == "confirmed") {
                                _credentials.value = repo.getCredentials()
                                _qrSession.value = null
                                showBanner(poll.message)
                                return@launch
                            } else if (poll.status == "expired" || poll.status == "error") {
                                return@launch
                            }
                        }
                    }
                }
                .onFailure { _qrStatus.value = it.message ?: "二维码获取失败" }
        }
    }

    fun cancelCloudQr() {
        qrJob?.cancel()
        _qrSession.value = null
    }

    fun loadCloudDir(provider: String, dirId: String = "0") {
        viewModelScope.launch {
            _cloudLoading.value = true
            runCatching { repo.cloudListDir(provider, dirId) }
                .onSuccess { _cloudFiles.value = it }
                .onFailure { showBanner(it.message ?: "目录加载失败") }
            _cloudLoading.value = false
        }
    }

    fun clearPageCache() {
        repo.store.clearPageCache()
        _cacheCount.value = repo.store.getPageCacheEntryCount()
        showBanner("已清空本地页面缓存")
    }

    fun clearWatchHistory() {
        repo.store.clearWatchHistory()
        _history.value = emptyList()
        showBanner("已清空观看历史")
    }

    fun checkAppUpdate(silent: Boolean = false) {
        viewModelScope.launch {
            val variant = if (Build.SUPPORTED_64_BIT_ABIS.isNotEmpty()) "tv-arm64" else "tv-armv7"
            val found = ApkUpdater.checkForUpdate(BuildConfig.VERSION_NAME, variant)
            if (found != null) {
                _availableUpdate.value = found
            } else if (!silent) {
                showBanner("当前已是最新版本 v${BuildConfig.VERSION_NAME}")
            }
        }
    }

    fun dismissUpdate() {
        _availableUpdate.value = null
    }
}
