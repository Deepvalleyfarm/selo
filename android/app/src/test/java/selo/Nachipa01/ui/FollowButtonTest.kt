package selo.Nachipa01.ui

import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.SemanticsActions
import androidx.compose.ui.test.getUnclippedBoundsInRoot
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import com.github.takahirom.roborazzi.captureRoboImage
import kotlinx.coroutines.flow.flowOf
import org.junit.Assert.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import selo.Nachipa01.data.model.Listing
import selo.Nachipa01.data.model.Place
import selo.Nachipa01.data.model.SavedAddress
import selo.Nachipa01.data.repo.Backend
import selo.Nachipa01.data.repo.DemoBackend
import selo.Nachipa01.ui.screens.discover.CardActions
import selo.Nachipa01.ui.screens.discover.FeedCard
import selo.Nachipa01.ui.theme.SeloTheme

/** Feed card: Follow / Following stays on one line, level with the seller's name, however long the name is and however large the text. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w320dp-h700dp-xhdpi")
class FollowButtonTest {
    @get:Rule val rule = createComposeRule()
    private class Fake(val demo: DemoBackend = DemoBackend()) : Backend by demo {
        override fun savedAddresses() = flowOf(listOf(SavedAddress("a", "Home", Place("h", "Home", "Lusaka", -15.40, 28.30), true)))
    }

    private fun check(shot: String, seller: String, following: Boolean, font: Float) {
        // about 19 km from the saved address
        val l = Listing("l1", "s1", seller, "Toyota Hilux 2.8 GD-6", "", 45_000_000, "Vehicles", "Lusaka", sellerVerified = true, sellerLat = -15.229, sellerLng = 28.30,
            postedByAgent = true, agentName = "Chileshe Mulenga-Banda of Soweto Market Agency", agentVerified = true, stock = 1)
        rule.setContent {
            CompositionLocalProvider(LocalAppState provides AppState(Fake()), LocalDensity provides Density(LocalDensity.current.density, font)) {
                SeloTheme { FeedCard(l, active = false, liked = false, saved = false, following = following, actions = CardActions({}, {}, {}, {}, {}, {}, {}, { _, _, _ -> })) } }
        }
        rule.waitForIdle()
        rule.onRoot().captureRoboImage("build/outputs/roborazzi/FOLLOW-$shot.png")
        fun lines(t: String): TextLayoutResult { val r = mutableListOf<TextLayoutResult>(); rule.onNodeWithText(t).fetchSemanticsNode().config[SemanticsActions.GetTextLayoutResult].action!!(r); return r[0] }
        /** Every letter fits in the space the text was given. */
        fun whole(t: String) { val r = lines(t); assertFalse("$t shortened", r.isLineEllipsized(0)); val n = rule.onNodeWithText(t).fetchSemanticsNode()
            assertTrue("$t cut off", n.size.width + 1 >= r.multiParagraph.intrinsics.maxIntrinsicWidth) }
        val label = if (following) "Following" else "Follow"
        val b = rule.onNodeWithText(label).getUnclippedBoundsInRoot(); val name = rule.onNodeWithText(seller).getUnclippedBoundsInRoot()
        assertEquals(1, lines(label).lineCount); whole(label); assertTrue("wider than tall", b.right - b.left > (b.bottom - b.top) * 1.5f)
        assertTrue("inside the text area", b.right <= (320 - 84).dp + 1.dp)
        val middle = { r: androidx.compose.ui.unit.DpRect -> (r.top + r.bottom) / 2 }
        assertEquals("level with the name", middle(name).value, middle(b).value, 3f)
        assertEquals(1, lines(seller).lineCount); assertTrue("name still readable", name.right - name.left > 60.dp)
        val km = lines("\uD83D\uDCCD 19 km from you"); assertEquals(1, km.lineCount); whole("\uD83D\uDCCD 19 km from you")
        listOf("Verified seller", "Verified agent").forEach { val i = rule.onNodeWithContentDescription(it).getUnclippedBoundsInRoot(); assertTrue(it, i.right - i.left >= 13.dp) }
    }

    @Test fun follow() = check("follow", "Themba Car Dealers", false, 1f)
    @Test fun following() = check("following", "Themba Car Dealers and Spares (Lusaka) Limited", true, 1f)
    @Test fun followLargeText() = check("follow-large", "Themba Car Dealers and Spares (Lusaka) Limited", false, 1.5f)
    @Test fun followingLargeText() = check("following-large", "Themba Car Dealers", true, 1.3f)
    @Test @Config(qualifiers = "w360dp-h780dp-xhdpi") fun shortName() = check("short", "Themba Autos", false, 1f)
}
