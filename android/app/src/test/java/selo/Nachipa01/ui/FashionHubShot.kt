package selo.Nachipa01.ui

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import com.github.takahirom.roborazzi.captureRoboImage
import kotlinx.coroutines.runBlocking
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
import selo.Nachipa01.domain.FashionFilters
import selo.Nachipa01.ui.screens.buyer.FashionHubScreen
import selo.Nachipa01.ui.theme.SeloTheme

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w400dp-h900dp-xxhdpi")
class FashionHubShot {
    @get:Rule val rule = createComposeRule()

    @Test fun filtersMatchSizeColourAndSection() = runBlocking {
        val b = DemoBackend()
        assertEquals(listOf("l9"), b.fashionBrowse(FashionFilters(section = "men")).items.map { it.id })
        assertTrue(b.fashionBrowse(FashionFilters(section = "women")).items.isEmpty())
        assertEquals(listOf("l9"), b.fashionBrowse(FashionFilters(size = "XL", colour = "navy")).items.map { it.id })
        assertTrue(b.fashionBrowse(FashionFilters(size = "XXL", colour = "Navy")).items.isEmpty()) // Navy XXL is sold out
        assertEquals(listOf("M", "L", "XL", "XXL"), b.fashionBrowse(FashionFilters()).sizes.map { it.value })
        // collections: exactly the seller's chosen products
        assertEquals(listOf("l9"), b.fashionBrowse(FashionFilters(collectionId = "c1")).items.map { it.id })
        val made = b.saveCollection(null, "Summer Collection", listOf("l9"))
        assertEquals(true, b.fashionCollections().any { it.id == made.id })
        b.deleteCollection(made.id)
        assertEquals(false, b.fashionCollections().any { it.id == made.id })
        assertTrue(b.fashionBrowse(FashionFilters(collectionId = "gone")).items.isEmpty())
    }

    @Test fun hubShowsCardsWithColoursAndSizes() {
        val s = AppState(DemoBackend()).also { st -> DemoData.demoUser(Role.BUYER, "+260971234512").let { st.signedIn(it); (st.backend as DemoBackend).session = it } }
        var opened = ""
        rule.setContent { SeloTheme { CompositionLocalProvider(LocalAppState provides s) { FashionHubScreen({}) { opened = it } } } }
        rule.mainClock.advanceTimeBy(1000); rule.waitForIdle()
        rule.onNodeWithText("Men's linen shirt").assertExists()
        assertTrue(rule.onAllNodesWithText("Sizes: M L XL XXL").fetchSemanticsNodes().isNotEmpty())
        rule.onNodeWithText("Men's Office Wear", substring = true).assertExists()
        rule.onRoot().captureRoboImage("build/outputs/roborazzi/FH1-fashion-hub.png")
        rule.onNodeWithText("Men", substring = false).performClick()
        rule.mainClock.advanceTimeBy(1000); rule.waitForIdle()
        rule.onNodeWithText("Men's linen shirt").performClick()
        assertEquals("l9", opened)
        rule.onNodeWithText("Filters", substring = true).performClick()
        rule.mainClock.advanceTimeBy(500); rule.waitForIdle()
        rule.onNodeWithText("Show results").assertExists()
        rule.onRoot().captureRoboImage("build/outputs/roborazzi/FH2-fashion-filters.png")
    }
}
