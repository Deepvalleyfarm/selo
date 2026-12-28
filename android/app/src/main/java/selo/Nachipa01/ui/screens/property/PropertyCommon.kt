package selo.Nachipa01.ui.screens.property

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
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.theme.Selo

/*
 * Real estate screens read the re_* callables' answers as maps. The server does every calculation (fees, commission,
 * schedules, what's held, what each party may do next); the app only shows it and sends the user's choices.
 */
@Suppress("UNCHECKED_CAST") internal fun Any?.mp(): Map<String, Any?> = (this as? Map<String, Any?>) ?: emptyMap()
@Suppress("UNCHECKED_CAST") internal fun Any?.lm(): List<Map<String, Any?>> = (this as? List<*>)?.mapNotNull { it as? Map<String, Any?> } ?: emptyList()
internal fun Any?.ls(): List<String> = (this as? List<*>)?.map { it.toString() } ?: emptyList()
internal fun Any?.num(): Long = (this as? Number)?.toLong() ?: 0L
internal fun Any?.str(): String = this?.toString() ?: ""
/** Amount in minor units as text in the listing's currency (K for kwacha; otherwise the ISO code). */
internal fun amount(minor: Any?, cur: Any?): String { val v = minor.num() / 100.0; val c = cur?.toString() ?: "ZMW"; return if (c == "ZMW") "K%,.2f".format(v) else "$c %,.2f".format(v) }
internal fun dateText(ms: Any?): String = (ms as? Number)?.toLong()?.takeIf { it > 0 }?.let { java.text.SimpleDateFormat("d MMM yyyy", java.util.Locale.UK).format(java.util.Date(it)) } ?: "—"
internal fun dateTimeText(ms: Any?): String = (ms as? Number)?.toLong()?.takeIf { it > 0 }?.let { java.text.SimpleDateFormat("d MMM, HH:mm", java.util.Locale.UK).format(java.util.Date(it)) } ?: "—"
internal fun periodText(p: Any?) = when (p) { "MONTH" -> " / month"; "WEEK" -> " / week"; "DAY" -> " / day"; else -> "" }
internal fun priceLine(c: Map<String, Any?>) = c["priceText"].str() + periodText(c["pricePeriod"])

internal val TXN_LABEL = mapOf("AGREED" to "Agreed", "RESERVED" to "Reserved", "PART_PAID" to "Part paid", "FULLY_PAID" to "Fully paid · held", "COMPLETION_PENDING" to "Check completion",
    "BUYER_CONFIRMED" to "Release review", "RELEASE_ELIGIBLE" to "Release approval", "SETTLED" to "Settled", "DISPUTED" to "Under review", "CANCELLED" to "Cancelled", "REFUNDED" to "Refunded",
    "PARTLY_REFUNDED" to "Partly refunded", "ACTIVE_TENANCY" to "Tenancy active", "ENDED" to "Tenancy ended")
internal fun txnTone(s: String) = when (s) { "SETTLED", "ENDED", "ACTIVE_TENANCY" -> Tone.OK; "DISPUTED" -> Tone.WARN; "CANCELLED", "REFUNDED" -> Tone.GREY
    "FULLY_PAID", "COMPLETION_PENDING", "BUYER_CONFIRMED", "RELEASE_ELIGIBLE" -> Tone.FUND; else -> Tone.BRAND }
internal val LISTING_LABEL = mapOf("DRAFT" to "Draft", "PENDING_PAYMENT" to "Ready to submit", "PENDING_REVIEW" to "In review", "ACTIVE" to "Live", "UNDER_OFFER" to "Under offer", "RESERVED" to "Reserved",
    "SOLD" to "Sold", "RENTED" to "Rented", "PAUSED" to "Paused", "EXPIRED" to "Expired", "REJECTED" to "Changes needed", "SUSPENDED" to "Suspended", "ARCHIVED" to "Archived")
internal fun listingTone(s: String) = when (s) { "ACTIVE" -> Tone.OK; "PENDING_PAYMENT" -> Tone.INFO; "REJECTED", "SUSPENDED", "EXPIRED" -> Tone.WARN; "UNDER_OFFER", "RESERVED" -> Tone.FUND; "SOLD", "RENTED" -> Tone.INFO; else -> Tone.GREY }

/** Loads one re_* callable and re-runs it when [key] changes. */
@Composable
internal fun rememberRe(name: String, data: Map<String, Any?> = emptyMap(), key: Any? = Unit): Triple<Map<String, Any?>?, String?, () -> Unit> {
    val app = LocalAppState.current
    var out by remember(name) { mutableStateOf<Map<String, Any?>?>(null) }
    var err by remember { mutableStateOf<String?>(null) }
    var tick by remember { mutableIntStateOf(0) }
    LaunchedEffect(name, key, tick) { err = null; runCatching { app.backend.property(name, data).mp() }.onSuccess { out = it }.onFailure { err = it.message ?: "Couldn't load. Check your connection." } }
    return Triple(out, err, { tick++ })
}

/** Runs a callable with a busy flag; the server's message is shown on failure. */
internal class ReAct(private val app: selo.Nachipa01.ui.AppState, private val scope: kotlinx.coroutines.CoroutineScope) {
    var busy by mutableStateOf(false)
    fun run(name: String, data: Map<String, Any?>, ok: String? = null, done: (Map<String, Any?>) -> Unit = {}) {
        if (busy) return
        busy = true
        scope.launch {
            val res = runCatching { app.backend.property(name, data).mp() }
            busy = false
            res.onSuccess { r -> ok?.let { app.ok(it) } ?: r["message"]?.str()?.takeIf { it.isNotBlank() }?.let { app.info(it) }; done(r) }.onFailure { app.fail(it.message) }
        }
    }
}
@Composable internal fun rememberReAct(): ReAct { val app = LocalAppState.current; val scope = rememberCoroutineScope(); return remember { ReAct(app, scope) } }

@Composable
internal fun ReLoading(err: String?, retry: () -> Unit) = Box(Modifier.fillMaxWidth().padding(24.dp), contentAlignment = Alignment.Center) {
    if (err != null) Column(horizontalAlignment = Alignment.CenterHorizontally) { Text(err, color = Selo.Mute); Spacer(Modifier.height(12.dp)); OutlineButton("Try again") { retry() } }
    else CircularProgressIndicator(color = Selo.Red)
}

@Composable
internal fun RePage(title: String, sub: String? = null, onBack: () -> Unit, trailing: @Composable (() -> Unit)? = null, steps: Pair<Int, Int>? = null, content: @Composable ColumnScope.() -> Unit) =
    Column(Modifier.fillMaxSize().background(Selo.Surface)) {
        SeloHeader(title, sub, onBack = onBack, steps = steps, trailing = trailing)
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(14.dp), verticalArrangement = Arrangement.spacedBy(12.dp), content = content)
    }

@Composable
internal fun PropertyImage(url: String?, modifier: Modifier, label: String? = null) = Box(modifier.clip(RoundedCornerShape(12.dp)).background(Color(0xFF2E3A2F)), contentAlignment = Alignment.Center) {
    if (!url.isNullOrBlank()) selo.Nachipa01.ui.components.ProductImage(url, label ?: "Property photo", Modifier.fillMaxSize()) { retry -> selo.Nachipa01.ui.components.PhotoFailed(retry, compact = true) }
    else Icon(Icons.Outlined.HomeWork, null, tint = Color.White.copy(alpha = .5f), modifier = Modifier.size(42.dp))
    if (label != null) Text(label, color = Color.White, fontSize = 10.sp, fontWeight = FontWeight.ExtraBold,
        modifier = Modifier.align(Alignment.TopStart).padding(8.dp).background(Color.Black.copy(alpha = .55f), RoundedCornerShape(8.dp)).padding(horizontal = 6.dp, vertical = 2.dp))
}

/** The two separate trust signals: who the seller is, and whether this property's papers were reviewed. */
@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun TrustChips(c: Map<String, Any?>) = FlowRow(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
    if (c["seller"].mp().let { it["verified"] == true || it["badges"].mp()["verified"] == true }) StatusChip("Verified seller", Tone.INFO)
    if (c["docsReviewed"] == true) StatusChip("Documents reviewed", Tone.OK)
    if (c["pinned"] == true) StatusChip("Exact location", Tone.INFO)
    if (c["featured"] == true) StatusChip("Featured", Tone.BRAND)
    val st = c["status"].str(); if (st.isNotBlank() && st != "ACTIVE") StatusChip(LISTING_LABEL[st] ?: st, listingTone(st))
}

/** List card used by search, saved, compare picks, seller lists and similar properties. */
@Composable
internal fun PropertyCard(c: Map<String, Any?>, onClick: () -> Unit, trailing: (@Composable () -> Unit)? = null) = SeloCard(Modifier.clickable(onClick = onClick), padding = 10.dp) {
    Row {
        PropertyImage(c["coverUrl"]?.str(), Modifier.size(width = 116.dp, height = 92.dp), c["categoryLabel"]?.str())
        Spacer(Modifier.width(10.dp))
        Column(Modifier.weight(1f)) {
            Text(c["title"].str(), fontWeight = FontWeight.Bold, maxLines = 2)
            Text(priceLine(c), color = Selo.Red, fontWeight = FontWeight.ExtraBold)
            Text(listOf(c["summary"].str(), listOf(c["suburb"].str(), c["town"].str()).filter { it.isNotBlank() }.joinToString(", ")).filter { it.isNotBlank() }.joinToString(" · "),
                color = Selo.Mute, fontSize = 12.sp, maxLines = 2)
            (c["distanceKm"] as? Number)?.toDouble()?.let { km -> Text("📍 " + propertyDistanceText(km).removePrefix("This property is ").replace("from your current location", "from you"),
                fontWeight = FontWeight.Bold, fontSize = 12.sp) }
            Spacer(Modifier.height(4.dp)); TrustChips(c)
        }
        trailing?.invoke()
    }
}

/** A listing that isn't published yet and has no photos: buyers would see an empty box, so the seller is asked for them. */
internal fun needsPhotos(c: Map<String, Any?>) = c["photoCount"].num() == 0L && c["status"].str() in listOf("DRAFT", "PENDING_PAYMENT", "REJECTED")

/** Escrow progress: the eight steps of a protected transaction, with the current one highlighted. */
@Composable
internal fun EscrowSteps(steps: List<String>, status: String) {
    val at = when (status) { "AGREED" -> 1; "RESERVED", "PART_PAID" -> 2; "FULLY_PAID" -> 3; "COMPLETION_PENDING" -> 4; "BUYER_CONFIRMED" -> 5; "RELEASE_ELIGIBLE" -> 6; "SETTLED", "PARTLY_REFUNDED", "ENDED" -> 8; "ACTIVE_TENANCY" -> 7; else -> -1 }
    Column { steps.forEachIndexed { i, s ->
        val done = i < at; val now = i == at
        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(vertical = 3.dp)) {
            Box(Modifier.size(22.dp).clip(RoundedCornerShape(11.dp)).background(if (done) Selo.Green else if (now) Selo.Red else Selo.Line), contentAlignment = Alignment.Center) {
                if (done) Icon(Icons.Outlined.Check, null, tint = Color.White, modifier = Modifier.size(14.dp)) else Text("${i + 1}", color = if (now) Color.White else Selo.Mute, fontSize = 11.sp, fontWeight = FontWeight.Bold) }
            Spacer(Modifier.width(10.dp))
            Text(s, fontWeight = if (now) FontWeight.ExtraBold else FontWeight.Normal, color = if (done || now) Selo.Ink else Selo.Mute, fontSize = 13.sp)
        }
    } }
}

@Composable
internal fun SafetyBox(lines: List<String>) = NoteBox(lines.joinToString("\n") { "• $it" }, Tone.WARN, Icons.Outlined.Shield)

/** Pay-with-mobile-money row: number field plus the action button. */
@Composable
internal fun MsisdnPay(label: String, busy: Boolean, sub: String? = null, onPay: (String) -> Unit) {
    val app = LocalAppState.current
    var msisdn by remember { mutableStateOf(app.session.value?.msisdn ?: "") }
    SeloField("Mobile money number", msisdn, { msisdn = it }, keyboard = androidx.compose.ui.text.input.KeyboardType.Phone)
    PrimaryButton(label, loading = busy, sub = sub, enabled = msisdn.filter(Char::isDigit).length >= 9, whyDisabled = "Enter the mobile money number you're paying from.") { onPay(msisdn) }
}

/** Opens selo://property/... links from notifications and the seller's attention list. */
internal fun propertyRoute(link: String): String? {
    val l = link.removePrefix("selo://property").trimStart('/')
    return when {
        l.isBlank() -> "property"
        l.startsWith("deal/") -> "propertyDeal/${l.removePrefix("deal/")}"
        l.startsWith("txn/") -> "propertyDeal/${l.removePrefix("txn/")}"
        l.startsWith("offer/") -> "propertyOffer/${l.removePrefix("offer/")}"
        l.startsWith("listing/") -> "property/${l.removePrefix("listing/")}"  // detail; the owner sees Manage there
        l.startsWith("thread/") -> "propertyThread/${l.removePrefix("thread/")}"
        l == "seller" || l.startsWith("seller") -> "propertySeller/" + when { l.endsWith("viewings") -> "viewings"; l.endsWith("rentals") -> "rentals"; l.endsWith("offers") -> "offers"; else -> "home" }
        l == "mine" || l == "deals" -> "propertyMine"
        l == "search" || l == "map" -> "propertySearch"
        else -> "property/${l.substringBefore('/')}"
    }
}
