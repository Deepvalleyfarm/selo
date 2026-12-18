package selo.Nachipa01.domain.adstudio

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import selo.Nachipa01.domain.adstudio.SeloAiDirector.Family

/** Each seller type gets its own templates: cars never get restaurant or promo templates, and families never mix. */
class TemplateFamilyTest {
    private val foodIds = setOf("fiery", "steamy", "tasty_pop", "bogo_black_friday", "day_bogo", "saving_spree", "combo_sunset", "menu_board", "frosty", "splash", "sweet")
    private val carIds = CarAdDirector.ALL.map { it.style.id }.toSet()
    private val homeIds = PropertyAdDirector.ALL.map { it.style.id }.toSet()

    @Test fun theItemThenTheSellerProfileDecideTheFamily() {
        assertEquals(Family.CAR, SeloAiDirector.familyOf("Vehicle & Bumper", "Begin your next journey"))
        assertEquals(Family.CAR, SeloAiDirector.familyOf("Other", "Clean family runner", sellerProfile = "CAR"))
        assertEquals(Family.PROPERTY, SeloAiDirector.familyOf("", "3 bedroom house for rent"))
        assertEquals(Family.PROPERTY, SeloAiDirector.familyOf("Other", "Kabulonga listing", sellerProfile = "PROPERTY"))
        assertEquals(Family.FOOD, SeloAiDirector.familyOf("Fast food", "Chicken wings"))
        assertEquals(Family.GENERAL, SeloAiDirector.familyOf("Electronics", "Samsung A15", sellerProfile = "GENERAL"))
        assertEquals(Family.CAR, SeloAiDirector.familyOf("Vehicles", "Toyota Corolla", sellerProfile = "PROPERTY")) // a car is a car
    }

    @Test fun carAdvertsOnlyOfferCarDealerTemplates() {
        val ids = SeloAiDirector.familyStyles(Family.CAR, "Vehicle & Bumper", "Toyota Corolla").map { it.id }
        assertTrue(ids.isNotEmpty())
        assertTrue(ids.all { it in carIds })
        assertTrue(ids.none { it in foodIds })
        val d = SeloAiDirector.design("Vehicle & Bumper", "Toyota Corolla", "", "K185,000", 0.0, "Themba Car Dealers", 2, "Lusaka", family = Family.CAR)
        val first = SeloAiDirector.familyStyles(Family.CAR, "Vehicle & Bumper", "Toyota Corolla").first()
        assertEquals(SeloAiDirector.design("Vehicle & Bumper", "Toyota Corolla", "", "K185,000", 0.0, "Themba Car Dealers", 2, "Lusaka", style = first), d)
    }

    @Test fun realEstateAndGeneralFamiliesDontMix() {
        val homes = SeloAiDirector.familyStyles(Family.PROPERTY, "Property", "House for sale").map { it.id }
        assertTrue(homes.isNotEmpty() && homes.all { it in homeIds })
        val general = SeloAiDirector.familyStyles(Family.GENERAL, "Electronics", "Samsung A15").map { it.id }
        assertTrue(general.none { it in foodIds || it in carIds || it in homeIds })
        assertEquals("neon", general.first())
        val food = SeloAiDirector.familyStyles(Family.FOOD, "Fast food", "Chicken").map { it.id }
        assertTrue(food.all { it in foodIds })
    }
}
