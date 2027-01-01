package selo.Nachipa01.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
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
import selo.Nachipa01.data.repo.DemoProperty
import selo.Nachipa01.ui.screens.property.PropertySellerListingScreen
import selo.Nachipa01.ui.screens.property.PublishStep
import selo.Nachipa01.ui.theme.SeloTheme

/** Listing and renewing a property never ask for money; boosting is offered only on a live listing. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w360dp-h780dp-xxhdpi")
class PropertyFreeListingTest {
    @get:Rule val rule = createComposeRule()

    private class Recording(private val d: DemoBackend, val status: String) : Backend by d {
        val calls = mutableListOf<Pair<String, Map<String, Any?>>>()
        override suspend fun property(name: String, data: Map<String, Any?>): Map<*, *> {
            if (name !in listOf("re_fees", "re_myListings")) calls += name to data
            val r = DemoProperty.answer(name, data)
            if (name != "re_myListings") return r
            return r + ("listings" to (r["listings"] as List<*>).map { (it as Map<*, *>) + mapOf("status" to status, "featured" to false) })
        }
    }

    private fun manage(status: String, name: String? = null) = render(status, name) { PropertySellerListingScreen("p1", {}, {}) }
    private fun render(status: String, name: String?, content: @androidx.compose.runtime.Composable () -> Unit): Recording {
        val demo = DemoBackend(); val b = Recording(demo, status); val state = AppState(b)
        DemoData.demoUser(Role.SELLER, "+260971234513").let { state.signedIn(it); demo.session = it }
        rule.setContent { SeloTheme { CompositionLocalProvider(LocalAppState provides state) { content() } } }
        rule.mainClock.advanceTimeBy(1_500); rule.waitForIdle()
        name?.let { rule.onRoot().captureRoboImage("build/outputs/roborazzi/$it.png") }
        return b
    }
    private fun publish(status: String?, name: String? = null) = render(status ?: "DRAFT", name) { Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) { PublishStep("p1", "SALE", status) {} } }
    private fun none(vararg texts: String) = texts.forEach { assertEquals(it, 0, rule.onAllNodesWithText(it, substring = true, ignoreCase = true).fetchSemanticsNodes().size) }

    @Test fun publishStepSubmitsForFreeWithNoPaymentFields() {
        val b = publish(null, "RE15-publish-free")
        rule.onNodeWithText("Listing is free").assertIsDisplayed()
        none("Mobile money number", "Feature", "Boost", "Verified tick", "Total", "Pay ")
        rule.onNodeWithText("SUBMIT LISTING").performScrollTo().performClick(); rule.waitForIdle()
        assertEquals(listOf("re_listingSubmit" to mapOf<String, Any?>("id" to "p1")), b.calls)
        assertTrue(rule.onAllNodes(hasText("Your listing is submitted", substring = true)).fetchSemanticsNodes().isNotEmpty())
        none("Submit listing")
    }

    @Test fun editingALiveListingOnlySavesIt() {
        val b = publish("ACTIVE")
        rule.onNodeWithText("Your changes are saved.").assertIsDisplayed()
        none("Submit listing", "Mobile money number")
        assertTrue(b.calls.isEmpty())
    }

    @Test fun aListingLeftWaitingForItsFeeIsSubmittedForFree() {
        val b = manage("PENDING_PAYMENT", "RE16-manage-ready-to-submit")
        none("listing fee", "Mobile money number", "Boost this listing")
        rule.onNodeWithText("SUBMIT LISTING").performScrollTo().performClick(); rule.waitForIdle()
        assertEquals(listOf("re_listingSubmit"), b.calls.map { it.first })
    }

    @Test fun noBoostOnADraft() { manage("DRAFT"); none("Boost this listing", "Feature it", "Mobile money number") }
    @Test fun noBoostInReview() { manage("PENDING_REVIEW"); none("Boost this listing", "Submit listing", "Mobile money number") }
    @Test fun noBoostWhenPaused() { manage("PAUSED"); none("Boost this listing", "Mobile money number"); rule.onNodeWithText("Renew for free").performScrollTo().assertIsDisplayed() }

    @Test fun liveListingBoostsWithItsPriceAndSendsAnExplicitRequest() {
        val b = manage("ACTIVE")
        none("Mobile money number")
        rule.onNodeWithText("Boost this listing").performScrollTo().performClick(); rule.waitForIdle()
        rule.onNodeWithText("K200.00 for 14 days").performScrollTo().assertIsDisplayed()
        rule.onRoot().captureRoboImage("build/outputs/roborazzi/RE17-manage-boost.png")
        rule.onNodeWithText("PAY K200.00 TO BOOST").performScrollTo().performClick(); rule.waitForIdle()
        val (name, data) = b.calls.single()
        assertEquals("re_chargePay", name)
        assertEquals(true, data["boost"]); assertEquals("p1", data["listingId"])
    }

    @Test fun renewingAnExpiredListingIsFree() {
        val b = manage("EXPIRED")
        rule.onNodeWithText("Renew for free").performScrollTo().performClick(); rule.waitForIdle()
        assertEquals(listOf("re_listingStatus" to mapOf<String, Any?>("id" to "p1", "action" to "renew")), b.calls)
        none("Mobile money number", "Boost this listing")
    }
}
