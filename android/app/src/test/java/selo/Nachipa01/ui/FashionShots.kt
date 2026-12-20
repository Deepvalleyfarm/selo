package selo.Nachipa01.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import com.github.takahirom.roborazzi.captureRoboImage
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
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
import selo.Nachipa01.data.repo.DemoFashion
import selo.Nachipa01.ui.components.VariantPicker
import selo.Nachipa01.ui.screens.buyer.CheckoutScreen
import selo.Nachipa01.ui.screens.seller.VariantEditor
import selo.Nachipa01.ui.theme.SeloTheme

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w360dp-h900dp-xxhdpi")
class FashionShots {
    @get:Rule val rule = createComposeRule()
    private fun state() = AppState(DemoBackend()).also { s -> DemoData.demoUser(Role.BUYER, "+260971234512").let { s.signedIn(it); (s.backend as DemoBackend).session = it } }
    private fun shirt(s: AppState) = runBlocking { s.backend.listings().first().first { it.id == "l9" } }

    @Test fun cartNeedsASizeAndKeepsOneLinePerSize() {
        val s = state(); val l = shirt(s)
        assertEquals("Choose a size for Men's linen shirt.", s.addToCart(l))
        assertTrue(s.cart.isEmpty())
        val navyXxl = l.variants.first { it.id == "navy_alpha_xxl" }
        assertEquals("Men's linen shirt in Navy / XXL is sold out.", s.addToCart(l, 1, navyXxl))
        s.addToCart(l, 1, l.variants.first { it.id == "white_alpha_l" }); s.addToCart(l, 2, l.variants.first { it.id == "navy_alpha_m" })
        assertEquals(listOf("l9#white_alpha_l", "l9#navy_alpha_m"), s.cart.map { it.key })
        s.addToCart(l, 9, l.variants.first { it.id == "white_alpha_m" }) // only 2 in stock
        assertEquals(2, s.cart.first { it.key == "l9#white_alpha_m" }.qty)
        s.setQty("l9#navy_alpha_m", 0); assertEquals(2, s.cart.size)
        var saved = ""; s.persistCart = { saved = it }; s.setQty("l9#white_alpha_l", 2)
        assertEquals("l9#white_alpha_l:2,l9#white_alpha_m:2", saved)
    }

    @Test fun buyerPicksColourAndSize() {
        val s = state(); val l = shirt(s)
        var picked: Pair<String, Int>? = null
        rule.setContent { SeloTheme { CompositionLocalProvider(LocalAppState provides s) { Box(Modifier.background(Color.White)) {
            VariantPicker(l, onDone = { v, q, _ -> picked = v.id to q }, systems = DemoFashion.systems) } } } }
        rule.onNodeWithText("Add to cart").performClick()
        rule.onNodeWithText("Choose a size.").assertExists() // nothing added without a size
        rule.onNodeWithText("Navy").performClick()
        rule.onNodeWithContentDescription("XXL, sold out").assertIsNotEnabled()
        rule.onNodeWithText("L").performClick()
        rule.onRoot().captureRoboImage("build/outputs/roborazzi/FS1-variant-picker.png")
        rule.onNodeWithText("Add to cart").performClick()
        assertEquals("navy_alpha_l" to 1, picked)
        rule.onNodeWithText("Size guide").performClick()
        rule.onNodeWithText("The seller's size chart for this product.").assertExists()
        rule.onRoot().captureRoboImage("build/outputs/roborazzi/FS2-size-guide.png")
    }

    @Test fun sellerEditsSizesAndStock() {
        val s = AppState(DemoBackend()).also { st -> DemoData.demoUser(Role.SELLER, "+260971234512").let { st.signedIn(it); (st.backend as DemoBackend).session = it } }
        rule.setContent { SeloTheme { CompositionLocalProvider(LocalAppState provides s) { VariantEditor("l9", "Men's linen shirt", {}, {}) } } }
        rule.mainClock.advanceTimeBy(1500); rule.waitForIdle()
        rule.onNodeWithText("Stock for each colour and size").assertExists()
        assertTrue(rule.onAllNodesWithText("Navy / XXL").fetchSemanticsNodes().isNotEmpty())
        rule.onRoot().captureRoboImage("build/outputs/roborazzi/FS3-seller-sizes.png")
    }

    @Test fun checkoutShowsTheSize() {
        val s = state(); val l = shirt(s)
        s.addToCart(l, 1, l.variants.first { it.id == "navy_alpha_l" })
        rule.setContent { SeloTheme { CompositionLocalProvider(LocalAppState provides s) { CheckoutScreen("cart", {}, {}) } } }
        rule.mainClock.advanceTimeBy(1500); rule.waitForIdle()
        rule.onNodeWithText("Size: Navy / L").assertExists()
        rule.onRoot().captureRoboImage("build/outputs/roborazzi/FS4-checkout-size.png")
        assertNotNull(s.cart.first().variant)
    }
}
