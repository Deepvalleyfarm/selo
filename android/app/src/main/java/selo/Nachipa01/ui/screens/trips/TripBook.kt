package selo.Nachipa01.ui.screens.trips

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import selo.Nachipa01.data.model.*
import selo.Nachipa01.domain.Fees
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.maps.*
import selo.Nachipa01.ui.theme.Selo
import com.google.android.gms.maps.model.LatLng as GLatLng

/** Route line colour on the booking map (a clear "go" green over the map). */
private val RouteGreen = Color(0xFF5CBF6A)

/**
 * Book a Ride, map first. The pickup is found from the phone's location and locked; the passenger only chooses
 * where to go. Free drivers around the pickup show on the map straight away, with the nearest one's minutes in the
 * bubble. Once the destination is set the road route is drawn, every car type shows its pickup time and fare, and
 * one tap requests the ride. "Someone else" lets the booker set any pickup and destination for another person.
 */
@Composable
fun TripBookScreen(onBack: () -> Unit, onBooked: (String) -> Unit, startAt: Place? = null, startDropoff: Place? = null) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    val ctx = LocalContext.current
    // Where I am (detected and locked) and what's around it.
    var here by remember { mutableStateOf(startAt) }
    var locating by remember { mutableStateOf(startAt == null) }
    var noFix by remember { mutableStateOf(false) }
    var nearby by remember { mutableStateOf<RideNearby?>(null) }
    // The ride.
    var forOther by remember { mutableStateOf(false) }
    var otherPickup by remember { mutableStateOf<Place?>(null) }
    var dropoff by remember { mutableStateOf(startDropoff) }
    var otherName by remember { mutableStateOf("") }
    var otherPhone by remember { mutableStateOf("") }
    var payer by remember { mutableStateOf("BOOKER") }
    val pickup = if (forOther) otherPickup else here
    var seats by remember { mutableStateOf(1) }
    var quote by remember { mutableStateOf<TripQuote?>(null) }
    var choice by remember { mutableStateOf<TripOption?>(null) }
    val wallets by app.backend.paymentWallets().collectAsState(emptyList())
    val own = app.session.value?.msisdn ?: ""
    var wallet by remember { mutableStateOf(own) }
    var share by remember { mutableStateOf(true) }
    var note by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var requesting by remember { mutableStateOf(false) }
    var err by remember { mutableStateOf<String?>(null) }
    var more by remember { mutableStateOf(false) }
    // Phase C/D options (each shown only where the country has it on).
    var opts by remember { mutableStateOf(BookingOptions()) }
    var stops by remember { mutableStateOf<List<Place?>>(emptyList()) }
    var later by remember { mutableStateOf(false) }
    var atMs by remember { mutableStateOf<Long?>(null) }
    var offersMode by remember { mutableStateOf(false) }
    var proposed by remember { mutableStateOf("") }
    var prefs by remember { mutableStateOf(setOf<String>()) }
    var account by remember { mutableStateOf<RideAccount?>(null) }
    var bizRef by remember { mutableStateOf("") }
    val g = app.guardian.value
    val verified = g?.contacts?.count { it.verified } ?: 0
    var avail by remember { mutableStateOf<RideAvailability?>(null) }
    var asking by remember { mutableStateOf(false) }
    var thanks by remember { mutableStateOf<String?>(null) }

    suspend fun locate() {
        locating = true; noFix = false
        val fix = runCatching { currentFix(ctx, 10_000) }.getOrNull()
        if (fix == null) { noFix = here == null; locating = false; return }
        here = runCatching { app.backend.reverseGeocode(fix.lat, fix.lng).copy(lat = fix.lat, lng = fix.lng) }
            .getOrElse { Place("here", "Your location", "", fix.lat, fix.lng) }
        locating = false
    }
    LaunchedEffect(Unit) {
        runCatching { app.backend.guardianStatus() }.onSuccess { app.guardian.value = it }
        if (startAt == null) locate()
    }
    // Is Book a Ride on at the pickup? Then the free drivers around it, refreshed while the passenger decides.
    LaunchedEffect(pickup?.lat, pickup?.lng) {
        thanks = null; nearby = null
        val p = pickup ?: return@LaunchedEffect
        avail = runCatching { app.backend.rideAvailability(p.lat, p.lng) }.getOrNull()
        if (avail?.hereOn == false) return@LaunchedEffect
        while (true) {
            runCatching { app.backend.rideNearby(p) }.onSuccess { n ->
                nearby = n
                // The server places the pickup in its city; keep that so the destination search stays local.
                if (n != null && !forOther && here?.cityId == null) here = here?.copy(cityId = n.pickup.cityId)
            }
            delay(30_000)
        }
    }
    val unavailable = avail?.hereOn == false
    val setStops = stops.filterNotNull()
    LaunchedEffect(pickup, dropoff, seats, unavailable, setStops) {
        quote = null; err = null
        if (pickup != null && dropoff != null && !unavailable) { busy = true
            runCatching { app.backend.tripQuote(pickup, dropoff!!, seats, setStops) }.onSuccess { q -> quote = q; opts = q.booking
                choice = q.options.firstOrNull { it.categoryId == choice?.categoryId } ?: q.options.firstOrNull() }
                .onFailure { err = it.message }
            busy = false }
    }
    val q = quote
    val bookForOther = opts.bookForOther || nearby?.bookForOther == true

    Column(Modifier.fillMaxSize().background(Selo.Surface)) {
        // ---------------------------------------------------------------- map
        Box(Modifier.weight(1f).fillMaxWidth()) {
            BookingMap(pickup, dropoff, setStops, q, choice, nearby, Modifier.fillMaxSize())
            MapRoundButton(Icons.AutoMirrored.Outlined.ArrowBack, "Back", Modifier.align(Alignment.TopStart).padding(14.dp)) { onBack() }
            if (!forOther) MapRoundButton(Icons.Outlined.MyLocation, "Find me again", Modifier.align(Alignment.BottomEnd).padding(14.dp)) { scope.launch { locate() } }
            DriversPill(nearby, locating && pickup == null, Modifier.align(Alignment.TopCenter).padding(top = 22.dp, start = 76.dp, end = 12.dp))
        }
        // ---------------------------------------------------------------- sheet
        Column(Modifier.fillMaxWidth().shadow(16.dp, RoundedCornerShape(topStart = 22.dp, topEnd = 22.dp))
            .clip(RoundedCornerShape(topStart = 22.dp, topEnd = 22.dp)).background(Color.White)
            .heightIn(max = 560.dp).verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 12.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Box(Modifier.align(Alignment.CenterHorizontally).size(40.dp, 4.dp).clip(CircleShape).background(Selo.Line))
            if (bookForOther) Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                SeloChip("For me", !forOther) { forOther = false }
                SeloChip("For someone else", forOther) { forOther = true; if (otherPickup == null) otherPickup = here }
            }
            if (!forOther) LockedPickupRow(here, locating, noFix) { scope.launch { locate() } }
            else {
                SeloField("Passenger's name", otherName, { otherName = it.take(60) })
                SeloField("Passenger's phone number", otherPhone, { otherPhone = it.filter { c -> c.isDigit() || c == '+' }.take(15) }, placeholder = "097…")
                AddressField("Their pickup point", otherPickup, { otherPickup = it }, showSaved = true, icon = Icons.Outlined.TripOrigin)
            }
            if (unavailable) { UnavailableCard(avail!!, thanks, asking, err, onAsk = {
                asking = true
                scope.launch { runCatching { app.backend.rideDemand(pickup?.lat, pickup?.lng) }.onSuccess { thanks = it }.onFailure { err = it.message }; asking = false }
            }); return@Column }
            AddressField(if (forOther) "Their destination" else "Where to?", dropoff, { dropoff = it }, cityId = pickup?.cityId, showSaved = true)
            if (q != null) TripTimeRow(q, choice?.pickupEtaMin)
            if (q == null) {
                if (busy) Row(verticalAlignment = Alignment.CenterVertically) { CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = Selo.Red); Text("  Getting prices…", color = Selo.Mute) }
                ErrorText(err)
                if (forOther) Sub("Set their pickup and destination to see the fares.")
                return@Column
            }
            q.noDriversNote?.let { NoteBox(it, Tone.WARN, Icons.Outlined.SearchOff) }
            if (q.options.isEmpty()) NoteBox("No car type takes $seats passengers here. Try fewer passengers.", Tone.WARN)
            // Car types side by side (rides are cars only, never motorbikes): picture, pickup time, car type, ride type and its own fare.
            Text("Choose your car", fontWeight = FontWeight.Bold, fontSize = 13.sp)
            Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                q.options.forEach { o -> CarTypeCard(o, q.currency, choice?.categoryId == o.categoryId, offersMode) { choice = o } }
            }
            if (forOther) {
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) { SeloChip("I pay", payer == "BOOKER") { payer = "BOOKER" }; SeloChip("They pay", payer == "PASSENGER") { payer = "PASSENGER" } }
                Sub("We text ${otherName.ifBlank { "them" }} the boarding PIN, the driver's name, car and plate, and a link to the trip.")
            }
            val travellerPays = forOther && payer == "PASSENGER"
            if (more) MoreOptions(q, choice, opts.copy(bookForOther = false), seats, { seats = it }, stops, { stops = it }, pickup?.cityId,
                later, { later = it }, atMs, { atMs = it }, offersMode, { offersMode = it }, proposed, { proposed = it }, prefs, { prefs = it },
                account, { account = it }, bizRef, { bizRef = it }, travellerPays, own, wallets, wallet, { wallet = it },
                g?.on == true, verified, share, { share = it }, g?.contacts?.size ?: 0, note, { note = it })
            val missing = when {
                forOther && (otherName.isBlank() || otherPhone.length < 9) -> "Add the passenger's name and phone number."
                later && atMs == null -> "Choose when you want to be picked up."
                stops.any { it == null } -> "Set each stop, or remove it."
                account?.requireReference == true && bizRef.isBlank() -> "Add the booking reference for ${account?.name}."
                else -> null
            }
            ErrorText(err)
            if (missing != null && (forOther || more)) Sub(missing)
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                IconButton({ more = !more }, Modifier.size(48.dp).clip(RoundedCornerShape(14.dp)).background(Selo.Surface)) {
                    Icon(if (travellerPays) Icons.Outlined.PhoneAndroid else Icons.Outlined.Payments, "Payment and options", tint = Selo.GreenDark)
                }
                Button({
                    val c = choice ?: return@Button
                    requesting = true; err = null
                    val extras = TripExtras(forOtherName = otherName.trim().takeIf { forOther }, forOtherMsisdn = otherPhone.trim().takeIf { forOther }, payer = if (forOther) payer else "BOOKER",
                        scheduledForMs = atMs.takeIf { later }, mode = if (offersMode && !later) "OFFERS" else "AUTO",
                        proposedFareNgwee = proposed.toDoubleOrNull()?.let { Math.round(it * 100) }.takeIf { offersMode && !later }, preferences = prefs.toList(), stops = setStops,
                        orgId = account?.orgId, businessRef = bizRef.trim().takeIf { account != null })
                    scope.launch { runCatching { app.backend.tripRequest(pickup!!, dropoff!!, seats, c.categoryId, c.fareNgwee, if (travellerPays) "" else wallet, share && verified > 0, note, extras) }
                        .onSuccess { onBooked(it) }.onFailure { err = it.message; if (it.message?.contains("fare is now") == true) quote = null }; requesting = false }
                }, enabled = choice != null && missing == null && !requesting, modifier = Modifier.weight(1f).heightIn(min = 54.dp).testTag("requestRide"),
                    shape = RoundedCornerShape(16.dp), colors = ButtonDefaults.buttonColors(containerColor = Selo.Red)) {
                    if (requesting) CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp, color = Color.White)
                    else Text(when { later -> "Schedule"; offersMode -> "Ask for offers"; else -> "Request" }, fontSize = 18.sp, fontWeight = FontWeight.Bold)
                }
                IconButton({ more = !more }, Modifier.size(48.dp).clip(RoundedCornerShape(14.dp)).background(Selo.Surface)) {
                    Icon(Icons.Outlined.Tune, "More options", tint = Selo.Ink)
                }
            }
            Sub(if (later) "Nothing is charged now. You can cancel free until a driver is on the way."
                else "Nothing is charged now. You pay by mobile money when your driver has arrived and checked the PIN.")
        }
    }
}

/** Estimated trip time and arrival: "Trip about 33 min · 6.2 km · arrive about 14:52" (driver's way to you included). */
@Composable
private fun TripTimeRow(q: TripQuote, pickupEtaMin: Int?) {
    val arrive = remember(q.etaMin, pickupEtaMin) {
        java.text.SimpleDateFormat("HH:mm", java.util.Locale.getDefault()).format(java.util.Date(System.currentTimeMillis() + ((pickupEtaMin ?: 0) + q.etaMin) * 60_000L))
    }
    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).background(Color(0xFFE8F6EC)).padding(horizontal = 12.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(Icons.Outlined.Schedule, null, tint = RouteGreen, modifier = Modifier.size(20.dp))
        Spacer(Modifier.width(8.dp))
        Column(Modifier.weight(1f)) {
            Text("Trip about ${q.etaMin} min · ${fmtKm(q.distanceKm)}${if (q.approximate) " (estimated)" else ""}", fontWeight = FontWeight.Bold, color = Color(0xFF1E6B35))
            Text("Arrive about $arrive" + if (pickupEtaMin != null) " · driver $pickupEtaMin min away" else "", color = Selo.Mute, fontSize = 12.sp)
        }
    }
}

/** Middle point along a route (by distance), for the trip-time label. */
internal fun midpoint(pts: List<GLatLng>): GLatLng {
    if (pts.size < 2) return pts.first()
    fun d(a: GLatLng, b: GLatLng) = Math.hypot(a.latitude - b.latitude, (a.longitude - b.longitude) * Math.cos(Math.toRadians(a.latitude)))
    val total = pts.zipWithNext().sumOf { (a, b) -> d(a, b) }
    var left = total / 2
    for ((a, b) in pts.zipWithNext()) { val s = d(a, b); if (s >= left && s > 0) { val f = left / s; return GLatLng(a.latitude + (b.latitude - a.latitude) * f, a.longitude + (b.longitude - a.longitude) * f) }; left -= s }
    return pts.last()
}

/** The booking map: pickup and destination rings, the green road route with the trip time, free drivers as cars, and the minutes bubble. */
@Composable
private fun BookingMap(pickup: Place?, dropoff: Place?, stops: List<Place>, q: TripQuote?, choice: TripOption?, nearby: RideNearby?, modifier: Modifier) {
    val pick = pickup?.let { GLatLng(it.lat, it.lng) }
    val drop = dropoff?.let { GLatLng(it.lat, it.lng) }
    val drivers = q?.nearbyDrivers?.takeIf { it.isNotEmpty() } ?: nearby?.drivers.orEmpty()
    val eta = choice?.pickupEtaMin ?: nearby?.nearestEtaMin
    val path = q?.path.orEmpty().map { GLatLng(it.lat, it.lng) }
    val pins = buildList {
        drivers.forEachIndexed { i, d -> add(MapPin("car$i", GLatLng(d.lat, d.lng), PinKind.CAR, title = "${d.vehicle ?: "Driver"} · ${fmtKm(d.distanceKm)} away · ~${d.etaMin} min")) }
        pick?.let { add(MapPin("pickup", it, PinKind.RING, title = "Pickup · ${pickup.label}")) }
        stops.forEachIndexed { i, s -> add(MapPin("stop$i", GLatLng(s.lat, s.lng), PinKind.RING, title = s.label)) }
        drop?.let { add(MapPin("dropoff", it, PinKind.RING, title = dropoff.label)) }
        if (pick != null && eta != null) add(MapPin("eta", pick, PinKind.ETA, label = "$eta"))
        // Estimated trip time on the route, half way along it.
        val route = if (path.size >= 2) path else if (pick != null && drop != null) listOf(pick) + stops.map { GLatLng(it.lat, it.lng) } + drop else emptyList()
        if (q != null && route.size >= 2) add(MapPin("trip", midpoint(route), PinKind.TRIP, label = "${q.etaMin} min|${fmtKm(q.distanceKm)}", title = "Trip about ${q.etaMin} min"))
    }
    // A green route from the pickup to the destination (with a white edge so it stands out on any map): the road route
    // when the server has it, else the straight legs through the stops.
    val routePts = when {
        path.size >= 2 -> path
        pick != null && drop != null -> listOf(pick) + stops.map { GLatLng(it.lat, it.lng) } + drop
        else -> emptyList()
    }
    val lines = if (routePts.size >= 2) listOf(MapLine("route-edge", routePts, Color.White.toArgb(), 10f), MapLine("route", routePts, RouteGreen.toArgb(), 6f)) else emptyList()
    val camera: MapCamera? = when {
        pick != null && drop != null -> MapCamera.Fit((listOf(pick, drop) + path).distinct(), "route-${pickup.lat},${pickup.lng}-${dropoff.lat},${dropoff.lng}-${path.size > 2}", 70)
        pick != null && drivers.isNotEmpty() -> MapCamera.Fit(listOf(pick) + drivers.take(4).map { GLatLng(it.lat, it.lng) }, "near-${pickup.lat},${pickup.lng}", 90)
        pick != null -> MapCamera.Center(pick, 15.5f, "here-${pickup.lat},${pickup.lng}")
        else -> null
    }
    SeloMap(MapScene(pins, lines, camera), modifier) {
        Box(modifier.background(Color(0xFFE9EEE6)), contentAlignment = Alignment.Center) { Text("Map", color = Selo.Mute) }
    }
}

@Composable
private fun MapRoundButton(icon: androidx.compose.ui.graphics.vector.ImageVector, label: String, modifier: Modifier, onClick: () -> Unit) {
    Box(modifier.size(52.dp).shadow(6.dp, CircleShape).clip(CircleShape).background(Color.White).clickable(onClick = onClick), contentAlignment = Alignment.Center) {
        Icon(icon, label, tint = Selo.Ink, modifier = Modifier.size(26.dp))
    }
}

/** "4 drivers nearby" over the map, so the passenger sees cars are around before choosing anything. */
@Composable
private fun DriversPill(n: RideNearby?, locating: Boolean, modifier: Modifier) {
    val text = when {
        locating -> "Finding your location…"
        n == null -> return
        n.available == 0 -> "No drivers free nearby right now"
        else -> "${n.available} driver${if (n.available == 1) "" else "s"} nearby${n.nearestEtaMin?.let { " · nearest $it min" } ?: ""}"
    }
    Row(modifier.shadow(4.dp, RoundedCornerShape(50)).clip(RoundedCornerShape(50)).background(Color.White).padding(horizontal = 14.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Icon(if (locating) Icons.Outlined.MyLocation else Icons.Outlined.LocalTaxi, null, tint = Selo.Red, modifier = Modifier.size(16.dp))
        Spacer(Modifier.width(6.dp)); Text(text, fontWeight = FontWeight.SemiBold, fontSize = 13.sp)
    }
}

/** The pickup is where the phone is: shown, not typed. Only "find me again" if it's wrong. */
@Composable
private fun LockedPickupRow(here: Place?, locating: Boolean, noFix: Boolean, onRetry: () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(vertical = 6.dp).testTag("lockedPickup"), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(18.dp).border(4.dp, Selo.Red, CircleShape))
        Spacer(Modifier.width(14.dp))
        Column(Modifier.weight(1f)) {
            Text(when { here != null -> here.label.ifBlank { here.address }; locating -> "Finding where you are…"; else -> "We couldn't find your location" },
                fontSize = 18.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(when { here != null -> "Pickup · your current location"; noFix -> "Turn on location, then tap to try again"; else -> "Pickup" }, color = Selo.Mute, fontSize = 12.sp)
        }
        if (locating) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = Selo.Red)
        else if (here != null) Icon(Icons.Outlined.Lock, "Pickup locked to your location", tint = Selo.Mute, modifier = Modifier.size(18.dp))
        else TextButton(onRetry) { Text("Try again", color = Selo.Red) }
    }
    HorizontalDivider(color = Selo.Line)
}

/** One car type: pickup time chip, name and fare. */
@Composable
private fun CarTypeCard(o: TripOption, currency: String, selected: Boolean, offers: Boolean, onClick: () -> Unit) {
    Column(Modifier.width(156.dp).clip(RoundedCornerShape(16.dp)).background(if (selected) Selo.Surface else Color.White)
        .border(if (selected) 2.dp else 1.dp, if (selected) Selo.Red else Selo.Line, RoundedCornerShape(16.dp)).clickable(onClick = onClick).padding(12.dp)
        .testTag("car-${o.categoryId}").semantics(mergeDescendants = true) {}) {
        Box(Modifier.fillMaxWidth()) {
            CarArt(o.vehicle, o.tier, Modifier.align(Alignment.CenterStart).size(104.dp, 46.dp))
            Text(o.pickupEtaMin?.let { "$it min" } ?: "no driver near", fontSize = 11.sp, fontWeight = FontWeight.SemiBold,
                color = if (o.pickupEtaMin != null) Selo.Ink else Selo.Mute,
                modifier = Modifier.align(Alignment.TopEnd).clip(RoundedCornerShape(6.dp)).background(Color.White).border(1.dp, Selo.Line, RoundedCornerShape(6.dp)).padding(horizontal = 5.dp, vertical = 1.dp))
        }
        Spacer(Modifier.height(4.dp))
        Row(verticalAlignment = Alignment.Bottom) {
            Text(carTypeName(o.vehicle), fontWeight = FontWeight.ExtraBold, fontSize = 15.sp, maxLines = 1)
            Text("  ${tierName(o.tier)}", color = Selo.Mute, fontSize = 12.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        Text(if (offers) "from ${Fees.withCode(o.fareNgwee, currency)}" else Fees.withCode(o.fareNgwee, currency), fontSize = 18.sp, fontWeight = FontWeight.ExtraBold)
        Text("${o.seats} seat${if (o.seats == 1) "" else "s"}" + (o.vehicleHint.takeIf { it.isNotBlank() }?.let { " · $it" } ?: ""),
            color = Selo.Mute, fontSize = 11.sp, maxLines = 2, overflow = TextOverflow.Ellipsis)
        o.driversAvailable?.takeIf { it > 0 }?.let { Text("$it nearby", color = Selo.GreenDark, fontSize = 11.sp, fontWeight = FontWeight.SemiBold) }
        o.pickupKm?.takeIf { it > 0 }?.let { Text("Includes the driver's ${"%.1f".format(it)} km to you", color = Selo.Mute, fontSize = 11.sp, maxLines = 2) }
    }
}

internal fun carTypeName(v: String) = when (v) { "Car" -> "Car"; "SUV" -> "SUV"; "Van" -> "Minivan"; "" -> "Any car"; else -> v }
internal fun tierName(t: String) = when (t) { "ordinary" -> "Ordinary"; "comfort" -> "Comfort"; "luxury" -> "Luxury"; else -> t.replaceFirstChar { it.uppercase() } }

/** Side view of the car type (saloon, SUV or minivan), painted by ride type: silver Ordinary, grey Comfort, black Luxury. */
@Composable
internal fun CarArt(vehicle: String, tier: String, modifier: Modifier = Modifier) {
    val body = when (tier) { "luxury" -> Color(0xFF1F2328); "comfort" -> Color(0xFF59606B); else -> Color(0xFFD5DADF) }
    val glass = Color(0xFF9FC3DC)
    Canvas(modifier.semantics { contentDescription = "${carTypeName(vehicle)}, ${tierName(tier)}" }) {
        val w = size.width; val h = size.height
        val wheelR = h * 0.16f; val ground = h - wheelR * 0.2f
        // Shadow on the road.
        drawOval(Color(0x22000000), topLeft = Offset(w * 0.06f, ground - h * 0.06f), size = Size(w * 0.88f, h * 0.12f))
        val (roofTop, cabinFront, cabinBack, bodyTop) = when (vehicle) {
            "Van" -> listOf(h * 0.08f, w * 0.78f, w * 0.06f, h * 0.42f)
            "SUV" -> listOf(h * 0.12f, w * 0.68f, w * 0.10f, h * 0.44f)
            else -> listOf(h * 0.22f, w * 0.60f, w * 0.34f, h * 0.48f)
        }
        val bottom = ground - wheelR * 0.9f
        // Lower body.
        drawRoundRect(body, topLeft = Offset(w * 0.04f, bodyTop), size = Size(w * 0.92f, bottom - bodyTop), cornerRadius = CornerRadius(h * 0.12f))
        // Cabin: sloped windscreen at the front (right), roof, rear.
        val cabin = Path().apply {
            moveTo(cabinBack - w * (when (vehicle) { "Van" -> 0f; "SUV" -> 0.06f; else -> 0.14f }), bodyTop + 1f)
            lineTo(cabinBack, roofTop)
            lineTo(cabinFront, roofTop)
            lineTo(cabinFront + w * (if (vehicle == "Van") 0.12f else 0.14f), bodyTop + 1f)
            close()
        }
        drawPath(cabin, body)
        // Windows.
        val inset = h * 0.07f
        val win = Path().apply {
            moveTo(cabinBack + inset * 0.4f, bodyTop - inset * 0.2f)
            lineTo(cabinBack + inset * 0.6f, roofTop + inset)
            lineTo(cabinFront - inset * 0.2f, roofTop + inset)
            lineTo(cabinFront + w * 0.10f, bodyTop - inset * 0.2f)
            close()
        }
        drawPath(win, glass)
        val pillar = (cabinBack + cabinFront) / 2f + w * 0.03f
        drawLine(body, Offset(pillar, roofTop + inset), Offset(pillar, bodyTop), strokeWidth = w * 0.025f)
        // Lights and wheels.
        drawRoundRect(Color(0xFFFFD166), topLeft = Offset(w * 0.90f, bodyTop + h * 0.06f), size = Size(w * 0.05f, h * 0.07f), cornerRadius = CornerRadius(3f))
        drawRoundRect(Color(0xFFE04F4F), topLeft = Offset(w * 0.05f, bodyTop + h * 0.06f), size = Size(w * 0.035f, h * 0.08f), cornerRadius = CornerRadius(3f))
        listOf(w * 0.24f, w * 0.76f).forEach { x ->
            drawCircle(Color(0xFF1B1B1B), wheelR, Offset(x, ground - wheelR))
            drawCircle(Color(0xFFB9BEC4), wheelR * 0.45f, Offset(x, ground - wheelR))
        }
    }
}

@Composable
private fun UnavailableCard(a: RideAvailability, thanks: String?, asking: Boolean, err: String?, onAsk: () -> Unit) {
    val app = LocalAppState.current
    Row(verticalAlignment = Alignment.CenterVertically) {
        Icon(Icons.Outlined.DoNotDisturbOn, null, tint = Selo.AmberDark); Spacer(Modifier.width(10.dp))
        Text("Book a Ride isn't available in ${a.areaLabel}", fontWeight = FontWeight.ExtraBold)
    }
    Sub("You can't book a ride from here yet. Tell us you want it: we count every request to decide where rides start next.")
    when {
        thanks != null -> NoteBox(thanks, Tone.OK, Icons.Outlined.CheckCircle)
        a.asked -> NoteBox("You've already asked for rides in ${a.areaLabel}. Thank you.", Tone.OK, Icons.Outlined.CheckCircle)
        else -> PrimaryButton("Tell us you want rides here", loading = asking) { onAsk() }
    }
    OutlineButton("Send a parcel instead") { app.navRequest.value = "parcelSend" }
    ErrorText(err)
}

/** Everything that isn't needed for a normal ride: passengers, stops, when, offers, preferences, account, payment, Guardian, note. */
@Composable
private fun MoreOptions(
    q: TripQuote, choice: TripOption?, o: BookingOptions, seats: Int, setSeats: (Int) -> Unit, stops: List<Place?>, setStops: (List<Place?>) -> Unit, cityId: String?,
    later: Boolean, setLater: (Boolean) -> Unit, atMs: Long?, setAt: (Long?) -> Unit, offersMode: Boolean, setOffers: (Boolean) -> Unit, proposed: String, setProposed: (String) -> Unit,
    prefs: Set<String>, setPrefs: (Set<String>) -> Unit, account: RideAccount?, setAccount: (RideAccount?) -> Unit, ref: String, setRef: (String) -> Unit,
    travellerPays: Boolean, own: String, wallets: List<String>, wallet: String, setWallet: (String) -> Unit,
    guardianOn: Boolean, verified: Int, share: Boolean, setShare: (Boolean) -> Unit, contacts: Int, note: String, setNote: (String) -> Unit,
) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text("Passengers", fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
        IconButton({ if (seats > 1) setSeats(seats - 1) }) { Icon(Icons.Outlined.RemoveCircleOutline, "Fewer", tint = Selo.Red) }
        Text("$seats", fontWeight = FontWeight.ExtraBold, fontSize = 18.sp)
        IconButton({ if (seats < 14) setSeats(seats + 1) }) { Icon(Icons.Outlined.AddCircleOutline, "More", tint = Selo.Red) }
    }
    stops.forEachIndexed { i, st -> Row(verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.weight(1f)) { AddressField("Stop ${i + 1} on the way", st, { v -> setStops(stops.toMutableList().also { l -> l[i] = v }) }, cityId = cityId, showSaved = true) }
        IconButton({ setStops(stops.filterIndexed { j, _ -> j != i }) }) { Icon(Icons.Outlined.Close, "Remove stop", tint = Selo.Mute) }
    } }
    if (o.maxStops > stops.size) TextButton({ setStops(stops + listOf(null)) }) { Text("+ Add a stop on the way", color = Selo.Red) }
    BookingOptionsCard(o, q.currency, choice?.fareNgwee ?: 0, false, {}, "", {}, "", {}, "BOOKER", {},
        later, setLater, atMs, setAt, offersMode, setOffers, proposed, setProposed, prefs, setPrefs, account, setAccount, ref, setRef)
    if (!travellerPays) {
        SectionLabel("Mobile money to pay with at pickup")
        (listOf(own) + wallets).filter { it.isNotBlank() }.distinct().forEach { w -> RadioCard(wallet == w, w, if (w == own) "My number" else null) { setWallet(w) } }
    }
    if (guardianOn) {
        if (verified > 0) CheckRow(share, setShare, "Text my $verified trusted contact${if (verified == 1) "" else "s"} a live trip link when the trip starts")
        else GuardianSetupRow(contacts)
    }
    SeloField("Note for the driver (optional)", note, { setNote(it.take(200)) }, placeholder = "e.g. gate colour, which entrance")
}
