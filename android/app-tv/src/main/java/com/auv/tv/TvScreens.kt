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
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Cloud
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.Folder
import androidx.compose.material.icons.rounded.History
import androidx.compose.material.icons.rounded.Home
import androidx.compose.material.icons.rounded.LiveTv
import androidx.compose.material.icons.rounded.Movie
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.QrCode2
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Settings
import androidx.compose.material.icons.rounded.Star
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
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
import com.auv.core.VodDetail
import com.auv.core.VodItem
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

private data class HubTile(
    val id: String,
    val label: String,
    val sub: String,
    val colorStart: Color,
    val colorEnd: Color,
    val onClick: () -> Unit,
)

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

    val context = LocalContext.current
    val activity = context as? Activity
    val scope = rememberCoroutineScope()
    var lastBackMs by remember { mutableLongStateOf(0L) }
    var downloadProgress by remember { mutableStateOf<Float?>(null) }

    // Dynamic ambient hue extracted from focused/hero artwork (Fire TV 2026 signature!)
    val heroCandidate = focusedItem ?: payload.recommend.firstOrNull()
    var targetAmbientColor by remember { mutableStateOf(Color(0xFF9F3B09)) }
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

    BackHandler(enabled = overlay == TvOverlay.None) {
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
                    // Instant full-screen living-room TV experience (OK影视 style!)
                    TvLiveStage(vm = vm, onExitLive = { vm.selectTab(TvTab.HOME) })
                } else {
                    // Living ambient wash layer covering top stage (Fire TV 2026 look!)
                    Box(modifier = Modifier.fillMaxSize()) {
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .fillMaxHeight(0.68f)
                                .background(
                                    Brush.verticalGradient(
                                        0f to ambientColor.copy(alpha = 0.88f),
                                        0.58f to ambientColor.copy(alpha = 0.42f),
                                        1f to TvCinema.BgCanvas,
                                    ),
                                ),
                        )
                        // Subtle left-to-right theater contrast gradient
                        Box(
                            modifier = Modifier
                                .fillMaxWidth()
                                .fillMaxHeight(0.68f)
                                .background(
                                    Brush.horizontalGradient(
                                        0f to Color(0x8A050609),
                                        0.55f to Color(0x28050609),
                                        1f to Color.Transparent,
                                    ),
                                ),
                        )

                        Column(modifier = Modifier.fillMaxSize()) {
                            // Fire TV Floating Minimal Top Icon Bar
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
                                    )
                                    TvTab.SEARCH -> TvSearchStage(vm)
                                    TvTab.HISTORY -> TvHistoryStage(vm)
                                    TvTab.CLOUD -> TvCloudStage(vm)
                                    TvTab.SETTINGS -> TvSettingsStage(vm)
                                    TvTab.LIVE -> {}
                                }
                            }
                        }
                    }
                }
            }
        }

        // Sleek floating pill toast
        banner?.let { msg ->
            Box(
                modifier = Modifier
                    .align(Alignment.BottomCenter)
                    .padding(bottom = 28.dp)
                    .clip(RoundedCornerShape(999.dp))
                    .background(Color(0xE6141720))
                    .border(1.dp, TvCinema.GlassBorder, RoundedCornerShape(999.dp))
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
                                        color = if (focused) Color(0xAA090A0F) else TvCinema.TextMuted,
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
// FIRE TV FLOATING MINIMAL ICON TOP BAR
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
        // Left minimalist icon row (pure floating monochrome icons; active/focused pops in crisp white square)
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
                        idleBg = if (isSelected) TvCinema.FocusWhite else Color.Transparent,
                        focusedBg = TvCinema.FocusWhite,
                        invertOnFocus = true,
                        selected = isSelected,
                        showIdleBorder = false,
                        modifier = Modifier.size(42.dp),
                    ) { focused ->
                        val active = focused || isSelected
                        Icon(
                            imageVector = icon,
                            contentDescription = label,
                            tint = if (active) TvCinema.OnFocusWhite else Color(0xDCFFFFFF),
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

        // Right refined brand signature + crisp tabular clock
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
                        .clip(RoundedCornerShape(999.dp))
                        .background(Color(0x22FFFFFF))
                        .border(0.75.dp, Color(0x38FFFFFF), RoundedCornerShape(999.dp))
                        .padding(horizontal = 9.dp, vertical = 3.dp),
                ) {
                    Text("永久免费", color = TvCinema.TextPrimary, fontSize = 11.sp, fontWeight = FontWeight.Medium)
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
// TV HOME STAGE — Fire TV Dynamic Ambient Hero + Wide Spotlight + Hub Tiles + Poster Rows
// =========================================================================

@Composable
private fun TvHomeStage(
    vm: TvViewModel,
    ambientColor: Color,
    onAmbientSampled: (Color) -> Unit,
) {
    val sub by vm.subscription.collectAsState()
    val activeSiteKey by vm.activeSiteKey.collectAsState()
    val payload by vm.homePayload.collectAsState()
    val activeCat by vm.activeCategoryId.collectAsState()
    val catItems by vm.categoryItems.collectAsState()
    val loading by vm.homeLoading.collectAsState()
    val focusedItem by vm.focusedPreviewItem.collectAsState()

    val availableSites = remember(sub) {
        sub?.sites?.filter { it.capability != "config" && it.capability != "notice" }.orEmpty()
    }
    val displayItems = if (activeCat == null) payload.recommend else catItems
    val heroItem = focusedItem ?: displayItems.firstOrNull()
    val context = LocalContext.current

    // Sample real dominant color from focused hero poster when loaded
    val heroPosterUrl = heroItem?.vodPic?.let { vm.repo.buildPosterProxyUrl(it) }.orEmpty()

    // Signature Fire TV Quick-Access Hub Tiles (vibrant jewel-tone pills!)
    val hubTiles = remember(availableSites, activeSiteKey) {
        buildList {
            add(
                HubTile(
                    id = "douban",
                    label = "豆瓣热播",
                    sub = if (activeSiteKey == "__douban__") "当前" else "榜单",
                    colorStart = Color(0xFF15803D),
                    colorEnd = Color(0xFF065F46),
                    onClick = { vm.selectSite("__douban__") },
                ),
            )
            add(
                HubTile(
                    id = "live",
                    label = "电视直播",
                    sub = "即开即播",
                    colorStart = Color(0xFFDC2626),
                    colorEnd = Color(0xFF991B1B),
                    onClick = { vm.selectTab(TvTab.LIVE) },
                ),
            )
            add(
                HubTile(
                    id = "aggpan",
                    label = "全网聚合盘",
                    sub = "多盘直连",
                    colorStart = Color(0xFF2563EB),
                    colorEnd = Color(0xFF1E3A8A),
                    onClick = { vm.openAggregatePan("pansou", "全网聚合盘", "") },
                ),
            )
            add(
                HubTile(
                    id = "quark",
                    label = "夸克网盘",
                    sub = "原画满速",
                    colorStart = Color(0xFF1D4ED8),
                    colorEnd = Color(0xFF1E40AF),
                    onClick = { vm.selectTab(TvTab.CLOUD) },
                ),
            )
            add(
                HubTile(
                    id = "uc",
                    label = "UC 网盘",
                    sub = "高清直连",
                    colorStart = Color(0xFFEA580C),
                    colorEnd = Color(0xFF9A3412),
                    onClick = { vm.selectTab(TvTab.CLOUD) },
                ),
            )
            add(
                HubTile(
                    id = "ali",
                    label = "阿里云盘",
                    sub = "秒播原盘",
                    colorStart = Color(0xFF7C3AED),
                    colorEnd = Color(0xFF4C1D95),
                    onClick = { vm.selectTab(TvTab.CLOUD) },
                ),
            )
            availableSites.take(8).forEach { site ->
                add(
                    HubTile(
                        id = "site_${site.key}",
                        label = site.name.take(7),
                        sub = if (activeSiteKey == site.key) "当前片源" else "订阅站点",
                        colorStart = if (activeSiteKey == site.key) Color(0xFF334155) else Color(0xFF1E2230),
                        colorEnd = Color(0xFF12151F),
                        onClick = {
                            if (site.isAggregatePan) {
                                vm.openAggregatePan(site.key, site.name, "")
                            } else {
                                vm.selectSite(site.key)
                            }
                        },
                    ),
                )
            }
            add(
                HubTile(
                    id = "scan_push",
                    label = "+ 扫码配源",
                    sub = "手机推送",
                    colorStart = Color(0xFF272B38),
                    colorEnd = Color(0xFF181B24),
                    onClick = { vm.selectTab(TvTab.SETTINGS) },
                ),
            )
        }
    }

    LazyColumn(
        modifier = Modifier.fillMaxSize(),
        contentPadding = PaddingValues(bottom = 44.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        // BAND 1: Dynamic Ambient Hero Billboard (tuned so Hero + Spotlight + Hub Row all fit cleanly above the fold!)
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
                        // Left typography & pure-white / frosted-glass CTAs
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
                                color = TvCinema.AccentWarm,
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
                                // Primary Pure White Pill CTA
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
                                // Secondary Frosted Charcoal Glass Pill (Fire TV `深入了解` look!)
                                TvFocusCard(
                                    onClick = {
                                        if (sub == null) vm.selectTab(TvTab.SETTINGS) else vm.openVodItem(heroItem)
                                    },
                                    cornerRadius = 999.dp,
                                    scaleOnFocus = 1.07f,
                                    idleBg = Color(0x6B181A22),
                                    invertOnFocus = true,
                                ) { focused ->
                                    Text(
                                        text = if (sub == null) "扫码配源" else "深入了解",
                                        color = if (focused) TvCinema.OnFocusWhite else TvCinema.TextPrimary,
                                        fontSize = 14.5.sp,
                                        fontWeight = FontWeight.SemiBold,
                                        modifier = Modifier.padding(horizontal = 22.dp, vertical = 11.dp),
                                    )
                                }
                            }
                        }

                        // Right floating Key-Art Poster + soft atmospheric wide visual (Fire TV Penguin Town composition!)
                        Box(
                            modifier = Modifier
                                .weight(1f)
                                .fillMaxHeight(),
                            contentAlignment = Alignment.CenterEnd,
                        ) {
                            // Atmospheric wide backdrop card softly fading into ambient color
                            Box(
                                modifier = Modifier
                                    .width(340.dp)
                                    .height(194.dp)
                                    .clip(RoundedCornerShape(18.dp)),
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
                                                0f to ambientColor.copy(alpha = 0.86f),
                                                0.42f to ambientColor.copy(alpha = 0.25f),
                                                1f to Color.Transparent,
                                            ),
                                        ),
                                )
                                Box(
                                    modifier = Modifier
                                        .fillMaxSize()
                                        .background(
                                            Brush.verticalGradient(
                                                0.6f to Color.Transparent,
                                                1f to TvCinema.BgCanvas.copy(alpha = 0.72f),
                                            ),
                                        ),
                                )
                            }

                            // Crisp floating 2:3 Key-Art Poster overlapping left-center of backdrop
                            AsyncImage(
                                model = heroPosterUrl,
                                contentDescription = heroItem.vodName,
                                contentScale = ContentScale.Crop,
                                modifier = Modifier
                                    .align(Alignment.CenterStart)
                                    .padding(start = 16.dp)
                                    .width(132.dp)
                                    .height(194.dp)
                                    .shadow(24.dp, RoundedCornerShape(16.dp))
                                    .clip(RoundedCornerShape(16.dp))
                                    .border(1.dp, Color(0x38FFFFFF), RoundedCornerShape(16.dp)),
                            )
                        }
                    }
                } else if (loading) {
                    Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator(color = TvCinema.FocusWhite, strokeWidth = 3.dp)
                    }
                }
            }
        }

        // BAND 2: Fire TV Spotlight Wide Cinema Row (5 crisp landscape cards right under Hero!)
        if (displayItems.isNotEmpty()) {
            item(key = "spotlight_row") {
                LazyRow(
                    contentPadding = PaddingValues(horizontal = 44.dp),
                    horizontalArrangement = Arrangement.spacedBy(16.dp),
                ) {
                    items(displayItems.take(10), key = { "wide_${it.siteKey}_${it.vodId}" }) { item ->
                        val score = extractTvScore(item.vodScore, item.vodRemarks)
                        TvFocusCard(
                            onClick = { vm.openVodItem(item) },
                            onFocused = { vm.setFocusedPreview(item) },
                            cornerRadius = 14.dp,
                            scaleOnFocus = 1.07f,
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
                                        .background(Color(0xB8090A0F))
                                        .padding(horizontal = 6.dp, vertical = 2.dp),
                                ) {
                                    Text("★ $score", color = TvCinema.AccentWarm, fontSize = 10.5.sp, fontWeight = FontWeight.Bold)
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

        // BAND 3: Fire TV Quick-Access Colorful Hub & Source Strip
        item(key = "hub_strip") {
            LazyRow(
                contentPadding = PaddingValues(horizontal = 44.dp),
                horizontalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                items(hubTiles, key = { it.id }) { hub ->
                    TvFocusCard(
                        onClick = hub.onClick,
                        cornerRadius = 13.dp,
                        scaleOnFocus = 1.08f,
                        idleBg = Color.Transparent,
                        focusedBg = Color.Transparent,
                        modifier = Modifier
                            .width(126.dp)
                            .height(52.dp),
                    ) {
                        Box(
                            modifier = Modifier
                                .fillMaxSize()
                                .background(Brush.linearGradient(listOf(hub.colorStart, hub.colorEnd)))
                                .padding(horizontal = 12.dp),
                            contentAlignment = Alignment.CenterStart,
                        ) {
                            Column {
                                Text(
                                    text = hub.label,
                                    color = Color.White,
                                    fontSize = 14.sp,
                                    fontWeight = FontWeight.Bold,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Text(
                                    text = hub.sub,
                                    color = Color(0xCCFFFFFF),
                                    fontSize = 10.5.sp,
                                    maxLines = 1,
                                )
                            }
                        }
                    }
                }
            }
        }

        // BAND 4: Clean Editorial Category Filter Pills
        if (payload.categories.isNotEmpty()) {
            item(key = "categories_row") {
                LazyRow(
                    contentPadding = PaddingValues(horizontal = 44.dp),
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

        // BAND 5: Crisp 5-Column Frameless Poster Wall (chunked rows inside LazyColumn for buttery TV scroll!)
        val wallItems = if (displayItems.size > 10 && activeCat == null) displayItems.drop(4) else displayItems
        val rows = wallItems.chunked(5)
        itemsIndexed(rows, key = { idx, _ -> "wall_row_$idx" }) { _, rowItems ->
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 44.dp),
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
            scaleOnFocus = 1.06f,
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
                        .background(Color(0xBC090A0F))
                        .padding(horizontal = 6.dp, vertical = 2.5.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(Icons.Rounded.Star, null, tint = TvCinema.AccentWarm, modifier = Modifier.size(11.dp))
                    Spacer(Modifier.width(2.dp))
                    Text(score, color = TvCinema.TextPrimary, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                }
            }
            item.vodRemarks?.takeIf { it.isNotBlank() }?.let { rem ->
                Box(
                    modifier = Modifier
                        .align(Alignment.BottomCenter)
                        .fillMaxWidth()
                        .background(Brush.verticalGradient(listOf(Color.Transparent, Color(0xD8050609))))
                        .padding(horizontal = 8.dp, vertical = 6.dp),
                ) {
                    Text(rem, color = TvCinema.TextSecondary, fontSize = 11.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }
        Spacer(Modifier.height(8.dp))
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
// TV LIVE STAGE — Instant Full-Screen Living-Room TV + OK影视 Translucent Channel Drawer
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
                Text("前往「设置」用手机扫码一键推送直播源，即开即播", color = TvCinema.TextMuted, fontSize = 15.sp)
                Spacer(Modifier.height(22.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                    TvFocusCard(
                        onClick = { vm.selectTab(TvTab.SETTINGS) },
                        invertOnFocus = true,
                        cornerRadius = 999.dp,
                    ) { focused ->
                        Text(
                            "前往扫码配源",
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

        // Sleek bottom-left Live Channel OSD
        if (infoVisible && currentChannel != null && !drawerVisible) {
            Row(
                modifier = Modifier
                    .align(Alignment.BottomStart)
                    .padding(36.dp)
                    .clip(RoundedCornerShape(16.dp))
                    .background(TvCinema.GlassDark)
                    .border(1.dp, TvCinema.GlassBorder, RoundedCornerShape(16.dp))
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

        // OK影视-inspired translucent two-column channel drawer
        if (drawerVisible && groups.isNotEmpty()) {
            Row(
                modifier = Modifier
                    .align(Alignment.CenterStart)
                    .fillMaxHeight()
                    .width(500.dp)
                    .background(
                        Brush.horizontalGradient(listOf(Color(0xEB07080D), Color(0xCC07080D), Color.Transparent)),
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
                                    color = if (focused || cIdx == channelIdx) Color(0x99090A0F) else TvCinema.TextMuted,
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
    var lineIdx by remember { mutableIntStateOf(0) }

    BackHandler { onBack() }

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

            // Full-screen atmospheric backdrop
            AsyncImage(
                model = posterUrl,
                contentDescription = null,
                contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize(),
            )
            Box(
                modifier = Modifier
                    .fillMaxSize()
                    .background(
                        Brush.verticalGradient(
                            0f to ambient.copy(alpha = 0.72f),
                            0.45f to Color(0xD807080C),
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
                    AsyncImage(
                        model = posterUrl,
                        contentDescription = det.vodName,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier
                            .width(180.dp)
                            .height(262.dp)
                            .shadow(24.dp, RoundedCornerShape(16.dp))
                            .clip(RoundedCornerShape(16.dp))
                            .border(1.dp, TvCinema.GlassBorder, RoundedCornerShape(16.dp)),
                    )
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
                            color = TvCinema.AccentWarm,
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
                        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            val firstEps = det.playLines.getOrNull(lineIdx)?.episodes.orEmpty()
                            if (firstEps.isNotEmpty()) {
                                TvFocusCard(
                                    onClick = { vm.openPlayer(det, lineIdx, 0) },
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

                Spacer(Modifier.height(22.dp))

                LazyRow(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    itemsIndexed(det.playLines) { idx, line ->
                        TvCategoryPill(line.name, idx == lineIdx) { lineIdx = idx }
                    }
                }

                Spacer(Modifier.height(16.dp))

                val eps = det.playLines.getOrNull(lineIdx)?.episodes.orEmpty()
                val epRows = eps.chunked(6)
                LazyColumn(verticalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.weight(1f)) {
                    itemsIndexed(epRows) { rowIdx, chunk ->
                        Row(horizontalArrangement = Arrangement.spacedBy(10.dp), modifier = Modifier.fillMaxWidth()) {
                            chunk.forEachIndexed { colIdx, ep ->
                                val epIdx = rowIdx * 6 + colIdx
                                TvFocusCard(
                                    onClick = { vm.openPlayer(det, lineIdx, epIdx) },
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
                                            Text(it, color = if (focused) TvCinema.OnFocusWhite else TvCinema.AccentWarm, fontSize = 11.sp, maxLines = 1)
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

    Column(modifier = Modifier.fillMaxSize().padding(horizontal = 44.dp)) {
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
        Spacer(Modifier.height(14.dp))
        LazyRow(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            items(hotTerms) { term ->
                TvCategoryPill(term, false) {
                    input = term
                    vm.searchVod(term)
                }
            }
        }
        Spacer(Modifier.height(20.dp))

        if (loading) {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                CircularProgressIndicator(color = TvCinema.FocusWhite)
            }
        } else {
            val rows = results.chunked(5)
            LazyColumn(verticalArrangement = Arrangement.spacedBy(18.dp), modifier = Modifier.weight(1f)) {
                itemsIndexed(rows) { _, chunk ->
                    Row(horizontalArrangement = Arrangement.spacedBy(16.dp), modifier = Modifier.fillMaxWidth()) {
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
            LazyRow(horizontalArrangement = Arrangement.spacedBy(18.dp)) {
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
                            Icon(Icons.Rounded.Cloud, null, tint = if (focused) TvCinema.OnFocusWhite else TvCinema.AccentWarm, modifier = Modifier.size(30.dp))
                            Column {
                                Text(grp.brandName, color = if (focused) TvCinema.OnFocusWhite else TvCinema.TextPrimary, fontSize = 18.sp, fontWeight = FontWeight.Bold)
                                Text("${grp.items.size} 条分享资源", color = if (focused) Color(0xAA090A0F) else TvCinema.TextMuted, fontSize = 13.sp)
                            }
                        }
                    }
                }
            }
        } else {
            val drive = groups.getOrNull(driveIdx)
            LazyColumn(verticalArrangement = Arrangement.spacedBy(10.dp)) {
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
                            Text(res.source ?: res.url, color = if (focused) Color(0xAA090A0F) else TvCinema.TextMuted, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun TvHistoryStage(vm: TvViewModel) {
    val history by vm.history.collectAsState()
    var confirmClear by remember { mutableStateOf(false) }

    Column(modifier = Modifier.fillMaxSize().padding(horizontal = 44.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("观看历史", color = TvCinema.TextPrimary, fontSize = 26.sp, fontWeight = FontWeight.Bold)
            if (history.isNotEmpty()) {
                TvFocusCard(onClick = { confirmClear = true }, invertOnFocus = true, cornerRadius = 999.dp) { focused ->
                    Text("清空历史", color = if (focused) TvCinema.OnFocusWhite else TvCinema.Danger, modifier = Modifier.padding(horizontal = 18.dp, vertical = 9.dp))
                }
            }
        }
        Spacer(Modifier.height(18.dp))
        if (history.isEmpty()) {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Text("暂无观看记录", color = TvCinema.TextMuted, fontSize = 17.sp)
            }
        } else {
            LazyColumn(verticalArrangement = Arrangement.spacedBy(12.dp)) {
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
                                Text("${item.lineName} · ${item.episodeName}", color = if (focused) Color(0xCC090A0F) else TvCinema.AccentWarm, fontSize = 13.5.sp)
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
            text = { Text("清空后无法恢复历史续播进度。", color = TvCinema.TextSecondary) },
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
            LazyColumn(verticalArrangement = Arrangement.spacedBy(10.dp)) {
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
                            Icon(if (file.isDir) Icons.Rounded.Folder else Icons.Rounded.Movie, null, tint = if (focused) TvCinema.OnFocusWhite else TvCinema.AccentWarm)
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
private fun TvSettingsStage(vm: TvViewModel) {
    val lanInfo by vm.lanPushInfo.collectAsState()
    val lanStatus by vm.lanPushStatus.collectAsState()
    val cacheCount by vm.cacheCount.collectAsState()
    val sub by vm.subscription.collectAsState()
    val liveSources by vm.liveSources.collectAsState()
    var confirmClearCache by remember { mutableStateOf(false) }

    DisposableEffect(Unit) {
        if (lanInfo == null) vm.startLanConfigPush()
        onDispose { vm.stopLanConfigPush() }
    }

    Row(
        modifier = Modifier.fillMaxSize().padding(horizontal = 44.dp, vertical = 10.dp),
        horizontalArrangement = Arrangement.spacedBy(28.dp),
    ) {
        // Left: Crisp Zero-Typing Phone QR Push Card
        Column(
            modifier = Modifier
                .weight(1.1f)
                .fillMaxHeight()
                .clip(RoundedCornerShape(22.dp))
                .background(Color(0xD811131B))
                .border(1.dp, TvCinema.GlassBorder, RoundedCornerShape(22.dp))
                .padding(28.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center,
        ) {
            Text("手机扫码 · 一键配源", color = TvCinema.TextPrimary, fontSize = 24.sp, fontWeight = FontWeight.Bold)
            Spacer(Modifier.height(6.dp))
            Text("告别遥控器打字，扫码直接发送点播源、直播源与网盘 Cookie", color = TvCinema.TextMuted, fontSize = 13.5.sp)
            Spacer(Modifier.height(20.dp))
            if (lanInfo != null) {
                val qrBmp = remember(lanInfo!!.url) { QrCodeBitmap.generate(lanInfo!!.url, 520) }
                if (qrBmp != null) {
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(18.dp))
                            .background(Color.White)
                            .padding(14.dp),
                    ) {
                        Image(
                            bitmap = qrBmp.asImageBitmap(),
                            contentDescription = "LAN QR",
                            modifier = Modifier.size(204.dp),
                        )
                    }
                }
                Spacer(Modifier.height(16.dp))
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(999.dp))
                        .background(TvCinema.GlassSubtle)
                        .border(0.75.dp, TvCinema.GlassBorder, RoundedCornerShape(999.dp))
                        .padding(horizontal = 18.dp, vertical = 8.dp),
                ) {
                    Text(
                        text = lanInfo!!.url,
                        color = TvCinema.TextPrimary,
                        fontFamily = FontFamily.Monospace,
                        fontSize = 15.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            } else {
                CircularProgressIndicator(color = TvCinema.FocusWhite)
            }
            Spacer(Modifier.height(14.dp))
            Text(lanStatus, color = TvCinema.Success, fontSize = 13.sp, maxLines = 2)
        }

        // Right: Clean Status & System Controls
        Column(
            modifier = Modifier.weight(1f).fillMaxHeight(),
            verticalArrangement = Arrangement.spacedBy(14.dp),
        ) {
            TvInfoGlassCard(
                label = "当前点播订阅源",
                value = sub?.let { "${it.sourceUrl}（${it.sites.size} 个站点）" }
                    ?: vm.repo.store.vodSubUrl.ifBlank { "未配置（使用手机扫码推送）" },
            )
            TvInfoGlassCard(
                label = "当前电视直播源（独立配置）",
                value = if (liveSources.isNotEmpty()) {
                    "已就绪 ${liveSources.size} 条直播路线 · ${vm.repo.store.liveSubUrl.ifBlank { "跟随点播源" }}"
                } else {
                    vm.repo.store.liveSubUrl.ifBlank { "跟随点播源或单独推送" }
                },
            )
            TvInfoGlassCard(
                label = "客户端内核信息",
                value = "地道影视 TV v${BuildConfig.VERSION_NAME} · ${Build.SUPPORTED_ABIS.firstOrNull() ?: "arm"} · Rust + Media3 纯原生",
            )

            Spacer(Modifier.height(4.dp))

            TvFocusCard(
                onClick = { vm.checkAppUpdate(silent = false) },
                invertOnFocus = true,
                cornerRadius = 14.dp,
                modifier = Modifier.fillMaxWidth(),
            ) { focused ->
                Row(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 16.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(Icons.Rounded.SystemUpdate, null, tint = if (focused) TvCinema.OnFocusWhite else TvCinema.TextPrimary)
                    Spacer(Modifier.width(12.dp))
                    Text("检查新版本更新", color = if (focused) TvCinema.OnFocusWhite else TvCinema.TextPrimary, fontSize = 16.sp, fontWeight = FontWeight.Medium)
                }
            }

            TvFocusCard(
                onClick = { confirmClearCache = true },
                invertOnFocus = true,
                cornerRadius = 14.dp,
                modifier = Modifier.fillMaxWidth(),
            ) { focused ->
                Row(
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 16.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(Icons.Rounded.DeleteOutline, null, tint = if (focused) TvCinema.OnFocusWhite else TvCinema.Danger)
                    Spacer(Modifier.width(12.dp))
                    Text("清空本地页面缓存（已缓存 $cacheCount 项）", color = if (focused) TvCinema.OnFocusWhite else TvCinema.Danger, fontSize = 16.sp, fontWeight = FontWeight.Medium)
                }
            }
        }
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

@Composable
private fun TvInfoGlassCard(label: String, value: String) {
    Column(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(16.dp))
            .background(Color(0xC811131B))
            .border(0.75.dp, TvCinema.GlassBorder, RoundedCornerShape(16.dp))
            .padding(horizontal = 20.dp, vertical = 14.dp),
    ) {
        Text(label, color = TvCinema.TextMuted, fontSize = 12.5.sp)
        Spacer(Modifier.height(4.dp))
        Text(value, color = TvCinema.TextPrimary, fontSize = 14.5.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}
