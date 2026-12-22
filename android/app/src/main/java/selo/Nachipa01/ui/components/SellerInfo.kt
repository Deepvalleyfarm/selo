package selo.Nachipa01.ui.components

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import selo.Nachipa01.data.model.Listing
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.theme.Selo
import kotlin.math.*

/** Straight-line distance in km between two points (the delivery fee still uses the road distance at checkout). */
fun kmBetween(aLat: Double, aLng: Double, bLat: Double, bLng: Double): Double {
    val r = 6371.0; val dLat = Math.toRadians(bLat - aLat); val dLng = Math.toRadians(bLng - aLng)
    val h = sin(dLat / 2).pow(2) + cos(Math.toRadians(aLat)) * cos(Math.toRadians(bLat)) * sin(dLng / 2).pow(2)
    return 2 * r * asin(sqrt(h))
}
fun distanceText(km: Double): String = when { km < 1 -> "under 1 km from you"; km < 10 -> "%.1f km from you".format(km); else -> "${km.roundToInt()} km from you" }

/** The buyer's own point: their default saved delivery address (else the first one). Null until they've saved one. */
@Composable
fun rememberBuyerPoint(): Pair<Double, Double>? {
    val app = LocalAppState.current
    val saved by remember { app.backend.savedAddresses() }.collectAsState(emptyList())
    return (saved.firstOrNull { it.isDefault } ?: saved.firstOrNull())?.place?.let { it.lat to it.lng }
}

/** "Chanda Styles ✓ · 2.3 km from you": tap the name for the seller's shop with all their other products. */
@Composable
fun SellerLine(l: Listing, color: Color = Selo.Ink, modifier: Modifier = Modifier) {
    val app = LocalAppState.current
    val me = rememberBuyerPoint()
    val km = if (me != null && l.sellerLat != null && l.sellerLng != null) kmBetween(me.first, me.second, l.sellerLat, l.sellerLng) else null
    Row(modifier, verticalAlignment = Alignment.CenterVertically) {
        Text(l.sellerName.ifBlank { "SeloNaChipa shop" } + if (l.sellerVerified) " ✓" else "", color = color, fontWeight = FontWeight.ExtraBold, fontSize = 14.sp,
            textDecoration = TextDecoration.Underline,
            modifier = Modifier.clickable(onClickLabel = "See all products from this seller") { app.navRequest.value = "shop/${l.sellerUid}" })
        km?.let { Text("  ·  📍 ${distanceText(it)}", color = color.copy(alpha = .85f), fontSize = 13.sp) }
    }
}

/** Fashion: the sizes and colours in stock, as the seller listed them. */
@Composable
fun SizesColoursLine(l: Listing) {
    val inStock = l.variants.filter { it.stock > 0 }
    if (inStock.isEmpty()) return
    val sizes = inStock.map { it.size }.distinct(); val colours = inStock.map { it.colour }.filter { it.isNotBlank() }.distinct()
    Column(verticalArrangement = Arrangement.spacedBy(2.dp)) {
        if (sizes.isNotEmpty()) Text("Sizes in stock: ${sizes.joinToString("  ")}", fontWeight = FontWeight.SemiBold, fontSize = 13.sp)
        if (colours.isNotEmpty()) Text("Colours: ${colours.joinToString(", ")}", fontSize = 13.sp, color = Selo.Mute)
    }
}
