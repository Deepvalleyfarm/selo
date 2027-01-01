package selo.Nachipa01.ui

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.runtime.saveable.rememberSaveableStateHolder
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import com.github.takahirom.roborazzi.captureRoboImage
import androidx.compose.ui.test.onRoot
import kotlinx.coroutines.CompletableDeferred
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import selo.Nachipa01.data.model.AccountStatus
import selo.Nachipa01.data.model.FeedPage
import selo.Nachipa01.data.model.Listing
import selo.Nachipa01.data.model.Role
import selo.Nachipa01.data.model.SellerDashboard
import selo.Nachipa01.data.model.SessionUser
import selo.Nachipa01.data.repo.*
import selo.Nachipa01.ui.nav.SeloNavHost
import selo.Nachipa01.ui.theme.SeloTheme

/** Opening the app: the right first screen straight away, saved content before the network, every screen reachable. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w360dp-h780dp-xxhdpi")
class StartupTest {
    @get:Rule val rule = createComposeRule()
    private val ctx get() = RuntimeEnvironment.getApplication()
    private fun listing(id: String, title: String) = Listing(id, "s1", "Mary's Shop", title, "", 25_000, "Fashion", "Lusaka")

    private inner class Fake(val demo: DemoBackend = DemoBackend(), var user: SessionUser? = null, val gate: CompletableDeferred<Unit>? = null,
                             val feedGate: CompletableDeferred<Unit>? = null, val failing: Boolean = false, val leftSignedOut: Boolean = false) : Backend by demo {
        var restores = 0
        override fun lastSignedOut() = leftSignedOut
        override suspend fun restoreSession(): SessionUser? { restores++; gate?.await(); return user.also { demo.session = it } }
        override suspend fun savedFeed(count: Int) = listOf(listing("old1", "Seen yesterday"), listing("old2", "Also seen"))
        override suspend fun feed(sessionId: String?, count: Int): FeedPage { feedGate?.await(); if (failing) throw BackendException(NETWORK_ERROR); return FeedPage("s", listOf(listing("n1", "Fresh today")), "control") }
        override suspend fun sellerDashboard(): SellerDashboard { if (failing) throw BackendException(NETWORK_ERROR); return demo.sellerDashboard() }
    }
    private fun has(t: String) = rule.onAllNodesWithText(t, substring = true, ignoreCase = true).fetchSemanticsNodes().isNotEmpty()
    private fun until(what: String, ms: Long = 10_000, ok: () -> Boolean) {
        val end = System.currentTimeMillis() + ms
        while (System.currentTimeMillis() < end) { if (ok()) return; Thread.sleep(15); rule.mainClock.advanceTimeBy(32) }
        rule.onRoot().captureRoboImage("build/outputs/roborazzi/START-failed.png"); throw AssertionError("Never happened: $what")
    }
    private fun start(b: Fake): AppState {
        val st = AppState(b); rule.mainClock.autoAdvance = false
        rule.setContent { SeloTheme { CompositionLocalProvider(LocalAppState provides st) { SeloNavHost({}) } } }
        return st
    }

    @Test fun signedInPersonGoesStraightHomeAndSeesSavedProductsBeforeTheServerAnswers() {
        val server = CompletableDeferred<Unit>(); var sawLogin = false
        val st = start(Fake(user = DemoData.demoUser(Role.BUYER, "+260971234513"), feedGate = server))
        until("saved product") { sawLogin = sawLogin || has("Forgot PIN"); has("Seen yesterday") }
        assertFalse("log in must not flash", sawLogin); assertNotNull(st.session.value)
        rule.onRoot().captureRoboImage("build/outputs/roborazzi/START1-saved-feed.png")
        server.complete(Unit); rule.mainClock.advanceTimeBy(500)
        assertTrue("the card being looked at stays", has("Seen yesterday"))
    }

    @Test fun nobodySignedInSeesLogIn() { val st = start(Fake()); until("log in") { has("Forgot PIN") }; assertNull(st.session.value) }

    /** Left signed out: log in is there without waiting for Firebase, and a session it still knows about opens home after all. */
    @Test fun leftSignedOutOpensLogInAtOnceButFirebaseStillDecides() {
        val g = CompletableDeferred<Unit>(); val st = start(Fake(user = DemoData.demoUser(Role.BUYER, "+260971234513"), gate = g, leftSignedOut = true))
        rule.mainClock.advanceTimeByFrame(); assertTrue(has("Forgot PIN")); assertNull(st.session.value)
        g.complete(Unit); until("home") { has("Mary's Shop") }
    }

    @Test fun slowProfileShowsLogInThenHome() {
        val g = CompletableDeferred<Unit>(); start(Fake(user = DemoData.demoUser(Role.BUYER, "+260971234513"), gate = g))
        until("log in meanwhile") { has("Forgot PIN") }
        g.complete(Unit); until("home") { has("Mary's Shop") }
    }

    @Test fun screensPreparedLaterCanBeOpened() {
        val st = start(Fake(user = DemoData.demoUser(Role.BUYER, "+260971234513")))
        st.navRequest.value = "statement"   // asked for before the other screens are ready, like a notification tap
        until("statement") { st.navRequest.value == null && has("statement") }
    }

    /** Signed out by another phone, then rotated: the session from when the app started must not come back. */
    @Test fun rotatingAfterBeingSignedOutDoesNotSignBackIn() {
        val b = Fake(user = DemoData.demoUser(Role.BUYER, "+260971234513")); val st = AppState(b); rule.mainClock.autoAdvance = false
        val shown = mutableStateOf(true)
        rule.setContent { val saved = rememberSaveableStateHolder()
            SeloTheme { CompositionLocalProvider(LocalAppState provides st) { if (shown.value) saved.SaveableStateProvider("app") { SeloNavHost({}) } } } }
        until("home") { has("Mary's Shop") }
        b.user = null; st.session.value = null
        listOf(false, true).forEach { shown.value = it; Snapshot.sendApplyNotifications(); rule.mainClock.advanceTimeBy(100) }
        until("asked again") { b.restores == 2 }; rule.mainClock.advanceTimeBy(500)
        assertNull(st.session.value)
    }

    @Test fun sellerHomeOfflineEndsInAMessageNotASpinner() {
        start(Fake(user = DemoData.demoUser(Role.SELLER, "+260971234513"), failing = true))
        until("message") { has("Couldn't load your sales figures") }
    }

    @Test fun savedSessionIsOnlyUsedForTheAccountFirebaseSaysIsSignedIn() {
        val u = DemoData.demoUser(Role.SELLER, "+260971234513").copy(status = AccountStatus.PENDING_KYC, photoUrl = null)
        val s = SavedSession(ctx); s.save(u)
        assertEquals(u, SavedSession(ctx).load(u.uid)); assertNull(s.load("someone-else"))
        assertFalse(s.signedOut); s.clear(); assertNull(s.load(u.uid)); assertTrue(SavedSession(ctx).signedOut); s.save(u); assertFalse(s.signedOut)
    }

    @Test fun screenCacheKeepsNestedAnswersPerAccount() {
        val c = ScreenCache(ctx); val a = mapOf("rails" to listOf(mapOf("id" to "deals", "items" to listOf(mapOf("id" to "l1", "priceNgwee" to 100, "x" to null)))))
        c.save("u1", "home_rails", a)
        val back = c.load("u1", "home_rails")!!
        assertEquals("l1", (((back["rails"] as List<*>)[0] as Map<*, *>)["items"] as List<*>).let { (it[0] as Map<*, *>)["id"] })
        assertNull(c.load("u2", "home_rails")); c.clear(); assertNull(c.load("u1", "home_rails"))
    }
}
