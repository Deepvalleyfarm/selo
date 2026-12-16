package selo.Nachipa01.domain.adstudio

import android.graphics.*
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File
import java.io.FileOutputStream

/** Selo AI Ad Studio: design rules, timeline, saved designs, and real rendered frames (written to build/outputs/adstudio). */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35])
class AdStudioTest {
    /** A product cut-out (transparent background) drawn for the test: a drink cup with a straw. */
    private fun product(): Pair<Bitmap, Bitmap> {
        val w = 600; val h = 760
        val cut = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888); val c = Canvas(cut)
        val p = Paint(Paint.ANTI_ALIAS_FLAG)
        val cup = Path().apply { moveTo(150f, 220f); lineTo(450f, 220f); lineTo(410f, 700f); lineTo(190f, 700f); close() }
        p.shader = LinearGradient(150f, 0f, 450f, 0f, intArrayOf(0xFFF9A8D4.toInt(), 0xFFFFFFFF.toInt(), 0xFFEC4899.toInt()), null, Shader.TileMode.CLAMP); c.drawPath(cup, p)
        p.shader = null; p.color = 0xFF7C3AED.toInt(); c.drawOval(RectF(140f, 160f, 460f, 280f), p)
        p.color = 0xFFF472B6.toInt(); c.drawCircle(300f, 170f, 110f, p); p.color = 0xFFFFFFFF.toInt(); c.drawCircle(260f, 140f, 30f, p)
        p.color = 0xFF2563EB.toInt(); p.strokeWidth = 22f; c.drawLine(330f, 160f, 470f, 20f, p)
        val photo = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888); Canvas(photo).apply { drawColor(0xFF9CA3AF.toInt()); drawBitmap(cut, 0f, 0f, null) }
        return photo to cut
    }

    private fun frames(name: String, d: AdDesign, a: AdAssets, times: List<Float>) {
        val (w, h) = d.size(640)
        val sheet = Bitmap.createBitmap(w / 2 * times.size, h / 2, Bitmap.Config.ARGB_8888); val sc = Canvas(sheet)
        val r = AdRenderer(d, a)
        times.forEachIndexed { i, t ->
            val b = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888); r.draw(Canvas(b), w, h, t)
            sc.drawBitmap(Bitmap.createScaledBitmap(b, w / 2, h / 2, true), (i * w / 2).toFloat(), 0f, null)
        }
        File("build/outputs/adstudio").mkdirs()
        FileOutputStream("build/outputs/adstudio/$name.png").use { sheet.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }

    @Test fun seloAiPicksStylesByProduct() {
        assertEquals("frosty", SeloAiDirector.styles("Fast food", "Fresh Blue Berry Ice cream").first().id)
        assertEquals("fiery", SeloAiDirector.styles("Fast food", "Crispy chicken").first().id)
        assertEquals("neon", SeloAiDirector.styles("Electronics", "Bluetooth speaker").first().id)
        val d = SeloAiDirector.design("Fast food", "Fresh Blue Berry Ice cream", "Creamy blueberry ice cream. Made today.", "K19", 5.0, "Mama Bupe's", 2, "Kabwata Market")
        assertEquals("Blue Berry Ice", d.text.headline)
        assertEquals("K20", d.text.oldPrice); assertEquals("-5%", d.text.offer)
        assertEquals(2, d.shots.size)
    }

    @Test fun timelineAndTransitions() {
        val d = AdDesign(shots = listOf(AdShot(0, seconds = 3f), AdShot(1, seconds = 3f)), endCard = true)
        assertEquals(8.2f, d.totalSeconds, 0.01f)
        assertEquals(0, d.at(1f).shot); assertEquals(0f, d.at(1f).transition, 0.001f)
        assertTrue(d.at(2.8f).transition > 0f); assertEquals(1, d.at(2.8f).next)
        assertEquals(1, d.at(4f).shot); assertEquals(-1, d.at(7f).shot)
        assertEquals(-1, d.at(5.9f).next)
    }

    @Test fun designsSaveAndReopen() {
        val d = SeloAiDirector.design("Beauty", "Shea butter lotion", "", "K85", 0.0, "Glow", 3, "")
        val back = AdDesign.fromJson(JSONObject(d.toJson().toString()))
        assertEquals(d, back)
    }

    @Test fun carAndPropertyTemplatesOfferedOnAnyListing() {
        val (photo, cut) = product()
        val a = AdAssets(listOf(photo), listOf(cut))
        val base = SeloAiDirector.design("Fresh produce", "Tomatoes 5 kg", "Firm red tomatoes.", "K80", 0.0, "Mama Bupe's", 1, "Soweto Market")
        val cars = SeloAiDirector.styles("Vehicles", "Tomatoes 5 kg")
        val homes = SeloAiDirector.styles("Real estate", "Tomatoes 5 kg")
        assertTrue("car templates", cars.size >= 15)
        assertTrue("property templates", homes.size >= 10)
        for (s in cars + homes) {
            assertTrue("${s.id} headline", !s.headline.isNullOrBlank())
            for (t in listOfNotNull(s.headline, s.description, s.details)) assertTrue("${s.id}: $t", !t.contains('{'))
            AdRenderer(SeloAiDirector.restyle(base, s), a).draw(Canvas(Bitmap.createBitmap(180, 320, Bitmap.Config.ARGB_8888)), 180, 320, 1.3f)
        }
    }

    @Test fun rendersCommercialFrames() {
        val (photo, cut) = product()
        val a = AdAssets(listOf(photo, photo), listOf(cut, cut))
        assertTrue(a.hasCutout)
        val base = SeloAiDirector.design("Fast food", "Fresh Blue Berry Ice cream", "Creamy blueberry ice cream, made fresh today.", "K19", 5.0, "Mama Bupe's", 2, "Kabwata Market, Lusaka")
        val times = listOf(0.3f, 1.6f, 3.4f, 5f, 7.5f)
        for (s in SeloAiDirector.styles("Fast food", "ice cream") + SeloAiDirector.styles("Fast food", "chicken") + SeloAiDirector.styles("Electronics", "") + SeloAiDirector.styles("Beauty", "")) {
            frames("style-${s.id}", SeloAiDirector.restyle(base, s), a, times)
        }
        for (layout in AdCatalogue.LAYOUTS) frames("layout-${layout.id}", base.copy(text = base.text.copy(layout = layout.id)), a, listOf(1.8f))
        for (asp in listOf("1:1", "16:9")) frames("aspect-${asp.replace(":", "x")}", base.copy(aspect = asp), a, listOf(1.8f))
        // every effect, scene and transition draws without error
        for (e in AdCatalogue.EFFECTS) AdRenderer(base.copy(effects = listOf(e.id)), a).draw(Canvas(Bitmap.createBitmap(180, 320, Bitmap.Config.ARGB_8888)), 180, 320, 1.3f)
        for (sc in AdCatalogue.SCENES) AdRenderer(base.copy(scene = sc.id), a).draw(Canvas(Bitmap.createBitmap(180, 320, Bitmap.Config.ARGB_8888)), 180, 320, 1.3f)
        for (tr in AdCatalogue.TRANSITIONS) AdRenderer(base.copy(transition = tr.id), a).draw(Canvas(Bitmap.createBitmap(180, 320, Bitmap.Config.ARGB_8888)), 180, 320, base.shots[0].seconds - 0.25f)
        for (l in AdCatalogue.LOOKS) for (f in AdCatalogue.FONTS) for (an in AdCatalogue.TEXT_ANIMS) AdRenderer(base.copy(look = l.id, text = base.text.copy(font = f.id, anim = an.id)), a)
            .draw(Canvas(Bitmap.createBitmap(90, 160, Bitmap.Config.ARGB_8888)), 90, 160, 0.6f)
        // no cut-out: framed photo card
        frames("no-cutout", base, AdAssets(listOf(photo), listOf(null)), listOf(1.8f))
        // full frame sequence for a sample video (only when asked: -Dadstudio.frames=dir)
        System.getProperty("adstudio.frames")?.let { dir ->
            for ((tag, st) in listOf("fiery" to SeloAiDirector.styles("Fast food", "chicken")[0], "frosty" to SeloAiDirector.styles("Fast food", "ice cream")[0])) {
                val dd = SeloAiDirector.restyle(base, st); val (w, h) = dd.size(720); val rr = AdRenderer(dd, a); File("$dir/$tag").mkdirs()
                for (f in 0 until (dd.totalSeconds * 30).toInt()) { val b = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888); rr.draw(Canvas(b), w, h, f / 30f)
                    FileOutputStream("$dir/$tag/%04d.png".format(f)).use { b.compress(Bitmap.CompressFormat.PNG, 90, it) } }
            }
        }
        // a real photo, if provided locally
        System.getProperty("adstudio.photo")?.let { p -> BitmapFactory.decodeFile(p)?.let { b -> frames("real-photo", base.copy(scene = "original"), AdAssets(listOf(b), listOf(null)), listOf(0.5f, 2.5f)) } }
    }
}
