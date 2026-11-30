package selo.Nachipa01.ui

import androidx.activity.ComponentActivity
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import kotlinx.coroutines.runBlocking
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import selo.Nachipa01.data.model.OrderItem
import selo.Nachipa01.data.model.Place
import selo.Nachipa01.data.repo.DemoBackend
import selo.Nachipa01.ui.components.PickupSmsOption
import selo.Nachipa01.ui.theme.SeloTheme

/** Opt-in pickup SMS at checkout: K1.50 line when on, nothing when off, free with a valid SMS coupon. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class PickupSmsTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()
    private val drop = Place("d", "Kabulonga", "Kabulonga Rd", -15.3982, 28.3228, "lusaka", "Lusaka", "Kabulonga")
    private val items = listOf(OrderItem("l1", "Tomatoes", 1, 8_000))

    @Test fun totalsForOptOutOptInAndCoupon() = runBlocking {
        val b = DemoBackend()
        val off = b.orderQuote(items, drop)
        val on = b.orderQuote(items, drop, pickupSms = true)
        val coupon = b.orderQuote(items, drop, pickupSms = true, smsCouponCode = "SMS-DEMO22")
        assertEquals(0L, off.pickupSmsFeeNgwee)
        assertEquals(150L, on.pickupSmsFeeNgwee); assertEquals(off.totalNgwee + 150, on.totalNgwee)
        assertEquals(150L, coupon.pickupSmsFeeNgwee); assertEquals(150L, coupon.smsCouponDiscountNgwee); assertEquals(off.totalNgwee, coupon.totalNgwee)
        assertNull(coupon.smsCouponProblem)
        val bad = b.orderQuote(items, drop, smsCouponCode = "SMS-NOPE")
        assertEquals("That coupon code doesn't exist. Check it and try again.", bad.smsCouponProblem); assertEquals(off.totalNgwee, bad.totalNgwee)
    }

    @Test fun switchShowsPriceAndTurnsOn() {
        val checked = mutableStateOf(false)
        rule.setContent { SeloTheme { CompositionLocalProvider(LocalAppState provides AppState(DemoBackend())) {
            PickupSmsOption("Text me when the rider picks up my order", "SMS with the rider's name and arrival time", 150, checked.value, { checked.value = it }, null, {}, null, 0)
        } } }
        rule.onNodeWithText("K 1.50", substring = true).assertExists()
        rule.onNodeWithTag("pickupSmsSwitch").assertIsOff().performClick()
        rule.onNodeWithTag("pickupSmsSwitch").assertIsOn()
        assertEquals(true, checked.value)
    }
}
