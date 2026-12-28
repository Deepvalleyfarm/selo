package selo.Nachipa01.ui

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import com.github.takahirom.roborazzi.captureRoboImage
import org.junit.Assert.assertEquals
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
import selo.Nachipa01.data.repo.DemoProperty
import selo.Nachipa01.ui.screens.property.*
import selo.Nachipa01.ui.theme.SeloTheme

/** Property map pin: exact location, distance, directions and aerial view for verified sellers' properties only. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w360dp-h780dp-xxhdpi")
class PropertyMapTest {
    @get:Rule val rule = createComposeRule()

    private fun render(name: String, content: @androidx.compose.runtime.Composable () -> Unit) {
        val demo = DemoBackend()
        val state = AppState(demo)
        DemoData.demoUser(Role.BUYER, "+260971234513").let { state.signedIn(it); demo.session = it }
        rule.setContent { SeloTheme { CompositionLocalProvider(LocalAppState provides state) { content() } } }
        rule.mainClock.advanceTimeBy(1_500)
        rule.onRoot().captureRoboImage("build/outputs/roborazzi/$name.png")
    }

    @Test fun distanceWording() {
        assertEquals("This property is 34 km from your current location", propertyDistanceText(34.2))
        assertEquals("This property is 3.5 km from your current location", propertyDistanceText(3.46))
        assertEquals("This property is 460 m from your current location", propertyDistanceText(0.456))
    }

    @Test fun directionsParse() {
        val d = parseDirections(DemoProperty.answer("re_directions", mapOf("listingId" to "p1", "from" to mapOf("lat" to -15.4167, "lng" to 28.2833))))
        assertEquals(3, d.steps.size)
        assertTrue(d.path.size > 10)
        assertEquals("turn-right", d.steps[1].maneuver)
    }

    @Test fun verifiedPinShowsDistanceDirectionsAndAerial() {
        render("RE6-property-location-pinned") { PropertyDetailScreen("p1", {}, {}) }
        rule.onNodeWithText("This property is 5.1 km from your current location").performScrollTo().assertIsDisplayed()
        rule.onNodeWithText("Open the full map", substring = true).performScrollTo().assertIsDisplayed()
        rule.onRoot().captureRoboImage("build/outputs/roborazzi/RE6b-property-location-buttons.png")
        rule.onNodeWithText("Directions", ignoreCase = true).performScrollTo().assertIsDisplayed()
        rule.onNodeWithText("Aerial view", ignoreCase = true).performScrollTo().assertIsDisplayed()
    }

    @Test fun unverifiedPropertyShowsTheAreaOnly() {
        render("RE7-property-location-area") { PropertyDetailScreen("p4", {}, {}) }
        rule.onNodeWithText("The map shows the approximate area. Exact pins, distance and directions are shown for verified sellers' properties.").performScrollTo().assertIsDisplayed()
        assertEquals(0, rule.onAllNodesWithText("Directions").fetchSemanticsNodes().size)
    }

    @Test fun turnByTurnToTheProperty() {
        render("RE8-property-directions") { PropertyDirectionsScreen("p1", {}) }
        rule.onNodeWithContentDescription("Next instruction").assertIsDisplayed()
        rule.onNodeWithText("to go", substring = true).assertIsDisplayed()
        rule.onNodeWithContentDescription("Aerial view").assertIsDisplayed()
    }

    @Test fun propertyMapWithAerialToggle() {
        render("RE9-property-map") { PropertyMapScreen("p1", false, {}, {}) }
        rule.onNodeWithText("This property is 5.1 km from your current location").assertIsDisplayed()
        rule.onNodeWithContentDescription("Aerial view").performClick()
        rule.onNodeWithContentDescription("Map view").assertIsDisplayed()
    }

    @Test fun searchByExactPinNearMe() {
        render("RE10-property-search-near-me") { PropertySearchScreen({}, {}) }
        rule.onNodeWithText("Exact pin · near me").performClick()
        rule.mainClock.advanceTimeBy(1_500)
        assertEquals(0, rule.onAllNodesWithText("Warehouse on Mumbwa Road").fetchSemanticsNodes().size)
        rule.onAllNodesWithText("from you", substring = true).fetchSemanticsNodes().let { assertTrue(it.isNotEmpty()) }
        rule.onNodeWithText("Filters (1)").performClick()
        rule.onNodeWithText("Property type").assertIsDisplayed()
        rule.onNodeWithText("Min price").assertIsDisplayed()
        rule.onNodeWithText("Location").assertIsDisplayed()
        rule.onRoot().captureRoboImage("build/outputs/roborazzi/RE11-property-filters.png")
    }

    @Test fun sellerPinOnlyForVerified() {
        render("RE12-seller-pin-unverified") { androidx.compose.foundation.layout.Column { PinSection(false, null, true, {}, {}, {}) } }
        // Every seller sets the location; adding a property never asks for the paid Verified tick.
        rule.onNodeWithText("Drop a pin on the map").assertIsDisplayed()
        assertEquals(0, rule.onAllNodesWithText("Verified tick", substring = true).fetchSemanticsNodes().size)
        assertEquals(0, rule.onAllNodesWithText("Show the exact pin", substring = true).fetchSemanticsNodes().size)
    }

    @Test fun sellerPinVerified() {
        render("RE13-seller-pin-verified") { androidx.compose.foundation.layout.Column { PinSection(true, -15.41234 to 28.34567, false, {}, {}, {}) } }
        rule.onNodeWithText("Show the exact pin to buyers (distance, directions and aerial view)").assertIsDisplayed()
        rule.onNodeWithText("-15.41234, 28.34567").assertIsDisplayed()
    }
}
