package com.auv.mobile

import android.app.Activity
import android.content.pm.ActivityInfo
import android.view.ViewGroup
import android.widget.FrameLayout
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.itemsIndexed
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed as rowItemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.AspectRatio
import androidx.compose.material.icons.rounded.Audiotrack
import androidx.compose.material.icons.rounded.Forward10
import androidx.compose.material.icons.rounded.Fullscreen
import androidx.compose.material.icons.rounded.FullscreenExit
import androidx.compose.material.icons.rounded.Pause
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Replay10
import androidx.compose.material.icons.rounded.SkipNext
import androidx.compose.material.icons.rounded.Speed
import androidx.compose.material.icons.rounded.Subtitles
import androidx.compose.material.icons.rounded.SwapHoriz
import androidx.compose.material.icons.rounded.ViewList
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView
import com.auv.core.AuvMediaPlayer
import com.auv.core.VodDetail
import kotlinx.coroutines.delay

private enum class PlayerSheet { NONE, EPISODES, LINES, SPEED, TRACKS }

@androidx.annotation.OptIn(UnstableApi::class)
@Composable
fun MobilePlayerScreen(
    vm: MobileViewModel,
    detail: VodDetail,
    initialLineIndex: Int,
    initialEpisodeIndex: Int,
    startPositionMs: Long,
    onBack: () -> Unit,
) {
    val context = LocalContext.current
    val activity = context as? Activity
    val resolveState by vm.playerResolve.collectAsState()

    var lineIndex by remember { mutableIntStateOf(initialLineIndex) }
    var episodeIndex by remember { mutableIntStateOf(initialEpisodeIndex) }
    var controlsVisible by remember { mutableStateOf(true) }
    var isFullscreen by remember { mutableStateOf(false) }
    var resizeMode by remember { mutableIntStateOf(AspectRatioFrameLayout.RESIZE_MODE_FIT) }
    var activeSheet by remember { mutableStateOf(PlayerSheet.NONE) }
    var throughputText by remember { mutableStateOf("") }
    var gestureHint by remember { mutableStateOf<String?>(null) }

    val player = remember { AuvMediaPlayer(context, isTvLowMem = false) }
    val playbackState by player.state.collectAsState()

    val currentLine = detail.playLines.getOrNull(lineIndex)
    val currentEp = currentLine?.episodes?.getOrNull(episodeIndex)

    LaunchedEffect(isFullscreen) {
        if (activity != null) {
            activity.requestedOrientation = if (isFullscreen) {
                ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
            } else {
                ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
            }
            val controller = WindowCompat.getInsetsController(activity.window, activity.window.decorView)
            controller.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            if (isFullscreen) {
                controller.hide(WindowInsetsCompat.Type.systemBars())
            } else {
                controller.show(WindowInsetsCompat.Type.systemBars())
            }
        }
    }

    DisposableEffect(Unit) {
        onDispose {
            val st = player.state.value
            if (st.positionMs > 3_000L) {
                vm.recordPlaybackProgress(detail, lineIndex, episodeIndex, st.positionMs, st.durationMs)
            }
            player.release()
            if (activity != null) {
                activity.requestedOrientation = ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
                val controller = WindowCompat.getInsetsController(activity.window, activity.window.decorView)
                controller.show(WindowInsetsCompat.Type.systemBars())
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

    LaunchedEffect(resolveState.stream?.streamUrl) {
        val url = resolveState.stream?.streamUrl ?: return@LaunchedEffect
        val resumeMs = if (lineIndex == initialLineIndex && episodeIndex == initialEpisodeIndex) startPositionMs else 0L
        player.open(url, resumeMs)
    }

    LaunchedEffect(Unit) {
        while (true) {
            delay(1000)
            player.pollProgress()
            val stats = vm.repo.getProxyStats()
            throughputText = formatSpeed(stats.bps.toLong())
            val st = player.state.value
            if (st.positionMs > 5_000L && st.isPlaying) {
                vm.recordPlaybackProgress(detail, lineIndex, episodeIndex, st.positionMs, st.durationMs)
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
            delay(900)
            gestureHint = null
        }
    }

    val aspectLabel = when (resizeMode) {
        AspectRatioFrameLayout.RESIZE_MODE_ZOOM -> "铺满"
        AspectRatioFrameLayout.RESIZE_MODE_FILL -> "拉伸"
        else -> "适应"
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(CinemaTheme.BgCanvas),
    ) {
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
                // Mobile gesture rule: single tap toggles HUD, double tap toggles play/pause
                .pointerInput(Unit) {
                    detectTapGestures(
                        onTap = { controlsVisible = !controlsVisible },
                        onDoubleTap = {
                            val willPause = player.state.value.isPlaying
                            player.togglePlayPause()
                            gestureHint = if (willPause) "已暂停" else "继续播放"
                        },
                    )
                },
        ) {
            AndroidView(
                factory = { ctx ->
                    PlayerView(ctx).apply {
                        useController = false
                        keepScreenOn = true
                        layoutParams = FrameLayout.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT,
                            ViewGroup.LayoutParams.MATCH_PARENT,
                        )
                        this.player = player.exoPlayer
                        this.resizeMode = resizeMode
                    }
                },
                update = { pv -> pv.resizeMode = resizeMode },
                modifier = Modifier.fillMaxSize(),
            )

            if (resolveState.loading || playbackState.isBuffering) {
                Column(
                    modifier = Modifier
                        .align(Alignment.Center)
                        .clip(RoundedCornerShape(14.dp))
                        .background(CinemaTheme.GlassDark)
                        .border(0.75.dp, CinemaTheme.Hairline, RoundedCornerShape(14.dp))
                        .padding(horizontal = 20.dp, vertical = 14.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    CircularProgressIndicator(
                        color = CinemaTheme.PureWhite,
                        strokeWidth = 2.5.dp,
                        modifier = Modifier.size(28.dp),
                    )
                    Spacer(Modifier.height(8.dp))
                    Text(
                        text = if (resolveState.loading) "正在解析高清直链..." else "缓冲中 $throughputText",
                        color = CinemaTheme.TextPrimary,
                        fontSize = 12.sp,
                    )
                }
            }

            gestureHint?.let { hint ->
                Box(
                    modifier = Modifier
                        .align(Alignment.Center)
                        .clip(RoundedCornerShape(999.dp))
                        .background(CinemaTheme.GlassDark)
                        .border(0.75.dp, CinemaTheme.HairlineStrong, RoundedCornerShape(999.dp))
                        .padding(horizontal = 18.dp, vertical = 8.dp),
                ) {
                    Text(hint, color = CinemaTheme.TextPrimary, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                }
            }

            val errMsg = resolveState.error ?: playbackState.errorMessage
            if (errMsg != null && !resolveState.loading) {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .background(Color(0xDC06070B)),
                    contentAlignment = Alignment.Center,
                ) {
                    Column(
                        modifier = Modifier
                            .padding(20.dp)
                            .clip(RoundedCornerShape(18.dp))
                            .background(CinemaTheme.SurfacePanel)
                            .border(0.75.dp, CinemaTheme.HairlineStrong, RoundedCornerShape(18.dp))
                            .padding(20.dp),
                        horizontalAlignment = Alignment.CenterHorizontally,
                    ) {
                        Text(errMsg, color = CinemaTheme.TextPrimary, fontSize = 13.5.sp, maxLines = 3, overflow = TextOverflow.Ellipsis)
                        Spacer(Modifier.height(14.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            if (resolveState.authProvider != null) {
                                WhitePrimaryPill("登录网盘") { vm.startCloudQr(resolveState.authProvider!!) }
                            } else {
                                WhitePrimaryPill("重试") { vm.resolveCurrentEpisode(detail, lineIndex, episodeIndex) }
                            }
                            if (detail.playLines.size > 1) {
                                FrostedGlassPill("切换线路") {
                                    val nextLine = (lineIndex + 1) % detail.playLines.size
                                    lineIndex = nextLine
                                    episodeIndex = episodeIndex.coerceAtMost(
                                        (detail.playLines[nextLine].episodes.size - 1).coerceAtLeast(0),
                                    )
                                    vm.resolveCurrentEpisode(detail, lineIndex, episodeIndex)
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
                            .background(Brush.verticalGradient(listOf(Color(0xCC040508), Color.Transparent)))
                            .padding(horizontal = 8.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        IconButton(onClick = { if (isFullscreen) isFullscreen = false else onBack() }) {
                            Icon(Icons.AutoMirrored.Rounded.ArrowBack, "返回", tint = CinemaTheme.TextPrimary)
                        }
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = "${detail.vodName}${currentEp?.name?.let { " · $it" }.orEmpty()}",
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
                                resolveState.stream?.resolutionLabel?.let { lbl ->
                                    Text(lbl, color = CinemaTheme.AccentWarm, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
                                }
                                if (throughputText.isNotEmpty()) {
                                    Text(throughputText, color = CinemaTheme.TextSecondary, fontSize = 11.sp)
                                }
                            }
                        }
                        if (isFullscreen) {
                            IconButton(onClick = { activeSheet = PlayerSheet.EPISODES }) {
                                Icon(Icons.Rounded.ViewList, "选集", tint = CinemaTheme.TextPrimary)
                            }
                        }
                    }

                    Row(
                        modifier = Modifier.align(Alignment.Center),
                        horizontalArrangement = Arrangement.spacedBy(26.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Box(
                            modifier = Modifier
                                .size(40.dp)
                                .clip(CircleShape)
                                .background(Color(0x6606070B))
                                .clickable { player.seekBy(-10_000L) },
                            contentAlignment = Alignment.Center,
                        ) {
                            Icon(Icons.Rounded.Replay10, "快退10秒", tint = CinemaTheme.TextPrimary, modifier = Modifier.size(22.dp))
                        }
                        Box(
                            modifier = Modifier
                                .size(54.dp)
                                .clip(CircleShape)
                                .background(Color(0xD6FFFFFF))
                                .clickable { player.togglePlayPause() },
                            contentAlignment = Alignment.Center,
                        ) {
                            Icon(
                                imageVector = if (playbackState.isPlaying) Icons.Rounded.Pause else Icons.Rounded.PlayArrow,
                                contentDescription = "播放暂停",
                                tint = CinemaTheme.OnWhite,
                                modifier = Modifier.size(30.dp),
                            )
                        }
                        Box(
                            modifier = Modifier
                                .size(40.dp)
                                .clip(CircleShape)
                                .background(Color(0x6606070B))
                                .clickable { player.seekBy(10_000L) },
                            contentAlignment = Alignment.Center,
                        ) {
                            Icon(Icons.Rounded.Forward10, "快进10秒", tint = CinemaTheme.TextPrimary, modifier = Modifier.size(22.dp))
                        }
                    }

                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .align(Alignment.BottomCenter)
                            .background(Brush.verticalGradient(listOf(Color.Transparent, Color(0xDC040508))))
                            .padding(horizontal = 12.dp, vertical = 6.dp),
                    ) {
                        val dur = playbackState.durationMs.coerceAtLeast(1L)
                        val progress = (playbackState.positionMs.toFloat() / dur.toFloat()).coerceIn(0f, 1f)
                        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth()) {
                            Text(formatClock(playbackState.positionMs), color = CinemaTheme.TextPrimary, fontSize = 11.sp)
                            Slider(
                                value = progress,
                                onValueChange = { frac -> player.seekTo((frac * dur).toLong()) },
                                colors = SliderDefaults.colors(
                                    thumbColor = CinemaTheme.PureWhite,
                                    activeTrackColor = CinemaTheme.PureWhite,
                                    inactiveTrackColor = Color(0x38FFFFFF),
                                ),
                                modifier = Modifier
                                    .weight(1f)
                                    .height(28.dp)
                                    .padding(horizontal = 6.dp),
                            )
                            Text(formatClock(playbackState.durationMs), color = CinemaTheme.TextMuted, fontSize = 11.sp)
                        }
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                IconButton(onClick = { player.togglePlayPause() }, modifier = Modifier.size(34.dp)) {
                                    Icon(
                                        if (playbackState.isPlaying) Icons.Rounded.Pause else Icons.Rounded.PlayArrow,
                                        null,
                                        tint = CinemaTheme.TextPrimary,
                                        modifier = Modifier.size(20.dp),
                                    )
                                }
                                val hasNext = currentLine != null && episodeIndex + 1 < currentLine.episodes.size
                                if (hasNext) {
                                    IconButton(
                                        onClick = {
                                            episodeIndex += 1
                                            vm.resolveCurrentEpisode(detail, lineIndex, episodeIndex)
                                        },
                                        modifier = Modifier.size(34.dp),
                                    ) {
                                        Icon(Icons.Rounded.SkipNext, "下一集", tint = CinemaTheme.TextPrimary, modifier = Modifier.size(20.dp))
                                    }
                                }
                            }
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                                CompactPlayerAction(Icons.Rounded.SwapHoriz, currentLine?.name?.take(4) ?: "线路") {
                                    activeSheet = PlayerSheet.LINES
                                }
                                CompactPlayerAction(Icons.Rounded.Speed, "${playbackState.speed}x") {
                                    activeSheet = PlayerSheet.SPEED
                                }
                                CompactPlayerAction(Icons.Rounded.AspectRatio, aspectLabel) {
                                    resizeMode = when (resizeMode) {
                                        AspectRatioFrameLayout.RESIZE_MODE_FIT -> AspectRatioFrameLayout.RESIZE_MODE_ZOOM
                                        AspectRatioFrameLayout.RESIZE_MODE_ZOOM -> AspectRatioFrameLayout.RESIZE_MODE_FILL
                                        else -> AspectRatioFrameLayout.RESIZE_MODE_FIT
                                    }
                                }
                                if (playbackState.audioTracks.size > 1 || playbackState.subtitleTracks.isNotEmpty()) {
                                    CompactPlayerAction(Icons.Rounded.Subtitles, "音字") {
                                        activeSheet = PlayerSheet.TRACKS
                                    }
                                }
                                IconButton(onClick = { isFullscreen = !isFullscreen }, modifier = Modifier.size(34.dp)) {
                                    Icon(
                                        if (isFullscreen) Icons.Rounded.FullscreenExit else Icons.Rounded.Fullscreen,
                                        "全屏",
                                        tint = CinemaTheme.TextPrimary,
                                        modifier = Modifier.size(20.dp),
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
                            text = detail.vodName,
                            color = CinemaTheme.TextPrimary,
                            fontWeight = FontWeight.Bold,
                            fontSize = 18.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Spacer(Modifier.height(3.dp))
                        val meta = listOfNotNull(
                            detail.siteName.takeIf { it.isNotBlank() },
                            detail.vodYear?.takeIf { it.isNotBlank() },
                            detail.vodRemarks?.takeIf { it.isNotBlank() },
                        ).joinToString(" · ")
                        if (meta.isNotEmpty()) {
                            Text(meta, color = CinemaTheme.TextMuted, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                    }
                    resolveState.stream?.resolutionLabel?.let { lbl ->
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(999.dp))
                                .background(CinemaTheme.GlassFill)
                                .border(0.75.dp, CinemaTheme.HairlineStrong, RoundedCornerShape(999.dp))
                                .padding(horizontal = 10.dp, vertical = 4.dp),
                        ) {
                            Text(lbl, color = CinemaTheme.AccentWarm, fontSize = 11.sp, fontWeight = FontWeight.SemiBold)
                        }
                    }
                }

                Spacer(Modifier.height(14.dp))

                LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    rowItemsIndexed(detail.playLines) { idx, line ->
                        CinemaFilterPill(
                            label = line.name,
                            selected = idx == lineIndex,
                            onClick = {
                                lineIndex = idx
                                episodeIndex = episodeIndex.coerceAtMost((line.episodes.size - 1).coerceAtLeast(0))
                                vm.resolveCurrentEpisode(detail, lineIndex, episodeIndex)
                            },
                        )
                    }
                }

                Spacer(Modifier.height(14.dp))
                Text(
                    text = "选集 (${currentLine?.episodes?.size ?: 0})",
                    color = CinemaTheme.TextSecondary,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.SemiBold,
                )
                Spacer(Modifier.height(10.dp))

                val episodes = currentLine?.episodes.orEmpty()
                LazyVerticalGrid(
                    columns = GridCells.Adaptive(minSize = 86.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                    contentPadding = PaddingValues(bottom = 16.dp),
                    modifier = Modifier.weight(1f),
                ) {
                    itemsIndexed(episodes) { idx, ep ->
                        val active = idx == episodeIndex
                        Column(
                            modifier = Modifier
                                .clip(RoundedCornerShape(10.dp))
                                .background(if (active) CinemaTheme.PureWhite else CinemaTheme.SurfaceCard)
                                .border(
                                    width = 0.75.dp,
                                    color = if (active) CinemaTheme.PureWhite else CinemaTheme.Hairline,
                                    shape = RoundedCornerShape(10.dp),
                                )
                                .clickable {
                                    episodeIndex = idx
                                    vm.resolveCurrentEpisode(detail, lineIndex, episodeIndex)
                                }
                                .padding(horizontal = 10.dp, vertical = 10.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                        ) {
                            Text(
                                text = ep.name,
                                color = if (active) CinemaTheme.OnWhite else CinemaTheme.TextPrimary,
                                fontSize = 12.sp,
                                fontWeight = if (active) FontWeight.Bold else FontWeight.Normal,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            ep.subLabel?.takeIf { it.isNotBlank() }?.let { sub ->
                                Text(sub, color = if (active) CinemaTheme.OnWhite else CinemaTheme.AccentWarm, fontSize = 10.sp, maxLines = 1)
                            }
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
                    .clip(RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp))
                    .background(CinemaTheme.SurfacePanel)
                    .border(0.75.dp, CinemaTheme.Hairline, RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp))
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
                        .background(Color(0x33FFFFFF)),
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
                        LazyColumn(modifier = Modifier.height(220.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                            items(detail.playLines.indices.toList()) { idx ->
                                val line = detail.playLines[idx]
                                val active = idx == lineIndex
                                Row(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .clip(RoundedCornerShape(12.dp))
                                        .background(if (active) CinemaTheme.PureWhite else CinemaTheme.SurfaceCard)
                                        .clickable {
                                            lineIndex = idx
                                            episodeIndex = episodeIndex.coerceAtMost((line.episodes.size - 1).coerceAtLeast(0))
                                            vm.resolveCurrentEpisode(detail, lineIndex, episodeIndex)
                                            activeSheet = PlayerSheet.NONE
                                        }
                                        .padding(horizontal = 14.dp, vertical = 12.dp),
                                    horizontalArrangement = Arrangement.SpaceBetween,
                                ) {
                                    Text(line.name, color = if (active) CinemaTheme.OnWhite else CinemaTheme.TextPrimary, fontSize = 14.sp, fontWeight = FontWeight.Medium)
                                    Text("${line.episodes.size} 集", color = if (active) Color(0x99090A0F) else CinemaTheme.TextMuted, fontSize = 12.sp)
                                }
                            }
                        }
                    }
                    PlayerSheet.EPISODES -> {
                        Text("选择剧集", color = CinemaTheme.TextPrimary, fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
                        Spacer(Modifier.height(12.dp))
                        val eps = currentLine?.episodes.orEmpty()
                        LazyVerticalGrid(
                            columns = GridCells.Adaptive(minSize = 86.dp),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                            modifier = Modifier.height(240.dp),
                        ) {
                            itemsIndexed(eps) { idx, ep ->
                                val active = idx == episodeIndex
                                Box(
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(10.dp))
                                        .background(if (active) CinemaTheme.PureWhite else CinemaTheme.SurfaceCard)
                                        .clickable {
                                            episodeIndex = idx
                                            vm.resolveCurrentEpisode(detail, lineIndex, episodeIndex)
                                            activeSheet = PlayerSheet.NONE
                                        }
                                        .padding(10.dp),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Text(ep.name, color = if (active) CinemaTheme.OnWhite else CinemaTheme.TextPrimary, fontSize = 12.sp, fontWeight = FontWeight.Medium, maxLines = 1)
                                }
                            }
                        }
                    }
                    PlayerSheet.TRACKS -> {
                        Text("音轨与字幕", color = CinemaTheme.TextPrimary, fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
                        Spacer(Modifier.height(12.dp))
                        if (playbackState.audioTracks.isNotEmpty()) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Icon(Icons.Rounded.Audiotrack, null, tint = CinemaTheme.TextSecondary, modifier = Modifier.size(16.dp))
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
                                Icon(Icons.Rounded.Subtitles, null, tint = CinemaTheme.TextSecondary, modifier = Modifier.size(16.dp))
                                Spacer(Modifier.width(6.dp))
                                Text("字幕", color = CinemaTheme.TextSecondary, fontSize = 13.sp)
                            }
                            Spacer(Modifier.height(8.dp))
                            LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                items(playbackState.subtitleTracks) { sub ->
                                    CinemaFilterPill(sub.label, sub.selected) {
                                        player.selectTrack(C.TRACK_TYPE_TEXT, sub)
                                        activeSheet = PlayerSheet.NONE
                                    }
                                }
                            }
                        }
                    }
                    PlayerSheet.NONE -> {}
                }
            }
        }
    }
}

@Composable
private fun CompactPlayerAction(icon: ImageVector, label: String, onClick: () -> Unit) {
    Row(
        modifier = Modifier
            .clip(RoundedCornerShape(999.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 7.dp, vertical = 5.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, label, tint = CinemaTheme.TextPrimary, modifier = Modifier.size(16.dp))
        Spacer(Modifier.width(3.dp))
        Text(label, color = CinemaTheme.TextPrimary, fontSize = 11.sp)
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
