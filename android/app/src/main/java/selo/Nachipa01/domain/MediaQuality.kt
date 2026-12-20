package selo.Nachipa01.domain

/**
 * Plain-language photo quality for sellers (AI Studio) and the rules the full-screen viewer uses for zoom.
 * Pure, so it's unit-tested.
 */
object MediaQuality {
    enum class Level { HIGH, GOOD, FAIR, LOW }
    data class Report(val level: Level, val label: String, val note: String?, val width: Int, val height: Int) {
        val dimensions get() = "$width × $height"
        val orientation get() = when { width > height * 1.05 -> "Landscape"; height > width * 1.05 -> "Portrait"; else -> "Square" }
    }

    /** Laplacian variance (MediaPrep.sharpness) below this looks soft or shaken on a phone screen. */
    const val SOFT = 150.0

    fun assess(width: Int, height: Int, sharpness: Double? = null): Report {
        val long = maxOf(width, height)
        val level = when { long >= 1600 -> Level.HIGH; long >= 1080 -> Level.GOOD; long >= 720 -> Level.FAIR; else -> Level.LOW }
        val soft = sharpness != null && sharpness < SOFT
        val shown = if (soft && level == Level.HIGH) Level.GOOD else if (soft && level == Level.GOOD) Level.FAIR else level
        val label = when (shown) { Level.HIGH -> "High quality"; Level.GOOD -> "Good quality"; Level.FAIR -> "Fair quality"; Level.LOW -> "Low quality" }
        val note = when {
            soft -> "The photo looks a little blurry. Hold the phone still, in good light, and retake it for the sharpest advert."
            level == Level.LOW -> "This photo is small, so it will look soft when buyers zoom in. Retake it closer, in good light."
            level == Level.FAIR -> "Fine on phones; soft when buyers zoom in. A bigger photo looks better."
            else -> null
        }
        return Report(shown, label, note, width, height)
    }

    /** "Enhanced" never means bigger than the source: we only report real pixels. */
    fun enlarged(original: Report, enhanced: Report) = maxOf(enhanced.width, enhanced.height) > maxOf(original.width, original.height)

    /** Full-screen viewer: pan limits for a zoomed photo so it can't be dragged off screen. */
    fun clampPan(scale: Float, x: Float, y: Float, viewW: Float, viewH: Float): Pair<Float, Float> {
        val mx = (viewW * (scale - 1)) / 2; val my = (viewH * (scale - 1)) / 2
        return x.coerceIn(-mx, mx) to y.coerceIn(-my, my)
    }
    const val MAX_ZOOM = 5f
    const val DOUBLE_TAP_ZOOM = 2.5f
}
