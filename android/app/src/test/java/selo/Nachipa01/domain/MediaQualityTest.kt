package selo.Nachipa01.domain

import android.graphics.*
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import selo.Nachipa01.data.repo.MediaPrep

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35])
class MediaQualityTest {
    @Test fun levelsBySizeAndShape() {
        assertEquals(MediaQuality.Level.HIGH, MediaQuality.assess(2560, 1440).level)
        assertEquals("Landscape", MediaQuality.assess(2560, 1440).orientation)
        assertEquals("Portrait", MediaQuality.assess(1080, 1920).orientation)
        assertEquals("Square", MediaQuality.assess(1200, 1200).orientation)
        assertEquals(MediaQuality.Level.GOOD, MediaQuality.assess(1080, 1080).level)
        assertEquals(MediaQuality.Level.FAIR, MediaQuality.assess(800, 600).level)
        val low = MediaQuality.assess(480, 360); assertEquals(MediaQuality.Level.LOW, low.level); assertNotNull(low.note)
        assertEquals(MediaQuality.Level.GOOD, MediaQuality.assess(2000, 1500, sharpness = 5.0).level) // blurry lowers the grade
        assertTrue(MediaQuality.enlarged(MediaQuality.assess(800, 600), MediaQuality.assess(1600, 1200)))
    }

    @Test fun sharpnessTellsCrispFromBlurry() {
        val crisp = Bitmap.createBitmap(800, 800, Bitmap.Config.ARGB_8888)
        Canvas(crisp).apply { drawColor(Color.WHITE); val p = Paint(); p.color = Color.BLACK; for (i in 0 until 800 step 16) drawRect(i.toFloat(), 0f, i + 8f, 800f, p) }
        val soft = Bitmap.createScaledBitmap(Bitmap.createScaledBitmap(crisp, 12, 12, true), 800, 800, true)
        val sc = MediaPrep.sharpness(crisp); val ss = MediaPrep.sharpness(soft)
        assertTrue("crisp $sc should pass", sc >= MediaQuality.SOFT)
        assertTrue("soft $ss should be flagged", ss < MediaQuality.SOFT)
    }

    @Test fun zoomedPhotoCannotBeDraggedOffScreen() {
        MediaQuality.clampPan(1f, 300f, -300f, 1000f, 2000f).let { assertEquals(0f, it.first, 0f); assertEquals(0f, it.second, 0f) }
        assertEquals(500f to -1000f, MediaQuality.clampPan(2f, 9999f, -9999f, 1000f, 2000f))
    }
}
