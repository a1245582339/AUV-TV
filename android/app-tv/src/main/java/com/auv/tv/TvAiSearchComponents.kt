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
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.itemsIndexed
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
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
import com.auv.core.VodItem
import uniffi.auv_core_ffi.NativeLanPushInfo

internal val TV_AI_DISCOVER_EXAMPLES = listOf(
    "超级英雄电影",
    "复仇者联盟前四部",
    "主角在公交车上反复经历爆炸时间循环的国产剧",
    "适合周末夜晚看的高分烧脑反转悬疑电影",
    "画面治愈、节奏温柔的高分日本动画电影",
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
        siteName = cand.category.ifBlank { "AI 推荐" },
        isMetaSearch = true,
    )
}

@Composable
internal fun TvAiDiscoverStage(vm: TvViewModel) {
    val lanInfo by vm.lanAiSearchInfo.collectAsState()
    val lanStatusText by vm.lanAiSearchStatusText.collectAsState()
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

    BackHandler(
        enabled = candidates.isNotEmpty() || prompt.isNotBlank() || thinking,
    ) {
        vm.clearAiSearch()
    }

    Column(modifier = Modifier.fillMaxSize()) {
        val hasActiveQuery = prompt.isNotBlank() || thinking || candidates.isNotEmpty() || errorMsg != null
        if (!hasActiveQuery) {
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
                onPickExample = { sample -> vm.runTvAiSmartSearch(sample) },
                onRefreshQr = { vm.startLanAiSearchPush() },
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth()
                    .padding(horizontal = 44.dp),
            )
        } else {
            TvAiWaterfallHeaderBar(
                lanInfo = lanInfo,
                prompt = prompt,
                summary = summary,
                usedModel = usedModel,
                thinking = thinking,
                nextBatchLoading = nextBatchLoading,
                noMoreNotice = noMoreNotice,
                errorMsg = errorMsg,
                hasCandidates = candidates.isNotEmpty(),
                onNextBatch = { vm.requestTvAiNextBatch() },
                onResetToQr = { vm.clearAiSearch() },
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
                        top = 6.dp,
                        bottom = 36.dp,
                    ),
                    horizontalArrangement = Arrangement.spacedBy(18.dp),
                    verticalArrangement = Arrangement.spacedBy(20.dp),
                ) {
                    itemsIndexed(
                        items = candidates,
                        key = { idx, cand -> "tv_ai_card_${cand.title}_$idx" },
                    ) { idx, cand ->
                        val vodItem = remember(cand, idx) { tvAiCandidateToVodItem(cand, idx) }
                        val posterUrl = remember(cand.poster) {
                            if (cand.poster.isNotBlank()) vm.repo.buildPosterProxyUrl(cand.poster) else ""
                        }
                        val fallbackKind = remember(vodItem) { PosterFallbackResolver.resolveForVod(vodItem) }

                        Column(modifier = Modifier.fillMaxWidth()) {
                            TvPosterTile(
                                item = vodItem,
                                posterUrl = posterUrl,
                                fallbackKind = fallbackKind,
                                onFocus = {},
                                onClick = { vm.openTvAiCandidateInSearch(cand.title) },
                                showSiteBadge = false,
                            )
                            if (cand.reason.isNotBlank()) {
                                Spacer(Modifier.height(4.dp))
                                Text(
                                    text = cand.reason,
                                    color = TvCinema.TextMuted,
                                    fontSize = 11.5.sp,
                                    lineHeight = 15.sp,
                                    maxLines = 2,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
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
                            text = "AI 正在为你生成推荐卡片瀑布流…",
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
                        text = errorMsg ?: "暂未匹配到相关作品，请换一种描述重试",
                        color = TvCinema.TextMuted,
                        fontSize = 15.sp,
                    )
                }
            }
        }
    }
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
                        text = "手机扫码输入提示词，生成影视卡片瀑布流",
                        color = TvCinema.TextPrimary,
                        fontSize = 20.sp,
                        fontWeight = FontWeight.Bold,
                    )
                }
                Text(
                    text = lanStatusText.ifBlank {
                        "手机与电视处于同一局域网 Wi-Fi，用微信或系统相机扫码即可输入题材、系列或剧情描述"
                    },
                    color = TvCinema.TextSecondary,
                    fontSize = 13.5.sp,
                )

                Spacer(Modifier.height(4.dp))
                Text(
                    text = "或用遥控器直接试一试：",
                    color = TvCinema.TextMuted,
                    fontSize = 12.5.sp,
                )
                Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    TV_AI_DISCOVER_EXAMPLES.forEach { sample ->
                        TvFocusCard(
                            onClick = { onPickExample(sample) },
                            cornerRadius = 12.dp,
                            scaleOnFocus = 1.02f,
                            idleBg = TvCinema.GlassSubtle,
                            modifier = Modifier.fillMaxWidth(),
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
private fun TvAiWaterfallHeaderBar(
    lanInfo: NativeLanPushInfo?,
    prompt: String,
    summary: String,
    usedModel: String,
    thinking: Boolean,
    nextBatchLoading: Boolean,
    noMoreNotice: Boolean,
    errorMsg: String?,
    hasCandidates: Boolean,
    onNextBatch: () -> Unit,
    onResetToQr: () -> Unit,
    onRetry: () -> Unit,
) {
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 44.dp)
            .tvFrostedGlass(RoundedCornerShape(18.dp))
            .padding(horizontal = 18.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(16.dp),
    ) {
        val url = lanInfo?.url.orEmpty()
        val miniQr = remember(url) {
            if (url.isNotBlank()) QrCodeBitmap.generate(url, 160) else null
        }
        if (miniQr != null) {
            Box(
                modifier = Modifier
                    .size(54.dp)
                    .clip(RoundedCornerShape(10.dp))
                    .background(Color.White)
                    .padding(4.dp),
                contentAlignment = Alignment.Center,
            ) {
                Image(
                    bitmap = miniQr.asImageBitmap(),
                    contentDescription = "继续扫码换词",
                    modifier = Modifier.fillMaxSize(),
                )
            }
        }

        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(3.dp),
        ) {
            Text(
                text = "“$prompt”",
                color = TvCinema.TextPrimary,
                fontSize = 15.sp,
                fontWeight = FontWeight.Bold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(
                    text = when {
                        thinking -> "正在调用 AI 生成推荐片单…"
                        nextBatchLoading -> "正在换一批推荐作品…"
                        errorMsg != null -> errorMsg
                        noMoreNotice -> "${summary.ifBlank { "推荐片单" }} · 没有更多了"
                        summary.isNotBlank() -> "$summary · 点击海报跳转搜索片源"
                        else -> "手机扫码可随时更换提示词"
                    },
                    color = if (errorMsg != null) TvCinema.Danger else TvCinema.AccentCyan,
                    fontSize = 12.5.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (usedModel.isNotBlank()) {
                    Box(
                        modifier = Modifier
                            .clip(RoundedCornerShape(999.dp))
                            .background(TvCinema.GlassSubtle)
                            .border(0.7.dp, TvCinema.GlassBorder, RoundedCornerShape(999.dp))
                            .padding(horizontal = 8.dp, vertical = 2.dp),
                    ) {
                        Text(
                            text = usedModel,
                            color = TvCinema.TextMuted,
                            fontSize = 11.sp,
                        )
                    }
                }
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

            TvFocusCard(
                onClick = onResetToQr,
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
                        imageVector = Icons.Rounded.QrCode2,
                        contentDescription = null,
                        tint = if (focused) TvCinema.AccentCyan else TvCinema.TextSecondary,
                        modifier = Modifier.size(15.dp),
                    )
                    Text(
                        text = "扫码换词",
                        color = if (focused) TvCinema.AccentCyan else TvCinema.TextSecondary,
                        fontSize = 13.sp,
                        fontWeight = FontWeight.SemiBold,
                    )
                }
            }
        }
    }
}
