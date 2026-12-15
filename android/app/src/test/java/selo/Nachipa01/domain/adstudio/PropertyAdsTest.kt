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

/** Real estate templates: filled only from the listing, saved and reopened intact, and every template renders in every format. */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [35])
class PropertyAdsTest {
    private val house = PropertyAdDirector.Property(title = "Three bedroom family house in Kabulonga", purpose = "SALE", category = "RESIDENTIAL", bedrooms = 3, bathrooms = 2,
        floorArea = "240 m²", plot = "0.5 acre", parking = 2, facilities = listOf("Borehole", "Solar backup", "Garden", "Wall & gate"), price = "K3,200,000",
        seller = "Kabulonga Homes", verified = true, docsReviewed = true, suburb = "Kabulonga", town = "Lusaka")
    private val flatToLet = PropertyAdDirector.Property(title = "Two bedroom apartment in Rhodes Park", purpose = "RENT", category = "RESIDENTIAL", bedrooms = 2, bathrooms = 1,
        floorArea = "95 m²", price = "K12,000 / month", deposit = "K24,000", minMonths = 12, seller = "Park Lettings", suburb = "Rhodes Park", town = "Lusaka")
    private val plot = PropertyAdDirector.Property(title = "One acre plot in Chongwe", purpose = "SALE", category = "LAND", plot = "1 acre", tenure = "Title deed (freehold)",
        survey = "Surveyed", landUse = "Residential", price = "K150,000", seller = "Chongwe Land Co", town = "Chongwe")

    private val farm = PropertyAdDirector.Property(title = "Forty hectare farm in Mkushi", purpose = "SALE", category = "AGRICULTURAL", plot = "40 ha", tenure = "Title deed (freehold)",
        landUse = "Agricultural", water = "Borehole and dam", electricity = "ZESCO single phase", road = "Gravel road, 2 km off the T2", facilities = listOf("Borehole", "Farmhouse", "Barn"),
        price = "K2,400,000", pricePer = "≈ K60,000 / ha", seller = "Central Farm Agents", town = "Mkushi")
    private val office = PropertyAdDirector.Property(title = "Office floor on Great East Road", category = "COMMERCIAL", propertyUse = "Offices", floorArea = "650 m²",
        floors = 1, parking = 18, power = "Three phase, standby generator", zoning = "Commercial", price = "K6,500,000", pricePer = "≈ K10,000 / m²", seller = "Great East Properties", town = "Lusaka")
    private val warehouse = PropertyAdDirector.Property(title = "Warehouse in Lusaka South industrial area", category = "INDUSTRIAL", floorArea = "2,000 m²", plot = "1.5 acres",
        loading = "2 dock doors, 6 m eaves", power = "Three phase", parking = 12, price = "K12,000,000", seller = "LS Industrial", town = "Lusaka")
    private val shopToLet = PropertyAdDirector.Property(title = "Shop on Cha Cha Cha Road", purpose = "RENT", category = "COMMERCIAL", propertyUse = "Retail", floorArea = "120 m²",
        price = "K18,000 / month", deposit = "K36,000", seller = "Town Lettings", town = "Lusaka")

    /** Simple drawn "photos": an exterior, a living room and a garden (no real photos in unit tests). */
    private fun photos(): List<Bitmap> {
        fun pic(sky: Int, wall: Int, ground: Int, roof: Int, interior: Boolean): Bitmap {
            val b = Bitmap.createBitmap(1200, 900, Bitmap.Config.ARGB_8888); val c = Canvas(b); val p = Paint(Paint.ANTI_ALIAS_FLAG)
            if (interior) {
                c.drawColor(wall); p.color = ground; c.drawRect(0f, 620f, 1200f, 900f, p); p.color = 0xFFFFFFFF.toInt(); c.drawRect(760f, 120f, 1080f, 480f, p)
                p.color = 0xFF93C5FD.toInt(); c.drawRect(780f, 140f, 1060f, 460f, p); p.color = roof; c.drawRoundRect(RectF(120f, 470f, 640f, 680f), 30f, 30f, p)
                p.color = 0xFF78350F.toInt(); c.drawRect(260f, 700f, 560f, 740f, p)
            } else {
                p.shader = LinearGradient(0f, 0f, 0f, 560f, sky, 0xFFE0F2FE.toInt(), Shader.TileMode.CLAMP); c.drawRect(0f, 0f, 1200f, 600f, p); p.shader = null
                p.color = ground; c.drawRect(0f, 600f, 1200f, 900f, p)
                p.color = wall; c.drawRect(260f, 360f, 940f, 640f, p)
                p.color = roof; c.drawPath(Path().apply { moveTo(220f, 370f); lineTo(600f, 170f); lineTo(980f, 370f); close() }, p)
                p.color = 0xFF1F2937.toInt(); for (x in listOf(320f, 720f)) c.drawRect(x, 430f, x + 140f, 540f, p); p.color = 0xFF78350F.toInt(); c.drawRect(545f, 470f, 655f, 640f, p)
                p.color = 0xFF166534.toInt(); c.drawCircle(130f, 560f, 110f, p); c.drawCircle(1090f, 580f, 90f, p)
            }
            return b
        }
        return listOf(pic(0xFF60A5FA.toInt(), 0xFFF5F5F4.toInt(), 0xFF4D7C0F.toInt(), 0xFF7C2D12.toInt(), false),
            pic(0, 0xFFE7E5E4.toInt(), 0xFFA8A29E.toInt(), 0xFF57534E.toInt(), true),
            pic(0xFF38BDF8.toInt(), 0xFFFEF3C7.toInt(), 0xFF65A30D.toInt(), 0xFF334155.toInt(), false),
            pic(0, 0xFFF1F5F9.toInt(), 0xFFCBD5E1.toInt(), 0xFF1E3A8A.toInt(), true))
    }

    @Test fun factsAndHighlightsComeOnlyFromTheListing() {
        assertEquals(listOf("bed|3 Beds", "bath|2 Baths", "area|240 m²", "plot|0.5 acre", "park|2 Parking"), PropertyAdDirector.specs(house))
        assertEquals(listOf("plot|1 acre", "title|Title deed", "check|Surveyed", "home|Residential"), PropertyAdDirector.specs(plot))
        val f = PropertyAdDirector.features(house)
        assertTrue("Borehole" in f); assertTrue("Documents reviewed" in f); assertTrue("Verified seller" in f)
        assertFalse(f.any { it.contains("Pool") })                              // not a facility → never claimed
        val bare = PropertyAdDirector.Property(title = "House in Kitwe")
        assertTrue(PropertyAdDirector.specs(bare).isEmpty()); assertTrue(PropertyAdDirector.features(bare).isEmpty())
        assertEquals("Deposit K24,000 · Min. 12 months", PropertyAdDirector.rentTerms(flatToLet))   // rental terms are listing facts
        assertEquals("", PropertyAdDirector.rentTerms(house))                                      // no payment estimate is ever made up
    }

    @Test fun templatesFitThePropertyAndNeverOverclaim() {
        val ids = PropertyAdDirector.styles(house).map { it.style.id }
        assertFalse("re_new_price" in ids)                                      // no earlier higher price → no "new price"
        assertFalse("re_to_let" in ids); assertFalse("re_land" in ids)
        assertTrue("re_new_price" in PropertyAdDirector.styles(house.copy(wasPrice = "K3,400,000")).map { it.style.id }.take(1))
        assertEquals("re_to_let", PropertyAdDirector.styles(flatToLet).first().style.id)
        assertTrue("re_apartment" in PropertyAdDirector.styles(flatToLet).map { it.style.id }.take(3))
        assertTrue(PropertyAdDirector.styles(plot).first().style.id.startsWith("re_land"))
        assertFalse(PropertyAdDirector.styles(plot).any { it.style.id == "re_luxury" })
        assertTrue(PropertyAdDirector.styles(PropertyAdDirector.Property(title = "Office space in Cairo Road", category = "COMMERCIAL")).first().style.layout == "commercial_sheet")
        assertTrue(PropertyAdDirector.ALL.size >= 30)
    }

    @Test fun landFarmAndCommercialTemplatesFitTheListing() {
        fun ids(p: PropertyAdDirector.Property) = PropertyAdDirector.styles(p).map { it.style.id }
        assertEquals("re_farm_board", ids(farm).first())
        assertTrue("re_farm_water" in ids(farm).take(3))                          // borehole is in the listing
        assertFalse("re_land_serviced" in ids(plot)); assertFalse("re_farm_water" in ids(plot))   // no water or power listed → never claimed
        val serviced = plot.copy(water = "Council water", electricity = "ZESCO connected")
        assertEquals("re_land_serviced", ids(serviced).first())
        assertTrue("re_land_titled" in ids(plot)); assertFalse("re_land_titled" in ids(plot.copy(tenure = "Customary")))
        assertEquals("re_comm_office", ids(office).first()); assertEquals("re_comm_warehouse", ids(warehouse).first()); assertEquals("re_comm_lease", ids(shopToLet).first())
        assertTrue("re_comm_retail" in ids(shopToLet).take(3))
        assertFalse("re_comm_lease" in ids(office)); assertFalse("re_comm_tenanted" in ids(office))
        assertTrue("re_comm_tenanted" in ids(office.copy(tenancy = "Let to a bank until 2029")))
        assertFalse("re_comm_tenanted" in ids(office.copy(tenancy = "Vacant")))
        assertFalse(ids(house).any { it.startsWith("re_comm_") || it.startsWith("re_farm_") || it.startsWith("re_land_") })
        // the details table holds only what the listing says
        assertEquals(listOf("Size|40 ha", "Land use|Agricultural", "Tenure|Title deed", "Road access|Gravel road, 2 km off the T2", "Water|Borehole and dam",
            "Electricity|ZESCO single phase", "Improvements|Farmhouse, Barn"), PropertyAdDirector.rows(farm))
        assertEquals(listOf("Size|1 acre", "Land use|Residential", "Tenure|Title deed", "Survey|Surveyed"), PropertyAdDirector.rows(plot))
        assertEquals("Building size|650 m²", PropertyAdDirector.rows(office).first()); assertTrue("Parking|18 bays" in PropertyAdDirector.rows(office))
        assertFalse(PropertyAdDirector.rows(office.copy(power = "None")).any { it.startsWith("Power") })
        val d = PropertyAdDirector.design(farm, 3)
        assertEquals("farm_board", d.text.layout); assertEquals("≈ K60,000 / ha", d.text.offer); assertEquals(PropertyAdDirector.rows(farm), d.text.rows)
        val edited = d.copy(text = d.text.copy(rows = listOf("Soil|Red loam")))
        val again = PropertyAdDirector.restyle(edited, PropertyAdDirector.ALL.first { it.style.id == "re_farm_grow" }, farm)
        assertEquals(listOf("Soil|Red loam"), again.text.rows)                   // the seller's table survives a template change
        assertEquals(again.text, AdDesign.fromJson(JSONObject(again.toJson().toString())).text)
    }

    @Test fun pricePerAreaIsPlainArithmetic() {
        val money = { m: Long, _: String -> "K%,d".format(m / 100) }
        assertEquals("≈ K60,000 / ha", PropertyAdDirector.pricePer(240_000_000L, mapOf("value" to 40, "unit" to "hectare"), "ZMW", "", money))
        assertEquals("≈ K150 / m² per month", PropertyAdDirector.pricePer(1_800_000L, mapOf("value" to 120, "unit" to "m2"), "ZMW", " / month", money))
        assertEquals("", PropertyAdDirector.pricePer(15_000_000L, mapOf("value" to 1, "unit" to "acre"), "ZMW", "", money))     // same as the price
        assertEquals("", PropertyAdDirector.pricePer(15_000_000L, mapOf("value" to 3, "unit" to "plots"), "ZMW", "", money))    // unknown unit
        assertEquals("", PropertyAdDirector.pricePer(null, mapOf("value" to 3, "unit" to "acre"), "ZMW", "", money))
        val l = mapOf("title" to "Farm", "category" to "AGRICULTURAL", "priceMinor" to 240_000_000L, "currency" to "ZMW",
            "rawSpecs" to mapOf("landArea" to mapOf("value" to 40, "unit" to "hectare"), "water" to "Borehole", "electricityCapacity" to "11 kV line"))
        val p = PropertyAdDirector.fromListing(l, money)
        assertEquals("≈ K60,000 / ha", p.pricePer); assertEquals("Borehole", p.water); assertTrue(p.hasBorehole)
    }

    @Test fun designIsFilledAndRoundTrips() {
        val d = PropertyAdDirector.design(house, 3)
        assertTrue(d.text.isProperty); assertEquals("original", d.scene)
        assertEquals("K3,200,000", d.text.price); assertEquals("", d.text.finance); assertEquals("", d.text.event)
        assertEquals("Kabulonga Homes", d.text.brand); assertEquals("Kabulonga, Lusaka", d.text.details)
        assertFalse(d.text.headline.contains("{"))
        val lightbox = PropertyAdDirector.restyle(d.copy(text = d.text.copy(event = "Sat 14 Dec · 10:00–13:00", finance = "Est. K21,000/month")),
            PropertyAdDirector.ALL.first { it.style.id == "re_lightbox_teal" }, house)
        assertEquals("House for sale in Kabulonga", lightbox.text.headline)
        assertEquals("Sat 14 Dec · 10:00–13:00", lightbox.text.event)          // the seller's own words survive a template change
        assertEquals("Est. K21,000/month", lightbox.text.finance)
        assertEquals(lightbox.text, AdDesign.fromJson(JSONObject(lightbox.toJson().toString())).text)
        assertEquals("Apartment to rent in Rhodes Park", PropertyAdDirector.resolved(PropertyAdDirector.ALL.first { it.style.id == "re_apartment" }, flatToLet).headline)
    }

    @Test fun readsTheListingResponse() {
        val l = mapOf("title" to "Three bedroom house", "purpose" to "SALE", "category" to "RESIDENTIAL", "priceMinor" to 320_000_000L, "previousPriceMinor" to 340_000_000L,
            "currency" to "ZMW", "suburb" to "Kabulonga", "town" to "Lusaka", "facilities" to listOf("Pool"), "docsReviewed" to true,
            "rawSpecs" to mapOf("bedrooms" to 3, "bathrooms" to 2), "specs" to listOf(mapOf("key" to "floorArea", "value" to "240 m²"), mapOf("key" to "plotSize", "value" to "0.5 acre")),
            "seller" to mapOf("name" to "Kabulonga Homes", "badges" to mapOf("verified" to true)))
        val p = PropertyAdDirector.fromListing(l) { m, _ -> "K%,d".format(m / 100) }
        assertEquals(3, p.bedrooms); assertEquals("240 m²", p.floorArea); assertEquals("0.5 acre", p.plot)
        assertEquals("K3,200,000", p.price); assertEquals("K3,400,000", p.wasPrice); assertTrue(p.verified); assertTrue(p.isLuxury)
        val rent = PropertyAdDirector.fromListing(l + mapOf("purpose" to "RENT", "pricePeriod" to "MONTH", "priceMinor" to 1_200_000L, "previousPriceMinor" to null,
            "rent" to mapOf("depositMinor" to 2_400_000L, "minMonths" to 6))) { m, _ -> "K%,d".format(m / 100) }
        assertEquals("K12,000 / month", rent.price); assertEquals("", rent.wasPrice); assertEquals("K24,000", rent.deposit)
    }

    @Test fun propertyListingsInTheShopGetPropertyTemplates() {
        assertTrue(SeloAiDirector.styles("Real estate", "3 bedroom house").first().id.startsWith("re_"))
        assertTrue(SeloAiDirector.styles("Vehicles", "Toyota Land Cruiser").first().id.startsWith("car_"))   // not a plot of land
        assertEquals("fiery", SeloAiDirector.styles("Fast food", "Crispy chicken").first().id)
    }

    /** Renders every template (and every format) to build/outputs/adstudio/property for visual review. */
    @Test fun everyPropertyTemplateRenders() {
        val pics = photos(); val a = AdAssets(pics, pics.map { null })
        val out = File("build/outputs/adstudio/property"); out.mkdirs()
        val all = PropertyAdDirector.ALL
        val cols = 5; val tw = 320; val th = 400
        val sheet = Bitmap.createBitmap(tw * cols, th * ((all.size + cols - 1) / cols), Bitmap.Config.ARGB_8888); val sc = Canvas(sheet)
        all.forEachIndexed { i, ps ->
            val p = when { ps.fits(house.copy(wasPrice = "K3,400,000")) && ps.style.id != "re_apartment" -> house.copy(wasPrice = if (ps.style.id == "re_new_price") "K3,400,000" else "")
                ps.fits(flatToLet) -> flatToLet
                ps.style.id.startsWith("re_farm") -> farm
                ps.style.id == "re_land_serviced" -> plot.copy(water = "Council water", electricity = "ZESCO connected", road = "Tarred road", pricePer = "≈ K150,000 / acre")
                ps.style.id == "re_land_commercial" -> plot.copy(title = "Two acre commercial plot on Kafue Road", landUse = "Commercial", plot = "2 acres", road = "Tarred road frontage")
                ps.fits(plot) -> plot
                ps.fits(office) -> office; ps.fits(warehouse) -> warehouse; ps.fits(shopToLet) -> shopToLet
                ps.style.id == "re_comm_tenanted" -> office.copy(tenancy = "Let to a bank until 2029")
                else -> PropertyAdDirector.Property(title = "Office park on Great East Road", category = if (ps.style.id == "re_development") "DEVELOPMENT" else "COMMERCIAL",
                    floorArea = "1,200 m²", plot = "2 acres", floors = 3, parking = 40, units = 24, offPlan = true, developmentName = "Acacia Gardens", propertyUse = "Offices",
                    price = "K18,500,000", seller = "Great East Properties", town = "Lusaka") }
            val d = PropertyAdDirector.design(p, 4, ps).let { if (ps.style.id == "re_open_house") it.copy(text = it.text.copy(event = "Sat 14 Dec · 10:00–13:00")) else it }
            val (w, h) = d.size(800)
            val b = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888)
            AdRenderer(d, a).draw(Canvas(b), w, h, 3.0f)
            assertNotEquals("${ps.style.id} drew nothing", 0, b.getPixel(w / 2, h / 2))
            FileOutputStream(File(out, "${ps.style.id}.png")).use { b.compress(Bitmap.CompressFormat.PNG, 100, it) }
            sc.drawBitmap(Bitmap.createScaledBitmap(b, tw, th, true), (i % cols * tw).toFloat(), (i / cols * th).toFloat(), null)
        }
        FileOutputStream(File(out, "_all.png")).use { sheet.compress(Bitmap.CompressFormat.PNG, 100, it) }
        for (layout in AdCatalogue.PROPERTY_LAYOUTS.map { it.id }) for (aspect in listOf("9:16", "1:1", "16:9")) {
            val base = PropertyAdDirector.design(when (layout) { "farm_board" -> farm; "land_sheet" -> plot; "commercial_sheet" -> office; else -> house }, 4)
            val d = base.copy(aspect = aspect, text = base.text.copy(layout = layout, tag = if (layout == "just_listed") "Just listed" else ""))
            val (w, h) = d.size(640); val b = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888); AdRenderer(d, a).draw(Canvas(b), w, h, 3.0f)
            FileOutputStream(File(out, "_format-$layout-${aspect.replace(':', 'x')}.png")).use { b.compress(Bitmap.CompressFormat.PNG, 100, it) }
        }
        // a single photo still lays out (no thumbnails, no pager dots)
        val one = PropertyAdDirector.design(house, 1, PropertyAdDirector.ALL.first { it.style.id == "re_gallery_classic" })
        val (w, h) = one.size(640); val b = Bitmap.createBitmap(w, h, Bitmap.Config.ARGB_8888); AdRenderer(one, AdAssets(pics.take(1), listOf(null))).draw(Canvas(b), w, h, 3.0f)
        FileOutputStream(File(out, "_one-photo.png")).use { b.compress(Bitmap.CompressFormat.PNG, 100, it) }
    }
}
