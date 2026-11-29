package selo.Nachipa01.ui

import androidx.activity.ComponentActivity
import androidx.compose.foundation.layout.Column
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.test.junit4.createAndroidComposeRule
import androidx.compose.ui.test.onNodeWithText
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import selo.Nachipa01.data.model.OtpChallenge
import selo.Nachipa01.data.repo.Backend
import selo.Nachipa01.data.repo.BackendException
import selo.Nachipa01.data.repo.DemoBackend
import selo.Nachipa01.ui.screens.auth.OtpVerification
import selo.Nachipa01.ui.theme.SeloTheme

/** Leaving and re-opening "Verify your number" must not request another SMS (it used up the 3-per-10-minutes limit). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [35])
class OtpResendTest {
    @get:Rule val rule = createAndroidComposeRule<ComponentActivity>()

    private class Counting(private val d: DemoBackend, var fail: String? = null) : Backend by d {
        var sends = 0
        override suspend fun sendSignupOtp(msisdn: String, appContext: String): OtpChallenge {
            sends++; fail?.let { throw BackendException(it) }; return OtpChallenge("pin-$sends", 60)
        }
    }

    @Test fun reopeningTheStepReusesTheCodeAlreadySent() {
        val backend = Counting(DemoBackend()); val app = AppState(backend); val shown = mutableStateOf(true)
        rule.setContent { SeloTheme { CompositionLocalProvider(LocalAppState provides app) { Column { if (shown.value) OtpVerification("+260961665483", false) {} } } } }
        rule.waitForIdle()
        rule.runOnUiThread { shown.value = false }; rule.waitForIdle()   // Back
        rule.runOnUiThread { shown.value = true }; rule.waitForIdle()    // Next again
        rule.runOnUiThread { shown.value = false }; rule.waitForIdle()
        rule.runOnUiThread { shown.value = true }; rule.waitForIdle()
        assertEquals(1, backend.sends)
        rule.onNodeWithText("Code expires in", substring = true).assertExists()
    }

    @Test fun aRefusedRequestPausesResendForTheTimeTheServerGives() {
        val backend = Counting(DemoBackend(), fail = "Too many codes requested for this number. Try again in 7 minutes.")
        val app = AppState(backend)
        rule.setContent { SeloTheme { CompositionLocalProvider(LocalAppState provides app) { Column { OtpVerification("+260961665483", false) {} } } } }
        rule.waitForIdle()
        rule.onNodeWithText("Try again in 7 minutes", substring = true).assertExists()
        rule.onNodeWithText("Resend in 7:00", substring = true).assertExists()
        assertEquals(1, backend.sends)
    }
}
