package selo.Nachipa01.data.repo

/** Sample Cars & Property feed answers for demo mode and previews (shapes match market_feed / market_event / market_profile). */
object DemoMarket {
    private fun k(v: Long) = "K%,.0f".format(v / 100.0)
    private fun car(id: String, title: String, price: Long, body: String, summary: String, town: String, verified: Boolean, reason: String? = null) = mapOf(
        "key" to "CAR:$id", "type" to "CAR", "id" to id, "segment" to "CAR", "segmentLabel" to "Car · $body", "title" to title, "priceText" to k(price), "priceMinor" to price,
        "currency" to "ZMW", "pricePeriod" to null, "originalText" to null, "discountPct" to 0, "summary" to summary, "place" to "$town, Zambia", "photos" to emptyList<String>(),
        "videoUrl" to null, "seller" to mapOf("uid" to "demoDealer", "name" to "Kafue Road Motors", "verified" to verified), "docsReviewed" to false, "featured" to false,
        "status" to "AVAILABLE", "badges" to listOfNotNull(if (verified) "Verified dealer" else null, "Fair price", "Escrow protected"), "cta" to listOf("OFFER", "BUY_NOW"),
        "negotiable" to true, "saved" to false, "reason" to reason)
    private fun prop(id: String, title: String, price: Long, seg: String, label: String, summary: String, place: String, purpose: String = "SALE", docs: Boolean = false, featured: Boolean = false, reason: String? = null) = mapOf(
        "key" to "PROPERTY:$id", "type" to "PROPERTY", "id" to id, "segment" to seg, "segmentLabel" to label, "title" to title, "priceText" to k(price), "priceMinor" to price,
        "currency" to "ZMW", "pricePeriod" to (if (purpose == "RENT") "MONTH" else null), "originalText" to null, "discountPct" to 0, "summary" to summary, "place" to place,
        "photos" to emptyList<String>(), "videoUrl" to null, "seller" to mapOf("uid" to "demoSeller", "name" to "Chanda Properties", "verified" to true), "docsReviewed" to docs,
        "featured" to featured, "status" to "ACTIVE", "purpose" to purpose,
        "badges" to listOfNotNull("Verified seller", if (docs) "Documents reviewed" else null, if (featured) "Featured" else null, "Protected payment"),
        "cta" to (if (purpose == "RENT") listOf("VIEWING", "APPLY") else listOf("OFFER", "VIEWING", "BUY_NOW")), "saved" to false, "reason" to reason)

    private val items = listOf(
        prop("p1", "3 bedroom house in Kabulonga", 285_000_000, "HOME", "Residential · for sale", "3 bed · 2 bath · 240 m²", "Kabulonga, Lusaka", docs = true, featured = true, reason = "Near you in Lusaka"),
        car("v1", "2019 Toyota Hilux 2.8 GD-6", 48_500_000, "Pickup", "Auto · Diesel · 2.8 L · 84,000 km · 4x4", "Lusaka", true, "Newly listed"),
        prop("p2", "1 acre residential plot, Chongwe", 15_000_000, "LAND", "Land · for sale", "1 acre · Residential · Title deed", "Chalimbana, Chongwe", docs = true),
        car("v2", "2017 Toyota Fortuner 2.8", 41_000_000, "SUV", "Auto · Diesel · 2.8 L · 96,000 km", "Kitwe", true),
        prop("p3", "2 bedroom flat in Rhodes Park", 800_000, "RENT", "Residential · to rent", "2 bed · 1 bath · furnished", "Rhodes Park, Lusaka", purpose = "RENT"),
        prop("p5", "5 hectare farm plot, Mkushi", 42_000_000, "LAND", "Agricultural · for sale", "5 ha · borehole · river frontage", "Mkushi, Central"),
        car("v3", "2015 Honda Fit Hybrid", 9_800_000, "Hatchback", "Auto · Petrol · 1.5 L · 110,000 km", "Ndola", false),
        prop("p4", "Warehouse on Mumbwa Road", 520_000_000, "COMMERCIAL", "Industrial · for sale", "1,200 m² · loading bay", "Heavy Industrial, Lusaka"),
    )

    fun answer(name: String, data: Map<String, Any?>): Map<String, Any?> = when (name) {
        "market_feed" -> {
            val seg = data["segment"] as? String ?: "ALL"
            val excl = (data["exclude"] as? List<*>)?.map { it.toString() }?.toSet() ?: emptySet()
            val list = items.filter { (seg == "ALL" || it["segment"] == seg) && it["key"] !in excl }
            mapOf("enabled" to true, "countryCode" to "ZM", "cars" to true, "property" to true, "seed" to "demo", "items" to list, "more" to false, "personalised" to false,
                "segments" to listOf("CAR" to "Cars", "HOME" to "Homes", "LAND" to "Land", "COMMERCIAL" to "Commercial", "RENT" to "To rent").map { mapOf("id" to it.first, "label" to it.second) },
                "note" to null)
        }
        "market_event" -> mapOf("ok" to true, "applied" to ((data["events"] as? List<*>)?.size ?: 0))
        "market_profile" -> if (data["reset"] == true) mapOf("reset" to true) else
            mapOf("segments" to listOf("Land", "Cars"), "places" to listOf("Lusaka"), "categories" to listOf("LAND", "Pickup"), "priceLevels" to listOf("K150,000"), "hidden" to 0, "events" to 12)
        "auto_save" -> mapOf("saved" to (data["on"] != false))
        else -> emptyMap()
    }
}
