package selo.Nachipa01.ui

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import androidx.compose.ui.test.onAllNodesWithText
import com.github.takahirom.roborazzi.captureRoboImage
import kotlinx.coroutines.flow.first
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
import selo.Nachipa01.ui.screens.buyer.CheckoutScreen
import selo.Nachipa01.ui.theme.SeloTheme

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w360dp-h1800dp-xxhdpi")
class PromoCheckoutShot {
    @get:Rule val rule = createComposeRule()

    @Test fun selotest1AtCheckout() {
        val state = AppState(DemoBackend())
        DemoData.demoUser(Role.BUYER, "+260971234512").let { state.signedIn(it); (state.backend as DemoBackend).session = it }
        runBlocking { val l = state.backend.listings().first().first { it.id == "l1" }; state.addToCart(l) }
        rule.setContent { SeloTheme { CompositionLocalProvider(LocalAppState provides state) { CheckoutScreen("cart", {}, {}) } } }
        rule.mainClock.advanceTimeBy(1500); rule.waitForIdle()
        rule.onNodeWithText("Enter a code").performScrollTo().performTextInput("selotest1")
        rule.onNodeWithText("Apply").performClick()
        rule.mainClock.advanceTimeBy(1500); rule.waitForIdle()
        rule.onNodeWithText("Promotion successfully applied. Your delivery fee is K1.00.").performScrollTo()
        assertTrue(rule.onAllNodesWithText("promo SELOTEST1", substring = true).fetchSemanticsNodes().isNotEmpty())
        rule.onRoot().captureRoboImage("build/outputs/roborazzi/PC1-checkout-selotest1.png")
        rule.onNodeWithText("Remove").performClick()
        rule.mainClock.advanceTimeBy(1500); rule.waitForIdle()
        assertEquals(0, rule.onAllNodesWithText("promo SELOTEST1", substring = true).fetchSemanticsNodes().size)
    }

    @Test fun unknownCodeKeepsTheNormalFee() = runBlocking {
        val b = DemoBackend()
        val items = listOf(selo.Nachipa01.data.model.OrderItem("l1", "x", 1, 10_000))
        val place = selo.Nachipa01.data.model.Place("p1", "Woodlands", "Woodlands, Lusaka", -15.43, 28.31, inServiceArea = true)
        val normal = b.orderQuote(items, place)
        val bad = b.orderQuote(items, place, promoCode = "NOPE1")
        val ok = b.orderQuote(items, place, promoCode = "SELOTEST1")
        assertEquals(normal.deliveryNgwee, bad.deliveryNgwee); assertTrue(bad.promoProblem != null)
        assertEquals(100L, ok.deliveryNgwee); assertEquals(normal.deliveryNgwee, ok.normalDeliveryNgwee)
    }
}
