package selo.Nachipa01.data.model

enum class Role(val label: String) { BUYER("Buyer"), SELLER("Seller"), AGENT("Agent"), RIDER("Rider");
    companion object { fun from(s: String?) = entries.firstOrNull { it.name.equals(s, true) } ?: BUYER }
}

enum class AccountStatus { ACTIVE, PENDING_KYC, PENDING_VERIFICATION, SUSPENDED;
    companion object { fun from(s: String?) = entries.firstOrNull { it.name.equals(s, true) } ?: ACTIVE }
}

enum class OrderState {
    INITIATED, ESCROW_LOCKED, BROADCASTING, RIDER_ASSIGNED, PICKED_UP, IN_TRANSIT, AWAITING_DELIVERY_CODE,
    DELIVERED, COMPLETED, DELIVERY_FAILED, DISPUTED, REFUNDED, CANCELLED, PAYOUT_PENDING_RETRY;
    companion object { fun from(s: String?) = entries.firstOrNull { it.name == s } ?: INITIATED }
}

data class SessionUser(
    val uid: String,
    val role: Role,
    val firstName: String,
    val fullName: String,
    val msisdn: String,
    val status: AccountStatus,
    val area: String = "",
    val storeName: String = "",
    val vehicle: String = "",
    val memberSince: String = "",
    /** Profile picture (all roles); sellers also have a shop banner. */
    val photoUrl: String? = null, val bannerUrl: String? = null,
    /** Local-currency commerce: the account's country and currency (Zambia / ZMW for every existing account). */
    val countryCode: String = "ZM", val currency: String = "ZMW",
)

/** Mirrors platformConfig/default in Firestore. Defaults match PRD v6.0 section 8.4. */
data class PlatformConfig(
    val flatPlatformFeeKwacha: Double = 5.0,
    val buyerServiceFeePct: Double = 0.0,
    val riderPlatformFeePct: Double = 8.0,
    val socialFundPct: Double = 5.0,
    /** 0 = the fund stays ring-fenced for claims (PRD 6.5); >0 releases it every N deliveries. */
    val socialFundMilestoneDeliveries: Int = 0,
    /** Delivery fee engine: base + km × rate on Routes API road distance (admin dashboard → Maps & delivery pricing). */
    val deliveryFeePerKm: Double = 5.5,
    val deliveryBaseFee: Double = 45.0,
    val paymentProcessingPct: Double = 0.0,
    val parcelListingFee: Double = 5.0,
    val insurancePremiumPct: Double = 2.0,
    val insuranceMaxDeclaredValue: Double = 20_000.0,
    val agentPlatformCutPct: Double = 5.0,
    val sellerRegistrationFee: Double = 10.0,
    val riderWithdrawalFee: Double = 15.0,
    val minWithdrawal: Double = 20.0,
    val broadcastTimeoutMin: Int = 5,
    val autoConfirmHours: Int = 48,
    val maxConcurrentDeliveries: Int = 4,
    val dispatchCountdownSec: Int = 15,
    val version: Long = 0,
    /** v6.1 listing creation */
    val aiTimeoutSec: Int = 8, val videoMinSec: Int = 15, val videoMaxSec: Int = 60, val maxPhotos: Int = 4,
    /** v6.2 paid promotions (platform revenue) */
    val boostLocalPerDay: Double = 20.0, val boostRegionalPerDay: Double = 45.0, val boostNationalPerDay: Double = 90.0, val storyPrice24h: Double = 10.0,
    val boostFrequencyCap: Int = 3, val boostSlotsPerPage: Int = 2,
    /** Rider Hero/Ambassador bonus on net delivery earnings (platform-funded). 0 disables. */
    val heroBonusPct: Double = 10.0,
    /** Google Maps cost controls (server is authoritative; the app mirrors them to avoid wasted calls). */
    val mapsAutocompleteMinChars: Int = 3, val mapsAutocompleteDebounceMs: Int = 500, val mapsReversePerPickerSession: Int = 5,
    val rerouteMinIntervalSec: Int = 45, val rerouteMaxPerHour: Int = 12, val offRouteMeters: Int = 60, val offRouteFixes: Int = 3,
    /** Map display engine: "osm" (OpenStreetMap, default, no key) or "google"; optional hosted tile URL with {z}/{x}/{y}. */
    val mapEngine: String = "osm", val mapTileUrl: String = "",
    /** Listing Studio: server-side video backgrounds (paid per video, switched on in the back office). */
    val studioVideoBackground: Boolean = false,
) {
    companion object {
        fun fromMap(m: Map<String, Any?>): PlatformConfig {
            fun d(k: String, def: Double) = (m[k] as? Number)?.toDouble() ?: def
            fun i(k: String, def: Int) = (m[k] as? Number)?.toInt() ?: def
            val x = PlatformConfig()
            return PlatformConfig(
                d("flatPlatformFeeKwacha", x.flatPlatformFeeKwacha), d("buyerServiceFeePct", x.buyerServiceFeePct),
                d("riderPlatformFeePct", x.riderPlatformFeePct), d("socialFundPct", x.socialFundPct),
                i("socialFundMilestoneDeliveries", x.socialFundMilestoneDeliveries), d("deliveryFeePerKm", x.deliveryFeePerKm),
                d("deliveryBaseFee", x.deliveryBaseFee), d("paymentProcessingPct", x.paymentProcessingPct),
                d("parcelListingFee", x.parcelListingFee), d("insurancePremiumPct", x.insurancePremiumPct),
                d("insuranceMaxDeclaredValue", x.insuranceMaxDeclaredValue), d("agentPlatformCutPct", x.agentPlatformCutPct),
                d("sellerRegistrationFee", x.sellerRegistrationFee), d("riderWithdrawalFee", x.riderWithdrawalFee),
                d("minWithdrawal", x.minWithdrawal), i("broadcastTimeoutMin", x.broadcastTimeoutMin),
                i("autoConfirmHours", x.autoConfirmHours), i("maxConcurrentDeliveries", x.maxConcurrentDeliveries),
                i("dispatchCountdownSec", x.dispatchCountdownSec), (m["version"] as? Number)?.toLong() ?: 0,
                i("aiTimeoutSec", x.aiTimeoutSec), i("videoMinSec", x.videoMinSec), i("videoMaxSec", x.videoMaxSec), i("maxPhotos", x.maxPhotos),
                d("boostLocalPerDay", x.boostLocalPerDay), d("boostRegionalPerDay", x.boostRegionalPerDay), d("boostNationalPerDay", x.boostNationalPerDay),
                d("storyPrice24h", x.storyPrice24h), i("boostFrequencyCap", x.boostFrequencyCap), i("boostSlotsPerPage", x.boostSlotsPerPage),
                heroBonusPct = d("heroBonusPct", x.heroBonusPct),
                mapsAutocompleteMinChars = i("mapsAutocompleteMinChars", x.mapsAutocompleteMinChars), mapsAutocompleteDebounceMs = i("mapsAutocompleteDebounceMs", x.mapsAutocompleteDebounceMs),
                mapsReversePerPickerSession = i("mapsReversePerPickerSession", x.mapsReversePerPickerSession),
                rerouteMinIntervalSec = i("rerouteMinIntervalSec", x.rerouteMinIntervalSec), rerouteMaxPerHour = i("rerouteMaxPerHour", x.rerouteMaxPerHour),
                offRouteMeters = i("offRouteMeters", x.offRouteMeters), offRouteFixes = i("offRouteFixes", x.offRouteFixes),
                studioVideoBackground = m["studioVideoBackground"] == true,
                mapEngine = m["mapEngine"] as? String ?: x.mapEngine, mapTileUrl = m["mapTileUrl"] as? String ?: x.mapTileUrl,
            ).also { c -> selo.Nachipa01.ui.maps.Maps.useGoogle = c.mapEngine == "google"; selo.Nachipa01.ui.maps.SeloTiles.customUrl = c.mapTileUrl.ifBlank { null } }
        }
    }
}

/**
 * Sponsored banner on the welcome and home screens, built in the back office Banner studio from a design template
 * (layout split | photo | card | deal) and published to contentBlocks/advert-{slot}. Banners saved before the studio
 * have no layout, link or placements: they show as "split" on both screens, as before.
 */
data class Advert(
    val id: String, val title: String, val seller: String, val priceNgwee: Long,
    val cta: String = "Shop now", val category: String = "produce", val colorA: Long = 0xFF7A0016, val colorB: Long = 0xFFE2334D,
    val listingId: String? = null,
    val layout: String = "split", val ink: Long = 0xFFFFFFFF, val accent: Long = 0xFFFFFFFF, val accentInk: Long = 0xFF1A1A2E,
    val imageUrl: String? = null, val badge: String = "", val priceText: String? = null, val businessType: String? = null,
    /** listing | car | property | shop | url | none; null on banners saved before the studio (their listingId, if any, is the link). */
    val linkKind: String? = null, val linkId: String? = null, val linkUrl: String? = null,
    val placements: List<String> = listOf("welcome", "home"), val endsAtMs: Long? = null,
) {
    val kind: String get() = linkKind ?: if (listingId != null) "listing" else "none"
    private val targetId: String? get() = linkId ?: listingId
    /** The in-app screen the button opens, or null (external web page or nothing). */
    val route: String? get() = targetId?.let { id ->
        when (kind) { "listing" -> "listing/$id"; "car" -> "car/$id"; "property" -> "property/$id"; "shop" -> "shop/$id"; else -> null }
    }
    /** Only secure https pages open outside the app. */
    val externalUrl: String? get() = linkUrl?.takeIf { kind == "url" && it.startsWith("https://") }
    val showsButton: Boolean get() = cta.isNotBlank() && kind != "none" || cta.isNotBlank() && linkKind == null
    fun showsOn(placement: String, nowMs: Long = System.currentTimeMillis()) = placement in placements && (endsAtMs == null || endsAtMs > nowMs)
}

data class Listing(
    val id: String, val sellerUid: String, val sellerName: String, val title: String,
    val description: String, val priceNgwee: Long, val category: String, val zone: String,
    val thumbUrl: String? = null, val videoUrl: String? = null, val stock: Int = 0, val status: String = "live",
    /** false = the seller didn't give a quantity: always available, shown as "In stock". */
    val stockTracked: Boolean = true,
    val views: Int = 0, val saves: Int = 0,
    // v6.1 discovery fields
    val mediaType: String = if (videoUrl != null) "video" else "photo", val photoUrls: List<String> = emptyList(),
    val sellerVerified: Boolean = false, val condition: String = "", val availability: String = "In Stock",
    /** Posted by an agent on the seller's behalf: buyers always see it, with the agent's own blue tick. */
    val postedByAgent: Boolean = false, val agentName: String = "", val agentVerified: Boolean = false,
    val province: String = "", val district: String = "", val tags: List<String> = emptyList(),
    /** Seller's place for buyers, e.g. "Kabwata Market, Stand 14, Lusaka". */ val locationLabel: String = "",
    /** Seller's pickup point (rounded by the server to ~100 m), for "2.3 km from you". */ val sellerLat: Double? = null, val sellerLng: Double? = null,
    val likes: Int = 0, val shares: Int = 0, val enquiries: Int = 0, val discountPct: Double = 0.0, val discountNgwee: Long = 0,
    val rankSource: String? = null, val publishedAt: Long = 0, val durationMs: Long = 0,
    /** Set when this card is a paid Boost placement (shown with a "Sponsored" label). */
    val promoId: String? = null,
    /** Listing Studio: media edited by AI (colour, crop, voiceover, captions); motion = clip generated from the seller's photo. */
    val aiEnhanced: Boolean = false, val aiGeneratedMotion: Boolean = false,
    /** Marketing Centre deal on this product ("Buy 1 Get 1 Free", "Limited time · 20% off", "Bundle deal"). */
    val promoLabel: String? = null, val promoType: String? = null, val promoEndsAt: Long? = null,
    /** Open Network: listed by another platform (e.g. "Mabala"). Bought on that platform's own checkout, never in the SeloNachipa cart. */
    val originPlatform: String? = null, val checkoutUrl: String? = null,
    /** Demo only: gradient colours used when a listing has no media yet. */
    val colorA: Long = 0xFFB0281A, val colorB: Long = 0xFFF2B33D,
    /** Restaurant menu item (Phase 3): sold by a restaurant (delivery or collection) and its option groups. */
    val restaurant: Boolean = false, val menuOptions: List<selo.Nachipa01.domain.MenuOptions.Group> = emptyList(),
    /** Fashion: sizes/colours with stock per variant (buyers must pick one) and seller-confirmed details for the size guide. */
    val variants: List<selo.Nachipa01.domain.ListingVariant> = emptyList(), val fashion: selo.Nachipa01.domain.FashionInfo? = null,
    /** Fashion colour previews: each colour's own photos/video (seller's, or AI previews the seller approved). */
    val variantMedia: Map<String, selo.Nachipa01.domain.ColourMedia> = emptyMap(),
) {
    val hasVariants get() = variants.isNotEmpty()
    val isVideo get() = mediaType == "video"
    val isExternal get() = !checkoutUrl.isNullOrBlank()
    val hasOffer get() = discountPct > 0 || discountNgwee > 0
    val offerPriceNgwee: Long get() = when {
        discountNgwee > 0 -> (priceNgwee - discountNgwee).coerceAtLeast(0)
        discountPct > 0 -> (priceNgwee * (1 - discountPct / 100)).toLong()
        else -> priceNgwee
    }
}

/** One page of the personalised feed plus the guardrail state (PRD v6.1 §6.4). */
data class FeedGuard(val minutesToday: Int = 0, val warn: Boolean = false, val capReached: Boolean = false, val budgetCheck: Boolean = false,
                     val warnAtMinutes: Int = 130, val capMinutes: Int = 145)
data class FeedPage(val sessionId: String, val items: List<Listing>, val variant: String = "control", val cohort: Int = 0, val guard: FeedGuard = FeedGuard())
data class Rail(val id: String, val title: String, val items: List<Listing>)
data class SearchFilters(val minNgwee: Long? = null, val maxNgwee: Long? = null, val province: String? = null, val district: String? = null,
                         val condition: String? = null, val mediaType: String? = null, val availability: String? = null, val category: String? = null,
                         val verifiedOnly: Boolean = false) {
    val active get() = listOfNotNull(minNgwee, maxNgwee, province, district, condition, mediaType, availability, category).size + (if (verifiedOnly) 1 else 0)
}
data class SearchResult(val results: List<Listing>, val alsoSearched: List<String>)
data class Wishlist(val id: String, val name: String, val itemIds: List<String>)

data class SellerListingCard(val id: String, val title: String, val status: String, val thumbUrl: String?, val mediaType: String, val priceNgwee: Long,
                             val views: Int, val likes: Int, val shares: Int, val enquiries: Int, val postedAt: Long,
                             /** Listing Studio: processing | ready | failed (+ whether the studio version is live). */
                             val studioStatus: String? = null, val studioApplied: Boolean = false, val studioVideoUrl: String? = null, val studioError: String? = null,
                             /** Fashion: the product has sizes/colours, and how many colours have their own preview. */
                             val hasVariants: Boolean = false, val colourPreviews: Int = 0)
data class SellerDashboard(
    val listings: List<SellerListingCard>, val weekViews: Int, val lastWeekViews: Int, val likes: Int, val shares: Int, val enquiries: Int,
    val funnel: List<Pair<String, Int>>, val top: Map<String, SellerListingCard?>, val ageBand: Map<String, Int>, val province: Map<String, Int>,
    val peakHours: Map<Int, Int>,
)

data class OrderItem(val listingId: String, val title: String, val qty: Int, val unitNgwee: Long,
    /** Restaurant options picked (group id → option ids) and their names, as the server priced them. */
    val mods: Map<String, List<String>> = emptyMap(), val modLabels: List<String> = emptyList(),
    /** Fashion: the size/colour bought ("Black / M"). */
    val variantId: String? = null, val variantLabel: String? = null)

/** Progress of an order paid in several mobile money payments. The server decides every amount. */
data class PayPlan(val totalNgwee: Long, val receivedNgwee: Long, val nextNgwee: Long, val limitNgwee: Long?, val minNgwee: Long = 10_000, val status: String = "OPEN",
    val pendingNgwee: Long? = null, val pendingAtMs: Long = 0, val deadlineMs: Long = 0, val payments: List<Pair<Long, Long>> = emptyList()) {
    val remainingNgwee: Long get() = (totalNgwee - receivedNgwee).coerceAtLeast(0)
    val progress: Float get() = if (totalNgwee <= 0) 0f else (receivedNgwee.toFloat() / totalNgwee).coerceIn(0f, 1f)
    /** A prompt is on the buyer's phone; after 10 minutes another payment can be started (same rule as the server). */
    fun waiting(nowMs: Long) = pendingNgwee != null && nowMs - pendingAtMs < 10 * 60_000
    /** What a typed amount will really ask for: never more than the next payment. Null = too small or not a number. */
    fun amountFor(typed: String): Long? {
        if (typed.isBlank()) return nextNgwee
        val v = typed.toBigDecimalOrNull()?.movePointRight(2)?.toLong() ?: return null
        return if (v < minOf(minNgwee, remainingNgwee)) null else minOf(v, nextNgwee)
    }
}

data class Order(
    val id: String, val buyerUid: String, val sellerUid: String, val sellerName: String,
    val riderUid: String? = null, val riderName: String? = null,
    val items: List<OrderItem>, val goodsNgwee: Long, val deliveryNgwee: Long, val totalNgwee: Long,
    val state: OrderState, val zone: String, val dropoff: String, val pickup: String,
    val deliveryCode: String? = null, val distanceKm: Double = 0.0, val isParcel: Boolean = false,
    val insuranceId: String? = null, val declaredValueNgwee: Long = 0, val lipilaRef: String? = null,
    val timeline: Map<String, String> = emptyMap(),
    /** Latest mobile-money collection attempt: PENDING, PAID or FAILED (with a reason the buyer can act on). */
    val paymentStatus: String = "PENDING", val paymentFailure: String? = null, val walletMsisdn: String? = null,
    val serviceFeeNgwee: Long = 0, val processingFeeNgwee: Long = 0,
    /** Opt-in pickup SMS fee and SMS-coupon discount lines (0 when not used). */
    val pickupSmsFeeNgwee: Long = 0, val smsCouponDiscountNgwee: Long = 0,
    /** Rider view: who to call and where things are (lat/lng when known). */
    val buyerName: String = "", val buyerMsisdn: String = "", val itemsSummary: String = "",
    val pickupLat: Double? = null, val pickupLng: Double? = null, val dropLat: Double? = null, val dropLng: Double? = null,
    /** v6.4: "order" or "parcel" (rider jobs mix both); parcel jobs need the sender's 4-digit Pickup PIN at collection. */
    val kind: String = "order", val codeState: String? = null, val arrivedAt: Long? = null, val unavailableDeadline: Long? = null,
    val riderEarningsNgwee: Long? = null, val weightBand: String = "", val distanceApproximate: Boolean = false,
    /** Open Network: the platform the job came from (e.g. "Mabala"); null = SeloNachipa itself. Plus its instructions and priority. */
    val sourcePlatform: String? = null, val deliveryInstructions: String = "", val priority: String = "STANDARD",
    /** Live tracking (v6.5): rider position, the road path into the drop-off (from the rider's route) and its ETA. */
    val riderLat: Double? = null, val riderLng: Double? = null, val trackingPolyline: String? = null, val etaMinutes: Int? = null,
    /** Restaurant orders (Phase 4): delivery or collection, the kitchen's progress and the branch making it. */
    val fulfilment: String = "delivery", val kitchenStatus: String? = null, val branchName: String? = null,
    /** Seller confirmation (Confirm & pack), from the server: drives the seller's card so it never shows "unconfirmed" again. */
    val packedAt: Long? = null, val sellerConfirmedAt: Long? = null, val createdAtMs: Long? = null,
    /** Pay-at-pickup parcels: PIN checked, the sender is approving the payment — don't set off yet. */
    val awaitingSenderPayment: Boolean = false,
    /** Orders above the mobile money limit, cars and property: paid in parts, all held until the total is reached. */
    val payPlan: PayPlan? = null,
    /** "car" or "property": handed over in person (no rider, no delivery fee), released with the buyer's code. */
    val handoverKind: String? = null, val handoverStarted: Boolean = false, val handoverCodeState: String? = null,
    /** The seller is paid when the buyer's code is entered, not when the rider collects. */
    val paidByBuyerCode: Boolean = false,
) {
    val partPaid: Boolean get() = state == OrderState.INITIATED && (payPlan?.receivedNgwee ?: 0) > 0
    /** Confirmed by the seller, or already past that step (a rider was called / assigned). */
    val sellerConfirmed: Boolean get() = packedAt != null || sellerConfirmedAt != null || state != OrderState.ESCROW_LOCKED
}

/** Result of Confirm & pack — the same server endpoint serves every client. */
data class ConfirmPackResult(val ok: Boolean, val state: OrderState?, val confirmed: Boolean, val ridersNotified: Int? = null, val message: String? = null)

data class RiderStats(
    val todayNetNgwee: Long, val todayDeliveries: Int, val active: Int, val acceptanceRate: Int,
    val socialFundNgwee: Long, val completedDeliveries: Int, val availableNgwee: Long, val tier: String,
    /** Social Fund contributions per day, oldest first, last entry = today. */
    val weekFund: List<Long> = emptyList(),
    val weekNetNgwee: Long = 0, val todayKm: Double = 0.0, val fundTodayNgwee: Long = 0, val bonusWeekNgwee: Long = 0,
)

/* ---------------------------------------------------------------- v6.3 rider post-login */

object RiderTiers {
    const val RISING = 50; const val HERO = 300
    fun forDeliveries(n: Int, ambassador: Boolean = false) = when { ambassador && n >= HERO -> "Ambassador"; n >= HERO -> "Hero"; n >= RISING -> "Rising"; else -> "Starter" }
    fun isHero(tier: String) = tier == "Hero" || tier == "Ambassador"
}

data class RiderProfile(
    val uid: String, val fullName: String, val msisdn: String, val zoneName: String, val city: String, val vehicle: String, val plate: String,
    val photoUrl: String? = null, val tier: String = "Starter", val rating: Double = 0.0, val ratingCount: Int = 0,
    val totalDeliveries: Int = 0, val completionRate: Int = 100, val acceptanceRate: Int = 100,
    val emergencyName: String = "", val emergencyPhone: String = "", val payoutWallet: String = "", val memberSince: String = "",
    val weeklyTargetNgwee: Long = 100_000, val autoSettle: Boolean = true,
    /** Services offered (null = signed up before services existed: every job as before) and passenger class for car drivers. */
    val offersPassenger: Boolean? = null, val offersParcels: Boolean? = null, val offersCargo: Boolean? = null, val passengerClass: String? = null,
    val kycVerified: Boolean = false,
)

/** One completed delivery in the rider's history, with the money breakdown and proof-of-delivery photo. */
data class RiderDelivery(
    val orderId: String, val pickupArea: String, val dropArea: String, val pickupAddress: String, val dropAddress: String, val item: String,
    val grossNgwee: Long, val platformNgwee: Long, val fundNgwee: Long, val bonusNgwee: Long, val netNgwee: Long, val km: Double,
    val at: Long, val podUrl: String? = null,
)

data class DeliveryZone(val id: String, val name: String, val city: String, val neighbourhoods: List<String>, val radiusKm: Double,
                        val active: Boolean, val primary: Boolean = false)

/** day 0 = Monday. Times are "HH:mm" Lusaka time. */
data class WorkingDay(val day: Int, val on: Boolean, val start: String = "07:00", val end: String = "19:00") {
    companion object {
        val NAMES = listOf("Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun")
        val DEFAULT = (0..6).map { WorkingDay(it, it < 6) }
    }
}

enum class ClaimCategory(val label: String, val heroOnly: Boolean = false, val photoRequired: Boolean = false) {
    MEDICAL("Medical emergency"), BIKE("Bike repair or accident", photoRequired = true), FUNERAL("Funeral support"), SCHOOL("School fees for children", heroOnly = true)
}
data class SocialFundClaim(val id: String, val category: String, val amountNgwee: Long, val description: String, val status: String, val createdAt: Long)

data class ChatThread(val id: String, val label: String, val kind: String, val orderId: String, val lastMessage: String, val lastAt: Long, val unread: Int)
data class ChatMessage(val id: String, val text: String, val mine: Boolean, val at: Long)

data class AppNotification(val id: String, val type: String, val title: String, val body: String, val at: Long, val read: Boolean)

data class IncidentReport(val type: String, val description: String, val orderRef: String, val photo: android.net.Uri? = null)

data class SellerStats(
    val earningsNgwee: Long, val todayNgwee: Long, val toPack: Int, val liveListings: Int, val lowStock: Int,
    val monthNgwee: Long, val monthOrders: Int,
)

data class SecurityQuestion(val id: String, val text: String)

data class Zone(val id: String, val name: String, val city: String)

/** Cart line; one seller per cart (one rider pickup). */
data class CartItem(val listing: Listing, val qty: Int, val variant: selo.Nachipa01.domain.ListingVariant? = null) {
    /** One cart line per product and size/colour. */
    val key get() = listing.id + (variant?.let { "#${it.id}" } ?: "")
    val unitNgwee get() = variant?.priceNgwee ?: listing.priceNgwee
    val maxQty get() = (variant?.stock ?: listing.stock).coerceAtLeast(1)
}

/** Who a Boost or Feed Story is shown to. Empty lists mean "anyone". */
data class Targeting(
    val ageBands: List<String> = emptyList(), val provinces: List<String> = emptyList(), val districts: List<String> = emptyList(),
    val interests: List<String> = emptyList(), val searchIntent: Boolean = true, val followers: Boolean = true,
)

enum class BoostReach(val label: String, val blurb: String) {
    LOCAL("Local", "Your district and nearby"), REGIONAL("Regional", "Whole provinces you choose"), NATIONAL("National", "All of Zambia")
}

/** A paid Boost or Feed Story (PRD v6.2). Status: PENDING_PAYMENT → ACTIVE → ENDED, or PAYMENT_FAILED (retry with another number). */
data class Promotion(
    val id: String, val type: String, val listingId: String, val listingTitle: String, val status: String, val priceNgwee: Long,
    val days: Int, val reach: String, val targeting: Targeting, val startsAt: Long = 0, val endsAt: Long = 0,
    val impressions: Int = 0, val clicks: Int = 0, val likes: Int = 0, val enquiries: Int = 0,
    val failureReason: String? = null, val walletMsisdn: String? = null, val estimatedReach: Int = 0,
)

/** A 24-hour Feed Story shown in the stories row. */
data class Story(val promoId: String, val listing: Listing, val sellerName: String, val followed: Boolean)

/* Delivery demand map (all marketplace categories + parcels). Zone-level counts only. */
data class DemandFilter(val id: String, val label: String, val unassigned: Int = 0)
data class DemandCount(val id: String, val label: String, val unassigned: Int, val active: Int)
data class DemandZone(
    val zoneId: String, val name: String, val lat: Double, val lng: Double, val radiusM: Int, val level: String, val colour: String,
    val active: Int, val unassigned: Int, val ready: Int, val preparing: Int, val new15: Int, val new30: Int, val new60: Int,
    val availableRiders: Int, val incomingRiders: Int, val zoneScore: Int, val score: Int, val feasible: Int, val notFeasible: Int,
    val distanceKm: Double?, val etaMin: Int?, val breakdown: List<DemandCount>, val myZone: Boolean,
)
data class DemandMap(
    val generatedAtMs: Long, val filter: String, val filterLabel: String, val vehicle: String?, val filters: List<DemandFilter>,
    val zones: List<DemandZone>, val best: String?, val alertMode: String, val alertGroups: List<String>, val alertChoices: List<DemandFilter>,
)

/** Weekly Earnings Target bonus (server: rider_targetBonus). */
data class TargetBonus(val targetNgwee: Long, val earningsNgwee: Long, val platformRevenueNgwee: Long, val eligible: Boolean, val reached: Boolean,
    val projectedNgwee: Long, val remainingNgwee: Long?, val pct: Int, val minTargetNgwee: Long, val ruleText: String, val nextWeekTargetNgwee: Long) {
    companion object {
        fun parse(m: Map<*, *>): TargetBonus {
            val n = { k: String -> (m[k] as? Number)?.toLong() ?: 0L }
            val rule = m["rule"] as? Map<*, *> ?: emptyMap<String, Any>()
            return TargetBonus(n("targetNgwee"), n("earningsNgwee"), n("platformRevenueNgwee"), m["eligible"] == true, m["reached"] == true, n("projectedNgwee"),
                (m["remainingNgwee"] as? Number)?.toLong(), (rule["pct"] as? Number)?.toInt() ?: 20, (rule["minTargetNgwee"] as? Number)?.toLong() ?: 300_000,
                rule["text"] as? String ?: "", n("nextWeekTargetNgwee"))
        }
        /** Same rule as the server, for demo mode. */
        fun demo(targetNgwee: Long, weekNetNgwee: Long): TargetBonus {
            val eligible = targetNgwee > 300_000
            val revenue = weekNetNgwee * 8 / 87 // platform share ≈ 8% of the fee; the rider gets ≈ 87%
            val projected = if (eligible) revenue * 20 / 100 else 0
            return TargetBonus(targetNgwee, weekNetNgwee, revenue, eligible, eligible && weekNetNgwee >= targetNgwee, projected,
                if (eligible) maxOf(0, targetNgwee - weekNetNgwee) else null, 20, 300_000,
                "Set a weekly target above K3,000 and reach it: you get 20% of the platform's share of your deliveries that week as a bonus, paid on Monday.", targetNgwee)
        }
    }
}
