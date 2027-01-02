package com.auv.tv

import androidx.compose.animation.core.Spring
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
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
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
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
 * AUV Cinema Teal & Orange design tokens for 10ft Android TV living-room viewing.
 * Deep obsidian-navy canvas with warm coral-orange primary actions, aurora ice-cyan
 * focus rings & active highlights, and blue-obsidian frosted glass surfaces.
 */
object TvCinema {
    // Obsidian-navy canvas & dual cinema ambient glows
    val BgCanvas = Color(0xFF0B0F19)
    val BgDeep = Color(0xFF070B14)
    val AmbientWarmOrange = Color(0x20FF5F03)
    val AmbientAuroraCyan = Color(0x1C05D5F0)

    // Coral-orange primary CTA gradient
    val PrimaryCtaStart = Color(0xFFFF6B2B)
    val PrimaryCtaEnd = Color(0xFFFF4818)
    val PrimaryCtaFocusStart = Color(0xFFFF7E42)
    val PrimaryCtaFocusEnd = Color(0xFFFF5929)
    val OnPrimaryCta = Color(0xFFFFFFFF)

    // Aurora ice-cyan focus rings, selected states & live indicators
    val AccentCyan = Color(0xFF22D3EE)
    val AccentCyanSoft = Color(0x2B22D3EE)
    val AccentCyanBorder = Color(0x8C22D3EE)

    // Warm coral-orange badges (ratings, 4K/HDR, follow updates)
    val WarmBadgeBg = Color(0x38FF6B2B)
    val WarmBadgeText = Color(0xFFFF925E)
    val WarmBadgeBorder = Color(0x66FF6B2B)

    // Blue-obsidian frosted glass surfaces
    val GlassFill = Color(0xBA12192A)
    val GlassElevated = Color(0xCF1A243A)
    val GlassBorder = Color(0x2E94E2FF)
    val GlassSubtle = Color(0x8A101727)
    val GlassDark = Color(0xE00B0F19)
    val SurfaceCard = Color(0xF212192A)
    val PosterBg = Color(0xFF101726)
    val PosterFocusBg = Color(0xFF162238)
    val ModalScrim = Color(0xCC060A14)

    val GlassStrokeTop = Color(0x4294E2FF)
    val GlassStrokeBottom = Color(0x1694E2FF)

    // Typography hierarchy
    val TextPrimary = Color(0xFFF4F7FC)
    val TextSecondary = Color(0xFFB6C2D9)
    val TextMuted = Color(0xFF7C8AA6)

    // Semantic status colors
    val LiveRed = Color(0xFFEF4444)
    val Danger = Color(0xFFF87171)
    val Success = Color(0xFF34D399)

    // Gradients & luminous focus strokes
    val PrimaryCtaBrush = Brush.horizontalGradient(
        listOf(PrimaryCtaStart, PrimaryCtaEnd),
    )
    val PrimaryCtaFocusedBrush = Brush.horizontalGradient(
        listOf(PrimaryCtaFocusStart, PrimaryCtaFocusEnd),
    )
    val GlassSurfaceBrush = Brush.verticalGradient(
        listOf(Color(0xC4162036), Color(0xB30F1625)),
    )
    val GlassElevatedBrush = Brush.verticalGradient(
        listOf(Color(0xD91E2A44), Color(0xC7141D30)),
    )
    val GlassModalBrush = Brush.verticalGradient(
        listOf(Color(0xF5151E32), Color(0xFA0C1220)),
    )
    val GlassBorderBrush = Brush.verticalGradient(
        listOf(GlassStrokeTop, GlassStrokeBottom),
    )
    val FocusCyanBorderBrush = Brush.linearGradient(
        listOf(Color(0xFF67E8F9), AccentCyan, Color(0xFF06B6D4), Color(0xFF38BDF8)),
    )
    val FocusedGlassBrush = Brush.verticalGradient(
        listOf(Color(0xEB1B2E4B), Color(0xE0112036)),
    )
    val FocusedSelectedGlassBrush = Brush.verticalGradient(
        listOf(Color(0xEE183854), Color(0xE3102740)),
    )
    val SelectedCyanGlassBrush = Brush.verticalGradient(
        listOf(Color(0xD617314B), Color(0xCC112338)),
    )
    val ProgressStreamBrush = Brush.horizontalGradient(
        listOf(PrimaryCtaStart, Color(0xFFFF884D), AccentCyan),
    )
}

enum class TvFocusStyle {
    /** Blue-obsidian frosted glass surface with 2.5dp aurora-cyan focus border & soft blue backlight. */
    Glass,
    /** Media poster / artwork tile preserving artwork contrast with 2.5dp aurora-cyan focus ring & glow. */
    Poster,
    /** Coral-orange gradient primary CTA with white bold text and aurora-cyan outer focus ring. */
    PrimaryCta,
    /** Top floating navigation capsule: coral-orange gradient when selected, 2dp aurora-cyan ring on focus. */
    NavItem,
}

/**
 * Dual-tone cinema ambient lighting over deep obsidian-navy canvas:
 * warm orange glow top-left and aurora cyan glow top-right.
 */
@Composable
fun TvCinemaAmbientBackdrop(modifier: Modifier = Modifier) {
    Canvas(modifier = modifier.fillMaxSize()) {
        val w = size.width
        val h = size.height
        if (w <= 0f || h <= 0f) return@Canvas
        drawRect(color = TvCinema.BgCanvas)
        drawRect(
            brush = Brush.radialGradient(
                colorStops = arrayOf(
                    0.00f to TvCinema.AmbientWarmOrange,
                    0.48f to Color(0x0AFF5F03),
                    1.00f to Color.Transparent,
                ),
                center = Offset(w * 0.08f, h * 0.05f),
                radius = w * 0.62f,
            ),
        )
        drawRect(
            brush = Brush.radialGradient(
                colorStops = arrayOf(
                    0.00f to TvCinema.AmbientAuroraCyan,
                    0.50f to Color(0x0905D5F0),
                    1.00f to Color.Transparent,
                ),
                center = Offset(w * 0.92f, h * 0.08f),
                radius = w * 0.60f,
            ),
        )
    }
}

/**
 * Coral-orange to aurora-cyan flowing gradient progress bar for TV OSD and shelves.
 */
@Composable
fun TvStreamProgressBar(
    progress: Float,
    modifier: Modifier = Modifier,
    bufferedProgress: Float = 0f,
    height: Dp = 6.dp,
    showThumb: Boolean = false,
) {
    val clampedProgress = progress.coerceIn(0f, 1f)
    val clampedBuffer = bufferedProgress.coerceIn(clampedProgress, 1f)
    val canvasHeight = if (showThumb) (height + 8.dp) else height
    Canvas(
        modifier = modifier
            .fillMaxWidth()
            .height(canvasHeight),
    ) {
        val trackH = height.toPx()
        val trackTop = (size.height - trackH) / 2f
        val radius = CornerRadius(trackH / 2f, trackH / 2f)

        drawRoundRect(
            color = Color(0x2E94E2FF),
            topLeft = Offset(0f, trackTop),
            size = Size(size.width, trackH),
            cornerRadius = radius,
        )

        val bufW = size.width * clampedBuffer
        if (bufW > 0f && clampedBuffer > clampedProgress) {
            drawRoundRect(
                color = Color(0x3D94E2FF),
                topLeft = Offset(0f, trackTop),
                size = Size(bufW, trackH),
                cornerRadius = radius,
            )
        }

        val fillW = size.width * clampedProgress
        if (fillW > 0f) {
            val gradientEnd = fillW.coerceAtLeast(size.width * 0.22f)
            drawRoundRect(
                brush = Brush.horizontalGradient(
                    colors = listOf(TvCinema.PrimaryCtaStart, Color(0xFFFF884D), TvCinema.AccentCyan),
                    startX = 0f,
                    endX = gradientEnd,
                ),
                topLeft = Offset(0f, trackTop),
                size = Size(fillW, trackH),
                cornerRadius = radius,
            )
            if (showThumb) {
                val center = Offset(fillW.coerceIn(trackH / 2f, size.width - trackH / 2f), size.height / 2f)
                drawCircle(
                    color = Color(0x5522D3EE),
                    radius = trackH * 1.15f,
                    center = center,
                )
                drawCircle(
                    color = TvCinema.TextPrimary,
                    radius = trackH * 0.62f,
                    center = center,
                )
            }
        }
    }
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
    primary = TvCinema.PrimaryCtaStart,
    onPrimary = TvCinema.OnPrimaryCta,
    secondary = TvCinema.AccentCyan,
    onSecondary = TvCinema.BgCanvas,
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
 * Hardware-accelerated (`graphicsLayer`) 10ft D-Pad focusable surface.
 * Uses aurora ice-cyan focus rings, soft deep-blue backlight, and coral-orange primary CTAs.
 */
@Composable
fun TvFocusCard(
    onClick: () -> Unit,
    modifier: Modifier = Modifier,
    style: TvFocusStyle = TvFocusStyle.Glass,
    cornerRadius: Dp = 14.dp,
    scaleOnFocus: Float = 1.05f,
    idleBg: Color = TvCinema.GlassFill,
    selected: Boolean = false,
    showIdleBorder: Boolean = true,
    onFocused: (() -> Unit)? = null,
    content: @Composable BoxScope.(focused: Boolean) -> Unit,
) {
    var focused by remember { mutableStateOf(false) }
    var centerKeyDownOnSelf by remember { mutableStateOf(false) }
    val interactionSource = remember { MutableInteractionSource() }
    val scale by animateFloatAsState(
        targetValue = if (focused) scaleOnFocus else 1f,
        animationSpec = spring(stiffness = Spring.StiffnessMediumLow),
        label = "tvFocusPop",
    )
    val shape = RoundedCornerShape(cornerRadius)

    val fillBrush: Brush = when (style) {
        TvFocusStyle.PrimaryCta -> {
            if (focused) TvCinema.PrimaryCtaFocusedBrush else TvCinema.PrimaryCtaBrush
        }
        TvFocusStyle.NavItem -> when {
            selected && focused -> TvCinema.PrimaryCtaFocusedBrush
            selected -> TvCinema.PrimaryCtaBrush
            focused -> TvCinema.FocusedGlassBrush
            else -> SolidColor(Color.Transparent)
        }
        TvFocusStyle.Poster -> {
            SolidColor(if (focused) TvCinema.PosterFocusBg else idleBg)
        }
        TvFocusStyle.Glass -> when {
            focused && selected -> TvCinema.FocusedSelectedGlassBrush
            focused -> TvCinema.FocusedGlassBrush
            selected -> TvCinema.SelectedCyanGlassBrush
            idleBg == Color.Transparent -> SolidColor(Color.Transparent)
            idleBg == TvCinema.GlassFill -> TvCinema.GlassSurfaceBrush
            idleBg == TvCinema.GlassElevated -> TvCinema.GlassElevatedBrush
            else -> Brush.verticalGradient(
                listOf(
                    idleBg.copy(alpha = (idleBg.alpha * 1.08f).coerceIn(0.18f, 0.94f)),
                    idleBg.copy(alpha = (idleBg.alpha * 0.86f).coerceIn(0.14f, 0.90f)),
                ),
            )
        }
    }

    val shadowElevation = when (style) {
        TvFocusStyle.Poster -> if (focused) 18.dp else 0.dp
        TvFocusStyle.PrimaryCta -> if (focused) 16.dp else 6.dp
        TvFocusStyle.NavItem -> when {
            focused -> 12.dp
            selected -> 6.dp
            else -> 0.dp
        }
        TvFocusStyle.Glass -> if (focused) 14.dp else 0.dp
    }
    val shadowColor = when {
        focused -> TvCinema.AccentCyan
        style == TvFocusStyle.PrimaryCta || (style == TvFocusStyle.NavItem && selected) -> TvCinema.PrimaryCtaStart
        else -> TvCinema.AccentCyan
    }

    val borderWidth = when (style) {
        TvFocusStyle.PrimaryCta -> if (focused) 2.4.dp else 0.9.dp
        TvFocusStyle.NavItem -> when {
            focused -> 2.dp
            selected -> 0.9.dp
            else -> 0.dp
        }
        TvFocusStyle.Poster -> if (focused) 2.5.dp else if (showIdleBorder) 0.9.dp else 0.dp
        TvFocusStyle.Glass -> when {
            focused -> 2.5.dp
            selected -> 1.4.dp
            showIdleBorder -> 0.9.dp
            else -> 0.dp
        }
    }

    val borderBrush: Brush = when (style) {
        TvFocusStyle.PrimaryCta -> {
            if (focused) TvCinema.FocusCyanBorderBrush
            else Brush.verticalGradient(listOf(Color(0x66FFD4BA), Color(0x18FF4818)))
        }
        TvFocusStyle.NavItem -> when {
            focused -> TvCinema.FocusCyanBorderBrush
            selected -> Brush.verticalGradient(listOf(Color(0x55FFD4BA), Color(0x18FF4818)))
            else -> SolidColor(Color.Transparent)
        }
        TvFocusStyle.Poster -> {
            if (focused) TvCinema.FocusCyanBorderBrush
            else TvCinema.GlassBorderBrush
        }
        TvFocusStyle.Glass -> when {
            focused -> TvCinema.FocusCyanBorderBrush
            selected -> SolidColor(TvCinema.AccentCyanBorder)
            showIdleBorder -> TvCinema.GlassBorderBrush
            else -> SolidColor(Color.Transparent)
        }
    }

    val needsDarkRingSeparator = focused && (style == TvFocusStyle.PrimaryCta || (style == TvFocusStyle.NavItem && selected))

    Box(
        modifier = modifier
            .zIndex(if (focused) 1f else 0f)
            .graphicsLayer {
                scaleX = scale
                scaleY = scale
            }
            .then(
                if (shadowElevation > 0.dp) {
                    Modifier.shadow(
                        elevation = shadowElevation,
                        shape = shape,
                        clip = false,
                        ambientColor = shadowColor,
                        spotColor = shadowColor,
                    )
                } else {
                    Modifier
                },
            )
            .clip(shape)
            .background(fillBrush)
            .onFocusChanged {
                val nowFocused = it.isFocused || it.hasFocus
                if (!nowFocused) {
                    centerKeyDownOnSelf = false
                }
                if (focused != nowFocused) {
                    focused = nowFocused
                    if (nowFocused) onFocused?.invoke()
                }
            }
            .onPreviewKeyEvent { evt ->
                val isConfirmKey =
                    evt.key == Key.DirectionCenter || evt.key == Key.Enter || evt.key == Key.NumPadEnter
                if (!isConfirmKey) {
                    false
                } else if (evt.type == KeyEventType.KeyDown) {
                    centerKeyDownOnSelf = true
                    true
                } else if (evt.type == KeyEventType.KeyUp) {
                    if (centerKeyDownOnSelf) {
                        centerKeyDownOnSelf = false
                        onClick()
                    }
                    // Always swallow orphan KeyUp (e.g. from opening a dialog) so it never mis-clicks
                    true
                } else {
                    false
                }
            }
            .clickable(
                interactionSource = interactionSource,
                indication = null,
                onClick = onClick,
            ),
    ) {
        content(focused)

        // Subtle luminous cyan top sheen on focused glass/poster tiles
        if (focused && (style == TvFocusStyle.Glass || style == TvFocusStyle.Poster)) {
            Box(
                modifier = Modifier
                    .matchParentSize()
                    .background(
                        Brush.verticalGradient(
                            0f to Color(0x2222D3EE),
                            0.42f to Color.Transparent,
                            1f to Color(0x1022D3EE),
                        ),
                    ),
            )
        }

        if (borderWidth > 0.dp) {
            Box(
                modifier = Modifier
                    .matchParentSize()
                    .then(
                        if (needsDarkRingSeparator) {
                            Modifier.border(borderWidth + 1.2.dp, Color(0xCC0B0F19), shape)
                        } else {
                            Modifier
                        },
                    )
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
