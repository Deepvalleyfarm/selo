package selo.Nachipa01.data.repo

/** Sample automotive answers for demo mode and previews (shapes match the auto_* callables). Nothing here is real money. */
object DemoAuto {
    private val now get() = System.currentTimeMillis()
    private const val H = 3_600_000L
    private fun car(id: String, title: String, price: Long, original: Long?, town: String, km: Long, label: String, status: String = "AVAILABLE") = mapOf(
        "id" to id, "title" to title, "priceMinor" to price, "originalMinor" to original, "discountPct" to (original?.let { ((it - price) * 100 / it).toInt() } ?: 0),
        "currency" to "ZMW", "town" to town, "mileageKm" to km, "transmission" to "Automatic", "fuel" to "Diesel", "year" to 2017, "body" to "SUV",
        "negotiable" to true, "dealerName" to "Kabwe Motors", "dealerVerified" to true, "status" to status, "priceLabel" to label, "coverUrl" to null, "enhanced" to false)
    private val hireCar = mapOf("id" to "demoHire1", "title" to "2021 Toyota Fortuner", "categoryName" to "SUV", "seats" to 7, "fuel" to "Diesel", "transmission" to "Automatic",
        "town" to "Lusaka", "currency" to "ZMW", "rates" to mapOf("DAY" to 80_000L, "WEEK" to 500_000L), "depositMinor" to 100_000L, "selfDrive" to true, "chauffeur" to true,
        "delivery" to false, "photos" to emptyList<String>(), "coverUrl" to null)
    private val cars = listOf(
        car("demo1", "2017 Toyota Fortuner 2.8 GD-6", 27_500_000, 29_500_000, "Lusaka", 98_000, "FAIR"),
        car("demo2", "2018 Toyota Hilux 2.4 GD", 32_000_000, null, "Lusaka", 120_000, "BELOW_MARKET"),
        car("demo3", "2015 Honda Fit Hybrid", 9_800_000, null, "Ndola", 74_000, "ABOVE_MARKET"))
    private val specs = mapOf("make" to "Toyota", "model" to "Fortuner", "year" to 2017, "body" to "SUV", "transmission" to "Automatic", "fuel" to "Diesel", "engineCc" to 2800,
        "mileageKm" to 98_000, "drivetrain" to "4WD", "steering" to "Right-hand", "colour" to "White", "condition" to "Used", "registration" to "Registered", "trim" to "2.8 GD-6")
    private val order = mapOf("id" to "VODEMO001", "number" to "VO-DEMO001", "vehicleId" to "demo1", "title" to "2017 Toyota Fortuner 2.8 GD-6", "status" to "PART_PAID",
        "totalMinor" to 27_970_000, "receivedMinor" to 18_000_000, "currency" to "ZMW", "totalText" to "K279,700.00", "receivedText" to "K180,000.00", "dealerName" to "Kabwe Motors",
        "buyerName" to "Mwila T.", "paymentsConfirmed" to 18, "plannedPayments" to 28, "reservationUntilMs" to now + 30 * H, "disputeOpen" to false)

    private var activeProfile = "GENERAL"
    private fun demoProfiles() = listOf(
        mapOf("id" to "GENERAL", "label" to "Shop", "name" to "Mama Bupe's Veg", "entityLabel" to "General products and services", "status" to "ACTIVE", "listings" to 6, "route" to "sellerHome", "postRoute" to "addListing"),
        mapOf("id" to "CAR", "label" to "Car sales", "name" to "Bupe Motors", "entityLabel" to "Car dealer · company", "status" to "VERIFIED", "listings" to 3, "route" to "dealerHome", "postRoute" to "dealerVehicle/new"))
        fun answer(name: String, data: Map<String, Any?>): Map<String, Any?> = when (name) {
        "seller_profiles" -> mapOf("profiles" to demoProfiles(), "active" to activeProfile, "note" to "One login, PIN and Selo Ledger. Each profile has its own details, verification, listings and offers.",
            "canAdd" to listOf(mapOf("id" to "PROPERTY", "label" to "Real estate", "options" to listOf(
                mapOf("entity" to "INDIVIDUAL", "label" to "Individual", "note" to "Owner, landlord or agent", "route" to "propertySetup"),
                mapOf("entity" to "CORPORATE", "label" to "Company", "note" to "Agency, developer or property company", "route" to "propertySetup")))))
        "seller_profileSwitch" -> { activeProfile = data["profile"] as? String ?: "GENERAL"; mapOf("ok" to true, "active" to activeProfile) }
        "auto_locations" -> mapOf("countryCode" to "ZM", "provinces" to listOf(mapOf("id" to "lusaka", "name" to "Lusaka", "towns" to listOf("Lusaka", "Chongwe")),
            mapOf("id" to "copperbelt", "name" to "Copperbelt", "towns" to listOf("Ndola", "Kitwe"))),
            "vocab" to mapOf("makes" to listOf("Toyota", "Nissan", "Honda", "Mazda", "Mitsubishi", "Other"), "bodies" to listOf("SUV", "Sedan", "Hatchback", "Pickup", "Van"),
                "fuels" to listOf("Petrol", "Diesel", "Hybrid", "Electric"), "transmissions" to listOf("Automatic", "Manual"), "drivetrains" to listOf("2WD", "4WD", "AWD"),
                "steering" to listOf("Right-hand", "Left-hand"), "conditions" to listOf("Brand new", "Used", "Refurbished"),
                "registration" to listOf("Registered", "Unregistered", "Imported (not yet registered)"), "photoSlots" to listOf("side", "front", "rear", "interior", "detail"),
                "serviceKinds" to listOf(mapOf("id" to "ownership", "label" to "Change of ownership"), mapOf("id" to "insurance", "label" to "Vehicle insurance"), mapOf("id" to "delivery", "label" to "Delivery"))))
        "auto_search" -> mapOf("enabled" to true, "countryCode" to "ZM", "total" to cars.size, "filters" to emptyMap<String, Any?>(), "vehicles" to cars)
        "auto_vehicle" -> mapOf("id" to "demo1", "title" to "2017 Toyota Fortuner 2.8 GD-6", "status" to "AVAILABLE", "specs" to specs, "currency" to "ZMW", "town" to "Lusaka",
            "facts" to listOf(mapOf("key" to "serviceHistory", "label" to "Service history", "value" to "Full dealer history", "source" to "DOCUMENT", "sourceLabel" to "Document attached"),
                mapOf("key" to "accidentHistory", "label" to "Accident history", "value" to "None declared", "source" to "SELLER", "sourceLabel" to "Seller-declared"),
                mapOf("key" to "customs", "label" to "Customs clearance", "value" to "Cleared", "source" to "DOCUMENT", "sourceLabel" to "Document attached"),
                mapOf("key" to "defects", "label" to "Known defects (disclosed by seller)", "value" to null, "source" to "NOT_PROVIDED", "sourceLabel" to "Not provided")),
            "priceMinor" to 27_500_000, "originalMinor" to 29_500_000, "discountPct" to 6, "negotiable" to true, "priceText" to "K275,000.00",
            "media" to mapOf("originals" to emptyList<Any>(), "enhanced" to emptyList<Any>(), "video" to null),
            "ad" to mapOf("headline" to "2017 Toyota Fortuner 2.8 GD-6 4x4", "description" to "White 2017 Toyota Fortuner, 2.8 diesel automatic, 4WD, 98,000 km. Viewing in Lusaka at a verified dealer.", "aiWritten" to false),
            "priceIntel" to mapOf("label" to "FAIR", "n" to 31, "medianMinor" to 28_000_000, "lowMinor" to 26_000_000, "highMinor" to 30_000_000, "note" to "Indicative estimate from similar listings on SeloNaChipa, not a valuation."),
            "dealer" to mapOf("uid" to "demoDealer", "name" to "Kabwe Motors", "status" to "VERIFIED", "badge" to mapOf("label" to "Verified dealer", "tone" to "verified"), "town" to "Lusaka",
                "phone" to "+260971000000", "whatsapp" to "+260971000000", "rating" to mapOf("avg" to 4.7, "count" to 23),
                "verificationNote" to "Business documents checked by SeloNaChipa. This isn't a check of any car's mechanical condition."),
            "services" to listOf(mapOf("id" to "own", "kind" to "ownership", "name" to "Change of ownership", "priceMinor" to 150_000, "priceText" to "K1,500.00", "payee" to "DEALER", "provider" to "Kabwe Motors", "mandatory" to false, "days" to 5),
                mapOf("id" to "ins", "kind" to "insurance", "name" to "Comprehensive insurance", "priceMinor" to 320_000, "priceText" to "K3,200.00", "payee" to "THIRD_PARTY", "provider" to "Insurer Ltd", "mandatory" to false, "days" to 1)),
            "vin" to "••••••••••••3456", "saved" to false, "myThreadId" to null, "myOrder" to null, "paymentsEnabled" to true,
            "protection" to "Your money stays in Selo Escrow until you inspect and accept the car.", "similar" to cars.drop(1), "reviews" to emptyList<Any>(), "inspections" to emptyList<Any>(), "owner" to false)
        "auto_buyerHome" -> mapOf("saved" to cars.take(2), "recent" to cars, "threads" to emptyList<Any>(), "orders" to listOf(order), "requests" to emptyList<Any>(), "disputes" to emptyList<Any>())
        "auto_quote" -> mapOf("quoteId" to "QTDEMO", "number" to "QT-2026-00418", "lines" to listOf(
            mapOf("kind" to "vehicle", "label" to "2017 Toyota Fortuner 2.8 GD-6", "amountMinor" to 27_500_000, "amountText" to "K275,000.00", "payee" to "DEALER", "payeeLabel" to "Kabwe Motors"),
            mapOf("kind" to "ownership", "label" to "Change of ownership", "amountMinor" to 150_000, "amountText" to "K1,500.00", "payee" to "DEALER", "payeeLabel" to "Kabwe Motors (dealer)"),
            mapOf("kind" to "insurance", "label" to "Comprehensive insurance", "amountMinor" to 320_000, "amountText" to "K3,200.00", "payee" to "THIRD_PARTY", "payeeLabel" to "Insurer Ltd (third party)")),
            "totalMinor" to 27_970_000, "totalText" to "K279,700.00", "currency" to "ZMW", "negotiated" to true, "lockedUntilMs" to now + 47 * H, "payments" to 28, "perPaymentMaxText" to "K10,000.00",
            "services" to emptyList<Any>(), "paymentsEnabled" to true, "reservationHours" to 72,
            "note" to "Services are shown separately from the car price. Services from third parties are provided and issued by them, not by SeloNaChipa.")
        "auto_buy" -> mapOf("orderId" to "VODEMO001", "reservationHours" to 72)
        "auto_order" -> order + mapOf("as" to (if (data["as"] == "DEALER") "DEALER" else "BUYER"), "lines" to (answer("auto_quote", data)["lines"]), "balanceText" to "K99,700.00",
            "nextPaymentMinor" to 1_000_000, "nextPaymentText" to "K10,000.00", "perPaymentMaxMinor" to 1_000_000, "pendingRef" to null, "escrowStatus" to "HOLDING",
            "payments" to (1..3).map { mapOf("ref" to "SELO-VEH-VODEMO001-$it", "seq" to it, "amountText" to "K10,000.00", "status" to "CONFIRMED", "network" to "airtel", "confirmedAtMs" to now - it * H) },
            "timeline" to listOf(mapOf("event" to "RESERVED", "atMs" to now - 20 * H, "by" to "BUYER"), mapOf("event" to "PAYMENT_RECEIVED", "atMs" to now - 3 * H, "by" to "PAYMENT")),
            "checklist" to listOf(mapOf("key" to "vin", "label" to "VIN / chassis number matches the documents"), mapOf("key" to "test_drive", "label" to "Test drive done"), mapOf("key" to "keys", "label" to "All keys received")),
            "code" to null, "codeLocked" to false, "codeAttemptsLeft" to 3, "dispute" to null, "review" to null,
            "protection" to mapOf("status" to "PART_PAID", "help" to "Part paid. Every confirmed payment is held in Selo Escrow.", "steps" to listOf(
                mapOf("key" to "paid", "label" to "Pay in full into Selo Escrow", "done" to false), mapOf("key" to "handover", "label" to "Dealer starts the handover", "done" to false),
                mapOf("key" to "accept", "label" to "Accept the car in the app", "done" to false), mapOf("key" to "code", "label" to "Give your code to the dealer", "done" to false))),
            "releaseChecks" to listOf(mapOf("key" to "not_fully_paid", "text" to "The full price hasn't been received yet.")),
            "settlement" to mapOf("vehicleMinor" to 27_500_000, "dealerServicesMinor" to 150_000, "thirdPartyMinor" to 320_000, "commissionMinor" to 2_750_000, "serviceCommissionMinor" to 15_000,
                "platformFeeMinor" to 0, "netMinor" to 24_885_000, "platformMinor" to 2_765_000, "preview" to true, "thirdParty" to listOf(mapOf("label" to "Comprehensive insurance", "provider" to "Insurer Ltd", "amountMinor" to 320_000))))
        "auto_orders" -> mapOf("orders" to listOf(order))
        "auto_dealerGet" -> mapOf("dealer" to null, "countryCode" to "ZM", "countryOpen" to true, "requirements" to mapOf("DEALERSHIP" to listOf("registration_certificate", "rep_id", "yard_photo"), "PRIVATE" to listOf("owner_id")), "sellerType" to "GENERAL", "role" to "SELLER",
            "fees" to mapOf("commissionPct" to 10, "platformFeeMinor" to 0, "servicePct" to 10, "note" to "SeloNaChipa takes 10% of the car price when a sale completes. Example: on K185,000.00 you receive K166,500.00. Services you add pay 10%. Listing is free."))
        "auto_dealerDashboard" -> mapOf("dealer" to mapOf("status" to "VERIFIED", "kind" to "DEALERSHIP", "name" to "Kabwe Motors", "rating" to mapOf("sum" to 108, "count" to 23)), "currency" to "ZMW",
            "ledgerBalanceMinor" to 48_210_000, "inEscrowMinor" to 18_000_000, "counts" to mapOf("active" to 14, "reserved" to 2, "awaitingDelivery" to 1, "drafts" to 1, "paused" to 0, "soldThisMonth" to 3,
                "enquiries" to 5, "openOffers" to 2, "disputes" to 0, "views" to 1_284), "salesThisMonthMinor" to 81_000_000, "commissionThisMonthMinor" to 8_100_000, "netThisMonthMinor" to 72_900_000,
            "attention" to listOf(mapOf("kind" to "offer", "threadId" to "demo1_b", "text" to "2017 Toyota Fortuner: offer K255,000.00 waiting"), mapOf("kind" to "handover", "orderId" to "VODEMO001", "text" to "2018 Toyota Hilux: fully paid — start the handover")),
            "recentOrders" to listOf(order))
        "auto_myVehicles" -> mapOf("vehicles" to cars.map { it + mapOf("adStatus" to "APPROVED", "views" to 120, "saves" to 8, "flags" to 0, "publishRequested" to false) })
        "auto_dealerInbox" -> mapOf("threads" to listOf(mapOf("id" to "demo1_b", "vehicleId" to "demo1", "vehicleTitle" to "2017 Toyota Fortuner 2.8 GD-6", "buyerName" to "Mwila T.", "dealerName" to "Kabwe Motors",
            "lastMessage" to "New offer: K255,000.00", "updatedAtMs" to now - H, "unread" to 1, "currency" to "ZMW", "askingMinor" to 27_500_000,
            "offer" to mapOf("amountMinor" to 25_500_000, "by" to "BUYER", "status" to "OPEN", "expiresAtMs" to now + 20 * H, "round" to 1))))
        "auto_thread" -> mapOf("thread" to mapOf("id" to "demo1_b", "vehicleId" to "demo1", "vehicleTitle" to "2017 Toyota Fortuner 2.8 GD-6", "askingMinor" to 27_500_000, "currency" to "ZMW",
            "buyerName" to "Mwila T.", "dealerName" to "Kabwe Motors", "round" to 2, "status" to "OPEN", "offers" to listOf(mapOf("amountMinor" to 25_500_000, "by" to "BUYER", "status" to "COUNTERED", "round" to 1)),
            "offer" to mapOf("amountMinor" to 27_000_000, "by" to "DEALER", "status" to "OPEN", "expiresAtMs" to now + 20 * H, "round" to 2, "note" to "Best price, valid 24 h")),
            "as" to "BUYER", "messages" to listOf(mapOf("by" to "BUYER", "text" to "Is the Fortuner still available?", "atMs" to now - 5 * H), mapOf("by" to "DEALER", "text" to "Yes, viewing any day 8–17 h.", "atMs" to now - 4 * H)),
            "suggestion" to null)
        // Car hire (demo shapes only; no real operators or prices)
        "hire_categories" -> mapOf("categories" to listOf(mapOf("id" to "suv", "name" to "SUV"), mapOf("id" to "sedan", "name" to "Sedan"), mapOf("id" to "van", "name" to "Van / minibus")))
        "hire_search" -> mapOf("open" to true, "vehicles" to listOf(hireCar))
        "hire_vehicle" -> mapOf("vehicle" to hireCar + mapOf("busyDays" to emptyList<String>(), "description" to "Demo vehicle."), "operator" to mapOf("uid" to "demoOp", "name" to "Demo Car Hire", "verified" to true,
            "note" to "Identity and business documents checked by SeloNaChipa staff."), "bookingFee" to null, "confirmHours" to 24)
        "hire_bookings" -> mapOf("bookings" to emptyList<Any>())
        "hire_operatorGet" -> mapOf("operator" to null, "countryCode" to "ZM", "open" to true, "requiredDocs" to mapOf("INDIVIDUAL" to listOf("idFront", "idBack", "proofOfAddress"),
            "COMPANY" to listOf("idFront", "idBack", "registration", "proofOfAddress")))
        "hire_myVehicles" -> mapOf("vehicles" to emptyList<Any>(), "feeNote" to "SeloNaChipa takes 10% of the hire charges before tax when a hire completes. Example: on K3,000.00 you receive K2,700.00. The deposit isn't charged.")
        "hire_aiDescribe" -> mapOf("description" to "${listOf(data["colour"], data["year"], data["make"], data["model"]).filterNotNull().joinToString(" ")} for hire. Self-drive hire.", "source" to "TEMPLATE", "note" to null)
        "svc_aiDescribe" -> mapOf("description" to "${data["businessName"]} offers car services in ${data["town"]}.", "source" to "TEMPLATE", "note" to null)
        "hire_subscriptionQuote" -> mapOf("currency" to "ZMW", "options" to emptyList<Any>(), "message" to "Demo mode: subscription prices are set by SeloNaChipa in the back office.")
        else -> mapOf("ok" to true, "message" to "Demo mode — nothing was sent.", "id" to "demo1", "threadId" to "demo1_b", "status" to "AVAILABLE")
    }
}
