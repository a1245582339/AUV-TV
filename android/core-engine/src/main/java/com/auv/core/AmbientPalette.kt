package com.auv.core

import android.graphics.Bitmap
import android.graphics.Color as AndroidColor
import kotlin.math.abs

/**
 * Extracts a rich, darkened cinema ambient wash color from a poster Bitmap with cool/neutral
 * studio fallbacks so frosted glass layers stay crisp and completely free of golden/amber tint.
 */
object AmbientPalette {
    private val STUDIO_FALLBACKS = intArrayOf(
        0xFF1B3B6F.toInt(), // Deep cinema cobalt
        0xFF312E6B.toInt(), // Twilight indigo
        0xFF1E445C.toInt(), // Nordic slate blue
        0xFF114B46.toInt(), // Deep emerald teal
        0xFF4A255E.toInt(), // Velvet plum
        0xFF164E63.toInt(), // Midnight cyan
        0xFF23324A.toInt(), // Cool graphite blue
    )

    fun fallbackColorInt(seed: String): Int {
        if (seed.isBlank()) return STUDIO_FALLBACKS[0]
        val idx = abs(seed.hashCode()) % STUDIO_FALLBACKS.size
        return STUDIO_FALLBACKS[idx]
    }

    /**
     * Downsamples & samples dominant pixels from a loaded poster Bitmap and clamps HSV
     * into a frosted-glass friendly cinema range (suppressing muddy yellow/gold hues)
     * so pure white & silver-ice typography always stays crisp and legible.
     */
    fun extractAmbientColorInt(bitmap: Bitmap?, fallbackSeed: String): Int {
        if (bitmap == null || bitmap.width <= 0 || bitmap.height <= 0) {
            return fallbackColorInt(fallbackSeed)
        }
        return runCatching {
            val scaled = Bitmap.createScaledBitmap(bitmap, 24, 36, true)
            val hsv = FloatArray(3)
            var bestScore = -1f
            var bestH = 215f
            var bestS = 0.62f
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
                    val hue = hsv[0]
                    val sat = hsv[1]
                    val value = hsv[2]
                    // Deprioritize yellow/amber hues (28..68 deg) to keep frosted glass cool & clean
                    val isGoldBand = hue in 28f..68f
                    if (value in 0.22f..0.92f && sat > 0.25f && !isGoldBand) {
                        val score = sat * 1.35f + (1f - abs(value - 0.56f))
                        if (score > bestScore) {
                            bestScore = score
                            bestH = hue
                            bestS = sat
                        }
                    }
                }
            }
            if (scaled !== bitmap) scaled.recycle()

            if (bestScore > 0.42f) {
                val clampedS = bestS.coerceIn(0.42f, 0.76f)
                val clampedV = 0.48f
                AndroidColor.HSVToColor(floatArrayOf(bestH, clampedS, clampedV))
            } else if (count > 0) {
                AndroidColor.RGBToHSV(
                    (sumR / count).toInt(),
                    (sumG / count).toInt(),
                    (sumB / count).toInt(),
                    hsv,
                )
                if (hsv[1] < 0.18f || hsv[0] in 28f..68f) {
                    fallbackColorInt(fallbackSeed)
                } else {
                    AndroidColor.HSVToColor(floatArrayOf(hsv[0], hsv[1].coerceIn(0.36f, 0.68f), 0.46f))
                }
            } else {
                fallbackColorInt(fallbackSeed)
            }
        }.getOrElse { fallbackColorInt(fallbackSeed) }
    }
}
