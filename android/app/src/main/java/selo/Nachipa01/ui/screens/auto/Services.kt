package selo.Nachipa01.ui.screens.auto

import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalUriHandler
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.theme.Selo

/* Automotive Services Marketplace (Phase 5): find a mechanic or roadside help, quotes, payment held until you confirm, job card. */

private fun wd(s: String) = s.replace('_', ' ').lowercase().replaceFirstChar { it.uppercase() }
private val JOB_TONE = mapOf("SETTLED" to Tone.OK, "PAID" to Tone.OK, "IN_PROGRESS" to Tone.INFO, "DISPUTED" to Tone.WARN, "CANCELLED" to Tone.GREY)

@Composable
fun ServicesHomeScreen(onBack: () -> Unit, go: (String) -> Unit) {
    val (cats, _, _) = rememberAuto("svc_categories")
    var cat by remember { mutableStateOf("") }
    var town by remember { mutableStateOf("") }
    var tick by remember { mutableIntStateOf(0) }
    val (res, err, retry) = rememberAuto("svc_search", buildMap { put("countryCode", "ZM"); if (cat.isNotBlank()) put("category", cat); if (town.isNotBlank()) put("town", town) }, key = cat to tick)
    AutoPage("Car services", "Mechanics, tyres, panel beaters, roadside help", onBack, trailing = { TextButton({ go("svcJobs/customer") }) { Text("My jobs", color = Selo.Red) } }) {
        PrimaryButton("Roadside help now", sub = "Breakdown, flat battery, flat tyre, towing") { go("svcRoadside") }
        OutlineButton("EV charging stations", sub = "Find a charger by connector · report if it's working") { go("evStations") }
        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            SeloChip("All", cat == "") { cat = "" }; cats?.get("categories").l().forEach { c -> SeloChip(c["name"].s(), cat == c["id"]) { cat = c["id"].s() } } }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { SeloField("Town", town, { town = it }, Modifier.weight(1f)); OutlineButton("Search", Modifier.width(110.dp)) { tick++ } }
        when {
            res == null -> Loading(err, retry)
            res["open"] == false -> NoteBox("Car services aren't open in your country yet.")
            res["providers"].l().isEmpty() -> NoteBox("No providers found. Try another category or town.")
            else -> res["providers"].l().forEach { p -> SeloCard(Modifier.clickable { go("svcProvider/${p["uid"].s()}") }) {
                Row { Column(Modifier.weight(1f)) { Text(p["name"].s(), fontWeight = FontWeight.Bold); Sub(listOfNotNull(p["town"].s(), p["km"]?.let { "${it} km" }, p["rating"].m()["avg"]?.let { "★ $it" }).joinToString(" · ")) }
                    if (p["evQualified"] == true) StatusChip("EV qualified", Tone.OK) }
                Sub(p["categories"].sl().joinToString { wd(it) })
                Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) { if (p["mobile"] == true) StatusChip("Comes to you", Tone.INFO); if (p["roadside"] == true) StatusChip("Roadside", Tone.INFO) }
            } }
        }
        OutlineButton("Offer car services", sub = "Register as a mechanic, workshop or roadside provider") { go("svcProviderSetup") }
    }
}

@Composable
private fun RequestForm(providerUid: String?, categories: List<Pair<String, String>>, modes: List<String>, ev: Boolean, go: (String) -> Unit) {
    val app = LocalAppState.current
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val act = remember { Act(app, scope) }
    var cat by remember { mutableStateOf(categories.firstOrNull()?.first ?: "roadside") }
    var mode by remember { mutableStateOf(modes.first()) }
    var desc by remember { mutableStateOf("") }; var make by remember { mutableStateOf("") }; var model by remember { mutableStateOf("") }; var reg by remember { mutableStateOf("") }
    var isEv by remember { mutableStateOf(ev) }; var address by remember { mutableStateOf("") }
    var locating by remember { mutableStateOf(false) }
    SeloCard {
        H(if (providerUid == null) "Ask for roadside help" else "Request a service")
        if (categories.size > 1) Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(4.dp)) { categories.forEach { (k, l) -> SeloChip(l, cat == k) { cat = k } } }
        if (modes.size > 1) Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) { modes.forEach { m -> SeloChip(when (m) { "WORKSHOP" -> "At the workshop"; "MOBILE" -> "Come to me"; else -> "Roadside" }, mode == m) { mode = m } } }
        SeloField("What's wrong?", desc, { desc = it }, singleLine = false)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { SeloField("Make", make, { make = it }, Modifier.weight(1f)); SeloField("Model", model, { model = it }, Modifier.weight(1f)) }
        SeloField("Registration (optional)", reg, { reg = it })
        CheckRow(isEv, { isEv = it }, "Electric or hybrid vehicle")
        if (mode != "WORKSHOP") SeloField("Where is the car? (landmark)", address, { address = it })
        PrimaryButton(if (providerUid == null) "Send to nearby help" else "Send request", enabled = desc.isNotBlank(), loading = act.busy || locating, whyDisabled = "Describe the problem.") {
            scope.launch {
                val at = if (mode != "WORKSHOP") { locating = true; selo.Nachipa01.ui.components.currentLocation(ctx).also { locating = false } } else null
                if (mode != "WORKSHOP" && at == null) { app.fail("Turn on location so the provider can find you."); return@launch }
                act.run("svc_request", buildMap {
                    if (providerUid != null) put("providerUid", providerUid); put("category", if (providerUid == null) "roadside" else cat); put("mode", if (providerUid == null) "ROADSIDE" else mode)
                    put("description", desc); put("vehicle", mapOf("make" to make, "model" to model, "registration" to reg, "ev" to isEv))
                    at?.let { put("location", mapOf("lat" to it.first, "lng" to it.second, "address" to address)) }
                }) { r -> go("svcJob/${r["id"].s()}") }
            }
        }
        if (providerUid == null) Sub("In danger? Call emergency services first. Your request goes to verified roadside providers near you; the first to accept sends a quotation.")
    }
}

@Composable
fun ServiceRoadsideScreen(onBack: () -> Unit, go: (String) -> Unit) =
    AutoPage("Roadside help", null, onBack) { RequestForm(null, listOf("roadside" to "Roadside"), listOf("ROADSIDE"), false, go); OutlineButton("SOS · emergency", sub = "Opens Guardian") { go("guardian") } }

@Composable
fun ServiceProviderScreen(uid: String, onBack: () -> Unit, go: (String) -> Unit) {
    val (d, err, retry) = rememberAuto("svc_provider", mapOf("uid" to uid), key = uid)
    val (cats, _, _) = rememberAuto("svc_categories")
    if (d == null) { Column { SeloHeader("Provider", onBack = onBack); Loading(err, retry) }; return }
    val p = d["provider"].m()
    val names = cats?.get("categories").l().associate { it["id"].s() to it["name"].s() }
    AutoPage(p["name"].s(), p["town"].s(), onBack) {
        SeloCard { if (p["description"].s().isNotBlank()) Text(p["description"].s(), fontSize = 13.sp); if (p["hours"].s().isNotBlank()) KvRow("Hours", p["hours"].s())
            p["rating"].m()["avg"]?.let { KvRow("Rating", "★ $it (${p["rating"].m()["count"].n()})") }; if (p["evQualified"] == true) NoteBox("Verified for high-voltage (EV) work.", Tone.OK) }
        if (d["catalog"].l().isNotEmpty()) SeloCard { H("Services and prices"); d["catalog"].l().forEach { i ->
            KvRow(i["title"].s(), when (i["priceType"]) { "FIXED" -> money(i["priceMinor"]); "FROM" -> "from " + money(i["priceMinor"]); else -> "on quotation" }) } }
        RequestForm(uid, p["categories"].sl().filter { it != "roadside" }.map { it to (names[it] ?: wd(it)) }.ifEmpty { listOf("mechanical" to "Mechanical") },
            listOfNotNull("WORKSHOP", if (p["mobile"] == true) "MOBILE" else null, if (p["roadside"] == true) "ROADSIDE" else null), false, go)
    }
}

@Composable
fun ServiceJobsScreen(asWho: String, onBack: () -> Unit, go: (String) -> Unit) {
    val (d, err, retry) = rememberAuto("svc_jobs", mapOf("as" to asWho), key = asWho)
    AutoPage(if (asWho == "provider") "Service jobs" else "My car service jobs", null, onBack) {
        if (d == null) { Loading(err, retry); return@AutoPage }
        if (d["jobs"].l().isEmpty()) NoteBox("No jobs yet.")
        d["jobs"].l().forEach { j -> SeloCard(Modifier.clickable { go("svcJob/${j["id"].s()}") }) {
            Row { Column(Modifier.weight(1f)) { Text(wd(j["category"].s()) + " · " + wd(j["mode"].s()), fontWeight = FontWeight.Bold)
                Sub(listOfNotNull(if (asWho == "provider") j["customerName"]?.s() else j["providerName"]?.s(), j["km"]?.let { "$it km away" }, whenText(j["createdAtMs"])).joinToString(" · ")) }
                StatusChip(j["label"].s(), JOB_TONE[j["state"].s()] ?: Tone.WARN) } } }
    }
}

@Composable
fun ServiceJobScreen(id: String, onBack: () -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    val act = remember { Act(app, scope) }
    val uri = LocalUriHandler.current
    var tick by remember { mutableIntStateOf(0) }
    val (d, err, retry) = rememberAuto("svc_job", mapOf("id" to id), key = id to tick)
    if (d == null) { Column { SeloHeader("Service job", onBack = onBack); Loading(err, retry) }; return }
    val j = d["job"].m(); val st = j["state"].s(); val cur = j["currency"]; val prov = j["isProvider"] == true
    val done: (Map<String, Any?>) -> Unit = { tick++ }
    AutoPage(wd(j["category"].s()), j["label"].s(), onBack) {
        SeloCard {
            StatusChip(j["label"].s(), JOB_TONE[st] ?: Tone.WARN)
            KvRow("Where", when (j["mode"]) { "WORKSHOP" -> "At the workshop"; "MOBILE" -> "At the customer"; else -> "Roadside" })
            j["vehicle"].m().let { v -> KvRow("Vehicle", listOf(v["make"].s(), v["model"].s(), v["registration"].s()).filter { it.isNotBlank() }.joinToString(" ") + if (v["ev"] == true) " · EV" else "") }
            Text(j["description"].s(), fontSize = 13.sp)
            j["location"].m().takeIf { it.isNotEmpty() }?.let { l -> TextButton({ uri.openUri("https://www.openstreetmap.org/?mlat=${l["lat"]}&mlon=${l["lng"]}#map=16/${l["lat"]}/${l["lng"]}") }) { Text("Open location on the map" + l["address"]?.s()?.takeIf { it.isNotBlank() }?.let { " ($it)" }.orEmpty(), color = Selo.Red) } }
            (if (prov) j["customerPhone"] else j["providerPhone"])?.s()?.takeIf { it.isNotBlank() }?.let { KvRow(if (prov) "Customer" else "Provider", "${if (prov) j["customerName"].s() else j["providerName"].s()} · $it") }
            j["deadlineMs"]?.let { if (it.n() > 0) KvRow("Time left", hoursLeft(it)) }
        }
        listOf("quote" to "Quotation", "extra" to "Extra work").forEach { (k, title) -> j[k].m().takeIf { it.isNotEmpty() }?.let { q -> SeloCard {
            H(title); q["reason"]?.s()?.let { Sub(it) }
            q["lines"].l().forEach { KvRow("${wd(it["kind"].s())}: ${it["label"].s()}", money(it["amountMinor"], cur)) }
            if (q["taxMinor"].n() > 0) KvRow("Tax", money(q["taxMinor"], cur)); KvRow("Total", money(q["payableMinor"], cur), strong = true)
            q["warrantyDays"]?.let { KvRow("Warranty", "${it.n()} days") }
            if (prov && q["commissionPreviewMinor"] != null) KvRow("Commission (on completion)", "− " + money(q["commissionPreviewMinor"], cur))
            if (q["declined"] == true) Sub("Declined by the customer.")
        } } }
        if (prov) {
            if (d["job"].m()["offered"] == true && st == "OPEN_ROADSIDE") PrimaryButton("Accept this job", loading = act.busy) { act.run("svc_claim", mapOf("id" to id), "It's yours. Send a quotation.", done) }
            if (st in listOf("REQUESTED", "QUOTED", "IN_PROGRESS")) SvcQuoteForm(id, st == "IN_PROGRESS", act, done)
            if (st == "PAID") PrimaryButton("Start work", loading = act.busy) { act.run("svc_start", mapOf("id" to id), null, done) }
            if (st in listOf("PAID", "IN_PROGRESS", "AWAITING_APPROVAL", "COMPLETED_BY_PROVIDER")) CardEntry(id, act, done)
            if (st == "IN_PROGRESS") { var sum by remember { mutableStateOf("") }; SeloField("Summary of work done", sum, { sum = it }, singleLine = false)
                PrimaryButton("Mark work done", loading = act.busy) { act.run("svc_complete", mapOf("id" to id, "summary" to sum), "The customer has been asked to confirm.", done) } }
        } else {
            if (st == "QUOTED") PrimaryButton("Accept quotation", loading = act.busy) { act.run("svc_accept", mapOf("id" to id, "version" to j["quoteVersion"]), "Accepted. Pay to confirm.", done) }
            if (st == "AWAITING_APPROVAL") Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                OutlineButton("Decline", Modifier.weight(1f)) { act.run("svc_accept", mapOf("id" to id, "version" to j["quoteVersion"], "decline" to true), "Declined.", done) }
                PrimaryButton("Approve", Modifier.weight(1.4f), loading = act.busy) { act.run("svc_accept", mapOf("id" to id, "version" to j["quoteVersion"]), "Approved. Pay for the extra work.", done) } }
            if (st == "AWAITING_PAYMENT") { var msisdn by remember { mutableStateOf("") }
                SeloField("Mobile money number (blank = yours)", msisdn, { msisdn = it }, keyboard = KeyboardType.Phone)
                PrimaryButton("Pay ${money(j["amountDueMinor"], cur)}", loading = act.busy) { act.run("svc_pay", buildMap { put("id", id); if (msisdn.isNotBlank()) put("msisdn", msisdn) }, null, done) }
                Sub("SeloNaChipa holds the money until you confirm the work is done.") }
            if (st == "COMPLETED_BY_PROVIDER") { var rating by remember { mutableIntStateOf(5) }
                j["summary"]?.s()?.let { if (it.isNotBlank()) NoteBox(it, Tone.INFO) }
                Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) { (1..5).forEach { n -> SeloChip("★".repeat(n), rating == n) { rating = n } } }
                PrimaryButton("Confirm the work is done", loading = act.busy) { act.run("svc_confirm", mapOf("id" to id, "rating" to rating), "Thanks! The provider has been paid.", done) } }
        }
        if (st in listOf("PAID", "IN_PROGRESS", "AWAITING_APPROVAL", "COMPLETED_BY_PROVIDER")) { var open by remember { mutableStateOf(false) }; var reason by remember { mutableStateOf("") }
            if (!open) TextButton({ open = true }) { Text("Report a problem", color = Selo.Red) } else SeloCard { SeloField("What's wrong?", reason, { reason = it }, singleLine = false)
                PrimaryButton("Send to SeloNaChipa", enabled = reason.length >= 10, loading = act.busy, whyDisabled = "At least 10 characters.") { act.run("svc_dispute", mapOf("id" to id, "reason" to reason), "Sent. The money stays held while we review.", done) } } }
        if (st in listOf("REQUESTED", "OPEN_ROADSIDE", "QUOTED", "AWAITING_PAYMENT", "PAID")) TextButton({ act.run("svc_cancel", mapOf("id" to id), "Cancelled.", done) }) { Text(if (st == "PAID") "Cancel (full refund)" else "Cancel", color = Selo.Red) }
        j["settlement"].m().takeIf { it.isNotEmpty() }?.let { s -> SeloCard { H("Settled"); if (prov) KvRow("Paid to you", money(s["providerMinor"], cur), strong = true); if (s["refundMinor"].n() > 0) KvRow("Refunded to the customer", money(s["refundMinor"], cur)) } }
        if (d["card"].l().isNotEmpty()) SeloCard { H("Job card"); d["card"].l().forEach { c -> Text(whenText(c["atMs"]) + " · " + c["note"].s(), fontSize = 13.sp)
            c["parts"].l().forEach { p -> Sub("• ${p["name"].s()} × ${p["qty"].n()}") }
            Row { c["photoUrls"].sl().forEachIndexed { i, u -> TextButton({ uri.openUri(u) }) { Text("Photo ${i + 1}", color = Selo.Red) } } } } }
    }
}

@Composable
private fun SvcQuoteForm(id: String, extra: Boolean, act: Act, done: (Map<String, Any?>) -> Unit) = SeloCard {
    H(if (extra) "Propose extra work" else "Send quotation"); Sub("SeloNaChipa works out the total; the customer approves before paying.")
    val lines = remember { mutableStateListOf<Map<String, Any?>>() }
    var kind by remember { mutableStateOf("labour") }; var label by remember { mutableStateOf("") }; var amt by remember { mutableStateOf("") }
    var tax by remember { mutableStateOf("") }; var warranty by remember { mutableStateOf("") }; var reason by remember { mutableStateOf("") }
    Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) { listOf("labour", "parts", "callout", "other").forEach { k -> SeloChip(wd(k), kind == k) { kind = k } } }
    SeloField("Description", label, { label = it }); SeloField("Amount", amt, { amt = it }, keyboard = KeyboardType.Decimal)
    TextButton({ amt.toDoubleOrNull()?.let { lines.add(mapOf("kind" to kind, "label" to label, "amountMinor" to Math.round(it * 100))); label = ""; amt = "" } }) { Text("Add line", color = Selo.Red) }
    lines.forEachIndexed { i, l -> Row { Text("• ${l["label"].s()} · ${money(l["amountMinor"])}", Modifier.weight(1f), fontSize = 13.sp); Text("remove", color = Selo.Red, fontSize = 12.sp, modifier = Modifier.clickable { lines.removeAt(i) }) } }
    SeloField("Tax % (optional)", tax, { tax = it }, keyboard = KeyboardType.Decimal); SeloField("Warranty days (optional)", warranty, { warranty = it }, keyboard = KeyboardType.Number)
    if (extra) SeloField("Why is it needed?", reason, { reason = it })
    PrimaryButton(if (extra) "Send for approval" else "Send quotation", enabled = lines.isNotEmpty(), loading = act.busy, whyDisabled = "Add at least one line.") {
        act.run("svc_quote", mapOf("id" to id, "reason" to reason, "quote" to mapOf("lines" to lines.toList(), "taxPct" to tax.toDoubleOrNull(), "warrantyDays" to warranty.toIntOrNull())), "Sent.", done)
    }
}

@Composable
private fun CardEntry(id: String, act: Act, done: (Map<String, Any?>) -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    var note by remember { mutableStateOf("") }; var part by remember { mutableStateOf("") }
    val photos = remember { mutableStateListOf<String>() }; var uploading by remember { mutableStateOf(false) }
    val pick = rememberPhotoSource("Job photo") { u -> uploading = true; scope.launch { runCatching { app.backend.uploadPrivate("kyc", u) }.onSuccess { photos.add(it) }.onFailure { app.fail(it.message) }; uploading = false } }
    SeloCard {
        H("Add to the job card"); SeloField("What you found or did", note, { note = it }, singleLine = false); SeloField("Part used (optional)", part, { part = it })
        OutlineButton("Add photo (${photos.size})") { pick() }
        PrimaryButton("Save to job card", loading = act.busy || uploading) { act.run("svc_card", mapOf("id" to id, "note" to note, "photos" to photos.toList(), "parts" to if (part.isBlank()) emptyList() else listOf(mapOf("name" to part, "qty" to 1))), "Saved.") { note = ""; part = ""; photos.clear(); done(it) } }
    }
}

internal fun wdPct(v: Any?): String = (v as? Number)?.toDouble()?.let { if (it % 1.0 == 0.0) it.toInt().toString() else it.toString() } ?: "10"

@Composable
fun ServiceProviderSetupScreen(onBack: () -> Unit, go: (String) -> Unit) {
    val app = LocalAppState.current
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val act = remember { Act(app, scope) }
    var tick by remember { mutableIntStateOf(0) }
    val (d, err, retry) = rememberAuto("svc_providerGet", key = tick)
    if (d == null) { Column { SeloHeader("Offer car services", onBack = onBack); Loading(err, retry) }; return }
    val p = d["provider"].m()
    val cats = remember(p) { mutableStateListOf<String>().apply { addAll(p["categories"].sl()) } }
    var name by remember(p) { mutableStateOf(p["businessName"]?.s() ?: "") }; var town by remember(p) { mutableStateOf(p["town"]?.s() ?: "") }
    var hours by remember(p) { mutableStateOf(p["hours"]?.s() ?: "") }; var about by remember(p) { mutableStateOf(p["description"]?.s() ?: "") }
    var company by remember(p) { mutableStateOf(p["kind"] == "COMPANY") }; var mobile by remember(p) { mutableStateOf(p["mobile"] == true) }; var roadside by remember(p) { mutableStateOf(p["roadside"] == true) }
    val docs = remember(p) { mutableStateMapOf<String, String>().apply { p["docs"].m().forEach { (k, v) -> put(k, v.s()) } } }
    var docKey by remember { mutableStateOf("") }; var uploading by remember { mutableStateOf(false) }
    val pick = rememberPhotoSource("Document") { u -> val k = docKey; uploading = true; scope.launch { runCatching { app.backend.uploadPrivate("kyc", u) }.onSuccess { docs[k] = it }.onFailure { app.fail(it.message) }; uploading = false } }
    AutoPage("Offer car services", p["status"]?.s()?.let { "Status: ${wd(it)}" }, onBack, trailing = { TextButton({ go("svcJobs/provider") }) { Text("Jobs", color = Selo.Red) } }) {
        if (d["open"] == false) { NoteBox("Car services aren't open in your country yet."); return@AutoPage }
        if (d["commissionPct"] != null) NoteBox("SeloNaChipa keeps ${wdPct(d["commissionPct"])}% of the price before tax when a job is completed. The rest goes to your Selo Ledger.")
        SeloCard {
            CheckRow(company, { company = it }, "We're a registered company"); SeloField("Business name", name, { name = it }); SeloField("Town", town, { town = it })
            SeloField("Opening hours", hours, { hours = it }); SeloField("About your services", about, { about = it }, singleLine = false)
            CheckRow(mobile, { mobile = it }, "I come to customers (mobile)"); CheckRow(roadside, { roadside = it }, "I do roadside help (uses this phone's location as your base)")
            H("Services", 13)
            @OptIn(ExperimentalLayoutApi::class) FlowRow(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                d["categories"].l().forEach { c -> SeloChip(c["name"].s(), c["id"].s() in cats) { val k = c["id"].s(); if (k in cats) cats.remove(k) else cats.add(k) } } }
            OutlineButton(if (act.busy) "Working…" else "Write \"About your services\" for me (AI draft)") {
                if (cats.isEmpty()) app.fail("Choose your services first.")
                else act.run("svc_aiDescribe", mapOf("businessName" to name, "town" to town, "hours" to hours, "mobile" to mobile, "roadside" to roadside, "categories" to cats.toList(), "notes" to about)) { r ->
                    val t = r["description"].s()
                    if (t.isBlank()) app.fail("The assistant couldn't write this. Please write it yourself.")
                    else { about = t; app.info(r["note"]?.s()?.takeIf { it.isNotBlank() } ?: "Draft written. Check it and edit anything that isn't right.") }
                }
            }
        }
        SeloCard { H("Documents"); listOf("idFront" to "ID · front", "idBack" to "ID · back", "registration" to "Company registration", "tradeCertificate" to "Trade certificate (optional)", "hvQualification" to "High-voltage (EV) qualification (optional)")
            .forEach { (k, l) -> DocTile(l, docs[k] != null, Modifier.fillMaxWidth()) { docKey = k; pick() } } }
        PrimaryButton("Save", loading = act.busy || uploading) {
            scope.launch {
                val gps = if (roadside) selo.Nachipa01.ui.components.currentLocation(ctx) else null
                act.run("svc_providerSave", buildMap { put("kind", if (company) "COMPANY" else "INDIVIDUAL"); put("businessName", name); put("town", town); put("hours", hours); put("description", about)
                    put("mobile", mobile); put("roadside", roadside); put("categories", cats.toList()); put("docs", docs.toMap()); gps?.let { put("gps", mapOf("lat" to it.first, "lng" to it.second)) } }, "Saved.") { tick++ }
            }
        }
        if (p["status"] in listOf(null, "DRAFT", "REJECTED") && p.isNotEmpty()) OutlineButton("Submit for verification") { act.run("svc_providerSubmit", emptyMap(), "Submitted.") { tick++ } }
        if (p["status"] == "VERIFIED") {
            SeloCard { H("Your price list"); d["catalog"].l().forEach { i -> Row { Text(i["title"].s(), Modifier.weight(1f), fontSize = 13.sp); Text(if (i["priceMinor"] == null) "quote" else money(i["priceMinor"]), fontSize = 13.sp)
                    Text(" ✕", color = Selo.Red, modifier = Modifier.clickable { act.run("svc_catalogSave", mapOf("id" to i["id"], "remove" to true)) { tick++ } }) } }
                var t by remember { mutableStateOf("") }; var price by remember { mutableStateOf("") }; var ic by remember { mutableStateOf(cats.firstOrNull() ?: "") }
                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(4.dp)) { cats.forEach { c -> SeloChip(wd(c), ic == c) { ic = c } } }
                SeloField("Service", t, { t = it }); SeloField("Price from (blank = on quotation)", price, { price = it }, keyboard = KeyboardType.Decimal)
                OutlineButton("Add") { act.run("svc_catalogSave", mapOf("category" to ic, "title" to t, "priceType" to if (price.isBlank()) "QUOTE" else "FROM", "priceMinor" to price.toDoubleOrNull()?.let { Math.round(it * 100) })) { t = ""; price = ""; tick++ } } }
            val (sq, _, _) = rememberAuto("svc_subscriptionQuote", key = tick)
            if (sq?.get("required") == true) SeloCard { H("Listing subscription"); sq["sub"].m()["untilMs"]?.let { KvRow("Listed until", whenText(it)) }
                sq["options"].l().forEach { o -> OutlineButton("${wd(o["period"].s())} · ${money(o["priceMinor"], sq["currency"])}") { act.run("svc_subscriptionPay", mapOf("period" to o["period"]), null) { tick++ } } } }
        }
    }
}

private val CONN = listOf("Type 2", "CCS2", "CHAdeMO", "GB/T AC", "GB/T DC", "Type 1", "Tesla", "Wall socket")

@Composable
fun EvStationsScreen(onBack: () -> Unit, go: (String) -> Unit) {
    val app = LocalAppState.current
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val act = remember { Act(app, scope) }
    val uri = LocalUriHandler.current
    var at by remember { mutableStateOf<Pair<Double, Double>?>(null) }
    var conn by remember { mutableStateOf("") }; var tick by remember { mutableIntStateOf(0) }
    LaunchedEffect(Unit) { at = selo.Nachipa01.ui.components.currentLocation(ctx) }
    val (d, err, retry) = rememberAuto("ev_stations", buildMap { put("countryCode", "ZM"); at?.let { put("lat", it.first); put("lng", it.second) }; if (conn.isNotBlank()) put("connector", conn) }, key = Triple(at, conn, tick))
    AutoPage("EV charging", "Stations near you", onBack, trailing = { TextButton({ go("evStationAdd") }) { Text("Add station", color = Selo.Red) } }) {
        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(4.dp)) { SeloChip("Any connector", conn == "") { conn = "" }; CONN.forEach { c -> SeloChip(c, conn == c) { conn = c } } }
        if (d == null) { Loading(err, retry); return@AutoPage }
        if (d["stations"].l().isEmpty()) NoteBox("No verified stations found yet.")
        d["stations"].l().forEach { s -> SeloCard {
            Row { Column(Modifier.weight(1f)) { Text(s["name"].s(), fontWeight = FontWeight.Bold); Sub(listOfNotNull(s["town"].s(), s["km"]?.let { "$it km" }, s["speed"].s(), wd(s["access"].s())).joinToString(" · ")) }
                StatusChip(if (s["stale"] == true) "Status unknown" else wd(s["status"].s()), if (s["status"] == "OPERATIONAL" && s["stale"] != true) Tone.OK else Tone.WARN) }
            Sub(s["connectors"].l().joinToString { "${it["count"].n()}× ${it["type"].s()} ${it["powerKw"]} kW" })
            s["reportedAtMs"]?.let { Sub("Last report by ${s["reportedBy"].s()} · ${whenText(it)}") }
            if (s["pricing"].s().isNotBlank()) Sub("Price (set by the station): ${s["pricing"].s()}")
            Row { TextButton({ uri.openUri("https://www.openstreetmap.org/?mlat=${s["lat"]}&mlon=${s["lng"]}#map=17/${s["lat"]}/${s["lng"]}") }) { Text("Map", color = Selo.Red) }
                TextButton({ act.run("ev_report", mapOf("id" to s["id"], "status" to "OPERATIONAL"), "Thanks for reporting.") { tick++ } }) { Text("Working", color = Selo.Red) }
                TextButton({ act.run("ev_report", mapOf("id" to s["id"], "status" to "OUT_OF_ORDER"), "Thanks for reporting.") { tick++ } }) { Text("Not working", color = Selo.Red) } }
        } }
        Sub("Status comes from station owners and drivers, with its time. It isn't live.")
    }
}

@Composable
fun EvStationAddScreen(onBack: () -> Unit) {
    val app = LocalAppState.current
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val act = remember { Act(app, scope) }
    var name by remember { mutableStateOf("") }; var town by remember { mutableStateOf("") }; var hours by remember { mutableStateOf("") }; var pricing by remember { mutableStateOf("") }
    var type by remember { mutableStateOf("Type 2") }; var kw by remember { mutableStateOf("22") }; var count by remember { mutableStateOf("1") }; var access by remember { mutableStateOf("PUBLIC") }
    val conns = remember { mutableStateListOf<Map<String, Any?>>() }
    AutoPage("Add a charging station", "Shown to drivers after SeloNaChipa checks it", onBack) {
        SeloCard {
            SeloField("Station name", name, { name = it }); SeloField("Town", town, { town = it }); SeloField("Opening hours", hours, { hours = it }); SeloField("Your pricing (shown as you write it)", pricing, { pricing = it })
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) { listOf("PUBLIC", "CUSTOMERS", "PRIVATE").forEach { a -> SeloChip(wd(a), access == a) { access = a } } }
            H("Connectors", 13)
            Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(4.dp)) { CONN.forEach { c -> SeloChip(c, type == c) { type = c } } }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { SeloField("kW", kw, { kw = it }, Modifier.weight(1f), keyboard = KeyboardType.Decimal); SeloField("How many", count, { count = it }, Modifier.weight(1f), keyboard = KeyboardType.Number) }
            TextButton({ conns.add(mapOf("type" to type, "powerKw" to kw.toDoubleOrNull(), "count" to count.toIntOrNull())) }) { Text("Add connector", color = Selo.Red) }
            conns.forEach { c -> Sub("• ${c["count"]}× ${c["type"]} ${c["powerKw"]} kW") }
            Sub("Stand at the station when you save: its location is taken from this phone.")
        }
        PrimaryButton("Save station", enabled = conns.isNotEmpty() && name.isNotBlank(), loading = act.busy, whyDisabled = "Add a name and at least one connector.") {
            scope.launch { val at = selo.Nachipa01.ui.components.currentLocation(ctx) ?: run { app.fail("Turn on location to set the station's position."); return@launch }
                act.run("ev_stationSave", mapOf("name" to name, "town" to town, "hours" to hours, "pricing" to pricing, "access" to access, "connectors" to conns.toList(), "lat" to at.first, "lng" to at.second), "Saved. We'll check it and show it to drivers.") { onBack() } }
        }
    }
}
