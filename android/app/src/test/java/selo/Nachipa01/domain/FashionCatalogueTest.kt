package selo.Nachipa01.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class FashionCatalogueTest {
    private val systems = listOf(
        SizeSystem("alpha", "International", "alpha", listOf("men", "women", "unisex"), listOf("S", "M", "L")),
        SizeSystem("women_uk", "Women · UK", "numeric", listOf("women"), listOf("8", "10")),
        SizeSystem("kids_age", "Children · Age", "age", listOf("children", "boys", "girls"), listOf("2 yrs")),
        SizeSystem("shoe_uk_adult", "Shoes · UK", "shoe", listOf("men", "women", "unisex"), listOf("6", "7")),
        SizeSystem("shoe_uk_kids", "Shoes · UK children", "shoe", listOf("children", "boys", "girls"), listOf("10 child")),
        SizeSystem("one_size", "One size", "one_size", emptyList(), listOf("One size")))

    @Test fun usesTheServerSuggestionForTheTypeAndAudience() {
        val raw = mapOf("enabled" to true, "systems" to systems.map { mapOf("id" to it.id, "label" to it.label, "kind" to it.kind, "audiences" to it.audiences, "sizes" to it.sizes) },
            "typeSystems" to mapOf("Dresses" to mapOf("women" to listOf("women_uk", "alpha"), "girls" to listOf("kids_age"), "any" to listOf("women_uk"))),
            "colours" to listOf(mapOf("name" to "Black", "hex" to "#111111"), mapOf("name" to "Floral", "hex" to null)))
        val c = Fashion.parseCatalogue(raw)
        assertEquals(listOf("women_uk", "alpha"), c.suggested("Dresses", "women", "clothing").map { it.id })
        assertEquals(listOf("kids_age"), c.suggested("Dresses", "girls", "clothing").map { it.id })
        assertEquals(listOf("Black", "Floral"), c.colours.map { it.name })
        assertEquals(null, c.colours[1].hex)
    }

    @Test fun fallsBackByDepartmentAndKeepsThePalette() {
        val c = FashionCatalogue(true, systems)
        assertEquals(listOf("shoe_uk_kids"), c.suggested("Sneakers", "boys", "footwear").map { it.id })
        assertTrue(c.suggested(null, null, "accessories").all { it.kind == "one_size" || it.kind == "custom" })
        assertTrue(c.colours.size > 50 && c.colours.any { it.name == "Chitenge print" })
    }
}
