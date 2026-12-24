package selo.Nachipa01.ui

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertTrue
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import selo.Nachipa01.ui.maps.Icons
import selo.Nachipa01.ui.maps.PinKind
import java.io.File

/** The green trip-time marker draws, sized to its text; saved over a sample green route for a visual check. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "xxhdpi")
class TripMarkerTest {
    @Test fun tripTimeMarker() {
        val ctx = ApplicationProvider.getApplicationContext<android.content.Context>()
        val m = Icons.bitmap(ctx, PinKind.TRIP, "33 min|6.2 km")
        assertTrue(m.width > 0 && m.height > 0)
        assertTrue(Icons.bitmap(ctx, PinKind.TRIP, "1 h 5 min|24.0 km").width > m.width) // grows with the text
        val out = Bitmap.createBitmap(900, 520, Bitmap.Config.ARGB_8888); val c = Canvas(out)
        c.drawColor(0xFFEDEFEA.toInt())
        val p = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeCap = Paint.Cap.ROUND; strokeJoin = Paint.Join.ROUND }
        val pts = floatArrayOf(90f, 430f, 300f, 360f, 450f, 260f, 640f, 200f, 810f, 90f)
        val path = android.graphics.Path().apply { moveTo(pts[0], pts[1]); for (i in 2 until pts.size step 2) lineTo(pts[i], pts[i + 1]) }
        p.color = 0xFFFFFFFF.toInt(); p.strokeWidth = 30f; c.drawPath(path, p)
        p.color = 0xFF5CBF6A.toInt(); p.strokeWidth = 18f; c.drawPath(path, p)
        val ring = Icons.bitmap(ctx, PinKind.RING, null)
        c.drawBitmap(ring, 90f - ring.width / 2, 430f - ring.height / 2, null); c.drawBitmap(ring, 810f - ring.width / 2, 90f - ring.height / 2, null)
        c.drawBitmap(m, 450f - m.width / 2, 260f - m.height, null)
        File("build/outputs/roborazzi").mkdirs()
        File("build/outputs/roborazzi/TM1-trip-marker.png").outputStream().use { out.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}
