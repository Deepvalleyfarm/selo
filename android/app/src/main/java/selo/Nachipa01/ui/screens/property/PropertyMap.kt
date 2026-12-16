package selo.Nachipa01.ui.screens.property

import android.content.Context
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import selo.Nachipa01.domain.route.Directions
import selo.Nachipa01.domain.route.Geo
import selo.Nachipa01.domain.route.LatLng
import selo.Nachipa01.domain.route.NavStep
import selo.Nachipa01.domain.route.NavigationEngine
import selo.Nachipa01.domain.route.TrafficSegment
import selo.Nachipa01.ui.LocalAppState
import selo.Nachipa01.ui.components.*
import selo.Nachipa01.ui.maps.MapCallbacks
import selo.Nachipa01.ui.maps.MapCamera
import selo.Nachipa01.ui.maps.MapLine
import selo.Nachipa01.ui.maps.MapPin
import selo.Nachipa01.ui.maps.MapScene
import selo.Nachipa01.ui.maps.Maps
import selo.Nachipa01.ui.maps.PinKind
import selo.Nachipa01.ui.maps.SeloMap
import selo.Nachipa01.ui.theme.Selo
import kotlinx.coroutines.launch
import com.google.android.gms.maps.model.LatLng as GLatLng

/*
 * Property map: verified sellers' properties carry an exact pin. Buyers see it on a map they can zoom, the distance
 * from where they are ("This property is 34 km from your current location"), turn-by-turn directions to it and an
 * aerial view. Other properties show the approximate area only (the server decides; the app only shows it).
 */

/** Where the demo buyer stands (central Lusaka) so demo mode and tests show distances without GPS. */
internal val DEMO_BUYER = LatLng(-15.4167, 28.2833)

/** Same wording as the server's distanceText. */
fun propertyDistanceText(km: Double): String {
    val v = when {
        km < 1 -> "${maxOf(10, Math.round(km * 1000 / 10).toInt() * 10)} m"
        km < 10 -> "${Math.round(km * 10) / 10.0} km"
        else -> "${Math.round(km)} km"
    }
    return "This property is $v from your current location"
}

/** The property's public pin when it is an exact (verified seller's) pin, else null. */
internal fun exactPin(r: Map<String, Any?>): LatLng? {
    if (r["pinned"] != true) return null
    val g = r["gps"].mp(); val la = (g["lat"] as? Number)?.toDouble(); val ln = (g["lng"] as? Number)?.toDouble()
    return if (la != null && ln != null) LatLng(la, ln) else null
}

/** The buyer's position: GPS on a phone (asks for permission once), a fixed point in demo mode. */
@Composable
internal fun rememberBuyerPosition(simulatePath: List<LatLng> = emptyList()): State<Pair<LatLng?, Double?>> {
    val app = LocalAppState.current
    return selo.Nachipa01.ui.screens.rider.rememberRiderPosition(simulate = app.backend.isDemo, simulatePath = simulatePath,
        start = if (app.backend.isDemo) DEMO_BUYER else null, metresPerTick = 60.0)
}

private fun g(p: LatLng) = GLatLng(p.lat, p.lng)

/** Google Maps (or the browser) with the aerial imagery of the pin — used where the in-app map has no imagery. */
internal fun openAerialOutside(ctx: Context, p: LatLng) = runCatching {
    ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://www.google.com/maps/@?api=1&map_action=map&center=${p.lat},${p.lng}&zoom=19&basemap=satellite")))
}
/** The phone's maps app with driving directions to the pin (fallback when in-app directions are unavailable). */
internal fun openDirectionsOutside(ctx: Context, p: LatLng) = runCatching {
    ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://www.google.com/maps/dir/?api=1&destination=${p.lat},${p.lng}&travelmode=driving")))
}

/** Location card on the property page. */
@Composable
internal fun PropertyLocationCard(r: Map<String, Any?>, open: (String) -> Unit) {
    val pin = exactPin(r)
    val id = r["id"].str()
    SeloCard {
        SectionLabel("Location")
        if (pin == null) {
            Sub(listOf(r["suburb"].str(), r["town"].str()).filter { it.isNotBlank() }.joinToString(", "))
            Sub(r["mapNote"]?.str()?.takeIf { it.isNotBlank() } ?: "The map shows the approximate area. Exact pins, distance and directions are shown for verified sellers' properties.")
            return@SeloCard
        }
        val me by rememberBuyerPosition()
        val here = me.first
        val pins = listOfNotNull(MapPin("property", g(pin), PinKind.STORE, "⌂", r["title"].str()), here?.let { MapPin("me", g(it), PinKind.BUYER) })
        Box(Modifier.fillMaxWidth().height(180.dp).clip(RoundedCornerShape(12.dp))) {
            SeloMap(MapScene(pins = pins, camera = MapCamera.Center(g(pin), 15.5f, "detail$id")), Modifier.fillMaxSize(), remember { MapCallbacks(onPinClick = { open("propertyMap/$id") }) }) {
                Box(Modifier.fillMaxSize().background(Color(0xFFE8EDE4)), contentAlignment = Alignment.Center) { Text("📍 %.5f, %.5f".format(pin.lat, pin.lng), fontWeight = FontWeight.Bold) }
            }
        }
        Spacer(Modifier.height(6.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Outlined.NearMe, null, tint = Selo.Red, modifier = Modifier.size(18.dp))
            Text(here?.let { propertyDistanceText(Geo.km(it, pin)) } ?: "Turn on location to see how far this property is from you.",
                fontWeight = FontWeight.Bold, fontSize = 14.sp, modifier = Modifier.padding(start = 6.dp).semantics { contentDescription = "Distance from you" })
        }
        Sub("Exact location pinned by a verified seller. Directions are by road; times are estimates.")
        Spacer(Modifier.height(6.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            PrimaryButton("Directions", Modifier.weight(1f)) { open("propertyDirections/$id") }
            OutlineButton("Aerial view", Modifier.weight(1f)) { open("propertyMap/$id?aerial=1") }
        }
        TextButton({ open("propertyMap/$id") }) { Icon(Icons.Outlined.Map, null, tint = Selo.Red); Text(" Open the full map", color = Selo.Red) }
    }
}

/** Full-screen map of one property: zoom, the buyer's position, the distance and the aerial view. */
@Composable
fun PropertyMapScreen(id: String, aerialStart: Boolean, onBack: () -> Unit, open: (String) -> Unit) {
    val ctx = LocalContext.current
    val (r, err, retry) = rememberRe("re_listing", mapOf("id" to id))
    var aerial by remember { mutableStateOf(aerialStart) }
    var recentre by remember { mutableIntStateOf(0) }
    Column(Modifier.fillMaxSize().background(Selo.Surface)) {
        SeloHeader(r?.get("title")?.str() ?: "Property map", if (aerial) "Aerial view" else "Map", onBack = onBack)
        if (r == null) { Box(Modifier.padding(14.dp)) { ReLoading(err, retry) }; return@Column }
        val pin = exactPin(r)
        if (pin == null) { Column(Modifier.padding(14.dp)) { NoteBox(r["mapNote"]?.str() ?: "This property shows its approximate area only.", Tone.INFO) }; return@Column }
        val me by rememberBuyerPosition()
        val here = me.first
        LaunchedEffect(aerial) { if (aerial && !Maps.aerialInApp) openAerialOutside(ctx, pin) }
        Box(Modifier.fillMaxWidth().weight(1f)) {
            val pins = listOfNotNull(MapPin("property", g(pin), PinKind.STORE, "⌂", r["title"].str()), here?.let { MapPin("me", g(it), PinKind.BUYER) })
            val cam = if (aerial) MapCamera.Center(g(pin), 18.5f, "aerial$recentre", tilt = 45f) else MapCamera.Center(g(pin), 16f, "map$recentre")
            SeloMap(MapScene(pins = pins, camera = cam, aerial = aerial && Maps.aerialInApp), Modifier.fillMaxSize()) {
                Column(Modifier.fillMaxSize().padding(14.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    NoteBox("Map unavailable here. Pin: %.5f, %.5f".format(pin.lat, pin.lng), Tone.INFO) }
            }
            Column(Modifier.align(Alignment.TopEnd).padding(12.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                MapRoundButton(if (aerial) Icons.Outlined.Map else Icons.Outlined.Satellite, if (aerial) "Map view" else "Aerial view") { aerial = !aerial }
                MapRoundButton(Icons.Outlined.CenterFocusStrong, "Zoom to the property") { recentre++ }
            }
            Column(Modifier.align(Alignment.BottomCenter).fillMaxWidth().background(Color.White, RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp)).navigationBarsPadding().padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(priceLine(r), color = Selo.Red, fontWeight = FontWeight.ExtraBold, fontSize = 18.sp)
                Text(here?.let { propertyDistanceText(Geo.km(it, pin)) } ?: "Turn on location to see how far this property is from you.", fontWeight = FontWeight.Bold)
                if (aerial && !Maps.aerialInApp) Sub("The aerial view opens in your maps app.")
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    PrimaryButton("Directions", Modifier.weight(1f)) { open("propertyDirections/$id") }
                    OutlineButton(if (aerial && !Maps.aerialInApp) "Open aerial view" else "Property details", Modifier.weight(1f)) {
                        if (aerial && !Maps.aerialInApp) openAerialOutside(ctx, pin) else onBack() }
                }
            }
        }
    }
}

@Composable
private fun MapRoundButton(icon: androidx.compose.ui.graphics.vector.ImageVector, label: String, onClick: () -> Unit) =
    IconButton(onClick, Modifier.size(48.dp).background(Color.White, CircleShape)) { Icon(icon, label, tint = Selo.Red) }

/** The re_directions answer as [Directions] (same shape as the rider's route_directions). */
@Suppress("UNCHECKED_CAST")
internal fun parseDirections(res: Map<String, Any?>): Directions {
    fun path(m: Map<String, Any?>): List<LatLng> = (m["points"] as? List<Map<String, Any?>>)?.mapNotNull { p ->
        val la = (p["lat"] as? Number)?.toDouble(); val ln = (p["lng"] as? Number)?.toDouble(); if (la != null && ln != null) LatLng(la, ln) else null }
        ?: NavigationEngine.decodePolyline(m["polyline"] as? String ?: "")
    val steps = (res["steps"] as? List<Map<String, Any?>> ?: emptyList()).map {
        NavStep(it["instruction"] as? String ?: "", it["maneuver"] as? String ?: "straight", (it["distanceM"] as? Number)?.toInt() ?: 0, (it["durationS"] as? Number)?.toInt() ?: 0, path(it), (it["legIndex"] as? Number)?.toInt() ?: 0)
    }
    val t = res["traffic"] as? Map<*, *>
    val segs = (t?.get("segments") as? List<Map<String, Any?>>).orEmpty().map { TrafficSegment(NavigationEngine.decodePolyline(it["polyline"] as? String ?: ""), it["speed"] as? String ?: "NORMAL") }
    return Directions(steps, (res["distanceM"] as? Number)?.toInt() ?: steps.sumOf { it.distanceM }, (res["durationS"] as? Number)?.toInt() ?: steps.sumOf { it.durationS },
        res["source"] as? String ?: "google", segs, t?.get("level") as? String ?: "unknown", (t?.get("delayS") as? Number)?.toInt() ?: 0)
}

internal fun metresText(m: Int) = if (m < 1000) "${(m / 10) * 10} m" else "%.1f km".format(m / 1000.0)
internal fun minutesText(s: Int) = (s / 60).coerceAtLeast(1).let { if (it < 60) "$it min" else "${it / 60} h ${it % 60} min" }

/** Turn-by-turn directions from the buyer's position to a verified seller's pinned property. */
@Composable
fun PropertyDirectionsScreen(id: String, onBack: () -> Unit) {
    val app = LocalAppState.current
    val ctx = LocalContext.current
    val (r, err, retry) = rememberRe("re_listing", mapOf("id" to id))
    var dirs by remember { mutableStateOf<Directions?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }
    var fetchedAt by remember { mutableLongStateOf(0L) }
    var fetching by remember { mutableStateOf(false) }
    var aerial by remember { mutableStateOf(false) }
    var muted by remember { mutableStateOf(false) }
    var spoken by remember { mutableStateOf<Pair<Int, Set<Int>>>(-1 to emptySet()) }
    var fromStep by remember { mutableIntStateOf(0) }
    val speak = selo.Nachipa01.ui.screens.rider.rememberVoice()
    val scope = rememberCoroutineScope()
    val pos by rememberBuyerPosition(simulatePath = dirs?.path ?: emptyList())
    val here = pos.first
    val pin = r?.let { exactPin(it) }

    suspend fun fetch(from: LatLng) {
        if (fetching) return
        fetching = true; problem = null
        runCatching { app.backend.property("re_directions", mapOf("listingId" to id, "from" to mapOf("lat" to from.lat, "lng" to from.lng))).mp() }
            .onSuccess { dirs = parseDirections(it); fromStep = 0; spoken = -1 to emptySet() }
            .onFailure { problem = it.message ?: "Road directions are unavailable right now." }
        fetchedAt = System.currentTimeMillis(); fetching = false
    }
    LaunchedEffect(pin != null, here != null) { if (pin != null && here != null && dirs == null && !fetching) fetch(here) }

    val d = dirs
    val nav = if (d != null && here != null) NavigationEngine.progress(d, here, fromStep) else null
    LaunchedEffect(nav?.stepIndex) { nav?.let { fromStep = it.stepIndex } }
    // Off the route for a while: a new route, at most every 30 s (the server also limits requests per hour).
    LaunchedEffect(nav?.offRoute, here) {
        if (nav?.offRoute == true && here != null && System.currentTimeMillis() - fetchedAt > 30_000) fetch(here)
    }
    val arrived = pin != null && here != null && (Geo.m(here, pin) <= NavigationEngine.ARRIVED_M || (nav != null && nav.remainingM <= NavigationEngine.ARRIVED_M))
    val step = d?.steps?.getOrNull(nav?.stepIndex ?: 0)
    LaunchedEffect(nav?.stepIndex, nav?.toManeuverM, muted, arrived) {
        if (muted || nav == null || step == null) return@LaunchedEffect
        if (arrived) { if (spoken.first != -2) { speak("You have arrived at the property"); spoken = -2 to emptySet() }; return@LaunchedEffect }
        val already = if (spoken.first == nav.stepIndex) spoken.second else emptySet()
        NavigationEngine.promptFor(nav.toManeuverM, already)?.let { at ->
            val next = d.steps.getOrNull(nav.stepIndex + 1) ?: step
            speak(NavigationEngine.spoken(next, nav.toManeuverM)); spoken = nav.stepIndex to (already + at)
        }
    }

    Column(Modifier.fillMaxSize().background(Selo.Surface)) {
        SeloHeader("Directions", r?.get("title")?.str(), onBack = onBack, trailing = {
            IconButton({ muted = !muted }) { Icon(if (muted) Icons.Outlined.VolumeOff else Icons.Outlined.VolumeUp, if (muted) "Unmute voice" else "Mute voice", tint = Color.White) } })
        if (r == null) { Box(Modifier.padding(14.dp)) { ReLoading(err, retry) }; return@Column }
        if (pin == null) { Column(Modifier.padding(14.dp)) { NoteBox("Directions are available for verified sellers' properties with an exact map pin.", Tone.INFO) }; return@Column }
        Box(Modifier.fillMaxWidth().weight(1f)) {
            val lines = listOfNotNull(d?.path?.takeIf { it.size >= 2 }?.let { MapLine("route", it.map(::g), 0xFF2563EB.toInt(), 7f) })
            val pins = listOfNotNull(MapPin("property", g(pin), PinKind.STORE, "⌂", r["title"].str()),
                (nav?.snapped ?: here)?.let { MapPin("me", g(it), PinKind.CAR, rotation = (pos.second ?: 0.0).toFloat()) })
            val cam = when {
                aerial -> MapCamera.Center(g(pin), 18.5f, "aerial", tilt = 45f)
                here != null && d != null && !arrived -> MapCamera.Follow(g(nav?.snapped ?: here), (pos.second ?: 0.0).toFloat())
                here != null -> MapCamera.Fit(listOf(g(here), g(pin)), "fit${d != null}")
                else -> MapCamera.Center(g(pin), 15f, "pin")
            }
            SeloMap(MapScene(pins = pins, lines = lines, camera = cam, aerial = aerial && Maps.aerialInApp), Modifier.fillMaxSize()) {
                Column(Modifier.fillMaxSize().padding(14.dp)) { d?.steps?.forEach { s -> Text("• ${s.instruction} (${metresText(s.distanceM)})", fontSize = 13.sp) } }
            }
            // next manoeuvre
            Column(Modifier.align(Alignment.TopCenter).fillMaxWidth().padding(12.dp)) {
                when {
                    here == null -> NoteBox("Turn on location so we can guide you from where you are.", Tone.INFO, Icons.Outlined.MyLocation)
                    arrived -> NoteBox("You have arrived at the property.", Tone.OK, Icons.Outlined.Flag)
                    problem != null -> NoteBox(problem!!, Tone.WARN)
                    step != null && nav != null -> Row(Modifier.fillMaxWidth().background(Selo.Ink, RoundedCornerShape(16.dp)).padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
                        val next = d!!.steps.getOrNull(nav.stepIndex + 1) ?: step
                        Icon(selo.Nachipa01.ui.screens.rider.maneuverIcon(next.maneuver), null, tint = Color.White, modifier = Modifier.size(40.dp))
                        Column(Modifier.padding(start = 12.dp)) {
                            Text(metresText(nav.toManeuverM), color = Color.White, fontWeight = FontWeight.ExtraBold, fontSize = 22.sp)
                            Text(next.instruction, color = Color.White, fontSize = 15.sp, modifier = Modifier.semantics { contentDescription = "Next instruction" })
                        }
                    }
                    else -> NoteBox(if (fetching) "Finding the best road route…" else "Getting directions…", Tone.INFO)
                }
            }
            IconButton({ aerial = !aerial; if (aerial && !Maps.aerialInApp) openAerialOutside(ctx, pin) }, Modifier.align(Alignment.CenterEnd).padding(12.dp).size(48.dp).background(Color.White, CircleShape)) {
                Icon(if (aerial) Icons.Outlined.Map else Icons.Outlined.Satellite, if (aerial) "Map view" else "Aerial view", tint = Selo.Red) }
            Column(Modifier.align(Alignment.BottomCenter).fillMaxWidth().background(Color.White, RoundedCornerShape(topStart = 20.dp, topEnd = 20.dp)).navigationBarsPadding().padding(16.dp),
                verticalArrangement = Arrangement.spacedBy(6.dp)) {
                if (nav != null && !arrived) Text("${metresText(nav.remainingM)} · ${minutesText(nav.remainingS)} to go", fontWeight = FontWeight.ExtraBold, fontSize = 18.sp)
                here?.let { Text(propertyDistanceText(Geo.km(it, pin)) + " (straight line)", color = Selo.Mute, fontSize = 13.sp) }
                if (d?.source == "selonav") Sub("Route from roads our riders use. Turn instructions are limited on this route.")
                if (problem != null) Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    OutlineButton("Try again", Modifier.weight(1f)) { here?.let { h -> fetchedAt = 0; dirs = null; problem = null; scope.launch { fetch(h) } } }
                    OutlineButton("Open in maps app", Modifier.weight(1f)) { openDirectionsOutside(ctx, pin) }
                } else TextButton({ openDirectionsOutside(ctx, pin) }) { Text("Open in my maps app instead", color = Selo.Mute) }
            }
        }
    }
}
