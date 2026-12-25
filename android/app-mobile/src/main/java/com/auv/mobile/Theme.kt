package com.auv.mobile

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.padding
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
 * Translucent Frosted Glass (visionOS × Apple TV+) Cinema Design Tokens for Mobile & Tablet.
 * Zero golden/amber tint — pure bright white primary actions, silver-ice crystal metadata,
 * multi-layered translucent glass surfaces (0x14FFFFFF~0x26FFFFFF) and specular gradient borders.
 */
object CinemaTheme {
    val BgCanvas = Color(0xFF07080C)
    val BgDeep = Color(0xFF040508)
    val SurfacePanel = Color(0xE010131C)
    val SurfaceCard = Color(0x1AFFFFFF)
    val SurfaceElevated = Color(0x26FFFFFF)
    val SurfaceInput = Color(0x18FFFFFF)
    val DockBg = Color(0xD90A0C14)
    val GlassDark = Color(0xC8090B12)
    val GlassFill = Color(0x1AFFFFFF)
    val GlassFillStrong = Color(0x26FFFFFF)
    val Hairline = Color(0x22FFFFFF)
    val HairlineStrong = Color(0x38FFFFFF)

    val GlassStrokeTop = Color(0x38FFFFFF)
    val GlassStrokeBottom = Color(0x12FFFFFF)

    val PureWhite = Color(0xFFFFFFFF)
    val OnWhite = Color(0xFF08090E)
    val TextPrimary = Color(0xFFFFFFFF)
    val TextSecondary = Color(0xCCFFFFFF)
    val TextMuted = Color(0x88FFFFFF)
    val TextSubtle = Color(0x54FFFFFF)

    val IceCrystal = Color(0xFFE2E8F0)
    val SilverMist = Color(0xFFCBD5E1)
    val Danger = Color(0xFFF87171)
    val DangerSoft = Color(0x22F87171)
    val Success = Color(0xFF4ADE80)
    val LiveRed = Color(0xFFEF4444)

    val GlassSurfaceBrush = Brush.verticalGradient(
        listOf(Color(0x24FFFFFF), Color(0x14FFFFFF)),
    )
    val GlassElevatedBrush = Brush.verticalGradient(
        listOf(Color(0x30FFFFFF), Color(0x1AFFFFFF)),
    )
    val GlassModalBrush = Brush.verticalGradient(
        listOf(Color(0xEB151926), Color(0xF20D1018)),
    )
    val GlassBorderBrush = Brush.verticalGradient(
        listOf(GlassStrokeTop, GlassStrokeBottom),
    )
}

fun Modifier.frostedGlass(
    shape: Shape = RoundedCornerShape(16.dp),
    elevated: Boolean = false,
    borderWidth: Dp = 0.85.dp,
): Modifier = this
    .clip(shape)
    .background(if (elevated) CinemaTheme.GlassElevatedBrush else CinemaTheme.GlassSurfaceBrush)
    .border(borderWidth, CinemaTheme.GlassBorderBrush, shape)

fun Modifier.frostedModalSurface(
    shape: Shape = RoundedCornerShape(22.dp),
): Modifier = this
    .clip(shape)
    .background(CinemaTheme.GlassModalBrush)
    .border(1.dp, CinemaTheme.GlassBorderBrush, shape)

private val MobileCinemaScheme = darkColorScheme(
    primary = CinemaTheme.PureWhite,
    onPrimary = CinemaTheme.OnWhite,
    secondary = CinemaTheme.SurfaceElevated,
    onSecondary = CinemaTheme.TextPrimary,
    background = CinemaTheme.BgCanvas,
    onBackground = CinemaTheme.TextPrimary,
    surface = CinemaTheme.SurfacePanel,
    onSurface = CinemaTheme.TextPrimary,
    surfaceVariant = CinemaTheme.SurfaceElevated,
    onSurfaceVariant = CinemaTheme.TextMuted,
    outline = CinemaTheme.Hairline,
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
        Spacer(Modifier.width(8.dp))
        Box(
            modifier = Modifier
                .frostedGlass(RoundedCornerShape(999.dp), elevated = true, borderWidth = 0.75.dp)
                .padding(horizontal = 8.dp, vertical = 2.dp),
        ) {
            Text(
                text = "永久免费",
                color = CinemaTheme.IceCrystal,
                fontSize = 10.sp,
                fontWeight = FontWeight.Medium,
            )
        }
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
