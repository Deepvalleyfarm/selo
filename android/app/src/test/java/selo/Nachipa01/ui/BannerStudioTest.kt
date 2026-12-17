package selo.Nachipa01.ui

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import androidx.navigation.compose.rememberNavController
import com.github.takahirom.roborazzi.captureRoboImage
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import selo.Nachipa01.data.model.Advert
import selo.Nachipa01.data.model.Role
import selo.Nachipa01.data.repo.DemoBackend
import selo.Nachipa01.data.repo.DemoData
import selo.Nachipa01.ui.components.AdvertBanner
import selo.Nachipa01.ui.components.openAdvert
import selo.Nachipa01.ui.components.priceLine
import selo.Nachipa01.ui.screens.buyer.BuyerShell
import selo.Nachipa01.ui.theme.SeloTheme

/** Banner studio banners: templates render in the app, buttons open the right place, placements and end dates apply. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w360dp-h780dp-xxhdpi")
class BannerStudioTest {
    @get:Rule val rule = createComposeRule()

    private fun state(signedIn: Boolean = true): AppState {
        val demo = DemoBackend()
        val s = AppState(demo)
        if (signedIn) DemoData.demoUser(Role.BUYER, "+260971234514").let { s.signedIn(it); demo.session = it }
        return s
    }

    private val legacy = Advert("advert-9", "Fresh tomatoes, 20 kg crate", "Mama Bupe's Veg", 18_000, "Shop now", "produce", 0xFF7A0016, 0xFFE2334D)

    @Test fun linksAndPlacements() {
        val ads = DemoData.adverts
        assertEquals("listing/l3", ads[0].route)
        assertEquals("car/demo1", ads[2].route)
        assertEquals("property/p1", ads[3].route)
        assertNull(ads[4].route)
        assertEquals("https://example.com/chitenge", ads[4].externalUrl)
        assertNull(ads[4].copy(linkUrl = "http://example.com").externalUrl)
        assertFalse(ads[0].copy(linkKind = "none").showsButton)
        // Banners saved before the studio: shown on both screens, button as before, no link
        assertTrue(legacy.showsOn("home") && legacy.showsOn("welcome") && legacy.showsButton)
        assertNull(legacy.route)
        assertEquals("listing/x1", legacy.copy(listingId = "x1").route)
        assertEquals("K 180", legacy.priceLine())
        // Placement and end date
        assertFalse(ads[0].copy(placements = listOf("welcome")).showsOn("home"))
        assertFalse(ads[0].copy(endsAtMs = 1_000).showsOn("home", nowMs = 2_000))
        assertTrue(ads[0].copy(endsAtMs = 3_000).showsOn("home", nowMs = 2_000))
    }

    @Test fun tapsOpenTheProductCarPropertyOrWebPage() {
        val s = state()
        openAdvert(s, DemoData.adverts[0], signedIn = true); assertEquals("listing/l3", s.navRequest.value)
        openAdvert(s, DemoData.adverts[2], signedIn = true); assertEquals("car/demo1", s.navRequest.value)
        openAdvert(s, DemoData.adverts[4], signedIn = true); assertEquals("https://example.com/chitenge", s.openExternal.value)
        // Before log in: remembered and opened once a session exists
        val w = state(signedIn = false)
        openAdvert(w, DemoData.adverts[0], signedIn = false); assertEquals("l3", w.pendingListingId.value)
        openAdvert(w, DemoData.adverts[3], signedIn = false); assertEquals("property/p1", w.pendingRoute.value)
        assertNull(w.navRequest.value)
    }

    @Test fun everyTemplateLayoutRenders() {
        val s = state()
        val ads = listOf(DemoData.adverts[0], DemoData.adverts[1], DemoData.adverts[3],
            DemoData.adverts[2].copy(layout = "photo"), legacy) // photo without a photo falls back to split
        rule.setContent {
            SeloTheme { CompositionLocalProvider(LocalAppState provides s) {
                Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    ads.forEachIndexed { i, a -> AdvertBanner(a, "SPONSORED · ${i + 1}/${ads.size}") {} }
                }
            } }
        }
        rule.onNodeWithText("Smartphone 128 GB, 1-yr warranty").assertIsDisplayed()
        rule.onNodeWithText("Buy now").assertIsDisplayed()
        rule.onNodeWithText("-10%").assertIsDisplayed()
        rule.onNodeWithText("HOT").assertIsDisplayed()
        rule.onNodeWithText("View property").assertIsDisplayed()
        rule.onNodeWithText("K2,850,000").assertIsDisplayed()
        rule.onRoot().captureRoboImage("build/outputs/roborazzi/BN1-banner-templates.png")
    }

    @Test fun homeScreenShowsBannersAndOpensTheLink() {
        val s = state()
        rule.setContent { SeloTheme { CompositionLocalProvider(LocalAppState provides s) { BuyerShell(rememberNavController(), "home") {} } } }
        rule.mainClock.advanceTimeBy(1_500)
        rule.onNodeWithText("SPONSORED · 1/5").assertIsDisplayed()
        rule.onRoot().captureRoboImage("build/outputs/roborazzi/BN2-home-banners.png")
        rule.onNodeWithContentDescription("Banner: Smartphone 128 GB, 1-yr warranty").performClick()
        assertEquals("listing/l3", s.navRequest.value)
    }
}
