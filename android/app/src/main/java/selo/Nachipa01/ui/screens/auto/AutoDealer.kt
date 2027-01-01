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
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.theme.Selo

/* ================================================================== seller type */

/** One account, one PIN, one Selo Ledger: the seller picks what they sell. Existing seller types keep working. */
@Composable
fun SellerTypeScreen(onBack: () -> Unit, open: (String) -> Unit) {
    val (r, err, retry) = rememberAuto("auto_dealerGet")
    AutoPage("What do you sell?", "Same account, same PIN, same Selo Ledger", onBack) {
        if (r == null) { Loading(err, retry); return@AutoPage }
        val cur = r["sellerType"].s()
        RadioCard(cur == "GENERAL" || cur.isBlank(), "General seller", "Products, groceries, electronics and more", icon = Icons.Outlined.Storefront) { onBack() }
        RadioCard(cur == "RESTAURANT", "Restaurant", "Menus, kitchen and food orders", icon = Icons.Outlined.Restaurant) { open("restaurantHq") }
        RadioCard(cur == "CAR_DEALER", "Car dealer", "Dealership or car yard · AI adverts, escrow sales", badge = "NEW", icon = Icons.Outlined.DirectionsCar) { open("dealerOnboard/DEALERSHIP") }
        RadioCard(cur == "PRIVATE_CAR", "Private car seller", "Sell your own car safely with escrow", icon = Icons.Outlined.Person) { open("dealerOnboard/PRIVATE") }
        RadioCard(false, "Real estate", "Sell or rent land and buildings · offers, instalments, protected escrow", badge = "NEW", icon = Icons.Outlined.HomeWork) { open("propertySetup") }
        if (r["dealer"] != null) PrimaryButton("Open my car sales") { open("dealerHome") }
        if (r["countryOpen"] == false) NoteBox("Car sales aren't open in your country yet. You can prepare your profile now; it goes live when we launch.", Tone.WARN)
        Promises(forDealer = true)
    }
}

/* ================================================================== onboarding: 3 steps */

private val DOC_LABEL = mapOf("registration_certificate" to "Business registration certificate (PACRA)", "rep_id" to "Representative's NRC or passport",
    "yard_photo" to "Photo of the yard or showroom", "owner_id" to "Your NRC or passport", "tpin" to "TPIN certificate (optional)", "logbook" to "Vehicle logbook (optional)")

@Composable
fun DealerOnboardScreen(kindArg: String, onBack: () -> Unit, open: (String) -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    val (r, err, retry) = rememberAuto("auto_dealerGet")
    val (loc, _, _) = rememberAuto("auto_locations")
    val act = rememberAct()
    var step by remember { mutableIntStateOf(1) }
    val f = remember { mutableStateMapOf<String, String>() }
    val docs = remember { mutableStateMapOf<String, String>() }
    var kind by remember { mutableStateOf(if (kindArg == "PRIVATE") "PRIVATE" else "DEALERSHIP") }
    var logo by remember { mutableStateOf<Uri?>(null) }; var cover by remember { mutableStateOf<Uri?>(null) }
    var busyUpload by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(r) { r?.get("dealer").m().let { d -> if (d.isNotEmpty()) {
        listOf("businessName", "repName", "contactName", "phone", "whatsapp", "email", "province", "town", "address", "registrationNumber", "description", "hours").forEach { k -> d[k]?.s()?.let { f[k] = it } }
        d["docs"].m().forEach { (k, v) -> docs[k] = v.s() }; if (kindArg.isBlank()) kind = d["kind"].s().ifBlank { kind } } }
        if (f["phone"].isNullOrBlank()) app.session.value?.msisdn?.let { f["phone"] = it } }
    val pickLogo = rememberPhotoSource("Logo") { logo = it }
    val pickCover = rememberPhotoSource("Cover photo") { cover = it }
    var docKey by remember { mutableStateOf("") }
    val pickDoc = rememberPhotoSource("Document") { uri -> val k = docKey; busyUpload = k
        scope.launch { runCatching { app.backend.uploadPrivate("kyc", uri) }.onSuccess { docs[k] = it }.onFailure { app.fail(it.message) }; busyUpload = null } }
    val dealer = kind == "DEALERSHIP"
    AutoPage(if (dealer) "Car dealer profile" else "Private car seller", "Step $step of 3", { if (step > 1) step-- else onBack() }, steps = step to 3) {
        if (r == null) { Loading(err, retry); return@AutoPage }
        val d = r["dealer"].m()
        if (d.isNotEmpty()) StatusChip(d["badge"].m()["label"]?.s() ?: d["status"].s(), when (d["status"]) { "VERIFIED" -> Tone.OK; "PENDING" -> Tone.INFO; "REJECTED", "SUSPENDED" -> Tone.WARN; else -> Tone.GREY })
        d["rejectionReason"]?.s()?.takeIf { it.isNotBlank() }?.let { NoteBox("Not approved: $it. Fix it and submit again.", Tone.WARN) }
        @Composable fun Field(k: String, l: String, kb: KeyboardType = KeyboardType.Text, multi: Boolean = false) = SeloField(l, f[k] ?: "", { f[k] = it }, keyboard = kb, singleLine = !multi)
        fun save(extra: Map<String, Any?> = emptyMap(), then: () -> Unit) = act.run("auto_dealerSave", f.toMap() + mapOf("kind" to kind) + extra) { then() }
        when (step) {
            1 -> {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { SeloChip("Dealership / car yard", dealer) { kind = "DEALERSHIP" }; SeloChip("Private seller", !dealer) { kind = "PRIVATE" } }
                if (dealer) { Field("businessName", "Dealership name"); Field("registrationNumber", "PACRA registration number"); Field("repName", "Authorised representative") }
                else Field("contactName", "Your full name")
                Field("phone", "Mobile number", KeyboardType.Phone); Field("whatsapp", "WhatsApp number (optional)", KeyboardType.Phone); Field("email", "Email (optional)", KeyboardType.Email)
                Field("description", if (dealer) "About the dealership" else "About you (optional)", multi = true)
                PrimaryButton("Continue", loading = act.busy) { save { step = 2 } }
            }
            2 -> {
                val provs = loc?.get("provinces").l()
                SectionLabel("Province")
                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) { provs.forEach { p -> SeloChip(p["name"].s(), f["province"] == p["name"]) { f["province"] = p["name"].s(); f.remove("town") } } }
                SectionLabel("Town")
                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    (provs.firstOrNull { it["name"] == f["province"] } ?: provs.firstOrNull())?.get("towns").sl().forEach { t -> SeloChip(t, f["town"] == t) { f["town"] = t } } }
                if (dealer) { Field("address", "Yard / showroom address", multi = true); Field("hours", "Opening hours (e.g. Mon–Sat 08:00–17:00)") }
                if (dealer) {
                    SectionLabel("Branding (shown to buyers)")
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Box(Modifier.weight(1f)) { CarImage(logo?.toString() ?: d["logoUrl"]?.s(), Modifier.fillMaxWidth().height(90.dp).clickable { pickLogo() }, "LOGO · tap to choose") }
                        Box(Modifier.weight(2f)) { CarImage(cover?.toString() ?: d["coverUrl"]?.s(), Modifier.fillMaxWidth().height(90.dp).clickable { pickCover() }, "COVER · tap to choose") }
                    }
                }
                BackNextRow(onBack = { step = 1 }, nextLabel = "Continue", loading = act.busy || busyUpload != null, onNext = {
                    scope.launch {
                        busyUpload = "brand"
                        val extra = mutableMapOf<String, Any?>()
                        runCatching {
                            logo?.let { extra["logoPath"] = app.backend.uploadMedia(listOf(it)) {}.first() }
                            cover?.let { extra["coverPath"] = app.backend.uploadMedia(listOf(it)) {}.first() }
                        }.onFailure { app.fail(it.message) }
                        busyUpload = null
                        save(extra) { logo = null; cover = null; step = 3 }
                    }
                })
            }
            else -> {
                val need = r["requirements"].m()[kind].sl()
                Sub("Documents are private: only SeloNaChipa compliance sees them. Verification checks your business, not any car's mechanical condition.")
                (need + if (dealer) listOf("tpin") else listOf("logbook")).forEach { k ->
                    DocTile((DOC_LABEL[k] ?: k.replace('_', ' ')) + (if (busyUpload == k) " · uploading…" else if (k in need) " · required" else ""), docs[k] != null, Modifier.fillMaxWidth()) { docKey = k; pickDoc() }
                }
                NoteBox(r["fees"].m()["note"]?.s() ?: "Listing cars is free. SeloNaChipa takes a commission only when a sale completes through escrow.", Tone.INFO)
                PrimaryButton("Submit for verification", enabled = need.all { docs[it] != null } && busyUpload == null, loading = act.busy, whyDisabled = "Upload each required document.") {
                    save(mapOf("docs" to docs.toMap(), "reapply" to (d["status"] == "REJECTED"))) {
                        act.run("auto_dealerSubmit", emptyMap(), "Submitted. We'll review within 24–48 hours.") { open("dealerHome") } } }
                OutlineButton("Save and finish later") { save(mapOf("docs" to docs.toMap())) { open("dealerHome") } }
            }
        }
    }
}

/* ================================================================== dealer home */

@Composable
fun DealerHomeScreen(onBack: () -> Unit, open: (String) -> Unit) {
    var tab by remember { mutableIntStateOf(0) }
    var tick by remember { mutableIntStateOf(0) }
    val (dash, err, retry) = rememberAuto("auto_dealerDashboard", key = tick)
    AutoPage("My car sales", dash?.get("dealer").m()["name"]?.s(), onBack, trailing = { IconButton({ tick++ }) { Icon(Icons.Outlined.Refresh, "Refresh", tint = Color.White) } }) {
        if (dash == null) { Loading(err, retry); return@AutoPage }
        if (dash["dealer"] == null) { NoteBox("Set up your car seller profile first.", Tone.INFO); PrimaryButton("Set up profile") { open("dealerOnboard/DEALERSHIP") }; return@AutoPage }
        selo.Nachipa01.ui.screens.seller.ProfileSwitcher("CAR")
        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            listOf("Home", "Cars", "Orders", "Enquiries", "Buyer requests").forEachIndexed { i, l -> SeloChip(l, tab == i) { tab = i } } }
        when (tab) {
            0 -> DealerOverview(dash, open)
            1 -> DealerCars(open, tick)
            2 -> { val (o, e, rt) = rememberAuto("auto_orders", mapOf("as" to "DEALER"), tick)
                if (o == null) Loading(e, rt) else { o["orders"].l().forEach { x -> SeloCard(Modifier.clickable { open("carOrder/${x["id"]}") }) {
                    Row { Text(x["title"].s(), fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f)); StatusChip(ORDER_STATUS[x["status"].s()] ?: "", statusTone(x["status"].s())) }
                    Sub("${x["number"]} · ${x["buyerName"]} · ${x["receivedText"]} of ${x["totalText"]} in escrow") } }
                    if (o["orders"].l().isEmpty()) Sub("No orders yet.") } }
            3 -> { val (t, e, rt) = rememberAuto("auto_dealerInbox", key = tick)
                if (t == null) Loading(e, rt) else { t["threads"].l().forEach { x -> SeloCard(Modifier.clickable { open("carThread/${x["id"]}") }) {
                    Row { Text(x["vehicleTitle"].s(), fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f)); if (x["unread"].n() > 0) StatusChip("${x["unread"].n()} new", Tone.BRAND) }
                    val of = x["offer"].m()
                    Sub("${x["buyerName"]} · ${if (of["status"] == "OPEN" && of["expired"] != true) "Offer ${money(of["amountMinor"], x["currency"])} waiting" else x["lastMessage"].s()}") } }
                    if (t["threads"].l().isEmpty()) Sub("No enquiries yet.") } }
            else -> { val (q, e, rt) = rememberAuto("auto_dealerRequests", key = tick)
                Sub("Buyers looking for a car in your area. Contact details stay private; list a matching car and they're notified.")
                if (q == null) Loading(e, rt) else { q["requests"].l().forEach { x -> SeloCard { Text(x["text"].s(), fontWeight = FontWeight.Bold); Sub("${x["buyerName"]} · ${x["town"] ?: ""} · ${whenText(x["createdAtMs"])}")
                    OutlineButton("List a matching car") { open("dealerVehicle/new") } } }
                    if (q["requests"].l().isEmpty()) Sub("No open requests right now.") } }
        }
    }
}

@Composable
private fun DealerOverview(dash: Map<String, Any?>, open: (String) -> Unit) {
    val d = dash["dealer"].m(); val cur = dash["currency"]; val c = dash["counts"].m()
    when (d["status"]) {
        "UNVERIFIED", "REJECTED" -> { NoteBox("Your profile isn't verified yet. You can prepare listings; they go live once we verify you.", Tone.WARN); OutlineButton("Finish verification") { open("dealerOnboard/${d["kind"]}") } }
        "PENDING" -> NoteBox("Verification in progress (usually 24–48 hours). Listings you publish now go live automatically once verified.", Tone.INFO)
        "SUSPENDED" -> NoteBox("Your car seller profile is suspended. Contact support.", Tone.WARN)
        else -> {}
    }
    PrimaryButton("Add a car", sub = "5 photos → AI advert in minutes · listing is free") { open("dealerVehicle/new") }
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Stat("Selo Ledger", moneyShort(dash["ledgerBalanceMinor"], cur), Modifier.weight(1f)); Stat("In escrow", moneyShort(dash["inEscrowMinor"], cur), Modifier.weight(1f)) }
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Stat("Sales this month", moneyShort(dash["salesThisMonthMinor"], cur), Modifier.weight(1f)); Stat("Net to you", moneyShort(dash["netThisMonthMinor"], cur), Modifier.weight(1f)) }
    SeloCard {
        listOf("active" to "Live listings", "reserved" to "Reserved", "awaitingDelivery" to "Paid, awaiting handover", "drafts" to "Drafts", "paused" to "Paused", "soldThisMonth" to "Sold this month",
            "enquiries" to "Unread enquiries", "openOffers" to "Open offers", "disputes" to "Problems reported", "views" to "Total views").forEach { (k, l) -> KvRow(l, c[k].n().toString()) }
        KvRow("Commission this month", money(dash["commissionThisMonthMinor"], cur))
        Sub("Money moves to your Selo Ledger only after the buyer accepts the car and gives you their code.")
    }
    val att = dash["attention"].l()
    if (att.isNotEmpty()) { SectionLabel("Needs your attention"); att.forEach { a -> SeloCard(Modifier.clickable {
        a["orderId"]?.let { open("carOrder/$it") } ?: a["threadId"]?.let { open("carThread/$it") } ?: a["vehicleId"]?.let { open("dealerVehicle/$it") } }) { Text(a["text"].s(), fontSize = 13.5.sp) } } }
    Promises(forDealer = true)
}

@Composable private fun Stat(label: String, value: String, modifier: Modifier) = SeloCard(modifier) { Text(label, color = Selo.Mute, fontSize = 12.sp); Text(value, fontWeight = FontWeight.ExtraBold, fontSize = 18.sp) }

@Composable
private fun DealerCars(open: (String) -> Unit, tick: Int) {
    var t by remember { mutableIntStateOf(0) }
    val (r, err, retry) = rememberAuto("auto_myVehicles", key = listOf(tick, t))
    val act = rememberAct()
    OutlineButton("Add a car") { open("dealerVehicle/new") }
    if (r == null) { Loading(err, retry); return }
    r["vehicles"].l().forEach { v ->
        CarCard(v, { open("dealerVehicle/${v["id"]}") }) {
            Column(horizontalAlignment = Alignment.End) {
                StatusChip(if (v["publishRequested"] == true) "Waiting verification" else v["status"].s().lowercase().replace('_', ' '), if (v["status"] == "AVAILABLE") Tone.OK else Tone.GREY)
                Text("${v["views"].n()} views · ${v["saves"].n()} saves", fontSize = 11.sp, color = Selo.Mute)
                if (v["flags"].n() > 0) Text("Under review", fontSize = 11.sp, color = Selo.AmberDark)
            }
        }
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.horizontalScroll(rememberScrollState())) {
            val st = v["status"].s(); val id = v["id"]
            fun go(a: String, msg: String) = act.run("auto_vehicleStatus", mapOf("vehicleId" to id, "action" to a), msg) { t++ }
            if (st == "AVAILABLE") SeloChip("Pause", false) { go("pause", "Paused") }
            if (st == "PAUSED") SeloChip("Reactivate", false) { go("reactivate", "Live again") }
            if (st in listOf("AVAILABLE", "PAUSED", "DRAFT")) SeloChip("Sold elsewhere", false) { go("sold_elsewhere", "Marked sold") }
            if (st in listOf("AVAILABLE", "PAUSED", "DRAFT", "SOLD")) SeloChip("Archive", false) { go("archive", "Archived") }
            SeloChip("View as buyer", false) { open("car/$id") }
            SeloChip("Video ad · Selo AI Studio", false) { open("adstudio/vehicle:$id") }
        }
    }
    if (r["vehicles"].l().isEmpty()) Sub("No cars yet. Add your first car — it takes about five minutes.")
}

/* ================================================================== add / edit a vehicle: photos → details → AI advert */

private val SLOT_LABEL = linkedMapOf("side" to "Side exterior", "front" to "Front exterior", "rear" to "Rear exterior", "interior" to "Interior / dashboard", "detail" to "Engine or detail")
private val HISTORY = listOf("serviceHistory" to "Service history", "accidentHistory" to "Accident history", "importCountry" to "Imported from", "customs" to "Customs clearance",
    "fitness" to "Road fitness", "insurance" to "Insurance", "defects" to "Known defects", "warranty" to "Warranty")

@Composable
fun AddVehicleScreen(idArg: String, onBack: () -> Unit, open: (String) -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    val (loc, _, _) = rememberAuto("auto_locations")
    var id by remember { mutableStateOf(idArg.takeIf { it != "new" }) }
    val (existing, _, _) = rememberAuto(if (idArg == "new") "auto_dealerGet" else "auto_vehicle", if (idArg == "new") emptyMap() else mapOf("id" to idArg))
    val act = rememberAct()
    var step by remember { mutableIntStateOf(1) }
    // photos: slot → local Uri (new) or stored path (existing)
    val local = remember { mutableStateMapOf<String, Uri>() }
    val stored = remember { mutableStateMapOf<String, String>() }   // slot → listing-uploads path or existing media path
    val shown = remember { mutableStateMapOf<String, String>() }    // slot → url to show
    var video by remember { mutableStateOf<Uri?>(null) }
    val sp = remember { mutableStateMapOf<String, String>() }
    val src = remember { mutableStateMapOf<String, String>() }
    var price by remember { mutableStateOf("") }; var was by remember { mutableStateOf("") }; var min by remember { mutableStateOf("") }
    var negotiable by remember { mutableStateOf(false) }; var vin by remember { mutableStateOf("") }; var plate by remember { mutableStateOf("") }
    val services = remember { mutableStateListOf<MutableMap<String, Any?>>() }
    var province by remember { mutableStateOf("") }; var town by remember { mutableStateOf("") }
    var ad by remember { mutableStateOf<Map<String, Any?>?>(null) }
    var busy by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(existing) {
        val v = existing ?: return@LaunchedEffect
        if (idArg == "new") { val d = v["dealer"].m(); province = d["province"].s(); town = d["town"].s(); return@LaunchedEffect }
        v["specs"].m().forEach { (k, x) -> if (x != null && x.s() != "0") sp[k] = x.s() }
        province = v["province"].s(); town = v["town"].s()
        price = (v["priceMinor"].n() / 100).toString(); v["originalMinor"]?.let { was = (it.n() / 100).toString() }; v["minPriceMinor"]?.let { min = (it.n() / 100).toString() }
        negotiable = v["negotiable"] == true
        v["media"].m()["originals"].l().forEach { m -> shown[m["slot"].s()] = m["url"].s() }
        v["services"].l().forEach { s -> services.add(s.toMutableMap()) }
        v["facts"].l().forEach { fct -> if (fct["source"] == "DOCUMENT") src[fct["key"].s()] = "DOCUMENT" }
    }
    val v = loc?.get("vocab").m()
    var slot by remember { mutableStateOf("side") }
    val pick = rememberPhotoSource("Car photo") { uri -> local[slot] = uri; shown[slot] = uri.toString(); stored.remove(slot) }
    val videoLauncher = androidx.activity.compose.rememberLauncherForActivityResult(androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia()) { u -> if (u != null) video = u }
    val pickVideo = { videoLauncher.launch(androidx.activity.result.PickVisualMediaRequest(androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia.VideoOnly)) }

    suspend fun uploadPhotos(): List<Map<String, String>>? = runCatching {
        val todo = local.keys.filter { stored[it] == null }.toList()
        if (todo.isNotEmpty()) { val paths = app.backend.uploadMedia(todo.map { local[it]!! }) { }; todo.zip(paths).forEach { (s, p) -> stored[s] = p } }
        local.keys.mapNotNull { s -> stored[s]?.let { mapOf("slot" to s, "path" to it) } }
    }.onFailure { app.fail(it.message) }.getOrNull()

    fun specsMap(): Map<String, Any?> = sp.toMap().mapValues { (k, x) -> if (k in listOf("year", "engineCc", "mileageKm", "previousOwners", "importYear")) x.filter(Char::isDigit).toLongOrNull() else x }

    fun saveAll(then: (String) -> Unit) = scope.launch {
        busy = "save"
        val photos = uploadPhotos()
        if (photos == null) { busy = null; return@launch }
        val videoPath = video?.let { runCatching { app.backend.uploadMedia(listOf(it)) {}.first() }.getOrNull() }
        val data = mutableMapOf<String, Any?>("id" to id, "specs" to specsMap(), "province" to province, "town" to town, "sources" to src.toMap(),
            "priceMinor" to (price.toLongOrNull() ?: 0) * 100, "originalMinor" to was.toLongOrNull()?.let { it * 100 }, "minPriceMinor" to min.toLongOrNull()?.let { it * 100 },
            "negotiable" to negotiable, "services" to services.map { it.toMap() })
        if (vin.isNotBlank()) data["vin"] = vin; if (plate.isNotBlank()) data["plate"] = plate
        // Unchanged photos are sent back with their stored path; the server keeps those as they are.
        val kept = existing?.get("media").m()["originals"].l().filter { local[it["slot"].s()] == null && it["path"] != null }.map { mapOf("slot" to it["slot"].s(), "path" to it["path"].s()) }
        if (photos.isNotEmpty() || id == null) data["photos"] = kept + photos
        if (videoPath != null) data["videoPath"] = videoPath
        busy = null
        act.run("auto_vehicleSave", data) { r -> id = r["id"].s(); local.clear(); video = null
            r["problems"].sl().takeIf { it.isNotEmpty() }?.let { app.info(it.joinToString(" ")) }; then(r["id"].s()) }
    }

    AutoPage(if (idArg == "new") "Add a car" else "Edit car", listOf("Photos", "Details & price", "AI advert")[step - 1], { if (step > 1) step-- else onBack() }, steps = step to 3) {
        when (step) {
            1 -> {
                Sub("Up to 5 original photos, one for each position. AI may later improve lighting and colour only — never the car itself.")
                SLOT_LABEL.forEach { (k, l) ->
                    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.fillMaxWidth().clickable { slot = k; pick() }) {
                        CarImage(shown[k], Modifier.size(110.dp, 74.dp), if (shown[k] == null) "+ ADD" else null)
                        Spacer(Modifier.width(10.dp))
                        Column(Modifier.weight(1f)) { Text(l, fontWeight = FontWeight.Bold); Sub(if (shown[k] == null) "Tap to take or choose a photo" else "Tap to replace") }
                        if (shown[k] != null) Icon(Icons.Outlined.CheckCircle, null, tint = Selo.Green)
                    }
                }
                OutlineButton(if (video != null) "Walkaround video selected ✓" else "Add a walkaround video (optional)") { pickVideo() }
                PrimaryButton("Continue", enabled = shown.isNotEmpty(), whyDisabled = "Add at least one photo.") { step = 2 }
            }
            2 -> {
                SeloCard {
                    SectionLabel("Vehicle")
                    @Composable fun F(k: String, l: String, kb: KeyboardType = KeyboardType.Text, mod: Modifier = Modifier) = SeloField(l, sp[k] ?: "", { sp[k] = it }, mod, keyboard = kb)
                    @Composable fun C(k: String, l: String, opts: List<String>) { SectionLabel(l); Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) { opts.forEach { o -> SeloChip(o, sp[k] == o) { sp[k] = o } } } }
                    C("make", "Make", v["makes"].sl()); F("make", "Make (or type it)")
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { F("model", "Model", mod = Modifier.weight(1f)); F("trim", "Trim / variant", mod = Modifier.weight(1f)) }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { F("year", "Year", KeyboardType.Number, Modifier.weight(1f)); F("mileageKm", "Mileage (km)", KeyboardType.Number, Modifier.weight(1f)) }
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { F("engineCc", "Engine (cc)", KeyboardType.Number, Modifier.weight(1f)); F("colour", "Colour", mod = Modifier.weight(1f)) }
                    C("body", "Body type", v["bodies"].sl()); C("transmission", "Transmission", v["transmissions"].sl()); C("fuel", "Fuel", v["fuels"].sl())
                    C("drivetrain", "Drivetrain", v["drivetrains"].sl()); C("steering", "Steering", v["steering"].sl()); C("condition", "Condition", v["conditions"].sl()); C("registration", "Registration", v["registration"].sl())
                }
                SeloCard {
                    SectionLabel("History and documents")
                    Sub("Tick “document” only if you can show a document for it. Anything you leave blank shows buyers “Not provided”.")
                    HISTORY.forEach { (k, l) ->
                        when (k) {
                            "customs" -> { SectionLabel(l); Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) { v["customs"].sl().forEach { o -> SeloChip(o, sp[k] == o) { sp[k] = o } } } }
                            "fitness" -> { SectionLabel(l); Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) { v["fitness"].sl().forEach { o -> SeloChip(o, sp[k] == o) { sp[k] = o } } } }
                            "insurance" -> { SectionLabel(l); Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) { v["insurance"].sl().forEach { o -> SeloChip(o, sp[k] == o) { sp[k] = o } } } }
                            else -> SeloField(l, sp[k] ?: "", { sp[k] = it }, singleLine = k != "defects")
                        }
                        if (!sp[k].isNullOrBlank()) CheckRow(src[k] == "DOCUMENT", { if (it) src[k] = "DOCUMENT" else src[k] = "SELLER" }, "I have a document for this")
                    }
                    SeloField("Previous owners", sp["previousOwners"] ?: "", { sp["previousOwners"] = it.filter(Char::isDigit) }, keyboard = KeyboardType.Number)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        SeloField("VIN / chassis (private)", vin, { vin = it.uppercase() }, Modifier.weight(1f)); SeloField("Number plate (private)", plate, { plate = it.uppercase() }, Modifier.weight(1f)) }
                    Sub("Buyers see only the last 6 characters of the VIN until they buy.")
                }
                SeloCard {
                    SectionLabel("Location")
                    val provs = loc?.get("provinces").l()
                    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) { provs.forEach { p -> SeloChip(p["name"].s(), province == p["name"]) { province = p["name"].s() } } }
                    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        (provs.firstOrNull { it["name"] == province } ?: provs.firstOrNull())?.get("towns").sl().forEach { t -> SeloChip(t, town == t) { town = t } } }
                }
                SeloCard {
                    SectionLabel("Price")
                    SeloField("Selling price (K)", price, { price = it.filter(Char::isDigit) }, keyboard = KeyboardType.Number)
                    SeloField("Previous price, if discounted (K, optional)", was, { was = it.filter(Char::isDigit) }, keyboard = KeyboardType.Number)
                    Sub("A discount is shown only if it's real: up to the country's maximum, and a “was” price you never listed at is marked as seller-stated.")
                    existing?.get("fees").m().takeIf { it.isNotEmpty() }?.let { fee ->
                        price.toLongOrNull()?.takeIf { it > 0 }?.let { k -> // the server works out the real amounts when the sale completes
                            val gross = k * 100; val take = minOf(gross, Math.round(gross * (fee["commissionPct"] as? Number ?: 0).toDouble() / 100) + fee["platformFeeMinor"].n())
                            KvRow("SeloNaChipa ${wdPct(fee["commissionPct"])}%", "− " + money(take, "ZMW")); KvRow("You receive", money(gross - take, "ZMW"), strong = true) }
                        Sub(fee["note"].s()) }
                    SwitchRow("Open to offers (negotiable)", negotiable, { negotiable = it })
                    Sub(if (negotiable) "Buyers can send you an offer. Each offer expires if you don't answer in time; you accept, decline or counter, and so can the buyer."
                        else "Fixed price: buyers can buy or message you, but can't send offers.")
                    if (negotiable) { SeloField("Lowest price you'd accept (K, private)", min, { min = it.filter(Char::isDigit) }, keyboard = KeyboardType.Number)
                        Sub("Never shown to buyers. Used only to suggest counter-offers to you.") }
                }
                ServicesEditor(services, v["serviceKinds"].l())
                PrimaryButton("Save & continue", loading = act.busy || busy != null, enabled = price.isNotBlank()) { saveAll { step = 3 } }
            }
            else -> AdStep(id, existing, ad, { ad = it }, act, open)
        }
    }
}

@Composable
private fun ServicesEditor(services: MutableList<MutableMap<String, Any?>>, kinds: List<Map<String, Any?>>) = SeloCard {
    SectionLabel("Optional services (priced separately)")
    Sub("Buyers choose these on the quotation. Third-party services are paid to that provider, not to you.")
    services.toList().forEachIndexed { i, s ->
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) { Text("${s["name"]} · ${moneyShort(s["priceMinor"])}", fontWeight = FontWeight.Bold, fontSize = 13.sp)
                Sub(if (s["payee"] == "THIRD_PARTY") "${s["provider"]} (third party)" else "By you") }
            IconButton({ services.removeAt(i) }) { Icon(Icons.Outlined.Delete, "Remove", tint = Selo.Mute) }
        }
    }
    var kind by remember { mutableStateOf<String?>(null) }; var price by remember { mutableStateOf("") }; var third by remember { mutableStateOf(false) }
    var provider by remember { mutableStateOf("") }; var days by remember { mutableStateOf("") }; var mandatory by remember { mutableStateOf(false) }
    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) { kinds.forEach { k -> SeloChip(k["label"].s(), kind == k["id"]) { kind = k["id"].s() } } }
    if (kind != null) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { SeloField("Price (K)", price, { price = it.filter(Char::isDigit) }, Modifier.weight(1f), keyboard = KeyboardType.Number)
            SeloField("Days to complete", days, { days = it.filter(Char::isDigit) }, Modifier.weight(1f), keyboard = KeyboardType.Number) }
        SwitchRow("Provided by a third party", third, { third = it }); if (third) SeloField("Provider name", provider, { provider = it })
        SwitchRow("Required with this car", mandatory, { mandatory = it }, sub = "Use only when the law or the deal requires it")
        OutlineButton("Add service") {
            if (price.isNotBlank()) { services.add(mutableMapOf("kind" to kind, "name" to kinds.first { it["id"] == kind }["label"], "priceMinor" to price.toLong() * 100, "payee" to if (third) "THIRD_PARTY" else "DEALER",
                "provider" to provider, "days" to (days.toIntOrNull() ?: 0), "mandatory" to mandatory, "active" to true)); kind = null; price = ""; provider = ""; days = ""; third = false; mandatory = false }
        }
    }
}

@Composable
private fun AdStep(id: String?, existing: Map<String, Any?>?, ad: Map<String, Any?>?, setAd: (Map<String, Any?>) -> Unit, act: Act, open: (String) -> Unit) {
    var showOriginal by remember { mutableStateOf(false) }
    var head by remember(ad) { mutableStateOf(ad?.get("ad").m()["headline"].s()) }
    var desc by remember(ad) { mutableStateOf(ad?.get("ad").m()["description"].s()) }
    if (id == null) { NoteBox("Save the car first.", Tone.WARN); return }
    val app = LocalAppState.current
    OutlineButton("Make a video ad in Selo AI Studio", sub = "Car dealer templates: showroom hero, stock page, dealer sheet, price tag and more") { app.navRequest.value = "adstudio/vehicle:$id" }
    if (ad == null) {
        Promises(forDealer = true)
        PrimaryButton("Generate my AI advert", sub = "Takes up to a minute. Light and colour only; every claim is checked against your details.", loading = act.busy) {
            act.run("auto_generateAd", mapOf("vehicleId" to id)) { setAd(it) } }
        OutlineButton("Skip — publish with my original photos", sub = "Works even if AI is unavailable") {
            act.run("auto_publish", mapOf("vehicleId" to id, "withAd" to false)) { open("dealerHome") } }
        return
    }
    val a = ad["ad"].m()
    a["notes"].sl().forEach { NoteBox(it, Tone.INFO) }
    val enhanced = ad["enhanced"].l(); val originals = ad["originals"].l()
    if (enhanced.isNotEmpty()) Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) { SeloChip("AI-enhanced", !showOriginal) { showOriginal = false }; SeloChip("Originals", showOriginal) { showOriginal = true } }
    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        (if (showOriginal || enhanced.isEmpty()) originals else enhanced).forEach { p -> CarImage(p["url"].s(), Modifier.size(240.dp, 160.dp), if (showOriginal || enhanced.isEmpty()) "ORIGINAL" else "AI-ENHANCED") } }
    SeloCard {
        SectionLabel("Checks")
        a["checks"].l().forEach { c -> Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(if (c["ok"] == false) Icons.Outlined.Warning else Icons.Outlined.CheckCircle, null, tint = if (c["ok"] == false) Selo.AmberDark else Selo.Green, modifier = Modifier.size(18.dp))
            Spacer(Modifier.width(6.dp)); Text(c["label"].s(), fontSize = 13.sp) } }
        Sub(if (a["source"] == "AI") "Written by AI from your specification. Edit anything before approving." else "Factual advert from your specification.")
    }
    SeloField("Headline", head, { head = it })
    SeloField("Description", desc, { desc = it }, singleLine = false)
    a["social"].m()["whatsapp"]?.s()?.takeIf { it.isNotBlank() }?.let { SeloCard { SectionLabel("WhatsApp status text"); Text(it, fontSize = 13.sp) } }
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        OutlineButton("Regenerate", Modifier.weight(1f)) { act.run("auto_generateAd", mapOf("vehicleId" to id)) { setAd(it) } }
        OutlineButton("Save edits", Modifier.weight(1f)) { act.run("auto_adSave", mapOf("vehicleId" to id, "headline" to head, "description" to desc), "Saved") }
    }
    PrimaryButton("Approve & publish", loading = act.busy) {
        act.run("auto_adSave", mapOf("vehicleId" to id, "headline" to head, "description" to desc)) {
            act.run("auto_publish", mapOf("vehicleId" to id, "withAd" to true)) { open("dealerHome") } } }
    OutlineButton("Publish with original photos instead") { act.run("auto_publish", mapOf("vehicleId" to id, "withAd" to false)) { open("dealerHome") } }
}
