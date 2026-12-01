package selo.Nachipa01.domain

import org.junit.Assert.*
import org.junit.Test
import selo.Nachipa01.domain.RestaurantForm.State

class RestaurantFormTest {
    private val good = State(brandName = "Crunchy King", registeredName = "Crunchy King Ltd", category = "Fast food",
        contactPhone = "+260971234567", address = "Cairo Road 12", city = "Lusaka")

    @Test fun subdomainNameMatchesTheServerRule() {
        assertEquals("crunchyking", RestaurantForm.slugify("Crunchy King Ltd."))
        assertEquals("hungrylion", RestaurantForm.slugify("Hungry Lion Zambia Limited"))
        assertEquals("cafedelice", RestaurantForm.slugify("Café Délice"))
        assertNull(RestaurantForm.slugProblem("kfc-lusaka"))
        listOf("ab", "-kfc", "kfc-", "xn--abc").forEach { assertNotNull(it, RestaurantForm.slugProblem(it)) }
    }

    @Test fun completeFormIsReady() { assertNull(RestaurantForm.problem(good)) }

    @Test fun explainsWhatIsMissing() {
        assertTrue(RestaurantForm.problem(good.copy(brandName = ""))!!.contains("brand name"))
        assertTrue(RestaurantForm.problem(good.copy(ownership = "corporate"))!!.contains("PACRA"))
        assertNull(RestaurantForm.problem(good.copy(ownership = "corporate", pacraNumber = "120190012345")))
        assertTrue(RestaurantForm.problem(good.copy(category = ""))!!.contains("category"))
        assertTrue(RestaurantForm.problem(good.copy(tpin = "123"))!!.contains("TPIN"))
        assertTrue(RestaurantForm.problem(good.copy(delivery = false, collection = false))!!.contains("delivery, collection"))
        assertTrue(RestaurantForm.problem(good.copy(days = emptySet()))!!.contains("one day"))
        assertTrue(RestaurantForm.problem(good.copy(open = "8am"))!!.contains("HH:MM"))
        assertTrue(RestaurantForm.problem(good.copy(email = "nope"))!!.contains("email"))
    }

    @Test fun payloadMatchesTheServerContract() {
        val p = RestaurantForm.payload(good.copy(days = setOf("mon", "sat"), collection = false))
        assertEquals("crunchyking", p["slug"]); assertEquals(listOf("delivery"), p["serviceModes"])
        @Suppress("UNCHECKED_CAST") val hours = p["hours"] as Map<String, Any?>
        assertEquals(mapOf("open" to "08:00", "close" to "21:00"), hours["mon"]); assertNull(hours["tue"])
        assertEquals("Lusaka", p["branchName"]); assertNull(p["tpin"]); assertEquals(mapOf("primary" to "#C8102E"), p["colours"])
    }
}
