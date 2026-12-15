package selo.Nachipa01.domain.adstudio

import android.graphics.*
import android.text.Layout
import android.text.TextPaint
import selo.Nachipa01.domain.adstudio.AdRenderer.Companion.blend
import selo.Nachipa01.domain.adstudio.AdRenderer.Companion.col
import selo.Nachipa01.domain.adstudio.AdRenderer.Companion.darken
import selo.Nachipa01.domain.adstudio.AdRenderer.Companion.isLight
import selo.Nachipa01.domain.adstudio.AdRenderer.Companion.lighten
import selo.Nachipa01.domain.adstudio.AdRenderer.Companion.rnd
import kotlin.math.*

/**
 * Car-dealer ads: the drawn scenes (sky & skyline, showroom floor, hangar & tarmac, open road, dunes, city at night) and
 * the dealer layouts (showroom hero, spec bar, dealer sheet, launch board, price tag) with a specification strip of icons,
 * a feature checklist, the price panel and the dealer badge. Everything is drawn on the phone; only the dealer's own
 * photos and details appear.
 */
class CarAdLayer(private val d: AdDesign, private val k: Kit) {
    /** Text and animation tools shared with [AdRenderer], so car ads move exactly like the others. */
    interface Kit {
        fun block(c: Canvas, text: String, left: Float, top: Float, width: Float, size: Float, face: Typeface, colour: Int, maxLines: Int, align: Layout.Alignment,
                  t: Float, k: Int, upper: Boolean, shadow: Boolean, spacing: Float): Float
        fun button(c: Canvas, left: Float, top: Float, width: Float, height: Float, u: Float, t: Float, k: Int, fill: Int, text: Int)
        fun typeface(bold: Boolean): Typeface
        fun intro(t: Float, k: Int): Float
        fun sprite(c: Canvas, x: Float, y: Float, radius: Float, colour: Int, a: Float)
    }

    private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
    private val stroke = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeCap = Paint.Cap.ROUND; strokeJoin = Paint.Join.ROUND }
    private val tp = TextPaint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG)
    private val path = Path()
    private val r = RectF()
    private val c1 = col(d.sceneColour); private val c2 = col(d.sceneColour2)
    private val accent = col(d.text.brandColour); private val ink = col(d.text.textColour)
    private val black = Typeface.create("sans-serif-black", Typeface.NORMAL)
    private val medium = Typeface.create("sans-serif-medium", Typeface.NORMAL)

    /* ================================================================== scenes */

    fun scene(c: Canvas, w: Int, h: Int, t: Float, id: String, u: Float): Boolean {
        val W = w.toFloat(); val H = h.toFloat()
        fill.reset(); fill.isAntiAlias = true
        when (id) {
            "sky_city" -> {
                val hz = H * 0.6f
                vGrad(c, 0f, 0f, W, hz, intArrayOf(0xFF3E78B8.toInt(), 0xFF8DB6DE.toInt(), 0xFFDCE8F3.toInt()), floatArrayOf(0f, 0.6f, 1f))
                for (i in 0 until 7) { val x = ((rnd(i, 1) + t * 0.01f * (1 + i % 3)) % 1.3f - 0.15f) * W; val y = hz * (0.12f + 0.5f * rnd(i, 2))
                    k.sprite(c, x, y, W * (0.16f + 0.12f * rnd(i, 3)), Color.WHITE, 0.55f); k.sprite(c, x + W * 0.1f, y + 10 * u, W * 0.12f, Color.WHITE, 0.45f) }
                skyline(c, W, hz, u, 0xFF7F96AE.toInt(), 0.75f, seed = 3, maxH = H * 0.2f, windows = false)
                skyline(c, W, hz, u, 0xFF5E7489.toInt(), 1f, seed = 9, maxH = H * 0.11f, windows = false)
                vGrad(c, 0f, hz, W, H, intArrayOf(0xFFB9C0C7.toInt(), 0xFF8A929B.toInt(), 0xFF4B5360.toInt()), floatArrayOf(0f, 0.45f, 1f))
                fill.shader = null; fill.color = Color.WHITE; fill.alpha = 40; c.drawRect(0f, hz, W, hz + 3 * u, fill)
            }
            "showroom_floor" -> {
                val fl = H * 0.66f
                vGrad(c, 0f, 0f, W, fl, intArrayOf(darken(c1, 0.25f), c1, lighten(c1, 0.12f)), floatArrayOf(0f, 0.6f, 1f))
                // ceiling light panels in perspective
                for (i in 0 until 5) { val y = H * (0.03f + 0.045f * i); val inset = W * (0.08f + 0.07f * i); fill.color = Color.WHITE; fill.alpha = 150 - i * 22
                    c.drawRoundRect(RectF(inset, y, W - inset, y + (10 - i) * u), 4 * u, 4 * u, fill) }
                k.sprite(c, W / 2, H * 0.1f, W * 0.7f, Color.WHITE, 0.18f)
                // back wall glass panes
                stroke.reset(); stroke.isAntiAlias = true; stroke.style = Paint.Style.STROKE; stroke.color = Color.WHITE; stroke.alpha = 22; stroke.strokeWidth = 2 * u
                for (i in 1 until 8) c.drawLine(W * i / 8f, H * 0.28f, W * i / 8f, fl, stroke)
                vGrad(c, 0f, fl, W, H, intArrayOf(lighten(c2, 0.18f), c2, darken(c2, 0.5f)), floatArrayOf(0f, 0.4f, 1f))
                fill.shader = null; fill.color = Color.WHITE; fill.alpha = 60; c.drawRect(0f, fl, W, fl + 2 * u, fill)
                c.save(); c.scale(1f, 0.18f, W / 2, fl + H * 0.12f); k.sprite(c, W / 2, fl + H * 0.12f, W * 0.65f, Color.WHITE, 0.35f); c.restore()
            }
            "hangar" -> {
                val top = H * 0.27f; val base = H * 0.64f
                vGrad(c, 0f, 0f, W, top + H * 0.05f, intArrayOf(0xFF4B5563.toInt(), 0xFF6B7280.toInt(), 0xFF9CA3AF.toInt()), floatArrayOf(0f, 0.5f, 1f))
                for (i in 0 until 5) k.sprite(c, rnd(i, 4) * W, top * (0.3f + 0.5f * rnd(i, 5)), W * 0.3f, 0xFF374151.toInt(), 0.5f)
                // corrugated cladding: a dark block on the left, a light long building across
                fill.shader = null
                fill.color = 0xFF2B3138.toInt(); c.drawRect(0f, top + H * 0.05f, W * 0.36f, base, fill)
                for (x in 0 until 9) { fill.color = if (x % 2 == 0) 0xFFE5E7EB.toInt() else 0xFF9CA3AF.toInt(); fill.alpha = 70; c.drawRect(W * 0.36f * x / 9, top + H * 0.05f, W * 0.36f * x / 9 + 6 * u, base, fill) }
                fill.alpha = 255; fill.color = 0xFFD9DCDF.toInt(); c.drawRect(W * 0.36f, top, W, base, fill)
                stroke.reset(); stroke.isAntiAlias = true; stroke.style = Paint.Style.STROKE; stroke.color = 0xFFA3A8AE.toInt(); stroke.strokeWidth = 2.5f * u
                var x = W * 0.36f; while (x < W) { c.drawLine(x, top, x, base, stroke); x += 14 * u }
                fill.color = 0xFFB8BDC2.toInt(); c.drawRect(W * 0.36f, top, W, top + 6 * u, fill)
                fill.color = 0xFF7A8087.toInt(); c.drawRect(0f, base - H * 0.04f, W, base, fill)   // perimeter wall
                vGrad(c, 0f, base, W, H, intArrayOf(0xFFA8A29E.toInt(), 0xFF8B8580.toInt(), 0xFF57534E.toInt()), floatArrayOf(0f, 0.5f, 1f))
                fill.shader = null; for (i in 0 until 260) { fill.color = if (i % 2 == 0) Color.BLACK else Color.WHITE; fill.alpha = 18
                    c.drawCircle(rnd(i, 7) * W, base + rnd(i, 8) * (H - base), (1 + 2 * rnd(i, 9)) * u, fill) }
            }
            "road" -> {
                val hz = H * 0.5f
                vGrad(c, 0f, 0f, W, hz, intArrayOf(darken(c2, 0.2f), c2, c1), floatArrayOf(0f, 0.55f, 1f))
                k.sprite(c, W * 0.5f, hz, W * 0.6f, lighten(c1, 0.5f), 0.7f)
                skyline(c, W, hz, u, darken(c2, 0.45f), 1f, seed = 21, maxH = H * 0.06f, windows = false)
                fill.shader = null; fill.color = 0xFF1F2328.toInt(); c.drawRect(0f, hz, W, H, fill)
                path.reset(); path.moveTo(W * 0.47f, hz); path.lineTo(W * 0.53f, hz); path.lineTo(W * 1.25f, H); path.lineTo(-W * 0.25f, H); path.close()
                fill.color = 0xFF33383F.toInt(); c.drawPath(path, fill)
                for (i in 0 until 8) { val p = ((i / 8f + t * 0.45f) % 1f); val y0 = hz + (H - hz) * p.pow(2.2f); val y1 = hz + (H - hz) * (p + 0.05f).coerceAtMost(1f).pow(2.2f)
                    val hw = (3 + 14 * p) * u; fill.color = Color.WHITE; fill.alpha = (200 * p).toInt().coerceIn(30, 220)
                    path.reset(); path.moveTo(W / 2 - hw * 0.6f, y0); path.lineTo(W / 2 + hw * 0.6f, y0); path.lineTo(W / 2 + hw, y1); path.lineTo(W / 2 - hw, y1); path.close(); c.drawPath(path, fill) }
                stroke.reset(); stroke.isAntiAlias = true; stroke.style = Paint.Style.STROKE; stroke.strokeWidth = 3 * u
                for (i in 0 until 14) { val y = hz + (H - hz) * rnd(i, 4); val len = W * (0.1f + 0.25f * rnd(i, 5)); val x = ((rnd(i, 6) - t * 0.9f * (0.5f + rnd(i, 7))) % 1.4f + 1.4f) % 1.4f * W - W * 0.2f
                    stroke.color = lighten(c1, 0.4f); stroke.alpha = 50; c.drawLine(x, y, x + len, y, stroke) }
            }
            "dunes" -> {
                val hz = H * 0.52f
                vGrad(c, 0f, 0f, W, hz, intArrayOf(0xFF7DB3D8.toInt(), 0xFFF3D9A4.toInt(), 0xFFF7C77B.toInt()), floatArrayOf(0f, 0.7f, 1f))
                k.sprite(c, W * 0.78f, hz * 0.55f, W * 0.3f, 0xFFFFF6D5.toInt(), 0.9f)
                val sand = intArrayOf(0xFFE7B675.toInt(), 0xFFD89B54.toInt(), 0xFFC4823E.toInt(), 0xFFA9682C.toInt())
                fill.shader = null
                for (layer in 0 until 4) { val y0 = hz + (H - hz) * (0.02f + 0.16f * layer); path.reset(); path.moveTo(0f, H); path.lineTo(0f, y0)
                    var x = 0f; while (x <= W) { path.lineTo(x, y0 - sin(x / W * PI.toFloat() * (1.3f + layer * 0.4f) + layer * 1.7f + t * 0.05f) * H * (0.05f - layer * 0.008f)); x += 12 * u }
                    path.lineTo(W, H); path.close(); fill.color = sand[layer]; c.drawPath(path, fill) }
                for (i in 0 until 40) { val p = (t * 0.25f + rnd(i, 3)) % 1f; fill.color = 0xFFFFE8C2.toInt(); fill.alpha = (90 * (1 - p)).toInt(); c.drawCircle(rnd(i, 4) * W + p * W * 0.3f, hz + rnd(i, 5) * (H - hz), 2 * u, fill) }
            }
            "night_city" -> {
                val hz = H * 0.62f
                vGrad(c, 0f, 0f, W, hz, intArrayOf(0xFF070B1A.toInt(), darken(c1, 0.4f), c1), floatArrayOf(0f, 0.7f, 1f))
                skyline(c, W, hz, u, 0xFF141B2D.toInt(), 1f, seed = 5, maxH = H * 0.26f, windows = true)
                skyline(c, W, hz, u, 0xFF0D1220.toInt(), 1f, seed = 13, maxH = H * 0.13f, windows = true)
                vGrad(c, 0f, hz, W, H, intArrayOf(0xFF1A2133.toInt(), 0xFF0B0F1A.toInt()), floatArrayOf(0f, 1f))
                // wet-road reflections of the lights
                for (i in 0 until 22) { val x = rnd(i, 2) * W; fill.shader = LinearGradient(x, hz, x, H, if (i % 3 == 0) 0x55F59E0B else 0x4422D3EE, 0x00000000, Shader.TileMode.CLAMP)
                    c.drawRect(x - 3 * u, hz, x + 3 * u, H, fill) }
                fill.shader = null
                for (i in 0 until 16) k.sprite(c, rnd(i, 6) * W, hz * (0.5f + 0.5f * rnd(i, 7)), (18 + 40 * rnd(i, 8)) * u, if (i % 2 == 0) 0xFFF59E0B.toInt() else 0xFF60A5FA.toInt(), 0.25f + 0.1f * sin(t * 2 + i))
            }
            else -> return false
        }
        fill.shader = null
        return true
    }

    private fun vGrad(c: Canvas, l: Float, tp0: Float, rr: Float, b: Float, colours: IntArray, stops: FloatArray) {
        fill.reset(); fill.isAntiAlias = true; fill.shader = LinearGradient(0f, tp0, 0f, b, colours, stops, Shader.TileMode.CLAMP); c.drawRect(l, tp0, rr, b, fill); fill.shader = null
    }

    private fun skyline(c: Canvas, W: Float, base: Float, u: Float, colour: Int, a: Float, seed: Int, maxH: Float, windows: Boolean) {
        fill.reset(); fill.isAntiAlias = true
        var x = 0f; var i = 0
        while (x < W) {
            val bw = (40 + 90 * rnd(i, seed)) * u; val bh = maxH * (0.3f + 0.7f * rnd(i, seed + 1))
            fill.color = colour; fill.alpha = (255 * a).toInt(); c.drawRect(x, base - bh, x + bw - 3 * u, base, fill)
            if (rnd(i, seed + 2) > 0.7f) c.drawRect(x + bw * 0.45f, base - bh - 18 * u, x + bw * 0.5f, base - bh, fill)
            if (windows) { var wy = base - bh + 10 * u; var row = 0
                while (wy < base - 8 * u) { var wx = x + 6 * u; var col = 0
                    while (wx < x + bw - 12 * u) { if (rnd(i * 31 + row * 7 + col, seed + 5) > 0.55f) { fill.color = 0xFFFDE68A.toInt(); fill.alpha = 170; c.drawRect(wx, wy, wx + 5 * u, wy + 7 * u, fill); fill.color = colour; fill.alpha = (255 * a).toInt() }
                        wx += 11 * u; col++ }
                    wy += 14 * u; row++ } }
            x += bw; i++
        }
    }

    /* ================================================================== layouts */

    fun texts(c: Canvas, w: Int, h: Int, t: Float, u: Float) {
        val W = w.toFloat(); val H = h.toFloat(); val wide = w > h
        val x = d.text
        val specs = x.specs.filter { it.substringAfter('|').isNotBlank() }; val feats = x.features.map { it.trim() }.filter { it.isNotBlank() }
        when (x.layout) {
            "showroom" -> {
                scrimTop(c, W, H * 0.34f, 0x66000000)
                var y = H * 0.045f
                if (x.tag.isNotBlank()) { pill(c, x.tag, W / 2, y, u, t, 0, accent, onAccent(), centred = true); y += 74 * u }
                y = k.block(c, x.headline, W * 0.06f, y, W * 0.88f, (if (wide) 92 else 112) * u, k.typeface(true), ink, 2, Layout.Alignment.ALIGN_CENTER, t, 1, true, true, 0f)
                k.block(c, x.description, W * 0.08f, y + 6 * u, W * 0.84f, 40 * u, k.typeface(false), ink, 2, Layout.Alignment.ALIGN_CENTER, t, 2, true, true, 0.06f)
                val hasOld = x.showPrice && x.oldPrice.isNotBlank()
                val stripTop = if (wide) H * 0.82f else min(H * 0.745f, H - (if (hasOld) 404 else 330) * u)
                if (specs.isNotEmpty()) specStrip(c, W * 0.04f, stripTop, W * 0.92f, 118 * u, specs.take(5), u, t, 3, panel = 0xB3101318.toInt(), colour = Color.WHITE)
                val by = H - 150 * u
                if (x.showPrice && x.price.isNotBlank()) priceBlock(c, W * 0.05f, by - 8 * u, u, t, 4, Color.WHITE, Layout.Alignment.ALIGN_NORMAL)
                if (x.showButton) k.button(c, W * 0.95f - min(W * 0.42f, 420 * u), by, min(W * 0.42f, 420 * u), 96 * u, u, t, 5, accent, onAccent())
                footer(c, W, H, u, t, Color.WHITE)
            }
            "spec_bar" -> {
                val dark = isLight(c1) || d.scene in listOf("studio", "marble")
                val txt = if (dark) 0xFF111827.toInt() else Color.WHITE
                val mute = (txt and 0x00FFFFFF) or (if (dark) 0x99000000.toInt() else 0xCC000000.toInt())
                if (!dark) scrimTop(c, W, H * 0.36f, 0x8C000000.toInt())
                val left = if (wide) W * 0.62f else W * 0.06f; val width = if (wide) W * 0.35f else W * 0.88f
                var y = if (wide) H * 0.1f else H * 0.045f
                if (x.tag.isNotBlank()) { pill(c, x.tag, left, y, u, t, 0, if (dark) 0xFF111827.toInt() else Color.WHITE, if (dark) Color.WHITE else 0xFF111827.toInt()); y += 70 * u }
                if (x.brand.isNotBlank()) y = k.block(c, x.brand, left, y, width, 26 * u, medium, mute, 1, Layout.Alignment.ALIGN_NORMAL, t, 0, true, false, 0.16f) + 4 * u
                y = k.block(c, x.headline, left, y, width, (if (wide) 64 else 74) * u, Typeface.create("sans-serif-light", Typeface.NORMAL), txt, 2, Layout.Alignment.ALIGN_NORMAL, t, 1, false, false, 0f)
                y = k.block(c, x.description, left, y + 4 * u, width, 30 * u, k.typeface(false), mute, 2, Layout.Alignment.ALIGN_NORMAL, t, 2, false, false, 0f)
                // facts row: finance · price · mileage, each with a small label
                val facts = buildList {
                    if (x.finance.isNotBlank()) add("Finance" to x.finance)
                    if (x.showPrice && x.price.isNotBlank()) add("Price" to x.price)
                    specs.firstOrNull { it.startsWith("km|") }?.let { add("Mileage" to it.substringAfter('|')) }
                }
                val fy = if (wide) y + 30 * u else H * 0.665f
                if (facts.isNotEmpty()) factRow(c, left, fy, width, facts, txt, mute, u, t, 3)
                if (x.showButton) k.button(c, left, fy + 118 * u, min(width, 420 * u), 90 * u, u, t, 4, accent, onAccent())
                if (specs.isNotEmpty()) {
                    val sy = H - 150 * u
                    stroke.reset(); stroke.isAntiAlias = true; stroke.style = Paint.Style.STROKE; stroke.color = txt; stroke.alpha = 40; stroke.strokeWidth = 2 * u
                    c.drawLine(W * 0.04f, sy - 18 * u, W * 0.96f, sy - 18 * u, stroke)
                    specStrip(c, W * 0.04f, sy, W * 0.92f, 116 * u, specs.take(5), u, t, 5, panel = null, colour = txt)
                }
                if (x.details.isNotBlank()) small(c, x.details, W / 2, H - 22 * u, u, t, mute)
            }
            "dealer_sheet" -> {
                val sheet = isLight(c1)
                val txt = if (sheet) 0xFF111827.toInt() else Color.WHITE
                // title band: YEAR + MAKE (big) · model line
                fill.reset(); fill.isAntiAlias = true; fill.color = if (sheet) Color.WHITE else 0xFF0B0B0D.toInt(); fill.alpha = 235
                c.drawRect(0f, 0f, W, H * 0.16f, fill)
                fill.color = accent; c.drawRect(0f, H * 0.16f - 8 * u, W, H * 0.16f, fill)
                val titleW = if (x.brand.isNotBlank()) W * 0.66f else W * 0.9f
                var y = 22 * u
                y = k.block(c, x.headline, W * 0.05f, y, titleW, (if (wide) 70 else 82) * u, black, accent, 1, Layout.Alignment.ALIGN_NORMAL, t, 0, true, false, 0f)
                k.block(c, x.description, W * 0.05f, y, titleW, 30 * u, medium, txt, 1, Layout.Alignment.ALIGN_NORMAL, t, 1, true, false, 0.12f)
                if (x.brand.isNotBlank()) dealerBadge(c, W - 24 * u, 22 * u, min(W * 0.26f, 260 * u), H * 0.16f - 52 * u, u, t)
                // middle row: mileage roundel · price panel
                val rowTop = if (wide) H * 0.74f else H * 0.5f
                val km = specs.firstOrNull { it.startsWith("km|") }?.substringAfter('|')
                if (km != null) roundel(c, W * 0.17f, rowTop + 90 * u, 82 * u, km, u, t, 2)
                if (x.showPrice && x.price.isNotBlank()) pricePanel(c, if (km != null) W * 0.34f else W * 0.05f, rowTop + 14 * u, W * (if (km != null) 0.61f else 0.9f), 156 * u, u, t, 3)
                // features checklist + spec chips
                val listTop = rowTop + 200 * u
                if (!wide) {
                    val feats = (feats.ifEmpty { specs.map { it.substringAfter('|') } }).take(6)
                    panel(c, W * 0.05f, listTop, W * 0.9f, H - listTop - 150 * u, if (sheet) 0xFFF3F4F6.toInt() else 0xE61A1A1E.toInt(), u)
                    smallCaps(c, "Features & highlights", W * 0.09f, listTop + 44 * u, u, t, 4, accent)
                    checklist(c, feats, W * 0.09f, listTop + 70 * u, W * 0.82f, txt, u, t, 4, columns = 2)
                }
                if (x.showButton) k.button(c, W * 0.18f, H - 130 * u, W * 0.64f, 92 * u, u, t, 6, accent, onAccent())
                if (x.details.isNotBlank()) small(c, x.details, W / 2, H - 18 * u, u, t, txt)
            }
            "launch" -> {
                scrimTop(c, W, H * 0.42f, 0x99000000.toInt())
                val left = W * 0.06f; val width = if (wide) W * 0.4f else W * 0.88f
                var y = H * 0.04f
                if (x.tag.isNotBlank()) { pill(c, x.tag, left, y, u, t, 0, accent, onAccent()); y += 72 * u }
                y = k.block(c, x.headline, left, y, width, (if (wide) 66 else 78) * u, k.typeface(true), ink, 3, Layout.Alignment.ALIGN_NORMAL, t, 1, true, true, 0f)
                if (x.description.isNotBlank()) y = k.block(c, x.description, left, y + 4 * u, width, 32 * u, k.typeface(false), (ink and 0x00FFFFFF) or 0xD9000000.toInt(), 2, Layout.Alignment.ALIGN_NORMAL, t, 2, false, true, 0f)
                val pts = (listOfNotNull(x.finance.takeIf { it.isNotBlank() }) + feats).take(4)
                if (pts.isNotEmpty()) columnsOfPoints(c, pts, left, y + 18 * u, width, u, t, 3)
                val sy = H - (if (x.showPrice && x.oldPrice.isNotBlank()) 410 else if (x.showButton || x.showPrice) 340 else 170) * u
                if (specs.isNotEmpty()) iconRow(c, specs.take(if (wide) 4 else 6), W * 0.05f, sy, if (wide) W * 0.4f else W * 0.9f, u, t, 4)
                if (x.showPrice && x.price.isNotBlank()) priceBlock(c, W * 0.06f, H - 118 * u, u, t, 5, Color.WHITE, Layout.Alignment.ALIGN_NORMAL)
                if (x.showButton) k.button(c, W * 0.94f - min(W * 0.44f, 430 * u), H - 160 * u, min(W * 0.44f, 430 * u), 92 * u, u, t, 6, accent, onAccent())
                footer(c, W, H, u, t, 0xCCFFFFFF.toInt())
            }
            else -> {   // price_tag
                scrimTop(c, W, H * 0.3f, 0x80000000.toInt())
                var y = H * 0.04f
                if (x.tag.isNotBlank()) { pill(c, x.tag, W / 2, y, u, t, 0, Color.WHITE, 0xFF111827.toInt(), centred = true); y += 72 * u }
                y = k.block(c, x.headline, W * 0.06f, y, W * 0.88f, (if (wide) 90 else 108) * u, k.typeface(true), accent, 2, Layout.Alignment.ALIGN_CENTER, t, 1, true, true, 0f)
                k.block(c, x.description, W * 0.08f, y + 4 * u, W * 0.84f, 36 * u, k.typeface(false), ink, 2, Layout.Alignment.ALIGN_CENTER, t, 2, true, true, 0.04f)
                if (x.showPrice && x.price.isNotBlank()) hangTag(c, W * 0.3f, if (wide) H * 0.72f else H * 0.7f, min(W, H) * 0.25f, u, t)
                if (specs.isNotEmpty()) chipsRight(c, specs.take(3).map { it.substringAfter('|') }, W * 0.94f, if (wide) H * 0.66f else H * 0.665f, u, t, 4)
                if (x.showButton) k.button(c, W * 0.52f, H - 170 * u, W * 0.42f, 92 * u, u, t, 5, accent, onAccent())
                footer(c, W, H, u, t, ink)
            }
        }
    }

    private fun onAccent() = if (isLight(accent)) 0xFF111827.toInt() else Color.WHITE

    private fun scrimTop(c: Canvas, W: Float, h: Float, top: Int) { fill.reset(); fill.shader = LinearGradient(0f, 0f, 0f, h, top, 0x00000000, Shader.TileMode.CLAMP); c.drawRect(0f, 0f, W, h, fill); fill.shader = null }

    private fun pill(c: Canvas, text: String, x: Float, y: Float, u: Float, t: Float, k0: Int, bg: Int, fg: Int, centred: Boolean = false) {
        val e = k.intro(t, k0); if (e <= 0f) return
        tp.reset(); tp.isAntiAlias = true; tp.typeface = black; tp.textSize = 26 * u; tp.letterSpacing = 0.14f
        val s = text.uppercase(); val pw = tp.measureText(s) + 40 * u; val ph = 54 * u; val left = if (centred) x - pw / 2 else x
        c.save(); c.translate(0f, -(1 - e) * 24 * u)
        fill.reset(); fill.isAntiAlias = true; fill.color = bg; fill.alpha = (255 * e).toInt(); r.set(left, y, left + pw, y + ph); c.drawRoundRect(r, 8 * u, 8 * u, fill)
        tp.color = fg; tp.alpha = (255 * e).toInt(); c.drawText(s, left + 20 * u, y + ph / 2 - (tp.descent() + tp.ascent()) / 2, tp); c.restore()
    }

    private fun priceBlock(c: Canvas, x: Float, baseline: Float, u: Float, t: Float, k0: Int, colour: Int, align: Layout.Alignment) {
        val e = k.intro(t, k0); if (e <= 0f) return
        tp.reset(); tp.isAntiAlias = true; tp.typeface = black; tp.textSize = 76 * u; tp.color = colour; tp.alpha = (255 * e).toInt()
        tp.setShadowLayer(10 * u, 0f, 3 * u, 0x99000000.toInt())
        val p = d.text.price; val pw = tp.measureText(p); val px = if (align == Layout.Alignment.ALIGN_CENTER) x - pw / 2 else x
        c.drawText(p, px, baseline + (1 - e) * 24 * u, tp)
        if (d.text.oldPrice.isNotBlank()) { tp.textSize = 32 * u; tp.typeface = medium; tp.isStrikeThruText = true; tp.alpha = (190 * e).toInt(); c.drawText(d.text.oldPrice, px, baseline - 80 * u, tp); tp.isStrikeThruText = false }
        tp.clearShadowLayer()
    }

    /** "Finance R…/m | Price … | Mileage …" with labels above, like a dealer's online stock page. */
    private fun factRow(c: Canvas, left: Float, top: Float, width: Float, facts: List<Pair<String, String>>, txt: Int, mute: Int, u: Float, t: Float, k0: Int) {
        val e = k.intro(t, k0); if (e <= 0f) return
        val col = width / facts.size
        facts.forEachIndexed { i, (label, value) ->
            val x0 = left + col * i
            if (i > 0) { stroke.reset(); stroke.isAntiAlias = true; stroke.style = Paint.Style.STROKE; stroke.color = txt; stroke.alpha = (60 * e).toInt(); stroke.strokeWidth = 2 * u; c.drawLine(x0 - 10 * u, top, x0 - 10 * u, top + 86 * u, stroke) }
            tp.reset(); tp.isAntiAlias = true; tp.typeface = medium; tp.textSize = 22 * u; tp.color = mute; tp.alpha = (Color.alpha(mute) * e).toInt()
            c.drawText(label, x0, top + 24 * u + (1 - e) * 20 * u, tp)
            tp.typeface = if (i == 0) black else Typeface.create("sans-serif", Typeface.NORMAL); tp.color = txt; tp.alpha = (255 * e).toInt(); tp.textSize = (if (i == 0) 40 else 36) * u
            while (tp.measureText(value) > col - 18 * u && tp.textSize > 16 * u) tp.textSize *= 0.92f
            c.drawText(value, x0, top + 72 * u + (1 - e) * 20 * u, tp)
        }
    }

    /** Icons with a label under each, evenly spaced. */
    private fun specStrip(c: Canvas, left: Float, top: Float, width: Float, height: Float, items: List<String>, u: Float, t: Float, k0: Int, panel: Int?, colour: Int) {
        val e = k.intro(t, k0); if (e <= 0f || items.isEmpty()) return
        c.save(); c.translate(0f, (1 - e) * 30 * u)
        if (panel != null) { fill.reset(); fill.isAntiAlias = true; fill.color = panel; fill.alpha = (Color.alpha(panel) * e).toInt(); r.set(left, top, left + width, top + height); c.drawRoundRect(r, 18 * u, 18 * u, fill) }
        val col = width / items.size
        items.forEachIndexed { i, s ->
            val icon = s.substringBefore('|', "check"); val label = s.substringAfter('|')
            val cx = left + col * (i + 0.5f)
            specIcon(c, icon, cx, top + height * 0.34f, height * 0.36f, colour, u, e)
            tp.reset(); tp.isAntiAlias = true; tp.typeface = medium; tp.color = colour; tp.alpha = (235 * e).toInt(); tp.textSize = 23 * u
            while (tp.measureText(label) > col - 10 * u && tp.textSize > 13 * u) tp.textSize *= 0.92f
            c.drawText(label, cx - tp.measureText(label) / 2, top + height * 0.86f, tp)
        }
        c.restore()
    }

    /** Round icon badges in a row (dark launch boards). */
    private fun iconRow(c: Canvas, items: List<String>, left: Float, top: Float, width: Float, u: Float, t: Float, k0: Int) {
        val n = items.size; val col = width / n; val rad = min(col * 0.32f, 40 * u)
        items.forEachIndexed { i, s ->
            val e = k.intro(t, k0 + i / 3); if (e <= 0f) return@forEachIndexed
            val cx = left + col * (i + 0.5f); val cy = top + rad
            stroke.reset(); stroke.isAntiAlias = true; stroke.style = Paint.Style.STROKE; stroke.color = Color.WHITE; stroke.alpha = (170 * e).toInt(); stroke.strokeWidth = 2.5f * u
            c.drawCircle(cx, cy, rad, stroke)
            specIcon(c, s.substringBefore('|', "check"), cx, cy, rad * 1.05f, Color.WHITE, u, e)
            tp.reset(); tp.isAntiAlias = true; tp.typeface = medium; tp.color = Color.WHITE; tp.alpha = (220 * e).toInt(); tp.textSize = 20 * u
            val label = s.substringAfter('|'); while (tp.measureText(label) > col - 6 * u && tp.textSize > 12 * u) tp.textSize *= 0.92f
            c.drawText(label, cx - tp.measureText(label) / 2, cy + rad + 30 * u, tp)
        }
    }

    /** Short bullet points in two columns (finance terms, highlights). */
    private fun columnsOfPoints(c: Canvas, pts: List<String>, left: Float, top: Float, width: Float, u: Float, t: Float, k0: Int) {
        val col = width / 2
        pts.forEachIndexed { i, p ->
            val e = k.intro(t, k0 + i / 2); if (e <= 0f) return@forEachIndexed
            val x0 = left + col * (i % 2); val y0 = top + (i / 2) * 92 * u
            fill.reset(); fill.isAntiAlias = true; fill.color = accent; fill.alpha = (255 * e).toInt(); c.drawRect(x0, y0 + 6 * u, x0 + 6 * u, y0 + 66 * u, fill)
            k.block(c, p, x0 + 18 * u, y0, col - 30 * u, 28 * u, k.typeface(true), Color.WHITE, 2, Layout.Alignment.ALIGN_NORMAL, t, k0 + i / 2, true, true, 0.02f)
        }
    }

    private fun checklist(c: Canvas, items: List<String>, left: Float, top: Float, width: Float, colour: Int, u: Float, t: Float, k0: Int, columns: Int) {
        val col = width / columns
        items.forEachIndexed { i, s ->
            val e = k.intro(t, k0 + i / columns); if (e <= 0f) return@forEachIndexed
            val x0 = left + col * (i % columns); val y0 = top + (i / columns) * 62 * u
            fill.reset(); fill.isAntiAlias = true; fill.color = accent; fill.alpha = (255 * e).toInt(); c.drawCircle(x0 + 16 * u, y0 + 22 * u, 16 * u, fill)
            stroke.reset(); stroke.isAntiAlias = true; stroke.style = Paint.Style.STROKE; stroke.strokeCap = Paint.Cap.ROUND; stroke.color = onAccent(); stroke.strokeWidth = 4 * u; stroke.alpha = (255 * e).toInt()
            path.reset(); path.moveTo(x0 + 8 * u, y0 + 22 * u); path.lineTo(x0 + 14 * u, y0 + 29 * u); path.lineTo(x0 + 25 * u, y0 + 15 * u); c.drawPath(path, stroke)
            tp.reset(); tp.isAntiAlias = true; tp.typeface = medium; tp.color = colour; tp.alpha = (240 * e).toInt(); tp.textSize = 25 * u
            var label = s; while (tp.measureText(label) > col - 50 * u && label.length > 4) label = label.dropLast(2) + "…"
            c.drawText(label, x0 + 42 * u, y0 + 31 * u, tp)
        }
    }

    private fun panel(c: Canvas, left: Float, top: Float, width: Float, height: Float, colour: Int, u: Float) {
        if (height < 60 * u) return
        fill.reset(); fill.isAntiAlias = true; fill.color = colour; r.set(left, top, left + width, top + height); c.drawRoundRect(r, 20 * u, 20 * u, fill)
    }

    private fun smallCaps(c: Canvas, text: String, x: Float, y: Float, u: Float, t: Float, k0: Int, colour: Int) {
        val e = k.intro(t, k0); tp.reset(); tp.isAntiAlias = true; tp.typeface = black; tp.textSize = 24 * u; tp.letterSpacing = 0.14f; tp.color = colour; tp.alpha = (255 * e).toInt()
        c.drawText(text.uppercase(), x, y, tp)
    }

    private fun small(c: Canvas, text: String, cx: Float, y: Float, u: Float, t: Float, colour: Int) {
        val e = k.intro(t, 7); tp.reset(); tp.isAntiAlias = true; tp.typeface = medium; tp.color = colour; tp.alpha = (Color.alpha(colour) * e).toInt(); tp.letterSpacing = 0.06f
        val s = text.uppercase(); tp.textSize = 22 * u; while (tp.measureText(s) > cx * 1.85f && tp.textSize > 12 * u) tp.textSize *= 0.92f
        c.drawText(s, cx - tp.measureText(s) / 2, y, tp)
    }

    private fun footer(c: Canvas, W: Float, H: Float, u: Float, t: Float, colour: Int) {
        val parts = listOf(d.text.brand, d.text.details).filter { it.isNotBlank() }
        if (parts.isNotEmpty()) small(c, parts.joinToString(" · "), W / 2, H - 24 * u, u, t, colour)
    }

    /** Dealer name in a shield badge (top right of a dealer sheet). */
    private fun dealerBadge(c: Canvas, right: Float, top: Float, width: Float, height: Float, u: Float, t: Float) {
        val e = k.intro(t, 0); if (e <= 0f) return
        val left = right - width
        fill.reset(); fill.isAntiAlias = true; fill.color = 0xFF111111.toInt(); fill.alpha = (255 * e).toInt(); r.set(left, top, right, top + height); c.drawRoundRect(r, 14 * u, 14 * u, fill)
        stroke.reset(); stroke.isAntiAlias = true; stroke.style = Paint.Style.STROKE; stroke.color = accent; stroke.strokeWidth = 3 * u; stroke.alpha = (255 * e).toInt(); c.drawRoundRect(r, 14 * u, 14 * u, stroke)
        val sh = height * 0.62f; val sx = left + 16 * u; val sy = top + (height - sh) / 2
        path.reset(); path.moveTo(sx, sy); path.lineTo(sx + sh * 0.8f, sy); path.lineTo(sx + sh * 0.8f, sy + sh * 0.55f); path.quadTo(sx + sh * 0.8f, sy + sh * 0.9f, sx + sh * 0.4f, sy + sh)
        path.quadTo(sx, sy + sh * 0.9f, sx, sy + sh * 0.55f); path.close(); fill.color = accent; c.drawPath(path, fill)
        specIcon(c, "body", sx + sh * 0.4f, sy + sh * 0.45f, sh * 0.5f, onAccent(), u, e)
        tp.reset(); tp.isAntiAlias = true; tp.typeface = black; tp.color = Color.WHITE; tp.alpha = (255 * e).toInt()
        val name = d.text.brand.uppercase(); val avail = width - sh * 0.8f - 40 * u; tp.textSize = 28 * u
        while (tp.measureText(name) > avail && tp.textSize > 12 * u) tp.textSize *= 0.92f
        c.drawText(name, sx + sh * 0.8f + 14 * u, top + height / 2 - (tp.descent() + tp.ascent()) / 2, tp)
    }

    /** Big circle with the mileage, like the odometer roundel on a dealer sheet. */
    private fun roundel(c: Canvas, cx: Float, cy: Float, rad: Float, km: String, u: Float, t: Float, k0: Int) {
        val e = k.intro(t, k0); if (e <= 0f) return
        c.save(); c.translate(cx, cy); val s = 0.6f + 0.4f * e; c.scale(s, s)
        fill.reset(); fill.isAntiAlias = true; fill.color = 0xFF111111.toInt(); fill.alpha = (235 * e).toInt(); c.drawCircle(0f, 0f, rad, fill)
        stroke.reset(); stroke.isAntiAlias = true; stroke.style = Paint.Style.STROKE; stroke.color = accent; stroke.strokeWidth = 6 * u; stroke.alpha = (255 * e).toInt()
        c.drawArc(RectF(-rad + 8 * u, -rad + 8 * u, rad - 8 * u, rad - 8 * u), 135f, 270f * e, false, stroke)
        val num = km.replace(" km", "").replace("km", "").trim()
        tp.reset(); tp.isAntiAlias = true; tp.typeface = black; tp.color = Color.WHITE; tp.alpha = (255 * e).toInt(); tp.textSize = rad * 0.46f
        while (tp.measureText(num) > rad * 1.5f && tp.textSize > 10 * u) tp.textSize *= 0.92f
        c.drawText(num, -tp.measureText(num) / 2, rad * 0.1f, tp)
        tp.typeface = medium; tp.textSize = rad * 0.24f; tp.letterSpacing = 0.12f; c.drawText("KM", -tp.measureText("KM") / 2, rad * 0.5f, tp)
        c.restore()
    }

    /** Price in a bold panel with the "was" price above it. */
    private fun pricePanel(c: Canvas, left: Float, top: Float, width: Float, height: Float, u: Float, t: Float, k0: Int) {
        val e = k.intro(t, k0); if (e <= 0f) return
        c.save(); c.translate((1 - e) * width * 0.3f, 0f)
        fill.reset(); fill.isAntiAlias = true; fill.color = accent; fill.alpha = (255 * e).toInt(); r.set(left, top, left + width, top + height); c.drawRoundRect(r, 18 * u, 18 * u, fill)
        tp.reset(); tp.isAntiAlias = true; tp.typeface = black; tp.color = onAccent(); tp.alpha = (255 * e).toInt()
        val p = d.text.price; tp.textSize = height * 0.5f; while (tp.measureText(p) > width - 40 * u && tp.textSize > 14 * u) tp.textSize *= 0.92f
        val hasSub = d.text.oldPrice.isNotBlank() || d.text.finance.isNotBlank()
        c.drawText(p, left + 24 * u, top + (if (hasSub) height * 0.62f else height * 0.5f - (tp.descent() + tp.ascent()) / 2), tp)
        if (hasSub) { tp.typeface = medium; tp.textSize = height * 0.17f
            val sub = d.text.finance.ifBlank { d.text.oldPrice }; tp.isStrikeThruText = d.text.finance.isBlank()
            while (tp.measureText(sub) > width - 40 * u && tp.textSize > 10 * u) tp.textSize *= 0.92f
            c.drawText(sub, left + 24 * u, top + height * 0.86f, tp); tp.isStrikeThruText = false }
        c.restore()
    }

    /** Swinging hang tag with the price (price-tag layout). */
    private fun hangTag(c: Canvas, cx: Float, cy: Float, size: Float, u: Float, t: Float) {
        val e = k.intro(t, 3); if (e <= 0f) return
        c.save(); c.translate(cx, cy); c.rotate(-10f + 4f * sin(t * 1.8f)); val s = 0.5f + 0.5f * e; c.scale(s, s)
        val w = size * 1.5f; val h = size * 0.82f
        k.sprite(c, 0f, h * 0.2f, w * 0.7f, Color.BLACK, 0.35f)
        path.reset(); path.moveTo(-w / 2 + h * 0.3f, -h / 2); path.lineTo(w / 2, -h / 2); path.lineTo(w / 2, h / 2); path.lineTo(-w / 2 + h * 0.3f, h / 2); path.lineTo(-w / 2, 0f); path.close()
        fill.reset(); fill.isAntiAlias = true; fill.color = accent; c.drawPath(path, fill)
        fill.color = darken(accent, 0.35f); c.drawCircle(-w / 2 + h * 0.3f, 0f, h * 0.08f, fill)
        tp.reset(); tp.isAntiAlias = true; tp.typeface = black; tp.color = onAccent()
        val p = d.text.price; tp.textSize = h * 0.42f; while (tp.measureText(p) > w * 0.7f && tp.textSize > 10 * u) tp.textSize *= 0.92f
        val hasOld = d.text.oldPrice.isNotBlank()
        c.drawText(p, -w / 2 + h * 0.48f, if (hasOld) h * 0.28f else -(tp.descent() + tp.ascent()) / 2, tp)
        if (hasOld) { tp.typeface = medium; tp.textSize = h * 0.18f; tp.isStrikeThruText = true; c.drawText(d.text.oldPrice, -w / 2 + h * 0.48f, -h * 0.16f, tp); tp.isStrikeThruText = false }
        c.restore()
    }

    private fun chipsRight(c: Canvas, items: List<String>, right: Float, top: Float, u: Float, t: Float, k0: Int) {
        var y = top
        items.forEachIndexed { i, s ->
            val e = k.intro(t, k0 + i); if (e <= 0f) return@forEachIndexed
            tp.reset(); tp.isAntiAlias = true; tp.typeface = medium; tp.textSize = 26 * u; val tw = tp.measureText(s)
            r.set(right - tw - 36 * u + (1 - e) * 80 * u, y, right + (1 - e) * 80 * u, y + 54 * u)
            fill.reset(); fill.isAntiAlias = true; fill.color = 0xE6FFFFFF.toInt(); fill.alpha = (230 * e).toInt(); c.drawRoundRect(r, 27 * u, 27 * u, fill)
            tp.color = 0xFF111827.toInt(); tp.alpha = (255 * e).toInt(); c.drawText(s, r.left + 18 * u, r.centerY() - (tp.descent() + tp.ascent()) / 2, tp)
            y += 64 * u
        }
    }

    /* ================================================================== spec icons (line drawings) */

    fun specIcon(c: Canvas, id: String, cx: Float, cy: Float, size: Float, colour: Int, u: Float, a: Float) {
        val s = size / 2
        stroke.reset(); stroke.isAntiAlias = true; stroke.style = Paint.Style.STROKE; stroke.strokeCap = Paint.Cap.ROUND; stroke.strokeJoin = Paint.Join.ROUND
        stroke.color = colour; stroke.alpha = (255 * a).toInt(); stroke.strokeWidth = max(2f, size * 0.075f)
        fill.reset(); fill.isAntiAlias = true; fill.color = colour; fill.alpha = (255 * a).toInt()
        when (id) {
            "year" -> { r.set(cx - s * 0.8f, cy - s * 0.6f, cx + s * 0.8f, cy + s * 0.8f); c.drawRoundRect(r, s * 0.15f, s * 0.15f, stroke)
                c.drawLine(cx - s * 0.8f, cy - s * 0.2f, cx + s * 0.8f, cy - s * 0.2f, stroke)
                c.drawLine(cx - s * 0.4f, cy - s * 0.85f, cx - s * 0.4f, cy - s * 0.45f, stroke); c.drawLine(cx + s * 0.4f, cy - s * 0.85f, cx + s * 0.4f, cy - s * 0.45f, stroke)
                c.drawCircle(cx - s * 0.35f, cy + s * 0.3f, s * 0.08f, fill); c.drawCircle(cx + s * 0.05f, cy + s * 0.3f, s * 0.08f, fill) }
            "km" -> { r.set(cx - s * 0.85f, cy - s * 0.75f, cx + s * 0.85f, cy + s * 0.95f); c.drawArc(r, 150f, 240f, false, stroke)
                c.drawLine(cx, cy + s * 0.1f, cx + s * 0.45f, cy - s * 0.35f, stroke); c.drawCircle(cx, cy + s * 0.1f, s * 0.12f, fill) }
            "gear" -> { for (x in listOf(-0.55f, 0f, 0.55f)) c.drawLine(cx + s * x, cy - s * 0.75f, cx + s * x, cy + s * 0.75f, stroke)
                c.drawLine(cx - s * 0.55f, cy, cx + s * 0.55f, cy, stroke); for (x in listOf(-0.55f, 0f, 0.55f)) { c.drawCircle(cx + s * x, cy - s * 0.75f, s * 0.12f, fill); c.drawCircle(cx + s * x, cy + s * 0.75f, s * 0.12f, fill) } }
            "fuel" -> { r.set(cx - s * 0.7f, cy - s * 0.8f, cx + s * 0.25f, cy + s * 0.85f); c.drawRoundRect(r, s * 0.1f, s * 0.1f, stroke)
                c.drawLine(cx - s * 0.55f, cy - s * 0.35f, cx + s * 0.1f, cy - s * 0.35f, stroke)
                path.reset(); path.moveTo(cx + s * 0.25f, cy - s * 0.2f); path.lineTo(cx + s * 0.6f, cy - s * 0.2f); path.lineTo(cx + s * 0.6f, cy + s * 0.45f)
                path.quadTo(cx + s * 0.6f, cy + s * 0.65f, cx + s * 0.78f, cy + s * 0.55f); path.lineTo(cx + s * 0.78f, cy - s * 0.4f); path.lineTo(cx + s * 0.55f, cy - s * 0.7f); c.drawPath(path, stroke) }
            "engine" -> { r.set(cx - s * 0.65f, cy - s * 0.4f, cx + s * 0.55f, cy + s * 0.6f); c.drawRoundRect(r, s * 0.08f, s * 0.08f, stroke)
                c.drawLine(cx - s * 0.3f, cy - s * 0.4f, cx - s * 0.3f, cy - s * 0.7f, stroke); c.drawLine(cx - s * 0.55f, cy - s * 0.7f, cx - s * 0.05f, cy - s * 0.7f, stroke)
                c.drawLine(cx + s * 0.55f, cy - s * 0.05f, cx + s * 0.85f, cy - s * 0.05f, stroke); c.drawLine(cx + s * 0.85f, cy - s * 0.3f, cx + s * 0.85f, cy + s * 0.25f, stroke)
                c.drawLine(cx - s * 0.65f, cy + s * 0.1f, cx - s * 0.9f, cy + s * 0.1f, stroke) }
            "drive" -> { c.drawCircle(cx - s * 0.55f, cy - s * 0.45f, s * 0.22f, stroke); c.drawCircle(cx + s * 0.55f, cy - s * 0.45f, s * 0.22f, stroke)
                c.drawCircle(cx - s * 0.55f, cy + s * 0.45f, s * 0.22f, stroke); c.drawCircle(cx + s * 0.55f, cy + s * 0.45f, s * 0.22f, stroke)
                c.drawLine(cx - s * 0.33f, cy - s * 0.45f, cx + s * 0.33f, cy - s * 0.45f, stroke); c.drawLine(cx - s * 0.33f, cy + s * 0.45f, cx + s * 0.33f, cy + s * 0.45f, stroke)
                c.drawLine(cx, cy - s * 0.45f, cx, cy + s * 0.45f, stroke) }
            "seat" -> { path.reset(); path.moveTo(cx - s * 0.35f, cy - s * 0.85f); path.lineTo(cx - s * 0.5f, cy + s * 0.2f); path.lineTo(cx + s * 0.55f, cy + s * 0.2f)
                path.lineTo(cx + s * 0.5f, cy + s * 0.75f); c.drawPath(path, stroke); c.drawLine(cx - s * 0.5f, cy + s * 0.2f, cx - s * 0.5f, cy + s * 0.75f, stroke) }
            "body" -> { path.reset(); path.moveTo(cx - s * 0.95f, cy + s * 0.3f); path.lineTo(cx - s * 0.95f, cy - s * 0.05f); path.lineTo(cx - s * 0.55f, cy - s * 0.15f)
                path.lineTo(cx - s * 0.3f, cy - s * 0.55f); path.lineTo(cx + s * 0.4f, cy - s * 0.55f); path.lineTo(cx + s * 0.7f, cy - s * 0.15f); path.lineTo(cx + s * 0.95f, cy - s * 0.05f)
                path.lineTo(cx + s * 0.95f, cy + s * 0.3f); path.close(); c.drawPath(path, stroke)
                c.drawCircle(cx - s * 0.5f, cy + s * 0.35f, s * 0.2f, fill); c.drawCircle(cx + s * 0.5f, cy + s * 0.35f, s * 0.2f, fill) }
            "colour" -> { path.reset(); path.moveTo(cx, cy - s * 0.85f); path.cubicTo(cx + s * 0.9f, cy + s * 0.1f, cx + s * 0.6f, cy + s * 0.85f, cx, cy + s * 0.85f)
                path.cubicTo(cx - s * 0.6f, cy + s * 0.85f, cx - s * 0.9f, cy + s * 0.1f, cx, cy - s * 0.85f); c.drawPath(path, stroke) }
            else -> { c.drawCircle(cx, cy, s * 0.8f, stroke); path.reset(); path.moveTo(cx - s * 0.38f, cy); path.lineTo(cx - s * 0.08f, cy + s * 0.3f); path.lineTo(cx + s * 0.42f, cy - s * 0.3f); c.drawPath(path, stroke) }
        }
    }

    @Suppress("unused") private fun mix(a: Int, b: Int, k0: Float) = blend(a, b, k0)
}
