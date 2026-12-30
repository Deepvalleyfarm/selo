package selo.Nachipa01.ui.screens.property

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
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.theme.Selo

private const val DAY = 86_400_000L

private fun share(ctx: android.content.Context, c: Map<String, Any?>) = runCatching {
    val text = "${c["title"].str()} · ${priceLine(c)} · ${listOf(c["suburb"].str(), c["town"].str()).filter { it.isNotBlank() }.joinToString(", ")}\n" +
        "See it on SeloNaChipa: selo://property/${c["id"].str()}"
    ctx.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text), "Share property"))
}

/* ================================================================== swipe feed (one property per screen) */

/**
 * The property feed: full-screen, swipe up for the next property, swipe sideways through its photos. Every card has
 * clear actions: Make offer, Book viewing, Buy now (sale) or Apply to rent, plus Save, Share and Message on the side.
 */
@Composable
fun PropertyFeedScreen(onBack: () -> Unit, open: (String) -> Unit) {
    val app = LocalAppState.current
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val act = rememberReAct()
    var purpose by remember { mutableStateOf("SALE") }
    val items = remember { mutableStateListOf<Map<String, Any?>>() }
    var next by remember { mutableStateOf<Long?>(0L) }
    var err by remember { mutableStateOf<String?>(null) }
    var closed by remember { mutableStateOf(false) }
    var loading by remember { mutableStateOf(false) }
    val saved = remember { mutableStateMapOf<String, Boolean>() }
    var viewingFor by remember { mutableStateOf<Map<String, Any?>?>(null) }
    suspend fun load(reset: Boolean) {
        if (loading || (!reset && next == null)) return
        loading = true; err = null
        runCatching { app.backend.property("re_feed", mapOf("purpose" to purpose, "cursor" to (if (reset) 0 else next), "countryCode" to app.session.value?.countryCode)).mp() }
            .onSuccess { r -> if (reset) items.clear(); closed = r["enabled"] == false; items.addAll(r["items"].lm().filter { n -> items.none { it["id"] == n["id"] } }); next = (r["next"] as? Number)?.toLong() }
            .onFailure { err = it.message ?: "Couldn't load properties." }
        loading = false
    }
    LaunchedEffect(purpose) { next = 0L; load(reset = true) }
    val pager = rememberPagerState { items.size }
    LaunchedEffect(pager.settledPage, items.size) { if (items.isNotEmpty() && pager.settledPage >= items.size - 3) load(false) }

    Box(Modifier.fillMaxSize().background(Color.Black)) {
        when {
            closed -> EmptyFeed("Property isn't open in your country yet", "We'll tell you when it launches.", onBack)
            items.isEmpty() && err != null -> EmptyFeed(err!!, null, onBack) { scope.launch { load(true) } }
            items.isEmpty() && loading -> CircularProgressIndicator(Modifier.align(Alignment.Center), color = Color.White)
            items.isEmpty() -> EmptyFeed(if (purpose == "SALE") "No properties for sale here yet" else "No rentals here yet", "Try search or check back soon.", onBack)
            else -> VerticalPager(pager, Modifier.fillMaxSize(), key = { items[it]["id"].str() }) { i ->
                val c = items[i]
                val id = c["id"].str()
                FeedProperty(c, saved[id] ?: (c["saved"] == true),
                    onOpen = { open("property/$id") },
                    onSave = { on -> saved[id] = on; act.run("re_save", mapOf("id" to id, "on" to on)) {} },
                    onShare = { share(ctx, c) },
                    onMessage = { open("propertyThreadNew/$id") },
                    onCta = { cta -> when (cta) {
                        "OFFER" -> open("propertyOfferNew/$id")
                        "BUY_NOW" -> open("propertyOfferNew/$id?buy=1")
                        "APPLY" -> open("propertyApply/$id")
                        "VIEWING" -> viewingFor = c
                    } })
            }
        }
        // top bar: back, Buy / Rent, search, my property
        Row(Modifier.fillMaxWidth().statusBarsPadding().padding(horizontal = 8.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton(onBack) { Icon(Icons.Outlined.ArrowBack, "Back", tint = Color.White) }
            Spacer(Modifier.weight(1f))
            listOf("SALE" to "Buy", "RENT" to "Rent").forEach { (k, l) ->
                Text(l, color = if (purpose == k) Color.White else Color.White.copy(alpha = .6f), fontWeight = if (purpose == k) FontWeight.ExtraBold else FontWeight.Medium, fontSize = 17.sp,
                    modifier = Modifier.clip(RoundedCornerShape(14.dp)).clickable { purpose = k }.padding(horizontal = 12.dp, vertical = 6.dp))
            }
            Spacer(Modifier.weight(1f))
            IconButton({ open("propertySearch") }) { Icon(Icons.Outlined.Search, "Search and map", tint = Color.White) }
            IconButton({ open("propertyMine") }) { Icon(Icons.Outlined.Bookmarks, "My property", tint = Color.White) }
        }
    }
    viewingFor?.let { c -> ViewingSheet(c, onDismiss = { viewingFor = null }) }
}

@Composable
private fun EmptyFeed(title: String, sub: String?, onBack: () -> Unit, retry: (() -> Unit)? = null) = Column(Modifier.fillMaxSize().padding(32.dp), verticalArrangement = Arrangement.Center, horizontalAlignment = Alignment.CenterHorizontally) {
    Icon(Icons.Outlined.HomeWork, null, tint = Color.White.copy(alpha = .6f), modifier = Modifier.size(56.dp))
    Spacer(Modifier.height(12.dp)); Text(title, color = Color.White, fontWeight = FontWeight.Bold, fontSize = 17.sp)
    sub?.let { Text(it, color = Color.White.copy(alpha = .75f)) }
    Spacer(Modifier.height(16.dp))
    if (retry != null) PrimaryButton("Try again") { retry() } else OutlineButton("Back") { onBack() }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun FeedProperty(c: Map<String, Any?>, saved: Boolean, onOpen: () -> Unit, onSave: (Boolean) -> Unit, onShare: () -> Unit, onMessage: () -> Unit, onCta: (String) -> Unit) {
    val ctx = LocalContext.current
    val photos = c["photos"].ls().ifEmpty { listOfNotNull(c["coverUrl"]?.str()) }
    val pages = rememberPagerState { photos.size.coerceAtLeast(1) }
    Box(Modifier.fillMaxSize()) {
        HorizontalPager(pages, Modifier.fillMaxSize()) { p ->
            val url = photos.getOrNull(p)
            Box(Modifier.fillMaxSize().background(Color(0xFF223024)).clickable(onClickLabel = "Open details", onClick = onOpen), contentAlignment = Alignment.Center) {
                if (url != null) selo.Nachipa01.ui.components.ProductImage(url, "${c["title"].str()} photo ${p + 1}", Modifier.fillMaxSize()) { retry -> selo.Nachipa01.ui.components.PhotoFailed(retry) }
                else Icon(Icons.Outlined.HomeWork, null, tint = Color.White.copy(alpha = .35f), modifier = Modifier.size(96.dp))
            }
        }
        Box(Modifier.fillMaxSize().background(Brush.verticalGradient(0f to Color.Black.copy(alpha = .45f), .22f to Color.Transparent, .5f to Color.Transparent, 1f to Color.Black.copy(alpha = .88f))))
        if (photos.size > 1) Row(Modifier.align(Alignment.TopCenter).statusBarsPadding().padding(top = 58.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            repeat(photos.size) { Box(Modifier.size(width = 18.dp, height = 3.dp).clip(RoundedCornerShape(2.dp)).background(if (it == pages.currentPage) Color.White else Color.White.copy(alpha = .4f))) } }
        // side rail
        Column(Modifier.align(Alignment.CenterEnd).padding(end = 10.dp, bottom = 120.dp), verticalArrangement = Arrangement.spacedBy(18.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            RailButton(if (saved) Icons.Outlined.Bookmark else Icons.Outlined.BookmarkBorder, if (saved) "Saved" else "Save") { onSave(!saved) }
            RailButton(Icons.Outlined.Share, "Share") { onShare() }
            RailButton(Icons.Outlined.ChatBubbleOutline, "Message") { onMessage() }
            c["videoUrl"]?.str()?.takeIf { it.isNotBlank() }?.let { v -> RailButton(Icons.Outlined.PlayCircle, "Video") { runCatching { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(v)).setDataAndType(Uri.parse(v), "video/*")) } } }
            RailButton(Icons.Outlined.Info, "Details") { onOpen() }
        }
        // info + actions
        Column(Modifier.align(Alignment.BottomStart).fillMaxWidth().navigationBarsPadding().padding(start = 14.dp, end = 14.dp, bottom = 14.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(c["categoryLabel"].str().uppercase(), color = Color.White, fontSize = 11.sp, fontWeight = FontWeight.ExtraBold,
                    modifier = Modifier.background(Selo.Red, RoundedCornerShape(6.dp)).padding(horizontal = 6.dp, vertical = 2.dp))
                Spacer(Modifier.width(6.dp))
                Text(if (c["purpose"] == "RENT") "FOR RENT" else "FOR SALE", color = Color.White, fontSize = 11.sp, fontWeight = FontWeight.ExtraBold)
            }
            Text(priceLine(c), color = Color.White, fontWeight = FontWeight.ExtraBold, fontSize = 26.sp)
            Text(c["title"].str(), color = Color.White, fontWeight = FontWeight.Bold, fontSize = 16.sp, maxLines = 2, modifier = Modifier.padding(end = 56.dp))
            Text(listOf(c["summary"].str(), listOf(c["suburb"].str(), c["town"].str()).filter { it.isNotBlank() }.joinToString(", ")).filter { it.isNotBlank() }.joinToString(" · "),
                color = Color.White.copy(alpha = .85f), fontSize = 13.sp, modifier = Modifier.padding(end = 56.dp))
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                if (c["seller"].mp()["verified"] == true) Badge2(Icons.Outlined.Verified, "Verified seller")
                if (c["docsReviewed"] == true) Badge2(Icons.Outlined.Description, "Documents reviewed")
                if (c["featured"] == true) Badge2(Icons.Outlined.Star, "Featured")
                Badge2(Icons.Outlined.Lock, "Protected payment")
            }
            val cta = c["cta"].ls()
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.fillMaxWidth().padding(top = 4.dp)) {
                cta.forEach { k ->
                    val (label, primary) = when (k) { "OFFER" -> "Make offer" to (cta.size < 3); "BUY_NOW" -> "Buy now" to true; "APPLY" -> "Apply to rent" to true; else -> "Book viewing" to false }
                    Button({ onCta(k) }, Modifier.weight(1f).heightIn(min = 48.dp), shape = RoundedCornerShape(12.dp), contentPadding = PaddingValues(horizontal = 6.dp),
                        colors = ButtonDefaults.buttonColors(containerColor = if (primary) Selo.Red else Color.White, contentColor = if (primary) Color.White else Selo.Ink)) {
                        Text(label, fontWeight = FontWeight.ExtraBold, fontSize = 13.sp, maxLines = 1)
                    }
                }
            }
        }
    }
}

@Composable
internal fun RailButton(icon: ImageVector, label: String, onClick: () -> Unit) = Column(Modifier.clip(RoundedCornerShape(12.dp)).clickable(onClickLabel = label, onClick = onClick).padding(4.dp),
    horizontalAlignment = Alignment.CenterHorizontally) {
    Box(Modifier.size(44.dp).clip(RoundedCornerShape(22.dp)).background(Color.Black.copy(alpha = .35f)), contentAlignment = Alignment.Center) { Icon(icon, null, tint = Color.White, modifier = Modifier.size(24.dp)) }
    Text(label, color = Color.White, fontSize = 11.sp, fontWeight = FontWeight.Bold)
}

@Composable
internal fun Badge2(icon: ImageVector, label: String) = Row(Modifier.background(Color.White.copy(alpha = .18f), RoundedCornerShape(8.dp)).padding(horizontal = 6.dp, vertical = 3.dp), verticalAlignment = Alignment.CenterVertically) {
    Icon(icon, null, tint = Color.White, modifier = Modifier.size(13.dp)); Spacer(Modifier.width(3.dp)); Text(label, color = Color.White, fontSize = 11.sp, fontWeight = FontWeight.Bold)
}

/** Book a viewing: in person or video call, three suggested times (the seller confirms one or proposes another). */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun ViewingSheet(c: Map<String, Any?>, onDismiss: () -> Unit) {
    val act = rememberReAct()
    val base = remember { java.util.Calendar.getInstance().apply { set(java.util.Calendar.MINUTE, 0); set(java.util.Calendar.SECOND, 0); set(java.util.Calendar.MILLISECOND, 0) } }
    val slots = remember { listOf(1 to 10, 1 to 15, 2 to 10, 2 to 15, 3 to 11, 5 to 10).map { (d, h) -> (base.clone() as java.util.Calendar).apply { add(java.util.Calendar.DAY_OF_YEAR, d); set(java.util.Calendar.HOUR_OF_DAY, h) }.timeInMillis } }
    val picked = remember { mutableStateListOf<Long>() }
    var type by remember { mutableStateOf("IN_PERSON") }
    var note by remember { mutableStateOf("") }
    ModalBottomSheet(onDismiss, containerColor = Color.White) {
        Column(Modifier.padding(horizontal = 16.dp).padding(bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            H("Book a viewing", 17); Sub(c["title"].str())
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) { SeloChip("In person", type == "IN_PERSON") { type = "IN_PERSON" }; SeloChip("Video call", type == "VIDEO") { type = "VIDEO" } }
            SectionLabel("Pick up to three times that suit you")
            @OptIn(ExperimentalLayoutApi::class)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                slots.forEach { s -> SeloChip(java.text.SimpleDateFormat("EEE d MMM, HH:mm", java.util.Locale.UK).format(java.util.Date(s)), s in picked) { if (s in picked) picked.remove(s) else if (picked.size < 3) picked.add(s) } } }
            SeloField("Note for the seller (optional)", note, { note = it }, singleLine = false)
            NoteBox("The exact address is shared once the seller confirms. Never pay a “viewing fee” outside the app.", Tone.INFO)
            PrimaryButton("Request viewing", loading = act.busy, enabled = picked.isNotEmpty(), whyDisabled = "Pick at least one time.") {
                act.run("re_viewingRequest", mapOf("listingId" to c["id"], "slots" to picked.toList(), "type" to type, "note" to note), "Viewing requested. The seller will confirm a time.") { onDismiss() } }
        }
    }
}

/* ================================================================== search: list and map */

@Composable
fun PropertySearchScreen(onBack: () -> Unit, open: (String) -> Unit) {
    val app = LocalAppState.current
    val act = rememberReAct()
    var text by remember { mutableStateOf("") }
    var purpose by remember { mutableStateOf<String?>(null) }
    var category by remember { mutableStateOf<String?>(null) }
    var town by remember { mutableStateOf<String?>(null) }
    var minPrice by remember { mutableStateOf("") }
    var maxPrice by remember { mutableStateOf("") }
    var verifiedOnly by remember { mutableStateOf(false) }
    var pinnedOnly by remember { mutableStateOf(false) }
    var sort by remember { mutableStateOf("best") }
    var mapMode by remember { mutableStateOf(false) }
    var showFilters by remember { mutableStateOf(false) }
    var query by remember { mutableIntStateOf(0) }
    val picked = remember { mutableStateListOf<String>() }
    // The buyer's position is only asked for when it's used: nearest first, or exact pins with their distance.
    val needPos = sort == "nearest" || pinnedOnly
    val here = if (needPos) rememberBuyerPosition().value.first else null
    val hereKey = here?.let { "%.3f,%.3f".format(it.lat, it.lng) }
    val filters = buildMap<String, Any?> {
        purpose?.let { put("purpose", it) }; category?.let { put("category", it) }; town?.let { put("town", it) }
        minPrice.filter(Char::isDigit).toLongOrNull()?.let { put("priceMin", it * 100) }
        maxPrice.filter(Char::isDigit).toLongOrNull()?.let { put("priceMax", it * 100) }
        if (verifiedOnly) put("verifiedOnly", true); if (pinnedOnly) put("pinnedOnly", true)
    }
    val (r, err, retry) = rememberRe("re_search", mapOf("text" to text, "filters" to filters, "mode" to if (mapMode) "map" else "list", "sort" to sort,
        "from" to here?.let { mapOf("lat" to it.lat, "lng" to it.lng) }, "countryCode" to app.session.value?.countryCode), key = listOf(query, mapMode, sort, pinnedOnly, hereKey))
    val (loc, _, _) = rememberRe("re_locations", mapOf("countryCode" to app.session.value?.countryCode))
    val active = listOfNotNull(purpose, category, town, minPrice.ifBlank { null }, maxPrice.ifBlank { null }, if (verifiedOnly) "v" else null, if (pinnedOnly) "p" else null).size
    Column(Modifier.fillMaxSize().background(Selo.Surface)) {
        SeloHeader("Find property", r?.let { "${it["total"].num()} found" }, onBack = onBack, trailing = {
            IconButton({ mapMode = !mapMode }) { Icon(if (mapMode) Icons.Outlined.ViewList else Icons.Outlined.Map, if (mapMode) "List" else "Map", tint = Color.White) } })
        Column(Modifier.padding(horizontal = 14.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            SeloField("Try “3 bed house in Kabulonga under K2m”", text, { text = it }, trailing = Icons.Outlined.Search)
            Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                SeloChip(if (active > 0) "Filters ($active)" else "Filters", showFilters || active > 0) { showFilters = !showFilters }
                SeloChip("Exact pin · near me", pinnedOnly) { pinnedOnly = !pinnedOnly; if (pinnedOnly && sort == "best") sort = "nearest" }
                listOf("best" to "Best match", "nearest" to "Nearest", "price_asc" to "Price ↑", "price_desc" to "Price ↓", "newest" to "Newest").forEach { (k, l) -> SeloChip(l, sort == k) { sort = k } }
            }
            if (showFilters) SeloCard(padding = 10.dp) {
                Sub("Sale or rent")
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    SeloChip("For sale", purpose == "SALE") { purpose = if (purpose == "SALE") null else "SALE" }
                    SeloChip("To rent", purpose == "RENT") { purpose = if (purpose == "RENT") null else "RENT" }
                }
                Sub("Property type")
                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    loc?.get("vocab").mp()["categories"].lm().forEach { k -> SeloChip(k["label"].str(), category == k["id"]) { category = if (category == k["id"]) null else k["id"].str() } } }
                Sub("Location")
                Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    loc?.get("provinces").lm()?.flatMap { it["towns"].ls() }?.distinct()?.forEach { t -> SeloChip(t, town == t) { town = if (town == t) null else t } } }
                Sub("Price")
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    SeloField("Min price", minPrice, { minPrice = it.filter(Char::isDigit) }, Modifier.weight(1f), keyboard = KeyboardType.Number)
                    SeloField("Max price", maxPrice, { maxPrice = it.filter(Char::isDigit) }, Modifier.weight(1f), keyboard = KeyboardType.Number)
                }
                CheckRow(verifiedOnly, { verifiedOnly = it }, "Verified sellers only")
                CheckRow(pinnedOnly, { pinnedOnly = it }, "Exact map pin only (distance and directions)")
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlineButton("Clear", Modifier.weight(1f)) { purpose = null; category = null; town = null; minPrice = ""; maxPrice = ""; verifiedOnly = false; pinnedOnly = false; query++ }
                    PrimaryButton("Show results", Modifier.weight(1f)) { showFilters = false; query++ }
                }
            } else Button({ query++ }, Modifier.fillMaxWidth(), shape = RoundedCornerShape(12.dp), colors = ButtonDefaults.buttonColors(containerColor = Selo.Red)) { Text("Search", fontWeight = FontWeight.Bold) }
            if (needPos && here == null) Sub("Turn on location to sort by distance from you.")
        }
        Box(Modifier.fillMaxWidth().weight(1f)) {
            val list = r?.get("listings").lm().orEmpty()
            if (r == null) ReLoading(err, retry)
            else if (r["enabled"] == false) Box(Modifier.padding(14.dp)) { NoteBox("Property isn't open in your country yet.", Tone.INFO) }
            else if (mapMode) {
                val pins = list.mapNotNull { c -> val g = c["gps"].mp(); val la = (g["lat"] as? Number)?.toDouble(); val ln = (g["lng"] as? Number)?.toDouble()
                    if (la == null || ln == null) null else selo.Nachipa01.ui.maps.MapPin(c["id"].str(), com.google.android.gms.maps.model.LatLng(la, ln),
                        if (c["pinned"] == true) selo.Nachipa01.ui.maps.PinKind.STORE else selo.Nachipa01.ui.maps.PinKind.DONE, if (c["pinned"] == true) "⌂" else "~", priceLine(c)) }
                var sel by remember { mutableStateOf<Map<String, Any?>?>(null) }
                val scene = selo.Nachipa01.ui.maps.MapScene(pins = pins, clusterStores = true, camera = if (pins.isNotEmpty()) selo.Nachipa01.ui.maps.MapCamera.Fit(pins.map { it.at }, "re${query}${pins.size}") else null)
                selo.Nachipa01.ui.maps.SeloMap(scene, Modifier.fillMaxSize(), remember(list) { selo.Nachipa01.ui.maps.MapCallbacks(onPinClick = { p -> sel = list.firstOrNull { it["id"] == p.id } }) }) {
                    Column(Modifier.fillMaxSize().padding(14.dp)) { NoteBox("Map unavailable here — showing the list.", Tone.INFO); list.forEach { c -> PropertyCard(c, { open("property/${c["id"]}") }) } } }
                r["note"]?.str()?.takeIf { it.isNotBlank() }?.let { Text(it, fontSize = 12.sp, modifier = Modifier.align(Alignment.TopCenter).padding(8.dp).background(Color.White, RoundedCornerShape(8.dp)).padding(8.dp)) }
                sel?.let { c -> Box(Modifier.align(Alignment.BottomCenter).padding(12.dp)) { PropertyCard(c, { open("property/${c["id"]}") }) } }
            } else Column(Modifier.fillMaxSize().padding(horizontal = 14.dp).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                if (picked.size >= 2) PrimaryButton("Compare ${picked.size} properties") { open("propertyCompare/${picked.joinToString(",")}") }
                if (list.isEmpty()) NoteBox("Nothing matches yet. Save this search and we'll tell you when one is listed.", Tone.INFO)
                list.forEach { c -> PropertyCard(c, { open("property/${c["id"]}") }) {
                    Checkbox(c["id"].str() in picked, { on -> if (on && picked.size < 4) picked.add(c["id"].str()) else picked.remove(c["id"].str()) }, colors = CheckboxDefaults.colors(checkedColor = Selo.Red),
                        modifier = Modifier.semantics { contentDescription = "Add to compare" }) } }
                OutlineButton("Save this search · alert me") { act.run("re_alertSave", mapOf("name" to text.ifBlank { "My property search" }, "text" to text, "filters" to filters, "countryCode" to app.session.value?.countryCode), "Saved. We'll alert you to new matches.") }
                Spacer(Modifier.height(20.dp))
            }
        }
    }
}

/* ================================================================== detail */

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun PropertyDetailScreen(id: String, onBack: () -> Unit, open: (String) -> Unit) {
    val ctx = LocalContext.current
    val act = rememberReAct()
    var tick by remember { mutableIntStateOf(0) }
    val (r, err, retry) = rememberRe("re_listing", mapOf("id" to id), key = tick)
    var viewing by remember { mutableStateOf(false) }
    var report by remember { mutableStateOf(false) }
    var saved by remember(r) { mutableStateOf(r?.get("saved") == true) }
    RePage(r?.get("title")?.str() ?: "Property", r?.let { listOf(it["suburb"].str(), it["town"].str()).filter { s -> s.isNotBlank() }.joinToString(", ") }, onBack, trailing = {
        if (r != null) Row {
            IconButton({ saved = !saved; act.run("re_save", mapOf("id" to id, "on" to saved)) }) { Icon(if (saved) Icons.Outlined.Bookmark else Icons.Outlined.BookmarkBorder, if (saved) "Saved" else "Save", tint = Color.White) }
            IconButton({ share(ctx, r) }) { Icon(Icons.Outlined.Share, "Share", tint = Color.White) }
        } }) {
        if (r == null) { ReLoading(err, retry); return@RePage }
        val photos = r["media"].mp()["photos"].lm()
        val pages = rememberPagerState { photos.size.coerceAtLeast(1) }
        var openAt by remember { mutableStateOf<Int?>(null) }
        val media = remember(photos) { photos.mapNotNull { ph -> ph["url"]?.str()?.takeIf { it.isNotBlank() }?.let { selo.Nachipa01.ui.components.GalleryItem(it, label = ph["label"]?.str()) } } +
            listOfNotNull(r["media"].mp()["video"].mp()["url"]?.str()?.takeIf { it.isNotBlank() }?.let { selo.Nachipa01.ui.components.GalleryItem(it, isVideo = true, label = "Video") }) }
        HorizontalPager(pages, Modifier.fillMaxWidth().height(240.dp)) { p -> val ph = photos.getOrNull(p)
            PropertyImage(ph?.get("url")?.str(), Modifier.fillMaxSize().clickable(onClickLabel = "View full screen") { if (media.isNotEmpty()) openAt = p.coerceAtMost(media.lastIndex) }, ph?.get("label")?.str()) }
        openAt?.let { selo.Nachipa01.ui.components.MediaViewer(media, it, r["title"].str()) { openAt = null } }
        r["media"].mp()["video"].mp().takeIf { it.isNotEmpty() }?.let { v -> OutlineButton("▶ ${v["label"].str()}") { runCatching { ctx.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(Uri.parse(v["url"].str()), "video/*")) } } }
        // The seller's Selo AI Studio ad: apart from the genuine photos, with the server's label saying what it is.
        r["media"].mp()["promo"].mp()["url"]?.str()?.takeIf { it.isNotBlank() }?.let { url ->
            var playing by remember { mutableStateOf(false) }
            val label = r["media"].mp()["promo"].mp()["label"].str().ifBlank { "Made with Selo AI Studio from the listing photos" }
            OutlineButton("▶ Watch the seller's video ad", sub = label) { playing = true }
            if (playing) selo.Nachipa01.ui.components.MediaViewer(listOf(selo.Nachipa01.ui.components.GalleryItem(url, isVideo = true, label = "Video ad")), 0, r["title"].str()) { playing = false }
        }
        SeloCard {
            Text(priceLine(r), color = Selo.Red, fontWeight = FontWeight.ExtraBold, fontSize = 24.sp)
            Text(r["title"].str(), fontWeight = FontWeight.Bold, fontSize = 17.sp)
            Sub(listOf(r["categoryLabel"].str(), r["summary"].str()).filter { it.isNotBlank() }.joinToString(" · "))
            Spacer(Modifier.height(6.dp)); TrustChips(r)
            if (r["exactAddress"] != null) { Spacer(Modifier.height(6.dp)); Text("📍 ${r["exactAddress"].str()}", fontWeight = FontWeight.Bold) }
            else if (r["pinned"] != true) Sub("Approximate location shown. The exact address is shared after a viewing is confirmed.")
        }
        PropertyLocationCard(r, open)
        if (r["owner"] == true) { NoteBox("This is your listing.", Tone.INFO); PrimaryButton("Manage this listing") { open("propertySellerListing/$id") }; return@RePage }
        // what this buyer has in progress
        r["myTxn"].mp().takeIf { it.isNotEmpty() }?.let { t -> SeloCard(Modifier.clickable { open("propertyDeal/${t["id"]}") }) {
            Row(verticalAlignment = Alignment.CenterVertically) { Column(Modifier.weight(1f)) { Text("Your transaction ${t["number"].str()}", fontWeight = FontWeight.Bold); Sub("${t["receivedText"]} of ${t["priceText"]} paid") }
                StatusChip(TXN_LABEL[t["status"].str()] ?: t["status"].str(), txnTone(t["status"].str())) } } }
        r["myOffer"].mp().takeIf { it.isNotEmpty() }?.let { o -> SeloCard(Modifier.clickable { open("propertyOffer/${o["id"]}") }) {
            Text("Your offer: ${amount(o["amountMinor"], r["currency"])}", fontWeight = FontWeight.Bold); Sub("Status: ${o["status"].str().lowercase().replace('_', ' ')} · tap to open") } }
        r["myViewing"].mp().takeIf { it.isNotEmpty() }?.let { v -> NoteBox("Viewing ${v["status"].str().lowercase()} · ${dateTimeText(v["atMs"])}", Tone.INFO, Icons.Outlined.Event) }
        val cta = when { r["purpose"] == "RENT" -> listOf("VIEWING", "APPLY"); else -> listOfNotNull(if (r["acceptOffers"] == true) "OFFER" else null, "VIEWING", if (r["buyNow"] == true) "BUY_NOW" else null) }
        if (r["status"] == "ACTIVE" && r["myTxn"] == null) Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            cta.forEach { k -> val (l, primary) = when (k) { "OFFER" -> "Make offer" to true; "BUY_NOW" -> "Buy now" to false; "APPLY" -> "Apply to rent" to true; else -> "Book viewing" to false }
                if (primary) PrimaryButton(l, Modifier.weight(1f)) { act(k, r, open) { viewing = true } } else OutlineButton(l, Modifier.weight(1f)) { act(k, r, open) { viewing = true } } }
        }
        OutlineButton("Message the seller") { open("propertyThreadNew/$id") }
        if (r["paymentsEnabled"] == true) NoteBox("Protected payment: pay in instalments by mobile money. " + (r["escrowPartner"]?.str()?.let { "Money is held with $it under SeloNaChipa's escrow arrangement " } ?: "Money is held ") +
            "until you confirm completion.", Tone.OK, Icons.Outlined.Lock)
        else NoteBox("Payments through the app aren't switched on in this country yet. You can view, message and make offers.", Tone.INFO)
        // two separate trust checks
        val s = r["seller"].mp()
        SeloCard(Modifier.clickable { open("propertySellerPublic/${s["uid"]}") }) {
            SectionLabel("Seller")
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) { Text(s["name"].str(), fontWeight = FontWeight.Bold); Sub(listOf(s["kindLabels"].ls().joinToString(", "), s["town"].str()).filter { it.isNotBlank() }.joinToString(" · ")) }
                s["badges"].mp()["label"]?.str()?.takeIf { it.isNotBlank() }?.let { StatusChip(it, if (s["badges"].mp()["verified"] == true) Tone.INFO else Tone.GREY) }
            }
            Sub(listOfNotNull(s["rating"].mp().takeIf { it.isNotEmpty() }?.let { "★ ${it["avg"]} (${it["count"]})" }, "${s["completedDeals"].num()} completed deals", s["responseMins"]?.let { "replies in ~${it} min" }).joinToString(" · "))
            s["verificationNote"]?.str()?.let { Sub(it) }
        }
        val d = r["documents"].mp()
        SeloCard {
            SectionLabel("Property documents")
            Row(verticalAlignment = Alignment.CenterVertically) { Icon(if (d["reviewed"] == true) Icons.Outlined.TaskAlt else Icons.Outlined.HelpOutline, null, tint = if (d["reviewed"] == true) Selo.Green else Selo.Mute)
                Spacer(Modifier.width(8.dp)); Text(d["label"].str(), fontWeight = FontWeight.Bold) }
            Sub(d["detail"].str()); d["limitations"]?.str()?.let { Sub("Limits: $it") }
            listOfNotNull(r["interest"]?.str()?.let { "Seller's interest: $it" }, r["tenure"]?.str()?.let { "Tenure: $it" }).forEach { Sub(it) }
        }
        SeloCard { SectionLabel("Details"); r["specs"].lm().forEach { sp -> Row(Modifier.padding(vertical = 2.dp)) { Text(sp["label"].str(), color = Selo.Mute, modifier = Modifier.weight(1f), fontSize = 13.sp)
            Column(horizontalAlignment = Alignment.End) { Text(sp["value"].str(), fontWeight = FontWeight.Bold, fontSize = 13.sp)
                // Areas: the same size in m², acres and hectares.
                sp["breakdown"]?.str()?.takeIf { it.isNotBlank() }?.let { Text(it, color = Selo.Mute, fontSize = 11.sp) } } } }
            r["facilities"].ls().takeIf { it.isNotEmpty() }?.let { f -> Spacer(Modifier.height(6.dp)); FlowRow(horizontalArrangement = Arrangement.spacedBy(4.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) { f.forEach { StatusChip(it, Tone.GREY) } } }
            r["rent"].mp().takeIf { it.isNotEmpty() }?.let { rt -> Spacer(Modifier.height(6.dp))
                Sub(listOfNotNull("Deposit ${amount(rt["depositMinor"], r["currency"])}", rt["advanceMonths"]?.num()?.takeIf { it > 0 }?.let { "$it months in advance" }, rt["minMonths"]?.num()?.takeIf { it > 0 }?.let { "minimum $it months" }, rt["furnishing"]?.str()).joinToString(" · ")) }
        }
        SeloCard { SectionLabel("Description"); Text(r["description"].str(), fontSize = 14.sp); if (r["descriptionAiWritten"] == true) Sub("Drafted with AI from the seller's details and approved by the seller.") }
        r["services"].lm().takeIf { it.isNotEmpty() }?.let { sv -> SeloCard {
            SectionLabel("Professional services")
            sv.forEach { x -> Row(Modifier.padding(vertical = 3.dp)) { Column(Modifier.weight(1f)) { Text(x["label"].str(), fontWeight = FontWeight.Bold, fontSize = 14.sp); Sub(listOf(x["provider"].str(), if (x["payee"] == "THIRD_PARTY") "third party" else "seller").filter { it.isNotBlank() }.joinToString(" · ")) }
                Text(x["priceText"].str(), fontWeight = FontWeight.Bold) } }
            Sub(r["servicesNote"].str())
            if (r["paymentsEnabled"] == true) OutlineButton("Order services") { act.run("re_orderServices", mapOf("listingId" to id, "serviceIds" to sv.map { it["id"] })) { x -> x["txnId"]?.str()?.let { open("propertyDeal/$it") } } }
        } }
        SafetyBox(r["safety"].ls())
        r["similar"].lm().takeIf { it.isNotEmpty() }?.let { sim -> H("Similar properties"); sim.forEach { c -> PropertyCard(c, { open("property/${c["id"]}") }) } }
        TextButton({ report = true }) { Icon(Icons.Outlined.Flag, null, tint = Selo.Mute); Text(" Report this listing", color = Selo.Mute) }
    }
    if (viewing && r != null) ViewingSheet(r) { viewing = false; tick++ }
    if (report) ReportDialog(id) { report = false }
}

private fun act(k: String, r: Map<String, Any?>, open: (String) -> Unit, viewing: () -> Unit) = when (k) {
    "OFFER" -> open("propertyOfferNew/${r["id"]}"); "BUY_NOW" -> open("propertyOfferNew/${r["id"]}?buy=1"); "APPLY" -> open("propertyApply/${r["id"]}"); else -> viewing()
}

@Composable
private fun ReportDialog(id: String, onDismiss: () -> Unit) {
    val act = rememberReAct()
    val reasons = listOf("fake" to "Looks fake or a scam", "not_available" to "No longer available", "wrong_price" to "Wrong price or details", "duplicate" to "Duplicate listing", "pay_outside" to "Asked me to pay outside the app", "other" to "Something else")
    var reason by remember { mutableStateOf("fake") }
    var note by remember { mutableStateOf("") }
    AlertDialog(onDismiss, containerColor = Color.White, title = { Text("Report this listing") }, text = { Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
        reasons.forEach { (k, l) -> RadioCard(reason == k, l) { reason = k } }; SeloField("What happened? (optional)", note, { note = it }, singleLine = false) } },
        confirmButton = { TextButton({ act.run("re_report", mapOf("id" to id, "reason" to reason, "note" to note)) { onDismiss() } }) { Text("Send report", color = Selo.Red) } },
        dismissButton = { TextButton(onDismiss) { Text("Cancel") } })
}

/* ================================================================== make an offer / buy now */

@Composable
fun PropertyOfferNewScreen(listingId: String, buyNow: Boolean, onBack: () -> Unit, open: (String) -> Unit) {
    val act = rememberReAct()
    val (r, err, retry) = rememberRe("re_listing", mapOf("id" to listingId))
    var amountText by remember { mutableStateOf("") }
    var plan by remember { mutableStateOf("FULL") }
    var hours by remember { mutableIntStateOf(72) }
    var conditions by remember { mutableStateOf("") }
    LaunchedEffect(r) { r?.let { if (amountText.isBlank()) amountText = (it["priceMinor"].num() / 100).toString(); (it["offerHours"] as? List<*>)?.lastOrNull()?.let { h -> hours = (h as Number).toInt() } } }
    RePage(if (buyNow) "Buy now" else "Make an offer", r?.get("title")?.str(), onBack) {
        if (r == null) { ReLoading(err, retry); return@RePage }
        val cur = r["currency"]
        SeloCard { Sub("Asking price"); Text(r["priceText"].str(), fontWeight = FontWeight.ExtraBold, fontSize = 20.sp) }
        if (!buyNow) {
            SeloField("Your offer (${if (cur == "ZMW") "K" else cur})", amountText, { amountText = it.filter(Char::isDigit) }, keyboard = KeyboardType.Number)
            val ask = r["priceMinor"].num(); val mine = (amountText.toLongOrNull() ?: 0) * 100
            if (ask > 0 && mine in 1 until ask) Sub("${((ask - mine) * 100 / ask)}% below asking. Offers far below asking are refused automatically.")
            SectionLabel("Offer valid for")
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) { (r["offerHours"] as? List<*> ?: listOf(24, 48, 72)).map { (it as Number).toInt() }.forEach { h -> SeloChip("$h hours", hours == h) { hours = h } } }
            SeloField("Conditions (optional) e.g. subject to title search", conditions, { conditions = it }, singleLine = false)
        }
        SectionLabel("How you'll pay")
        RadioCard(plan == "FULL", "One payment", "Pay in full through the app (several mobile money payments if needed)") { plan = "FULL" }
        RadioCard(plan == "TWO", "Two parts · 50% / 50%", "Second part about a month later") { plan = "TWO" }
        RadioCard(plan == "FOUR", "Four parts · 20 / 30 / 30 / 20%", "First 20% reserves the property; the rest monthly") { plan = "FOUR" }
        NoteBox("Each payment goes into protected escrow, not to the seller. The seller is paid only when you give them your release code, after you've checked the property and documents and are satisfied.", Tone.OK, Icons.Outlined.Lock)
        if (buyNow && r["paymentsEnabled"] != true) NoteBox("Buy now needs in-app payments, which aren't switched on in this country yet. Make an offer instead.", Tone.WARN)
        if (buyNow) PrimaryButton("Buy at ${r["priceText"]}", loading = act.busy, enabled = r["paymentsEnabled"] == true) {
            act.run("re_buyNow", mapOf("listingId" to listingId, "plan" to plan)) { x -> x["txnId"]?.str()?.let { open("propertyDeal/$it") } } }
        else PrimaryButton("Send offer", loading = act.busy, enabled = (amountText.toLongOrNull() ?: 0) > 0, whyDisabled = "Enter your offer.") {
            act.run("re_offer", mapOf("listingId" to listingId, "amountMinor" to (amountText.toLong() * 100), "plan" to plan, "validityHours" to hours, "conditions" to conditions), "Offer sent.") { x -> x["id"]?.str()?.let { open("propertyOffer/$it") } } }
    }
}

/* ================================================================== an offer (buyer or seller) */

@Composable
fun PropertyOfferScreen(id: String, onBack: () -> Unit, open: (String) -> Unit) {
    val act = rememberReAct()
    var tick by remember { mutableIntStateOf(0) }
    val (r, err, retry) = rememberRe("re_offerGet", mapOf("id" to id), key = tick)
    var counter by remember { mutableStateOf("") }
    var showCounter by remember { mutableStateOf(false) }
    RePage("Offer", r?.get("offer").mp()["listingTitle"]?.str(), onBack) {
        if (r == null) { ReLoading(err, retry); return@RePage }
        val o = r["offer"].mp()
        val seller = o["sellerUid"] == LocalAppState.current.session.value?.uid
        SeloCard {
            Row(verticalAlignment = Alignment.CenterVertically) { Column(Modifier.weight(1f)) { Text(o["amountText"].str(), fontWeight = FontWeight.ExtraBold, fontSize = 24.sp, color = Selo.Red)
                Sub("Asking ${o["askingText"]} · ${o["belowAskingPct"].num()}% below") }
                StatusChip(o["status"].str().lowercase().replace('_', ' '), if (o["status"] == "OPEN") Tone.BRAND else Tone.GREY) }
            Sub("Payment plan: ${o["planText"]}"); o["conditions"]?.str()?.takeIf { it.isNotBlank() }?.let { Sub("Conditions: $it") }
            if (o["status"] == "OPEN") Sub("Expires ${dateTimeText(o["expiresAtMs"])} · round ${o["round"].num()} of 10")
        }
        SeloCard { SectionLabel("History"); o["history"].lm().forEach { h -> Sub("${dateTimeText(h["atMs"])} · ${h["by"].str().lowercase()} · ${h["action"].str().lowercase()}${h["amountText"]?.let { " $it" } ?: ""}${h["note"]?.str()?.takeIf { it.isNotBlank() }?.let { " — $it" } ?: ""}") } }
        if (o["status"] == "ACCEPTED") o["txnId"]?.str()?.let { t -> PrimaryButton("Open the transaction") { open("propertyDeal/$t") } }
        if (o["status"] == "OPEN" && o["myTurn"] == true) {
            PrimaryButton("Accept ${o["amountText"]}", loading = act.busy) { act.run("re_offerRespond", mapOf("id" to id, "action" to "accept"), "Accepted. The transaction has been created.") { x -> x["txnId"]?.str()?.let { open("propertyDeal/$it") } ?: run { tick++ } } }
            if (showCounter) { SeloField("Counter amount", counter, { counter = it.filter(Char::isDigit) }, keyboard = KeyboardType.Number)
                PrimaryButton("Send counter-offer", enabled = (counter.toLongOrNull() ?: 0) > 0, loading = act.busy) { act.run("re_offerRespond", mapOf("id" to id, "action" to "counter", "amountMinor" to counter.toLong() * 100), "Counter-offer sent.") { showCounter = false; tick++ } } }
            else OutlineButton("Counter-offer") { showCounter = true }
            OutlineButton("Decline") { act.run("re_offerRespond", mapOf("id" to id, "action" to "reject"), "Declined.") { tick++ } }
        } else if (o["status"] == "OPEN") { NoteBox("Waiting for the other side to respond.", Tone.INFO); if (!seller) OutlineButton("Withdraw my offer") { act.run("re_offerRespond", mapOf("id" to id, "action" to "withdraw"), "Withdrawn.") { tick++ } } }
        r["others"].lm().takeIf { it.isNotEmpty() }?.let { others -> H("Other open offers on this property"); others.forEach { x -> SeloCard(Modifier.clickable { open("propertyOffer/${x["id"]}") }) { Text(x["amountText"].str(), fontWeight = FontWeight.Bold); Sub("${x["buyerName"].str()} · ${x["planText"]}") } } }
    }
}

/* ================================================================== the transaction: agreement, payments, escrow, completion */

@Composable
fun PropertyDealScreen(id: String, onBack: () -> Unit, open: (String) -> Unit) {
    val act = rememberReAct()
    var tick by remember { mutableIntStateOf(0) }
    val (r, err, retry) = rememberRe("re_txn", mapOf("txnId" to id), key = tick)
    var payAmount by remember { mutableStateOf("") }
    var payPurpose by remember { mutableStateOf("PROPERTY") }
    var disputeOpen by remember { mutableStateOf(false) }
    val checks = remember { mutableStateListOf<String>() }
    var deduction by remember { mutableStateOf("") }; var deductionWhy by remember { mutableStateOf("") }
    var stars by remember { mutableIntStateOf(5) }; var review by remember { mutableStateOf("") }
    RePage(r?.get("txn").mp()["title"]?.str() ?: "Transaction", r?.get("txn").mp()["number"]?.str(), onBack, trailing = { IconButton({ tick++ }) { Icon(Icons.Outlined.Refresh, "Refresh", tint = Color.White) } }) {
        if (r == null) { ReLoading(err, retry); return@RePage }
        val t = r["txn"].mp(); val raw = t["raw"].mp(); val st = t["status"].str(); val me = t["me"].str()
        val actions = r["actions"].ls()
        SeloCard {
            Row(verticalAlignment = Alignment.CenterVertically) { Column(Modifier.weight(1f)) { Text(t["priceText"].str(), fontWeight = FontWeight.ExtraBold, fontSize = 22.sp); Sub("${t["receivedText"]} paid · ${t["balanceText"]} to go") }
                StatusChip(TXN_LABEL[st] ?: st, txnTone(st)) }
            LinearProgressIndicator({ t["pct"].num() / 100f }, Modifier.fillMaxWidth().padding(vertical = 8.dp), color = Selo.Green, trackColor = Selo.Line)
            Text(t["help"].str(), fontSize = 13.sp)
            raw["reservation"].mp()["untilMs"]?.let { if (st in listOf("RESERVED", "PART_PAID")) Sub("Reserved for you until ${dateText(it)}") }
        }
        val held = r["held"].mp()
        NoteBox("${held["text"]} held. ${held["with"]}. Nothing is released to the seller until completion is confirmed and SeloNaChipa approves the release.", Tone.OK, Icons.Outlined.Lock)
        t["hold"]?.let { NoteBox("On hold by SeloNaChipa: $it", Tone.WARN) }
        SeloCard { SectionLabel("Escrow progress"); EscrowSteps(r["escrowSteps"].ls(), st) }
        // agreement
        r["agreement"].mp().takeIf { it.isNotEmpty() }?.let { ag -> SeloCard {
            SectionLabel("Agreement v${ag["version"].num()}"); ag["lines"].ls().forEach { Text("• $it", fontSize = 13.sp) }
            if ("AGREE" in actions) { Spacer(Modifier.height(8.dp)); PrimaryButton("I agree to these terms", loading = act.busy) { act.run("re_agree", mapOf("txnId" to id, "accept" to true), "Agreed. You can now pay.") { tick++ } } }
            else if (ag["buyerAgreedAtMs"] != null || raw["buyerAgreedAtMs"] != null) Sub("Agreed by the buyer ${dateText(raw["buyerAgreedAtMs"] ?: ag["buyerAgreedAtMs"])}")
        } }
        // schedule
        r["schedule"].mp().takeIf { it.isNotEmpty() }?.let { s -> SeloCard {
            SectionLabel("Payment schedule")
            s["schedule"].lm().forEach { p -> Row(Modifier.padding(vertical = 3.dp), verticalAlignment = Alignment.CenterVertically) {
                Text("${p["seq"].num()}. ${p["pct"].num()}%", fontWeight = FontWeight.Bold, modifier = Modifier.width(64.dp))
                Column(Modifier.weight(1f)) { Text(p["amountText"].str(), fontSize = 14.sp); Sub("due ${dateText(p["dueAtMs"])} · paid ${p["paidText"]}") }
                StatusChip(p["status"].str().lowercase(), when (p["status"]) { "PAID" -> Tone.OK; "OVERDUE" -> Tone.WARN; "DUE" -> Tone.BRAND; else -> Tone.GREY }) } }
            Sub("Balance ${s["balanceText"]}")
        } }
        // pay
        if (me == "BUYER" && listOf("PAY", "PAY_SERVICES", "PAY_RENT").any { it in actions }) SeloCard {
            SectionLabel("Pay by mobile money")
            if (r["paymentsEnabled"] != true) NoteBox("In-app payments aren't switched on in this country yet.", Tone.WARN)
            else {
                Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                    if ("PAY" in actions) SeloChip("Property", payPurpose == "PROPERTY") { payPurpose = "PROPERTY" }
                    if ("PAY_SERVICES" in actions) SeloChip("Services", payPurpose == "SERVICES") { payPurpose = "SERVICES" }
                    if ("PAY_RENT" in actions) SeloChip("Rent", payPurpose == "RENT") { payPurpose = "RENT" }
                }
                SeloField("Amount (leave empty for the next due amount)", payAmount, { payAmount = it.filter(Char::isDigit) }, keyboard = KeyboardType.Number)
                Sub("Large amounts are paid as several payments, each within your mobile money limit. Each has its own reference and receipt.")
                MsisdnPay("Pay now", act.busy) { msisdn -> act.run("re_pay", buildMap { put("txnId", id); put("msisdn", msisdn); put("purpose", payPurpose); payAmount.toLongOrNull()?.let { put("amountMinor", it * 100) } }) { payAmount = ""; tick++ } }
            }
        }
        // completion
        if ("MARK_COMPLETE" in actions) SeloCard {
            SectionLabel("Complete the transfer"); Sub("Tick what you've done. The buyer then checks and confirms.")
            r["checklists"].mp()["seller"].ls().forEach { c -> CheckRow(c in checks, { if (it) checks.add(c) else checks.remove(c) }, c) }
            PrimaryButton("Mark as complete and request payment", loading = act.busy, enabled = checks.size >= 3, whyDisabled = "Tick at least three items.") {
                act.run("re_sellerComplete", mapOf("txnId" to id, "items" to checks.toList()), "The buyer has been sent a release code. Ask for it once they've checked the property.") { tick++ } }
        }
        // Sales: the buyer checks the property; if satisfied they give the seller the release code, which releases the money.
        if ("ENTER_RELEASE_CODE" in actions) SeloCard {
            var relCode by remember(id) { mutableStateOf("") }
            SectionLabel("Get paid: enter the buyer's release code")
            Sub("We sent the buyer a 6-digit release code by SMS. When they've checked the property and documents and are satisfied, they give you the code. Enter it here and the money is released from escrow to your Selo Ledger at once.")
            SeloField("Buyer's release code", relCode, { relCode = it.filter(Char::isDigit).take(6) }, keyboard = KeyboardType.Number)
            PrimaryButton("Release payment", loading = act.busy, enabled = relCode.length == 6, whyDisabled = "Enter the 6-digit code from the buyer.") {
                act.run("re_releaseWithCode", mapOf("txnId" to id, "code" to relCode), "Payment released to your Selo Ledger.") { relCode = ""; tick++ } }
            OutlineButton("Send code to buyer again") { act.run("re_requestReleaseCode", mapOf("txnId" to id), "A new release code was sent to the buyer.") { tick++ } }
        }
        if ("CONFIRM_COMPLETE" in actions) SeloCard {
            SectionLabel("Confirm completion"); Sub(if (t["kind"].str() == "SALE") "We've sent you a release code by SMS. Check the property and documents. Only if you're satisfied, give the code to the seller: it releases your money to them. If anything is wrong, report a problem instead — the money stays held." else "Only confirm when you have what you paid for. If anything is wrong, report a problem instead — the money stays held.")
            r["checklists"].mp()["buyer"].ls().forEach { c -> CheckRow(c in checks, { if (it) checks.add(c) else checks.remove(c) }, c) }
            PrimaryButton("Confirm completion", loading = act.busy, enabled = checks.size == r["checklists"].mp()["buyer"].ls().size, whyDisabled = "Tick each item.") {
                act.run("re_confirmComplete", mapOf("txnId" to id, "confirm" to true, "checks" to checks.toList()), "Confirmed. SeloNaChipa now reviews the release.") { tick++ } }
        }
        if ("CONFIRM_MOVE_IN" in actions) PrimaryButton("I've moved in — release the rent to the landlord", loading = act.busy) { act.run("re_moveIn", mapOf("txnId" to id, "confirm" to true), "Move-in confirmed. Your deposit stays held.") { tick++ } }
        if ("PROPOSE_DEPOSIT_RETURN" in actions) SeloCard {
            SectionLabel("End the tenancy · deposit return"); Sub("Deposit held: ${amount(raw["depositHeldMinor"], t["currency"])}")
            SeloField("Deductions (0 if none)", deduction, { deduction = it.filter(Char::isDigit) }, keyboard = KeyboardType.Number)
            SeloField("Reason for any deduction", deductionWhy, { deductionWhy = it })
            PrimaryButton("Propose deposit return", loading = act.busy) { act.run("re_tenancyEnd", mapOf("txnId" to id, "action" to "propose", "deductionsMinor" to (deduction.toLongOrNull() ?: 0) * 100, "reason" to deductionWhy), "Sent to the tenant.") { tick++ } }
        }
        if ("ACCEPT_DEPOSIT_RETURN" in actions) raw["depositProposal"].mp().let { p -> SeloCard {
            SectionLabel("Deposit return proposed"); Sub("Deductions ${amount(p["deductionsMinor"], t["currency"])}${p["reason"]?.str()?.let { " — $it" } ?: ""}")
            PrimaryButton("Accept and end the tenancy", loading = act.busy) { act.run("re_tenancyEnd", mapOf("txnId" to id, "action" to "accept"), "Tenancy ended. The deposit is refunded to you.") { tick++ } }
            OutlineButton("I don't agree — report a problem") { disputeOpen = true } } }
        r["releaseBlockers"].ls().takeIf { it.isNotEmpty() && st !in listOf("SETTLED", "CANCELLED", "REFUNDED") }?.let { b -> SeloCard { SectionLabel("Before release"); b.forEach { Sub("• $it") } } }
        r["dispute"].mp().takeIf { it.isNotEmpty() }?.let { d -> SeloCard { SectionLabel("Problem report"); Text(d["reasonLabel"]?.str() ?: d["reason"].str(), fontWeight = FontWeight.Bold); Sub(d["detail"].str()); Sub("Status: ${d["status"].str().lowercase()}") } }
        if ("REVIEW" in actions && raw["reviewed"] != true) SeloCard {
            SectionLabel("Rate the seller"); Row { (1..5).forEach { n -> IconButton({ stars = n }) { Icon(if (n <= stars) Icons.Outlined.Star else Icons.Outlined.StarBorder, "$n stars", tint = Selo.Red) } } }
            SeloField("Your review (optional)", review, { review = it }, singleLine = false)
            PrimaryButton("Post review", loading = act.busy) { act.run("re_review", mapOf("txnId" to id, "stars" to stars, "text" to review), "Thanks for your review.") { tick++ } }
        }
        if ("REPORT_PROBLEM" in actions) OutlineButton("Report a problem · freeze the money") { disputeOpen = true }
        if ("CANCEL" in actions) TextButton({ act.run("re_cancel", mapOf("txnId" to id), "Cancelled. Any refund goes back to the numbers you paid from.") { tick++ } }) { Text("Cancel this transaction", color = Selo.Mute) }
        // payments and timeline
        r["payments"].lm().takeIf { it.isNotEmpty() }?.let { ps -> SeloCard { SectionLabel("Payments"); ps.forEach { p -> Row(Modifier.padding(vertical = 3.dp)) {
            Column(Modifier.weight(1f)) { Text(p["amountText"].str(), fontWeight = FontWeight.Bold, fontSize = 14.sp); Sub("${p["ref"]} · ${p["purpose"].str().lowercase()} · ${dateTimeText(p["createdAtMs"])}") }
            StatusChip(p["status"].str().lowercase().replace('_', ' '), when (p["status"]) { "CONFIRMED" -> Tone.OK; "FAILED" -> Tone.WARN; "PENDING" -> Tone.INFO; else -> Tone.GREY }) } }
            Sub("Only payments shown as confirmed count.") } }
        r["timeline"].lm().takeIf { it.isNotEmpty() }?.let { tl -> SeloCard { SectionLabel("Timeline"); tl.forEach { e -> Sub("${dateTimeText(e["atMs"])} · ${e["event"].str().lowercase().replace('_', ' ')} · ${e["by"]}") } } }
        TextButton({ open("property/${t["listingId"]}") }) { Text("View the property", color = Selo.Red) }
    }
    if (disputeOpen && r != null) DisputeDialog(id, r["disputeReasons"].lm()) { disputeOpen = false; tick++ }
}

@Composable
private fun DisputeDialog(txnId: String, reasons: List<Map<String, Any?>>, onDone: () -> Unit) {
    val act = rememberReAct()
    var reason by remember { mutableStateOf(reasons.firstOrNull()?.get("id")?.str() ?: "other") }
    var detail by remember { mutableStateOf("") }
    AlertDialog(onDone, containerColor = Color.White, title = { Text("Report a problem") }, text = { Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        Sub("Reporting freezes the money held for this transaction. Both sides can add their evidence; SeloNaChipa reviews and decides.")
        reasons.forEach { x -> RadioCard(reason == x["id"], x["label"].str()) { reason = x["id"].str() } }
        SeloField("Describe the problem", detail, { detail = it }, singleLine = false) } },
        confirmButton = { TextButton({ act.run("re_dispute", mapOf("txnId" to txnId, "reason" to reason, "detail" to detail), "Reported. The money is frozen while we review.") { onDone() } }, enabled = detail.length >= 10) { Text("Report", color = Selo.Red) } },
        dismissButton = { TextButton(onDone) { Text("Cancel") } })
}

/* ================================================================== rental application */

@Composable
fun PropertyApplyScreen(listingId: String, onBack: () -> Unit, open: (String) -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    val act = rememberReAct()
    val (r, err, retry) = rememberRe("re_listing", mapOf("id" to listingId))
    var months by remember { mutableStateOf("12") }; var employment by remember { mutableStateOf("") }; var occupants by remember { mutableStateOf("1") }
    var references by remember { mutableStateOf("") }; var note by remember { mutableStateOf("") }; var consent by remember { mutableStateOf(false) }
    val docs = remember { mutableStateListOf<String>() }; var uploading by remember { mutableStateOf(false) }
    val pick = rememberPhotoSource("Supporting document") { uri -> uploading = true; scope.launch { runCatching { app.backend.uploadPrivate("kyc", uri) }.onSuccess { docs.add(it) }.onFailure { app.fail(it.message) }; uploading = false } }
    RePage("Apply to rent", r?.get("title")?.str(), onBack) {
        if (r == null) { ReLoading(err, retry); return@RePage }
        SeloCard { Text(priceLine(r), fontWeight = FontWeight.ExtraBold, fontSize = 20.sp); r["rent"].mp().let { rt -> Sub("Deposit ${amount(rt["depositMinor"], r["currency"])}${rt["minMonths"]?.num()?.takeIf { it > 0 }?.let { " · minimum $it months" } ?: ""}") } }
        SeloField("Lease length (months)", months, { months = it.filter(Char::isDigit) }, keyboard = KeyboardType.Number)
        SeloField("People living there", occupants, { occupants = it.filter(Char::isDigit) }, keyboard = KeyboardType.Number)
        SeloField("Work or income (e.g. Teacher, Ministry of Education)", employment, { employment = it })
        SeloField("References (optional)", references, { references = it }, singleLine = false)
        SeloField("Message to the landlord (optional)", note, { note = it }, singleLine = false)
        DocTile(if (uploading) "Uploading…" else "Add a supporting document (payslip, ID) · ${docs.size} added", docs.isNotEmpty(), Modifier.fillMaxWidth()) { pick() }
        CheckRow(consent, { consent = it }, "I agree that the landlord may see this application and the documents I attach to decide on my tenancy, and that SeloNaChipa keeps them for this purpose.")
        NoteBox("If you're approved, the first rent and deposit are paid into protected escrow. Rent goes to the landlord when you confirm move-in; the deposit stays held until the tenancy ends.", Tone.OK, Icons.Outlined.Lock)
        PrimaryButton("Send application", loading = act.busy || uploading, enabled = consent, whyDisabled = "Tick the consent box.") {
            act.run("re_apply", mapOf("listingId" to listingId, "months" to (months.toIntOrNull() ?: 12), "occupants" to (occupants.toIntOrNull() ?: 1), "employment" to employment, "references" to references, "note" to note,
                "docPaths" to docs.toList(), "consent" to true), "Application sent. The landlord will reply in the app.") { open("propertyMine") } }
    }
}

/* ================================================================== compare */

@Composable
fun PropertyCompareScreen(ids: String, onBack: () -> Unit, open: (String) -> Unit) {
    val (r, err, retry) = rememberRe("re_compare", mapOf("ids" to ids.split(',').filter { it.isNotBlank() }))
    RePage("Compare", null, onBack) {
        if (r == null) { ReLoading(err, retry); return@RePage }
        r["properties"].lm().forEach { c -> PropertyCard(c, { open("property/${c["id"]}") }) }
        r["table"].lm().takeIf { it.isNotEmpty() }?.let { rows -> SeloCard { rows.forEach { row -> Text(row["label"].str(), fontWeight = FontWeight.Bold, fontSize = 13.sp)
            Sub(row["values"].ls().joinToString("  |  ")) } } }
        r["summary"].ls().forEach { NoteBox(it, Tone.INFO, Icons.Outlined.Insights) }
        Sub(r["note"].str())
    }
}

/* ================================================================== my property (buyer / tenant) */

@Composable
fun PropertyMineScreen(onBack: () -> Unit, open: (String) -> Unit) {
    var tab by remember { mutableIntStateOf(0) }
    val (r, err, retry) = rememberRe("re_myDeals")
    val (th, _, _) = rememberRe("re_threads")
    Column(Modifier.fillMaxSize().background(Selo.Surface)) {
        SeloHeader("My property", "Deals, offers, saved, viewings and messages", onBack = onBack)
        ScrollableTabRow(tab, containerColor = Color.White, contentColor = Selo.Red, edgePadding = 8.dp) {
            listOf("Deals", "Offers", "Saved", "Viewings", "Rentals", "Messages").forEachIndexed { i, l -> Tab(tab == i, { tab = i }, text = { Text(l) }) } }
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(14.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            if (r == null) { ReLoading(err, retry); return@Column }
            when (tab) {
                0 -> r["txns"].lm().ifEmpty { null }?.forEach { t -> SeloCard(Modifier.clickable { open("propertyDeal/${t["id"]}") }) {
                    Row(verticalAlignment = Alignment.CenterVertically) { Column(Modifier.weight(1f)) { Text(t["title"].str(), fontWeight = FontWeight.Bold); Sub("${t["number"]} · ${t["receivedText"]} of ${t["priceText"]}") }
                        StatusChip(TXN_LABEL[t["status"].str()] ?: t["status"].str(), txnTone(t["status"].str())) }
                    LinearProgressIndicator({ t["pct"].num() / 100f }, Modifier.fillMaxWidth().padding(top = 6.dp), color = Selo.Green, trackColor = Selo.Line); Sub(t["help"].str()) } }
                    ?: Empty("No transactions yet.", "Find property") { open("property") }
                1 -> r["offers"].lm().ifEmpty { null }?.forEach { o -> SeloCard(Modifier.clickable { open("propertyOffer/${o["id"]}") }) {
                    Text(o["listingTitle"].str(), fontWeight = FontWeight.Bold); Sub("${o["amountText"]} · ${o["status"].str().lowercase()}${if (o["myTurn"] == true) " · your turn" else ""}") } } ?: Empty("No offers yet.")
                2 -> r["saved"].lm().ifEmpty { null }?.let { s -> if (s.size >= 2) OutlineButton("Compare saved") { open("propertyCompare/${s.take(4).joinToString(",") { it["id"].str() }}") }
                    s.forEach { c -> PropertyCard(c, { open("property/${c["id"]}") }) } } ?: Empty("Tap the bookmark on any property to save it.")
                3 -> r["viewings"].lm().ifEmpty { null }?.forEach { v -> SeloCard(Modifier.clickable { open("property/${v["listingId"]}") }) {
                    Text(v["listingTitle"].str(), fontWeight = FontWeight.Bold); Sub("${v["status"].str().lowercase()} · ${dateTimeText(v["confirmedAtMs"] ?: v["slots"].let { (it as? List<*>)?.firstOrNull() })}${v["link"]?.let { " · video link sent" } ?: ""}") } } ?: Empty("No viewings booked.")
                4 -> r["applications"].lm().ifEmpty { null }?.forEach { a -> SeloCard(Modifier.clickable { a["txnId"]?.str()?.let { open("propertyDeal/$it") } ?: open("property/${a["listingId"]}") }) {
                    Text(a["listingTitle"].str(), fontWeight = FontWeight.Bold); Sub("${a["status"].str().lowercase().replace('_', ' ')} · ${a["months"].num()} months from ${dateText(a["moveInMs"])}"); a["note"]?.str()?.let { if (a["status"] == "INFO_REQUESTED") Sub("Landlord asks: ${a["landlordNote"] ?: it}") } } } ?: Empty("No rental applications.")
                else -> th?.get("threads").lm()?.ifEmpty { null }?.forEach { t -> SeloCard(Modifier.clickable { open("propertyThread/${t["id"]}") }) {
                    Text(t["listingTitle"].str(), fontWeight = FontWeight.Bold); Sub("${t["sellerName"].str()} · ${t["last"]?.str() ?: t["lastMessage"]?.str() ?: ""}") } } ?: Empty("No messages yet.")
            }
        }
    }
}

@Composable
private fun Empty(text: String, action: String? = null, onAction: () -> Unit = {}) = Column(Modifier.fillMaxWidth().padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally) {
    Text(text, color = Selo.Mute); if (action != null) { Spacer(Modifier.height(10.dp)); PrimaryButton(action) { onAction() } }
}

/* ================================================================== messages */

@Composable
fun PropertyThreadScreen(threadId: String?, listingId: String?, onBack: () -> Unit, open: (String) -> Unit) {
    val act = rememberReAct()
    var tid by remember { mutableStateOf(threadId) }
    var tick by remember { mutableIntStateOf(0) }
    val (r, err, retry) = if (tid != null) rememberRe("re_thread", mapOf("threadId" to tid), key = tid to tick) else Triple(mapOf<String, Any?>("messages" to emptyList<Any>()), null, {})
    var text by remember { mutableStateOf("") }
    Column(Modifier.fillMaxSize().background(Selo.Surface)) {
        SeloHeader(r?.get("thread").mp()["listingTitle"]?.str() ?: "Message the seller", if (r?.get("as") == "SELLER") r["thread"].mp()["buyerName"]?.str() else r?.get("thread").mp()["sellerName"]?.str(), onBack = onBack)
        Column(Modifier.weight(1f).fillMaxWidth().verticalScroll(rememberScrollState()).padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            if (r == null) { ReLoading(err, retry); return@Column }
            NoteBox("Keep messages and payments in SeloNaChipa. Never pay a deposit or “holding fee” to a personal number.", Tone.WARN, Icons.Outlined.Shield)
            val mine = r["as"].str().ifBlank { "BUYER" }
            r["messages"].lm().forEach { m -> val me = m["by"] == mine
                Column(Modifier.fillMaxWidth(), horizontalAlignment = if (me) Alignment.End else Alignment.Start) {
                    Text(m["text"].str(), color = if (me) Color.White else Selo.Ink, modifier = Modifier.widthIn(max = 280.dp).background(if (me) Selo.Red else Color.White, RoundedCornerShape(14.dp)).padding(10.dp))
                    m["warning"]?.str()?.let { Text(it, color = Selo.Red, fontSize = 11.sp) }
                    Text(dateTimeText(m["atMs"]), color = Selo.Mute, fontSize = 10.sp) } }
        }
        Row(Modifier.fillMaxWidth().background(Color.White).navigationBarsPadding().imePadding().padding(8.dp), verticalAlignment = Alignment.CenterVertically) {
            SeloField("Message", text, { text = it }, Modifier.weight(1f))
            IconButton({ if (text.isNotBlank()) act.run("re_message", buildMap { put("text", text); tid?.let { put("threadId", it) } ?: put("listingId", listingId) }) { x -> text = ""; tid = x["threadId"]?.str() ?: tid; tick++ } }) {
                Icon(Icons.Outlined.Send, "Send", tint = Selo.Red) }
        }
    }
}

/* ================================================================== seller public page */

@Composable
fun PropertySellerPublicScreen(uid: String, onBack: () -> Unit, open: (String) -> Unit) {
    val (r, err, retry) = rememberRe("re_sellerPublic", mapOf("uid" to uid))
    RePage(r?.get("seller").mp()["name"]?.str() ?: "Seller", null, onBack) {
        if (r == null) { ReLoading(err, retry); return@RePage }
        val s = r["seller"].mp()
        SeloCard { Text(s["name"].str(), fontWeight = FontWeight.ExtraBold, fontSize = 18.sp); Sub(s["kindLabels"].ls().joinToString(", "))
            s["badges"].mp()["label"]?.str()?.takeIf { it.isNotBlank() }?.let { StatusChip(it, Tone.INFO) }
            Sub(listOfNotNull(s["rating"].mp().takeIf { it.isNotEmpty() }?.let { "★ ${it["avg"]} (${it["count"]})" }, "${s["completedDeals"].num()} completed deals", s["approvedAtMs"]?.let { "on SeloNaChipa since ${dateText(it)}" }).joinToString(" · "))
            s["verificationNote"]?.str()?.let { Sub(it) } }
        H("Listings"); r["listings"].lm().forEach { c -> PropertyCard(c, { open("property/${c["id"]}") }) }
        r["reviews"].lm().takeIf { it.isNotEmpty() }?.let { rv -> H("Reviews"); rv.forEach { x -> SeloCard { Text("★".repeat(x["stars"].num().toInt()), color = Selo.Red); Sub(x["text"].str()) } } }
    }
}
