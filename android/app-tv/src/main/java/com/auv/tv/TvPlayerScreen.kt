package com.auv.tv

import android.app.Activity
import android.graphics.Bitmap
import android.os.Build
import android.view.SurfaceView
import android.view.ViewGroup
import android.widget.FrameLayout
import androidx.activity.compose.BackHandler
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.OpenInNew
import androidx.compose.material.icons.rounded.DownloadForOffline
import androidx.compose.material.icons.rounded.NotificationsActive
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.media3.common.C
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.CaptionStyleCompat
import androidx.media3.ui.PlayerView
import com.auv.core.AuvAnalytics
import com.auv.core.AuvMediaPlayer
import com.auv.core.DanmakuComment
import com.auv.core.DanmakuEpisodeSession
import com.auv.core.DanmakuQuery
import com.auv.core.DanmakuRepository
import com.auv.core.DanmakuSmoothClock
import com.auv.core.DanmakuStageEngine
import com.auv.core.MediaTitleNormalizer
import com.auv.core.NetdiskProviderResolver
import com.auv.core.OfflineCacheController
import com.auv.core.OfflineStreamKind
import com.auv.core.PlayerHdrWindowPolicy
import com.auv.core.VodDetail
import com.auv.core.VodSkipPolicy
import com.auv.core.WatchHistoryItem
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

private enum class TvPlayerDrawer { NONE, EPISODES, LINES, SETTINGS, CACHE }

@androidx.annotation.OptIn(UnstableApi::class)
@Composable
fun TvPlayerScreen(
    vm: TvViewModel,
    detail: VodDetail,
    initialLineIndex: Int,
    initialEpisodeIndex: Int,
    startPositionMs: Long,
    pendingEpisodeName: String = "",
    hydrationSeq: Int = 0,
    pendingHistoryItem: WatchHistoryItem? = null,
    offlineEntryId: String? = null,
    onSearchOtherSites: (String) -> Unit = {},
    onRequestDriveLogin: (String) -> Unit = { vm.startCloudQr(it) },
    onBack: () -> Unit,
) {
    val isOfflineMode = offlineEntryId != null
    val context = LocalContext.current
    val activity = context as? Activity
    val resolve by vm.resolveState.collectAsState()
    val liveDetail by vm.currentDetail.collectAsState()
    val lineProbes by vm.lineProbes.collectAsState()
    val follows by vm.follows.collectAsState()
    val danmakuEnabled by vm.danmakuEnabled.collectAsState()
    val hdrEnabled by vm.hdrEnabled.collectAsState()
    val offlineEntries by vm.offlineCacheEntries.collectAsState()

    val activeDetail = remember(liveDetail, detail) {
        liveDetail?.takeIf {
            it.vodId == detail.vodId &&
                it.siteKey == detail.siteKey &&
                it.playLines.size > detail.playLines.size
        } ?: detail
    }
    val normTitle = remember(activeDetail.vodName) {
        MediaTitleNormalizer.normalizeTitle(activeDetail.vodName)
    }
    val isFollowed = remember(follows, normTitle) {
        normTitle.isNotBlank() && follows.any { it.normKey == normTitle }
    }

    var lineIndex by remember { mutableIntStateOf(initialLineIndex) }
    var episodeIndex by remember { mutableIntStateOf(initialEpisodeIndex) }
    var pendingResumeMs by remember { mutableLongStateOf(startPositionMs) }
    var vodSkip by remember(activeDetail.siteKey, activeDetail.vodId, activeDetail.vodName) {
        mutableStateOf(vm.getVodSkipConfig(activeDetail))
    }
    val currentEpKey = "${activeDetail.siteKey}::${activeDetail.vodId}::$lineIndex::$episodeIndex"
    var outroTriggeredEpKey by remember(currentEpKey) { mutableStateOf("") }
    var outroSuppressedEpKey by remember(currentEpKey) { mutableStateOf("") }
    val latestDetail by rememberUpdatedState(activeDetail)
    val latestLineIndex by rememberUpdatedState(lineIndex)
    val latestEpisodeIndex by rememberUpdatedState(episodeIndex)
    val latestPendingResumeMs by rememberUpdatedState(pendingResumeMs)
    val latestVodSkip by rememberUpdatedState(vodSkip)
    val latestEpKey by rememberUpdatedState(currentEpKey)

    LaunchedEffect(hydrationSeq) {
        if (hydrationSeq > 0) {
            lineIndex = initialLineIndex
            episodeIndex = initialEpisodeIndex
        }
    }
    var osdVisible by remember { mutableStateOf(true) }
    var drawer by remember { mutableStateOf(TvPlayerDrawer.NONE) }
    var resizeMode by remember { mutableIntStateOf(AspectRatioFrameLayout.RESIZE_MODE_FIT) }
    var throughputText by remember { mutableStateOf("") }
    var failoverHint by remember { mutableStateOf<String?>(null) }

    val failedLines = remember(activeDetail.vodId, episodeIndex) { mutableStateListOf<Int>() }

    val player = remember {
        AuvMediaPlayer(
            context = context,
            isTvLowMem = true,
            initialHdrEnabled = vm.hdrEnabled.value,
        )
    }
    val pState by player.state.collectAsState()
    var playerViewRef by remember { mutableStateOf<PlayerView?>(null) }
    var isAppForeground by remember { mutableStateOf(true) }
    val lifecycleOwner = LocalLifecycleOwner.current

    val currentLine = activeDetail.playLines.getOrNull(lineIndex)
    val currentEp = currentLine?.episodes?.getOrNull(episodeIndex)
    val activeOfflineEntry = remember(isOfflineMode, offlineEntries, currentEp?.url, offlineEntryId) {
        if (!isOfflineMode) null
        else {
            val targetId = currentEp?.url?.takeIf { it.isNotBlank() } ?: offlineEntryId
            offlineEntries.firstOrNull { it.entryId == targetId }
        }
    }
    val latestOfflineEntryId by rememberUpdatedState(activeOfflineEntry?.entryId)
    val isCurrentLinePlaying = pState.isPlaying || pState.videoWidth > 0

    var danmakuSession by remember { mutableStateOf<DanmakuEpisodeSession?>(null) }
    var danmakuComments by remember { mutableStateOf<List<DanmakuComment>>(emptyList()) }

    val danmakuEpisodeName = currentEp?.name?.takeIf { it.isNotBlank() } ?: pendingEpisodeName
    val danmakuTotalRealEps = remember(currentLine?.episodes) {
        currentLine?.episodes?.count { MediaTitleNormalizer.isRealEpisodeName(it.name) } ?: 0
    }

    LaunchedEffect(
        isOfflineMode,
        activeOfflineEntry?.entryId,
        danmakuEnabled,
        activeDetail.vodName,
        danmakuEpisodeName,
        episodeIndex,
        activeDetail.vodYear,
    ) {
        danmakuSession = null
        danmakuComments = emptyList()
        if (!danmakuEnabled) return@LaunchedEffect
        if (isOfflineMode) {
            val entryId = activeOfflineEntry?.entryId ?: return@LaunchedEffect
            danmakuComments = withContext(Dispatchers.IO) { vm.loadOfflineDanmaku(entryId) }
            return@LaunchedEffect
        }
        if (activeDetail.vodName.isBlank()) return@LaunchedEffect
        val initPos = player.exoPlayer.currentPosition.coerceAtLeast(pendingResumeMs).coerceAtLeast(0L)
        val durSec = (player.exoPlayer.duration.takeIf { it > 0L } ?: 0L) / 1000L
        val session = DanmakuRepository.shared.resolveSession(
            query = DanmakuQuery(
                title = activeDetail.vodName,
                episodeName = danmakuEpisodeName,
                episodeIndex = episodeIndex,
                totalRealEpisodes = danmakuTotalRealEps,
                year = activeDetail.vodYear.orEmpty(),
                durationSec = durSec.toInt(),
            ),
            initialPositionMs = initPos,
        )
        danmakuSession = session
        danmakuComments = session?.comments.orEmpty()
    }

    LaunchedEffect(danmakuEnabled, danmakuSession, isAppForeground) {
        val session = danmakuSession ?: return@LaunchedEffect
        if (!danmakuEnabled || !isAppForeground) return@LaunchedEffect
        while (true) {
            val pos = player.exoPlayer.currentPosition.coerceAtLeast(0L)
            val updated = session.ensureWindowLoaded(pos)
            if (updated !== danmakuComments || updated.size != danmakuComments.size) {
                danmakuComments = updated
            }
            delay(3500)
        }
    }
    val resolutionBadge = remember(
        pState.videoWidth,
        pState.videoHeight,
        resolve.stream?.resolutionLabel,
    ) {
        AuvMediaPlayer.formatVideoResolutionBadge(
            pState.videoWidth,
            pState.videoHeight,
            resolve.stream?.resolutionLabel,
        )
    }

    var trackedStartedSeq by remember { mutableLongStateOf(-1L) }
    var trackedFailedSeq by remember { mutableLongStateOf(-1L) }

    LaunchedEffect(isCurrentLinePlaying, lineIndex, resolve.resolveSeq) {
        if (isCurrentLinePlaying) {
            failedLines.remove(lineIndex)
            val bps = vm.repo.getProxyStats().bps.toLong()
            vm.markLinePlaybackHealthy(lineIndex, bps)
            if (resolve.resolveSeq > 0L && trackedStartedSeq != resolve.resolveSeq) {
                trackedStartedSeq = resolve.resolveSeq
                AuvAnalytics.track(
                    "vod_play_started",
                    mapOf(
                        "source_kind" to AuvAnalytics.classifyVodSourceKind(
                            currentEp?.url,
                            currentLine?.cloudProvider,
                            currentEp?.netdiskType,
                        ),
                        "core_mode" to "exoplayer",
                    ),
                )
            }
        }
    }

    LaunchedEffect(pState.errorMessage, resolve.resolveSeq, resolve.error) {
        val playerErr = pState.errorMessage
        if (playerErr != null && resolve.error == null && resolve.resolveSeq > 0L && trackedFailedSeq != resolve.resolveSeq) {
            trackedFailedSeq = resolve.resolveSeq
            AuvAnalytics.track(
                "vod_play_failed",
                mapOf(
                    "source_kind" to AuvAnalytics.classifyVodSourceKind(
                        currentEp?.url,
                        currentLine?.cloudProvider,
                        currentEp?.netdiskType,
                    ),
                    "core_mode" to "exoplayer",
                    "error_kind" to AuvAnalytics.classifyErrorKind(playerErr),
                ),
            )
        }
    }

    DisposableEffect(lifecycleOwner, player) {
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_STOP -> {
                    isAppForeground = false
                    val st = player.state.value
                    if (isOfflineMode) {
                        val eid = latestOfflineEntryId
                        if (eid != null && st.positionMs > 2_000L && latestPendingResumeMs == 0L) {
                            vm.updateOfflineWatchProgress(eid, st.positionMs, st.durationMs)
                        }
                    } else if (latestDetail.playLines.isNotEmpty() && st.positionMs > 2_000L && latestPendingResumeMs == 0L) {
                        vm.recordPlaybackProgress(latestDetail, latestLineIndex, latestEpisodeIndex, st.positionMs, st.durationMs, triggerSync = false)
                    }
                    player.onAppBackgrounded(inPictureInPicture = false)
                    playerViewRef?.onPause()
                }
                Lifecycle.Event.ON_START -> {
                    isAppForeground = true
                    playerViewRef?.onResume()
                    player.onAppForegrounded()
                }
                else -> {}
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }

    fun togglePauseWithSync() {
        val wasPlaying = player.state.value.isPlaying
        player.togglePlayPause()
        if (wasPlaying) {
            val st = player.state.value
            if (isOfflineMode) {
                val eid = activeOfflineEntry?.entryId
                if (eid != null && st.positionMs > 2_000L && pendingResumeMs == 0L) {
                    vm.updateOfflineWatchProgress(eid, st.positionMs, st.durationMs)
                }
            } else if (activeDetail.playLines.isNotEmpty() && st.positionMs > 2_000L && pendingResumeMs == 0L) {
                vm.recordPlaybackProgress(activeDetail, lineIndex, episodeIndex, st.positionMs, st.durationMs, triggerSync = true)
            } else {
                vm.onPlayerPausedOrSwitched()
            }
        }
    }

    val displaySupportsHdr = remember(activity) {
        PlayerHdrWindowPolicy.isDisplayHdrCapable(activity?.window)
    }
    val canToggleHdr = PlayerHdrWindowPolicy.canToggleHdrSmoothly(
        sdkInt = Build.VERSION.SDK_INT,
        isHdrVideo = pState.isHdrVideo,
        isDolbyVision = pState.isDolbyVision,
        displaySupportsHdr = displaySupportsHdr,
    )
    val useTextureViewForSdr = PlayerHdrWindowPolicy.shouldUseTextureViewForSdrOverride(
        sdkInt = Build.VERSION.SDK_INT,
        isHdrVideo = pState.isHdrVideo,
        hdrEnabled = hdrEnabled,
        isDolbyVision = pState.isDolbyVision,
    )

    LaunchedEffect(pState.isHdrVideo, hdrEnabled, playerViewRef) {
        val win = activity?.window ?: return@LaunchedEffect
        PlayerHdrWindowPolicy.applyWindowHdrPolicy(
            window = win,
            surfaceView = playerViewRef?.videoSurfaceView as? SurfaceView,
            isHdrVideo = pState.isHdrVideo,
            hdrEnabled = hdrEnabled,
        )
    }

    DisposableEffect(Unit) {
        onDispose {
            val st = player.state.value
            if (isOfflineMode) {
                val eid = latestOfflineEntryId
                if (eid != null && st.positionMs > 2_000L && latestPendingResumeMs == 0L) {
                    vm.updateOfflineWatchProgress(eid, st.positionMs, st.durationMs)
                }
            } else {
                if (latestDetail.playLines.isNotEmpty() && st.positionMs > 3_000L && latestPendingResumeMs == 0L) {
                    vm.recordPlaybackProgress(latestDetail, latestLineIndex, latestEpisodeIndex, st.positionMs, st.durationMs, triggerSync = true)
                } else {
                    vm.onPlayerPausedOrSwitched()
                }
                val leavingEpUrl = latestDetail.playLines.getOrNull(latestLineIndex)?.episodes?.getOrNull(latestEpisodeIndex)?.url
                vm.onPlayerExited(leavingEpUrl)
            }
            player.release()
            activity?.window?.let { PlayerHdrWindowPolicy.restoreDefaultWindowPolicy(it) }
        }
    }

    BackHandler {
        if (drawer != TvPlayerDrawer.NONE) {
            drawer = TvPlayerDrawer.NONE
        } else if (osdVisible && pState.isPlaying) {
            osdVisible = false
        } else {
            onBack()
        }
    }

    LaunchedEffect(isOfflineMode, activeOfflineEntry?.entryId) {
        if (!isOfflineMode) return@LaunchedEffect
        val entry = activeOfflineEntry ?: return@LaunchedEffect
        val resumeMs = pendingResumeMs
        pendingResumeMs = 0L
        val effectiveStartMs = VodSkipPolicy.resolveStartPositionMs(
            resumeMs = resumeMs,
            introSec = latestVodSkip.introSec,
        )
        val mime = if (entry.streamKind == OfflineStreamKind.HLS) {
            MimeTypes.APPLICATION_M3U8
        } else {
            entry.mimeType.takeIf { it.isNotBlank() }
        }
        player.open(
            url = OfflineCacheController.buildOfflinePlaybackUri(entry),
            startPositionMs = effectiveStartMs,
            headers = emptyMap(),
            externalSubtitles = OfflineCacheController.buildOfflineSubtitles(entry),
            mimeTypeOverride = mime,
        )
    }

    LaunchedEffect(isOfflineMode, resolve.resolveSeq, resolve.stream?.streamUrl) {
        if (isOfflineMode) return@LaunchedEffect
        val stream = resolve.stream ?: return@LaunchedEffect
        val url = stream.streamUrl
        if (url.isBlank()) return@LaunchedEffect
        val resumeMs = pendingResumeMs
        pendingResumeMs = 0L
        val effectiveStartMs = VodSkipPolicy.resolveStartPositionMs(
            resumeMs = resumeMs,
            introSec = latestVodSkip.introSec,
        )
        player.open(
            url = url,
            startPositionMs = effectiveStartMs,
            headers = stream.headers,
            externalSubtitles = stream.subtitles,
        )
    }

    fun advanceToNextEpisode(): Boolean {
        val line = activeDetail.playLines.getOrNull(lineIndex) ?: return false
        val nextIdx = episodeIndex + 1
        if (nextIdx >= line.episodes.size) return false
        if (isOfflineMode) {
            val nextEntryId = line.episodes.getOrNull(nextIdx)?.url
            val nextEntry = offlineEntries.firstOrNull { it.entryId == nextEntryId }
            episodeIndex = nextIdx
            pendingResumeMs = nextEntry?.lastPositionMs ?: 0L
        } else {
            episodeIndex = nextIdx
            pendingResumeMs = 0L
            vm.recordPlaybackProgress(activeDetail, lineIndex, episodeIndex, 0L, 0L, triggerSync = true)
            vm.resolveEpisode(activeDetail, lineIndex, episodeIndex)
        }
        return true
    }

    // 1s progress poll & throughput telemetry (strictly honors user-selected line; NEVER auto-switches lines)
    LaunchedEffect(isAppForeground, isOfflineMode, activeOfflineEntry?.entryId, activeDetail.playLines.size, lineIndex, episodeIndex) {
        if (!isAppForeground) return@LaunchedEffect
        while (true) {
            delay(1000)
            player.pollProgress()
            val st = player.state.value
            if (isOfflineMode) {
                throughputText = ""
                val eid = activeOfflineEntry?.entryId
                if (eid != null && st.isPlaying && st.positionMs > 3_000L && pendingResumeMs == 0L) {
                    vm.updateOfflineWatchProgress(eid, st.positionMs, st.durationMs)
                }
            } else {
                val stats = vm.repo.getProxyStats()
                throughputText = formatTvSpeed(stats.bps.toLong())
                if (activeDetail.playLines.isNotEmpty() && st.isPlaying && st.positionMs > 5_000L && pendingResumeMs == 0L) {
                    vm.recordPlaybackProgress(activeDetail, lineIndex, episodeIndex, st.positionMs, st.durationMs, triggerSync = false)
                }
                if ((st.isPlaying || st.videoWidth > 0) && stats.bps > 0uL) {
                    vm.markLinePlaybackHealthy(lineIndex, stats.bps.toLong())
                }
            }
            val epKey = latestEpKey
            val skipCfg = latestVodSkip
            val hasNext = (activeDetail.playLines.getOrNull(lineIndex)?.episodes?.size ?: 0) > episodeIndex + 1
            if (
                st.isPlaying &&
                outroTriggeredEpKey != epKey &&
                outroSuppressedEpKey != epKey &&
                VodSkipPolicy.shouldAutoSkipOutro(
                    outroSec = skipCfg.outroSec,
                    introSec = skipCfg.introSec,
                    positionMs = st.positionMs,
                    durationMs = st.durationMs,
                    hasNextEpisode = hasNext,
                )
            ) {
                outroTriggeredEpKey = epKey
                if (advanceToNextEpisode()) {
                    failoverHint = "已跳过片尾"
                }
            }
        }
    }

    LaunchedEffect(osdVisible, pState.isPlaying, drawer) {
        if (osdVisible && pState.isPlaying && drawer == TvPlayerDrawer.NONE) {
            delay(5000)
            osdVisible = false
        }
    }

    LaunchedEffect(failoverHint) {
        if (failoverHint != null) {
            delay(2000)
            failoverHint = null
        }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color.Black)
            .onPreviewKeyEvent { evt ->
                if (evt.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
                if (drawer != TvPlayerDrawer.NONE) return@onPreviewKeyEvent false
                when (evt.key) {
                    Key.DirectionCenter, Key.Enter, Key.MediaPlayPause -> {
                        togglePauseWithSync()
                        osdVisible = true
                        true
                    }
                    Key.DirectionLeft, Key.MediaRewind -> {
                        player.seekBy(-15_000L)
                        osdVisible = true
                        true
                    }
                    Key.DirectionRight, Key.MediaFastForward -> {
                        val st = player.state.value
                        val nextPos = (st.positionMs + 15_000L).coerceAtLeast(0L)
                        if (
                            vodSkip.outroSec > 0 &&
                            st.durationMs > 60_000L &&
                            st.durationMs - nextPos <= vodSkip.outroSec * 1_000L
                        ) {
                            outroSuppressedEpKey = currentEpKey
                        }
                        player.seekBy(15_000L)
                        osdVisible = true
                        true
                    }
                    Key.DirectionDown -> {
                        drawer = TvPlayerDrawer.EPISODES
                        true
                    }
                    Key.DirectionUp, Key.Menu -> {
                        drawer = TvPlayerDrawer.SETTINGS
                        true
                    }
                    else -> false
                }
            },
    ) {
        androidx.compose.runtime.key(useTextureViewForSdr) {
            AndroidView(
                factory = { ctx ->
                    PlayerHdrWindowPolicy.createPlayerView(ctx, useTextureViewForSdr).apply {
                        useController = false
                        keepScreenOn = true
                        layoutParams = FrameLayout.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT,
                            ViewGroup.LayoutParams.MATCH_PARENT,
                        )
                        this.player = player.exoPlayer
                        this.resizeMode = resizeMode
                        subtitleView?.apply {
                            setApplyEmbeddedStyles(true)
                            setApplyEmbeddedFontSizes(false)
                            setFractionalTextSize(0.056f)
                            setBottomPaddingFraction(0.07f)
                            setStyle(
                                CaptionStyleCompat(
                                    android.graphics.Color.WHITE,
                                    android.graphics.Color.TRANSPARENT,
                                    android.graphics.Color.TRANSPARENT,
                                    CaptionStyleCompat.EDGE_TYPE_OUTLINE,
                                    android.graphics.Color.argb(220, 0, 0, 0),
                                    null,
                                ),
                            )
                        }
                    }.also { playerViewRef = it }
                },
                update = {
                    if (it.player !== player.exoPlayer) it.player = player.exoPlayer
                    it.resizeMode = resizeMode
                    playerViewRef = it
                },
                onRelease = { pv ->
                    pv.player = null
                    if (playerViewRef === pv) playerViewRef = null
                },
                modifier = Modifier.fillMaxSize(),
            )
        }

        if (danmakuEnabled && danmakuComments.isNotEmpty()) {
            TvDanmakuOverlay(
                comments = danmakuComments,
                player = player,
                episodeResetKey = "${activeDetail.vodId}::$episodeIndex::$danmakuEpisodeName",
                modifier = Modifier.fillMaxSize(),
            )
        }

        val errMsg = resolve.error ?: pState.errorMessage
        val isLoadingOrBuffering = resolve.loading || (pState.isBuffering && errMsg == null)

        if (isLoadingOrBuffering) {
            Column(
                modifier = Modifier
                    .align(Alignment.Center)
                    .tvFrostedModal(RoundedCornerShape(18.dp))
                    .padding(horizontal = 28.dp, vertical = 20.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                CircularProgressIndicator(
                    color = TvCinema.AccentCyan,
                    strokeWidth = 3.dp,
                    modifier = Modifier.size(34.dp),
                )
                Spacer(Modifier.height(12.dp))
                Text(
                    text = if (resolve.loading) {
                        resolve.stageHint.orEmpty().ifBlank { "正在解析高清直链..." }
                    } else {
                        "缓冲中 $throughputText"
                    },
                    color = TvCinema.TextPrimary,
                    fontSize = 15.sp,
                )
            }
        }

        failoverHint?.let { msg ->
            Box(
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .padding(top = 34.dp)
                    .tvFrostedModal(RoundedCornerShape(999.dp))
                    .border(1.dp, TvCinema.AccentCyanBorder, RoundedCornerShape(999.dp))
                    .padding(horizontal = 24.dp, vertical = 10.dp),
            ) {
                Text(msg, color = TvCinema.AccentCyan, fontSize = 14.5.sp, fontWeight = FontWeight.SemiBold)
            }
        }

        if (errMsg != null && !resolve.loading) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(TvCinema.ModalScrim),
                contentAlignment = Alignment.Center,
            ) {
                Column(
                    modifier = Modifier
                        .tvFrostedModal(RoundedCornerShape(22.dp))
                        .padding(32.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Text(errMsg, color = TvCinema.TextPrimary, fontSize = 18.sp, maxLines = 3)
                    Spacer(Modifier.height(22.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                        if (resolve.authProvider != null) {
                            val loginLabel = "登录${NetdiskProviderResolver.displayName(resolve.authProvider)}"
                            TvFocusCard(
                                onClick = { onRequestDriveLogin(resolve.authProvider!!) },
                                style = TvFocusStyle.PrimaryCta,
                                cornerRadius = 999.dp,
                            ) {
                                Text(
                                    loginLabel,
                                    color = TvCinema.OnPrimaryCta,
                                    fontWeight = FontWeight.Bold,
                                    fontSize = 15.sp,
                                    modifier = Modifier.padding(horizontal = 24.dp, vertical = 12.dp),
                                )
                            }
                        } else {
                            TvFocusCard(
                                onClick = {
                                    if (activeDetail.playLines.isEmpty() && pendingHistoryItem != null) {
                                        vm.openHistoryItem(pendingHistoryItem)
                                    } else {
                                        pendingResumeMs = player.state.value.positionMs.takeIf { it > 2_000L } ?: pendingResumeMs
                                        vm.resolveEpisode(activeDetail, lineIndex, episodeIndex)
                                    }
                                },
                                style = TvFocusStyle.PrimaryCta,
                                cornerRadius = 999.dp,
                            ) {
                                Text(
                                    "重试播放",
                                    color = TvCinema.OnPrimaryCta,
                                    fontWeight = FontWeight.Bold,
                                    fontSize = 15.sp,
                                    modifier = Modifier.padding(horizontal = 24.dp, vertical = 12.dp),
                                )
                            }
                        }
                        if (activeDetail.playLines.size > 1) {
                            TvFocusCard(
                                onClick = { drawer = TvPlayerDrawer.LINES },
                                cornerRadius = 999.dp,
                            ) { focused ->
                                Text(
                                    "切换线路",
                                    color = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                                    fontSize = 15.sp,
                                    fontWeight = FontWeight.Medium,
                                    modifier = Modifier.padding(horizontal = 22.dp, vertical = 12.dp),
                                )
                            }
                        } else if (activeDetail.playLines.isEmpty() && activeDetail.vodName.isNotBlank()) {
                            TvFocusCard(
                                onClick = { onSearchOtherSites(activeDetail.vodName) },
                                cornerRadius = 999.dp,
                            ) { focused ->
                                Text(
                                    "搜索其他源",
                                    color = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                                    fontSize = 15.sp,
                                    fontWeight = FontWeight.Medium,
                                    modifier = Modifier.padding(horizontal = 22.dp, vertical = 12.dp),
                                )
                            }
                        }
                        TvFocusCard(onClick = onBack, cornerRadius = 999.dp) { focused ->
                            Text(
                                "返回",
                                color = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                                fontSize = 15.sp,
                                fontWeight = FontWeight.Medium,
                                modifier = Modifier.padding(horizontal = 22.dp, vertical = 12.dp),
                            )
                        }
                    }
                }
            }
        }

        // Deep-blue frosted glass Top & Bottom OSD with coral-orange -> aurora-cyan progress bar
        AnimatedVisibility(
            visible = osdVisible && drawer == TvPlayerDrawer.NONE && errMsg == null,
            enter = fadeIn(),
            exit = fadeOut(),
            modifier = Modifier.fillMaxSize(),
        ) {
            Box(modifier = Modifier.fillMaxSize()) {
                Box(
                    modifier = Modifier
                        .align(Alignment.TopCenter)
                        .fillMaxWidth()
                        .background(Brush.verticalGradient(listOf(Color(0xC0070B14), Color.Transparent)))
                        .padding(horizontal = 36.dp, vertical = 22.dp),
                ) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .tvFrostedGlass(shape = RoundedCornerShape(18.dp), elevated = true, borderWidth = 1.dp)
                            .padding(horizontal = 24.dp, vertical = 16.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            val headerEpLabel = currentEp?.name?.takeIf { it.isNotBlank() }
                                ?: pendingEpisodeName.takeIf { it.isNotBlank() }
                            Text(
                                text = "${activeDetail.vodName}${headerEpLabel?.let { " · $it" }.orEmpty()}",
                                color = TvCinema.TextPrimary,
                                fontSize = 22.sp,
                                fontWeight = FontWeight.Bold,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Spacer(Modifier.height(6.dp))
                            Row(
                                horizontalArrangement = Arrangement.spacedBy(10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(currentLine?.name.orEmpty(), color = TvCinema.TextSecondary, fontSize = 13.5.sp)
                                resolutionBadge?.let { resLabel ->
                                    Box(
                                        modifier = Modifier
                                            .clip(RoundedCornerShape(6.dp))
                                            .background(TvCinema.WarmBadgeBg)
                                            .border(0.8.dp, TvCinema.WarmBadgeBorder, RoundedCornerShape(6.dp))
                                            .padding(horizontal = 8.dp, vertical = 2.dp),
                                    ) {
                                        Text(
                                            resLabel,
                                            color = TvCinema.WarmBadgeText,
                                            fontSize = 12.sp,
                                            fontWeight = FontWeight.Bold,
                                        )
                                    }
                                }
                                if (pState.isHdrVideo) {
                                    Box(
                                        modifier = Modifier
                                            .clip(RoundedCornerShape(6.dp))
                                            .background(if (hdrEnabled) TvCinema.AccentCyanSoft else Color(0x331B263B))
                                            .border(
                                                0.8.dp,
                                                if (hdrEnabled) TvCinema.AccentCyanBorder else TvCinema.GlassBorder,
                                                RoundedCornerShape(6.dp),
                                            )
                                            .padding(horizontal = 8.dp, vertical = 2.dp),
                                    ) {
                                        Text(
                                            pState.hdrFormatLabel ?: "HDR",
                                            color = if (hdrEnabled) TvCinema.AccentCyan else TvCinema.TextMuted,
                                            fontSize = 12.sp,
                                            fontWeight = FontWeight.Bold,
                                        )
                                    }
                                }
                                if (isOfflineMode) {
                                    Box(
                                        modifier = Modifier
                                            .clip(RoundedCornerShape(6.dp))
                                            .background(TvCinema.AccentCyanSoft)
                                            .border(0.8.dp, TvCinema.AccentCyanBorder, RoundedCornerShape(6.dp))
                                            .padding(horizontal = 8.dp, vertical = 2.dp),
                                    ) {
                                        Text("本地离线", color = TvCinema.AccentCyan, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                                    }
                                }
                                if (throughputText.isNotEmpty()) {
                                    Text(
                                        throughputText,
                                        color = TvCinema.AccentCyan,
                                        fontFamily = FontFamily.Monospace,
                                        fontSize = 13.sp,
                                        fontWeight = FontWeight.SemiBold,
                                    )
                                }
                            }
                        }

                        Row(
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            if (isFollowed) {
                                Row(
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(999.dp))
                                        .background(Color(0xCC2B1512))
                                        .border(0.9.dp, Color(0x99FF925E), RoundedCornerShape(999.dp))
                                        .padding(horizontal = 12.dp, vertical = 6.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Box(
                                        modifier = Modifier
                                            .size(6.dp)
                                            .clip(CircleShape)
                                            .background(Color(0xFFFF8243)),
                                    )
                                    Spacer(Modifier.width(6.dp))
                                    Icon(
                                        Icons.Rounded.NotificationsActive,
                                        contentDescription = null,
                                        tint = Color(0xFFFF9E66),
                                        modifier = Modifier.size(14.dp),
                                    )
                                    Spacer(Modifier.width(4.dp))
                                    Text(
                                        "已追更",
                                        color = Color(0xFFFFDFC8),
                                        fontSize = 12.5.sp,
                                        fontWeight = FontWeight.Bold,
                                    )
                                }
                            }
                            val statusIsActive = isLoadingOrBuffering || pState.isPlaying
                            Box(
                                modifier = Modifier
                                    .clip(RoundedCornerShape(999.dp))
                                    .background(if (statusIsActive) TvCinema.AccentCyanSoft else TvCinema.WarmBadgeBg)
                                    .border(
                                        width = 0.9.dp,
                                        color = if (statusIsActive) TvCinema.AccentCyanBorder else TvCinema.WarmBadgeBorder,
                                        shape = RoundedCornerShape(999.dp),
                                    )
                                    .padding(horizontal = 14.dp, vertical = 6.dp),
                            ) {
                                Text(
                                    text = when {
                                        isLoadingOrBuffering -> "加载中"
                                        pState.isPlaying -> "正在播放"
                                        else -> "已暂停"
                                    },
                                    color = if (statusIsActive) TvCinema.AccentCyan else TvCinema.WarmBadgeText,
                                    fontSize = 12.5.sp,
                                    fontWeight = FontWeight.Bold,
                                )
                            }
                        }
                    }
                }

                Box(
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .fillMaxWidth()
                        .background(Brush.verticalGradient(listOf(Color.Transparent, Color(0xD6070B14))))
                        .padding(horizontal = 36.dp, vertical = 22.dp),
                ) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .tvFrostedGlass(shape = RoundedCornerShape(20.dp), elevated = true, borderWidth = 1.dp)
                            .padding(horizontal = 24.dp, vertical = 18.dp),
                    ) {
                        val dur = pState.durationMs
                        val progress = if (dur > 0L) (pState.positionMs.toFloat() / dur.toFloat()).coerceIn(0f, 1f) else 0f
                        val buffered = if (dur > 0L) (pState.bufferedMs.toFloat() / dur.toFloat()).coerceIn(progress, 1f) else 0f
                        TvStreamProgressBar(
                            progress = progress,
                            bufferedProgress = buffered,
                            height = 6.dp,
                            showThumb = true,
                        )
                        Spacer(Modifier.height(10.dp))
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                "${formatTvClock(pState.positionMs)} / ${formatTvClock(pState.durationMs)}",
                                color = TvCinema.TextPrimary,
                                fontFamily = FontFamily.Monospace,
                                fontSize = 15.sp,
                                fontWeight = FontWeight.SemiBold,
                            )
                            Text(
                                "确认键 暂停/播放  ·  左右 快退/快进  ·  下键 选集  ·  上键 追更/设置",
                                color = TvCinema.TextSecondary,
                                fontSize = 13.sp,
                            )
                        }
                    }
                }
            }
        }

        // Right blue-obsidian frosted glass drawer for Episodes / Lines / Settings
        if (drawer != TvPlayerDrawer.NONE) {
            Box(
                modifier = Modifier
                    .align(Alignment.CenterEnd)
                    .width(410.dp)
                    .fillMaxHeight()
                    .tvFrostedModal(RoundedCornerShape(topStart = 24.dp, bottomStart = 24.dp))
                    .padding(26.dp),
            ) {
                Column(modifier = Modifier.fillMaxSize()) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Box(
                            modifier = Modifier
                                .width(4.dp)
                                .height(22.dp)
                                .clip(RoundedCornerShape(999.dp))
                                .background(TvCinema.ProgressStreamBrush),
                        )
                        Spacer(Modifier.width(10.dp))
                        Text(
                            text = when (drawer) {
                                TvPlayerDrawer.EPISODES -> "选择剧集"
                                TvPlayerDrawer.LINES -> "切换线路"
                                TvPlayerDrawer.SETTINGS -> "播放设置"
                                TvPlayerDrawer.CACHE -> "离线缓存选集"
                                TvPlayerDrawer.NONE -> ""
                            },
                            color = TvCinema.TextPrimary,
                            fontSize = 22.sp,
                            fontWeight = FontWeight.Bold,
                        )
                    }
                    Spacer(Modifier.height(18.dp))

                    when (drawer) {
                        TvPlayerDrawer.EPISODES -> {
                            val eps = currentLine?.episodes.orEmpty()
                            LazyColumn(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                                itemsIndexed(eps) { idx, ep ->
                                    val isSelected = idx == episodeIndex
                                    TvFocusCard(
                                        onClick = {
                                            if (isOfflineMode) {
                                                val nextEntry = offlineEntries.firstOrNull { it.entryId == ep.url }
                                                episodeIndex = idx
                                                pendingResumeMs = nextEntry?.lastPositionMs ?: 0L
                                            } else {
                                                episodeIndex = idx
                                                pendingResumeMs = 0L
                                                vm.recordPlaybackProgress(activeDetail, lineIndex, episodeIndex, 0L, 0L, triggerSync = true)
                                                vm.resolveEpisode(activeDetail, lineIndex, episodeIndex)
                                            }
                                            drawer = TvPlayerDrawer.NONE
                                        },
                                        selected = isSelected,
                                        cornerRadius = 12.dp,
                                        scaleOnFocus = 1.03f,
                                        modifier = Modifier.fillMaxWidth(),
                                    ) { focused ->
                                        Row(
                                            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 14.dp),
                                            horizontalArrangement = Arrangement.SpaceBetween,
                                            verticalAlignment = Alignment.CenterVertically,
                                        ) {
                                            Text(
                                                ep.name,
                                                color = if (focused || isSelected) TvCinema.AccentCyan else TvCinema.TextPrimary,
                                                fontSize = 15.sp,
                                                fontWeight = if (focused || isSelected) FontWeight.Bold else FontWeight.Medium,
                                            )
                                            ep.subLabel?.takeIf { it.isNotBlank() }?.let {
                                                Text(
                                                    it,
                                                    color = TvCinema.WarmBadgeText,
                                                    fontSize = 12.sp,
                                                    fontWeight = FontWeight.SemiBold,
                                                )
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        TvPlayerDrawer.LINES -> {
                            LazyColumn(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                                itemsIndexed(activeDetail.playLines) { idx, line ->
                                    val probe = lineProbes[idx]
                                    val isSelected = idx == lineIndex
                                    val playingThisLine = isSelected && isCurrentLinePlaying
                                    val failedThisLine = idx in failedLines && !playingThisLine
                                    val isDead = AuvMediaPlayer.shouldShowLineUnavailable(
                                        probe = probe,
                                        playbackFailed = failedThisLine,
                                        isPlayingNow = playingThisLine,
                                    )
                                    TvFocusCard(
                                        onClick = {
                                            val savedPos = player.state.value.positionMs.takeIf { it > 2_000L } ?: 0L
                                            val matchedEp = MediaTitleNormalizer.findMatchingEpisodeIndex(
                                                line.episodes,
                                                episodeIndex,
                                                currentEp?.name.orEmpty(),
                                            )
                                            failedLines.remove(idx)
                                            pendingResumeMs = savedPos
                                            lineIndex = idx
                                            episodeIndex = matchedEp
                                            vm.resolveEpisode(activeDetail, lineIndex, episodeIndex)
                                            drawer = TvPlayerDrawer.NONE
                                        },
                                        selected = isSelected,
                                        cornerRadius = 12.dp,
                                        scaleOnFocus = 1.03f,
                                        modifier = Modifier.fillMaxWidth().alpha(if (isDead) 0.55f else 1f),
                                    ) { focused ->
                                        val tag = AuvMediaPlayer.formatLineSecondaryTag(
                                            episodeCount = line.episodes.size,
                                            probe = probe,
                                            playbackFailed = failedThisLine,
                                            isPlayingNow = playingThisLine,
                                        )
                                        Row(
                                            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 14.dp),
                                            horizontalArrangement = Arrangement.SpaceBetween,
                                            verticalAlignment = Alignment.CenterVertically,
                                        ) {
                                            Text(
                                                line.name,
                                                color = if (focused || isSelected) TvCinema.AccentCyan else TvCinema.TextPrimary,
                                                fontSize = 15.sp,
                                                fontWeight = if (focused || isSelected) FontWeight.Bold else FontWeight.Medium,
                                                maxLines = 1,
                                                overflow = TextOverflow.Ellipsis,
                                                modifier = Modifier.weight(1f),
                                            )
                                            Spacer(Modifier.width(8.dp))
                                            Text(
                                                tag,
                                                color = if (isDead) TvCinema.Danger else if (focused || isSelected) TvCinema.TextPrimary else TvCinema.AccentCyan,
                                                fontSize = 13.sp,
                                                fontWeight = FontWeight.SemiBold,
                                            )
                                        }
                                    }
                                }
                            }
                        }
                        TvPlayerDrawer.SETTINGS -> {
                            LazyColumn(verticalArrangement = Arrangement.spacedBy(14.dp)) {
                                if (isOfflineMode && activeOfflineEntry != null) {
                                    item {
                                        TvFocusCard(
                                            onClick = {
                                                drawer = TvPlayerDrawer.NONE
                                                vm.openOfflineSeriesDetail(activeOfflineEntry)
                                            },
                                            cornerRadius = 12.dp,
                                            scaleOnFocus = 1.03f,
                                            modifier = Modifier.fillMaxWidth(),
                                        ) { focused ->
                                            Row(
                                                modifier = Modifier.fillMaxWidth().padding(14.dp),
                                                verticalAlignment = Alignment.CenterVertically,
                                                horizontalArrangement = Arrangement.SpaceBetween,
                                            ) {
                                                Row(verticalAlignment = Alignment.CenterVertically) {
                                                    Icon(
                                                        Icons.AutoMirrored.Rounded.OpenInNew,
                                                        null,
                                                        tint = TvCinema.AccentCyan,
                                                        modifier = Modifier.size(18.dp),
                                                    )
                                                    Spacer(Modifier.width(8.dp))
                                                    Text(
                                                        "查看剧集详情",
                                                        color = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                                                        fontSize = 15.sp,
                                                        fontWeight = FontWeight.Medium,
                                                    )
                                                }
                                                Text("全集/追更", color = TvCinema.TextMuted, fontSize = 13.sp)
                                            }
                                        }
                                    }
                                }
                                if (!isOfflineMode) {
                                    item {
                                        Text("剧集追更", color = TvCinema.TextMuted, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                                        Spacer(Modifier.height(8.dp))
                                        TvCinemaFollowButton(
                                            isFollowed = isFollowed,
                                            followedLabel = "已追更（点击取消）",
                                            unfollowedLabel = "追更本剧",
                                            onClick = { vm.toggleFollow(activeDetail) },
                                            modifier = Modifier.fillMaxWidth(),
                                        )
                                    }
                                    if ((currentLine?.episodes?.size ?: 0) > 0) {
                                        item {
                                            TvFocusCard(
                                                onClick = { drawer = TvPlayerDrawer.CACHE },
                                                cornerRadius = 12.dp,
                                                scaleOnFocus = 1.03f,
                                                modifier = Modifier.fillMaxWidth(),
                                            ) { focused ->
                                                Row(
                                                    modifier = Modifier.fillMaxWidth().padding(14.dp),
                                                    verticalAlignment = Alignment.CenterVertically,
                                                    horizontalArrangement = Arrangement.SpaceBetween,
                                                ) {
                                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                                        Icon(
                                                            Icons.Rounded.DownloadForOffline,
                                                            null,
                                                            tint = TvCinema.AccentCyan,
                                                            modifier = Modifier.size(18.dp),
                                                        )
                                                        Spacer(Modifier.width(8.dp))
                                                        Text(
                                                            "缓存视频到本机",
                                                            color = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                                                            fontSize = 15.sp,
                                                            fontWeight = FontWeight.Medium,
                                                        )
                                                    }
                                                    Text("选集", color = TvCinema.TextMuted, fontSize = 13.sp)
                                                }
                                            }
                                        }
                                    }
                                }
                                item {
                                    Text("弹幕", color = TvCinema.TextMuted, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                                    Spacer(Modifier.height(8.dp))
                                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                        listOf(true to "开", false to "关").forEach { (enabledOpt, label) ->
                                            val sel = danmakuEnabled == enabledOpt
                                            TvFocusCard(
                                                onClick = { if (danmakuEnabled != enabledOpt) vm.toggleDanmakuEnabled() },
                                                selected = sel,
                                                cornerRadius = 999.dp,
                                            ) { focused ->
                                                Text(
                                                    label,
                                                    color = if (sel || focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                                                    fontSize = 14.sp,
                                                    fontWeight = if (sel || focused) FontWeight.Bold else FontWeight.Medium,
                                                    modifier = Modifier.padding(horizontal = 22.dp, vertical = 8.dp),
                                                )
                                            }
                                        }
                                    }
                                }
                                if (canToggleHdr) {
                                    item {
                                        Text("HDR", color = TvCinema.TextMuted, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                                        Spacer(Modifier.height(8.dp))
                                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                            listOf(true to "开", false to "关").forEach { (enabledOpt, label) ->
                                                val sel = hdrEnabled == enabledOpt
                                                TvFocusCard(
                                                    onClick = {
                                                        if (hdrEnabled != enabledOpt) {
                                                            vm.setHdrEnabled(enabledOpt)
                                                            player.setHdrEnabled(enabledOpt)
                                                            activity?.window?.let { win ->
                                                                PlayerHdrWindowPolicy.applyWindowHdrPolicy(
                                                                    window = win,
                                                                    surfaceView = playerViewRef?.videoSurfaceView as? SurfaceView,
                                                                    isHdrVideo = pState.isHdrVideo,
                                                                    hdrEnabled = enabledOpt,
                                                                )
                                                            }
                                                        }
                                                    },
                                                    selected = sel,
                                                    cornerRadius = 999.dp,
                                                ) { focused ->
                                                    Text(
                                                        label,
                                                        color = if (sel || focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                                                        fontSize = 14.sp,
                                                        fontWeight = if (sel || focused) FontWeight.Bold else FontWeight.Medium,
                                                        modifier = Modifier.padding(horizontal = 22.dp, vertical = 8.dp),
                                                    )
                                                }
                                            }
                                        }
                                    }
                                }
                                item {
                                    Text("播放倍速", color = TvCinema.TextMuted, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                                    Spacer(Modifier.height(8.dp))
                                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                        listOf(1.0f, 1.25f, 1.5f, 2.0f).forEach { spd ->
                                            val sel = pState.speed == spd
                                            TvFocusCard(
                                                onClick = { player.setSpeed(spd) },
                                                selected = sel,
                                                cornerRadius = 999.dp,
                                            ) { focused ->
                                                Text(
                                                    "${spd}x",
                                                    color = if (sel || focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                                                    fontSize = 14.sp,
                                                    fontWeight = if (sel || focused) FontWeight.Bold else FontWeight.SemiBold,
                                                    modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
                                                )
                                            }
                                        }
                                    }
                                }
                                item {
                                    Text("画面比例", color = TvCinema.TextMuted, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                                    Spacer(Modifier.height(8.dp))
                                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                        listOf(
                                            AspectRatioFrameLayout.RESIZE_MODE_FIT to "适应",
                                            AspectRatioFrameLayout.RESIZE_MODE_ZOOM to "铺满",
                                            AspectRatioFrameLayout.RESIZE_MODE_FILL to "拉伸",
                                        ).forEach { (mode, label) ->
                                            val sel = resizeMode == mode
                                            TvFocusCard(
                                                onClick = { resizeMode = mode },
                                                selected = sel,
                                                cornerRadius = 999.dp,
                                            ) { focused ->
                                                Text(
                                                    label,
                                                    color = if (sel || focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                                                    fontSize = 14.sp,
                                                    fontWeight = if (sel || focused) FontWeight.Bold else FontWeight.Medium,
                                                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                                                )
                                            }
                                        }
                                    }
                                }
                                item {
                                    val curSec = (pState.positionMs / 1000L).toInt()
                                    val durSec = (pState.durationMs / 1000L).toInt()
                                    val canMarkIntro = curSec in 1..VodSkipPolicy.MAX_SKIP_SEC &&
                                        (durSec <= 0 || curSec < durSec - 15)
                                    Text("跳过片头", color = TvCinema.TextMuted, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                                    Spacer(Modifier.height(8.dp))
                                    LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                        items(VodSkipPolicy.PRESETS) { sec ->
                                            val sel = vodSkip.introSec == sec
                                            TvFocusCard(
                                                onClick = {
                                                    val saved = vm.saveVodSkipConfig(activeDetail, introSec = sec)
                                                    vodSkip = saved
                                                    if (
                                                        saved.introSec > 0 &&
                                                        pState.positionMs < saved.introSec * 1_000L &&
                                                        (pState.durationMs <= 0L || saved.introSec * 1_000L < pState.durationMs - 10_000L)
                                                    ) {
                                                        player.seekTo(saved.introSec * 1_000L)
                                                    }
                                                },
                                                selected = sel,
                                                cornerRadius = 999.dp,
                                            ) { focused ->
                                                Text(
                                                    if (sec == 0) "关闭" else "${sec}秒",
                                                    color = if (sel || focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                                                    fontSize = 14.sp,
                                                    fontWeight = if (sel || focused) FontWeight.Bold else FontWeight.Medium,
                                                    modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
                                                )
                                            }
                                        }
                                        if (vodSkip.introSec > 0 && vodSkip.introSec !in VodSkipPolicy.PRESETS) {
                                            item {
                                                TvFocusCard(
                                                    onClick = {},
                                                    selected = true,
                                                    cornerRadius = 999.dp,
                                                ) { _ ->
                                                    Text(
                                                        VodSkipPolicy.formatBadgeLabel(vodSkip.introSec),
                                                        color = TvCinema.AccentCyan,
                                                        fontSize = 14.sp,
                                                        fontWeight = FontWeight.Bold,
                                                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
                                                    )
                                                }
                                            }
                                        }
                                        if (canMarkIntro) {
                                            item {
                                                TvFocusCard(
                                                    onClick = {
                                                        vodSkip = vm.saveVodSkipConfig(activeDetail, introSec = curSec)
                                                    },
                                                    selected = false,
                                                    cornerRadius = 999.dp,
                                                ) { focused ->
                                                    Text(
                                                        "设为当前",
                                                        color = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                                                        fontSize = 14.sp,
                                                        fontWeight = if (focused) FontWeight.Bold else FontWeight.Medium,
                                                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
                                                    )
                                                }
                                            }
                                        }
                                    }
                                }
                                item {
                                    val curSec = (pState.positionMs / 1000L).toInt()
                                    val durSec = (pState.durationMs / 1000L).toInt()
                                    val remSec = (durSec - curSec).coerceAtLeast(0)
                                    val canMarkOutro = durSec > 60 &&
                                        remSec in 1..VodSkipPolicy.MAX_SKIP_SEC &&
                                        remSec < durSec - 15
                                    Text("跳过片尾", color = TvCinema.TextMuted, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                                    Spacer(Modifier.height(8.dp))
                                    LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                        items(VodSkipPolicy.PRESETS) { sec ->
                                            val sel = vodSkip.outroSec == sec
                                            TvFocusCard(
                                                onClick = {
                                                    val saved = vm.saveVodSkipConfig(activeDetail, outroSec = sec)
                                                    vodSkip = saved
                                                    if (saved.outroSec <= 0) {
                                                        outroSuppressedEpKey = ""
                                                    } else if (durSec > 60 && durSec - curSec <= saved.outroSec + 2) {
                                                        outroSuppressedEpKey = currentEpKey
                                                    }
                                                },
                                                selected = sel,
                                                cornerRadius = 999.dp,
                                            ) { focused ->
                                                Text(
                                                    if (sec == 0) "关闭" else "${sec}秒",
                                                    color = if (sel || focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                                                    fontSize = 14.sp,
                                                    fontWeight = if (sel || focused) FontWeight.Bold else FontWeight.Medium,
                                                    modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
                                                )
                                            }
                                        }
                                        if (vodSkip.outroSec > 0 && vodSkip.outroSec !in VodSkipPolicy.PRESETS) {
                                            item {
                                                TvFocusCard(
                                                    onClick = {},
                                                    selected = true,
                                                    cornerRadius = 999.dp,
                                                ) { _ ->
                                                    Text(
                                                        VodSkipPolicy.formatBadgeLabel(vodSkip.outroSec),
                                                        color = TvCinema.AccentCyan,
                                                        fontSize = 14.sp,
                                                        fontWeight = FontWeight.Bold,
                                                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
                                                    )
                                                }
                                            }
                                        }
                                        if (canMarkOutro) {
                                            item {
                                                TvFocusCard(
                                                    onClick = {
                                                        vodSkip = vm.saveVodSkipConfig(activeDetail, outroSec = remSec)
                                                        outroSuppressedEpKey = currentEpKey
                                                    },
                                                    selected = false,
                                                    cornerRadius = 999.dp,
                                                ) { focused ->
                                                    Text(
                                                        "设为当前",
                                                        color = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                                                        fontSize = 14.sp,
                                                        fontWeight = if (focused) FontWeight.Bold else FontWeight.Medium,
                                                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
                                                    )
                                                }
                                            }
                                        }
                                    }
                                }
                                if (!isOfflineMode) {
                                    item {
                                        TvFocusCard(
                                            onClick = { drawer = TvPlayerDrawer.LINES },
                                            cornerRadius = 12.dp,
                                            scaleOnFocus = 1.03f,
                                            modifier = Modifier.fillMaxWidth(),
                                        ) { focused ->
                                            Text(
                                                "切换播放线路 (${activeDetail.playLines.size} 条)",
                                                color = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                                                fontSize = 15.sp,
                                                fontWeight = FontWeight.Medium,
                                                modifier = Modifier.padding(14.dp),
                                            )
                                        }
                                    }
                                }
                                if (pState.audioTracks.size > 1) {
                                    item {
                                        Text("音轨选择", color = TvCinema.TextMuted, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                                        Spacer(Modifier.height(8.dp))
                                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                            pState.audioTracks.forEach { trk ->
                                                TvFocusCard(
                                                    onClick = { player.selectTrack(C.TRACK_TYPE_AUDIO, trk) },
                                                    selected = trk.selected,
                                                    cornerRadius = 10.dp,
                                                    scaleOnFocus = 1.03f,
                                                    modifier = Modifier.fillMaxWidth(),
                                                ) { focused ->
                                                    Text(
                                                        trk.label,
                                                        color = if (focused || trk.selected) TvCinema.AccentCyan else TvCinema.TextPrimary,
                                                        fontSize = 14.sp,
                                                        fontWeight = if (focused || trk.selected) FontWeight.Bold else FontWeight.Normal,
                                                        modifier = Modifier.padding(12.dp),
                                                    )
                                                }
                                            }
                                        }
                                    }
                                }
                                if (pState.subtitleTracks.isNotEmpty()) {
                                    item {
                                        Text("字幕选择", color = TvCinema.TextMuted, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                                        Spacer(Modifier.height(8.dp))
                                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                            val isSubOff = pState.subtitlesDisabled || pState.subtitleTracks.none { it.selected }
                                            TvFocusCard(
                                                onClick = { player.disableSubtitles() },
                                                selected = isSubOff,
                                                cornerRadius = 10.dp,
                                                scaleOnFocus = 1.03f,
                                                modifier = Modifier.fillMaxWidth(),
                                            ) { focused ->
                                                Text(
                                                    "关闭字幕",
                                                    color = if (focused || isSubOff) TvCinema.AccentCyan else TvCinema.TextPrimary,
                                                    fontSize = 14.sp,
                                                    fontWeight = if (focused || isSubOff) FontWeight.Bold else FontWeight.Normal,
                                                    modifier = Modifier.padding(12.dp),
                                                )
                                            }
                                            pState.subtitleTracks.forEach { sub ->
                                                TvFocusCard(
                                                    onClick = { player.selectTrack(C.TRACK_TYPE_TEXT, sub) },
                                                    selected = sub.selected,
                                                    cornerRadius = 10.dp,
                                                    scaleOnFocus = 1.03f,
                                                    modifier = Modifier.fillMaxWidth(),
                                                ) { focused ->
                                                    Text(
                                                        sub.label,
                                                        color = if (focused || sub.selected) TvCinema.AccentCyan else TvCinema.TextPrimary,
                                                        fontSize = 14.sp,
                                                        fontWeight = if (focused || sub.selected) FontWeight.Bold else FontWeight.Normal,
                                                        modifier = Modifier.padding(12.dp),
                                                    )
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        TvPlayerDrawer.CACHE -> {
                            TvCachePickerDrawerContent(
                                vm = vm,
                                detail = activeDetail,
                                lineIndex = lineIndex,
                                currentEpisodeIndex = episodeIndex,
                                onDismiss = { drawer = TvPlayerDrawer.NONE },
                                onOpenCacheManager = { vm.openOfflineCacheManager() },
                            )
                        }
                        TvPlayerDrawer.NONE -> {}
                    }
                }
            }
        }
    }
}

@Composable
private fun TvDanmakuOverlay(
    comments: List<DanmakuComment>,
    player: AuvMediaPlayer,
    episodeResetKey: String,
    modifier: Modifier = Modifier,
) {
    val density = LocalDensity.current
    val stageEngine = remember(episodeResetKey) { DanmakuStageEngine(topAreaRatio = 0.48f, maxLanes = 6) }
    val smoothClock = remember(episodeResetKey) { DanmakuSmoothClock() }
    val latestComments by rememberUpdatedState(comments)
    var frameTick by remember { mutableLongStateOf(0L) }

    val textSizePx = with(density) { 19.sp.toPx() }
    val strokeWidthPx = with(density) { 2.8.dp.toPx() }
    val laneHeightPx = textSizePx * 1.56f
    val topPaddingPx = with(density) { 22.dp.toPx() }

    val textPaintFlags =
        android.graphics.Paint.ANTI_ALIAS_FLAG or
            android.graphics.Paint.SUBPIXEL_TEXT_FLAG or
            android.graphics.Paint.LINEAR_TEXT_FLAG

    val fillPaint = remember(textSizePx) {
        android.graphics.Paint(textPaintFlags).apply {
            textSize = textSizePx
            typeface = android.graphics.Typeface.DEFAULT_BOLD
            style = android.graphics.Paint.Style.FILL
        }
    }
    val strokePaint = remember(textSizePx, strokeWidthPx) {
        android.graphics.Paint(textPaintFlags).apply {
            textSize = textSizePx
            typeface = android.graphics.Typeface.DEFAULT_BOLD
            style = android.graphics.Paint.Style.STROKE
            strokeWidth = strokeWidthPx
            strokeJoin = android.graphics.Paint.Join.ROUND
            color = 0xAA000000.toInt()
        }
    }
    val bitmapPaint = remember {
        android.graphics.Paint(
            android.graphics.Paint.ANTI_ALIAS_FLAG or android.graphics.Paint.FILTER_BITMAP_FLAG,
        ).apply {
            alpha = 0xCC
        }
    }
    val widthCache = remember(textSizePx) { HashMap<String, Float>(256) }
    val spriteCache = remember(textSizePx, strokeWidthPx) {
        object : LinkedHashMap<String, Bitmap>(128, 0.75f, true) {
            override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Bitmap>?): Boolean =
                size > 96
        }
    }

    LaunchedEffect(episodeResetKey) {
        stageEngine.reset()
        smoothClock.reset(player.exoPlayer.currentPosition.coerceAtLeast(0L))
        while (true) {
            if (!player.exoPlayer.isPlaying) {
                delay(120)
                continue
            }
            withFrameNanos { frameNs ->
                val exoPos = player.exoPlayer.currentPosition.coerceAtLeast(0L)
                val playing = player.exoPlayer.isPlaying
                val speed = player.exoPlayer.playbackParameters.speed
                smoothClock.step(
                    frameNanos = frameNs,
                    mediaPosMs = exoPos,
                    isPlaying = playing,
                    playbackSpeed = speed,
                )
                frameTick = frameNs
            }
        }
    }

    Canvas(modifier = modifier.clipToBounds()) {
        if (frameTick == -1L) return@Canvas
        val activeComments = latestComments
        if (activeComments.isEmpty()) return@Canvas

        val bullets = stageEngine.step(
            positionMs = smoothClock.currentPosMs,
            comments = activeComments,
            canvasWidthPx = size.width,
            canvasHeightPx = size.height,
            laneHeightPx = laneHeightPx,
            measureTextWidth = { txt ->
                if (widthCache.size > 600) widthCache.clear()
                widthCache.getOrPut(txt) { fillPaint.measureText(txt) }
            },
        )
        if (bullets.isEmpty()) return@Canvas

        val fm = fillPaint.fontMetrics
        val pad = kotlin.math.ceil(strokeWidthPx).toInt() + 2
        val textHeight = kotlin.math.ceil(fm.descent - fm.ascent).toInt().coerceAtLeast(1)
        val baselineInBmp = -fm.ascent + pad

        drawIntoCanvas { canvas ->
            val native = canvas.nativeCanvas
            for (b in bullets) {
                val key = "${b.comment.color}:${b.comment.text}"
                val sprite = spriteCache.getOrPut(key) {
                    val measured = widthCache.getOrPut(b.comment.text) { fillPaint.measureText(b.comment.text) }
                    val bmpW = (kotlin.math.ceil(measured).toInt() + pad * 2).coerceIn(1, 2048)
                    val bmpH = (textHeight + pad * 2).coerceIn(1, 256)
                    val bmp = Bitmap.createBitmap(bmpW, bmpH, Bitmap.Config.ARGB_8888)
                    val bmpCanvas = android.graphics.Canvas(bmp)
                    fillPaint.color = (b.comment.color and 0x00FFFFFF) or (0xFF shl 24)
                    bmpCanvas.drawText(b.comment.text, pad.toFloat(), baselineInBmp, strokePaint)
                    bmpCanvas.drawText(b.comment.text, pad.toFloat(), baselineInBmp, fillPaint)
                    bmp
                }
                val yTop = topPaddingPx + b.lane * laneHeightPx
                native.drawBitmap(sprite, b.xPx - pad, yTop - pad, bitmapPaint)
            }
        }
    }
}

private fun formatTvClock(ms: Long): String {
    val totalSec = (ms / 1000L).coerceAtLeast(0L)
    val h = totalSec / 3600L
    val m = (totalSec % 3600L) / 60L
    val s = totalSec % 60L
    return if (h > 0) "%d:%02d:%02d".format(h, m, s) else "%02d:%02d".format(m, s)
}

private fun formatTvSpeed(bps: Long): String {
    if (bps <= 0L) return ""
    val kb = bps / 1024.0
    return if (kb >= 1024.0) "%.1f MB/s".format(kb / 1024.0) else "%.0f KB/s".format(kb)
}
