package com.auv.mobile

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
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

@Composable
fun CinemaBrandWordmark(modifier: Modifier = Modifier) {
    Row(
        modifier = modifier,
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            modifier = Modifier
                .size(25.dp)
                .clip(RoundedCornerShape(7.dp))
                .background(CinemaTheme.PureWhite),
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                imageVector = Icons.Rounded.PlayArrow,
                contentDescription = null,
                tint = CinemaTheme.OnWhite,
                modifier = Modifier.size(17.dp),
            )
        }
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
