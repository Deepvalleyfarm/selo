package selo.Nachipa01.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import com.github.takahirom.roborazzi.captureRoboImage
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import selo.Nachipa01.data.model.Role
import selo.Nachipa01.data.repo.Backend
import selo.Nachipa01.data.repo.DemoBackend
import selo.Nachipa01.data.repo.DemoData
import selo.Nachipa01.data.repo.DemoProperty
import selo.Nachipa01.ui.screens.property.PropertyDetailScreen
import selo.Nachipa01.ui.screens.property.PropertySellerListingScreen
import selo.Nachipa01.ui.theme.SeloTheme

/** A property's Selo AI Studio ad: buyers can watch it, labelled, and the seller can take it down. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w360dp-h780dp-xxhdpi")
class PropertyVideoAdTest {
    @get:Rule val rule = createComposeRule()

    /** Answers as the server does (re_listing: url + label; re_myListings: the saved record), and drops the ad when asked to. */
    private class Fake(val d: DemoBackend, var ad: Boolean) : Backend by d {
        val removed = mutableListOf<Map<String, Any?>>()
        override suspend fun property(name: String, data: Map<String, Any?>): Map<*, *> {
            if (name == "re_listingPromo") { removed += data; ad = false; return mapOf("ok" to true, "removed" to true) }
            val r = DemoProperty.answer(name, data)
            return when (name) {
                "re_listing" -> r + ("media" to (r["media"] as Map<*, *>) + ("promo" to if (ad) mapOf("url" to "https://example.test/ad.mp4", "poster" to null, "label" to LABEL) else null))
                "re_myListings" -> r + ("listings" to (r["listings"] as List<*>).map { (it as Map<*, *>) + mapOf("status" to "ACTIVE", "raw" to mapOf("media" to mapOf("promo" to if (ad) mapOf("videoPath" to "a.mp4") else null))) })
                else -> r
            }
        }
    }
    private fun show(role: Role, ad: Boolean, content: @Composable () -> Unit): Fake {
        val b = Fake(DemoBackend(), ad); val st = AppState(b); DemoData.demoUser(role, "+260971234513").let { st.signedIn(it); b.d.session = it }
        rule.setContent { SeloTheme { CompositionLocalProvider(LocalAppState provides st) { content() } } }
        rule.mainClock.advanceTimeBy(1_500); rule.waitForIdle(); return b
    }
    private fun count(t: String) = rule.onAllNodesWithText(t, substring = true, ignoreCase = true).fetchSemanticsNodes().size

    @Test fun buyersCanWatchTheAdAndSeeWhatItIs() {
        show(Role.BUYER, true) { PropertyDetailScreen("p1", {}, {}) }
        rule.onNodeWithText("Watch the seller's video ad", substring = true, ignoreCase = true).performScrollTo()
        assertEquals(1, count(LABEL)); rule.onRoot().captureRoboImage("build/outputs/roborazzi/RE-ad-buyer.png")
    }
    @Test fun noAdNoButton() { show(Role.BUYER, false) { PropertyDetailScreen("p1", {}, {}) }; assertEquals(0, count("video ad")) }

    @Test fun sellerTakesItDownAfterConfirming() {
        val b = show(Role.SELLER, true) { PropertySellerListingScreen("p1", {}, {}) }
        rule.onNodeWithText("Remove video ad").performScrollTo().performClick(); rule.waitForIdle(); assertEquals(0, b.removed.size)
        rule.onNodeWithText("Yes, remove").performScrollTo(); rule.onRoot().captureRoboImage("build/outputs/roborazzi/RE-ad-seller.png")
        rule.onNodeWithText("Yes, remove").performClick(); rule.mainClock.advanceTimeBy(1_500); rule.waitForIdle()
        assertEquals(listOf(mapOf<String, Any?>("listingId" to "p1", "remove" to true)), b.removed)
        assertEquals(0, count("Your video ad is on this listing"))
    }
    private companion object { const val LABEL = "Seller's video ad (made with Selo AI Studio from the listing photos)" }
}
