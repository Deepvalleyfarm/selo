package selo.Nachipa01.ui.screens.trips

import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.ArrowBack
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import selo.Nachipa01.data.model.*
import selo.Nachipa01.ui.components.Avatar
import selo.Nachipa01.ui.maps.*
import selo.Nachipa01.ui.theme.Selo
import com.google.android.gms.maps.model.LatLng as GLatLng

internal val RouteBlue = Color(0xFF1E6FE8)
private val PillYellow = Color(0xFFFFF6CC)
private val PillYellowLine = Color(0xFFF2DE8A)
private val WhatsAppGreen = Color(0xFF25D366)

private fun g(p: TripPlace) = GLatLng(p.lat, p.lng)
private fun ok(lat: Double?, lng: Double?) = lat != null && lng != null && !(lat == 0.0 && lng == 0.0)

/**
 * The trip's full-screen live map: pickup and destination, the driver's car with the road route into the pickup
 * (then on to the destination), and, while we're still finding a driver, every available driver nearby with a ring
 * showing how far out we're looking.
 */
@Composable
internal fun TripLiveMap(x: TripDetail, nearby: NearbyDrivers?, route: TripRoute?, modifier: Modifier = Modifier) {
    val d = x.driver
    val searching = x.status in setOf("SEARCHING", "SCHEDULED", "PENDING_PAYMENT")
    val car = d?.takeIf { x.status in DRIVER_LIVE_STATES && ok(it.lat, it.lng) }?.let { GLatLng(it.lat!!, it.lng!!) }
    val pins = buildList {
        add(MapPin("pickup", g(x.pickup), PinKind.PICKUP, title = "Pickup · ${x.pickup.label}"))
        add(MapPin("dropoff", g(x.dropoff), PinKind.DROPOFF, title = x.dropoff.label))
        car?.let { add(MapPin("driver", it, PinKind.CAR, title = d.name)) }
        if (searching) nearby?.drivers.orEmpty().forEachIndexed { i, n ->
            add(MapPin("near$i", GLatLng(n.lat, n.lng), PinKind.CAR, title = "${n.vehicle ?: "Driver"} · ${fmtKm(n.distanceKm)} away · ~${n.etaMin} min"))
        }
        val nearest = nearby?.drivers?.firstOrNull()
        if (searching && nearest != null) add(MapPin("eta", GLatLng(nearest.lat, nearest.lng), PinKind.ETA, label = "${nearest.etaMin}"))
        else if (car != null && route != null && route.durationS > 0) add(MapPin("eta", car, PinKind.ETA, label = "${(route.durationS + 59) / 60}"))
    }
    val lines = buildList {
        val path = route?.path.orEmpty().map { g(it) }
        when {
            // On the trip itself (pickup → destination) the route is green; the driver's way to the pickup stays blue.
            car != null && path.size >= 2 -> { val c = if (x.status == "IN_PROGRESS") TripGreen else RouteBlue
                if (c == TripGreen) add(MapLine("route-edge", path, androidx.compose.ui.graphics.Color.White.toArgb(), 10f)); add(MapLine("route", path, c.toArgb(), 6f)) }
            car != null -> add(MapLine("route", listOf(car, if (x.status == "IN_PROGRESS") g(x.dropoff) else g(x.pickup)), (if (x.status == "IN_PROGRESS") TripGreen else RouteBlue).toArgb(), 5f, dashed = true))
            else -> { val pts = listOf(g(x.pickup)) + x.stops.filter { ok(it.lat, it.lng) }.map { g(it) } + listOf(g(x.dropoff))
                add(MapLine("trip-edge", pts, androidx.compose.ui.graphics.Color.White.toArgb(), 10f)); add(MapLine("trip", pts, TripGreen.toArgb(), 6f)) }
        }
    }
    val circles = if (searching && nearby != null) listOf(MapCircle("radius", g(x.pickup), nearby.radiusKm * 1000,
        RouteBlue.copy(alpha = .07f).toArgb(), RouteBlue.copy(alpha = .45f).toArgb(), 1.5f)) else emptyList()
    val fitPts = buildList {
        add(g(x.pickup))
        when {
            searching && !nearby?.drivers.isNullOrEmpty() -> nearby!!.drivers.forEach { add(GLatLng(it.lat, it.lng)) }
            car != null && x.status != "IN_PROGRESS" -> add(car)
            else -> { add(g(x.dropoff)); car?.let { add(it) } }
        }
    }
    val key = "${x.status}-${nearby?.drivers?.size?.coerceAtMost(1) ?: 0}-${car != null}"
    SeloMap(MapScene(pins, lines, MapCamera.Fit(fitPts, key, 90), circles = circles), modifier) {
        Box(modifier.background(Color(0xFFE8ECEF)), contentAlignment = Alignment.Center) {
            Text("Map unavailable", color = Selo.Mute)
        }
    }
}

internal val DRIVER_LIVE_STATES = setOf("DRIVER_ASSIGNED", "DRIVER_ARRIVED", "AWAITING_PAYMENT", "PAYMENT_CONFIRMED", "IN_PROGRESS")

/** Green for the passenger's trip, pickup → destination (same as the booking map). */
private val TripGreen = androidx.compose.ui.graphics.Color(0xFF5CBF6A)

internal fun fmtKm(km: Double) = if (km < 1) "${(km * 1000).toInt()} m" else "${"%.1f".format(km)} km"

/** Headline and ETA line for the yellow status pill above the sheet. */
internal fun tripPillText(x: TripDetail, nearby: NearbyDrivers?, route: TripRoute?): Pair<String, String?> {
    val eta = route?.takeIf { it.distanceM > 0 }?.let { "Eta ${((it.durationS + 59) / 60).coerceAtLeast(1)} Min • ${fmtKm(it.distanceM / 1000.0)}" }
    return when (x.status) {
        "SEARCHING" -> {
            val n = nearby?.available ?: 0
            val first = nearby?.drivers?.firstOrNull()
            (if (n > 0) "Finding a driver · $n nearby" else "Finding a driver near you") to first?.let { "Nearest Eta ${it.etaMin} Min • ${fmtKm(it.distanceKm)}" }
        }
        "DRIVER_ASSIGNED" -> "Driver is on the way" to eta
        "DRIVER_ARRIVED" -> "Driver is waiting at Pickup" to null
        "AWAITING_PAYMENT" -> "Driver is waiting at Pickup" to "Pay to start your trip"
        "PAYMENT_CONFIRMED" -> "Paid · starting the trip" to null
        "IN_PROGRESS" -> "On the way to ${x.dropoff.label}" to eta
        else -> tripStatusLabel(x.status) to null
    }
}

@Composable
internal fun MapRoundButton(icon: ImageVector, label: String, onClick: () -> Unit) {
    Box(Modifier.size(46.dp).shadow(6.dp, CircleShape).clip(CircleShape).background(Color.White).clickable(onClick = onClick), contentAlignment = Alignment.Center) {
        Icon(icon, label, tint = Selo.Ink)
    }
}

@Composable
internal fun MapPillButton(text: String, icon: ImageVector, onClick: () -> Unit) {
    Row(Modifier.height(42.dp).shadow(6.dp, RoundedCornerShape(50)).clip(RoundedCornerShape(50)).background(Color.White).clickable(onClick = onClick).padding(horizontal = 16.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Icon(icon, null, tint = Selo.Ink, modifier = Modifier.size(18.dp)); Spacer(Modifier.width(6.dp))
        Text(text, fontWeight = FontWeight.Bold, color = Selo.Ink)
    }
}

@Composable
internal fun SosRoundButton(busy: Boolean, onClick: () -> Unit) {
    Box(Modifier.size(58.dp).shadow(8.dp, CircleShape).clip(CircleShape).background(Selo.Red).border(3.dp, Color.White, CircleShape).clickable(enabled = !busy, onClick = onClick),
        contentAlignment = Alignment.Center) {
        if (busy) CircularProgressIndicator(Modifier.size(22.dp), color = Color.White, strokeWidth = 2.dp)
        else Text("SOS", color = Color.White, fontWeight = FontWeight.Black, fontSize = 15.sp)
    }
}

@Composable
internal fun StatusPill(title: String, sub: String?, modifier: Modifier = Modifier) {
    Column(modifier.shadow(4.dp, RoundedCornerShape(18.dp)).clip(RoundedCornerShape(18.dp)).background(PillYellow).border(1.dp, PillYellowLine, RoundedCornerShape(18.dp))
        .padding(horizontal = 18.dp, vertical = 10.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Text(title, fontWeight = FontWeight.ExtraBold, color = Selo.Ink, fontSize = 15.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
        sub?.let { Text(it, color = Selo.Ink.copy(alpha = .75f), fontSize = 13.sp, fontWeight = FontWeight.SemiBold) }
    }
}

/** Top of the bottom sheet: PIN chip, driver photo with the vehicle, the car's details, and call / SMS / WhatsApp. */
@Composable
internal fun DriverSheetHeader(x: TripDetail, idChecked: Boolean) {
    val ctx = LocalContext.current
    val d = x.driver ?: return
    val pin = x.boardingPin?.takeIf { x.status in setOf("DRIVER_ASSIGNED", "DRIVER_ARRIVED") }
    Row(verticalAlignment = Alignment.Top) {
        Column(Modifier.weight(1f)) {
            pin?.let {
                Box(Modifier.clip(RoundedCornerShape(10.dp)).background(RouteBlue).padding(horizontal = 12.dp, vertical = 6.dp)) {
                    Text("PIN : $it", color = Color.White, fontWeight = FontWeight.ExtraBold, fontSize = 15.sp, letterSpacing = 1.sp)
                }
                Spacer(Modifier.height(10.dp))
            }
            Box {
                Avatar(d.photoUrl, d.name, 58.dp)
                Box(Modifier.align(Alignment.BottomEnd).offset(x = 10.dp, y = 4.dp).size(28.dp).clip(CircleShape).background(Color.White).border(1.dp, Selo.Line, CircleShape),
                    contentAlignment = Alignment.Center) { Icon(vehicleIcon(d.vehicle), null, tint = Selo.Ink, modifier = Modifier.size(17.dp)) }
            }
        }
        Column(horizontalAlignment = Alignment.End) {
            Text(listOfNotNull(d.vehicle, x.vehicleLabel.takeIf { it.isNotBlank() && it != d.vehicle }).firstOrNull() ?: "Vehicle", color = Selo.Mute, fontSize = 13.sp)
            d.plate?.let { Text(it, fontWeight = FontWeight.Black, fontSize = 20.sp, color = Selo.Ink, letterSpacing = 1.sp) }
            if (idChecked) Text("ID checked ✓", color = Selo.GreenDark, fontSize = 12.sp, fontWeight = FontWeight.Bold)
        }
    }
    Spacer(Modifier.height(12.dp))
    Row(verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(d.name, fontWeight = FontWeight.ExtraBold, fontSize = 17.sp, color = Selo.Ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Spacer(Modifier.width(6.dp)); Icon(Icons.Outlined.Star, null, tint = Selo.Amber, modifier = Modifier.size(16.dp))
            }
            Text(if (d.riderCode != null) "Verified driver · ${d.riderCode}" else "Verified driver", color = Selo.Mute, fontSize = 12.sp)
        }
        d.msisdn?.let { m ->
            val digits = m.filter { it.isDigit() }
            ContactCircle(Icons.Outlined.Call, "Call driver", Selo.Ink) { ctx.startActivity(Intent(Intent.ACTION_DIAL, Uri.parse("tel:$m"))) }
            Spacer(Modifier.width(8.dp))
            ContactCircle(Icons.Outlined.Sms, "Text driver", Selo.Ink) { runCatching { ctx.startActivity(Intent(Intent.ACTION_SENDTO, Uri.parse("smsto:$m"))) } }
            Spacer(Modifier.width(8.dp))
            ContactCircle(Icons.Outlined.Chat, "WhatsApp driver", WhatsAppGreen) { runCatching { ctx.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://wa.me/$digits"))) } }
        }
    }
    d.plate?.let { Text("Check the number plate is $it before you get in. Give the PIN only once you're in the right car.", fontSize = 12.sp, color = Selo.Mute,
        modifier = Modifier.padding(top = 8.dp)) }
}

@Composable
private fun ContactCircle(icon: ImageVector, label: String, tint: Color, size: Dp = 42.dp, onClick: () -> Unit) {
    Box(Modifier.size(size).clip(CircleShape).background(tint.copy(alpha = .1f)).border(1.dp, tint.copy(alpha = .25f), CircleShape).clickable(onClick = onClick),
        contentAlignment = Alignment.Center) { Icon(icon, label, tint = tint, modifier = Modifier.size(20.dp)) }
}

private fun vehicleIcon(v: String?) = when {
    v == null -> Icons.Outlined.DirectionsCar
    v.contains("bike", true) || v.contains("motor", true) -> Icons.Outlined.TwoWheeler
    v.contains("van", true) || v.contains("bus", true) -> Icons.Outlined.AirportShuttle
    else -> Icons.Outlined.DirectionsCar
}

/** While we're finding a driver: the drivers around the pickup, nearest first, with distance and rough time. */
@Composable
internal fun NearbyDriversList(n: NearbyDrivers?) {
    if (n == null) return
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(Selo.Surface).padding(12.dp)) {
        Text(if (n.available > 0) "${n.available} available driver${if (n.available == 1) "" else "s"} within ${n.radiusKm.toInt()} km" else "No free drivers on the map right now",
            fontWeight = FontWeight.ExtraBold, color = Selo.Ink)
        Text(if (n.available > 0) "We're asking the nearest first${if (n.offered > 0) " · ${n.offered} asked so far" else ""}. Locations are approximate."
            else "We keep looking and ask drivers as they come online near you.", color = Selo.Mute, fontSize = 12.sp)
        n.drivers.take(6).forEach { dr ->
            Row(Modifier.fillMaxWidth().padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(vehicleIcon(dr.vehicle), null, tint = if (dr.offered) RouteBlue else Selo.Mute, modifier = Modifier.size(20.dp))
                Text(dr.vehicle ?: "Driver", Modifier.weight(1f).padding(start = 8.dp), color = Selo.Ink, fontSize = 14.sp)
                if (dr.offered) Text("asked  ", color = RouteBlue, fontSize = 12.sp, fontWeight = FontWeight.Bold)
                Text("${fmtKm(dr.distanceKm)} · ~${dr.etaMin} min", color = Selo.Ink, fontWeight = FontWeight.SemiBold, fontSize = 13.sp)
            }
        }
    }
}
