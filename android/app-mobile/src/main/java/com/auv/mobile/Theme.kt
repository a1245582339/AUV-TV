package com.auv.mobile

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathFillType
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.vector.PathParser
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * AUV Cinema Teal & Orange design tokens for Mobile & Tablet.
 * Deep obsidian-blue canvas with ambient coral-orange & aurora-cyan cinema glow,
 * blazing coral-orange primary actions, aurora ice-cyan selection highlights,
 * and frosted obsidian-blue glass surfaces.
 */
object CinemaTheme {
    val BgCanvas = Color(0xFF0B0F19)
    val BgDeep = Color(0xFF070A12)
    val AmbientGlowWarm = Color(0x1FFF5F03)
    val AmbientGlowCyan = Color(0x1A05D5F0)

    val PrimaryCtaStart = Color(0xFFFF6B2B)
    val PrimaryCtaEnd = Color(0xFFFF4818)
    val PrimaryCtaGlow = Color(0x59FF5A1F)

    val AccentCyan = Color(0xFF22D3EE)
    val AccentCyanSoft = Color(0x2922D3EE)
    val AccentCyanBorder = Color(0x7A22D3EE)

    val WarmBadgeBg = Color(0x38FF6B2B)
    val WarmBadgeBorder = Color(0x6BFF6B2B)
    val WarmBadgeText = Color(0xFFFF925E)

    val GlassFill = Color(0xB812192A)
    val GlassElevated = Color(0xCC1A243A)
    val GlassBorder = Color(0x2994E2FF)
    val GlassHighlight = Color(0x3694E2FF)

    val SurfacePanel = Color(0xF0101726)
    val SurfaceCard = GlassFill
    val SurfaceElevated = GlassElevated
    val SurfaceInput = GlassFill
    val DockBg = Color(0xE80C1220)
    val DockDivider = Color(0x4294E2FF)
    val GlassDark = Color(0xD60B0F19)
    val GlassFillStrong = GlassElevated
    val Hairline = Color(0x2294E2FF)
    val HairlineStrong = Color(0x3D94E2FF)

    val GlassStrokeTop = GlassHighlight
    val GlassStrokeBottom = Color(0x1494E2FF)

    val PureWhite = Color(0xFFFFFFFF)
    val OnWhite = Color(0xFF0B0F19)
    val TextPrimary = Color(0xFFF4F7FC)
    val TextSecondary = Color(0xFFB6C2D9)
    val TextMuted = Color(0xFF7C8AA6)
    val TextSubtle = Color(0xFF56637D)

    val IceCrystal = Color(0xFF8BE2FA)
    val SilverMist = Color(0xFF94A3B8)
    val Danger = Color(0xFFF87171)
    val DangerSoft = Color(0x26F87171)
    val Success = Color(0xFF34D399)
    val LiveRed = Color(0xFFFF4D4F)

    val PrimaryCtaBrush = Brush.horizontalGradient(
        listOf(PrimaryCtaStart, PrimaryCtaEnd),
    )
    val ProgressGradientBrush = Brush.horizontalGradient(
        listOf(PrimaryCtaStart, Color(0xFFFF884D), AccentCyan),
    )
    val GlassSurfaceBrush = Brush.verticalGradient(
        listOf(Color(0xC4161F34), GlassFill),
    )
    val GlassElevatedBrush = Brush.verticalGradient(
        listOf(Color(0xD61F2B45), GlassElevated),
    )
    val GlassModalBrush = Brush.verticalGradient(
        listOf(Color(0xF5151E33), Color(0xFA0D1322)),
    )
    val GlassBorderBrush = Brush.verticalGradient(
        listOf(GlassHighlight, GlassBorder),
    )
    val CyanDigitBoxBrush = Brush.verticalGradient(
        listOf(Color(0x2622D3EE), Color(0xC212192A)),
    )
}

fun Modifier.cinemaAmbientGlowOverlay(): Modifier = this.drawBehind {
    val w = size.width
    val h = size.height
    val maxDim = maxOf(w, h).coerceAtLeast(1f)
    drawRect(
        brush = Brush.radialGradient(
            colors = listOf(CinemaTheme.AmbientGlowWarm, Color.Transparent),
            center = Offset(w * 0.10f, h * 0.08f),
            radius = maxDim * 0.62f,
        ),
    )
    drawRect(
        brush = Brush.radialGradient(
            colors = listOf(CinemaTheme.AmbientGlowCyan, Color.Transparent),
            center = Offset(w * 0.92f, h * 0.10f),
            radius = maxDim * 0.58f,
        ),
    )
}

fun Modifier.cinemaAmbientCanvas(): Modifier = this
    .background(CinemaTheme.BgCanvas)
    .cinemaAmbientGlowOverlay()

fun Modifier.frostedGlass(
    shape: Shape = RoundedCornerShape(16.dp),
    elevated: Boolean = false,
    borderWidth: Dp = 0.85.dp,
): Modifier = this
    .clip(shape)
    .background(if (elevated) CinemaTheme.GlassElevatedBrush else CinemaTheme.GlassSurfaceBrush)
    .border(borderWidth, CinemaTheme.GlassBorderBrush, shape)

fun Modifier.cyanSelectedGlass(
    shape: Shape = RoundedCornerShape(14.dp),
    borderWidth: Dp = 1.dp,
): Modifier = this
    .clip(shape)
    .background(CinemaTheme.AccentCyanSoft)
    .border(borderWidth, CinemaTheme.AccentCyanBorder, shape)

fun Modifier.frostedModalSurface(
    shape: Shape = RoundedCornerShape(22.dp),
): Modifier = this
    .clip(shape)
    .background(CinemaTheme.GlassModalBrush)
    .border(1.dp, CinemaTheme.GlassBorderBrush, shape)

private val MobileCinemaScheme = darkColorScheme(
    primary = CinemaTheme.PrimaryCtaStart,
    onPrimary = CinemaTheme.PureWhite,
    secondary = CinemaTheme.AccentCyan,
    onSecondary = CinemaTheme.BgCanvas,
    background = CinemaTheme.BgCanvas,
    onBackground = CinemaTheme.TextPrimary,
    surface = CinemaTheme.SurfacePanel,
    onSurface = CinemaTheme.TextPrimary,
    surfaceVariant = CinemaTheme.GlassElevated,
    onSurfaceVariant = CinemaTheme.TextMuted,
    outline = CinemaTheme.GlassBorder,
    error = CinemaTheme.Danger,
)

@Composable
fun AuvMobileTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = MobileCinemaScheme,
        content = content,
    )
}

private const val AUV_BRAND_SVG_PATH =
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
fun AuvBrandMark(
    size: Dp = 24.dp,
    modifier: Modifier = Modifier,
) {
    val brandPath = remember {
        PathParser().parsePathString(AUV_BRAND_SVG_PATH).toPath().apply {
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

@Composable
fun CinemaBrandWordmark(modifier: Modifier = Modifier) {
    Row(
        modifier = modifier,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        AuvBrandMark(size = 25.dp)
        Spacer(Modifier.width(8.dp))
        Text(
            text = "地道影视",
            color = CinemaTheme.TextPrimary,
            fontWeight = FontWeight.Bold,
            fontSize = 17.sp,
            letterSpacing = 0.3.sp,
        )
    }
}

private val SCORE_REGEX = Regex("""(\d\.\d)""")

fun extractPosterScore(score: String?, remarks: String?): String? {
    val fromScore = score?.trim()?.takeIf { it.isNotEmpty() && it != "0" && it != "0.0" }
    if (fromScore != null) return fromScore
    if (!remarks.isNullOrBlank() && remarks.contains("豆瓣")) {
        return SCORE_REGEX.find(remarks)?.groupValues?.getOrNull(1)
    }
    return null
}
