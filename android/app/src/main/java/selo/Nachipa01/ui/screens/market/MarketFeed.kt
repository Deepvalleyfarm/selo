package selo.Nachipa01.ui.screens.market

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.VerticalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.screens.property.Badge2
import selo.Nachipa01.ui.screens.property.RailButton
import selo.Nachipa01.ui.screens.property.ViewingSheet
import selo.Nachipa01.ui.screens.property.lm
import selo.Nachipa01.ui.screens.property.ls
import selo.Nachipa01.ui.screens.property.mp
import selo.Nachipa01.ui.screens.property.priceLine
import selo.Nachipa01.ui.screens.property.str
import selo.Nachipa01.ui.theme.Selo

/** Where each item opens, and where its call-to-action buttons go. */
internal fun marketDetailRoute(c: Map<String, Any?>) = if (c["type"] == "CAR") "car/${c["id"].str()}" else "property/${c["id"].str()}"
internal fun marketCtaRoute(c: Map<String, Any?>, cta: String): String? {
    val id = c["id"].str()
    return if (c["type"] == "CAR") when (cta) { "OFFER", "MESSAGE" -> "carThread/v:$id"; "BUY_NOW" -> "carQuote/$id"; else -> null }
    else when (cta) { "OFFER" -> "propertyOfferNew/$id"; "BUY_NOW" -> "propertyOfferNew/$id?buy=1"; "APPLY" -> "propertyApply/$id"; "MESSAGE" -> "propertyThreadNew/$id"; else -> null }
}
internal fun ctaLabel(c: Map<String, Any?>, cta: String) = when (cta) {
    "OFFER" -> "Make offer"; "BUY_NOW" -> "Buy now"; "APPLY" -> "Apply to rent"; "VIEWING" -> "Book viewing"; "MESSAGE" -> if (c["type"] == "CAR") "Message dealer" else "Message"; else -> cta }
/** The event type an action records for the ranking. */
private fun ctaEvent(cta: String) = when (cta) { "OFFER" -> "OFFER"; "BUY_NOW" -> "BUY"; "APPLY" -> "APPLY"; "VIEWING" -> "VIEWING"; else -> "MESSAGE" }

/**
 * Cars & Property: one full-screen vertical feed of listed cars, homes, land, commercial property and rentals, ranked for
 * each buyer by the discovery algorithm (market_feed). Swipe up for the next listing and sideways through its photos.
 * Every card has clear buttons (Make offer, Buy now, Book viewing or Apply to rent) and a side rail (Save, Share,
 * Message, Not interested, Details). What the buyer does is sent back in small batches so the feed learns.
 */
@Composable
fun MarketFeedScreen(open: (String) -> Unit, onBack: (() -> Unit)? = null, startSegment: String = "ALL", topInset: androidx.compose.ui.unit.Dp = 0.dp) {
    val app = LocalAppState.current
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var segment by rememberSaveable { mutableStateOf(startSegment) }
    val items = remember { mutableStateListOf<Map<String, Any?>>() }
    var segments by remember { mutableStateOf<List<Map<String, Any?>>>(emptyList()) }
    var more by remember { mutableStateOf(true) }
    var loading by remember { mutableStateOf(false) }
    var err by remember { mutableStateOf<String?>(null) }
    var closed by remember { mutableStateOf(false) }
    var note by remember { mutableStateOf<String?>(null) }
    var seed by remember { mutableStateOf("") }
    val saved = remember { mutableStateMapOf<String, Boolean>() }
    var viewingFor by remember { mutableStateOf<Map<String, Any?>?>(null) }
    var whyOpen by remember { mutableStateOf(false) }
    var snack by remember { mutableStateOf<String?>(null) }

    // ---- events, sent in small batches (and when leaving the feed)
    val pending = remember { mutableListOf<Map<String, Any?>>() }
    val signedIn = app.session.value != null
    fun flush() {
        if (pending.isEmpty() || !signedIn) { pending.clear(); return }
        val batch = pending.toList(); pending.clear()
        CoroutineScope(Dispatchers.IO).launch { runCatching { app.backend.market("market_event", mapOf("events" to batch)) } }
    }
    fun ev(c: Map<String, Any?>, type: String, dwellMs: Long = 0) { pending += mapOf("key" to c["key"].str(), "type" to type, "dwellMs" to dwellMs); if (pending.size >= 6) flush() }
    DisposableEffect(Unit) { onDispose { flush() } }

    suspend fun load(reset: Boolean) {
        if (loading || (!reset && !more)) return
        loading = true; err = null
        runCatching { app.backend.market("market_feed", mapOf("segment" to segment, "seed" to seed.ifBlank { null }, "countryCode" to app.session.value?.countryCode,
            "exclude" to (if (reset) emptyList() else items.map { it["key"].str() }))).mp() }
            .onSuccess { r ->
                if (reset) items.clear()
                closed = r["enabled"] == false; note = r["note"]?.str(); seed = r["seed"].str()
                if (r["segments"] != null) segments = r["segments"].lm()
                items.addAll(r["items"].lm().filter { n -> items.none { it["key"] == n["key"] } }); more = r["more"] == true
            }.onFailure { err = it.message ?: "Couldn't load cars and property." }
        loading = false
    }
    LaunchedEffect(segment) { more = true; load(reset = true) }
    val pager = rememberPagerState { items.size }
    // Dwell time per card: how long the buyer stayed decides whether the view counts as interest or a skip.
    var shownKey by remember { mutableStateOf<String?>(null) }
    var shownAt by remember { mutableLongStateOf(0L) }
    LaunchedEffect(pager.settledPage, items.size) {
        val c = items.getOrNull(pager.settledPage) ?: return@LaunchedEffect
        if (c["key"] == shownKey) return@LaunchedEffect
        items.firstOrNull { it["key"] == shownKey }?.let { prev -> ev(prev, "VIEW", System.currentTimeMillis() - shownAt) }
        shownKey = c["key"].str(); shownAt = System.currentTimeMillis()
        if (pager.settledPage >= items.size - 3) load(false)
    }

    Box(Modifier.fillMaxSize().background(Color.Black)) {
        when {
            closed -> Empty("Cars and property aren't open in your country yet", "We'll tell you when they launch.", onBack)
            items.isEmpty() && err != null -> Empty(err!!, null, onBack) { scope.launch { load(true) } }
            items.isEmpty() && loading -> CircularProgressIndicator(Modifier.align(Alignment.Center), color = Color.White)
            items.isEmpty() -> Empty("Nothing here yet", "Try another tab or check back soon.", onBack)
            else -> VerticalPager(pager, Modifier.fillMaxSize(), key = { items[it]["key"].str() }) { i ->
                val c = items[i]
                val key = c["key"].str()
                MarketCard(c, saved[key] ?: (c["saved"] == true), topInset,
                    onOpen = { ev(c, "DETAILS"); open(marketDetailRoute(c)) },
                    onSave = { on ->
                        saved[key] = on; ev(c, if (on) "SAVE" else "UNSAVE")
                        scope.launch { runCatching { if (c["type"] == "CAR") app.backend.auto("auto_save", mapOf("vehicleId" to c["id"], "on" to on)) else app.backend.property("re_save", mapOf("id" to c["id"], "on" to on)) } }
                    },
                    onShare = { ev(c, "SHARE"); share(ctx, c) },
                    onMessage = { ev(c, "MESSAGE"); marketCtaRoute(c, "MESSAGE")?.let(open) },
                    onHide = {
                        ev(c, "HIDE"); flush(); snack = "Got it. You'll see less like this."
                        val idx = items.indexOf(c); if (idx >= 0) items.removeAt(idx); if (items.size - idx < 3) scope.launch { load(false) }
                    },
                    onWhy = { whyOpen = true },
                    onCta = { cta -> ev(c, ctaEvent(cta)); flush(); if (cta == "VIEWING") viewingFor = c + mapOf("title" to c["title"]) else marketCtaRoute(c, cta)?.let(open) })
            }
        }
        // top: back, segment tabs (For you · Cars · Homes · Land · Commercial · To rent), search
        Column(Modifier.fillMaxWidth().statusBarsPadding().padding(top = topInset)) {
            Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                if (onBack != null) IconButton(onBack) { Icon(Icons.Outlined.ArrowBack, "Back", tint = Color.White) }
                Row(Modifier.weight(1f).horizontalScroll(rememberScrollState()).padding(vertical = 4.dp), horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                    (listOf(mapOf<String, Any?>("id" to "ALL", "label" to "For you")) + segments).forEach { s ->
                        val on = segment == s["id"]
                        Text(s["label"].str(), color = if (on) Color.White else Color.White.copy(alpha = .65f), fontWeight = if (on) FontWeight.ExtraBold else FontWeight.Medium, fontSize = 15.sp,
                            modifier = Modifier.clip(RoundedCornerShape(14.dp)).background(if (on) Color.White.copy(alpha = .18f) else Color.Transparent)
                                .clickable(onClickLabel = "Show ${s["label"]}") { flush(); segment = s["id"].str() }.padding(horizontal = 10.dp, vertical = 6.dp))
                    }
                }
                IconButton({ open(if (segment == "CAR") "cars" else "propertySearch") }) { Icon(Icons.Outlined.Search, "Search", tint = Color.White) }
            }
            note?.let { Text(it, color = Color.White, fontSize = 11.sp, modifier = Modifier.padding(horizontal = 12.dp).background(Color.Black.copy(.45f), RoundedCornerShape(8.dp)).padding(horizontal = 8.dp, vertical = 4.dp)) }
        }
        snack?.let { msg ->
            LaunchedEffect(msg) { kotlinx.coroutines.delay(2_500); snack = null }
            Text(msg, color = Color.White, modifier = Modifier.align(Alignment.Center).background(Selo.Ink, RoundedCornerShape(10.dp)).padding(horizontal = 14.dp, vertical = 10.dp))
        }
    }
    viewingFor?.let { c -> ViewingSheet(c, onDismiss = { viewingFor = null }) }
    if (whyOpen) WhyDialog(onClose = { whyOpen = false }, onReset = { whyOpen = false; scope.launch { runCatching { app.backend.market("market_profile", mapOf("reset" to true)) }; snack = "Your feed starts fresh."; load(true) } })
}

private fun share(ctx: android.content.Context, c: Map<String, Any?>) = runCatching {
    val link = if (c["type"] == "CAR") "selo://car/${c["id"].str()}" else "selo://property/${c["id"].str()}"
    val text = "${c["title"].str()} · ${priceLine(c)} · ${c["place"].str()}\nSee it on SeloNaChipa: $link"
    ctx.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text), "Share"))
}

@Composable
private fun Empty(title: String, sub: String?, onBack: (() -> Unit)?, retry: (() -> Unit)? = null) = Column(Modifier.fillMaxSize().padding(32.dp), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
    Icon(Icons.Outlined.TravelExplore, null, tint = Color.White.copy(alpha = .6f), modifier = Modifier.size(56.dp))
    Spacer(Modifier.height(12.dp)); Text(title, color = Color.White, fontWeight = FontWeight.Bold, fontSize = 17.sp)
    sub?.let { Text(it, color = Color.White.copy(alpha = .75f)) }
    Spacer(Modifier.height(16.dp))
    if (retry != null) PrimaryButton("Try again") { retry() } else if (onBack != null) OutlineButton("Back") { onBack() }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun MarketCard(c: Map<String, Any?>, saved: Boolean, topInset: androidx.compose.ui.unit.Dp, onOpen: () -> Unit, onSave: (Boolean) -> Unit, onShare: () -> Unit, onMessage: () -> Unit,
                        onHide: () -> Unit, onWhy: () -> Unit, onCta: (String) -> Unit) {
    val ctx = LocalContext.current
    val isCar = c["type"] == "CAR"
    val photos = c["photos"].ls()
    val pages = rememberPagerState { photos.size.coerceAtLeast(1) }
    Box(Modifier.fillMaxSize()) {
        HorizontalPager(pages, Modifier.fillMaxSize()) { p ->
            val url = photos.getOrNull(p)
            Box(Modifier.fillMaxSize().background(if (isCar) Color(0xFF1F2733) else Color(0xFF223024)).clickable(onClickLabel = "Open details", onClick = onOpen), contentAlignment = Alignment.Center) {
                if (url != null) selo.Nachipa01.ui.components.ProductImage(url, "${c["title"].str()} photo ${p + 1}", Modifier.fillMaxSize()) { retry -> selo.Nachipa01.ui.components.PhotoFailed(retry) }
                else Icon(if (isCar) Icons.Outlined.DirectionsCar else if (c["segment"] == "LAND") Icons.Outlined.Landscape else Icons.Outlined.HomeWork, null,
                    tint = Color.White.copy(alpha = .35f), modifier = Modifier.size(96.dp))
            }
        }
        Box(Modifier.fillMaxSize().background(Brush.verticalGradient(0f to Color.Black.copy(alpha = .5f), .2f to Color.Transparent, .5f to Color.Transparent, 1f to Color.Black.copy(alpha = .9f))))
        if (photos.size > 1) Row(Modifier.align(Alignment.TopCenter).statusBarsPadding().padding(top = topInset + 52.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            repeat(photos.size) { Box(Modifier.size(width = 18.dp, height = 3.dp).clip(RoundedCornerShape(2.dp)).background(if (it == pages.currentPage) Color.White else Color.White.copy(alpha = .4f))) } }
        Column(Modifier.align(Alignment.CenterEnd).padding(end = 10.dp, bottom = 140.dp), verticalArrangement = Arrangement.spacedBy(16.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            RailButton(if (saved) Icons.Outlined.Bookmark else Icons.Outlined.BookmarkBorder, if (saved) "Saved" else "Save") { onSave(!saved) }
            RailButton(Icons.Outlined.Share, "Share") { onShare() }
            RailButton(Icons.Outlined.ChatBubbleOutline, "Message") { onMessage() }
            c["videoUrl"]?.str()?.takeIf { it.isNotBlank() }?.let { v -> RailButton(Icons.Outlined.PlayCircle, "Video") { runCatching { ctx.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(Uri.parse(v), "video/*")) } } }
            RailButton(Icons.Outlined.VisibilityOff, "Not for me") { onHide() }
            RailButton(Icons.Outlined.Info, "Details") { onOpen() }
        }
        Column(Modifier.align(Alignment.BottomStart).fillMaxWidth().padding(start = 14.dp, end = 14.dp, bottom = 14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(c["segmentLabel"].str().uppercase(), color = Color.White, fontSize = 11.sp, fontWeight = FontWeight.ExtraBold,
                    modifier = Modifier.background(if (isCar) Selo.Teal else Selo.Red, RoundedCornerShape(6.dp)).padding(horizontal = 6.dp, vertical = 2.dp))
                if (c["featured"] == true) { Spacer(Modifier.width(6.dp)); Text("FEATURED", color = Color.White, fontSize = 11.sp, fontWeight = FontWeight.ExtraBold) }
            }
            Row(verticalAlignment = Alignment.Bottom) {
                Text(priceLine(c), color = Color.White, fontWeight = FontWeight.ExtraBold, fontSize = 26.sp)
                c["originalText"]?.str()?.takeIf { it.isNotBlank() }?.let { Spacer(Modifier.width(8.dp)); Text(it, color = Color.White.copy(.7f), fontSize = 14.sp,
                    textDecoration = androidx.compose.ui.text.style.TextDecoration.LineThrough) }
            }
            Text(c["title"].str(), color = Color.White, fontWeight = FontWeight.Bold, fontSize = 16.sp, maxLines = 2, modifier = Modifier.padding(end = 60.dp))
            Text(listOf(c["summary"].str(), c["place"].str()).filter { it.isNotBlank() }.joinToString(" · "), color = Color.White.copy(alpha = .85f), fontSize = 13.sp, maxLines = 2,
                modifier = Modifier.padding(end = 60.dp))
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(4.dp), modifier = Modifier.padding(end = 60.dp)) {
                c["badges"].ls().forEach { b -> Badge2(when { b.startsWith("Verified") -> Icons.Outlined.Verified; b.startsWith("Documents") -> Icons.Outlined.Description
                    b == "Featured" -> Icons.Outlined.Star; b.contains("price") || b.contains("market") -> Icons.Outlined.Insights; b.startsWith("AI") -> Icons.Outlined.AutoAwesome; else -> Icons.Outlined.Lock }, b) }
            }
            c["reason"]?.str()?.takeIf { it.isNotBlank() }?.let { r ->
                Row(Modifier.clip(RoundedCornerShape(8.dp)).clickable(onClickLabel = "Why am I seeing this?", onClick = onWhy).padding(vertical = 2.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Outlined.AutoAwesome, null, tint = Color.White.copy(.85f), modifier = Modifier.size(13.dp)); Spacer(Modifier.width(4.dp))
                    Text(r, color = Color.White.copy(.85f), fontSize = 12.sp) } }
            val cta = c["cta"].ls()
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth().padding(top = 4.dp)) {
                cta.forEach { k ->
                    val primary = k == "BUY_NOW" || k == "APPLY" || (k == "OFFER" && "BUY_NOW" !in cta) || (cta.size == 1)
                    Button({ onCta(k) }, Modifier.weight(1f).heightIn(min = 48.dp), shape = RoundedCornerShape(12.dp), contentPadding = PaddingValues(horizontal = 6.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = if (primary) Selo.Red else Color.White, contentColor = if (primary) Color.White else Selo.Ink)) {
                        Text(ctaLabel(c, k), fontWeight = FontWeight.Bold, fontSize = 14.sp, maxLines = 1) }
                }
            }
        }
    }
}

/** "Why am I seeing this?": what the feed has learnt, and a reset. */
@Composable
private fun WhyDialog(onClose: () -> Unit, onReset: () -> Unit) {
    val app = LocalAppState.current
    var p by remember { mutableStateOf<Map<String, Any?>?>(null) }
    LaunchedEffect(Unit) { p = runCatching { app.backend.market("market_profile").mp() }.getOrNull() ?: emptyMap() }
    AlertDialog(onDismissRequest = onClose, icon = { Icon(Icons.Outlined.AutoAwesome, null, tint = Selo.Red) }, title = { Text("Why you see these listings") },
        text = { Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
            val q = p
            if (q == null) CircularProgressIndicator() else {
                Text("Your feed is ranked from what you open, save, share, message and offer on, plus each listing's photos, verification and how new it is. " +
                    "Featured listings are labelled. Interests fade after about a month.", fontSize = 13.sp)
                if (q["segments"].ls().isNotEmpty()) KvRow("You look at", q["segments"].ls().joinToString(", "))
                if (q["places"].ls().isNotEmpty()) KvRow("Places", q["places"].ls().joinToString(", "))
                if (q["priceLevels"].ls().isNotEmpty()) KvRow("Price level", q["priceLevels"].ls().joinToString(", "))
                if (q["segments"].ls().isEmpty()) Text("Nothing learnt yet: you see popular, well-presented and new listings near you.", fontSize = 13.sp, color = Selo.Mute)
            }
        } },
        confirmButton = { TextButton(onClose) { Text("OK", color = Selo.Red) } },
        dismissButton = { TextButton(onReset) { Text("Start fresh") } })
}
