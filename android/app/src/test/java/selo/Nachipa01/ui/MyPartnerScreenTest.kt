package selo.Nachipa01.ui

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.assertIsDisplayed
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
import selo.Nachipa01.ui.screens.account.MyPartnerScreen
import selo.Nachipa01.ui.theme.SeloTheme

/** A customer sees the partner they are linked to, and how to reach them for support. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w360dp-h780dp-xxhdpi")
class MyPartnerScreenTest {
    @get:Rule val rule = createComposeRule()

    @Test fun showsThePartnerAndItsContacts() {
        val demo = DemoBackend()
        val s = AppState(demo)
        DemoData.demoUser(Role.BUYER, "+260971234514").let { s.signedIn(it); demo.session = it }
        rule.setContent { SeloTheme { CompositionLocalProvider(LocalAppState provides s) { MyPartnerScreen {} } } }
        rule.waitUntil(5_000) { runCatching { rule.onNodeWithText("Copperbelt Partners").assertIsDisplayed() }.isSuccess }
        rule.onNodeWithText("Contact your partner").assertIsDisplayed()
        rule.onNodeWithText("Call +260977000111").assertIsDisplayed()
        rule.onRoot().captureRoboImage("build/outputs/roborazzi/PT1-my-partner.png")
    }
}
