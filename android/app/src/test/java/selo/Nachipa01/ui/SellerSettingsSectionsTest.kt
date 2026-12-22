package selo.Nachipa01.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import com.github.takahirom.roborazzi.captureRoboImage
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import selo.Nachipa01.data.model.Role
import selo.Nachipa01.data.repo.DemoBackend
import selo.Nachipa01.data.repo.DemoData
import selo.Nachipa01.ui.screens.seller.SellerSettings
import selo.Nachipa01.ui.theme.SeloTheme

/** Seller settings: headings only until tapped, like Account & support. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w400dp-h1600dp-xxhdpi")
class SellerSettingsSectionsTest {
    @get:Rule val rule = createComposeRule()

    private fun show() {
        val d = DemoBackend(); val u = DemoData.demoUser(Role.SELLER, "+260971234512"); d.session = u
        val s = AppState(d).also { it.signedIn(u) }
        rule.setContent { SeloTheme { CompositionLocalProvider(LocalAppState provides s) { Column(Modifier.verticalScroll(rememberScrollState())) { SellerSettings({}) } } } }
        rule.waitForIdle()
    }

    @Test fun closedUntilTapped() {
        show()
        listOf("Business profile", "Payments", "Shop location", "Notifications", "Verified seller badge", "Sales agents").forEach { rule.onNodeWithText(it).assertExists() }
        rule.onNodeWithText("Mobile Money").assertDoesNotExist()
        rule.onNodeWithText("New likes").assertDoesNotExist()
        rule.onNodeWithText("Business name").assertDoesNotExist()
        rule.onRoot().captureRoboImage("build/outputs/roborazzi/SS1-settings-closed.png")
    }

    @Test fun tapOpensOneAtATime() {
        show()
        rule.onNodeWithText("Payments").performScrollTo().performClick(); rule.waitForIdle()
        rule.onNodeWithText("Mobile Money").assertExists()
        rule.onRoot().captureRoboImage("build/outputs/roborazzi/SS2-settings-payments-open.png")
        rule.onNodeWithText("Notifications").performScrollTo().performClick(); rule.waitForIdle()
        rule.onNodeWithText("New likes").assertExists()
        rule.onNodeWithText("Mobile Money").assertDoesNotExist()
        rule.onNodeWithText("Notifications").performScrollTo().performClick(); rule.waitForIdle()
        rule.onNodeWithText("New likes").assertDoesNotExist()
    }

    @Test fun groupsSwitchWithHeadings() {
        show()
        rule.onNodeWithText("Log out").assertDoesNotExist()
        rule.onNodeWithText("Real estate · my properties").assertDoesNotExist()
        rule.onNodeWithText("Sell more").performClick(); rule.waitForIdle()
        rule.onNodeWithText("Real estate · my properties").assertExists()
        rule.onNodeWithText("Business profile").assertDoesNotExist()
        rule.onRoot().captureRoboImage("build/outputs/roborazzi/SS3-settings-sell-more.png")
        rule.onNodeWithText("Account & support").performScrollTo().performClick(); rule.waitForIdle()
        rule.onNodeWithText("Log out").assertExists()
        rule.onNodeWithText("Support", substring = false).assertExists()
        rule.onRoot().captureRoboImage("build/outputs/roborazzi/SS4-settings-account.png")
        rule.onNodeWithText("Parcels").performScrollTo().performClick(); rule.waitForIdle()
        rule.onNodeWithText("Send a parcel", substring = true).assertExists()
    }
}
