package com.auv.tv

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.QrCode2
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.auv.core.AiSmartSearchCandidate
import com.auv.core.PosterFallbackResolver
import com.auv.core.QrCodeBitmap
import com.auv.core.SearchSiteCandidatePlanner
import com.auv.core.SearchSiteFilterOption
import com.auv.core.VodItem
import uniffi.auv_core_ffi.NativeLanPushInfo

internal val TV_AI_SEARCH_EXAMPLES = listOf(
    "主角在公交车上反复经历爆炸时间循环的国产剧",
    "男主独自被困火星靠种土豆求生的硬核科幻片",
    "适合周末夜晚看的高分烧脑反转悬疑电影",
    "画面治愈、节奏温柔的高分日本动画电影",
)

@Composable
internal fun TvSearchModePills(
    selectedMode: String,
    onSelectMode: (String) -> Unit,
) {
    Row(
        horizontalArrangement = Arrangement.spacedBy(10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        TvFocusCard(
            onClick = { onSelectMode("keyword") },
            cornerRadius = 999.dp,
            scaleOnFocus = 1.05f,
            selected = selectedMode != "ai",
            idleBg = TvCinema.GlassSubtle,
        ) { focused ->
            Row(
                modifier = Modifier.padding(horizontal = 18.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Icon(
                    imageVector = Icons.Rounded.Search,
                    contentDescription = null,
                    tint = if (selectedMode != "ai" || focused) TvCinema.AccentCyan else TvCinema.TextMuted,
                    modifier = Modifier.size(16.dp),
                )
                Text(
                    text = "关键词搜索",
                    color = when {
                        selectedMode != "ai" -> TvCinema.AccentCyan
                        focused -> TvCinema.TextPrimary
                        else -> TvCinema.TextSecondary
                    },
                    fontSize = 14.sp,
                    fontWeight = if (selectedMode != "ai" || focused) FontWeight.Bold else FontWeight.Medium,
                )
            }
        }

        TvFocusCard(
            onClick = { onSelectMode("ai") },
            cornerRadius = 999.dp,
            scaleOnFocus = 1.05f,
            selected = selectedMode == "ai",
            idleBg = TvCinema.GlassSubtle,
        ) { focused ->
            Row(
                modifier = Modifier.padding(horizontal = 18.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Icon(
                    imageVector = Icons.Rounded.AutoAwesome,
                    contentDescription = null,
                    tint = if (selectedMode == "ai" || focused) TvCinema.AccentCyan else TvCinema.TextMuted,
                    modifier = Modifier.size(16.dp),
                )
                Text(
                    text = "AI 搜索",
                    color = when {
                        selectedMode == "ai" -> TvCinema.AccentCyan
                        focused -> TvCinema.TextPrimary
                        else -> TvCinema.TextSecondary
                    },
                    fontSize = 14.sp,
                    fontWeight = if (selectedMode == "ai" || focused) FontWeight.Bold else FontWeight.Medium,
                )
            }
        }
    }
}

@Composable
internal fun TvAiSearchStageSection(vm: TvViewModel) {
    val lanInfo by vm.lanAiSearchInfo.collectAsState()
    val lanStatusText by vm.lanAiSearchStatusText.collectAsState()
    val prompt by vm.aiSearchPrompt.collectAsState()
    val thinking by vm.aiSearchThinking.collectAsState()
    val vodLoading by vm.aiSearchVodLoading.collectAsState()
    val errorMsg by vm.aiSearchError.collectAsState()
    val summary by vm.aiSearchSummary.collectAsState()
    val usedModel by vm.aiSearchModel.collectAsState()
    val candidates by vm.aiSearchCandidates.collectAsState()
    val selectedCand by vm.aiSelectedCandidate.collectAsState()
    val resultsByTitle by vm.aiResultsByTitle.collectAsState()
    val siteFilter by vm.aiSearchSiteFilter.collectAsState()

    DisposableEffect(Unit) {
        vm.startLanAiSearchPush()
        onDispose {
            vm.stopLanAiSearchPush()
        }
    }

    val combinedResults = remember(candidates, resultsByTitle, selectedCand) {
        mergeTvAiResults(candidates, resultsByTitle, selectedCand)
    }
    val siteOptions = remember(combinedResults) {
        SearchSiteCandidatePlanner.computeSiteHitCounts(combinedResults)
    }
    val effectiveFilter = remember(siteFilter, siteOptions) {
        if (siteFilter == SearchSiteCandidatePlanner.ALL_SITES_KEY ||
            siteOptions.any { it.siteKey == siteFilter }
        ) {
            siteFilter
        } else {
            SearchSiteCandidatePlanner.ALL_SITES_KEY
        }
    }
    val filteredResults = remember(combinedResults, effectiveFilter) {
        SearchSiteCandidatePlanner.filterResultsBySite(combinedResults, effectiveFilter)
    }

    BackHandler(
        enabled = effectiveFilter != SearchSiteCandidatePlanner.ALL_SITES_KEY ||
            candidates.isNotEmpty() ||
            prompt.isNotBlank() ||
            thinking,
    ) {
        if (effectiveFilter != SearchSiteCandidatePlanner.ALL_SITES_KEY) {
            vm.selectAiSearchSiteFilter(SearchSiteCandidatePlanner.ALL_SITES_KEY)
        } else {
            vm.clearAiSearch()
        }
    }

    Column(modifier = Modifier.fillMaxSize()) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 44.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Text(
                text = "全网聚合搜索",
                color = TvCinema.TextPrimary,
                fontSize = 26.sp,
                fontWeight = FontWeight.Bold,
            )
            TvSearchModePills(
                selectedMode = "ai",
                onSelectMode = vm::setSearchMode,
            )
        }

        Spacer(Modifier.height(14.dp))

        val hasActiveQuery = prompt.isNotBlank() || thinking || candidates.isNotEmpty() || errorMsg != null
        if (!hasActiveQuery) {
            TvAiQrLandingHero(
                lanInfo = lanInfo,
                lanStatusText = lanStatusText,
                onPickExample = { sample -> vm.runTvAiSmartSearch(sample) },
                onRefreshQr = { vm.startLanAiSearchPush() },
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .padding(horizontal = 44.dp),
            )
        } else {
            TvAiActiveHeaderBar(
                lanInfo = lanInfo,
                prompt = prompt,
                summary = summary,
                usedModel = usedModel,
                thinking = thinking,
                vodLoading = vodLoading,
                errorMsg = errorMsg,
                onResetToQr = { vm.clearAiSearch() },
                onRetry = { vm.runTvAiSmartSearch(prompt) },
            )

            if (candidates.isNotEmpty()) {
                Spacer(Modifier.height(8.dp))
                TvAiCandidatesRow(
                    candidates = candidates,
                    selectedCandidate = selectedCand,
                    resultsByTitle = resultsByTitle,
                    onSelectCandidate = { vm.selectTvAiCandidate(it) },
                )
            }

            Spacer(Modifier.height(8.dp))

            if (combinedResults.isNotEmpty()) {
                TvAiPlayableResultsSection(
                    vm = vm,
                    combinedResults = combinedResults,
                    filteredResults = filteredResults,
                    siteOptions = siteOptions,
                    effectiveFilter = effectiveFilter,
                    vodLoading = vodLoading,
                    modifier = Modifier.weight(1f).fillMaxWidth(),
                )
            } else if (thinking || vodLoading) {
                Box(
                    modifier = Modifier.weight(1f).fillMaxWidth(),
                    contentAlignment = Alignment.Center,
                ) {
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        CircularProgressIndicator(color = TvCinema.AccentCyan)
                        Spacer(Modifier.height(12.dp))
                        Text(
                            text = if (thinking) "AI 正在分析描述并匹配影视片单…" else "正在检索可播片源…",
                            color = TvCinema.TextMuted,
                            fontSize = 15.sp,
                        )
                    }
                }
            } else {
                Box(
                    modifier = Modifier.weight(1f).fillMaxWidth(),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = if (errorMsg != null) errorMsg!! else "当前订阅源暂未检索到对应片源，可在手机重新输入描述或切换候选片名",
                        color = TvCinema.TextMuted,
                        fontSize = 15.sp,
                    )
                }
            }
        }
    }
}

private fun mergeTvAiResults(
    candidates: List<AiSmartSearchCandidate>,
    resultsByTitle: Map<String, List<VodItem>>,
    selectedCand: String,
): List<VodItem> {
    if (selectedCand != "__all__") {
        return resultsByTitle[selectedCand].orEmpty()
    }
    val out = ArrayList<VodItem>()
    val seen = HashSet<String>()
    for (cand in candidates) {
        for (item in resultsByTitle[cand.title].orEmpty()) {
            val key = "${item.siteKey}::${item.vodId}::${item.vodName}"
            if (seen.add(key)) {
                out.add(item)
            }
        }
    }
    return out
}

@Composable
private fun TvAiQrLandingHero(
    lanInfo: NativeLanPushInfo?,
    lanStatusText: String,
    onPickExample: (String) -> Unit,
    onRefreshQr: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Box(modifier = modifier, contentAlignment = Alignment.Center) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .tvFrostedModal(RoundedCornerShape(26.dp))
                .padding(horizontal = 36.dp, vertical = 30.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(36.dp),
        ) {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                modifier = Modifier.width(236.dp),
            ) {
                Box(
                    modifier = Modifier
                        .size(210.dp)
                        .clip(RoundedCornerShape(20.dp))
                        .background(Color.White)
                        .padding(12.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    val url = lanInfo?.url.orEmpty()
                    val qrBmp = remember(url) {
                        if (url.isNotBlank()) QrCodeBitmap.generate(url, 420) else null
                    }
                    if (qrBmp != null) {
                        Image(
                            bitmap = qrBmp.asImageBitmap(),
                            contentDescription = "手机扫码 AI 搜片",
                            modifier = Modifier.fillMaxSize(),
                        )
                    } else {
                        CircularProgressIndicator(color = Color(0xFF0EA5E9))
                    }
                }
                Spacer(Modifier.height(10.dp))
                if (lanInfo != null) {
                    Text(
                        text = lanInfo.url,
                        color = TvCinema.AccentCyan,
                        fontSize = 12.sp,
                        fontFamily = FontFamily.Monospace,
                        maxLines = 1,
                    )
                } else {
                    TvFocusCard(
                        onClick = onRefreshQr,
                        cornerRadius = 999.dp,
                        idleBg = TvCinema.GlassSubtle,
                    ) {
                        Row(
                            modifier = Modifier.padding(horizontal = 12.dp, vertical = 5.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            Icon(Icons.Rounded.Refresh, null, tint = TvCinema.AccentCyan, modifier = Modifier.size(14.dp))
                            Text("刷新二维码", color = TvCinema.TextSecondary, fontSize = 12.sp)
                        }
                    }
                }
            }

            Column(modifier = Modifier.weight(1f)) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Icon(
                        imageVector = Icons.Rounded.AutoAwesome,
                        contentDescription = null,
                        tint = TvCinema.AccentCyan,
                        modifier = Modifier.size(22.dp),
                    )
                    Text(
                        text = "手机扫码输入 · AI 智能搜片",
                        color = TvCinema.TextPrimary,
                        fontSize = 22.sp,
                        fontWeight = FontWeight.Bold,
                    )
                }
                Spacer(Modifier.height(8.dp))
                Text(
                    text = lanStatusText.ifBlank { "同一局域网下使用手机相机、微信或浏览器扫码，输入剧情片段、角色特征或观影偏好，发送后实时同步到电视搜源。" },
                    color = TvCinema.TextSecondary,
                    fontSize = 14.sp,
                    lineHeight = 21.sp,
                )
                Spacer(Modifier.height(18.dp))
                Text(
                    text = "也可以直接用遥控器体验示例：",
                    color = TvCinema.TextMuted,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Medium,
                )
                Spacer(Modifier.height(10.dp))
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    TV_AI_SEARCH_EXAMPLES.chunked(2).forEach { pair ->
                        Row(
                            horizontalArrangement = Arrangement.spacedBy(10.dp),
                            modifier = Modifier.fillMaxWidth(),
                        ) {
                            pair.forEach { sample ->
                                TvFocusCard(
                                    onClick = { onPickExample(sample) },
                                    cornerRadius = 14.dp,
                                    scaleOnFocus = 1.03f,
                                    idleBg = TvCinema.GlassSubtle,
                                    modifier = Modifier.weight(1f),
                                ) { focused ->
                                    Text(
                                        text = sample,
                                        color = if (focused) TvCinema.TextPrimary else TvCinema.TextSecondary,
                                        fontSize = 13.sp,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 10.dp),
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
private fun TvAiActiveHeaderBar(
    lanInfo: NativeLanPushInfo?,
    prompt: String,
    summary: String,
    usedModel: String,
    thinking: Boolean,
    vodLoading: Boolean,
    errorMsg: String?,
    onResetToQr: () -> Unit,
    onRetry: () -> Unit,
) {
    val shape = RoundedCornerShape(20.dp)
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 44.dp)
            .clip(shape)
            .background(TvCinema.GlassSubtle)
            .border(1.dp, TvCinema.GlassBorder, shape)
            .padding(horizontal = 18.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        if (lanInfo != null) {
            val qrBmp = remember(lanInfo.url) { QrCodeBitmap.generate(lanInfo.url, 220) }
            if (qrBmp != null) {
                Box(
                    modifier = Modifier
                        .size(64.dp)
                        .clip(RoundedCornerShape(10.dp))
                        .background(Color.White)
                        .padding(4.dp),
                ) {
                    Image(
                        bitmap = qrBmp.asImageBitmap(),
                        contentDescription = "扫码继续提问",
                        modifier = Modifier.fillMaxSize(),
                    )
                }
            }
        }

        Column(modifier = Modifier.weight(1f)) {
            Text(
                text = "“$prompt”",
                color = TvCinema.TextPrimary,
                fontSize = 15.sp,
                fontWeight = FontWeight.SemiBold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Spacer(Modifier.height(4.dp))
            val subLine = when {
                errorMsg != null -> errorMsg
                thinking -> "AI 正在理解剧情描述并匹配片单…"
                summary.isNotBlank() -> buildString {
                    append(summary)
                    if (usedModel.isNotBlank()) append(" · $usedModel")
                }
                else -> "手机保持网页打开可随时发送新描述"
            }
            Text(
                text = subLine,
                color = if (errorMsg != null) Color(0xFFFCA5A5) else TvCinema.AccentCyan,
                fontSize = 12.5.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }

        if (vodLoading) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                CircularProgressIndicator(
                    color = TvCinema.AccentCyan,
                    strokeWidth = 2.dp,
                    modifier = Modifier.size(15.dp),
                )
                Text("搜源中", color = TvCinema.AccentCyan, fontSize = 12.5.sp)
            }
        }

        if (errorMsg != null && prompt.isNotBlank()) {
            TvFocusCard(
                onClick = onRetry,
                cornerRadius = 999.dp,
                idleBg = TvCinema.GlassSubtle,
            ) {
                Text(
                    text = "重试",
                    color = TvCinema.AccentCyan,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                )
            }
        }

        TvFocusCard(
            onClick = onResetToQr,
            cornerRadius = 999.dp,
            idleBg = TvCinema.GlassSubtle,
        ) { focused ->
            Row(
                modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                Icon(
                    imageVector = Icons.Rounded.QrCode2,
                    contentDescription = null,
                    tint = if (focused) TvCinema.AccentCyan else TvCinema.TextSecondary,
                    modifier = Modifier.size(16.dp),
                )
                Text(
                    text = "大码扫码",
                    color = if (focused) TvCinema.TextPrimary else TvCinema.TextSecondary,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.Medium,
                )
            }
        }
    }
}

@Composable
private fun TvAiCandidatesRow(
    candidates: List<AiSmartSearchCandidate>,
    selectedCandidate: String,
    resultsByTitle: Map<String, List<VodItem>>,
    onSelectCandidate: (String) -> Unit,
) {
    LazyRow(
        contentPadding = PaddingValues(horizontal = 44.dp, vertical = 4.dp),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        if (candidates.size > 1) {
            item(key = "tv_ai_cand_all") {
                TvAiCandidateFocusCard(
                    title = "全部匹配",
                    meta = "${candidates.size} 部",
                    reason = "汇总展示全部匹配影片的可播片源",
                    hitCount = 0,
                    selected = selectedCandidate == "__all__",
                    onClick = { onSelectCandidate("__all__") },
                )
            }
        }
        itemsIndexed(candidates, key = { idx, c -> "tv_ai_cand_${c.title}_$idx" }) { _, cand ->
            val meta = listOf(cand.year, cand.category).filter { it.isNotBlank() }.joinToString(" · ")
            val count = resultsByTitle[cand.title]?.size ?: 0
            TvAiCandidateFocusCard(
                title = cand.title,
                meta = meta,
                reason = cand.reason,
                hitCount = count,
                selected = selectedCandidate == cand.title,
                onClick = { onSelectCandidate(cand.title) },
            )
        }
    }
}

@Composable
private fun TvAiCandidateFocusCard(
    title: String,
    meta: String,
    reason: String,
    hitCount: Int,
    selected: Boolean,
    onClick: () -> Unit,
) {
    TvFocusCard(
        onClick = onClick,
        cornerRadius = 16.dp,
        scaleOnFocus = 1.04f,
        selected = selected,
        idleBg = TvCinema.GlassSubtle,
    ) { focused ->
        Column(
            modifier = Modifier
                .widthIn(min = 190.dp, max = 280.dp)
                .padding(horizontal = 16.dp, vertical = 10.dp),
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(7.dp),
            ) {
                Text(
                    text = title,
                    color = when {
                        selected -> TvCinema.AccentCyan
                        focused -> TvCinema.TextPrimary
                        else -> TvCinema.TextPrimary
                    },
                    fontSize = 14.5.sp,
                    fontWeight = FontWeight.Bold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (meta.isNotBlank()) {
                    Text(
                        text = meta,
                        color = TvCinema.TextMuted,
                        fontSize = 11.5.sp,
                        maxLines = 1,
                    )
                }
                if (hitCount > 0) {
                    Text(
                        text = "${hitCount}源",
                        color = TvCinema.AccentCyan,
                        fontSize = 11.5.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }
            if (reason.isNotBlank()) {
                Spacer(Modifier.height(3.dp))
                Text(
                    text = reason,
                    color = TvCinema.TextSecondary,
                    fontSize = 12.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

@Composable
private fun TvAiPlayableResultsSection(
    vm: TvViewModel,
    combinedResults: List<VodItem>,
    filteredResults: List<VodItem>,
    siteOptions: List<SearchSiteFilterOption>,
    effectiveFilter: String,
    vodLoading: Boolean,
    modifier: Modifier = Modifier,
) {
    Column(modifier = modifier) {
        if (siteOptions.isNotEmpty()) {
            LazyRow(
                contentPadding = PaddingValues(horizontal = 44.dp, vertical = 4.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp),
            ) {
                item(key = "tv_ai_site_all") {
                    TvCategoryPill(
                        label = "全部 · ${combinedResults.size}",
                        selected = effectiveFilter == SearchSiteCandidatePlanner.ALL_SITES_KEY,
                    ) {
                        vm.selectAiSearchSiteFilter(SearchSiteCandidatePlanner.ALL_SITES_KEY)
                    }
                }
                itemsIndexed(siteOptions, key = { idx, opt -> "tv_ai_site_${opt.siteKey}_$idx" }) { _, opt ->
                    TvCategoryPill(
                        label = "${opt.displayName} · ${opt.count}",
                        selected = effectiveFilter == opt.siteKey,
                    ) {
                        vm.selectAiSearchSiteFilter(opt.siteKey)
                    }
                }
            }
        }

        val rows = filteredResults.chunked(5)
        LazyColumn(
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
            if (vodLoading) {
                item(key = "tv_ai_more_loading") {
                    Text(
                        text = "正在继续检索更多站点片源…",
                        color = TvCinema.TextMuted,
                        fontSize = 13.sp,
                        modifier = Modifier.padding(vertical = 6.dp),
                    )
                }
            }
        }
    }
}
