package selo.Nachipa01.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.unit.dp
import com.github.takahirom.roborazzi.captureRoboImage
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import selo.Nachipa01.data.model.Role
import selo.Nachipa01.data.repo.DemoBackend
import selo.Nachipa01.domain.SecurityQuestions
import selo.Nachipa01.ui.screens.auth.RegState
import selo.Nachipa01.ui.screens.auth.pagesFor
import selo.Nachipa01.ui.theme.SeloTheme

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w360dp-h780dp-xxhdpi")
class RiderLicencePageShot {
    @get:Rule val rule = createComposeRule()

    @Test fun licencePageAcceptsDayFirstDatesAndFlagsAWrongYear() {
        val s = RegState(Role.RIDER).apply { set("operatorType", "CAR"); set("vehicleType", "Car"); set("licenceClass", "C1"); set("licenceExpiry", "26/03/3029"); set("licenceNumber", "50524753") }
        val page = pagesFor(Role.RIDER, SecurityQuestions.BANK).first { it.title == "Licence & photo" }
        rule.setContent { SeloTheme { CompositionLocalProvider(LocalAppState provides AppState(DemoBackend())) {
            Column(Modifier.background(Color.White).padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) { page.body(s) } } } }
        rule.onNodeWithText("Check the year of the licence expiry date: 26/03/3029 is more than 15 years away.").assertIsDisplayed()
        rule.onRoot().captureRoboImage("build/outputs/roborazzi/RL1-licence-wrong-year.png")
        s.set("licenceExpiry", "26/03/2029")
        rule.waitForIdle()
        rule.onRoot().captureRoboImage("build/outputs/roborazzi/RL2-licence-ok.png")
    }
}
