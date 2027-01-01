package selo.Nachipa01.data.model

/* ------------------------------------------------------------------ shared address system */

data class AddressSuggestion(val id: String, val label: String, val secondary: String, val source: String,
    /** Straight-line distance from the user's current position, when known. */
    val distanceM: Int? = null)

/** Lipila withdrawal states: PENDING / SUBMITTED wait for the provider; COMPLETED, FAILED or MANUAL_REVIEW. */
data class WithdrawOutcome(val id: String, val status: String, val amountNgwee: Long, val message: String)
data class ActiveWithdrawal(val id: String, val status: String, val amountNgwee: Long, val message: String?)
data class WalletStatus(val availableNgwee: Long, val lockedNgwee: Long, val minNgwee: Long, val block: String?, val active: ActiveWithdrawal?)

/** Beem OTP challenge: Beem's pinId for this number and how long the PIN is valid. */
/** expiresInSec: how long the code works; resendAfterSec: when "Resend code" unlocks (much sooner). */
data class OtpChallenge(val pinId: String, val expiresInSec: Int, val resendAfterSec: Int = 60)

/** A receipt issued by SeloNaChipa on behalf of a seller, agent or rider (see functions/src/payments/receipts.ts). */
data class ReceiptLine(val label: String, val amountNgwee: Long, val onBehalfOf: String?)
data class Receipt(val id: String, val number: String, val kind: String, val refId: String, val issuerNote: String, val payerName: String, val onBehalfOf: String,
                   val lines: List<ReceiptLine>, val totalNgwee: Long, val method: String, val wallet: String, val paidAt: Long, val paymentReference: String, val token: String)

/** Public shop page: registered business name, logo, banner and the shop's live products. */
data class ShopProfile(val sellerUid: String, val name: String, val verified: Boolean, val photoUrl: String?, val bannerUrl: String?,
                       val address: String, val listings: List<Listing>)

/** stores/{sellerUid}: public store marker. */
data class StoreLocation(val sellerUid: String, val name: String, val address: String, val lat: Double, val lng: Double)

/** A mapped place from OpenStreetMap (restaurant, lodge, filling station…); [cat] is food/lodging/fuel/health/money/shopping. */
data class MapPlace(val id: String, val name: String, val cat: String, val lat: Double, val lng: Double)
data class PlacesResult(val places: List<MapPlace>, val attribution: String = "© OpenStreetMap contributors", val stale: Boolean = false, val unavailable: Boolean = false)

/** A confirmed point: from a suggestion, the map pin, or the user's current location. */
data class Place(
    val id: String, val label: String, val address: String, val lat: Double, val lng: Double,
    val cityId: String? = null, val cityName: String? = null, val neighbourhood: String? = null,
    val inServiceArea: Boolean = true, val approximate: Boolean = false, val addressId: String? = null,
    /** Google place id when the point came from Places autocomplete (lets the server skip re-geocoding). */
    val placeId: String? = null,
    /** A building or named place within 10 m of the point — shown to riders. */
    val landmark: String? = null,
    /** House / plot / shop / stand number and the road — so a rider finds the exact door. */
    val unit: String? = null, val road: String? = null,
    /** Server-built line a rider follows ("Kabwata Market, Stand 14 · on Burma Road · near Shoprite"). */
    val directions: String? = null,
) {
    val short get() = label.ifBlank { address }
}

data class RouteDistance(val distanceKm: Double, val durationMin: Int, val approximate: Boolean, val sameCity: Boolean = true, val fromCity: String? = null)

data class SavedAddress(val id: String, val nickname: String, val place: Place, val isDefault: Boolean = false)

/** Checkout preview from the server: the delivery fee comes from the road distance to the chosen address. */
data class OrderQuoteResult(
    val goodsNgwee: Long, val deliveryNgwee: Long, val serviceFeeNgwee: Long, val processingFeeNgwee: Long, val totalNgwee: Long,
    val distanceKm: Double, val approximate: Boolean, val etaMin: Int, val unavailable: List<String> = emptyList(),
    /** Marketing Centre deals and listing discounts applied by the server (pricing.ts). */
    val fullGoodsNgwee: Long = goodsNgwee, val savingsNgwee: Long = 0, val deals: List<Pair<String, Long>> = emptyList(), val freeItems: List<String> = emptyList(),
    /** Opt-in pickup SMS line (0 when off), the SMS-coupon discount line, the fee to show on the switch, and why a coupon can't be used. */
    val pickupSmsFeeNgwee: Long = 0, val smsCouponDiscountNgwee: Long = 0, val pickupSmsPriceNgwee: Long = 150, val smsCouponProblem: String? = null,
    /** Restaurant orders: options total, the branch that will make it, delivery or collection. */
    val modsNgwee: Long = 0, val branchName: String? = null, val fulfilment: String = "delivery",
    /** Vehicle tariffs (when published): the vehicle this price is for, the vehicles the buyer may choose, and surcharges included in delivery. */
    val vehicleCategory: String? = null, val vehicleLabel: String? = null, val vehicleOptions: List<VehicleOption> = emptyList(),
    val deliverySurcharges: List<Pair<String, Long>> = emptyList(),
    /** Delivery promotion code (e.g. SELOTEST1): applied by the server, with its message; or why it can't be used. */
    val promoCode: String? = null, val promoMessage: String? = null, val promoProblem: String? = null, val normalDeliveryNgwee: Long? = null,
    /** "car" or "property": handed over in person, without delivery; and why it can't be paid for here, if so. */
    val handover: String? = null, val handoverProblem: String? = null,
    /** How it is paid: 1 = one payment; more = in parts, each at most [payLimitNgwee], with [payHours] to finish. */
    val payments: Int = 1, val payLimitNgwee: Long? = null, val firstPaymentNgwee: Long = totalNgwee, val payHours: Int = 72,
)

/** A delivery vehicle the buyer can choose at checkout, with its delivery fee for this order. */
data class VehicleOption(val id: String, val label: String, val deliveryNgwee: Long, val totalNgwee: Long = 0, val maxKg: Int = 0)

/* ------------------------------------------------------------------ parcels v2 */

enum class ParcelStatus(val label: String) {
    PENDING_PAYMENT("Waiting for payment"), AWAITING_RIDER("Finding a rider"), RIDER_ASSIGNED("Rider on the way to pickup"), AWAITING_PAYMENT("Collected · approve the payment"),
    IN_TRANSIT("On the way"), AWAITING_DELIVERY_CODE("Rider has arrived"), DELIVERED("Delivered"), COMPLETED("Completed"),
    CANCELLED("Cancelled"), DELIVERY_FAILED("Delivery failed"), DISPUTED("Under review"),
    /* inter-town */ AT_ORIGIN_HUB("At the dispatch hub"), IN_TRANSIT_INTERTOWN("On the way to the destination town"), AT_DESTINATION_HUB("At the destination hub");
    companion object { fun from(s: String?) = entries.firstOrNull { it.name == s } ?: PENDING_PAYMENT }
    val active get() = this in listOf(PENDING_PAYMENT, AWAITING_RIDER, RIDER_ASSIGNED, AWAITING_PAYMENT, IN_TRANSIT, AWAITING_DELIVERY_CODE, AT_ORIGIN_HUB, IN_TRANSIT_INTERTOWN, AT_DESTINATION_HUB)
}

/** Same bands as the server (parcel-rules.ts). Over 5 kg goes only to riders whose vehicle can carry it (motorbike ≤ 15 kg, car ≤ 30 kg). */
val WEIGHT_BANDS = listOf("Under 1 kg", "1–2 kg", "2–3 kg", "3–4 kg", "4–5 kg", "5–10 kg", "10–15 kg", "15–20 kg", "20–30 kg")
/** Larger cargo for vans and trucks (priced by vehicle class; needs published vehicle prices). */
val CARGO_BANDS = listOf("30–100 kg", "100–500 kg", "500 kg–1 t", "1–3 t", "3–8 t")
/** What each transport mode is for (parcel and cargo vehicle categories). */
fun transportHint(id: String): String = when (id) {
    "bicycle" -> "Cheapest · up to 5 kg · short trips"
    "motorbike" -> "Fast · up to 15 kg"
    "car" -> "Up to 30 kg · boxes and bags"
    "suv" -> "Up to 60 kg · bulky items"
    "pickup" -> "Pickup · up to 1 tonne"
    "van" -> "Light van · up to 1.2 tonnes, covered"
    "small_truck" -> "Truck · up to 3.5 tonnes"
    "medium_truck" -> "Larger truck · up to 8 tonnes"
    "heavy_truck" -> "Heavy truck · up to 30 tonnes"
    else -> ""
}
val PARCEL_CATEGORIES = listOf("Document", "Letter", "Clothing", "Food", "Sample", "Other")

data class ParcelQuoteResult(
    val distanceKm: Double, val approximate: Boolean, val deliveryNgwee: Long, val serviceNgwee: Long, val insuranceNgwee: Long,
    val totalNgwee: Long, val etaMin: Int, val cityName: String,
    val pickupSmsFeeNgwee: Long = 0, val smsCouponDiscountNgwee: Long = 0, val pickupSmsPriceNgwee: Long = 150, val smsCouponProblem: String? = null,
    /** Vehicle used for the price (the sender's choice, or the smallest that carries the weight) and the other vehicles they can book. */
    val vehicleCategory: String? = null, val vehicleLabel: String? = null, val vehicleOptions: List<VehicleOption> = emptyList(),
    /** "small" (bicycle, motorbike, car, SUV) or "cargo" (pickup, light van, trucks), and extra charges included in the delivery fee. */
    val size: String = "small", val surcharges: List<Pair<String, Long>> = emptyList(), val heavyNgwee: Long = 0,
    /** Pay-at-pickup: nothing is charged at booking; the sender pays when the rider collects (after the pickup PIN). */
    val payAtPickup: Boolean = false, val payWindowMin: Int = 10,
    /** km of the rider's way to the pickup included in the delivery fee (capped), and the reach limit (riders within it only). */
    val pickupKm: Double? = null, val reachKm: Double? = null,
)

data class NewParcel(
    val pickup: Place, val dropoff: Place, val weightBand: String, val description: String, val category: String, val handlingNotes: String,
    val receiverName: String, val receiverMsisdn: String, val deliveryInstructions: String, val insured: Boolean, val declaredValueNgwee: Long,
    val walletMsisdn: String, val scheduledFor: Long? = null,
    /** Text the receiver when the rider picks the parcel up (K1.50, or free with an SMS coupon). */
    val notifyReceiverOnPickup: Boolean = false, val smsCouponCode: String? = null,
    /** Pay part of the parcel with Growth Rewards credits (server decides the amount). */
    val useGrowthCredits: Boolean = false,
    /** Inter-town: route between two hubs; "door" (last-mile rider) or "hub_collect" (receiver collects at the hub). */
    val intertownRouteId: String? = null, val intertownMode: String = "door",
    /** Vehicle category chosen (motorbike, car, SUV, pickup, van…) and the delivery fee the sender saw for it. */
    val vehicleCategory: String? = null, val expectedDeliveryNgwee: Long? = null,
    /** Cargo: body the load needs — OPEN (normal), CONTAINER or REFRIGERATED. */
    val bodyType: String? = null,
)

/** An inter-town line-haul route SeloNaChipa runs between two hubs (empty until the service is switched on). */
data class IntertownRoute(
    val routeId: String, val fromCityId: String, val fromCity: String, val fromHub: String, val fromAddress: String?,
    val toCityId: String, val toCity: String, val toHub: String, val toAddress: String?, val transitHours: Double, val schedule: String,
)

data class TimelineEvent(val event: String, val at: Long)

data class Parcel(
    val id: String, val status: ParcelStatus, val iAmSender: Boolean, val senderName: String,
    val pickup: Place, val dropoff: Place, val weightBand: String, val description: String, val category: String,
    val receiverName: String, val receiverMsisdn: String, val deliveryInstructions: String,
    val distanceKm: Double, val approximate: Boolean, val etaMin: Int,
    val deliveryNgwee: Long, val serviceNgwee: Long, val insuranceNgwee: Long, val totalNgwee: Long,
    val riderName: String? = null, val riderPlate: String? = null, val riderLat: Double? = null, val riderLng: Double? = null,
    val paymentStatus: String = "PENDING", val paymentFailure: String? = null, val walletMsisdn: String? = null,
    val codeState: String? = null, val codeChannel: String? = null,
    val unavailableDeadline: Long? = null, val unavailableResponse: String? = null,
    val trackingUrl: String? = null, val createdAt: Long = 0, val deliveredAt: Long? = null, val scheduledFor: Long? = null,
    val timeline: List<TimelineEvent> = emptyList(), val returnStatus: String? = null,
    val trackingPolyline: String? = null, val navEtaMinutes: Int? = null,
    val pickupSmsNgwee: Long = 0, val smsCouponDiscountNgwee: Long = 0,
    /** "PICKUP" when the sender pays only once the rider has collected the parcel; payDueByMs is the deadline to approve it. */
    val payAt: String = "BOOKING", val payDueByMs: Long? = null,
) {
    val payLater: Boolean get() = payAt == "PICKUP" && paymentStatus != "PAID"
}

/* ------------------------------------------------------------------ delivery confirmation */

data class CodeRequestResult(val state: String, val channel: String, val expiresAt: Long, val attemptsLeft: Int, val codesLeft: Int)
/** result: verified | wrong | locked | expired | no_code */
data class CodeVerifyResult(val result: String, val attemptsLeft: Int? = null, val earningsNgwee: Long? = null)
/** A code received by this phone (push or the demo stand-in). Shown on the receiver's Delivery Code screen. */
data class ReceivedCode(val kind: String, val orderId: String, val code: String, val expiresAt: Long, val receivedAt: Long)

val ISSUE_TYPES = listOf("Parcel not delivered", "Parcel damaged", "Wrong item", "Late delivery", "Rider misconduct")

/* ------------------------------------------------------------------ support */

val SUPPORT_CATEGORIES = listOf("Order or delivery", "Payment or refund", "Account and PIN", "Parcel", "Rider or seller conduct", "Other")
data class SupportTicket(val id: String, val reference: String, val subject: String, val category: String, val status: String,
                         val lastMessage: String, val lastFromSupport: Boolean, val unread: Int, val updatedAt: Long)
data class TicketMessage(val id: String, val fromSupport: Boolean, val text: String, val at: Long, val agent: String? = null)
