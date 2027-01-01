package selo.Nachipa01.ui

import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.unit.dp
import com.github.takahirom.roborazzi.captureRoboImage
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.theme.Selo

/** The logo and the opening animation. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w360dp-h780dp-xxhdpi")
class BrandLogoTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

    @Test fun every_letter_has_a_shape_inside_the_logo() {
        assertEquals("SeloNachipa".length, WordmarkArt.letters.size)
        WordmarkArt.letters.map { it.getBounds() }.also { b ->
            b.forEach { assertTrue("$it", it.left >= -1f && it.top >= -1f && it.right <= WordmarkArt.WIDTH + 1f && it.bottom <= WordmarkArt.HEIGHT + 1f && it.width > 50f) }
            assertEquals(b.map { it.left }.sorted(), b.map { it.left })
        }
    }

    @Test fun the_opening_screen_plays_once_then_gives_way_to_the_app() {
        rule.mainClock.autoAdvance = false
        var done = 0
        rule.setContent { var on by remember { mutableStateOf(true) }; Box(Modifier.fillMaxSize().background(Color.White)) { if (on) SplashScreen { done++; on = false } } }
        rule.mainClock.advanceTimeBy(1_000)
        rule.onNodeWithContentDescription("SeloNachipa").assertIsDisplayed(); assertEquals(0, done)
        rule.mainClock.advanceTimeBy(1_600)
        rule.onNodeWithContentDescription("SeloNachipa").assertDoesNotExist(); assertEquals(1, done)
    }

    @Test fun shots() {
        var ms by mutableFloatStateOf(0f)
        rule.setContent { Box(Modifier.fillMaxSize().background(Color.White)) { SplashFrame { ms } } }
        listOf(150, 400, 700, 1050, 1250, 1400, 1650, 1900).forEach { ms = it.toFloat(); rule.waitForIdle(); rule.onRoot().captureRoboImage("build/outputs/roborazzi/LOGO-splash-%04d.png".format(it)) }
    }

    @Test fun both_versions() {
        rule.setContent { Column { Box(Modifier.background(Selo.Red).padding(20.dp)) { Wordmark(onRed = true, height = 30.dp) }; Box(Modifier.background(Color.White).padding(20.dp)) { Wordmark(onRed = false, height = 30.dp) } } }
        rule.onRoot().captureRoboImage("build/outputs/roborazzi/LOGO-both.png")
    }
}
