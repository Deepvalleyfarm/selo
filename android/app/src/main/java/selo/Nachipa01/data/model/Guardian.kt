package selo.Nachipa01.data.model

/** Guardian (personal safety) — emergency contacts, SOS for every role, silent SOS, distress PIN. Off until switched on per country. */
data class EmergencyNumber(val label: String, val number: String)
data class GuardianContact(val id: String, val name: String, val relation: String, val phone: String, val status: String, val verified: Boolean, val imported: Boolean)
data class GuardianIncident(val id: String, val kind: String, val state: String, val shareUrl: String, val contactsNotified: Int, val mapsUrl: String = "")
data class GuardianStatus(
    val on: Boolean = false, val tripsOn: Boolean = false, val contacts: List<GuardianContact> = emptyList(), val maxContacts: Int = 3,
    val silentSos: Boolean = false, val hasDistressPin: Boolean = false, val openIncident: GuardianIncident? = null,
    val emergencyNumbers: List<EmergencyNumber> = emptyList(),
)
/** A visible SOS / share. A silent SOS returns null (nothing on screen). */
data class GuardianSosResult(val incidentId: String, val shareUrl: String, val contactsNotified: Int, val contactsVerified: Int, val kind: String, val mapsUrl: String = "")

/** What the person shares: the exact position saved with the alert as a Google Maps link, then the live page. */
fun guardianShareText(mapsUrl: String, shareUrl: String): String =
    if (mapsUrl.isNotBlank()) "My location: $mapsUrl\nLive updates on SeloNaChipa: $shareUrl" else "My live location on SeloNaChipa: $shareUrl"
data class ContactVerifyResult(val verified: Boolean, val attemptsLeft: Int?)

val GUARDIAN_RELATIONS = listOf("parent", "partner", "sibling", "child", "relative", "friend", "colleague", "other")

/** Passenger trips (built on the vehicle tariff, dispatch and escrow engine). */
data class TripOption(val categoryId: String, val label: String, val seats: Int, val fareNgwee: Long, val hint: String = "", val platformFeeNgwee: Long = 0,
                      /** Minutes for the nearest free driver with this vehicle to reach the pickup (null = none placed nearby). */
                      val pickupEtaMin: Int? = null, val driversAvailable: Int? = null,
                      /** Car type (Car, SUV, Van), ride type (ordinary, comfort, luxury) and a short description of the car type. */
                      val vehicle: String = categoryId.substringAfter('.', ""), val tier: String = categoryId.substringBefore('.'), val vehicleHint: String = "",
                      /** km of the driver's way to the pickup included in the fare (capped, e.g. at 2 km). */
                      val pickupKm: Double? = null)
/** Book a Ride where you are: visible = on where you registered; hereOn = on at this point. asked = you already told us you want it here. */
data class RideAvailability(val visible: Boolean, val hereOn: Boolean, val areaLabel: String, val asked: Boolean, val message: String?, val carpool: Boolean = false)
data class TripQuote(val distanceKm: Double, val etaMin: Int, val approximate: Boolean, val currency: String, val options: List<TripOption>, val booking: BookingOptions = BookingOptions(),
                     /** Set when no driver is free near the pickup right now (with what the passenger can do). */
                     val noDriversNote: String? = null,
                     /** Road route pickup → stops → destination for the booking map. */
                     val path: List<TripPlace> = emptyList(),
                     /** Free drivers near the pickup (rounded positions, no identity). */
                     val nearbyDrivers: List<NearbyDriver> = emptyList())
data class TripPlace(val label: String, val lat: Double, val lng: Double)
data class TripDriver(val name: String, val plate: String?, val vehicle: String?, val photoUrl: String?, val riderCode: String?, val msisdn: String?,
                      val verifiedByPassenger: Boolean, val lat: Double?, val lng: Double?)
data class TripDetail(
    val id: String, val status: String, val pickup: TripPlace, val dropoff: TripPlace, val seats: Int, val distanceKm: Double, val etaMin: Int,
    val vehicleLabel: String, val currency: String, val fareNgwee: Long?, val driverEarningsNgwee: Long?, val paymentStatus: String?, val paymentFailure: String?,
    val passengerName: String?, val passengerMsisdn: String?, val driver: TripDriver?, val boardingPin: String?, val shareUrl: String?,
    val shareWithContacts: Boolean, val overdue: Boolean, val canConfirm: Boolean,
    /** "BOARDING": the passenger pays once the driver has arrived and checked the PIN (no charge at booking). */
    val payAt: String = "REQUEST", val payDueByMs: Long? = null, val canPay: Boolean = false, val paymentConfirmed: Boolean = false,
    val walletMsisdn: String? = null, val canCancel: Boolean = false,
    /** Phase C/D: OFFERS = drivers make offers and the passenger chooses; travellerName = booked for someone else; payer BOOKER | PASSENGER. */
    val mode: String = "AUTO", val standardFareNgwee: Long? = null, val proposedFareNgwee: Long? = null, val travellerName: String? = null,
    val travellerMsisdn: String? = null, val payer: String = "BOOKER", val scheduledForMs: Long? = null, val stops: List<TripPlace> = emptyList(),
    val preferences: List<String> = emptyList(), val orgName: String? = null, val businessRef: String? = null,
)
data class TripRow(val id: String, val asRole: String, val status: String, val pickup: String, val dropoff: String, val vehicleLabel: String,
                   val currency: String, val amountNgwee: Long, val createdAtMs: Long?, val scheduledForMs: Long? = null, val travellerName: String? = null, val orgName: String? = null)
data class TripOffer(val id: String, val pickup: String, val dropoff: String, val distanceKm: Double, val seats: Int, val vehicleLabel: String,
                     val currency: String, val driverEarningsNgwee: Long, val mode: String = "AUTO", val standardFareNgwee: Long? = null,
                     val proposedFareNgwee: Long? = null, val myOfferNgwee: Long? = null, val stops: List<String> = emptyList(), val preferences: List<String> = emptyList(),
                     val scheduledForMs: Long? = null)
data class TripOffers(val offers: List<TripOffer>, val activeTripId: String?)

/** One service a rider can offer, approved on its own (mobility). problem = why they can't take it right now (null = they can). */
data class ServiceApproval(val service: String, val label: String, val status: String, val reason: String?, val problem: String?)
data class OperatorProfile(val operatorType: String?, val operatorLabel: String?, val vehicle: String?, val services: List<ServiceApproval>,
                           val licenceClass: String?, val licenceExpiryMs: Long?, val insuranceExpiryMs: Long?, val roadworthyExpiryMs: Long?,
                           val nextExpiryDoc: String?, val nextExpiryDays: Int?, val pendingReview: Boolean, val reliabilityScore: Int, val restrictedUntilMs: Long?,
                           val vehicleFeatures: List<String> = emptyList(), val featureOptions: List<RidePreference> = emptyList()) {
    fun can(service: String) = services.any { it.service == service && it.problem == null }
}

val ACTIVE_TRIP_STATES = setOf("SCHEDULED", "PENDING_PAYMENT", "SEARCHING", "DRIVER_ASSIGNED", "DRIVER_ARRIVED", "AWAITING_PAYMENT", "PAYMENT_CONFIRMED", "IN_PROGRESS", "AWAITING_CONFIRMATION")
/** Why a driver hands a trip back (safety, breakdown, emergency and passenger no-show don't count against them). */
val DRIVER_CANCEL_REASONS = listOf("PASSENGER_NO_SHOW" to "Passenger didn't come", "SAFETY" to "I don't feel safe", "VEHICLE_BREAKDOWN" to "Vehicle broke down",
    "EMERGENCY" to "Emergency", "WRONG_PICKUP" to "Wrong pickup point", "TOO_FAR" to "Pickup too far", "PERSONAL" to "Personal reason", "OTHER" to "Other")
