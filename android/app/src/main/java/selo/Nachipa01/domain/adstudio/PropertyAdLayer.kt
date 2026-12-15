package selo.Nachipa01.domain.adstudio

import android.graphics.*
import android.text.Layout
import android.text.TextPaint
import selo.Nachipa01.domain.adstudio.AdRenderer.Companion.blend
import selo.Nachipa01.domain.adstudio.AdRenderer.Companion.col
import selo.Nachipa01.domain.adstudio.AdRenderer.Companion.isLight
import kotlin.math.*

/**
 * Real estate ads: listing card with a facts bar, photo gallery with a thumbnail grid, lightbox with a coloured header,
 * "just listed" / "new price" boards, open-house card, "to let" board, luxury estate frame and land-plot sheet.
 * Property photos are always shown whole and full-bleed (never cut out or placed on a drawn scene): the renderer draws
 * the shots inside [photoRect] with a gentle camera move, and this layer draws the panels, facts and text around them.
 */
class PropertyAdLayer(private val d: AdDesign, private val a: AdAssets, private val k: CarAdLayer.Kit, private val car: CarAdLayer) {
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    private val stroke = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeCap = Paint.Cap.ROUND; strokeJoin = Paint.Join.ROUND }
    private val tp = TextPaint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG)
    private val path = Path()
    private val r = RectF()
    private val x = d.text
    private val panel = col(d.sceneColour)
    private val accent = col(x.brandColour)
    private val ink = col(x.textColour)
    private val black = Typeface.create("sans-serif-black", Typeface.NORMAL)
    private val medium = Typeface.create("sans-serif-medium", Typeface.NORMAL)
    private val regular = Typeface.create("sans-serif", Typeface.NORMAL)
    private val specs = x.specs.filter { it.substringAfter('|').isNotBlank() }
    private val feats = x.features.map { it.trim() }.filter { it.isNotBlank() }
    private val n = a.sources.size

    /** Layouts with a solid panel around the photo (the rest are full-bleed). */
    val panelled: Boolean get() = x.layout in setOf("listing_card", "gallery", "land_sheet", "farm_board", "commercial_sheet")
    private val rows = x.rows.mapNotNull { r -> val l = r.substringBefore('|').trim(); val v = r.substringAfter('|', "").trim(); if (l.isBlank() || v.isBlank()) null else l to v }

    /** Where the photo shots are drawn. */
    fun photoRect(w: Int, h: Int): RectF {
        val W = w.toFloat(); val H = h.toFloat(); val wide = w > h
        return when (x.layout) {
            "listing_card" -> if (wide) RectF(W * 0.03f, H * 0.06f, W * 0.6f, H * 0.94f) else RectF(W * 0.04f, H * (if (H / W > 1.5f) 0.17f else 0.2f), W * 0.96f, H * (if (H / W > 1.5f) 0.57f else 0.655f))
            "gallery" -> if (wide) RectF(0f, 0f, W * 0.56f, H * (if (n >= 2) 0.74f else 1f)) else RectF(0f, 0f, W, H * (if (H / W < 1.15f) (if (n >= 2) 0.36f else 0.44f) else if (n >= 2) 0.45f else 0.54f))
            "land_sheet", "commercial_sheet", "farm_board" -> if (wide) RectF(0f, 0f, W * 0.52f, H) else {
                val sq = H / W < 1.15f
                RectF(0f, 0f, W, H * when (x.layout) { "farm_board" -> if (sq) 0.42f else 0.5f; "commercial_sheet" -> if (sq) 0.34f else 0.4f; else -> if (sq) 0.38f else 0.44f })
            }
            else -> RectF(0f, 0f, W, H)
        }
    }
    fun radius(u: Float) = if (x.layout == "listing_card") 22 * u else 0f

    fun backdrop(c: Canvas, w: Int, h: Int) { if (panelled) c.drawColor(panel) }

    private fun currentSource(t: Float): Int { val tl = d.at(t); return if (tl.shot >= 0) d.shots[tl.shot].source.coerceIn(0, max(0, n - 1)) else 0 }
    private fun onAccent() = if (isLight(accent)) 0xFF111827.toInt() else Color.WHITE
    private val mute get() = blend(ink, panel, 0.42f)
    private fun cta() = x.showButton

    /* ================================================================== layouts */

    fun texts(c: Canvas, w: Int, h: Int, t: Float, u: Float) {
        val W = w.toFloat(); val H = h.toFloat(); val wide = w > h
        val pr = photoRect(w, h)
        when (x.layout) {
            "listing_card" -> if (wide) {
                tagPill(c, pr.left + 18 * u, pr.top + 18 * u, u, t)
                dots(c, pr.centerX(), pr.bottom - 28 * u, u, t)
                sideColumn(c, W * 0.63f, H * 0.08f, W * 0.34f, H, u, t, ink, grid = true)
            } else {
                var y = H * 0.035f
                y = k.block(c, x.headline, W * 0.05f, y, W * 0.9f, 54 * u, k.typeface(true), ink, 2, Layout.Alignment.ALIGN_NORMAL, t, 0, false, false, 0f)
                if (x.details.isNotBlank()) locationLine(c, x.details, W * 0.05f, min(y + 44 * u, pr.top - 18 * u), W * 0.9f, 30 * u, mute, t, 1)
                tagPill(c, pr.left + 20 * u, pr.top + 20 * u, u, t)
                dots(c, pr.centerX(), pr.bottom - 26 * u, u, t)
                y = pr.bottom + 22 * u
                if (specs.isNotEmpty()) { factsBar(c, W * 0.04f, y, W * 0.92f, 118 * u, specs.take(4), u, t, 2); y += 118 * u }
                y += 30 * u
                y = priceArea(c, W * 0.05f, y, W * 0.9f, u, t, 3, ink, mute)
                val room = H - 46 * u - y
                if (feats.isNotEmpty() && room > 120 * u) checklist(c, feats.take(((room - 20 * u) / (58 * u)).toInt().coerceIn(1, 3) * 2), W * 0.05f, y + 14 * u, W * 0.9f, ink, u, t, 5, 2)
                footer(c, W, H, u, t, mute)
            }
            "gallery" -> {
                val thumbs = (0 until n).filter { it != currentSource(t) }
                if (wide) {
                    if (n >= 2) thumbRow(c, thumbs, RectF(0f, pr.bottom + 8 * u, pr.right, H), u, t)
                    sideColumn(c, W * 0.6f, H * 0.07f, W * 0.37f, H, u, t, ink, grid = false, columns = true)
                } else {
                    var y = pr.bottom
                    if (n >= 2) { val th = H * (if (H / W < 1.15f) 0.1f else 0.115f); thumbRow(c, thumbs, RectF(0f, y + 8 * u, W, y + 8 * u + th), u, t); y += 8 * u + th }
                    tagPill(c, 22 * u, 22 * u, u, t)
                    y += 54 * u
                    smallCaps(c, x.headline, W * 0.05f, y, 25 * u, accent, t, 0, W * 0.9f); y += 18 * u
                    val ctaTop = H - 152 * u
                    if (x.showPrice && x.price.isNotBlank()) { y = priceLine(c, W * 0.05f, y + 68 * u, 72 * u, ink, W * 0.9f, u, t, 1, oldInline = true) }
                    if (x.details.isNotBlank()) { locationLine(c, x.details, W * 0.05f, y + 46 * u, W * 0.9f, 30 * u, mute, t, 2); y += 52 * u }
                    if (x.finance.isNotBlank() && y + 150 * u < ctaTop) { line(c, x.finance, W * 0.05f, y + 40 * u, 27 * u, medium, mute, W * 0.9f, t, 3); y += 44 * u }
                    if (specs.isNotEmpty() && y + 120 * u < ctaTop) columns(c, specs.take(4), W * 0.05f, y + 26 * u, W * 0.9f, u, t, 3)
                    if (cta()) k.button(c, W * 0.05f, ctaTop, W * 0.9f, 92 * u, u, t, 5, accent, onAccent())
                    footer(c, W, H, u, t, mute)
                }
            }
            "lightbox" -> {
                val bandH = (if (wide) 96 else 122) * u
                fill.reset(); fill.isAntiAlias = true; fill.color = panel; fill.alpha = 245; c.drawRect(0f, 0f, W, bandH, fill)
                val counter = if (n > 1) "${currentSource(t) + 1} / $n" else ""
                tp.reset(); tp.isAntiAlias = true; tp.typeface = medium; tp.textSize = 28 * u; val cw = if (counter.isNotEmpty()) tp.measureText(counter) + 40 * u else 0f
                val txt = if (isLight(panel)) 0xFF111827.toInt() else Color.WHITE
                line(c, x.headline, 30 * u, bandH / 2 + 15 * u, (if (wide) 40 else 40) * u, k.typeface(true), txt, W - 60 * u - cw, t, 0)
                if (counter.isNotEmpty()) { tp.color = txt; tp.alpha = 220; c.drawText(counter, W - 30 * u - tp.measureText(counter), bandH / 2 + 10 * u, tp) }
                tagPill(c, 30 * u, bandH + 22 * u, u, t)
                bottomStack(c, W, H, u, t, wide, dotsAbove = true)
            }
            "just_listed" -> {
                if (wide) {
                    val px = W * 0.58f
                    fill.reset(); fill.isAntiAlias = true; fill.color = panel; c.drawRect(px, 0f, W, H, fill)
                    flag(c, 0f, 48 * u, u, t)
                    panelFlow(c, px + 36 * u, 56 * u, W - px - 72 * u, H, u, t)
                } else {
                    val top = H * (if (H / W > 1.5f) 0.6f else 0.6f)
                    fill.reset(); fill.isAntiAlias = true; fill.color = panel; r.set(0f, top, W, H + 40 * u); c.drawRoundRect(r, 40 * u, 40 * u, fill)
                    flag(c, 0f, 60 * u, u, t)
                    dots(c, W / 2, top - 30 * u, u, t)
                    panelFlow(c, W * 0.06f, top + 40 * u, W * 0.88f, H, u, t)
                }
            }
            "open_house" -> {
                scrim(c, W, H, wide)
                val left = if (wide) W * 0.05f else W * 0.06f; val cw = if (wide) W * 0.5f else W * 0.88f
                var y = if (wide) H * 0.1f else H * 0.44f
                val label = x.tag.ifBlank { "Open house" }
                y = labelBlock(c, label, left, y, 56 * u, u, t, 0) + 18 * u
                y = if (x.event.isNotBlank()) k.block(c, x.event, left, y, cw, 46 * u, black, Color.WHITE, 2, Layout.Alignment.ALIGN_NORMAL, t, 1, true, true, 0.02f)
                    else k.block(c, "Book your viewing time on SeloNaChipa", left, y, cw, 30 * u, medium, Color.WHITE, 2, Layout.Alignment.ALIGN_NORMAL, t, 1, false, true, 0f)
                y += 22 * u
                y = k.block(c, x.headline, left, y, cw, 38 * u, k.typeface(true), Color.WHITE, 2, Layout.Alignment.ALIGN_NORMAL, t, 2, false, true, 0f)
                if (x.details.isNotBlank()) { locationLine(c, x.details, left, y + 40 * u, cw, 28 * u, 0xE6FFFFFF.toInt(), t, 2); y += 48 * u }
                y = priceAndCta(c, left, y + 20 * u, cw, u, t, 3, Color.WHITE)
                if (specs.isNotEmpty()) inlineFacts(c, specs, left, y + 40 * u, cw, 28 * u, Color.WHITE, u, t, 4)
                dots(c, if (wide) W * 0.78f else W / 2, H - 70 * u, u, t)
                footer(c, W, H, u, t, 0xCCFFFFFF.toInt())
            }
            "to_let" -> {
                board(c, if (wide) W * 0.77f else W / 2, if (wide) H * 0.08f else H * 0.07f, if (wide) W * 0.36f else W * 0.62f, u, t)
                bottomStack(c, W, H, u, t, wide, dotsAbove = false)
            }
            "luxury_estate" -> {
                fill.reset(); fill.shader = LinearGradient(0f, H * 0.35f, 0f, H, 0x00000000, 0xE6000000.toInt(), Shader.TileMode.CLAMP); c.drawRect(0f, H * 0.35f, W, H, fill); fill.shader = null
                fill.shader = LinearGradient(0f, 0f, 0f, H * 0.2f, 0x99000000.toInt(), 0x00000000, Shader.TileMode.CLAMP); c.drawRect(0f, 0f, W, H * 0.2f, fill); fill.shader = null
                val e0 = k.intro(t, 0)
                stroke.reset(); stroke.isAntiAlias = true; stroke.style = Paint.Style.STROKE; stroke.color = accent; stroke.alpha = (170 * e0).toInt(); stroke.strokeWidth = 2 * u
                val ins = 28 * u; c.drawRect(ins, ins, W - ins, H - ins, stroke)
                if (x.brand.isNotBlank()) smallCaps(c, x.brand, W / 2, 92 * u, 24 * u, Color.WHITE, t, 0, W * 0.8f, centred = true, spacing = 0.32f)
                var y = if (wide) H * 0.42f else H * 0.56f
                if (x.tag.isNotBlank()) { smallCaps(c, x.tag, W / 2, y, 24 * u, accent, t, 1, W * 0.8f, centred = true, spacing = 0.3f); y += 22 * u }
                y = k.block(c, x.headline, W * 0.1f, y, W * 0.8f, 62 * u, k.typeface(false), Color.WHITE, 2, Layout.Alignment.ALIGN_CENTER, t, 1, false, true, 0f)
                val e = k.intro(t, 2); stroke.alpha = (255 * e).toInt(); c.drawLine(W / 2 - 70 * u * e, y + 22 * u, W / 2 + 70 * u * e, y + 22 * u, stroke); y += 22 * u
                if (x.details.isNotBlank()) { smallCaps(c, x.details, W / 2, y + 46 * u, 22 * u, 0xE6FFFFFF.toInt(), t, 2, W * 0.8f, centred = true, spacing = 0.24f); y += 46 * u }
                if (specs.isNotEmpty()) { inlineFacts(c, specs, W * 0.1f, y + 48 * u, W * 0.8f, 26 * u, Color.WHITE, u, t, 3, centred = true, iconColour = accent); y += 48 * u }
                if (x.showPrice && x.price.isNotBlank()) { smallCaps(c, x.price, W / 2, y + 74 * u, 44 * u, accent, t, 4, W * 0.8f, centred = true, spacing = 0.12f); y += 74 * u }
                if (cta()) k.button(c, W * 0.2f, min(y + 34 * u, H - 150 * u), W * 0.6f, 84 * u, u, t, 5, accent, onAccent())
                footer(c, W, H, u, t, 0xB3FFFFFF.toInt(), inset = 40 * u)
            }
            "land_sheet", "commercial_sheet", "farm_board" -> {
                val left = if (wide) W * 0.56f else W * 0.05f; val cw = if (wide) W * 0.41f else W * 0.9f
                var y = if (wide) H * 0.06f else pr.bottom
                if (x.layout == "farm_board" && !wide) {   // organic edge over the photo
                    path.reset(); path.moveTo(0f, pr.bottom - 26 * u)
                    for (i in 0 until 4) path.quadTo(W * (i + 0.5f) / 4, pr.bottom - 26 * u + (if (i % 2 == 0) -18 else 18) * u, W * (i + 1) / 4, pr.bottom - 26 * u)
                    path.lineTo(W, pr.bottom + 2 * u); path.lineTo(0f, pr.bottom + 2 * u); path.close(); fill.reset(); fill.isAntiAlias = true; fill.color = panel; c.drawPath(path, fill)
                }
                if (x.layout == "commercial_sheet") {
                    val label = x.tag.ifBlank { if (x.price.contains("/")) "For lease" else "For sale" }
                    val bh = 72 * u
                    if (wide) { y = labelBlock(c, label, left, y, 34 * u, u, t, 0) + 22 * u }
                    else { val e = k.intro(t, 0); fill.reset(); fill.color = accent; fill.alpha = (255 * e).toInt(); c.drawRect(0f, y, W * e, y + bh, fill)
                        smallCaps(c, label, W * 0.05f, y + bh / 2 + 11 * u, 30 * u, onAccent(), t, 0, W * 0.6f, spacing = 0.18f)
                        dots(c, W * 0.85f, y + bh / 2, u, t); y += bh }
                } else {
                    if (!wide) { tagPill(c, 22 * u, 22 * u, u, t); dots(c, W / 2, pr.bottom - (if (x.layout == "farm_board") 58 else 26) * u, u, t) }
                    else if (x.tag.isNotBlank()) { tagPill(c, left, y, u, t); y += 74 * u }
                }
                val ctaTop = H - (if (wide) 136 else 150) * u
                y = infoBlock(c, left, y + (if (wide) 0f else 26 * u), cw, u, t)
                when (x.layout) {
                    "farm_board" -> tiles(c, specs, left, y + 22 * u, cw, ctaTop - 18 * u, u, t, 3)
                    else -> table(c, rows.filter { !it.first.startsWith("Price per") }, left, y + 18 * u, cw, ctaTop - 18 * u, u, t, 3, boxed = x.layout == "commercial_sheet")
                }
                if (cta()) k.button(c, left, ctaTop, cw, (if (wide) 76 else 92) * u, u, t, 5, accent, onAccent())
                if (wide) footer(c, W, H, u, t, mute, centreX = left + cw / 2) else footer(c, W, H, u, t, mute)
            }
            "land_plot" -> {
                scrim(c, W, H, wide)
                val left = if (wide) W * 0.05f else W * 0.06f; val cw = if (wide) W * 0.5f else W * 0.88f
                var y = if (wide) H * 0.12f else H * 0.4f
                val area = specs.firstOrNull { it.startsWith("plot|") || it.startsWith("area|") }
                if (area != null) {
                    smallCaps(c, if (area.startsWith("plot|")) "Plot size" else "Size", left, y, 26 * u, accent, t, 0, cw); y += 10 * u
                    y = k.block(c, area.substringAfter('|'), left, y, cw, 120 * u, black, Color.WHITE, 1, Layout.Alignment.ALIGN_NORMAL, t, 0, true, true, 0f) + 8 * u
                }
                val rest = specs.filter { it != area }
                if (rest.isNotEmpty()) y = pills(c, rest.take(if (wide) 5 else 4).map { it.substringAfter('|') }, left, y + 6 * u, cw, u, t, 1) + 18 * u
                y = k.block(c, x.headline, left, y, cw, 42 * u, k.typeface(true), Color.WHITE, 2, Layout.Alignment.ALIGN_NORMAL, t, 2, false, true, 0f)
                if (x.details.isNotBlank()) { locationLine(c, x.details, left, y + 40 * u, cw, 28 * u, 0xE6FFFFFF.toInt(), t, 2); y += 48 * u }
                priceAndCta(c, left, y + 20 * u, cw, u, t, 3, Color.WHITE)
                dots(c, if (wide) W * 0.78f else W / 2, H - 70 * u, u, t)
                footer(c, W, H, u, t, 0xCCFFFFFF.toInt())
            }
        }
    }

    /* ================================================================== shared blocks */

    /** Title, place, facts, price and button on a dark scrim at the bottom of a full-bleed photo (lightbox, to let). */
    private fun bottomStack(c: Canvas, W: Float, H: Float, u: Float, t: Float, wide: Boolean, dotsAbove: Boolean) {
        scrim(c, W, H, wide)
        val left = if (wide) W * 0.05f else W * 0.06f; val cw = if (wide) W * 0.5f else W * 0.88f
        // measure bottom-up so the stack always sits on the photo's lower part
        val hasFin = x.finance.isNotBlank(); val hasFacts = specs.isNotEmpty(); val hasPlace = x.details.isNotBlank()
        val stackH = (if (x.layout == "to_let") 100 else 0) * u + (if (hasPlace) 48 else 0) * u + 96 * u + (if (hasFin) 44 else 0) * u + (if (hasFacts) 56 else 0) * u + (if (x.showPrice && x.oldPrice.isNotBlank()) 40 else 0) * u
        var y = (H - 64 * u - stackH).coerceAtLeast(H * (if (wide) 0.3f else 0.5f))
        if (dotsAbove) dots(c, W / 2, y - 34 * u, u, t)
        if (x.layout == "to_let") y = k.block(c, x.headline, left, y, cw, 42 * u, k.typeface(true), Color.WHITE, 2, Layout.Alignment.ALIGN_NORMAL, t, 1, false, true, 0f)
        if (hasPlace) { locationLine(c, x.details, left, y + 40 * u, cw, 28 * u, 0xE6FFFFFF.toInt(), t, 2); y += 48 * u }
        y = priceAndCta(c, left, y + 16 * u, cw, u, t, 3, Color.WHITE)
        if (hasFin) { line(c, x.finance, left, y + 40 * u, 27 * u, medium, 0xE6FFFFFF.toInt(), cw, t, 4); y += 44 * u }
        if (hasFacts) inlineFacts(c, specs, left, y + 42 * u, cw, 28 * u, Color.WHITE, u, t, 4)
        if (!dotsAbove) dots(c, if (wide) W * 0.78f else W / 2, H - 70 * u, u, t)
        footer(c, W, H, u, t, 0xCCFFFFFF.toInt())
    }

    /** Content of the white panel on "just listed" boards. */
    private fun panelFlow(c: Canvas, left: Float, top: Float, cw: Float, H: Float, u: Float, t: Float) {
        var y = top
        y = k.block(c, x.headline, left, y, cw, 46 * u, k.typeface(true), ink, 2, Layout.Alignment.ALIGN_NORMAL, t, 1, false, false, 0f)
        if (x.details.isNotBlank()) { locationLine(c, x.details, left, y + 40 * u, cw, 28 * u, mute, t, 2); y += 50 * u }
        y = priceAndCta(c, left, y + 16 * u, cw, u, t, 3, accent, btnFill = ink, btnText = panel)
        if (x.finance.isNotBlank()) { line(c, x.finance, left, y + 40 * u, 26 * u, medium, mute, cw, t, 4); y += 42 * u }
        if (specs.isNotEmpty() && y + 60 * u < H - 40 * u) { inlineFacts(c, specs, left, y + 44 * u, cw, 28 * u, ink, u, t, 4, iconColour = accent); y += 56 * u }
        val room = H - 46 * u - y
        if (feats.isNotEmpty() && room > 90 * u) checklist(c, feats.take(((room - 20 * u) / (58 * u)).toInt().coerceIn(1, 2) * 2), left, y + 18 * u, cw, ink, u, t, 5, 2)
        footer(c, left + cw / 2, H, u, t, mute, centreX = left + cw / 2)
    }

    /** Wide formats: the text column beside the photo (listing card, gallery). */
    private fun sideColumn(c: Canvas, left: Float, top: Float, cw: Float, H: Float, u: Float, t: Float, colour: Int, grid: Boolean, columns: Boolean = false) {
        var y = top
        if (x.layout == "gallery") { tagPill(c, left, y, u, t); if (x.tag.isNotBlank()) y += 74 * u; smallCaps(c, x.headline, left, y + 24 * u, 22 * u, accent, t, 0, cw); y += 30 * u }
        else { if (x.tag.isNotBlank()) { tagPill(c, left, y, u, t); y += 74 * u }
            y = k.block(c, x.headline, left, y, cw, 46 * u, k.typeface(true), colour, 3, Layout.Alignment.ALIGN_NORMAL, t, 0, false, false, 0f) }
        if (x.showPrice && x.price.isNotBlank()) y = priceLine(c, left, y + 62 * u, 58 * u, colour, cw, u, t, 1, oldInline = false)
        if (x.details.isNotBlank()) { locationLine(c, x.details, left, y + 42 * u, cw, 26 * u, mute, t, 2); y += 48 * u }
        if (x.finance.isNotBlank()) { line(c, x.finance, left, y + 36 * u, 24 * u, medium, mute, cw, t, 3); y += 40 * u }
        val ctaTop = H - 118 * u
        if (specs.isNotEmpty()) {
            if (columns) { if (y + 110 * u < ctaTop) columns(c, specs.take(4), left, y + 22 * u, cw, u, t, 3) }
            else if (grid) { val rows = specs.take(4).chunked(2); rows.forEachIndexed { i, rw -> if (y + 22 * u + (i + 1) * 104 * u < ctaTop) factsBar(c, left, y + 22 * u + i * 104 * u, cw, 92 * u, rw, u, t, 3 + i) } }
        }
        if (cta()) k.button(c, left, ctaTop, cw, 80 * u, u, t, 5, accent, onAccent())
        if (x.brand.isNotBlank()) { tp.reset(); tp.isAntiAlias = true; tp.typeface = medium; tp.textSize = 20 * u; tp.letterSpacing = 0.08f; tp.color = mute; tp.alpha = (220 * k.intro(t, 6)).toInt()
            val s = "${x.brand} · on SeloNaChipa".uppercase(); c.drawText(ellipsize(s, cw), left, H - 18 * u, tp) }
    }

    /** Price on the left, button on the right; returns the baseline of the price row. */
    private fun priceAndCta(c: Canvas, left: Float, top: Float, cw: Float, u: Float, t: Float, k0: Int, colour: Int, btnFill: Int = accent, btnText: Int = onAccent()): Float {
        val bw = if (cta()) min(cw * 0.42f, 400 * u) else 0f
        val base = top + 62 * u
        if (x.showPrice && x.price.isNotBlank()) priceLine(c, left, base, 64 * u, colour, cw - bw - 24 * u, u, t, k0, oldInline = false)
        if (cta()) k.button(c, left + cw - bw, base - 64 * u, bw, 82 * u, u, t, k0 + 1, btnFill, btnText)
        return base + 12 * u
    }

    /** Price (period smaller) with the earlier price struck through, above it or beside it; returns the baseline. */
    private fun priceLine(c: Canvas, left: Float, baseline: Float, size: Float, colour: Int, maxW: Float, u: Float, t: Float, k0: Int, oldInline: Boolean): Float {
        if (!x.showPrice || x.price.isBlank()) return baseline - size
        val e = k.intro(t, k0); if (e <= 0f) return baseline
        val main = x.price.substringBefore(" / ").trim(); val per = x.price.substringAfter(" / ", "").let { if (it.isBlank()) "" else " / $it" }
        tp.reset(); tp.isAntiAlias = true; tp.typeface = black; tp.color = colour; tp.alpha = (255 * e).toInt(); tp.textSize = size
        val perW = { if (per.isEmpty()) 0f else measure(per, tp.textSize * 0.42f, medium) + 6 * u }
        while (tp.measureText(main) + perW() > maxW * (if (oldInline && x.oldPrice.isNotBlank()) 0.68f else 1f) && tp.textSize > 18 * u) tp.textSize *= 0.93f
        val dy = (1 - e) * 22 * u
        if (!isLight(colour)) tp.clearShadowLayer() else tp.setShadowLayer(8 * u, 0f, 2 * u, 0x80000000.toInt())
        c.drawText(main, left, baseline + dy, tp); val mw = tp.measureText(main)
        if (per.isNotEmpty()) { val big = tp.textSize; tp.typeface = medium; tp.textSize = big * 0.42f; c.drawText(per, left + mw + 6 * u, baseline + dy, tp); tp.textSize = big; tp.typeface = black }
        if (x.oldPrice.isNotBlank()) {
            val old = x.oldPrice.substringBefore(" / ").trim()
            tp.typeface = regular; tp.textSize = size * 0.42f; tp.isStrikeThruText = true; tp.alpha = (190 * e).toInt()
            if (oldInline) c.drawText(old, left + mw + (if (per.isNotEmpty()) measure(per, size * 0.42f, medium) + 26 * u else 22 * u), baseline + dy, tp)
            else c.drawText(old, left, baseline - size * 0.92f + dy, tp)
            tp.isStrikeThruText = false
        }
        tp.clearShadowLayer()
        return baseline + 10 * u
    }

    private fun measure(s: String, size: Float, face: Typeface): Float { val p = TextPaint(Paint.ANTI_ALIAS_FLAG); p.typeface = face; p.textSize = size; return p.measureText(s) }

    /** Price, button, payment line, and highlights for the listing card. Returns the bottom y. */
    private fun priceArea(c: Canvas, left: Float, top: Float, cw: Float, u: Float, t: Float, k0: Int, colour: Int, mute: Int): Float {
        var y = priceAndCta(c, left, top, cw, u, t, k0, colour)
        if (x.finance.isNotBlank()) { line(c, x.finance, left, y + 32 * u, 26 * u, medium, mute, cw, t, k0 + 1); y += 40 * u }
        return y
    }

    /** White facts bar: icon, value and label per column (size, plot, beds, baths). */
    private fun factsBar(c: Canvas, left: Float, top: Float, width: Float, height: Float, items: List<String>, u: Float, t: Float, k0: Int) {
        val e = k.intro(t, k0); if (e <= 0f || items.isEmpty()) return
        c.save(); c.translate(0f, (1 - e) * 26 * u)
        val bg = if (isLight(panel)) blend(panel, Color.BLACK, 0.035f) else blend(panel, Color.WHITE, 0.08f)
        fill.reset(); fill.isAntiAlias = true; fill.color = bg; fill.alpha = (255 * e).toInt(); r.set(left, top, left + width, top + height); c.drawRoundRect(r, 18 * u, 18 * u, fill)
        val colW = width / items.size
        items.forEachIndexed { i, s ->
            val (icon, value, label) = split(s)
            val x0 = left + colW * i
            if (i > 0) { stroke.reset(); stroke.isAntiAlias = true; stroke.style = Paint.Style.STROKE; stroke.color = ink; stroke.alpha = (40 * e).toInt(); stroke.strokeWidth = 2 * u
                c.drawLine(x0, top + height * 0.2f, x0, top + height * 0.8f, stroke) }
            val isz = min(height * 0.36f, colW * 0.26f)
            icon(c, icon, x0 + 16 * u + isz / 2, top + height / 2, isz, accent, u, e)
            val tx = x0 + 28 * u + isz; val avail = colW - (tx - x0) - 8 * u
            tp.reset(); tp.isAntiAlias = true; tp.typeface = black; tp.color = ink; tp.alpha = (255 * e).toInt(); tp.textSize = min(36 * u, height * 0.32f)
            while (tp.measureText(value) > avail && tp.textSize > 12 * u) tp.textSize *= 0.92f
            c.drawText(value, tx, top + height * 0.48f, tp)
            tp.typeface = medium; tp.color = mute; tp.alpha = (230 * e).toInt(); tp.textSize = min(22 * u, height * 0.2f)
            c.drawText(ellipsize(label, avail), tx, top + height * 0.78f, tp)
        }
        c.restore()
    }

    /** Portal-style columns: big value over a small label, with dividers (Beds | Baths | Size | Plot). */
    private fun columns(c: Canvas, items: List<String>, left: Float, top: Float, width: Float, u: Float, t: Float, k0: Int) {
        val e = k.intro(t, k0); if (e <= 0f || items.isEmpty()) return
        val colW = width / items.size
        items.forEachIndexed { i, s ->
            val (_, value, label) = split(s)
            val x0 = left + colW * i + (if (i > 0) 18 * u else 0f)
            if (i > 0) { stroke.reset(); stroke.isAntiAlias = true; stroke.style = Paint.Style.STROKE; stroke.color = ink; stroke.alpha = (55 * e).toInt(); stroke.strokeWidth = 2 * u
                c.drawLine(left + colW * i, top, left + colW * i, top + 84 * u, stroke) }
            val avail = colW - 26 * u
            tp.reset(); tp.isAntiAlias = true; tp.typeface = black; tp.color = ink; tp.alpha = (255 * e).toInt(); tp.textSize = 44 * u
            while (tp.measureText(value) > avail && tp.textSize > 14 * u) tp.textSize *= 0.92f
            c.drawText(value, x0, top + 44 * u + (1 - e) * 18 * u, tp)
            tp.typeface = medium; tp.color = mute; tp.alpha = (230 * e).toInt(); tp.textSize = 24 * u
            c.drawText(ellipsize(label, avail), x0, top + 80 * u + (1 - e) * 18 * u, tp)
        }
    }

    /** "3 Beds" → (bed, 3, Beds); "240 m²" → (area, 240 m², Floor area); "Title deed" → (title, Title deed, Tenure). */
    private fun split(s: String): Triple<String, String, String> {
        val icon = s.substringBefore('|', "check"); val text = s.substringAfter('|').trim()
        val iconLabel = when (icon) { "area" -> "Floor area"; "plot" -> "Plot"; "title" -> "Tenure"; "park" -> "Parking"; "floors" -> "Floors"; "home" -> if (Regex("^\\d").containsMatchIn(text)) "Units" else "Use"
            "key" -> "Status"; "pool" -> "Pool"; "bed" -> "Beds"; "bath" -> "Baths"; "water" -> "Water"; "power" -> "Electricity"; "road" -> "Road access"
            "check" -> "Survey"; else -> "" }
        if (icon == "area" || icon == "plot") return Triple(icon, text, iconLabel)
        val m = Regex("^([\\d.,]+)\\s+(.+)$").find(text)
        return if (m != null) Triple(icon, m.groupValues[1], m.groupValues[2]) else Triple(icon, text, iconLabel)
    }

    /** Small icons with text in one row, wrapping off when out of room. */
    private fun inlineFacts(c: Canvas, items: List<String>, left: Float, cy: Float, width: Float, size: Float, colour: Int, u: Float, t: Float, k0: Int,
                            centred: Boolean = false, iconColour: Int = colour) {
        val e = k.intro(t, k0); if (e <= 0f) return
        tp.reset(); tp.isAntiAlias = true; tp.typeface = medium; tp.textSize = size
        val gap = 30 * u; val isz = size * 1.15f
        val shown = mutableListOf<String>(); var total = 0f
        for (s in items) { val w = isz + 10 * u + tp.measureText(s.substringAfter('|')); if (total + w + (if (shown.isEmpty()) 0f else gap) > width) break; total += w + (if (shown.isEmpty()) 0f else gap); shown += s }
        var xx = if (centred) left + (width - total) / 2 else left
        for (s in shown) {
            icon(c, s.substringBefore('|', "check"), xx + isz / 2, cy, isz, iconColour, u, e)
            tp.color = colour; tp.alpha = (240 * e).toInt(); tp.typeface = medium; tp.textSize = size
            if (!isLight(colour)) tp.clearShadowLayer() else tp.setShadowLayer(6 * u, 0f, 2 * u, 0x80000000.toInt())
            val label = s.substringAfter('|'); c.drawText(label, xx + isz + 10 * u, cy + size * 0.36f, tp); tp.clearShadowLayer()
            xx += isz + 10 * u + tp.measureText(label) + gap
        }
    }

    private fun pills(c: Canvas, items: List<String>, left: Float, top: Float, width: Float, u: Float, t: Float, k0: Int): Float {
        var xx = left; var y = top; val ph = 52 * u
        items.forEachIndexed { i, s ->
            val e = k.intro(t, k0 + i / 2); if (e <= 0f) return@forEachIndexed
            tp.reset(); tp.isAntiAlias = true; tp.typeface = medium; tp.textSize = 26 * u
            val pw = tp.measureText(s) + 40 * u
            if (xx + pw > left + width && xx > left) { xx = left; y += ph + 12 * u }
            fill.reset(); fill.isAntiAlias = true; fill.color = 0x33FFFFFF; fill.alpha = (70 * e).toInt(); r.set(xx, y, xx + pw, y + ph); c.drawRoundRect(r, ph / 2, ph / 2, fill)
            stroke.reset(); stroke.isAntiAlias = true; stroke.style = Paint.Style.STROKE; stroke.color = Color.WHITE; stroke.alpha = (170 * e).toInt(); stroke.strokeWidth = 2 * u; c.drawRoundRect(r, ph / 2, ph / 2, stroke)
            tp.color = Color.WHITE; tp.alpha = (255 * e).toInt(); c.drawText(s, xx + 20 * u, y + ph / 2 - (tp.descent() + tp.ascent()) / 2, tp)
            xx += pw + 12 * u
        }
        return y + ph
    }

    private fun checklist(c: Canvas, items: List<String>, left: Float, top: Float, width: Float, colour: Int, u: Float, t: Float, k0: Int, columns: Int) {
        val colW = width / columns
        items.forEachIndexed { i, s ->
            val e = k.intro(t, k0 + i / columns); if (e <= 0f) return@forEachIndexed
            val x0 = left + colW * (i % columns); val y0 = top + (i / columns) * 58 * u
            fill.reset(); fill.isAntiAlias = true; fill.color = accent; fill.alpha = (255 * e).toInt(); c.drawCircle(x0 + 15 * u, y0 + 20 * u, 15 * u, fill)
            stroke.reset(); stroke.isAntiAlias = true; stroke.style = Paint.Style.STROKE; stroke.strokeCap = Paint.Cap.ROUND; stroke.color = onAccent(); stroke.strokeWidth = 4 * u; stroke.alpha = (255 * e).toInt()
            path.reset(); path.moveTo(x0 + 8 * u, y0 + 20 * u); path.lineTo(x0 + 13 * u, y0 + 26 * u); path.lineTo(x0 + 23 * u, y0 + 13 * u); c.drawPath(path, stroke)
            tp.reset(); tp.isAntiAlias = true; tp.typeface = medium; tp.color = colour; tp.alpha = (240 * e).toInt(); tp.textSize = 25 * u
            c.drawText(ellipsize(s, colW - 52 * u), x0 + 40 * u, y0 + 29 * u, tp)
        }
    }

    private fun ellipsize(s: String, maxW: Float): String { var out = s; while (tp.measureText(out) > maxW && out.length > 3) out = out.dropLast(2).trimEnd() + "…"; return out }

    /** One line of text, shrunk to fit. */
    private fun line(c: Canvas, s: String, left: Float, baseline: Float, size: Float, face: Typeface, colour: Int, maxW: Float, t: Float, k0: Int) {
        if (s.isBlank()) return
        val e = k.intro(t, k0); if (e <= 0f) return
        tp.reset(); tp.isAntiAlias = true; tp.typeface = face; tp.textSize = size; tp.color = colour; tp.alpha = (Color.alpha(colour) * e).toInt()
        while (tp.measureText(s) > maxW && tp.textSize > size * 0.6f) tp.textSize *= 0.93f
        c.drawText(ellipsize(s, maxW), left, baseline + (1 - e) * 16 * u0(size), tp)
    }
    private fun u0(size: Float) = size / 30f

    private fun smallCaps(c: Canvas, s: String, x0: Float, baseline: Float, size: Float, colour: Int, t: Float, k0: Int, maxW: Float, centred: Boolean = false, spacing: Float = 0.14f) {
        if (s.isBlank()) return
        val e = k.intro(t, k0); if (e <= 0f) return
        tp.reset(); tp.isAntiAlias = true; tp.typeface = black; tp.textSize = size; tp.letterSpacing = spacing; tp.color = colour; tp.alpha = (Color.alpha(colour) * e).toInt()
        val up = s.uppercase(); while (tp.measureText(up) > maxW && tp.textSize > size * 0.55f) tp.textSize *= 0.93f
        val str = ellipsize(up, maxW)
        c.drawText(str, if (centred) x0 - tp.measureText(str) / 2 else x0, baseline + (1 - e) * 14 * (size / 24f), tp)
    }

    private fun locationLine(c: Canvas, s: String, left: Float, baseline: Float, maxW: Float, size: Float, colour: Int, t: Float, k0: Int) {
        val e = k.intro(t, k0); if (e <= 0f || s.isBlank()) return
        icon(c, "pin", left + size * 0.45f, baseline - size * 0.36f, size * 1.05f, if (isLight(panel) && x.layout in setOf("listing_card", "gallery", "just_listed")) accent else colour, size / 30f, e)
        line(c, s, left + size * 1.15f, baseline, size, medium, colour, maxW - size * 1.15f, t, k0)
    }

    private fun tagPill(c: Canvas, left: Float, top: Float, u: Float, t: Float) {
        if (x.tag.isBlank()) return
        val e = k.intro(t, 0); if (e <= 0f) return
        tp.reset(); tp.isAntiAlias = true; tp.typeface = black; tp.textSize = 25 * u; tp.letterSpacing = 0.14f
        val s = x.tag.uppercase(); val pw = tp.measureText(s) + 40 * u; val ph = 54 * u
        c.save(); c.translate(-(1 - e) * 40 * u, 0f)
        fill.reset(); fill.isAntiAlias = true; fill.color = accent; fill.alpha = (255 * e).toInt(); r.set(left, top, left + pw, top + ph); c.drawRoundRect(r, 10 * u, 10 * u, fill)
        tp.color = onAccent(); tp.alpha = (255 * e).toInt(); c.drawText(s, left + 20 * u, top + ph / 2 - (tp.descent() + tp.ascent()) / 2, tp); c.restore()
    }

    /** Banner from the left edge with a notched end ("JUST LISTED", "NEW PRICE"). */
    private fun flag(c: Canvas, left: Float, top: Float, u: Float, t: Float) {
        val label = x.tag.ifBlank { "Just listed" }.uppercase()
        val e = k.intro(t, 0); if (e <= 0f) return
        tp.reset(); tp.isAntiAlias = true; tp.typeface = black; tp.textSize = 40 * u; tp.letterSpacing = 0.12f
        val tw = tp.measureText(label); val fh = 88 * u; val fw = (tw + 90 * u) * e
        path.reset(); path.moveTo(left, top); path.lineTo(left + fw, top); path.lineTo(left + fw - 30 * u, top + fh / 2); path.lineTo(left + fw, top + fh); path.lineTo(left, top + fh); path.close()
        k.sprite(c, left + fw * 0.4f, top + fh * 0.8f, fw * 0.5f, Color.BLACK, 0.25f)
        fill.reset(); fill.isAntiAlias = true; fill.color = accent; c.drawPath(path, fill)
        c.save(); c.clipPath(path); tp.color = onAccent(); c.drawText(label, left + 34 * u, top + fh / 2 - (tp.descent() + tp.ascent()) / 2, tp); c.restore()
    }

    /** Solid label block (open house). Returns the bottom. */
    private fun labelBlock(c: Canvas, s: String, left: Float, top: Float, size: Float, u: Float, t: Float, k0: Int): Float {
        val e = k.intro(t, k0); if (e <= 0f) return top + size * 1.6f
        tp.reset(); tp.isAntiAlias = true; tp.typeface = black; tp.textSize = size; tp.letterSpacing = 0.06f
        val up = s.uppercase(); val tw = tp.measureText(up); val bh = size * 1.6f
        fill.reset(); fill.isAntiAlias = true; fill.color = accent; fill.alpha = (255 * e).toInt(); r.set(left, top, left + (tw + 48 * u) * e, top + bh); c.drawRoundRect(r, 8 * u, 8 * u, fill)
        c.save(); c.clipRect(r); tp.color = onAccent(); c.drawText(up, left + 24 * u, top + bh / 2 - (tp.descent() + tp.ascent()) / 2, tp); c.restore()
        return top + bh
    }

    /** Agent's board on two posts, swinging in ("TO LET" / "FOR SALE"). */
    private fun board(c: Canvas, cx: Float, top: Float, bw: Float, u: Float, t: Float) {
        val e = k.intro(t, 0); if (e <= 0f) return
        val bh = bw * 0.52f
        c.save(); c.rotate((1 - e) * -14f + 1.2f * sin(t * 1.6f), cx, top); c.translate(0f, -(1 - e) * bh)
        val left = cx - bw / 2
        // posts
        fill.reset(); fill.isAntiAlias = true; fill.color = 0xFF3F2A1D.toInt()
        c.drawRect(left + bw * 0.14f, top + bh * 0.5f, left + bw * 0.14f + 16 * u, top + bh * 1.55f, fill); c.drawRect(left + bw * 0.86f - 16 * u, top + bh * 0.5f, left + bw * 0.86f, top + bh * 1.55f, fill)
        k.sprite(c, cx, top + bh * 0.6f, bw * 0.6f, Color.BLACK, 0.35f)
        r.set(left, top, left + bw, top + bh); fill.color = Color.WHITE; c.drawRoundRect(r, 12 * u, 12 * u, fill)
        r.set(left + 8 * u, top + 8 * u, left + bw - 8 * u, top + bh * 0.68f); fill.color = accent; c.drawRoundRect(r, 8 * u, 8 * u, fill)
        val label = x.tag.ifBlank { if (x.price.contains("/")) "To let" else "For sale" }.uppercase()
        tp.reset(); tp.isAntiAlias = true; tp.typeface = black; tp.color = onAccent(); tp.textSize = r.height() * 0.6f; tp.letterSpacing = 0.04f
        while (tp.measureText(label) > r.width() * 0.86f && tp.textSize > 10 * u) tp.textSize *= 0.93f
        c.drawText(label, r.centerX() - tp.measureText(label) / 2, r.centerY() - (tp.descent() + tp.ascent()) / 2, tp)
        val sub = (x.brand.ifBlank { "SeloNaChipa" }).uppercase()
        tp.typeface = black; tp.color = 0xFF111827.toInt(); tp.textSize = bh * 0.13f; tp.letterSpacing = 0.1f
        while (tp.measureText(sub) > bw * 0.86f && tp.textSize > 8 * u) tp.textSize *= 0.93f
        c.drawText(sub, cx - tp.measureText(sub) / 2, top + bh * 0.86f, tp)
        c.restore()
    }

    /** Thumbnail grid of the listing's other photos; the last shows "+N" when there are more. */
    private fun thumbRow(c: Canvas, idx: List<Int>, area: RectF, u: Float, t: Float) {
        if (idx.isEmpty()) return
        val slots = min(3, idx.size); val gap = 8 * u
        val tw = (area.width() - gap * (slots + 1)) / slots; val th = min(area.height() - gap, tw * 0.75f)
        for (i in 0 until slots) {
            val e = k.intro(t, 1 + i); if (e <= 0f) continue
            val l = area.left + gap + i * (tw + gap); r.set(l, area.top, l + tw, area.top + th)
            val src = a.sources.getOrNull(idx[i])?.photo ?: continue
            c.save(); path.reset(); path.addRoundRect(r, 10 * u, 10 * u, Path.Direction.CW); c.clipPath(path)
            val s = max(r.width() / src.width, r.height() / src.height); val bw = src.width * s; val bh = src.height * s
            fill.reset(); fill.isFilterBitmap = true; fill.alpha = (255 * e).toInt()
            c.drawBitmap(src, null, RectF(r.centerX() - bw / 2, r.centerY() - bh / 2, r.centerX() + bw / 2, r.centerY() + bh / 2), fill)
            val more = idx.size - slots
            if (i == slots - 1 && more > 0) { fill.reset(); fill.color = 0x8C000000.toInt(); c.drawRect(r, fill)
                tp.reset(); tp.isAntiAlias = true; tp.typeface = black; tp.color = Color.WHITE; tp.textSize = th * 0.3f; val s2 = "+$more"; c.drawText(s2, r.centerX() - tp.measureText(s2) / 2, r.centerY() + tp.textSize * 0.35f, tp) }
            c.restore()
        }
    }

    /** Pager dots: one per photo, the one on screen filled. */
    private fun dots(c: Canvas, cx: Float, cy: Float, u: Float, t: Float) {
        if (n < 2) return
        val cur = currentSource(t); val gap = 22 * u; val left = cx - gap * (n - 1) / 2
        for (i in 0 until n) { fill.reset(); fill.isAntiAlias = true; fill.color = Color.WHITE; fill.alpha = if (i == cur) 255 else 120
            k.sprite(c, left + gap * i, cy, 12 * u, Color.BLACK, 0.3f); c.drawCircle(left + gap * i, cy, if (i == cur) 7 * u else 5 * u, fill) }
    }

    private fun scrim(c: Canvas, W: Float, H: Float, wide: Boolean) {
        fill.reset()
        if (wide) { fill.shader = LinearGradient(0f, 0f, W * 0.7f, 0f, 0xD9000000.toInt(), 0x00000000, Shader.TileMode.CLAMP); c.drawRect(0f, 0f, W * 0.7f, H, fill) }
        else { fill.shader = LinearGradient(0f, H * 0.32f, 0f, H, 0x00000000, 0xE0000000.toInt(), Shader.TileMode.CLAMP); c.drawRect(0f, H * 0.32f, W, H, fill) }
        fill.shader = null
    }

    private fun footer(c: Canvas, W: Float, H: Float, u: Float, t: Float, colour: Int, inset: Float = 0f, centreX: Float = W / 2) {
        val s = listOf(x.brand, "on SeloNaChipa").filter { it.isNotBlank() }.joinToString(" · ").uppercase()
        val e = k.intro(t, 7); tp.reset(); tp.isAntiAlias = true; tp.typeface = medium; tp.color = colour; tp.alpha = (Color.alpha(colour) * e).toInt(); tp.letterSpacing = 0.08f; tp.textSize = 20 * u
        c.drawText(s, centreX - tp.measureText(s) / 2, H - 20 * u - inset, tp)
    }

    /** Headline, place, price with the price-per-area line and the seller's payment line, for the data sheets. Returns the bottom. */
    private fun infoBlock(c: Canvas, left: Float, top: Float, cw: Float, u: Float, t: Float): Float {
        var y = k.block(c, x.headline, left, top, cw, 44 * u, k.typeface(true), ink, 2, Layout.Alignment.ALIGN_NORMAL, t, 1, false, false, 0f)
        if (x.details.isNotBlank()) { locationLine(c, x.details, left, y + 40 * u, cw, 28 * u, mute, t, 1); y += 50 * u }
        if (x.showPrice && x.price.isNotBlank()) y = priceLine(c, left, y + 68 * u, 60 * u, if (isLight(panel)) ink else accent, cw, u, t, 2, oldInline = true)
        val per = x.offer.takeIf { it.startsWith("≈") }
        if (per != null && x.showPrice) { line(c, per, left, y + 30 * u, 26 * u, medium, mute, cw, t, 2); y += 38 * u }
        if (x.finance.isNotBlank()) { line(c, x.finance, left, y + 34 * u, 26 * u, medium, mute, cw, t, 3); y += 40 * u }
        return y
    }

    /** Two-column details table (label over value), as many rows as fit; boxed = commercial metric tiles. */
    private fun table(c: Canvas, items: List<Pair<String, String>>, left: Float, top: Float, cw: Float, bottom: Float, u: Float, t: Float, k0: Int, boxed: Boolean) {
        if (items.isEmpty()) return
        val cellH = 84 * u; val gap = if (boxed) 10 * u else 0f
        val fit = ((bottom - top + gap) / (cellH + gap)).toInt().coerceAtLeast(0) * 2
        val shown = items.take(fit); if (shown.isEmpty()) return
        val colW = (cw - gap) / 2
        val tile = if (isLight(panel)) blend(panel, Color.BLACK, 0.045f) else blend(panel, Color.WHITE, 0.08f)
        shown.forEachIndexed { i, (label, value) ->
            val e = k.intro(t, k0 + i / 4); if (e <= 0f) return@forEachIndexed
            val cx0 = left + (i % 2) * (colW + gap); val cy0 = top + (i / 2) * (cellH + gap) + (1 - e) * 16 * u
            if (boxed) { fill.reset(); fill.isAntiAlias = true; fill.color = tile; fill.alpha = (255 * e).toInt(); r.set(cx0, cy0, cx0 + colW, cy0 + cellH); c.drawRoundRect(r, 14 * u, 14 * u, fill) }
            else {
                stroke.reset(); stroke.isAntiAlias = true; stroke.style = Paint.Style.STROKE; stroke.color = ink; stroke.alpha = (38 * e).toInt(); stroke.strokeWidth = 2 * u
                c.drawLine(cx0, cy0 + cellH, cx0 + colW - 14 * u, cy0 + cellH, stroke)
                if (i % 2 == 1) c.drawLine(cx0 - 10 * u, cy0 + 14 * u, cx0 - 10 * u, cy0 + cellH - 14 * u, stroke)
            }
            val pad = if (boxed) 18 * u else (if (i % 2 == 1) 8 * u else 0f)
            tp.reset(); tp.isAntiAlias = true; tp.typeface = black; tp.textSize = 18 * u; tp.letterSpacing = 0.14f; tp.color = if (boxed || !isLight(panel)) mute else accent; tp.alpha = (230 * e).toInt()
            c.drawText(ellipsize(label.uppercase(), colW - pad * 2), cx0 + pad, cy0 + 32 * u, tp)
            tp.typeface = Typeface.create("sans-serif", Typeface.BOLD); tp.letterSpacing = 0f; tp.color = ink; tp.alpha = (255 * e).toInt(); tp.textSize = 30 * u
            while (tp.measureText(value) > colW - pad * 2 && tp.textSize > 21 * u) tp.textSize *= 0.94f
            c.drawText(ellipsize(value, colW - pad * 2), cx0 + pad, cy0 + 68 * u, tp)
        }
    }

    /** Icon tiles in three columns (farm board): land, water, power, tenure, road, use. */
    private fun tiles(c: Canvas, items: List<String>, left: Float, top: Float, cw: Float, bottom: Float, u: Float, t: Float, k0: Int) {
        if (items.isEmpty()) return
        val gap = 12 * u; val cols = 3; val tw = (cw - gap * (cols - 1)) / cols
        val wantRows = if (items.size > cols) 2 else 1
        val th = ((bottom - top - gap * (wantRows - 1)) / wantRows).coerceAtMost(128 * u)
        val fitRows = if (th >= 100 * u) wantRows else ((bottom - top + gap) / (128 * u + gap)).toInt().coerceIn(0, 1)
        val tile = if (isLight(panel)) blend(panel, Color.BLACK, 0.05f) else blend(panel, Color.WHITE, 0.09f)
        items.take(fitRows * cols).forEachIndexed { i, s ->
            val e = k.intro(t, k0 + i / cols); if (e <= 0f) return@forEachIndexed
            val (icon, value, label) = split(s)
            val x0 = left + (i % cols) * (tw + gap); val y0 = top + (i / cols) * (th + gap) + (1 - e) * 18 * u
            fill.reset(); fill.isAntiAlias = true; fill.color = tile; fill.alpha = (255 * e).toInt(); r.set(x0, y0, x0 + tw, y0 + th); c.drawRoundRect(r, 16 * u, 16 * u, fill)
            val th = if (fitRows == wantRows) th else 128 * u; val sh = th / (128 * u)
            icon(c, icon, x0 + tw / 2, y0 + 34 * u * sh, 36 * u * sh.coerceAtLeast(0.85f), accent, u, e)
            tp.reset(); tp.isAntiAlias = true; tp.typeface = black; tp.color = ink; tp.alpha = (255 * e).toInt(); tp.textSize = 27 * u
            while (tp.measureText(value) > tw - 16 * u && tp.textSize > 16 * u) tp.textSize *= 0.93f
            val v = ellipsize(value, tw - 16 * u); c.drawText(v, x0 + tw / 2 - tp.measureText(v) / 2, y0 + 86 * u * sh, tp)
            tp.typeface = medium; tp.color = mute; tp.alpha = (220 * e).toInt(); tp.textSize = 19 * u
            val l = ellipsize(label, tw - 16 * u); c.drawText(l, x0 + tw / 2 - tp.measureText(l) / 2, y0 + 113 * u * sh, tp)
        }
    }

    /* ================================================================== property icons (line drawings) */

    fun icon(c: Canvas, id: String, cx: Float, cy: Float, size: Float, colour: Int, u: Float, a: Float) {
        val s = size / 2
        stroke.reset(); stroke.isAntiAlias = true; stroke.style = Paint.Style.STROKE; stroke.strokeCap = Paint.Cap.ROUND; stroke.strokeJoin = Paint.Join.ROUND
        stroke.color = colour; stroke.alpha = (255 * a).toInt(); stroke.strokeWidth = max(2f, size * 0.08f)
        fill.reset(); fill.isAntiAlias = true; fill.color = colour; fill.alpha = (255 * a).toInt()
        when (id) {
            "bed" -> { c.drawLine(cx - s * 0.9f, cy - s * 0.6f, cx - s * 0.9f, cy + s * 0.65f, stroke); c.drawLine(cx - s * 0.9f, cy + s * 0.3f, cx + s * 0.9f, cy + s * 0.3f, stroke)
                c.drawLine(cx + s * 0.9f, cy + s * 0.3f, cx + s * 0.9f, cy + s * 0.65f, stroke)
                r.set(cx - s * 0.45f, cy - s * 0.15f, cx + s * 0.9f, cy + s * 0.3f); c.drawRoundRect(r, s * 0.15f, s * 0.15f, stroke)
                r.set(cx - s * 0.78f, cy - s * 0.2f, cx - s * 0.5f, cy + s * 0.1f); c.drawRoundRect(r, s * 0.1f, s * 0.1f, fill) }
            "bath" -> { c.drawLine(cx - s * 0.95f, cy, cx + s * 0.95f, cy, stroke)
                path.reset(); path.moveTo(cx - s * 0.8f, cy); path.lineTo(cx - s * 0.75f, cy + s * 0.35f); path.quadTo(cx - s * 0.7f, cy + s * 0.6f, cx - s * 0.4f, cy + s * 0.6f)
                path.lineTo(cx + s * 0.4f, cy + s * 0.6f); path.quadTo(cx + s * 0.7f, cy + s * 0.6f, cx + s * 0.75f, cy + s * 0.35f); path.lineTo(cx + s * 0.8f, cy); c.drawPath(path, stroke)
                c.drawLine(cx - s * 0.5f, cy + s * 0.6f, cx - s * 0.6f, cy + s * 0.85f, stroke); c.drawLine(cx + s * 0.5f, cy + s * 0.6f, cx + s * 0.6f, cy + s * 0.85f, stroke)
                path.reset(); path.moveTo(cx - s * 0.6f, cy); path.lineTo(cx - s * 0.6f, cy - s * 0.7f); path.quadTo(cx - s * 0.6f, cy - s * 0.9f, cx - s * 0.35f, cy - s * 0.9f); path.lineTo(cx - s * 0.2f, cy - s * 0.9f)
                path.lineTo(cx - s * 0.2f, cy - s * 0.72f); c.drawPath(path, stroke) }
            "area" -> { val q = s * 0.8f; val l = s * 0.35f
                for ((sx, sy) in listOf(-1f to -1f, 1f to -1f, -1f to 1f, 1f to 1f)) { c.drawLine(cx + sx * q, cy + sy * q, cx + sx * (q - l), cy + sy * q, stroke); c.drawLine(cx + sx * q, cy + sy * q, cx + sx * q, cy + sy * (q - l), stroke) }
                c.drawLine(cx - s * 0.35f, cy + s * 0.35f, cx + s * 0.35f, cy - s * 0.35f, stroke)
                c.drawLine(cx + s * 0.35f, cy - s * 0.35f, cx + s * 0.08f, cy - s * 0.35f, stroke); c.drawLine(cx + s * 0.35f, cy - s * 0.35f, cx + s * 0.35f, cy - s * 0.08f, stroke)
                c.drawLine(cx - s * 0.35f, cy + s * 0.35f, cx - s * 0.08f, cy + s * 0.35f, stroke); c.drawLine(cx - s * 0.35f, cy + s * 0.35f, cx - s * 0.35f, cy + s * 0.08f, stroke) }
            "plot" -> { path.reset(); path.moveTo(cx - s * 0.95f, cy + s * 0.6f); path.lineTo(cx - s * 0.5f, cy - s * 0.6f); path.lineTo(cx + s * 0.95f, cy - s * 0.6f); path.lineTo(cx + s * 0.5f, cy + s * 0.6f); path.close()
                c.drawPath(path, stroke); for ((px, py) in listOf(-0.95f to 0.6f, -0.5f to -0.6f, 0.95f to -0.6f, 0.5f to 0.6f)) c.drawCircle(cx + s * px, cy + s * py, s * 0.13f, fill) }
            "park" -> { r.set(cx - s * 0.8f, cy - s * 0.8f, cx + s * 0.8f, cy + s * 0.8f); c.drawRoundRect(r, s * 0.25f, s * 0.25f, stroke)
                path.reset(); path.moveTo(cx - s * 0.25f, cy + s * 0.48f); path.lineTo(cx - s * 0.25f, cy - s * 0.45f); path.lineTo(cx + s * 0.08f, cy - s * 0.45f)
                path.quadTo(cx + s * 0.4f, cy - s * 0.45f, cx + s * 0.4f, cy - s * 0.15f); path.quadTo(cx + s * 0.4f, cy + s * 0.12f, cx + s * 0.08f, cy + s * 0.12f); path.lineTo(cx - s * 0.25f, cy + s * 0.12f); c.drawPath(path, stroke) }
            "floors" -> for (i in 0 until 3) { val y0 = cy - s * 0.6f + i * s * 0.55f; path.reset(); path.moveTo(cx, y0 - s * 0.25f); path.lineTo(cx + s * 0.85f, y0); path.lineTo(cx, y0 + s * 0.25f); path.lineTo(cx - s * 0.85f, y0); path.close(); c.drawPath(path, stroke) }
            "pool" -> { for (i in 0 until 2) { val y0 = cy + s * 0.25f + i * s * 0.35f; path.reset(); path.moveTo(cx - s * 0.9f, y0)
                    for (j in 0 until 4) path.quadTo(cx - s * 0.9f + (j + 0.5f) * s * 0.45f, y0 + (if (j % 2 == 0) -1 else 1) * s * 0.14f, cx - s * 0.9f + (j + 1) * s * 0.45f, y0); c.drawPath(path, stroke) }
                c.drawLine(cx - s * 0.3f, cy + s * 0.1f, cx - s * 0.3f, cy - s * 0.75f, stroke); c.drawLine(cx + s * 0.25f, cy + s * 0.1f, cx + s * 0.25f, cy - s * 0.75f, stroke)
                c.drawLine(cx - s * 0.3f, cy - s * 0.4f, cx + s * 0.25f, cy - s * 0.4f, stroke); c.drawLine(cx - s * 0.3f, cy - s * 0.1f, cx + s * 0.25f, cy - s * 0.1f, stroke) }
            "title" -> { path.reset(); path.moveTo(cx - s * 0.6f, cy - s * 0.85f); path.lineTo(cx + s * 0.25f, cy - s * 0.85f); path.lineTo(cx + s * 0.6f, cy - s * 0.5f); path.lineTo(cx + s * 0.6f, cy + s * 0.85f)
                path.lineTo(cx - s * 0.6f, cy + s * 0.85f); path.close(); c.drawPath(path, stroke)
                for (i in 0 until 3) c.drawLine(cx - s * 0.35f, cy - s * 0.3f + i * s * 0.3f, cx + s * 0.35f, cy - s * 0.3f + i * s * 0.3f, stroke) }
            "home" -> { path.reset(); path.moveTo(cx - s * 0.9f, cy - s * 0.05f); path.lineTo(cx, cy - s * 0.85f); path.lineTo(cx + s * 0.9f, cy - s * 0.05f); c.drawPath(path, stroke)
                path.reset(); path.moveTo(cx - s * 0.62f, cy - s * 0.25f); path.lineTo(cx - s * 0.62f, cy + s * 0.8f); path.lineTo(cx + s * 0.62f, cy + s * 0.8f); path.lineTo(cx + s * 0.62f, cy - s * 0.25f); c.drawPath(path, stroke)
                r.set(cx - s * 0.18f, cy + s * 0.25f, cx + s * 0.18f, cy + s * 0.8f); c.drawRect(r, stroke) }
            "key" -> { c.drawCircle(cx - s * 0.45f, cy, s * 0.35f, stroke); c.drawLine(cx - s * 0.1f, cy, cx + s * 0.9f, cy, stroke)
                c.drawLine(cx + s * 0.55f, cy, cx + s * 0.55f, cy + s * 0.3f, stroke); c.drawLine(cx + s * 0.8f, cy, cx + s * 0.8f, cy + s * 0.25f, stroke) }
            "pin" -> { path.reset(); path.moveTo(cx, cy + s * 0.95f); path.cubicTo(cx - s * 0.3f, cy + s * 0.45f, cx - s * 0.72f, cy + s * 0.05f, cx - s * 0.72f, cy - s * 0.3f)
                path.cubicTo(cx - s * 0.72f, cy - s * 0.75f, cx - s * 0.38f, cy - s * 1.0f, cx, cy - s * 1.0f); path.cubicTo(cx + s * 0.38f, cy - s * 1.0f, cx + s * 0.72f, cy - s * 0.75f, cx + s * 0.72f, cy - s * 0.3f)
                path.cubicTo(cx + s * 0.72f, cy + s * 0.05f, cx + s * 0.3f, cy + s * 0.45f, cx, cy + s * 0.95f); path.close(); c.drawPath(path, fill)
                fill.color = if (isLight(colour)) 0xFF111827.toInt() else Color.WHITE; fill.alpha = (255 * a).toInt(); c.drawCircle(cx, cy - s * 0.3f, s * 0.26f, fill) }
            "water" -> { path.reset(); path.moveTo(cx, cy - s * 0.95f); path.cubicTo(cx + s * 0.25f, cy - s * 0.5f, cx + s * 0.7f, cy, cx + s * 0.7f, cy + s * 0.3f)
                path.cubicTo(cx + s * 0.7f, cy + s * 0.72f, cx + s * 0.38f, cy + s * 0.95f, cx, cy + s * 0.95f); path.cubicTo(cx - s * 0.38f, cy + s * 0.95f, cx - s * 0.7f, cy + s * 0.72f, cx - s * 0.7f, cy + s * 0.3f)
                path.cubicTo(cx - s * 0.7f, cy, cx - s * 0.25f, cy - s * 0.5f, cx, cy - s * 0.95f); path.close(); c.drawPath(path, stroke)
                c.drawArc(RectF(cx - s * 0.4f, cy - s * 0.05f, cx + s * 0.1f, cy + s * 0.65f), 100f, 80f, false, stroke) }
            "power" -> { path.reset(); path.moveTo(cx + s * 0.15f, cy - s * 0.95f); path.lineTo(cx - s * 0.55f, cy + s * 0.12f); path.lineTo(cx - s * 0.02f, cy + s * 0.12f)
                path.lineTo(cx - s * 0.15f, cy + s * 0.95f); path.lineTo(cx + s * 0.55f, cy - s * 0.12f); path.lineTo(cx + s * 0.02f, cy - s * 0.12f); path.close(); c.drawPath(path, stroke) }
            "road" -> { c.drawLine(cx - s * 0.35f, cy - s * 0.9f, cx - s * 0.85f, cy + s * 0.9f, stroke); c.drawLine(cx + s * 0.35f, cy - s * 0.9f, cx + s * 0.85f, cy + s * 0.9f, stroke)
                for (i in 0 until 3) c.drawLine(cx, cy - s * 0.75f + i * s * 0.6f, cx, cy - s * 0.5f + i * s * 0.6f, stroke) }
            else -> car.specIcon(c, id, cx, cy, size, colour, u, a)
        }
    }
}
