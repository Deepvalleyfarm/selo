package selo.Nachipa01.ui

import android.graphics.*
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.isDialog
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import com.github.takahirom.roborazzi.captureRoboImage
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import selo.Nachipa01.data.repo.DemoBackend
import selo.Nachipa01.ui.components.CompareScreen
import selo.Nachipa01.ui.components.GalleryItem
import selo.Nachipa01.ui.components.MediaViewer
import selo.Nachipa01.ui.theme.SeloTheme
import java.io.File

/** Full-screen gallery (whole photo, counter, arrows, thumbnails) and the seller's compare screen, with real image files. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w400dp-h860dp-xxhdpi")
class MediaViewerShot {
    @get:Rule val rule = createComposeRule()

    private fun photo(name: String, w: Int, h: Int, bg: Int): String {
        val b = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
        Canvas(b).apply { drawColor(bg); val p = Paint(); p.color = Color.RED; drawRect(0f, 0f, w * 0.06f, h.toFloat(), p); p.color = Color.BLUE; drawRect(w * 0.94f, 0f, w.toFloat(), h.toFloat(), p)
            p.color = Color.BLACK; drawRect(w * 0.3f, h * 0.3f, w * 0.7f, h * 0.7f, p) }
        val f = File(ApplicationProvider.getApplicationContext<android.content.Context>().cacheDir, "$name.png"); f.outputStream().use { b.compress(Bitmap.CompressFormat.PNG, 100, it) }
        return "file://${f.absolutePath}"
    }

    @Test fun galleryShowsWholePhotoWithCounterAndArrows() {
        val s = AppState(DemoBackend())
        val items = listOf(GalleryItem(photo("land", 1600, 900, Color.LTGRAY)), GalleryItem(photo("port", 900, 1600, Color.WHITE)), GalleryItem(photo("sq", 1000, 1000, Color.YELLOW)))
        rule.setContent { SeloTheme { CompositionLocalProvider(LocalAppState provides s) { MediaViewer(items, 0, "Wide TV stand") {} } } }
        rule.mainClock.advanceTimeBy(1500); rule.waitForIdle()
        rule.onNodeWithText("1 / 3").assertExists()
        rule.onNodeWithText("Pinch or double-tap to zoom").assertExists()
        rule.onNode(isDialog()).captureRoboImage("build/outputs/roborazzi/MV1-gallery-landscape.png")
        rule.onNodeWithContentDescription("Next").performClick()
        rule.mainClock.advanceTimeBy(1500); rule.waitForIdle()
        rule.onNodeWithText("2 / 3").assertExists()
        rule.onNode(isDialog()).captureRoboImage("build/outputs/roborazzi/MV2-gallery-portrait.png")
    }

    @Test fun compareShowsBeforeAfterQualityAndBuyerPreview() {
        val s = AppState(DemoBackend())
        var used = false
        val o = photo("orig", 1200, 1600, Color.GRAY); val e = photo("enh", 1200, 1600, Color.WHITE)
        rule.setContent { SeloTheme { CompositionLocalProvider(LocalAppState provides s) { CompareScreen(o, e, "Linen shirt", "K 250.00", {}, onUse = { used = true }, onRestore = {}) } } }
        rule.mainClock.advanceTimeBy(2000); rule.waitForIdle()
        rule.onNodeWithText("ORIGINAL").assertExists(); rule.onNodeWithText("ENHANCED").assertExists()
        rule.onNode(isDialog()).captureRoboImage("build/outputs/roborazzi/MV3-compare.png")
        rule.onNodeWithText("As buyers see it").performClick()
        rule.mainClock.advanceTimeBy(1500); rule.waitForIdle()
        rule.onNodeWithText("Product card").assertExists()
        rule.onNode(isDialog()).captureRoboImage("build/outputs/roborazzi/MV4-buyer-preview.png")
        rule.onNodeWithText("Use enhanced photo", ignoreCase = true).performClick()
        assertTrue(used)
        assertTrue(rule.onAllNodesWithText("Restore my original", ignoreCase = true).fetchSemanticsNodes().isNotEmpty())
    }
}
