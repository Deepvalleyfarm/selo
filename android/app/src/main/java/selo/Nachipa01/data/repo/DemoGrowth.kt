package selo.Nachipa01.data.repo

/** Sample Growth Network answers for demo mode and UI previews (shapes match the growth_* callables). */
object DemoGrowth {
    private val day = 86_400_000L
    private val now get() = System.currentTimeMillis()
    fun answer(name: String): Map<String, Any?> = when (name) {
        "auth_partnerPreview" -> mapOf("valid" to true, "name" to "Copperbelt Partners", "countryCode" to "ZM", "code" to "PZM-7KQ3XD")
        "me_partner" -> mapOf("linked" to true, "partner" to mapOf("name" to "Copperbelt Partners", "support" to mapOf("phone" to "+260977000111", "whatsapp" to "+260977000111",
            "email" to "help@cbtp.zm", "hours" to "Mon–Sat 08:00–17:00", "officeAddress" to "Plot 12, Independence Ave, Ndola")), "sinceMs" to now - 20 * day, "code" to "PZM-7KQ3XD")
        "me_partnerClaim" -> mapOf("ok" to true, "partner" to "Copperbelt Partners")
        "growth_overview" -> mapOf(
            "programme" to mapOf("enabled" to true, "accrualEnabled" to true, "level2Enabled" to false, "roleEnabled" to true, "termsVersion" to "2026-12-v1",
                "settlementDelayHours" to 72, "rewardExpiryDays" to 180, "maxRedeemPct" to 50),
            "me" to mapOf("role" to "BUYER", "state" to "revenue_generating", "enrolled" to true, "enrolledTermsVersion" to "2026-12-v1", "risk" to "low", "sponsor" to "Mutale K.", "promoOptOut" to false),
            "share" to mapOf("code" to "SNMW4K7P", "link" to "https://selonachipa.com/g/SNMW4K7P", "qrText" to "https://selonachipa.com/g/SNMW4K7P",
                "whatsapp" to "https://wa.me/?text=Join%20me%20on%20SeloNaChipa", "shareText" to "Join me on SeloNaChipa: https://selonachipa.com/g/SNMW4K7P", "linkDisabled" to false),
            "stats" to mapOf("invitations" to 14, "clicks" to 31, "registrations" to 9, "direct" to 9, "indirect" to 4, "revenueClients" to 6, "revenueClientsL2" to 2,
                "networkTxNgwee" to 1_284_000, "networkTxCount" to 57, "networkContributionNgwee" to 96_400),
            "commissions" to mapOf("PENDING" to mapOf("count" to 3, "amountNgwee" to 1_240), "HELD_REVIEW" to mapOf("count" to 0, "amountNgwee" to 0),
                "APPROVED" to mapOf("count" to 21, "amountNgwee" to 4_580), "REVERSED" to mapOf("count" to 1, "amountNgwee" to 372)),
            "wallet" to mapOf("pendingNgwee" to 1_240, "availableNgwee" to 3_210, "reservedNgwee" to 0, "redeemedNgwee" to 1_370, "reversedNgwee" to 372, "expiredNgwee" to 0, "debtNgwee" to 0),
            "tier" to mapOf("name" to "Silver", "next" to mapOf("name" to "Gold", "minRevenueClients" to 15, "minContributionNgwee" to 500_000)),
        )
        "growth_network" -> mapOf("summary" to mapOf("direct" to 3, "indirect" to 1, "verified" to 4, "revenue" to 3, "inactive" to 0, "suspended" to 0), "members" to listOf(
            mapOf("name" to "Chanda M.", "role" to "SELLER", "level" to 1, "state" to "revenue_generating", "joinedAt" to now - 40 * day, "transactions" to 18, "earnedNgwee" to 2_150),
            mapOf("name" to "Natasha P.", "role" to "BUYER", "level" to 1, "state" to "revenue_generating", "joinedAt" to now - 21 * day, "transactions" to 6, "earnedNgwee" to 980),
            mapOf("name" to "Kelvin B.", "role" to "RIDER", "level" to 1, "state" to "active", "joinedAt" to now - 9 * day, "transactions" to 3, "earnedNgwee" to 0),
            mapOf("name" to "Joyce L.", "role" to "BUYER", "level" to 2, "via" to "Chanda M.", "state" to "revenue_generating", "joinedAt" to now - 5 * day, "transactions" to 2, "earnedNgwee" to 0)))
        "growth_commissions" -> mapOf("items" to listOf(
            mapOf("status" to "APPROVED", "help" to "Approved — the credits are in your rewards wallet.", "level" to 1, "category" to "product", "amountNgwee" to 372, "ratePct" to 5, "eligibleNgwee" to 7_450, "createdAt" to now - 6 * day, "expiresAt" to now + 170 * day),
            mapOf("status" to "PENDING", "help" to "Waiting for the settlement period to end.", "level" to 1, "category" to "parcel", "amountNgwee" to 210, "ratePct" to 5, "eligibleNgwee" to 4_200, "createdAt" to now - day, "availableAt" to now + 2 * day)))
        "growth_ledger" -> mapOf("entries" to listOf(mapOf("type" to "APPROVE", "delta" to mapOf("available" to 372), "at" to now - 3 * day), mapOf("type" to "REDEEM", "delta" to mapOf("redeemed" to 1_370), "at" to now - 2 * day, "sourceKind" to "order", "sourceId" to "SNC8K2")),
            "lots" to listOf(mapOf("remainingNgwee" to 3_210, "expiresAt" to now + 170 * day)))
        "growth_benefits" -> mapOf("grants" to emptyList<Any>(), "campaigns" to listOf(mapOf("name" to "Bring 5 active buyers", "description" to "K50 in credits when 5 people you invite complete a purchase.",
            "metric" to "revenue_clients", "target" to 5, "progress" to 3, "endAt" to now + 20 * day, "claimed" to false)))
        "growth_analytics" -> mapOf("earned" to listOf(mapOf("key" to "2026-10", "value" to 900), mapOf("key" to "2026-11", "value" to 2_400), mapOf("key" to "2026-12", "value" to 1_612)),
            "contribution" to listOf(mapOf("key" to "2026-10", "value" to 18_000), mapOf("key" to "2026-11", "value" to 48_000), mapOf("key" to "2026-12", "value" to 30_400)),
            "registrations" to listOf(mapOf("key" to "2026-10", "value" to 2), mapOf("key" to "2026-11", "value" to 5), mapOf("key" to "2026-12", "value" to 2)))
        "growth_rules" -> mapOf("termsVersion" to "2026-12-v1", "settlementDelayHours" to 72, "rewardExpiryDays" to 180, "level2Enabled" to false, "qualification" to mapOf("RIDER" to 5),
            "rates" to mapOf("product" to mapOf("enabled" to true, "l1Pct" to 5, "l2Pct" to 0), "parcel" to mapOf("enabled" to true, "l1Pct" to 5, "l2Pct" to 0)),
            "terms" to listOf(mapOf("heading" to "1. Joining is free", "body" to "No fee, and you never have to buy anything to become a referrer."),
                mapOf("heading" to "3. What earns rewards", "body" to "Only completed, paid and settled transactions by people in your network — never sign-ups.")))
        "growth_redeemPreview" -> mapOf("availableNgwee" to 3_210, "usableNgwee" to 3_210, "applicableNgwee" to 3_210, "maxPct" to 50, "enabled" to true)
        "growth_tpReferral" -> mapOf(
            "programme" to mapOf("enabled" to false, "ratePct" to 10, "windowMonths" to 12, "holdDays" to 30, "capByCurrency" to mapOf("ZMW" to 1_000_000), "termsVersion" to "2026-12-tp-v1",
                "minPayoutMinor" to mapOf("ZMW" to 5_000)),
            "me" to mapOf("category" to "BUYER", "accepted" to true, "eligible" to true, "problem" to null, "payoutWallet" to "+260971234567"),
            "share" to mapOf("code" to "SNMW4K7P", "link" to "https://selonachipa.com/business/?tpref=SNMW4K7P#partner"),
            "wallet" to mapOf("ZMW" to mapOf("pendingMinor" to 100_000, "payableMinor" to 0, "paidMinor" to 0, "reversedMinor" to 0)),
            "stats" to mapOf("referred" to 2, "underVerification" to 1, "approved" to 1, "activated" to 1, "paying" to 1, "feesCollected" to mapOf("ZMW" to 1_000_000)),
            "referrals" to listOf(
                mapOf("partner" to "Mutale B.", "territories" to listOf("Kabwe"), "registeredAtMs" to now - 40 * day, "stage" to "PAYING", "approved" to true, "activated" to true,
                    "feesPaid" to mapOf("ZMW" to 1_000_000), "commission" to mapOf("ZMW" to 100_000), "windowEndsMs" to now + 330 * day, "eligible" to true,
                    "commissions" to listOf(mapOf("id" to "c1", "amountMinor" to 100_000, "currency" to "ZMW", "status" to "PENDING", "paidAtMs" to now - 5 * day, "payableAtMs" to now + 25 * day))),
                mapOf("partner" to "Joseph T.", "territories" to listOf("Kafue"), "registeredAtMs" to now - 6 * day, "stage" to "UNDER_REVIEW", "approved" to false, "activated" to false,
                    "feesPaid" to emptyMap<String, Any>(), "commission" to emptyMap<String, Any>(), "eligible" to true, "commissions" to emptyList<Any>())),
            "statusHelp" to mapOf("PENDING" to "Earned from a cleared partner payment. Payable after the holding period if there's no refund or dispute."),
            "terms" to listOf(mapOf("heading" to "1. What you can earn", "body" to "A share of the platform fee a partner you introduce actually pays, during the earning window, up to a limit."),
                mapOf("heading" to "2. What doesn't earn", "body" to "Registrations, approvals and activations on their own; deposits, float, taxes and refunds.")))
        else -> mapOf("ok" to true, "message" to "Saved (demo).")
    }

    private fun opts(vararg p: Pair<String, String>) = p.map { mapOf("id" to it.first, "label" to it.second) }
    /** Motion Studio sample answers (same shapes as motion_catalogue / motion_status). */
    fun motion(name: String): Map<String, Any?> = when (name) {
        "motion_catalogue" -> mapOf(
            "aspects" to opts("9:16" to "Vertical", "1:1" to "Square", "16:9" to "Landscape"),
            "cameraMoves" to opts("dolly_in" to "Dolly in", "dolly_out" to "Dolly out (reveal)", "push_in" to "Fast push-in", "arc_left" to "Arc left", "arc_right" to "Arc right", "orbit" to "Orbit",
                "crane_up" to "Crane up", "crane_down" to "Crane down", "float" to "Floating hero", "handheld" to "Handheld lifestyle"),
            "effects" to opts("flames" to "Flames", "embers" to "Embers & sparks", "smoke" to "Smoke", "steam" to "Steam (hot food)", "sizzle" to "Sizzle & crumbs", "splash" to "Liquid splash",
                "bokeh" to "Bokeh lights", "light_leaks" to "Light leaks", "confetti" to "Confetti", "petals" to "Petals"),
            "scenes" to listOf(mapOf("id" to "original", "label" to "Keep my background"), mapOf("id" to "white_studio", "label" to "White studio"),
                mapOf("id" to "brand_poster", "label" to "Bold brand poster", "colour" to true), mapOf("id" to "kitchen", "label" to "Home kitchen", "lifestyle" to true),
                mapOf("id" to "market", "label" to "Market stall", "lifestyle" to true), mapOf("id" to "on_model_woman", "label" to "Worn by a model (woman)", "fashion" to true, "model" to "woman"),
                mapOf("id" to "flat_lay", "label" to "Flat lay", "fashion" to true), mapOf("id" to "custom", "label" to "Describe your own")),
            "transitions" to opts("flash" to "Flash", "whip" to "Whip pan", "fade" to "Cross-fade", "slide_left" to "Slide left", "zoom" to "Zoom through"),
            "looks" to opts("vivid" to "Vivid", "warm" to "Warm", "cinematic" to "Cinematic", "natural" to "Natural"),
            "captureStyles" to opts("studio" to "Clean studio", "phone_ugc" to "Phone video (like a real customer)", "editorial" to "Fashion editorial", "film_35mm" to "35mm film",
                "documentary" to "Documentary", "night_flash" to "Night flash"),
            "lighting" to opts("auto" to "Match the scene", "soft_window" to "Soft window light", "golden_hour" to "Golden hour", "softbox" to "Studio softbox", "overcast" to "Overcast daylight"),
            "maxVariations" to 3)
        "motion_create" -> mapOf("jobId" to "demo-motion")
        "motion_status" -> mapOf("id" to "demo-motion", "status" to "ready", "progress" to 100, "notes" to emptyList<String>(),
            "result" to mapOf("videoUrl" to "https://res.cloudinary.com/demo/video/upload/dog.mp4", "posterUrl" to "https://res.cloudinary.com/demo/video/upload/dog.jpg"))
        else -> mapOf("ok" to true)
    }
}
