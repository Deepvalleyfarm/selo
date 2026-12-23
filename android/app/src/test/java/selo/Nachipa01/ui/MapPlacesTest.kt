package selo.Nachipa01.ui

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.test.core.app.ApplicationProvider
import com.github.takahirom.roborazzi.captureRoboImage
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import selo.Nachipa01.data.model.Role
import selo.Nachipa01.data.repo.DemoBackend
import selo.Nachipa01.data.repo.DemoData
import selo.Nachipa01.ui.maps.Icons
import selo.Nachipa01.ui.maps.PinKind
import selo.Nachipa01.ui.maps.PlaceStyle
import selo.Nachipa01.ui.screens.buyer.ShopsMapScreen
import selo.Nachipa01.ui.theme.SeloTheme

/** Map: mapped places (restaurants, lodges, filling stations…) with filters and a details card. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w400dp-h860dp-xxhdpi")
class MapPlacesTest {
    @get:Rule val rule = createComposeRule()

    private fun show() {
        val d = DemoBackend(); val u = DemoData.demoUser(Role.BUYER, "+260971234512"); d.session = u
        val s = AppState(d).also { it.signedIn(u) }
        rule.setContent { SeloTheme { CompositionLocalProvider(LocalAppState provides s) { ShopsMapScreen({}) } } }
        rule.mainClock.advanceTimeBy(1500); rule.waitForIdle()
    }

    private fun scrollTo(t: String) = rule.onNode(hasScrollToNodeAction() and hasTestTagOrList()).performScrollToNode(hasText(t))
    private fun hasTestTagOrList() = SemanticsMatcher("vertical list") { it.config.contains(androidx.compose.ui.semantics.SemanticsProperties.VerticalScrollAxisRange) }

    @Test fun placesShowAndFilter() {
        show()
        scrollTo("Demo filling station"); rule.onNodeWithText("Demo filling station").assertExists()
        scrollTo("Demo lodge"); rule.onNodeWithText("Demo lodge").assertExists()
        rule.onNodeWithText("Places © OpenStreetMap contributors").assertExists()
        rule.onRoot().captureRoboImage("build/outputs/roborazzi/MP1-map-places.png")
        rule.onNodeWithText("Filling stations", substring = true).performScrollTo().performClick(); rule.waitForIdle()
        rule.onNodeWithText("Demo filling station").assertDoesNotExist()
        scrollTo("Demo lodge"); rule.onNodeWithText("Demo lodge").assertExists()
    }

    @Test fun tapPlaceOpensCardWithDirections() {
        show()
        scrollTo("Demo lodge"); rule.onNodeWithText("Demo lodge").performClick(); rule.waitForIdle()
        rule.onNodeWithText("Directions", ignoreCase = true).assertExists()
        rule.onRoot().captureRoboImage("build/outputs/roborazzi/MP2-map-place-card.png")
        rule.onNodeWithText("Lodge / hotel").assertExists()
    }

    @Test fun everyCategoryHasAPinIcon() {
        val ctx = ApplicationProvider.getApplicationContext<android.content.Context>()
        PlaceStyle.order.forEach { c -> assertTrue(Icons.bitmap(ctx, PinKind.PLACE, c).width > 0) }
    }
}
