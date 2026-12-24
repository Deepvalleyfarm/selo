package selo.Nachipa01.ui.screens.buyer

import android.app.Activity
import android.content.Intent
import android.view.WindowManager
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Check
import androidx.compose.material.icons.filled.Star
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import selo.Nachipa01.data.model.*
import selo.Nachipa01.domain.Cities
import selo.Nachipa01.domain.Fees
import selo.Nachipa01.domain.Validation
import selo.Nachipa01.push.DeliveryCodeStore
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.payments.PaymentMethodPicker
import selo.Nachipa01.ui.payments.rememberPaymentChoice
import selo.Nachipa01.ui.theme.Selo
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

private fun k(n: Long) = Fees.formatK(n)

/* =================================================================== list */

/** Parcels I sent and parcels coming to me. */
@Composable
fun ParcelsHome(onBack: () -> Unit, onSend: () -> Unit, onOpen: (String) -> Unit) {
    val app = LocalAppState.current
    val parcels by app.backend.myParcels().collectAsState(emptyList())
    Column(Modifier.fillMaxSize()) {
        SeloHeader("SeloExpress parcels", "Same-city delivery · up to 30 kg", onBack = onBack)
        FormColumn {
            PrimaryButton("Send a parcel", onClick = onSend)
            NoteBox("The receiver gets a 5-digit delivery code when the rider arrives. The rider is paid only after they enter it.", Tone.OK, Icons.Outlined.Shield)
            val incoming = parcels.filter { !it.iAmSender }
            if (incoming.isNotEmpty()) { SectionLabel("Coming to you"); incoming.forEach { ParcelRow(it) { onOpen(it.id) } } }
            SectionLabel("Sent by you")
            val sent = parcels.filter { it.iAmSender }
            if (sent.isEmpty()) Sub("No parcels yet.")
            sent.forEach { ParcelRow(it) { onOpen(it.id) } }
        }
    }
}

@Composable
private fun ParcelRow(p: Parcel, onClick: () -> Unit) {
    val code = DeliveryCodeStore.codes.collectAsState().value.any { it.orderId == p.id }
    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(Color.White).clickable(onClick = onClick).padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(40.dp).background(Selo.RedTint, CircleShape), contentAlignment = Alignment.Center) { Icon(Icons.Outlined.Inventory2, null, tint = Selo.Red) }
        Column(Modifier.weight(1f).padding(start = 12.dp)) {
            Text(if (p.iAmSender) "To ${p.receiverName}" else "From ${p.senderName}", fontWeight = FontWeight.Bold)
            Text("${p.id} · ${p.pickup.neighbourhood ?: p.pickup.short} → ${p.dropoff.neighbourhood ?: p.dropoff.short}", color = Selo.Mute, fontSize = 12.sp, maxLines = 1)
        }
        StatusChip(if (code && !p.iAmSender) "Code ready" else p.status.label, when (p.status) {
            ParcelStatus.DELIVERED, ParcelStatus.COMPLETED -> Tone.OK; ParcelStatus.AWAITING_DELIVERY_CODE -> Tone.WARN
            ParcelStatus.CANCELLED, ParcelStatus.DELIVERY_FAILED -> Tone.GREY; ParcelStatus.DISPUTED -> Tone.BRAND; else -> Tone.INFO })
    }
}

/* =================================================================== send (§4) */

/** Step 1 parcel details → step 2 receiver → step 3 price & pay. Same-city only; ≤ 30 kg (by vehicle); fees from the server. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun SendParcelScreen(onBack: () -> Unit, onBooked: (String) -> Unit, initialStep: Int = 1) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    var step by rememberSaveable { mutableIntStateOf(initialStep) }
    var pickup by remember { mutableStateOf<Place?>(null) }
    var dropoff by remember { mutableStateOf<Place?>(null) }
    var weight by rememberSaveable { mutableStateOf("") }
    // Small parcel (motorbike) or larger cargo (light van, truck, larger truck). Parcels never go by bicycle, car, SUV or pickup.
    var cargo by rememberSaveable { mutableStateOf(false) }
    var desc by rememberSaveable { mutableStateOf("") }
    var category by rememberSaveable { mutableStateOf("") }
    var notes by rememberSaveable { mutableStateOf("") }
    var rName by rememberSaveable { mutableStateOf("") }
    var rPhone by rememberSaveable { mutableStateOf("") }
    var instructions by rememberSaveable { mutableStateOf("") }
    // Exact points: house / shop / stand number, road and landmark at both ends, so the rider finds the door.
    var pUnit by rememberSaveable { mutableStateOf("") }; var pRoad by rememberSaveable { mutableStateOf("") }; var pMark by rememberSaveable { mutableStateOf("") }
    var dUnit by rememberSaveable { mutableStateOf("") }; var dRoad by rememberSaveable { mutableStateOf("") }; var dMark by rememberSaveable { mutableStateOf("") }
    var insured by rememberSaveable { mutableStateOf(false) }
    var declared by rememberSaveable { mutableStateOf("") }
    var schedule by rememberSaveable { mutableStateOf(false) }
    var scheduleDay by rememberSaveable { mutableIntStateOf(0) }
    var scheduleHour by rememberSaveable { mutableIntStateOf(10) }
    var quote by remember { mutableStateOf<ParcelQuoteResult?>(null) }
    var busy by remember { mutableStateOf(false) }
    // The sender's current position is always located: it pre-fills "From" (changeable to any other pickup point,
    // e.g. when booking for someone elsewhere) and gives "distance from you" for the delivery point.
    var myPos by remember { mutableStateOf(LastFix.fresh()) }
    var locating by remember { mutableStateOf(false) }
    val locator = rememberLocator()
    // The pickup follows the sender's GPS until they choose a different point themselves.
    var pickupAuto by remember { mutableStateOf(true) }
    LaunchedEffect(Unit) {
        if (pickup != null && !pickupAuto) return@LaunchedEffect
        locating = true
        locator.locate { at, problem ->
            locating = false
            if (at == null) { app.info(problem ?: "Couldn't find you — choose the pickup point."); return@locate }
            myPos = at.at
            scope.launch { runCatching { app.backend.reverseGeocode(at.lat, at.lng).copy(lat = at.lat, lng = at.lng) }.onSuccess { p ->
                if (pickupAuto && p.inServiceArea) { pickup = p; selo.Nachipa01.data.maps.RecentPlaces.remember(p)
                    app.ok("Pickup set to your current location${at.accuracyM?.let { " (±${it.toInt()} m)" } ?: ""}") } } }
        }
    }
    var error by remember { mutableStateOf<String?>(null) }
    val choice = rememberPaymentChoice(app.session.value?.msisdn)
    // Inter-town: another city is allowed only on a route SeloNaChipa runs between two hubs (none until switched on).
    var routes by remember { mutableStateOf<List<IntertownRoute>>(emptyList()) }
    LaunchedEffect(Unit) { runCatching { app.backend.intertownRoutes() }.onSuccess { routes = it } }
    var hubCollect by rememberSaveable { mutableStateOf(false) }
    val crossCity = if (pickup != null && dropoff != null) Cities.sameCityProblem(pickup!!.lat, pickup!!.lng, dropoff!!.lat, dropoff!!.lng) else null
    val route = if (crossCity != null) routes.firstOrNull { it.fromCityId == pickup?.cityId && it.toCityId == dropoff?.cityId } else null
    val sameCity = if (route != null) null else crossCity?.let { if (routes.isNotEmpty()) "$it Inter-town delivery runs only on these routes: ${routes.joinToString { r -> "${r.fromCity} → ${r.toCity}" }}." else it }
    val toCity = if (routes.isEmpty()) pickup?.cityId else null
    val suggested = remember(desc) { suggestCategory(desc) }
    LaunchedEffect(Unit) { if (pickup == null) app.backend.savedAddresses().collect { l -> if (pickup == null && myPos == null) pickup = l.firstOrNull { it.isDefault }?.place; return@collect } }
    var notifyReceiver by remember { mutableStateOf(false) }
    var useRewards by remember { mutableStateOf(false) }
    var smsCoupon by remember { mutableStateOf<String?>(null) }
    var vehicle by rememberSaveable { mutableStateOf<String?>(null) }
    var body by rememberSaveable { mutableStateOf("OPEN") } // cargo body: normal, container or refrigerated
    LaunchedEffect(weight) { vehicle = null }
    var pricedVehicle by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(step, pickup, dropoff, insured, declared, notifyReceiver, smsCoupon, route, hubCollect, vehicle) {
        if (step != 3) return@LaunchedEffect
        // Changing only the transport keeps the current breakdown on screen (with that option's price) while it re-prices.
        if (vehicle == null || quote?.vehicleOptions?.none { it.id == vehicle } != false) quote = null
        error = null
        val a = pickup ?: return@LaunchedEffect; val b = dropoff ?: return@LaunchedEffect
        busy = true
        val dv = ((declared.toDoubleOrNull() ?: 0.0) * 100).toLong()
        runCatching { if (route != null) app.backend.intertownQuote(route.routeId, if (hubCollect) "hub_collect" else "door", a, b, weight, insured, dv)
            else app.backend.parcelQuote(a, b, insured, dv, notifyReceiver, smsCoupon, weight, vehicle) }.onSuccess { quote = it; pricedVehicle = it.vehicleCategory }.onFailure { error = it.message }
        busy = false
    }

    Column(Modifier.fillMaxSize()) {
        SeloHeader("Send a parcel", "Step $step of 3 · ${listOf("Parcel details", "Receiver", "Price & payment")[step - 1]}", onBack = { if (step > 1) step -= 1 else onBack() }, steps = step to 3)
        FormColumn {
            when (step) {
                1 -> {
                    if (locating && pickup == null) Row(verticalAlignment = Alignment.CenterVertically) {
                        CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = Selo.Red); Text("  Finding your current location…", color = Selo.Mute, fontSize = 13.sp) }
                    // Route card: From (your GPS by default — tap to change) → To, ride-hailing style.
                    SendFromPlaces(pickup?.id, onPick = { p -> pickupAuto = false; pickup = p; pUnit = p.unit ?: ""; pRoad = p.road ?: ""; pMark = p.landmark ?: "" })
                    RouteAddressCard(pickup, dropoff, onFrom = { pickupAuto = false; pickup = it }, onTo = { dropoff = it },
                        fromHint = "Pickup point", toHint = "Where should it go?", toCityId = toCity, problem = sameCity)
                    if (route != null) IntertownChoice(route, hubCollect) { hubCollect = it }
                    Text("What are you sending?", fontWeight = FontWeight.Bold, fontSize = 13.sp)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        SizeTile("Small parcel", "Up to 30 kg · motorbike (heavier by van)", Icons.Outlined.Inventory2, !cargo, Modifier.weight(1f)) { if (cargo) { cargo = false; weight = "" } }
                        SizeTile("Larger cargo", "30 kg to 8 t · light van or truck", Icons.Outlined.LocalShipping, cargo, Modifier.weight(1f)) { if (!cargo) { cargo = true; weight = "" } }
                    }
                    Text("Weight", fontWeight = FontWeight.Bold, fontSize = 13.sp)
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        (if (cargo) CARGO_BANDS else WEIGHT_BANDS).forEach { w -> SeloChip(w, weight == w) { weight = w } }
                    }
                    Text(when {
                        cargo -> "You'll choose the vehicle (light van, truck or larger truck) on the price screen. Bigger vehicles cost more."
                        else -> "Small parcels go by motorbike; one too heavy for a motorbike goes by van. Parcels go by motorbike, van or truck only."
                    }, color = Selo.Mute, fontSize = 12.sp)
                    SeloField("What's inside? (max 200)", desc, { desc = it.take(200) }, singleLine = false, placeholder = "e.g. Signed contract in an envelope")
                    Text("Category", fontWeight = FontWeight.Bold, fontSize = 13.sp)
                    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                        PARCEL_CATEGORIES.forEach { c -> SeloChip(if (c == suggested && category.isEmpty() && desc.isNotBlank()) "$c · suggested" else c, (category.ifEmpty { if (desc.isNotBlank()) suggested else "" }) == c) { category = c } }
                    }
                    SeloField("Handling notes (optional)", notes, { notes = it.take(200) }, placeholder = "e.g. Keep upright, fragile")
                }
                2 -> {
                    SeloField("Receiver's full name", rName, { rName = it.take(60) })
                    val m = selo.Nachipa01.domain.Dialing.localNumber(rPhone, selo.Nachipa01.domain.Cities.options.countryCode)
                    SeloField("Receiver's phone", rPhone, { rPhone = it.take(16) }, keyboard = KeyboardType.Phone, placeholder = "097 123 4567",
                        error = if (rPhone.length >= 10 && m == null) (if (selo.Nachipa01.domain.Cities.options.home) "Enter an Airtel, MTN or Zamtel number (+260)." else "Enter a mobile number from your country.") else null)
                    RouteAddressCard(pickup, dropoff, onFrom = { pickupAuto = false; pickup = it }, onTo = { dropoff = it }, toCityId = toCity, problem = sameCity)
                    val d = dropoff; val me = myPos
                    if (d != null && me != null) Text("≈ %.1f km from where you are now · the fee uses the road distance From → To".format(
                        selo.Nachipa01.domain.route.Geo.km(selo.Nachipa01.domain.route.LatLng(me.first, me.second), selo.Nachipa01.domain.route.LatLng(d.lat, d.lng))),
                        color = Selo.Mute, fontSize = 12.sp)
                    LaunchedEffect(pickup) { pickup?.let { if (pRoad.isBlank()) pRoad = selo.Nachipa01.ui.screens.seller.roadFromAddress(it.address); if (pMark.isBlank()) pMark = it.landmark ?: "" } }
                    LaunchedEffect(dropoff) { dropoff?.let { dRoad = selo.Nachipa01.ui.screens.seller.roadFromAddress(it.address).ifBlank { dRoad }; if (dMark.isBlank()) dMark = it.landmark ?: "" } }
                    Text("Exact collection point", fontWeight = FontWeight.Bold, fontSize = 13.sp)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        SeloField("House / shop / stand no.", pUnit, { pUnit = it.take(30) }, Modifier.weight(1f), placeholder = "e.g. Stand 14")
                        SeloField("Road", pRoad, { pRoad = it.take(80) }, Modifier.weight(1.2f), placeholder = "e.g. Burma Road") }
                    SeloField("Landmark near the collection point", pMark, { pMark = it.take(80) }, placeholder = "e.g. Opposite Shoprite")
                    Text("Exact delivery point", fontWeight = FontWeight.Bold, fontSize = 13.sp)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        SeloField("House / plot / shop no.", dUnit, { dUnit = it.take(30) }, Modifier.weight(1f), placeholder = "e.g. Plot 9")
                        SeloField("Road", dRoad, { dRoad = it.take(80) }, Modifier.weight(1.2f), placeholder = "e.g. Alick Nkhata Rd") }
                    SeloField("Landmark near the delivery point", dMark, { dMark = it.take(80) }, placeholder = "e.g. Blue gate next to the clinic")
                    Text("Riders see these with the pin on their map, so they don't get lost.", color = Selo.Mute, fontSize = 12.sp)
                    SeloField("Delivery instructions (optional)", instructions, { instructions = it.take(300) }, placeholder = "e.g. Blue gate, call on arrival")
                    NoteBox(if (route != null && hubCollect) "The receiver gets a 5-digit collection code by SMS when the parcel reaches ${route.toHub}. They show it at the counter to collect."
                        else "The receiver will get a 5-digit delivery code. They must give it to the rider to complete delivery.", Tone.WARN, Icons.Outlined.Pin)
                }
                else -> {
                    SeloCard {
                        KvRow("Pickup", pickup?.short ?: ""); KvRow("Delivery", dropoff?.short ?: ""); KvRow("To", "$rName · ${Validation.maskMsisdn(selo.Nachipa01.domain.Dialing.localNumber(rPhone, selo.Nachipa01.domain.Cities.options.countryCode) ?: rPhone)}")
                        KvRow("Parcel", "$weight · ${category.ifEmpty { suggested }}")
                    }
                    SwitchRow("Insure this parcel", insured, { insured = it }, sub = "2% of the declared value (up to K5,000), minimum K5")
                    if (insured) SeloField("Declared value (K)", declared, { declared = it.filter { c -> c.isDigit() || c == '.' }.take(8) }, keyboard = KeyboardType.Decimal)
                    SwitchRow("Schedule for later", schedule, { schedule = it }, sub = "Up to 7 days ahead. We find a rider 30 minutes before.")
                    if (schedule) Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
                        val days = (0..6).map { d -> SimpleDateFormat("EEE d", Locale.UK).format(Date(System.currentTimeMillis() + d * 86_400_000L)) }
                        var open by remember { mutableStateOf(false) }; var openH by remember { mutableStateOf(false) }
                        Box { OutlinedButton({ open = true }) { Text(if (scheduleDay == 0) "Today" else days[scheduleDay]) }
                            DropdownMenu(open, { open = false }) { days.forEachIndexed { i, d -> DropdownMenuItem({ Text(if (i == 0) "Today" else d) }, { scheduleDay = i; open = false }) } } }
                        Box { OutlinedButton({ openH = true }) { Text("%02d:00".format(scheduleHour)) }
                            DropdownMenu(openH, { openH = false }) { (7..20).forEach { h -> DropdownMenuItem({ Text("%02d:00".format(h)) }, { scheduleHour = h; openH = false }) } } }
                    }
                    when {
                        busy && quote == null -> Row(verticalAlignment = Alignment.CenterVertically) { CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = Selo.Red); Text("  Getting the price…", color = Selo.Mute) }
                        quote != null -> {
                            val q = quote!!
                            val sel = vehicle ?: q.vehicleCategory
                            val repricing = busy && sel != pricedVehicle
                            if (route == null && q.vehicleOptions.size > 1) {
                                Text(if (q.size == "cargo") "Mode of transport" else "Delivery method: motorbike or bicycle", fontWeight = FontWeight.Bold, fontSize = 13.sp)
                                Text(if (q.size == "cargo") "Pick the vehicle for your cargo. The price updates as you choose."
                                    else "Choose how your parcel travels. Only a rider with that vehicle takes it. The price updates as you choose.", color = Selo.Mute, fontSize = 12.sp)
                                val cheapest = q.vehicleOptions.minOf { it.deliveryNgwee }
                                q.vehicleOptions.forEach { o ->
                                    val diff = o.deliveryNgwee - cheapest
                                    RadioCard(sel == o.id, o.label, listOf(transportHint(o.id), "Delivery ${k(o.deliveryNgwee)}" + if (diff > 0) " (+${k(diff)})" else " · lowest").filter { it.isNotBlank() }.joinToString(" · "),
                                        badge = if (o.deliveryNgwee == cheapest) "Cheapest" else null, icon = vehicleIcon(o.id)) { if (o.id != sel) vehicle = o.id }
                                }
                            } else if (route == null && q.vehicleLabel != null) KvRow("Mode of transport", q.vehicleLabel)
                            if (route == null && q.size == "cargo") {
                                Text("Vehicle body", fontWeight = FontWeight.Bold, fontSize = 13.sp)
                                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                    listOf("OPEN" to "Normal", "CONTAINER" to "Container", "REFRIGERATED" to "Refrigerated").forEach { (k, l) -> SeloChip(l, body == k) { body = k } }
                                }
                                Text("Only vans and trucks with this body, and big enough for your load's tonnage, are offered the job.", color = Selo.Mute, fontSize = 12.sp)
                            }
                            val opt = q.vehicleOptions.firstOrNull { it.id == sel }
                            val deliveryShown = if (repricing && opt != null) opt.deliveryNgwee else q.deliveryNgwee
                            val totalShown = q.totalNgwee - q.deliveryNgwee + deliveryShown
                            Column(Modifier.fillMaxWidth().background(Color.White, RoundedCornerShape(14.dp)).border(1.dp, Selo.Line, RoundedCornerShape(14.dp)).padding(14.dp)) {
                                if (route != null) KvRow("Inter-town", "${q.cityName} · about ${(q.etaMin + 59) / 60} h")
                                else KvRow("Distance", "${if (q.approximate) "≈ " else ""}${"%.1f".format(q.distanceKm)} km · about ${q.etaMin} min")
                                if (route == null) q.pickupKm?.takeIf { it > 0 }?.let { KvRow("Rider to pickup", "${"%.1f".format(it)} km (included)") }
                                if (repricing) Text("Updating price…", color = Selo.Mute, fontSize = 12.sp)
                                KvRow("Delivery Fee" + (opt?.label?.let { " · $it" } ?: q.vehicleLabel?.let { " · $it" } ?: ""), k(deliveryShown))
                                if (!repricing) {
                                    if (q.heavyNgwee > 0) KvRow("   incl. weight charge", k(q.heavyNgwee))
                                    q.surcharges.forEach { (l, n) -> KvRow("   incl. $l", k(n)) }
                                }
                                KvRow("Service Fee", k(q.serviceNgwee))
                                if (q.insuranceNgwee > 0) KvRow("Insurance", k(q.insuranceNgwee))
                                if (q.pickupSmsFeeNgwee > 0) KvRow("Pickup SMS to receiver", k(q.pickupSmsFeeNgwee))
                                if (q.smsCouponDiscountNgwee > 0) KvRow("SMS coupon", "−" + k(q.smsCouponDiscountNgwee))
                                HorizontalDivider(color = Selo.Line, modifier = Modifier.padding(vertical = 6.dp))
                                KvRow("Total", k(totalShown), strong = true, valueColor = Selo.Red)
                                if (q.approximate) Text("Distance is approximate because live routing isn't available right now.", color = Selo.AmberDark, fontSize = 11.5.sp)
                            }
                            if (route == null) PickupSmsOption("Text the receiver when it's picked up", "SMS with the rider's name and arrival time", q.pickupSmsPriceNgwee,
                                notifyReceiver, { notifyReceiver = it }, smsCoupon, { smsCoupon = it }, q.smsCouponProblem, q.smsCouponDiscountNgwee)
                            if (route == null) GrowthRewardsOption("parcel", q.totalNgwee, useRewards, { useRewards = it })
                            PaymentMethodPicker(choice)
                        }
                    }
                }
            }
            ErrorText(error)
            val stepProblem = when (step) {
                1 -> when { pickup == null -> "Choose the pickup address."; pickup?.inServiceArea != true -> "The pickup address is outside the cities we serve."
                    dropoff == null -> "Choose where the parcel should go."; dropoff?.inServiceArea != true -> "The delivery address is outside the cities we serve."; sameCity != null -> sameCity
                    weight.isEmpty() -> "Choose the parcel weight."; desc.trim().length < 3 -> "Say what's inside (at least 3 characters)."; else -> null }
                2 -> when { rName.trim().length < 2 -> "Enter the receiver's name."; selo.Nachipa01.domain.Dialing.localNumber(rPhone, selo.Nachipa01.domain.Cities.options.countryCode) == null -> (if (selo.Nachipa01.domain.Cities.options.home) "Enter the receiver's Airtel, MTN or Zamtel number." else "Enter the receiver's mobile number.")
                    dropoff == null -> "Choose the delivery address."; dropoff?.inServiceArea != true -> "The delivery address is outside the cities we serve."; sameCity != null -> sameCity; else -> null }
                else -> when { quote == null -> "Working out the price…"; choice.msisdn == null -> "Choose or enter a number to pay with."
                    insured && (declared.toDoubleOrNull() ?: 0.0) <= 0 -> "Enter the parcel's value for insurance."; else -> null }
            }
            val canNext = when (step) {
                1 -> pickup?.inServiceArea == true && dropoff?.inServiceArea == true && sameCity == null && weight.isNotEmpty() && desc.trim().length >= 3
                2 -> rName.trim().length >= 2 && selo.Nachipa01.domain.Dialing.localNumber(rPhone, selo.Nachipa01.domain.Cities.options.countryCode) != null && dropoff?.inServiceArea == true && sameCity == null
                else -> quote != null && !busy && choice.msisdn != null && (!insured || (declared.toDoubleOrNull() ?: 0.0) > 0)
            }
            if (step == 3 && quote?.payAtPickup == true) NoteBox("Nothing is charged now. When the rider collects your parcel and you give them the Pickup PIN, approve the ${k(quote!!.totalNgwee)} mobile money prompt to start the delivery. If no rider is free, you pay nothing.", Tone.OK)
            PrimaryButton(if (step < 3) "Next" else if (quote?.payAtPickup == true) "Book · pay ${k(quote!!.totalNgwee)} at pickup" else "Pay Now ${quote?.let { k(it.totalNgwee) } ?: ""}", whyDisabled = stepProblem ?: "Fill in the details above first.", enabled = canNext, loading = busy && step == 3 && quote != null,
                color = if (step == 3) Selo.Green else Selo.Red) {
                if (step < 3) { step++; return@PrimaryButton }
                busy = true; error = null
                val cal = java.util.Calendar.getInstance().apply { add(java.util.Calendar.DAY_OF_YEAR, scheduleDay); set(java.util.Calendar.HOUR_OF_DAY, scheduleHour); set(java.util.Calendar.MINUTE, 0) }
                scope.launch {
                    runCatching { app.backend.createParcel(NewParcel(pickup!!.copy(unit = pUnit.trim().ifBlank { null }, road = pRoad.trim().ifBlank { null }, landmark = pMark.trim().ifBlank { pickup!!.landmark }),
                        dropoff!!.copy(unit = dUnit.trim().ifBlank { null }, road = dRoad.trim().ifBlank { null }, landmark = dMark.trim().ifBlank { dropoff!!.landmark }), weight, desc.trim(), category.ifEmpty { suggested }, notes, rName.trim(), rPhone, instructions,
                        insured, ((declared.toDoubleOrNull() ?: 0.0) * 100).toLong(), choice.msisdn!!, if (schedule) cal.timeInMillis.takeIf { it > System.currentTimeMillis() + 30 * 60_000 } else null,
                        notifyReceiverOnPickup = notifyReceiver || (smsCoupon != null && quote?.smsCouponProblem == null), smsCouponCode = smsCoupon?.takeIf { quote?.smsCouponProblem == null },
                        intertownRouteId = route?.routeId, intertownMode = if (hubCollect) "hub_collect" else "door", useGrowthCredits = useRewards && route == null,
                        vehicleCategory = quote?.vehicleCategory?.takeIf { route == null }, expectedDeliveryNgwee = quote?.deliveryNgwee?.takeIf { route == null },
                        bodyType = body.takeIf { quote?.size == "cargo" })) }
                        .onSuccess(onBooked).onFailure { error = it.message ?: "We couldn't start the payment. Try again." }
                    busy = false
                }
            }
        }
    }
}

/**
 * "Send from": the places this person has pinned — a seller's shop, a restaurant branch, a business site, their own
 * pinned spot, saved addresses — plus pinning the exact spot now (GPS, then confirm the pin on the street map).
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun SendFromPlaces(selectedId: String?, onPick: (Place) -> Unit) {
    val app = LocalAppState.current
    val ctx = androidx.compose.ui.platform.LocalContext.current
    val scope = rememberCoroutineScope()
    var places by remember { mutableStateOf<List<Pair<String, Place>>>(emptyList()) }
    val saved by app.backend.savedAddresses().collectAsState(emptyList())
    LaunchedEffect(Unit) {
        val local = selo.Nachipa01.ui.screens.seller.StoreLocation.shopPlace(ctx, app.session.value?.uid)?.let { listOf("shop" to it) }.orEmpty()
        places = runCatching { app.backend.myPinnedPlaces() }.getOrDefault(emptyList()).ifEmpty { local }
    }
    val locator = selo.Nachipa01.ui.components.rememberLocator()
    var locating by remember { mutableStateOf(false) }
    var picker by remember { mutableStateOf<Place?>(null) }
    var justPinned by remember { mutableStateOf<Place?>(null) }
    val icon = { k: String -> when (k) { "shop" -> "🏪"; "branch" -> "🍽"; "site" -> "🏢"; else -> "🏠" } }
    Text("Send from", fontWeight = FontWeight.Bold, fontSize = 13.sp)
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        places.forEach { (k, p) -> SeloChip("${icon(k)} ${p.label}", selectedId == p.id) { onPick(p) } }
        saved.filter { s -> places.none { it.second.id == s.id } }.take(4).forEach { a -> SeloChip("📌 ${a.nickname}", selectedId == a.place.id) { onPick(a.place) } }
        SeloChip(if (locating) "Getting an exact fix…" else "📍 Pin my exact spot", false) {
            if (locating) return@SeloChip
            locating = true
            locator.locate { at, problem ->
                locating = false
                if (at == null) { app.info(problem ?: "Couldn't find your location."); return@locate }
                scope.launch { picker = runCatching { app.backend.reverseGeocode(at.lat, at.lng).copy(lat = at.lat, lng = at.lng) }.getOrElse {
                    val c = selo.Nachipa01.domain.Cities.cityOf(at.lat, at.lng)
                    Place("pin", "Pinned spot", "%.5f, %.5f".format(at.lat, at.lng), at.lat, at.lng, c?.id, c?.name, selo.Nachipa01.domain.Cities.nearestNeighbourhood(at.lat, at.lng), c != null) } }
            }
        }
    }
    picker?.let { start -> selo.Nachipa01.ui.components.MapPicker(start, start.cityId, onDismiss = { picker = null },
        note = "Move the map so the pin is exactly where the rider should collect the parcel.", onConfirm = { p -> picker = null; onPick(p); justPinned = p }) }
    justPinned?.let { p ->
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Save this spot for next time?", fontSize = 12.sp, color = Selo.Mute, modifier = Modifier.weight(1f))
            TextButton({ scope.launch { runCatching { app.backend.saveMyAddress("My pinned spot", p, makeDefault = true) }
                .onSuccess { app.ok("Saved. It's under Send from next time.") }.onFailure { app.info(it.message ?: "Couldn't save it.") }; justPinned = null } }) { Text("Save", color = Selo.Red, fontWeight = FontWeight.Bold) }
        }
    }
}

/** Inter-town option: door delivery by a rider from the destination hub, or the receiver collects at that hub. */
@Composable
private fun IntertownChoice(r: IntertownRoute, hubCollect: Boolean, onChange: (Boolean) -> Unit) {
    NoteBox("Inter-town: a rider takes it to ${r.fromHub}, it travels to ${r.toHub} (about ${r.transitHours.toInt()} h${if (r.schedule.isNotBlank()) ", departures ${r.schedule}" else ""}), then " +
        (if (hubCollect) "the receiver collects it there." else "a rider delivers it."), Tone.INFO, Icons.Outlined.Pin)
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        SeloChip("Deliver to the door", !hubCollect) { onChange(false) }
        SeloChip("Receiver collects at ${r.toHub}", hubCollect) { onChange(true) }
    }
}

private fun suggestCategory(d: String): String { val s = d.lowercase()
    return when { Regex("\\b(letter|envelope|card)\\b").containsMatchIn(s) -> "Letter"; Regex("\\b(document|contract|certificate|passport|form|file|papers?)\\b").containsMatchIn(s) -> "Document"
        Regex("\\b(shirt|dress|chitenge|clothe?s?|shoes?|jacket|fabric|suit)\\b").containsMatchIn(s) -> "Clothing"; Regex("\\b(food|pizza|chicken|nshima|meal|lunch|cake|burger|snack)\\b").containsMatchIn(s) -> "Food"
        Regex("\\b(sample|swatch|specimen|tester)\\b").containsMatchIn(s) -> "Sample"; else -> "Other" } }

/* =================================================================== detail + tracking (§5, §13) */

@Composable
fun ParcelDetailScreen(id: String, onBack: () -> Unit, onOpenCode: (String) -> Unit) {
    val app = LocalAppState.current
    val ctx = LocalContext.current
    val p by remember(id) { app.backend.parcel(id) }.collectAsState(null)
    val pin by remember(id) { app.backend.parcelPickupPin(id) }.collectAsState(null)
    val codes by DeliveryCodeStore.codes.collectAsState()
    val scope = rememberCoroutineScope()
    var sheet by remember { mutableStateOf<String?>(null) }
    var cancelling by remember { mutableStateOf(false) }
    var msg by remember { mutableStateOf<String?>(null) }
    val x = p ?: return Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = Selo.Red) }
    val myCode = codes.firstOrNull { it.orderId == x.id }
    Column(Modifier.fillMaxSize()) {
        SeloHeader("Parcel ${x.id}", x.status.label, onBack = onBack, trailing = {
            if (x.trackingUrl != null) IconButton({ ctx.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).apply { type = "text/plain"
                putExtra(Intent.EXTRA_TEXT, "Track parcel ${x.id}: ${x.trackingUrl}") }, "Share tracking link")) }) { Icon(Icons.Outlined.Share, "Share tracking link", tint = Color.White) } })
        FormColumn {
            msg?.let { NoteBox(it, Tone.OK) }
            // status-specific banner
            when (x.status) {
                ParcelStatus.PENDING_PAYMENT -> if (x.paymentStatus == "FAILED") {
                    NoteBox(x.paymentFailure ?: "Payment didn't go through.", Tone.BRAND)
                    val choice = rememberPaymentChoice(app.session.value?.msisdn, startWithOther = true)
                    PaymentMethodPicker(choice, "Try again with", exclude = x.walletMsisdn)
                    PrimaryButton("Pay ${k(x.totalNgwee)}", whyDisabled = "Choose or enter an Airtel, MTN or Zamtel number to pay with.", enabled = choice.msisdn != null) { scope.launch { runCatching { app.backend.retryParcelPayment(x.id, choice.msisdn!!) }.onFailure { msg = it.message } } }
                } else NoteBox("Approve the mobile money prompt on your phone to pay ${k(x.totalNgwee)}.", Tone.WARN)
                ParcelStatus.AWAITING_RIDER, ParcelStatus.RIDER_ASSIGNED -> if (x.iAmSender && x.payLater)
                    NoteBox("Nothing charged yet. You'll pay ${k(x.totalNgwee)} when the rider collects the parcel.", Tone.OK)
                ParcelStatus.AWAITING_PAYMENT -> if (x.iAmSender) {
                    val mins = x.payDueByMs?.let { ((it - System.currentTimeMillis()) / 60_000).coerceAtLeast(0) }
                    if (x.paymentStatus == "FAILED") {
                        NoteBox((x.paymentFailure ?: "Payment didn't go through.") + " The rider is waiting with your parcel.", Tone.BRAND)
                        val choice = rememberPaymentChoice(app.session.value?.msisdn, startWithOther = true)
                        PaymentMethodPicker(choice, "Try again with", exclude = x.walletMsisdn)
                        PrimaryButton("Pay ${k(x.totalNgwee)} · start delivery", whyDisabled = "Choose or enter a mobile money number to pay with.", enabled = choice.msisdn != null) { scope.launch { runCatching { app.backend.retryParcelPayment(x.id, choice.msisdn!!) }.onFailure { msg = it.message } } }
                    } else NoteBox("The rider has your parcel. Approve the ${k(x.totalNgwee)} mobile money prompt on your phone to start the delivery${mins?.let { " (within about $it min, or the job is cancelled and the rider returns it)" } ?: ""}.", Tone.WARN)
                } else NoteBox("The rider has collected the parcel. The delivery starts once the sender's payment is confirmed.", Tone.INFO)
                ParcelStatus.AWAITING_DELIVERY_CODE -> if (!x.iAmSender) {
                    Column(Modifier.fillMaxWidth().background(Selo.Red, RoundedCornerShape(16.dp)).clickable { onOpenCode(x.id) }.padding(16.dp)) {
                        Text("Your rider has arrived", color = Color.White, fontWeight = FontWeight.ExtraBold, fontSize = 18.sp)
                        Text(if (myCode != null) "Tap to open your delivery code. Only give it to the rider once the parcel is in your hands." else "Your code was sent by SMS to ${Validation.maskMsisdn(x.receiverMsisdn)}.",
                            color = Color.White, fontSize = 13.sp)
                        if (myCode != null) Text("Open delivery code ›", color = Color.White, fontWeight = FontWeight.ExtraBold, modifier = Modifier.padding(top = 8.dp))
                    }
                } else NoteBox("Rider arrived, waiting for receiver code. ${x.receiverName} was sent a 5-digit code${x.codeChannel?.let { " by ${it.replace("+", " and ")}" } ?: ""}.", Tone.WARN, Icons.Outlined.Pin)
                ParcelStatus.DELIVERY_FAILED -> NoteBox("Delivery failed. ${if (x.returnStatus == "HOLD_AT_HUB") "It's being held at the hub." else "The rider will return it to you."} Support will contact you about any refund.", Tone.BRAND)
                else -> {}
            }
            if (x.unavailableDeadline != null && x.status == ParcelStatus.AWAITING_DELIVERY_CODE && x.iAmSender && x.unavailableResponse != "cancel") UnavailableActions(x)
            // pickup PIN (sender only), visually distinct from the delivery code
            if (x.iAmSender && pin != null && x.status in listOf(ParcelStatus.AWAITING_RIDER, ParcelStatus.RIDER_ASSIGNED)) {
                Row(Modifier.fillMaxWidth().background(Selo.TealTint, RoundedCornerShape(14.dp)).border(1.5.dp, Selo.Teal, RoundedCornerShape(14.dp)).padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Outlined.Inventory2, null, tint = Selo.Teal)
                    Column(Modifier.padding(start = 12.dp).weight(1f)) {
                        Text("PICKUP PIN", color = Selo.Teal, fontSize = 11.sp, fontWeight = FontWeight.ExtraBold)
                        Text("Read it to the rider when they collect. This is not the delivery code.", fontSize = 12.sp, color = Selo.Mute)
                    }
                    Text(pin!!, fontFamily = FontFamily.Monospace, fontWeight = FontWeight.ExtraBold, fontSize = 28.sp, letterSpacing = 4.sp, color = Selo.Teal)
                }
            }
            if (x.status.active && x.status != ParcelStatus.PENDING_PAYMENT) selo.Nachipa01.ui.maps.LiveTrackingMap(
                selo.Nachipa01.domain.route.LatLng(x.pickup.lat, x.pickup.lng), selo.Nachipa01.domain.route.LatLng(x.dropoff.lat, x.dropoff.lng),
                x.riderLat?.let { selo.Nachipa01.domain.route.LatLng(it, x.riderLng ?: 0.0) }, x.trackingPolyline, x.navEtaMinutes ?: x.etaMin, 170.dp)
            if (x.riderName != null && x.status.active) SeloCard {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(42.dp).background(Selo.Red, CircleShape), contentAlignment = Alignment.Center) { Text(x.riderName.split(" ").mapNotNull { it.firstOrNull() }.take(2).joinToString(""), color = Color.White, fontWeight = FontWeight.ExtraBold) }
                    Column(Modifier.padding(start = 10.dp).weight(1f)) { Text(x.riderName, fontWeight = FontWeight.Bold); Text("Plate ${x.riderPlate ?: "—"} · ETA about ${x.etaMin} min", color = Selo.Mute, fontSize = 12.sp) }
                }
                if (x.riderLat != null) Text("Live location updates every 30 seconds.", color = Selo.Mute, fontSize = 12.sp, modifier = Modifier.padding(top = 6.dp))
            }
            SeloCard {
                KvRow("From", x.pickup.short); KvRow("To", "${x.dropoff.short} · ${x.receiverName}")
                KvRow("Parcel", "${x.weightBand} · ${x.category}"); if (x.description.isNotBlank()) Sub(x.description)
                HorizontalDivider(color = Selo.Line, modifier = Modifier.padding(vertical = 6.dp))
                KvRow("Delivery Fee", k(x.deliveryNgwee)); KvRow("Service Fee", k(x.serviceNgwee)); if (x.insuranceNgwee > 0) KvRow("Insurance", k(x.insuranceNgwee))
                if (x.pickupSmsNgwee > 0) KvRow("Pickup SMS to receiver", k(x.pickupSmsNgwee)); if (x.smsCouponDiscountNgwee > 0) KvRow("SMS coupon", "−" + k(x.smsCouponDiscountNgwee))
                KvRow("Total", k(x.totalNgwee), strong = true, valueColor = Selo.Red)
            }
            Timeline(x)
            // actions
            if (x.iAmSender && (x.status in listOf(ParcelStatus.PENDING_PAYMENT, ParcelStatus.AWAITING_RIDER) || (x.payLater && x.status == ParcelStatus.RIDER_ASSIGNED))) OutlineButton("Cancel parcel") { sheet = "cancel" }
            if (x.iAmSender && x.status in listOf(ParcelStatus.PENDING_PAYMENT, ParcelStatus.AWAITING_RIDER, ParcelStatus.RIDER_ASSIGNED)) OutlineButton("Change receiver's number") { sheet = "receiver" }
            if (x.iAmSender && x.paymentStatus == "PAID") OutlineButton("Payment receipt") { app.navRequest.value = "receipt/${x.id}" }
            if (x.status == ParcelStatus.DELIVERED && !x.iAmSender) PrimaryButton("Confirm receipt", color = Selo.Green) { scope.launch { runCatching { app.backend.confirmReceipt("parcel", x.id) }.onSuccess { msg = "Thanks! Delivery confirmed." } } }
            if (x.status in listOf(ParcelStatus.DELIVERED, ParcelStatus.COMPLETED)) OutlineButton("Rate the rider") { sheet = "rate" }
            if (x.status in listOf(ParcelStatus.DELIVERED, ParcelStatus.COMPLETED, ParcelStatus.DELIVERY_FAILED, ParcelStatus.IN_TRANSIT, ParcelStatus.AWAITING_DELIVERY_CODE)) OutlineButton("Report an issue") { sheet = "issue" }
        }
    }
    when (sheet) {
        "cancel" -> AlertDialog({ sheet = null }, title = { Text("Cancel this parcel?") }, text = { Text(if (x.payLater) "Nothing has been charged, so there's nothing to refund." else if (x.status == ParcelStatus.AWAITING_RIDER) "You'll get a full refund of ${k(x.totalNgwee)} to your wallet." else "Nothing has been charged yet.") },
            confirmButton = { TextButton({ if (cancelling) return@TextButton; cancelling = true
                scope.launch { runCatching { app.backend.cancelParcel(x.id) }.onSuccess { r -> msg = if (r > 0) "Cancelled. ${k(r)} is on its way back to you." else "Cancelled." }.onFailure { msg = it.message }; sheet = null; cancelling = false } },
                enabled = !cancelling) { Text(if (cancelling) "Cancelling…" else "Cancel parcel", color = Selo.Red) } },
            dismissButton = { TextButton({ sheet = null }) { Text("Keep it") } }, containerColor = Color.White)
        "receiver" -> ReceiverDialog(x, { sheet = null }) { m -> msg = m; sheet = null }
        "rate" -> RateDialog("parcel", x.id, x.riderName ?: "the rider", { sheet = null }) { msg = "Thanks for rating."; sheet = null }
        "issue" -> IssueDialog("parcel", x.id, { sheet = null }) { ref -> msg = "Issue $ref reported. Support replies within 24 hours."; sheet = null }
    }
}

@Composable
private fun Timeline(x: Parcel) {
    val order = if (x.payAt == "PICKUP") listOf(ParcelStatus.AWAITING_RIDER, ParcelStatus.RIDER_ASSIGNED, ParcelStatus.AWAITING_PAYMENT, ParcelStatus.IN_TRANSIT, ParcelStatus.AWAITING_DELIVERY_CODE, ParcelStatus.DELIVERED)
        else listOf(ParcelStatus.PENDING_PAYMENT, ParcelStatus.AWAITING_RIDER, ParcelStatus.RIDER_ASSIGNED, ParcelStatus.IN_TRANSIT, ParcelStatus.AWAITING_DELIVERY_CODE, ParcelStatus.DELIVERED)
    val reached = x.timeline.associate { it.event to it.at }
    val labels = mapOf(ParcelStatus.PENDING_PAYMENT to "Booked", ParcelStatus.AWAITING_RIDER to (if (x.payAt == "PICKUP") "Booked · finding a rider" else "Paid · finding a rider"), ParcelStatus.RIDER_ASSIGNED to "Rider assigned",
        ParcelStatus.AWAITING_PAYMENT to "Collected · payment requested", ParcelStatus.IN_TRANSIT to if (x.payAt == "PICKUP") "Paid · on the way" else "Picked up", ParcelStatus.AWAITING_DELIVERY_CODE to "Rider arrived · code sent", ParcelStatus.DELIVERED to "Delivered (code verified)")
    SeloCard {
        order.forEach { s ->
            val at = reached[s.name]; val done = at != null
            Row(Modifier.padding(vertical = 5.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(20.dp).background(if (done) Selo.Green else Selo.Line, CircleShape), contentAlignment = Alignment.Center) { if (done) Icon(Icons.Filled.Check, null, tint = Color.White, modifier = Modifier.size(12.dp)) }
                Text(labels[s] ?: s.label, Modifier.padding(start = 10.dp).weight(1f), fontWeight = FontWeight.SemiBold, color = if (done) Selo.Ink else Selo.Mute)
                Text(at?.let { SimpleDateFormat("HH:mm", Locale.UK).format(Date(it)) } ?: "", color = Selo.Mute, fontSize = 12.sp)
            }
        }
    }
}

/** §9.5: the receiver isn't answering — the sender chooses within the response window. */
@Composable
private fun UnavailableActions(x: Parcel) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    var alt by remember { mutableStateOf(false) }
    var name by remember { mutableStateOf("") }; var phone by remember { mutableStateOf("") }
    var done by remember { mutableStateOf<String?>(null) }
    val left = ((x.unavailableDeadline!! - System.currentTimeMillis()) / 60_000).coerceAtLeast(0)
    Column(Modifier.fillMaxWidth().background(Selo.AmberTint, RoundedCornerShape(14.dp)).border(1.dp, Selo.Amber, RoundedCornerShape(14.dp)).padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Text("The receiver isn't answering", fontWeight = FontWeight.ExtraBold)
        Text("Choose within $left min, or the delivery will be marked failed.", fontSize = 13.sp)
        done?.let { Text(it, color = Selo.GreenDark, fontWeight = FontWeight.Bold) }
        if (alt) {
            SeloField("Other contact's name", name, { name = it.take(60) }); SeloField("Their phone", phone, { phone = it.take(16) }, keyboard = KeyboardType.Phone)
            PrimaryButton("Send them a code", whyDisabled = "Enter a valid Airtel, MTN or Zamtel number.", enabled = selo.Nachipa01.domain.Dialing.localNumber(phone, selo.Nachipa01.domain.Cities.options.countryCode) != null) { scope.launch { runCatching { app.backend.respondUnavailable("parcel", x.id, "alt_contact", name, phone) }.onSuccess { done = "The rider will send a new code to $name."; alt = false }.onFailure { done = it.message } } }
        } else Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedButton({ alt = true }, Modifier.weight(1f)) { Text("Other contact", color = Selo.Red, fontSize = 12.sp) }
            OutlinedButton({ scope.launch { runCatching { app.backend.respondUnavailable("parcel", x.id, "wait") }.onSuccess { done = "The rider will wait a little longer." }.onFailure { done = it.message } } }, Modifier.weight(1f)) { Text("Ask to wait", color = Selo.Red, fontSize = 12.sp) }
            OutlinedButton({ scope.launch { runCatching { app.backend.respondUnavailable("parcel", x.id, "cancel") }.onSuccess { done = "Delivery cancelled. The parcel comes back to you." } } }, Modifier.weight(1f)) { Text("Cancel", color = Selo.Red, fontSize = 12.sp) }
        }
    }
}

@Composable
private fun ReceiverDialog(x: Parcel, onDismiss: () -> Unit, onDone: (String) -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    var name by remember { mutableStateOf(x.receiverName) }; var phone by remember { mutableStateOf(x.receiverMsisdn.replace("+260", "0")) }
    var err by remember { mutableStateOf<String?>(null) }
    AlertDialog(onDismiss, containerColor = Color.White, title = { Text("Receiver") }, text = { Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        SeloField("Name", name, { name = it.take(60) }); SeloField("Phone (gets the delivery code)", phone, { phone = it.take(16) }, keyboard = KeyboardType.Phone); ErrorText(err) } },
        confirmButton = { TextButton({ scope.launch { runCatching { app.backend.editParcelReceiver(x.id, name, phone) }.onSuccess { onDone("Receiver updated.") }.onFailure { err = it.message } } }) { Text("Save", color = Selo.Red) } },
        dismissButton = { TextButton(onDismiss) { Text("Cancel") } })
}

@Composable
fun RateDialog(kind: String, id: String, who: String, onDismiss: () -> Unit, onDone: () -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    var stars by remember { mutableIntStateOf(0) }; var comment by remember { mutableStateOf("") }; var err by remember { mutableStateOf<String?>(null) }
    AlertDialog(onDismiss, containerColor = Color.White, title = { Text("Rate $who") }, text = { Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Row { (1..5).forEach { i -> Icon(if (i <= stars) Icons.Filled.Star else Icons.Outlined.StarBorder, "$i stars", tint = Color(0xFFF5B301), modifier = Modifier.size(40.dp).clickable { stars = i }) } }
        SeloField("Comment (optional)", comment, { comment = it.take(300) }); ErrorText(err) } },
        confirmButton = { TextButton({ scope.launch { runCatching { app.backend.rateDelivery(kind, id, stars, comment) }.onSuccess { onDone() }.onFailure { err = it.message } } }, enabled = stars > 0) { Text("Submit", color = Selo.Red) } },
        dismissButton = { TextButton(onDismiss) { Text("Not now") } })
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun IssueDialog(kind: String, id: String, onDismiss: () -> Unit, onDone: (String) -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    var type by remember { mutableStateOf(ISSUE_TYPES.first()) }; var desc by remember { mutableStateOf("") }; var err by remember { mutableStateOf<String?>(null) }
    AlertDialog(onDismiss, containerColor = Color.White, title = { Text("Report an issue") }, text = { Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) { ISSUE_TYPES.forEach { t -> SeloChip(t, type == t) { type = t } } }
        SeloField("What happened?", desc, { desc = it.take(1000) }, singleLine = false)
        Text("Within 24 hours of delivery. Support reviews the delivery-code record for every report.", color = Selo.Mute, fontSize = 12.sp); ErrorText(err) } },
        confirmButton = { TextButton({ scope.launch { runCatching { app.backend.reportIssue(kind, id, type, desc) }.onSuccess(onDone).onFailure { err = it.message } } }, enabled = desc.trim().length >= 5) { Text("Send", color = Selo.Red) } },
        dismissButton = { TextButton(onDismiss) { Text("Cancel") } })
}

/* =================================================================== receiver's Delivery Code screen (§9.8) */

/**
 * Full-screen code card. Screenshots and the app-switcher preview are blocked while it's open (FLAG_SECURE).
 * The code comes from the push this phone received; it is never fetched from the server (the server only has a hash).
 */
@Composable
fun DeliveryCodeScreen(kind: String, id: String, onBack: () -> Unit) {
    val ctx = LocalContext.current
    val app = LocalAppState.current
    DisposableEffect(Unit) {
        val w = (ctx as? Activity)?.window
        w?.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
        onDispose { w?.clearFlags(WindowManager.LayoutParams.FLAG_SECURE) }
    }
    val codes by DeliveryCodeStore.codes.collectAsState()
    val code = codes.firstOrNull { it.kind == kind && it.orderId == id }
    val parcel by remember(id) { if (kind == "parcel") app.backend.parcel(id) else kotlinx.coroutines.flow.flowOf(null) }.collectAsState(null)
    val order by remember(id) { if (kind == "order") app.backend.order(id) else kotlinx.coroutines.flow.flowOf(null) }.collectAsState(null)
    var now by remember { mutableLongStateOf(System.currentTimeMillis()) }
    LaunchedEffect(Unit) { while (true) { delay(1_000); now = System.currentTimeMillis() } }
    val delivered = parcel?.status in listOf(ParcelStatus.DELIVERED, ParcelStatus.COMPLETED) || order?.state in listOf(OrderState.DELIVERED, OrderState.COMPLETED)
    LaunchedEffect(delivered) { if (delivered) DeliveryCodeStore.clear(kind, id) }
    Column(Modifier.fillMaxSize().background(Color.White)) {
        SeloHeader("Delivery code", if (kind == "parcel") "Parcel $id" else "Order $id", onBack = onBack)
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(20.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(14.dp)) {
            when {
                delivered -> { Icon(Icons.Outlined.CheckCircle, null, tint = Selo.Green, modifier = Modifier.size(72.dp)); Text("Delivered — the code has been used.", fontWeight = FontWeight.ExtraBold, fontSize = 18.sp) }
                code == null -> {
                    Icon(Icons.Outlined.Sms, null, tint = Selo.Mute, modifier = Modifier.size(60.dp))
                    Text("No code on this phone yet", fontWeight = FontWeight.ExtraBold, fontSize = 18.sp)
                    Text("You get the code when the rider arrives — by notification, or by SMS if the notification doesn't arrive.", textAlign = TextAlign.Center, color = Selo.Mute)
                }
                else -> {
                    val left = ((code.expiresAt - now) / 1000).coerceAtLeast(0)
                    Text("Give this code to the rider", color = Selo.Mute)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        code.code.forEach { c -> Box(Modifier.size(56.dp, 72.dp).background(Selo.Surface, RoundedCornerShape(12.dp)).border(2.dp, Selo.Red, RoundedCornerShape(12.dp)), contentAlignment = Alignment.Center) {
                            Text(c.toString(), fontFamily = FontFamily.Monospace, fontWeight = FontWeight.ExtraBold, fontSize = 34.sp) } }
                    }
                    Text(if (left > 0) "Expires in %d:%02d".format(left / 60, left % 60) else "Expired — ask the rider to tap Resend Code", color = if (left > 0) Selo.Mute else Selo.Red, fontWeight = FontWeight.Bold)
                    Row(Modifier.fillMaxWidth().background(Selo.AmberTint, RoundedCornerShape(12.dp)).padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Outlined.Warning, null, tint = Selo.AmberDark)
                        Text("  Only give this code to the rider when you have your item in hand. Never share it by phone or message.", color = Selo.AmberDark, fontSize = 13.sp, fontWeight = FontWeight.SemiBold)
                    }
                }
            }
            parcel?.let { p -> SeloCard { KvRow("From", p.senderName); KvRow("Rider", "${p.riderName ?: "—"} · ${p.riderPlate ?: ""}"); KvRow("Item", p.description.ifBlank { p.category }) } }
            order?.let { o -> SeloCard { KvRow("Seller", o.sellerName); KvRow("Rider", o.riderName ?: "—"); KvRow("Items", o.items.joinToString { "${it.qty} × ${it.title}" }) } }
        }
    }
}

/** Small parcel / cargo choice: one large tappable tile each. */
@Composable
private fun SizeTile(title: String, sub: String, icon: androidx.compose.ui.graphics.vector.ImageVector, selected: Boolean, modifier: Modifier, onClick: () -> Unit) {
    Column(modifier.background(if (selected) Selo.RedTint else Color.White, RoundedCornerShape(14.dp))
        .border(if (selected) 2.dp else 1.dp, if (selected) Selo.Red else Selo.Line, RoundedCornerShape(14.dp)).clickable(onClick = onClick).padding(12.dp)) {
        Icon(icon, null, tint = Selo.Red); Spacer(Modifier.height(6.dp))
        Text(title, fontWeight = FontWeight.Bold); Text(sub, color = Selo.Mute, fontSize = 12.sp)
    }
}

/** Icon for a vehicle tariff category id (bicycle, motorbike, car, suv, pickup, van, truck_*). */
internal fun vehicleIcon(id: String): androidx.compose.ui.graphics.vector.ImageVector = when {
    id == "bicycle" -> Icons.Outlined.PedalBike
    id.contains("motor") || id.contains("bike") -> Icons.Outlined.TwoWheeler
    id.contains("truck") || id.contains("lorry") -> Icons.Outlined.LocalShipping
    id.contains("van") || id.contains("pickup") -> Icons.Outlined.AirportShuttle
    else -> Icons.Outlined.DirectionsCar
}
