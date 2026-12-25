package com.auv.tv

import android.view.ViewGroup
import android.widget.FrameLayout
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.background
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
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.LinearProgressIndicator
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
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.media3.common.C
import androidx.media3.common.util.UnstableApi
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView
import com.auv.core.AuvMediaPlayer
import com.auv.core.MediaTitleNormalizer
import com.auv.core.VodDetail
import kotlinx.coroutines.delay

private enum class TvPlayerDrawer { NONE, EPISODES, LINES, SETTINGS }

@androidx.annotation.OptIn(UnstableApi::class)
@Composable
fun TvPlayerScreen(
    vm: TvViewModel,
    detail: VodDetail,
    initialLineIndex: Int,
    initialEpisodeIndex: Int,
    startPositionMs: Long,
    onBack: () -> Unit,
) {
    val context = LocalContext.current
    val resolve by vm.resolveState.collectAsState()
    val liveDetail by vm.currentDetail.collectAsState()
    val lineProbes by vm.lineProbes.collectAsState()

    val activeDetail = remember(liveDetail, detail) {
        liveDetail?.takeIf { it.vodId == detail.vodId && it.playLines.size >= detail.playLines.size } ?: detail
    }

    var lineIndex by remember { mutableIntStateOf(initialLineIndex) }
    var episodeIndex by remember { mutableIntStateOf(initialEpisodeIndex) }
    var pendingResumeMs by remember { mutableLongStateOf(startPositionMs) }
    var osdVisible by remember { mutableStateOf(true) }
    var drawer by remember { mutableStateOf(TvPlayerDrawer.NONE) }
    var resizeMode by remember { mutableIntStateOf(AspectRatioFrameLayout.RESIZE_MODE_FIT) }
    var throughputText by remember { mutableStateOf("") }
    var failoverHint by remember { mutableStateOf<String?>(null) }

    val failedLines = remember(activeDetail.vodId, episodeIndex) { mutableStateListOf<Int>() }

    val player = remember { AuvMediaPlayer(context, isTvLowMem = true) }
    val pState by player.state.collectAsState()

    val currentLine = activeDetail.playLines.getOrNull(lineIndex)
    val currentEp = currentLine?.episodes?.getOrNull(episodeIndex)

    fun togglePauseWithSync() {
        val wasPlaying = player.state.value.isPlaying
        player.togglePlayPause()
        if (wasPlaying) {
            val st = player.state.value
            if (st.positionMs > 2_000L) {
                vm.recordPlaybackProgress(activeDetail, lineIndex, episodeIndex, st.positionMs, st.durationMs, triggerSync = true)
            } else {
                vm.onPlayerPausedOrSwitched()
            }
        }
    }

    fun switchToNextHealthyLine(reasonHint: String): Boolean {
        if (activeDetail.playLines.size <= 1) return false
        if (lineIndex !in failedLines) failedLines.add(lineIndex)
        val candidates = activeDetail.playLines.indices
            .filter { it !in failedLines && lineProbes[it]?.alive != false }
            .sortedByDescending { lineProbes[it]?.speedKbps ?: 1L }
        val nextIdx = candidates.firstOrNull() ?: return false
        val nextLine = activeDetail.playLines[nextIdx]
        val savedPos = player.state.value.positionMs.takeIf { it > 2_000L } ?: pendingResumeMs
        val matchedEpIdx = MediaTitleNormalizer.findMatchingEpisodeIndex(
            nextLine.episodes,
            episodeIndex,
            currentEp?.name.orEmpty(),
        )
        pendingResumeMs = savedPos
        lineIndex = nextIdx
        episodeIndex = matchedEpIdx
        player.stop()
        vm.resolveEpisode(activeDetail, nextIdx, matchedEpIdx)
        failoverHint = "$reasonHint，已自动切至 ${nextLine.name}"
        return true
    }

    DisposableEffect(Unit) {
        onDispose {
            val st = player.state.value
            if (st.positionMs > 3_000L) {
                vm.recordPlaybackProgress(activeDetail, lineIndex, episodeIndex, st.positionMs, st.durationMs, triggerSync = true)
            } else {
                vm.onPlayerPausedOrSwitched()
            }
            player.release()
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

    LaunchedEffect(resolve.stream?.streamUrl) {
        val url = resolve.stream?.streamUrl ?: return@LaunchedEffect
        val resumeMs = pendingResumeMs
        pendingResumeMs = 0L
        player.open(url, resumeMs)
    }

    // 1s progress poll + 8s zero-progress stall / error failover watchdog
    LaunchedEffect(activeDetail.playLines.size, lineIndex, episodeIndex) {
        var stalledTicks = 0
        var lastPosMs = -1L
        var lastBufMs = -1L
        while (true) {
            delay(1000)
            player.pollProgress()
            val stats = vm.repo.getProxyStats()
            throughputText = formatTvSpeed(stats.bps.toLong())
            val st = player.state.value
            if (st.isPlaying && st.positionMs > 5_000L) {
                vm.recordPlaybackProgress(activeDetail, lineIndex, episodeIndex, st.positionMs, st.durationMs, triggerSync = false)
            }

            val hasNonAuthError = !resolve.loading &&
                resolve.authProvider == null &&
                (resolve.error != null || st.errorMessage != null)
            if (hasNonAuthError) {
                if (switchToNextHealthyLine("当前线路不可用")) {
                    stalledTicks = 0
                    continue
                }
            }

            if (st.isBuffering && !resolve.loading) {
                if (st.positionMs == lastPosMs && st.bufferedMs <= lastBufMs) {
                    stalledTicks += 1
                    if (stalledTicks >= 8) {
                        if (switchToNextHealthyLine("当前线路缓冲卡顿")) {
                            stalledTicks = 0
                            continue
                        }
                    }
                } else {
                    stalledTicks = 0
                }
            } else {
                stalledTicks = 0
            }
            lastPosMs = st.positionMs
            lastBufMs = st.bufferedMs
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
            update = { it.resizeMode = resizeMode },
            modifier = Modifier.fillMaxSize(),
        )

        if (resolve.loading || pState.isBuffering) {
            Column(
                modifier = Modifier
                    .align(Alignment.Center)
                    .tvFrostedModal(RoundedCornerShape(18.dp))
                    .padding(horizontal = 28.dp, vertical = 20.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                CircularProgressIndicator(color = TvCinema.FocusWhite, strokeWidth = 3.dp, modifier = Modifier.size(34.dp))
                Spacer(Modifier.height(12.dp))
                Text(
                    text = if (resolve.loading) "正在解析高清直链..." else "缓冲中 $throughputText",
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
                    .padding(horizontal = 24.dp, vertical = 10.dp),
            ) {
                Text(msg, color = TvCinema.TextPrimary, fontSize = 14.5.sp, fontWeight = FontWeight.SemiBold)
            }
        }

        val errMsg = resolve.error ?: pState.errorMessage
        if (errMsg != null && !resolve.loading) {
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(Color(0xE0050609)),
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
                            TvFocusCard(
                                onClick = { vm.startCloudQr(resolve.authProvider!!) },
                                invertOnFocus = true,
                                cornerRadius = 999.dp,
                            ) { focused ->
                                Text(
                                    "扫码登录网盘",
                                    color = if (focused) TvCinema.OnFocusWhite else TvCinema.TextPrimary,
                                    fontWeight = FontWeight.Bold,
                                    fontSize = 15.sp,
                                    modifier = Modifier.padding(horizontal = 24.dp, vertical = 12.dp),
                                )
                            }
                        } else {
                            TvFocusCard(
                                onClick = {
                                    pendingResumeMs = player.state.value.positionMs
                                    vm.resolveEpisode(activeDetail, lineIndex, episodeIndex)
                                },
                                invertOnFocus = true,
                                cornerRadius = 999.dp,
                            ) { focused ->
                                Text(
                                    "重试播放",
                                    color = if (focused) TvCinema.OnFocusWhite else TvCinema.TextPrimary,
                                    fontWeight = FontWeight.Bold,
                                    fontSize = 15.sp,
                                    modifier = Modifier.padding(horizontal = 24.dp, vertical = 12.dp),
                                )
                            }
                        }
                        if (activeDetail.playLines.size > 1) {
                            TvFocusCard(
                                onClick = {
                                    if (!switchToNextHealthyLine("切换备用线路")) {
                                        val next = (lineIndex + 1) % activeDetail.playLines.size
                                        pendingResumeMs = player.state.value.positionMs
                                        lineIndex = next
                                        episodeIndex = episodeIndex.coerceAtMost((activeDetail.playLines[next].episodes.size - 1).coerceAtLeast(0))
                                        vm.resolveEpisode(activeDetail, lineIndex, episodeIndex)
                                    }
                                },
                                invertOnFocus = true,
                                cornerRadius = 999.dp,
                            ) { focused ->
                                Text(
                                    "切换线路",
                                    color = if (focused) TvCinema.OnFocusWhite else TvCinema.TextPrimary,
                                    fontSize = 15.sp,
                                    modifier = Modifier.padding(horizontal = 22.dp, vertical = 12.dp),
                                )
                            }
                        }
                        TvFocusCard(onClick = onBack, invertOnFocus = true, cornerRadius = 999.dp) { focused ->
                            Text(
                                "返回",
                                color = if (focused) TvCinema.OnFocusWhite else TvCinema.TextPrimary,
                                fontSize = 15.sp,
                                modifier = Modifier.padding(horizontal = 22.dp, vertical = 12.dp),
                            )
                        }
                    }
                }
            }
        }

        // Frosted Silver-White Bottom & Top OSD
        AnimatedVisibility(
            visible = osdVisible && drawer == TvPlayerDrawer.NONE && errMsg == null,
            enter = fadeIn(),
            exit = fadeOut(),
            modifier = Modifier.fillMaxSize(),
        ) {
            Box(modifier = Modifier.fillMaxSize()) {
                Row(
                    modifier = Modifier
                        .align(Alignment.TopCenter)
                        .fillMaxWidth()
                        .background(Brush.verticalGradient(listOf(Color(0xD4040508), Color.Transparent)))
                        .padding(horizontal = 44.dp, vertical = 26.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column {
                        Text(
                            text = "${activeDetail.vodName} · ${currentEp?.name.orEmpty()}",
                            color = TvCinema.TextPrimary,
                            fontSize = 24.sp,
                            fontWeight = FontWeight.Bold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Spacer(Modifier.height(4.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            Text(currentLine?.name.orEmpty(), color = TvCinema.TextSecondary, fontSize = 14.sp)
                            resolve.stream?.resolutionLabel?.let {
                                Text(it, color = TvCinema.IceCrystal, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                            }
                            if (throughputText.isNotEmpty()) {
                                Text(throughputText, color = TvCinema.TextSecondary, fontSize = 14.sp)
                            }
                        }
                    }
                }

                Column(
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .fillMaxWidth()
                        .background(Brush.verticalGradient(listOf(Color.Transparent, Color(0xE0040508))))
                        .padding(horizontal = 44.dp, vertical = 28.dp),
                ) {
                    val dur = pState.durationMs.coerceAtLeast(1L)
                    val progress = (pState.positionMs.toFloat() / dur.toFloat()).coerceIn(0f, 1f)
                    LinearProgressIndicator(
                        progress = { progress },
                        color = TvCinema.FocusWhite,
                        trackColor = Color(0x36FFFFFF),
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(5.dp)
                            .clip(RoundedCornerShape(999.dp)),
                    )
                    Spacer(Modifier.height(10.dp))
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(
                            "${formatTvClock(pState.positionMs)} / ${formatTvClock(pState.durationMs)}",
                            color = TvCinema.TextPrimary,
                            fontSize = 15.sp,
                            fontWeight = FontWeight.Medium,
                        )
                        Text(
                            "确认键 暂停/播放  ·  左右 快退/快进  ·  下键 选集  ·  上键 设置",
                            color = TvCinema.TextMuted,
                            fontSize = 13.5.sp,
                        )
                    }
                }
            }
        }

        // Right frosted glass drawer for Episodes / Lines / Settings
        if (drawer != TvPlayerDrawer.NONE) {
            Box(
                modifier = Modifier
                    .align(Alignment.CenterEnd)
                    .width(400.dp)
                    .fillMaxHeight()
                    .tvFrostedModal(RoundedCornerShape(topStart = 24.dp, bottomStart = 24.dp))
                    .padding(26.dp),
            ) {
                Column(modifier = Modifier.fillMaxSize()) {
                    Text(
                        text = when (drawer) {
                            TvPlayerDrawer.EPISODES -> "选择剧集"
                            TvPlayerDrawer.LINES -> "切换线路"
                            TvPlayerDrawer.SETTINGS -> "播放设置"
                            TvPlayerDrawer.NONE -> ""
                        },
                        color = TvCinema.TextPrimary,
                        fontSize = 22.sp,
                        fontWeight = FontWeight.Bold,
                    )
                    Spacer(Modifier.height(18.dp))

                    when (drawer) {
                        TvPlayerDrawer.EPISODES -> {
                            val eps = currentLine?.episodes.orEmpty()
                            LazyColumn(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                                itemsIndexed(eps) { idx, ep ->
                                    TvFocusCard(
                                        onClick = {
                                            episodeIndex = idx
                                            pendingResumeMs = 0L
                                            vm.recordPlaybackProgress(activeDetail, lineIndex, episodeIndex, 0L, 0L, triggerSync = true)
                                            vm.resolveEpisode(activeDetail, lineIndex, episodeIndex)
                                            drawer = TvPlayerDrawer.NONE
                                        },
                                        selected = idx == episodeIndex,
                                        invertOnFocus = true,
                                        cornerRadius = 12.dp,
                                        modifier = Modifier.fillMaxWidth(),
                                    ) { focused ->
                                        val active = focused || idx == episodeIndex
                                        Row(
                                            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 14.dp),
                                            horizontalArrangement = Arrangement.SpaceBetween,
                                        ) {
                                            Text(
                                                ep.name,
                                                color = if (active) TvCinema.OnFocusWhite else TvCinema.TextPrimary,
                                                fontSize = 15.sp,
                                                fontWeight = FontWeight.Medium,
                                            )
                                            ep.subLabel?.let {
                                                Text(it, color = if (active) TvCinema.OnFocusWhite else TvCinema.SilverMist, fontSize = 12.sp)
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
                                    val isDead = probe != null && !probe.alive
                                    TvFocusCard(
                                        onClick = {
                                            val savedPos = player.state.value.positionMs.takeIf { it > 2_000L } ?: 0L
                                            val matchedEp = MediaTitleNormalizer.findMatchingEpisodeIndex(
                                                line.episodes,
                                                episodeIndex,
                                                currentEp?.name.orEmpty(),
                                            )
                                            pendingResumeMs = savedPos
                                            lineIndex = idx
                                            episodeIndex = matchedEp
                                            vm.resolveEpisode(activeDetail, lineIndex, episodeIndex)
                                            drawer = TvPlayerDrawer.NONE
                                        },
                                        selected = idx == lineIndex,
                                        invertOnFocus = true,
                                        cornerRadius = 12.dp,
                                        modifier = Modifier.fillMaxWidth().alpha(if (isDead) 0.5f else 1f),
                                    ) { focused ->
                                        val active = focused || idx == lineIndex
                                        val tag = when {
                                            probe == null -> "${line.episodes.size} 集"
                                            probe.alive && probe.speedKbps > 0L -> "⚡ ${probe.speedLabel}"
                                            else -> "不可用"
                                        }
                                        Row(
                                            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 14.dp),
                                            horizontalArrangement = Arrangement.SpaceBetween,
                                        ) {
                                            Text(line.name, color = if (active) TvCinema.OnFocusWhite else TvCinema.TextPrimary, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                                            Spacer(Modifier.width(8.dp))
                                            Text(tag, color = if (active) TvCinema.OnFocusWhite else if (isDead) TvCinema.Danger else TvCinema.IceCrystal, fontSize = 13.sp)
                                        }
                                    }
                                }
                            }
                        }
                        TvPlayerDrawer.SETTINGS -> {
                            LazyColumn(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                                item {
                                    Text("播放倍速", color = TvCinema.TextMuted, fontSize = 13.sp)
                                    Spacer(Modifier.height(8.dp))
                                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                        listOf(1.0f, 1.25f, 1.5f, 2.0f).forEach { spd ->
                                            val sel = pState.speed == spd
                                            TvFocusCard(
                                                onClick = { player.setSpeed(spd) },
                                                selected = sel,
                                                invertOnFocus = true,
                                                cornerRadius = 999.dp,
                                            ) { focused ->
                                                val active = focused || sel
                                                Text(
                                                    "${spd}x",
                                                    color = if (active) TvCinema.OnFocusWhite else TvCinema.TextPrimary,
                                                    fontSize = 14.sp,
                                                    fontWeight = FontWeight.SemiBold,
                                                    modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
                                                )
                                            }
                                        }
                                    }
                                }
                                item {
                                    Text("画面比例", color = TvCinema.TextMuted, fontSize = 13.sp)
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
                                                invertOnFocus = true,
                                                cornerRadius = 999.dp,
                                            ) { focused ->
                                                val active = focused || sel
                                                Text(
                                                    label,
                                                    color = if (active) TvCinema.OnFocusWhite else TvCinema.TextPrimary,
                                                    fontSize = 14.sp,
                                                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                                                )
                                            }
                                        }
                                    }
                                }
                                item {
                                    TvFocusCard(
                                        onClick = { drawer = TvPlayerDrawer.LINES },
                                        invertOnFocus = true,
                                        cornerRadius = 12.dp,
                                        modifier = Modifier.fillMaxWidth(),
                                    ) { focused ->
                                        Text(
                                            "切换播放线路 (${activeDetail.playLines.size} 条)",
                                            color = if (focused) TvCinema.OnFocusWhite else TvCinema.TextPrimary,
                                            fontSize = 15.sp,
                                            modifier = Modifier.padding(14.dp),
                                        )
                                    }
                                }
                                if (pState.audioTracks.size > 1) {
                                    item {
                                        Text("音轨选择", color = TvCinema.TextMuted, fontSize = 13.sp)
                                        Spacer(Modifier.height(8.dp))
                                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                            pState.audioTracks.forEach { trk ->
                                                TvFocusCard(
                                                    onClick = { player.selectTrack(C.TRACK_TYPE_AUDIO, trk) },
                                                    selected = trk.selected,
                                                    invertOnFocus = true,
                                                    cornerRadius = 10.dp,
                                                    modifier = Modifier.fillMaxWidth(),
                                                ) { focused ->
                                                    val active = focused || trk.selected
                                                    Text(
                                                        trk.label,
                                                        color = if (active) TvCinema.OnFocusWhite else TvCinema.TextPrimary,
                                                        fontSize = 14.sp,
                                                        modifier = Modifier.padding(12.dp),
                                                    )
                                                }
                                            }
                                        }
                                    }
                                }
                                if (pState.subtitleTracks.isNotEmpty()) {
                                    item {
                                        Text("内封字幕", color = TvCinema.TextMuted, fontSize = 13.sp)
                                        Spacer(Modifier.height(8.dp))
                                        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                            pState.subtitleTracks.forEach { sub ->
                                                TvFocusCard(
                                                    onClick = { player.selectTrack(C.TRACK_TYPE_TEXT, sub) },
                                                    selected = sub.selected,
                                                    invertOnFocus = true,
                                                    cornerRadius = 10.dp,
                                                    modifier = Modifier.fillMaxWidth(),
                                                ) { focused ->
                                                    val active = focused || sub.selected
                                                    Text(
                                                        sub.label,
                                                        color = if (active) TvCinema.OnFocusWhite else TvCinema.TextPrimary,
                                                        fontSize = 14.sp,
                                                        modifier = Modifier.padding(12.dp),
                                                    )
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        TvPlayerDrawer.NONE -> {}
                    }
                }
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
