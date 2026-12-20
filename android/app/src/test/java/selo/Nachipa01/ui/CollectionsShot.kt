package selo.Nachipa01.ui

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.hasSetTextAction
import com.github.takahirom.roborazzi.captureRoboImage
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import selo.Nachipa01.data.model.Role
import selo.Nachipa01.data.model.SellerListingCard
import selo.Nachipa01.data.repo.DemoBackend
import selo.Nachipa01.data.repo.DemoData
import selo.Nachipa01.ui.screens.seller.CollectionsScreen
import selo.Nachipa01.ui.theme.SeloTheme

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w400dp-h900dp-xxhdpi")
class CollectionsShot {
    @get:Rule val rule = createComposeRule()

    @Test fun sellerMakesACollection() {
        val s = AppState(DemoBackend()).also { st -> DemoData.demoUser(Role.SELLER, "+260971234512").let { st.signedIn(it); (st.backend as DemoBackend).session = it } }
        val cards = listOf(SellerListingCard("l9", "Men's linen shirt", "live", null, "photo", 25_000, 10, 2, 1, 1, 0L),
            SellerListingCard("l10", "Summer dress", "live", null, "photo", 32_000, 10, 2, 1, 1, 0L))
        rule.setContent { SeloTheme { CompositionLocalProvider(LocalAppState provides s) { CollectionsScreen(cards) {} } } }
        rule.mainClock.advanceTimeBy(1000); rule.waitForIdle()
        rule.onNodeWithText("Men's Office Wear").assertExists()
        rule.onRoot().captureRoboImage("build/outputs/roborazzi/FC1-collections.png")
        rule.onNodeWithText("New collection", ignoreCase = true).performClick()
        rule.mainClock.advanceTimeBy(500); rule.waitForIdle()
        rule.onNode(hasSetTextAction()).performTextInput("Summer Collection")
        rule.onNodeWithText("Summer dress").performClick()
        rule.onNodeWithText("Save collection", ignoreCase = true).performClick()
        rule.mainClock.advanceTimeBy(1000); rule.waitForIdle()
        rule.onNodeWithText("Saved \"Summer Collection\".").assertExists()
        assertTrue(runBlocking { s.backend.sellerCollections() }.any { it.name == "Summer Collection" && it.listingIds == listOf("l10") })
    }
}
