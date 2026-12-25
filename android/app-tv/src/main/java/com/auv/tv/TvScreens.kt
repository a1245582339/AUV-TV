package com.auv.tv

import android.app.Activity
import android.os.Build
import androidx.activity.compose.BackHandler
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.focusable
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
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Cloud
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.Devices
import androidx.compose.material.icons.rounded.Folder
import androidx.compose.material.icons.rounded.History
import androidx.compose.material.icons.rounded.Home
import androidx.compose.material.icons.rounded.LiveTv
import androidx.compose.material.icons.rounded.MoreHoriz
import androidx.compose.material.icons.rounded.Movie
import androidx.compose.material.icons.rounded.NotificationsActive
import androidx.compose.material.icons.rounded.NotificationsNone
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.QrCode2
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material.icons.rounded.Speed
import androidx.compose.material.icons.rounded.Star
import androidx.compose.material.icons.rounded.Sync
import androidx.compose.material.icons.rounded.SystemUpdate
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.core.graphics.drawable.toBitmap
import androidx.media3.common.util.UnstableApi
import androidx.media3.ui.PlayerView
import coil.compose.AsyncImage
import coil.request.ImageRequest
import com.auv.core.AmbientPalette
import com.auv.core.ApkUpdater
import com.auv.core.AuvMediaPlayer
import com.auv.core.FollowedSeriesItem
import com.auv.core.PairingCodeSession
import com.auv.core.QrCodeBitmap
import com.auv.core.SiteWithHealth
import com.auv.core.VodDetail
import com.auv.core.VodItem
import com.auv.core.WatchHistoryItem
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

private val TvPosterCanvasBg = Color(0xFF0E111A)
private val TvPosterFocusBg = Color(0xFF131724)

@Composable
fun TvRootScreen(vm: TvViewModel) {
    val activeTab by vm.activeTab.collectAsState()
    val overlay by vm.overlay.collectAsState()
    val banner by vm.bannerMessage.collectAsState()
    val qrSession by vm.qrSession.collectAsState()
    val qrStatus by vm.qrStatus.collectAsState()
    val multiRepos by vm.multiRepos.collectAsState()
    val availableUpdate by vm.availableUpdate.collectAsState()
    val focusedItem by vm.focusedPreviewItem.collectAsState()
    val payload by vm.homePayload.collectAsState()
    val pairingSession by vm.pairingSession.collectAsState()
    val pairingModalOpen by vm.pairingModalOpen.collectAsState()
    val createPairError by vm.createPairError.collectAsState()
    val pendingPairingOverwrite by vm.pendingPairingOverwrite.collectAsState()
    val pendingSourceChange by vm.pendingSourceChange.collectAsState()
    val syncBusy by vm.syncBusy.collectAsState()
    val relayTitle by vm.relayResolvingTitle.collectAsState()

    val context = LocalContext.current
    val activity = context as? Activity
    val scope = rememberCoroutineScope()
    var lastBackMs by remember { mutableLongStateOf(0L) }
    var downloadProgress by remember { mutableStateOf<Float?>(null) }
    var showTvPairKeypad by remember { mutableStateOf(false) }
    var tvClaimErrorEpoch by remember { mutableIntStateOf(0) }
    val showGeneratedPairModal = pairingModalOpen || pairingSession != null

    // Cool frosted cinema ambient hue extracted from focused/hero artwork (zero golden/amber tint)
    val heroCandidate = focusedItem ?: payload.recommend.firstOrNull()
    var targetAmbientColor by remember { mutableStateOf(Color(0xFF1B3B6F)) }
    LaunchedEffect(heroCandidate?.vodId) {
        if (heroCandidate != null) {
            targetAmbientColor = Color(AmbientPalette.fallbackColorInt("${heroCandidate.vodId}:${heroCandidate.vodName}"))
        }
    }
    val ambientColor by animateColorAsState(
        targetValue = targetAmbientColor,
        animationSpec = tween(durationMillis = 550),
        label = "tvAmbientWash",
    )

    BackHandler(
        enabled = overlay == TvOverlay.None &&
            !showTvPairKeypad &&
            !showGeneratedPairModal &&
            pendingPairingOverwrite == null &&
            pendingSourceChange == null,
    ) {
        if (activeTab != TvTab.HOME) {
            vm.selectTab(TvTab.HOME)
        } else {
            val now = System.currentTimeMillis()
            if (now - lastBackMs < 2000L) {
                activity?.finish()
            } else {
                lastBackMs = now
                vm.showBanner("再按一次返回键退出地道影视 TV")
            }
        }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(TvCinema.BgCanvas),
    ) {
        when (val ov = overlay) {
            is TvOverlay.Player -> {
                TvPlayerScreen(
                    vm = vm,
                    detail = ov.detail,
                    initialLineIndex = ov.lineIndex,
                    initialEpisodeIndex = ov.episodeIndex,
                    startPositionMs = ov.startPositionMs,
                    onBack = { vm.dismissOverlay() },
                )
            }
            is TvOverlay.Detail -> {
                TvDetailStage(vm = vm, titleHint = ov.titleHint, onBack = { vm.dismissOverlay() })
            }
            is TvOverlay.AggregatePan -> {
                TvAggregatePanStage(
                    vm = vm,
                    siteKey = ov.siteKey,
                    siteName = ov.siteName,
                    keyword = ov.keyword,
                    onBack = { vm.dismissOverlay() },
                )
            }
            TvOverlay.None -> {
                if (activeTab == TvTab.LIVE) {
                    TvLiveStage(vm = vm, onExitLive = { vm.selectTab(TvTab.HOME) })
                } else {
                    Box(modifier = Modifier.fillMaxSize()) {
                        // Blurred poster ambient atmosphere beneath frosted glass UI
                        if (heroCandidate != null && heroCandidate.vodPic.isNotBlank()) {
                            AsyncImage(
                                model = vm.repo.buildPosterProxyUrl(heroCandidate.vodPic),
                                contentDescription = null,
                                contentScale = ContentScale.Crop,
                                modifier = Modifier
                                    .fillMaxSize()
                                    .blur(44.dp)
                                    .alpha(0.26f),
                            )
                        }
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .fillMaxHeight(0.72f)
                                .background(
                                    Brush.verticalGradient(
                                        0f to ambientColor.copy(alpha = 0.80f),
                                        0.58f to ambientColor.copy(alpha = 0.36f),
                                        1f to TvCinema.BgCanvas,
                                    ),
                                ),
                        )
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .fillMaxHeight(0.72f)
                                .background(
                                    Brush.horizontalGradient(
                                        0f to Color(0x8E050609),
                                        0.55f to Color(0x2E050609),
                                        1f to Color.Transparent,
                                    ),
                                ),
                        )

                        Column(modifier = Modifier.fillMaxSize()) {
                            TvFloatingTopNavBar(
                                activeTab = activeTab,
                                onSelectTab = { vm.selectTab(it) },
                            )

                            Box(
                                modifier = Modifier
                                    .weight(1f)
                                    .fillMaxWidth(),
                            ) {
                                when (activeTab) {
                                    TvTab.HOME -> TvHomeStage(
                                        vm = vm,
                                        ambientColor = ambientColor,
                                        onAmbientSampled = { targetAmbientColor = it },
                                        onOpenPairKeypad = { showTvPairKeypad = true },
                                    )
                                    TvTab.SEARCH -> TvSearchStage(vm)
                                    TvTab.HISTORY -> TvHistoryStage(
                                        vm = vm,
                                        onOpenPairKeypad = { showTvPairKeypad = true },
                                    )
                                    TvTab.CLOUD -> TvCloudStage(vm)
                                    TvTab.SETTINGS -> TvSettingsStage(
                                        vm = vm,
                                        onOpenPairKeypad = { showTvPairKeypad = true },
                                    )
                                    TvTab.LIVE -> {}
                                }
                            }
                        }
                    }
                }
            }
        }

        // Cross-source relay resolving frosted overlay
        relayTitle?.let { title ->
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(Color(0xA6040508)),
                contentAlignment = Alignment.Center,
            ) {
                Column(
                    modifier = Modifier
                        .tvFrostedModal(RoundedCornerShape(24.dp))
                        .padding(horizontal = 36.dp, vertical = 28.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    CircularProgressIndicator(color = TvCinema.FocusWhite, strokeWidth = 3.dp, modifier = Modifier.size(38.dp))
                    Spacer(Modifier.height(16.dp))
                    Text("正在为您匹配最快活源接力续播", color = TvCinema.TextPrimary, fontSize = 18.sp, fontWeight = FontWeight.Bold)
                    Spacer(Modifier.height(6.dp))
                    Text("《$title》", color = TvCinema.IceCrystal, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }

        // Pure D-Pad 10ft 6-Digit Remote Keypad Modal (zero system IME needed!)
        if (showTvPairKeypad) {
            TvRemotePairKeypadModal(
                busy = syncBusy,
                resetEpoch = tvClaimErrorEpoch,
                onSubmit = { digits ->
                    vm.claimPairingCode(
                        code = digits,
                        onCompleted = { showTvPairKeypad = false },
                        onFailed = { tvClaimErrorEpoch += 1 },
                    )
                },
                onDismiss = {
                    vm.cancelPairingOperations()
                    showTvPairKeypad = false
                },
            )
        }

        // Generated 6-Digit Pairing Code Display Modal (Loading / Error / Ready)
        if (showGeneratedPairModal) {
            TvGeneratedPairCodeModal(
                session = pairingSession,
                busy = syncBusy,
                error = createPairError,
                onRetry = { vm.generatePairingCode() },
                onDismiss = { vm.dismissPairingSession() },
            )
        }

        // Branch 3: Source conflict confirmation modal when claiming a 6-digit code
        if (pendingPairingOverwrite != null) {
            TvFrostedConfirmModal(
                title = "两端片源不一致，无法直接合并",
                body = "当前设备配置的片源与对方设备不同。继续同步将使用对方设备的片源，并覆盖本机当前的片源、观看历史与追更记录。",
                cancelLabel = "取消同步",
                confirmLabel = "覆盖本机并同步",
                onCancel = { vm.cancelPairingOverwrite() },
                onConfirm = { vm.confirmPairingOverwrite() },
            )
        }

        // Source-change auto-disconnect confirmation modal when sync is active
        if (pendingSourceChange != null) {
            TvFrostedConfirmModal(
                title = "更换片源将断开本机同步",
                body = "当前设备已开启多端接力同步。更换片源后，本机将自动断开多端同步（其他已同步设备的数据不受影响；如需同步新片源，换源后重新生成 6 位接力码配对即可）。",
                cancelLabel = "取消",
                confirmLabel = "断开同步并换源",
                onCancel = { vm.cancelPendingSourceChange() },
                onConfirm = { vm.confirmDisconnectAndChangeSource() },
            )
        }

        // Sleek floating frosted pill toast
        banner?.let { msg ->
            Box(
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .padding(bottom = 28.dp)
                    .tvFrostedModal(RoundedCornerShape(999.dp))
                    .padding(horizontal = 24.dp, vertical = 12.dp),
            ) {
                Text(msg, color = TvCinema.TextPrimary, fontSize = 15.sp, fontWeight = FontWeight.Medium)
            }
        }

        // Multi-repo dialog
        if (multiRepos.isNotEmpty()) {
            AlertDialog(
                onDismissRequest = { vm.clearMultiRepos() },
                containerColor = TvCinema.SurfaceCard,
                shape = RoundedCornerShape(20.dp),
                title = { Text("选择多仓子仓库", color = TvCinema.TextPrimary, fontWeight = FontWeight.Bold) },
                text = {
                    LazyColumn(
                        modifier = Modifier.height(280.dp),
                        verticalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        items(multiRepos) { entry ->
                            TvFocusCard(
                                onClick = {
                                    vm.clearMultiRepos()
                                    vm.applyVodSubscription(entry.url)
                                },
                                invertOnFocus = true,
                                cornerRadius = 12.dp,
                                modifier = Modifier.fillMaxWidth(),
                            ) { focused ->
                                Column(modifier = Modifier.padding(14.dp)) {
                                    Text(
                                        entry.name,
                                        color = if (focused) TvCinema.OnFocusWhite else TvCinema.TextPrimary,
                                        fontWeight = FontWeight.SemiBold,
                                        fontSize = 15.sp,
                                    )
                                    Text(
                                        entry.url,
                                        color = if (focused) Color(0xAA08090E) else TvCinema.TextMuted,
                                        fontSize = 12.sp,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                        }
                    }
                },
                confirmButton = {
                    TextButton(onClick = { vm.clearMultiRepos() }) {
                        Text("关闭", color = TvCinema.TextSecondary)
                    }
                },
            )
        }

        // Cloud QR Login Modal
        qrSession?.let { session ->
            val bmp = remember(session.qrContent) { QrCodeBitmap.generate(session.qrContent, 520) }
            AlertDialog(
                onDismissRequest = { vm.cancelCloudQr() },
                containerColor = TvCinema.SurfaceCard,
                shape = RoundedCornerShape(22.dp),
                title = { Text("手机扫码登录网盘", color = TvCinema.TextPrimary, fontWeight = FontWeight.Bold) },
                text = {
                    Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.fillMaxWidth()) {
                        if (bmp != null) {
                            Box(
                                modifier = Modifier
                                    .clip(RoundedCornerShape(16.dp))
                                    .background(Color.White)
                                    .padding(14.dp),
                            ) {
                                Image(
                                    bitmap = bmp.asImageBitmap(),
                                    contentDescription = "QR",
                                    modifier = Modifier.size(220.dp),
                                )
                            }
                        } else {
                            CircularProgressIndicator(color = TvCinema.FocusWhite)
                        }
                        Spacer(Modifier.height(14.dp))
                        Text(qrStatus.ifBlank { session.hint }, color = TvCinema.TextSecondary, fontSize = 14.sp)
                    }
                },
                confirmButton = {
                    TextButton(onClick = { vm.cancelCloudQr() }) {
                        Text("关闭", color = TvCinema.TextSecondary)
                    }
                },
            )
        }

        // In-app APK update modal
        availableUpdate?.let { upd ->
            AlertDialog(
                onDismissRequest = { vm.dismissUpdate() },
                containerColor = TvCinema.SurfaceCard,
                shape = RoundedCornerShape(20.dp),
                title = { Text("发现新版地道影视 TV v${upd.version}", color = TvCinema.TextPrimary, fontWeight = FontWeight.Bold) },
                text = {
                    Column {
                        Text(upd.notes.ifBlank { "包含最新播放与界面优化，建议更新。" }, color = TvCinema.TextSecondary)
                        downloadProgress?.let { p ->
                            Spacer(Modifier.height(12.dp))
                            LinearProgressIndicator(progress = { p }, color = TvCinema.FocusWhite, modifier = Modifier.fillMaxWidth())
                            Text("正在下载 ${(p * 100).toInt()}%", color = TvCinema.TextPrimary, fontSize = 13.sp)
                        }
                    }
                },
                confirmButton = {
                    TvFocusCard(
                        onClick = {
                            if (downloadProgress == null) {
                                scope.launch {
                                    downloadProgress = 0.01f
                                    val ok = ApkUpdater.downloadAndInstallApk(
                                        context,
                                        upd.downloadUrl,
                                        "${BuildConfig.APPLICATION_ID}.fileprovider",
                                        onProgress = { downloadProgress = it },
                                    )
                                    downloadProgress = null
                                    if (ok) vm.dismissUpdate() else vm.showBanner("更新包下载失败")
                                }
                            }
                        },
                        invertOnFocus = true,
                        cornerRadius = 999.dp,
                    ) { focused ->
                        Text(
                            if (downloadProgress != null) "下载中" else "立即安装更新",
                            color = if (focused) TvCinema.OnFocusWhite else TvCinema.TextPrimary,
                            fontWeight = FontWeight.Bold,
                            modifier = Modifier.padding(horizontal = 20.dp, vertical = 10.dp),
                        )
                    }
                },
                dismissButton = {
                    TextButton(onClick = { vm.dismissUpdate() }) {
                        Text("稍后再说", color = TvCinema.TextMuted)
                    }
                },
            )
        }
    }
}

// =========================================================================
// 10FT D-PAD FRIENDLY 6-DIGIT PAIRING & CONFIRMATION MODALS (TV REMOTE OPTIMIZED)
// =========================================================================

@Composable
private fun TvFrostedConfirmModal(
    title: String,
    body: String,
    cancelLabel: String,
    confirmLabel: String,
    onCancel: () -> Unit,
    onConfirm: () -> Unit,
) {
    val cancelFocus = remember { FocusRequester() }
    LaunchedEffect(Unit) {
        delay(80)
        runCatching { cancelFocus.requestFocus() }
    }
    Dialog(
        onDismissRequest = onCancel,
        properties = DialogProperties(
            usePlatformDefaultWidth = false,
            dismissOnBackPress = true,
        ),
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Color(0xCC040508)),
            contentAlignment = Alignment.Center,
        ) {
            Column(
                modifier = Modifier
                    .width(560.dp)
                    .tvFrostedModal(RoundedCornerShape(24.dp))
                    .padding(horizontal = 32.dp, vertical = 28.dp),
            ) {
                Text(
                    text = title,
                    color = TvCinema.TextPrimary,
                    fontSize = 22.sp,
                    fontWeight = FontWeight.ExtraBold,
                )
                Spacer(Modifier.height(12.dp))
                Text(
                    text = body,
                    color = TvCinema.TextSecondary,
                    fontSize = 14.5.sp,
                    lineHeight = 22.sp,
                )
                Spacer(Modifier.height(24.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(12.dp, Alignment.End),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    TvFocusCard(
                        onClick = onCancel,
                        invertOnFocus = true,
                        cornerRadius = 999.dp,
                        modifier = Modifier.focusRequester(cancelFocus),
                    ) { focused ->
                        Text(
                            text = cancelLabel,
                            color = if (focused) TvCinema.OnFocusWhite else TvCinema.TextPrimary,
                            fontSize = 14.5.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.padding(horizontal = 22.dp, vertical = 10.dp),
                        )
                    }
                    TvFocusCard(
                        onClick = onConfirm,
                        invertOnFocus = true,
                        idleBg = TvCinema.FocusWhite,
                        focusedBg = TvCinema.FocusWhite,
                        cornerRadius = 999.dp,
                    ) {
                        Text(
                            text = confirmLabel,
                            color = TvCinema.OnFocusWhite,
                            fontSize = 14.5.sp,
                            fontWeight = FontWeight.Bold,
                            modifier = Modifier.padding(horizontal = 24.dp, vertical = 10.dp),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun TvRemotePairKeypadModal(
    busy: Boolean,
    resetEpoch: Int,
    onSubmit: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    var digits by remember { mutableStateOf("") }
    val centerKeyFocus = remember { FocusRequester() }
    val busyCancelFocus = remember { FocusRequester() }

    LaunchedEffect(resetEpoch) {
        if (resetEpoch > 0) {
            digits = ""
        }
    }

    fun appendDigit(d: Char) {
        if (busy || digits.length >= 6) return
        val next = digits + d
        digits = next
        if (next.length == 6) {
            onSubmit(next)
        }
    }

    LaunchedEffect(busy) {
        delay(80)
        if (busy) {
            runCatching { busyCancelFocus.requestFocus() }
        } else {
            runCatching { centerKeyFocus.requestFocus() }
        }
    }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(
            usePlatformDefaultWidth = false,
            dismissOnBackPress = true,
        ),
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Color(0xCC040508))
                .onPreviewKeyEvent { evt ->
                    if (evt.type != KeyEventType.KeyDown || busy) return@onPreviewKeyEvent false
                    when (evt.key) {
                        Key.Zero, Key.NumPad0 -> { appendDigit('0'); true }
                        Key.One, Key.NumPad1 -> { appendDigit('1'); true }
                        Key.Two, Key.NumPad2 -> { appendDigit('2'); true }
                        Key.Three, Key.NumPad3 -> { appendDigit('3'); true }
                        Key.Four, Key.NumPad4 -> { appendDigit('4'); true }
                        Key.Five, Key.NumPad5 -> { appendDigit('5'); true }
                        Key.Six, Key.NumPad6 -> { appendDigit('6'); true }
                        Key.Seven, Key.NumPad7 -> { appendDigit('7'); true }
                        Key.Eight, Key.NumPad8 -> { appendDigit('8'); true }
                        Key.Nine, Key.NumPad9 -> { appendDigit('9'); true }
                        Key.Backspace, Key.Delete -> {
                            if (digits.isNotEmpty()) digits = digits.dropLast(1)
                            true
                        }
                        else -> false
                    }
                },
            contentAlignment = Alignment.Center,
        ) {
            Row(
                modifier = Modifier
                    .width(740.dp)
                    .tvFrostedModal(RoundedCornerShape(26.dp))
                    .padding(horizontal = 36.dp, vertical = 30.dp),
                horizontalArrangement = Arrangement.spacedBy(34.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                // Left: 6 Large Digit Slots + Explanation + Actions
                Column(
                    modifier = Modifier.weight(1.1f),
                    horizontalAlignment = Alignment.Start,
                ) {
                    Text(
                        text = "输入接力码",
                        color = TvCinema.TextPrimary,
                        fontSize = 22.sp,
                        fontWeight = FontWeight.ExtraBold,
                    )
                    Spacer(Modifier.height(6.dp))
                    Text(
                        text = "用遥控器点选右侧数字，输满 6 位自动完成同步",
                        color = TvCinema.TextMuted,
                        fontSize = 13.sp,
                    )
                    Spacer(Modifier.height(18.dp))

                    Row(
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        repeat(6) { idx ->
                            val ch = digits.getOrNull(idx)?.toString().orEmpty()
                            val isActiveSlot = idx == digits.length && !busy
                            Box(
                                modifier = Modifier
                                    .width(50.dp)
                                    .height(62.dp)
                                    .tvFrostedGlass(
                                        shape = RoundedCornerShape(14.dp),
                                        elevated = ch.isNotEmpty() || isActiveSlot,
                                        borderWidth = if (isActiveSlot) 2.dp else 0.9.dp,
                                    ),
                                contentAlignment = Alignment.Center,
                            ) {
                                Text(
                                    text = ch.ifEmpty { "·" },
                                    color = if (ch.isNotEmpty()) TvCinema.FocusWhite else Color(0x48FFFFFF),
                                    fontFamily = FontFamily.Monospace,
                                    fontWeight = FontWeight.ExtraBold,
                                    fontSize = 28.sp,
                                )
                            }
                            if (idx == 2) {
                                Spacer(Modifier.width(4.dp))
                            }
                        }
                    }

                    Spacer(Modifier.height(22.dp))

                    if (busy) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            CircularProgressIndicator(color = TvCinema.FocusWhite, strokeWidth = 2.5.dp, modifier = Modifier.size(20.dp))
                            Text("正在解密并同步多端数据...", color = TvCinema.IceCrystal, fontSize = 14.5.sp)
                            TvFocusCard(
                                onClick = onDismiss,
                                invertOnFocus = true,
                                cornerRadius = 999.dp,
                                modifier = Modifier.focusRequester(busyCancelFocus),
                            ) { focused ->
                                Text(
                                    text = "取消",
                                    color = if (focused) TvCinema.OnFocusWhite else TvCinema.TextPrimary,
                                    fontSize = 14.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    modifier = Modifier.padding(horizontal = 18.dp, vertical = 9.dp),
                                )
                            }
                        }
                    } else {
                        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            TvFocusCard(
                                onClick = { if (digits.length == 6) onSubmit(digits) },
                                invertOnFocus = true,
                                idleBg = if (digits.length == 6) TvCinema.FocusWhite else TvCinema.GlassIdle,
                                cornerRadius = 999.dp,
                            ) { focused ->
                                val active = focused || digits.length == 6
                                Text(
                                    text = "确认配对",
                                    color = if (active) TvCinema.OnFocusWhite else TvCinema.TextSecondary,
                                    fontSize = 15.sp,
                                    fontWeight = FontWeight.Bold,
                                    modifier = Modifier.padding(horizontal = 24.dp, vertical = 11.dp),
                                )
                            }
                            TvFocusCard(
                                onClick = onDismiss,
                                invertOnFocus = true,
                                cornerRadius = 999.dp,
                            ) { focused ->
                                Text(
                                    text = "取消",
                                    color = if (focused) TvCinema.OnFocusWhite else TvCinema.TextPrimary,
                                    fontSize = 15.sp,
                                    modifier = Modifier.padding(horizontal = 22.dp, vertical = 11.dp),
                                )
                            }
                        }
                    }
                }

                // Right: Large 3x4 D-Pad Keypad Grid
                val keypadRows = listOf(
                    listOf("1", "2", "3"),
                    listOf("4", "5", "6"),
                    listOf("7", "8", "9"),
                    listOf("清空", "0", "退格"),
                )
                Column(
                    modifier = Modifier.width(268.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    keypadRows.forEach { row ->
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            row.forEach { keyLabel ->
                                val isCenterFive = keyLabel == "5"
                                TvFocusCard(
                                    onClick = {
                                        when (keyLabel) {
                                            "清空" -> if (!busy) digits = ""
                                            "退格" -> if (!busy && digits.isNotEmpty()) digits = digits.dropLast(1)
                                            else -> appendDigit(keyLabel.first())
                                        }
                                    },
                                    invertOnFocus = true,
                                    cornerRadius = 14.dp,
                                    scaleOnFocus = 1.07f,
                                    modifier = Modifier
                                        .weight(1f)
                                        .height(56.dp)
                                        .then(if (isCenterFive) Modifier.focusRequester(centerKeyFocus) else Modifier),
                                ) { focused ->
                                    val isDigit = keyLabel.length == 1
                                    Text(
                                        text = keyLabel,
                                        color = if (focused) TvCinema.OnFocusWhite else if (isDigit) TvCinema.TextPrimary else TvCinema.IceCrystal,
                                        fontFamily = if (isDigit) FontFamily.Monospace else FontFamily.Default,
                                        fontSize = if (isDigit) 22.sp else 14.sp,
                                        fontWeight = FontWeight.Bold,
                                        modifier = Modifier.align(Alignment.Center),
                                    )
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun TvGeneratedPairCodeModal(
    session: PairingCodeSession?,
    busy: Boolean,
    error: String?,
    onRetry: () -> Unit,
    onDismiss: () -> Unit,
) {
    val closeFocus = remember { FocusRequester() }
    val cancelFocus = remember { FocusRequester() }
    val retryFocus = remember { FocusRequester() }

    LaunchedEffect(session?.code, busy, error != null) {
        delay(60)
        when {
            session != null -> runCatching { closeFocus.requestFocus() }
            busy -> runCatching { cancelFocus.requestFocus() }
            else -> runCatching { retryFocus.requestFocus() }
        }
    }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(
            usePlatformDefaultWidth = false,
            dismissOnBackPress = true,
        ),
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Color(0xCC040508)),
            contentAlignment = Alignment.Center,
        ) {
            if (session == null) {
                Column(
                    modifier = Modifier
                        .width(520.dp)
                        .tvFrostedModal(RoundedCornerShape(24.dp))
                        .padding(horizontal = 32.dp, vertical = 28.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Text(
                        text = "生成接力码",
                        color = TvCinema.TextPrimary,
                        fontSize = 22.sp,
                        fontWeight = FontWeight.ExtraBold,
                    )
                    Spacer(Modifier.height(20.dp))
                    if (busy) {
                        CircularProgressIndicator(
                            color = TvCinema.FocusWhite,
                            strokeWidth = 3.dp,
                            modifier = Modifier.size(38.dp),
                        )
                        Spacer(Modifier.height(14.dp))
                        Text(
                            text = "正在生成 6 位数字接力码...",
                            color = TvCinema.IceCrystal,
                            fontSize = 15.sp,
                        )
                        Spacer(Modifier.height(24.dp))
                        TvFocusCard(
                            onClick = onDismiss,
                            invertOnFocus = true,
                            idleBg = TvCinema.FocusWhite,
                            cornerRadius = 999.dp,
                            modifier = Modifier.focusRequester(cancelFocus),
                        ) {
                            Text(
                                text = "取消",
                                color = TvCinema.OnFocusWhite,
                                fontWeight = FontWeight.Bold,
                                fontSize = 14.5.sp,
                                modifier = Modifier.padding(horizontal = 26.dp, vertical = 10.dp),
                            )
                        }
                    } else {
                        Text(
                            text = error ?: "生成 6 位接力码未完成，请检查网络后重试",
                            color = TvCinema.Danger,
                            fontSize = 15.sp,
                            textAlign = TextAlign.Center,
                            lineHeight = 22.sp,
                        )
                        Spacer(Modifier.height(24.dp))
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(14.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            TvFocusCard(
                                onClick = onRetry,
                                invertOnFocus = true,
                                idleBg = TvCinema.FocusWhite,
                                cornerRadius = 999.dp,
                                modifier = Modifier.focusRequester(retryFocus),
                            ) {
                                Text(
                                    text = "重试",
                                    color = TvCinema.OnFocusWhite,
                                    fontWeight = FontWeight.Bold,
                                    fontSize = 14.5.sp,
                                    modifier = Modifier.padding(horizontal = 26.dp, vertical = 10.dp),
                                )
                            }
                            TvFocusCard(
                                onClick = onDismiss,
                                invertOnFocus = true,
                                cornerRadius = 999.dp,
                            ) { focused ->
                                Text(
                                    text = "关闭",
                                    color = if (focused) TvCinema.OnFocusWhite else TvCinema.TextPrimary,
                                    fontWeight = FontWeight.SemiBold,
                                    fontSize = 14.5.sp,
                                    modifier = Modifier.padding(horizontal = 24.dp, vertical = 10.dp),
                                )
                            }
                        }
                    }
                }
            } else {
                val clean = session.code.filter { it.isDigit() }.padEnd(6, '0').take(6)
                val spacedCode = "${clean.take(3)} ${clean.drop(3)}"
                val qrBitmap = remember(session.qrPayload) {
                    QrCodeBitmap.generate(session.qrPayload.ifBlank { "auvsync://pair?code=$clean" }, 520)
                }
                var remainSec by remember(session.expiresAtMs) {
                    mutableLongStateOf(((session.expiresAtMs - System.currentTimeMillis()) / 1000L).coerceIn(0L, 600L))
                }
                LaunchedEffect(session.expiresAtMs) {
                    while (remainSec > 0L) {
                        delay(1000L)
                        remainSec = ((session.expiresAtMs - System.currentTimeMillis()) / 1000L).coerceIn(0L, 600L)
                    }
                }

                Row(
                    modifier = Modifier
                        .width(630.dp)
                        .tvFrostedModal(RoundedCornerShape(24.dp))
                        .padding(horizontal = 30.dp, vertical = 26.dp),
                    horizontalArrangement = Arrangement.spacedBy(26.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (qrBitmap != null) {
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(16.dp))
                                .background(Color.White)
                                .padding(10.dp),
                        ) {
                            Image(
                                bitmap = qrBitmap.asImageBitmap(),
                                contentDescription = "同步二维码",
                                modifier = Modifier.size(160.dp),
                            )
                        }
                    }
                    Column(modifier = Modifier.weight(1f)) {
                        Text("生成接力码", color = TvCinema.TextPrimary, fontSize = 21.sp, fontWeight = FontWeight.ExtraBold)
                        Spacer(Modifier.height(10.dp))
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .tvFrostedGlass(RoundedCornerShape(14.dp), elevated = true)
                                .padding(vertical = 12.dp, horizontal = 16.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(
                                text = spacedCode,
                                color = TvCinema.FocusWhite,
                                fontFamily = FontFamily.Monospace,
                                fontWeight = FontWeight.ExtraBold,
                                fontSize = 38.sp,
                                letterSpacing = 4.sp,
                            )
                        }
                        Spacer(Modifier.height(10.dp))
                        val mm = remainSec / 60L
                        val ss = remainSec % 60L
                        Text(
                            text = if (remainSec > 0L) {
                                "在另一台设备输入此码（%02d:%02d 内有效），连接后自动同步".format(mm, ss)
                            } else {
                                "接力码已过期，请重新生成"
                            },
                            color = if (remainSec > 0L) TvCinema.TextMuted else TvCinema.Danger,
                            fontSize = 12.5.sp,
                        )
                        Spacer(Modifier.height(16.dp))
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            TvFocusCard(
                                onClick = onDismiss,
                                invertOnFocus = true,
                                idleBg = TvCinema.FocusWhite,
                                cornerRadius = 999.dp,
                                modifier = Modifier.focusRequester(closeFocus),
                            ) {
                                Text(
                                    text = "关闭",
                                    color = TvCinema.OnFocusWhite,
                                    fontWeight = FontWeight.Bold,
                                    fontSize = 14.sp,
                                    modifier = Modifier.padding(horizontal = 24.dp, vertical = 9.dp),
                                )
                            }
                            TvFocusCard(
                                onClick = onRetry,
                                invertOnFocus = true,
                                cornerRadius = 999.dp,
                            ) { focused ->
                                Text(
                                    text = "重新生成",
                                    color = if (focused) TvCinema.OnFocusWhite else TvCinema.TextPrimary,
                                    fontWeight = FontWeight.SemiBold,
                                    fontSize = 14.sp,
                                    modifier = Modifier.padding(horizontal = 20.dp, vertical = 9.dp),
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

// =========================================================================
// FLOATING FROSTED TOP NAV BAR
// =========================================================================

@Composable
private fun TvFloatingTopNavBar(
    activeTab: TvTab,
    onSelectTab: (TvTab) -> Unit,
) {
    var clock by remember { mutableStateOf("") }
    LaunchedEffect(Unit) {
        val fmt = SimpleDateFormat("HH:mm", Locale.getDefault())
        while (true) {
            clock = fmt.format(Date())
            delay(15_000L)
        }
    }

    val navOrder = listOf(
        Triple(TvTab.HOME, Icons.Rounded.Home, "首页"),
        Triple(TvTab.SEARCH, Icons.Rounded.Search, "搜索"),
        Triple(TvTab.LIVE, Icons.Rounded.LiveTv, "直播"),
        Triple(TvTab.CLOUD, Icons.Rounded.Cloud, "网盘"),
        Triple(TvTab.HISTORY, Icons.Rounded.History, "历史"),
        Triple(TvTab.SETTINGS, Icons.Rounded.Settings, "设置"),
    )

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 44.dp, vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Row(
            horizontalArrangement = Arrangement.spacedBy(12.dp),
            verticalAlignment = Alignment.Top,
        ) {
            navOrder.forEach { (tab, icon, label) ->
                val isSelected = activeTab == tab
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    TvFocusCard(
                        onClick = { onSelectTab(tab) },
                        cornerRadius = 12.dp,
                        scaleOnFocus = 1.08f,
                        idleBg = if (isSelected) TvCinema.FocusWhite else TvCinema.GlassSubtle,
                        focusedBg = TvCinema.FocusWhite,
                        invertOnFocus = true,
                        selected = isSelected,
                        showIdleBorder = !isSelected,
                        modifier = Modifier.size(42.dp),
                    ) { focused ->
                        val active = focused || isSelected
                        Icon(
                            imageVector = icon,
                            contentDescription = label,
                            tint = if (active) TvCinema.OnFocusWhite else Color(0xE0FFFFFF),
                            modifier = Modifier
                                .align(Alignment.Center)
                                .size(22.dp),
                        )
                    }
                    Spacer(Modifier.height(3.dp))
                    Text(
                        text = if (isSelected) label else "",
                        color = TvCinema.TextPrimary,
                        fontSize = 11.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }
        }

        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(
                    modifier = Modifier
                        .size(26.dp)
                        .clip(RoundedCornerShape(7.dp))
                        .background(TvCinema.FocusWhite),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(Icons.Rounded.PlayArrow, null, tint = TvCinema.OnFocusWhite, modifier = Modifier.size(18.dp))
                }
                Spacer(Modifier.width(9.dp))
                Text(
                    text = "地道影视",
                    color = TvCinema.TextPrimary,
                    fontSize = 18.sp,
                    fontWeight = FontWeight.Bold,
                    letterSpacing = 0.5.sp,
                )
                Spacer(Modifier.width(8.dp))
                Box(
                    modifier = Modifier
                        .tvFrostedGlass(RoundedCornerShape(999.dp), elevated = true, borderWidth = 0.75.dp)
                        .padding(horizontal = 9.dp, vertical = 3.dp),
                ) {
                    Text("永久免费", color = TvCinema.IceCrystal, fontSize = 11.sp, fontWeight = FontWeight.Medium)
                }
            }
            if (clock.isNotEmpty()) {
                Text(
                    text = clock,
                    color = TvCinema.TextSecondary,
                    fontFamily = FontFamily.Monospace,
                    fontSize = 17.sp,
                    fontWeight = FontWeight.Medium,
                )
            }
        }
    }
}

// =========================================================================
// TV HOME STAGE — Frosted Ambient Hero + Follow Alert Capsule + Relay & Follow Shelves
// =========================================================================

@Composable
private fun TvHomeStage(
    vm: TvViewModel,
    ambientColor: Color,
    onAmbientSampled: (Color) -> Unit,
    onOpenPairKeypad: () -> Unit,
) {
    val sub by vm.subscription.collectAsState()
    val activeSiteKey by vm.activeSiteKey.collectAsState()
    val payload by vm.homePayload.collectAsState()
    val activeCat by vm.activeCategoryId.collectAsState()
    val catItems by vm.categoryItems.collectAsState()
    val loading by vm.homeLoading.collectAsState()
    val focusedItem by vm.focusedPreviewItem.collectAsState()
    val history by vm.history.collectAsState()
    val follows by vm.follows.collectAsState()
    val healthySites by vm.healthySites.collectAsState()
    val allSitesHealth by vm.allSitesHealth.collectAsState()
    val siteProbing by vm.siteProbing.collectAsState()

    val allConfiguredSites = remember(sub) {
        sub?.sites?.filter { it.capability != "config" && it.capability != "notice" }.orEmpty()
    }
    val visibleHealthySites = remember(healthySites, allConfiguredSites) {
        if (healthySites.isNotEmpty()) healthySites
        else allConfiguredSites.map { SiteWithHealth(site = it, alive = true) }
    }
    val filteredDeadCount = (allSitesHealth.size - visibleHealthySites.size).coerceAtLeast(0)

    val unreadFollowAlerts = remember(follows) {
        follows.filter { it.hasUnreadUpdate && it.latestEpisodeCount > 0 }
    }

    val displayItems = if (activeCat == null) payload.recommend else catItems
    val heroItem = focusedItem ?: displayItems.firstOrNull()
    val context = LocalContext.current

    val heroPosterUrl = heroItem?.vodPic?.let { vm.repo.buildPosterProxyUrl(it) }.orEmpty()
    var showSiteDialog by remember { mutableStateOf(false) }

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(top = 8.dp, bottom = 52.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        // TOP FOLLOW UPDATE REMINDER CAPSULE (10ft D-Pad One-Click Play!)
        if (unreadFollowAlerts.isNotEmpty()) {
            val topAlert = unreadFollowAlerts.first()
            item(key = "tv_follow_alert_${topAlert.normKey}") {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 44.dp),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    TvFocusCard(
                        onClick = { vm.jumpToFollowedLatestEpisode(topAlert) },
                        invertOnFocus = true,
                        cornerRadius = 999.dp,
                        scaleOnFocus = 1.03f,
                        idleBg = Color(0x28FFFFFF),
                    ) { focused ->
                        Text(
                            text = "🔔《${topAlert.title}》已更新至第 ${topAlert.latestEpisodeCount} 集 · 立即观看",
                            color = if (focused) TvCinema.OnFocusWhite else TvCinema.FocusWhite,
                            fontSize = 14.5.sp,
                            fontWeight = FontWeight.Bold,
                            modifier = Modifier.padding(horizontal = 22.dp, vertical = 10.dp),
                        )
                    }
                    TvFocusCard(
                        onClick = { vm.dismissFollowUpdateAlert(topAlert.normKey) },
                        invertOnFocus = true,
                        cornerRadius = 999.dp,
                        scaleOnFocus = 1.05f,
                    ) { focused ->
                        Icon(
                            imageVector = Icons.Rounded.Close,
                            contentDescription = "关闭提醒",
                            tint = if (focused) TvCinema.OnFocusWhite else TvCinema.TextSecondary,
                            modifier = Modifier.padding(9.dp).size(16.dp),
                        )
                    }
                }
            }
        }

        // BAND 1: Dynamic Frosted Ambient Hero Billboard
        item(key = "hero_billboard") {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(216.dp)
                    .padding(horizontal = 44.dp),
            ) {
                if (heroItem != null) {
                    val score = extractTvScore(heroItem.vodScore, heroItem.vodRemarks)
                    Row(
                        modifier = Modifier.fillMaxSize(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Column(
                            modifier = Modifier
                                .weight(1.15f)
                                .padding(end = 28.dp),
                        ) {
                            Text(
                                text = buildString {
                                    append(if (sub == null) "今日为您精选" else "正在聚焦")
                                    if (score != null) append("  ·  ★ $score")
                                },
                                color = TvCinema.IceCrystal,
                                fontSize = 14.sp,
                                fontWeight = FontWeight.SemiBold,
                                letterSpacing = 0.6.sp,
                            )
                            Spacer(Modifier.height(8.dp))
                            Text(
                                text = heroItem.vodName,
                                color = TvCinema.TextPrimary,
                                fontSize = 36.sp,
                                fontWeight = FontWeight.ExtraBold,
                                lineHeight = 42.sp,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                            heroItem.vodRemarks?.takeIf { it.isNotBlank() }?.let { rem ->
                                Spacer(Modifier.height(8.dp))
                                Text(
                                    text = rem,
                                    color = TvCinema.TextSecondary,
                                    fontSize = 15.sp,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                            Spacer(Modifier.height(20.dp))
                            Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                                TvFocusCard(
                                    onClick = { vm.openVodItem(heroItem) },
                                    cornerRadius = 999.dp,
                                    scaleOnFocus = 1.07f,
                                    idleBg = TvCinema.FocusWhite,
                                    focusedBg = TvCinema.FocusWhite,
                                    invertOnFocus = true,
                                ) {
                                    Row(
                                        modifier = Modifier.padding(horizontal = 22.dp, vertical = 11.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Icon(Icons.Rounded.PlayArrow, null, tint = TvCinema.OnFocusWhite, modifier = Modifier.size(18.dp))
                                        Spacer(Modifier.width(6.dp))
                                        Text(
                                            text = if (sub != null) "立即观看" else "全网检索",
                                            color = TvCinema.OnFocusWhite,
                                            fontSize = 14.5.sp,
                                            fontWeight = FontWeight.Bold,
                                        )
                                    }
                                }
                                TvFocusCard(
                                    onClick = {
                                        if (allConfiguredSites.isEmpty()) onOpenPairKeypad() else showSiteDialog = true
                                    },
                                    cornerRadius = 999.dp,
                                    scaleOnFocus = 1.07f,
                                    invertOnFocus = true,
                                ) { focused ->
                                    Text(
                                        text = if (allConfiguredSites.isEmpty()) "6 位码接力配源" else "切换片源",
                                        color = if (focused) TvCinema.OnFocusWhite else TvCinema.TextPrimary,
                                        fontSize = 14.5.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        modifier = Modifier.padding(horizontal = 22.dp, vertical = 11.dp),
                                    )
                                }
                            }
                        }

                        Box(
                            modifier = Modifier
                                .weight(1f)
                                .fillMaxHeight(),
                            contentAlignment = Alignment.CenterEnd,
                        ) {
                            val heroBackdropShape = RoundedCornerShape(18.dp)
                            Box(
                                modifier = Modifier
                                    .width(340.dp)
                                    .height(194.dp)
                                    .clip(heroBackdropShape)
                                    .background(TvPosterCanvasBg),
                            ) {
                                AsyncImage(
                                    model = ImageRequest.Builder(context)
                                        .data(heroPosterUrl)
                                        .allowHardware(false)
                                        .listener(
                                            onSuccess = { _, result ->
                                                val bmp = result.drawable.toBitmap()
                                                val sampled = AmbientPalette.extractAmbientColorInt(bmp, heroItem.vodId)
                                                onAmbientSampled(Color(sampled))
                                            },
                                        )
                                        .build(),
                                    contentDescription = null,
                                    contentScale = ContentScale.Crop,
                                    modifier = Modifier.fillMaxSize(),
                                )
                                Box(
                                    modifier = Modifier
                                        .fillMaxSize()
                                        .background(
                                            Brush.horizontalGradient(
                                                0f to ambientColor.copy(alpha = 0.84f),
                                                0.42f to ambientColor.copy(alpha = 0.25f),
                                                1f to Color.Transparent,
                                            ),
                                        ),
                                )
                                Box(
                                    modifier = Modifier
                                        .matchParentSize()
                                        .border(0.9.dp, TvCinema.GlassBorderBrush, heroBackdropShape),
                                )
                            }

                            val heroThumbShape = RoundedCornerShape(16.dp)
                            Box(
                                modifier = Modifier
                                    .align(Alignment.CenterStart)
                                    .padding(start = 16.dp)
                                    .width(132.dp)
                                    .height(194.dp)
                                    .shadow(24.dp, heroThumbShape)
                                    .clip(heroThumbShape)
                                    .background(TvPosterCanvasBg),
                            ) {
                                AsyncImage(
                                    model = heroPosterUrl,
                                    contentDescription = heroItem.vodName,
                                    contentScale = ContentScale.Crop,
                                    modifier = Modifier.fillMaxSize(),
                                )
                                Box(
                                    modifier = Modifier
                                        .matchParentSize()
                                        .border(0.9.dp, TvCinema.GlassBorderBrush, heroThumbShape),
                                )
                            }
                        }
                    }
                } else if (loading) {
                    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator(color = TvCinema.FocusWhite, strokeWidth = 3.dp)
                    }
                }
            }
        }

        // BAND 1.5: MULTI-DEVICE RELAY WATCHING SHELF
        if (activeCat == null && history.isNotEmpty()) {
            item(key = "tv_relay_watching_shelf") {
                val localSiteSet = remember(allConfiguredSites) { allConfiguredSites.map { it.key }.toSet() }
                Column(modifier = Modifier.fillMaxWidth()) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 44.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text("接力观看", color = TvCinema.TextPrimary, fontSize = 18.sp, fontWeight = FontWeight.Bold)
                        Text("自动匹配高分活源无缝续播", color = TvCinema.TextMuted, fontSize = 12.5.sp)
                    }
                    Spacer(Modifier.height(4.dp))
                    LazyRow(
                        contentPadding = PaddingValues(horizontal = 44.dp, vertical = 12.dp),
                        horizontalArrangement = Arrangement.spacedBy(16.dp),
                    ) {
                        items(history.take(10), key = { "tv_hist_${it.id}" }) { h ->
                            val progress = if (h.durationMs > 0L) (h.positionMs.toFloat() / h.durationMs.toFloat()).coerceIn(0.05f, 1f) else 0.2f
                            val isCrossDevice = h.episodeUrl.isBlank() || (localSiteSet.isNotEmpty() && h.siteKey !in localSiteSet)
                            TvFocusCard(
                                onClick = { vm.openHistoryItem(h) },
                                cornerRadius = 14.dp,
                                scaleOnFocus = 1.05f,
                                idleBg = TvPosterCanvasBg,
                                focusedBg = TvPosterFocusBg,
                                modifier = Modifier.width(220.dp).height(124.dp),
                            ) {
                                AsyncImage(
                                    model = vm.repo.buildPosterProxyUrl(h.vodPic),
                                    contentDescription = h.vodName,
                                    contentScale = ContentScale.Crop,
                                    modifier = Modifier.fillMaxSize(),
                                )
                                Box(
                                    modifier = Modifier
                                        .fillMaxSize()
                                        .background(Brush.verticalGradient(listOf(Color(0x28000000), Color(0xEA050609)))),
                                )
                                if (isCrossDevice) {
                                    Box(
                                        modifier = Modifier
                                            .align(Alignment.TopEnd)
                                            .padding(8.dp)
                                            .tvFrostedGlass(RoundedCornerShape(6.dp), elevated = true)
                                            .padding(horizontal = 7.dp, vertical = 2.5.dp),
                                    ) {
                                        Text("多端接力", color = TvCinema.FocusWhite, fontSize = 10.5.sp, fontWeight = FontWeight.Bold)
                                    }
                                }
                                Column(
                                    modifier = Modifier
                                        .align(Alignment.BottomStart)
                                        .fillMaxWidth()
                                        .padding(12.dp),
                                ) {
                                    Text(h.vodName, color = TvCinema.TextPrimary, fontSize = 14.sp, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    val subText = buildString {
                                        append(h.episodeName.ifBlank { "续播" })
                                        if (h.positionMs > 0L) {
                                            append(" · %02d:%02d".format((h.positionMs / 60000L), (h.positionMs / 1000L) % 60L))
                                        }
                                    }
                                    Text(subText, color = TvCinema.IceCrystal, fontSize = 11.5.sp, maxLines = 1)
                                    Spacer(Modifier.height(6.dp))
                                    Box(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .height(3.dp)
                                            .clip(RoundedCornerShape(999.dp))
                                            .background(Color(0x38FFFFFF)),
                                    ) {
                                        Box(modifier = Modifier.fillMaxWidth(progress).fillMaxHeight().background(TvCinema.FocusWhite))
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        // BAND 1.8: MY FOLLOWED SERIES SHELF
        if (activeCat == null && follows.isNotEmpty()) {
            item(key = "tv_follows_shelf") {
                Column(modifier = Modifier.fillMaxWidth()) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 44.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text("我的追更", color = TvCinema.TextPrimary, fontSize = 18.sp, fontWeight = FontWeight.Bold)
                        Text("${follows.size} 部在追", color = TvCinema.TextMuted, fontSize = 12.5.sp)
                    }
                    Spacer(Modifier.height(4.dp))
                    LazyRow(
                        contentPadding = PaddingValues(horizontal = 44.dp, vertical = 14.dp),
                        horizontalArrangement = Arrangement.spacedBy(16.dp),
                    ) {
                        items(follows.take(12), key = { "tv_follow_${it.normKey}" }) { f ->
                            Column(modifier = Modifier.width(146.dp)) {
                                TvFocusCard(
                                    onClick = { vm.openFollowedSeries(f) },
                                    cornerRadius = 14.dp,
                                    scaleOnFocus = 1.05f,
                                    idleBg = TvPosterCanvasBg,
                                    focusedBg = TvPosterFocusBg,
                                    modifier = Modifier.fillMaxWidth().aspectRatio(2f / 3f),
                                ) {
                                    AsyncImage(
                                        model = vm.repo.buildPosterProxyUrl(f.poster),
                                        contentDescription = f.title,
                                        contentScale = ContentScale.Crop,
                                        modifier = Modifier.fillMaxSize(),
                                    )
                                    if (f.latestEpisodeCount > 0) {
                                        val badgeBg = if (f.hasUnreadUpdate) TvCinema.FocusWhite else Color(0xCC0A0D15)
                                        Box(
                                            modifier = Modifier
                                                .align(Alignment.TopEnd)
                                                .padding(7.dp)
                                                .clip(RoundedCornerShape(6.dp))
                                                .background(badgeBg)
                                                .padding(horizontal = 7.dp, vertical = 3.dp),
                                        ) {
                                            Text(
                                                text = "更新至第${f.latestEpisodeCount}集",
                                                color = if (f.hasUnreadUpdate) TvCinema.OnFocusWhite else TvCinema.IceCrystal,
                                                fontSize = 10.5.sp,
                                                fontWeight = FontWeight.Bold,
                                            )
                                        }
                                    }
                                }
                                Spacer(Modifier.height(10.dp))
                                Text(
                                    text = f.title,
                                    color = TvCinema.TextPrimary,
                                    fontSize = 13.sp,
                                    fontWeight = FontWeight.Medium,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                    }
                }
            }
        }

        // BAND 2: Spotlight Wide Cinema Row
        if (displayItems.isNotEmpty()) {
            item(key = "spotlight_row") {
                LazyRow(
                    contentPadding = PaddingValues(horizontal = 44.dp, vertical = 12.dp),
                    horizontalArrangement = Arrangement.spacedBy(16.dp),
                ) {
                    items(displayItems.take(10), key = { "wide_${it.siteKey}_${it.vodId}" }) { item ->
                        val score = extractTvScore(item.vodScore, item.vodRemarks)
                        TvFocusCard(
                            onClick = { vm.openVodItem(item) },
                            onFocused = { vm.setFocusedPreview(item) },
                            cornerRadius = 14.dp,
                            scaleOnFocus = 1.055f,
                            idleBg = TvPosterCanvasBg,
                            focusedBg = TvPosterFocusBg,
                            modifier = Modifier
                                .width(204.dp)
                                .height(118.dp),
                        ) { focused ->
                            AsyncImage(
                                model = vm.repo.buildPosterProxyUrl(item.vodPic),
                                contentDescription = item.vodName,
                                contentScale = ContentScale.Crop,
                                modifier = Modifier.fillMaxSize(),
                            )
                            Box(
                                modifier = Modifier
                                    .fillMaxSize()
                                    .background(
                                        Brush.verticalGradient(
                                            0.35f to Color.Transparent,
                                            1f to Color(0xE0050609),
                                        ),
                                    ),
                            )
                            if (score != null) {
                                Box(
                                    modifier = Modifier
                                        .align(Alignment.TopEnd)
                                        .padding(7.dp)
                                        .clip(RoundedCornerShape(6.dp))
                                        .background(Color(0xC8090B12))
                                        .padding(horizontal = 6.dp, vertical = 2.dp),
                                ) {
                                    Text("★ $score", color = TvCinema.IceCrystal, fontSize = 10.5.sp, fontWeight = FontWeight.Bold)
                                }
                            }
                            Text(
                                text = item.vodName,
                                color = TvCinema.TextPrimary,
                                fontSize = 13.5.sp,
                                fontWeight = if (focused) FontWeight.Bold else FontWeight.SemiBold,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier
                                    .align(Alignment.BottomStart)
                                    .padding(horizontal = 10.dp, vertical = 8.dp),
                            )
                        }
                    }
                }
            }
        }

        // BAND 3: Clean Frosted Category Filter Pills
        if (payload.categories.isNotEmpty()) {
            item(key = "categories_row") {
                LazyRow(
                    contentPadding = PaddingValues(horizontal = 44.dp, vertical = 8.dp),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    item {
                        TvCategoryPill("精选推荐", activeCat == null) { vm.selectCategory(null) }
                    }
                    items(payload.categories) { cat ->
                        TvCategoryPill(cat.typeName, activeCat == cat.typeId) { vm.selectCategory(cat.typeId) }
                    }
                }
            }
        }

        // BAND 4: 5-Column Frosted Poster Wall
        val wallItems = if (displayItems.size > 10 && activeCat == null) displayItems.drop(4) else displayItems
        val rows = wallItems.chunked(5)
        itemsIndexed(rows, key = { idx, _ -> "wall_row_$idx" }) { _, rowItems ->
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 44.dp, vertical = 8.dp),
                horizontalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                rowItems.forEach { vod ->
                    TvPosterTile(
                        item = vod,
                        posterUrl = vm.repo.buildPosterProxyUrl(vod.vodPic),
                        onFocus = { vm.setFocusedPreview(vod) },
                        onClick = { vm.openVodItem(vod) },
                        modifier = Modifier.weight(1f),
                    )
                }
                repeat(5 - rowItems.size) {
                    Spacer(Modifier.weight(1f))
                }
            }
        }
    }

    if (showSiteDialog) {
        AlertDialog(
            onDismissRequest = { showSiteDialog = false },
            containerColor = TvCinema.SurfaceCard,
            shape = RoundedCornerShape(22.dp),
            title = {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column {
                        Text("切换片源站点", color = TvCinema.TextPrimary, fontWeight = FontWeight.Bold)
                        if (filteredDeadCount > 0) {
                            Text("已自动隐藏 $filteredDeadCount 个离线站点", color = TvCinema.TextMuted, fontSize = 12.sp)
                        }
                    }
                    TvFocusCard(
                        onClick = { if (!siteProbing) vm.triggerSiteHealthPatrol(forceRefresh = true, manual = true) },
                        invertOnFocus = true,
                        cornerRadius = 999.dp,
                    ) { focused ->
                        Text(
                            text = if (siteProbing) "测速中..." else "重新测速",
                            color = if (focused) TvCinema.OnFocusWhite else TvCinema.IceCrystal,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.padding(horizontal = 16.dp, vertical = 7.dp),
                        )
                    }
                }
            },
            text = {
                LazyColumn(
                    modifier = Modifier.height(320.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    item {
                        TvFocusCard(
                            onClick = {
                                showSiteDialog = false
                                vm.selectSite("__douban__")
                            },
                            selected = activeSiteKey == "__douban__",
                            invertOnFocus = true,
                            cornerRadius = 12.dp,
                            modifier = Modifier.fillMaxWidth(),
                        ) { focused ->
                            Text(
                                "豆瓣热播（内置推荐）",
                                color = if (focused || activeSiteKey == "__douban__") TvCinema.OnFocusWhite else TvCinema.TextPrimary,
                                fontWeight = FontWeight.SemiBold,
                                modifier = Modifier.padding(14.dp),
                            )
                        }
                    }
                    items(visibleHealthySites, key = { it.site.key }) { entry ->
                        val site = entry.site
                        val active = activeSiteKey == site.key
                        TvFocusCard(
                            onClick = {
                                showSiteDialog = false
                                if (site.isAggregatePan) vm.openAggregatePan(site.key, site.name, "")
                                else vm.selectSite(site.key)
                            },
                            selected = active,
                            invertOnFocus = true,
                            cornerRadius = 12.dp,
                            modifier = Modifier.fillMaxWidth(),
                        ) { focused ->
                            val inverted = focused || active
                            Row(
                                modifier = Modifier.fillMaxWidth().padding(14.dp),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    site.name,
                                    color = if (inverted) TvCinema.OnFocusWhite else TvCinema.TextPrimary,
                                    fontWeight = FontWeight.Medium,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f),
                                )
                                if (entry.avgLatencyMs > 0L) {
                                    Text(
                                        "${entry.avgLatencyMs}ms",
                                        color = if (inverted) Color(0xAA08090E) else TvCinema.IceCrystal,
                                        fontSize = 12.sp,
                                    )
                                }
                            }
                        }
                    }
                }
            },
            confirmButton = {
                TextButton(onClick = { showSiteDialog = false }) {
                    Text("关闭", color = TvCinema.TextSecondary)
                }
            },
        )
    }
}

@Composable
private fun TvCategoryPill(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
) {
    TvFocusCard(
        onClick = onClick,
        cornerRadius = 999.dp,
        scaleOnFocus = 1.06f,
        selected = selected,
        invertOnFocus = true,
        idleBg = TvCinema.GlassSubtle,
    ) { focused ->
        val active = focused || selected
        Text(
            text = label,
            color = if (active) TvCinema.OnFocusWhite else TvCinema.TextSecondary,
            fontSize = 13.5.sp,
            fontWeight = if (active) FontWeight.Bold else FontWeight.Medium,
            modifier = Modifier.padding(horizontal = 18.dp, vertical = 8.dp),
        )
    }
}

@Composable
private fun TvPosterTile(
    item: VodItem,
    posterUrl: String,
    onFocus: () -> Unit,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val score = remember(item) { extractTvScore(item.vodScore, item.vodRemarks) }
    Column(modifier = modifier) {
        TvFocusCard(
            onClick = onClick,
            onFocused = onFocus,
            cornerRadius = 14.dp,
            scaleOnFocus = 1.05f,
            idleBg = TvPosterCanvasBg,
            focusedBg = TvPosterFocusBg,
            modifier = Modifier
                .fillMaxWidth()
                .aspectRatio(2f / 3f),
        ) {
            AsyncImage(
                model = posterUrl,
                contentDescription = item.vodName,
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize(),
            )
            if (score != null) {
                Row(
                    modifier = Modifier
                        .align(Alignment.TopEnd)
                        .padding(7.dp)
                        .clip(RoundedCornerShape(6.dp))
                        .background(Color(0xC8090B12))
                        .padding(horizontal = 6.dp, vertical = 2.5.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(Icons.Rounded.Star, null, tint = TvCinema.FocusWhite, modifier = Modifier.size(10.5.dp))
                    Spacer(Modifier.width(2.dp))
                    Text(score, color = TvCinema.IceCrystal, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                }
            }
            item.vodRemarks?.takeIf { it.isNotBlank() }?.let { rem ->
                Box(
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .fillMaxWidth()
                        .background(Brush.verticalGradient(listOf(Color.Transparent, Color(0xDC050609))))
                        .padding(horizontal = 8.dp, vertical = 6.dp),
                ) {
                    Text(rem, color = TvCinema.TextSecondary, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }
        Spacer(Modifier.height(10.dp))
        Text(
            text = item.vodName,
            color = TvCinema.TextPrimary,
            fontSize = 13.5.sp,
            fontWeight = FontWeight.Medium,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

// =========================================================================
// TV LIVE STAGE — Instant Full-Screen Living-Room TV + Frosted Channel Drawer
// =========================================================================

@androidx.annotation.OptIn(UnstableApi::class)
@Composable
private fun TvLiveStage(vm: TvViewModel, onExitLive: () -> Unit) {
    val sources by vm.liveSources.collectAsState()
    val groups by vm.liveGroups.collectAsState()
    val groupIdx by vm.liveGroupIdx.collectAsState()
    val channelIdx by vm.liveChannelIdx.collectAsState()
    val lineIdx by vm.liveLineIdx.collectAsState()
    val loading by vm.liveLoading.collectAsState()
    val error by vm.liveError.collectAsState()

    var drawerVisible by remember { mutableStateOf(false) }
    var infoVisible by remember { mutableStateOf(true) }
    val liveStageFocus = remember { FocusRequester() }

    val context = LocalContext.current
    val player = remember { AuvMediaPlayer(context, isTvLowMem = true) }
    val pState by player.state.collectAsState()

    val currentGroup = groups.getOrNull(groupIdx)
    val currentChannel = currentGroup?.channels?.getOrNull(channelIdx)
    var triedLinesForChannel by remember(currentChannel?.id) { mutableIntStateOf(0) }

    LaunchedEffect(drawerVisible, sources.size) {
        if (!drawerVisible && sources.isNotEmpty()) {
            runCatching { liveStageFocus.requestFocus() }
        }
    }

    LaunchedEffect(pState.errorMessage, currentChannel?.id, lineIdx) {
        val ch = currentChannel ?: return@LaunchedEffect
        if (pState.errorMessage != null && ch.lines.size > 1 && triedLinesForChannel + 1 < ch.lines.size) {
            triedLinesForChannel += 1
            vm.stepLiveLine(1)
        }
    }

    DisposableEffect(Unit) {
        onDispose { player.release() }
    }

    BackHandler {
        if (drawerVisible) drawerVisible = false else onExitLive()
    }

    LaunchedEffect(currentChannel, lineIdx) {
        val ch = currentChannel ?: return@LaunchedEffect
        val line = ch.lines.getOrNull(lineIdx) ?: ch.lines.firstOrNull() ?: return@LaunchedEffect
        infoVisible = true
        vm.repo.ensureProxyStarted()
        player.open(vm.repo.buildLiveProxyUrl(line.url, line.ua, line.referer), 0L)
    }

    LaunchedEffect(infoVisible, currentChannel) {
        if (infoVisible) {
            delay(4000)
            infoVisible = false
        }
    }

    if (sources.isEmpty() && !loading) {
        Box(modifier = Modifier.fillMaxSize().background(TvCinema.BgCanvas), contentAlignment = Alignment.Center) {
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Icon(Icons.Rounded.LiveTv, null, tint = TvCinema.TextSecondary, modifier = Modifier.size(56.dp))
                Spacer(Modifier.height(14.dp))
                Text("暂未配置电视直播源", color = TvCinema.TextPrimary, fontSize = 24.sp, fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(8.dp))
                Text("前往「设置」输入 6 位接力码或手机扫码推送，即刻同步直播频道", color = TvCinema.TextMuted, fontSize = 15.sp)
                Spacer(Modifier.height(22.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                    TvFocusCard(
                        onClick = { vm.selectTab(TvTab.SETTINGS) },
                        invertOnFocus = true,
                        cornerRadius = 999.dp,
                    ) { focused ->
                        Text(
                            "前往同步配置",
                            color = if (focused) TvCinema.OnFocusWhite else TvCinema.TextPrimary,
                            fontWeight = FontWeight.Bold,
                            modifier = Modifier.padding(horizontal = 24.dp, vertical = 12.dp),
                        )
                    }
                    TvFocusCard(onClick = onExitLive, invertOnFocus = true, cornerRadius = 999.dp) { focused ->
                        Text(
                            "返回首页",
                            color = if (focused) TvCinema.OnFocusWhite else TvCinema.TextPrimary,
                            modifier = Modifier.padding(horizontal = 24.dp, vertical = 12.dp),
                        )
                    }
                }
            }
        }
        return
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(Color.Black)
            .focusRequester(liveStageFocus)
            .focusable()
            .onPreviewKeyEvent { evt ->
                if (evt.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
                if (!drawerVisible) {
                    when (evt.key) {
                        Key.DirectionUp, Key.ChannelUp -> { vm.stepLiveChannel(-1); true }
                        Key.DirectionDown, Key.ChannelDown -> { vm.stepLiveChannel(1); true }
                        Key.DirectionCenter, Key.Enter, Key.DirectionLeft -> { drawerVisible = true; true }
                        Key.DirectionRight -> { vm.stepLiveLine(1); infoVisible = true; true }
                        else -> false
                    }
                } else {
                    false
                }
            },
    ) {
        AndroidView(
            factory = { ctx ->
                PlayerView(ctx).apply {
                    useController = false
                    keepScreenOn = true
                    this.player = player.exoPlayer
                }
            },
            modifier = Modifier.fillMaxSize(),
        )

        if (loading || pState.isBuffering) {
            CircularProgressIndicator(
                color = TvCinema.FocusWhite,
                strokeWidth = 3.dp,
                modifier = Modifier.align(Alignment.Center),
            )
        }

        if (infoVisible && currentChannel != null && !drawerVisible) {
            Row(
                modifier = Modifier
                    .align(Alignment.BottomStart)
                    .padding(36.dp)
                    .tvFrostedModal(RoundedCornerShape(16.dp))
                    .padding(horizontal = 22.dp, vertical = 14.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(5.dp))
                        .background(TvCinema.LiveRed)
                        .padding(horizontal = 8.dp, vertical = 3.dp),
                ) {
                    Text("直播中", color = Color.White, fontWeight = FontWeight.Bold, fontSize = 11.sp)
                }
                Spacer(Modifier.width(12.dp))
                Column {
                    Text(
                        "${"%03d".format(channelIdx + 1)}  ${currentChannel.name}",
                        color = TvCinema.TextPrimary,
                        fontSize = 20.sp,
                        fontWeight = FontWeight.Bold,
                    )
                    Text(
                        "线路 ${lineIdx + 1}/${currentChannel.lines.size.coerceAtLeast(1)}  ·  上下换台  ·  左键/确认 频道表  ·  右键 切线路",
                        color = TvCinema.TextMuted,
                        fontSize = 12.5.sp,
                    )
                }
            }
        }

        if (drawerVisible && groups.isNotEmpty()) {
            Row(
                modifier = Modifier
                    .align(Alignment.CenterStart)
                    .fillMaxHeight()
                    .width(500.dp)
                    .background(
                        Brush.horizontalGradient(listOf(Color(0xEE080A12), Color(0xD4080A12), Color.Transparent)),
                    )
                    .padding(horizontal = 24.dp, vertical = 28.dp),
                horizontalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                LazyColumn(modifier = Modifier.width(164.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    itemsIndexed(groups) { gIdx, grp ->
                        TvFocusCard(
                            onClick = { vm.selectLiveChannel(gIdx, 0) },
                            selected = gIdx == groupIdx,
                            invertOnFocus = true,
                            cornerRadius = 10.dp,
                            idleBg = Color.Transparent,
                            modifier = Modifier.fillMaxWidth(),
                        ) { focused ->
                            Text(
                                grp.name,
                                color = if (focused || gIdx == groupIdx) TvCinema.OnFocusWhite else TvCinema.TextSecondary,
                                fontSize = 15.sp,
                                fontWeight = if (gIdx == groupIdx) FontWeight.Bold else FontWeight.Medium,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                                modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                            )
                        }
                    }
                }

                LazyColumn(modifier = Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    val chs = currentGroup?.channels.orEmpty()
                    itemsIndexed(chs) { cIdx, ch ->
                        TvFocusCard(
                            onClick = {
                                vm.selectLiveChannel(groupIdx, cIdx)
                                drawerVisible = false
                            },
                            selected = cIdx == channelIdx,
                            invertOnFocus = true,
                            cornerRadius = 10.dp,
                            idleBg = Color.Transparent,
                            modifier = Modifier.fillMaxWidth(),
                        ) { focused ->
                            Row(
                                modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    "%03d".format(cIdx + 1),
                                    color = if (focused || cIdx == channelIdx) Color(0x9908090E) else TvCinema.TextMuted,
                                    fontFamily = FontFamily.Monospace,
                                    fontSize = 13.5.sp,
                                )
                                Spacer(Modifier.width(10.dp))
                                Text(
                                    ch.name,
                                    color = if (focused || cIdx == channelIdx) TvCinema.OnFocusWhite else TvCinema.TextPrimary,
                                    fontSize = 15.sp,
                                    fontWeight = if (cIdx == channelIdx) FontWeight.Bold else FontWeight.Normal,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                    }
                }
            }
        }

        if (error != null && currentChannel == null) {
            Text(error!!, color = TvCinema.Danger, fontSize = 16.sp, modifier = Modifier.align(Alignment.Center))
        }
    }
}

// =========================================================================
// TV DETAIL, SEARCH, AGGREGATE PAN, HISTORY, CLOUD, SETTINGS
// =========================================================================

@Composable
private fun TvDetailStage(vm: TvViewModel, titleHint: String, onBack: () -> Unit) {
    val loading by vm.detailLoading.collectAsState()
    val detail by vm.currentDetail.collectAsState()
    val error by vm.detailError.collectAsState()
    val lineProbes by vm.lineProbes.collectAsState()
    val lineProbing by vm.lineProbing.collectAsState()
    val follows by vm.follows.collectAsState()

    var lineIdx by remember(detail?.vodId) { mutableIntStateOf(0) }
    var userManuallyPickedLine by remember(detail?.vodId) { mutableStateOf(false) }

    BackHandler { onBack() }

    // Auto-select fastest alive probed line unless user manually navigated & selected another line
    LaunchedEffect(lineProbes, detail?.playLines?.size, userManuallyPickedLine) {
        val det = detail ?: return@LaunchedEffect
        if (userManuallyPickedLine || lineProbes.isEmpty()) return@LaunchedEffect
        val bestAlive = lineProbes.entries
            .filter { it.key in det.playLines.indices && it.value.alive && it.value.speedKbps > 0L }
            .maxByOrNull { it.value.speedKbps }
        if (bestAlive != null && bestAlive.key != lineIdx) {
            lineIdx = bestAlive.key
        } else if (lineProbes[lineIdx]?.alive == false) {
            val firstNotDead = det.playLines.indices.firstOrNull { lineProbes[it]?.alive != false }
            if (firstNotDead != null) lineIdx = firstNotDead
        }
    }

    Box(modifier = Modifier.fillMaxSize().background(TvCinema.BgCanvas)) {
        if (loading) {
            CircularProgressIndicator(color = TvCinema.FocusWhite, modifier = Modifier.align(Alignment.Center))
        } else if (error != null || detail == null) {
            Column(modifier = Modifier.align(Alignment.Center), horizontalAlignment = Alignment.CenterHorizontally) {
                Text(error ?: "详情加载失败", color = TvCinema.Danger, fontSize = 18.sp)
                Spacer(Modifier.height(16.dp))
                TvFocusCard(onClick = onBack, invertOnFocus = true, cornerRadius = 999.dp) { focused ->
                    Text(
                        "返回",
                        color = if (focused) TvCinema.OnFocusWhite else TvCinema.TextPrimary,
                        modifier = Modifier.padding(horizontal = 24.dp, vertical = 10.dp),
                    )
                }
            }
        } else {
            val det: VodDetail = detail!!
            val posterUrl = vm.repo.buildPosterProxyUrl(det.vodPic)
            val ambient = Color(AmbientPalette.fallbackColorInt("${det.vodId}:${det.vodName}"))
            val safeLineIdx = lineIdx.coerceIn(0, (det.playLines.size - 1).coerceAtLeast(0))
            val normTitle = remember(det.vodName) { vm.repo.normalizeTitle(det.vodName) }
            val isFollowed = remember(follows, normTitle) {
                follows.any { !it.deleted && it.normKey == normTitle }
            }

            // Blurred poster backdrop + frosted atmosphere
            AsyncImage(
                model = posterUrl,
                contentDescription = null,
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize().blur(38.dp).alpha(0.45f),
            )
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(
                        Brush.verticalGradient(
                            0f to ambient.copy(alpha = 0.66f),
                            0.45f to Color(0xDC07080C),
                            1f to TvCinema.BgCanvas,
                        ),
                    ),
            )

            Column(modifier = Modifier.fillMaxSize().padding(horizontal = 48.dp, vertical = 34.dp)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(28.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    val detailPosterShape = RoundedCornerShape(16.dp)
                    Box(
                        modifier = Modifier
                            .width(180.dp)
                            .height(262.dp)
                            .shadow(24.dp, detailPosterShape)
                            .clip(detailPosterShape)
                            .background(TvPosterCanvasBg),
                    ) {
                        AsyncImage(
                            model = posterUrl,
                            contentDescription = det.vodName,
                            contentScale = ContentScale.Crop,
                            modifier = Modifier.fillMaxSize(),
                        )
                        Box(
                            modifier = Modifier
                                .matchParentSize()
                                .border(0.9.dp, TvCinema.GlassBorderBrush, detailPosterShape),
                        )
                    }
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            det.vodName.ifBlank { titleHint },
                            color = TvCinema.TextPrimary,
                            fontSize = 34.sp,
                            fontWeight = FontWeight.ExtraBold,
                            maxLines = 2,
                        )
                        Spacer(Modifier.height(8.dp))
                        Text(
                            listOfNotNull(
                                det.vodScore?.takeIf { it.isNotBlank() && it != "0" }?.let { "★ $it" },
                                det.vodYear?.takeIf { it.isNotBlank() },
                                det.vodArea?.takeIf { it.isNotBlank() },
                                det.siteName.takeIf { it.isNotBlank() },
                            ).joinToString("  ·  "),
                            color = TvCinema.IceCrystal,
                            fontSize = 15.sp,
                            fontWeight = FontWeight.Medium,
                        )
                        det.vodContent?.takeIf { it.isNotBlank() }?.let { desc ->
                            Spacer(Modifier.height(10.dp))
                            Text(
                                desc.replace(Regex("<[^>]+>"), "").trim(),
                                color = TvCinema.TextSecondary,
                                fontSize = 14.sp,
                                lineHeight = 20.sp,
                                maxLines = 3,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        Spacer(Modifier.height(18.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                            val firstEps = det.playLines.getOrNull(safeLineIdx)?.episodes.orEmpty()
                            if (firstEps.isNotEmpty()) {
                                TvFocusCard(
                                    onClick = { vm.openPlayer(det, safeLineIdx, 0) },
                                    invertOnFocus = true,
                                    idleBg = TvCinema.FocusWhite,
                                    focusedBg = TvCinema.FocusWhite,
                                    cornerRadius = 999.dp,
                                ) {
                                    Row(
                                        modifier = Modifier.padding(horizontal = 24.dp, vertical = 12.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        Icon(Icons.Rounded.PlayArrow, null, tint = TvCinema.OnFocusWhite, modifier = Modifier.size(18.dp))
                                        Spacer(Modifier.width(6.dp))
                                        Text("立即播放 · ${firstEps.first().name}", color = TvCinema.OnFocusWhite, fontWeight = FontWeight.Bold, fontSize = 15.sp)
                                    }
                                }
                            }
                            // Follow / Followed Button (Pure white highlight & dark ink inversion on focus)
                            TvFocusCard(
                                onClick = { vm.toggleFollow(det) },
                                invertOnFocus = true,
                                selected = isFollowed,
                                idleBg = TvCinema.GlassIdle,
                                cornerRadius = 999.dp,
                            ) { focused ->
                                val active = focused || isFollowed
                                Row(
                                    modifier = Modifier.padding(horizontal = 20.dp, vertical = 12.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Icon(
                                        imageVector = if (isFollowed) Icons.Rounded.NotificationsActive else Icons.Rounded.NotificationsNone,
                                        contentDescription = null,
                                        tint = if (active) TvCinema.OnFocusWhite else TvCinema.IceCrystal,
                                        modifier = Modifier.size(17.dp),
                                    )
                                    Spacer(Modifier.width(6.dp))
                                    Text(
                                        text = if (isFollowed) "已追更" else "追更",
                                        color = if (active) TvCinema.OnFocusWhite else TvCinema.TextPrimary,
                                        fontWeight = FontWeight.Bold,
                                        fontSize = 15.sp,
                                    )
                                }
                            }
                            TvFocusCard(onClick = onBack, invertOnFocus = true, idleBg = TvCinema.GlassIdle, cornerRadius = 999.dp) { focused ->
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

                Spacer(Modifier.height(18.dp))

                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text("播放线路", color = TvCinema.TextSecondary, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                    if (lineProbing) {
                        Text("正在对候选线路测速优选...", color = TvCinema.IceCrystal, fontSize = 12.5.sp)
                    } else if (lineProbes.isNotEmpty()) {
                        Text("已自动优选实测最快线路", color = TvCinema.TextMuted, fontSize = 12.5.sp)
                    }
                }
                Spacer(Modifier.height(8.dp))

                LazyRow(
                    contentPadding = PaddingValues(horizontal = 6.dp, vertical = 8.dp),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    itemsIndexed(det.playLines) { idx, line ->
                        val probe = lineProbes[idx]
                        val isDead = probe != null && !probe.alive
                        val label = when {
                            probe == null && lineProbing -> "${line.name} · 测速中"
                            probe == null -> line.name
                            probe.alive && probe.speedKbps > 0L -> "${line.name} · ⚡ ${probe.speedLabel}"
                            else -> "${line.name} · 不可用"
                        }
                        Box(modifier = Modifier.alpha(if (isDead) 0.45f else 1f)) {
                            TvCategoryPill(label, idx == safeLineIdx) {
                                if (!isDead) {
                                    userManuallyPickedLine = true
                                    lineIdx = idx
                                } else {
                                    vm.showBanner("该线路暂不可用，请选择其他线路")
                                }
                            }
                        }
                    }
                }

                Spacer(Modifier.height(14.dp))

                val eps = det.playLines.getOrNull(safeLineIdx)?.episodes.orEmpty()
                val epRows = eps.chunked(6)
                LazyColumn(
                    contentPadding = PaddingValues(horizontal = 6.dp, vertical = 8.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                    modifier = Modifier.weight(1f),
                ) {
                    itemsIndexed(epRows) { rowIdx, chunk ->
                        Row(horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxWidth()) {
                            chunk.forEachIndexed { colIdx, ep ->
                                val epIdx = rowIdx * 6 + colIdx
                                TvFocusCard(
                                    onClick = { vm.openPlayer(det, safeLineIdx, epIdx) },
                                    invertOnFocus = true,
                                    cornerRadius = 11.dp,
                                    modifier = Modifier.weight(1f),
                                ) { focused ->
                                    Column(
                                        modifier = Modifier.fillMaxWidth().padding(vertical = 12.dp, horizontal = 10.dp),
                                        horizontalAlignment = Alignment.CenterHorizontally,
                                    ) {
                                        Text(
                                            ep.name,
                                            color = if (focused) TvCinema.OnFocusWhite else TvCinema.TextPrimary,
                                            fontSize = 14.sp,
                                            fontWeight = FontWeight.Medium,
                                            maxLines = 1,
                                        )
                                        ep.subLabel?.takeIf { it.isNotBlank() }?.let {
                                            Text(it, color = if (focused) TvCinema.OnFocusWhite else TvCinema.SilverMist, fontSize = 11.sp, maxLines = 1)
                                        }
                                    }
                                }
                            }
                            repeat(6 - chunk.size) { Spacer(Modifier.weight(1f)) }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun TvSearchStage(vm: TvViewModel) {
    val query by vm.searchQuery.collectAsState()
    val results by vm.searchResults.collectAsState()
    val loading by vm.searchLoading.collectAsState()
    var input by remember(query) { mutableStateOf(query) }
    val hotTerms = listOf("庆余年", "洛基", "流浪地球", "鬼灭之刃", "漫威", "沙丘")

    Column(modifier = Modifier.fillMaxSize()) {
        Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 44.dp)) {
            Text("全网聚合搜索", color = TvCinema.TextPrimary, fontSize = 26.sp, fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(14.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(
                    value = input,
                    onValueChange = { input = it },
                    placeholder = { Text("输入片名关键词或使用遥控器语音", color = TvCinema.TextMuted) },
                    singleLine = true,
                    colors = OutlinedTextFieldDefaults.colors(
                        focusedBorderColor = TvCinema.FocusWhite,
                        unfocusedBorderColor = TvCinema.GlassBorder,
                        focusedTextColor = TvCinema.TextPrimary,
                        unfocusedTextColor = TvCinema.TextPrimary,
                    ),
                    shape = RoundedCornerShape(999.dp),
                    modifier = Modifier.weight(1f),
                )
                TvFocusCard(
                    onClick = { vm.searchVod(input) },
                    invertOnFocus = true,
                    idleBg = TvCinema.FocusWhite,
                    focusedBg = TvCinema.FocusWhite,
                    cornerRadius = 999.dp,
                ) {
                    Text("搜索", color = TvCinema.OnFocusWhite, fontWeight = FontWeight.Bold, fontSize = 15.sp, modifier = Modifier.padding(horizontal = 28.dp, vertical = 14.dp))
                }
            }
        }
        Spacer(Modifier.height(8.dp))
        LazyRow(
            contentPadding = PaddingValues(horizontal = 44.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            items(hotTerms) { term ->
                TvCategoryPill(term, false) {
                    input = term
                    vm.searchVod(term)
                }
            }
        }
        Spacer(Modifier.height(12.dp))

        if (loading) {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                CircularProgressIndicator(color = TvCinema.FocusWhite)
            }
        } else {
            val rows = results.chunked(5)
            LazyColumn(
                contentPadding = PaddingValues(horizontal = 44.dp, vertical = 12.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp),
                modifier = Modifier.weight(1f).fillMaxWidth(),
            ) {
                itemsIndexed(rows) { _, chunk ->
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(16.dp),
                        modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp),
                    ) {
                        chunk.forEach { item ->
                            TvPosterTile(
                                item = item,
                                posterUrl = vm.repo.buildPosterProxyUrl(item.vodPic),
                                onFocus = {},
                                onClick = { vm.openVodItem(item) },
                                modifier = Modifier.weight(1f),
                            )
                        }
                        repeat(5 - chunk.size) { Spacer(Modifier.weight(1f)) }
                    }
                }
            }
        }
    }
}

@Composable
private fun TvAggregatePanStage(
    vm: TvViewModel,
    siteKey: String,
    siteName: String,
    keyword: String,
    onBack: () -> Unit,
) {
    val groups by vm.aggGroups.collectAsState()
    val loading by vm.aggLoading.collectAsState()
    var driveIdx by remember { mutableIntStateOf(-1) }
    var kw by remember { mutableStateOf(keyword) }

    BackHandler {
        if (driveIdx >= 0) driveIdx = -1 else onBack()
    }

    Column(modifier = Modifier.fillMaxSize().background(TvCinema.BgCanvas).padding(horizontal = 48.dp, vertical = 34.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(16.dp)) {
            TvFocusCard(
                onClick = { if (driveIdx >= 0) driveIdx = -1 else onBack() },
                invertOnFocus = true,
                cornerRadius = 999.dp,
            ) { focused ->
                Text("← 返回", color = if (focused) TvCinema.OnFocusWhite else TvCinema.TextPrimary, modifier = Modifier.padding(horizontal = 18.dp, vertical = 9.dp))
            }
            Text(
                if (driveIdx < 0) "$siteName · 第 1 层（网盘分类）" else "${groups.getOrNull(driveIdx)?.brandName.orEmpty()} · 第 2 层（资源列表）",
                color = TvCinema.TextPrimary,
                fontSize = 24.sp,
                fontWeight = FontWeight.Bold,
            )
        }
        Spacer(Modifier.height(18.dp))

        if (driveIdx < 0) {
            Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
                OutlinedTextField(
                    value = kw,
                    onValueChange = { kw = it },
                    placeholder = { Text("输入片名检索夸克 / UC / 百度 / 阿里 / 123 网盘分享", color = TvCinema.TextMuted) },
                    singleLine = true,
                    shape = RoundedCornerShape(999.dp),
                    modifier = Modifier.weight(1f),
                )
                TvFocusCard(
                    onClick = { vm.openAggregatePan(siteKey, siteName, kw) },
                    invertOnFocus = true,
                    idleBg = TvCinema.FocusWhite,
                    focusedBg = TvCinema.FocusWhite,
                    cornerRadius = 999.dp,
                ) {
                    Text("检索", color = TvCinema.OnFocusWhite, fontWeight = FontWeight.Bold, modifier = Modifier.padding(horizontal = 24.dp, vertical = 14.dp))
                }
            }
            Spacer(Modifier.height(20.dp))
        }

        if (loading) {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                CircularProgressIndicator(color = TvCinema.FocusWhite)
            }
        } else if (driveIdx < 0) {
            LazyRow(
                contentPadding = PaddingValues(horizontal = 8.dp, vertical = 10.dp),
                horizontalArrangement = Arrangement.spacedBy(18.dp),
            ) {
                itemsIndexed(groups) { idx, grp ->
                    TvFocusCard(
                        onClick = { driveIdx = idx },
                        invertOnFocus = true,
                        cornerRadius = 18.dp,
                        modifier = Modifier.width(230.dp).height(142.dp),
                    ) { focused ->
                        Column(
                            modifier = Modifier.fillMaxSize().padding(20.dp),
                            verticalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Icon(Icons.Rounded.Cloud, null, tint = if (focused) TvCinema.OnFocusWhite else TvCinema.IceCrystal, modifier = Modifier.size(30.dp))
                            Column {
                                Text(grp.brandName, color = if (focused) TvCinema.OnFocusWhite else TvCinema.TextPrimary, fontSize = 18.sp, fontWeight = FontWeight.Bold)
                                Text("${grp.items.size} 条分享资源", color = if (focused) Color(0xAA08090E) else TvCinema.TextMuted, fontSize = 13.sp)
                            }
                        }
                    }
                }
            }
        } else {
            val drive = groups.getOrNull(driveIdx)
            LazyColumn(
                contentPadding = PaddingValues(horizontal = 8.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                items(drive?.items.orEmpty()) { res ->
                    TvFocusCard(
                        onClick = {
                            val prov = res.provider ?: drive?.provider ?: "quark"
                            vm.openAggregatePanShare(prov, res.url, res.title, siteKey, siteName)
                        },
                        invertOnFocus = true,
                        cornerRadius = 14.dp,
                        modifier = Modifier.fillMaxWidth(),
                    ) { focused ->
                        Column(modifier = Modifier.padding(16.dp)) {
                            Text(res.title, color = if (focused) TvCinema.OnFocusWhite else TvCinema.TextPrimary, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
                            Text(res.source ?: res.url, color = if (focused) Color(0xAA08090E) else TvCinema.TextMuted, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun TvHistoryStage(
    vm: TvViewModel,
    onOpenPairKeypad: () -> Unit,
) {
    val history by vm.history.collectAsState()
    val syncStatus by vm.syncStatus.collectAsState()
    var confirmClear by remember { mutableStateOf(false) }

    Column(modifier = Modifier.fillMaxSize().padding(horizontal = 44.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                Text("观看历史", color = TvCinema.TextPrimary, fontSize = 26.sp, fontWeight = FontWeight.Bold)
                Row(
                    modifier = Modifier
                        .tvFrostedGlass(RoundedCornerShape(999.dp), elevated = true)
                        .padding(horizontal = 11.dp, vertical = 5.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (syncStatus.configured) {
                        Box(modifier = Modifier.size(6.dp).clip(CircleShape).background(TvCinema.Success))
                        Spacer(Modifier.width(6.dp))
                        Text("多端接力 · 已连接", color = TvCinema.TextSecondary, fontSize = 12.sp)
                    } else {
                        Text("多端接力 · 未连接", color = TvCinema.TextMuted, fontSize = 12.sp)
                    }
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                TvFocusCard(
                    onClick = {
                        vm.cancelPairingOperations()
                        onOpenPairKeypad()
                    },
                    invertOnFocus = true,
                    idleBg = TvCinema.FocusWhite,
                    cornerRadius = 999.dp,
                ) {
                    Text(
                        "输入接力码",
                        color = TvCinema.OnFocusWhite,
                        fontWeight = FontWeight.Bold,
                        fontSize = 13.5.sp,
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                    )
                }
                TvFocusCard(
                    onClick = { vm.generatePairingCode() },
                    invertOnFocus = true,
                    cornerRadius = 999.dp,
                ) { focused ->
                    Text(
                        "生成接力码",
                        color = if (focused) TvCinema.OnFocusWhite else TvCinema.TextPrimary,
                        fontSize = 13.5.sp,
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                    )
                }
                if (history.isNotEmpty()) {
                    TvFocusCard(onClick = { confirmClear = true }, invertOnFocus = true, cornerRadius = 999.dp) { focused ->
                        Text("清空历史", color = if (focused) TvCinema.OnFocusWhite else TvCinema.Danger, fontSize = 13.5.sp, modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
                    }
                }
            }
        }
        Spacer(Modifier.height(18.dp))
        if (history.isEmpty()) {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Text("暂无观看记录，点击右上角「输入 6 位接力码」即可跨端无缝续播", color = TvCinema.TextMuted, fontSize = 16.sp)
            }
        } else {
            LazyColumn(
                contentPadding = PaddingValues(horizontal = 8.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                items(history, key = { it.id }) { item ->
                    TvFocusCard(
                        onClick = { vm.openHistoryItem(item) },
                        invertOnFocus = true,
                        cornerRadius = 14.dp,
                        modifier = Modifier.fillMaxWidth(),
                    ) { focused ->
                        Row(modifier = Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
                            AsyncImage(
                                model = vm.repo.buildPosterProxyUrl(item.vodPic),
                                contentDescription = item.vodName,
                                contentScale = ContentScale.Crop,
                                modifier = Modifier.width(56.dp).height(78.dp).clip(RoundedCornerShape(8.dp)),
                            )
                            Spacer(Modifier.width(16.dp))
                            Column(modifier = Modifier.weight(1f)) {
                                Text(item.vodName, color = if (focused) TvCinema.OnFocusWhite else TvCinema.TextPrimary, fontSize = 17.sp, fontWeight = FontWeight.Bold)
                                val sub = listOfNotNull(
                                    item.siteName.takeIf { it.isNotBlank() },
                                    item.lineName.takeIf { it.isNotBlank() },
                                    item.episodeName.takeIf { it.isNotBlank() },
                                    item.positionMs.takeIf { it > 0L }?.let { "看到 ${it / 60000} 分 ${(it / 1000) % 60} 秒" },
                                ).joinToString(" · ")
                                Text(sub, color = if (focused) Color(0xCC08090E) else TvCinema.IceCrystal, fontSize = 13.5.sp)
                            }
                            Icon(Icons.Rounded.PlayArrow, null, tint = if (focused) TvCinema.OnFocusWhite else TvCinema.TextPrimary)
                        }
                    }
                }
            }
        }
    }

    if (confirmClear) {
        AlertDialog(
            onDismissRequest = { confirmClear = false },
            containerColor = TvCinema.SurfaceCard,
            title = { Text("清空观看历史？", color = TvCinema.TextPrimary, fontWeight = FontWeight.Bold) },
            text = { Text("清空后将同步清除多端历史续播进度。", color = TvCinema.TextSecondary) },
            confirmButton = {
                TextButton(onClick = { confirmClear = false; vm.clearWatchHistory() }) {
                    Text("确认清空", color = TvCinema.Danger)
                }
            },
            dismissButton = {
                TextButton(onClick = { confirmClear = false }) {
                    Text("取消", color = TvCinema.TextSecondary)
                }
            },
        )
    }
}

@Composable
private fun TvCloudStage(vm: TvViewModel) {
    val creds by vm.credentials.collectAsState()
    val files by vm.cloudFiles.collectAsState()
    val loading by vm.cloudLoading.collectAsState()
    var activeProvider by remember { mutableStateOf("quark") }

    val providers = listOf(
        Triple("quark", "夸克网盘", creds.quarkCookie.isNotBlank()),
        Triple("uc", "UC 网盘", creds.ucCookie.isNotBlank()),
        Triple("baidu", "百度网盘", creds.baiduCookie.isNotBlank()),
        Triple("ali", "阿里云盘", creds.aliRefreshToken.isNotBlank()),
        Triple("pan123", "123 云盘", creds.pan123Token.isNotBlank()),
    )

    Column(modifier = Modifier.fillMaxSize().padding(horizontal = 44.dp)) {
        Text("个人网盘 · 本机并发满速直连", color = TvCinema.TextPrimary, fontSize = 26.sp, fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(14.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
            providers.forEach { (key, label, authed) ->
                TvCategoryPill(if (authed) "$label ✓" else label, activeProvider == key) {
                    activeProvider = key
                    if (authed) vm.loadCloudDir(key, "0")
                }
            }
            Spacer(Modifier.width(8.dp))
            TvFocusCard(
                onClick = { vm.startCloudQr(activeProvider) },
                invertOnFocus = true,
                idleBg = TvCinema.FocusWhite,
                focusedBg = TvCinema.FocusWhite,
                cornerRadius = 999.dp,
            ) {
                Row(modifier = Modifier.padding(horizontal = 18.dp, vertical = 9.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Rounded.QrCode2, null, tint = TvCinema.OnFocusWhite, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.width(6.dp))
                    Text("扫码登录", color = TvCinema.OnFocusWhite, fontWeight = FontWeight.Bold, fontSize = 14.sp)
                }
            }
        }
        Spacer(Modifier.height(18.dp))
        if (loading) {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                CircularProgressIndicator(color = TvCinema.FocusWhite)
            }
        } else if (files.isEmpty()) {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Text("选择上方网盘后点击「扫码登录」，绑定后即可大屏直连播放原画", color = TvCinema.TextMuted, fontSize = 16.sp)
            }
        } else {
            LazyColumn(
                contentPadding = PaddingValues(horizontal = 8.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                items(files) { file ->
                    TvFocusCard(
                        onClick = {
                            if (file.isDir) {
                                vm.loadCloudDir(activeProvider, file.fid)
                            } else if (file.playUrl != null) {
                                val det = VodDetail(
                                    vodId = file.fid,
                                    vodName = file.fileName,
                                    siteKey = activeProvider,
                                    siteName = "个人网盘",
                                    playLines = listOf(
                                        com.auv.core.VodPlayLine(
                                            name = "个人网盘原画",
                                            siteKey = activeProvider,
                                            siteName = "个人网盘",
                                            episodes = listOf(com.auv.core.VodEpisode(name = file.fileName, url = file.playUrl!!)),
                                        ),
                                    ),
                                )
                                vm.openPlayer(det, 0, 0)
                            }
                        },
                        invertOnFocus = true,
                        cornerRadius = 12.dp,
                        modifier = Modifier.fillMaxWidth(),
                    ) { focused ->
                        Row(modifier = Modifier.padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                            Icon(if (file.isDir) Icons.Rounded.Folder else Icons.Rounded.Movie, null, tint = if (focused) TvCinema.OnFocusWhite else TvCinema.IceCrystal)
                            Spacer(Modifier.width(12.dp))
                            Text(file.fileName, color = if (focused) TvCinema.OnFocusWhite else TvCinema.TextPrimary, fontSize = 16.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun TvSettingsStage(
    vm: TvViewModel,
    onOpenPairKeypad: () -> Unit,
) {
    val lanInfo by vm.lanPushInfo.collectAsState()
    val lanStatus by vm.lanPushStatus.collectAsState()
    val cacheCount by vm.cacheCount.collectAsState()
    val sub by vm.subscription.collectAsState()
    val liveSources by vm.liveSources.collectAsState()
    val syncStatus by vm.syncStatus.collectAsState()
    val healthySites by vm.healthySites.collectAsState()
    val siteProbing by vm.siteProbing.collectAsState()
    val follows by vm.follows.collectAsState()

    var confirmClearCache by remember { mutableStateOf(false) }
    var showDisconnectMenu by remember { mutableStateOf(false) }

    DisposableEffect(Unit) {
        if (lanInfo == null) vm.startLanConfigPush()
        onDispose { vm.stopLanConfigPush() }
    }

    Row(
        modifier = Modifier.fillMaxSize().padding(horizontal = 44.dp, vertical = 8.dp),
        horizontalArrangement = Arrangement.spacedBy(24.dp),
    ) {
        // Left Column: Compact Single-Row Multi-Device Relay Bar + LAN QR Push
        Column(
            modifier = Modifier.weight(1.06f).fillMaxHeight(),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            // Card 1: Compact Single-Row Frosted Multi-Device Relay Card
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .tvFrostedGlass(RoundedCornerShape(18.dp), elevated = true)
                    .padding(horizontal = 18.dp, vertical = 13.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(
                    modifier = Modifier
                        .size(30.dp)
                        .clip(CircleShape)
                        .background(Color(0x1EFFFFFF))
                        .border(0.7.dp, TvCinema.GlassBorderBrush, CircleShape),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(Icons.Rounded.Devices, null, tint = TvCinema.IceCrystal, modifier = Modifier.size(16.dp))
                }
                Spacer(Modifier.width(12.dp))
                Column(modifier = Modifier.weight(1f)) {
                    Text(
                        text = "多端接力",
                        color = TvCinema.TextPrimary,
                        fontSize = 16.sp,
                        fontWeight = FontWeight.Bold,
                        maxLines = 1,
                    )
                    if (syncStatus.configured) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Box(modifier = Modifier.size(6.dp).clip(CircleShape).background(TvCinema.Success))
                            Spacer(Modifier.width(5.dp))
                            Text(
                                text = "已连接 · ${formatTvSyncTime(syncStatus.lastSyncedAtMs)}",
                                color = TvCinema.TextSecondary,
                                fontSize = 12.sp,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    } else {
                        Text(
                            text = "未连接其他设备",
                            color = TvCinema.TextMuted,
                            fontSize = 12.sp,
                            maxLines = 1,
                        )
                    }
                }
                Spacer(Modifier.width(10.dp))
                Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    TvFocusCard(
                        onClick = {
                            vm.cancelPairingOperations()
                            onOpenPairKeypad()
                        },
                        invertOnFocus = true,
                        idleBg = TvCinema.FocusWhite,
                        focusedBg = TvCinema.FocusWhite,
                        cornerRadius = 999.dp,
                    ) {
                        Text(
                            text = "输入接力码",
                            color = TvCinema.OnFocusWhite,
                            fontWeight = FontWeight.Bold,
                            fontSize = 13.sp,
                            maxLines = 1,
                            softWrap = false,
                            modifier = Modifier.padding(horizontal = 13.dp, vertical = 7.dp),
                        )
                    }
                    TvFocusCard(
                        onClick = { vm.generatePairingCode() },
                        invertOnFocus = true,
                        cornerRadius = 999.dp,
                    ) { focused ->
                        Text(
                            text = "生成接力码",
                            color = if (focused) TvCinema.OnFocusWhite else TvCinema.TextPrimary,
                            fontWeight = FontWeight.SemiBold,
                            fontSize = 13.sp,
                            maxLines = 1,
                            softWrap = false,
                            modifier = Modifier.padding(horizontal = 13.dp, vertical = 7.dp),
                        )
                    }
                    if (syncStatus.configured) {
                        TvFocusCard(
                            onClick = { showDisconnectMenu = true },
                            invertOnFocus = true,
                            cornerRadius = 999.dp,
                            modifier = Modifier.size(30.dp),
                        ) { focused ->
                            Icon(
                                imageVector = Icons.Rounded.MoreHoriz,
                                contentDescription = "同步选项",
                                tint = if (focused) TvCinema.OnFocusWhite else TvCinema.TextSecondary,
                                modifier = Modifier.align(Alignment.Center).size(16.dp),
                            )
                        }
                    }
                }
            }

            // Card 2: Compact LAN QR Push Card
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f)
                    .tvFrostedGlass(RoundedCornerShape(22.dp))
                    .padding(20.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(18.dp),
            ) {
                if (lanInfo != null) {
                    val qrBmp = remember(lanInfo!!.url) { QrCodeBitmap.generate(lanInfo!!.url, 420) }
                    if (qrBmp != null) {
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(14.dp))
                                .background(Color.White)
                                .padding(10.dp),
                        ) {
                            Image(
                                bitmap = qrBmp.asImageBitmap(),
                                contentDescription = "LAN QR",
                                modifier = Modifier.size(124.dp),
                            )
                        }
                    }
                } else {
                    CircularProgressIndicator(color = TvCinema.FocusWhite, modifier = Modifier.size(32.dp))
                }
                Column(modifier = Modifier.weight(1f)) {
                    Text("局域网扫码推送（附加网盘凭证）", color = TvCinema.TextPrimary, fontSize = 17.sp, fontWeight = FontWeight.Bold)
                    Spacer(Modifier.height(4.dp))
                    Text(
                        lanStatus.ifBlank { "同一局域网下手机扫码可推送订阅地址与个人网盘 Cookie" },
                        color = TvCinema.TextMuted,
                        fontSize = 12.5.sp,
                        maxLines = 2,
                    )
                    lanInfo?.let { info ->
                        Spacer(Modifier.height(8.dp))
                        Text(
                            text = info.url,
                            color = TvCinema.IceCrystal,
                            fontFamily = FontFamily.Monospace,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                }
            }
        }

        // Right Column: Source Status, Speed Patrol, Follow Patrol & System Controls
        LazyColumn(
            modifier = Modifier.weight(0.95f).fillMaxHeight(),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            item {
                TvInfoGlassCard(
                    label = "当前点播订阅源",
                    value = sub?.let { "${it.sourceUrl}（可用活源 ${healthySites.size}/${it.sites.size}）" }
                        ?: vm.repo.store.vodSubUrl.ifBlank { "未配置（输入 6 位接力码自动同步）" },
                )
            }
            item {
                TvInfoGlassCard(
                    label = "当前电视直播源",
                    value = if (liveSources.isNotEmpty()) {
                        "已就绪 ${liveSources.size} 条直播路线 · ${vm.repo.store.liveSubUrl.ifBlank { "跟随点播源" }}"
                    } else {
                        vm.repo.store.liveSubUrl.ifBlank { "跟随点播源或通过接力码同步" }
                    },
                )
            }
            item {
                TvFocusCard(
                    onClick = { if (!siteProbing) vm.triggerSiteHealthPatrol(forceRefresh = true, manual = true) },
                    invertOnFocus = true,
                    cornerRadius = 14.dp,
                    modifier = Modifier.fillMaxWidth(),
                ) { focused ->
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(Icons.Rounded.Speed, null, tint = if (focused) TvCinema.OnFocusWhite else TvCinema.IceCrystal)
                            Spacer(Modifier.width(12.dp))
                            Text(
                                if (siteProbing) "正在并发测速巡检全部站点..." else "重新测速刷新站点（隐藏离线站点）",
                                color = if (focused) TvCinema.OnFocusWhite else TvCinema.TextPrimary,
                                fontSize = 15.sp,
                                fontWeight = FontWeight.Medium,
                            )
                        }
                        if (sub != null) {
                            Text(
                                "${healthySites.size}/${sub!!.sites.size}",
                                color = if (focused) TvCinema.OnFocusWhite else TvCinema.IceCrystal,
                                fontSize = 13.sp,
                            )
                        }
                    }
                }
            }
            item {
                TvFocusCard(
                    onClick = {
                        vm.checkFollowedSeriesSilently()
                        vm.showBanner("正在后台检查 ${follows.size} 部追更剧集最新正片")
                    },
                    invertOnFocus = true,
                    cornerRadius = 14.dp,
                    modifier = Modifier.fillMaxWidth(),
                ) { focused ->
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(Icons.Rounded.NotificationsActive, null, tint = if (focused) TvCinema.OnFocusWhite else TvCinema.TextPrimary)
                        Spacer(Modifier.width(12.dp))
                        Text(
                            "检查追更剧集更新（当前 ${follows.size} 部在追）",
                            color = if (focused) TvCinema.OnFocusWhite else TvCinema.TextPrimary,
                            fontSize = 15.sp,
                            fontWeight = FontWeight.Medium,
                        )
                    }
                }
            }
            item {
                TvFocusCard(
                    onClick = { vm.checkAppUpdate(silent = false) },
                    invertOnFocus = true,
                    cornerRadius = 14.dp,
                    modifier = Modifier.fillMaxWidth(),
                ) { focused ->
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(Icons.Rounded.SystemUpdate, null, tint = if (focused) TvCinema.OnFocusWhite else TvCinema.TextPrimary)
                        Spacer(Modifier.width(12.dp))
                        Text(
                            "检查新版本更新（当前 v${BuildConfig.VERSION_NAME}）",
                            color = if (focused) TvCinema.OnFocusWhite else TvCinema.TextPrimary,
                            fontSize = 15.sp,
                            fontWeight = FontWeight.Medium,
                        )
                    }
                }
            }
            item {
                TvFocusCard(
                    onClick = { confirmClearCache = true },
                    invertOnFocus = true,
                    cornerRadius = 14.dp,
                    modifier = Modifier.fillMaxWidth(),
                ) { focused ->
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(Icons.Rounded.DeleteOutline, null, tint = if (focused) TvCinema.OnFocusWhite else TvCinema.Danger)
                        Spacer(Modifier.width(12.dp))
                        Text("清空本地页面缓存（已缓存 $cacheCount 项）", color = if (focused) TvCinema.OnFocusWhite else TvCinema.Danger, fontSize = 15.sp, fontWeight = FontWeight.Medium)
                    }
                }
            }
        }
    }

    if (showDisconnectMenu) {
        AlertDialog(
            onDismissRequest = { showDisconnectMenu = false },
            containerColor = TvCinema.SurfaceCard,
            shape = RoundedCornerShape(20.dp),
            title = { Text("多端接力", color = TvCinema.TextPrimary, fontWeight = FontWeight.Bold) },
            text = { Text("断开后本机保留已有片源与观看历史，不再与其他设备同步。", color = TvCinema.TextSecondary) },
            confirmButton = {
                TvFocusCard(
                    onClick = {
                        showDisconnectMenu = false
                        vm.disconnectSync()
                    },
                    invertOnFocus = true,
                    cornerRadius = 999.dp,
                ) { focused ->
                    Text(
                        "断开本机同步",
                        color = if (focused) TvCinema.OnFocusWhite else TvCinema.Danger,
                        fontWeight = FontWeight.Bold,
                        modifier = Modifier.padding(horizontal = 18.dp, vertical = 9.dp),
                    )
                }
            },
            dismissButton = {
                TextButton(onClick = { showDisconnectMenu = false }) {
                    Text("取消", color = TvCinema.TextSecondary)
                }
            },
        )
    }

    if (confirmClearCache) {
        AlertDialog(
            onDismissRequest = { confirmClearCache = false },
            containerColor = TvCinema.SurfaceCard,
            shape = RoundedCornerShape(20.dp),
            title = { Text("确认清空本地缓存？", color = TvCinema.TextPrimary, fontWeight = FontWeight.Bold) },
            text = { Text("将清除已缓存的首页片单、详情和直播列表，下次打开重新拉取。", color = TvCinema.TextSecondary) },
            confirmButton = {
                TextButton(onClick = { confirmClearCache = false; vm.clearPageCache() }) {
                    Text("确认清空", color = TvCinema.Danger, fontWeight = FontWeight.Bold)
                }
            },
            dismissButton = {
                TextButton(onClick = { confirmClearCache = false }) {
                    Text("取消", color = TvCinema.TextSecondary)
                }
            },
        )
    }
}

private fun formatTvSyncTime(tsMs: Long): String {
    if (tsMs <= 0L) return "刚刚同步"
    val diffSec = (System.currentTimeMillis() - tsMs) / 1000L
    return when {
        diffSec < 60L -> "刚刚同步"
        diffSec < 3600L -> "${diffSec / 60L} 分钟前同步"
        else -> SimpleDateFormat("MM-dd HH:mm 同步", Locale.getDefault()).format(Date(tsMs))
    }
}

@Composable
private fun TvInfoGlassCard(label: String, value: String) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .tvFrostedGlass(RoundedCornerShape(16.dp))
            .padding(horizontal = 20.dp, vertical = 14.dp),
    ) {
        Text(label, color = TvCinema.TextMuted, fontSize = 12.sp)
        Spacer(Modifier.height(4.dp))
        Text(value, color = TvCinema.TextPrimary, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}
