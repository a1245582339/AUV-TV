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
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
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
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.auv.core.AiSmartSearchCandidate
import com.auv.core.PosterFallbackResolver
import com.auv.core.VodItem

internal val MOBILE_AI_DISCOVER_EXAMPLES = listOf(
    "超级英雄电影",
    "复仇者联盟前四部",
    "主角在公交车上反复经历爆炸时间循环的国产剧",
    "适合周末夜晚看的高分悬疑反转电影",
    "跨越几十年变迁的国产年代家庭剧",
    "画面治愈、节奏温柔的高分日本动画电影",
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
        siteName = cand.category.ifBlank { "AI 推荐" },
        isMetaSearch = true,
    )
}

@Composable
internal fun MobileAiDiscoverScreen(vm: MobileViewModel) {
    val savedPrompt by vm.aiSearchPrompt.collectAsState()
    val thinking by vm.aiSearchThinking.collectAsState()
    val nextBatchLoading by vm.aiNextBatchLoading.collectAsState()
    val noMoreNotice by vm.aiNoMoreNotice.collectAsState()
    val errorMsg by vm.aiSearchError.collectAsState()
    val summary by vm.aiSearchSummary.collectAsState()
    val usedModel by vm.aiSearchModel.collectAsState()
    val candidates by vm.aiSearchCandidates.collectAsState()

    var input by remember(savedPrompt) { mutableStateOf(savedPrompt) }
    val focusManager = LocalFocusManager.current

    BackHandler(
        enabled = candidates.isNotEmpty() || savedPrompt.isNotBlank() || thinking,
    ) {
        input = ""
        vm.clearAiSearch()
    }

    LazyVerticalGrid(
        columns = GridCells.Fixed(3),
        state = vm.aiWaterfallGridState,
        modifier = Modifier
            .fillMaxSize()
            .statusBarsPadding(),
        contentPadding = PaddingValues(
            start = 16.dp,
            end = 16.dp,
            top = 14.dp,
            bottom = 104.dp,
        ),
        horizontalArrangement = Arrangement.spacedBy(11.dp),
        verticalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        item(key = "ai_header", span = { GridItemSpan(maxLineSpan) }) {
            Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.SpaceBetween,
                ) {
                    Text(
                        text = "AI 找片",
                        color = CinemaTheme.TextPrimary,
                        fontWeight = FontWeight.Bold,
                        fontSize = 22.sp,
                    )
                    if (usedModel.isNotBlank()) {
                        Box(
                            modifier = Modifier
                                .frostedGlass(RoundedCornerShape(999.dp))
                                .padding(horizontal = 10.dp, vertical = 4.dp),
                        ) {
                            Text(
                                text = usedModel,
                                color = CinemaTheme.TextMuted,
                                fontSize = 11.sp,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                }

                MobileAiPromptInputCard(
                    input = input,
                    thinking = thinking || nextBatchLoading,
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

                MobileAiQuickPromptChips(
                    onPickExample = { sample ->
                        input = sample
                        focusManager.clearFocus()
                        vm.runAiSmartSearch(sample)
                    },
                )
            }
        }

        if (errorMsg != null) {
            item(key = "ai_error", span = { GridItemSpan(maxLineSpan) }) {
                MobileAiErrorCard(
                    error = errorMsg!!,
                    onRetry = { vm.runAiSmartSearch(input.ifBlank { savedPrompt }) },
                )
            }
        }

        if (candidates.isNotEmpty()) {
            item(key = "ai_toolbar", span = { GridItemSpan(maxLineSpan) }) {
                MobileAiWaterfallToolbar(
                    summary = summary,
                    nextBatchLoading = nextBatchLoading,
                    noMoreNotice = noMoreNotice,
                    onNextBatch = { vm.requestAiNextBatch() },
                )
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

                Column(modifier = Modifier.fillMaxWidth()) {
                    CinemaPosterCard(
                        item = vodItem,
                        posterUrl = posterUrl,
                        fallbackKind = fallbackKind,
                        onClick = { vm.openAiCandidateInSearch(cand) },
                        showSiteBadge = false,
                    )
                    if (cand.reason.isNotBlank()) {
                        Spacer(Modifier.height(4.dp))
                        Text(
                            text = cand.reason,
                            color = CinemaTheme.TextMuted,
                            fontSize = 11.sp,
                            lineHeight = 14.5.sp,
                            maxLines = 2,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }
        } else if (thinking) {
            item(key = "ai_thinking", span = { GridItemSpan(maxLineSpan) }) {
                Box(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(vertical = 64.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        CircularProgressIndicator(
                            color = CinemaTheme.AccentCyan,
                            strokeWidth = 2.5.dp,
                        )
                        Spacer(Modifier.height(12.dp))
                        Text(
                            text = "AI 正在为你生成推荐卡片瀑布流…",
                            color = CinemaTheme.TextMuted,
                            fontSize = 13.sp,
                        )
                    }
                }
            }
        } else if (errorMsg == null) {
            item(key = "ai_idle", span = { GridItemSpan(maxLineSpan) }) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(vertical = 44.dp, horizontal = 12.dp),
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Box(
                        modifier = Modifier
                            .size(52.dp)
                            .cyanSelectedGlass(RoundedCornerShape(16.dp)),
                        contentAlignment = Alignment.Center,
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.AutoAwesome,
                            contentDescription = null,
                            tint = CinemaTheme.AccentCyan,
                            modifier = Modifier.size(24.dp),
                        )
                    }
                    Spacer(Modifier.height(12.dp))
                    Text(
                        text = "输入题材、系列或剧情记忆找片",
                        color = CinemaTheme.TextPrimary,
                        fontSize = 15.5.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                    Spacer(Modifier.height(5.dp))
                    Text(
                        text = "点击任意作品海报即可跳转聚合搜索可播片源",
                        color = CinemaTheme.TextMuted,
                        fontSize = 12.5.sp,
                        textAlign = TextAlign.Center,
                    )
                }
            }
        }
    }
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
                .heightIn(min = 44.dp, max = 98.dp),
        ) {
            if (input.isEmpty()) {
                Text(
                    text = "描述想看的题材、系列、剧情片段或心情，如：超级英雄电影…",
                    color = CinemaTheme.TextMuted,
                    fontSize = 13.5.sp,
                    lineHeight = 19.sp,
                )
            }
            BasicTextField(
                value = input,
                onValueChange = onInputChange,
                cursorBrush = SolidColor(CinemaTheme.AccentCyan),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                keyboardActions = KeyboardActions(
                    onSearch = {
                        if (!thinking && input.isNotBlank()) onSubmit()
                    },
                ),
                textStyle = TextStyle(
                    color = CinemaTheme.TextPrimary,
                    fontSize = 14.sp,
                    lineHeight = 20.sp,
                ),
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(end = if (input.isNotEmpty()) 26.dp else 0.dp)
                    .onFocusChanged { focused = it.isFocused },
            )
            if (input.isNotEmpty()) {
                Box(
                    modifier = Modifier
                        .align(Alignment.TopEnd)
                        .size(22.dp)
                        .clip(RoundedCornerShape(999.dp))
                        .background(CinemaTheme.GlassElevated)
                        .clickable(onClick = onClear),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        imageVector = Icons.Rounded.Close,
                        contentDescription = "清空",
                        tint = CinemaTheme.TextSecondary,
                        modifier = Modifier.size(13.dp),
                    )
                }
            }
        }

        Spacer(Modifier.height(8.dp))

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.End,
            verticalAlignment = Alignment.CenterVertically,
        ) {
            val enabled = !thinking && input.trim().isNotEmpty()
            Row(
                modifier = Modifier
                    .clip(RoundedCornerShape(999.dp))
                    .background(
                        if (enabled) CinemaTheme.PrimaryCtaBrush else CinemaTheme.GlassElevatedBrush,
                    )
                    .clickable(enabled = enabled, onClick = onSubmit)
                    .padding(horizontal = 16.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                if (thinking) {
                    CircularProgressIndicator(
                        color = CinemaTheme.AccentCyan,
                        strokeWidth = 2.dp,
                        modifier = Modifier.size(13.dp),
                    )
                } else {
                    Icon(
                        imageVector = Icons.Rounded.AutoAwesome,
                        contentDescription = null,
                        tint = if (enabled) CinemaTheme.PureWhite else CinemaTheme.TextSubtle,
                        modifier = Modifier.size(14.dp),
                    )
                }
                Text(
                    text = if (thinking) "分析中…" else "AI 找片",
                    color = if (enabled) CinemaTheme.PureWhite else CinemaTheme.TextSubtle,
                    fontSize = 12.5.sp,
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
        horizontalArrangement = Arrangement.spacedBy(7.dp),
        verticalArrangement = Arrangement.spacedBy(7.dp),
    ) {
        MOBILE_AI_DISCOVER_EXAMPLES.forEach { sample ->
            Box(
                modifier = Modifier
                    .frostedGlass(RoundedCornerShape(999.dp))
                    .clickable { onPickExample(sample) }
                    .padding(horizontal = 11.dp, vertical = 6.dp),
            ) {
                Text(
                    text = sample,
                    color = CinemaTheme.TextSecondary,
                    fontSize = 11.5.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

@Composable
private fun MobileAiWaterfallToolbar(
    summary: String,
    nextBatchLoading: Boolean,
    noMoreNotice: Boolean,
    onNextBatch: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .frostedGlass(RoundedCornerShape(14.dp))
            .padding(horizontal = 12.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.SpaceBetween,
    ) {
        Row(
            modifier = Modifier.weight(1f),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(6.dp),
        ) {
            Icon(
                imageVector = Icons.Rounded.AutoAwesome,
                contentDescription = null,
                tint = CinemaTheme.AccentCyan,
                modifier = Modifier.size(15.dp),
            )
            Text(
                text = if (noMoreNotice) "$summary · 没有更多了" else summary,
                color = CinemaTheme.TextPrimary,
                fontSize = 12.5.sp,
                fontWeight = FontWeight.SemiBold,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
        }

        Spacer(Modifier.width(10.dp))

        Row(
            modifier = Modifier
                .cyanSelectedGlass(RoundedCornerShape(999.dp))
                .clickable(enabled = !nextBatchLoading, onClick = onNextBatch)
                .padding(horizontal = 12.dp, vertical = 6.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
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
