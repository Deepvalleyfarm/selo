package selo.Nachipa01.ui

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.RectF
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.dp
import com.github.takahirom.roborazzi.captureRoboImage
import org.junit.Assert.assertEquals
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import selo.Nachipa01.domain.adstudio.AdAssets
import selo.Nachipa01.domain.adstudio.SeloAiDirector
import selo.Nachipa01.domain.adstudio.SeloAiDirector.Family
import selo.Nachipa01.ui.screens.seller.AdPreview
import selo.Nachipa01.ui.theme.SeloTheme

/** The supermarket price card template for general products (groceries and household goods). */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w720dp-h800dp-xxhdpi")
class ShelfTemplateShot {
    @get:Rule val rule = createComposeRule()

    private fun bottle(): Bitmap = Bitmap.createBitmap(300, 420, Bitmap.Config.ARGB_8888).also { b ->
        val c = Canvas(b); val p = Paint(Paint.ANTI_ALIAS_FLAG)
        p.color = 0xFFF2C230.toInt(); c.drawRoundRect(RectF(30f, 60f, 270f, 410f), 30f, 30f, p)
        p.color = 0xFFC62828.toInt(); c.drawRect(90f, 10f, 210f, 70f, p)
        p.color = 0xFF1B5E20.toInt(); c.drawRect(50f, 200f, 250f, 300f, p)
    }

    @Test fun groceriesStartOnTheSupermarketPriceCard() {
        val styles = SeloAiDirector.familyStyles(Family.GENERAL, "Groceries", "Cooking oil 5L")
        assertEquals("shelf_price", styles.first().id)
        val a = AdAssets(listOf(bottle()), listOf(bottle()))
        val red = SeloAiDirector.design("Groceries", "Cooking oil 5L", "", "K224.99", 0.0, "Mama Bupe Grocers", 1, "Lusaka", style = styles[0], family = Family.GENERAL)
        val gold = SeloAiDirector.design("Groceries", "Corn flakes 750g", "", "K69.99", 0.0, "Mama Bupe Grocers", 1, "Lusaka", style = styles[1], family = Family.GENERAL)
        rule.setContent { SeloTheme { Row(Modifier.background(Color.White).padding(12.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            AdPreview(red, a, 4f, Modifier.width(220.dp)); AdPreview(gold, a, 4f, Modifier.width(220.dp)); AdPreview(red.copy(aspect = "1:1"), a, 4f, Modifier.width(220.dp))
        } } }
        rule.onRoot().captureRoboImage("build/outputs/roborazzi/SH1-shelf-price-card.png")
    }
}
