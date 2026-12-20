package selo.Nachipa01.ui

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Path
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.unit.dp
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
import selo.Nachipa01.data.repo.DemoBackend
import selo.Nachipa01.data.repo.DemoData
import selo.Nachipa01.domain.adstudio.AdAssets
import selo.Nachipa01.domain.adstudio.SeloAiDirector
import selo.Nachipa01.domain.adstudio.SeloAiDirector.Family
import selo.Nachipa01.ui.screens.seller.AdPreview
import selo.Nachipa01.ui.screens.seller.FashionStudioScreen
import selo.Nachipa01.ui.theme.SeloTheme

@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35], qualifiers = "w720dp-h1400dp-xxhdpi")
class FashionStudioShots {
    @get:Rule val rule = createComposeRule()

    private fun dress(): Bitmap = Bitmap.createBitmap(300, 420, Bitmap.Config.ARGB_8888).also { b ->
        val c = Canvas(b); val p = Paint(Paint.ANTI_ALIAS_FLAG)
        p.color = 0xFFDB2777.toInt()
        c.drawPath(Path().apply { moveTo(110f, 40f); lineTo(190f, 40f); lineTo(200f, 150f); lineTo(270f, 410f); lineTo(30f, 410f); lineTo(100f, 150f); close() }, p)
        p.color = 0xFFFFFFFF.toInt(); for (i in 0..6) c.drawCircle(80f + i * 25f, 260f + (i % 2) * 40f, 9f, p)
    }

    @Test fun fashionItemsGetTheFashionTemplates() {
        assertEquals(Family.FASHION, SeloAiDirector.familyOf("Fashion", "Floral summer dress"))
        assertEquals(Family.FASHION, SeloAiDirector.familyOf("Other", "Men's running sneakers"))
        assertEquals(Family.CAR, SeloAiDirector.familyOf("Vehicles", "Toyota Corolla")) // a car is still a car
        assertEquals(Family.GENERAL, SeloAiDirector.familyOf("Electronics", "Samsung A15"))
        assertEquals(15, SeloAiDirector.FASHION_TEMPLATES.size)
        assertEquals("fx_sneakers", SeloAiDirector.familyStyles(Family.FASHION, "Fashion", "Men's running sneakers").first().id)
        assertEquals("fx_baby", SeloAiDirector.familyStyles(Family.FASHION, "Fashion", "Baby romper set").first().id)
        assertEquals("fx_womens", SeloAiDirector.familyStyles(Family.FASHION, "Fashion", "Floral summer dress").first().id)
        assertEquals(15, SeloAiDirector.familyStyles(Family.FASHION, "Fashion", "Floral summer dress").map { it.id }.distinct().size)
    }

    @Test fun allFifteenTemplatesRender() {
        val a = AdAssets(listOf(dress()), listOf(dress()))
        val designs = SeloAiDirector.FASHION_TEMPLATES.map { st ->
            SeloAiDirector.design("Fashion", "Floral summer dress", "", "K250.00", 0.0, "Style Hub", 1, "Lusaka", style = st, family = Family.FASHION)
        }
        rule.setContent { SeloTheme { Column(Modifier.background(Color.White).padding(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            designs.chunked(5).forEach { row -> Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { row.forEach { AdPreview(it, a, 4f, Modifier.width(130.dp)) } } }
        } } }
        rule.onRoot().captureRoboImage("build/outputs/roborazzi/FX1-fashion-templates.png")
    }

    @Test fun studioDraftsAndAsksToConfirm() {
        val s = AppState(DemoBackend()).also { st -> DemoData.demoUser(Role.SELLER, "+260971234512").let { st.signedIn(it); (st.backend as DemoBackend).session = it } }
        var saved = ""
        rule.setContent { SeloTheme { CompositionLocalProvider(LocalAppState provides s) { FashionStudioScreen("l9", {}) { saved = it } } } }
        rule.mainClock.advanceTimeBy(1500); rule.waitForIdle()
        rule.onNodeWithText("Create with AI", ignoreCase = true).performScrollTo().performClick()
        rule.mainClock.advanceTimeBy(1500); rule.waitForIdle()
        rule.onNodeWithText("Classic Men's Linen Shirt").assertExists()
        rule.onNodeWithText("Please confirm").performScrollTo()
        rule.onNodeWithText("We left out: 100% linen. A photo can't prove these. Add them yourself only if they're true.").assertExists()
        rule.onRoot().captureRoboImage("build/outputs/roborazzi/FX2-fashion-studio-draft.png")
        rule.onNodeWithText("Apply to listing").performClick()
        rule.mainClock.advanceTimeBy(1000); rule.waitForIdle()
        assertTrue(saved.startsWith("Saved to Classic Men's Linen Shirt"))
    }
}
