package com.auv.tv

import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.focusable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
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
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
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
        selected -> SolidColor(Color(0x75FFFFFF))
        showIdleBorder -> TvCinema.GlassBorderBrush
        else -> SolidColor(Color.Transparent)
    }
    val borderWidth = if (focused) 2.dp else if (showIdleBorder || selected) 0.85.dp else 0.dp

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

private val TV_SCORE_RE = Regex("""(\d\.\d)""")

fun extractTvScore(score: String?, remarks: String?): String? {
    val direct = score?.trim()?.takeIf { it.isNotEmpty() && it != "0" && it != "0.0" }
    if (direct != null) return direct
    if (!remarks.isNullOrBlank() && remarks.contains("豆瓣")) {
        return TV_SCORE_RE.find(remarks)?.groupValues?.getOrNull(1)
    }
    return null
}
