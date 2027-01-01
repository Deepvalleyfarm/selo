package selo.Nachipa01.ui.screens.property

import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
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
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.theme.Selo

/* ================================================================== seller verification (same account, one more seller category) */

/**
 * Real Estate on the existing seller profile: same account, PIN and Selo Ledger; other seller types keep working.
 * Three steps: what you are, your details, your documents. Seller verification is separate from any property's papers.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun PropertySellerSetupScreen(onBack: () -> Unit, open: (String) -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    val act = rememberReAct()
    var tick by remember { mutableIntStateOf(0) }
    val (r, err, retry) = rememberRe("re_sellerGet", key = tick)
    val (loc, _, _) = rememberRe("re_locations", mapOf("countryCode" to app.session.value?.countryCode))
    var step by remember { mutableIntStateOf(1) }
    val kinds = remember { mutableStateListOf<String>() }
    val f = remember { mutableStateMapOf<String, String>() }
    val docs = remember { mutableStateMapOf<String, String>() }
    var uploading by remember { mutableStateOf<String?>(null) }
    var docKey by remember { mutableStateOf("") }
    LaunchedEffect(r) { r?.get("seller").mp().takeIf { it.isNotEmpty() }?.let { s ->
        if (kinds.isEmpty()) kinds.addAll(s["kinds"].ls())
        listOf("legalName", "displayName", "businessName", "registrationNumber", "representativeName", "address", "town", "province", "agencyAffiliation", "licenceNumber", "description", "tpin").forEach { k -> s[k]?.str()?.let { if (f[k] == null) f[k] = it } }
        s["payoutMsisdn"]?.str()?.let { if (f["payoutMsisdn"] == null) f["payoutMsisdn"] = it }
        s["docs"].mp().forEach { (k, v) -> docs[k] = v.str() } }
        if (f["payoutMsisdn"].isNullOrBlank()) app.session.value?.msisdn?.let { f["payoutMsisdn"] = it }
        if (f["legalName"].isNullOrBlank()) app.session.value?.fullName?.let { f["legalName"] = it } }
    val pickDoc = rememberPhotoSource("Document") { uri -> val k = docKey; uploading = k
        scope.launch { runCatching { app.backend.uploadPrivate("kyc", uri) }.onSuccess { docs[k] = it }.onFailure { app.fail(it.message) }; uploading = null } }
    val company = kinds.any { it in listOf("AGENCY", "DEVELOPER", "MANAGER") } && f["registrationNumber"]?.isNotBlank() == true || r?.get("entity") == "COMPANY"
    fun save(extra: Map<String, Any?> = emptyMap(), then: () -> Unit) = act.run("re_sellerSave", f.toMap() + mapOf("kinds" to kinds.toList()) + extra) { then() }
    RePage("Sell or rent property", "Step $step of 3 · same account, same PIN, same Selo Ledger", { if (step > 1) step-- else onBack() }, steps = step to 3) {
        if (r == null) { ReLoading(err, retry); return@RePage }
        val s = r["seller"].mp()
        if (s.isNotEmpty()) Row(verticalAlignment = Alignment.CenterVertically) { StatusChip(s["statusLabel"]?.str() ?: s["status"].str(), when (s["status"]) { "APPROVED" -> Tone.OK; "PENDING" -> Tone.INFO; "REJECTED", "SUSPENDED", "INFO_REQUIRED" -> Tone.WARN; else -> Tone.GREY })
            Spacer(Modifier.weight(1f)); if (s["status"] == "APPROVED") TextButton({ open("propertySeller/home") }) { Text("Open my properties", color = Selo.Red) } }
        s["infoRequest"]?.str()?.takeIf { it.isNotBlank() }?.let { NoteBox("SeloNaChipa asks: $it", Tone.WARN) }
        s["rejectionReason"]?.str()?.takeIf { it.isNotBlank() }?.let { NoteBox("Not approved: $it. Fix it and submit again.", Tone.WARN) }
        if (r["countryOpen"] == false) NoteBox("Property isn't open in your country yet. You can prepare your profile now.", Tone.INFO)
        if (r["role"] != null && r["role"] != "SELLER") { NoteBox("Switch to your seller account to sell or rent property.", Tone.WARN); return@RePage }
        val pending = s["status"] == "PENDING"
        when (step) {
            1 -> {
                H("What describes you?"); Sub("Pick all that apply.")
                r["kinds"].lm().forEach { k -> val id = k["id"].str()
                    RadioCard(id in kinds, k["label"].str(), when (id) { "OWNER" -> "You own the land or building"; "AGENT" -> "You sell or let for owners, with their mandate"; "AGENCY" -> "A registered real estate business"
                        "DEVELOPER" -> "You build and sell or let new developments"; "MANAGER" -> "You manage rentals for owners"; else -> "Valuation, survey, legal, transfer and other services" },
                        icon = when (id) { "OWNER" -> Icons.Outlined.Home; "AGENT" -> Icons.Outlined.Badge; "AGENCY" -> Icons.Outlined.Business; "DEVELOPER" -> Icons.Outlined.Apartment; "MANAGER" -> Icons.Outlined.ManageAccounts; else -> Icons.Outlined.Handyman }) {
                        if (!pending) { if (id in kinds) kinds.remove(id) else kinds.add(id) } } }
                NoteBox(r["note"].str(), Tone.INFO, Icons.Outlined.VerifiedUser)
                PrimaryButton("Continue", loading = act.busy, enabled = kinds.isNotEmpty() || pending, whyDisabled = "Choose at least one.") { if (pending) step = 2 else save { step = 2 } }
            }
            2 -> {
                @Composable fun F(k: String, l: String, kb: KeyboardType = KeyboardType.Text, multi: Boolean = false) = SeloField(l, f[k] ?: "", { f[k] = it }, keyboard = kb, singleLine = !multi)
                F("legalName", "Your full legal name")
                if (!pending) SeloField("National ID or passport number (private)", f["idNumber"] ?: "", { f["idNumber"] = it })
                Sub("Your ID number is kept privately for verification. Buyers never see it.")
                if (kinds.any { it in listOf("AGENCY", "DEVELOPER", "MANAGER", "SERVICE") }) {
                    SectionLabel("Business (if you operate as a company)")
                    F("businessName", "Business name shown to buyers"); F("registrationNumber", "Company registration number"); F("representativeName", "Authorised representative"); F("tpin", "Tax number (optional)")
                }
                if ("AGENT" in kinds) { F("agencyAffiliation", "Agency you work with (or independent)"); F("licenceNumber", "Licence / registration number, if your country requires one") }
                F("address", "Physical address", multi = true)
                val provs = loc?.get("provinces").lm().orEmpty()
                if (provs.isNotEmpty()) {
                    SectionLabel("Town")
                    Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) { provs.flatMap { p -> p["towns"].ls() }.distinct().forEach { t -> SeloChip(t, f["town"] == t) { f["town"] = t } } }
                } else F("town", "Town")
                F("payoutMsisdn", "Mobile money number for payouts", KeyboardType.Phone)
                F("description", "About you (optional, shown to buyers)", multi = true)
                BackNextRow(onBack = { step = 1 }, nextLabel = "Continue", loading = act.busy, onNext = { if (pending) step = 3 else save { step = 3 } })
            }
            else -> {
                H("Verification documents"); Sub("Private: only SeloNaChipa compliance sees them.")
                val list = r["documents"].lm()
                list.forEach { d -> val k = d["key"].str()
                    DocTile("${d["name"]}${if (d["mandatory"] == true) " · required" else " · optional"}${if (uploading == k) " · uploading…" else ""}${d["status"]?.str()?.takeIf { it != "UPLOAD" }?.let { " · ${it.lowercase().replace('_', ' ')}" } ?: ""}",
                        docs[k] != null, Modifier.fillMaxWidth()) { if (!pending) { docKey = k; pickDoc() } }
                    d["note"]?.str()?.takeIf { it.isNotBlank() }?.let { Sub(it) } }
                val vp = r["verifiedPrice"].mp()
                SeloCard { Row(verticalAlignment = Alignment.CenterVertically) { Icon(Icons.Outlined.Verified, null, tint = Selo.Teal); Spacer(Modifier.width(8.dp)); Text("SeloNaChipa Verified tick (optional)", fontWeight = FontWeight.Bold) }
                    Sub("After approval you can add the yearly tick: ${amount(vp["individualMinor"], r["currency"])} individual, ${amount(vp["corporateMinor"], r["currency"])} company. It confirms who you are — never title to a property, and never buys reviews or ranking.") }
                val missing = list.filter { it["mandatory"] == true && docs[it["key"].str()] == null }
                if (!pending) PrimaryButton("Submit for verification", loading = act.busy || uploading != null, enabled = missing.isEmpty(), whyDisabled = "Upload: ${missing.joinToString { it["name"].str() }}") {
                    save(mapOf("docs" to docs.toMap(), "reapply" to (s["status"] in listOf("REJECTED", "INFO_REQUIRED", "EXPIRED")))) {
                        act.run("re_sellerSubmit", emptyMap(), "Submitted. We'll review your details within 1–2 working days.") { tick++; open("propertySeller/home") } } }
                else NoteBox("Your application is being reviewed. We'll notify you.", Tone.INFO)
                if (!pending) OutlineButton("Save and finish later") { save(mapOf("docs" to docs.toMap())) { onBack() } }
            }
        }
    }
}

/* ================================================================== seller dashboard */

@Composable
fun PropertySellerScreen(startTab: String, onBack: () -> Unit, open: (String) -> Unit) {
    val tabs = listOf("home" to "Home", "properties" to "Properties", "offers" to "Offers", "rentals" to "Rentals", "viewings" to "Viewings", "ledger" to "Ledger")
    var tab by remember { mutableIntStateOf(tabs.indexOfFirst { it.first == startTab }.coerceAtLeast(0)) }
    var tick by remember { mutableIntStateOf(0) }
    val (dash, err, retry) = rememberRe("re_sellerDashboard", key = tick)
    Scaffold(containerColor = Selo.Surface, topBar = {
        Column { SeloHeader("My properties", dash?.get("badges").mp()["label"]?.str(), onBack = onBack, trailing = { IconButton({ tick++ }) { Icon(Icons.Outlined.Refresh, "Refresh", tint = Color.White) } })
            ScrollableTabRow(tab, containerColor = Color.White, contentColor = Selo.Red, edgePadding = 8.dp) { tabs.forEachIndexed { i, (_, l) -> Tab(tab == i, { tab = i }, text = { Text(l) }) } } } },
        floatingActionButton = { if (dash?.get("status") == "APPROVED") ExtendedFloatingActionButton(onClick = { open("propertyEdit/new") }, containerColor = Selo.Red, contentColor = Color.White,
            icon = { Icon(Icons.Outlined.Add, null) }, text = { Text("Add property", fontWeight = FontWeight.Bold) }) }) { pad ->
        Column(Modifier.padding(pad).fillMaxSize().verticalScroll(rememberScrollState()).padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            if (dash == null) { ReLoading(err, retry); return@Column }
            if (dash["setUp"] != true) { NoteBox("Set up your real estate seller profile first.", Tone.INFO); PrimaryButton("Set up") { open("propertySetup") }; return@Column }
            if (tab == 0) selo.Nachipa01.ui.screens.seller.ProfileSwitcher("PROPERTY")
            if (dash["status"] != "APPROVED") { NoteBox("Your seller profile is ${dash["status"].str().lowercase().replace('_', ' ')}. You can list once it's approved.", Tone.INFO); OutlineButton("View my profile") { open("propertySetup") } }
            when (tabs[tab].first) {
                "home" -> SellerHome(dash, open)
                "properties" -> SellerListings(open)
                "offers" -> SellerOffers(open)
                "rentals" -> SellerRentals(open)
                "viewings" -> SellerViewings()
                else -> SellerLedger(dash, open)
            }
            Spacer(Modifier.height(80.dp))
        }
    }
}

@Composable
private fun Kpi(label: String, value: Any?, modifier: Modifier) = SeloCard(modifier, padding = 10.dp) { Text(value.str(), fontWeight = FontWeight.ExtraBold, fontSize = 20.sp); Sub(label) }

@Composable
private fun SellerHome(dash: Map<String, Any?>, open: (String) -> Unit) {
    val l = dash["ledger"].mp(); val k = dash["kpis"].mp()
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        SeloCard(Modifier.weight(1f)) { Sub("Selo Ledger · available"); Text(l["availableText"].str(), fontWeight = FontWeight.ExtraBold, fontSize = 18.sp, color = Selo.Green) }
        SeloCard(Modifier.weight(1f)) { Sub("Held for your deals (${l["heldCount"].num()})"); Text(l["heldText"].str(), fontWeight = FontWeight.ExtraBold, fontSize = 18.sp) }
    }
    Sub("Held money is released to your Selo Ledger only after the buyer confirms completion and SeloNaChipa approves the release.")
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { Kpi("Live", k["active"], Modifier.weight(1f)); Kpi("Under offer", k["underOffer"], Modifier.weight(1f)); Kpi("Sold", k["sold"], Modifier.weight(1f)); Kpi("Rented", k["rented"], Modifier.weight(1f)) }
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { Kpi("Views", k["views"], Modifier.weight(1f)); Kpi("Saves", k["saves"], Modifier.weight(1f)); Kpi("Enquiries", k["enquiries"], Modifier.weight(1f)); Kpi("Offers", k["openOffers"], Modifier.weight(1f)) }
    H("Needs your attention")
    dash["attention"].lm().ifEmpty { null }?.forEach { a -> SeloCard(Modifier.clickable { propertyRoute(a["link"].str())?.let(open) }) {
        Row(verticalAlignment = Alignment.CenterVertically) { Icon(when (a["kind"]) { "OFFER" -> Icons.Outlined.LocalOffer; "VIEWING" -> Icons.Outlined.Event; "APPLICATION" -> Icons.Outlined.Assignment; "DISPUTE" -> Icons.Outlined.Gavel
            "PAY" -> Icons.Outlined.Payments; "EXPIRING" -> Icons.Outlined.Timer; else -> Icons.Outlined.TaskAlt }, null, tint = Selo.Red); Spacer(Modifier.width(10.dp)); Text(a["text"].str(), fontSize = 14.sp, modifier = Modifier.weight(1f)); Icon(Icons.Outlined.ChevronRight, null, tint = Selo.Mute) } } }
        ?: Sub("Nothing waiting. New offers, viewing requests and applications appear here.")
    H("Recent transactions")
    dash["txns"].lm().ifEmpty { null }?.forEach { t -> SeloCard(Modifier.clickable { open("propertyDeal/${t["id"]}") }) {
        Row(verticalAlignment = Alignment.CenterVertically) { Column(Modifier.weight(1f)) { Text(t["title"].str(), fontWeight = FontWeight.Bold); Sub("${t["buyerName"].str()} · ${t["receivedText"]} of ${t["priceText"]}") }
            StatusChip(TXN_LABEL[t["status"].str()] ?: t["status"].str(), txnTone(t["status"].str())) } } } ?: Sub("No transactions yet.")
    SeloCard(Modifier.clickable { open("propertyGrowth") }) { Row(verticalAlignment = Alignment.CenterVertically) { Icon(Icons.Outlined.Groups, null, tint = Selo.Red); Spacer(Modifier.width(10.dp))
        Column(Modifier.weight(1f)) { Text("Growth Network · property referrals", fontWeight = FontWeight.Bold); Sub("Invite buyers and sellers; earn when a sale settles through SeloNaChipa") }; Icon(Icons.Outlined.ChevronRight, null, tint = Selo.Mute) } }
}

@Composable
private fun SellerListings(open: (String) -> Unit) {
    val (r, err, retry) = rememberRe("re_myListings")
    if (r == null) { ReLoading(err, retry); return }
    val ls = r["listings"].lm()
    if (ls.isEmpty()) { NoteBox("No properties yet. Tap “Add property” to list land or a building for sale or rent.", Tone.INFO); return }
    ls.forEach { c -> PropertyCard(c, { open("propertySellerListing/${c["id"]}") }) {
        Column(horizontalAlignment = Alignment.End) { Text("${c["views"].num()} views", fontSize = 11.sp, color = Selo.Mute); Text("${c["offersCount"].num()} offers", fontSize = 11.sp, color = Selo.Mute) } }
        if (needsPhotos(c)) PrimaryButton("Add photos", sub = "Buyers can't see this property without photos") { open("propertyEdit/${c["id"]}?photos=1") } }
}

@Composable
private fun SellerOffers(open: (String) -> Unit) {
    val (r, err, retry) = rememberRe("re_offers", mapOf("as" to "SELLER"))
    if (r == null) { ReLoading(err, retry); return }
    r["offers"].lm().ifEmpty { null }?.forEach { o -> SeloCard(Modifier.clickable { open("propertyOffer/${o["id"]}") }) {
        Row(verticalAlignment = Alignment.CenterVertically) { Column(Modifier.weight(1f)) { Text(o["listingTitle"].str(), fontWeight = FontWeight.Bold); Sub("${o["buyerName"].str()} · ${o["amountText"]} (${o["belowAskingPct"].num()}% below) · ${o["planText"]}") }
            if (o["myTurn"] == true) StatusChip("Your turn", Tone.BRAND) else StatusChip(o["status"].str().lowercase(), Tone.GREY) } } } ?: NoteBox("No offers yet.", Tone.INFO)
}

@Composable
private fun SellerRentals(open: (String) -> Unit) {
    val act = rememberReAct()
    var tick by remember { mutableIntStateOf(0) }
    val (r, err, retry) = rememberRe("re_applications", key = tick)
    if (r == null) { ReLoading(err, retry); return }
    r["applications"].lm().ifEmpty { null }?.forEach { a -> SeloCard {
        Text(a["listingTitle"].str(), fontWeight = FontWeight.Bold)
        Sub("${a["name"].str()} · ${a["months"].num()} months from ${dateText(a["moveInMs"])} · ${a["occupants"].num()} people")
        Sub(listOf(a["employment"].str(), a["incomeBand"].str(), "${a["docsCount"].num()} documents").filter { it.isNotBlank() }.joinToString(" · "))
        a["note"]?.str()?.takeIf { it.isNotBlank() }?.let { Sub("“$it”") }
        StatusChip(a["status"].str().lowercase().replace('_', ' '), if (a["status"] == "APPROVED") Tone.OK else Tone.INFO)
        if (a["status"] in listOf("SUBMITTED", "INFO_REQUESTED")) Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            PrimaryButton("Approve", Modifier.weight(1f), loading = act.busy) { act.run("re_applicationRespond", mapOf("id" to a["id"], "action" to "approve"), "Approved. The tenant can now pay the move-in amount into escrow.") { tick++ } }
            OutlineButton("Ask for info", Modifier.weight(1f)) { act.run("re_applicationRespond", mapOf("id" to a["id"], "action" to "request_info", "note" to "Please share a recent payslip or bank statement."), "Asked.") { tick++ } }
            OutlineButton("Decline", Modifier.weight(1f)) { act.run("re_applicationRespond", mapOf("id" to a["id"], "action" to "decline"), "Declined.") { tick++ } }
        }
        a["txnId"]?.str()?.let { t -> TextButton({ open("propertyDeal/$t") }) { Text("Open the lease transaction", color = Selo.Red) } }
    } } ?: NoteBox("No rental applications yet.", Tone.INFO)
}

@Composable
private fun SellerViewings() {
    val act = rememberReAct()
    var tick by remember { mutableIntStateOf(0) }
    val (r, err, retry) = rememberRe("re_viewings", mapOf("as" to "SELLER"), key = tick)
    if (r == null) { ReLoading(err, retry); return }
    r["viewings"].lm().ifEmpty { null }?.forEach { v -> SeloCard {
        Text(v["listingTitle"].str(), fontWeight = FontWeight.Bold); Sub("${v["buyerName"].str()} · ${if (v["type"] == "VIDEO") "video call" else "in person"} · ${v["status"].str().lowercase()}")
        v["note"]?.str()?.takeIf { it.isNotBlank() }?.let { Sub("“$it”") }
        if (v["status"] == "REQUESTED") {
            @OptIn(ExperimentalLayoutApi::class)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                (v["slots"] as? List<*>)?.mapNotNull { it as? Number }?.forEach { s -> OutlineButton("Confirm ${dateTimeText(s)}") { act.run("re_viewingRespond", mapOf("id" to v["id"], "action" to "confirm", "atMs" to s.toLong()), "Confirmed. The buyer now sees the address.") { tick++ } } } }
            TextButton({ act.run("re_viewingRespond", mapOf("id" to v["id"], "action" to "decline"), "Declined.") { tick++ } }) { Text("Decline", color = Selo.Mute) }
        } else if (v["status"] == "CONFIRMED") Sub("Confirmed for ${dateTimeText(v["confirmedAtMs"])}")
    } } ?: NoteBox("No viewing requests.", Tone.INFO)
}

@Composable
private fun SellerLedger(dash: Map<String, Any?>, open: (String) -> Unit) {
    val l = dash["ledger"].mp()
    SeloCard { Sub("Available in your Selo Ledger"); Text(l["availableText"].str(), fontWeight = FontWeight.ExtraBold, fontSize = 24.sp, color = Selo.Green)
        Sub("The same Selo Ledger as all your SeloNaChipa sales: withdraw from your seller home as usual.") }
    SeloCard { Sub("Held for your active transactions"); Text(l["heldText"].str(), fontWeight = FontWeight.ExtraBold, fontSize = 20.sp)
        Sub("Each property payment is recorded against its transaction. On release you receive the price less only the commission and charges shown in the agreement.") }
    dash["subscription"].mp().takeIf { it.isNotEmpty() }?.let { s -> SeloCard { SectionLabel("Verified tick"); Sub("${s["status"].str().lowercase()}${s["paidUntilMs"]?.let { " · until ${dateText(it)}" } ?: ""}")
        VerifiedTickPay() } }
    H("Transactions"); dash["txns"].lm().forEach { t -> SeloCard(Modifier.clickable { open("propertyDeal/${t["id"]}") }) { Text(t["title"].str(), fontWeight = FontWeight.Bold); Sub("${t["number"]} · ${TXN_LABEL[t["status"].str()] ?: t["status"]} · ${t["receivedText"]} received") } }
}

@Composable
private fun VerifiedTickPay() {
    val act = rememberReAct()
    var show by remember { mutableStateOf(false) }
    if (!show) OutlineButton("Buy or renew the tick") { show = true }
    else MsisdnPay("Pay for the Verified tick", act.busy) { m -> act.run("re_chargePay", mapOf("verified" to true, "msisdn" to m)) { show = false } }
}

/* ================================================================== growth (property referrals) */

@Composable
fun PropertyGrowthScreen(onBack: () -> Unit, open: (String) -> Unit) {
    val app = LocalAppState.current
    val (r, err, retry) = rememberRe("re_growth", mapOf("countryCode" to app.session.value?.countryCode))
    RePage("Property referrals", "Growth Network", onBack) {
        if (r == null) { ReLoading(err, retry); return@RePage }
        val s = r["share"].mp(); val e = r["example"].mp()
        SeloCard { SectionLabel("How the sale commission is shared")
            Text("${s["salePct"]}% commission on a settled sale", fontWeight = FontWeight.Bold)
            Sub("SeloNaChipa ${s["platformPct"]}% · Territory Partner ${s["growthPartnerPct"]}% · the buyer's referrer ${s["buyerReferrerPct"]}%")
            Spacer(Modifier.height(6.dp)); Sub("Example: a ${e["price"]} sale → ${e["commission"]} commission: ${e["platform"]} SeloNaChipa, ${e["growthPartner"]} Territory Partner, ${e["buyerReferrer"]} referrer.")
            Sub("Referral rewards are paid as Growth Network credits, under its programme rules.") }
        SeloCard { SectionLabel("Rules"); r["rules"].ls().forEach { Sub("• $it") } }
        r["earnings"].lm().takeIf { it.isNotEmpty() }?.let { es -> H("Your property referral earnings"); es.forEach { x -> SeloCard { Text(x["amountText"]?.str() ?: amount(x["amountNgwee"], null), fontWeight = FontWeight.Bold); Sub("${x["status"].str().lowercase()} · ${dateText(x["createdAtMs"])}") } } }
        PrimaryButton("Invite people · My Growth Network") { open("growth") }
    }
}

/* ================================================================== add / edit a property (3 steps, then publish and pay) */

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun PropertyEditScreen(idArg: String, onBack: () -> Unit, open: (String) -> Unit, atPhotos: Boolean = false) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    val act = rememberReAct()
    var id by remember { mutableStateOf(idArg.takeIf { it != "new" }) }
    val (loc, locErr, locRetry) = rememberRe("re_locations", mapOf("countryCode" to app.session.value?.countryCode))
    val (mine, _, _) = rememberRe("re_myListings", key = idArg)
    var step by remember { mutableIntStateOf(if (atPhotos) 2 else 1) }   // "Add photos" on a draft opens the photo step
    var purpose by remember { mutableStateOf("SALE") }
    var category by remember { mutableStateOf("RESIDENTIAL") }
    val f = remember { mutableStateMapOf<String, String>() }        // simple fields
    val spec = remember { mutableStateMapOf<String, String>() }     // spec values as text
    val units = remember { mutableStateMapOf<String, String>() }    // area units
    val dims = remember { mutableStateMapOf<String, String>() }     // area as plot dimensions ("70m x 50m"), when given
    val facilities = remember { mutableStateListOf<String>() }
    val photos = remember { mutableStateListOf<String>() }          // storage paths (existing or uploaded)
    val photoUrls = remember { mutableStateMapOf<String, String>() }
    var photoError by remember { mutableStateOf<String?>(null) }    // why the last upload or save of photos failed
    var unsent by remember { mutableStateOf<List<Uri>>(emptyList()) } // picked photos that still have to be uploaded
    var photosSaved by remember { mutableStateOf(false) }
    var videoPath by remember { mutableStateOf<String?>(null) }
    val docs = remember { mutableStateMapOf<String, String>() }
    var acceptOffers by remember { mutableStateOf(false) }; var buyNow by remember { mutableStateOf(true) }; var approximate by remember { mutableStateOf(true) }
    var uploading by remember { mutableStateOf(false) }
    var loaded by remember { mutableStateOf(idArg == "new") }
    var gps by remember { mutableStateOf<Pair<Double, Double>?>(null) }      // the seller's exact pin (verified sellers)
    var pinPicker by remember { mutableStateOf(false) }
    var aiUsed by remember { mutableStateOf(false) }       // the description came from the assistant (the seller reviews it)
    val canPin = mine?.get("canPin") == true
    LaunchedEffect(mine) { if (loaded) return@LaunchedEffect; val row = mine?.get("listings").lm()?.firstOrNull { it["id"] == idArg } ?: return@LaunchedEffect
        val raw = row["raw"].mp(); val priv = row["private"].mp()
        purpose = raw["purpose"].str().ifBlank { "SALE" }; category = raw["category"].str().ifBlank { "RESIDENTIAL" }
        listOf("title", "description", "town", "suburb", "province", "areaDescription", "interest", "tenure", "developmentName").forEach { k -> raw[k]?.str()?.let { f[k] = it } }
        priv["exactAddress"]?.str()?.let { f["exactAddress"] = it }; priv["ownerName"]?.str()?.let { f["ownerName"] = it }
        f["price"] = (raw["priceMinor"].num() / 100).toString()
        raw["specs"].mp().forEach { (k, v) -> if (v is Map<*, *>) { spec[k] = v["value"].str(); units[k] = v["unit"].str()
            (v["dims"] as? Map<*, *>)?.let { d -> dims[k] = "${d["lengthM"].str()}m x ${d["widthM"].str()}m" } } else spec[k] = v.str() }
        facilities.addAll(raw["facilities"].ls())
        raw["media"].mp()["photos"].lm().forEachIndexed { i, p -> photos.add(p["path"].str()); row["photos"].ls().getOrNull(i)?.let { photoUrls[p["path"].str()] = it } }
        videoPath = raw["media"].mp()["videoPath"]?.str()
        priv["docs"].mp().forEach { (k, v) -> docs[k] = v.str() }
        acceptOffers = raw["acceptOffers"] != false; buyNow = raw["buyNow"] != false; approximate = raw["approximate"] != false
        priv["gps"].mp().let { g -> val la = (g["lat"] as? Number)?.toDouble(); val ln = (g["lng"] as? Number)?.toDouble(); if (la != null && ln != null) gps = la to ln }
        raw["rent"].mp().let { rt -> rt["depositMinor"]?.let { f["deposit"] = (it.num() / 100).toString() }; rt["minMonths"]?.let { f["minMonths"] = it.str() }; rt["advanceMonths"]?.let { f["advanceMonths"] = it.str() }; rt["furnishing"]?.str()?.let { f["furnishing"] = it } }
        loaded = true }
    val vocab = loc?.get("vocab").mp()
    val fields = vocab["specFields"].mp()[category].lm()
    val pickVideo = androidx.activity.compose.rememberLauncherForActivityResult(androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia()) { uri: Uri? ->
        if (uri == null) return@rememberLauncherForActivityResult
        uploading = true
        scope.launch { runCatching { app.backend.uploadMedia(listOf(uri)) {}.first() }.onSuccess { videoPath = it.trimStart('/') }.onFailure { app.fail(it.message) }; uploading = false } }
    var docKey by remember { mutableStateOf("") }
    val pickDoc = rememberPhotoSource("Property document") { uri -> val k = docKey; uploading = true
        scope.launch { runCatching { app.backend.uploadPrivate("kyc", uri) }.onSuccess { docs[k] = it }.onFailure { app.fail(it.message) }; uploading = false } }

    fun specsOut(): Map<String, Any?> = fields.mapNotNull { fd -> val k = fd["key"].str(); val v = spec[k]?.trim().orEmpty()
        // An area given as dimensions: the server works out the size (in the chosen unit) and keeps the dimensions.
        if (fd["type"] == "area" && selo.Nachipa01.domain.PlotSize.parse(dims[k]) != null)
            return@mapNotNull k to mapOf("dims" to dims[k]!!.trim(), "unit" to (units[k] ?: if (category in listOf("LAND", "AGRICULTURAL")) vocab["landUnit"].str().ifBlank { "m2" } else vocab["areaUnit"].str().ifBlank { "m2" }))
        if (v.isBlank()) return@mapNotNull null
        k to when (fd["type"]) { "int" -> v.filter(Char::isDigit).toLongOrNull(); "area" -> v.toDoubleOrNull()?.let { mapOf("value" to it, "unit" to (units[k] ?: if (category in listOf("LAND", "AGRICULTURAL")) vocab["landUnit"].str().ifBlank { "m2" } else vocab["areaUnit"].str().ifBlank { "m2" })) }
            "bool" -> v == "true"; else -> v } }.filter { it.second != null }.toMap()
    fun payload(): Map<String, Any?> = buildMap {
        id?.let { put("id", it) }; put("purpose", purpose); put("category", category); put("specs", specsOut()); put("facilities", facilities.toList())
        listOf("title", "description", "town", "suburb", "province", "areaDescription", "exactAddress", "ownerName", "developmentName").forEach { k -> f[k]?.let { put(k, it) } }
        f["interest"]?.takeIf { it.isNotBlank() }?.let { put("interest", it) }; f["tenure"]?.takeIf { it.isNotBlank() }?.let { put("tenure", it) }
        f["price"]?.toLongOrNull()?.let { put("priceMinor", it * 100) }
        if (purpose == "RENT") put("rent", mapOf("period" to "MONTH", "depositMinor" to (f["deposit"]?.toLongOrNull() ?: 0) * 100, "minMonths" to (f["minMonths"]?.toIntOrNull() ?: 0), "advanceMonths" to (f["advanceMonths"]?.toIntOrNull() ?: 0), "furnishing" to f["furnishing"]))
        put("photos", photos.map { mapOf("path" to it) }); if (videoPath != null) put("videoPath", videoPath)
        put("docs", docs.toMap()); put("acceptOffers", acceptOffers); put("buyNow", buyNow && purpose == "SALE")
        if (aiUsed) put("aiApproved", true)
        // Every seller's pin is saved (private); only a verified seller's can be shown exactly, others show the approximate area.
        put("approximate", if (canPin && gps != null) approximate else true)
        gps?.let { put("gps", mapOf("lat" to it.first, "lng" to it.second)) }
    }
    fun save(then: (Map<String, Any?>) -> Unit) = if (uploading) app.info("Your files are still uploading. Try again in a moment.") else act.run("re_listingSave", payload()) { r -> id = r["id"]?.str() ?: id
        (r["problems"].ls().firstOrNull() ?: r["pinNote"]?.str()?.takeIf { it.isNotBlank() })?.let { app.info(it) }; photosSaved = photos.isNotEmpty(); photoError = null; then(r) }
    /** Uploads picked photos and saves them to the listing at once, so leaving the page doesn't lose them. Calling it again retries what's left. */
    fun sendPhotos(uris: List<Uri>) {
        if (uploading) { app.info("Another upload is still running. Add the photos when it finishes."); return }
        uploading = true; photoError = null; photosSaved = false; unsent = uris
        // The app's scope, not the page's: the upload and the save finish even if the seller goes back meanwhile.
        app.viewModelScope.launch {
            val sent = if (uris.isEmpty()) Result.success(emptyList()) else runCatching { app.backend.uploadMedia(uris) {} }
            sent.onSuccess { ps -> ps.forEachIndexed { i, p -> val clean = p.trimStart('/'); photos.add(clean); photoUrls[clean] = uris[i].toString() }; unsent = emptyList()
                androidx.compose.runtime.snapshotFlow { act.busy }.first { !it }   // a save already on its way carries the older photo list
                runCatching { app.backend.property("re_listingSave", id?.let { mapOf("id" to it, "photos" to photos.map { p -> mapOf("path" to p) }) } ?: payload()).mp() }
                    .onSuccess { r -> id = r["id"]?.str() ?: id; photosSaved = true }
                    .onFailure { photoError = "Your photos are uploaded but not saved yet. ${it.message.orEmpty()}".trim() }
            }.onFailure { photoError = "Your photos didn't upload. ${it.message.orEmpty()}".trim() }
            photoError?.let { app.fail(it) }
            uploading = false
        }
    }
    val pickPhotos = androidx.activity.compose.rememberLauncherForActivityResult(androidx.activity.result.contract.ActivityResultContracts.PickMultipleVisualMedia(5)) { uris ->
        val room = 5 - photos.size
        if (uris.size > room) app.info("Up to 5 photos per property. Added the first $room.")
        val take = uris.take(room.coerceAtLeast(0)); if (take.isEmpty()) return@rememberLauncherForActivityResult
        sendPhotos(take) }

    RePage(if (idArg == "new") "Add property" else "Edit property", "Step $step of 4", { if (step > 1) step-- else onBack() }, steps = step to 4) {
        if (loc == null) { ReLoading(locErr, locRetry); return@RePage }
        if (!loaded) { ReLoading(null) {}; return@RePage }
        when (step) {
            1 -> {
                H("What are you listing?")
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { SeloChip("For sale", purpose == "SALE") { purpose = "SALE" }; SeloChip("To rent", purpose == "RENT") { purpose = "RENT" } }
                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) { vocab["categories"].lm().forEach { c -> SeloChip(c["label"].str(), category == c["id"]) { category = c["id"].str() } } }
                SeloField("Title (e.g. 3 bedroom house in Kabulonga)", f["title"] ?: "", { f["title"] = it })
                SeloField(if (purpose == "SALE") "Asking price" else "Monthly rent", f["price"] ?: "", { f["price"] = it.filter(Char::isDigit) }, keyboard = KeyboardType.Number)
                if (purpose == "RENT") {
                    SeloField("Security deposit", f["deposit"] ?: "", { f["deposit"] = it.filter(Char::isDigit) }, keyboard = KeyboardType.Number)
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { SeloField("Minimum months", f["minMonths"] ?: "", { f["minMonths"] = it.filter(Char::isDigit) }, Modifier.weight(1f), keyboard = KeyboardType.Number)
                        SeloField("Months in advance", f["advanceMonths"] ?: "", { f["advanceMonths"] = it.filter(Char::isDigit) }, Modifier.weight(1f), keyboard = KeyboardType.Number) }
                }
                SectionLabel("Details")
                fields.forEach { fd -> val k = fd["key"].str(); val lab = fd["label"].str() + if (fd["required"] == true) " *" else ""
                    when (fd["type"]) {
                        "choice" -> { Sub(lab); Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) { fd["options"].ls().forEach { o -> SeloChip(o, spec[k] == o) { spec[k] = o } } } }
                        "bool" -> CheckRow(spec[k] == "true", { spec[k] = it.toString() }, lab)
                        "area" -> { Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                            SeloField(lab, spec[k] ?: "", { spec[k] = it.filter { c -> c.isDigit() || c == '.' } }, Modifier.weight(1f), keyboard = KeyboardType.Decimal)
                            val us = vocab["units"].ls().ifEmpty { listOf("m2", "ha", "acre") }; val cur = units[k] ?: if (category in listOf("LAND", "AGRICULTURAL")) vocab["landUnit"].str().ifBlank { us.first() } else vocab["areaUnit"].str().ifBlank { us.first() }
                            us.take(4).forEach { u -> SeloChip(if (u == "m2") "m²" else u, cur == u) { units[k] = u } } }
                        // Or the plot's dimensions: the area is worked out (m², acres, hectares).
                        if (fd["type"] == "area") {
                            SeloField("…or dimensions, e.g. 70m x 50m", dims[k] ?: "", { dims[k] = it }, keyboard = KeyboardType.Text)
                            val d = selo.Nachipa01.domain.PlotSize.parse(dims[k])
                            when {
                                d != null -> { Sub("= ${selo.Nachipa01.domain.PlotSize.breakdown(d.m2)}"); LaunchedEffect(d.m2) { spec[k] = "" } }
                                !dims[k].isNullOrBlank() -> Text("Write it like 70m x 50m (or 100ft x 50ft).", color = Selo.Red, fontSize = 12.sp)
                            }
                        } }
                        "int" -> SeloField(lab, spec[k] ?: "", { spec[k] = it.filter(Char::isDigit) }, keyboard = KeyboardType.Number)
                        else -> {
                            SeloField(if (k == "dimensions") "$lab (e.g. 70m x 50m)" else lab, spec[k] ?: "", { spec[k] = it })
                            if (k == "dimensions") selo.Nachipa01.domain.PlotSize.parse(spec[k])?.let { d -> Sub("= ${selo.Nachipa01.domain.PlotSize.breakdown(d.m2)}") }
                        }
                    } }
                if (category !in listOf("LAND", "AGRICULTURAL")) { Sub("Facilities"); FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    vocab["facilities"].ls().forEach { x -> SeloChip(x, x in facilities) { if (x in facilities) facilities.remove(x) else facilities.add(x) } } } }
                PrimaryButton("Continue", loading = act.busy, enabled = !f["title"].isNullOrBlank() && (f["price"]?.toLongOrNull() ?: 0) > 0, whyDisabled = "Add a title and a price.") { save { step = 2 } }
            }
            2 -> {
                H("Where is it?")
                val provs = loc["provinces"].lm()
                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) { provs.forEach { p -> SeloChip(p["name"].str(), f["province"] == p["name"]) { f["province"] = p["name"].str() } } }
                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    (provs.firstOrNull { it["name"] == f["province"] } ?: provs.firstOrNull())?.get("towns").ls().forEach { t -> SeloChip(t, f["town"] == t) { f["town"] = t } } }
                SeloField("Area / neighbourhood (shown to buyers)", f["suburb"] ?: "", { f["suburb"] = it })
                SeloField("Exact address or plot number (private)", f["exactAddress"] ?: "", { f["exactAddress"] = it }, singleLine = false)
                PinSection(canPin, gps, approximate, onApproximate = { approximate = it }, onPick = { pinPicker = true }, onClear = { gps = null; approximate = true },
                    onHere = { gps = it; approximate = true })
                SeloField("Short description of the area (optional)", f["areaDescription"] ?: "", { f["areaDescription"] = it })
                H("Photos and video")
                Sub("Up to 5 genuine photos; the first is the cover. Don't edit out defects. One optional walk-around video.")
                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    photos.forEachIndexed { i, p -> Box { PropertyImage(photoUrls[p], Modifier.size(96.dp), if (i == 0) "COVER" else "${i + 1}")
                        IconButton({ photos.removeAt(i); photosSaved = false }, Modifier.align(Alignment.TopEnd).size(28.dp)) { Icon(Icons.Outlined.Close, "Remove photo", tint = Color.White) } } }
                    if (photos.size < 5) Box(Modifier.size(96.dp).background(Selo.RedTint, RoundedCornerShape(12.dp)).clickable {
                        pickPhotos.launch(androidx.activity.result.PickVisualMediaRequest(androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia.ImageOnly)) }, contentAlignment = Alignment.Center) {
                        Column(horizontalAlignment = Alignment.CenterHorizontally) { Icon(Icons.Outlined.AddAPhoto, null, tint = Selo.Red); Text("${photos.size}/5", color = Selo.Red, fontSize = 12.sp) } }
                }
                when {
                    uploading -> Sub("Uploading and saving…")
                    photoError != null -> { NoteBox(photoError!!, Tone.WARN); OutlineButton("Try again") { sendPhotos(unsent) } }
                    photosSaved -> Sub("✓ Photos saved to this listing. You can leave and finish later.")
                }
                OutlineButton(if (videoPath != null) "Walk-around video added ✓ · replace" else "Add a walk-around video (optional)") {
                    pickVideo.launch(androidx.activity.result.PickVisualMediaRequest(androidx.activity.result.contract.ActivityResultContracts.PickVisualMedia.VideoOnly)) }
                SeloField("Description", f["description"] ?: "", { f["description"] = it }, singleLine = false)
                // Saves first, so the assistant writes from what's on screen now (town, area, details, size), then fills the box for the seller to check.
                OutlineButton(if (act.busy) "Writing…" else "Write it for me (AI draft — you check it)") { save { r0 -> act.run("re_aiDescribe", mapOf("id" to (r0["id"]?.str() ?: id))) { r ->
                    val d = r["description"].str()
                    if (d.isBlank()) { app.fail("The assistant couldn't write a description. Please write one yourself."); return@run }
                    f["description"] = d; aiUsed = true; if (f["title"].isNullOrBlank()) f["title"] = r["headline"].str()
                    val extra = listOfNotNull(r["note"]?.str()?.takeIf { it.isNotBlank() }, r["missing"].ls().takeIf { it.isNotEmpty() }?.let { "Adding these would help buyers: ${it.joinToString()}" })
                    app.info(extra.joinToString(" ").ifBlank { "Draft written. Check it and edit anything that isn't right." })
                } } }
                Sub("Be accurate: claims are checked against your details. No “guaranteed title” or “no risk” wording.")
                if (id != null && photos.isNotEmpty()) OutlineButton("Make a video ad in Selo AI Studio") { save { open("adstudio/property:$id") } }
                BackNextRow(onBack = { step = 1 }, nextLabel = "Continue", loading = act.busy || uploading, nextEnabled = photos.isNotEmpty() && !f["town"].isNullOrBlank() && gps != null,
                    whyDisabled = when { photos.isEmpty() -> "Add at least one photo."; f["town"].isNullOrBlank() -> "Choose the town."; else -> "Set the map location (drop a pin or tap I'm at the property)." }, onNext = { save { step = 3 } })
            }
            3 -> {
                H("Ownership and documents")
                Sub("Your interest in the property")
                vocab["interests"].lm().forEach { x -> RadioCard(f["interest"] == x["id"], x["label"].str()) { f["interest"] = x["id"].str() } }
                if (f["interest"] != "OWNER") SeloField("Registered owner's name (private)", f["ownerName"] ?: "", { f["ownerName"] = it })
                if (category !in listOf("LAND", "AGRICULTURAL")) { Sub("Tenure"); Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) { vocab["tenures"].ls().forEach { t -> SeloChip(t, f["tenure"] == t) { f["tenure"] = t } } } }
                SectionLabel("Property documents (private · reviewed separately from your seller verification)")
                vocab["documents"].lm().forEach { d -> val k = d["key"].str()
                    DocTile("${d["name"]}${if (d["mandatory"] == true) " · required" else ""}", docs[k] != null, Modifier.fillMaxWidth()) { docKey = k; pickDoc() } }
                Sub("Buyers see “Documents reviewed” only after SeloNaChipa reviews them. That review isn't a lands-registry search or a legal opinion.")
                if (purpose == "SALE") { CheckRow(acceptOffers, { acceptOffers = it }, "Open to offers (negotiable)")
                    Sub(if (acceptOffers) "Buyers can send an offer for a limited time. You accept, decline or counter, and so can the buyer." else "Fixed price: buyers can't send offers."); CheckRow(buyNow, { buyNow = it }, "Allow Buy now at the asking price") }
                BackNextRow(onBack = { step = 2 }, nextLabel = "Review and publish", loading = act.busy || uploading, nextEnabled = !f["interest"].isNullOrBlank(), whyDisabled = "Choose your interest in the property.",
                    onNext = { save { r -> if (r["problems"].ls().isEmpty()) step = 4 } })
            }
            else -> PublishStep(id, purpose, mine?.get("listings").lm()?.firstOrNull { it["id"] == id }?.get("status")?.str(), open)
        }
    }
    if (pinPicker) selo.Nachipa01.ui.components.MapPicker(gps?.let { selo.Nachipa01.data.model.Place("pin", "Property pin", "", it.first, it.second, null, null, null, true) }, null,
        onDismiss = { pinPicker = false }, onConfirm = { p -> gps = p.lat to p.lng; approximate = !canPin; pinPicker = false },
        note = "Place the pin on the property itself (zoom in; the aerial view helps). Buyers get the distance, directions and aerial view.", anywhere = true)
}

/**
 * The property's location. Every seller sets it: drop a pin on the map (zoom in; the aerial view helps) or use the phone's
 * location when standing at the property. The pin itself stays private; buyers see the approximate area (~1 km), and
 * verified sellers can show the exact pin (distance, directions and aerial view for buyers).
 */
@Composable
internal fun PinSection(canPin: Boolean, gps: Pair<Double, Double>?, approximate: Boolean, onApproximate: (Boolean) -> Unit, onPick: () -> Unit, onClear: () -> Unit,
                        onHere: (Pair<Double, Double>) -> Unit = {}) {
    val app = selo.Nachipa01.ui.LocalAppState.current
    val locator = selo.Nachipa01.ui.components.rememberLocator()
    var locating by remember { mutableStateOf(false) }
    SectionLabel("Map location *")
    if (gps == null) {
        Sub("Set where the property is so it shows in map searches and in \"near me\". Your pin stays private; buyers see the approximate area.")
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlineButton("Drop a pin on the map", modifier = Modifier.weight(1f)) { onPick() }
            OutlineButton(if (locating) "Locating…" else "I'm at the property", modifier = Modifier.weight(1f)) {
                locating = true
                locator.locate { fix, err -> locating = false; if (fix != null) onHere(fix.at) else app.fail(err ?: "We couldn't get your location.") }
            }
        }
    } else {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Outlined.Place, null, tint = Selo.Red)
            Column(Modifier.weight(1f).padding(start = 8.dp)) { Text("Location set", fontWeight = FontWeight.Bold); Sub("%.5f, %.5f".format(gps.first, gps.second)) }
            TextButton(onPick) { Text("Move pin", color = Selo.Red) }
            TextButton(onClear) { Text("Remove", color = Selo.Mute) }
        }
    }
    if (canPin) {
        if (gps != null) CheckRow(!approximate, { onApproximate(!it) }, "Show the exact pin to buyers (distance, directions and aerial view)")
        if (gps != null && approximate) Sub("Buyers see the approximate area until you switch this on. The pin stays private.")
    } else {
        NoteBox("Buyers see the approximate area (about 1 km) of your property. The exact address stays private until you confirm a viewing.", Tone.INFO)
    }
}

/** Statuses a listing can be submitted from (the server decides; anything else only has its changes saved). */
private val SUBMITTABLE = listOf("DRAFT", "PENDING_PAYMENT", "REJECTED", "EXPIRED")

/** Last step of Add property: listing is free, so there is only a Submit button. Boosting is offered later, on a live listing. */
@Composable
internal fun PublishStep(id: String?, purpose: String, status: String?, open: (String) -> Unit) {
    val act = rememberReAct()
    val (info, _, _) = rememberRe("re_fees", mapOf("purpose" to purpose))
    var done by remember { mutableStateOf<String?>(null) }
    H("Publish")
    if (status != null && status !in SUBMITTABLE) {
        NoteBox("Your changes are saved.", Tone.OK); PrimaryButton("Go to my properties") { open("propertySeller/properties") }; return
    }
    SeloCard {
        Text("Listing is free", fontWeight = FontWeight.ExtraBold, fontSize = 18.sp, color = Selo.Green)
        Sub("For sellers and agents, for sale or for rent.")
        info?.get("listingDays")?.num()?.takeIf { it > 0 }?.let { Sub("Live for $it days. You can renew for free.") }
        Sub("A commission is charged only if the property sells or lets through SeloNaChipa, as shown in each agreement.")
    }
    done?.let { NoteBox(it, Tone.OK); PrimaryButton("Go to my properties") { open("propertySeller/properties") }; return }
    NoteBox("We check the listing before it goes live, usually within a day.", Tone.INFO)
    if (id == null) return
    PrimaryButton("Submit listing", loading = act.busy) { act.run("re_listingSubmit", mapOf("id" to id)) { r -> done = r["message"]?.str()?.takeIf { it.isNotBlank() } ?: "Your listing is submitted." } }
}

/* ================================================================== manage one listing */

@Composable
fun PropertySellerListingScreen(id: String, onBack: () -> Unit, open: (String) -> Unit) {
    val act = rememberReAct()
    var tick by remember { mutableIntStateOf(0) }
    val (r, err, retry) = rememberRe("re_myListings", key = tick)
    var boosting by remember { mutableStateOf(false) }
    RePage("Manage listing", null, onBack) {
        if (r == null) { ReLoading(err, retry); return@RePage }
        val c = r["listings"].lm().firstOrNull { it["id"] == id } ?: run { NoteBox("Listing not found.", Tone.WARN); return@RePage }
        val st = c["status"].str()
        PropertyCard(c, { open("property/$id") })
        SeloCard { Row(verticalAlignment = Alignment.CenterVertically) { StatusChip(LISTING_LABEL[st] ?: st, listingTone(st)); Spacer(Modifier.width(8.dp)); c["expiresAtMs"]?.let { Sub("live until ${dateText(it)}") } }
            Sub("${c["views"].num()} views · ${c["saves"].num()} saves · ${c["enquiries"].num()} enquiries · ${c["offersCount"].num()} offers")
            Sub("Documents: ${c["docReview"].mp()["label"].str()}")
            c["raw"].mp()["rejectionReason"]?.str()?.let { NoteBox("Changes needed: $it", Tone.WARN) } }
        if (needsPhotos(c)) PrimaryButton("Add photos", sub = "Buyers can't see this property without photos") { open("propertyEdit/$id?photos=1") }
        if (st !in listOf("UNDER_OFFER", "RESERVED", "SOLD", "RENTED")) OutlineButton("Edit details, photos and documents") { open("propertyEdit/$id") }
        if (st in listOf("DRAFT", "PENDING_PAYMENT", "REJECTED")) PrimaryButton("Submit listing", sub = "Listing is free", loading = act.busy) { act.run("re_listingSubmit", mapOf("id" to id)) { tick++ } }
        if (st == "ACTIVE") { if (c["featured"] == true) Sub("Boosted: shown first on Real Estate home and in the feed.") else OutlineButton("Boost this listing") { boosting = !boosting }
            if (boosting && c["featured"] != true) BoostPanel(id) { boosting = false; tick++ }
            OutlineButton("Pause") { act.run("re_listingStatus", mapOf("id" to id, "action" to "pause"), "Paused.") { tick++ } }
            OutlineButton(if (c["purpose"] == "RENT") "Mark as rented elsewhere" else "Mark as sold elsewhere") { act.run("re_listingStatus", mapOf("id" to id, "action" to if (c["purpose"] == "RENT") "rented" else "sold"), "Updated.") { tick++ } } }
        if (st == "PAUSED") OutlineButton("Reactivate") { act.run("re_listingStatus", mapOf("id" to id, "action" to "reactivate"), "Live again.") { tick++ } }
        if (st in listOf("ACTIVE", "PAUSED", "EXPIRED")) OutlineButton("Renew for free") { act.run("re_listingStatus", mapOf("id" to id, "action" to "renew")) { tick++ } }
        if (st !in listOf("ARCHIVED", "SUSPENDED") && c["photoCount"].num() > 0) SeloCard(Modifier.clickable { open("adstudio/property:$id") }) {
            Row(verticalAlignment = Alignment.CenterVertically) { Icon(Icons.Outlined.Movie, null, tint = Selo.Red); Spacer(Modifier.width(10.dp))
                Column(Modifier.weight(1f)) { Text("Video ad · Selo AI Studio", fontWeight = FontWeight.Bold)
                    Sub("Real estate templates — listing card, photo gallery, lightbox, just listed, open house, to let, luxury, land — made from your photos and details.") }
                Icon(Icons.Outlined.ChevronRight, null, tint = Selo.Mute) } }
        if (c["raw"].mp()["media"].mp()["promo"].mp().isNotEmpty()) SeloCard {
            Text("Your video ad is on this listing", fontWeight = FontWeight.Bold); Sub("Buyers can watch it on the property's page.")
            var sure by remember { mutableStateOf(false) }
            if (!sure) TextButton({ sure = true }) { Text("Remove video ad", color = Selo.Red) }
            else { Text("Remove it? Your photos stay.", fontSize = 13.sp); Row { TextButton({ sure = false }) { Text("Keep it", color = Selo.Mute) }
                TextButton({ act.run("re_listingPromo", mapOf("listingId" to id, "remove" to true), "Video ad removed.") { sure = false; tick++ } }) { Text("Yes, remove", color = Selo.Red, fontWeight = FontWeight.Bold) } } }
        }
        OutlineButton("Offers on this property") { open("propertySeller/offers") }
        if (st in listOf("DRAFT", "ACTIVE", "PAUSED", "SOLD", "RENTED", "EXPIRED", "REJECTED", "PENDING_PAYMENT")) TextButton({ act.run("re_listingStatus", mapOf("id" to id, "action" to "archive"), "Archived.") { onBack() } }) { Text("Archive", color = Selo.Mute) }
    }
}

/** Optional paid boost, only for a live listing (the server refuses any other). */
@Composable
private fun BoostPanel(id: String, done: () -> Unit) {
    val act = rememberReAct()
    val (fees, err, retry) = rememberRe("re_fees")
    val boost = fees?.get("boost").mp()
    SeloCard {
        SectionLabel("Boost this listing")
        if (boost["amountText"] == null) { ReLoading(err, retry); return@SeloCard }
        Text("${boost["amountText"].str()} for ${boost["days"].num()} days", fontWeight = FontWeight.ExtraBold, fontSize = 18.sp)
        Sub("Optional. Your listing is shown first on Real Estate home and in the feed, marked Featured.")
        MsisdnPay("Pay ${boost["amountText"].str()} to boost", act.busy) { m -> act.run("re_chargePay", mapOf("listingId" to id, "boost" to true, "msisdn" to m)) { done() } }
    }
}
