package selo.Nachipa01.ui

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.junit4.createComposeRule
import com.github.takahirom.roborazzi.captureRoboImage
import androidx.compose.ui.test.onRoot
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import selo.Nachipa01.data.model.BlueTickInfo
import selo.Nachipa01.data.model.Role
import selo.Nachipa01.data.repo.DemoBackend
import selo.Nachipa01.data.repo.DemoData
import selo.Nachipa01.ui.screens.agent.AgencyScreen
import selo.Nachipa01.ui.screens.seller.BlueTickScreen
import selo.Nachipa01.ui.theme.SeloTheme

/** Opening the verified badge and agent commission screens must never crash (seller and agent, live-shaped data). */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w400dp-h860dp-xxhdpi")
class BadgeAgencyCrashTest {
    @get:Rule val rule = createComposeRule()

    private class Live(val d: DemoBackend) : selo.Nachipa01.data.repo.Backend by d {
        override suspend fun blueTick() = BlueTickInfo(true, "K 500.00", 365, "1 to 7 days", "The fee is non-refundable.", false, "NONE", null, 0, false, true, null,
            listOf("Blue tick next to your name in the feed, search and your shop", "Your listings rank higher"), null)
    }
    private fun state(role: Role): AppState { val d = DemoBackend(); val u = DemoData.demoUser(role, "+260971234512"); d.session = u
        return AppState(Live(d)).also { it.signedIn(u) } }

    private fun open(role: Role, name: String, content: @androidx.compose.runtime.Composable () -> Unit) {
        val s = state(role)
        rule.setContent { SeloTheme { CompositionLocalProvider(LocalAppState provides s) { content() } } }
        rule.mainClock.advanceTimeBy(1500); rule.waitForIdle()
        rule.onRoot().captureRoboImage("build/outputs/roborazzi/$name.png")
    }

    @Test fun sellerBadge() = open(Role.SELLER, "CR1-seller-badge") { BlueTickScreen {} }
    @Test fun agentBadge() = open(Role.AGENT, "CR2-agent-badge") { BlueTickScreen {} }
    @Test fun sellerAgreements() = open(Role.SELLER, "CR3-seller-agency") { AgencyScreen(false) {} }
    @Test fun agentSales() = open(Role.AGENT, "CR4-agent-sales") { AgencyScreen(true) {} }
    @Test fun agentAgreements() = open(Role.AGENT, "CR5-agent-agency") { AgencyScreen(false) {} }
    @Test fun sellerStatement() = open(Role.SELLER, "CR6-statement") { selo.Nachipa01.ui.payments.StatementScreen {} }
    @Test fun sellerProfiles() = open(Role.SELLER, "CR7-seller-profiles") { selo.Nachipa01.ui.screens.seller.SellerProfilesScreen {} }
}
