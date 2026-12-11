package selo.Nachipa01.ui.screens.trips

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import selo.Nachipa01.data.model.*
import selo.Nachipa01.domain.Fees
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.theme.Selo

private fun seatTone(s: String) = when (s) {
    "COMPLETED", "PAID", "BOARDED" -> Tone.OK; "AWAITING_PAYMENT", "DROP_PENDING", "ARRIVED" -> Tone.WARN
    "REJECTED", "EXPIRED", "CANCELLED", "NO_SHOW" -> Tone.GREY; else -> Tone.BRAND
}
private val SEAT_LIVE = setOf("REQUESTED", "ACCEPTED", "ARRIVED", "AWAITING_PAYMENT", "PAID", "BOARDED", "DROP_PENDING")

/** Passenger: find a driver already going your way, book a seat, see my seats. Nothing is charged until boarding. */
@Composable
fun CarpoolHome(onBack: () -> Unit, onOpen: (String) -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    var pickup by remember { mutableStateOf<Place?>(null) }
    var dropoff by remember { mutableStateOf<Place?>(null) }
    var seats by remember { mutableStateOf(1) }
    var hits by remember { mutableStateOf<List<CarpoolHit>?>(null) }
    var mine by remember { mutableStateOf<CarpoolMine?>(null) }
    var busy by remember { mutableStateOf(false) }
    var err by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(Unit) { mine = runCatching { app.backend.carpoolMine() }.getOrNull() }
    LaunchedEffect(pickup, dropoff, seats) { hits = null; err = null
        if (pickup != null && dropoff != null) { busy = true
            runCatching { app.backend.carpoolSearch(pickup!!, dropoff!!, seats) }.onSuccess { hits = it }.onFailure { err = it.message }; busy = false } }
    Column(Modifier.fillMaxSize().background(Selo.Surface)) {
        SeloHeader("Carpool", "Share a ride with a driver already going your way", onBack = onBack)
        Column(Modifier.verticalScrollable().padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            NoteBox("Each passenger pays only for their own seat, by mobile money once the driver has picked them up and checked their PIN. " +
                "Your fare is held safely and goes to the driver only when you're dropped off.", Tone.INFO, Icons.Outlined.VerifiedUser)
            mine?.seats.orEmpty().filter { it.status in SEAT_LIVE }.forEach { r -> SeloCard(Modifier.clickable { onOpen(r.id) }) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) { Text("${r.from} → ${r.to}", fontWeight = FontWeight.Bold); Text(whenText(r.departAtMs), color = Selo.Mute, fontSize = 12.sp) }
                    StatusChip(carpoolSeatLabel(r.status), seatTone(r.status))
                }
            } }
            SectionLabel("Find a seat")
            AddressField("Pickup", pickup, { pickup = it }, showSaved = true, icon = Icons.Outlined.TripOrigin)
            AddressField("Where to?", dropoff, { dropoff = it }, cityId = pickup?.cityId, showSaved = true)
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Seats", fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
                IconButton({ if (seats > 1) seats-- }) { Icon(Icons.Outlined.RemoveCircleOutline, "Fewer", tint = Selo.Red) }
                Text("$seats", fontWeight = FontWeight.ExtraBold, fontSize = 18.sp)
                IconButton({ if (seats < 6) seats++ }) { Icon(Icons.Outlined.AddCircleOutline, "More", tint = Selo.Red) }
            }
            if (busy) CircularProgressIndicator(color = Selo.Red)
            hits?.let { list ->
                if (list.isEmpty()) NoteBox("No journeys going your way in the next day. Try again later, or book a ride.", Tone.GREY)
                list.forEach { h -> SeloCard {
                    Text("${h.origin} → ${h.destination}", fontWeight = FontWeight.Bold)
                    Text(listOfNotNull(whenText(h.departAtMs), h.driverName, h.vehicle, h.plate, "reliability ${h.reliabilityScore}").joinToString(" · "), color = Selo.Mute, fontSize = 12.sp)
                    Text("${h.seatsLeft} seat${if (h.seatsLeft == 1) "" else "s"} left · ${Fees.withCode(h.pricePerSeatNgwee, h.currency)} a seat", fontSize = 13.sp)
                    PrimaryButton("Book ${if (seats == 1) "a seat" else "$seats seats"} · ${Fees.withCode(h.fareNgwee, h.currency)}", loading = busy) {
                        busy = true; err = null
                        scope.launch { runCatching { app.backend.carpoolBook(h.journeyId, seats, pickup!!, dropoff!!) }.onSuccess { app.ok("Request sent to ${h.driverName}"); onOpen(it) }
                            .onFailure { err = it.message }; busy = false }
                    }
                } }
            }
            ErrorText(err)
        }
    }
}

/** Passenger: one carpool booking from request to drop-off (PIN, pay at pickup, confirm arrival). */
@Composable
fun CarpoolSeatScreen(seatId: String, onBack: () -> Unit) {
    val app = LocalAppState.current
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var s by remember { mutableStateOf<CarpoolSeat?>(null) }
    var tick by remember { mutableStateOf(0) }
    var report by remember { mutableStateOf(false) }
    var text by remember { mutableStateOf("") }
    LaunchedEffect(seatId, tick) { while (true) {
        runCatching { app.backend.carpoolSeat(seatId) }.onSuccess { s = it }.onFailure { if (s == null) app.fail(it.message) }
        if (s?.status !in SEAT_LIVE) break; delay(if (s?.status == "REQUESTED" || s?.status == "ACCEPTED") 15_000 else 5_000) } }
    if (report) AlertDialog(onDismissRequest = { report = false }, title = { Text("Report a problem") }, text = { SeloField("What happened?", text, { text = it.take(800) }, singleLine = false) },
        confirmButton = { TextButton({ scope.launch { app.attempt("Reported. The driver isn't paid until it's sorted.") { app.backend.carpoolReportIssue(seatId, text) }; report = false; tick++ } },
            enabled = text.trim().length >= 5) { Text("Send", color = Selo.Red) } }, dismissButton = { TextButton({ report = false }) { Text("Cancel") } })
    Column(Modifier.fillMaxSize().background(Selo.Surface)) {
        SeloHeader("Your carpool seat", s?.let { carpoolSeatLabel(it.status) }, onBack = onBack)
        val x = s ?: run { Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = Selo.Red) }; return@Column }
        Column(Modifier.verticalScrollable().padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            SeloCard {
                StatusChip(carpoolSeatLabel(x.status), seatTone(x.status))
                KvRow("Pickup", x.pickup.label); KvRow("Drop-off", x.dropoff.label); KvRow("Leaves", whenText(x.departAtMs))
                KvRow("Seats", "${x.seats}"); KvRow("Your fare", Fees.withCode(x.fareNgwee, x.currency), strong = true)
                KvRow("Driver", listOfNotNull(x.driver.name, x.driver.vehicle, x.driver.plate).joinToString(" · "))
                x.driver.msisdn?.let { m -> OutlineButton("Call driver") { ctx.startActivity(Intent(Intent.ACTION_DIAL, Uri.parse("tel:$m"))) } }
            }
            when (x.status) {
                "REQUESTED" -> NoteBox("Waiting for the driver to confirm your seat${x.holdUntilMs?.let { " (held until ${java.text.SimpleDateFormat("HH:mm", java.util.Locale.UK).format(java.util.Date(it))})" } ?: ""}. Nothing is charged.", Tone.INFO)
                "ACCEPTED", "ARRIVED" -> {
                    if (x.status == "ARRIVED") NoteBox("Your driver is at the pickup point. Check the plate is ${x.driver.plate ?: "right"} before you get in.", Tone.WARN, Icons.Outlined.DirectionsCar)
                    x.boardingPin?.let { pin -> SeloCard {
                        Text("Boarding PIN", color = Selo.Mute, fontSize = 12.sp)
                        Text(pin, fontSize = 36.sp, fontWeight = FontWeight.Black, letterSpacing = 8.sp)
                        Sub("Give it to the driver only once you're with the right car. Then you pay for your seat on your phone.")
                    } }
                }
                "AWAITING_PAYMENT" -> CarpoolPayCard(x) { tick++ }
                "PAID" -> NoteBox("Paid · ${Fees.withCode(x.fareNgwee, x.currency)} is held safely. Get in: the driver marks you on board.", Tone.OK, Icons.Outlined.CheckCircle)
                "BOARDED" -> NoteBox("On the way. Your fare goes to the driver when you're dropped off.", Tone.INFO)
                "DROP_PENDING" -> SeloCard {
                    H("Did you arrive?"); Sub("The driver dropped you away from your destination. Confirm, or tell us what happened.")
                    PrimaryButton("Yes, I arrived", color = Selo.GreenDark) { scope.launch { app.attempt("Thanks for carpooling") { app.backend.carpoolConfirm(seatId) }; tick++ } }
                }
                "COMPLETED" -> NoteBox("Completed. Thanks for sharing the ride.", Tone.OK)
                "NO_SHOW" -> NoteBox("The driver couldn't find you at the pickup point, so the seat was released. Nothing was charged.", Tone.GREY)
                else -> if (x.escrowStatus == "REFUNDED") NoteBox("Your payment is being refunded to your mobile money.", Tone.GREY)
            }
            if (x.canCancel) OutlineButton(if (x.escrowStatus == "HELD") "Cancel seat (full refund)" else "Cancel seat (no charge)") {
                scope.launch { app.attempt("Seat cancelled") { app.backend.carpoolCancelSeat(seatId) }; tick++ } }
            if (x.status in setOf("BOARDED", "DROP_PENDING", "COMPLETED")) TextButton({ report = true }) { Text("Report a problem", color = Selo.Red) }
        }
    }
}

@Composable
private fun CarpoolPayCard(x: CarpoolSeat, onChanged: () -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    val wallets by app.backend.paymentWallets().collectAsState(emptyList())
    val own = app.session.value?.msisdn ?: ""
    var wallet by remember(x.seatId) { mutableStateOf(own) }
    var busy by remember { mutableStateOf(false) }
    SeloCard {
        H("Pay for your seat")
        Sub("The driver checked your PIN. Pay now: it's held safely and only goes to the driver when you're dropped off.")
        if (x.paymentStatus == "PENDING" && !x.canPay) NoteBox("Approve the mobile money prompt on your phone.", Tone.INFO, Icons.Outlined.PhoneAndroid)
        else {
            if (x.paymentStatus == "FAILED") NoteBox("Payment didn't go through: ${x.paymentFailure ?: "try again"}.", Tone.WARN)
            (listOf(own) + wallets).filter { it.isNotBlank() }.distinct().forEach { w -> RadioCard(wallet == w, w, if (w == own) "My number" else null) { wallet = w } }
            PrimaryButton("Pay ${Fees.withCode(x.fareNgwee, x.currency)}", enabled = wallet.isNotBlank(), loading = busy) {
                busy = true; scope.launch { app.attempt("Prompt sent. Approve it on your phone.") { app.backend.carpoolPay(x.seatId, wallet) }; busy = false; onChanged() } }
        }
    }
}

/** Driver: publish a journey (seats, price per seat within the cap), and manage it seat by seat. */
@Composable
fun RiderCarpoolScreen(onBack: () -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    var mine by remember { mutableStateOf<CarpoolMine?>(null) }
    var open by remember { mutableStateOf<String?>(null) }
    var tick by remember { mutableStateOf(0) }
    LaunchedEffect(tick) { mine = runCatching { app.backend.carpoolMine() }.getOrElse { app.fail(it.message); CarpoolMine(emptyList(), emptyList()) }
        open = mine?.journeys?.firstOrNull { it.status in setOf("OPEN", "DEPARTED") }?.id }
    Column(Modifier.fillMaxSize().background(Selo.Surface)) {
        SeloHeader("Carpool", "Share your journey · each passenger pays at pickup", onBack = onBack)
        Column(Modifier.verticalScrollable().padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            val id = open
            if (mine == null) CircularProgressIndicator(color = Selo.Red)
            else if (id != null) JourneyManager(id) { tick++ }
            else PublishJourney { tick++ }
            mine?.journeys.orEmpty().filter { it.id != id }.take(10).forEach { r -> SeloCard {
                Text("${r.from} → ${r.to}", fontWeight = FontWeight.Bold)
                Text("${whenText(r.departAtMs)} · ${r.status.lowercase()}", color = Selo.Mute, fontSize = 12.sp)
            } }
        }
    }
}

@Composable
private fun PublishJourney(onDone: () -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    var from by remember { mutableStateOf<Place?>(null) }
    var to by remember { mutableStateOf<Place?>(null) }
    var at by remember { mutableStateOf<Long?>(null) }
    var seats by remember { mutableStateOf(1) }
    var price by remember { mutableStateOf("") }
    var cap by remember { mutableStateOf<CarpoolPriceCap?>(null) }
    var busy by remember { mutableStateOf(false) }
    var err by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(from, to) { cap = null; err = null
        if (from != null && to != null) runCatching { app.backend.carpoolPriceCap(from!!, to!!) }.onSuccess { cap = it; seats = seats.coerceIn(1, it.maxSeats.coerceAtLeast(1)) }.onFailure { err = it.message } }
    SeloCard {
        H("Share a journey"); Sub("Going somewhere anyway? Offer your empty seats. Passengers along your route book a seat and pay at pickup.")
    }
    AddressField("Starting from", from, { from = it }, showSaved = true, icon = Icons.Outlined.TripOrigin)
    AddressField("Going to", to, { to = it }, cityId = from?.cityId, showSaved = true)
    SectionLabel("Leaving")
    WhenPicker(at, 15, 7) { at = it }
    val c = cap
    if (c != null) {
        c.problem?.let { NoteBox(it, Tone.WARN) }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Seats to offer", fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
            IconButton({ if (seats > 1) seats-- }) { Icon(Icons.Outlined.RemoveCircleOutline, "Fewer", tint = Selo.Red) }
            Text("$seats", fontWeight = FontWeight.ExtraBold, fontSize = 18.sp)
            IconButton({ if (seats < c.maxSeats) seats++ }) { Icon(Icons.Outlined.AddCircleOutline, "More", tint = Selo.Red) }
        }
        SeloField("Price per seat (${c.currency})", price, { price = it.filter { ch -> ch.isDigit() || ch == '.' }.take(8) }, placeholder = Fees.withCode(c.maxPriceNgwee, c.currency))
        Text("${c.distanceKm} km. At most ${Fees.withCode(c.maxPriceNgwee, c.currency)} a seat, so sharing stays cheaper than a ride. The platform fee and Social Fund come off each seat.",
            color = Selo.Mute, fontSize = 12.sp)
        val ngwee = price.toDoubleOrNull()?.let { Math.round(it * 100) } ?: c.maxPriceNgwee
        PrimaryButton("Publish journey", enabled = at != null && c.problem == null && ngwee in 1..c.maxPriceNgwee, loading = busy,
            whyDisabled = if (at == null) "Choose when you're leaving." else c.problem ?: "Price must be at most ${Fees.withCode(c.maxPriceNgwee, c.currency)}.") {
            busy = true; err = null
            scope.launch { runCatching { app.backend.carpoolPublish(from!!, to!!, at!!, seats, ngwee) }.onSuccess { app.ok("Journey published"); onDone() }.onFailure { err = it.message }; busy = false }
        }
    }
    ErrorText(err)
}

@Composable
private fun JourneyManager(journeyId: String, onChanged: () -> Unit) {
    val app = LocalAppState.current
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val locator = rememberLocator()
    var j by remember { mutableStateOf<CarpoolJourney?>(null) }
    var tick by remember { mutableStateOf(0) }
    var busy by remember { mutableStateOf(false) }
    var pins by remember { mutableStateOf(mapOf<String, String>()) }
    LaunchedEffect(journeyId, tick) { while (true) { runCatching { app.backend.carpoolJourney(journeyId) }.onSuccess { j = it }; delay(8_000) } }
    fun act(ok: String?, block: suspend () -> Unit) { busy = true; scope.launch { app.attempt(ok) { block() }; busy = false; tick++ } }
    fun atHere(ok: String?, block: suspend (Double?, Double?) -> Unit) { busy = true; locator.locate { f, _ -> scope.launch { app.attempt(ok) { block(f?.lat, f?.lng) }; busy = false; tick++ } } }
    val x = j ?: run { CircularProgressIndicator(color = Selo.Red); return }
    SeloCard {
        StatusChip(if (x.status == "OPEN") "Open for bookings" else "On the way", Tone.BRAND)
        KvRow("Route", "${x.origin.label} → ${x.destination.label}"); KvRow("Leaves", whenText(x.departAtMs))
        KvRow("Seats", "${x.seatsTotal - x.seatsLeft} of ${x.seatsTotal} booked"); KvRow("Price", "${Fees.withCode(x.pricePerSeatNgwee, x.currency)} a seat")
    }
    if (x.bookings.isEmpty()) Sub("No bookings yet. Passengers going your way can find your journey now.")
    x.bookings.forEach { b -> SeloCard {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text("${b.passengerName} · ${b.seats} seat${if (b.seats == 1) "" else "s"}", fontWeight = FontWeight.Bold)
                Text("${b.pickup.label} → ${b.dropoff.label}", color = Selo.Mute, fontSize = 12.sp)
                Text("You earn ${Fees.withCode(b.driverEarningsNgwee, x.currency)}" + if (b.released) " · paid to you" else if (b.paid) " · held" else "", fontSize = 12.sp)
            }
            StatusChip(carpoolSeatLabel(b.status), seatTone(b.status))
        }
        b.passengerMsisdn?.let { m -> TextButton({ ctx.startActivity(Intent(Intent.ACTION_DIAL, Uri.parse("tel:$m"))) }) { Text("Call ${b.passengerName}", color = Selo.Red) } }
        when (b.status) {
            "REQUESTED" -> Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlineButton("Decline", Modifier.weight(1f)) { act(null) { app.backend.carpoolDriver("respond", mapOf("seatId" to b.seatId, "accept" to false)) } }
                PrimaryButton("Accept", Modifier.weight(1f), loading = busy) { act("Seat confirmed") { app.backend.carpoolDriver("respond", mapOf("seatId" to b.seatId, "accept" to true)) } }
            }
            "ACCEPTED" -> Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlineButton("Navigate", Modifier.weight(1f)) { runCatching { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("google.navigation:q=${b.pickup.lat},${b.pickup.lng}"))) } }
                PrimaryButton("I'm at the pickup", Modifier.weight(1f), loading = busy) { atHere(null) { lat, lng -> app.backend.carpoolDriver("arrived", mapOf("seatId" to b.seatId, "lat" to lat, "lng" to lng)) } }
            }
            "ARRIVED" -> {
                Sub("Show your ID QR, then ask ${b.passengerName} for their 4-digit boarding PIN.")
                PinInput(pins[b.seatId] ?: "", { pins = pins + (b.seatId to it) }, length = 4, reveal = true)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlineButton("They didn't come", Modifier.weight(1f)) { act("Seat released") { app.backend.carpoolDriver("noShow", mapOf("seatId" to b.seatId)) } }
                    PrimaryButton("Check PIN", Modifier.weight(1f), enabled = (pins[b.seatId] ?: "").length == 4, loading = busy) {
                        act("PIN correct · waiting for their payment") { app.backend.carpoolDriver("verifyPin", mapOf("seatId" to b.seatId, "pin" to pins[b.seatId])); pins = pins - b.seatId } }
                }
            }
            "AWAITING_PAYMENT" -> NoteBox("Don't set off with ${b.passengerName} yet: they're paying for their seat.", Tone.WARN)
            "PAID" -> PrimaryButton("${b.passengerName} is on board", loading = busy) { act("On board") { app.backend.carpoolDriver("board", mapOf("seatId" to b.seatId)) } }
            "BOARDED" -> PrimaryButton("Drop off ${b.passengerName} here", loading = busy) {
                atHere(null) { lat, lng -> val r = app.backend.carpoolDriver("drop", mapOf("seatId" to b.seatId, "lat" to lat, "lng" to lng))
                    app.ok(if (r["status"] == "COMPLETED") "Dropped off · earnings added" else "Dropped away from their destination. You're paid when they confirm.") } }
        }
    } }
    val live = x.bookings.any { it.status in setOf("ACCEPTED", "ARRIVED", "AWAITING_PAYMENT", "PAID", "BOARDED") }
    if (x.status == "DEPARTED" && !live) PrimaryButton("Finish journey", color = Selo.GreenDark, loading = busy) {
        act("Journey finished") { app.backend.carpoolDriver("completeJourney", mapOf("journeyId" to journeyId)) }; onChanged() }
    if (x.status == "OPEN") TextButton({ act("Journey cancelled · passengers told and refunded") { app.backend.carpoolDriver("cancelJourney", mapOf("journeyId" to journeyId, "reason" to "PERSONAL")) }; onChanged() }) {
        Text(if (x.bookings.any { it.status in setOf("ACCEPTED", "ARRIVED") }) "Cancel journey (counts against reliability)" else "Cancel journey", color = Selo.Mute) }
}
