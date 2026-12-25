package selo.Nachipa01.ui.screens.auto

import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.theme.Selo
import java.time.LocalDate
import java.time.ZoneOffset

/* Car hire Phase 2 in the booking screen: driver details, agreement and signatures, inspections, return, disputes, paid cancellation. */

private val ZONES = listOf("front_bumper", "bonnet", "windscreen", "roof", "rear_bumper", "boot", "rear_window", "left_front_door", "left_rear_door", "left_wing",
    "right_front_door", "right_rear_door", "right_wing", "left_mirror", "right_mirror", "wheels_tyres", "lights", "interior_seats", "dashboard", "boot_interior")
private val TYPES = listOf("scratch", "dent", "crack", "chip", "missing", "stain", "tear", "other")
private val CHECKS = listOf("spare_wheel", "jack", "warning_triangles", "fire_extinguisher", "first_aid", "documents_in_car", "keys_count", "clean_interior", "lights_working", "ac_working")
private val DED_KINDS = listOf("damage", "fuel", "late", "excess_km", "cleaning", "traffic_fine", "other")
private fun words(s: String) = s.replace('_', ' ').replaceFirstChar { it.uppercase() }
private fun minorOf(s: String): Long? = s.trim().replace(",", "").toDoubleOrNull()?.let { Math.round(it * 100) }

@Composable
internal fun HireOpsSection(b: Map<String, Any?>, isOperator: Boolean, act: Act, reload: () -> Unit) {
    val state = b["state"].s(); val id = b["id"].s(); val cur = b["currency"]
    val walkIn = isOperator && b["walkIn"] == true   // the operator completes the customer's steps in person
    val fc: Map<String, Any?> = if (walkIn) mapOf("forCustomer" to true) else emptyMap()
    val done: (Map<String, Any?>) -> Unit = { reload() }
    when (state) {
        "PAYMENT_CONFIRMED", "AGREEMENT_PENDING" -> {
            if ((!isOperator || walkIn) && (state == "PAYMENT_CONFIRMED" || b["driverSubmitted"] != true)) DriverForm(id, b["chauffeur"] == true, act, done, fc)
            else if (isOperator && !walkIn && state == "PAYMENT_CONFIRMED") NoteBox("Paid. Waiting for the customer's driver details; the rental agreement is created from them.", Tone.OK)
            if (state == "AGREEMENT_PENDING") { if (isOperator && b["chauffeur"] != true) DriverDetails(id); if (walkIn) AgreementCard(id, act, done, fc, "Customer signs here (in person)"); AgreementCard(id, act, done) }
        }
        "READY_FOR_COLLECTION" -> {
            if (!isOperator) TrackingCard(id, false)
            if (isOperator) InspectionForm(id, "pre", null, act, done)
            if (walkIn) { InspectionView(id); PrimaryButton("Customer confirmed the inspection · hand over", loading = act.busy) { act.run("hire_handover", mapOf("id" to id) + fc, "The hire has started.", done) } }
            else { InspectionView(id); PrimaryButton("Confirm inspection and collect the car", loading = act.busy) { act.run("hire_handover", mapOf("id" to id), "The hire has started. Drive safely.", done) } }
        }
        "ACTIVE", "RETURN_OVERDUE" -> {
            TrackingCard(id, isOperator)
            if (state == "RETURN_OVERDUE") NoteBox(if (isOperator) "The car is overdue. Contact the customer; late charges from the agreement apply." else "Your return is overdue. Return the car or contact the operator; late charges may apply.", Tone.WARN)
            if (isOperator) InspectionForm(id, "post", b["quote"].m()["depositMinor"].n(), act, done) else InspectionView(id)
        }
        "RETURN_INSPECTION" -> {
            InspectionView(id)
            SeloCard {
                H("Deductions from the deposit")
                val ded = b["deductions"].l()
                if (ded.isEmpty()) Sub("None. The full deposit is refunded.") else ded.forEach { KvRow(it["label"].s(), money(it["amountMinor"], cur)) }
                KvRow("Deposit refund", money(b["quote"].m()["depositMinor"].n() - b["deductionsMinor"].n(), cur), strong = true)
                Sub("Accepted automatically ${hoursLeft(b["acceptByMs"]).let { if (it == "expired") "soon" else "in $it" }} if you don't respond.")
            }
            if (!isOperator || walkIn) {
                PrimaryButton(if (walkIn) "Customer accepts · finish" else "Accept and finish", loading = act.busy) { act.run("hire_returnAccept", mapOf("id" to id) + fc, "Done. The deposit refund is on its way.", done) }
                DisputeBox(id, act, done)
            } else NoteBox("Waiting for the customer to accept. Your share is credited to your Selo Ledger balance as soon as they do.", Tone.INFO)
        }
        "DISPUTED" -> NoteBox("SeloNaChipa is reviewing this booking. The money stays held until it's decided; both of you are notified.", Tone.WARN)
        "COMPLETED" -> b["settlement"].m().takeIf { it.isNotEmpty() }?.let { s -> SeloCard {
            H("Settled")
            if (isOperator) { KvRow("Credited to your Selo Ledger", money(s["operatorMinor"], cur), strong = true); KvRow("SeloNaChipa commission", money(s["commissionMinor"], cur)) }
            KvRow("Deposit refunded", money(s["refundMinor"], cur)); if (s["deductionsMinor"].n() > 0) KvRow("Deducted from the deposit", money(s["deductionsMinor"], cur))
        } }
    }
    if (state in listOf("PAYMENT_CONFIRMED", "AGREEMENT_PENDING", "READY_FOR_COLLECTION")) PaidCancel(id, isOperator, cur, act, done)
    if (!isOperator && state in listOf("PAYMENT_CONFIRMED", "AGREEMENT_PENDING", "READY_FOR_COLLECTION", "ACTIVE", "RETURN_OVERDUE") ) DisputeBox(id, act, done, small = true)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun DatePick(label: String, ms: Long?, onPick: (Long) -> Unit) {
    var open by remember { mutableStateOf(false) }
    OutlineButton(if (ms == null) label else "$label: ${java.time.Instant.ofEpochMilli(ms).atZone(ZoneOffset.UTC).toLocalDate()}") { open = true }
    if (open) {
        val st = rememberDatePickerState(initialSelectedDateMillis = ms ?: System.currentTimeMillis())
        DatePickerDialog(onDismissRequest = { open = false }, confirmButton = { TextButton(onClick = { st.selectedDateMillis?.let(onPick); open = false }) { Text("OK") } },
            dismissButton = { TextButton(onClick = { open = false }) { Text("Cancel") } }) { DatePicker(st, showModeToggle = true) }
    }
}

@Composable
private fun DriverForm(id: String, chauffeur: Boolean, act: Act, done: (Map<String, Any?>) -> Unit, extra: Map<String, Any?> = emptyMap()) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    val f = remember { mutableStateMapOf<String, String>() }
    var expiry by remember { mutableStateOf<Long?>(null) }; var dob by remember { mutableStateOf<Long?>(null) }
    val photos = remember { mutableStateMapOf<String, String>() }
    var which by remember { mutableStateOf("") }; var uploading by remember { mutableStateOf(false) }
    val pick = rememberPhotoSource("Driving licence") { uri -> val k = which; uploading = true
        scope.launch { runCatching { app.backend.uploadPrivate("kyc", uri) }.onSuccess { photos[k] = it }.onFailure { app.fail(it.message) }; uploading = false } }
    SeloCard {
        H(if (chauffeur) "Next of kin" else "Driver details"); Sub("Kept encrypted. Only the operator and SeloNaChipa staff can see them.")
        if (!chauffeur) {
            SeloField("Driver's full name", f["name"] ?: "", { f["name"] = it }); SeloField("Licence number", f["lic"] ?: "", { f["lic"] = it }); SeloField("Licence class", f["cls"] ?: "", { f["cls"] = it })
            DatePick("Licence expiry", expiry) { expiry = it }; DatePick("Date of birth", dob) { dob = it }
            DocTile("Licence · front" + if (photos["f"] == null) " · required" else "", photos["f"] != null, Modifier.fillMaxWidth()) { which = "f"; pick() }
            DocTile("Licence · back" + if (photos["b"] == null) " · required" else "", photos["b"] != null, Modifier.fillMaxWidth()) { which = "b"; pick() }
        }
        SeloField("Next of kin name", f["nk"] ?: "", { f["nk"] = it }); SeloField("Next of kin phone", f["np"] ?: "", { f["np"] = it }, keyboard = KeyboardType.Phone)
        SeloField("Relationship", f["nr"] ?: "", { f["nr"] = it })
        PrimaryButton("Save details", loading = act.busy || uploading) {
            act.run("hire_driverSave", buildMap {
                putAll(extra); put("id", id); put("nextOfKin", mapOf("name" to f["nk"], "phone" to f["np"], "relation" to f["nr"]))
                if (!chauffeur) { put("fullName", f["name"]); put("licenceNo", f["lic"]); put("licenceClass", f["cls"]); put("licenceExpiryMs", expiry); put("dobMs", dob); put("licenceFront", photos["f"]); put("licenceBack", photos["b"]) }
            }, "Saved. The rental agreement is ready to sign.", done)
        }
    }
}

@Composable
private fun DriverDetails(id: String) {
    val (d, err, retry) = rememberAuto("hire_driverGet", mapOf("id" to id), key = id)
    SeloCard {
        H("Driver")
        if (d == null) { if (err != null) Sub(err) else Sub("Loading…"); return@SeloCard }
        val x = d["details"].m(); val dr = x["driver"].m(); val nk = x["nextOfKin"].m()
        if (dr.isNotEmpty()) { KvRow("Name", dr["fullName"].s()); KvRow("Licence", "${dr["licenceNo"].s()} · class ${dr["licenceClass"].s()}"); KvRow("Valid until", whenText(dr["licenceExpiryMs"]))
            val uri = LocalUriHandler.current
            dr["licenceFrontUrl"]?.s()?.let { TextButton({ uri.openUri(it) }) { Text("Licence front", color = Selo.Red) } }; dr["licenceBackUrl"]?.s()?.let { TextButton({ uri.openUri(it) }) { Text("Licence back", color = Selo.Red) } } }
        KvRow("Next of kin", "${nk["name"].s()} (${nk["relation"].s()}) · ${nk["phone"].s()}")
    }
}

@Composable
private fun AgreementCard(id: String, act: Act, done: (Map<String, Any?>) -> Unit, extra: Map<String, Any?> = emptyMap(), title: String = "Rental agreement") {
    val (d, err, retry) = rememberAuto("hire_agreement", mapOf("id" to id), key = id)
    val a = d?.get("agreement").m()
    var name by remember { mutableStateOf("") }; var ok by remember { mutableStateOf(false) }
    val uri = LocalUriHandler.current
    SeloCard {
        H(title)
        if (d == null) { Loading(err, retry); return@SeloCard }
        if (a.isEmpty()) { Sub("Being prepared…"); TextButton({ retry() }) { Text("Refresh", color = Selo.Red) }; return@SeloCard }
        a["sections"].l().forEach { s -> Text(s["title"].s(), fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = 6.dp)); s["body"].sl().forEach { Text(it, fontSize = 12.5.sp) } }
        a["pdfUrl"]?.s()?.let { u -> TextButton({ uri.openUri(u) }) { Text("Open PDF (v${a["version"].n()})", color = Selo.Red) } }
        val sigs = a["signatures"].m()
        listOf("customer" to "Customer", "operator" to "Operator").forEach { (k, l) -> KvRow(l, sigs[k].m()["name"]?.s()?.let { "Signed by $it · ${whenText(sigs[k].m()["atMs"])}" } ?: "Not signed") }
        SeloField("Type your full name to sign", name, { name = it })
        CheckRow(ok, { ok = it }, "I have read and accept this agreement")
        PrimaryButton("Sign agreement", enabled = ok && name.trim().length >= 3, loading = act.busy, whyDisabled = "Type your name and tick the box.") {
            act.run("hire_sign", mapOf("id" to id, "name" to name.trim(), "accept" to true, "version" to a["version"], "hash" to a["hash"]) + extra, "Signed.") { retry(); done(it) }
        }
    }
}

@Composable
private fun InspectionForm(id: String, stage: String, depositMinor: Long?, act: Act, done: (Map<String, Any?>) -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    var odo by remember { mutableStateOf("") }; var fuel by remember { mutableIntStateOf(8) }; var note by remember { mutableStateOf("") }
    val photos = remember { mutableStateListOf<String>() }; var uploading by remember { mutableStateOf(false) }
    val marks = remember { mutableStateListOf<Map<String, Any?>>() }
    var zone by remember { mutableStateOf(ZONES.first()) }; var type by remember { mutableStateOf(TYPES.first()) }
    val checks = remember { mutableStateMapOf<String, Boolean>() }
    val ded = remember { mutableStateListOf<Map<String, Any?>>() }
    var dKind by remember { mutableStateOf("fuel") }; var dLabel by remember { mutableStateOf("") }; var dAmt by remember { mutableStateOf("") }
    val pick = rememberPhotoSource("Inspection photo") { uri -> uploading = true
        scope.launch { runCatching { app.backend.uploadPrivate("kyc", uri) }.onSuccess { photos.add(it) }.onFailure { app.fail(it.message) }; uploading = false } }
    SeloCard {
        H(if (stage == "pre") "Pick-up inspection" else "Return inspection")
        SeloField("Odometer (km)", odo, { odo = it.filter(Char::isDigit) }, keyboard = KeyboardType.Number)
        Text("Fuel / charge: $fuel/8", fontSize = 12.sp, color = Selo.Mute)
        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(4.dp)) { (0..8).forEach { n -> SeloChip("$n/8", fuel == n) { fuel = n } } }
        OutlineButton("Add photo (${photos.size}, at least 4)") { pick() }
        H("Damage diagram", 13)
        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(4.dp)) { ZONES.forEach { z -> SeloChip(words(z), zone == z) { zone = z } } }
        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(4.dp)) { TYPES.forEach { t -> SeloChip(words(t), type == t) { type = t } } }
        TextButton({ marks.add(mapOf("zone" to zone, "type" to type)) }) { Text("Mark ${words(type).lowercase()} on ${words(zone).lowercase()}", color = Selo.Red) }
        marks.forEachIndexed { i, m -> Row { Text("• ${words(m["zone"].s())}: ${m["type"].s()}", Modifier.weight(1f), fontSize = 13.sp); Text("remove", color = Selo.Red, fontSize = 12.sp, modifier = Modifier.clickable { marks.removeAt(i) }) } }
        H("Checklist", 13)
        CHECKS.forEach { k -> CheckRow(checks[k] == true, { checks[k] = it }, words(k)) }
        SeloField("Notes (optional)", note, { note = it }, singleLine = false)
        if (stage == "post") {
            H("Deductions (deposit ${money(depositMinor, null)})", 13)
            Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(4.dp)) { DED_KINDS.forEach { k -> SeloChip(words(k), dKind == k) { dKind = k } } }
            SeloField("Description", dLabel, { dLabel = it }); SeloField("Amount", dAmt, { dAmt = it }, keyboard = KeyboardType.Decimal)
            TextButton({ minorOf(dAmt)?.let { ded.add(mapOf("kind" to dKind, "label" to dLabel.ifBlank { words(dKind) }, "amountMinor" to it)); dLabel = ""; dAmt = "" } }) { Text("Add deduction", color = Selo.Red) }
            ded.forEachIndexed { i, d -> Row { Text("• ${d["label"].s()} · ${money(d["amountMinor"], null)}", Modifier.weight(1f), fontSize = 13.sp); Text("remove", color = Selo.Red, fontSize = 12.sp, modifier = Modifier.clickable { ded.removeAt(i) }) } }
            Sub("Late return and extra distance are worked out from the agreement and shown to the customer as suggestions. A damage deduction needs new damage marked above.")
        }
        PrimaryButton(if (stage == "pre") "Save pick-up inspection" else "Save return inspection", enabled = photos.size >= 4 && odo.isNotBlank(), loading = act.busy || uploading, whyDisabled = "Enter the odometer and add at least 4 photos.") {
            act.run("hire_inspect", mapOf("id" to id, "stage" to stage, "inspection" to mapOf("odometerKm" to odo.toLongOrNull(), "fuel" to fuel, "photos" to photos.toList(), "marks" to marks.toList(),
                "checklist" to checks.toMap(), "note" to note), "deductions" to ded.toList()), if (stage == "pre") "Saved. The customer confirms it to collect the car." else "Saved. The customer has been asked to review it.", done)
        }
    }
}

@Composable
private fun InspectionView(id: String) {
    val (d, err, retry) = rememberAuto("hire_inspections", mapOf("id" to id), key = id)
    val uri = LocalUriHandler.current
    if (d == null) { Loading(err, retry); return }
    listOf("pre" to "Pick-up inspection", "post" to "Return inspection").forEach { (k, l) ->
        val x = d[k].m(); if (x.isEmpty()) return@forEach
        SeloCard {
            H(l); KvRow("Odometer", "${x["odometerKm"].n()} km"); KvRow("Fuel / charge", "${x["fuel"].n()}/8")
            x["marks"].l().forEach { m -> Text("• ${words(m["zone"].s())}: ${m["type"].s()}${m["note"]?.s()?.let { " — $it" } ?: ""}", fontSize = 13.sp) }
            if (k == "post") { x["newDamages"].l().takeIf { it.isNotEmpty() }?.let { Text("New since pick-up: " + it.joinToString { m -> "${words(m["zone"].s())} ${m["type"].s()}" }, color = Selo.Red, fontSize = 13.sp) }
                x["suggested"].l().forEach { s -> KvRow("Suggested: ${s["label"].s()}", money(s["amountMinor"], null)) } }
            Row(Modifier.horizontalScroll(rememberScrollState())) { x["photoUrls"].sl().forEachIndexed { i, u -> TextButton({ uri.openUri(u) }) { Text("Photo ${i + 1}", color = Selo.Red) } } }
        }
    }
}

@Composable
private fun DisputeBox(id: String, act: Act, done: (Map<String, Any?>) -> Unit, small: Boolean = false) {
    var open by remember { mutableStateOf(false) }; var reason by remember { mutableStateOf("") }
    if (!open) { TextButton({ open = true }) { Text(if (small) "Report a problem" else "Dispute the deductions", color = Selo.Red) }; return }
    SeloCard {
        H("Tell SeloNaChipa what's wrong"); Sub("The money stays held while we review. Both sides are heard.")
        SeloField("What happened?", reason, { reason = it }, singleLine = false)
        PrimaryButton("Send to SeloNaChipa", enabled = reason.trim().length >= 10, loading = act.busy, whyDisabled = "Explain in at least 10 characters.") { act.run("hire_dispute", mapOf("id" to id, "reason" to reason.trim()), "Sent. We'll get back to you.", done) }
    }
}

@Composable
private fun PaidCancel(id: String, isOperator: Boolean, cur: Any?, act: Act, done: (Map<String, Any?>) -> Unit) {
    var open by remember { mutableStateOf(false) }
    if (!open) { TextButton({ open = true }) { Text("Cancel this paid booking", color = Selo.Red) }; return }
    val (q, err, retry) = rememberAuto("hire_cancelQuote", mapOf("id" to id), key = id)
    SeloCard {
        H("Cancel booking")
        if (q == null) { Loading(err, retry); return@SeloCard }
        KvRow("Refund to the customer", money(q["refundMinor"], cur), strong = true)
        if (q["operatorFeeMinor"].n() > 0) KvRow("Cancellation fee (to the operator)", money(q["operatorFeeMinor"], cur))
        if (q["platformKeepsMinor"].n() > 0) KvRow("Booking fee (not refunded)", money(q["platformKeepsMinor"], cur))
        if (isOperator) Sub("Cancelling a paid booking refunds the customer in full and may affect your rating.")
        PrimaryButton("Confirm cancellation", loading = act.busy) { act.run("hire_cancelPaid", mapOf("id" to id, "confirm" to true), "Cancelled. The refund is on its way.", done) }
    }
}

@Composable
fun HireDashboardScreen(onBack: () -> Unit, go: (String) -> Unit) {
    val (d, err, retry) = rememberAuto("hire_operatorDashboard")
    AutoPage("Hire dashboard", null, onBack) {
        if (d == null) { Loading(err, retry); return@AutoPage }
        val cur = d["currency"]; val c = d["counts"].m()
        SeloCard {
            H("Money"); KvRow("Earned (settled)", money(d["earnedMinor"], cur), strong = true); KvRow("Held for active bookings", money(d["heldMinor"], cur))
            KvRow("Deposits held (customers' money)", money(d["depositsHeldMinor"], cur)); KvRow("Commission paid", money(d["commissionMinor"], cur))
        }
        SeloCard { H("Bookings"); listOf("PENDING_OPERATOR", "QUOTED", "AWAITING_PAYMENT", "PAYMENT_CONFIRMED", "AGREEMENT_PENDING", "READY_FOR_COLLECTION", "ACTIVE", "RETURN_OVERDUE", "RETURN_INSPECTION", "DISPUTED", "COMPLETED")
            .forEach { k -> if (c[k].n() > 0) KvRow(HIRE_STATE[k] ?: k, c[k].n().toString()) } }
        SeloCard { H("Upcoming pick-ups"); d["upcoming"].l().ifEmpty { listOf(emptyMap()) }.forEach { r -> if (r.isEmpty()) Sub("None.") else
            Text("${whenText(r["startMs"])} · ${r["vehicleTitle"].s()} · ${r["customerName"].s()}", fontSize = 13.sp, modifier = Modifier.clickable { go("hireBooking/${r["id"].s()}") }.padding(vertical = 4.dp)) } }
        SeloCard { H("Due back"); d["returns"].l().ifEmpty { listOf(emptyMap()) }.forEach { r -> if (r.isEmpty()) Sub("None.") else
            Text("${whenText(r["endMs"])} · ${r["vehicleTitle"].s()} · ${HIRE_STATE[r["state"].s()]}", fontSize = 13.sp, color = if (r["state"] == "RETURN_OVERDUE") Selo.Red else Selo.Ink,
                modifier = Modifier.clickable { go("hireBooking/${r["id"].s()}") }.padding(vertical = 4.dp)) } }
        PrimaryButton("New walk-in hire", sub = "Book a customer at your counter · payment request · invoice and receipt") { go("hireWalkIn") }
        OutlineButton("Agreement terms", sub = "Add your own terms for SeloNaChipa to approve") { go("hireOperator") }
    }
}

/** Phase 3: location sharing during the hire. The renter agrees (or stops); the operator sees honest status and the last point. */
@Composable
private fun TrackingCard(id: String, isOperator: Boolean) {
    val app = LocalAppState.current
    val ctx = androidx.compose.ui.platform.LocalContext.current
    val scope = rememberCoroutineScope()
    val uri = LocalUriHandler.current
    var tick by remember { mutableIntStateOf(0) }
    val (d, err, retry) = rememberAuto("hire_trackView", mapOf("id" to id), key = id to tick)
    val perm = androidx.activity.compose.rememberLauncherForActivityResult(androidx.activity.result.contract.ActivityResultContracts.RequestMultiplePermissions()) { granted ->
        if (granted.values.any { it }) selo.Nachipa01.push.HireTrackingService.start(ctx, id) else app.fail("Location permission is off. Turn it on in Settings to share your location.")
    }
    LaunchedEffect(d) {
        val t = d?.get("tracking").m()
        if (!isOperator && t["consent"] == true && t["status"] != "STOPPED" && !selo.Nachipa01.push.HireTrackingService.running) {
            if (selo.Nachipa01.push.RiderOnlineService.hasLocation(ctx)) selo.Nachipa01.push.HireTrackingService.start(ctx, id)
        }
    }
    SeloCard {
        H("Location sharing")
        if (d == null) { Loading(err, retry); return@SeloCard }
        val t = d["tracking"].m(); val st = t["status"].s()
        StatusChip(t["label"].s(), when (st) { "LIVE" -> Tone.OK; "DELAYED" -> Tone.WARN; "OFFLINE", "PERMISSION_REVOKED", "NOT_CONSENTED" -> Tone.WARN; else -> Tone.GREY })
        t["lastTs"]?.let { if (it.n() > 0) KvRow("Last update", whenText(it)) }
        if (t["outside"] == true) NoteBox("Last reported outside the allowed area.", Tone.WARN)
        if (isOperator) {
            t["last"].m().takeIf { it.isNotEmpty() }?.let { p -> TextButton({ uri.openUri("https://www.openstreetmap.org/?mlat=${p["lat"]}&mlon=${p["lng"]}#map=15/${p["lat"]}/${p["lng"]}") }) { Text("Open last point on the map", color = Selo.Red) } }
            KvRow("Points in the last part of the trip", t["path"].l().size.toString())
            t["note"]?.s()?.let { Sub(it) }
        } else {
            Sub(d["notice"].s())
            if (t["consent"] == true) OutlineButton("Stop sharing my location") {
                scope.launch { runCatching { app.backend.auto("hire_trackConsent", mapOf("id" to id, "accept" to false)) }.onSuccess { selo.Nachipa01.push.HireTrackingService.stop(ctx); app.ok("Location sharing stopped. The operator has been told."); tick++ }.onFailure { app.fail(it.message) } }
            } else PrimaryButton("Agree and share my location") {
                scope.launch { runCatching { app.backend.auto("hire_trackConsent", mapOf("id" to id, "accept" to true, "version" to d["consentVersion"])) }.onSuccess {
                    perm.launch(arrayOf(android.Manifest.permission.ACCESS_FINE_LOCATION, android.Manifest.permission.ACCESS_COARSE_LOCATION)); tick++ }.onFailure { app.fail(it.message) } }
            }
            OutlineButton("SOS · emergency help", sub = "Opens Guardian: alerts SeloNaChipa and your trusted contacts") { app.navRequest.value = "guardian" }
        }
    }
}
