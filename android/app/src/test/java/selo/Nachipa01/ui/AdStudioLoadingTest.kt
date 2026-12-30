package selo.Nachipa01.ui

import android.app.Activity
import android.content.Intent
import android.graphics.Bitmap
import android.net.Uri
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.activity.result.ActivityResultRegistry
import androidx.activity.result.ActivityResultRegistryOwner
import androidx.activity.result.contract.ActivityResultContract
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithContentDescription
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.core.app.ActivityOptionsCompat
import com.github.takahirom.roborazzi.captureRoboImage
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.RuntimeEnvironment
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import selo.Nachipa01.data.model.Listing
import selo.Nachipa01.data.model.Role
import selo.Nachipa01.data.repo.Backend
import selo.Nachipa01.data.repo.BackendException
import selo.Nachipa01.data.repo.DemoAuto
import selo.Nachipa01.data.repo.DemoBackend
import selo.Nachipa01.data.repo.DemoData
import selo.Nachipa01.data.repo.DemoProperty
import selo.Nachipa01.domain.adstudio.AdDesign
import selo.Nachipa01.domain.adstudio.AdShot
import selo.Nachipa01.domain.adstudio.AdText
import selo.Nachipa01.ui.screens.seller.*
import selo.Nachipa01.ui.theme.SeloTheme
import java.io.ByteArrayOutputStream
import java.net.ServerSocket
import java.util.concurrent.atomic.AtomicBoolean

/** Ad Studio opening: slow network, offline, broken photo addresses, restored drafts, slow cut-outs. It must never spin for ever. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w360dp-h780dp-xxhdpi")
class AdStudioLoadingTest {
    @get:Rule val rule = createComposeRule()
    private val ctx get() = RuntimeEnvironment.getApplication()
    private var server: ServerSocket? = null
    @After fun stop() { server?.close() }

    private fun pic(w: Int = 800, h: Int = 600) = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888).apply { eraseColor(0xFF4488AA.toInt()) }
    private val ok: suspend (String) -> PhotoLoad = { PhotoLoad(pic()) }
    private val noCut: suspend (Bitmap) -> Bitmap? = { null }
    private fun urls(n: Int) = (1..n).map { "https://photos.test/$it.jpg" }

    private inner class Fake(val demo: DemoBackend = DemoBackend(), val photos: List<String?> = urls(3), val online: AtomicBoolean = AtomicBoolean(true), val hang: Boolean = false) : Backend by demo {
        suspend fun gate() { if (hang) awaitCancellation(); if (!online.get()) throw BackendException("No connection") }
        override suspend fun property(name: String, data: Map<String, Any?>): Map<*, *> { gate()
            return if (name != "re_listing") DemoProperty.answer(name, data) else DemoProperty.answer(name, mapOf("id" to "p1")) +
                mapOf("title" to "3 Bedroom House in Makeni", "owner" to true, "media" to mapOf("photos" to photos.map { mapOf("url" to it) })) }
        override suspend fun auto(name: String, data: Map<String, Any?>): Map<*, *> { gate()
            return if (name != "auto_vehicle") DemoAuto.answer(name, data) else DemoAuto.answer(name, data) + mapOf("media" to mapOf("originals" to photos.map { mapOf("url" to it) })) }
        override suspend fun listing(id: String): Listing? { gate(); return Listing("l1", "s1", "Mary's Shop", "Red dress", "Cotton", 25_000, "Fashion", "Lusaka", photoUrls = photos.filterNotNull()) }
        override suspend fun motion(name: String, data: Map<String, Any?>): Map<*, *> { gate(); return emptyMap<String, Any>() }
    }

    private fun open(id: String, b: Fake, load: suspend (String) -> PhotoLoad = ok, cut: suspend (Bitmap) -> Bitmap? = noCut, picks: List<String> = listOf("content://phone/1")) {
        val state = AppState(b); DemoData.demoUser(Role.SELLER, "+260971234513").let { state.signedIn(it); b.demo.session = it }
        val reg = object : ActivityResultRegistryOwner { override val activityResultRegistry = object : ActivityResultRegistry() {
            override fun <I, O> onLaunch(requestCode: Int, contract: ActivityResultContract<I, O>, input: I, options: ActivityOptionsCompat?) {
                dispatchResult(requestCode, Activity.RESULT_OK, Intent().setData(Uri.parse(picks.first()))) } } }
        rule.mainClock.autoAdvance = false   // the live preview never stops moving
        rule.setContent { SeloTheme { CompositionLocalProvider(LocalAppState provides state, LocalActivityResultRegistryOwner provides reg) { AdStudioScreen(id, {}, load, cut) } } }
    }
    private fun has(t: String) = rule.onAllNodesWithText(t, substring = true, ignoreCase = true).fetchSemanticsNodes().isNotEmpty()
    private fun previewing() = rule.onAllNodesWithContentDescription("Ad preview").fetchSemanticsNodes().isNotEmpty()
    /** Real time for background work, test time for the screen's clocks and time limits. */
    private fun until(what: String, ms: Long = 15_000, ok: () -> Boolean) {
        val end = System.currentTimeMillis() + ms
        while (System.currentTimeMillis() < end) { if (ok()) return; Thread.sleep(20); rule.mainClock.advanceTimeBy(32) }
        rule.onRoot().captureRoboImage("build/outputs/roborazzi/ASL-failed-${what.take(12).replace(' ', '-')}.png"); throw AssertionError("Never happened: $what")
    }
    private fun shot(n: String) = rule.onRoot().captureRoboImage("build/outputs/roborazzi/$n.png")

    @Test fun theReportedCase_brokenAddressesThenAddingAPhoto() {
        open("property:p1", Fake(), { if (it.startsWith("content")) PhotoLoad(pic()) else PhotoLoad(null, PhotoFault.MISSING) })
        until("a specific message") { has("None of the 3 photos of your property could be opened") }
        shot("ASL1-broken-addresses")
        assertTrue(has("Try again") && has("Add photos"))
        rule.onNodeWithText("Add photos", ignoreCase = true).performClick()
        until("studio opens on the added photo") { previewing() }
        assertTrue(has("3 of your 4 photos couldn't be opened"))
        shot("ASL2-added-photo")
    }

    @Test fun opensWithTheFirstPhotoWhileOthersAreStillLoading_everyKindOfListing() {
        val slowOnes: suspend (String) -> PhotoLoad = { if (!it.endsWith("/2.jpg")) awaitCancellation() else PhotoLoad(pic()) }
        var id by mutableStateOf("property:p1")
        val b = Fake(); val state = AppState(b); DemoData.demoUser(Role.SELLER, "+260971234513").let { state.signedIn(it); b.demo.session = it }
        rule.mainClock.autoAdvance = false   // the live preview never stops moving
        rule.setContent { SeloTheme { CompositionLocalProvider(LocalAppState provides state) { androidx.compose.runtime.key(id) { AdStudioScreen(id, {}, slowOnes, { awaitCancellation() }) } } } }
        for (next in listOf("property:p1", "vehicle:demo1", "l1")) {
            id = next
            until("$next opens on one photo", 6_000) { previewing() && has("Loading 2 more photos") }
        }
        shot("ASL3-first-photo")
    }

    @Test fun frameIsThereBeforeAnythingLoads_andAServerThatNeverAnswersEndsInTryAgain() {
        open("property:p1", Fake(hang = true))
        assertTrue(has("Selo AI is preparing your studio")); shot("ASL4-frame")
        rule.mainClock.advanceTimeBy(26_000)
        until("message") { has("Couldn't open this property") && has("Try again") }
    }

    @Test fun offlineThenBackOnline() {
        val b = Fake(online = AtomicBoolean(false)); open("vehicle:demo1", b)
        until("offline message") { has("Couldn't open this car") }
        b.online.set(true)
        rule.onNodeWithText("Try again", ignoreCase = true).performClick()
        until("studio") { previewing() }
    }

    @Test fun photosTheServerListsWithoutAddressesAreNotReportedAsMissingPhotos() {
        open("property:p1", Fake(photos = listOf(null, null)))
        until("message") { has("None of the 2 photos of your property could be opened") }
    }

    @Test fun noPhotosAtAllAsksForPhotos() {
        open("l1", Fake(photos = emptyList()))
        until("message") { has("Add a photo of your product to start.") }
        rule.onNodeWithText("Add photos", ignoreCase = true).performClick()
        until("studio") { previewing() }
    }

    @Test fun savedDesignOpensOfflineAndKeepsEveryShotOnItsPhoto() {
        val d = AdDesign(shots = listOf(AdShot(2), AdShot(0)), text = AdText(headline = "My own words", layout = "listing_card", price = "K1"))
        AdDraftStore.save(ctx, "l1", d, emptyList(), urls(3))
        open("l1", Fake(online = AtomicBoolean(false)))
        until("saved design") { previewing() && has("Your saved design") }
        until("says the details didn't refresh") { has("Couldn't open this listing") }
        assertEquals(listOf(2, 0), AdDraftStore.load(ctx, "l1")!!.design.shots.map { it.source })
    }

    @Test fun olderDraftWhosePhotosAreGoneStillEndsInAMessage() {
        ctx.getSharedPreferences("ad_studio", 0).edit().putString("ad_l1", org.json.JSONObject().put("design", AdDesign(shots = listOf(AdShot(3))).toJson())
            .put("extra", org.json.JSONArray(listOf("content://gone/1"))).toString()).commit()
        open("l1", Fake(photos = emptyList()), { throw SecurityException("no longer allowed") })
        until("message") { has("The photo of your product couldn't be opened") }
    }

    @Test fun stuckCallThatIgnoresCancellationStillTimesOut() = runBlocking {
        val scope = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Job() + kotlinx.coroutines.Dispatchers.Default)
        val p = StudioPhotos(scope, { Thread.sleep(3_000); PhotoLoad(pic()) }, null, timeoutMs = 200)
        val t = System.currentTimeMillis(); p.show(urls(5), emptyList())
        while (p.pending > 0 && System.currentTimeMillis() - t < 2_500) delay(10)
        assertEquals(5, p.failed.size); assertTrue(p.failed.all { it.fault == PhotoFault.SLOW })
    }

    /** Photos that finish at the same moment must all be recorded: a lost one would show as "loading" for ever. */
    @Test fun photosFinishingTogetherAreAllRecorded() = runBlocking {
        val scope = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.Job() + kotlinx.coroutines.Dispatchers.Default)
        repeat(300) { round ->
            val p = StudioPhotos(scope, { PhotoLoad(null, PhotoFault.MISSING) }, null); p.show(urls(6), emptyList())
            val end = System.currentTimeMillis() + 2_000
            while (p.pending > 0 && System.currentTimeMillis() < end) delay(1)
            assertEquals("round $round", 6, p.failed.size)
        }
    }

    @Test fun shotsFollowTheirPhotos() {
        val d = AdDesign(shots = listOf(AdShot(0), AdShot(1), AdShot(3)))
        // Every web address corrected (same count), the seller's own photo is still last.
        assertEquals(listOf(0, 1, 3), d.followPhotos(listOf("a", "b", "c", "own"), listOf("A", "B", "C", "own"), true).shots.map { it.source })
        // One listing photo removed.
        assertEquals(listOf(0, 2), d.followPhotos(listOf("a", "b", "c", "own"), listOf("a", "c", "own"), false).shots.map { it.source })
        val slots = listOf(StudioSlot("a", false, fault = PhotoFault.SLOW), StudioSlot("b", false, selo.Nachipa01.domain.adstudio.AdAssets.source(pic(), null)), StudioSlot("c", false), StudioSlot("own", true))
        assertEquals(listOf(0), d.playable(slots).shots.map { it.source })
        assertEquals(0f, d.startOf(1, slots)); assertEquals(d.shots[1].seconds, d.startOf(2, slots))
    }

    @Test fun realLoader_downsamplesAndNamesTheProblem() = runBlocking {
        val png = ByteArrayOutputStream().also { pic(4000, 3000).compress(Bitmap.CompressFormat.PNG, 90, it) }.toByteArray()
        val s = ServerSocket(0, 20, java.net.InetAddress.getByName("127.0.0.1")).also { server = it }
        Thread { runCatching { while (true) s.accept().use { c ->
            val path = c.getInputStream().bufferedReader().let { r -> r.readLine().also { while (!r.readLine().isNullOrEmpty()) Unit } }.split(" ")[1]
            val (code, body) = when (path) { "/ok" -> "200 OK" to png; "/text" -> "200 OK" to "hello".toByteArray(); else -> "404 Not Found" to ByteArray(0) }
            c.getOutputStream().apply { write("HTTP/1.1 $code\r\nContent-Length: ${body.size}\r\nConnection: close\r\n\r\n".toByteArray()); write(body); flush() }
        } } }.start()
        val at = "http://127.0.0.1:${s.localPort}"
        val b = loadStudioPhoto(ctx, "$at/ok").bitmap!!
        assertTrue("${b.width}x${b.height}", b.width in 1000..1280)
        assertEquals(PhotoFault.MISSING, loadStudioPhoto(ctx, "$at/missing").fault)
        assertEquals(PhotoFault.UNREADABLE, loadStudioPhoto(ctx, "$at/text").fault)
        s.close()   // not reused below: a test running alongside may be given this port next
        assertEquals(PhotoFault.OFFLINE, loadStudioPhoto(ctx, "http://127.0.0.1:1/photo").fault)
    }
}
