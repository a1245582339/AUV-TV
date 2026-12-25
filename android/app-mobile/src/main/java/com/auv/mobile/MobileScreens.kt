package com.auv.mobile

import android.app.Activity
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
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
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.lazy.grid.itemsIndexed as gridItemsIndexed
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowRight
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Cloud
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.Folder
import androidx.compose.material.icons.rounded.Fullscreen
import androidx.compose.material.icons.rounded.History
import androidx.compose.material.icons.rounded.Home
import androidx.compose.material.icons.rounded.KeyboardArrowDown
import androidx.compose.material.icons.rounded.Link
import androidx.compose.material.icons.rounded.LiveTv
import androidx.compose.material.icons.rounded.Movie
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.QrCode2
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material.icons.rounded.Star
import androidx.compose.material.icons.rounded.SystemUpdate
import androidx.compose.material.icons.rounded.Tune
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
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
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.graphics.drawable.toBitmap
import androidx.media3.common.util.UnstableApi
import androidx.media3.ui.PlayerView
import coil.compose.AsyncImage
import coil.request.ImageRequest
import com.auv.core.AmbientPalette
import com.auv.core.ApkUpdater
import com.auv.core.AuvMediaPlayer
import com.auv.core.QrCodeBitmap
import com.auv.core.TvBoxSite
import com.auv.core.VodDetail
import com.auv.core.VodItem
import com.auv.core.WatchHistoryItem
import kotlinx.coroutines.launch

private val DOCK_TABS = listOf(
    MobileTab.HOME,
    MobileTab.LIVE,
    MobileTab.SEARCH,
    MobileTab.CLOUD,
    MobileTab.SETTINGS,
)

private data class MobileHubTile(
    val id: String,
    val label: String,
    val c1: Color,
    val c2: Color,
    val onClick: () -> Unit,
)

@Composable
fun MobileRootScreen(vm: MobileViewModel) {
    val activeTab by vm.activeTab.collectAsState()
    val overlay by vm.overlayRoute.collectAsState()
    val toastMsg by vm.toastMessage.collectAsState()
    val qrSession by vm.qrSession.collectAsState()
    val qrStatus by vm.qrStatusText.collectAsState()
    val availableUpdate by vm.availableUpdate.collectAsState()
    val multiRepos by vm.multiRepos.collectAsState()

    val snackbarHostState = remember { SnackbarHostState() }
    val cfg = LocalConfiguration.current
    val isTablet = cfg.screenWidthDp >= 600
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var downloadProgress by remember { mutableStateOf<Float?>(null) }

    LaunchedEffect(toastMsg) {
        if (!toastMsg.isNullOrBlank()) {
            snackbarHostState.showSnackbar(toastMsg!!)
            vm.clearToast()
        }
    }

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(CinemaTheme.BgCanvas),
    ) {
        when (val route = overlay) {
            is MobileOverlayRoute.Player -> {
                MobilePlayerScreen(
                    vm = vm,
                    detail = route.detail,
                    initialLineIndex = route.lineIndex,
                    initialEpisodeIndex = route.episodeIndex,
                    startPositionMs = route.startPositionMs,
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
                            MobileTab.LIVE -> MobileLiveScreen(vm)
                            MobileTab.SEARCH -> MobileSearchScreen(vm)
                            MobileTab.HISTORY -> MobileHistoryScreen(vm, onBack = { vm.selectTab(MobileTab.HOME) })
                            MobileTab.CLOUD -> MobileCloudScreen(vm)
                            MobileTab.SETTINGS -> MobileSettingsScreen(vm)
                        }
                    }
                }

                if (isTablet) {
                    Row(modifier = Modifier.fillMaxSize()) {
                        TabletSideDock(activeTab = activeTab, onSelect = { vm.selectTab(it) })
                        contentBody(Modifier.weight(1f).fillMaxHeight())
                    }
                } else {
                    Column(modifier = Modifier.fillMaxSize()) {
                        contentBody(Modifier.weight(1f).fillMaxWidth())
                        if (activeTab != MobileTab.HISTORY) {
                            PhoneBottomDock(activeTab = activeTab, onSelect = { vm.selectTab(it) })
                        }
                    }
                }
            }
        }

        SnackbarHost(
            hostState = snackbarHostState,
            modifier = Modifier
                .align(Alignment.BottomCenter)
                .navigationBarsPadding()
                .padding(bottom = if (overlay == MobileOverlayRoute.None && !isTablet) 74.dp else 18.dp, start = 16.dp, end = 16.dp),
        ) { data ->
            Snackbar(
                snackbarData = data,
                containerColor = CinemaTheme.SurfaceElevated,
                contentColor = CinemaTheme.TextPrimary,
                shape = RoundedCornerShape(14.dp),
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
                                    .clip(RoundedCornerShape(14.dp))
                                    .background(CinemaTheme.SurfaceCard)
                                    .border(0.75.dp, CinemaTheme.Hairline, RoundedCornerShape(14.dp))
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
            val qrBitmap = remember(session.qrContent) { QrCodeBitmap.generate(session.qrContent, 520) }
            AlertDialog(
                onDismissRequest = { vm.cancelCloudQr() },
                containerColor = CinemaTheme.SurfacePanel,
                shape = RoundedCornerShape(22.dp),
                title = { Text("扫码登录网盘", color = CinemaTheme.TextPrimary, fontWeight = FontWeight.Bold, fontSize = 17.sp) },
                text = {
                    Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.fillMaxWidth()) {
                        if (qrBitmap != null) {
                            Box(
                                modifier = Modifier
                                    .clip(RoundedCornerShape(16.dp))
                                    .background(Color.White)
                                    .padding(12.dp),
                            ) {
                                Image(bitmap = qrBitmap.asImageBitmap(), contentDescription = "网盘二维码", modifier = Modifier.size(210.dp))
                            }
                        } else {
                            CircularProgressIndicator(color = CinemaTheme.PureWhite)
                        }
                        Spacer(Modifier.height(14.dp))
                        Text(qrStatus.ifBlank { session.hint }, color = CinemaTheme.TextSecondary, fontSize = 13.sp)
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
            AlertDialog(
                onDismissRequest = { vm.dismissUpdate() },
                containerColor = CinemaTheme.SurfacePanel,
                shape = RoundedCornerShape(22.dp),
                title = { Text("发现新版本 v${upd.version}", color = CinemaTheme.TextPrimary, fontWeight = FontWeight.Bold) },
                text = {
                    Column {
                        Text(upd.notes.ifBlank { "包含最新播放与界面优化，建议更新。" }, color = CinemaTheme.TextSecondary, fontSize = 13.sp)
                        downloadProgress?.let { p ->
                            Spacer(Modifier.height(14.dp))
                            LinearProgressIndicator(
                                progress = { p },
                                color = CinemaTheme.PureWhite,
                                trackColor = CinemaTheme.SurfaceElevated,
                                modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(999.dp)),
                            )
                            Spacer(Modifier.height(4.dp))
                            Text("正在下载 ${(p * 100).toInt()}%", color = CinemaTheme.TextPrimary, fontSize = 12.sp)
                        }
                    }
                },
                confirmButton = {
                    WhitePrimaryPill(
                        label = if (downloadProgress != null) "下载中" else "立即更新",
                        enabled = downloadProgress == null,
                        onClick = {
                            scope.launch {
                                downloadProgress = 0.01f
                                val ok = ApkUpdater.downloadAndInstallApk(
                                    context = context,
                                    downloadUrl = upd.downloadUrl,
                                    fileProviderAuthority = "${BuildConfig.APPLICATION_ID}.fileprovider",
                                    onProgress = { downloadProgress = it },
                                )
                                downloadProgress = null
                                if (ok) vm.dismissUpdate() else vm.showToast("更新包下载失败")
                            }
                        },
                    )
                },
                dismissButton = {
                    TextButton(onClick = { vm.dismissUpdate() }) {
                        Text("稍后再说", color = CinemaTheme.TextMuted)
                    }
                },
            )
        }
    }
}

private fun tabIcon(tab: MobileTab): ImageVector = when (tab) {
    MobileTab.HOME -> Icons.Rounded.Home
    MobileTab.LIVE -> Icons.Rounded.LiveTv
    MobileTab.SEARCH -> Icons.Rounded.Search
    MobileTab.HISTORY -> Icons.Rounded.History
    MobileTab.CLOUD -> Icons.Rounded.Cloud
    MobileTab.SETTINGS -> Icons.Rounded.Settings
}

@Composable
private fun PhoneBottomDock(activeTab: MobileTab, onSelect: (MobileTab) -> Unit) {
    Column(modifier = Modifier.fillMaxWidth().background(CinemaTheme.DockBg)) {
        HorizontalDivider(thickness = 0.5.dp, color = CinemaTheme.Hairline)
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .height(60.dp)
                .padding(horizontal = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceEvenly,
        ) {
            DOCK_TABS.forEach { tab ->
                val selected = activeTab == tab
                val interaction = remember { MutableInteractionSource() }
                Column(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxHeight()
                        .clickable(interactionSource = interaction, indication = null) { onSelect(tab) },
                    horizontalAlignment = Alignment.CenterHorizontally,
                    verticalArrangement = Arrangement.Center,
                ) {
                    Box(
                        modifier = Modifier
                            .size(width = 44.dp, height = 28.dp)
                            .clip(RoundedCornerShape(9.dp))
                            .background(if (selected) CinemaTheme.PureWhite else Color.Transparent),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(
                            imageVector = tabIcon(tab),
                            contentDescription = tab.label,
                            tint = if (selected) CinemaTheme.OnWhite else CinemaTheme.TextMuted,
                            modifier = Modifier.size(20.dp),
                        )
                    }
                    Spacer(Modifier.height(3.dp))
                    Text(
                        text = tab.label,
                        color = if (selected) CinemaTheme.TextPrimary else CinemaTheme.TextMuted,
                        fontSize = 10.sp,
                        fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Normal,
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
                .width(76.dp)
                .fillMaxHeight()
                .background(CinemaTheme.DockBg)
                .statusBarsPadding()
                .navigationBarsPadding()
                .padding(vertical = 18.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            Box(
                modifier = Modifier
                    .size(34.dp)
                    .clip(RoundedCornerShape(9.dp))
                    .background(CinemaTheme.PureWhite),
                contentAlignment = Alignment.Center,
            ) {
                Icon(Icons.Rounded.PlayArrow, null, tint = CinemaTheme.OnWhite, modifier = Modifier.size(22.dp))
            }
            Spacer(Modifier.height(10.dp))
            (DOCK_TABS + MobileTab.HISTORY).forEach { tab ->
                val selected = activeTab == tab
                Column(
                    modifier = Modifier
                        .width(54.dp)
                        .clip(RoundedCornerShape(14.dp))
                        .background(if (selected) CinemaTheme.PureWhite else Color.Transparent)
                        .clickable { onSelect(tab) }
                        .padding(vertical = 10.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Icon(
                        imageVector = tabIcon(tab),
                        contentDescription = tab.label,
                        tint = if (selected) CinemaTheme.OnWhite else CinemaTheme.TextMuted,
                        modifier = Modifier.size(22.dp),
                    )
                    Spacer(Modifier.height(4.dp))
                    Text(
                        text = tab.label,
                        color = if (selected) CinemaTheme.OnWhite else CinemaTheme.TextMuted,
                        fontSize = 10.sp,
                        fontWeight = if (selected) FontWeight.Bold else FontWeight.Normal,
                    )
                }
            }
        }
        Box(modifier = Modifier.width(0.5.dp).fillMaxHeight().background(CinemaTheme.Hairline))
    }
}

// =========================================================================
// HOME SCREEN — Full-Bleed Dynamic Ambient Hero + Fire TV Hub Strip + Frameless Grid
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

    var showSiteSheet by remember { mutableStateOf(false) }

    val availableSites = remember(sub) {
        sub?.sites?.filter { it.capability != "config" && it.capability != "notice" }.orEmpty()
    }
    val activeSiteName = remember(availableSites, activeSiteKey) {
        if (activeSiteKey == "__douban__" || activeSiteKey.isBlank()) "豆瓣热播"
        else availableSites.firstOrNull { it.key == activeSiteKey }?.name ?: "片单"
    }

    val allItems = if (activeCat == null) payload.recommend else catItems
    val heroItem = if (activeCat == null) allItems.firstOrNull() else null
    val gridItems = if (heroItem != null && allItems.size > 3) allItems.drop(1) else allItems

    var targetAmbient by remember { mutableStateOf(Color(0xFF9F3B09)) }
    LaunchedEffect(heroItem?.vodId) {
        if (heroItem != null) {
            targetAmbient = Color(AmbientPalette.fallbackColorInt("${heroItem.vodId}:${heroItem.vodName}"))
        }
    }
    val ambientColor by animateColorAsState(targetAmbient, tween(550), label = "mobileAmbient")

    val cfg = LocalConfiguration.current
    val columns = if (cfg.screenWidthDp >= 720) 5 else if (cfg.screenWidthDp >= 540) 4 else 3
    val context = LocalContext.current

    // Signature Colorful Quick-Access Hub Strip (Fire TV 2026 inspiration!)
    val hubs = remember(availableSites, activeSiteKey) {
        buildList {
            add(MobileHubTile("douban", "豆瓣热播", Color(0xFF15803D), Color(0xFF065F46)) { vm.selectSite("__douban__") })
            add(MobileHubTile("live", "电视直播", Color(0xFFDC2626), Color(0xFF991B1B)) { vm.selectTab(MobileTab.LIVE) })
            add(MobileHubTile("agg", "全网聚合盘", Color(0xFF2563EB), Color(0xFF1E3A8A)) { vm.openAggregatePan("pansou", "全网聚合盘", "") })
            add(MobileHubTile("quark", "夸克网盘", Color(0xFF1D4ED8), Color(0xFF1E40AF)) { vm.selectTab(MobileTab.CLOUD) })
            add(MobileHubTile("uc", "UC 网盘", Color(0xFFEA580C), Color(0xFF9A3412)) { vm.selectTab(MobileTab.CLOUD) })
            add(MobileHubTile("ali", "阿里云盘", Color(0xFF7C3AED), Color(0xFF4C1D95)) { vm.selectTab(MobileTab.CLOUD) })
            availableSites.take(6).forEach { s ->
                add(
                    MobileHubTile(
                        id = "s_${s.key}",
                        label = s.name.take(6),
                        c1 = if (activeSiteKey == s.key) Color(0xFF334155) else Color(0xFF1E2230),
                        c2 = Color(0xFF11141E),
                    ) {
                        if (s.isAggregatePan) vm.openAggregatePan(s.key, s.name, "") else vm.selectSite(s.key)
                    },
                )
            }
            add(MobileHubTile("cfg", "+ 配置源", Color(0xFF2B3040), Color(0xFF181B24)) { vm.selectTab(MobileTab.SETTINGS) })
        }
    }

    if (loading && allItems.isEmpty()) {
        Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            CircularProgressIndicator(color = CinemaTheme.PureWhite, strokeWidth = 2.5.dp)
        }
    } else if (error != null && allItems.isEmpty()) {
        Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
            Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.padding(28.dp)) {
                Text(error!!, color = CinemaTheme.TextSecondary, fontSize = 14.sp)
                Spacer(Modifier.height(14.dp))
                WhitePrimaryPill("重新加载") { vm.loadHome(forceRefresh = true) }
            }
        }
    } else {
        LazyColumn(
            contentPadding = PaddingValues(bottom = 26.dp),
            verticalArrangement = Arrangement.spacedBy(16.dp),
            modifier = Modifier.fillMaxSize(),
        ) {
            // FULL-BLEED EDGE-TO-EDGE IMMERSIVE CINEMA HERO
            item(key = "cinema_hero") {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(if (heroItem != null) 418.dp else 112.dp),
                ) {
                    // Ambient color radiance + Hero backdrop
                    Box(
                        modifier = Modifier
                            .fillMaxSize()
                            .background(
                                Brush.verticalGradient(
                                    0f to ambientColor.copy(alpha = 0.85f),
                                    0.65f to ambientColor.copy(alpha = 0.35f),
                                    1f to CinemaTheme.BgCanvas,
                                ),
                            ),
                    )

                    if (heroItem != null) {
                        val heroUrl = vm.repo.buildPosterProxyUrl(heroItem.vodPic)
                        val score = extractPosterScore(heroItem.vodScore, heroItem.vodRemarks)

                        AsyncImage(
                            model = ImageRequest.Builder(context)
                                .data(heroUrl)
                                .allowHardware(false)
                                .listener(
                                    onSuccess = { _, result ->
                                        val bmp = result.drawable.toBitmap()
                                        targetAmbient = Color(AmbientPalette.extractAmbientColorInt(bmp, heroItem.vodId))
                                    },
                                )
                                .build(),
                            contentDescription = heroItem.vodName,
                            contentScale = ContentScale.Crop,
                            modifier = Modifier.fillMaxSize(),
                        )
                        // Atmospheric cinema scrim blending artwork seamlessly into ambient + obsidian canvas
                        Box(
                            modifier = Modifier
                                .fillMaxSize()
                                .background(
                                    Brush.verticalGradient(
                                        0f to Color(0x8806070B),
                                        0.32f to ambientColor.copy(alpha = 0.22f),
                                        0.68f to Color(0xCC07080C),
                                        1f to CinemaTheme.BgCanvas,
                                    ),
                                ),
                        )

                        // Hero Bottom Overlay: Editorial Typography + Crisp White/Glass CTAs
                        Column(
                            modifier = Modifier
                                .align(Alignment.BottomStart)
                                .fillMaxWidth()
                                .padding(horizontal = 18.dp, vertical = 16.dp),
                        ) {
                            Text(
                                text = buildString {
                                    append(if (sub == null) "今日榜首" else "$activeSiteName · 精选")
                                    if (score != null) append("  ·  ★ $score")
                                },
                                color = CinemaTheme.AccentWarm,
                                fontSize = 12.sp,
                                fontWeight = FontWeight.SemiBold,
                                letterSpacing = 0.6.sp,
                            )
                            Spacer(Modifier.height(5.dp))
                            Text(
                                text = heroItem.vodName,
                                color = CinemaTheme.TextPrimary,
                                fontSize = 27.sp,
                                fontWeight = FontWeight.ExtraBold,
                                lineHeight = 32.sp,
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                            heroItem.vodRemarks?.takeIf { it.isNotBlank() }?.let { rem ->
                                Spacer(Modifier.height(4.dp))
                                Text(rem, color = CinemaTheme.TextSecondary, fontSize = 12.5.sp, maxLines = 1)
                            }
                            Spacer(Modifier.height(14.dp))
                            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                                WhitePrimaryPill(
                                    label = if (sub != null) "立即观看" else "全网检索",
                                    icon = Icons.Rounded.PlayArrow,
                                    onClick = { vm.openVodItem(heroItem) },
                                )
                                FrostedGlassPill(
                                    label = if (sub == null) "配置订阅源" else "切换片源",
                                    onClick = { if (sub == null) vm.selectTab(MobileTab.SETTINGS) else showSiteSheet = true },
                                )
                            }
                        }
                    }

                    // Transparent Floating Top Navigation Bar directly over the Hero!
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
                                    .clip(RoundedCornerShape(999.dp))
                                    .background(Color(0x7A0A0C12))
                                    .border(0.75.dp, Color(0x36FFFFFF), RoundedCornerShape(999.dp))
                                    .clickable { showSiteSheet = true }
                                    .padding(horizontal = 11.dp, vertical = 6.dp),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Box(
                                    modifier = Modifier
                                        .size(6.dp)
                                        .clip(CircleShape)
                                        .background(if (sub != null) CinemaTheme.Success else CinemaTheme.AccentWarm),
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
                                    .clip(CircleShape)
                                    .background(Color(0x7A0A0C12))
                                    .border(0.75.dp, Color(0x36FFFFFF), CircleShape)
                                    .clickable { vm.selectTab(MobileTab.HISTORY) },
                                contentAlignment = Alignment.Center,
                            ) {
                                Icon(Icons.Rounded.History, "观看历史", tint = CinemaTheme.TextPrimary, modifier = Modifier.size(18.dp))
                            }
                        }
                    }
                }
            }

            // COLORFUL HUB & SOURCE STRIP
            item(key = "mobile_hub_strip") {
                LazyRow(
                    contentPadding = PaddingValues(horizontal = 16.dp),
                    horizontalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    items(hubs, key = { it.id }) { hub ->
                        Box(
                            modifier = Modifier
                                .height(42.dp)
                                .clip(RoundedCornerShape(12.dp))
                                .background(Brush.linearGradient(listOf(hub.c1, hub.c2)))
                                .border(0.5.dp, Color(0x28FFFFFF), RoundedCornerShape(12.dp))
                                .clickable(onClick = hub.onClick)
                                .padding(horizontal = 14.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(hub.label, color = Color.White, fontSize = 13.sp, fontWeight = FontWeight.Bold)
                        }
                    }
                }
            }

            // CONTINUE WATCHING SHELF
            if (activeCat == null && history.isNotEmpty()) {
                item(key = "continue_watching") {
                    ContinueWatchingShelf(
                        items = history.take(8),
                        posterMapper = { vm.repo.buildPosterProxyUrl(it) },
                        onResume = { vm.openHistoryItem(it) },
                        onSeeAll = { vm.selectTab(MobileTab.HISTORY) },
                    )
                }
            }

            // CATEGORY FILTER PILLS
            if (payload.categories.isNotEmpty()) {
                item(key = "cat_pills") {
                    LazyRow(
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

            // PERFECTLY ALIGNED 3-COLUMN FRAMELESS POSTER ROWS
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
                        .background(Color(0x33FFFFFF)),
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
                    Text("切换片源站点", color = CinemaTheme.TextPrimary, fontWeight = FontWeight.Bold, fontSize = 17.sp)
                    WhitePrimaryPill("配置订阅源") {
                        showSiteSheet = false
                        vm.selectTab(MobileTab.SETTINGS)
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
                    items(availableSites) { site ->
                        SiteSheetRow(site.name, site.api, activeSiteKey == site.key, siteBadgeText(site)) {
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

private fun siteBadgeText(site: TvBoxSite): String = when {
    site.isAggregatePan -> "聚合盘"
    site.capability == "netdisk" -> "网盘"
    site.siteType == 3 -> "DEX"
    else -> "直连"
}

@Composable
private fun SiteSheetRow(title: String, subtitle: String, selected: Boolean, badge: String, onClick: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .background(if (selected) CinemaTheme.PureWhite else CinemaTheme.SurfaceCard)
            .border(0.75.dp, if (selected) CinemaTheme.PureWhite else CinemaTheme.Hairline, RoundedCornerShape(14.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(modifier = Modifier.weight(1f)) {
            Text(title, color = if (selected) CinemaTheme.OnWhite else CinemaTheme.TextPrimary, fontWeight = FontWeight.SemiBold, fontSize = 14.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(subtitle, color = if (selected) Color(0x99090A0F) else CinemaTheme.TextMuted, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        Spacer(Modifier.width(10.dp))
        Box(
            modifier = Modifier
                .clip(RoundedCornerShape(6.dp))
                .background(if (selected) Color(0x20090A0F) else CinemaTheme.GlassFill)
                .padding(horizontal = 8.dp, vertical = 3.dp),
        ) {
            Text(badge, color = if (selected) CinemaTheme.OnWhite else CinemaTheme.TextSecondary, fontSize = 10.5.sp, fontWeight = FontWeight.Medium)
        }
    }
}

@Composable
private fun ContinueWatchingShelf(
    items: List<WatchHistoryItem>,
    posterMapper: (String) -> String,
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
            Text("全部", color = CinemaTheme.TextMuted, fontSize = 12.sp, modifier = Modifier.clickable(onClick = onSeeAll))
        }
        Spacer(Modifier.height(8.dp))
        LazyRow(contentPadding = PaddingValues(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            items(items, key = { it.id }) { h ->
                val progress = if (h.durationMs > 0L) (h.positionMs.toFloat() / h.durationMs.toFloat()).coerceIn(0.05f, 1f) else 0.2f
                Box(
                    modifier = Modifier
                        .width(176.dp)
                        .height(102.dp)
                        .clip(RoundedCornerShape(14.dp))
                        .background(CinemaTheme.SurfaceCard)
                        .border(0.75.dp, CinemaTheme.Hairline, RoundedCornerShape(14.dp))
                        .clickable { onResume(h) },
                ) {
                    AsyncImage(model = posterMapper(h.vodPic), contentDescription = h.vodName, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
                    Box(modifier = Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(Color(0x22000000), Color(0xE006070B)))))
                    Column(modifier = Modifier.align(Alignment.BottomStart).fillMaxWidth().padding(10.dp)) {
                        Text(h.vodName, color = CinemaTheme.TextPrimary, fontSize = 12.5.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(h.episodeName, color = CinemaTheme.AccentWarm, fontSize = 10.5.sp, maxLines = 1)
                        Spacer(Modifier.height(6.dp))
                        Box(modifier = Modifier.fillMaxWidth().height(2.5.dp).clip(RoundedCornerShape(999.dp)).background(Color(0x38FFFFFF))) {
                            Box(modifier = Modifier.fillMaxWidth(progress).fillMaxHeight().background(CinemaTheme.PureWhite))
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun CinemaPosterCard(
    item: VodItem,
    posterUrl: String,
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val score = remember(item) { extractPosterScore(item.vodScore, item.vodRemarks) }
    Column(
        modifier = modifier
            .fillMaxWidth()
            .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null, onClick = onClick),
    ) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .aspectRatio(2f / 3f)
                .clip(RoundedCornerShape(14.dp))
                .background(CinemaTheme.SurfaceCard)
                .border(0.5.dp, Color(0x1CFFFFFF), RoundedCornerShape(14.dp)),
        ) {
            AsyncImage(model = posterUrl, contentDescription = item.vodName, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
            if (score != null) {
                Row(
                    modifier = Modifier
                        .align(Alignment.TopEnd)
                        .padding(6.dp)
                        .clip(RoundedCornerShape(6.dp))
                        .background(Color(0xBD090A0F))
                        .padding(horizontal = 6.dp, vertical = 2.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(Icons.Rounded.Star, null, tint = CinemaTheme.AccentWarm, modifier = Modifier.size(10.5.dp))
                    Spacer(Modifier.width(2.dp))
                    Text(score, color = CinemaTheme.TextPrimary, fontSize = 10.sp, fontWeight = FontWeight.Bold)
                }
            }
            item.vodRemarks?.takeIf { it.isNotBlank() }?.let { rem ->
                Box(
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .fillMaxWidth()
                        .background(Brush.verticalGradient(listOf(Color.Transparent, Color(0xD8050609))))
                        .padding(horizontal = 7.dp, vertical = 5.dp),
                ) {
                    Text(rem, color = CinemaTheme.TextSecondary, fontSize = 10.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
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
    val groups by vm.liveGroups.collectAsState()
    val loading by vm.liveLoading.collectAsState()
    val error by vm.liveError.collectAsState()
    val activeChannel by vm.activeLiveChannel.collectAsState()
    val activeLineIdx by vm.activeLiveLineIdx.collectAsState()

    var selectedGroupIdx by remember { mutableIntStateOf(0) }
    var isFullscreen by remember { mutableStateOf(false) }

    val context = LocalContext.current
    val activity = context as? Activity
    val livePlayer = remember { AuvMediaPlayer(context, isTvLowMem = false) }
    val liveState by livePlayer.state.collectAsState()

    DisposableEffect(Unit) { onDispose { livePlayer.release() } }

    var triedLinesForCh by remember(activeChannel?.id) { mutableIntStateOf(0) }

    LaunchedEffect(activeChannel, activeLineIdx) {
        val ch = activeChannel ?: return@LaunchedEffect
        val line = ch.lines.getOrNull(activeLineIdx) ?: ch.lines.firstOrNull() ?: return@LaunchedEffect
        vm.repo.ensureProxyStarted()
        livePlayer.open(vm.repo.buildLiveProxyUrl(line.url, line.ua, line.referer), 0L)
    }

    LaunchedEffect(liveState.errorMessage, activeChannel?.id, activeLineIdx) {
        val ch = activeChannel ?: return@LaunchedEffect
        if (liveState.errorMessage != null && ch.lines.size > 1 && triedLinesForCh + 1 < ch.lines.size) {
            triedLinesForCh += 1
            vm.selectLiveChannel(ch, (activeLineIdx + 1) % ch.lines.size)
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
                            .clip(RoundedCornerShape(16.dp))
                            .background(CinemaTheme.GlassFill)
                            .border(0.75.dp, CinemaTheme.HairlineStrong, RoundedCornerShape(16.dp)),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(Icons.Rounded.LiveTv, null, tint = CinemaTheme.TextPrimary, modifier = Modifier.size(28.dp))
                    }
                    Spacer(Modifier.height(14.dp))
                    Text("尚未配置电视直播源", color = CinemaTheme.TextPrimary, fontWeight = FontWeight.Bold, fontSize = 17.sp)
                    Spacer(Modifier.height(6.dp))
                    Text("支持 M3U / TXT 直播表或独立 TVBox 直播地址", color = CinemaTheme.TextMuted, fontSize = 12.5.sp)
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
                factory = { ctx -> PlayerView(ctx).apply { useController = false; keepScreenOn = true; player = livePlayer.exoPlayer } },
                modifier = Modifier.fillMaxSize(),
            )
            if (liveState.isBuffering || loading) {
                CircularProgressIndicator(color = CinemaTheme.PureWhite, strokeWidth = 2.5.dp, modifier = Modifier.align(Alignment.Center).size(30.dp))
            }
            Row(
                modifier = Modifier
                    .align(Alignment.TopCenter)
                    .fillMaxWidth()
                    .background(Brush.verticalGradient(listOf(Color(0xC8050609), Color.Transparent)))
                    .padding(horizontal = 12.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(modifier = Modifier.clip(RoundedCornerShape(5.dp)).background(CinemaTheme.LiveRed).padding(horizontal = 6.dp, vertical = 2.dp)) {
                        Text("直播中", color = Color.White, fontSize = 10.sp, fontWeight = FontWeight.Bold)
                    }
                    Spacer(Modifier.width(8.dp))
                    Text(activeChannel?.name ?: "电视直播", color = CinemaTheme.TextPrimary, fontSize = 14.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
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
                Box(modifier = Modifier.align(Alignment.BottomCenter).fillMaxWidth().background(Color(0xCC06070B)).padding(12.dp)) {
                    Text(msg, color = CinemaTheme.Danger, fontSize = 12.sp)
                }
            }
        }

        if (!isFullscreen) {
            if (sources.size > 1) {
                LazyRow(contentPadding = PaddingValues(horizontal = 16.dp, vertical = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    itemsIndexed(sources) { idx, src ->
                        CinemaFilterPill(src.name, idx == activeSrcIdx) {
                            selectedGroupIdx = 0
                            vm.loadLiveSource(idx)
                        }
                    }
                }
            } else {
                Spacer(Modifier.height(10.dp))
            }

            if (groups.isNotEmpty()) {
                LazyRow(contentPadding = PaddingValues(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(bottom = 10.dp)) {
                    itemsIndexed(groups) { idx, g ->
                        CinemaFilterPill("${g.name} · ${g.channels.size}", idx == selectedGroupIdx) { selectedGroupIdx = idx }
                    }
                }
                val channels = groups.getOrNull(selectedGroupIdx)?.channels.orEmpty()
                LazyColumn(contentPadding = PaddingValues(horizontal = 16.dp, vertical = 4.dp), verticalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.weight(1f)) {
                    itemsIndexed(channels) { idx, ch ->
                        val active = activeChannel?.id == ch.id
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .clip(RoundedCornerShape(12.dp))
                                .background(if (active) CinemaTheme.PureWhite else CinemaTheme.SurfaceCard)
                                .border(0.75.dp, if (active) CinemaTheme.PureWhite else CinemaTheme.Hairline, RoundedCornerShape(12.dp))
                                .clickable { vm.selectLiveChannel(ch, 0) }
                                .padding(horizontal = 14.dp, vertical = 12.dp),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text("%03d".format(idx + 1), color = if (active) Color(0x99090A0F) else CinemaTheme.TextMuted, fontFamily = FontFamily.Monospace, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
                            Spacer(Modifier.width(12.dp))
                            Text(ch.name, color = if (active) CinemaTheme.OnWhite else CinemaTheme.TextPrimary, fontSize = 14.sp, fontWeight = if (active) FontWeight.Bold else FontWeight.Normal, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text("${ch.lines.size} 线路", color = if (active) Color(0x99090A0F) else CinemaTheme.TextMuted, fontSize = 11.sp)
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

@Composable
private fun MobileSearchScreen(vm: MobileViewModel) {
    val query by vm.searchQuery.collectAsState()
    val results by vm.searchResults.collectAsState()
    val loading by vm.searchLoading.collectAsState()
    var input by remember(query) { mutableStateOf(query) }
    val hotKeywords = remember { listOf("洛基", "庆余年", "漫威", "黑神话", "鬼灭之刃", "沙丘") }

    Column(modifier = Modifier.fillMaxSize().statusBarsPadding().padding(horizontal = 16.dp)) {
        Spacer(Modifier.height(14.dp))
        Text("探索与搜索", color = CinemaTheme.TextPrimary, fontWeight = FontWeight.Bold, fontSize = 22.sp)
        Spacer(Modifier.height(14.dp))

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .height(46.dp)
                .clip(RoundedCornerShape(999.dp))
                .background(CinemaTheme.SurfaceInput)
                .border(0.75.dp, CinemaTheme.HairlineStrong, RoundedCornerShape(999.dp))
                .padding(horizontal = 14.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(Icons.Rounded.Search, null, tint = CinemaTheme.TextSecondary, modifier = Modifier.size(20.dp))
            Spacer(Modifier.width(10.dp))
            Box(modifier = Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                if (input.isEmpty()) Text("搜索影片、剧集、演员或网盘分享", color = CinemaTheme.TextMuted, fontSize = 13.5.sp)
                BasicTextField(
                    value = input,
                    onValueChange = { input = it },
                    singleLine = true,
                    cursorBrush = SolidColor(CinemaTheme.PureWhite),
                    textStyle = TextStyle(color = CinemaTheme.TextPrimary, fontSize = 14.sp),
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                    keyboardActions = KeyboardActions(onSearch = { vm.searchVod(input) }),
                    modifier = Modifier.fillMaxWidth(),
                )
            }
            if (input.isNotEmpty()) {
                Icon(Icons.Rounded.Close, "清除", tint = CinemaTheme.TextMuted, modifier = Modifier.size(18.dp).clickable { input = "" })
                Spacer(Modifier.width(8.dp))
            }
            Box(
                modifier = Modifier
                    .clip(RoundedCornerShape(999.dp))
                    .background(CinemaTheme.PureWhite)
                    .clickable { vm.searchVod(input) }
                    .padding(horizontal = 14.dp, vertical = 6.dp),
            ) {
                Text("搜索", color = CinemaTheme.OnWhite, fontSize = 12.sp, fontWeight = FontWeight.Bold)
            }
        }

        Spacer(Modifier.height(14.dp))

        if (loading) {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    CircularProgressIndicator(color = CinemaTheme.PureWhite, strokeWidth = 2.5.dp)
                    Spacer(Modifier.height(10.dp))
                    Text("正在并发检索已配置片源与聚合盘...", color = CinemaTheme.TextMuted, fontSize = 12.5.sp)
                }
            }
        } else if (results.isEmpty()) {
            Column(modifier = Modifier.fillMaxWidth().padding(top = 8.dp)) {
                Text("热门搜索", color = CinemaTheme.TextMuted, fontSize = 12.5.sp, fontWeight = FontWeight.Medium)
                Spacer(Modifier.height(10.dp))
                LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    items(hotKeywords) { kw ->
                        CinemaFilterPill(kw, false) {
                            input = kw
                            vm.searchVod(kw)
                        }
                    }
                }
                Spacer(Modifier.height(48.dp))
                Text(
                    text = if (query.isBlank()) "支持点播站点、DEX 爬虫与聚合网盘多路搜索" else "未找到与「$query」匹配的片源",
                    color = CinemaTheme.TextSubtle,
                    fontSize = 13.sp,
                    modifier = Modifier.align(Alignment.CenterHorizontally),
                )
            }
        } else {
            LazyVerticalGrid(
                columns = GridCells.Fixed(3),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
                verticalArrangement = Arrangement.spacedBy(16.dp),
                contentPadding = PaddingValues(bottom = 24.dp),
                modifier = Modifier.fillMaxSize(),
            ) {
                items(results, key = { "${it.siteKey}:${it.vodId}:${it.vodName}" }) { item ->
                    CinemaPosterCard(item = item, posterUrl = vm.repo.buildPosterProxyUrl(item.vodPic), onClick = { vm.openVodItem(item) })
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
    var selectedDriveIdx by remember { mutableIntStateOf(-1) }
    var searchKw by remember { mutableStateOf(keyword) }

    Column(modifier = Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().padding(horizontal = 16.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(vertical = 10.dp)) {
            CircularBackButton { if (selectedDriveIdx >= 0) selectedDriveIdx = -1 else onBack() }
            Spacer(Modifier.width(12.dp))
            Column {
                Text(siteName.ifBlank { "聚合网盘" }, color = CinemaTheme.TextPrimary, fontWeight = FontWeight.Bold, fontSize = 16.sp)
                Text(if (selectedDriveIdx < 0) "第 1 层 · 网盘分类" else "第 2 层 · ${groups.getOrNull(selectedDriveIdx)?.brandName.orEmpty()}", color = CinemaTheme.AccentWarm, fontSize = 11.5.sp)
            }
        }

        if (selectedDriveIdx < 0) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(44.dp)
                    .clip(RoundedCornerShape(999.dp))
                    .background(CinemaTheme.SurfaceInput)
                    .border(0.75.dp, CinemaTheme.Hairline, RoundedCornerShape(999.dp))
                    .padding(horizontal = 14.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                BasicTextField(
                    value = searchKw,
                    onValueChange = { searchKw = it },
                    singleLine = true,
                    cursorBrush = SolidColor(CinemaTheme.PureWhite),
                    textStyle = TextStyle(color = CinemaTheme.TextPrimary, fontSize = 13.5.sp),
                    modifier = Modifier.weight(1f),
                    decorationBox = { inner ->
                        if (searchKw.isEmpty()) Text("输入影片名检索全网网盘分享", color = CinemaTheme.TextMuted, fontSize = 13.sp)
                        inner()
                    },
                )
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(999.dp))
                        .background(CinemaTheme.PureWhite)
                        .clickable { vm.openAggregatePan(siteKey, siteName, searchKw) }
                        .padding(horizontal = 14.dp, vertical = 5.dp),
                ) {
                    Text("检索", color = CinemaTheme.OnWhite, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                }
            }
            Spacer(Modifier.height(14.dp))
        }

        if (loading) {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = CinemaTheme.PureWhite) }
        } else if (selectedDriveIdx < 0) {
            LazyColumn(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                itemsIndexed(groups) { idx, grp ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(16.dp))
                            .background(CinemaTheme.SurfaceCard)
                            .border(0.75.dp, CinemaTheme.Hairline, RoundedCornerShape(16.dp))
                            .clickable { selectedDriveIdx = idx }
                            .padding(16.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Box(modifier = Modifier.size(40.dp).clip(RoundedCornerShape(12.dp)).background(CinemaTheme.GlassFill), contentAlignment = Alignment.Center) {
                                Icon(Icons.Rounded.Cloud, null, tint = CinemaTheme.TextPrimary, modifier = Modifier.size(22.dp))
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
            LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                items(drive?.items.orEmpty()) { res ->
                    Column(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(14.dp))
                            .background(CinemaTheme.SurfaceCard)
                            .border(0.75.dp, CinemaTheme.Hairline, RoundedCornerShape(14.dp))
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
    val loading by vm.detailLoading.collectAsState()
    val detail by vm.currentDetail.collectAsState()
    val error by vm.detailError.collectAsState()
    var selectedLineIdx by remember { mutableIntStateOf(0) }

    Box(modifier = Modifier.fillMaxSize()) {
        if (loading) {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = CinemaTheme.PureWhite) }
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
            val ambient = Color(AmbientPalette.fallbackColorInt("${det.vodId}:${det.vodName}"))
            val firstLineEps = det.playLines.getOrNull(selectedLineIdx)?.episodes.orEmpty()

            Column(modifier = Modifier.fillMaxSize()) {
                Box(modifier = Modifier.fillMaxWidth().height(286.dp)) {
                    AsyncImage(model = posterUrl, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize().blur(18.dp))
                    Box(
                        modifier = Modifier.fillMaxSize().background(
                            Brush.verticalGradient(0f to ambient.copy(alpha = 0.65f), 0.6f to Color(0xCC07080C), 1f to CinemaTheme.BgCanvas),
                        ),
                    )
                    Column(modifier = Modifier.fillMaxSize().statusBarsPadding().padding(horizontal = 16.dp, vertical = 10.dp)) {
                        CircularBackButton(onBack)
                        Spacer(Modifier.height(16.dp))
                        Row(modifier = Modifier.fillMaxWidth(), verticalAlignment = Alignment.Bottom) {
                            AsyncImage(
                                model = posterUrl,
                                contentDescription = det.vodName,
                                contentScale = ContentScale.Crop,
                                modifier = Modifier
                                    .width(106.dp)
                                    .height(154.dp)
                                    .shadow(18.dp, RoundedCornerShape(14.dp))
                                    .clip(RoundedCornerShape(14.dp))
                                    .border(0.75.dp, CinemaTheme.HairlineStrong, RoundedCornerShape(14.dp)),
                            )
                            Spacer(Modifier.width(14.dp))
                            Column(modifier = Modifier.weight(1f)) {
                                Text(det.vodName.ifBlank { titleHint }, color = CinemaTheme.TextPrimary, fontWeight = FontWeight.ExtraBold, fontSize = 20.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
                                Spacer(Modifier.height(6.dp))
                                val tags = listOfNotNull(
                                    det.vodScore?.takeIf { it.isNotBlank() && it != "0" }?.let { "★ $it" },
                                    det.vodYear?.takeIf { it.isNotBlank() },
                                    det.vodArea?.takeIf { it.isNotBlank() },
                                    det.siteName.takeIf { it.isNotBlank() },
                                )
                                if (tags.isNotEmpty()) Text(tags.joinToString(" · "), color = CinemaTheme.AccentWarm, fontSize = 12.sp, fontWeight = FontWeight.Medium)
                                det.vodRemarks?.takeIf { it.isNotBlank() }?.let {
                                    Spacer(Modifier.height(4.dp))
                                    Text(it, color = CinemaTheme.TextMuted, fontSize = 11.5.sp, maxLines = 1)
                                }
                                Spacer(Modifier.height(12.dp))
                                if (firstLineEps.isNotEmpty()) {
                                    WhitePrimaryPill("立即播放 · ${firstLineEps.first().name}", icon = Icons.Rounded.PlayArrow) {
                                        vm.openPlayer(det, selectedLineIdx, 0)
                                    }
                                }
                            }
                        }
                    }
                }

                Column(modifier = Modifier.fillMaxWidth().weight(1f).navigationBarsPadding().padding(horizontal = 16.dp)) {
                    det.vodContent?.takeIf { it.isNotBlank() }?.let { desc ->
                        Text(desc.replace(Regex("<[^>]+>"), "").trim(), color = CinemaTheme.TextMuted, fontSize = 12.5.sp, lineHeight = 18.sp, maxLines = 3, overflow = TextOverflow.Ellipsis)
                        Spacer(Modifier.height(14.dp))
                    }
                    if (det.playLines.isEmpty()) {
                        Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                            Text("该资源暂无可播选集，请切换其他片源", color = CinemaTheme.TextMuted, fontSize = 13.5.sp)
                        }
                    } else {
                        LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            itemsIndexed(det.playLines) { idx, line ->
                                CinemaFilterPill(line.name, idx == selectedLineIdx) { selectedLineIdx = idx }
                            }
                        }
                        Spacer(Modifier.height(12.dp))
                        LazyVerticalGrid(
                            columns = GridCells.Adaptive(minSize = 88.dp),
                            horizontalArrangement = Arrangement.spacedBy(8.dp),
                            verticalArrangement = Arrangement.spacedBy(8.dp),
                            contentPadding = PaddingValues(bottom = 20.dp),
                            modifier = Modifier.weight(1f),
                        ) {
                            gridItemsIndexed(firstLineEps) { epIdx, ep ->
                                Column(
                                    modifier = Modifier
                                        .clip(RoundedCornerShape(10.dp))
                                        .background(CinemaTheme.SurfaceCard)
                                        .border(0.75.dp, CinemaTheme.Hairline, RoundedCornerShape(10.dp))
                                        .clickable { vm.openPlayer(det, selectedLineIdx, epIdx) }
                                        .padding(horizontal = 10.dp, vertical = 10.dp),
                                    horizontalAlignment = Alignment.CenterHorizontally,
                                ) {
                                    Text(ep.name, color = CinemaTheme.TextPrimary, fontSize = 12.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    ep.subLabel?.takeIf { it.isNotBlank() }?.let { sub ->
                                        Text(sub, color = CinemaTheme.AccentWarm, fontSize = 10.sp, maxLines = 1)
                                    }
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
private fun MobileHistoryScreen(vm: MobileViewModel, onBack: () -> Unit) {
    val history by vm.history.collectAsState()
    var confirmClear by remember { mutableStateOf(false) }

    Column(modifier = Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().padding(horizontal = 16.dp)) {
        Row(modifier = Modifier.fillMaxWidth().padding(vertical = 12.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                CircularBackButton(onBack)
                Spacer(Modifier.width(12.dp))
                Text("观看历史", color = CinemaTheme.TextPrimary, fontWeight = FontWeight.Bold, fontSize = 18.sp)
            }
            if (history.isNotEmpty()) {
                TextButton(onClick = { confirmClear = true }) {
                    Icon(Icons.Rounded.DeleteOutline, null, tint = CinemaTheme.Danger, modifier = Modifier.size(16.dp))
                    Spacer(Modifier.width(4.dp))
                    Text("清空", color = CinemaTheme.Danger, fontSize = 13.sp)
                }
            }
        }

        if (history.isEmpty()) {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Text("暂无观看记录", color = CinemaTheme.TextMuted, fontSize = 14.sp)
            }
        } else {
            LazyColumn(verticalArrangement = Arrangement.spacedBy(10.dp), contentPadding = PaddingValues(bottom = 24.dp)) {
                items(history, key = { it.id }) { item ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(14.dp))
                            .background(CinemaTheme.SurfaceCard)
                            .border(0.75.dp, CinemaTheme.Hairline, RoundedCornerShape(14.dp))
                            .clickable { vm.openHistoryItem(item) }
                            .padding(10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        AsyncImage(model = vm.repo.buildPosterProxyUrl(item.vodPic), contentDescription = item.vodName, contentScale = ContentScale.Crop, modifier = Modifier.width(58.dp).height(82.dp).clip(RoundedCornerShape(10.dp)))
                        Spacer(Modifier.width(12.dp))
                        Column(modifier = Modifier.weight(1f)) {
                            Text(item.vodName, color = CinemaTheme.TextPrimary, fontWeight = FontWeight.SemiBold, fontSize = 14.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Spacer(Modifier.height(4.dp))
                            Text("${item.lineName} · ${item.episodeName}", color = CinemaTheme.AccentWarm, fontSize = 12.sp)
                            if (item.positionMs > 0L) {
                                Text("上次看到 ${item.positionMs / 60000} 分 ${(item.positionMs / 1000) % 60} 秒", color = CinemaTheme.TextMuted, fontSize = 11.5.sp)
                            }
                        }
                        Icon(Icons.Rounded.PlayArrow, "续播", tint = CinemaTheme.TextPrimary, modifier = Modifier.size(22.dp))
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
            text = { Text("清空后将无法恢复上次播放进度。", color = CinemaTheme.TextSecondary, fontSize = 13.5.sp) },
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
private fun MobileCloudScreen(vm: MobileViewModel) {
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

    Column(modifier = Modifier.fillMaxSize().statusBarsPadding().padding(horizontal = 16.dp)) {
        Spacer(Modifier.height(14.dp))
        Text("个人网盘", color = CinemaTheme.TextPrimary, fontWeight = FontWeight.Bold, fontSize = 22.sp)
        Spacer(Modifier.height(4.dp))
        Text("本机并发满速代理，播放原画绝不降级", color = CinemaTheme.TextMuted, fontSize = 12.sp)
        Spacer(Modifier.height(14.dp))

        LazyRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            items(providers) { (key, label, authed) ->
                val selected = activeProvider == key
                Row(
                    modifier = Modifier
                        .clip(RoundedCornerShape(999.dp))
                        .background(if (selected) CinemaTheme.PureWhite else CinemaTheme.GlassFill)
                        .clickable {
                            activeProvider = key
                            if (authed) vm.loadCloudDir(key, "0")
                        }
                        .padding(horizontal = 14.dp, vertical = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Box(modifier = Modifier.size(6.dp).clip(CircleShape).background(if (authed) CinemaTheme.Success else CinemaTheme.TextSubtle))
                    Spacer(Modifier.width(6.dp))
                    Text(label, color = if (selected) CinemaTheme.OnWhite else CinemaTheme.TextPrimary, fontSize = 12.5.sp, fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium)
                }
            }
        }

        Spacer(Modifier.height(14.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            WhitePrimaryPill("扫码登录", icon = Icons.Rounded.QrCode2) { vm.startCloudQr(activeProvider) }
            FrostedGlassPill("刷新目录") { vm.loadCloudDir(activeProvider, "0") }
        }
        Spacer(Modifier.height(14.dp))

        if (loading) {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = CinemaTheme.PureWhite) }
        } else if (files.isEmpty()) {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Text("点击「扫码登录」绑定网盘后，可直接高速点播原画文件", color = CinemaTheme.TextMuted, fontSize = 13.sp)
            }
        } else {
            LazyColumn(verticalArrangement = Arrangement.spacedBy(8.dp), contentPadding = PaddingValues(bottom = 24.dp)) {
                items(files) { file ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .clip(RoundedCornerShape(14.dp))
                            .background(CinemaTheme.SurfaceCard)
                            .border(0.75.dp, CinemaTheme.Hairline, RoundedCornerShape(14.dp))
                            .clickable {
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
                            }
                            .padding(14.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(if (file.isDir) Icons.Rounded.Folder else Icons.Rounded.Movie, null, tint = CinemaTheme.AccentWarm, modifier = Modifier.size(22.dp))
                        Spacer(Modifier.width(12.dp))
                        Text(file.fileName, color = CinemaTheme.TextPrimary, fontSize = 13.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                    }
                }
            }
        }
    }
}

@Composable
private fun MobileSettingsScreen(vm: MobileViewModel) {
    val cacheCount by vm.cacheCount.collectAsState()
    val homeLoading by vm.homeLoading.collectAsState()
    val liveLoading by vm.liveLoading.collectAsState()
    val sub by vm.subscription.collectAsState()
    val liveSources by vm.liveSources.collectAsState()
    val history by vm.history.collectAsState()

    var vodInput by remember { mutableStateOf(vm.repo.store.vodSubUrl) }
    var liveInput by remember { mutableStateOf(vm.repo.store.liveSubUrl) }
    var autoUpdate by remember { mutableStateOf(vm.repo.store.autoCheckUpdates) }
    var confirmClearCache by remember { mutableStateOf(false) }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .statusBarsPadding()
            .verticalScroll(rememberScrollState())
            .padding(horizontal = 16.dp, vertical = 14.dp),
        verticalArrangement = Arrangement.spacedBy(18.dp),
    ) {
        Text("设置", color = CinemaTheme.TextPrimary, fontWeight = FontWeight.Bold, fontSize = 24.sp)

        SettingsGroupSection(title = "片源配置") {
            Column(modifier = Modifier.padding(16.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    SettingsIconBadge(Icons.Rounded.Link)
                    Spacer(Modifier.width(10.dp))
                    Column {
                        Text("点播订阅源", color = CinemaTheme.TextPrimary, fontWeight = FontWeight.SemiBold, fontSize = 14.5.sp)
                        Text(
                            if (sub != null) "已加载 ${sub!!.sites.size} 个站点" else "支持标准 TVBox JSON / 多仓 / 加密源",
                            color = if (sub != null) CinemaTheme.Success else CinemaTheme.TextMuted,
                            fontSize = 11.5.sp,
                        )
                    }
                }
                Spacer(Modifier.height(12.dp))
                SleekUrlInput(vodInput, { vodInput = it }, "粘贴点播订阅配置地址") { vm.applyVodSubscription(vodInput) }
                Spacer(Modifier.height(10.dp))
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    WhitePrimaryPill(if (homeLoading) "正在解析..." else "保存并加载点播源", enabled = !homeLoading) {
                        vm.applyVodSubscription(vodInput)
                    }
                }
            }

            HorizontalDivider(thickness = 0.5.dp, color = CinemaTheme.Hairline, modifier = Modifier.padding(horizontal = 16.dp))

            Column(modifier = Modifier.padding(16.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    SettingsIconBadge(Icons.Rounded.LiveTv)
                    Spacer(Modifier.width(10.dp))
                    Column {
                        Text("电视直播源（独立配置）", color = CinemaTheme.TextPrimary, fontWeight = FontWeight.SemiBold, fontSize = 14.5.sp)
                        Text(
                            if (liveSources.isNotEmpty()) "已就绪 ${liveSources.size} 条直播路线" else "支持 M3U / TXT 直播表或独立 TVBox 直播地址",
                            color = if (liveSources.isNotEmpty()) CinemaTheme.Success else CinemaTheme.TextMuted,
                            fontSize = 11.5.sp,
                        )
                    }
                }
                Spacer(Modifier.height(12.dp))
                SleekUrlInput(liveInput, { liveInput = it }, "粘贴 M3U / TXT 直播源地址") { vm.applyLiveSubscription(liveInput) }
                Spacer(Modifier.height(10.dp))
                Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                    WhitePrimaryPill(if (liveLoading) "正在解析..." else "保存并加载直播源", enabled = !liveLoading) {
                        vm.applyLiveSubscription(liveInput)
                    }
                }
            }
        }

        SettingsGroupSection(title = "应用与缓存") {
            Row(
                modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.weight(1f)) {
                    SettingsIconBadge(Icons.Rounded.SystemUpdate)
                    Spacer(Modifier.width(12.dp))
                    Column {
                        Text("启动时自动检查更新", color = CinemaTheme.TextPrimary, fontSize = 14.5.sp, fontWeight = FontWeight.Medium)
                        Text("当前版本 v${BuildConfig.VERSION_NAME} · arm64 原生版", color = CinemaTheme.TextMuted, fontSize = 11.5.sp)
                    }
                }
                Switch(
                    checked = autoUpdate,
                    onCheckedChange = { autoUpdate = it; vm.setAutoCheckUpdates(it) },
                    colors = SwitchDefaults.colors(
                        checkedThumbColor = CinemaTheme.OnWhite,
                        checkedTrackColor = CinemaTheme.PureWhite,
                        uncheckedThumbColor = CinemaTheme.TextMuted,
                        uncheckedTrackColor = CinemaTheme.SurfaceElevated,
                        uncheckedBorderColor = CinemaTheme.Hairline,
                    ),
                )
            }

            HorizontalDivider(thickness = 0.5.dp, color = CinemaTheme.Hairline, modifier = Modifier.padding(horizontal = 16.dp))
            SettingsClickableRow(Icons.Rounded.Tune, "立即检查更新", "v${BuildConfig.VERSION_NAME}") { vm.checkAppUpdate(silent = false) }
            HorizontalDivider(thickness = 0.5.dp, color = CinemaTheme.Hairline, modifier = Modifier.padding(horizontal = 16.dp))
            SettingsClickableRow(Icons.Rounded.History, "观看历史记录", "${history.size} 条") { vm.selectTab(MobileTab.HISTORY) }
            HorizontalDivider(thickness = 0.5.dp, color = CinemaTheme.Hairline, modifier = Modifier.padding(horizontal = 16.dp))
            SettingsClickableRow(Icons.Rounded.DeleteOutline, "清空本地页面缓存", "已缓存 $cacheCount 项", danger = true) { confirmClearCache = true }
        }
        Spacer(Modifier.height(10.dp))
    }

    if (confirmClearCache) {
        AlertDialog(
            onDismissRequest = { confirmClearCache = false },
            containerColor = CinemaTheme.SurfacePanel,
            shape = RoundedCornerShape(22.dp),
            title = { Text("确认清空本地缓存？", color = CinemaTheme.TextPrimary, fontWeight = FontWeight.Bold) },
            text = { Text("将清除已缓存的首页片单、详情和直播列表，下次打开会重新拉取。", color = CinemaTheme.TextSecondary, fontSize = 13.5.sp) },
            confirmButton = {
                TextButton(onClick = { confirmClearCache = false; vm.clearPageCache() }) {
                    Text("确认清空", color = CinemaTheme.Danger, fontWeight = FontWeight.Bold)
                }
            },
            dismissButton = { TextButton(onClick = { confirmClearCache = false }) { Text("取消", color = CinemaTheme.TextSecondary) } },
        )
    }
}

@Composable
private fun SettingsGroupSection(title: String, content: @Composable () -> Unit) {
    Column(modifier = Modifier.fillMaxWidth()) {
        Text(title, color = CinemaTheme.TextMuted, fontSize = 12.sp, fontWeight = FontWeight.Medium, letterSpacing = 0.6.sp, modifier = Modifier.padding(start = 6.dp, bottom = 8.dp))
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .clip(RoundedCornerShape(18.dp))
                .background(CinemaTheme.SurfacePanel)
                .border(0.75.dp, CinemaTheme.Hairline, RoundedCornerShape(18.dp)),
        ) { content() }
    }
}

@Composable
private fun SettingsIconBadge(icon: ImageVector, danger: Boolean = false) {
    Box(
        modifier = Modifier
            .size(34.dp)
            .clip(RoundedCornerShape(10.dp))
            .background(if (danger) CinemaTheme.DangerSoft else CinemaTheme.GlassFill),
        contentAlignment = Alignment.Center,
    ) {
        Icon(icon, null, tint = if (danger) CinemaTheme.Danger else CinemaTheme.TextPrimary, modifier = Modifier.size(18.dp))
    }
}

@Composable
private fun SettingsClickableRow(icon: ImageVector, title: String, trailing: String, danger: Boolean = false, onClick: () -> Unit) {
    Row(
        modifier = Modifier.fillMaxWidth().clickable(onClick = onClick).padding(horizontal = 16.dp, vertical = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        SettingsIconBadge(icon, danger)
        Spacer(Modifier.width(12.dp))
        Text(title, color = if (danger) CinemaTheme.Danger else CinemaTheme.TextPrimary, fontSize = 14.5.sp, fontWeight = FontWeight.Medium, modifier = Modifier.weight(1f))
        Text(trailing, color = CinemaTheme.TextMuted, fontSize = 12.sp)
        Spacer(Modifier.width(4.dp))
        Icon(Icons.AutoMirrored.Rounded.KeyboardArrowRight, null, tint = CinemaTheme.TextSubtle, modifier = Modifier.size(18.dp))
    }
}

@Composable
private fun SleekUrlInput(value: String, onValueChange: (String) -> Unit, placeholder: String, onSubmit: () -> Unit) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .height(44.dp)
            .clip(RoundedCornerShape(12.dp))
            .background(CinemaTheme.SurfaceInput)
            .border(0.75.dp, CinemaTheme.Hairline, RoundedCornerShape(12.dp))
            .padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(modifier = Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
            if (value.isEmpty()) Text(placeholder, color = CinemaTheme.TextSubtle, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
            BasicTextField(
                value = value,
                onValueChange = onValueChange,
                singleLine = true,
                cursorBrush = SolidColor(CinemaTheme.PureWhite),
                textStyle = TextStyle(color = CinemaTheme.TextPrimary, fontSize = 13.sp),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, autoCorrectEnabled = false, imeAction = ImeAction.Done),
                keyboardActions = KeyboardActions(onDone = { onSubmit() }),
                modifier = Modifier.fillMaxWidth(),
            )
        }
        if (value.isNotEmpty()) {
            Spacer(Modifier.width(6.dp))
            Icon(Icons.Rounded.Close, "清除", tint = CinemaTheme.TextMuted, modifier = Modifier.size(17.dp).clickable { onValueChange("") })
        }
    }
}

// =========================================================================
// REUSABLE PURE-WHITE & FROSTED-GLASS CINEMA CONTROLS
// =========================================================================

@Composable
fun CinemaFilterPill(label: String, selected: Boolean, onClick: () -> Unit) {
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(999.dp))
            .background(if (selected) CinemaTheme.PureWhite else CinemaTheme.GlassFill)
            .border(0.75.dp, if (selected) CinemaTheme.PureWhite else CinemaTheme.Hairline, RoundedCornerShape(999.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 15.dp, vertical = 7.dp),
    ) {
        Text(
            text = label,
            color = if (selected) CinemaTheme.OnWhite else CinemaTheme.TextSecondary,
            fontSize = 12.5.sp,
            fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium,
            maxLines = 1,
        )
    }
}

@Composable
fun WhitePrimaryPill(label: String, icon: ImageVector? = null, enabled: Boolean = true, onClick: () -> Unit) {
    Row(
        modifier = Modifier
            .clip(RoundedCornerShape(999.dp))
            .background(if (enabled) CinemaTheme.PureWhite else CinemaTheme.SurfaceElevated)
            .clickable(enabled = enabled, onClick = onClick)
            .padding(horizontal = 17.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (icon != null) {
            Icon(icon, null, tint = if (enabled) CinemaTheme.OnWhite else CinemaTheme.TextMuted, modifier = Modifier.size(17.dp))
            Spacer(Modifier.width(5.dp))
        }
        Text(label, color = if (enabled) CinemaTheme.OnWhite else CinemaTheme.TextMuted, fontSize = 13.sp, fontWeight = FontWeight.Bold, maxLines = 1)
    }
}

@Composable
fun FrostedGlassPill(label: String, onClick: () -> Unit) {
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(999.dp))
            .background(Color(0x661C1F2B))
            .border(0.75.dp, Color(0x36FFFFFF), RoundedCornerShape(999.dp))
            .clickable(onClick = onClick)
            .padding(horizontal = 16.dp, vertical = 10.dp),
    ) {
        Text(label, color = CinemaTheme.TextPrimary, fontSize = 13.sp, fontWeight = FontWeight.SemiBold, maxLines = 1)
    }
}

@Composable
private fun CircularBackButton(onClick: () -> Unit) {
    Box(
        modifier = Modifier
            .size(36.dp)
            .clip(CircleShape)
            .background(Color(0x8810121B))
            .border(0.75.dp, Color(0x30FFFFFF), CircleShape)
            .clickable(onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Icon(Icons.AutoMirrored.Rounded.ArrowBack, "返回", tint = CinemaTheme.TextPrimary, modifier = Modifier.size(18.dp))
    }
}
