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
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.AutoAwesome
import androidx.compose.material.icons.rounded.QrCode2
import androidx.compose.material.icons.rounded.Refresh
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
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.auv.core.AiSmartSearchCandidate
import com.auv.core.PosterFallbackResolver
import com.auv.core.QrCodeBitmap
import com.auv.core.VodItem
import uniffi.auv_core_ffi.NativeLanPushInfo

internal val TV_AI_DISCOVER_EXAMPLES = listOf(
    "超级英雄电影",
    "硬核太空科幻片",
    "时间循环悬疑剧",
    "高分反转悬疑电影",
    "治愈系日本动画电影",
)

private fun tvAiCandidateToVodItem(cand: AiSmartSearchCandidate, index: Int): VodItem {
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
internal fun TvAiDiscoverStage(
    vm: TvViewModel,
    topBarFocus: FocusRequester,
    entryFocus: FocusRequester,
) {
    val lanInfo by vm.lanAiSearchInfo.collectAsState()
    val lanStatusText by vm.lanAiSearchStatusText.collectAsState()
    val resultsPageOpen by vm.aiResultsPageOpen.collectAsState()
    val prompt by vm.aiSearchPrompt.collectAsState()
    val thinking by vm.aiSearchThinking.collectAsState()
    val nextBatchLoading by vm.aiNextBatchLoading.collectAsState()
    val noMoreNotice by vm.aiNoMoreNotice.collectAsState()
    val errorMsg by vm.aiSearchError.collectAsState()
    val summary by vm.aiSearchSummary.collectAsState()
    val usedModel by vm.aiSearchModel.collectAsState()
    val candidates by vm.aiSearchCandidates.collectAsState()

    DisposableEffect(Unit) {
        vm.startLanAiSearchPush()
        onDispose {
            vm.stopLanAiSearchPush()
        }
    }

    if (!resultsPageOpen) {
        Column(modifier = Modifier.fillMaxSize().padding(top = 86.dp)) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(horizontal = 44.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    text = "AI 找片",
                    color = TvCinema.TextPrimary,
                    fontSize = 26.sp,
                    fontWeight = FontWeight.Bold,
                )
            }
            Spacer(Modifier.height(14.dp))
            TvAiQrLandingHero(
                lanInfo = lanInfo,
                lanStatusText = lanStatusText,
                topBarFocus = topBarFocus,
                entryFocus = entryFocus,
                onPickExample = { sample -> vm.runTvAiSmartSearch(sample) },
                onRefreshQr = { vm.startLanAiSearchPush() },
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .padding(horizontal = 44.dp),
            )
        }
    } else {
        BackHandler {
            vm.closeTvAiResultsPage()
        }

        Column(
            modifier = Modifier
                .fillMaxSize()
                .padding(top = 24.dp),
        ) {
            TvAiResultsSecondaryTopBar(
                lanInfo = lanInfo,
                prompt = prompt,
                usedModel = usedModel,
                thinking = thinking,
                nextBatchLoading = nextBatchLoading,
                noMoreNotice = noMoreNotice,
                errorMsg = errorMsg,
                hasCandidates = candidates.isNotEmpty(),
                onBack = { vm.closeTvAiResultsPage() },
                onNextBatch = { vm.requestTvAiNextBatch() },
                onRetry = { vm.runTvAiSmartSearch(prompt) },
            )

            Spacer(Modifier.height(12.dp))

            if (candidates.isNotEmpty()) {
                LazyVerticalGrid(
                    columns = GridCells.Fixed(5),
                    state = vm.aiWaterfallGridState,
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth(),
                    contentPadding = PaddingValues(
                        start = 44.dp,
                        end = 44.dp,
                        top = 4.dp,
                        bottom = 36.dp,
                    ),
                    horizontalArrangement = Arrangement.spacedBy(18.dp),
                    verticalArrangement = Arrangement.spacedBy(20.dp),
                ) {
                    if (summary.isNotBlank()) {
                        item(key = "tv_ai_reason_banner", span = { GridItemSpan(maxLineSpan) }) {
                            TvAiRecommendationReasonCard(reasonText = summary)
                        }
                    }

                    itemsIndexed(
                        items = candidates,
                        key = { idx, cand -> "tv_ai_card_${cand.title}_$idx" },
                    ) { idx, cand ->
                        val vodItem = remember(cand, idx) { tvAiCandidateToVodItem(cand, idx) }
                        val posterUrl = remember(cand.poster) {
                            if (cand.poster.isNotBlank()) vm.repo.buildPosterProxyUrl(cand.poster) else ""
                        }
                        val fallbackKind = remember(vodItem) { PosterFallbackResolver.resolveForVod(vodItem) }

                        TvPosterTile(
                            item = vodItem,
                            posterUrl = posterUrl,
                            fallbackKind = fallbackKind,
                            onFocus = {},
                            onClick = { vm.openTvAiCandidateInSearch(cand.title) },
                            showSiteBadge = false,
                        )
                    }
                }
            } else if (thinking) {
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth(),
                    contentAlignment = Alignment.Center,
                ) {
                    Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        CircularProgressIndicator(color = TvCinema.AccentCyan)
                        Spacer(Modifier.height(12.dp))
                        Text(
                            text = "正在找片…",
                            color = TvCinema.TextMuted,
                            fontSize = 15.sp,
                        )
                    }
                }
            } else {
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxWidth(),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        text = errorMsg ?: "暂未找到相关作品",
                        color = if (errorMsg != null) TvCinema.Danger else TvCinema.TextMuted,
                        fontSize = 15.sp,
                    )
                }
            }
        }
    }
}

@Composable
private fun TvAiRecommendationReasonCard(reasonText: String) {
    val shape = RoundedCornerShape(16.dp)
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .clip(shape)
            .background(TvCinema.AccentCyan.copy(alpha = 0.11f))
            .border(0.85.dp, TvCinema.AccentCyanBorder, shape)
            .padding(horizontal = 18.dp, vertical = 13.dp),
        verticalAlignment = Alignment.Top,
        horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Icon(
            imageVector = Icons.Rounded.AutoAwesome,
            contentDescription = null,
            tint = TvCinema.AccentCyan,
            modifier = Modifier
                .padding(top = 2.dp)
                .size(17.dp),
        )
        Text(
            text = reasonText,
            color = TvCinema.TextPrimary,
            fontSize = 13.5.sp,
            lineHeight = 20.5.sp,
            modifier = Modifier.weight(1f),
        )
    }
}

@Composable
private fun TvAiQrLandingHero(
    lanInfo: NativeLanPushInfo?,
    lanStatusText: String,
    topBarFocus: FocusRequester,
    entryFocus: FocusRequester,
    onPickExample: (String) -> Unit,
    onRefreshQr: () -> Unit,
    modifier: Modifier = Modifier,
) {
    val jumpUpToTopBar = Modifier.onPreviewKeyEvent { evt ->
        if (evt.type == KeyEventType.KeyDown && evt.key == Key.DirectionUp) {
            runCatching { topBarFocus.requestFocus(); true }.getOrDefault(false)
        } else {
            false
        }
    }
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
                            contentDescription = "手机扫码 AI 找片",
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
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                Spacer(Modifier.height(8.dp))
                TvFocusCard(
                    onClick = onRefreshQr,
                    cornerRadius = 999.dp,
                    scaleOnFocus = 1.05f,
                    idleBg = TvCinema.GlassSubtle,
                    modifier = jumpUpToTopBar,
                ) { focused ->
                    Row(
                        modifier = Modifier.padding(horizontal = 14.dp, vertical = 6.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        Icon(
                            imageVector = Icons.Rounded.Refresh,
                            contentDescription = null,
                            tint = if (focused) TvCinema.AccentCyan else TvCinema.TextSecondary,
                            modifier = Modifier.size(14.dp),
                        )
                        Text(
                            text = "刷新二维码",
                            color = if (focused) TvCinema.AccentCyan else TvCinema.TextSecondary,
                            fontSize = 12.sp,
                        )
                    }
                }
            }

            Column(
                modifier = Modifier.weight(1f),
                verticalArrangement = Arrangement.spacedBy(12.dp),
            ) {
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    Icon(
                        imageVector = Icons.Rounded.QrCode2,
                        contentDescription = null,
                        tint = TvCinema.AccentCyan,
                        modifier = Modifier.size(22.dp),
                    )
                    Text(
                        text = "手机扫码输入",
                        color = TvCinema.TextPrimary,
                        fontSize = 20.sp,
                        fontWeight = FontWeight.Bold,
                    )
                }
                if (lanStatusText.isNotBlank()) {
                    Text(
                        text = lanStatusText,
                        color = TvCinema.TextSecondary,
                        fontSize = 13.5.sp,
                    )
                }

                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    TV_AI_DISCOVER_EXAMPLES.forEachIndexed { idx, sample ->
                        TvFocusCard(
                            onClick = { onPickExample(sample) },
                            cornerRadius = 12.dp,
                            scaleOnFocus = 1.02f,
                            idleBg = TvCinema.GlassSubtle,
                            modifier = Modifier
                                .fillMaxWidth()
                                .then(if (idx == 0) Modifier.focusRequester(entryFocus).then(jumpUpToTopBar) else Modifier),
                        ) { focused ->
                            Row(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(horizontal = 14.dp, vertical = 9.dp),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.spacedBy(8.dp),
                            ) {
                                Icon(
                                    imageVector = Icons.Rounded.AutoAwesome,
                                    contentDescription = null,
                                    tint = if (focused) TvCinema.AccentCyan else TvCinema.TextMuted,
                                    modifier = Modifier.size(15.dp),
                                )
                                Text(
                                    text = sample,
                                    color = if (focused) TvCinema.TextPrimary else TvCinema.TextSecondary,
                                    fontSize = 13.5.sp,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun TvAiResultsSecondaryTopBar(
    lanInfo: NativeLanPushInfo?,
    prompt: String,
    usedModel: String,
    thinking: Boolean,
    nextBatchLoading: Boolean,
    noMoreNotice: Boolean,
    errorMsg: String?,
    hasCandidates: Boolean,
    onBack: () -> Unit,
    onNextBatch: () -> Unit,
    onRetry: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 44.dp)
            .tvFrostedGlass(RoundedCornerShape(18.dp))
            .padding(horizontal = 16.dp, vertical = 11.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        TvFocusCard(
            onClick = onBack,
            cornerRadius = 999.dp,
            scaleOnFocus = 1.05f,
            idleBg = TvCinema.GlassSubtle,
        ) { focused ->
            Row(
                modifier = Modifier.padding(horizontal = 14.dp, vertical = 8.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                Icon(
                    imageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                    contentDescription = "返回",
                    tint = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                    modifier = Modifier.size(16.dp),
                )
                Text(
                    text = "返回",
                    color = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                    fontSize = 13.sp,
                    fontWeight = FontWeight.SemiBold,
                )
            }
        }

        Row(
            modifier = Modifier.weight(1f),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(10.dp),
        ) {
            Text(
                text = prompt,
                color = TvCinema.TextPrimary,
                fontSize = 17.sp,
                fontWeight = FontWeight.Bold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false),
            )
            if (usedModel.isNotBlank()) {
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(999.dp))
                        .background(TvCinema.GlassSubtle)
                        .border(0.7.dp, TvCinema.GlassBorder, RoundedCornerShape(999.dp))
                        .padding(horizontal = 9.dp, vertical = 3.dp),
                ) {
                    Text(
                        text = usedModel,
                        color = TvCinema.TextMuted,
                        fontSize = 11.sp,
                    )
                }
            }
            if (noMoreNotice) {
                Box(
                    modifier = Modifier
                        .clip(RoundedCornerShape(999.dp))
                        .background(TvCinema.GlassSubtle)
                        .border(0.7.dp, TvCinema.GlassBorder, RoundedCornerShape(999.dp))
                        .padding(horizontal = 10.dp, vertical = 3.dp),
                ) {
                    Text(
                        text = "没有更多了",
                        color = TvCinema.TextSecondary,
                        fontSize = 11.5.sp,
                    )
                }
            }
        }

        val url = lanInfo?.url.orEmpty()
        val miniQr = remember(url) {
            if (url.isNotBlank()) QrCodeBitmap.generate(url, 160) else null
        }
        if (miniQr != null) {
            Box(
                modifier = Modifier
                    .size(44.dp)
                    .clip(RoundedCornerShape(8.dp))
                    .background(Color.White)
                    .padding(3.dp),
                contentAlignment = Alignment.Center,
            ) {
                Image(
                    bitmap = miniQr.asImageBitmap(),
                    contentDescription = "扫码换词",
                    modifier = Modifier.fillMaxSize(),
                )
            }
        }

        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            if (hasCandidates) {
                TvFocusCard(
                    onClick = {
                        if (!thinking && !nextBatchLoading) onNextBatch()
                    },
                    cornerRadius = 999.dp,
                    scaleOnFocus = 1.05f,
                    style = TvFocusStyle.PrimaryCta,
                ) {
                    Row(
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(6.dp),
                    ) {
                        if (nextBatchLoading) {
                            CircularProgressIndicator(
                                color = TvCinema.OnPrimaryCta,
                                strokeWidth = 2.dp,
                                modifier = Modifier.size(14.dp),
                            )
                        } else {
                            Icon(
                                imageVector = Icons.Rounded.Refresh,
                                contentDescription = null,
                                tint = TvCinema.OnPrimaryCta,
                                modifier = Modifier.size(15.dp),
                            )
                        }
                        Text(
                            text = if (nextBatchLoading) "换一批中…" else "换一批",
                            color = TvCinema.OnPrimaryCta,
                            fontSize = 13.sp,
                            fontWeight = FontWeight.Bold,
                        )
                    }
                }
            }

            if (errorMsg != null) {
                TvFocusCard(
                    onClick = onRetry,
                    cornerRadius = 999.dp,
                    scaleOnFocus = 1.05f,
                    idleBg = TvCinema.GlassSubtle,
                ) { focused ->
                    Text(
                        text = "重试",
                        color = if (focused) TvCinema.AccentCyan else TvCinema.TextPrimary,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.padding(horizontal = 16.dp, vertical = 8.dp),
                    )
                }
            }
        }
    }
}
