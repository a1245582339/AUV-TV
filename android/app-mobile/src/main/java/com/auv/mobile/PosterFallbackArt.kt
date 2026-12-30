package com.auv.mobile

import android.graphics.Bitmap
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Cloud
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.min
import androidx.compose.ui.unit.sp
import androidx.core.graphics.drawable.toBitmap
import coil.compose.AsyncImage
import coil.request.ImageRequest
import com.auv.core.AuvOfficialLinks
import com.auv.core.PosterFallbackKind
import com.auv.core.PosterFallbackResolver
import com.auv.core.SyncDriveProvider

/**
 * Unified poster renderer for Mobile & Tablet:
 * - Renders a clean, brand-matched fallback cover (Netdisk logo for netdisk items,
 *   AUV brand mark artwork for non-netdisk items) whenever the poster URL is missing,
 *   still loading, or fails to load.
 */
@Composable
fun CinemaPosterImage(
    posterUrl: String,
    contentDescription: String?,
    fallbackKind: PosterFallbackKind,
    modifier: Modifier = Modifier,
    contentScale: ContentScale = ContentScale.Crop,
    allowHardware: Boolean = true,
    onSuccessBitmap: ((Bitmap) -> Unit)? = null,
) {
    val hasValidUrl = remember(posterUrl) { PosterFallbackResolver.hasUsablePosterUrl(posterUrl) }
    var imageLoaded by remember(posterUrl) { mutableStateOf(false) }
    var imageFailed by remember(posterUrl) { mutableStateOf(false) }
    val context = LocalContext.current

    Box(modifier = modifier) {
        if (!hasValidUrl || imageFailed || !imageLoaded) {
            CinemaPosterFallbackCanvas(
                kind = fallbackKind,
                modifier = Modifier.fillMaxSize(),
            )
        }
        if (hasValidUrl && !imageFailed) {
            val request = remember(posterUrl, allowHardware, onSuccessBitmap != null) {
                ImageRequest.Builder(context)
                    .data(posterUrl)
                    .allowHardware(allowHardware && onSuccessBitmap == null)
                    .build()
            }
            AsyncImage(
                model = request,
                contentDescription = contentDescription,
                contentScale = contentScale,
                onSuccess = { state ->
                    imageLoaded = true
                    if (onSuccessBitmap != null) {
                        runCatching { onSuccessBitmap(state.result.drawable.toBitmap()) }
                    }
                },
                onError = {
                    imageFailed = true
                },
                modifier = Modifier.fillMaxSize(),
            )
        }
    }
}

@Composable
fun CinemaPosterFallbackCanvas(
    kind: PosterFallbackKind,
    modifier: Modifier = Modifier,
) {
    val palette = remember(kind) { mobileFallbackPalette(kind) }

    BoxWithConstraints(
        modifier = modifier
            .background(
                Brush.linearGradient(
                    colors = listOf(palette.bgTop, palette.bgBottom),
                    start = Offset(0f, 0f),
                    end = Offset(420f, 640f),
                ),
            ),
        contentAlignment = Alignment.Center,
    ) {
        val minDim = min(maxWidth, maxHeight)
        val isTiny = minDim < 72.dp
        val isCompact = minDim < 112.dp
        val medallionSize = when {
            isTiny -> (minDim * 0.54f).coerceIn(28.dp, 40.dp)
            isCompact -> (minDim * 0.44f).coerceIn(42.dp, 54.dp)
            else -> (minDim * 0.38f).coerceIn(52.dp, 76.dp)
        }

        // Subtle dual ambient glow + fine inner vignette
        Canvas(modifier = Modifier.fillMaxSize()) {
            val w = size.width
            val h = size.height
            val maxSide = maxOf(w, h).coerceAtLeast(1f)
            drawRect(
                brush = Brush.radialGradient(
                    colors = listOf(palette.glowPrimary, Color.Transparent),
                    center = Offset(w * 0.22f, h * 0.22f),
                    radius = maxSide * 0.72f,
                ),
            )
            drawRect(
                brush = Brush.radialGradient(
                    colors = listOf(palette.glowSecondary, Color.Transparent),
                    center = Offset(w * 0.84f, h * 0.80f),
                    radius = maxSide * 0.68f,
                ),
            )
        }

        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.Center,
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 6.dp),
        ) {
            val badgeShape = RoundedCornerShape((medallionSize.value * 0.28f).dp)
            Box(
                modifier = Modifier
                    .size(medallionSize)
                    .clip(badgeShape)
                    .background(palette.medallionBrush)
                    .border(0.9.dp, palette.medallionBorder, badgeShape),
                contentAlignment = Alignment.Center,
            ) {
                MobileFallbackEmblem(kind = kind, size = medallionSize * 0.68f)
            }
            if (!isTiny) {
                Spacer(Modifier.height(if (isCompact) 6.dp else 9.dp))
                Text(
                    text = kind.label,
                    color = palette.labelColor,
                    fontSize = if (isCompact) 10.sp else 11.5.sp,
                    fontWeight = FontWeight.SemiBold,
                    letterSpacing = 0.5.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

private data class MobileFallbackPalette(
    val bgTop: Color,
    val bgBottom: Color,
    val glowPrimary: Color,
    val glowSecondary: Color,
    val medallionBrush: Brush,
    val medallionBorder: Color,
    val labelColor: Color,
)

private fun mobileFallbackPalette(kind: PosterFallbackKind): MobileFallbackPalette = when (kind) {
    PosterFallbackKind.QUARK -> MobileFallbackPalette(
        bgTop = Color(0xFF131B38),
        bgBottom = Color(0xFF0A0F1E),
        glowPrimary = Color(0x454F46E5),
        glowSecondary = Color(0x3606B6D4),
        medallionBrush = Brush.linearGradient(listOf(Color(0xFF2563EB), Color(0xFF6D28D9))),
        medallionBorder = Color(0x8093C5FD),
        labelColor = Color(0xFFC7D2FE),
    )
    PosterFallbackKind.UC -> MobileFallbackPalette(
        bgTop = Color(0xFF241612),
        bgBottom = Color(0xFF0C0F19),
        glowPrimary = Color(0x47FF6A00),
        glowSecondary = Color(0x28FFB020),
        medallionBrush = Brush.linearGradient(listOf(Color(0xFFFF6A00), Color(0xFFFF9500))),
        medallionBorder = Color(0x85FDBA74),
        labelColor = Color(0xFFFED7AA),
    )
    PosterFallbackKind.BAIDU -> MobileFallbackPalette(
        bgTop = Color(0xFF101D38),
        bgBottom = Color(0xFF0B0F1A),
        glowPrimary = Color(0x4206A7FF),
        glowSecondary = Color(0x30EF4444),
        medallionBrush = Brush.linearGradient(listOf(Color(0xFF1D4ED8), Color(0xFF0284C7))),
        medallionBorder = Color(0x807DD3FC),
        labelColor = Color(0xFFBAE6FD),
    )
    PosterFallbackKind.ALI -> MobileFallbackPalette(
        bgTop = Color(0xFF131B36),
        bgBottom = Color(0xFF0A101E),
        glowPrimary = Color(0x44446DF6),
        glowSecondary = Color(0x3806B6D4),
        medallionBrush = Brush.linearGradient(listOf(Color(0xFF446DF6), Color(0xFF06B6D4))),
        medallionBorder = Color(0x8067E8F9),
        labelColor = Color(0xFFCFFAFE),
    )
    PosterFallbackKind.PAN123 -> MobileFallbackPalette(
        bgTop = Color(0xFF0F1E36),
        bgBottom = Color(0xFF090E1A),
        glowPrimary = Color(0x441677FF),
        glowSecondary = Color(0x3238BDF8),
        medallionBrush = Brush.linearGradient(listOf(Color(0xFF1677FF), Color(0xFF38BDF8))),
        medallionBorder = Color(0x807DD3FC),
        labelColor = Color(0xFFBAE6FD),
    )
    PosterFallbackKind.TIANYI -> MobileFallbackPalette(
        bgTop = Color(0xFF1B1733),
        bgBottom = Color(0xFF0A0F1B),
        glowPrimary = Color(0x3DF97316),
        glowSecondary = Color(0x363B82F6),
        medallionBrush = Brush.linearGradient(listOf(Color(0xFF2563EB), Color(0xFF0EA5E9))),
        medallionBorder = Color(0x8093C5FD),
        labelColor = Color(0xFFDBEAFE),
    )
    PosterFallbackKind.YIDONG -> MobileFallbackPalette(
        bgTop = Color(0xFF0E2034),
        bgBottom = Color(0xFF090F1A),
        glowPrimary = Color(0x400EA5E9),
        glowSecondary = Color(0x3222C55E),
        medallionBrush = Brush.linearGradient(listOf(Color(0xFF0284C7), Color(0xFF10B981))),
        medallionBorder = Color(0x806EE7B7),
        labelColor = Color(0xFFD1FAE5),
    )
    PosterFallbackKind.XUNLEI -> MobileFallbackPalette(
        bgTop = Color(0xFF0F1F38),
        bgBottom = Color(0xFF0A0F1A),
        glowPrimary = Color(0x450091FF),
        glowSecondary = Color(0x3022D3EE),
        medallionBrush = Brush.linearGradient(listOf(Color(0xFF0077FF), Color(0xFF22D3EE))),
        medallionBorder = Color(0x8067E8F9),
        labelColor = Color(0xFFCFFAFE),
    )
    PosterFallbackKind.GENERIC_NETDISK -> MobileFallbackPalette(
        bgTop = Color(0xFF111D32),
        bgBottom = Color(0xFF0A0F1B),
        glowPrimary = Color(0x3A22D3EE),
        glowSecondary = Color(0x2B3B82F6),
        medallionBrush = Brush.linearGradient(listOf(Color(0xFF0E7490), Color(0xFF2563EB))),
        medallionBorder = Color(0x8067E8F9),
        labelColor = Color(0xFFA5F3FC),
    )
    PosterFallbackKind.AUV_APP -> MobileFallbackPalette(
        bgTop = Color(0xFF151E33),
        bgBottom = Color(0xFF0B0F19),
        glowPrimary = Color(0x36FF5F03),
        glowSecondary = Color(0x2E05D5F0),
        medallionBrush = Brush.linearGradient(listOf(Color(0xE8141D31), Color(0xE80B101D))),
        medallionBorder = Color(0x4594E2FF),
        labelColor = Color(0xFF9FB2CE),
    )
}

@Composable
private fun MobileFallbackEmblem(kind: PosterFallbackKind, size: Dp) {
    when (kind) {
        PosterFallbackKind.AUV_APP -> {
            AuvBrandMark(size = size)
        }
        PosterFallbackKind.QUARK -> {
            // Quark distinctive orbital ring + luminous core + tail
            Canvas(modifier = Modifier.size(size)) {
                val w = this.size.width
                val h = this.size.height
                val stroke = w * 0.13f
                drawCircle(
                    color = Color.White,
                    radius = w * 0.30f,
                    center = Offset(w * 0.48f, h * 0.48f),
                    style = Stroke(width = stroke),
                )
                rotate(degrees = -28f, pivot = Offset(w * 0.50f, h * 0.50f)) {
                    drawOval(
                        color = Color(0xCC67E8F9),
                        topLeft = Offset(w * 0.06f, h * 0.33f),
                        size = Size(w * 0.88f, h * 0.34f),
                        style = Stroke(width = stroke * 0.72f),
                    )
                }
                drawLine(
                    color = Color.White,
                    start = Offset(w * 0.62f, h * 0.62f),
                    end = Offset(w * 0.84f, h * 0.84f),
                    strokeWidth = stroke,
                    cap = StrokeCap.Round,
                )
            }
        }
        PosterFallbackKind.UC -> {
            Text(
                text = "UC",
                color = Color.White,
                fontSize = (size.value * 0.54f).sp,
                fontWeight = FontWeight.Black,
                letterSpacing = (-0.5).sp,
            )
        }
        PosterFallbackKind.BAIDU -> {
            // Baidu cloud silhouette with red accent dot
            Canvas(modifier = Modifier.size(size)) {
                val w = this.size.width
                val h = this.size.height
                val stroke = w * 0.11f
                drawCircle(
                    color = Color.White,
                    radius = w * 0.24f,
                    center = Offset(w * 0.36f, h * 0.56f),
                    style = Stroke(width = stroke),
                )
                drawCircle(
                    color = Color.White,
                    radius = w * 0.20f,
                    center = Offset(w * 0.66f, h * 0.56f),
                    style = Stroke(width = stroke),
                )
                drawCircle(
                    color = Color(0xFFFF4D4F),
                    radius = w * 0.13f,
                    center = Offset(w * 0.52f, h * 0.34f),
                )
            }
        }
        PosterFallbackKind.ALI -> {
            // Aliyun Drive clean rounded cloud-arc emblem
            Canvas(modifier = Modifier.size(size)) {
                val w = this.size.width
                val h = this.size.height
                val stroke = w * 0.12f
                drawRoundRect(
                    color = Color.White,
                    topLeft = Offset(w * 0.12f, h * 0.36f),
                    size = Size(w * 0.76f, h * 0.42f),
                    cornerRadius = CornerRadius(h * 0.21f, h * 0.21f),
                    style = Stroke(width = stroke),
                )
                drawArc(
                    color = Color.White,
                    startAngle = 195f,
                    sweepAngle = 150f,
                    useCenter = false,
                    topLeft = Offset(w * 0.26f, h * 0.16f),
                    size = Size(w * 0.48f, h * 0.46f),
                    style = Stroke(width = stroke, cap = StrokeCap.Round),
                )
            }
        }
        PosterFallbackKind.PAN123 -> {
            Text(
                text = "123",
                color = Color.White,
                fontSize = (size.value * 0.44f).sp,
                fontWeight = FontWeight.Black,
                letterSpacing = (-0.6).sp,
            )
        }
        PosterFallbackKind.XUNLEI -> {
            // Lightning bolt mark
            Canvas(modifier = Modifier.size(size)) {
                val w = this.size.width
                val h = this.size.height
                val bolt = Path().apply {
                    moveTo(w * 0.58f, h * 0.10f)
                    lineTo(w * 0.22f, h * 0.54f)
                    lineTo(w * 0.48f, h * 0.54f)
                    lineTo(w * 0.38f, h * 0.90f)
                    lineTo(w * 0.78f, h * 0.44f)
                    lineTo(w * 0.52f, h * 0.44f)
                    close()
                }
                drawPath(bolt, color = Color.White)
            }
        }
        PosterFallbackKind.TIANYI,
        PosterFallbackKind.YIDONG,
        PosterFallbackKind.GENERIC_NETDISK,
        -> {
            Icon(
                imageVector = Icons.Rounded.Cloud,
                contentDescription = kind.label,
                tint = Color.White,
                modifier = Modifier.size(size * 0.92f),
            )
        }
    }
}

/**
 * Compact authentic brand-colored icon badge for each netdisk provider (Quark, UC, Baidu, Ali, 123).
 * Used in Settings account rows and multi-device sync drive pickers.
 */
@Composable
fun MobileNetdiskBrandBadge(
    provider: SyncDriveProvider,
    size: Dp = 36.dp,
    modifier: Modifier = Modifier,
) {
    val kind = remember(provider) { AuvOfficialLinks.toFallbackKind(provider) }
    val palette = remember(kind) { mobileFallbackPalette(kind) }
    val cornerRadius = (size.value * 0.28f).dp
    val shape = RoundedCornerShape(cornerRadius)
    Box(
        modifier = modifier
            .size(size)
            .clip(shape)
            .background(palette.medallionBrush)
            .border(0.85.dp, palette.medallionBorder, shape),
        contentAlignment = Alignment.Center,
    ) {
        MobileFallbackEmblem(kind = kind, size = size * 0.68f)
    }
}
