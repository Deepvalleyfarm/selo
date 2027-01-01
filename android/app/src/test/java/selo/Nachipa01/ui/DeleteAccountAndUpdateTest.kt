package selo.Nachipa01.ui

import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.test.*
import androidx.compose.ui.test.junit4.createComposeRule
import com.github.takahirom.roborazzi.captureRoboImage
import org.junit.Assert.*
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
import selo.Nachipa01.domain.UpdatePolicy
import selo.Nachipa01.ui.screens.account.DeleteAccountScreen
import selo.Nachipa01.ui.theme.SeloTheme

/** Deleting an account, and the screen an unsupported version shows. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w360dp-h780dp-xxhdpi")
class DeleteAccountAndUpdateTest {
    @get:Rule val rule = createComposeRule()

    private class Fake(val demo: DemoBackend, val check: DeletionCheck) : Backend by demo {
        var deletedWith: Pair<String, Boolean>? = null
        override suspend fun deletionCheck() = check
        override suspend fun deleteAccount(pin: String, acceptSmallBalance: Boolean): DeletionResult { deletedWith = pin to acceptSmallBalance; return DeletionResult.Deleted }
    }

    private fun show(check: DeletionCheck): Pair<AppState, Fake> {
        val demo = DemoBackend(); val u = DemoData.demoUser(Role.SELLER, "+260971234512"); demo.session = u
        val b = Fake(demo, check); val s = AppState(b).also { it.signedIn(u); it.rememberedMsisdn.value = u.msisdn }
        rule.setContent { SeloTheme { CompositionLocalProvider(LocalAppState provides s) { DeleteAccountScreen {} } } }
        rule.waitUntil(5_000) { rule.onAllNodesWithText("Deleted straight away").fetchSemanticsNodes().isNotEmpty() }
        return s to b
    }

    @Test fun openWorkIsExplainedAndNothingCanBeDeleted() {
        show(DeletionCheck(blockers = listOf(DeletionBlocker("Orders in progress", "Wait until they are delivered and completed, or cancel them.", 2))))
        rule.onNodeWithText("Orders in progress (2)").assertExists()
        rule.onNodeWithText("DELETE MY ACCOUNT").assertDoesNotExist()
        rule.onRoot().captureRoboImage("build/outputs/roborazzi/DA1-blocked.png")
    }

    @Test fun pinAndConfirmationThenBackToWelcome() {
        val (s, b) = show(DeletionCheck(balanceNgwee = 850, smallBalance = true))
        rule.onRoot().captureRoboImage("build/outputs/roborazzi/DA2-small-balance.png")
        rule.onNode(hasSetTextAction()).performScrollTo().performTextInput("24680")
        rule.onNodeWithText("DELETE MY ACCOUNT").performScrollTo().performClick(); rule.waitForIdle()
        rule.onNodeWithText("Delete your account?").assertDoesNotExist() // the balance box isn't ticked yet
        rule.onNodeWithText("Delete my account without paying out this balance").performScrollTo().performClick()
        rule.onNodeWithText("DELETE MY ACCOUNT").performScrollTo().performClick(); rule.waitForIdle()
        assertNull(b.deletedWith)
        rule.onAllNodesWithText("Delete account").onLast().performClick()
        rule.waitUntil(5_000) { s.session.value == null }
        assertEquals("24680" to true, b.deletedWith)
        assertNull(s.rememberedMsisdn.value); assertEquals("welcome", s.navRequest.value)
    }

    private fun gate(policy: UpdatePolicy, ready: Boolean = false, onUpdate: () -> Unit = {}) {
        val s = AppState(DemoBackend())
        rule.setContent { SeloTheme { CompositionLocalProvider(LocalAppState provides s) { UpdateGate(policy, 103, ready, onUpdate, {}, {}) { BasicText("The app") } } } }
    }

    @Test fun unsupportedVersionOnlyOffersTheUpdate() {
        var opened = 0
        gate(UpdatePolicy(minVersionCode = 1011)) { opened++ }
        rule.onNodeWithText("The app").assertDoesNotExist()
        rule.onNodeWithText("Update SeloNaChipa to continue").assertIsDisplayed()
        rule.onRoot().captureRoboImage("build/outputs/roborazzi/UP1-update-required.png")
        rule.onNodeWithText("UPDATE ON GOOGLE PLAY").performClick(); assertEquals(1, opened)
    }

    @Test fun noLimitShowsTheApp() { gate(UpdatePolicy.NONE); rule.onNodeWithText("The app").assertIsDisplayed() }

    @Test fun aDownloadedUpdateWaitsForARestart() {
        gate(UpdatePolicy.NONE, ready = true)
        rule.onNodeWithText("The app").assertIsDisplayed(); rule.onNodeWithText("Restart").assertIsDisplayed()
        rule.onRoot().captureRoboImage("build/outputs/roborazzi/UP2-update-ready.png")
    }
}
