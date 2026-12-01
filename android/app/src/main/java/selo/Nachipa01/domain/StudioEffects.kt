package selo.Nachipa01.domain

import kotlin.math.PI
import kotlin.math.sin

/**
 * Phase 3 presets for the listing studio: looks (colour filters), clip transitions, animated overlays
 * (price tag, badges, seller name, stickers) and photo backgrounds. Pure Kotlin so the rules are unit tested;
 * the editor turns them into Media3 effects and the background screen into bitmaps.
 */
object StudioEffects {

    /** A colour look. Values are Media3 units: contrast/brightness -1..1, saturation/hue in HSL steps, RGB scales. */
    data class Look(val id: String, val label: String, val contrast: Float = 0f, val brightness: Float = 0f, val saturation: Float = 0f,
                    val hue: Float = 0f, val r: Float = 1f, val g: Float = 1f, val b: Float = 1f, val grayscale: Boolean = false) {
        val isNone: Boolean get() = this == LOOKS.first()
    }

    val LOOKS = listOf(
        Look("none", "Original"),
        Look("vivid", "Vivid", contrast = .15f, saturation = 25f),
        Look("bright", "Bright", brightness = .08f, contrast = .05f),
        Look("warm", "Warm", r = 1.08f, b = .92f, saturation = 8f),
        Look("cool", "Cool", r = .94f, b = 1.08f),
        Look("sunset", "Sunset", r = 1.12f, g = .98f, b = .88f, saturation = 15f, hue = -6f),
        Look("fresh", "Fresh", g = 1.05f, saturation = 12f, brightness = .04f),
        Look("matte", "Matte", contrast = -.15f, saturation = -15f, brightness = .03f),
        Look("drama", "Drama", contrast = .3f, saturation = -5f),
        Look("mono", "Black & white", grayscale = true, contrast = .1f),
    )
    fun look(id: String?): Look = LOOKS.firstOrNull { it.id == id } ?: LOOKS.first()

    enum class Transition(val label: String) { NONE("None"), FADE("Fade"), ZOOM("Zoom in") }
    const val FADE_MS = 350L
    const val ZOOM_MS = 450L
    const val ZOOM_FROM = 1.15f

    /** Brightness factor at the start of a clip: fades up from black over [FADE_MS]. */
    fun fadeIn(tMs: Long): Float = (tMs.toFloat() / FADE_MS).coerceIn(0f, 1f)

    /** Scale at the start of a clip: eases from [ZOOM_FROM] down to 1 over [ZOOM_MS]. */
    fun zoomIn(tMs: Long): Float {
        val p = (tMs.toFloat() / ZOOM_MS).coerceIn(0f, 1f)
        val ease = 1 - (1 - p) * (1 - p) * (1 - p)
        return ZOOM_FROM + (1 - ZOOM_FROM) * ease
    }

    enum class Badge(val label: String) { NONE("None"), NEW("New"), PERCENT_OFF("% off"), BOGO("Buy 1 Get 1"), SALE("Sale"), LIMITED("Limited") }

    fun badgeText(b: Badge, pct: Int): String? = when (b) {
        Badge.NONE -> null
        Badge.NEW -> "NEW"
        Badge.PERCENT_OFF -> if (pct in 1..90) "$pct% OFF" else null
        Badge.BOGO -> "BUY 1 GET 1"
        Badge.SALE -> "SALE"
        Badge.LIMITED -> "LIMITED STOCK"
    }

    val STICKERS = listOf("🔥", "⭐", "🎉", "✅", "💯", "🛒", "🇿🇲", "❤️")
    const val MAX_STICKERS = 3

    /** "250", "k250", "K 250.50" → "K 250" / "K 250.50"; blank or nonsense → null. */
    fun priceText(raw: String): String? {
        val d = raw.trim().removePrefix("ZMW").removePrefix("zmw").trimStart('K', 'k', ' ').replace(",", "")
        val n = d.toBigDecimalOrNull() ?: return null
        if (n.signum() <= 0 || n > java.math.BigDecimal(10_000_000)) return null
        val s = n.stripTrailingZeros().let { if (it.scale() <= 0) it.toBigInteger().toString() else n.setScale(2, java.math.RoundingMode.HALF_UP).toPlainString() }
        return "K $s"
    }

    /** Overlays appear one after another so the advert isn't covered all at once. */
    data class Overlays(val price: String? = null, val badge: Badge = Badge.NONE, val pct: Int = 0,
                        val sellerName: String? = null, val stickers: List<String> = emptyList()) {
        val isEmpty: Boolean get() = price == null && badgeText(badge, pct) == null && sellerName.isNullOrBlank() && stickers.isEmpty()
    }
    const val PRICE_AT_MS = 2_000L
    const val BADGE_AT_MS = 600L
    const val NAME_AT_MS = 1_200L
    const val STICKER_AT_MS = 2_600L
    const val STICKER_GAP_MS = 400L
    const val POP_MS = 350L

    /** Pop-in with overshoot, then a gentle bounce: 0 before [startMs]. */
    fun popScale(tMs: Long, startMs: Long): Float {
        val t = tMs - startMs
        if (t < 0) return 0f
        if (t < POP_MS) { val p = t / POP_MS.toFloat(); val c = 1.7f; val q = p - 1; return 1 + (c + 1) * q * q * q + c * q * q }
        return 1f + .04f * sin(2 * PI * (t - POP_MS) / 1200.0).toFloat()
    }
    fun popAlpha(tMs: Long, startMs: Long): Float = ((tMs - startMs).toFloat() / (POP_MS / 2)).coerceIn(0f, 1f)

    /* ---------------------------------------------------------------- backgrounds */

    sealed interface Background { val id: String; val label: String }
    data class Colour(override val id: String, override val label: String, val argb: Long) : Background
    data class Scene(override val id: String, override val label: String, val top: Long, val bottom: Long, val floor: Boolean = false) : Background
    object Blur : Background { override val id = "blur"; override val label = "Blur" }

    val COLOURS = listOf(
        Colour("white", "White", 0xFFFFFFFF), Colour("cream", "Cream", 0xFFF6EFE3), Colour("grey", "Light grey", 0xFFE9EBEE),
        Colour("black", "Black", 0xFF111111), Colour("red", "Selo red", 0xFFC8102E), Colour("green", "Green", 0xFF1E7B4A),
        Colour("blue", "Sky", 0xFFD6E8F7), Colour("yellow", "Sun", 0xFFFFD35C),
    )
    val SCENES = listOf(
        Scene("studio", "Studio", 0xFFFFFFFF, 0xFFE3E5E8, floor = true), Scene("sunset", "Sunset", 0xFFFFB36B, 0xFFE4572E),
        Scene("ocean", "Ocean", 0xFF7FD3F2, 0xFF1D6FA3), Scene("forest", "Forest", 0xFFA6D785, 0xFF2E6B34),
        Scene("desert", "Kalahari", 0xFFF7DFAE, 0xFFC98A4B, floor = true), Scene("night", "Night", 0xFF2B2E4A, 0xFF0E0F1A),
        Scene("rose", "Rose", 0xFFFFD1DC, 0xFFE57A9A), Scene("mint", "Mint", 0xFFE0F7EF, 0xFF7ACFAE),
        Scene("gold", "Gold", 0xFFFFF1B8, 0xFFD4A017, floor = true), Scene("wood", "Market wood", 0xFFD9B48F, 0xFF7A4E2D, floor = true),
        Scene("lavender", "Lavender", 0xFFEDE4FF, 0xFF9C83D8), Scene("concrete", "Concrete", 0xFFD7D7D2, 0xFF8E8E88, floor = true),
    )
    val ALL_BACKGROUNDS: List<Background> = listOf(Blur) + COLOURS + SCENES
    fun background(id: String?): Background? = ALL_BACKGROUNDS.firstOrNull { it.id == id }

    /** A cut-out is trusted only when the product covers a sensible part of the photo. */
    fun maskUsable(coverage: Float): Boolean = coverage in .05f..0.95f

    /** "#RRGGBB" for the server (Cloudinary b_rgb) when the background is a plain colour. */
    fun hex(argb: Long): String = "%06X".format(argb and 0xFFFFFF)

    /** What the editor did, stored on the listing for analytics and for the server's background pass. */
    fun meta(clips: List<VideoEdit.Clip>, look: Look, transition: Transition, o: Overlays, bg: Background?): Map<String, Any?> = mapOf(
        "clips" to clips.size,
        "totalMs" to VideoEdit.totalMs(clips),
        "speeds" to clips.map { it.speed.toDouble() },
        "look" to look.id,
        "transition" to transition.name.lowercase(),
        "overlays" to listOfNotNull(o.price?.let { "price" }, badgeText(o.badge, o.pct)?.let { "badge:${o.badge.name.lowercase()}" },
            o.sellerName?.takeIf { it.isNotBlank() }?.let { "seller" }) + o.stickers.map { "sticker" },
        "background" to bg?.let { b -> mapOf("kind" to when (b) { is Colour -> "color"; is Scene -> "scene"; Blur -> "blur" }, "id" to b.id,
            "hex" to (b as? Colour)?.let { hex(it.argb) }) },
    )
}
