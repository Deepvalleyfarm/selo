package selo.Nachipa01.ui

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color as AColor
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import com.github.takahirom.roborazzi.captureRoboImage
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import selo.Nachipa01.data.model.Listing
import selo.Nachipa01.domain.adstudio.AdAssets
import selo.Nachipa01.domain.adstudio.SeloAiDirector
import selo.Nachipa01.domain.adstudio.SeloAiDirector.Family
import selo.Nachipa01.ui.screens.seller.StylesTab
import selo.Nachipa01.ui.theme.SeloTheme

/** The editor's template type: a car listing opens on car dealer templates; the seller can switch to another type. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w360dp-h780dp-xxhdpi")
class AdStudioFamilyTest {
    @get:Rule val rule = createComposeRule()

    @Test fun carListingShowsOnlyCarDealerTemplatesAndTheTypeCanBeChanged() {
        val photo = Bitmap.createBitmap(400, 300, Bitmap.Config.ARGB_8888).also { Canvas(it).drawColor(AColor.rgb(180, 180, 190)) }
        val assets = AdAssets(listOf(photo), listOf(null))
        val l = Listing("l1", "s1", "Themba Car Dealers", "Begin your next journey", "Toyota Corolla, clean", 18_500_000, "Vehicle & Bumper", "Lusaka")
        val start = SeloAiDirector.familyOf(l.category, l.title)
        val d = SeloAiDirector.design(l.category, l.title, l.description, "K185,000", 0.0, l.sellerName, 1, "Lusaka", family = start)
        rule.setContent {
            var fam by remember { mutableStateOf(start) }
            SeloTheme { Column(Modifier.background(Color.White).padding(12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) { StylesTab(d, assets, l, fam, { fam = it }) {} } }
        }
        rule.onNodeWithText("More car dealer templates").assertIsDisplayed()
        rule.onRoot().captureRoboImage("build/outputs/roborazzi/AS1-car-templates.png")
        rule.onNodeWithText("Restaurants & food").performClick()
        rule.onNodeWithText("More restaurant & food templates").assertIsDisplayed()
        rule.onNodeWithText("Car dealers").performClick()
        rule.onNodeWithText("Selo AI picked car dealer templates for this item. Tap a template to try it — your text and photos stay.").assertIsDisplayed()
    }
}
