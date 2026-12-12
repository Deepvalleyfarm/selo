package selo.Nachipa01.ui.screens.trips

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import selo.Nachipa01.data.model.*
import selo.Nachipa01.domain.Fees
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.screens.safety.EmergencyNumbersRow
import selo.Nachipa01.ui.theme.Selo

internal fun tripStatusLabel(s: String) = when (s) {
    "SCHEDULED" -> "Scheduled"
    "PENDING_PAYMENT" -> "Waiting for payment"
    "SEARCHING" -> "Finding a driver"
    "DRIVER_ASSIGNED" -> "Driver on the way"
    "DRIVER_ARRIVED" -> "Driver has arrived"
    "AWAITING_PAYMENT" -> "Pay to start"
    "PAYMENT_CONFIRMED" -> "Paid · starting"
    "IN_PROGRESS" -> "On the trip"
    "AWAITING_CONFIRMATION" -> "Confirm you arrived"
    "COMPLETED" -> "Completed"
    "CANCELLED" -> "Cancelled"
    "NO_DRIVER" -> "No driver found · refunded"
    "REFUNDED" -> "Refunded"
    else -> s.lowercase().replace('_', ' ')
}
internal fun tripTone(s: String) = when (s) { "COMPLETED" -> Tone.OK; "CANCELLED", "NO_DRIVER", "REFUNDED" -> Tone.GREY; "AWAITING_CONFIRMATION", "AWAITING_PAYMENT" -> Tone.WARN; else -> Tone.BRAND }
private val DRIVER_LIVE = setOf("DRIVER_ASSIGNED", "DRIVER_ARRIVED", "AWAITING_PAYMENT", "PAYMENT_CONFIRMED", "IN_PROGRESS")

/** My trips (as a passenger) and the "Book a trip" entry. */
@Composable
fun TripsHome(onBack: () -> Unit, onBook: () -> Unit, onOpen: (String) -> Unit) {
    val app = LocalAppState.current
    var rows by remember { mutableStateOf<List<TripRow>?>(null) }
    LaunchedEffect(Unit) { rows = runCatching { app.backend.tripMine() }.getOrElse { app.fail(it.message); emptyList() } }
    var carpool by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { carpool = runCatching { app.backend.rideAvailability(null, null).carpool }.getOrDefault(false) }
    Column(Modifier.fillMaxSize().background(Selo.Surface)) {
        SeloHeader("Ride", "Bike, Ordinary, Comfort or Luxury, for yourself or others", onBack = onBack)
        Column(Modifier.verticalScrollable().padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            if (app.guardian.value?.tripsOn != true) NoteBox(TRIPS_OFF_TEXT, Tone.WARN, Icons.Outlined.Info)
            else PrimaryButton("Book a trip", onClick = onBook)
            if (carpool) OutlineButton("Carpool · share a ride going your way") { app.navRequest.value = "carpool" }
            OutlineButton("Sending goods? Use Parcels") { app.navRequest.value = "parcel" }
            NoteBox("Nothing is charged when you book. You pay by mobile money once your driver has arrived and checked your boarding PIN; the money is held safely and only goes to the driver after the trip. " +
                "Check the driver's ID before you get in: scan the QR code on their SeloNaChipa ID, then give them your boarding PIN.", Tone.INFO, Icons.Outlined.VerifiedUser)
            val list = rows
            if (list == null) CircularProgressIndicator(color = Selo.Red)
            else if (list.none { it.asRole == "passenger" }) Sub("No trips yet.")
            list.orEmpty().filter { it.asRole == "passenger" }.forEach { r ->
                SeloCard(Modifier.clickable { onOpen(r.id) }) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text("${r.pickup} → ${r.dropoff}", fontWeight = FontWeight.Bold, maxLines = 2)
                            Text(listOfNotNull(r.vehicleLabel, Fees.withCode(r.amountNgwee, r.currency), r.scheduledForMs?.let { whenText(it) },
                                r.travellerName?.let { "for $it" }, r.orgName).joinToString(" · "), color = Selo.Mute, fontSize = 12.sp)
                        }
                        StatusChip(tripStatusLabel(r.status), tripTone(r.status))
                    }
                }
            }
        }
    }
}

private const val TRIPS_OFF_TEXT = "Passenger trips aren't available in your area yet."

/** Pickup → destination → seats → price options → request. Nothing is charged now: the passenger pays at pickup (TripScreen). */
@Composable
fun TripBookScreen(onBack: () -> Unit, onBooked: (String) -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    var pickup by remember { mutableStateOf<Place?>(null) }
    var dropoff by remember { mutableStateOf<Place?>(null) }
    var seats by remember { mutableStateOf(1) }
    var quote by remember { mutableStateOf<TripQuote?>(null) }
    var choice by remember { mutableStateOf<TripOption?>(null) }
    val wallets by app.backend.paymentWallets().collectAsState(emptyList())
    val own = app.session.value?.msisdn ?: ""
    var wallet by remember { mutableStateOf(own) }
    var share by remember { mutableStateOf(true) }
    var note by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var err by remember { mutableStateOf<String?>(null) }
    // Phase C/D options (each shown only where the country has it on).
    var opts by remember { mutableStateOf(BookingOptions()) }
    var stops by remember { mutableStateOf<List<Place?>>(emptyList()) }
    var forOther by remember { mutableStateOf(false) }
    var otherName by remember { mutableStateOf("") }
    var otherPhone by remember { mutableStateOf("") }
    var payer by remember { mutableStateOf("BOOKER") }
    var later by remember { mutableStateOf(false) }
    var atMs by remember { mutableStateOf<Long?>(null) }
    var offersMode by remember { mutableStateOf(false) }
    var proposed by remember { mutableStateOf("") }
    var prefs by remember { mutableStateOf(setOf<String>()) }
    var account by remember { mutableStateOf<RideAccount?>(null) }
    var bizRef by remember { mutableStateOf("") }
    val g = app.guardian.value
    val verified = g?.contacts?.count { it.verified } ?: 0
    // Fresh Guardian status (contacts verified since the app opened count straight away).
    LaunchedEffect(Unit) { runCatching { app.backend.guardianStatus() }.onSuccess { app.guardian.value = it } }
    // Book a Ride can be on in some places and off in others: check the pickup point before pricing.
    var avail by remember { mutableStateOf<RideAvailability?>(null) }
    val tripCtx = LocalContext.current
    var asking by remember { mutableStateOf(false) }
    var thanks by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(Unit) {
        if (pickup == null) runCatching { currentFix(tripCtx, 8_000) }.getOrNull()?.let { at ->
            runCatching { app.backend.reverseGeocode(at.lat, at.lng).copy(lat = at.lat, lng = at.lng) }.onSuccess { if (pickup == null) pickup = it } }
    }
    LaunchedEffect(pickup) { thanks = null; avail = pickup?.let { p -> runCatching { app.backend.rideAvailability(p.lat, p.lng) }.getOrNull() } }
    val unavailable = avail?.hereOn == false
    val setStops = stops.filterNotNull()
    LaunchedEffect(pickup, dropoff, seats, unavailable, setStops) {
        quote = null; choice = null; err = null
        // Prices load as soon as both points are set, so the fare for each car type shows before confirming.
        if (pickup != null && dropoff != null && !unavailable) { busy = true
            runCatching { app.backend.tripQuote(pickup!!, dropoff!!, seats, setStops) }.onSuccess { quote = it; opts = it.booking
                choice = it.options.firstOrNull { o -> o.categoryId != "bike" } ?: it.options.firstOrNull() }
                .onFailure { err = it.message }
            busy = false }
    }
    Column(Modifier.fillMaxSize().background(Selo.Surface)) {
        SeloHeader("Book a Ride", onBack = onBack)
        Column(Modifier.verticalScrollable().padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            NoteBox("Rides are for people. To send goods, use Send Parcel.", Tone.GREY, Icons.Outlined.Info)
            AddressField("Pickup", pickup, { pickup = it }, showSaved = true, icon = Icons.Outlined.TripOrigin)
            if (unavailable) {
                val a = avail!!
                SeloCard {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Outlined.DoNotDisturbOn, null, tint = Selo.AmberDark); Spacer(Modifier.width(10.dp))
                        Text("Book a Ride isn't available in ${a.areaLabel}", fontWeight = FontWeight.ExtraBold)
                    }
                    Spacer(Modifier.height(6.dp))
                    Sub("You can't book a ride from here yet. Tell us you want it: we count every request to decide where rides start next.")
                    Spacer(Modifier.height(8.dp))
                    when {
                        thanks != null -> NoteBox(thanks!!, Tone.OK, Icons.Outlined.CheckCircle)
                        a.asked -> NoteBox("You've already asked for rides in ${a.areaLabel}. Thank you.", Tone.OK, Icons.Outlined.CheckCircle)
                        else -> PrimaryButton("Tell us you want rides here", loading = asking) {
                            asking = true
                            scope.launch { runCatching { app.backend.rideDemand(pickup?.lat, pickup?.lng) }.onSuccess { thanks = it }.onFailure { err = it.message }; asking = false }
                        }
                    }
                    Spacer(Modifier.height(6.dp))
                    OutlineButton("Send a parcel instead") { app.navRequest.value = "parcelSend" }
                }
                ErrorText(err)
                return@Column
            }
            AddressField("Where to?", dropoff, { dropoff = it }, cityId = pickup?.cityId, showSaved = true)
            // Multi-stop: stops on the way, in order (the fare covers the whole route).
            stops.forEachIndexed { i, st -> Row(verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.weight(1f)) { AddressField("Stop ${i + 1} on the way", st, { v -> stops = stops.toMutableList().also { l -> l[i] = v } }, cityId = pickup?.cityId, showSaved = true) }
                IconButton({ stops = stops.filterIndexed { j, _ -> j != i } }) { Icon(Icons.Outlined.Close, "Remove stop", tint = Selo.Mute) }
            } }
            if (opts.maxStops > stops.size && dropoff != null) TextButton({ stops = stops + listOf(null) }) { Text("+ Add a stop on the way", color = Selo.Red) }
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Passengers", fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                IconButton({ if (seats > 1) seats-- }) { Icon(Icons.Outlined.RemoveCircleOutline, "Fewer", tint = Selo.Red) }
                Text("$seats", fontWeight = FontWeight.ExtraBold, fontSize = 18.sp)
                IconButton({ if (seats < 14) seats++ }) { Icon(Icons.Outlined.AddCircleOutline, "More", tint = Selo.Red) }
            }
            val q = quote
            if (q == null) {
                if (busy) Row(verticalAlignment = Alignment.CenterVertically) { CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = Selo.Red); Text("  Getting prices…", color = Selo.Mute) }
                else if (pickup == null || dropoff == null) Sub("Set the pickup and where you're going to see the price of each car type.")
            } else {
                Sub("${q.distanceKm} km · about ${q.etaMin} min" + if (q.approximate) " (estimated distance)" else "")
                q.noDriversNote?.let { NoteBox(it, Tone.WARN, Icons.Outlined.SearchOff) }
                if (q.noDriversNote != null && opts.scheduled && !later) OutlineButton("Schedule for later instead") { later = true }
                SectionLabel("Choose your car type")
                if (q.options.isEmpty()) NoteBox("No car type takes $seats passengers here. Try fewer passengers.", Tone.WARN)
                q.options.forEach { o -> RadioCard(choice == o, "${o.label} · ${Fees.withCode(o.fareNgwee, q.currency)}",
                    listOf(o.hint, "up to ${o.seats} passenger${if (o.seats == 1) "" else "s"}").filter { it.isNotBlank() }.joinToString(" · "),
                    icon = rideIcon(o.categoryId)) { choice = o } }
                choice?.let { c -> SeloCard {
                    KvRow("Car type", c.label); KvRow("Distance", "${q.distanceKm} km" + if (setStops.isNotEmpty()) " · ${setStops.size} stop${if (setStops.size == 1) "" else "s"}" else "")
                    KvRow(if (offersMode) "Standard fare" else "Fare", Fees.withCode(c.fareNgwee, q.currency))
                    HorizontalDivider(color = Selo.Line, modifier = Modifier.padding(vertical = 6.dp))
                    if (offersMode) KvRow("You pay", "the offer you choose", strong = true, valueColor = Selo.Red)
                    else KvRow("Total to pay", Fees.withCode(c.fareNgwee, q.currency), strong = true, valueColor = Selo.Red)
                    Text(if (offersMode) "Drivers offer between ${Fees.withCode(c.fareNgwee * opts.offerMinPct / 100, q.currency)} and ${Fees.withCode(c.fareNgwee * opts.offerMaxPct / 100, q.currency)}. You choose; that fare is fixed."
                        else "Fixed before you book. You pay when your driver arrives; it's held safely until the trip ends.", color = Selo.Mute, fontSize = 12.sp)
                } }
                BookingOptionsCard(opts, q.currency, choice?.fareNgwee ?: 0,
                    forOther, { forOther = it }, otherName, { otherName = it }, otherPhone, { otherPhone = it }, payer, { payer = it },
                    later, { later = it }, atMs, { atMs = it }, offersMode, { offersMode = it }, proposed, { proposed = it },
                    prefs, { prefs = it }, account, { account = it }, bizRef, { bizRef = it })
                val travellerPays = forOther && payer == "PASSENGER"
                if (travellerPays) NoteBox("${otherName.ifBlank { "The passenger" }} pays on their own phone at pickup. We text them the boarding PIN, the driver's details and the payment prompt.", Tone.INFO, Icons.Outlined.PhoneAndroid)
                else {
                    SectionLabel("Mobile money to pay with at pickup")
                    (listOf(own) + wallets).filter { it.isNotBlank() }.distinct().forEach { w -> RadioCard(wallet == w, w, if (w == own) "My number" else null) { wallet = w } }
                }
                if (g?.on == true) {
                    if (verified > 0) CheckRow(share, { share = it }, "Text my $verified trusted contact${if (verified == 1) "" else "s"} a live trip link when the trip starts")
                    else GuardianSetupRow(g.contacts.size)
                }
                SeloField("Note for the driver (optional)", note, { note = it.take(200) }, placeholder = "e.g. gate colour, which entrance")
                val missing = when {
                    forOther && (otherName.isBlank() || otherPhone.length < 9) -> "Add the passenger's name and phone number."
                    later && atMs == null -> "Choose when you want to be picked up."
                    stops.any { it == null } -> "Set each stop, or remove it."
                    account?.requireReference == true && bizRef.isBlank() -> "Add the booking reference for ${account?.name}."
                    else -> null
                }
                val label = when { later -> "Schedule ride"; offersMode -> "Ask drivers for offers"; else -> "Request ride · ${choice?.let { Fees.withCode(it.fareNgwee, q.currency) } ?: ""}" }
                PrimaryButton(label, enabled = choice != null && missing == null, loading = busy, whyDisabled = missing) {
                    val c = choice ?: return@PrimaryButton
                    busy = true; err = null
                    val extras = TripExtras(forOtherName = otherName.trim().takeIf { forOther }, forOtherMsisdn = otherPhone.trim().takeIf { forOther }, payer = if (forOther) payer else "BOOKER",
                        scheduledForMs = atMs.takeIf { later }, mode = if (offersMode && !later) "OFFERS" else "AUTO",
                        proposedFareNgwee = proposed.toDoubleOrNull()?.let { Math.round(it * 100) }.takeIf { offersMode && !later }, preferences = prefs.toList(), stops = setStops,
                        orgId = account?.orgId, businessRef = bizRef.trim().takeIf { account != null })
                    scope.launch { runCatching { app.backend.tripRequest(pickup!!, dropoff!!, seats, c.categoryId, c.fareNgwee, if (travellerPays) "" else wallet, share && verified > 0, note, extras) }
                        .onSuccess { onBooked(it) }.onFailure { err = it.message; if (it.message?.contains("fare is now") == true) quote = null }; busy = false }
                }
                Sub(if (later) "Nothing is charged now. We look for a driver shortly before the pickup time; you can cancel free until a driver is on the way."
                    else "Nothing is charged now. When your driver has arrived and checked the PIN, the payment is approved on the phone, then the trip starts.")
            }
            ErrorText(err)
        }
    }
}

/** Live trip: payment, driver search, driver card + ID check (QR), boarding PIN, share, SOS, confirm arrival. */
@Composable
fun TripScreen(tripId: String, onHome: () -> Unit = {}, onBack: () -> Unit) {
    val app = LocalAppState.current
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val locator = rememberLocator()
    var t by remember { mutableStateOf<TripDetail?>(null) }
    var scanning by remember { mutableStateOf(false) }
    var typed by remember { mutableStateOf("") }
    var verified by remember { mutableStateOf<Boolean?>(null) }
    var report by remember { mutableStateOf(false) }
    var sosBusy by remember { mutableStateOf(false) }
    var tick by remember { mutableStateOf(0) }
    LaunchedEffect(tripId, tick) {
        while (true) {
            runCatching { app.backend.tripGet(tripId) }.onSuccess { t = it }.onFailure { if (t == null) app.fail(it.message) }
            if (t?.status !in ACTIVE_TRIP_STATES) break
            delay(if (t?.status == "SCHEDULED") 30_000 else 6_000)
        }
    }
    fun verify(code: String) = scope.launch {
        runCatching { app.backend.tripVerifyDriver(tripId, code) }.onSuccess { ok -> verified = ok
            if (ok) app.ok("ID matches your driver") else app.fail("This ID doesn't match your driver. Don't get in. We've alerted the safety team.") }
            .onFailure { app.fail(it.message) }
        tick++
    }
    if (scanning) QrScannerDialog("Scan the driver's ID", "Ask the driver to show the QR code on their SeloNaChipa ID.",
        onResult = { scanning = false; verify(it) }, onCancel = { scanning = false })
    if (report) ReportDialog(tripId) { report = false; tick++ }
    val numbers = app.guardian.value?.emergencyNumbers.orEmpty()

    val x0 = t ?: run {
        Column(Modifier.fillMaxSize().background(Selo.Surface)) {
            SeloHeader("Your trip", null, onBack = onBack)
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = Selo.Red) }
        }
        return
    }
    // Map data: the drivers around the pickup while we search, then the driver's road route.
    var nearby by remember { mutableStateOf<NearbyDrivers?>(null) }
    var route by remember { mutableStateOf<TripRoute?>(null) }
    val searchingNow = x0.status == "SEARCHING"
    val liveNow = x0.status in DRIVER_LIVE_STATES
    LaunchedEffect(tripId, searchingNow) {
        if (!searchingNow) { nearby = null; return@LaunchedEffect }
        while (true) { runCatching { app.backend.tripNearbyDrivers(tripId) }.onSuccess { nearby = it }; delay(10_000) }
    }
    LaunchedEffect(tripId, liveNow, x0.status == "IN_PROGRESS") {
        if (!liveNow) { route = null; return@LaunchedEffect }
        while (true) { runCatching { app.backend.tripRoute(tripId) }.onSuccess { route = it }; delay(15_000) }
    }
    val sos: () -> Unit = {
        sosBusy = true
        locator.locate { fix, _ -> scope.launch {
            runCatching { app.backend.guardianSos(fix?.lat, fix?.lng, fix?.accuracyM, "sos", false, tripId) }
                .onSuccess { app.ok("SOS sent with your trip and driver details") }.onFailure { app.fail(it.message) }
            sosBusy = false } }
    }
    val x = x0
    val (pillTitle, pillSub) = tripPillText(x, nearby, route)
    Box(Modifier.fillMaxSize().background(Selo.Surface)) {
        TripLiveMap(x, nearby, route, Modifier.fillMaxSize())
        Row(Modifier.fillMaxWidth().statusBarsPadding().padding(horizontal = 14.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
            MapRoundButton(Icons.AutoMirrored.Outlined.ArrowBack, "Back", onBack)
            Spacer(Modifier.weight(1f))
            MapPillButton("Home", Icons.Outlined.Home, onHome)
        }
        Column(Modifier.align(Alignment.BottomCenter).fillMaxWidth().navigationBarsPadding()) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp), verticalAlignment = Alignment.Bottom) {
                Spacer(Modifier.weight(1f))
                if (app.guardian.value?.on == true && x.status in DRIVER_LIVE_STATES) SosRoundButton(sosBusy, sos)
            }
            Spacer(Modifier.height(10.dp))
            StatusPill(pillTitle, pillSub, Modifier.align(Alignment.CenterHorizontally).padding(horizontal = 24.dp))
            Spacer(Modifier.height(10.dp))
            Column(Modifier.fillMaxWidth().heightIn(max = 460.dp).shadow(16.dp, RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp))
                .clip(RoundedCornerShape(topStart = 24.dp, topEnd = 24.dp)).background(Selo.Card)) {
                Box(Modifier.fillMaxWidth().padding(top = 8.dp, bottom = 4.dp), contentAlignment = Alignment.Center) {
                    Box(Modifier.width(42.dp).height(5.dp).clip(RoundedCornerShape(50)).background(Selo.Field))
                }
                Column(Modifier.verticalScrollable().padding(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                    if (x.driver != null && x.status in DRIVER_LIVE) DriverSheetHeader(x, x.driver.verifiedByPassenger || verified == true)
                    SeloCard {
                        KvRow("From", x.pickup.label); KvRow("To", x.dropoff.label)
                        x.stops.forEachIndexed { i, st -> KvRow("Stop ${i + 1}", st.label) }
                        KvRow("Vehicle", "${x.vehicleLabel} · ${x.seats} passenger${if (x.seats == 1) "" else "s"}")
                        x.travellerName?.let { KvRow("Passenger", it + if (x.payer == "PASSENGER") " (pays at pickup)" else "") }
                        x.scheduledForMs?.let { KvRow("Pickup time", whenText(it)) }
                        if (x.preferences.isNotEmpty()) KvRow("Preferences", x.preferences.joinToString(", ") { it.lowercase().replace('_', ' ') })
                        x.orgName?.let { KvRow("Business", it + (x.businessRef?.takeIf { r -> r.isNotBlank() }?.let { r -> " · $r" } ?: "")) }
                        x.fareNgwee?.let { KvRow(if (x.payAt == "BOARDING" && !x.paymentConfirmed && x.status !in setOf("IN_PROGRESS", "AWAITING_CONFIRMATION", "COMPLETED")) "Fare (pay at pickup)" else "Fare (held in escrow)",
                            Fees.withCode(it, x.currency), strong = true) }
                    }
                    when (x.status) {
                        "PENDING_PAYMENT" -> if (x.paymentStatus == "FAILED") {
                            NoteBox("Payment didn't go through: ${x.paymentFailure ?: "try again"}.", Tone.WARN)
                            PrimaryButton("Send a new payment prompt") { scope.launch { app.attempt("Prompt sent. Approve it on your phone.") {
                                app.backend.tripRetryPayment(tripId, app.session.value?.msisdn ?: "") }; tick++ } }
                        } else NoteBox("Approve the mobile money prompt on your phone. We start finding a driver as soon as it's paid.", Tone.INFO, Icons.Outlined.PhoneAndroid)
                        "SCHEDULED" -> NoteBox("Scheduled for ${x.scheduledForMs?.let { whenText(it) } ?: "later"}. We start looking for a driver shortly before then and tell you who's coming. Nothing is charged yet.",
                            Tone.INFO, Icons.Outlined.Schedule)
                        "SEARCHING" -> if (x.mode == "OFFERS") DriverOffersCard(tripId) { tick++ }
                            else {
                                NoteBox("Finding a nearby verified driver…" + if (x.payAt == "BOARDING") " Nothing is charged yet." else "", Tone.INFO, Icons.Outlined.Search)
                                NearbyDriversList(nearby)
                                if (nearby?.available == 0) NoteBox("No drivers are free near you right now. You can keep waiting (we ask drivers as they come online), " +
                                    "cancel below at no charge, or book again later or for a set time.", Tone.WARN, Icons.Outlined.SearchOff)
                            }
                        "NO_DRIVER" -> NoDriverOptions(x)
                        "AWAITING_PAYMENT" -> {
                            if (x.payer == "PASSENGER" && x.travellerName != null) NoteBox("${x.travellerName} has been sent the payment prompt on their phone. You can pay instead below.", Tone.INFO, Icons.Outlined.PhoneAndroid)
                            PayAtPickupCard(x) { tick++ }
                        }
                        "PAYMENT_CONFIRMED" -> NoteBox("Paid · ${x.fareNgwee?.let { Fees.withCode(it, x.currency) } ?: ""} is held safely until you arrive. Your driver can start the trip now.", Tone.OK, Icons.Outlined.CheckCircle)
                    }
                    if (x.status == "SCHEDULED") x.boardingPin?.let { pin -> SeloCard {
                        Text("${x.travellerName ?: "Passenger"}'s boarding PIN", color = Selo.Mute, fontSize = 12.sp)
                        Text(pin, fontSize = 30.sp, fontWeight = FontWeight.Black, letterSpacing = 8.sp, color = Selo.Ink)
                        Sub("We've texted it to them. They give it to the driver once they're in the right car.")
                    } }
                    if (x.status in setOf("DRIVER_ASSIGNED", "DRIVER_ARRIVED")) {
                        if (x.driver?.verifiedByPassenger != true && verified != true) SeloCard {
                            H("Check the driver's ID"); Sub("Scan the QR on their SeloNaChipa ID card, or type the code under it (SNR-…).")
                            Spacer(Modifier.height(6.dp)); PrimaryButton("Scan driver's ID QR") { scanning = true }
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                SeloField("Or type the code", typed, { typed = it.uppercase().take(12) }, Modifier.weight(1f), placeholder = "SNR-1A2B3C")
                                TextButton({ verify(typed) }, enabled = typed.length >= 6) { Text("Check", color = Selo.Red, fontWeight = FontWeight.Bold) }
                            }
                            if (verified == false) NoteBox("Doesn't match. Don't get in. Cancel the trip or call for help.", Tone.WARN)
                        }
                    }
                    if (x.canCancel || (x.payAt != "BOARDING" && x.status in setOf("DRIVER_ASSIGNED", "DRIVER_ARRIVED"))) {
                        val paid = x.paymentConfirmed || x.payAt != "BOARDING"
                        OutlineButton(if (paid) "Cancel trip (full refund)" else "Cancel trip (no charge)") {
                            scope.launch { app.attempt(if (paid) "Trip cancelled. Refund on its way." else "Trip cancelled. Nothing was charged.") { app.backend.tripCancel(tripId, "passenger") }; tick++ } }
                    }
                    if (x.status == "IN_PROGRESS") {
                        if (x.overdue) SeloCard {
                            H("Are you OK?"); Sub("Your trip is taking longer than expected. Tap below if all is well; otherwise press SOS.")
                            PrimaryButton("I'm OK", color = Selo.GreenDark) { scope.launch { app.attempt("Thanks. Safe travels.") { app.backend.tripCheckInOk(tripId) }; tick++ } }
                        }
                        x.shareUrl?.let { u -> OutlineButton("Share my trip") { ctx.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain")
                            .putExtra(Intent.EXTRA_TEXT, "Follow my SeloNaChipa trip live: $u"), "Share trip")) } }
                        EmergencyNumbersRow(numbers)
                    }
                    if (x.status == "AWAITING_CONFIRMATION") SeloCard {
                        H("Did you arrive?"); Sub("The driver ended the trip away from your destination. Confirm, or tell us what happened (the driver isn't paid until it's sorted).")
                        PrimaryButton("Yes, I arrived", color = Selo.GreenDark) { scope.launch { app.attempt("Thanks for riding") { app.backend.tripConfirmArrival(tripId) }; tick++ } }
                    }
                    if (x.status in ACTIVE_TRIP_STATES && x.status != "AWAITING_CONFIRMATION") GuardianShareRow(x) { tick++ }
                    if (x.status in setOf("IN_PROGRESS", "AWAITING_CONFIRMATION", "COMPLETED")) TextButton({ report = true }) { Text("Report a problem", color = Selo.Red) }
                }
            }
        }
    }
}

/** Nobody took the ride: say so plainly and give real next steps. */
@Composable
private fun NoDriverOptions(x: TripDetail) {
    val app = LocalAppState.current
    NoteBox("Sorry, no driver was free near ${x.pickup.label}. " + if (x.payAt == "BOARDING") "You weren't charged." else "Your fare is being refunded to your mobile money.",
        Tone.WARN, Icons.Outlined.SearchOff)
    Text("What you can do", fontWeight = FontWeight.Bold, color = Selo.Ink)
    PrimaryButton("Try again now") { app.navRequest.value = "tripBook" }
    Sub("Drivers come online all the time; trying again in 10–15 minutes often works.")
    OutlineButton("Schedule the ride for later") { app.navRequest.value = "tripBook" }
    OutlineButton("Carpool · share a ride going your way") { app.navRequest.value = "carpool" }
    OutlineButton("Send a parcel instead") { app.navRequest.value = "parcelSend" }
}

/** No verified trusted contacts yet: say why sharing is off and take them to Guardian to add or verify one. */
@Composable
private fun GuardianSetupRow(contacts: Int) {
    val app = LocalAppState.current
    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(Selo.Surface).clickable { app.navRequest.value = "guardian" }.padding(12.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Icon(Icons.Outlined.Shield, null, tint = Selo.Red)
        Column(Modifier.weight(1f).padding(start = 10.dp)) {
            Text(if (contacts > 0) "Verify your trusted contacts to share trips" else "Add trusted contacts to share trips", fontWeight = FontWeight.SemiBold, color = Selo.Ink)
            Text(if (contacts > 0) "$contacts contact${if (contacts == 1) " hasn't" else "s haven't"} confirmed the SMS code yet. Open Guardian to resend or enter it."
                else "They get a live trip link by SMS when your trip starts. Open Guardian to add one.", fontSize = 12.sp, color = Selo.Mute)
        }
        Icon(Icons.Outlined.ChevronRight, null, tint = Selo.Mute)
    }
}

/** On the live trip: share it with my verified Guardian contacts now (or when it starts), or set them up first. */
@Composable
private fun GuardianShareRow(x: TripDetail, onDone: () -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    val g = app.guardian.value ?: return
    if (!g.on) return
    val verified = g.contacts.count { it.verified }
    var busy by remember { mutableStateOf(false) }
    when {
        x.shareWithContacts -> NoteBox(if (x.status == "IN_PROGRESS") "Your trusted contacts have the live trip link." else "Your trusted contacts get the live trip link by SMS when the trip starts.",
            Tone.OK, Icons.Outlined.Shield)
        verified == 0 -> GuardianSetupRow(g.contacts.size)
        else -> OutlineButton(if (busy) "Sharing…" else "Share with my $verified trusted contact${if (verified == 1) "" else "s"}") {
            if (busy) return@OutlineButton
            busy = true
            scope.launch {
                runCatching { app.backend.tripShareContacts(x.id) }
                    .onSuccess { now -> app.ok(if (now) "Sent. Your trusted contacts can follow the trip live." else "Done. They'll get the live link when the trip starts.") }
                    .onFailure { app.fail(it.message) }
                busy = false; onDone()
            }
        }
    }
}

/** Pay at boarding: the driver has checked the PIN; the passenger approves the mobile money prompt, then the driver starts. */
@Composable
private fun PayAtPickupCard(x: TripDetail, onChanged: () -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    val wallets by app.backend.paymentWallets().collectAsState(emptyList())
    val own = app.session.value?.msisdn ?: ""
    var wallet by remember(x.id) { mutableStateOf(x.walletMsisdn ?: own) }
    var busy by remember { mutableStateOf(false) }
    var now by remember { mutableStateOf(System.currentTimeMillis()) }
    LaunchedEffect(x.payDueByMs) { while (true) { now = System.currentTimeMillis(); delay(1_000) } }
    SeloCard {
        H("Pay to start your trip")
        Sub("Your driver has checked your PIN. Pay now: the money is held safely and only goes to the driver after you arrive.")
        x.payDueByMs?.let { due -> val left = ((due - now) / 1000).coerceAtLeast(0)
            Text("Pay within ${left / 60}:${(left % 60).toString().padStart(2, '0')} or the booking is released (no charge).", color = Selo.AmberDark, fontSize = 12.sp) }
        Spacer(Modifier.height(6.dp))
        when {
            x.paymentStatus == "PENDING" && !x.canPay -> NoteBox("Approve the mobile money prompt on your phone.", Tone.INFO, Icons.Outlined.PhoneAndroid)
            else -> {
                if (x.paymentStatus == "FAILED") NoteBox("Payment didn't go through: ${x.paymentFailure ?: "try again"}.", Tone.WARN)
                (listOf(x.walletMsisdn ?: "", own) + wallets).filter { it.isNotBlank() }.distinct().forEach { w -> RadioCard(wallet == w, w, if (w == own) "My number" else null) { wallet = w } }
                PrimaryButton("Pay ${x.fareNgwee?.let { Fees.withCode(it, x.currency) } ?: ""}", enabled = wallet.isNotBlank() && x.canPay, loading = busy) {
                    busy = true
                    scope.launch { app.attempt("Prompt sent. Approve it on your phone.") { app.backend.tripPay(x.id, wallet) }; busy = false; onChanged() }
                }
            }
        }
    }
}

@Composable
private fun ReportDialog(tripId: String, onDone: () -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    var text by remember { mutableStateOf("") }
    AlertDialog(onDismissRequest = onDone, title = { Text("Report a problem") }, text = {
        SeloField("What happened?", text, { text = it.take(800) }, singleLine = false)
    }, confirmButton = { TextButton({ scope.launch { app.attempt("Reported. The safety team will contact you.") { app.backend.tripReportIssue(tripId, text) }; onDone() } },
        enabled = text.trim().length >= 5) { Text("Send", color = Selo.Red, fontWeight = FontWeight.Bold) } },
        dismissButton = { TextButton(onDone) { Text("Cancel") } })
}

/** Rider side: passenger trip offers, and the active trip (arrived → boarding PIN → end at destination). */
@Composable
fun RiderTripsScreen(onBack: () -> Unit) {
    val app = LocalAppState.current
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val locator = rememberLocator()
    var offers by remember { mutableStateOf<TripOffers?>(null) }
    var active by remember { mutableStateOf<TripDetail?>(null) }
    var pin by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var tick by remember { mutableStateOf(0) }
    var handBack by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(tick, active?.status) {
        while (true) {
            runCatching { app.backend.riderTripOffers() }.onSuccess { o -> offers = o
                active = o.activeTripId?.let { id -> runCatching { app.backend.tripGet(id) }.getOrNull() } }.onFailure { if (offers == null) app.fail(it.message) }
            delay(if (active?.status == "AWAITING_PAYMENT") 4_000 else 10_000)
        }
    }
    handBack?.let { id -> HandBackDialog(onDismiss = { handBack = null }) { reason ->
        handBack = null; busy = true
        scope.launch { app.attempt("Trip handed back") { app.backend.riderWithdrawTrip(id, reason) }; busy = false; tick++ } } }
    fun act(ok: String?, block: suspend () -> Unit) { busy = true; scope.launch { app.attempt(ok) { block() }; busy = false; tick++ } }
    fun withFix(block: suspend (Double?, Double?) -> Unit) { busy = true; locator.locate { f, _ -> scope.launch { app.attempt(null) { block(f?.lat, f?.lng) }; busy = false; tick++ } } }

    Column(Modifier.fillMaxSize().background(Selo.Surface)) {
        SeloHeader("Rides", "People only · passenger pays at pickup · you're paid after the trip", onBack = onBack)
        Column(Modifier.verticalScrollable().padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            val a = active
            if (a != null) {
                SeloCard {
                    StatusChip(tripStatusLabel(a.status), tripTone(a.status))
                    KvRow("Pickup", a.pickup.label); KvRow("Destination", a.dropoff.label)
                    a.passengerName?.let { KvRow("Passenger", it) }
                    a.driverEarningsNgwee?.let { KvRow("You earn", Fees.withCode(it, a.currency), strong = true) }
                    a.passengerMsisdn?.let { m -> OutlineButton("Call passenger") { ctx.startActivity(Intent(Intent.ACTION_DIAL, Uri.parse("tel:$m"))) } }
                    Spacer(Modifier.height(6.dp))
                    OutlineButton("Navigate to ${if (a.status == "IN_PROGRESS") "destination" else "pickup"}") {
                        val p = if (a.status == "IN_PROGRESS") a.dropoff else a.pickup
                        runCatching { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("google.navigation:q=${p.lat},${p.lng}"))) } }
                }
                when (a.status) {
                    "DRIVER_ASSIGNED" -> {
                        PrimaryButton("I've arrived at pickup", loading = busy) { withFix { lat, lng -> app.backend.riderTripArrived(a.id, lat, lng) } }
                        TextButton({ handBack = a.id }) { Text("I can't do this trip", color = Selo.Mute) }
                    }
                    "DRIVER_ARRIVED" -> SeloCard {
                        H("Check the passenger"); Sub("Show the passenger your ID QR (Safety Centre → My ID). Then ask for their 4-digit boarding PIN.")
                        PinInput(pin, { pin = it }, length = 4, reveal = true)
                        Spacer(Modifier.height(8.dp))
                        PrimaryButton("Check PIN", enabled = pin.length == 4, loading = busy) {
                            act(null) { val s = app.backend.riderTripStart(a.id, pin); pin = ""
                                app.ok(if (s == "AWAITING_PAYMENT") "PIN correct · waiting for the passenger to pay" else "Trip started") } }
                        TextButton({ handBack = a.id }) { Text("Passenger didn't come / can't do this trip", color = Selo.Mute) }
                    }
                    "AWAITING_PAYMENT" -> SeloCard {
                        StatusChip("Waiting for payment", Tone.WARN)
                        H("Don't start yet"); Sub("The passenger is paying by mobile money. Start appears here as soon as the payment is confirmed. If they don't pay in time, the booking is released.")
                        if (a.paymentStatus == "FAILED") NoteBox("The passenger's payment failed. They're trying again.", Tone.WARN)
                        TextButton({ handBack = a.id }) { Text("Can't wait / can't do this trip", color = Selo.Mute) }
                    }
                    "PAYMENT_CONFIRMED" -> SeloCard {
                        StatusChip("Payment confirmed", Tone.OK)
                        H("Start the trip"); Sub("The fare is held safely. You're paid when the passenger arrives.")
                        PrimaryButton("Start trip", loading = busy) { act("Trip started") { app.backend.riderTripStart(a.id, "") } }
                        TextButton({ handBack = a.id }) { Text("Can't do this trip (the passenger is refunded)", color = Selo.Mute) }
                    }
                    "IN_PROGRESS" -> PrimaryButton("End trip at destination", loading = busy) {
                        withFix { lat, lng -> val s = app.backend.riderTripEnd(a.id, lat, lng)
                            app.ok(if (s == "COMPLETED") "Trip complete · earnings added" else "Trip ended away from the destination. You're paid when the passenger confirms.") }
                    }
                }
            } else {
                val list = offers?.offers.orEmpty()
                if (offers == null) CircularProgressIndicator(color = Selo.Red)
                else if (list.isEmpty()) NoteBox("No passenger trips offered right now. Stay online: we offer trips to the nearest free, ID-verified drivers.", Tone.INFO)
                list.forEach { o -> SeloCard {
                    Text("${o.pickup} → ${o.dropoff}", fontWeight = FontWeight.Bold)
                    Text(listOfNotNull("${o.distanceKm} km", "${o.seats} passenger${if (o.seats == 1) "" else "s"}", o.vehicleLabel,
                        o.stops.takeIf { it.isNotEmpty() }?.let { "via ${it.joinToString(", ")}" }, o.scheduledForMs?.let { "pickup ${whenText(it)}" }).joinToString(" · "), color = Selo.Mute, fontSize = 12.sp)
                    if (o.preferences.isNotEmpty()) Text("Asked for: ${o.preferences.joinToString(", ") { it.lowercase().replace('_', ' ') }}", fontSize = 12.sp)
                    if (o.mode == "OFFERS") RiderBidBox(o, busy) { fare -> act("Offer sent · the passenger chooses") { app.backend.riderTripBid(o.id, fare) } }
                    else {
                        Text("You earn ${Fees.withCode(o.driverEarningsNgwee, o.currency)}", fontWeight = FontWeight.ExtraBold, color = Selo.GreenDark)
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            OutlineButton("Decline", Modifier.weight(1f)) { act(null) { app.backend.riderDeclineTrip(o.id) } }
                            PrimaryButton("Accept", Modifier.weight(1f), loading = busy) { act("Trip accepted · go to pickup") { app.backend.riderAcceptTrip(o.id) } }
                        }
                    }
                } }
            }
        }
    }
}

/** Offers mode (driver): offer at the passenger's price or name another within the limits; the passenger chooses. */
@Composable
private fun RiderBidBox(o: TripOffer, busy: Boolean, onBid: (Long?) -> Unit) {
    var amount by remember(o.id) { mutableStateOf("") }
    val base = o.proposedFareNgwee ?: o.standardFareNgwee ?: 0
    Text("Passenger ${if (o.proposedFareNgwee != null) "offers" else "standard fare"} ${Fees.withCode(base, o.currency)}", fontWeight = FontWeight.ExtraBold, color = Selo.GreenDark)
    o.myOfferNgwee?.let { NoteBox("You offered ${Fees.withCode(it, o.currency)}. The passenger is choosing.", Tone.OK, Icons.Outlined.CheckCircle) }
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
        SeloField("Your price (${o.currency})", amount, { amount = it.filter { c -> c.isDigit() || c == '.' }.take(8) }, Modifier.weight(1f))
        PrimaryButton(if (amount.isBlank()) "Offer ${Fees.withCode(base, o.currency)}" else "Offer", Modifier.weight(1f), loading = busy) {
            onBid(amount.toDoubleOrNull()?.let { Math.round(it * 100) }) }
    }
    Text("The platform fee and Social Fund come off the fare you agree, as on any ride.", color = Selo.Mute, fontSize = 12.sp)
}

/** Why the driver hands a trip back. Safety, breakdown, emergency and no-show don't count against them. */
@Composable
private fun HandBackDialog(onDismiss: () -> Unit, onPick: (String) -> Unit) {
    var pick by remember { mutableStateOf<String?>(null) }
    AlertDialog(onDismissRequest = onDismiss, title = { Text("Why can't you do this trip?") }, text = {
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            DRIVER_CANCEL_REASONS.forEach { (k, label) -> RadioCard(pick == k, label, null) { pick = k } }
            Text("Repeated cancellations pause new requests for a while. Safety, breakdowns, emergencies and no-shows don't count.", color = Selo.Mute, fontSize = 12.sp)
        }
    }, confirmButton = { TextButton({ pick?.let(onPick) }, enabled = pick != null) { Text("Hand back", color = Selo.Red, fontWeight = FontWeight.Bold) } },
        dismissButton = { TextButton(onDismiss) { Text("Keep the trip") } })
}

/** Icon for a ride type (bike, ordinary, comfort, luxury). */
internal fun rideIcon(id: String): androidx.compose.ui.graphics.vector.ImageVector = when {
    id.endsWith(".Motorbike") -> Icons.Outlined.TwoWheeler
    id.endsWith(".Van") -> Icons.Outlined.AirportShuttle
    else -> when (id.substringBefore('.')) {
    "bike" -> Icons.Outlined.TwoWheeler
    "comfort", "suv" -> Icons.Outlined.DirectionsCarFilled
    "luxury" -> Icons.Outlined.Star
    else -> Icons.Outlined.LocalTaxi
    }
}
