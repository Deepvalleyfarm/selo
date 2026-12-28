package selo.Nachipa01.ui.screens.seller

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import kotlinx.coroutines.launch
import selo.Nachipa01.domain.Fashion
import selo.Nachipa01.domain.FashionCatalogue
import selo.Nachipa01.domain.FashionColour
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.ui.graphics.Brush
import selo.Nachipa01.domain.FashionInfo
import selo.Nachipa01.domain.Fees
import selo.Nachipa01.domain.ListingVariant
import selo.Nachipa01.domain.SizeSystem
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.theme.Selo

/**
 * Seller: sizes, colours and stock for one product. Pick who it's for and the size system, tick the sizes, add colours,
 * then fill stock (and optionally a different price or SKU) for each colour × size. The server checks everything.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun VariantEditor(listingId: String, title: String, onDismiss: () -> Unit, onSaved: (String) -> Unit) {
    val app = LocalAppState.current
    val scope = rememberCoroutineScope()
    var loading by remember { mutableStateOf(true) }
    var enabled by remember { mutableStateOf(false) }
    var systems by remember { mutableStateOf<List<SizeSystem>>(emptyList()) }
    var catalogue by remember { mutableStateOf<FashionCatalogue?>(null) }
    var allSystems by remember { mutableStateOf(false) }
    var audience by remember { mutableStateOf<String?>(null) }
    var department by remember { mutableStateOf<String?>(null) }
    var productType by remember { mutableStateOf("") }
    var brand by remember { mutableStateOf("") }
    var material by remember { mutableStateOf("") }
    var system by remember { mutableStateOf<String?>(null) }
    val sizes = remember { mutableStateListOf<String>() }
    val colours = remember { mutableStateListOf<String>() }
    var newColour by remember { mutableStateOf("") }
    var newSize by remember { mutableStateOf("") }
    val rows = remember { mutableStateMapOf<String, Triple<String, String, String>>() } // key colour|size → stock, price, sku
    var existing by remember { mutableStateOf<List<ListingVariant>>(emptyList()) }
    var saving by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val key = { c: String, s: String -> "$c|$s" }

    LaunchedEffect(listingId) {
        val cat = runCatching { app.backend.fashionCatalogue() }.getOrDefault(FashionCatalogue(false, emptyList()))
        catalogue = cat; enabled = cat.enabled; systems = cat.systems
        runCatching { app.backend.listing(listingId) }.getOrNull()?.let { l ->
            existing = l.variants
            l.fashion?.let { f -> audience = f.audience; department = f.department; productType = f.productType ?: ""; brand = f.brand ?: ""; material = f.material ?: "" }
            l.variants.firstOrNull()?.let { system = it.sizeSystem }
            l.variants.map { it.size }.distinct().forEach { sizes.add(it) }
            l.variants.map { it.colour }.distinct().filter { it.isNotBlank() }.forEach { colours.add(it) }
            l.variants.forEach { v -> rows[key(v.colour, v.size)] = Triple("${v.stock}", v.priceNgwee?.let { Fees.plain(it, grouping = false) } ?: "", v.sku) }
        }
        loading = false
    }

    Dialog(onDismiss, DialogProperties(usePlatformDefaultWidth = false)) {
        Surface(Modifier.fillMaxSize(), color = Selo.Surface) {
            Column {
                SeloHeader("Sizes & colours", title, onBack = onDismiss)
                Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    when {
                        loading -> CircularProgressIndicator(color = Selo.Red)
                        !enabled -> NoteBox("Sizes and colours aren't switched on yet. SeloNaChipa will let you know when they are.", Tone.INFO)
                        else -> {
                            Text("Who is it for?", fontWeight = FontWeight.Bold)
                            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                Fashion.AUDIENCES.forEach { (id, label) -> SeloChip(label, audience == id) { audience = id } }
                            }
                            Text("Type of product", fontWeight = FontWeight.Bold)
                            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) { Fashion.DEPARTMENTS.forEach { (id, label) -> SeloChip(label, department == id) { department = id } } }
                            val types = catalogue?.productTypes?.get(department ?: "").orEmpty().ifEmpty { selo.Nachipa01.domain.FashionStudio.TYPES[department ?: ""].orEmpty() }
                            if (types.isNotEmpty()) FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                types.forEach { t -> SeloChip(t, productType == t) { productType = t } }
                            }
                            SeloField("Product type (pick above or type your own)", productType, { productType = it.take(60) })
                            SeloField("Brand (only as printed on the label)", brand, { brand = it.take(40) })
                            SeloField("Material (only if you're sure)", material, { material = it.take(60) })

                            Text("Size system", fontWeight = FontWeight.Bold)
                            val suggested = catalogue?.suggested(productType.ifBlank { null }, audience, department).orEmpty()
                            // Pre-select the best size system for the product type, so the seller only ticks sizes.
                            LaunchedEffect(productType, audience, department) { if (system == null || systems.none { it.id == system }) suggested.firstOrNull()?.let { system = it.id; sizes.clear() } }
                            if (suggested.isNotEmpty()) Text(if (productType.isNotBlank()) "Suggested for $productType" else "Suggested", color = Selo.Mute, fontSize = 12.sp)
                            FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                suggested.forEach { s -> SeloChip(s.label, system == s.id) { if (system != s.id) { system = s.id; sizes.clear() } } }
                            }
                            val others = systems.filter { s -> suggested.none { it.id == s.id } }
                                .filter { s -> audience == null || s.audiences.isEmpty() || audience in s.audiences || (audience == "unisex" && s.audiences.any { it == "men" || it == "women" }) }
                                .filter { s -> department != "footwear" || s.kind == "shoe" || s.kind == "custom" || s.kind == "one_size" }
                            if (others.isNotEmpty()) TextButton({ allSystems = !allSystems }) { Text(if (allSystems) "Hide other size systems" else "All size systems (${others.size} more)", color = Selo.Red) }
                            if (allSystems || suggested.isEmpty()) FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                others.forEach { s -> SeloChip(s.label, system == s.id) { if (system != s.id) { system = s.id; sizes.clear() } } }
                            }
                            val sys = systems.firstOrNull { it.id == system }
                            if (sys != null) {
                                Text("Sizes you have", fontWeight = FontWeight.Bold)
                                if (sys.kind == "custom") Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    SeloField("Size label", newSize, { newSize = it.take(20) }, modifier = Modifier.weight(1f))
                                    OutlineButton("Add", modifier = Modifier.width(90.dp)) { newSize.trim().takeIf { it.isNotBlank() && it !in sizes }?.let { sizes.add(it) }; newSize = "" }
                                }
                                if (sys.kind != "custom" && sys.sizes.size > 1) Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    TextButton({ sizes.clear(); sizes.addAll(sys.sizes) }) { Text("All sizes", color = Selo.Red) }
                                    TextButton({ sizes.clear() }) { Text("Clear", color = Selo.Mute) }
                                }
                                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                    (if (sys.kind == "custom") sizes.toList() else sys.sizes).forEach { s -> SeloChip(s, s in sizes) { if (s in sizes) sizes.remove(s) else sizes.add(s) } }
                                }
                                Text("Colours (optional)", fontWeight = FontWeight.Bold)
                                Text("Tick the colours you have, or type another below.", color = Selo.Mute, fontSize = 12.sp)
                                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                                    (catalogue?.colours ?: Fashion.PALETTE).forEach { c ->
                                        val on = colours.any { it.equals(c.name, true) }
                                        ColourChip(c, on) { if (on) colours.removeAll { it.equals(c.name, true) } else colours.add(c.name) }
                                    }
                                }
                                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                    SeloField("e.g. Black", newColour, { newColour = it.take(30) }, modifier = Modifier.weight(1f))
                                    OutlineButton("Add", modifier = Modifier.width(90.dp)) { newColour.trim().takeIf { it.isNotBlank() && colours.none { c -> c.equals(it, true) } }?.let { colours.add(it) }; newColour = "" }
                                }
                                FlowRow(horizontalArrangement = Arrangement.spacedBy(6.dp)) { colours.toList().forEach { c -> SeloChip("$c  ✕", true) { colours.remove(c) } } }
                                val ordered = (if (sys.kind == "custom") sizes.toList() else sys.sizes.filter { it in sizes })
                                val grid = Fashion.grid(colours.toList(), sys.id, ordered, existing)
                                if (grid.isNotEmpty()) {
                                    Text("Stock for each ${if (colours.isEmpty()) "size" else "colour and size"}", fontWeight = FontWeight.Bold)
                                    Text("Leave price empty to use the product price. Buyers can only choose sizes with stock.", color = Selo.Mute, fontSize = 12.sp)
                                    grid.forEach { v ->
                                        val k = key(v.colour, v.size); val r = rows[k] ?: Triple("", "", "")
                                        Row(Modifier.fillMaxWidth().background(Color.White, RoundedCornerShape(10.dp)).padding(8.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                            Text(v.label, fontWeight = FontWeight.Bold, modifier = Modifier.width(96.dp), fontSize = 13.sp)
                                            OutlinedTextField(r.first, { rows[k] = r.copy(first = it.filter(Char::isDigit).take(6)) }, Modifier.weight(1f), label = { Text("Stock") }, singleLine = true,
                                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number))
                                            OutlinedTextField(r.second, { rows[k] = r.copy(second = it.filter { c -> c.isDigit() || c == '.' }.take(10)) }, Modifier.weight(1f), label = { Text("Price") }, singleLine = true,
                                                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Decimal))
                                            OutlinedTextField(r.third, { rows[k] = r.copy(third = it.take(40)) }, Modifier.weight(1.2f), label = { Text("SKU") }, singleLine = true)
                                        }
                                    }
                                    Text("Total stock: ${grid.sumOf { (rows[key(it.colour, it.size)]?.first?.toIntOrNull() ?: 0) }}", fontWeight = FontWeight.ExtraBold)
                                }
                            }
                            ErrorText(error)
                        }
                    }
                }
                if (enabled && !loading) Box(Modifier.padding(16.dp)) {
                    PrimaryButton("Save sizes & stock", loading = saving, enabled = system != null && sizes.isNotEmpty()) {
                        val sys = systems.first { it.id == system }
                        val ordered = if (sys.kind == "custom") sizes.toList() else sys.sizes.filter { it in sizes }
                        val out = Fashion.grid(colours.toList(), sys.id, ordered, existing).map { v ->
                            val r = rows[key(v.colour, v.size)] ?: Triple("", "", "")
                            v.copy(stock = r.first.toIntOrNull() ?: 0, priceNgwee = r.second.toDoubleOrNull()?.takeIf { it > 0 }?.let { Fees.toMinor(it) }, sku = r.third.trim())
                        }
                        saving = true; error = null
                        scope.launch {
                            runCatching { app.backend.saveListingVariants(listingId, out, FashionInfo(audience, department, productType.ifBlank { null }, brand.ifBlank { null }, material.ifBlank { null })) }
                                .onSuccess { onSaved("Saved ${out.size} size${if (out.size == 1) "" else "s"} · ${out.sumOf { it.stock }} in stock") }
                                .onFailure { error = it.message ?: "Couldn't save. Check your connection." }
                            saving = false
                        }
                    }
                }
            }
        }
    }
}

/** A preset colour: swatch and name; patterns show a mixed swatch. */
@Composable
private fun ColourChip(c: FashionColour, selected: Boolean, onClick: () -> Unit) {
    val swatch = c.hex?.let { runCatching { Color(android.graphics.Color.parseColor(it)) }.getOrNull() }
    Row(Modifier.background(if (selected) Selo.Red.copy(alpha = 0.12f) else Color.White, RoundedCornerShape(50))
        .border(1.dp, if (selected) Selo.Red else Color(0xFFDCDCE3), RoundedCornerShape(50)).clickable(onClick = onClick).padding(horizontal = 10.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        Box(Modifier.size(16.dp).then(if (swatch != null) Modifier.background(swatch, CircleShape)
            else Modifier.background(Brush.sweepGradient(listOf(Color(0xFFC1121F), Color(0xFFF2CF1D), Color(0xFF2E8B47), Color(0xFF1E5AA8), Color(0xFFC1121F))), CircleShape))
            .border(1.dp, Color(0x33000000), CircleShape))
        Text(c.name + if (selected) "  ✓" else "", fontSize = 13.sp, fontWeight = if (selected) FontWeight.Bold else FontWeight.Normal, color = if (selected) Selo.Red else Selo.Ink)
    }
}
