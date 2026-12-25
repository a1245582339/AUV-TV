package com.auv.core

import android.graphics.Bitmap
import android.graphics.Color as AndroidColor
import kotlin.math.abs

/**
 * Extracts a rich, darkened cinema ambient wash color from a poster Bitmap (like Fire TV 2026 &
 * Infuse 8 Ambient Mode) with curated rich studio fallbacks so the hero backdrop is alive on frame 1.
 */
object AmbientPalette {
    // Rich cinema studio tones inspired by Fire TV 2026 & Apple TV+ ambient lighting
    private val STUDIO_FALLBACKS = intArrayOf(
        0xFF9F3B09.toInt(), // Burnt terracotta / warm amber (Fire TV signature)
        0xFF1A3F78.toInt(), // Deep cinema cobalt
        0xFF831D2D.toInt(), // Velvet crimson
        0xFF115247.toInt(), // Deep emerald teal
        0xFF4D246E.toInt(), // Twilight plum
        0xFF7D4614.toInt(), // Warm smoked bronze
        0xFF1E4C63.toInt(), // Nordic slate blue
    )

    fun fallbackColorInt(seed: String): Int {
        if (seed.isBlank()) return STUDIO_FALLBACKS[0]
        val idx = abs(seed.hashCode()) % STUDIO_FALLBACKS.size
        return STUDIO_FALLBACKS[idx]
    }

    /**
     * Downsamples & samples vibrant/dominant pixels from a loaded poster Bitmap and clamps HSL
     * into the cinema sweet-spot (rich saturation, controlled darkness) so white hero typography
     * always stays crisp and legible.
     */
    fun extractAmbientColorInt(bitmap: Bitmap?, fallbackSeed: String): Int {
        if (bitmap == null || bitmap.width <= 0 || bitmap.height <= 0) {
            return fallbackColorInt(fallbackSeed)
        }
        return runCatching {
            val scaled = Bitmap.createScaledBitmap(bitmap, 24, 36, true)
            val hsv = FloatArray(3)
            var bestScore = -1f
            var bestH = 22f
            var bestS = 0.72f
            var sumR = 0L
            var sumG = 0L
            var sumB = 0L
            var count = 0

            for (y in 0 until scaled.height step 2) {
                for (x in 0 until scaled.width step 2) {
                    val px = scaled.getPixel(x, y)
                    val r = AndroidColor.red(px)
                    val g = AndroidColor.green(px)
                    val b = AndroidColor.blue(px)
                    sumR += r
                    sumG += g
                    sumB += b
                    count++

                    AndroidColor.RGBToHSV(r, g, b, hsv)
                    val sat = hsv[1]
                    val value = hsv[2]
                    // Prefer vivid mid-tone hues (avoid near-black or washed-out white pixels)
                    if (value in 0.22f..0.92f && sat > 0.28f) {
                        val score = sat * 1.4f + (1f - abs(value - 0.58f))
                        if (score > bestScore) {
                            bestScore = score
                            bestH = hsv[0]
                            bestS = sat
                        }
                    }
                }
            }
            if (scaled !== bitmap) scaled.recycle()

            if (bestScore > 0.45f) {
                val clampedS = bestS.coerceIn(0.50f, 0.82f)
                val clampedV = 0.56f
                AndroidColor.HSVToColor(floatArrayOf(bestH, clampedS, clampedV))
            } else if (count > 0) {
                AndroidColor.RGBToHSV(
                    (sumR / count).toInt(),
                    (sumG / count).toInt(),
                    (sumB / count).toInt(),
                    hsv,
                )
                if (hsv[1] < 0.18f) {
                    fallbackColorInt(fallbackSeed)
                } else {
                    AndroidColor.HSVToColor(floatArrayOf(hsv[0], hsv[1].coerceIn(0.42f, 0.72f), 0.50f))
                }
            } else {
                fallbackColorInt(fallbackSeed)
            }
        }.getOrElse { fallbackColorInt(fallbackSeed) }
    }
}
