package com.auv.mobile

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.itemsIndexed as gridItemsIndexed
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.auv.core.AiSmartSearchCandidate
import com.auv.core.PosterFallbackResolver
import com.auv.core.SearchSiteCandidatePlanner
import com.auv.core.VodItem

internal val MOBILE_AI_SEARCH_EXAMPLES = listOf(
    "主角在公交车上反复经历爆炸时间循环的国产剧",
    "男主独自被困火星靠种土豆求生的硬核科幻片",
    "适合周末夜晚看的高分悬疑反转电影",
    "画面治愈、节奏温柔的高分日本动画电影",
)

@Composable
internal fun MobileSearchModeToggle(
    selectedMode: String,
    onSelectMode: (String) -> Unit,
) {
    val pillShape = RoundedCornerShape(999.dp)
    Row(
        modifier = Modifier
            .frostedGlass(pillShape)
            .padding(3.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        MobileModeTabPill(
            label = "关键词搜索",
            icon = Icons.Rounded.Search,
            selected = selectedMode != "ai",
            onClick = { onSelectMode("keyword") },
        )
        MobileModeTabPill(
            label = "AI 搜索",
            icon = Icons.Rounded.AutoAwesome,
            selected = selectedMode == "ai",
            onClick = { onSelectMode("ai") },
        )
    }
}

@Composable
private fun MobileModeTabPill(
    label: String,
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    selected: Boolean,
    onClick: () -> Unit,
) {
    val shape = RoundedCornerShape(999.dp)
    Row(
        modifier = Modifier
            .clip(shape)
            .then(
                if (selected) {
                    Modifier
                        .background(CinemaTheme.AccentCyanSoft)
                        .border(0.9.dp, CinemaTheme.AccentCyanBorder, shape)
                } else {
                    Modifier
                },
            )
            .clickable(onClick = onClick)
            .padding(horizontal = 13.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        Icon(
            imageVector = icon,
            contentDescription = null,
            tint = if (selected) CinemaTheme.AccentCyan else CinemaTheme.TextMuted,
            modifier = Modifier.size(14.dp),
        )
        Text(
            text = label,
            color = if (selected) CinemaTheme.AccentCyan else CinemaTheme.TextSecondary,
            fontSize = 12.5.sp,
            fontWeight = if (selected) FontWeight.SemiBold else FontWeight.Medium,
        )
    }
}

@Composable
internal fun MobileAiSearchSection(vm: MobileViewModel) {
    val savedPrompt by vm.aiSearchPrompt.collectAsState()
    val thinking by vm.aiSearchThinking.collectAsState()
    val vodLoading by vm.aiSearchVodLoading.collectAsState()
    val errorMsg by vm.aiSearchError.collectAsState()
    val summary by vm.aiSearchSummary.collectAsState()
    val usedModel by vm.aiSearchModel.collectAsState()
    val candidates by vm.aiSearchCandidates.collectAsState()
    val selectedCand by vm.aiSelectedCandidate.collectAsState()
    val resultsByTitle by vm.aiResultsByTitle.collectAsState()
    val siteFilter by vm.aiSearchSiteFilter.collectAsState()

    var input by remember(savedPrompt) { mutableStateOf(savedPrompt) }
    val focusManager = LocalFocusManager.current

    val combinedResults = remember(candidates, resultsByTitle, selectedCand) {
        mergeAiCandidateVodResults(candidates, resultsByTitle, selectedCand)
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
            savedPrompt.isNotBlank() ||
            thinking,
    ) {
        if (effectiveFilter != SearchSiteCandidatePlanner.ALL_SITES_KEY) {
            vm.selectAiSearchSiteFilter(SearchSiteCandidatePlanner.ALL_SITES_KEY)
        } else {
            input = ""
            vm.clearAiSearch()
        }
    }

    Column(modifier = Modifier.fillMaxSize()) {
        MobileAiPromptInputCard(
            input = input,
            thinking = thinking,
            onInputChange = { input = it },
            onClear = {
                input = ""
                vm.clearAiSearch()
            },
            onSubmit = {
                focusManager.clearFocus()
                vm.runAiSmartSearch(input)
            },
        )

        Spacer(Modifier.height(10.dp))

        if (errorMsg != null) {
            MobileAiErrorCard(
                error = errorMsg!!,
                onRetry = { vm.runAiSmartSearch(input.ifBlank { savedPrompt }) },
            )
            Spacer(Modifier.height(10.dp))
        }

        if (candidates.isNotEmpty()) {
            MobileAiCandidatesStrip(
                summary = summary,
                usedModel = usedModel,
                vodLoading = vodLoading,
                candidates = candidates,
                selectedCandidate = selectedCand,
                resultsByTitle = resultsByTitle,
                onSelectCandidate = vm::selectAiCandidate,
            )
            Spacer(Modifier.height(10.dp))
        }

        if (combinedResults.isNotEmpty()) {
            MobileAiResultsGridPane(
                vm = vm,
                combinedResults = combinedResults,
                filteredResults = filteredResults,
                siteOptions = siteOptions,
                effectiveFilter = effectiveFilter,
                vodLoading = vodLoading,
            )
        } else if (thinking || vodLoading) {
            Box(modifier = Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    CircularProgressIndicator(color = CinemaTheme.AccentCyan, strokeWidth = 2.5.dp)
                    Spacer(Modifier.height(10.dp))
                    Text(
                        text = if (thinking) "AI 正在分析剧情并匹配片单..." else "正在检索可播片源...",
                        color = CinemaTheme.TextMuted,
                        fontSize = 12.5.sp,
                    )
                }
            }
        } else {
            MobileAiIdleExamplesPane(
                hasCandidates = candidates.isNotEmpty(),
                onPickExample = { sample ->
                    input = sample
                    focusManager.clearFocus()
                    vm.runAiSmartSearch(sample)
                },
            )
        }
    }
}

internal fun mergeAiCandidateVodResults(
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
private fun MobileAiPromptInputCard(
    input: String,
    thinking: Boolean,
    onInputChange: (String) -> Unit,
    onClear: () -> Unit,
    onSubmit: () -> Unit,
) {
    var focused by remember { mutableStateOf(false) }
    val cardShape = RoundedCornerShape(18.dp)

    Column(
        modifier = Modifier
            .fillMaxWidth()
            .then(
                if (focused) {
                    Modifier
                        .clip(cardShape)
                        .background(CinemaTheme.GlassElevatedBrush)
                        .border(1.15.dp, CinemaTheme.AccentCyanBorder, cardShape)
                } else {
                    Modifier.frostedGlass(cardShape, elevated = true)
                },
            )
            .padding(horizontal = 14.dp, vertical = 12.dp),
    ) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 48.dp, max = 110.dp),
        ) {
            if (input.isEmpty()) {
                Text(
                    text = "描述剧情片段、名场面、角色特征或想看的类型…",
                    color = CinemaTheme.TextMuted,
                    fontSize = 13.5.sp,
                    lineHeight = 19.sp,
                )
            }
            BasicTextField(
                value = input,
                onValueChange = onInputChange,
                cursorBrush = SolidColor(CinemaTheme.AccentCyan),
                textStyle = TextStyle(
                    color = CinemaTheme.TextPrimary,
                    fontSize = 14.sp,
                    lineHeight = 20.sp,
                ),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(end = if (input.isNotEmpty()) 24.dp else 0.dp)
                    .onFocusChanged { focused = it.isFocused },
            )
            if (input.isNotEmpty()) {
                Icon(
                    imageVector = Icons.Rounded.Close,
                    contentDescription = "清空",
                    tint = CinemaTheme.TextMuted,
                    modifier = Modifier
                        .align(Alignment.TopEnd)
                        .size(18.dp)
                        .clickable(onClick = onClear),
                )
            }
        }

        Spacer(Modifier.height(8.dp))

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.End,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            val enabled = !thinking && input.isNotBlank()
            val btnShape = RoundedCornerShape(999.dp)
            Row(
                modifier = Modifier
                    .then(
                        if (enabled) {
                            Modifier
                                .shadow(8.dp, btnShape, ambientColor = CinemaTheme.PrimaryCtaGlow, spotColor = CinemaTheme.PrimaryCtaGlow)
                                .clip(btnShape)
                                .background(CinemaTheme.PrimaryCtaBrush)
                        } else {
                            Modifier
                                .clip(btnShape)
                                .background(CinemaTheme.AccentCyanSoft)
                                .border(0.85.dp, CinemaTheme.AccentCyanBorder, btnShape)
                        },
                    )
                    .clickable(enabled = enabled, onClick = onSubmit)
                    .padding(horizontal = 15.dp, vertical = 7.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                Icon(
                    imageVector = Icons.Rounded.AutoAwesome,
                    contentDescription = null,
                    tint = if (enabled) CinemaTheme.PureWhite else CinemaTheme.AccentCyan,
                    modifier = Modifier.size(15.dp),
                )
                Text(
                    text = if (thinking) "分析中…" else "AI 搜索",
                    color = if (enabled) CinemaTheme.PureWhite else CinemaTheme.AccentCyan,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.SemiBold,
                )
            }
        }
    }
}

@Composable
private fun MobileAiErrorCard(
    error: String,
    onRetry: () -> Unit,
) {
    val shape = RoundedCornerShape(14.dp)
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(shape)
            .background(Color(0x24EF4444))
            .border(0.9.dp, Color(0x55F87171), shape)
            .padding(horizontal = 13.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Text(
            text = error,
            color = Color(0xFFFECACA),
            fontSize = 12.5.sp,
            modifier = Modifier.weight(1f),
        )
        Spacer(Modifier.width(10.dp))
        Text(
            text = "重试",
            color = CinemaTheme.AccentCyan,
            fontSize = 12.5.sp,
            fontWeight = FontWeight.SemiBold,
            modifier = Modifier.clickable(onClick = onRetry),
        )
    }
}

@Composable
private fun MobileAiCandidatesStrip(
    summary: String,
    usedModel: String,
    vodLoading: Boolean,
    candidates: List<AiSmartSearchCandidate>,
    selectedCandidate: String,
    resultsByTitle: Map<String, List<VodItem>>,
    onSelectCandidate: (String) -> Unit,
) {
    Column(modifier = Modifier.fillMaxWidth()) {
        Row(
            modifier = Modifier.fillMaxWidth().padding(bottom = 7.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp),
                modifier = Modifier.weight(1f),
            ) {
                Icon(
                    imageVector = Icons.Rounded.AutoAwesome,
                    contentDescription = null,
                    tint = CinemaTheme.AccentCyan,
                    modifier = Modifier.size(14.dp),
                )
                Text(
                    text = summary.ifBlank { "匹配到 ${candidates.size} 部作品" },
                    color = CinemaTheme.TextPrimary,
                    fontSize = 12.5.sp,
                    fontWeight = FontWeight.SemiBold,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
            if (vodLoading) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    CircularProgressIndicator(
                        color = CinemaTheme.AccentCyan,
                        strokeWidth = 1.8.dp,
                        modifier = Modifier.size(11.dp),
                    )
                    Text("搜源中", color = CinemaTheme.AccentCyan, fontSize = 11.sp)
                }
            } else if (usedModel.isNotBlank()) {
                Text(
                    text = usedModel,
                    color = CinemaTheme.TextMuted,
                    fontSize = 10.5.sp,
                    maxLines = 1,
                )
            }
        }

        LazyRow(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier.fillMaxWidth(),
        ) {
            if (candidates.size > 1) {
                item(key = "ai_cand_all") {
                    MobileAiCandidateCard(
                        title = "全部匹配",
                        meta = "${candidates.size} 部",
                        reason = "汇总展示匹配片源",
                        hitCount = 0,
                        selected = selectedCandidate == "__all__",
                        onClick = { onSelectCandidate("__all__") },
                    )
                }
            }
            itemsIndexed(candidates, key = { idx, c -> "ai_cand_${c.title}_$idx" }) { _, cand ->
                val meta = listOf(cand.year, cand.category).filter { it.isNotBlank() }.joinToString(" · ")
                val count = resultsByTitle[cand.title]?.size ?: 0
                MobileAiCandidateCard(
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
}

@Composable
private fun MobileAiCandidateCard(
    title: String,
    meta: String,
    reason: String,
    hitCount: Int,
    selected: Boolean,
    onClick: () -> Unit,
) {
    val shape = RoundedCornerShape(14.dp)
    Column(
        modifier = Modifier
            .widthIn(min = 148.dp, max = 224.dp)
            .clip(shape)
            .then(
                if (selected) {
                    Modifier.cyanSelectedGlass(shape)
                } else {
                    Modifier.frostedGlass(shape)
                },
            )
            .clickable(onClick = onClick)
            .padding(horizontal = 12.dp, vertical = 9.dp),
    ) {
        Row(
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Text(
                text = title,
                color = if (selected) CinemaTheme.AccentCyan else CinemaTheme.TextPrimary,
                fontSize = 13.5.sp,
                fontWeight = FontWeight.Bold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false),
            )
            if (meta.isNotBlank()) {
                Text(
                    text = meta,
                    color = CinemaTheme.TextMuted,
                    fontSize = 10.5.sp,
                    maxLines = 1,
                )
            }
            if (hitCount > 0) {
                Text(
                    text = "${hitCount}源",
                    color = CinemaTheme.AccentCyan,
                    fontSize = 10.5.sp,
                    fontWeight = FontWeight.SemiBold,
                )
            }
        }
        if (reason.isNotBlank()) {
            Spacer(Modifier.height(3.dp))
            Text(
                text = reason,
                color = CinemaTheme.TextSecondary,
                fontSize = 11.5.sp,
                lineHeight = 15.sp,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

@Composable
private fun MobileAiResultsGridPane(
    vm: MobileViewModel,
    combinedResults: List<VodItem>,
    filteredResults: List<VodItem>,
    siteOptions: List<com.auv.core.SearchSiteFilterOption>,
    effectiveFilter: String,
    vodLoading: Boolean,
) {
    Row(
        modifier = Modifier.fillMaxWidth().padding(bottom = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Text(
            text = "共 ${combinedResults.size} 条可播片源 · ${siteOptions.size} 个来源",
            color = CinemaTheme.TextMuted,
            fontSize = 12.sp,
            fontWeight = FontWeight.Medium,
        )
        if (vodLoading) {
            Text("继续检索中…", color = CinemaTheme.AccentCyan, fontSize = 11.5.sp)
        }
    }

    if (siteOptions.isNotEmpty()) {
        LazyRow(
            horizontalArrangement = Arrangement.spacedBy(8.dp),
            modifier = Modifier.fillMaxWidth().padding(bottom = 12.dp),
        ) {
            item(key = "ai_site_all") {
                CinemaFilterPill(
                    label = "全部 · ${combinedResults.size}",
                    selected = effectiveFilter == SearchSiteCandidatePlanner.ALL_SITES_KEY,
                ) {
                    vm.selectAiSearchSiteFilter(SearchSiteCandidatePlanner.ALL_SITES_KEY)
                }
            }
            itemsIndexed(siteOptions, key = { idx, opt -> "ai_site_${opt.siteKey}_$idx" }) { _, opt ->
                CinemaFilterPill(
                    label = "${opt.displayName} · ${opt.count}",
                    selected = effectiveFilter == opt.siteKey,
                ) {
                    vm.selectAiSearchSiteFilter(opt.siteKey)
                }
            }
        }
    }

    LazyVerticalGrid(
        columns = GridCells.Fixed(3),
        horizontalArrangement = Arrangement.spacedBy(12.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
        contentPadding = PaddingValues(bottom = 104.dp),
        modifier = Modifier.fillMaxSize(),
    ) {
        gridItemsIndexed(
            filteredResults,
            key = { idx, item -> "ai_vod_${item.siteKey}:${item.vodId}:${item.vodName}_$idx" },
        ) { _, item ->
            CinemaPosterCard(
                item = item,
                posterUrl = vm.repo.buildPosterProxyUrl(item.vodPic),
                fallbackKind = PosterFallbackResolver.resolveForVod(item, vm.findSiteByKey(item.siteKey)),
                showSiteBadge = true,
                onClick = { vm.openVodItem(item) },
            )
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun MobileAiIdleExamplesPane(
    hasCandidates: Boolean,
    onPickExample: (String) -> Unit,
) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .verticalScroll(rememberScrollState())
            .padding(top = 8.dp, bottom = 104.dp),
    ) {
        if (hasCandidates) {
            Text(
                text = "当前订阅源暂未检索到对应片源，可切换上方其他候选片名尝试",
                color = CinemaTheme.TextSubtle,
                fontSize = 13.sp,
                modifier = Modifier
                    .align(Alignment.CenterHorizontally)
                    .padding(vertical = 18.dp),
            )
        } else {
            Text(
                text = "试试这样描述",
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
                MOBILE_AI_SEARCH_EXAMPLES.forEach { sample ->
                    Box(
                        modifier = Modifier
                            .frostedGlass(RoundedCornerShape(14.dp))
                            .clickable { onPickExample(sample) }
                            .padding(horizontal = 13.dp, vertical = 9.dp),
                    ) {
                        Text(
                            text = sample,
                            color = CinemaTheme.TextSecondary,
                            fontSize = 12.5.sp,
                            lineHeight = 17.sp,
                        )
                    }
                }
            }
        }
    }
}
