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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * Next-Gen Fire TV 2026 × Apple TV+ × Infuse 8 Cinema Design Tokens for Mobile & Tablet.
 * Pure white focus/primary actions, frosted charcoal glass, dynamic poster ambient light,
 * crisp neutral typography — zero heavy yellow/gold chrome.
 */
object CinemaTheme {
    val BgCanvas = Color(0xFF07080C)
    val BgDeep = Color(0xFF040508)
    val SurfacePanel = Color(0xFF11131A)
    val SurfaceCard = Color(0xFF161922)
    val SurfaceElevated = Color(0xFF1F2330)
    val SurfaceInput = Color(0xFF1A1D28)
    val DockBg = Color(0xEB090A0F)
    val GlassDark = Color(0xBD090A0F)
    val GlassFill = Color(0x1CFFFFFF)
    val GlassFillStrong = Color(0x2BFFFFFF)
    val Hairline = Color(0x18FFFFFF)
    val HairlineStrong = Color(0x2EFFFFFF)

    val PureWhite = Color(0xFFFFFFFF)
    val OnWhite = Color(0xFF090A0F)
    val TextPrimary = Color(0xFFFFFFFF)
    val TextSecondary = Color(0xBDFFFFFF)
    val TextMuted = Color(0x7CFFFFFF)
    val TextSubtle = Color(0x52FFFFFF)

    val AccentWarm = Color(0xFFFFB870)
    val Danger = Color(0xFFF87171)
    val DangerSoft = Color(0x1EF87171)
    val Success = Color(0xFF4ADE80)
    val LiveRed = Color(0xFFEF4444)
}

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
                .clip(RoundedCornerShape(999.dp))
                .background(Color(0x26FFFFFF))
                .border(0.5.dp, Color(0x42FFFFFF), RoundedCornerShape(999.dp))
                .padding(horizontal = 8.dp, vertical = 2.dp),
        ) {
            Text(
                text = "永久免费",
                color = CinemaTheme.TextPrimary,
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
