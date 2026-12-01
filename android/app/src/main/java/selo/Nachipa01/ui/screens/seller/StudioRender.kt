package selo.Nachipa01.ui.screens.seller

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Typeface
import android.util.Pair
import androidx.media3.common.Effect
import androidx.media3.common.OverlaySettings
import androidx.media3.common.util.UnstableApi
import androidx.media3.effect.BitmapOverlay
import androidx.media3.effect.Brightness
import androidx.media3.effect.Contrast
import androidx.media3.effect.HslAdjustment
import androidx.media3.effect.MatrixTransformation
import androidx.media3.effect.OverlayEffect
import androidx.media3.effect.RgbAdjustment
import androidx.media3.effect.RgbFilter
import androidx.media3.effect.RgbMatrix
import androidx.media3.effect.TextureOverlay
import selo.Nachipa01.domain.StudioEffects
import selo.Nachipa01.domain.StudioEffects.Look
import selo.Nachipa01.domain.StudioEffects.Overlays
import selo.Nachipa01.domain.StudioEffects.Transition

/** Turns the pure [StudioEffects] presets into Media3 effects, used both by the ExoPlayer preview and the export. */
@UnstableApi
object StudioRender {

    fun look(l: Look): List<Effect> {
        if (l.isNone) return emptyList()
        val out = mutableListOf<Effect>()
        if (l.grayscale) out += RgbFilter.createGrayscaleFilter()
        if (l.r != 1f || l.g != 1f || l.b != 1f) out += RgbAdjustment.Builder().setRedScale(l.r).setGreenScale(l.g).setBlueScale(l.b).build()
        if (l.saturation != 0f || l.hue != 0f) out += HslAdjustment.Builder().adjustSaturation(l.saturation).adjustHue(l.hue).build()
        if (l.contrast != 0f) out += Contrast(l.contrast)
        if (l.brightness != 0f) out += Brightness(l.brightness)
        return out
    }

    /** A fresh instance per clip: the effect times itself from the clip's first frame. */
    fun transition(t: Transition): List<Effect> = when (t) {
        Transition.NONE -> emptyList()
        Transition.FADE -> listOf(FadeIn())
        Transition.ZOOM -> listOf(ZoomIn())
    }

    private class Clock { private var first = Long.MIN_VALUE
        fun ms(us: Long): Long { if (first == Long.MIN_VALUE || us < first) first = us; return (us - first) / 1000 } }

    private class FadeIn : RgbMatrix {
        private val clock = Clock()
        override fun getMatrix(presentationTimeUs: Long, useHdr: Boolean): FloatArray {
            val f = StudioEffects.fadeIn(clock.ms(presentationTimeUs))
            return floatArrayOf(f, 0f, 0f, 0f, 0f, f, 0f, 0f, 0f, 0f, f, 0f, 0f, 0f, 0f, 1f)
        }
    }

    private class ZoomIn : MatrixTransformation {
        private val clock = Clock()
        override fun getMatrix(presentationTimeUs: Long): Matrix = Matrix().apply { val s = StudioEffects.zoomIn(clock.ms(presentationTimeUs)); setScale(s, s) }
    }

    /** Price tag bottom-left, badge top-right, seller name top-left, stickers down the right edge — each pops in on its own beat. */
    fun overlays(o: Overlays): List<Effect> {
        if (o.isEmpty) return emptyList()
        val list = mutableListOf<TextureOverlay>()
        o.price?.let { list += Animated(pill(it, 0xFFC8102E.toInt(), 0xFFFFFFFF.toInt(), 92f), StudioEffects.PRICE_AT_MS, -.92f, -.78f, -1f, -1f) }
        StudioEffects.badgeText(o.badge, o.pct)?.let { list += Animated(pill(it, 0xFFFFD35C.toInt(), 0xFF111111.toInt(), 64f), StudioEffects.BADGE_AT_MS, .92f, .86f, 1f, 1f) }
        o.sellerName?.takeIf { it.isNotBlank() }?.let { list += Animated(pill(it.take(28), 0xCC000000.toInt(), 0xFFFFFFFF.toInt(), 46f), StudioEffects.NAME_AT_MS, -.92f, .86f, -1f, 1f) }
        o.stickers.take(StudioEffects.MAX_STICKERS).forEachIndexed { i, s ->
            list += Animated(emoji(s), StudioEffects.STICKER_AT_MS + i * StudioEffects.STICKER_GAP_MS, .88f, .35f - i * .22f, 1f, 0f)
        }
        return listOf(OverlayEffect(list))
    }

    private class Animated(private val bmp: Bitmap, private val startMs: Long, private val bx: Float, private val by: Float,
                           private val ox: Float, private val oy: Float) : BitmapOverlay() {
        private val clock = Clock()
        override fun getBitmap(presentationTimeUs: Long): Bitmap = bmp
        override fun getOverlaySettings(presentationTimeUs: Long): OverlaySettings {
            val t = clock.ms(presentationTimeUs)
            val s = StudioEffects.popScale(t, startMs).coerceAtLeast(.001f); val a = StudioEffects.popAlpha(t, startMs)
            return object : OverlaySettings {
                override fun getAlphaScale() = a
                override fun getScale(): Pair<Float, Float> = Pair.create(s, s)
                override fun getBackgroundFrameAnchor(): Pair<Float, Float> = Pair.create(bx, by)
                override fun getOverlayFrameAnchor(): Pair<Float, Float> = Pair.create(ox, oy)
            }
        }
    }

    /** Rounded label sized for a 1080×1920 frame. */
    fun pill(text: String, bg: Int, fg: Int, size: Float): Bitmap {
        val p = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = fg; textSize = size; typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD) }
        val padX = size * .55f; val padY = size * .32f
        val w = (p.measureText(text) + padX * 2).toInt().coerceAtLeast(1); val h = (size + padY * 2).toInt()
        return Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888).also { b ->
            val c = Canvas(b)
            c.drawRoundRect(RectF(0f, 0f, w.toFloat(), h.toFloat()), h / 2f, h / 2f, Paint(Paint.ANTI_ALIAS_FLAG).apply { color = bg })
            c.drawText(text, padX, h / 2f - (p.descent() + p.ascent()) / 2, p)
        }
    }

    private fun emoji(s: String): Bitmap {
        val p = Paint(Paint.ANTI_ALIAS_FLAG).apply { textSize = 120f }
        val w = (p.measureText(s) + 16).toInt().coerceAtLeast(1); val h = 150
        return Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888).also { Canvas(it).drawText(s, 8f, h / 2f - (p.descent() + p.ascent()) / 2, p) }
    }
}
