package selo.Nachipa01.ui.screens.trips

import android.app.TimePickerDialog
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
import kotlinx.coroutines.launch
import selo.Nachipa01.data.model.*
import selo.Nachipa01.domain.Fees
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.theme.Selo
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale

internal fun whenText(ms: Long): String {
    val c = Calendar.getInstance(); val today = c.get(Calendar.DAY_OF_YEAR); c.timeInMillis = ms
    val day = when (c.get(Calendar.DAY_OF_YEAR) - today) { 0 -> "Today"; 1 -> "Tomorrow"; else -> SimpleDateFormat("EEE d MMM", Locale.UK).format(Date(ms)) }
    return "$day, ${SimpleDateFormat("HH:mm", Locale.UK).format(Date(ms))}"
}

/** Day chips (today … maxDays ahead) and a time picker. Calls onPick with a time at least minLeadMin from now, or null. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun WhenPicker(atMs: Long?, minLeadMin: Int, maxDays: Int, onPick: (Long?) -> Unit) {
    val ctx = LocalContext.current
    var dayOffset by remember { mutableStateOf(0) }
    val earliest = System.currentTimeMillis() + minLeadMin * 60_000L
    fun pickTime() {
        val start = Calendar.getInstance().apply { timeInMillis = atMs ?: (earliest + 15 * 60_000L) }
        TimePickerDialog(ctx, { _, h, m ->
            val c = Calendar.getInstance().apply { add(Calendar.DAY_OF_YEAR, dayOffset); set(Calendar.HOUR_OF_DAY, h); set(Calendar.MINUTE, m); set(Calendar.SECOND, 0); set(Calendar.MILLISECOND, 0) }
            onPick(if (c.timeInMillis < earliest) null else c.timeInMillis)
        }, start.get(Calendar.HOUR_OF_DAY), start.get(Calendar.MINUTE), true).show()
    }
    FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        (0..maxDays.coerceIn(0, 7)).forEach { d ->
            val label = when (d) { 0 -> "Today"; 1 -> "Tomorrow"; else -> SimpleDateFormat("EEE d", Locale.UK).format(Date(System.currentTimeMillis() + d * 86_400_000L)) }
            SeloChip(label, dayOffset == d) { dayOffset = d; onPick(null); pickTime() }
        }
    }
    Row(verticalAlignment = Alignment.CenterVertically) {
        Text(atMs?.let { "Pickup ${whenText(it)}" } ?: "Choose a time at least $minLeadMin minutes from now", Modifier.weight(1f),
            fontWeight = if (atMs != null) FontWeight.Bold else FontWeight.Normal, color = if (atMs != null) Selo.Ink else Selo.Mute, fontSize = 13.sp)
        TextButton({ pickTime() }) { Text(if (atMs == null) "Pick time" else "Change", color = Selo.Red) }
    }
}

/**
 * The booking choices the country has switched on: who is travelling (and who pays), now or later, fixed fare or
 * driver offers, preferences, and a business account with its booking reference. Nothing shows for options that are off.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun BookingOptionsCard(
    o: BookingOptions, currency: String, fareNgwee: Long,
    forOther: Boolean, setForOther: (Boolean) -> Unit, otherName: String, setOtherName: (String) -> Unit, otherPhone: String, setOtherPhone: (String) -> Unit,
    payer: String, setPayer: (String) -> Unit,
    later: Boolean, setLater: (Boolean) -> Unit, atMs: Long?, setAt: (Long?) -> Unit,
    offersMode: Boolean, setOffers: (Boolean) -> Unit, proposed: String, setProposed: (String) -> Unit,
    prefs: Set<String>, setPrefs: (Set<String>) -> Unit, account: RideAccount?, setAccount: (RideAccount?) -> Unit, ref: String, setRef: (String) -> Unit,
) {
    if (!o.bookForOther && !o.scheduled && !o.offers && o.preferences.isEmpty() && o.accounts.isEmpty()) return
    if (o.bookForOther) {
        SectionLabel("Who's travelling?")
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) { SeloChip("Me", !forOther) { setForOther(false) }; SeloChip("Someone else", forOther) { setForOther(true) } }
        if (forOther) {
            SeloField("Passenger's name", otherName, { setOtherName(it.take(60)) })
            SeloField("Passenger's phone number", otherPhone, { setOtherPhone(it.filter { c -> c.isDigit() || c == '+' }.take(15)) }, placeholder = "097…")
            Text("We text them the boarding PIN, the driver's name, car and plate, and a link to the trip.", color = Selo.Mute, fontSize = 12.sp)
            RadioCard(payer == "BOOKER", "I pay", "You get the payment prompt when the driver has checked their PIN") { setPayer("BOOKER") }
            RadioCard(payer == "PASSENGER", "They pay", "They approve the payment on their own phone at pickup") { setPayer("PASSENGER") }
        }
    }
    if (o.scheduled) {
        SectionLabel("When?")
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) { SeloChip("Now", !later) { setLater(false); setAt(null) }; SeloChip("Later", later) { setLater(true); setOffers(false) } }
        if (later) WhenPicker(atMs, o.scheduleMinLeadMin, o.scheduleMaxDays, setAt)
    }
    if (o.offers && !later) {
        SectionLabel("Price")
        RadioCard(!offersMode, "Fixed fare", "The nearest suitable driver is assigned automatically") { setOffers(false) }
        RadioCard(offersMode, "Let drivers make offers", "Nearby drivers offer a price; you choose who to ride with") { setOffers(true) }
        if (offersMode) {
            SeloField("Your price (optional, $currency)", proposed, { setProposed(it.filter { c -> c.isDigit() || c == '.' }.take(8)) },
                placeholder = Fees.withCode(fareNgwee, currency))
            Text("Between ${Fees.withCode(fareNgwee * o.offerMinPct / 100, currency)} and ${Fees.withCode(fareNgwee * o.offerMaxPct / 100, currency)}. Drivers can accept it or offer another price.",
                color = Selo.Mute, fontSize = 12.sp)
        }
    }
    if (o.preferences.isNotEmpty()) {
        SectionLabel("Preferences")
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            o.preferences.forEach { p -> SeloChip(p.label, p.id in prefs) { setPrefs(if (p.id in prefs) prefs - p.id else prefs + p.id) } }
        }
        if (prefs.isNotEmpty()) Text("Only drivers who have these are offered your ride, so it can take a little longer.", color = Selo.Mute, fontSize = 12.sp)
    }
    if (o.accounts.isNotEmpty()) {
        SectionLabel("Bill to")
        RadioCard(account == null, "Personal", null) { setAccount(null) }
        o.accounts.forEach { a -> RadioCard(account?.orgId == a.orgId, a.name, "Business ride · on the account's monthly statement") { setAccount(a) } }
        account?.let { a ->
            SeloField(if (a.requireReference) "Booking reference (required)" else "Booking reference (optional)", ref, { setRef(it.take(40)) }, placeholder = "e.g. cost centre or job number")
            Text("Paid by mobile money at pickup like any ride, within ${a.name}'s limits.", color = Selo.Mute, fontSize = 12.sp)
        }
    }
}

/** Offers mode: the drivers' live offers on my ride. Choosing one assigns that driver at that fare. */
@Composable
internal fun DriverOffersCard(tripId: String, onChosen: () -> Unit) {
    val app = selo.Nachipa01.ui.LocalAppState.current
    val scope = rememberCoroutineScope()
    var bids by remember { mutableStateOf<DriverBids?>(null) }
    var busy by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(tripId) { while (true) { runCatching { app.backend.tripOffers(tripId) }.onSuccess { bids = it }; kotlinx.coroutines.delay(5_000) } }
    SeloCard {
        H("Offers from drivers")
        val b = bids
        if (b == null || b.offers.isEmpty()) Sub("Waiting for nearby drivers to make offers… They appear here as they come in.")
        else {
            Sub("Standard fare ${Fees.withCode(b.standardFareNgwee, b.currency)}. Each offer is open for a few minutes.")
            b.offers.forEach { d ->
                Row(Modifier.padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    Avatar(d.photoUrl, d.name, 40.dp)
                    Column(Modifier.weight(1f).padding(start = 10.dp)) {
                        Text(d.name, fontWeight = FontWeight.Bold)
                        Text(listOfNotNull(d.vehicle, d.plate, d.etaMin?.let { "$it min away" }, "reliability ${d.reliabilityScore}").joinToString(" · "), color = Selo.Mute, fontSize = 12.sp)
                    }
                    Column(horizontalAlignment = Alignment.End) {
                        Text(Fees.withCode(d.fareNgwee, b.currency), fontWeight = FontWeight.ExtraBold)
                        TextButton({ busy = d.riderUid; scope.launch { app.attempt("${d.name} is on the way") { app.backend.tripChooseOffer(tripId, d.riderUid) }; busy = null; onChosen() } },
                            enabled = busy == null) { Text(if (busy == d.riderUid) "…" else "Choose", color = Selo.Red, fontWeight = FontWeight.Bold) }
                    }
                }
            }
        }
    }
}

