package com.auv.tv

import android.annotation.SuppressLint
import android.app.Activity
import android.graphics.Bitmap
import android.graphics.Color as AndroidColor
import android.os.Build
import android.os.SystemClock
import android.webkit.WebChromeClient
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.compose.ui.viewinterop.AndroidView
import com.auv.core.AuvOfficialLinks
import androidx.activity.compose.BackHandler
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusGroup
import androidx.compose.foundation.focusable
import androidx.compose.foundation.interaction.MutableInteractionSource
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
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.HelpOutline
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.rounded.OpenInNew
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.ChevronLeft
import androidx.compose.material.icons.rounded.ChevronRight
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Cloud
import androidx.compose.material.icons.rounded.Computer
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.DeleteSweep
import androidx.compose.material.icons.rounded.Devices
import androidx.compose.material.icons.rounded.DownloadForOffline
import androidx.compose.material.icons.rounded.ErrorOutline
import androidx.compose.material.icons.rounded.Folder
import androidx.compose.material.icons.rounded.GridView
import androidx.compose.material.icons.rounded.History
import androidx.compose.material.icons.rounded.Home
import androidx.compose.material.icons.rounded.Info
import androidx.compose.material.icons.rounded.Language
import androidx.compose.material.icons.rounded.LiveTv
import androidx.compose.material.icons.rounded.Movie
import androidx.compose.material.icons.rounded.NotificationsActive
import androidx.compose.material.icons.rounded.NotificationsNone
import androidx.compose.material.icons.rounded.PhoneAndroid
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.PrivacyTip
import androidx.compose.material.icons.rounded.Public
import androidx.compose.material.icons.rounded.QrCode2
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.RssFeed
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material.icons.rounded.Smartphone
import androidx.compose.material.icons.rounded.Speed
import androidx.compose.material.icons.rounded.Star
import androidx.compose.material.icons.rounded.SystemUpdate
import androidx.compose.material.icons.rounded.Tv
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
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
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusProperties
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.FilterQuality
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.zIndex
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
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
import com.auv.core.ApkDownloadProgress
import com.auv.core.ApkInstallLaunchResult
import com.auv.core.ApkUpdateDownloadController
import com.auv.core.ApkUpdateDownloadState
import com.auv.core.ApkUpdater
import com.auv.core.AuvAnalytics
import com.auv.core.AuvMediaPlayer
import com.auv.core.CoverflowMath
import com.auv.core.FollowedSeriesItem
import com.auv.core.LoggedInSyncDrive
import com.auv.core.NetdiskProviderResolver
import com.auv.core.NetdiskSyncStatus
import com.auv.core.PairingCodeSession
import com.auv.core.PosterFallbackKind
import com.auv.core.PosterFallbackResolver
import com.auv.core.QrCodeBitmap
import com.auv.core.SearchSiteCandidatePlanner
import com.auv.core.SiteWithHealth
import com.auv.core.SyncClockAnchor
import com.auv.core.SyncDriveProvider
import com.auv.core.SyncedDeviceInfo
import com.auv.core.VodDetail
import com.auv.core.AvailableApkUpdate
import com.auv.core.CloudQrSession
import com.auv.core.MultiRepoEntry
import com.auv.core.SearchSiteFilterOption
import com.auv.core.StreamProbeResult
import com.auv.core.VodItem
import com.auv.core.WatchHistoryItem
import com.auv.core.cleanSiteDisplayName
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

private val TvPosterCanvasBg = TvCinema.PosterBg
private val TvPosterFocusBg = TvCinema.PosterFocusBg

@Composable
fun TvRootScreen(vm: TvViewModel) {
    val activeTab by vm.activeTab.collectAsState()
    val overlay by vm.overlay.collectAsState()
    val banner by vm.bannerMessage.collectAsState()
    val qrSession by vm.qrSession.collectAsState()
    val qrProvider by vm.qrProvider.collectAsState()
    val qrPollState by vm.qrPollState.collectAsState()
    val qrStatus by vm.qrStatus.collectAsState()
    val multiRepos by vm.multiRepos.collectAsState()
    val availableUpdate by vm.availableUpdate.collectAsState()
    val focusedItem by vm.focusedPreviewItem.collectAsState()
    val payload by vm.homePayload.collectAsState()
    val pairingSession by vm.pairingSession.collectAsState()
    val showCodeModalOpen by vm.showCodeModalOpen.collectAsState()
    val inputCodeModalOpen by vm.inputCodeModalOpen.collectAsState()
    val createPairError by vm.createPairError.collectAsState()
    val claimPairError by vm.claimPairError.collectAsState()
    val pendingPairingOverwrite by vm.pendingPairingOverwrite.collectAsState()
    val pendingSourceChange by vm.pendingSourceChange.collectAsState()
    val syncBusy by vm.syncBusy.collectAsState()
    val syncStatus by vm.syncStatus.collectAsState()
    val loggedInDrives by vm.loggedInSyncDrives.collectAsState()
    val pan123Busy by vm.pan123LoginBusy.collectAsState()
    val pan123Error by vm.pan123LoginError.collectAsState()
    val relayTitle by vm.relayResolvingTitle.collectAsState()

    val context = LocalContext.current
    val activity = context as? Activity
    val scope = rememberCoroutineScope()
    var lastBackMs by remember { mutableLongStateOf(0L) }
    val updateDownloadUi by ApkUpdateDownloadController.state.collectAsState()
    val downloadState: ApkDownloadProgress? = (updateDownloadUi as? ApkUpdateDownloadState.Downloading)?.progress
    val lifecycleOwner = LocalLifecycleOwner.current
    var lifecycleResumeTick by remember { mutableIntStateOf(0) }
    DisposableEffect(lifecycleOwner) {
        val observer = LifecycleEventObserver { _, event ->
            if (event == Lifecycle.Event.ON_RESUME) {
                lifecycleResumeTick += 1
            }
        }
        lifecycleOwner.lifecycle.addObserver(observer)
        onDispose { lifecycleOwner.lifecycle.removeObserver(observer) }
    }
    var autoInstallAttemptKey by remember { mutableStateOf("") }
    var updateInstallHint by remember { mutableStateOf<String?>(null) }
    var updateNeedsUnknownSourcesPermission by remember { mutableStateOf(false) }

    LaunchedEffect(updateDownloadUi, lifecycleResumeTick) {
        when (val st = updateDownloadUi) {
            is ApkUpdateDownloadState.Downloading -> {
                updateInstallHint = null
                updateNeedsUnknownSourcesPermission = false
            }
            is ApkUpdateDownloadState.ReadyToInstall -> {
                val isForeground = lifecycleOwner.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)
                val canInstall = ApkUpdater.canRequestPackageInstalls(context)
                updateNeedsUnknownSourcesPermission = !canInstall
                if (!canInstall) {
                    updateInstallHint = "安装包已下载完成，请先开启「允许安装未知应用」权限，返回后将自动继续安装"
                } else if (isForeground) {
                    val attemptKey = "${st.sessionId}:$lifecycleResumeTick"
                    if (autoInstallAttemptKey != attemptKey) {
                        autoInstallAttemptKey = attemptKey
                        when (
                            ApkUpdater.launchApkInstallerDetailed(
                                context = context,
                                apkFile = java.io.File(st.apkPath),
                                fileProviderAuthority = st.fileProviderAuthority,
                            )
                        ) {
                            ApkInstallLaunchResult.LAUNCHED -> {
                                ApkUpdateDownloadController.clearReadyNotification(context)
                                updateInstallHint = "安装包已下载完成，已拉起系统安装界面；如未弹出可再次点击「立即安装」"
                            }
                            ApkInstallLaunchResult.NEEDS_UNKNOWN_SOURCES_PERMISSION -> {
                                updateNeedsUnknownSourcesPermission = true
                                updateInstallHint = "安装包已下载完成，请先开启「允许安装未知应用」权限，返回后将自动继续安装"
                            }
                            ApkInstallLaunchResult.FAILED -> {
                                updateInstallHint = "安装包已下载完成，当前电视系统未响应安装请求，请重试或检查系统安全设置"
                            }
                        }
                    }
                }
            }
            is ApkUpdateDownloadState.Failed -> {
                updateInstallHint = null
                updateNeedsUnknownSourcesPermission = false
            }
            ApkUpdateDownloadState.Idle -> {
                updateInstallHint = null
                updateNeedsUnknownSourcesPermission = false
            }
        }
    }
    var tvClaimErrorEpoch by remember { mutableIntStateOf(0) }
    var showDrivePickerDialog by remember { mutableStateOf(false) }
    var showPan123LoginDialog by remember { mutableStateOf(false) }
    var pan123AutoSelectSync by remember { mutableStateOf(false) }
    val showGeneratedPairModal = showCodeModalOpen || pairingSession != null

    val openDriveLogin: (SyncDriveProvider, Boolean) -> Unit = { prov, autoSelect ->
        if (prov.usesAccountPassword) {
            pan123AutoSelectSync = autoSelect
            vm.clearPan123LoginError()
            showPan123LoginDialog = true
        } else {
            vm.startCloudQr(prov.key, autoSelectAsSyncDrive = autoSelect)
        }
    }

    val heroCandidate = focusedItem ?: payload.recommend.firstOrNull()

    BackHandler(
        enabled = overlay == TvOverlay.None &&
            relayTitle == null &&
            !inputCodeModalOpen &&
            !showGeneratedPairModal &&
            !showDrivePickerDialog &&
            !showPan123LoginDialog &&
            pendingPairingOverwrite == null &&
            pendingSourceChange == null,
    ) {
        if (!vm.navigateBackTab()) {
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
            is TvOverlay.OfflineCache -> {
                TvOfflineCacheStage(vm = vm, onBack = { vm.dismissOverlay() })
            }
            is TvOverlay.WebView -> {
                TvWebViewStage(
                    title = ov.title,
                    embedUrl = ov.url,
                    externalUrl = ov.externalUrl,
                    onBack = { vm.dismissOverlay() },
                )
            }
            is TvOverlay.Player -> {
                TvPlayerScreen(
                    vm = vm,
                    detail = ov.detail,
                    initialLineIndex = ov.lineIndex,
                    initialEpisodeIndex = ov.episodeIndex,
                    startPositionMs = ov.startPositionMs,
                    pendingEpisodeName = ov.pendingEpisodeName,
                    hydrationSeq = ov.hydrationSeq,
                    pendingHistoryItem = ov.pendingHistoryItem,
                    offlineEntryId = ov.offlineEntryId,
                    onSearchOtherSites = { title -> vm.searchOtherSitesFromPlayer(title) },
                    onRequestDriveLogin = { rawKey ->
                        val syncProv = NetdiskProviderResolver.resolve(rawKey)
                        if (syncProv != null && syncProv.usesAccountPassword) {
                            openDriveLogin(syncProv, false)
                        } else {
                            vm.startCloudQr(syncProv?.key ?: rawKey)
                        }
                    },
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
                TvRootMainTabsScaffold(
                    vm = vm,
                    activeTab = activeTab,
                    heroCandidate = heroCandidate,
                    onOpenDrivePicker = { showDrivePickerDialog = true },
                    onRequestDriveLogin = { prov -> openDriveLogin(prov, false) },
                    onLoginDriveForSync = { prov -> openDriveLogin(prov, true) },
                )
            }
        }

        // Cross-source seamless resume resolving frosted overlay
        relayTitle?.let { title ->
            val cancelRelayFocus = remember { FocusRequester() }
            LaunchedEffect(title) {
                delay(80)
                runCatching { cancelRelayFocus.requestFocus() }
            }
            BackHandler { vm.cancelRelayResolve() }
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(TvCinema.ModalScrim),
                contentAlignment = Alignment.Center,
            ) {
                Column(
                    modifier = Modifier
                        .tvFrostedModal(RoundedCornerShape(24.dp))
                        .padding(horizontal = 36.dp, vertical = 28.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    CircularProgressIndicator(color = TvCinema.AccentCyan, strokeWidth = 3.dp, modifier = Modifier.size(38.dp))
                    Spacer(Modifier.height(16.dp))
                    Text("正在打开...", color = TvCinema.TextPrimary, fontSize = 18.sp, fontWeight = FontWeight.Bold)
                    Spacer(Modifier.height(6.dp))
                    Text("《$title》", color = TvCinema.AccentCyan, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Spacer(Modifier.height(16.dp))
                    TvFocusCard(
                        onClick = { vm.cancelRelayResolve() },
                        cornerRadius = 999.dp,
                        modifier = Modifier.focusRequester(cancelRelayFocus),
                    ) { focused ->
                        Text(
                            "取消",
                            color = if (focused) TvCinema.AccentCyan else TvCinema.TextSecondary,
                            fontSize = 13.5.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.padding(horizontal = 22.dp, vertical = 8.dp),
                        )
                    }
                }
            }
        }

        // Independent Compose Dialog 1: 本机匹配码 (Strict focus trap, 6 large frosted digit boxes)
        if (showGeneratedPairModal) {
            TvShowCodeDialog(
                session = pairingSession,
                busy = syncBusy,
                error = createPairError,
                onRetry = { vm.generatePairingCode() },
                onDismiss = { vm.closeShowCodeModal() },
            )
        }

        // Independent Compose Dialog 2: 请输入另一台设备的匹配码 (Strict focus trap, 6 boxes + 0-9 keypad)
        if (inputCodeModalOpen) {
            TvInputCodeDialog(
                busy = syncBusy,
                error = claimPairError,
                resetEpoch = tvClaimErrorEpoch,
                onClearError = { vm.clearClaimError() },
                onSubmit = { digits ->
                    vm.claimPairingCode(
                        code = digits,
                        onCompleted = { },
                        onFailed = { tvClaimErrorEpoch += 1 },
                    )
                },
                onDismiss = { vm.closeInputCodeModal() },
            )
        }

        // TV Sync Drive Picker Dialog
        if (showDrivePickerDialog) {
            TvSyncDrivePickerDialog(
                loggedInDrives = loggedInDrives,
                activeProviderKey = syncStatus.syncDriveProvider,
                onSelectLoggedDrive = { prov ->
                    showDrivePickerDialog = false
                    vm.selectSyncDrive(prov.key)
                },
                onLoginDrive = { prov ->
                    showDrivePickerDialog = false
                    openDriveLogin(prov, true)
                },
                onDismiss = { showDrivePickerDialog = false },
            )
        }

        // TV 123 Cloud Account Login Dialog
        if (showPan123LoginDialog) {
            TvPan123LoginDialog(
                busy = pan123Busy,
                error = pan123Error,
                onSubmit = { passport, password ->
                    vm.loginPan123(
                        passport = passport,
                        password = password,
                        autoSelectAsSyncDrive = pan123AutoSelectSync,
                        onSuccess = { showPan123LoginDialog = false },
                    )
                },
                onDismiss = {
                    vm.clearPan123LoginError()
                    showPan123LoginDialog = false
                },
            )
        }

        // Branch 3: Source conflict confirmation modal when claiming a 6-digit code
        if (pendingPairingOverwrite != null) {
            TvFrostedConfirmModal(
                title = "两端片源不一致，无法直接合并",
                body = "当前设备配置的片源与对方设备不同。继续关联将使用对方设备的片源，并覆盖本机当前的片源、观看历史与追更记录。",
                cancelLabel = "取消关联",
                confirmLabel = "覆盖本机并关联",
                onCancel = { vm.cancelPairingOverwrite() },
                onConfirm = { vm.confirmPairingOverwrite() },
            )
        }

        // Source-change auto-disconnect confirmation modal when linked with other devices
        if (pendingSourceChange != null) {
            TvFrostedConfirmModal(
                title = "更换片源将断开本机关联",
                body = "当前设备已与其他设备关联同步。更换片源后，本机将自动从当前设备组取消关联（其他已关联设备的数据不受影响）。",
                cancelLabel = "取消",
                confirmLabel = "断开关联并换源",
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
                    .border(1.dp, TvCinema.AccentCyanBorder, RoundedCornerShape(999.dp))
                    .padding(horizontal = 24.dp, vertical = 12.dp),
            ) {
                Text(msg, color = TvCinema.TextPrimary, fontSize = 15.sp, fontWeight = FontWeight.Medium)
            }
        }

        // Multi-repo dialog
        if (multiRepos.isNotEmpty()) {
            TvRootMultiRepoDialog(
                multiRepos = multiRepos,
                onSelect = { entry ->
                    vm.clearMultiRepos()
                    vm.applyVodSubscription(entry.url)
                },
                onDismiss = { vm.clearMultiRepos() },
            )
        }

        // Cloud QR Login Modal
        qrSession?.let { session ->
            TvRootCloudQrDialog(
                vm = vm,
                session = session,
                qrProvider = qrProvider,
                qrPollState = qrPollState,
                qrStatus = qrStatus,
            )
        }

        // In-app APK update modal (stays anchored throughout Downloading / ReadyToInstall / Failed)
        val activeModalUpdate: AvailableApkUpdate? = when (val st = updateDownloadUi) {
            is ApkUpdateDownloadState.Downloading -> st.update
            is ApkUpdateDownloadState.ReadyToInstall -> st.update
            is ApkUpdateDownloadState.Failed -> st.update
            ApkUpdateDownloadState.Idle -> null
        } ?: availableUpdate

        activeModalUpdate?.let { upd ->
            TvRootUpdateDialog(
                vm = vm,
                upd = upd,
                updateDownloadUi = updateDownloadUi,
                downloadState = downloadState,
                installHint = updateInstallHint,
                needsUnknownSourcesPermission = updateNeedsUnknownSourcesPermission,
                onUpdateInstallHint = { hint, needsPerm ->
                    updateInstallHint = hint
                    updateNeedsUnknownSourcesPermission = needsPerm
                },
            )
        }
    }
}

private fun computeLazyListScrollFraction(listState: LazyListState, rangePx: Float): Float {
    val idx = listState.firstVisibleItemIndex
    if (idx > 0) return 1f
    val off = listState.firstVisibleItemScrollOffset.toFloat()
    return (off / rangePx.coerceAtLeast(1f)).coerceIn(0f, 1f)
}

@Composable
private fun TvUnifiedCinemaBackdrop(
    previousBackdrop: TvPreblurredBackdrop?,
    currentBackdrop: TvPreblurredBackdrop?,
    crossfadeAnim: Animatable<Float, *>,
    showHeroBokeh: Boolean,
    modifier: Modifier = Modifier,
) {
    Canvas(modifier = modifier.fillMaxSize()) {
        val w = size.width
        val h = size.height
        if (w <= 0f || h <= 0f) return@Canvas

        drawRect(color = TvCinema.BgCanvas)
        drawRect(
            brush = Brush.radialGradient(
                colorStops = arrayOf(
                    0.00f to TvCinema.AmbientWarmOrange,
                    0.48f to Color(0x0AFF5F03),
                    1.00f to Color.Transparent,
                ),
                center = Offset(w * 0.08f, h * 0.05f),
                radius = w * 0.62f,
            ),
        )
        drawRect(
            brush = Brush.radialGradient(
                colorStops = arrayOf(
                    0.00f to TvCinema.AmbientAuroraCyan,
                    0.50f to Color(0x0905D5F0),
                    1.00f to Color.Transparent,
                ),
                center = Offset(w * 0.92f, h * 0.08f),
                radius = w * 0.60f,
            ),
        )

        val p = crossfadeAnim.value.coerceIn(0f, 1f)
        val prevColor = previousBackdrop?.ambientColor ?: Color(0xFF1B3B6F)
        val currColor = currentBackdrop?.ambientColor ?: prevColor
        val ambient = lerp(prevColor, currColor, p)

        val bokehHeight = (h * 0.80f).toInt().coerceAtLeast(1)
        val dstSize = IntSize(w.toInt().coerceAtLeast(1), bokehHeight)
        if (showHeroBokeh) {
            val prevBmp = previousBackdrop?.blurredBitmap
            val currBmp = currentBackdrop?.blurredBitmap
            if (prevBmp != null && p < 0.995f && prevBmp !== currBmp) {
                drawImage(
                    image = prevBmp,
                    dstOffset = IntOffset.Zero,
                    dstSize = dstSize,
                    alpha = 0.44f * (1f - p),
                    filterQuality = FilterQuality.Low,
                )
            }
            if (currBmp != null) {
                val currAlpha = if (prevBmp != null && prevBmp !== currBmp) 0.44f * p else 0.44f
                drawImage(
                    image = currBmp,
                    dstOffset = IntOffset.Zero,
                    dstSize = dstSize,
                    alpha = currAlpha,
                    filterQuality = FilterQuality.Low,
                )
            }
        }

        // Continuous full-bleed ambient bloom from Y = 0 (behind top bar) down through CoverFlow
        drawRect(
            brush = Brush.radialGradient(
                colorStops = arrayOf(
                    0.00f to ambient.copy(alpha = if (showHeroBokeh) 0.42f else 0.26f),
                    0.52f to ambient.copy(alpha = if (showHeroBokeh) 0.18f else 0.10f),
                    1.00f to Color.Transparent,
                ),
                center = Offset(w * 0.50f, h * 0.24f),
                radius = w * 0.64f,
            ),
        )

        // Seamless vertical fade from top edge into BgCanvas — zero rectangular cutoff or seam!
        drawRect(
            brush = Brush.verticalGradient(
                colorStops = arrayOf(
                    0.00f to Color(0x30060A13),
                    0.16f to Color(0x14080D17),
                    0.46f to Color(0x400B0F19),
                    0.68f to Color(0xC80B0F19),
                    0.80f to TvCinema.BgCanvas,
                    1.00f to TvCinema.BgCanvas,
                ),
            ),
        )
    }
}

@Composable
private fun TvRootMainTabsScaffold(
    vm: TvViewModel,
    activeTab: TvTab,
    heroCandidate: VodItem?,
    onOpenDrivePicker: () -> Unit,
    onRequestDriveLogin: (SyncDriveProvider) -> Unit,
    onLoginDriveForSync: (SyncDriveProvider) -> Unit,
) {
    if (activeTab == TvTab.LIVE) {
        TvLiveStage(vm = vm, onExitLive = { vm.selectTab(TvTab.HOME) })
        return
    }
    val context = LocalContext.current
    val density = LocalDensity.current
    val scrollRangePx = with(density) { 128.dp.toPx() }
    val aiStatus by vm.aiVaultStatus.collectAsState()
    val aiResultsOpen by vm.aiResultsPageOpen.collectAsState()
    val activeSiteKey by vm.activeSiteKey.collectAsState()
    val activeCat by vm.activeCategoryId.collectAsState()
    val searchSiteFilter by vm.searchSiteFilter.collectAsState()

    var homeActiveSlide by remember { mutableStateOf<VodItem?>(null) }
    val effectiveHero = if (activeTab == TvTab.HOME) {
        homeActiveSlide ?: heroCandidate
    } else {
        heroCandidate
    }

    var previousBackdrop by remember { mutableStateOf<TvPreblurredBackdrop?>(null) }
    var currentBackdrop by remember {
        mutableStateOf<TvPreblurredBackdrop?>(
            TvPreblurredBackdrop("init", null, Color(0xFF1B3B6F)),
        )
    }
    val crossfadeAnim = remember { Animatable(1f) }

    LaunchedEffect(effectiveHero?.vodId, effectiveHero?.vodPic) {
        val target = effectiveHero ?: return@LaunchedEffect
        val proxyUrl = vm.repo.buildPosterProxyUrl(target.vodPic)
        val seed = "${target.vodId}:${target.vodName}"
        val loaded = TvPreblurredBackdropCache.loadOrCreate(context, proxyUrl, seed)
        if (currentBackdrop?.key != loaded.key) {
            previousBackdrop = currentBackdrop
            currentBackdrop = loaded
            crossfadeAnim.snapTo(0f)
            crossfadeAnim.animateTo(1f, tween(durationMillis = 480, easing = TvCoverflowEase))
        }
    }

    val scrollFractionProvider: () -> Float = {
        when (activeTab) {
            TvTab.HOME -> computeLazyListScrollFraction(
                vm.getHomeListState(activeSiteKey, activeCat),
                scrollRangePx,
            )
            TvTab.SEARCH -> computeLazyListScrollFraction(
                vm.getSearchListState(searchSiteFilter),
                scrollRangePx,
            )
            TvTab.HISTORY -> computeLazyListScrollFraction(
                vm.historyListState,
                scrollRangePx,
            )
            TvTab.SETTINGS -> maxOf(
                computeLazyListScrollFraction(vm.settingsLeftListState, scrollRangePx),
                computeLazyListScrollFraction(vm.settingsRightListState, scrollRangePx),
            )
            TvTab.AI, TvTab.LIVE -> 0f
        }
    }

    val activeTabFocus = remember { FocusRequester() }
    val tabContentEntryFocus = remember(activeTab) { FocusRequester() }

    Box(modifier = Modifier.fillMaxSize()) {
        TvUnifiedCinemaBackdrop(
            previousBackdrop = previousBackdrop,
            currentBackdrop = currentBackdrop,
            crossfadeAnim = crossfadeAnim,
            showHeroBokeh = activeTab == TvTab.HOME && activeCat == null,
            modifier = Modifier.fillMaxSize(),
        )

        Box(modifier = Modifier.fillMaxSize()) {
            when (activeTab) {
                TvTab.HOME -> TvHomeStage(
                    vm = vm,
                    topBarFocus = activeTabFocus,
                    entryFocus = tabContentEntryFocus,
                    onActiveHeroSlideChanged = { slide -> homeActiveSlide = slide },
                )
                TvTab.SEARCH -> TvSearchStage(
                    vm = vm,
                    topBarFocus = activeTabFocus,
                    entryFocus = tabContentEntryFocus,
                )
                TvTab.AI -> TvAiDiscoverStage(
                    vm = vm,
                    topBarFocus = activeTabFocus,
                    entryFocus = tabContentEntryFocus,
                )
                TvTab.HISTORY -> TvHistoryStage(
                    vm = vm,
                    topBarFocus = activeTabFocus,
                    entryFocus = tabContentEntryFocus,
                )
                TvTab.SETTINGS -> TvSettingsStage(
                    vm = vm,
                    topBarFocus = activeTabFocus,
                    entryFocus = tabContentEntryFocus,
                    onOpenDrivePicker = onOpenDrivePicker,
                    onRequestDriveLogin = onRequestDriveLogin,
                    onLoginDriveForSync = onLoginDriveForSync,
                )
                TvTab.LIVE -> {}
            }
        }

        if (!(activeTab == TvTab.AI && aiResultsOpen)) {
            TvFloatingTopNavBar(
                activeTab = activeTab,
                showAiTab = aiStatus.configured,
                activeTabFocus = activeTabFocus,
                contentEntryFocus = tabContentEntryFocus,
                scrollFractionProvider = scrollFractionProvider,
                backdropProvider = { currentBackdrop },
                crossfadeProvider = { crossfadeAnim.value },
                previousBackdropProvider = { previousBackdrop },
                onSelectTab = { vm.selectTab(it) },
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .zIndex(10f),
            )
        }
    }
}

@Composable
private fun TvRootMultiRepoDialog(
    multiRepos: List<MultiRepoEntry>,
    onSelect: (MultiRepoEntry) -> Unit,
    onDismiss: () -> Unit,
) {
    val firstFocus = remember { FocusRequester() }
    LaunchedEffect(multiRepos.size) {
        delay(80)
        runCatching { firstFocus.requestFocus() }
    }
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = TvCinema.SurfaceCard,
        shape = RoundedCornerShape(20.dp),
        title = { Text("选择多仓子仓库", color = TvCinema.TextPrimary, fontWeight = FontWeight.Bold) },
        text = {
            LazyColumn(
                modifier = Modifier.height(280.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                itemsIndexed(multiRepos) { idx, entry ->
                    TvFocusCard(
                        onClick = { onSelect(entry) },
                        cornerRadius = 12.dp,
                        scaleOnFocus = 1.03f,
                        modifier = Modifier
                            .fillMaxWidth()
                            .then(if (idx == 0) Modifier.focusRequester(firstFocus) else Modifier),
                    ) { focused ->
                        Column(modifier = Modifier.padding(14.dp)) {
                            Text(
                                entry.name,
                                color = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                                fontWeight = FontWeight.SemiBold,
                                fontSize = 15.sp,
                            )
                            Text(
                                entry.url,
                                color = if (focused) TvCinema.TextSecondary else TvCinema.TextMuted,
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
            TvFocusCard(
                onClick = onDismiss,
                cornerRadius = 999.dp,
                modifier = if (multiRepos.isEmpty()) Modifier.focusRequester(firstFocus) else Modifier,
            ) { focused ->
                Text(
                    "关闭",
                    color = if (focused) TvCinema.AccentCyan else TvCinema.TextSecondary,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.padding(horizontal = 20.dp, vertical = 9.dp),
                )
            }
        },
    )
}

@Composable
private fun TvRootCloudQrDialog(
    vm: TvViewModel,
    session: CloudQrSession,
    qrProvider: String,
    qrPollState: String,
    qrStatus: String,
) {
    val bmp = remember(session.qrContent, session.qrImageUrl) {
        if (session.qrImageUrl.isNullOrBlank()) QrCodeBitmap.generate(session.qrContent, 520) else null
    }
    val driveLabel = remember(qrProvider, session.provider) {
        val key = qrProvider.ifBlank { session.provider.orEmpty() }
        SyncDriveProvider.fromKey(key)?.displayName ?: "网盘"
    }
    val isScanned = qrPollState == "scanned"
    val isConfirmed = qrPollState == "confirmed"
    val isExpired = qrPollState == "expired"
    val isError = qrPollState == "error"
    val isLoading = qrPollState == "loading"
    val hasMask = isScanned || isConfirmed || isExpired || isError

    val qrCloseFocus = remember { FocusRequester() }
    LaunchedEffect(session.qrContent, session.qrImageUrl) {
        delay(80)
        runCatching { qrCloseFocus.requestFocus() }
    }

    AlertDialog(
        onDismissRequest = { vm.cancelCloudQr() },
        containerColor = TvCinema.SurfaceCard,
        shape = RoundedCornerShape(24.dp),
        title = {
            Text("手机扫码登录$driveLabel", color = TvCinema.TextPrimary, fontWeight = FontWeight.Bold)
        },
        text = {
            Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.fillMaxWidth()) {
                Box(
                    modifier = Modifier
                        .size(248.dp)
                        .clip(RoundedCornerShape(18.dp))
                        .background(Color.White)
                        .border(
                            width = 1.6.dp,
                            color = when {
                                isScanned || isConfirmed -> Color(0xFF22C55E)
                                isExpired || isError -> Color(0x66F87171)
                                else -> TvCinema.AccentCyanBorder
                            },
                            shape = RoundedCornerShape(18.dp),
                        ),
                    contentAlignment = Alignment.Center,
                ) {
                    if (isLoading) {
                        CircularProgressIndicator(color = TvCinema.AccentCyan)
                    } else {
                        val qrMod = Modifier
                            .size(220.dp)
                            .then(if (hasMask) Modifier.alpha(0.18f) else Modifier)
                        if (!session.qrImageUrl.isNullOrBlank()) {
                            AsyncImage(
                                model = vm.repo.buildPosterProxyUrl(session.qrImageUrl!!),
                                contentDescription = "QR",
                                contentScale = ContentScale.Fit,
                                modifier = qrMod,
                            )
                        } else if (bmp != null) {
                            Image(
                                bitmap = bmp.asImageBitmap(),
                                contentDescription = "QR",
                                modifier = qrMod,
                            )
                        } else {
                            CircularProgressIndicator(color = TvCinema.AccentCyan)
                        }
                    }

                    if (isScanned || isConfirmed) {
                        Column(
                            modifier = Modifier
                                .fillMaxSize()
                                .background(Color(0xD90B0F19))
                                .padding(16.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.Center,
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(64.dp)
                                    .shadow(16.dp, CircleShape, ambientColor = Color(0x8022C55E), spotColor = Color(0x8022C55E))
                                    .clip(CircleShape)
                                    .background(Brush.linearGradient(listOf(Color(0xFF22C55E), Color(0xFF10B981)))),
                                contentAlignment = Alignment.Center,
                            ) {
                                Icon(
                                    imageVector = Icons.Rounded.Check,
                                    contentDescription = if (isConfirmed) "登录成功" else "扫码成功",
                                    tint = Color.White,
                                    modifier = Modifier.size(36.dp),
                                )
                            }
                            Spacer(Modifier.height(12.dp))
                            Text(
                                text = if (isConfirmed) "登录成功" else "扫码成功",
                                color = Color(0xFF4ADE80),
                                fontWeight = FontWeight.Bold,
                                fontSize = 18.sp,
                            )
                            Spacer(Modifier.height(4.dp))
                            Text(
                                text = if (isConfirmed) "正在进入…" else "请在手机端点击确认登录",
                                color = Color(0xDDF4F7FC),
                                fontSize = 13.5.sp,
                                textAlign = TextAlign.Center,
                            )
                        }
                    } else if (isExpired || isError) {
                        Column(
                            modifier = Modifier
                                .fillMaxSize()
                                .background(Color(0xDE0B0F19))
                                .padding(16.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.Center,
                        ) {
                            Icon(
                                imageVector = if (isError) Icons.Rounded.ErrorOutline else Icons.Rounded.Refresh,
                                contentDescription = null,
                                tint = if (isError) TvCinema.Danger else TvCinema.AccentCyan,
                                modifier = Modifier.size(34.dp),
                            )
                            Spacer(Modifier.height(10.dp))
                            Text(
                                text = if (isExpired) "二维码已过期" else "授权未完成",
                                color = TvCinema.TextPrimary,
                                fontWeight = FontWeight.Bold,
                                fontSize = 15.5.sp,
                            )
                        }
                    }
                }

                Spacer(Modifier.height(14.dp))
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.Center,
                ) {
                    if (isScanned) {
                        Icon(Icons.Rounded.Smartphone, null, tint = Color(0xFF4ADE80), modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(6.dp))
                    } else if (isConfirmed) {
                        Icon(Icons.Rounded.Check, null, tint = Color(0xFF4ADE80), modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(6.dp))
                    }
                    Text(
                        text = qrStatus.ifBlank { session.hint },
                        color = when {
                            isScanned || isConfirmed -> Color(0xFF4ADE80)
                            isError -> TvCinema.Danger
                            else -> TvCinema.TextSecondary
                        },
                        fontSize = 14.sp,
                        fontWeight = if (isScanned || isConfirmed) FontWeight.SemiBold else FontWeight.Normal,
                        textAlign = TextAlign.Center,
                    )
                }
            }
        },
        dismissButton = {
            TvFocusCard(
                onClick = { vm.refreshCloudQr() },
                cornerRadius = 999.dp,
            ) { focused ->
                Text(
                    if (isScanned) "重新扫码" else "刷新二维码",
                    color = if (focused) TvCinema.TextPrimary else TvCinema.AccentCyan,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.padding(horizontal = 18.dp, vertical = 9.dp),
                )
            }
        },
        confirmButton = {
            TvFocusCard(
                onClick = { vm.cancelCloudQr() },
                cornerRadius = 999.dp,
                modifier = Modifier.focusRequester(qrCloseFocus),
            ) { focused ->
                Text(
                    "关闭",
                    color = if (focused) TvCinema.AccentCyan else TvCinema.TextSecondary,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.padding(horizontal = 20.dp, vertical = 9.dp),
                )
            }
        },
    )
}

@Composable
private fun TvRootUpdateDialog(
    vm: TvViewModel,
    upd: AvailableApkUpdate,
    updateDownloadUi: ApkUpdateDownloadState,
    downloadState: ApkDownloadProgress?,
    installHint: String?,
    needsUnknownSourcesPermission: Boolean,
    onUpdateInstallHint: (String?, Boolean) -> Unit,
) {
    val context = LocalContext.current
    val versionTag = "v${upd.version.trimStart('v', 'V')}"
    val readyUpdate = updateDownloadUi as? ApkUpdateDownloadState.ReadyToInstall
    val failedUpdate = updateDownloadUi as? ApkUpdateDownloadState.Failed
    val isDownloading = downloadState != null

    val primaryFocus = remember { FocusRequester() }
    val cancelFocus = remember { FocusRequester() }

    LaunchedEffect(isDownloading, readyUpdate?.sessionId, failedUpdate?.sessionId, needsUnknownSourcesPermission) {
        delay(60)
        runCatching {
            if (isDownloading) {
                cancelFocus.requestFocus()
            } else {
                primaryFocus.requestFocus()
            }
        }
    }

    val closeNonDownloadingModal: () -> Unit = {
        if (!isDownloading) {
            if (readyUpdate != null) {
                ApkUpdateDownloadController.consumeTerminalEvent(readyUpdate.sessionId)
            } else if (failedUpdate != null) {
                ApkUpdateDownloadController.consumeTerminalEvent(failedUpdate.sessionId)
            }
            vm.dismissUpdate()
        }
    }

    Dialog(
        onDismissRequest = closeNonDownloadingModal,
        properties = DialogProperties(
            usePlatformDefaultWidth = false,
            dismissOnBackPress = !isDownloading,
            dismissOnClickOutside = false,
        ),
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(TvCinema.ModalScrim),
            contentAlignment = Alignment.Center,
        ) {
            Column(
                modifier = Modifier
                    .width(580.dp)
                    .tvFrostedModal(RoundedCornerShape(24.dp))
                    .padding(horizontal = 32.dp, vertical = 28.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = when {
                            readyUpdate != null -> "新版本已下载完成"
                            isDownloading -> "正在下载应用更新"
                            failedUpdate != null -> "更新包下载未完成"
                            else -> "发现新版地道影视 TV"
                        },
                        color = TvCinema.TextPrimary,
                        fontSize = 21.sp,
                        fontWeight = FontWeight.ExtraBold,
                        maxLines = 1,
                        softWrap = false,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f),
                    )
                    Spacer(Modifier.width(12.dp))
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background(TvCinema.AccentCyanSoft)
                            .border(1.dp, TvCinema.AccentCyanBorder, RoundedCornerShape(999.dp))
                            .padding(horizontal = 12.dp, vertical = 4.dp),
                    ) {
                        Text(
                            text = versionTag,
                            color = TvCinema.AccentCyan,
                            fontSize = 13.5.sp,
                            fontWeight = FontWeight.Bold,
                            style = TextStyle(fontFeatureSettings = "tnum"),
                            maxLines = 1,
                            softWrap = false,
                        )
                    }
                }

                Spacer(Modifier.height(12.dp))
                Text(
                    text = upd.notes.ifBlank { "包含最新播放与界面优化，建议更新。" },
                    color = TvCinema.TextSecondary,
                    fontSize = 14.5.sp,
                    lineHeight = 21.sp,
                    maxLines = 5,
                    overflow = TextOverflow.Ellipsis,
                )

                if (downloadState != null) {
                    Spacer(Modifier.height(16.dp))
                    TvUpdateDownloadProgressCard(ds = downloadState)
                } else if (readyUpdate != null) {
                    Spacer(Modifier.height(16.dp))
                    val sizeBadge = if (readyUpdate.apkSizeBytes > 0L) {
                        " · ${ApkUpdater.formatByteSize(readyUpdate.apkSizeBytes)}"
                    } else {
                        ""
                    }
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(14.dp))
                            .background(Color(0x2410B981))
                            .border(1.dp, Color(0x6634D399), RoundedCornerShape(14.dp))
                            .padding(horizontal = 16.dp, vertical = 14.dp),
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(
                                imageVector = Icons.Rounded.Check,
                                contentDescription = null,
                                tint = Color(0xFF4ADE80),
                                modifier = Modifier.size(18.dp),
                            )
                            Spacer(Modifier.width(8.dp))
                            Text(
                                text = "下载完成 100%$sizeBadge",
                                color = Color(0xFF4ADE80),
                                fontSize = 14.5.sp,
                                fontWeight = FontWeight.Bold,
                            )
                        }
                        Spacer(Modifier.height(6.dp))
                        Text(
                            text = installHint ?: "安装包校验通过，点击「立即安装」完成升级。",
                            color = TvCinema.TextPrimary,
                            fontSize = 13.5.sp,
                            lineHeight = 19.sp,
                        )
                    }
                } else if (failedUpdate != null) {
                    Spacer(Modifier.height(16.dp))
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(14.dp))
                            .background(Color(0x26EF4444))
                            .border(1.dp, Color(0x66F87171), RoundedCornerShape(14.dp))
                            .padding(horizontal = 16.dp, vertical = 13.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.ErrorOutline,
                            contentDescription = null,
                            tint = TvCinema.Danger,
                            modifier = Modifier.size(18.dp),
                        )
                        Spacer(Modifier.width(10.dp))
                        Text(
                            text = failedUpdate.message,
                            color = Color(0xFFFCA5A5),
                            fontSize = 13.5.sp,
                            lineHeight = 19.sp,
                        )
                    }
                }

                Spacer(Modifier.height(22.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(12.dp, Alignment.End),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    TvFocusCard(
                        onClick = {
                            if (isDownloading) {
                                ApkUpdateDownloadController.cancelDownload(context)
                            } else {
                                closeNonDownloadingModal()
                            }
                        },
                        cornerRadius = 999.dp,
                        modifier = Modifier.focusRequester(cancelFocus),
                    ) { focused ->
                        Text(
                            text = when {
                                isDownloading -> "取消下载"
                                readyUpdate != null || failedUpdate != null -> "关闭"
                                else -> "稍后再说"
                            },
                            color = if (focused) TvCinema.AccentCyan else TvCinema.TextSecondary,
                            fontSize = 14.5.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.padding(horizontal = 22.dp, vertical = 10.dp),
                        )
                    }

                    if (!isDownloading) {
                        TvFocusCard(
                            onClick = {
                                if (readyUpdate != null) {
                                    if (needsUnknownSourcesPermission || !ApkUpdater.canRequestPackageInstalls(context)) {
                                        val opened = ApkUpdater.openManageUnknownAppSourcesSettings(context)
                                        if (opened) {
                                            onUpdateInstallHint("请在系统设置中允许「地道影视 TV」安装未知应用，按返回键即可自动安装", true)
                                        } else {
                                            onUpdateInstallHint("请在电视系统「设置 → 安全与隐私」中允许安装未知来源应用后再点立即安装", true)
                                        }
                                    } else {
                                        when (
                                            ApkUpdater.launchApkInstallerDetailed(
                                                context = context,
                                                apkFile = java.io.File(readyUpdate.apkPath),
                                                fileProviderAuthority = readyUpdate.fileProviderAuthority,
                                            )
                                        ) {
                                            ApkInstallLaunchResult.LAUNCHED -> {
                                                ApkUpdateDownloadController.clearReadyNotification(context)
                                                onUpdateInstallHint("已拉起系统安装界面，请按提示确认安装", false)
                                            }
                                            ApkInstallLaunchResult.NEEDS_UNKNOWN_SOURCES_PERMISSION -> {
                                                ApkUpdater.openManageUnknownAppSourcesSettings(context)
                                                onUpdateInstallHint("请在系统设置中允许安装未知应用，返回后将自动继续安装", true)
                                            }
                                            ApkInstallLaunchResult.FAILED -> {
                                                onUpdateInstallHint("当前电视系统未响应安装请求，请检查系统未知来源安装权限", false)
                                            }
                                        }
                                    }
                                } else {
                                    AuvAnalytics.track(
                                        "app_update_install_started",
                                        mapOf("target_version" to upd.version),
                                    )
                                    ApkUpdateDownloadController.startDownload(
                                        context = context,
                                        update = upd,
                                        fileProviderAuthority = "${BuildConfig.APPLICATION_ID}.fileprovider",
                                    )
                                }
                            },
                            style = TvFocusStyle.PrimaryCta,
                            cornerRadius = 999.dp,
                            modifier = Modifier.focusRequester(primaryFocus),
                        ) {
                            Text(
                                text = when {
                                    readyUpdate != null && needsUnknownSourcesPermission -> "去开启安装权限"
                                    readyUpdate != null -> "立即安装"
                                    failedUpdate != null -> "重新下载"
                                    else -> "立即更新"
                                },
                                color = TvCinema.OnPrimaryCta,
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
}

@Composable
fun TvCinemaFollowButton(
    isFollowed: Boolean,
    onClick: () -> Unit,
    followedLabel: String = "已追更",
    unfollowedLabel: String = "追更",
    modifier: Modifier = Modifier,
) {
    TvFocusCard(
        onClick = onClick,
        selected = isFollowed,
        idleBg = if (isFollowed) Color(0xD92B1512) else TvCinema.GlassFill,
        cornerRadius = 999.dp,
        modifier = modifier,
    ) { focused ->
        Row(
            modifier = Modifier
                .background(
                    if (isFollowed) {
                        Brush.horizontalGradient(listOf(Color(0x45FF6B2B), Color(0x24FF9F43)))
                    } else {
                        SolidColor(Color.Transparent)
                    },
                )
                .padding(horizontal = 20.dp, vertical = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.Center,
        ) {
            if (isFollowed) {
                Box(
                    modifier = Modifier
                        .size(6.5.dp)
                        .clip(CircleShape)
                        .background(Color(0xFFFF8243)),
                )
                Spacer(Modifier.width(7.dp))
            }
            Icon(
                imageVector = if (isFollowed) Icons.Rounded.NotificationsActive else Icons.Rounded.NotificationsNone,
                contentDescription = null,
                tint = when {
                    isFollowed -> Color(0xFFFF9E66)
                    focused -> TvCinema.AccentCyan
                    else -> TvCinema.TextSecondary
                },
                modifier = Modifier.size(17.dp),
            )
            Spacer(Modifier.width(6.dp))
            Text(
                text = if (isFollowed) followedLabel else unfollowedLabel,
                color = when {
                    isFollowed -> Color(0xFFFFDFC8)
                    focused -> TvCinema.AccentCyan
                    else -> TvCinema.TextPrimary
                },
                fontWeight = FontWeight.Bold,
                fontSize = 15.sp,
                maxLines = 1,
                softWrap = false,
            )
        }
    }
}

@Composable
private fun TvUpdateDownloadProgressCard(ds: ApkDownloadProgress) {
    val frac = ds.fraction.coerceIn(0f, 1f)
    val pct = (frac * 100f).toInt()
    val isPreparing = ds.stageLabel.isNotBlank() && frac <= 0f && ds.downloadedBytes <= 0L
    val statusLabel = ds.stageLabel.ifBlank { "正在下载安装包" }
    val percentText = when {
        isPreparing -> "0%"
        ds.totalBytes > 0L || frac > 0f -> "$pct%"
        else -> "—"
    }
    val speedText = when {
        isPreparing -> "测速中"
        ds.speedBytesPerSec > 0L -> ApkUpdater.formatDownloadSpeed(ds.speedBytesPerSec)
        else -> "0 KB/s"
    }
    val sizeText = when {
        ds.totalBytes > 0L -> "${ApkUpdater.formatByteSize(ds.downloadedBytes)} / ${ApkUpdater.formatByteSize(ds.totalBytes)}"
        ds.downloadedBytes > 0L -> ApkUpdater.formatByteSize(ds.downloadedBytes)
        else -> "—"
    }
    val targetBarProgress = if (isPreparing) 0.06f else frac
    val animatedBarProgress by animateFloatAsState(
        targetValue = targetBarProgress,
        animationSpec = tween(durationMillis = 140),
        label = "tvUpdateProgress",
    )

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .background(Color(0x94090F1D))
            .border(1.dp, TvCinema.GlassBorder, RoundedCornerShape(14.dp))
            .padding(horizontal = 16.dp, vertical = 14.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = statusLabel,
                color = TvCinema.TextPrimary,
                fontSize = 14.sp,
                fontWeight = FontWeight.Medium,
                maxLines = 1,
                softWrap = false,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            Spacer(Modifier.width(12.dp))
            Text(
                text = percentText,
                color = if (isPreparing) TvCinema.TextMuted else TvCinema.TextPrimary,
                fontSize = 22.sp,
                lineHeight = 26.sp,
                fontWeight = FontWeight.Bold,
                style = TextStyle(fontFeatureSettings = "tnum"),
                maxLines = 1,
                softWrap = false,
            )
        }

        Spacer(Modifier.height(10.dp))
        TvStreamProgressBar(
            progress = animatedBarProgress.coerceIn(0f, 1f),
            height = 6.dp,
        )

        Spacer(Modifier.height(12.dp))
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(1.dp)
                .background(TvCinema.GlassBorder),
        )
        Spacer(Modifier.height(10.dp))

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = "下载速度",
                color = TvCinema.TextMuted,
                fontSize = 13.sp,
                maxLines = 1,
                softWrap = false,
            )
            Spacer(Modifier.width(12.dp))
            Text(
                text = speedText,
                color = if (isPreparing) TvCinema.TextMuted else TvCinema.AccentCyan,
                fontSize = 14.sp,
                fontWeight = FontWeight.SemiBold,
                style = TextStyle(fontFeatureSettings = "tnum"),
                maxLines = 1,
                softWrap = false,
                overflow = TextOverflow.Ellipsis,
            )
        }

        Spacer(Modifier.height(6.dp))
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = "已下载",
                color = TvCinema.TextMuted,
                fontSize = 13.sp,
                maxLines = 1,
                softWrap = false,
            )
            Spacer(Modifier.width(12.dp))
            Text(
                text = sizeText,
                color = if (sizeText == "—") TvCinema.TextMuted else TvCinema.TextSecondary,
                fontSize = 14.sp,
                fontWeight = FontWeight.Medium,
                style = TextStyle(fontFeatureSettings = "tnum"),
                maxLines = 1,
                softWrap = false,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

// =========================================================================
// 10FT D-PAD FRIENDLY INDEPENDENT PAIRING & DRIVE MODALS (STRICT FOCUS LOCK)
// =========================================================================

@Composable
internal fun TvFrostedConfirmModal(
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
                .background(TvCinema.ModalScrim),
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
                        cornerRadius = 999.dp,
                        modifier = Modifier.focusRequester(cancelFocus),
                    ) { focused ->
                        Text(
                            text = cancelLabel,
                            color = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                            fontSize = 14.5.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.padding(horizontal = 22.dp, vertical = 10.dp),
                        )
                    }
                    TvFocusCard(
                        onClick = onConfirm,
                        style = TvFocusStyle.PrimaryCta,
                        cornerRadius = 999.dp,
                    ) {
                        Text(
                            text = confirmLabel,
                            color = TvCinema.OnPrimaryCta,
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

/**
 * Independent Compose Dialog 1: 本机匹配码 (Strict D-Pad focus lock, 6 large frosted digit boxes).
 */
@Composable
private fun TvShowCodeDialog(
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
                .background(TvCinema.ModalScrim),
            contentAlignment = Alignment.Center,
        ) {
            Column(
                modifier = Modifier
                    .width(560.dp)
                    .tvFrostedModal(RoundedCornerShape(26.dp))
                    .padding(horizontal = 36.dp, vertical = 30.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Text(
                    text = "本机匹配码",
                    color = TvCinema.TextPrimary,
                    fontSize = 24.sp,
                    fontWeight = FontWeight.ExtraBold,
                )
                Spacer(Modifier.height(6.dp))

                if (session == null) {
                    Text(
                        text = "匹配码5分钟内有效",
                        color = TvCinema.TextMuted,
                        fontSize = 14.sp,
                    )
                    Spacer(Modifier.height(26.dp))
                    if (busy) {
                        CircularProgressIndicator(
                            color = TvCinema.AccentCyan,
                            strokeWidth = 3.dp,
                            modifier = Modifier.size(38.dp),
                        )
                        Spacer(Modifier.height(14.dp))
                        Text(
                            text = "正在获取匹配码...",
                            color = TvCinema.AccentCyan,
                            fontSize = 15.sp,
                        )
                        Spacer(Modifier.height(26.dp))
                        TvFocusCard(
                            onClick = onDismiss,
                            cornerRadius = 999.dp,
                            modifier = Modifier.focusRequester(cancelFocus),
                        ) { focused ->
                            Text(
                                text = "取消",
                                color = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                                fontWeight = FontWeight.Bold,
                                fontSize = 15.sp,
                                modifier = Modifier.padding(horizontal = 28.dp, vertical = 10.dp),
                            )
                        }
                    } else {
                        Text(
                            text = error ?: "获取匹配码失败，请检查网络连接后重试",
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
                                style = TvFocusStyle.PrimaryCta,
                                cornerRadius = 999.dp,
                                modifier = Modifier.focusRequester(retryFocus),
                            ) {
                                Text(
                                    text = "重试",
                                    color = TvCinema.OnPrimaryCta,
                                    fontWeight = FontWeight.Bold,
                                    fontSize = 15.sp,
                                    modifier = Modifier.padding(horizontal = 28.dp, vertical = 10.dp),
                                )
                            }
                            TvFocusCard(
                                onClick = onDismiss,
                                cornerRadius = 999.dp,
                            ) { focused ->
                                Text(
                                    text = "关闭",
                                    color = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                                    fontWeight = FontWeight.SemiBold,
                                    fontSize = 15.sp,
                                    modifier = Modifier.padding(horizontal = 26.dp, vertical = 10.dp),
                                )
                            }
                        }
                    }
                } else {
                    val clean = session.code.filter { it.isDigit() }.padStart(6, '0').take(6)
                    val initialRemainSec = remember(session.code, session.expiresAtMs) {
                        SyncClockAnchor.remainingSeconds(session.expiresAtMs).coerceIn(0L, 300L)
                    }
                    val anchorElapsedMs = remember(session.code, session.expiresAtMs) {
                        SystemClock.elapsedRealtime()
                    }
                    var remainSec by remember(session.code, session.expiresAtMs) {
                        mutableLongStateOf(initialRemainSec)
                    }
                    LaunchedEffect(session.code, session.expiresAtMs) {
                        while (remainSec > 0L) {
                            delay(1000L)
                            val elapsedSec = (SystemClock.elapsedRealtime() - anchorElapsedMs) / 1000L
                            remainSec = (initialRemainSec - elapsedSec).coerceIn(0L, 300L)
                        }
                    }
                    val mm = remainSec / 60L
                    val ss = remainSec % 60L
                    Text(
                        text = if (remainSec > 0L) {
                            "匹配码5分钟内有效 · %02d:%02d".format(mm, ss)
                        } else {
                            "匹配码已过期，请重试获取"
                        },
                        color = if (remainSec > 0L) TvCinema.AccentCyan else TvCinema.Danger,
                        fontSize = 14.5.sp,
                        fontWeight = FontWeight.Medium,
                    )

                    Spacer(Modifier.height(24.dp))

                    // 6 large independent aurora-cyan accented digit boxes
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(12.dp, Alignment.CenterHorizontally),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        repeat(6) { idx ->
                            val digit = clean.getOrNull(idx)?.toString() ?: "0"
                            val digitShape = RoundedCornerShape(16.dp)
                            val active = remainSec > 0L
                            Box(
                                modifier = Modifier
                                    .width(66.dp)
                                    .height(78.dp)
                                    .clip(digitShape)
                                    .background(if (active) TvCinema.SelectedCyanGlassBrush else TvCinema.GlassSurfaceBrush)
                                    .border(
                                        width = if (active) 1.6.dp else 0.9.dp,
                                        brush = if (active) SolidColor(TvCinema.AccentCyanBorder) else TvCinema.GlassBorderBrush,
                                        shape = digitShape,
                                    ),
                                contentAlignment = Alignment.Center,
                            ) {
                                Text(
                                    text = digit,
                                    color = if (active) TvCinema.TextPrimary else TvCinema.TextMuted,
                                    fontFamily = FontFamily.Monospace,
                                    fontWeight = FontWeight.ExtraBold,
                                    fontSize = 36.sp,
                                )
                                if (active) {
                                    Box(
                                        modifier = Modifier
                                            .align(Alignment.BottomCenter)
                                            .padding(bottom = 8.dp)
                                            .width(24.dp)
                                            .height(2.5.dp)
                                            .clip(RoundedCornerShape(999.dp))
                                            .background(TvCinema.AccentCyan),
                                    )
                                }
                            }
                        }
                    }

                    Spacer(Modifier.height(22.dp))
                    Text(
                        text = "请在你的另一台设备中进入「设置 → 我的设备 → 关联设备」输入上方匹配码关联",
                        color = TvCinema.TextMuted,
                        fontSize = 13.5.sp,
                        textAlign = TextAlign.Center,
                        lineHeight = 20.sp,
                    )

                    Spacer(Modifier.height(24.dp))
                    Row(
                        horizontalArrangement = Arrangement.spacedBy(14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        if (remainSec <= 0L) {
                            TvFocusCard(
                                onClick = onRetry,
                                style = TvFocusStyle.PrimaryCta,
                                cornerRadius = 999.dp,
                                modifier = Modifier.focusRequester(retryFocus),
                            ) {
                                Text(
                                    text = "重试",
                                    color = TvCinema.OnPrimaryCta,
                                    fontWeight = FontWeight.Bold,
                                    fontSize = 15.sp,
                                    modifier = Modifier.padding(horizontal = 28.dp, vertical = 10.dp),
                                )
                            }
                            TvFocusCard(
                                onClick = onDismiss,
                                cornerRadius = 999.dp,
                                modifier = Modifier.focusRequester(closeFocus),
                            ) { focused ->
                                Text(
                                    text = "关闭",
                                    color = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                                    fontWeight = FontWeight.SemiBold,
                                    fontSize = 15.sp,
                                    modifier = Modifier.padding(horizontal = 26.dp, vertical = 10.dp),
                                )
                            }
                        } else {
                            TvFocusCard(
                                onClick = onDismiss,
                                style = TvFocusStyle.PrimaryCta,
                                cornerRadius = 999.dp,
                                modifier = Modifier.focusRequester(closeFocus),
                            ) {
                                Text(
                                    text = "关闭",
                                    color = TvCinema.OnPrimaryCta,
                                    fontWeight = FontWeight.Bold,
                                    fontSize = 15.sp,
                                    modifier = Modifier.padding(horizontal = 28.dp, vertical = 10.dp),
                                )
                            }
                            TvFocusCard(
                                onClick = onRetry,
                                cornerRadius = 999.dp,
                            ) { focused ->
                                Text(
                                    text = "重新获取",
                                    color = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                                    fontWeight = FontWeight.SemiBold,
                                    fontSize = 15.sp,
                                    modifier = Modifier.padding(horizontal = 22.dp, vertical = 10.dp),
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

/**
 * Independent Compose Dialog 2: 请输入另一台设备的匹配码 (Strict D-Pad focus lock, 6 boxes + 0-9 keypad).
 */
@Composable
private fun TvInputCodeDialog(
    busy: Boolean,
    error: String?,
    resetEpoch: Int,
    onClearError: () -> Unit,
    onSubmit: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    var digits by remember { mutableStateOf("") }
    var showGuide by remember { mutableStateOf(false) }
    val centerKeyFocus = remember { FocusRequester() }
    val busyCancelFocus = remember { FocusRequester() }

    LaunchedEffect(resetEpoch) {
        if (resetEpoch > 0) {
            digits = ""
        }
    }

    fun appendDigit(d: Char) {
        if (busy || digits.length >= 6) return
        if (!error.isNullOrBlank()) onClearError()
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
                .background(TvCinema.ModalScrim)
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
                    .width(780.dp)
                    .tvFrostedModal(RoundedCornerShape(26.dp))
                    .padding(horizontal = 36.dp, vertical = 30.dp),
                horizontalArrangement = Arrangement.spacedBy(34.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                // Left: Title + 6 independent rounded digit boxes + Guide + Actions
                Column(
                    modifier = Modifier.weight(1.15f),
                    horizontalAlignment = Alignment.Start,
                ) {
                    Text(
                        text = "请输入另一台设备的匹配码",
                        color = TvCinema.TextPrimary,
                        fontSize = 22.sp,
                        fontWeight = FontWeight.ExtraBold,
                    )
                    Spacer(Modifier.height(6.dp))
                    Text(
                        text = "在另一台设备的「设置 → 我的设备」页面查看匹配码",
                        color = TvCinema.TextMuted,
                        fontSize = 13.sp,
                    )
                    Spacer(Modifier.height(20.dp))

                    Row(
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        repeat(6) { idx ->
                            val ch = digits.getOrNull(idx)?.toString().orEmpty()
                            val isActiveSlot = idx == digits.length && !busy
                            val boxShape = RoundedCornerShape(14.dp)
                            Box(
                                modifier = Modifier
                                    .width(52.dp)
                                    .height(64.dp)
                                    .clip(boxShape)
                                    .background(
                                        when {
                                            isActiveSlot -> TvCinema.SelectedCyanGlassBrush
                                            ch.isNotEmpty() -> TvCinema.GlassElevatedBrush
                                            else -> TvCinema.GlassSurfaceBrush
                                        },
                                    )
                                    .border(
                                        width = when {
                                            isActiveSlot -> 2.2.dp
                                            ch.isNotEmpty() -> 1.4.dp
                                            else -> 0.9.dp
                                        },
                                        brush = when {
                                            isActiveSlot -> TvCinema.FocusCyanBorderBrush
                                            ch.isNotEmpty() -> SolidColor(TvCinema.AccentCyanBorder)
                                            else -> TvCinema.GlassBorderBrush
                                        },
                                        shape = boxShape,
                                    ),
                                contentAlignment = Alignment.Center,
                            ) {
                                Text(
                                    text = ch.ifEmpty { "·" },
                                    color = when {
                                        ch.isNotEmpty() -> TvCinema.TextPrimary
                                        isActiveSlot -> TvCinema.AccentCyan
                                        else -> TvCinema.TextMuted
                                    },
                                    fontFamily = FontFamily.Monospace,
                                    fontWeight = FontWeight.ExtraBold,
                                    fontSize = 28.sp,
                                )
                                if (isActiveSlot) {
                                    Box(
                                        modifier = Modifier
                                            .align(Alignment.BottomCenter)
                                            .padding(bottom = 7.dp)
                                            .width(20.dp)
                                            .height(2.5.dp)
                                            .clip(RoundedCornerShape(999.dp))
                                            .background(TvCinema.AccentCyan),
                                    )
                                }
                            }
                        }
                    }

                    Spacer(Modifier.height(14.dp))

                    if (!error.isNullOrBlank() && !busy) {
                        Text(
                            text = error,
                            color = TvCinema.Danger,
                            fontSize = 13.sp,
                            lineHeight = 18.sp,
                        )
                        Spacer(Modifier.height(10.dp))
                    }

                    if (busy) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            CircularProgressIndicator(color = TvCinema.AccentCyan, strokeWidth = 2.5.dp, modifier = Modifier.size(20.dp))
                            Text("正在关联并同步数据...", color = TvCinema.AccentCyan, fontSize = 14.5.sp)
                            TvFocusCard(
                                onClick = onDismiss,
                                cornerRadius = 999.dp,
                                modifier = Modifier.focusRequester(busyCancelFocus),
                            ) { focused ->
                                Text(
                                    text = "取消",
                                    color = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                                    fontSize = 14.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    modifier = Modifier.padding(horizontal = 18.dp, vertical = 9.dp),
                                )
                            }
                        }
                    } else {
                        Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                            TvFocusCard(
                                onClick = onDismiss,
                                cornerRadius = 999.dp,
                            ) { focused ->
                                Text(
                                    text = "取消",
                                    color = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                                    fontSize = 14.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    modifier = Modifier.padding(horizontal = 20.dp, vertical = 9.dp),
                                )
                            }
                            TvFocusCard(
                                onClick = { showGuide = !showGuide },
                                cornerRadius = 999.dp,
                                idleBg = TvCinema.GlassSubtle,
                            ) { focused ->
                                Text(
                                    text = "如何找到设备匹配码",
                                    color = if (focused) TvCinema.TextPrimary else TvCinema.AccentCyan,
                                    fontSize = 13.sp,
                                    textDecoration = TextDecoration.Underline,
                                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 9.dp),
                                )
                            }
                        }

                        AnimatedVisibility(visible = showGuide) {
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(top = 12.dp)
                                    .tvFrostedGlass(RoundedCornerShape(14.dp))
                                    .padding(horizontal = 14.dp, vertical = 10.dp),
                                verticalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                Text("1. 打开另一台设备的「设置 → 我的设备」", color = TvCinema.TextSecondary, fontSize = 12.5.sp)
                                Text("2. 点击「查看匹配码」，将显示的 6 位数字输入上方即可同步配置", color = TvCinema.TextSecondary, fontSize = 12.5.sp)
                            }
                        }
                    }
                }

                // Right: Compact 3x4 D-Pad Keypad Grid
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
                                            "清空" -> if (!busy) {
                                                digits = ""
                                                if (!error.isNullOrBlank()) onClearError()
                                            }
                                            "退格" -> if (!busy && digits.isNotEmpty()) {
                                                digits = digits.dropLast(1)
                                                if (!error.isNullOrBlank()) onClearError()
                                            }
                                            else -> appendDigit(keyLabel.first())
                                        }
                                    },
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
                                        color = when {
                                            focused && isDigit -> TvCinema.AccentCyan
                                            focused -> TvCinema.WarmBadgeText
                                            isDigit -> TvCinema.TextPrimary
                                            else -> TvCinema.TextSecondary
                                        },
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
private fun TvSyncDrivePickerDialog(
    loggedInDrives: List<LoggedInSyncDrive>,
    activeProviderKey: String?,
    onSelectLoggedDrive: (SyncDriveProvider) -> Unit,
    onLoginDrive: (SyncDriveProvider) -> Unit,
    onDismiss: () -> Unit,
) {
    val loggedMap = remember(loggedInDrives) { loggedInDrives.associateBy { it.provider } }
    val firstFocus = remember { FocusRequester() }
    LaunchedEffect(Unit) {
        delay(80)
        runCatching { firstFocus.requestFocus() }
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
                .background(TvCinema.ModalScrim),
            contentAlignment = Alignment.Center,
        ) {
            Column(
                modifier = Modifier
                    .width(560.dp)
                    .tvFrostedModal(RoundedCornerShape(24.dp))
                    .padding(horizontal = 30.dp, vertical = 26.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Text("选择同步网盘", color = TvCinema.TextPrimary, fontSize = 21.sp, fontWeight = FontWeight.ExtraBold)
                Text("同步数据保存在你的个人网盘", color = TvCinema.TextMuted, fontSize = 13.sp)
                Spacer(Modifier.height(4.dp))
                SyncDriveProvider.entries.forEachIndexed { idx, provider ->
                    val logged = loggedMap[provider]
                    val isCurrent = provider.key == activeProviderKey && logged != null
                    TvFocusCard(
                        onClick = {
                            if (logged != null) onSelectLoggedDrive(provider) else onLoginDrive(provider)
                        },
                        selected = isCurrent,
                        cornerRadius = 14.dp,
                        scaleOnFocus = 1.03f,
                        modifier = Modifier
                            .fillMaxWidth()
                            .then(if (idx == 0) Modifier.focusRequester(firstFocus) else Modifier),
                    ) { focused ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 16.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            TvNetdiskBrandBadge(provider = provider, size = 36.dp)
                            Spacer(Modifier.width(12.dp))
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = provider.displayName,
                                    color = if (focused || isCurrent) TvCinema.AccentCyan else TvCinema.TextPrimary,
                                    fontSize = 15.sp,
                                    fontWeight = FontWeight.Bold,
                                )
                                Text(
                                    text = when {
                                        isCurrent -> logged?.nickname?.takeIf { it.isNotBlank() }?.let { "当前使用 · $it" } ?: "当前使用"
                                        logged != null -> logged.nickname?.takeIf { it.isNotBlank() } ?: "已登录 · 按确认切换"
                                        provider.usesAccountPassword -> "未登录 · 账号密码登录"
                                        else -> "未登录 · 扫码登录"
                                    },
                                    color = if (focused) TvCinema.TextSecondary else TvCinema.TextMuted,
                                    fontSize = 12.sp,
                                )
                            }
                            if (isCurrent) {
                                Icon(
                                    Icons.Rounded.Check,
                                    null,
                                    tint = TvCinema.AccentCyan,
                                    modifier = Modifier.size(18.dp),
                                )
                            } else {
                                Text(
                                    text = if (logged != null) "切换" else "去登录",
                                    color = if (focused) TvCinema.AccentCyan else TvCinema.TextSecondary,
                                    fontSize = 13.sp,
                                    fontWeight = FontWeight.SemiBold,
                                )
                            }
                        }
                    }
                }
                Spacer(Modifier.height(4.dp))
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    TvFocusCard(onClick = onDismiss, cornerRadius = 999.dp) { focused ->
                        Text(
                            "关闭",
                            color = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                            fontSize = 14.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.padding(horizontal = 22.dp, vertical = 9.dp),
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun TvCinemaOutlinedField(
    value: String,
    onValueChange: (String) -> Unit,
    placeholderText: String,
    modifier: Modifier = Modifier,
    isPassword: Boolean = false,
) {
    OutlinedTextField(
        value = value,
        onValueChange = onValueChange,
        placeholder = { Text(placeholderText, color = TvCinema.TextMuted) },
        singleLine = true,
        visualTransformation = if (isPassword) PasswordVisualTransformation() else androidx.compose.ui.text.input.VisualTransformation.None,
        colors = OutlinedTextFieldDefaults.colors(
            focusedBorderColor = TvCinema.AccentCyan,
            unfocusedBorderColor = TvCinema.GlassBorder,
            focusedTextColor = TvCinema.TextPrimary,
            unfocusedTextColor = TvCinema.TextPrimary,
            cursorColor = TvCinema.AccentCyan,
        ),
        modifier = modifier,
    )
}

@Composable
private fun TvPan123LoginDialog(
    busy: Boolean,
    error: String?,
    onSubmit: (String, String) -> Unit,
    onDismiss: () -> Unit,
) {
    var passport by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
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
                .background(TvCinema.ModalScrim),
            contentAlignment = Alignment.Center,
        ) {
            Column(
                modifier = Modifier
                    .width(520.dp)
                    .tvFrostedModal(RoundedCornerShape(24.dp))
                    .padding(horizontal = 30.dp, vertical = 26.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Text("登录 123 云盘", color = TvCinema.TextPrimary, fontSize = 20.sp, fontWeight = FontWeight.ExtraBold)
                Text("输入 123 云盘手机号/邮箱和密码，或通过设置页手机扫码推送凭证", color = TvCinema.TextMuted, fontSize = 13.sp)
                TvCinemaOutlinedField(
                    value = passport,
                    onValueChange = { passport = it },
                    placeholderText = "手机号或邮箱",
                    modifier = Modifier.fillMaxWidth(),
                )
                TvCinemaOutlinedField(
                    value = password,
                    onValueChange = { password = it },
                    placeholderText = "密码",
                    isPassword = true,
                    modifier = Modifier.fillMaxWidth(),
                )
                if (!error.isNullOrBlank()) {
                    Text(error, color = TvCinema.Danger, fontSize = 13.sp)
                }
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(12.dp, Alignment.End),
                ) {
                    TvFocusCard(onClick = onDismiss, cornerRadius = 999.dp) { focused ->
                        Text(
                            "取消",
                            color = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                            fontSize = 14.sp,
                            fontWeight = FontWeight.Medium,
                            modifier = Modifier.padding(horizontal = 20.dp, vertical = 9.dp),
                        )
                    }
                    TvFocusCard(
                        onClick = { if (!busy) onSubmit(passport, password) },
                        style = TvFocusStyle.PrimaryCta,
                        cornerRadius = 999.dp,
                    ) {
                        Text(
                            if (busy) "登录中..." else "登录",
                            color = TvCinema.OnPrimaryCta,
                            fontWeight = FontWeight.Bold,
                            fontSize = 14.sp,
                            modifier = Modifier.padding(horizontal = 24.dp, vertical = 9.dp),
                        )
                    }
                }
            }
        }
    }
}

// =========================================================================
// FLOATING FROSTED TOP NAV BAR
// =========================================================================

@OptIn(androidx.compose.ui.ExperimentalComposeUiApi::class)
@Composable
private fun TvFloatingTopNavBar(
    activeTab: TvTab,
    showAiTab: Boolean = false,
    activeTabFocus: FocusRequester = remember { FocusRequester() },
    contentEntryFocus: FocusRequester? = null,
    scrollFractionProvider: () -> Float = { 0f },
    backdropProvider: () -> TvPreblurredBackdrop? = { null },
    crossfadeProvider: () -> Float = { 1f },
    previousBackdropProvider: () -> TvPreblurredBackdrop? = { null },
    onSelectTab: (TvTab) -> Unit,
    modifier: Modifier = Modifier,
) {
    var clock by remember { mutableStateOf("") }
    LaunchedEffect(Unit) {
        val fmt = SimpleDateFormat("HH:mm", Locale.getDefault())
        while (true) {
            clock = fmt.format(Date())
            delay(15_000L)
        }
    }

    val navOrder = remember(showAiTab) {
        buildList {
            add(Triple(TvTab.HOME, Icons.Rounded.Home, "首页"))
            add(Triple(TvTab.SEARCH, Icons.Rounded.Search, "搜索"))
            if (showAiTab) {
                add(Triple(TvTab.AI, Icons.Rounded.AutoAwesome, "AI"))
            }
            add(Triple(TvTab.LIVE, Icons.Rounded.LiveTv, "直播"))
            add(Triple(TvTab.HISTORY, Icons.Rounded.History, "历史"))
            add(Triple(TvTab.SETTINGS, Icons.Rounded.Settings, "设置"))
        }
    }

    val resolveAmbientTint: () -> Color = {
        val p = crossfadeProvider().coerceIn(0f, 1f)
        val prev = previousBackdropProvider()?.ambientColor ?: Color(0xFF1B3B6F)
        val curr = backdropProvider()?.ambientColor ?: prev
        lerp(prev, curr, p)
    }

    val navDockShape = RoundedCornerShape(999.dp)
    val glassPillRimBrush = remember {
        Brush.verticalGradient(
            listOf(
                Color(0x52FFFFFF),
                Color(0x2294E2FF),
                Color(0x14FFFFFF),
            ),
        )
    }

    Box(
        modifier = modifier
            .fillMaxWidth()
            .drawBehind {
                val w = size.width
                val h = size.height
                if (w <= 0f || h <= 0f) return@drawBehind
                val sf = scrollFractionProvider().coerceIn(0f, 1f)
                val featherPx = 20.dp.toPx()
                val bodyH = (h - featherPx).coerceAtLeast(1f)

                // Whisper-soft top readability veil with ZERO hard bottom border when resting at top
                drawRect(
                    brush = Brush.verticalGradient(
                        0.00f to Color(0x54060A13),
                        0.58f to Color(0x1E060A13),
                        1.00f to Color.Transparent,
                    ),
                )

                // Smoothly materializing frosted-glass header as shelves scroll underneath
                if (sf > 0.005f) {
                    val ambient = resolveAmbientTint()
                    val currBmp = backdropProvider()?.blurredBitmap
                    if (currBmp != null) {
                        val srcSliceH = (currBmp.height * 0.24f).toInt().coerceAtLeast(4)
                        drawImage(
                            image = currBmp,
                            srcOffset = IntOffset.Zero,
                            srcSize = IntSize(currBmp.width, srcSliceH),
                            dstOffset = IntOffset.Zero,
                            dstSize = IntSize(w.toInt().coerceAtLeast(1), bodyH.toInt().coerceAtLeast(1)),
                            alpha = 0.30f * sf,
                            filterQuality = FilterQuality.Low,
                        )
                    }

                    val frostedBodyTop = lerp(Color(0xEB0E1628), ambient, 0.16f).copy(alpha = 0.88f * sf)
                    val frostedBodyBottom = lerp(Color(0xDE0A101E), ambient, 0.11f).copy(alpha = 0.84f * sf)
                    drawRect(
                        brush = Brush.verticalGradient(
                            0.0f to frostedBodyTop,
                            1.0f to frostedBodyBottom,
                            startY = 0f,
                            endY = bodyH,
                        ),
                        size = Size(w, bodyH),
                    )
                    // Frosted upper glass specular sheen
                    drawRect(
                        brush = Brush.verticalGradient(
                            0.0f to Color.White.copy(alpha = 0.075f * sf),
                            1.0f to Color.Transparent,
                            startY = 0f,
                            endY = bodyH * 0.48f,
                        ),
                        size = Size(w, bodyH * 0.48f),
                    )
                    // Soft feathered underside transition (never a harsh horizontal cut)
                    drawRect(
                        brush = Brush.verticalGradient(
                            0.0f to frostedBodyBottom.copy(alpha = 0.62f * sf),
                            0.55f to Color(0x36060A13).copy(alpha = 0.32f * sf),
                            1.0f to Color.Transparent,
                            startY = bodyH,
                            endY = h,
                        ),
                        topLeft = Offset(0f, bodyH),
                        size = Size(w, featherPx),
                    )
                    // Subtle horizontally-tapered refractive glass rim
                    val rimH = 1.dp.toPx()
                    drawRect(
                        brush = Brush.horizontalGradient(
                            0.00f to Color.Transparent,
                            0.07f to Color(0x2894E2FF).copy(alpha = 0.18f * sf),
                            0.50f to Color.White.copy(alpha = 0.22f * sf),
                            0.93f to Color(0x2894E2FF).copy(alpha = 0.18f * sf),
                            1.00f to Color.Transparent,
                        ),
                        topLeft = Offset(0f, (bodyH - rimH).coerceAtLeast(0f)),
                        size = Size(w, rimH),
                    )
                }
            }
            .padding(start = 44.dp, end = 44.dp, top = 16.dp, bottom = 22.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Row(
                modifier = Modifier
                    .focusGroup()
                    .clip(navDockShape)
                    .drawBehind {
                        val ambient = resolveAmbientTint()
                        val topFill = lerp(Color(0xBD18243C), ambient, 0.20f).copy(alpha = 0.78f)
                        val botFill = lerp(Color(0xAD0F1729), ambient, 0.13f).copy(alpha = 0.74f)
                        drawRect(brush = Brush.verticalGradient(listOf(topFill, botFill)))
                        drawRect(
                            brush = Brush.verticalGradient(
                                0f to Color.White.copy(alpha = 0.11f),
                                0.52f to Color.Transparent,
                            ),
                        )
                    }
                    .border(1.dp, glassPillRimBrush, navDockShape)
                    .padding(horizontal = 6.dp, vertical = 5.dp),
                horizontalArrangement = Arrangement.spacedBy(6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                navOrder.forEachIndexed { idx, (tab, icon, label) ->
                    val isSelected = activeTab == tab
                    TvFocusCard(
                        onClick = { onSelectTab(tab) },
                        style = TvFocusStyle.NavItem,
                        cornerRadius = 999.dp,
                        scaleOnFocus = 1.06f,
                        selected = isSelected,
                        showIdleBorder = false,
                        modifier = Modifier
                            .then(if (isSelected) Modifier.focusRequester(activeTabFocus) else Modifier)
                            .focusProperties {
                                if (idx == 0) left = FocusRequester.Cancel
                                if (idx == navOrder.lastIndex) right = FocusRequester.Cancel
                                up = FocusRequester.Cancel
                            }
                            .onPreviewKeyEvent { evt ->
                                if (evt.type == KeyEventType.KeyDown && evt.key == Key.DirectionDown && contentEntryFocus != null) {
                                    runCatching {
                                        contentEntryFocus.requestFocus()
                                        true
                                    }.getOrDefault(false)
                                } else {
                                    false
                                }
                            },
                    ) { focused ->
                        val iconTint = when {
                            isSelected -> TvCinema.OnPrimaryCta
                            focused -> TvCinema.AccentCyan
                            else -> TvCinema.TextSecondary
                        }
                        val labelColor = when {
                            isSelected -> TvCinema.OnPrimaryCta
                            focused -> TvCinema.TextPrimary
                            else -> TvCinema.TextSecondary
                        }
                        Row(
                            modifier = Modifier.padding(horizontal = 14.dp, vertical = 9.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(6.dp),
                        ) {
                            Icon(
                                imageVector = icon,
                                contentDescription = label,
                                tint = iconTint,
                                modifier = Modifier.size(19.dp),
                            )
                            Text(
                                text = label,
                                color = labelColor,
                                fontSize = 13.5.sp,
                                fontWeight = if (isSelected || focused) FontWeight.Bold else FontWeight.Medium,
                                maxLines = 1,
                            )
                        }
                    }
                }
            }

            Row(
                modifier = Modifier
                    .clip(navDockShape)
                    .drawBehind {
                        val ambient = resolveAmbientTint()
                        val topFill = lerp(Color(0xA8172238), ambient, 0.18f).copy(alpha = 0.70f)
                        val botFill = lerp(Color(0x990E1627), ambient, 0.12f).copy(alpha = 0.66f)
                        drawRect(brush = Brush.verticalGradient(listOf(topFill, botFill)))
                        drawRect(
                            brush = Brush.verticalGradient(
                                0f to Color.White.copy(alpha = 0.09f),
                                0.50f to Color.Transparent,
                            ),
                        )
                    }
                    .border(0.9.dp, glassPillRimBrush, navDockShape)
                    .padding(horizontal = 14.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(13.dp),
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    TvAuvBrandMark(size = 24.dp)
                    Spacer(Modifier.width(8.dp))
                    Text(
                        text = "地道影视",
                        color = TvCinema.TextPrimary,
                        fontSize = 16.5.sp,
                        fontWeight = FontWeight.Bold,
                        letterSpacing = 0.5.sp,
                    )
                    Spacer(Modifier.width(8.dp))
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background(TvCinema.WarmBadgeBg)
                            .border(0.8.dp, TvCinema.WarmBadgeBorder, RoundedCornerShape(999.dp))
                            .padding(horizontal = 8.dp, vertical = 2.5.dp),
                    ) {
                        Text("永久免费", color = TvCinema.WarmBadgeText, fontSize = 10.5.sp, fontWeight = FontWeight.SemiBold)
                    }
                }
                if (clock.isNotEmpty()) {
                    Text(
                        text = clock,
                        color = TvCinema.TextSecondary,
                        fontFamily = FontFamily.Monospace,
                        fontSize = 16.sp,
                        fontWeight = FontWeight.Medium,
                    )
                }
            }
        }
    }
}

// =========================================================================
// TV HOME STAGE — Frosted Ambient Hero + Follow Alert Capsule + Continue & Follow Shelves
// =========================================================================

@Composable
private fun TvHomeStage(
    vm: TvViewModel,
    topBarFocus: FocusRequester,
    entryFocus: FocusRequester,
    onActiveHeroSlideChanged: (VodItem?) -> Unit = {},
) {
    val context = LocalContext.current
    val sub by vm.subscription.collectAsState()
    val activeSiteKey by vm.activeSiteKey.collectAsState()
    val payload by vm.homePayload.collectAsState()
    val activeCat by vm.activeCategoryId.collectAsState()
    val catItems by vm.categoryItems.collectAsState()
    val loading by vm.homeLoading.collectAsState()
    val focusedItem by vm.focusedPreviewItem.collectAsState()
    val history by vm.history.collectAsState()
    val follows by vm.follows.collectAsState()

    val unreadFollowAlerts = remember(follows) {
        follows.filter { it.hasUnreadUpdate && it.latestEpisodeCount > 0 }
    }

    val displayItems = if (activeCat == null) payload.recommend else catItems
    val heroSlides = remember(activeCat, displayItems) {
        if (activeCat == null) displayItems.take(7) else emptyList()
    }
    var carouselIdx by remember { mutableIntStateOf(vm.homeHeroCarouselIdx) }
    var interactionPaused by remember { mutableStateOf(false) }
    var interactionPauseNonce by remember { mutableIntStateOf(0) }
    var entranceActive by remember { mutableStateOf(true) }

    val safeCarouselIdx = if (heroSlides.isNotEmpty()) ((carouselIdx % heroSlides.size) + heroSlides.size) % heroSlides.size else 0
    val markHeroInteraction: () -> Unit = {
        entranceActive = false
        interactionPaused = true
        interactionPauseNonce += 1
    }

    // Pre-warm all 7 CoverFlow pre-blurred bokeh textures off the main thread once so D-Pad steps hit RAM cache in 0ms
    LaunchedEffect(heroSlides) {
        heroSlides.forEach { slide ->
            val proxyUrl = vm.repo.buildPosterProxyUrl(slide.vodPic)
            TvPreblurredBackdropCache.loadOrCreate(context, proxyUrl, "${slide.vodId}:${slide.vodName}")
        }
    }

    val isPreviewingExternalItem = focusedItem != null &&
        heroSlides.none { it.vodId == focusedItem!!.vodId && it.siteKey == focusedItem!!.siteKey }

    LaunchedEffect(safeCarouselIdx, heroSlides, isPreviewingExternalItem, focusedItem) {
        vm.homeHeroCarouselIdx = safeCarouselIdx
        val targetHero = if (isPreviewingExternalItem) {
            focusedItem
        } else {
            heroSlides.getOrNull(safeCarouselIdx)
        }
        onActiveHeroSlideChanged(targetHero)
    }

    // Debounce ViewModel preview updates until after the 60fps slide starts/settles
    LaunchedEffect(safeCarouselIdx, heroSlides.size) {
        val currentSlide = heroSlides.getOrNull(safeCarouselIdx) ?: return@LaunchedEffect
        delay(260L)
        if (!isPreviewingExternalItem) {
            vm.setFocusedPreview(currentSlide)
        }
    }

    LaunchedEffect(heroSlides.isNotEmpty()) {
        if (heroSlides.isNotEmpty() && entranceActive) {
            kotlinx.coroutines.delay(1_200L)
            entranceActive = false
        }
    }

    BackHandler(enabled = activeCat != null) {
        vm.selectCategory(null)
    }

    LaunchedEffect(interactionPauseNonce) {
        if (interactionPauseNonce > 0) {
            kotlinx.coroutines.delay(CoverflowMath.INTERACTION_IDLE_RESUME_MS)
            interactionPaused = false
        }
    }

    // Auto-rotate featured Coverflow slides every 5.5s unless paused by user interaction or browsing other shelves
    LaunchedEffect(heroSlides.size, interactionPaused, isPreviewingExternalItem) {
        if (heroSlides.size > 1 && !interactionPaused && !isPreviewingExternalItem) {
            while (true) {
                kotlinx.coroutines.delay(CoverflowMath.AUTO_ROTATE_INTERVAL_MS)
                carouselIdx = (carouselIdx + 1) % heroSlides.size
            }
        }
    }

    LazyColumn(
        state = vm.getHomeListState(activeSiteKey, activeCat),
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(top = 84.dp, bottom = 52.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        // TOP FOLLOW UPDATE REMINDER CAPSULE (10ft D-Pad One-Click Play!)
        val hasTopFollowAlert = unreadFollowAlerts.isNotEmpty()
        if (hasTopFollowAlert) {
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
                        cornerRadius = 999.dp,
                        scaleOnFocus = 1.03f,
                        idleBg = Color(0xCC2C1814),
                        modifier = Modifier
                            .focusRequester(entryFocus)
                            .onPreviewKeyEvent { evt ->
                                if (evt.type == KeyEventType.KeyDown && evt.key == Key.DirectionUp) {
                                    runCatching { topBarFocus.requestFocus(); true }.getOrDefault(false)
                                } else {
                                    false
                                }
                            },
                    ) { focused ->
                        Text(
                            text = "🔔《${topAlert.title}》已更新至第 ${topAlert.latestEpisodeCount} 集 · 立即观看",
                            color = if (focused) TvCinema.TextPrimary else TvCinema.WarmBadgeText,
                            fontSize = 14.5.sp,
                            fontWeight = FontWeight.Bold,
                            modifier = Modifier.padding(horizontal = 22.dp, vertical = 10.dp),
                        )
                    }
                    TvFocusCard(
                        onClick = { vm.dismissFollowUpdateAlert(topAlert.normKey) },
                        cornerRadius = 999.dp,
                        scaleOnFocus = 1.05f,
                        modifier = Modifier.onPreviewKeyEvent { evt ->
                            if (evt.type == KeyEventType.KeyDown && evt.key == Key.DirectionUp) {
                                runCatching { topBarFocus.requestFocus(); true }.getOrDefault(false)
                            } else {
                                false
                            }
                        },
                    ) { focused ->
                        Icon(
                            imageVector = Icons.Rounded.Close,
                            contentDescription = "关闭提醒",
                            tint = if (focused) TvCinema.AccentCyan else TvCinema.TextSecondary,
                            modifier = Modifier.padding(9.dp).size(16.dp),
                        )
                    }
                }
            }
        }

        // BAND 1: Frameless 5-Card 3D Curved Coverflow Stage
        if (heroSlides.isNotEmpty()) {
            item(key = "hero_billboard") {
                TvCoverflowHeroStage(
                    slides = heroSlides,
                    activeIndex = safeCarouselIdx,
                    entranceActive = entranceActive,
                    vm = vm,
                    sub = sub,
                    onStep = { delta ->
                        markHeroInteraction()
                        carouselIdx = (safeCarouselIdx + delta + heroSlides.size) % heroSlides.size
                    },
                    onSelectIndex = { idx ->
                        markHeroInteraction()
                        carouselIdx = idx
                    },
                    onSelectCenter = { slide ->
                        markHeroInteraction()
                        vm.openVodItem(slide)
                    },
                    modifier = Modifier
                        .then(if (!hasTopFollowAlert) Modifier.focusRequester(entryFocus) else Modifier)
                        .then(
                            if (!hasTopFollowAlert) {
                                Modifier.onPreviewKeyEvent { evt ->
                                    if (evt.type == KeyEventType.KeyDown && evt.key == Key.DirectionUp) {
                                        runCatching { topBarFocus.requestFocus(); true }.getOrDefault(false)
                                    } else {
                                        false
                                    }
                                }
                            } else {
                                Modifier
                            },
                        ),
                )
            }
        } else if (loading) {
            item(key = "hero_billboard") {
                Box(
                    modifier = Modifier.fillMaxWidth().height(260.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    CircularProgressIndicator(color = TvCinema.AccentCyan, strokeWidth = 3.dp)
                }
            }
        }

        // BAND 1.5: CONTINUE WATCHING SHELF
        if (activeCat == null && history.isNotEmpty()) {
            item(key = "tv_continue_watching_shelf") {
                Column(modifier = Modifier.fillMaxWidth()) {
                    Row(
                        modifier = Modifier.fillMaxWidth().padding(horizontal = 44.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text("继续观看", color = TvCinema.TextPrimary, fontSize = 18.sp, fontWeight = FontWeight.Bold)
                    }
                    Spacer(Modifier.height(4.dp))
                    LazyRow(
                        state = vm.homeContinueRowState,
                        contentPadding = PaddingValues(horizontal = 44.dp, vertical = 12.dp),
                        horizontalArrangement = Arrangement.spacedBy(16.dp),
                    ) {
                        itemsIndexed(history.take(10), key = { idx, h -> "tv_hist_${h.id}_${h.normKey}_$idx" }) { _, h ->
                            val progress = if (h.durationMs > 0L) (h.positionMs.toFloat() / h.durationMs.toFloat()).coerceIn(0.05f, 1f) else 0.2f
                            TvFocusCard(
                                onClick = { vm.openHistoryItem(h) },
                                style = TvFocusStyle.Poster,
                                cornerRadius = 14.dp,
                                scaleOnFocus = 1.05f,
                                idleBg = TvPosterCanvasBg,
                                modifier = Modifier.width(220.dp).height(124.dp),
                            ) {
                                TvPosterImage(
                                    posterUrl = vm.repo.buildPosterProxyUrl(h.vodPic),
                                    contentDescription = h.vodName,
                                    fallbackKind = PosterFallbackResolver.resolveForHistory(h, vm.findSiteByKey(h.siteKey)),
                                    contentScale = ContentScale.Crop,
                                    modifier = Modifier.fillMaxSize(),
                                )
                                Box(
                                    modifier = Modifier
                                        .fillMaxSize()
                                        .background(Brush.verticalGradient(listOf(Color(0x280B0F19), Color(0xEB0B0F19)))),
                                )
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
                                    Text(subText, color = TvCinema.AccentCyan, fontSize = 11.5.sp, maxLines = 1)
                                    Spacer(Modifier.height(6.dp))
                                    TvStreamProgressBar(progress = progress, height = 3.5.dp)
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
                        state = vm.homeFollowRowState,
                        contentPadding = PaddingValues(horizontal = 44.dp, vertical = 14.dp),
                        horizontalArrangement = Arrangement.spacedBy(16.dp),
                    ) {
                        itemsIndexed(follows.take(12), key = { idx, f -> "tv_follow_${f.normKey}_$idx" }) { _, f ->
                            Column(modifier = Modifier.width(146.dp)) {
                                TvFocusCard(
                                    onClick = { vm.openFollowedSeries(f) },
                                    style = TvFocusStyle.Poster,
                                    cornerRadius = 14.dp,
                                    scaleOnFocus = 1.05f,
                                    idleBg = TvPosterCanvasBg,
                                    modifier = Modifier.fillMaxWidth().aspectRatio(2f / 3f),
                                ) {
                                    TvPosterImage(
                                        posterUrl = vm.repo.buildPosterProxyUrl(f.poster),
                                        contentDescription = f.title,
                                        fallbackKind = PosterFallbackResolver.resolveForFollow(f, vm.findSiteByKey(f.lastBestSiteKey.orEmpty())),
                                        contentScale = ContentScale.Crop,
                                        modifier = Modifier.fillMaxSize(),
                                    )
                                    if (f.latestEpisodeCount > 0) {
                                        val badgeShape = RoundedCornerShape(6.dp)
                                        Box(
                                            modifier = Modifier
                                                .align(Alignment.TopEnd)
                                                .padding(7.dp)
                                                .clip(badgeShape)
                                                .then(
                                                    if (f.hasUnreadUpdate) {
                                                        Modifier.background(TvCinema.PrimaryCtaBrush)
                                                    } else {
                                                        Modifier
                                                            .background(Color(0xD612192A))
                                                            .border(0.8.dp, TvCinema.WarmBadgeBorder, badgeShape)
                                                    },
                                                )
                                                .padding(horizontal = 7.dp, vertical = 3.dp),
                                        ) {
                                            Text(
                                                text = "更新至第${f.latestEpisodeCount}集",
                                                color = if (f.hasUnreadUpdate) TvCinema.OnPrimaryCta else TvCinema.WarmBadgeText,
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
            val spotlightIsTopEntry = !hasTopFollowAlert && heroSlides.isEmpty()
            item(key = "spotlight_row") {
                LazyRow(
                    state = vm.homeSpotlightRowState,
                    contentPadding = PaddingValues(horizontal = 44.dp, vertical = 12.dp),
                    horizontalArrangement = Arrangement.spacedBy(16.dp),
                ) {
                    itemsIndexed(displayItems.take(10), key = { idx, item -> "wide_${item.siteKey}_${item.vodId}_$idx" }) { idx, item ->
                        val score = extractTvScore(item.vodScore, item.vodRemarks)
                        TvFocusCard(
                            onClick = { vm.openVodItem(item) },
                            onFocused = { vm.setFocusedPreview(item) },
                            style = TvFocusStyle.Poster,
                            cornerRadius = 14.dp,
                            scaleOnFocus = 1.055f,
                            idleBg = TvPosterCanvasBg,
                            modifier = Modifier
                                .width(204.dp)
                                .height(118.dp)
                                .then(if (spotlightIsTopEntry && idx == 0) Modifier.focusRequester(entryFocus) else Modifier)
                                .then(
                                    if (spotlightIsTopEntry) {
                                        Modifier.onPreviewKeyEvent { evt ->
                                            if (evt.type == KeyEventType.KeyDown && evt.key == Key.DirectionUp) {
                                                runCatching { topBarFocus.requestFocus(); true }.getOrDefault(false)
                                            } else {
                                                false
                                            }
                                        }
                                    } else {
                                        Modifier
                                    },
                                ),
                        ) { focused ->
                            TvPosterImage(
                                posterUrl = vm.repo.buildPosterProxyUrl(item.vodPic),
                                contentDescription = item.vodName,
                                fallbackKind = PosterFallbackResolver.resolveForVod(item, vm.findSiteByKey(item.siteKey)),
                                contentScale = ContentScale.Crop,
                                modifier = Modifier.fillMaxSize(),
                            )
                            Box(
                                modifier = Modifier
                                    .fillMaxSize()
                                    .background(
                                        Brush.verticalGradient(
                                            0.35f to Color.Transparent,
                                            1f to Color(0xE60B0F19),
                                        ),
                                    ),
                            )
                            if (score != null) {
                                Box(
                                    modifier = Modifier
                                        .align(Alignment.TopEnd)
                                        .padding(7.dp)
                                        .clip(RoundedCornerShape(6.dp))
                                        .background(Color(0xD91E161C))
                                        .border(0.75.dp, TvCinema.WarmBadgeBorder, RoundedCornerShape(6.dp))
                                        .padding(horizontal = 6.dp, vertical = 2.dp),
                                ) {
                                    Text("★ $score", color = TvCinema.WarmBadgeText, fontSize = 10.5.sp, fontWeight = FontWeight.Bold)
                                }
                            }
                            Text(
                                text = item.vodName,
                                color = if (focused) TvCinema.TextPrimary else TvCinema.TextPrimary.copy(alpha = 0.92f),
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
                    state = vm.homeCategoriesRowState,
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
                        fallbackKind = PosterFallbackResolver.resolveForVod(vod, vm.findSiteByKey(vod.siteKey)),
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
}

private val TvCoverflowEase = CubicBezierEasing(0.22f, 1f, 0.36f, 1f)

@Composable
private fun TvCoverflowHeroStage(
    slides: List<VodItem>,
    activeIndex: Int,
    entranceActive: Boolean,
    vm: TvViewModel,
    sub: com.auv.core.TvBoxSubscription?,
    onStep: (Int) -> Unit,
    onSelectIndex: (Int) -> Unit,
    onSelectCenter: (VodItem) -> Unit,
    modifier: Modifier = Modifier,
) {
    val density = LocalDensity.current
    val cardW = 194.dp
    val cardH = 291.dp
    val cardHPx = with(density) { cardH.toPx() }
    val dpToPx = density.density
    var stageFocused by remember { mutableStateOf(false) }

    // Single continuous float position — drives ALL 7 cards inside Draw-phase `graphicsLayer` with ZERO recomposition!
    val carouselPos = remember(slides.size) { Animatable(activeIndex.toFloat()) }
    LaunchedEffect(activeIndex, slides.size) {
        if (slides.isEmpty()) return@LaunchedEffect
        val targetPos = CoverflowMath.shortestTargetPosition(
            currentPosition = carouselPos.value,
            targetIndex = activeIndex,
            total = slides.size,
        )
        if (kotlin.math.abs(targetPos - carouselPos.value) > 0.0005f) {
            carouselPos.animateTo(
                targetValue = targetPos,
                animationSpec = tween(durationMillis = 420, easing = TvCoverflowEase),
            )
        }
    }

    val centerFocusScale by animateFloatAsState(
        targetValue = if (stageFocused) 1.038f else 1f,
        animationSpec = tween(durationMillis = 180, easing = TvCoverflowEase),
        label = "tvCfFocusScale",
    )

    Box(
        modifier = modifier
            .fillMaxWidth()
            .height(326.dp)
            .onFocusChanged { stageFocused = it.isFocused }
            .focusable()
            .onPreviewKeyEvent { evt ->
                if (evt.type != KeyEventType.KeyDown) return@onPreviewKeyEvent false
                when (evt.key) {
                    Key.DirectionLeft -> {
                        if (slides.size > 1) {
                            onStep(-1)
                            true
                        } else {
                            false
                        }
                    }
                    Key.DirectionRight -> {
                        if (slides.size > 1) {
                            onStep(1)
                            true
                        } else {
                            false
                        }
                    }
                    Key.DirectionCenter, Key.Enter -> {
                        slides.getOrNull(activeIndex)?.let { onSelectCenter(it) }
                        true
                    }
                    else -> false
                }
            }
            .drawBehind {
                // Lightweight GPU radial floor shadow beneath the center hero card (replaces slow CPU 3D shadow hulls)
                val cx = size.width * 0.5f
                val cy = size.height * 0.88f
                drawOval(
                    brush = Brush.radialGradient(
                        0.0f to Color(0x7802050C),
                        0.55f to Color(0x3002050C),
                        1.0f to Color.Transparent,
                        center = Offset(cx, cy),
                        radius = 190.dp.toPx(),
                    ),
                    topLeft = Offset(cx - 190.dp.toPx(), cy - 34.dp.toPx()),
                    size = Size(380.dp.toPx(), 68.dp.toPx()),
                )
            },
        contentAlignment = Alignment.Center,
    ) {
        val cardShape = remember { RoundedCornerShape(18.dp) }
        val captionScrimBrush = remember {
            Brush.verticalGradient(
                0f to Color.Transparent,
                0.38f to Color(0x8C060A12),
                0.86f to Color(0xEB060A12),
                1f to Color(0xF8060A12),
            )
        }

        slides.forEachIndexed { idx, slide ->
            val targetDiscreteOffset = CoverflowMath.circularOffset(idx, activeIndex, slides.size)
            val targetSlotPose = CoverflowMath.resolveSlotPose(
                offset = targetDiscreteOffset,
                fiveCardMode = true,
                spreadX1Dp = 172f,
                spreadX2Dp = 308f,
            )
            val isTargetCenter = targetDiscreteOffset == 0
            val slotZIndex = (5f - kotlin.math.abs(targetDiscreteOffset).toFloat()).coerceAtLeast(1f)

            val initialPose = remember(idx) { targetSlotPose }
            val entranceProgress = remember(idx) { Animatable(if (entranceActive && initialPose.visible) 0f else 1f) }
            LaunchedEffect(entranceActive) {
                if (!entranceActive) {
                    entranceProgress.snapTo(1f)
                } else if (initialPose.visible && entranceProgress.value < 1f) {
                    entranceProgress.animateTo(
                        targetValue = 1f,
                        animationSpec = tween(
                            durationMillis = CoverflowMath.ENTRANCE_DURATION_MS,
                            delayMillis = initialPose.entryDelayMs,
                            easing = TvCoverflowEase,
                        ),
                    )
                }
            }

            val slideUrl = remember(slide.vodPic) { vm.repo.buildPosterProxyUrl(slide.vodPic) }
            val slideFallbackKind = remember(slide.siteKey, slide.vodId, slide.siteName, slide.vodRemarks, sub) {
                PosterFallbackResolver.resolveForVod(slide, vm.findSiteByKey(slide.siteKey))
            }
            val score = remember(slide.vodScore, slide.vodRemarks) {
                extractTvScore(slide.vodScore, slide.vodRemarks)
            }
            val cleanRemark = remember(slide.vodRemarks, score) {
                CoverflowMath.cleanCaptionRemark(slide.vodRemarks, score)
            }

            Box(
                modifier = Modifier
                    .zIndex(slotZIndex)
                    .width(cardW)
                    .height(cardH)
                    .graphicsLayer {
                        val fracOff = CoverflowMath.circularFractionalOffset(
                            index = idx,
                            activePosition = carouselPos.value,
                            total = slides.size,
                        )
                        val contPose = CoverflowMath.resolveContinuousPose(
                            fractionalOffset = fracOff,
                            fiveCardMode = true,
                            spreadX1Dp = 172f,
                            spreadX2Dp = 308f,
                        )
                        val frame = CoverflowMath.evaluateEntranceFrame(
                            baseTxPx = contPose.translationXDp * dpToPx,
                            baseTyPx = contPose.translationYDp * dpToPx,
                            baseScale = contPose.scale,
                            baseRotationYDeg = contPose.rotationYDeg,
                            baseHingeRollDeg = contPose.hingeRollDeg,
                            baseAlpha = contPose.alpha,
                            cardHeightPx = cardHPx,
                            easedProgress = entranceProgress.value,
                        )
                        val focusBoost = if (kotlin.math.abs(fracOff) < 0.45f) {
                            1f + (centerFocusScale - 1f) * (1f - kotlin.math.abs(fracOff) / 0.45f)
                        } else {
                            1f
                        }
                        translationX = frame.translationXPx
                        translationY = frame.translationYPx
                        scaleX = frame.scale * focusBoost
                        scaleY = frame.scale * focusBoost
                        rotationX = frame.rotationXDeg
                        rotationY = frame.rotationYDeg
                        rotationZ = frame.rotationZDeg
                        alpha = frame.alpha
                        cameraDistance = 16f * dpToPx
                    }
                    .clip(cardShape)
                    .background(TvPosterCanvasBg)
                    .clickable(
                        enabled = kotlin.math.abs(targetDiscreteOffset) <= 2,
                        interactionSource = remember { MutableInteractionSource() },
                        indication = null,
                    ) {
                        if (isTargetCenter) onSelectCenter(slide) else onSelectIndex(idx)
                    },
            ) {
                TvPosterImage(
                    posterUrl = slideUrl,
                    contentDescription = slide.vodName,
                    fallbackKind = slideFallbackKind,
                    contentScale = ContentScale.Crop,
                    maxWidthPx = 420,
                    maxHeightPx = 630,
                    modifier = Modifier
                        .fillMaxSize()
                        .drawWithContent {
                            drawContent()
                            val fracOff = CoverflowMath.circularFractionalOffset(
                                index = idx,
                                activePosition = carouselPos.value,
                                total = slides.size,
                            )
                            val dim = CoverflowMath.resolveContinuousPose(
                                fractionalOffset = fracOff,
                                fiveCardMode = true,
                                spreadX1Dp = 172f,
                                spreadX2Dp = 308f,
                            ).dimOverlayAlpha
                            if (dim > 0.005f) {
                                drawRect(Color.Black, alpha = dim)
                            }
                        },
                )

                Column(
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .fillMaxWidth()
                        .graphicsLayer {
                            val fracOff = CoverflowMath.circularFractionalOffset(
                                index = idx,
                                activePosition = carouselPos.value,
                                total = slides.size,
                            )
                            alpha = (1f - (kotlin.math.abs(fracOff) / 0.50f)).coerceIn(0f, 1f)
                        }
                        .background(captionScrimBrush)
                        .padding(start = 14.dp, end = 14.dp, top = 44.dp, bottom = 14.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Text(
                        text = slide.vodName,
                        color = Color.White,
                        fontSize = 17.5.sp,
                        fontWeight = FontWeight.ExtraBold,
                        lineHeight = 22.sp,
                        textAlign = TextAlign.Center,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                    )
                    if (score != null || cleanRemark.isNotBlank()) {
                        Spacer(Modifier.height(4.dp))
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(5.dp),
                        ) {
                            if (score != null) {
                                Text(
                                    text = "★ $score",
                                    color = Color(0xFFFFB56B),
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight.Bold,
                                )
                            }
                            if (score != null && cleanRemark.isNotBlank()) {
                                Text("·", color = Color(0x7AE2E8F0), fontSize = 12.sp)
                            }
                            if (cleanRemark.isNotBlank()) {
                                Text(
                                    text = cleanRemark,
                                    color = Color(0xD6E2E8F0),
                                    fontSize = 12.sp,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                    }
                }

                Box(
                    modifier = Modifier
                        .matchParentSize()
                        .border(
                            width = if (isTargetCenter && stageFocused) 2.dp else 1.dp,
                            color = when {
                                isTargetCenter && stageFocused -> TvCinema.AccentCyan
                                isTargetCenter -> Color(0x5294E2FF)
                                else -> Color(0x22FFFFFF)
                            },
                            shape = cardShape,
                        ),
                )
            }
        }
    }
}

@Composable
internal fun TvCategoryPill(
    label: String,
    selected: Boolean,
    onClick: () -> Unit,
) {
    TvFocusCard(
        onClick = onClick,
        cornerRadius = 999.dp,
        scaleOnFocus = 1.06f,
        selected = selected,
        idleBg = TvCinema.GlassSubtle,
    ) { focused ->
        Text(
            text = label,
            color = when {
                selected -> TvCinema.AccentCyan
                focused -> TvCinema.TextPrimary
                else -> TvCinema.TextSecondary
            },
            fontSize = 13.5.sp,
            fontWeight = if (selected || focused) FontWeight.Bold else FontWeight.Medium,
            modifier = Modifier.padding(horizontal = 18.dp, vertical = 8.dp),
        )
    }
}

@Composable
internal fun TvPosterTile(
    item: VodItem,
    posterUrl: String,
    fallbackKind: PosterFallbackKind = PosterFallbackResolver.resolveForVod(item),
    onFocus: () -> Unit,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    showSiteBadge: Boolean = false,
) {
    val score = remember(item) { extractTvScore(item.vodScore, item.vodRemarks) }
    val siteBadgeLabel = remember(item.siteName, item.siteKey, showSiteBadge) {
        if (!showSiteBadge) {
            null
        } else {
            cleanSiteDisplayName(item.siteName.ifBlank { item.siteKey }, compact = true)
                .takeIf { it.isNotBlank() }
        }
    }
    Column(modifier = modifier) {
        TvFocusCard(
            onClick = onClick,
            onFocused = onFocus,
            style = TvFocusStyle.Poster,
            cornerRadius = 14.dp,
            scaleOnFocus = 1.05f,
            idleBg = TvPosterCanvasBg,
            modifier = Modifier
                .fillMaxWidth()
                .aspectRatio(2f / 3f),
        ) {
            TvPosterImage(
                posterUrl = posterUrl,
                contentDescription = item.vodName,
                fallbackKind = fallbackKind,
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize(),
            )
            if (siteBadgeLabel != null) {
                Box(
                    modifier = Modifier
                        .align(Alignment.TopStart)
                        .padding(7.dp)
                        .widthIn(max = 104.dp)
                        .clip(RoundedCornerShape(6.dp))
                        .background(Color(0xD90B0F19))
                        .border(0.75.dp, TvCinema.AccentCyanBorder, RoundedCornerShape(6.dp))
                        .padding(horizontal = 7.dp, vertical = 2.5.dp),
                ) {
                    Text(
                        text = siteBadgeLabel,
                        color = TvCinema.AccentCyan,
                        fontSize = 10.5.sp,
                        fontWeight = FontWeight.Bold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
            if (score != null) {
                Row(
                    modifier = Modifier
                        .align(Alignment.TopEnd)
                        .padding(7.dp)
                        .clip(RoundedCornerShape(6.dp))
                        .background(Color(0xD91E161C))
                        .border(0.75.dp, TvCinema.WarmBadgeBorder, RoundedCornerShape(6.dp))
                        .padding(horizontal = 6.dp, vertical = 2.5.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(Icons.Rounded.Star, null, tint = TvCinema.WarmBadgeText, modifier = Modifier.size(10.5.dp))
                    Spacer(Modifier.width(2.dp))
                    Text(score, color = TvCinema.WarmBadgeText, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                }
            }
            item.vodRemarks?.takeIf { it.isNotBlank() }?.let { rem ->
                Box(
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .fillMaxWidth()
                        .background(Brush.verticalGradient(listOf(Color.Transparent, Color(0xE60B0F19))))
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
    var livePlayerViewRef by remember { mutableStateOf<PlayerView?>(null) }
    val liveLifecycleOwner = LocalLifecycleOwner.current
    val liveResolutionBadge = remember(pState.videoWidth, pState.videoHeight) {
        AuvMediaPlayer.formatVideoResolutionBadge(pState.videoWidth, pState.videoHeight)
    }

    DisposableEffect(liveLifecycleOwner, player) {
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_STOP -> {
                    player.onAppBackgrounded(inPictureInPicture = false)
                    livePlayerViewRef?.onPause()
                }
                Lifecycle.Event.ON_START -> {
                    livePlayerViewRef?.onResume()
                    player.onAppForegrounded()
                }
                else -> {}
            }
        }
        liveLifecycleOwner.lifecycle.addObserver(observer)
        onDispose { liveLifecycleOwner.lifecycle.removeObserver(observer) }
    }

    val currentGroup = groups.getOrNull(groupIdx)
    val currentChannel = currentGroup?.channels?.getOrNull(channelIdx)
    var triedLinesForChannel by remember(currentChannel?.id) { mutableIntStateOf(0) }
    var activeOpenToken by remember { mutableStateOf(-1L) }
    var trackedLivePlayToken by remember { mutableLongStateOf(-1L) }
    var trackedLiveFailToken by remember { mutableLongStateOf(-1L) }

    LaunchedEffect(drawerVisible, sources.size) {
        if (!drawerVisible && sources.isNotEmpty()) {
            runCatching { liveStageFocus.requestFocus() }
        }
    }

    LaunchedEffect(pState.isPlaying, pState.videoWidth, activeOpenToken) {
        if ((pState.isPlaying || pState.videoWidth > 0) && activeOpenToken > 0L && trackedLivePlayToken != activeOpenToken) {
            trackedLivePlayToken = activeOpenToken
            val lineUrl = currentChannel?.lines?.getOrNull(lineIdx)?.url
                ?: currentChannel?.lines?.firstOrNull()?.url
            AuvAnalytics.track(
                "live_channel_played",
                mapOf("stream_kind" to AuvAnalytics.classifyLiveStreamKind(lineUrl)),
            )
        }
    }

    LaunchedEffect(pState.errorMessage, pState.errorOpenToken, currentChannel?.id, lineIdx) {
        val ch = currentChannel ?: return@LaunchedEffect
        val errMsg = pState.errorMessage
        if (errMsg != null && pState.errorOpenToken == activeOpenToken) {
            if (activeOpenToken > 0L && trackedLiveFailToken != activeOpenToken) {
                trackedLiveFailToken = activeOpenToken
                val lineUrl = ch.lines.getOrNull(lineIdx)?.url ?: ch.lines.firstOrNull()?.url
                AuvAnalytics.track(
                    "live_channel_failed",
                    mapOf(
                        "stream_kind" to AuvAnalytics.classifyLiveStreamKind(lineUrl),
                        "error_kind" to AuvAnalytics.classifyErrorKind(errMsg),
                    ),
                )
            }
            if (ch.lines.size > 1 && triedLinesForChannel + 1 < ch.lines.size) {
                triedLinesForChannel += 1
                vm.stepLiveLine(1)
            }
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
        activeOpenToken = player.prepareForSwitch()
        vm.repo.ensureProxyStarted()
        activeOpenToken = player.open(
            url = vm.repo.buildLiveProxyUrl(line.url, line.ua, line.referer),
            startPositionMs = 0L,
            isLive = true,
            fallbackDirectUrl = line.url,
            ua = line.ua,
            referer = line.referer,
        )
    }

    LaunchedEffect(infoVisible, currentChannel) {
        if (infoVisible) {
            delay(4000)
            infoVisible = false
        }
    }

    if (sources.isEmpty() && !loading) {
        Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            TvCinemaAmbientBackdrop(modifier = Modifier.fillMaxSize())
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                Icon(Icons.Rounded.LiveTv, null, tint = TvCinema.AccentCyan, modifier = Modifier.size(56.dp))
                Spacer(Modifier.height(14.dp))
                Text("暂未配置电视直播源", color = TvCinema.TextPrimary, fontSize = 24.sp, fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(8.dp))
                Text("前往「设置」关联其他设备同步或手机扫码推送，即刻同步直播频道", color = TvCinema.TextMuted, fontSize = 15.sp)
                Spacer(Modifier.height(22.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                    TvFocusCard(
                        onClick = { vm.selectTab(TvTab.SETTINGS) },
                        style = TvFocusStyle.PrimaryCta,
                        cornerRadius = 999.dp,
                    ) {
                        Text(
                            "前往同步配置",
                            color = TvCinema.OnPrimaryCta,
                            fontWeight = FontWeight.Bold,
                            modifier = Modifier.padding(horizontal = 24.dp, vertical = 12.dp),
                        )
                    }
                    TvFocusCard(onClick = onExitLive, cornerRadius = 999.dp) { focused ->
                        Text(
                            "返回首页",
                            color = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                            fontWeight = FontWeight.Medium,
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
                }.also { livePlayerViewRef = it }
            },
            update = { pv ->
                if (pv.player !== player.exoPlayer) pv.player = player.exoPlayer
                livePlayerViewRef = pv
            },
            modifier = Modifier.fillMaxSize(),
        )

        if (loading || pState.isBuffering) {
            CircularProgressIndicator(
                color = TvCinema.AccentCyan,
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
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        Text(
                            "${"%03d".format(channelIdx + 1)}  ${currentChannel.name}",
                            color = TvCinema.TextPrimary,
                            fontSize = 20.sp,
                            fontWeight = FontWeight.Bold,
                        )
                        liveResolutionBadge?.let { resLabel ->
                            Box(
                                modifier = Modifier
                                    .clip(RoundedCornerShape(6.dp))
                                    .background(TvCinema.WarmBadgeBg)
                                    .border(0.8.dp, TvCinema.WarmBadgeBorder, RoundedCornerShape(6.dp))
                                    .padding(horizontal = 8.dp, vertical = 2.dp),
                            ) {
                                Text(resLabel, color = TvCinema.WarmBadgeText, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                            }
                        }
                    }
                    Text(
                        "线路 ${lineIdx + 1}/${currentChannel.lines.size.coerceAtLeast(1)}  ·  上下换台  ·  左键/确认 频道表  ·  右键 切线路",
                        color = TvCinema.TextSecondary,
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
                        Brush.horizontalGradient(listOf(Color(0xF20B0F19), Color(0xDC0B0F19), Color.Transparent)),
                    )
                    .padding(horizontal = 24.dp, vertical = 28.dp),
                horizontalArrangement = Arrangement.spacedBy(16.dp),
            ) {
                LazyColumn(modifier = Modifier.width(164.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    itemsIndexed(groups) { gIdx, grp ->
                        val isGroupSel = gIdx == groupIdx
                        TvFocusCard(
                            onClick = { vm.selectLiveChannel(gIdx, 0) },
                            selected = isGroupSel,
                            cornerRadius = 10.dp,
                            scaleOnFocus = 1.03f,
                            idleBg = Color.Transparent,
                            showIdleBorder = false,
                            modifier = Modifier.fillMaxWidth(),
                        ) { focused ->
                            Text(
                                grp.name,
                                color = if (focused || isGroupSel) TvCinema.AccentCyan else TvCinema.TextSecondary,
                                fontSize = 15.sp,
                                fontWeight = if (focused || isGroupSel) FontWeight.Bold else FontWeight.Medium,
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
                        val isChSel = cIdx == channelIdx
                        TvFocusCard(
                            onClick = {
                                vm.selectLiveChannel(groupIdx, cIdx)
                                drawerVisible = false
                            },
                            selected = isChSel,
                            cornerRadius = 10.dp,
                            scaleOnFocus = 1.03f,
                            idleBg = Color.Transparent,
                            showIdleBorder = false,
                            modifier = Modifier.fillMaxWidth(),
                        ) { focused ->
                            Row(
                                modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    "%03d".format(cIdx + 1),
                                    color = if (focused || isChSel) TvCinema.AccentCyan else TvCinema.TextMuted,
                                    fontFamily = FontFamily.Monospace,
                                    fontSize = 13.5.sp,
                                )
                                Spacer(Modifier.width(10.dp))
                                Text(
                                    ch.name,
                                    color = if (focused || isChSel) TvCinema.TextPrimary else TvCinema.TextSecondary,
                                    fontSize = 15.sp,
                                    fontWeight = if (focused || isChSel) FontWeight.Bold else FontWeight.Normal,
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
    val selectionTick by vm.detailSelectionTick.collectAsState()

    val detailKey = remember(detail?.siteKey, detail?.vodId) {
        "${detail?.siteKey.orEmpty()}::${detail?.vodId.orEmpty()}"
    }
    val savedSelection = remember(detailKey, selectionTick) { vm.getDetailSelection(detailKey) }
    var lineIdx by remember(detailKey, selectionTick) { mutableIntStateOf(savedSelection.lineIdx) }
    var userManuallyPickedLine by remember(detailKey, selectionTick) { mutableStateOf(savedSelection.manual) }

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
            vm.setDetailSelectedLine(detailKey, bestAlive.key, false)
        } else if (lineProbes[lineIdx]?.alive == false) {
            val firstNotDead = det.playLines.indices.firstOrNull { lineProbes[it]?.alive != false }
            if (firstNotDead != null) {
                lineIdx = firstNotDead
                vm.setDetailSelectedLine(detailKey, firstNotDead, false)
            }
        }
    }

    Box(modifier = Modifier.fillMaxSize()) {
        TvCinemaAmbientBackdrop(modifier = Modifier.fillMaxSize())
        if (loading) {
            CircularProgressIndicator(color = TvCinema.AccentCyan, modifier = Modifier.align(Alignment.Center))
        } else if (error != null || detail == null) {
            Column(modifier = Modifier.align(Alignment.Center), horizontalAlignment = Alignment.CenterHorizontally) {
                Text(error ?: "详情加载失败", color = TvCinema.Danger, fontSize = 18.sp)
                Spacer(Modifier.height(16.dp))
                TvFocusCard(onClick = onBack, cornerRadius = 999.dp) { focused ->
                    Text(
                        "返回",
                        color = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                        modifier = Modifier.padding(horizontal = 24.dp, vertical = 10.dp),
                    )
                }
            }
        } else {
            val det: VodDetail = detail!!
            val posterUrl = vm.repo.buildPosterProxyUrl(det.vodPic)
            val detailFallbackKind = remember(det.siteKey, det.vodId, det.siteName, det.playLines) {
                PosterFallbackResolver.resolveForDetail(det, vm.findSiteByKey(det.siteKey))
            }
            val ambient = Color(AmbientPalette.fallbackColorInt("${det.vodId}:${det.vodName}"))
            val safeLineIdx = lineIdx.coerceIn(0, (det.playLines.size - 1).coerceAtLeast(0))
            val normTitle = remember(det.vodName) { vm.repo.normalizeTitle(det.vodName) }
            val isFollowed = remember(follows, normTitle) {
                follows.any { !it.deleted && it.normKey == normTitle }
            }

            TvDetailStageContent(
                vm = vm,
                det = det,
                titleHint = titleHint,
                detailKey = detailKey,
                safeLineIdx = safeLineIdx,
                savedSelection = savedSelection,
                lineProbes = lineProbes,
                lineProbing = lineProbing,
                isFollowed = isFollowed,
                onSelectLine = { idx ->
                    userManuallyPickedLine = true
                    lineIdx = idx
                    vm.setDetailSelectedLine(detailKey, idx, true)
                },
                onBack = onBack,
            )
        }
    }
}

@Composable
private fun TvDetailStageContent(
    vm: TvViewModel,
    det: VodDetail,
    titleHint: String,
    detailKey: String,
    safeLineIdx: Int,
    savedSelection: TvViewModel.DetailSelection,
    lineProbes: Map<Int, StreamProbeResult>,
    lineProbing: Boolean,
    isFollowed: Boolean,
    onSelectLine: (Int) -> Unit,
    onBack: () -> Unit,
) {
    val posterUrl = vm.repo.buildPosterProxyUrl(det.vodPic)
    val detailFallbackKind = remember(det.siteKey, det.vodId, det.siteName, det.playLines) {
        PosterFallbackResolver.resolveForDetail(det, vm.findSiteByKey(det.siteKey))
    }
    val context = LocalContext.current
    val fallbackSeed = remember(det.vodId, det.vodName) { "${det.vodId}:${det.vodName}" }
    var detailBackdrop by remember(posterUrl, fallbackSeed) {
        mutableStateOf(
            TvPreblurredBackdropCache.peek(
                if (posterUrl.trim().isNotEmpty()) posterUrl.trim() else "seed::$fallbackSeed",
            ),
        )
    }
    LaunchedEffect(posterUrl, fallbackSeed) {
        detailBackdrop = TvPreblurredBackdropCache.loadOrCreate(context, posterUrl, fallbackSeed)
    }
    val ambient = detailBackdrop?.ambientColor ?: Color(AmbientPalette.fallbackColorInt(fallbackSeed))

    detailBackdrop?.blurredBitmap?.let { blurredBmp ->
        Image(
            bitmap = blurredBmp,
            contentDescription = null,
            contentScale = ContentScale.Crop,
            modifier = Modifier.fillMaxSize().alpha(0.36f),
        )
    }
    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(
                Brush.verticalGradient(
                    0f to ambient.copy(alpha = 0.45f),
                    0.45f to Color(0xE20B0F19),
                    1f to TvCinema.BgCanvas,
                ),
            ),
    )

    Column(modifier = Modifier.fillMaxSize().padding(horizontal = 48.dp, vertical = 34.dp)) {
        TvDetailHeroHeader(
            det = det,
            titleHint = titleHint,
            posterUrl = posterUrl,
            fallbackKind = detailFallbackKind,
            safeLineIdx = safeLineIdx,
            savedSelection = savedSelection,
            isFollowed = isFollowed,
            onPlay = { playIdx -> vm.openPlayer(det, safeLineIdx, playIdx) },
            onToggleFollow = { vm.toggleFollow(det) },
            onBack = onBack,
        )
        Spacer(Modifier.height(18.dp))
        TvDetailLinesAndEpisodes(
            vm = vm,
            det = det,
            detailKey = detailKey,
            safeLineIdx = safeLineIdx,
            savedSelection = savedSelection,
            lineProbes = lineProbes,
            lineProbing = lineProbing,
            onSelectLine = onSelectLine,
            modifier = Modifier.weight(1f),
        )
    }
}

@Composable
private fun TvDetailHeroHeader(
    det: VodDetail,
    titleHint: String,
    posterUrl: String,
    fallbackKind: PosterFallbackKind,
    safeLineIdx: Int,
    savedSelection: TvViewModel.DetailSelection,
    isFollowed: Boolean,
    onPlay: (Int) -> Unit,
    onToggleFollow: () -> Unit,
    onBack: () -> Unit,
) {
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
            TvPosterImage(
                posterUrl = posterUrl,
                contentDescription = det.vodName,
                fallbackKind = fallbackKind,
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
            val scoreStr = det.vodScore?.takeIf { it.isNotBlank() && it != "0" && it != "0.0" }
            val metaLine = listOfNotNull(
                det.vodYear?.takeIf { it.isNotBlank() },
                det.vodArea?.takeIf { it.isNotBlank() },
                det.siteName.takeIf { it.isNotBlank() },
            ).joinToString("  ·  ")
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                if (scoreStr != null) {
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background(TvCinema.WarmBadgeBg)
                            .border(0.8.dp, TvCinema.WarmBadgeBorder, RoundedCornerShape(999.dp))
                            .padding(horizontal = 9.dp, vertical = 2.dp),
                    ) {
                        Text("★ $scoreStr", color = TvCinema.WarmBadgeText, fontSize = 13.sp, fontWeight = FontWeight.Bold)
                    }
                }
                if (metaLine.isNotEmpty()) {
                    Text(metaLine, color = TvCinema.TextSecondary, fontSize = 15.sp, fontWeight = FontWeight.Medium)
                }
            }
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
                val activeSelectedEpIdx = savedSelection.episodeIdx
                    ?.takeIf { savedSelection.lineIdx == safeLineIdx && it in firstEps.indices }
                if (firstEps.isNotEmpty()) {
                    val playIdx = activeSelectedEpIdx ?: 0
                    val playPrefix = if (activeSelectedEpIdx != null) "继续播放" else "立即播放"
                    TvFocusCard(
                        onClick = { onPlay(playIdx) },
                        style = TvFocusStyle.PrimaryCta,
                        cornerRadius = 999.dp,
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 24.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Icon(Icons.Rounded.PlayArrow, null, tint = TvCinema.OnPrimaryCta, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(6.dp))
                            Text("$playPrefix · ${firstEps[playIdx].name}", color = TvCinema.OnPrimaryCta, fontWeight = FontWeight.Bold, fontSize = 15.sp)
                        }
                    }
                }
                TvCinemaFollowButton(isFollowed = isFollowed, onClick = onToggleFollow)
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

@Composable
private fun TvDetailLinesAndEpisodes(
    vm: TvViewModel,
    det: VodDetail,
    detailKey: String,
    safeLineIdx: Int,
    savedSelection: TvViewModel.DetailSelection,
    lineProbes: Map<Int, StreamProbeResult>,
    lineProbing: Boolean,
    onSelectLine: (Int) -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(modifier = modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("播放线路", color = TvCinema.TextSecondary, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
            if (lineProbing) {
                Text("测速中...", color = TvCinema.AccentCyan, fontSize = 12.5.sp)
            }
        }
        Spacer(Modifier.height(8.dp))

        LazyRow(
            contentPadding = PaddingValues(horizontal = 6.dp, vertical = 8.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            itemsIndexed(det.playLines) { idx, line ->
                val probe = lineProbes[idx]
                val isDead = AuvMediaPlayer.shouldShowLineUnavailable(probe)
                val label = AuvMediaPlayer.formatLinePillLabel(
                    lineName = line.name,
                    probe = probe,
                    isProbing = lineProbing,
                )
                Box(modifier = Modifier.alpha(if (isDead) 0.55f else 1f)) {
                    TvCategoryPill(label, idx == safeLineIdx) { onSelectLine(idx) }
                }
            }
        }

        Spacer(Modifier.height(14.dp))

        val eps = det.playLines.getOrNull(safeLineIdx)?.episodes.orEmpty()
        val epRows = eps.chunked(6)
        LazyColumn(
            state = vm.getDetailEpisodeListState("$detailKey::$safeLineIdx"),
            contentPadding = PaddingValues(horizontal = 6.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(10.dp),
            modifier = Modifier.weight(1f),
        ) {
            itemsIndexed(epRows) { rowIdx, chunk ->
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxWidth()) {
                    chunk.forEachIndexed { colIdx, ep ->
                        val epIdx = rowIdx * 6 + colIdx
                        val isSelectedEp =
                            savedSelection.episodeIdx != null &&
                                savedSelection.lineIdx == safeLineIdx &&
                                epIdx == savedSelection.episodeIdx
                        TvFocusCard(
                            onClick = { vm.openPlayer(det, safeLineIdx, epIdx) },
                            cornerRadius = 11.dp,
                            modifier = Modifier
                                .weight(1f)
                                .then(
                                    if (isSelectedEp) {
                                        Modifier.border(1.4.dp, TvCinema.AccentCyan, RoundedCornerShape(11.dp))
                                    } else {
                                        Modifier
                                    },
                                ),
                        ) { focused ->
                            Column(
                                modifier = Modifier.fillMaxWidth().padding(vertical = 12.dp, horizontal = 10.dp),
                                horizontalAlignment = Alignment.CenterHorizontally,
                            ) {
                                Text(
                                    ep.name,
                                    color = if (focused || isSelectedEp) TvCinema.AccentCyan else TvCinema.TextPrimary,
                                    fontSize = 14.sp,
                                    fontWeight = if (focused || isSelectedEp) FontWeight.Bold else FontWeight.Medium,
                                    maxLines = 1,
                                )
                                ep.subLabel?.takeIf { it.isNotBlank() }?.let {
                                    Text(it, color = TvCinema.WarmBadgeText, fontSize = 11.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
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

@Composable
private fun TvSearchStage(
    vm: TvViewModel,
    topBarFocus: FocusRequester,
    entryFocus: FocusRequester,
) {
    val sub by vm.subscription.collectAsState()
    val query by vm.searchQuery.collectAsState()
    val results by vm.searchResults.collectAsState()
    val searchHistory by vm.searchHistory.collectAsState()
    val suggestions by vm.searchSuggestions.collectAsState()
    val hotKeywords by vm.hotSearchTerms.collectAsState()
    val hotLoading by vm.hotSearchLoading.collectAsState()
    val searchEnteredByJump by vm.searchEnteredByJump.collectAsState()
    val siteFilter by vm.searchSiteFilter.collectAsState()
    val progress by vm.searchProgress.collectAsState()
    val loading by vm.searchLoading.collectAsState()
    var input by remember(query) { mutableStateOf(query) }
    val hasSubscription = !sub?.sites.isNullOrEmpty()

    LaunchedEffect(Unit) {
        vm.refreshHotSearch(forceRefresh = false)
    }

    val siteOptions = remember(results) { SearchSiteCandidatePlanner.computeSiteHitCounts(results) }
    val effectiveFilter = remember(siteFilter, siteOptions) {
        if (siteFilter == SearchSiteCandidatePlanner.ALL_SITES_KEY ||
            siteOptions.any { it.siteKey == siteFilter }
        ) {
            siteFilter
        } else {
            SearchSiteCandidatePlanner.ALL_SITES_KEY
        }
    }
    val filteredResults = remember(results, effectiveFilter) {
        SearchSiteCandidatePlanner.filterResultsBySite(results, effectiveFilter)
    }

    BackHandler(
        enabled = effectiveFilter != SearchSiteCandidatePlanner.ALL_SITES_KEY ||
            (!searchEnteredByJump && (results.isNotEmpty() || query.isNotBlank() || loading)),
    ) {
        if (effectiveFilter != SearchSiteCandidatePlanner.ALL_SITES_KEY) {
            vm.selectSearchSiteFilter(SearchSiteCandidatePlanner.ALL_SITES_KEY)
        } else {
            input = ""
            vm.clearSearch()
        }
    }

    if (!hasSubscription) {
        TvSearchNoSubscriptionState(
            topBarFocus = topBarFocus,
            entryFocus = entryFocus,
            onOpenSettings = { vm.selectTab(TvTab.SETTINGS) },
        )
        return
    }

    Column(modifier = Modifier.fillMaxSize().padding(top = 86.dp)) {
        TvSearchInputHeader(
            input = input,
            canGoBack = searchEnteredByJump,
            topBarFocus = topBarFocus,
            entryFocus = entryFocus,
            onBack = { vm.navigateBackTab() },
            onInputChange = {
                input = it
                vm.updateSearchSuggestions(it)
            },
            onSubmit = {
                vm.clearSearchSuggestions()
                vm.searchVod(input)
            },
        )
        Spacer(Modifier.height(10.dp))

        if (suggestions.isNotEmpty() && input.isNotBlank() && input.trim() != query.trim()) {
            LazyRow(
                contentPadding = PaddingValues(horizontal = 44.dp, vertical = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                itemsIndexed(suggestions, key = { idx, item -> "tv_suggest_${item.keyword}_$idx" }) { _, item ->
                    val label = if (item.tag.isNotBlank()) "${item.keyword} · ${item.tag}" else item.keyword
                    TvCategoryPill(label = label, selected = false) {
                        input = item.keyword
                        vm.clearSearchSuggestions()
                        vm.searchVod(item.keyword)
                    }
                }
            }
            Spacer(Modifier.height(6.dp))
        }

        if (results.isNotEmpty()) {
            TvSearchResultsSection(
                vm = vm,
                results = results,
                filteredResults = filteredResults,
                siteOptions = siteOptions,
                effectiveFilter = effectiveFilter,
                loading = loading,
                progress = progress,
                modifier = Modifier.weight(1f).fillMaxWidth(),
            )
        } else if (loading) {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    CircularProgressIndicator(color = TvCinema.AccentCyan)
                    Spacer(Modifier.height(10.dp))
                    Text(
                        text = if (progress.second > 0) "正在搜源 (${progress.first}/${progress.second})..." else "正在搜源...",
                        color = TvCinema.TextMuted,
                        fontSize = 14.sp,
                    )
                }
            }
        } else {
            TvSearchIdleSection(
                query = query,
                searchHistory = searchHistory,
                hotKeywords = hotKeywords,
                hotLoading = hotLoading,
                onClearHistory = { vm.clearSearchHistory() },
                onPickTerm = { term, trigger ->
                    input = term
                    vm.searchVod(term, trigger = trigger)
                },
                modifier = Modifier.weight(1f).fillMaxWidth(),
            )
        }
    }
}

@Composable
private fun TvSearchNoSubscriptionState(
    topBarFocus: FocusRequester,
    entryFocus: FocusRequester,
    onOpenSettings: () -> Unit,
) {
    Column(modifier = Modifier.fillMaxSize().padding(start = 44.dp, end = 44.dp, top = 86.dp)) {
        Text("全网聚合搜索", color = TvCinema.TextPrimary, fontSize = 26.sp, fontWeight = FontWeight.Bold)
        Spacer(Modifier.height(14.dp))
        Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                modifier = Modifier
                    .width(560.dp)
                    .tvFrostedModal(RoundedCornerShape(24.dp))
                    .padding(horizontal = 36.dp, vertical = 32.dp),
            ) {
                Icon(Icons.Rounded.Search, null, tint = TvCinema.AccentCyan, modifier = Modifier.size(44.dp))
                Spacer(Modifier.height(14.dp))
                Text("尚未配置点播订阅源", color = TvCinema.TextPrimary, fontSize = 21.sp, fontWeight = FontWeight.Bold)
                Spacer(Modifier.height(8.dp))
                Text(
                    "前往「设置」关联其他设备同步或手机扫码推送点播订阅源，即可聚合搜索影片与网盘片源",
                    color = TvCinema.TextMuted,
                    fontSize = 14.sp,
                    textAlign = TextAlign.Center,
                )
                Spacer(Modifier.height(22.dp))
                TvFocusCard(
                    onClick = onOpenSettings,
                    style = TvFocusStyle.PrimaryCta,
                    cornerRadius = 999.dp,
                    modifier = Modifier
                        .focusRequester(entryFocus)
                        .onPreviewKeyEvent { evt ->
                            if (evt.type == KeyEventType.KeyDown && evt.key == Key.DirectionUp) {
                                runCatching { topBarFocus.requestFocus(); true }.getOrDefault(false)
                            } else {
                                false
                            }
                        },
                ) {
                    Text(
                        "前往设置配置",
                        color = TvCinema.OnPrimaryCta,
                        fontWeight = FontWeight.Bold,
                        fontSize = 15.sp,
                        modifier = Modifier.padding(horizontal = 28.dp, vertical = 12.dp),
                    )
                }
            }
        }
    }
}

@Composable
private fun TvSearchInputHeader(
    input: String,
    canGoBack: Boolean = false,
    topBarFocus: FocusRequester,
    entryFocus: FocusRequester,
    onBack: () -> Unit = {},
    onInputChange: (String) -> Unit,
    onSubmit: () -> Unit,
) {
    val jumpUpModifier = Modifier.onPreviewKeyEvent { evt ->
        if (evt.type == KeyEventType.KeyDown && evt.key == Key.DirectionUp) {
            runCatching { topBarFocus.requestFocus(); true }.getOrDefault(false)
        } else {
            false
        }
    }
    Column(modifier = Modifier.fillMaxWidth().padding(horizontal = 44.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            if (canGoBack) {
                TvFocusCard(
                    onClick = onBack,
                    cornerRadius = 999.dp,
                    scaleOnFocus = 1.05f,
                    idleBg = TvCinema.GlassSubtle,
                    modifier = Modifier.focusRequester(entryFocus).then(jumpUpModifier),
                ) { focused ->
                    Row(
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Icon(
                            imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                            contentDescription = "返回",
                            tint = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                            modifier = Modifier.size(18.dp),
                        )
                        Text(
                            text = "返回",
                            color = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                            fontSize = 14.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                }
            }
            Text("全网聚合搜索", color = TvCinema.TextPrimary, fontSize = 26.sp, fontWeight = FontWeight.Bold)
        }
        Spacer(Modifier.height(14.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp), verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(
                value = input,
                onValueChange = onInputChange,
                placeholder = { Text("输入片名关键词或使用遥控器语音", color = TvCinema.TextMuted) },
                singleLine = true,
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                keyboardActions = KeyboardActions(onSearch = { onSubmit() }),
                colors = OutlinedTextFieldDefaults.colors(
                    focusedBorderColor = TvCinema.AccentCyan,
                    unfocusedBorderColor = TvCinema.GlassBorder,
                    focusedTextColor = TvCinema.TextPrimary,
                    unfocusedTextColor = TvCinema.TextPrimary,
                    cursorColor = TvCinema.AccentCyan,
                ),
                shape = RoundedCornerShape(999.dp),
                modifier = Modifier
                    .weight(1f)
                    .then(if (!canGoBack) Modifier.focusRequester(entryFocus).then(jumpUpModifier) else Modifier),
            )
            TvFocusCard(
                onClick = onSubmit,
                style = TvFocusStyle.PrimaryCta,
                cornerRadius = 999.dp,
                modifier = if (!canGoBack) jumpUpModifier else Modifier,
            ) {
                Text("搜索", color = TvCinema.OnPrimaryCta, fontWeight = FontWeight.Bold, fontSize = 15.sp, modifier = Modifier.padding(horizontal = 28.dp, vertical = 14.dp))
            }
        }
    }
}

@Composable
private fun TvSearchResultsSection(
    vm: TvViewModel,
    results: List<VodItem>,
    filteredResults: List<VodItem>,
    siteOptions: List<SearchSiteFilterOption>,
    effectiveFilter: String,
    loading: Boolean,
    progress: Pair<Int, Int>,
    modifier: Modifier = Modifier,
) {
    Column(modifier = modifier) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 44.dp, vertical = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Text(
                text = "共 ${results.size} 条结果 · ${siteOptions.size} 个来源",
                color = TvCinema.TextMuted,
                fontSize = 13.sp,
            )
            if (loading && progress.second > 0) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    CircularProgressIndicator(
                        color = TvCinema.AccentCyan,
                        strokeWidth = 2.dp,
                        modifier = Modifier.size(14.dp),
                    )
                    Text(
                        text = "正在搜源 ${progress.first}/${progress.second}",
                        color = TvCinema.AccentCyan,
                        fontSize = 13.sp,
                    )
                }
            }
        }

        if (siteOptions.isNotEmpty()) {
            LazyRow(
                state = vm.searchFilterRowState,
                contentPadding = PaddingValues(horizontal = 44.dp, vertical = 6.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                item(key = SearchSiteCandidatePlanner.ALL_SITES_KEY) {
                    TvCategoryPill(
                        label = "全部 · ${results.size}",
                        selected = effectiveFilter == SearchSiteCandidatePlanner.ALL_SITES_KEY,
                    ) {
                        vm.selectSearchSiteFilter(SearchSiteCandidatePlanner.ALL_SITES_KEY)
                    }
                }
                itemsIndexed(siteOptions, key = { idx, opt -> "tv_search_site_${opt.siteKey}_$idx" }) { _, opt ->
                    TvCategoryPill(
                        label = "${opt.displayName} · ${opt.count}",
                        selected = effectiveFilter == opt.siteKey,
                    ) {
                        vm.selectSearchSiteFilter(opt.siteKey)
                    }
                }
            }
        }

        val rows = filteredResults.chunked(5)
        LazyColumn(
            state = vm.getSearchListState(effectiveFilter),
            contentPadding = PaddingValues(horizontal = 44.dp, vertical = 10.dp),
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
                            fallbackKind = PosterFallbackResolver.resolveForVod(item, vm.findSiteByKey(item.siteKey)),
                            showSiteBadge = true,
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

@Composable
private fun TvSearchIdleSection(
    query: String,
    searchHistory: List<String>,
    hotKeywords: List<String>,
    hotLoading: Boolean,
    onClearHistory: () -> Unit,
    onPickTerm: (String, String) -> Unit,
    modifier: Modifier = Modifier,
) {
    LazyColumn(
        modifier = modifier,
        contentPadding = PaddingValues(top = 8.dp, bottom = 36.dp),
        verticalArrangement = Arrangement.spacedBy(18.dp),
    ) {
        if (query.isNotBlank()) {
            item(key = "tv_search_no_result") {
                Text(
                    text = "未找到与「$query」匹配的片源",
                    color = TvCinema.TextMuted,
                    fontSize = 15.sp,
                    modifier = Modifier.padding(horizontal = 44.dp),
                )
            }
        }
        if (searchHistory.isNotEmpty()) {
            item(key = "tv_search_history") {
                Column(modifier = Modifier.fillMaxWidth()) {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 44.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(
                            "搜索历史",
                            color = TvCinema.TextMuted,
                            fontSize = 14.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                        TvFocusCard(
                            onClick = onClearHistory,
                            cornerRadius = 999.dp,
                            scaleOnFocus = 1.05f,
                            idleBg = TvCinema.GlassSubtle,
                        ) { focused ->
                            Row(
                                modifier = Modifier.padding(horizontal = 14.dp, vertical = 6.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(4.dp),
                            ) {
                                Icon(
                                    Icons.Rounded.DeleteOutline,
                                    contentDescription = "清空搜索历史",
                                    tint = if (focused) TvCinema.AccentCyan else TvCinema.TextMuted,
                                    modifier = Modifier.size(15.dp),
                                )
                                Text(
                                    "清空",
                                    color = if (focused) TvCinema.TextPrimary else TvCinema.TextMuted,
                                    fontSize = 13.sp,
                                    fontWeight = FontWeight.Medium,
                                )
                            }
                        }
                    }
                    Spacer(Modifier.height(8.dp))
                    LazyRow(
                        contentPadding = PaddingValues(horizontal = 44.dp, vertical = 4.dp),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        items(searchHistory, key = { term -> "tv_hist_$term" }) { term ->
                            TvCategoryPill(term, false) {
                                onPickTerm(term, "history")
                            }
                        }
                    }
                }
            }
        }
        if (hotKeywords.isNotEmpty()) {
            item(key = "tv_search_hot") {
                Column(modifier = Modifier.fillMaxWidth()) {
                    Text(
                        "热门搜索",
                        color = TvCinema.TextMuted,
                        fontSize = 14.sp,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.padding(horizontal = 44.dp),
                    )
                    Spacer(Modifier.height(8.dp))
                    LazyRow(
                        contentPadding = PaddingValues(horizontal = 44.dp, vertical = 4.dp),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        items(hotKeywords, key = { term -> "tv_hot_$term" }) { term ->
                            TvCategoryPill(term, false) {
                                onPickTerm(term, "hot")
                            }
                        }
                    }
                }
            }
        } else if (hotLoading && searchHistory.isEmpty() && query.isBlank()) {
            item(key = "tv_search_hot_loading") {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(top = 48.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    CircularProgressIndicator(
                        color = TvCinema.AccentCyan,
                        strokeWidth = 2.dp,
                        modifier = Modifier.size(24.dp),
                    )
                }
            }
        } else if (searchHistory.isEmpty() && query.isBlank()) {
            item(key = "tv_search_empty") {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(top = 56.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = "输入片名关键词开始搜索",
                        color = TvCinema.TextMuted,
                        fontSize = 15.sp,
                    )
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
    val driveIdx by vm.aggSelectedDriveIdx.collectAsState()
    var kw by remember { mutableStateOf(keyword) }

    BackHandler {
        if (driveIdx >= 0) vm.selectAggDrive(-1) else onBack()
    }

    Box(modifier = Modifier.fillMaxSize()) {
        TvCinemaAmbientBackdrop(modifier = Modifier.fillMaxSize())
        Column(modifier = Modifier.fillMaxSize().padding(horizontal = 48.dp, vertical = 34.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(16.dp)) {
                TvFocusCard(
                    onClick = { if (driveIdx >= 0) vm.selectAggDrive(-1) else onBack() },
                    cornerRadius = 999.dp,
                ) { focused ->
                    Text("← 返回", color = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary, fontWeight = FontWeight.Medium, modifier = Modifier.padding(horizontal = 18.dp, vertical = 9.dp))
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
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedBorderColor = TvCinema.AccentCyan,
                            unfocusedBorderColor = TvCinema.GlassBorder,
                            focusedTextColor = TvCinema.TextPrimary,
                            unfocusedTextColor = TvCinema.TextPrimary,
                            cursorColor = TvCinema.AccentCyan,
                        ),
                        shape = RoundedCornerShape(999.dp),
                        modifier = Modifier.weight(1f),
                    )
                    TvFocusCard(
                        onClick = { vm.openAggregatePan(siteKey, siteName, kw) },
                        style = TvFocusStyle.PrimaryCta,
                        cornerRadius = 999.dp,
                    ) {
                        Text("检索", color = TvCinema.OnPrimaryCta, fontWeight = FontWeight.Bold, modifier = Modifier.padding(horizontal = 24.dp, vertical = 14.dp))
                    }
                }
                Spacer(Modifier.height(20.dp))
            }

            if (loading) {
                Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(color = TvCinema.AccentCyan)
                }
            } else if (driveIdx < 0) {
                LazyRow(
                    state = vm.aggDriveRowState,
                    contentPadding = PaddingValues(horizontal = 8.dp, vertical = 10.dp),
                    horizontalArrangement = Arrangement.spacedBy(18.dp),
                ) {
                    itemsIndexed(groups) { idx, grp ->
                        TvFocusCard(
                            onClick = { vm.selectAggDrive(idx) },
                            cornerRadius = 18.dp,
                            modifier = Modifier.width(230.dp).height(142.dp),
                        ) { focused ->
                            Column(
                                modifier = Modifier.fillMaxSize().padding(20.dp),
                                verticalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Icon(Icons.Rounded.Cloud, null, tint = TvCinema.AccentCyan, modifier = Modifier.size(30.dp))
                                Column {
                                    Text(grp.brandName, color = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary, fontSize = 18.sp, fontWeight = FontWeight.Bold)
                                    Text("${grp.items.size} 条分享资源", color = if (focused) TvCinema.TextSecondary else TvCinema.TextMuted, fontSize = 13.sp)
                                }
                            }
                        }
                    }
                }
            } else {
                val drive = groups.getOrNull(driveIdx)
                LazyColumn(
                    state = vm.getAggItemsListState(driveIdx),
                    contentPadding = PaddingValues(horizontal = 8.dp, vertical = 10.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    items(drive?.items.orEmpty()) { res ->
                        TvFocusCard(
                            onClick = {
                                val prov = res.provider ?: drive?.provider ?: "quark"
                                vm.openAggregatePanShare(prov, res.url, res.title, siteKey, siteName)
                            },
                            cornerRadius = 14.dp,
                            scaleOnFocus = 1.03f,
                            modifier = Modifier.fillMaxWidth(),
                        ) { focused ->
                            Column(modifier = Modifier.padding(16.dp)) {
                                Text(res.title, color = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary, fontSize = 16.sp, fontWeight = FontWeight.SemiBold)
                                Text(res.source ?: res.url, color = if (focused) TvCinema.TextSecondary else TvCinema.TextMuted, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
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
    topBarFocus: FocusRequester,
    entryFocus: FocusRequester,
) {
    val history by vm.history.collectAsState()
    var confirmClear by remember { mutableStateOf(false) }

    Column(modifier = Modifier.fillMaxSize().padding(start = 44.dp, end = 44.dp, top = 86.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("观看历史", color = TvCinema.TextPrimary, fontSize = 26.sp, fontWeight = FontWeight.Bold)
            if (history.isNotEmpty()) {
                TvFocusCard(
                    onClick = { confirmClear = true },
                    cornerRadius = 999.dp,
                    modifier = Modifier.onPreviewKeyEvent { evt ->
                        if (evt.type == KeyEventType.KeyDown && evt.key == Key.DirectionUp) {
                            runCatching { topBarFocus.requestFocus(); true }.getOrDefault(false)
                        } else {
                            false
                        }
                    },
                ) { focused ->
                    Text(
                        "清空历史",
                        color = if (focused) TvCinema.TextPrimary else TvCinema.Danger,
                        fontSize = 13.5.sp,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                    )
                }
            }
        }
        Spacer(Modifier.height(18.dp))
        if (history.isEmpty()) {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Text("观看过的影视将自动记录在这里", color = TvCinema.TextMuted, fontSize = 16.sp)
            }
        } else {
            val uniqueHistory = remember(history) { history.distinctBy { it.id } }
            LazyColumn(
                state = vm.historyListState,
                contentPadding = PaddingValues(horizontal = 8.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                itemsIndexed(uniqueHistory, key = { _, item -> "tv_all_hist_${item.id}" }) { idx, item ->
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                    ) {
                        TvFocusCard(
                            onClick = { vm.openHistoryItem(item) },
                            cornerRadius = 14.dp,
                            scaleOnFocus = 1.02f,
                            modifier = Modifier
                                .weight(1f)
                                .then(if (idx == 0) Modifier.focusRequester(entryFocus) else Modifier),
                        ) { focused ->
                            Row(modifier = Modifier.padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
                                TvPosterImage(
                                    posterUrl = vm.repo.buildPosterProxyUrl(item.vodPic),
                                    contentDescription = item.vodName,
                                    fallbackKind = PosterFallbackResolver.resolveForHistory(item, vm.findSiteByKey(item.siteKey)),
                                    contentScale = ContentScale.Crop,
                                    modifier = Modifier.width(56.dp).height(78.dp).clip(RoundedCornerShape(8.dp)),
                                )
                                Spacer(Modifier.width(16.dp))
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(item.vodName, color = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary, fontSize = 17.sp, fontWeight = FontWeight.Bold)
                                    val sub = listOfNotNull(
                                        item.siteName.takeIf { it.isNotBlank() },
                                        item.lineName.takeIf { it.isNotBlank() },
                                        item.episodeName.takeIf { it.isNotBlank() },
                                        item.positionMs.takeIf { it > 0L }?.let { "看到 ${it / 60000} 分 ${(it / 1000) % 60} 秒" },
                                    ).joinToString(" · ")
                                    Text(sub, color = if (focused) TvCinema.TextSecondary else TvCinema.AccentCyan, fontSize = 13.5.sp)
                                }
                                Icon(Icons.Rounded.PlayArrow, null, tint = if (focused) TvCinema.AccentCyan else TvCinema.PrimaryCtaStart)
                            }
                        }
                        TvFocusCard(
                            onClick = { vm.removeWatchHistoryItem(item) },
                            cornerRadius = 14.dp,
                            scaleOnFocus = 1.05f,
                        ) { focused ->
                            Row(
                                modifier = Modifier.padding(horizontal = 16.dp, vertical = 20.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Icon(
                                    Icons.Rounded.DeleteOutline,
                                    contentDescription = "删除 ${item.vodName}",
                                    tint = if (focused) TvCinema.TextPrimary else TvCinema.Danger,
                                    modifier = Modifier.size(18.dp),
                                )
                                Text(
                                    "删除",
                                    color = if (focused) TvCinema.TextPrimary else TvCinema.Danger,
                                    fontSize = 13.5.sp,
                                    fontWeight = FontWeight.SemiBold,
                                )
                            }
                        }
                    }
                }
            }
        }
    }

    if (confirmClear) {
        TvFrostedConfirmModal(
            title = "清空观看历史？",
            body = "清空后将移除全部观看历史记录。",
            cancelLabel = "取消",
            confirmLabel = "确认清空",
            onCancel = { confirmClear = false },
            onConfirm = {
                confirmClear = false
                vm.clearWatchHistory()
            },
        )
    }
}

private fun tvDevicePlatformIcon(platform: String): ImageVector = when (platform.lowercase()) {
    "tv" -> Icons.Rounded.Tv
    "desktop" -> Icons.Rounded.Computer
    "web" -> Icons.Rounded.Language
    else -> Icons.Rounded.PhoneAndroid
}

private fun tvDevicePlatformLabel(platform: String): String = when (platform.lowercase()) {
    "tv" -> "电视端"
    "desktop" -> "桌面端"
    "web" -> "网页端"
    else -> "手机端"
}

@Composable
private fun TvSettingsStage(
    vm: TvViewModel,
    topBarFocus: FocusRequester,
    entryFocus: FocusRequester,
    onOpenDrivePicker: () -> Unit,
    onRequestDriveLogin: (SyncDriveProvider) -> Unit,
    onLoginDriveForSync: (SyncDriveProvider) -> Unit,
) {
    val context = LocalContext.current
    val creds by vm.credentials.collectAsState()
    val lanInfo by vm.lanPushInfo.collectAsState()
    val lanStatus by vm.lanPushStatus.collectAsState()
    val cacheCount by vm.cacheCount.collectAsState()
    val sub by vm.subscription.collectAsState()
    val liveSources by vm.liveSources.collectAsState()
    val syncStatus by vm.syncStatus.collectAsState()
    val loggedInDrives by vm.loggedInSyncDrives.collectAsState()
    val removingDeviceId by vm.removingDeviceId.collectAsState()
    val healthySites by vm.healthySites.collectAsState()
    val siteProbing by vm.siteProbing.collectAsState()
    val checkingUpdate by vm.checkingUpdate.collectAsState()
    val follows by vm.follows.collectAsState()
    val offlineEntries by vm.offlineCacheEntries.collectAsState()
    val offlineVaultUsedBytes by vm.offlineVaultUsedBytes.collectAsState()

    var confirmClearCache by remember { mutableStateOf(false) }
    var confirmUnlinkDevice by remember { mutableStateOf<SyncedDeviceInfo?>(null) }
    var manageConnectedDrive by remember { mutableStateOf<SyncDriveProvider?>(null) }
    var showSyncTipsDialog by remember { mutableStateOf(false) }
    var showWebsiteQrFallback by remember { mutableStateOf(false) }

    DisposableEffect(Unit) {
        if (lanInfo == null) vm.startLanConfigPush()
        onDispose { vm.stopLanConfigPush() }
    }

    Row(
        modifier = Modifier.fillMaxSize().padding(horizontal = 44.dp),
        horizontalArrangement = Arrangement.spacedBy(24.dp),
    ) {
        // Left Column: 1. 网盘与多端同步 (Merged) + 2. 片源与推送
        LazyColumn(
            state = vm.settingsLeftListState,
            modifier = Modifier.weight(1.1f).fillMaxHeight(),
            contentPadding = PaddingValues(top = 86.dp, bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            item(key = "tv_cloud_and_devices") {
                val driveRows = listOf(
                    Triple(SyncDriveProvider.QUARK, creds.quarkCookie.isNotBlank(), creds.quarkNickname),
                    Triple(SyncDriveProvider.UC, creds.ucCookie.isNotBlank(), creds.ucNickname),
                    Triple(SyncDriveProvider.BAIDU, creds.baiduCookie.isNotBlank(), creds.baiduNickname),
                    Triple(SyncDriveProvider.ALI, creds.aliRefreshToken.isNotBlank(), creds.aliNickname),
                    Triple(SyncDriveProvider.PAN123, creds.pan123Token.isNotBlank(), creds.pan123Nickname),
                )
                TvSettingsGroupContainer(title = "网盘与多端同步") {
                    driveRows.chunked(2).forEachIndexed { rowIdx, pair ->
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                        ) {
                            pair.forEachIndexed { colIdx, (provider, connected, nickname) ->
                                TvFocusCard(
                                    onClick = {
                                        if (connected) manageConnectedDrive = provider
                                        else onRequestDriveLogin(provider)
                                    },
                                    selected = connected,
                                    cornerRadius = 14.dp,
                                    scaleOnFocus = 1.03f,
                                    modifier = Modifier
                                        .weight(1f)
                                        .then(
                                            if (rowIdx == 0 && colIdx == 0) {
                                                Modifier.focusRequester(entryFocus)
                                            } else {
                                                Modifier
                                            },
                                        )
                                        .then(
                                            if (rowIdx == 0) {
                                                Modifier.onPreviewKeyEvent { evt ->
                                                    if (evt.type == KeyEventType.KeyDown && evt.key == Key.DirectionUp) {
                                                        runCatching { topBarFocus.requestFocus(); true }.getOrDefault(false)
                                                    } else {
                                                        false
                                                    }
                                                }
                                            } else {
                                                Modifier
                                            },
                                        ),
                                ) { focused ->
                                    Row(
                                        modifier = Modifier
                                            .fillMaxWidth()
                                            .padding(horizontal = 12.dp, vertical = 10.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        TvNetdiskBrandBadge(provider = provider, size = 32.dp)
                                        Spacer(Modifier.width(10.dp))
                                        Column(modifier = Modifier.weight(1f)) {
                                            Text(
                                                text = provider.displayName,
                                                color = if (focused || connected) TvCinema.AccentCyan else TvCinema.TextPrimary,
                                                fontSize = 13.5.sp,
                                                fontWeight = FontWeight.Bold,
                                                maxLines = 1,
                                            )
                                            Row(
                                                verticalAlignment = Alignment.CenterVertically,
                                                horizontalArrangement = Arrangement.spacedBy(4.dp),
                                            ) {
                                                Box(
                                                    modifier = Modifier
                                                        .size(5.5.dp)
                                                        .clip(CircleShape)
                                                        .background(if (connected) TvCinema.Success else TvCinema.TextMuted),
                                                )
                                                Text(
                                                    text = when {
                                                        connected -> nickname?.takeIf { it.isNotBlank() } ?: "已连接"
                                                        provider.usesAccountPassword -> "账号登录"
                                                        else -> "扫码登录"
                                                    },
                                                    color = if (connected) TvCinema.Success else TvCinema.TextMuted,
                                                    fontSize = 11.sp,
                                                    maxLines = 1,
                                                    overflow = TextOverflow.Ellipsis,
                                                )
                                            }
                                        }
                                    }
                                }
                            }
                            if (pair.size == 1) Spacer(Modifier.weight(1f))
                        }
                    }

                    HorizontalDivider(
                        thickness = 0.7.dp,
                        color = TvCinema.GlassBorder,
                        modifier = Modifier.padding(vertical = 4.dp),
                    )

                    TvMyDevicesEmbeddedSection(
                        syncStatus = syncStatus,
                        loggedInDrives = loggedInDrives,
                        removingDeviceId = removingDeviceId,
                        onOpenTips = { showSyncTipsDialog = true },
                        onOpenDrivePicker = onOpenDrivePicker,
                        onSelectLoggedDrive = { prov -> vm.selectSyncDrive(prov.key) },
                        onShowPairingCode = { vm.openShowCodeModal() },
                        onOpenLinkDevice = { vm.openInputCodeModal() },
                        onRequestUnlinkDevice = { dev -> confirmUnlinkDevice = dev },
                    )
                }
            }

            item(key = "tv_sources_and_lan") {
                TvSettingsGroupContainer(title = "片源与推送") {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(15.dp))
                            .background(TvCinema.GlassSubtle)
                            .border(0.7.dp, TvCinema.GlassBorder, RoundedCornerShape(15.dp))
                            .padding(14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(16.dp),
                    ) {
                        if (lanInfo != null) {
                            val qrBmp = remember(lanInfo!!.url) { QrCodeBitmap.generate(lanInfo!!.url, 420) }
                            if (qrBmp != null) {
                                Box(
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(12.dp))
                                        .background(Color.White)
                                        .border(1.2.dp, TvCinema.AccentCyanBorder, RoundedCornerShape(12.dp))
                                        .padding(6.dp),
                                ) {
                                    Image(
                                        bitmap = qrBmp.asImageBitmap(),
                                        contentDescription = "LAN QR",
                                        modifier = Modifier.size(90.dp),
                                    )
                                }
                            }
                        } else {
                            CircularProgressIndicator(color = TvCinema.AccentCyan, modifier = Modifier.size(26.dp))
                        }
                        Column(modifier = Modifier.weight(1f)) {
                            Text("手机扫码推送", color = TvCinema.TextPrimary, fontSize = 15.sp, fontWeight = FontWeight.Bold)
                            Spacer(Modifier.height(3.dp))
                            Text(
                                lanStatus.ifBlank { "同一局域网下手机扫码可推送订阅地址与个人网盘凭证" },
                                color = TvCinema.TextMuted,
                                fontSize = 12.sp,
                                maxLines = 2,
                            )
                            lanInfo?.let { info ->
                                Spacer(Modifier.height(5.dp))
                                Text(
                                    text = info.url,
                                    color = TvCinema.AccentCyan,
                                    fontFamily = FontFamily.Monospace,
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight.SemiBold,
                                )
                            }
                        }
                    }

                    TvCompactSourceInfoRow(
                        icon = Icons.Rounded.RssFeed,
                        label = "点播订阅源",
                        value = sub?.let { "可用活源 ${healthySites.size}/${it.sites.size} · ${it.sourceUrl}" }
                            ?: vm.repo.store.vodSubUrl.ifBlank { "未配置" },
                    )
                    TvCompactSourceInfoRow(
                        icon = Icons.Rounded.LiveTv,
                        label = "电视直播源",
                        value = if (liveSources.isNotEmpty()) {
                            "已就绪 ${liveSources.size} 条路线 · ${vm.repo.store.liveSubUrl.ifBlank { "跟随点播源" }}"
                        } else {
                            vm.repo.store.liveSubUrl.ifBlank { "跟随点播源" }
                        },
                    )

                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                    ) {
                        TvSettingsActionRow(
                            icon = Icons.Rounded.Refresh,
                            title = if (siteProbing) "刷新中..." else "刷新站点",
                            trailing = if (sub != null) "${healthySites.size}/${sub!!.sites.size}" else "",
                            accentCyan = true,
                            modifier = Modifier.weight(1f),
                        ) {
                            if (!siteProbing) vm.triggerSiteHealthPatrol(forceRefresh = true, manual = true)
                        }
                        TvSettingsActionRow(
                            icon = Icons.Rounded.NotificationsActive,
                            title = "检查追更",
                            trailing = "${follows.size} 部",
                            modifier = Modifier.weight(1f),
                        ) {
                            vm.checkFollowedSeriesSilently()
                            vm.showBanner("正在检查追更更新")
                        }
                    }
                }
            }
        }

        // Right Column: 2.5 AI 模型服务 + 3. 存储与缓存 + 4. 关于与支持
        LazyColumn(
            state = vm.settingsRightListState,
            modifier = Modifier.weight(0.9f).fillMaxHeight(),
            contentPadding = PaddingValues(top = 86.dp, bottom = 28.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
        ) {
            item(key = "tv_ai_model_group") {
                TvAiSettingsSection(
                    vm = vm,
                    topBarFocus = topBarFocus,
                    canJumpUpToTopBar = {
                        vm.settingsRightListState.firstVisibleItemIndex == 0 &&
                            vm.settingsRightListState.firstVisibleItemScrollOffset == 0
                    },
                )
            }

            item(key = "tv_storage_group") {
                val activeOfflineCount = offlineEntries.count { it.isActive }
                val completedOfflineCount = offlineEntries.count { it.isCompleted }
                val cacheHint = when {
                    activeOfflineCount > 0 -> "正在缓存 $activeOfflineCount 集"
                    completedOfflineCount > 0 -> "已缓存 $completedOfflineCount 集 · ${com.auv.core.OfflineCacheFormatting.formatBytes(offlineVaultUsedBytes)}"
                    else -> "断网观看"
                }
                TvSettingsGroupContainer(title = "存储与缓存") {
                    TvSettingsActionRow(
                        icon = Icons.Rounded.DownloadForOffline,
                        title = "离线缓存管理",
                        trailing = cacheHint,
                        accentCyan = completedOfflineCount > 0 || activeOfflineCount > 0,
                    ) {
                        vm.openOfflineCacheManager()
                    }
                    TvSettingsActionRow(
                        icon = Icons.Rounded.DeleteSweep,
                        title = "清空页面缓存",
                        trailing = "已缓存 $cacheCount 项",
                        danger = true,
                    ) {
                        confirmClearCache = true
                    }
                }
            }

            item(key = "tv_about_group") {
                TvSettingsGroupContainer(title = "关于与支持") {
                    TvSettingsActionRow(
                        icon = Icons.Rounded.SystemUpdate,
                        title = if (checkingUpdate) "正在检查更新…" else "检查应用更新",
                        trailing = "v${BuildConfig.VERSION_NAME}",
                        accentCyan = true,
                    ) {
                        if (!checkingUpdate) vm.checkAppUpdate(silent = false)
                    }
                    TvSettingsActionRow(
                        icon = Icons.Rounded.Public,
                        title = "访问官网",
                        trailing = "docs.auvtv.ccwu.cc",
                        trailingIcon = Icons.AutoMirrored.Rounded.OpenInNew,
                        accentCyan = true,
                    ) {
                        val opened = AuvOfficialLinks.openInSystemBrowser(context, AuvOfficialLinks.OFFICIAL_WEBSITE_URL)
                        if (!opened) {
                            showWebsiteQrFallback = true
                        }
                    }
                    TvSettingsActionRow(
                        icon = Icons.Rounded.PrivacyTip,
                        title = "隐私协议",
                        trailing = "查看",
                    ) {
                        vm.openWebView(
                            title = "隐私协议",
                            embedUrl = AuvOfficialLinks.PRIVACY_POLICY_EMBED_URL,
                            externalUrl = AuvOfficialLinks.PRIVACY_POLICY_URL,
                        )
                    }
                    TvSettingsActionRow(
                        icon = Icons.Rounded.Info,
                        title = "关于我们",
                        trailing = "v${BuildConfig.VERSION_NAME}",
                    ) {
                        vm.openWebView(
                            title = "关于我们",
                            embedUrl = AuvOfficialLinks.ABOUT_US_EMBED_URL,
                            externalUrl = AuvOfficialLinks.ABOUT_US_URL,
                        )
                    }
                }
            }
        }
    }

    manageConnectedDrive?.let { targetDrive ->
        val switchAccFocus = remember { FocusRequester() }
        LaunchedEffect(targetDrive) {
            delay(80)
            runCatching { switchAccFocus.requestFocus() }
        }
        AlertDialog(
            onDismissRequest = { manageConnectedDrive = null },
            containerColor = TvCinema.SurfaceCard,
            shape = RoundedCornerShape(22.dp),
            title = {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    TvNetdiskBrandBadge(provider = targetDrive, size = 30.dp)
                    Spacer(Modifier.width(10.dp))
                    Text(targetDrive.displayName, color = TvCinema.TextPrimary, fontWeight = FontWeight.Bold)
                }
            },
            text = {
                Text("已连接当前账号，可切换账号或退出登录。", color = TvCinema.TextSecondary, fontSize = 14.sp)
            },
            confirmButton = {
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    TvFocusCard(
                        onClick = {
                            manageConnectedDrive = null
                            vm.logoutCloudProvider(targetDrive)
                        },
                        cornerRadius = 999.dp,
                    ) { focused ->
                        Text(
                            "退出登录",
                            color = if (focused) TvCinema.TextPrimary else TvCinema.Danger,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.padding(horizontal = 16.dp, vertical = 9.dp),
                        )
                    }
                    TvFocusCard(
                        onClick = {
                            manageConnectedDrive = null
                            onRequestDriveLogin(targetDrive)
                        },
                        style = TvFocusStyle.PrimaryCta,
                        cornerRadius = 999.dp,
                        modifier = Modifier.focusRequester(switchAccFocus),
                    ) {
                        Text(
                            "切换账号",
                            color = TvCinema.OnPrimaryCta,
                            fontWeight = FontWeight.Bold,
                            modifier = Modifier.padding(horizontal = 18.dp, vertical = 9.dp),
                        )
                    }
                }
            },
            dismissButton = {
                TvFocusCard(
                    onClick = { manageConnectedDrive = null },
                    cornerRadius = 999.dp,
                ) { focused ->
                    Text(
                        "取消",
                        color = if (focused) TvCinema.AccentCyan else TvCinema.TextSecondary,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 9.dp),
                    )
                }
            },
        )
    }

    if (showWebsiteQrFallback) {
        val qrBmp = remember { QrCodeBitmap.generate(AuvOfficialLinks.OFFICIAL_WEBSITE_URL, 420) }
        val okFocus = remember { FocusRequester() }
        LaunchedEffect(Unit) {
            delay(80)
            runCatching { okFocus.requestFocus() }
        }
        AlertDialog(
            onDismissRequest = { showWebsiteQrFallback = false },
            containerColor = TvCinema.SurfaceCard,
            shape = RoundedCornerShape(22.dp),
            title = {
                Text("访问地道影视官网", color = TvCinema.TextPrimary, fontWeight = FontWeight.Bold)
            },
            text = {
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                    modifier = Modifier.fillMaxWidth(),
                ) {
                    Text(
                        "当前电视未安装系统浏览器，请使用手机扫码访问官网：",
                        color = TvCinema.TextSecondary,
                        fontSize = 13.5.sp,
                    )
                    if (qrBmp != null) {
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(14.dp))
                                .background(Color.White)
                                .padding(10.dp),
                        ) {
                            Image(
                                bitmap = qrBmp.asImageBitmap(),
                                contentDescription = "官网二维码",
                                modifier = Modifier.size(164.dp),
                            )
                        }
                    }
                    Text(
                        text = AuvOfficialLinks.OFFICIAL_WEBSITE_URL,
                        color = TvCinema.AccentCyan,
                        fontFamily = FontFamily.Monospace,
                        fontSize = 13.sp,
                    )
                }
            },
            confirmButton = {
                TvFocusCard(
                    onClick = { showWebsiteQrFallback = false },
                    style = TvFocusStyle.PrimaryCta,
                    cornerRadius = 999.dp,
                    modifier = Modifier.focusRequester(okFocus),
                ) {
                    Text("知道了", color = TvCinema.OnPrimaryCta, fontWeight = FontWeight.Bold, modifier = Modifier.padding(horizontal = 20.dp, vertical = 9.dp))
                }
            },
        )
    }

    confirmUnlinkDevice?.let { target ->
        TvFrostedConfirmModal(
            title = "取消关联设备？",
            body = "取消关联后，「${target.name}」将不再与本机同步观看历史、追更与订阅源。",
            cancelLabel = "取消",
            confirmLabel = "取消关联",
            onCancel = { confirmUnlinkDevice = null },
            onConfirm = {
                val id = target.deviceId
                confirmUnlinkDevice = null
                vm.removeLinkedDevice(id)
            },
        )
    }

    if (showSyncTipsDialog) {
        val tipsOkFocus = remember { FocusRequester() }
        LaunchedEffect(Unit) {
            delay(80)
            runCatching { tipsOkFocus.requestFocus() }
        }
        AlertDialog(
            onDismissRequest = { showSyncTipsDialog = false },
            containerColor = TvCinema.SurfaceCard,
            shape = RoundedCornerShape(22.dp),
            title = {
                Text("多端设备关联说明", color = TvCinema.TextPrimary, fontWeight = FontWeight.Bold)
            },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(
                        text = "通过 6 位匹配码可在设备间端到端加密同步订阅源、观看历史、追更记录、已登录网盘与 AI 模型配置。",
                        color = TvCinema.TextSecondary,
                        fontSize = 14.sp,
                        lineHeight = 21.sp,
                    )
                    Text(
                        text = "1. 在一台设备的「设置 → 我的设备」点击「查看匹配码」。\n2. 在另一台设备点击「关联设备」输入 6 位数字即可同步；若任一设备已登录网盘，还会自动开启后续多端持续同步。",
                        color = TvCinema.TextPrimary,
                        fontSize = 13.5.sp,
                        lineHeight = 21.sp,
                    )
                }
            },
            confirmButton = {
                TvFocusCard(
                    onClick = { showSyncTipsDialog = false },
                    style = TvFocusStyle.PrimaryCta,
                    cornerRadius = 999.dp,
                    modifier = Modifier.focusRequester(tipsOkFocus),
                ) {
                    Text("知道了", color = TvCinema.OnPrimaryCta, fontWeight = FontWeight.Bold, modifier = Modifier.padding(horizontal = 20.dp, vertical = 9.dp))
                }
            },
        )
    }

    if (confirmClearCache) {
        TvFrostedConfirmModal(
            title = "确认清空本地页面缓存？",
            body = "将清除已缓存的首页片单、详情和直播列表，下次打开重新拉取。不会影响「离线缓存管理」中已下载的离线视频。",
            cancelLabel = "取消",
            confirmLabel = "确认清空",
            onCancel = { confirmClearCache = false },
            onConfirm = {
                confirmClearCache = false
                vm.clearPageCache()
            },
        )
    }
}

@Composable
private fun TvSettingsGroupContainer(
    title: String,
    content: @Composable androidx.compose.foundation.layout.ColumnScope.() -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .tvFrostedGlass(RoundedCornerShape(20.dp))
            .padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Text(
            text = title,
            color = TvCinema.TextSecondary,
            fontSize = 14.sp,
            fontWeight = FontWeight.Bold,
            letterSpacing = 0.6.sp,
            modifier = Modifier.padding(start = 2.dp, bottom = 2.dp),
        )
        content()
    }
}

@Composable
private fun TvCompactSourceInfoRow(
    icon: ImageVector,
    label: String,
    value: String,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(13.dp))
            .background(TvCinema.GlassSubtle)
            .border(0.6.dp, TvCinema.GlassBorder, RoundedCornerShape(13.dp))
            .padding(horizontal = 14.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, null, tint = TvCinema.AccentCyan, modifier = Modifier.size(18.dp))
        Spacer(Modifier.width(10.dp))
        Column(modifier = Modifier.weight(1f)) {
            Text(label, color = TvCinema.TextMuted, fontSize = 11.5.sp)
            Text(value, color = TvCinema.TextPrimary, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

@Composable
private fun TvSettingsActionRow(
    icon: ImageVector,
    title: String,
    trailing: String = "",
    danger: Boolean = false,
    accentCyan: Boolean = false,
    trailingIcon: ImageVector? = Icons.AutoMirrored.Rounded.KeyboardArrowRight,
    modifier: Modifier = Modifier.fillMaxWidth(),
    onClick: () -> Unit,
) {
    TvFocusCard(
        onClick = onClick,
        cornerRadius = 14.dp,
        scaleOnFocus = 1.025f,
        modifier = modifier,
    ) { focused ->
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 13.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                modifier = Modifier
                    .size(32.dp)
                    .clip(RoundedCornerShape(9.dp))
                    .background(
                        when {
                            danger -> Color(0x28F87171)
                            accentCyan -> Color(0x2422D3EE)
                            else -> TvCinema.GlassSubtle
                        },
                    ),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    imageVector = icon,
                    contentDescription = null,
                    tint = when {
                        danger -> TvCinema.Danger
                        accentCyan || focused -> TvCinema.AccentCyan
                        else -> TvCinema.TextSecondary
                    },
                    modifier = Modifier.size(18.dp),
                )
            }
            Spacer(Modifier.width(12.dp))
            Text(
                text = title,
                color = when {
                    danger && !focused -> TvCinema.Danger
                    focused -> TvCinema.AccentCyan
                    else -> TvCinema.TextPrimary
                },
                fontSize = 14.5.sp,
                fontWeight = FontWeight.Medium,
                modifier = Modifier.weight(1f),
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            if (trailing.isNotBlank()) {
                Spacer(Modifier.width(8.dp))
                Text(
                    text = trailing,
                    color = TvCinema.TextMuted,
                    fontSize = 12.5.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (trailingIcon != null) {
                Spacer(Modifier.width(4.dp))
                Icon(
                    imageVector = trailingIcon,
                    contentDescription = null,
                    tint = if (trailingIcon == Icons.AutoMirrored.Rounded.OpenInNew || focused) TvCinema.AccentCyan else TvCinema.TextMuted,
                    modifier = Modifier.size(if (trailingIcon == Icons.AutoMirrored.Rounded.OpenInNew) 15.dp else 18.dp),
                )
            }
        }
    }
}

@Composable
private fun TvMyDevicesEmbeddedSection(
    syncStatus: NetdiskSyncStatus,
    loggedInDrives: List<LoggedInSyncDrive>,
    removingDeviceId: String?,
    onOpenTips: () -> Unit,
    onOpenDrivePicker: () -> Unit,
    onSelectLoggedDrive: (SyncDriveProvider) -> Unit,
    onShowPairingCode: () -> Unit,
    onOpenLinkDevice: () -> Unit,
    onRequestUnlinkDevice: (SyncedDeviceInfo) -> Unit,
) {
    Column(
        modifier = Modifier.fillMaxWidth(),
        verticalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 2.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = "我的设备",
                    color = TvCinema.TextPrimary,
                    fontSize = 15.5.sp,
                    fontWeight = FontWeight.Bold,
                )
                TvFocusCard(
                    onClick = onOpenTips,
                    cornerRadius = 999.dp,
                    scaleOnFocus = 1.08f,
                ) { focused ->
                    Icon(
                        imageVector = Icons.AutoMirrored.Rounded.HelpOutline,
                        contentDescription = "同步说明",
                        tint = if (focused) TvCinema.AccentCyan else TvCinema.TextSecondary,
                        modifier = Modifier.padding(5.dp).size(15.dp),
                    )
                }
            }
            syncStatus.providerEnum?.let { activeDrive ->
                TvFocusCard(
                    onClick = onOpenDrivePicker,
                    selected = true,
                    cornerRadius = 999.dp,
                    scaleOnFocus = 1.04f,
                ) { focused ->
                    Row(
                        modifier = Modifier.padding(horizontal = 11.dp, vertical = 5.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        TvNetdiskBrandBadge(provider = activeDrive, size = 18.dp)
                        Spacer(Modifier.width(6.dp))
                        Text(
                            text = "${activeDrive.displayName} · 切换",
                            color = if (focused) TvCinema.TextPrimary else TvCinema.AccentCyan,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 1,
                        )
                    }
                }
            }
        }

        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(16.dp))
                    .background(TvCinema.GlassSubtle)
                    .border(0.7.dp, TvCinema.GlassBorder, RoundedCornerShape(16.dp))
                    .padding(12.dp),
                verticalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 4.dp, vertical = 2.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(
                        modifier = Modifier
                            .size(36.dp)
                            .clip(RoundedCornerShape(10.dp))
                            .background(TvCinema.SelectedCyanGlassBrush)
                            .border(1.dp, TvCinema.AccentCyanBorder, RoundedCornerShape(10.dp)),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(Icons.Rounded.Tv, null, tint = TvCinema.AccentCyan, modifier = Modifier.size(19.dp))
                    }
                    Spacer(Modifier.width(12.dp))
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = syncStatus.deviceName.ifBlank { "Android TV" },
                            color = TvCinema.TextPrimary,
                            fontSize = 15.sp,
                            fontWeight = FontWeight.Bold,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        Text(
                            text = if (syncStatus.lastSyncedAtMs > 0L) {
                                "本机 · ${formatTvSyncTime(syncStatus.lastSyncedAtMs)}"
                            } else {
                                "本机"
                            },
                            color = TvCinema.TextMuted,
                            fontSize = 11.5.sp,
                            maxLines = 1,
                        )
                    }
                    Spacer(Modifier.width(10.dp))
                    TvFocusCard(
                        onClick = onShowPairingCode,
                        style = TvFocusStyle.PrimaryCta,
                        cornerRadius = 999.dp,
                    ) {
                        Text(
                            text = "查看匹配码",
                            color = TvCinema.OnPrimaryCta,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.Bold,
                            maxLines = 1,
                            modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                        )
                    }
                }

                syncStatus.otherDevices.forEach { dev ->
                    HorizontalDivider(thickness = 0.6.dp, color = TvCinema.GlassBorder)
                    val isRemoving = removingDeviceId == dev.deviceId
                    TvFocusCard(
                        onClick = { if (!isRemoving) onRequestUnlinkDevice(dev) },
                        cornerRadius = 12.dp,
                        scaleOnFocus = 1.025f,
                        idleBg = TvCinema.GlassSubtle,
                        modifier = Modifier.fillMaxWidth(),
                    ) { focused ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 12.dp, vertical = 9.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Icon(
                                imageVector = tvDevicePlatformIcon(dev.platform),
                                contentDescription = null,
                                tint = TvCinema.AccentCyan,
                                modifier = Modifier.size(19.dp),
                            )
                            Spacer(Modifier.width(12.dp))
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = dev.name.ifBlank { "已关联设备" },
                                    color = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                                    fontSize = 14.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Text(
                                    text = tvDevicePlatformLabel(dev.platform),
                                    color = if (focused) TvCinema.TextSecondary else TvCinema.TextMuted,
                                    fontSize = 11.5.sp,
                                )
                            }
                            Text(
                                text = if (isRemoving) "处理中..." else "取消关联",
                                color = if (focused) TvCinema.WarmBadgeText else TvCinema.TextSecondary,
                                fontSize = 12.5.sp,
                                fontWeight = FontWeight.Medium,
                            )
                        }
                    }
                }
            }

            TvFocusCard(
                onClick = onOpenLinkDevice,
                cornerRadius = 14.dp,
                scaleOnFocus = 1.03f,
                modifier = Modifier.fillMaxWidth(),
            ) { focused ->
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(
                            imageVector = Icons.Rounded.Devices,
                            contentDescription = null,
                            tint = TvCinema.AccentCyan,
                            modifier = Modifier.size(19.dp),
                        )
                        Spacer(Modifier.width(10.dp))
                        Text(
                            text = "关联设备",
                            color = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                            fontSize = 14.5.sp,
                            fontWeight = FontWeight.Bold,
                        )
                    }
                    Icon(
                        imageVector = Icons.AutoMirrored.Rounded.KeyboardArrowRight,
                        contentDescription = null,
                        tint = if (focused) TvCinema.AccentCyan else TvCinema.TextSecondary,
                        modifier = Modifier.size(19.dp),
                    )
                }
            }

            if (loggedInDrives.isNotEmpty() && !syncStatus.hasSelectedDrive) {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    loggedInDrives.forEach { entry ->
                        TvFocusCard(
                            onClick = { onSelectLoggedDrive(entry.provider) },
                            cornerRadius = 13.dp,
                            scaleOnFocus = 1.03f,
                            modifier = Modifier.fillMaxWidth(),
                        ) { focused ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 14.dp, vertical = 10.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    TvNetdiskBrandBadge(provider = entry.provider, size = 26.dp)
                                    Spacer(Modifier.width(10.dp))
                                    Text(
                                        text = entry.provider.displayName,
                                        color = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                                        fontSize = 13.5.sp,
                                        fontWeight = FontWeight.Bold,
                                    )
                                }
                                Text(
                                    text = "设为同步网盘",
                                    color = TvCinema.AccentCyan,
                                    fontSize = 12.5.sp,
                                    fontWeight = FontWeight.SemiBold,
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
private fun TvWebViewStage(
    title: String,
    embedUrl: String,
    externalUrl: String,
    onBack: () -> Unit,
) {
    val context = LocalContext.current
    var webViewRef by remember { mutableStateOf<WebView?>(null) }
    var progress by remember { mutableIntStateOf(0) }
    var webViewError by remember { mutableStateOf<String?>(null) }
    val backFocus = remember { FocusRequester() }

    LaunchedEffect(Unit) {
        delay(80)
        runCatching { backFocus.requestFocus() }
    }

    BackHandler {
        val wv = webViewRef
        if (wv != null && wv.canGoBack()) {
            wv.goBack()
        } else {
            onBack()
        }
    }

    DisposableEffect(Unit) {
        onDispose {
            runCatching {
                webViewRef?.stopLoading()
                webViewRef?.destroy()
            }
            webViewRef = null
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(TvCinema.BgCanvas)
            .padding(horizontal = 36.dp, vertical = 20.dp)
            .onPreviewKeyEvent { ev ->
                if (ev.type == KeyEventType.KeyDown && webViewError == null) {
                    when (ev.key) {
                        Key.DirectionDown -> {
                            webViewRef?.scrollBy(0, 220)
                            true
                        }
                        Key.DirectionUp -> {
                            webViewRef?.scrollBy(0, -220)
                            true
                        }
                        else -> false
                    }
                } else {
                    false
                }
            },
    ) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(bottom = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            TvFocusCard(
                onClick = onBack,
                cornerRadius = 999.dp,
                modifier = Modifier.focusRequester(backFocus),
            ) { focused ->
                Row(
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(
                        Icons.AutoMirrored.Rounded.ArrowBack,
                        "返回",
                        tint = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                        modifier = Modifier.size(18.dp),
                    )
                    Spacer(Modifier.width(6.dp))
                    Text(
                        "返回",
                        color = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                        fontSize = 14.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }
            Column(modifier = Modifier.weight(1f)) {
                Text(title, color = TvCinema.TextPrimary, fontSize = 20.sp, fontWeight = FontWeight.Bold)
                Text(
                    "方向键上下滚动 · 返回键退出 · ${externalUrl.removePrefix("https://")}",
                    color = TvCinema.TextMuted,
                    fontSize = 12.sp,
                )
            }
            TvFocusCard(
                onClick = { AuvOfficialLinks.openInSystemBrowser(context, externalUrl) },
                cornerRadius = 999.dp,
            ) { focused ->
                Row(
                    modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(
                        Icons.AutoMirrored.Rounded.OpenInNew,
                        null,
                        tint = if (focused) TvCinema.AccentCyan else TvCinema.TextSecondary,
                        modifier = Modifier.size(15.dp),
                    )
                    Spacer(Modifier.width(6.dp))
                    Text(
                        "浏览器打开",
                        color = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Medium,
                    )
                }
            }
        }

        if (progress in 1..99) {
            LinearProgressIndicator(
                progress = { progress / 100f },
                modifier = Modifier.fillMaxWidth().height(2.5.dp).clip(RoundedCornerShape(99.dp)),
                color = TvCinema.AccentCyan,
                trackColor = TvCinema.GlassSubtle,
            )
            Spacer(Modifier.height(8.dp))
        }

        Box(
            modifier = Modifier
                .weight(1f)
                .fillMaxWidth()
                .clip(RoundedCornerShape(18.dp))
                .border(0.8.dp, TvCinema.GlassBorder, RoundedCornerShape(18.dp))
                .background(TvCinema.BgCanvas),
        ) {
            if (webViewError == null) {
                AndroidView(
                    modifier = Modifier.fillMaxSize(),
                    factory = { ctx ->
                        runCatching {
                            WebView(ctx).apply {
                                setBackgroundColor(AndroidColor.parseColor("#0B0F19"))
                                settings.javaScriptEnabled = true
                                settings.domStorageEnabled = true
                                settings.loadWithOverviewMode = true
                                settings.useWideViewPort = true
                                webChromeClient = object : WebChromeClient() {
                                    override fun onProgressChanged(view: WebView?, newProgress: Int) {
                                        progress = newProgress
                                    }
                                }
                                webViewClient = object : WebViewClient() {
                                    override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                                        webViewError = null
                                    }

                                    override fun shouldOverrideUrlLoading(
                                        view: WebView?,
                                        request: WebResourceRequest?,
                                    ): Boolean {
                                        val target = request?.url?.toString() ?: return false
                                        val isDocsHost = request.url?.host?.equals("docs.auvtv.ccwu.cc", ignoreCase = true) == true
                                        if (isDocsHost) {
                                            if (!target.contains("embed=1")) {
                                                val nextUrl = if (target.contains("?")) "$target&embed=1" else "$target?embed=1"
                                                view?.loadUrl(nextUrl)
                                                return true
                                            }
                                            return false
                                        }
                                        AuvOfficialLinks.openInSystemBrowser(ctx, target)
                                        return true
                                    }

                                    override fun onReceivedError(
                                        view: WebView?,
                                        request: WebResourceRequest?,
                                        error: WebResourceError?,
                                    ) {
                                        if (request?.isForMainFrame == true) {
                                            webViewError = error?.description?.toString()?.takeIf { it.isNotBlank() }
                                                ?: "页面加载失败，请检查网络连接"
                                        }
                                    }
                                }
                                webViewRef = this
                                loadUrl(embedUrl)
                            }
                        }.getOrElse { ex ->
                            webViewError = "当前电视系统缺少 WebView 组件（${ex.message ?: "无法初始化"}）"
                            android.view.View(ctx)
                        }
                    },
                )
            }

            webViewError?.let { errText ->
                val qrBmp = remember(externalUrl) { QrCodeBitmap.generate(externalUrl, 400) }
                Column(
                    modifier = Modifier.fillMaxSize().background(TvCinema.BgCanvas).padding(28.dp),
                    verticalArrangement = Arrangement.Center,
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Text(errText, color = TvCinema.TextPrimary, fontSize = 16.sp, fontWeight = FontWeight.Bold)
                    Spacer(Modifier.height(10.dp))
                    Text("也可使用手机扫码查看官网文档：", color = TvCinema.TextSecondary, fontSize = 13.5.sp)
                    Spacer(Modifier.height(14.dp))
                    if (qrBmp != null) {
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(14.dp))
                                .background(Color.White)
                                .padding(10.dp),
                        ) {
                            Image(
                                bitmap = qrBmp.asImageBitmap(),
                                contentDescription = title,
                                modifier = Modifier.size(160.dp),
                            )
                        }
                        Spacer(Modifier.height(10.dp))
                    }
                    Text(externalUrl, color = TvCinema.AccentCyan, fontFamily = FontFamily.Monospace, fontSize = 13.sp)
                }
            }
        }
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
