package selo.Nachipa01.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import org.junit.Assert.assertTrue
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.dp
import com.github.takahirom.roborazzi.captureRoboImage
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import selo.Nachipa01.data.model.Order
import selo.Nachipa01.data.model.OrderItem
import selo.Nachipa01.data.model.OrderState
import selo.Nachipa01.ui.screens.buyer.OrderTimeline
import selo.Nachipa01.ui.theme.SeloTheme

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w360dp-h780dp-xxhdpi")
class OrderTimelineShot {
    @get:Rule val rule = createComposeRule()

    @Test fun paymentSecuredSitsOnOneLineWithItsTime() {
        val o = Order("SNC-9814133", "b", "s", "Mabala Agritech", items = listOf(OrderItem("l", "Tomatoes", 1, 10_000)), goodsNgwee = 10_000, deliveryNgwee = 1_950,
            totalNgwee = 11_950, state = OrderState.ESCROW_LOCKED, zone = "Lilanda", dropoff = "", pickup = "", timeline = mapOf("ESCROW_LOCKED" to "12:25"))
        rule.setContent { SeloTheme { Column(Modifier.background(Color.White).padding(16.dp)) { OrderTimeline(o) } } }
        for (t in listOf("Payment secured", "12:25")) rule.onNodeWithText(t).getUnclippedBoundsInRoot().let { assertTrue("$t wraps", it.bottom - it.top < 30.dp) }
        rule.onRoot().captureRoboImage("build/outputs/roborazzi/OT1-order-timeline.png")
    }
}
