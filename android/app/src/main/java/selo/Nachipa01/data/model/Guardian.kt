package selo.Nachipa01.data.model

/** Guardian (personal safety) — emergency contacts, SOS for every role, silent SOS, distress PIN. Off until switched on per country. */
data class EmergencyNumber(val label: String, val number: String)
data class GuardianContact(val id: String, val name: String, val relation: String, val phone: String, val status: String, val verified: Boolean, val imported: Boolean)
data class GuardianIncident(val id: String, val kind: String, val state: String, val shareUrl: String, val contactsNotified: Int)
data class GuardianStatus(
    val on: Boolean = false, val tripsOn: Boolean = false, val contacts: List<GuardianContact> = emptyList(), val maxContacts: Int = 3,
    val silentSos: Boolean = false, val hasDistressPin: Boolean = false, val openIncident: GuardianIncident? = null,
    val emergencyNumbers: List<EmergencyNumber> = emptyList(),
)
/** A visible SOS / share. A silent SOS returns null (nothing on screen). */
data class GuardianSosResult(val incidentId: String, val shareUrl: String, val contactsNotified: Int, val contactsVerified: Int, val kind: String)
data class ContactVerifyResult(val verified: Boolean, val attemptsLeft: Int?)

val GUARDIAN_RELATIONS = listOf("parent", "partner", "sibling", "child", "relative", "friend", "colleague", "other")

/** Passenger trips (built on the vehicle tariff, dispatch and escrow engine). */
data class TripOption(val categoryId: String, val label: String, val seats: Int, val fareNgwee: Long, val hint: String = "", val platformFeeNgwee: Long = 0)
/** Book a Ride where you are: visible = on where you registered; hereOn = on at this point. asked = you already told us you want it here. */
data class RideAvailability(val visible: Boolean, val hereOn: Boolean, val areaLabel: String, val asked: Boolean, val message: String?)
data class TripQuote(val distanceKm: Double, val etaMin: Int, val approximate: Boolean, val currency: String, val options: List<TripOption>)
data class TripPlace(val label: String, val lat: Double, val lng: Double)
data class TripDriver(val name: String, val plate: String?, val vehicle: String?, val photoUrl: String?, val riderCode: String?, val msisdn: String?,
                      val verifiedByPassenger: Boolean, val lat: Double?, val lng: Double?)
data class TripDetail(
    val id: String, val status: String, val pickup: TripPlace, val dropoff: TripPlace, val seats: Int, val distanceKm: Double, val etaMin: Int,
    val vehicleLabel: String, val currency: String, val fareNgwee: Long?, val driverEarningsNgwee: Long?, val paymentStatus: String?, val paymentFailure: String?,
    val passengerName: String?, val passengerMsisdn: String?, val driver: TripDriver?, val boardingPin: String?, val shareUrl: String?,
    val shareWithContacts: Boolean, val overdue: Boolean, val canConfirm: Boolean,
)
data class TripRow(val id: String, val asRole: String, val status: String, val pickup: String, val dropoff: String, val vehicleLabel: String,
                   val currency: String, val amountNgwee: Long, val createdAtMs: Long?)
data class TripOffer(val id: String, val pickup: String, val dropoff: String, val distanceKm: Double, val seats: Int, val vehicleLabel: String,
                     val currency: String, val driverEarningsNgwee: Long)
data class TripOffers(val offers: List<TripOffer>, val activeTripId: String?)

val ACTIVE_TRIP_STATES = setOf("PENDING_PAYMENT", "SEARCHING", "DRIVER_ASSIGNED", "DRIVER_ARRIVED", "IN_PROGRESS", "AWAITING_CONFIRMATION")
