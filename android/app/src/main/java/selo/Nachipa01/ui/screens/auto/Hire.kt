package selo.Nachipa01.ui.screens.auto

import android.net.Uri
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.theme.Selo
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter

/*
 * Car hire (Automotive Phase 1). Customers search, request dates (held at once), get the operator's quotation, accept
 * and pay by mobile money. Operators set up a profile, add vehicles for review, pay each vehicle's listing
 * subscription, confirm requests and send quotations. Every amount comes from the hire_* callables; the app never
 * calculates a price.
 */

private val LUSAKA: ZoneId = ZoneId.of("Africa/Lusaka")
private val UNIT_LABEL = mapOf("HOUR" to "Hourly", "DAY" to "Daily", "WEEK" to "Weekly", "MONTH" to "Monthly")
private val UNIT_PER = mapOf("HOUR" to "hour", "DAY" to "day", "WEEK" to "week", "MONTH" to "month")
private val UNIT_MS = mapOf("HOUR" to 3_600_000L, "DAY" to 86_400_000L, "WEEK" to 7 * 86_400_000L, "MONTH" to 30 * 86_400_000L)
internal val HIRE_STATE = mapOf("PENDING_OPERATOR" to "Waiting for the operator", "AVAILABILITY_CONFIRMED" to "Available · quotation coming", "QUOTED" to "Quotation ready",
    "AWAITING_PAYMENT" to "Awaiting payment", "PAYMENT_CONFIRMED" to "Paid · money held", "AGREEMENT_PENDING" to "Agreement pending", "READY_FOR_COLLECTION" to "Ready for collection",
    "ACTIVE" to "On hire", "RETURN_OVERDUE" to "Return overdue", "RETURN_INSPECTION" to "Return inspection", "COMPLETED" to "Completed", "DISPUTED" to "Under review", "CANCELLED" to "Cancelled")
private fun hireTone(s: String) = when (s) { "PAYMENT_CONFIRMED", "COMPLETED", "ACTIVE" -> Tone.OK; "QUOTED", "AWAITING_PAYMENT", "PENDING_OPERATOR" -> Tone.WARN; "CANCELLED" -> Tone.GREY; "DISPUTED", "RETURN_OVERDUE" -> Tone.WARN; else -> Tone.INFO }
private val STATUS_WORDS = mapOf("DRAFT" to "Draft", "PENDING" to "Submitted · in review", "PENDING_REVIEW" to "In review", "UNDER_REVIEW" to "More information needed", "VERIFIED" to "Verified",
    "APPROVED" to "Approved", "REJECTED" to "Not approved", "SUSPENDED" to "Suspended", "PAUSED" to "Paused", "MAINTENANCE" to "Under maintenance",
    "NONE" to "No subscription", "ACTIVE" to "Listed", "GRACE" to "Expired · grace", "EXPIRED" to "Expired", "PAYMENT_PENDING" to "Payment pending")
private fun dayText(ms: Long): String = Instant.ofEpochMilli(ms).atZone(LUSAKA).format(DateTimeFormatter.ofPattern("EEE d MMM, HH:mm"))
private fun toMinor(s: String): Long? = s.trim().replace(",", "").toDoubleOrNull()?.let { Math.round(it * 100) }

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun DateField(label: String, ms: Long?, modifier: Modifier = Modifier, onPick: (LocalDate) -> Unit) {
    var open by remember { mutableStateOf(false) }
    OutlinedCard(Modifier.then(modifier).clickable { open = true }) {
        Column(Modifier.padding(12.dp)) {
            Text(label, fontSize = 11.sp, color = Selo.Mute)
            Text(ms?.let { Instant.ofEpochMilli(it).atZone(LUSAKA).format(DateTimeFormatter.ofPattern("EEE d MMM yyyy")) } ?: "Choose", fontWeight = FontWeight.Bold)
        }
    }
    if (open) {
        val st = rememberDatePickerState(initialSelectedDateMillis = (ms ?: System.currentTimeMillis() + 86_400_000L))
        DatePickerDialog(onDismissRequest = { open = false }, confirmButton = {
            TextButton(onClick = { st.selectedDateMillis?.let { onPick(Instant.ofEpochMilli(it).atZone(ZoneOffset.UTC).toLocalDate()) }; open = false }) { Text("OK") }
        }, dismissButton = { TextButton(onClick = { open = false }) { Text("Cancel") } }) { DatePicker(st) }
    }
}
private fun atHour(d: LocalDate, hour: Int): Long = d.atTime(hour, 0).atZone(LUSAKA).toInstant().toEpochMilli()

@Composable
private fun ChipLine(options: List<Pair<String, String>>, selected: String, onPick: (String) -> Unit) =
    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) { options.forEach { (k, l) -> SeloChip(l, selected == k) { onPick(k) } } }

/* ================================================================== customer */

@Composable
fun HireSearchScreen(onBack: () -> Unit, go: (String) -> Unit) {
    val (cats, _, _) = rememberAuto("hire_categories")
    var cat by remember { mutableStateOf("") }
    var town by remember { mutableStateOf("") }
    var start by remember { mutableStateOf<LocalDate?>(null) }
    var end by remember { mutableStateOf<LocalDate?>(null) }
    var chauffeur by remember { mutableStateOf(false) }
    var query by remember { mutableStateOf(0) }
    val args = buildMap<String, Any?> {
        put("countryCode", "ZM"); if (cat.isNotBlank()) put("categoryId", cat); if (town.isNotBlank()) put("town", town); if (chauffeur) put("chauffeur", true)
        if (start != null && end != null && end!! > start!!) { put("startMs", atHour(start!!, 9)); put("endMs", atHour(end!!, 9)) }
    }
    val (res, err, retry) = rememberAuto("hire_search", args, key = query to cat)
    AutoPage("Car hire", "Self-drive or with a driver · verified operators", onBack, trailing = { TextButton({ go("hireBookings/customer") }) { Text("My hires", color = Selo.Red) } }) {
        TextButton({ go("hireCorporate") }) { Text("Company accounts · book for work", color = Selo.Red) }
        ChipLine(listOf("" to "All") + cats?.get("categories").l().map { it["id"].s() to it["name"].s() }, cat) { cat = it }
        SeloField("Town", town, { town = it }, placeholder = "e.g. Lusaka")
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            DateField("Pick up", start?.let { atHour(it, 9) }, Modifier.weight(1f)) { start = it; if (end == null || end!! <= it) end = it.plusDays(1) }
            DateField("Return", end?.let { atHour(it, 9) }, Modifier.weight(1f)) { end = it }
        }
        CheckRow(chauffeur, { chauffeur = it }, "With a driver (chauffeur)")
        PrimaryButton("Search") { query++ }
        when {
            res == null -> Loading(err, retry)
            res["open"] == false -> NoteBox(res["message"].s().ifBlank { "Car hire isn't open in your country yet." })
            res["vehicles"].l().isEmpty() -> NoteBox("No cars match. Try other dates, a different town or another category.")
            else -> res["vehicles"].l().forEach { v -> HireCard(v) { go("hireVehicle/${v["id"].s()}") } }
        }
    }
}

@Composable
private fun HireCard(v: Map<String, Any?>, onClick: () -> Unit) = SeloCard(Modifier.clickable(onClick = onClick), padding = 10.dp) {
    Row {
        CarImage(v["coverUrl"]?.s(), Modifier.size(width = 120.dp, height = 90.dp))
        Spacer(Modifier.width(10.dp))
        Column(Modifier.weight(1f)) {
            Text(v["title"].s(), fontWeight = FontWeight.Bold, maxLines = 2)
            val r = v["rates"].m()
            val unit = listOf("DAY", "HOUR", "WEEK", "MONTH").firstOrNull { r[it] != null }
            if (unit != null) Text("${moneyShort(r[unit], v["currency"])} / ${UNIT_PER[unit]}", color = Selo.Red, fontWeight = FontWeight.ExtraBold)
            Text(listOf(v["categoryName"].s(), "${v["seats"].n()} seats", v["transmission"].s(), v["town"].s()).filter { it.isNotBlank() && it != "0 seats" }.joinToString(" · "), color = Selo.Mute, fontSize = 12.sp)
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp), modifier = Modifier.padding(top = 4.dp)) {
                if (v["chauffeur"] == true) StatusChip("Driver available", Tone.INFO)
                if (v["ev"] != null) StatusChip("Electric", Tone.OK)
            }
        }
    }
}

@Composable
fun HireVehicleScreen(id: String, onBack: () -> Unit, go: (String) -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    val act = remember { Act(app, scope) }
    val (d, err, retry) = rememberAuto("hire_vehicle", mapOf("id" to id), key = id)
    if (d == null) { Column { SeloHeader("Car hire", onBack = onBack); Loading(err, retry) }; return }
    val v = d["vehicle"].m(); val op = d["operator"].m(); val cur = v["currency"]
    val rates = v["rates"].m()
    val units = listOf("HOUR", "DAY", "WEEK", "MONTH").filter { rates[it] != null }
    var unit by remember { mutableStateOf(units.firstOrNull { it == "DAY" } ?: units.firstOrNull() ?: "DAY") }
    var start by remember { mutableStateOf<LocalDate?>(null) }
    var hour by remember { mutableIntStateOf(9) }
    var count by remember { mutableStateOf("1") }
    var chauffeur by remember { mutableStateOf(v["selfDrive"] == false) }
    var delivery by remember { mutableStateOf(false) }
    var address by remember { mutableStateOf("") }
    var note by remember { mutableStateOf("") }
    var corp by remember { mutableStateOf<String?>(null) }
    val n = count.toIntOrNull()?.coerceAtLeast(1) ?: 1
    val startMs = start?.let { atHour(it, hour) }
    val endMs = startMs?.let { it + n * (UNIT_MS[unit] ?: 86_400_000L) }
    AutoPage(v["title"].s(), listOf(v["categoryName"].s(), v["town"].s()).filter { it.isNotBlank() }.joinToString(" · "), onBack) {
        val photos = v["photos"].sl()
        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            (photos.ifEmpty { listOf("") }).forEach { CarImage(it.ifBlank { null }, Modifier.size(width = 260.dp, height = 170.dp)) }
        }
        SeloCard {
            H("Rates")
            units.forEach { u -> KvRow(UNIT_LABEL[u] ?: u, "${money(rates[u], cur)} / ${UNIT_PER[u]}") }
            if (v["depositMinor"].n() > 0) KvRow("Refundable deposit", money(v["depositMinor"], cur))
            v["mileageKmPerDay"]?.let { if (it.n() > 0) KvRow("Mileage included", "${it.n()} km per day") }
            d["bookingFee"].m().takeIf { it.isNotEmpty() }?.let { f -> KvRow("SeloNaChipa booking fee", listOfNotNull(f["fixedMinor"].n().takeIf { it > 0 }?.let { money(it, cur) }, (f["pct"] as? Number)?.toDouble()?.takeIf { it > 0 }?.let { "$it%" }).joinToString(" + ")) }
            Sub("The operator confirms and sends the full quotation (driver, delivery, tax, deposit) before you pay anything.")
        }
        SeloCard {
            H("Details")
            KvRow("Seats", v["seats"].n().toString()); KvRow("Fuel", v["fuel"].s()); KvRow("Transmission", v["transmission"].s())
            if (v["minDriverAge"] != null) KvRow("Minimum driver age", v["minDriverAge"].n().toString())
            KvRow("Offered", listOfNotNull(if (v["selfDrive"] == true) "self-drive" else null, if (v["chauffeur"] == true) "with driver" else null, if (v["delivery"] == true) "delivery" else null).joinToString(", "))
            v["ev"].m().takeIf { it.isNotEmpty() }?.let { e -> e["rangeKm"]?.let { KvRow("Range", "${it.n()} km") }; e["connector"]?.s()?.takeIf { it.isNotBlank() }?.let { KvRow("Charging connector", it) } }
            if (v["description"].s().isNotBlank()) Text(v["description"].s(), fontSize = 13.sp)
        }
        SeloCard {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(if (op["verified"] == true) Icons.Outlined.Verified else Icons.Outlined.Storefront, null, tint = if (op["verified"] == true) Selo.Green else Selo.Mute)
                Spacer(Modifier.width(8.dp)); Column { Text(op["name"].s(), fontWeight = FontWeight.Bold); op["note"]?.s()?.let { Sub(it) } }
            }
        }
        SeloCard {
            H("Request this car")
            ChipLine(units.map { it to (UNIT_LABEL[it] ?: it) }, unit) { unit = it }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                DateField("Pick up", startMs, Modifier.weight(1f)) { start = it }
                SeloField("Time (0–23)", hour.toString(), { hour = it.toIntOrNull()?.coerceIn(0, 23) ?: hour }, Modifier.width(110.dp), keyboard = KeyboardType.Number)
            }
            SeloField("Number of ${UNIT_PER[unit]}s", count, { count = it.filter(Char::isDigit).take(3) }, keyboard = KeyboardType.Number)
            if (startMs != null && endMs != null) Sub("${dayText(startMs)} → ${dayText(endMs)} · estimate ${money((rates[unit].n()) * n, cur)} before extras, tax and fees")
            if (v["chauffeur"] == true && v["selfDrive"] != false) CheckRow(chauffeur, { chauffeur = it }, "With a driver")
            if (v["delivery"] == true) { CheckRow(delivery, { delivery = it }, "Deliver the car to me"); if (delivery) SeloField("Delivery address", address, { address = it }) }
            SeloField("Note to the operator (optional)", note, { note = it }, singleLine = false)
            val (corps, _, _) = rememberAuto("hire_corpMine")
            val accounts = corps?.get("accounts").l()
            if (accounts.isNotEmpty()) { Text("Pay as", fontSize = 12.sp, color = Selo.Mute)
                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(4.dp)) { SeloChip("Myself", corp == null) { corp = null }; accounts.forEach { a -> SeloChip(a["name"].s(), corp == a["id"]) { corp = a["id"].s() } } } }
            val busyDays = v["busyDays"].sl()
            if (busyDays.isNotEmpty()) Sub("Already booked on ${busyDays.take(6).joinToString(", ") { "${it.substring(6, 8)}/${it.substring(4, 6)}" }}${if (busyDays.size > 6) "…" else ""}")
            PrimaryButton("Send request", enabled = startMs != null && (!delivery || address.isNotBlank()), loading = act.busy, whyDisabled = "Choose the pick-up date" + if (delivery) " and delivery address." else ".") {
                act.run("hire_request", mapOf("vehicleId" to id, "unit" to unit, "startMs" to startMs, "endMs" to endMs, "chauffeur" to chauffeur,
                    "delivery" to if (delivery) mapOf("address" to address) else null, "note" to note, "corporateId" to corp)) { r -> go("hireBooking/${r["id"].s()}") }
            }
            Sub("Your dates are held while the operator confirms (within ${d["confirmHours"].n()} hours). Nothing is charged until you accept the quotation.")
        }
    }
}

@Composable
fun HireBookingsScreen(asWho: String, onBack: () -> Unit, go: (String) -> Unit) {
    val (d, err, retry) = rememberAuto("hire_bookings", mapOf("as" to asWho), key = asWho)
    AutoPage(if (asWho == "operator") "Hire requests" else "My car hires", null, onBack) {
        if (d == null) Loading(err, retry)
        else if (d["bookings"].l().isEmpty()) NoteBox(if (asWho == "operator") "No requests yet. They appear here as soon as a customer asks for one of your cars." else "No hires yet.")
        else d["bookings"].l().forEach { b ->
            SeloCard(Modifier.clickable { go("hireBooking/${b["id"].s()}") }) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(b["vehicleTitle"].s(), fontWeight = FontWeight.Bold)
                        Sub("${dayText(b["startMs"].n())} → ${dayText(b["endMs"].n())}")
                        Sub(if (asWho == "operator") b["customerName"].s() else b["operatorName"].s())
                    }
                    StatusChip(HIRE_STATE[b["state"].s()] ?: b["state"].s(), hireTone(b["state"].s()))
                }
            }
        }
    }
}

@Composable
fun HireBookingScreen(id: String, onBack: () -> Unit, go: (String) -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    val act = remember { Act(app, scope) }
    val (d, err, retry) = rememberAuto("hire_booking", mapOf("id" to id), key = id)
    if (d == null) { Column { SeloHeader("Car hire", onBack = onBack); Loading(err, retry) }; return }
    val b = d["booking"].m(); val cur = b["currency"]; val state = b["state"].s(); val q = b["quote"].m()
    val isOperator = b["operatorUid"] == app.session.value?.uid
    AutoPage(b["vehicleTitle"].s(), "Booking ${b["id"].s()}", onBack) {
        SeloCard {
            StatusChip(HIRE_STATE[state] ?: state, hireTone(state))
            KvRow("Pick up", dayText(b["startMs"].n())); KvRow("Return", dayText(b["endMs"].n()))
            KvRow("Type", (UNIT_LABEL[b["unit"].s()] ?: b["unit"].s()) + if (b["chauffeur"] == true) " · with driver" else "")
            b["delivery"].m()["address"]?.let { KvRow("Delivery to", it.s()) }
            KvRow(if (isOperator) "Customer" else "Operator", if (isOperator) b["customerName"].s() else b["operatorName"].s())
            (if (isOperator) b["customerPhone"] else b["operatorPhone"])?.s()?.takeIf { it.isNotBlank() }?.let { KvRow("Phone", it) }
            b["deadlineMs"]?.let { if (it.n() > 0) KvRow(when (state) { "PENDING_OPERATOR", "AVAILABILITY_CONFIRMED" -> "Operator must respond in"; "QUOTED" -> "Quotation valid for"; "AWAITING_PAYMENT" -> "Pay within"; else -> "Deadline" }, hoursLeft(it)) }
            b["note"]?.s()?.takeIf { it.isNotBlank() }?.let { KvRow("Note", it) }
            b["cancel"].m()["reason"]?.let { NoteBox("Cancelled: ${it.s()}", Tone.GREY) }
            b["corporate"].m().takeIf { it.isNotEmpty() }?.let { c -> KvRow("Company account", c["name"].s()); c["approval"].m()["status"]?.let { KvRow("Company approval", it.s().lowercase()) } }
        }
        if (q.isNotEmpty()) SeloCard {
            H("Quotation${if (b["quoteVersion"].n() > 1) " (updated, v${b["quoteVersion"].n()})" else ""}")
            KvRow("${q["units"].n()} × ${money(q["rateMinor"], cur)}", money(q["baseMinor"], cur))
            q["lines"].l().forEach { KvRow(it["label"].s(), money(it["amountMinor"], cur)) }
            if (q["discountMinor"].n() > 0) KvRow("Discount", "− " + money(q["discountMinor"], cur))
            if (q["taxMinor"].n() > 0) KvRow("Tax (${q["taxPct"]}%)", money(q["taxMinor"], cur))
            KvRow("Hire charges", money(q["rentalTotalMinor"], cur), strong = true)
            if (q["bookingFeeMinor"].n() > 0) KvRow("SeloNaChipa booking fee", money(q["bookingFeeMinor"], cur))
            if (q["depositMinor"].n() > 0) KvRow("Refundable deposit", money(q["depositMinor"], cur))
            KvRow("Total to pay", money(q["payableMinor"], cur), strong = true, valueColor = Selo.Red)
            val t = q["terms"].m()
            t["mileageKmPerDay"]?.let { KvRow("Mileage included", "${it.n()} km/day" + (t["excessPerKmMinor"]?.let { e -> " · extra ${money(e, cur)}/km" } ?: "")) }
            t["lateReturnPerHourMinor"]?.let { KvRow("Late return", "${money(it, cur)} per hour") }
            if (isOperator && q["commissionPreviewMinor"] != null) KvRow("SeloNaChipa commission (on completion)", "− " + money(q["commissionPreviewMinor"], cur))
            if (isOperator && q["operatorNetPreviewMinor"] != null) KvRow("You receive (on completion)", money(q["operatorNetPreviewMinor"], cur), strong = true)
            q["note"]?.s()?.takeIf { it.isNotBlank() }?.let { Sub(it) }
        }
        val reload = { _: Map<String, Any?> -> retry() }
        if (!isOperator) {
            when (state) {
                "QUOTED" -> PrimaryButton("Accept quotation", loading = act.busy) { act.run("hire_accept", mapOf("id" to id, "version" to b["quoteVersion"]), "Accepted. Pay to confirm the booking.", reload) }
                "AWAITING_PAYMENT" -> {
                    var msisdn by remember { mutableStateOf("") }
                    SeloField("Mobile money number (blank = your number)", msisdn, { msisdn = it }, keyboard = KeyboardType.Phone)
                    PrimaryButton("Pay ${money(q["payableMinor"], cur)}", loading = act.busy) { act.run("hire_pay", buildMap { put("id", id); if (msisdn.isNotBlank()) put("msisdn", msisdn) }, null, reload) }
                    Sub("SeloNaChipa holds your payment until the hire is complete. The deposit is kept apart and is refundable.")
                }
            }
            if (state in listOf("PENDING_OPERATOR", "AVAILABILITY_CONFIRMED", "QUOTED", "AWAITING_PAYMENT"))
                OutlineButton("Cancel request") { act.run("hire_cancel", mapOf("id" to id), "Cancelled. Nothing was charged.", reload) }
        } else {
            when (state) {
                "PENDING_OPERATOR" -> Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    OutlineButton("Decline", Modifier.weight(1f)) { act.run("hire_respond", mapOf("id" to id, "action" to "decline", "reason" to "Not available"), "Declined. The dates are free again.", reload) }
                    PrimaryButton("Confirm available", Modifier.weight(1.4f), loading = act.busy) { act.run("hire_respond", mapOf("id" to id, "action" to "confirm"), "Confirmed. Now send the quotation.", reload) }
                }
            }
            if (state in listOf("PENDING_OPERATOR", "AVAILABILITY_CONFIRMED", "QUOTED")) QuoteForm(b, act) { retry() }
        }
        if (isOperator && b["walkIn"] == true && state == "AWAITING_PAYMENT") {
            var wm by remember { mutableStateOf("") }
            SeloCard {
                H("Walk-in customer"); Sub("Send the mobile money request to ${b["customerPhone"].s()} (or another number they give you). They approve it on their phone.")
                SeloField("Other number (optional)", wm, { wm = it }, keyboard = KeyboardType.Phone)
                PrimaryButton("Send payment request · ${money(q["payableMinor"], cur)}", loading = act.busy) { act.run("hire_pay", buildMap { put("id", id); if (wm.isNotBlank()) put("msisdn", wm) }, null, reload) }
            }
        }
        if (q.isNotEmpty()) DocumentsCard(id, state, b["payment"].m()["status"] == "PAID" || b["payment"].m()["paidMinor"] != null)
        HireOpsSection(b, isOperator, act) { retry() }
        SeloCard { H("Timeline"); d["timeline"].l().forEach { t -> KvRow(HIRE_STATE[t["event"].s()] ?: t["event"].s().lowercase().replaceFirstChar { it.uppercase() }, whenText(t["atMs"])) } }
    }
}

@Composable
private fun QuoteForm(b: Map<String, Any?>, act: Act, done: () -> Unit) = SeloCard {
    val cur = b["currency"]
    H(if (b["quote"] != null) "Revise quotation" else "Send quotation")
    Sub("Your rate × ${UNIT_PER[b["unit"].s()]}s is added automatically. SeloNaChipa adds its booking fee and works out the total.")
    val f = remember { mutableStateMapOf("chauffeur" to "", "outOfTown" to "", "delivery" to "", "driver" to "", "discount" to "", "tax" to "", "deposit" to "", "km" to "", "excess" to "", "late" to "", "note" to "") }
    @Composable fun F(k: String, label: String, kb: KeyboardType = KeyboardType.Decimal) = SeloField(label, f[k] ?: "", { f[k] = it }, keyboard = kb)
    if (b["chauffeur"] == true) F("chauffeur", "Driver charge (${cur ?: "ZMW"})")
    if (b["delivery"] != null) F("delivery", "Delivery & collection")
    F("outOfTown", "Out-of-town charge (optional)"); F("driver", "Additional driver (optional)"); F("discount", "Discount (optional)")
    b["feeNote"]?.let { Sub(it.s()) }
    F("tax", "Tax % (optional)"); F("deposit", "Refundable deposit (blank = vehicle default)")
    F("km", "Mileage per day (km)", KeyboardType.Number); F("excess", "Extra per km (optional)"); F("late", "Late return per hour (optional)")
    SeloField("Note to the customer", f["note"] ?: "", { f["note"] = it }, singleLine = false)
    PrimaryButton(if (b["quote"] != null) "Send updated quotation" else "Send quotation", loading = act.busy) {
        val quote = buildMap<String, Any?> {
            toMinor(f["chauffeur"]!!)?.let { put("chauffeurMinor", it) }; toMinor(f["delivery"]!!)?.let { put("deliveryMinor", it) }
            toMinor(f["outOfTown"]!!)?.let { put("outOfTownMinor", it) }; toMinor(f["driver"]!!)?.let { put("additionalDriverMinor", it) }
            toMinor(f["discount"]!!)?.let { put("discountMinor", it) }; f["tax"]!!.toDoubleOrNull()?.let { put("taxPct", it) }
            toMinor(f["deposit"]!!)?.let { put("depositMinor", it) }; f["km"]!!.toIntOrNull()?.let { put("mileageKmPerDay", it) }
            toMinor(f["excess"]!!)?.let { put("excessPerKmMinor", it) }; toMinor(f["late"]!!)?.let { put("lateReturnPerHourMinor", it) }
            if (f["note"]!!.isNotBlank()) put("note", f["note"])
        }
        act.run("hire_quote", mapOf("id" to b["id"], "quote" to quote), "Quotation sent to the customer.") { done() }
    }
}

/* ================================================================== operator */

private val OP_DOCS = mapOf("idFront" to "ID · front", "idBack" to "ID · back", "registration" to "Company registration", "proofOfAddress" to "Proof of address", "taxCertificate" to "Tax certificate (optional)")
private val VEH_DOCS = mapOf("ownership" to "Ownership (white book)", "insurance" to "Insurance", "fitness" to "Fitness certificate", "roadTax" to "Road tax", "authority" to "Owner's authority letter")

@Composable
fun HireOperatorScreen(onBack: () -> Unit, go: (String) -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    val act = remember { Act(app, scope) }
    val (d, err, retry) = rememberAuto("hire_operatorGet")
    if (d == null) { Column { SeloHeader("Car hire operator", onBack = onBack); Loading(err, retry) }; return }
    val o = d["operator"].m()
    var kind by remember(o) { mutableStateOf(o["kind"]?.s() ?: "INDIVIDUAL") }
    var business by remember(o) { mutableStateOf(o["businessName"]?.s() ?: "") }
    var reg by remember(o) { mutableStateOf(o["registrationNo"]?.s() ?: "") }
    var tpin by remember(o) { mutableStateOf(o["tpin"]?.s() ?: "") }
    var town by remember(o) { mutableStateOf(o["town"]?.s() ?: "") }
    var address by remember(o) { mutableStateOf(o["address"]?.s() ?: "") }
    var about by remember(o) { mutableStateOf(o["description"]?.s() ?: "") }
    val docs = remember(o) { mutableStateMapOf<String, String>().apply { o["docs"].m().forEach { (k, v) -> put(k, v.s()) } } }
    var docKey by remember { mutableStateOf("") }
    var uploading by remember { mutableStateOf<String?>(null) }
    val pick = rememberPhotoSource("Document") { uri -> val k = docKey; uploading = k
        scope.launch { runCatching { app.backend.uploadPrivate("kyc", uri) }.onSuccess { docs[k] = it }.onFailure { app.fail(it.message) }; uploading = null } }
    val status = o["status"]?.s() ?: "NEW"
    val required = d["requiredDocs"].m()[kind].sl()
    AutoPage("Car hire operator", "Rent out your cars on SeloNaChipa", onBack) {
        if (d["open"] == false) { NoteBox("Car hire isn't open in your country yet. You'll be able to sign up here when it opens."); return@AutoPage }
        if (o.isNotEmpty()) SeloCard {
            StatusChip(STATUS_WORDS[status] ?: status, when (status) { "VERIFIED" -> Tone.OK; "REJECTED", "SUSPENDED" -> Tone.WARN; else -> Tone.INFO })
            o["reviewNote"]?.s()?.takeIf { it.isNotBlank() }?.let { Sub(it) }
            if (status == "VERIFIED") { Spacer(Modifier.height(8.dp)); PrimaryButton("My hire fleet") { go("hireFleet") } }
        }
        if (status == "VERIFIED") SeloCard {
            H("Your agreement terms"); Sub("Added to new rental agreements once SeloNaChipa approves them.")
            o["clauses"].l().forEach { c -> KvRow(c["text"].s().take(60), STATUS_WORDS[c["status"].s()] ?: c["status"].s().lowercase()) }
            var clause by remember { mutableStateOf("") }
            SeloField("New term", clause, { clause = it }, singleLine = false)
            OutlineButton("Send for approval") { act.run("hire_clauseSubmit", mapOf("text" to clause)) { clause = ""; retry() } }
        }
        SeloCard {
            H("Who rents out the cars?")
            ChipLine(listOf("INDIVIDUAL" to "Individual", "COMPANY" to "Company"), kind) { kind = it }
            if (kind == "COMPANY") { SeloField("Company name", business, { business = it }); SeloField("Registration number", reg, { reg = it }) }
            SeloField("TPIN (optional)", tpin, { tpin = it }, keyboard = KeyboardType.Number)
            SeloField("Town", town, { town = it }); SeloField("Address", address, { address = it })
            SeloField("About your hire service (optional)", about, { about = it }, singleLine = false)
        }
        SeloCard {
            H("Documents")
            Sub("SeloNaChipa staff check these. They're never shown to customers.")
            (required + listOf("taxCertificate")).distinct().forEach { k ->
                DocTile((OP_DOCS[k] ?: k) + (if (uploading == k) " · uploading…" else if (k in required && docs[k] == null) " · required" else ""), docs[k] != null, Modifier.fillMaxWidth()) { docKey = k; pick() }
            }
        }
        val payload = { mapOf("kind" to kind, "businessName" to business, "registrationNo" to reg, "tpin" to tpin, "town" to town, "address" to address, "description" to about, "docs" to docs.toMap()) }
        PrimaryButton("Save", loading = act.busy, enabled = uploading == null && town.isNotBlank(), whyDisabled = "Enter your town.") { act.run("hire_operatorSave", payload(), "Saved.") { retry() } }
        if (status in listOf("NEW", "DRAFT", "REJECTED"))
            OutlineButton("Submit for verification", sub = "Staff review usually takes 1–3 working days") {
                act.run("hire_operatorSave", payload()) { act.run("hire_operatorSubmit", emptyMap(), "Submitted. We'll notify you when it's reviewed.") { retry() } }
            }
    }
}

@Composable
fun HireFleetScreen(onBack: () -> Unit, go: (String) -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    val act = remember { Act(app, scope) }
    val (d, err, retry) = rememberAuto("hire_myVehicles")
    var subFor by remember { mutableStateOf<String?>(null) }
    AutoPage("My hire fleet", null, onBack, trailing = { TextButton({ go("hireBookings/operator") }) { Text("Requests", color = Selo.Red) } }) {
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) { OutlineButton("Dashboard", Modifier.weight(1f)) { go("hireDashboard") }; PrimaryButton("Add a vehicle", Modifier.weight(1f)) { go("hireVehicleEdit/new") } }
        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            SeloChip("Walk-in hire", false) { go("hireWalkIn") }; SeloChip("Assistant", false) { go("hireAssistant") }; SeloChip("Team", false) { go("hireTeam") }; SeloChip("Profitability", false) { go("hireProfit") }; SeloChip("Owner agreements", false) { go("hireAgreements") } }
        d?.get("feeNote")?.let { NoteBox(it.s(), Tone.INFO) }
        if (d == null) Loading(err, retry)
        else if (d["vehicles"].l().isEmpty()) NoteBox("No vehicles yet. Add one, submit it for review, then choose a listing subscription.")
        else d["vehicles"].l().forEach { v ->
            val st = v["status"].s(); val sub = v["sub"].m(); val subSt = sub["status"]?.s() ?: "NONE"
            SeloCard {
                Row {
                    CarImage(v["coverUrl"]?.s(), Modifier.size(width = 96.dp, height = 72.dp)); Spacer(Modifier.width(10.dp))
                    Column(Modifier.weight(1f)) {
                        Text(v["title"].s(), fontWeight = FontWeight.Bold); Sub("${v["registration"].s()} · ${v["categoryName"].s()}")
                        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                            StatusChip(STATUS_WORDS[st] ?: st, if (st == "APPROVED") Tone.OK else if (st in listOf("REJECTED", "SUSPENDED")) Tone.WARN else Tone.INFO)
                            StatusChip(STATUS_WORDS[subSt] ?: subSt, if (v["listed"] == true) Tone.OK else Tone.GREY)
                        }
                        sub["untilMs"]?.let { if (it.n() > 0) Sub("Listed until ${whenText(it)}") }
                        v["reviewNote"]?.s()?.takeIf { it.isNotBlank() }?.let { Sub(it) }
                    }
                }
                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    val id = v["id"].s()
                    TextButton({ go("hireVehicleEdit/$id") }) { Text("Edit", color = Selo.Red) }
                    TextButton({ go("hireVehicleManage/$id") }) { Text("Manage", color = Selo.Red) }
                    if (st in listOf("DRAFT", "REJECTED")) TextButton({ act.run("hire_vehicleSubmit", mapOf("id" to id), "Submitted for review.") { retry() } }) { Text("Submit for review", color = Selo.Red) }
                    if (st in listOf("APPROVED", "PAUSED", "MAINTENANCE")) TextButton({ subFor = id }) { Text(if (v["listed"] == true) "Renew listing" else "Choose subscription", color = Selo.Red) }
                    if (st == "APPROVED") TextButton({ act.run("hire_vehicleStatus", mapOf("id" to id, "status" to "PAUSED"), "Paused. No new bookings.") { retry() } }) { Text("Pause", color = Selo.Red) }
                    if (st == "APPROVED") TextButton({ act.run("hire_vehicleStatus", mapOf("id" to id, "status" to "MAINTENANCE"), "Marked under maintenance.") { retry() } }) { Text("Maintenance", color = Selo.Red) }
                    if (st in listOf("PAUSED", "MAINTENANCE")) TextButton({ act.run("hire_vehicleStatus", mapOf("id" to id, "status" to "APPROVED"), "Taking bookings again.") { retry() } }) { Text("Resume", color = Selo.Red) }
                }
                if (subFor == v["id"]) SubscriptionPicker(v["id"].s(), act) { subFor = null; retry() }
            }
        }
    }
}

@Composable
private fun SubscriptionPicker(vehicleId: String, act: Act, done: () -> Unit) {
    val (q, err, retry) = rememberAuto("hire_subscriptionQuote", mapOf("id" to vehicleId), key = vehicleId)
    if (q == null) { Loading(err, retry); return }
    val opts = q["options"].l()
    if (opts.isEmpty()) { NoteBox(q["message"].s().ifBlank { "Subscription prices aren't set yet." }); return }
    var period by remember { mutableStateOf(opts.first()["period"].s()) }
    var count by remember { mutableIntStateOf(1) }
    var msisdn by remember { mutableStateOf("") }
    opts.forEach { o -> RadioCard(period == o["period"].s(), "${o["period"].s().lowercase().replaceFirstChar { it.uppercase() }} · ${money(o["priceMinor"], q["currency"])}", "Per vehicle. Not refundable.") { period = o["period"].s() } }
    val sel = opts.firstOrNull { it["period"] == period }
    val max = (sel?.get("maxCount") as? Number)?.toInt() ?: 1
    Text("How many ${period.lowercase()} periods?", fontSize = 12.sp, color = Selo.Mute)
    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(4.dp)) { (1..max).forEach { n -> SeloChip("$n", count == n) { count = n } } }
    Sub("Total ${money((sel?.get("priceMinor")).n() * count, q["currency"])}. Renewing early adds the time after the current expiry.")
    SeloField("Mobile money number (blank = your number)", msisdn, { msisdn = it }, keyboard = KeyboardType.Phone)
    PrimaryButton("Pay and list", loading = act.busy) { act.run("hire_subscriptionPay", buildMap { put("id", vehicleId); put("period", period); put("count", count.coerceAtMost(max)); if (msisdn.isNotBlank()) put("msisdn", msisdn) }, null) { done() } }
}

@Composable
fun HireVehicleEditScreen(idArg: String, onBack: () -> Unit, done: () -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    val act = remember { Act(app, scope) }
    val (cats, _, _) = rememberAuto("hire_categories")
    val (mine, _, _) = rememberAuto("hire_myVehicles", key = idArg)
    val cur = mine?.get("vehicles").l().firstOrNull { it["id"] == idArg }
    val f = remember { mutableStateMapOf<String, String>() }
    var fuel by remember { mutableStateOf("Petrol") }; var trans by remember { mutableStateOf("Automatic") }; var cat by remember { mutableStateOf("") }
    var ownership by remember { mutableStateOf("OWNER") }
    var selfDrive by remember { mutableStateOf(true) }; var chauffeur by remember { mutableStateOf(false) }; var delivery by remember { mutableStateOf(false) }
    val photos = remember { mutableStateListOf<String>() }          // existing stored paths
    val newPhotos = remember { mutableStateListOf<Uri>() }
    val docs = remember { mutableStateMapOf<String, String>() }
    var docKey by remember { mutableStateOf("") }; var uploading by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(cur) {
        val v = cur ?: return@LaunchedEffect
        f["make"] = v["make"].s(); f["model"] = v["model"].s(); f["year"] = v["year"].n().toString(); f["reg"] = v["registration"].s(); f["colour"] = v["colour"].s()
        f["seats"] = v["seats"].n().toString(); f["town"] = v["town"].s(); f["desc"] = v["description"].s()
        v["rates"].m().forEach { (k, x) -> f["rate_$k"] = (x.n() / 100).toString() }
        f["deposit"] = (v["depositMinor"].n() / 100).toString(); v["mileageKmPerDay"]?.let { f["km"] = it.n().toString() }; v["minDriverAge"]?.let { f["age"] = it.n().toString() }
        fuel = v["fuel"].s(); trans = v["transmission"].s(); cat = v["categoryId"].s(); selfDrive = v["selfDrive"] != false; chauffeur = v["chauffeur"] == true; delivery = v["delivery"] == true
        photos.clear(); photos.addAll(v["photoPaths"].sl())
        v["ev"].m()["rangeKm"]?.let { f["range"] = it.n().toString() }; v["ev"].m()["connector"]?.let { f["connector"] = it.s() }
    }
    val pickPhoto = rememberPhotoSource("Vehicle photo") { uri -> if (photos.size + newPhotos.size < 8) newPhotos.add(uri) else app.fail("Up to 8 photos.") }
    val pickDoc = rememberPhotoSource("Document") { uri -> val k = docKey; uploading = k
        scope.launch { runCatching { app.backend.uploadPrivate("kyc", uri) }.onSuccess { docs[k] = it }.onFailure { app.fail(it.message) }; uploading = null } }
    @Composable fun F(k: String, label: String, kb: KeyboardType = KeyboardType.Text) = SeloField(label, f[k] ?: "", { f[k] = it }, keyboard = kb)
    AutoPage(if (idArg == "new") "Add a hire vehicle" else "Edit vehicle", "Reviewed by SeloNaChipa before it's listed", onBack) {
        SeloCard {
            H("Category"); ChipLine(cats?.get("categories").l().map { it["id"].s() to it["name"].s() }, cat) { cat = it }
            F("make", "Make"); F("model", "Model"); F("year", "Year", KeyboardType.Number); F("reg", "Registration number"); F("colour", "Colour")
            F("seats", "Seats", KeyboardType.Number)
            ChipLine(listOf("Petrol", "Diesel", "Hybrid", "Plug-in hybrid", "Electric", "Gas").map { it to it }, fuel) { fuel = it }
            ChipLine(listOf("Automatic", "Manual").map { it to it }, trans) { trans = it }
            if (fuel == "Electric" || fuel == "Plug-in hybrid") { F("range", "Range on a full charge (km)", KeyboardType.Number); F("connector", "Charging connector (e.g. Type 2, CCS2)")
                F("minPct", "Return with at least (% charge, optional)", KeyboardType.Number); F("perPct", "Charge per missing % (optional)", KeyboardType.Decimal) }
            F("town", "Town / branch")
        }
        SeloCard {
            H("Rates (${cur?.get("currency")?.s() ?: "ZMW"})"); Sub("Set at least one. Customers see these; the quotation adds extras, tax and fees.")
            F("rate_HOUR", "Per hour (optional)", KeyboardType.Decimal); F("rate_DAY", "Per day", KeyboardType.Decimal); F("rate_WEEK", "Per week (optional)", KeyboardType.Decimal); F("rate_MONTH", "Per month (optional)", KeyboardType.Decimal)
            F("deposit", "Refundable deposit", KeyboardType.Decimal); F("km", "Mileage included per day (km, optional)", KeyboardType.Number); F("age", "Minimum driver age (optional)", KeyboardType.Number)
            CheckRow(selfDrive, { selfDrive = it }, "Self-drive"); CheckRow(chauffeur, { chauffeur = it }, "With a driver (chauffeur)"); CheckRow(delivery, { delivery = it }, "I can deliver and collect")
            SeloField("Description (optional)", f["desc"] ?: "", { f["desc"] = it.take(1000) }, singleLine = false)
            OutlineButton(if (act.busy) "Working…" else "Write it for me (AI draft)") {
                if (f["make"].isNullOrBlank() || f["model"].isNullOrBlank()) app.fail("Enter the make and model first.")
                else act.run("hire_aiDescribe", mapOf("make" to f["make"], "model" to f["model"], "year" to f["year"]?.toIntOrNull(), "colour" to f["colour"], "seats" to f["seats"]?.toIntOrNull(), "fuel" to fuel, "transmission" to trans,
                    "category" to cats?.get("categories").l().firstOrNull { it["id"] == cat }?.get("name")?.s(), "town" to f["town"], "selfDrive" to selfDrive, "chauffeur" to chauffeur, "delivery" to delivery,
                    "mileageKmPerDay" to f["km"]?.toIntOrNull(), "minDriverAge" to f["age"]?.toIntOrNull(), "rangeKm" to f["range"]?.toIntOrNull(), "connector" to f["connector"], "notes" to f["desc"])) { r ->
                    val d = r["description"].s()
                    if (d.isBlank()) app.fail("The assistant couldn't write a description. Please write one yourself.")
                    else { f["desc"] = d; app.info(r["note"]?.s()?.takeIf { it.isNotBlank() } ?: "Draft written. Check it and edit anything that isn't right.") }
                }
            }
            Sub("Written only from the details above. Anything you've typed in the description is used too.")
        }
        SeloCard {
            H("Photos (at least 3)"); Sub("Front, side and inside. ${photos.size + newPhotos.size} added.")
            OutlineButton("Add photo") { pickPhoto() }
            if (photos.isNotEmpty()) TextButton({ photos.clear(); newPhotos.clear() }) { Text("Remove all photos", color = Selo.Red) }
        }
        SeloCard {
            H("Documents"); Sub("Staff check these by eye. They're never shown to customers.")
            ChipLine(listOf("OWNER" to "I own it", "AUTHORISED" to "Owner authorised me"), ownership) { ownership = it }
            val have = cur?.get("docs").sl().toSet()
            (listOf("ownership", "insurance", "fitness", "roadTax") + if (ownership == "AUTHORISED") listOf("authority") else emptyList()).forEach { k ->
                val got = docs[k] != null || k in have
                DocTile((VEH_DOCS[k] ?: k) + (if (uploading == k) " · uploading…" else if (k in listOf("ownership", "insurance", "authority") && !got) " · required" else ""), got, Modifier.fillMaxWidth()) { docKey = k; pickDoc() }
            }
        }
        mine?.get("feeNote")?.let { NoteBox(it.s(), Tone.INFO) }
        PrimaryButton("Save vehicle", loading = act.busy || uploading != null, enabled = cat.isNotBlank() && (f["rate_DAY"] ?: f["rate_HOUR"] ?: "").isNotBlank(), whyDisabled = "Choose a category and set a rate.") {
            scope.launch {
                val uploaded = runCatching { if (newPhotos.isEmpty()) emptyList() else app.backend.uploadMedia(newPhotos.toList()) {} }.getOrElse { app.fail(it.message); return@launch }
                val rates = listOf("HOUR", "DAY", "WEEK", "MONTH").mapNotNull { u -> toMinor(f["rate_$u"] ?: "")?.let { u to it } }.toMap()
                val data = buildMap<String, Any?> {
                    if (idArg != "new") put("id", idArg)
                    put("categoryId", cat); put("make", f["make"]); put("model", f["model"]); put("year", f["year"]?.toIntOrNull()); put("registration", f["reg"]); put("colour", f["colour"])
                    put("seats", f["seats"]?.toIntOrNull()); put("fuel", fuel); put("transmission", trans); put("town", f["town"]); put("rates", rates)
                    put("depositMinor", toMinor(f["deposit"] ?: "") ?: 0); put("mileageKmPerDay", f["km"]?.toIntOrNull()); put("minDriverAge", f["age"]?.toIntOrNull())
                    put("selfDrive", selfDrive); put("chauffeur", chauffeur); put("delivery", delivery); put("description", f["desc"]); put("ownership", ownership)
                    put("photos", photos.toList() + uploaded); put("docs", docs.toMap())
                    if (fuel == "Electric" || fuel == "Plug-in hybrid") { put("ev", mapOf("rangeKm" to f["range"]?.toIntOrNull(), "connector" to f["connector"]))
                        put("evPolicy", mapOf("minReturnPct" to f["minPct"]?.toIntOrNull(), "chargePerPctMinor" to toMinor(f["perPct"] ?: ""))) }
                }
                act.run("hire_vehicleSave", data, "Saved. Submit it for review from My hire fleet.") { done() }
            }
        }
    }
}

@Composable
private fun DocumentsCard(id: String, state: String, paid: Boolean) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    val uri = androidx.compose.ui.platform.LocalUriHandler.current
    var busy by remember { mutableStateOf(false) }
    fun open(kind: String) { if (busy) return; busy = true
        scope.launch { runCatching { app.backend.auto("hire_document", mapOf("id" to id, "kind" to kind)) }.onSuccess { r -> r["url"]?.s()?.let { uri.openUri(it) } ?: app.fail("The document couldn't be opened.") }.onFailure { app.fail(it.message) }; busy = false } }
    SeloCard {
        H("Documents")
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            SeloChip("Quotation", false) { open("quotation") }
            if (state !in listOf("PENDING_OPERATOR", "AVAILABILITY_CONFIRMED", "QUOTED")) SeloChip("Invoice", false) { open("invoice") }
            if (paid) SeloChip("Receipt", false) { open("receipt") }
        }
        Sub("PDFs open in your browser; share them with the customer from there.")
    }
}

@Composable
fun HireWalkInScreen(onBack: () -> Unit, go: (String) -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    val act = remember { Act(app, scope) }
    val (mine, err, retry) = rememberAuto("hire_myVehicles")
    var vid by remember { mutableStateOf("") }; var name by remember { mutableStateOf("") }; var phone by remember { mutableStateOf("") }
    var unit by remember { mutableStateOf("DAY") }; var count by remember { mutableStateOf("1") }; var start by remember { mutableStateOf<LocalDate?>(null) }; var hour by remember { mutableIntStateOf(java.time.LocalTime.now(LUSAKA).hour) }
    var chauffeur by remember { mutableStateOf(false) }; var driverFee by remember { mutableStateOf("") }; var discount by remember { mutableStateOf("") }; var tax by remember { mutableStateOf("") }; var deposit by remember { mutableStateOf("") }
    AutoPage("New walk-in hire", "Book a customer at your counter", onBack) {
        if (mine == null) { Loading(err, retry); return@AutoPage }
        val cars = mine["vehicles"].l().filter { it["listed"] == true }
        if (cars.isEmpty()) { NoteBox("No car can be hired right now. A car needs approval and a paid listing subscription."); return@AutoPage }
        SeloCard { H("Vehicle"); cars.forEach { v -> RadioCard(vid == v["id"], v["title"].s(), "${v["registration"].s()} · " + v["rates"].m().entries.joinToString { "${it.key.lowercase()} ${moneyShort(it.value, v["currency"])}" }) { vid = v["id"].s() } } }
        val car = cars.firstOrNull { it["id"] == vid }
        SeloCard {
            H("Customer"); SeloField("Full name", name, { name = it }); SeloField("Mobile money number", phone, { phone = it }, keyboard = KeyboardType.Phone)
            Sub("If they have a SeloNaChipa account with this number, the booking also appears in their app.")
        }
        SeloCard {
            H("Period")
            val units = car?.get("rates").m().keys.toList().ifEmpty { listOf("DAY") }
            ChipLine(units.map { it to (UNIT_LABEL[it] ?: it) }, unit) { unit = it }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                DateField("Start (blank = today)", start?.let { atHour(it, hour) }, Modifier.weight(1f)) { start = it }
                SeloField("Hour", hour.toString(), { hour = it.toIntOrNull()?.coerceIn(0, 23) ?: hour }, Modifier.width(90.dp), keyboard = KeyboardType.Number) }
            SeloField("Number of ${UNIT_PER[unit]}s", count, { count = it.filter(Char::isDigit).take(3) }, keyboard = KeyboardType.Number)
            if (car?.get("chauffeur") == true) { CheckRow(chauffeur, { chauffeur = it }, "With a driver"); if (chauffeur) SeloField("Driver charge", driverFee, { driverFee = it }, keyboard = KeyboardType.Decimal) }
            SeloField("Discount (optional)", discount, { discount = it }, keyboard = KeyboardType.Decimal); SeloField("Tax % (optional)", tax, { tax = it }, keyboard = KeyboardType.Decimal)
            SeloField("Deposit (blank = vehicle default)", deposit, { deposit = it }, keyboard = KeyboardType.Decimal)
        }
        PrimaryButton("Create booking and quotation", enabled = car != null && name.isNotBlank() && phone.isNotBlank(), loading = act.busy, whyDisabled = "Choose a car and enter the customer's name and number.") {
            val startMs = start?.let { atHour(it, hour) } ?: System.currentTimeMillis()
            val n = count.toIntOrNull()?.coerceAtLeast(1) ?: 1
            act.run("hire_walkIn", mapOf("vehicleId" to vid, "customerName" to name, "customerPhone" to phone, "unit" to unit, "startMs" to startMs, "endMs" to startMs + n * (UNIT_MS[unit] ?: 86_400_000L), "chauffeur" to chauffeur,
                "quote" to buildMap { toMinor(driverFee)?.let { put("chauffeurMinor", it) }; toMinor(discount)?.let { put("discountMinor", it) }; tax.toDoubleOrNull()?.let { put("taxPct", it) }; toMinor(deposit)?.let { put("depositMinor", it) } })) { r ->
                go("hireBooking/${r["id"].s()}") }
        }
    }
}
