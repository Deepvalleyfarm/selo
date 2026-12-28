package selo.Nachipa01.ui.components

import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Verified
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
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

/**
 * "Chanda Styles ✓  📍 2.3 km from you": tap the name for the seller's shop with all their other products. A long name is
 * shortened with "…" (the tick always stays) and the distance moves to its own line when both don't fit.
 */
@OptIn(ExperimentalLayoutApi::class)
@Composable
fun SellerLine(l: Listing, color: Color = Selo.Ink, modifier: Modifier = Modifier, distance: Boolean = true) {
    val app = LocalAppState.current
    FlowRow(modifier, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(l.sellerName.ifBlank { "SeloNaChipa shop" }, color = color, fontWeight = FontWeight.ExtraBold, fontSize = 14.sp,
                textDecoration = TextDecoration.Underline, maxLines = 1, overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f, fill = false).clickable(onClickLabel = "See all products from this seller") { app.navRequest.value = "shop/${l.sellerUid}" })
            if (l.sellerVerified) Icon(Icons.Filled.Verified, "Verified seller", tint = if (color == Color.White) Color(0xFF4FC3F7) else Color(0xFF1D9BF0), modifier = Modifier.padding(start = 4.dp).size(16.dp))
        }
        if (distance) SellerDistance(l, color)
    }
}

/** "📍 2.3 km from you", once the buyer has saved an address and the seller has a pin. */
@Composable
fun SellerDistance(l: Listing, color: Color = Selo.Ink) {
    val me = rememberBuyerPoint() ?: return
    if (l.sellerLat == null || l.sellerLng == null) return
    Text("📍 ${distanceText(kmBetween(me.first, me.second, l.sellerLat, l.sellerLng))}", color = color.copy(alpha = .85f), fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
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
