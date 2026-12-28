package selo.Nachipa01.ui.screens.auto

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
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
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.theme.Selo

/* Map helpers: every screen reads the auto_* callables' answers directly; the server does all calculations. */
@Suppress("UNCHECKED_CAST") internal fun Any?.m(): Map<String, Any?> = (this as? Map<String, Any?>) ?: emptyMap()
@Suppress("UNCHECKED_CAST") internal fun Any?.l(): List<Map<String, Any?>> = (this as? List<Map<String, Any?>>) ?: emptyList()
@Suppress("UNCHECKED_CAST") internal fun Any?.sl(): List<String> = (this as? List<*>)?.map { it.toString() } ?: emptyList()
internal fun Any?.n(): Long = (this as? Number)?.toLong() ?: 0L
internal fun Any?.s(): String = this?.toString() ?: ""
internal fun money(minor: Any?, cur: Any? = "ZMW"): String { val v = minor.n() / 100.0; return if (cur == null || cur == "ZMW") "K%,.2f".format(v) else "${cur} %,.2f".format(v) }
internal fun moneyShort(minor: Any?, cur: Any? = "ZMW"): String { val v = minor.n() / 100; return if (cur == null || cur == "ZMW") "K%,d".format(v) else "$cur %,d".format(v) }
internal fun whenText(ms: Any?): String = (ms as? Number)?.toLong()?.let { java.text.SimpleDateFormat("d MMM, HH:mm", java.util.Locale.UK).apply { timeZone = java.util.TimeZone.getTimeZone("Africa/Lusaka") }.format(java.util.Date(it)) } ?: "—"
internal fun hoursLeft(ms: Any?): String { val h = (ms.n() - System.currentTimeMillis()) / 3_600_000; return if (h <= 0) "expired" else if (h < 48) "${h} h" else "${h / 24} days" }

internal val ORDER_STATUS = mapOf("RESERVED" to "Reserved", "PART_PAID" to "Part paid", "PAYMENT_OVERDUE" to "Payment overdue", "FUNDED" to "Paid · in escrow", "HANDOVER_STARTED" to "Handover",
    "ACCEPTED" to "Accepted", "COMPLETED" to "Completed", "DISPUTED" to "Under review", "REFUNDED" to "Refunded", "PARTLY_REFUNDED" to "Partly refunded", "CANCELLED" to "Cancelled", "EXPIRED" to "Expired")
internal fun statusTone(s: String) = when (s) { "COMPLETED" -> Tone.OK; "DISPUTED", "PAYMENT_OVERDUE" -> Tone.WARN; "REFUNDED", "CANCELLED", "EXPIRED" -> Tone.GREY; "FUNDED", "HANDOVER_STARTED", "ACCEPTED" -> Tone.FUND; else -> Tone.BRAND }
internal val PRICE_LABEL = mapOf("BELOW_MARKET" to "BELOW MARKET", "FAIR" to "FAIR PRICE", "ABOVE_MARKET" to "ABOVE MARKET")

/** Loads one callable and re-runs it when [key] changes. */
@Composable
internal fun rememberAuto(name: String, data: Map<String, Any?> = emptyMap(), key: Any? = Unit): Triple<Map<String, Any?>?, String?, () -> Unit> {
    val app = LocalAppState.current
    var out by remember { mutableStateOf<Map<String, Any?>?>(null) }
    var err by remember { mutableStateOf<String?>(null) }
    var tick by remember { mutableIntStateOf(0) }
    LaunchedEffect(name, key, tick) { err = null; runCatching { app.backend.auto(name, data).m() }.onSuccess { out = it }.onFailure { err = it.message ?: "Couldn't load. Check your connection." } }
    return Triple(out, err, { tick++ })
}

@Composable
internal fun Loading(err: String?, retry: () -> Unit) = Box(Modifier.fillMaxSize().padding(24.dp), contentAlignment = Alignment.Center) {
    if (err != null) Column(horizontalAlignment = Alignment.CenterHorizontally) { Text(err, color = Selo.Mute); Spacer(Modifier.height(12.dp)); OutlineButton("Try again") { retry() } }
    else CircularProgressIndicator(color = Selo.Red)
}

@Composable
internal fun AutoPage(title: String, sub: String? = null, onBack: () -> Unit, trailing: @Composable (() -> Unit)? = null, steps: Pair<Int, Int>? = null, content: @Composable ColumnScope.() -> Unit) =
    Column(Modifier.fillMaxSize().background(Selo.Surface)) {
        SeloHeader(title, sub, onBack = onBack, steps = steps, trailing = trailing)
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(14.dp), verticalArrangement = Arrangement.spacedBy(12.dp), content = content)
    }

/** Calls a callable with a busy flag, shows the server's message on failure, and runs [done] on success. */
internal class Act(private val app: selo.Nachipa01.ui.AppState, private val scope: kotlinx.coroutines.CoroutineScope) {
    var busy by mutableStateOf(false)
    fun run(name: String, data: Map<String, Any?>, ok: String? = null, done: (Map<String, Any?>) -> Unit = {}) {
        if (busy) return
        busy = true
        scope.launch {
            val res = runCatching { app.backend.auto(name, data).m() }
            busy = false  // cleared first so [done] may start the next call
            res.onSuccess { r -> ok?.let { app.ok(it) }; r["message"]?.s()?.takeIf { ok == null && it.isNotBlank() }?.let { app.info(it) }; done(r) }
                .onFailure { app.fail(it.message) }
        }
    }
}
@Composable internal fun rememberAct(): Act { val app = LocalAppState.current; val scope = rememberCoroutineScope(); return remember { Act(app, scope) } }

@Composable
internal fun CarImage(url: String?, modifier: Modifier, label: String? = null) = Box(modifier.clip(RoundedCornerShape(12.dp)).background(Color(0xFF2B2B3A)), contentAlignment = Alignment.Center) {
    if (!url.isNullOrBlank()) selo.Nachipa01.ui.components.ProductImage(url, label, Modifier.fillMaxSize()) { retry -> selo.Nachipa01.ui.components.PhotoFailed(retry, compact = true) }
    else Icon(Icons.Outlined.DirectionsCar, null, tint = Color.White.copy(alpha = .5f), modifier = Modifier.size(42.dp))
    if (label != null) Text(label, color = Color.White, fontSize = 10.sp, fontWeight = FontWeight.ExtraBold,
        modifier = Modifier.align(Alignment.TopStart).padding(8.dp).background(if (label.startsWith("AI")) Selo.Purple else Color.Black.copy(alpha = .55f), RoundedCornerShape(8.dp)).padding(horizontal = 6.dp, vertical = 2.dp))
}

/** A car card for lists (marketplace, saved, similar, dealer stock). */
@Composable
internal fun CarCard(c: Map<String, Any?>, onClick: () -> Unit, trailing: (@Composable () -> Unit)? = null) = SeloCard(Modifier.clickable(onClick = onClick), padding = 10.dp) {
    Row {
        CarImage(c["coverUrl"]?.s(), Modifier.size(width = 120.dp, height = 90.dp), if (c["coverEnhanced"] == true || c["enhanced"] == true) "AI-ENHANCED" else null)
        Spacer(Modifier.width(10.dp))
        Column(Modifier.weight(1f)) {
            Text(c["title"].s(), fontWeight = FontWeight.Bold, maxLines = 2)
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(money(c["priceMinor"], c["currency"]), color = Selo.Red, fontWeight = FontWeight.ExtraBold)
                if (c["discountPct"].n() > 0) { Spacer(Modifier.width(6.dp)); StatusChip("${c["discountPct"].n()}% off", Tone.BRAND) }
            }
            val meta = c["summary"]?.s()?.takeIf { it.isNotBlank() }?.let { listOf(c["specs"].m()["year"].s(), it, c["town"].s()) }
                ?: listOf(c["year"].s(), "%,d km".format(c["mileageKm"].n()), c["transmission"].s(), c["town"].s())
            Text(meta.filter { it.isNotBlank() }.joinToString(" · "), color = Selo.Mute, fontSize = 12.sp, maxLines = 2)
            @OptIn(ExperimentalLayoutApi::class)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalArrangement = Arrangement.spacedBy(4.dp), modifier = Modifier.padding(top = 4.dp)) {
                PRICE_LABEL[c["priceLabel"].s()]?.let { StatusChip(it, if (c["priceLabel"] == "ABOVE_MARKET") Tone.WARN else Tone.OK) }
                StatusChip(if (c["negotiable"] == true) "Negotiable" else "Fixed", Tone.GREY)
                if (c["dealerVerified"] == true || c["dealer"].m()["verified"] == true) StatusChip("Verified", Tone.INFO)
                if (c["status"] == "RESERVED") StatusChip("Reserved", Tone.WARN)
            }
        }
        trailing?.invoke()
    }
}

/** The three customer promises, shown on the marketplace, dealer home and protection centre. */
@Composable
internal fun Promises(forDealer: Boolean = false) = SeloCard {
    SectionLabel(if (forDealer) "Why sell cars on SeloNaChipa" else "Buy a car with confidence")
    val rows = listOf(
        Triple(Icons.Outlined.AutoAwesome, "AI-powered car adverts", "Dealers turn five ordinary photos into a professional advert in minutes — your original photos always stay visible."),
        Triple(Icons.Outlined.VerifiedUser, "Buy with confidence", "Verified dealers, clear specifications with their sources, and the Buyer Protection Centre at every step."),
        Triple(Icons.Outlined.Lock, "Negotiate and pay securely", "Make offers, pay in mobile money installments, and your money stays in Selo Escrow until you receive and accept the car."))
    rows.forEach { (icon, t, s) -> Row(Modifier.padding(vertical = 5.dp)) { Icon(icon, null, tint = Selo.Red, modifier = Modifier.size(20.dp)); Spacer(Modifier.width(10.dp)); Column { Text(t, fontWeight = FontWeight.Bold, fontSize = 14.sp); Sub(s) } } }
}

@Composable
internal fun ProtectionLink(text: String = "Buyer Protection Centre · how your purchase is protected") {
    val app = LocalAppState.current
    Row(Modifier.fillMaxWidth().background(Selo.TealTint, RoundedCornerShape(12.dp)).clickable { app.navRequest.value = "carProtection" }.padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(Icons.Outlined.Shield, null, tint = Selo.Teal); Spacer(Modifier.width(8.dp))
        Text(text, color = Color(0xFF0B5F58), fontWeight = FontWeight.Bold, fontSize = 13.sp, modifier = Modifier.weight(1f))
        Icon(Icons.Outlined.ChevronRight, null, tint = Selo.Teal)
    }
}

/* ------------------------------------------------------------------ Buyer Protection Centre */

private data class Guide(val key: String, val title: String, val icon: ImageVector, val points: List<String>)
private val GUIDES = listOf(
    Guide("A", "Dealer verification", Icons.Outlined.Verified, listOf(
        "A “Verified dealer” badge means SeloNaChipa checked the business: registration (PACRA in Zambia), the authorised representative's ID and the yard.",
        "Individual sellers show “Individual seller” after their ID is checked.",
        "Verification is about who is selling — it is NOT a check of any car's mechanical condition, mileage or history.",
        "Look for the badge on the car page and the dealer profile. Unverified sellers can't take escrow payments.")),
    Guide("B", "Advert transparency", Icons.Outlined.PhotoLibrary, listOf(
        "AI-enhanced photos only adjust light and colour. They never remove dents, scratches or defects.",
        "Always open “View original photos” — the dealer's unedited photos are kept and shown to you.",
        "Each specification shows where it came from: Document attached, Seller-declared, Independent inspection or Not provided.",
        "Missing information, or details that don't match the photos, are a reason to ask questions or book an inspection.")),
    Guide("C", "Inspection checklist", Icons.Outlined.Checklist, listOf("Use the interactive checklist below when you see the car.")),
    Guide("D", "Safe payment", Icons.Outlined.Payments, listOf(
        "Large amounts are paid as several mobile money payments, each no bigger than the per-payment limit (K10,000 in Zambia).",
        "Every payment has its own reference (e.g. SELO-VEH-VO…-3) and a receipt in the app. Only payments shown as “Confirmed” count.",
        "Pay ONLY through the Pay button in the SeloNaChipa app. Never send money to a dealer's personal number — those payments are not protected.",
        "Confirmed money is held in Selo Escrow. The dealer can't withdraw it until you accept the car.")),
    Guide("E", "Delivery and acceptance", Icons.Outlined.Key, listOf(
        "When you're with the car, the dealer starts the handover and you receive a 6-digit code (in the app and by SMS). The dealer never sees it.",
        "Inspect the car and its documents first. Accept it in the app only when you're satisfied.",
        "Give the code to the dealer only after you accept. The code releases the money from escrow.",
        "If something is wrong, tap “Report a problem” instead — the money stays locked.")),
    Guide("F", "Disputes and refunds", Icons.Outlined.Gavel, listOf(
        "Valid reasons: car not delivered, wrong vehicle, different from the advert, undisclosed damage, wrong mileage or specs, missing documents or accessories.",
        "Open a dispute from your order with a description and photos. The dealer can respond with their evidence.",
        "SeloNaChipa reviews both sides and decides: release to the dealer, partial refund, or full refund. Money never releases on a timer while a dispute is open.",
        "Refunds go back to the mobile money numbers you paid from. Track your case on the order screen.")),
)
private val CHECKLIST = listOf("Exterior: panels, paint, rust, glass, lights", "Interior: seats, dashboard warning lights, A/C, windows", "Engine: starts cold, no smoke, no leaks, no knocking",
    "Transmission: smooth gear changes, no slipping", "Tyres: tread depth, matching sizes, spare", "Brakes: straight stop, no noise, handbrake holds", "Electrical: lights, indicators, wipers, infotainment",
    "Mileage: odometer matches the advert", "Chassis/VIN matches the documents", "Registration book matches the plate", "Ownership: seller is the registered owner or authorised",
    "Accident history: ask, check panel gaps and repaint", "Service records: stamps, receipts", "Road fitness: valid certificate")

@Composable
fun BuyerProtectionScreen(onBack: () -> Unit) {
    var open by remember { mutableStateOf<String?>("A") }
    val checked = remember { mutableStateMapOf<Int, Boolean>() }
    AutoPage("Buyer Protection Centre", "How SeloNaChipa protects your car purchase", onBack) {
        Promises()
        GUIDES.forEach { g ->
            SeloCard(Modifier.clickable { open = if (open == g.key) null else g.key }) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(g.icon, null, tint = Selo.Red); Spacer(Modifier.width(10.dp)); Text("${g.key}. ${g.title}", fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
                    Icon(if (open == g.key) Icons.Outlined.ExpandLess else Icons.Outlined.ExpandMore, null, tint = Selo.Mute)
                }
                if (open == g.key) {
                    Spacer(Modifier.height(6.dp))
                    g.points.forEach { Text("• $it", fontSize = 13.sp, modifier = Modifier.padding(vertical = 3.dp)) }
                    if (g.key == "C") {
                        CHECKLIST.forEachIndexed { i, t -> CheckRow(checked[i] == true, { checked[i] = it }, t) }
                        Sub("${checked.values.count { it }} of ${CHECKLIST.size} checked. This list is for you; ticking it doesn't accept the car.")
                    }
                }
            }
        }
        NoteBox("Never pay outside the app if you want escrow protection. SeloNaChipa will never ask you to send money to a personal number.", Tone.WARN, Icons.Outlined.Warning)
    }
}
