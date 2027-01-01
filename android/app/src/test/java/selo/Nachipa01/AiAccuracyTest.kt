package selo.Nachipa01

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import selo.Nachipa01.data.repo.AiDraft
import selo.Nachipa01.domain.LocalDraft
import selo.Nachipa01.domain.adstudio.AdText
import selo.Nachipa01.domain.adstudio.AdTruth
import selo.Nachipa01.domain.adstudio.SeloAiDirector
import selo.Nachipa01.ui.screens.seller.aiPrice
import selo.Nachipa01.ui.screens.seller.aiPriceHint

/** What Selo AI writes on the phone is true to the listing. */
class AiAccuracyTest {
    private val claims = Regex("\\bfree\\b|stock|limited|today|install|transport|durable|tested|working order|drinks|guarantee|delivery available|fresh(ly)? made", RegexOption.IGNORE_CASE)

    @Test fun templatesNeverAddAPromiseUnlessTheyAreNamedForTheDeal() {
        val all = SeloAiDirector.Family.entries.filter { it != SeloAiDirector.Family.CAR && it != SeloAiDirector.Family.PROPERTY }.flatMap { SeloAiDirector.familyStyles(it, "Hardware", "Cement") }.distinctBy { it.id }
        assertTrue(all.size > 20)
        all.filter { it.id !in listOf("bogo_black_friday", "day_bogo") }.forEach { s -> listOfNotNull(s.headline, s.description, s.details).forEach { assertFalse("${s.id}: $it", claims.containsMatchIn(it)) } }
    }
    @Test fun offlineDraftClaimsNothingItCannotKnow() = listOf("Fast food", "Fresh produce", "Electronics", "Fashion", "Beauty", "Hardware").forEach { c ->
        val d = LocalDraft.from(listOf("Radio" to .9f), c, null)
        assertFalse("$c: ${d.description}", claims.containsMatchIn(d.description)); assertTrue(d.description.startsWith("Radio"))
    }
    @Test fun studioWarnsAboutDealsTheListingDoesNotHave() {
        val t = AdText(brand = "Shop", headline = "Buy one, get one free", description = "Burger", price = "K50.00", oldPrice = "K80.00", offer = "-20%")
        assertEquals(listOf("Buy one, get one free", "Was K80.00", "-20%"), AdTruth.unbacked(t, "Beef burger", false))
        assertEquals(emptyList<String>(), AdTruth.unbacked(t, "Beef burger, buy 1 get 1 this week", true))
        assertEquals(emptyList<String>(), AdTruth.unbacked(t.copy(headline = "Beef burger", oldPrice = "", offer = ""), "Beef burger", false))
        assertEquals(listOf("Fashion sale"), AdTruth.unbacked(t.copy(headline = "Fashion sale", oldPrice = "", offer = ""), "Red dress", false))
    }
    @Test fun priceSuggestionSaysWhereItComesFrom() {
        val d = AiDraft("Lamp", "", 15_000, 10_000, 20_000, "Home", emptyList(), emptyList(), 0)
        assertTrue(aiPriceHint(d).startsWith("AI estimate")); assertTrue(aiPriceHint(d.copy(comparables = 7, priceScope = "Lusaka")).endsWith("7 listings in Lusaka"))
        assertEquals("", aiPrice(d.copy(priceNgwee = 0))); assertTrue(aiPrice(d).startsWith("150"))
    }
}
