package selo.Nachipa01.ui.screens.auto

import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Modifier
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

/* Car hire Phase 4 screens: vehicle management (maintenance, compliance, allowed area), team, profitability, owner agreements. */

private val M_KINDS = listOf("service", "repair", "tyres", "brakes", "battery", "bodywork", "inspection", "cleaning", "ev_battery_check", "other")
private val M_STATUS = listOf("SCHEDULED", "IN_PROGRESS", "DONE")
private fun w(s: String) = s.replace('_', ' ').lowercase().replaceFirstChar { it.uppercase() }
private fun dateMs(s: String): Long? = runCatching { LocalDate.parse(s.trim()).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli() }.getOrNull()
private fun dateOf(ms: Any?): String = (ms as? Number)?.toLong()?.let { java.time.Instant.ofEpochMilli(it).atZone(ZoneOffset.UTC).toLocalDate().toString() } ?: ""

@Composable
fun HireVehicleManageScreen(vehicleId: String, onBack: () -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    val act = remember { Act(app, scope) }
    var tick by remember { mutableIntStateOf(0) }
    val (mine, _, _) = rememberAuto("hire_myVehicles", key = tick)
    val v = mine?.get("vehicles").l().firstOrNull { it["id"] == vehicleId }
    val (m, err, retry) = rememberAuto("hire_maintenanceList", mapOf("vehicleId" to vehicleId), key = tick)
    AutoPage(v?.get("title")?.s() ?: "Vehicle", "Maintenance, documents and allowed area", onBack) {
        // compliance
        val f = remember { mutableStateMapOf<String, String>() }
        SeloCard {
            H("Document expiry dates"); Sub("If insurance, fitness or road tax expires, the car stops taking new bookings until you update it. Format: YYYY-MM-DD.")
            listOf("insurance" to "Insurance expires", "fitness" to "Fitness certificate expires", "roadTax" to "Road tax expires").forEach { (k, l) -> SeloField(l, f[k] ?: "", { f[k] = it }, placeholder = "2027-06-30") }
            PrimaryButton("Save dates", loading = act.busy) {
                act.run("hire_complianceSave", buildMap { put("vehicleId", vehicleId); listOf("insurance", "fitness", "roadTax").forEach { k -> f[k]?.takeIf { it.isNotBlank() }?.let { put(k, dateMs(it)) } } }) { r ->
                    if (r["hold"] == true) app.fail("Saved. The car is on hold: ${r["expired"].sl().joinToString()} expired.") else app.ok("Saved."); tick++ }
            }
        }
        // maintenance
        var kind by remember { mutableStateOf("service") }; var status by remember { mutableStateOf("SCHEDULED") }
        var due by remember { mutableStateOf("") }; var cost by remember { mutableStateOf("") }; var odo by remember { mutableStateOf("") }; var note by remember { mutableStateOf("") }
        SeloCard {
            H("Add maintenance")
            Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(4.dp)) { M_KINDS.forEach { k -> SeloChip(w(k), kind == k) { kind = k } } }
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) { M_STATUS.forEach { k -> SeloChip(w(k), status == k) { status = k } } }
            if (status == "SCHEDULED") SeloField("Due date (YYYY-MM-DD)", due, { due = it })
            SeloField("Cost (optional)", cost, { cost = it }, keyboard = KeyboardType.Decimal); SeloField("Odometer (optional)", odo, { odo = it }, keyboard = KeyboardType.Number)
            SeloField("Note", note, { note = it })
            Sub("In progress takes the car off for new bookings; done brings it back.")
            PrimaryButton("Save", loading = act.busy) {
                act.run("hire_maintenanceSave", mapOf("vehicleId" to vehicleId, "kind" to kind, "status" to status, "dueAtMs" to dateMs(due), "costMinor" to cost.toDoubleOrNull()?.let { Math.round(it * 100) },
                    "odometerKm" to odo.toLongOrNull(), "note" to note), "Saved.") { due = ""; cost = ""; odo = ""; note = ""; tick++ }
            }
        }
        SeloCard {
            H("History")
            if (m == null) Loading(err, retry) else if (m["records"].l().isEmpty()) Sub("No records yet.") else m["records"].l().forEach { r ->
                Row { Column(Modifier.weight(1f)) { Text("${w(r["kind"].s())} · ${w(r["status"].s())}", fontWeight = FontWeight.Bold, fontSize = 13.sp)
                    Sub(listOfNotNull(r["dueAtMs"]?.let { "due ${dateOf(it)}" }, r["doneAtMs"]?.let { "done ${dateOf(it)}" }, r["costMinor"]?.takeIf { it.n() > 0 }?.let { money(it, v?.get("currency")) }, r["note"]?.s()).joinToString(" · ")) }
                    if (r["status"] != "DONE") TextButton({ act.run("hire_maintenanceSave", mapOf("vehicleId" to vehicleId, "id" to r["id"], "kind" to r["kind"], "status" to "DONE", "costMinor" to r["costMinor"]), "Marked done.") { tick++ } }) { Text("Done", color = Selo.Red) } }
            }
        }
        // geofence
        var lat by remember { mutableStateOf("") }; var lng by remember { mutableStateOf("") }; var km by remember { mutableStateOf("") }; var required by remember { mutableStateOf(false) }
        SeloCard {
            H("Allowed area and location sharing"); Sub("Get an alert if the renter's phone reports the car outside this area. Leave blank for no area.")
            SeloField("Centre latitude", lat, { lat = it }, keyboard = KeyboardType.Decimal); SeloField("Centre longitude", lng, { lng = it }, keyboard = KeyboardType.Decimal)
            SeloField("Radius (km)", km, { km = it }, keyboard = KeyboardType.Number)
            CheckRow(required, { required = it }, "Customers must share their location to collect this car")
            OutlineButton("Save area") { act.run("hire_geofenceSet", mapOf("vehicleId" to vehicleId, "trackingRequired" to required,
                "geofence" to if (lat.isBlank() || lng.isBlank() || km.isBlank()) null else mapOf("lat" to lat.toDoubleOrNull(), "lng" to lng.toDoubleOrNull(), "radiusKm" to km.toDoubleOrNull())), "Saved.") }
        }
        // owner agreement
        var ownerPhone by remember { mutableStateOf("") }; var pct by remember { mutableStateOf("") }
        SeloCard {
            H("Managing someone else's car?"); Sub("Propose a management agreement: the owner accepts in their app and receives their share of what you earn from each hire, straight to their Selo Ledger.")
            SeloField("Owner's SeloNaChipa number", ownerPhone, { ownerPhone = it }, keyboard = KeyboardType.Phone); SeloField("Owner's share (%)", pct, { pct = it }, keyboard = KeyboardType.Number)
            OutlineButton("Send to owner") { act.run("hire_mgmtPropose", mapOf("vehicleId" to vehicleId, "ownerMsisdn" to ownerPhone, "ownerPct" to pct.toDoubleOrNull()), "Sent. The owner must accept it in their app.") }
        }
    }
}

@Composable
fun HireTeamScreen(onBack: () -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    val act = remember { Act(app, scope) }
    var tick by remember { mutableIntStateOf(0) }
    val (d, err, retry) = rememberAuto("hire_team", key = tick)
    AutoPage("Team and branches", null, onBack) {
        if (d == null) { Loading(err, retry); return@AutoPage }
        val owner = d["myRole"] == "owner"
        SeloCard {
            H("Staff"); Sub("Managers do everything except staff; agents handle requests and quotes; inspectors do inspections; finance sees earnings.")
            d["staff"].l().ifEmpty { listOf(emptyMap()) }.forEach { s -> if (s.isEmpty()) Sub("No staff yet.") else Row {
                Text("${s["name"].s()} · ${s["role"].s()}${s["msisdn"]?.let { " · ${it.s()}" } ?: ""}", Modifier.weight(1f), fontSize = 13.sp)
                if (owner) TextButton({ act.run("hire_staffSave", mapOf("uid" to s["uid"], "remove" to true), "Removed.") { tick++ } }) { Text("Remove", color = Selo.Red) } } }
            if (owner) {
                var phone by remember { mutableStateOf("") }; var role by remember { mutableStateOf("agent") }
                SeloField("Staff member's SeloNaChipa number", phone, { phone = it }, keyboard = KeyboardType.Phone)
                Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) { listOf("manager", "agent", "inspector", "finance").forEach { r -> SeloChip(w(r), role == r) { role = r } } }
                PrimaryButton("Add to team", loading = act.busy) { act.run("hire_staffSave", mapOf("msisdn" to phone, "role" to role), "Added.") { phone = ""; tick++ } }
            }
        }
        SeloCard {
            H("Branches")
            d["branches"].l().forEach { b -> KvRow(b["name"].s(), b["town"].s()) }
            if (owner) {
                var name by remember { mutableStateOf("") }; var town by remember { mutableStateOf("") }
                SeloField("Branch name", name, { name = it }); SeloField("Town", town, { town = it })
                OutlineButton("Add branch") { act.run("hire_branchSave", mapOf("name" to name, "town" to town), "Added.") { name = ""; town = ""; tick++ } }
            }
        }
    }
}

@Composable
fun HireProfitScreen(onBack: () -> Unit) {
    var days by remember { mutableIntStateOf(90) }
    val (d, err, retry) = rememberAuto("hire_profitability", mapOf("days" to days), key = days)
    AutoPage("Vehicle profitability", "Last $days days", onBack) {
        Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) { listOf(30, 90, 365).forEach { n -> SeloChip("$n days", days == n) { days = n } } }
        if (d == null) { Loading(err, retry); return@AutoPage }
        Sub(d["note"].s())
        d["vehicles"].l().forEach { v -> SeloCard {
            Text(v["title"].s(), fontWeight = FontWeight.Bold); Sub(v["registration"].s())
            KvRow("Earned (${v["hires"].n()} hires)", money(v["earnedMinor"], v["currency"])); KvRow("Maintenance", "− " + money(v["maintenanceMinor"], v["currency"]))
            KvRow("Listing subscription", "− " + money(v["subscriptionMinor"], v["currency"])); KvRow("Profit", money(v["profitMinor"], v["currency"]), strong = true, valueColor = if (v["profitMinor"].n() < 0) Selo.Red else Selo.Ink)
            KvRow("Booked", "${v["bookedDays"]} days · ${v["utilisationPct"].n()}% of the time")
        } }
    }
}

@Composable
fun HireAgreementsScreen(onBack: () -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    val act = remember { Act(app, scope) }
    var tick by remember { mutableIntStateOf(0) }
    val (d, err, retry) = rememberAuto("hire_mgmtList", key = tick)
    AutoPage("Car management agreements", null, onBack) {
        if (d == null) { Loading(err, retry); return@AutoPage }
        listOf("asOwner" to "Cars you own (managed by an operator)", "asOperator" to "Cars you manage for owners").forEach { (k, title) ->
            SeloCard {
                H(title)
                d[k].l().ifEmpty { listOf(emptyMap()) }.forEach { a -> if (a.isEmpty()) Sub("None.") else Column {
                    Text("${a["vehicleTitle"].s()} (${a["registration"].s()})", fontWeight = FontWeight.Bold, fontSize = 13.sp)
                    Sub("Owner's share ${a["ownerPct"]}% of the operator's earnings · ${w(a["status"].s())}")
                    Row {
                        if (k == "asOwner" && a["status"] == "PENDING") { TextButton({ act.run("hire_mgmtRespond", mapOf("id" to a["id"], "action" to "accept"), "Accepted.") { tick++ } }) { Text("Accept", color = Selo.Red) }
                            TextButton({ act.run("hire_mgmtRespond", mapOf("id" to a["id"], "action" to "decline"), "Declined.") { tick++ } }) { Text("Decline", color = Selo.Red) } }
                        if (a["status"] in listOf("ACTIVE", "PENDING")) TextButton({ act.run("hire_mgmtRespond", mapOf("id" to a["id"], "action" to "end"), "Ended.") { tick++ } }) { Text("End", color = Selo.Red) }
                    }
                } }
            }
        }
    }
}

@Composable
fun HireCorporateScreen(onBack: () -> Unit, go: (String) -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    val act = remember { Act(app, scope) }
    var tick by remember { mutableIntStateOf(0) }
    val (d, err, retry) = rememberAuto("hire_corpMine", key = tick)
    AutoPage("Company car hire", "Book on your company's account · approvals · spend", onBack) {
        if (d == null) { Loading(err, retry); return@AutoPage }
        d["accounts"].l().forEach { a -> SeloCard {
            H(a["name"].s()); Sub("Your role: ${a["role"].s()}" + (a["limitMinor"]?.let { " · monthly limit ${money(it)}" } ?: ""))
            if (a["role"] in listOf("admin", "approver")) {
                val (rep, _, _) = rememberAuto("hire_corpReport", mapOf("id" to a["id"]), key = a["id"].s() + tick)
                rep?.let { r ->
                    r["pending"].l().forEach { p -> Column { Text("${p["customerName"].s()} · ${p["vehicleTitle"].s()} · ${money(p["payableMinor"], r["currency"])}", fontSize = 13.sp, fontWeight = FontWeight.Bold); Sub(p["reason"].s())
                        Row { TextButton({ act.run("hire_corpApprove", mapOf("rentalId" to p["id"], "approve" to true), "Approved.") { tick++ } }) { Text("Approve", color = Selo.Red) }
                            TextButton({ act.run("hire_corpApprove", mapOf("rentalId" to p["id"], "approve" to false), "Rejected.") { tick++ } }) { Text("Reject", color = Selo.Red) } } } }
                    r["members"].m().values.forEach { mm -> val m = mm.m(); KvRow(m["name"].s(), money(m["total"], r["currency"])) }
                }
            }
            if (a["role"] == "admin") {
                var phone by remember { mutableStateOf("") }; var role by remember { mutableStateOf("booker") }; var limit by remember { mutableStateOf("") }
                SeloField("Add member (SeloNaChipa number)", phone, { phone = it }, keyboard = KeyboardType.Phone)
                Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) { listOf("booker", "approver", "admin").forEach { r -> SeloChip(w(r), role == r) { role = r } } }
                SeloField("Monthly limit (optional)", limit, { limit = it }, keyboard = KeyboardType.Decimal)
                OutlineButton("Add member") { act.run("hire_corpMember", mapOf("id" to a["id"], "msisdn" to phone, "role" to role, "limitMinor" to limit.toDoubleOrNull()?.let { Math.round(it * 100) }), "Added.") { phone = ""; tick++ } }
            }
        } }
        var name by remember { mutableStateOf("") }; var above by remember { mutableStateOf("") }
        SeloCard { H("Create a company account"); SeloField("Company name", name, { name = it }); SeloField("Approval needed above (optional)", above, { above = it }, keyboard = KeyboardType.Decimal)
            OutlineButton("Create") { act.run("hire_corpSave", mapOf("name" to name, "approvalAboveMinor" to above.toDoubleOrNull()?.let { Math.round(it * 100) }), "Created.") { name = ""; tick++ } } }
        Sub("Company bookings are paid by mobile money like any hire; bookings above the threshold or a member's limit wait for an approver.")
    }
}

@Composable
fun HireAssistantScreen(onBack: () -> Unit, go: (String) -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    var q by remember { mutableStateOf("") }
    var ans by remember { mutableStateOf<Map<String, Any?>?>(null) }
    var busy by remember { mutableStateOf(false) }
    val (d, err, retry) = rememberAuto("hire_fleetAssistant")
    AutoPage("Fleet assistant", "Advice from your own records · it never changes anything", onBack) {
        SeloCard { H("Needs attention")
            if (d == null) Loading(err, retry) else if (d["highlights"].l().isEmpty()) Sub("Nothing urgent.") else d["highlights"].l().forEach { h -> Text("• " + h["text"].s(), fontSize = 13.sp) } }
        SeloCard {
            SeloField("Ask about your fleet", q, { q = it }, singleLine = false, placeholder = "Which car earned the most this month?")
            PrimaryButton("Ask", enabled = q.isNotBlank(), loading = busy) { busy = true
                scope.launch { runCatching { app.backend.auto("hire_fleetAssistant", mapOf("question" to q)) }.onSuccess { ans = it["answer"].m() }.onFailure { app.fail(it.message) }; busy = false } }
            ans?.let { a -> Text(a["text"].s(), fontSize = 14.sp); a["recommendations"].sl().forEach { Sub("Advice: $it") }
                if (a["refs"].sl().isNotEmpty()) Sub("Based on: " + a["refs"].sl().joinToString()); a["note"]?.s()?.let { Sub(it) } }
        }
    }
}
