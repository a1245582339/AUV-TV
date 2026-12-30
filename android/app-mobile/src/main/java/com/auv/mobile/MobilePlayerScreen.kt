package com.auv.mobile

import android.Manifest
import android.app.Activity
import android.content.Context
import android.content.pm.ActivityInfo
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.media.AudioManager
import android.os.Build
import android.provider.OpenableColumns
import android.provider.Settings
import android.view.SurfaceHolder
import android.view.SurfaceView
import android.view.ViewGroup
import android.view.WindowManager
import android.widget.FrameLayout
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.OpenInNew
import androidx.compose.material.icons.automirrored.rounded.SpeakerNotes
import androidx.compose.material.icons.automirrored.rounded.ViewList
import androidx.compose.material.icons.automirrored.rounded.VolumeOff
import androidx.compose.material.icons.automirrored.rounded.VolumeUp
import androidx.compose.material.icons.rounded.AspectRatio
import androidx.compose.material.icons.rounded.Audiotrack
import androidx.compose.material.icons.rounded.Brightness6
import androidx.compose.material.icons.rounded.DownloadForOffline
import androidx.compose.material.icons.rounded.FastForward
import androidx.compose.material.icons.rounded.FastRewind
import androidx.compose.material.icons.rounded.Forward10
import androidx.compose.material.icons.rounded.Fullscreen
import androidx.compose.material.icons.rounded.FullscreenExit
import androidx.compose.material.icons.rounded.HdrOff
import androidx.compose.material.icons.rounded.HdrOn
import androidx.compose.material.icons.rounded.MoreVert
import androidx.compose.material.icons.rounded.Pause
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Replay10
import androidx.compose.material.icons.rounded.SkipNext
import androidx.compose.material.icons.rounded.SpeakerNotesOff
import androidx.compose.material.icons.rounded.Speed
import androidx.compose.material.icons.rounded.Subtitles
import androidx.compose.material.icons.rounded.SwapHoriz
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Slider
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChanged
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import androidx.media3.common.C
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.CaptionStyleCompat
import androidx.media3.ui.PlayerView
import coil.compose.AsyncImage
import com.auv.core.AuvAnalytics
import com.auv.core.AuvMediaPlayer
import com.auv.core.DanmakuComment
import com.auv.core.DanmakuEpisodeSession
import com.auv.core.DanmakuQuery
import com.auv.core.DanmakuRepository
import com.auv.core.DanmakuSmoothClock
import com.auv.core.DanmakuStageEngine
import com.auv.core.ExternalSubtitle
import com.auv.core.MediaTitleNormalizer
import com.auv.core.NetdiskProviderResolver
import com.auv.core.OfflineCacheController
import com.auv.core.OfflineCacheStatus
import com.auv.core.OfflineStreamKind
import com.auv.core.PlayerGestureMath
import com.auv.core.PlayerHdrWindowPolicy
import com.auv.core.PlayerSlideGestureMode
import com.auv.core.StreamProbeResult
import com.auv.core.VodDetail
import com.auv.core.VodSkipPolicy
import com.auv.core.WatchHistoryItem
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.withContext

private enum class PlayerSheet { NONE, EPISODES, LINES, SPEED, TRACKS, MORE, CACHE }

private data class SlideGestureHudState(
    val mode: PlayerSlideGestureMode = PlayerSlideGestureMode.NONE,
    val fraction: Float = 0f,
    val seekTargetMs: Long = 0L,
    val seekDeltaMs: Long = 0L,
    val durationMs: Long = 0L,
)

@OptIn(ExperimentalMaterial3Api::class)
@androidx.annotation.OptIn(UnstableApi::class)
@Composable
fun MobilePlayerScreen(
    vm: MobileViewModel,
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
    val resolveState by vm.playerResolve.collectAsState()
    val liveDetail by vm.currentDetail.collectAsState()
    val lineProbes by vm.lineProbes.collectAsState()
    val follows by vm.follows.collectAsState()
    val danmakuEnabled by vm.danmakuEnabled.collectAsState()
    val hdrEnabled by vm.hdrEnabled.collectAsState()
    val offlineEntries by vm.offlineCacheEntries.collectAsState()
    val notifPermLauncher = rememberLauncherForActivityResult(
        ActivityResultContracts.RequestPermission(),
    ) { _ -> }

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
    val handleToggleFollow: () -> Unit = {
        val nowFollowed = vm.toggleFollow(activeDetail)
        if (nowFollowed && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
            val granted = ContextCompat.checkSelfPermission(
                context,
                Manifest.permission.POST_NOTIFICATIONS,
            ) == PackageManager.PERMISSION_GRANTED
            if (!granted) {
                notifPermLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
            }
        }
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

    // Sync selection when background detail hydration or Tier-2 relay resolution finishes
    // without disrupting an already-playing stream.
    LaunchedEffect(hydrationSeq) {
        if (hydrationSeq > 0) {
            lineIndex = initialLineIndex
            episodeIndex = initialEpisodeIndex
        }
    }
    var controlsVisible by remember { mutableStateOf(true) }
    var isFullscreen by remember { mutableStateOf(false) }
    var resizeMode by remember { mutableIntStateOf(AspectRatioFrameLayout.RESIZE_MODE_FIT) }
    var activeSheet by remember { mutableStateOf(PlayerSheet.NONE) }
    var throughputText by remember { mutableStateOf("") }
    var gestureHint by remember { mutableStateOf<String?>(null) }
    var slideHud by remember { mutableStateOf<SlideGestureHudState?>(null) }
    val audioManager = remember(context) {
        context.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
    }

    val failedLines = remember(activeDetail.vodId, episodeIndex) { mutableStateListOf<Int>() }

    val player = remember {
        AuvMediaPlayer(
            context = context,
            isTvLowMem = false,
            initialHdrEnabled = vm.hdrEnabled.value,
        )
    }
    val playbackState by player.state.collectAsState()
    var playerViewRef by remember { mutableStateOf<PlayerView?>(null) }
    var isAppForeground by remember { mutableStateOf(true) }
    val lifecycleOwner = LocalLifecycleOwner.current
    val configuration = LocalConfiguration.current
    val displaySupportsHdr = remember(activity) {
        PlayerHdrWindowPolicy.isDisplayHdrCapable(activity?.window)
    }
    val canToggleHdr = PlayerHdrWindowPolicy.canToggleHdrSmoothly(
        sdkInt = Build.VERSION.SDK_INT,
        isHdrVideo = playbackState.isHdrVideo,
        isDolbyVision = playbackState.isDolbyVision,
        displaySupportsHdr = displaySupportsHdr,
    )
    val useTextureViewForSdr = PlayerHdrWindowPolicy.shouldUseTextureViewForSdrOverride(
        sdkInt = Build.VERSION.SDK_INT,
        isHdrVideo = playbackState.isHdrVideo,
        hdrEnabled = hdrEnabled,
        isDolbyVision = playbackState.isDolbyVision,
    )

    val applyHdrToggle: (Boolean) -> Unit = { next ->
        vm.setHdrEnabled(next)
        player.setHdrEnabled(next)
        activity?.window?.let { win ->
            PlayerHdrWindowPolicy.applyWindowHdrPolicy(
                window = win,
                surfaceView = playerViewRef?.videoSurfaceView as? SurfaceView,
                isHdrVideo = player.state.value.isHdrVideo,
                hdrEnabled = next,
            )
        }
        gestureHint = if (next) "已开启 HDR" else "已关闭 HDR"
    }

    val localSubtitlePicker = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.OpenDocument(),
    ) { uri ->
        if (uri == null) return@rememberLauncherForActivityResult
        var displayName = uri.lastPathSegment?.substringAfterLast('/')?.trim().orEmpty()
        runCatching {
            context.contentResolver.query(uri, arrayOf(OpenableColumns.DISPLAY_NAME), null, null, null)?.use { c ->
                if (c.moveToFirst()) {
                    val nameIdx = c.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                    if (nameIdx >= 0) {
                        val n = c.getString(nameIdx)?.trim().orEmpty()
                        if (n.isNotEmpty()) displayName = n
                    }
                }
            }
        }
        val cleanName = displayName.ifBlank { "本地字幕" }
        val ext = cleanName.substringAfterLast('.', "").lowercase().takeIf { it in listOf("srt", "ass", "ssa", "vtt", "ttml") }
        player.addExternalSubtitle(
            ExternalSubtitle(
                url = uri.toString(),
                name = cleanName,
                format = ext,
            ),
        )
        vm.showToast("已加载外挂字幕：$cleanName")
    }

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
    val currentEpCacheEntry = remember(isOfflineMode, offlineEntries, currentEp?.url, activeDetail.vodName) {
        if (isOfflineMode || currentEp == null) null
        else offlineEntries.firstOrNull { it.episodeUrl == currentEp.url }
    }
    val isCurrentLinePlaying = playbackState.isPlaying || playbackState.videoWidth > 0

    val playerLineScope = "${activeDetail.siteKey}:${activeDetail.vodId}:$lineIndex"
    val portraitEpisodeListState = remember(playerLineScope) {
        val total = currentLine?.episodes?.size ?: 0
        LazyListState(firstVisibleItemIndex = if (total > 0) episodeIndex.coerceIn(0, total - 1) else 0)
    }
    val expandedPortraitEpisodes = remember(playerLineScope) { mutableStateMapOf<Int, Boolean>() }

    LaunchedEffect(playerLineScope, currentLine?.episodes?.size ?: 0) {
        val total = currentLine?.episodes?.size ?: 0
        if (
            total > 0 &&
            episodeIndex in 1 until total &&
            portraitEpisodeListState.firstVisibleItemIndex == 0 &&
            portraitEpisodeListState.firstVisibleItemScrollOffset == 0
        ) {
            portraitEpisodeListState.scrollToItem(episodeIndex)
        }
    }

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
        playbackState.videoWidth,
        playbackState.videoHeight,
        resolveState.stream?.resolutionLabel,
    ) {
        AuvMediaPlayer.formatVideoResolutionBadge(
            playbackState.videoWidth,
            playbackState.videoHeight,
            resolveState.stream?.resolutionLabel,
        )
    }

    var trackedStartedSeq by remember { mutableLongStateOf(-1L) }
    var trackedFailedSeq by remember { mutableLongStateOf(-1L) }

    LaunchedEffect(isCurrentLinePlaying, lineIndex, resolveState.resolveSeq) {
        if (isCurrentLinePlaying) {
            failedLines.remove(lineIndex)
            val bps = vm.repo.getProxyStats().bps.toLong()
            vm.markLinePlaybackHealthy(lineIndex, bps)
            if (resolveState.resolveSeq > 0L && trackedStartedSeq != resolveState.resolveSeq) {
                trackedStartedSeq = resolveState.resolveSeq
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

    LaunchedEffect(playbackState.errorMessage, resolveState.resolveSeq, resolveState.error) {
        val playerErr = playbackState.errorMessage
        if (playerErr != null && resolveState.error == null && resolveState.resolveSeq > 0L && trackedFailedSeq != resolveState.resolveSeq) {
            trackedFailedSeq = resolveState.resolveSeq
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
                    val inPip = Build.VERSION.SDK_INT >= Build.VERSION_CODES.N &&
                        activity?.isInPictureInPictureMode == true
                    if (!inPip) isAppForeground = false
                    val st = player.state.value
                    if (isOfflineMode) {
                        val eid = latestOfflineEntryId
                        if (eid != null && st.positionMs > 2_000L && latestPendingResumeMs == 0L) {
                            vm.updateOfflineWatchProgress(eid, st.positionMs, st.durationMs)
                        }
                    } else if (latestDetail.playLines.isNotEmpty() && st.positionMs > 2_000L && latestPendingResumeMs == 0L) {
                        // Persist locally immediately; MainActivity ON_STOP -> vm.onAppBackgrounded() performs the single quiet sync push
                        vm.recordPlaybackProgress(latestDetail, latestLineIndex, latestEpisodeIndex, st.positionMs, st.durationMs, triggerSync = false)
                    }
                    player.onAppBackgrounded(inPictureInPicture = inPip)
                    if (!inPip) {
                        playerViewRef?.onPause()
                    }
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

    LaunchedEffect(isFullscreen) {
        if (activity != null) {
            PlayerHdrWindowPolicy.applyWindowHdrPolicy(
                window = activity.window,
                surfaceView = playerViewRef?.videoSurfaceView as? SurfaceView,
                isHdrVideo = playbackState.isHdrVideo,
                hdrEnabled = hdrEnabled,
            )
            activity.requestedOrientation = if (isFullscreen) {
                ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            } else {
                ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
            }
            PlayerHdrWindowPolicy.applyFullscreenSystemUi(activity.window, isFullscreen)
        }
    }

    // Re-apply immersive system bars and window HDR policy after orientation settles (matching
    // FongMi/TV's onConfigurationChanged), WITHOUT destroying or recreating the live SurfaceView.
    LaunchedEffect(configuration.orientation, isFullscreen, playbackState.isHdrVideo, hdrEnabled, playerViewRef) {
        val win = activity?.window ?: return@LaunchedEffect
        val sv = playerViewRef?.videoSurfaceView as? SurfaceView
        PlayerHdrWindowPolicy.applyWindowHdrPolicy(
            window = win,
            surfaceView = sv,
            isHdrVideo = playbackState.isHdrVideo,
            hdrEnabled = hdrEnabled,
        )
        if (isFullscreen) {
            PlayerHdrWindowPolicy.applyFullscreenSystemUi(win, true)
        }
    }

    // ColorOS / OxygenOS / RealmeOS fullscreen landscape HWC HDR anchor: keeps multi-window HDR
    // luminance active after system bars hide (same mechanism as Portrait status bar / Volume OSD).
    DisposableEffect(activity, isFullscreen, configuration.orientation, playbackState.isHdrVideo, hdrEnabled) {
        var anchorPopup: android.widget.PopupWindow? = null
        val shouldAnchor = isFullscreen &&
            playbackState.isHdrVideo &&
            hdrEnabled &&
            PlayerHdrWindowPolicy.requiresOplusFullscreenHdrAnchor()
        if (shouldAnchor && activity != null) {
            val decor = activity.window?.decorView
            val attachRunnable = Runnable {
                if (anchorPopup == null) {
                    anchorPopup = PlayerHdrWindowPolicy.attachOplusFullscreenHdrAnchor(activity)
                }
            }
            decor?.postDelayed(attachRunnable, 120L)
            onDispose {
                decor?.removeCallbacks(attachRunnable)
                PlayerHdrWindowPolicy.dismissOplusFullscreenHdrAnchor(anchorPopup)
                anchorPopup = null
            }
        } else {
            onDispose {}
        }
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
            if (activity != null) {
                activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
                val lp = activity.window.attributes
                if (lp.screenBrightness >= 0f) {
                    lp.screenBrightness = WindowManager.LayoutParams.BRIGHTNESS_OVERRIDE_NONE
                    activity.window.attributes = lp
                }
                PlayerHdrWindowPolicy.restoreDefaultWindowPolicy(activity.window)
                PlayerHdrWindowPolicy.applyFullscreenSystemUi(activity.window, false)
            }
        }
    }

    BackHandler {
        when {
            activeSheet != PlayerSheet.NONE -> activeSheet = PlayerSheet.NONE
            isFullscreen -> isFullscreen = false
            else -> onBack()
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

    LaunchedEffect(isOfflineMode, resolveState.resolveSeq, resolveState.stream?.streamUrl) {
        if (isOfflineMode) return@LaunchedEffect
        val stream = resolveState.stream ?: return@LaunchedEffect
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
            vm.resolveCurrentEpisode(activeDetail, lineIndex, episodeIndex)
        }
        return true
    }

    // Progress polling & throughput telemetry (strictly honors user-selected line; NEVER auto-switches lines)
    LaunchedEffect(isAppForeground, isOfflineMode, activeOfflineEntry?.entryId, activeDetail.playLines.size, lineIndex, episodeIndex) {
        if (!isAppForeground) return@LaunchedEffect
        while (true) {
            delay(1000)
            player.pollProgress()
            val st = player.state.value
            if (isOfflineMode) {
                throughputText = ""
                val eid = activeOfflineEntry?.entryId
                if (eid != null && st.positionMs > 3_000L && st.isPlaying && pendingResumeMs == 0L) {
                    vm.updateOfflineWatchProgress(eid, st.positionMs, st.durationMs)
                }
            } else {
                val stats = vm.repo.getProxyStats()
                throughputText = formatSpeed(stats.bps.toLong())
                if (activeDetail.playLines.isNotEmpty() && st.positionMs > 5_000L && st.isPlaying && pendingResumeMs == 0L) {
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
                    gestureHint = "已跳过片尾"
                }
            }
        }
    }

    LaunchedEffect(controlsVisible, playbackState.isPlaying, activeSheet) {
        if (controlsVisible && playbackState.isPlaying && activeSheet == PlayerSheet.NONE) {
            delay(4500)
            controlsVisible = false
        }
    }

    LaunchedEffect(gestureHint) {
        if (gestureHint != null) {
            delay(1600)
            gestureHint = null
        }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .then(
                if (isFullscreen) {
                    Modifier.background(Color.Black)
                } else {
                    Modifier.cinemaAmbientCanvas()
                },
            ),
    ) {
        if (!isFullscreen && activeDetail.vodPic.isNotBlank()) {
            AsyncImage(
                model = vm.repo.buildPosterProxyUrl(activeDetail.vodPic),
                contentDescription = null,
                contentScale = ContentScale.Crop,
                modifier = Modifier
                    .fillMaxSize()
                    .blur(32.dp)
                    .alpha(0.28f),
            )
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(
                        Brush.verticalGradient(
                            listOf(Color(0xCC0B0F19), Color(0xF20B0F19)),
                        ),
                    ),
            )
        }

        Column(modifier = Modifier.fillMaxSize()) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .then(
                        if (isFullscreen) {
                            Modifier.fillMaxSize()
                        } else {
                            Modifier
                                .statusBarsPadding()
                                .aspectRatio(16f / 9f)
                        },
                    )
                    .background(Color.Black)
                    .pointerInput(Unit) {
                        val edgeMarginPx = 28.dp.toPx()
                        val touchSlopPx = viewConfiguration.touchSlop
                        awaitEachGesture {
                            val down = awaitFirstDown(requireUnconsumed = false)
                            val stageW = size.width.toFloat()
                            val stageH = size.height.toFloat()
                            if (
                                PlayerGestureMath.isInEdgeExclusionZone(
                                    x = down.position.x,
                                    y = down.position.y,
                                    width = stageW,
                                    height = stageH,
                                    edgeMarginPx = edgeMarginPx,
                                )
                            ) {
                                return@awaitEachGesture
                            }

                            val startPos = down.position
                            var mode = PlayerSlideGestureMode.NONE
                            val startPlaybackMs = player.exoPlayer.currentPosition.coerceAtLeast(0L)
                            val totalDurationMs = player.exoPlayer.duration.coerceAtLeast(0L)
                            val maxVol = (audioManager?.getStreamMaxVolume(AudioManager.STREAM_MUSIC) ?: 15)
                                .coerceAtLeast(1)
                            val startVolFraction = (
                                (audioManager?.getStreamVolume(AudioManager.STREAM_MUSIC) ?: 0).toFloat() /
                                    maxVol.toFloat()
                                ).coerceIn(0f, 1f)
                            var lastAppliedVolIdx =
                                audioManager?.getStreamVolume(AudioManager.STREAM_MUSIC) ?: -1

                            val startBrightness = run {
                                val winVal = activity?.window?.attributes?.screenBrightness ?: -1f
                                if (winVal >= 0f) {
                                    winVal.coerceIn(0.01f, 1f)
                                } else {
                                    val sys = runCatching {
                                        Settings.System.getInt(
                                            context.contentResolver,
                                            Settings.System.SCREEN_BRIGHTNESS,
                                            128,
                                        )
                                    }.getOrDefault(128)
                                    (sys / 255f).coerceIn(0.05f, 1f)
                                }
                            }

                            var committedSeekMs: Long? = null
                            var cancelled = false

                            while (true) {
                                val event = awaitPointerEvent()
                                val change = event.changes.firstOrNull { it.id == down.id }
                                    ?: event.changes.firstOrNull()
                                if (change == null) break
                                if (!change.pressed) {
                                    if (mode != PlayerSlideGestureMode.NONE) {
                                        change.consume()
                                    }
                                    break
                                }
                                // Multi-touch cancels single-finger slide gesture cleanly
                                if (event.changes.count { it.pressed } > 1) {
                                    cancelled = true
                                    break
                                }
                                val totalDx = change.position.x - startPos.x
                                val totalDy = change.position.y - startPos.y

                                if (mode == PlayerSlideGestureMode.NONE) {
                                    val detected = PlayerGestureMath.classifySlideGesture(
                                        startX = startPos.x,
                                        stageWidth = stageW,
                                        totalDx = totalDx,
                                        totalDy = totalDy,
                                        touchSlopPx = touchSlopPx,
                                    )
                                    if (detected == PlayerSlideGestureMode.SEEK && totalDurationMs <= 0L) {
                                        // Live/unknown-duration stream: do not lock horizontal seek
                                        continue
                                    }
                                    if (detected != PlayerSlideGestureMode.NONE) {
                                        mode = detected
                                    }
                                }

                                if (mode != PlayerSlideGestureMode.NONE && change.positionChanged()) {
                                    change.consume()
                                    when (mode) {
                                        PlayerSlideGestureMode.SEEK -> {
                                            val res = PlayerGestureMath.computeSeekTarget(
                                                startPositionMs = startPlaybackMs,
                                                durationMs = totalDurationMs,
                                                totalDxPx = totalDx,
                                                stageWidthPx = stageW,
                                            )
                                            committedSeekMs = res.targetMs
                                            val frac = if (totalDurationMs > 0L) {
                                                (res.targetMs.toFloat() / totalDurationMs.toFloat()).coerceIn(0f, 1f)
                                            } else {
                                                0f
                                            }
                                            slideHud = SlideGestureHudState(
                                                mode = PlayerSlideGestureMode.SEEK,
                                                fraction = frac,
                                                seekTargetMs = res.targetMs,
                                                seekDeltaMs = res.deltaMs,
                                                durationMs = totalDurationMs,
                                            )
                                        }
                                        PlayerSlideGestureMode.BRIGHTNESS -> {
                                            val nextBright = PlayerGestureMath.computeVerticalFraction(
                                                startFraction = startBrightness,
                                                totalDyPx = totalDy,
                                                stageHeightPx = stageH,
                                                minVal = 0.01f,
                                                maxVal = 1f,
                                            )
                                            if (activity != null) {
                                                val lp = activity.window.attributes
                                                lp.screenBrightness = nextBright
                                                activity.window.attributes = lp
                                            }
                                            slideHud = SlideGestureHudState(
                                                mode = PlayerSlideGestureMode.BRIGHTNESS,
                                                fraction = nextBright,
                                            )
                                        }
                                        PlayerSlideGestureMode.VOLUME -> {
                                            val nextVolFrac = PlayerGestureMath.computeVerticalFraction(
                                                startFraction = startVolFraction,
                                                totalDyPx = totalDy,
                                                stageHeightPx = stageH,
                                                minVal = 0f,
                                                maxVal = 1f,
                                            )
                                            val targetIdx = PlayerGestureMath.fractionToVolumeIndex(nextVolFrac, maxVol)
                                            if (audioManager != null && targetIdx != lastAppliedVolIdx) {
                                                audioManager.setStreamVolume(
                                                    AudioManager.STREAM_MUSIC,
                                                    targetIdx,
                                                    0,
                                                )
                                                lastAppliedVolIdx = targetIdx
                                            }
                                            slideHud = SlideGestureHudState(
                                                mode = PlayerSlideGestureMode.VOLUME,
                                                fraction = nextVolFrac,
                                            )
                                        }
                                        PlayerSlideGestureMode.NONE -> Unit
                                    }
                                }
                            }

                            if (!cancelled && mode == PlayerSlideGestureMode.SEEK && committedSeekMs != null) {
                                val skipCfg = latestVodSkip
                                if (
                                    skipCfg.outroSec > 0 &&
                                    totalDurationMs > 60_000L &&
                                    totalDurationMs - committedSeekMs <= skipCfg.outroSec * 1_000L
                                ) {
                                    outroSuppressedEpKey = latestEpKey
                                }
                                player.seekTo(committedSeekMs)
                            }
                            if (mode != PlayerSlideGestureMode.NONE) {
                                slideHud = null
                            }
                        }
                    }
                    .pointerInput(Unit) {
                        detectTapGestures(
                            onTap = { controlsVisible = !controlsVisible },
                            onDoubleTap = {
                                val willPause = player.state.value.isPlaying
                                togglePauseWithSync()
                                gestureHint = if (willPause) "已暂停" else "继续播放"
                            },
                        )
                    },
            ) {
                key(useTextureViewForSdr) {
                    AndroidView(
                        factory = { ctx ->
                            PlayerHdrWindowPolicy.createPlayerView(ctx, useTextureViewForSdr).apply {
                                useController = false
                                keepScreenOn = true
                                layoutParams = FrameLayout.LayoutParams(
                                    ViewGroup.LayoutParams.MATCH_PARENT,
                                    ViewGroup.LayoutParams.MATCH_PARENT,
                                )
                                (videoSurfaceView as? SurfaceView)?.let { sv ->
                                    sv.holder.addCallback(
                                        object : SurfaceHolder.Callback {
                                            override fun surfaceCreated(holder: SurfaceHolder) {
                                                val st = player.state.value
                                                activity?.window?.let { win ->
                                                    PlayerHdrWindowPolicy.applyWindowHdrPolicy(
                                                        window = win,
                                                        surfaceView = sv,
                                                        isHdrVideo = st.isHdrVideo,
                                                        hdrEnabled = st.hdrEnabled,
                                                    )
                                                }
                                            }

                                            override fun surfaceChanged(
                                                holder: SurfaceHolder,
                                                format: Int,
                                                width: Int,
                                                height: Int,
                                            ) {
                                                val st = player.state.value
                                                activity?.window?.let { win ->
                                                    PlayerHdrWindowPolicy.applyWindowHdrPolicy(
                                                        window = win,
                                                        surfaceView = sv,
                                                        isHdrVideo = st.isHdrVideo,
                                                        hdrEnabled = st.hdrEnabled,
                                                    )
                                                }
                                            }

                                            override fun surfaceDestroyed(holder: SurfaceHolder) {}
                                        },
                                    )
                                }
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
                        update = { pv ->
                            if (pv.player !== player.exoPlayer) pv.player = player.exoPlayer
                            pv.resizeMode = resizeMode
                            playerViewRef = pv
                        },
                        onRelease = { pv ->
                            pv.player = null
                            if (playerViewRef === pv) playerViewRef = null
                        },
                        modifier = Modifier.fillMaxSize(),
                    )
                }

                // Only mount danmaku Canvas when comments exist so 4K HDR videos with no danmaku
                // never keep a 120fps fullscreen SDR Compose overlay above the rotated SurfaceView.
                if (danmakuEnabled && danmakuComments.isNotEmpty()) {
                    MobileDanmakuOverlay(
                        comments = danmakuComments,
                        player = player,
                        isFullscreen = isFullscreen,
                        episodeResetKey = "${activeDetail.vodId}::$episodeIndex::$danmakuEpisodeName",
                        modifier = Modifier.fillMaxSize(),
                    )
                }

                val errMsg = resolveState.error ?: playbackState.errorMessage
                val isLoadingOrBuffering = resolveState.loading || (playbackState.isBuffering && errMsg == null)

                if (isLoadingOrBuffering) {
                    Column(
                        modifier = Modifier
                            .align(Alignment.Center)
                            .frostedModalSurface(RoundedCornerShape(16.dp))
                            .padding(horizontal = 20.dp, vertical = 14.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        CircularProgressIndicator(
                            color = CinemaTheme.AccentCyan,
                            strokeWidth = 2.5.dp,
                            modifier = Modifier.size(28.dp),
                        )
                        Spacer(Modifier.height(8.dp))
                        Text(
                            text = resolveState.stageHint
                                ?: if (resolveState.loading) "正在解析高清直链..." else "缓冲中 $throughputText",
                            color = CinemaTheme.TextPrimary,
                            fontSize = 12.sp,
                        )
                    }
                }

                slideHud?.let { hud ->
                    val pct = (hud.fraction * 100f).toInt().coerceIn(0, 100)
                    val hudIcon = when (hud.mode) {
                        PlayerSlideGestureMode.SEEK ->
                            if (hud.seekDeltaMs >= 0L) Icons.Rounded.FastForward else Icons.Rounded.FastRewind
                        PlayerSlideGestureMode.BRIGHTNESS -> Icons.Rounded.Brightness6
                        PlayerSlideGestureMode.VOLUME ->
                            if (pct == 0) Icons.AutoMirrored.Rounded.VolumeOff else Icons.AutoMirrored.Rounded.VolumeUp
                        PlayerSlideGestureMode.NONE -> Icons.Rounded.FastForward
                    }
                    val hudTitle = when (hud.mode) {
                        PlayerSlideGestureMode.SEEK -> {
                            val sign = if (hud.seekDeltaMs >= 0L) "+" else "-"
                            val absDeltaSec = kotlin.math.abs(hud.seekDeltaMs) / 1000L
                            "${formatClock(hud.seekTargetMs)} / ${formatClock(hud.durationMs)}  ($sign${absDeltaSec}s)"
                        }
                        PlayerSlideGestureMode.BRIGHTNESS -> "亮度 $pct%"
                        PlayerSlideGestureMode.VOLUME -> "音量 $pct%"
                        PlayerSlideGestureMode.NONE -> ""
                    }
                    Column(
                        modifier = Modifier
                            .align(Alignment.Center)
                            .width(196.dp)
                            .frostedModalSurface(RoundedCornerShape(16.dp))
                            .padding(horizontal = 16.dp, vertical = 12.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Icon(
                                hudIcon,
                                contentDescription = null,
                                tint = CinemaTheme.AccentCyan,
                                modifier = Modifier.size(18.dp),
                            )
                            Text(
                                text = hudTitle,
                                color = CinemaTheme.TextPrimary,
                                fontSize = 13.sp,
                                fontWeight = FontWeight.SemiBold,
                                maxLines = 1,
                                softWrap = false,
                            )
                        }
                        Spacer(Modifier.height(10.dp))
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .height(4.dp)
                                .clip(RoundedCornerShape(999.dp))
                                .background(Color(0x3DFFFFFF)),
                        ) {
                            Box(
                                modifier = Modifier
                                    .fillMaxWidth(hud.fraction.coerceIn(0f, 1f))
                                    .fillMaxHeight()
                                    .clip(RoundedCornerShape(999.dp))
                                    .background(CinemaTheme.AccentCyan),
                            )
                        }
                    }
                }

                gestureHint?.let { hint ->
                    Box(
                        modifier = Modifier
                            .align(Alignment.TopCenter)
                            .padding(top = 56.dp)
                            .frostedModalSurface(RoundedCornerShape(999.dp))
                            .padding(horizontal = 18.dp, vertical = 8.dp),
                    ) {
                        Text(hint, color = CinemaTheme.TextPrimary, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
                    }
                }

                if (errMsg != null && !resolveState.loading) {
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .background(Color(0xE0080C15)),
                        contentAlignment = Alignment.Center,
                    ) {
                        Column(
                            modifier = Modifier
                                .padding(20.dp)
                                .frostedModalSurface(RoundedCornerShape(20.dp))
                                .padding(20.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                        ) {
                            Text(errMsg, color = CinemaTheme.TextPrimary, fontSize = 13.5.sp, maxLines = 3, overflow = TextOverflow.Ellipsis)
                            Spacer(Modifier.height(14.dp))
                            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                if (resolveState.authProvider != null) {
                                    val loginLabel = "登录${NetdiskProviderResolver.displayName(resolveState.authProvider)}"
                                    WhitePrimaryPill(loginLabel) { onRequestDriveLogin(resolveState.authProvider!!) }
                                } else {
                                    WhitePrimaryPill("重试") {
                                        if (activeDetail.playLines.isEmpty() && pendingHistoryItem != null) {
                                            vm.openHistoryItem(pendingHistoryItem)
                                        } else {
                                            pendingResumeMs = player.state.value.positionMs.takeIf { it > 2_000L } ?: pendingResumeMs
                                            vm.resolveCurrentEpisode(activeDetail, lineIndex, episodeIndex)
                                        }
                                    }
                                }
                                if (activeDetail.playLines.size > 1) {
                                    FrostedGlassPill("切换线路") {
                                        activeSheet = PlayerSheet.LINES
                                    }
                                } else if (activeDetail.playLines.isEmpty() && activeDetail.vodName.isNotBlank()) {
                                    FrostedGlassPill("搜索其他源") {
                                        onSearchOtherSites(activeDetail.vodName)
                                    }
                                }
                                FrostedGlassPill("返回", onClick = onBack)
                            }
                        }
                    }
                }

                androidx.compose.animation.AnimatedVisibility(
                    visible = controlsVisible && errMsg == null,
                    enter = fadeIn(),
                    exit = fadeOut(),
                    modifier = Modifier.fillMaxSize(),
                ) {
                    Box(modifier = Modifier.fillMaxSize()) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .align(Alignment.TopCenter)
                                .background(
                                    Brush.verticalGradient(
                                        listOf(Color(0xEB060A12), Color(0x7A060A12), Color.Transparent),
                                    ),
                                )
                                .padding(horizontal = 6.dp, vertical = 6.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            IconButton(
                                onClick = { if (isFullscreen) isFullscreen = false else onBack() },
                                modifier = Modifier.size(38.dp),
                            ) {
                                Icon(Icons.AutoMirrored.Rounded.ArrowBack, "返回", tint = CinemaTheme.TextPrimary, modifier = Modifier.size(22.dp))
                            }
                            Column(modifier = Modifier.weight(1f).padding(end = 4.dp)) {
                                val headerEpLabel = currentEp?.name?.takeIf { it.isNotBlank() }
                                    ?: pendingEpisodeName.takeIf { it.isNotBlank() }
                                Text(
                                    text = "${activeDetail.vodName}${headerEpLabel?.let { " · $it" }.orEmpty()}",
                                    color = CinemaTheme.TextPrimary,
                                    fontSize = 14.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                                ) {
                                    resolutionBadge?.let { lbl ->
                                        Box(
                                            modifier = Modifier
                                                .clip(RoundedCornerShape(5.dp))
                                                .background(CinemaTheme.WarmBadgeBg)
                                                .border(0.65.dp, CinemaTheme.WarmBadgeBorder, RoundedCornerShape(5.dp))
                                                .padding(horizontal = 6.dp, vertical = 1.dp),
                                        ) {
                                            Text(lbl, color = CinemaTheme.WarmBadgeText, fontSize = 10.sp, fontWeight = FontWeight.Bold)
                                        }
                                    }
                                    if (playbackState.isHdrVideo) {
                                        val hdrBadgeText = playbackState.hdrFormatLabel ?: "HDR"
                                        Box(
                                            modifier = Modifier
                                                .clip(RoundedCornerShape(5.dp))
                                                .background(
                                                    if (hdrEnabled) CinemaTheme.AccentCyanSoft else Color(0x331B263B),
                                                )
                                                .border(
                                                    0.65.dp,
                                                    if (hdrEnabled) CinemaTheme.AccentCyanBorder else CinemaTheme.GlassBorder,
                                                    RoundedCornerShape(5.dp),
                                                )
                                                .padding(horizontal = 6.dp, vertical = 1.dp),
                                        ) {
                                            Text(
                                                hdrBadgeText,
                                                color = if (hdrEnabled) CinemaTheme.AccentCyan else CinemaTheme.TextMuted,
                                                fontSize = 10.sp,
                                                fontWeight = FontWeight.Bold,
                                            )
                                        }
                                    }
                                    if (isOfflineMode) {
                                        Box(
                                            modifier = Modifier
                                                .clip(RoundedCornerShape(5.dp))
                                                .background(CinemaTheme.AccentCyanSoft)
                                                .border(0.65.dp, CinemaTheme.AccentCyanBorder, RoundedCornerShape(5.dp))
                                                .padding(horizontal = 6.dp, vertical = 1.dp),
                                        ) {
                                            Text("本地离线", color = CinemaTheme.AccentCyan, fontSize = 10.sp, fontWeight = FontWeight.Bold)
                                        }
                                    }
                                    if (throughputText.isNotEmpty()) {
                                        Text(throughputText, color = CinemaTheme.AccentCyan, fontSize = 11.sp)
                                    }
                                }
                            }
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(2.dp),
                            ) {
                                if (isFullscreen && isOfflineMode && activeOfflineEntry != null) {
                                    Row(
                                        modifier = Modifier
                                            .clip(RoundedCornerShape(999.dp))
                                            .frostedGlass(RoundedCornerShape(999.dp))
                                            .clickable {
                                                isFullscreen = false
                                                vm.openOfflineSeriesDetail(activeOfflineEntry)
                                            }
                                            .padding(horizontal = 10.dp, vertical = 6.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Icon(
                                            Icons.AutoMirrored.Rounded.OpenInNew,
                                            contentDescription = "视频详情",
                                            tint = CinemaTheme.AccentCyan,
                                            modifier = Modifier.size(14.dp),
                                        )
                                        Spacer(Modifier.width(4.dp))
                                        Text("详情", color = CinemaTheme.TextPrimary, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                                    }
                                }
                                if (isFullscreen && !isOfflineMode) {
                                    if ((currentLine?.episodes?.size ?: 0) > 0) {
                                        IconButton(
                                            onClick = { activeSheet = PlayerSheet.CACHE },
                                            modifier = Modifier.size(38.dp),
                                        ) {
                                            Icon(
                                                Icons.Rounded.DownloadForOffline,
                                                "缓存视频",
                                                tint = if (currentEpCacheEntry?.isCompleted == true) CinemaTheme.Success
                                                else if (activeSheet == PlayerSheet.CACHE) CinemaTheme.AccentCyan
                                                else CinemaTheme.TextPrimary,
                                                modifier = Modifier.size(20.dp),
                                            )
                                        }
                                    }
                                    CinemaFollowButton(
                                        isFollowed = isFollowed,
                                        compact = true,
                                        onClick = handleToggleFollow,
                                    )
                                }
                                IconButton(
                                    onClick = { activeSheet = PlayerSheet.MORE },
                                    modifier = Modifier.size(38.dp),
                                ) {
                                    Icon(
                                        Icons.Rounded.MoreVert,
                                        "更多",
                                        tint = if (activeSheet == PlayerSheet.MORE) CinemaTheme.AccentCyan else CinemaTheme.TextPrimary,
                                        modifier = Modifier.size(21.dp),
                                    )
                                }
                            }
                        }

                        if (!isLoadingOrBuffering) {
                            Row(
                                modifier = Modifier.align(Alignment.Center),
                                horizontalArrangement = Arrangement.spacedBy(26.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Box(
                                    modifier = Modifier
                                        .size(40.dp)
                                        .frostedGlass(CircleShape, elevated = true)
                                        .clickable { player.seekBy(-10_000L) },
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Icon(Icons.Rounded.Replay10, "快退10秒", tint = CinemaTheme.TextPrimary, modifier = Modifier.size(22.dp))
                                }
                                Box(
                                    modifier = Modifier
                                        .size(56.dp)
                                        .shadow(
                                            elevation = 14.dp,
                                            shape = CircleShape,
                                            ambientColor = CinemaTheme.PrimaryCtaGlow,
                                            spotColor = CinemaTheme.PrimaryCtaGlow,
                                        )
                                        .clip(CircleShape)
                                        .background(CinemaTheme.PrimaryCtaBrush)
                                        .clickable { togglePauseWithSync() },
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Icon(
                                        imageVector = if (playbackState.isPlaying) Icons.Rounded.Pause else Icons.Rounded.PlayArrow,
                                        contentDescription = "播放暂停",
                                        tint = CinemaTheme.PureWhite,
                                        modifier = Modifier.size(30.dp),
                                    )
                                }
                                Box(
                                    modifier = Modifier
                                        .size(40.dp)
                                        .frostedGlass(CircleShape, elevated = true)
                                        .clickable { player.seekBy(10_000L) },
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Icon(Icons.Rounded.Forward10, "快进10秒", tint = CinemaTheme.TextPrimary, modifier = Modifier.size(22.dp))
                                }
                            }
                        }

                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .align(Alignment.BottomCenter)
                                .background(
                                    Brush.verticalGradient(
                                        listOf(Color.Transparent, Color(0x88060A12), Color(0xEE060A12)),
                                    ),
                                )
                                .padding(horizontal = if (isFullscreen) 18.dp else 12.dp, vertical = 6.dp),
                        ) {
                            val dur = playbackState.durationMs
                            val progress = if (dur > 0L) (playbackState.positionMs.toFloat() / dur.toFloat()).coerceIn(0f, 1f) else 0f
                            val bufferedFrac = if (dur > 0L) (playbackState.bufferedMs.toFloat() / dur.toFloat()).coerceIn(0f, 1f) else 0f
                            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                                Text(formatClock(playbackState.positionMs), color = CinemaTheme.TextPrimary, fontSize = 11.sp)
                                Slider(
                                    value = progress,
                                    onValueChange = { frac ->
                                        if (dur > 0L) {
                                            val targetMs = (frac * dur).toLong()
                                            if (
                                                vodSkip.outroSec > 0 &&
                                                dur > 60_000L &&
                                                dur - targetMs <= vodSkip.outroSec * 1_000L
                                            ) {
                                                outroSuppressedEpKey = currentEpKey
                                            }
                                            player.seekTo(targetMs)
                                        }
                                    },
                                    modifier = Modifier
                                        .weight(1f)
                                        .height(28.dp)
                                        .padding(horizontal = 6.dp),
                                    thumb = {
                                        Box(
                                            modifier = Modifier
                                                .size(14.dp)
                                                .shadow(
                                                    elevation = 6.dp,
                                                    shape = CircleShape,
                                                    ambientColor = CinemaTheme.AccentCyan,
                                                    spotColor = CinemaTheme.AccentCyan,
                                                )
                                                .clip(CircleShape)
                                                .background(CinemaTheme.PureWhite)
                                                .border(2.dp, CinemaTheme.AccentCyan, CircleShape),
                                        )
                                    },
                                    track = { sliderState ->
                                        val rangeSpan = (sliderState.valueRange.endInclusive - sliderState.valueRange.start)
                                            .coerceAtLeast(0.0001f)
                                        val fraction = ((sliderState.value - sliderState.valueRange.start) / rangeSpan)
                                            .coerceIn(0f, 1f)
                                        Box(
                                            modifier = Modifier
                                                .fillMaxWidth()
                                                .height(4.dp)
                                                .clip(RoundedCornerShape(999.dp))
                                                .background(Color(0x3694E2FF)),
                                        ) {
                                            if (bufferedFrac > 0f) {
                                                Box(
                                                    modifier = Modifier
                                                        .fillMaxWidth(bufferedFrac)
                                                        .fillMaxHeight()
                                                        .clip(RoundedCornerShape(999.dp))
                                                        .background(Color(0x4D94E2FF)),
                                                )
                                            }
                                            if (fraction > 0f) {
                                                Box(
                                                    modifier = Modifier
                                                        .fillMaxWidth(fraction)
                                                        .fillMaxHeight()
                                                        .clip(RoundedCornerShape(999.dp))
                                                        .background(CinemaTheme.ProgressGradientBrush),
                                                )
                                            }
                                        }
                                    },
                                )
                                Text(formatClock(playbackState.durationMs), color = CinemaTheme.TextMuted, fontSize = 11.sp)
                            }
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(2.dp),
                                ) {
                                    IconButton(onClick = { togglePauseWithSync() }, modifier = Modifier.size(36.dp)) {
                                        Icon(
                                            if (playbackState.isPlaying) Icons.Rounded.Pause else Icons.Rounded.PlayArrow,
                                            if (playbackState.isPlaying) "暂停" else "播放",
                                            tint = if (playbackState.isPlaying) CinemaTheme.AccentCyan else CinemaTheme.PrimaryCtaStart,
                                            modifier = Modifier.size(22.dp),
                                        )
                                    }
                                    val hasNext = currentLine != null && episodeIndex + 1 < currentLine.episodes.size
                                    if (hasNext) {
                                        IconButton(
                                            onClick = { advanceToNextEpisode() },
                                            modifier = Modifier.size(36.dp),
                                        ) {
                                            Icon(Icons.Rounded.SkipNext, "下一集", tint = CinemaTheme.TextPrimary, modifier = Modifier.size(21.dp))
                                        }
                                    }
                                    if (isFullscreen) {
                                        Spacer(Modifier.width(4.dp))
                                        CompactPlayerAction(
                                            if (danmakuEnabled) Icons.AutoMirrored.Rounded.SpeakerNotes else Icons.Rounded.SpeakerNotesOff,
                                            "弹幕",
                                            highlighted = danmakuEnabled,
                                            muted = !danmakuEnabled,
                                            bordered = true,
                                        ) {
                                            vm.toggleDanmakuEnabled()
                                        }
                                        if (canToggleHdr) {
                                            Spacer(Modifier.width(4.dp))
                                            CompactPlayerAction(
                                                if (hdrEnabled) Icons.Rounded.HdrOn else Icons.Rounded.HdrOff,
                                                "HDR",
                                                highlighted = hdrEnabled,
                                                muted = !hdrEnabled,
                                                bordered = true,
                                            ) {
                                                applyHdrToggle(!hdrEnabled)
                                            }
                                        }
                                    }
                                }
                                Row(
                                    verticalAlignment = Alignment.CenterVertically,
                                    horizontalArrangement = Arrangement.spacedBy(if (isFullscreen) 6.dp else 4.dp),
                                ) {
                                    if (!isFullscreen) {
                                        if (canToggleHdr) {
                                            CompactPlayerAction(
                                                if (hdrEnabled) Icons.Rounded.HdrOn else Icons.Rounded.HdrOff,
                                                "HDR",
                                                highlighted = hdrEnabled,
                                                muted = !hdrEnabled,
                                                bordered = true,
                                            ) {
                                                applyHdrToggle(!hdrEnabled)
                                            }
                                        }
                                        CompactPlayerAction(
                                            if (danmakuEnabled) Icons.AutoMirrored.Rounded.SpeakerNotes else Icons.Rounded.SpeakerNotesOff,
                                            "弹幕",
                                            highlighted = danmakuEnabled,
                                            muted = !danmakuEnabled,
                                            bordered = true,
                                        ) {
                                            vm.toggleDanmakuEnabled()
                                        }
                                    } else {
                                        if ((currentLine?.episodes?.size ?: 0) > 1) {
                                            CompactPlayerAction(
                                                Icons.AutoMirrored.Rounded.ViewList,
                                                "选集",
                                                highlighted = activeSheet == PlayerSheet.EPISODES,
                                            ) {
                                                activeSheet = PlayerSheet.EPISODES
                                            }
                                        }
                                        if (activeDetail.playLines.size > 1) {
                                            CompactPlayerAction(
                                                Icons.Rounded.SwapHoriz,
                                                "线路",
                                                highlighted = activeSheet == PlayerSheet.LINES,
                                            ) {
                                                activeSheet = PlayerSheet.LINES
                                            }
                                        }
                                        CompactPlayerAction(
                                            Icons.Rounded.Speed,
                                            "${playbackState.speed}x",
                                            highlighted = playbackState.speed != 1.0f || activeSheet == PlayerSheet.SPEED,
                                        ) {
                                            activeSheet = PlayerSheet.SPEED
                                        }
                                    }
                                    IconButton(onClick = { isFullscreen = !isFullscreen }, modifier = Modifier.size(38.dp)) {
                                        Icon(
                                            if (isFullscreen) Icons.Rounded.FullscreenExit else Icons.Rounded.Fullscreen,
                                            if (isFullscreen) "退出全屏" else "全屏",
                                            tint = if (isFullscreen) CinemaTheme.AccentCyan else CinemaTheme.TextPrimary,
                                            modifier = Modifier.size(22.dp),
                                        )
                                    }
                                }
                            }
                        }
                    }
                }
            }

            if (!isFullscreen) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .weight(1f)
                        .navigationBarsPadding()
                        .padding(horizontal = 16.dp, vertical = 14.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = activeDetail.vodName,
                                color = CinemaTheme.TextPrimary,
                                fontWeight = FontWeight.Bold,
                                fontSize = 18.sp,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Spacer(Modifier.height(4.dp))
                            val meta = listOfNotNull(
                                activeDetail.siteName.takeIf { it.isNotBlank() },
                                activeDetail.vodYear?.takeIf { it.isNotBlank() },
                                activeDetail.vodRemarks?.takeIf { it.isNotBlank() },
                            ).joinToString(" · ")
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                resolutionBadge?.let { lbl ->
                                    Box(
                                        modifier = Modifier
                                            .clip(RoundedCornerShape(6.dp))
                                            .background(CinemaTheme.WarmBadgeBg)
                                            .border(0.75.dp, CinemaTheme.WarmBadgeBorder, RoundedCornerShape(6.dp))
                                            .padding(horizontal = 7.dp, vertical = 2.dp),
                                    ) {
                                        Text(
                                            lbl,
                                            color = CinemaTheme.WarmBadgeText,
                                            fontSize = 10.5.sp,
                                            fontWeight = FontWeight.Bold,
                                            maxLines = 1,
                                            softWrap = false,
                                        )
                                    }
                                }
                                if (meta.isNotEmpty()) {
                                    Text(
                                        meta,
                                        color = CinemaTheme.TextMuted,
                                        fontSize = 12.sp,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                        }
                        if (isOfflineMode && activeOfflineEntry != null) {
                            Spacer(Modifier.width(8.dp))
                            Row(
                                modifier = Modifier
                                    .clip(RoundedCornerShape(999.dp))
                                    .frostedGlass(RoundedCornerShape(999.dp))
                                    .clickable { vm.openOfflineSeriesDetail(activeOfflineEntry) }
                                    .padding(horizontal = 11.dp, vertical = 6.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Icon(
                                    Icons.AutoMirrored.Rounded.OpenInNew,
                                    contentDescription = "剧集详情",
                                    tint = CinemaTheme.AccentCyan,
                                    modifier = Modifier.size(15.dp),
                                )
                                Spacer(Modifier.width(4.dp))
                                Text(
                                    "查看详情",
                                    color = CinemaTheme.TextPrimary,
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight.SemiBold,
                                )
                            }
                        }
                        if (!isOfflineMode) {
                            Spacer(Modifier.width(8.dp))
                            Row(
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                if ((currentLine?.episodes?.size ?: 0) > 0) {
                                    val cacheLbl = when (currentEpCacheEntry?.status) {
                                        OfflineCacheStatus.COMPLETED -> "已缓存"
                                        OfflineCacheStatus.DOWNLOADING,
                                        OfflineCacheStatus.RESOLVING,
                                        OfflineCacheStatus.QUEUED -> "缓存中"
                                        else -> "缓存"
                                    }
                                    val cacheHighlighted = currentEpCacheEntry?.isCompleted == true || currentEpCacheEntry?.isActive == true
                                    Row(
                                        modifier = Modifier
                                            .clip(RoundedCornerShape(999.dp))
                                            .then(
                                                if (cacheHighlighted) Modifier.cyanSelectedGlass(RoundedCornerShape(999.dp))
                                                else Modifier.frostedGlass(RoundedCornerShape(999.dp)),
                                            )
                                            .clickable { activeSheet = PlayerSheet.CACHE }
                                            .padding(horizontal = 10.dp, vertical = 6.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Icon(
                                            Icons.Rounded.DownloadForOffline,
                                            contentDescription = "缓存视频",
                                            tint = if (currentEpCacheEntry?.isCompleted == true) CinemaTheme.Success
                                            else if (cacheHighlighted) CinemaTheme.AccentCyan
                                            else CinemaTheme.TextPrimary,
                                            modifier = Modifier.size(15.dp),
                                        )
                                        Spacer(Modifier.width(4.dp))
                                        Text(
                                            cacheLbl,
                                            color = if (currentEpCacheEntry?.isCompleted == true) CinemaTheme.Success
                                            else if (cacheHighlighted) CinemaTheme.AccentCyan
                                            else CinemaTheme.TextPrimary,
                                            fontSize = 12.sp,
                                            fontWeight = FontWeight.SemiBold,
                                        )
                                    }
                                }
                                CinemaFollowButton(
                                    isFollowed = isFollowed,
                                    compact = true,
                                    onClick = handleToggleFollow,
                                )
                            }
                        }
                    }

                    if (!isOfflineMode) {
                        Spacer(Modifier.height(14.dp))

                        LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            itemsIndexed(activeDetail.playLines) { idx, line ->
                                val probe = lineProbes[idx]
                                val playingThisLine = idx == lineIndex && isCurrentLinePlaying
                                val failedThisLine = idx in failedLines && !playingThisLine
                                val isDead = AuvMediaPlayer.shouldShowLineUnavailable(
                                    probe = probe,
                                    playbackFailed = failedThisLine,
                                    isPlayingNow = playingThisLine,
                                )
                                val label = AuvMediaPlayer.formatLinePillLabel(
                                    lineName = line.name,
                                    probe = probe,
                                    playbackFailed = failedThisLine,
                                    isPlayingNow = playingThisLine,
                                )
                                Box(modifier = Modifier.alpha(if (isDead) 0.55f else 1f)) {
                                    CinemaFilterPill(
                                        label = label,
                                        selected = idx == lineIndex,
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
                                            vm.resolveCurrentEpisode(activeDetail, lineIndex, episodeIndex)
                                        },
                                    )
                                }
                            }
                        }
                    }

                    Spacer(Modifier.height(14.dp))
                    Text(
                        text = if (activeDetail.playLines.isEmpty() && resolveState.loading) {
                            "正在同步剧集与线路..."
                        } else {
                            "选集 (${currentLine?.episodes?.size ?: 0})"
                        },
                        color = CinemaTheme.TextSecondary,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Spacer(Modifier.height(10.dp))

                    val episodes = currentLine?.episodes.orEmpty()
                    LazyColumn(
                        state = portraitEpisodeListState,
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                        contentPadding = PaddingValues(bottom = 16.dp),
                        modifier = Modifier.fillMaxWidth().weight(1f),
                    ) {
                        itemsIndexed(
                            items = episodes,
                            key = { idx, ep -> "${playerLineScope}_${idx}_${ep.url.hashCode()}" },
                        ) { idx, ep ->
                            MobileEpisodeRow(
                                name = ep.name,
                                subLabel = ep.subLabel,
                                selected = idx == episodeIndex,
                                expanded = expandedPortraitEpisodes[idx] == true,
                                onToggleExpand = {
                                    expandedPortraitEpisodes[idx] = !(expandedPortraitEpisodes[idx] == true)
                                },
                                onClick = {
                                    if (isOfflineMode) {
                                        val nextEntry = offlineEntries.firstOrNull { it.entryId == ep.url }
                                        episodeIndex = idx
                                        pendingResumeMs = nextEntry?.lastPositionMs ?: 0L
                                    } else {
                                        episodeIndex = idx
                                        pendingResumeMs = 0L
                                        vm.recordPlaybackProgress(activeDetail, lineIndex, episodeIndex, 0L, 0L, triggerSync = true)
                                        vm.resolveCurrentEpisode(activeDetail, lineIndex, episodeIndex)
                                    }
                                },
                                shape = RoundedCornerShape(12.dp),
                            )
                        }
                    }
                }
            }
        }
    }

    if (activeSheet != PlayerSheet.NONE) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Color(0x99000000))
                .clickable { activeSheet = PlayerSheet.NONE },
            contentAlignment = Alignment.BottomCenter,
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .frostedModalSurface(RoundedCornerShape(topStart = 22.dp, topEnd = 22.dp))
                    .clickable(enabled = false) {}
                    .navigationBarsPadding()
                    .padding(18.dp),
            ) {
                Box(
                    modifier = Modifier
                        .align(Alignment.CenterHorizontally)
                        .width(36.dp)
                        .height(4.dp)
                        .clip(RoundedCornerShape(999.dp))
                        .background(CinemaTheme.DockDivider),
                )
                Spacer(Modifier.height(14.dp))
                when (activeSheet) {
                    PlayerSheet.SPEED -> {
                        Text("播放倍速", color = CinemaTheme.TextPrimary, fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
                        Spacer(Modifier.height(12.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            listOf(0.75f, 1.0f, 1.25f, 1.5f, 2.0f).forEach { spd ->
                                CinemaFilterPill("${spd}x", playbackState.speed == spd) {
                                    player.setSpeed(spd)
                                    activeSheet = PlayerSheet.NONE
                                }
                            }
                        }
                    }
                    PlayerSheet.LINES -> {
                        Text("切换线路", color = CinemaTheme.TextPrimary, fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
                        Spacer(Modifier.height(12.dp))
                        LazyColumn(modifier = Modifier.height(240.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            items(activeDetail.playLines.indices.toList()) { idx ->
                                val line = activeDetail.playLines[idx]
                                val active = idx == lineIndex
                                val probe = lineProbes[idx]
                                val playingThisLine = active && isCurrentLinePlaying
                                val failedThisLine = idx in failedLines && !playingThisLine
                                val isDead = AuvMediaPlayer.shouldShowLineUnavailable(
                                    probe = probe,
                                    playbackFailed = failedThisLine,
                                    isPlayingNow = playingThisLine,
                                )
                                val rowMod = if (active) {
                                    Modifier.cyanSelectedGlass(RoundedCornerShape(12.dp))
                                } else {
                                    Modifier.frostedGlass(RoundedCornerShape(12.dp))
                                }
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .alpha(if (isDead) 0.55f else 1f)
                                        .then(rowMod)
                                        .clickable {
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
                                            vm.resolveCurrentEpisode(activeDetail, lineIndex, episodeIndex)
                                            activeSheet = PlayerSheet.NONE
                                        }
                                        .padding(horizontal = 14.dp, vertical = 12.dp),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        line.name,
                                        color = if (active) CinemaTheme.AccentCyan else CinemaTheme.TextPrimary,
                                        fontSize = 14.sp,
                                        fontWeight = if (active) FontWeight.Bold else FontWeight.Medium,
                                    )
                                    val rightTag = AuvMediaPlayer.formatLineSecondaryTag(
                                        episodeCount = line.episodes.size,
                                        probe = probe,
                                        playbackFailed = failedThisLine,
                                        isPlayingNow = playingThisLine,
                                    )
                                    Text(
                                        rightTag,
                                        color = if (isDead) CinemaTheme.Danger else CinemaTheme.IceCrystal,
                                        fontSize = 12.sp,
                                    )
                                }
                            }
                        }
                    }
                    PlayerSheet.EPISODES -> {
                        Text("选择剧集", color = CinemaTheme.TextPrimary, fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
                        Spacer(Modifier.height(12.dp))
                        val eps = currentLine?.episodes.orEmpty()
                        val sheetEpisodeListState = rememberLazyListState(
                            initialFirstVisibleItemIndex = if (eps.isNotEmpty()) episodeIndex.coerceIn(0, eps.size - 1) else 0,
                        )
                        val expandedSheetEps = remember(playerLineScope) { mutableStateMapOf<Int, Boolean>() }
                        LazyColumn(
                            state = sheetEpisodeListState,
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                            modifier = Modifier.fillMaxWidth().height(240.dp),
                        ) {
                            itemsIndexed(
                                items = eps,
                                key = { idx, ep -> "sheet_${playerLineScope}_${idx}_${ep.url.hashCode()}" },
                            ) { idx, ep ->
                                MobileEpisodeRow(
                                    name = ep.name,
                                    subLabel = ep.subLabel,
                                    selected = idx == episodeIndex,
                                    expanded = expandedSheetEps[idx] == true,
                                    onToggleExpand = {
                                        expandedSheetEps[idx] = !(expandedSheetEps[idx] == true)
                                    },
                                    onClick = {
                                        if (isOfflineMode) {
                                            val nextEntry = offlineEntries.firstOrNull { it.entryId == ep.url }
                                            episodeIndex = idx
                                            pendingResumeMs = nextEntry?.lastPositionMs ?: 0L
                                        } else {
                                            episodeIndex = idx
                                            pendingResumeMs = 0L
                                            vm.recordPlaybackProgress(activeDetail, lineIndex, episodeIndex, 0L, 0L, triggerSync = true)
                                            vm.resolveCurrentEpisode(activeDetail, lineIndex, episodeIndex)
                                        }
                                        activeSheet = PlayerSheet.NONE
                                    },
                                    shape = RoundedCornerShape(10.dp),
                                )
                            }
                        }
                    }
                    PlayerSheet.TRACKS -> {
                        Text("音轨与字幕", color = CinemaTheme.TextPrimary, fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
                        Spacer(Modifier.height(12.dp))
                        if (playbackState.audioTracks.isNotEmpty()) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Icon(Icons.Rounded.Audiotrack, null, tint = CinemaTheme.AccentCyan, modifier = Modifier.size(16.dp))
                                Spacer(Modifier.width(6.dp))
                                Text("音轨", color = CinemaTheme.TextSecondary, fontSize = 13.sp)
                            }
                            Spacer(Modifier.height(8.dp))
                            LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                items(playbackState.audioTracks) { trk ->
                                    CinemaFilterPill(trk.label, trk.selected) {
                                        player.selectTrack(C.TRACK_TYPE_AUDIO, trk)
                                        activeSheet = PlayerSheet.NONE
                                    }
                                }
                            }
                            Spacer(Modifier.height(14.dp))
                        }
                        if (playbackState.subtitleTracks.isNotEmpty()) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Icon(Icons.Rounded.Subtitles, null, tint = CinemaTheme.AccentCyan, modifier = Modifier.size(16.dp))
                                Spacer(Modifier.width(6.dp))
                                Text("字幕", color = CinemaTheme.TextSecondary, fontSize = 13.sp)
                            }
                            Spacer(Modifier.height(8.dp))
                            LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                item {
                                    CinemaFilterPill(
                                        "关闭字幕",
                                        playbackState.subtitlesDisabled || playbackState.subtitleTracks.none { it.selected },
                                    ) {
                                        player.disableSubtitles()
                                        activeSheet = PlayerSheet.NONE
                                    }
                                }
                                items(playbackState.subtitleTracks) { sub ->
                                    CinemaFilterPill(sub.label, sub.selected) {
                                        player.selectTrack(C.TRACK_TYPE_TEXT, sub)
                                        activeSheet = PlayerSheet.NONE
                                    }
                                }
                            }
                        }
                    }
                    PlayerSheet.MORE -> {
                        Text("更多设置", color = CinemaTheme.TextPrimary, fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
                        Spacer(Modifier.height(14.dp))
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .heightIn(max = if (isFullscreen) 240.dp else 400.dp)
                                .verticalScroll(rememberScrollState()),
                            verticalArrangement = Arrangement.spacedBy(16.dp),
                        ) {
                            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Icon(Icons.Rounded.AspectRatio, null, tint = CinemaTheme.AccentCyan, modifier = Modifier.size(16.dp))
                                    Spacer(Modifier.width(6.dp))
                                    Text("画面比例", color = CinemaTheme.TextSecondary, fontSize = 13.sp)
                                }
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    listOf(
                                        AspectRatioFrameLayout.RESIZE_MODE_FIT to "适应",
                                        AspectRatioFrameLayout.RESIZE_MODE_ZOOM to "铺满",
                                        AspectRatioFrameLayout.RESIZE_MODE_FILL to "拉伸",
                                    ).forEach { (mode, lbl) ->
                                        CinemaFilterPill(lbl, resizeMode == mode) {
                                            resizeMode = mode
                                        }
                                    }
                                }
                            }

                            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Icon(Icons.Rounded.FastForward, null, tint = CinemaTheme.AccentCyan, modifier = Modifier.size(16.dp))
                                    Spacer(Modifier.width(6.dp))
                                    Text("跳过片头", color = CinemaTheme.TextSecondary, fontSize = 13.sp)
                                }
                                val curSec = (playbackState.positionMs / 1000L).toInt()
                                val durSec = (playbackState.durationMs / 1000L).toInt()
                                val canMarkIntro = curSec in 1..VodSkipPolicy.MAX_SKIP_SEC &&
                                    (durSec <= 0 || curSec < durSec - 15)
                                LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    items(VodSkipPolicy.PRESETS) { sec ->
                                        CinemaFilterPill(
                                            if (sec == 0) "关闭" else "${sec}秒",
                                            vodSkip.introSec == sec,
                                        ) {
                                            val saved = vm.saveVodSkipConfig(activeDetail, introSec = sec)
                                            vodSkip = saved
                                            if (
                                                saved.introSec > 0 &&
                                                playbackState.positionMs < saved.introSec * 1_000L &&
                                                (playbackState.durationMs <= 0L || saved.introSec * 1_000L < playbackState.durationMs - 10_000L)
                                            ) {
                                                player.seekTo(saved.introSec * 1_000L)
                                            }
                                            gestureHint = if (saved.introSec > 0) "片头跳过 ${VodSkipPolicy.formatBadgeLabel(saved.introSec)}" else "已关闭跳过片头"
                                        }
                                    }
                                    if (vodSkip.introSec > 0 && vodSkip.introSec !in VodSkipPolicy.PRESETS) {
                                        item {
                                            CinemaFilterPill(VodSkipPolicy.formatBadgeLabel(vodSkip.introSec), true) {}
                                        }
                                    }
                                    if (canMarkIntro) {
                                        item {
                                            CinemaFilterPill("设为当前", false) {
                                                val saved = vm.saveVodSkipConfig(activeDetail, introSec = curSec)
                                                vodSkip = saved
                                                gestureHint = "片头已设为 ${VodSkipPolicy.formatBadgeLabel(saved.introSec)}"
                                            }
                                        }
                                    }
                                }
                            }

                            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Icon(Icons.Rounded.SkipNext, null, tint = CinemaTheme.AccentCyan, modifier = Modifier.size(16.dp))
                                    Spacer(Modifier.width(6.dp))
                                    Text("跳过片尾", color = CinemaTheme.TextSecondary, fontSize = 13.sp)
                                }
                                val curSec = (playbackState.positionMs / 1000L).toInt()
                                val durSec = (playbackState.durationMs / 1000L).toInt()
                                val remSec = (durSec - curSec).coerceAtLeast(0)
                                val canMarkOutro = durSec > 60 &&
                                    remSec in 1..VodSkipPolicy.MAX_SKIP_SEC &&
                                    remSec < durSec - 15
                                LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    items(VodSkipPolicy.PRESETS) { sec ->
                                        CinemaFilterPill(
                                            if (sec == 0) "关闭" else "${sec}秒",
                                            vodSkip.outroSec == sec,
                                        ) {
                                            val saved = vm.saveVodSkipConfig(activeDetail, outroSec = sec)
                                            vodSkip = saved
                                            if (saved.outroSec <= 0) {
                                                outroSuppressedEpKey = ""
                                            } else if (durSec > 60 && durSec - curSec <= saved.outroSec + 2) {
                                                outroSuppressedEpKey = currentEpKey
                                            }
                                            gestureHint = if (saved.outroSec > 0) "片尾跳过 ${VodSkipPolicy.formatBadgeLabel(saved.outroSec)}" else "已关闭跳过片尾"
                                        }
                                    }
                                    if (vodSkip.outroSec > 0 && vodSkip.outroSec !in VodSkipPolicy.PRESETS) {
                                        item {
                                            CinemaFilterPill(VodSkipPolicy.formatBadgeLabel(vodSkip.outroSec), true) {}
                                        }
                                    }
                                    if (canMarkOutro) {
                                        item {
                                            CinemaFilterPill("设为当前", false) {
                                                val saved = vm.saveVodSkipConfig(activeDetail, outroSec = remSec)
                                                vodSkip = saved
                                                outroSuppressedEpKey = currentEpKey
                                                gestureHint = "片尾已设为 ${VodSkipPolicy.formatBadgeLabel(saved.outroSec)}"
                                            }
                                        }
                                    }
                                }
                            }

                            if (canToggleHdr) {
                                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Icon(
                                            if (hdrEnabled) Icons.Rounded.HdrOn else Icons.Rounded.HdrOff,
                                            null,
                                            tint = CinemaTheme.AccentCyan,
                                            modifier = Modifier.size(16.dp),
                                        )
                                        Spacer(Modifier.width(6.dp))
                                        Text("HDR", color = CinemaTheme.TextSecondary, fontSize = 13.sp)
                                    }
                                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                        CinemaFilterPill("开启", hdrEnabled) {
                                            if (!hdrEnabled) applyHdrToggle(true)
                                        }
                                        CinemaFilterPill("关闭", !hdrEnabled) {
                                            if (hdrEnabled) applyHdrToggle(false)
                                        }
                                    }
                                }
                            }

                            if (!isFullscreen) {
                                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Icon(Icons.Rounded.Speed, null, tint = CinemaTheme.AccentCyan, modifier = Modifier.size(16.dp))
                                        Spacer(Modifier.width(6.dp))
                                        Text("播放倍速", color = CinemaTheme.TextSecondary, fontSize = 13.sp)
                                    }
                                    LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                        items(listOf(0.75f, 1.0f, 1.25f, 1.5f, 2.0f)) { spd ->
                                            CinemaFilterPill("${spd}x", playbackState.speed == spd) {
                                                player.setSpeed(spd)
                                            }
                                        }
                                    }
                                }
                            }

                            if (playbackState.audioTracks.size > 1) {
                                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Icon(Icons.Rounded.Audiotrack, null, tint = CinemaTheme.AccentCyan, modifier = Modifier.size(16.dp))
                                        Spacer(Modifier.width(6.dp))
                                        Text("音轨", color = CinemaTheme.TextSecondary, fontSize = 13.sp)
                                    }
                                    LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                        items(playbackState.audioTracks) { trk ->
                                            CinemaFilterPill(trk.label, trk.selected) {
                                                player.selectTrack(C.TRACK_TYPE_AUDIO, trk)
                                            }
                                        }
                                    }
                                }
                            }

                            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Icon(Icons.Rounded.Subtitles, null, tint = CinemaTheme.AccentCyan, modifier = Modifier.size(16.dp))
                                    Spacer(Modifier.width(6.dp))
                                    Text("字幕", color = CinemaTheme.TextSecondary, fontSize = 13.sp)
                                }
                                LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    if (playbackState.subtitleTracks.isNotEmpty()) {
                                        item {
                                            CinemaFilterPill(
                                                "关闭字幕",
                                                playbackState.subtitlesDisabled || playbackState.subtitleTracks.none { it.selected },
                                            ) {
                                                player.disableSubtitles()
                                            }
                                        }
                                        items(playbackState.subtitleTracks) { sub ->
                                            CinemaFilterPill(sub.label, sub.selected) {
                                                player.selectTrack(C.TRACK_TYPE_TEXT, sub)
                                            }
                                        }
                                    }
                                    item {
                                        CinemaFilterPill("本地字幕", false) {
                                            activeSheet = PlayerSheet.NONE
                                            localSubtitlePicker.launch(arrayOf("*/*"))
                                        }
                                    }
                                }
                            }

                            if (isOfflineMode && activeOfflineEntry != null) {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .frostedGlass(RoundedCornerShape(12.dp))
                                        .clickable {
                                            activeSheet = PlayerSheet.NONE
                                            isFullscreen = false
                                            vm.openOfflineSeriesDetail(activeOfflineEntry)
                                        }
                                        .padding(horizontal = 14.dp, vertical = 12.dp),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Icon(Icons.AutoMirrored.Rounded.OpenInNew, null, tint = CinemaTheme.AccentCyan, modifier = Modifier.size(17.dp))
                                        Spacer(Modifier.width(8.dp))
                                        Text("查看视频详情页", color = CinemaTheme.TextPrimary, fontSize = 13.5.sp, fontWeight = FontWeight.Medium)
                                    }
                                    Text("看全集 / 追更", color = CinemaTheme.TextMuted, fontSize = 12.sp)
                                }
                            }

                            if (!isOfflineMode && (currentLine?.episodes?.size ?: 0) > 0) {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .frostedGlass(RoundedCornerShape(12.dp))
                                        .clickable { activeSheet = PlayerSheet.CACHE }
                                        .padding(horizontal = 14.dp, vertical = 12.dp),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Icon(Icons.Rounded.DownloadForOffline, null, tint = CinemaTheme.AccentCyan, modifier = Modifier.size(17.dp))
                                        Spacer(Modifier.width(8.dp))
                                        Text("缓存视频", color = CinemaTheme.TextPrimary, fontSize = 13.5.sp, fontWeight = FontWeight.Medium)
                                    }
                                    Text(
                                        if (currentEpCacheEntry?.isCompleted == true) "本集已缓存" else "选集离线观看",
                                        color = if (currentEpCacheEntry?.isCompleted == true) CinemaTheme.Success else CinemaTheme.TextMuted,
                                        fontSize = 12.sp,
                                    )
                                }
                            }

                            if (!isOfflineMode && !isFullscreen && activeDetail.playLines.size > 1) {
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .frostedGlass(RoundedCornerShape(12.dp))
                                        .clickable { activeSheet = PlayerSheet.LINES }
                                        .padding(horizontal = 14.dp, vertical = 12.dp),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Icon(Icons.Rounded.SwapHoriz, null, tint = CinemaTheme.AccentCyan, modifier = Modifier.size(17.dp))
                                        Spacer(Modifier.width(8.dp))
                                        Text("切换线路", color = CinemaTheme.TextPrimary, fontSize = 13.5.sp, fontWeight = FontWeight.Medium)
                                    }
                                    Text(
                                        currentLine?.name.orEmpty(),
                                        color = CinemaTheme.TextMuted,
                                        fontSize = 12.sp,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                        }
                    }
                    PlayerSheet.CACHE -> {
                        MobileCachePickerSheetContent(
                            vm = vm,
                            detail = activeDetail,
                            lineIndex = lineIndex,
                            currentEpisodeIndex = episodeIndex,
                            onDismiss = { activeSheet = PlayerSheet.NONE },
                            onOpenCacheManager = { vm.openOfflineCacheManager() },
                        )
                    }
                    PlayerSheet.NONE -> {}
                }
            }
        }
    }
}

internal fun formatLineSpeedLabel(lineName: String, probe: StreamProbeResult?): String =
    AuvMediaPlayer.formatLinePillLabel(lineName = lineName, probe = probe)

@Composable
private fun MobileDanmakuOverlay(
    comments: List<DanmakuComment>,
    player: AuvMediaPlayer,
    isFullscreen: Boolean,
    episodeResetKey: String,
    modifier: Modifier = Modifier,
) {
    val density = LocalDensity.current
    // Keep engine & smooth clock alive across portrait <-> fullscreen switches so active bullets
    // keep gliding smoothly instead of wiping/jumping.
    val stageEngine = remember(episodeResetKey) {
        DanmakuStageEngine(
            topAreaRatio = if (isFullscreen) 0.50f else 0.52f,
            maxLanes = if (isFullscreen) 6 else 5,
        )
    }
    val smoothClock = remember(episodeResetKey) { DanmakuSmoothClock() }
    SideEffect {
        stageEngine.updateLayout(
            topAreaRatio = if (isFullscreen) 0.50f else 0.52f,
            maxLanes = if (isFullscreen) 6 else 5,
        )
    }

    val latestComments by rememberUpdatedState(comments)
    var frameTick by remember { mutableLongStateOf(0L) }

    val textSizePx = with(density) { (if (isFullscreen) 15.sp else 12.sp).toPx() }
    val strokeWidthPx = with(density) { (if (isFullscreen) 2.4.dp else 1.9.dp).toPx() }
    val laneHeightPx = textSizePx * 1.56f
    val topPaddingPx = with(density) { (if (isFullscreen) 16.dp else 10.dp).toPx() }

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
        // Read frameTick strictly inside draw phase -> 0 Compose recompositions per frame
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

@Composable
private fun CompactPlayerAction(
    icon: ImageVector,
    label: String,
    highlighted: Boolean = false,
    muted: Boolean = false,
    bordered: Boolean = false,
    onClick: () -> Unit,
) {
    val contentColor = when {
        highlighted -> CinemaTheme.AccentCyan
        muted -> CinemaTheme.TextMuted
        else -> CinemaTheme.TextPrimary
    }
    val pillBg = when {
        highlighted -> CinemaTheme.AccentCyanSoft
        bordered -> Color(0x4D131D30)
        else -> Color.Transparent
    }
    val pillBorder = when {
        highlighted && bordered -> CinemaTheme.AccentCyanBorder
        bordered -> CinemaTheme.GlassBorder
        else -> Color.Transparent
    }
    Row(
        modifier = Modifier
            .clip(RoundedCornerShape(999.dp))
            .background(pillBg)
            .then(
                if (bordered) {
                    Modifier.border(0.75.dp, pillBorder, RoundedCornerShape(999.dp))
                } else {
                    Modifier
                },
            )
            .clickable(onClick = onClick)
            .padding(horizontal = if (bordered) 9.dp else 7.dp, vertical = 5.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, label, tint = contentColor, modifier = Modifier.size(15.dp))
        Spacer(Modifier.width(3.dp))
        Text(
            label,
            color = contentColor,
            fontSize = 11.5.sp,
            fontWeight = if (highlighted) FontWeight.SemiBold else FontWeight.Normal,
            maxLines = 1,
            softWrap = false,
        )
    }
}

private fun formatClock(ms: Long): String {
    val totalSec = (ms / 1000L).coerceAtLeast(0L)
    val h = totalSec / 3600L
    val m = (totalSec % 3600L) / 60L
    val s = totalSec % 60L
    return if (h > 0) "%d:%02d:%02d".format(h, m, s) else "%02d:%02d".format(m, s)
}

private fun formatSpeed(bps: Long): String {
    if (bps <= 0L) return ""
    val kb = bps / 1024.0
    return if (kb >= 1024.0) "%.1f MB/s".format(kb / 1024.0) else "%.0f KB/s".format(kb)
}
