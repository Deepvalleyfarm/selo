package selo.Nachipa01.data.repo

/** Sample real estate answers for demo mode and previews (shapes match the re_* callables). Nothing here is real money. */
object DemoProperty {
    private val now get() = System.currentTimeMillis()
    private const val H = 3_600_000L
    private const val D = 24 * H
    private fun k(v: Long) = "K%,.2f".format(v / 100.0)
    private fun card(id: String, title: String, purpose: String, cat: String, catLabel: String, price: Long, summary: String, town: String, suburb: String, lat: Double, lng: Double,
                     verified: Boolean = true, docs: Boolean = false, featured: Boolean = false, beds: Int? = null) = mapOf(
        "id" to id, "title" to title, "purpose" to purpose, "category" to cat, "categoryLabel" to catLabel, "priceMinor" to price, "currency" to "ZMW", "priceText" to k(price),
        "pricePeriod" to (if (purpose == "RENT") "MONTH" else null), "summary" to summary, "town" to town, "suburb" to suburb, "province" to "Lusaka", "countryCode" to "ZM",
        "gps" to mapOf("lat" to lat, "lng" to lng), "pinned" to verified, "coverUrl" to null, "photos" to emptyList<String>(), "photoCount" to 5, "videoUrl" to null, "status" to "ACTIVE", "featured" to featured,
        "seller" to mapOf("uid" to "demoSeller", "name" to "Chanda Properties", "verified" to verified), "docsReviewed" to docs, "acceptOffers" to true, "buyNow" to (purpose == "SALE"),
        "bedrooms" to beds, "facilities" to listOf("Borehole", "Wall & gate"), "servicesCount" to 2, "views" to 312, "saves" to 18,
        "description" to "Quiet, well-kept property close to schools and shops. Viewing by appointment through SeloNaChipa.",
        "cta" to (if (purpose == "RENT") listOf("VIEWING", "APPLY") else listOf("OFFER", "VIEWING", "BUY_NOW")), "saved" to false, "paymentsEnabled" to true)
    private val cards = listOf(
        card("p1", "3 bedroom house in Kabulonga", "SALE", "RESIDENTIAL", "Residential", 285_000_000, "3 bed · 2 bath · 240 m²", "Lusaka", "Kabulonga", -15.41, 28.33, docs = true, featured = true, beds = 3),
        card("p2", "1 acre residential plot, Chongwe", "SALE", "LAND", "Land / plot", 15_000_000, "1 acre · Residential · Title deed", "Chongwe", "Chalimbana", -15.33, 28.68),
        card("p3", "2 bedroom flat in Rhodes Park", "RENT", "RESIDENTIAL", "Residential", 800_000, "2 bed · 1 bath · furnished", "Lusaka", "Rhodes Park", -15.40, 28.30, beds = 2),
        card("p4", "Warehouse on Mumbwa Road", "SALE", "INDUSTRIAL", "Industrial", 520_000_000, "1,200 m² · loading bay", "Lusaka", "Heavy Industrial", -15.42, 28.24, verified = false))
    private val txn = mapOf("id" to "REDEMO001", "number" to "RE-DEMO001", "kind" to "SALE", "listingId" to "p1", "title" to "3 bedroom house in Kabulonga", "status" to "PART_PAID",
        "priceMinor" to 285_000_000, "receivedMinor" to 77_000_000, "currency" to "ZMW", "priceText" to k(285_000_000), "receivedText" to k(77_000_000), "balanceText" to k(208_000_000),
        "pct" to 27, "buyerName" to "Mwila T.", "sellerName" to "Chanda Properties", "createdAtMs" to now - 5 * D, "disputeOpen" to false, "hold" to null,
        "help" to "Part paid. Every confirmed payment is held against this transaction.")
    private val offer = mapOf("id" to "OFDEMO1", "listingId" to "p1", "listingTitle" to "3 bedroom house in Kabulonga", "amountMinor" to 270_000_000, "askingMinor" to 285_000_000,
        "amountText" to k(270_000_000), "askingText" to k(285_000_000), "belowAskingPct" to 5, "currency" to "ZMW", "status" to "OPEN", "by" to "BUYER", "round" to 1, "planText" to "20% / 30% / 30% / 20%",
        "myTurn" to true, "msLeft" to 40 * H, "expiresAtMs" to now + 40 * H, "buyerName" to "Mwila T.", "conditions" to "Subject to title search",
        "history" to listOf(mapOf("by" to "BUYER", "action" to "OFFER", "amountText" to k(270_000_000), "atMs" to now - 8 * H)))

    private fun km(a: Map<*, *>, lat: Double, lng: Double): Double {
        val la = (a["lat"] as Number).toDouble(); val ln = (a["lng"] as Number).toDouble()
        val dLat = Math.toRadians(lat - la); val dLng = Math.toRadians(lng - ln)
        val h = Math.sin(dLat / 2).let { it * it } + Math.cos(Math.toRadians(la)) * Math.cos(Math.toRadians(lat)) * Math.sin(dLng / 2).let { it * it }
        return 2 * 6371 * Math.asin(Math.sqrt(h))
    }
    /** Filters, sort and distance as re_search does them (exact pins only get a distance). */
    private fun search(data: Map<String, Any?>): Map<String, Any?> {
        val f = (data["filters"] as? Map<*, *>).orEmpty()
        val from = data["from"] as? Map<*, *>
        var list = cards.filter { c ->
            (f["purpose"] == null || c["purpose"] == f["purpose"]) && (f["category"] == null || c["category"] == f["category"]) && (f["town"] == null || c["town"] == f["town"]) &&
                ((f["priceMin"] as? Number)?.let { (c["priceMinor"] as Number).toLong() >= it.toLong() } ?: true) && ((f["priceMax"] as? Number)?.let { (c["priceMinor"] as Number).toLong() <= it.toLong() } ?: true) &&
                (f["verifiedOnly"] != true || (c["seller"] as Map<*, *>)["verified"] == true) && (f["pinnedOnly"] != true || c["pinned"] == true)
        }.map { c -> if (from != null && c["pinned"] == true) c + ("distanceKm" to Math.round(km(from, ((c["gps"] as Map<*, *>)["lat"] as Number).toDouble(), ((c["gps"] as Map<*, *>)["lng"] as Number).toDouble()) * 10) / 10.0) else c }
        list = when (data["sort"]) {
            "price_asc" -> list.sortedBy { (it["priceMinor"] as Number).toLong() }; "price_desc" -> list.sortedByDescending { (it["priceMinor"] as Number).toLong() }
            "nearest" -> if (from == null) list else list.sortedBy { c -> (c["gps"] as Map<*, *>).let { km(from, (it["lat"] as Number).toDouble(), (it["lng"] as Number).toDouble()) } }
            else -> list
        }
        return mapOf("enabled" to true, "countryCode" to "ZM", "total" to list.size, "filters" to f, "listings" to list, "note" to null)
    }
    /** Demo directions: an L-shaped drive (north/south, then east/west) to the pin. */
    private fun directions(data: Map<String, Any?>): Map<String, Any?> {
        val c = cards.first { it["id"] == data["listingId"] }
        val to = c["gps"] as Map<*, *>; val from = data["from"] as Map<*, *>
        val tLat = (to["lat"] as Number).toDouble(); val tLng = (to["lng"] as Number).toDouble()
        val fLat = (from["lat"] as Number).toDouble(); val fLng = (from["lng"] as Number).toDouble()
        val corner = mapOf("lat" to tLat, "lng" to fLng)
        fun pts(a: Pair<Double, Double>, b: Pair<Double, Double>) = (0..8).map { i -> mapOf("lat" to a.first + (b.first - a.first) * i / 8, "lng" to a.second + (b.second - a.second) * i / 8) }
        val leg1 = km(from, tLat, fLng); val leg2 = km(corner, tLat, tLng)
        val turn = if (tLng > fLng) "Turn right" else "Turn left"
        return mapOf("distanceM" to ((leg1 + leg2) * 1000).toInt(), "durationS" to ((leg1 + leg2) / 35 * 3600).toInt(), "source" to "demo", "routeKey" to "property:${c["id"]}",
            "destination" to to, "title" to c["title"], "steps" to listOf(
                mapOf("instruction" to (if (tLat > fLat) "Head north" else "Head south") + " on Independence Avenue", "maneuver" to "straight", "distanceM" to (leg1 * 1000).toInt(), "durationS" to (leg1 / 35 * 3600).toInt(), "points" to pts(fLat to fLng, tLat to fLng), "legIndex" to 0),
                mapOf("instruction" to "$turn onto Kabulonga Road", "maneuver" to (if (tLng > fLng) "turn-right" else "turn-left"), "distanceM" to (leg2 * 1000).toInt(), "durationS" to (leg2 / 35 * 3600).toInt(), "points" to pts(tLat to fLng, tLat to tLng), "legIndex" to 0),
                mapOf("instruction" to "Arrive at the property", "maneuver" to "arrive", "distanceM" to 0, "durationS" to 0, "points" to emptyList<Any>(), "legIndex" to 0)))
    }

    fun answer(name: String, data: Map<String, Any?>): Map<String, Any?> = when (name) {
        "re_locations" -> mapOf("countryCode" to "ZM", "enabled" to true, "currency" to "ZMW",
            "provinces" to listOf(mapOf("id" to "lusaka", "name" to "Lusaka", "towns" to listOf("Lusaka", "Chongwe", "Kafue")), mapOf("id" to "cb", "name" to "Copperbelt", "towns" to listOf("Ndola", "Kitwe"))),
            "popular" to listOf(mapOf("town" to "Lusaka", "count" to 42), mapOf("town" to "Ndola", "count" to 9)),
            "vocab" to mapOf("categories" to listOf("RESIDENTIAL" to "Residential", "COMMERCIAL" to "Commercial", "INDUSTRIAL" to "Industrial", "LAND" to "Land / plot", "AGRICULTURAL" to "Agricultural", "DEVELOPMENT" to "New development").map { mapOf("id" to it.first, "label" to it.second) },
                "facilities" to listOf("Borehole", "Solar backup", "Wall & gate", "Garden", "Pool", "Fibre", "Garage"), "tenures" to listOf("Title deed (freehold)", "Leasehold", "Customary tenure"),
                "interests" to listOf("OWNER" to "Registered owner", "AGENT_MANDATE" to "Agent with the owner's mandate", "DEVELOPER" to "Developer").map { mapOf("id" to it.first, "label" to it.second) },
                "units" to listOf("m2", "ha", "acre"), "areaUnit" to "m2", "landUnit" to "acre", "offerHours" to listOf(24, 48, 72), "planPresets" to mapOf("FULL" to listOf(100), "TWO" to listOf(50, 50), "FOUR" to listOf(20, 30, 30, 20)),
                "serviceKinds" to listOf("valuation" to "Property valuation", "title_transfer" to "Title transfer assistance", "survey" to "Land survey").map { mapOf("id" to it.first, "label" to it.second) },
                "specFields" to mapOf("RESIDENTIAL" to listOf(mapOf("key" to "bedrooms", "label" to "Bedrooms", "type" to "int", "required" to true), mapOf("key" to "bathrooms", "label" to "Bathrooms", "type" to "int", "required" to true), mapOf("key" to "floorArea", "label" to "Floor area", "type" to "area")),
                    "LAND" to listOf(mapOf("key" to "landArea", "label" to "Total land area", "type" to "area", "required" to true), mapOf("key" to "landUse", "label" to "Land use", "type" to "choice", "options" to listOf("Residential", "Commercial", "Agricultural"), "required" to true),
                        mapOf("key" to "tenure", "label" to "Title or tenure", "type" to "choice", "options" to listOf("Title deed (freehold)", "Leasehold"), "required" to true))),
                "documents" to listOf(mapOf("key" to "title_deed", "name" to "Certificate of title", "mandatory" to false))))
        "re_feed" -> mapOf("enabled" to true, "countryCode" to "ZM", "total" to cards.size, "next" to null, "items" to cards.filter { data["purpose"] == null || it["purpose"] == data["purpose"] })
        "re_search" -> search(data)
        "re_directions" -> directions(data)
        "re_home" -> mapOf("enabled" to true, "countryCode" to "ZM", "currency" to "ZMW", "featured" to cards.take(2), "newest" to cards, "verifiedSellers" to emptyList<Any>(),
            "popular" to listOf(mapOf("town" to "Lusaka", "count" to 42)), "safety" to "Only pay through SeloNaChipa so your money stays protected. Never share your PIN or OTP.")
        "re_listing" -> cards.first { it["id"] == (data["id"] ?: "p1") || data["id"] == null }.let { c -> c + mapOf(
            "specs" to listOf(mapOf("key" to "bedrooms", "label" to "Bedrooms", "value" to "3"), mapOf("key" to "bathrooms", "label" to "Bathrooms", "value" to "2"), mapOf("key" to "floorArea", "label" to "Floor area", "value" to "240 m²")),
            "approximate" to true, "exactAddress" to null, "interest" to "Registered owner", "tenure" to "Title deed (freehold)", "rent" to (if (c["purpose"] == "RENT") mapOf("period" to "MONTH", "depositMinor" to 1_600_000, "minMonths" to 6) else null),
            "media" to mapOf("photos" to (1..5).map { mapOf("url" to null, "label" to "$it / 5", "visualisation" to false) }, "video" to null),
            "seller" to mapOf("uid" to "demoSeller", "name" to "Chanda Properties", "kindLabels" to listOf("Property owner"), "town" to "Lusaka", "badges" to mapOf("verified" to true, "label" to "SeloNaChipa Verified"),
                "rating" to mapOf("avg" to 4.8, "count" to 12), "completedDeals" to 7, "responseMins" to 35, "verificationNote" to "Identity and business details checked by SeloNaChipa. This doesn't confirm the title of any property."),
            "documents" to mapOf("reviewed" to (c["docsReviewed"] == true), "label" to (if (c["docsReviewed"] == true) "Documents reviewed" else "Not reviewed"), "detail" to "Title deed checked against the seller's ID · 2026-11-02", "limitations" to "Not a legal search at the lands registry."),
            "services" to listOf(mapOf("id" to "s1", "kind" to "valuation", "label" to "Property valuation", "name" to "Property valuation", "priceText" to "From K2,500.00", "provider" to "Lusaka Valuers", "payee" to "THIRD_PARTY")),
            "servicesNote" to "Professional services are provided by the named provider, not by SeloNaChipa.", "priceHistory" to emptyList<Any>(), "myOffer" to null, "myTxn" to null, "myViewing" to null,
            "reviews" to emptyList<Any>(), "similar" to cards.drop(1).take(2), "escrowPartner" to "Partner Bank (demo)", "offerHours" to listOf(24, 48, 72), "maxInstalments" to 12, "owner" to false,
            "safety" to listOf("Only pay through SeloNaChipa so your money stays protected.", "Never share your PIN or OTP.", "An online listing doesn't prove ownership: check the documents independently.")) }
        "re_compare" -> mapOf("properties" to cards.take(2), "table" to emptyList<Any>(), "summary" to listOf("The plot is cheaper per square metre; the house has reviewed documents."), "note" to "Based on listing data only; get independent legal and valuation advice.")
        "re_myDeals" -> mapOf("offers" to listOf(offer + mapOf("myTurn" to false)), "txns" to listOf(txn), "applications" to emptyList<Any>(), "saved" to cards.take(2),
            "viewings" to listOf(mapOf("id" to "v1", "listingTitle" to "2 bedroom flat in Rhodes Park", "status" to "CONFIRMED", "confirmedAtMs" to now + 2 * D)))
        "re_offers" -> mapOf("offers" to listOf(offer))
        "re_offerGet" -> mapOf("offer" to offer, "others" to emptyList<Any>())
        "re_txn" -> mapOf("txn" to txn + mapOf("me" to (if (data["as"] == "SELLER") "SELLER" else "BUYER"), "raw" to mapOf("commission" to mapOf("pct" to 2), "reservation" to mapOf("untilMs" to now + 9 * D))),
            "held" to mapOf("propertyMinor" to 77_000_000, "text" to k(77_000_000), "with" to "Held with Partner Bank (demo) under SeloNaChipa's escrow arrangement"),
            "schedule" to mapOf("balanceText" to k(208_000_000), "schedule" to listOf(
                mapOf("seq" to 1, "pct" to 20, "amountText" to k(57_000_000), "paidText" to k(57_000_000), "status" to "PAID", "dueAtMs" to now - 5 * D),
                mapOf("seq" to 2, "pct" to 30, "amountText" to k(85_500_000), "paidText" to k(20_000_000), "status" to "DUE", "dueAtMs" to now + 25 * D),
                mapOf("seq" to 3, "pct" to 30, "amountText" to k(85_500_000), "paidText" to k(0), "status" to "UPCOMING", "dueAtMs" to now + 55 * D),
                mapOf("seq" to 4, "pct" to 20, "amountText" to k(57_000_000), "paidText" to k(0), "status" to "UPCOMING", "dueAtMs" to now + 85 * D))),
            "payments" to listOf(mapOf("ref" to "SELO-RE-REDEMO001-2", "amountText" to k(20_000_000), "status" to "CONFIRMED", "network" to "airtel", "purpose" to "PROPERTY", "createdAtMs" to now - D),
                mapOf("ref" to "SELO-RE-REDEMO001-1", "amountText" to k(57_000_000), "status" to "CONFIRMED", "network" to "mtn", "purpose" to "PROPERTY", "createdAtMs" to now - 4 * D)),
            "timeline" to listOf(mapOf("event" to "OFFER_ACCEPTED", "atMs" to now - 5 * D, "by" to "seller"), mapOf("event" to "PAYMENT_CONFIRMED", "atMs" to now - D, "by" to "provider")),
            "agreement" to mapOf("version" to 1, "lines" to listOf("Price: ${k(285_000_000)}", "Payments: 20% / 30% / 30% / 20%", "Money is held with Partner Bank (demo) until completion is confirmed.")),
            "dispute" to null, "checklists" to mapOf("seller" to listOf("Signed contract of sale", "Consent to assign obtained", "Keys handed over"), "buyer" to listOf("I received the keys", "The documents match")),
            "disputeReasons" to listOf(mapOf("id" to "documents_problem", "label" to "Problem with the documents"), mapOf("id" to "not_as_described", "label" to "Not as described")),
            "releaseBlockers" to listOf("The full agreed price hasn't been received and confirmed."), "actions" to listOf("PAY", "CANCEL", "REPORT_PROBLEM"), "paymentsEnabled" to true,
            "escrowSteps" to listOf("Offer accepted", "Transaction created", "Payments received", "Payments reconciled", "Documents and transfer", "Buyer confirms", "Release review", "Settlement"))
        "re_sellerGet" -> mapOf("seller" to null, "countryCode" to "ZM", "countryOpen" to true, "currency" to "ZMW",
            "kinds" to listOf("OWNER" to "Property owner", "AGENT" to "Estate agent", "AGENCY" to "Real estate agency", "DEVELOPER" to "Developer", "MANAGER" to "Property manager", "SERVICE" to "Property services").map { mapOf("id" to it.first, "label" to it.second) },
            "entity" to "INDIVIDUAL", "documents" to listOf(mapOf("key" to "id", "name" to "National ID or passport", "mandatory" to true, "status" to "UPLOAD")),
            "verifiedPrice" to mapOf("individualMinor" to 240_000, "corporateMinor" to 600_000, "graceDays" to 7), "role" to "SELLER",
            "note" to "Two separate checks: this verifies you. Each property's title or lease papers are reviewed separately before it can show Property Documents Reviewed.")
        "re_fees" -> mapOf("free" to true, "currency" to "ZMW", "lines" to listOf(mapOf("kind" to "listing", "label" to "Free listing · sale · live for 90 days", "amountMinor" to 0, "amountText" to "Free")),
            "totalMinor" to 0, "totalText" to k(0), "listingDays" to (if (data["purpose"] == "RENT") 60 else 90), "featuredDays" to 14, "boost" to mapOf("amountMinor" to 20_000, "amountText" to k(20_000), "days" to 14),
            "verified" to mapOf("individualMinor" to 240_000, "corporateMinor" to 600_000, "state" to "NOT_APPROVED"), "tickNote" to "The tick confirms who you are. It does not confirm title to any property.")
        "re_sellerDashboard" -> mapOf("setUp" to true, "status" to "APPROVED", "badges" to mapOf("verified" to true, "label" to "SeloNaChipa Verified"), "currency" to "ZMW",
            "ledger" to mapOf("availableText" to k(48_210_000), "heldText" to k(77_000_000), "heldCount" to 1),
            "kpis" to mapOf("active" to 3, "underOffer" to 1, "sold" to 2, "rented" to 1, "drafts" to 1, "views" to 1284, "saves" to 56, "enquiries" to 14, "openOffers" to 1, "unread" to 2, "viewingRequests" to 1, "applications" to 1),
            "attention" to listOf(mapOf("kind" to "OFFER", "text" to "Offer ${k(270_000_000)} on 3 bedroom house in Kabulonga — expires in 40 h", "link" to "selo://property/offer/OFDEMO1"),
                mapOf("kind" to "VIEWING", "text" to "Mwila T. wants to view 2 bedroom flat in Rhodes Park", "link" to "selo://property/seller/viewings")),
            "txns" to listOf(txn), "subscription" to mapOf("status" to "ACTIVE", "paidUntilMs" to now + 200 * D))
        "re_myListings" -> mapOf("canPin" to true, "listings" to cards.map { it + mapOf("expiresAtMs" to now + 60 * D, "offersCount" to 1, "enquiries" to 4, "flags" to 0, "docReview" to mapOf("label" to "Not reviewed")) })
        "re_viewings" -> mapOf("viewings" to listOf(mapOf("id" to "v1", "listingTitle" to "2 bedroom flat in Rhodes Park", "buyerName" to "Mwila T.", "status" to "REQUESTED", "slots" to listOf(now + 2 * D, now + 3 * D))))
        "re_threads" -> mapOf("threads" to listOf(mapOf("id" to "t1", "listingTitle" to "3 bedroom house in Kabulonga", "buyerName" to "Mwila T.", "sellerName" to "Chanda Properties", "last" to "Is the price negotiable?", "updatedAtMs" to now - H)))
        "re_thread" -> mapOf("thread" to mapOf("id" to "t1", "listingTitle" to "3 bedroom house in Kabulonga"), "as" to "BUYER",
            "messages" to listOf(mapOf("by" to "BUYER", "text" to "Is the price negotiable?", "atMs" to now - 2 * H), mapOf("by" to "SELLER", "text" to "Yes — make an offer in the app.", "atMs" to now - H)))
        "re_growth" -> mapOf("share" to mapOf("salePct" to 2, "platformPct" to 60, "growthPartnerPct" to 25, "buyerReferrerPct" to 15),
            "example" to mapOf("price" to k(250_000_000), "commission" to k(5_000_000), "platform" to k(3_000_000), "growthPartner" to k(1_250_000), "buyerReferrer" to k(750_000)),
            "rules" to listOf("Earned only on a sale that is settled through SeloNaChipa.", "Never on your own purchase or sale, or between connected accounts.", "Reversed if the sale is refunded."), "earnings" to emptyList<Any>())
        "re_applications" -> mapOf("applications" to emptyList<Any>())
        "re_listingSubmit" -> mapOf("ok" to true, "status" to "PENDING_REVIEW", "message" to "Your listing is submitted. It goes live after a quick check, usually within a day. Listing is free: nothing was charged.")
        "re_chargePay" -> mapOf("status" to "PENDING", "ref" to "SELO-PRF-DEMO-1", "totalText" to k(20_000), "message" to "Demo mode — nothing was charged.")
        "re_pay" -> mapOf("ref" to "SELO-RE-REDEMO001-3", "amountText" to k(1_000_000), "message" to "Demo mode — nothing was charged.")
        else -> mapOf("ok" to true, "message" to "Demo mode — nothing was sent.", "id" to "p1", "txnId" to "REDEMO001", "threadId" to "t1")
    }
}
