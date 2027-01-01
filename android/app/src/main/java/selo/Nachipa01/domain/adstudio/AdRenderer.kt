package selo.Nachipa01.domain.adstudio

import android.graphics.*
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import android.text.TextUtils
import kotlin.math.*

/**
 * Selo AI Ad Studio renderer: draws one frame of an ad at time t, entirely on the phone with android.graphics.
 * Deterministic (every particle position comes from t), so the live preview, scrubbing and the exported video match
 * exactly. Used by the preview (Compose canvas, small size, real time) and the exporter (MediaCodec surface, full size).
 */
class AdAssets(val sources: List<Source>) {
    constructor(photos: List<Bitmap>, cutouts: List<Bitmap?>) : this(photos.mapIndexed { i, p -> source(p, cutouts.getOrNull(i)) })
    /** Per source: the photo, the product cut-out trimmed to its bounds (null = no cut-out), and a tiny copy for blur. */
    class Source(val photo: Bitmap, val subject: Bitmap?, val tiny: Bitmap)
    val hasCutout get() = sources.any { it.subject != null }

    companion object {
        /** Prepares one photo (off the main thread), so photos can be added to the ad one at a time. */
        fun source(photo: Bitmap, cutout: Bitmap?) =
            Source(photo, cutout?.let { trim(it) }, Bitmap.createScaledBitmap(photo, max(1, photo.width / 24), max(1, photo.height / 24), true))
        /** Crops a cut-out to the visible product (alpha > 16). */
        fun trim(b: Bitmap): Bitmap? {
            val w = b.width; val h = b.height; val px = IntArray(w * h); b.getPixels(px, 0, w, 0, 0, w, h)
            var l = w; var t = h; var r = -1; var bo = -1
            for (y in 0 until h step 2) for (x in 0 until w step 2) if ((px[y * w + x] ushr 24) > 16) { if (x < l) l = x; if (x > r) r = x; if (y < t) t = y; if (y > bo) bo = y }
            if (r <= l || bo <= t) return null
            val cover = ((r - l) * (bo - t)).toFloat() / (w * h)
            if (cover < 0.02f) return null
            return Bitmap.createBitmap(b, l, t, min(w - l, r - l + 2), min(h - t, bo - t + 2))
        }
    }
}

class AdRenderer(private val d: AdDesign, private val a: AdAssets) {
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    private val stroke = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
    private val bmp = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    private val tp = TextPaint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG)
    private val path = Path()
    private val m = Matrix()
    private val r = RectF()
    private val cam = Camera()
    private val sprite: Bitmap = softSprite()
    private val lookFilter: ColorFilter? = look(d.look)
    private val c1 = col(d.sceneColour); private val c2 = col(d.sceneColour2)
    private val brand = col(d.text.brandColour); private val ink = col(d.text.textColour)
    private var shaderKey = ""; private var vignette: Shader? = null
    private val kit = object : CarAdLayer.Kit {
        override fun block(c: Canvas, text: String, left: Float, top: Float, width: Float, size: Float, face: Typeface, colour: Int, maxLines: Int, align: Layout.Alignment,
                           t: Float, k: Int, upper: Boolean, shadow: Boolean, spacing: Float) = this@AdRenderer.block(c, text, left, top, width, size, face, colour, maxLines, align, t, k, upper, shadow, spacing)
        override fun button(c: Canvas, left: Float, top: Float, width: Float, height: Float, u: Float, t: Float, k: Int, fill: Int, text: Int) =
            this@AdRenderer.button(c, left, top, width, height, u, t, k, fillColour = fill, textColour = text)
        override fun typeface(bold: Boolean) = this@AdRenderer.typeface(bold)
        override fun intro(t: Float, k: Int) = this@AdRenderer.intro(t, k)
        override fun sprite(c: Canvas, x: Float, y: Float, radius: Float, colour: Int, a: Float) = drawSprite(c, x, y, radius, colour, a)
    }
    private val car = CarAdLayer(d, kit)
    private val prop = PropertyAdLayer(d, a, kit, car)

    fun draw(c: Canvas, w: Int, h: Int, t: Float) {
        if (shaderKey != "$w×$h") { shaderKey = "$w×$h"; vignette = RadialGradient(w / 2f, h / 2f, hypot(w / 2f, h / 2f), intArrayOf(0, 0, 0x8C000000.toInt()), floatArrayOf(0f, 0.62f, 1f), Shader.TileMode.CLAMP) }
        val tl = d.at(t)
        val u = min(w, h) / 1080f
        // imagery (graded) — current shot, plus the next one during a transition
        if (tl.shot >= 0 && d.text.isProperty) prop.backdrop(c, w, h)   // panels stay true white/brand colour; only the photos are graded
        val lookPaint = lookFilter?.let { Paint().apply { colorFilter = it } }
        val layer = if (lookPaint != null) c.saveLayer(0f, 0f, w.toFloat(), h.toFloat(), lookPaint) else c.save()
        if (tl.shot < 0) endCard(c, w, h, tl.local, u)
        else if (d.text.isProperty) {   // property photos: whole and full-bleed inside the layout's photo frame
            val pr = prop.photoRect(w, h); val s = c.save()
            path.reset(); path.addRoundRect(pr, prop.radius(u), prop.radius(u), Path.Direction.CW); c.clipPath(path); c.translate(pr.left, pr.top)
            transition(c, max(2, pr.width().toInt()), max(2, pr.height().toInt()), t, tl, u)
            c.restoreToCount(s)
        }
        else transition(c, w, h, t, tl, u)
        c.restoreToCount(layer)
        if (!(d.text.isProperty && prop.panelled && tl.shot >= 0)) { fill.reset(); fill.shader = vignette; c.drawRect(0f, 0f, w.toFloat(), h.toFloat(), fill); fill.shader = null }
        if (tl.shot >= 0) { val out = if (tl.next == -1) 1f - tl.transition else 1f; if (out > 0.02f) texts(c, w, h, t, u, out) }
    }

    /* ------------------------------------------------------------------ transitions */

    private fun transition(c: Canvas, w: Int, h: Int, t: Float, tl: Timeline, u: Float) {
        val q = tl.transition
        val drawA = { shot(c, w, h, tl.shot, tl.local, tl.length, u, t) }
        val drawB = { if (tl.next < 0) endCard(c, w, h, 0f, u) else shot(c, w, h, tl.next, q * AdDesign.TRANSITION_SEC, d.shots[tl.next].seconds, u, t) }
        if (q <= 0f) { drawA(); return }
        val e = ease(q)
        when (d.transition) {
            "cut" -> if (q < 0.5f) drawA() else drawB()
            "fade" -> { drawA(); alpha(c, w, h, e) { drawB() } }
            "dip" -> { if (q < 0.5f) drawA() else drawB(); overlay(c, w, h, Color.BLACK, 1f - abs(q * 2 - 1)) }
            "flash" -> { if (q < 0.5f) drawA() else drawB(); overlay(c, w, h, Color.WHITE, (1f - abs(q * 2 - 1)).pow(0.6f)) }
            "whip" -> {
                val off = e * w
                for (k in 0..3) alpha(c, w, h, if (k == 0) 1f else 0.25f) { c.save(); c.translate(-off - k * 0.06f * w * sin(q * PI.toFloat()), 0f); drawA(); c.restore() }
                c.save(); c.translate(w - off, 0f); drawB(); c.restore()
            }
            "slide_left" -> { c.save(); c.translate(-e * w, 0f); drawA(); c.restore(); c.save(); c.translate((1 - e) * w, 0f); drawB(); c.restore() }
            "slide_up" -> { c.save(); c.translate(0f, -e * h); drawA(); c.restore(); c.save(); c.translate(0f, (1 - e) * h); drawB(); c.restore() }
            "wipe" -> { drawA(); c.save(); c.clipRect(0f, 0f, e * w, h.toFloat()); drawB(); c.restore(); fill.reset(); fill.color = Color.WHITE; c.drawRect(e * w - 4 * u, 0f, e * w + 4 * u, h.toFloat(), fill) }
            "zoom" -> {
                alpha(c, w, h, 1 - e) { c.save(); val s = 1 + e * 0.12f; c.scale(s, s, w / 2f, h / 2f); drawA(); c.restore() }   // a soft zoom, never a crop
                alpha(c, w, h, e) { c.save(); val s = 1.12f - 0.12f * e; c.scale(s, s, w / 2f, h / 2f); drawB(); c.restore() }
            }
            "circle" -> { drawA(); c.save(); path.reset(); path.addCircle(w / 2f, h / 2f, e * hypot(w.toFloat(), h.toFloat()) / 2, Path.Direction.CW); c.clipPath(path); drawB(); c.restore() }
            "glitch" -> {
                val bands = 14; val bh = h / bands.toFloat()
                for (b in 0 until bands) {
                    val useB = rnd(b, (q * 9).toInt()) < q
                    c.save(); c.clipRect(0f, b * bh, w.toFloat(), (b + 1) * bh); c.translate((rnd(b, (t * 30).toInt()) - 0.5f) * 0.12f * w * sin(q * PI.toFloat()), 0f)
                    if (useB) drawB() else drawA(); c.restore()
                }
            }
            else -> { drawA(); alpha(c, w, h, e) { drawB() } }
        }
    }

    private inline fun alpha(c: Canvas, w: Int, h: Int, a: Float, block: () -> Unit) {
        if (a <= 0.01f) return
        if (a >= 0.99f) { block(); return }
        val s = c.saveLayerAlpha(0f, 0f, w.toFloat(), h.toFloat(), (a * 255).toInt()); block(); c.restoreToCount(s)
    }
    private fun overlay(c: Canvas, w: Int, h: Int, colour: Int, a: Float) { fill.reset(); fill.color = colour; fill.alpha = (a.coerceIn(0f, 1f) * 255).toInt(); c.drawRect(0f, 0f, w.toFloat(), h.toFloat(), fill) }

    /* ------------------------------------------------------------------ one shot */

    private class Cam(val s: Float, val dx: Float, val dy: Float, val rotY: Float, val rot: Float, val bgDx: Float, val bgS: Float)

    private fun camera(move: String, p: Float, t: Float, w: Int): Cam {
        val e = ease(p); val sw = w.toFloat()
        return when (move) {
            "dolly_in" -> Cam(1f + 0.22f * e, 0f, 0f, 0f, 0f, 0f, 1.05f + 0.06f * e)
            "dolly_out" -> Cam(1.25f - 0.25f * e, 0f, 0f, 0f, 0f, 0f, 1.12f - 0.08f * e)
            "push_in" -> { val k = 1 - (1 - min(1f, p * 1.6f)).pow(3); Cam(0.85f + 0.4f * k, 0f, -0.02f * sw * k, 0f, 0f, 0f, 1.04f + 0.1f * k) }
            "arc_left" -> Cam(1.04f, (0.1f - 0.2f * e) * sw, 0f, -22f + 44f * e, 0f, (-0.06f + 0.12f * e) * sw, 1.12f)
            "arc_right" -> Cam(1.04f, (-0.1f + 0.2f * e) * sw, 0f, 22f - 44f * e, 0f, (0.06f - 0.12f * e) * sw, 1.12f)
            "orbit" -> Cam(1.05f, sin(p * PI.toFloat()) * 0.04f * sw, 0f, -35f + 70f * e, 0f, (0.08f - 0.16f * e) * sw, 1.15f)
            "crane_up" -> Cam(1.08f - 0.06f * e, 0f, (0.08f - 0.12f * e) * sw, 0f, 0f, 0f, 1.1f)
            "crane_down" -> Cam(1f + 0.1f * e, 0f, (-0.08f + 0.1f * e) * sw, 0f, 0f, 0f, 1.1f)
            "pan_left" -> Cam(1.05f, (0.08f - 0.16f * e) * sw, 0f, 0f, 0f, (0.1f - 0.2f * e) * sw, 1.2f)
            "pan_right" -> Cam(1.05f, (-0.08f + 0.16f * e) * sw, 0f, 0f, 0f, (-0.1f + 0.2f * e) * sw, 1.2f)
            "float" -> Cam(1.04f + 0.05f * e, 0f, sin(t * 2.4f) * 0.025f * sw, sin(t * 1.3f) * 10f, sin(t * 1.7f) * 3f, 0f, 1.08f)
            "spin" -> Cam(1.02f + 0.04f * e, 0f, 0f, ((p * 360f + 180f) % 360f) - 180f, 0f, 0f, 1.06f)
            "handheld" -> Cam(1.07f, (noise(t * 1.3f, 1) - 0.5f) * 0.03f * sw, (noise(t * 1.1f, 2) - 0.5f) * 0.03f * sw, 0f, (noise(t, 3) - 0.5f) * 2.5f, 0f, 1.1f)
            else -> Cam(1f, 0f, 0f, 0f, 0f, 0f, 1.04f)
        }
    }

    private fun shot(c: Canvas, w: Int, h: Int, i: Int, local: Float, len: Float, u: Float, t: Float) {
        val s = d.shots[i]; val src = a.sources.getOrNull(s.source) ?: a.sources.firstOrNull() ?: return
        val scene = s.scene ?: d.scene
        val fx = s.effects.ifEmpty { d.effects }
        val cm = camera(s.camera, (local / max(0.1f, len)).coerceIn(0f, 1f), t, w)
        if (d.text.isProperty) {   // never cut out or re-staged: the whole photo (nothing cropped) with a gentle move
            backdrop(c, src, w, h); contain(c, src.photo, w, h, cm)
            val full = RectF(0f, 0f, w.toFloat(), h.toFloat()); effects(c, w, h, t, fx, full, u, false, null); effects(c, w, h, t, fx, full, u, true, null); return
        }
        val subject = src.subject
        val box = productBox(w, h)
        // background (with parallax)
        c.save(); c.translate(cm.bgDx, 0f); c.scale(cm.bgS, cm.bgS, w / 2f, h / 2f)
        background(c, w, h, t, scene, src, cm, u)
        c.restore()
        val usesPhotoAsScene = scene == "original" || (subject == null && scene == "blur")
        if (usesPhotoAsScene && subject == null) {   // the whole photo over a blurred copy of itself, inside the layout's product area
            backdrop(c, src, w, h); contain(c, src.photo, w, h, cm, box)
            effects(c, w, h, t, fx, box, u, false, null); effects(c, w, h, t, fx, box, u, true, null); return
        }
        effects(c, w, h, t, fx, box, u, false, subject)
        // product: cut-out (or a framed photo card when no cut-out), with floor shadow and the camera move
        val img = subject ?: src.photo
        val fit = min(box.width() / img.width, box.height() / img.height) * (if (subject == null) 0.92f else 1f)
        val k = min(cm.s, Framing.maxScale(img.width * fit, img.height * fit, w, h))   // the move never pushes the product out of the frame
        val pw = img.width * fit * k; val ph = img.height * fit * k
        val cx = box.centerX() + cm.dx; val cy = box.centerY() + cm.dy
        fill.reset(); fill.isAntiAlias = true
        fill.color = Color.BLACK; fill.alpha = 70
        c.save(); c.scale(1f, 0.16f, cx, cy + ph / 2); r.set(cx - pw * 0.42f, cy + ph / 2 - pw * 0.18f, cx + pw * 0.42f, cy + ph / 2 + pw * 0.18f)
        bmp.reset(); drawSprite(c, cx, cy + ph / 2, pw * 0.48f, Color.BLACK, 0.55f); c.restore()
        c.save()
        c.translate(cx, cy); c.rotate(cm.rot)
        if (abs(cm.rotY) > 0.5f) { cam.save(); cam.setLocation(0f, 0f, -12f); cam.rotateY(cm.rotY); cam.getMatrix(m); cam.restore(); c.concat(m) }
        r.set(-pw / 2, -ph / 2, pw / 2, ph / 2)
        if ("neon" in fx && subject != null) neonGlow(c, img, r, t)
        if (subject == null) {   // framed photo card
            fill.reset(); fill.isAntiAlias = true; fill.color = Color.WHITE
            val b = 10 * u
            c.drawRoundRect(RectF(r.left - b, r.top - b, r.right + b, r.bottom + b), 22 * u, 22 * u, fill)
            path.reset(); path.addRoundRect(r, 16 * u, 16 * u, Path.Direction.CW); c.save(); c.clipPath(path); bmp.reset(); bmp.isFilterBitmap = true; c.drawBitmap(img, null, r, bmp); c.restore()
        } else { bmp.reset(); bmp.isFilterBitmap = true; bmp.isAntiAlias = true; c.drawBitmap(img, null, r, bmp) }
        c.restore()
        effects(c, w, h, t, fx, RectF(cx - pw / 2, cy - ph / 2, cx + pw / 2, cy + ph / 2), u, true, subject)
    }

    /** Where the product sits for the chosen text layout. */
    private fun productBox(w: Int, h: Int): RectF {
        val wide = w > h
        return when (d.text.layout) {
            "lower_third" -> RectF(w * 0.12f, h * 0.14f, w * 0.88f, h * (if (wide) 0.66f else 0.62f))
            "split" -> if (wide) RectF(w * 0.06f, h * 0.14f, w * 0.48f, h * 0.86f) else RectF(w * 0.18f, h * 0.1f, w * 0.82f, h * 0.5f)
            "minimal" -> RectF(w * 0.14f, h * 0.3f, w * 0.86f, h * 0.76f)
            "promo" -> RectF(w * 0.1f, h * 0.27f, w * 0.9f, h * 0.7f)
            "shelf_price" -> if (wide) RectF(w * 0.42f, h * 0.1f, w * 0.96f, h * 0.9f) else if (w > h * 0.8f) RectF(w * 0.2f, h * 0.17f, w * 0.8f, h * 0.62f)
                else RectF(w * 0.1f, h * 0.12f, w * 0.9f, h * 0.64f)
            "showroom" -> if (wide) RectF(w * 0.2f, h * 0.3f, w * 0.8f, h * 0.8f) else RectF(w * 0.03f, h * 0.33f, w * 0.97f, h * 0.72f)
            "spec_bar" -> if (wide) RectF(w * 0.03f, h * 0.1f, w * 0.6f, h * 0.74f) else RectF(w * 0.03f, h * 0.3f, w * 0.97f, h * 0.64f)
            "dealer_sheet" -> if (wide) RectF(w * 0.03f, h * 0.2f, w * 0.55f, h * 0.7f) else RectF(w * 0.09f, h * 0.185f, w * 0.91f, h * 0.465f)
            "launch" -> if (wide) RectF(w * 0.46f, h * 0.12f, w * 0.97f, h * 0.7f) else RectF(w * 0.04f, h * 0.37f, w * 0.96f, h * 0.7f)
            "price_tag" -> if (wide) RectF(w * 0.3f, h * 0.16f, w * 0.97f, h * 0.8f) else RectF(w * 0.04f, h * 0.24f, w * 0.96f, h * 0.62f)
            else -> RectF(w * 0.1f, h * (if (wide) 0.25f else 0.3f), w * 0.9f, h * (if (wide) 0.8f else 0.74f))
        }
    }

    /* ------------------------------------------------------------------ backgrounds */

    private fun background(c: Canvas, w: Int, h: Int, t: Float, scene: String, src: AdAssets.Source, cm: Cam, u: Float) {
        val W = w.toFloat(); val H = h.toFloat()
        fill.reset(); fill.isAntiAlias = true
        when (scene) {
            "original" -> cover(c, src.photo, w, h)
            "blur" -> { bmp.reset(); bmp.isFilterBitmap = true; cover(c, src.tiny, w, h); overlay(c, w, h, Color.BLACK, 0.25f) }
            "studio" -> {
                fill.shader = LinearGradient(0f, 0f, 0f, H, intArrayOf(0xFFFFFFFF.toInt(), 0xFFF3F4F6.toInt(), 0xFFD1D5DB.toInt()), floatArrayOf(0f, 0.65f, 1f), Shader.TileMode.CLAMP)
                c.drawRect(0f, 0f, W, H, fill); fill.shader = null; drawSprite(c, W / 2, H * 0.5f, W * 0.7f, Color.WHITE, 0.9f)
            }
            "colour" -> { c.drawColor(c1); drawSprite(c, W / 2, H * 0.48f, W * 0.8f, lighten(c1, 0.35f), 0.8f) }
            "gradient" -> {
                val k = sin(t * 0.4f) * 0.15f * W
                fill.shader = LinearGradient(k, 0f, W - k, H, c1, c2, Shader.TileMode.CLAMP); c.drawRect(0f, 0f, W, H, fill); fill.shader = null
                drawSprite(c, W * 0.5f, H * 0.45f, W * 0.7f, Color.WHITE, 0.18f)
            }
            "poster" -> {
                fill.shader = RadialGradient(W / 2, H * 0.5f, hypot(W, H) * 0.65f, intArrayOf(lighten(c1, 0.12f), c1, c2), floatArrayOf(0f, 0.55f, 1f), Shader.TileMode.CLAMP)
                c.drawRect(0f, 0f, W, H, fill); fill.shader = null
                // repeating motif + diagonal light streaks (moving)
                stroke.reset(); stroke.isAntiAlias = true; stroke.style = Paint.Style.STROKE; stroke.color = Color.WHITE; stroke.alpha = 18; stroke.strokeWidth = 3 * u
                val g = 90 * u
                var y = -g; var row = 0
                while (y < H + g) { var x = if (row % 2 == 0) 0f else g / 2; while (x < W + g) { path.reset(); path.moveTo(x - 14 * u, y + 6 * u); path.lineTo(x, y - 8 * u); path.lineTo(x + 14 * u, y + 6 * u); c.drawPath(path, stroke); x += g }; y += g * 0.8f; row++ }
                c.save(); c.rotate(-32f, W / 2, H / 2)
                for (k in 0 until 6) { val x = ((k * 0.22f + t * 0.05f) % 1.3f - 0.15f) * W * 1.6f - W * 0.3f; fill.color = Color.WHITE; fill.alpha = if (k % 2 == 0) 22 else 12; c.drawRect(x, -H, x + (18 + 30 * rnd(k, 3)) * u, H * 2, fill) }
                c.restore(); drawSprite(c, W / 2, H * 0.55f, W * 0.62f, lighten(c1, 0.5f), 0.45f)
            }
            "spotlight" -> {
                c.drawColor(c2)
                path.reset(); path.moveTo(W * 0.38f, 0f); path.lineTo(W * 0.62f, 0f); path.lineTo(W * 0.95f, H * 0.82f); path.lineTo(W * 0.05f, H * 0.82f); path.close()
                fill.shader = LinearGradient(0f, 0f, 0f, H * 0.82f, 0x00FFFFFF, 0x30FFFFFF, Shader.TileMode.CLAMP); c.drawPath(path, fill); fill.shader = null
                c.save(); c.scale(1f, 0.22f, W / 2, H * 0.8f); drawSprite(c, W / 2, H * 0.8f, W * 0.5f, Color.WHITE, 0.55f); c.restore()
                drawSprite(c, W / 2, H * 0.5f, W * 0.55f, lighten(c1, 0.4f), 0.35f)
            }
            "marble" -> {
                fill.shader = LinearGradient(0f, 0f, W, H, 0xFFF8FAFC.toInt(), 0xFFE2E8F0.toInt(), Shader.TileMode.CLAMP); c.drawRect(0f, 0f, W, H, fill); fill.shader = null
                stroke.reset(); stroke.isAntiAlias = true; stroke.style = Paint.Style.STROKE
                for (k in 0 until 9) {
                    stroke.color = Color.rgb(148, 163, 184); stroke.alpha = (30 + 50 * rnd(k, 1)).toInt(); stroke.strokeWidth = (1 + 4 * rnd(k, 2)) * u
                    path.reset(); val y0 = rnd(k, 3) * H; path.moveTo(-20f, y0)
                    path.cubicTo(W * 0.3f, y0 + (rnd(k, 4) - 0.5f) * H * 0.5f, W * 0.6f, y0 + (rnd(k, 5) - 0.5f) * H * 0.5f, W + 20, y0 + (rnd(k, 6) - 0.5f) * H * 0.4f); c.drawPath(path, stroke)
                }
                drawSprite(c, W * 0.7f, H * 0.2f, W * 0.6f, Color.WHITE, 0.6f)
            }
            "wood" -> {
                val plank = W / 6
                for (k in 0 until 7) { fill.color = blend(0xFF7C4A21.toInt(), 0xFF5B3415.toInt(), rnd(k, 1)); c.drawRect(k * plank, 0f, (k + 1) * plank, H, fill) }
                stroke.reset(); stroke.isAntiAlias = true; stroke.style = Paint.Style.STROKE; stroke.color = 0x22000000; stroke.strokeWidth = 2 * u
                for (k in 0 until 40) { val x = rnd(k, 7) * W; path.reset(); path.moveTo(x, 0f); var y = 0f; while (y < H) { path.lineTo(x + sin(y / (40 * u) + k) * 6 * u, y); y += 30 * u }; c.drawPath(path, stroke) }
                fill.shader = LinearGradient(0f, H * 0.6f, 0f, H, 0x00000000, 0x66000000, Shader.TileMode.CLAMP); c.drawRect(0f, 0f, W, H, fill); fill.shader = null
                drawSprite(c, W * 0.5f, H * 0.35f, W * 0.7f, 0xFFFFE4B5.toInt(), 0.35f)
            }
            "golden" -> {
                fill.shader = LinearGradient(0f, 0f, 0f, H, intArrayOf(0xFF4C1D95.toInt(), 0xFFDB2777.toInt(), 0xFFF59E0B.toInt(), 0xFFFDE68A.toInt()), floatArrayOf(0f, 0.35f, 0.7f, 1f), Shader.TileMode.CLAMP)
                c.drawRect(0f, 0f, W, H, fill); fill.shader = null
                drawSprite(c, W * 0.72f, H * 0.28f, W * 0.55f, 0xFFFFF7CC.toInt(), 0.9f); bokeh(c, w, h, t, u, 14, warm = true, alphaK = 0.5f)
            }
            "fresh" -> {
                fill.shader = LinearGradient(0f, 0f, 0f, H, lighten(c1, 0.55f), c2, Shader.TileMode.CLAMP); c.drawRect(0f, 0f, W, H, fill); fill.shader = null
                stroke.reset(); stroke.isAntiAlias = true; stroke.style = Paint.Style.STROKE; stroke.color = Color.WHITE
                for (k in 0 until 8) { stroke.alpha = 26; stroke.strokeWidth = (3 + 5 * rnd(k, 2)) * u; path.reset(); val y0 = H * (0.1f + 0.1f * k); path.moveTo(0f, y0)
                    var x = 0f; while (x <= W) { path.lineTo(x, y0 + sin(x / (60 * u) + t * 1.5f + k) * 10 * u); x += 20 * u }; c.drawPath(path, stroke) }
                drawSprite(c, W / 2, H * 0.4f, W * 0.7f, Color.WHITE, 0.35f)
            }
            "nature" -> {
                fill.shader = RadialGradient(W / 2, H * 0.45f, hypot(W, H) * 0.6f, intArrayOf(0xFF86EFAC.toInt(), 0xFF15803D.toInt(), 0xFF052E16.toInt()), floatArrayOf(0f, 0.55f, 1f), Shader.TileMode.CLAMP)
                c.drawRect(0f, 0f, W, H, fill); fill.shader = null
                for (k in 0 until 16) { val edge = k % 4; val x = if (edge == 0) 0f else if (edge == 1) W else rnd(k, 1) * W; val y = if (edge == 2) 0f else if (edge == 3) H else rnd(k, 2) * H
                    leaf(c, x, y, (120 + 120 * rnd(k, 3)) * u, rnd(k, 4) * 360 + sin(t + k) * 6, blend(0xFF14532D.toInt(), 0xFF166534.toInt(), rnd(k, 5)), 220) }
            }
            "neon_night" -> {
                c.drawColor(0xFF0B1020.toInt())
                stroke.reset(); stroke.isAntiAlias = true; stroke.style = Paint.Style.STROKE; stroke.strokeWidth = 2 * u
                val hz = H * 0.68f
                for (k in -8..8) { stroke.color = 0xFFEC4899.toInt(); stroke.alpha = 90; c.drawLine(W / 2, hz, W / 2 + k * W * 0.25f, H, stroke) }
                var k = 0; var y = hz
                while (y < H) { stroke.color = 0xFF22D3EE.toInt(); stroke.alpha = 80; c.drawLine(0f, y, W, y, stroke); k++; y = hz + (H - hz) * ((k * 0.12f + (t * 0.3f) % 0.12f).pow(1.6f)) }
                drawSprite(c, W / 2, hz, W * 0.7f, 0xFFA855F7.toInt(), 0.5f); drawSprite(c, W * 0.2f, H * 0.2f, W * 0.4f, 0xFF22D3EE.toInt(), 0.25f)
            }
            "party" -> {
                fill.shader = LinearGradient(0f, 0f, W, H, c1, c2, Shader.TileMode.CLAMP); c.drawRect(0f, 0f, W, H, fill); fill.shader = null
                bokeh(c, w, h, t, u, 22, warm = false, alphaK = 0.8f)
            }
            // Supermarket shelf card: clean white card, faint diagonal stripes, a red frame with a corner flash and soft red dots.
            "shelf" -> {
                fill.shader = RadialGradient(W / 2, H * 0.4f, hypot(W, H) * 0.7f, intArrayOf(0xFFFFFFFF.toInt(), 0xFFFFFFFF.toInt(), lighten(c2, 0.2f)), floatArrayOf(0f, 0.55f, 1f), Shader.TileMode.CLAMP)
                c.drawRect(0f, 0f, W, H, fill); fill.shader = null
                stroke.reset(); stroke.isAntiAlias = true; stroke.style = Paint.Style.STROKE; stroke.color = brand; stroke.alpha = 14; stroke.strokeWidth = 10 * u
                var x0 = -H; while (x0 < W) { c.drawLine(x0, H, x0 + H, 0f, stroke); x0 += 70 * u }
                for (i in 0 until 9) { val px = W * ((i * 0.37f + 0.11f) % 1f); val py = H * ((i * 0.53f + 0.07f + 0.02f * sin(t + i)) % 1f); drawSprite(c, px, py, (26 + 14 * (i % 3)) * u, brand, 0.16f) }
                fill.color = brand; fill.alpha = 255
                val bw = 14 * u; c.drawRect(0f, 0f, W, bw, fill); c.drawRect(0f, H - bw, W, H, fill); c.drawRect(0f, 0f, bw, H, fill); c.drawRect(W - bw, 0f, W, H, fill)
                path.reset(); path.moveTo(W, 0f); path.lineTo(W - W * 0.28f, 0f); path.lineTo(W, W * 0.28f); path.close(); c.drawPath(path, fill)
                fill.color = 0xFFFACC15.toInt(); path.reset(); path.moveTo(W, W * 0.2f); path.lineTo(W - W * 0.2f, 0f); path.lineTo(W - W * 0.17f, 0f); path.lineTo(W, W * 0.17f); path.close(); c.drawPath(path, fill)
            }
            "sunburst" -> {
                c.drawColor(c1); c.save(); c.rotate(t * 8f, W / 2, H * 0.5f)
                val rays = 18; val R = hypot(W, H)
                for (k in 0 until rays step 2) { path.reset(); path.moveTo(W / 2, H * 0.5f)
                    val a0 = (k * 2 * PI / rays).toFloat(); val a1 = ((k + 1) * 2 * PI / rays).toFloat()
                    path.lineTo(W / 2 + cos(a0) * R, H * 0.5f + sin(a0) * R); path.lineTo(W / 2 + cos(a1) * R, H * 0.5f + sin(a1) * R); path.close()
                    fill.color = c2; fill.alpha = 110; c.drawPath(path, fill) }
                c.restore(); drawSprite(c, W / 2, H * 0.5f, W * 0.55f, Color.WHITE, 0.4f)
            }
            "kitchen" -> {
                fill.shader = LinearGradient(0f, 0f, 0f, H, intArrayOf(0xFFFCD9B6.toInt(), 0xFFB45309.toInt(), 0xFF451A03.toInt()), floatArrayOf(0f, 0.6f, 1f), Shader.TileMode.CLAMP)
                c.drawRect(0f, 0f, W, H, fill); fill.shader = null
                fill.color = Color.WHITE; fill.alpha = 40; c.drawRect(W * 0.08f, H * 0.06f, W * 0.42f, H * 0.36f, fill); c.drawRect(W * 0.58f, H * 0.06f, W * 0.92f, H * 0.36f, fill)
                fill.color = 0xFF3B1D0A.toInt(); fill.alpha = 255; c.drawRect(0f, H * 0.7f, W, H, fill)
                fill.shader = LinearGradient(0f, H * 0.7f, 0f, H * 0.74f, 0x55FFFFFF, 0x00FFFFFF, Shader.TileMode.CLAMP); c.drawRect(0f, H * 0.7f, W, H * 0.74f, fill); fill.shader = null
                bokeh(c, w, h, t, u, 10, warm = true, alphaK = 0.35f)
            }
            else -> if (!car.scene(c, w, h, t, scene, u)) c.drawColor(c1)
        }
    }

    /** Blurred, darkened copy of the photo filling the frame (decoration only; the product is drawn whole on top). */
    private fun backdrop(c: Canvas, src: AdAssets.Source, w: Int, h: Int) { cover(c, src.tiny, w, h); overlay(c, w, h, Color.BLACK, 0.28f) }

    /** The whole photo, proportions kept, centred inside a margin; the camera move is clamped so nothing leaves the frame. */
    private fun contain(c: Canvas, b: Bitmap, w: Int, h: Int, cm: Cam, area: RectF? = null) {
        val f = if (area == null) Framing.contain(b.width, b.height, w, h, cm.s, cm.dx, cm.dy)
            else Framing.contain(b.width, b.height, area.width().toInt(), area.height().toInt(), cm.s, cm.dx, cm.dy).let { x ->
                Framing.Box(x.left + area.left, x.top + area.top, x.right + area.left, x.bottom + area.top) }
        r.set(f.left, f.top, f.right, f.bottom); bmp.reset(); bmp.isFilterBitmap = true; bmp.isAntiAlias = true
        fill.reset(); fill.isAntiAlias = true; fill.color = Color.BLACK; fill.alpha = 60
        c.drawRect(r.left + 6, r.top + 10, r.right + 6, r.bottom + 10, fill)   // soft drop shadow
        c.drawBitmap(b, null, r, bmp)
    }

    private fun cover(c: Canvas, b: Bitmap, w: Int, h: Int) {
        val s = max(w / b.width.toFloat(), h / b.height.toFloat()); val bw = b.width * s; val bh = b.height * s
        r.set((w - bw) / 2, (h - bh) / 2, (w + bw) / 2, (h + bh) / 2); bmp.reset(); bmp.isFilterBitmap = true; c.drawBitmap(b, null, r, bmp)
    }

    /* ------------------------------------------------------------------ effects (deterministic particles) */

    private fun effects(c: Canvas, w: Int, h: Int, t: Float, fx: List<String>, box: RectF, u: Float, front: Boolean, subject: Bitmap?) {
        val k = d.intensity.coerceIn(0.3f, 1.6f)
        val W = w.toFloat(); val H = h.toFloat()
        for (e in fx) when (e) {
            "flames" -> if (!front) flames(c, box, t, u, k, behind = true) else flames(c, box, t, u, k * 0.5f, behind = false)
            "embers" -> if (front) for (i in 0 until (46 * k).toInt()) {
                val ph = (t * (0.18f + 0.22f * rnd(i, 1)) + rnd(i, 2)) % 1f
                val x = box.left - box.width() * 0.2f + rnd(i, 3) * box.width() * 1.4f + sin(t * 2 + i) * 18 * u
                val y = box.bottom - ph * (box.bottom + 40 * u)
                val s = (3 + 5 * rnd(i, 4)) * u * (1 - ph * 0.5f); val a = (1 - ph) * (0.6f + 0.4f * sin(t * 12 + i))
                drawSprite(c, x, y, s * 4, 0xFFFF7A00.toInt(), 0.35f * a); dot(c, x, y, s * 0.7f, if (i % 3 == 0) 0xFFFFF3B0.toInt() else 0xFFFFB020.toInt(), a)
            }
            "smoke" -> for (i in 0 until (9 * k).toInt()) { if ((i % 2 == 0) != front) continue
                val ph = (t * 0.09f + rnd(i, 1)) % 1f
                drawSprite(c, box.left + rnd(i, 2) * box.width() + sin(t * 0.7f + i) * 40 * u, box.bottom - ph * H * 0.85f, (90 + 220 * ph) * u, 0xFFD1D5DB.toInt(), 0.22f * sin(ph * PI.toFloat())) }
            "steam" -> if (front) for (i in 0 until (10 * k).toInt()) {
                val ph = (t * 0.22f + rnd(i, 1)) % 1f
                drawSprite(c, box.centerX() + (rnd(i, 2) - 0.5f) * box.width() * 0.6f + sin(t * 2 + i * 1.7f) * 24 * u * ph, box.top + box.height() * 0.15f - ph * box.height() * 0.8f,
                    (40 + 110 * ph) * u, Color.WHITE, 0.35f * sin(ph * PI.toFloat())) }
            "crumbs" -> if (front) for (i in 0 until (34 * k).toInt()) {
                val cyc = 1.8f; val ph = ((t + rnd(i, 1) * cyc) % cyc) / cyc
                val ang = rnd(i, 2) * 2 * PI.toFloat(); val v = (0.35f + 0.5f * rnd(i, 3)) * box.width()
                val x = box.centerX() + cos(ang) * v * ph; val y = box.centerY() + sin(ang) * v * ph * 0.7f + 0.9f * box.height() * ph * ph
                val sz = (4 + 9 * rnd(i, 4)) * u
                c.save(); c.translate(x, y); c.rotate(ph * 540 * (rnd(i, 5) - 0.5f))
                fill.reset(); fill.isAntiAlias = true; fill.color = blend(0xFFB45309.toInt(), 0xFFFBBF24.toInt(), rnd(i, 6)); fill.alpha = ((1 - ph) * 255).toInt()
                path.reset(); path.moveTo(-sz, -sz * 0.4f); path.lineTo(sz * 0.2f, -sz); path.lineTo(sz, sz * 0.3f); path.lineTo(-sz * 0.3f, sz); path.close(); c.drawPath(path, fill); c.restore()
            }
            "ingredients" -> if (front) for (i in 0 until (16 * k).toInt()) {
                val ph = (t * (0.12f + 0.08f * rnd(i, 1)) + rnd(i, 2)) % 1f
                val x = rnd(i, 3) * W; val y = -60 * u + ph * (H + 120 * u); val rot = ph * 360 * (rnd(i, 4) - 0.5f) * 2
                when (i % 3) {
                    0 -> leaf(c, x, y, 46 * u, rot, 0xFF22C55E.toInt(), 230)
                    1 -> { dot(c, x, y, 16 * u, 0xFFDC2626.toInt(), 1f); dot(c, x - 5 * u, y - 5 * u, 5 * u, Color.WHITE, 0.5f) }
                    else -> { c.save(); c.translate(x, y); c.rotate(rot); fill.reset(); fill.isAntiAlias = true; fill.color = 0xFFFACC15.toInt(); r.set(-20 * u, -8 * u, 20 * u, 8 * u); c.drawOval(r, fill); c.restore() }
                }
            }
            "splash" -> if (front) {
                val cyc = 2.2f; val ph = (t % cyc) / cyc
                stroke.reset(); stroke.isAntiAlias = true; stroke.style = Paint.Style.STROKE; stroke.color = 0xFFBAE6FD.toInt(); stroke.alpha = ((1 - ph) * 200).toInt(); stroke.strokeWidth = 6 * u * (1 - ph)
                r.set(box.centerX() - box.width() * 0.6f * ph, box.bottom - 30 * u * ph, box.centerX() + box.width() * 0.6f * ph, box.bottom + 30 * u * ph); c.drawOval(r, stroke)
                for (i in 0 until (26 * k).toInt()) { val a0 = PI.toFloat() * (0.1f + 0.8f * rnd(i, 1)); val v = (0.3f + 0.6f * rnd(i, 2)) * box.width()
                    val x = box.centerX() + cos(a0) * v * ph * (if (i % 2 == 0) 1 else -1); val y = box.bottom - sin(a0) * v * ph * 1.4f + box.height() * 1.2f * ph * ph
                    dot(c, x, y, (4 + 6 * rnd(i, 3)) * u, 0xFFE0F2FE.toInt(), 1 - ph); dot(c, x - 2 * u, y - 2 * u, 2 * u, Color.WHITE, 1 - ph) }
            }
            "droplets" -> if (front) for (i in 0 until (18 * k).toInt()) {
                val ph = (t * 0.08f + rnd(i, 1)) % 1f
                val x = box.left + box.width() * (0.15f + 0.7f * rnd(i, 2)); val y = box.top + box.height() * (0.1f + 0.8f * ((rnd(i, 3) + ph * 0.3f) % 1f))
                fill.reset(); fill.isAntiAlias = true; fill.color = Color.WHITE; fill.alpha = 110; r.set(x - 5 * u, y - 7 * u, x + 5 * u, y + 7 * u); c.drawOval(r, fill)
                dot(c, x - 1.5f * u, y - 3 * u, 1.8f * u, Color.WHITE, 0.95f)
            }
            "ice" -> if (front) for (i in 0 until (12 * k).toInt()) {
                val ph = (t * (0.07f + 0.05f * rnd(i, 1)) + rnd(i, 2)) % 1f
                val x = rnd(i, 3) * W; val y = -80 * u + ph * (H + 160 * u); val s = (26 + 30 * rnd(i, 4)) * u
                c.save(); c.translate(x, y); c.rotate(ph * 300 * (rnd(i, 5) - 0.5f))
                fill.reset(); fill.isAntiAlias = true; fill.color = 0xFFE0F2FE.toInt(); fill.alpha = 120; r.set(-s, -s, s, s); c.drawRoundRect(r, s * 0.3f, s * 0.3f, fill)
                stroke.reset(); stroke.isAntiAlias = true; stroke.style = Paint.Style.STROKE; stroke.color = Color.WHITE; stroke.alpha = 200; stroke.strokeWidth = 2 * u; c.drawRoundRect(r, s * 0.3f, s * 0.3f, stroke)
                c.restore(); sparkle(c, x + s, y - s, 10 * u, abs(sin(t * 4 + i)))
            }
            "bokeh" -> if (!front) bokeh(c, w, h, t, u, (18 * k).toInt(), warm = d.look == "warm" || d.scene == "golden", alphaK = 0.7f)
            "light_leaks" -> if (front) {
                drawSprite(c, (0.2f + 0.6f * ((t * 0.07f) % 1f)) * W, H * 0.2f, W * 0.9f, 0xFFFF8A3D.toInt(), 0.28f * k)
                drawSprite(c, (0.9f - 0.7f * ((t * 0.05f) % 1f)) * W, H * 0.85f, W * 0.8f, 0xFFFF3D7F.toInt(), 0.2f * k)
            }
            "lens_flare" -> if (front) {
                val p = (t * 0.12f) % 1f; val sx = -0.2f * W + p * 1.4f * W; val sy = H * 0.18f
                stroke.reset(); stroke.isAntiAlias = true; stroke.shader = LinearGradient(sx - W * 0.5f, sy, sx + W * 0.5f, sy, intArrayOf(0x00FFFFFF, 0xAAFFFFFF.toInt(), 0x00FFFFFF), null, Shader.TileMode.CLAMP)
                stroke.strokeWidth = 3 * u; c.drawLine(sx - W * 0.5f, sy, sx + W * 0.5f, sy, stroke); stroke.shader = null
                drawSprite(c, sx, sy, 110 * u, Color.WHITE, 0.8f)
                for (j in 1..4) { val f = j * 0.28f; drawSprite(c, sx + (W / 2 - sx) * f * 2, sy + (H / 2 - sy) * f * 2, (30 + 20 * j) * u, if (j % 2 == 0) 0xFF60A5FA.toInt() else 0xFFFDE68A.toInt(), 0.35f) }
            }
            "god_rays" -> if (!front) {
                c.save(); c.rotate(sin(t * 0.3f) * 4, 0f, 0f)
                for (j in 0 until 6) { path.reset(); path.moveTo(-W * 0.1f, -H * 0.1f); val a0 = 0.35f + j * 0.12f; val a1 = a0 + 0.05f + 0.03f * rnd(j, 1); val R = hypot(W, H) * 1.2f
                    path.lineTo(cos(a0) * R, sin(a0) * R); path.lineTo(cos(a1) * R, sin(a1) * R); path.close()
                    fill.reset(); fill.isAntiAlias = true; fill.color = Color.WHITE; fill.alpha = (14 + 14 * sin(t + j)).toInt().coerceAtLeast(4); c.drawPath(path, fill) }
                c.restore()
                for (i in 0 until 30) { val ph = (t * 0.03f + rnd(i, 1)) % 1f; dot(c, rnd(i, 2) * W + sin(t + i) * 20 * u, H - ph * H, (1.5f + 2.5f * rnd(i, 3)) * u, Color.WHITE, 0.6f * sin(ph * PI.toFloat())) }
            }
            "neon" -> {}
            "confetti" -> if (front) for (i in 0 until (40 * k).toInt()) {
                val ph = (t * (0.1f + 0.08f * rnd(i, 1)) + rnd(i, 2)) % 1f
                val x = rnd(i, 3) * W + sin(t * 2 + i) * 30 * u; val y = -30 * u + ph * (H + 60 * u)
                c.save(); c.translate(x, y); c.rotate(t * 200 * (rnd(i, 4) - 0.5f) + i * 37); c.scale(1f, abs(cos(t * 4 + i)))
                fill.reset(); fill.isAntiAlias = true; fill.color = CONFETTI[i % CONFETTI.size]; r.set(-7 * u, -4 * u, 7 * u, 4 * u); c.drawRect(r, fill); c.restore()
            }
            "petals" -> if (front) for (i in 0 until (16 * k).toInt()) {
                val ph = (t * (0.06f + 0.04f * rnd(i, 1)) + rnd(i, 2)) % 1f
                c.save(); c.translate(rnd(i, 3) * W + sin(t + i) * 60 * u, -40 * u + ph * (H + 80 * u)); c.rotate(t * 60 + i * 50)
                fill.reset(); fill.isAntiAlias = true; fill.color = if (i % 2 == 0) 0xFFF9A8D4.toInt() else 0xFFFBCFE8.toInt(); r.set(-14 * u, -8 * u, 14 * u, 8 * u); c.drawOval(r, fill); c.restore()
            }
            "leaves" -> if (front) for (i in 0 until (12 * k).toInt()) {
                val ph = (t * (0.07f + 0.05f * rnd(i, 1)) + rnd(i, 2)) % 1f
                leaf(c, rnd(i, 3) * W + sin(t * 1.3f + i) * 70 * u, -50 * u + ph * (H + 100 * u), (36 + 20 * rnd(i, 4)) * u, t * 90 + i * 40, blend(0xFF16A34A.toInt(), 0xFF84CC16.toInt(), rnd(i, 5)), 235)
            }
            "sparkle" -> if (front) for (i in 0 until (16 * k).toInt()) {
                val tw = sin(t * (3 + 3 * rnd(i, 1)) + i * 2f); if (tw <= 0) continue
                sparkle(c, box.left - box.width() * 0.1f + rnd(i, 2) * box.width() * 1.2f, box.top - box.height() * 0.1f + rnd(i, 3) * box.height() * 1.2f, (10 + 16 * rnd(i, 4)) * u, tw)
            }
            "rain" -> if (front) { stroke.reset(); stroke.isAntiAlias = true; stroke.color = Color.WHITE; stroke.strokeWidth = 2 * u
                for (i in 0 until (60 * k).toInt()) { val ph = (t * (1.1f + 0.6f * rnd(i, 1)) + rnd(i, 2)) % 1f; val x = rnd(i, 3) * W * 1.2f - W * 0.1f + ph * 60 * u; val y = ph * (H + 80 * u) - 40 * u
                    stroke.alpha = 70; c.drawLine(x, y, x - 10 * u, y - 34 * u, stroke) } }
            "snow" -> if (front) for (i in 0 until (50 * k).toInt()) { val ph = (t * (0.06f + 0.05f * rnd(i, 1)) + rnd(i, 2)) % 1f
                dot(c, rnd(i, 3) * W + sin(t * 1.2f + i) * 24 * u, ph * (H + 20 * u) - 10 * u, (2 + 4 * rnd(i, 4)) * u, Color.WHITE, 0.85f) }
            "bubbles" -> if (front) { stroke.reset(); stroke.isAntiAlias = true; stroke.style = Paint.Style.STROKE; stroke.color = Color.WHITE; stroke.strokeWidth = 2 * u
                for (i in 0 until (20 * k).toInt()) { val ph = (t * (0.1f + 0.08f * rnd(i, 1)) + rnd(i, 2)) % 1f; val x = rnd(i, 3) * W + sin(t * 2 + i) * 20 * u; val y = H + 30 * u - ph * (H + 60 * u)
                    val s = (8 + 18 * rnd(i, 4)) * u; stroke.alpha = 150; c.drawCircle(x, y, s, stroke); dot(c, x - s * 0.35f, y - s * 0.35f, s * 0.2f, Color.WHITE, 0.8f) } }
        }
    }

    private fun flames(c: Canvas, box: RectF, t: Float, u: Float, k: Float, behind: Boolean) {
        val n = if (behind) (8 * k).toInt().coerceAtLeast(5) else (4 * k).toInt().coerceAtLeast(2)
        if (behind) { drawSprite(c, box.centerX(), box.bottom - box.height() * 0.3f, box.width() * 0.75f, 0xFFFF6A00.toInt(), 0.5f * (0.85f + 0.15f * sin(t * 9)))
            drawSprite(c, box.centerX(), box.bottom - box.height() * 0.05f, box.width() * 0.55f, 0xFFFFC14D.toInt(), 0.45f) }
        for (i in 0 until n) {
            val side = if (i % 2 == 0) -1f else 1f
            val spread = if (behind) 0.18f + 0.5f * (i / max(1f, n - 1f)) else 0.32f + 0.12f * rnd(i, 9)
            val fx = box.centerX() + side * spread * box.width()
            val hgt = box.height() * (if (behind) 0.95f - 0.45f * (i / max(1f, n - 1f)) + 0.15f * rnd(i, 1) else 0.2f + 0.1f * rnd(i, 1)) * (0.82f + 0.22f * sin(t * (7 + 3 * rnd(i, 2)) + i))
            val wid = box.width() * (if (behind) 0.2f else 0.1f) * (0.8f + 0.4f * rnd(i, 3))
            val base = box.bottom - (if (behind) box.height() * (0.08f + 0.18f * rnd(i, 7)) else box.height() * 0.02f)
            val sway = sin(t * (3 + 2 * rnd(i, 4)) + i) * wid * 0.6f
            path.reset(); path.moveTo(fx - wid / 2, base)
            path.cubicTo(fx - wid * 0.6f, base - hgt * 0.45f, fx + sway - wid * 0.25f, base - hgt * 0.7f, fx + sway, base - hgt)
            path.cubicTo(fx + sway + wid * 0.2f, base - hgt * 0.65f, fx + wid * 0.65f, base - hgt * 0.4f, fx + wid / 2, base); path.close()
            fill.reset(); fill.isAntiAlias = true
            fill.shader = LinearGradient(0f, base, 0f, base - hgt, intArrayOf(0xFFFFF7AE.toInt(), 0xFFFFB020.toInt(), 0xE6FF5A00.toInt(), 0x00B91C1C), floatArrayOf(0f, 0.25f, 0.6f, 1f), Shader.TileMode.CLAMP)
            fill.alpha = if (behind) 235 else 210; c.drawPath(path, fill); fill.shader = null
        }
    }

    private fun bokeh(c: Canvas, w: Int, h: Int, t: Float, u: Float, n: Int, warm: Boolean, alphaK: Float) {
        for (i in 0 until n) {
            val x = (rnd(i, 1) * w + sin(t * 0.2f + i) * 40 * u); val y = (rnd(i, 2) * h + cos(t * 0.17f + i) * 30 * u)
            val col = if (warm) blend(0xFFFFD08A.toInt(), 0xFFFF9F68.toInt(), rnd(i, 3)) else BOKEH[i % BOKEH.size]
            drawSprite(c, x, y, (30 + 70 * rnd(i, 4)) * u, col, alphaK * (0.25f + 0.35f * rnd(i, 5)) * (0.8f + 0.2f * sin(t + i)))
        }
    }

    private fun neonGlow(c: Canvas, img: Bitmap, rect: RectF, t: Float) {
        val glow = Paint(Paint.FILTER_BITMAP_FLAG).apply { colorFilter = PorterDuffColorFilter(brand, PorterDuff.Mode.SRC_IN) }
        val pulse = 0.75f + 0.25f * sin(t * 4)
        for ((s, al) in listOf(1.12f to 50, 1.07f to 90, 1.03f to 160)) {
            glow.alpha = (al * pulse).toInt(); r.set(rect.left * s, rect.top * s, rect.right * s, rect.bottom * s); c.drawBitmap(img, null, r, glow)
        }
    }

    private fun leaf(c: Canvas, x: Float, y: Float, s: Float, rot: Float, colour: Int, alpha: Int) {
        c.save(); c.translate(x, y); c.rotate(rot)
        path.reset(); path.moveTo(0f, -s / 2); path.quadTo(s * 0.45f, 0f, 0f, s / 2); path.quadTo(-s * 0.45f, 0f, 0f, -s / 2); path.close()
        fill.reset(); fill.isAntiAlias = true; fill.color = colour; fill.alpha = alpha; c.drawPath(path, fill)
        stroke.reset(); stroke.isAntiAlias = true; stroke.style = Paint.Style.STROKE; stroke.color = Color.WHITE; stroke.alpha = 60; stroke.strokeWidth = s * 0.03f; c.drawLine(0f, -s * 0.45f, 0f, s * 0.45f, stroke)
        c.restore()
    }
    private fun sparkle(c: Canvas, x: Float, y: Float, s: Float, a: Float) {
        path.reset(); path.moveTo(x, y - s); path.quadTo(x, y, x + s, y); path.quadTo(x, y, x, y + s); path.quadTo(x, y, x - s, y); path.quadTo(x, y, x, y - s); path.close()
        fill.reset(); fill.isAntiAlias = true; fill.color = Color.WHITE; fill.alpha = (a.coerceIn(0f, 1f) * 255).toInt(); c.drawPath(path, fill)
        drawSprite(c, x, y, s * 1.3f, Color.WHITE, 0.5f * a)
    }
    private fun dot(c: Canvas, x: Float, y: Float, rad: Float, colour: Int, a: Float) {
        fill.reset(); fill.isAntiAlias = true; fill.color = colour; fill.alpha = (a.coerceIn(0f, 1f) * Color.alpha(colour)).toInt(); c.drawCircle(x, y, rad, fill)
    }
    /** Soft round glow (pre-rendered sprite, tinted) — fast on both preview and export canvases. */
    private fun drawSprite(c: Canvas, x: Float, y: Float, radius: Float, colour: Int, a: Float) {
        if (a <= 0.01f || radius <= 0.5f) return
        bmp.reset(); bmp.isFilterBitmap = true; bmp.colorFilter = PorterDuffColorFilter(colour or 0xFF000000.toInt(), PorterDuff.Mode.SRC_IN); bmp.alpha = (a.coerceIn(0f, 1f) * 255).toInt()
        r.set(x - radius, y - radius, x + radius, y + radius); c.drawBitmap(sprite, null, r, bmp); bmp.colorFilter = null
    }

    /* ------------------------------------------------------------------ text layouts */

    private fun typeface(bold: Boolean = true): Typeface = when (d.text.font) {
        "condensed" -> Typeface.create("sans-serif-condensed", if (bold) Typeface.BOLD else Typeface.NORMAL)
        "elegant" -> Typeface.create(Typeface.SERIF, if (bold) Typeface.BOLD else Typeface.NORMAL)
        "rounded" -> Typeface.create("sans-serif-medium", Typeface.NORMAL)
        "script" -> Typeface.create("cursive", Typeface.BOLD)
        "mono" -> Typeface.create(Typeface.MONOSPACE, Typeface.BOLD)
        else -> if (bold) Typeface.create("sans-serif-black", Typeface.NORMAL) else Typeface.create("sans-serif", Typeface.NORMAL)
    }

    /** Element k's entrance: 0..1 progress, used for its offset/alpha/scale. */
    private fun intro(t: Float, k: Int): Float = if (d.text.anim == "none") 1f else ease(((t - 0.25f - 0.16f * k) / 0.55f).coerceIn(0f, 1f))

    private fun texts(c: Canvas, w: Int, h: Int, t: Float, u: Float, out: Float) {
        val x = d.text; val W = w.toFloat(); val H = h.toFloat(); val wide = w > h
        val s = c.saveLayerAlpha(0f, 0f, W, H, (out * 255).toInt())
        if (x.isCar) { car.texts(c, w, h, t, u); c.restoreToCount(s); return }
        if (x.isProperty) { prop.texts(c, w, h, t, u); c.restoreToCount(s); return }
        when (x.layout) {
            "lower_third" -> {
                val top = H * 0.64f
                fill.reset(); fill.isAntiAlias = true; fill.shader = LinearGradient(0f, top - H * 0.08f, 0f, H, 0x00000000, 0xE6000000.toInt(), Shader.TileMode.CLAMP); c.drawRect(0f, top - H * 0.08f, W, H, fill); fill.shader = null
                chip(c, x.brand, 40 * u, 46 * u, u, t, 0)
                var y = top
                y = block(c, x.headline, 40 * u, y, W * (if (x.showButton) 0.92f else 0.92f), 70 * u, typeface(), Color.WHITE, 2, Layout.Alignment.ALIGN_NORMAL, t, 1, upper = false)
                y = block(c, x.description, 40 * u, y + 8 * u, W * 0.86f, 34 * u, typeface(false), 0xDDFFFFFF.toInt(), 2, Layout.Alignment.ALIGN_NORMAL, t, 2, upper = false)
                if (x.showPrice) priceText(c, 40 * u, H - 150 * u, u, t, 3, Layout.Alignment.ALIGN_NORMAL)
                if (x.showButton) button(c, W - 40 * u - min(W * 0.42f, 420 * u), H - 170 * u, min(W * 0.42f, 420 * u), 104 * u, u, t, 4)
                details(c, x.details, W / 2, H - 34 * u, u, t)
            }
            "promo" -> {
                scrimTop(c, W, H * 0.3f)
                if (x.offer.isNotBlank() || x.oldPrice.isNotBlank()) ribbon(c, (x.offer.ifBlank { "HOT DEAL" }).uppercase() + if (x.offer.isNotBlank()) " OFF" else "", W, u, t)
                chip(c, x.brand, W / 2, 50 * u, u, t, 0, centred = true)
                block(c, x.headline, W * 0.06f, H * 0.11f, W * 0.88f, (if (wide) 90 else 110) * u, typeface(), brand, 2, Layout.Alignment.ALIGN_CENTER, t, 1, shadow = true)
                if (x.showPrice) burst(c, W * 0.24f, H * 0.78f, min(W, H) * 0.17f, u, t)
                if (x.showButton) button(c, W * 0.46f, H * 0.82f - 52 * u, W * 0.48f, 104 * u, u, t, 4)
                details(c, x.details, W / 2, H - 34 * u, u, t)
            }
            "shelf_price" -> {
                // A light accent (gold card) would vanish on the white shelf: the shop name and product name use deep red then.
                val accentInk = if (isLight(brand)) 0xFFB3121F.toInt() else brand
                chip(c, x.brand, W / 2, 54 * u, u, t, 0, centred = true, outline = true, colour = accentInk)
                val square = !wide && W > H * 0.8f
                val cardW = if (wide) W * 0.34f else if (square) W * 0.5f else W * 0.6f; val cardH = if (wide) H * 0.26f else if (square) H * 0.15f else H * 0.13f
                val cl = if (wide) W * 0.05f else W * 0.07f; val ct = if (wide) H * 0.34f else H * 0.665f
                if (x.showPrice) priceCard(c, cl, ct, cardW, cardH, u, t)
                var y = ct + cardH + 18 * u
                y = block(c, x.headline, cl, y, if (wide) W * 0.36f else W * 0.6f, 40 * u, typeface(), darken(accentInk, 0.2f), 2, Layout.Alignment.ALIGN_NORMAL, t, 1)
                block(c, x.description, cl, y + 2 * u, if (wide) W * 0.36f else W * 0.6f, 28 * u, typeface(false), 0xFF374151.toInt(), 2, Layout.Alignment.ALIGN_NORMAL, t, 2, upper = false)
                if (x.showButton) button(c, if (wide) cl else W * 0.7f, if (wide) H * 0.78f else ct + cardH * 0.2f, if (wide) cardW else W * 0.24f, 84 * u, u, t, 4)
                details(c, x.details, W / 2, H - 34 * u, u, t, colour = 0xFF374151.toInt())
            }
            "minimal" -> {
                val dark = isLight(c1) || d.scene in listOf("studio", "marble")
                val txt = if (dark) 0xFF111827.toInt() else Color.WHITE
                chip(c, x.brand, W / 2, 60 * u, u, t, 0, centred = true, outline = true, colour = txt)
                var y = block(c, x.headline, W * 0.08f, H * 0.09f, W * 0.84f, 84 * u, typeface(), txt, 2, Layout.Alignment.ALIGN_CENTER, t, 1, upper = false)
                block(c, x.description, W * 0.12f, y + 4 * u, W * 0.76f, 32 * u, typeface(false), (txt and 0x00FFFFFF) or 0xCC000000.toInt(), 2, Layout.Alignment.ALIGN_CENTER, t, 2, upper = false)
                if (x.showPrice) priceText(c, W / 2, H * 0.8f, u, t, 3, Layout.Alignment.ALIGN_CENTER, colour = txt)
                if (x.showButton) button(c, W * 0.25f, H * 0.86f, W * 0.5f, 92 * u, u, t, 4, outline = true, outlineColour = txt)
                details(c, x.details, W / 2, H - 30 * u, u, t, colour = txt)
            }
            "split" -> {
                val panelTop = if (wide) 0f else H * 0.56f
                val px = if (wide) W * 0.52f else 0f
                fill.reset(); fill.isAntiAlias = true; fill.color = brand; fill.alpha = 245
                val e = intro(t, 0); c.save(); c.translate(0f, (1 - e) * (H - panelTop)); c.drawRect(px, panelTop, W, H, fill)
                val ink2 = if (isLight(brand)) 0xFF111827.toInt() else Color.WHITE
                val left = px + 40 * u; val width = W - px - 80 * u
                var y = panelTop + 36 * u
                if (x.brand.isNotBlank()) { y = block(c, x.brand.uppercase(), left, y, width, 30 * u, typeface(false), ink2, 1, Layout.Alignment.ALIGN_NORMAL, t, 0, upper = true, spacing = 0.18f) + 6 * u }
                y = block(c, x.headline, left, y, width, 76 * u, typeface(), ink2, 2, Layout.Alignment.ALIGN_NORMAL, t, 1)
                y = block(c, x.description, left, y + 6 * u, width, 32 * u, typeface(false), (ink2 and 0x00FFFFFF) or 0xD9000000.toInt(), 2, Layout.Alignment.ALIGN_NORMAL, t, 2, upper = false)
                if (x.showPrice) priceText(c, left, y + 100 * u, u, t, 3, Layout.Alignment.ALIGN_NORMAL, colour = ink2)
                if (x.showButton) button(c, left, H - 140 * u, min(width, 440 * u), 100 * u, u, t, 4, fillColour = ink2, textColour = brand)
                c.restore()
            }
            else -> {   // poster
                scrimTop(c, W, H * 0.34f); scrimBottom(c, W, H, H * 0.28f)
                chip(c, x.brand, W / 2, 52 * u, u, t, 0, centred = true)
                var y = block(c, x.headline, W * 0.06f, H * (if (wide) 0.12f else 0.085f), W * 0.88f, (if (wide) 96 else 124) * u, typeface(), brand, 2, Layout.Alignment.ALIGN_CENTER, t, 1, shadow = true)
                block(c, x.description, W * 0.1f, y + 2 * u, W * 0.8f, 36 * u, typeface(false), ink, 2, Layout.Alignment.ALIGN_CENTER, t, 2, upper = false, shadow = true)
                if (x.showPrice) badge(c, W - min(W, H) * 0.2f, H * 0.6f, min(W, H) * 0.14f, u, t)
                if (x.showButton) button(c, W * 0.18f, H * 0.84f - 54 * u, W * 0.64f, 108 * u, u, t, 4)
                details(c, x.details, W / 2, H - 30 * u, u, t)
            }
        }
        c.restoreToCount(s)
    }

    /** Draws wrapped text (auto-shrinks to fit the lines), animated in; returns the bottom y. */
    private fun block(c: Canvas, text: String, left: Float, top: Float, width: Float, size: Float, face: Typeface, colour: Int, maxLines: Int, align: Layout.Alignment,
                      t: Float, k: Int, upper: Boolean = true, shadow: Boolean = false, spacing: Float = 0f): Float {
        if (text.isBlank()) return top
        val str0 = if (upper) text.uppercase() else text
        tp.reset(); tp.isAntiAlias = true; tp.typeface = face; tp.color = colour; tp.letterSpacing = spacing
        var sz = size; var lay: StaticLayout
        while (true) {
            tp.textSize = sz
            lay = StaticLayout.Builder.obtain(str0, 0, str0.length, tp, width.toInt().coerceAtLeast(10)).setAlignment(align).setMaxLines(maxLines).setEllipsize(TextUtils.TruncateAt.END).setLineSpacing(0f, 0.92f).build()
            val fits = lay.lineCount <= maxLines && (0 until lay.lineCount).none { lay.getEllipsisCount(it) > 0 }
            if (fits || sz < size * 0.55f) break
            sz *= 0.92f
        }
        val e = intro(t, k)
        if (shadow) tp.setShadowLayer(sz * 0.12f, 0f, sz * 0.06f, 0x99000000.toInt())
        c.save()
        when (d.text.anim) {
            "rise" -> { c.translate(left, top + (1 - e) * sz * 0.8f); tp.alpha = (e * Color.alpha(colour)).toInt() }
            "pop" -> { val sc = 0.6f + 0.4f * e + 0.12f * sin(e * PI.toFloat()); c.translate(left + width / 2, top + lay.height / 2f); c.scale(sc, sc); c.translate(-width / 2, -lay.height / 2f); tp.alpha = (min(1f, e * 1.6f) * Color.alpha(colour)).toInt() }
            "slide" -> { c.translate(left - (1 - e) * (left + width + 40), top) }
            "fade" -> { c.translate(left, top); tp.alpha = (e * Color.alpha(colour)).toInt() }
            "type" -> { c.translate(left, top); if (e < 1f) { val n = (str0.length * e).toInt(); val part = str0.take(n)
                lay = StaticLayout.Builder.obtain(part, 0, part.length, tp, width.toInt().coerceAtLeast(10)).setAlignment(align).setMaxLines(maxLines).setLineSpacing(0f, 0.92f).build() } }
            else -> c.translate(left, top)
        }
        lay.draw(c); c.restore(); tp.clearShadowLayer()
        return top + lay.height
    }

    private fun chip(c: Canvas, text: String, x: Float, y: Float, u: Float, t: Float, k: Int, centred: Boolean = false, outline: Boolean = false, colour: Int = ink) {
        if (text.isBlank()) return
        val e = intro(t, k)
        tp.reset(); tp.isAntiAlias = true; tp.typeface = typeface(); tp.textSize = 30 * u; tp.letterSpacing = 0.18f
        val s = text.uppercase(); val tw = tp.measureText(s); val pw = tw + 44 * u; val ph = 58 * u
        val left = if (centred) x - pw / 2 else x
        c.save(); c.translate(0f, -(1 - e) * 30 * u)
        r.set(left, y, left + pw, y + ph)
        if (outline) { stroke.reset(); stroke.isAntiAlias = true; stroke.style = Paint.Style.STROKE; stroke.color = colour; stroke.strokeWidth = 2 * u; stroke.alpha = (e * 200).toInt(); c.drawRoundRect(r, ph / 2, ph / 2, stroke); tp.color = colour }
        else { fill.reset(); fill.isAntiAlias = true; fill.color = 0xFF000000.toInt(); fill.alpha = (e * 120).toInt(); c.drawRoundRect(r, ph / 2, ph / 2, fill); tp.color = Color.WHITE }
        tp.alpha = (e * 255).toInt(); c.drawText(s, left + 22 * u, y + ph / 2 - (tp.descent() + tp.ascent()) / 2, tp); c.restore()
    }

    private fun button(c: Canvas, left: Float, top: Float, width: Float, height: Float, u: Float, t: Float, k: Int, outline: Boolean = false, outlineColour: Int = Color.WHITE,
                       fillColour: Int = brand, textColour: Int = if (isLight(brand)) 0xFF111827.toInt() else Color.WHITE) {
        val label = d.text.cta.ifBlank { "Buy now" }.uppercase()
        val e = intro(t, k); if (e <= 0f) return
        val pulse = 1f + 0.035f * sin(t * 4.2f) * e
        c.save(); c.translate(left + width / 2, top + height / 2 + (1 - e) * 40 * u); c.scale(pulse * (0.8f + 0.2f * e), pulse * (0.8f + 0.2f * e))
        if (!outline) drawSprite(c, 0f, height * 0.18f, width * 0.5f, Color.BLACK, 0.16f * e)
        r.set(-width / 2, -height / 2, width / 2, height / 2)
        if (!outline) { fill.reset(); fill.isAntiAlias = true; fill.color = fillColour; fill.alpha = (255 * e).toInt(); c.drawRoundRect(r, height / 2, height / 2, fill)
            fill.color = Color.WHITE; fill.alpha = (50 * e).toInt(); c.drawRoundRect(RectF(r.left + 6 * u, r.top + 6 * u, r.right - 6 * u, r.centerY()), height / 2, height / 2, fill) }
        else { stroke.reset(); stroke.isAntiAlias = true; stroke.style = Paint.Style.STROKE; stroke.color = outlineColour; stroke.strokeWidth = 3 * u; stroke.alpha = (255 * e).toInt(); c.drawRoundRect(r, height / 2, height / 2, stroke) }
        tp.reset(); tp.isAntiAlias = true; tp.typeface = Typeface.create("sans-serif-black", Typeface.NORMAL); tp.letterSpacing = 0.06f
        tp.color = if (outline) outlineColour else textColour; tp.alpha = (255 * e).toInt()
        tp.textSize = min(height * 0.38f, (width * 0.7f) / max(1f, label.length * 0.62f))
        val arrow = "  →"; val tw = tp.measureText(label + arrow)
        c.drawText(label + arrow, -tw / 2, -(tp.descent() + tp.ascent()) / 2, tp)
        c.restore()
    }

    private fun priceText(c: Canvas, x: Float, y: Float, u: Float, t: Float, k: Int, align: Layout.Alignment, colour: Int = Color.WHITE) {
        val p = d.text.price; if (p.isBlank()) return
        val e = intro(t, k)
        tp.reset(); tp.isAntiAlias = true; tp.typeface = Typeface.create("sans-serif-black", Typeface.NORMAL); tp.textSize = 84 * u; tp.color = colour; tp.alpha = (e * 255).toInt()
        val pw = tp.measureText(p); val px = if (align == Layout.Alignment.ALIGN_CENTER) x - pw / 2 else x
        c.drawText(p, px, y + (1 - e) * 30 * u, tp)
        if (d.text.oldPrice.isNotBlank()) {
            tp.textSize = 38 * u; tp.typeface = Typeface.create("sans-serif", Typeface.NORMAL); tp.alpha = (e * 180).toInt(); tp.isStrikeThruText = true
            c.drawText(d.text.oldPrice, px + pw + 18 * u, y + (1 - e) * 30 * u, tp); tp.isStrikeThruText = false
        }
    }

    private fun badge(c: Canvas, cx: Float, cy: Float, rad: Float, u: Float, t: Float) {
        val p = d.text.price; if (p.isBlank()) return
        val e = intro(t, 3); if (e <= 0f) return
        c.save(); c.translate(cx, cy); val sc = (0.4f + 0.6f * e) + 0.1f * sin(e * PI.toFloat()); c.scale(sc, sc); c.rotate(-8f + 3f * sin(t * 2))
        drawSprite(c, 0f, 0f, rad * 1.5f, Color.BLACK, 0.35f)
        fill.reset(); fill.isAntiAlias = true; fill.color = brand
        path.reset(); val spikes = 16
        for (i in 0 until spikes * 2) { val a0 = (i * PI / spikes).toFloat(); val rr = if (i % 2 == 0) rad else rad * 0.86f; if (i == 0) path.moveTo(cos(a0) * rr, sin(a0) * rr) else path.lineTo(cos(a0) * rr, sin(a0) * rr) }
        path.close(); c.drawPath(path, fill)
        val inkP = if (isLight(brand)) 0xFF111827.toInt() else Color.WHITE
        tp.reset(); tp.isAntiAlias = true; tp.typeface = Typeface.create("sans-serif-black", Typeface.NORMAL); tp.color = inkP
        tp.textSize = min(rad * 0.62f, rad * 1.5f / max(1f, p.length * 0.6f)); val pw = tp.measureText(p)
        val hasOld = d.text.oldPrice.isNotBlank()
        c.drawText(p, -pw / 2, (if (hasOld) rad * 0.28f else -(tp.descent() + tp.ascent()) / 2), tp)
        if (hasOld) { tp.textSize = rad * 0.26f; tp.typeface = Typeface.create("sans-serif", Typeface.BOLD); tp.isStrikeThruText = true; val ow = tp.measureText(d.text.oldPrice); c.drawText(d.text.oldPrice, -ow / 2, -rad * 0.28f, tp); tp.isStrikeThruText = false }
        c.restore()
    }

    private fun burst(c: Canvas, cx: Float, cy: Float, rad: Float, u: Float, t: Float) = badge(c, cx, cy, rad, u, t)

    /**
     * Supermarket price card: a tilted rounded card in the accent colour with a yellow rim; the currency and cents are
     * small and raised, the whole number large ("K 224 .99"). The old price, when set, sits above it struck through.
     */
    private fun priceCard(c: Canvas, left: Float, top: Float, width: Float, height: Float, u: Float, t: Float) {
        val p = d.text.price; if (p.isBlank()) return
        val e = intro(t, 3); if (e <= 0f) return
        val m = Regex("^\\s*([^\\d]*?)\\s*([\\d,]+)(?:\\.(\\d{1,2}))?\\s*$").find(p)
        val cur = m?.groupValues?.get(1)?.trim().orEmpty(); val whole = m?.groupValues?.get(2) ?: p; val cents = m?.groupValues?.get(3).orEmpty()
        val rim = if (isLight(brand)) 0xFFB3121F.toInt() else 0xFFFACC15.toInt()
        val inkP = if (isLight(brand)) 0xFF111827.toInt() else Color.WHITE
        c.save(); c.translate(left + width / 2, top + height / 2); val sc = 0.5f + 0.5f * e + 0.06f * sin(e * PI.toFloat()); c.scale(sc, sc); c.rotate(-4f + sin(t * 1.6f))
        drawSprite(c, 0f, height * 0.12f, width * 0.6f, Color.BLACK, 0.25f)
        val rad = height * 0.34f
        fill.reset(); fill.isAntiAlias = true; fill.color = rim; r.set(-width / 2, -height / 2, width / 2, height / 2); c.drawRoundRect(r, rad, rad, fill)
        fill.color = brand; val inset = height * 0.08f; r.set(-width / 2 + inset, -height / 2 + inset, width / 2 - inset, height / 2 - inset); c.drawRoundRect(r, rad * 0.8f, rad * 0.8f, fill)
        tp.reset(); tp.isAntiAlias = true; tp.color = inkP; tp.typeface = Typeface.create("sans-serif-black", Typeface.NORMAL)
        val inner = width - 2 * inset - height * 0.3f
        var big = height * 0.66f
        fun widths(): Triple<Float, Float, Float> { tp.textSize = big * 0.42f; val a = if (cur.isBlank()) 0f else tp.measureText(cur) + big * 0.05f; val cc = if (cents.isBlank()) 0f else tp.measureText(".$cents") + big * 0.04f; tp.textSize = big; return Triple(a, tp.measureText(whole), cc) }
        var (wc, ww, wd) = widths(); while (wc + ww + wd > inner && big > height * 0.25f) { big *= 0.92f; val n = widths(); wc = n.first; ww = n.second; wd = n.third }
        var x = -(wc + ww + wd) / 2; val base = big * 0.36f
        if (cur.isNotBlank()) { tp.textSize = big * 0.42f; c.drawText(cur, x, base - big * 0.32f, tp); x += wc }
        tp.textSize = big; c.drawText(whole, x, base, tp); x += ww + big * 0.04f
        if (cents.isNotBlank()) { tp.textSize = big * 0.42f; c.drawText(".$cents", x, base - big * 0.32f, tp) }
        if (d.text.oldPrice.isNotBlank()) {
            tp.textSize = height * 0.2f; tp.typeface = Typeface.create("sans-serif", Typeface.BOLD); tp.color = 0xFF374151.toInt(); tp.isStrikeThruText = true
            c.drawText(d.text.oldPrice, -width / 2 + inset, -height / 2 - height * 0.1f, tp); tp.isStrikeThruText = false
        }
        c.restore()
    }

    private fun ribbon(c: Canvas, text: String, W: Float, u: Float, t: Float) {
        val e = intro(t, 0)
        val d0 = 190 * u
        c.save(); c.translate(-(1 - e) * W * 0.5f, 0f); c.rotate(-45f, 0f, 0f)
        drawSprite(c, 0f, d0 + 30 * u, W * 0.3f, Color.BLACK, 0.25f)
        fill.reset(); fill.isAntiAlias = true; fill.color = 0xFFDC2626.toInt(); r.set(-W, d0 - 38 * u, W, d0 + 38 * u); c.drawRect(r, fill)
        tp.reset(); tp.isAntiAlias = true; tp.typeface = Typeface.create("sans-serif-black", Typeface.NORMAL); tp.color = Color.WHITE; tp.letterSpacing = 0.08f
        tp.textSize = 40 * u; while (tp.measureText(text) > d0 * 1.6f && tp.textSize > 18 * u) tp.textSize *= 0.92f
        c.drawText(text, -tp.measureText(text) / 2, d0 - (tp.descent() + tp.ascent()) / 2, tp); c.restore()
    }

    private fun details(c: Canvas, text: String, cx: Float, y: Float, u: Float, t: Float, colour: Int = ink) {
        if (text.isBlank()) return
        val e = intro(t, 5)
        tp.reset(); tp.isAntiAlias = true; tp.typeface = typeface(false); tp.color = colour; tp.alpha = (e * 220).toInt(); tp.letterSpacing = 0.08f
        val s = text.uppercase(); tp.textSize = 26 * u; while (tp.measureText(s) > cx * 1.8f && tp.textSize > 14 * u) tp.textSize *= 0.92f
        c.drawText(s, cx - tp.measureText(s) / 2, y, tp)
    }

    private fun scrimTop(c: Canvas, W: Float, h: Float) { fill.reset(); fill.shader = LinearGradient(0f, 0f, 0f, h, 0x8C000000.toInt(), 0x00000000, Shader.TileMode.CLAMP); c.drawRect(0f, 0f, W, h, fill); fill.shader = null }
    private fun scrimBottom(c: Canvas, W: Float, H: Float, h: Float) { fill.reset(); fill.shader = LinearGradient(0f, H - h, 0f, H, 0x00000000, 0xA6000000.toInt(), Shader.TileMode.CLAMP); c.drawRect(0f, H - h, W, H, fill); fill.shader = null }

    /* ------------------------------------------------------------------ end card */

    private fun endCard(c: Canvas, w: Int, h: Int, local: Float, u: Float) {
        val W = w.toFloat(); val H = h.toFloat()
        fill.reset(); fill.shader = RadialGradient(W / 2, H * 0.45f, hypot(W, H) * 0.7f, lighten(brand, 0.1f), darken(brand, 0.45f), Shader.TileMode.CLAMP); c.drawRect(0f, 0f, W, H, fill); fill.shader = null
        val txt = if (isLight(brand)) 0xFF111827.toInt() else Color.WHITE
        val src = a.sources.firstOrNull()
        val e = ease((local / 0.6f).coerceIn(0f, 1f))
        val img = src?.subject ?: src?.photo
        if (img != null) {
            val box = min(W, H) * 0.42f; val f = box / max(img.width, img.height); val pw = img.width * f; val ph = img.height * f
            c.save(); c.translate(W / 2, H * 0.4f); val s = 0.7f + 0.3f * e; c.scale(s, s); r.set(-pw / 2, -ph / 2, pw / 2, ph / 2)
            if (src?.subject == null) { path.reset(); path.addRoundRect(r, 24 * u, 24 * u, Path.Direction.CW); c.clipPath(path) }
            bmp.reset(); bmp.isFilterBitmap = true; bmp.alpha = (255 * e).toInt(); c.drawBitmap(img, null, r, bmp); c.restore()
        }
        tp.reset(); tp.isAntiAlias = true; tp.typeface = typeface(); tp.color = txt; tp.alpha = (255 * e).toInt()
        val head = (d.text.headline.ifBlank { d.text.brand }).uppercase()
        tp.textSize = 80 * u; while (tp.measureText(head) > W * 0.88f && tp.textSize > 30 * u) tp.textSize *= 0.92f
        c.drawText(head, W / 2 - tp.measureText(head) / 2, H * 0.12f + tp.textSize, tp)
        if (d.text.price.isNotBlank() && d.text.showPrice) { tp.typeface = Typeface.create("sans-serif-black", Typeface.NORMAL); tp.textSize = 110 * u
            c.drawText(d.text.price, W / 2 - tp.measureText(d.text.price) / 2, H * 0.72f, tp) }
        button(c, W * 0.15f, H * 0.78f, W * 0.7f, 116 * u, u, 10f, 0, fillColour = txt, textColour = brand)
        tp.reset(); tp.isAntiAlias = true; tp.typeface = Typeface.create("sans-serif-medium", Typeface.NORMAL); tp.color = txt; tp.alpha = (200 * e).toInt(); tp.textSize = 28 * u; tp.letterSpacing = 0.1f
        val foot = (if (d.text.brand.isNotBlank()) "${d.text.brand} · " else "") + "ON SELONACHIPA"
        c.drawText(foot.uppercase(), W / 2 - tp.measureText(foot.uppercase()) / 2, H - 50 * u, tp)
    }

    /* ------------------------------------------------------------------ helpers */

    companion object {
        private val CONFETTI = intArrayOf(0xFFF43F5E.toInt(), 0xFFFACC15.toInt(), 0xFF22C55E.toInt(), 0xFF3B82F6.toInt(), 0xFFA855F7.toInt(), 0xFFFFFFFF.toInt())
        private val BOKEH = intArrayOf(0xFFF472B6.toInt(), 0xFF60A5FA.toInt(), 0xFFFDE68A.toInt(), 0xFFA78BFA.toInt())
        fun rnd(i: Int, s: Int): Float { val v = sin(i * 12.9898 + s * 78.233) * 43758.5453; return (v - floor(v)).toFloat() }
        fun noise(x: Float, s: Int): Float { val i = floor(x).toInt(); val f = x - i; val a = rnd(i, s); val b = rnd(i + 1, s); val k = f * f * (3 - 2 * f); return a + (b - a) * k }
        fun ease(x: Float): Float { val p = x.coerceIn(0f, 1f); return if (p < 0.5f) 4 * p * p * p else 1 - (-2 * p + 2).pow(3) / 2 }
        fun col(hex: String): Int = runCatching { Color.parseColor(if (hex.startsWith("#")) hex else "#$hex") }.getOrDefault(0xFFB3121F.toInt())
        fun isLight(c: Int): Boolean = (0.299 * Color.red(c) + 0.587 * Color.green(c) + 0.114 * Color.blue(c)) > 170
        fun lighten(c: Int, k: Float) = blend(c, Color.WHITE, k)
        fun darken(c: Int, k: Float) = blend(c, Color.BLACK, k)
        fun blend(a: Int, b: Int, k: Float): Int { val q = k.coerceIn(0f, 1f)
            return Color.argb(255, (Color.red(a) + (Color.red(b) - Color.red(a)) * q).toInt(), (Color.green(a) + (Color.green(b) - Color.green(a)) * q).toInt(), (Color.blue(a) + (Color.blue(b) - Color.blue(a)) * q).toInt()) }
        fun softSprite(): Bitmap {
            val s = 96; val b = Bitmap.createBitmap(s, s, Bitmap.Config.ARGB_8888)
            val p = Paint(Paint.ANTI_ALIAS_FLAG).apply { shader = RadialGradient(s / 2f, s / 2f, s / 2f, intArrayOf(Color.WHITE, 0x99FFFFFF.toInt(), 0x00FFFFFF), floatArrayOf(0f, 0.35f, 1f), Shader.TileMode.CLAMP) }
            Canvas(b).drawCircle(s / 2f, s / 2f, s / 2f, p); return b
        }
        fun look(id: String): ColorFilter? {
            val cm = ColorMatrix()
            fun sat(v: Float) = ColorMatrix().apply { setSaturation(v) }
            fun contrast(v: Float, bright: Float = 0f) = ColorMatrix(floatArrayOf(v, 0f, 0f, 0f, 128 * (1 - v) + bright, 0f, v, 0f, 0f, 128 * (1 - v) + bright, 0f, 0f, v, 0f, 128 * (1 - v) + bright, 0f, 0f, 0f, 1f, 0f))
            fun scale(r: Float, g: Float, b: Float) = ColorMatrix().apply { setScale(r, g, b, 1f) }
            when (id) {
                "natural" -> cm.postConcat(sat(1.05f))
                "vivid" -> { cm.postConcat(sat(1.35f)); cm.postConcat(contrast(1.08f)) }
                "warm" -> { cm.postConcat(scale(1.08f, 1.0f, 0.88f)); cm.postConcat(sat(1.12f)) }
                "cool" -> { cm.postConcat(scale(0.92f, 1.0f, 1.08f)); cm.postConcat(sat(1.05f)) }
                "cinematic" -> { cm.postConcat(scale(1.04f, 0.98f, 1.06f)); cm.postConcat(contrast(1.14f, -6f)); cm.postConcat(sat(1.1f)) }
                "moody" -> { cm.postConcat(contrast(1.2f, -18f)); cm.postConcat(sat(0.85f)) }
                "bright" -> cm.postConcat(contrast(0.96f, 16f))
                "vintage" -> { cm.postConcat(sat(0.6f)); cm.postConcat(scale(1.08f, 1.0f, 0.82f)); cm.postConcat(contrast(1.05f, 6f)) }
                "bw" -> { cm.postConcat(sat(0f)); cm.postConcat(contrast(1.15f)) }
                else -> return null
            }
            return ColorMatrixColorFilter(cm)
        }
    }
}

/**
 * How a photo is placed in an advert frame (pure, unit-tested). The product photo is always shown whole: fitted
 * inside a 6% margin, never cropped or stretched, never enlarged past 1.0× of the fitted size plus the small room left
 * by the margin, and the drift is limited to that room.
 */
object Framing {
    const val MARGIN = 0.06f
    data class Box(val left: Float, val top: Float, val right: Float, val bottom: Float) { val width get() = right - left; val height get() = bottom - top }

    /** Largest scale at which a pw×ph product still fits inside the w×h frame (with a 1% edge). */
    fun maxScale(pw: Float, ph: Float, w: Int, h: Int): Float = min(w * 0.98f / max(1f, pw), h * 0.98f / max(1f, ph))

    fun contain(srcW: Int, srcH: Int, w: Int, h: Int, scale: Float = 1f, dx: Float = 0f, dy: Float = 0f): Box {
        val fit = min(w * (1 - 2 * MARGIN) / max(1, srcW), h * (1 - 2 * MARGIN) / max(1, srcH))
        val k = scale.coerceIn(0.9f, maxScale(srcW * fit, srcH * fit, w, h))
        val bw = srcW * fit * k; val bh = srcH * fit * k
        val rx = max(0f, (w - bw) / 2 - w * 0.01f); val ry = max(0f, (h - bh) / 2 - h * 0.01f)
        val cx = w / 2f + dx.coerceIn(-rx, rx); val cy = h / 2f + dy.coerceIn(-ry, ry)
        return Box(cx - bw / 2, cy - bh / 2, cx + bw / 2, cy + bh / 2)
    }
}
