package selo.Nachipa01.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.assertIsNotEnabled
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import com.github.takahirom.roborazzi.captureRoboImage
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import selo.Nachipa01.data.model.*
import selo.Nachipa01.data.repo.Backend
import selo.Nachipa01.data.repo.DemoBackend
import selo.Nachipa01.data.repo.DemoData
import selo.Nachipa01.ui.screens.buyer.*
import selo.Nachipa01.ui.screens.seller.SellerOrderCard
import selo.Nachipa01.ui.theme.SeloTheme

/** Orders paid in parts and in-person handovers, on the buyer's and the seller's screens. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w360dp-h1800dp-xxhdpi")
class LargeOrdersTest {
    @get:Rule val rule = createComposeRule()

    private class Rec(private val d: DemoBackend, var o: Order) : Backend by d {
        val calls = mutableListOf<Pair<String, Map<String, Any?>>>()
        override fun order(id: String): Flow<Order?> = flowOf(o)
        override suspend fun orderAction(action: String, orderId: String, data: Map<String, Any?>): Map<*, *> { calls += action to data; return mapOf("ok" to true, "code" to "482915") }
    }
    private fun order(received: Long, total: Long = 2_409_500, state: OrderState = OrderState.INITIATED, car: Boolean = false, started: Boolean = false, pending: Long? = null) =
        Order("SNC-1", "b", "s", "Chanda Traders", items = listOf(OrderItem("x", if (car) "2012 Toyota Vitz" else "Generator", 1, 2_400_000)), goodsNgwee = 2_400_000, deliveryNgwee = if (car) 0 else 9_500, totalNgwee = total,
            state = state, zone = "Lusaka", dropoff = "Woodlands", pickup = "Kabulonga", paymentStatus = "PART_PAID", paidByBuyerCode = true, handoverKind = if (car) "car" else null, handoverStarted = started, buyerName = "Mutale",
            payPlan = PayPlan(total, received, minOf(1_000_000, total - received), 1_000_000, pendingNgwee = pending, pendingAtMs = System.currentTimeMillis(), deadlineMs = 1_800_000_000_000, payments = listOf(received to 1_799_900_000_000)))
    private fun show(o: Order, screen: @Composable (AppState) -> Unit): Rec {
        val b = Rec(DemoBackend(), o); val state = AppState(b)
        DemoData.demoUser(Role.BUYER, "+260971234512").let { state.signedIn(it) }
        rule.setContent { SeloTheme { CompositionLocalProvider(LocalAppState provides state) { screen(state) } } }
        rule.mainClock.advanceTimeBy(1500); rule.waitForIdle()
        return b
    }
    private fun K(n: Long) = selo.Nachipa01.domain.Fees.formatK(n)
    private fun shot(n: String) = rule.onRoot().captureRoboImage("build/outputs/roborazzi/$n.png")
    private fun none(t: String) = assertEquals(0, rule.onAllNodesWithText(t, substring = true).fetchSemanticsNodes().size)

    @Test fun amountsFollowTheServerRules() {
        val p = PayPlan(2_400_000, 1_000_000, 1_000_000, 1_000_000)
        assertEquals(1_000_000L, p.amountFor("")); assertEquals(300_000L, p.amountFor("3000")); assertEquals(1_000_000L, p.amountFor("50000"))
        assertNull(p.amountFor("99.99")); assertNull(p.amountFor("."))
        assertEquals(1_400_000L, p.remainingNgwee)
    }

    @Test fun buyerSeesProgressAndPaysTheNextPart() {
        val b = show(order(1_000_000)) { TrackingScreen("SNC-1") {} }
        rule.onNodeWithText("${K(1_000_000)} of ${K(2_409_500)}").assertExists(); rule.onNodeWithText(K(1_409_500)).assertExists()
        none("Rider assigned"); none("release code")
        shot("LO1-buyer-part-paid")
        rule.onNodeWithText("PAY ${K(1_000_000)}", substring = true).performScrollTo().performClick(); rule.waitForIdle()
        assertEquals("pay", b.calls.single().first); assertNull(b.calls.single().second["amountNgwee"])
    }

    @Test fun nothingToPayWhileAPromptIsWaiting() {
        show(order(1_000_000, pending = 1_000_000)) { EscrowLockedScreen("SNC-1") {} }
        rule.onNodeWithText("Approve ${K(1_000_000)} on your phone").assertExists()
        none("PAY K"); none("Cancel and get")
    }

    @Test fun sellerSeesPartPaidWithoutConfirmOrCode() {
        val b = show(order(1_000_000)) { st -> androidx.compose.foundation.layout.Column { SellerOrderCard(b0!!, androidx.compose.runtime.rememberCoroutineScope(), st) } }
        rule.onNodeWithText("PART-PAID, NOT YET RELEASED").assertExists(); none("Confirm & pack"); none("release code"); shot("LO2-seller-part-paid")
        rule.onNodeWithText("Give 24 more hours").performClick(); rule.waitForIdle()
        assertEquals("extend" to mapOf<String, Any?>("hours" to 24), b.calls.single())
    }
    private var b0: Order? = order(1_000_000)

    @Test fun sellerReleasesACarWithTheBuyersCode() {
        b0 = order(2_400_000, 2_400_000, OrderState.ESCROW_LOCKED, car = true, started = true)
        val b = show(b0!!) { st -> androidx.compose.foundation.layout.Column { SellerOrderCard(b0!!, androidx.compose.runtime.rememberCoroutineScope(), st) } }
        none("Confirm & pack"); none("finding a rider"); none("482915")
        rule.onNodeWithText("Buyer's release code").performTextInput("482915")
        shot("LO3-seller-release")
        rule.onNodeWithText("RELEASE PAYMENT").performClick(); rule.waitForIdle()
        assertEquals("release" to mapOf<String, Any?>("code" to "482915"), b.calls.single())
    }

    @Test fun buyerOfACarGetsTheCodeOnlyWhenAsked() {
        show(order(2_400_000, 2_400_000, OrderState.ESCROW_LOCKED, car = true, started = true)) { TrackingScreen("SNC-1") {} }
        none("4 8 2 9 1 5"); none("rider arrives"); rule.onNodeWithText("Report an issue").assertExists()
        rule.onNodeWithText("SHOW MY CODE").performScrollTo().performClick(); rule.waitForIdle()
        rule.onNodeWithText("4 8 2 9 1 5").assertExists(); shot("LO4-buyer-code")
    }

    @Test fun carCheckoutHasNoAddressOrDeliveryFee() {
        val d = DemoBackend(); val st = AppState(d)
        DemoData.demoUser(Role.BUYER, "+260971234512").let { st.signedIn(it); d.session = it }
        val car = runBlocking { d.listings().first().first() }.copy(id = "carx", title = "2012 Toyota Vitz", category = "Cars", priceNgwee = 2_400_000, discountPct = 0.0, variants = emptyList())
        val b = object : Backend by d {
            override fun savedAddresses() = flowOf(emptyList<SavedAddress>())
            override suspend fun orderQuote(items: List<OrderItem>, dropoff: Place?, pickupSms: Boolean, smsCouponCode: String?, fulfilment: String, vehicleCategory: String?, promoCode: String?) =
                OrderQuoteResult(2_400_000, 0, 0, 0, 2_400_000, 0.0, false, 0, handover = "car", payments = 3, payLimitNgwee = 1_000_000, firstPaymentNgwee = 1_000_000)
        }
        val state = AppState(b); state.signedIn(st.session.value!!); state.addToCart(car)
        rule.setContent { SeloTheme { CompositionLocalProvider(LocalAppState provides state) { CheckoutScreen("cart", {}, {}) } } }
        rule.mainClock.advanceTimeBy(2000); rule.waitForIdle()
        none("Deliver to"); none("Promotion code"); none("rider picks up")
        assertTrue(rule.onAllNodesWithText("no delivery fee", substring = true).fetchSemanticsNodes().isNotEmpty())
        rule.onNodeWithText("Paid in 3 payments", substring = true).assertExists()
        rule.onNodeWithText("PAY ${K(1_000_000)} NOW", substring = true).assertExists(); shot("LO5-car-checkout")
    }

    @Test fun demoPaysAGeneratorInParts() = runBlocking {
        val b = DemoBackend(); val place = Place("p1", "Woodlands", "Woodlands, Lusaka", -15.43, 28.31, inServiceArea = true)
        val q = b.orderQuote(listOf(OrderItem("l1", "x", 1, 2_400_000)), place)
        assertTrue(q.payments == 3 && q.firstPaymentNgwee == 1_000_000L)
    }
}
