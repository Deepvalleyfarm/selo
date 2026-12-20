package selo.Nachipa01.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class FashionTest {
    private val vs = listOf("Black", "Red").flatMap { c -> listOf("S", "M", "L").map { s ->
        ListingVariant("${c.lowercase()}_alpha_${s.lowercase()}", c, "alpha", s, "", if (s == "L") 27_000 else null, if (c == "Red" && s == "L") 0 else if (s == "S") 1 else 3)
    } }

    @Test fun onlyInStockSizesAreBuyable() {
        assertEquals(listOf("S" to true, "M" to true, "L" to false), Fashion.sizes(vs, "Red"))
        assertEquals("Choose a colour.", Fashion.problem(vs, null, "M", 1))
        assertEquals("Choose a size.", Fashion.problem(vs, "Red", null, 1))
        assertEquals("Red / L is sold out. Choose another size.", Fashion.problem(vs, "Red", "L", 1))
        assertEquals("Only 1 left in Black / S.", Fashion.problem(vs, "Black", "S", 2))
        assertNull(Fashion.problem(vs, "Black", "L", 3))
        assertNull(Fashion.problem(emptyList(), null, null, 1)) // products without sizes need no choice
    }

    @Test fun sizesWithoutColours() {
        val shoes = listOf("7", "8").map { ListingVariant("any_shoe_$it", "", "shoe_uk_adult", it, "", null, if (it == "8") 0 else 2) }
        assertNull(Fashion.problem(shoes, null, "7", 1))
        assertEquals("8 is sold out. Choose another size.", Fashion.problem(shoes, null, "8", 1))
    }

    @Test fun sizeGuidePrefersTheSellersChart() {
        val sys = SizeSystem("shoe_uk_adult", "Shoes · UK (adult)", "shoe", emptyList(), listOf("7", "8"), mapOf("7" to 24.3, "8" to 25.2))
        val (std, approx) = Fashion.guide(null, sys)
        assertEquals(true, approx); assertEquals("7" to "foot length ≈ 24.3 cm", std[0])
        val (own, approx2) = Fashion.guide(FashionInfo(sizeChart = listOf(SizeChartRow("7", mapOf("Insole" to "25 cm")))), sys)
        assertEquals(false, approx2); assertEquals("7" to "Insole 25 cm", own[0])
    }

    @Test fun sellerGridKeepsWhatWasTyped() {
        val g = Fashion.grid(listOf("Black", "Red"), "alpha", listOf("S", "M"), vs)
        assertEquals(4, g.size); assertEquals(1, g.first { it.colour == "Black" && it.size == "S" }.stock)
        assertEquals(listOf("S", "M"), Fashion.grid(emptyList(), "alpha", listOf("S", "M"), emptyList()).map { it.size })
    }

    @Test fun parsesWhatTheServerSends() {
        val v = Fashion.parseVariants(listOf(mapOf("id" to "black_alpha_m", "colour" to "Black", "sizeSystem" to "alpha", "size" to "M", "priceNgwee" to 26000L, "stock" to 4L), mapOf("x" to 1)))
        assertEquals(listOf(ListingVariant("black_alpha_m", "Black", "alpha", "M", "", 26_000, 4)), v)
    }

    @Test fun adminSettingsAddTypesAndSwitchTemplatesOff() {
        val st = FashionSettings.parse(mapOf("enabled" to true, "productTypes" to mapOf("clothing" to listOf("Dresses", "Chitenge suits")), "disabledTemplates" to listOf("fx_baby"), "maxPhotos" to 5L))
        assertEquals("Chitenge suits", st.types("clothing").last())
        assertEquals(1, st.types("clothing").count { it == "Dresses" })
        assertEquals(FashionStudio.TYPES["footwear"], st.types("footwear"))
        val ids = selo.Nachipa01.domain.adstudio.SeloAiDirector.familyStyles(selo.Nachipa01.domain.adstudio.SeloAiDirector.Family.FASHION, "Fashion", "Baby romper", st.disabledTemplates).map { it.id }
        assertEquals(false, "fx_baby" in ids)
        val all = selo.Nachipa01.domain.adstudio.SeloAiDirector.FASHION_TEMPLATES.map { it.id }.toSet()
        assertEquals(all.size, selo.Nachipa01.domain.adstudio.SeloAiDirector.familyStyles(selo.Nachipa01.domain.adstudio.SeloAiDirector.Family.FASHION, "Fashion", "x", all).size) // never all off
    }
    @Test fun parsesCollections() {
        val c = FashionCollection.parse(listOf(mapOf("id" to "c1", "name" to "Summer", "sellerName" to "Chanda", "count" to 3L), mapOf("name" to "no id")))
        assertEquals(listOf(FashionCollection("c1", "Summer", "Chanda", emptyList(), 3)), c)
    }
}
