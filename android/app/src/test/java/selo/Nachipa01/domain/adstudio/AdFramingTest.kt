package selo.Nachipa01.domain.adstudio

import android.graphics.*
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File
import java.io.FileOutputStream

/**
 * The photo in an advert is shown whole: never cropped or zoomed past the frame, whatever its shape and whatever the
 * camera move. (Before the fix, a landscape photo in a 9:16 advert showed only its middle third.)
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35])
class AdFramingTest {
    @Test fun containKeepsTheWholePhotoInsideTheFrame() {
        for ((sw, sh) in listOf(1600 to 900, 900 to 1600, 1000 to 1000, 4000 to 600)) for ((w, h) in listOf(720 to 1280, 1080 to 1080, 1280 to 720)) {
            for (s in listOf(0.9f, 1f, 1.1f, 1.45f)) for (d in listOf(-300f, 0f, 300f)) {
                val b = Framing.contain(sw, sh, w, h, s, d, d)
                assertTrue("inside $sw×$sh in $w×$h s=$s d=$d: $b", b.left >= -0.5f && b.top >= -0.5f && b.right <= w + 0.5f && b.bottom <= h + 0.5f)
                assertEquals("aspect kept", sw.toFloat() / sh, b.width / b.height, 0.01f)
            }
        }
    }

    /** A landscape "photo" with a red left edge and a blue right edge: both edges must be visible in every frame. */
    @Test fun landscapePhotoInAVerticalAdvertIsShownWhole() {
        val photo = Bitmap.createBitmap(1600, 900, Bitmap.Config.ARGB_8888)
        Canvas(photo).apply { drawColor(0xFFE5E7EB.toInt()); val p = Paint(); p.color = Color.RED; drawRect(0f, 0f, 120f, 900f, p); p.color = Color.BLUE; drawRect(1480f, 0f, 1600f, 900f, p)
            p.color = 0xFF111827.toInt(); drawRect(500f, 250f, 1100f, 650f, p) }
        val base = SeloAiDirector.design("Electronics", "Wide TV stand", "", "K900", 0.0, "Shop", 1, "")
        val sheet = Bitmap.createBitmap(4 * 180, 320, Bitmap.Config.ARGB_8888); val sc = Canvas(sheet)
        for ((i, cam) in listOf("dolly_in", "push_in", "orbit", "pan_left").withIndex()) {
            val d = base.copy(scene = "original", effects = emptyList(), shots = listOf(AdShot(0).copy(camera = cam)))
            val r = AdRenderer(d, AdAssets(listOf(photo), listOf(null)))
            for (t in listOf(0.2f, 1.5f, 2.8f)) {
                val b = Bitmap.createBitmap(360, 640, Bitmap.Config.ARGB_8888); r.draw(Canvas(b), 360, 640, t)
                val px = IntArray(360 * 640); b.getPixels(px, 0, 360, 0, 0, 360, 640)
                fun has(test: (Int) -> Boolean) = px.any(test)
                assertTrue("$cam t=$t: red edge visible", has { Color.red(it) > 170 && Color.green(it) < 80 && Color.blue(it) < 80 })
                assertTrue("$cam t=$t: blue edge visible", has { Color.blue(it) > 170 && Color.red(it) < 80 && Color.green(it) < 80 })
                if (t == 1.5f) sc.drawBitmap(Bitmap.createScaledBitmap(b, 180, 320, true), (i * 180).toFloat(), 0f, null)
            }
        }
        File("build/outputs/adstudio").mkdirs()
        FileOutputStream("build/outputs/adstudio/framing-landscape.png").use { sheet.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}
