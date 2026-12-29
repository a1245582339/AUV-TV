package com.auv.tv

import android.graphics.BitmapFactory
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Image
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
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.OpenInNew
import androidx.compose.material.icons.rounded.CheckBox
import androidx.compose.material.icons.rounded.CheckBoxOutlineBlank
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.DownloadForOffline
import androidx.compose.material.icons.rounded.FolderOff
import androidx.compose.material.icons.rounded.Pause
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Storage
import androidx.compose.material.icons.rounded.Wifi
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.auv.core.OfflineCacheEntry
import com.auv.core.OfflineCacheFormatting
import com.auv.core.OfflineCacheStatus
import com.auv.core.OfflineSeriesGroup
import com.auv.core.PosterFallbackKind
import com.auv.core.VodDetail
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * D-pad navigable Bilibili-style Episode Cache Picker drawer rendered inside [TvPlayerScreen].
 */
@Composable
internal fun TvCachePickerDrawerContent(
    vm: TvViewModel,
    detail: VodDetail,
    lineIndex: Int,
    currentEpisodeIndex: Int,
    onDismiss: () -> Unit,
    onOpenCacheManager: () -> Unit,
) {
    val entries by vm.offlineCacheEntries.collectAsState()
    val availBytes by vm.offlineDeviceAvailableBytes.collectAsState()
    val line = detail.playLines.getOrNull(lineIndex)
    val episodes = line?.episodes.orEmpty()
    val seriesKey = remember(detail.vodName, detail.siteKey, detail.vodId) {
        OfflineCacheFormatting.buildSeriesKey(detail.vodName, detail.siteKey, detail.vodId)
    }

    val existingByUrl = remember(entries, seriesKey, line?.name) {
        entries
            .filter { it.seriesKey == seriesKey && (line == null || it.lineName == line.name) }
            .associateBy { it.episodeUrl }
    }

    var includeDanmaku by remember { mutableStateOf(true) }
    val selectedIndices = remember(detail.vodId, lineIndex) { mutableStateMapOf<Int, Boolean>() }

    LaunchedEffect(detail.vodId, lineIndex, currentEpisodeIndex) {
        val curEp = episodes.getOrNull(currentEpisodeIndex)
        if (curEp != null) {
            val prev = existingByUrl[curEp.url]
            if (prev == null || prev.status == OfflineCacheStatus.PAUSED || prev.status == OfflineCacheStatus.FAILED) {
                selectedIndices[currentEpisodeIndex] = true
            }
        }
    }

    val selectableIndices = remember(episodes, existingByUrl) {
        episodes.indices.filter { idx ->
            val ep = episodes[idx]
            val prev = existingByUrl[ep.url]
            ep.url.isNotBlank() && (prev == null || prev.status == OfflineCacheStatus.PAUSED || prev.status == OfflineCacheStatus.FAILED)
        }
    }
    val selectedList = selectedIndices.filterValues { it }.keys.filter { it in selectableIndices }.sorted()
    val allSelected = selectableIndices.isNotEmpty() && selectedList.size == selectableIndices.size

    Column(modifier = Modifier.fillMaxSize()) {
        Text(
            "${line?.name.orEmpty().ifBlank { "当前线路" }} · 可用 ${OfflineCacheFormatting.formatBytes(availBytes)}",
            color = TvCinema.TextMuted,
            fontSize = 12.5.sp,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
        Spacer(Modifier.height(12.dp))

        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
            TvFocusCard(
                onClick = { includeDanmaku = !includeDanmaku },
                selected = includeDanmaku,
                cornerRadius = 10.dp,
                scaleOnFocus = 1.03f,
                modifier = Modifier.weight(1f),
            ) { focused ->
                Text(
                    if (includeDanmaku) "弹幕：同时缓存" else "弹幕：不缓存",
                    color = if (focused || includeDanmaku) TvCinema.AccentCyan else TvCinema.TextPrimary,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 9.dp),
                )
            }
            TvFocusCard(
                onClick = {
                    if (allSelected) selectedIndices.clear()
                    else selectableIndices.forEach { selectedIndices[it] = true }
                },
                cornerRadius = 10.dp,
                scaleOnFocus = 1.03f,
            ) { focused ->
                Text(
                    if (allSelected) "取消全选" else "全选未缓存",
                    color = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Medium,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 9.dp),
                )
            }
        }

        Spacer(Modifier.height(10.dp))

        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth()) {
            TvFocusCard(
                onClick = {
                    if (selectedList.isNotEmpty()) {
                        vm.enqueueOfflineCache(
                            detail = detail,
                            lineIndex = lineIndex,
                            episodeIndices = selectedList,
                            includeDanmaku = includeDanmaku,
                        )
                        onDismiss()
                    }
                },
                style = if (selectedList.isNotEmpty()) TvFocusStyle.PrimaryCta else TvFocusStyle.Glass,
                cornerRadius = 12.dp,
                scaleOnFocus = 1.03f,
                modifier = Modifier.weight(1f),
            ) { _ ->
                Text(
                    if (selectedList.isNotEmpty()) "开始缓存 (${selectedList.size} 集)" else "请先勾选剧集",
                    color = if (selectedList.isNotEmpty()) TvCinema.OnPrimaryCta else TvCinema.TextMuted,
                    fontSize = 14.sp,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
                )
            }
            TvFocusCard(
                onClick = {
                    onDismiss()
                    onOpenCacheManager()
                },
                cornerRadius = 12.dp,
                scaleOnFocus = 1.03f,
            ) { focused ->
                Text(
                    "缓存管理",
                    color = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                    fontSize = 13.5.sp,
                    fontWeight = FontWeight.Medium,
                    modifier = Modifier.padding(horizontal = 12.dp, vertical = 10.dp),
                )
            }
        }

        Spacer(Modifier.height(14.dp))

        LazyColumn(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            itemsIndexed(episodes) { idx, ep ->
                val existing = existingByUrl[ep.url]
                val status = existing?.status
                val isCompleted = status == OfflineCacheStatus.COMPLETED
                val isActive = existing?.isActive == true
                val canSelect = !isCompleted && !isActive && ep.url.isNotBlank()
                val checked = selectedIndices[idx] == true && canSelect

                TvFocusCard(
                    onClick = {
                        if (canSelect) selectedIndices[idx] = !checked
                    },
                    selected = checked || isCompleted,
                    cornerRadius = 11.dp,
                    scaleOnFocus = 1.02f,
                    modifier = Modifier.fillMaxWidth(),
                ) { focused ->
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(horizontal = 14.dp, vertical = 11.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.weight(1f)) {
                            Icon(
                                when {
                                    isCompleted -> Icons.Rounded.CheckCircle
                                    isActive -> Icons.Rounded.DownloadForOffline
                                    checked -> Icons.Rounded.CheckBox
                                    else -> Icons.Rounded.CheckBoxOutlineBlank
                                },
                                contentDescription = null,
                                tint = when {
                                    isCompleted -> TvCinema.Success
                                    isActive || checked || focused -> TvCinema.AccentCyan
                                    else -> TvCinema.TextMuted
                                },
                                modifier = Modifier.size(18.dp),
                            )
                            Spacer(Modifier.width(10.dp))
                            Text(
                                ep.name,
                                color = if (focused || checked) TvCinema.AccentCyan else TvCinema.TextPrimary,
                                fontSize = 14.sp,
                                fontWeight = if (checked || idx == currentEpisodeIndex) FontWeight.Bold else FontWeight.Normal,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        val statusTag = when (status) {
                            OfflineCacheStatus.COMPLETED -> "已缓存"
                            OfflineCacheStatus.DOWNLOADING -> "${(existing.progressFraction * 100).toInt()}%"
                            OfflineCacheStatus.RESOLVING -> "解析中"
                            OfflineCacheStatus.QUEUED -> "排队中"
                            OfflineCacheStatus.PAUSED -> "暂停"
                            OfflineCacheStatus.FAILED -> "失败"
                            null -> if (idx == currentEpisodeIndex) "当前" else ""
                        }
                        if (statusTag.isNotEmpty()) {
                            Spacer(Modifier.width(8.dp))
                            Text(
                                statusTag,
                                color = when (status) {
                                    OfflineCacheStatus.COMPLETED -> TvCinema.Success
                                    OfflineCacheStatus.FAILED -> TvCinema.Danger
                                    null -> TvCinema.WarmBadgeText
                                    else -> TvCinema.AccentCyan
                                },
                                fontSize = 12.sp,
                                fontWeight = FontWeight.SemiBold,
                            )
                        }
                    }
                }
            }
        }
    }
}

/**
 * 10ft D-pad navigable Offline Cache Manager for Android TV.
 * Two-column layout for cached series + active download queue strip at top.
 */
@Composable
fun TvOfflineCacheStage(
    vm: TvViewModel,
    onBack: () -> Unit,
) {
    val entries by vm.offlineCacheEntries.collectAsState()
    val vaultUsedBytes by vm.offlineVaultUsedBytes.collectAsState()
    val deviceAvailBytes by vm.offlineDeviceAvailableBytes.collectAsState()
    val wifiOnly by vm.offlineWifiOnly.collectAsState()

    val activeQueue = remember(entries) {
        entries.filter { it.status != OfflineCacheStatus.COMPLETED }.sortedBy { it.createdAtMs }
    }
    val completedGroups = remember(entries) {
        OfflineCacheFormatting.groupEntriesBySeries(entries).filter { it.completedEpisodes.isNotEmpty() }
    }

    var selectedSeriesKey by remember { mutableStateOf<String?>(null) }
    val activeGroup = remember(completedGroups, selectedSeriesKey) {
        completedGroups.firstOrNull { it.seriesKey == selectedSeriesKey } ?: completedGroups.firstOrNull()
    }
    var pendingDeleteIds by remember { mutableStateOf<Set<String>?>(null) }

    BackHandler { onBack() }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .background(TvCinema.BgCanvas)
            .padding(horizontal = 36.dp, vertical = 24.dp),
    ) {
        // Header row
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                TvFocusCard(onClick = onBack, cornerRadius = 999.dp) { focused ->
                    Row(
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 9.dp),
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
                Column {
                    Text("离线缓存管理", color = TvCinema.TextPrimary, fontSize = 24.sp, fontWeight = FontWeight.Bold)
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Icon(Icons.Rounded.Storage, null, tint = TvCinema.AccentCyan, modifier = Modifier.size(15.dp))
                        Text(
                            "已缓存 ${OfflineCacheFormatting.formatBytes(vaultUsedBytes)} · 剩余可用 ${OfflineCacheFormatting.formatBytes(deviceAvailBytes)} · 仅本应用可播",
                            color = TvCinema.TextMuted,
                            fontSize = 13.sp,
                        )
                    }
                }
            }

            Row(horizontalArrangement = Arrangement.spacedBy(10.dp), verticalAlignment = Alignment.CenterVertically) {
                TvFocusCard(
                    onClick = { vm.setOfflineWifiOnly(!wifiOnly) },
                    selected = wifiOnly,
                    cornerRadius = 999.dp,
                ) { focused ->
                    Row(
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 9.dp),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Icon(
                            Icons.Rounded.Wifi,
                            null,
                            tint = if (wifiOnly || focused) TvCinema.AccentCyan else TvCinema.TextMuted,
                            modifier = Modifier.size(16.dp),
                        )
                        Spacer(Modifier.width(6.dp))
                        Text(
                            if (wifiOnly) "仅 Wi-Fi：开" else "仅 Wi-Fi：关",
                            color = if (wifiOnly || focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                            fontSize = 13.5.sp,
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                }
                if (activeQueue.isNotEmpty()) {
                    val hasRunning = activeQueue.any { it.isActive }
                    TvFocusCard(
                        onClick = { if (hasRunning) vm.pauseAllOfflineCaches() else vm.resumeAllOfflineCaches() },
                        cornerRadius = 999.dp,
                    ) { focused ->
                        Text(
                            if (hasRunning) "全部暂停" else "全部继续",
                            color = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                            fontSize = 13.5.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.padding(horizontal = 16.dp, vertical = 9.dp),
                        )
                    }
                }
            }
        }

        Spacer(Modifier.height(18.dp))

        if (entries.isEmpty()) {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Icon(Icons.Rounded.FolderOff, null, tint = TvCinema.TextMuted, modifier = Modifier.size(56.dp))
                    Spacer(Modifier.height(14.dp))
                    Text("还没有离线缓存视频", color = TvCinema.TextPrimary, fontSize = 20.sp, fontWeight = FontWeight.Bold)
                    Spacer(Modifier.height(6.dp))
                    Text(
                        "播放时按遥控器上键打开「播放设置 → 缓存剧集」，即可离线保存到本机，无网也能随时看。",
                        color = TvCinema.TextMuted,
                        fontSize = 14.sp,
                    )
                }
            }
        } else {
            if (activeQueue.isNotEmpty()) {
                Text("正在缓存 (${activeQueue.size})", color = TvCinema.TextSecondary, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                Spacer(Modifier.height(8.dp))
                LazyColumn(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height((activeQueue.size.coerceAtMost(2) * 76).dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    items(activeQueue, key = { "tvq_${it.entryId}" }) { item ->
                        val pct = (item.progressFraction * 100).toInt().coerceIn(0, 100)
                        val spd = OfflineCacheFormatting.formatSpeed(item.speedBps)
                        Row(
                            modifier = Modifier
                                .fillMaxWidth()
                                .tvFrostedGlass(RoundedCornerShape(14.dp))
                                .padding(horizontal = 16.dp, vertical = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(12.dp),
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    "${item.vodName} · ${item.episodeName}",
                                    color = TvCinema.TextPrimary,
                                    fontSize = 14.5.sp,
                                    fontWeight = FontWeight.SemiBold,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                Spacer(Modifier.height(5.dp))
                                Box(
                                    modifier = Modifier
                                        .fillMaxWidth()
                                        .height(4.dp)
                                        .clip(RoundedCornerShape(999.dp))
                                        .background(Color(0x2E94E2FF)),
                                ) {
                                    Box(
                                        modifier = Modifier
                                            .fillMaxWidth(item.progressFraction.coerceIn(0f, 1f))
                                            .fillMaxHeight()
                                            .clip(RoundedCornerShape(999.dp))
                                            .background(
                                                if (item.status == OfflineCacheStatus.FAILED) SolidColor(TvCinema.Danger)
                                                else TvCinema.ProgressStreamBrush,
                                            ),
                                    )
                                }
                                Spacer(Modifier.height(4.dp))
                                Text(
                                    when (item.status) {
                                        OfflineCacheStatus.QUEUED -> "排队等待中"
                                        OfflineCacheStatus.RESOLVING -> "解析播放流..."
                                        OfflineCacheStatus.DOWNLOADING -> listOfNotNull("缓存中 $pct%", spd.takeIf { it.isNotEmpty() }).joinToString(" · ")
                                        OfflineCacheStatus.PAUSED -> item.errorMessage?.takeIf { it.isNotBlank() } ?: "已暂停 ($pct%)"
                                        OfflineCacheStatus.FAILED -> item.errorMessage?.takeIf { it.isNotBlank() } ?: "缓存失败"
                                        OfflineCacheStatus.COMPLETED -> "已完成"
                                    },
                                    color = if (item.status == OfflineCacheStatus.FAILED) TvCinema.Danger else TvCinema.AccentCyan,
                                    fontSize = 12.sp,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                            TvFocusCard(
                                onClick = { if (item.isActive) vm.pauseOfflineCache(item.entryId) else vm.resumeOfflineCache(item.entryId) },
                                cornerRadius = 10.dp,
                            ) { focused ->
                                Row(
                                    modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Icon(
                                        when (item.status) {
                                            OfflineCacheStatus.FAILED -> Icons.Rounded.Refresh
                                            OfflineCacheStatus.PAUSED -> Icons.Rounded.PlayArrow
                                            else -> Icons.Rounded.Pause
                                        },
                                        null,
                                        tint = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                                        modifier = Modifier.size(16.dp),
                                    )
                                    Spacer(Modifier.width(4.dp))
                                    Text(
                                        when (item.status) {
                                            OfflineCacheStatus.FAILED -> "重试"
                                            OfflineCacheStatus.PAUSED -> "继续"
                                            else -> "暂停"
                                        },
                                        color = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                                        fontSize = 13.sp,
                                    )
                                }
                            }
                            TvFocusCard(
                                onClick = { pendingDeleteIds = setOf(item.entryId) },
                                cornerRadius = 10.dp,
                            ) { focused ->
                                Text(
                                    "删除",
                                    color = if (focused) TvCinema.TextPrimary else TvCinema.Danger,
                                    fontSize = 13.sp,
                                    modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
                                )
                            }
                        }
                    }
                }
                Spacer(Modifier.height(16.dp))
            }

            if (completedGroups.isNotEmpty()) {
                Row(
                    modifier = Modifier.fillMaxWidth().weight(1f),
                    horizontalArrangement = Arrangement.spacedBy(20.dp),
                ) {
                    // Left column: Cached series list
                    Column(modifier = Modifier.weight(0.42f).fillMaxHeight()) {
                        Text("已缓存剧集 (${completedGroups.size})", color = TvCinema.TextSecondary, fontSize = 14.sp, fontWeight = FontWeight.SemiBold)
                        Spacer(Modifier.height(10.dp))
                        LazyColumn(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                            items(completedGroups, key = { "tvs_${it.seriesKey}" }) { group ->
                                TvCachedSeriesListCard(
                                    vm = vm,
                                    group = group,
                                    selected = group.seriesKey == activeGroup?.seriesKey,
                                    onSelect = { selectedSeriesKey = group.seriesKey },
                                )
                            }
                        }
                    }

                    // Right column: Episodes of selected series
                    Column(modifier = Modifier.weight(0.58f).fillMaxHeight()) {
                        val grp = activeGroup
                        if (grp != null) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                horizontalArrangement = Arrangement.SpaceBetween,
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    "${grp.vodName} · ${grp.completedEpisodes.size} 集",
                                    color = TvCinema.TextPrimary,
                                    fontSize = 16.sp,
                                    fontWeight = FontWeight.Bold,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f),
                                )
                                Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                                    TvFocusCard(
                                        onClick = {
                                            val rep = grp.completedEpisodes.firstOrNull() ?: grp.activeEpisodes.firstOrNull()
                                            if (rep != null) vm.openOfflineSeriesDetail(rep)
                                        },
                                        cornerRadius = 10.dp,
                                    ) { focused ->
                                        Row(
                                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                        ) {
                                            Icon(Icons.AutoMirrored.Rounded.OpenInNew, null, tint = TvCinema.AccentCyan, modifier = Modifier.size(16.dp))
                                            Spacer(Modifier.width(4.dp))
                                            Text(
                                                "剧集详情",
                                                color = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                                                fontSize = 13.sp,
                                                fontWeight = FontWeight.Medium,
                                            )
                                        }
                                    }
                                    TvFocusCard(
                                        onClick = { pendingDeleteIds = grp.completedEpisodes.map { it.entryId }.toSet() },
                                        cornerRadius = 10.dp,
                                    ) { focused ->
                                        Row(
                                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 7.dp),
                                            verticalAlignment = Alignment.CenterVertically,
                                        ) {
                                            Icon(Icons.Rounded.DeleteOutline, null, tint = TvCinema.Danger, modifier = Modifier.size(16.dp))
                                            Spacer(Modifier.width(4.dp))
                                            Text(
                                                "删除整剧",
                                                color = if (focused) TvCinema.TextPrimary else TvCinema.Danger,
                                                fontSize = 13.sp,
                                            )
                                        }
                                    }
                                }
                            }
                            Spacer(Modifier.height(10.dp))
                            LazyColumn(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                                items(grp.completedEpisodes, key = { "tve_${it.entryId}" }) { ep ->
                                    Row(
                                        modifier = Modifier.fillMaxWidth(),
                                        horizontalArrangement = Arrangement.spacedBy(10.dp),
                                        verticalAlignment = Alignment.CenterVertically,
                                    ) {
                                        TvFocusCard(
                                            onClick = { vm.openOfflineCachedEpisode(ep) },
                                            cornerRadius = 12.dp,
                                            scaleOnFocus = 1.02f,
                                            modifier = Modifier.weight(1f),
                                        ) { focused ->
                                            Row(
                                                modifier = Modifier
                                                    .fillMaxWidth()
                                                    .padding(horizontal = 16.dp, vertical = 12.dp),
                                                horizontalArrangement = Arrangement.SpaceBetween,
                                                verticalAlignment = Alignment.CenterVertically,
                                            ) {
                                                Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.weight(1f)) {
                                                    Icon(
                                                        Icons.Rounded.PlayArrow,
                                                        null,
                                                        tint = if (focused) TvCinema.AccentCyan else TvCinema.TextSecondary,
                                                        modifier = Modifier.size(20.dp),
                                                    )
                                                    Spacer(Modifier.width(10.dp))
                                                    Column {
                                                        Text(
                                                            ep.episodeName,
                                                            color = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                                                            fontSize = 15.sp,
                                                            fontWeight = FontWeight.SemiBold,
                                                            maxLines = 1,
                                                            overflow = TextOverflow.Ellipsis,
                                                        )
                                                        val info = buildList {
                                                            add(OfflineCacheFormatting.formatBytes(ep.totalBytes))
                                                            ep.resolutionLabel?.takeIf { it.isNotBlank() }?.let { add(it) }
                                                            if (ep.danmakuCount > 0) add("${ep.danmakuCount} 条弹幕")
                                                            if (ep.lastPositionMs > 5_000L && ep.durationMs > 0L) {
                                                                val p = ((ep.lastPositionMs * 100L) / ep.durationMs).coerceIn(1L, 100L)
                                                                add("已看 ${p}%")
                                                            }
                                                        }.joinToString(" · ")
                                                        Text(info, color = TvCinema.TextMuted, fontSize = 12.sp)
                                                    }
                                                }
                                                Text(
                                                    "离线播放",
                                                    color = if (focused) TvCinema.AccentCyan else TvCinema.TextMuted,
                                                    fontSize = 12.5.sp,
                                                    fontWeight = FontWeight.SemiBold,
                                                )
                                            }
                                        }
                                        TvFocusCard(
                                            onClick = { pendingDeleteIds = setOf(ep.entryId) },
                                            cornerRadius = 12.dp,
                                        ) { focused ->
                                            Icon(
                                                Icons.Rounded.DeleteOutline,
                                                "删除本集",
                                                tint = if (focused) TvCinema.TextPrimary else TvCinema.Danger,
                                                modifier = Modifier.padding(14.dp).size(20.dp),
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
    }

    pendingDeleteIds?.let { ids ->
        val reclaimBytes = entries.filter { it.entryId in ids }
            .sumOf { maxOf(it.downloadedBytes, if (it.isCompleted) it.totalBytes else 0L) }
        AlertDialog(
            onDismissRequest = { pendingDeleteIds = null },
            containerColor = TvCinema.SurfaceCard,
            shape = RoundedCornerShape(20.dp),
            title = { Text("确认删除离线缓存？", color = TvCinema.TextPrimary, fontWeight = FontWeight.Bold) },
            text = {
                Text(
                    "将删除 ${ids.size} 个离线视频及弹幕缓存，预计释放 ${OfflineCacheFormatting.formatBytes(reclaimBytes)} 空间。",
                    color = TvCinema.TextSecondary,
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    vm.deleteOfflineCacheEntries(ids)
                    pendingDeleteIds = null
                }) {
                    Text("确认删除", color = TvCinema.Danger, fontWeight = FontWeight.Bold)
                }
            },
            dismissButton = {
                TextButton(onClick = { pendingDeleteIds = null }) {
                    Text("取消", color = TvCinema.TextSecondary)
                }
            },
        )
    }
}

@Composable
private fun TvCachedSeriesListCard(
    vm: TvViewModel,
    group: OfflineSeriesGroup,
    selected: Boolean,
    onSelect: () -> Unit,
) {
    var coverBitmap by remember(group.coverEntryId) { mutableStateOf<ImageBitmap?>(null) }
    LaunchedEffect(group.coverEntryId) {
        val id = group.coverEntryId ?: return@LaunchedEffect
        coverBitmap = withContext(Dispatchers.IO) {
            vm.loadOfflineCoverBytes(id)?.let { bytes ->
                BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap()
            }
        }
    }
    TvFocusCard(
        onClick = onSelect,
        selected = selected,
        cornerRadius = 14.dp,
        scaleOnFocus = 1.02f,
        modifier = Modifier.fillMaxWidth(),
    ) { focused ->
        Row(
            modifier = Modifier.fillMaxWidth().padding(12.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                modifier = Modifier
                    .width(52.dp)
                    .height(70.dp)
                    .clip(RoundedCornerShape(8.dp))
                    .background(TvCinema.PosterBg),
            ) {
                val bmp = coverBitmap
                if (bmp != null) {
                    Image(bmp, group.vodName, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
                } else {
                    TvPosterFallbackCanvas(PosterFallbackKind.AUV_APP, Modifier.fillMaxSize())
                }
            }
            Spacer(Modifier.width(12.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    group.vodName,
                    color = if (focused || selected) TvCinema.AccentCyan else TvCinema.TextPrimary,
                    fontSize = 15.sp,
                    fontWeight = FontWeight.Bold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Spacer(Modifier.height(4.dp))
                Text(
                    "${group.completedEpisodes.size} 集 · ${OfflineCacheFormatting.formatBytes(group.totalBytes)}",
                    color = TvCinema.TextSecondary,
                    fontSize = 12.5.sp,
                )
                if (group.totalDanmakuCount > 0) {
                    Text(
                        "已缓存弹幕 ${group.totalDanmakuCount} 条",
                        color = TvCinema.TextMuted,
                        fontSize = 11.5.sp,
                    )
                }
            }
        }
    }
}
