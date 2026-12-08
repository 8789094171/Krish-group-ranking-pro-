package com.krish.rankingpro.ui.theme

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color

val ObsidianBlack = Color(0xFF060609)
val SurfaceGlass = Color(0xFF10101A)
val SurfaceGlassElevated = Color(0xFF171625)
val RoyalGold = Color(0xFFF5C451)
val NeonPurple = Color(0xFFA855F7)
val CyberBlue = Color(0xFF38BDF8)
val EmeraldLive = Color(0xFF34D399)
val TextPrimary = Color(0xFFF8FAFC)
val TextSecondary = Color(0xFF94A3B8)

private val KrishDarkColorScheme = darkColorScheme(
    primary = RoyalGold,
    onPrimary = ObsidianBlack,
    secondary = NeonPurple,
    onSecondary = TextPrimary,
    tertiary = CyberBlue,
    background = ObsidianBlack,
    onBackground = TextPrimary,
    surface = SurfaceGlass,
    onSurface = TextPrimary,
    surfaceVariant = SurfaceGlassElevated,
    onSurfaceVariant = TextSecondary,
)

@Composable
fun KrishRankingProTheme(content: @Composable () -> Unit) {
    MaterialTheme(
        colorScheme = KrishDarkColorScheme,
        content = content
    )
}
