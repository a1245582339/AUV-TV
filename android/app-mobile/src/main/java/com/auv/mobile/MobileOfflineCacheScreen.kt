package com.auv.mobile

import android.graphics.BitmapFactory
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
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
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.OpenInNew
import androidx.compose.material.icons.automirrored.rounded.SpeakerNotes
import androidx.compose.material.icons.rounded.CheckBox
import androidx.compose.material.icons.rounded.CheckBoxOutlineBlank
import androidx.compose.material.icons.rounded.CheckCircle
import androidx.compose.material.icons.rounded.DeleteOutline
import androidx.compose.material.icons.rounded.DownloadDone
import androidx.compose.material.icons.rounded.DownloadForOffline
import androidx.compose.material.icons.rounded.ErrorOutline
import androidx.compose.material.icons.rounded.ExpandLess
import androidx.compose.material.icons.rounded.ExpandMore
import androidx.compose.material.icons.rounded.FolderOff
import androidx.compose.material.icons.rounded.Pause
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Storage
import androidx.compose.material.icons.rounded.Wifi
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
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
 * Bilibili-style Episode Cache Picker bottom sheet rendered inside [MobilePlayerScreen].
 */
@Composable
internal fun MobileCachePickerSheetContent(
    vm: MobileViewModel,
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
    val activeQueueCount = remember(entries) { entries.count { it.isActive } }

    var includeDanmaku by remember { mutableStateOf(true) }
    val selectedIndices = remember(detail.vodId, lineIndex) { mutableStateMapOf<Int, Boolean>() }

    // Pre-select the current episode if not already cached/downloading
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
    val allSelectablePicked = selectableIndices.isNotEmpty() && selectedList.size == selectableIndices.size

    Column(modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    "选择要缓存的剧集",
                    color = CinemaTheme.TextPrimary,
                    fontWeight = FontWeight.Bold,
                    fontSize = 15.5.sp,
                )
                Spacer(Modifier.height(2.dp))
                Text(
                    "${line?.name.orEmpty().ifBlank { "当前线路" }} · 手机可用 ${OfflineCacheFormatting.formatBytes(availBytes)}",
                    color = CinemaTheme.TextMuted,
                    fontSize = 11.5.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            Spacer(Modifier.width(8.dp))
            Row(
                modifier = Modifier
                    .clip(RoundedCornerShape(999.dp))
                    .frostedGlass(RoundedCornerShape(999.dp))
                    .clickable {
                        onDismiss()
                        onOpenCacheManager()
                    }
                    .padding(horizontal = 10.dp, vertical = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(Icons.Rounded.DownloadForOffline, null, tint = CinemaTheme.AccentCyan, modifier = Modifier.size(15.dp))
                Spacer(Modifier.width(4.dp))
                Text(
                    if (activeQueueCount > 0) "缓存管理 ($activeQueueCount)" else "缓存管理",
                    color = CinemaTheme.TextPrimary,
                    fontSize = 11.5.sp,
                    fontWeight = FontWeight.Medium,
                )
            }
        }

        Spacer(Modifier.height(10.dp))

        Row(
            modifier = Modifier
                .fillMaxWidth()
                .frostedGlass(RoundedCornerShape(12.dp))
                .padding(horizontal = 12.dp, vertical = 6.dp),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.AutoMirrored.Rounded.SpeakerNotes, null, tint = CinemaTheme.AccentCyan, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(8.dp))
                Column {
                    Text("同时缓存弹幕", color = CinemaTheme.TextPrimary, fontSize = 13.sp, fontWeight = FontWeight.Medium)
                    Text("离线播放时也可开启弹幕观看", color = CinemaTheme.TextMuted, fontSize = 11.sp)
                }
            }
            Switch(
                checked = includeDanmaku,
                onCheckedChange = { includeDanmaku = it },
                colors = SwitchDefaults.colors(
                    checkedThumbColor = CinemaTheme.BgCanvas,
                    checkedTrackColor = CinemaTheme.AccentCyan,
                    uncheckedThumbColor = CinemaTheme.TextMuted,
                    uncheckedTrackColor = CinemaTheme.GlassElevated,
                    uncheckedBorderColor = CinemaTheme.GlassBorder,
                ),
            )
        }

        Spacer(Modifier.height(10.dp))

        LazyColumn(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 160.dp, max = 300.dp),
            verticalArrangement = Arrangement.spacedBy(7.dp),
        ) {
            itemsIndexed(episodes) { idx, ep ->
                val existing = existingByUrl[ep.url]
                val status = existing?.status
                val isCompleted = status == OfflineCacheStatus.COMPLETED
                val isActive = existing?.isActive == true
                val canSelect = !isCompleted && !isActive && ep.url.isNotBlank()
                val checked = selectedIndices[idx] == true && canSelect
                val rowBgMod = when {
                    checked -> Modifier.cyanSelectedGlass(RoundedCornerShape(11.dp))
                    else -> Modifier.frostedGlass(RoundedCornerShape(11.dp))
                }
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .then(rowBgMod)
                        .clickable(enabled = canSelect) {
                            selectedIndices[idx] = !checked
                        }
                        .padding(horizontal = 12.dp, vertical = 10.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        modifier = Modifier.weight(1f),
                    ) {
                        when {
                            isCompleted -> Icon(
                                Icons.Rounded.CheckCircle,
                                contentDescription = "已缓存",
                                tint = CinemaTheme.Success,
                                modifier = Modifier.size(18.dp),
                            )
                            isActive -> Icon(
                                Icons.Rounded.DownloadForOffline,
                                contentDescription = "缓存中",
                                tint = CinemaTheme.AccentCyan,
                                modifier = Modifier.size(18.dp),
                            )
                            checked -> Icon(
                                Icons.Rounded.CheckBox,
                                contentDescription = "已选中",
                                tint = CinemaTheme.AccentCyan,
                                modifier = Modifier.size(18.dp),
                            )
                            else -> Icon(
                                Icons.Rounded.CheckBoxOutlineBlank,
                                contentDescription = "未选中",
                                tint = CinemaTheme.TextMuted,
                                modifier = Modifier.size(18.dp),
                            )
                        }
                        Spacer(Modifier.width(10.dp))
                        Column(modifier = Modifier.weight(1f)) {
                            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                Text(
                                    ep.name,
                                    color = if (checked || isCompleted) CinemaTheme.TextPrimary else CinemaTheme.TextSecondary,
                                    fontSize = 13.5.sp,
                                    fontWeight = if (checked || idx == currentEpisodeIndex) FontWeight.SemiBold else FontWeight.Normal,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                    modifier = Modifier.weight(1f, fill = false),
                                )
                                if (idx == currentEpisodeIndex) {
                                    Text(
                                        "当前",
                                        color = CinemaTheme.WarmBadgeText,
                                        fontSize = 10.sp,
                                        fontWeight = FontWeight.Bold,
                                        modifier = Modifier
                                            .clip(RoundedCornerShape(4.dp))
                                            .background(CinemaTheme.WarmBadgeBg)
                                            .padding(horizontal = 5.dp, vertical = 1.dp),
                                    )
                                }
                            }
                            ep.subLabel?.takeIf { it.isNotBlank() }?.let { sub ->
                                Text(sub, color = CinemaTheme.TextMuted, fontSize = 11.sp, maxLines = 1)
                            }
                        }
                    }
                    Spacer(Modifier.width(8.dp))
                    val badgeText = when (status) {
                        OfflineCacheStatus.COMPLETED -> "已缓存"
                        OfflineCacheStatus.DOWNLOADING -> "${(existing.progressFraction * 100).toInt()}%"
                        OfflineCacheStatus.RESOLVING -> "解析中"
                        OfflineCacheStatus.QUEUED -> "排队中"
                        OfflineCacheStatus.PAUSED -> "已暂停 · 点选继续"
                        OfflineCacheStatus.FAILED -> "失败 · 点选重试"
                        null -> ""
                    }
                    if (badgeText.isNotEmpty()) {
                        val badgeColor = when (status) {
                            OfflineCacheStatus.COMPLETED -> CinemaTheme.Success
                            OfflineCacheStatus.FAILED -> CinemaTheme.Danger
                            OfflineCacheStatus.PAUSED -> CinemaTheme.WarmBadgeText
                            else -> CinemaTheme.AccentCyan
                        }
                        Text(
                            badgeText,
                            color = badgeColor,
                            fontSize = 11.sp,
                            fontWeight = FontWeight.SemiBold,
                            maxLines = 1,
                        )
                    }
                }
            }
        }

        Spacer(Modifier.height(12.dp))

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                modifier = Modifier
                    .clip(RoundedCornerShape(999.dp))
                    .frostedGlass(RoundedCornerShape(999.dp))
                    .clickable(enabled = selectableIndices.isNotEmpty()) {
                        if (allSelectablePicked) {
                            selectedIndices.clear()
                        } else {
                            selectableIndices.forEach { selectedIndices[it] = true }
                        }
                    }
                    .padding(horizontal = 14.dp, vertical = 10.dp),
            ) {
                Text(
                    if (allSelectablePicked) "取消全选" else "全选未缓存",
                    color = if (selectableIndices.isEmpty()) CinemaTheme.TextMuted else CinemaTheme.TextPrimary,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Medium,
                )
            }

            Box(
                modifier = Modifier
                    .weight(1f)
                    .clip(RoundedCornerShape(999.dp))
                    .background(
                        if (selectedList.isNotEmpty()) CinemaTheme.PrimaryCtaBrush
                        else androidx.compose.ui.graphics.SolidColor(CinemaTheme.GlassElevated),
                    )
                    .clickable(enabled = selectedList.isNotEmpty()) {
                        vm.enqueueOfflineCache(
                            detail = detail,
                            lineIndex = lineIndex,
                            episodeIndices = selectedList,
                            includeDanmaku = includeDanmaku,
                        )
                        onDismiss()
                    }
                    .padding(vertical = 10.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    if (selectedList.isNotEmpty()) "开始缓存 (${selectedList.size} 集)" else "请选择要缓存的剧集",
                    color = if (selectedList.isNotEmpty()) CinemaTheme.PureWhite else CinemaTheme.TextMuted,
                    fontSize = 13.5.sp,
                    fontWeight = FontWeight.Bold,
                )
            }
        }
    }
}

/**
 * Full-screen Offline Cache Manager reachable from Settings -> 缓存管理 or Player Cache Picker.
 * Works 100% offline: displays local decrypted covers, series-grouped cached episodes, active
 * download queue, Wi-Fi-only switch, free space indicator, and batch delete with reclaimed size.
 */
@Composable
fun MobileOfflineCacheScreen(
    vm: MobileViewModel,
    onBack: () -> Unit,
) {
    val entries by vm.offlineCacheEntries.collectAsState()
    val vaultUsedBytes by vm.offlineVaultUsedBytes.collectAsState()
    val deviceAvailBytes by vm.offlineDeviceAvailableBytes.collectAsState()
    val wifiOnly by vm.offlineWifiOnly.collectAsState()

    val activeQueue = remember(entries) {
        entries
            .filter { it.status != OfflineCacheStatus.COMPLETED }
            .sortedBy { it.createdAtMs }
    }
    val completedSeriesGroups = remember(entries) {
        OfflineCacheFormatting.groupEntriesBySeries(entries).filter { it.completedEpisodes.isNotEmpty() }
    }

    var editMode by remember { mutableStateOf(false) }
    val selectedDeleteIds = remember { mutableStateMapOf<String, Boolean>() }
    val expandedSeries = remember { mutableStateMapOf<String, Boolean>() }
    var pendingDeleteIds by remember { mutableStateOf<Set<String>?>(null) }

    BackHandler {
        if (editMode) {
            editMode = false
            selectedDeleteIds.clear()
        } else {
            onBack()
        }
    }

    val allIds = remember(entries) { entries.map { it.entryId } }
    val selectedIdsSet = selectedDeleteIds.filterValues { it }.keys.filter { it in allIds }.toSet()
    val selectedBytes = remember(entries, selectedIdsSet) {
        entries.filter { it.entryId in selectedIdsSet }
            .sumOf { maxOf(it.downloadedBytes, if (it.isCompleted) it.totalBytes else 0L) }
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .cinemaAmbientCanvas()
            .statusBarsPadding()
            .navigationBarsPadding(),
    ) {
        // Top Header Bar
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 8.dp, vertical = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClick = {
                    if (editMode) {
                        editMode = false
                        selectedDeleteIds.clear()
                    } else {
                        onBack()
                    }
                }) {
                    Icon(Icons.AutoMirrored.Rounded.ArrowBack, "返回", tint = CinemaTheme.TextPrimary)
                }
                Text(
                    "缓存管理",
                    color = CinemaTheme.TextPrimary,
                    fontSize = 18.sp,
                    fontWeight = FontWeight.Bold,
                )
            }
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                modifier = Modifier.padding(end = 8.dp),
            ) {
                Row(
                    modifier = Modifier
                        .clip(RoundedCornerShape(999.dp))
                        .then(
                            if (wifiOnly) Modifier.cyanSelectedGlass(RoundedCornerShape(999.dp))
                            else Modifier.frostedGlass(RoundedCornerShape(999.dp)),
                        )
                        .clickable { vm.setOfflineWifiOnly(!wifiOnly) }
                        .padding(horizontal = 10.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(
                        Icons.Rounded.Wifi,
                        null,
                        tint = if (wifiOnly) CinemaTheme.AccentCyan else CinemaTheme.TextMuted,
                        modifier = Modifier.size(14.dp),
                    )
                    Spacer(Modifier.width(4.dp))
                    Text(
                        "仅 Wi-Fi",
                        color = if (wifiOnly) CinemaTheme.AccentCyan else CinemaTheme.TextSecondary,
                        fontSize = 11.5.sp,
                        fontWeight = FontWeight.Medium,
                    )
                }
                if (entries.isNotEmpty()) {
                    Text(
                        if (editMode) "完成" else "编辑",
                        color = if (editMode) CinemaTheme.AccentCyan else CinemaTheme.TextPrimary,
                        fontSize = 13.5.sp,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .frostedGlass(RoundedCornerShape(999.dp))
                            .clickable {
                                editMode = !editMode
                                if (!editMode) selectedDeleteIds.clear()
                            }
                            .padding(horizontal = 12.dp, vertical = 6.dp),
                    )
                }
            }
        }

        // Storage Summary Banner
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 4.dp)
                .frostedGlass(RoundedCornerShape(14.dp))
                .padding(horizontal = 14.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Rounded.Storage, null, tint = CinemaTheme.AccentCyan, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(8.dp))
                Column {
                    Text(
                        "已缓存占用 ${OfflineCacheFormatting.formatBytes(vaultUsedBytes)}",
                        color = CinemaTheme.TextPrimary,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Text(
                        "手机剩余空间 ${OfflineCacheFormatting.formatBytes(deviceAvailBytes)} · 加密保存仅本应用可播",
                        color = CinemaTheme.TextMuted,
                        fontSize = 11.sp,
                    )
                }
            }
        }

        if (entries.isEmpty()) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f),
                contentAlignment = Alignment.Center,
            ) {
                Column(
                    horizontalAlignment = Alignment.CenterHorizontally,
                    modifier = Modifier.padding(horizontal = 36.dp),
                ) {
                    Icon(
                        Icons.Rounded.FolderOff,
                        contentDescription = null,
                        tint = CinemaTheme.TextMuted,
                        modifier = Modifier.size(52.dp),
                    )
                    Spacer(Modifier.height(14.dp))
                    Text(
                        "还没有离线缓存视频",
                        color = CinemaTheme.TextPrimary,
                        fontSize = 16.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Spacer(Modifier.height(6.dp))
                    Text(
                        "在播放页点击「缓存」按钮选择剧集即可加密保存到本机，无网时也能随时观看并开启弹幕。",
                        color = CinemaTheme.TextMuted,
                        fontSize = 12.5.sp,
                        lineHeight = 19.sp,
                    )
                }
            }
        } else {
            LazyColumn(
                modifier = Modifier
                    .fillMaxWidth()
                    .weight(1f),
                contentPadding = PaddingValues(horizontal = 16.dp, vertical = 10.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                if (activeQueue.isNotEmpty()) {
                    item(key = "queue_header") {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Text(
                                "正在缓存 (${activeQueue.size})",
                                color = CinemaTheme.TextSecondary,
                                fontSize = 13.sp,
                                fontWeight = FontWeight.SemiBold,
                            )
                            val hasRunning = activeQueue.any { it.isActive }
                            Text(
                                if (hasRunning) "全部暂停" else "全部开始",
                                color = CinemaTheme.AccentCyan,
                                fontSize = 12.5.sp,
                                fontWeight = FontWeight.SemiBold,
                                modifier = Modifier
                                    .clip(RoundedCornerShape(8.dp))
                                    .clickable {
                                        if (hasRunning) vm.pauseAllOfflineCaches() else vm.resumeAllOfflineCaches()
                                    }
                                    .padding(horizontal = 8.dp, vertical = 4.dp),
                            )
                        }
                    }

                    items(activeQueue, key = { "q_${it.entryId}" }) { item ->
                        MobileActiveCacheItemCard(
                            entry = item,
                            editMode = editMode,
                            selected = selectedDeleteIds[item.entryId] == true,
                            onToggleSelect = {
                                selectedDeleteIds[item.entryId] = !(selectedDeleteIds[item.entryId] == true)
                            },
                            onPause = { vm.pauseOfflineCache(item.entryId) },
                            onResume = { vm.resumeOfflineCache(item.entryId) },
                            onDelete = { pendingDeleteIds = setOf(item.entryId) },
                        )
                    }
                }

                if (completedSeriesGroups.isNotEmpty()) {
                    item(key = "completed_header") {
                        Text(
                            "已缓存剧集 (${completedSeriesGroups.size} 部)",
                            color = CinemaTheme.TextSecondary,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.SemiBold,
                            modifier = Modifier.padding(top = if (activeQueue.isNotEmpty()) 6.dp else 0.dp),
                        )
                    }

                    items(completedSeriesGroups, key = { "s_${it.seriesKey}" }) { group ->
                        val isExpanded = expandedSeries[group.seriesKey] ?: (completedSeriesGroups.size <= 2)
                        MobileCachedSeriesCard(
                            vm = vm,
                            group = group,
                            expanded = isExpanded,
                            editMode = editMode,
                            selectedIds = selectedIdsSet,
                            onToggleExpand = { expandedSeries[group.seriesKey] = !isExpanded },
                            onOpenDetail = {
                                val rep = group.completedEpisodes.firstOrNull() ?: group.activeEpisodes.firstOrNull()
                                if (rep != null) vm.openOfflineSeriesDetail(rep)
                            },
                            onPlayEpisode = { ep -> vm.openOfflineCachedEpisode(ep) },
                            onToggleSelectEpisode = { id ->
                                selectedDeleteIds[id] = !(selectedDeleteIds[id] == true)
                            },
                            onDeleteEpisode = { id -> pendingDeleteIds = setOf(id) },
                            onDeleteSeries = {
                                pendingDeleteIds = group.completedEpisodes.map { it.entryId }.toSet()
                            },
                        )
                    }
                }
            }
        }

        // Bottom Batch Action Bar in Edit Mode
        if (editMode && entries.isNotEmpty()) {
            val allSelected = selectedIdsSet.size == allIds.size && allIds.isNotEmpty()
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(CinemaTheme.DockBg)
                    .border(0.5.dp, CinemaTheme.DockDivider)
                    .padding(horizontal = 16.dp, vertical = 12.dp),
                horizontalArrangement = Arrangement.SpaceBetween,
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    modifier = Modifier
                        .clip(RoundedCornerShape(8.dp))
                        .clickable {
                            if (allSelected) {
                                selectedDeleteIds.clear()
                            } else {
                                allIds.forEach { selectedDeleteIds[it] = true }
                            }
                        }
                        .padding(horizontal = 6.dp, vertical = 4.dp),
                ) {
                    Icon(
                        if (allSelected) Icons.Rounded.CheckBox else Icons.Rounded.CheckBoxOutlineBlank,
                        null,
                        tint = if (allSelected) CinemaTheme.AccentCyan else CinemaTheme.TextMuted,
                        modifier = Modifier.size(20.dp),
                    )
                    Spacer(Modifier.width(6.dp))
                    Text("全选", color = CinemaTheme.TextPrimary, fontSize = 13.5.sp)
                }

                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(999.dp))
                        .background(if (selectedIdsSet.isNotEmpty()) CinemaTheme.Danger else CinemaTheme.GlassElevated)
                        .clickable(enabled = selectedIdsSet.isNotEmpty()) {
                            pendingDeleteIds = selectedIdsSet
                        }
                        .padding(horizontal = 18.dp, vertical = 9.dp),
                ) {
                    Text(
                        if (selectedIdsSet.isNotEmpty()) {
                            "删除 (${selectedIdsSet.size} · ${OfflineCacheFormatting.formatBytes(selectedBytes)})"
                        } else {
                            "删除所选"
                        },
                        color = if (selectedIdsSet.isNotEmpty()) CinemaTheme.PureWhite else CinemaTheme.TextMuted,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.Bold,
                    )
                }
            }
        }
    }

    pendingDeleteIds?.let { ids ->
        val reclaimBytes = entries.filter { it.entryId in ids }
            .sumOf { maxOf(it.downloadedBytes, if (it.isCompleted) it.totalBytes else 0L) }
        AlertDialog(
            onDismissRequest = { pendingDeleteIds = null },
            containerColor = CinemaTheme.SurfacePanel,
            shape = RoundedCornerShape(22.dp),
            title = {
                Text("删除离线缓存？", color = CinemaTheme.TextPrimary, fontWeight = FontWeight.Bold)
            },
            text = {
                Text(
                    "将删除 ${ids.size} 个离线视频及对应弹幕缓存，预计释放 ${OfflineCacheFormatting.formatBytes(reclaimBytes)} 空间。",
                    color = CinemaTheme.TextSecondary,
                    fontSize = 13.5.sp,
                )
            },
            confirmButton = {
                TextButton(onClick = {
                    vm.deleteOfflineCacheEntries(ids)
                    ids.forEach { selectedDeleteIds.remove(it) }
                    pendingDeleteIds = null
                    if (vm.offlineCacheEntries.value.isEmpty()) editMode = false
                }) {
                    Text("确认删除", color = CinemaTheme.Danger, fontWeight = FontWeight.Bold)
                }
            },
            dismissButton = {
                TextButton(onClick = { pendingDeleteIds = null }) {
                    Text("取消", color = CinemaTheme.TextSecondary)
                }
            },
        )
    }
}

@Composable
private fun MobileActiveCacheItemCard(
    entry: OfflineCacheEntry,
    editMode: Boolean,
    selected: Boolean,
    onToggleSelect: () -> Unit,
    onPause: () -> Unit,
    onResume: () -> Unit,
    onDelete: () -> Unit,
) {
    val pct = (entry.progressFraction * 100).toInt().coerceIn(0, 100)
    val speedStr = OfflineCacheFormatting.formatSpeed(entry.speedBps)
    val statusText = when (entry.status) {
        OfflineCacheStatus.QUEUED -> "排队等待中"
        OfflineCacheStatus.RESOLVING -> "正在解析播放地址..."
        OfflineCacheStatus.DOWNLOADING -> {
            val bytesText = if (entry.totalBytes > 0L) {
                "${OfflineCacheFormatting.formatBytes(entry.downloadedBytes)} / ${OfflineCacheFormatting.formatBytes(entry.totalBytes)}"
            } else {
                OfflineCacheFormatting.formatBytes(entry.downloadedBytes)
            }
            listOfNotNull("缓存中 $pct%", speedStr.takeIf { it.isNotEmpty() }, bytesText).joinToString(" · ")
        }
        OfflineCacheStatus.PAUSED -> entry.errorMessage?.takeIf { it.isNotBlank() } ?: "已暂停 ($pct%)"
        OfflineCacheStatus.FAILED -> entry.errorMessage?.takeIf { it.isNotBlank() } ?: "缓存失败，点击重试"
        OfflineCacheStatus.COMPLETED -> "已完成"
    }

    Row(
        modifier = Modifier
            .fillMaxWidth()
            .then(
                if (editMode && selected) Modifier.cyanSelectedGlass(RoundedCornerShape(14.dp))
                else Modifier.frostedGlass(RoundedCornerShape(14.dp)),
            )
            .clickable {
                if (editMode) {
                    onToggleSelect()
                } else if (entry.isActive) {
                    onPause()
                } else {
                    onResume()
                }
            }
            .padding(12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (editMode) {
            Icon(
                if (selected) Icons.Rounded.CheckBox else Icons.Rounded.CheckBoxOutlineBlank,
                null,
                tint = if (selected) CinemaTheme.AccentCyan else CinemaTheme.TextMuted,
                modifier = Modifier.size(20.dp),
            )
            Spacer(Modifier.width(10.dp))
        }
        Column(modifier = Modifier.weight(1f)) {
            Text(
                "${entry.vodName} · ${entry.episodeName}",
                color = CinemaTheme.TextPrimary,
                fontSize = 13.5.sp,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Spacer(Modifier.height(6.dp))
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(4.dp)
                    .clip(RoundedCornerShape(999.dp))
                    .background(Color(0x2E94E2FF)),
            ) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth(entry.progressFraction.coerceIn(0f, 1f))
                        .fillMaxHeight()
                        .clip(RoundedCornerShape(999.dp))
                        .background(
                            if (entry.status == OfflineCacheStatus.FAILED) androidx.compose.ui.graphics.SolidColor(CinemaTheme.Danger)
                            else CinemaTheme.ProgressGradientBrush,
                        ),
                )
            }
            Spacer(Modifier.height(5.dp))
            Text(
                statusText,
                color = when (entry.status) {
                    OfflineCacheStatus.FAILED -> CinemaTheme.Danger
                    OfflineCacheStatus.DOWNLOADING -> CinemaTheme.AccentCyan
                    else -> CinemaTheme.TextMuted
                },
                fontSize = 11.sp,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
        }
        if (!editMode) {
            Spacer(Modifier.width(8.dp))
            IconButton(
                onClick = { if (entry.isActive) onPause() else onResume() },
                modifier = Modifier.size(34.dp),
            ) {
                Icon(
                    when (entry.status) {
                        OfflineCacheStatus.FAILED -> Icons.Rounded.Refresh
                        OfflineCacheStatus.PAUSED -> Icons.Rounded.PlayArrow
                        else -> Icons.Rounded.Pause
                    },
                    contentDescription = if (entry.isActive) "暂停" else "继续",
                    tint = if (entry.status == OfflineCacheStatus.FAILED) CinemaTheme.WarmBadgeText else CinemaTheme.AccentCyan,
                    modifier = Modifier.size(20.dp),
                )
            }
            IconButton(onClick = onDelete, modifier = Modifier.size(34.dp)) {
                Icon(Icons.Rounded.DeleteOutline, "删除", tint = CinemaTheme.TextMuted, modifier = Modifier.size(19.dp))
            }
        }
    }
}

@Composable
private fun MobileCachedSeriesCard(
    vm: MobileViewModel,
    group: OfflineSeriesGroup,
    expanded: Boolean,
    editMode: Boolean,
    selectedIds: Set<String>,
    onToggleExpand: () -> Unit,
    onOpenDetail: () -> Unit,
    onPlayEpisode: (OfflineCacheEntry) -> Unit,
    onToggleSelectEpisode: (String) -> Unit,
    onDeleteEpisode: (String) -> Unit,
    onDeleteSeries: () -> Unit,
) {
    var coverBitmap by remember(group.coverEntryId) { mutableStateOf<ImageBitmap?>(null) }
    LaunchedEffect(group.coverEntryId) {
        val id = group.coverEntryId ?: return@LaunchedEffect
        val decoded = withContext(Dispatchers.IO) {
            vm.loadOfflineCoverBytes(id)?.let { bytes ->
                BitmapFactory.decodeByteArray(bytes, 0, bytes.size)?.asImageBitmap()
            }
        }
        coverBitmap = decoded
    }

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .frostedGlass(RoundedCornerShape(16.dp))
            .padding(12.dp),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .clickable(onClick = onToggleExpand),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                modifier = Modifier
                    .width(58.dp)
                    .height(78.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(CinemaTheme.GlassElevated),
            ) {
                val bmp = coverBitmap
                if (bmp != null) {
                    Image(
                        bitmap = bmp,
                        contentDescription = group.vodName,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.fillMaxSize(),
                    )
                } else {
                    CinemaPosterFallbackCanvas(
                        kind = PosterFallbackKind.AUV_APP,
                        modifier = Modifier.fillMaxSize(),
                    )
                }
            }
            Spacer(Modifier.width(12.dp))
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    group.vodName,
                    color = CinemaTheme.TextPrimary,
                    fontSize = 15.sp,
                    fontWeight = FontWeight.Bold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                Spacer(Modifier.height(4.dp))
                Text(
                    "已缓存 ${group.completedEpisodes.size} 集 · ${OfflineCacheFormatting.formatBytes(group.totalBytes)}",
                    color = CinemaTheme.AccentCyan,
                    fontSize = 12.sp,
                    fontWeight = FontWeight.Medium,
                )
                Spacer(Modifier.height(3.dp))
                val subtitleLine = buildString {
                    if (group.totalDanmakuCount > 0) append("弹幕 ${group.totalDanmakuCount} 条")
                    group.lastWatchedEntry?.let { last ->
                        if (isNotEmpty()) append(" · ")
                        append("上次看到 ${last.episodeName}")
                    }
                    if (isEmpty()) append("无网可直接播放")
                }
                Text(
                    subtitleLine,
                    color = CinemaTheme.TextMuted,
                    fontSize = 11.5.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (!editMode) {
                Row(
                    modifier = Modifier
                        .clip(RoundedCornerShape(999.dp))
                        .frostedGlass(RoundedCornerShape(999.dp))
                        .clickable(onClick = onOpenDetail)
                        .padding(horizontal = 9.dp, vertical = 5.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(
                        Icons.AutoMirrored.Rounded.OpenInNew,
                        contentDescription = "剧集详情",
                        tint = CinemaTheme.AccentCyan,
                        modifier = Modifier.size(13.dp),
                    )
                    Spacer(Modifier.width(3.dp))
                    Text(
                        "详情",
                        color = CinemaTheme.TextPrimary,
                        fontSize = 11.5.sp,
                        fontWeight = FontWeight.Medium,
                    )
                }
                Spacer(Modifier.width(2.dp))
                IconButton(onClick = onDeleteSeries, modifier = Modifier.size(34.dp)) {
                    Icon(Icons.Rounded.DeleteOutline, "删除整剧缓存", tint = CinemaTheme.TextMuted, modifier = Modifier.size(19.dp))
                }
            }
            Icon(
                if (expanded) Icons.Rounded.ExpandLess else Icons.Rounded.ExpandMore,
                contentDescription = if (expanded) "收起" else "展开",
                tint = CinemaTheme.TextSecondary,
                modifier = Modifier.size(22.dp),
            )
        }

        if (expanded) {
            Spacer(Modifier.height(10.dp))
            Column(verticalArrangement = Arrangement.spacedBy(7.dp)) {
                group.completedEpisodes.forEach { ep ->
                    val isSel = ep.entryId in selectedIds
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .then(
                                if (editMode && isSel) Modifier.cyanSelectedGlass(RoundedCornerShape(11.dp))
                                else Modifier
                                    .clip(RoundedCornerShape(11.dp))
                                    .background(Color(0x66162137))
                                    .border(0.6.dp, CinemaTheme.GlassBorder, RoundedCornerShape(11.dp)),
                            )
                            .clickable {
                                if (editMode) onToggleSelectEpisode(ep.entryId)
                                else onPlayEpisode(ep)
                            }
                            .padding(horizontal = 11.dp, vertical = 9.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.weight(1f)) {
                            if (editMode) {
                                Icon(
                                    if (isSel) Icons.Rounded.CheckBox else Icons.Rounded.CheckBoxOutlineBlank,
                                    null,
                                    tint = if (isSel) CinemaTheme.AccentCyan else CinemaTheme.TextMuted,
                                    modifier = Modifier.size(19.dp),
                                )
                            } else {
                                Box(
                                    modifier = Modifier
                                        .size(26.dp)
                                        .clip(CircleShape)
                                        .background(CinemaTheme.AccentCyanSoft),
                                    contentAlignment = Alignment.Center,
                                ) {
                                    Icon(
                                        Icons.Rounded.PlayArrow,
                                        "离线播放",
                                        tint = CinemaTheme.AccentCyan,
                                        modifier = Modifier.size(16.dp),
                                    )
                                }
                            }
                            Spacer(Modifier.width(10.dp))
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    ep.episodeName,
                                    color = CinemaTheme.TextPrimary,
                                    fontSize = 13.5.sp,
                                    fontWeight = FontWeight.Medium,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                                val detailParts = mutableListOf(OfflineCacheFormatting.formatBytes(ep.totalBytes))
                                ep.resolutionLabel?.takeIf { it.isNotBlank() }?.let { detailParts.add(it) }
                                if (ep.danmakuCount > 0) detailParts.add("${ep.danmakuCount} 条弹幕")
                                if (ep.lastPositionMs > 5_000L && ep.durationMs > 0L) {
                                    val watchedPct = ((ep.lastPositionMs * 100L) / ep.durationMs).coerceIn(1L, 100L)
                                    detailParts.add("已看 ${watchedPct}%")
                                }
                                Text(
                                    detailParts.joinToString(" · "),
                                    color = CinemaTheme.TextMuted,
                                    fontSize = 11.sp,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                        if (!editMode) {
                            IconButton(
                                onClick = { onDeleteEpisode(ep.entryId) },
                                modifier = Modifier.size(30.dp),
                            ) {
                                Icon(
                                    Icons.Rounded.DeleteOutline,
                                    "删除本集",
                                    tint = CinemaTheme.TextMuted,
                                    modifier = Modifier.size(17.dp),
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}
