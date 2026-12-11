package selo.Nachipa01.domain

import java.text.Normalizer

/**
 * Restaurant onboarding form (Phase 2): the same checks the server runs (restaurant_apply), so the app can say
 * what's missing before sending. The server stays the authority.
 */
object RestaurantForm {
    const val RESTAURANT = "Restaurant / Fast food"
    const val RETAIL = "Retail / General merchandise"
    const val CAR_DEALER = "Car dealer / Vehicles"
    const val REAL_ESTATE = "Real estate / Property"
    val BUSINESS_CATEGORIES = listOf(RESTAURANT, RETAIL, CAR_DEALER, REAL_ESTATE)
    /** Category chips on the "Location & categories" step, per business. */
    fun categoriesFor(business: String): List<String> = when (business) {
        CAR_DEALER -> listOf("Cars", "SUVs", "Pickups & 4x4", "Vans & buses", "Trucks", "Motorbikes", "Imported cars", "Spare parts")
        REAL_ESTATE -> listOf("Houses", "Apartments & flats", "Land & plots", "Farms", "Offices & shops", "Warehouses", "Rentals", "New developments")
        else -> listOf("Fresh produce", "Groceries", "Fast food", "Electronics", "Fashion", "Hardware", "Beauty", "Home")
    }
    /** Where a new seller continues after sign-up (null: straight to their seller home). */
    fun nextAfterSignup(business: String, carKind: String): String? = when (business) {
        CAR_DEALER -> "dealerOnboard/${if (carKind == "PRIVATE") "PRIVATE" else "DEALERSHIP"}"
        REAL_ESTATE -> "propertySetup"
        else -> null
    }

    val CATEGORIES = listOf("Fast food", "Chicken", "Pizza", "Burgers", "Cafe", "Bakery", "Traditional", "Grill", "Seafood", "Desserts", "Takeaway", "Other")
    val DAYS = listOf("mon", "tue", "wed", "thu", "fri", "sat", "sun")
    val DAY_LABELS = mapOf("mon" to "Mon", "tue" to "Tue", "wed" to "Wed", "thu" to "Thu", "fri" to "Fri", "sat" to "Sat", "sun" to "Sun")
    /** Brand colour presets (hex) — Selo red first. */
    val COLOURS = listOf("#C8102E", "#E4572E", "#F2A900", "#1E7B4A", "#1D6FA3", "#5B2C83", "#111111")

    data class State(
        val ownership: String = "independent",
        val brandName: String = "", val registeredName: String = "", val pacraNumber: String = "", val tpin: String = "",
        val category: String = "", val contactPhone: String = "", val email: String = "",
        val address: String = "", val city: String = "", val lat: Double? = null, val lng: Double? = null,
        val branchName: String = "", val colour: String = COLOURS.first(),
        val delivery: Boolean = true, val collection: Boolean = true,
        val days: Set<String> = setOf("mon", "tue", "wed", "thu", "fri", "sat"), val open: String = "08:00", val close: String = "21:00",
        val slug: String = "",
    )

    private val TIME = Regex("^([01]\\d|2[0-3]):[0-5]\\d$")
    private val EMAIL = Regex("^[^\\s@]+@[^\\s@]+\\.[a-zA-Z]{2,}$")

    /** "Crunchy King Ltd." → "crunchyking" — same rule as the server. */
    fun slugify(name: String): String {
        val folded = Normalizer.normalize(name, Normalizer.Form.NFKD).replace(Regex("\\p{M}+"), "").lowercase()
        return folded.replace(Regex("\\b(limited|ltd|plc|inc|llc|co|company|enterprises?|restaurants?|zambia)\\b"), "")
            .replace(Regex("[^a-z0-9]+"), "").take(40)
    }

    fun slugProblem(slug: String): String? = when {
        !Regex("^[a-z0-9](?:[a-z0-9-]{1,38}[a-z0-9])$").matches(slug) -> "Use 3–40 lower-case letters, digits or hyphens."
        slug.contains("--") -> "Two hyphens in a row aren't allowed."
        else -> null
    }

    /** The first thing that stops submission, in plain words; null when ready. */
    fun problem(s: State): String? = when {
        s.brandName.trim().length < 2 -> "Enter the restaurant brand name."
        s.registeredName.trim().length < 2 -> "Enter the registered business name."
        s.category !in CATEGORIES -> "Choose a restaurant category."
        s.ownership == "corporate" && s.pacraNumber.filter { it.isLetterOrDigit() }.length < 4 -> "Corporate groups must give their PACRA registration number."
        s.tpin.isNotEmpty() && s.tpin.filter(Char::isDigit).length != 10 -> "TPIN must be exactly 10 digits."
        s.email.isNotBlank() && !EMAIL.matches(s.email.trim()) -> "Enter a valid email address."
        s.contactPhone.filter(Char::isDigit).length < 9 -> "Enter a contact phone number."
        s.address.trim().length < 4 || s.city.isBlank() -> "Enter the restaurant's address and town."
        !s.delivery && !s.collection -> "Choose delivery, collection or both."
        s.days.isEmpty() -> "Open at least one day a week."
        !TIME.matches(s.open) || !TIME.matches(s.close) -> "Enter opening and closing times as HH:MM."
        s.slug.isNotBlank() && slugProblem(s.slug) != null -> slugProblem(s.slug)
        else -> null
    }

    /** The request body for restaurant_apply. */
    fun payload(s: State): Map<String, Any?> = mapOf(
        "ownership" to s.ownership, "brandName" to s.brandName.trim(), "registeredName" to s.registeredName.trim(),
        "pacraNumber" to s.pacraNumber.trim().ifBlank { null }, "tpin" to s.tpin.filter(Char::isDigit).ifBlank { null },
        "category" to s.category, "contactPhone" to s.contactPhone, "email" to s.email.trim().ifBlank { null },
        "address" to s.address.trim(), "city" to s.city.trim(), "lat" to s.lat, "lng" to s.lng, "branchName" to s.branchName.trim().ifBlank { s.city.trim() },
        "colours" to mapOf("primary" to s.colour),
        "serviceModes" to listOfNotNull("delivery".takeIf { s.delivery }, "collection".takeIf { s.collection }),
        "hours" to DAYS.associateWith { d -> if (d in s.days) mapOf("open" to s.open, "close" to s.close) else null },
        "slug" to (s.slug.ifBlank { slugify(s.brandName) }),
    )
}
