package selo.Nachipa01.ui

import android.net.Uri
import androidx.activity.compose.LocalActivityResultRegistryOwner
import androidx.activity.result.ActivityResultRegistry
import androidx.activity.result.ActivityResultRegistryOwner
import androidx.activity.result.contract.ActivityResultContract
import androidx.compose.foundation.layout.size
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
import androidx.compose.ui.unit.dp
import androidx.core.app.ActivityOptionsCompat
import com.github.takahirom.roborazzi.captureRoboImage
import org.junit.After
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
import selo.Nachipa01.data.repo.BackendException
import selo.Nachipa01.data.repo.DemoBackend
import selo.Nachipa01.data.repo.DemoData
import selo.Nachipa01.data.repo.DemoProperty
import selo.Nachipa01.ui.screens.property.PropertyEditScreen
import selo.Nachipa01.ui.screens.property.PropertyImage
import selo.Nachipa01.ui.screens.property.PropertySellerListingScreen
import selo.Nachipa01.ui.screens.property.PropertySellerScreen
import selo.Nachipa01.ui.theme.SeloTheme

/** Uploaded property photos are kept and seen: saved as soon as they upload, asked for when missing, and never a blank box. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w360dp-h780dp-xxhdpi")
class PropertyPhotosTest {
    @get:Rule val rule = createComposeRule()
    @After fun resetImages() = coil3.SingletonImageLoader.reset()

    /** The demo backend with one unpublished listing, recording saves; uploads and saves can be made to fail. */
    private class Fake(val demo: DemoBackend, val status: String, val photos: List<String>) : Backend by demo {
        var failUploads = 0; var failSaves = 0; var uploads = 0
        val saves = mutableListOf<Map<String, Any?>>()
        override suspend fun uploadMedia(uris: List<Uri>, onProgress: (Float) -> Unit): List<String> {
            uploads++
            if (failUploads-- > 0) throw BackendException("The connection dropped.")
            return uris.map { "/listing-uploads/me/b/${it.lastPathSegment}" }
        }
        override suspend fun property(name: String, data: Map<String, Any?>): Map<*, *> {
            if (name == "re_listingSave") { saves += data; if (failSaves-- > 0) throw BackendException("No network."); return mapOf("id" to "p1", "problems" to emptyList<String>()) }
            val r = DemoProperty.answer(name, data)
            if (name != "re_myListings") return r
            return r + ("listings" to (r["listings"] as List<*>).map { (it as Map<*, *>) + mapOf("status" to status, "photoCount" to photos.size, "photos" to photos, "coverUrl" to photos.firstOrNull(),
                "raw" to mapOf("purpose" to "SALE", "category" to "RESIDENTIAL", "title" to "Family home", "priceMinor" to 100_000, "media" to mapOf("photos" to photos.map { p -> mapOf("path" to p) })),
                "private" to emptyMap<String, Any>()) }.take(1))
        }
    }

    private fun render(b: Fake, name: String? = null, content: @androidx.compose.runtime.Composable () -> Unit) {
        val state = AppState(b)
        DemoData.demoUser(Role.SELLER, "+260971234513").let { state.signedIn(it); b.demo.session = it }
        val picker = object : ActivityResultRegistryOwner { override val activityResultRegistry = object : ActivityResultRegistry() {
            override fun <I, O> onLaunch(requestCode: Int, contract: ActivityResultContract<I, O>, input: I, options: ActivityOptionsCompat?) {
                dispatchResult(requestCode, listOf(Uri.parse("content://pics/a.jpg"), Uri.parse("content://pics/b.jpg"))) } } }
        rule.setContent { SeloTheme { CompositionLocalProvider(LocalAppState provides state, LocalActivityResultRegistryOwner provides picker) { content() } } }
        settle(); name?.let { shot(it) }
    }
    private fun settle() { rule.mainClock.advanceTimeBy(1_500); rule.waitForIdle() }
    private fun shot(name: String) = rule.onRoot().captureRoboImage("build/outputs/roborazzi/$name.png")
    private fun count(t: String) = rule.onAllNodesWithText(t, substring = true, ignoreCase = true).fetchSemanticsNodes().size
    private fun pick() { rule.onNodeWithText("0/5").performScrollTo().performClick(); settle() }
    private val sent = listOf(mapOf("path" to "listing-uploads/me/b/a.jpg"), mapOf("path" to "listing-uploads/me/b/b.jpg"))

    @Test fun photosAreSavedToTheDraftAsSoonAsTheyUpload() {
        val b = Fake(DemoBackend(), "DRAFT", emptyList())
        render(b) { PropertyEditScreen("p1", {}, {}, atPhotos = true) }
        pick()
        assertEquals(listOf(mapOf("id" to "p1", "photos" to sent)), b.saves)
        rule.onNodeWithText("Photos saved to this listing", substring = true).performScrollTo().assertIsDisplayed()
        shot("RE20-photos-saved")
    }

    @Test fun aFailedSaveSaysSoAndRetriesWithoutUploadingAgain() {
        val b = Fake(DemoBackend(), "DRAFT", emptyList()).apply { failSaves = 1 }
        render(b) { PropertyEditScreen("p1", {}, {}, atPhotos = true) }
        pick()
        rule.onNodeWithText("Your photos are uploaded but not saved yet. No network.").performScrollTo().assertIsDisplayed()
        shot("RE21-photos-not-saved")
        rule.onNodeWithText("Try again").performScrollTo().performClick(); settle()
        assertEquals(1, b.uploads)
        assertEquals(listOf(sent, sent), b.saves.map { it["photos"] })
        assertEquals(1, count("Photos saved to this listing"))
        assertEquals(0, count("not saved yet"))
    }

    @Test fun aFailedUploadKeepsThePickedPhotosForARetry() {
        val b = Fake(DemoBackend(), "DRAFT", emptyList()).apply { failUploads = 1 }
        render(b) { PropertyEditScreen("p1", {}, {}, atPhotos = true) }
        pick()
        assertTrue(b.saves.isEmpty()); assertEquals(1, count("Your photos didn't upload"))
        rule.onNodeWithText("Try again").performScrollTo().performClick(); settle()
        assertEquals(2, b.uploads); assertEquals(listOf(sent), b.saves.map { it["photos"] })
    }

    @Test fun aDraftWithoutPhotosAsksForThem() {
        val opened = mutableListOf<String>()
        render(Fake(DemoBackend(), "DRAFT", emptyList()), "RE22-draft-add-photos") { PropertySellerScreen("properties", {}) { opened += it } }
        rule.onNode(hasText("ADD PHOTOS")).performScrollTo().performClick()
        assertEquals(listOf("propertyEdit/p1?photos=1"), opened)
    }
    @Test fun manageListingAsksForMissingPhotosToo() {
        render(Fake(DemoBackend(), "PENDING_PAYMENT", emptyList())) { PropertySellerListingScreen("p1", {}, {}) }
        assertEquals(1, count("ADD PHOTOS"))
    }
    @Test fun aDraftWithPhotosDoesNotAsk() {
        render(Fake(DemoBackend(), "DRAFT", listOf("https://x.test/a.jpg"))) { PropertySellerListingScreen("p1", {}, {}) }
        assertEquals(0, count("ADD PHOTOS"))
    }

    @Test fun aPhotoThatCannotLoadShowsAMessageAndLoadsOnRetry() {
        var works = false
        coil3.SingletonImageLoader.setUnsafe { ctx -> coil3.ImageLoader.Builder(ctx).components { add(coil3.intercept.Interceptor { chain ->
            if (!works) coil3.request.ErrorResult(null, chain.request, IllegalStateException("404"))
            else coil3.request.SuccessResult(coil3.ColorImage(0xFF00AA00.toInt()), chain.request) }) }.build() }
        render(Fake(DemoBackend(), "DRAFT", emptyList()), "RE23-photo-failed") { PropertyImage("https://x.test/gone.jpg", Modifier.size(116.dp, 92.dp)) }
        rule.waitUntil(5_000) { count("Photo didn't load") == 1 }
        shot("RE23-photo-failed")
        works = true
        rule.onNodeWithText("Tap to retry").performClick(); settle()
        assertEquals(0, count("Photo didn't load"))
    }
}
