package selo.Nachipa01.ui.components

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import selo.Nachipa01.data.model.Listing
import selo.Nachipa01.domain.Fashion
import selo.Nachipa01.domain.Fees
import selo.Nachipa01.domain.ListingVariant
import selo.Nachipa01.domain.SizeSystem
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.theme.Selo

/**
 * Size and colour picker for fashion products: colours first, then the sizes for that colour. Sold-out sizes are shown
 * crossed out and can't be picked; Add to cart and Buy stay disabled until a buyable size is chosen.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun VariantPicker(l: Listing, onDone: (ListingVariant, Int, Boolean) -> Unit, systems: List<SizeSystem> = emptyList()) {
    val vs = l.variants
    val colours = Fashion.colours(vs)
    val hasColours = colours.any { it.isNotBlank() }
    var colour by remember(l.id) { mutableStateOf(if (hasColours) colours.firstOrNull { Fashion.colourInStock(vs, it) } else null) }
    var size by remember(l.id) { mutableStateOf<String?>(null) }
    var qty by remember(l.id) { mutableIntStateOf(1) }
    var guide by remember { mutableStateOf(false) }
    var tried by remember { mutableStateOf(false) }
    val chosen = Fashion.find(vs, colour, size)
    val problem = Fashion.problem(vs, colour, size, qty)
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text(l.title, fontWeight = FontWeight.ExtraBold, fontSize = 17.sp, maxLines = 2)
        // Preview follows the chosen colour and size, on the photo and on the video.
        ColourSizePreview(l, colour, size, systems)
        // Same price the server charges: the size's own price (or the product price) after the listing's discount.
        val base = chosen?.priceNgwee ?: l.priceNgwee
        val unit = when { l.discountNgwee > 0 -> (base - l.discountNgwee).coerceAtLeast(0); l.discountPct > 0 -> Math.round(base * (1 - minOf(90.0, l.discountPct) / 100)); else -> base }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(Fees.formatK(unit), color = Selo.Red, fontWeight = FontWeight.ExtraBold, fontSize = 18.sp)
            if (unit < base) Text(Fees.formatK(base), color = Selo.Mute, textDecoration = TextDecoration.LineThrough, fontSize = 14.sp)
        }
        if (hasColours) {
            Text("Colour${colour?.let { ": $it" } ?: ""}", fontWeight = FontWeight.Bold, fontSize = 14.sp)
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                colours.forEach { c -> OptionChip(c, colour == c, Fashion.colourInStock(vs, c)) { colour = c; if (Fashion.find(vs, c, size)?.stock?.let { it > 0 } != true) size = null } }
            }
        }
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("Size${size?.let { ": $it" } ?: ""}", fontWeight = FontWeight.Bold, fontSize = 14.sp, modifier = Modifier.weight(1f))
            TextButton({ guide = true }) { Text("Size guide", color = Selo.Red, fontWeight = FontWeight.Bold) }
        }
        FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Fashion.sizes(vs, colour).forEach { (s, inStock) -> OptionChip(s, size == s, inStock) { size = s; qty = 1 } }
        }
        chosen?.takeIf { it.stock in 1..3 }?.let { Text("Only ${it.stock} left in ${it.label}", color = Selo.AmberDark, fontSize = 12.sp, fontWeight = FontWeight.Bold) }
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Text("Quantity", fontWeight = FontWeight.Bold, fontSize = 14.sp, modifier = Modifier.weight(1f))
            OutlinedButton({ qty = (qty - 1).coerceAtLeast(1) }, enabled = qty > 1) { Text("−") }
            Text("$qty", fontWeight = FontWeight.ExtraBold)
            OutlinedButton({ qty += 1 }, enabled = chosen != null && qty < chosen.stock) { Text("+") }
        }
        if (tried && problem != null) Text(problem, color = Selo.Red, fontSize = 13.sp, fontWeight = FontWeight.Bold)
        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            OutlinedButton({ tried = true; if (problem == null) onDone(chosen!!, qty, false) }, Modifier.weight(1f).height(48.dp), shape = RoundedCornerShape(50),
                border = androidx.compose.foundation.BorderStroke(1.5.dp, Selo.Red)) { Text("Add to cart", color = Selo.Red, fontWeight = FontWeight.Bold) }
            Button({ tried = true; if (problem == null) onDone(chosen!!, qty, true) }, Modifier.weight(1f).height(48.dp), shape = RoundedCornerShape(50),
                colors = ButtonDefaults.buttonColors(containerColor = Selo.Red)) { Text("Buy", fontWeight = FontWeight.ExtraBold) }
        }
        Spacer(Modifier.height(8.dp))
    }
    if (guide) SizeGuideDialog(l, systems.firstOrNull { s -> s.id == (chosen ?: vs.firstOrNull())?.sizeSystem }) { guide = false }
}

@Composable
private fun OptionChip(text: String, selected: Boolean, enabled: Boolean, onClick: () -> Unit) {
    val shape = RoundedCornerShape(10.dp)
    Box(Modifier.defaultMinSize(minWidth = 48.dp, minHeight = 44.dp).border(if (selected) 2.dp else 1.dp, if (selected) Selo.Red else if (enabled) Color(0xFFCBD5E1) else Color(0xFFE5E7EB), shape)
        .background(if (selected) Selo.RedTint else if (enabled) Color.White else Color(0xFFF3F4F6), shape)
        .clickable(enabled = enabled, role = Role.RadioButton, onClick = onClick).padding(horizontal = 12.dp, vertical = 10.dp)
        .semantics { contentDescription = if (enabled) text else "$text, sold out" }, contentAlignment = Alignment.Center) {
        Text(text, fontWeight = if (selected) FontWeight.ExtraBold else FontWeight.SemiBold, color = if (enabled) Selo.Ink else Selo.Mute,
            textDecoration = if (enabled) null else TextDecoration.LineThrough, fontSize = 14.sp)
    }
}

/** The seller's own size chart first; otherwise the standard table, labelled approximate (sizes differ between brands). */
@Composable
fun SizeGuideDialog(l: Listing, system: SizeSystem?, onDismiss: () -> Unit) {
    val (rows, approximate) = Fashion.guide(l.fashion, system)
    AlertDialog(onDismiss, confirmButton = { TextButton(onDismiss) { Text("Close", color = Selo.Red) } }, title = { Text("Size guide") }, text = {
        Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(if (approximate) "Standard ${system?.label ?: "sizes"} — approximate. Sizes differ between brands; ask the seller if unsure."
                else "The seller's size chart for this product.", fontSize = 12.sp, color = Selo.Mute)
            if (rows.isEmpty()) Text("The seller hasn't added a size chart. Message them before buying if you're between sizes.", fontSize = 13.sp)
            rows.forEach { (s, m) -> Row { Text(s, fontWeight = FontWeight.Bold, modifier = Modifier.width(72.dp)); Text(m, fontSize = 13.sp) } }
        }
    })
}

/** Bottom sheet wrapper used by Buy / Add to cart on product cards and pages. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun VariantSheet(l: Listing, onDismiss: () -> Unit) {
    val app = LocalAppState.current
    var systems by remember { mutableStateOf<List<SizeSystem>>(emptyList()) }
    LaunchedEffect(Unit) { systems = runCatching { app.backend.fashionSizeSystems().second }.getOrDefault(emptyList()) }
    ModalBottomSheet(onDismiss, containerColor = Color.White) {
        VariantPicker(l, onDone = { v, q, buy ->
            if (buy) { app.addToCart(l, q, v)?.let { app.toast.value = it }; app.buyNow(l, v) }
            else app.toast.value = app.addToCart(l, q, v) ?: "Added ${v.label} to cart · ${app.cartCount} item${if (app.cartCount == 1) "" else "s"}"
            onDismiss()
        }, systems = systems)
    }
}
