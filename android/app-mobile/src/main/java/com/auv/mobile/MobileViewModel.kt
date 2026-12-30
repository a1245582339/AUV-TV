package com.auv.mobile

import android.app.Application
import androidx.compose.foundation.ScrollState
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.auv.core.TvBoxSite
import com.auv.core.AggregatePanDriveGroup
import com.auv.core.ApkUpdater
import com.auv.core.AuvAnalytics
import com.auv.core.AuvRepository
import com.auv.core.DanmakuRepository
import com.auv.core.NetdiskSyncErrorFormatter
import com.auv.core.AvailableApkUpdate
import com.auv.core.CategoryCatalog
import com.auv.core.ClaimPairingOutcome
import com.auv.core.CloudCredentials
import com.auv.core.CloudFileItem
import com.auv.core.CloudQrPollResult
import com.auv.core.CloudQrSession
import com.auv.core.FollowedSeriesItem
import com.auv.core.HomePayload
import com.auv.core.HotSearchProvider
import com.auv.core.LiveChannel
import com.auv.core.LiveGroup
import com.auv.core.LiveSourceLoadPolicy
import com.auv.core.LoggedInSyncDrive
import com.auv.core.MediaTitleNormalizer
import com.auv.core.MultiRepoEntry
import com.auv.core.NetdiskProviderResolver
import com.auv.core.NetdiskSyncStatus
import com.auv.core.OfflineCacheController
import com.auv.core.OfflineCacheEnqueueRequest
import com.auv.core.OfflineCacheEntry
import com.auv.core.OfflineCacheFormatting
import com.auv.core.OfflineCacheStatus
import com.auv.core.PairingCodeSession
import com.auv.core.PendingPairingOverwriteSession
import com.auv.core.VodPlayLine
import com.auv.core.ResolvedStream
import com.auv.core.VodEpisode
import com.auv.core.SearchHistoryStore
import com.auv.core.SearchSiteCandidatePlanner
import com.auv.core.SearchSuggestProvider
import com.auv.core.SearchSuggestion
import com.auv.core.SiteWithHealth
import com.auv.core.StreamProbeResult
import com.auv.core.SyncApplySummary
import com.auv.core.SyncClockAnchor
import com.auv.core.SyncDriveProvider
import com.auv.core.SyncSourceMatcher
import com.auv.core.TvBoxLiveSource
import com.auv.core.TvBoxSubscription
import com.auv.core.UpdateCheckResult
import com.auv.core.VodCategory
import com.auv.core.VodDetail
import com.auv.core.VodItem
import com.auv.core.WatchHistoryItem
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch
import uniffi.auv_core_ffi.NativeCoreException
import uniffi.auv_core_ffi.NativeProxyProfile

enum class MobileTab(val label: String) {
    HOME("首页"),
    CATEGORY("分类"),
    LIVE("直播"),
    SEARCH("搜索"),
    HISTORY("历史"),
    SETTINGS("设置"),
}

sealed interface MobileOverlayRoute {
    data object None : MobileOverlayRoute
    data object OfflineCache : MobileOverlayRoute
    data class WebView(val title: String, val url: String, val externalUrl: String = url) : MobileOverlayRoute
    data class Detail(val siteKey: String, val vodId: String, val titleHint: String) : MobileOverlayRoute
    data class AggregatePan(val siteKey: String, val siteName: String, val keyword: String) : MobileOverlayRoute
    data class Player(
        val detail: VodDetail,
        val lineIndex: Int,
        val episodeIndex: Int,
        val startPositionMs: Long = 0L,
        val pendingEpisodeName: String = "",
        val hydrationSeq: Int = 0,
        val pendingHistoryItem: WatchHistoryItem? = null,
        val offlineEntryId: String? = null,
    ) : MobileOverlayRoute
}

data class PlayerResolveState(
    val loading: Boolean = false,
    val stream: ResolvedStream? = null,
    val error: String? = null,
    val authProvider: String? = null,
    val resolveSeq: Long = 0L,
    val stageHint: String? = null,
)

data class PendingMobileSourceChange(
    val newVodUrl: String? = null,
    val newLiveUrl: String? = null,
)

class MobileViewModel(app: Application) : AndroidViewModel(app) {
    val repo = AuvRepository.getOrCreate(app.applicationContext, NativeProxyProfile.MOBILE)

    private val _activeTab = MutableStateFlow(MobileTab.HOME)
    val activeTab: StateFlow<MobileTab> = _activeTab.asStateFlow()

    private val _overlayRoute = MutableStateFlow<MobileOverlayRoute>(MobileOverlayRoute.None)
    val overlayRoute: StateFlow<MobileOverlayRoute> = _overlayRoute.asStateFlow()

    private val overlayStack = ArrayDeque<MobileOverlayRoute>()
    private val tabBackStack = ArrayDeque<MobileTab>()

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

    private val _danmakuEnabled = MutableStateFlow(repo.store.danmakuEnabled)
    val danmakuEnabled: StateFlow<Boolean> = _danmakuEnabled.asStateFlow()

    fun toggleDanmakuEnabled() {
        val next = !_danmakuEnabled.value
        repo.store.danmakuEnabled = next
        _danmakuEnabled.value = next
    }

    private val _hdrEnabled = MutableStateFlow(repo.store.hdrEnabled)
    val hdrEnabled: StateFlow<Boolean> = _hdrEnabled.asStateFlow()

    fun toggleHdrEnabled(): Boolean {
        val next = !_hdrEnabled.value
        repo.store.hdrEnabled = next
        _hdrEnabled.value = next
        return next
    }

    fun setHdrEnabled(enabled: Boolean) {
        if (_hdrEnabled.value == enabled) return
        repo.store.hdrEnabled = enabled
        _hdrEnabled.value = enabled
    }

    fun getVodSkipConfig(detail: VodDetail): com.auv.core.VodSkipConfig =
        repo.store.getVodSkipConfig(detail.siteKey, detail.vodId, detail.vodName)

    fun saveVodSkipConfig(
        detail: VodDetail,
        introSec: Int? = null,
        outroSec: Int? = null,
    ): com.auv.core.VodSkipConfig =
        repo.store.saveVodSkipConfig(
            siteKey = detail.siteKey,
            vodId = detail.vodId,
            vodName = detail.vodName,
            introSec = introSec,
            outroSec = outroSec,
        )

    // --- Dedicated "分类" (Category Hub) State ---
    private val _categorySiteKey = MutableStateFlow("")
    val categorySiteKey: StateFlow<String> = _categorySiteKey.asStateFlow()

    private val _categoryList = MutableStateFlow<List<VodCategory>>(emptyList())
    val categoryList: StateFlow<List<VodCategory>> = _categoryList.asStateFlow()

    private val _categoryRecommendFallback = MutableStateFlow<List<VodItem>>(emptyList())

    private val _categorySelectedId = MutableStateFlow<String?>(null)
    val categorySelectedId: StateFlow<String?> = _categorySelectedId.asStateFlow()

    private val _categoryGridItems = MutableStateFlow<List<VodItem>>(emptyList())
    val categoryGridItems: StateFlow<List<VodItem>> = _categoryGridItems.asStateFlow()

    private val _categoryPage = MutableStateFlow(1)
    private val _categoryPageCount = MutableStateFlow(1)

    private val _categoryHasMore = MutableStateFlow(false)
    val categoryHasMore: StateFlow<Boolean> = _categoryHasMore.asStateFlow()

    private val _categoryLoading = MutableStateFlow(false)
    val categoryLoading: StateFlow<Boolean> = _categoryLoading.asStateFlow()

    private val _categoryLoadingMore = MutableStateFlow(false)
    val categoryLoadingMore: StateFlow<Boolean> = _categoryLoadingMore.asStateFlow()

    private val _categoryError = MutableStateFlow<String?>(null)
    val categoryError: StateFlow<String?> = _categoryError.asStateFlow()

    private var categoryHubJob: Job? = null
    private var categoryLoadMoreJob: Job? = null
    private var categoryReqSeq: Long = 0L

    // --- Persistent Scroll States (preserved across tab switches, overlays & config changes) ---
    private val homeListStates = LinkedHashMap<String, LazyListState>()
    val homeCategoryPillsState = LazyListState()
    val homeContinueRowState = LazyListState()
    val homeFollowRowState = LazyListState()
    var homeHeroPageIndex: Int = 0

    val categorySiteRowState = LazyListState()
    val categoryPillRowState = LazyListState()
    private val categoryGridStates = LinkedHashMap<String, LazyGridState>()

    private val searchGridStates = LinkedHashMap<String, LazyGridState>()
    val searchFilterRowState = LazyListState()
    val historyListState = LazyListState()
    private val liveChannelListStates = LinkedHashMap<String, LazyListState>()
    val liveSourceRowState = LazyListState()
    val liveGroupRowState = LazyListState()
    private val _cloudActiveProvider = MutableStateFlow("quark")
    val cloudActiveProvider: StateFlow<String> = _cloudActiveProvider.asStateFlow()
    private val cloudListStates = LinkedHashMap<String, LazyListState>()
    val settingsScrollState = ScrollState(0)
    val aggDriveListState = LazyListState()
    private val aggItemsListStates = LinkedHashMap<Int, LazyListState>()
    private val detailEpisodeListStates = LinkedHashMap<String, LazyListState>()
    data class DetailSelection(val lineIdx: Int = 0, val episodeIdx: Int? = null, val manual: Boolean = false)
    private val detailSelections = LinkedHashMap<String, DetailSelection>()
    private val _detailSelectionTick = MutableStateFlow(0)
    val detailSelectionTick: StateFlow<Int> = _detailSelectionTick.asStateFlow()

    fun getHomeListState(siteKey: String, categoryId: String?): LazyListState {
        val key = "$siteKey::${categoryId ?: "__recommend__"}"
        return homeListStates.getOrPut(key) {
            if (homeListStates.size >= 24) {
                homeListStates.entries.firstOrNull()?.let { homeListStates.remove(it.key) }
            }
            LazyListState()
        }
    }

    fun getCategoryGridState(siteKey: String, categoryId: String?): LazyGridState {
        val key = "$siteKey::${categoryId ?: "__first__"}"
        return categoryGridStates.getOrPut(key) {
            if (categoryGridStates.size >= 32) {
                categoryGridStates.entries.firstOrNull()?.let { categoryGridStates.remove(it.key) }
            }
            LazyGridState()
        }
    }

    fun getSearchGridState(filterKey: String): LazyGridState {
        val key = filterKey.ifBlank { SearchSiteCandidatePlanner.ALL_SITES_KEY }
        return searchGridStates.getOrPut(key) { LazyGridState() }
    }

    fun getLiveChannelListState(sourceIdx: Int, groupIdx: Int): LazyListState {
        val key = "$sourceIdx::$groupIdx"
        return liveChannelListStates.getOrPut(key) {
            if (liveChannelListStates.size >= 32) {
                liveChannelListStates.entries.firstOrNull()?.let { liveChannelListStates.remove(it.key) }
            }
            LazyListState()
        }
    }

    fun selectCloudProvider(provider: String) {
        _cloudActiveProvider.value = provider
    }

    fun getCloudListState(provider: String, dirId: String): LazyListState {
        val key = "$provider::$dirId"
        return cloudListStates.getOrPut(key) {
            if (cloudListStates.size >= 32) {
                cloudListStates.entries.firstOrNull()?.let { cloudListStates.remove(it.key) }
            }
            LazyListState()
        }
    }

    fun getAggItemsListState(driveIdx: Int): LazyListState {
        return aggItemsListStates.getOrPut(driveIdx) { LazyListState() }
    }

    fun getDetailEpisodeListState(detailKey: String): LazyListState {
        return detailEpisodeListStates.getOrPut(detailKey) {
            if (detailEpisodeListStates.size >= 16) {
                detailEpisodeListStates.entries.firstOrNull()?.let { detailEpisodeListStates.remove(it.key) }
            }
            LazyListState()
        }
    }

    fun getDetailSelectedLine(detailKey: String): Pair<Int, Boolean> {
        val sel = detailSelections[detailKey] ?: return 0 to false
        return sel.lineIdx to sel.manual
    }

    fun getDetailSelection(detailKey: String): DetailSelection {
        return detailSelections[detailKey] ?: DetailSelection()
    }

    fun setDetailSelectedLine(detailKey: String, lineIdx: Int, manual: Boolean) {
        if (detailKey.isBlank()) return
        if (detailSelections.size >= 32 && !detailSelections.containsKey(detailKey)) {
            detailSelections.entries.firstOrNull()?.let { detailSelections.remove(it.key) }
        }
        val prev = detailSelections[detailKey]
        val preservedEp = if (prev != null && prev.lineIdx == lineIdx) prev.episodeIdx else null
        detailSelections[detailKey] = DetailSelection(lineIdx = lineIdx, episodeIdx = preservedEp, manual = manual)
        _detailSelectionTick.value = _detailSelectionTick.value + 1
    }

    fun recordDetailSelection(detail: VodDetail, lineIdx: Int, episodeIdx: Int) {
        if (detail.siteKey.isBlank() || detail.vodId.isBlank()) return
        val detailKey = "${detail.siteKey}::${detail.vodId}"
        if (detailSelections.size >= 32 && !detailSelections.containsKey(detailKey)) {
            detailSelections.entries.firstOrNull()?.let { detailSelections.remove(it.key) }
        }
        detailSelections[detailKey] = DetailSelection(lineIdx = lineIdx, episodeIdx = episodeIdx, manual = true)
        _detailSelectionTick.value = _detailSelectionTick.value + 1
    }

    fun findSiteByKey(siteKey: String): TvBoxSite? {
        if (siteKey.isBlank()) return null
        return _subscription.value?.sites?.firstOrNull { it.key == siteKey }
    }

    // Site Health Patrol & Detail 256KB Line Speed Probing
    private val _healthySites = MutableStateFlow(repo.getHealthySites(includeDead = false))
    val healthySites: StateFlow<List<SiteWithHealth>> = _healthySites.asStateFlow()

    private val _allSitesHealth = MutableStateFlow(repo.getHealthySites(includeDead = true))
    val allSitesHealth: StateFlow<List<SiteWithHealth>> = _allSitesHealth.asStateFlow()

    private val _siteProbing = MutableStateFlow(false)
    val siteProbing: StateFlow<Boolean> = _siteProbing.asStateFlow()

    private val _lineProbes = MutableStateFlow<Map<Int, StreamProbeResult>>(emptyMap())
    val lineProbes: StateFlow<Map<Int, StreamProbeResult>> = _lineProbes.asStateFlow()

    private val _lineProbing = MutableStateFlow(false)
    val lineProbing: StateFlow<Boolean> = _lineProbing.asStateFlow()

    // Search & Aggregate Pan
    private val searchHistoryStore = SearchHistoryStore(repo.store::getString, repo.store::setString)
    private val hotSearchProvider = HotSearchProvider(repo.store::getString, repo.store::setString)
    private val searchSuggestProvider = SearchSuggestProvider()

    private val _searchSuggestions = MutableStateFlow<List<SearchSuggestion>>(emptyList())
    val searchSuggestions: StateFlow<List<SearchSuggestion>> = _searchSuggestions.asStateFlow()

    private val _searchQuery = MutableStateFlow("")
    val searchQuery: StateFlow<String> = _searchQuery.asStateFlow()

    private val _searchResults = MutableStateFlow<List<VodItem>>(emptyList())
    val searchResults: StateFlow<List<VodItem>> = _searchResults.asStateFlow()

    private val _searchHistory = MutableStateFlow(searchHistoryStore.load())
    val searchHistory: StateFlow<List<String>> = _searchHistory.asStateFlow()

    private val _hotSearchTerms = MutableStateFlow(
        hotSearchProvider.peekCached(HotSearchProvider.subscriptionSourceKey(_subscription.value)),
    )
    val hotSearchTerms: StateFlow<List<String>> = _hotSearchTerms.asStateFlow()

    private val _hotSearchLoading = MutableStateFlow(false)
    val hotSearchLoading: StateFlow<Boolean> = _hotSearchLoading.asStateFlow()

    private val _searchEnteredByJump = MutableStateFlow(false)
    val searchEnteredByJump: StateFlow<Boolean> = _searchEnteredByJump.asStateFlow()

    private val _searchSiteFilter = MutableStateFlow(SearchSiteCandidatePlanner.ALL_SITES_KEY)
    val searchSiteFilter: StateFlow<String> = _searchSiteFilter.asStateFlow()

    private val _searchProgress = MutableStateFlow(0 to 0)
    val searchProgress: StateFlow<Pair<Int, Int>> = _searchProgress.asStateFlow()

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

    private val _relayResolvingTitle = MutableStateFlow<String?>(null)
    val relayResolvingTitle: StateFlow<String?> = _relayResolvingTitle.asStateFlow()

    // Live TV
    private val _liveSources = MutableStateFlow<List<TvBoxLiveSource>>(emptyList())
    val liveSources: StateFlow<List<TvBoxLiveSource>> = _liveSources.asStateFlow()

    private val _activeLiveSourceIdx = MutableStateFlow(0)
    val activeLiveSourceIdx: StateFlow<Int> = _activeLiveSourceIdx.asStateFlow()

    private val _loadingLiveSourceIdx = MutableStateFlow<Int?>(null)
    val loadingLiveSourceIdx: StateFlow<Int?> = _loadingLiveSourceIdx.asStateFlow()

    private val _liveGroups = MutableStateFlow<List<LiveGroup>>(emptyList())
    val liveGroups: StateFlow<List<LiveGroup>> = _liveGroups.asStateFlow()

    private val _activeLiveGroupIdx = MutableStateFlow(0)
    val activeLiveGroupIdx: StateFlow<Int> = _activeLiveGroupIdx.asStateFlow()

    private val _liveLoading = MutableStateFlow(false)
    val liveLoading: StateFlow<Boolean> = _liveLoading.asStateFlow()

    private val _liveError = MutableStateFlow<String?>(null)
    val liveError: StateFlow<String?> = _liveError.asStateFlow()

    private val _activeLiveChannel = MutableStateFlow<LiveChannel?>(null)
    val activeLiveChannel: StateFlow<LiveChannel?> = _activeLiveChannel.asStateFlow()

    private val _activeLiveLineIdx = MutableStateFlow(0)
    val activeLiveLineIdx: StateFlow<Int> = _activeLiveLineIdx.asStateFlow()

    // History, Follows & Personal Netdisk Multi-Device Sync
    private val _history = MutableStateFlow(repo.store.loadWatchHistory())
    val history: StateFlow<List<WatchHistoryItem>> = _history.asStateFlow()

    private val _follows = MutableStateFlow(repo.store.loadFollows())
    val follows: StateFlow<List<FollowedSeriesItem>> = _follows.asStateFlow()

    private val _loggedInSyncDrives = MutableStateFlow(repo.loggedInSyncDrives())
    val loggedInSyncDrives: StateFlow<List<LoggedInSyncDrive>> = _loggedInSyncDrives.asStateFlow()

    private val _syncStatus = MutableStateFlow(repo.getSyncStatus())
    val syncStatus: StateFlow<NetdiskSyncStatus> = _syncStatus.asStateFlow()

    private val _syncSourcesEnabled = MutableStateFlow(repo.store.syncSourcesEnabled)
    val syncSourcesEnabled: StateFlow<Boolean> = _syncSourcesEnabled.asStateFlow()

    private val _pairingSession = MutableStateFlow<PairingCodeSession?>(null)
    val pairingSession: StateFlow<PairingCodeSession?> = _pairingSession.asStateFlow()

    private val _pendingPairingOverwrite = MutableStateFlow<PendingPairingOverwriteSession?>(null)
    val pendingPairingOverwrite: StateFlow<PendingPairingOverwriteSession?> = _pendingPairingOverwrite.asStateFlow()

    private val _pendingSourceChange = MutableStateFlow<PendingMobileSourceChange?>(null)
    val pendingSourceChange: StateFlow<PendingMobileSourceChange?> = _pendingSourceChange.asStateFlow()

    private val _sourceInputResetEpoch = MutableStateFlow(0)
    val sourceInputResetEpoch: StateFlow<Int> = _sourceInputResetEpoch.asStateFlow()

    private val _syncBusy = MutableStateFlow(false)
    val syncBusy: StateFlow<Boolean> = _syncBusy.asStateFlow()

    private val _showCodeModalOpen = MutableStateFlow(false)
    val showCodeModalOpen: StateFlow<Boolean> = _showCodeModalOpen.asStateFlow()

    private val _createPairError = MutableStateFlow<String?>(null)
    val createPairError: StateFlow<String?> = _createPairError.asStateFlow()

    private val _claimPairError = MutableStateFlow<String?>(null)
    val claimPairError: StateFlow<String?> = _claimPairError.asStateFlow()

    private val _removingDeviceId = MutableStateFlow<String?>(null)
    val removingDeviceId: StateFlow<String?> = _removingDeviceId.asStateFlow()

    private val _pan123LoginBusy = MutableStateFlow(false)
    val pan123LoginBusy: StateFlow<Boolean> = _pan123LoginBusy.asStateFlow()

    private val _pan123LoginError = MutableStateFlow<String?>(null)
    val pan123LoginError: StateFlow<String?> = _pan123LoginError.asStateFlow()

    // Cloud & Settings
    private val _credentials = MutableStateFlow(repo.getCredentials())
    val credentials: StateFlow<CloudCredentials> = _credentials.asStateFlow()

    private val _aggSelectedDriveIdx = MutableStateFlow(-1)
    val aggSelectedDriveIdx: StateFlow<Int> = _aggSelectedDriveIdx.asStateFlow()

    private val _cloudFiles = MutableStateFlow<List<CloudFileItem>>(emptyList())
    val cloudFiles: StateFlow<List<CloudFileItem>> = _cloudFiles.asStateFlow()

    private val _cloudLoading = MutableStateFlow(false)
    val cloudLoading: StateFlow<Boolean> = _cloudLoading.asStateFlow()

    private val _cloudDirStack = MutableStateFlow<List<Pair<String, String>>>(listOf("0" to "全部文件"))
    val cloudDirStack: StateFlow<List<Pair<String, String>>> = _cloudDirStack.asStateFlow()

    private var activeCloudDirProvider: String = "quark"

    private val _qrSession = MutableStateFlow<CloudQrSession?>(null)
    val qrSession: StateFlow<CloudQrSession?> = _qrSession.asStateFlow()

    private val _qrProvider = MutableStateFlow("")
    val qrProvider: StateFlow<String> = _qrProvider.asStateFlow()

    private val _qrPollState = MutableStateFlow("pending") // loading | pending | scanned | confirmed | expired | error
    val qrPollState: StateFlow<String> = _qrPollState.asStateFlow()

    private val _qrStatusText = MutableStateFlow("")
    val qrStatusText: StateFlow<String> = _qrStatusText.asStateFlow()

    private val _toastMessage = MutableStateFlow<String?>(null)
    val toastMessage: StateFlow<String?> = _toastMessage.asStateFlow()

    private val _availableUpdate = MutableStateFlow<AvailableApkUpdate?>(null)
    val availableUpdate: StateFlow<AvailableApkUpdate?> = _availableUpdate.asStateFlow()

    private val _checkingUpdate = MutableStateFlow(false)
    val checkingUpdate: StateFlow<Boolean> = _checkingUpdate.asStateFlow()

    private val _cacheCount = MutableStateFlow(repo.store.getPageCacheEntryCount())
    val cacheCount: StateFlow<Int> = _cacheCount.asStateFlow()

    // --- Offline Encrypted Video Cache ---
    val offlineCacheEntries: StateFlow<List<OfflineCacheEntry>> = OfflineCacheController.entries
    val offlineVaultUsedBytes: StateFlow<Long> = OfflineCacheController.vaultUsedBytes
    val offlineDeviceAvailableBytes: StateFlow<Long> = OfflineCacheController.deviceAvailableBytes
    val offlineWifiOnly: StateFlow<Boolean> = OfflineCacheController.wifiOnly

    private var qrPollJob: Job? = null
    private var qrAutoSelectForRefresh: Boolean = false
    private var relayResolveJob: Job? = null
    private var searchJob: Job? = null
    private var hotSearchJob: Job? = null
    private var suggestJob: Job? = null
    private var activePlayingEpisodeUrl: String? = null
    private var activePlayerSessionSeq: Long = 0L
    private var releasedPlayerSessionSeq: Long = 0L
    private var liveLoadJob: Job? = null
    private var liveLoadSeq: Long = 0L
    private var activeLoadedLiveSourceUrl: String? = null
    private var pendingAutoSelectSyncDrive: String? = null
    private var detailProbeJob: Job? = null
    private var sitePatrolJob: Job? = null
    private var syncPushDebounceJob: Job? = null
    private var pairingPollJob: Job? = null
    private var generatePairJob: Job? = null
    private var claimPairJob: Job? = null

    init {
        OfflineCacheController.init(app.applicationContext, repo)
        AuvAnalytics.init(
            store = repo.store,
            appPlatform = AuvAnalytics.PLATFORM_MOBILE,
            appVersion = BuildConfig.VERSION_NAME,
        )
        AuvAnalytics.trackAppOpenedOnce(hasSubscription = !_subscription.value?.sites.isNullOrEmpty())
        viewModelScope.launch {
            repo.syncFailureEvents.collect { notice ->
                showToast(notice.message)
            }
        }
        viewModelScope.launch {
            repo.ensureProxyStarted()
            refreshHealthySiteFlows()

            val cachedSub = _subscription.value
            if (cachedSub != null && cachedSub.lives.isNotEmpty() && repo.store.liveSubUrl.isBlank()) {
                _liveSources.value = cachedSub.lives
            }
            loadHome(_activeSiteKey.value, forceRefresh = false)
            if (repo.store.liveSubUrl.isNotBlank()) {
                runCatching { repo.resolveCustomLive(repo.store.liveSubUrl) }
                    .onSuccess {
                        _liveSources.value = it.sources
                        if (_activeTab.value == MobileTab.LIVE && _liveGroups.value.isEmpty() && it.sources.isNotEmpty()) {
                            loadLiveSource(0, allowFallback = true)
                        }
                    }
            }

            // Silent netdisk sync pull & merge on startup if linked
            launch {
                runCatching { repo.syncPullAndMergeIfDue(force = true) }
                    .getOrNull()
                    ?.let { applySyncSummaryToUi(it, silent = true) }
                refreshSyncFlows()
            }

            // Silent netdisk temp cache purge once on startup (clears leftovers from crashes/kills)
            launch(Dispatchers.IO) {
                runCatching { repo.purgeNetdiskTempOnStartup() }
            }

            // Preload live hot search keywords in background (subscription first, then Douban)
            refreshHotSearch(forceRefresh = false)

            // Idle background site health patrol when subscription exists
            if (cachedSub != null && cachedSub.sites.isNotEmpty()) {
                triggerSiteHealthPatrol(forceRefresh = false, manual = false)
            }

            // Silent follow update check 2 seconds after startup
            launch {
                delay(2000L)
                checkFollowedSeriesSilently()
            }

            if (ApkUpdater.shouldRunScheduledAutoCheck(repo.store.autoCheckUpdates, repo.store.lastUpdateCheckAtMs)) {
                delay(3500L)
                checkAppUpdate(silent = true)
            }
        }
    }

    override fun onCleared() {
        releaseNetdiskTempForActiveEpisode()
        cancelPairingOperations()
        super.onCleared()
    }

    private fun refreshHealthySiteFlows() {
        _healthySites.value = repo.getHealthySites(includeDead = false)
        _allSitesHealth.value = repo.getHealthySites(includeDead = true)
    }

    private fun refreshHistoryAndFollowFlows() {
        _history.value = repo.store.loadWatchHistory()
        _follows.value = repo.store.loadFollows()
    }

    private fun refreshSyncFlows() {
        _credentials.value = repo.getCredentials()
        _loggedInSyncDrives.value = repo.loggedInSyncDrives()
        _syncStatus.value = repo.getSyncStatus()
    }

    fun showToast(msg: String) {
        _toastMessage.value = msg
    }

    fun clearToast() {
        _toastMessage.value = null
    }

    fun selectTab(tab: MobileTab) {
        val prevTab = _activeTab.value
        if (overlayStack.isNotEmpty() || _overlayRoute.value != MobileOverlayRoute.None) {
            if (_overlayRoute.value is MobileOverlayRoute.Player) {
                releaseNetdiskTempForActiveEpisode()
            }
            detailProbeJob?.cancel()
            overlayStack.clear()
            _overlayRoute.value = MobileOverlayRoute.None
        }
        _searchEnteredByJump.value = false
        if (tab != prevTab) {
            AuvAnalytics.track("tab_switched", mapOf("tab" to tab.name.lowercase()))
            if (tab == MobileTab.HISTORY) {
                if (tabBackStack.lastOrNull() != prevTab) {
                    tabBackStack.addLast(prevTab)
                    if (tabBackStack.size > 8) tabBackStack.removeFirst()
                }
            } else {
                // Switching to any top-level bottom dock tab clears sub-page back history so Back returns cleanly to HOME
                tabBackStack.clear()
            }
        }
        _activeTab.value = tab
        if (tab == MobileTab.CATEGORY) {
            ensureCategoryLoaded(forceRefresh = false)
        }
        if (tab == MobileTab.SEARCH) {
            refreshHotSearch(forceRefresh = false)
        }
        if (tab == MobileTab.LIVE && _liveGroups.value.isEmpty() && _liveSources.value.isNotEmpty() && !_liveLoading.value) {
            loadLiveSource(0, allowFallback = true)
        }
        if (tab == MobileTab.HISTORY || tab == MobileTab.HOME) {
            refreshHistoryAndFollowFlows()
        }
        if (tab == MobileTab.SETTINGS) {
            refreshSyncFlows()
            refreshHealthySiteFlows()
        }
    }

    fun navigateBackTab(): Boolean {
        val leavingTab = _activeTab.value
        val wasJumpSearch = leavingTab == MobileTab.SEARCH && _searchEnteredByJump.value
        if (tabBackStack.isNotEmpty()) {
            val prev = tabBackStack.removeLast()
            _searchEnteredByJump.value = false
            _activeTab.value = prev
            if (wasJumpSearch) {
                clearSearch()
            }
            if (prev == MobileTab.HISTORY || prev == MobileTab.HOME) {
                refreshHistoryAndFollowFlows()
            } else if (prev == MobileTab.SETTINGS) {
                refreshSyncFlows()
                refreshHealthySiteFlows()
            }
            return true
        }
        if (leavingTab != MobileTab.HOME) {
            _searchEnteredByJump.value = false
            _activeTab.value = MobileTab.HOME
            if (wasJumpSearch) {
                clearSearch()
            }
            refreshHistoryAndFollowFlows()
            return true
        }
        return false
    }

    private fun pushOverlay(route: MobileOverlayRoute) {
        val current = _overlayRoute.value
        if (current != MobileOverlayRoute.None) {
            overlayStack.addLast(current)
            if (overlayStack.size > 12) overlayStack.removeFirst()
        }
        _overlayRoute.value = route
    }

    fun dismissOverlay() {
        val leaving = _overlayRoute.value
        if (leaving is MobileOverlayRoute.Player) {
            releaseNetdiskTempForActiveEpisode()
        }
        if (leaving is MobileOverlayRoute.Detail) {
            detailProbeJob?.cancel()
        }
        if (leaving is MobileOverlayRoute.AggregatePan) {
            _aggSelectedDriveIdx.value = -1
        }
        val prev = if (overlayStack.isNotEmpty()) overlayStack.removeLast() else MobileOverlayRoute.None
        _overlayRoute.value = prev
    }

    fun selectAggDrive(index: Int) {
        _aggSelectedDriveIdx.value = index
    }

    fun clearSearch() {
        searchJob?.cancel()
        searchJob = null
        suggestJob?.cancel()
        suggestJob = null
        _searchSuggestions.value = emptyList()
        searchGridStates.clear()
        searchFilterRowState.requestScrollToItem(0)
        _searchEnteredByJump.value = false
        _searchQuery.value = ""
        _searchResults.value = emptyList()
        _searchSiteFilter.value = SearchSiteCandidatePlanner.ALL_SITES_KEY
        _searchProgress.value = 0 to 0
        _searchLoading.value = false
    }

    fun removeSearchHistoryItem(term: String) {
        _searchHistory.value = searchHistoryStore.remove(term)
    }

    fun clearSearchHistory() {
        _searchHistory.value = searchHistoryStore.clear()
    }

    fun updateSearchSuggestions(rawInput: String) {
        suggestJob?.cancel()
        val clean = rawInput.trim()
        if (clean.isEmpty()) {
            _searchSuggestions.value = emptyList()
            return
        }
        suggestJob = viewModelScope.launch {
            delay(180)
            val items = runCatching {
                searchSuggestProvider.fetchSuggestions(
                    query = clean,
                    history = _searchHistory.value,
                    limit = 8,
                )
            }.getOrDefault(emptyList())
            _searchSuggestions.value = items
        }
    }

    fun clearSearchSuggestions() {
        suggestJob?.cancel()
        suggestJob = null
        _searchSuggestions.value = emptyList()
    }

    fun refreshHotSearch(forceRefresh: Boolean = false) {
        if (!forceRefresh && hotSearchJob?.isActive == true) return
        hotSearchJob?.cancel()
        val currentSub = _subscription.value
        val sourceKey = HotSearchProvider.subscriptionSourceKey(currentSub)
        if (!forceRefresh) {
            val peeked = hotSearchProvider.peekCached(sourceKey)
            if (peeked.isNotEmpty()) {
                _hotSearchTerms.value = peeked
            }
        }
        hotSearchJob = viewModelScope.launch {
            _hotSearchLoading.value = _hotSearchTerms.value.isEmpty()
            val terms = runCatching {
                hotSearchProvider.loadHotKeywords(
                    subscription = currentSub,
                    peekSiteHome = { key -> repo.peekCachedHome(key) },
                    fetchSiteHome = { key -> repo.vodHome(key, forceRefresh = false) },
                    forceRefresh = forceRefresh,
                )
            }.getOrDefault(emptyList())
            if (terms.isNotEmpty() || forceRefresh) {
                _hotSearchTerms.value = terms
            }
            _hotSearchLoading.value = false
        }
    }

    fun selectSearchSiteFilter(siteKey: String) {
        _searchSiteFilter.value = siteKey.ifBlank { SearchSiteCandidatePlanner.ALL_SITES_KEY }
    }

    fun cancelRelayResolve() {
        relayResolveJob?.cancel()
        relayResolveJob = null
        _relayResolvingTitle.value = null
    }

    fun selectSite(siteKey: String) {
        if (_activeSiteKey.value != siteKey) {
            homeHeroPageIndex = 0
            homeCategoryPillsState.requestScrollToItem(0)
        }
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
                    refreshHealthySiteFlows()
                }
                .onFailure {
                    _homeError.value = friendlyError(it, "加载片单失败")
                    refreshHealthySiteFlows()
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
                .onFailure { showToast(friendlyError(it, "分类加载失败")) }
            _homeLoading.value = false
        }
    }

    // --- Dedicated "分类" (Category Hub) Actions ---

    fun resolveCategorySiteOptions(): List<CategoryCatalog.CategorySiteOption> {
        val allConfigured = _subscription.value?.sites.orEmpty()
        return CategoryCatalog.buildSiteOptions(_healthySites.value, allConfigured)
    }

    fun ensureCategoryLoaded(forceRefresh: Boolean = false) {
        val options = resolveCategorySiteOptions()
        val chosenSiteKey = CategoryCatalog.pickDefaultSiteKey(
            options = options,
            preferredSiteKey = _categorySiteKey.value.ifBlank { null },
            homeSiteKey = _activeSiteKey.value,
        )
        if (
            !forceRefresh &&
            chosenSiteKey == _categorySiteKey.value &&
            _categoryList.value.isNotEmpty() &&
            (_categoryGridItems.value.isNotEmpty() || _categoryLoading.value)
        ) {
            return
        }
        loadCategorySiteHome(
            siteKey = chosenSiteKey,
            preferredTypeId = if (chosenSiteKey == _categorySiteKey.value) _categorySelectedId.value else null,
            forceRefresh = forceRefresh,
        )
    }

    fun selectCategorySite(siteKey: String) {
        val cleanKey = siteKey.ifBlank { CategoryCatalog.DOUBAN_SITE_KEY }
        if (cleanKey == _categorySiteKey.value && _categoryList.value.isNotEmpty()) return
        categoryPillRowState.requestScrollToItem(0)
        loadCategorySiteHome(siteKey = cleanKey, preferredTypeId = null, forceRefresh = false)
    }

    private fun loadCategorySiteHome(
        siteKey: String,
        preferredTypeId: String?,
        forceRefresh: Boolean,
    ) {
        categoryHubJob?.cancel()
        categoryLoadMoreJob?.cancel()
        val reqSeq = ++categoryReqSeq

        _categorySiteKey.value = siteKey
        _categoryError.value = null
        _categoryLoadingMore.value = false

        var paintedCache = false
        if (!forceRefresh) {
            val cachedHome = repo.peekCachedHome(siteKey)
            if (cachedHome != null) {
                val normCats = CategoryCatalog.normalizeCategories(
                    cachedHome.categories,
                    cachedHome.recommend.isNotEmpty(),
                )
                if (normCats.isNotEmpty()) {
                    _categoryList.value = normCats
                    _categoryRecommendFallback.value = cachedHome.recommend
                    val initTid = CategoryCatalog.pickInitialCategoryId(normCats, preferredTypeId)
                    _categorySelectedId.value = initTid
                    if (initTid == CategoryCatalog.FALLBACK_RECOMMEND_ID) {
                        _categoryGridItems.value = cachedHome.recommend
                        _categoryPage.value = 1
                        _categoryPageCount.value = 1
                        _categoryHasMore.value = false
                        paintedCache = cachedHome.recommend.isNotEmpty()
                    } else if (initTid != null) {
                        val cachedPage = repo.peekCachedCategory(siteKey, initTid)
                        if (cachedPage != null && cachedPage.list.isNotEmpty()) {
                            _categoryGridItems.value = cachedPage.list
                            _categoryPage.value = cachedPage.page
                            _categoryPageCount.value = cachedPage.pageCount
                            _categoryHasMore.value = cachedPage.page < cachedPage.pageCount
                            paintedCache = true
                        } else {
                            _categoryGridItems.value = emptyList()
                            _categoryHasMore.value = false
                        }
                    }
                }
            } else {
                _categoryList.value = emptyList()
                _categorySelectedId.value = null
                _categoryGridItems.value = emptyList()
                _categoryHasMore.value = false
            }
        }

        _categoryLoading.value = !paintedCache
        categoryHubJob = viewModelScope.launch {
            runCatching { repo.vodHome(siteKey, forceRefresh) }
                .onSuccess { home ->
                    if (categoryReqSeq != reqSeq) return@onSuccess
                    val normCats = CategoryCatalog.normalizeCategories(
                        home.categories,
                        home.recommend.isNotEmpty(),
                    )
                    _categoryList.value = normCats
                    _categoryRecommendFallback.value = home.recommend
                    refreshHealthySiteFlows()

                    val targetTid = CategoryCatalog.pickInitialCategoryId(
                        normCats,
                        preferredTypeId ?: _categorySelectedId.value,
                    )
                    _categorySelectedId.value = targetTid
                    if (targetTid == null) {
                        _categoryGridItems.value = emptyList()
                        _categoryPage.value = 1
                        _categoryPageCount.value = 1
                        _categoryHasMore.value = false
                        _categoryLoading.value = false
                        return@onSuccess
                    }

                    if (targetTid == CategoryCatalog.FALLBACK_RECOMMEND_ID) {
                        _categoryGridItems.value = home.recommend
                        _categoryPage.value = 1
                        _categoryPageCount.value = 1
                        _categoryHasMore.value = false
                        _categoryLoading.value = false
                        return@onSuccess
                    }

                    runCatching { repo.vodCategory(siteKey, targetTid, 1, forceRefresh) }
                        .onSuccess { page ->
                            if (categoryReqSeq != reqSeq) return@onSuccess
                            _categoryGridItems.value = page.list
                            _categoryPage.value = page.page
                            _categoryPageCount.value = page.pageCount
                            _categoryHasMore.value = page.page < page.pageCount && page.list.isNotEmpty()
                            _categoryError.value = null
                            _cacheCount.value = repo.store.getPageCacheEntryCount()
                        }
                        .onFailure { err ->
                            if (categoryReqSeq != reqSeq) return@onFailure
                            if (!paintedCache) {
                                _categoryError.value = friendlyError(err, "分类内容加载失败")
                            }
                        }
                    if (categoryReqSeq == reqSeq) {
                        _categoryLoading.value = false
                    }
                }
                .onFailure { err ->
                    if (categoryReqSeq != reqSeq) return@onFailure
                    refreshHealthySiteFlows()
                    if (!paintedCache) {
                        _categoryError.value = friendlyError(err, "获取站点分类失败")
                    }
                    _categoryLoading.value = false
                }
        }
    }

    fun selectCategoryTab(typeId: String, forceRefresh: Boolean = false) {
        val siteKey = _categorySiteKey.value.ifBlank { CategoryCatalog.DOUBAN_SITE_KEY }
        categoryHubJob?.cancel()
        categoryLoadMoreJob?.cancel()
        val reqSeq = ++categoryReqSeq

        _categorySelectedId.value = typeId
        _categoryError.value = null
        _categoryLoadingMore.value = false

        if (typeId == CategoryCatalog.FALLBACK_RECOMMEND_ID) {
            if (!forceRefresh && _categoryRecommendFallback.value.isNotEmpty()) {
                _categoryGridItems.value = _categoryRecommendFallback.value
                _categoryPage.value = 1
                _categoryPageCount.value = 1
                _categoryHasMore.value = false
                _categoryLoading.value = false
                return
            }
            loadCategorySiteHome(siteKey, typeId, forceRefresh = true)
            return
        }

        var paintedCache = false
        if (!forceRefresh) {
            val cached = repo.peekCachedCategory(siteKey, typeId)
            if (cached != null && cached.list.isNotEmpty()) {
                _categoryGridItems.value = cached.list
                _categoryPage.value = cached.page
                _categoryPageCount.value = cached.pageCount
                _categoryHasMore.value = cached.page < cached.pageCount
                paintedCache = true
            } else {
                _categoryGridItems.value = emptyList()
                _categoryPage.value = 1
                _categoryPageCount.value = 1
                _categoryHasMore.value = false
            }
        }

        _categoryLoading.value = !paintedCache
        categoryHubJob = viewModelScope.launch {
            runCatching { repo.vodCategory(siteKey, typeId, 1, forceRefresh) }
                .onSuccess { page ->
                    if (categoryReqSeq != reqSeq) return@onSuccess
                    _categoryGridItems.value = page.list
                    _categoryPage.value = page.page
                    _categoryPageCount.value = page.pageCount
                    _categoryHasMore.value = page.page < page.pageCount && page.list.isNotEmpty()
                    _categoryError.value = null
                    _cacheCount.value = repo.store.getPageCacheEntryCount()
                }
                .onFailure { err ->
                    if (categoryReqSeq != reqSeq) return@onFailure
                    val msg = friendlyError(err, "分类加载失败")
                    if (!paintedCache) _categoryError.value = msg else showToast(msg)
                }
            if (categoryReqSeq == reqSeq) {
                _categoryLoading.value = false
            }
        }
    }

    fun loadMoreCategoryItems() {
        val siteKey = _categorySiteKey.value.ifBlank { CategoryCatalog.DOUBAN_SITE_KEY }
        val typeId = _categorySelectedId.value ?: return
        if (typeId == CategoryCatalog.FALLBACK_RECOMMEND_ID) return
        if (_categoryLoading.value || _categoryLoadingMore.value || !_categoryHasMore.value) return

        val reqSeq = categoryReqSeq
        val nextPage = _categoryPage.value + 1
        _categoryLoadingMore.value = true
        categoryLoadMoreJob?.cancel()
        categoryLoadMoreJob = viewModelScope.launch {
            runCatching { repo.vodCategory(siteKey, typeId, nextPage, forceRefresh = true) }
                .onSuccess { page ->
                    if (categoryReqSeq != reqSeq) return@onSuccess
                    if (page.list.isNotEmpty()) {
                        _categoryGridItems.value = CategoryCatalog.appendPageItems(
                            _categoryGridItems.value,
                            page.list,
                        )
                        _categoryPage.value = nextPage
                        _categoryPageCount.value = page.pageCount
                        _categoryHasMore.value = nextPage < page.pageCount
                    } else {
                        _categoryHasMore.value = false
                    }
                }
                .onFailure {
                    if (categoryReqSeq == reqSeq) {
                        showToast(friendlyError(it, "加载更多失败"))
                    }
                }
            if (categoryReqSeq == reqSeq) {
                _categoryLoadingMore.value = false
            }
        }
    }

    fun refreshCategoryHub() {
        val activeTid = _categorySelectedId.value
        if (activeTid.isNullOrBlank() || activeTid == CategoryCatalog.FALLBACK_RECOMMEND_ID || _categoryList.value.isEmpty()) {
            ensureCategoryLoaded(forceRefresh = true)
        } else {
            selectCategoryTab(activeTid, forceRefresh = true)
        }
    }

    private fun resetCategoryHubForSubscriptionChange() {
        categoryHubJob?.cancel()
        categoryLoadMoreJob?.cancel()
        categoryReqSeq += 1
        categoryGridStates.clear()
        categorySiteRowState.requestScrollToItem(0)
        categoryPillRowState.requestScrollToItem(0)
        _categorySiteKey.value = ""
        _categoryList.value = emptyList()
        _categoryRecommendFallback.value = emptyList()
        _categorySelectedId.value = null
        _categoryGridItems.value = emptyList()
        _categoryPage.value = 1
        _categoryPageCount.value = 1
        _categoryHasMore.value = false
        _categoryError.value = null
        _categoryLoading.value = false
        _categoryLoadingMore.value = false
        if (_activeTab.value == MobileTab.CATEGORY) {
            ensureCategoryLoaded(forceRefresh = false)
        }
    }

    fun applyVodSubscription(
        rawUrl: String,
        fromSync: Boolean = false,
        confirmedDisconnect: Boolean = false,
    ) {
        val cleanUrl = rawUrl.trim()
        if (!fromSync && !confirmedDisconnect) {
            val isChanging = !SyncSourceMatcher.isSameSourceUrl(cleanUrl, repo.store.vodSubUrl)
            if (isChanging && repo.getSyncStatus().hasOtherDevices) {
                _pendingSourceChange.value = PendingMobileSourceChange(newVodUrl = cleanUrl)
                return
            }
            if (!isChanging && cleanUrl.isEmpty()) return
        }
        if (cleanUrl.isEmpty()) {
            if (fromSync) return
            repo.clearVodSubscription()
            clearSearch()
            _subscription.value = null
            _multiRepos.value = emptyList()
            if (repo.store.liveSubUrl.isBlank()) {
                cancelLiveLoad()
                _liveSources.value = emptyList()
                _liveGroups.value = emptyList()
                _activeLiveGroupIdx.value = 0
                _activeLiveChannel.value = null
                activeLoadedLiveSourceUrl = null
            }
            refreshHealthySiteFlows()
            selectSite("__douban__")
            resetCategoryHubForSubscriptionChange()
            refreshHotSearch(forceRefresh = true)
            showToast("已清空点播订阅源")
            return
        }
        viewModelScope.launch {
            _homeLoading.value = true
            _homeError.value = null
            runCatching { repo.loadSubscription(cleanUrl, autoSelectFirstMultiRepo = fromSync) }
                .onSuccess { env ->
                    val sub = env.subscription
                    if (env.kind == "multi") {
                        if (!fromSync) {
                            _multiRepos.value = env.repos
                            showToast("检测到多仓订阅，请选择一个子仓库")
                        }
                    } else if (sub != null) {
                        _multiRepos.value = emptyList()
                        _subscription.value = sub
                        refreshHealthySiteFlows()
                        if (repo.store.liveSubUrl.isBlank() && sub.lives.isNotEmpty()) {
                            _liveSources.value = sub.lives
                            if (_activeTab.value == MobileTab.LIVE && _liveGroups.value.isEmpty()) {
                                loadLiveSource(0, allowFallback = true)
                            }
                        }
                        val first = _healthySites.value.firstOrNull()?.site
                            ?: sub.sites.firstOrNull { it.capability != "config" && it.capability != "notice" }
                        val nextKey = first?.key ?: "__douban__"
                        selectSite(nextKey)
                        resetCategoryHubForSubscriptionChange()
                        refreshHotSearch(forceRefresh = true)
                        if (!fromSync) {
                            AuvAnalytics.track(
                                "vod_source_configured",
                                mapOf("status" to "success", "site_count" to sub.sites.size),
                            )
                            showToast("已加载点播源")
                            if (repo.getSyncStatus().isLinked) {
                                scheduleDebouncedSyncPush()
                            }
                        }
                        triggerSiteHealthPatrol(forceRefresh = true, manual = false)
                    }
                }
                .onFailure {
                    val err = friendlyError(it, "点播源加载失败")
                    _homeError.value = err
                    if (!fromSync) {
                        AuvAnalytics.track(
                            "vod_source_configured",
                            mapOf("status" to "error", "error_kind" to AuvAnalytics.classifyErrorKind(it.message ?: err)),
                        )
                        showToast(err)
                    }
                }
            _homeLoading.value = false
        }
    }

    fun clearMultiRepos() {
        _multiRepos.value = emptyList()
    }

    fun applyLiveSubscription(
        rawUrl: String,
        fromSync: Boolean = false,
        confirmedDisconnect: Boolean = false,
    ) {
        val cleanUrl = rawUrl.trim()
        if (!fromSync && !confirmedDisconnect) {
            val isChanging = !SyncSourceMatcher.isSameSourceUrl(cleanUrl, repo.store.liveSubUrl)
            if (isChanging && repo.getSyncStatus().hasOtherDevices) {
                _pendingSourceChange.value = PendingMobileSourceChange(newLiveUrl = cleanUrl)
                return
            }
            if (!isChanging && cleanUrl.isEmpty()) return
        }
        if (cleanUrl.isEmpty()) {
            if (fromSync) return
            cancelLiveLoad()
            repo.clearLiveSubscription()
            val fallbackLives = _subscription.value?.lives.orEmpty()
            _liveSources.value = fallbackLives
            _activeLiveSourceIdx.value = 0
            _activeLiveGroupIdx.value = 0
            _liveGroups.value = emptyList()
            _activeLiveChannel.value = null
            activeLoadedLiveSourceUrl = null
            if (fallbackLives.isNotEmpty()) {
                loadLiveSource(0, forceRefresh = true, allowFallback = true)
            }
            AuvAnalytics.track(
                "live_source_configured",
                mapOf("status" to "success", "mode" to "cleared"),
            )
            showToast("已清空独立直播源")
            return
        }
        viewModelScope.launch {
            _liveLoading.value = true
            _liveError.value = null
            runCatching { repo.resolveCustomLive(cleanUrl) }
                .onSuccess { res ->
                    val prevLoadedUrl = activeLoadedLiveSourceUrl
                    val matchedIdx = if (fromSync && !prevLoadedUrl.isNullOrBlank()) {
                        res.sources.indexOfFirst { SyncSourceMatcher.isSameSourceUrl(it.url, prevLoadedUrl) }
                    } else {
                        -1
                    }
                    _liveSources.value = res.sources
                    if (matchedIdx >= 0 && _liveGroups.value.isNotEmpty()) {
                        _activeLiveSourceIdx.value = matchedIdx
                        _liveLoading.value = false
                    } else {
                        loadLiveSource(
                            index = 0,
                            forceRefresh = !fromSync,
                            allowFallback = true,
                            preserveCurrentChannel = fromSync,
                        )
                    }
                    if (!fromSync) {
                        AuvAnalytics.track(
                            "live_source_configured",
                            mapOf("status" to "success", "mode" to "custom"),
                        )
                        showToast("已加载直播源")
                        if (repo.getSyncStatus().isLinked) {
                            scheduleDebouncedSyncPush()
                        }
                    }
                }
                .onFailure {
                    val err = friendlyError(it, "直播源解析失败")
                    _liveError.value = err
                    if (!fromSync) {
                        AuvAnalytics.track(
                            "live_source_configured",
                            mapOf(
                                "status" to "error",
                                "mode" to "custom",
                                "error_kind" to AuvAnalytics.classifyErrorKind(it.message ?: err),
                            ),
                        )
                        showToast(err)
                    }
                    _liveLoading.value = false
                }
        }
    }

    fun cancelPendingSourceChange() {
        _pendingSourceChange.value = null
        _sourceInputResetEpoch.value += 1
    }

    fun confirmDisconnectAndChangeSource() {
        val req = _pendingSourceChange.value ?: return
        _pendingSourceChange.value = null
        // Disconnect local sync FIRST so the new source is never pushed to the previous sync group
        syncPushDebounceJob?.cancel()
        syncPushDebounceJob = null
        cancelPairingOperations()
        repo.disconnectSync(clearDriveSelection = false)
        _pairingSession.value = null
        _showCodeModalOpen.value = false
        refreshSyncFlows()

        req.newVodUrl?.let { applyVodSubscription(it, fromSync = false, confirmedDisconnect = true) }
        req.newLiveUrl?.let { applyLiveSubscription(it, fromSync = false, confirmedDisconnect = true) }
    }

    // --- Site Health Patrol & Circuit Breaker ---

    fun triggerSiteHealthPatrol(forceRefresh: Boolean = true, manual: Boolean = true) {
        if (_subscription.value == null) {
            if (manual) showToast("请先配置或同步点播订阅源")
            return
        }
        sitePatrolJob?.cancel()
        sitePatrolJob = viewModelScope.launch {
            _siteProbing.value = true
            if (manual && forceRefresh) {
                repo.resetAllSiteCircuitBreakers()
            }
            runCatching { repo.probeSitesHealth(forceRefresh = forceRefresh, concurrency = 6) }
                .onSuccess { outcomes ->
                    refreshHealthySiteFlows()
                    if (manual) {
                        val aliveCnt = outcomes.count { it.alive }
                        showToast("已刷新，$aliveCnt 个站点可用")
                    }
                    // Auto-hop if current active site was found dead and home was empty
                    val currentKey = _activeSiteKey.value
                    if (currentKey != "__douban__" &&
                        _healthySites.value.isNotEmpty() &&
                        _healthySites.value.none { it.site.key == currentKey } &&
                        _homePayload.value.recommend.isEmpty()
                    ) {
                        selectSite(_healthySites.value.first().site.key)
                    }
                }
                .onFailure {
                    if (manual) showToast(friendlyError(it, "刷新失败，请稍后重试"))
                }
            _siteProbing.value = false
        }
    }

    fun resetSiteCircuitBreakers() {
        repo.resetAllSiteCircuitBreakers()
        refreshHealthySiteFlows()
        showToast("已恢复隐藏站点")
    }

    private fun friendlyError(t: Throwable, fallback: String): String {
        if (NetdiskSyncErrorFormatter.isQuotaError(t)) {
            return NetdiskSyncErrorFormatter.classify(t, repo.getSyncStatus().syncDriveProvider).message
        }
        val raw = when (t) {
            is NativeCoreException.AuthRequired -> t.reason
            is NativeCoreException.ShareDead -> t.reason
            is NativeCoreException.Failure -> t.reason
            else -> t.message?.removePrefix("reason=").orEmpty()
        }
        return NetdiskSyncErrorFormatter.humanizePlaybackError(raw, fallback)
    }

    private fun cancelLiveLoad() {
        liveLoadJob?.cancel()
        liveLoadJob = null
        liveLoadSeq += 1L
        _liveLoading.value = false
        _loadingLiveSourceIdx.value = null
    }

    fun loadLiveSource(
        index: Int,
        forceRefresh: Boolean = false,
        allowFallback: Boolean = false,
        preserveCurrentChannel: Boolean = false,
    ) {
        val sources = _liveSources.value
        if (sources.isEmpty() || index !in sources.indices) return
        val requestedSource = sources[index]
        if (!forceRefresh &&
            !allowFallback &&
            index == _activeLiveSourceIdx.value &&
            _liveGroups.value.isNotEmpty() &&
            activeLoadedLiveSourceUrl == requestedSource.url
        ) {
            // Tapping the already-active source pill while another source was loading simply cancels the pending switch
            cancelLiveLoad()
            return
        }

        liveLoadJob?.cancel()
        val reqSeq = ++liveLoadSeq
        _liveLoading.value = true
        _loadingLiveSourceIdx.value = index
        if (_liveGroups.value.isEmpty()) {
            _liveError.value = null
        }

        liveLoadJob = viewModelScope.launch {
            try {
                var lastErr: Throwable? = null
                val tryOrder = LiveSourceLoadPolicy.candidateIndices(
                    requestedIdx = index,
                    totalSources = sources.size,
                    allowFallback = allowFallback,
                )
                for (candidateIdx in tryOrder) {
                    if (reqSeq != liveLoadSeq) return@launch
                    val src = sources[candidateIdx]
                    val res = runCatching { repo.loadLiveGroups(src, forceRefresh) }
                    if (reqSeq != liveLoadSeq) return@launch
                    val groups = res.getOrNull()
                    if (groups != null && groups.isNotEmpty()) {
                        val sameSourceReload = activeLoadedLiveSourceUrl == src.url
                        val target = LiveSourceLoadPolicy.resolveSelection(
                            groups = groups,
                            currentChannel = _activeLiveChannel.value,
                            currentGroupIdx = _activeLiveGroupIdx.value,
                            preserveSelection = preserveCurrentChannel || sameSourceReload,
                        )
                        _activeLiveSourceIdx.value = candidateIdx
                        _liveGroups.value = groups
                        activeLoadedLiveSourceUrl = src.url
                        _liveError.value = null
                        if (target != null) {
                            _activeLiveGroupIdx.value = target.groupIdx
                            val changedChannel = _activeLiveChannel.value?.id != target.channel.id
                            _activeLiveChannel.value = target.channel
                            if (changedChannel) {
                                _activeLiveLineIdx.value = 0
                            } else {
                                _activeLiveLineIdx.value = _activeLiveLineIdx.value
                                    .coerceIn(0, (target.channel.lines.size - 1).coerceAtLeast(0))
                            }
                        } else {
                            _activeLiveGroupIdx.value = 0
                        }
                        _cacheCount.value = repo.store.getPageCacheEntryCount()
                        return@launch
                    }
                    lastErr = res.exceptionOrNull()
                }
                if (reqSeq != liveLoadSeq) return@launch
                val errMsg = lastErr?.let { friendlyError(it, "直播列表加载失败") } ?: "直播源暂无可用频道"
                if (_liveGroups.value.isNotEmpty()) {
                    showToast("「${requestedSource.name}」$errMsg")
                } else {
                    _liveError.value = errMsg
                }
            } finally {
                if (reqSeq == liveLoadSeq) {
                    _liveLoading.value = false
                    _loadingLiveSourceIdx.value = null
                }
            }
        }
    }

    fun selectLiveGroup(groupIdx: Int) {
        val groups = _liveGroups.value
        if (groups.isEmpty() || groupIdx !in groups.indices) return
        cancelLiveLoad()
        _activeLiveGroupIdx.value = groupIdx
    }

    fun selectLiveChannel(ch: LiveChannel, lineIdx: Int = 0) {
        // Cancel any abandoned source switch so it can never snap back to channel #1 after the user picks a channel
        cancelLiveLoad()
        val groups = _liveGroups.value
        if (groups.isNotEmpty()) {
            _activeLiveGroupIdx.value = LiveSourceLoadPolicy.findGroupIndexForChannel(
                groups = groups,
                channel = ch,
                preferredGroupIdx = _activeLiveGroupIdx.value,
            )
        }
        _activeLiveChannel.value = ch
        _activeLiveLineIdx.value = lineIdx.coerceIn(0, (ch.lines.size - 1).coerceAtLeast(0))
    }

    fun searchVod(
        query: String,
        fromJump: Boolean = false,
        trigger: String = if (fromJump) "home_card" else "manual",
    ) {
        val clean = query.trim()
        if (!fromJump) {
            _searchEnteredByJump.value = false
        }
        _searchQuery.value = clean
        if (clean.isEmpty()) return
        val hasSub = !_subscription.value?.sites.isNullOrEmpty()
        AuvAnalytics.track(
            "search_submitted",
            mapOf(
                "has_subscription" to hasSub,
                "query_length" to clean.length,
                "trigger" to trigger,
            ),
        )
        _searchHistory.value = searchHistoryStore.record(clean)
        clearSearchSuggestions()
        if (_subscription.value?.sites.isNullOrEmpty()) {
            searchJob?.cancel()
            searchJob = null
            _searchResults.value = emptyList()
            _searchSiteFilter.value = SearchSiteCandidatePlanner.ALL_SITES_KEY
            _searchProgress.value = 0 to 0
            _searchLoading.value = false
            showToast("请先在「设置」配置点播订阅源")
            return
        }
        searchJob?.cancel()
        searchGridStates.clear()
        searchFilterRowState.requestScrollToItem(0)
        _searchResults.value = emptyList()
        _searchSiteFilter.value = SearchSiteCandidatePlanner.ALL_SITES_KEY
        _searchProgress.value = 0 to 0
        _searchLoading.value = true
        searchJob = viewModelScope.launch {
            try {
                repo.vodSearchStreaming(
                    keyword = clean,
                    maxSites = 26,
                    concurrency = 10,
                ) { update ->
                    _searchResults.value = update.results
                    _searchProgress.value = update.completedSites to update.totalSites
                }
                refreshHealthySiteFlows()
            } catch (ce: CancellationException) {
                throw ce
            } catch (t: Throwable) {
                showToast(friendlyError(t, "搜索失败"))
            } finally {
                _searchLoading.value = false
            }
        }
    }

    private fun jumpToSearchFromCurrentTab(keyword: String) {
        val prevTab = _activeTab.value
        if (prevTab != MobileTab.SEARCH) {
            if (tabBackStack.lastOrNull() != prevTab) {
                tabBackStack.addLast(prevTab)
                if (tabBackStack.size > 8) tabBackStack.removeFirst()
            }
            _searchEnteredByJump.value = true
        }
        _activeTab.value = MobileTab.SEARCH
        if (_subscription.value?.sites.isNullOrEmpty()) {
            showToast("请先配置点播订阅源后再搜索播放")
            return
        }
        searchVod(keyword, fromJump = true)
    }

    fun openVodItem(item: VodItem) {
        if (item.vodTag == "folder" || item.vodId.startsWith("ndagg::")) {
            val kw = item.vodName.ifBlank { item.vodId.removePrefix("ndagg::") }
            openAggregatePan(item.siteKey, item.siteName, kw)
            return
        }
        if (item.isMetaSearch || item.vodId.startsWith("msearch::")) {
            jumpToSearchFromCurrentTab(item.vodName)
            return
        }
        pushOverlay(MobileOverlayRoute.Detail(item.siteKey, item.vodId, item.vodName))
        loadDetail(item.siteKey, item.vodId, fallbackPic = item.vodPic)
    }

    fun openAggregatePan(siteKey: String, siteName: String, keyword: String) {
        _aggSelectedDriveIdx.value = -1
        aggItemsListStates.clear()
        aggDriveListState.requestScrollToItem(0)
        if (_overlayRoute.value is MobileOverlayRoute.AggregatePan) {
            _overlayRoute.value = MobileOverlayRoute.AggregatePan(siteKey, siteName, keyword)
        } else {
            pushOverlay(MobileOverlayRoute.AggregatePan(siteKey, siteName, keyword))
        }
        viewModelScope.launch {
            _aggLoading.value = true
            runCatching { repo.aggregatePanDrives(keyword) }
                .onSuccess { _aggGroups.value = it }
                .onFailure { showToast(friendlyError(it, "聚合盘搜索失败")) }
            _aggLoading.value = false
        }
    }

    fun openAggregatePanShare(provider: String, shareUrl: String, title: String, siteKey: String, siteName: String) {
        pushOverlay(MobileOverlayRoute.Detail(siteKey, "ndshare::$provider:$shareUrl", title))
        viewModelScope.launch {
            _detailLoading.value = true
            _detailError.value = null
            _currentDetail.value = null
            _lineProbes.value = emptyMap()
            runCatching { repo.aggregatePanShareDetail(provider, shareUrl, title, siteKey, siteName) }
                .onSuccess { _currentDetail.value = it }
                .onFailure { _detailError.value = friendlyError(it, "分享解析失败") }
            _detailLoading.value = false
        }
    }

    fun loadDetail(siteKey: String, vodId: String, forceRefresh: Boolean = false, fallbackPic: String = "") {
        detailProbeJob?.cancel()
        viewModelScope.launch {
            _detailLoading.value = true
            _detailError.value = null
            _currentDetail.value = null
            _lineProbes.value = emptyMap()
            _lineProbing.value = false
            runCatching { repo.vodDetail(siteKey, vodId, forceRefresh) }
                .onSuccess { rawDetail ->
                    val baseDetail = if (rawDetail.vodPic.isBlank() && fallbackPic.isNotBlank()) {
                        rawDetail.copy(vodPic = fallbackPic)
                    } else {
                        rawDetail
                    }
                    _currentDetail.value = baseDetail
                    _cacheCount.value = repo.store.getPageCacheEntryCount()
                    startDetailCandidateProbing(baseDetail)
                }
                .onFailure { _detailError.value = friendlyError(it, "详情加载失败") }
            _detailLoading.value = false
        }
    }

    private fun mergeProbesPreservingLiveConfirmed(
        existing: Map<Int, StreamProbeResult>,
        incoming: Map<Int, StreamProbeResult>,
    ): Map<Int, StreamProbeResult> {
        val merged = incoming.toMutableMap()
        for ((idx, prev) in existing) {
            if (prev.alive && merged[idx]?.alive != true) {
                merged[idx] = prev
            }
        }
        return merged
    }

    fun markLinePlaybackHealthy(lineIndex: Int, liveBps: Long = 0L) {
        val prev = _lineProbes.value[lineIndex]
        val kbps = (liveBps / 1024L).coerceAtLeast(prev?.speedKbps ?: 0L)
        val label = when {
            kbps >= 1024L -> "%.1f MB/s".format(kbps / 1024.0)
            kbps > 0L -> "$kbps KB/s"
            else -> prev?.speedLabel?.takeIf { it.isNotBlank() && it != "不可用" } ?: ""
        }
        val next = (prev ?: StreamProbeResult(candidateId = lineIndex.toString())).copy(
            alive = true,
            speedKbps = kbps,
            speedLabel = label,
            error = null,
        )
        if (prev != next) {
            _lineProbes.value = _lineProbes.value + (lineIndex to next)
        }
    }

    private fun startDetailCandidateProbing(initialDetail: VodDetail) {
        if (initialDetail.playLines.isEmpty() || initialDetail.vodId.startsWith("ndshare::")) return
        detailProbeJob?.cancel()
        detailProbeJob = viewModelScope.launch {
            _lineProbing.value = true
            // 1) Immediately probe initial playLines
            runCatching { repo.probeDetailPlayLines(initialDetail, 0) }
                .onSuccess { map ->
                    if (_currentDetail.value?.vodId == initialDetail.vodId) {
                        _lineProbes.value = mergeProbesPreservingLiveConfirmed(_lineProbes.value, map)
                        refreshHealthySiteFlows()
                    }
                }
            // 2) Enrich with cross-site healthy backup lines when available, then probe full set
            val enriched = runCatching { repo.enrichCrossSitePlayLines(initialDetail) }.getOrDefault(initialDetail)
            if (enriched.playLines.size > initialDetail.playLines.size &&
                _currentDetail.value?.vodId == initialDetail.vodId
            ) {
                _currentDetail.value = enriched
                runCatching { repo.probeDetailPlayLines(enriched, 0) }
                    .onSuccess { fullMap ->
                        if (_currentDetail.value?.vodId == initialDetail.vodId) {
                            _lineProbes.value = mergeProbesPreservingLiveConfirmed(_lineProbes.value, fullMap)
                            refreshHealthySiteFlows()
                        }
                    }
            }
            _lineProbing.value = false
        }
    }

    fun openPlayer(detail: VodDetail, lineIndex: Int, episodeIndex: Int, startPositionMs: Long = 0L) {
        recordDetailSelection(detail, lineIndex, episodeIndex)
        activePlayerSessionSeq += 1L
        playerResolveJob?.cancel()
        // Synchronously reset resolve state BEFORE pushing the Player composable so Frame 0
        // can never observe a stale stream from a prior session and wipe pendingResumeMs.
        _playerResolve.value = PlayerResolveState(loading = true, resolveSeq = ++playerResolveSeq)
        pushOverlay(MobileOverlayRoute.Player(detail, lineIndex, episodeIndex, startPositionMs))
        // Mark followed series read if user starts watching it
        val norm = repo.normalizeTitle(detail.vodName)
        repo.store.findFollow(detail.vodName, norm)?.let {
            repo.store.markFollowRead(it.normKey, episodeIndex + 1)
            refreshHistoryAndFollowFlows()
        }
        resolveCurrentEpisode(detail, lineIndex, episodeIndex)
    }

    fun searchOtherSitesFromPlayer(title: String) {
        val clean = title.trim()
        dismissOverlay()
        if (clean.isNotEmpty()) {
            jumpToSearchFromCurrentTab(clean)
        }
    }

    fun openHistoryItem(item: WatchHistoryItem) {
        relayResolveJob?.cancel()
        _relayResolvingTitle.value = null

        // Tier 0 / Tier 1 (0 ms): Open Player immediately when cached or saved/synced episodeUrl exists
        val instantTarget = repo.tryResolveRelayInstant(item)
        if (instantTarget != null) {
            val detailWithPic = if (instantTarget.detail.vodPic.isBlank() && item.vodPic.isNotBlank()) {
                instantTarget.detail.copy(vodPic = item.vodPic)
            } else {
                instantTarget.detail
            }
            if (!instantTarget.needsBackgroundHydration) {
                _currentDetail.value = detailWithPic
                startDetailCandidateProbing(detailWithPic)
            } else {
                detailProbeJob?.cancel()
                _lineProbes.value = emptyMap()
                _lineProbing.value = false
            }
            openPlayer(
                detail = detailWithPic,
                lineIndex = instantTarget.lineIndex,
                episodeIndex = instantTarget.episodeIndex,
                startPositionMs = instantTarget.startPositionMs,
            )
            if (instantTarget.needsBackgroundHydration) {
                val sessionSeq = activePlayerSessionSeq
                relayResolveJob = viewModelScope.launch {
                    val fullDetail = kotlinx.coroutines.withTimeoutOrNull(12_000L) {
                        runCatching { repo.vodDetail(item.siteKey, item.vodId) }.getOrNull()
                    } ?: return@launch
                    if (fullDetail.playLines.isEmpty() || activePlayerSessionSeq != sessionSeq) return@launch
                    val hydrated = if (fullDetail.vodPic.isBlank() && item.vodPic.isNotBlank()) {
                        fullDetail.copy(vodPic = item.vodPic)
                    } else {
                        fullDetail
                    }
                    val curOverlay = _overlayRoute.value as? MobileOverlayRoute.Player ?: return@launch
                    if (curOverlay.detail.vodId == item.vodId && curOverlay.detail.siteKey == item.siteKey) {
                        val matchedLine = hydrated.playLines
                            .indexOfFirst { it.name == item.lineName && it.episodes.isNotEmpty() }
                            .takeIf { it >= 0 }
                            ?: item.lineIndex.coerceIn(0, hydrated.playLines.lastIndex)
                        val matchedEp = com.auv.core.MediaTitleNormalizer.findMatchingEpisodeIndex(
                            hydrated.playLines[matchedLine].episodes,
                            item.episodeIndex,
                            item.episodeName,
                        )
                        // Sync both overlay and live detail flow BEFORE probing so cross-site enrichment
                        // never overwrites hydrated lines with a stale 1-line placeholder.
                        _currentDetail.value = hydrated
                        _overlayRoute.value = curOverlay.copy(
                            detail = hydrated,
                            lineIndex = matchedLine,
                            episodeIndex = matchedEp,
                            hydrationSeq = curOverlay.hydrationSeq + 1,
                        )
                        lastPlayerResolveArgs = Triple(hydrated, matchedLine, matchedEp)
                        startDetailCandidateProbing(hydrated)
                    }
                }
            }
            return
        }

        // Tier 2 (0 ms navigation — ZERO blocking "正在打开..." modal on Home!):
        // Jump straight into Player with title/poster/episode metadata and resolve the source in-place.
        val placeholder = VodDetail(
            vodId = item.vodId,
            vodName = item.vodName,
            vodPic = item.vodPic,
            siteKey = item.siteKey,
            siteName = item.siteName,
            playLines = emptyList(),
        )
        playerResolveJob?.cancel()
        activePlayerSessionSeq += 1L
        val sessionSeq = activePlayerSessionSeq
        val seq = ++playerResolveSeq
        _playerResolve.value = PlayerResolveState(
            loading = true,
            resolveSeq = seq,
            stageHint = "正在定位续播片源...",
        )
        val alreadyOnSamePlayer = (_overlayRoute.value as? MobileOverlayRoute.Player)?.pendingHistoryItem?.id == item.id
        val nextRoute = MobileOverlayRoute.Player(
            detail = placeholder,
            lineIndex = 0,
            episodeIndex = 0,
            startPositionMs = item.positionMs,
            pendingEpisodeName = item.episodeName,
            hydrationSeq = 0,
            pendingHistoryItem = item,
        )
        if (alreadyOnSamePlayer) {
            _overlayRoute.value = nextRoute
        } else {
            pushOverlay(nextRoute)
        }

        relayResolveJob = viewModelScope.launch {
            runCatching { repo.resolveRelayPlayback(item) }
                .onSuccess { target ->
                    if (activePlayerSessionSeq != sessionSeq) return@onSuccess
                    val curOverlay = _overlayRoute.value as? MobileOverlayRoute.Player ?: return@onSuccess
                    val detailWithPic = if (target.detail.vodPic.isBlank() && item.vodPic.isNotBlank()) {
                        target.detail.copy(vodPic = item.vodPic)
                    } else {
                        target.detail
                    }
                    // Save resolved episodeUrl back to history (preserving exact positionMs) so next open is 0ms Tier 0/1
                    val resolvedLine = detailWithPic.playLines.getOrNull(target.lineIndex)
                    val resolvedEp = resolvedLine?.episodes?.getOrNull(target.episodeIndex)
                    if (resolvedLine != null && resolvedEp != null && resolvedEp.url.isNotBlank()) {
                        recordPlaybackProgress(
                            detail = detailWithPic,
                            lineIndex = target.lineIndex,
                            episodeIndex = target.episodeIndex,
                            positionMs = item.positionMs,
                            durationMs = item.durationMs,
                            triggerSync = false,
                        )
                    }
                    _currentDetail.value = detailWithPic
                    _overlayRoute.value = curOverlay.copy(
                        detail = detailWithPic,
                        lineIndex = target.lineIndex,
                        episodeIndex = target.episodeIndex,
                        startPositionMs = target.startPositionMs,
                        pendingEpisodeName = resolvedEp?.name ?: item.episodeName,
                        hydrationSeq = curOverlay.hydrationSeq + 1,
                        pendingHistoryItem = null,
                    )
                    startDetailCandidateProbing(detailWithPic)
                    resolveCurrentEpisode(detailWithPic, target.lineIndex, target.episodeIndex)
                }
                .onFailure {
                    if (it !is CancellationException && activePlayerSessionSeq == sessionSeq) {
                        _playerResolve.value = PlayerResolveState(
                            loading = false,
                            error = friendlyError(it, "未找到可用的续播片源，可搜索其他源继续观看"),
                            resolveSeq = seq,
                        )
                    }
                }
        }
    }

    private var playerResolveJob: Job? = null
    private var playerResolveSeq: Long = 0L
    private var lastPlayerResolveArgs: Triple<VodDetail, Int, Int>? = null

    fun resolveCurrentEpisode(detail: VodDetail, lineIndex: Int, episodeIndex: Int) {
        val line = detail.playLines.getOrNull(lineIndex) ?: return
        val ep = line.episodes.getOrNull(episodeIndex) ?: return
        recordDetailSelection(detail, lineIndex, episodeIndex)
        val effectiveSiteKey = line.siteKey.ifBlank { detail.siteKey }
        val preferRaw = !line.name.contains("普画") && !ep.url.contains(":hls:")
        val prevEpisodeUrl = activePlayingEpisodeUrl
        if (!prevEpisodeUrl.isNullOrBlank() && prevEpisodeUrl != ep.url) {
            releaseNetdiskTempAsync(prevEpisodeUrl)
        }
        activePlayingEpisodeUrl = ep.url
        OfflineCacheController.setActivePlayerEpisodeUrl(ep.url)
        lastPlayerResolveArgs = Triple(detail, lineIndex, episodeIndex)
        playerResolveJob?.cancel()
        val seq = ++playerResolveSeq
        val sourceKind = AuvAnalytics.classifyVodSourceKind(ep.url, line.cloudProvider, ep.netdiskType)
        _playerResolve.value = PlayerResolveState(loading = true, resolveSeq = seq)
        playerResolveJob = viewModelScope.launch {
            suspend fun tryRefreshAndRetryOnExpiredToken(firstError: Throwable): ResolvedStream? {
                if (!NetdiskSyncErrorFormatter.isShareDeadOrExpiredError(firstError)) return null
                if (detail.siteKey.isBlank() || detail.vodId.isBlank()) return null
                _playerResolve.value = PlayerResolveState(
                    loading = true,
                    stageHint = "分享链接已更新，正在自动刷新...",
                    resolveSeq = seq,
                )
                val freshDetail = runCatching {
                    repo.vodDetail(detail.siteKey, detail.vodId, forceRefresh = true)
                }.getOrNull() ?: return null
                if (freshDetail.playLines.isEmpty()) return null
                _currentDetail.value = freshDetail
                val curProvider = line.cloudProvider?.takeIf { it.isNotBlank() }
                    ?: ep.netdiskType?.takeIf { it.isNotBlank() }
                val targetLineIdx = freshDetail.playLines.indexOfFirst { it.name == line.name }
                    .takeIf { it >= 0 }
                    ?: if (curProvider != null) {
                        freshDetail.playLines.indexOfFirst { cand ->
                            val candProv = cand.cloudProvider?.takeIf { it.isNotBlank() }
                                ?: cand.episodes.firstOrNull()?.netdiskType?.takeIf { it.isNotBlank() }
                            val candRaw = !cand.name.contains("普画") &&
                                !(cand.episodes.firstOrNull()?.url?.contains(":hls:") == true)
                            candProv.equals(curProvider, ignoreCase = true) && candRaw == preferRaw
                        }
                    } else {
                        -1
                    }
                    .takeIf { it >= 0 }
                    ?: lineIndex.takeIf { it in freshDetail.playLines.indices }
                    ?: return null
                val targetLine = freshDetail.playLines[targetLineIdx]
                val targetEpIdx = MediaTitleNormalizer.findMatchingEpisodeIndex(
                    targetLine.episodes,
                    episodeIndex,
                    ep.name,
                )
                val freshEp = targetLine.episodes.getOrNull(targetEpIdx) ?: return null
                if (freshEp.url.isBlank() || freshEp.url == ep.url) return null
                recordDetailSelection(freshDetail, targetLineIdx, targetEpIdx)
                val curOverlay = _overlayRoute.value
                if (curOverlay is MobileOverlayRoute.Player &&
                    curOverlay.detail.siteKey == freshDetail.siteKey &&
                    curOverlay.detail.vodId == freshDetail.vodId
                ) {
                    _overlayRoute.value = curOverlay.copy(
                        detail = freshDetail,
                        lineIndex = targetLineIdx,
                        episodeIndex = targetEpIdx,
                        hydrationSeq = curOverlay.hydrationSeq + 1,
                    )
                }
                val freshSiteKey = targetLine.siteKey.ifBlank { freshDetail.siteKey }
                val freshPreferRaw = !targetLine.name.contains("普画") && !freshEp.url.contains(":hls:")
                val freshFlag = freshEp.headers["X-Auv-Play-Flag"]
                    ?.takeIf { it.isNotBlank() }
                    ?: targetLine.name.substringAfter(" · ", targetLine.name).trim()
                activePlayingEpisodeUrl = freshEp.url
                return repo.resolvePlayableStream(freshEp.url, freshSiteKey, freshPreferRaw, playFlag = freshFlag)
            }

            try {
                val playFlag = ep.headers["X-Auv-Play-Flag"]
                    ?.takeIf { it.isNotBlank() }
                    ?: line.name.substringAfter(" · ", line.name).trim()
                val stream = try {
                    repo.resolvePlayableStream(ep.url, effectiveSiteKey, preferRaw, playFlag = playFlag)
                } catch (firstErr: Throwable) {
                    if (firstErr is CancellationException || firstErr is NativeCoreException.AuthRequired) {
                        throw firstErr
                    }
                    tryRefreshAndRetryOnExpiredToken(firstErr) ?: throw firstErr
                }
                _playerResolve.value = PlayerResolveState(loading = false, stream = stream, resolveSeq = seq)
            } catch (e: NativeCoreException.AuthRequired) {
                AuvAnalytics.track(
                    "vod_play_failed",
                    mapOf("source_kind" to sourceKind, "core_mode" to "exoplayer", "error_kind" to "auth_required"),
                )
                _playerResolve.value = PlayerResolveState(
                    loading = false,
                    error = e.reason,
                    authProvider = e.provider,
                    resolveSeq = seq,
                )
            } catch (e: NativeCoreException.ShareDead) {
                val friendly = NetdiskSyncErrorFormatter.humanizePlaybackError(e.reason)
                AuvAnalytics.track(
                    "vod_play_failed",
                    mapOf(
                        "source_kind" to sourceKind,
                        "core_mode" to "exoplayer",
                        "error_kind" to AuvAnalytics.classifyErrorKind(friendly),
                    ),
                )
                _playerResolve.value = PlayerResolveState(
                    loading = false,
                    error = friendly,
                    resolveSeq = seq,
                )
            } catch (e: NativeCoreException.Failure) {
                val friendly = NetdiskSyncErrorFormatter.humanizePlaybackError(e.reason)
                AuvAnalytics.track(
                    "vod_play_failed",
                    mapOf(
                        "source_kind" to sourceKind,
                        "core_mode" to "exoplayer",
                        "error_kind" to AuvAnalytics.classifyErrorKind(friendly),
                    ),
                )
                _playerResolve.value = PlayerResolveState(
                    loading = false,
                    error = friendly,
                    resolveSeq = seq,
                )
            } catch (t: Throwable) {
                if (t is CancellationException) throw t
                val msg = NetdiskSyncErrorFormatter.humanizePlaybackError(t.message, "解析播放流失败")
                AuvAnalytics.track(
                    "vod_play_failed",
                    mapOf(
                        "source_kind" to sourceKind,
                        "core_mode" to "exoplayer",
                        "error_kind" to AuvAnalytics.classifyErrorKind(msg),
                    ),
                )
                _playerResolve.value = PlayerResolveState(
                    loading = false,
                    error = msg,
                    resolveSeq = seq,
                )
            }
        }
    }

    fun onPlayerExited(episodeUrl: String? = null) {
        playerResolveJob?.cancel()
        _playerResolve.value = PlayerResolveState()
        val tracked = activePlayingEpisodeUrl
        activePlayingEpisodeUrl = null
        OfflineCacheController.setActivePlayerEpisodeUrl(null)
        if (releasedPlayerSessionSeq == activePlayerSessionSeq && tracked == null) {
            return
        }
        releasedPlayerSessionSeq = activePlayerSessionSeq
        val targetUrl = episodeUrl?.takeIf { it.isNotBlank() } ?: tracked
        releaseNetdiskTempAsync(targetUrl)
    }

    private fun releaseNetdiskTempForActiveEpisode() {
        val tracked = activePlayingEpisodeUrl
        activePlayingEpisodeUrl = null
        OfflineCacheController.setActivePlayerEpisodeUrl(null)
        if (releasedPlayerSessionSeq == activePlayerSessionSeq && tracked == null) {
            return
        }
        releasedPlayerSessionSeq = activePlayerSessionSeq
        releaseNetdiskTempAsync(tracked)
    }

    // --- Offline Encrypted Cache Actions ---

    fun openOfflineCacheManager() {
        OfflineCacheController.refreshStorageStats()
        if (_overlayRoute.value != MobileOverlayRoute.OfflineCache) {
            pushOverlay(MobileOverlayRoute.OfflineCache)
        }
    }

    fun openWebView(title: String, embedUrl: String, externalUrl: String = embedUrl) {
        pushOverlay(MobileOverlayRoute.WebView(title = title, url = embedUrl, externalUrl = externalUrl))
    }

    fun enqueueOfflineCache(
        detail: VodDetail,
        lineIndex: Int,
        episodeIndices: List<Int>,
        includeDanmaku: Boolean,
    ): Int {
        val added = OfflineCacheController.enqueue(
            OfflineCacheEnqueueRequest(
                detail = detail,
                lineIndex = lineIndex,
                episodeIndices = episodeIndices,
                includeDanmaku = includeDanmaku,
            ),
        )
        if (added > 0) {
            AuvAnalytics.track(
                "offline_cache_enqueued",
                mapOf("count" to added.toString(), "danmaku" to includeDanmaku.toString()),
            )
            showToast("已加入缓存队列（共 $added 集）")
        } else {
            showToast("所选剧集均已在缓存列表")
        }
        return added
    }

    fun pauseOfflineCache(entryId: String) = OfflineCacheController.pauseEntry(entryId)
    fun resumeOfflineCache(entryId: String) = OfflineCacheController.resumeEntry(entryId)
    fun pauseAllOfflineCaches() = OfflineCacheController.pauseAll()
    fun resumeAllOfflineCaches() = OfflineCacheController.resumeAll()

    fun deleteOfflineCacheEntries(entryIds: Set<String>) {
        if (entryIds.isEmpty()) return
        OfflineCacheController.deleteEntries(entryIds)
        showToast("已删除 ${entryIds.size} 集离线缓存")
    }

    fun deleteOfflineCacheSeries(seriesKey: String) {
        OfflineCacheController.deleteSeries(seriesKey)
        showToast("已删除该剧集离线缓存")
    }

    fun setOfflineWifiOnly(enabled: Boolean) {
        OfflineCacheController.setWifiOnly(enabled)
        showToast(if (enabled) "已开启仅 Wi-Fi 缓存" else "已允许使用移动网络缓存")
    }

    fun loadOfflineDanmaku(entryId: String) = OfflineCacheController.loadOfflineDanmaku(entryId)
    fun loadOfflineCoverBytes(entryId: String) = OfflineCacheController.loadOfflineCoverBytes(entryId)

    fun updateOfflineWatchProgress(entryId: String, positionMs: Long, durationMs: Long) {
        OfflineCacheController.updateOfflineWatchProgress(entryId, positionMs, durationMs)
    }

    fun openOfflineSeriesDetail(entry: OfflineCacheEntry) {
        val siteKey = entry.siteKey.trim()
        val vodId = entry.vodId.trim()
        if (siteKey.isNotBlank() && vodId.startsWith("ndshare::")) {
            val rest = vodId.removePrefix("ndshare::")
            val colonIdx = rest.indexOf(':')
            if (colonIdx > 0 && colonIdx + 1 < rest.length) {
                val provider = rest.substring(0, colonIdx)
                val shareUrl = rest.substring(colonIdx + 1)
                openAggregatePanShare(provider, shareUrl, entry.vodName, siteKey, entry.siteName)
                return
            }
        }
        val siteAvailable = siteKey.isNotBlank() && findSiteByKey(siteKey) != null
        if (siteAvailable && vodId.isNotBlank() && !vodId.startsWith("offline::")) {
            pushOverlay(MobileOverlayRoute.Detail(siteKey, vodId, entry.vodName))
            loadDetail(siteKey, vodId, fallbackPic = entry.vodPic)
            return
        }
        val cleanTitle = MediaTitleNormalizer.normalizeTitle(entry.vodName).ifBlank { entry.vodName }
        if (cleanTitle.isNotBlank()) {
            searchOtherSitesFromPlayer(cleanTitle)
        } else {
            showToast("暂无关联的剧集详情")
        }
    }

    fun openOfflineCachedEpisode(entry: OfflineCacheEntry) {
        if (entry.status != OfflineCacheStatus.COMPLETED) {
            showToast("该集尚未缓存完成")
            return
        }
        val seriesEpisodes = offlineCacheEntries.value
            .filter { it.seriesKey == entry.seriesKey && it.status == OfflineCacheStatus.COMPLETED }
            .sortedWith(compareBy<OfflineCacheEntry> { it.episodeIndex }.thenBy { it.createdAtMs })
            .ifEmpty { listOf(entry) }
        val targetIdx = seriesEpisodes.indexOfFirst { it.entryId == entry.entryId }.coerceAtLeast(0)
        val syntheticLine = VodPlayLine(
            name = "本地离线",
            episodes = seriesEpisodes.map { ep ->
                VodEpisode(
                    name = ep.episodeName,
                    url = ep.entryId,
                    subLabel = OfflineCacheFormatting.formatBytes(ep.totalBytes),
                )
            },
            siteKey = entry.siteKey,
            siteName = "本地离线",
        )
        val syntheticDetail = VodDetail(
            vodId = "offline::${entry.seriesKey}",
            vodName = entry.vodName,
            vodPic = entry.vodPic,
            vodYear = entry.vodYear,
            vodRemarks = "已缓存 ${seriesEpisodes.size} 集",
            siteKey = "offline",
            siteName = "本地离线",
            playLines = listOf(syntheticLine),
        )
        playerResolveJob?.cancel()
        activePlayerSessionSeq += 1L
        _playerResolve.value = PlayerResolveState()
        pushOverlay(
            MobileOverlayRoute.Player(
                detail = syntheticDetail,
                lineIndex = 0,
                episodeIndex = targetIdx,
                startPositionMs = entry.lastPositionMs,
                pendingEpisodeName = entry.episodeName,
                offlineEntryId = entry.entryId,
            ),
        )
    }

    private fun releaseNetdiskTempAsync(episodeUrl: String?) {
        repo.releaseNetdiskTempForEpisode(episodeUrl)
    }

    private fun retryPlayerAfterCloudLogin(loggedInProvider: String?) {
        val playerRoute = _overlayRoute.value as? MobileOverlayRoute.Player ?: return
        val currentResolve = _playerResolve.value
        val neededProvider = NetdiskProviderResolver.canonicalKey(currentResolve.authProvider)
        val gotProvider = NetdiskProviderResolver.canonicalKey(loggedInProvider)
        if (currentResolve.stream != null && currentResolve.error == null && neededProvider.isBlank()) {
            return
        }
        if (neededProvider.isNotBlank() && gotProvider.isNotBlank() && neededProvider != gotProvider) {
            return
        }
        val (detail, lineIdx, epIdx) = lastPlayerResolveArgs
            ?: Triple(playerRoute.detail, playerRoute.lineIndex, playerRoute.episodeIndex)
        resolveCurrentEpisode(detail, lineIdx, epIdx)
    }

    fun recordPlaybackProgress(
        detail: VodDetail,
        lineIndex: Int,
        episodeIndex: Int,
        positionMs: Long,
        durationMs: Long,
        triggerSync: Boolean = false,
    ) {
        val line = detail.playLines.getOrNull(lineIndex) ?: return
        val ep = line.episodes.getOrNull(episodeIndex) ?: return
        val effectiveLineSiteKey = line.siteKey.ifBlank { detail.siteKey }
        val detailOwnerSiteKey = detail.siteKey.ifBlank { effectiveLineSiteKey }
        val effectiveSiteName = detail.siteName.ifBlank { line.siteName }
        val norm = repo.normalizeTitle(detail.vodName)
        repo.store.upsertWatchHistory(
            WatchHistoryItem(
                id = "${detailOwnerSiteKey}::${detail.vodId}",
                vodId = detail.vodId,
                vodName = detail.vodName,
                vodPic = detail.vodPic,
                siteKey = detailOwnerSiteKey,
                siteName = effectiveSiteName,
                lineIndex = lineIndex,
                lineName = line.name,
                episodeIndex = episodeIndex,
                episodeName = ep.name,
                episodeUrl = ep.url,
                lineSiteKey = effectiveLineSiteKey,
                positionMs = positionMs,
                durationMs = durationMs,
                updatedAtMs = System.currentTimeMillis(),
                normKey = norm,
            ),
        )
        repo.store.syncDirty = true
        _history.value = repo.store.loadWatchHistory()
        if (triggerSync) {
            scheduleDebouncedSyncPush()
        }
    }

    fun onPlayerPausedOrSwitched() {
        scheduleDebouncedSyncPush()
    }

    // --- Series Follow & Update Reminders ---

    fun toggleFollow(detail: VodDetail): Boolean {
        val nowFollowed = repo.toggleFollowSeries(detail)
        refreshHistoryAndFollowFlows()
        if (nowFollowed) {
            FollowUpdateWorker.schedulePeriodic(getApplication())
            showToast("已加入追更列表，更新正片时自动提醒")
        } else {
            showToast("已取消追更")
        }
        scheduleDebouncedSyncPush()
        return nowFollowed
    }

    fun checkFollowedSeriesSilently() {
        viewModelScope.launch {
            runCatching { repo.checkFollowedUpdates(maxSitesPerItem = 4) }
                .onSuccess { updated ->
                    refreshHistoryAndFollowFlows()
                    if (updated.isNotEmpty()) {
                        scheduleDebouncedSyncPush()
                    }
                }
        }
    }

    fun openFollowedSeries(follow: FollowedSeriesItem) {
        if (follow.hasUnreadUpdate) {
            jumpToFollowedLatestEpisode(follow)
            return
        }
        val siteKey = follow.lastBestSiteKey.orEmpty()
        val vodId = follow.lastBestVodId.orEmpty()
        val siteAlive = siteKey.isNotBlank() && _healthySites.value.any { it.site.key == siteKey }
        if (siteAlive && vodId.isNotBlank()) {
            _overlayRoute.value = MobileOverlayRoute.Detail(siteKey, vodId, follow.title)
            loadDetail(siteKey, vodId)
        } else {
            jumpToFollowedLatestEpisode(follow)
        }
    }

    fun jumpToFollowedLatestEpisode(follow: FollowedSeriesItem) {
        viewModelScope.launch {
            _relayResolvingTitle.value = follow.title
            val target = runCatching { repo.resolveFollowToLatestEpisode(follow) }.getOrNull()
            _relayResolvingTitle.value = null
            refreshHistoryAndFollowFlows()
            if (target != null) {
                startDetailCandidateProbing(target.detail)
                openPlayer(
                    detail = target.detail,
                    lineIndex = target.lineIndex,
                    episodeIndex = target.episodeIndex,
                    startPositionMs = 0L,
                )
                scheduleDebouncedSyncPush()
            } else {
                jumpToSearchFromCurrentTab(follow.title)
            }
        }
    }

    fun openFollowFromNotification(normKey: String) {
        val match = repo.store.loadFollows().firstOrNull { it.normKey == normKey } ?: return
        jumpToFollowedLatestEpisode(match)
    }

    fun dismissFollowUpdateAlert(normKey: String) {
        repo.store.dismissFollowAlert(normKey)
        repo.store.syncDirty = true
        refreshHistoryAndFollowFlows()
        scheduleDebouncedSyncPush()
    }

    // --- Personal Netdisk Multi-Device Sync Lifecycle ---

    fun selectSyncDrive(provider: String) {
        cancelPairingOperations()
        _pairingSession.value = null
        _showCodeModalOpen.value = false
        repo.selectSyncDrive(provider)
        refreshSyncFlows()
        val label = SyncDriveProvider.fromKey(provider)?.displayName ?: provider
        showToast("已选择「$label」作为同步网盘")
    }

    fun setSyncSourcesEnabled(enabled: Boolean) {
        repo.store.syncSourcesEnabled = enabled
        _syncSourcesEnabled.value = enabled
        if (enabled) {
            syncNow(silent = true)
        }
    }

    fun cancelPairingOperations() {
        generatePairJob?.cancel()
        generatePairJob = null
        claimPairJob?.cancel()
        claimPairJob = null
        pairingPollJob?.cancel()
        pairingPollJob = null
        _createPairError.value = null
        _claimPairError.value = null
        _syncBusy.value = false
    }

    fun clearClaimError() {
        _claimPairError.value = null
    }

    fun openShowCodeModal() {
        _showCodeModalOpen.value = true
        val currentSession = _pairingSession.value
        val valid = currentSession != null && SyncClockAnchor.remainingSeconds(currentSession.expiresAtMs) > 0L
        if (!valid) {
            generatePairingCode()
        }
    }

    fun generatePairingCode() {
        generatePairJob?.cancel()
        claimPairJob?.cancel()
        claimPairJob = null
        pairingPollJob?.cancel()
        pairingPollJob = null
        _showCodeModalOpen.value = true
        _pairingSession.value = null
        _createPairError.value = null
        _syncBusy.value = true
        val job = viewModelScope.launch {
            val thisJob = coroutineContext[Job]
            try {
                val session = repo.createPairingCode()
                if (generatePairJob == thisJob) {
                    _pairingSession.value = session
                    _createPairError.value = null
                    refreshSyncFlows()
                    refreshHistoryAndFollowFlows()
                    startPairingSessionWatcher(session)
                }
            } catch (ce: CancellationException) {
                throw ce
            } catch (t: Throwable) {
                if (generatePairJob == thisJob) {
                    _createPairError.value = friendlyError(t, "获取匹配码失败，请检查网盘登录状态或网络后重试")
                }
            } finally {
                if (generatePairJob == thisJob) {
                    _syncBusy.value = false
                    generatePairJob = null
                }
            }
        }
        generatePairJob = job
    }

    private fun startPairingSessionWatcher(session: PairingCodeSession) {
        pairingPollJob?.cancel()
        pairingPollJob = viewModelScope.launch {
            while (_pairingSession.value?.code == session.code) {
                if (SyncClockAnchor.remainingSeconds(session.expiresAtMs) <= 0L) {
                    break
                }
                delay(3000L)
                if (_pairingSession.value?.code != session.code) break
                val outcome = runCatching { repo.pollPairingStatus(session.code, session.groupId) }.getOrNull()
                    ?: continue
                val (poll, summary) = outcome
                if (poll.claimed) {
                    if (_pairingSession.value?.code == session.code) {
                        AuvAnalytics.track(
                            "sync_device_paired",
                            mapOf("provider" to (repo.store.syncDriveProvider ?: "unknown"), "mode" to "create"),
                        )
                        _pairingSession.value = null
                        _showCodeModalOpen.value = false
                        _createPairError.value = null
                        refreshSyncFlows()
                        if (summary != null) {
                            applySyncSummaryToUi(
                                summary = summary,
                                silent = false,
                                toastOverride = "新设备已关联，数据已自动同步",
                            )
                        } else {
                            showToast("新设备已关联，数据已自动同步")
                        }
                    }
                    break
                } else if (poll.expired) {
                    if (_pairingSession.value?.code == session.code) {
                        _pairingSession.value = session.copy(expiresAtMs = System.currentTimeMillis() - 1_000L)
                    }
                    break
                } else if (poll.devices.isNotEmpty()) {
                    refreshSyncFlows()
                }
            }
        }
    }

    fun dismissPairingSession() {
        cancelPairingOperations()
        _pairingSession.value = null
        _showCodeModalOpen.value = false
        refreshSyncFlows()
    }

    fun claimPairingCode(
        code: String,
        onCompleted: (() -> Unit)? = null,
        onFailed: (() -> Unit)? = null,
    ) {
        val digits = code.filter { it.isDigit() }
        if (digits.length != 6) {
            _claimPairError.value = "请输入完整的 6 位数字匹配码"
            return
        }
        generatePairJob?.cancel()
        generatePairJob = null
        claimPairJob?.cancel()
        _createPairError.value = null
        _claimPairError.value = null
        _syncBusy.value = true
        val job = viewModelScope.launch {
            val thisJob = coroutineContext[Job]
            try {
                val outcome = repo.claimPairingCode(digits, overwriteOnConflict = false)
                if (claimPairJob == thisJob) {
                    when (outcome) {
                        is ClaimPairingOutcome.Paired -> {
                            AuvAnalytics.track(
                                "sync_device_paired",
                                mapOf("provider" to (repo.store.syncDriveProvider ?: "unknown"), "mode" to "claim"),
                            )
                            refreshSyncFlows()
                            onCompleted?.invoke()
                            applySyncSummaryToUi(
                                summary = outcome.summary,
                                silent = false,
                                toastOverride = "设备关联成功，数据已自动同步",
                            )
                        }
                        is ClaimPairingOutcome.RequiresOverwriteConfirm -> {
                            onCompleted?.invoke()
                            _pendingPairingOverwrite.value = outcome.pending
                        }
                    }
                }
            } catch (ce: CancellationException) {
                throw ce
            } catch (t: Throwable) {
                if (claimPairJob == thisJob) {
                    val errMsg = friendlyError(t, "匹配码无效或已过期，请核对后重试")
                    _claimPairError.value = errMsg
                    onFailed?.invoke()
                }
            } finally {
                if (claimPairJob == thisJob) {
                    _syncBusy.value = false
                    claimPairJob = null
                }
            }
        }
        claimPairJob = job
    }

    fun cancelPairingOverwrite() {
        _pendingPairingOverwrite.value = null
    }

    fun confirmPairingOverwrite() {
        val pending = _pendingPairingOverwrite.value ?: return
        _pendingPairingOverwrite.value = null
        viewModelScope.launch {
            _syncBusy.value = true
            runCatching { repo.claimPairingCode(pending.code, overwriteOnConflict = true) }
                .onSuccess { outcome ->
                    if (outcome is ClaimPairingOutcome.Paired) {
                        AuvAnalytics.track(
                            "sync_device_paired",
                            mapOf("provider" to (repo.store.syncDriveProvider ?: "unknown"), "mode" to "claim"),
                        )
                        val summary = outcome.summary
                        cancelLiveLoad()
                        _subscription.value = null
                        _multiRepos.value = emptyList()
                        _liveSources.value = emptyList()
                        _liveGroups.value = emptyList()
                        _activeLiveGroupIdx.value = 0
                        _activeLiveChannel.value = null
                        activeLoadedLiveSourceUrl = null
                        _activeSiteKey.value = "__douban__"
                        refreshSyncFlows()
                        if (summary.vodUrlToReload == null) {
                            refreshHealthySiteFlows()
                            loadHome("__douban__", forceRefresh = true)
                        }
                        applySyncSummaryToUi(
                            summary = summary,
                            silent = false,
                            toastOverride = "已覆盖本机并完成设备关联",
                        )
                    }
                }
                .onFailure {
                    showToast(friendlyError(it, "覆盖关联失败，请稍后重试"))
                }
            _syncBusy.value = false
        }
    }

    fun removeLinkedDevice(deviceId: String) {
        if (_removingDeviceId.value != null) return
        viewModelScope.launch {
            _removingDeviceId.value = deviceId
            runCatching { repo.removeDevice(deviceId) }
                .onSuccess {
                    refreshSyncFlows()
                    showToast("已取消关联该设备")
                }
                .onFailure {
                    showToast(friendlyError(it, "取消关联失败，请稍后重试"))
                }
            _removingDeviceId.value = null
        }
    }

    fun syncNow(silent: Boolean = false) {
        viewModelScope.launch {
            if (!silent) _syncBusy.value = true
            runCatching { repo.syncNow(forcePush = !silent) }
                .onSuccess { summary ->
                    refreshSyncFlows()
                    if (summary != null) {
                        applySyncSummaryToUi(summary, silent = silent)
                    } else if (!silent) {
                        showToast("请先在「我的设备」选择网盘并关联设备")
                    }
                }
                .onFailure {
                    val provider = repo.getSyncStatus().syncDriveProvider
                    if (silent) {
                        repo.reportSyncFailure(it, provider, force = false)
                    } else {
                        showToast(NetdiskSyncErrorFormatter.classify(it, provider).message)
                    }
                }
            if (!silent) _syncBusy.value = false
        }
    }

    fun disconnectSync() {
        cancelPairingOperations()
        repo.disconnectSync(clearDriveSelection = false)
        _pairingSession.value = null
        _showCodeModalOpen.value = false
        refreshSyncFlows()
        showToast("已断开本机设备关联，本地数据已保留")
    }

    private fun applySyncSummaryToUi(
        summary: SyncApplySummary,
        silent: Boolean,
        toastOverride: String? = null,
    ) {
        if (summary.removedFromGroup) {
            refreshSyncFlows()
            if (!silent) {
                showToast("本机已从设备组移除，本地数据已保留")
            }
            return
        }
        refreshHistoryAndFollowFlows()
        summary.vodUrlToReload?.let { applyVodSubscription(it, fromSync = true) }
        summary.liveUrlToReload?.let { applyLiveSubscription(it, fromSync = true) }
        if (_follows.value.isNotEmpty()) {
            FollowUpdateWorker.schedulePeriodic(getApplication())
            checkFollowedSeriesSilently()
        }
        if (!silent) {
            showToast(
                toastOverride
                    ?: "多端同步完成（历史 ${summary.historyCount} 条 · 追更 ${summary.followCount} 部）",
            )
        }
    }

    fun onAppForegrounded() {
        repo.setAppInBackground(false)
        viewModelScope.launch {
            runCatching { repo.syncPullAndMergeIfDue(force = false) }
                .getOrNull()
                ?.let { applySyncSummaryToUi(it, silent = true) }
            refreshSyncFlows()
        }
    }

    fun onAppBackgrounded() {
        repo.setAppInBackground(true)
        syncPushDebounceJob?.cancel()
        viewModelScope.launch {
            repo.syncPushQuietly(suppressTransientErrors = true)
            refreshSyncFlows()
        }
    }

    fun scheduleDebouncedSyncPush() {
        repo.store.syncDirty = true
        if (!repo.getSyncStatus().isLinked) return
        syncPushDebounceJob?.cancel()
        syncPushDebounceJob = viewModelScope.launch {
            delay(1500L)
            repo.syncPushQuietly()
            refreshSyncFlows()
        }
    }

    // --- Cloud auth & files ---

    fun startCloudQr(provider: String, autoSelectAsSyncDrive: Boolean = false) {
        qrPollJob?.cancel()
        qrAutoSelectForRefresh = autoSelectAsSyncDrive
        pendingAutoSelectSyncDrive = if (autoSelectAsSyncDrive) provider else null
        _qrProvider.value = provider
        _qrPollState.value = "loading"
        _qrStatusText.value = "正在生成二维码…"
        viewModelScope.launch {
            runCatching { repo.cloudQrStart(provider) }
                .onSuccess { session ->
                    _qrSession.value = session
                    _qrPollState.value = "pending"
                    _qrStatusText.value = session.hint
                    startQrPolling(session)
                }
                .onFailure {
                    pendingAutoSelectSyncDrive = null
                    _qrPollState.value = "error"
                    _qrStatusText.value = friendlyError(it, "获取二维码失败")
                    if (_qrSession.value == null) {
                        showToast(_qrStatusText.value)
                    }
                }
        }
    }

    fun refreshCloudQr() {
        val prov = _qrProvider.value.ifBlank { _qrSession.value?.provider.orEmpty() }
        if (prov.isNotBlank()) {
            startCloudQr(prov, autoSelectAsSyncDrive = qrAutoSelectForRefresh)
        }
    }

    private fun startQrPolling(session: CloudQrSession) {
        qrPollJob = viewModelScope.launch {
            repeat(120) {
                delay(1500)
                val res: CloudQrPollResult = runCatching { repo.cloudQrPoll(session) }.getOrNull() ?: return@repeat
                when (res.status) {
                    "scanned" -> {
                        _qrPollState.value = "scanned"
                        _qrStatusText.value = "扫码成功，请在手机端点击确认登录"
                    }
                    "confirmed" -> {
                        _qrPollState.value = "confirmed"
                        _qrStatusText.value = res.message.ifBlank { "登录成功" }
                        val autoProv = pendingAutoSelectSyncDrive
                        pendingAutoSelectSyncDrive = null
                        val sessionProv = session.provider?.trim()?.lowercase()
                        val loggedInProv = NetdiskProviderResolver.canonicalKey(
                            sessionProv?.takeIf { it.isNotBlank() } ?: autoProv ?: _qrProvider.value,
                        ).ifBlank { "unknown" }
                        AuvAnalytics.track("netdisk_login_completed", mapOf("provider" to loggedInProv))
                        if (!autoProv.isNullOrBlank() && (sessionProv.isNullOrBlank() || sessionProv == autoProv)) {
                            repo.selectSyncDrive(autoProv)
                        }
                        refreshSyncFlows()
                        delay(700L)
                        _qrSession.value = null
                        _qrPollState.value = "pending"
                        _qrStatusText.value = ""
                        if (!autoProv.isNullOrBlank() && (sessionProv.isNullOrBlank() || sessionProv == autoProv)) {
                            val name = SyncDriveProvider.fromKey(autoProv)?.displayName ?: "网盘"
                            showToast("已登录「$name」并设为同步网盘")
                        } else {
                            showToast(res.message.ifBlank { "登录成功" })
                        }
                        retryPlayerAfterCloudLogin(sessionProv)
                        return@launch
                    }
                    "expired" -> {
                        _qrPollState.value = "expired"
                        _qrStatusText.value = "二维码已过期，请点击刷新"
                        return@launch
                    }
                    "error" -> {
                        _qrPollState.value = "error"
                        _qrStatusText.value = res.message.ifBlank { "登录失败，请重试" }
                        return@launch
                    }
                    else -> {
                        if (_qrPollState.value != "scanned") {
                            _qrPollState.value = "pending"
                            _qrStatusText.value = res.message.ifBlank { session.hint }
                        }
                    }
                }
            }
            _qrPollState.value = "expired"
            _qrStatusText.value = "二维码已过期，请点击刷新"
        }
    }

    fun cancelCloudQr() {
        qrPollJob?.cancel()
        pendingAutoSelectSyncDrive = null
        _qrSession.value = null
        _qrProvider.value = ""
        _qrPollState.value = "pending"
        _qrStatusText.value = ""
    }

    fun loginPan123(
        passport: String,
        password: String,
        autoSelectAsSyncDrive: Boolean = false,
        onSuccess: () -> Unit = {},
    ) {
        val cleanPassport = passport.trim()
        if (cleanPassport.isEmpty() || password.isEmpty()) {
            _pan123LoginError.value = "请输入 123 云盘账号和密码"
            return
        }
        viewModelScope.launch {
            _pan123LoginBusy.value = true
            _pan123LoginError.value = null
            runCatching { repo.cloudPan123Login(cleanPassport, password) }
                .onSuccess {
                    AuvAnalytics.track("netdisk_login_completed", mapOf("provider" to SyncDriveProvider.PAN123.key))
                    if (autoSelectAsSyncDrive) {
                        repo.selectSyncDrive(SyncDriveProvider.PAN123.key)
                    }
                    refreshSyncFlows()
                    showToast(
                        if (autoSelectAsSyncDrive) "已登录「123 云盘」并设为同步网盘" else "123 云盘登录成功",
                    )
                    retryPlayerAfterCloudLogin(SyncDriveProvider.PAN123.key)
                    onSuccess()
                }
                .onFailure {
                    _pan123LoginError.value = friendlyError(it, "123 云盘登录失败，请检查账号密码")
                }
            _pan123LoginBusy.value = false
        }
    }

    fun clearPan123LoginError() {
        _pan123LoginError.value = null
    }

    fun saveCloudCredentials(creds: CloudCredentials) {
        repo.saveCredentials(creds)
        refreshSyncFlows()
        showToast("网盘凭证已保存")
        retryPlayerAfterCloudLogin(null)
    }

    fun logoutCloudProvider(provider: SyncDriveProvider) {
        val cur = repo.getCredentials()
        val next = when (provider) {
            SyncDriveProvider.QUARK -> cur.copy(quarkCookie = "", quarkNickname = null)
            SyncDriveProvider.UC -> cur.copy(ucCookie = "", ucNickname = null)
            SyncDriveProvider.ALI -> cur.copy(aliRefreshToken = "", aliNickname = null)
            SyncDriveProvider.BAIDU -> cur.copy(baiduCookie = "", baiduNickname = null)
            SyncDriveProvider.PAN123 -> cur.copy(pan123Token = "", pan123Nickname = null)
        }
        repo.saveCredentials(next)
        refreshSyncFlows()
        showToast("已退出${provider.displayName}")
    }

    fun loadCloudDir(provider: String, dirId: String = "0", folderName: String? = null) {
        _cloudActiveProvider.value = provider
        if (provider != activeCloudDirProvider || dirId == "0" || dirId == "/" || dirId == "root") {
            activeCloudDirProvider = provider
            _cloudDirStack.value = listOf(dirId to "全部文件")
        } else if (folderName != null) {
            val cur = _cloudDirStack.value
            if (cur.lastOrNull()?.first != dirId) {
                _cloudDirStack.value = cur + (dirId to folderName)
            }
        }
        viewModelScope.launch {
            _cloudLoading.value = true
            runCatching { repo.cloudListDir(provider, dirId) }
                .onSuccess { _cloudFiles.value = it }
                .onFailure { showToast(friendlyError(it, "加载网盘目录失败")) }
            _cloudLoading.value = false
        }
    }

    fun popCloudDir(): Boolean {
        val stack = _cloudDirStack.value
        if (stack.size <= 1) return false
        val next = stack.dropLast(1)
        _cloudDirStack.value = next
        val target = next.last()
        viewModelScope.launch {
            _cloudLoading.value = true
            runCatching { repo.cloudListDir(activeCloudDirProvider, target.first) }
                .onSuccess { _cloudFiles.value = it }
                .onFailure { showToast(friendlyError(it, "加载网盘目录失败")) }
            _cloudLoading.value = false
        }
        return true
    }

    // --- Cache, history & updates ---

    fun clearPageCache() {
        repo.store.clearPageCache()
        _cacheCount.value = repo.store.getPageCacheEntryCount()
        showToast("已清空页面缓存")
    }

    fun removeWatchHistoryItem(item: WatchHistoryItem) {
        _history.value = repo.store.removeWatchHistoryItem(item)
        scheduleDebouncedSyncPush()
        showToast("已删除「${item.vodName}」")
    }

    fun clearWatchHistory() {
        repo.store.clearWatchHistory()
        _history.value = emptyList()
        scheduleDebouncedSyncPush()
        showToast("已清空观看历史")
    }

    fun setAutoCheckUpdates(enabled: Boolean) {
        repo.store.autoCheckUpdates = enabled
    }

    fun checkAppUpdate(silent: Boolean = false) {
        if (_checkingUpdate.value) return
        viewModelScope.launch {
            _checkingUpdate.value = true
            try {
                when (
                    val res = ApkUpdater.checkForUpdateDetailed(
                        currentVersion = BuildConfig.VERSION_NAME,
                        variantKey = "mobile-arm64",
                        forceRefresh = !silent,
                    )
                ) {
                    is UpdateCheckResult.Available -> {
                        repo.store.lastUpdateCheckAtMs = System.currentTimeMillis()
                        val skipped = silent && repo.store.skippedUpdateVersion == res.update.version
                        AuvAnalytics.track(
                            "app_update_checked",
                            mapOf("manual" to !silent, "outcome" to if (skipped) "skipped" else "available"),
                        )
                        if (!skipped) {
                            _availableUpdate.value = res.update
                        }
                    }
                    is UpdateCheckResult.UpToDate -> {
                        repo.store.lastUpdateCheckAtMs = System.currentTimeMillis()
                        AuvAnalytics.track(
                            "app_update_checked",
                            mapOf("manual" to !silent, "outcome" to "up_to_date"),
                        )
                        if (!silent) {
                            showToast("当前已是最新版本 v${BuildConfig.VERSION_NAME}")
                        }
                    }
                    UpdateCheckResult.Failed -> {
                        AuvAnalytics.track(
                            "app_update_checked",
                            mapOf("manual" to !silent, "outcome" to "error"),
                        )
                        if (!silent) {
                            showToast("检查更新失败，请稍后重试")
                        }
                    }
                }
            } finally {
                _checkingUpdate.value = false
            }
        }
    }

    fun dismissUpdate() {
        _availableUpdate.value = null
    }
}
