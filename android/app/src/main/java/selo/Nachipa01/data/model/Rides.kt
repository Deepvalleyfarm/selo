package selo.Nachipa01.data.model

/**
 * Phase C/D ride options. Each one shows only where it is switched on for the country (trip_quote.booking):
 * book for someone else, scheduled rides, driver offers (negotiated fare), preferences, stops, business accounts, carpooling.
 */
data class RideAccount(val orgId: String, val name: String, val requireReference: Boolean)
data class RidePreference(val id: String, val label: String)
data class BookingOptions(
    val offers: Boolean = false, val offerMinPct: Int = 80, val offerMaxPct: Int = 150,
    val scheduled: Boolean = false, val scheduleMinLeadMin: Int = 30, val scheduleMaxDays: Int = 7,
    val bookForOther: Boolean = false, val maxStops: Int = 0, val corporate: Boolean = false, val carpool: Boolean = false,
    val preferences: List<RidePreference> = emptyList(), val accounts: List<RideAccount> = emptyList(),
)
/** Extra booking choices sent with trip_request (all optional). payer = "BOOKER" | "PASSENGER". mode = "AUTO" | "OFFERS". */
data class TripExtras(
    val forOtherName: String? = null, val forOtherMsisdn: String? = null, val payer: String = "BOOKER",
    val scheduledForMs: Long? = null, val mode: String = "AUTO", val proposedFareNgwee: Long? = null,
    val preferences: List<String> = emptyList(), val stops: List<Place> = emptyList(),
    val orgId: String? = null, val businessRef: String? = null,
)
/** A driver's offer on a ride booked in offers mode. */
data class DriverBid(val riderUid: String, val name: String, val plate: String?, val vehicle: String?, val photoUrl: String?, val reliabilityScore: Int,
                     val completedTrips: Int, val etaMin: Int?, val fareNgwee: Long, val expiresAtMs: Long)
data class DriverBids(val offers: List<DriverBid>, val standardFareNgwee: Long, val currency: String)

/** Carpool: a driver's journey found by search. */
data class CarpoolHit(val journeyId: String, val driverName: String, val vehicle: String?, val plate: String?, val origin: String, val destination: String,
                      val departAtMs: Long, val seatsLeft: Int, val pricePerSeatNgwee: Long, val fareNgwee: Long, val currency: String, val detourKm: Double, val reliabilityScore: Int)
/** Carpool: the passenger's booking. */
data class CarpoolSeat(
    val seatId: String, val status: String, val seats: Int, val pickup: TripPlace, val dropoff: TripPlace, val fareNgwee: Long, val currency: String, val departAtMs: Long,
    val holdUntilMs: Long?, val payDueByMs: Long?, val paymentStatus: String?, val paymentFailure: String?, val escrowStatus: String?, val boardingPin: String?,
    val canPay: Boolean, val canCancel: Boolean, val canConfirm: Boolean, val driver: TripDriver, val journeyFrom: String, val journeyTo: String, val journeyStatus: String,
)
/** Carpool: one passenger booking as the driver sees it. */
data class CarpoolBooking(val seatId: String, val status: String, val seats: Int, val passengerName: String, val passengerMsisdn: String?, val pickup: TripPlace,
                          val dropoff: TripPlace, val fareNgwee: Long, val driverEarningsNgwee: Long, val holdUntilMs: Long?, val paid: Boolean, val released: Boolean)
data class CarpoolJourney(val journeyId: String, val status: String, val origin: TripPlace, val destination: TripPlace, val departAtMs: Long, val seatsTotal: Int,
                          val seatsLeft: Int, val pricePerSeatNgwee: Long, val currency: String, val distanceKm: Double, val bookings: List<CarpoolBooking>)
data class CarpoolRow(val id: String, val status: String, val from: String, val to: String, val departAtMs: Long, val amountNgwee: Long, val currency: String, val seatsLeft: Int? = null, val seatsTotal: Int? = null)
data class CarpoolMine(val seats: List<CarpoolRow>, val journeys: List<CarpoolRow>)
data class CarpoolPriceCap(val distanceKm: Double, val maxPriceNgwee: Long, val currency: String, val maxSeats: Int, val problem: String?)

fun carpoolSeatLabel(s: String) = when (s) {
    "REQUESTED" -> "Waiting for the driver"
    "ACCEPTED" -> "Seat confirmed"
    "ARRIVED" -> "Driver at your pickup"
    "AWAITING_PAYMENT" -> "Pay to board"
    "PAID" -> "Paid · board now"
    "BOARDED" -> "On the way"
    "DROP_PENDING" -> "Confirm you arrived"
    "COMPLETED" -> "Completed"
    "REJECTED" -> "Driver declined"
    "EXPIRED" -> "Request expired"
    "CANCELLED" -> "Cancelled"
    "NO_SHOW" -> "Missed pickup"
    else -> s.lowercase().replace('_', ' ')
}

/** Drivers who could take a trip that's still looking for one (no names or numbers; positions rounded to ~100 m). */
data class NearbyDriver(val lat: Double, val lng: Double, val distanceKm: Double, val etaMin: Int, val vehicle: String?, val offered: Boolean)
data class NearbyDrivers(val pickupLat: Double, val pickupLng: Double, val radiusKm: Double, val available: Int, val offered: Int, val drivers: List<NearbyDriver>)
/** Before booking: free drivers around the detected pickup (and the pickup as the server placed it). */
data class RideNearby(val pickup: Place, val radiusKm: Double, val available: Int, val nearestEtaMin: Int?, val drivers: List<NearbyDriver>, val bookForOther: Boolean = false)

/** The road route for a trip's live map: car → pickup, then car → destination. */
data class TripRoute(val leg: String?, val path: List<TripPlace>, val distanceM: Int, val durationS: Int)
