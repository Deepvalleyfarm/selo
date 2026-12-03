package selo.Nachipa01.ui

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import selo.Nachipa01.data.model.ConfirmPackResult
import selo.Nachipa01.data.model.Order
import selo.Nachipa01.data.model.OrderItem
import selo.Nachipa01.data.model.OrderState
import selo.Nachipa01.data.repo.Backend
import selo.Nachipa01.data.repo.DemoBackend
import selo.Nachipa01.ui.screens.seller.SellerOrderCard
import selo.Nachipa01.ui.theme.SeloTheme

/** Seller app Confirm & pack: calls the shared endpoint, and the card's state comes from the order, not the screen. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class SellerConfirmPackTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

    private class Recording(private val d: DemoBackend, val answer: ConfirmPackResult) : Backend by d {
        val calls = mutableListOf<String>()
        override suspend fun confirmPack(orderId: String): ConfirmPackResult { calls += orderId; return answer }
    }

    private fun order(state: OrderState = OrderState.ESCROW_LOCKED, packedAt: Long? = null) = Order("SNC-1", "b1", "s1", "Shop",
        items = listOf(OrderItem("l1", "Tomatoes", 2, 8_000)), goodsNgwee = 16_000, deliveryNgwee = 3_500, totalNgwee = 19_500,
        state = state, zone = "Chilenje", dropoff = "Chilenje", pickup = "Soweto", packedAt = packedAt)

    @Test fun confirmedStateComesFromTheOrder() {
        assertFalse(order().sellerConfirmed)
        assertTrue(order(packedAt = 1L).sellerConfirmed)
        assertTrue(order(OrderState.BROADCASTING).sellerConfirmed)
        assertTrue(order(OrderState.RIDER_ASSIGNED).sellerConfirmed)
    }

    @Test fun tappingConfirmCallsTheEndpointOnceAndShowsPacked() {
        val backend = Recording(DemoBackend(), ConfirmPackResult(true, OrderState.BROADCASTING, true, 3)); val app = AppState(backend)
        val o = mutableStateOf(order())
        rule.setContent { SeloTheme { CompositionLocalProvider(LocalAppState provides app) { val scope = rememberCoroutineScope(); Column { SellerOrderCard(o.value, scope, app) } } } }
        rule.onNodeWithText("Confirm & pack").performClick(); rule.waitForIdle()
        assertEquals(listOf("SNC-1"), backend.calls)
        rule.onNodeWithText("PACKED · FINDING A RIDER").assertExists()
        // The live order update arrives (server state): still confirmed, the button never comes back.
        rule.runOnUiThread { o.value = order(OrderState.BROADCASTING, packedAt = 1L) }; rule.waitForIdle()
        rule.onNodeWithText("Confirm & pack").assertDoesNotExist()
    }

    @Test fun aConfirmedOrderShowsPackedWhenTheScreenIsReopened() {
        val backend = Recording(DemoBackend(), ConfirmPackResult(true, OrderState.BROADCASTING, true)); val app = AppState(backend)
        val shown = mutableStateOf(true)
        rule.setContent { SeloTheme { CompositionLocalProvider(LocalAppState provides app) { val scope = rememberCoroutineScope()
            Column { if (shown.value) SellerOrderCard(order(OrderState.BROADCASTING, packedAt = 1L), scope, app) } } } }
        rule.runOnUiThread { shown.value = false }; rule.waitForIdle()
        rule.runOnUiThread { shown.value = true }; rule.waitForIdle()   // tab change / list reload
        rule.onNodeWithText("Confirm & pack").assertDoesNotExist()
        rule.onNodeWithText("PACKED · FINDING A RIDER").assertExists()
        assertEquals(0, backend.calls.size)
    }

    @Test fun aRefusedConfirmShowsTheReason() {
        val backend = Recording(DemoBackend(), ConfirmPackResult(false, OrderState.REFUNDED, false, message = "This order wasn't confirmed within 60 minutes, so it was cancelled and the buyer refunded."))
        val app = AppState(backend)
        rule.setContent { SeloTheme { CompositionLocalProvider(LocalAppState provides app) { val scope = rememberCoroutineScope(); Column { SellerOrderCard(order(), scope, app) } } } }
        rule.onNodeWithText("Confirm & pack").performClick(); rule.waitForIdle()
        rule.onNodeWithText("cancelled and the buyer refunded", substring = true).assertExists()
        rule.onNodeWithText("Confirm & pack").assertExists()
    }
}
