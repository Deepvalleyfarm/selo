package selo.Nachipa01.ui.screens.buyer

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.grid.GridCells
import androidx.compose.foundation.lazy.grid.GridItemSpan
import androidx.compose.foundation.lazy.grid.LazyVerticalGrid
import androidx.compose.foundation.lazy.grid.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Checkroom
import androidx.compose.material.icons.outlined.Tune
import androidx.compose.material.icons.outlined.Verified
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch
import selo.Nachipa01.data.model.Listing
import selo.Nachipa01.domain.FashionFilters
import selo.Nachipa01.domain.FashionHub
import selo.Nachipa01.domain.FashionPage
import selo.Nachipa01.domain.Fees
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.theme.Selo

/**
 * Fashion hub: Women, Men, Girls, Boys, Children, Baby, Shoes and Accessories, with filters for type, size and colour
 * in stock, brand, price, material, style, occasion, location, availability and deals. Cards show the price (and the
 * discount), the colours and sizes in stock, the seller and their tick; tapping opens the product, where the buyer
 * picks a size.
 */
@Composable
fun FashionHubScreen(onBack: () -> Unit, onOpen: (String) -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    var filters by remember { mutableStateOf(FashionFilters()) }
    var page by remember { mutableStateOf<FashionPage?>(null) }
    val items = remember { mutableStateListOf<Listing>() }
    val from = remember { mutableStateMapOf<String, Long>() }
    var loading by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var sheet by remember { mutableStateOf(false) }
    val collections = remember { mutableStateListOf<selo.Nachipa01.domain.FashionCollection>() }
    LaunchedEffect(Unit) { runCatching { app.backend.fashionCollections() }.onSuccess { collections.clear(); collections.addAll(it.filter { c -> c.count > 0 }) } }
    LaunchedEffect(filters) {
        loading = true; error = null
        runCatching { app.backend.fashionBrowse(filters, 0) }
            .onSuccess { p -> page = p; items.clear(); items.addAll(p.items); from.clear(); from.putAll(p.fromNgwee) }
            .onFailure { error = it.message ?: "Couldn't load fashion. Check your connection." }
        loading = false
    }
    Column(Modifier.fillMaxSize().background(Selo.Surface)) {
        SeloHeader("Fashion", page?.let { "${it.total} item${if (it.total == 1) "" else "s"}" } ?: "Clothing, shoes & accessories", onBack = onBack)
        Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 12.dp, vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            FashionHub.SECTIONS.forEach { (id, label) -> SeloChip(label, filters.section == id && filters.collectionId == null) { filters = FashionFilters(section = id, sort = filters.sort) } }
        }
        // Seller collections ("Summer Collection"): tap to see exactly those products; tap again to go back.
        if (collections.isNotEmpty()) Row(Modifier.horizontalScroll(rememberScrollState()).padding(start = 12.dp, end = 12.dp, bottom = 8.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            collections.forEach { c ->
                SeloChip("${c.name}${if (c.sellerName.isNotBlank()) " · " + c.sellerName else ""}", filters.collectionId == c.id) {
                    filters = if (filters.collectionId == c.id) FashionFilters(sort = filters.sort) else FashionFilters(collectionId = c.id, sort = filters.sort)
                }
            }
        }
        Row(Modifier.padding(horizontal = 12.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedButton({ sheet = true }, shape = RoundedCornerShape(50)) {
                Icon(Icons.Outlined.Tune, null, Modifier.size(18.dp)); Text("  Filters" + (if (filters.count > 0) " (${filters.count})" else ""), fontWeight = FontWeight.Bold)
            }
            Row(Modifier.horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                listOf("newest" to "Newest", "price_asc" to "Price ↑", "price_desc" to "Price ↓").forEach { (k, l) -> SeloChip(l, filters.sort == k) { filters = filters.copy(sort = k) } }
                SeloChip("Deals", filters.discounted) { filters = filters.copy(discounted = !filters.discounted) }
            }
        }
        when {
            loading && items.isEmpty() -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = Selo.Red) }
            error != null -> Box(Modifier.padding(16.dp)) { NoteBox(error!!, Tone.BRAND) }
            items.isEmpty() -> Box(Modifier.padding(16.dp)) { NoteBox("Nothing matches these filters yet. Try fewer filters or another size.", Tone.INFO) }
            else -> LazyVerticalGrid(GridCells.Adaptive(160.dp), Modifier.fillMaxSize(), contentPadding = PaddingValues(12.dp),
                horizontalArrangement = Arrangement.spacedBy(10.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                items(items, key = { it.id }) { l -> FashionCard(l, from[l.id]) { onOpen(l.id) } }
                page?.nextOffset?.let { next -> item(span = { GridItemSpan(maxLineSpan) }) {
                    OutlineButton(if (loading) "Loading…" else "Show more") {
                        loading = true
                        scope.launch { runCatching { app.backend.fashionBrowse(filters, next) }.onSuccess { p -> page = p; items.addAll(p.items.filter { n -> items.none { it.id == n.id } }); from.putAll(p.fromNgwee) }; loading = false }
                    }
                } }
            }
        }
    }
    if (sheet) FiltersSheet(filters, page, { sheet = false }) { filters = it; sheet = false }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun FashionCard(l: Listing, fromNgwee: Long?, onClick: () -> Unit) {
    val inStock = l.variants.filter { it.stock > 0 }
    val colours = inStock.map { it.colour }.filter { it.isNotBlank() }.distinct()
    val sizes = inStock.map { it.size }.distinct()
    val price = fromNgwee ?: l.priceNgwee
    val was = if (l.discountPct > 0 || l.discountNgwee > 0) (l.variants.filter { it.stock > 0 }.minOfOrNull { it.priceNgwee ?: l.priceNgwee } ?: l.priceNgwee) else null
    val soldOut = l.stock <= 0 || (l.variants.isNotEmpty() && inStock.isEmpty())
    Column(Modifier.background(Color.White, RoundedCornerShape(14.dp)).clickable(onClick = onClick)) {
        Box(Modifier.fillMaxWidth().aspectRatio(0.8f).clip(RoundedCornerShape(topStart = 14.dp, topEnd = 14.dp))
            .background(Brush.verticalGradient(listOf(Color(l.colorA), Color(l.colorB))))) {
            val img = l.thumbUrl ?: l.photoUrls.firstOrNull { it.startsWith("http") }
            if (img != null) selo.Nachipa01.ui.components.ProductImage(img, l.title, Modifier.fillMaxSize(), selo.Nachipa01.ui.components.Backdrop.LIGHT)
            else Icon(Icons.Outlined.Checkroom, null, tint = Color.White.copy(.8f), modifier = Modifier.align(Alignment.Center).size(48.dp))
            if (was != null && was > price) Text("-${if (l.discountPct > 0) "${l.discountPct.toInt()}%" else Fees.formatK(l.discountNgwee)}", color = Color.White, fontWeight = FontWeight.ExtraBold, fontSize = 12.sp,
                modifier = Modifier.padding(8.dp).background(Selo.Red, RoundedCornerShape(6.dp)).padding(horizontal = 6.dp, vertical = 2.dp))
            if (soldOut) Text("Sold out", color = Color.White, fontWeight = FontWeight.Bold, modifier = Modifier.align(Alignment.BottomStart).padding(8.dp)
                .background(Color.Black.copy(.6f), RoundedCornerShape(6.dp)).padding(horizontal = 6.dp, vertical = 2.dp))
        }
        Column(Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(3.dp)) {
            Text(l.title, fontWeight = FontWeight.SemiBold, maxLines = 2, overflow = TextOverflow.Ellipsis, fontSize = 14.sp)
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                Text((if (l.variants.map { it.priceNgwee }.distinct().size > 1) "From " else "") + Fees.formatK(price), color = Selo.Red, fontWeight = FontWeight.ExtraBold)
                if (was != null && was > price) Text(Fees.formatK(was), color = Selo.Mute, fontSize = 12.sp, textDecoration = TextDecoration.LineThrough)
            }
            if (colours.isNotEmpty()) Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                colours.take(5).forEach { c -> Box(Modifier.size(14.dp).clip(CircleShape).background(swatch(c)).border(1.dp, Color(0xFFCBD5E1), CircleShape)) }
                Text(if (colours.size == 1) colours[0] else "${colours.size} colours", fontSize = 11.sp, color = Selo.Mute)
            }
            if (sizes.isNotEmpty()) Text("Sizes: " + sizes.take(6).joinToString(" ") + if (sizes.size > 6) " +${sizes.size - 6}" else "", fontSize = 11.sp, color = Selo.Ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(l.sellerName, fontSize = 11.sp, color = Selo.Mute, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                if (l.sellerVerified) Icon(Icons.Outlined.Verified, "Verified seller", tint = Selo.Purple, modifier = Modifier.padding(start = 3.dp).size(13.dp))
            }
            Text(if (soldOut) "Out of stock" else if (inStock.sumOf { it.stock }.let { it in 1..3 } ) "Only a few left" else "In stock", fontSize = 11.sp,
                color = if (soldOut) Selo.Red else Selo.GreenDark, fontWeight = FontWeight.Bold)
        }
    }
}

/** A colour name → a swatch for the card (unknown names get a neutral grey). */
fun swatch(name: String): Color = when (name.trim().lowercase()) {
    "black" -> Color(0xFF111111); "white" -> Color(0xFFFFFFFF); "red" -> Color(0xFFDC2626); "blue" -> Color(0xFF2563EB); "navy" -> Color(0xFF1E3A8A)
    "green" -> Color(0xFF16A34A); "yellow" -> Color(0xFFFACC15); "orange" -> Color(0xFFF97316); "pink" -> Color(0xFFEC4899); "purple" -> Color(0xFF7C3AED)
    "brown" -> Color(0xFF7C4A21); "beige", "cream" -> Color(0xFFE8DCC2); "grey", "gray" -> Color(0xFF9CA3AF); "gold" -> Color(0xFFD4AF37); "silver" -> Color(0xFFC0C0C0)
    "maroon" -> Color(0xFF7F1D1D); "khaki" -> Color(0xFFBDB76B); else -> Color(0xFFD1D5DB)
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
private fun FiltersSheet(start: FashionFilters, page: FashionPage?, onDismiss: () -> Unit, onApply: (FashionFilters) -> Unit) {
    var f by remember { mutableStateOf(start) }
    var min by remember { mutableStateOf(start.minPrice?.let { Fees.plain(it, grouping = false) } ?: "") }
    var max by remember { mutableStateOf(start.maxPrice?.let { Fees.plain(it, grouping = false) } ?: "") }
    @Composable fun group(title: String, values: List<String>, current: String?, set: (String?) -> Unit) {
        if (values.isEmpty()) return
        Text(title, fontWeight = FontWeight.Bold)
        FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            values.forEach { v -> SeloChip(v, current.equals(v, true)) { set(if (current.equals(v, true)) null else v) } }
        }
    }
    ModalBottomSheet(onDismiss, containerColor = Color.White) {
        Column(Modifier.verticalScroll(rememberScrollState()).padding(horizontal = 20.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text("Filters", fontWeight = FontWeight.ExtraBold, fontSize = 18.sp)
            group("Type", page?.productTypes.orEmpty().map { it.value }, f.productType) { f = f.copy(productType = it) }
            group("Size", page?.sizes.orEmpty().map { it.value }, f.size) { f = f.copy(size = it) }
            group("Colour", page?.colours.orEmpty().map { it.value }, f.colour) { f = f.copy(colour = it) }
            group("Brand", page?.brands.orEmpty().map { it.value }, f.brand) { f = f.copy(brand = it) }
            group("Material", page?.materials.orEmpty().map { it.value }, f.material) { f = f.copy(material = it) }
            group("Style", FashionHub.STYLES, f.style) { f = f.copy(style = it) }
            group("Occasion", FashionHub.OCCASIONS, f.occasion) { f = f.copy(occasion = it) }
            Text("Price (${Fees.currency})", fontWeight = FontWeight.Bold)
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                SeloField("Min", min, { min = it.filter { c -> c.isDigit() || c == '.' }.take(9) }, modifier = Modifier.weight(1f))
                SeloField("Max", max, { max = it.filter { c -> c.isDigit() || c == '.' }.take(9) }, modifier = Modifier.weight(1f))
            }
            group("Seller location", selo.Nachipa01.domain.Taxonomy.PROVINCES, f.province) { f = f.copy(province = it) }
            Row(verticalAlignment = Alignment.CenterVertically) { Checkbox(f.inStock, { f = f.copy(inStock = it) }); Text("In stock only") }
            Row(verticalAlignment = Alignment.CenterVertically) { Checkbox(f.discounted, { f = f.copy(discounted = it) }); Text("Discounts & deals") }
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                OutlinedButton({ f = FashionFilters(section = start.section, sort = start.sort); min = ""; max = "" }, Modifier.weight(1f).height(48.dp), shape = RoundedCornerShape(50)) { Text("Clear") }
                Button({ onApply(f.copy(minPrice = min.toDoubleOrNull()?.let { Fees.toMinor(it) }, maxPrice = max.toDoubleOrNull()?.let { Fees.toMinor(it) })) },
                    Modifier.weight(1f).height(48.dp), shape = RoundedCornerShape(50), colors = ButtonDefaults.buttonColors(containerColor = Selo.Red)) { Text("Show results", fontWeight = FontWeight.ExtraBold) }
            }
            Spacer(Modifier.height(10.dp))
        }
    }
}
