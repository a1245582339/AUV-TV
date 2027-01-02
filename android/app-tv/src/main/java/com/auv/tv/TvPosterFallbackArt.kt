package com.auv.tv

import android.content.Context
import android.graphics.Bitmap
import android.util.LruCache
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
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
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.min
import androidx.compose.ui.unit.sp
import androidx.core.graphics.drawable.toBitmap
import coil.compose.AsyncImage
import coil.imageLoader
import coil.request.ImageRequest
import coil.request.SuccessResult
import com.auv.core.AmbientPalette
import com.auv.core.AuvOfficialLinks
import com.auv.core.PosterFallbackKind
import com.auv.core.PosterFallbackResolver
import com.auv.core.SyncDriveProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/**
 * Unified poster renderer for 10ft Android TV:
 * Displays a crisp Netdisk logo card for netdisk items or AUV brand mark card for
 * regular VOD items whenever the cover image is missing, loading, or fails to load.
 */
@Composable
fun TvPosterImage(
    posterUrl: String,
    contentDescription: String?,
    fallbackKind: PosterFallbackKind,
    modifier: Modifier = Modifier,
    contentScale: ContentScale = ContentScale.Crop,
    allowHardware: Boolean = true,
    maxWidthPx: Int = 480,
    maxHeightPx: Int = 720,
    onSuccessBitmap: ((Bitmap) -> Unit)? = null,
) {
    val hasValidUrl = remember(posterUrl) { PosterFallbackResolver.hasUsablePosterUrl(posterUrl) }
    var imageLoaded by remember(posterUrl) { mutableStateOf(false) }
    var imageFailed by remember(posterUrl) { mutableStateOf(false) }
    val context = LocalContext.current

    Box(modifier = modifier) {
        if (!hasValidUrl || imageFailed || !imageLoaded) {
            TvPosterFallbackCanvas(
                kind = fallbackKind,
                modifier = Modifier.fillMaxSize(),
            )
        }
        if (hasValidUrl && !imageFailed) {
            val request = remember(posterUrl, allowHardware, maxWidthPx, maxHeightPx, onSuccessBitmap != null) {
                ImageRequest.Builder(context)
                    .data(posterUrl)
                    .apply {
                        if (maxWidthPx > 0 && maxHeightPx > 0) {
                            size(maxWidthPx, maxHeightPx)
                        }
                    }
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

/**
 * Downsampled pre-blurred bokeh texture + extracted ambient tint cached in RAM so Android TV
 * never executes costly full-screen GPU `RenderEffect` Gaussian blur shaders during 60fps animations.
 */
internal data class TvPreblurredBackdrop(
    val key: String,
    val blurredBitmap: ImageBitmap?,
    val ambientColor: Color,
)

internal object TvPreblurredBackdropCache {
    private const val THUMB_W = 48
    private const val THUMB_H = 72
    private const val BLUR_RADIUS = 8

    private val cache = object : LruCache<String, TvPreblurredBackdrop>(28) {}

    fun peek(cacheKey: String): TvPreblurredBackdrop? = synchronized(cache) {
        cache.get(cacheKey)
    }

    suspend fun loadOrCreate(
        context: Context,
        posterUrl: String,
        fallbackSeed: String,
    ): TvPreblurredBackdrop {
        val cleanUrl = posterUrl.trim()
        val cacheKey = if (cleanUrl.isNotEmpty()) cleanUrl else "seed::$fallbackSeed"
        peek(cacheKey)?.let { return it }

        val fallbackColor = Color(AmbientPalette.fallbackColorInt(fallbackSeed))
        if (!PosterFallbackResolver.hasUsablePosterUrl(cleanUrl)) {
            val fallbackEntry = TvPreblurredBackdrop(cacheKey, null, fallbackColor)
            synchronized(cache) { cache.put(cacheKey, fallbackEntry) }
            return fallbackEntry
        }

        val fetchedBitmap: Bitmap? = withContext(Dispatchers.IO) {
            runCatching {
                val req = ImageRequest.Builder(context)
                    .data(cleanUrl)
                    .size(THUMB_W, THUMB_H)
                    .allowHardware(false)
                    .build()
                val res = context.imageLoader.execute(req)
                if (res is SuccessResult) {
                    res.drawable.toBitmap(THUMB_W, THUMB_H, Bitmap.Config.ARGB_8888)
                } else {
                    null
                }
            }.getOrNull()
        }

        val entry = withContext(Dispatchers.Default) {
            if (fetchedBitmap == null) {
                TvPreblurredBackdrop(cacheKey, null, fallbackColor)
            } else {
                val sampledColor = Color(AmbientPalette.extractAmbientColorInt(fetchedBitmap, fallbackSeed))
                val blurred = createBoxBlurredBitmap(fetchedBitmap, radius = BLUR_RADIUS, passes = 2)
                TvPreblurredBackdrop(cacheKey, blurred.asImageBitmap(), sampledColor)
            }
        }
        synchronized(cache) {
            cache.put(cacheKey, entry)
        }
        return entry
    }

    private fun createBoxBlurredBitmap(src: Bitmap, radius: Int, passes: Int): Bitmap {
        val w = src.width.coerceAtLeast(2)
        val h = src.height.coerceAtLeast(2)
        val total = w * h
        var pixels = IntArray(total)
        var scratch = IntArray(total)
        src.getPixels(pixels, 0, w, 0, 0, w, h)

        val div = radius * 2 + 1
        repeat(passes.coerceAtLeast(1)) {
            // Horizontal pass
            for (y in 0 until h) {
                val rowOff = y * w
                var rSum = 0
                var gSum = 0
                var bSum = 0
                for (i in -radius..radius) {
                    val px = pixels[rowOff + i.coerceIn(0, w - 1)]
                    rSum += (px shr 16) and 0xFF
                    gSum += (px shr 8) and 0xFF
                    bSum += px and 0xFF
                }
                for (x in 0 until w) {
                    scratch[rowOff + x] = (0xFF shl 24) or
                        ((rSum / div) shl 16) or
                        ((gSum / div) shl 8) or
                        (bSum / div)
                    val outPx = pixels[rowOff + (x - radius).coerceIn(0, w - 1)]
                    val inPx = pixels[rowOff + (x + radius + 1).coerceIn(0, w - 1)]
                    rSum += ((inPx shr 16) and 0xFF) - ((outPx shr 16) and 0xFF)
                    gSum += ((inPx shr 8) and 0xFF) - ((outPx shr 8) and 0xFF)
                    bSum += (inPx and 0xFF) - (outPx and 0xFF)
                }
            }
            // Vertical pass
            for (x in 0 until w) {
                var rSum = 0
                var gSum = 0
                var bSum = 0
                for (i in -radius..radius) {
                    val px = scratch[i.coerceIn(0, h - 1) * w + x]
                    rSum += (px shr 16) and 0xFF
                    gSum += (px shr 8) and 0xFF
                    bSum += px and 0xFF
                }
                for (y in 0 until h) {
                    pixels[y * w + x] = (0xFF shl 24) or
                        ((rSum / div) shl 16) or
                        ((gSum / div) shl 8) or
                        (bSum / div)
                    val outPx = scratch[(y - radius).coerceIn(0, h - 1) * w + x]
                    val inPx = scratch[(y + radius + 1).coerceIn(0, h - 1) * w + x]
                    rSum += ((inPx shr 16) and 0xFF) - ((outPx shr 16) and 0xFF)
                    gSum += ((inPx shr 8) and 0xFF) - ((outPx shr 8) and 0xFF)
                    bSum += (inPx and 0xFF) - (outPx and 0xFF)
                }
            }
        }
        return Bitmap.createBitmap(pixels, w, h, Bitmap.Config.ARGB_8888)
    }
}

@Composable
fun TvPosterFallbackCanvas(
    kind: PosterFallbackKind,
    modifier: Modifier = Modifier,
) {
    val palette = remember(kind) { tvFallbackPalette(kind) }

    BoxWithConstraints(
        modifier = modifier
            .background(
                Brush.linearGradient(
                    colors = listOf(palette.bgTop, palette.bgBottom),
                    start = Offset(0f, 0f),
                    end = Offset(480f, 720f),
                ),
            ),
        contentAlignment = Alignment.Center,
    ) {
        val minDim = min(maxWidth, maxHeight)
        val isTiny = minDim < 72.dp
        val isCompact = minDim < 126.dp
        val medallionSize = when {
            isTiny -> (minDim * 0.56f).coerceIn(28.dp, 42.dp)
            isCompact -> (minDim * 0.44f).coerceIn(46.dp, 58.dp)
            else -> (minDim * 0.38f).coerceIn(58.dp, 82.dp)
        }

        Canvas(modifier = Modifier.fillMaxSize()) {
            val w = size.width
            val h = size.height
            val maxSide = maxOf(w, h).coerceAtLeast(1f)
            drawRect(
                brush = Brush.radialGradient(
                    colors = listOf(palette.glowPrimary, Color.Transparent),
                    center = Offset(w * 0.22f, h * 0.20f),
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
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 8.dp),
        ) {
            val badgeShape = RoundedCornerShape((medallionSize.value * 0.26f).dp)
            val brandLogoRes = remember(kind) { AuvOfficialLinks.netdiskLogoDrawableRes(kind) }
            Box(
                modifier = Modifier
                    .size(medallionSize)
                    .clip(badgeShape)
                    .then(
                        if (brandLogoRes != null) {
                            Modifier
                                .background(Color.White)
                                .border(0.9.dp, Color(0x3DFFFFFF), badgeShape)
                        } else {
                            Modifier
                                .background(palette.medallionBrush)
                                .border(1.dp, palette.medallionBorder, badgeShape)
                        },
                    ),
                contentAlignment = Alignment.Center,
            ) {
                if (brandLogoRes != null) {
                    Image(
                        painter = painterResource(id = brandLogoRes),
                        contentDescription = kind.label,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.fillMaxSize(),
                    )
                } else {
                    TvFallbackEmblem(kind = kind, size = medallionSize * 0.68f)
                }
            }
            if (!isTiny) {
                Spacer(Modifier.height(if (isCompact) 7.dp else 10.dp))
                Text(
                    text = kind.label,
                    color = palette.labelColor,
                    fontSize = if (isCompact) 11.sp else 12.5.sp,
                    fontWeight = FontWeight.SemiBold,
                    letterSpacing = 0.6.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

private data class TvFallbackPalette(
    val bgTop: Color,
    val bgBottom: Color,
    val glowPrimary: Color,
    val glowSecondary: Color,
    val medallionBrush: Brush,
    val medallionBorder: Color,
    val labelColor: Color,
)

private fun tvFallbackPalette(kind: PosterFallbackKind): TvFallbackPalette = when (kind) {
    PosterFallbackKind.QUARK -> TvFallbackPalette(
        bgTop = Color(0xFF131B38),
        bgBottom = Color(0xFF0A0F1E),
        glowPrimary = Color(0x454F46E5),
        glowSecondary = Color(0x3606B6D4),
        medallionBrush = Brush.linearGradient(listOf(Color(0xFF2563EB), Color(0xFF6D28D9))),
        medallionBorder = Color(0x8093C5FD),
        labelColor = Color(0xFFC7D2FE),
    )
    PosterFallbackKind.UC -> TvFallbackPalette(
        bgTop = Color(0xFF241612),
        bgBottom = Color(0xFF0C0F19),
        glowPrimary = Color(0x47FF6A00),
        glowSecondary = Color(0x28FFB020),
        medallionBrush = Brush.linearGradient(listOf(Color(0xFFFF6A00), Color(0xFFFF9500))),
        medallionBorder = Color(0x85FDBA74),
        labelColor = Color(0xFFFED7AA),
    )
    PosterFallbackKind.BAIDU -> TvFallbackPalette(
        bgTop = Color(0xFF101D38),
        bgBottom = Color(0xFF0B0F1A),
        glowPrimary = Color(0x4206A7FF),
        glowSecondary = Color(0x30EF4444),
        medallionBrush = Brush.linearGradient(listOf(Color(0xFF1D4ED8), Color(0xFF0284C7))),
        medallionBorder = Color(0x807DD3FC),
        labelColor = Color(0xFFBAE6FD),
    )
    PosterFallbackKind.ALI -> TvFallbackPalette(
        bgTop = Color(0xFF131B36),
        bgBottom = Color(0xFF0A101E),
        glowPrimary = Color(0x44446DF6),
        glowSecondary = Color(0x3806B6D4),
        medallionBrush = Brush.linearGradient(listOf(Color(0xFF446DF6), Color(0xFF06B6D4))),
        medallionBorder = Color(0x8067E8F9),
        labelColor = Color(0xFFCFFAFE),
    )
    PosterFallbackKind.PAN123 -> TvFallbackPalette(
        bgTop = Color(0xFF0F1E36),
        bgBottom = Color(0xFF090E1A),
        glowPrimary = Color(0x441677FF),
        glowSecondary = Color(0x3238BDF8),
        medallionBrush = Brush.linearGradient(listOf(Color(0xFF1677FF), Color(0xFF38BDF8))),
        medallionBorder = Color(0x807DD3FC),
        labelColor = Color(0xFFBAE6FD),
    )
    PosterFallbackKind.TIANYI -> TvFallbackPalette(
        bgTop = Color(0xFF1B1733),
        bgBottom = Color(0xFF0A0F1B),
        glowPrimary = Color(0x3DF97316),
        glowSecondary = Color(0x363B82F6),
        medallionBrush = Brush.linearGradient(listOf(Color(0xFF2563EB), Color(0xFF0EA5E9))),
        medallionBorder = Color(0x8093C5FD),
        labelColor = Color(0xFFDBEAFE),
    )
    PosterFallbackKind.YIDONG -> TvFallbackPalette(
        bgTop = Color(0xFF0E2034),
        bgBottom = Color(0xFF090F1A),
        glowPrimary = Color(0x400EA5E9),
        glowSecondary = Color(0x3222C55E),
        medallionBrush = Brush.linearGradient(listOf(Color(0xFF0284C7), Color(0xFF10B981))),
        medallionBorder = Color(0x806EE7B7),
        labelColor = Color(0xFFD1FAE5),
    )
    PosterFallbackKind.XUNLEI -> TvFallbackPalette(
        bgTop = Color(0xFF0F1F38),
        bgBottom = Color(0xFF0A0F1A),
        glowPrimary = Color(0x450091FF),
        glowSecondary = Color(0x3022D3EE),
        medallionBrush = Brush.linearGradient(listOf(Color(0xFF0077FF), Color(0xFF22D3EE))),
        medallionBorder = Color(0x8067E8F9),
        labelColor = Color(0xFFCFFAFE),
    )
    PosterFallbackKind.GENERIC_NETDISK -> TvFallbackPalette(
        bgTop = Color(0xFF111D32),
        bgBottom = Color(0xFF0A0F1B),
        glowPrimary = Color(0x3A22D3EE),
        glowSecondary = Color(0x2B3B82F6),
        medallionBrush = Brush.linearGradient(listOf(Color(0xFF0E7490), Color(0xFF2563EB))),
        medallionBorder = Color(0x8067E8F9),
        labelColor = Color(0xFFA5F3FC),
    )
    PosterFallbackKind.AUV_APP -> TvFallbackPalette(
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
private fun TvFallbackEmblem(kind: PosterFallbackKind, size: Dp) {
    when (kind) {
        PosterFallbackKind.AUV_APP -> {
            TvAuvBrandMark(size = size)
        }
        else -> {
            val logoRes = remember(kind) { AuvOfficialLinks.netdiskLogoDrawableRes(kind) }
            if (logoRes != null) {
                Image(
                    painter = painterResource(id = logoRes),
                    contentDescription = kind.label,
                    contentScale = ContentScale.Crop,
                    modifier = Modifier.size(size),
                )
            } else {
                Icon(
                    imageVector = Icons.Rounded.Cloud,
                    contentDescription = kind.label,
                    tint = Color.White,
                    modifier = Modifier.size(size * 0.92f),
                )
            }
        }
    }
}

/**
 * Official bundled brand logo badge for Android TV Settings & Sync Drive Picker.
 */
@Composable
fun TvNetdiskBrandBadge(
    provider: SyncDriveProvider,
    size: Dp = 34.dp,
    modifier: Modifier = Modifier,
) {
    val logoRes = remember(provider) { AuvOfficialLinks.netdiskLogoDrawableRes(provider) }
    val shape = RoundedCornerShape((size.value * 0.25f).dp)
    Box(
        modifier = modifier
            .size(size)
            .clip(shape)
            .background(Color.White)
            .border(0.6.dp, Color(0x2EFFFFFF), shape),
        contentAlignment = Alignment.Center,
    ) {
        Image(
            painter = painterResource(id = logoRes),
            contentDescription = provider.displayName,
            contentScale = ContentScale.Crop,
            modifier = Modifier.fillMaxSize(),
        )
    }
}
