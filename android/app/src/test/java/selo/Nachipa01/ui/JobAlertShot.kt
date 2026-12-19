package selo.Nachipa01.ui

import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import com.github.takahirom.roborazzi.captureRoboImage
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import selo.Nachipa01.push.JobAlertScreen
import selo.Nachipa01.ui.theme.SeloTheme

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w360dp-h780dp-xxhdpi")
class JobAlertShot {
    @get:Rule val rule = createComposeRule()

    @Test fun fullScreenJobAlert() {
        var viewed = false
        rule.setContent { SeloTheme { JobAlertScreen("New delivery job", "Your Earnings: K25.00 · Lilanda → Woodlands · Under 1 kg", onView = { viewed = true }, onLater = {}) } }
        rule.onNodeWithText("New delivery job").assertIsDisplayed()
        rule.onRoot().captureRoboImage("build/outputs/roborazzi/JA1-job-alert.png")
        rule.onNodeWithText("View job").performClick()
        assertTrue(viewed)
    }
}
