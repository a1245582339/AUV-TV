package com.auv.tv

import android.app.Application
import android.os.Build
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.grid.LazyGridState
import androidx.lifecycle.AndroidViewModel
import androidx.lifecycle.viewModelScope
import com.auv.core.TvBoxSite
import com.auv.core.AiConnectionTestResult
import com.auv.core.AiProviderConfig
import com.auv.core.AiProviderPresetOption
import com.auv.core.AiVaultStatusSummary
import com.auv.core.AggregatePanDriveGroup
import com.auv.core.ApkUpdater
import com.auv.core.AuvAnalytics
import com.auv.core.AuvRepository
import com.auv.core.NetdiskSyncErrorFormatter
import com.auv.core.AvailableApkUpdate
import com.auv.core.ClaimPairingOutcome
import com.auv.core.CloudCredentials
import com.auv.core.CloudFileItem
import com.auv.core.CloudQrSession
import com.auv.core.FollowedSeriesItem
import com.auv.core.HomePayload
import com.auv.core.HotSearchProvider
import com.auv.core.LanPushPayload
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
import uniffi.auv_core_ffi.NativeLanPushInfo
import uniffi.auv_core_ffi.NativeProxyProfile

enum class TvTab(val label: String) {
    HOME("首页"),
    LIVE("直播"),
    SEARCH("搜索"),
    AI("AI"),
    HISTORY("历史"),
    SETTINGS("设置"),
}

sealed interface TvOverlay {
    data object None : TvOverlay
    data object OfflineCache : TvOverlay
    data class WebView(val title: String, val url: String, val externalUrl: String = url) : TvOverlay
    data class Detail(val siteKey: String, val vodId: String, val titleHint: String) : TvOverlay
    data class AggregatePan(val siteKey: String, val siteName: String, val keyword: String) : TvOverlay
    data class Player(
        val detail: VodDetail,
        val lineIndex: Int,
        val episodeIndex: Int,
        val startPositionMs: Long = 0L,
        val pendingEpisodeName: String = "",
        val hydrationSeq: Int = 0,
        val pendingHistoryItem: WatchHistoryItem? = null,
        val offlineEntryId: String? = null,
    ) : TvOverlay
}

data class TvResolveState(
    val loading: Boolean = false,
    val stream: ResolvedStream? = null,
    val error: String? = null,
    val authProvider: String? = null,
    val resolveSeq: Long = 0L,
    val stageHint: String? = null,
)

data class PendingTvSourceChange(
    val newVodUrl: String? = null,
    val newLiveUrl: String? = null,
)

class TvViewModel(app: Application) : AndroidViewModel(app) {
    // Low-memory TV proxy profile: 8x cloud parallel workers, 24 MiB LRU cap (OOM-safe on 1.5-2GB boxes)
    val repo = AuvRepository.getOrCreate(app.applicationContext, NativeProxyProfile.TV_LOW_MEM)

    private val _activeTab = MutableStateFlow(TvTab.HOME)
    val activeTab: StateFlow<TvTab> = _activeTab.asStateFlow()

    private val _overlay = MutableStateFlow<TvOverlay>(TvOverlay.None)
    val overlay: StateFlow<TvOverlay> = _overlay.asStateFlow()

    private val overlayStack = ArrayDeque<TvOverlay>()
    private val tabBackStack = ArrayDeque<TvTab>()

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

    // --- Persistent Scroll States (preserved across tab switches, overlays & config changes) ---
    private val homeListStates = LinkedHashMap<String, LazyListState>()
    val homeContinueRowState = LazyListState()
    val homeFollowRowState = LazyListState()
    val homeSpotlightRowState = LazyListState()
    val homeCategoriesRowState = LazyListState()
    var homeHeroCarouselIdx: Int = 0

    private val searchListStates = LinkedHashMap<String, LazyListState>()
    val searchFilterRowState = LazyListState()
    val historyListState = LazyListState()
    private val _cloudActiveProvider = MutableStateFlow("quark")
    val cloudActiveProvider: StateFlow<String> = _cloudActiveProvider.asStateFlow()
    private val cloudListStates = LinkedHashMap<String, LazyListState>()
    val settingsLeftListState = LazyListState()
    val settingsRightListState = LazyListState()
    val aggDriveRowState = LazyListState()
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

    fun getSearchListState(filterKey: String): LazyListState {
        val key = filterKey.ifBlank { SearchSiteCandidatePlanner.ALL_SITES_KEY }
        return searchListStates.getOrPut(key) { LazyListState() }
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

    private val _resolveState = MutableStateFlow(TvResolveState())
    val resolveState: StateFlow<TvResolveState> = _resolveState.asStateFlow()

    private val _relayResolvingTitle = MutableStateFlow<String?>(null)
    val relayResolvingTitle: StateFlow<String?> = _relayResolvingTitle.asStateFlow()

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

    // History, Follows, Personal Netdisk Multi-Device Sync, Cloud, LAN QR Push, Update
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

    private val _pendingSourceChange = MutableStateFlow<PendingTvSourceChange?>(null)
    val pendingSourceChange: StateFlow<PendingTvSourceChange?> = _pendingSourceChange.asStateFlow()

    private val _syncBusy = MutableStateFlow(false)
    val syncBusy: StateFlow<Boolean> = _syncBusy.asStateFlow()

    private val _showCodeModalOpen = MutableStateFlow(false)
    val showCodeModalOpen: StateFlow<Boolean> = _showCodeModalOpen.asStateFlow()

    private val _inputCodeModalOpen = MutableStateFlow(false)
    val inputCodeModalOpen: StateFlow<Boolean> = _inputCodeModalOpen.asStateFlow()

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

    private val _checkingUpdate = MutableStateFlow(false)
    val checkingUpdate: StateFlow<Boolean> = _checkingUpdate.asStateFlow()

    // --- Multi-Device E2EE AI Provider Vault & AI Smart Search ---
    private val _aiVaultStatus = MutableStateFlow(
        AiVaultStatusSummary(configured = repo.hasLocalAiConfig()),
    )
    val aiVaultStatus: StateFlow<AiVaultStatusSummary> = _aiVaultStatus.asStateFlow()

    private val _aiBusy = MutableStateFlow(false)
    val aiBusy: StateFlow<Boolean> = _aiBusy.asStateFlow()

    private val _aiTesting = MutableStateFlow(false)
    val aiTesting: StateFlow<Boolean> = _aiTesting.asStateFlow()

    private val _aiTestResult = MutableStateFlow<AiConnectionTestResult?>(null)
    val aiTestResult: StateFlow<AiConnectionTestResult?> = _aiTestResult.asStateFlow()

    private val _lanAiSearchInfo = MutableStateFlow<NativeLanPushInfo?>(null)
    val lanAiSearchInfo: StateFlow<NativeLanPushInfo?> = _lanAiSearchInfo.asStateFlow()

    private val _lanAiSearchStatusText = MutableStateFlow("")
    val lanAiSearchStatusText: StateFlow<String> = _lanAiSearchStatusText.asStateFlow()

    private val _aiResultsPageOpen = MutableStateFlow(false)
    val aiResultsPageOpen: StateFlow<Boolean> = _aiResultsPageOpen.asStateFlow()

    private val _aiSearchPrompt = MutableStateFlow("")
    val aiSearchPrompt: StateFlow<String> = _aiSearchPrompt.asStateFlow()

    private val _aiSearchThinking = MutableStateFlow(false)
    val aiSearchThinking: StateFlow<Boolean> = _aiSearchThinking.asStateFlow()

    private val _aiNextBatchLoading = MutableStateFlow(false)
    val aiNextBatchLoading: StateFlow<Boolean> = _aiNextBatchLoading.asStateFlow()

    private val _aiSearchExhausted = MutableStateFlow(false)
    val aiSearchExhausted: StateFlow<Boolean> = _aiSearchExhausted.asStateFlow()

    private val _aiNoMoreNotice = MutableStateFlow(false)
    val aiNoMoreNotice: StateFlow<Boolean> = _aiNoMoreNotice.asStateFlow()

    private val _aiSearchError = MutableStateFlow<String?>(null)
    val aiSearchError: StateFlow<String?> = _aiSearchError.asStateFlow()

    private val _aiSearchSummary = MutableStateFlow("")
    val aiSearchSummary: StateFlow<String> = _aiSearchSummary.asStateFlow()

    private val _aiSearchModel = MutableStateFlow("")
    val aiSearchModel: StateFlow<String> = _aiSearchModel.asStateFlow()

    private val _aiSearchCandidates = MutableStateFlow<List<com.auv.core.AiSmartSearchCandidate>>(emptyList())
    val aiSearchCandidates: StateFlow<List<com.auv.core.AiSmartSearchCandidate>> = _aiSearchCandidates.asStateFlow()

    val aiWaterfallGridState = LazyGridState()
    private val aiSeenTitles = ArrayList<String>()
    private var aiSearchJob: Job? = null
    private var activeAiLanSeq: Long = 0L

    private var qrJob: Job? = null
    private var qrAutoSelectForRefresh: Boolean = false
    private var relayResolveJob: Job? = null
    private var searchJob: Job? = null
    private var liveLoadJob: Job? = null
    private var hotSearchJob: Job? = null
    private var suggestJob: Job? = null
    private var activePlayingEpisodeUrl: String? = null
    private var activePlayerSessionSeq: Long = 0L
    private var releasedPlayerSessionSeq: Long = 0L
    private var liveLoadSeq: Long = 0L
    private var activeLoadedLiveSourceUrl: String? = null
    private var pendingAutoSelectSyncDrive: String? = null
    private var detailProbeJob: Job? = null
    private var sitePatrolJob: Job? = null
    private var syncPushDebounceJob: Job? = null
    private var pairingPollJob: Job? = null
    private var generatePairJob: Job? = null
    private var claimPairJob: Job? = null

    // --- Offline Encrypted Video Cache ---
    val offlineCacheEntries: StateFlow<List<OfflineCacheEntry>> = OfflineCacheController.entries
    val offlineVaultUsedBytes: StateFlow<Long> = OfflineCacheController.vaultUsedBytes
    val offlineDeviceAvailableBytes: StateFlow<Long> = OfflineCacheController.deviceAvailableBytes
    val offlineWifiOnly: StateFlow<Boolean> = OfflineCacheController.wifiOnly

    init {
        OfflineCacheController.init(app.applicationContext, repo)
        AuvAnalytics.init(
            store = repo.store,
            appPlatform = AuvAnalytics.PLATFORM_TV,
            appVersion = BuildConfig.VERSION_NAME,
        )
        AuvAnalytics.trackAppOpenedOnce(hasSubscription = !_subscription.value?.sites.isNullOrEmpty())
        viewModelScope.launch {
            repo.syncFailureEvents.collect { notice ->
                showBanner(notice.message)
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
                        if (_activeTab.value == TvTab.LIVE && _liveGroups.value.isEmpty() && it.sources.isNotEmpty()) {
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

            if (cachedSub != null && cachedSub.sites.isNotEmpty()) {
                triggerSiteHealthPatrol(forceRefresh = false, manual = false)
            }

            // Silent follow update check 2 seconds after startup
            launch {
                delay(2000L)
                checkFollowedSeriesSilently()
            }

            if (ApkUpdater.shouldRunScheduledAutoCheck(repo.store.autoCheckUpdates, repo.store.lastUpdateCheckAtMs)) {
                delay(4000L)
                checkAppUpdate(silent = true)
            }
        }
    }

    override fun onCleared() {
        releaseNetdiskTempForActiveEpisode()
        cancelPairingOperations()
        repo.stopLanConfigPush()
        repo.stopLanAiSearchPush()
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
        refreshAiVaultStatus()
    }

    fun showBanner(msg: String) {
        _bannerMessage.value = msg
        viewModelScope.launch {
            delay(3200)
            if (_bannerMessage.value == msg) _bannerMessage.value = null
        }
    }

    fun selectTab(tab: TvTab) {
        val prevTab = _activeTab.value
        if (overlayStack.isNotEmpty() || _overlay.value != TvOverlay.None) {
            if (_overlay.value is TvOverlay.Player) {
                releaseNetdiskTempForActiveEpisode()
            }
            detailProbeJob?.cancel()
            overlayStack.clear()
            _overlay.value = TvOverlay.None
        }
        _searchEnteredByJump.value = false
        if (tab != prevTab) {
            AuvAnalytics.track("tab_switched", mapOf("tab" to tab.name.lowercase()))
            if (tab == TvTab.HISTORY) {
                if (tabBackStack.lastOrNull() != prevTab) {
                    tabBackStack.addLast(prevTab)
                    if (tabBackStack.size > 8) tabBackStack.removeFirst()
                }
            } else {
                tabBackStack.clear()
            }
        }
        _activeTab.value = tab
        if (tab == TvTab.SEARCH) {
            refreshHotSearch(forceRefresh = false)
        }
        if (tab == TvTab.AI) {
            refreshAiVaultStatus()
        }
        if (tab == TvTab.LIVE && _liveGroups.value.isEmpty() && _liveSources.value.isNotEmpty() && !_liveLoading.value) {
            loadLiveSource(0, allowFallback = true)
        }
        if (tab == TvTab.HISTORY || tab == TvTab.HOME) {
            refreshHistoryAndFollowFlows()
        }
        if (tab == TvTab.SETTINGS) {
            refreshSyncFlows()
            refreshHealthySiteFlows()
        }
    }

    fun navigateBackTab(): Boolean {
        val leavingTab = _activeTab.value
        val wasJumpSearch = leavingTab == TvTab.SEARCH && _searchEnteredByJump.value
        if (tabBackStack.isNotEmpty()) {
            val prev = tabBackStack.removeLast()
            _searchEnteredByJump.value = false
            _activeTab.value = prev
            if (wasJumpSearch) {
                clearSearch()
            }
            if (prev == TvTab.HISTORY || prev == TvTab.HOME) {
                refreshHistoryAndFollowFlows()
            } else if (prev == TvTab.SETTINGS) {
                refreshSyncFlows()
                refreshHealthySiteFlows()
            }
            return true
        }
        if (leavingTab != TvTab.HOME) {
            _searchEnteredByJump.value = false
            _activeTab.value = TvTab.HOME
            if (wasJumpSearch) {
                clearSearch()
            }
            refreshHistoryAndFollowFlows()
            return true
        }
        return false
    }

    private fun pushOverlay(route: TvOverlay) {
        val current = _overlay.value
        if (current != TvOverlay.None) {
            overlayStack.addLast(current)
            if (overlayStack.size > 12) overlayStack.removeFirst()
        }
        _overlay.value = route
    }

    fun dismissOverlay() {
        val leaving = _overlay.value
        if (leaving is TvOverlay.Player) {
            releaseNetdiskTempForActiveEpisode()
        }
        if (leaving is TvOverlay.Detail) {
            detailProbeJob?.cancel()
        }
        if (leaving is TvOverlay.AggregatePan) {
            _aggSelectedDriveIdx.value = -1
        }
        val prev = if (overlayStack.isNotEmpty()) overlayStack.removeLast() else TvOverlay.None
        _overlay.value = prev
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
        searchListStates.clear()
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

    fun setFocusedPreview(item: VodItem?) {
        _focusedPreviewItem.value = item
    }

    fun selectSite(siteKey: String) {
        if (_activeSiteKey.value != siteKey) {
            homeHeroCarouselIdx = 0
            homeCategoriesRowState.requestScrollToItem(0)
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
            runCatching { repo.vodHome(siteKey, forceRefresh) }
                .onSuccess {
                    _homePayload.value = it
                    _cacheCount.value = repo.store.getPageCacheEntryCount()
                    refreshHealthySiteFlows()
                    if (_focusedPreviewItem.value == null) {
                        _focusedPreviewItem.value = it.recommend.firstOrNull()
                    }
                }
                .onFailure {
                    refreshHealthySiteFlows()
                    showBanner(friendlyError(it, "片单加载失败"))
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
                .onFailure { showBanner(friendlyError(it, "分类加载失败")) }
            _homeLoading.value = false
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
                _pendingSourceChange.value = PendingTvSourceChange(newVodUrl = cleanUrl)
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
                activeLoadedLiveSourceUrl = null
            }
            refreshHealthySiteFlows()
            selectSite("__douban__")
            refreshHotSearch(forceRefresh = true)
            showBanner("已清空点播订阅源")
            return
        }
        viewModelScope.launch {
            _homeLoading.value = true
            runCatching { repo.loadSubscription(cleanUrl, autoSelectFirstMultiRepo = fromSync) }
                .onSuccess { env ->
                    val sub = env.subscription
                    if (env.kind == "multi") {
                        if (!fromSync) {
                            _multiRepos.value = env.repos
                            showBanner("多仓订阅已加载，请用遥控器选择子仓库")
                        }
                    } else if (sub != null) {
                        _multiRepos.value = emptyList()
                        _subscription.value = sub
                        refreshHealthySiteFlows()
                        if (repo.store.liveSubUrl.isBlank() && sub.lives.isNotEmpty()) {
                            _liveSources.value = sub.lives
                            if (_activeTab.value == TvTab.LIVE && _liveGroups.value.isEmpty()) {
                                loadLiveSource(0, allowFallback = true)
                            }
                        }
                        val first = _healthySites.value.firstOrNull()?.site
                            ?: sub.sites.firstOrNull { it.capability != "config" && it.capability != "notice" }
                        selectSite(first?.key ?: "__douban__")
                        refreshHotSearch(forceRefresh = true)
                        if (!fromSync) {
                            AuvAnalytics.track(
                                "vod_source_configured",
                                mapOf("status" to "success", "site_count" to sub.sites.size),
                            )
                            showBanner("已同步点播源（${sub.sites.size} 个站点）")
                            if (repo.getSyncStatus().isLinked) {
                                scheduleDebouncedSyncPush()
                            }
                        }
                        triggerSiteHealthPatrol(forceRefresh = true, manual = false)
                    }
                }
                .onFailure {
                    if (!fromSync) {
                        val err = friendlyError(it, "点播源加载失败")
                        AuvAnalytics.track(
                            "vod_source_configured",
                            mapOf("status" to "error", "error_kind" to AuvAnalytics.classifyErrorKind(it.message ?: err)),
                        )
                        showBanner(err)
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
                _pendingSourceChange.value = PendingTvSourceChange(newLiveUrl = cleanUrl)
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
            _liveGroups.value = emptyList()
            activeLoadedLiveSourceUrl = null
            if (fallbackLives.isNotEmpty()) {
                loadLiveSource(0, forceRefresh = true, allowFallback = true)
            }
            AuvAnalytics.track(
                "live_source_configured",
                mapOf("status" to "success", "mode" to "cleared"),
            )
            showBanner("已清空独立直播源")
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
                        showBanner("已同步直播源（${res.sources.size} 条路线）")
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
                        showBanner(err)
                    }
                    _liveLoading.value = false
                }
        }
    }

    fun cancelPendingSourceChange() {
        _pendingSourceChange.value = null
    }

    fun confirmDisconnectAndChangeSource() {
        val req = _pendingSourceChange.value ?: return
        _pendingSourceChange.value = null
        syncPushDebounceJob?.cancel()
        syncPushDebounceJob = null
        cancelPairingOperations()
        repo.disconnectSync(clearDriveSelection = false)
        _pairingSession.value = null
        _showCodeModalOpen.value = false
        _inputCodeModalOpen.value = false
        refreshSyncFlows()

        req.newVodUrl?.let { applyVodSubscription(it, fromSync = false, confirmedDisconnect = true) }
        req.newLiveUrl?.let { applyLiveSubscription(it, fromSync = false, confirmedDisconnect = true) }
    }

    // --- Site Health Patrol & Circuit Breaker ---

    fun triggerSiteHealthPatrol(forceRefresh: Boolean = true, manual: Boolean = true) {
        if (_subscription.value == null) {
            if (manual) showBanner("请先在「设置」关联设备或扫码配置订阅源")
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
                        showBanner("已刷新，$aliveCnt 个站点可用")
                    }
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
                    if (manual) showBanner(friendlyError(it, "刷新失败，请稍后重试"))
                }
            _siteProbing.value = false
        }
    }

    fun resetSiteCircuitBreakers() {
        repo.resetAllSiteCircuitBreakers()
        refreshHealthySiteFlows()
        showBanner("已恢复隐藏站点")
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
        liveLoadJob?.cancel()
        val reqSeq = ++liveLoadSeq
        _liveLoading.value = true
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
                        val prevCh = currentLiveChannel()
                        val target = LiveSourceLoadPolicy.resolveSelection(
                            groups = groups,
                            currentChannel = prevCh,
                            currentGroupIdx = _liveGroupIdx.value,
                            preserveSelection = preserveCurrentChannel || sameSourceReload,
                        )
                        _liveGroups.value = groups
                        activeLoadedLiveSourceUrl = src.url
                        _liveError.value = null
                        if (target != null) {
                            val changedChannel = prevCh?.id != target.channel.id
                            _liveGroupIdx.value = target.groupIdx
                            _liveChannelIdx.value = target.channelIdx
                            if (changedChannel) {
                                _liveLineIdx.value = 0
                            } else {
                                _liveLineIdx.value = _liveLineIdx.value
                                    .coerceIn(0, (target.channel.lines.size - 1).coerceAtLeast(0))
                            }
                        } else {
                            _liveGroupIdx.value = 0
                            _liveChannelIdx.value = 0
                            _liveLineIdx.value = 0
                        }
                        _cacheCount.value = repo.store.getPageCacheEntryCount()
                        return@launch
                    }
                    lastErr = res.exceptionOrNull()
                }
                if (reqSeq != liveLoadSeq) return@launch
                val errMsg = lastErr?.let { friendlyError(it, "直播频道加载失败") } ?: "直播源暂无可用频道"
                if (_liveGroups.value.isNotEmpty()) {
                    showBanner("「${requestedSource.name}」$errMsg")
                } else {
                    _liveError.value = errMsg
                }
            } finally {
                if (reqSeq == liveLoadSeq) {
                    _liveLoading.value = false
                }
            }
        }
    }

    fun currentLiveChannel(): LiveChannel? =
        _liveGroups.value.getOrNull(_liveGroupIdx.value)?.channels?.getOrNull(_liveChannelIdx.value)

    fun stepLiveChannel(delta: Int) {
        cancelLiveLoad()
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
        cancelLiveLoad()
        _liveGroupIdx.value = groupIdx
        _liveChannelIdx.value = channelIdx
        _liveLineIdx.value = 0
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
            showBanner("请先在「设置」配置点播订阅源")
            return
        }
        searchJob?.cancel()
        searchListStates.clear()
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
                showBanner(friendlyError(t, "搜索失败"))
            } finally {
                _searchLoading.value = false
            }
        }
    }

    private fun jumpToSearchFromCurrentTab(keyword: String, trigger: String = "home_card") {
        val prevTab = _activeTab.value
        if (prevTab != TvTab.SEARCH) {
            if (tabBackStack.lastOrNull() != prevTab) {
                tabBackStack.addLast(prevTab)
                if (tabBackStack.size > 8) tabBackStack.removeFirst()
            }
            _searchEnteredByJump.value = true
        }
        _activeTab.value = TvTab.SEARCH
        if (_subscription.value?.sites.isNullOrEmpty()) {
            showBanner("请先配置点播订阅源后再搜索播放")
            return
        }
        searchVod(keyword, fromJump = true, trigger = trigger)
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
        openDetailById(item.siteKey, item.vodId, item.vodName)
    }

    fun openDetailById(siteKey: String, vodId: String, titleHint: String) {
        detailProbeJob?.cancel()
        pushOverlay(TvOverlay.Detail(siteKey, vodId, titleHint))
        viewModelScope.launch {
            _detailLoading.value = true
            _detailError.value = null
            _currentDetail.value = null
            _lineProbes.value = emptyMap()
            _lineProbing.value = false
            runCatching { repo.vodDetail(siteKey, vodId) }
                .onSuccess { baseDetail ->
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
            runCatching { repo.probeDetailPlayLines(initialDetail, 0) }
                .onSuccess { map ->
                    if (_currentDetail.value?.vodId == initialDetail.vodId) {
                        _lineProbes.value = mergeProbesPreservingLiveConfirmed(_lineProbes.value, map)
                        refreshHealthySiteFlows()
                    }
                }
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

    fun openAggregatePan(siteKey: String, siteName: String, keyword: String) {
        _aggSelectedDriveIdx.value = -1
        aggItemsListStates.clear()
        aggDriveRowState.requestScrollToItem(0)
        if (_overlay.value is TvOverlay.AggregatePan) {
            _overlay.value = TvOverlay.AggregatePan(siteKey, siteName, keyword)
        } else {
            pushOverlay(TvOverlay.AggregatePan(siteKey, siteName, keyword))
        }
        viewModelScope.launch {
            _aggLoading.value = true
            runCatching { repo.aggregatePanDrives(keyword) }
                .onSuccess { _aggGroups.value = it }
                .onFailure { showBanner(friendlyError(it, "聚合盘搜索失败")) }
            _aggLoading.value = false
        }
    }

    fun openAggregatePanShare(provider: String, shareUrl: String, title: String, siteKey: String, siteName: String) {
        pushOverlay(TvOverlay.Detail(siteKey, "ndshare::$provider:$shareUrl", title))
        viewModelScope.launch {
            _detailLoading.value = true
            _detailError.value = null
            _currentDetail.value = null
            _lineProbes.value = emptyMap()
            runCatching { repo.aggregatePanShareDetail(provider, shareUrl, title, siteKey, siteName) }
                .onSuccess { _currentDetail.value = it }
                .onFailure { _detailError.value = friendlyError(it, "网盘分享解析失败") }
            _detailLoading.value = false
        }
    }

    fun openPlayer(detail: VodDetail, lineIndex: Int, episodeIndex: Int, startPositionMs: Long = 0L) {
        recordDetailSelection(detail, lineIndex, episodeIndex)
        activePlayerSessionSeq += 1L
        tvResolveJob?.cancel()
        // Synchronously reset resolve state BEFORE pushing the Player composable so Frame 0
        // can never observe a stale stream from a prior session and wipe pendingResumeMs.
        _resolveState.value = TvResolveState(loading = true, resolveSeq = ++tvResolveSeq)
        pushOverlay(TvOverlay.Player(detail, lineIndex, episodeIndex, startPositionMs))
        val norm = repo.normalizeTitle(detail.vodName)
        repo.store.findFollow(detail.vodName, norm)?.let {
            repo.store.markFollowRead(it.normKey, episodeIndex + 1)
            refreshHistoryAndFollowFlows()
        }
        resolveEpisode(detail, lineIndex, episodeIndex)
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
                    val curOverlay = _overlay.value as? TvOverlay.Player ?: return@launch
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
                        _currentDetail.value = hydrated
                        _overlay.value = curOverlay.copy(
                            detail = hydrated,
                            lineIndex = matchedLine,
                            episodeIndex = matchedEp,
                            hydrationSeq = curOverlay.hydrationSeq + 1,
                        )
                        lastTvResolveArgs = Triple(hydrated, matchedLine, matchedEp)
                        startDetailCandidateProbing(hydrated)
                    }
                }
            }
            return
        }

        // Tier 2 (0 ms navigation — ZERO blocking "正在打开..." modal on Home!):
        val placeholder = VodDetail(
            vodId = item.vodId,
            vodName = item.vodName,
            vodPic = item.vodPic,
            siteKey = item.siteKey,
            siteName = item.siteName,
            playLines = emptyList(),
        )
        tvResolveJob?.cancel()
        activePlayerSessionSeq += 1L
        val sessionSeq = activePlayerSessionSeq
        val seq = ++tvResolveSeq
        _resolveState.value = TvResolveState(
            loading = true,
            resolveSeq = seq,
            stageHint = "正在定位续播片源...",
        )
        val alreadyOnSamePlayer = (_overlay.value as? TvOverlay.Player)?.pendingHistoryItem?.id == item.id
        val nextRoute = TvOverlay.Player(
            detail = placeholder,
            lineIndex = 0,
            episodeIndex = 0,
            startPositionMs = item.positionMs,
            pendingEpisodeName = item.episodeName,
            hydrationSeq = 0,
            pendingHistoryItem = item,
        )
        if (alreadyOnSamePlayer) {
            _overlay.value = nextRoute
        } else {
            pushOverlay(nextRoute)
        }

        relayResolveJob = viewModelScope.launch {
            runCatching { repo.resolveRelayPlayback(item) }
                .onSuccess { target ->
                    if (activePlayerSessionSeq != sessionSeq) return@onSuccess
                    val curOverlay = _overlay.value as? TvOverlay.Player ?: return@onSuccess
                    val detailWithPic = if (target.detail.vodPic.isBlank() && item.vodPic.isNotBlank()) {
                        target.detail.copy(vodPic = item.vodPic)
                    } else {
                        target.detail
                    }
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
                    _overlay.value = curOverlay.copy(
                        detail = detailWithPic,
                        lineIndex = target.lineIndex,
                        episodeIndex = target.episodeIndex,
                        startPositionMs = target.startPositionMs,
                        pendingEpisodeName = resolvedEp?.name ?: item.episodeName,
                        hydrationSeq = curOverlay.hydrationSeq + 1,
                        pendingHistoryItem = null,
                    )
                    startDetailCandidateProbing(detailWithPic)
                    resolveEpisode(detailWithPic, target.lineIndex, target.episodeIndex)
                }
                .onFailure {
                    if (it !is CancellationException && activePlayerSessionSeq == sessionSeq) {
                        _resolveState.value = TvResolveState(
                            loading = false,
                            error = friendlyError(it, "未找到可用的续播片源，可搜索其他源继续观看"),
                            resolveSeq = seq,
                        )
                    }
                }
        }
    }

    private var tvResolveJob: Job? = null
    private var tvResolveSeq: Long = 0L
    private var lastTvResolveArgs: Triple<VodDetail, Int, Int>? = null

    fun resolveEpisode(detail: VodDetail, lineIndex: Int, episodeIndex: Int) {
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
        lastTvResolveArgs = Triple(detail, lineIndex, episodeIndex)
        tvResolveJob?.cancel()
        val seq = ++tvResolveSeq
        val sourceKind = AuvAnalytics.classifyVodSourceKind(ep.url, line.cloudProvider, ep.netdiskType)
        _resolveState.value = TvResolveState(loading = true, resolveSeq = seq)
        tvResolveJob = viewModelScope.launch {
            suspend fun tryRefreshAndRetryOnExpiredToken(firstError: Throwable): ResolvedStream? {
                if (!NetdiskSyncErrorFormatter.isShareDeadOrExpiredError(firstError)) return null
                if (detail.siteKey.isBlank() || detail.vodId.isBlank()) return null
                _resolveState.value = TvResolveState(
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
                val curOverlay = _overlay.value
                if (curOverlay is TvOverlay.Player &&
                    curOverlay.detail.siteKey == freshDetail.siteKey &&
                    curOverlay.detail.vodId == freshDetail.vodId
                ) {
                    _overlay.value = curOverlay.copy(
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
                _resolveState.value = TvResolveState(loading = false, stream = stream, resolveSeq = seq)
            } catch (e: NativeCoreException.AuthRequired) {
                AuvAnalytics.track(
                    "vod_play_failed",
                    mapOf("source_kind" to sourceKind, "core_mode" to "exoplayer", "error_kind" to "auth_required"),
                )
                _resolveState.value = TvResolveState(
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
                _resolveState.value = TvResolveState(loading = false, error = friendly, resolveSeq = seq)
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
                _resolveState.value = TvResolveState(loading = false, error = friendly, resolveSeq = seq)
            } catch (t: Throwable) {
                if (t is CancellationException) throw t
                val msg = NetdiskSyncErrorFormatter.humanizePlaybackError(t.message, "播放流解析失败")
                AuvAnalytics.track(
                    "vod_play_failed",
                    mapOf(
                        "source_kind" to sourceKind,
                        "core_mode" to "exoplayer",
                        "error_kind" to AuvAnalytics.classifyErrorKind(msg),
                    ),
                )
                _resolveState.value = TvResolveState(
                    loading = false,
                    error = msg,
                    resolveSeq = seq,
                )
            }
        }
    }

    fun onPlayerExited(episodeUrl: String? = null) {
        tvResolveJob?.cancel()
        _resolveState.value = TvResolveState()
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
        if (_overlay.value != TvOverlay.OfflineCache) {
            pushOverlay(TvOverlay.OfflineCache)
        }
    }

    fun openWebView(title: String, embedUrl: String, externalUrl: String = embedUrl) {
        pushOverlay(TvOverlay.WebView(title = title, url = embedUrl, externalUrl = externalUrl))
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
            showBanner("已加入缓存队列（共 $added 集）")
        } else {
            showBanner("所选剧集均已在缓存列表")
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
        showBanner("已删除 ${entryIds.size} 集离线缓存")
    }

    fun deleteOfflineCacheSeries(seriesKey: String) {
        OfflineCacheController.deleteSeries(seriesKey)
        showBanner("已删除该剧集离线缓存")
    }

    fun setOfflineWifiOnly(enabled: Boolean) {
        OfflineCacheController.setWifiOnly(enabled)
        showBanner(if (enabled) "已开启仅 Wi-Fi 缓存" else "已允许使用任意网络缓存")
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
            openDetailById(siteKey, vodId, entry.vodName)
            return
        }
        val cleanTitle = MediaTitleNormalizer.normalizeTitle(entry.vodName).ifBlank { entry.vodName }
        if (cleanTitle.isNotBlank()) {
            searchOtherSitesFromPlayer(cleanTitle)
        } else {
            showBanner("暂无关联的剧集详情")
        }
    }

    fun openOfflineCachedEpisode(entry: OfflineCacheEntry) {
        if (entry.status != OfflineCacheStatus.COMPLETED) {
            showBanner("该集尚未缓存完成")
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
        tvResolveJob?.cancel()
        activePlayerSessionSeq += 1L
        _resolveState.value = TvResolveState()
        pushOverlay(
            TvOverlay.Player(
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
        val playerOv = _overlay.value as? TvOverlay.Player ?: return
        val currentResolve = _resolveState.value
        val neededProvider = NetdiskProviderResolver.canonicalKey(currentResolve.authProvider)
        val gotProvider = NetdiskProviderResolver.canonicalKey(loggedInProvider)
        if (currentResolve.stream != null && currentResolve.error == null && neededProvider.isBlank()) {
            return
        }
        if (neededProvider.isNotBlank() && gotProvider.isNotBlank() && neededProvider != gotProvider) {
            return
        }
        val (detail, lineIdx, epIdx) = lastTvResolveArgs
            ?: Triple(playerOv.detail, playerOv.lineIndex, playerOv.episodeIndex)
        resolveEpisode(detail, lineIdx, epIdx)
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
            showBanner("已加入追更列表，新集上线自动提醒")
        } else {
            showBanner("已取消追更")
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
            openDetailById(siteKey, vodId, follow.title)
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

    fun dismissFollowUpdateAlert(normKey: String) {
        repo.store.dismissFollowAlert(normKey)
        repo.store.syncDirty = true
        refreshHistoryAndFollowFlows()
        scheduleDebouncedSyncPush()
    }

    // --- Personal Netdisk Multi-Device Sync ---

    fun selectSyncDrive(provider: String) {
        cancelPairingOperations()
        _pairingSession.value = null
        _showCodeModalOpen.value = false
        _inputCodeModalOpen.value = false
        repo.selectSyncDrive(provider)
        refreshSyncFlows()
        val label = SyncDriveProvider.fromKey(provider)?.displayName ?: provider
        showBanner("已选择「$label」作为同步网盘")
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
        _inputCodeModalOpen.value = false
        generatePairingCode()
    }

    fun closeShowCodeModal() {
        cancelPairingOperations()
        _pairingSession.value = null
        _showCodeModalOpen.value = false
        refreshSyncFlows()
    }

    fun openInputCodeModal() {
        cancelPairingOperations()
        _pairingSession.value = null
        _showCodeModalOpen.value = false
        _claimPairError.value = null
        _inputCodeModalOpen.value = true
    }

    fun closeInputCodeModal() {
        cancelPairingOperations()
        _inputCodeModalOpen.value = false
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
            } catch (tce: kotlinx.coroutines.TimeoutCancellationException) {
                if (generatePairJob == thisJob) {
                    _createPairError.value = "生成匹配码超时，请检查网络连接后重试"
                }
            } catch (ce: CancellationException) {
                throw ce
            } catch (t: Throwable) {
                if (generatePairJob == thisJob) {
                    _createPairError.value = friendlyError(t, "获取匹配码失败，请检查网络连接后重试")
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
                delay(800L)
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
                        repo.pushPairedStateToNetdiskInBackground()
                        if (summary != null) {
                            applySyncSummaryToUi(
                                summary = summary,
                                silent = false,
                                bannerOverride = "新设备已关联，数据已自动同步",
                            )
                        } else {
                            showBanner("新设备已关联，数据已自动同步")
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

    fun claimPairingCode(
        code: String,
        onCompleted: (() -> Unit)? = null,
        onFailed: (() -> Unit)? = null,
    ) {
        val digits = code.filter { it.isDigit() }
        if (digits.length != 6) {
            _claimPairError.value = "请用遥控器输满 6 位数字匹配码"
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
                            repo.pushPairedStateToNetdiskInBackground()
                            schedulePostClaimAiVaultCatchup()
                            _inputCodeModalOpen.value = false
                            onCompleted?.invoke()
                            applySyncSummaryToUi(
                                summary = outcome.summary,
                                silent = false,
                                bannerOverride = "设备关联成功，数据已自动同步",
                            )
                        }
                        is ClaimPairingOutcome.RequiresOverwriteConfirm -> {
                            _inputCodeModalOpen.value = false
                            onCompleted?.invoke()
                            _pendingPairingOverwrite.value = outcome.pending
                        }
                    }
                }
            } catch (tce: kotlinx.coroutines.TimeoutCancellationException) {
                if (claimPairJob == thisJob) {
                    _claimPairError.value = "连接配对服务超时，请确认另一台设备正打开匹配码弹窗后重试"
                    onFailed?.invoke()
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
                        _subscription.value = null
                        _multiRepos.value = emptyList()
                        _liveSources.value = emptyList()
                        _liveGroups.value = emptyList()
                        _activeSiteKey.value = "__douban__"
                        refreshSyncFlows()
                        repo.pushPairedStateToNetdiskInBackground()
                        schedulePostClaimAiVaultCatchup()
                        if (summary.vodUrlToReload == null) {
                            refreshHealthySiteFlows()
                            loadHome("__douban__", forceRefresh = true)
                        }
                        applySyncSummaryToUi(
                            summary = summary,
                            silent = false,
                            bannerOverride = "已覆盖本机并完成设备关联",
                        )
                    }
                }
                .onFailure {
                    showBanner(friendlyError(it, "覆盖关联失败，请稍后重试"))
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
                    showBanner("已取消关联该设备")
                }
                .onFailure {
                    showBanner(friendlyError(it, "取消关联失败，请稍后重试"))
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
                        showBanner("请先在「我的设备」选择网盘并关联设备")
                    }
                }
                .onFailure {
                    val provider = repo.getSyncStatus().syncDriveProvider
                    if (silent) {
                        repo.reportSyncFailure(it, provider, force = false)
                    } else {
                        showBanner(NetdiskSyncErrorFormatter.classify(it, provider).message)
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
        _inputCodeModalOpen.value = false
        refreshSyncFlows()
        showBanner("已断开本机设备关联，本地数据已保留")
    }

    private fun applySyncSummaryToUi(
        summary: SyncApplySummary,
        silent: Boolean,
        bannerOverride: String? = null,
    ) {
        if (summary.removedFromGroup) {
            refreshSyncFlows()
            if (!silent) {
                showBanner("本机已从设备组移除，本地数据已保留")
            }
            return
        }
        _credentials.value = repo.getCredentials()
        refreshSyncFlows()
        refreshHistoryAndFollowFlows()
        refreshAiVaultStatus()
        summary.vodUrlToReload?.let { applyVodSubscription(it, fromSync = true) }
        summary.liveUrlToReload?.let { applyLiveSubscription(it, fromSync = true) }
        if (_follows.value.isNotEmpty()) {
            checkFollowedSeriesSilently()
        }
        if (!silent) {
            showBanner(
                bannerOverride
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
                _lanPushStatus.value = "同一局域网下手机扫码可推送点播源、直播源与网盘凭证"
            }.onFailure {
                _lanPushStatus.value = friendlyError(it, "启动扫码配置服务失败")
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
            refreshSyncFlows()
            val nextVod = payload.vodSubUrl?.trim()?.takeIf { it.isNotEmpty() }
            val nextLive = payload.liveSubUrl?.trim()?.takeIf { it.isNotEmpty() }
            val vodDiff = nextVod != null && !SyncSourceMatcher.isSameSourceUrl(nextVod, repo.store.vodSubUrl)
            val liveDiff = nextLive != null && !SyncSourceMatcher.isSameSourceUrl(nextLive, repo.store.liveSubUrl)
            if ((vodDiff || liveDiff) && repo.getSyncStatus().hasOtherDevices) {
                _pendingSourceChange.value = PendingTvSourceChange(
                    newVodUrl = nextVod,
                    newLiveUrl = nextLive,
                )
                return@launch
            }
            val updated = mutableListOf<String>()
            if (nextVod != null) {
                updated.add("点播源")
                applyVodSubscription(nextVod)
            }
            if (nextLive != null) {
                updated.add("直播源")
                applyLiveSubscription(nextLive)
            }
            if (listOf(payload.quarkCookie, payload.ucCookie, payload.baiduCookie, payload.aliRefreshToken, payload.pan123Token)
                    .any { !it.isNullOrBlank() }
            ) {
                updated.add("网盘凭证")
                retryPlayerAfterCloudLogin(null)
            }
            val summary = if (updated.isEmpty()) "配置已更新" else "已收到手机推送：${updated.joinToString(" + ")}"
            _lanPushStatus.value = summary
            showBanner(summary)
        }
    }

    // --- Cloud QR Login & Directory ---

    fun startCloudQr(provider: String, autoSelectAsSyncDrive: Boolean = false) {
        qrJob?.cancel()
        qrAutoSelectForRefresh = autoSelectAsSyncDrive
        pendingAutoSelectSyncDrive = if (autoSelectAsSyncDrive) provider else null
        _qrProvider.value = provider
        _qrPollState.value = "loading"
        _qrStatus.value = "正在生成登录二维码…"
        viewModelScope.launch {
            runCatching { repo.cloudQrStart(provider) }
                .onSuccess { session ->
                    _qrSession.value = session
                    _qrPollState.value = "pending"
                    _qrStatus.value = session.hint
                    qrJob = viewModelScope.launch {
                        repeat(120) {
                            delay(1500)
                            val poll = runCatching { repo.cloudQrPoll(session) }.getOrNull() ?: return@repeat
                            when (poll.status) {
                                "scanned" -> {
                                    _qrPollState.value = "scanned"
                                    _qrStatus.value = "扫码成功，请在手机端点击确认登录"
                                }
                                "confirmed" -> {
                                    _qrPollState.value = "confirmed"
                                    _qrStatus.value = poll.message.ifBlank { "登录成功" }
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
                                    _qrStatus.value = ""
                                    if (!autoProv.isNullOrBlank() && (sessionProv.isNullOrBlank() || sessionProv == autoProv)) {
                                        val name = SyncDriveProvider.fromKey(autoProv)?.displayName ?: "网盘"
                                        showBanner("已登录「$name」并设为同步网盘")
                                    } else {
                                        showBanner(poll.message.ifBlank { "登录成功" })
                                    }
                                    retryPlayerAfterCloudLogin(sessionProv)
                                    return@launch
                                }
                                "expired" -> {
                                    _qrPollState.value = "expired"
                                    _qrStatus.value = "二维码已过期，请点击刷新"
                                    return@launch
                                }
                                "error" -> {
                                    _qrPollState.value = "error"
                                    _qrStatus.value = poll.message.ifBlank { "登录失败，请重试" }
                                    return@launch
                                }
                                else -> {
                                    if (_qrPollState.value != "scanned") {
                                        _qrPollState.value = "pending"
                                        _qrStatus.value = poll.message.ifBlank { session.hint }
                                    }
                                }
                            }
                        }
                        _qrPollState.value = "expired"
                        _qrStatus.value = "二维码已过期，请点击刷新"
                    }
                }
                .onFailure {
                    pendingAutoSelectSyncDrive = null
                    _qrPollState.value = "error"
                    _qrStatus.value = friendlyError(it, "二维码获取失败")
                    if (_qrSession.value == null) {
                        showBanner(_qrStatus.value)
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

    fun cancelCloudQr() {
        qrJob?.cancel()
        pendingAutoSelectSyncDrive = null
        _qrSession.value = null
        _qrProvider.value = ""
        _qrPollState.value = "pending"
        _qrStatus.value = ""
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
                    showBanner(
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
        showBanner("已退出${provider.displayName}")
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
                .onFailure { showBanner(friendlyError(it, "目录加载失败")) }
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
                .onFailure { showBanner(friendlyError(it, "目录加载失败")) }
            _cloudLoading.value = false
        }
        return true
    }

    fun clearPageCache() {
        repo.store.clearPageCache()
        _cacheCount.value = repo.store.getPageCacheEntryCount()
        showBanner("已清空本地页面缓存")
    }

    fun removeWatchHistoryItem(item: WatchHistoryItem) {
        _history.value = repo.store.removeWatchHistoryItem(item)
        scheduleDebouncedSyncPush()
        showBanner("已删除「${item.vodName}」")
    }

    fun clearWatchHistory() {
        repo.store.clearWatchHistory()
        _history.value = emptyList()
        scheduleDebouncedSyncPush()
        showBanner("已清空观看历史")
    }

    fun checkAppUpdate(silent: Boolean = false) {
        if (_checkingUpdate.value) return
        viewModelScope.launch {
            _checkingUpdate.value = true
            try {
                val variant = if (Build.SUPPORTED_64_BIT_ABIS.isNotEmpty()) "tv-arm64" else "tv-armv7"
                when (
                    val res = ApkUpdater.checkForUpdateDetailed(
                        currentVersion = BuildConfig.VERSION_NAME,
                        variantKey = variant,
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
                            showBanner("当前已是最新版本 v${BuildConfig.VERSION_NAME}")
                        }
                    }
                    UpdateCheckResult.Failed -> {
                        AuvAnalytics.track(
                            "app_update_checked",
                            mapOf("manual" to !silent, "outcome" to "error"),
                        )
                        if (!silent) {
                            showBanner("检查更新失败，请稍后重试")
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

    // --- AI Provider Configuration & E2EE Sync ---

    private var postClaimVaultCatchupJob: Job? = null

    private fun schedulePostClaimAiVaultCatchup() {
        postClaimVaultCatchupJob?.cancel()
        postClaimVaultCatchupJob = viewModelScope.launch {
            for (delayMs in listOf(2_600L, 6_200L)) {
                delay(delayMs)
                if (!_syncStatus.value.isLinked || _aiVaultStatus.value.configured) {
                    break
                }
                runCatching { repo.getAiVaultStatus() }
                    .onSuccess {
                        _aiVaultStatus.value = it
                        if (it.configured) return@launch
                    }
            }
        }
    }

    fun refreshAiVaultStatus() {
        viewModelScope.launch {
            runCatching { repo.getAiVaultStatus() }
                .onSuccess {
                    _aiVaultStatus.value = it
                    if (!it.configured && _activeTab.value == TvTab.AI) {
                        _activeTab.value = TvTab.HOME
                    }
                }
        }
    }

    fun clearAiTestResult() {
        _aiTestResult.value = null
    }

    fun saveAiProviderConfig(
        preset: AiProviderPresetOption,
        baseUrl: String,
        model: String,
        apiKey: String,
    ) {
        if (_aiBusy.value) return
        viewModelScope.launch {
            _aiBusy.value = true
            _aiTestResult.value = null
            try {
                val next = repo.saveAiProviderConfig(
                    AiProviderConfig(
                        providerId = preset.id,
                        providerLabel = preset.label,
                        baseUrl = baseUrl.trim(),
                        model = model.trim(),
                        apiKey = apiKey.trim(),
                    ),
                )
                _aiVaultStatus.value = next
                showBanner(
                    if (next.syncedWithNetdisk && next.trustedDeviceCount > 1) {
                        "已保存并同步至 ${next.trustedDeviceCount} 台设备"
                    } else {
                        "已保存 AI 模型配置"
                    },
                )
            } catch (e: Throwable) {
                showBanner(friendlyError(e, "保存 AI 配置失败"))
            } finally {
                _aiBusy.value = false
            }
        }
    }

    fun clearAiProviderConfig() {
        if (_aiBusy.value) return
        viewModelScope.launch {
            _aiBusy.value = true
            _aiTestResult.value = null
            try {
                val next = repo.clearAiProviderConfig()
                _aiVaultStatus.value = next
                _aiResultsPageOpen.value = false
                if (_activeTab.value == TvTab.AI) {
                    _activeTab.value = TvTab.HOME
                }
                showBanner("已清除 AI 模型配置")
            } catch (e: Throwable) {
                showBanner(friendlyError(e, "清除失败"))
            } finally {
                _aiBusy.value = false
            }
        }
    }

    fun syncAiVaultNow() {
        if (_aiBusy.value) return
        viewModelScope.launch {
            _aiBusy.value = true
            try {
                val next = repo.syncAiVaultNow()
                _aiVaultStatus.value = next
                showBanner(if (next.configured) "已同步最新 AI 模型配置" else "已完成设备密钥同步")
            } catch (e: Throwable) {
                showBanner(friendlyError(e, "同步密钥失败"))
            } finally {
                _aiBusy.value = false
            }
        }
    }

    fun testAiProviderConnection(configOverride: AiProviderConfig? = null) {
        if (_aiTesting.value) return
        val target = configOverride ?: _aiVaultStatus.value.config ?: return
        viewModelScope.launch {
            _aiTesting.value = true
            _aiTestResult.value = null
            try {
                val res = repo.testAiProviderConnection(target)
                _aiTestResult.value = res
                if (res.ok) {
                    showBanner("连接正常 · ${res.model} · ${res.latencyMs}ms")
                } else if (!res.error.isNullOrBlank()) {
                    showBanner(res.error!!)
                }
            } catch (e: Throwable) {
                showBanner(friendlyError(e, "连接测试失败"))
            } finally {
                _aiTesting.value = false
            }
        }
    }

    // --- TV AI Media Discovery Waterfall & Phone QR Web Input Sync ---

    private fun normalizeTvAiTitleKey(raw: String): String =
        MediaTitleNormalizer.normalizeTitle(raw).ifBlank {
            raw.trim().lowercase().replace(Regex("\\s+"), "")
        }

    fun startLanAiSearchPush() {
        viewModelScope.launch {
            _lanAiSearchStatusText.value = "正在启动手机扫码输入页..."
            runCatching {
                repo.startLanAiSearchPush(
                    deviceName = Build.MODEL.ifBlank { "地道影视 TV" },
                    onPromptSubmitted = { seq, prompt ->
                        viewModelScope.launch {
                            runTvAiSmartSearch(prompt, lanSeq = seq, fromPhone = true)
                        }
                    },
                    onNextBatchRequested = { seq ->
                        viewModelScope.launch {
                            requestTvAiNextBatch(lanSeq = seq, fromPhone = true)
                        }
                    },
                    onCandidateSelected = { title ->
                        if (!title.isNullOrBlank()) {
                            viewModelScope.launch {
                                openTvAiCandidateInSearch(title, fromPhone = true)
                            }
                        }
                    },
                )
            }.onSuccess { info ->
                _lanAiSearchInfo.value = info
                _lanAiSearchStatusText.value = ""
                syncCurrentStateToLanAiPage()
            }.onFailure {
                _lanAiSearchStatusText.value = friendlyError(it, "启动扫码服务失败")
            }
        }
    }

    fun stopLanAiSearchPush() {
        repo.stopLanAiSearchPush()
        _lanAiSearchInfo.value = null
        _lanAiSearchStatusText.value = ""
    }

    private fun syncCurrentStateToLanAiPage() {
        val cands = _aiSearchCandidates.value
        val prompt = _aiSearchPrompt.value
        val err = _aiSearchError.value
        val thinking = _aiSearchThinking.value || _aiNextBatchLoading.value
        val phase = when {
            thinking -> "thinking"
            err != null -> "error"
            cands.isNotEmpty() -> "ready"
            else -> "idle"
        }
        if (phase == "idle") return
        repo.updateLanAiSearchStatus(
            com.auv.core.LanAiSearchStatus(
                seq = activeAiLanSeq,
                phase = phase,
                prompt = prompt,
                summary = _aiSearchSummary.value,
                hasMore = !_aiSearchExhausted.value,
                noMoreNotice = _aiNoMoreNotice.value,
                error = err,
                selectedTitle = null,
                candidates = cands.map {
                    com.auv.core.LanAiSearchCandidateView(
                        title = it.title,
                        year = it.year,
                        category = it.category,
                        reason = it.reason,
                    )
                },
            ),
        )
    }

    fun closeTvAiResultsPage() {
        aiSearchJob?.cancel()
        aiSearchJob = null
        _aiSearchThinking.value = false
        _aiNextBatchLoading.value = false
        _aiResultsPageOpen.value = false
        activeAiLanSeq += 1L
        repo.updateLanAiSearchStatus(
            com.auv.core.LanAiSearchStatus(seq = activeAiLanSeq, phase = "idle"),
        )
    }

    fun clearAiSearch() {
        aiSearchJob?.cancel()
        aiSearchJob = null
        aiSeenTitles.clear()
        aiWaterfallGridState.requestScrollToItem(0)
        _aiResultsPageOpen.value = false
        _aiSearchPrompt.value = ""
        _aiSearchThinking.value = false
        _aiNextBatchLoading.value = false
        _aiSearchExhausted.value = false
        _aiNoMoreNotice.value = false
        _aiSearchError.value = null
        _aiSearchSummary.value = ""
        _aiSearchModel.value = ""
        _aiSearchCandidates.value = emptyList()
        activeAiLanSeq += 1L
        repo.updateLanAiSearchStatus(
            com.auv.core.LanAiSearchStatus(seq = activeAiLanSeq, phase = "idle"),
        )
    }

    fun runTvAiSmartSearch(rawPrompt: String, lanSeq: Long = 0L, fromPhone: Boolean = false) {
        val clean = rawPrompt.trim()
        if (clean.isEmpty()) return

        val seq = if (lanSeq > 0L) lanSeq else (activeAiLanSeq + 1L)
        activeAiLanSeq = seq

        aiSearchJob?.cancel()
        aiSeenTitles.clear()
        aiWaterfallGridState.requestScrollToItem(0)
        _aiResultsPageOpen.value = true
        _aiSearchPrompt.value = clean
        _aiSearchThinking.value = true
        _aiNextBatchLoading.value = false
        _aiSearchExhausted.value = false
        _aiNoMoreNotice.value = false
        _aiSearchError.value = null
        _aiSearchSummary.value = ""
        _aiSearchModel.value = ""
        _aiSearchCandidates.value = emptyList()

        if (fromPhone) {
            showBanner("已收到手机 AI 找片请求")
        }
        AuvAnalytics.track(
            "ai_search_submitted",
            mapOf("prompt_length" to clean.length, "via" to if (fromPhone) "phone_qr" else "tv_remote"),
        )

        repo.updateLanAiSearchStatus(
            com.auv.core.LanAiSearchStatus(
                seq = seq,
                phase = "thinking",
                prompt = clean,
            ),
        )

        aiSearchJob = viewModelScope.launch {
            try {
                val aiRes = repo.aiSmartSearch(clean)
                val batch = aiRes.candidates.take(com.auv.core.MAX_AI_DISCOVER_BATCH_SIZE)
                aiSeenTitles.clear()
                aiSeenTitles.addAll(batch.map { it.title })
                _aiSearchSummary.value = aiRes.summary
                _aiSearchModel.value = aiRes.model
                _aiSearchCandidates.value = batch
                _aiSearchExhausted.value = !aiRes.hasMore || batch.size < com.auv.core.MAX_AI_DISCOVER_BATCH_SIZE
                _aiNoMoreNotice.value = false
                _aiSearchThinking.value = false
                syncCurrentStateToLanAiPage()
            } catch (ce: CancellationException) {
                throw ce
            } catch (e: Throwable) {
                val errMsg = friendlyError(e, "AI 找片失败")
                _aiSearchError.value = errMsg
                _aiSearchThinking.value = false
                syncCurrentStateToLanAiPage()
            } finally {
                _aiSearchThinking.value = false
            }
        }
    }

    fun requestTvAiNextBatch(lanSeq: Long = 0L, fromPhone: Boolean = false) {
        if (_aiSearchThinking.value || _aiNextBatchLoading.value) return
        val activePrompt = _aiSearchPrompt.value.trim()
        if (activePrompt.isEmpty() || _aiSearchCandidates.value.isEmpty()) return

        if (lanSeq > activeAiLanSeq) {
            activeAiLanSeq = lanSeq
        }

        if (_aiSearchExhausted.value) {
            _aiNoMoreNotice.value = true
            showBanner("没有更多了")
            syncCurrentStateToLanAiPage()
            return
        }

        if (lanSeq == 0L) {
            activeAiLanSeq += 1L
        }

        aiSearchJob?.cancel()
        aiSearchJob = viewModelScope.launch {
            _aiNextBatchLoading.value = true
            _aiSearchError.value = null
            syncCurrentStateToLanAiPage()
            try {
                val aiRes = repo.aiSmartSearch(
                    prompt = activePrompt,
                    excludeTitles = aiSeenTitles.toList(),
                )
                val seenNorms = aiSeenTitles.mapTo(HashSet()) { normalizeTvAiTitleKey(it) }
                val fresh = aiRes.candidates.filter { cand ->
                    val norm = normalizeTvAiTitleKey(cand.title)
                    norm.isNotEmpty() && seenNorms.add(norm)
                }.take(com.auv.core.MAX_AI_DISCOVER_BATCH_SIZE)

                if (fresh.isEmpty()) {
                    _aiSearchExhausted.value = true
                    _aiNoMoreNotice.value = true
                    showBanner("没有更多了")
                } else {
                    aiSeenTitles.addAll(fresh.map { it.title })
                    if (_aiSearchSummary.value.isBlank() && aiRes.summary.isNotBlank()) {
                        _aiSearchSummary.value = aiRes.summary
                    }
                    if (aiRes.model.isNotBlank()) {
                        _aiSearchModel.value = aiRes.model
                    }
                    _aiSearchCandidates.value = fresh
                    _aiSearchExhausted.value = !aiRes.hasMore || fresh.size < com.auv.core.MAX_AI_DISCOVER_BATCH_SIZE
                    _aiNoMoreNotice.value = false
                    aiWaterfallGridState.requestScrollToItem(0)
                    if (fromPhone) {
                        showBanner("已更新下一批 AI 推荐片单")
                    }
                }
            } catch (ce: CancellationException) {
                throw ce
            } catch (e: Throwable) {
                showBanner(friendlyError(e, "换一批请求失败"))
            } finally {
                _aiNextBatchLoading.value = false
                syncCurrentStateToLanAiPage()
            }
        }
    }

    fun openTvAiCandidateInSearch(rawTitle: String, fromPhone: Boolean = false) {
        val kw = rawTitle.trim()
        if (kw.isEmpty()) return
        if (fromPhone) {
            showBanner("正在搜索《$kw》")
        }
        jumpToSearchFromCurrentTab(kw, trigger = "ai_card")
    }
}
