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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.input.key.Key
import androidx.compose.ui.input.key.KeyEventType
import androidx.compose.ui.input.key.key
import androidx.compose.ui.input.key.onPreviewKeyEvent
import androidx.compose.ui.input.key.type
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/**
 * Next-Gen Fire TV 2026 × Apple TV+ Cinema Design Tokens for 10ft Android TV.
 * Pure white focus halo, frosted charcoal glass, zero heavy gold/yellow chrome,
 * allowing dynamic poster ambient lighting & artwork to own the entire living room screen.
 */
object TvCinema {
    val BgCanvas = Color(0xFF07080C)
    val BgDeep = Color(0xFF040508)
    val SurfaceCard = Color(0xFF13151C)
    val SurfaceElevated = Color(0xFF1C1F2A)
    val GlassIdle = Color(0x24FFFFFF)
    val GlassSubtle = Color(0x16FFFFFF)
    val GlassDark = Color(0xB80A0C12)
    val GlassBorder = Color(0x28FFFFFF)

    // Primary focus & active states: crisp pure white with obsidian ink (Fire TV / Apple TV+)
    val FocusWhite = Color(0xFFFFFFFF)
    val OnFocusWhite = Color(0xFF090A0F)

    val TextPrimary = Color(0xFFFFFFFF)
    val TextSecondary = Color(0xB8FFFFFF)
    val TextMuted = Color(0x78FFFFFF)
    val AccentWarm = Color(0xFFFFB870) // Subtle warm coral-amber kicker tint
    val LiveRed = Color(0xFFEF4444)
    val Danger = Color(0xFFF87171)
    val Success = Color(0xFF4ADE80)
}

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
 * Hardware-accelerated (`graphicsLayer`), zero-blur 10ft D-Pad focusable surface.
 * Uses pure crisp white ring + fluid spring pop (60fps even on 32-bit legacy TV boxes).
 */
@Composable
fun TvFocusCard(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    cornerRadius: Dp = 14.dp,
    scaleOnFocus: Float = 1.06f,
    idleBg: Color = TvCinema.SurfaceCard,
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
    val bg = when {
        focused && invertOnFocus -> TvCinema.FocusWhite
        focused -> focusedBg
        selected && invertOnFocus -> Color(0xE8FFFFFF)
        selected -> TvCinema.GlassIdle
        else -> idleBg
    }
    val borderColor = when {
        focused -> TvCinema.FocusWhite
        selected -> Color(0x66FFFFFF)
        showIdleBorder -> Color(0x18FFFFFF)
        else -> Color.Transparent
    }
    val borderWidth = if (focused) 2.5.dp else if (showIdleBorder || selected) 0.75.dp else 0.dp

    Box(
        modifier = modifier
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .clip(shape)
            .background(bg)
            .border(borderWidth, borderColor, shape)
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
