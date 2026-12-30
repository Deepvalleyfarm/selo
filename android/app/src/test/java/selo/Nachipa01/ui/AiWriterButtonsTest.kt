package selo.Nachipa01.ui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
import com.github.takahirom.roborazzi.captureRoboImage
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import selo.Nachipa01.data.model.Role
import selo.Nachipa01.data.repo.Backend
import selo.Nachipa01.data.repo.DemoBackend
import selo.Nachipa01.data.repo.DemoData
import selo.Nachipa01.ui.screens.auto.HireVehicleEditScreen
import selo.Nachipa01.ui.theme.SeloTheme

/** "Write it for me" on the hire vehicle form sends what's typed and fills the description. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w360dp-h780dp-xxhdpi")
class AiWriterButtonsTest {
    @get:Rule val rule = createComposeRule()
    private class Fake(val d: DemoBackend) : Backend by d {
        val asked = mutableListOf<Map<String, Any?>>()
        override suspend fun auto(name: String, data: Map<String, Any?>): Map<*, *> { if (name == "hire_aiDescribe") asked += data; return d.auto(name, data) }
    }
    private fun show(content: @Composable () -> Unit): Fake {
        val b = Fake(DemoBackend()); val st = AppState(b); DemoData.demoUser(Role.SELLER, "+260971234513").let { st.signedIn(it); b.d.session = it }
        rule.setContent { SeloTheme { CompositionLocalProvider(LocalAppState provides st) { content() } } }
        rule.mainClock.advanceTimeBy(1_500); rule.waitForIdle(); return b
    }

    @Test fun hireDescriptionIsWrittenFromTheForm() {
        val b = show { HireVehicleEditScreen("new", {}, {}) }
        val go = rule.onNodeWithText("Write it for me", substring = true)
        go.performScrollTo().performClick(); rule.waitForIdle(); assertTrue("asks for the make and model first", b.asked.isEmpty())
        rule.onNode(hasSetTextAction() and hasText("Make")).performScrollTo().performTextInput("Toyota")
        rule.onNode(hasSetTextAction() and hasText("Model")).performScrollTo().performTextInput("Hiace")
        go.performScrollTo().performClick(); rule.mainClock.advanceTimeBy(1_500); rule.waitForIdle()
        assertEquals("Toyota", b.asked.single()["make"])
        rule.onNodeWithText("Toyota Hiace for hire. Self-drive hire.", substring = true).performScrollTo()
        rule.onRoot().captureRoboImage("build/outputs/roborazzi/HIRE-ai.png")
    }
}
