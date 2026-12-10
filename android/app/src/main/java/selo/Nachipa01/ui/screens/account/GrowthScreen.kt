package selo.Nachipa01.ui.screens.account

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.theme.Selo

/**
 * My Growth Network — role-aware, the same for buyers, sellers, agents, riders and restaurant owners. Everything shown
 * comes from the server (growth_* callables); the app never calculates or stores rewards.
 */
private val TABS = listOf("Overview", "Invite & Share", "My Network", "Direct", "Indirect", "Earnings", "Rewards Wallet", "Redeem", "Benefits", "History", "Analytics", "Rules", "Refer a Partner")

@Suppress("UNCHECKED_CAST") private fun Any?.m(): Map<String, Any?> = (this as? Map<String, Any?>) ?: emptyMap()
@Suppress("UNCHECKED_CAST") private fun Any?.l(): List<Map<String, Any?>> = (this as? List<Map<String, Any?>>) ?: emptyList()
private fun Any?.n(): Long = (this as? Number)?.toLong() ?: 0L
private fun Any?.s(): String = this?.toString() ?: ""
private fun k(ngwee: Any?) = "K%,.2f".format(ngwee.n() / 100.0)
private fun day(ms: Any?) = (ms as? Number)?.toLong()?.let { java.text.SimpleDateFormat("d MMM yyyy", java.util.Locale.UK).apply { timeZone = java.util.TimeZone.getTimeZone("Africa/Lusaka") }.format(java.util.Date(it)) } ?: "—"
private val STATE = mapOf("registered" to "Registered", "verification_pending" to "Verification pending", "verified" to "Verified", "active" to "Active",
    "revenue_generating" to "Revenue-generating", "inactive" to "Inactive", "suspended" to "Suspended", "disqualified" to "Disqualified")
private val ROLE = mapOf("BUYER" to "Buyer", "SELLER" to "Seller", "RIDER" to "Rider", "RESTAURANT" to "Restaurant")

@Composable
fun GrowthScreen(onBack: () -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    var tab by rememberSaveable { mutableIntStateOf(0) }
    var o by remember { mutableStateOf<Map<String, Any?>?>(null) }
    var err by remember { mutableStateOf<String?>(null) }
    var reload by remember { mutableIntStateOf(0) }
    LaunchedEffect(reload) {
        err = null
        runCatching { app.backend.growth("growth_overview", mapOf("deviceId" to selo.Nachipa01.domain.GrowthAttribution.deviceId)).m() }
            .onSuccess { o = it }.onFailure { err = it.message ?: "Couldn't load the Growth Network." }
    }
    Column(Modifier.fillMaxSize().background(Selo.Surface)) {
        SeloHeader("My Growth Network", o?.get("tier").m()["name"]?.s()?.let { "$it · grow with real business" } ?: "Invite people · earn from completed business", onBack = onBack)
        ScrollableTabRow(selectedTabIndex = tab, edgePadding = 8.dp, containerColor = Color.White, contentColor = Selo.Red) {
            TABS.forEachIndexed { i, t -> Tab(selected = tab == i, onClick = { tab = i }, text = { Text(t, fontSize = 13.sp, fontWeight = if (tab == i) FontWeight.Bold else FontWeight.Normal) }) }
        }
        val data = o
        when {
            err != null && data == null -> Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) { Text(err!!, color = Selo.Mute); Spacer(Modifier.height(12.dp)); OutlineButton("Try again") { reload++ } } }
            data == null -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = Selo.Red) }
            else -> Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(14.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                Banners(data)
                when (tab) {
                    0 -> OverviewTab(data, { tab = it }) { scope.launch { reload++ } }
                    1 -> InviteTab(data)
                    2 -> NetworkTab(0, data)
                    3 -> NetworkTab(1, data)
                    4 -> NetworkTab(2, data)
                    5 -> EarningsTab()
                    6 -> WalletTab(data)
                    7 -> RedeemTab(data)
                    8 -> BenefitsTab()
                    9 -> HistoryTab()
                    10 -> AnalyticsTab()
                    11 -> RulesTab(data) { reload++ }
                    else -> TpReferralTab()
                }
                if (tab != 12) Text("Rewards are SeloNaChipa credits — they can't be withdrawn, transferred or cashed out. Nothing here guarantees earnings.", color = Selo.Mute, fontSize = 11.sp)
            }
        }
    }
}

@Composable private fun Banners(o: Map<String, Any?>) {
    val p = o["programme"].m(); val me = o["me"].m()
    if (p["enabled"] != true) Note("The Growth Network is paused. Your link and existing rewards still work.", Selo.AmberTint)
    else if (p["accrualEnabled"] != true) Note("New rewards are paused right now. People you invite are still linked to you.", Selo.AmberTint)
    if (me["enrolled"] != true) Note("Join the Growth Network in Rules to start earning — it's free.", Selo.RedTint)
    if (me["risk"] in listOf("suspicious", "under_investigation")) Note("Your rewards are on hold while we review some account activity. You can appeal in Rules.", Selo.AmberTint)
}
@Composable private fun Note(t: String, bg: Color) = Text(t, Modifier.fillMaxWidth().background(bg, RoundedCornerShape(10.dp)).padding(12.dp), fontSize = 13.sp)

@Composable private fun Stat(label: String, value: String, modifier: Modifier, sub: String? = null) = SeloCard(modifier) {
    Text(label, color = Selo.Mute, fontSize = 12.sp); Text(value, fontWeight = FontWeight.Bold, fontSize = 18.sp); sub?.let { Text(it, color = Selo.Mute, fontSize = 11.sp) }
}
@Composable private fun Grid(items: List<Triple<String, String, String?>>) = Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
    items.chunked(2).forEach { row -> Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { row.forEach { (l, v, s) -> Stat(l, v, Modifier.weight(1f), s) }; if (row.size == 1) Spacer(Modifier.weight(1f)) } }
}
@Composable private fun Section(t: String) = Text(t, fontWeight = FontWeight.Bold, fontSize = 16.sp)

/* ------------------------------------------------------------ overview */

@Composable private fun OverviewTab(o: Map<String, Any?>, go: (Int) -> Unit, refresh: () -> Unit) {
    val s = o["stats"].m(); val w = o["wallet"].m(); val c = o["commissions"].m(); val me = o["me"].m(); val tier = o["tier"].m()
    SeloCard {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text("${tier["name"].s()} partner", fontWeight = FontWeight.Bold, fontSize = 18.sp, color = Selo.Red)
                Text("${ROLE[me["role"].s()] ?: "Member"} · ${STATE[me["state"].s()] ?: ""}", color = Selo.Mute, fontSize = 12.sp)
                me["sponsor"]?.let { Text("Invited by ${it.s()}", color = Selo.Mute, fontSize = 12.sp) }
            }
            Column(horizontalAlignment = Alignment.End) { Text(k(w["availableNgwee"]), fontWeight = FontWeight.Bold, fontSize = 22.sp); Text("available to use", color = Selo.Mute, fontSize = 11.sp) }
        }
        tier["next"].m().takeIf { it.isNotEmpty() }?.let { nx ->
            Spacer(Modifier.height(6.dp))
            Text("Next: ${nx["name"].s()} — ${nx["minRevenueClients"].n()} revenue-generating referrals and ${k(nx["minContributionNgwee"])} network contribution", fontSize = 12.sp, color = Selo.Mute)
        }
    }
    Grid(listOf(
        Triple("Invitations sent", "${s["invitations"].n()}", "${s["clicks"].n()} link opens"),
        Triple("Successful registrations", "${s["registrations"].n()}", "${s["direct"].n()} direct · ${s["indirect"].n()} second level"),
        Triple("Revenue-generating clients", "${s["revenueClients"].n()}", "${s["revenueClientsL2"].n()} at second level"),
        Triple("Network transaction value", k(s["networkTxNgwee"]), "${s["networkTxCount"].n()} settled transactions"),
        Triple("Eligible platform contribution", k(s["networkContributionNgwee"]), "what rewards are based on"),
        Triple("Pending commissions", k(c["PENDING"].m()["amountNgwee"].n() + c["HELD_REVIEW"].m()["amountNgwee"].n()), "${c["PENDING"].m()["count"].n()} pending · ${c["HELD_REVIEW"].m()["count"].n()} in review"),
        Triple("Approved commissions", k(c["APPROVED"].m()["amountNgwee"]), "${c["APPROVED"].m()["count"].n()} rewards"),
        Triple("Available rewards", k(w["availableNgwee"]), w["reservedNgwee"].n().takeIf { it > 0 }?.let { "${k(it)} held by a checkout" }),
        Triple("Redeemed rewards", k(w["redeemedNgwee"]), null),
        Triple("Reversed commissions", k(w["reversedNgwee"]), w["debtNgwee"].n().takeIf { it > 0 }?.let { "${k(it)} to offset from future rewards" }),
    ))
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        PrimaryButton("Invite people", Modifier.weight(1f)) { go(1) }
        OutlineButton("Use rewards", Modifier.weight(1f)) { go(7) }
    }
    OutlineButton("Refer a Territory Partner") { go(12) }
    OutlineButton("Refresh") { refresh() }
}

/* ------------------------------------------------------------ invite */

@Composable private fun InviteTab(o: Map<String, Any?>) {
    val app = LocalAppState.current; val ctx = LocalContext.current; val clip = LocalClipboardManager.current
    val share = o["share"].m(); val scope = rememberCoroutineScope()
    var phone by remember { mutableStateOf("") }; var busy by remember { mutableStateOf(false) }; var msg by remember { mutableStateOf<String?>(null) }
    if (share["linkDisabled"] == true) { Note("Your invitation link is disabled. Contact support.", Selo.RedTint); return }
    SeloCard {
        Text("Your invitation code", color = Selo.Mute, fontSize = 12.sp)
        Text(share["code"].s(), fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Bold, fontSize = 28.sp, letterSpacing = 3.sp, color = Selo.Red)
        Text(share["link"].s(), fontSize = 12.sp, color = Selo.Mute)
        Spacer(Modifier.height(10.dp))
        Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
            selo.Nachipa01.ui.screens.rider.QrCode(share["qrText"].s(), Modifier.size(200.dp).semantics { contentDescription = "QR code for your invitation link" })
        }
        Text("People can scan this QR code with their camera to open your invitation.", color = Selo.Mute, fontSize = 12.sp, modifier = Modifier.padding(top = 6.dp))
    }
    PrimaryButton("Share on WhatsApp") { runCatching { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(share["whatsapp"].s()))) } }
    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        OutlineButton("Share…", Modifier.weight(1f)) { ctx.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, share["shareText"].s()), "Share your invitation")) }
        OutlineButton("Copy link", Modifier.weight(1f)) { clip.setText(AnnotatedString(share["link"].s())); android.widget.Toast.makeText(ctx, "Link copied", android.widget.Toast.LENGTH_SHORT).show() }
    }
    SeloCard {
        Section("Invite by phone number")
        Text("We save the invitation to their number, so it works on whichever phone they sign up with.", color = Selo.Mute, fontSize = 12.sp)
        SeloField("Their mobile number", phone, { phone = it }, keyboard = KeyboardType.Phone, placeholder = "097 123 4567")
        PrimaryButton("Send invitation SMS", enabled = phone.isNotBlank() && !busy, loading = busy) {
            busy = true; msg = null
            scope.launch { runCatching { app.backend.growth("growth_invite", mapOf("msisdn" to phone, "sendSms" to true)).m() }
                .onSuccess { msg = it["message"].s(); if (it["ok"] == true) phone = "" }.onFailure { msg = it.message }; busy = false }
        }
        msg?.let { Text(it, fontSize = 13.sp) }
    }
    Text("Who you can invite: buyers, sellers, riders and restaurants (independent or groups). You only earn from the completed, paid transactions they make — never from sign-ups.", color = Selo.Mute, fontSize = 12.sp)
}

/* ------------------------------------------------------------ network */

@Composable private fun NetworkTab(level: Int, o: Map<String, Any?>) {
    val app = LocalAppState.current
    var role by remember(level) { mutableStateOf<String?>(null) }
    var d by remember(level) { mutableStateOf<Map<String, Any?>?>(null) }
    LaunchedEffect(level, role) { d = null; d = runCatching { app.backend.growth("growth_network", mapOf("level" to level, "role" to role)).m() }.getOrElse { mapOf("error" to it.message) } }
    if (level == 2 && o["programme"].m()["level2Enabled"] != true) Note("Second-level rewards are switched off. You can still see your second-level network.", Selo.Surface)
    Row(horizontalArrangement = Arrangement.spacedBy(6.dp), modifier = Modifier.fillMaxWidth()) {
        SeloChip("All", role == null) { role = null }
        ROLE.forEach { (k, v) -> SeloChip(v, role == k) { role = if (role == k) null else k } }
    }
    val x = d ?: run { CircularProgressIndicator(color = Selo.Red); return }
    x["error"]?.let { Text(it.s(), color = Selo.Mute); return }
    val sum = x["summary"].m()
    Grid(listOfNotNull(
        if (level != 2) Triple("Direct", "${sum["direct"].n()}", null) else null,
        if (level != 1) Triple("Second level", "${sum["indirect"].n()}", null) else null,
        Triple("Verified", "${sum["verified"].n()}", null), Triple("Revenue-generating", "${sum["revenue"].n()}", null),
        Triple("Inactive", "${sum["inactive"].n()}", null), Triple("Suspended", "${sum["suspended"].n()}", null),
    ))
    val members = x["members"].l()
    if (members.isEmpty()) Text(if (level == 2) "Nobody at the second level yet." else "Nobody yet — share your invitation.", color = Selo.Mute)
    members.forEach { mbr ->
        SeloCard {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(mbr["name"].s(), fontWeight = FontWeight.SemiBold)
                    Text("${ROLE[mbr["role"].s()] ?: ""} · L${mbr["level"].n()}${mbr["via"]?.let { " via ${it.s()}" } ?: ""} · joined ${day(mbr["joinedAt"])}", color = Selo.Mute, fontSize = 12.sp)
                    Text("${mbr["transactions"].n()} completed transactions", color = Selo.Mute, fontSize = 12.sp)
                }
                Column(horizontalAlignment = Alignment.End) {
                    StatusChip(STATE[mbr["state"].s()] ?: mbr["state"].s(), if (mbr["state"] == "revenue_generating") Tone.OK else if (mbr["state"] in listOf("suspended", "disqualified")) Tone.BRAND else Tone.GREY)
                    if (mbr["earnedNgwee"].n() > 0) Text(k(mbr["earnedNgwee"]), fontWeight = FontWeight.Bold, fontSize = 13.sp)
                }
            }
        }
    }
}

/* ------------------------------------------------------------ earnings */

@Composable private fun EarningsTab() {
    val app = LocalAppState.current
    var status by remember { mutableStateOf<String?>(null) }
    var d by remember { mutableStateOf<Map<String, Any?>?>(null) }
    LaunchedEffect(status) { d = null; d = runCatching { app.backend.growth("growth_commissions", mapOf("status" to status)).m() }.getOrElse { mapOf("error" to it.message) } }
    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        listOf(null to "All", "PENDING" to "Pending", "APPROVED" to "Approved", "HELD_REVIEW" to "In review", "REVERSED" to "Reversed").forEach { (v, l) -> SeloChip(l, status == v) { status = v } }
    }
    val x = d ?: run { CircularProgressIndicator(color = Selo.Red); return }
    x["error"]?.let { Text(it.s(), color = Selo.Mute); return }
    val items = x["items"].l()
    if (items.isEmpty()) Text("No rewards yet. They appear when people you invited complete paid orders, deliveries or parcels.", color = Selo.Mute)
    items.forEach { c ->
        SeloCard {
            Row { Column(Modifier.weight(1f)) {
                Text(if (c["kind"] == "fee_discount") "Fee discount benefit" else "${c["category"].s().replaceFirstChar { it.uppercase() }} · level ${c["level"].n()}", fontWeight = FontWeight.SemiBold)
                Text("${day(c["createdAt"])} · ${c["ratePct"]}% of ${k(c["eligibleNgwee"])} eligible contribution", color = Selo.Mute, fontSize = 12.sp)
            }; Text(k(c["amountNgwee"]), fontWeight = FontWeight.Bold) }
            StatusChip(c["status"].s().replace("_", " ").lowercase().replaceFirstChar { it.uppercase() }, when (c["status"]) { "APPROVED" -> Tone.OK; "REVERSED", "REJECTED" -> Tone.BRAND; else -> Tone.WARN })
            Text(c["help"].s(), color = Selo.Mute, fontSize = 12.sp)
            c["reversalReason"]?.let { Text("Reason: ${it.s()}", fontSize = 12.sp) }
            if (c["status"] == "APPROVED") Text("Expires ${day(c["expiresAt"])}", color = Selo.Mute, fontSize = 12.sp)
            else if (c["status"] == "PENDING") Text("Expected ${day(c["availableAt"])}", color = Selo.Mute, fontSize = 12.sp)
        }
    }
}

/* ------------------------------------------------------------ wallet / redeem / history */

@Composable private fun WalletTab(o: Map<String, Any?>) {
    val app = LocalAppState.current
    val w = o["wallet"].m()
    var lots by remember { mutableStateOf<List<Map<String, Any?>>?>(null) }
    LaunchedEffect(Unit) { lots = runCatching { app.backend.growth("growth_ledger", mapOf("limit" to 1))["lots"].l() }.getOrElse { emptyList() } }
    Grid(listOf(Triple("Available", k(w["availableNgwee"]), "use at checkout"), Triple("Pending", k(w["pendingNgwee"]), "waiting for settlement"),
        Triple("Reserved", k(w["reservedNgwee"]), "held by an unpaid checkout"), Triple("Redeemed", k(w["redeemedNgwee"]), null),
        Triple("Reversed", k(w["reversedNgwee"]), null), Triple("Expired", k(w["expiredNgwee"]), null)))
    if (w["debtNgwee"].n() > 0) Note("${k(w["debtNgwee"])} from reversed rewards you'd already used will be taken from your next rewards (never from your mobile money).", Selo.AmberTint)
    Section("Expiry")
    when { lots == null -> CircularProgressIndicator(color = Selo.Red); lots!!.isEmpty() -> Text("No credits to expire.", color = Selo.Mute)
        else -> lots!!.forEach { l -> Row(Modifier.fillMaxWidth()) { Text(k(l["remainingNgwee"]), Modifier.weight(1f), fontWeight = FontWeight.SemiBold)
            Text("${(l["restrict"] as? List<*>)?.joinToString()?.let { "$it only · " } ?: ""}expires ${day(l["expiresAt"])}", color = Selo.Mute, fontSize = 12.sp) } } }
}

@Composable private fun RedeemTab(o: Map<String, Any?>) {
    val app = LocalAppState.current
    val p = o["programme"].m(); val w = o["wallet"].m()
    SeloCard {
        Text("You have ${k(w["availableNgwee"])} to use", fontWeight = FontWeight.Bold, fontSize = 18.sp)
        Text("Tick \"Use Growth Rewards\" at checkout. Rewards can pay up to ${p["maxRedeemPct"].n()}% of an order; you pay the rest by mobile money as usual. If credits cover it all, there's no payment prompt.", fontSize = 13.sp)
    }
    Text("Where you can use them", fontWeight = FontWeight.Bold)
    listOf("Product purchases" to null, "Restaurant orders" to null, "Delivery and parcel charges" to "parcel", "Boosts and Feed Stories for sellers" to null).forEach { (l, r) ->
        Row(Modifier.fillMaxWidth().background(Color.White, RoundedCornerShape(10.dp)).padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
            Text(l, Modifier.weight(1f)); r?.let { route -> TextButton(onClick = { app.navRequest.value = route }) { Text("Open") } }
        }
    }
    Text("Refunded orders return the credits to your rewards wallet. Credits can't be sent to anyone, withdrawn or changed into money.", color = Selo.Mute, fontSize = 12.sp)
}

@Composable private fun HistoryTab() {
    val app = LocalAppState.current
    var d by remember { mutableStateOf<List<Map<String, Any?>>?>(null) }
    LaunchedEffect(Unit) { d = runCatching { app.backend.growth("growth_ledger", mapOf("limit" to 150))["entries"].l() }.getOrElse { emptyList() } }
    val label = mapOf("ACCRUE" to "Reward earned (pending)", "APPROVE" to "Reward approved", "REJECT" to "Reward not approved", "REVERSE" to "Pending reward reversed", "REVERSE_APPROVED" to "Reward reversed",
        "RESERVE" to "Held for checkout", "REDEEM" to "Used at checkout", "RELEASE" to "Checkout cancelled — returned", "RESTORE" to "Refund — credits returned", "EXPIRE" to "Expired",
        "CAMPAIGN" to "Campaign reward", "ADJUST" to "Adjustment by SeloNaChipa")
    val x = d ?: run { CircularProgressIndicator(color = Selo.Red); return }
    if (x.isEmpty()) Text("No transactions yet.", color = Selo.Mute)
    x.forEach { e ->
        val delta = e["delta"].m()
        val main = delta["available"] ?: delta["pending"] ?: delta["redeemed"] ?: delta["reserved"] ?: delta["expired"] ?: delta["reversed"]
        Row(Modifier.fillMaxWidth().background(Color.White, RoundedCornerShape(10.dp)).padding(12.dp)) {
            Column(Modifier.weight(1f)) { Text(label[e["type"].s()] ?: e["type"].s(), fontWeight = FontWeight.SemiBold, fontSize = 14.sp)
                Text("${day(e["at"])}${e["sourceKind"]?.let { " · ${it.s()} ${e["sourceId"].s()}" } ?: ""}${e["reason"]?.let { " · ${it.s()}" } ?: ""}", color = Selo.Mute, fontSize = 12.sp) }
            Text((if (main.n() > 0) "+" else "") + k(main), fontWeight = FontWeight.Bold, color = if (main.n() < 0) Selo.Red else Selo.GreenDark)
        }
    }
}

/* ------------------------------------------------------------ benefits */

@Composable private fun BenefitsTab() {
    val app = LocalAppState.current
    var d by remember { mutableStateOf<Map<String, Any?>?>(null) }
    LaunchedEffect(Unit) { d = runCatching { app.backend.growth("growth_benefits").m() }.getOrElse { emptyMap() } }
    val x = d ?: run { CircularProgressIndicator(color = Selo.Red); return }
    Section("Your benefits")
    val grants = x["grants"].l()
    if (grants.isEmpty()) Text("None yet. Reach a campaign target to unlock subscription discounts, delivery credits or promotion credits.", color = Selo.Mute)
    grants.forEach { g -> SeloCard {
        Text(g["campaign"].s(), fontWeight = FontWeight.SemiBold)
        Text(if (g["type"] == "fee_discount") "${g["pct"].n()}% of your platform fees back as credits until ${day(g["validUntil"])} · used ${k(g["usedNgwee"])} of ${k(g["capNgwee"])}"
            else "${k(g["amountNgwee"])} ${g["type"].s().replace("_", " ")}", fontSize = 13.sp)
        StatusChip(g["status"].s(), if (g["status"] in listOf("active", "issued")) Tone.OK else Tone.WARN)
    } }
    Section("Campaigns")
    val camps = x["campaigns"].l()
    if (camps.isEmpty()) Text("No campaigns running for your account type right now.", color = Selo.Mute)
    camps.forEach { c -> SeloCard {
        Text(c["name"].s(), fontWeight = FontWeight.Bold); Text(c["description"].s(), fontSize = 13.sp)
        val money = c["metric"] == "network_contribution"
        val prog = c["progress"].n(); val target = c["target"].n().coerceAtLeast(1)
        LinearProgressIndicator(progress = { (prog.toFloat() / target).coerceIn(0f, 1f) }, modifier = Modifier.fillMaxWidth().padding(vertical = 6.dp), color = Selo.Red)
        Text("${if (money) k(prog) else prog} of ${if (money) k(target) else target} · ends ${day(c["endAt"])}${if (c["claimed"] == true) " · claimed" else ""}", color = Selo.Mute, fontSize = 12.sp)
    } }
}

/* ------------------------------------------------------------ analytics */

@Composable private fun AnalyticsTab() {
    val app = LocalAppState.current
    var period by remember { mutableStateOf("monthly") }; var level by remember { mutableIntStateOf(0) }; var role by remember { mutableStateOf<String?>(null) }
    var d by remember { mutableStateOf<Map<String, Any?>?>(null) }
    LaunchedEffect(period, level, role) { d = null; d = runCatching { app.backend.growth("growth_analytics", mapOf("period" to period, "level" to level, "role" to role)).m() }.getOrElse { emptyMap() } }
    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) { listOf("daily" to "Day", "weekly" to "Week", "monthly" to "Month", "quarterly" to "Quarter", "annually" to "Year").forEach { (v, l) -> SeloChip(l, period == v) { period = v } } }
    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) { listOf(0 to "All levels", 1 to "Direct", 2 to "Second level").forEach { (v, l) -> SeloChip(l, level == v) { level = v } } }
    Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) { SeloChip("Everyone", role == null) { role = null }; ROLE.forEach { (kk, v) -> SeloChip(v, role == kk) { role = if (role == kk) null else kk } } }
    val x = d ?: run { CircularProgressIndicator(color = Selo.Red); return }
    Bars("Rewards earned", x["earned"].l(), money = true)
    Bars("Eligible contribution from your network", x["contribution"].l(), money = true)
    Bars("Sign-ups through you", x["registrations"].l(), money = false)
}

@Composable private fun Bars(title: String, pts: List<Map<String, Any?>>, money: Boolean) = SeloCard {
    Text(title, fontWeight = FontWeight.Bold)
    if (pts.isEmpty()) { Text("No data for this period.", color = Selo.Mute, fontSize = 12.sp); return@SeloCard }
    val shown = pts.takeLast(12); val max = shown.maxOf { it["value"].n() }.coerceAtLeast(1)
    Text("Total ${if (money) k(shown.sumOf { it["value"].n() }) else shown.sumOf { it["value"].n() }}", color = Selo.Mute, fontSize = 12.sp)
    Canvas(Modifier.fillMaxWidth().height(120.dp).padding(top = 8.dp).semantics { contentDescription = "$title chart: " + shown.joinToString { "${it["key"]} ${it["value"]}" } }) {
        val bw = size.width / shown.size
        shown.forEachIndexed { i, p -> val h = size.height * p["value"].n() / max
            drawRect(Selo.Red, Offset(i * bw + bw * 0.15f, size.height - h), Size(bw * 0.7f, h)) }
    }
    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) { Text(shown.first()["key"].s(), fontSize = 10.sp, color = Selo.Mute); Text(shown.last()["key"].s(), fontSize = 10.sp, color = Selo.Mute) }
}

/* ------------------------------------------------------------ rules */

@Composable private fun RulesTab(o: Map<String, Any?>, reload: () -> Unit) {
    val app = LocalAppState.current; val scope = rememberCoroutineScope(); val ctx = LocalContext.current
    val me = o["me"].m(); val p = o["programme"].m()
    var r by remember { mutableStateOf<Map<String, Any?>?>(null) }
    var accept by remember { mutableStateOf(false) }; var busy by remember { mutableStateOf(false) }
    var appeal by remember { mutableStateOf("") }; var msg by remember { mutableStateOf<String?>(null) }
    var optOut by remember { mutableStateOf(me["promoOptOut"] == true) }
    LaunchedEffect(Unit) { r = runCatching { app.backend.growth("growth_rules").m() }.getOrElse { emptyMap() } }
    val x = r ?: run { CircularProgressIndicator(color = Selo.Red); return }
    SeloCard {
        Section("How rewards work")
        Text("• Rewards come from SeloNaChipa's eligible contribution on completed, paid transactions — never from sign-ups.", fontSize = 13.sp)
        x["rates"].m().filter { it.value.m()["enabled"] == true }.forEach { (cat, v) -> Text("• ${cat.replaceFirstChar { it.uppercase() }}: direct ${v.m()["l1Pct"]}%${if (x["level2Enabled"] == true) ", second level ${v.m()["l2Pct"]}%" else ""} of the eligible contribution", fontSize = 13.sp) }
        Text("• Rewards are pending for ${x["settlementDelayHours"].n() / 24} days, then approved; they expire ${x["rewardExpiryDays"].n()} days after approval.", fontSize = 13.sp)
        Text("• Riders count after ${x["qualification"].m()["RIDER"].n()} completed deliveries.", fontSize = 13.sp)
    }
    x["terms"].l().forEach { t -> Column { Text(t["heading"].s(), fontWeight = FontWeight.Bold, fontSize = 14.sp); Text(t["body"].s(), fontSize = 13.sp, color = Selo.Ink) } }
    if (me["enrolled"] == true && me["enrolledTermsVersion"] == p["termsVersion"]) Note("You've joined the Growth Network (rules version ${p["termsVersion"].s()}).", Selo.GreenTint)
    else {
        Row(verticalAlignment = Alignment.CenterVertically) { Checkbox(accept, { accept = it }); Text("I've read and accept the Growth Network rules", fontSize = 13.sp) }
        PrimaryButton("Join the Growth Network", enabled = accept && !busy, loading = busy, whyDisabled = "Tick the box to accept the rules first.") {
            busy = true; scope.launch { runCatching { app.backend.growth("growth_enrol", mapOf("accept" to true, "termsVersion" to p["termsVersion"])) }
                .onSuccess { android.widget.Toast.makeText(ctx, "Welcome to the Growth Network", android.widget.Toast.LENGTH_SHORT).show(); reload() }.onFailure { msg = it.message }; busy = false }
        }
    }
    Row(verticalAlignment = Alignment.CenterVertically) {
        Switch(!optOut, { v -> optOut = !v; scope.launch { runCatching { app.backend.growth("growth_prefs", mapOf("promoOptOut" to optOut)) } } })
        Spacer(Modifier.width(8.dp)); Text("Campaign announcements (rewards and account notices always arrive)", fontSize = 13.sp)
    }
    SeloCard {
        Section("Appeal or question")
        Text("Disagree with a reversed or rejected reward, or an account review? Tell us and a person will look at it.", color = Selo.Mute, fontSize = 12.sp)
        SeloField("What happened?", appeal, { appeal = it }, singleLine = false)
        OutlineButton("Send to SeloNaChipa") {
            scope.launch { runCatching { app.backend.growth("growth_appeal", mapOf("message" to appeal)) }.onSuccess { appeal = ""; msg = "Sent. We'll reply in your notifications." }.onFailure { msg = it.message } }
        }
    }
    msg?.let { Text(it, fontSize = 13.sp) }
}

/* ------------------------------------------------------------ refer a Territory Partner */

private fun money(minor: Any?, cur: String) = if (cur == "ZMW") k(minor) else "$cur %,.2f".format(minor.n() / 100.0)
private fun moneyMap(m: Any?) = m.m().entries.filter { it.value.n() != 0L }.joinToString(" · ") { money(it.value, it.key) }.ifEmpty { "K0.00" }
private val TP_STAGE = mapOf("REGISTERED" to "Registered", "ONBOARDING" to "Application started", "UNDER_REVIEW" to "Under verification", "APPROVED" to "Approved",
    "ACTIVATED" to "Activated", "PAYING" to "Paying", "REJECTED" to "Not approved", "NOT_ELIGIBLE" to "Not eligible", "EXPIRED" to "Window ended")
private val TP_STATUS = mapOf("AWAITING_ACTIVATION" to "Waiting for activation", "PENDING" to "Pending", "HELD_REVIEW" to "In review", "APPROVED" to "Approved", "PAYABLE" to "Payable",
    "REQUESTED" to "Payout in progress", "PAID" to "Paid", "WITHHELD" to "Withheld", "DISPUTED" to "Disputed", "REVERSED" to "Reversed", "PARTIALLY_REVERSED" to "Partly reversed",
    "EXPIRED" to "Expired", "NOT_ELIGIBLE" to "Not eligible")

/** Members refer new Territory Partners; commission is cash, paid to mobile money, separate from Growth credits. All figures come from growth_tpReferral. */
@Composable private fun TpReferralTab() {
    val app = LocalAppState.current; val ctx = LocalContext.current; val clip = LocalClipboardManager.current; val scope = rememberCoroutineScope()
    var d by remember { mutableStateOf<Map<String, Any?>?>(null) }; var err by remember { mutableStateOf<String?>(null) }
    var reload by remember { mutableIntStateOf(0) }; var accept by remember { mutableStateOf(false) }; var busy by remember { mutableStateOf(false) }; var msg by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(reload) { runCatching { app.backend.growth("growth_tpReferral").m() }.onSuccess { d = it; err = null }.onFailure { err = it.message ?: "Couldn't load partner referrals." } }
    val x = d ?: run { if (err != null) Note(err!!, Selo.RedTint) else CircularProgressIndicator(color = Selo.Red); return }
    val p = x["programme"].m(); val me = x["me"].m(); val share = x["share"].m(); val s = x["stats"].m()
    SeloCard {
        Text("Refer a Territory Partner", fontWeight = FontWeight.Bold, fontSize = 18.sp, color = Selo.Red)
        Text("Know a business that could run SeloNaChipa in a town or district? Introduce them. If they're approved, activate and pay their platform fee, you earn " +
            "${p["ratePct"].s()}% of the fee SeloNaChipa receives for ${p["windowMonths"].n()} months, up to ${moneyMap(p["capByCurrency"])} per partner.", fontSize = 13.sp)
        Text("Paid in cash to your mobile money wallet after a ${p["holdDays"].n()}-day holding period. Registrations and approvals alone don't earn anything.", color = Selo.Mute, fontSize = 12.sp)
    }
    if (p["enabled"] != true) Note("Partner referrals aren't switched on yet. You can share your link now; referrals are recorded, and commission starts once the programme opens.", Selo.AmberTint)
    me["problem"]?.let { Note("Your account can't earn partner referral commission right now (${it.s().replace('_', ' ')}). Contact support if you think this is wrong.", Selo.RedTint) }
    if (me["accepted"] != true) {
        SeloCard {
            Section("Partner referral terms")
            x["terms"].l().forEach { t -> Text(t["heading"].s(), fontWeight = FontWeight.Bold, fontSize = 13.sp); Text(t["body"].s(), fontSize = 12.sp) }
            Row(verticalAlignment = Alignment.CenterVertically) { Checkbox(accept, { accept = it }); Text("I've read and accept the partner referral terms", fontSize = 13.sp) }
            PrimaryButton("Get my partner referral link", enabled = accept && !busy, loading = busy, whyDisabled = "Tick the box to accept the terms first.") {
                busy = true; scope.launch { runCatching { app.backend.growth("growth_tpAcceptTerms", mapOf("accept" to true, "termsVersion" to p["termsVersion"])) }
                    .onSuccess { reload++ }.onFailure { msg = it.message }; busy = false }
            }
        }
    } else if (share.isNotEmpty()) {
        SeloCard {
            Text("Your partner referral code", color = Selo.Mute, fontSize = 12.sp)
            Text(share["code"].s(), fontFamily = FontFamily.Monospace, fontWeight = FontWeight.Bold, fontSize = 26.sp, letterSpacing = 3.sp, color = Selo.Red)
            Text(share["link"].s(), fontSize = 12.sp, color = Selo.Mute)
            Text("They should open this link, or enter your code in the application form, when they apply. Only the first code recorded counts.", color = Selo.Mute, fontSize = 12.sp)
        }
        val text = "Run SeloNaChipa in your area as a Territory Partner. Apply here: ${share["link"].s()} (my referral code: ${share["code"].s()})"
        PrimaryButton("Share on WhatsApp") { runCatching { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://wa.me/?text=" + Uri.encode(text)))) } }
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlineButton("Share…", Modifier.weight(1f)) { ctx.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text), "Share your partner referral link")) }
            OutlineButton("Copy link", Modifier.weight(1f)) { clip.setText(AnnotatedString(share["link"].s())); android.widget.Toast.makeText(ctx, "Link copied", android.widget.Toast.LENGTH_SHORT).show() }
        }
    }
    Section("Your partner referrals")
    Grid(listOf(
        Triple("Referred", "${s["referred"].n()}", "${s["underVerification"].n()} under verification"),
        Triple("Approved", "${s["approved"].n()}", "${s["activated"].n()} activated"),
        Triple("Paying partners", "${s["paying"].n()}", "fees ${moneyMap(s["feesCollected"])}"),
    ))
    val wallets = x["wallet"].m().ifEmpty { mapOf("ZMW" to emptyMap<String, Any?>()) }
    wallets.forEach { (cur, b0) ->
        val b = b0.m()
        Grid(listOf(
            Triple("Pending", money(b["pendingMinor"], cur), b["withheldMinor"].n().takeIf { it > 0 }?.let { "${money(it, cur)} withheld" }),
            Triple("Payable", money(b["payableMinor"], cur), b["requestedMinor"].n().takeIf { it > 0 }?.let { "${money(it, cur)} being paid" }),
            Triple("Paid", money(b["paidMinor"], cur), null),
            Triple("Reversed", money(b["reversedMinor"], cur), b["debtMinor"].n().takeIf { it > 0 }?.let { "${money(it, cur)} to recover from future commission" }),
        ))
        if (b["payableMinor"].n() > 0) PrimaryButton("Withdraw ${money(b["payableMinor"], cur)} to ${me["payoutWallet"].s()}", enabled = !busy, loading = busy) {
            busy = true; msg = null
            scope.launch { runCatching { app.backend.growth("growth_tpPayoutRequest", mapOf("currency" to cur)).m() }
                .onSuccess { msg = "Payout of ${money(it["netMinor"], cur)} requested. Finance approves it, then it goes to your wallet."; reload++ }.onFailure { msg = it.message }; busy = false }
        }
    }
    msg?.let { Text(it, fontSize = 13.sp) }
    val refs = x["referrals"].l()
    if (refs.isEmpty()) Text("No partner referrals yet.", color = Selo.Mute, fontSize = 13.sp)
    refs.forEach { r ->
        SeloCard {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(r["partner"].s(), fontWeight = FontWeight.Bold)
                    Text("${(r["territories"] as? List<*>)?.joinToString(", ") ?: ""} · registered ${day(r["registeredAtMs"])}", color = Selo.Mute, fontSize = 12.sp)
                }
                Text(TP_STAGE[r["stage"].s()] ?: r["stage"].s(), fontSize = 12.sp, fontWeight = FontWeight.Bold, color = if (r["eligible"] == true) Selo.Green else Selo.Mute)
            }
            Text("Fees paid ${moneyMap(r["feesPaid"])} · your commission ${moneyMap(r["commission"])}" + (r["windowEndsMs"]?.let { " · earning until ${day(it)}" } ?: ""), fontSize = 12.sp)
            r["note"]?.let { Text(it.s(), color = Selo.Mute, fontSize = 12.sp) }
            r["commissions"].l().forEach { c ->
                Text("• ${money(c["amountMinor"], c["currency"].s())} — ${TP_STATUS[c["status"].s()] ?: c["status"].s()}" +
                    (if (c["status"] == "PENDING" || c["status"] == "APPROVED") c["payableAtMs"]?.let { ", payable from ${day(it)}" } ?: "" else "") +
                    (c["reason"]?.let { " (${it.s()})" } ?: ""), fontSize = 12.sp)
            }
        }
    }
    Text("Partner referral commission is separate from Growth Rewards credits. You're responsible for declaring it as income. Nothing here guarantees earnings.", color = Selo.Mute, fontSize = 11.sp)
}
