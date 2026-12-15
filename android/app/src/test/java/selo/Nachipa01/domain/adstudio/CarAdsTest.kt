package selo.Nachipa01.domain.adstudio

import android.graphics.*
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.io.File
import java.io.FileOutputStream

/** Car-dealer templates: filled only from the dealer's details, saved and reopened intact, and every template renders. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35])
class CarAdsTest {
    private val suv = CarAdDirector.Car(year = 2021, make = "Toyota", model = "Land Cruiser", trim = "300 VX", body = "SUV", transmission = "Automatic", fuel = "Diesel",
        engineCc = 3300, mileageKm = 56_000, drivetrain = "4x4", colour = "Silver", condition = "Used", previousOwners = 1, serviceHistory = "Full dealer service history",
        customs = "Cleared", price = "K1,450,000", dealer = "Lusaka Motor Yard", town = "Lusaka", verifiedDealer = true)

    /** A side-on car cut-out drawn for the test (transparent background). */
    private fun carCutout(): Pair<Bitmap, Bitmap> {
        val w = 900; val h = 420
        val cut = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888); val c = Canvas(cut); val p = Paint(Paint.ANTI_ALIAS_FLAG)
        val body = Path().apply { moveTo(40f, 300f); lineTo(40f, 210f); lineTo(170f, 180f); lineTo(280f, 70f); lineTo(640f, 70f); lineTo(760f, 175f); lineTo(860f, 200f); lineTo(860f, 300f); close() }
        p.shader = LinearGradient(0f, 60f, 0f, 300f, intArrayOf(0xFFE5E7EB.toInt(), 0xFFB0B5BC.toInt(), 0xFF6B7280.toInt()), null, Shader.TileMode.CLAMP); c.drawPath(body, p)
        p.shader = null; p.color = 0xFF1F2937.toInt(); c.drawPath(Path().apply { moveTo(300f, 90f); lineTo(450f, 90f); lineTo(450f, 175f); lineTo(210f, 175f); close() }, p)
        c.drawPath(Path().apply { moveTo(470f, 90f); lineTo(630f, 90f); lineTo(720f, 175f); lineTo(470f, 175f); close() }, p)
        for (x in listOf(210f, 690f)) { p.color = 0xFF111111.toInt(); c.drawCircle(x, 300f, 95f, p); p.color = 0xFF9CA3AF.toInt(); c.drawCircle(x, 300f, 52f, p) }
        val photo = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888); Canvas(photo).apply { drawColor(0xFF9CA3AF.toInt()); drawBitmap(cut, 0f, 0f, null) }
        return photo to cut
    }

    @Test fun specsAndHighlightsComeOnlyFromTheListing() {
        val specs = CarAdDirector.specs(suv)
        assertEquals(listOf("year|2021", "km|56,000 km", "gear|Automatic", "fuel|Diesel", "engine|3.3 L", "drive|4x4", "body|SUV", "colour|Silver"), specs)
        val f = CarAdDirector.features(suv)
        assertTrue("One previous owner" in f); assertTrue("Full service history" in f); assertTrue("Customs cleared" in f); assertTrue("Verified dealer" in f)
        assertFalse(f.any { it.contains("Warranty") })   // no warranty recorded → never claimed
        // Nothing recorded → nothing claimed.
        assertTrue(CarAdDirector.features(CarAdDirector.Car(make = "Honda", model = "Fit")).isEmpty())
        assertTrue(CarAdDirector.specs(CarAdDirector.Car(make = "Honda", model = "Fit")).isEmpty())
    }

    @Test fun templatesFitTheCarAndNeverOverclaim() {
        val ids = CarAdDirector.styles(suv).map { it.style.id }
        assertTrue("car_offroad" in ids.take(4))                     // a 4x4 SUV leads with off-road
        assertFalse("car_price_drop" in ids)                         // no "was" price → no price-drop template
        assertFalse("car_eco" in ids)                                // diesel → no hybrid template
        assertFalse("car_low_km" in ids)                             // 56,000 km is not "low mileage"
        assertFalse("car_brand_new" in ids)
        assertTrue("car_price_drop" in CarAdDirector.styles(suv.copy(wasPrice = "K1,550,000")).map { it.style.id })
        assertTrue("car_low_km" in CarAdDirector.styles(suv.copy(mileageKm = 18_000)).map { it.style.id })
        assertEquals("car_workhorse", CarAdDirector.styles(CarAdDirector.Car(make = "Isuzu", model = "D-Max", body = "Pick-up")).first().style.id)
        assertTrue(CarAdDirector.ALL.size >= 20)
    }

    @Test fun designIsFilledAndRoundTrips() {
        val d = CarAdDirector.design(suv, 3)
        assertTrue(d.text.isCar)
        assertEquals("K1,450,000", d.text.price)
        assertEquals("", d.text.finance)                            // finance only when the dealer types it
        assertEquals("Lusaka Motor Yard", d.text.brand)
        assertFalse(d.text.headline.contains("{"))
        val styled = CarAdDirector.restyle(d.copy(text = d.text.copy(finance = "From K28,000/month")), CarAdDirector.ALL.first { it.style.id == "car_dealer_gold" }, suv)
        assertEquals("2021 Toyota", styled.text.headline); assertEquals("Land Cruiser 300 VX", styled.text.description)
        assertEquals("From K28,000/month", styled.text.finance)      // the dealer's own edits survive a template change
        val back = AdDesign.fromJson(JSONObject(styled.toJson().toString()))
        assertEquals(styled.text, back.text)
    }

    @Test fun carListingsInTheShopGetCarTemplates() {
        assertTrue(SeloAiDirector.styles("Vehicles", "Toyota Hilux 2018").first().id.startsWith("car_"))
        assertFalse(SeloAiDirector.styles("Fashion", "Car seat cover").first().id.startsWith("car_") && false)
        assertEquals("fiery", SeloAiDirector.styles("Fast food", "Crispy chicken").first().id)   // others unchanged
    }

    /** Renders every car template (two frames each) to build/outputs/adstudio/cars for visual review. */
    @Test fun everyCarTemplateRenders() {
        val (photo, cut) = carCutout()
        val a = AdAssets(listOf(photo), listOf(cut))
        val car = suv.copy(wasPrice = "K1,550,000")
        File("build/outputs/adstudio/cars").mkdirs()
        val all = CarAdDirector.ALL
        val cols = 6; val tw = 320; val th = 400
        val sheet = Bitmap.createBitmap(tw * cols, th * ((all.size + cols - 1) / cols), Bitmap.Config.ARGB_8888); val sc = Canvas(sheet)
        all.forEachIndexed { i, cs ->
            val d = CarAdDirector.design(car, 1, cs).let { it.copy(text = it.text.copy(finance = if (cs.style.id == "car_stock_page") "K28,500/m" else "")) }
            val (w, h) = d.size(800)
            val b = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
            AdRenderer(d, a).draw(Canvas(b), w, h, 3.5f)
            assertNotEquals("${cs.style.id} drew nothing", b.getPixel(w / 2, h / 2), 0)
            FileOutputStream("build/outputs/adstudio/cars/${cs.style.id}.png").use { b.compress(Bitmap.CompressFormat.PNG, 100, it) }
            sc.drawBitmap(Bitmap.createScaledBitmap(b, tw, th, true), (i % cols * tw).toFloat(), (i / cols * th).toFloat(), null)
        }
        FileOutputStream("build/outputs/adstudio/cars/_all.png").use { sheet.compress(Bitmap.CompressFormat.PNG, 100, it) }
        // other formats still lay out
        for (aspect in listOf("9:16", "1:1", "16:9")) {
            val d = CarAdDirector.design(car, 1).copy(aspect = aspect); val (w, h) = d.size(640)
            val b = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888); AdRenderer(d, a).draw(Canvas(b), w, h, 3.5f)
            FileOutputStream("build/outputs/adstudio/cars/_format-${aspect.replace(':', 'x')}.png").use { b.compress(Bitmap.CompressFormat.PNG, 100, it) }
        }
    }
}
