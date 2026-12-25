package com.auv.tv

import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathFillType
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.zIndex

/**
 * Translucent Frosted Glass (visionOS × Apple TV+) Cinema Design Tokens for 10ft Android TV.
 * Zero golden/amber tint — pure bright white focus rings & primary actions, cool silver-ice
 * metadata, translucent frosted glass surfaces (0x14FFFFFF~0x26FFFFFF) and specular borders.
 */
object TvCinema {
    val BgCanvas = Color(0xFF07080C)
    val BgDeep = Color(0xFF040508)
    val SurfaceCard = Color(0xE011141E)
    val SurfaceElevated = Color(0x28FFFFFF)
    val GlassIdle = Color(0x1CFFFFFF)
    val GlassSubtle = Color(0x14FFFFFF)
    val GlassDark = Color(0xCC0A0D15)
    val GlassBorder = Color(0x2CFFFFFF)

    val GlassStrokeTop = Color(0x38FFFFFF)
    val GlassStrokeBottom = Color(0x12FFFFFF)

    // Primary focus & active states: crisp pure white with obsidian ink
    val FocusWhite = Color(0xFFFFFFFF)
    val OnFocusWhite = Color(0xFF08090E)

    val TextPrimary = Color(0xFFFFFFFF)
    val TextSecondary = Color(0xCCFFFFFF)
    val TextMuted = Color(0x85FFFFFF)
    val IceCrystal = Color(0xFFE2E8F0)
    val SilverMist = Color(0xFFCBD5E1)
    val LiveRed = Color(0xFFEF4444)
    val Danger = Color(0xFFF87171)
    val Success = Color(0xFF4ADE80)

    val GlassSurfaceBrush = Brush.verticalGradient(
        listOf(Color(0x24FFFFFF), Color(0x14FFFFFF)),
    )
    val GlassElevatedBrush = Brush.verticalGradient(
        listOf(Color(0x30FFFFFF), Color(0x1AFFFFFF)),
    )
    val GlassModalBrush = Brush.verticalGradient(
        listOf(Color(0xEE151926), Color(0xF50C0F18)),
    )
    val GlassBorderBrush = Brush.verticalGradient(
        listOf(GlassStrokeTop, GlassStrokeBottom),
    )
}

fun Modifier.tvFrostedGlass(
    shape: Shape = RoundedCornerShape(16.dp),
    elevated: Boolean = false,
    borderWidth: Dp = 0.9.dp,
): Modifier = this
    .clip(shape)
    .background(if (elevated) TvCinema.GlassElevatedBrush else TvCinema.GlassSurfaceBrush)
    .border(borderWidth, TvCinema.GlassBorderBrush, shape)

fun Modifier.tvFrostedModal(
    shape: Shape = RoundedCornerShape(22.dp),
): Modifier = this
    .clip(shape)
    .background(TvCinema.GlassModalBrush)
    .border(1.1.dp, TvCinema.GlassBorderBrush, shape)

private val TvCinemaColors = darkColorScheme(
    primary = TvCinema.FocusWhite,
    onPrimary = TvCinema.OnFocusWhite,
    secondary = TvCinema.SurfaceElevated,
    onSecondary = TvCinema.TextPrimary,
    background = TvCinema.BgCanvas,
    onBackground = TvCinema.TextPrimary,
    surface = TvCinema.SurfaceCard,
    onSurface = TvCinema.TextPrimary,
    error = TvCinema.Danger,
)

@Composable
fun AuvTvTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = TvCinemaColors, content = content)
}

/**
 * Hardware-accelerated (`graphicsLayer`), 10ft D-Pad focusable frosted glass surface.
 * Uses pure crisp white ring + dark ink inversion on focus and gradient glass sheen when idle.
 */
@Composable
fun TvFocusCard(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    cornerRadius: Dp = 14.dp,
    scaleOnFocus: Float = 1.05f,
    idleBg: Color = TvCinema.GlassIdle,
    focusedBg: Color = TvCinema.SurfaceElevated,
    selected: Boolean = false,
    invertOnFocus: Boolean = false,
    useFrostedSelection: Boolean = false,
    showIdleBorder: Boolean = true,
    onFocused: (() -> Unit)? = null,
    content: @Composable BoxScope.(focused: Boolean) -> Unit,
) {
    var focused by remember { mutableStateOf(false) }
    val scale by animateFloatAsState(
        targetValue = if (focused) scaleOnFocus else 1f,
        animationSpec = spring(stiffness = Spring.StiffnessMediumLow),
        label = "tvFocusPop",
    )
    val shape = RoundedCornerShape(cornerRadius)
    val fillBrush: Brush = when {
        focused && invertOnFocus -> SolidColor(TvCinema.FocusWhite)
        focused -> SolidColor(focusedBg)
        selected && useFrostedSelection -> SolidColor(Color(0x2AFFFFFF))
        selected && invertOnFocus -> SolidColor(Color(0xEBFFFFFF))
        selected -> TvCinema.GlassElevatedBrush
        idleBg == Color.Transparent -> SolidColor(Color.Transparent)
        idleBg == TvCinema.FocusWhite -> SolidColor(TvCinema.FocusWhite)
        else -> Brush.verticalGradient(
            listOf(
                idleBg.copy(alpha = (idleBg.alpha * 1.15f).coerceIn(0.14f, 0.92f)),
                idleBg.copy(alpha = (idleBg.alpha * 0.78f).coerceIn(0.10f, 0.88f)),
            ),
        )
    }
    val borderBrush: Brush = when {
        focused -> SolidColor(Color(0xF2FFFFFF))
        selected && useFrostedSelection -> SolidColor(Color(0x66FFFFFF))
        selected -> SolidColor(Color(0x75FFFFFF))
        showIdleBorder -> TvCinema.GlassBorderBrush
        else -> SolidColor(Color.Transparent)
    }
    val borderWidth = when {
        focused -> 2.dp
        selected && useFrostedSelection -> 1.dp
        showIdleBorder || selected -> 0.85.dp
        else -> 0.dp
    }

    Box(
        modifier = modifier
            .zIndex(if (focused) 1f else 0f)
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .clip(shape)
            .background(fillBrush)
            .onFocusChanged {
                focused = it.isFocused
                if (it.isFocused) onFocused?.invoke()
            }
            .onPreviewKeyEvent { evt ->
                if (evt.type == KeyEventType.KeyUp &&
                    (evt.key == Key.DirectionCenter || evt.key == Key.Enter || evt.key == Key.NumPadEnter)
                ) {
                    onClick()
                    true
                } else {
                    false
                }
            }
            .focusable()
            .clickable(onClick = onClick),
    ) {
        content(focused)
        if (borderWidth > 0.dp) {
            Box(
                modifier = Modifier
                    .matchParentSize()
                    .border(borderWidth, borderBrush, shape),
            )
        }
    }
}

private const val TV_AUV_BRAND_SVG_PATH =
    "M 111.0 103.5 " +
        "C 195.0 79.4, 317.0 79.4, 401.0 103.5 " +
        "C 425.0 110.4, 436.2 129.6, 441.2 148.0 " +
        "C 458.4 210.0, 458.4 302.0, 441.2 364.0 " +
        "C 436.2 382.4, 425.0 401.6, 401.0 408.5 " +
        "C 317.0 432.6, 195.0 432.6, 111.0 408.5 " +
        "C 87.0 401.6, 75.8 382.4, 70.8 364.0 " +
        "C 53.6 302.0, 53.6 210.0, 70.8 148.0 " +
        "C 75.8 129.6, 87.0 110.4, 111.0 103.5 Z " +
        "M 91.6 332.6 " +
        "L 146.6 200.6 L 172.6 200.6 L 216.1 313.6 L 190.6 313.6 " +
        "L 183.8 295.8 L 150.1 295.8 L 158.8 274.8 L 175.9 274.8 " +
        "L 159.6 231.8 L 101.7 372.4 " +
        "C 105.5 378.8, 114.5 382.3, 127.6 385.6 " +
        "C 202.0 405.5, 310.0 405.5, 384.4 385.6 " +
        "C 403.5 380.5, 413.5 365.5, 418.2 344.0 " +
        "C 430.5 292.0, 430.8 224.0, 420.3 176.4 " +
        "L 365.3 313.6 L 339.1 313.6 L 294.9 200.6 L 321.4 200.6 " +
        "L 352.6 282.1 L 409.1 137.4 " +
        "C 405.5 131.8, 396.8 129.5, 384.4 126.4 " +
        "C 310.0 106.5, 202.0 106.5, 127.6 126.4 " +
        "C 108.5 131.5, 98.5 146.5, 93.8 168.0 " +
        "C 81.5 220.0, 81.2 286.0, 91.6 332.6 Z " +
        "M 279.5 205.9 " +
        "L 303.5 260.1 L 303.5 270.6 " +
        "C 303.5 295.7, 283.1 316.1, 258.0 316.1 " +
        "C 232.9 316.1, 212.5 295.7, 212.5 270.6 " +
        "L 212.5 200.6 L 237.5 200.6 L 237.5 270.3 " +
        "C 237.5 282.4, 246.9 292.2, 258.5 292.2 " +
        "C 270.1 292.2, 279.5 282.4, 279.5 270.3 Z"

@Composable
fun TvAuvBrandMark(
    size: Dp = 26.dp,
    modifier: Modifier = Modifier,
) {
    val brandPath = remember {
        PathParser().parsePathString(TV_AUV_BRAND_SVG_PATH).toPath().apply {
            fillType = PathFillType.EvenOdd
        }
    }
    val brandBrush = remember {
        Brush.linearGradient(
            colorStops = arrayOf(
                0.00f to Color(0xFFFF5F03),
                0.28f to Color(0xFFFA5E1B),
                0.42f to Color(0xFFF4663B),
                0.55f to Color(0xFF918070),
                0.70f to Color(0xFF35C8E4),
                1.00f to Color(0xFF05D5F0),
            ),
            start = Offset(40f, 184f),
            end = Offset(472f, 328f),
        )
    }
    Canvas(modifier = modifier.size(size)) {
        val sx = this.size.width / 512f
        val sy = this.size.height / 512f
        withTransform({ scale(scaleX = sx, scaleY = sy, pivot = Offset.Zero) }) {
            drawPath(path = brandPath, brush = brandBrush)
        }
    }
}

private val TV_SCORE_RE = Regex("""(\d\.\d)""")

fun extractTvScore(score: String?, remarks: String?): String? {
    val direct = score?.trim()?.takeIf { it.isNotEmpty() && it != "0" && it != "0.0" }
    if (direct != null) return direct
    if (!remarks.isNullOrBlank() && remarks.contains("豆瓣")) {
        return TV_SCORE_RE.find(remarks)?.groupValues?.getOrNull(1)
    }
    return null
}
