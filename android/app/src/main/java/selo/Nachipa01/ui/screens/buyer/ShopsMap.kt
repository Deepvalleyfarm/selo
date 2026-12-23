package selo.Nachipa01.ui.screens.buyer

import android.Manifest
import android.content.pm.PackageManager
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.Storefront
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import com.google.android.gms.maps.model.LatLng
import selo.Nachipa01.data.model.StoreLocation
import selo.Nachipa01.data.model.MapPlace
import selo.Nachipa01.data.model.PlacesResult
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.rememberScrollState
import androidx.compose.runtime.saveable.rememberSaveable
import selo.Nachipa01.domain.Cities
import selo.Nachipa01.domain.route.Geo
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.maps.*
import selo.Nachipa01.ui.theme.Selo
import selo.Nachipa01.domain.route.LatLng as DLatLng

/**
 * The map: SeloNaChipa shops (public stores, clustered when zoomed out) plus mapped places around the buyer —
 * restaurants, lodges, filling stations, health, banks/ATMs and supermarkets from OpenStreetMap, fetched and cached by
 * the server (places_nearby), never called from the phone. Filter chips choose what shows; tapping a pin opens a card.
 */
@Composable
fun ShopsMapScreen(onBack: () -> Unit, onOpenShop: (String) -> Unit = {}) {
    val app = LocalAppState.current
    val ctx = LocalContext.current
    val lusaka = Cities.byId("lusaka")!!
    var here by remember { mutableStateOf(lusaka.lat to lusaka.lng) }
    var stores by remember { mutableStateOf<List<StoreLocation>?>(null) }
    var places by remember { mutableStateOf<PlacesResult?>(null) }
    var err by remember { mutableStateOf<String?>(null) }
    var picked by remember { mutableStateOf<StoreLocation?>(null) }
    var pickedPlace by remember { mutableStateOf<MapPlace?>(null) }
    // what shows: "shops" (SeloNaChipa) and each place category; everything is on at the start
    var shown by rememberSaveable { mutableStateOf(listOf("shops") + PlaceStyle.order) }
    LaunchedEffect(Unit) {
        if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED)
            currentLocation(ctx)?.let { here = it }
        runCatching { app.backend.nearbyStores(here.first, here.second) }.onSuccess { stores = it }.onFailure { err = it.message; stores = emptyList() }
        places = runCatching { app.backend.nearbyPlaces(here.first, here.second) }.getOrElse { PlacesResult(emptyList(), unavailable = true) }
    }
    val me = DLatLng(here.first, here.second)
    val sorted = stores.orEmpty().sortedBy { Geo.m(me, DLatLng(it.lat, it.lng)) }
    // nearest 300 places of the chosen kinds keep the map quick
    val visiblePlaces = places?.places.orEmpty().filter { it.cat in shown }.sortedBy { Geo.m(me, DLatLng(it.lat, it.lng)) }.take(300)
    val counts = places?.places.orEmpty().groupingBy { it.cat }.eachCount()
    Column(Modifier.fillMaxSize().background(Selo.Surface)) {
        SeloHeader("Map · shops & places", when {
            stores == null -> "Finding what's near you…"
            else -> "${sorted.size} SeloNaChipa shops · ${places?.places?.size ?: 0} places nearby"
        }, onBack = onBack)
        Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 12.dp, vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            fun toggle(k: String) { shown = if (k in shown) shown - k else shown + k }
            SeloChip("All", shown.size == PlaceStyle.order.size + 1) { shown = if (shown.size == PlaceStyle.order.size + 1) listOf("shops") else listOf("shops") + PlaceStyle.order }
            SeloChip("SeloNaChipa shops (${sorted.size})", "shops" in shown) { toggle("shops") }
            PlaceStyle.order.forEach { c -> SeloChip("${PlaceStyle.glyph(c)} ${PlaceStyle.label(c)} (${counts[c] ?: 0})", c in shown) { toggle(c) } }
        }
        val scene = MapScene(pins = (if ("shops" in shown) sorted.map { MapPin(it.sellerUid, LatLng(it.lat, it.lng), PinKind.STORE, title = it.name) } else emptyList()) +
            visiblePlaces.map { MapPin("pl:" + it.id, LatLng(it.lat, it.lng), PinKind.PLACE, label = it.cat, title = it.name) } +
            MapPin("me", LatLng(here.first, here.second), PinKind.BUYER), clusterStores = true,
            camera = MapCamera.Center(LatLng(here.first, here.second), 13.5f, "${here.first},${here.second}"))
        Box(Modifier.fillMaxWidth().weight(1f)) {
            SeloMap(scene, Modifier.fillMaxSize(), remember { MapCallbacks(onPinClick = { p ->
                if (p.id.startsWith("pl:")) { pickedPlace = places?.places?.firstOrNull { "pl:" + it.id == p.id }; picked = null }
                else { picked = stores?.firstOrNull { it.sellerUid == p.id }; pickedPlace = null } }) }) {
                LazyColumn(Modifier.fillMaxSize().padding(horizontal = 14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    if ("shops" in shown) items(sorted, key = { it.sellerUid }) { s -> StoreRow(s, me) { onOpenShop(s.sellerUid) } }
                    items(visiblePlaces, key = { "pl:" + it.id }) { pl -> PlaceRow(pl, me) { pickedPlace = pl; picked = null } }
                }
            }
            if (stores == null) CircularProgressIndicator(Modifier.align(Alignment.Center), color = Selo.Red)
            err?.let { Text(it, color = Selo.Red, modifier = Modifier.align(Alignment.TopCenter).padding(12.dp).background(Color.White, RoundedCornerShape(8.dp)).padding(8.dp)) }
            if (places?.unavailable == true) Text("Places can't be loaded right now. SeloNaChipa shops still show.", fontSize = 12.sp,
                modifier = Modifier.align(Alignment.TopCenter).padding(12.dp).background(Color.White, RoundedCornerShape(8.dp)).padding(8.dp))
            // OpenStreetMap data licence (ODbL) requires this credit wherever the places are shown
            Text("Places ${places?.attribution ?: "© OpenStreetMap contributors"}", fontSize = 10.sp, color = Selo.Mute,
                modifier = Modifier.align(Alignment.BottomStart).padding(6.dp).background(Color.White.copy(alpha = .85f), RoundedCornerShape(6.dp)).padding(horizontal = 6.dp, vertical = 2.dp))
        }
        picked?.let { s -> Column(Modifier.fillMaxWidth().background(Color.White).navigationBarsPadding().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            StoreRow(s, me) { onOpenShop(s.sellerUid) }
            PrimaryButton("See products") { onOpenShop(s.sellerUid) } } }
        pickedPlace?.let { pl -> Column(Modifier.fillMaxWidth().background(Color.White).navigationBarsPadding().padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            PlaceRow(pl, me) {}
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                PrimaryButton("Directions", Modifier.weight(1f)) { app.openExternal.value = "https://www.google.com/maps/dir/?api=1&destination=${pl.lat},${pl.lng}" }
                OutlineButton("Close", Modifier.weight(1f)) { pickedPlace = null }
            } } }
    }
}

@Composable
private fun PlaceRow(p: MapPlace, me: DLatLng, onClick: () -> Unit) {
    Row(Modifier.fillMaxWidth().background(Color.White, RoundedCornerShape(12.dp)).clickable(onClick = onClick).padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(32.dp).background(Color(PlaceStyle.color(p.cat)), RoundedCornerShape(16.dp)), contentAlignment = Alignment.Center) { Text(PlaceStyle.glyph(p.cat), color = Color.White, fontSize = 14.sp) }
        Column(Modifier.weight(1f).padding(start = 10.dp)) { Text(p.name, fontWeight = FontWeight.Bold); Text(PlaceStyle.one(p.cat), color = Selo.Mute, fontSize = 12.sp) }
        Text("%.1f km".format(Geo.m(me, DLatLng(p.lat, p.lng)) / 1000), color = Selo.Mute, fontSize = 12.sp)
    }
}

@Composable
private fun StoreRow(s: StoreLocation, me: DLatLng, onClick: () -> Unit) {
    Row(Modifier.fillMaxWidth().background(Color.White, RoundedCornerShape(12.dp)).clickable(onClick = onClick).padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(Icons.Outlined.Storefront, null, tint = Selo.Red)
        Column(Modifier.weight(1f).padding(start = 10.dp)) { Text(s.name, fontWeight = FontWeight.Bold); Text(s.address, color = Selo.Mute, fontSize = 12.sp, maxLines = 1) }
        Text("%.1f km".format(Geo.m(me, DLatLng(s.lat, s.lng)) / 1000), color = Selo.Mute, fontSize = 12.sp)
    }
}
