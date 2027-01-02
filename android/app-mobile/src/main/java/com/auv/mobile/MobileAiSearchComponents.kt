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
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.itemsIndexed
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Refresh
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
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.auv.core.AiSmartSearchCandidate
import com.auv.core.PosterFallbackResolver
import com.auv.core.VodItem

internal val MOBILE_AI_DISCOVER_EXAMPLES = listOf(
    "超级英雄电影",
    "硬核太空科幻片",
    "时间循环悬疑剧",
    "高分反转悬疑电影",
    "国产年代家庭剧",
    "治愈系日本动画电影",
)

internal fun aiCandidateToPosterVodItem(cand: AiSmartSearchCandidate, index: Int): VodItem {
    val remarks = listOf(cand.year.trim(), cand.category.trim())
        .filter { it.isNotEmpty() }
        .joinToString(" · ")
        .takeIf { it.isNotEmpty() }
    return VodItem(
        vodId = "ai_cand::$index::${cand.title}",
        vodName = cand.title,
        vodPic = cand.poster,
        vodRemarks = remarks,
        vodYear = cand.year.takeIf { it.isNotBlank() },
        vodScore = cand.score.takeIf { it.isNotBlank() },
        siteKey = "__ai_discover__",
        siteName = cand.category.ifBlank { "AI" },
        isMetaSearch = true,
    )
}

@Composable
internal fun MobileAiDiscoverScreen(vm: MobileViewModel) {
    val resultsPageOpen by vm.aiResultsPageOpen.collectAsState()
    if (resultsPageOpen) {
        MobileAiResultsSecondaryScreen(vm = vm)
    } else {
        MobileAiPrimaryInputScreen(vm = vm)
    }
}

@Composable
private fun MobileAiPrimaryInputScreen(vm: MobileViewModel) {
    val savedPrompt by vm.aiSearchPrompt.collectAsState()
    var input by remember(savedPrompt) { mutableStateOf(savedPrompt) }
    val focusManager = LocalFocusManager.current

    Column(
        modifier = Modifier
            .fillMaxSize()
            .statusBarsPadding()
            .verticalScroll(rememberScrollState())
            .padding(start = 18.dp, end = 18.dp, top = 18.dp, bottom = 108.dp),
        verticalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        Text(
            text = "AI 找片",
            color = CinemaTheme.TextPrimary,
            fontWeight = FontWeight.Bold,
            fontSize = 24.sp,
        )

        MobileAiPromptInputCard(
            input = input,
            onInputChange = { input = it },
            onClear = {
                input = ""
                vm.clearAiSearch()
            },
            onSubmit = {
                val clean = input.trim()
                if (clean.isNotEmpty()) {
                    focusManager.clearFocus()
                    vm.runAiSmartSearch(clean)
                }
            },
        )

        MobileAiQuickPromptChips(
            onPickExample = { sample ->
                input = sample
                focusManager.clearFocus()
                vm.runAiSmartSearch(sample)
            },
        )
    }
}

@Composable
private fun MobileAiResultsSecondaryScreen(vm: MobileViewModel) {
    val prompt by vm.aiSearchPrompt.collectAsState()
    val thinking by vm.aiSearchThinking.collectAsState()
    val nextBatchLoading by vm.aiNextBatchLoading.collectAsState()
    val noMoreNotice by vm.aiNoMoreNotice.collectAsState()
    val errorMsg by vm.aiSearchError.collectAsState()
    val summary by vm.aiSearchSummary.collectAsState()
    val candidates by vm.aiSearchCandidates.collectAsState()

    BackHandler {
        vm.closeAiResultsPage()
    }

    Column(
        modifier = Modifier
            .fillMaxSize()
            .statusBarsPadding()
            .navigationBarsPadding(),
    ) {
        Row(
            modifier = Modifier
                .fillMaxWidth()
                .padding(horizontal = 16.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Box(
                modifier = Modifier
                    .size(38.dp)
                    .frostedGlass(CircleShape)
                    .clickable { vm.closeAiResultsPage() },
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                    contentDescription = "返回",
                    tint = CinemaTheme.TextPrimary,
                    modifier = Modifier.size(19.dp),
                )
            }

            Spacer(Modifier.width(12.dp))

            Text(
                text = prompt,
                color = CinemaTheme.TextPrimary,
                fontWeight = FontWeight.Bold,
                fontSize = 16.5.sp,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )

            if (candidates.isNotEmpty()) {
                Spacer(Modifier.width(10.dp))
                if (noMoreNotice) {
                    Box(
                        modifier = Modifier
                            .frostedGlass(RoundedCornerShape(999.dp))
                            .padding(horizontal = 10.dp, vertical = 5.dp),
                    ) {
                        Text(
                            text = "没有更多了",
                            color = CinemaTheme.TextMuted,
                            fontSize = 11.5.sp,
                            fontWeight = FontWeight.Medium,
                        )
                    }
                    Spacer(Modifier.width(6.dp))
                }
                Row(
                    modifier = Modifier
                        .cyanSelectedGlass(RoundedCornerShape(999.dp))
                        .clickable(
                            enabled = !nextBatchLoading && !thinking,
                            onClick = { vm.requestAiNextBatch() },
                        )
                        .padding(horizontal = 12.dp, vertical = 7.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(5.dp),
                ) {
                    if (nextBatchLoading) {
                        CircularProgressIndicator(
                            color = CinemaTheme.AccentCyan,
                            strokeWidth = 1.8.dp,
                            modifier = Modifier.size(12.dp),
                        )
                    } else {
                        Icon(
                            imageVector = Icons.Rounded.Refresh,
                            contentDescription = null,
                            tint = CinemaTheme.AccentCyan,
                            modifier = Modifier.size(13.dp),
                        )
                    }
                    Text(
                        text = if (nextBatchLoading) "换一批中…" else "换一批",
                        color = CinemaTheme.AccentCyan,
                        fontSize = 12.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }
        }

        if (thinking && candidates.isEmpty()) {
            Box(
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth(),
                contentAlignment = Alignment.Center,
            ) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    CircularProgressIndicator(
                        color = CinemaTheme.AccentCyan,
                        strokeWidth = 2.5.dp,
                    )
                    Spacer(Modifier.height(12.dp))
                    Text(
                        text = "正在找片…",
                        color = CinemaTheme.TextMuted,
                        fontSize = 13.sp,
                    )
                }
            }
        } else if (errorMsg != null && candidates.isEmpty()) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 16.dp, vertical = 12.dp),
            ) {
                MobileAiErrorCard(
                    error = errorMsg!!,
                    onRetry = { vm.runAiSmartSearch(prompt) },
                )
            }
        } else {
            LazyVerticalGrid(
                columns = GridCells.Fixed(3),
                state = vm.aiWaterfallGridState,
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth(),
                contentPadding = PaddingValues(
                    start = 16.dp,
                    end = 16.dp,
                    top = 6.dp,
                    bottom = 28.dp,
                ),
                horizontalArrangement = Arrangement.spacedBy(11.dp),
                verticalArrangement = Arrangement.spacedBy(14.dp),
            ) {
                if (summary.isNotBlank()) {
                    item(key = "ai_reason_banner", span = { GridItemSpan(maxLineSpan) }) {
                        MobileAiRecommendationReasonCard(reasonText = summary)
                    }
                }

                if (errorMsg != null) {
                    item(key = "ai_inline_error", span = { GridItemSpan(maxLineSpan) }) {
                        MobileAiErrorCard(
                            error = errorMsg!!,
                            onRetry = { vm.runAiSmartSearch(prompt) },
                        )
                    }
                }

                itemsIndexed(
                    items = candidates,
                    key = { idx, cand -> "ai_waterfall_${cand.title}_$idx" },
                ) { idx, cand ->
                    val vodItem = remember(cand, idx) { aiCandidateToPosterVodItem(cand, idx) }
                    val posterUrl = remember(cand.poster) {
                        if (cand.poster.isNotBlank()) vm.repo.buildPosterProxyUrl(cand.poster) else ""
                    }
                    val fallbackKind = remember(vodItem) { PosterFallbackResolver.resolveForVod(vodItem) }

                    CinemaPosterCard(
                        item = vodItem,
                        posterUrl = posterUrl,
                        fallbackKind = fallbackKind,
                        onClick = { vm.openAiCandidateInSearch(cand) },
                        showSiteBadge = false,
                    )
                }
            }
        }
    }
}

@Composable
private fun MobileAiRecommendationReasonCard(reasonText: String) {
    val shape = RoundedCornerShape(16.dp)
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(shape)
            .background(CinemaTheme.AccentCyanSoft.copy(alpha = 0.55f))
            .border(0.85.dp, CinemaTheme.AccentCyanBorder, shape)
            .padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = Alignment.Top,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        Icon(
            imageVector = Icons.Rounded.AutoAwesome,
            contentDescription = null,
            tint = CinemaTheme.AccentCyan,
            modifier = Modifier
                .padding(top = 2.dp)
                .size(15.dp),
        )
        Text(
            text = reasonText,
            color = CinemaTheme.TextPrimary,
            fontSize = 13.sp,
            lineHeight = 19.5.sp,
            modifier = Modifier.weight(1f),
        )
    }
}

@Composable
private fun MobileAiPromptInputCard(
    input: String,
    onInputChange: (String) -> Unit,
    onClear: () -> Unit,
    onSubmit: () -> Unit,
) {
    var focused by remember { mutableStateOf(false) }
    val cardShape = RoundedCornerShape(20.dp)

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
            .padding(horizontal = 16.dp, vertical = 14.dp),
    ) {
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .heightIn(min = 82.dp, max = 160.dp),
        ) {
            if (input.isEmpty()) {
                Text(
                    text = "输入想看的题材、系列或剧情…",
                    color = CinemaTheme.TextMuted,
                    fontSize = 14.sp,
                    lineHeight = 20.sp,
                )
            }
            BasicTextField(
                value = input,
                onValueChange = onInputChange,
                cursorBrush = SolidColor(CinemaTheme.AccentCyan),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                keyboardActions = KeyboardActions(
                    onSearch = {
                        if (input.isNotBlank()) onSubmit()
                    },
                ),
                textStyle = TextStyle(
                    color = CinemaTheme.TextPrimary,
                    fontSize = 14.5.sp,
                    lineHeight = 21.sp,
                ),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(end = if (input.isNotEmpty()) 28.dp else 0.dp)
                    .onFocusChanged { focused = it.isFocused },
            )
            if (input.isNotEmpty()) {
                Box(
                    modifier = Modifier
                        .align(Alignment.TopEnd)
                        .size(24.dp)
                        .clip(RoundedCornerShape(999.dp))
                        .background(CinemaTheme.GlassElevated)
                        .clickable(onClick = onClear),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Close,
                        contentDescription = "清空",
                        tint = CinemaTheme.TextSecondary,
                        modifier = Modifier.size(14.dp),
                    )
                }
            }
        }

        Spacer(Modifier.height(10.dp))

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.End,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            val enabled = input.trim().isNotEmpty()
            Row(
                modifier = Modifier
                    .clip(RoundedCornerShape(999.dp))
                    .background(
                        if (enabled) CinemaTheme.PrimaryCtaBrush else CinemaTheme.GlassElevatedBrush,
                    )
                    .clickable(enabled = enabled, onClick = onSubmit)
                    .padding(horizontal = 18.dp, vertical = 9.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Icon(
                    imageVector = Icons.Rounded.AutoAwesome,
                    contentDescription = null,
                    tint = if (enabled) CinemaTheme.PureWhite else CinemaTheme.TextSubtle,
                    modifier = Modifier.size(14.dp),
                )
                Text(
                    text = "AI 找片",
                    color = if (enabled) CinemaTheme.PureWhite else CinemaTheme.TextSubtle,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.SemiBold,
                )
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun MobileAiQuickPromptChips(onPickExample: (String) -> Unit) {
    FlowRow(
        modifier = Modifier.fillMaxWidth(),
        horizontalArrangement = Arrangement.spacedBy(8.dp),
        verticalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        MOBILE_AI_DISCOVER_EXAMPLES.forEach { sample ->
            Box(
                modifier = Modifier
                    .frostedGlass(RoundedCornerShape(999.dp))
                    .clickable { onPickExample(sample) }
                    .padding(horizontal = 12.dp, vertical = 7.dp),
            ) {
                Text(
                    text = sample,
                    color = CinemaTheme.TextSecondary,
                    fontSize = 12.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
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
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(RoundedCornerShape(14.dp))
            .background(CinemaTheme.Danger.copy(alpha = 0.14f))
            .border(0.8.dp, CinemaTheme.Danger.copy(alpha = 0.36f), RoundedCornerShape(14.dp))
            .padding(horizontal = 14.dp, vertical = 11.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Text(
            text = error,
            color = CinemaTheme.Danger,
            fontSize = 12.5.sp,
            modifier = Modifier.weight(1f),
        )
        Spacer(Modifier.width(10.dp))
        Box(
            modifier = Modifier
                .frostedGlass(RoundedCornerShape(999.dp))
                .clickable(onClick = onRetry)
                .padding(horizontal = 11.dp, vertical = 5.dp),
        ) {
            Text(
                text = "重试",
                color = CinemaTheme.TextPrimary,
                fontSize = 12.sp,
                fontWeight = FontWeight.Medium,
            )
        }
    }
}
