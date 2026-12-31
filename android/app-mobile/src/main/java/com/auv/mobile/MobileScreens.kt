package com.auv.mobile

import android.Manifest
import android.annotation.SuppressLint
import android.app.Activity
import android.content.pm.PackageManager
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
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.animateContentSize
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.CubicBezierEasing
import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsDraggedAsState
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.itemsIndexed as gridItemsIndexed
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.HelpOutline
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowRight
import androidx.compose.material.icons.automirrored.rounded.OpenInNew
import androidx.compose.material.icons.rounded.ArrowDropDown
import androidx.compose.material.icons.rounded.Autorenew
import androidx.compose.material.icons.rounded.Check
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Cloud
import androidx.compose.material.icons.rounded.Computer
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.DeleteSweep
import androidx.compose.material.icons.rounded.Devices
import androidx.compose.material.icons.rounded.DownloadForOffline
import androidx.compose.material.icons.rounded.ErrorOutline
import androidx.compose.material.icons.rounded.Folder
import androidx.compose.material.icons.rounded.Fullscreen
import androidx.compose.material.icons.rounded.GridView
import androidx.compose.material.icons.rounded.History
import androidx.compose.material.icons.rounded.Home
import androidx.compose.material.icons.rounded.Info
import androidx.compose.material.icons.rounded.KeyboardArrowDown
import androidx.compose.material.icons.rounded.KeyboardArrowUp
import androidx.compose.material.icons.rounded.Language
import androidx.compose.material.icons.rounded.Link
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
import androidx.compose.material.icons.rounded.Star
import androidx.compose.material.icons.rounded.SystemUpdate
import androidx.compose.material.icons.rounded.Tune
import androidx.compose.material.icons.rounded.Tv
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Snackbar
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.zIndex
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.core.content.ContextCompat
import androidx.core.graphics.drawable.toBitmap
import androidx.media3.common.util.UnstableApi
import androidx.media3.ui.PlayerView
import coil.compose.AsyncImage
import coil.request.ImageRequest
import dev.chrisbanes.haze.HazeState
import dev.chrisbanes.haze.HazeStyle
import dev.chrisbanes.haze.HazeTint
import dev.chrisbanes.haze.haze
import dev.chrisbanes.haze.hazeChild
import com.auv.core.AmbientPalette
import com.auv.core.ApkDownloadProgress
import com.auv.core.ApkUpdateDownloadController
import com.auv.core.ApkUpdateDownloadState
import com.auv.core.ApkUpdater
import com.auv.core.AuvAnalytics
import com.auv.core.AuvMediaPlayer
import com.auv.core.CategoryCatalog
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
import com.auv.core.TvBoxSite
import com.auv.core.VodDetail
import com.auv.core.VodEpisode
import com.auv.core.StreamProbeResult
import com.auv.core.VodItem
import com.auv.core.cleanSiteDisplayName
import com.auv.core.WatchHistoryItem
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

private val DOCK_TABS = listOf(
    MobileTab.HOME,
    MobileTab.CATEGORY,
    MobileTab.LIVE,
    MobileTab.SEARCH,
    MobileTab.SETTINGS,
)

private val PosterCanvasBg = Color(0xFF111827)
private val DockInactiveTint = CinemaTheme.TextMuted

@Composable
fun MobileRootScreen(vm: MobileViewModel) {
    val activeTab by vm.activeTab.collectAsState()
    val overlay by vm.overlayRoute.collectAsState()
    val toastMsg by vm.toastMessage.collectAsState()
    val qrSession by vm.qrSession.collectAsState()
    val qrProvider by vm.qrProvider.collectAsState()
    val qrPollState by vm.qrPollState.collectAsState()
    val qrStatus by vm.qrStatusText.collectAsState()
    val availableUpdate by vm.availableUpdate.collectAsState()
    val multiRepos by vm.multiRepos.collectAsState()
    val pairingSession by vm.pairingSession.collectAsState()
    val pendingPairingOverwrite by vm.pendingPairingOverwrite.collectAsState()
    val pendingSourceChange by vm.pendingSourceChange.collectAsState()
    val syncBusy by vm.syncBusy.collectAsState()
    val showCodeModalOpen by vm.showCodeModalOpen.collectAsState()
    val createPairError by vm.createPairError.collectAsState()
    val claimPairError by vm.claimPairError.collectAsState()
    val syncStatus by vm.syncStatus.collectAsState()
    val loggedInDrives by vm.loggedInSyncDrives.collectAsState()
    val pan123Busy by vm.pan123LoginBusy.collectAsState()
    val pan123Error by vm.pan123LoginError.collectAsState()
    val relayTitle by vm.relayResolvingTitle.collectAsState()

    val snackbarHostState = remember { SnackbarHostState() }
    val cfg = LocalConfiguration.current
    val isTablet = cfg.screenWidthDp >= 600
    val context = LocalContext.current
    val activity = context as? Activity
    val scope = rememberCoroutineScope()
    var lastBackPressMs by remember { mutableLongStateOf(0L) }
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
    LaunchedEffect(updateDownloadUi, lifecycleResumeTick) {
        when (val st = updateDownloadUi) {
            is ApkUpdateDownloadState.ReadyToInstall -> {
                val isForeground = lifecycleOwner.lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED)
                if (isForeground) {
                    val launched = ApkUpdater.launchApkInstaller(
                        context = context,
                        apkFile = java.io.File(st.apkPath),
                        fileProviderAuthority = st.fileProviderAuthority,
                    )
                    if (launched) {
                        ApkUpdateDownloadController.clearReadyNotification(context)
                        ApkUpdateDownloadController.consumeTerminalEvent(st.sessionId)
                        vm.dismissUpdate()
                    }
                }
            }
            is ApkUpdateDownloadState.Failed -> {
                vm.showToast(st.message)
                ApkUpdateDownloadController.consumeTerminalEvent(st.sessionId)
            }
            else -> {}
        }
    }
    var showInputCodeModal by remember { mutableStateOf(false) }
    var showDrivePickerModal by remember { mutableStateOf(false) }
    var showPan123LoginModal by remember { mutableStateOf(false) }
    var pan123AutoSelectForSync by remember { mutableStateOf(false) }
    var claimErrorEpoch by remember { mutableIntStateOf(0) }
    val showCodeModal = showCodeModalOpen || pairingSession != null

    // Lowest-priority root physical Back handler:
    // Dialogs/BottomSheets > Overlays (Player/Detail/AggPan/Relay) > Tab sub-states (Fullscreen/CloudFolder/Search/Category) > Tab Back-Stack > Double-Back Exit
    BackHandler(enabled = overlay == MobileOverlayRoute.None && relayTitle == null) {
        if (!vm.navigateBackTab()) {
            val now = SystemClock.elapsedRealtime()
            if (now - lastBackPressMs < 2000L) {
                activity?.finish()
            } else {
                lastBackPressMs = now
                vm.showToast("再按一次返回退出应用")
            }
        }
    }

    val openDriveLogin: (SyncDriveProvider, Boolean) -> Unit = { provider, autoSelect ->
        if (provider.usesAccountPassword) {
            pan123AutoSelectForSync = autoSelect
            vm.clearPan123LoginError()
            showPan123LoginModal = true
        } else {
            vm.startCloudQr(provider.key, autoSelectAsSyncDrive = autoSelect)
        }
    }

    val openShowCodeModal: () -> Unit = {
        showInputCodeModal = false
        vm.openShowCodeModal()
    }

    val openInputCodeModal: () -> Unit = {
        vm.dismissPairingSession()
        vm.clearClaimError()
        showInputCodeModal = true
    }

    LaunchedEffect(toastMsg) {
        if (!toastMsg.isNullOrBlank()) {
            snackbarHostState.showSnackbar(toastMsg!!)
            vm.clearToast()
        }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .cinemaAmbientCanvas(),
    ) {
        when (val route = overlay) {
            is MobileOverlayRoute.OfflineCache -> {
                MobileOfflineCacheScreen(
                    vm = vm,
                    onBack = { vm.dismissOverlay() },
                )
            }
            is MobileOverlayRoute.WebView -> {
                MobileWebViewScreen(
                    title = route.title,
                    embedUrl = route.url,
                    externalUrl = route.externalUrl,
                    onBack = { vm.dismissOverlay() },
                    onShowToast = { vm.showToast(it) },
                )
            }
            is MobileOverlayRoute.Player -> {
                MobilePlayerScreen(
                    vm = vm,
                    detail = route.detail,
                    initialLineIndex = route.lineIndex,
                    initialEpisodeIndex = route.episodeIndex,
                    startPositionMs = route.startPositionMs,
                    pendingEpisodeName = route.pendingEpisodeName,
                    hydrationSeq = route.hydrationSeq,
                    pendingHistoryItem = route.pendingHistoryItem,
                    offlineEntryId = route.offlineEntryId,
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
            is MobileOverlayRoute.Detail -> {
                MobileDetailScreen(
                    vm = vm,
                    titleHint = route.titleHint,
                    onBack = { vm.dismissOverlay() },
                )
            }
            is MobileOverlayRoute.AggregatePan -> {
                MobileAggregatePanScreen(
                    vm = vm,
                    siteKey = route.siteKey,
                    siteName = route.siteName,
                    keyword = route.keyword,
                    onBack = { vm.dismissOverlay() },
                )
            }
            MobileOverlayRoute.None -> {
                val contentBody: @Composable (Modifier) -> Unit = { mod ->
                    Box(modifier = mod) {
                        when (activeTab) {
                            MobileTab.HOME -> MobileHomeScreen(vm)
                            MobileTab.CATEGORY -> MobileCategoryScreen(vm)
                            MobileTab.LIVE -> MobileLiveScreen(vm)
                            MobileTab.SEARCH -> MobileSearchScreen(vm)
                            MobileTab.HISTORY -> MobileHistoryScreen(
                                vm = vm,
                                onBack = { vm.navigateBackTab() },
                            )
                            MobileTab.SETTINGS -> MobileSettingsScreen(
                                vm = vm,
                                onOpenShowCodeModal = openShowCodeModal,
                                onOpenInputCodeModal = openInputCodeModal,
                                onOpenDrivePicker = { showDrivePickerModal = true },
                                onRequestDriveLogin = { prov -> openDriveLogin(prov, false) },
                                onLoginDriveForSync = { prov -> openDriveLogin(prov, true) },
                            )
                        }
                    }
                }

                if (isTablet) {
                    Row(modifier = Modifier.fillMaxSize()) {
                        TabletSideDock(activeTab = activeTab, onSelect = { vm.selectTab(it) })
                        contentBody(Modifier.weight(1f).fillMaxHeight())
                    }
                } else {
                    val dockHazeState = remember { HazeState() }
                    Box(modifier = Modifier.fillMaxSize()) {
                        contentBody(
                            Modifier
                                .fillMaxSize()
                                .haze(state = dockHazeState),
                        )
                        if (activeTab != MobileTab.HISTORY) {
                            PhoneBottomDock(
                                activeTab = activeTab,
                                onSelect = { vm.selectTab(it) },
                                hazeState = dockHazeState,
                                modifier = Modifier.align(Alignment.BottomCenter),
                            )
                        }
                    }
                }
            }
        }

        // Cross-source seamless resume resolving frosted overlay
        relayTitle?.let { title ->
            BackHandler { vm.cancelRelayResolve() }
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(Color(0xA6070A12))
                    .clickable(enabled = false) {},
                contentAlignment = Alignment.Center,
            ) {
                Column(
                    modifier = Modifier
                        .padding(28.dp)
                        .frostedModalSurface(RoundedCornerShape(22.dp))
                        .padding(horizontal = 26.dp, vertical = 22.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    CircularProgressIndicator(color = CinemaTheme.AccentCyan, strokeWidth = 2.5.dp, modifier = Modifier.size(32.dp))
                    Spacer(Modifier.height(14.dp))
                    Text("正在打开...", color = CinemaTheme.TextPrimary, fontWeight = FontWeight.Bold, fontSize = 15.sp)
                    Spacer(Modifier.height(4.dp))
                    Text("《$title》", color = CinemaTheme.AccentCyan, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    Spacer(Modifier.height(14.dp))
                    TextButton(onClick = { vm.cancelRelayResolve() }) {
                        Text("取消", color = CinemaTheme.TextSecondary, fontSize = 13.sp)
                    }
                }
            }
        }

        SnackbarHost(
            hostState = snackbarHostState,
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .navigationBarsPadding()
                .padding(bottom = if (overlay == MobileOverlayRoute.None && !isTablet) 78.dp else 18.dp, start = 16.dp, end = 16.dp),
        ) { data ->
            Snackbar(
                snackbarData = data,
                containerColor = CinemaTheme.SurfacePanel,
                contentColor = CinemaTheme.TextPrimary,
                shape = RoundedCornerShape(16.dp),
            )
        }

        // Independent Modal 1: 本机匹配码 (No Tabs!)
        if (showCodeModal) {
            MobileShowCodeDialog(
                session = pairingSession,
                busy = syncBusy,
                error = createPairError,
                onRetry = { vm.generatePairingCode() },
                onDismiss = { vm.dismissPairingSession() },
            )
        }

        // Independent Modal 2: 关联设备 (No Tabs!)
        if (showInputCodeModal) {
            MobileInputCodeDialog(
                busy = syncBusy,
                error = claimPairError,
                resetEpoch = claimErrorEpoch,
                onClearError = { vm.clearClaimError() },
                onSubmit = { digits ->
                    vm.claimPairingCode(
                        code = digits,
                        onCompleted = {
                            showInputCodeModal = false
                        },
                        onFailed = { claimErrorEpoch += 1 },
                    )
                },
                onDismiss = {
                    vm.cancelPairingOperations()
                    showInputCodeModal = false
                },
            )
        }

        // Sync Drive Picker / Login Modal
        if (showDrivePickerModal) {
            MobileSyncDrivePickerDialog(
                loggedInDrives = loggedInDrives,
                activeProviderKey = syncStatus.syncDriveProvider,
                onSelectLoggedDrive = { prov ->
                    showDrivePickerModal = false
                    vm.selectSyncDrive(prov.key)
                },
                onLoginDrive = { prov ->
                    showDrivePickerModal = false
                    openDriveLogin(prov, true)
                },
                onDismiss = { showDrivePickerModal = false },
            )
        }

        // 123 Cloud Account Login Modal
        if (showPan123LoginModal) {
            MobilePan123LoginDialog(
                busy = pan123Busy,
                error = pan123Error,
                onSubmit = { passport, password ->
                    vm.loginPan123(
                        passport = passport,
                        password = password,
                        autoSelectAsSyncDrive = pan123AutoSelectForSync,
                        onSuccess = { showPan123LoginModal = false },
                    )
                },
                onDismiss = {
                    vm.clearPan123LoginError()
                    showPan123LoginModal = false
                },
            )
        }

        // Branch 3: Source conflict confirmation modal when claiming a 6-digit code
        if (pendingPairingOverwrite != null) {
            MobileFrostedConfirmDialog(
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
            MobileFrostedConfirmDialog(
                title = "更换片源将断开本机关联",
                body = "当前设备已与其他设备关联同步。更换片源后，本机将自动从当前设备组取消关联（其他已关联设备的数据不受影响）。",
                cancelLabel = "取消",
                confirmLabel = "断开关联并换源",
                onCancel = { vm.cancelPendingSourceChange() },
                onConfirm = { vm.confirmDisconnectAndChangeSource() },
            )
        }

        if (multiRepos.isNotEmpty()) {
            AlertDialog(
                onDismissRequest = { vm.clearMultiRepos() },
                containerColor = CinemaTheme.SurfacePanel,
                shape = RoundedCornerShape(22.dp),
                title = { Text("选择多仓子线路", color = CinemaTheme.TextPrimary, fontWeight = FontWeight.Bold, fontSize = 17.sp) },
                text = {
                    LazyColumn(modifier = Modifier.height(300.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                        items(multiRepos) { entry ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .frostedGlass(RoundedCornerShape(14.dp))
                                    .clickable {
                                        vm.clearMultiRepos()
                                        vm.applyVodSubscription(entry.url)
                                    }
                                    .padding(horizontal = 14.dp, vertical = 12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween,
                            ) {
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(entry.name, color = CinemaTheme.TextPrimary, fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
                                    Text(entry.url, color = CinemaTheme.TextMuted, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                }
                                Icon(Icons.AutoMirrored.Rounded.KeyboardArrowRight, null, tint = CinemaTheme.TextSecondary)
                            }
                        }
                    }
                },
                confirmButton = {
                    TextButton(onClick = { vm.clearMultiRepos() }) {
                        Text("关闭", color = CinemaTheme.TextSecondary)
                    }
                },
            )
        }

        qrSession?.let { session ->
            val qrBitmap = remember(session.qrContent, session.qrImageUrl) {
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

            AlertDialog(
                onDismissRequest = { vm.cancelCloudQr() },
                containerColor = CinemaTheme.SurfacePanel,
                shape = RoundedCornerShape(24.dp),
                title = {
                    Text(
                        text = "登录$driveLabel",
                        color = CinemaTheme.TextPrimary,
                        fontWeight = FontWeight.Bold,
                        fontSize = 18.sp,
                    )
                },
                text = {
                    Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.fillMaxWidth()) {
                        Box(
                            modifier = Modifier
                                .size(234.dp)
                                .clip(RoundedCornerShape(18.dp))
                                .background(Color.White)
                                .border(
                                    width = 1.5.dp,
                                    color = when {
                                        isScanned || isConfirmed -> Color(0xFF22C55E)
                                        isExpired || isError -> Color(0x66F87171)
                                        else -> CinemaTheme.AccentCyanBorder
                                    },
                                    shape = RoundedCornerShape(18.dp),
                                ),
                            contentAlignment = Alignment.Center,
                        ) {
                            if (isLoading) {
                                CircularProgressIndicator(color = CinemaTheme.AccentCyan, strokeWidth = 2.6.dp)
                            } else {
                                val qrMod = Modifier
                                    .size(210.dp)
                                    .then(if (hasMask) Modifier.blur(4.dp).alpha(0.26f) else Modifier)
                                if (!session.qrImageUrl.isNullOrBlank()) {
                                    AsyncImage(
                                        model = vm.repo.buildPosterProxyUrl(session.qrImageUrl!!),
                                        contentDescription = "网盘二维码",
                                        contentScale = ContentScale.Fit,
                                        modifier = qrMod,
                                    )
                                } else if (qrBitmap != null) {
                                    Image(
                                        bitmap = qrBitmap.asImageBitmap(),
                                        contentDescription = "网盘二维码",
                                        modifier = qrMod,
                                    )
                                } else {
                                    CircularProgressIndicator(color = CinemaTheme.AccentCyan)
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
                                            .size(60.dp)
                                            .shadow(14.dp, CircleShape, ambientColor = Color(0x8022C55E), spotColor = Color(0x8022C55E))
                                            .clip(CircleShape)
                                            .background(
                                                Brush.linearGradient(
                                                    listOf(Color(0xFF22C55E), Color(0xFF10B981)),
                                                ),
                                            ),
                                        contentAlignment = Alignment.Center,
                                    ) {
                                        Icon(
                                            imageVector = Icons.Rounded.Check,
                                            contentDescription = if (isConfirmed) "登录成功" else "扫码成功",
                                            tint = Color.White,
                                            modifier = Modifier.size(34.dp),
                                        )
                                    }
                                    Spacer(Modifier.height(12.dp))
                                    Text(
                                        text = if (isConfirmed) "登录成功" else "扫码成功",
                                        color = Color(0xFF4ADE80),
                                        fontWeight = FontWeight.Bold,
                                        fontSize = 17.sp,
                                    )
                                    Spacer(Modifier.height(4.dp))
                                    Text(
                                        text = if (isConfirmed) "正在进入…" else "请在手机端点击确认登录",
                                        color = Color(0xDDF4F7FC),
                                        fontSize = 12.5.sp,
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
                                    Box(
                                        modifier = Modifier
                                            .size(50.dp)
                                            .clip(CircleShape)
                                            .background(if (isError) Color(0x28F87171) else CinemaTheme.AccentCyanSoft)
                                            .border(
                                                1.dp,
                                                if (isError) Color(0x66F87171) else CinemaTheme.AccentCyanBorder,
                                                CircleShape,
                                            ),
                                        contentAlignment = Alignment.Center,
                                    ) {
                                        Icon(
                                            imageVector = if (isError) Icons.Rounded.ErrorOutline else Icons.Rounded.Refresh,
                                            contentDescription = null,
                                            tint = if (isError) CinemaTheme.Danger else CinemaTheme.AccentCyan,
                                            modifier = Modifier.size(26.dp),
                                        )
                                    }
                                    Spacer(Modifier.height(10.dp))
                                    Text(
                                        text = if (isExpired) "二维码已过期" else "授权未完成",
                                        color = CinemaTheme.TextPrimary,
                                        fontWeight = FontWeight.Bold,
                                        fontSize = 15.sp,
                                    )
                                    Spacer(Modifier.height(10.dp))
                                    WhitePrimaryPill(label = "点击刷新", icon = Icons.Rounded.Refresh) {
                                        vm.refreshCloudQr()
                                    }
                                }
                            }
                        }

                        Spacer(Modifier.height(14.dp))
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.Center,
                        ) {
                            if (isScanned) {
                                Icon(
                                    imageVector = Icons.Rounded.Smartphone,
                                    contentDescription = null,
                                    tint = Color(0xFF4ADE80),
                                    modifier = Modifier.size(16.dp),
                                )
                                Spacer(Modifier.width(5.dp))
                            } else if (isConfirmed) {
                                Icon(
                                    imageVector = Icons.Rounded.Check,
                                    contentDescription = null,
                                    tint = Color(0xFF4ADE80),
                                    modifier = Modifier.size(16.dp),
                                )
                                Spacer(Modifier.width(5.dp))
                            }
                            Text(
                                text = qrStatus.ifBlank { session.hint },
                                color = when {
                                    isScanned || isConfirmed -> Color(0xFF4ADE80)
                                    isError -> CinemaTheme.Danger
                                    else -> CinemaTheme.TextSecondary
                                },
                                fontSize = 13.sp,
                                fontWeight = if (isScanned || isConfirmed) FontWeight.SemiBold else FontWeight.Normal,
                                textAlign = TextAlign.Center,
                            )
                        }
                    }
                },
                dismissButton = {
                    TextButton(onClick = { vm.refreshCloudQr() }) {
                        Text(if (isScanned) "重新扫码" else "刷新二维码", color = CinemaTheme.AccentCyan)
                    }
                },
                confirmButton = {
                    TextButton(onClick = { vm.cancelCloudQr() }) {
                        Text("取消", color = CinemaTheme.TextSecondary)
                    }
                },
            )
        }

        availableUpdate?.let { upd ->
            val versionTag = "v${upd.version.trimStart('v', 'V')}"
            AlertDialog(
                onDismissRequest = {
                    if (downloadState == null) vm.dismissUpdate()
                },
                containerColor = CinemaTheme.SurfacePanel,
                shape = RoundedCornerShape(22.dp),
                title = {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = "发现新版本",
                            color = CinemaTheme.TextPrimary,
                            fontSize = 18.sp,
                            fontWeight = FontWeight.Bold,
                            maxLines = 1,
                            softWrap = false,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                        Spacer(Modifier.width(10.dp))
                        Box(
                            modifier = Modifier
                                .clip(RoundedCornerShape(999.dp))
                                .background(CinemaTheme.AccentCyanSoft)
                                .border(1.dp, CinemaTheme.AccentCyanBorder, RoundedCornerShape(999.dp))
                                .padding(horizontal = 10.dp, vertical = 3.dp),
                        ) {
                            Text(
                                text = versionTag,
                                color = CinemaTheme.AccentCyan,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.SemiBold,
                                style = TextStyle(fontFeatureSettings = "tnum"),
                                maxLines = 1,
                                softWrap = false,
                            )
                        }
                    }
                },
                text = {
                    Column(modifier = Modifier.fillMaxWidth()) {
                        Text(
                            text = upd.notes.ifBlank { "包含最新播放与界面优化，建议更新。" },
                            color = CinemaTheme.TextSecondary,
                            fontSize = 13.sp,
                            lineHeight = 19.sp,
                            maxLines = 5,
                            overflow = TextOverflow.Ellipsis,
                        )
                        downloadState?.let { ds ->
                            Spacer(Modifier.height(14.dp))
                            MobileUpdateDownloadProgressCard(ds = ds)
                        }
                    }
                },
                confirmButton = {
                    val readyUpdate = updateDownloadUi as? ApkUpdateDownloadState.ReadyToInstall
                    WhitePrimaryPill(
                        label = when {
                            downloadState != null -> "下载中"
                            readyUpdate != null -> "立即安装"
                            else -> "立即更新"
                        },
                        enabled = downloadState == null,
                        onClick = {
                            if (readyUpdate != null) {
                                val launched = ApkUpdater.launchApkInstaller(
                                    context = context,
                                    apkFile = java.io.File(readyUpdate.apkPath),
                                    fileProviderAuthority = readyUpdate.fileProviderAuthority,
                                )
                                if (launched) {
                                    ApkUpdateDownloadController.clearReadyNotification(context)
                                    ApkUpdateDownloadController.consumeTerminalEvent(readyUpdate.sessionId)
                                    vm.dismissUpdate()
                                } else {
                                    vm.showToast("无法拉起安装器，请检查安装未知应用权限")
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
                    )
                },
                dismissButton = {
                    TextButton(
                        onClick = {
                            if (downloadState != null) {
                                ApkUpdateDownloadController.cancelDownload(context)
                            } else {
                                vm.dismissUpdate()
                            }
                        },
                    ) {
                        Text(if (downloadState != null) "取消下载" else "稍后再说", color = CinemaTheme.TextMuted)
                    }
                },
            )
        }
    }
}

@Composable
private fun MobileUpdateDownloadProgressCard(ds: ApkDownloadProgress) {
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
        label = "mobileUpdateProgress",
    )

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .background(Color(0x94090F1D))
            .border(1.dp, CinemaTheme.HairlineStrong, RoundedCornerShape(14.dp))
            .padding(horizontal = 14.dp, vertical = 12.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = statusLabel,
                color = CinemaTheme.TextPrimary,
                fontSize = 13.sp,
                fontWeight = FontWeight.Medium,
                maxLines = 1,
                softWrap = false,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            Spacer(Modifier.width(12.dp))
            Text(
                text = percentText,
                color = if (isPreparing) CinemaTheme.TextMuted else CinemaTheme.TextPrimary,
                fontSize = 20.sp,
                lineHeight = 24.sp,
                fontWeight = FontWeight.Bold,
                style = TextStyle(fontFeatureSettings = "tnum"),
                maxLines = 1,
                softWrap = false,
            )
        }

        Spacer(Modifier.height(10.dp))
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(6.dp)
                .clip(RoundedCornerShape(999.dp))
                .background(Color(0x2E94E2FF)),
        ) {
            Box(
                modifier = Modifier
                    .fillMaxWidth(animatedBarProgress.coerceIn(0f, 1f))
                    .fillMaxHeight()
                    .clip(RoundedCornerShape(999.dp))
                    .background(CinemaTheme.ProgressGradientBrush),
            )
        }

        Spacer(Modifier.height(12.dp))
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(1.dp)
                .background(CinemaTheme.Hairline),
        )
        Spacer(Modifier.height(10.dp))

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = "下载速度",
                color = CinemaTheme.TextMuted,
                fontSize = 12.sp,
                maxLines = 1,
                softWrap = false,
            )
            Spacer(Modifier.width(12.dp))
            Text(
                text = speedText,
                color = if (isPreparing) CinemaTheme.TextMuted else CinemaTheme.AccentCyan,
                fontSize = 13.sp,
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
                color = CinemaTheme.TextMuted,
                fontSize = 12.sp,
                maxLines = 1,
                softWrap = false,
            )
            Spacer(Modifier.width(12.dp))
            Text(
                text = sizeText,
                color = if (sizeText == "—") CinemaTheme.TextMuted else CinemaTheme.TextSecondary,
                fontSize = 13.sp,
                fontWeight = FontWeight.Medium,
                style = TextStyle(fontFeatureSettings = "tnum"),
                maxLines = 1,
                softWrap = false,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

@Composable
private fun MobileFrostedConfirmDialog(
    title: String,
    body: String,
    cancelLabel: String,
    confirmLabel: String,
    onCancel: () -> Unit,
    onConfirm: () -> Unit,
) {
    AlertDialog(
        onDismissRequest = onCancel,
        containerColor = CinemaTheme.SurfacePanel,
        shape = RoundedCornerShape(22.dp),
        title = {
            Text(
                text = title,
                color = CinemaTheme.TextPrimary,
                fontWeight = FontWeight.Bold,
                fontSize = 17.sp,
            )
        },
        text = {
            Text(
                text = body,
                color = CinemaTheme.TextSecondary,
                fontSize = 13.5.sp,
                lineHeight = 20.sp,
            )
        },
        confirmButton = {
            WhitePrimaryPill(label = confirmLabel, onClick = onConfirm)
        },
        dismissButton = {
            TextButton(onClick = onCancel) {
                Text(cancelLabel, color = CinemaTheme.TextSecondary)
            }
        },
    )
}

/**
 * Independent Modal 1: 本机匹配码 (WeChat Input Method style, strictly no tabs).
 */
@Composable
private fun MobileShowCodeDialog(
    session: PairingCodeSession?,
    busy: Boolean,
    error: String?,
    onRetry: () -> Unit,
    onDismiss: () -> Unit,
) {
    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(
            usePlatformDefaultWidth = false,
            decorFitsSystemWindows = false,
            dismissOnBackPress = true,
            dismissOnClickOutside = true,
        ),
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Color(0xA6070A12))
                .clickable(
                    interactionSource = remember { MutableInteractionSource() },
                    indication = null,
                    onClick = onDismiss,
                )
                .systemBarsPadding()
                .imePadding()
                .padding(horizontal = 24.dp, vertical = 16.dp),
            contentAlignment = Alignment.Center,
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .widthIn(max = 380.dp)
                    .frostedModalSurface(RoundedCornerShape(24.dp))
                    .verticalScroll(rememberScrollState())
                    .clickable(
                        interactionSource = remember { MutableInteractionSource() },
                        indication = null,
                        onClick = {},
                    )
                    .padding(horizontal = 22.dp, vertical = 20.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Box(modifier = Modifier.fillMaxWidth()) {
                    Box(
                        modifier = Modifier
                            .align(Alignment.CenterEnd)
                            .size(30.dp)
                            .clip(CircleShape)
                            .background(CinemaTheme.GlassFill)
                            .border(0.75.dp, CinemaTheme.GlassBorder, CircleShape)
                            .clickable(onClick = onDismiss),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(Icons.Rounded.Close, "关闭", tint = CinemaTheme.TextSecondary, modifier = Modifier.size(16.dp))
                    }
                }

                Text(
                    text = "本机匹配码",
                    color = CinemaTheme.TextPrimary,
                    fontWeight = FontWeight.Bold,
                    fontSize = 19.sp,
                    textAlign = TextAlign.Center,
                )
                Spacer(Modifier.height(6.dp))

                if (session == null) {
                    Text(
                        text = "匹配码5分钟内有效",
                        color = CinemaTheme.TextMuted,
                        fontSize = 13.sp,
                        textAlign = TextAlign.Center,
                    )
                    Spacer(Modifier.height(24.dp))
                    if (busy) {
                        CircularProgressIndicator(
                            color = CinemaTheme.AccentCyan,
                            strokeWidth = 2.4.dp,
                            modifier = Modifier.size(30.dp),
                        )
                        Spacer(Modifier.height(14.dp))
                        Text(
                            text = "正在获取匹配码...",
                            color = CinemaTheme.IceCrystal,
                            fontSize = 13.sp,
                        )
                        Spacer(Modifier.height(22.dp))
                        FrostedGlassPill(label = "取消", onClick = onDismiss)
                    } else {
                        Text(
                            text = error ?: "获取匹配码失败，请检查网络或网盘登录后重试",
                            color = CinemaTheme.Danger,
                            fontSize = 13.sp,
                            textAlign = TextAlign.Center,
                            lineHeight = 19.sp,
                        )
                        Spacer(Modifier.height(20.dp))
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            WhitePrimaryPill(
                                label = "重新获取",
                                icon = Icons.Rounded.Refresh,
                                onClick = onRetry,
                            )
                            FrostedGlassPill(label = "关闭", onClick = onDismiss)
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
                            "匹配码已过期，请重新获取"
                        },
                        color = if (remainSec > 0L) CinemaTheme.TextSecondary else CinemaTheme.Danger,
                        fontSize = 13.sp,
                        textAlign = TextAlign.Center,
                    )

                    Spacer(Modifier.height(22.dp))

                    // 6 independent rounded aurora-cyan digit boxes
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        repeat(6) { idx ->
                            val digit = clean.getOrNull(idx)?.toString() ?: "0"
                            val digitShape = RoundedCornerShape(12.dp)
                            Box(
                                modifier = Modifier
                                    .weight(1f)
                                    .height(54.dp)
                                    .then(
                                        if (remainSec > 0L) {
                                            Modifier
                                                .clip(digitShape)
                                                .background(CinemaTheme.CyanDigitBoxBrush)
                                                .border(1.1.dp, CinemaTheme.AccentCyanBorder, digitShape)
                                        } else {
                                            Modifier.frostedGlass(
                                                shape = digitShape,
                                                elevated = false,
                                                borderWidth = 0.9.dp,
                                            )
                                        },
                                    ),
                                contentAlignment = Alignment.Center,
                            ) {
                                Text(
                                    text = digit,
                                    color = if (remainSec > 0L) CinemaTheme.AccentCyan else CinemaTheme.TextMuted,
                                    fontFamily = FontFamily.Monospace,
                                    fontWeight = FontWeight.ExtraBold,
                                    fontSize = 24.sp,
                                )
                            }
                        }
                    }

                    Spacer(Modifier.height(20.dp))

                    if (remainSec <= 0L) {
                        WhitePrimaryPill(
                            label = "重新获取",
                            icon = Icons.Rounded.Refresh,
                            onClick = onRetry,
                        )
                    } else {
                        Text(
                            text = "请在你的另一台设备中进入「设置 → 我的设备 → 关联设备」输入上方匹配码关联",
                            color = CinemaTheme.TextMuted,
                            fontSize = 12.5.sp,
                            lineHeight = 19.sp,
                            textAlign = TextAlign.Center,
                        )
                    }
                }
                Spacer(Modifier.height(4.dp))
            }
        }
    }
}

/**
 * Independent Modal 2: 关联设备 — 请输入另一台设备的匹配码 (WeChat Input Method style, strictly no tabs).
 */
@Composable
private fun MobileInputCodeDialog(
    busy: Boolean,
    error: String?,
    resetEpoch: Int,
    onClearError: () -> Unit,
    onSubmit: (String) -> Unit,
    onDismiss: () -> Unit,
) {
    var codeInput by remember { mutableStateOf("") }
    var showGuide by remember { mutableStateOf(false) }
    val focusRequester = remember { FocusRequester() }

    LaunchedEffect(Unit) {
        delay(120)
        runCatching { focusRequester.requestFocus() }
    }

    LaunchedEffect(resetEpoch) {
        if (resetEpoch > 0) {
            codeInput = ""
            delay(80)
            runCatching { focusRequester.requestFocus() }
        }
    }

    Dialog(
        onDismissRequest = onDismiss,
        properties = DialogProperties(
            usePlatformDefaultWidth = false,
            decorFitsSystemWindows = false,
            dismissOnBackPress = true,
            dismissOnClickOutside = true,
        ),
    ) {
        Box(
            modifier = Modifier
                .fillMaxSize()
                .background(Color(0xA6070A12))
                .clickable(
                    interactionSource = remember { MutableInteractionSource() },
                    indication = null,
                    onClick = onDismiss,
                )
                .systemBarsPadding()
                .imePadding()
                .padding(horizontal = 24.dp, vertical = 16.dp),
            contentAlignment = Alignment.Center,
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .widthIn(max = 380.dp)
                    .frostedModalSurface(RoundedCornerShape(24.dp))
                    .verticalScroll(rememberScrollState())
                    .clickable(
                        interactionSource = remember { MutableInteractionSource() },
                        indication = null,
                        onClick = {},
                    )
                    .padding(horizontal = 22.dp, vertical = 20.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                Box(modifier = Modifier.fillMaxWidth()) {
                    Box(
                        modifier = Modifier
                            .align(Alignment.CenterEnd)
                            .size(30.dp)
                            .clip(CircleShape)
                            .background(CinemaTheme.GlassFill)
                            .border(0.75.dp, CinemaTheme.GlassBorder, CircleShape)
                            .clickable(onClick = onDismiss),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(Icons.Rounded.Close, "关闭", tint = CinemaTheme.TextSecondary, modifier = Modifier.size(16.dp))
                    }
                }

                Text(
                    text = "请输入另一台设备的匹配码",
                    color = CinemaTheme.TextPrimary,
                    fontWeight = FontWeight.Bold,
                    fontSize = 18.sp,
                    textAlign = TextAlign.Center,
                )
                Spacer(Modifier.height(6.dp))
                Text(
                    text = "在另一台设备的「设置 → 我的设备」页面查看匹配码",
                    color = CinemaTheme.TextMuted,
                    fontSize = 12.5.sp,
                    textAlign = TextAlign.Center,
                )
                Spacer(Modifier.height(22.dp))

                // 6 independent rounded aurora-cyan input boxes (auto-submits on 6th digit)
                Box(contentAlignment = Alignment.Center, modifier = Modifier.fillMaxWidth()) {
                    BasicTextField(
                        value = codeInput,
                        onValueChange = { next ->
                            if (busy) return@BasicTextField
                            val digits = next.filter { it.isDigit() }.take(6)
                            if (digits != codeInput) {
                                if (!error.isNullOrBlank()) onClearError()
                                codeInput = digits
                                if (digits.length == 6) {
                                    onSubmit(digits)
                                }
                            }
                        },
                        singleLine = true,
                        keyboardOptions = KeyboardOptions(
                            keyboardType = KeyboardType.Number,
                            imeAction = ImeAction.Done,
                        ),
                        keyboardActions = KeyboardActions(
                            onDone = { if (codeInput.length == 6 && !busy) onSubmit(codeInput) },
                        ),
                        textStyle = TextStyle(color = Color.Transparent, fontSize = 1.sp),
                        cursorBrush = SolidColor(Color.Transparent),
                        modifier = Modifier
                            .fillMaxWidth()
                            .height(54.dp)
                            .focusRequester(focusRequester),
                        decorationBox = { inner ->
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                repeat(6) { idx ->
                                    val ch = codeInput.getOrNull(idx)?.toString().orEmpty()
                                    val isCurrent = idx == codeInput.length && !busy
                                    val boxShape = RoundedCornerShape(12.dp)
                                    val boxBgMod = when {
                                        isCurrent -> Modifier
                                            .background(CinemaTheme.AccentCyanSoft)
                                            .border(1.5.dp, SolidColor(CinemaTheme.AccentCyan), boxShape)
                                        ch.isNotEmpty() -> Modifier
                                            .background(CinemaTheme.CyanDigitBoxBrush)
                                            .border(1.1.dp, SolidColor(CinemaTheme.AccentCyanBorder), boxShape)
                                        else -> Modifier
                                            .background(CinemaTheme.GlassSurfaceBrush)
                                            .border(0.9.dp, CinemaTheme.GlassBorderBrush, boxShape)
                                    }
                                    Box(
                                        modifier = Modifier
                                            .weight(1f)
                                            .height(54.dp)
                                            .clip(boxShape)
                                            .then(boxBgMod),
                                        contentAlignment = Alignment.Center,
                                    ) {
                                        Text(
                                            text = ch,
                                            color = CinemaTheme.AccentCyan,
                                            fontFamily = FontFamily.Monospace,
                                            fontWeight = FontWeight.ExtraBold,
                                            fontSize = 24.sp,
                                        )
                                    }
                                }
                            }
                            inner()
                        },
                    )
                }

                Spacer(Modifier.height(16.dp))

                if (busy) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        CircularProgressIndicator(
                            color = CinemaTheme.AccentCyan,
                            strokeWidth = 2.dp,
                            modifier = Modifier.size(16.dp),
                        )
                        Text("正在关联并同步数据...", color = CinemaTheme.IceCrystal, fontSize = 12.5.sp)
                        TextButton(onClick = onDismiss) {
                            Text("取消", color = CinemaTheme.TextSecondary, fontSize = 12.5.sp)
                        }
                    }
                } else if (!error.isNullOrBlank()) {
                    Text(
                        text = error,
                        color = CinemaTheme.Danger,
                        fontSize = 12.5.sp,
                        textAlign = TextAlign.Center,
                        lineHeight = 18.sp,
                    )
                }

                Spacer(Modifier.height(10.dp))

                Text(
                    text = "如何找到设备匹配码",
                    color = CinemaTheme.AccentCyan,
                    fontSize = 12.5.sp,
                    textDecoration = TextDecoration.Underline,
                    modifier = Modifier
                        .clip(RoundedCornerShape(8.dp))
                        .clickable { showGuide = !showGuide }
                        .padding(horizontal = 8.dp, vertical = 4.dp),
                )

                AnimatedVisibility(visible = showGuide) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(top = 10.dp)
                            .frostedGlass(RoundedCornerShape(14.dp))
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                        verticalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        Text(
                            text = "1. 确保两台设备登录并选择了同一个同步网盘",
                            color = CinemaTheme.TextSecondary,
                            fontSize = 12.sp,
                            lineHeight = 17.sp,
                        )
                        Text(
                            text = "2. 在另一台设备打开「设置 → 我的设备」，点击「查看匹配码」即可看到 6 位数字",
                            color = CinemaTheme.TextSecondary,
                            fontSize = 12.sp,
                            lineHeight = 17.sp,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun MobileSyncDrivePickerDialog(
    loggedInDrives: List<LoggedInSyncDrive>,
    activeProviderKey: String?,
    onSelectLoggedDrive: (SyncDriveProvider) -> Unit,
    onLoginDrive: (SyncDriveProvider) -> Unit,
    onDismiss: () -> Unit,
) {
    val loggedMap = remember(loggedInDrives) { loggedInDrives.associateBy { it.provider } }
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = CinemaTheme.SurfacePanel,
        shape = RoundedCornerShape(22.dp),
        title = {
            Column {
                Text("选择同步网盘", color = CinemaTheme.TextPrimary, fontWeight = FontWeight.Bold, fontSize = 17.sp)
                Spacer(Modifier.height(3.dp))
                Text("同步数据保存在你的个人网盘", color = CinemaTheme.TextMuted, fontSize = 12.sp)
            }
        },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SyncDriveProvider.entries.forEach { provider ->
                    val logged = loggedMap[provider]
                    val isCurrent = provider.key == activeProviderKey && logged != null
                    val rowShape = RoundedCornerShape(14.dp)
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .then(
                                if (isCurrent) {
                                    Modifier.cyanSelectedGlass(rowShape)
                                } else {
                                    Modifier.frostedGlass(rowShape)
                                },
                            )
                            .clickable {
                                if (logged != null) onSelectLoggedDrive(provider) else onLoginDrive(provider)
                            }
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        MobileNetdiskBrandBadge(provider = provider, size = 34.dp)
                        Spacer(Modifier.width(12.dp))
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                provider.displayName,
                                color = if (isCurrent) CinemaTheme.AccentCyan else CinemaTheme.TextPrimary,
                                fontWeight = FontWeight.SemiBold,
                                fontSize = 14.sp,
                            )
                            Text(
                                text = when {
                                    isCurrent -> logged?.nickname?.takeIf { it.isNotBlank() }?.let { "当前使用 · $it" } ?: "当前使用"
                                    logged != null -> logged.nickname?.takeIf { it.isNotBlank() } ?: "已登录 · 点击切换"
                                    provider.usesAccountPassword -> "未登录 · 账号密码登录"
                                    else -> "未登录 · 扫码登录"
                                },
                                color = if (isCurrent) CinemaTheme.Success else CinemaTheme.TextMuted,
                                fontSize = 11.5.sp,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        if (isCurrent) {
                            Icon(Icons.Rounded.Check, null, tint = CinemaTheme.AccentCyan, modifier = Modifier.size(18.dp))
                        } else if (logged == null) {
                            Box(
                                modifier = Modifier
                                    .cyanSelectedGlass(RoundedCornerShape(999.dp), borderWidth = 0.85.dp)
                                    .padding(horizontal = 10.dp, vertical = 4.dp),
                            ) {
                                Text("去登录", color = CinemaTheme.AccentCyan, fontSize = 11.5.sp, fontWeight = FontWeight.Medium)
                            }
                        }
                    }
                }
            }
        },
        confirmButton = {
            TextButton(onClick = onDismiss) {
                Text("关闭", color = CinemaTheme.TextSecondary)
            }
        },
    )
}

@Composable
private fun MobilePan123LoginDialog(
    busy: Boolean,
    error: String?,
    onSubmit: (String, String) -> Unit,
    onDismiss: () -> Unit,
) {
    var passport by remember { mutableStateOf("") }
    var password by remember { mutableStateOf("") }
    var pwdFocused by remember { mutableStateOf(false) }
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = CinemaTheme.SurfacePanel,
        shape = RoundedCornerShape(22.dp),
        title = { Text("登录 123 云盘", color = CinemaTheme.TextPrimary, fontWeight = FontWeight.Bold, fontSize = 17.sp) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("使用 123 云盘手机号/邮箱与密码登录", color = CinemaTheme.TextMuted, fontSize = 12.sp)
                SleekUrlInput(passport, { passport = it }, "手机号或邮箱") {}
                val pwdShape = RoundedCornerShape(12.dp)
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(44.dp)
                        .then(
                            if (pwdFocused) {
                                Modifier
                                    .clip(pwdShape)
                                    .background(CinemaTheme.GlassElevatedBrush)
                                    .border(1.1.dp, CinemaTheme.AccentCyanBorder, pwdShape)
                            } else {
                                Modifier.frostedGlass(pwdShape)
                            },
                        )
                        .padding(horizontal = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(modifier = Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                        if (password.isEmpty()) Text("密码", color = CinemaTheme.TextSubtle, fontSize = 13.sp)
                        BasicTextField(
                            value = password,
                            onValueChange = { password = it },
                            singleLine = true,
                            visualTransformation = PasswordVisualTransformation(),
                            cursorBrush = SolidColor(CinemaTheme.AccentCyan),
                            textStyle = TextStyle(color = CinemaTheme.TextPrimary, fontSize = 13.sp),
                            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Done),
                            keyboardActions = KeyboardActions(onDone = { if (!busy) onSubmit(passport, password) }),
                            modifier = Modifier
                                .fillMaxWidth()
                                .onFocusChanged { pwdFocused = it.isFocused },
                        )
                    }
                }
                if (!error.isNullOrBlank()) {
                    Text(error, color = CinemaTheme.Danger, fontSize = 12.sp)
                }
            }
        },
        confirmButton = {
            WhitePrimaryPill(
                label = if (busy) "登录中..." else "登录",
                enabled = !busy,
                onClick = { onSubmit(passport, password) },
            )
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text("取消", color = CinemaTheme.TextSecondary)
            }
        },
    )
}

private fun tabIcon(tab: MobileTab): ImageVector = when (tab) {
    MobileTab.HOME -> Icons.Rounded.Home
    MobileTab.CATEGORY -> Icons.Rounded.GridView
    MobileTab.LIVE -> Icons.Rounded.LiveTv
    MobileTab.SEARCH -> Icons.Rounded.Search
    MobileTab.HISTORY -> Icons.Rounded.History
    MobileTab.SETTINGS -> Icons.Rounded.Settings
}

@Composable
private fun PhoneBottomDock(
    activeTab: MobileTab,
    onSelect: (MobileTab) -> Unit,
    hazeState: HazeState,
    modifier: Modifier = Modifier,
) {
    Column(
        modifier = modifier
            .fillMaxWidth()
            .hazeChild(
                state = hazeState,
                style = HazeStyle(
                    backgroundColor = Color(0xFF0B0F19),
                    tint = HazeTint(Color(0x660C1220)),
                    blurRadius = 26.dp,
                    noiseFactor = 0.08f,
                ),
            ),
    ) {
        HorizontalDivider(thickness = 0.75.dp, color = CinemaTheme.DockDivider)
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(start = 10.dp, end = 10.dp, top = 10.dp, bottom = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceEvenly,
        ) {
            DOCK_TABS.forEach { tab ->
                val selected = activeTab == tab
                val interaction = remember { MutableInteractionSource() }
                Column(
                    modifier = Modifier
                        .weight(1f)
                        .clickable(interactionSource = interaction, indication = null) { onSelect(tab) },
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Center,
                ) {
                    Box(
                        modifier = Modifier
                            .size(width = 52.dp, height = 30.dp)
                            .clip(CircleShape)
                            .then(
                                if (selected) {
                                    Modifier
                                        .background(CinemaTheme.AccentCyanSoft)
                                        .border(0.9.dp, CinemaTheme.AccentCyanBorder, CircleShape)
                                } else {
                                    Modifier
                                },
                            ),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(
                            imageVector = tabIcon(tab),
                            contentDescription = tab.label,
                            tint = if (selected) CinemaTheme.AccentCyan else DockInactiveTint,
                            modifier = Modifier.size(21.dp),
                        )
                    }
                    Spacer(Modifier.height(4.dp))
                    Text(
                        text = tab.label,
                        color = if (selected) CinemaTheme.AccentCyan else DockInactiveTint,
                        fontSize = 10.5.sp,
                        lineHeight = 13.sp,
                        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                        maxLines = 1,
                    )
                }
            }
        }
    }
}

@Composable
private fun TabletSideDock(activeTab: MobileTab, onSelect: (MobileTab) -> Unit) {
    Row(modifier = Modifier.fillMaxHeight()) {
        Column(
            modifier = Modifier
                .width(78.dp)
                .fillMaxHeight()
                .background(CinemaTheme.DockBg)
                .statusBarsPadding()
                .navigationBarsPadding()
                .padding(vertical = 18.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            AuvBrandMark(size = 30.dp)
            Spacer(Modifier.height(10.dp))
            (DOCK_TABS + MobileTab.HISTORY).forEach { tab ->
                val selected = activeTab == tab
                Column(
                    modifier = Modifier
                        .width(56.dp)
                        .clip(RoundedCornerShape(16.dp))
                        .then(
                            if (selected) {
                                Modifier
                                    .background(CinemaTheme.AccentCyanSoft)
                                    .border(0.9.dp, CinemaTheme.AccentCyanBorder, RoundedCornerShape(16.dp))
                            } else {
                                Modifier
                            },
                        )
                        .clickable { onSelect(tab) }
                        .padding(vertical = 10.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Icon(
                        imageVector = tabIcon(tab),
                        contentDescription = tab.label,
                        tint = if (selected) CinemaTheme.AccentCyan else DockInactiveTint,
                        modifier = Modifier.size(21.dp),
                    )
                    Spacer(Modifier.height(4.dp))
                    Text(
                        text = tab.label,
                        color = if (selected) CinemaTheme.AccentCyan else DockInactiveTint,
                        fontSize = 10.5.sp,
                        lineHeight = 13.sp,
                        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
                    )
                }
            }
        }
        Box(modifier = Modifier.width(0.75.dp).fillMaxHeight().background(CinemaTheme.DockDivider))
    }
}

// =========================================================================
// CATEGORY HUB SCREEN — Subscription Video Categories + Site Switcher + Paginated Grid
// =========================================================================

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun MobileCategoryScreen(vm: MobileViewModel) {
    val sub by vm.subscription.collectAsState()
    val healthySites by vm.healthySites.collectAsState()
    val allSitesHealth by vm.allSitesHealth.collectAsState()
    val siteProbing by vm.siteProbing.collectAsState()
    val activeSiteKey by vm.categorySiteKey.collectAsState()
    val categories by vm.categoryList.collectAsState()
    val selectedCatId by vm.categorySelectedId.collectAsState()
    val items by vm.categoryGridItems.collectAsState()
    val loading by vm.categoryLoading.collectAsState()
    val loadingMore by vm.categoryLoadingMore.collectAsState()
    val hasMore by vm.categoryHasMore.collectAsState()
    val error by vm.categoryError.collectAsState()

    var showSiteSheet by remember { mutableStateOf(false) }
    var expandAllCategories by remember { mutableStateOf(false) }

    val allConfiguredSites = remember(sub) {
        sub?.sites?.filter { it.capability != "config" && it.capability != "notice" }.orEmpty()
    }
    val siteOptions = remember(healthySites, allConfiguredSites) {
        CategoryCatalog.buildSiteOptions(healthySites, allConfiguredSites)
    }
    val filteredDeadCount = (allSitesHealth.size - healthySites.size).coerceAtLeast(0)

    LaunchedEffect(sub?.sourceUrl, healthySites.size) {
        vm.ensureCategoryLoaded(forceRefresh = false)
    }

    LaunchedEffect(activeSiteKey) {
        expandAllCategories = false
    }

    BackHandler(enabled = expandAllCategories) {
        expandAllCategories = false
    }

    val effectiveSiteKey = activeSiteKey.ifBlank {
        siteOptions.firstOrNull()?.siteKey ?: CategoryCatalog.DOUBAN_SITE_KEY
    }
    val activeSiteOpt = remember(siteOptions, effectiveSiteKey) {
        siteOptions.firstOrNull { it.siteKey == effectiveSiteKey }
    }
    val activeSiteName = activeSiteOpt?.displayName ?: "豆瓣热播"
    val activeCatName = remember(categories, selectedCatId) {
        categories.firstOrNull { it.typeId == selectedCatId }?.typeName ?: "分类片库"
    }

    val cfg = LocalConfiguration.current
    val columns = if (cfg.screenWidthDp >= 720) 5 else if (cfg.screenWidthDp >= 540) 4 else 3
    val gridState = vm.getCategoryGridState(effectiveSiteKey, selectedCatId)

    LaunchedEffect(gridState, items.size, hasMore, loading, loadingMore) {
        snapshotFlow {
            val layout = gridState.layoutInfo
            val total = layout.totalItemsCount
            val lastVisible = layout.visibleItemsInfo.lastOrNull()?.index ?: 0
            total > 0 && lastVisible >= total - 6
        }.collect { nearEnd ->
            if (nearEnd && hasMore && !loading && !loadingMore) {
                vm.loadMoreCategoryItems()
            }
        }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .statusBarsPadding(),
    ) {
        // Frosted Top Header
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                modifier = Modifier.weight(1f),
            ) {
                Icon(
                    imageVector = Icons.Rounded.GridView,
                    contentDescription = null,
                    tint = CinemaTheme.AccentCyan,
                    modifier = Modifier.size(21.dp),
                )
                Text(
                    text = "分类",
                    color = CinemaTheme.TextPrimary,
                    fontSize = 20.sp,
                    fontWeight = FontWeight.ExtraBold,
                )
                if (categories.isNotEmpty()) {
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background(CinemaTheme.GlassFill)
                            .border(0.75.dp, CinemaTheme.GlassBorder, RoundedCornerShape(999.dp))
                            .padding(horizontal = 8.dp, vertical = 2.dp),
                    ) {
                        Text(
                            text = "${categories.size}类",
                            color = CinemaTheme.TextMuted,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.Medium,
                        )
                    }
                }
            }

            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                if (sub == null) {
                    FrostedGlassPill("配置源") { vm.selectTab(MobileTab.SETTINGS) }
                } else {
                    Row(
                        modifier = Modifier
                            .frostedGlass(RoundedCornerShape(999.dp), elevated = true)
                            .clickable { showSiteSheet = true }
                            .padding(horizontal = 11.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Box(
                            modifier = Modifier
                                .size(6.dp)
                                .clip(CircleShape)
                                .background(CinemaTheme.Success),
                        )
                        Spacer(Modifier.width(6.dp))
                        Text(
                            text = activeSiteName,
                            color = CinemaTheme.TextPrimary,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.widthIn(max = 110.dp),
                        )
                        Icon(
                            Icons.Rounded.KeyboardArrowDown,
                            contentDescription = "切换片源",
                            tint = CinemaTheme.TextSecondary,
                            modifier = Modifier.size(16.dp),
                        )
                    }
                }
                Box(
                    modifier = Modifier
                        .size(34.dp)
                        .frostedGlass(CircleShape, elevated = true)
                        .clickable { vm.refreshCategoryHub() },
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        Icons.Rounded.Refresh,
                        contentDescription = "刷新分类",
                        tint = CinemaTheme.TextPrimary,
                        modifier = Modifier.size(17.dp),
                    )
                }
            }
        }

        // Subscription Site Quick-Switch Strip (when multiple healthy sites exist)
        if (siteOptions.size > 1) {
            LazyRow(
                state = vm.categorySiteRowState,
                contentPadding = PaddingValues(horizontal = 16.dp, vertical = 2.dp),
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                itemsIndexed(siteOptions.take(20), key = { idx, opt -> "cat_site_${opt.siteKey}_$idx" }) { _, opt ->
                    val isSel = opt.siteKey == effectiveSiteKey
                    val pillShape = RoundedCornerShape(999.dp)
                    Row(
                        modifier = Modifier
                            .clip(pillShape)
                            .then(
                                if (isSel) {
                                    Modifier
                                        .background(CinemaTheme.AccentCyanSoft)
                                        .border(1.dp, CinemaTheme.AccentCyanBorder, pillShape)
                                } else {
                                    Modifier.frostedGlass(pillShape)
                                },
                            )
                            .clickable {
                                val optSite = opt.site
                                if (opt.isAggregatePan && optSite != null) {
                                    vm.openAggregatePan(optSite.key, optSite.name, "")
                                } else {
                                    vm.selectCategorySite(opt.siteKey)
                                }
                            }
                            .padding(horizontal = 12.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        Text(
                            text = opt.displayName,
                            color = if (isSel) CinemaTheme.AccentCyan else CinemaTheme.TextSecondary,
                            fontSize = 12.sp,
                            fontWeight = if (isSel) FontWeight.Bold else FontWeight.Medium,
                            maxLines = 1,
                        )
                        if (opt.isAggregatePan || opt.isNetdisk) {
                            Text(
                                text = if (opt.isAggregatePan) "聚合盘" else "网盘",
                                color = if (isSel) CinemaTheme.IceCrystal else CinemaTheme.TextMuted,
                                fontSize = 10.sp,
                            )
                        }
                    }
                }
                if (siteOptions.size > 20) {
                    item(key = "cat_site_more") {
                        Box(
                            modifier = Modifier
                                .frostedGlass(RoundedCornerShape(999.dp))
                                .clickable { showSiteSheet = true }
                                .padding(horizontal = 12.dp, vertical = 6.dp),
                        ) {
                            Text(
                                text = "更多 (${siteOptions.size - 20}+)",
                                color = CinemaTheme.AccentCyan,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Medium,
                            )
                        }
                    }
                }
            }
            Spacer(Modifier.height(6.dp))
        }

        // Subscription Video Category Pills + Expandable All-Categories Drawer
        if (categories.isNotEmpty()) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                LazyRow(
                    state = vm.categoryPillRowState,
                    contentPadding = PaddingValues(start = 16.dp, end = if (categories.size > 5) 8.dp else 16.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier.weight(1f),
                ) {
                    itemsIndexed(categories, key = { idx, cat -> "cat_tab_${cat.typeId}_$idx" }) { _, cat ->
                        CinemaFilterPill(
                            label = cat.typeName,
                            selected = selectedCatId == cat.typeId,
                            onClick = {
                                expandAllCategories = false
                                vm.selectCategoryTab(cat.typeId)
                            },
                        )
                    }
                }
                if (categories.size > 5) {
                    Box(
                        modifier = Modifier
                            .padding(end = 16.dp)
                            .clip(RoundedCornerShape(999.dp))
                            .then(
                                if (expandAllCategories) {
                                    Modifier
                                        .background(CinemaTheme.AccentCyanSoft)
                                        .border(1.dp, CinemaTheme.AccentCyanBorder, RoundedCornerShape(999.dp))
                                } else {
                                    Modifier.frostedGlass(RoundedCornerShape(999.dp))
                                },
                            )
                            .clickable { expandAllCategories = !expandAllCategories }
                            .padding(horizontal = 10.dp, vertical = 7.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(
                            imageVector = if (expandAllCategories) Icons.Rounded.KeyboardArrowUp else Icons.Rounded.KeyboardArrowDown,
                            contentDescription = if (expandAllCategories) "收起分类" else "展开全部分类",
                            tint = if (expandAllCategories) CinemaTheme.AccentCyan else CinemaTheme.TextPrimary,
                            modifier = Modifier.size(18.dp),
                        )
                    }
                }
            }

            AnimatedVisibility(visible = expandAllCategories) {
                val catCols = if (cfg.screenWidthDp >= 540) 5 else 4
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp, vertical = 6.dp)
                        .frostedModalSurface(RoundedCornerShape(18.dp))
                        .padding(12.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = "$activeSiteName · 全部分类 (${categories.size})",
                            color = CinemaTheme.TextSecondary,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                        Text(
                            text = "收起",
                            color = CinemaTheme.AccentCyan,
                            fontSize = 12.sp,
                            fontWeight = FontWeight.Medium,
                            modifier = Modifier.clickable { expandAllCategories = false },
                        )
                    }
                    categories.chunked(catCols).forEach { rowCats ->
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            rowCats.forEach { cat ->
                                val isSel = selectedCatId == cat.typeId
                                val shape = RoundedCornerShape(11.dp)
                                Box(
                                    modifier = Modifier
                                        .weight(1f)
                                        .clip(shape)
                                        .then(
                                            if (isSel) {
                                                Modifier
                                                    .background(CinemaTheme.AccentCyanSoft)
                                                    .border(1.dp, CinemaTheme.AccentCyanBorder, shape)
                                            } else {
                                                Modifier.frostedGlass(shape)
                                            },
                                        )
                                        .clickable {
                                            expandAllCategories = false
                                            vm.selectCategoryTab(cat.typeId)
                                        }
                                        .padding(horizontal = 6.dp, vertical = 8.dp),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Text(
                                        text = cat.typeName,
                                        color = if (isSel) CinemaTheme.AccentCyan else CinemaTheme.TextPrimary,
                                        fontSize = 12.sp,
                                        fontWeight = if (isSel) FontWeight.Bold else FontWeight.Medium,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                }
                            }
                            repeat(catCols - rowCats.size) {
                                Spacer(Modifier.weight(1f))
                            }
                        }
                    }
                }
            }
        }

        // Section Meta Bar
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(
                text = activeCatName,
                color = CinemaTheme.TextPrimary,
                fontSize = 15.5.sp,
                fontWeight = FontWeight.Bold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            if (items.isNotEmpty()) {
                Text(
                    text = "已加载 ${items.size} 部",
                    color = CinemaTheme.TextMuted,
                    fontSize = 12.sp,
                )
            }
        }

        // Categorized Poster Wall
        Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
            when {
                loading && items.isEmpty() -> {
                    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator(color = CinemaTheme.AccentCyan, strokeWidth = 2.5.dp)
                    }
                }
                error != null && items.isEmpty() -> {
                    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        Column(
                            horizontalAlignment = Alignment.CenterHorizontally,
                            modifier = Modifier.padding(28.dp),
                        ) {
                            Text(
                                text = error!!,
                                color = CinemaTheme.TextSecondary,
                                fontSize = 14.sp,
                                textAlign = TextAlign.Center,
                            )
                            Spacer(Modifier.height(14.dp))
                            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                WhitePrimaryPill("重新加载") { vm.refreshCategoryHub() }
                                if (siteOptions.size > 1) {
                                    FrostedGlassPill("切换站点") { showSiteSheet = true }
                                }
                            }
                        }
                    }
                }
                items.isEmpty() -> {
                    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        Column(
                            horizontalAlignment = Alignment.CenterHorizontally,
                            modifier = Modifier.padding(28.dp),
                        ) {
                            Text(
                                text = "当前分类暂无内容",
                                color = CinemaTheme.TextSecondary,
                                fontSize = 14.sp,
                            )
                            Spacer(Modifier.height(12.dp))
                            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                FrostedGlassPill("刷新重试") { vm.refreshCategoryHub() }
                                if (siteOptions.size > 1) {
                                    WhitePrimaryPill("切换站点") { showSiteSheet = true }
                                }
                            }
                        }
                    }
                }
                else -> {
                    LazyVerticalGrid(
                        state = gridState,
                        columns = GridCells.Fixed(columns),
                        contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 106.dp),
                        horizontalArrangement = Arrangement.spacedBy(12.dp),
                        verticalArrangement = Arrangement.spacedBy(14.dp),
                        modifier = Modifier.fillMaxSize(),
                    ) {
                        gridItemsIndexed(items, key = { idx, item -> "cat_vod_${item.siteKey}_${item.vodId}_$idx" }) { _, vod ->
                            CinemaPosterCard(
                                item = vod,
                                posterUrl = vm.repo.buildPosterProxyUrl(vod.vodPic),
                                fallbackKind = PosterFallbackResolver.resolveForVod(vod, vm.findSiteByKey(vod.siteKey)),
                                onClick = { vm.openVodItem(vod) },
                            )
                        }

                        if (loadingMore || hasMore) {
                            item(span = { GridItemSpan(maxLineSpan) }, key = "cat_footer") {
                                Box(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .padding(vertical = 14.dp),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    if (loadingMore) {
                                        Row(
                                            verticalAlignment = Alignment.CenterVertically,
                                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                                        ) {
                                            CircularProgressIndicator(
                                                color = CinemaTheme.AccentCyan,
                                                strokeWidth = 2.dp,
                                                modifier = Modifier.size(16.dp),
                                            )
                                            Text("正在加载更多...", color = CinemaTheme.TextMuted, fontSize = 12.5.sp)
                                        }
                                    } else {
                                        FrostedGlassPill("加载更多") { vm.loadMoreCategoryItems() }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    if (showSiteSheet) {
        ModalBottomSheet(
            onDismissRequest = { showSiteSheet = false },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = CinemaTheme.SurfacePanel,
            dragHandle = {
                Box(
                    modifier = Modifier
                        .padding(vertical = 12.dp)
                        .width(38.dp)
                        .height(4.dp)
                        .clip(RoundedCornerShape(999.dp))
                        .background(CinemaTheme.DockDivider),
                )
            },
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .padding(horizontal = 18.dp, vertical = 6.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column {
                        Text("选择分类片源", color = CinemaTheme.TextPrimary, fontWeight = FontWeight.Bold, fontSize = 17.sp)
                        if (filteredDeadCount > 0) {
                            Text("已隐藏 $filteredDeadCount 个不可用站点", color = CinemaTheme.TextMuted, fontSize = 11.5.sp)
                        }
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (sub != null) {
                            FrostedGlassPill(if (siteProbing) "测速中..." else "重新测速") {
                                if (!siteProbing) vm.triggerSiteHealthPatrol(forceRefresh = true, manual = true)
                            }
                        }
                        WhitePrimaryPill("订阅设置") {
                            showSiteSheet = false
                            vm.selectTab(MobileTab.SETTINGS)
                        }
                    }
                }
                Spacer(Modifier.height(14.dp))
                LazyColumn(modifier = Modifier.height(340.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    itemsIndexed(siteOptions, key = { idx, opt -> "cat_sheet_${opt.siteKey}_$idx" }) { _, opt ->
                        val site = opt.site
                        val subtitle = when {
                            opt.isDouban -> "免配置实时热映电影与高分剧集"
                            site != null -> site.api
                            else -> ""
                        }
                        val badge = when {
                            opt.isDouban -> "内置"
                            site != null && opt.avgLatencyMs > 0L -> "${siteBadgeText(site)} · ${opt.avgLatencyMs}ms"
                            site != null -> siteBadgeText(site)
                            else -> "站点"
                        }
                        SiteSheetRow(opt.displayName, subtitle, effectiveSiteKey == opt.siteKey, badge) {
                            showSiteSheet = false
                            if (opt.isAggregatePan && site != null) {
                                vm.openAggregatePan(site.key, site.name, "")
                            } else {
                                vm.selectCategorySite(opt.siteKey)
                            }
                        }
                    }
                }
                Spacer(Modifier.height(16.dp))
            }
        }
    }
}

// =========================================================================
// HOME SCREEN — Frosted Glass Ambient Hero + Follow Alert Capsule + Relay & Follow Shelves
// =========================================================================

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun MobileHomeScreen(vm: MobileViewModel) {
    val sub by vm.subscription.collectAsState()
    val activeSiteKey by vm.activeSiteKey.collectAsState()
    val payload by vm.homePayload.collectAsState()
    val activeCat by vm.activeCategoryId.collectAsState()
    val catItems by vm.categoryItems.collectAsState()
    val loading by vm.homeLoading.collectAsState()
    val error by vm.homeError.collectAsState()
    val history by vm.history.collectAsState()
    val follows by vm.follows.collectAsState()
    val healthySites by vm.healthySites.collectAsState()
    val allSitesHealth by vm.allSitesHealth.collectAsState()
    val siteProbing by vm.siteProbing.collectAsState()
    val checkingUpdate by vm.checkingUpdate.collectAsState()

    var showSiteSheet by remember { mutableStateOf(false) }

    val allConfiguredSites = remember(sub) {
        sub?.sites?.filter { it.capability != "config" && it.capability != "notice" }.orEmpty()
    }
    val visibleHealthySites = remember(healthySites, allConfiguredSites) {
        if (healthySites.isNotEmpty()) healthySites
        else allConfiguredSites.map { SiteWithHealth(site = it, alive = true) }
    }
    val filteredDeadCount = (allSitesHealth.size - visibleHealthySites.size).coerceAtLeast(0)

    val activeSiteName = remember(allConfiguredSites, activeSiteKey) {
        if (activeSiteKey == "__douban__" || activeSiteKey.isBlank()) "豆瓣热播"
        else allConfiguredSites.firstOrNull { it.key == activeSiteKey }?.name ?: "片单"
    }

    val unreadFollowAlerts = remember(follows) {
        follows.filter { it.hasUnreadUpdate && it.latestEpisodeCount > 0 }
    }

    val allItems = if (activeCat == null) payload.recommend else catItems
    val heroSlides = remember(activeCat, allItems) {
        if (activeCat == null) allItems.take(7) else emptyList()
    }
    val gridItems = if (heroSlides.isNotEmpty() && allItems.size > heroSlides.size + 3) {
        allItems.drop(heroSlides.size)
    } else if (heroSlides.isNotEmpty() && allItems.size > 3) {
        allItems.drop(1)
    } else {
        allItems
    }

    var activeSlideIdx by remember { mutableIntStateOf(vm.homeHeroPageIndex) }
    var interactionPaused by remember { mutableStateOf(false) }
    var interactionPauseNonce by remember { mutableIntStateOf(0) }
    var entranceActive by remember { mutableStateOf(true) }

    val safeSlideIdx = if (heroSlides.isNotEmpty()) ((activeSlideIdx % heroSlides.size) + heroSlides.size) % heroSlides.size else 0
    val markHeroInteraction: () -> Unit = {
        entranceActive = false
        interactionPaused = true
        interactionPauseNonce += 1
    }

    LaunchedEffect(safeSlideIdx) {
        vm.homeHeroPageIndex = safeSlideIdx
    }

    LaunchedEffect(heroSlides.isNotEmpty()) {
        if (heroSlides.isNotEmpty() && entranceActive) {
            delay(1_200L)
            entranceActive = false
        }
    }

    LaunchedEffect(interactionPauseNonce) {
        if (interactionPauseNonce > 0) {
            delay(CoverflowMath.INTERACTION_IDLE_RESUME_MS)
            interactionPaused = false
        }
    }

    LaunchedEffect(heroSlides.size, interactionPaused) {
        if (heroSlides.size > 1 && !interactionPaused) {
            while (true) {
                delay(CoverflowMath.AUTO_ROTATE_INTERVAL_MS)
                activeSlideIdx = (activeSlideIdx + 1) % heroSlides.size
            }
        }
    }

    val currentHeroItem = heroSlides.getOrNull(safeSlideIdx)

    BackHandler(enabled = activeCat != null) {
        vm.selectCategory(null)
    }

    var targetAmbient by remember { mutableStateOf(Color(0xFF1B3B6F)) }
    LaunchedEffect(currentHeroItem?.vodId) {
        if (currentHeroItem != null) {
            targetAmbient = Color(AmbientPalette.fallbackColorInt("${currentHeroItem.vodId}:${currentHeroItem.vodName}"))
        }
    }
    val ambientColor by animateColorAsState(targetAmbient, tween(650), label = "mobileAmbient")

    val cfg = LocalConfiguration.current
    val columns = if (cfg.screenWidthDp >= 720) 5 else if (cfg.screenWidthDp >= 540) 4 else 3
    val fiveCardCoverflow = cfg.screenWidthDp >= 680
    val context = LocalContext.current

    val homeListState = vm.getHomeListState(activeSiteKey, activeCat)

    if (loading && allItems.isEmpty() && history.isEmpty() && follows.isEmpty()) {
        Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            CircularProgressIndicator(color = CinemaTheme.AccentCyan, strokeWidth = 2.5.dp)
        }
    } else if (error != null && allItems.isEmpty() && history.isEmpty() && follows.isEmpty()) {
        Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.padding(28.dp)) {
                Text(error!!, color = CinemaTheme.TextSecondary, fontSize = 14.sp)
                Spacer(Modifier.height(14.dp))
                WhitePrimaryPill("重新加载") { vm.loadHome(forceRefresh = true) }
            }
        }
    } else {
        LazyColumn(
            state = homeListState,
            contentPadding = PaddingValues(bottom = 104.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
            modifier = Modifier.fillMaxSize(),
        ) {
            // FRAMELESS 3D CURVED COVERFLOW POSTER STAGE
            item(key = "cinema_hero") {
                val stageHeight = when {
                    heroSlides.isEmpty() -> 112.dp
                    fiveCardCoverflow -> 458.dp
                    else -> 422.dp
                }
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(stageHeight),
                ) {
                    // Flicker-free pre-mounted blurred ambient backdrop layers
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .background(
                                Brush.verticalGradient(
                                    0f to ambientColor.copy(alpha = 0.62f),
                                    0.62f to ambientColor.copy(alpha = 0.22f),
                                    1f to CinemaTheme.BgCanvas,
                                ),
                            ),
                    ) {
                        if (heroSlides.isNotEmpty()) {
                            heroSlides.forEachIndexed { idx, slide ->
                                val slideUrl = vm.repo.buildPosterProxyUrl(slide.vodPic)
                                val layerAlpha by animateFloatAsState(
                                    targetValue = if (idx == safeSlideIdx) 0.46f else 0f,
                                    animationSpec = tween(650, easing = MobileCoverflowEase),
                                    label = "cfAmbient_$idx",
                                )
                                if (slideUrl.isNotBlank()) {
                                    AsyncImage(
                                        model = ImageRequest.Builder(context)
                                            .data(slideUrl)
                                            .crossfade(false)
                                            .allowHardware(false)
                                            .build(),
                                        contentDescription = null,
                                        contentScale = ContentScale.Crop,
                                        onSuccess = { res ->
                                            if (idx == safeSlideIdx) {
                                                val bmp = runCatching { res.result.drawable.toBitmap(64, 64) }.getOrNull()
                                                if (bmp != null) {
                                                    targetAmbient = Color(AmbientPalette.extractAmbientColorInt(bmp, slide.vodId))
                                                }
                                            }
                                        },
                                        modifier = Modifier
                                            .fillMaxSize()
                                            .then(
                                                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) Modifier.blur(42.dp)
                                                else Modifier,
                                            )
                                            .alpha(layerAlpha),
                                    )
                                }
                            }
                            Box(
                                modifier = Modifier
                                    .fillMaxSize()
                                    .background(
                                        Brush.verticalGradient(
                                            0f to Color(0x440B0F19),
                                            0.46f to Color(0x1F0B0F19),
                                            0.90f to Color(0xE80B0F19),
                                            1f to CinemaTheme.BgCanvas,
                                        ),
                                    ),
                            )
                        }
                    }

                    if (heroSlides.isNotEmpty()) {
                        MobileCoverflowDeck(
                            slides = heroSlides,
                            activeIndex = safeSlideIdx,
                            fiveCardMode = fiveCardCoverflow,
                            entranceActive = entranceActive,
                            vm = vm,
                            sub = sub,
                            onStep = { delta ->
                                markHeroInteraction()
                                activeSlideIdx = (safeSlideIdx + delta + heroSlides.size) % heroSlides.size
                            },
                            onSelectCenter = { slide ->
                                markHeroInteraction()
                                vm.openVodItem(slide)
                            },
                            onSelectIndex = { idx ->
                                markHeroInteraction()
                                activeSlideIdx = idx
                            },
                            modifier = Modifier
                                .fillMaxSize()
                                .statusBarsPadding()
                                .padding(top = 56.dp, bottom = 10.dp),
                        )
                    }

                    // Floating Frosted Top Navigation Bar
                    Row(
                        modifier = Modifier
                            .align(Alignment.TopCenter)
                            .fillMaxWidth()
                            .statusBarsPadding()
                            .padding(horizontal = 16.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        CinemaBrandWordmark()
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                        ) {
                            Row(
                                modifier = Modifier
                                    .frostedGlass(RoundedCornerShape(999.dp), elevated = true)
                                    .clickable { showSiteSheet = true }
                                    .padding(horizontal = 11.dp, vertical = 6.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Box(
                                    modifier = Modifier
                                        .size(6.dp)
                                        .clip(CircleShape)
                                        .background(if (sub != null) CinemaTheme.Success else CinemaTheme.AccentCyan),
                                )
                                Spacer(Modifier.width(6.dp))
                                Text(
                                    text = activeSiteName,
                                    color = CinemaTheme.TextPrimary,
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight.Medium,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Icon(Icons.Rounded.KeyboardArrowDown, "切换片源", tint = CinemaTheme.TextSecondary, modifier = Modifier.size(16.dp))
                            }
                            Box(
                                modifier = Modifier
                                    .size(34.dp)
                                    .frostedGlass(CircleShape, elevated = true)
                                    .clickable { vm.selectTab(MobileTab.HISTORY) },
                                contentAlignment = Alignment.Center,
                            ) {
                                Icon(Icons.Rounded.History, "观看历史", tint = CinemaTheme.TextPrimary, modifier = Modifier.size(18.dp))
                            }
                        }
                    }
                }
            }

            // TOP PROMINENT FOLLOW UPDATE REMINDER CAPSULE
            if (unreadFollowAlerts.isNotEmpty()) {
                val topAlert = unreadFollowAlerts.first()
                item(key = "follow_update_capsule_${topAlert.normKey}") {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 16.dp)
                            .clip(RoundedCornerShape(999.dp))
                            .background(CinemaTheme.GlassElevatedBrush)
                            .background(CinemaTheme.WarmBadgeBg)
                            .border(1.dp, CinemaTheme.WarmBadgeBorder, RoundedCornerShape(999.dp))
                            .clickable { vm.jumpToFollowedLatestEpisode(topAlert) }
                            .padding(start = 14.dp, end = 8.dp, top = 9.dp, bottom = 9.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Text(
                            text = "🔔《${topAlert.title}》已更新至第 ${topAlert.latestEpisodeCount} 集 · 立即观看",
                            color = CinemaTheme.WarmBadgeText,
                            fontWeight = FontWeight.SemiBold,
                            fontSize = 12.5.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                        Spacer(Modifier.width(6.dp))
                        Box(
                            modifier = Modifier
                                .size(26.dp)
                                .clip(CircleShape)
                                .background(Color(0x28FF6B2B))
                                .clickable { vm.dismissFollowUpdateAlert(topAlert.normKey) },
                            contentAlignment = Alignment.Center,
                        ) {
                            Icon(Icons.Rounded.Close, "关闭提醒", tint = CinemaTheme.WarmBadgeText, modifier = Modifier.size(14.dp))
                        }
                    }
                }
            }

            // CONTINUE WATCHING SHELF
            if (activeCat == null && history.isNotEmpty()) {
                item(key = "continue_watching") {
                    ContinueWatchingShelf(
                        items = history.take(10),
                        listState = vm.homeContinueRowState,
                        posterMapper = { vm.repo.buildPosterProxyUrl(it) },
                        fallbackMapper = { h -> PosterFallbackResolver.resolveForHistory(h, vm.findSiteByKey(h.siteKey)) },
                        onResume = { vm.openHistoryItem(it) },
                        onSeeAll = { vm.selectTab(MobileTab.HISTORY) },
                    )
                }
            }

            // FOLLOWED SERIES SHELF
            if (activeCat == null && follows.isNotEmpty()) {
                item(key = "my_follows_shelf") {
                    FollowedSeriesShelf(
                        items = follows.take(12),
                        listState = vm.homeFollowRowState,
                        posterMapper = { vm.repo.buildPosterProxyUrl(it) },
                        fallbackMapper = { f -> PosterFallbackResolver.resolveForFollow(f, vm.findSiteByKey(f.lastBestSiteKey.orEmpty())) },
                        onOpen = { vm.openFollowedSeries(it) },
                    )
                }
            }

            // CATEGORY FILTER PILLS
            if (payload.categories.isNotEmpty()) {
                item(key = "cat_pills") {
                    LazyRow(
                        state = vm.homeCategoryPillsState,
                        contentPadding = PaddingValues(horizontal = 16.dp),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        item { CinemaFilterPill("精选推荐", activeCat == null) { vm.selectCategory(null) } }
                        items(payload.categories) { cat ->
                            CinemaFilterPill(cat.typeName, activeCat == cat.typeId) { vm.selectCategory(cat.typeId) }
                        }
                    }
                }
            }

            // SECTION HEADER
            item(key = "grid_header") {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text(
                        text = if (sub == null) "正在热播" else "$activeSiteName · 片库",
                        color = CinemaTheme.TextPrimary,
                        fontWeight = FontWeight.Bold,
                        fontSize = 17.sp,
                    )
                    Row(
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .clickable { vm.loadHome(forceRefresh = true) }
                            .padding(horizontal = 8.dp, vertical = 4.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(Icons.Rounded.Refresh, "刷新", tint = CinemaTheme.TextMuted, modifier = Modifier.size(14.dp))
                        Spacer(Modifier.width(4.dp))
                        Text("刷新", color = CinemaTheme.TextMuted, fontSize = 12.sp)
                    }
                }
            }

            // 3-COLUMN POSTER ROWS
            val posterRows = gridItems.chunked(columns)
            itemsIndexed(posterRows, key = { rowIdx, _ -> "m_row_$rowIdx" }) { _, rowItems ->
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp),
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    rowItems.forEach { vod ->
                        CinemaPosterCard(
                            item = vod,
                            posterUrl = vm.repo.buildPosterProxyUrl(vod.vodPic),
                            fallbackKind = PosterFallbackResolver.resolveForVod(vod, vm.findSiteByKey(vod.siteKey)),
                            onClick = { vm.openVodItem(vod) },
                            modifier = Modifier.weight(1f),
                        )
                    }
                    repeat(columns - rowItems.size) {
                        Spacer(Modifier.weight(1f))
                    }
                }
            }
        }
    }

    if (showSiteSheet) {
        ModalBottomSheet(
            onDismissRequest = { showSiteSheet = false },
            sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
            containerColor = CinemaTheme.SurfacePanel,
            dragHandle = {
                Box(
                    modifier = Modifier
                        .padding(vertical = 12.dp)
                        .width(38.dp)
                        .height(4.dp)
                        .clip(RoundedCornerShape(999.dp))
                        .background(CinemaTheme.DockDivider),
                )
            },
        ) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .navigationBarsPadding()
                    .padding(horizontal = 18.dp, vertical = 6.dp),
            ) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column {
                        Text("切换片源站点", color = CinemaTheme.TextPrimary, fontWeight = FontWeight.Bold, fontSize = 17.sp)
                        if (filteredDeadCount > 0) {
                            Text("已隐藏 $filteredDeadCount 个不可用站点", color = CinemaTheme.TextMuted, fontSize = 11.5.sp)
                        }
                    }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        if (sub != null) {
                            FrostedGlassPill(if (siteProbing) "测速中..." else "重新测速") {
                                if (!siteProbing) vm.triggerSiteHealthPatrol(forceRefresh = true, manual = true)
                            }
                        }
                        WhitePrimaryPill("订阅设置") {
                            showSiteSheet = false
                            vm.selectTab(MobileTab.SETTINGS)
                        }
                    }
                }
                Spacer(Modifier.height(14.dp))
                LazyColumn(modifier = Modifier.height(340.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    item {
                        SiteSheetRow("豆瓣热播", "免配置实时热映电影与高分剧集", activeSiteKey == "__douban__", "内置") {
                            showSiteSheet = false
                            vm.selectSite("__douban__")
                        }
                    }
                    itemsIndexed(visibleHealthySites, key = { idx, entry -> "site_${entry.site.key}_$idx" }) { _, entry ->
                        val site = entry.site
                        val healthBadge = if (entry.avgLatencyMs > 0L) {
                            "${siteBadgeText(site)} · ${entry.avgLatencyMs}ms"
                        } else {
                            siteBadgeText(site)
                        }
                        SiteSheetRow(site.name, site.api, activeSiteKey == site.key, healthBadge) {
                            showSiteSheet = false
                            if (site.isAggregatePan) vm.openAggregatePan(site.key, site.name, "") else vm.selectSite(site.key)
                        }
                    }
                }
                Spacer(Modifier.height(16.dp))
            }
        }
    }
}

private val MobileCoverflowEase = CubicBezierEasing(0.22f, 1f, 0.36f, 1f)

@Composable
private fun MobileCoverflowDeck(
    slides: List<VodItem>,
    activeIndex: Int,
    fiveCardMode: Boolean,
    entranceActive: Boolean,
    vm: MobileViewModel,
    sub: com.auv.core.TvBoxSubscription?,
    onStep: (Int) -> Unit,
    onSelectCenter: (VodItem) -> Unit,
    onSelectIndex: (Int) -> Unit,
    modifier: Modifier = Modifier,
) {
    val density = LocalDensity.current
    val cardW = if (fiveCardMode) 224.dp else 204.dp
    val cardH = if (fiveCardMode) 336.dp else 306.dp
    val cardHPx = with(density) { cardH.toPx() }
    val spreadX1Dp = if (fiveCardMode) 182f else 136f
    val spreadX2Dp = if (fiveCardMode) 322f else 248f
    val swipeThresholdPx = with(density) { 36.dp.toPx() }
    val latestOnStep by androidx.compose.runtime.rememberUpdatedState(onStep)

    Box(
        modifier = modifier
            .pointerInput(slides.size) {
                if (slides.size <= 1) return@pointerInput
                var accumX = 0f
                var stepped = false
                detectHorizontalDragGestures(
                    onDragStart = {
                        accumX = 0f
                        stepped = false
                    },
                    onHorizontalDrag = { change, dragAmount ->
                        change.consume()
                        accumX += dragAmount
                        if (!stepped && kotlin.math.abs(accumX) >= swipeThresholdPx) {
                            stepped = true
                            latestOnStep(if (accumX < 0f) 1 else -1)
                        }
                    },
                )
            },
        contentAlignment = Alignment.Center,
    ) {
        slides.forEachIndexed { idx, slide ->
            val offset = CoverflowMath.circularOffset(idx, activeIndex, slides.size)
            val pose = CoverflowMath.resolveSlotPose(
                offset = offset,
                fiveCardMode = fiveCardMode,
                spreadX1Dp = spreadX1Dp,
                spreadX2Dp = spreadX2Dp,
            )
            val txDp by animateFloatAsState(pose.translationXDp, tween(500, easing = MobileCoverflowEase), label = "mCfTx_$idx")
            val tyDp by animateFloatAsState(pose.translationYDp, tween(500, easing = MobileCoverflowEase), label = "mCfTy_$idx")
            val scale by animateFloatAsState(pose.scale, tween(500, easing = MobileCoverflowEase), label = "mCfScale_$idx")
            val rotY by animateFloatAsState(pose.rotationYDeg, tween(500, easing = MobileCoverflowEase), label = "mCfRy_$idx")
            val cardAlpha by animateFloatAsState(pose.alpha, tween(440), label = "mCfAlpha_$idx")
            val dimAlpha by animateFloatAsState(pose.dimOverlayAlpha, tween(440), label = "mCfDim_$idx")
            val captionAlpha by animateFloatAsState(if (offset == 0) 1f else 0f, tween(340), label = "mCfCap_$idx")

            val initialPose = remember(idx, fiveCardMode) {
                CoverflowMath.resolveSlotPose(
                    offset = CoverflowMath.circularOffset(idx, activeIndex, slides.size),
                    fiveCardMode = fiveCardMode,
                    spreadX1Dp = spreadX1Dp,
                    spreadX2Dp = spreadX2Dp,
                )
            }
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
                            easing = MobileCoverflowEase,
                        ),
                    )
                }
            }

            if (CoverflowMath.isRenderableOffset(offset, fiveCardMode) || cardAlpha > 0.01f) {
                val frame = CoverflowMath.evaluateEntranceFrame(
                    baseTxPx = with(density) { txDp.dp.toPx() },
                    baseTyPx = with(density) { tyDp.dp.toPx() },
                    baseScale = scale,
                    baseRotationYDeg = rotY,
                    baseHingeRollDeg = initialPose.hingeRollDeg,
                    baseAlpha = cardAlpha,
                    cardHeightPx = cardHPx,
                    easedProgress = entranceProgress.value,
                )
                val slideUrl = vm.repo.buildPosterProxyUrl(slide.vodPic)
                val slideFallbackKind = remember(slide.siteKey, slide.vodId, slide.siteName, slide.vodRemarks, sub) {
                    PosterFallbackResolver.resolveForVod(slide, vm.findSiteByKey(slide.siteKey))
                }
                val score = extractPosterScore(slide.vodScore, slide.vodRemarks)
                val cleanRemark = CoverflowMath.cleanCaptionRemark(slide.vodRemarks, score)
                val cardShape = RoundedCornerShape(18.dp)
                val isCenter = offset == 0

                Box(
                    modifier = Modifier
                        .zIndex(pose.zIndex)
                        .width(cardW)
                        .height(cardH)
                        .graphicsLayer {
                            translationX = frame.translationXPx
                            translationY = frame.translationYPx
                            scaleX = frame.scale
                            scaleY = frame.scale
                            rotationX = frame.rotationXDeg
                            rotationY = frame.rotationYDeg
                            rotationZ = frame.rotationZDeg
                            alpha = frame.alpha
                            cameraDistance = 16f * density.density
                        }
                        .shadow(if (isCenter) 26.dp else 12.dp, cardShape)
                        .clip(cardShape)
                        .background(Color(0xFF12192A))
                        .clickable(
                            enabled = pose.visible,
                            interactionSource = remember { MutableInteractionSource() },
                            indication = null,
                        ) {
                            if (isCenter) onSelectCenter(slide) else onSelectIndex(idx)
                        },
                ) {
                    CinemaPosterImage(
                        posterUrl = slideUrl,
                        contentDescription = slide.vodName,
                        fallbackKind = slideFallbackKind,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.fillMaxSize(),
                    )
                    if (dimAlpha > 0.01f) {
                        Box(
                            modifier = Modifier
                                .fillMaxSize()
                                .background(Color.Black.copy(alpha = dimAlpha)),
                        )
                    }
                    if (captionAlpha > 0.01f) {
                        Column(
                            modifier = Modifier
                                .align(Alignment.BottomCenter)
                                .fillMaxWidth()
                                .alpha(captionAlpha)
                                .background(
                                    Brush.verticalGradient(
                                        0f to Color.Transparent,
                                        0.38f to Color(0x8C060A12),
                                        0.86f to Color(0xEB060A12),
                                        1f to Color(0xF8060A12),
                                    ),
                                )
                                .padding(start = 14.dp, end = 14.dp, top = 46.dp, bottom = 14.dp),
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
                    }
                    Box(
                        modifier = Modifier
                            .matchParentSize()
                            .border(
                                width = 1.dp,
                                color = if (isCenter) Color(0x4894E2FF) else Color(0x24FFFFFF),
                                shape = cardShape,
                            ),
                    )
                }
            }
        }
    }
}

private fun siteBadgeText(site: TvBoxSite): String = when {
    site.isAggregatePan -> "聚合盘"
    site.capability == "netdisk" -> "网盘"
    site.siteType == 3 -> "DEX"
    else -> "直连"
}

@Composable
private fun SiteSheetRow(title: String, subtitle: String, selected: Boolean, badge: String, onClick: () -> Unit) {
    val mod = if (selected) {
        Modifier
            .fillMaxWidth()
            .cyanSelectedGlass(RoundedCornerShape(14.dp))
    } else {
        Modifier
            .fillMaxWidth()
            .frostedGlass(RoundedCornerShape(14.dp))
    }
    Row(
        modifier = mod
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(title, color = if (selected) CinemaTheme.AccentCyan else CinemaTheme.TextPrimary, fontWeight = FontWeight.SemiBold, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(subtitle, color = if (selected) CinemaTheme.TextSecondary else CinemaTheme.TextMuted, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        Spacer(Modifier.width(10.dp))
        Box(
            modifier = Modifier
                .clip(RoundedCornerShape(6.dp))
                .background(if (selected) CinemaTheme.AccentCyanSoft else CinemaTheme.GlassFill)
                .padding(horizontal = 8.dp, vertical = 3.dp),
        ) {
            Text(badge, color = if (selected) CinemaTheme.AccentCyan else CinemaTheme.IceCrystal, fontSize = 10.5.sp, fontWeight = FontWeight.Medium)
        }
    }
}

@Composable
private fun ContinueWatchingShelf(
    items: List<WatchHistoryItem>,
    listState: LazyListState,
    posterMapper: (String) -> String,
    fallbackMapper: (WatchHistoryItem) -> PosterFallbackKind,
    onResume: (WatchHistoryItem) -> Unit,
    onSeeAll: () -> Unit,
) {
    Column(modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("继续观看", color = CinemaTheme.TextPrimary, fontWeight = FontWeight.Bold, fontSize = 16.sp)
            Text(
                text = "全部",
                color = CinemaTheme.AccentCyan,
                fontSize = 12.sp,
                fontWeight = FontWeight.Medium,
                modifier = Modifier
                    .clip(RoundedCornerShape(8.dp))
                    .clickable(onClick = onSeeAll)
                    .padding(horizontal = 6.dp, vertical = 4.dp),
            )
        }
        Spacer(Modifier.height(8.dp))
        LazyRow(
            state = listState,
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 4.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            itemsIndexed(items, key = { idx, h -> "cw_${h.id}_${h.normKey}_$idx" }) { _, h ->
                val progress = if (h.durationMs > 0L) (h.positionMs.toFloat() / h.durationMs.toFloat()).coerceIn(0.05f, 1f) else 0.2f
                val interactionSource = remember { MutableInteractionSource() }
                val isPressed by interactionSource.collectIsPressedAsState()
                val pressScale by animateFloatAsState(
                    targetValue = if (isPressed) 0.965f else 1f,
                    animationSpec = spring(stiffness = Spring.StiffnessMediumLow),
                    label = "mobileContinuePress",
                )
                val cardShape = RoundedCornerShape(14.dp)
                Box(
                    modifier = Modifier
                        .width(184.dp)
                        .height(106.dp)
                        .graphicsLayer {
                            scaleX = pressScale
                            scaleY = pressScale
                            alpha = if (isPressed) 0.9f else 1f
                        }
                        .clip(cardShape)
                        .background(PosterCanvasBg)
                        .clickable(interactionSource = interactionSource, indication = null) { onResume(h) },
                ) {
                    CinemaPosterImage(
                        posterUrl = posterMapper(h.vodPic),
                        contentDescription = h.vodName,
                        fallbackKind = fallbackMapper(h),
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.fillMaxSize(),
                    )
                    Box(modifier = Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(Color(0x240B0F19), Color(0xEB0B0F19)))))
                    Column(modifier = Modifier.align(Alignment.BottomStart).fillMaxWidth().padding(10.dp)) {
                        Text(h.vodName, color = CinemaTheme.TextPrimary, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        val sub = buildString {
                            append(h.episodeName.ifBlank { "续播" })
                            if (h.positionMs > 0L) {
                                append(" · %02d:%02d".format((h.positionMs / 60000L), (h.positionMs / 1000L) % 60L))
                            }
                        }
                        Text(sub, color = CinemaTheme.IceCrystal, fontSize = 10.5.sp, maxLines = 1)
                        Spacer(Modifier.height(6.dp))
                        Box(modifier = Modifier.fillMaxWidth().height(2.5.dp).clip(RoundedCornerShape(999.dp)).background(Color(0x3694E2FF))) {
                            Box(modifier = Modifier.fillMaxWidth(progress).fillMaxHeight().background(CinemaTheme.ProgressGradientBrush))
                        }
                    }
                    Box(
                        modifier = Modifier
                            .matchParentSize()
                            .border(
                                width = 0.75.dp,
                                brush = if (isPressed) SolidColor(CinemaTheme.AccentCyanBorder) else CinemaTheme.GlassBorderBrush,
                                shape = cardShape,
                            ),
                    )
                }
            }
        }
    }
}

@Composable
private fun FollowedSeriesShelf(
    items: List<FollowedSeriesItem>,
    listState: LazyListState,
    posterMapper: (String) -> String,
    fallbackMapper: (FollowedSeriesItem) -> PosterFallbackKind,
    onOpen: (FollowedSeriesItem) -> Unit,
) {
    Column(modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 4.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("我的追更", color = CinemaTheme.TextPrimary, fontWeight = FontWeight.Bold, fontSize = 16.sp)
            Text("${items.size} 部在追", color = CinemaTheme.TextMuted, fontSize = 12.sp)
        }
        Spacer(Modifier.height(8.dp))
        LazyRow(
            state = listState,
            contentPadding = PaddingValues(horizontal = 16.dp, vertical = 4.dp),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            itemsIndexed(items, key = { idx, f -> "follow_${f.normKey}_$idx" }) { _, f ->
                val interactionSource = remember { MutableInteractionSource() }
                val isPressed by interactionSource.collectIsPressedAsState()
                val pressScale by animateFloatAsState(
                    targetValue = if (isPressed) 0.965f else 1f,
                    animationSpec = spring(stiffness = Spring.StiffnessMediumLow),
                    label = "mobileFollowPress",
                )
                val posterShape = RoundedCornerShape(14.dp)
                Column(
                    modifier = Modifier
                        .width(114.dp)
                        .clickable(interactionSource = interactionSource, indication = null) { onOpen(f) },
                ) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .aspectRatio(2f / 3f)
                            .graphicsLayer {
                                scaleX = pressScale
                                scaleY = pressScale
                                alpha = if (isPressed) 0.9f else 1f
                            }
                            .clip(posterShape)
                            .background(PosterCanvasBg),
                    ) {
                        CinemaPosterImage(
                            posterUrl = posterMapper(f.poster),
                            contentDescription = f.title,
                            fallbackKind = fallbackMapper(f),
                            contentScale = ContentScale.Crop,
                            modifier = Modifier.fillMaxSize(),
                        )
                        if (f.latestEpisodeCount > 0) {
                            val badgeShape = RoundedCornerShape(6.dp)
                            val badgeMod = if (f.hasUnreadUpdate) {
                                Modifier
                                    .clip(badgeShape)
                                    .background(Color(0xBA0B0F19))
                                    .background(CinemaTheme.WarmBadgeBg)
                                    .border(0.75.dp, CinemaTheme.WarmBadgeBorder, badgeShape)
                            } else {
                                Modifier
                                    .clip(badgeShape)
                                    .background(Color(0xCC0B0F19))
                                    .border(0.6.dp, CinemaTheme.GlassBorderBrush, badgeShape)
                            }
                            Box(
                                modifier = Modifier
                                    .align(Alignment.TopEnd)
                                    .padding(6.dp)
                                    .then(badgeMod)
                                    .padding(horizontal = 6.dp, vertical = 2.5.dp),
                            ) {
                                Text(
                                    text = "更新至第${f.latestEpisodeCount}集",
                                    color = if (f.hasUnreadUpdate) CinemaTheme.WarmBadgeText else CinemaTheme.IceCrystal,
                                    fontSize = 9.5.sp,
                                    fontWeight = FontWeight.Bold,
                                )
                            }
                        }
                        Box(
                            modifier = Modifier
                                .matchParentSize()
                                .border(
                                    width = 0.75.dp,
                                    brush = if (isPressed) SolidColor(CinemaTheme.AccentCyanBorder) else CinemaTheme.GlassBorderBrush,
                                    shape = posterShape,
                                ),
                        )
                    }
                    Spacer(Modifier.height(6.dp))
                    Text(
                        text = f.title,
                        color = CinemaTheme.TextPrimary,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.Medium,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
    }
}

@Composable
private fun CinemaPosterCard(
    item: VodItem,
    posterUrl: String,
    fallbackKind: PosterFallbackKind = PosterFallbackResolver.resolveForVod(item),
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    showSiteBadge: Boolean = false,
) {
    val score = remember(item) { extractPosterScore(item.vodScore, item.vodRemarks) }
    val siteBadgeLabel = remember(item.siteName, item.siteKey, showSiteBadge) {
        if (!showSiteBadge) {
            null
        } else {
            cleanSiteDisplayName(item.siteName.ifBlank { item.siteKey }, compact = true)
                .takeIf { it.isNotBlank() }
        }
    }
    val interactionSource = remember { MutableInteractionSource() }
    val isPressed by interactionSource.collectIsPressedAsState()
    val pressScale by animateFloatAsState(
        targetValue = if (isPressed) 0.965f else 1f,
        animationSpec = spring(stiffness = Spring.StiffnessMediumLow),
        label = "mobilePosterPress",
    )
    val posterShape = RoundedCornerShape(14.dp)
    Column(
        modifier = modifier
            .fillMaxWidth()
            .clickable(interactionSource = interactionSource, indication = null, onClick = onClick),
    ) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .aspectRatio(2f / 3f)
                .graphicsLayer {
                    scaleX = pressScale
                    scaleY = pressScale
                    alpha = if (isPressed) 0.9f else 1f
                }
                .clip(posterShape)
                .background(PosterCanvasBg),
        ) {
            CinemaPosterImage(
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
                        .padding(6.dp)
                        .widthIn(max = 84.dp)
                        .clip(RoundedCornerShape(6.dp))
                        .background(Color(0xCC0B0F19))
                        .background(CinemaTheme.AccentCyanSoft)
                        .border(0.6.dp, CinemaTheme.AccentCyanBorder, RoundedCornerShape(6.dp))
                        .padding(horizontal = 6.dp, vertical = 2.dp),
                ) {
                    Text(
                        text = siteBadgeLabel,
                        color = CinemaTheme.AccentCyan,
                        fontSize = 9.5.sp,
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
                        .padding(6.dp)
                        .clip(RoundedCornerShape(6.dp))
                        .background(Color(0xBA0B0F19))
                        .background(CinemaTheme.WarmBadgeBg)
                        .border(0.6.dp, CinemaTheme.WarmBadgeBorder, RoundedCornerShape(6.dp))
                        .padding(horizontal = 6.dp, vertical = 2.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(Icons.Rounded.Star, null, tint = CinemaTheme.WarmBadgeText, modifier = Modifier.size(10.dp))
                    Spacer(Modifier.width(2.dp))
                    Text(score, color = CinemaTheme.WarmBadgeText, fontSize = 10.sp, fontWeight = FontWeight.Bold)
                }
            }
            item.vodRemarks?.takeIf { it.isNotBlank() }?.let { rem ->
                Box(
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .fillMaxWidth()
                        .background(Brush.verticalGradient(listOf(Color.Transparent, Color(0xE00B0F19))))
                        .padding(horizontal = 7.dp, vertical = 5.dp),
                ) {
                    Text(rem, color = CinemaTheme.TextSecondary, fontSize = 10.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
            Box(
                modifier = Modifier
                    .matchParentSize()
                    .border(
                        width = 0.75.dp,
                        brush = if (isPressed) SolidColor(CinemaTheme.AccentCyanBorder) else CinemaTheme.GlassBorderBrush,
                        shape = posterShape,
                    ),
            )
        }
        Spacer(Modifier.height(7.dp))
        Text(
            text = item.vodName,
            color = CinemaTheme.TextPrimary,
            fontSize = 12.5.sp,
            fontWeight = FontWeight.Medium,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

// =========================================================================
// LIVE TV, SEARCH, AGGREGATE PAN, DETAIL, HISTORY, CLOUD, SETTINGS
// =========================================================================

@androidx.annotation.OptIn(UnstableApi::class)
@Composable
private fun MobileLiveScreen(vm: MobileViewModel) {
    val sources by vm.liveSources.collectAsState()
    val activeSrcIdx by vm.activeLiveSourceIdx.collectAsState()
    val loadingSrcIdx by vm.loadingLiveSourceIdx.collectAsState()
    val groups by vm.liveGroups.collectAsState()
    val selectedGroupIdx by vm.activeLiveGroupIdx.collectAsState()
    val loading by vm.liveLoading.collectAsState()
    val error by vm.liveError.collectAsState()
    val activeChannel by vm.activeLiveChannel.collectAsState()
    val activeLineIdx by vm.activeLiveLineIdx.collectAsState()

    var isFullscreen by remember { mutableStateOf(false) }

    BackHandler(enabled = isFullscreen) {
        isFullscreen = false
    }

    val context = LocalContext.current
    val activity = context as? Activity
    val livePlayer = remember { AuvMediaPlayer(context, isTvLowMem = false) }
    val liveState by livePlayer.state.collectAsState()
    var livePlayerViewRef by remember { mutableStateOf<PlayerView?>(null) }
    val liveLifecycleOwner = LocalLifecycleOwner.current
    val liveResolutionBadge = remember(liveState.videoWidth, liveState.videoHeight) {
        AuvMediaPlayer.formatVideoResolutionBadge(liveState.videoWidth, liveState.videoHeight)
    }

    DisposableEffect(liveLifecycleOwner, livePlayer) {
        val observer = LifecycleEventObserver { _, event ->
            when (event) {
                Lifecycle.Event.ON_STOP -> {
                    livePlayer.onAppBackgrounded(inPictureInPicture = false)
                    livePlayerViewRef?.onPause()
                }
                Lifecycle.Event.ON_START -> {
                    livePlayerViewRef?.onResume()
                    livePlayer.onAppForegrounded()
                }
                else -> {}
            }
        }
        liveLifecycleOwner.lifecycle.addObserver(observer)
        onDispose { liveLifecycleOwner.lifecycle.removeObserver(observer) }
    }

    DisposableEffect(Unit) { onDispose { livePlayer.release() } }

    var triedLinesForCh by remember(activeChannel?.id) { mutableIntStateOf(0) }
    var activeOpenToken by remember { mutableLongStateOf(-1L) }
    var trackedLivePlayToken by remember { mutableLongStateOf(-1L) }
    var trackedLiveFailToken by remember { mutableLongStateOf(-1L) }

    LaunchedEffect(activeChannel, activeLineIdx) {
        val ch = activeChannel ?: return@LaunchedEffect
        val line = ch.lines.getOrNull(activeLineIdx) ?: ch.lines.firstOrNull() ?: return@LaunchedEffect
        activeOpenToken = livePlayer.prepareForSwitch()
        vm.repo.ensureProxyStarted()
        activeOpenToken = livePlayer.open(
            url = vm.repo.buildLiveProxyUrl(line.url, line.ua, line.referer),
            startPositionMs = 0L,
            isLive = true,
            fallbackDirectUrl = line.url,
            ua = line.ua,
            referer = line.referer,
        )
    }

    LaunchedEffect(liveState.isPlaying, liveState.videoWidth, activeOpenToken) {
        if ((liveState.isPlaying || liveState.videoWidth > 0) && activeOpenToken > 0L && trackedLivePlayToken != activeOpenToken) {
            trackedLivePlayToken = activeOpenToken
            val lineUrl = activeChannel?.lines?.getOrNull(activeLineIdx)?.url
                ?: activeChannel?.lines?.firstOrNull()?.url
            AuvAnalytics.track(
                "live_channel_played",
                mapOf("stream_kind" to AuvAnalytics.classifyLiveStreamKind(lineUrl)),
            )
        }
    }

    LaunchedEffect(liveState.errorMessage, liveState.errorOpenToken, activeChannel?.id, activeLineIdx) {
        val ch = activeChannel ?: return@LaunchedEffect
        val errMsg = liveState.errorMessage
        if (errMsg != null && liveState.errorOpenToken == activeOpenToken) {
            if (activeOpenToken > 0L && trackedLiveFailToken != activeOpenToken) {
                trackedLiveFailToken = activeOpenToken
                val lineUrl = ch.lines.getOrNull(activeLineIdx)?.url ?: ch.lines.firstOrNull()?.url
                AuvAnalytics.track(
                    "live_channel_failed",
                    mapOf(
                        "stream_kind" to AuvAnalytics.classifyLiveStreamKind(lineUrl),
                        "error_kind" to AuvAnalytics.classifyErrorKind(errMsg),
                    ),
                )
            }
            if (ch.lines.size > 1 && triedLinesForCh + 1 < ch.lines.size) {
                triedLinesForCh += 1
                vm.selectLiveChannel(ch, (activeLineIdx + 1) % ch.lines.size)
            }
        }
    }

    LaunchedEffect(isFullscreen) {
        activity?.requestedOrientation = if (isFullscreen) {
            android.content.pm.ActivityInfo.SCREEN_ORIENTATION_SENSOR_LANDSCAPE
        } else {
            android.content.pm.ActivityInfo.SCREEN_ORIENTATION_UNSPECIFIED
        }
    }

    Column(modifier = Modifier.fillMaxSize().then(if (isFullscreen) Modifier else Modifier.statusBarsPadding())) {
        if (sources.isEmpty() && !loading) {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.padding(32.dp)) {
                    Box(
                        modifier = Modifier
                            .size(58.dp)
                            .cyanSelectedGlass(RoundedCornerShape(16.dp)),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(Icons.Rounded.LiveTv, null, tint = CinemaTheme.AccentCyan, modifier = Modifier.size(28.dp))
                    }
                    Spacer(Modifier.height(14.dp))
                    Text("尚未配置电视直播源", color = CinemaTheme.TextPrimary, fontWeight = FontWeight.Bold, fontSize = 17.sp)
                    Spacer(Modifier.height(6.dp))
                    Text("支持 M3U / TXT 直播表，或在「设置 → 我的设备」关联其他设备同步", color = CinemaTheme.TextMuted, fontSize = 12.5.sp, textAlign = TextAlign.Center)
                    Spacer(Modifier.height(18.dp))
                    WhitePrimaryPill("前往设置配置") { vm.selectTab(MobileTab.SETTINGS) }
                }
            }
            return
        }

        Box(
            modifier = Modifier
                .fillMaxWidth()
                .then(if (isFullscreen) Modifier.fillMaxSize() else Modifier.aspectRatio(16f / 9f))
                .background(Color.Black),
        ) {
            AndroidView(
                factory = { ctx ->
                    PlayerView(ctx).apply {
                        useController = false
                        keepScreenOn = true
                        player = livePlayer.exoPlayer
                    }.also { livePlayerViewRef = it }
                },
                update = { pv ->
                    if (pv.player !== livePlayer.exoPlayer) pv.player = livePlayer.exoPlayer
                    livePlayerViewRef = pv
                },
                modifier = Modifier.fillMaxSize(),
            )
            if (liveState.isBuffering || loading) {
                CircularProgressIndicator(color = CinemaTheme.AccentCyan, strokeWidth = 2.5.dp, modifier = Modifier.align(Alignment.Center).size(30.dp))
            }
            Row(
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .fillMaxWidth()
                    .background(Brush.verticalGradient(listOf(Color(0xCC0B0F19), Color.Transparent)))
                    .padding(horizontal = 12.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                    modifier = Modifier.weight(1f),
                ) {
                    Box(modifier = Modifier.clip(RoundedCornerShape(5.dp)).background(CinemaTheme.LiveRed).padding(horizontal = 6.dp, vertical = 2.dp)) {
                        Text("直播中", color = Color.White, fontSize = 10.sp, fontWeight = FontWeight.Bold)
                    }
                    Text(
                        activeChannel?.name ?: "电视直播",
                        color = CinemaTheme.TextPrimary,
                        fontSize = 14.sp,
                        fontWeight = FontWeight.SemiBold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f, fill = false),
                    )
                    liveResolutionBadge?.let { lbl ->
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
                }
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    val ch = activeChannel
                    if (ch != null && ch.lines.size > 1) {
                        FrostedGlassPill("线路 ${activeLineIdx + 1}/${ch.lines.size}") {
                            vm.selectLiveChannel(ch, (activeLineIdx + 1) % ch.lines.size)
                        }
                    }
                    IconButton(onClick = { isFullscreen = !isFullscreen }, modifier = Modifier.size(34.dp)) {
                        Icon(Icons.Rounded.Fullscreen, "全屏", tint = CinemaTheme.TextPrimary, modifier = Modifier.size(20.dp))
                    }
                }
            }
            liveState.errorMessage?.let { msg ->
                Box(modifier = Modifier.align(Alignment.BottomCenter).fillMaxWidth().background(Color(0xD90B0F19)).padding(12.dp)) {
                    Text(msg, color = CinemaTheme.Danger, fontSize = 12.sp)
                }
            }
        }

        if (!isFullscreen) {
            if (sources.size > 1) {
                LazyRow(
                    state = vm.liveSourceRowState,
                    contentPadding = PaddingValues(horizontal = 16.dp, vertical = 10.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    itemsIndexed(sources, key = { idx, src -> "${idx}_${src.url}" }) { idx, src ->
                        val isLoadingThis = loadingSrcIdx == idx && idx != activeSrcIdx
                        val pillLabel = if (isLoadingThis) "${src.name} · 加载中" else src.name
                        CinemaFilterPill(pillLabel, idx == activeSrcIdx || isLoadingThis) {
                            vm.loadLiveSource(idx, allowFallback = false)
                        }
                    }
                }
            } else {
                Spacer(Modifier.height(10.dp))
            }

            if (groups.isNotEmpty()) {
                val safeGroupIdx = selectedGroupIdx.coerceIn(0, groups.lastIndex)
                LazyRow(
                    state = vm.liveGroupRowState,
                    contentPadding = PaddingValues(horizontal = 16.dp),
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier.padding(bottom = 10.dp),
                ) {
                    itemsIndexed(groups, key = { idx, g -> "${activeSrcIdx}_${idx}_${g.name}" }) { idx, g ->
                        CinemaFilterPill("${g.name} · ${g.channels.size}", idx == safeGroupIdx) { vm.selectLiveGroup(idx) }
                    }
                }
                val channels = groups.getOrNull(safeGroupIdx)?.channels.orEmpty()
                LazyColumn(
                    state = vm.getLiveChannelListState(activeSrcIdx, safeGroupIdx),
                    contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 104.dp),
                    verticalArrangement = Arrangement.spacedBy(6.dp),
                    modifier = Modifier.weight(1f),
                ) {
                    itemsIndexed(channels, key = { idx, ch -> "${activeSrcIdx}_${safeGroupIdx}_${ch.id}_$idx" }) { idx, ch ->
                        val active = activeChannel?.id == ch.id
                        val rowMod = if (active) {
                            Modifier.fillMaxWidth().cyanSelectedGlass(RoundedCornerShape(12.dp))
                        } else {
                            Modifier.fillMaxWidth().frostedGlass(RoundedCornerShape(12.dp))
                        }
                        Row(
                            modifier = rowMod
                                .clickable { vm.selectLiveChannel(ch, 0) }
                                .padding(horizontal = 14.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text("%03d".format(idx + 1), color = if (active) CinemaTheme.AccentCyan else CinemaTheme.TextMuted, fontFamily = FontFamily.Monospace, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                            Spacer(Modifier.width(12.dp))
                            Text(ch.name, color = if (active) CinemaTheme.AccentCyan else CinemaTheme.TextPrimary, fontSize = 14.sp, fontWeight = if (active) FontWeight.Bold else FontWeight.Normal, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text("${ch.lines.size} 线路", color = if (active) CinemaTheme.IceCrystal else CinemaTheme.TextMuted, fontSize = 11.sp)
                        }
                    }
                }
            } else if (error != null) {
                Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    Text(error!!, color = CinemaTheme.Danger, fontSize = 13.sp)
                }
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun MobileSearchScreen(vm: MobileViewModel) {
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
    var searchFocused by remember { mutableStateOf(false) }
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

    Column(modifier = Modifier.fillMaxSize().statusBarsPadding().padding(horizontal = 16.dp)) {
        Spacer(Modifier.height(14.dp))
        Text("探索与搜索", color = CinemaTheme.TextPrimary, fontWeight = FontWeight.Bold, fontSize = 22.sp)
        Spacer(Modifier.height(14.dp))

        if (!hasSubscription) {
            Box(modifier = Modifier.fillMaxSize().padding(bottom = 84.dp), contentAlignment = Alignment.Center) {
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    modifier = Modifier
                        .fillMaxWidth()
                        .frostedGlass(RoundedCornerShape(22.dp), elevated = true)
                        .padding(horizontal = 24.dp, vertical = 28.dp),
                ) {
                    Box(
                        modifier = Modifier
                            .size(56.dp)
                            .cyanSelectedGlass(RoundedCornerShape(16.dp)),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(Icons.Rounded.Search, null, tint = CinemaTheme.AccentCyan, modifier = Modifier.size(26.dp))
                    }
                    Spacer(Modifier.height(14.dp))
                    Text("尚未配置点播订阅源", color = CinemaTheme.TextPrimary, fontWeight = FontWeight.Bold, fontSize = 17.sp)
                    Spacer(Modifier.height(6.dp))
                    Text(
                        "配置点播订阅源后即可聚合检索影片与网盘分享，或在「我的设备」关联其他设备同步片源",
                        color = CinemaTheme.TextMuted,
                        fontSize = 12.5.sp,
                        textAlign = TextAlign.Center,
                        lineHeight = 18.sp,
                    )
                    Spacer(Modifier.height(18.dp))
                    WhitePrimaryPill("前往设置配置") { vm.selectTab(MobileTab.SETTINGS) }
                }
            }
            return
        }

        val searchShape = RoundedCornerShape(999.dp)
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .height(46.dp)
                .then(
                    if (searchFocused) {
                        Modifier
                            .clip(searchShape)
                            .background(CinemaTheme.GlassElevatedBrush)
                            .border(1.15.dp, CinemaTheme.AccentCyanBorder, searchShape)
                    } else {
                        Modifier.frostedGlass(searchShape, elevated = true)
                    },
                )
                .padding(start = 14.dp, end = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                Icons.Rounded.Search,
                null,
                tint = if (searchFocused) CinemaTheme.AccentCyan else CinemaTheme.TextSecondary,
                modifier = Modifier.size(20.dp),
            )
            Spacer(Modifier.width(10.dp))
            Box(modifier = Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                if (input.isEmpty()) Text("搜索影片、剧集、演员或网盘分享", color = CinemaTheme.TextMuted, fontSize = 13.5.sp)
                BasicTextField(
                    value = input,
                    onValueChange = {
                        input = it
                        vm.updateSearchSuggestions(it)
                    },
                    singleLine = true,
                    cursorBrush = SolidColor(CinemaTheme.AccentCyan),
                    textStyle = TextStyle(color = CinemaTheme.TextPrimary, fontSize = 14.sp),
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                    keyboardActions = KeyboardActions(onSearch = {
                        vm.clearSearchSuggestions()
                        vm.searchVod(input)
                    }),
                    modifier = Modifier
                        .fillMaxWidth()
                        .onFocusChanged {
                            searchFocused = it.isFocused
                            if (it.isFocused && input.isNotBlank()) {
                                vm.updateSearchSuggestions(input)
                            }
                        },
                )
            }
            if (input.isNotEmpty()) {
                Icon(
                    Icons.Rounded.Close,
                    "清除",
                    tint = CinemaTheme.TextMuted,
                    modifier = Modifier.size(18.dp).clickable {
                        input = ""
                        vm.clearSearch()
                    },
                )
                Spacer(Modifier.width(8.dp))
            }
            Box(
                modifier = Modifier
                    .size(34.dp)
                    .then(
                        if (input.isNotBlank()) {
                            Modifier
                                .shadow(
                                    elevation = 10.dp,
                                    shape = CircleShape,
                                    ambientColor = CinemaTheme.PrimaryCtaGlow,
                                    spotColor = CinemaTheme.PrimaryCtaGlow,
                                )
                                .clip(CircleShape)
                                .background(CinemaTheme.PrimaryCtaBrush)
                        } else {
                            Modifier
                                .clip(CircleShape)
                                .background(CinemaTheme.AccentCyanSoft)
                                .border(0.85.dp, CinemaTheme.AccentCyanBorder, CircleShape)
                        },
                    )
                    .clickable {
                        vm.clearSearchSuggestions()
                        vm.searchVod(input)
                    },
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    imageVector = Icons.Rounded.Search,
                    contentDescription = "搜索",
                    tint = if (input.isNotBlank()) CinemaTheme.PureWhite else CinemaTheme.AccentCyan,
                    modifier = Modifier.size(17.dp),
                )
            }
        }

        Spacer(Modifier.height(10.dp))

        if (suggestions.isNotEmpty() && input.isNotBlank() && (searchFocused || input.trim() != query.trim())) {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(bottom = 10.dp)
                    .frostedGlass(RoundedCornerShape(16.dp), elevated = true)
                    .padding(vertical = 4.dp),
            ) {
                suggestions.forEachIndexed { idx, item ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clickable {
                                input = item.keyword
                                searchFocused = false
                                vm.clearSearchSuggestions()
                                vm.searchVod(item.keyword)
                            }
                            .padding(horizontal = 14.dp, vertical = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(
                            Icons.Rounded.Search,
                            contentDescription = null,
                            tint = CinemaTheme.AccentCyan.copy(alpha = 0.8f),
                            modifier = Modifier.size(16.dp),
                        )
                        Spacer(Modifier.width(10.dp))
                        Text(
                            text = item.keyword,
                            color = CinemaTheme.TextPrimary,
                            fontSize = 13.5.sp,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                            modifier = Modifier.weight(1f),
                        )
                        if (item.tag.isNotBlank()) {
                            Spacer(Modifier.width(8.dp))
                            Text(
                                text = item.tag,
                                color = CinemaTheme.TextMuted,
                                fontSize = 11.sp,
                                modifier = Modifier
                                    .clip(RoundedCornerShape(999.dp))
                                    .background(Color(0x2694A3B8))
                                    .padding(horizontal = 7.dp, vertical = 2.dp),
                            )
                        }
                    }
                    if (idx < suggestions.lastIndex) {
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 14.dp)
                                .height(0.5.dp)
                                .background(Color(0x1FFFFFFF)),
                        )
                    }
                }
            }
        }

        if (results.isNotEmpty()) {
            Row(
                modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    text = "共 ${results.size} 条 · ${siteOptions.size} 个来源",
                    color = CinemaTheme.TextMuted,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Medium,
                )
                if (loading && progress.second > 0) {
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        CircularProgressIndicator(
                            color = CinemaTheme.AccentCyan,
                            strokeWidth = 1.8.dp,
                            modifier = Modifier.size(12.dp),
                        )
                        Text(
                            text = "搜源中 ${progress.first}/${progress.second}",
                            color = CinemaTheme.AccentCyan,
                            fontSize = 11.5.sp,
                        )
                    }
                }
            }

            if (siteOptions.isNotEmpty()) {
                LazyRow(
                    state = vm.searchFilterRowState,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    modifier = Modifier.fillMaxWidth().padding(bottom = 12.dp),
                ) {
                    item(key = SearchSiteCandidatePlanner.ALL_SITES_KEY) {
                        CinemaFilterPill(
                            label = "全部 · ${results.size}",
                            selected = effectiveFilter == SearchSiteCandidatePlanner.ALL_SITES_KEY,
                        ) {
                            vm.selectSearchSiteFilter(SearchSiteCandidatePlanner.ALL_SITES_KEY)
                        }
                    }
                    itemsIndexed(siteOptions, key = { idx, opt -> "search_site_${opt.siteKey}_$idx" }) { _, opt ->
                        CinemaFilterPill(
                            label = "${opt.displayName} · ${opt.count}",
                            selected = effectiveFilter == opt.siteKey,
                        ) {
                            vm.selectSearchSiteFilter(opt.siteKey)
                        }
                    }
                }
            }

            LazyVerticalGrid(
                state = vm.getSearchGridState(effectiveFilter),
                columns = GridCells.Fixed(3),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp),
                contentPadding = PaddingValues(bottom = 104.dp),
                modifier = Modifier.fillMaxSize(),
            ) {
                gridItemsIndexed(filteredResults, key = { idx, item -> "search_${item.siteKey}:${item.vodId}:${item.vodName}_$idx" }) { _, item ->
                    CinemaPosterCard(
                        item = item,
                        posterUrl = vm.repo.buildPosterProxyUrl(item.vodPic),
                        fallbackKind = PosterFallbackResolver.resolveForVod(item, vm.findSiteByKey(item.siteKey)),
                        showSiteBadge = true,
                        onClick = { vm.openVodItem(item) },
                    )
                }
            }
        } else if (loading) {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    CircularProgressIndicator(color = CinemaTheme.AccentCyan, strokeWidth = 2.5.dp)
                    Spacer(Modifier.height(10.dp))
                    Text(
                        text = if (progress.second > 0) "正在搜索 (${progress.first}/${progress.second})..." else "正在搜索...",
                        color = CinemaTheme.TextMuted,
                        fontSize = 12.5.sp,
                    )
                }
            }
        } else {
            Column(
                modifier = Modifier
                    .fillMaxSize()
                    .verticalScroll(rememberScrollState())
                    .padding(top = 8.dp, bottom = 104.dp),
            ) {
                if (query.isNotBlank()) {
                    Text(
                        text = "未找到与「$query」匹配的片源",
                        color = CinemaTheme.TextSubtle,
                        fontSize = 13.sp,
                        modifier = Modifier
                            .align(Alignment.CenterHorizontally)
                            .padding(vertical = 18.dp),
                    )
                }
                if (searchHistory.isNotEmpty()) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Text(
                            "搜索历史",
                            color = CinemaTheme.TextMuted,
                            fontSize = 12.5.sp,
                            fontWeight = FontWeight.Medium,
                        )
                        Row(
                            modifier = Modifier
                                .clip(RoundedCornerShape(999.dp))
                                .clickable { vm.clearSearchHistory() }
                                .padding(horizontal = 6.dp, vertical = 2.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(3.dp),
                        ) {
                            Icon(
                                Icons.Rounded.DeleteOutline,
                                contentDescription = "清空搜索历史",
                                tint = CinemaTheme.TextMuted,
                                modifier = Modifier.size(14.dp),
                            )
                            Text("清空", color = CinemaTheme.TextMuted, fontSize = 12.sp)
                        }
                    }
                    Spacer(Modifier.height(10.dp))
                    FlowRow(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        searchHistory.forEach { term ->
                            Row(
                                modifier = Modifier
                                    .frostedGlass(RoundedCornerShape(999.dp))
                                    .clickable {
                                        input = term
                                        vm.searchVod(term, trigger = "history")
                                    }
                                    .padding(start = 13.dp, end = 8.dp, top = 6.dp, bottom = 6.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(6.dp),
                            ) {
                                Text(
                                    text = term,
                                    color = CinemaTheme.TextSecondary,
                                    fontSize = 12.5.sp,
                                    fontWeight = FontWeight.Medium,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.widthIn(max = 180.dp),
                                )
                                Icon(
                                    imageVector = Icons.Rounded.Close,
                                    contentDescription = "删除",
                                    tint = CinemaTheme.TextMuted,
                                    modifier = Modifier
                                        .size(14.dp)
                                        .clickable { vm.removeSearchHistoryItem(term) },
                                )
                            }
                        }
                    }
                    Spacer(Modifier.height(20.dp))
                }
                if (hotKeywords.isNotEmpty()) {
                    Text(
                        "热门搜索",
                        color = CinemaTheme.TextMuted,
                        fontSize = 12.5.sp,
                        fontWeight = FontWeight.Medium,
                    )
                    Spacer(Modifier.height(10.dp))
                    FlowRow(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(8.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        hotKeywords.forEach { kw ->
                            Box(
                                modifier = Modifier
                                    .frostedGlass(RoundedCornerShape(999.dp))
                                    .clickable {
                                        input = kw
                                        vm.searchVod(kw, trigger = "hot")
                                    }
                                    .padding(horizontal = 14.dp, vertical = 7.dp),
                            ) {
                                Text(
                                    text = kw,
                                    color = CinemaTheme.TextSecondary,
                                    fontSize = 12.5.sp,
                                    fontWeight = FontWeight.Medium,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.widthIn(max = 200.dp),
                                )
                            }
                        }
                    }
                } else if (hotLoading && searchHistory.isEmpty() && query.isBlank()) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(top = 48.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        CircularProgressIndicator(
                            color = CinemaTheme.AccentCyan,
                            strokeWidth = 2.dp,
                            modifier = Modifier.size(20.dp),
                        )
                    }
                } else if (searchHistory.isEmpty() && query.isBlank()) {
                    Spacer(Modifier.height(48.dp))
                    Text(
                        text = "输入关键词搜索影片与网盘分享",
                        color = CinemaTheme.TextSubtle,
                        fontSize = 13.sp,
                        modifier = Modifier.align(Alignment.CenterHorizontally),
                    )
                }
            }
        }
    }
}

@Composable
private fun MobileAggregatePanScreen(
    vm: MobileViewModel,
    siteKey: String,
    siteName: String,
    keyword: String,
    onBack: () -> Unit,
) {
    val groups by vm.aggGroups.collectAsState()
    val loading by vm.aggLoading.collectAsState()
    val selectedDriveIdx by vm.aggSelectedDriveIdx.collectAsState()
    var searchKw by remember { mutableStateOf(keyword) }

    BackHandler {
        if (selectedDriveIdx >= 0) vm.selectAggDrive(-1) else onBack()
    }

    Column(modifier = Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().padding(horizontal = 16.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(vertical = 10.dp)) {
            CircularBackButton { if (selectedDriveIdx >= 0) vm.selectAggDrive(-1) else onBack() }
            Spacer(Modifier.width(12.dp))
            Column {
                Text(siteName.ifBlank { "聚合网盘" }, color = CinemaTheme.TextPrimary, fontWeight = FontWeight.Bold, fontSize = 16.sp)
                Text(if (selectedDriveIdx < 0) "第 1 层 · 网盘分类" else "第 2 层 · ${groups.getOrNull(selectedDriveIdx)?.brandName.orEmpty()}", color = CinemaTheme.IceCrystal, fontSize = 11.5.sp)
            }
        }

        if (selectedDriveIdx < 0) {
            var aggFocused by remember { mutableStateOf(false) }
            val aggShape = RoundedCornerShape(999.dp)
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(44.dp)
                    .then(
                        if (aggFocused) {
                            Modifier
                                .clip(aggShape)
                                .background(CinemaTheme.GlassElevatedBrush)
                                .border(1.1.dp, CinemaTheme.AccentCyanBorder, aggShape)
                        } else {
                            Modifier.frostedGlass(aggShape)
                        },
                    )
                    .padding(start = 14.dp, end = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                BasicTextField(
                    value = searchKw,
                    onValueChange = { searchKw = it },
                    singleLine = true,
                    cursorBrush = SolidColor(CinemaTheme.AccentCyan),
                    textStyle = TextStyle(color = CinemaTheme.TextPrimary, fontSize = 13.5.sp),
                    modifier = Modifier
                        .weight(1f)
                        .onFocusChanged { aggFocused = it.isFocused },
                    decorationBox = { inner ->
                        if (searchKw.isEmpty()) Text("输入影片名检索全网网盘分享", color = CinemaTheme.TextMuted, fontSize = 13.sp)
                        inner()
                    },
                )
                Box(
                    modifier = Modifier
                        .shadow(8.dp, RoundedCornerShape(999.dp), ambientColor = CinemaTheme.PrimaryCtaGlow, spotColor = CinemaTheme.PrimaryCtaGlow)
                        .clip(RoundedCornerShape(999.dp))
                        .background(CinemaTheme.PrimaryCtaBrush)
                        .clickable { vm.openAggregatePan(siteKey, siteName, searchKw) }
                        .padding(horizontal = 14.dp, vertical = 5.dp),
                ) {
                    Text("检索", color = CinemaTheme.PureWhite, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                }
            }
            Spacer(Modifier.height(14.dp))
        }

        if (loading) {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = CinemaTheme.AccentCyan) }
        } else if (selectedDriveIdx < 0) {
            LazyColumn(state = vm.aggDriveListState, verticalArrangement = Arrangement.spacedBy(10.dp)) {
                itemsIndexed(groups) { idx, grp ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .frostedGlass(RoundedCornerShape(16.dp))
                            .clickable { vm.selectAggDrive(idx) }
                            .padding(16.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Box(modifier = Modifier.size(40.dp).cyanSelectedGlass(RoundedCornerShape(12.dp)), contentAlignment = Alignment.Center) {
                                Icon(Icons.Rounded.Cloud, null, tint = CinemaTheme.AccentCyan, modifier = Modifier.size(22.dp))
                            }
                            Spacer(Modifier.width(12.dp))
                            Column {
                                Text(grp.brandName, color = CinemaTheme.TextPrimary, fontWeight = FontWeight.SemiBold, fontSize = 15.sp)
                                Text("共 ${grp.items.size} 条分享资源", color = CinemaTheme.TextMuted, fontSize = 12.sp)
                            }
                        }
                        Icon(Icons.AutoMirrored.Rounded.KeyboardArrowRight, null, tint = CinemaTheme.TextSecondary)
                    }
                }
            }
        } else {
            val drive = groups.getOrNull(selectedDriveIdx)
            LazyColumn(state = vm.getAggItemsListState(selectedDriveIdx), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                items(drive?.items.orEmpty()) { res ->
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .frostedGlass(RoundedCornerShape(14.dp))
                            .clickable {
                                val prov = res.provider ?: drive?.provider ?: "quark"
                                vm.openAggregatePanShare(prov, res.url, res.title, siteKey, siteName)
                            }
                            .padding(14.dp),
                    ) {
                        Text(res.title, color = CinemaTheme.TextPrimary, fontWeight = FontWeight.Medium, fontSize = 14.sp, maxLines = 2)
                        Spacer(Modifier.height(4.dp))
                        Text(listOfNotNull(res.source, res.datetime).joinToString(" · ").ifBlank { res.url }, color = CinemaTheme.TextMuted, fontSize = 11.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
        }
    }
}

@Composable
private fun MobileDetailScreen(vm: MobileViewModel, titleHint: String, onBack: () -> Unit) {
    BackHandler { onBack() }
    val loading by vm.detailLoading.collectAsState()
    val detail by vm.currentDetail.collectAsState()
    val error by vm.detailError.collectAsState()
    val lineProbes by vm.lineProbes.collectAsState()
    val lineProbing by vm.lineProbing.collectAsState()
    val follows by vm.follows.collectAsState()
    val selectionTick by vm.detailSelectionTick.collectAsState()

    val context = LocalContext.current
    val notifPermLauncher = rememberLauncherForActivityResult(
        contract = ActivityResultContracts.RequestPermission(),
    ) { _ -> }

    val detailKey = remember(detail?.siteKey, detail?.vodId) {
        "${detail?.siteKey.orEmpty()}::${detail?.vodId.orEmpty()}"
    }
    val savedSelection = remember(detailKey, selectionTick) { vm.getDetailSelection(detailKey) }
    var selectedLineIdx by remember(detailKey, selectionTick) { mutableIntStateOf(savedSelection.lineIdx) }
    var userManuallyPickedLine by remember(detailKey, selectionTick) { mutableStateOf(savedSelection.manual) }

    // Auto-select fastest alive probed line unless user manually chose one
    LaunchedEffect(lineProbes, detail?.playLines?.size, userManuallyPickedLine) {
        val det = detail ?: return@LaunchedEffect
        if (userManuallyPickedLine || lineProbes.isEmpty()) return@LaunchedEffect
        val bestAlive = lineProbes.entries
            .filter { it.key in det.playLines.indices && it.value.alive && it.value.speedKbps > 0L }
            .maxByOrNull { it.value.speedKbps }
        if (bestAlive != null && bestAlive.key != selectedLineIdx) {
            selectedLineIdx = bestAlive.key
            vm.setDetailSelectedLine(detailKey, bestAlive.key, false)
        } else if (lineProbes[selectedLineIdx]?.alive == false) {
            val firstNotDead = det.playLines.indices.firstOrNull { lineProbes[it]?.alive != false }
            if (firstNotDead != null) {
                selectedLineIdx = firstNotDead
                vm.setDetailSelectedLine(detailKey, firstNotDead, false)
            }
        }
    }

    Box(modifier = Modifier.fillMaxSize().cinemaAmbientCanvas()) {
        if (loading) {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = CinemaTheme.AccentCyan) }
        } else if (error != null || detail == null) {
            Column(modifier = Modifier.fillMaxSize().statusBarsPadding().padding(20.dp)) {
                CircularBackButton(onBack)
                Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    Text(error ?: "详情加载失败", color = CinemaTheme.Danger, fontSize = 14.sp)
                }
            }
        } else {
            val det: VodDetail = detail!!
            val posterUrl = vm.repo.buildPosterProxyUrl(det.vodPic)
            val detailFallbackKind = remember(det.siteKey, det.vodId, det.siteName, det.playLines) {
                PosterFallbackResolver.resolveForDetail(det, vm.findSiteByKey(det.siteKey))
            }
            val ambient = Color(AmbientPalette.fallbackColorInt("${det.vodId}:${det.vodName}"))
            val safeLineIdx = selectedLineIdx.coerceIn(0, (det.playLines.size - 1).coerceAtLeast(0))
            val firstLineEps = det.playLines.getOrNull(safeLineIdx)?.episodes.orEmpty()
            val normTitle = remember(det.vodName) { vm.repo.normalizeTitle(det.vodName) }
            val isFollowed = remember(follows, normTitle) {
                follows.any { !it.deleted && it.normKey == normTitle }
            }

            MobileDetailContent(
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
                    selectedLineIdx = idx
                    vm.setDetailSelectedLine(detailKey, idx, true)
                },
                onToggleFollow = {
                    val nowFollowed = vm.toggleFollow(det)
                    if (nowFollowed && Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                        val granted = ContextCompat.checkSelfPermission(
                            context,
                            Manifest.permission.POST_NOTIFICATIONS,
                        ) == PackageManager.PERMISSION_GRANTED
                        if (!granted) {
                            notifPermLauncher.launch(Manifest.permission.POST_NOTIFICATIONS)
                        }
                    }
                },
                onBack = onBack,
            )
        }
    }
}

@Composable
private fun MobileDetailContent(
    vm: MobileViewModel,
    det: VodDetail,
    titleHint: String,
    detailKey: String,
    safeLineIdx: Int,
    savedSelection: MobileViewModel.DetailSelection,
    lineProbes: Map<Int, StreamProbeResult>,
    lineProbing: Boolean,
    isFollowed: Boolean,
    onSelectLine: (Int) -> Unit,
    onToggleFollow: () -> Unit,
    onBack: () -> Unit,
) {
    val posterUrl = vm.repo.buildPosterProxyUrl(det.vodPic)
    val detailFallbackKind = remember(det.siteKey, det.vodId, det.siteName, det.playLines) {
        PosterFallbackResolver.resolveForDetail(det, vm.findSiteByKey(det.siteKey))
    }
    val ambient = Color(AmbientPalette.fallbackColorInt("${det.vodId}:${det.vodName}"))
    val firstLineEps = det.playLines.getOrNull(safeLineIdx)?.episodes.orEmpty()

    // Full-screen blurred poster ambient backdrop under frosted glass panels
    if (PosterFallbackResolver.hasUsablePosterUrl(posterUrl)) {
        AsyncImage(
            model = posterUrl,
            contentDescription = null,
            contentScale = ContentScale.Crop,
            modifier = Modifier.fillMaxSize().blur(36.dp).alpha(0.42f),
        )
    }
    Box(
        modifier = Modifier.fillMaxSize().background(
            Brush.verticalGradient(
                0f to ambient.copy(alpha = 0.56f),
                0.48f to Color(0xDB0B0F19),
                1f to CinemaTheme.BgCanvas,
            ),
        ),
    )

    Column(modifier = Modifier.fillMaxSize()) {
        MobileDetailHeroHeader(
            det = det,
            titleHint = titleHint,
            posterUrl = posterUrl,
            fallbackKind = detailFallbackKind,
            safeLineIdx = safeLineIdx,
            firstLineEps = firstLineEps,
            savedSelection = savedSelection,
            isFollowed = isFollowed,
            onPlay = { playIdx -> vm.openPlayer(det, safeLineIdx, playIdx) },
            onToggleFollow = onToggleFollow,
            onBack = onBack,
        )
        Spacer(Modifier.height(12.dp))
        MobileDetailLinesAndEpisodes(
            vm = vm,
            det = det,
            detailKey = detailKey,
            safeLineIdx = safeLineIdx,
            firstLineEps = firstLineEps,
            savedSelection = savedSelection,
            lineProbes = lineProbes,
            lineProbing = lineProbing,
            onSelectLine = onSelectLine,
            modifier = Modifier.fillMaxWidth().weight(1f),
        )
    }
}

@Composable
private fun MobileDetailHeroHeader(
    det: VodDetail,
    titleHint: String,
    posterUrl: String,
    fallbackKind: PosterFallbackKind,
    safeLineIdx: Int,
    firstLineEps: List<VodEpisode>,
    savedSelection: MobileViewModel.DetailSelection,
    isFollowed: Boolean,
    onPlay: (Int) -> Unit,
    onToggleFollow: () -> Unit,
    onBack: () -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .statusBarsPadding()
            .padding(horizontal = 16.dp, vertical = 10.dp),
    ) {
        CircularBackButton(onBack)
        Spacer(Modifier.height(14.dp))
        Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.Bottom) {
            val detailPosterShape = RoundedCornerShape(14.dp)
            Box(
                modifier = Modifier
                    .width(106.dp)
                    .height(154.dp)
                    .shadow(18.dp, detailPosterShape)
                    .clip(detailPosterShape)
                    .background(PosterCanvasBg),
            ) {
                CinemaPosterImage(
                    posterUrl = posterUrl,
                    contentDescription = det.vodName,
                    fallbackKind = fallbackKind,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.fillMaxSize(),
                )
                Box(
                    modifier = Modifier
                        .matchParentSize()
                        .border(0.85.dp, CinemaTheme.GlassBorderBrush, detailPosterShape),
                )
            }
            Spacer(Modifier.width(14.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    det.vodName.ifBlank { titleHint },
                    color = CinemaTheme.TextPrimary,
                    fontWeight = FontWeight.ExtraBold,
                    fontSize = 20.sp,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                Spacer(Modifier.height(6.dp))
                val detailScore = det.vodScore?.takeIf { it.isNotBlank() && it != "0" && it != "0.0" }
                val metaTags = listOfNotNull(
                    det.vodYear?.takeIf { it.isNotBlank() },
                    det.vodArea?.takeIf { it.isNotBlank() },
                    det.siteName.takeIf { it.isNotBlank() },
                )
                if (detailScore != null || metaTags.isNotEmpty()) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        if (detailScore != null) {
                            Row(
                                modifier = Modifier
                                    .clip(RoundedCornerShape(6.dp))
                                    .background(CinemaTheme.WarmBadgeBg)
                                    .border(0.6.dp, CinemaTheme.WarmBadgeBorder, RoundedCornerShape(6.dp))
                                    .padding(horizontal = 6.dp, vertical = 2.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Icon(Icons.Rounded.Star, null, tint = CinemaTheme.WarmBadgeText, modifier = Modifier.size(11.dp))
                                Spacer(Modifier.width(2.dp))
                                Text(detailScore, color = CinemaTheme.WarmBadgeText, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                            }
                        }
                        if (metaTags.isNotEmpty()) {
                            Text(
                                metaTags.joinToString(" · "),
                                color = CinemaTheme.IceCrystal,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.Medium,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                }
                det.vodRemarks?.takeIf { it.isNotBlank() }?.let {
                    Spacer(Modifier.height(4.dp))
                    Text(it, color = CinemaTheme.TextSecondary, fontSize = 11.5.sp, maxLines = 1)
                }
                Spacer(Modifier.height(12.dp))
                val activeSelectedEpIdx = savedSelection.episodeIdx
                    ?.takeIf { savedSelection.lineIdx == safeLineIdx && it in firstLineEps.indices }
                Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (firstLineEps.isNotEmpty()) {
                        val playIdx = activeSelectedEpIdx ?: 0
                        val playLabel = if (activeSelectedEpIdx != null) {
                            "继续播放 · ${firstLineEps[playIdx].name}"
                        } else {
                            "立即播放"
                        }
                        WhitePrimaryPill(playLabel, icon = Icons.Rounded.PlayArrow) {
                            onPlay(playIdx)
                        }
                    }
                    CinemaFollowButton(
                        isFollowed = isFollowed,
                        onClick = onToggleFollow,
                    )
                }
            }
        }
    }
}

@Composable
private fun MobileDetailLinesAndEpisodes(
    vm: MobileViewModel,
    det: VodDetail,
    detailKey: String,
    safeLineIdx: Int,
    firstLineEps: List<VodEpisode>,
    savedSelection: MobileViewModel.DetailSelection,
    lineProbes: Map<Int, StreamProbeResult>,
    lineProbing: Boolean,
    onSelectLine: (Int) -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(modifier = modifier.navigationBarsPadding().padding(horizontal = 16.dp)) {
        det.vodContent?.takeIf { it.isNotBlank() }?.let { desc ->
            Text(
                desc.replace(Regex("<[^>]+>"), "").trim(),
                color = CinemaTheme.TextSecondary,
                fontSize = 12.5.sp,
                lineHeight = 18.sp,
                maxLines = 3,
                overflow = TextOverflow.Ellipsis,
            )
            Spacer(Modifier.height(12.dp))
        }
        if (det.playLines.isEmpty()) {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Text("该资源暂无可播选集，请切换其他片源", color = CinemaTheme.TextMuted, fontSize = 13.5.sp)
            }
        } else {
            Row(
                modifier = Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text("播放线路", color = CinemaTheme.TextSecondary, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold)
                if (lineProbing) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        CircularProgressIndicator(color = CinemaTheme.AccentCyan, strokeWidth = 1.6.dp, modifier = Modifier.size(11.dp))
                        Spacer(Modifier.width(5.dp))
                        Text("测速中...", color = CinemaTheme.AccentCyan, fontSize = 11.sp)
                    }
                }
            }
            Spacer(Modifier.height(8.dp))
            LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                itemsIndexed(det.playLines) { idx, line ->
                    val probe = lineProbes[idx]
                    val isDead = AuvMediaPlayer.shouldShowLineUnavailable(probe)
                    val pillText = AuvMediaPlayer.formatLinePillLabel(
                        lineName = line.name,
                        probe = probe,
                        isProbing = lineProbing,
                    )
                    Box(modifier = Modifier.alpha(if (isDead) 0.55f else 1f)) {
                        CinemaFilterPill(pillText, idx == safeLineIdx) {
                            onSelectLine(idx)
                        }
                    }
                }
            }
            Spacer(Modifier.height(12.dp))
            val detailLineScope = "$detailKey::$safeLineIdx"
            val expandedDetailEps = remember(detailLineScope) { mutableStateMapOf<Int, Boolean>() }
            LazyColumn(
                state = vm.getDetailEpisodeListState(detailLineScope),
                verticalArrangement = Arrangement.spacedBy(8.dp),
                contentPadding = PaddingValues(bottom = 20.dp),
                modifier = Modifier.fillMaxWidth().weight(1f),
            ) {
                itemsIndexed(
                    items = firstLineEps,
                    key = { epIdx, ep -> "${detailLineScope}_${epIdx}_${ep.url.hashCode()}" },
                ) { epIdx, ep ->
                    val isSelectedEp =
                        savedSelection.episodeIdx != null &&
                            savedSelection.lineIdx == safeLineIdx &&
                            epIdx == savedSelection.episodeIdx
                    MobileEpisodeRow(
                        name = ep.name,
                        subLabel = ep.subLabel,
                        selected = isSelectedEp,
                        expanded = expandedDetailEps[epIdx] == true,
                        onToggleExpand = {
                            expandedDetailEps[epIdx] = !(expandedDetailEps[epIdx] == true)
                        },
                        onClick = { vm.openPlayer(det, safeLineIdx, epIdx) },
                    )
                }
            }
        }
    }
}

@Composable
internal fun MobileEpisodeRow(
    name: String,
    subLabel: String?,
    selected: Boolean,
    expanded: Boolean,
    onToggleExpand: () -> Unit,
    onClick: () -> Unit,
    shape: RoundedCornerShape = RoundedCornerShape(11.dp),
) {
    var nameOverflow by remember(name) { mutableStateOf(false) }
    var subOverflow by remember(subLabel) { mutableStateOf(false) }
    val showToggle = nameOverflow || subOverflow || expanded
    val arrowRotation by animateFloatAsState(
        targetValue = if (expanded) 180f else 0f,
        animationSpec = tween(durationMillis = 180),
        label = "episodeExpandArrow",
    )

    val containerModifier = if (selected) {
        Modifier.cyanSelectedGlass(shape)
    } else {
        Modifier.frostedGlass(shape)
    }

    Row(
        modifier = containerModifier
            .fillMaxWidth()
            .heightIn(min = 46.dp)
            .animateContentSize(animationSpec = spring(stiffness = Spring.StiffnessMediumLow))
            .clickable(onClick = onClick)
            .padding(
                start = 14.dp,
                end = if (showToggle) 6.dp else 14.dp,
                top = 7.dp,
                bottom = 7.dp,
            ),
        verticalAlignment = if (expanded) Alignment.Top else Alignment.CenterVertically,
    ) {
        Column(
            modifier = Modifier
                .weight(1f)
                .padding(vertical = 4.dp),
        ) {
            Text(
                text = name,
                color = if (selected) CinemaTheme.AccentCyan else CinemaTheme.TextPrimary,
                fontSize = 13.sp,
                lineHeight = 19.sp,
                fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
                maxLines = if (expanded) Int.MAX_VALUE else 1,
                overflow = TextOverflow.Ellipsis,
                onTextLayout = { result ->
                    if (!expanded) {
                        nameOverflow = result.hasVisualOverflow
                    }
                },
            )
            subLabel?.takeIf { it.isNotBlank() }?.let { sub ->
                Spacer(Modifier.height(2.dp))
                Text(
                    text = sub,
                    color = if (selected) CinemaTheme.IceCrystal else CinemaTheme.SilverMist,
                    fontSize = 10.5.sp,
                    lineHeight = 15.sp,
                    maxLines = if (expanded) Int.MAX_VALUE else 1,
                    overflow = TextOverflow.Ellipsis,
                    onTextLayout = { result ->
                        if (!expanded) {
                            subOverflow = result.hasVisualOverflow
                        }
                    },
                )
            }
        }

        if (showToggle) {
            Spacer(Modifier.width(6.dp))
            Box(
                modifier = Modifier
                    .size(32.dp)
                    .clip(RoundedCornerShape(8.dp))
                    .background(
                        if (expanded) CinemaTheme.AccentCyanSoft else Color.White.copy(alpha = 0.06f),
                    )
                    .clickable(onClick = onToggleExpand),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    imageVector = Icons.Rounded.ArrowDropDown,
                    contentDescription = if (expanded) "收起完整名称" else "展开完整名称",
                    tint = if (expanded || selected) CinemaTheme.AccentCyan else CinemaTheme.TextSecondary,
                    modifier = Modifier
                        .size(22.dp)
                        .rotate(arrowRotation),
                )
            }
        }
    }
}

@Composable
private fun MobileHistoryScreen(
    vm: MobileViewModel,
    onBack: () -> Unit,
) {
    val history by vm.history.collectAsState()
    var confirmClear by remember { mutableStateOf(false) }

    Column(modifier = Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().padding(horizontal = 16.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(vertical = 12.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                CircularBackButton(onBack)
                Spacer(Modifier.width(12.dp))
                Text("观看历史", color = CinemaTheme.TextPrimary, fontWeight = FontWeight.Bold, fontSize = 18.sp)
            }
            if (history.isNotEmpty()) {
                TextButton(onClick = { confirmClear = true }) {
                    Icon(Icons.Rounded.DeleteOutline, null, tint = CinemaTheme.Danger, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.width(3.dp))
                    Text("清空", color = CinemaTheme.Danger, fontSize = 12.5.sp)
                }
            }
        }

        Spacer(Modifier.height(6.dp))

        if (history.isEmpty()) {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Text("观看过的影视将自动记录在这里", color = CinemaTheme.TextMuted, fontSize = 13.5.sp)
            }
        } else {
            val uniqueHistory = remember(history) { history.distinctBy { it.id } }
            LazyColumn(
                state = vm.historyListState,
                verticalArrangement = Arrangement.spacedBy(10.dp),
                contentPadding = PaddingValues(bottom = 104.dp),
            ) {
                items(uniqueHistory, key = { item -> "hist_${item.id}" }) { item ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .frostedGlass(RoundedCornerShape(14.dp))
                            .clickable { vm.openHistoryItem(item) }
                            .padding(start = 10.dp, top = 10.dp, bottom = 10.dp, end = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Box(
                            modifier = Modifier
                                .width(58.dp)
                                .height(82.dp)
                                .clip(RoundedCornerShape(10.dp))
                                .background(PosterCanvasBg),
                        ) {
                            CinemaPosterImage(
                                posterUrl = vm.repo.buildPosterProxyUrl(item.vodPic),
                                contentDescription = item.vodName,
                                fallbackKind = PosterFallbackResolver.resolveForHistory(item, vm.findSiteByKey(item.siteKey)),
                                contentScale = ContentScale.Crop,
                                modifier = Modifier.fillMaxSize(),
                            )
                            Box(
                                modifier = Modifier
                                    .align(Alignment.BottomEnd)
                                    .padding(4.dp)
                                    .size(20.dp)
                                    .clip(CircleShape)
                                    .background(Color(0xB30B101D)),
                                contentAlignment = Alignment.Center,
                            ) {
                                Icon(
                                    Icons.Rounded.PlayArrow,
                                    contentDescription = null,
                                    tint = CinemaTheme.AccentCyan,
                                    modifier = Modifier.size(13.dp),
                                )
                            }
                        }
                        Spacer(Modifier.width(12.dp))
                        Column(modifier = Modifier.weight(1f)) {
                            Text(item.vodName, color = CinemaTheme.TextPrimary, fontWeight = FontWeight.SemiBold, fontSize = 14.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Spacer(Modifier.height(4.dp))
                            Text(
                                listOfNotNull(item.siteName.takeIf { it.isNotBlank() }, item.lineName.takeIf { it.isNotBlank() }, item.episodeName.takeIf { it.isNotBlank() }).joinToString(" · "),
                                color = CinemaTheme.IceCrystal,
                                fontSize = 12.sp,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            if (item.positionMs > 0L) {
                                Text("上次看到 ${item.positionMs / 60000} 分 ${(item.positionMs / 1000) % 60} 秒", color = CinemaTheme.TextMuted, fontSize = 11.5.sp)
                            }
                        }
                        Spacer(Modifier.width(8.dp))
                        Box(
                            modifier = Modifier
                                .size(36.dp)
                                .clip(CircleShape)
                                .background(CinemaTheme.GlassElevated)
                                .border(0.75.dp, CinemaTheme.GlassBorder, CircleShape)
                                .clickable { vm.removeWatchHistoryItem(item) },
                            contentAlignment = Alignment.Center,
                        ) {
                            Icon(
                                Icons.Rounded.DeleteOutline,
                                contentDescription = "删除 ${item.vodName}",
                                tint = CinemaTheme.TextSecondary,
                                modifier = Modifier.size(18.dp),
                            )
                        }
                    }
                }
            }
        }
    }

    if (confirmClear) {
        AlertDialog(
            onDismissRequest = { confirmClear = false },
            containerColor = CinemaTheme.SurfacePanel,
            shape = RoundedCornerShape(20.dp),
            title = { Text("清空全部观看历史？", color = CinemaTheme.TextPrimary, fontWeight = FontWeight.Bold) },
            text = { Text("清空后将移除观看历史记录。", color = CinemaTheme.TextSecondary, fontSize = 13.5.sp) },
            confirmButton = {
                TextButton(onClick = { confirmClear = false; vm.clearWatchHistory() }) {
                    Text("确认清空", color = CinemaTheme.Danger, fontWeight = FontWeight.Bold)
                }
            },
            dismissButton = { TextButton(onClick = { confirmClear = false }) { Text("取消", color = CinemaTheme.TextSecondary) } },
        )
    }
}

@Composable
private fun MobileSettingsScreen(
    vm: MobileViewModel,
    onOpenShowCodeModal: () -> Unit,
    onOpenInputCodeModal: () -> Unit,
    onOpenDrivePicker: () -> Unit,
    onRequestDriveLogin: (SyncDriveProvider) -> Unit,
    onLoginDriveForSync: (SyncDriveProvider) -> Unit,
) {
    val context = LocalContext.current
    val creds by vm.credentials.collectAsState()
    val cacheCount by vm.cacheCount.collectAsState()
    val homeLoading by vm.homeLoading.collectAsState()
    val liveLoading by vm.liveLoading.collectAsState()
    val sub by vm.subscription.collectAsState()
    val liveSources by vm.liveSources.collectAsState()
    val history by vm.history.collectAsState()
    val follows by vm.follows.collectAsState()
    val syncStatus by vm.syncStatus.collectAsState()
    val loggedInDrives by vm.loggedInSyncDrives.collectAsState()
    val removingDeviceId by vm.removingDeviceId.collectAsState()
    val sourceResetEpoch by vm.sourceInputResetEpoch.collectAsState()
    val healthySites by vm.healthySites.collectAsState()
    val allSitesHealth by vm.allSitesHealth.collectAsState()
    val siteProbing by vm.siteProbing.collectAsState()
    val checkingUpdate by vm.checkingUpdate.collectAsState()
    val offlineEntries by vm.offlineCacheEntries.collectAsState()
    val offlineVaultUsedBytes by vm.offlineVaultUsedBytes.collectAsState()

    var vodInput by remember(sub?.sourceUrl, vm.repo.store.vodSubUrl, sourceResetEpoch) {
        mutableStateOf(vm.repo.store.vodSubUrl)
    }
    var liveInput by remember(liveSources.size, vm.repo.store.liveSubUrl, sourceResetEpoch) {
        mutableStateOf(vm.repo.store.liveSubUrl)
    }
    var autoUpdate by remember { mutableStateOf(vm.repo.store.autoCheckUpdates) }
    var confirmClearCache by remember { mutableStateOf(false) }
    var confirmUnlinkDevice by remember { mutableStateOf<SyncedDeviceInfo?>(null) }
    var showSyncTipsModal by remember { mutableStateOf(false) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .statusBarsPadding()
            .navigationBarsPadding()
            .verticalScroll(vm.settingsScrollState)
            .padding(horizontal = 16.dp, vertical = 14.dp),
        verticalArrangement = Arrangement.spacedBy(20.dp),
    ) {
        Text("设置", color = CinemaTheme.TextPrimary, fontWeight = FontWeight.Bold, fontSize = 24.sp)

        // 1. 片源与追更
        SettingsGroupSection(title = "片源与追更") {
            Column(modifier = Modifier.padding(16.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    SettingsIconBadge(Icons.Rounded.RssFeed, accentCyan = sub != null)
                    Spacer(Modifier.width(12.dp))
                    Column {
                        Text("点播订阅源", color = CinemaTheme.TextPrimary, fontWeight = FontWeight.SemiBold, fontSize = 14.5.sp)
                        Text(
                            if (sub != null) "${healthySites.size} 个可用站点" else "未配置（首页展示豆瓣热播）",
                            color = if (sub != null) CinemaTheme.Success else CinemaTheme.TextMuted,
                            fontSize = 11.5.sp,
                        )
                    }
                }
                Spacer(Modifier.height(12.dp))
                SleekUrlInput(vodInput, { vodInput = it }, "输入点播源地址") { vm.applyVodSubscription(vodInput) }
                Spacer(Modifier.height(10.dp))
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.End),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (sub != null) {
                        FrostedGlassPill(if (siteProbing) "刷新中..." else "刷新站点") {
                            if (!siteProbing) vm.triggerSiteHealthPatrol(forceRefresh = true, manual = true)
                        }
                        if (allSitesHealth.size > healthySites.size) {
                            FrostedGlassPill("恢复隐藏") { vm.resetSiteCircuitBreakers() }
                        }
                    }
                    WhitePrimaryPill(if (homeLoading) "加载中..." else "保存并加载", enabled = !homeLoading) {
                        vm.applyVodSubscription(vodInput)
                    }
                }
            }

            HorizontalDivider(thickness = 0.5.dp, color = CinemaTheme.Hairline, modifier = Modifier.padding(horizontal = 16.dp))

            Column(modifier = Modifier.padding(16.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    SettingsIconBadge(Icons.Rounded.LiveTv, accentCyan = liveSources.isNotEmpty())
                    Spacer(Modifier.width(12.dp))
                    Column {
                        Text("电视直播源", color = CinemaTheme.TextPrimary, fontWeight = FontWeight.SemiBold, fontSize = 14.5.sp)
                        Text(
                            if (liveSources.isNotEmpty()) "${liveSources.size} 条直播路线" else "未单独配置",
                            color = if (liveSources.isNotEmpty()) CinemaTheme.Success else CinemaTheme.TextMuted,
                            fontSize = 11.5.sp,
                        )
                    }
                }
                Spacer(Modifier.height(12.dp))
                SleekUrlInput(liveInput, { liveInput = it }, "输入直播源地址") { vm.applyLiveSubscription(liveInput) }
                Spacer(Modifier.height(10.dp))
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    WhitePrimaryPill(if (liveLoading) "加载中..." else "保存并加载", enabled = !liveLoading) {
                        vm.applyLiveSubscription(liveInput)
                    }
                }
            }

            HorizontalDivider(thickness = 0.5.dp, color = CinemaTheme.Hairline, modifier = Modifier.padding(horizontal = 16.dp))

            SettingsClickableRow(
                icon = Icons.Rounded.NotificationsActive,
                title = "检查追更更新",
                trailing = "${follows.size} 部在追",
            ) {
                vm.checkFollowedSeriesSilently()
                vm.showToast("正在检查追更更新")
            }
        }

        // 2. 网盘与多端同步（合并连接网盘 + 我的设备，彻底消除重复网盘列表）
        SettingsGroupSection(title = "网盘与多端同步") {
            val driveEntries = listOf(
                Triple(SyncDriveProvider.QUARK, creds.quarkCookie.isNotBlank(), creds.quarkNickname),
                Triple(SyncDriveProvider.UC, creds.ucCookie.isNotBlank(), creds.ucNickname),
                Triple(SyncDriveProvider.BAIDU, creds.baiduCookie.isNotBlank(), creds.baiduNickname),
                Triple(SyncDriveProvider.ALI, creds.aliRefreshToken.isNotBlank(), creds.aliNickname),
                Triple(SyncDriveProvider.PAN123, creds.pan123Token.isNotBlank(), creds.pan123Nickname),
            )
            driveEntries.forEachIndexed { idx, (provider, connected, nickname) ->
                if (idx > 0) {
                    HorizontalDivider(
                        thickness = 0.5.dp,
                        color = CinemaTheme.Hairline,
                        modifier = Modifier.padding(horizontal = 16.dp),
                    )
                }
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    MobileNetdiskBrandBadge(provider = provider, size = 36.dp)
                    Spacer(Modifier.width(12.dp))
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = provider.displayName,
                            color = CinemaTheme.TextPrimary,
                            fontWeight = FontWeight.SemiBold,
                            fontSize = 14.5.sp,
                        )
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(5.dp),
                        ) {
                            Box(
                                modifier = Modifier
                                    .size(6.dp)
                                    .clip(CircleShape)
                                    .background(if (connected) CinemaTheme.Success else CinemaTheme.TextSubtle),
                            )
                            Text(
                                text = if (connected) {
                                    nickname?.takeIf { it.isNotBlank() } ?: "已连接"
                                } else {
                                    "未连接"
                                },
                                color = if (connected) CinemaTheme.Success else CinemaTheme.TextMuted,
                                fontSize = 11.5.sp,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                    Spacer(Modifier.width(8.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        if (connected) {
                            Box(
                                modifier = Modifier
                                    .frostedGlass(RoundedCornerShape(999.dp))
                                    .clickable { onRequestDriveLogin(provider) }
                                    .padding(horizontal = 11.dp, vertical = 6.dp),
                            ) {
                                Text("切换", color = CinemaTheme.AccentCyan, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                            }
                            Box(
                                modifier = Modifier
                                    .frostedGlass(RoundedCornerShape(999.dp))
                                    .clickable { vm.logoutCloudProvider(provider) }
                                    .padding(horizontal = 11.dp, vertical = 6.dp),
                            ) {
                                Text("退出", color = CinemaTheme.TextSecondary, fontSize = 12.sp, fontWeight = FontWeight.Medium)
                            }
                        } else {
                            Box(
                                modifier = Modifier
                                    .cyanSelectedGlass(RoundedCornerShape(999.dp))
                                    .clickable { onRequestDriveLogin(provider) }
                                    .padding(horizontal = 12.dp, vertical = 6.dp),
                            ) {
                                Text(
                                    text = if (provider.usesAccountPassword) "账号登录" else "扫码登录",
                                    color = CinemaTheme.AccentCyan,
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight.SemiBold,
                                )
                            }
                        }
                    }
                }
            }

            HorizontalDivider(
                thickness = 0.8.dp,
                color = CinemaTheme.GlassBorder,
                modifier = Modifier.padding(horizontal = 16.dp, vertical = 4.dp),
            )

            // Embedded「我的设备」multi-device sync right inside「网盘与多端同步」
            MobileMyDevicesEmbeddedSection(
                syncStatus = syncStatus,
                loggedInDrives = loggedInDrives,
                removingDeviceId = removingDeviceId,
                onOpenTips = { showSyncTipsModal = true },
                onOpenDrivePicker = onOpenDrivePicker,
                onSelectLoggedDrive = { prov -> vm.selectSyncDrive(prov.key) },
                onShowPairingCode = onOpenShowCodeModal,
                onOpenLinkDevice = onOpenInputCodeModal,
                onRequestUnlinkDevice = { dev -> confirmUnlinkDevice = dev },
            )
        }

        // 3. 存储与记录
        SettingsGroupSection(title = "存储与记录") {
            val activeOfflineCount = offlineEntries.count { it.isActive }
            val completedOfflineCount = offlineEntries.count { it.isCompleted }
            val offlineTrailing = when {
                activeOfflineCount > 0 -> "正在缓存 $activeOfflineCount 集"
                completedOfflineCount > 0 -> "已缓存 $completedOfflineCount 集 · ${com.auv.core.OfflineCacheFormatting.formatBytes(offlineVaultUsedBytes)}"
                else -> "断网观看"
            }
            SettingsClickableRow(
                icon = Icons.Rounded.DownloadForOffline,
                title = "离线缓存管理",
                trailing = offlineTrailing,
                accentCyan = completedOfflineCount > 0 || activeOfflineCount > 0,
            ) {
                vm.openOfflineCacheManager()
            }
            HorizontalDivider(thickness = 0.5.dp, color = CinemaTheme.Hairline, modifier = Modifier.padding(horizontal = 16.dp))
            SettingsClickableRow(
                icon = Icons.Rounded.History,
                title = "观看历史",
                trailing = "${history.size} 条记录",
            ) {
                vm.selectTab(MobileTab.HISTORY)
            }
            HorizontalDivider(thickness = 0.5.dp, color = CinemaTheme.Hairline, modifier = Modifier.padding(horizontal = 16.dp))
            SettingsClickableRow(
                icon = Icons.Rounded.DeleteSweep,
                title = "清空页面缓存",
                trailing = "已缓存 $cacheCount 项",
                danger = true,
            ) {
                confirmClearCache = true
            }
        }

        // 4. 关于与支持（软件更新 + 访问官网[系统浏览器] + 隐私协议[WebView] + 关于我们[WebView]）
        SettingsGroupSection(title = "关于与支持") {
            SettingsClickableRow(
                icon = Icons.Rounded.SystemUpdate,
                title = "检查应用更新",
                trailing = if (checkingUpdate) "检查中…" else "v${BuildConfig.VERSION_NAME}",
                accentCyan = true,
            ) {
                if (!checkingUpdate) vm.checkAppUpdate(silent = false)
            }
            HorizontalDivider(thickness = 0.5.dp, color = CinemaTheme.Hairline, modifier = Modifier.padding(horizontal = 16.dp))
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.weight(1f)) {
                    SettingsIconBadge(Icons.Rounded.Autorenew)
                    Spacer(Modifier.width(12.dp))
                    Text("自动检查更新", color = CinemaTheme.TextPrimary, fontSize = 14.5.sp, fontWeight = FontWeight.Medium)
                }
                Switch(
                    checked = autoUpdate,
                    onCheckedChange = { autoUpdate = it; vm.setAutoCheckUpdates(it) },
                    colors = SwitchDefaults.colors(
                        checkedThumbColor = CinemaTheme.BgCanvas,
                        checkedTrackColor = CinemaTheme.AccentCyan,
                        uncheckedThumbColor = CinemaTheme.TextMuted,
                        uncheckedTrackColor = CinemaTheme.GlassElevated,
                        uncheckedBorderColor = CinemaTheme.GlassBorder,
                    ),
                )
            }
            HorizontalDivider(thickness = 0.5.dp, color = CinemaTheme.Hairline, modifier = Modifier.padding(horizontal = 16.dp))
            SettingsClickableRow(
                icon = Icons.Rounded.Public,
                title = "访问官网",
                trailing = "docs.auvtv.ccwu.cc",
                trailingIcon = Icons.AutoMirrored.Rounded.OpenInNew,
                accentCyan = true,
            ) {
                val opened = AuvOfficialLinks.openInSystemBrowser(context, AuvOfficialLinks.OFFICIAL_WEBSITE_URL)
                if (!opened) {
                    vm.showToast("未找到系统浏览器，请手动访问 ${AuvOfficialLinks.OFFICIAL_WEBSITE_URL}")
                }
            }
            HorizontalDivider(thickness = 0.5.dp, color = CinemaTheme.Hairline, modifier = Modifier.padding(horizontal = 16.dp))
            SettingsClickableRow(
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
            HorizontalDivider(thickness = 0.5.dp, color = CinemaTheme.Hairline, modifier = Modifier.padding(horizontal = 16.dp))
            SettingsClickableRow(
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
        Spacer(Modifier.height(104.dp))
    }

    confirmUnlinkDevice?.let { target ->
        MobileFrostedConfirmDialog(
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

    if (showSyncTipsModal) {
        AlertDialog(
            onDismissRequest = { showSyncTipsModal = false },
            containerColor = CinemaTheme.SurfacePanel,
            shape = RoundedCornerShape(22.dp),
            title = {
                Text("多端设备关联说明", color = CinemaTheme.TextPrimary, fontWeight = FontWeight.Bold, fontSize = 17.sp)
            },
            text = {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Text(
                        text = "「我的设备」通过将关联信息、订阅源、追更列表与观看历史保存在你自己的个人网盘中来实现多端同步。",
                        color = CinemaTheme.TextSecondary,
                        fontSize = 13.5.sp,
                        lineHeight = 20.sp,
                    )
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .frostedGlass(RoundedCornerShape(14.dp))
                            .padding(12.dp),
                        verticalArrangement = Arrangement.spacedBy(8.dp),
                    ) {
                        Text("1. 先在上方登录一个常用网盘（支持夸克、UC、百度、阿里、123 云盘）。", color = CinemaTheme.TextPrimary, fontSize = 12.5.sp, lineHeight = 18.sp)
                        Text("2. 在另一台设备登录同一个网盘，输入本机 6 位匹配码，即可完成多台设备关联并自动同步观看历史。", color = CinemaTheme.TextPrimary, fontSize = 12.5.sp, lineHeight = 18.sp)
                    }
                }
            },
            confirmButton = {
                WhitePrimaryPill("知道了") { showSyncTipsModal = false }
            },
        )
    }

    if (confirmClearCache) {
        AlertDialog(
            onDismissRequest = { confirmClearCache = false },
            containerColor = CinemaTheme.SurfacePanel,
            shape = RoundedCornerShape(22.dp),
            title = { Text("确认清空页面缓存？", color = CinemaTheme.TextPrimary, fontWeight = FontWeight.Bold) },
            text = { Text("将清除已缓存的首页片单、详情和直播列表，下次打开会重新拉取。不会影响「离线缓存管理」中已下载的离线视频。", color = CinemaTheme.TextSecondary, fontSize = 13.5.sp) },
            confirmButton = {
                TextButton(onClick = { confirmClearCache = false; vm.clearPageCache() }) {
                    Text("确认清空", color = CinemaTheme.Danger, fontWeight = FontWeight.Bold)
                }
            },
            dismissButton = { TextButton(onClick = { confirmClearCache = false }) { Text("取消", color = CinemaTheme.TextSecondary) } },
        )
    }
}

private fun devicePlatformIcon(platform: String): ImageVector = when (platform.lowercase()) {
    "tv" -> Icons.Rounded.Tv
    "desktop" -> Icons.Rounded.Computer
    "web" -> Icons.Rounded.Language
    else -> Icons.Rounded.PhoneAndroid
}

private fun devicePlatformLabel(platform: String): String = when (platform.lowercase()) {
    "tv" -> "电视端"
    "desktop" -> "桌面端"
    "web" -> "网页端"
    else -> "手机端"
}

@Composable
private fun MobileMyDevicesEmbeddedSection(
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
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 16.dp, vertical = 14.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Text(
                    text = "我的设备",
                    color = CinemaTheme.TextPrimary,
                    fontSize = 14.5.sp,
                    fontWeight = FontWeight.SemiBold,
                )
                Box(
                    modifier = Modifier
                        .size(22.dp)
                        .frostedGlass(CircleShape)
                        .clickable(onClick = onOpenTips),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        imageVector = Icons.AutoMirrored.Rounded.HelpOutline,
                        contentDescription = "同步说明",
                        tint = CinemaTheme.AccentCyan,
                        modifier = Modifier.size(14.dp),
                    )
                }
            }
            syncStatus.providerEnum?.let { activeDrive ->
                Row(
                    modifier = Modifier
                        .cyanSelectedGlass(RoundedCornerShape(999.dp), borderWidth = 0.9.dp)
                        .clickable(onClick = onOpenDrivePicker)
                        .padding(horizontal = 10.dp, vertical = 4.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    MobileNetdiskBrandBadge(provider = activeDrive, size = 18.dp)
                    Spacer(Modifier.width(6.dp))
                    Text(
                        text = "${activeDrive.displayName} · 切换",
                        color = CinemaTheme.AccentCyan,
                        fontSize = 11.5.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }
        }

        when {
            loggedInDrives.isEmpty() -> {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .frostedGlass(RoundedCornerShape(14.dp))
                        .padding(horizontal = 14.dp, vertical = 12.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    SettingsIconBadge(Icons.Rounded.Devices, accentCyan = true)
                    Spacer(Modifier.width(12.dp))
                    Column(modifier = Modifier.weight(1f)) {
                        Text(
                            text = "登录上方任意网盘即可开启多端同步",
                            color = CinemaTheme.TextPrimary,
                            fontWeight = FontWeight.Medium,
                            fontSize = 13.5.sp,
                        )
                        Spacer(Modifier.height(2.dp))
                        Text(
                            text = "同步记录保存在您自己的个人网盘，支持 6 位匹配码关联手机、电视与电脑",
                            color = CinemaTheme.TextMuted,
                            fontSize = 11.5.sp,
                            lineHeight = 16.sp,
                        )
                    }
                }
            }

            !syncStatus.hasSelectedDrive -> {
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Text(
                        text = "选择一个已登录的网盘用于多端设备同步",
                        color = CinemaTheme.TextSecondary,
                        fontSize = 12.5.sp,
                    )
                    loggedInDrives.forEach { entry ->
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .frostedGlass(RoundedCornerShape(13.dp))
                                .clickable { onSelectLoggedDrive(entry.provider) }
                                .padding(horizontal = 12.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.SpaceBetween,
                        ) {
                            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.weight(1f)) {
                                MobileNetdiskBrandBadge(provider = entry.provider, size = 30.dp)
                                Spacer(Modifier.width(10.dp))
                                Column {
                                    Text(entry.provider.displayName, color = CinemaTheme.TextPrimary, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                                    entry.nickname?.takeIf { it.isNotBlank() }?.let { nick ->
                                        Text(nick, color = CinemaTheme.TextMuted, fontSize = 11.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    }
                                }
                            }
                            Box(
                                modifier = Modifier
                                    .shadow(8.dp, RoundedCornerShape(999.dp), ambientColor = CinemaTheme.PrimaryCtaGlow, spotColor = CinemaTheme.PrimaryCtaGlow)
                                    .clip(RoundedCornerShape(999.dp))
                                    .background(CinemaTheme.PrimaryCtaBrush)
                                    .padding(horizontal = 12.dp, vertical = 5.dp),
                            ) {
                                Text("选用", color = CinemaTheme.PureWhite, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                            }
                        }
                    }
                }
            }

            else -> {
                Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .frostedGlass(RoundedCornerShape(15.dp), elevated = true),
                    ) {
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(horizontal = 14.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            SettingsIconBadge(devicePlatformIcon(syncStatus.platform), accentCyan = true)
                            Spacer(Modifier.width(12.dp))
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = syncStatus.deviceName.ifBlank { "本机" },
                                    color = CinemaTheme.TextPrimary,
                                    fontWeight = FontWeight.SemiBold,
                                    fontSize = 14.5.sp,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Spacer(Modifier.height(2.dp))
                                Text(
                                    text = if (syncStatus.lastSyncedAtMs > 0L) {
                                        "本机 · ${formatSyncTimeText(syncStatus.lastSyncedAtMs)}"
                                    } else {
                                        "本机"
                                    },
                                    color = CinemaTheme.TextMuted,
                                    fontSize = 11.5.sp,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                            Spacer(Modifier.width(10.dp))
                            Box(
                                modifier = Modifier
                                    .shadow(
                                        elevation = 10.dp,
                                        shape = RoundedCornerShape(999.dp),
                                        ambientColor = CinemaTheme.PrimaryCtaGlow,
                                        spotColor = CinemaTheme.PrimaryCtaGlow,
                                    )
                                    .clip(RoundedCornerShape(999.dp))
                                    .background(CinemaTheme.PrimaryCtaBrush)
                                    .clickable(onClick = onShowPairingCode)
                                    .padding(horizontal = 13.dp, vertical = 7.dp),
                            ) {
                                Text(
                                    text = "查看匹配码",
                                    color = CinemaTheme.PureWhite,
                                    fontSize = 12.sp,
                                    fontWeight = FontWeight.Bold,
                                    maxLines = 1,
                                )
                            }
                        }

                        syncStatus.otherDevices.forEach { dev ->
                            HorizontalDivider(
                                thickness = 0.5.dp,
                                color = CinemaTheme.Hairline,
                                modifier = Modifier.padding(horizontal = 14.dp),
                            )
                            val isRemoving = removingDeviceId == dev.deviceId
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 14.dp, vertical = 12.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                SettingsIconBadge(devicePlatformIcon(dev.platform))
                                Spacer(Modifier.width(12.dp))
                                Column(modifier = Modifier.weight(1f)) {
                                    Text(
                                        text = dev.name.ifBlank { "已关联设备" },
                                        color = CinemaTheme.TextPrimary,
                                        fontWeight = FontWeight.Medium,
                                        fontSize = 14.sp,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                    )
                                    Text(
                                        text = devicePlatformLabel(dev.platform),
                                        color = CinemaTheme.TextMuted,
                                        fontSize = 11.5.sp,
                                    )
                                }
                                Spacer(Modifier.width(10.dp))
                                Box(
                                    modifier = Modifier
                                        .frostedGlass(RoundedCornerShape(999.dp))
                                        .clickable(enabled = !isRemoving) { onRequestUnlinkDevice(dev) }
                                        .padding(horizontal = 11.dp, vertical = 6.dp),
                                ) {
                                    Text(
                                        text = if (isRemoving) "处理中..." else "取消关联",
                                        color = CinemaTheme.TextSecondary,
                                        fontSize = 12.sp,
                                        fontWeight = FontWeight.Medium,
                                    )
                                }
                            }
                        }
                    }

                    val linkCardShape = RoundedCornerShape(14.dp)
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(linkCardShape)
                            .background(CinemaTheme.GlassElevatedBrush)
                            .border(1.dp, CinemaTheme.AccentCyanBorder, linkCardShape)
                            .clickable(onClick = onOpenLinkDevice)
                            .padding(horizontal = 14.dp, vertical = 12.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            SettingsIconBadge(Icons.Rounded.Devices, accentCyan = true)
                            Spacer(Modifier.width(12.dp))
                            Text(
                                text = "关联设备",
                                color = CinemaTheme.TextPrimary,
                                fontWeight = FontWeight.SemiBold,
                                fontSize = 14.5.sp,
                            )
                        }
                        Icon(
                            imageVector = Icons.AutoMirrored.Rounded.KeyboardArrowRight,
                            contentDescription = null,
                            tint = CinemaTheme.AccentCyan,
                            modifier = Modifier.size(20.dp),
                        )
                    }
                }
            }
        }
    }
}

@SuppressLint("SetJavaScriptEnabled")
@Composable
private fun MobileWebViewScreen(
    title: String,
    embedUrl: String,
    externalUrl: String,
    onBack: () -> Unit,
    onShowToast: (String) -> Unit,
) {
    val context = LocalContext.current
    var webViewRef by remember { mutableStateOf<WebView?>(null) }
    var progress by remember { mutableIntStateOf(0) }
    var loadError by remember { mutableStateOf<String?>(null) }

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
            .background(CinemaTheme.BgCanvas)
            .statusBarsPadding()
            .navigationBarsPadding(),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 14.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            CircularBackButton(onClick = onBack)
            Spacer(Modifier.width(12.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = title,
                    color = CinemaTheme.TextPrimary,
                    fontSize = 17.sp,
                    fontWeight = FontWeight.Bold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Text(
                    text = externalUrl.removePrefix("https://").removePrefix("http://"),
                    color = CinemaTheme.TextMuted,
                    fontSize = 11.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Spacer(Modifier.width(8.dp))
            Row(
                modifier = Modifier
                    .frostedGlass(RoundedCornerShape(999.dp))
                    .clickable {
                        if (!AuvOfficialLinks.openInSystemBrowser(context, externalUrl)) {
                            onShowToast("未找到系统浏览器")
                        }
                    }
                    .padding(horizontal = 11.dp, vertical = 7.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Icon(
                    imageVector = Icons.AutoMirrored.Rounded.OpenInNew,
                    contentDescription = "浏览器打开",
                    tint = CinemaTheme.AccentCyan,
                    modifier = Modifier.size(14.dp),
                )
                Text(
                    text = "浏览器",
                    color = CinemaTheme.TextPrimary,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Medium,
                )
            }
        }

        if (progress in 1..99) {
            LinearProgressIndicator(
                progress = { progress / 100f },
                modifier = Modifier.fillMaxWidth().height(2.dp),
                color = CinemaTheme.AccentCyan,
                trackColor = CinemaTheme.GlassFill,
            )
        } else {
            HorizontalDivider(thickness = 0.5.dp, color = CinemaTheme.Hairline)
        }

        Box(modifier = Modifier.weight(1f).fillMaxWidth()) {
            AndroidView(
                modifier = Modifier.fillMaxSize(),
                factory = { ctx ->
                    WebView(ctx).apply {
                        setBackgroundColor(AndroidColor.parseColor("#0B0F19"))
                        settings.javaScriptEnabled = true
                        settings.domStorageEnabled = true
                        settings.loadWithOverviewMode = true
                        settings.useWideViewPort = true
                        settings.builtInZoomControls = false
                        settings.displayZoomControls = false
                        webChromeClient = object : WebChromeClient() {
                            override fun onProgressChanged(view: WebView?, newProgress: Int) {
                                progress = newProgress
                            }
                        }
                        webViewClient = object : WebViewClient() {
                            override fun onPageStarted(view: WebView?, url: String?, favicon: Bitmap?) {
                                loadError = null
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
                                    loadError = error?.description?.toString()?.takeIf { it.isNotBlank() }
                                        ?: "页面加载失败，请检查网络连接"
                                }
                            }
                        }
                        webViewRef = this
                        loadUrl(embedUrl)
                    }
                },
            )

            loadError?.let { errText ->
                Column(
                    modifier = Modifier
                        .fillMaxSize()
                        .background(CinemaTheme.BgCanvas)
                        .padding(28.dp),
                    verticalArrangement = Arrangement.Center,
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Icon(
                        imageVector = Icons.Rounded.ErrorOutline,
                        contentDescription = null,
                        tint = CinemaTheme.TextMuted,
                        modifier = Modifier.size(42.dp),
                    )
                    Spacer(Modifier.height(12.dp))
                    Text(
                        text = "文档加载失败",
                        color = CinemaTheme.TextPrimary,
                        fontSize = 16.sp,
                        fontWeight = FontWeight.Bold,
                    )
                    Spacer(Modifier.height(6.dp))
                    Text(
                        text = errText,
                        color = CinemaTheme.TextMuted,
                        fontSize = 13.sp,
                    )
                    Spacer(Modifier.height(18.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        FrostedGlassPill("浏览器打开") {
                            if (!AuvOfficialLinks.openInSystemBrowser(context, externalUrl)) {
                                onShowToast("未找到系统浏览器")
                            }
                        }
                        WhitePrimaryPill("重新加载") {
                            loadError = null
                            webViewRef?.loadUrl(embedUrl)
                        }
                    }
                }
            }
        }
    }
}

private fun formatSyncTimeText(tsMs: Long): String {
    if (tsMs <= 0L) return "刚刚同步"
    val diffSec = (System.currentTimeMillis() - tsMs) / 1000L
    return when {
        diffSec < 60L -> "刚刚同步"
        diffSec < 3600L -> "${diffSec / 60L} 分钟前同步"
        else -> SimpleDateFormat("MM-dd HH:mm 同步", Locale.getDefault()).format(Date(tsMs))
    }
}

@Composable
private fun SettingsGroupSection(title: String, content: @Composable () -> Unit) {
    Column(modifier = Modifier.fillMaxWidth()) {
        Text(title, color = CinemaTheme.IceCrystal, fontSize = 12.sp, fontWeight = FontWeight.SemiBold, letterSpacing = 0.6.sp, modifier = Modifier.padding(start = 6.dp, bottom = 8.dp))
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .frostedGlass(RoundedCornerShape(18.dp)),
        ) { content() }
    }
}

@Composable
private fun SettingsIconBadge(icon: ImageVector, danger: Boolean = false, accentCyan: Boolean = false) {
    val shape = RoundedCornerShape(10.dp)
    Box(
        modifier = Modifier
            .size(34.dp)
            .clip(shape)
            .background(
                when {
                    danger -> CinemaTheme.DangerSoft
                    accentCyan -> CinemaTheme.AccentCyanSoft
                    else -> CinemaTheme.GlassFill
                },
            )
            .border(
                width = if (accentCyan) 0.85.dp else 0.6.dp,
                brush = if (accentCyan) SolidColor(CinemaTheme.AccentCyanBorder) else CinemaTheme.GlassBorderBrush,
                shape = shape,
            ),
        contentAlignment = Alignment.Center,
    ) {
        Icon(
            icon,
            null,
            tint = when {
                danger -> CinemaTheme.Danger
                accentCyan -> CinemaTheme.AccentCyan
                else -> CinemaTheme.IceCrystal
            },
            modifier = Modifier.size(18.dp),
        )
    }
}

@Composable
private fun SettingsClickableRow(
    icon: ImageVector,
    title: String,
    trailing: String,
    danger: Boolean = false,
    accentCyan: Boolean = false,
    trailingIcon: ImageVector = Icons.AutoMirrored.Rounded.KeyboardArrowRight,
    onClick: () -> Unit,
) {
    Row(
        modifier = Modifier.fillMaxWidth().clickable(onClick = onClick).padding(horizontal = 16.dp, vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        SettingsIconBadge(icon, danger = danger, accentCyan = accentCyan)
        Spacer(Modifier.width(12.dp))
        Text(
            title,
            color = if (danger) CinemaTheme.Danger else CinemaTheme.TextPrimary,
            fontSize = 14.5.sp,
            fontWeight = FontWeight.Medium,
            modifier = Modifier.weight(1f),
        )
        Text(
            trailing,
            color = CinemaTheme.TextMuted,
            fontSize = 12.sp,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        Spacer(Modifier.width(4.dp))
        Icon(
            trailingIcon,
            null,
            tint = if (trailingIcon == Icons.AutoMirrored.Rounded.OpenInNew) CinemaTheme.AccentCyan else CinemaTheme.TextSubtle,
            modifier = Modifier.size(if (trailingIcon == Icons.AutoMirrored.Rounded.OpenInNew) 15.dp else 18.dp),
        )
    }
}

@Composable
private fun SleekUrlInput(value: String, onValueChange: (String) -> Unit, placeholder: String, onSubmit: () -> Unit) {
    var focused by remember { mutableStateOf(false) }
    val shape = RoundedCornerShape(12.dp)
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .height(44.dp)
            .then(
                if (focused) {
                    Modifier
                        .clip(shape)
                        .background(CinemaTheme.GlassElevatedBrush)
                        .border(1.1.dp, CinemaTheme.AccentCyanBorder, shape)
                } else {
                    Modifier.frostedGlass(shape)
                },
            )
            .padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(modifier = Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
            if (value.isEmpty()) Text(placeholder, color = CinemaTheme.TextSubtle, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            BasicTextField(
                value = value,
                onValueChange = onValueChange,
                singleLine = true,
                cursorBrush = SolidColor(CinemaTheme.AccentCyan),
                textStyle = TextStyle(color = CinemaTheme.TextPrimary, fontSize = 13.sp),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, autoCorrectEnabled = false, imeAction = ImeAction.Done),
                keyboardActions = KeyboardActions(onDone = { onSubmit() }),
                modifier = Modifier
                    .fillMaxWidth()
                    .onFocusChanged { focused = it.isFocused },
            )
        }
        if (value.isNotEmpty()) {
            Spacer(Modifier.width(6.dp))
            Icon(Icons.Rounded.Close, "清除", tint = CinemaTheme.TextMuted, modifier = Modifier.size(17.dp).clickable { onValueChange("") })
        }
    }
}

// =========================================================================
// REUSABLE CINEMA CONTROLS
// =========================================================================

@Composable
fun CinemaFilterPill(label: String, selected: Boolean, onClick: () -> Unit) {
    val mod = if (selected) {
        Modifier.cyanSelectedGlass(RoundedCornerShape(999.dp), borderWidth = 1.dp)
    } else {
        Modifier.frostedGlass(RoundedCornerShape(999.dp))
    }
    Box(
        modifier = mod
            .clickable(onClick = onClick)
            .padding(horizontal = 15.dp, vertical = 7.dp),
    ) {
        Text(
            text = label,
            color = if (selected) CinemaTheme.AccentCyan else CinemaTheme.TextSecondary,
            fontSize = 12.5.sp,
            fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
            maxLines = 1,
        )
    }
}

@Composable
fun WhitePrimaryPill(label: String, icon: ImageVector? = null, enabled: Boolean = true, onClick: () -> Unit) {
    val shape = RoundedCornerShape(999.dp)
    Row(
        modifier = Modifier
            .then(
                if (enabled) {
                    Modifier
                        .shadow(
                            elevation = 12.dp,
                            shape = shape,
                            ambientColor = CinemaTheme.PrimaryCtaGlow,
                            spotColor = CinemaTheme.PrimaryCtaGlow,
                        )
                        .clip(shape)
                        .background(CinemaTheme.PrimaryCtaBrush)
                } else {
                    Modifier
                        .clip(shape)
                        .background(CinemaTheme.GlassElevated)
                        .border(0.8.dp, CinemaTheme.GlassBorder, shape)
                },
            )
            .clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = 17.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (icon != null) {
            Icon(icon, null, tint = if (enabled) CinemaTheme.PureWhite else CinemaTheme.TextMuted, modifier = Modifier.size(17.dp))
            Spacer(Modifier.width(5.dp))
        }
        Text(label, color = if (enabled) CinemaTheme.PureWhite else CinemaTheme.TextMuted, fontSize = 13.sp, fontWeight = FontWeight.Bold, maxLines = 1)
    }
}

@Composable
fun FrostedGlassPill(label: String, onClick: () -> Unit) {
    Box(
        modifier = Modifier
            .frostedGlass(RoundedCornerShape(999.dp), elevated = true)
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 10.dp),
    ) {
        Text(label, color = CinemaTheme.TextPrimary, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
    }
}

@Composable
fun CinemaFollowButton(
    isFollowed: Boolean,
    onClick: () -> Unit,
    compact: Boolean = false,
    modifier: Modifier = Modifier,
) {
    val shape = RoundedCornerShape(999.dp)
    val iconScale by animateFloatAsState(
        targetValue = if (isFollowed) 1.08f else 1f,
        animationSpec = spring(dampingRatio = Spring.DampingRatioMediumBouncy, stiffness = Spring.StiffnessMedium),
        label = "followIconScale",
    )
    val borderColor by animateColorAsState(
        targetValue = if (isFollowed) Color(0xA6FF925E) else CinemaTheme.GlassHighlight,
        animationSpec = tween(durationMillis = 200),
        label = "followBorderColor",
    )
    val labelColor by animateColorAsState(
        targetValue = if (isFollowed) Color(0xFFFFDEC9) else CinemaTheme.TextPrimary,
        animationSpec = tween(durationMillis = 200),
        label = "followLabelColor",
    )
    val iconTint by animateColorAsState(
        targetValue = if (isFollowed) Color(0xFFFF9C66) else CinemaTheme.IceCrystal,
        animationSpec = tween(durationMillis = 200),
        label = "followIconTint",
    )

    val surfaceMod = if (isFollowed) {
        modifier
            .shadow(
                elevation = if (compact) 8.dp else 12.dp,
                shape = shape,
                ambientColor = Color(0x4DFF6B2B),
                spotColor = Color(0x4DFF6B2B),
            )
            .clip(shape)
            .background(Color(0xCC161018))
            .background(
                Brush.horizontalGradient(
                    listOf(Color(0x45FF6B2B), Color(0x28FF9F43)),
                ),
            )
            .border(1.dp, borderColor, shape)
    } else {
        modifier
            .clip(shape)
            .background(CinemaTheme.GlassSurfaceBrush)
            .border(0.9.dp, borderColor, shape)
    }

    Row(
        modifier = surfaceMod
            .clickable(onClick = onClick)
            .padding(
                horizontal = if (compact) 12.dp else 16.dp,
                vertical = if (compact) 7.dp else 10.dp,
            ),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.Center,
    ) {
        if (isFollowed) {
            Box(
                modifier = Modifier
                    .size(if (compact) 5.5.dp else 6.dp)
                    .clip(CircleShape)
                    .background(Color(0xFFFF8243)),
            )
            Spacer(Modifier.width(if (compact) 5.dp else 6.dp))
        }
        Icon(
            imageVector = if (isFollowed) Icons.Rounded.NotificationsActive else Icons.Rounded.NotificationsNone,
            contentDescription = if (isFollowed) "已追更" else "追更",
            tint = iconTint,
            modifier = Modifier
                .size(if (compact) 15.dp else 16.dp)
                .graphicsLayer {
                    scaleX = iconScale
                    scaleY = iconScale
                },
        )
        Spacer(Modifier.width(if (compact) 4.dp else 5.dp))
        Text(
            text = if (isFollowed) "已追更" else "追更",
            color = labelColor,
            fontSize = if (compact) 12.sp else 13.sp,
            fontWeight = if (isFollowed) FontWeight.Bold else FontWeight.SemiBold,
            maxLines = 1,
            softWrap = false,
        )
    }
}

@Composable
fun FrostedIconPill(
    label: String,
    icon: ImageVector,
    highlighted: Boolean = false,
    onClick: () -> Unit,
) {
    val shape = RoundedCornerShape(999.dp)
    val mod = if (highlighted) {
        Modifier
            .clip(shape)
            .background(Color(0x990B0F19))
            .background(CinemaTheme.WarmBadgeBg)
            .border(1.dp, CinemaTheme.WarmBadgeBorder, shape)
    } else {
        Modifier.frostedGlass(shape, elevated = false)
    }
    Row(
        modifier = mod
            .clickable(onClick = onClick)
            .padding(horizontal = 15.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, null, tint = if (highlighted) CinemaTheme.WarmBadgeText else CinemaTheme.IceCrystal, modifier = Modifier.size(16.dp))
        Spacer(Modifier.width(5.dp))
        Text(
            text = label,
            color = if (highlighted) CinemaTheme.WarmBadgeText else CinemaTheme.TextPrimary,
            fontSize = 13.sp,
            fontWeight = FontWeight.SemiBold,
            maxLines = 1,
        )
    }
}

@Composable
private fun CircularBackButton(onClick: () -> Unit) {
    Box(
        modifier = Modifier
            .size(36.dp)
            .frostedGlass(CircleShape, elevated = true)
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Icon(Icons.AutoMirrored.Rounded.ArrowBack, "返回", tint = CinemaTheme.TextPrimary, modifier = Modifier.size(18.dp))
    }
}
