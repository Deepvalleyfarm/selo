package selo.Nachipa01.ui.screens.auto

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.theme.Selo

/** Cars picked for side-by-side comparison (up to four), kept while the app is open. */
object CompareSet { val ids = mutableStateListOf<String>() }

/* ================================================================== marketplace */

@Composable
fun CarsScreen(onBack: () -> Unit, open: (String) -> Unit) {
    val (loc, _, _) = rememberAuto("auto_locations")
    var text by remember { mutableStateOf("") }
    var query by remember { mutableStateOf("") }
    val f = remember { mutableStateMapOf<String, Any?>() }
    var sort by remember { mutableStateOf("best") }
    val key = listOf(query, f.toMap(), sort)
    val (res, err, retry) = rememberAuto("auto_search", mapOf("countryCode" to "ZM", "text" to query, "filters" to f.toMap(), "sort" to sort), key)
    var showFilters by remember { mutableStateOf(false) }
    AutoPage("Cars for sale", "Verified dealers · escrow-protected payments", onBack, trailing = {
        IconButton({ open("carGarage") }) { Icon(Icons.Outlined.Garage, "My cars", tint = Color.White) } }) {
        OutlinedTextField(text, { text = it }, Modifier.fillMaxWidth(), placeholder = { Text("Try “Toyota SUV under K300,000 in Lusaka”") }, singleLine = true,
            leadingIcon = { Icon(Icons.Outlined.Search, null) }, trailingIcon = { TextButton({ query = text.trim() }) { Text("Search", color = Selo.Red) } }, shape = RoundedCornerShape(14.dp))
        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            SeloChip("Filters", showFilters) { showFilters = !showFilters }
            listOf("best" to "Best match", "price_asc" to "Lowest price", "newest" to "Newest", "mileage" to "Lowest km").forEach { (k, l) -> SeloChip(l, sort == k) { sort = k } }
        }
        if (showFilters) FilterPanel(loc, f)
        val parsed = res?.get("filters").m().filterKeys { it != "countryCode" }
        if (query.isNotBlank() && parsed.isNotEmpty()) Sub("Understood as: " + parsed.entries.joinToString(" · ") { (k, v) -> if (k.startsWith("price")) "$k ${moneyShort(v)}" else "$k $v" })
        when {
            res == null -> Loading(err, retry)
            res["enabled"] == false -> NoteBox("Car sales aren't open in your country yet.", Tone.WARN)
            else -> {
                Text("${res["total"].n()} cars", color = Selo.Mute, fontSize = 12.sp)
                res["vehicles"].l().forEach { c -> CarCard(c, { open("car/${c["id"]}") }) }
                if (res["vehicles"].l().isEmpty()) NoteBox("No cars match. Tell dealers what you're looking for and we'll let you know when one is listed.", Tone.INFO)
            }
        }
        OutlineButton("Request a car", sub = "Describe the car you want; matching dealers are notified") { open("carRequest") }
        if (CompareSet.ids.size >= 2) PrimaryButton("Compare ${CompareSet.ids.size} cars") { open("carCompare") }
        ProtectionLink()
        Promises()
    }
}

@Composable
private fun FilterPanel(loc: Map<String, Any?>?, f: MutableMap<String, Any?>) = SeloCard {
    val v = loc?.get("vocab").m()
    val towns = loc?.get("provinces").l().flatMap { it["towns"].sl() }
    @Composable fun Chips(label: String, key: String, opts: List<String>) {
        SectionLabel(label)
        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            opts.forEach { o -> SeloChip(o, f[key] == o) { if (f[key] == o) f.remove(key) else f[key] = o } }
        }
    }
    Chips("Town", "town", towns)
    Chips("Make", "make", v["makes"].sl())
    Chips("Body", "body", v["bodies"].sl())
    Chips("Transmission", "transmission", v["transmissions"].sl())
    Chips("Fuel", "fuel", v["fuels"].sl())
    Chips("Drivetrain", "drivetrain", v["drivetrains"].sl())
    Chips("Condition", "condition", v["conditions"].sl())
    Chips("Registration", "registration", v["registration"].sl())
    var pmax by remember { mutableStateOf(((f["priceMax"] as? Number)?.toLong()?.div(100))?.toString() ?: "") }
    var ymin by remember { mutableStateOf(f["yearMin"]?.toString() ?: "") }
    var km by remember { mutableStateOf(f["mileageMax"]?.toString() ?: "") }
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        SeloField("Max price (K)", pmax, { pmax = it.filter(Char::isDigit); if (pmax.isBlank()) f.remove("priceMax") else f["priceMax"] = pmax.toLong() * 100 }, Modifier.weight(1f), keyboard = KeyboardType.Number)
        SeloField("Year from", ymin, { ymin = it.filter(Char::isDigit).take(4); if (ymin.length == 4) f["yearMin"] = ymin.toInt() else f.remove("yearMin") }, Modifier.weight(1f), keyboard = KeyboardType.Number)
    }
    SeloField("Max mileage (km)", km, { km = it.filter(Char::isDigit); if (km.isBlank()) f.remove("mileageMax") else f["mileageMax"] = km.toLong() }, keyboard = KeyboardType.Number)
    listOf("verifiedOnly" to "Verified dealers only", "negotiable" to "Negotiable", "discounted" to "Discounted").forEach { (k, l) ->
        SwitchRow(l, f[k] == true, { if (it) f[k] = true else f.remove(k) }) }
    TextButton({ f.clear(); pmax = ""; ymin = ""; km = "" }) { Text("Clear filters", color = Selo.Red) }
}

/* ================================================================== detail */

@Composable
fun CarDetailScreen(id: String, onBack: () -> Unit, open: (String) -> Unit) {
    val app = LocalAppState.current
    val ctx = LocalContext.current
    val (v, err, retry) = rememberAuto("auto_vehicle", mapOf("id" to id))
    val act = rememberAct()
    var showOriginals by remember { mutableStateOf(false) }
    var openAt by remember { mutableStateOf<Int?>(null) }
    var saved by remember(v) { mutableStateOf(v?.get("saved") == true) }
    AutoPage(v?.get("title")?.s() ?: "Car", v?.get("town")?.s(), onBack) {
        if (v == null) { Loading(err, retry); return@AutoPage }
        val media = v["media"].m()
        val enhanced = media["enhanced"].l(); val originals = media["originals"].l()
        val pics = if (showOriginals || enhanced.isEmpty()) originals else enhanced
        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (pics.isEmpty()) CarImage(null, Modifier.size(300.dp, 200.dp))
            pics.forEachIndexed { i, p -> CarImage(p["url"]?.s(), Modifier.size(300.dp, 200.dp).clickable(onClickLabel = "View full screen") { openAt = i },
                if (pics === enhanced) "AI-ENHANCED ${i + 1}/${pics.size}" else "ORIGINAL · ${p["label"] ?: p["slot"].s()}") }
        }
        openAt?.let { at -> selo.Nachipa01.ui.components.MediaViewer(pics.mapNotNull { p -> p["url"]?.s()?.takeIf { it.isNotBlank() }?.let {
            selo.Nachipa01.ui.components.GalleryItem(it, label = if (pics === enhanced) "AI-enhanced" else "Original · ${p["label"] ?: p["slot"].s()}") } }, at, v["title"]?.s()) { openAt = null } }
        if (enhanced.isNotEmpty()) Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            SeloChip("AI-enhanced", !showOriginals) { showOriginals = false }
            SeloChip("View ${originals.size} original photos", showOriginals) { showOriginals = true }
        }
        if (enhanced.isNotEmpty()) Sub("AI enhancement adjusts only light and colour. Always check the original photos.")
        media["video"].m()["url"]?.s()?.takeIf { it.isNotBlank() }?.let { url -> OutlineButton("Watch walkaround video") { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) } }
        media["promo"].m()["url"]?.s()?.takeIf { it.isNotBlank() }?.let { url -> OutlineButton("Watch the dealer's video ad", sub = "Made by the dealer with Selo AI Studio from their own photos") { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url))) } }
        SeloCard {
            Row(verticalAlignment = Alignment.Bottom) {
                Text(v["priceText"].s(), color = Selo.Red, fontWeight = FontWeight.ExtraBold, fontSize = 24.sp)
                if (v["discountPct"].n() > 0) { Spacer(Modifier.width(8.dp)); Text(money(v["originalMinor"], v["currency"]), color = Selo.Mute, fontSize = 13.sp,
                    style = androidx.compose.ui.text.TextStyle(textDecoration = androidx.compose.ui.text.style.TextDecoration.LineThrough)); Spacer(Modifier.width(6.dp)); StatusChip("${v["discountPct"].n()}% OFF", Tone.BRAND) }
            }
            v["discountNote"]?.s()?.let { Sub(it) }
            StatusChip(if (v["negotiable"] == true) "Negotiable" else "Fixed price", Tone.GREY)
            v["priceIntel"].m().takeIf { it.isNotEmpty() }?.let { pi ->
                Spacer(Modifier.height(8.dp))
                if (pi["label"] == "INSUFFICIENT_DATA") Sub("Price guide: not enough similar listings yet.")
                else {
                    Text("Price guide: ${PRICE_LABEL[pi["label"].s()] ?: ""}", fontWeight = FontWeight.Bold, fontSize = 13.sp)
                    Sub("Similar cars: ${moneyShort(pi["lowMinor"])} – ${moneyShort(pi["highMinor"])} (median ${moneyShort(pi["medianMinor"])}, ${pi["n"].n()} listings). ${pi["note"].s()}")
                }
            }
        }
        NoteBox(v["protection"].s().ifBlank { "Your money stays in Selo Escrow until you inspect and accept the car." }, Tone.OK, Icons.Outlined.Lock)
        v["ad"].m().takeIf { it.isNotEmpty() }?.let { ad -> SeloCard { H(ad["headline"].s()); Spacer(Modifier.height(4.dp)); Text(ad["description"].s(), fontSize = 13.5.sp)
            if (ad["aiWritten"] == true) Sub("Written with AI from the seller's specifications and approved by the seller.") } }
        SeloCard {
            SectionLabel("Specifications")
            val sp = v["specs"].m()
            listOf("year" to "Year", "mileageKm" to "Mileage (km)", "body" to "Body", "transmission" to "Transmission", "fuel" to "Fuel", "engineCc" to "Engine (cc)",
                "drivetrain" to "Drivetrain", "colour" to "Colour", "seats" to "Seats", "steering" to "Steering", "condition" to "Condition", "registration" to "Registration")
                .forEach { (k, l) -> sp[k]?.s()?.takeIf { it.isNotBlank() && it != "0" }?.let { KvRow(l, it) } }
            Sub("Specifications are declared by the seller unless marked otherwise below.")
            Spacer(Modifier.height(6.dp))
            v["facts"].l().forEach { fct -> Row(Modifier.padding(vertical = 3.dp), verticalAlignment = Alignment.CenterVertically) {
                Text(fct["label"].s(), color = Selo.Mute, fontSize = 13.sp, modifier = Modifier.weight(1f))
                Column(horizontalAlignment = Alignment.End) { Text(fct["value"]?.s() ?: "Not provided", fontWeight = FontWeight.Bold, fontSize = 13.sp)
                    Text(fct["sourceLabel"].s(), fontSize = 10.sp, color = when (fct["source"]) { "DOCUMENT" -> Selo.GreenDark; "NOT_PROVIDED" -> Selo.AmberDark; else -> Selo.Mute }) }
            } }
            v["vin"]?.s()?.takeIf { it.isNotBlank() }?.let { KvRow("VIN", it, mono = true) }
        }
        val d = v["dealer"].m()
        SeloCard(Modifier.clickable { open("dealer/${d["uid"]}") }) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Avatar(d["logoUrl"]?.s(), d["name"].s())
                Spacer(Modifier.width(10.dp))
                Column(Modifier.weight(1f)) { Text(d["name"].s(), fontWeight = FontWeight.Bold)
                    Sub(listOfNotNull(d["badge"].m()["label"]?.s(), d["town"]?.s(), d["rating"].m().takeIf { it.isNotEmpty() }?.let { "★ ${it["avg"]} (${it["count"].n()})" }).joinToString(" · ")) }
                Icon(Icons.Outlined.ChevronRight, null, tint = Selo.Mute)
            }
            d["verificationNote"]?.s()?.let { Sub(it) }
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(top = 8.dp)) {
                d["phone"]?.s()?.takeIf { it.isNotBlank() }?.let { ph -> OutlineButton("Call", Modifier.weight(1f)) { ctx.startActivity(Intent(Intent.ACTION_DIAL, Uri.parse("tel:$ph"))) } }
                d["whatsapp"]?.s()?.takeIf { it.isNotBlank() }?.let { w -> OutlineButton("WhatsApp", Modifier.weight(1f)) { runCatching { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://wa.me/${w.filter(Char::isDigit)}"))) } } }
            }
        }
        val svcs = v["services"].l()
        if (svcs.isNotEmpty()) SeloCard {
            SectionLabel("Optional services (priced separately)")
            svcs.forEach { s -> KvRow("${s["name"]}${if (s["mandatory"] == true) " · required" else ""}", s["priceText"].s())
                Sub(if (s["payee"] == "THIRD_PARTY") "Provided by ${s["provider"]} (third party) · ${s["days"].n()} days" else "Provided by the dealer · ${s["days"].n()} days") }
        }
        val mine = v["myOrder"].m()
        if (v["owner"] == true) NoteBox("This is your listing.", Tone.INFO)
        else if (mine.isNotEmpty()) PrimaryButton("Open my purchase · ${ORDER_STATUS[mine["status"].s()] ?: ""}") { open("carOrder/${mine["id"]}") }
        else if (v["status"] == "AVAILABLE") {
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlineButton(if (v["negotiable"] == true) "Make offer" else "Message", Modifier.weight(1f)) { open("carThread/${v["myThreadId"]?.s() ?: "v:$id"}") }
                PrimaryButton("Buy now", Modifier.weight(1f), enabled = v["paymentsEnabled"] == true, whyDisabled = "Escrow payments for cars aren't switched on in this country yet. Contact the dealer.") { open("carQuote/$id") }
            }
        } else NoteBox(if (v["status"] == "RESERVED") "Another buyer is paying for this car. Save it to hear if it becomes available." else "This car is no longer available.", Tone.WARN)
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlineButton(if (saved) "Saved ♥" else "Save", Modifier.weight(1f)) { act.run("auto_save", mapOf("vehicleId" to id, "on" to !saved)) { saved = it["saved"] == true } }
            OutlineButton(if (id in CompareSet.ids) "In compare" else "Compare", Modifier.weight(1f)) { if (id in CompareSet.ids) CompareSet.ids.remove(id) else if (CompareSet.ids.size < 4) CompareSet.ids.add(id) else app.info("Compare up to 4 cars.") }
            OutlineButton("Share", Modifier.weight(1f)) {
                ctx.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, "${v["title"]} · ${v["priceText"]} on SeloNaChipa"), "Share car")) }
        }
        if (v["owner"] != true) OutlineButton("Request an independent inspection", sub = "We arrange an inspector and tell you the price first") {
            act.run("auto_inspectionRequest", mapOf("vehicleId" to id)) }
        v["inspections"].l().filter { it["report"] != null }.forEach { i -> SeloCard { SectionLabel("Independent inspection report"); Text(i["report"].m()["summary"].s(), fontSize = 13.sp); Sub(i["report"].m()["disclaimer"].s()) } }
        ProtectionLink()
        val rv = v["reviews"].l()
        if (rv.isNotEmpty()) SeloCard { SectionLabel("Verified buyer reviews"); rv.forEach { r -> Text("★ ${r["overall"]} · ${r["buyerName"]}", fontWeight = FontWeight.Bold, fontSize = 13.sp); if (r["text"].s().isNotBlank()) Sub(r["text"].s()) } }
        if (v["similar"].l().isNotEmpty()) { SectionLabel("Similar cars"); v["similar"].l().forEach { c -> CarCard(c, { open("car/${c["id"]}") }) } }
    }
}

/* ================================================================== negotiation */

@Composable
fun CarThreadScreen(key: String, onBack: () -> Unit, open: (String) -> Unit) {
    val args = if (key.startsWith("v:")) mapOf("vehicleId" to key.removePrefix("v:")) else mapOf("threadId" to key)
    var tick by remember { mutableIntStateOf(0) }
    val (r, err, retry) = rememberAuto("auto_thread", args, tick)
    val act = rememberAct()
    var msg by remember { mutableStateOf("") }
    var amount by remember { mutableStateOf("") }
    AutoPage("Negotiation", r?.get("thread").m()["vehicleTitle"]?.s(), onBack) {
        if (r == null) { Loading(err, retry); return@AutoPage }
        val t = r["thread"].m(); val me = r["as"].s(); val tid = t["id"].s()
        val offer = t["offer"].m()
        SeloCard {
            KvRow("Asking price", money(t["askingMinor"], t["currency"]), strong = true)
            KvRow("Round", t["round"].n().toString())
            t["offers"].l().forEach { o -> KvRow("${if (o["by"] == "BUYER") "Buyer" else "Dealer"} offered", "${money(o["amountMinor"], t["currency"])} · ${o["status"].s().lowercase()}") }
        }
        t["accepted"].m().takeIf { it.isNotEmpty() }?.let { a ->
            NoteBox("Agreed at ${money(a["amountMinor"], t["currency"])} — price locked for ${hoursLeft(a["lockedUntilMs"])}.", Tone.OK, Icons.Outlined.Lock)
            if (me == "BUYER") PrimaryButton("Get quotation & buy") { open("carQuote/${t["vehicleId"]}") }
        }
        if (offer.isNotEmpty() && offer["status"] == "OPEN" && offer["expired"] != true) SeloCard {
            Text("${if (offer["by"] == me) "Your" else if (offer["by"] == "BUYER") "Buyer's" else "Dealer's"} offer: ${money(offer["amountMinor"], t["currency"])}", fontWeight = FontWeight.ExtraBold, fontSize = 18.sp)
            Sub("Valid for ${hoursLeft(offer["expiresAtMs"])}${offer["note"]?.s()?.takeIf { it.isNotBlank() }?.let { " · “$it”" } ?: ""}")
            if (offer["by"] != me) {
                Sub("Accepting locks this price so you can ${if (me == "BUYER") "pay" else "sell"} at it.")
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlineButton("Decline", Modifier.weight(1f)) { act.run("auto_offer", mapOf("threadId" to tid, "action" to "reject")) { tick++ } }
                    PrimaryButton("Accept", Modifier.weight(1f), loading = act.busy) { act.run("auto_offer", mapOf("threadId" to tid, "action" to "accept"), "Offer accepted") { tick++ } }
                }
            } else OutlineButton("Withdraw my offer") { act.run("auto_offer", mapOf("threadId" to tid, "action" to "withdraw")) { tick++ } }
        }
        r["payout"].m().takeIf { it.isNotEmpty() }?.let { p -> NoteBox(p["text"].s(), Tone.INFO) }
        r["suggestion"].m().takeIf { it.isNotEmpty() }?.let { s -> NoteBox("Suggested counter: ${s["text"]}. ${s["note"]}", Tone.FUND, Icons.Outlined.AutoAwesome) }
        if (t["accepted"] == null || t["accepted"].m().isEmpty()) SeloCard {
            val counter = offer.isNotEmpty() && offer["status"] == "OPEN" && offer["by"] != me
            SeloField(if (counter) "Your counter-offer (K)" else "Your offer (K)", amount, { amount = it.filter(Char::isDigit) }, keyboard = KeyboardType.Number)
            PrimaryButton(if (counter) "Send counter-offer" else "Send offer", enabled = amount.isNotBlank() && (counter || me == "BUYER"), loading = act.busy,
                whyDisabled = if (me != "BUYER") "Wait for the buyer's offer, then counter it." else "Enter an amount.") {
                act.run("auto_offer", args + mapOf("threadId" to tid.ifBlank { null }, "action" to if (counter) "counter" else "offer", "amountMinor" to amount.toLong() * 100), "Sent") { amount = ""; tick++ }
            }
        }
        SectionLabel("Messages")
        r["messages"].l().forEach { m -> val mine = m["by"] == me
            Column(Modifier.fillMaxWidth(), horizontalAlignment = if (mine) Alignment.End else Alignment.Start) {
                Text(m["text"].s(), Modifier.background(if (mine) Selo.RedTint else Color.White, RoundedCornerShape(12.dp)).padding(10.dp), fontSize = 13.5.sp)
                m["warning"]?.s()?.let { Text(it, color = Selo.AmberDark, fontSize = 11.sp) }
                Text(whenText(m["atMs"]), color = Selo.Mute, fontSize = 10.sp)
            } }
        Row(verticalAlignment = Alignment.CenterVertically) {
            OutlinedTextField(msg, { msg = it }, Modifier.weight(1f), placeholder = { Text("Ask about the car…") }, shape = RoundedCornerShape(14.dp))
            IconButton({ if (msg.isNotBlank()) act.run("auto_message", mapOf("threadId" to tid, "text" to msg)) { msg = ""; tick++ } }) { Icon(Icons.Outlined.Send, "Send", tint = Selo.Red) }
        }
        NoteBox("Keep payment inside SeloNaChipa. Money sent to a personal number isn't protected by escrow.", Tone.WARN)
    }
}

/* ================================================================== quotation */

@Composable
fun CarQuoteScreen(vehicleId: String, onBack: () -> Unit, open: (String) -> Unit) {
    val app = LocalAppState.current
    val sel = remember { mutableStateListOf<String>() }
    val (q, err, retry) = rememberAuto("auto_quote", mapOf("vehicleId" to vehicleId, "serviceIds" to sel.toList(), "msisdn" to app.session.value?.msisdn), sel.toList())
    val act = rememberAct()
    var agree by remember { mutableStateOf(false) }
    AutoPage("Quotation", q?.get("number")?.s(), onBack) {
        if (q == null) { Loading(err, retry); return@AutoPage }
        if (q["negotiated"] == true) NoteBox("Negotiated price locked for ${hoursLeft(q["lockedUntilMs"])}.", Tone.OK, Icons.Outlined.Lock)
        val svcs = q["services"].l()
        if (svcs.isNotEmpty()) SeloCard {
            SectionLabel("Optional services")
            svcs.forEach { s -> CheckRow(s["selected"] == true, { on -> if (s["mandatory"] == true) app.info("This service is required by the dealer.") else if (on) sel.add(s["id"].s()) else sel.remove(s["id"].s()) },
                "${s["name"]} · ${s["priceText"]} · ${if (s["payee"] == "THIRD_PARTY") "${s["provider"]} (third party)" else "dealer"}${if (s["mandatory"] == true) " · required" else ""}") }
        }
        SeloCard {
            q["lines"].l().forEach { l -> KvRow(l["label"].s(), l["amountText"].s()); Sub("Paid to ${l["payeeLabel"]}") }
            HorizontalDivider(color = Selo.Line, modifier = Modifier.padding(vertical = 6.dp))
            KvRow("Total", q["totalText"].s(), strong = true, valueColor = Selo.Red)
            Sub("Paid as ${q["payments"].n()} mobile money payments of up to ${q["perPaymentMaxText"]} each. Every payment is held in Selo Escrow.")
        }
        NoteBox(q["note"].s(), Tone.INFO)
        Sub("The car is reserved for you for ${q["reservationHours"].n()} hours while you pay. If you don't finish, anything you paid is refunded.")
        CheckRow(agree, { agree = it }, "I understand that my money is held in escrow and released to the dealer only after I accept the car and give my code.")
        PrimaryButton("Reserve & pay", enabled = agree && q["paymentsEnabled"] == true, loading = act.busy, whyDisabled = if (!agree) "Tick the box to continue." else "Payments aren't switched on in this country yet.") {
            act.run("auto_buy", mapOf("quoteId" to q["quoteId"])) { r -> open("carOrder/${r["orderId"]}") } }
        ProtectionLink()
    }
}

/* ================================================================== order: payment, handover, acceptance (buyer and dealer) */

private val DISPUTE = listOf("not_delivered" to "Car not delivered", "wrong_vehicle" to "Wrong vehicle", "different_from_advert" to "Different from the advert", "undisclosed_damage" to "Undisclosed damage",
    "wrong_mileage_or_specs" to "Wrong mileage or specifications", "missing_accessories" to "Missing accessories or keys", "missing_documents" to "Missing documents", "service_not_provided" to "Paid service not provided", "other" to "Something else")

@Composable
fun CarOrderScreen(orderId: String, onBack: () -> Unit, open: (String) -> Unit) {
    val app = LocalAppState.current
    var tick by remember { mutableIntStateOf(0) }
    val (o, err, retry) = rememberAuto("auto_order", mapOf("orderId" to orderId), tick)
    val act = rememberAct()
    AutoPage("Car purchase", o?.get("number")?.s(), onBack, trailing = { IconButton({ tick++ }) { Icon(Icons.Outlined.Refresh, "Refresh", tint = Color.White) } }) {
        if (o == null) { Loading(err, retry); return@AutoPage }
        val st = o["status"].s(); val buyer = o["as"] == "BUYER"; val cur = o["currency"]
        SeloCard {
            Row(verticalAlignment = Alignment.CenterVertically) { Text(o["title"].s(), fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f)); StatusChip(ORDER_STATUS[st] ?: st, statusTone(st)) }
            Sub(if (buyer) "Dealer: ${o["dealerName"]}" else "Buyer: ${o["buyerName"]}")
            Spacer(Modifier.height(8.dp))
            val pct = if (o["totalMinor"].n() > 0) o["receivedMinor"].n().toFloat() / o["totalMinor"].n() else 0f
            LinearProgressIndicator({ pct.coerceIn(0f, 1f) }, Modifier.fillMaxWidth().height(8.dp), color = Selo.Green, trackColor = Selo.Line)
            KvRow("Received in escrow", "${o["receivedText"]} of ${o["totalText"]}", strong = true)
            KvRow("Payments", "${o["paymentsConfirmed"].n()} of ${o["plannedPayments"].n()} confirmed")
            if (st in listOf("RESERVED", "PART_PAID")) o["reservationUntilMs"]?.let { KvRow("Reserved for", hoursLeft(it)) }
            o["protection"].m()["help"]?.s()?.let { Sub(it) }
        }
        if (buyer) BuyerOrderActions(o, act, { tick++ }, open) else DealerOrderActions(o, act) { tick++ }
        SeloCard { SectionLabel("Quotation"); o["lines"].l().forEach { l -> KvRow(l["label"].s(), l["amountText"].s()) } }
        if (o["payments"].l().isNotEmpty()) SeloCard {
            SectionLabel("Payments")
            o["payments"].l().forEach { p -> KvRow("#${p["seq"].n()} · ${p["network"].s().uppercase()} · ${p["ref"]}", "${p["amountText"]} · ${p["status"].s().lowercase()}", mono = false) }
            if (buyer) Sub("Only payments shown as confirmed count. Receipts are in Account → My receipts.")
        }
        SeloCard { SectionLabel("Timeline"); o["timeline"].l().forEach { e -> KvRow(e["event"].s().replace('_', ' ').lowercase().replaceFirstChar { it.uppercase() }, "${whenText(e["atMs"])} · ${e["by"].s().lowercase()}") } }
        o["dispute"].m().takeIf { it.isNotEmpty() }?.let { d -> SeloCard { SectionLabel("Problem report"); KvRow("Reason", d["reasonLabel"].s()); KvRow("Status", d["status"].s())
            Text(d["description"].s(), fontSize = 13.sp); d["decisionNote"]?.s()?.let { Sub("Decision: ${d["decision"]} — $it") } } }
        if (buyer) ProtectionLink()
    }
}

@Composable
private fun BuyerOrderActions(o: Map<String, Any?>, act: Act, reload: () -> Unit, open: (String) -> Unit) {
    val app = LocalAppState.current
    val st = o["status"].s(); val id = o["id"].s()
    var wallet by remember { mutableStateOf(app.session.value?.msisdn ?: "") }
    var showReport by remember { mutableStateOf(false) }
    if (st in listOf("RESERVED", "PART_PAID", "PAYMENT_OVERDUE")) SeloCard {
        SectionLabel("Pay the next installment")
        if (o["pendingRef"] != null) NoteBox("Approve the payment on your phone. It appears here once the network confirms it.", Tone.INFO)
        SeloField("Mobile money number", wallet, { wallet = it }, keyboard = KeyboardType.Phone)
        PrimaryButton("Pay ${o["nextPaymentText"] ?: ""}", sub = "Payment ${o["paymentsConfirmed"].n() + 1} of ${o["plannedPayments"].n()} · Airtel, MTN or Zamtel", loading = act.busy) {
            act.run("auto_pay", mapOf("orderId" to id, "msisdn" to wallet)) { r -> app.info(r["message"].s()); reload() } }
        TextButton({ act.run("auto_cancel", mapOf("orderId" to id), "Purchase cancelled. Anything you paid is being refunded.") { reload() } }) { Text("Cancel purchase", color = Selo.Mute) }
    }
    if (st == "FUNDED") NoteBox("Fully paid and locked in Selo Escrow. Arrange to see the car; the dealer starts the handover when you're there.", Tone.OK, Icons.Outlined.Lock)
    if (st in listOf("HANDOVER_STARTED", "ACCEPTED")) {
        SeloCard {
            SectionLabel("Your handover code")
            if (o["codeLocked"] == true) NoteBox("The code is locked after wrong tries. SeloNaChipa will contact you; your money stays in escrow.", Tone.WARN)
            else o["code"]?.s()?.let { c -> Text(c.chunked(3).joinToString(" "), fontFamily = FontFamily.Monospace, fontWeight = FontWeight.ExtraBold, fontSize = 34.sp, color = Selo.Ink)
                Sub("Valid for ${hoursLeft(o["codeExpiresAtMs"])}. ${if (st == "ACCEPTED") "Give it to the dealer now to complete the purchase." else "Do NOT share it until you have inspected and accepted the car."}") }
                ?: OutlineButton("Send my code again") { act.run("auto_resendCode", mapOf("orderId" to id), "Code sent") { reload() } }
        }
    }
    if (st == "HANDOVER_STARTED") AcceptCard(o, act, reload)
    if (st in listOf("FUNDED", "HANDOVER_STARTED", "ACCEPTED", "PART_PAID", "PAYMENT_OVERDUE") && o["disputeOpen"] != true) {
        if (!showReport) OutlineButton("Report a problem", sub = "Your money stays locked while we review it") { showReport = true } else ReportProblem(id, act) { showReport = false; reload() }
    }
    if (st in listOf("COMPLETED", "PARTLY_REFUNDED") && o["review"] == null) ReviewCard(id, act, reload)
}

@Composable
private fun AcceptCard(o: Map<String, Any?>, act: Act, reload: () -> Unit) = SeloCard {
    val checks = remember { mutableStateMapOf<String, Boolean>() }
    var ack by remember { mutableStateOf(false) }
    SectionLabel("Inspect, then accept")
    o["checklist"].l().forEach { c -> CheckRow(checks[c["key"].s()] == true, { checks[c["key"].s()] = it }, c["label"].s()) }
    HorizontalDivider(color = Selo.Line)
    CheckRow(ack, { ack = it }, "I have inspected the car and its documents in person and I accept it in its current condition. I understand that giving my code releases the money to the dealer.")
    PrimaryButton("I accept the car", enabled = ack, loading = act.busy, color = Selo.GreenDark, whyDisabled = "Tick the acknowledgement first.") {
        act.run("auto_accept", mapOf("orderId" to o["id"], "acknowledge" to true, "checklist" to checks.toMap(), "device" to android.os.Build.MODEL, "appVersion" to selo.Nachipa01.BuildConfig.VERSION_NAME), "Accepted. Give your code to the dealer.") { reload() } }
}

@Composable
private fun ReportProblem(orderId: String, act: Act, done: () -> Unit) = SeloCard {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    var reason by remember { mutableStateOf<String?>(null) }
    var text by remember { mutableStateOf("") }
    val evidence = remember { mutableStateListOf<String>() }
    var uploading by remember { mutableStateOf(false) }
    val pick = rememberPhotoSource("Add evidence") { uri -> uploading = true
        scope.launch { runCatching { app.backend.uploadPrivate("incidents", uri) }.onSuccess { evidence.add(it) }.onFailure { app.fail(it.message) }; uploading = false } }
    SectionLabel("Report a problem")
    DISPUTE.forEach { (k, l) -> RadioCard(reason == k, l, onClick = { reason = k }) }
    SeloField("What happened?", text, { text = it }, singleLine = false)
    OutlineButton(if (uploading) "Uploading…" else "Add photo evidence (${evidence.size})") { pick() }
    Sub("What happens next: the money stays locked in escrow, the dealer is asked for their side, and SeloNaChipa decides — release, partial refund or full refund. Nothing is released on a timer.")
    PrimaryButton("Submit report", enabled = reason != null && text.length >= 10 && !uploading, loading = act.busy, whyDisabled = "Choose a reason and describe the problem.") {
        act.run("auto_dispute", mapOf("orderId" to orderId, "reason" to reason, "description" to text, "evidence" to evidence.toList())) { done() } }
    TextButton(done) { Text("Cancel", color = Selo.Mute) }
}

@Composable
private fun ReviewCard(orderId: String, act: Act, reload: () -> Unit) = SeloCard {
    val aspects = listOf("accuracy" to "Car as described", "communication" to "Communication", "documents" to "Documents", "handover" to "Handover", "value" to "Value")
    val scores = remember { mutableStateMapOf<String, Int>() }
    var text by remember { mutableStateOf("") }
    SectionLabel("Rate your purchase")
    aspects.forEach { (k, l) -> Row(verticalAlignment = Alignment.CenterVertically) { Text(l, fontSize = 13.sp, modifier = Modifier.weight(1f))
        (1..5).forEach { i -> Text(if ((scores[k] ?: 0) >= i) "★" else "☆", color = Selo.Amber, fontSize = 22.sp, modifier = Modifier.clickable { scores[k] = i }.padding(2.dp)) } } }
    SeloField("Comment (optional)", text, { text = it }, singleLine = false)
    PrimaryButton("Submit review", enabled = scores.size == aspects.size, loading = act.busy, whyDisabled = "Rate each part.") {
        act.run("auto_review", mapOf("orderId" to orderId, "scores" to scores.toMap(), "text" to text), "Thanks for your review") { reload() } }
}

/* ================================================================== garage, requests, compare */

@Composable
fun CarGarageScreen(onBack: () -> Unit, open: (String) -> Unit) {
    var tab by remember { mutableIntStateOf(0) }
    val (r, err, retry) = rememberAuto("auto_buyerHome")
    val tabs = listOf("Purchases", "Offers", "Saved", "Recently viewed", "Requests")
    AutoPage("My cars", "Purchases, offers and saved cars", onBack) {
        Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) { tabs.forEachIndexed { i, l -> SeloChip(l, tab == i) { tab = i } } }
        if (r == null) { Loading(err, retry); return@AutoPage }
        when (tab) {
            0 -> { r["orders"].l().forEach { o -> SeloCard(Modifier.clickable { open("carOrder/${o["id"]}") }) {
                    Row { Text(o["title"].s(), fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f)); StatusChip(ORDER_STATUS[o["status"].s()] ?: "", statusTone(o["status"].s())) }
                    Sub("${o["receivedText"]} of ${o["totalText"]} in escrow · ${o["dealerName"]}") } }
                if (r["orders"].l().isEmpty()) Sub("No car purchases yet.") }
            1 -> { r["threads"].l().forEach { t -> SeloCard(Modifier.clickable { open("carThread/${t["id"]}") }) {
                    Text(t["vehicleTitle"].s(), fontWeight = FontWeight.Bold); Sub("${t["dealerName"]} · ${t["lastMessage"]}") } }
                if (r["threads"].l().isEmpty()) Sub("No enquiries or offers yet.") }
            2 -> r["saved"].l().forEach { c -> CarCard(c, { open("car/${c["id"]}") }) }
            3 -> r["recent"].l().forEach { c -> CarCard(c, { open("car/${c["id"]}") }) }
            else -> { OutlineButton("Request a car") { open("carRequest") }; r["requests"].l().forEach { q -> SeloCard { Text(q["text"].s(), fontWeight = FontWeight.Bold); Sub("${q["status"]} · ${q["matches"].sl().size} matches") } } }
        }
        if (CompareSet.ids.size >= 2) PrimaryButton("Compare ${CompareSet.ids.size} cars") { open("carCompare") }
        ProtectionLink()
    }
}

@Composable
fun CarRequestScreen(onBack: () -> Unit, open: (String) -> Unit) {
    var text by remember { mutableStateOf("") }
    var result by remember { mutableStateOf<Map<String, Any?>?>(null) }
    val act = rememberAct()
    AutoPage("Request a car", "Tell verified dealers what you're looking for", onBack) {
        SeloField("Describe the car", text, { text = it }, singleLine = false, placeholder = "e.g. Toyota Harrier, 2019 or newer, automatic, below K250,000, Lusaka")
        PrimaryButton("Send request", enabled = text.length >= 6, loading = act.busy) { act.run("auto_vehicleRequest", mapOf("text" to text), "Request saved. We'll notify you about matches.") { result = it } }
        Sub("Dealers see your request without your contact details. You'll be notified when a matching car is listed (for 30 days).")
        result?.let { r -> SectionLabel("Cars that already match"); r["matches"].l().forEach { c -> CarCard(c, { open("car/${c["id"]}") }) }; if (r["matches"].l().isEmpty()) Sub("None yet.") }
    }
}

@Composable
fun CarCompareScreen(onBack: () -> Unit, open: (String) -> Unit) {
    val (r, err, retry) = rememberAuto("auto_compare", mapOf("ids" to CompareSet.ids.toList()), CompareSet.ids.toList())
    AutoPage("Compare cars", null, onBack) {
        if (CompareSet.ids.size < 2) { Sub("Add at least two cars with “Compare” on the car page."); return@AutoPage }
        if (r == null) { Loading(err, retry); return@AutoPage }
        val cars = r["cars"].l()
        Row(Modifier.horizontalScroll(rememberScrollState())) {
            Column {
                Row { Spacer(Modifier.width(110.dp)); cars.forEach { c -> Text(c["title"].s(), Modifier.width(150.dp).clickable { open("car/${c["id"]}") }.padding(4.dp), fontWeight = FontWeight.Bold, fontSize = 12.sp) } }
                r["table"].l().forEach { row -> Row(Modifier.background(if (row["differs"] == true) Selo.AmberTint else Color.Transparent)) {
                    Text(row["label"].s(), Modifier.width(110.dp).padding(4.dp), color = Selo.Mute, fontSize = 12.sp)
                    row["values"].sl().forEach { v -> Text(v, Modifier.width(150.dp).padding(4.dp), fontSize = 12.sp, fontWeight = FontWeight.SemiBold) } } }
            }
        }
        r["highlights"].sl().forEach { Text("• $it", fontSize = 13.sp) }
        Sub(r["note"].s())
        TextButton({ CompareSet.ids.clear(); onBack() }) { Text("Clear comparison", color = Selo.Red) }
    }
}

/** Public dealer page: profile, verification, stock and reviews. */
@Composable
fun DealerPublicScreen(uid: String, onBack: () -> Unit, open: (String) -> Unit) {
    val (r, err, retry) = rememberAuto("auto_dealerPublic", mapOf("uid" to uid))
    AutoPage(r?.get("dealer").m()["name"]?.s() ?: "Dealer", r?.get("dealer").m()["badge"].m()["label"]?.s(), onBack) {
        if (r == null) { Loading(err, retry); return@AutoPage }
        val d = r["dealer"].m()
        CarImage(d["coverUrl"]?.s(), Modifier.fillMaxWidth().height(140.dp))
        SeloCard { Text(d["description"].s().ifBlank { "No description yet." }, fontSize = 13.sp); KvRow("Address", d["address"].s()); KvRow("Hours", d["hours"].s().ifBlank { "—" })
            d["rating"].m().takeIf { it.isNotEmpty() }?.let { KvRow("Rating", "★ ${it["avg"]} (${it["count"].n()} verified reviews)") }; d["verificationNote"]?.s()?.let { Sub(it) } }
        SectionLabel("Cars in stock"); r["stock"].l().forEach { c -> CarCard(c, { open("car/${c["id"]}") }) }
        if (r["reviews"].l().isNotEmpty()) { SectionLabel("Reviews"); r["reviews"].l().forEach { rv -> SeloCard { Text("★ ${rv["overall"]} · ${rv["vehicleTitle"]}", fontWeight = FontWeight.Bold); Sub(rv["text"].s()) } } }
    }
}

@Composable
private fun DealerOrderActions(o: Map<String, Any?>, act: Act, reload: () -> Unit) {
    val st = o["status"].s(); val id = o["id"].s()
    var code by remember { mutableStateOf("") }
    if (st == "FUNDED") SeloCard {
        SectionLabel("Handover")
        Sub("The buyer has paid in full and the money is locked in escrow. Start the handover when the buyer is with you and the car. The buyer receives a code; you'll enter it after they accept.")
        PrimaryButton("Start handover", loading = act.busy) { act.run("auto_startHandover", mapOf("orderId" to id)) { reload() } }
    }
    if (st in listOf("HANDOVER_STARTED", "ACCEPTED")) SeloCard {
        SectionLabel("Confirm delivery")
        o["releaseChecks"].l().forEach { c -> Text("• ${c["text"]}", color = Selo.AmberDark, fontSize = 13.sp) }
        if (o["releaseChecks"].l().isEmpty()) Text("All release checks passed. Enter the buyer's 6-digit code.", color = Selo.GreenDark, fontSize = 13.sp)
        PinInput(code, { code = it.filter(Char::isDigit).take(6) }, length = 6)
        Sub("${o["codeAttemptsLeft"].n()} tries left. Wrong tries lock the code for review.")
        PrimaryButton("Complete sale", enabled = code.length == 6 && o["releaseChecks"].l().isEmpty(), loading = act.busy, whyDisabled = "The buyer must accept the car first, then give you the code.") {
            act.run("auto_confirmDelivery", mapOf("orderId" to id, "code" to code)) { r -> code = ""; reload() } }
    }
    if (st == "PAYMENT_OVERDUE" || (st in listOf("RESERVED", "PART_PAID"))) SeloCard {
        SectionLabel("Reservation")
        Sub("Give the buyer more time, or release the car when the deadline has passed (the buyer is refunded in full).")
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlineButton("+24 h", Modifier.weight(1f)) { act.run("auto_extendReservation", mapOf("orderId" to id, "hours" to 24), "Extended") { reload() } }
            OutlineButton("Release car", Modifier.weight(1f)) { act.run("auto_releaseReservation", mapOf("orderId" to id), "Released; the buyer is refunded.") { reload() } }
        }
    }
    o["settlement"].m().takeIf { it.isNotEmpty() }?.let { s -> SeloCard {
        SectionLabel(if (s["preview"] == true) "Settlement (preview)" else "Settlement")
        val cur = o["currency"]
        KvRow("Vehicle price", money(s["vehicleMinor"], cur)); if (s["dealerServicesMinor"].n() > 0) KvRow("Your services", money(s["dealerServicesMinor"], cur))
        KvRow("Commission", "− " + money(s["commissionMinor"].n() + s["serviceCommissionMinor"].n(), cur)); KvRow("Platform fee", "− " + money(s["platformFeeMinor"], cur))
        KvRow("To your Selo Ledger", money(s["netMinor"], cur), strong = true, valueColor = Selo.GreenDark)
        s["thirdParty"].l().forEach { t -> Sub("${t["label"]} ${money(t["amountMinor"], cur)} is paid to ${t["provider"]}, not to you.") }
    } }
}
